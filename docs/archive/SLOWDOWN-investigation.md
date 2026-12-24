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

## `sleepy` deep-dive (done)

The sleep mechanism **works**: each `UpdateModule::update()` returns a sleep interval and is
re-scheduled, so most modules don't run every frame. At 521 objects only **~949 of 8,359** update
modules run per frame (~11%). But the executed count still grows linearly with unit count
(~306 @301 objs → ~949 @521 objs) — each idle unit runs ~1–3 modules/frame, dominated by its
**`AIUpdate` idle target-scan** (alert units periodically look for enemies) plus physics settle.
That residual is the inherent linear floor. Cutting it means reducing target-scan cadence, which
changes gameplay (slower auto-acquire) — not a safe free optimization. So the `sleepy` cost is
"working as designed"; it's just fundamentally O(units).

## Game speed / how to control it

- **Logic simulation rate is fixed at 30 ticks/sec** (`LOGICFRAMES_PER_SECOND = WWSyncPerSecond = 30`,
  `GameCommon.h`/`WWCommon.h`). All game balance/timing is built around 30 Hz.
- **Game speed = "logic time scale"** (`FramePacer::setLogicTimeScaleFps`, default 30 = 1×; enabled by
  default via a GeneralsX tweak that decouples tick rate from render FPS). Ratio to 30 is the speed
  multiplier (60 = 2×, 90 = 3×). In-game hotkeys: `MSG_META_INCREASE/DECREASE_LOGIC_TIME_SCALE`
  (step 5 fps; min 30 release / 5 debug). There's also `m_TiVOFastMode` (a client fast-forward toggle).
- **Hard cap: logic can't advance faster than the render FPS** — `getActualLogicTimeScaleOverFpsRatio =
  min(1.0, scale/updateFps)`. So raising the scale only helps up to the render rate.
- **Headless implication:** SwiftShader renders ~26 fps, so headless sim is render-capped at ~0.87×
  regardless of scale. To run the sim *faster* headless (e.g. to build a stress army in seconds, and to
  get render-free logic timing), use the engine's **`-headless`** flag (no graphics/audio → logic
  unbounded by render) — but it produces no canvas/screenshot, so it's perf-only, not for visual capture.

## Periodic stutter = CRC recalculation (the optimizable one)

The other periodic cost is **`getCRC(CRC_RECALC)`** in `GameLogic::update` — a full checksum over
**all objects**, run every **`REPLAY_CRC_INTERVAL` = 100 logic frames** (~3.3 s) for replay-determinism
recording. Measured **~2.0–2.75 ms** at 400–560 objects and **rising with object count**. This is the
periodic hitch felt "during play" as the game accumulates units.

Unlike `sleepy` (inherent) and collision (density), **this is tunable**: for a solo skirmish that is not
being replayed/verified, the interval could be widened or the recalc skipped. (Was initially hidden as an
`other`-phase spike that only appeared every 600 frames — a sampling alias between the 120-frame probe
and the 100-frame CRC; timing the CRC block directly confirmed it.)

## Full per-frame logic breakdown (~500 units, headless)

| phase       | cost            | frequency    | nature |
|-------------|-----------------|--------------|--------|
| `sleepy`    | ~2.5 ms         | every frame  | per-object updates; **linear, by design** |
| `crc`       | ~2.2 ms         | every 100 fr | O(objects) checksum; **periodic hitch, optimizable** |
| `partition` | ~0.4 ms (idle)  | every frame  | collision; **density-driven** (spikes when units bunch) |
| `ai`/`build`/`other` | <0.4 ms | every frame  | negligible |

## Scripted-combat status (Lead 2)

Attempted to profile collision under a real battle by spawning both sides intermixed and forcing mutual
`ENEMIES`. **Units still don't auto-engage** (object count grows monotonically, no deaths) — order-less
spawned units need explicit **attack orders** (`AIUpdateInterface::aiDoCommand`, attack-move) to fight;
hostility alone isn't enough. The autonomous skirmish AI can't be used either: the opponent's Command
Center places, but the player is **not** a functioning skirmish AI (`isSkirmishAIPlayer()==false`) and
builds nothing — a deeper bootstrap bug. So true-combat collision profiling remains TODO (needs attack-order
wiring or a skirmish-AI fix). The collision *cost model* (density-driven) is nonetheless established.

## CRC optimization — DONE (fork `a74b92e4b`)

Widened the wasm CRC cadence **6× (100 → 600 frames, ~20s @30fps)**. Subtlety found while implementing:
a skirmish is classified **multiplayer** for replay recording, so CRC fires via `generateForMP`
(`getCRCInterval()`, every 100) — **not** `generateForSolo`; the first attempt (solo branch) was a no-op.
Widened `generateForMP` for `__EMSCRIPTEN__` (and the solo branch too, for completeness). Safe: the CRC is
a read-only checksum with no gameplay effect; the browser port has no live network peer and doesn't play
back replays, so it only ever served replay verification. `getCRCInterval()`'s setter clamps ≤100, so the
widening is done at the modulo, not via the game-info value; MP is unchanged for non-emscripten builds.

**Measured** (`-stress`, ~500 units): the ~2ms CRC hitch now occurs every 600 frames instead of every 100
(`crc=0.00ms` on all intervening frames) → **6× fewer stutters**, clean frame time in between. Per-hitch
magnitude is unchanged (still O(objects)); this reduces stutter *frequency*, not average FPS. Reversible:
change the factor 6→1 to restore stock cadence.

## Remaining leads

- **Attack-order wiring** to get real combat, then profile weapon/projectile/death + collision under load.
- **Skirmish-AI activation** bug (opponent doesn't build) — would enable autonomous AI battles headless.
- Baseline empty-map frame is ~38 ms headless (SwiftShader) — measure logic, not wall-clock (or `-headless`).

Instrumentation lives behind `-stress` in `GameLogic::update`, `PartitionManager::update`, and
`wasm_engine_frame`/`wasm_stress_spawn` (GameEngine.cpp).
