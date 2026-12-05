import { createHash } from 'node:crypto'
import { copyFile, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'

export const BENCH_ROOT = resolve(import.meta.dir, '..')
export const HARNESS_DIR = join(BENCH_ROOT, 'harness')

export interface VariantSpec {
  name: string
  ref: string
  sha: string
}

const DEFAULT_VARIANT_FILES = [
  'packages/nitro-ui-renderer/src/components/List/List.tsx',
  'packages/nitro-ui-renderer/src/components/List/ListDataSource.ts',
]

const HARNESS_EXTRA_FILES = [
  'ListBenchScreen.tsx',
  'RemovalDemoScreen.tsx',
  'listBenchHooks.ts',
]

const USAGE = `Usage: bun scripts/build.ts --repo <path> --variants <name=ref,...> [options]

Options:
  --repo <path>          Path to local nitro-ui checkout (or env NITRO_UI_REPO)
  --variants <list>      Comma-separated name=commit pairs (e.g. base=4694a9e,head=2a7bd64)
  --platform <target>    ios | android | both (default: both)
  --ios-device <udid>    iOS Simulator UDID (required for iOS; or env IOS_DEVICE)
  --android-abi <abi>    Android ABI (default: arm64-v8a)
  --files <list>         Repo-relative files to swap per variant
                         (default: List.tsx and ListDataSource.ts)
  --jobs <n>             Max parallel build jobs (default: 4)
  --out <dir>            Output directory for archived builds (default: ./builds)
  --skip-typecheck       Skip running typecheck in apps/example
  -h, --help             Show this help message
`

function sha256Buffer(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex')
}

async function sha256File(path: string): Promise<string> {
  return sha256Buffer(await readFile(path))
}

async function runCmd(
  cmd: string[],
  options: { cwd: string; env?: Record<string, string | undefined>; capture?: boolean },
): Promise<string> {
  const proc = Bun.spawn(cmd, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdout: options.capture ? 'pipe' : 'inherit',
    stderr: 'inherit',
  })
  const out = options.capture ? await new Response(proc.stdout).text() : ''
  const code = await proc.exited
  if (code !== 0) {
    throw new Error(`Command failed (${code}): ${cmd.join(' ')}`)
  }
  return out
}

function parseVariantSpecs(raw: string): Array<{ name: string; ref: string }> {
  const pairs = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (pairs.length === 0) {
    throw new Error('Specify at least one variant in --variants name=commit,...')
  }
  const seen = new Set<string>()
  return pairs.map((pair) => {
    const eq = pair.indexOf('=')
    if (eq <= 0 || eq === pair.length - 1) {
      throw new Error(`Invalid variant "${pair}". Expected name=commit (for example base=4694a9e).`)
    }
    const name = pair.slice(0, eq).trim()
    const ref = pair.slice(eq + 1).trim()
    if (!/^[a-zA-Z0-9._-]+$/.test(name)) {
      throw new Error(`Invalid variant name "${name}". Use letters, digits, ".", "_", or "-".`)
    }
    if (seen.has(name)) {
      throw new Error(`Duplicate variant name "${name}".`)
    }
    seen.add(name)
    return { name, ref }
  })
}

async function resolveShortSha(repoRoot: string, ref: string): Promise<string> {
  const out = await runCmd(
    ['git', '-C', repoRoot, 'rev-parse', '--short=7', '--verify', `${ref}^{commit}`],
    { cwd: repoRoot, capture: true },
  )
  return out.trim()
}

async function gitShowHash(repoRoot: string, ref: string, relPath: string): Promise<string> {
  const proc = Bun.spawn(['git', '-C', repoRoot, 'show', `${ref}:${relPath}`], {
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const buf = new Uint8Array(await new Response(proc.stdout).arrayBuffer())
  const code = await proc.exited
  if (code !== 0) throw new Error(`git show ${ref}:${relPath} failed`)
  return sha256Buffer(buf)
}

async function ensureCleanTargets(repoRoot: string, variantFiles: string[]): Promise<void> {
  const targets = ['apps/example/src/App.tsx', ...variantFiles]
  const out = await runCmd(
    ['git', '-C', repoRoot, 'status', '--porcelain', '--', ...targets],
    { cwd: repoRoot, capture: true },
  )
  if (out.trim().length > 0) {
    throw new Error(
      `Target files in ${repoRoot} have uncommitted changes. Commit or stash them first:\n${out.trim()}`,
    )
  }
}

async function applyHarness(exampleRoot: string): Promise<{ createdReleaseManifest: boolean }> {
  const srcDir = join(exampleRoot, 'src')
  await copyFile(join(HARNESS_DIR, 'App.tsx'), join(srcDir, 'App.tsx'))
  for (const file of HARNESS_EXTRA_FILES) {
    await copyFile(join(HARNESS_DIR, file), join(srcDir, file))
  }
  // Allow loopback HTTP to the local benchmark coordinator in Release builds (mirrors src/debug/AndroidManifest.xml).
  const releaseManifestDir = join(exampleRoot, 'android/app/src/release')
  const releaseManifestPath = join(releaseManifestDir, 'AndroidManifest.xml')
  let createdReleaseManifest = false
  if (!existsSync(releaseManifestPath)) {
    await mkdir(releaseManifestDir, { recursive: true })
    await writeFile(
      releaseManifestPath,
      '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n  <application android:usesCleartextTraffic="true" />\n</manifest>\n',
    )
    createdReleaseManifest = true
  }
  return { createdReleaseManifest }
}

async function restoreRepo(
  repoRoot: string,
  exampleRoot: string,
  restoreRef: string,
  variantFiles: string[],
  createdReleaseManifest: boolean,
): Promise<void> {
  const srcDir = join(exampleRoot, 'src')
  for (const file of HARNESS_EXTRA_FILES) {
    await rm(join(srcDir, file), { force: true })
  }
  if (createdReleaseManifest) {
    await rm(join(exampleRoot, 'android/app/src/release'), { recursive: true, force: true })
  }
  await runCmd(
    ['git', '-C', repoRoot, 'checkout', restoreRef, '--', 'apps/example/src/App.tsx', ...variantFiles],
    { cwd: repoRoot },
  )
}

async function checkoutVariantFiles(
  repoRoot: string,
  ref: string,
  variantFiles: string[],
): Promise<Record<string, string>> {
  await runCmd(['git', '-C', repoRoot, 'checkout', ref, '--', ...variantFiles], { cwd: repoRoot })
  const hashes: Record<string, string> = {}
  for (const rel of variantFiles) {
    const actual = await sha256File(join(repoRoot, rel))
    const expected = await gitShowHash(repoRoot, ref, rel)
    if (actual !== expected) {
      throw new Error(`Hash mismatch for ${rel} at ${ref}: actual=${actual} expected=${expected}`)
    }
    hashes[rel] = actual
  }
  return hashes
}

async function findAndroidNinjaDir(androidHome: string): Promise<string | null> {
  const cmakeRoot = join(androidHome, 'cmake')
  if (!existsSync(cmakeRoot)) return null
  const versions = (await readdir(cmakeRoot)).sort().reverse()
  for (const ver of versions) {
    const binDir = join(cmakeRoot, ver, 'bin')
    if (existsSync(join(binDir, 'ninja'))) {
      return binDir
    }
  }
  return null
}

async function buildEnv(jobs: number): Promise<Record<string, string | undefined>> {
  const home = homedir()
  const defaultSdk =
    process.platform === 'darwin' ? join(home, 'Library/Android/sdk') : join(home, 'Android/Sdk')
  const androidHome = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? defaultSdk
  const ninjaDir = await findAndroidNinjaDir(androidHome)
  const extraPath = [
    ninjaDir,
    join(home, '.bun/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ].filter((p): p is string => p !== null && existsSync(p))
  return {
    ...process.env,
    ANDROID_HOME: androidHome,
    CMAKE_BUILD_PARALLEL_LEVEL: String(jobs),
    PATH: [...extraPath, process.env.PATH ?? ''].filter(Boolean).join(':'),
  }
}

async function buildIOSVariant(
  exampleRoot: string,
  buildsDir: string,
  variant: VariantSpec,
  iosDeviceId: string,
  jobs: number,
  env: Record<string, string | undefined>,
): Promise<{ appPath: string; binarySha256: string; hbcSha256: string }> {
  const derivedData = join(exampleRoot, '.nitro/build')
  const args = [
    'xcodebuild',
    '-project',
    join(exampleRoot, 'NitroUI Example.xcodeproj'),
    '-scheme',
    'NitroUI Example',
    '-configuration',
    'Release',
    '-destination',
    `platform=iOS Simulator,id=${iosDeviceId}`,
    '-derivedDataPath',
    derivedData,
    '-jobs',
    String(jobs),
    'CODE_SIGNING_ALLOWED=NO',
    'build',
  ]
  console.log(`\n=== Building iOS Release: ${variant.name} (${variant.sha}) ===`)
  await runCmd(args, { cwd: exampleRoot, env })

  const builtApp = join(derivedData, 'Build/Products/Release-iphonesimulator/NitroUI Example.app')
  if (!existsSync(join(builtApp, 'Info.plist'))) {
    throw new Error(`Built iOS app missing at ${builtApp}`)
  }

  const destDir = join(buildsDir, 'ios', variant.name)
  const destApp = join(destDir, 'NitroUI Example.app')
  await rm(destDir, { recursive: true, force: true })
  await mkdir(destDir, { recursive: true })
  await cp(builtApp, destApp, { recursive: true })

  const binarySha256 = await sha256File(join(destApp, 'NitroUI Example'))
  const hbcSha256 = await sha256File(join(destApp, 'main.hbc'))
  const relPath = relative(buildsDir, destApp)
  console.log(`Saved ${relPath} (bin=${binarySha256.slice(0, 12)}, hbc=${hbcSha256.slice(0, 12)})`)
  return { appPath: relPath, binarySha256, hbcSha256 }
}

async function buildAndroidVariant(
  exampleRoot: string,
  buildsDir: string,
  variant: VariantSpec,
  abi: string,
  jobs: number,
  env: Record<string, string | undefined>,
): Promise<{ apkPath: string; apkSha256: string; mainJsSha256: string; runtimeSoSha256: string }> {
  const androidDir = join(exampleRoot, 'android')
  const gradlew = join(androidDir, 'gradlew')
  console.log(`\n=== Building Android Release (${abi}): ${variant.name} (${variant.sha}) ===`)
  await runCmd(
    [
      gradlew,
      ':app:recordReleaseNitroUIApk',
      `-PnitroUIAbis=${abi}`,
      `--max-workers=${jobs}`,
      '--console=plain',
    ],
    { cwd: androidDir, env },
  )

  const metadataPath = join(exampleRoot, '.nitro/android/apks/release.json')
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8')) as {
    applicationId: string
    elements: Array<{ outputFile: string; filters: Array<{ type: string; identifier: string }> }>
  }
  const match = metadata.elements.find((e) =>
    e.filters.every((f) => f.type === 'ABI' && f.identifier === abi),
  )
  if (!match || !existsSync(match.outputFile)) {
    throw new Error(`Could not locate Release APK in ${metadataPath}`)
  }

  const destDir = join(buildsDir, 'android', variant.name)
  const destApk = join(destDir, 'app-release.apk')
  await rm(destDir, { recursive: true, force: true })
  await mkdir(destDir, { recursive: true })
  await copyFile(match.outputFile, destApk)

  const apkSha256 = await sha256File(destApk)
  const mainProc = Bun.spawn(['unzip', '-p', destApk, 'assets/main.js'], {
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const mainBytes = new Uint8Array(await new Response(mainProc.stdout).arrayBuffer())
  if ((await mainProc.exited) !== 0) {
    throw new Error(`Failed reading assets/main.js from ${destApk}`)
  }
  const mainJsSha256 = sha256Buffer(mainBytes)
  const listOut = await runCmd(['unzip', '-Z1', destApk], { cwd: exampleRoot, capture: true })
  const soEntries = listOut
    .split('\n')
    .filter((line) => line.startsWith(`lib/${abi}/`) && line.endsWith('.so'))
    .sort()
  const hash = createHash('sha256')
  for (const entry of soEntries) {
    const proc = Bun.spawn(['unzip', '-p', destApk, entry], { stdout: 'pipe', stderr: 'inherit' })
    const bytes = new Uint8Array(await new Response(proc.stdout).arrayBuffer())
    await proc.exited
    hash.update(entry)
    hash.update(sha256Buffer(bytes))
  }
  const runtimeSoSha256 = hash.digest('hex')
  const relPath = relative(buildsDir, destApk)
  console.log(
    `Saved ${relPath} (apk=${apkSha256.slice(0, 12)}, main=${mainJsSha256.slice(0, 12)}, so=${runtimeSoSha256.slice(0, 12)})`,
  )
  return { apkPath: relPath, apkSha256, mainJsSha256, runtimeSoSha256 }
}

async function main() {
  const { values } = parseArgs({
    options: {
      repo: { type: 'string' },
      platform: { type: 'string', default: 'both' },
      'ios-device': { type: 'string' },
      'android-abi': { type: 'string', default: 'arm64-v8a' },
      variants: { type: 'string' },
      files: { type: 'string' },
      jobs: { type: 'string', default: '4' },
      out: { type: 'string', default: join(BENCH_ROOT, 'builds') },
      'skip-typecheck': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })

  if (values.help) {
    console.log(USAGE)
    return
  }

  const repoRaw = values.repo ?? process.env.NITRO_UI_REPO
  if (!repoRaw) {
    throw new Error('Specify --repo <path-to-nitro-ui> or set NITRO_UI_REPO.\n\n' + USAGE)
  }
  const repoRoot = resolve(repoRaw)
  const exampleRoot = join(repoRoot, 'apps/example')
  if (!existsSync(join(exampleRoot, 'package.json'))) {
    throw new Error(`apps/example/package.json not found under ${repoRoot}`)
  }

  const platforms = values.platform === 'both' ? ['ios', 'android'] : [values.platform]
  for (const p of platforms) {
    if (p !== 'ios' && p !== 'android') {
      throw new Error(`Invalid --platform: ${p}. Expected ios, android, or both.`)
    }
  }

  const iosDeviceId = values['ios-device'] ?? process.env.IOS_DEVICE
  if (platforms.includes('ios') && !iosDeviceId) {
    throw new Error('Specify --ios-device <simulator-udid> (or set IOS_DEVICE) when building for iOS.')
  }

  const variantsRaw = values.variants
  if (!variantsRaw) {
    throw new Error('Specify --variants name=commit,... (for example base=4694a9e,head=2a7bd64).\n\n' + USAGE)
  }
  const parsedVariants = parseVariantSpecs(variantsRaw)
  const selected: VariantSpec[] = []
  for (const v of parsedVariants) {
    const sha = await resolveShortSha(repoRoot, v.ref)
    selected.push({ name: v.name, ref: v.ref, sha })
  }

  const variantFiles = values.files
    ? values.files
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : DEFAULT_VARIANT_FILES

  const jobs = Number(values.jobs)
  if (!Number.isInteger(jobs) || jobs < 1) {
    throw new Error(`Invalid --jobs value: ${values.jobs}`)
  }

  const buildsDir = resolve(values.out)
  await ensureCleanTargets(repoRoot, variantFiles)
  const origHead = (
    await runCmd(['git', '-C', repoRoot, 'rev-parse', 'HEAD'], { cwd: repoRoot, capture: true })
  ).trim()

  const env = await buildEnv(jobs)
  const manifestPath = join(buildsDir, 'manifest.json')
  const manifest: Record<string, unknown> = existsSync(manifestPath)
    ? (JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>)
    : {}

  let createdReleaseManifest = false
  let caught: unknown
  try {
    const applied = await applyHarness(exampleRoot)
    createdReleaseManifest = applied.createdReleaseManifest

    if (!values['skip-typecheck']) {
      console.log('=== Typechecking apps/example with benchmark harness ===')
      await runCmd(['bun', 'run', 'typecheck'], { cwd: exampleRoot, env })
    }

    const sourceSignatures = new Map<string, string>()
    for (const variant of selected) {
      const sourceHashes = await checkoutVariantFiles(repoRoot, variant.ref, variantFiles)
      sourceSignatures.set(variant.name, JSON.stringify(sourceHashes))
      const entry = (manifest[variant.name] as Record<string, unknown> | undefined) ?? {}
      entry.ref = variant.ref
      entry.sha = variant.sha
      entry.sourceHashes = sourceHashes
      entry.builtAt = new Date().toISOString()

      if (platforms.includes('ios')) {
        entry.ios = await buildIOSVariant(exampleRoot, buildsDir, variant, iosDeviceId!, jobs, env)
      }
      if (platforms.includes('android')) {
        entry.android = await buildAndroidVariant(
          exampleRoot,
          buildsDir,
          variant,
          values['android-abi'],
          jobs,
          env,
        )
      }
      manifest[variant.name] = entry
      await mkdir(buildsDir, { recursive: true })
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
    }

    const distinctSourceCount = new Set(sourceSignatures.values()).size
    if (selected.length > 1 && distinctSourceCount === selected.length) {
      if (platforms.includes('ios')) {
        const bins = new Set(
          selected.map(
            (v) => (manifest[v.name] as Record<string, { binarySha256: string }>).ios.binarySha256,
          ),
        )
        if (bins.size !== selected.length) {
          throw new Error(
            `Expected ${selected.length} distinct iOS binaries across variants, got ${bins.size}.`,
          )
        }
        console.log(`Verified all ${selected.length} iOS Release binaries have distinct SHA-256 digests.`)
      }
      if (platforms.includes('android')) {
        const sos = new Set(
          selected.map(
            (v) =>
              (manifest[v.name] as Record<string, { runtimeSoSha256: string }>).android
                .runtimeSoSha256,
          ),
        )
        if (sos.size !== selected.length) {
          throw new Error(
            `Expected ${selected.length} distinct Android native frameworks across variants, got ${sos.size}.`,
          )
        }
        console.log(
          `Verified all ${selected.length} Android Release native frameworks have distinct SHA-256 digests.`,
        )
      }
    }
  } catch (err) {
    caught = err
  } finally {
    console.log(`\n=== Restoring nitro-ui working tree to ${origHead.slice(0, 7)} ===`)
    await restoreRepo(repoRoot, exampleRoot, origHead, variantFiles, createdReleaseManifest)
  }
  if (caught !== undefined) {
    throw caught
  }
}

await main()
