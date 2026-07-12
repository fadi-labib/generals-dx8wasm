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

## M3 — Emscripten build target for the engine
Add a `wasm` CMake preset + toolchain and a `dx8.cmake` wasm branch pointing
`d3d8lib` → `dx8wasm_backend`. Re-derive the emscripten specifics (build flags,
`WebMain`, non-blocking main loop) from the WASM port as a **behavioral reference**
(never extract). Start with GeneralsMD (ZH) only, tools/tests off.
- **Deliverable**: the engine *configures* for the wasm target.

## M4 — Link the engine
Drive the link down: fill undefined Win32 symbols (engine CompatLib + dx8wasm
compat where useful) and any missing D3D8 methods (add to dx8wasm → coverage).
- **Deliverable**: a wasm binary that links (won't run yet).

## M5 — Context + first frame
Reconcile the WebGL2 context (the WASM port uses `emscripten_webgl` on a
PROXY_TO_PTHREAD worker/OffscreenCanvas; dx8wasm uses SDL `SDL_GL_*` — likely add a
wasm-native context path to dx8wasm's platform layer). Wire assets (OPFS/WASMFS)
and input (SDL3). Target the **menu** (2D `XYZRHW` UI — dx8wasm's strongest path).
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
