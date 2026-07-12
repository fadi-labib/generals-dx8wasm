# generals-dx8wasm

Integration project: **C&C Generals: Zero Hour in the browser via the clean-room
[dx8wasm](../dx8wasm) SDK.** Baseline GeneralsX; the macOS/iOS/Android (DXVK) and
WebAssembly (in-tree `d3d8webgl`) ports are behavioral references only
(clean-room — study, never extract).

**Start here: [`PLAN.md`](PLAN.md)** — the grounded, phased plan.

The one-paragraph version: Generals routes all D3D8 through one seam
(`DX8Wrapper` → `Direct3DCreate8`); every platform swaps a backend there (Windows
= real D3D8, others = DXVK, existing WASM = in-tree `d3d8webgl`). This project
swaps in **dx8wasm** instead. The bulk of the work is *expanding dx8wasm* to
Generals' full D3D8 surface (a complete COM ABI + 76 render states / 30 texture
stage states / 26 texture ops / ~13 FVFs / surfaces), driven by dx8wasm's
coverage layer; the non-graphics port (entry, loop, assets, input, audio) is
reused from the existing ports.

## Quickstart
```bash
node scripts/serve.mjs        # build + serve the bring-up harness at http://127.0.0.1:8090
node scripts/serve.mjs --shot out.png   # headless screenshot
```
Requires the [dx8wasm](../dx8wasm) SDK checked out as a sibling (override with
`-DDX8WASM_DIR=`), and an activated Emscripten SDK.

Status: **bring-up harness working** — the dx8wasm SDK is proven to link and
render when driven like the engine (lit+textured 3D + 2D HUD), before the game
tree is wired in. See [`docs/STATUS.md`](docs/STATUS.md) for what's done and the
next steps, and [`PLAN.md`](PLAN.md) for the full plan.
