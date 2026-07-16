# Next Session Plan — In-game HUD + slowdown

Two open bugs after the 2026-07-16 terrain fix. Both reproduce headlessly. Full background is in
the agent memory (`generals-hud-missing`, `generals-dx8wasm-capture-harness`,
`generals-dx8wasm-ingame` → "CURRENT STATUS 2026-07-16"). Do the HUD first — it's user-facing and
better understood.

## Setup / gotchas (read once)

- **Capture:** `cd dx8wasm/web-runtime && OUT=/tmp/x.png EDGE=r EDGE_MS=12000 MAP='Maps\Alpine Assault.map' WAIT=45000 node scratch-capture.mjs` — the `-file` skirmish boots the camera at the map corner, so `EDGE=r` scrolls into the map. Brighten dark shots: `convert IN -evaluate multiply 4 OUT`.
- **Build, guarded** (the script has printed "BUILD OK" on a failed compile → stale binary):
  ```
  cd generals-dx8wasm && scripts/build-engine.sh GeneralsXZH.js > /tmp/b.log 2>&1; \
    grep -qiE "FAILED|error:" /tmp/b.log && echo FAILED || echo OK
  ```
  ~3-4 min. dx8wasm `runtime/d3d8webgl/*.cpp` compiles as part of this build (via `-DDX8WASM_DIR`).
- **Diagnostics:** tag `fprintf(stderr, "[TAG warn] …")` — the tag must contain `warn`/`error`/`fail`
  or serve-game.mjs's console throttle drops it.
- **Two-copies trap:** engine has Generals/ vs GeneralsMD/ vs Core/ copies + `#if 0` dead blocks.
  The wasm build is **GeneralsMD (ZH)** falling back to Core. Confirm your edit is in the compiled
  copy (grep the build log for the `.o` path) before trusting a null result.

---

## Priority 1 — HUD invisible in-game

**Known (verified, clean builds):** ControlBar window is created, visible, correctly positioned
(`pos=(0,532) 1022x234`). `W3DDisplay::drawImage` runs ~567×/frame with correct coords + real
textures. But the quads never become visible pixels. **Non-batching was TESTED and did NOT fix it**
→ it is NOT a batch/flush bug; the 2D draw output itself is invisible in-game. The menu path works.

The 2D UI (`render2d.cpp` `Render2DClass::Render`, GeneralsMD copy) draws with: full-screen
`Set_Viewport`, identity world/view/proj, **XYZ vertices already in NDC** (not RHW), alpha-blend +
`PASS_ALWAYS` depth shader. Something in that state doesn't land on the GL side in-game.

**Steps:**
1. Instrument `bind_pipeline` (dx8wasm `device.cpp`) to log, for the 2D draws (non-RHW, small vertex
   count, identity-ish MVP), the actual: GL viewport, world/view/proj uniforms, depth-test enable,
   blend func, program key. Confirm the 2D draws even REACH `bind_pipeline` in-game (last session
   never confirmed this for the non-batched path — the `Render2DClass::Render` entry log showed 0,
   but that was the batched build; re-check with a live draw counter).
2. Compare that state **menu (works) vs in-game (fails)** — the delta is the bug. Prime suspect: the
   in-game 3D tactical view sets a **partial viewport + this session's Y-flip** (device.cpp:770), and
   the UI's full-screen `Set_Viewport` isn't propagating to `viewport` before the 2D draw → HUD
   mapped/clipped to nothing. Verify `DX8Wrapper::Set_Viewport` → device `SetViewport` → our
   `viewport` actually updates (and isn't deferred/overwritten).
3. Secondary suspects if viewport is fine: identity MVP not applied (2D verts left in NDC but shader
   multiplies by a stale 3D matrix), or blend/depth state from the 3D pass bleeding in.
4. Once root-caused, fix in the backend (viewport/state handling) or the 2D path; verify the command
   bar appears in a headless capture (`EDGE=r`, look at y≥532 bottom strip — it's black when broken).

## Priority 2 — Slowdown during play

**Known:** progressive slowdown; **NOT memory** (user confirmed Chrome memory isn't growing → the
batch-accumulation theory is dead). So it's **CPU-bound per-frame work that grows with game state.**

**Steps:**
1. Profile: Chrome DevTools performance capture in the real browser (or a headless frame-time log —
   add a per-frame `performance.now()` delta in the JS loop / `wasm_engine_frame`) to see whether
   frame time grows linearly (accumulation) or steps (events), and what dominates.
2. Usual RTS suspects that grow over time: unit/particle/corpse count, pathfinding grid work, the
   shroud update now running every frame (post-CopyRights-fix), projected-shadow / render-target
   passes. Bisect by disabling subsystems (`m_useShadowVolumes`, particles, shroud) and measuring.
3. Cross-check against native/fork behavior if it can be run — if the fork slows the same way it's
   engine logic, not our backend.

---

Ship each fix the same way as the terrain fix: root-cause with a probe, apply the minimal fix,
verify headless, commit (author `Fadi Labib <github@fadilabib.com>`, no AI co-author), push.
