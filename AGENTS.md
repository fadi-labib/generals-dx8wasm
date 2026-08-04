# AGENTS.md — generals-dx8wasm

Integration project: **C&C Generals: Zero Hour in the browser via the clean-room
[dx8wasm](../dx8wasm) SDK.** Read [`PLAN.md`](PLAN.md) and [`docs/STATUS.md`](docs/STATUS.md) first.

## Orientation
- **Build the game**: `scripts/build-engine.sh z_generals` (the full GeneralsX ZH engine under
  Emscripten). `bash scripts/build.sh` builds the standalone `bringup/` harness.
- **Run the game**: `node scripts/serve-game.mjs` → open the printed URL (needs the retail `.big`
  data bundled once via `scripts/pack-assets.sh`; never committed). `node scripts/serve.mjs` runs the
  bring-up harness instead.
- **Layout**: `engine/GeneralsX/` (the GeneralsX engine submodule, `wasm-build` branch — the actual
  game tree), `web-mp/` (multiplayer JS bridge + signaling broker), `bringup/` (the standalone SDK
  harness), `cmake/`, `docs/`, `scripts/`, `PLAN.md`.
- **Picking this up cold**: [`docs/HANDOVER-2026-08-04.md`](docs/HANDOVER-2026-08-04.md) — state,
  build/verify commands, the traps that have already cost time, and **§7, the ordered plan for what
  to do next**. Start there. Then [`docs/OPEN-ITEMS.md`](docs/OPEN-ITEMS.md), which is the authority
  on *what is left* (close items in the same commit that fixes them — it has drifted otherwise).
- **Writing a capture harness?** Read §2.0 of that handover first. Four oracles were tried for one
  event and three lied, one of them by *passing* a run it should have failed.
- **Needs a human** (phone, eyes, ears, a second player):
  [`docs/MANUAL-TESTS.md`](docs/MANUAL-TESTS.md).
- **Subsystem docs**: [`docs/STATUS.md`](docs/STATUS.md) (current state),
  [`docs/TELEMETRY.md`](docs/TELEMETRY.md) (how to get numbers out, and why timing read out of
  telemetry lies while record *contents* do not),
  [`docs/MULTIPLAYER.md`](docs/MULTIPLAYER.md), [`docs/VIDEO.md`](docs/VIDEO.md), and the dated
  `docs/RESULTS-*.md` session records.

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

## Current state
The full engine is wired and runs: boots to the shell menu, plays skirmish vs. AI, a
2-player WebRTC **multiplayer** LAN match, audio, and **Bink video** cinematics. See
[`docs/STATUS.md`](docs/STATUS.md). Remaining work is polish: the BYO-assets client
loader (assets are a server bundle today), self-hosted TURN, and expanding dx8wasm
coverage as new gaps surface.
