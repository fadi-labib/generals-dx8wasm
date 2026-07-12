# Execution plan

Concrete, ordered milestones to get **GeneralsX** (submodule `engine/GeneralsX`,
human-authored `fbraz3/GeneralsX`) rendering in the browser via **dx8wasm**. Each
milestone has a checkable deliverable. We work top-down; most graphics work lands
in the dx8wasm SDK (sibling repo), driven by its coverage layer.

Verified seam (in the real tree): the engine funnels all D3D8 through
`engine/GeneralsX/Core/Libraries/Source/WWVegas/WW3D2/dx8wrapper.cpp`, which
obtains `Direct3DCreate8` from whatever satisfies the CompatLib `d3d8lib` target;
`cmake/dx8.cmake` selects the backend (DXVK today). We add a wasm branch → dx8wasm.

---

## M0 — Tree in place ✅
GeneralsX added as `engine/GeneralsX` (git submodule). Structure matches the plan
(dx8wrapper seam, CompatLib, `cmake/dx8.cmake`, no emscripten preset yet).

## M1 — Header reconciliation (the crux; do first)
The engine compiles `dx8wrapper.cpp` against **its** D3D8 header (CompatLib
`windows.h` + a `d3d8.h`, normally DXVK's `native/directx`). dx8wasm has **its
own** `d3d8.h`. COM dispatches by vtable slot, so the two must be **ABI-identical**
or calls land on the wrong method.
- **Investigate**: which `d3d8.h` does the engine actually include, and what types
  does it use (ULONG/HWND/etc. from CompatLib `windows.h`)? Where does `dx8.cmake`
  point the include path?
- **Decide** (one d3d8.h, shared): either (a) the engine uses **dx8wasm's**
  `d3d8.h` (add it to the include path via the seam), or (b) dx8wasm's `device.cpp`
  is compiled against the **engine's/DXVK** `d3d8.h`. Prefer (a) if dx8wasm's
  header is self-sufficient; else (b).
- **Deliverable**: a written decision + the exact include wiring.

## M2 — ABI-interop proof ✅
Proven the header reconciliation empirically, smaller than a full `dx8wrapper.cpp`
compile: `bringup/m2_interop.cpp` is an **engine-side TU compiled against DXVK's
`d3d8.h`** (the exact header GeneralsX uses — it compiles under emscripten out of
the box via DXVK's `native/windows` shim) that drives a device
(`CreateDevice`/`BeginScene`/`Clear`/`EndScene`/`Present`) through DXVK's
`IDirect3DDevice8` vtable. It links against **dx8wasm's backend** (which implements
`Direct3DCreate8` against its own separate clean-room `d3d8.h`). Result: it renders
the cleared colour correctly (`[51,102,204,255]`). → **Pure COM ABI interop works;
no shared header needed. Option (b1) from M1 holds.** Repeatable: `node scripts/m2-check.mjs`.

The bigger `dx8wrapper.cpp` compile is now de-risked (the ABI is proven) and folds
into M3/M4 (it needs CompatLib compiling under emscripten, which is the engine
build itself).

## M3 — Emscripten build target for the engine ✅
Added a `wasm` CMake preset + toolchain (`scripts/build-engine.sh`) and a
`dx8.cmake` wasm branch that compiles the dx8wasm backend sources into
`dx8wasm_backend` and points `d3d8lib` at it. `dx8wrapper.cpp` binds
`Direct3DCreate8` as a statically-linked symbol (no `dlopen`) under
`__EMSCRIPTEN__`. Bottom-up checkpoints M3.1–M3.6 (see the plan under
`docs/superpowers/plans/`). Entry point is the engine's existing `SDL3Main.cpp`
(selected when not `WIN32`) — no separate `WebMain` was needed. GeneralsMD (ZH)
only; tools/tests/SagePatch off; audio via MiniAudio; FFmpeg/fontconfig/SDL3_image
deferred. **Deliverable met**: the engine configures **and** every library compiles.

## M4 — Link the engine ✅
Drove the link to zero undefined symbols: dx8wasm platform seam stubbed
(`platform::*_gl_context`/`present`), a libc++ `__libcpp_atomic_wait` shim (the
noexcept libc++ variant omits it), GameSpy routed through its POSIX path,
crashdump/deterministic-math/curl/OpenAL-FFmpeg turned off on wasm.
- **Deliverable met**: `GeneralsXZH.wasm` (~72 MB debug) links. Repeatable via
  `node scripts/link-check.mjs`. It does **not** run yet — see M5.

## M5 — Context + first frame (in progress)
**Context reconciliation DONE (2026-07-12).** The binary runs in-browser: the
PROXY_TO_PTHREAD worker boots, `SDL3Main.cpp` creates an SDL `SDL_WINDOW_OPENGL`
ES3 window (wasm branch, no Vulkan), the WebGL2 context is created on the worker
via **OffscreenCanvas** (`-sOFFSCREENCANVAS_SUPPORT=1 -sOFFSCREENCANVASES_TO_PTHREAD=#canvas`,
`-sMAX_WEBGL_VERSION=2 -sFULL_ES3=1`), and dx8wasm **adopts the engine's current
context** (`platform::create_gl_context` → `SDL_GL_GetCurrentContext`, `present`
→ `SDL_GL_SwapWindow` on the engine window — generated in `cmake/dx8.cmake`).
Verified by scouting the run headlessly (`scratchpad/run-scout.mjs`, a COOP/COEP
harness): the engine reaches `SDL3GameEngine::init()` → `GameEngine::init()` →
subsystem init and gets as far as loading `Data/INI/.../GameData.ini`.

**Remaining (assets sub-project, needs the retail game tree):** mount the game's
`Data/` tree into the wasm filesystem (OPFS/WASMFS/preload). The engine currently
aborts on `[INI] ERROR: No files read from directory` because no assets are
mounted (the `-fno-exceptions` abort is a *symptom* of the missing asset, not the
cause). Then: input wiring (SDL3), and target the **menu** (2D `XYZRHW` UI —
dx8wasm's strongest path).
- **Deliverable**: a cleared canvas, then menu geometry drawing.

## M6 — Coverage-driven expansion → in-game
Turn on `dx8wasm_set_unhandled_callback`; grind the flagged gaps (second texture
stage for terrain, more `D3DRS_*`/`D3DTSS_*`, multi-texcoord FVFs, surfaces) toward
a rendering skirmish. Each dx8wasm feature: enum → device → shader → pixel smoke.

## M7 — Fidelity + polish
Terrain/water `.pso` effects (FF fallback first), shadows, D3DX texture loading,
formats (DXT), then perf/determinism/audio-video/multiplayer.

---

**Rule**: graphics/compat features land in **dx8wasm** (tested by its pixel
smokes), not here. This repo is the wiring + the game tree. Clean-room: the
Mac-iOS-iPad and WASM forks are references only, never extracted.
