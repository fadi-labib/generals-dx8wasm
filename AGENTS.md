# AGENTS.md — generals-dx8wasm

Integration project: **C&C Generals: Zero Hour in the browser via the clean-room
[dx8wasm](../dx8wasm) SDK.** Read [`PLAN.md`](PLAN.md) and [`docs/STATUS.md`](docs/STATUS.md) first.

## Orientation
- **Build**: `bash scripts/build.sh` (needs an activated Emscripten SDK + the dx8wasm sibling checkout).
- **Run**: `node scripts/serve.mjs` → http://127.0.0.1:8090 · `--shot out.png` for a headless screenshot.
- **Layout**: `bringup/` (the harness), `cmake/dx8-seam.cmake` (the backend-binding seam, not yet active), `docs/`, `scripts/`, `PLAN.md`.

## The one idea
Generals routes all D3D8 through `DX8Wrapper` (`dx8wrapper.cpp`) → `Direct3DCreate8`
at one swap point. Every platform substitutes a backend there. **We substitute
dx8wasm.** The bulk of the work is *expanding dx8wasm* (in the sibling repo) to
Generals' full D3D8 surface, driven by its coverage layer; this repo is the
integration wiring + the game tree.

## Rules
- **Clean-room.** `fbraz3/GeneralsX` is the human-authored base. The
  `../Generals-Mac-iOS-iPad` and `../Generals-WebAssembly` ports are BOTH
  AI-generated, third-party GPL forks — behavioral references only: study the
  *approach*, **never extract** their `d3d8webgl`/CompatLib code. The game tree
  itself is EA GPL via GeneralsX.
- **Most graphics/compat work belongs in dx8wasm**, tested by its pixel smokes,
  not here. Keep dx8wasm a clean reusable SDK.
- **Coverage-driven**: run, watch `dx8wasm_set_unhandled_callback` + link errors,
  fill the gap (usually in dx8wasm), repeat.
- SPDX header on sources; commit author `Fadi Labib <github@fadilabib.com>`, no AI co-author.

## Next concrete step
Wire the Generals tree (docs/STATUS.md step 1) and shake out the header
reconciliation with a `dx8wrapper.cpp`-only compile before the full engine link.
