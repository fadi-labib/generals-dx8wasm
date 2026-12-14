# Sanitizer and runtime-check builds

Test builds that catch memory errors, undefined behaviour, stack overflows and data races. None of
them ships: they are several times slower and larger than the Release build.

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
(audio, networking, loading); it cannot see the wasm-only browser-main-thread vs engine-worker split
that caused OPEN-ITEMS §0p.

## Findings log

See OPEN-ITEMS §SAN.
