import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const BENCH_ROOT = resolve(import.meta.dir, '..')

const USAGE = `Usage: bun scripts/summarize.ts [options]

Options:
  --csv <path>          Input CSV path (default: ./results.csv)
  --out <path>          Output Markdown path (default: ./RESULTS.md)
  --baseline <name>     Baseline variant name (default: "base" if present, else first variant)
  --meta-dir <path>     Metadata directory (default: ./meta)
  --builds-dir <path>   Builds directory containing manifest.json (default: ./builds)
  -h, --help            Show this help message
`

interface CsvRow {
  timestamp: string
  platform: string
  run_id: string
  variant: string
  sha: string
  n: number
  round: number
  is_warmup: number
  order_in_round: number
  scenario: string
  animated: number
  has_comparator: number
  replace_data_ms: number | null
  replace_data_return_ms: number | null
  apply_prep_ms: number | null
  native_apply_call_ms: number | null
  on_applied_ms: number | null
  js_total_ms: number | null
  total_ms: number | null
  first_bind_ms: number | null
  last_bind_ms: number | null
  total_with_bind_ms: number | null
  bind_count: number | null
  bind_sum_ms: number | null
  descriptor_count: number | null
  hooks_triggered: number | null
  hermes_boot_alloc_mb: number | null
  hermes_after_mount_alloc_mb: number | null
  hermes_idle_alloc_mb: number | null
  hermes_idle_heap_mb: number | null
  hermes_idle_total_alloc_mb: number | null
  hermes_idle_peak_alloc_mb: number | null
  hermes_idle_peak_live_mb: number | null
  hermes_idle_malloc_mb: number | null
  hermes_idle_external_mb: number | null
  hermes_idle_gc_time_ms: number | null
  hermes_idle_yg_gcs: number | null
  hermes_idle_og_gcs: number | null
  ios_footprint_mb: number | null
  android_total_pss_mb: number | null
  android_java_heap_mb: number | null
  android_native_heap_mb: number | null
  android_total_rss_mb: number | null
  load_1m: number | null
  error_count: number | null
}

interface VariantInfo {
  name: string
  sha: string
}

function parseCsvLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"'
        i += 1
      } else if (ch === '"') {
        inQuotes = false
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      out.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur)
  return out
}

function numOrNull(s: string | undefined): number | null {
  if (s === undefined || s === '') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

function parseCsv(text: string): CsvRow[] {
  const lines = text.trim().split(/\r?\n/)
  if (lines.length <= 1) return []
  const header = parseCsvLine(lines[0]!)
  const rows: CsvRow[] = []
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]!
    if (!line.trim()) continue
    const cols = parseCsvLine(line)
    const obj: Record<string, string> = {}
    for (let c = 0; c < header.length; c += 1) {
      obj[header[c]!] = cols[c] ?? ''
    }
    rows.push({
      timestamp: obj.timestamp ?? '',
      platform: obj.platform ?? '',
      run_id: obj.run_id ?? '',
      variant: obj.variant ?? '',
      sha: obj.sha ?? '',
      n: Number(obj.n),
      round: Number(obj.round),
      is_warmup: Number(obj.is_warmup),
      order_in_round: Number(obj.order_in_round),
      scenario: obj.scenario ?? '',
      animated: Number(obj.animated),
      has_comparator: Number(obj.has_comparator),
      replace_data_ms: numOrNull(obj.replace_data_ms),
      replace_data_return_ms: numOrNull(obj.replace_data_return_ms),
      apply_prep_ms: numOrNull(obj.apply_prep_ms),
      native_apply_call_ms: numOrNull(obj.native_apply_call_ms),
      on_applied_ms: numOrNull(obj.on_applied_ms),
      js_total_ms: numOrNull(obj.js_total_ms),
      total_ms: numOrNull(obj.total_ms),
      first_bind_ms: numOrNull(obj.first_bind_ms),
      last_bind_ms: numOrNull(obj.last_bind_ms),
      total_with_bind_ms: numOrNull(obj.total_with_bind_ms),
      bind_count: numOrNull(obj.bind_count),
      bind_sum_ms: numOrNull(obj.bind_sum_ms),
      descriptor_count: numOrNull(obj.descriptor_count),
      hooks_triggered: numOrNull(obj.hooks_triggered),
      hermes_boot_alloc_mb: numOrNull(obj.hermes_boot_alloc_mb),
      hermes_after_mount_alloc_mb: numOrNull(obj.hermes_after_mount_alloc_mb),
      hermes_idle_alloc_mb: numOrNull(obj.hermes_idle_alloc_mb),
      hermes_idle_heap_mb: numOrNull(obj.hermes_idle_heap_mb),
      hermes_idle_total_alloc_mb: numOrNull(obj.hermes_idle_total_alloc_mb),
      hermes_idle_peak_alloc_mb: numOrNull(obj.hermes_idle_peak_alloc_mb),
      hermes_idle_peak_live_mb: numOrNull(obj.hermes_idle_peak_live_mb),
      hermes_idle_malloc_mb: numOrNull(obj.hermes_idle_malloc_mb),
      hermes_idle_external_mb: numOrNull(obj.hermes_idle_external_mb),
      hermes_idle_gc_time_ms: numOrNull(obj.hermes_idle_gc_time_ms),
      hermes_idle_yg_gcs: numOrNull(obj.hermes_idle_yg_gcs),
      hermes_idle_og_gcs: numOrNull(obj.hermes_idle_og_gcs),
      ios_footprint_mb: numOrNull(obj.ios_footprint_mb),
      android_total_pss_mb: numOrNull(obj.android_total_pss_mb),
      android_java_heap_mb: numOrNull(obj.android_java_heap_mb),
      android_native_heap_mb: numOrNull(obj.android_native_heap_mb),
      android_total_rss_mb: numOrNull(obj.android_total_rss_mb),
      load_1m: numOrNull(obj.load_1m),
      error_count: numOrNull(obj.error_count),
    })
  }
  return rows
}

interface Stats {
  count: number
  min: number
  q1: number
  median: number
  q3: number
  max: number
  iqr: number
}

// Linear interpolation quantile (R-7 / NumPy default).
function quantile(sorted: number[], p: number): number {
  const n = sorted.length
  if (n === 0) return NaN
  if (n === 1) return sorted[0]!
  const idx = (n - 1) * p
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  const frac = idx - lo
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac
}

function summarize(values: number[]): Stats | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const q1 = quantile(sorted, 0.25)
  const median = quantile(sorted, 0.5)
  const q3 = quantile(sorted, 0.75)
  return {
    count: sorted.length,
    min: sorted[0]!,
    q1,
    median,
    q3,
    max: sorted[sorted.length - 1]!,
    iqr: q3 - q1,
  }
}

function fmtVal(v: number, unit: 'ms' | 'MB'): string {
  if (unit === 'MB') return v.toFixed(2)
  if (Math.abs(v) >= 100) return v.toFixed(1)
  if (Math.abs(v) >= 10) return v.toFixed(2)
  return v.toFixed(3)
}

function fmtMedIqr(s: Stats | null, unit: 'ms' | 'MB'): string {
  if (s === null) return 'n/a'
  return `${fmtVal(s.median, unit)} [${fmtVal(s.iqr, unit)}]`
}

function isWithinNoise(base: Stats | null, candidate: Stats | null, unit: 'ms' | 'MB'): boolean {
  if (base === null || candidate === null) return true
  const delta = Math.abs(candidate.median - base.median)
  const floor = unit === 'ms' ? 0.05 : 0.1
  if (delta <= floor) return true
  const iqrOverlap = Math.max(base.q1, candidate.q1) <= Math.min(base.q3, candidate.q3)
  if (iqrOverlap) return true
  if (delta <= Math.max(base.iqr, candidate.iqr)) return true
  return false
}

function nonOverlappingRange(base: Stats | null, candidate: Stats | null): boolean {
  if (base === null || candidate === null) return false
  return candidate.max < base.min || candidate.min > base.max
}

function fmtDelta(base: Stats | null, candidate: Stats | null, unit: 'ms' | 'MB'): string {
  if (base === null || candidate === null) return 'n/a'
  const diff = candidate.median - base.median
  const sign = diff > 0 ? '+' : ''
  const pct = base.median !== 0 ? (diff / base.median) * 100 : 0
  const pctSign = pct > 0 ? '+' : ''
  const noise = isWithinNoise(base, candidate, unit)
  const clear = !noise && nonOverlappingRange(base, candidate)
  const tag = noise ? ' (noise)' : clear ? ' *' : ''
  return `${sign}${fmtVal(diff, unit)} ${unit} (${pctSign}${pct.toFixed(1)}%)${tag}`
}

async function readJsonSafe(path: string): Promise<unknown> {
  if (!existsSync(path)) return null
  return JSON.parse(await readFile(path, 'utf8'))
}

function fmtN(n: number): string {
  return n.toLocaleString('en-US')
}

function discoverVariants(rows: CsvRow[], requestedBaseline?: string): {
  variants: VariantInfo[]
  baseline: VariantInfo | null
} {
  const seen = new Map<string, string>()
  for (const r of rows) {
    if (!r.variant) continue
    if (!seen.has(r.variant)) {
      seen.set(r.variant, r.sha || 'unknown')
    }
  }
  const variants = Array.from(seen.entries()).map(([name, sha]) => ({ name, sha }))
  if (variants.length === 0) {
    return { variants: [], baseline: null }
  }
  if (requestedBaseline !== undefined) {
    const match = variants.find((v) => v.name === requestedBaseline)
    if (!match) {
      throw new Error(
        `Baseline variant "${requestedBaseline}" not found in CSV (available: ${variants.map((v) => v.name).join(', ')}).`,
      )
    }
    return {
      variants: [match, ...variants.filter((v) => v.name !== match.name)],
      baseline: match,
    }
  }
  const baseMatch = variants.find((v) => v.name === 'base') ?? variants[0]!
  return {
    variants: [baseMatch, ...variants.filter((v) => v.name !== baseMatch.name)],
    baseline: baseMatch,
  }
}

function buildPlatformTable(
  rows: CsvRow[],
  platform: 'ios' | 'android',
  variants: VariantInfo[],
  baseline: VariantInfo | null,
): string {
  const measured = rows.filter((r) => r.platform === platform && r.is_warmup === 0)
  if (measured.length === 0) {
    return `_No measured rows found for ${platform}._\n`
  }
  const sizes = Array.from(new Set(measured.map((r) => r.n))).sort((a, b) => a - b)
  const candidates = baseline ? variants.filter((v) => v.name !== baseline.name) : []

  const scenarios: Array<{ key: string; label: string }> = [
    { key: 'mount', label: 'Mount (no comparator)' },
    { key: 'mount_comp', label: 'Mount (with comparator, warm heap)' },
    { key: 'update_nocomp_instant', label: 'Update (no comp, not animated)' },
    { key: 'update_nocomp_anim', label: 'Update (no comp, animated)' },
    { key: 'update_comp_instant', label: 'Update (with comp, not animated)' },
    { key: 'update_comp_anim', label: 'Update (with comp, animated)' },
  ]

  const timingMetrics: Array<{ key: keyof CsvRow; label: string }> = [
    { key: 'replace_data_ms', label: 'replaceData (ms)' },
    { key: 'apply_prep_ms', label: 'applyPrep (ms)' },
    { key: 'on_applied_ms', label: 'onApplied (ms)' },
    { key: 'js_total_ms', label: 'JS total (ms)' },
    { key: 'native_apply_call_ms', label: 'native applySnapshot call (ms)' },
    { key: 'total_ms', label: 'Total replaceData->onApplied (ms)' },
  ]

  const memMetrics: Array<{ key: keyof CsvRow; label: string }> =
    platform === 'ios'
      ? [
          { key: 'hermes_idle_alloc_mb', label: 'Hermes allocated (MB)' },
          { key: 'hermes_idle_heap_mb', label: 'Hermes heap size (MB)' },
          { key: 'hermes_idle_total_alloc_mb', label: 'Hermes cumulative alloc (MB)' },
          { key: 'hermes_idle_peak_live_mb', label: 'Hermes peak live post-GC (MB)' },
          { key: 'ios_footprint_mb', label: 'Process footprint (MB)' },
        ]
      : [
          { key: 'hermes_idle_alloc_mb', label: 'Hermes allocated (MB)' },
          { key: 'hermes_idle_heap_mb', label: 'Hermes heap size (MB)' },
          { key: 'hermes_idle_total_alloc_mb', label: 'Hermes cumulative alloc (MB)' },
          { key: 'hermes_idle_peak_live_mb', label: 'Hermes peak live post-GC (MB)' },
          { key: 'android_total_pss_mb', label: 'Process total PSS (MB)' },
          { key: 'android_java_heap_mb', label: 'Process Java heap (MB)' },
          { key: 'android_native_heap_mb', label: 'Process native heap (MB)' },
        ]

  const pick = (variant: string, scenario: string, n: number, field: keyof CsvRow): Stats | null => {
    const vals = measured
      .filter((r) => r.variant === variant && r.scenario === scenario && r.n === n)
      .map((r) => r[field])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    return summarize(vals)
  }

  const headerCols = [
    'Scenario',
    'N',
    'Metric',
    ...variants.map((v) => `${v.name} (\`${v.sha}\`)`),
    ...candidates.map((v) => `${v.name} vs ${baseline!.name}`),
  ]
  const alignCols = [
    '---',
    '---:',
    '---',
    ...variants.map(() => '---:'),
    ...candidates.map(() => '---:'),
  ]

  const lines: string[] = []
  lines.push(`| ${headerCols.join(' | ')} |`)
  lines.push(`| ${alignCols.join(' | ')} |`)

  const emitRow = (label: string, n: number, metricLabel: string, scenarioKey: string, field: keyof CsvRow, unit: 'ms' | 'MB') => {
    const statsByVariant = new Map<string, Stats | null>()
    for (const v of variants) {
      statsByVariant.set(v.name, pick(v.name, scenarioKey, n, field))
    }
    const baseStats = baseline ? (statsByVariant.get(baseline.name) ?? null) : null
    const cells = [
      label,
      fmtN(n),
      metricLabel,
      ...variants.map((v) => fmtMedIqr(statsByVariant.get(v.name) ?? null, unit)),
      ...candidates.map((v) => fmtDelta(baseStats, statsByVariant.get(v.name) ?? null, unit)),
    ]
    lines.push(`| ${cells.join(' | ')} |`)
  }

  for (const sc of scenarios) {
    for (const n of sizes) {
      const hasAny = measured.some((r) => r.scenario === sc.key && r.n === n)
      if (!hasAny) continue
      for (const m of timingMetrics) {
        emitRow(sc.label, n, m.label, sc.key, m.key, 'ms')
      }
    }
  }

  for (const n of sizes) {
    for (const m of memMetrics) {
      emitRow('Idle memory after mount', n, m.label, 'mount', m.key, 'MB')
    }
  }

  return lines.join('\n') + '\n'
}

async function main() {
  const { values } = parseArgs({
    options: {
      csv: { type: 'string', default: join(BENCH_ROOT, 'results.csv') },
      out: { type: 'string', default: join(BENCH_ROOT, 'RESULTS.md') },
      baseline: { type: 'string' },
      'meta-dir': { type: 'string', default: join(BENCH_ROOT, 'meta') },
      'builds-dir': { type: 'string', default: join(BENCH_ROOT, 'builds') },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })

  if (values.help) {
    console.log(USAGE)
    return
  }

  const csvPath = resolve(values.csv)
  const outPath = resolve(values.out)
  const metaDir = resolve(values['meta-dir'])
  const buildsDir = resolve(values['builds-dir'])

  const csvText = existsSync(csvPath) ? await readFile(csvPath, 'utf8') : ''
  const rows = parseCsv(csvText)
  const { variants, baseline } = discoverVariants(rows, values.baseline)

  const iosMeta = (await readJsonSafe(join(metaDir, 'ios-env.json'))) as Record<string, unknown> | null
  const androidMeta = (await readJsonSafe(join(metaDir, 'android-env.json'))) as Record<string, unknown> | null
  const iosCorr = (await readJsonSafe(join(metaDir, 'ios-correctness.json'))) as Array<Record<string, unknown>> | null
  const androidCorr = (await readJsonSafe(join(metaDir, 'android-correctness.json'))) as Array<Record<string, unknown>> | null
  const manifest = (await readJsonSafe(join(buildsDir, 'manifest.json'))) as Record<string, Record<string, unknown>> | null

  const measuredRounds = new Set(
    rows.filter((r) => r.is_warmup === 0).map((r) => r.round),
  ).size
  const warmupRounds = new Set(
    rows.filter((r) => r.is_warmup === 1).map((r) => r.round),
  ).size

  const out: string[] = []
  out.push('# NitroUI List Benchmark Results')
  out.push('')
  out.push(`Raw numbers: [${basename(csvPath)}](./${basename(csvPath)}).`)
  out.push('')
  out.push(
    `Values are shown as \`median [IQR]\` across ${measuredRounds || 'N'} fresh measured launches after ${warmupRounds} warmup launch(es) (\`IQR = Q3 - Q1\`, R-7 linear interpolation). Variants ran interleaved with rotated ordering across rounds. Delta tags: \`(noise)\` means IQRs overlap, \`|delta| <= max(IQR_base, IQR_var)\`, or \`|delta| <= 0.05 ms\` (\`0.10 MB\` for memory); \`*\` means all measured samples were separated from the baseline (non-overlapping min/max).`,
  )
  out.push('')
  out.push(
    '> Note: Simulator and emulator timings are only valid for comparing variants against each other on the same host, not as absolute end-user hardware performance.',
  )
  out.push('')
  out.push('## Variants')
  out.push('')
  for (const v of variants) {
    const role = baseline && v.name === baseline.name ? ' (baseline)' : ''
    out.push(`- **${v.name}** (\`${v.sha}\`)${role}`)
  }
  out.push('')

  if (manifest && variants.length > 0) {
    out.push('### Build artifact digests')
    out.push('')
    for (const v of variants) {
      const m = manifest[v.name]
      if (!m) continue
      const ios = m.ios as { binarySha256?: string; hbcSha256?: string } | undefined
      const and = m.android as { apkSha256?: string; runtimeSoSha256?: string; mainJsSha256?: string } | undefined
      out.push(
        `- **${v.name}** (\`${m.sha}\`): iOS bin \`${ios?.binarySha256?.slice(0, 12) ?? 'n/a'}\` / hbc \`${ios?.hbcSha256?.slice(0, 12) ?? 'n/a'}\`; Android apk \`${and?.apkSha256?.slice(0, 12) ?? 'n/a'}\` / native \`.so\` \`${and?.runtimeSoSha256?.slice(0, 12) ?? 'n/a'}\` / \`main.js\` \`${and?.mainJsSha256?.slice(0, 12) ?? 'n/a'}\`.`,
      )
    }
    out.push('')
  }

  if (iosMeta || androidMeta) {
    out.push('## Environment')
    out.push('')
    if (iosMeta) {
      out.push(
        `- **Host:** ${String(iosMeta.cpu ?? '')}, ${iosMeta.ramBytes ? `${Math.round(Number(iosMeta.ramBytes) / 1073741824)} GB RAM` : ''}, ${String(iosMeta.macOs ?? '').replaceAll('\n', ', ')}`,
      )
      out.push(`- **Xcode:** ${String(iosMeta.xcode ?? '').replaceAll('\n', ' ')}`)
      out.push(`- **iOS target:** iOS Simulator, **Release** (Static Hermes \`shermes\` framework + \`hermesc\` app bytecode)`)
    }
    if (androidMeta) {
      out.push(
        `- **Android target:** Android Emulator, **Release** (Static Hermes \`shermes\` framework + \`hermesc\` app bytecode, R8 minify enabled)`,
      )
      if (androidMeta.deviceInfo) {
        out.push(`- **Android device props:** \`${String(androidMeta.deviceInfo).replaceAll('\n', ' / ')}\``)
      }
    }
    out.push('')
  }

  out.push('## iOS results')
  out.push('')
  out.push(buildPlatformTable(rows, 'ios', variants, baseline))
  out.push('## Android results')
  out.push('')
  out.push(buildPlatformTable(rows, 'android', variants, baseline))

  if (iosCorr || androidCorr) {
    out.push('## Correctness checks')
    out.push('')
    if (iosCorr) {
      out.push('### iOS animated removal of visible rows')
      out.push('')
      for (const c of iosCorr) {
        out.push(
          `- **${c.variant}** (\`${c.sha}\`): ok=\`${c.ok}\`, jsErrors=\`${JSON.stringify(c.errors)}\`, logOutsideSnapshot=\`${c.logHasOutside}\`, outgoingBinds=\`${c.totalOutgoingBinds}\`, finalCount=\`${c.finalCount}\`, finalFirstKeys=\`${JSON.stringify(c.finalFirstKeys)}\``,
        )
      }
      out.push('')
    }
    if (androidCorr) {
      out.push('### Android animated removal of visible rows')
      out.push('')
      for (const c of androidCorr) {
        out.push(
          `- **${c.variant}** (\`${c.sha}\`): ok=\`${c.ok}\`, jsErrors=\`${JSON.stringify(c.errors)}\`, logOutsideSnapshot=\`${c.logHasOutside}\`, outgoingBinds=\`${c.totalOutgoingBinds}\`, finalCount=\`${c.finalCount}\`, finalFirstKeys=\`${JSON.stringify(c.finalFirstKeys)}\``,
        )
      }
      out.push('')
    }
  }

  await writeFile(outPath, out.join('\n'))
  console.log(`Wrote ${outPath} (${rows.length} CSV rows processed).`)
}

await main()
