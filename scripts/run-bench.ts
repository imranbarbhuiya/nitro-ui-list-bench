import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const BENCH_ROOT = resolve(import.meta.dir, '..')

const IOS_BUNDLE_ID = 'com.margelo.NitroUI-Example'
const ANDROID_PKG = 'com.margelo.nitroui.example'
const DEFAULT_PORT = 19876

const USAGE = `Usage: bun scripts/run-bench.ts --platform ios|android --device <id> [options]

Options:
  --platform <target>        ios | android (required)
  --device <id>              iOS Simulator UDID or Android adb serial (required)
  --variants <list>          Comma-separated name=commit pairs or names from manifest.json
                             (default: all variants in <builds-dir>/manifest.json)
  --agent-device-cmd <cmd>   Command prefix for agent-device (or env AGENT_DEVICE_CMD).
                             Defaults to:
                               iOS:     agent-device --platform ios --udid <device>
                               Android: agent-device --platform android --serial <device>
  --mode <mode>              bench | correctness | demo (default: bench)
  --sizes <list>             List sizes for bench mode (default: 100,1000,10000,100000)
  --warmups <n>              Warmup rounds per size (default: 1)
  --runs <n>                 Measured rounds per size (default: 5)
  --idle-ms <n>              Idle settle window after mount in ms (default: 800)
  --pause-ms <n>             Pause duration in demo mode in ms (default: 1500)
  --record <path>            Output MP4 path when running --mode demo
  --record-scope <scope>     agent-device record scope: device | app (default: device)
  --timeout-ms <n>           Per-launch timeout in ms (default: 150000)
  --port <n>                 Local coordinator port (default: 19876)
  --builds-dir <path>        Directory with built apps (default: ./builds)
  --raw-dir <path>           Directory for per-launch JSON output (default: ./raw)
  --meta-dir <path>          Directory for env and correctness metadata (default: ./meta)
  --screenshots-dir <path>   Directory for correctness screenshots (default: ./screenshots)
  --csv <path>               Output CSV path for bench mode (default: ./results.csv)
  --append                   Append to existing CSV instead of overwriting
  --no-save-raw              Skip writing per-launch JSON files into --raw-dir
  --no-save-meta             Skip writing env/correctness JSON files into --meta-dir
  -h, --help                 Show this help message
`

const CSV_HEADER = [
  'timestamp',
  'platform',
  'run_id',
  'variant',
  'sha',
  'n',
  'round',
  'is_warmup',
  'order_in_round',
  'scenario',
  'animated',
  'has_comparator',
  'replace_data_ms',
  'replace_data_return_ms',
  'apply_prep_ms',
  'native_apply_call_ms',
  'on_applied_ms',
  'js_total_ms',
  'total_ms',
  'first_bind_ms',
  'last_bind_ms',
  'total_with_bind_ms',
  'bind_count',
  'bind_sum_ms',
  'descriptor_count',
  'hooks_triggered',
  'hermes_boot_alloc_mb',
  'hermes_after_mount_alloc_mb',
  'hermes_idle_alloc_mb',
  'hermes_idle_heap_mb',
  'hermes_idle_total_alloc_mb',
  'hermes_idle_peak_alloc_mb',
  'hermes_idle_peak_live_mb',
  'hermes_idle_malloc_mb',
  'hermes_idle_external_mb',
  'hermes_idle_gc_time_ms',
  'hermes_idle_yg_gcs',
  'hermes_idle_og_gcs',
  'ios_footprint_mb',
  'android_total_pss_mb',
  'android_java_heap_mb',
  'android_native_heap_mb',
  'android_total_rss_mb',
  'load_1m',
  'error_count',
].join(',')

interface VariantEntry {
  name: string
  sha: string
}

interface HermesStats {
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
}

interface PhaseMeasurement {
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

interface ProcessMemorySample {
  pid: number | null
  iosFootprintBytes: number | null
  androidTotalPssKb: number | null
  androidJavaHeapKb: number | null
  androidNativeHeapKb: number | null
  androidTotalRssKb: number | null
  raw: string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function shellQuote(arg: string): string {
  return `'${arg.replaceAll("'", `'\\''`)}'`
}

function defaultAgentDeviceCmd(platform: 'ios' | 'android', device: string): string {
  if (platform === 'ios') {
    return `agent-device --platform ios --udid ${shellQuote(device)}`
  }
  return `agent-device --platform android --serial ${shellQuote(device)}`
}

function buildRoundOrders(names: string[]): string[][] {
  if (names.length <= 1) return [names]
  if (names.length === 2) {
    return [
      [names[0]!, names[1]!],
      [names[1]!, names[0]!],
    ]
  }
  if (names.length === 3) {
    const [a, b, c] = names as [string, string, string]
    return [
      [a, b, c],
      [b, c, a],
      [c, a, b],
      [a, c, b],
      [b, a, c],
      [c, b, a],
    ]
  }
  const orders: string[][] = []
  for (let i = 0; i < names.length; i += 1) {
    orders.push([...names.slice(i), ...names.slice(0, i)])
  }
  const rev = [...names].reverse()
  for (let i = 0; i < rev.length; i += 1) {
    orders.push([...rev.slice(i), ...rev.slice(0, i)])
  }
  return orders
}

async function resolveVariants(
  raw: string | undefined,
  buildsDir: string,
): Promise<VariantEntry[]> {
  const manifestPath = join(buildsDir, 'manifest.json')
  const manifest = existsSync(manifestPath)
    ? (JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, { sha?: string }>)
    : {}

  if (!raw) {
    const keys = Object.keys(manifest)
    if (keys.length === 0) {
      throw new Error(
        `No --variants passed and no manifest found at ${manifestPath}. Pass --variants name=commit,...`,
      )
    }
    return keys.map((name) => ({ name, sha: manifest[name]?.sha ?? 'unknown' }))
  }

  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (parts.length === 0) {
    throw new Error('Specify at least one variant in --variants.')
  }
  const seen = new Set<string>()
  return parts.map((part) => {
    const eq = part.indexOf('=')
    const name = eq > 0 ? part.slice(0, eq).trim() : part
    const sha = eq > 0 ? part.slice(eq + 1).trim() : (manifest[name]?.sha ?? 'unknown')
    if (!name || (eq > 0 && !sha)) {
      throw new Error(`Invalid variant "${part}". Expected name=commit or a name from manifest.json.`)
    }
    if (seen.has(name)) {
      throw new Error(`Duplicate variant "${name}".`)
    }
    seen.add(name)
    return { name, sha }
  })
}

async function execCapture(
  cmd: string[],
  options: { allowFail?: boolean } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0 && !options.allowFail) {
    throw new Error(
      `Command failed (${code}): ${cmd.join(' ')}\nstdout: ${stdout}\nstderr: ${stderr}`,
    )
  }
  return { code, stdout, stderr }
}

async function runAgentDevice(
  baseCmd: string,
  args: string[],
  options: { allowFail?: boolean } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const full = `${baseCmd} ${args.map(shellQuote).join(' ')}`
  return execCapture(['bash', '-c', full], options)
}

function bytesToMb(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return ''
  return (bytes / 1048576).toFixed(4)
}

function kbToMb(kb: number | null | undefined): string {
  if (typeof kb !== 'number' || !Number.isFinite(kb)) return ''
  return (kb / 1024).toFixed(4)
}

function fmtNum(val: number | null | undefined, digits = 4): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return ''
  return val.toFixed(digits)
}

function csvCell(val: string | number | boolean | null | undefined): string {
  if (val === null || val === undefined) return ''
  const s = String(val)
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replaceAll('"', '""')}"`
  }
  return s
}

async function getLoad1m(): Promise<string> {
  const { stdout } = await execCapture(['sysctl', '-n', 'vm.loadavg'], { allowFail: true })
  const match = stdout.match(/\{\s*([0-9.]+)/)
  return match?.[1] ?? ''
}

async function findIosAppPid(udid: string): Promise<number> {
  const { stdout } = await execCapture(['xcrun', 'simctl', 'spawn', udid, 'launchctl', 'list'])
  for (const line of stdout.split('\n')) {
    if (line.includes(IOS_BUNDLE_ID)) {
      const cols = line.trim().split(/\s+/)
      const pid = Number(cols[0])
      if (Number.isInteger(pid) && pid > 0) {
        return pid
      }
    }
  }
  throw new Error(`Could not find running PID for ${IOS_BUNDLE_ID} on simulator ${udid}`)
}

function parseFootprintBytes(raw: string): number | null {
  const m1 = raw.match(/phys_footprint:\s*([0-9,]+)\s*B/i)
  if (m1?.[1]) return Number(m1[1].replaceAll(',', ''))
  const m2 = raw.match(/Footprint:\s*([0-9,]+)\s*B\b/i)
  if (m2?.[1]) return Number(m2[1].replaceAll(',', ''))
  const mUnit = raw.match(/Footprint:\s*([0-9.]+)\s*(KB|KiB|MB|MiB|GB|GiB|B)\b/i)
  if (mUnit?.[1] && mUnit[2]) {
    const val = Number(mUnit[1])
    const unit = mUnit[2].toUpperCase()
    if (unit === 'B') return val
    if (unit === 'KB' || unit === 'KIB') return val * 1024
    if (unit === 'MB' || unit === 'MIB') return val * 1048576
    if (unit === 'GB' || unit === 'GIB') return val * 1073741824
  }
  const mJson = raw.match(/"footprint"\s*:\s*([0-9]+)/)
  if (mJson?.[1]) return Number(mJson[1])
  return null
}

async function captureIosMemory(udid: string): Promise<ProcessMemorySample> {
  const pid = await findIosAppPid(udid)
  const { stdout, stderr, code } = await execCapture(
    ['footprint', '-f', 'bytes', '--noCategories', '-p', String(pid)],
    { allowFail: true },
  )
  const raw = code === 0 ? stdout : `EXIT=${code}\n${stdout}\n${stderr}`
  const iosFootprintBytes = parseFootprintBytes(raw)
  return {
    pid,
    iosFootprintBytes,
    androidTotalPssKb: null,
    androidJavaHeapKb: null,
    androidNativeHeapKb: null,
    androidTotalRssKb: null,
    raw,
  }
}

function parseAndroidMeminfo(raw: string): {
  pid: number | null
  totalPssKb: number | null
  javaHeapKb: number | null
  nativeHeapKb: number | null
  totalRssKb: number | null
} {
  const pidMatch = raw.match(/\*\* MEMINFO in pid (\d+)/)
  const pid = pidMatch?.[1] ? Number(pidMatch[1]) : null
  const summaryIdx = raw.indexOf('App Summary')
  const summary = summaryIdx >= 0 ? raw.slice(summaryIdx) : raw

  const totalPssMatch =
    summary.match(/TOTAL PSS:\s*(\d+)/) ?? raw.match(/^\s*TOTAL\s+(\d+)/m)
  const totalRssMatch = summary.match(/TOTAL RSS:\s*(\d+)/)
  const javaHeapMatch =
    summary.match(/Java Heap:\s*(\d+)/) ?? raw.match(/^\s*Dalvik Heap\s+(\d+)/m)
  const nativeHeapMatch =
    summary.match(/Native Heap:\s*(\d+)/) ?? raw.match(/^\s*Native Heap\s+(\d+)/m)

  return {
    pid,
    totalPssKb: totalPssMatch?.[1] ? Number(totalPssMatch[1]) : null,
    javaHeapKb: javaHeapMatch?.[1] ? Number(javaHeapMatch[1]) : null,
    nativeHeapKb: nativeHeapMatch?.[1] ? Number(nativeHeapMatch[1]) : null,
    totalRssKb: totalRssMatch?.[1] ? Number(totalRssMatch[1]) : null,
  }
}

async function captureAndroidMemory(serial: string): Promise<ProcessMemorySample> {
  const { stdout, stderr, code } = await execCapture(
    ['adb', '-s', serial, 'shell', 'dumpsys', 'meminfo', ANDROID_PKG],
    { allowFail: true },
  )
  const raw = code === 0 ? stdout : `EXIT=${code}\n${stdout}\n${stderr}`
  const parsed = parseAndroidMeminfo(raw)
  return {
    pid: parsed.pid,
    iosFootprintBytes: null,
    androidTotalPssKb: parsed.totalPssKb,
    androidJavaHeapKb: parsed.javaHeapKb,
    androidNativeHeapKb: parsed.nativeHeapKb,
    androidTotalRssKb: parsed.totalRssKb,
    raw,
  }
}

async function installVariant(
  buildsDir: string,
  platform: 'ios' | 'android',
  device: string,
  variant: string,
): Promise<void> {
  if (platform === 'ios') {
    const appPath = join(buildsDir, 'ios', variant, 'NitroUI Example.app')
    if (!existsSync(join(appPath, 'Info.plist'))) {
      throw new Error(`Missing built iOS app for ${variant}: ${appPath}`)
    }
    await execCapture(['xcrun', 'simctl', 'install', device, appPath])
  } else {
    const apkPath = join(buildsDir, 'android', variant, 'app-release.apk')
    if (!existsSync(apkPath)) {
      throw new Error(`Missing built Android APK for ${variant}: ${apkPath}`)
    }
    await execCapture(['adb', '-s', device, 'install', '-r', '-d', apkPath])
  }
}

async function captureNativeLogs(platform: 'ios' | 'android', device: string): Promise<string> {
  if (platform === 'ios') {
    const logRes = await execCapture(
      [
        'xcrun',
        'simctl',
        'spawn',
        device,
        'log',
        'show',
        '--last',
        '2m',
        '--predicate',
        'process == "NitroUI Example" AND (eventMessage CONTAINS[c] "outside its snapshot" OR eventMessage CONTAINS[c] "error" OR eventMessage CONTAINS[c] "fatal" OR eventMessage CONTAINS[c] "BENCH_CORRECTNESS" OR eventMessage CONTAINS[c] "BENCH_DEMO")',
      ],
      { allowFail: true },
    )
    return logRes.stdout
  }
  const logRes = await execCapture(
    ['adb', '-s', device, 'logcat', '-d', '-v', 'brief'],
    { allowFail: true },
  )
  return logRes.stdout
    .split('\n')
    .filter(
      (line) =>
        line.includes('outside its snapshot') ||
        line.includes('BENCH_CORRECTNESS') ||
        line.includes('BENCH_DEMO') ||
        line.includes('FATAL EXCEPTION') ||
        (line.includes('nitroui') && (line.startsWith('E/') || line.includes('Error'))),
    )
    .slice(-80)
    .join('\n')
}

async function captureEnvMeta(
  metaDir: string,
  platform: 'ios' | 'android',
  device: string,
): Promise<void> {
  await mkdir(metaDir, { recursive: true })
  const [swVers, sysctlCpu, sysctlMem, uptimeOut, swapOut, xcodeOut] = await Promise.all([
    execCapture(['sw_vers'], { allowFail: true }),
    execCapture(['sysctl', '-n', 'machdep.cpu.brand_string'], { allowFail: true }),
    execCapture(['sysctl', '-n', 'hw.memsize'], { allowFail: true }),
    execCapture(['uptime'], { allowFail: true }),
    execCapture(['sysctl', 'vm.swapusage'], { allowFail: true }),
    execCapture(['xcodebuild', '-version'], { allowFail: true }),
  ])
  let deviceInfo = ''
  if (platform === 'android') {
    const res = await execCapture(
      [
        'adb',
        '-s',
        device,
        'shell',
        'getprop ro.product.model; getprop ro.build.version.release; getprop ro.build.version.sdk; getprop ro.product.cpu.abi; getprop ro.build.fingerprint',
      ],
      { allowFail: true },
    )
    deviceInfo = res.stdout.trim()
  }
  const meta = {
    capturedAt: new Date().toISOString(),
    platform,
    macOs: swVers.stdout.trim(),
    cpu: sysctlCpu.stdout.trim(),
    ramBytes: Number(sysctlMem.stdout.trim()) || null,
    uptime: uptimeOut.stdout.trim(),
    swap: swapOut.stdout.trim(),
    xcode: xcodeOut.stdout.trim(),
    deviceInfo: deviceInfo || undefined,
  }
  await writeFile(join(metaDir, `${platform}-env.json`), JSON.stringify(meta, null, 2) + '\n')
}

async function ensureCsv(csvPath: string, append: boolean): Promise<void> {
  if (append && existsSync(csvPath)) {
    const content = await readFile(csvPath, 'utf8')
    if (content.trim().length > 0) return
  }
  await writeFile(csvPath, CSV_HEADER + '\n')
}

async function main() {
  const { values } = parseArgs({
    options: {
      platform: { type: 'string' },
      device: { type: 'string' },
      'agent-device-cmd': { type: 'string' },
      mode: { type: 'string', default: 'bench' },
      sizes: { type: 'string', default: '100,1000,10000,100000' },
      variants: { type: 'string' },
      warmups: { type: 'string', default: '1' },
      runs: { type: 'string', default: '5' },
      'idle-ms': { type: 'string', default: '800' },
      'pause-ms': { type: 'string', default: '1500' },
      record: { type: 'string' },
      'record-scope': { type: 'string', default: 'device' },
      'timeout-ms': { type: 'string', default: '150000' },
      port: { type: 'string', default: String(DEFAULT_PORT) },
      'builds-dir': { type: 'string', default: join(BENCH_ROOT, 'builds') },
      'raw-dir': { type: 'string', default: join(BENCH_ROOT, 'raw') },
      'meta-dir': { type: 'string', default: join(BENCH_ROOT, 'meta') },
      'screenshots-dir': { type: 'string', default: join(BENCH_ROOT, 'screenshots') },
      csv: { type: 'string', default: join(BENCH_ROOT, 'results.csv') },
      append: { type: 'boolean', default: false },
      'no-save-raw': { type: 'boolean', default: false },
      'no-save-meta': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })

  if (values.help) {
    console.log(USAGE)
    return
  }

  const platform = values.platform
  if (platform !== 'ios' && platform !== 'android') {
    throw new Error('Specify --platform ios|android.\n\n' + USAGE)
  }
  const device = values.device
  if (!device) {
    throw new Error('Specify --device <simulator-udid-or-adb-serial>.\n\n' + USAGE)
  }
  const mode = values.mode as 'bench' | 'correctness' | 'demo'
  if (mode !== 'bench' && mode !== 'correctness' && mode !== 'demo') {
    throw new Error('Specify --mode bench|correctness|demo.')
  }
  const recordScope = values['record-scope']
  if (recordScope !== 'device' && recordScope !== 'app') {
    throw new Error('Specify --record-scope device|app.')
  }

  const buildsDir = resolve(values['builds-dir'])
  const rawDir = resolve(values['raw-dir'])
  const metaDir = resolve(values['meta-dir'])
  const screenshotsDir = resolve(values['screenshots-dir'])
  const csvPath = resolve(values.csv)
  const recordPath = values.record ? resolve(values.record) : null
  const saveRaw = !values['no-save-raw']
  const saveMeta = !values['no-save-meta']

  const variants = await resolveVariants(values.variants, buildsDir)
  const shaByVariant = new Map(variants.map((v) => [v.name, v.sha]))
  const variantNames = variants.map((v) => v.name)
  const roundOrders = buildRoundOrders(variantNames)

  const agentDeviceCmd =
    values['agent-device-cmd'] ??
    process.env.AGENT_DEVICE_CMD ??
    defaultAgentDeviceCmd(platform, device)

  const appId = platform === 'ios' ? IOS_BUNDLE_ID : ANDROID_PKG
  const sizes = values.sizes.split(',').map((s) => Number(s.trim()))
  const warmups = Number(values.warmups)
  const runs = Number(values.runs)
  const idleSettleMs = Number(values['idle-ms'])
  const pauseMs = Number(values['pause-ms'])
  const timeoutMs = Number(values['timeout-ms'])
  const port = Number(values.port)

  if (saveRaw) await mkdir(rawDir, { recursive: true })
  if (saveMeta) await mkdir(metaDir, { recursive: true })
  if (mode === 'correctness') await mkdir(screenshotsDir, { recursive: true })
  if (recordPath) await mkdir(dirname(recordPath), { recursive: true })
  if (mode === 'bench') {
    await ensureCsv(csvPath, values.append)
  }

  if (platform === 'android') {
    await execCapture(['adb', '-s', device, 'reverse', `tcp:${port}`, `tcp:${port}`])
  }

  if (saveMeta && mode !== 'demo') {
    await captureEnvMeta(metaDir, platform, device)
  }

  let currentConfig: {
    runId: string
    mode: 'bench' | 'correctness' | 'demo'
    n: number
    idleSettleMs: number
    pauseMs: number
  } | null = null
  let currentMemSample: ProcessMemorySample | null = null
  let resultResolver: ((payload: Record<string, unknown>) => void) | null = null
  let currentRunId: string | null = null
  let recordingActive = false
  let recordingStartedAtMs: number | null = null
  let recordingOutputPath: string | null = null

  const stopRecordingIfActive = async (): Promise<{ stdout: string; stderr: string } | null> => {
    if (!recordingActive) return null
    recordingActive = false
    const res = await runAgentDevice(agentDeviceCmd, ['record', 'stop'], { allowFail: true })
    if (res.code !== 0) {
      console.error(`Warning: record stop exited ${res.code}\nstdout: ${res.stdout}\nstderr: ${res.stderr}`)
    }
    return { stdout: res.stdout.trim(), stderr: res.stderr.trim() }
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port,
    async fetch(req) {
      const url = new URL(req.url)
      if (req.method === 'GET' && url.pathname === '/config') {
        if (currentConfig === null) {
          return new Response(JSON.stringify({ error: 'no active run' }), { status: 404 })
        }
        return Response.json(currentConfig)
      }
      if (req.method === 'POST' && url.pathname === '/demo-ready') {
        const body = (await req.json()) as { runId?: string }
        if (body.runId !== currentRunId) {
          return Response.json({ ignored: true })
        }
        if (recordingOutputPath !== null && !recordingActive) {
          console.log(`  starting recording -> ${recordingOutputPath}`)
          const startRes = await runAgentDevice(agentDeviceCmd, [
            'record',
            'start',
            '--scope',
            recordScope,
            '--hide-touches',
            recordingOutputPath,
          ])
          if (startRes.stdout.trim()) {
            console.log(`  record start: ${startRes.stdout.trim()}`)
          }
          recordingActive = true
          recordingStartedAtMs = Date.now()
        }
        // Hold the initial 30-row list on screen before the first animated removal.
        await sleep(pauseMs)
        return Response.json({ ok: true })
      }
      if (req.method === 'POST' && url.pathname === '/idle') {
        const body = (await req.json()) as { runId?: string }
        if (body.runId !== currentRunId) {
          return Response.json({ ignored: true })
        }
        try {
          currentMemSample =
            platform === 'ios'
              ? await captureIosMemory(device)
              : await captureAndroidMemory(device)
        } catch (err) {
          currentMemSample = {
            pid: null,
            iosFootprintBytes: null,
            androidTotalPssKb: null,
            androidJavaHeapKb: null,
            androidNativeHeapKb: null,
            androidTotalRssKb: null,
            raw: `CAPTURE_ERROR: ${err instanceof Error ? err.message : String(err)}`,
          }
        }
        return Response.json({ ok: true })
      }
      if (req.method === 'POST' && url.pathname === '/result') {
        const body = (await req.json()) as Record<string, unknown>
        if (body.runId === currentRunId && resultResolver !== null) {
          const resolveFn = resultResolver
          resultResolver = null
          resolveFn(body)
        }
        return Response.json({ ok: true })
      }
      return new Response('not found', { status: 404 })
    },
  })

  try {
    const executeLaunch = async (
      variant: string,
      n: number,
      runId: string,
      options: { takeScreenshotAfter?: boolean; recordTo?: string | null } = {},
    ): Promise<{
      payload: Record<string, unknown>
      mem: ProcessMemorySample | null
      nativeLogSnippet: string
      recordStopInfo: { stdout: string; stderr: string } | null
      recordWallMs: number | null
    }> => {
      await runAgentDevice(agentDeviceCmd, ['close', appId], { allowFail: true })
      await installVariant(buildsDir, platform, device, variant)

      if (platform === 'android') {
        await execCapture(['adb', '-s', device, 'reverse', `tcp:${port}`, `tcp:${port}`])
        await execCapture(['adb', '-s', device, 'logcat', '-c'], { allowFail: true })
      }
      const launchStartedIso = new Date().toISOString()

      currentMemSample = null
      currentRunId = runId
      recordingActive = false
      recordingStartedAtMs = null
      recordingOutputPath = options.recordTo ?? null
      currentConfig = { runId, mode, n, idleSettleMs, pauseMs }

      const resultPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          resultResolver = null
          reject(new Error(`Timed out after ${timeoutMs}ms waiting for /result on ${runId}`))
        }, timeoutMs)
        resultResolver = (payload) => {
          clearTimeout(timer)
          resolve(payload)
        }
      })

      await runAgentDevice(agentDeviceCmd, ['open', appId])
      let payload: Record<string, unknown>
      let recordStopInfo: { stdout: string; stderr: string } | null = null
      let recordWallMs: number | null = null
      try {
        payload = await resultPromise
        if (recordingActive) {
          await sleep(400)
          recordWallMs =
            recordingStartedAtMs !== null ? Date.now() - recordingStartedAtMs : null
          recordStopInfo = await stopRecordingIfActive()
          if (recordStopInfo?.stdout) {
            console.log(`  record stop: ${recordStopInfo.stdout}`)
          }
        }
      } catch (err) {
        await stopRecordingIfActive()
        throw err
      } finally {
        recordingOutputPath = null
      }

      let nativeLogSnippet = ''
      if (mode === 'correctness' || mode === 'demo') {
        if (options.takeScreenshotAfter) {
          const shotPath = join(screenshotsDir, `${platform}-correctness-${variant}.png`)
          await runAgentDevice(agentDeviceCmd, ['screenshot', shotPath], { allowFail: true })
        }
        nativeLogSnippet = await captureNativeLogs(platform, device)
      }

      const mem = currentMemSample
      currentConfig = null
      currentRunId = null
      await runAgentDevice(agentDeviceCmd, ['close', appId], { allowFail: true })

      if (saveRaw) {
        await writeFile(
          join(rawDir, `${runId}.json`),
          JSON.stringify(
            {
              runId,
              platform,
              variant,
              sha: shaByVariant.get(variant) ?? 'unknown',
              n,
              launchStartedIso,
              payload,
              mem,
              nativeLogSnippet,
              recordWallMs,
            },
            null,
            2,
          ) + '\n',
        )
      }
      return { payload, mem, nativeLogSnippet, recordStopInfo, recordWallMs }
    }

    if (mode === 'demo') {
      const variant = variantNames[0]!
      const sha = shaByVariant.get(variant) ?? 'unknown'
      const runId = `${platform}-demo-${variant}-${Date.now()}`
      console.log(`\n[demo] ${platform} ${variant} (${sha}) pause=${pauseMs}ms...`)
      const { payload, nativeLogSnippet, recordWallMs } = await executeLaunch(variant, 30, runId, {
        recordTo: recordPath,
      })
      const logHasOutside = nativeLogSnippet.includes('outside its snapshot')
      const ok = payload.ok === true && !logHasOutside
      console.log(
        `  -> ok=${ok} errors=${JSON.stringify(payload.errors)} outgoing=${payload.totalOutgoingBinds} finalCount=${payload.finalCount} firstKeys=${JSON.stringify(payload.finalFirstKeys)} logOutside=${logHasOutside} recordWallMs=${recordWallMs ?? 'n/a'}`,
      )
      const steps = (payload.steps as Array<Record<string, unknown>> | undefined) ?? []
      for (const s of steps) {
        const ann = typeof s.announcedAtMs === 'number' ? (s.announcedAtMs / 1000).toFixed(2) : '?'
        const app = typeof s.appliedAtMs === 'number' ? (s.appliedAtMs / 1000).toFixed(2) : '?'
        console.log(
          `     step ${String(s.name)}: announced=+${ann}s applied=+${app}s count=${String(s.itemCount)} first=${JSON.stringify(s.firstKeys)} outgoing=${String(s.outgoingBindCount)}`,
        )
      }
      if (!ok) {
        process.exitCode = 1
      }
      return
    }

    if (mode === 'correctness') {
      const summary: Array<Record<string, unknown>> = []
      for (const variant of variantNames) {
        const sha = shaByVariant.get(variant) ?? 'unknown'
        const runId = `${platform}-corr-${variant}-${Date.now()}`
        console.log(`\n[correctness] ${platform} ${variant} (${sha})...`)
        const { payload, nativeLogSnippet } = await executeLaunch(variant, 60, runId, {
          takeScreenshotAfter: true,
        })
        const logHasOutside = nativeLogSnippet.includes('outside its snapshot')
        const ok = payload.ok === true && !logHasOutside
        console.log(
          `  -> ok=${ok} errors=${JSON.stringify(payload.errors)} outgoing=${payload.totalOutgoingBinds} finalCount=${payload.finalCount} firstKeys=${JSON.stringify(payload.finalFirstKeys)} logOutside=${logHasOutside}`,
        )
        summary.push({
          platform,
          variant,
          sha,
          runId,
          ok,
          logHasOutside,
          errors: payload.errors,
          totalOutgoingBinds: payload.totalOutgoingBinds,
          finalCount: payload.finalCount,
          finalFirstKeys: payload.finalFirstKeys,
          steps: payload.steps,
        })
      }
      if (saveMeta) {
        await writeFile(
          join(metaDir, `${platform}-correctness.json`),
          JSON.stringify(summary, null, 2) + '\n',
        )
      }
      return
    }

    // Benchmark mode: interleaved variants across rounds for each N.
    const totalRounds = warmups + runs
    for (const n of sizes) {
      for (let r = 0; r < totalRounds; r += 1) {
        const isWarmup = r < warmups
        const roundLabel = isWarmup ? `w${r}` : `r${r - warmups + 1}`
        const order = roundOrders[r % roundOrders.length]!
        for (let idx = 0; idx < order.length; idx += 1) {
          const variant = order[idx]!
          const sha = shaByVariant.get(variant) ?? 'unknown'
          const runId = `${platform}-n${n}-${roundLabel}-${variant}-${Date.now()}`
          const tLaunch = Date.now()
          const { payload, mem } = await executeLaunch(variant, n, runId)
          const elapsedS = ((Date.now() - tLaunch) / 1000).toFixed(1)
          const load1m = await getLoad1m()
          const phases = (payload.phases as PhaseMeasurement[] | undefined) ?? []
          const hermesBoot = payload.hermesBoot as HermesStats | null
          const hermesAfterMount = payload.hermesAfterMount as HermesStats | null
          const hermesIdle = payload.hermesIdle as HermesStats | null
          const globalErrs = (payload.errors as string[] | undefined) ?? []

          const rows: string[] = []
          const ts = new Date().toISOString()
          for (const p of phases) {
            const isPrimaryMount = p.scenario === 'mount'
            rows.push(
              [
                ts,
                platform,
                runId,
                variant,
                sha,
                n,
                isWarmup ? r : r - warmups + 1,
                isWarmup ? 1 : 0,
                idx + 1,
                p.scenario,
                p.animated ? 1 : 0,
                p.hasComparator ? 1 : 0,
                fmtNum(p.replaceDataMs),
                fmtNum(p.replaceDataReturnMs),
                fmtNum(p.applyPrepMs),
                fmtNum(p.nativeApplyCallMs),
                fmtNum(p.onAppliedMs),
                fmtNum(p.jsTotalMs),
                fmtNum(p.totalMs),
                fmtNum(p.firstBindMs),
                fmtNum(p.lastBindMs),
                fmtNum(p.totalWithBindMs),
                p.bindCount,
                fmtNum(p.bindSumMs),
                p.descriptorCount,
                p.hooksTriggered ? 1 : 0,
                isPrimaryMount ? bytesToMb(hermesBoot?.allocatedBytes) : '',
                isPrimaryMount ? bytesToMb(hermesAfterMount?.allocatedBytes) : '',
                isPrimaryMount ? bytesToMb(hermesIdle?.allocatedBytes) : '',
                isPrimaryMount ? bytesToMb(hermesIdle?.heapSize) : '',
                isPrimaryMount ? bytesToMb(hermesIdle?.totalAllocatedBytes) : '',
                isPrimaryMount ? bytesToMb(hermesIdle?.peakAllocatedBytes) : '',
                isPrimaryMount ? bytesToMb(hermesIdle?.peakLiveAfterGC) : '',
                isPrimaryMount ? bytesToMb(hermesIdle?.mallocSizeEstimate) : '',
                isPrimaryMount ? bytesToMb(hermesIdle?.externalBytes) : '',
                isPrimaryMount && hermesIdle?.gcTimeSec != null
                  ? (hermesIdle.gcTimeSec * 1000).toFixed(4)
                  : '',
                isPrimaryMount ? (hermesIdle?.numYGCollections ?? '') : '',
                isPrimaryMount ? (hermesIdle?.numOGCollections ?? '') : '',
                isPrimaryMount ? bytesToMb(mem?.iosFootprintBytes) : '',
                isPrimaryMount ? kbToMb(mem?.androidTotalPssKb) : '',
                isPrimaryMount ? kbToMb(mem?.androidJavaHeapKb) : '',
                isPrimaryMount ? kbToMb(mem?.androidNativeHeapKb) : '',
                isPrimaryMount ? kbToMb(mem?.androidTotalRssKb) : '',
                load1m,
                globalErrs.length + p.errors.length,
              ]
                .map(csvCell)
                .join(','),
            )
          }
          if (rows.length > 0) {
            await appendFile(csvPath, rows.join('\n') + '\n')
          }

          const mountPhase = phases.find((p) => p.scenario === 'mount')
          const updNI = phases.find((p) => p.scenario === 'update_nocomp_instant')
          const updCI = phases.find((p) => p.scenario === 'update_comp_instant')
          const procMemStr =
            platform === 'ios'
              ? `fp=${bytesToMb(mem?.iosFootprintBytes)}MB`
              : `pss=${kbToMb(mem?.androidTotalPssKb)}MB`
          console.log(
            `[${platform}] N=${String(n).padStart(6)} ${roundLabel} ${variant.padEnd(5)} (${elapsedS}s) ` +
              `mount=${mountPhase ? mountPhase.totalMs.toFixed(1) : 'ERR'}ms(js=${mountPhase ? mountPhase.jsTotalMs.toFixed(1) : '?'}) ` +
              `updNI_js=${updNI ? updNI.jsTotalMs.toFixed(1) : '?'}ms ` +
              `updCI_js=${updCI ? updCI.jsTotalMs.toFixed(1) : '?'}ms ` +
              `heap=${bytesToMb(hermesIdle?.allocatedBytes)}MB ${procMemStr} errs=${globalErrs.length}`,
          )
          if (payload.ok !== true) {
            console.error(`  ERRORS in ${runId}:`, globalErrs)
          }
        }
      }
    }
  } finally {
    await stopRecordingIfActive()
    server.stop(true)
    if (saveMeta && mode !== 'demo') {
      await captureEnvMeta(metaDir, platform, device).catch(() => {})
    }
  }
}

await main()
