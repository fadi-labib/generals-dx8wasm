# M3 — GeneralsX engine builds + links under Emscripten (design)

**Goal:** get the GeneralsX engine (Zero Hour) to **compile and link under
Emscripten** against the dx8wasm D3D8 backend, producing a `.wasm` binary. Runtime
(first frame) is explicitly a **separate follow-up plan** — M3 ends at a linking
(dead) binary.

**Context:** M0–M2 are done. GeneralsX is a submodule (`engine/GeneralsX`,
human-authored `fbraz3/GeneralsX`, ~1463 source files). The D3D8 seam is proven:
`dx8wrapper.cpp` → `Direct3DCreate8`, and M2 verified dx8wasm interoperates with
the engine's DXVK `d3d8.h` at the COM ABI level (no shared header needed). This
plan is the large build-enablement phase.

## Settled decisions

- **Reuse: hybrid.** The Lolendor WASM port (GPL) already Emscripten-enabled this
  engine. We re-derive the load-bearing/creative pieces ourselves (WebMain,
  main-loop conversion, CompatLib Emscripten branch) and reference only the
  mechanical/factual choices (exact build flags, which dep → which Emscripten
  port). We understand every load-bearing line.
- **Finish line: engine links.** All libraries compile + the final ZH `.wasm`
  links. It won't run yet.
- **Sequencing: bottom-up incremental.** Compile the engine layer by layer in
  dependency order; each library green is a checkpoint; the renderer (WW3D2, the
  dx8wasm seam) is a mid-point proof, not a final surprise.

## Architecture / where changes live

Engine edits (CompatLib Emscripten support, CMake wasm conditionals, `WebMain`)
live **inside the `engine/GeneralsX` submodule** (our fork), each guarded by
`if(EMSCRIPTEN)` / `#ifdef __EMSCRIPTEN__` so desktop/mobile builds never break
and the changes stay upstream-mergeable. The `generals-dx8wasm` super-repo pins
the submodule SHA and holds the wasm toolchain/preset + the dx8wasm libraries.

## Threading & context

Build with **`PROXY_TO_PTHREAD`** (engine on a worker thread) — the engine's boot
performs blocking init and synchronous file I/O, only legal off the main thread.
The WebGL2 **context reconciliation** (dx8wasm's SDL `SDL_GL_*` vs the WASM port's
`emscripten_webgl` on the worker/OffscreenCanvas) is a **runtime** concern and is
**deferred to the follow-up plan** — M3 only needs the code to *link*.

## Dependencies (vcpkg → Emscripten)

| Dep | Handling |
|-----|----------|
| glm, gli | header-only → FetchContent |
| zlib | Emscripten port (`-sUSE_ZLIB`) |
| freetype | Emscripten port (`-sUSE_FREETYPE`) |
| openal(-soft) | Emscripten built-in (`-lopenal`) |
| fontconfig | **stub** — no web equivalent (fonts resolve via freetype/assets) |
| curl | **stub** for the link — networking/MP is a later plan |

## The seam (already proven in M2)

`cmake/dx8.cmake` gains a wasm branch that points the CompatLib `d3d8lib`
INTERFACE target at **`dx8wasm_backend`** (which exports `Direct3DCreate8` and
implements the full D3D8 COM ABI). No engine graphics code changes; `dx8wrapper`
binds unchanged. dx8wasm's `d3d8_compat`/D3DX helpers may also be needed where the
engine's CompatLib `d3dx8` gaps appear — resolved as they surface.

## Checkpoints toward link (each a green compile signal)

1. **M3.1** — Emscripten toolchain file + `wasm` CMake preset; CompatLib compiles
   under `__EMSCRIPTEN__` (add the platform branch to its Win32 shims).
2. **M3.2** — base libraries compile (WWLib, WWMath, Compression, and the
   FetchContent/ported deps: glm, gli, zlib, freetype).
3. **M3.3** — **WW3D2 renderer compiles** — the `dx8wrapper` ↔ dx8wasm seam wired
   via `cmake/dx8.cmake`.
4. **M3.4** — GameEngine + GameEngineDevice compile.
5. **M3.5** — GeneralsMD app compiles + a re-derived `WebMain.cpp` entry.
6. **M3.6** — final ZH `.wasm` **links**: drive undefined symbols to zero (fill
   Win32 gaps in CompatLib, D3D8 gaps in dx8wasm → coverage, stub fontconfig/curl).

## Verification

Per checkpoint: the target library compiles (or, at M3.6, the binary links)
green. A repeatable `scripts/link-check` builds the wasm target and asserts the
`.wasm` artifact exists. **Running** the binary is the next plan.

## Out of scope (explicitly deferred)

Running the binary; the WebGL2 context reconciliation; assets (OPFS/WASMFS);
input/audio wiring; the second texture stage and other dx8wasm graphics gaps
(driven later by the coverage layer once the game runs); multiplayer/networking.
