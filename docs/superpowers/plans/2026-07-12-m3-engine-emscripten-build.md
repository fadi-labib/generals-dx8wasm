# M3 — GeneralsX Engine Builds + Links Under Emscripten Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Get the GeneralsX Zero Hour engine to compile and link under Emscripten against the dx8wasm D3D8 backend, producing a `.wasm` binary (it will not run yet).

**Architecture:** All engine edits live inside the `engine/GeneralsX` submodule (our fork), each guarded by `if(EMSCRIPTEN)` (CMake) or `#ifdef __EMSCRIPTEN__` (C/C++) so desktop/mobile builds never break. The build proceeds bottom-up through the engine's dependency layers (CompatLib → base libs → WW3D2 renderer → GameEngine → app → link). The D3D8 seam is the `d3d8lib` INTERFACE target: on wasm it resolves to `dx8wasm_backend` (proven ABI-compatible in M2), and `dx8wrapper.cpp` binds `Direct3DCreate8` as a statically-linked symbol instead of via `dlopen`.

**Tech Stack:** Emscripten 6.0.2 (`emcc`), CMake presets + toolchain, WebGL2/GLES3, dx8wasm (sibling repo at `../dx8wasm`), PROXY_TO_PTHREAD, Emscripten ports (zlib/freetype), FetchContent (glm/gli).

## Global Constraints

- **Commit author:** `Fadi Labib <github@fadilabib.com>` on every commit — copy-paste form: `git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit ...`
- **No AI co-author:** never add a `Co-Authored-By` line or any AI attribution.
- **Clean-room:** the Lolendor WASM port and the Mac/iOS port are GPL third-party references — study behavior, **never copy code**. Re-derive load-bearing pieces (WebMain, CompatLib branch, seam). Reference only mechanical facts (which flag, which port).
- **Guarded edits only:** every engine change behind `if(EMSCRIPTEN)` / `#ifdef __EMSCRIPTEN__`. Desktop/macOS/Linux builds must still configure unchanged.
- **Finish line = link, not run:** M3 ends when the ZH `.wasm` links. Running, WebGL2 context reconciliation, assets, input, audio, MP are explicitly out of scope (next plan).
- **dx8wasm sibling path:** the super-repo CMake reads `DX8WASM_DIR` (default `../dx8wasm`). Do not vendor dx8wasm into this repo.
- **Two-repo commits:** engine changes commit *inside* `engine/GeneralsX`; then the super-repo commits the bumped submodule pointer. Both use the author above.
- **Emscripten env:** every build shell must have emcc on PATH — prefix with `source ~/emsdk/emsdk_env.sh` if `command -v emcc` fails (see `scripts/build.sh`).

---

## File Structure

**In the super-repo (`~/projects/personal/generals-dx8wasm`):**
- `cmake/emscripten-toolchain.cmake` — thin wrapper selecting the emsdk toolchain + engine wasm defaults (create).
- `CMakePresets.json` — add a `wasm-engine` configure preset that points at the engine tree (modify).
- `scripts/build-engine.sh` — configure + build a named engine target under wasm (create).
- `scripts/link-check.mjs` — build the final target and assert the `.wasm` artifact exists (create).
- `cmake/dx8-seam.cmake` — already exists; referenced, not modified.

**In the engine fork (`engine/GeneralsX`, committed to the submodule):**
- `cmake/emscripten.cmake` — new: wasm platform detection, `-sUSE_ZLIB/-sUSE_FREETYPE`, glm/gli FetchContent, PROXY_TO_PTHREAD flags, fontconfig/curl stubs (create).
- `CMakeLists.txt` — include `cmake/emscripten.cmake` under `if(EMSCRIPTEN)`; gate `add_subdirectory` for tools/tests off on wasm (modify).
- `cmake/dx8.cmake` — add `elseif(EMSCRIPTEN)` branch resolving `d3d8lib` → dx8wasm (modify).
- `GeneralsMD/Code/CompatLib/**` — add `#ifdef __EMSCRIPTEN__` branches to the Win32 shims (modify per compile errors).
- `Core/Libraries/Source/WWVegas/WW3D2/dx8wrapper.cpp:573` — add `#ifdef __EMSCRIPTEN__` static-bind branch for `Direct3DCreate8` (modify).
- `GeneralsMD/Code/Main/WebMain.cpp` — new re-derived Emscripten entry point (create).
- `GeneralsMD/Code/CompatLib/Source/fontconfig_stub.cpp`, `curl_stub.cpp` — link-time stubs (create as needed).

Each checkpoint = one task. A task's "test" is a **build command**: red = the target fails to compile/link, green = it succeeds. This is the correct test cycle for a build-enablement phase — there is no runtime to assert against yet.

---

### Task 1 (M3.1a): Emscripten toolchain + `wasm-engine` preset

**Files:**
- Create: `engine/GeneralsX/cmake/emscripten.cmake`
- Create: `cmake/emscripten-toolchain.cmake` (super-repo)
- Modify: `CMakePresets.json` (super-repo) — add `wasm-engine` preset
- Modify: `engine/GeneralsX/CMakeLists.txt` — include the wasm cmake under `if(EMSCRIPTEN)`
- Create: `scripts/build-engine.sh` (super-repo)

**Interfaces:**
- Produces: a CMake preset `wasm-engine` that *configures* the engine for the `Emscripten` system (does not build any target yet). Later tasks build named targets against this configured tree.
- Produces: `scripts/build-engine.sh <target>` — configures (once) then `cmake --build build/wasm-engine --target <target>`.
- Consumes: emsdk at `~/emsdk` providing `emcc 6.0.2` and `$EMSDK/upstream/emscripten/cmake/Modules/Platform/Emscripten.cmake`.

- [ ] **Step 1: Write the failing test** — try to configure the engine for wasm; it must fail because no preset exists yet.

```bash
cd ~/projects/personal/generals-dx8wasm
source ~/emsdk/emsdk_env.sh >/dev/null 2>&1
cmake --preset wasm-engine 2>&1 | tail -3
```
Expected: FAIL — `No such preset in CMakePresets.json: "wasm-engine"`.

- [ ] **Step 2: Create the engine wasm cmake module**

`engine/GeneralsX/cmake/emscripten.cmake`:
```cmake
# GeneralsX @build dx8wasm - Emscripten (WASM) enablement. Guarded: only active
# when CMAKE_SYSTEM_NAME == Emscripten. Desktop/macOS/Linux never see this file.
if(NOT EMSCRIPTEN)
  return()
endif()

message(STATUS "GeneralsX: Emscripten build enabled (dx8wasm backend)")

# Header-only deps the engine expects from vcpkg -> FetchContent on wasm.
include(FetchContent)
FetchContent_Declare(glm
  GIT_REPOSITORY https://github.com/g-truc/glm.git
  GIT_TAG 1.0.1)
FetchContent_Declare(gli
  GIT_REPOSITORY https://github.com/g-truc/gli.git
  GIT_TAG 779b99ac6656e4d30c3b24e96e0136a59649a869)  # gli has no release tags; pinned SHA
FetchContent_MakeAvailable(glm gli)

# zlib + freetype via Emscripten ports (compile + link flags).
add_compile_options(-sUSE_ZLIB=1 -sUSE_FREETYPE=1)
add_link_options(-sUSE_ZLIB=1 -sUSE_FREETYPE=1)

# Engine boots off the main thread (blocking init + sync file I/O).
add_compile_options(-pthread)
add_link_options(-pthread -sPROXY_TO_PTHREAD=1 -sALLOW_MEMORY_GROWTH=1)

# Feature flags the engine's option tree keys off. SDL3 comes from the
# emscripten port at link time; audio deferred; math helpers via GLM/GLI.
set(SAGE_USE_SDL3 ON  CACHE BOOL "" FORCE)
set(SAGE_USE_GLM  ON  CACHE BOOL "" FORCE)
set(SAGE_USE_OPENAL   OFF CACHE BOOL "" FORCE)  # audio wiring is a later plan
set(SAGE_USE_MINIAUDIO OFF CACHE BOOL "" FORCE)
```

- [ ] **Step 3: Wire it into the engine top-level CMake**

In `engine/GeneralsX/CMakeLists.txt`, immediately after the existing `include(cmake/dx8.cmake)` line (currently line 71), add:
```cmake
# GeneralsX @build dx8wasm - Emscripten enablement (guarded, no-op off-wasm)
include(cmake/emscripten.cmake)
```

- [ ] **Step 4: Create the super-repo toolchain wrapper**

`cmake/emscripten-toolchain.cmake`:
```cmake
# SPDX-License-Identifier: GPL-3.0-only
# Wrapper toolchain: defer to emsdk's Emscripten.cmake. Kept as a stable path so
# the preset never hard-codes $EMSDK (which varies per machine / shell session).
if(NOT DEFINED ENV{EMSDK})
  message(FATAL_ERROR "EMSDK not in environment - run: source ~/emsdk/emsdk_env.sh")
endif()
include("$ENV{EMSDK}/upstream/emscripten/cmake/Modules/Platform/Emscripten.cmake")
```

- [ ] **Step 5: Add the `wasm-engine` preset**

Add this configure preset to the super-repo `CMakePresets.json` `configurePresets` array (keep the existing `emscripten` preset that builds the bring-up harness):
```json
{
  "name": "wasm-engine",
  "displayName": "GeneralsX engine (Emscripten/WASM)",
  "generator": "Ninja",
  "binaryDir": "${sourceDir}/build/wasm-engine",
  "toolchainFile": "${sourceDir}/cmake/emscripten-toolchain.cmake",
  "cacheVariables": {
    "CMAKE_BUILD_TYPE": "Debug",
    "DX8WASM_DIR": "${sourceDir}/../dx8wasm",
    "RTS_BUILD_ZEROHOUR": "ON",
    "RTS_BUILD_GENERALS": "OFF"
  }
}
```
Note: the preset's `sourceDir` is the super-repo, but the engine lives in `engine/GeneralsX`. The build script below points CMake at the engine tree via `-S`.

- [ ] **Step 6: Create the build helper**

`scripts/build-engine.sh`:
```bash
#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# Configure (once) + build a single engine target under Emscripten.
# Usage: scripts/build-engine.sh <cmake-target>
set -euo pipefail
command -v emcc >/dev/null 2>&1 || source "$HOME/emsdk/emsdk_env.sh" >/dev/null 2>&1
cd "$(dirname "$0")/.."
BD=build/wasm-engine
if [ ! -f "$BD/CMakeCache.txt" ]; then
  emcmake cmake -G Ninja -S engine/GeneralsX -B "$BD" \
    -DCMAKE_BUILD_TYPE=Debug \
    -DDX8WASM_DIR="$PWD/../dx8wasm" \
    -DRTS_BUILD_ZEROHOUR=ON -DRTS_BUILD_GENERALS=OFF
fi
cmake --build "$BD" --target "${1:?usage: build-engine.sh <target>}"
```
```bash
chmod +x scripts/build-engine.sh
```
Note: `emcmake` supplies the toolchain, so the `wasm-engine` preset is a convenience for IDEs; the script is the source of truth for CI.

- [ ] **Step 7: Run the test — configure must now succeed**

```bash
cd ~/projects/personal/generals-dx8wasm
source ~/emsdk/emsdk_env.sh >/dev/null 2>&1
rm -rf build/wasm-engine
emcmake cmake -G Ninja -S engine/GeneralsX -B build/wasm-engine \
  -DCMAKE_BUILD_TYPE=Debug -DDX8WASM_DIR="$PWD/../dx8wasm" \
  -DRTS_BUILD_ZEROHOUR=ON -DRTS_BUILD_GENERALS=OFF 2>&1 | tail -15
```
Expected: configure reaches the end (`-- Configuring done` / `-- Generating done`) **or** fails on a *missing target dependency* (e.g. a vcpkg `find_package` that later tasks replace). A configure error that is NOT about the emscripten platform itself is acceptable here — record it; Task 3 addresses deps. The pass condition for Task 1 is specifically: CMake selects the `Emscripten` platform and processes `cmake/emscripten.cmake` (grep the log for `GeneralsX: Emscripten build enabled`).

```bash
grep -q "GeneralsX: Emscripten build enabled" <(emcmake cmake -G Ninja -S engine/GeneralsX -B build/wasm-engine -DDX8WASM_DIR="$PWD/../dx8wasm" -DRTS_BUILD_ZEROHOUR=ON 2>&1) && echo "PASS: emscripten module ran"
```
Expected: `PASS: emscripten module ran`

- [ ] **Step 8: Commit (engine submodule, then super-repo)**

```bash
cd ~/projects/personal/generals-dx8wasm/engine/GeneralsX
git checkout -b wasm-build 2>/dev/null || git checkout wasm-build
git add cmake/emscripten.cmake CMakeLists.txt
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): add guarded Emscripten cmake module + toolchain hook"
cd ~/projects/personal/generals-dx8wasm
git add engine/GeneralsX cmake/emscripten-toolchain.cmake CMakePresets.json scripts/build-engine.sh
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): wasm-engine preset + build-engine.sh (M3.1a)"
```

---

### Task 2 (M3.1b): CompatLib compiles under `__EMSCRIPTEN__`

**Files:**
- Modify: `engine/GeneralsX/GeneralsMD/Code/CompatLib/Source/*.cpp` (per compile errors)
- Modify: `engine/GeneralsX/GeneralsMD/Code/CompatLib/Include/*.h` (per compile errors)

**Interfaces:**
- Consumes: the `wasm-engine` configured tree from Task 1.
- Produces: a compiling `CompatLib` static library (the Win32→POSIX shim the whole engine links). Later tasks assume `CompatLib` and `d3dx8` compile.

CompatLib already targets non-Windows (it uses `dlopen`, POSIX). The wasm gaps are: (1) `dlopen`/`dlsym` exist in Emscripten headers but resolve nothing useful at runtime — they still *compile*, so leave them (runtime seam is replaced in Task 4); (2) any `#if defined(__APPLE__) || defined(__linux__)` platform forks that omit `__EMSCRIPTEN__` and fall through to a Windows-only branch.

- [ ] **Step 1: Write the failing test — build CompatLib**

```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh CompatLib 2>&1 | tail -25
```
Expected: FAIL with concrete compile errors (e.g. `'sysinfo' was not declared`, or a platform `#error`, or a Windows-only branch reached because `__EMSCRIPTEN__` isn't handled).

- [ ] **Step 2: Extend each failing platform guard to include `__EMSCRIPTEN__`**

For every error, find the platform `#if` that excluded Emscripten and add the macro. Pattern — before:
```cpp
#if defined(__APPLE__)
  // BSD path
#elif defined(__linux__)
  // Linux path
#else
  #error "Unsupported platform"
#endif
```
after (Emscripten is musl-libc + POSIX, so it follows the Linux path):
```cpp
#if defined(__APPLE__)
  // BSD path
#elif defined(__linux__) || defined(__EMSCRIPTEN__)
  // Linux path (Emscripten is POSIX/musl - same branch)
#else
  #error "Unsupported platform"
#endif
```
Where a Linux syscall genuinely has no Emscripten equivalent (rare in CompatLib), stub it behind its own guard returning a benign value:
```cpp
#ifdef __EMSCRIPTEN__
  return 0;  // ponytail: no web equivalent; unused pre-runtime. Real impl is a later plan.
#else
  ... existing POSIX call ...
#endif
```

- [ ] **Step 3: Rebuild CompatLib after each fix**

```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh CompatLib 2>&1 | tail -25
```
Repeat Step 2 ↔ Step 3 until the errors are exhausted.

- [ ] **Step 4: Verify CompatLib + d3dx8 are green**

```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh CompatLib 2>&1 | tail -3
scripts/build-engine.sh d3dx8 2>&1 | tail -3
```
Expected: both end with `[N/N] Linking ... libCompatLib.a` / `libd3dx8.a` (or `ninja: no work to do`).

- [ ] **Step 5: Commit**

```bash
cd ~/projects/personal/generals-dx8wasm/engine/GeneralsX
git add GeneralsMD/Code/CompatLib
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): CompatLib compiles under __EMSCRIPTEN__ (M3.1b)"
cd ~/projects/personal/generals-dx8wasm
git add engine/GeneralsX
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): bump engine - CompatLib wasm-green"
```

---

### Task 3 (M3.2): Base libraries compile

**Files:**
- Modify: `engine/GeneralsX/cmake/emscripten.cmake` (only if a dep needs a flag not yet added)
- Modify: `engine/GeneralsX/Core/Libraries/Source/WWVegas/WWLib/**`, `WWMath/**`, `Compression/**` (per compile errors, guarded)

**Interfaces:**
- Consumes: Task 1 config, Task 2 CompatLib.
- Produces: compiling `WWLib`, `WWMath`, `Compression` (or their actual target names as emitted by CMake), plus resolved glm/gli/zlib/freetype. These are the leaf libs every higher layer links.

- [ ] **Step 1: Discover the real target names**

```bash
cd ~/projects/personal/generals-dx8wasm
cmake --build build/wasm-engine --target help 2>/dev/null | grep -iE 'wwlib|wwmath|compress|corei|ww3d' | head
```
Record the exact target names (they may be `corei_wwlib`, `core_wwmath`, etc.). Use those names verbatim in the build commands below.

- [ ] **Step 2: Write the failing test — build the math/lib leaves**

```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh <wwmath-target> 2>&1 | tail -25
```
Expected: FAIL — likely `<zlib.h> not found` (port flag not applied to this target) or an SSE/`<xmmintrin.h>` intrinsic error in WWMath (x86 SIMD absent on wasm).

- [ ] **Step 3: Fix dep wiring and SIMD guards**

If a header from a port is missing for a specific target, the `add_compile_options(-sUSE_ZLIB=1 ...)` in `cmake/emscripten.cmake` (Task 1) applies globally — confirm the target was configured *after* the include. If WWMath uses x86 SSE intrinsics, guard the intrinsic path to fall back to scalar on wasm:
```cpp
#if defined(__SSE__) && !defined(__EMSCRIPTEN__)
  // existing _mm_* intrinsic path
#else
  // scalar fallback (Emscripten: no x86 SSE). ponytail: WASM SIMD is a perf
  // pass for the runtime plan, not needed to link.
#endif
```
For header-only glm/gli include gaps, add the FetchContent include dir to the failing target:
```cmake
if(EMSCRIPTEN)
  target_link_libraries(<target> PUBLIC glm::glm)
endif()
```

- [ ] **Step 4: Rebuild each base target to green**

```bash
cd ~/projects/personal/generals-dx8wasm
for t in <wwlib-target> <wwmath-target> <compression-target>; do
  echo "== $t =="; scripts/build-engine.sh "$t" 2>&1 | tail -3
done
```
Expected: each ends in a `Linking ... .a` or `no work to do`.

- [ ] **Step 5: Commit**

```bash
cd ~/projects/personal/generals-dx8wasm/engine/GeneralsX
git add -A
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): base libs (WWLib/WWMath/Compression) compile (M3.2)"
cd ~/projects/personal/generals-dx8wasm
git add engine/GeneralsX
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): bump engine - base libs wasm-green"
```

---

### Task 4 (M3.3): WW3D2 renderer compiles — the dx8wasm seam

This is the crux checkpoint. Two independent pieces: (a) the CMake seam routes `d3d8lib` → dx8wasm; (b) `dx8wrapper.cpp` binds `Direct3DCreate8` statically instead of via `dlopen`.

**Files:**
- Modify: `engine/GeneralsX/cmake/dx8.cmake` — add `elseif(EMSCRIPTEN)` branch
- Modify: `engine/GeneralsX/Core/Libraries/Source/WWVegas/WW3D2/dx8wrapper.cpp:573` — static `Direct3DCreate8` bind under `#ifdef __EMSCRIPTEN__`
- Modify: `engine/GeneralsX/Core/Libraries/Source/WWVegas/WW3D2/**` (per compile errors, guarded)

**Interfaces:**
- Consumes: Task 3 base libs; the dx8wasm targets `dx8wasm_backend` and `dx8wasm_compat` built from `${DX8WASM_DIR}` (the super-repo already builds these — see its root `CMakeLists.txt`). For the engine tree to see them, add them via `add_subdirectory` in the emscripten branch (below).
- Consumes: dx8wasm exports `extern "C" IDirect3D8* Direct3DCreate8(UINT SDKVersion);` (proven in M2 `bringup/m2_interop.cpp`).
- Produces: a compiling `WW3D2` renderer library linked against `d3d8lib` (→ dx8wasm). The vtable ABI match was proven in M2, so no header swap is needed — the engine keeps its DXVK `d3d8.h`.

- [ ] **Step 1: Write the failing test — build WW3D2**

```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh <ww3d2-target> 2>&1 | tail -25
```
Expected: FAIL — the wasm branch of `dx8.cmake` doesn't exist, so `d3d8lib` has no include path / no backend, giving `<d3d8.h> not found` or unresolved `Direct3DCreate8`.

- [ ] **Step 2: Add the wasm branch to `dx8.cmake`**

In `engine/GeneralsX/cmake/dx8.cmake`, add an `elseif(EMSCRIPTEN)` arm to the platform `if(SAGE_USE_DX8) ... elseif(APPLE ...) ...` chain (the chain starts near line 20). The engine keeps DXVK's header (ABI-proven in M2); we only supply the backend symbol + let dx8wasm build:
```cmake
elseif(EMSCRIPTEN)
  # dx8wasm backend: implements the full D3D8 COM ABI + exports Direct3DCreate8.
  # M2 proved dx8wasm is vtable-compatible with DXVK's native d3d8.h, so the
  # engine keeps its DXVK header (added to d3d8lib below) and links dx8wasm.
  if(NOT DEFINED DX8WASM_DIR)
    message(FATAL_ERROR "DX8WASM_DIR not set (point at the dx8wasm sibling repo)")
  endif()
  add_subdirectory(${DX8WASM_DIR} ${CMAKE_BINARY_DIR}/dx8wasm)
  set(DXVK_NATIVE ${DX8WASM_DIR}/../Generals-Mac-iOS-iPad/references/fadi-labib-dxvk/include/native)
  message(STATUS "Using dx8wasm backend (WASM) with DXVK native headers")
```
Then, so the `d3d8lib` INTERFACE (created in `Core/CMakeLists.txt`) resolves to dx8wasm, add to the emscripten branch of `GeneralsMD/Code/CompatLib/CMakeLists.txt` (near the existing `target_include_directories(d3d8lib INTERFACE ...)` blocks, ~line 60):
```cmake
if(EMSCRIPTEN)
  target_link_libraries(d3d8lib INTERFACE dx8wasm_backend dx8wasm_compat)
  target_include_directories(d3d8lib INTERFACE ${DXVK_NATIVE}/directx)
endif()
```

- [ ] **Step 3: Replace the dynamic `Direct3DCreate8` load with a static bind**

In `dx8wrapper.cpp`, the `DX8Wrapper::Init()` block (around line 573) does `D3D8Lib = LoadLibrary(...)` then `GetProcAddress(...,"Direct3DCreate8")`. Under Emscripten there is no native shared object to `dlopen`, so bind the statically-linked symbol directly. Add at the top of that platform selection (keep existing branches for other platforms):
```cpp
#ifdef __EMSCRIPTEN__
    // dx8wasm is statically linked; no dlopen. Bind the exported symbol directly.
    extern "C" IDirect3D8* Direct3DCreate8(UINT SDKVersion);
    Direct3DCreate8Ptr = &Direct3DCreate8;
    D3D8Lib = (HINSTANCE)1;  // non-null so the existing null-check passes
#else
    // ... existing LoadLibrary("D3D8.DLL") / dylib / .so branch ...
#endif
```
Ensure the `#else` wraps the whole existing `LoadLibrary` + `GetProcAddress` block and its null-checks, so on wasm we skip straight to the bound pointer.

- [ ] **Step 4: Grind WW3D2 compile errors (guarded)**

```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh <ww3d2-target> 2>&1 | tail -25
```
For each error: if it's an x86/DirectX-Windows assumption, guard it with `#ifdef __EMSCRIPTEN__` and provide the GLES-compatible or scalar path. Do **not** change graphics behavior — WW3D2 talks to `d3d8lib` (dx8wasm), which owns all GL. Typical fixes: missing `<windows.h>`-family include already provided by CompatLib (add the CompatLib include dir to the target if absent), or a `__asm` block (guard out on wasm). Rebuild after each.

- [ ] **Step 5: Verify WW3D2 green + seam wired**

```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh <ww3d2-target> 2>&1 | tail -3
# confirm dx8wasm actually got built as a dependency:
ls build/wasm-engine/dx8wasm/*.a 2>/dev/null && echo "dx8wasm backend built"
```
Expected: WW3D2 links to `.a`; dx8wasm archives present.

- [ ] **Step 6: Commit**

```bash
cd ~/projects/personal/generals-dx8wasm/engine/GeneralsX
git add cmake/dx8.cmake GeneralsMD/Code/CompatLib/CMakeLists.txt \
  Core/Libraries/Source/WWVegas/WW3D2
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): WW3D2 compiles, dx8wrapper binds dx8wasm statically (M3.3)"
cd ~/projects/personal/generals-dx8wasm
git add engine/GeneralsX
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): bump engine - renderer seam wired to dx8wasm"
```

---

### Task 5 (M3.4): GameEngine + GameEngineDevice compile

**Files:**
- Modify: `engine/GeneralsX/Core/GameEngine/**` and `engine/GeneralsX/GeneralsMD/Code/GameEngineDevice/**` (per compile errors, guarded)
- Modify: `engine/GeneralsX/CMakeLists.txt` — gate tools/tests/`WorldBuilder` subdirs off on wasm

**Interfaces:**
- Consumes: Tasks 2–4 (CompatLib, base libs, WW3D2).
- Produces: compiling `GameEngine` + `GameEngineDevice` (the platform-device layer: input/audio/file device implementations). Audio/input device impls only need to *compile* (their runtime wiring is the next plan) — stub bodies behind `#ifdef __EMSCRIPTEN__` where a Win32/DirectX device has no wasm equivalent yet.

- [ ] **Step 1: Turn off non-engine subdirectories on wasm**

In `engine/GeneralsX/CMakeLists.txt`, wrap tool/editor/test `add_subdirectory` calls (WorldBuilder, tools, tests — the ones near the app section, ~lines 140–152) so they're skipped on wasm:
```cmake
if(NOT EMSCRIPTEN)
  # tools/editors/tests are desktop-only; wasm builds the game runtime only
  add_subdirectory(Patches/SagePatch)
endif()
```
Keep `add_subdirectory(GeneralsMD)` active (that's the game).

- [ ] **Step 2: Write the failing test — build GameEngine**

```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh <gameengine-target> 2>&1 | tail -25
```
Expected: FAIL with compile errors in device/platform code (e.g. `DirectInput`, `Miles` audio, registry access).

- [ ] **Step 3: Guard/stub the platform-device gaps**

For each Win32/DirectX-only device the engine instantiates, provide a compiling wasm stub behind a guard. Example for a registry read that has no web equivalent pre-runtime:
```cpp
#ifdef __EMSCRIPTEN__
  return false;  // ponytail: no registry on web. Config comes from assets later.
#else
  ... existing RegOpenKeyEx path ...
#endif
```
For an audio device class body:
```cpp
#ifdef __EMSCRIPTEN__
  // ponytail: audio device is a compile-only stub for the link; wired in the
  // runtime plan (OpenAL via -lopenal). Methods return neutral values.
#endif
```
Rebuild after each fix.

- [ ] **Step 4: Verify both targets green**

```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh <gameengine-target> 2>&1 | tail -3
scripts/build-engine.sh <gameenginedevice-target> 2>&1 | tail -3
```
Expected: both link to `.a`.

- [ ] **Step 5: Commit**

```bash
cd ~/projects/personal/generals-dx8wasm/engine/GeneralsX
git add -A
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): GameEngine + GameEngineDevice compile (M3.4)"
cd ~/projects/personal/generals-dx8wasm
git add engine/GeneralsX
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): bump engine - game engine layer wasm-green"
```

---

### Task 6 (M3.5): GeneralsMD app + re-derived `WebMain.cpp`

**Files:**
- Create: `engine/GeneralsX/GeneralsMD/Code/Main/WebMain.cpp`
- Modify: `engine/GeneralsX/GeneralsMD/Code/Main/CMakeLists.txt` (or the app CMake that lists the entry TU) — use `WebMain.cpp` as the entry on wasm
- Modify: `engine/GeneralsX/GeneralsMD/**` (per compile errors, guarded)

**Interfaces:**
- Consumes: Tasks 2–5.
- Produces: a compiling GeneralsMD (Zero Hour) application object set with a wasm entry point. The `WebMain.cpp` is re-derived (clean-room) — it calls the same engine bootstrap the desktop `WinMain`/`main` calls, but arranges it for a non-blocking main loop.

The desktop entry is `WinMain` (Windows) / a `main` shim on Unix. On wasm, the entry runs on the PROXY_TO_PTHREAD worker; the engine's own blocking loop is legal there, so `WebMain` can call the engine's existing top-level run function directly for the *link* (the non-blocking `emscripten_set_main_loop` conversion is a runtime concern — deferred). What M3.5 needs is a `main` that links.

- [ ] **Step 1: Find the desktop entry + top-level run call**

```bash
cd ~/projects/personal/generals-dx8wasm/engine/GeneralsX
grep -rn 'WinMain\|int main\|GameMain\|::Execute(' GeneralsMD/Code/Main/ | head
```
Record the engine's top-level entry function name (e.g. `GameMain(...)`), its signature, and the header that declares it.

- [ ] **Step 2: Write the failing test — build the app target**

```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh <generalszh-app-target> 2>&1 | tail -25
```
Expected: FAIL — either the Windows `WinMain` is the only entry (undefined `main` for wasm) or app-layer compile errors.

- [ ] **Step 3: Create `WebMain.cpp`**

`engine/GeneralsX/GeneralsMD/Code/Main/WebMain.cpp` (re-derived — adapt the call to the real entry name found in Step 1):
```cpp
// GeneralsX @build dx8wasm - Emscripten entry point (clean-room). Runs on the
// PROXY_TO_PTHREAD worker. M3 needs this to LINK; the non-blocking main-loop
// conversion (emscripten_set_main_loop) is the runtime plan.
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
// Declared by the engine's top-level bootstrap (see Step 1 for the real name/header).
extern int GameMain(int argc, char** argv);

int main(int argc, char** argv)
{
    // ponytail: direct call for the link. Worker thread tolerates the engine's
    // blocking loop; the async loop conversion lands when we target first frame.
    return GameMain(argc, argv);
}
#endif
```

- [ ] **Step 4: Register `WebMain.cpp` as the wasm entry in CMake**

In the GeneralsMD app CMake that lists the main/entry source, add:
```cmake
if(EMSCRIPTEN)
  target_sources(<generalszh-app-target> PRIVATE Code/Main/WebMain.cpp)
endif()
```
If the desktop `WinMain.cpp` defines a conflicting `main`/`WinMain`, guard its body with `#ifndef __EMSCRIPTEN__` so only `WebMain`'s `main` survives on wasm.

- [ ] **Step 5: Grind app-layer compile errors, then verify compile**

```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh <generalszh-app-target> 2>&1 | tail -25
```
Guard remaining Win32-only app code with `#ifdef __EMSCRIPTEN__`. Rebuild until the app **objects compile** (link may still fail on undefined symbols — that's Task 7). Pass condition: no *compile* errors remain; the failure, if any, is at the **link** stage (`wasm-ld: error: undefined symbol: ...`).

- [ ] **Step 6: Commit**

```bash
cd ~/projects/personal/generals-dx8wasm/engine/GeneralsX
git add GeneralsMD
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): GeneralsMD app compiles + WebMain entry (M3.5)"
cd ~/projects/personal/generals-dx8wasm
git add engine/GeneralsX
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): bump engine - app layer compiles"
```

---

### Task 7 (M3.6): Final ZH `.wasm` links + `link-check`

**Files:**
- Create: `engine/GeneralsX/GeneralsMD/Code/CompatLib/Source/fontconfig_stub.cpp`
- Create: `engine/GeneralsX/GeneralsMD/Code/CompatLib/Source/curl_stub.cpp`
- Modify: `engine/GeneralsX/GeneralsMD/Code/CompatLib/CMakeLists.txt` — add the stubs on wasm
- Modify: dx8wasm (`../dx8wasm/runtime/d3d8webgl/device.cpp`) — add any D3D8 method the link reports missing (routed to its coverage layer)
- Create: `scripts/link-check.mjs` (super-repo)

**Interfaces:**
- Consumes: Tasks 1–6.
- Produces: a linked `.wasm` artifact for Zero Hour, and a repeatable `scripts/link-check.mjs` that builds it and asserts the file exists (+ its `.js` loader).

- [ ] **Step 1: Write the failing test — link the final target**

```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh <generalszh-app-target> 2>&1 | grep -i 'undefined symbol' | head -30
```
Expected: a list of `undefined symbol:` entries — Win32 gaps (CompatLib), D3D8 methods (dx8wasm), and `fontconfig_*` / `curl_*`.

- [ ] **Step 2: Triage the undefined symbols into three buckets**

- `FcConfig*`, `FcPattern*`, other `Fc*` → fontconfig stub.
- `curl_*` → curl stub.
- `IDirect3DDevice8`/`IDirect3D8` methods, `D3DX*` → add to dx8wasm (its coverage layer).
- Everything else (`Reg*`, `Get*`, misc Win32) → CompatLib guarded stub.

- [ ] **Step 3: Write the fontconfig + curl link stubs**

`GeneralsMD/Code/CompatLib/Source/fontconfig_stub.cpp` (add only the symbols the linker names):
```cpp
// ponytail: fontconfig has no web equivalent; fonts resolve via freetype/assets
// at runtime. These stubs exist only to satisfy the link. Real path: later plan.
#ifdef __EMSCRIPTEN__
extern "C" {
void* FcConfigGetCurrent(void) { return nullptr; }
void* FcPatternCreate(void)    { return nullptr; }
int   FcConfigSubstitute(void*, void*, int) { return 0; }
// ... add exactly the Fc* symbols wasm-ld reports, same signatures ...
}
#endif
```
`GeneralsMD/Code/CompatLib/Source/curl_stub.cpp`:
```cpp
// ponytail: networking/multiplayer is a later plan. Link-only stubs.
#ifdef __EMSCRIPTEN__
extern "C" {
void* curl_easy_init(void) { return nullptr; }
int   curl_easy_perform(void*) { return 1; }  // CURLE_UNSUPPORTED_PROTOCOL-ish
void  curl_easy_cleanup(void*) {}
// ... add exactly the curl_* symbols wasm-ld reports ...
}
#endif
```
Register them in `GeneralsMD/Code/CompatLib/CMakeLists.txt`:
```cmake
if(EMSCRIPTEN)
  target_sources(CompatLib PRIVATE
    Source/fontconfig_stub.cpp Source/curl_stub.cpp)
endif()
```

- [ ] **Step 4: Add any missing D3D8 methods to dx8wasm**

For each undefined `IDirect3DDevice8::Method`, add the method to `../dx8wasm/runtime/d3d8webgl/device.cpp` using the existing coverage-stub pattern (the `D3D_RESOURCE_STUBS` / `warn_once` style already in that file) so it links and flags itself at runtime. Rebuild dx8wasm is automatic (it's an `add_subdirectory` dependency). Commit dx8wasm separately in its own repo:
```bash
cd ~/projects/personal/dx8wasm
git add runtime/d3d8webgl/device.cpp
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "d3d8: add coverage stubs for symbols GeneralsX link requires"
```

- [ ] **Step 5: Fill remaining Win32 CompatLib gaps, then link**

Add guarded stubs to CompatLib for any leftover Win32 symbols (same `#ifdef __EMSCRIPTEN__` return-neutral pattern). Rebuild until:
```bash
cd ~/projects/personal/generals-dx8wasm
scripts/build-engine.sh <generalszh-app-target> 2>&1 | tail -5
ls -la build/wasm-engine/**/*.wasm 2>/dev/null
```
Expected: the build ends with a `Linking ... .wasm` (or `.js`) and the `.wasm` file exists.

- [ ] **Step 6: Create the repeatable link-check**

`scripts/link-check.mjs`:
```javascript
// SPDX-License-Identifier: GPL-3.0-only
// M3.6 regression: build the ZH wasm target and assert the artifact links.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = process.env.ZH_TARGET || 'GeneralsXZH';  // set to the real target name
execFileSync('bash', [join(repo, 'scripts', 'build-engine.sh'), TARGET], { stdio: 'inherit' });

// Find any .wasm under the build dir (the app target emits one).
function findWasm(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { const r = findWasm(p); if (r) return r; }
    else if (e.name.endsWith('.wasm')) return p;
  }
  return null;
}
const wasm = findWasm(join(repo, 'build', 'wasm-engine'));
assert.ok(wasm && existsSync(wasm), 'no .wasm artifact produced — link failed');
console.log(`ok — ZH engine links: ${wasm}`);
```

- [ ] **Step 7: Run the link-check**

```bash
cd ~/projects/personal/generals-dx8wasm
ZH_TARGET=<generalszh-app-target> node scripts/link-check.mjs
```
Expected: `ok — ZH engine links: build/wasm-engine/.../GeneralsXZH.wasm`

- [ ] **Step 8: Commit + update status docs**

```bash
cd ~/projects/personal/generals-dx8wasm/engine/GeneralsX
git add -A
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): final ZH link - fontconfig/curl/Win32 stubs (M3.6)"
cd ~/projects/personal/generals-dx8wasm
git add engine/GeneralsX scripts/link-check.mjs docs/EXECUTION.md docs/STATUS.md
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "build(wasm): ZH engine links under Emscripten (M3 complete)"
git push && (cd engine/GeneralsX && git push origin wasm-build)
```
Update `docs/EXECUTION.md` to mark **M3 ✅** and `docs/STATUS.md` to note the linking `.wasm` + that M4 (runtime/first-frame) is next.

---

## Self-Review

**1. Spec coverage:**
- Hybrid reuse → Global Constraints (clean-room) + re-derived WebMain (Task 6). ✓
- Finish = engine links → Task 7 + link-check. ✓
- Bottom-up sequencing → Tasks 2→3→4→5→6→7 in dependency order. ✓
- Changes in submodule behind guards → Global Constraints + every task's guarded edits + two-repo commits. ✓
- PROXY_TO_PTHREAD → Task 1 `cmake/emscripten.cmake`. ✓
- Deps (glm/gli FetchContent, zlib/freetype ports, openal built-in off for now, fontconfig/curl stub) → Task 1 + Task 7. ✓
- Seam via dx8.cmake wasm branch → dx8wasm_backend → Task 4. ✓
- Checkpoints M3.1–M3.6 → Tasks 1–7 (M3.1 split into 1a/1b as Tasks 1–2). ✓
- Per-checkpoint compile-green verification → each task's build-command test. ✓
- Out of scope (running, context reconciliation, assets, input/audio, 2nd texture stage, MP) → deferred, noted in Tasks 5/6/7 stubs. ✓

**2. Placeholder scan:** The `<...-target>` tokens (e.g. `<ww3d2-target>`) are deliberate: the engine's exact CMake target names can't be known until Task 3 Step 1 discovers them via `cmake --build --target help`. Each is resolved by an explicit discovery step before use — this is a lookup instruction, not a TBD. The `Fc*`/`curl_*` stub lists say "add exactly the symbols wasm-ld reports" because the undefined-symbol set is only knowable from the linker output in Task 7 Step 1 — again a concrete procedure, not vague hand-waving.

**3. Type consistency:** `Direct3DCreate8Ptr` (existing engine global, `dx8wrapper.cpp:420`) is assigned `&Direct3DCreate8` in Task 4 matching its `IDirect3D8* (WINAPI *)(UINT)` type. `d3d8lib` INTERFACE target name is consistent across Tasks 4 and 7. `DX8WASM_DIR` used consistently (Task 1 preset, Task 4 branch). `scripts/build-engine.sh <target>` signature consistent across all tasks.

**Gaps found & fixed:** none requiring new tasks — the plan covers every spec section.
