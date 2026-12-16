# Sanitizer and runtime-check builds

Test builds that catch memory errors, undefined behaviour, stack overflows and data races. None of
them ships: they are several times slower and larger than the Release build.

## What runs where

| Check | Where | How |
|---|---|---|
| Anonymiser fuzz (`web-runtime/dataset-fuzz-test.mjs`) | every PR (seed 1, ~24k inputs); weekly with fresh seeds (~1.6M) | `scripts/ci.sh`; `.github/workflows/fuzz-weekly.yml` |
| Relay fuzz (`relay/test/relay-fuzz-test.mjs`) | every PR (seed 1, 6k requests); weekly with fresh seeds (400k) | same |
| Secret scan (gitleaks, `.gitleaks.toml`) | every PR, whole history | `.github/workflows/ci.yml`; `scripts/ci.sh` if gitleaks is installed |
| ASan + UBSan + runtime checks, one AI match | local, opt-in: `CI_HEAVY=1 CI_SAN=1 bash scripts/ci.sh` | `scripts/sanitizer-gate.sh` |
| Stack check on the Release objects, one AI match | same | same |
| TSan (native) | by hand before a release | the recipe below |
| cppcheck / clang-tidy | by hand (ran once, 2026-12-14) | not scripted |

The sanitizer and stack-check matches need a real GPU and the game data, which hosted runners do
not have; a failure prints the report lines and the page log path (`build/dataset/san-gate-*`).
A failing weekly fuzz run prints its seed: `SEED=<seed> ITER=<iter> node <test>` reproduces it.

## Wasm: AddressSanitizer + UndefinedBehaviorSanitizer (+ Emscripten runtime checks)

```bash
SANITIZE=1 BUILD_TYPE=Release scripts/build-engine.sh z_generals
```

This builds into `build/wasm-engine-release-asan` (its own tree; the Release and Debug trees are not
touched) with:

| Check | What it catches |
|---|---|
| `-fsanitize=address` (engine option `RTS_BUILD_OPTION_ASAN`) | heap/stack/global buffer overflows, use-after-free, double free. Also turns the engine's own GameMemory allocator off, so ASan sees every allocation |
| `-fsanitize=undefined` (`RTS_BUILD_OPTION_UBSAN`) | shifts out of range, misaligned loads, invalid enum values, null member calls, signed overflow. `vptr` and `function` are excluded (noise) |
| `-sASSERTIONS=1` | Emscripten runtime API misuse, pthread/proxying errors. Not level 2: in Emscripten 6.0.2 it falsely aborts on 64-bit GL query results above 2^32 (`writeI53ToI64`) |
| `-sSTACK_OVERFLOW_CHECK=2` | every function entry checks the stack pointer against the thread's stack limits |
| `--profiling-funcs` | readable function names in the reports |

Two settings differ from Release because ASan needs them:
- heap 3 GB instead of 3.5 GB (`GX_HEAP_MB`): ASan's shadow memory is 1/8 of all memory and counts
  against wasm32's 4 GB cap;
- thread stacks 4 MB instead of 1 MB: ASan pads every stack frame with redzones.

Run an AI-vs-AI match on it (reports appear as page console lines; `runtime error:` is UBSan,
`ERROR: AddressSanitizer` is ASan, `Aborted(stack overflow` is the stack check):

```bash
GX_BUILD_DIR=build/wasm-engine-release-asan CAPGPU=1 N=1 MAX_FRAMES=9000 OUT=build/dataset/asan node web-runtime/dataset/generate-replays.mjs
```

### Stack check alone on the real Release build

The stack check needs no recompile, only a relink, so it can be run on exactly the Release objects:

```bash
cd build/wasm-engine-release && source ../../scripts/emsdk-env.sh
mkdir -p ../wasm-stackcheck/GeneralsMD
ninja -t commands GeneralsMD/GeneralsXZH.js | tail -1 \
  | sed 's# -o GeneralsMD/GeneralsXZH.js# -sSTACK_OVERFLOW_CHECK=2 --profiling-funcs -o ../wasm-stackcheck/GeneralsMD/GeneralsXZH.js#' | bash
cd ../.. && GX_BUILD_DIR=build/wasm-stackcheck CAPGPU=1 N=1 MAX_FRAMES=9000 OUT=build/dataset/stackcheck node web-runtime/dataset/generate-replays.mjs
```

## Native: ThreadSanitizer

TSan has no wasm runtime, so it needs a native Linux build of the engine with
`-DRTS_BUILD_OPTION_TSAN=ON` (it cannot be combined with ASan). It checks the engine's own threads
(audio, rendering, networking); it cannot see the wasm-only browser-main-thread vs engine-worker
split that caused OPEN-ITEMS §0p.

Recipe that worked on Ubuntu without vcpkg (system SDL3/OpenAL/etc., glm 1.0.1 installed into a
local prefix):

```bash
cmake -S engine/GeneralsX -B build/native-tsan -G Ninja -DCMAKE_C_COMPILER=gcc -DCMAKE_CXX_COMPILER=g++ \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo -DCMAKE_PREFIX_PATH=$PWD/build/native-tsan/_prefix \
  -DRTS_BUILD_OPTION_TSAN=ON -DSAGE_USE_DX8=OFF -DSAGE_USE_SDL3=ON -DSAGE_USE_OPENAL=OFF -DSAGE_USE_MINIAUDIO=ON \
  -DSAGE_USE_GLM=ON -DSAGE_UPDATE_CHECK=OFF -DRTS_CRASHDUMP_ENABLE=OFF -DRTS_BUILD_OPTION_FFMPEG=OFF \
  -DSAGE_USE_NGMP=OFF -DRTS_BUILD_GENERALS=OFF -DRTS_BUILD_ZEROHOUR=ON \
  -DRTS_BUILD_CORE_TOOLS=OFF -DRTS_BUILD_ZEROHOUR_TOOLS=OFF -DRTS_BUILD_GENERALS_TOOLS=OFF
ninja -C build/native-tsan -j16 z_generals
TSAN_OPTIONS="halt_on_error=0 second_deadlock_stack=1 log_path=$PWD/build/native-tsan/tsan" \
  setarch -R build/native-tsan/GeneralsMD/GeneralsXZH -headless -replay <file.rep>
```

- gcc, not clang 18: clang trips on glibc's `throw()` on `strlcpy`/`strlcat`, and does not put the
  TSan runtime into the SDL3 shared library (linked with `--no-undefined`).
- `setarch -R` on every run: gcc's TSan aborts with "unexpected memory mapping" under this kernel's
  address randomisation.
- Use Mesa lavapipe (`VK_ICD_FILENAMES` pointing at lvp) for windowed runs: the NVIDIA driver
  starts threads TSan cannot see and crashes it. `SDL_VIDEO_DRIVER=offscreen` keeps it off screen.
- Replays recorded by the wasm build desync natively at frame ~595; add `-ignoreReplaySyncErrors`.

## Findings log

See OPEN-ITEMS §SAN.
