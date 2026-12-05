# NitroUI List Benchmark Harness

External benchmark, correctness, and animated removal demo harness for NitroUI's `List` and `ListDataSource` (`margelo/nitro-ui#1117`).

It keeps all instrumentation outside the `nitro-ui` repository. At build time, `scripts/build.ts` temporarily copies `harness/` into `apps/example/src/`, swaps `List.tsx` and `ListDataSource.ts` for each requested commit, compiles Release apps (Static Hermes `shermes` + `hermesc`), archives them under `./builds/`, and restores the `nitro-ui` working tree on exit.

## Included results

- [RESULTS.md](./RESULTS.md): summary tables, methodology notes, and correctness check output comparing `base` (`0317f91`), `full` (`75144b0`), and `small` (`2c0c2cf`, whose `List.tsx` and `ListDataSource.ts` match PR #1117 head `2a7bd64`).
- [results.csv](./results.csv): all per-phase benchmark measurements (1 warmup + 5 measured interleaved launches per variant, platform, and list size `N` in `{100, 1000, 10000, 100000}`).
- `raw/`: per-launch JSON records from the recorded benchmark and correctness runs.
- `meta/` and `screenshots/`: correctness check summaries and post-removal screenshots.

## What it measures and how the hooks work

No files in `packages/nitro-ui-renderer` are edited. `harness/listBenchHooks.ts` installs two runtime wrappers from `apps/example/src/`:

1. **`ListView.applySnapshot` wrapper:** calls `registerView('ListView', factory)` without passing `propSetters` (so `ListHost` prop setters stay untouched). Inside the factory it constructs the real native `HybridListView` via `NitroModulesProxy.getHybridClass('renderer.ListView')`, then defines an own `applySnapshot` method with `Object.defineProperty` to wrap descriptor submission, the native `renderer` callback, and `onApplied`.
2. **`ListDataSource` wrapper:** wraps `ds.getSnapshot` and `ds.subscribe` on the benchmark data source instance.
   - **Mount:** `replaceData` measures `[tBeforeReplace, tAfterReplace]` (no subscriber attached yet). `applyPrep` measures `[tGetSnapshotReturn, tApplySnapshotEnter]`, covering `List`'s descriptor and lookup-map preparation.
   - **Update:** `replaceData` measures `[tBeforeReplace, tSubscriberEnter]`, isolating `ListDataSource.replaceData` from the synchronous subscriber callback. `applyPrep` measures `[tSubscriberEnter, tApplySnapshotEnter]`.
   - **Both:** `nativeApplyCall` measures `[tApplySnapshotEnter, tApplySnapshotReturn]` (synchronous JSI transfer into the native snapshot). `onApplied` measures `[tOnAppliedEnter, tOnAppliedExit]`. `jsTotal` is `replaceData + applyPrep + onApplied`. `total` is `[tBeforeReplace, tOnAppliedExit]`.

Per launch (for each `N`):
- **Mount (no comparator):** mounts a fresh `N`-row fixed-height (`48 pt`) `List`, drops the local item array reference, waits 2 frames + 800 ms, then records `HermesInternal.getInstrumentedStats()` and holds `POST /idle` while the host collects process memory (`footprint -f bytes --noCategories -p <pid>` on iOS, `adb shell dumpsys meminfo com.margelo.nitroui.example` on Android).
- **Updates:** shallow-copies the `N`-row array, replaces visible index `2` with a new item object, and appends one item at index `N`. Runs 4 update scenarios (each starting from a freshly mounted `N`-row `List`): without and with `isContentEqualByType`, each both instant (`animated = false`) and animated (`animated = true`).

## Harness modes

- `bench`: runs mount + idle memory + the 4 update scenarios across `--sizes`, rotating variant execution order across rounds.
- `correctness`: runs 6 animated visible-row removal/mutation steps (both without and with `isContentEqualByType`), captures a screenshot, and scans device logs (`simctl spawn log` / `adb logcat`) for `Native List requested an item outside its snapshot`.
- `demo`: mounts 30 labelled rows (`Row 0` to `Row 29`) with an on-screen caption banner and performs 4 animated `replaceData` updates separated by 1.5 s pauses (remove middle visible row, remove first visible row, remove two visible rows at once, remove a visible row and insert `Row 30 (new)`). Ends with `Done, no errors` only if zero JS errors or snapshot misses occurred. Also available manually by tapping **Removal demo** when no coordinator is running on `127.0.0.1:19876`.

## Requirements

- [Bun](https://bun.sh/) (1.4+)
- Local `nitro-ui` git checkout with dependencies installed (`apps/example/src/App.tsx`, `List.tsx`, and `ListDataSource.ts` must have no uncommitted edits)
- [`agent-device`](https://www.npmjs.com/package/agent-device) CLI (`>= 0.20.0`) on `PATH`, or a custom command passed via `--agent-device-cmd` / `AGENT_DEVICE_CMD`
- **iOS:** macOS, Xcode with `xcodebuild` and `xcrun simctl`, a booted iOS Simulator
- **Android:** Android SDK (`ANDROID_HOME`), Android NDK + CMake/Ninja matching `nitro-ui`, JDK 17 (`JAVA_HOME`), `adb`, a booted Android Emulator (or device)

## Usage

Run all commands from this repository root. Boot one device at a time.

### 1. Build Release variants

Pass `--repo <path>` (or set `NITRO_UI_REPO`) and `--variants` as comma-separated `name=commit` pairs. For example, comparing upstream `main` (`4694a9e`) against PR #1117 head (`2a7bd64`):

```bash
# iOS Simulator Release builds
bun scripts/build.ts \
  --repo /path/to/nitro-ui \
  --platform ios \
  --ios-device <ios-simulator-udid> \
  --variants base=4694a9e,head=2a7bd64 \
  --jobs 4

# Android Emulator Release builds (set JAVA_HOME to JDK 17 if needed)
bun scripts/build.ts \
  --repo /path/to/nitro-ui \
  --platform android \
  --android-abi arm64-v8a \
  --variants base=4694a9e,head=2a7bd64 \
  --jobs 4
```

Use `--platform both` to build both targets in one pass. On Android, `scripts/build.ts` temporarily writes `apps/example/android/app/src/release/AndroidManifest.xml` with `android:usesCleartextTraffic="true"` so the Release app can talk to the loopback coordinator on `127.0.0.1:19876`, then deletes it when restoring the repo.

### 2. Run on iOS

Find your simulator UDID with `xcrun simctl list devices booted` (boot one with `xcrun simctl boot <udid>` if needed):

```bash
# Correctness check
bun scripts/run-bench.ts \
  --platform ios \
  --device <ios-simulator-udid> \
  --variants base=4694a9e,head=2a7bd64 \
  --mode correctness

# Interleaved benchmark (1 warmup + 5 measured rounds per size)
bun scripts/run-bench.ts \
  --platform ios \
  --device <ios-simulator-udid> \
  --variants base=4694a9e,head=2a7bd64 \
  --mode bench \
  --sizes 100,1000,10000,100000 \
  --warmups 1 \
  --runs 5 \
  --csv ./results-new.csv

# Record the animated removal demo on a single variant
bun scripts/run-bench.ts \
  --platform ios \
  --device <ios-simulator-udid> \
  --variants head=2a7bd64 \
  --mode demo \
  --record ./evidence/ios-animated-removal.mp4
```

### 3. Run on Android

Find your emulator serial with `adb devices` (for example `emulator-5554`):

```bash
# Correctness check
bun scripts/run-bench.ts \
  --platform android \
  --device <adb-serial> \
  --variants base=4694a9e,head=2a7bd64 \
  --mode correctness

# Interleaved benchmark (append to the iOS CSV)
bun scripts/run-bench.ts \
  --platform android \
  --device <adb-serial> \
  --variants base=4694a9e,head=2a7bd64 \
  --mode bench \
  --sizes 100,1000,10000,100000 \
  --warmups 1 \
  --runs 5 \
  --csv ./results-new.csv \
  --append

# Record the animated removal demo on a single variant
bun scripts/run-bench.ts \
  --platform android \
  --device <adb-serial> \
  --variants head=2a7bd64 \
  --mode demo \
  --record ./evidence/android-animated-removal.mp4
```

`scripts/run-bench.ts` sets up `adb -s <adb-serial> reverse tcp:19876 tcp:19876` automatically so the Android app can reach the host coordinator at `http://127.0.0.1:19876`.

### 4. Generate Markdown summary

```bash
bun scripts/summarize.ts --csv ./results-new.csv --out ./RESULTS-new.md --baseline base
```

## Device driver (`agent-device`)

`scripts/run-bench.ts` uses `agent-device` for app launches (`open <appId>`), app teardown (`close <appId>`), screenshots (`screenshot <path>`), and demo recording (`record start` / `record stop`). Installs use `xcrun simctl install` / `adb install`, and memory sampling uses `footprint` / `adb shell dumpsys meminfo`.

Without `--agent-device-cmd`, the runner invokes plain `agent-device` directly:
- iOS: `agent-device --platform ios --udid <device>`
- Android: `agent-device --platform android --serial <device>`

To use a custom wrapper binary, a pinned session, or a different script that implements the same `open`, `close`, `screenshot`, and `record start|stop` subcommands, pass `--agent-device-cmd "<command prefix>"` or set `AGENT_DEVICE_CMD`.

You can also skip `run-bench.ts` and `agent-device` completely: install the built app on any simulator/emulator, launch it with no coordinator running on port `19876`, and tap `100`, `1k`, `10k`, `100k`, `Corr`, or `Removal demo` in the header bar.

## License

MIT. See [LICENSE](./LICENSE).
