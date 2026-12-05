import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  createListDataSource,
  List,
  TapGestureRecognizer,
  useSafeAreaInsets,
  View,
  type ListDataSource,
  type ListItem,
  type ListRenderers,
} from 'nitro-ui-renderer'
import { Platform } from 'nitro-ui-core'
import { Text } from './Text'
import { RemovalDemoScreen, type DemoResult } from './RemovalDemoScreen'
import {
  beginPhase,
  clearActivePhase,
  clearGlobalErrors,
  finalizePhase,
  getActiveSlotSnapshot,
  getGlobalErrors,
  installListBenchHooks,
  instrumentDataSource,
  makeFixedHeightItems,
  makeUpdatedItems,
  markReplaceDataBounds,
  readHermesStats,
  recordGlobalError,
  waitForPhaseApplied,
  waitForPhaseFirstBind,
  type BenchRowTypes,
  type HermesStatsSnapshot,
  type PhaseMeasurement,
} from './listBenchHooks'

const SERVER_BASE = 'http://127.0.0.1:19876'
const ROW_HEIGHT = 48
const PHASE_TIMEOUT_MS = 60_000

interface BenchConfig {
  runId: string
  mode: 'bench' | 'correctness' | 'demo'
  n: number
  idleSettleMs?: number
  pauseMs?: number
}

interface CorrectnessStepResult {
  name: string
  itemCount: number
  bindCount: number
  outgoingBindCount: number
  onAppliedMs: number
  totalMs: number
  errors: string[]
  boundSample: Array<{ cellId: number; itemId: string; index: number }>
}

interface ActiveListState {
  id: number
  dataSource: ListDataSource<BenchRowTypes>
}

const ROW_COMPARATOR = {
  row: (
    previous: ListItem<BenchRowTypes, 'row'>,
    next: ListItem<BenchRowTypes, 'row'>,
  ) => previous.data.title === next.data.title,
}

const BenchRow = memo(function BenchRow({
  title,
  index,
}: {
  title: string
  index: number
}) {
  return (
    <View
      layout={{
        height: ROW_HEIGHT,
        paddingHorizontal: 16,
        justifyContent: 'center',
      }}
      style={{
        background:
          index % 2 === 0
            ? 'rgba(30, 110, 255, 0.08)'
            : 'rgba(120, 120, 128, 0.06)',
      }}
    >
      <Text color="#111827">{title}</Text>
    </View>
  )
})

const renderers: ListRenderers<BenchRowTypes> = {
  row: ({ item, index }) => <BenchRow title={item.data.title} index={index} />,
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve())
  })
}

async function waitFrames(count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await nextFrame()
  }
}

async function fetchConfig(): Promise<BenchConfig | null> {
  try {
    const response = await fetch(`${SERVER_BASE}/config`)
    if (response.ok === false) {
      return null
    }
    const raw: unknown = await response.json()
    if (typeof raw !== 'object' || raw === null) {
      return null
    }
    const json = raw as Partial<BenchConfig>
    if (
      typeof json.runId !== 'string' ||
      typeof json.n !== 'number' ||
      (json.mode !== 'bench' && json.mode !== 'correctness' && json.mode !== 'demo')
    ) {
      return null
    }
    return {
      runId: json.runId,
      mode: json.mode,
      n: json.n,
      idleSettleMs: typeof json.idleSettleMs === 'number' ? json.idleSettleMs : undefined,
      pauseMs: typeof json.pauseMs === 'number' ? json.pauseMs : undefined,
    }
  } catch {
    return null
  }
}

async function postJson(path: string, payload: unknown): Promise<void> {
  const response = await fetch(`${SERVER_BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (response.ok === false) {
    throw new Error(`POST ${path} failed with HTTP ${response.status}`)
  }
}

function ActionChip({ label, onPress }: { label: string; onPress: () => void }) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = onPress
    return [tap]
  }, [onPress])

  return (
    <Text
      color="#111827"
      layout={{ paddingHorizontal: 10, paddingVertical: 6, marginRight: 6 }}
      style={{ background: 'rgba(120, 120, 128, 0.18)', cornerRadius: 6 }}
      gestureRecognizers={gestures}
    >
      {label}
    </Text>
  )
}

export function ListBenchScreen({ onReady }: { onReady: () => void }) {
  installListBenchHooks()

  const insets = useSafeAreaInsets()
  const [status, setStatus] = useState('Initializing benchmark...')
  const [manualMode, setManualMode] = useState(false)
  const [demoConfig, setDemoConfig] = useState<{
    runId: string
    pauseMs: number
    reportToServer: boolean
  } | null>(null)
  const [activeList, setActiveList] = useState<ActiveListState | null>(null)
  const listIdRef = useRef(0)
  const runningRef = useRef(false)

  useLayoutEffect(onReady, [onReady])

  const mountSource = useCallback((ds: ListDataSource<BenchRowTypes>) => {
    listIdRef.current += 1
    setActiveList({ id: listIdRef.current, dataSource: ds })
  }, [])

  const unmountSource = useCallback(async (ds: ListDataSource<BenchRowTypes> | null) => {
    setActiveList(null)
    await waitFrames(2)
    if (ds !== null) {
      ds.release()
    }
    await sleep(150)
  }, [])

  const runBench = useCallback(
    async (config: BenchConfig, reportToServer: boolean) => {
      if (runningRef.current) return
      runningRef.current = true
      clearGlobalErrors()
      clearActivePhase()

      const n = config.n
      const idleSettleMs = config.idleSettleMs ?? 800
      const phases: PhaseMeasurement[] = []
      const changedIndex = n > 2 ? 2 : 0
      let hermesBoot: HermesStatsSnapshot | null = null
      let hermesAfterMount: HermesStatsSnapshot | null = null
      let hermesIdle: HermesStatsSnapshot | null = null
      let currentSource: ListDataSource<BenchRowTypes> | null = null

      try {
        setStatus(`Bench N=${n}: starting...`)
        await waitFrames(2)
        await sleep(100)
        hermesBoot = readHermesStats()

        // 1. Mount (pristine process, no comparator, before allocating any update array)
        let mountItems: ListItem<BenchRowTypes>[] | null = makeFixedHeightItems(n)
        const dsMount = instrumentDataSource(createListDataSource<BenchRowTypes>())
        currentSource = dsMount
        const mountPhase = beginPhase({
          scenario: 'mount',
          isMount: true,
          n,
          animated: false,
          hasComparator: false,
        })
        const tMountStart = performance.now()
        mountPhase.tStart = tMountStart
        dsMount.replaceData(mountItems, false)
        const tMountReplaceReturn = performance.now()
        markReplaceDataBounds(mountPhase, tMountStart, tMountReplaceReturn)
        mountSource(dsMount)
        // Drop local reference so idle memory reflects only the live List + ListDataSource.
        mountItems = null

        await waitForPhaseApplied(mountPhase, PHASE_TIMEOUT_MS)
        await waitForPhaseFirstBind(mountPhase, PHASE_TIMEOUT_MS)
        const mountResult = finalizePhase(mountPhase)
        phases.push(mountResult)
        if (mountResult.hooksTriggered === false) {
          throw new Error('applySnapshot wrapper hook did not trigger during mount!')
        }
        hermesAfterMount = readHermesStats()

        // 2. Idle memory after mount
        setStatus(
          `N=${n} mount=${mountResult.totalMs.toFixed(1)}ms (js=${mountResult.jsTotalMs.toFixed(1)}ms) settling...`,
        )
        await waitFrames(2)
        await sleep(idleSettleMs)
        hermesIdle = readHermesStats()

        if (reportToServer) {
          // Server blocks this response while capturing footprint / dumpsys meminfo.
          await postJson('/idle', {
            runId: config.runId,
            platform: Platform.OS,
            n,
            hermesBoot,
            hermesAfterMount,
            hermesIdle,
          })
        }

        // Helper to mount a fresh N-row List before each update scenario.
        const prepareUpdateSource = async (
          withComparator: boolean,
          baseItems: readonly ListItem<BenchRowTypes>[],
          recordMountScenario?: string,
        ): Promise<ListDataSource<BenchRowTypes>> => {
          await unmountSource(currentSource)
          currentSource = null
          const ds = instrumentDataSource(
            createListDataSource<BenchRowTypes>(
              withComparator ? { isContentEqualByType: ROW_COMPARATOR } : {},
            ),
          )
          currentSource = ds
          const prepPhase = beginPhase({
            scenario: recordMountScenario ?? '_prep_mount',
            isMount: true,
            n,
            animated: false,
            hasComparator: withComparator,
          })
          const t0 = performance.now()
          prepPhase.tStart = t0
          ds.replaceData(baseItems, false)
          const t1 = performance.now()
          markReplaceDataBounds(prepPhase, t0, t1)
          mountSource(ds)
          await waitForPhaseApplied(prepPhase, PHASE_TIMEOUT_MS)
          await waitForPhaseFirstBind(prepPhase, PHASE_TIMEOUT_MS)
          const res = finalizePhase(prepPhase)
          if (recordMountScenario !== undefined) {
            phases.push(res)
          }
          await waitFrames(2)
          await sleep(200)
          return ds
        }

        const runUpdate = async (
          ds: ListDataSource<BenchRowTypes>,
          nextItems: readonly ListItem<BenchRowTypes>[],
          scenario: string,
          animated: boolean,
          hasComparator: boolean,
        ): Promise<PhaseMeasurement> => {
          const phase = beginPhase({
            scenario,
            isMount: false,
            n,
            animated,
            hasComparator,
          })
          const t0 = performance.now()
          phase.tStart = t0
          ds.replaceData(nextItems, animated)
          const t1 = performance.now()
          markReplaceDataBounds(phase, t0, t1)
          await waitForPhaseApplied(phase, PHASE_TIMEOUT_MS)
          const res = finalizePhase(phase)
          if (res.hooksTriggered === false) {
            throw new Error(`applySnapshot hook did not trigger during ${scenario}!`)
          }
          phases.push(res)
          return res
        }

        // Build base snapshot items directly from mounted source so object refs stay identical
        // for the first update (update_nocomp_instant), then reuse across the other 3 updates.
        const currentSnapshotItems: ListItem<BenchRowTypes>[] = dsMount
          .getSnapshot()
          .entries.map((entry) => entry.item)
        const nextNoCompInstant = makeUpdatedItems(currentSnapshotItems, changedIndex, 'upd-ni')
        await waitFrames(1)
        await sleep(150)

        // 3a. Update without comparator, not animated (directly on the mounted source)
        await runUpdate(dsMount, nextNoCompInstant, 'update_nocomp_instant', false, false)

        // 3b. Update without comparator, animated
        const dsNoCompAnim = await prepareUpdateSource(false, currentSnapshotItems)
        const nextNoCompAnim = makeUpdatedItems(currentSnapshotItems, changedIndex, 'upd-na')
        await runUpdate(dsNoCompAnim, nextNoCompAnim, 'update_nocomp_anim', true, false)

        // 3c. Update with comparator, not animated (also record mount_comp for completeness)
        const dsCompInstant = await prepareUpdateSource(true, currentSnapshotItems, 'mount_comp')
        const nextCompInstant = makeUpdatedItems(currentSnapshotItems, changedIndex, 'upd-ci')
        await runUpdate(dsCompInstant, nextCompInstant, 'update_comp_instant', false, true)

        // 3d. Update with comparator, animated
        const dsCompAnim = await prepareUpdateSource(true, currentSnapshotItems)
        const nextCompAnim = makeUpdatedItems(currentSnapshotItems, changedIndex, 'upd-ca')
        await runUpdate(dsCompAnim, nextCompAnim, 'update_comp_anim', true, true)

        const payload = {
          runId: config.runId,
          mode: 'bench',
          platform: Platform.OS,
          n,
          ok: getGlobalErrors().length === 0,
          errors: getGlobalErrors(),
          hermesBoot,
          hermesAfterMount,
          hermesIdle,
          phases,
        }

        console.log(`[BENCH_RESULT] ${JSON.stringify(payload)}`)
        setStatus(
          `DONE N=${n} | mount ${mountResult.totalMs.toFixed(1)}ms | heap ${((hermesIdle.allocatedBytes ?? 0) / 1048576).toFixed(1)}MB | errs=${payload.errors.length}`,
        )
        if (reportToServer) {
          await postJson('/result', payload)
        }
      } catch (err) {
        recordGlobalError('runBench', err)
        const payload = {
          runId: config.runId,
          mode: 'bench',
          platform: Platform.OS,
          n,
          ok: false,
          errors: getGlobalErrors(),
          hermesBoot,
          hermesAfterMount,
          hermesIdle,
          phases,
        }
        console.error(`[BENCH_ERROR] ${JSON.stringify(payload)}`)
        setStatus(`ERROR N=${n}: ${payload.errors[0] ?? 'unknown'}`)
        if (reportToServer) {
          try {
            await postJson('/result', payload)
          } catch {
            // ignore secondary reporting failure
          }
        }
      } finally {
        clearActivePhase()
        runningRef.current = false
      }
    },
    [mountSource, unmountSource],
  )

  const runCorrectness = useCallback(
    async (config: BenchConfig, reportToServer: boolean) => {
      if (runningRef.current) return
      runningRef.current = true
      clearGlobalErrors()
      clearActivePhase()

      const steps: CorrectnessStepResult[] = []
      let currentSource: ListDataSource<BenchRowTypes> | null = null

      try {
        setStatus('Correctness: starting...')
        await waitFrames(2)
        await sleep(100)

        const ds = instrumentDataSource(createListDataSource<BenchRowTypes>())
        currentSource = ds

        // Step 1: Mount 60 fixed-height rows so rows 0..~16 are visible on screen.
        const initial = makeFixedHeightItems(60)
        const p1 = beginPhase({
          scenario: 'corr_mount_60',
          isMount: true,
          n: 60,
          animated: false,
          hasComparator: false,
          trackOutgoing: true,
        })
        const t1a = performance.now()
        ds.replaceData(initial, false)
        markReplaceDataBounds(p1, t1a, performance.now())
        mountSource(ds)
        await waitForPhaseApplied(p1, PHASE_TIMEOUT_MS)
        await waitForPhaseFirstBind(p1, PHASE_TIMEOUT_MS)
        const r1 = finalizePhase(p1)
        steps.push({
          name: r1.scenario,
          itemCount: ds.itemCount,
          bindCount: r1.bindCount,
          outgoingBindCount: r1.outgoingBindCount,
          onAppliedMs: r1.onAppliedMs,
          totalMs: r1.totalMs,
          errors: r1.errors,
          boundSample: getActiveSlotSnapshot().slice(0, 12),
        })
        await waitFrames(2)
        await sleep(300)

        // Step 2: Animated replaceData removing visible rows 1 and 3 (without comparator, so UIKit
        // also reconfigures retained rows while removing outgoing visible rows).
        const afterRemove13 = initial.filter((_, i) => i !== 1 && i !== 3)
        const p2 = beginPhase({
          scenario: 'corr_anim_remove_1_3_nocomp',
          isMount: false,
          n: afterRemove13.length,
          animated: true,
          hasComparator: false,
          trackOutgoing: true,
        })
        const t2a = performance.now()
        ds.replaceData(afterRemove13, true)
        markReplaceDataBounds(p2, t2a, performance.now())
        await waitForPhaseApplied(p2, PHASE_TIMEOUT_MS)
        const r2 = finalizePhase(p2)
        steps.push({
          name: r2.scenario,
          itemCount: ds.itemCount,
          bindCount: r2.bindCount,
          outgoingBindCount: r2.outgoingBindCount,
          onAppliedMs: r2.onAppliedMs,
          totalMs: r2.totalMs,
          errors: r2.errors,
          boundSample: getActiveSlotSnapshot().slice(0, 12),
        })
        await waitFrames(2)
        await sleep(400)

        // Step 3: Animated removeItem(0) (top visible row).
        const p3 = beginPhase({
          scenario: 'corr_anim_remove_item_0',
          isMount: false,
          n: ds.itemCount - 1,
          animated: true,
          hasComparator: false,
          trackOutgoing: true,
        })
        const t3a = performance.now()
        ds.removeItem(0)
        markReplaceDataBounds(p3, t3a, performance.now())
        await waitForPhaseApplied(p3, PHASE_TIMEOUT_MS)
        const r3 = finalizePhase(p3)
        steps.push({
          name: r3.scenario,
          itemCount: ds.itemCount,
          bindCount: r3.bindCount,
          outgoingBindCount: r3.outgoingBindCount,
          onAppliedMs: r3.onAppliedMs,
          totalMs: r3.totalMs,
          errors: r3.errors,
          boundSample: getActiveSlotSnapshot().slice(0, 12),
        })
        await waitFrames(2)
        await sleep(400)

        // Step 4: Animated replaceData removing visible rows, swapping two visible rows,
        // and updating a visible row.
        const step4Items = ds
          .getSnapshot()
          .entries.map((e) => e.item)
          .filter((item) => item.key !== '4' && item.key !== '6')
        if (step4Items.length >= 4) {
          const tmp = step4Items[0]!
          step4Items[0] = step4Items[2]!
          step4Items[2] = {
            key: tmp.key,
            type: 'row',
            data: { title: `${tmp.data.title} (edited)` },
            height: ROW_HEIGHT,
          }
        }
        const p4 = beginPhase({
          scenario: 'corr_anim_remove_swap_edit',
          isMount: false,
          n: step4Items.length,
          animated: true,
          hasComparator: false,
          trackOutgoing: true,
        })
        const t4a = performance.now()
        ds.replaceData(step4Items, true)
        markReplaceDataBounds(p4, t4a, performance.now())
        await waitForPhaseApplied(p4, PHASE_TIMEOUT_MS)
        const r4 = finalizePhase(p4)
        steps.push({
          name: r4.scenario,
          itemCount: ds.itemCount,
          bindCount: r4.bindCount,
          outgoingBindCount: r4.outgoingBindCount,
          onAppliedMs: r4.onAppliedMs,
          totalMs: r4.totalMs,
          errors: r4.errors,
          boundSample: getActiveSlotSnapshot().slice(0, 12),
        })
        await waitFrames(2)
        await sleep(400)

        // Step 5: With comparator, mount 500 rows then remove visible rows 0, 1, 2, 5, 7 animated.
        await unmountSource(currentSource)
        const dsComp = instrumentDataSource(
          createListDataSource<BenchRowTypes>({ isContentEqualByType: ROW_COMPARATOR }),
        )
        currentSource = dsComp
        const items500 = makeFixedHeightItems(500)
        const p5a = beginPhase({
          scenario: 'corr_comp_mount_500',
          isMount: true,
          n: 500,
          animated: false,
          hasComparator: true,
          trackOutgoing: true,
        })
        const t5a = performance.now()
        dsComp.replaceData(items500, false)
        markReplaceDataBounds(p5a, t5a, performance.now())
        mountSource(dsComp)
        await waitForPhaseApplied(p5a, PHASE_TIMEOUT_MS)
        await waitForPhaseFirstBind(p5a, PHASE_TIMEOUT_MS)
        finalizePhase(p5a)
        await waitFrames(2)
        await sleep(300)

        const removedSet = new Set(['0', '1', '2', '5', '7'])
        const items500After = items500.filter((item) => removedSet.has(item.key) === false)
        const p5b = beginPhase({
          scenario: 'corr_comp_anim_remove_visible',
          isMount: false,
          n: items500After.length,
          animated: true,
          hasComparator: true,
          trackOutgoing: true,
        })
        const t5b = performance.now()
        dsComp.replaceData(items500After, true)
        markReplaceDataBounds(p5b, t5b, performance.now())
        await waitForPhaseApplied(p5b, PHASE_TIMEOUT_MS)
        const r5b = finalizePhase(p5b)
        steps.push({
          name: r5b.scenario,
          itemCount: dsComp.itemCount,
          bindCount: r5b.bindCount,
          outgoingBindCount: r5b.outgoingBindCount,
          onAppliedMs: r5b.onAppliedMs,
          totalMs: r5b.totalMs,
          errors: r5b.errors,
          boundSample: getActiveSlotSnapshot().slice(0, 12),
        })
        await waitFrames(2)
        await sleep(400)

        // Step 6: Clear all rows animated, then restore clean final list (Row 0, Row 2, Row 3...)
        // so screenshot clearly confirms rendered rows after removing Row 1.
        const p6 = beginPhase({
          scenario: 'corr_comp_anim_clear',
          isMount: false,
          n: 0,
          animated: true,
          hasComparator: true,
          trackOutgoing: true,
        })
        const t6 = performance.now()
        dsComp.replaceData([], true)
        markReplaceDataBounds(p6, t6, performance.now())
        await waitForPhaseApplied(p6, PHASE_TIMEOUT_MS)
        const r6 = finalizePhase(p6)
        steps.push({
          name: r6.scenario,
          itemCount: dsComp.itemCount,
          bindCount: r6.bindCount,
          outgoingBindCount: r6.outgoingBindCount,
          onAppliedMs: r6.onAppliedMs,
          totalMs: r6.totalMs,
          errors: r6.errors,
          boundSample: getActiveSlotSnapshot().slice(0, 12),
        })
        await waitFrames(2)
        await sleep(300)

        const items25 = makeFixedHeightItems(25)
        const p7a = beginPhase({
          scenario: 'corr_final_mount_25',
          isMount: false,
          n: 25,
          animated: false,
          hasComparator: true,
          trackOutgoing: true,
        })
        const t7a = performance.now()
        dsComp.replaceData(items25, false)
        markReplaceDataBounds(p7a, t7a, performance.now())
        await waitForPhaseApplied(p7a, PHASE_TIMEOUT_MS)
        finalizePhase(p7a)
        await waitFrames(2)
        await sleep(250)

        const items24 = items25.filter((item) => item.key !== '1')
        const p7b = beginPhase({
          scenario: 'corr_final_anim_remove_row_1',
          isMount: false,
          n: 24,
          animated: true,
          hasComparator: true,
          trackOutgoing: true,
        })
        const t7b = performance.now()
        dsComp.replaceData(items24, true)
        markReplaceDataBounds(p7b, t7b, performance.now())
        await waitForPhaseApplied(p7b, PHASE_TIMEOUT_MS)
        const r7b = finalizePhase(p7b)
        steps.push({
          name: r7b.scenario,
          itemCount: dsComp.itemCount,
          bindCount: r7b.bindCount,
          outgoingBindCount: r7b.outgoingBindCount,
          onAppliedMs: r7b.onAppliedMs,
          totalMs: r7b.totalMs,
          errors: r7b.errors,
          boundSample: getActiveSlotSnapshot().slice(0, 12),
        })
        await waitFrames(2)
        await sleep(350)

        const totalOutgoing = steps.reduce((sum, s) => sum + s.outgoingBindCount, 0)
        const allErrors = getGlobalErrors()
        const firstKeys = dsComp
          .getSnapshot()
          .entries.slice(0, 6)
          .map((e) => e.item.key)
        const ok =
          allErrors.length === 0 &&
          dsComp.itemCount === 24 &&
          firstKeys.join(',') === '0,2,3,4,5,6'

        setStatus(
          `CORRECTNESS ${ok ? 'PASS' : 'FAIL'} | errs=${allErrors.length} | outgoing=${totalOutgoing} | first=${firstKeys.join(',')}`,
        )
        await waitFrames(2)

        const payload = {
          runId: config.runId,
          mode: 'correctness',
          platform: Platform.OS,
          n: config.n,
          ok,
          errors: allErrors,
          totalOutgoingBinds: totalOutgoing,
          finalCount: dsComp.itemCount,
          finalFirstKeys: firstKeys,
          steps,
        }
        console.log(`[BENCH_CORRECTNESS] ${JSON.stringify(payload)}`)
        if (reportToServer) {
          await postJson('/result', payload)
        }
      } catch (err) {
        recordGlobalError('runCorrectness', err)
        const payload = {
          runId: config.runId,
          mode: 'correctness',
          platform: Platform.OS,
          n: config.n,
          ok: false,
          errors: getGlobalErrors(),
          steps,
        }
        console.error(`[BENCH_CORRECTNESS_ERROR] ${JSON.stringify(payload)}`)
        setStatus(`CORRECTNESS ERROR: ${payload.errors[0] ?? 'unknown'}`)
        if (reportToServer) {
          try {
            await postJson('/result', payload)
          } catch {
            // ignore
          }
        }
      } finally {
        clearActivePhase()
        runningRef.current = false
      }
    },
    [mountSource, unmountSource],
  )

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const config = await fetchConfig()
      if (cancelled) return
      if (config === null) {
        setManualMode(true)
        setStatus('Manual mode (no coordinator at 127.0.0.1:19876)')
        return
      }
      if (config.mode === 'demo') {
        setDemoConfig({
          runId: config.runId,
          pauseMs: config.pauseMs ?? 1500,
          reportToServer: true,
        })
      } else if (config.mode === 'correctness') {
        await runCorrectness(config, true)
      } else {
        await runBench(config, true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [runBench, runCorrectness])

  const handleDemoReady = useCallback(async () => {
    if (demoConfig === null || !demoConfig.reportToServer) return
    await postJson('/demo-ready', {
      runId: demoConfig.runId,
      platform: Platform.OS,
    })
  }, [demoConfig])

  const handleDemoDone = useCallback(
    async (result: DemoResult) => {
      if (demoConfig === null || !demoConfig.reportToServer) return
      await postJson('/result', result)
    },
    [demoConfig],
  )

  if (demoConfig !== null) {
    return (
      <RemovalDemoScreen
        runId={demoConfig.runId}
        pauseMs={demoConfig.pauseMs}
        showControls={!demoConfig.reportToServer}
        onReadyToRecord={demoConfig.reportToServer ? handleDemoReady : undefined}
        onDone={demoConfig.reportToServer ? handleDemoDone : undefined}
        onBack={
          demoConfig.reportToServer
            ? undefined
            : () => {
                setDemoConfig(null)
              }
        }
      />
    )
  }

  return (
    <View
      layout={{
        flex: 1,
        paddingTop: insets.top,
        paddingRight: insets.right,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
      }}
      style={{ background: '#ffffff' }}
    >
      <View
        layout={{ paddingHorizontal: 12, paddingVertical: 8 }}
        style={{ background: 'rgba(120, 120, 128, 0.12)' }}
      >
        <Text color="#111827">{status}</Text>
        {manualMode && (
          <View layout={{ marginTop: 8 }}>
            <View layout={{ flexDirection: 'row' }}>
              <ActionChip
                label="100"
                onPress={() => void runBench({ runId: 'manual-100', mode: 'bench', n: 100 }, false)}
              />
              <ActionChip
                label="1k"
                onPress={() => void runBench({ runId: 'manual-1k', mode: 'bench', n: 1000 }, false)}
              />
              <ActionChip
                label="10k"
                onPress={() => void runBench({ runId: 'manual-10k', mode: 'bench', n: 10000 }, false)}
              />
              <ActionChip
                label="100k"
                onPress={() => void runBench({ runId: 'manual-100k', mode: 'bench', n: 100000 }, false)}
              />
              <ActionChip
                label="Corr"
                onPress={() =>
                  void runCorrectness({ runId: 'manual-corr', mode: 'correctness', n: 60 }, false)
                }
              />
            </View>
            <View layout={{ flexDirection: 'row', marginTop: 6 }}>
              <ActionChip
                label="Removal demo"
                onPress={() =>
                  setDemoConfig({
                    runId: 'manual-demo',
                    pauseMs: 1500,
                    reportToServer: false,
                  })
                }
              />
            </View>
          </View>
        )}
      </View>
      <View layout={{ flex: 1 }}>
        {activeList !== null && (
          <List
            key={activeList.id}
            dataSource={activeList.dataSource}
            renderers={renderers}
            estimatedItemSize={ROW_HEIGHT}
            layout={{ flex: 1 }}
          />
        )}
      </View>
    </View>
  )
}
