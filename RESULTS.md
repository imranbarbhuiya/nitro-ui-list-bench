# NitroUI List JS Optimisation Benchmark Results

Raw numbers: [results.csv](./results.csv).

Values are shown as `median [IQR]` across 5 fresh measured launches after 1 warmup launch (`IQR = Q3 - Q1`, R-7 linear interpolation). Variants ran interleaved with rotated ordering across rounds. Delta tags: `(noise)` means IQRs overlap, `|delta| <= max(IQR_base, IQR_var)`, or `|delta| <= 0.05 ms` (`0.10 MB` for memory); `*` means all 5 samples were completely separated from baseline (non-overlapping min/max, exact two-sided Mann-Whitney `p = 0.0079`).

> Note: Simulator and emulator timings are only valid for comparing the three variants against each other on the same host, not as absolute end-user hardware performance.

## Variants

- **base** (`0317f91`): upstream `main` baseline.
- **full** (`75144b0`): `perf(renderer): eliminate redundant O(N) allocations in ListDataSource and List` (excludes `3f6f0ed`).
- **small** (`2c0c2cf`): `perf(renderer): skip whole-list lookups that List and ListDataSource do not need`.

### Build artifact digests

- **base** (`0317f91`): iOS bin `c173e56d28de` / hbc `668bf5b09826`; Android apk `d3d3e98aa130` / native `.so` `45f1384c6414` / `main.js` `71caeae3ee4c`.
- **full** (`75144b0`): iOS bin `03a03e0faf36` / hbc `2569a58d3880`; Android apk `27c45159e06f` / native `.so` `b544647642fa` / `main.js` `b1ff1bd454c0`.
- **small** (`2c0c2cf`): iOS bin `ec9daf99d00d` / hbc `12b6407be3fb`; Android apk `3e3bc3ae1fe9` / native `.so` `fd35651a2fff` / `main.js` `ecd54401726b`.

## Environment

- **Host:** Apple M3 (8 cores), 24 GB RAM, macOS 27.2.1 (Build 26B131)
- **Xcode:** Xcode 27.2 Build version 27B52
- **Android toolchain:** Gradle 8.13, Android SDK 36, NDK 29.0.14206865, CMake 3.22.1, Eclipse Adoptium JDK 17.0.19+10
- **Initial host state (before builds):** load averages `1.98 2.40 2.43`, Battery Power 50% discharging, swap `1351.06M / 3072.00M`, disk available `107 GiB`
- **iOS target:** iPhone 17 Pro Simulator, iOS 27.2, **Release** (Static Hermes `shermes` framework + `hermesc` app bytecode)
- **iOS host load & power (post-run snapshot):** `17:33 up 2 days, 16:14, 2 users, load averages: 3.56 12.87 16.71` | Battery Power 35% discharging | swap `2052.44M / 3072.00M`
- **iOS per-launch `load_1m` ranges (shared host):** N=100 `17.15-64.31`, N=1,000 `6.57-11.97`, N=10,000 `5.02-10.86`, N=100,000 `3.56-8.45`
- **Android target:** Pixel 9 Emulator, Android 16 (API 36, `arm64-v8a`), **Release** (Static Hermes `shermes` framework + `hermesc` app bytecode, R8 minify enabled)
- **Android device props:** `sdk_gphone64_arm64 / 16 / 36 / arm64-v8a / google/sdk_gphone64_arm64/emu64a:16/BE2A.250530.026.D1/13818094:user/release-keys`
- **Android host load & power (post-run snapshot):** `18:00 up 2 days, 16:42, 1 user, load averages: 11.59 9.27 9.12` | Battery Power 21% discharging | swap `2028.44M / 3072.00M`
- **Android per-launch `load_1m` ranges (shared host):** N=100 `6.39-13.14`, N=1,000 `10.27-12.47`, N=10,000 `6.96-9.32`, N=100,000 `7.54-12.21`

## Instrumentation method (identical across all three variants)

Zero files inside `packages/nitro-ui-renderer` were modified. All hooks live outside the repo in `harness/listBenchHooks.ts` and are applied only to `apps/example/src/` at build time:

1. **`ListView.applySnapshot` wrapper:** calls `registerView('ListView', factory)` without `propSetters` (preserving `ListHost` prop setters verbatim) and uses `NitroModulesProxy.getHybridClass('renderer.ListView')` to construct the real native `HybridListView`, then defines an own `applySnapshot` property via `Object.defineProperty` (shadowing the non-writable prototype method on that instance).
2. **`ListDataSource` wrapper:** wraps `ds.getSnapshot` and `ds.subscribe` on the benchmark instance.
   - **Mount:** `replaceData` = `[tBeforeReplace, tAfterReplace]` (no subscribers yet). `applyPrep` = `[tGetSnapshotReturn, tApplySnapshotEnter]` (immediately wraps `apply(snapshot)` descriptor/Map construction).
   - **Update:** `replaceData` = `[tBeforeReplace, tSubscriberEnter]` (pure `ListDataSource.replaceData` excluding synchronous subscriber `apply`). `applyPrep` = `[tSubscriberEnter, tApplySnapshotEnter]`.
   - **Both:** `nativeApplyCall` = `[tApplySnapshotEnter, tApplySnapshotReturn]` (synchronous JSI bridge transfer + Swift `NativeListSnapshot` / Kotlin `PendingSnapshot`). `onApplied` = `[tOnAppliedEnter, tOnAppliedExit]`. `JS total` = `replaceData + applyPrep + onApplied`. `Total` = `[tBeforeReplace, tOnAppliedExit]`.
3. **Memory after mount, at idle:** after `mount` completes (`onApplied` + first visible cell bound), the local `mountItems` array reference is dropped and the app waits 2 frames + 800 ms before sampling `HermesInternal.getInstrumentedStats()` and holding a `POST /idle` request while the host runs `footprint -f bytes --noCategories -p <pid>` (iOS) or `adb shell dumpsys meminfo com.margelo.nitroui.example` (Android).
4. **Update payload:** shallow copy of the N-row array (`baseItems.slice()`), replacing index `2` (a visible row) with a fresh item object (`Row 2 (upd-...)`) and appending a fresh item at index `N`. Fixed height `48 pt` (`estimatedItemSize={48}`). Each update scenario starts from a freshly mounted N-row `List`.

## iOS results (iPhone 17 Pro Simulator, iOS 27.2, Release)

| Scenario | N | Metric | base (`0317f91`) | full (`75144b0`) | small (`2c0c2cf`) | full vs base | small vs base |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| Mount (no comparator) | 100 | replaceData (ms) | 0.046 [0.001] | 0.033 [0.001] | 0.041 [0.002] | -0.013 ms (-28.9%) (noise) | -0.005 ms (-10.9%) (noise) |
| Mount (no comparator) | 100 | applyPrep (ms) | 0.026 [0.001] | 0.015 [0.001] | 0.023 [0.004] | -0.011 ms (-43.0%) (noise) | -0.003 ms (-12.1%) (noise) |
| Mount (no comparator) | 100 | onApplied (ms) | 0.026 [0.003] | 0.001 [0.000] | 0.008 [0.003] | -0.025 ms (-96.9%) (noise) | -0.018 ms (-68.1%) (noise) |
| Mount (no comparator) | 100 | JS total (ms) | 0.099 [0.006] | 0.048 [0.001] | 0.070 [0.008] | -0.051 ms (-51.2%) * | -0.029 ms (-29.7%) (noise) |
| Mount (no comparator) | 100 | native applySnapshot call (ms) | 0.095 [0.006] | 0.094 [0.006] | 0.094 [0.017] | -0.001 ms (-0.9%) (noise) | -0.001 ms (-0.9%) (noise) |
| Mount (no comparator) | 100 | Total replaceData→onApplied (ms) | 37.68 [6.488] | 31.70 [4.957] | 35.19 [5.538] | -5.972 ms (-15.9%) (noise) | -2.487 ms (-6.6%) (noise) |
| Mount (no comparator) | 1,000 | replaceData (ms) | 0.339 [0.005] | 0.230 [0.006] | 0.291 [0.013] | -0.108 ms (-32.0%) * | -0.048 ms (-14.1%) (noise) |
| Mount (no comparator) | 1,000 | applyPrep (ms) | 0.129 [0.010] | 0.086 [0.012] | 0.122 [0.008] | -0.043 ms (-33.3%) (noise) | -0.007 ms (-5.7%) (noise) |
| Mount (no comparator) | 1,000 | onApplied (ms) | 0.157 [0.004] | 0.001 [0.000] | 0.007 [0.001] | -0.156 ms (-99.5%) * | -0.150 ms (-95.4%) * |
| Mount (no comparator) | 1,000 | JS total (ms) | 0.629 [0.023] | 0.318 [0.006] | 0.434 [0.022] | -0.312 ms (-49.5%) * | -0.196 ms (-31.1%) * |
| Mount (no comparator) | 1,000 | native applySnapshot call (ms) | 0.476 [0.008] | 0.465 [0.018] | 0.465 [0.030] | -0.011 ms (-2.4%) (noise) | -0.011 ms (-2.4%) (noise) |
| Mount (no comparator) | 1,000 | Total replaceData→onApplied (ms) | 40.87 [0.562] | 34.01 [1.968] | 40.31 [4.503] | -6.857 ms (-16.8%) | -0.563 ms (-1.4%) (noise) |
| Mount (no comparator) | 10,000 | replaceData (ms) | 4.752 [0.373] | 3.387 [0.102] | 4.055 [0.141] | -1.365 ms (-28.7%) * | -0.698 ms (-14.7%) * |
| Mount (no comparator) | 10,000 | applyPrep (ms) | 0.875 [0.043] | 1.080 [0.020] | 1.364 [0.016] | +0.205 ms (+23.4%) * | +0.489 ms (+55.9%) * |
| Mount (no comparator) | 10,000 | onApplied (ms) | 1.307 [0.056] | 0.001 [0.000] | 0.005 [0.001] | -1.306 ms (-99.9%) * | -1.301 ms (-99.6%) * |
| Mount (no comparator) | 10,000 | JS total (ms) | 6.924 [0.397] | 4.475 [0.118] | 5.427 [0.253] | -2.449 ms (-35.4%) * | -1.496 ms (-21.6%) * |
| Mount (no comparator) | 10,000 | native applySnapshot call (ms) | 4.300 [0.115] | 4.232 [0.130] | 4.279 [0.050] | -0.068 ms (-1.6%) (noise) | -0.020 ms (-0.5%) (noise) |
| Mount (no comparator) | 10,000 | Total replaceData→onApplied (ms) | 67.02 [2.273] | 65.02 [8.907] | 66.76 [10.35] | -2.005 ms (-3.0%) (noise) | -0.263 ms (-0.4%) (noise) |
| Mount (no comparator) | 100,000 | replaceData (ms) | 40.15 [5.575] | 32.47 [1.461] | 34.04 [5.372] | -7.684 ms (-19.1%) * | -6.109 ms (-15.2%) (noise) |
| Mount (no comparator) | 100,000 | applyPrep (ms) | 14.22 [2.220] | 7.653 [0.131] | 16.66 [2.848] | -6.572 ms (-46.2%) * | +2.437 ms (+17.1%) (noise) |
| Mount (no comparator) | 100,000 | onApplied (ms) | 11.39 [0.383] | 0.001 [0.000] | 0.011 [0.006] | -11.39 ms (-100.0%) * | -11.38 ms (-99.9%) * |
| Mount (no comparator) | 100,000 | JS total (ms) | 65.50 [8.786] | 40.22 [1.788] | 52.64 [6.309] | -25.28 ms (-38.6%) * | -12.86 ms (-19.6%) |
| Mount (no comparator) | 100,000 | native applySnapshot call (ms) | 43.34 [0.885] | 42.62 [0.597] | 45.61 [5.626] | -0.716 ms (-1.7%) (noise) | +2.270 ms (+5.2%) (noise) |
| Mount (no comparator) | 100,000 | Total replaceData→onApplied (ms) | 310.4 [19.83] | 289.0 [29.68] | 336.0 [49.58] | -21.40 ms (-6.9%) (noise) | +25.63 ms (+8.3%) (noise) |
| Mount (with comparator, warm heap) | 100 | replaceData (ms) | 0.049 [0.001] | 0.037 [0.001] | 0.043 [0.001] | -0.011 ms (-23.0%) (noise) | -0.006 ms (-12.1%) (noise) |
| Mount (with comparator, warm heap) | 100 | applyPrep (ms) | 0.016 [0.001] | 0.008 [0.000] | 0.012 [0.001] | -0.007 ms (-47.8%) (noise) | -0.003 ms (-21.7%) (noise) |
| Mount (with comparator, warm heap) | 100 | onApplied (ms) | 0.021 [0.003] | 0.001 [0.000] | 0.004 [0.000] | -0.020 ms (-97.6%) (noise) | -0.017 ms (-80.6%) (noise) |
| Mount (with comparator, warm heap) | 100 | JS total (ms) | 0.085 [0.002] | 0.046 [0.001] | 0.059 [0.004] | -0.038 ms (-45.3%) (noise) | -0.025 ms (-30.1%) (noise) |
| Mount (with comparator, warm heap) | 100 | native applySnapshot call (ms) | 0.056 [0.002] | 0.055 [0.002] | 0.054 [0.004] | -0.001 ms (-2.7%) (noise) | -0.002 ms (-4.5%) (noise) |
| Mount (with comparator, warm heap) | 100 | Total replaceData→onApplied (ms) | 5.618 [0.078] | 5.590 [0.140] | 5.589 [0.236] | -0.028 ms (-0.5%) (noise) | -0.029 ms (-0.5%) (noise) |
| Mount (with comparator, warm heap) | 1,000 | replaceData (ms) | 0.321 [0.034] | 0.234 [0.003] | 0.261 [0.007] | -0.087 ms (-27.2%) * | -0.060 ms (-18.6%) * |
| Mount (with comparator, warm heap) | 1,000 | applyPrep (ms) | 0.100 [0.009] | 0.479 [0.030] | 0.088 [0.008] | +0.379 ms (+377.6%) | -0.012 ms (-12.2%) (noise) |
| Mount (with comparator, warm heap) | 1,000 | onApplied (ms) | 0.111 [0.002] | 0.001 [0.000] | 0.004 [0.001] | -0.110 ms (-99.5%) * | -0.106 ms (-95.9%) * |
| Mount (with comparator, warm heap) | 1,000 | JS total (ms) | 0.533 [0.046] | 0.711 [0.033] | 0.351 [0.017] | +0.178 ms (+33.5%) | -0.181 ms (-34.0%) * |
| Mount (with comparator, warm heap) | 1,000 | native applySnapshot call (ms) | 0.427 [0.016] | 0.430 [0.005] | 0.424 [0.004] | +0.003 ms (+0.7%) (noise) | -0.003 ms (-0.8%) (noise) |
| Mount (with comparator, warm heap) | 1,000 | Total replaceData→onApplied (ms) | 8.652 [1.033] | 8.240 [0.462] | 7.792 [0.680] | -0.412 ms (-4.8%) (noise) | -0.860 ms (-9.9%) (noise) |
| Mount (with comparator, warm heap) | 10,000 | replaceData (ms) | 3.424 [0.093] | 2.615 [0.031] | 2.938 [0.283] | -0.808 ms (-23.6%) * | -0.485 ms (-14.2%) |
| Mount (with comparator, warm heap) | 10,000 | applyPrep (ms) | 1.371 [0.028] | 0.627 [0.017] | 1.368 [0.159] | -0.744 ms (-54.3%) * | -0.003 ms (-0.2%) (noise) |
| Mount (with comparator, warm heap) | 10,000 | onApplied (ms) | 1.054 [0.027] | 0.001 [0.000] | 0.004 [0.000] | -1.053 ms (-100.0%) * | -1.050 ms (-99.6%) * |
| Mount (with comparator, warm heap) | 10,000 | JS total (ms) | 5.878 [0.184] | 3.229 [0.034] | 4.304 [0.445] | -2.650 ms (-45.1%) * | -1.575 ms (-26.8%) * |
| Mount (with comparator, warm heap) | 10,000 | native applySnapshot call (ms) | 4.049 [0.111] | 4.133 [0.157] | 4.041 [0.053] | +0.084 ms (+2.1%) (noise) | -0.008 ms (-0.2%) (noise) |
| Mount (with comparator, warm heap) | 10,000 | Total replaceData→onApplied (ms) | 30.83 [0.872] | 28.56 [1.210] | 28.68 [1.730] | -2.265 ms (-7.3%) | -2.147 ms (-7.0%) |
| Mount (with comparator, warm heap) | 100,000 | replaceData (ms) | 57.33 [3.961] | 45.29 [2.862] | 54.43 [1.637] | -12.04 ms (-21.0%) * | -2.903 ms (-5.1%) (noise) |
| Mount (with comparator, warm heap) | 100,000 | applyPrep (ms) | 10.58 [1.626] | 10.19 [0.314] | 11.24 [0.185] | -0.394 ms (-3.7%) (noise) | +0.660 ms (+6.2%) (noise) |
| Mount (with comparator, warm heap) | 100,000 | onApplied (ms) | 10.83 [0.093] | 0.001 [0.000] | 0.008 [0.000] | -10.83 ms (-100.0%) * | -10.82 ms (-99.9%) * |
| Mount (with comparator, warm heap) | 100,000 | JS total (ms) | 80.84 [0.615] | 55.48 [2.984] | 65.68 [0.573] | -25.36 ms (-31.4%) * | -15.16 ms (-18.8%) * |
| Mount (with comparator, warm heap) | 100,000 | native applySnapshot call (ms) | 43.63 [2.678] | 44.07 [1.362] | 43.36 [0.766] | +0.434 ms (+1.0%) (noise) | -0.272 ms (-0.6%) (noise) |
| Mount (with comparator, warm heap) | 100,000 | Total replaceData→onApplied (ms) | 304.0 [16.34] | 283.1 [10.80] | 290.3 [4.768] | -20.92 ms (-6.9%) * | -13.77 ms (-4.5%) (noise) |
| Update (no comp, not animated) | 100 | replaceData (ms) | 0.079 [0.005] | 0.044 [0.003] | 0.051 [0.003] | -0.035 ms (-44.7%) (noise) | -0.028 ms (-35.1%) (noise) |
| Update (no comp, not animated) | 100 | applyPrep (ms) | 0.014 [0.000] | 0.009 [0.001] | 0.013 [0.001] | -0.004 ms (-31.6%) (noise) | -0.000 ms (-3.7%) (noise) |
| Update (no comp, not animated) | 100 | onApplied (ms) | 0.026 [0.054] | 0.005 [0.000] | 0.005 [0.002] | -0.021 ms (-81.4%) (noise) | -0.021 ms (-79.5%) (noise) |
| Update (no comp, not animated) | 100 | JS total (ms) | 0.125 [0.051] | 0.058 [0.003] | 0.071 [0.004] | -0.067 ms (-53.8%) * | -0.054 ms (-43.4%) * |
| Update (no comp, not animated) | 100 | native applySnapshot call (ms) | 0.070 [0.001] | 0.067 [0.002] | 0.067 [0.005] | -0.003 ms (-4.9%) (noise) | -0.003 ms (-4.4%) (noise) |
| Update (no comp, not animated) | 100 | Total replaceData→onApplied (ms) | 2.870 [0.305] | 2.825 [0.130] | 2.745 [0.234] | -0.045 ms (-1.6%) (noise) | -0.125 ms (-4.4%) (noise) |
| Update (no comp, not animated) | 1,000 | replaceData (ms) | 0.506 [0.005] | 0.258 [0.019] | 0.299 [0.001] | -0.249 ms (-49.1%) * | -0.207 ms (-40.8%) * |
| Update (no comp, not animated) | 1,000 | applyPrep (ms) | 0.119 [0.004] | 0.066 [0.005] | 0.087 [0.002] | -0.052 ms (-44.1%) * | -0.032 ms (-26.8%) (noise) |
| Update (no comp, not animated) | 1,000 | onApplied (ms) | 0.172 [0.026] | 0.005 [0.001] | 0.005 [0.000] | -0.167 ms (-97.1%) * | -0.166 ms (-97.0%) * |
| Update (no comp, not animated) | 1,000 | JS total (ms) | 0.798 [0.042] | 0.340 [0.023] | 0.392 [0.003] | -0.458 ms (-57.4%) * | -0.406 ms (-50.9%) * |
| Update (no comp, not animated) | 1,000 | native applySnapshot call (ms) | 0.433 [0.008] | 0.435 [0.013] | 0.438 [0.002] | +0.002 ms (+0.4%) (noise) | +0.005 ms (+1.1%) (noise) |
| Update (no comp, not animated) | 1,000 | Total replaceData→onApplied (ms) | 6.289 [0.197] | 5.878 [0.172] | 6.015 [0.112] | -0.411 ms (-6.5%) | -0.274 ms (-4.4%) * |
| Update (no comp, not animated) | 10,000 | replaceData (ms) | 4.852 [0.272] | 2.706 [0.184] | 3.046 [0.056] | -2.146 ms (-44.2%) * | -1.806 ms (-37.2%) * |
| Update (no comp, not animated) | 10,000 | applyPrep (ms) | 1.028 [0.053] | 1.040 [0.034] | 1.119 [0.021] | +0.012 ms (+1.2%) (noise) | +0.090 ms (+8.8%) * |
| Update (no comp, not animated) | 10,000 | onApplied (ms) | 1.399 [0.018] | 0.010 [0.009] | 0.008 [0.002] | -1.389 ms (-99.3%) * | -1.391 ms (-99.4%) * |
| Update (no comp, not animated) | 10,000 | JS total (ms) | 7.293 [0.361] | 3.723 [0.202] | 4.187 [0.061] | -3.570 ms (-49.0%) * | -3.106 ms (-42.6%) * |
| Update (no comp, not animated) | 10,000 | native applySnapshot call (ms) | 4.066 [0.209] | 4.079 [0.053] | 4.060 [0.068] | +0.013 ms (+0.3%) (noise) | -0.006 ms (-0.1%) (noise) |
| Update (no comp, not animated) | 10,000 | Total replaceData→onApplied (ms) | 41.11 [1.505] | 37.04 [1.113] | 37.15 [0.304] | -4.068 ms (-9.9%) | -3.957 ms (-9.6%) * |
| Update (no comp, not animated) | 100,000 | replaceData (ms) | 59.21 [1.280] | 27.57 [0.165] | 33.67 [2.370] | -31.65 ms (-53.4%) * | -25.54 ms (-43.1%) * |
| Update (no comp, not animated) | 100,000 | applyPrep (ms) | 15.92 [0.099] | 7.447 [0.179] | 11.40 [0.265] | -8.476 ms (-53.2%) * | -4.527 ms (-28.4%) * |
| Update (no comp, not animated) | 100,000 | onApplied (ms) | 14.95 [0.906] | 0.012 [0.001] | 0.015 [0.002] | -14.94 ms (-99.9%) * | -14.93 ms (-99.9%) * |
| Update (no comp, not animated) | 100,000 | JS total (ms) | 89.84 [1.579] | 34.96 [0.319] | 45.54 [1.269] | -54.89 ms (-61.1%) * | -44.30 ms (-49.3%) * |
| Update (no comp, not animated) | 100,000 | native applySnapshot call (ms) | 43.89 [0.059] | 42.70 [0.604] | 43.75 [0.428] | -1.191 ms (-2.7%) | -0.137 ms (-0.3%) (noise) |
| Update (no comp, not animated) | 100,000 | Total replaceData→onApplied (ms) | 483.1 [3.707] | 435.0 [8.626] | 446.1 [13.29] | -48.13 ms (-10.0%) | -37.04 ms (-7.7%) * |
| Update (no comp, animated) | 100 | replaceData (ms) | 0.072 [0.007] | 0.036 [0.002] | 0.040 [0.002] | -0.036 ms (-49.7%) (noise) | -0.031 ms (-43.7%) (noise) |
| Update (no comp, animated) | 100 | applyPrep (ms) | 0.014 [0.001] | 0.009 [0.000] | 0.012 [0.000] | -0.005 ms (-37.2%) (noise) | -0.002 ms (-13.9%) (noise) |
| Update (no comp, animated) | 100 | onApplied (ms) | 0.027 [0.002] | 0.004 [0.000] | 0.004 [0.001] | -0.023 ms (-86.1%) (noise) | -0.023 ms (-84.6%) (noise) |
| Update (no comp, animated) | 100 | JS total (ms) | 0.113 [0.012] | 0.048 [0.002] | 0.056 [0.002] | -0.065 ms (-57.3%) * | -0.057 ms (-50.4%) * |
| Update (no comp, animated) | 100 | native applySnapshot call (ms) | 0.072 [0.009] | 0.067 [0.003] | 0.064 [0.003] | -0.006 ms (-7.8%) (noise) | -0.008 ms (-10.7%) (noise) |
| Update (no comp, animated) | 100 | Total replaceData→onApplied (ms) | 3.006 [0.348] | 2.697 [0.085] | 2.732 [0.133] | -0.310 ms (-10.3%) (noise) | -0.275 ms (-9.1%) (noise) |
| Update (no comp, animated) | 1,000 | replaceData (ms) | 0.416 [0.017] | 0.232 [0.003] | 0.922 [0.136] | -0.185 ms (-44.4%) * | +0.506 ms (+121.4%) * |
| Update (no comp, animated) | 1,000 | applyPrep (ms) | 0.102 [0.001] | 0.066 [0.001] | 0.081 [0.006] | -0.036 ms (-35.2%) (noise) | -0.022 ms (-21.1%) (noise) |
| Update (no comp, animated) | 1,000 | onApplied (ms) | 0.159 [0.016] | 0.004 [0.000] | 0.005 [0.007] | -0.154 ms (-97.4%) * | -0.153 ms (-96.5%) * |
| Update (no comp, animated) | 1,000 | JS total (ms) | 0.677 [0.034] | 0.301 [0.003] | 1.023 [0.156] | -0.376 ms (-55.6%) * | +0.346 ms (+51.0%) * |
| Update (no comp, animated) | 1,000 | native applySnapshot call (ms) | 0.436 [0.011] | 0.427 [0.001] | 0.434 [0.025] | -0.009 ms (-1.9%) (noise) | -0.002 ms (-0.6%) (noise) |
| Update (no comp, animated) | 1,000 | Total replaceData→onApplied (ms) | 6.454 [0.440] | 5.783 [0.303] | 7.485 [1.293] | -0.672 ms (-10.4%) | +1.031 ms (+16.0%) (noise) |
| Update (no comp, animated) | 10,000 | replaceData (ms) | 4.434 [0.050] | 2.571 [0.117] | 3.247 [0.052] | -1.864 ms (-42.0%) * | -1.188 ms (-26.8%) * |
| Update (no comp, animated) | 10,000 | applyPrep (ms) | 1.472 [0.095] | 0.583 [0.012] | 0.821 [0.005] | -0.889 ms (-60.4%) * | -0.651 ms (-44.2%) * |
| Update (no comp, animated) | 10,000 | onApplied (ms) | 1.130 [0.012] | 0.011 [0.005] | 0.007 [0.002] | -1.120 ms (-99.0%) * | -1.123 ms (-99.3%) * |
| Update (no comp, animated) | 10,000 | JS total (ms) | 7.072 [0.083] | 3.152 [0.098] | 4.056 [0.049] | -3.920 ms (-55.4%) * | -3.016 ms (-42.6%) * |
| Update (no comp, animated) | 10,000 | native applySnapshot call (ms) | 4.025 [0.046] | 4.005 [0.048] | 4.017 [0.038] | -0.019 ms (-0.5%) (noise) | -0.008 ms (-0.2%) (noise) |
| Update (no comp, animated) | 10,000 | Total replaceData→onApplied (ms) | 41.18 [0.530] | 37.12 [2.291] | 38.31 [1.009] | -4.055 ms (-9.8%) | -2.870 ms (-7.0%) * |
| Update (no comp, animated) | 100,000 | replaceData (ms) | 77.76 [2.694] | 43.10 [6.832] | 49.09 [12.06] | -34.66 ms (-44.6%) * | -28.67 ms (-36.9%) * |
| Update (no comp, animated) | 100,000 | applyPrep (ms) | 12.58 [0.110] | 9.224 [0.345] | 10.57 [1.941] | -3.358 ms (-26.7%) * | -2.009 ms (-16.0%) |
| Update (no comp, animated) | 100,000 | onApplied (ms) | 11.66 [0.797] | 0.011 [0.001] | 0.012 [0.002] | -11.65 ms (-99.9%) * | -11.65 ms (-99.9%) * |
| Update (no comp, animated) | 100,000 | JS total (ms) | 102.0 [1.868] | 52.07 [6.190] | 59.68 [13.83] | -49.93 ms (-48.9%) * | -42.33 ms (-41.5%) * |
| Update (no comp, animated) | 100,000 | native applySnapshot call (ms) | 42.09 [1.251] | 44.36 [3.218] | 43.23 [4.643] | +2.272 ms (+5.4%) (noise) | +1.140 ms (+2.7%) (noise) |
| Update (no comp, animated) | 100,000 | Total replaceData→onApplied (ms) | 484.7 [35.07] | 437.2 [8.333] | 450.6 [50.52] | -47.49 ms (-9.8%) * | -34.08 ms (-7.0%) (noise) |
| Update (with comp, not animated) | 100 | replaceData (ms) | 0.076 [0.012] | 0.062 [0.000] | 0.072 [0.002] | -0.014 ms (-18.5%) (noise) | -0.004 ms (-5.8%) (noise) |
| Update (with comp, not animated) | 100 | applyPrep (ms) | 0.014 [0.000] | 0.009 [0.001] | 0.011 [0.000] | -0.004 ms (-33.1%) (noise) | -0.002 ms (-16.9%) (noise) |
| Update (with comp, not animated) | 100 | onApplied (ms) | 0.023 [0.008] | 0.006 [0.000] | 0.005 [0.000] | -0.017 ms (-75.4%) (noise) | -0.018 ms (-78.9%) (noise) |
| Update (with comp, not animated) | 100 | JS total (ms) | 0.113 [0.022] | 0.076 [0.001] | 0.088 [0.002] | -0.036 ms (-32.0%) (noise) | -0.025 ms (-22.0%) (noise) |
| Update (with comp, not animated) | 100 | native applySnapshot call (ms) | 0.067 [0.008] | 0.068 [0.002] | 0.070 [0.010] | +0.001 ms (+1.6%) (noise) | +0.003 ms (+3.7%) (noise) |
| Update (with comp, not animated) | 100 | Total replaceData→onApplied (ms) | 1.605 [0.173] | 1.677 [0.083] | 1.666 [0.336] | +0.073 ms (+4.5%) (noise) | +0.061 ms (+3.8%) (noise) |
| Update (with comp, not animated) | 1,000 | replaceData (ms) | 0.444 [0.015] | 0.368 [0.015] | 0.468 [0.024] | -0.076 ms (-17.1%) * | +0.024 ms (+5.4%) (noise) |
| Update (with comp, not animated) | 1,000 | applyPrep (ms) | 0.108 [0.005] | 0.062 [0.003] | 0.084 [0.009] | -0.046 ms (-42.8%) (noise) | -0.024 ms (-22.3%) (noise) |
| Update (with comp, not animated) | 1,000 | onApplied (ms) | 0.143 [0.036] | 0.006 [0.002] | 0.006 [0.001] | -0.136 ms (-95.7%) * | -0.137 ms (-95.9%) * |
| Update (with comp, not animated) | 1,000 | JS total (ms) | 0.690 [0.055] | 0.438 [0.019] | 0.563 [0.027] | -0.252 ms (-36.5%) * | -0.127 ms (-18.5%) * |
| Update (with comp, not animated) | 1,000 | native applySnapshot call (ms) | 0.450 [0.024] | 0.443 [0.020] | 0.436 [0.010] | -0.008 ms (-1.7%) (noise) | -0.014 ms (-3.1%) (noise) |
| Update (with comp, not animated) | 1,000 | Total replaceData→onApplied (ms) | 4.324 [0.826] | 4.342 [0.539] | 4.245 [0.234] | +0.017 ms (+0.4%) (noise) | -0.079 ms (-1.8%) (noise) |
| Update (with comp, not animated) | 10,000 | replaceData (ms) | 5.280 [0.361] | 4.193 [0.158] | 4.710 [0.148] | -1.087 ms (-20.6%) * | -0.570 ms (-10.8%) * |
| Update (with comp, not animated) | 10,000 | applyPrep (ms) | 1.042 [0.011] | 0.598 [0.016] | 0.845 [0.019] | -0.443 ms (-42.5%) * | -0.197 ms (-18.9%) * |
| Update (with comp, not animated) | 10,000 | onApplied (ms) | 1.124 [0.026] | 0.008 [0.004] | 0.012 [0.001] | -1.115 ms (-99.3%) * | -1.112 ms (-98.9%) * |
| Update (with comp, not animated) | 10,000 | JS total (ms) | 7.467 [0.324] | 4.815 [0.183] | 5.550 [0.152] | -2.652 ms (-35.5%) * | -1.917 ms (-25.7%) * |
| Update (with comp, not animated) | 10,000 | native applySnapshot call (ms) | 4.054 [0.172] | 4.035 [0.118] | 4.042 [0.035] | -0.019 ms (-0.5%) (noise) | -0.012 ms (-0.3%) (noise) |
| Update (with comp, not animated) | 10,000 | Total replaceData→onApplied (ms) | 32.11 [1.285] | 29.96 [0.536] | 30.35 [1.555] | -2.152 ms (-6.7%) * | -1.764 ms (-5.5%) (noise) |
| Update (with comp, not animated) | 100,000 | replaceData (ms) | 78.79 [2.535] | 72.28 [1.972] | 75.35 [3.693] | -6.511 ms (-8.3%) | -3.443 ms (-4.4%) (noise) |
| Update (with comp, not animated) | 100,000 | applyPrep (ms) | 20.22 [0.315] | 7.190 [0.205] | 13.08 [2.015] | -13.03 ms (-64.4%) * | -7.134 ms (-35.3%) * |
| Update (with comp, not animated) | 100,000 | onApplied (ms) | 12.04 [0.182] | 0.010 [0.000] | 0.013 [0.001] | -12.03 ms (-99.9%) * | -12.03 ms (-99.9%) * |
| Update (with comp, not animated) | 100,000 | JS total (ms) | 110.9 [2.843] | 79.48 [2.207] | 86.88 [7.230] | -31.39 ms (-28.3%) * | -23.99 ms (-21.6%) * |
| Update (with comp, not animated) | 100,000 | native applySnapshot call (ms) | 41.85 [0.910] | 41.60 [1.047] | 42.35 [2.528] | -0.252 ms (-0.6%) (noise) | +0.501 ms (+1.2%) (noise) |
| Update (with comp, not animated) | 100,000 | Total replaceData→onApplied (ms) | 394.7 [6.357] | 363.2 [10.11] | 374.6 [17.54] | -31.55 ms (-8.0%) * | -20.07 ms (-5.1%) |
| Update (with comp, animated) | 100 | replaceData (ms) | 0.105 [0.023] | 0.089 [0.033] | 0.095 [0.064] | -0.016 ms (-15.3%) (noise) | -0.010 ms (-9.9%) (noise) |
| Update (with comp, animated) | 100 | applyPrep (ms) | 0.015 [0.006] | 0.013 [0.005] | 0.016 [0.014] | -0.002 ms (-12.2%) (noise) | +0.001 ms (+6.8%) (noise) |
| Update (with comp, animated) | 100 | onApplied (ms) | 0.035 [0.022] | 0.009 [0.002] | 0.010 [0.003] | -0.026 ms (-74.1%) (noise) | -0.025 ms (-71.3%) (noise) |
| Update (with comp, animated) | 100 | JS total (ms) | 0.165 [0.022] | 0.110 [0.039] | 0.119 [0.079] | -0.054 ms (-33.0%) | -0.046 ms (-27.7%) (noise) |
| Update (with comp, animated) | 100 | native applySnapshot call (ms) | 0.084 [0.022] | 0.100 [0.036] | 0.096 [0.062] | +0.016 ms (+18.9%) (noise) | +0.011 ms (+13.7%) (noise) |
| Update (with comp, animated) | 100 | Total replaceData→onApplied (ms) | 2.610 [0.784] | 3.093 [0.875] | 2.957 [1.647] | +0.483 ms (+18.5%) (noise) | +0.347 ms (+13.3%) (noise) |
| Update (with comp, animated) | 1,000 | replaceData (ms) | 1.385 [2.249] | 0.399 [1.055] | 1.362 [1.723] | -0.986 ms (-71.2%) (noise) | -0.023 ms (-1.6%) (noise) |
| Update (with comp, animated) | 1,000 | applyPrep (ms) | 0.199 [0.232] | 0.067 [0.169] | 0.327 [0.216] | -0.132 ms (-66.5%) (noise) | +0.129 ms (+64.9%) (noise) |
| Update (with comp, animated) | 1,000 | onApplied (ms) | 0.242 [0.157] | 0.005 [0.020] | 0.016 [0.016] | -0.237 ms (-97.9%) * | -0.226 ms (-93.3%) * |
| Update (with comp, animated) | 1,000 | JS total (ms) | 1.809 [2.621] | 0.470 [1.251] | 1.705 [1.956] | -1.339 ms (-74.0%) (noise) | -0.104 ms (-5.8%) (noise) |
| Update (with comp, animated) | 1,000 | native applySnapshot call (ms) | 0.821 [0.646] | 0.440 [1.087] | 1.342 [1.199] | -0.381 ms (-46.4%) (noise) | +0.522 ms (+63.6%) (noise) |
| Update (with comp, animated) | 1,000 | Total replaceData→onApplied (ms) | 9.069 [7.752] | 4.886 [9.678] | 13.13 [8.919] | -4.183 ms (-46.1%) (noise) | +4.065 ms (+44.8%) (noise) |
| Update (with comp, animated) | 10,000 | replaceData (ms) | 18.31 [13.75] | 8.669 [1.333] | 12.11 [10.49] | -9.642 ms (-52.7%) (noise) | -6.199 ms (-33.9%) (noise) |
| Update (with comp, animated) | 10,000 | applyPrep (ms) | 1.168 [1.015] | 0.995 [0.805] | 2.720 [2.431] | -0.173 ms (-14.8%) (noise) | +1.552 ms (+132.9%) (noise) |
| Update (with comp, animated) | 10,000 | onApplied (ms) | 1.617 [0.252] | 0.007 [0.006] | 0.011 [0.003] | -1.610 ms (-99.6%) * | -1.606 ms (-99.3%) * |
| Update (with comp, animated) | 10,000 | JS total (ms) | 21.04 [15.50] | 9.329 [1.801] | 14.84 [13.04] | -11.71 ms (-55.7%) (noise) | -6.203 ms (-29.5%) (noise) |
| Update (with comp, animated) | 10,000 | native applySnapshot call (ms) | 4.382 [1.586] | 7.093 [2.154] | 6.891 [4.328] | +2.711 ms (+61.9%) (noise) | +2.509 ms (+57.2%) (noise) |
| Update (with comp, animated) | 10,000 | Total replaceData→onApplied (ms) | 50.24 [27.48] | 45.68 [1.909] | 50.59 [27.85] | -4.563 ms (-9.1%) (noise) | +0.349 ms (+0.7%) (noise) |
| Update (with comp, animated) | 100,000 | replaceData (ms) | 79.75 [4.333] | 69.03 [1.301] | 68.35 [6.850] | -10.72 ms (-13.4%) | -11.41 ms (-14.3%) |
| Update (with comp, animated) | 100,000 | applyPrep (ms) | 12.49 [0.379] | 7.497 [0.045] | 11.06 [0.226] | -4.995 ms (-40.0%) * | -1.427 ms (-11.4%) * |
| Update (with comp, animated) | 100,000 | onApplied (ms) | 17.09 [0.276] | 0.010 [0.002] | 0.013 [0.001] | -17.08 ms (-99.9%) * | -17.08 ms (-99.9%) * |
| Update (with comp, animated) | 100,000 | JS total (ms) | 109.5 [7.286] | 76.57 [1.294] | 79.61 [7.071] | -32.94 ms (-30.1%) * | -29.90 ms (-27.3%) |
| Update (with comp, animated) | 100,000 | native applySnapshot call (ms) | 43.46 [1.374] | 42.10 [0.433] | 42.85 [1.023] | -1.354 ms (-3.1%) (noise) | -0.607 ms (-1.4%) (noise) |
| Update (with comp, animated) | 100,000 | Total replaceData→onApplied (ms) | 409.4 [2.848] | 373.9 [18.09] | 386.0 [6.240] | -35.54 ms (-8.7%) | -23.38 ms (-5.7%) |
| Idle memory after mount | 100 | Hermes allocated (MB) | 1.31 [0.00] | 1.27 [0.00] | 1.29 [0.00] | -0.04 MB (-3.1%) (noise) | -0.02 MB (-1.6%) (noise) |
| Idle memory after mount | 100 | Hermes heap size (MB) | 8.00 [0.00] | 8.00 [0.00] | 8.00 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 100 | Hermes cumulative alloc (MB) | 1.31 [0.00] | 1.27 [0.00] | 1.29 [0.00] | -0.04 MB (-3.1%) (noise) | -0.02 MB (-1.6%) (noise) |
| Idle memory after mount | 100 | Hermes peak live post-GC (MB) | 0.00 [0.00] | 0.00 [0.00] | 0.00 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 100 | Process footprint (MB) | 25.78 [0.06] | 25.66 [0.16] | 25.72 [0.17] | -0.13 MB (-0.5%) (noise) | -0.06 MB (-0.2%) (noise) |
| Idle memory after mount | 1,000 | Hermes allocated (MB) | 2.21 [0.00] | 1.82 [0.00] | 2.01 [0.00] | -0.38 MB (-17.4%) * | -0.20 MB (-9.0%) * |
| Idle memory after mount | 1,000 | Hermes heap size (MB) | 8.00 [0.00] | 8.00 [0.00] | 8.00 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 1,000 | Hermes cumulative alloc (MB) | 2.21 [0.00] | 1.82 [0.00] | 2.01 [0.00] | -0.38 MB (-17.4%) * | -0.20 MB (-9.0%) * |
| Idle memory after mount | 1,000 | Hermes peak live post-GC (MB) | 0.00 [0.00] | 0.00 [0.00] | 0.00 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 1,000 | Process footprint (MB) | 26.77 [0.03] | 26.36 [0.03] | 26.64 [0.05] | -0.41 MB (-1.5%) * | -0.13 MB (-0.5%) * |
| Idle memory after mount | 10,000 | Hermes allocated (MB) | 5.46 [0.00] | 5.45 [0.00] | 5.89 [0.00] | -0.00 MB (-0.1%) (noise) | +0.44 MB (+8.0%) * |
| Idle memory after mount | 10,000 | Hermes heap size (MB) | 12.00 [0.00] | 12.00 [0.00] | 12.00 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 10,000 | Hermes cumulative alloc (MB) | 11.81 [0.00] | 7.70 [0.00] | 9.73 [0.00] | -4.11 MB (-34.8%) * | -2.08 MB (-17.6%) * |
| Idle memory after mount | 10,000 | Hermes peak live post-GC (MB) | 2.51 [0.00] | 2.58 [0.00] | 2.53 [0.00] | +0.06 MB (+2.5%) (noise) | +0.02 MB (+0.7%) (noise) |
| Idle memory after mount | 10,000 | Process footprint (MB) | 38.88 [0.17] | 37.78 [0.20] | 39.00 [0.23] | -1.09 MB (-2.8%) * | +0.13 MB (+0.3%) (noise) |
| Idle memory after mount | 100,000 | Hermes allocated (MB) | 47.37 [0.00] | 42.13 [0.00] | 46.04 [0.00] | -5.24 MB (-11.1%) * | -1.33 MB (-2.8%) * |
| Idle memory after mount | 100,000 | Hermes heap size (MB) | 52.00 [0.00] | 52.00 [0.00] | 52.00 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 100,000 | Hermes cumulative alloc (MB) | 104.41 [0.00] | 64.84 [0.00] | 84.10 [0.00] | -39.57 MB (-37.9%) * | -20.31 MB (-19.5%) * |
| Idle memory after mount | 100,000 | Hermes peak live post-GC (MB) | 37.18 [0.00] | 30.07 [0.00] | 36.01 [0.00] | -7.11 MB (-19.1%) * | -1.17 MB (-3.2%) * |
| Idle memory after mount | 100,000 | Process footprint (MB) | 151.52 [0.81] | 148.58 [0.27] | 148.56 [1.81] | -2.94 MB (-1.9%) * | -2.95 MB (-1.9%) |

## Android results (Pixel 9 Emulator, Android 16, arm64-v8a, Release)

| Scenario | N | Metric | base (`0317f91`) | full (`75144b0`) | small (`2c0c2cf`) | full vs base | small vs base |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| Mount (no comparator) | 100 | replaceData (ms) | 0.113 [0.009] | 0.040 [0.013] | 0.054 [0.006] | -0.073 ms (-64.6%) | -0.058 ms (-51.8%) |
| Mount (no comparator) | 100 | applyPrep (ms) | 0.023 [0.003] | 0.023 [0.013] | 0.024 [0.037] | +0.000 ms (+1.3%) (noise) | +0.001 ms (+5.7%) (noise) |
| Mount (no comparator) | 100 | onApplied (ms) | 0.027 [0.005] | 0.001 [0.000] | 0.006 [0.000] | -0.026 ms (-97.0%) (noise) | -0.021 ms (-78.1%) (noise) |
| Mount (no comparator) | 100 | JS total (ms) | 0.173 [0.049] | 0.077 [0.008] | 0.116 [0.188] | -0.096 ms (-55.5%) | -0.057 ms (-33.1%) (noise) |
| Mount (no comparator) | 100 | native applySnapshot call (ms) | 0.146 [0.183] | 0.291 [0.367] | 0.136 [0.012] | +0.145 ms (+99.2%) (noise) | -0.010 ms (-7.0%) (noise) |
| Mount (no comparator) | 100 | Total replaceData→onApplied (ms) | 26.27 [1.716] | 27.71 [7.807] | 23.92 [8.190] | +1.444 ms (+5.5%) (noise) | -2.350 ms (-8.9%) (noise) |
| Mount (no comparator) | 1,000 | replaceData (ms) | 0.406 [0.035] | 0.282 [0.052] | 0.340 [0.048] | -0.124 ms (-30.5%) * | -0.066 ms (-16.4%) |
| Mount (no comparator) | 1,000 | applyPrep (ms) | 0.183 [0.110] | 0.090 [0.011] | 0.174 [0.068] | -0.093 ms (-51.0%) (noise) | -0.009 ms (-4.8%) (noise) |
| Mount (no comparator) | 1,000 | onApplied (ms) | 0.216 [0.043] | 0.001 [0.000] | 0.007 [0.029] | -0.215 ms (-99.7%) * | -0.209 ms (-96.9%) * |
| Mount (no comparator) | 1,000 | JS total (ms) | 0.819 [0.279] | 0.384 [0.095] | 0.587 [0.316] | -0.435 ms (-53.1%) * | -0.232 ms (-28.3%) (noise) |
| Mount (no comparator) | 1,000 | native applySnapshot call (ms) | 0.747 [0.940] | 0.570 [0.049] | 0.768 [0.257] | -0.177 ms (-23.7%) (noise) | +0.020 ms (+2.7%) (noise) |
| Mount (no comparator) | 1,000 | Total replaceData→onApplied (ms) | 28.13 [3.769] | 29.00 [2.240] | 32.27 [18.27] | +0.876 ms (+3.1%) (noise) | +4.145 ms (+14.7%) (noise) |
| Mount (no comparator) | 10,000 | replaceData (ms) | 6.591 [1.767] | 5.874 [2.993] | 11.86 [5.706] | -0.718 ms (-10.9%) (noise) | +5.267 ms (+79.9%) (noise) |
| Mount (no comparator) | 10,000 | applyPrep (ms) | 0.946 [5.933] | 1.320 [0.521] | 2.043 [1.273] | +0.374 ms (+39.6%) (noise) | +1.097 ms (+116.0%) (noise) |
| Mount (no comparator) | 10,000 | onApplied (ms) | 1.715 [0.214] | 0.001 [0.000] | 0.007 [0.001] | -1.714 ms (-100.0%) * | -1.708 ms (-99.6%) * |
| Mount (no comparator) | 10,000 | JS total (ms) | 10.71 [11.24] | 9.337 [6.424] | 13.92 [5.932] | -1.376 ms (-12.8%) (noise) | +3.202 ms (+29.9%) (noise) |
| Mount (no comparator) | 10,000 | native applySnapshot call (ms) | 14.74 [4.806] | 6.213 [1.397] | 11.60 [9.750] | -8.528 ms (-57.9%) | -3.139 ms (-21.3%) (noise) |
| Mount (no comparator) | 10,000 | Total replaceData→onApplied (ms) | 50.73 [24.93] | 42.51 [10.01] | 49.96 [11.32] | -8.223 ms (-16.2%) (noise) | -0.774 ms (-1.5%) (noise) |
| Mount (no comparator) | 100,000 | replaceData (ms) | 179.5 [40.76] | 89.79 [17.14] | 123.1 [30.33] | -89.66 ms (-50.0%) | -56.30 ms (-31.4%) |
| Mount (no comparator) | 100,000 | applyPrep (ms) | 47.84 [30.88] | 20.36 [16.12] | 49.94 [7.815] | -27.48 ms (-57.4%) (noise) | +2.103 ms (+4.4%) (noise) |
| Mount (no comparator) | 100,000 | onApplied (ms) | 16.28 [2.613] | 0.001 [0.000] | 0.005 [0.004] | -16.28 ms (-100.0%) * | -16.28 ms (-100.0%) * |
| Mount (no comparator) | 100,000 | JS total (ms) | 229.6 [56.52] | 120.8 [16.96] | 153.2 [39.54] | -108.8 ms (-47.4%) | -76.37 ms (-33.3%) |
| Mount (no comparator) | 100,000 | native applySnapshot call (ms) | 70.00 [9.255] | 103.6 [8.284] | 71.48 [2.404] | +33.61 ms (+48.0%) | +1.480 ms (+2.1%) (noise) |
| Mount (no comparator) | 100,000 | Total replaceData→onApplied (ms) | 308.2 [63.32] | 327.9 [70.18] | 275.9 [53.86] | +19.77 ms (+6.4%) (noise) | -32.32 ms (-10.5%) (noise) |
| Mount (with comparator, warm heap) | 100 | replaceData (ms) | 0.086 [0.009] | 0.063 [0.006] | 0.082 [0.007] | -0.023 ms (-26.7%) (noise) | -0.004 ms (-4.8%) (noise) |
| Mount (with comparator, warm heap) | 100 | applyPrep (ms) | 0.022 [0.005] | 0.017 [0.002] | 0.028 [0.002] | -0.005 ms (-24.5%) (noise) | +0.006 ms (+29.1%) (noise) |
| Mount (with comparator, warm heap) | 100 | onApplied (ms) | 0.031 [0.044] | 0.001 [0.000] | 0.008 [0.001] | -0.030 ms (-96.8%) (noise) | -0.023 ms (-74.1%) (noise) |
| Mount (with comparator, warm heap) | 100 | JS total (ms) | 0.144 [0.063] | 0.082 [0.007] | 0.118 [0.003] | -0.062 ms (-42.9%) (noise) | -0.025 ms (-17.6%) (noise) |
| Mount (with comparator, warm heap) | 100 | native applySnapshot call (ms) | 0.093 [0.013] | 0.104 [0.004] | 0.114 [0.016] | +0.011 ms (+11.3%) (noise) | +0.021 ms (+22.3%) (noise) |
| Mount (with comparator, warm heap) | 100 | Total replaceData→onApplied (ms) | 22.65 [3.746] | 24.83 [3.358] | 23.77 [3.023] | +2.186 ms (+9.7%) (noise) | +1.120 ms (+4.9%) (noise) |
| Mount (with comparator, warm heap) | 1,000 | replaceData (ms) | 0.489 [0.006] | 0.315 [0.091] | 0.417 [0.201] | -0.174 ms (-35.5%) * | -0.073 ms (-14.8%) (noise) |
| Mount (with comparator, warm heap) | 1,000 | applyPrep (ms) | 0.158 [0.003] | 0.075 [0.007] | 0.146 [0.033] | -0.083 ms (-52.3%) * | -0.012 ms (-7.7%) (noise) |
| Mount (with comparator, warm heap) | 1,000 | onApplied (ms) | 0.226 [0.016] | 0.001 [0.000] | 0.006 [0.001] | -0.225 ms (-99.6%) * | -0.220 ms (-97.4%) * |
| Mount (with comparator, warm heap) | 1,000 | JS total (ms) | 0.878 [0.020] | 0.391 [0.099] | 0.578 [0.224] | -0.487 ms (-55.4%) * | -0.301 ms (-34.2%) |
| Mount (with comparator, warm heap) | 1,000 | native applySnapshot call (ms) | 0.847 [0.049] | 0.731 [0.225] | 0.879 [0.157] | -0.116 ms (-13.7%) (noise) | +0.032 ms (+3.7%) (noise) |
| Mount (with comparator, warm heap) | 1,000 | Total replaceData→onApplied (ms) | 21.17 [2.888] | 22.69 [0.490] | 19.80 [6.359] | +1.527 ms (+7.2%) (noise) | -1.372 ms (-6.5%) (noise) |
| Mount (with comparator, warm heap) | 10,000 | replaceData (ms) | 4.812 [0.669] | 3.300 [0.132] | 4.405 [0.299] | -1.512 ms (-31.4%) | -0.407 ms (-8.5%) (noise) |
| Mount (with comparator, warm heap) | 10,000 | applyPrep (ms) | 1.151 [0.260] | 0.644 [0.135] | 1.208 [0.193] | -0.507 ms (-44.0%) | +0.057 ms (+5.0%) (noise) |
| Mount (with comparator, warm heap) | 10,000 | onApplied (ms) | 1.375 [0.211] | 0.001 [0.000] | 0.006 [0.001] | -1.375 ms (-99.9%) * | -1.369 ms (-99.6%) * |
| Mount (with comparator, warm heap) | 10,000 | JS total (ms) | 7.567 [0.462] | 3.945 [0.267] | 5.618 [0.507] | -3.622 ms (-47.9%) | -1.949 ms (-25.8%) * |
| Mount (with comparator, warm heap) | 10,000 | native applySnapshot call (ms) | 4.703 [0.746] | 4.905 [0.342] | 5.125 [0.379] | +0.202 ms (+4.3%) (noise) | +0.421 ms (+9.0%) (noise) |
| Mount (with comparator, warm heap) | 10,000 | Total replaceData→onApplied (ms) | 21.23 [3.944] | 21.41 [1.162] | 21.76 [0.777] | +0.178 ms (+0.8%) (noise) | +0.529 ms (+2.5%) (noise) |
| Mount (with comparator, warm heap) | 100,000 | replaceData (ms) | 48.37 [11.82] | 32.52 [9.020] | 46.22 [8.341] | -15.85 ms (-32.8%) | -2.147 ms (-4.4%) (noise) |
| Mount (with comparator, warm heap) | 100,000 | applyPrep (ms) | 12.46 [0.619] | 7.585 [1.047] | 12.01 [1.404] | -4.877 ms (-39.1%) * | -0.453 ms (-3.6%) (noise) |
| Mount (with comparator, warm heap) | 100,000 | onApplied (ms) | 14.46 [2.912] | 0.001 [0.000] | 0.005 [0.001] | -14.46 ms (-100.0%) * | -14.45 ms (-100.0%) * |
| Mount (with comparator, warm heap) | 100,000 | JS total (ms) | 72.34 [13.67] | 40.10 [10.07] | 58.09 [9.728] | -32.24 ms (-44.6%) * | -14.25 ms (-19.7%) * |
| Mount (with comparator, warm heap) | 100,000 | native applySnapshot call (ms) | 36.85 [1.040] | 38.71 [1.845] | 35.77 [0.627] | +1.855 ms (+5.0%) (noise) | -1.084 ms (-2.9%) (noise) |
| Mount (with comparator, warm heap) | 100,000 | Total replaceData→onApplied (ms) | 138.3 [9.402] | 114.4 [10.74] | 111.6 [2.123] | -23.92 ms (-17.3%) | -26.71 ms (-19.3%) |
| Update (no comp, not animated) | 100 | replaceData (ms) | 0.136 [0.015] | 0.085 [0.033] | 0.110 [0.062] | -0.050 ms (-37.1%) | -0.026 ms (-19.0%) (noise) |
| Update (no comp, not animated) | 100 | applyPrep (ms) | 0.024 [0.007] | 0.016 [0.010] | 0.025 [0.017] | -0.008 ms (-32.8%) (noise) | +0.002 ms (+7.1%) (noise) |
| Update (no comp, not animated) | 100 | onApplied (ms) | 0.045 [0.018] | 0.006 [0.002] | 0.008 [0.003] | -0.039 ms (-87.1%) (noise) | -0.037 ms (-82.7%) (noise) |
| Update (no comp, not animated) | 100 | JS total (ms) | 0.212 [0.040] | 0.107 [0.045] | 0.142 [0.088] | -0.105 ms (-49.6%) | -0.070 ms (-33.0%) (noise) |
| Update (no comp, not animated) | 100 | native applySnapshot call (ms) | 0.126 [0.031] | 0.158 [0.075] | 0.158 [0.105] | +0.032 ms (+25.2%) (noise) | +0.032 ms (+25.6%) (noise) |
| Update (no comp, not animated) | 100 | Total replaceData→onApplied (ms) | 3.389 [0.881] | 3.706 [1.563] | 3.726 [1.826] | +0.317 ms (+9.3%) (noise) | +0.337 ms (+9.9%) (noise) |
| Update (no comp, not animated) | 1,000 | replaceData (ms) | 1.143 [0.269] | 0.496 [0.077] | 0.513 [0.255] | -0.647 ms (-56.6%) * | -0.630 ms (-55.1%) |
| Update (no comp, not animated) | 1,000 | applyPrep (ms) | 0.324 [0.074] | 0.157 [0.137] | 0.156 [0.404] | -0.167 ms (-51.6%) | -0.168 ms (-51.9%) (noise) |
| Update (no comp, not animated) | 1,000 | onApplied (ms) | 0.360 [0.095] | 0.006 [0.002] | 0.006 [0.003] | -0.354 ms (-98.3%) * | -0.355 ms (-98.4%) * |
| Update (no comp, not animated) | 1,000 | JS total (ms) | 1.831 [0.276] | 0.689 [0.116] | 0.672 [0.663] | -1.142 ms (-62.4%) * | -1.159 ms (-63.3%) |
| Update (no comp, not animated) | 1,000 | native applySnapshot call (ms) | 0.898 [0.132] | 0.990 [0.440] | 0.687 [0.476] | +0.092 ms (+10.3%) (noise) | -0.211 ms (-23.5%) (noise) |
| Update (no comp, not animated) | 1,000 | Total replaceData→onApplied (ms) | 6.571 [1.269] | 5.073 [2.213] | 4.527 [2.091] | -1.498 ms (-22.8%) (noise) | -2.044 ms (-31.1%) (noise) |
| Update (no comp, not animated) | 10,000 | replaceData (ms) | 6.505 [3.865] | 5.008 [1.833] | 4.973 [1.272] | -1.497 ms (-23.0%) (noise) | -1.532 ms (-23.6%) (noise) |
| Update (no comp, not animated) | 10,000 | applyPrep (ms) | 1.794 [1.027] | 1.899 [0.525] | 2.077 [0.577] | +0.105 ms (+5.8%) (noise) | +0.283 ms (+15.7%) (noise) |
| Update (no comp, not animated) | 10,000 | onApplied (ms) | 1.608 [0.528] | 0.004 [0.000] | 0.004 [0.000] | -1.604 ms (-99.7%) * | -1.603 ms (-99.7%) * |
| Update (no comp, not animated) | 10,000 | JS total (ms) | 9.456 [4.986] | 6.910 [2.424] | 7.054 [1.849] | -2.545 ms (-26.9%) (noise) | -2.402 ms (-25.4%) (noise) |
| Update (no comp, not animated) | 10,000 | native applySnapshot call (ms) | 5.088 [1.790] | 6.681 [1.009] | 6.226 [1.134] | +1.593 ms (+31.3%) (noise) | +1.138 ms (+22.4%) (noise) |
| Update (no comp, not animated) | 10,000 | Total replaceData→onApplied (ms) | 21.92 [7.889] | 23.95 [5.093] | 21.58 [4.349] | +2.028 ms (+9.3%) (noise) | -0.338 ms (-1.5%) (noise) |
| Update (no comp, not animated) | 100,000 | replaceData (ms) | 84.73 [16.33] | 37.24 [3.900] | 48.25 [2.639] | -47.48 ms (-56.0%) * | -36.48 ms (-43.1%) * |
| Update (no comp, not animated) | 100,000 | applyPrep (ms) | 20.31 [11.33] | 7.986 [1.780] | 15.06 [1.264] | -12.32 ms (-60.7%) * | -5.244 ms (-25.8%) (noise) |
| Update (no comp, not animated) | 100,000 | onApplied (ms) | 18.49 [4.511] | 0.004 [0.000] | 0.006 [0.002] | -18.49 ms (-100.0%) * | -18.49 ms (-100.0%) * |
| Update (no comp, not animated) | 100,000 | JS total (ms) | 123.6 [38.55] | 46.07 [4.465] | 64.47 [6.004] | -77.55 ms (-62.7%) * | -59.14 ms (-47.8%) * |
| Update (no comp, not animated) | 100,000 | native applySnapshot call (ms) | 36.98 [9.851] | 41.21 [3.352] | 36.58 [1.035] | +4.223 ms (+11.4%) (noise) | -0.407 ms (-1.1%) (noise) |
| Update (no comp, not animated) | 100,000 | Total replaceData→onApplied (ms) | 192.6 [50.88] | 112.7 [8.303] | 129.3 [6.636] | -79.85 ms (-41.5%) * | -63.28 ms (-32.9%) * |
| Update (no comp, animated) | 100 | replaceData (ms) | 0.190 [0.029] | 0.102 [0.030] | 0.090 [0.030] | -0.088 ms (-46.1%) | -0.100 ms (-52.4%) |
| Update (no comp, animated) | 100 | applyPrep (ms) | 0.038 [0.017] | 0.017 [0.006] | 0.029 [0.013] | -0.021 ms (-55.3%) (noise) | -0.008 ms (-21.5%) (noise) |
| Update (no comp, animated) | 100 | onApplied (ms) | 0.050 [0.006] | 0.011 [0.000] | 0.012 [0.003] | -0.038 ms (-77.2%) (noise) | -0.038 ms (-75.4%) (noise) |
| Update (no comp, animated) | 100 | JS total (ms) | 0.278 [0.042] | 0.135 [0.032] | 0.150 [0.031] | -0.143 ms (-51.5%) * | -0.128 ms (-46.1%) |
| Update (no comp, animated) | 100 | native applySnapshot call (ms) | 0.203 [0.038] | 0.219 [0.046] | 0.213 [0.102] | +0.016 ms (+7.8%) (noise) | +0.009 ms (+4.5%) (noise) |
| Update (no comp, animated) | 100 | Total replaceData→onApplied (ms) | 15.70 [1.942] | 14.94 [1.752] | 14.74 [0.847] | -0.757 ms (-4.8%) (noise) | -0.957 ms (-6.1%) (noise) |
| Update (no comp, animated) | 1,000 | replaceData (ms) | 0.991 [0.503] | 0.505 [0.091] | 1.970 [0.711] | -0.486 ms (-49.0%) (noise) | +0.979 ms (+98.8%) (noise) |
| Update (no comp, animated) | 1,000 | applyPrep (ms) | 0.286 [0.038] | 0.113 [0.025] | 0.160 [0.063] | -0.173 ms (-60.4%) * | -0.127 ms (-44.3%) |
| Update (no comp, animated) | 1,000 | onApplied (ms) | 0.195 [0.010] | 0.007 [0.008] | 0.008 [0.000] | -0.188 ms (-96.5%) * | -0.187 ms (-95.7%) * |
| Update (no comp, animated) | 1,000 | JS total (ms) | 1.470 [0.485] | 0.644 [0.004] | 2.138 [0.774] | -0.826 ms (-56.2%) * | +0.668 ms (+45.4%) (noise) |
| Update (no comp, animated) | 1,000 | native applySnapshot call (ms) | 1.116 [0.170] | 0.885 [0.195] | 0.843 [0.238] | -0.231 ms (-20.7%) | -0.273 ms (-24.5%) |
| Update (no comp, animated) | 1,000 | Total replaceData→onApplied (ms) | 19.71 [2.978] | 18.26 [2.808] | 17.09 [5.771] | -1.451 ms (-7.4%) (noise) | -2.624 ms (-13.3%) (noise) |
| Update (no comp, animated) | 10,000 | replaceData (ms) | 7.143 [2.875] | 3.068 [1.182] | 5.208 [1.324] | -4.074 ms (-57.0%) * | -1.934 ms (-27.1%) (noise) |
| Update (no comp, animated) | 10,000 | applyPrep (ms) | 2.663 [0.693] | 0.585 [0.097] | 1.338 [0.420] | -2.078 ms (-78.0%) * | -1.326 ms (-49.8%) * |
| Update (no comp, animated) | 10,000 | onApplied (ms) | 1.318 [0.132] | 0.006 [0.001] | 0.007 [0.001] | -1.313 ms (-99.6%) * | -1.311 ms (-99.5%) * |
| Update (no comp, animated) | 10,000 | JS total (ms) | 11.12 [3.700] | 3.659 [1.501] | 6.553 [1.745] | -7.465 ms (-67.1%) * | -4.571 ms (-41.1%) |
| Update (no comp, animated) | 10,000 | native applySnapshot call (ms) | 5.652 [1.504] | 5.227 [1.297] | 6.201 [2.058] | -0.425 ms (-7.5%) (noise) | +0.549 ms (+9.7%) (noise) |
| Update (no comp, animated) | 10,000 | Total replaceData→onApplied (ms) | 37.08 [6.959] | 31.15 [5.306] | 33.51 [8.691] | -5.932 ms (-16.0%) (noise) | -3.571 ms (-9.6%) (noise) |
| Update (no comp, animated) | 100,000 | replaceData (ms) | 59.88 [6.462] | 38.61 [10.19] | 39.75 [4.654] | -21.27 ms (-35.5%) | -20.13 ms (-33.6%) * |
| Update (no comp, animated) | 100,000 | applyPrep (ms) | 17.87 [1.354] | 9.883 [1.597] | 12.96 [0.222] | -7.985 ms (-44.7%) * | -4.904 ms (-27.4%) |
| Update (no comp, animated) | 100,000 | onApplied (ms) | 13.67 [0.502] | 0.006 [0.001] | 0.009 [0.002] | -13.66 ms (-100.0%) * | -13.66 ms (-99.9%) * |
| Update (no comp, animated) | 100,000 | JS total (ms) | 94.32 [6.814] | 50.61 [6.900] | 52.57 [5.615] | -43.71 ms (-46.3%) * | -41.75 ms (-44.3%) * |
| Update (no comp, animated) | 100,000 | native applySnapshot call (ms) | 38.25 [1.115] | 39.16 [4.988] | 37.06 [0.455] | +0.907 ms (+2.4%) (noise) | -1.196 ms (-3.1%) |
| Update (no comp, animated) | 100,000 | Total replaceData→onApplied (ms) | 176.3 [11.25] | 135.8 [21.66] | 135.8 [3.203] | -40.52 ms (-23.0%) * | -40.47 ms (-23.0%) * |
| Update (with comp, not animated) | 100 | replaceData (ms) | 0.135 [0.066] | 0.133 [0.008] | 0.164 [0.061] | -0.002 ms (-1.7%) (noise) | +0.029 ms (+21.3%) (noise) |
| Update (with comp, not animated) | 100 | applyPrep (ms) | 0.024 [0.009] | 0.017 [0.004] | 1.150 [0.487] | -0.007 ms (-28.7%) (noise) | +1.126 ms (+4690.0%) * |
| Update (with comp, not animated) | 100 | onApplied (ms) | 0.055 [0.023] | 0.008 [0.002] | 0.009 [0.001] | -0.046 ms (-84.6%) (noise) | -0.046 ms (-84.3%) (noise) |
| Update (with comp, not animated) | 100 | JS total (ms) | 0.217 [0.161] | 0.158 [0.012] | 1.337 [0.563] | -0.059 ms (-27.2%) (noise) | +1.121 ms (+516.9%) * |
| Update (with comp, not animated) | 100 | native applySnapshot call (ms) | 0.185 [0.059] | 0.178 [0.016] | 0.186 [0.039] | -0.007 ms (-3.7%) (noise) | +0.001 ms (+0.5%) (noise) |
| Update (with comp, not animated) | 100 | Total replaceData→onApplied (ms) | 2.210 [0.061] | 1.895 [0.494] | 2.978 [0.276] | -0.314 ms (-14.2%) (noise) | +0.768 ms (+34.7%) |
| Update (with comp, not animated) | 1,000 | replaceData (ms) | 1.084 [0.308] | 0.729 [0.050] | 0.830 [0.236] | -0.356 ms (-32.8%) * | -0.254 ms (-23.4%) (noise) |
| Update (with comp, not animated) | 1,000 | applyPrep (ms) | 0.299 [0.058] | 0.099 [0.015] | 0.179 [0.049] | -0.201 ms (-67.0%) * | -0.121 ms (-40.3%) * |
| Update (with comp, not animated) | 1,000 | onApplied (ms) | 0.391 [0.071] | 0.006 [0.001] | 0.012 [0.003] | -0.385 ms (-98.4%) * | -0.380 ms (-97.0%) * |
| Update (with comp, not animated) | 1,000 | JS total (ms) | 1.799 [0.278] | 0.820 [0.056] | 1.018 [0.300] | -0.979 ms (-54.4%) * | -0.780 ms (-43.4%) * |
| Update (with comp, not animated) | 1,000 | native applySnapshot call (ms) | 0.996 [0.245] | 0.887 [0.078] | 0.945 [0.277] | -0.109 ms (-10.9%) (noise) | -0.051 ms (-5.1%) (noise) |
| Update (with comp, not animated) | 1,000 | Total replaceData→onApplied (ms) | 5.530 [0.560] | 3.829 [0.223] | 4.299 [1.226] | -1.701 ms (-30.8%) | -1.231 ms (-22.3%) |
| Update (with comp, not animated) | 10,000 | replaceData (ms) | 8.111 [0.733] | 5.674 [0.219] | 8.133 [1.791] | -2.437 ms (-30.0%) * | +0.022 ms (+0.3%) (noise) |
| Update (with comp, not animated) | 10,000 | applyPrep (ms) | 1.694 [0.112] | 1.896 [0.305] | 2.408 [0.276] | +0.202 ms (+11.9%) (noise) | +0.714 ms (+42.1%) * |
| Update (with comp, not animated) | 10,000 | onApplied (ms) | 2.032 [0.104] | 0.004 [0.000] | 0.006 [0.001] | -2.027 ms (-99.8%) * | -2.026 ms (-99.7%) * |
| Update (with comp, not animated) | 10,000 | JS total (ms) | 12.00 [0.922] | 7.390 [0.043] | 10.56 [2.106] | -4.608 ms (-38.4%) * | -1.434 ms (-12.0%) (noise) |
| Update (with comp, not animated) | 10,000 | native applySnapshot call (ms) | 5.710 [0.294] | 5.775 [0.796] | 6.294 [0.599] | +0.065 ms (+1.1%) (noise) | +0.584 ms (+10.2%) (noise) |
| Update (with comp, not animated) | 10,000 | Total replaceData→onApplied (ms) | 21.17 [1.416] | 16.68 [0.886] | 20.71 [3.182] | -4.491 ms (-21.2%) | -0.456 ms (-2.2%) (noise) |
| Update (with comp, not animated) | 100,000 | replaceData (ms) | 70.81 [8.541] | 56.46 [19.60] | 63.11 [15.55] | -14.35 ms (-20.3%) (noise) | -7.693 ms (-10.9%) (noise) |
| Update (with comp, not animated) | 100,000 | applyPrep (ms) | 16.07 [0.400] | 6.648 [0.688] | 22.19 [15.72] | -9.418 ms (-58.6%) * | +6.121 ms (+38.1%) (noise) |
| Update (with comp, not animated) | 100,000 | onApplied (ms) | 16.50 [2.324] | 0.006 [0.001] | 0.012 [0.003] | -16.49 ms (-100.0%) * | -16.49 ms (-99.9%) * |
| Update (with comp, not animated) | 100,000 | JS total (ms) | 107.7 [22.12] | 62.84 [20.59] | 86.37 [11.82] | -44.85 ms (-41.6%) * | -21.31 ms (-19.8%) (noise) |
| Update (with comp, not animated) | 100,000 | native applySnapshot call (ms) | 37.03 [0.700] | 42.01 [4.583] | 36.78 [5.476] | +4.978 ms (+13.4%) | -0.249 ms (-0.7%) (noise) |
| Update (with comp, not animated) | 100,000 | Total replaceData→onApplied (ms) | 170.7 [22.03] | 130.3 [25.47] | 150.0 [25.87] | -40.42 ms (-23.7%) | -20.73 ms (-12.1%) (noise) |
| Update (with comp, animated) | 100 | replaceData (ms) | 0.103 [0.052] | 0.116 [0.071] | 0.153 [0.019] | +0.013 ms (+13.1%) (noise) | +0.051 ms (+49.3%) (noise) |
| Update (with comp, animated) | 100 | applyPrep (ms) | 0.022 [0.008] | 0.013 [0.007] | 0.026 [0.003] | -0.009 ms (-40.1%) (noise) | +0.004 ms (+18.5%) (noise) |
| Update (with comp, animated) | 100 | onApplied (ms) | 0.035 [0.016] | 0.007 [0.003] | 0.011 [0.001] | -0.029 ms (-81.4%) (noise) | -0.024 ms (-68.1%) (noise) |
| Update (with comp, animated) | 100 | JS total (ms) | 0.169 [0.074] | 0.137 [0.086] | 0.191 [0.026] | -0.031 ms (-18.6%) (noise) | +0.022 ms (+13.3%) (noise) |
| Update (with comp, animated) | 100 | native applySnapshot call (ms) | 0.154 [0.046] | 0.181 [0.040] | 0.209 [0.029] | +0.027 ms (+17.8%) (noise) | +0.055 ms (+35.5%) |
| Update (with comp, animated) | 100 | Total replaceData→onApplied (ms) | 3.242 [1.190] | 2.907 [1.011] | 3.818 [0.718] | -0.334 ms (-10.3%) (noise) | +0.576 ms (+17.8%) (noise) |
| Update (with comp, animated) | 1,000 | replaceData (ms) | 1.058 [0.096] | 0.712 [0.082] | 0.743 [0.336] | -0.346 ms (-32.7%) | -0.316 ms (-29.8%) (noise) |
| Update (with comp, animated) | 1,000 | applyPrep (ms) | 0.269 [0.040] | 0.100 [0.013] | 0.846 [0.185] | -0.168 ms (-62.6%) | +0.577 ms (+214.8%) * |
| Update (with comp, animated) | 1,000 | onApplied (ms) | 0.305 [0.062] | 0.006 [0.001] | 0.008 [0.002] | -0.299 ms (-97.9%) * | -0.297 ms (-97.4%) * |
| Update (with comp, animated) | 1,000 | JS total (ms) | 1.713 [0.158] | 0.825 [0.090] | 1.582 [0.635] | -0.888 ms (-51.8%) | -0.131 ms (-7.6%) (noise) |
| Update (with comp, animated) | 1,000 | native applySnapshot call (ms) | 1.087 [0.313] | 0.939 [0.206] | 0.820 [0.384] | -0.148 ms (-13.6%) (noise) | -0.267 ms (-24.6%) (noise) |
| Update (with comp, animated) | 1,000 | Total replaceData→onApplied (ms) | 5.773 [1.424] | 5.129 [0.444] | 5.280 [1.746] | -0.643 ms (-11.1%) (noise) | -0.493 ms (-8.5%) (noise) |
| Update (with comp, animated) | 10,000 | replaceData (ms) | 9.212 [2.875] | 5.712 [0.357] | 8.399 [2.855] | -3.500 ms (-38.0%) | -0.813 ms (-8.8%) (noise) |
| Update (with comp, animated) | 10,000 | applyPrep (ms) | 2.685 [0.769] | 2.007 [0.330] | 1.185 [0.345] | -0.678 ms (-25.2%) (noise) | -1.500 ms (-55.9%) * |
| Update (with comp, animated) | 10,000 | onApplied (ms) | 1.526 [0.346] | 0.006 [0.001] | 0.009 [0.001] | -1.520 ms (-99.6%) * | -1.517 ms (-99.4%) * |
| Update (with comp, animated) | 10,000 | JS total (ms) | 13.55 [4.059] | 7.498 [0.460] | 9.593 [3.198] | -6.050 ms (-44.7%) | -3.955 ms (-29.2%) (noise) |
| Update (with comp, animated) | 10,000 | native applySnapshot call (ms) | 5.038 [1.376] | 5.635 [0.994] | 5.238 [1.063] | +0.597 ms (+11.8%) (noise) | +0.200 ms (+4.0%) (noise) |
| Update (with comp, animated) | 10,000 | Total replaceData→onApplied (ms) | 24.06 [7.439] | 18.66 [1.433] | 20.14 [5.201] | -5.394 ms (-22.4%) (noise) | -3.914 ms (-16.3%) (noise) |
| Update (with comp, animated) | 100,000 | replaceData (ms) | 88.25 [23.50] | 57.15 [12.24] | 68.55 [10.27] | -31.10 ms (-35.2%) | -19.70 ms (-22.3%) (noise) |
| Update (with comp, animated) | 100,000 | applyPrep (ms) | 25.08 [2.272] | 7.237 [0.994] | 15.07 [0.601] | -17.84 ms (-71.1%) * | -10.01 ms (-39.9%) |
| Update (with comp, animated) | 100,000 | onApplied (ms) | 19.88 [4.338] | 0.006 [0.001] | 0.009 [0.001] | -19.88 ms (-100.0%) * | -19.87 ms (-100.0%) * |
| Update (with comp, animated) | 100,000 | JS total (ms) | 121.9 [44.99] | 64.39 [13.25] | 83.09 [10.82] | -57.46 ms (-47.2%) * | -38.76 ms (-31.8%) (noise) |
| Update (with comp, animated) | 100,000 | native applySnapshot call (ms) | 49.50 [13.28] | 37.21 [8.752] | 37.45 [1.816] | -12.29 ms (-24.8%) (noise) | -12.05 ms (-24.3%) (noise) |
| Update (with comp, animated) | 100,000 | Total replaceData→onApplied (ms) | 202.8 [64.18] | 113.3 [28.17] | 134.4 [7.573] | -89.51 ms (-44.1%) * | -68.37 ms (-33.7%) |
| Idle memory after mount | 100 | Hermes allocated (MB) | 1.35 [0.00] | 1.30 [0.00] | 1.32 [0.00] | -0.04 MB (-3.0%) (noise) | -0.02 MB (-1.6%) (noise) |
| Idle memory after mount | 100 | Hermes heap size (MB) | 8.00 [0.00] | 8.00 [0.00] | 8.00 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 100 | Hermes cumulative alloc (MB) | 1.35 [0.00] | 1.30 [0.00] | 1.32 [0.00] | -0.04 MB (-3.0%) (noise) | -0.02 MB (-1.6%) (noise) |
| Idle memory after mount | 100 | Hermes peak live post-GC (MB) | 0.00 [0.00] | 0.00 [0.00] | 0.00 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 100 | Process total PSS (MB) | 51.50 [0.11] | 51.59 [0.32] | 51.61 [0.25] | +0.09 MB (+0.2%) (noise) | +0.11 MB (+0.2%) (noise) |
| Idle memory after mount | 100 | Process Java heap (MB) | 3.16 [0.01] | 3.16 [0.01] | 3.16 [0.01] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 100 | Process native heap (MB) | 10.72 [0.03] | 10.70 [0.09] | 10.72 [0.03] | -0.03 MB (-0.3%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 1,000 | Hermes allocated (MB) | 2.24 [0.00] | 1.85 [0.00] | 2.04 [0.00] | -0.38 MB (-17.2%) * | -0.20 MB (-8.9%) * |
| Idle memory after mount | 1,000 | Hermes heap size (MB) | 8.00 [0.00] | 8.00 [0.00] | 8.00 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 1,000 | Hermes cumulative alloc (MB) | 2.24 [0.00] | 1.85 [0.00] | 2.04 [0.00] | -0.38 MB (-17.2%) * | -0.20 MB (-8.9%) * |
| Idle memory after mount | 1,000 | Hermes peak live post-GC (MB) | 0.00 [0.00] | 0.00 [0.00] | 0.00 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 1,000 | Process total PSS (MB) | 52.96 [0.04] | 52.60 [0.05] | 52.55 [0.13] | -0.36 MB (-0.7%) | -0.41 MB (-0.8%) * |
| Idle memory after mount | 1,000 | Process Java heap (MB) | 3.39 [0.02] | 3.40 [0.01] | 3.39 [0.01] | +0.00 MB (+0.1%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 1,000 | Process native heap (MB) | 10.74 [0.04] | 10.72 [0.05] | 10.74 [0.04] | -0.02 MB (-0.1%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 10,000 | Hermes allocated (MB) | 5.49 [0.00] | 5.49 [0.00] | 5.93 [0.00] | -0.01 MB (-0.1%) (noise) | +0.43 MB (+7.9%) * |
| Idle memory after mount | 10,000 | Hermes heap size (MB) | 12.00 [0.00] | 12.00 [0.00] | 12.00 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 10,000 | Hermes cumulative alloc (MB) | 11.84 [0.00] | 7.74 [0.00] | 9.76 [0.00] | -4.11 MB (-34.7%) * | -2.08 MB (-17.6%) * |
| Idle memory after mount | 10,000 | Hermes peak live post-GC (MB) | 2.51 [0.00] | 2.58 [0.00] | 2.53 [0.00] | +0.06 MB (+2.5%) (noise) | +0.02 MB (+0.7%) (noise) |
| Idle memory after mount | 10,000 | Process total PSS (MB) | 61.09 [0.15] | 60.28 [0.01] | 61.07 [0.30] | -0.81 MB (-1.3%) * | -0.02 MB (-0.0%) (noise) |
| Idle memory after mount | 10,000 | Process Java heap (MB) | 4.62 [0.01] | 4.62 [0.00] | 4.62 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 10,000 | Process native heap (MB) | 11.15 [0.07] | 10.96 [0.05] | 11.03 [0.01] | -0.19 MB (-1.7%) * | -0.12 MB (-1.1%) * |
| Idle memory after mount | 100,000 | Hermes allocated (MB) | 47.42 [0.75] | 42.41 [0.25] | 46.08 [0.00] | -5.01 MB (-10.6%) * | -1.34 MB (-2.8%) * |
| Idle memory after mount | 100,000 | Hermes heap size (MB) | 52.00 [4.00] | 52.00 [0.00] | 52.00 [0.00] | 0.00 MB (0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 100,000 | Hermes cumulative alloc (MB) | 104.44 [0.00] | 64.87 [0.00] | 84.13 [0.00] | -39.57 MB (-37.9%) * | -20.31 MB (-19.4%) * |
| Idle memory after mount | 100,000 | Hermes peak live post-GC (MB) | 37.18 [0.00] | 29.31 [1.80] | 28.52 [7.49] | -7.87 MB (-21.2%) * | -8.66 MB (-23.3%) |
| Idle memory after mount | 100,000 | Process total PSS (MB) | 120.97 [1.04] | 117.98 [0.62] | 120.25 [2.33] | -2.99 MB (-2.5%) * | -0.72 MB (-0.6%) (noise) |
| Idle memory after mount | 100,000 | Process Java heap (MB) | 16.98 [0.00] | 16.97 [0.01] | 16.98 [0.00] | -0.00 MB (-0.0%) (noise) | 0.00 MB (0.0%) (noise) |
| Idle memory after mount | 100,000 | Process native heap (MB) | 15.14 [0.21] | 14.13 [0.14] | 14.39 [0.41] | -1.02 MB (-6.7%) * | -0.75 MB (-5.0%) |

## Correctness checks

### iOS animated removal of visible rows

- **base** (`0317f91`): ok=`true`, jsErrors=`[]`, logOutsideSnapshot=`false`, outgoingBinds=`0`, finalCount=`24`, finalFirstKeys=`["0","2","3","4","5","6"]`
- **full** (`75144b0`): ok=`true`, jsErrors=`[]`, logOutsideSnapshot=`false`, outgoingBinds=`0`, finalCount=`24`, finalFirstKeys=`["0","2","3","4","5","6"]`
- **small** (`2c0c2cf`): ok=`true`, jsErrors=`[]`, logOutsideSnapshot=`false`, outgoingBinds=`0`, finalCount=`24`, finalFirstKeys=`["0","2","3","4","5","6"]`

### Android animated removal of visible rows

- **base** (`0317f91`): ok=`true`, jsErrors=`[]`, logOutsideSnapshot=`false`, outgoingBinds=`0`, finalCount=`24`, finalFirstKeys=`["0","2","3","4","5","6"]`
- **full** (`75144b0`): ok=`true`, jsErrors=`[]`, logOutsideSnapshot=`false`, outgoingBinds=`0`, finalCount=`24`, finalFirstKeys=`["0","2","3","4","5","6"]`
- **small** (`2c0c2cf`): ok=`true`, jsErrors=`[]`, logOutsideSnapshot=`false`, outgoingBinds=`0`, finalCount=`24`, finalFirstKeys=`["0","2","3","4","5","6"]`

### Unit tests and typecheck (`packages/nitro-ui-renderer`)

All three variants passed `bun test --isolate` and `bun run typecheck` cleanly:

- **base** (`0317f91`): 6 pass, 0 fail (69 `expect()` calls); `tsc --noEmit && tsc --project tsconfig.test.json` passed.
- **full** (`75144b0`): 9 pass, 0 fail (82 `expect()` calls); `tsc --noEmit && tsc --project tsconfig.test.json` passed.
- **small** (`2c0c2cf`): 8 pass, 0 fail (78 `expect()` calls); `tsc --noEmit && tsc --project tsconfig.test.json` passed.

### Correctness findings

No correctness problems were observed in `full` or `small` across unit tests, typecheck, or live iOS/Android Release builds:

- Every benchmark launch (144/144: 72 iOS + 72 Android, 864 phase rows) completed with `error_count = 0` and `hooks_triggered = 1`.
- All 120 measured mount launches bound all visible cells **before** `onApplied` returned (`total_with_bind_ms === total_ms` for every run; iOS `bindCount = 16`, Android `bindCount = 17`).
- Both iOS and Android animated visible-row removal suites ran 6 steps (mount 60, animated `replaceData` removing rows 1 and 3 without comparator, animated `removeItem(0)`, animated remove + swap + edit, animated removal of 5 visible rows from 500 rows with comparator, animated clear to `[]`, and animated removal of `Row 1` from 25 rows). All three variants finished with 0 JS errors, no `"Native List requested an item outside its snapshot"` entries in system logs (`simctl spawn log` / `logcat`), `finalCount = 24`, `firstKeys = ["0","2","3","4","5","6"]`, and verified identical screenshots in `./screenshots/`.
- **Important caveat on `outgoingBinds = 0`:** In the live runs on iOS 27.2 (`UICollectionViewDiffableDataSource`) and Android 16 (`RecyclerView`), neither native view re-invoked the JS `renderer` callback for a removed identifier during the in-flight animated transition (existing mounted cells handled the fade-out). Thus, the lazy outgoing-cell lookup path itself was verified only by the unit test `in-flight snapshot resolves outgoing and moved cells, then prunes deleted slots on completion` in `test/list-recycling.test.tsx`, not triggered by UIKit on iOS 27.2 in our harness.

## Analysis and interpretation

### Key CPU findings

- **`onApplied` drops from O(N) to O(visible slots) (~99-100% reduction) in both `full` and `small`:** At N = 100,000, `onApplied` drops from `11.4-17.1 ms` (iOS) and `13.7-19.9 ms` (Android) in `base` down to `0.001-0.015 ms` in both `full` and `small` (non-overlapping ranges across every N >= 1,000).
- **Update without `isContentEqualByType` (largest win):** At N = 100,000:
  - **iOS not animated:** JS total drops from `89.84 ms` to `34.96 ms` (`full`, **-61.1%** *) and `45.54 ms` (`small`, **-49.3%** *); end-to-end total drops from `483.1 ms` to `435.0 ms` (`full`, **-10.0%**) and `446.1 ms` (`small`, **-7.7%** *).
  - **iOS animated:** JS total drops from `102.0 ms` to `52.07 ms` (`full`, **-48.9%** *) and `59.68 ms` (`small`, **-41.5%** *); end-to-end total drops from `484.7 ms` to `437.2 ms` (`full`, **-9.8%** *) and `450.6 ms` (`small`, **-7.0%**, noise due to wide `small` IQR of `50.5 ms`).
  - **Android not animated:** JS total drops from `123.6 ms` to `46.07 ms` (`full`, **-62.7%** *) and `64.47 ms` (`small`, **-47.8%** *); end-to-end total drops from `192.6 ms` to `112.7 ms` (`full`, **-41.5%** *) and `129.3 ms` (`small`, **-32.9%** *).
  - **Android animated:** JS total drops from `94.32 ms` to `50.61 ms` (`full`, **-46.3%** *) and `52.57 ms` (`small`, **-44.3%** *); end-to-end total drops from `176.3 ms` to `135.8 ms` (`full`, **-23.0%** *) and `135.8 ms` (`small`, **-23.0%** *).
- **Update with `isContentEqualByType`:** Both `full` and `small` must still build the `previous` Map inside `replaceData`, so `replaceData` savings shrink (only `full`'s `${len}:${type}:${key}` identity + preallocated array + single-lookup `Set.add` remain), while `applyPrep` and `onApplied` gains remain large. At N = 100,000:
  - **iOS not animated:** JS total drops from `110.9 ms` to `79.48 ms` (`full`, **-28.3%** *) and `86.88 ms` (`small`, **-21.6%** *); end-to-end total drops from `394.7 ms` to `363.2 ms` (`full`, **-8.0%** *) and `374.6 ms` (`small`, **-5.1%**).
  - **iOS animated:** JS total drops from `109.5 ms` to `76.57 ms` (`full`, **-30.1%** *) and `79.61 ms` (`small`, **-27.3%**); end-to-end total drops from `409.4 ms` to `373.9 ms` (`full`, **-8.7%**) and `386.0 ms` (`small`, **-5.7%**).
  - **Android not animated:** JS total drops from `107.7 ms` to `62.84 ms` (`full`, **-41.6%** *) and `86.37 ms` (`small`, **-19.8%**, noise); end-to-end total drops from `170.7 ms` to `130.3 ms` (`full`, **-23.7%**) and `150.0 ms` (`small`, **-12.1%**, noise).
  - **Android animated:** JS total drops from `121.9 ms` to `64.39 ms` (`full`, **-47.2%** *) and `83.09 ms` (`small`, **-31.8%**, noise); end-to-end total drops from `202.8 ms` to `113.3 ms` (`full`, **-44.1%** *) and `134.4 ms` (`small`, **-33.7%**).
- **`full` vs `small` gap:** Eliminating the retained `entries` Map in `List.tsx`, switching `listItemId` away from `JSON.stringify([type, key])`, pre-sizing `new Array(count)`, and avoiding the redundant `Set.has()` lookup gives `full` an additional ~`10-24 ms` JS reduction over `small` at N = 100,000 (`applyPrep` drops `-40%` to `-71%` vs `base` in `full`, compared to `-11%` to `-40%` in `small`).
- **Why end-to-end `%` is larger on Android than iOS:** On iOS at N = 100,000, `UICollectionViewDiffableDataSource.apply` + `NativeListSnapshot` takes ~`350-400 ms` of native time regardless of JS variant, so saving `31-55 ms` of JS yields an `8-10%` end-to-end win. On Android, `RecyclerView` + `DiffUtil` on a 1-change/1-append diff takes only ~`55-80 ms` of native time, so saving `40-78 ms` of JS yields a `23-44%` end-to-end win.

### Key memory and GC findings (idle after mount)

- **Cumulative Hermes allocation (`js_totalAllocatedBytes`)** is deterministic to the kilobyte across both platforms:
  - **N = 10,000:** `base` `11.81 MB` (4 YG GCs), `small` `9.73 MB` (**-17.6%**, 3 YG GCs), `full` `7.70 MB` (**-34.8%**, 2 YG GCs).
  - **N = 100,000:** `base` `104.41 MB` (29 YG / 3 OG GCs), `small` `84.10 MB` (**-19.5%**, 23 YG / 2-3 OG GCs), `full` `64.84 MB` (**-37.9%**, 19 YG / 2 OG GCs, **-39.6 MB** less allocation churn on a single mount).
- **Retained Hermes heap (`js_allocatedBytes`) at N = 100,000:** `full` saves **-5.24 MB (-11.1%)** on iOS (`42.13` vs `47.37 MB`) and **-5.01 MB (-10.6%)** on Android (`42.41` vs `47.42 MB`) because it does not keep a 100k-entry `entries` `Map` alive after `apply`. `small` still keeps `entries`, saving **-1.33 MB (-2.8%)** on both platforms (`46.04` / `46.08 MB`). Hermes committed heap (`js_heapSize`) stays at `52.00 MB` across all three variants (4 MB segment granularity).
- **Process memory at N = 100,000:**
  - **iOS `footprint`:** `base` `151.52 MB`, `full` `148.58 MB` (**-2.94 MB, -1.9%** *), `small` `148.56 MB` (**-2.95 MB, -1.9%**).
  - **Android `dumpsys meminfo` total PSS:** `base` `120.97 MB`, `full` `117.98 MB` (**-2.99 MB, -2.5%** *), `small` `120.25 MB` (`-0.72 MB`, within noise). Java heap is unchanged (`16.98 MB`), as expected for a JS-only change; Native heap drops `-1.02 MB (-6.7%)` * for `full` and `-0.75 MB (-5.0%)` for `small`.

### Where differences are within noise

- **N = 100 (both platforms):** All individual sub-phase timing differences (`replaceData`, `applyPrep`, `onApplied`) are under `0.05 ms` (except the deterministic GC-boundary shift noted below) and all end-to-end totals (`2-38 ms`) and memory deltas (`<= 0.13 MB`) are completely within noise.
- **N = 1,000 (both platforms):** End-to-end `Total` is within noise for almost every scenario (except small non-overlapping wins of `-0.27 ms` on iOS `update_nocomp_instant` for `small`, and `-1.2` to `-1.7 ms` on Android `update_comp_instant`), even though `onApplied` and `JS total` already show consistent sub-millisecond gains (`-0.2` to `-1.1 ms`).
- **N = 10,000 (Android & iOS end-to-end):** `onApplied` (`-1.1` to `-2.0 ms`) and most iOS `JS total` rows (`-1.9` to `-3.9 ms`) are clearly faster, while cold `Mount` end-to-end totals and Android `update_*` end-to-end totals are mostly within noise because host/emulator jitter (`IQR` `5-25 ms`) exceeds the `2-7 ms` JS savings.
- **iOS `Update (with comp, animated)` at N = 1,000 and N = 10,000:** Elevated shared-host CPU contention produced wide IQRs (`7.8-27.9 ms`), so every metric there except `onApplied` is within noise.
- **`Mount (no comparator)` end-to-end `Total` at N = 100,000:** Even though `JS total` is clearly lower (`-25.3 ms` iOS / `-108.8 ms` Android for `full`; `-12.9 ms` iOS / `-76.4 ms` Android for `small`), cold-mount end-to-end `Total` stays within noise on both platforms (`IQR` `20-70 ms`).
- **`native applySnapshot call`:** Within noise in almost every cell, except Android cold `Mount` at N = 100,000 where `full` measured `103.6 [8.3] ms` (`83.7-195.8 ms`) vs `base` `70.0 [9.3] ms` (`62.7-85.4 ms`) and `small` `71.5 [2.4] ms` (`68.1-92.3 ms`). On warm `mount_comp` (`38.7` vs `36.9` ms) and animated updates (`39.2` vs `38.3 ms`, `37.2` vs `49.5 ms`), `full` matched `base`, pointing to cold-start / Hermes Hades concurrent GC overlap (since `full` finished JS ~`109 ms` earlier) rather than a persistent bridge regression. Worth re-checking on physical Android hardware if cold 100k mount matters.

### Deterministic Hermes GC boundary shifts (apparent isolated regressions)

Because every fresh launch executes the same deterministic allocation sequence, shifting cumulative allocation changes *which* call crosses Hermes's 4 MB young-gen segment threshold:

- **N = 10,000 idle `Hermes allocated`:** `small` shows `+0.44 MB` vs `base` (`5.89` vs `5.46 MB` iOS; `5.93` vs `5.49 MB` Android) even though `small` allocated **2.08 MB less total memory** (`9.73` vs `11.81 MB`). `base` triggered a 4th young-gen GC right before idle (`yg = 4`), whereas `small` stopped just short (`yg = 3`).
- **Isolated `applyPrep` / `replaceData` ~`0.4-1.1 ms` spikes at small N:** iOS `mount_comp` N=1,000 `full` `applyPrep` (`0.479` vs `0.100 ms`), iOS `update_nocomp_anim` N=1,000 `small` `replaceData` (`0.922` vs `0.416 ms`), Android `update_comp_instant` N=100 `small` `applyPrep` (`1.150` vs `0.024 ms`, immediately back to `0.026 ms` on `update_comp_anim`), and Android `update_comp_anim` N=1,000 `small` `applyPrep` (`0.846` vs `0.269 ms`). Each reflects a single young-gen GC firing inside that phase consistently across all 5 deterministic launches.
- **iOS `Mount` N=10,000 `applyPrep`:** `base` `0.875 ms` vs `full` `1.080 ms` and `small` `1.364 ms`: `base` paid its YG GC inside `replaceData` (`4.752 ms`), while `full`/`small` paid one inside `applyPrep`; total mount JS and total YG GCs are strictly lower for `full` (`4.475 ms`, 2 YG) and `small` (`5.427 ms`, 3 YG) than `base` (`6.924 ms`, 4 YG).

## Disk space used and cleanup

Intermediate build directories removed after archiving the 6 Release binaries:
- Removed iOS Xcode DerivedData (`apps/example/.nitro/build`, ~`2.0 GB`).
- Removed Android CMake/Gradle intermediates (`.nitro/android/cxx` `1.0 GB`, `.nitro/android/runtime-build` `783 MB`, `android/app/build` `424 MB`, `.nitro/android/apks`, `.gradle`).
- Verified zero `instruments*.ktrace` files in `$TMPDIR`.

Remaining disk usage at the time of the run (before dropping `builds/` from this repo):
- Benchmark folder: **144 MB** (`builds/ios` 62 MB, `builds/android` 80 MB, `raw` 1.5 MB, `screenshots` 396 KB, scripts/harness/reports < 1 MB).
- Local `nitro-ui` checkout: **810 MB** (includes initialized shallow submodules + `node_modules`; `apps/example/.nitro` is `132 KB`; repo restored cleanly to `2c0c2cf`).
- Android NDK `29.0.14206865`: **3.1 GB** (auto-installed by Gradle as required by `apps/example/android/app/build.gradle.kts` and `packages/nitro-ui-runtime/android/build.gradle.kts`).

## Exact command to rerun

Boot one device at a time (an iOS Simulator or an Android Emulator), pass your local `nitro-ui` checkout path via `--repo`, and run:

```bash
# Build all three Release variants (stored under ./builds/{ios,android}/)
bun scripts/build.ts \
  --repo /path/to/nitro-ui \
  --platform both \
  --ios-device <ios-simulator-udid> \
  --android-abi arm64-v8a \
  --variants base=0317f91,full=75144b0,small=2c0c2cf

# 1. iOS correctness + full interleaved benchmark (with simulator booted)
bun scripts/run-bench.ts --platform ios --device <ios-simulator-udid> --variants base=0317f91,full=75144b0,small=2c0c2cf --mode correctness
bun scripts/run-bench.ts --platform ios --device <ios-simulator-udid> --variants base=0317f91,full=75144b0,small=2c0c2cf --mode bench --sizes 100,1000,10000,100000 --warmups 1 --runs 5 --idle-ms 800 --timeout-ms 180000 --csv ./results.csv

# Shut down the iOS simulator, then boot your Android emulator

# 2. Android correctness + full interleaved benchmark (with emulator booted)
bun scripts/run-bench.ts --platform android --device <adb-serial> --variants base=0317f91,full=75144b0,small=2c0c2cf --mode correctness
bun scripts/run-bench.ts --platform android --device <adb-serial> --variants base=0317f91,full=75144b0,small=2c0c2cf --mode bench --sizes 100,1000,10000,100000 --warmups 1 --runs 5 --idle-ms 800 --timeout-ms 180000 --csv ./results.csv --append

# 3. Regenerate summary tables
bun scripts/summarize.ts
```

Note: To build Android Release APKs with loopback coordinator access, `scripts/build.ts` temporarily writes `apps/example/android/app/src/release/AndroidManifest.xml` (`android:usesCleartextTraffic="true"`, mirroring `src/debug/AndroidManifest.xml`) and removes it on exit. Pass `--agent-device-cmd "<cmd>"` if you wrap `agent-device` with custom session flags.

## Verification status

### Verified for real
- Release builds compiled with Static Hermes (`shermes`) + `hermesc` for all 3 variants (`base` `0317f91`, `full` `75144b0`, `small` `2c0c2cf`) on both iOS (`iphonesimulator`) and Android (`arm64-v8a`, R8 minify), with distinct SHA-256 native framework digests.
- 72 fresh iOS Simulator launches (iPhone 17 Pro, iOS 27.2) + 72 fresh Android Emulator launches (Pixel 9, Android 16) covering N = 100, 1,000, 10,000, and 100,000 (1 warmup + 5 measured interleaved launches per variant x platform x N), 0 errors, all 864 phase rows verified `hooks_triggered = 1`.
- Idle Hermes heap stats (`HermesInternal.getInstrumentedStats()`) and process memory (`footprint` on iOS, `dumpsys meminfo` total PSS / Java heap / Native heap on Android) captured after mount at idle on every launch.
- Live animated visible-row removal correctness suite on both iOS and Android across all 3 variants (0 JS errors, no `"outside its snapshot"` log entries, verified visually via 6 screenshots in `./screenshots/`).
- Both simulator and emulator were closed and shut down cleanly after their runs; intermediate build artifacts were cleaned; the local `nitro-ui` checkout was restored cleanly to `2c0c2cf`.

### Verified only by tests
- `bun test --isolate` and `bun run typecheck` in `packages/nitro-ui-renderer` for `base` (6 pass), `full` (9 pass), and `small` (8 pass).
- The deferred **in-flight outgoing-cell lookup** branch (`renderer` invoked by native for an already-removed `itemId` mid-animation) was exercised only by `test/list-recycling.test.tsx`, because live iOS 27.2 UIKit and Android 16 RecyclerView both recorded `outgoingBinds = 0` during our animated removal sequences.

### Not verified
- **Physical iOS and Android device performance** (only simulator and emulator were used; absolute numbers should not be extrapolated to hardware). To verify on physical devices, build Release apps targeting real UDID/serials and run `scripts/run-bench.ts` against them.
- **Live UIKit `outgoingBinds > 0` trigger:** If a repro sequence is known that forces `UICollectionViewDiffableDataSource` on iOS 27.2 to call its cell provider for a deleted `itemId` mid-animation (e.g., scrolling while an animated batch deletion is in flight), add it as a step in `harness/ListBenchScreen.tsx` `runCorrectness` and rerun `--mode correctness`.
- **Android cold N=100,000 `nativeApplyCall` delta (`+33.6 ms` for `full`):** Observed on cold mount on the emulator (not on warm `mount_comp` or animated updates, and not on iOS). To isolate, rerun N = 100,000 on an idle physical Android device or sample `HermesInternal.getInstrumentedStats()` right before and after `nativeApplySnapshot`.

