# Next four sub-projects — sequencing and gates

Approved 2026-07-29: do all four, in order. This is the **program** doc — it fixes the order,
the reason for it, and the gate that must pass before moving on. Each item gets its own plan or
investigation doc, written just-in-time, because two of the four depend on findings that do not
exist yet. A single up-front plan for all four would be placeholders, which is a plan failure.

Source of truth for what is open: [`docs/OPEN-ITEMS.md`](../../OPEN-ITEMS.md).

---

## Why this order

1 unblocks the verification of 2, 3 and 4, so it goes first even though it is the least
user-visible. 2 is the prerequisite for mobile (not a parallel track — the wasm heap must exceed
the preloaded assets, so mobile is blocked on asset size, never on input). 3 is the last MP
unknown. 4 is polish on something already playable.

| # | Item | Kind | Why here |
|---|---|---|---|
| 1 | Break the input wall | debugging → small fix | Every remaining ⚠️ menu item is blocked on it; unblocks 2's UI checks and 3's lobby flow |
| 2 | Shrink the 2 GB bundle | experiment → design → build | Biggest user-visible win; sole route to mobile |
| 3 | Live 3–4 player match | harness | Transport proven; the GUI above it is unexercised |
| 4 | Late-game performance | profile → optimise | Playable already; lowest risk if deferred |

---

## 1. Break the input wall

**Problem.** Synthetic CDP mouse events make shell buttons *highlight* but never *activate*.
Consequence: Options, Save/Load, Replay, map select and the MP lobby cannot be driven headlessly,
so they sit permanently at "needs a human in a live tab". Every launch flag added so far
(`-campaign`, `-aidifficulty`, `-skirmishonly`) and yesterday's `Options.ini` seeding are
per-instance workarounds for this one wall.

**Leading hypothesis.** Hover works, so DOM→SDL delivery is fine and only activation fails. The
engine's GUI likely needs press and release in *separate* frames, and CDP delivers both before
the next tick. Cheap to test: dispatch `mousePressed`, wait ≥2 frames, then `mouseReleased`.

**Approach.** superpowers:systematic-debugging — instrument what the engine actually receives
(SDL3Mouse event queue → `TheMouse` → window manager) before proposing any fix. Do not add a
bridge until the real cause is known; a debug-only input bridge is the *fallback* if the event
path turns out to be structurally unfixable, not the first move.

**Gate.** A headless run clicks Main Menu → Options, changes a setting, and returns to the menu,
asserted from a capture — no human involved. Findings recorded in
`docs/INPUT-WALL-wasm.md`; plan (if the fix needs one) in `plans/`.

## 2. Shrink the 2 GB bundle

**Problem.** `assets.data` is ~2.0 GB, and it is uncompressed *encodings*, not features:
`.wav` 817.9 MB and `.tga` 253.3 MB are the levers; `.dds`/`.mp3` are already compressed.
Stripping campaign or videos saves essentially nothing. Measured dead ends — do not retry: gzip
on WAV-heavy archives is only 1.12×, and compiling features out is bounded at ~100–300 KB
gzipped against a 3.1 MB engine.

**Step 2a — the decisive experiment, before any tooling.** Transcode one audio archive to MP3
*keeping the original filenames* (FFmpeg content-sniffs, so a `.wav`-named MP3 may just play),
boot a skirmish, listen. This settles whether the 720 MB is available at all.

**Step 2b — design fork, needs a decision.** Either keep filenames and swap payloads, or add an
extension fallback in the loaders. `.ini` and `.w3d` files reference asset names, so this is not
a free choice. superpowers:brainstorming before the plan.

**Step 2c — build** the repacker (WAV→MP3, TGA→DDS) per that plan.

**Gate.** A repacked bundle boots a skirmish with audio and correct textures, and the bundle is
measurably ~1.2 GB. Then re-test `GX_HEAP_MB` at a phone-plausible size.

## 3. Live 3–4 player match

**Problem.** `mp-mesh-n.mjs` proves the transport (26/26: mesh formation, broadcast, every
joiner↔joiner pair, drop/rejoin) and it found the phantom-peer bug. What is unproven is driving
four instances through the real lobby GUI into a running match.

**Depends on 1** for clicking the lobby, and benefits from 2 (four instances at 3.5 GB each does
not fit in 30 GB of RAM; a reduced `GX_HEAP_MB` or smaller bundle makes it feasible).

**Gate.** Four headless instances reach an in-game match with a synchronised clock, captured.

## 4. Late-game performance

**Problem.** Per-frame logic scales with unit count (~2 ms → ~6 ms in the `-stress` repro). Real
on GPU, render-masked under SwiftShader. Profile before optimising — the earlier session already
found the CRC cadence and per-unit collision cost (~11 µs), so start from those numbers rather
than re-deriving them.

**Gate.** A measured before/after on the `-stress` harness at a fixed unit count.

---

## Standing rules for the whole program

- Commit after each small change; author `Fadi Labib <github@fadilabib.com>`, never an AI
  co-author line.
- Verify on a **real GPU** (`CAPGPU=1 scripts/cap-shot.mjs`) — SwiftShader has hidden render
  bugs here before, and it masks the perf work in item 4 entirely.
- Assert the change reached the shipped artifact, not just that it compiled: the engine build
  **generates** `dx8wasm_platform_seam.cpp` from `cmake/dx8.cmake` and does **not** compile
  `dx8wasm/runtime/platform/platform_sdl3.cpp`.
- Update `docs/OPEN-ITEMS.md` as items close; it is the single source of truth for what is left.
