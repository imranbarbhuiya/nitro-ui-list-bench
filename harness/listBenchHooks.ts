import {
  registerView,
  type ListDataSource,
  type ListItem,
} from 'nitro-ui-renderer'

export type BenchRowTypes = {
  row: {
    title: string
  }
}

export interface HermesStatsSnapshot {
  available: boolean
  allocatedBytes: number | null
  heapSize: number | null
  totalAllocatedBytes: number | null
  mallocSizeEstimate: number | null
  vaSize: number | null
  externalBytes: number | null
  peakAllocatedBytes: number | null
  peakLiveAfterGC: number | null
  gcTimeSec: number | null
  gcCpuTimeSec: number | null
  numYGCollections: number | null
  numOGCollections: number | null
  numCompactions: number | null
  numLargeAllocations: number | null
  numLargeObjectBytes: number | null
}

export interface PhaseMeasurement {
  scenario: string
  n: number
  animated: boolean
  hasComparator: boolean
  replaceDataMs: number
  replaceDataReturnMs: number
  applyPrepMs: number
  nativeApplyCallMs: number
  onAppliedMs: number
  jsTotalMs: number
  totalMs: number
  firstBindMs: number | null
  lastBindMs: number | null
  totalWithBindMs: number
  bindCount: number
  bindSumMs: number
  outgoingBindCount: number
  descriptorCount: number
  hooksTriggered: boolean
  errors: string[]
}

interface ActivePhase {
  scenario: string
  isMount: boolean
  n: number
  animated: boolean
  hasComparator: boolean
  trackOutgoing: boolean
  tStart: number
  tReplaceEnd: number
  tReplaceReturn: number
  tApplyStart: number
  tApplyCall: number
  tNativeApplyReturn: number
  tOnAppliedStart: number
  tOnAppliedEnd: number
  firstBindAt: number | null
  lastBindAt: number | null
  bindCount: number
  bindSumMs: number
  outgoingBindCount: number
  descriptorCount: number
  nextIds: Set<string> | null
  inFlight: boolean
  applied: boolean
  hooksTriggered: boolean
  errors: string[]
  onAppliedWaiter: (() => void) | null
  onBindWaiter: (() => void) | null
  recentBoundTitles: string[]
}

interface NativeListDescriptorLike {
  id: string
  type: string
  version: number
  width?: number
  height?: number
}

interface NativeListViewLike {
  setHorizontal(horizontal: boolean): void
  applySnapshot(
    items: NativeListDescriptorLike[],
    animated: boolean,
    renderer: (cellId: number, container: unknown, itemId: string, index: number) => void,
    onApplied: () => void,
  ): void
}

interface NativeListViewConstructor {
  new (queueMicrotask: (apply: () => void) => void): NativeListViewLike
}

interface GlobalWithNitroAndHermes {
  NitroModulesProxy?: {
    getHybridClass(name: string): NativeListViewConstructor
  }
  HermesInternal?: {
    getInstrumentedStats?: () => Record<string, unknown>
  }
  gc?: () => void
}

let hooksInstalled = false
let activePhase: ActivePhase | null = null
const globalErrors: string[] = []
let lastAppliedBoundIds = new Map<number, { itemId: string; index: number }>()

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return `${err.name}: ${err.message}`
  }
  return String(err)
}

export function recordGlobalError(source: string, err: unknown): void {
  const msg = `[${source}] ${formatError(err)}`
  globalErrors.push(msg)
  if (activePhase !== null) {
    activePhase.errors.push(msg)
  }
}

export function getGlobalErrors(): string[] {
  return [...globalErrors]
}

export function clearGlobalErrors(): void {
  globalErrors.length = 0
}

interface GlobalErrorUtils {
  getGlobalHandler?: () => ((error: unknown, isFatal?: boolean) => void) | undefined
  setGlobalHandler?: (handler: (error: unknown, isFatal?: boolean) => void) => void
}

/**
 * Captures `console.error` calls and global uncaught JS errors while a demo or
 * correctness run is active. Returns a cleanup function that restores the
 * original handlers.
 */
export function startErrorCapture(): () => void {
  const originalConsoleError = console.error
  console.error = (...args: unknown[]) => {
    const text = args.map((arg) => formatError(arg)).join(' ')
    if (text.length > 0) {
      recordGlobalError('console.error', text)
    }
    originalConsoleError(...args)
  }

  const g = globalThis as unknown as { ErrorUtils?: GlobalErrorUtils }
  const errorUtils = g.ErrorUtils
  const previousHandler = errorUtils?.getGlobalHandler?.()
  if (errorUtils?.setGlobalHandler !== undefined) {
    errorUtils.setGlobalHandler((error, isFatal) => {
      recordGlobalError(isFatal ? 'fatal' : 'uncaught', error)
      previousHandler?.(error, isFatal)
    })
  }

  return () => {
    console.error = originalConsoleError
    if (errorUtils?.setGlobalHandler !== undefined && previousHandler !== undefined) {
      errorUtils.setGlobalHandler(previousHandler)
    }
  }
}

export function getActiveSlotSnapshot(): Array<{ cellId: number; itemId: string; index: number }> {
  const out: Array<{ cellId: number; itemId: string; index: number }> = []
  for (const [cellId, info] of lastAppliedBoundIds.entries()) {
    out.push({ cellId, itemId: info.itemId, index: info.index })
  }
  out.sort((a, b) => a.index - b.index || a.cellId - b.cellId)
  return out
}

export function installListBenchHooks(): void {
  if (hooksInstalled) {
    return
  }
  const g = globalThis as unknown as GlobalWithNitroAndHermes
  const proxy = g.NitroModulesProxy
  if (proxy === undefined) {
    throw new Error('NitroModulesProxy is not available on globalThis.')
  }
  const NativeListView = proxy.getHybridClass('renderer.ListView')

  // Replace only the ListView factory; omitting propSetters leaves the existing
  // ListHost propSetters intact across all three renderer variants.
  registerView('ListView', (props) => {
    const list = new NativeListView(queueMicrotask)
    list.setHorizontal(props.horizontal)
    const nativeApplySnapshot = list.applySnapshot

    Object.defineProperty(list, 'applySnapshot', {
      configurable: true,
      writable: true,
      value(
        this: NativeListViewLike,
        items: NativeListDescriptorLike[],
        animated: boolean,
        renderer: (cellId: number, container: unknown, itemId: string, index: number) => void,
        onApplied: () => void,
      ) {
        const phase = activePhase
        const tApplyCall = performance.now()
        let nextIds: Set<string> | null = null

        if (phase !== null && phase.applied === false) {
          phase.hooksTriggered = true
          phase.tApplyCall = tApplyCall
          phase.descriptorCount = items.length
          phase.inFlight = true
          if (phase.trackOutgoing) {
            nextIds = new Set<string>()
            for (let i = 0; i < items.length; i += 1) {
              const desc = items[i]
              if (desc !== undefined) {
                nextIds.add(desc.id)
              }
            }
            phase.nextIds = nextIds
          }
        }

        const wrappedRenderer = (
          cellId: number,
          container: unknown,
          itemId: string,
          index: number,
        ) => {
          const tBindStart = performance.now()
          if (phase !== null && phase.trackOutgoing && nextIds !== null && nextIds.has(itemId) === false) {
            phase.outgoingBindCount += 1
          }
          try {
            const ret = renderer(cellId, container, itemId, index)
            if (phase === null || phase.trackOutgoing) {
              lastAppliedBoundIds.set(cellId, { itemId, index })
            }
            return ret
          } catch (err) {
            recordGlobalError('renderer', err)
            throw err
          } finally {
            const tBindEnd = performance.now()
            if (phase !== null) {
              if (phase.firstBindAt === null) {
                phase.firstBindAt = tBindEnd
              }
              phase.lastBindAt = tBindEnd
              phase.bindCount += 1
              phase.bindSumMs += tBindEnd - tBindStart
              if (phase.onBindWaiter !== null) {
                const waiter = phase.onBindWaiter
                phase.onBindWaiter = null
                waiter()
              }
            }
          }
        }

        const wrappedOnApplied = () => {
          const tOnAppliedStart = performance.now()
          try {
            return onApplied()
          } catch (err) {
            recordGlobalError('onApplied', err)
            throw err
          } finally {
            const tOnAppliedEnd = performance.now()
            if (phase !== null && phase.applied === false) {
              phase.tOnAppliedStart = tOnAppliedStart
              phase.tOnAppliedEnd = tOnAppliedEnd
              phase.inFlight = false
              phase.applied = true
              phase.nextIds = null
              if (phase.onAppliedWaiter !== null) {
                const waiter = phase.onAppliedWaiter
                phase.onAppliedWaiter = null
                waiter()
              }
            }
          }
        }

        const result = nativeApplySnapshot.call(this, items, animated, wrappedRenderer, wrappedOnApplied)
        const tNativeApplyReturn = performance.now()
        if (phase !== null && phase.tNativeApplyReturn === 0) {
          phase.tNativeApplyReturn = tNativeApplyReturn
        }
        return result
      },
    })

    return list as never
  })

  hooksInstalled = true
}

export function instrumentDataSource<Types>(ds: ListDataSource<Types>): ListDataSource<Types> {
  const originalSubscribe = ds.subscribe.bind(ds)
  const originalGetSnapshot = ds.getSnapshot.bind(ds)

  ds.subscribe = (listener) => {
    return originalSubscribe((snapshot) => {
      const phase = activePhase
      if (phase !== null && phase.isMount === false && phase.applied === false && phase.tApplyStart === 0) {
        const now = performance.now()
        phase.tReplaceEnd = now
        phase.tApplyStart = now
      }
      return listener(snapshot)
    })
  }

  ds.getSnapshot = () => {
    const snap = originalGetSnapshot()
    const phase = activePhase
    if (phase !== null && phase.isMount === true && phase.applied === false && phase.tApplyStart === 0) {
      phase.tApplyStart = performance.now()
    }
    return snap
  }

  return ds
}

export function beginPhase(options: {
  scenario: string
  isMount: boolean
  n: number
  animated: boolean
  hasComparator: boolean
  trackOutgoing?: boolean
}): ActivePhase {
  if (options.trackOutgoing) {
    lastAppliedBoundIds = new Map()
  }
  const phase: ActivePhase = {
    scenario: options.scenario,
    isMount: options.isMount,
    n: options.n,
    animated: options.animated,
    hasComparator: options.hasComparator,
    trackOutgoing: options.trackOutgoing === true,
    tStart: 0,
    tReplaceEnd: 0,
    tReplaceReturn: 0,
    tApplyStart: 0,
    tApplyCall: 0,
    tNativeApplyReturn: 0,
    tOnAppliedStart: 0,
    tOnAppliedEnd: 0,
    firstBindAt: null,
    lastBindAt: null,
    bindCount: 0,
    bindSumMs: 0,
    outgoingBindCount: 0,
    descriptorCount: 0,
    nextIds: null,
    inFlight: false,
    applied: false,
    hooksTriggered: false,
    errors: [],
    onAppliedWaiter: null,
    onBindWaiter: null,
    recentBoundTitles: [],
  }
  activePhase = phase
  return phase
}

export function markReplaceDataBounds(phase: ActivePhase, tStart: number, tReturn: number): void {
  phase.tStart = tStart
  phase.tReplaceReturn = tReturn
  if (phase.isMount || phase.tReplaceEnd === 0) {
    phase.tReplaceEnd = tReturn
  }
}

export function waitForPhaseApplied(phase: ActivePhase, timeoutMs: number): Promise<void> {
  if (phase.applied) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      phase.onAppliedWaiter = null
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for onApplied in ${phase.scenario} (n=${phase.n})`))
    }, timeoutMs)
    phase.onAppliedWaiter = () => {
      clearTimeout(timer)
      resolve()
    }
  })
}

export function waitForPhaseFirstBind(phase: ActivePhase, timeoutMs: number): Promise<void> {
  if (phase.bindCount > 0) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      phase.onBindWaiter = null
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for first cell bind in ${phase.scenario} (n=${phase.n})`))
    }, timeoutMs)
    phase.onBindWaiter = () => {
      clearTimeout(timer)
      resolve()
    }
  })
}

export function finalizePhase(phase: ActivePhase): PhaseMeasurement {
  if (activePhase === phase) {
    activePhase = null
  }
  const replaceDataMs = phase.tReplaceEnd - phase.tStart
  const replaceDataReturnMs = phase.tReplaceReturn - phase.tStart
  const applyPrepMs = phase.tApplyCall - phase.tApplyStart
  const nativeApplyCallMs = phase.tNativeApplyReturn - phase.tApplyCall
  const onAppliedMs = phase.tOnAppliedEnd - phase.tOnAppliedStart
  const totalMs = phase.tOnAppliedEnd - phase.tStart
  const firstBindMs = phase.firstBindAt === null ? null : phase.firstBindAt - phase.tStart
  const lastBindMs = phase.lastBindAt === null ? null : phase.lastBindAt - phase.tStart
  const endWithBind =
    phase.lastBindAt !== null && phase.lastBindAt > phase.tOnAppliedEnd
      ? phase.lastBindAt
      : phase.tOnAppliedEnd
  return {
    scenario: phase.scenario,
    n: phase.n,
    animated: phase.animated,
    hasComparator: phase.hasComparator,
    replaceDataMs,
    replaceDataReturnMs,
    applyPrepMs,
    nativeApplyCallMs,
    onAppliedMs,
    jsTotalMs: replaceDataMs + applyPrepMs + onAppliedMs,
    totalMs,
    firstBindMs,
    lastBindMs,
    totalWithBindMs: endWithBind - phase.tStart,
    bindCount: phase.bindCount,
    bindSumMs: phase.bindSumMs,
    outgoingBindCount: phase.outgoingBindCount,
    descriptorCount: phase.descriptorCount,
    hooksTriggered: phase.hooksTriggered,
    errors: [...phase.errors],
  }
}

export function clearActivePhase(): void {
  activePhase = null
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function readHermesStats(): HermesStatsSnapshot {
  const g = globalThis as unknown as GlobalWithNitroAndHermes
  const fn = g.HermesInternal?.getInstrumentedStats
  if (typeof fn !== 'function') {
    return {
      available: false,
      allocatedBytes: null,
      heapSize: null,
      totalAllocatedBytes: null,
      mallocSizeEstimate: null,
      vaSize: null,
      externalBytes: null,
      peakAllocatedBytes: null,
      peakLiveAfterGC: null,
      gcTimeSec: null,
      gcCpuTimeSec: null,
      numYGCollections: null,
      numOGCollections: null,
      numCompactions: null,
      numLargeAllocations: null,
      numLargeObjectBytes: null,
    }
  }
  const raw = fn()
  const specific =
    typeof raw.js_gcSpecific === 'object' && raw.js_gcSpecific !== null
      ? (raw.js_gcSpecific as Record<string, unknown>)
      : {}
  return {
    available: true,
    allocatedBytes: asNumber(raw.js_allocatedBytes),
    heapSize: asNumber(raw.js_heapSize),
    totalAllocatedBytes: asNumber(raw.js_totalAllocatedBytes),
    mallocSizeEstimate: asNumber(raw.js_mallocSizeEstimate),
    vaSize: asNumber(raw.js_vaSize),
    externalBytes: asNumber(raw.js_externalBytes),
    peakAllocatedBytes: asNumber(raw.js_peakAllocatedBytes),
    peakLiveAfterGC: asNumber(raw.js_peakLiveAfterGC),
    gcTimeSec: asNumber(raw.js_gcTime),
    gcCpuTimeSec: asNumber(raw.js_gcCPUTime),
    numYGCollections: asNumber(specific.js_numYGCollections),
    numOGCollections: asNumber(specific.js_numOGCollections),
    numCompactions: asNumber(specific.js_numCompactions),
    numLargeAllocations: asNumber(specific.js_numLargeAllocation),
    numLargeObjectBytes: asNumber(specific.js_numLargeObjectBytes),
  }
}

export function makeFixedHeightItems(n: number): ListItem<BenchRowTypes>[] {
  const items = new Array<ListItem<BenchRowTypes>>(n)
  for (let i = 0; i < n; i += 1) {
    items[i] = {
      key: `${i}`,
      type: 'row',
      data: { title: `Row ${i}` },
      height: 48,
    }
  }
  return items
}

export function makeUpdatedItems(
  baseItems: readonly ListItem<BenchRowTypes>[],
  changedIndex: number,
  tag: string,
): ListItem<BenchRowTypes>[] {
  const n = baseItems.length
  const next = baseItems.slice()
  next[changedIndex] = {
    key: `${changedIndex}`,
    type: 'row',
    data: { title: `Row ${changedIndex} (${tag})` },
    height: 48,
  }
  next.push({
    key: `${n}`,
    type: 'row',
    data: { title: `Row ${n}` },
    height: 48,
  })
  return next
}
