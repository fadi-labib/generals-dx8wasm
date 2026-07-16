# In-game slowdown — investigation & findings

Status (2026-07-16): **reproduced headlessly and root-caused to per-frame logic
scaling with unit count.** No engine "hotspot bug" — the cost is inherent + density-driven.

## TL;DR

The progressive slowdown "during play" is **per-frame game-logic work that grows with the
number of units**, dominated by:

1. **Per-object updates (`sleepy` phase)** — each unit runs its update modules
   (AIUpdate, physics, etc.) every logic frame. **Linear** in unit count (~11 µs/unit here).
   This is the unavoidable floor.
2. **Collision resolution (`PartitionManager::processContactList`)** — **density-driven**:
   negligible for a dispersed army (~0.05 ms), but climbs fast when units bunch up
   (combat, chokepoints, move orders converging). ~2 ms with a tight 400-unit cluster.

`TheAI`, `BuildAssistant`, shroud, and cell remapping stay negligible.

There is **no periodic partition rebuild bug** — the 20–35 ms "spikes" seen mid-investigation
were an artifact of the stress harness dropping overlapping units in batches (see below).

## Why it wasn't visible before

Headless runs use **SwiftShader (software GL)**, so the render-inclusive frame time is
**render-bound at ~38 ms and flat** regardless of unit count — it *masks* the logic growth.
The fix was to time `TheGameLogic->UPDATE()` in isolation. On a real GPU (render ~2–3 ms),
the 5–7 ms of logic (and more in real combat) is what the player feels.

## How to reproduce

```
# build
cd generals-dx8wasm && scripts/build-engine.sh GeneralsXZH.js

# capture with the stress skirmish (Brutal AI + 500k cash + a growing local army)
cd ../dx8wasm/web-runtime
EXTRA='-stress' MAP='Maps\Alpine Assault.map' WAIT=130000 node scratch-capture.mjs

# read the gated perf logs
grep '\[PERF warn\] frame'         /tmp/gx-console.log   # frame avg vs isolated logic ms vs objects
grep '\[PERF warn\] logic-phases'  /tmp/gx-console.log   # sleepy / ai / build / partition split
grep '\[PERF warn\] partition:'    /tmp/gx-console.log   # dirtyLoop / contacts / shroud / dirtyModules
```

The `-stress` flag (GeneralsX fork) makes the wasm `-file` skirmish spawn a growing army for
the **local** player (the AI/non-local player gets no starting units in this port — a separate
bug), and all the `[PERF warn]` logging is gated on it (silent in normal runs).

## Measured trend (Alpine Assault, dispersed 400-unit army)

| objects | frame avg (render-bound) | logic total | sleepy | partition | contacts |
|--------:|-------------------------:|------------:|-------:|----------:|---------:|
| 222     | ~38 ms                   | ~2.0 ms     | ~1.6   | ~0.1      | ~0.05    |
| 400     | ~38 ms                   | ~3.5 ms     | ~2.5   | ~0.5      | ~0.06    |
| 580     | ~38 ms                   | ~4.6 ms     | ~3.4   | ~0.8      | ~0.07    |

Tight-cluster spawn (overlapping units) instead pushed `contacts` to ~2 ms and `dirtyModules`
to ~199 — the density effect.

## The "spikes" were a harness artifact

Early runs showed periodic 20–35 ms spikes in the partition `dirtyLoop`. They landed exactly on
**spawn frames**: the spawner injected 20 units per batch into an already-crowded cluster, so each
new unit overlapped dozens of neighbors and triggered a one-frame collision-setup burst. Dispersing
the spawn (48-unit spacing) removed them. Heap was fixed at 2048 MB throughout, so it was not
heap-growth/GC. Lesson: validate the reproduction before trusting a hotspot.

## Next optimization leads (not yet done)

- **`sleepy` (biggest, linear):** are idle units updating more often than needed? Sleepy modules
  return a sleep interval; verify idle units actually sleep long rather than running every frame.
- **Collision (`processContactList`), when bunched:** the real-combat cost. Worth profiling with an
  actual battle (needs the AI-start-units bug fixed, or scripted combat) rather than idle units.
- Baseline empty-map frame is ~38 ms headless (SwiftShader) — not representative; measure logic, not
  wall-clock, headlessly.

Instrumentation lives behind `-stress` in `GameLogic::update`, `PartitionManager::update`, and
`wasm_engine_frame`/`wasm_stress_spawn` (GameEngine.cpp).
