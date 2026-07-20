# Status

## Current state (2026-07-20) — the full game runs in the browser 🎮

The GeneralsX Zero Hour engine builds under Emscripten against the dx8wasm D3D8
backend and runs a real, playable build. Verified working:

- **Boots to the shell menu** (D3D8→WebGL2, ~25–30 FPS headless SwiftShader).
- **Skirmish** with working AI opponents (loose `.scb` scripts bundled).
- **Multiplayer** — a full 2-player WebRTC LAN match, clock-synced lockstep.
  See **[MULTIPLAYER.md](MULTIPLAYER.md)**.
- **Audio** — OpenAL + minimal Emscripten FFmpeg (SFX, music, speech).
- **Video** — Bink cinematics decode + render (EA logo, sizzle reel).
  See **[VIDEO.md](VIDEO.md)**.
- Render fixes shipped: texture filtering/mipmaps, radar camera recenter,
  aspect-fit/resize, HUD/terrain seam, particle/smoke artifacts.

Run it: `node scripts/serve-game.mjs` → open the printed URL (needs the retail
`.big` data bundled via `scripts/pack-assets.sh`; the data is never committed).

Latest session: **[RESULTS-2026-07-20-multiplayer-and-video.md](RESULTS-2026-07-20-multiplayer-and-video.md)**.
Known remaining polish: BYO-assets client loader (assets are a server bundle today);
self-hosted TURN; the `.scb` exe-CRC stays skipped on wasm (early-init MEMFS-proxy
limitation — see the RESULTS doc).

---

## History — bring-up harness ✅

*(The section below predates the engine integration; kept for the record.)*

## Done — bring-up harness ✅

`bringup/bringup.cpp` drives the **dx8wasm SDK** exactly as the Generals engine
will — through the public surface only (`dx8wasm_init` + `dx8wasm_pump`, the stock
D3D8 API, and the compatlib `windows.h` timer) — and renders a lit+textured 3D
quad plus a 2D HUD in a real browser main loop. It builds against dx8wasm as an
external dependency (`CMakeLists.txt` compiles the SDK's libraries from
`../dx8wasm`), so this proves, **before** the ~500k-LOC game tree is wired in:

- the SDK links and its headers coexist (`d3d8.h` + `contract.h` + `compatlib/win32.h`),
- the full D3D8 device works when driven like an engine (device → lit textured
  `DrawIndexedPrimitive` → `DrawPrimitiveUP` → `Present`),
- the CMake seam pattern (build dx8wasm libs, link them) works.

Run it: `node scripts/serve.mjs` → http://127.0.0.1:8090 (or `--shot out.png`).

## Next — wire the Generals tree

The integration seam is a single point (see [`../PLAN.md`](../PLAN.md)): Generals
routes all D3D8 through `DX8Wrapper` (`Core/Libraries/Source/WWVegas/WW3D2/
dx8wrapper.cpp`), which resolves `Direct3DCreate8` at one swap point that every
platform substitutes a backend at (Windows=real d3d8, others=DXVK, existing
WASM=in-tree `d3d8webgl`). We substitute **dx8wasm**.

1. **Baseline tree.** Clone **`fbraz3/GeneralsX`** — the human-authored authoritative
   cross-platform upstream (CompatLib + SDL + the DXVK backend-swap seam). Both the
   Mac-iOS-iPad and WASM ports are AI-generated third-party forks — references only,
   never extracted. Decide copy vs submodule vs in-place reference; wire it under
   this project's emscripten build.
2. **Header reconciliation (Phase A tail).** The engine compiles against DXVK's
   `native/directx` d3d8 headers; dx8wasm's `d3d8.h` is now the full standard COM
   vtable (done), but the two headers must produce the *same* vtable so calls
   dispatch correctly. Resolve by having the engine's TUs and dx8wasm agree on one
   d3d8.h (adopt dx8wasm's, or verify ABI-identical). Shake this out with a
   **dx8wrapper-only** compile before the full engine.
3. **CMake seam.** `cmake/dx8-seam.cmake` (skeleton here) points the engine's
   `CompatLib` `d3d8lib` INTERFACE target at `dx8wasm_backend` for the wasm build,
   so `dx8wrapper.cpp` + the direct users (`W3DDisplay.cpp`, shadow subsystem)
   bind to dx8wasm unchanged.
4. **Context model (Phase B).** The WASM port creates its WebGL2 context on a
   `PROXY_TO_PTHREAD` worker via `emscripten_webgl_create_context("#canvas")`
   (OffscreenCanvas); dx8wasm's platform layer currently uses SDL `SDL_GL_*`.
   Reconcile — likely a wasm-native context path in dx8wasm's platform layer.
5. **First frame → menu.** Reuse the WASM port's entry (`WebMain.cpp`), main loop
   (`GameEngine::execute` → `emscripten_set_main_loop`), OPFS/WASMFS assets, SDL3
   input, OpenAL audio (studied/re-derived). Target the menu first — 2D `XYZRHW`
   UI, dx8wasm's strongest path. Turn on `dx8wasm_set_unhandled_callback`; each gap
   it prints is a dx8wasm feature to add.

## Known remaining dx8wasm gaps for Generals (drive via coverage)

Second texture stage (terrain lightmaps), more `D3DTSS_*`/`D3DRS_*`, more FVF
(multi-texcoord), surfaces/depth-stencil objects, more formats (R5G6B5/DXT),
`.pso` pixel shaders. Most work lands in **dx8wasm** (the SDK), not here.
