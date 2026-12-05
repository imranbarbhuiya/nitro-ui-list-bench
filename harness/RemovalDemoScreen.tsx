import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Platform } from 'nitro-ui-core'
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
import { Text } from './Text'
import {
  beginPhase,
  clearActivePhase,
  clearGlobalErrors,
  finalizePhase,
  getGlobalErrors,
  instrumentDataSource,
  markReplaceDataBounds,
  recordGlobalError,
  startErrorCapture,
  waitForPhaseApplied,
  waitForPhaseFirstBind,
} from './listBenchHooks'

const DEMO_ROW_HEIGHT = 48
const DEMO_ROW_COUNT = 30
const DEMO_TIMEOUT_MS = 30_000
const OUTSIDE_SNAPSHOT_TEXT = 'Native List requested an item outside its snapshot'

type DemoRowTypes = {
  row: {
    title: string
    isNew?: boolean
  }
}

type BannerTone = 'neutral' | 'pending' | 'applied' | 'ok' | 'error'

export interface DemoStepLog {
  name: string
  caption: string
  announcedAtMs: number
  appliedAtMs: number
  onAppliedMs: number
  totalMs: number
  outgoingBindCount: number
  itemCount: number
  firstKeys: string[]
  errors: string[]
}

export interface DemoResult {
  runId: string
  mode: 'demo'
  platform: string
  ok: boolean
  outsideSnapshotSeen: boolean
  errors: string[]
  totalOutgoingBinds: number
  finalCount: number
  finalFirstKeys: string[]
  steps: DemoStepLog[]
}

const DEMO_COMPARATOR = {
  row: (
    previous: ListItem<DemoRowTypes, 'row'>,
    next: ListItem<DemoRowTypes, 'row'>,
  ) =>
    previous.data.title === next.data.title &&
    previous.data.isNew === next.data.isNew,
}

const BANNER_COLORS: Record<BannerTone, { bg: string; border: string; text: string }> = {
  neutral: { bg: '#f1f5f9', border: '#cbd5e1', text: '#0f172a' },
  pending: { bg: '#fef3c7', border: '#f59e0b', text: '#78350f' },
  applied: { bg: '#e0f2fe', border: '#38bdf8', text: '#0c4a6e' },
  ok: { bg: '#dcfce7', border: '#22c55e', text: '#14532d' },
  error: { bg: '#fee2e2', border: '#ef4444', text: '#7f1d1d' },
}

const DemoRow = memo(function DemoRow({
  itemKey,
  title,
  isNew,
}: {
  itemKey: string
  title: string
  isNew: boolean
}) {
  const numericKey = Number(itemKey)
  const even = Number.isFinite(numericKey) ? numericKey % 2 === 0 : false
  const background = isNew ? '#dcfce7' : even ? '#eff6ff' : '#f8fafc'

  return (
    <View
      layout={{
        height: DEMO_ROW_HEIGHT,
        justifyContent: 'space-between',
      }}
      style={{ background }}
    >
      <View
        layout={{
          flex: 1,
          paddingHorizontal: 16,
          justifyContent: 'center',
        }}
      >
        <Text
          fontSize={16}
          fontWeight={isNew ? 'semibold' : 'regular'}
          color={isNew ? '#14532d' : '#0f172a'}
        >
          {title}
        </Text>
      </View>
      <View layout={{ height: 1 }} style={{ background: '#dbe3ef' }} />
    </View>
  )
})

const demoRenderers: ListRenderers<DemoRowTypes> = {
  row: ({ item }) => (
    <DemoRow
      itemKey={item.key}
      title={item.data.title}
      isNew={item.data.isNew === true}
    />
  ),
}

function makeDemoItems(count: number): ListItem<DemoRowTypes>[] {
  const items = new Array<ListItem<DemoRowTypes>>(count)
  for (let i = 0; i < count; i += 1) {
    items[i] = {
      key: `${i}`,
      type: 'row',
      data: { title: `Row ${i}` },
      height: DEMO_ROW_HEIGHT,
    }
  }
  return items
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

function DemoButton({ label, onPress }: { label: string; onPress: () => void }) {
  const gestures = useMemo(() => {
    const tap = new TapGestureRecognizer()
    tap.onTap = onPress
    return [tap]
  }, [onPress])

  return (
    <Text
      fontSize={13}
      fontWeight="medium"
      color="#0f172a"
      layout={{ paddingHorizontal: 10, paddingVertical: 6, marginRight: 8 }}
      style={{ background: '#e2e8f0', cornerRadius: 6 }}
      gestureRecognizers={gestures}
    >
      {label}
    </Text>
  )
}

export function RemovalDemoScreen({
  runId,
  pauseMs = 1500,
  showControls = false,
  onReadyToRecord,
  onDone,
  onBack,
}: {
  runId: string
  pauseMs?: number
  showControls?: boolean
  onReadyToRecord?: () => Promise<void>
  onDone?: (result: DemoResult) => Promise<void>
  onBack?: () => void
}) {
  const insets = useSafeAreaInsets()
  const [caption, setCaption] = useState(`Initial list: ${DEMO_ROW_COUNT} rows (Row 0 to Row ${DEMO_ROW_COUNT - 1})`)
  const [detail, setDetail] = useState(`Rows: ${DEMO_ROW_COUNT} | Errors: 0`)
  const [tone, setTone] = useState<BannerTone>('neutral')
  const [running, setRunning] = useState(false)
  const [activeList, setActiveList] = useState<{
    id: number
    dataSource: ListDataSource<DemoRowTypes>
  } | null>(null)

  const listIdRef = useRef(0)
  const sourceRef = useRef<ListDataSource<DemoRowTypes> | null>(null)
  const cancelledRef = useRef(false)
  const runSeqRef = useRef(0)

  const playDemo = useCallback(async () => {
    const seq = runSeqRef.current + 1
    runSeqRef.current = seq
    const isStale = () => cancelledRef.current || runSeqRef.current !== seq

    setRunning(true)
    clearGlobalErrors()
    clearActivePhase()
    const stopCapture = startErrorCapture()
    const steps: DemoStepLog[] = []

    const releasePrevious = async () => {
      if (sourceRef.current !== null) {
        const prev = sourceRef.current
        sourceRef.current = null
        setActiveList(null)
        await waitFrames(2)
        prev.release()
      }
    }

    let ds: ListDataSource<DemoRowTypes> | null = null
    try {
      await releasePrevious()
      if (isStale()) return

      ds = instrumentDataSource(
        createListDataSource<DemoRowTypes>({
          isContentEqualByType: DEMO_COMPARATOR,
        }),
      )
      sourceRef.current = ds

      let currentItems = makeDemoItems(DEMO_ROW_COUNT)
      setTone('neutral')
      setCaption(`Initial list: ${DEMO_ROW_COUNT} rows (Row 0 to Row ${DEMO_ROW_COUNT - 1})`)
      setDetail(`Rows: ${DEMO_ROW_COUNT} | Errors: 0`)

      const mountPhase = beginPhase({
        scenario: 'demo_mount',
        isMount: true,
        n: currentItems.length,
        animated: false,
        hasComparator: true,
        trackOutgoing: true,
      })
      const tMount = performance.now()
      ds.replaceData(currentItems, false)
      markReplaceDataBounds(mountPhase, tMount, performance.now())
      listIdRef.current += 1
      setActiveList({ id: listIdRef.current, dataSource: ds })
      await waitForPhaseApplied(mountPhase, DEMO_TIMEOUT_MS)
      await waitForPhaseFirstBind(mountPhase, DEMO_TIMEOUT_MS)
      finalizePhase(mountPhase)
      await waitFrames(3)
      await sleep(250)
      if (isStale()) return

      if (onReadyToRecord !== undefined) {
        await onReadyToRecord()
      } else {
        await sleep(pauseMs)
      }
      if (isStale()) return

      const tOrigin = performance.now()

      const plannedSteps: Array<{
        name: string
        pendingCaption: string
        doneCaption: string
        transform: (items: readonly ListItem<DemoRowTypes>[]) => ListItem<DemoRowTypes>[]
      }> = [
        {
          name: 'remove_middle_row',
          pendingCaption: 'Step 1/4: Removing Row 4 (animated)',
          doneCaption: 'Step 1/4: Removed Row 4',
          transform: (items) => items.filter((item) => item.key !== '4'),
        },
        {
          name: 'remove_first_row',
          pendingCaption: 'Step 2/4: Removing first row, Row 0 (animated)',
          doneCaption: 'Step 2/4: Removed Row 0',
          transform: (items) => items.filter((item) => item.key !== '0'),
        },
        {
          name: 'remove_two_rows',
          pendingCaption: 'Step 3/4: Removing Row 2 and Row 5 (animated)',
          doneCaption: 'Step 3/4: Removed Row 2 and Row 5',
          transform: (items) => items.filter((item) => item.key !== '2' && item.key !== '5'),
        },
        {
          name: 'remove_and_insert_row',
          pendingCaption: 'Step 4/4: Removing Row 6, inserting Row 30 (animated)',
          doneCaption: 'Step 4/4: Removed Row 6, inserted Row 30',
          transform: (items) => {
            const withoutSix = items.filter((item) => item.key !== '6')
            const inserted: ListItem<DemoRowTypes> = {
              key: '30',
              type: 'row',
              data: { title: 'Row 30 (new)', isNew: true },
              height: DEMO_ROW_HEIGHT,
            }
            return [
              ...withoutSix.slice(0, 1),
              inserted,
              ...withoutSix.slice(1),
            ]
          },
        },
      ]

      for (const step of plannedSteps) {
        const announcedAtMs = performance.now() - tOrigin
        setTone('pending')
        setCaption(step.pendingCaption)
        setDetail(`Rows: ${ds.itemCount} | Errors: ${getGlobalErrors().length}`)
        await waitFrames(2)
        await sleep(pauseMs)
        if (isStale()) return

        const nextItems = step.transform(currentItems)
        const phase = beginPhase({
          scenario: `demo_${step.name}`,
          isMount: false,
          n: nextItems.length,
          animated: true,
          hasComparator: true,
          trackOutgoing: true,
        })
        const tStart = performance.now()
        ds.replaceData(nextItems, true)
        markReplaceDataBounds(phase, tStart, performance.now())
        await waitForPhaseApplied(phase, DEMO_TIMEOUT_MS)
        const measured = finalizePhase(phase)
        currentItems = nextItems

        const firstKeys = ds
          .getSnapshot()
          .entries.slice(0, 8)
          .map((entry) => entry.item.key)
        const appliedAtMs = performance.now() - tOrigin
        steps.push({
          name: step.name,
          caption: step.pendingCaption,
          announcedAtMs,
          appliedAtMs,
          onAppliedMs: measured.onAppliedMs,
          totalMs: measured.totalMs,
          outgoingBindCount: measured.outgoingBindCount,
          itemCount: ds.itemCount,
          firstKeys,
          errors: measured.errors,
        })

        const errCount = getGlobalErrors().length
        if (errCount > 0) {
          setTone('error')
          setCaption(`Error: ${getGlobalErrors()[0] ?? 'unknown'}`)
          setDetail(`Rows: ${ds.itemCount} | Errors: ${errCount}`)
          break
        }
        setTone('applied')
        setCaption(step.doneCaption)
        setDetail(`Rows: ${ds.itemCount} | Errors: 0`)
        await waitFrames(2)
        await sleep(pauseMs)
        if (isStale()) return
      }

      const finalFirstKeys = ds
        .getSnapshot()
        .entries.slice(0, 6)
        .map((entry) => entry.item.key)
      const expectedKeys = '1,30,3,7,8,9'
      if (getGlobalErrors().length === 0) {
        if (ds.itemCount !== 26 || finalFirstKeys.join(',') !== expectedKeys) {
          recordGlobalError(
            'demo-check',
            `Unexpected snapshot: count=${ds.itemCount}, firstKeys=${finalFirstKeys.join(',')}`,
          )
        }
      }

      const allErrors = getGlobalErrors()
      const outsideSnapshotSeen = allErrors.some((msg) =>
        msg.includes(OUTSIDE_SNAPSHOT_TEXT),
      )
      const ok = allErrors.length === 0 && !outsideSnapshotSeen
      const totalOutgoingBinds = steps.reduce((sum, s) => sum + s.outgoingBindCount, 0)

      if (ok) {
        setTone('ok')
        setCaption('Done, no errors')
        setDetail(`Rows: ${ds.itemCount} | 4 animated updates | Errors: 0`)
      } else {
        setTone('error')
        setCaption(`Error: ${allErrors[0] ?? 'unknown'}`)
        setDetail(`Rows: ${ds.itemCount} | Errors: ${allErrors.length}`)
      }

      await waitFrames(3)
      await sleep(2000)
      if (isStale()) return

      const result: DemoResult = {
        runId,
        mode: 'demo',
        platform: Platform.OS,
        ok,
        outsideSnapshotSeen,
        errors: allErrors,
        totalOutgoingBinds,
        finalCount: ds.itemCount,
        finalFirstKeys,
        steps,
      }
      console.log(`[BENCH_DEMO] ${JSON.stringify(result)}`)
      await onDone?.(result)
    } catch (err) {
      recordGlobalError('demo', err)
      const allErrors = getGlobalErrors()
      const outsideSnapshotSeen = allErrors.some((msg) =>
        msg.includes(OUTSIDE_SNAPSHOT_TEXT),
      )
      setTone('error')
      setCaption(`Error: ${allErrors[0] ?? 'unknown'}`)
      setDetail(`Rows: ${ds?.itemCount ?? 0} | Errors: ${allErrors.length}`)
      await waitFrames(3)
      await sleep(1500)
      if (!isStale()) {
        const result: DemoResult = {
          runId,
          mode: 'demo',
          platform: Platform.OS,
          ok: false,
          outsideSnapshotSeen,
          errors: allErrors,
          totalOutgoingBinds: steps.reduce((sum, s) => sum + s.outgoingBindCount, 0),
          finalCount: ds?.itemCount ?? 0,
          finalFirstKeys: ds
            ? ds
                .getSnapshot()
                .entries.slice(0, 6)
                .map((entry) => entry.item.key)
            : [],
          steps,
        }
        console.log(`[BENCH_DEMO_ERROR] ${JSON.stringify(result)}`)
        await onDone?.(result)
      }
    } finally {
      stopCapture()
      clearActivePhase()
      if (!isStale()) {
        setRunning(false)
      }
    }
  }, [onDone, onReadyToRecord, pauseMs, runId])

  useEffect(() => {
    cancelledRef.current = false
    void playDemo()
    return () => {
      cancelledRef.current = true
      clearActivePhase()
      if (sourceRef.current !== null) {
        sourceRef.current.release()
        sourceRef.current = null
      }
    }
  }, [playDemo])

  const palette = BANNER_COLORS[tone]
  const platformLabel = Platform.OS === 'ios' ? 'iOS' : 'Android'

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
        layout={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10 }}
        style={{ background: palette.bg }}
      >
        <Text fontSize={12} fontWeight="medium" color="#475569" numberOfLines={1}>
          {`NitroUI List | Animated replaceData demo | ${platformLabel}`}
        </Text>
        <View layout={{ height: 48, justifyContent: 'center', marginTop: 4 }}>
          <Text
            fontSize={17}
            fontWeight="semibold"
            color={palette.text}
            numberOfLines={2}
            lineHeight={22}
          >
            {caption}
          </Text>
        </View>
        <Text fontSize={13} color="#334155" numberOfLines={1}>
          {detail}
        </Text>
        {showControls && (
          <View layout={{ flexDirection: 'row', marginTop: 10 }}>
            <DemoButton
              label={running ? 'Running...' : 'Replay'}
              onPress={() => {
                if (!running) void playDemo()
              }}
            />
            {onBack !== undefined && (
              <DemoButton label="Back" onPress={onBack} />
            )}
          </View>
        )}
      </View>
      <View layout={{ height: 2 }} style={{ background: palette.border }} />
      <View layout={{ flex: 1 }}>
        {activeList !== null && (
          <List
            key={activeList.id}
            dataSource={activeList.dataSource}
            renderers={demoRenderers}
            estimatedItemSize={DEMO_ROW_HEIGHT}
            layout={{ flex: 1 }}
          />
        )}
      </View>
    </View>
  )
}
