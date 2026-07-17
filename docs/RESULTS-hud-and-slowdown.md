# Results: in-game HUD + slowdown (2026-07-16/17)

Consolidated record of the two problems from [`NEXT-SESSION-hud-and-slowdown.md`](NEXT-SESSION-hud-and-slowdown.md):
what was wrong, the root causes, the fixes, and how to reproduce/verify. Slowdown detail lives in
[`SLOWDOWN-investigation.md`](SLOWDOWN-investigation.md); this is the summary + the HUD solution.

Repos touched: **dx8wasm** (the d3d8→WebGL backend), **GeneralsX fork** `wasm-build` (engine), and
**generals-dx8wasm** (integration + docs).

---

## 1. In-game HUD invisible — FIXED

**Symptom:** in a wasm skirmish the entire command bar / HUD (radar, buttons, portraits, money) was
invisible in-game, while the 3D terrain rendered fine. The menu path looked fine.

**Root cause:** the d3d8webgl backend **ignored D3D8's `SetIndices` BaseVertexIndex** (2nd arg — it was
hardcoded to 0). The 2D UI (`Render2DClass`, and everything via `W3DDisplay::drawImage`) draws from a
shared **dynamic vertex-buffer ring**: each batch's verts are written at a running offset and the engine
points the draw at them via that BaseVertexIndex, which D3D adds to every index. Hardcoding 0 made the GPU
fetch from the ring's start — stale world-space data from a prior 3D mesh batch (~2040 in a 1024-wide NDC
space) — so the HUD quads landed far outside the clip volume and were culled. 3D terrain uses **static**
VBs (base 0), so it was unaffected — which is why it looked "2D-only" throughout.

**Fix** (dx8wasm `runtime/d3d8webgl/device.cpp`, commit **`e90b572`**): store the base in `SetIndices` and
apply it in `DrawIndexedPrimitive` by offsetting every vertex-attribute pointer by
`baseVertexIndex * stride` (WebGL2/GLES3 has no `glDrawElementsBaseVertex`); indices stay 0-based as the
engine wrote them.

**How it was found:** tagged `fprintf(stderr,"[… warn]")` probes in `device.cpp`, flushed at frame
boundaries, reading the *exact* drawn vertex range in `DrawIndexedPrimitive` (`MinIndex`/`NumVerts`, not
the whole reused ring). The decisive probe compared position at offset 0 vs at `baseVertexIndex`:
`pos@0 = x[190,200]` (garbage) vs `pos@base = x[0.11,0.23] y[-0.96,-0.81]` (clean NDC) → smoking gun. All
prior-session suspects (viewport propagation, Y-flip, colorWrite, depth, batch flush) were disproven by
the probes — every GL state was correct; only the vertex fetch offset was wrong.

**Verify:** `EDGE=r EDGE_MS=12000 MAP='Maps\Alpine Assault.map' WAIT=45000 node scratch-capture.mjs` — the
command bar renders at the bottom (radar, build buttons, portrait, money, structure view, stars).

---

## 2. Progressive slowdown / stutter during play — root-caused; one fix shipped

Full detail: [`SLOWDOWN-investigation.md`](SLOWDOWN-investigation.md). Summary:

**Why it was invisible headlessly:** SwiftShader (software GL) makes the render-inclusive frame
render-bound (~38 ms, flat), masking CPU growth in wall-clock. The fix was to time
`TheGameLogic->UPDATE()` in isolation.

**Breakdown (~500 units, headless):**

| phase | cost | frequency | nature |
|---|---|---|---|
| `sleepy` (per-object updates) | ~2.5 ms | every frame | linear in unit count; **by design** (inherent) |
| `crc` (full-object checksum) | ~2.2 ms | every 100 fr | O(objects); **periodic stutter — FIXED below** |
| `partition` (collision) | ~0.4 ms idle | every frame | **density-driven** (spikes when units bunch) |
| ai / build / other | <0.4 ms | every frame | negligible |

### Solution: widen the CRC recalc cadence — FIXED (GeneralsX fork `a74b92e4b`)

`getCRC(CRC_RECALC)` walks **all objects** to produce a checksum for replay-determinism verification. It's
**read-only** over game state (uses `XferCRC`/`xferSnapshot`), so changing its frequency cannot affect
gameplay. A skirmish is classified **multiplayer** for replay recording, so it fires via `generateForMP`
(`getCRCInterval()`, every 100 frames) — not `generateForSolo`. Widened the wasm cadence **6× (100 → 600
frames, ~20 s @30 fps)** at the modulo in `GameLogic::update` (the `getCRCInterval()` setter clamps ≤100,
so the widen is done at the comparison, not the value).

- **Measured:** the ~2 ms CRC hitch now occurs every 600 frames instead of 100 (`crc=0.00 ms` on all
  intervening frames) → **6× fewer stutters**, clean frame time in between. Per-hitch magnitude unchanged
  (O(objects)); this cuts stutter *frequency*, not average FPS.
- **Safe:** `#ifdef __EMSCRIPTEN__` (non-emscripten unchanged); the browser port has no live network peer
  and doesn't play back replays, so this CRC only ever served verification. Reversible: factor `6 → 1`.

### Not fixed (inherent / needs more work)
- **`sleepy`** per-object update cost is linear in unit count and by design (the sleep mechanism already
  works — only ~11% of update modules run per frame; the residual is per-unit `AIUpdate` idle target-scan).
  Reducing it means changing gameplay (scan cadence), so left alone.
- **Collision** cost is density-driven; only significant when units bunch (combat/chokepoints).

---

## 3. Tooling built (reusable)

- **`dx8wasm/web-runtime/scratch-capture.mjs`** — headless Playwright + Chromium/SwiftShader capture
  (screenshots + console). Env: `MAP`, `WAIT`, `OUT`, `EDGE`/`EDGE_MS` (camera edge-scroll), `EXTRA`
  (extra engine flags), `ENG` (engine repo path). Committed to dx8wasm (`7bb4b41`, SPDX `8e0f16a`).
- **`-stress` mode** (GeneralsX fork) — makes the `-file` skirmish a headless perf-repro: spawns a growing
  army (both sides, forced hostile) near the local CC, cranks the opponent to Brutal AI + 500k cash, and
  prints gated per-frame/per-phase profiling. Run: `EXTRA='-stress' … node scratch-capture.mjs`; grep
  `[PERF warn]`. All logging/spawning is gated on `-stress` (normal runs unchanged). The CRC fix itself is
  **not** gated — it's a real improvement for every wasm game.
- **Build guard:** `scripts/build-engine.sh` can print success on a failed compile; verify with
  `grep -nE " error:" /tmp/b.log | grep -vi "FATAL ERROR"` **and** a fresh exe timestamp on
  `build/wasm-engine/GeneralsMD/GeneralsXZH.js`.

## 4. AI opponent doesn't build — investigated; two-layer root cause

The `-file` skirmish opponent gets a Command Center but never builds/fights. Root cause is **two layers**:

- **Layer 1 — FIXED (fork `87533abd9`):** the opponent was created as a plain `AIPlayer` (solo/scripted),
  not a skirmish AI, so `isSkirmishAIPlayer()==false` and it has no base-building brain. The bare `-file`
  launch has no skirmish UI, so nothing sets the skirmish flag. Fix: set AIData's **`ForceSkirmishAI`** in
  the `-file` bootstrap (`GameEngine.cpp`) — its exact documented purpose ("…until the skirmish ui is
  done"). Verified: `skAI` flips 0→1, opponent is now an `AISkirmishPlayer`.
- **Layer 2 — NOT fixed; root-caused to one exact operation.** Even as an `AISkirmishPlayer` it builds
  nothing: it constructs by iterating **`m_player->getBuildList()`** (`AISkirmishPlayer.cpp:110`), which is
  **empty**. Traced the whole chain:
  - `startNewGame` loads the map (`TheTerrainLogic->loadMap`, GameLogic.cpp:1389) → `TheSidesList` holds
    the map's sides **with build lists**.
  - `TheSidesList->prepareForMP_or_Skirmish()` (GameLogic.cpp:1412) **saves** those map sides into
    `m_skirmishSides[]` (build lists intact) and resets the active sides so the game-slot players can be
    added.
  - `Player::initFromDict` skirmish qualification (`Player.cpp:867-905`) matches the player to its saved
    skirmish side (`getSkirmishSideInfo(skirmishNdx)`) and **copies the scripts**
    (`getScriptList()->duplicateAndQualify` → `getSideInfo(getPlayerIndex())->setScriptList`) — **but never
    copies the build list.**
  - `PlayerList::newGame` (PlayerList.cpp:179) then assigns `p->setBuildList(getSideInfo(i)->getBuildList())`
    from the *active* side, whose build list is empty → AI has nothing to build.

  Verified: with the harness spawner off, the skirmish-AI player's object count stays flat.
  **The fix** is to mirror the script-copy at `Player.cpp:905` for the build list: transfer/duplicate
  `getSkirmishSideInfo(skirmishNdx)->getBuildList()` onto `getSideInfo(getPlayerIndex())` so PlayerList:179
  picks it up. Nuances to handle: `SidesInfo` has no `setBuildList` (use `addToBuildList` per entry, or add a
  setter; `BuildListInfo::duplicate()` exists — confirm node-vs-chain semantics), and build-list positions
  likely need qualification by `m_mpStartIndex` (as the scripts do) so each AI base lands at the right start
  position. Needs a couple of test iterations to verify base placement.

Until layer 2 lands, autonomous AI battles don't happen headless. The `-stress` harness works around this
by spawning both sides directly.

## 5. Other open issues
- **Scripted combat needs attack orders:** order-less spawned units don't auto-engage even when forced
  mutual `ENEMIES` (object count stays monotonic, no deaths); true combat profiling (weapons/projectiles/
  death + collision under load) needs `AIUpdateInterface::aiDoCommand` attack-move wiring.

## Commits
- dx8wasm: `e90b572` (HUD/BaseVertexIndex), `7bb4b41`+`8e0f16a` (capture harness).
- GeneralsX fork `wasm-build`: `f539e737f`, `656dad651`, `317c5286d`, `ebf8aa097`, `c5857c6ba` (harness +
  profilers), `a74b92e4b` (CRC fix).
- generals-dx8wasm: doc + submodule bumps through `3e53042`.
