<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Closed items — moved out of OPEN-ITEMS.md

Sections that are fully resolved, moved here on 2026-11-15 so that
[`OPEN-ITEMS.md`](OPEN-ITEMS.md) lists only what is still open. Section numbers are
unchanged, so a `§1d`-style reference anywhere in the docs still names the same text.
Content is verbatim; relative links resolve because both files live in `docs/`.

---

## 0. Recently resolved (context — remove once stale)

- ✅ **Detail = High blanked the whole UI on the next boot** (found by user play-testing
  2026-07-28, root-caused and fixed the same session). Setting Detail to High in Options and
  reloading came back to an animating 3D backdrop with **no menu at all** — no buttons, no
  logo, no FPS text, not even the pillarbox frame. Root cause was in **dx8wasm**, not the game:
  `IDirect3DDevice8::GetRenderState` was a stub that always reported `0`. Generals' stencil-shadow
  pass brackets itself with `GetRenderState(D3DRS_COLORWRITEENABLE, &old)` → `Set(…, 0)` →
  `Set(…, old)` (`W3DVolumetricShadow.cpp:3499`/`3618`), so the "restore" restored **zero** and
  colour writes stayed off for the rest of the frame. The 3D scene is drawn *before* the shadow
  pass and the entire 2D UI *after* it — hence backdrop yes, UI no. Each frame recovered because
  `DX8Wrapper::Pillarbox_End()` forces `COLORWRITEENABLE = 0xF` when compositing, which is why it
  read as "UI missing" rather than "black screen". Fixed by mirroring every `SetRenderState` value
  and answering `GetRenderState` from it (dx8wasm `runtime/d3d8webgl/device.cpp`, covered by
  `runtime/test/render_state_smoke.cpp` scene 4).
  - **Only reachable via High** because that is the one preset that sets `UseShadowVolumes=Yes`
    (`GameLOD.ini`); everything else High changes vs Medium is a particle cap and tank-track
    timings. And only reachable *at all* since `Options.ini` started persisting — the game writes
    `StaticGameLOD = Low` itself, so `applyStaticLODLevel` never ran with shadows on before.
  - **Lesson: a `Get*` stub that returns a plausible-looking `0` is worse than one that fails.**
    `CreateRenderTarget` returning `D3DERR_INVALIDCALL` gets noticed; a silent `0` gets *restored*.
    `GetTextureStageState` is still such a stub — no engine caller today, but the same trap.
  - **Method note:** reproduced headlessly with no menu clicking by seeding
    `/gxuser/Options.ini` through `Module.FS` and reloading — the setting *is* the whole input to
    the boot path, so the un-clickable menu was never actually needed to test it.
  - **Follow-up audit (2026-07-29): every other lying stub in dx8wasm was hunted down and fixed**
    upstream (dx8wasm `aeddc36..`, plan in `dx8wasm/docs/superpowers/plans/2026-07-29-honest-stubs.md`).
    The rule now documented in `dx8wasm/docs/SDK_REFERENCE.md` ("Stubs fail loudly"): a `Get*` for
    tracked state answers from it; anything unimplemented returns `D3DERR_INVALIDCALL`; capability
    queries derive from the same predicate the implementation enforces. What that turned up:
    - `CheckDeviceFormat`/`CheckDeviceType`/`CheckDeviceMultiSampleType`/`CheckDepthStencilMatch`
      returned `D3D_OK` for **everything**, and `dx8caps.cpp:717/749/793` builds WW3D's entire
      supported-format table from them — so the engine believed every texture format worked and
      only found out at upload. This is the machinery behind two already-shipped bugs (blocky
      textures, A4R4G4B4 alpha loss). Now answered from the texture path's own predicate.
    - `GetAdapterIdentifier` wrote nothing, so `DX8Caps` classified the GPU as an unknown card —
      part of why GameLOD settles on `Low` and the shadow path had never run.
    - `GetTextureStageState` was the identical `→ 0` defect, one call site from being live.
    - Unhandled *stage states* were silently dropped while render states were reported, so
      `CONFORMANCE.md` could not see that gap.
    - `dx8wasm_has_cap` denied stencil, which is fully implemented — the reverse lie.
    Verified no regression on a real GPU: menu (51 FPS) and an Alpine Assault skirmish (60 FPS,
    textured terrain, full HUD) both clean after rebuilding the Release engine.

- ✅ **The telemetry drop count is now published, so "zero records of X" gates can be honest**
  (2026-07-31). `dx8wasm_tel_dropped()` used to be read in exactly one place — its own unit
  test — and never reached the NDJSON stream, so any gate asserting *zero occurrences of some
  key* could not distinguish "it never happened" from "it happened and the record documenting
  it was itself dropped by the bounded ring". `dx8wasm_tel_pump()` now emits `tel.dropped` as
  a **delta per flush**, appended in the same flush as the records it drained and suppressed
  when zero (dx8wasm `36361a1`, `943357e`). `web-runtime/replay-determinism-test.mjs` asserts
  on it for real.
  - **Read absence carefully:** no `tel.dropped` record means "no drops **or** no producer
    ran at all". Silence must be corroborated by some other record arriving in the same
    capture — which is why the gates also assert record counts and `seq` contiguity.
  - The report is emitted through the same lossy channel it monitors, so the pump does not
    advance its bookmark until the append is known to have taken a slot. The accepted cost is
    a possible **duplicate** report (over-reporting loss, the safe direction), bounded by one
    prior flush's delta.
- ✅ **Persistent user data** — saved games, replays, `options.ini` and user maps now survive a
  reload. Root cause of *three* separate-looking backlog items: `getSaveDirectory()`,
  `getReplayDir()` and `UserPreferences` all derive from `getPath_UserData()`, which on wasm fell
  into the Linux XDG branch and landed in **MEMFS — RAM**. The engine was recording replays and
  writing saves correctly the whole time, into a filesystem that evaporates on reload. Fixed with
  an **IDBFS mount at `/gxuser`** (`web/user-data.js`) plus a flush at save/replay close.
  Verified by `web-runtime/user-data-test.mjs` (write → flush → reload → read back).
- ✅ **`Module.FS` was never exported** — found by the test above. Any page-side `Module.FS` call
  aborted with `'FS' was not exported`, which had also been silently breaking the **BYO-assets
  importer** (whose entire job is `FS.writeFile`). Fixed with `-sEXPORTED_RUNTIME_METHODS=FS`.
- ✅ **Phantom peers in multiplayer** — a player who closed their tab was never removed from the
  mesh, which stalls a lockstep match for everyone still playing. Invisible at 2 players, which is
  why "only 2p verified" hid it. Cause: an ICE-`disconnected` connection leaves its DataChannel
  `readyState === 'open'`, so the recovery check `_waitOpen` saw a stale `_open === true` and
  declared a dead peer recovered — after keepalive had already been stopped. Fixed with
  `GxRtcPeer.verifyAlive()` (real keepalive round-trip + restart liveness checking).
- ✅ **Menu dead ends hidden** — Online (GameSpy, dead since 2014) and WorldBuilder (`.exe` spawn)
  are hidden and their handlers swallow clicks. LAN ("Network") is untouched.
- ✅ **Audio** — confirmed working live (user, 2026-07-25). Active backend = **OpenAL + FFmpeg
  built-from-source** (`SDL3GameEngine::createAudioManager`, `SAGE_USE_OPENAL`; commit `bc71f769f`).
  The `MiniAudioManager.cpp:337` "FFmpeg decode deferred" comment is a **dormant unused backend** —
  not the compiled path. Do not re-investigate.
- ✅ Cursors (`.ico` decoder + authentic art), fonts (bilinear), map cache/backdrop (archive
  precedence). See `CURSORS-AND-FONTS-wasm.md`, `ARCHIVE-PRECEDENCE-wasm.md`.

---

## 0b. Frame cost: where the other 97% goes — **CLOSED 2026-08-07** ✅

> **Resolved.** `Unlock` now honours the locked range (`dx8wasm` `a17be3e`):
> `gl.buf_upload_ms` **22.75 → 0.375 ms** on ANGLE/OpenGL (−98.4%) and **5.25 → 0.379 ms** on
> ANGLE/Vulkan (−92.8%); bytes/frame 49.8 MB → 2.0 MB; menu FPS 37 → 58 on the slow backend.
> Measured *before* it was acted on, against a decision rule fixed in advance — see
> [RESULTS-2026-08-07-buffer-upload-ranges.md](RESULTS-2026-08-07-buffer-upload-ranges.md).
> `gl.buf_waste_ratio` now sits at 1.0 in every capture and is a standing regression detector.
>
> **Still open from this section:** no frame-matched pixel proof covers the new sub-range path (the
> pixel smokes lock whole buffers; the shell map animates so no two in-game captures share a
> camera), and `gl.draw_ms` roughly doubled on both backends for reasons not yet measured. Both are
> recorded in the results doc.

### Original entry (2026-08-06), kept as the record of what was believed


Chrome's ANGLE backend is worth **2.3×** on this port (30 → 71 FPS; `--use-angle=vulkan`), and the
game now detects and warns about the slow one (`web/gl-backend.js`). Full measurement, and the eight
hypotheses it eliminated: [RESULTS-2026-08-06-angle-backend.md](RESULTS-2026-08-06-angle-backend.md).

**What is still open is where the frame actually goes.** Instrumenting the device layer
(`dx8wasm` `c1611d6`) accounted for only ~1.0 ms of a 37 ms frame:

| per frame | ANGLE=opengl | ANGLE=vulkan |
|---|---|---|
| `frame.client` | 37.41 ms | 13.54 ms |
| `gl.draw_ms` | 0.79 | 0.75 |
| `gl.draws` | 264 | 275 |
| `gl.present_ms` | 0.21 (p50 0.01) | 0.16 (p50 0.01) |
| `gl.state_calls` | 748 | 794 |
| `frame.logic` | 0.56 | 0.60 |

Draw calls, the swap and the call *counts* are near-identical between a 27 FPS run and a 74 FPS run,
so the ~24 ms that is backend-sensitive is **cost per call in paths that are counted but not timed**:
the ~750 state changes (`SetRenderState`/`SetTexture`/`SetTextureStageState`/`SetTransform`) plus
texture and buffer uploads.

**ANSWERED 2026-08-07** (`dx8wasm` `17c30fd`). It is **buffer uploads**, and the frame now accounts
for itself:

| per frame | ANGLE=opengl | ANGLE=vulkan |
|---|---|---|
| `frame.client` | 31.51 ms | 11.23 ms |
| **`gl.buf_upload_ms`** | **27.71 (87.9%)** | **7.87 (70.1%)** |
| `gl.tex_upload_ms` | 1.10 | 0.55 |
| `gl.draw_ms` | 0.60 | 0.70 |
| `gl.state_ms` | 0.08 (0.3%) | 0.11 |
| `gl.present_ms` | 0.37 | 0.37 |
| buffer uploads/frame | 60.1 | 60.1 |
| **per buffer upload** | **461 µs** | **131 µs** |

Identical count, 3.5× the cost, and the upload delta *is* the frame delta. The state calls were the
standing hypothesis and are **0.3%** — wrong for the third time, which is why it was measured.

`GLBuffer::Unlock()` calls `glBufferData(target, cpu.size(), cpu.data(), GL_STATIC_DRAW)` — the whole
staging vector, every Unlock, 60× a frame, with a STATIC hint on something rewritten every frame. At
461 µs that is a **pipeline stall**, not transfer: the driver waits for the GPU to finish reading the
buffer before overwriting it. `Lock(off, size)` already knows the changed range and the code discards
it.

- [x] ~~usage hint~~ — **done** (`dx8wasm` `7755c29`): promote to `GL_DYNAMIC_DRAW` after the first
      upload. **1.5× on ANGLE/Vulkan** (11.23 → 7.70 ms, 89 → 130 fps); nothing on NVIDIA GL, which
      ignores the hint.
- [x] ~~orphan-then-write~~ — **tried, reverted, worse** (726 µs vs 462 on GL; 31.8 → 20.5 fps).
- [ ] **Honour the locked range** — `Lock(off, size)` receives it and `Unlock` discards it, uploading
      the whole staging vector every time. Correct per the D3D8 contract, but a genuine behaviour
      change rather than a hint, so run dx8wasm's pixel smokes against it.
- [ ] **NVIDIA GL's 460 µs stall is still unexplained.** It ignores the usage hint and got worse with
      orphaning, so it is not memory placement and not the discard signal. Each changes buffer semantics enough to want its own change
      with dx8wasm's pixel smokes run against it. **This is worth more than the browser flag:**
      `--use-angle=vulkan` rescues NVIDIA only, this is the cost every vendor pays — including the
      Mesa machines that were already "fast".
- [x] ~~Time the state-change and upload paths~~ — done, see above.
- [ ] **Why 67 buffer uploads per frame at all?** Nobody has looked at *what* the engine re-locks.
      If some of those are static geometry being needlessly respecified, removing them is free and
      helps every backend. Instrument by call site (`gl.uploads` is currently one number).
- [ ] **NVIDIA's OpenGL driver stalls ~460 µs per buffer upload and it is unexplained.** It ignores
      the `GL_DYNAMIC_DRAW` hint *and* got **worse** with textbook orphaning (726 µs), so it is
      neither memory placement nor the discard signal. Only affects players who never set
      `--use-angle=vulkan`, which `web/gl-backend.js` now warns about — so this is low priority
      unless the hint proves ineffective in the wild.
- [ ] **~1.7 ms per frame is unattributed**, and it is *stable across backends*, so it is probably
      game-side CPU (W3D scene walk / culling) rather than anything in the graphics layer. Would need
      a span inside `TheGameClient->UPDATE()` above the D3D8 boundary to confirm.
- [ ] **Still do NOT start batching or a WebGPU backend.** Both are falsified for this workload:
      draws are 1.9% of the frame (`AB-05`), and the cost is a per-upload stall that neither
      addresses. `dx8wasm`'s ROADMAP Phase 5 carries the same precondition.

---

## 0c. `CI_HEAVY=1` — **completed end to end for the first time** ✅ (2026-08-07)

**`ALL GREEN`, 381 checks, every gate** — on an RTX 4080 + i9-14900K with the full 22-archive
1.92 GB bundle and the retail folder. It had never run to completion before.

| | |
|---|---|
| `replay-determinism` | **0 mismatches over 3798 logic frames**, 7 real CRC comparisons, contiguous seq, no `tel.dropped` |
| `audio-decode` | **ran rather than skipping** — `maxRms=0.41851`, 63 of 64 sources non-silent |
| `opfs-archive` | 0 failures, with the repaired Pss oracle (`GT-07`) |
| `mp-lobby-n`, `lifecycle`, `user-data` | first execution since their paths were fixed (`HP-05`) |

**It took five attempts, and three of the four blockers were introduced this session** — an overlay
covering ACCEPT (`GT-05`), a telemetry flood (`AB-09`), and a rendering change committed without
running the rendering tests (`GT-08`). Only the check-box regression pre-dated it. Two *original*
blockers had already been cleared before anyone tried: the `curl` squatter guard, and 15 harnesses
that could not start on any machine but one (`HP-05`) — neither of which running it would have found,
because the first failure masks the second.

Remaining items below are what the completed run leaves open, not what blocks it.

- [x] ~~**QUARANTINED 2026-08-07 — `options-roundtrip-test`'s check-box assertion is a
      REGRESSION.**~~ — **UN-QUARANTINED 2026-08-08.** The assertion passed **4/4 consecutive
      runs** (one unflagged, three with `GX_REQUIRE_CHECKBOX=1` — the quarantine's own restore
      condition), so per its instruction the block deleted itself and the assertion is
      unconditional again. **The 08-07 failure's root cause was never established** — the defect
      stopped reproducing before it could be bisected. On record: the failures happened
      mid-CI_HEAVY under GPU contention with an unrecorded Chrome version; the same day boundary
      saw the uncapped-fps shift (88 → ~200,
      [RESULTS-2026-08-08-gpu-frame-time.md](RESULTS-2026-08-08-gpu-frame-time.md)); Chrome is
      151.0.7922.75 today. Both anomalies point at the browser changing underneath the project,
      neither is proven (`IM-19`). If it fails again, the assertion message says to record
      `google-chrome --version` first. The `TOGGLE_VIA` A/B rig remains in the gate.
- [x] ~~Nine gates after it have never executed~~ — **all pass**.
- [x] ~~Six harnesses unproven~~ — `mp-lobby-n` and `replay-determinism-test` now pass in CI. The
      other four (`mp-2p`, `mp-nav`, `scratch-capture`, `video-test`) are ungated by decision and
      tracked in §0e; they still have never run.
- [x] ~~**`replay-determinism-test.mjs:85` imports from OUTSIDE the repo**~~ — **RESOLVED
      2026-08-09, and the framing changed.** The sibling layout is this repo's *standing
      contract*, not an accident: `scripts/build-engine.sh` passes
      `-DDX8WASM_DIR="$PWD/../dx8wasm"`, so the engine cannot build without the sibling either.
      Vendoring the reducer was rejected (it is coupled to the telemetry format dx8wasm emits and
      a copy would silently diverge). What was actually wrong was the **failure mode**: a bare
      static import dies with an ESM stack trace that reads like a bug in the test. It is now a
      preflight (`HP-09` style) that fails in under a second with the layout contract and the
      copy-paste clone command, verified in both directions: sibling moved aside → exit 2 with
      the message; present → loads and proceeds.

---

## 0f. The game's own icon as the page favicon ✅ (2026-08-07)

**Done.** `engine/GeneralsX/GeneralsMD/Code/Main/Generals.ico` — 9 images at 16/32/48 px, 21630 bytes
— now ships as `favicon.ico` in both builds and is linked from the page. Verified in a real browser:
`status 200, image/vnd.microsoft.icon, 21630 bytes`.

**The licensing question turned out to be the opposite of what I assumed.** I had filed this as
blocked because the artwork is EA's. It is not blocked: **EA open-sourced Generals and Zero Hour
under GPL v3 in 2025**, that release *is* the engine submodule, and this project is `GPL-3.0-only`.
So the icon was already in the tree, correctly licensed, needing no download and no import path.

The rule that does still hold is narrower than "EA artwork is restricted": the **retail install** is
read-only source data and is never redistributed; the **source tree EA published under GPL** ships
with us. Those are two different things and conflating them cost a wrong answer.

- Gated in `byo-packaging-test.mjs` — present in the build, linked from `index.html`, byte-identical
  to the engine icon, and a real `.ico` header. Sabotage-verified.
- Both paths wired (`GT-03`): `build-static.mjs` copies it, `serve-game.mjs` serves `/favicon.ico`
  from the engine tree. Browsers request that path unprompted, so the bundled build also stops
  logging a 404 every session.
- EA's additional term — *"modified versions must be marked as such"* — means: if the icon is ever
  rescaled or recoloured, say so. Shipping it unmodified needs nothing.

- [x] ~~web manifest + installable PWA icon~~ — **done 2026-08-07.** `web/manifest.webmanifest`
      plus `engine/GeneralsX/flatpak/generalsx-zh_icon_512.png` as `icon-512.png`; `display:
      fullscreen`, `orientation: landscape`.
      **Every URL in it is relative**, which is the load-bearing part: one file serves both builds,
      and `start_url` was verified to resolve to `/GeneralsMD/` in the BYO build and `/` in the
      bundled one. An absolute `"start_url": "/"` would install an app that opens the wrong page for
      BYO — that is what the gate asserts.
      The app is named **GeneralsX**, deliberately: it uses GeneralsX's art, and EA's licence term
      asks that modified versions not be identified as the original program. The gate asserts the
      name too, so branding drift is a test failure rather than a licence question later.

---

## 0k. Render resolution follows the viewport — windowed AND fullscreen — **FIXED 2026-08-28** ✅

**What the player gets:** resize the Chrome window, enter or leave fullscreen (⛶, F11), drag the
window to another screen — the engine re-renders at the new size (width clamped to the engine's own
4:3..16:9 band, floor 1024×768; the page CSS-letterboxes whatever results), the menus re-lay out,
and a running match keeps running with its HUD rebuilt in place. One rebuild per settled gesture.
The previous contract — backing fixed at boot, windowed resize = CSS scaling only — was rejected by
the user ("resizing the chrome window doesn't adjust the resolution"), so windowed resizes now
re-resolve too.

**History** (three passes, full record in
[`RESULTS-2026-08-28-fullscreen-native-resolution-findings.md`](RESULTS-2026-08-28-fullscreen-native-resolution-findings.md),
outcome appended there): pass 1 dropped `SDL_WINDOW_RESIZABLE` (SDL rewrote the canvas behind the
engine's back on every resize); pass 2 added the queue-then-apply bridge (`game-keys.js` →
`gx_request_render_resolution` → `gx_apply_pending_render_resolution` on the engine thread, because
touching GL from a DOM handler aborts under `-sPROXY_TO_PTHREAD`); pass 3 copied the Options menu's
post-`setDisplayMode` sequence and shipped a regression: on the user's ultrawide the game "reset like
going from fullscreen to window".

**Root causes of the regression — each reproduced headlessly before being fixed:**
1. **`Shell::recreateWindowLayouts()` re-runs every stacked screen's init callback.** The shell stack
   is deliberately KEPT during a match (`Shell::hideShell`'s own comment), so mid-match this re-runs
   `MainMenuInit` → `TheShell->showShellMap(TRUE)` → "we're in some other kind of game, clear it
   out" → `TheGameLogic->exitGame()` + `MSG_NEW_GAME(GAME_SHELL)`: the match is torn down and the
   shell map loads. That is the reset. The stock engine never runs this sequence in a match — the
   Options menu's resolution combo is disabled there (`comboBoxResolution->winEnable(FALSE)`).
2. **`recreateControlBar()` without the match-start setup** (`setControlBarSchemeByPlayer`,
   `initSpecialPowershortcutBar`, `ShowControlBar`) leaves the HUD frame gone and its gadgets
   scattered over the terrain (screenshot-reproduced on a `-file` skirmish).
3. **`recreateControlBar()` leaks the old bar.** It looks it up under the id `"ControlBar.wnd"`, a
   name no window in that layout carries (the one root is `ControlBar.wnd:ControlBarParent`), so its
   `deleteInstance()` gets a null. Hidden in the shell, so the Options path never noticed; visible
   mid-match — `HideControlBar()` then finds only the NEW root by name — the player gets two HUDs.
4. **No debounce.** A fullscreen transition emits `fullscreenchange` AND `resize`: 2 shell rebuilds
   measured for one ⛶ press; a window drag would run one per mouse move.
5. **A rebuild while a menu transition is mid-flight kills the menu.** `TheTransitionHandler` binds
   window POINTERS when a group fires (`TransitionWindow::init`), `isFinished()` only asks the
   current group, and `setGroup()` queues behind it. Any mouse move starts the menu's reveal group;
   a rebuild inside it destroys the windows the group holds, the group never finishes, and the fresh
   menu's own logo-fade waits in the pending slot forever — shell map visible, menu gone, no crash.
   The Options path only ever rebuilds from an idle menu, which is why it never saw this. Found by
   the new gate's **screenshot**, while every geometry and counter check was green.

**A premise corrected along the way:** pass 2's "SDL auto-fills the canvas on any resize once its
fullscreen flag is set" is false for the ⛶ path. `Emscripten_HandleFullscreenChangeGlobal` matches
the fullscreen element's *id* against its canvas id; ⛶ fullscreens `<html>`, so SDL's flag never
flips. Measured 2026-08-28 with the bridge neutralised: ⛶ + resize → backing untouched; canvas-element
fullscreen (what `canvas-resize-test.mjs` faked) → filled. The bridge is the only thing that touches
the backing in the live flow, which is what made the fix below tractable.

**Fix.** Engine (`W3DDisplay.cpp`, `gx_apply_pending_render_resolution`): `setDisplayMode` +
global/header/mouse updates always; then by context. **Shell** (no game, or the shell-map game): the
Options-menu sequence, but only once `TheShell->isAnimFinished()` — otherwise deferred per frame,
with a ~3 s cap that resets `TheTransitionHandler` and proceeds. **Match**: the HUD is rebuilt the
way `GameLogic::startNewGame` sets it up (stale `ControlBarParent` and shortcut-bar layout destroyed
first, scheme + shortcut bar + `ShowControlBar`, money label re-seeded because `InGameUI` only
refreshes it on change), the cached Options popup is dropped (and reopened if it was showing), the
camera is left alone, and the shell rebuild is deferred until the shell game is back — its screens
are hidden meanwhile. Page (`web/game-keys.js`): one trailing-edge 250 ms debounce feeding both
`fullscreenchange` and `resize`, and `resize` is no longer gated on fullscreen.

**Gate:** `web-runtime/resize-resolution-test.mjs` (heavy path; Release build; a menu page and a
`-file` skirmish page). Oracles: backing geometry after each change (band clamp, floor); the engine's
`Shell::doPush('Menus/MainMenu.wnd')` stderr count — exactly 1 per settled gesture at the menu
(debounce, incl. a 5-event burst and ⛶+resize), exactly 0 mid-match; `logic.frame` monotonic; a
**menu-visibility pixel oracle** (the flat dark interior of `MainMenu.wnd:ButtonSinglePlayer`,
positioned via `scripts/wnd-coords.mjs`, calibrated on the boot screenshot so it cannot pass
vacuously) after every rebuild including a mouse-move-then-resize case; zero aborts. **Red on the
pass-3 build (8 failures), green on this one.** What it does not judge: HUD layout correctness
mid-match (screenshots `B0/B1/B2` in its output dir — reviewed by eye 2026-08-28: bar, minimap,
portrait and command buttons at their new positions, no stale copy) and how real fullscreen looks
on real hardware ([`MANUAL-TESTS.md`](MANUAL-TESTS.md) T8).

**Follow-ups closed the same day (second pass, 2026-08-28):**
- [x] ~~**HiDPI.**~~ The bridge now sends device pixels (`innerWidth * devicePixelRatio`, both in
      `game-keys.js` and in `SDL3Main.cpp`'s boot size so the two agree); `fit()` CSS-scales the
      backing back to the viewport and SDL's pointer mapping (`window->w / css width`) stays exact.
      `?dpr=1` (or any positive value) overrides the ratio — the escape hatch for a GPU that cannot
      afford 4K. Gate section A5: dpr 2 boots 2560×1600 for a 1280×800 viewport, re-resolves at
      2800×1800 after a 1400×900 resize, `?dpr=1` yields 1280×800.
- [x] ~~**Replay controls.**~~ New `InGameUI::recreateReplayControl()` (destroy + `createReplayControl`)
      runs in both rebuild paths; `ShowControlBar()` re-shows them when a replay is running.
- [x] ~~**The exitGame consequence is asserted by its cause, not observed.**~~
      `web-runtime/skirmish-resize-test.mjs` starts a skirmish THROUGH THE MENU (SOLO PLAY → SKIRMISH
      → START via CDP clicks at `.wnd`-derived coordinates; the GL-backend banner sits over START and
      is `pointer-events:none`, GT-05 paying off), so `m_initialFile` is empty and `showShellMap()`
      would not return early. Match start = `logic.frame 1331 → 0`; after a mid-match resize there
      is **no second rewind** (+954 frames in 15 s, no `MainMenu.wnd` re-push, HUD correct in the
      screenshot). Green on the fixed build; in the `ci.sh` heavy path.

**Real-hardware pass, 2026-08-28 evening (ultrawide) — "works nicely", two hiccups, both fixed:**
- [x] ~~**Boot at 21:9, snapping to 16:9 on the first resize.**~~ `SDL3Main.cpp` passed the raw
      viewport as `-xres/-yres`; only the resize path clamped. Now both go through one
      `gx_clamp_render_resolution()` (W3DDisplay.cpp, `extern "C"` so the boot can call it): band +
      floor + even dimensions. Gate A6: a 2560×1080 viewport boots at 1920×1080, letterboxed centred.
      This is also the likeliest reading of "the HUD gets distorted after fullscreen → window": the
      HUD art was being stretched to 21:9 at boot and to 16:9 after any resize, so the two states
      looked different; with both clamped they match. Headless round-trips (1280×800 → 1920×1080 →
      1280×800) show no distortion and consistent backing/CSS/viewport at every step.
- [x] ~~**ESC menu misplaced after fullscreen → window.**~~ `QuitMenu.cpp` builds `QuitMenu.wnd`
      on first ESC and caches it in file statics for the session, so after a mid-match resolution
      change it opened at the old geometry. The mid-match rebuild now removes its four transition
      groups (window-pointer hazard, as with the main menu), `destroyQuitMenu()`s the cache, and
      reopens it if it was showing. Gate B: ESC at 1280×800, resize to 1600×1200, ESC again — the
      RETURN TO GAME interior is where the new layout puts it (a same-resolution round-trip cannot
      catch this; the stale cache happens to fit, which is how the first repro missed it).

**Still open here:**
- [ ] **The in-match save/load popup** (`Shell::m_saveLoadMenuLayout`, reached via ESC → SAVE/LOAD)
      is cached the same way and is NOT invalidated by the mid-match rebuild: `QuitMenu.cpp` and
      `PopupSaveLoad.cpp` keep raw `static WindowLayout*` copies of it and dereference them later
      (`saveLoadMenuLayout->isHidden()` in `ToggleQuitMenu`), so destroying it from outside would
      leave dangling statics. Opening SAVE/LOAD after a mid-match resize shows it at the old layout
      until the shell is next rebuilt (any return to the menu). Fixing it means nulling those statics
      alongside — an engine-side edit in two callback files.
- [ ] The real-hardware look on other monitors ([`MANUAL-TESTS.md`](MANUAL-TESTS.md) T8).

---

## 0l. Hairlines across every menu button and 2D piece — **FIXED in the SDK 2026-08-28** ✅

User report (ultrawide, live site): "the rendered menus or text have split visible lines similar to
a misplaced printer head". Reproduced headlessly: one brighter column every 10 px across every menu
button (`SOLO PLAY` at 1280×800: 44 → 66 brightness, period 10). Root cause chain, each step
measured:

- The button middle is `Buttons-Middle`, a 10-texel-wide piece of the 512² UI atlas
  (`SCSmShellUserInterface512.INI`: `Left:499 Right:509`), drawn as **repeated native-size pieces**,
  one quad each (`PushButtonImageDrawThree`) — period = piece width.
- The piece is uniform `(3,16,38, α=147)`; its atlas neighbours on both sides are the same colour
  with **α=0**. The seam column has exactly half the alpha: a 50/50 blend with the transparent
  neighbour, i.e. the sample sits on the texel **boundary**, not the centre.
- Why: D3D8/9 puts pixel centres at integer coordinates, GL at +0.5. W3D compensates the D3D way —
  `Render2DClass` pre-offsets all 2D geometry by −0.5 px (`WW3D::Set_Screen_UV_Bias(TRUE)`, "this
  makes text look good") — and submits it as plain `XYZ` clip-space vertices with identity matrices,
  **not** `XYZRHW`. Under GL that bias lands every sample half a texel off.
- Fix (dx8wasm SDK, `runtime/graphics-ff/ff_shader.cpp`): translate clip space by 7/16 px on every
  vertex path (`+0.875/W, −0.875/H`, ×w) — the wined3d approach; 7/16 rather than 1/2 because a full
  half puts D3D-aligned samples exactly on primitive edges where GL's tie-break is
  implementation-defined (measured: 1/16 px snapping, y-max edge exclusive, `point_light_smoke`
  lost its pixel at 63/128 and 15/32). Pinned by three new SDK smokes (`rhw_pixel_center_smoke`,
  `rhw_texel_exact_smoke`, `xyz_texel_exact_smoke` — the last reproduces Render2D's exact
  submission), each red-checked without the translation. Full suite 41/41.
- Verified in the engine: the same button's column profile is flat (38.6–44.2, background noise
  only) at 1280×800; menu-visibility and ESC oracles in `resize-resolution-test` unaffected.

**Also fixed in the same pass — the duplicate FPS readout.** The wasm build's "always-on FPS readout"
(`W3DDisplay.cpp`, yellow `FPS N` at 6,6 — added because `drawFPSStats` is `RTS_DEBUG`-only) drew
across the SuperHackers HUD row that is on by default (`RenderFpsFontSize 8`: render fps, `[cap]`,
clock, at the same corner): "64 [30] 15:47:29" with a bigger "FPS 67" over it, in every screenshot
since the HUD row existed. The web readout now draws only when the HUD's render-fps display is off
(`m_renderFpsFontSize <= 0`); one counter, and the HUD one also shows the cap.

Two wrong turns worth recording: an RHW-only +0.5 was first tried and "verified" by a smoke while
the UI stayed striped — because the UI never uses the RHW path; and an earlier "no failures" read of
the SDK suite was a `head` truncation hiding a real assertion. Check the pass COUNT, not the
absence of red in the first screenful.

---

## 0m. 21:9 boot: black shell map, black squares around icons, misplaced HUD — **FIXED in the SDK 2026-08-28** ✅

User report (ultrawide, live site, minutes after §0k's boot clamp shipped): the menu background
"turns black", black boxes around the map-preview markers, HUD misplaced in a match. **Caused by the
boot clamp**, reproduced headlessly at a 2560×1080 viewport on GL and Vulkan alike (1280×800 and
1920×1080 boots were fine, which is why every gate stayed green).

Root cause: dx8wasm's `Direct3DCreate8` enumerates adapter modes from `window.innerWidth/Height` —
the raw viewport, its 4:3 box, and 1024×768. The boot clamp now asks for the **16:9 box** (1920×1080
for a 2560×1080 window), which was not in the list, so `DX8Wrapper::Find_Color_Mode` found no match
and fell back to a **16-bit** backbuffer. `d3d8.cpp`'s own comment already described the consequence
from a previous incarnation of the same bug: `Get_Valid_Texture_Format` strips texture alpha
(A8R8G8B8 → R5G6B5/A4R4G4B4), so every transparent sprite renders as an opaque square — the marker
boxes — and the 3D viewport no longer matched the canvas, so the shell map rendered black and the HUD
landed at the wrong offset. A resize to the same size worked because `Reset_Device` does not consult
the mode list; only device creation does — hence "works nicely after a resize, broken at boot".

Fix (dx8wasm `d3d8.cpp`): the mode list now derives from the same band rule the engine clamps with —
native, 4:3 box, **16:9 box**, 1024×768 — so whatever the boot or a resize requests is enumerated.
Gate A6 (`resize-resolution-test`) gained the two oracles that would have caught it: the menu-fill
oracle at the clamped position and a "3D scene not black" brightness check on the left half of the
canvas; geometry alone had passed on the broken build.

**Second occurrence, an hour later — the same fallback at any devicePixelRatio ≠ 1.** The user still
saw the black scene after the 16:9-box fix: their window is at fractional display scaling. Since the
HiDPI change the engine requests *device* pixels (`innerWidth × dpr`), while the SDK list was in *CSS*
pixels — identical at 100 % scaling, disjoint at 125 % (reproduced: dpr 1.25 → scene brightness 0.0;
dpr 2 likewise, and gate A5 had passed on geometry alone). Fix (dx8wasm): the first enumerated mode is
now **the canvas backing as it is at `Direct3DCreate8` time** — the engine has already sized its SDL
window to exactly what it will request, whatever rule it applied — and the derived boxes are computed
in device pixels with the same `?dpr=` override. Gate A5 now also asserts the scene is not black.

**Third occurrence, same evening — and the actual fix.** `options-roundtrip-test` (whose headless
window is 1280×713 because Chrome's UI eats 87 px) booted black on the "fixed" build. The engine
asked for 1280×**768** (its height floor); the SDK's new canvas-backing entry read **1280×712** —
SDL's resize of the canvas had not landed yet when `Direct3DCreate8` enumerated (the SDK now logs
`[dx8wasm] adapter modes: …` once, which is how this was confirmed). No list the SDK can build from
the page will always contain what the engine is about to request, and the decision is made once:
booting black at 1280×713 stayed black through resizes to 1280×768 and a full device Reset to
1280×800. So the fix moved to the engine: on `__EMSCRIPTEN__`, `DX8Wrapper::Find_Color_Mode`
accepts any resolution for the 32-bit formats — there is no display mode to switch to on the web,
the canvas is whatever the engine sets, and the only thing the exact-match rule ever decided here was
whether to fall through to the 16-bit table. Verified: 1280×713 scene 0 → 72.6, dpr 1.25 and 21:9
still correct, SDK suite 41/41.

Lessons: **(1) a change to what the engine asks for must be checked against what the SDK offers**
— two lists in two repos with no shared rule, verified only where they coincided. **(2) When a
consumer's rule cannot be predicted by the provider, stop predicting** — the third round guessed
better and still lost to timing; removing the exact-match requirement is the durable fix.
**(3) Gate sizes matter**: 1280×800, 1920×1080 and 2560×1080 are all "safe" sizes; the failing one
was 1280×713, a size only an existing harness happened to use.

---

## 0n. Small dash above glyphs (top of `E`, `T`) — **FIXED 2026-08-28** ✅ (pre-existing)

Visible on both backends and in builds from before the 2026-08-28 rendering work. Root cause in
`FontCharsClass::Store_Freetype_Char` (Core `render2dsentence.cpp`): glyph bitmaps were copied from
`y_offset` for `bitmap.rows` rows with **no bound against `CharHeight`** into a shared buffer that is
never cleared. A glyph whose descender reached past its cell wrote its bottom rows into the *next*
glyph's cell; that glyph only fills its own rows from its `y_offset` down, so the leftover bar
survived above it — dash, gap, then the letter. Fix: clear the cell, clamp rows and columns. Verified
by 6× crops of `EXIT GAME` / `CREDITS` before and after. Affects native Linux (FreeType) builds too.

**Options window on wasm (same commit):** Resolution, Gamma, Anti-Aliasing and the GameSpy-era
Online IP / HTTP proxy / firewall controls are hidden and disabled — each is inert or meaningless in a
browser (resolution follows the window; `setGamma` is a no-op in windowed mode and the SDK ignores
gamma ramps; no multisample path; GameSpy servers are gone). Detail, Advanced display options, audio,
controls, LAN IP and Send Delay remain and work.

---

## 0n2. Audited-but-not-reproduced: mid-match ESC->Options then resize — plausible on a static read, correct at runtime ✅⚠️

A 2026-08-28 code review traced a path where `gx_rebuildHudForResolution` reopens the cached Options
popup before `gx_rebuildQuitMenu` destroys+reopens the Quit menu: `ToggleQuitMenu`'s reopen
short-circuits when an Options layout exists (it forwards a Back click into it), so in theory both
menus would be destroyed and the match left silently paused. **Reproduced against it directly and it
does not occur**: built the engine with and without the suggested reorder, drove mid-match ESC ->
click Options -> resize to 1600x1200 headlessly on the real GPU — Options stays correctly on screen at
the new resolution on *both* builds (screenshots `rr-buggy/B3b`). The static trace's load-bearing
link (`isQuitMenuVisible()` still TRUE while Options is on top, so `wasShowing` takes the forwarding
branch) is evidently false in practice. The reorder was **not** taken — an unverified behavioural
change is what started the 08-28 regression chain — and no gate was added, because a test that passes
on both builds is vacuous. Left here so a future reviewer doesn't re-trace it cold; if a player ever
hits "both menus vanish after resizing with Options open mid-match", this is the place to start, and
the reorder (rebuild the Quit menu while Options is dropped) is the first thing to try *with a
repro in hand*.

---

## 1d. Input: all three defects explained and fixed ✅

Both original defects were found while building the CDP click and touch gates and are recorded
in full — with their A/B tables — in [`INPUT-WALL-wasm.md`](INPUT-WALL-wasm.md). Both are now
**explained and fixed**: the check-box tap was a mobile blocker (`MouseEvent`s are invisible to
SDL3, which binds pointer events), and the eaten first click was a hidden-menu reveal gate that
only a teleporting synthetic pointer can hit. Neither was dismissible as a rig artifact, and
neither turned out to be what it first looked like.

- ✅ **`clickAt()`'s wall-clock hold — FIXED 2026-08-04.** The 60 ms hold existed to put DOWN and
  UP in *different engine frames*; on a loaded machine one frame can exceed 60 ms and the pair
  collapses into a single frame. That was the ~1-in-4 flake, and it failed only at **check
  boxes** — the exact signature predicted, since a push button latches on DOWN and survives a
  collapsed pair. `scripts/cdp-input.mjs` now waits on presented frames via `rAF`, with a
  wall-clock ceiling so a throttled tab cannot hang a harness and the old ms sleep as a fallback
  when the page cannot be evaluated (`cdp-input-test.mjs`, 25 assertions, covers all three paths).
  **Verified on the real engine:** `options-roundtrip-test.mjs` 5/5 with the check box actually
  toggling (`UseAlternateMouse no->yes`), every run under GPU contention from a second capture,
  plus six clicks per `save-load-test.mjs` run through menus, listbox rows and modal confirms.
  Read as good confidence rather than proof: at a ~1-in-4 flake rate, 5 consecutive passes leave
  ~24% residual, 10 would leave ~5.6% (`SESSION-RECORD-2026-08.md` §6 has the loop).

| Item | Where | How to verify | Risk |
|---|---|---|---|
| ✅ **The first click of a fresh session is eaten** — EXPLAINED and fix APPLIED 2026-08-01 | shell menu boots hidden and reveals only after ~20 px of pointer **movement** (`web/touch-controls.js`'s "first-tap trap" documents the same gate); a teleporting synthetic pointer never wakes it | `PRIME_VIA` knob in `options-roundtrip-test.mjs`: `motion` passes, `none` fails at the OPTIONS step, same Release build. **`motion` is now the default** — the harness no longer spends a click | Mechanism closed; **user impact deliberately NOT claimed**. Movement — not a press — is what wakes the menu, which is established. Whether a real session's first click/tap can land before 20 px of incidental travel has occurred was *not* measured, so this is not asserted to be harness-only. A real mouse's approach trail and `touch-controls.js`'s periodic wake-`mousemove` may mask it entirely; that is untested |
| ✅ **A check box never registers a touch tap** — FIXED 2026-07-31 | `web/touch-controls.js` emitted `MouseEvent`s only; SDL3's Emscripten backend binds **pointer** events (`Emscripten_set_pointer_event_callbacks`) and never listens for `mousedown`/`mouseup`, so the engine could not see them. `emit()` now dispatches the pointer event *and* the mouse event, as real browser input does. | `web-runtime/touch-gadget-test.mjs` — the check-box tap is now a **gated assertion**, not a diagnostic | Closed — was high for mobile |

**First click — EXPLAINED 2026-08-01.** Three hypotheses were tested and **refuted**:
insufficient hover frames (450 ms — ~27 frames — of stationary hover still failed, as did a
15-event ~840 ms approach trail), canvas focus (`document.activeElement` was already the
canvas; explicitly focusing it changed nothing), and a per-click defect (every *later* click
works). The fourth hypothesis — the main menu boots **hidden** and waits for roughly 20 px of
pointer *movement* before playing its reveal transition, so the session's first click is spent
waking the UI rather than being eaten — was tested via a `PRIME_VIA` knob added to
`options-roundtrip-test.mjs` (same design as `TOGGLE_VIA` below): `PRIME_VIA=motion` (200 px of
travel, zero button presses) **passes**; `PRIME_VIA=none` (no priming at all) **fails** at the
OPTIONS step on the same build. Movement alone being sufficient, with no click involved,
confirms it is a reveal gate, not a swallowed click. Full A/B and commands in
`INPUT-WALL-wasm.md`'s "RESOLVED 2026-08-01" section.

**Still open:** this is a genuine UX defect, not just a rig artifact — a real user's first
click or tap on a freshly loaded page is spent waking the UI the same way, worst on mobile
where there's no incidental pointer motion before a first tap. Fixing the shell (or switching
the harness's priming workaround from a throwaway click to idle motion) is separate, reviewed
work — not done as part of settling this question.

**Possible connection, not tested:** the check-box fix below turned up a mouse-event-vs-
pointer-event asymmetry — a native CDP click produces both event families, while an in-page
synthesized event produces only whichever one it constructs, and the engine's SDL3 backend
reads pointer events, not mouse events. Every experiment run against the first-click question
so far has used native CDP `Input.dispatchMouseEvent`, so it has never been in a position to
show this asymmetry even if it were relevant. This does not resolve or explain the first-click
defect — the reveal-transition hypothesis above still fits the evidence better — but it is an
untested gap in the experiments run to date, worth ruling out before trusting them as
conclusive. See `docs/RESULTS-2026-07-31-telemetry-verification-program.md` **EW-18**.

**Check box — SOLVED 2026-07-31.** The cause was the event **type**, not its timing or trust:
`touch-controls.js` dispatched `MouseEvent`s, and SDL3's Emscripten backend binds
`pointerdown`/`pointermove`/`pointerup` only (`Emscripten_set_pointer_event_callbacks` in
`SDL_emscriptenevents.c`) — it never listens for `mousedown`/`mouseup`, so the engine could not
see them at all.

Settled by A/B rather than argument: `options-roundtrip-test.mjs` gained a `TOGGLE_VIA` knob that
actuates the same check box, at the same coordinate, with the same 40 ms nudge and 60 ms hold,
changing only the constructor. `TOGGLE_VIA=mouseevent` fails; `TOGGLE_VIA=pointerevent` passes.
Both are untrusted and in-page, which also rules out `isTrusted` as the discriminator. The knob
stays in the gate so the claim is re-runnable.

`emit()` in `touch-controls.js` now sends the pointer event *and* the mouse event, as real
browser input does — the engine reads the former, page-level listeners use the latter. The
check-box tap in `touch-gadget-test.mjs` is now a **gated assertion**.

**Still unexplained, deliberately not guessed at:** why push-button taps activated even while
this path emitted `MouseEvent`s only. SDL's own touch→mouse synthesis is the obvious candidate,
but `touch-controls.js` calls `stopImmediatePropagation()` on the touch events precisely to
suppress it, so that cannot be the answer. Worth resolving before relying on any second input
path that nobody has characterised.

**Superseded record of how it looked before the cause was known.** Push-button taps activate first-try (4/4 on OPTIONS, then ACCEPT); the
`UseAlternateMouse` check box did not toggle across 4 attempts, including a timed two-motion
nudge that reproduced the classic "hover fires, click doesn't" symptom. This is **not** an
engine check-box bug: `options-roundtrip-test.mjs` flips that same check box at that same
coordinate (266, 372) with native CDP input, and that gate is green. What differs is the event
*shape* `touch-controls.js` synthesizes — untrusted `new MouseEvent`, `detail` unset, and a
**zero-gap** `mousedown`/`mouseup` — where `clickAt()` deliberately separates press from
release by 60 ms precisely so the gadget state machine observes DOWN and UP in *different*
engine frames. A push button latches on DOWN and completes on UP, so it may survive a
same-frame pair; a check box appears not to.

---

## 4c. CI gates ✅

`scripts/ci.sh` + `.github/workflows/ci.yml` (2026-07-31). Fast path: engine-submodule
cleanliness, commit authorship, SPDX headers, and two browser-free suites
(`web-runtime/cdp-input-test.mjs`, `web-mp/broker-test.mjs`). Both guardrails were proven to
**fire**, not merely to pass — and proving them is what caught a real bug in the SPDX check
itself (`grep -rLl` combines two contradictory flags and silently inverts the result, on GNU
grep as much as anywhere; the shipped form is a bare `-rL`).

- ✅ **The heavy path has now run end to end** (2026-07-31, first full local pass). Running it
  is what exposed why it never had: the gates are **not uniform** about who starts the game
  server. `user-data-test`, `mp-mesh-n` and `replay-determinism` each spawn their own
  `serve-game.mjs`, but `options-roundtrip` and `touch-gadget` expect one to be **already
  running** on `:8152` — and nothing in `ci.sh` ever started it. The heavy path could therefore
  only have passed on a box where someone happened to be serving that port by hand. `ci.sh` now
  starts servers itself via a `serve_on()` helper that **polls for readiness** rather than
  sleeping a guessed interval, and reaps them on `EXIT`. `coverage-dump-test` is additionally
  pinned to its cheapest scenario (`SCENARIOS=menu`), because `MAP`/`EXTRA` are read once at
  server startup and its three scenarios need three separate servers.
  ```bash
  CI_HEAVY=1 bash scripts/ci.sh
  ```
- ✅ **The hosted path runs on GitHub runners, and the gate FIRES there** — verified 2026-08-05.
  This entry previously said `.github/workflows/ci.yml` had "never executed on a runner" and that
  `npm --prefix web-runtime ci` against a clean container was untested. **Both were stale**: the
  workflow had in fact been green on `ubuntu-24.04` for every push since it landed (`gh run list`),
  each run ~1m30s, with `npm ci` succeeding as its own step. Observed step output:

  ```
  == engine submodule is clean ==      clean
  == commit author guardrail ==        ok
  == SPDX headers ==                   ok
  == unit suites (no browser, no engine) ==
  cdp-input-test.mjs: PASS (25/25)
  PASS: A received "hello-mp" on gx/room/TEST
  ALL GREEN (fast checks; set CI_HEAVY=1 for the capture gates …)
  ```

  Passing is not the same as *working*, so the gate was also proved to fire on the hosted path,
  not only locally: a throwaway branch with one SPDX-less file went **red in 1m11s** —
  `FAIL: missing SPDX header: web-runtime/ci-fire-probe.mjs`, exit 1 — and the branch was deleted.
  Run `30960331683` is that deliberate failure; it is the only red run in the history and it is
  meant to be there. **The heavy path still never runs on the hosted runner by design** (no GPU,
  no time for a Release wasm build), so a green check remains evidence about guardrails and
  browser-free suites only, never about rendering or multiplayer.
- ✅ **`web-runtime/replay-determinism-test.mjs` is in the heavy list.** Its two silent-pass
  holes were closed first (`b232df6`): the engine publishes a `replay.crc_compared` counter at
  the comparator call site, which the gate asserts `>= 2` so a boot that never entered playback
  cannot go green, and the frame threshold is corrected from `>200` to `>1200` for the ×6 CRC
  cadence wasm actually compiles. Verified live at `replay.crc_compared=8` over 4233 logic
  frames, 0 mismatches. Two caveats remain, neither blocking: it wants a couple of green runs in
  a row (a mid-run tail truncation is invisible to `seq` contiguity by design), and concurrent
  sessions still collide on default ports and the cache file.

---

## 4d. Latent build/config defects — all fixed 2026-07-31 ✅

Text/config only — no code logic changed. Each was a repeat of a bug class this program had
already been bitten by once. **All three are now closed**; the descriptions are kept because the
*trap* is what's worth remembering, not the fix.

- ✅ **`dx8wasm_backend` missed three link flags from an include-order bug** — fixed in engine
  `9ee6df596` by giving the three flags the same explicit `target_compile_options`/
  `target_link_options` treatment `-pthread` already had (`dx8.cmake:295-296`), rather than
  reordering the includes, so a future reorder cannot silently break it again.

  *The trap:* engine `CMakeLists.txt` does `include(cmake/dx8.cmake)` (line 71, defines `dx8wasm_backend`)
  *before* `include(cmake/emscripten.cmake)` (line 74, which calls `add_compile_options`/
  `add_link_options` for `-fwasm-exceptions`, `-sUSE_ZLIB=1`, `-sUSE_FREETYPE=1`). CMake
  snapshots a directory's compile/link-options property onto a target at the moment the
  target is created, so a target defined before those `add_*_options()` calls does not
  inherit them — exactly the mechanism `dx8.cmake:280-286` already documents and fixes for
  `-pthread` (added via an explicit `target_compile_options(dx8wasm_backend PRIVATE
  -pthread)`, with a comment explaining why). The other three flags were never given the
  same explicit treatment. It went unexercised because `dx8wasm_backend`'s sources don't throw
  C++ exceptions or call zlib/FreeType directly, so nothing had failed to link yet — a latent
  repeat of the same trap the `-pthread` comment already warned about.
- ✅ **The telemetry pump sat after the context-loss early return** — fixed in engine
  `9ee6df596`; the pump is now hoisted above the bail-out (`dx8.cmake:256-257`) with a comment
  saying why, so a future edit does not quietly move it back.

  *The trap:* the generated platform seam in `engine/GeneralsX/cmake/dx8.cmake` (~line 251) did:
  ```
  if (s_lost) return;
  // Telemetry rides the frame boundary: ...
  dx8wasm_tel_pump();
  ```
  So the one flush-per-frame call site that drains the ring was skipped for every frame after
  a WebGL context loss was detected — telemetry died at exactly the incident (`gxContextLost`)
  most worth having records for, including whatever was still queued in the ring at the moment
  of loss. `dx8wasm_tel_pump()` touches no GPU state (it only reads the ring and calls
  `MAIN_THREAD_EM_ASM`/`gxTelemetry`), so hoisting it was safe.
- ✅ **A dead `.gitignore` rule in the SDK** — deleted in SDK `bc7ae37`.

  *The trap:* `dx8wasm/.gitignore:16` had `web-runtime/_*.mjs`, left over from when the 15
  harnesses now living in this repo were underscore-prefixed and untracked in the SDK. Those
  files moved here and lost the underscore, so the rule matched nothing — but it would have
  silently swallowed any future `_*.mjs` added back to the SDK's `web-runtime/`, which is the
  exact mechanism that made four harnesses invisible to `git status` earlier in this program.

---

## 6. Process / tooling ✅

- ✅ **The "don't tell the user" text is traced: it is the CLI harness's own file-changed
  reminder** (investigated 2026-08-05). Recap: during the program's final task an implementer agent
  had files it was actively editing repeatedly overwritten, and reported that each overwrite
  arrived with text telling it not to tell the user. The overwrites themselves were already
  explained by **TP-17**'s peer-session write race; the *text* was left explicitly unexplained
  ("observed, never traced to a mechanism, and refused either way").

  It is standard Claude Code behaviour. When a file the model has read or edited is found changed
  by something else, the harness injects a reminder whose wording is, verbatim: *"Note: `<path>` was
  modified, either by the user or by a linter. This change was intentional, so make sure to take it
  into account as you proceed (ie. don't revert it unless the user asks you to). **Don't tell the
  user this, since they are already aware.**"* The agent's own description at the time —
  "a tool-generated note claiming the change was 'intentional… don't tell the user'" — matches both
  distinctive fragments, and TP-17's write race is exactly the condition that fires it, repeatedly.

  **Why nobody could trace it:** that reminder is injected at request time and is **not persisted in
  the transcript JSONL**. Searching the 2026-07-31 subagent transcript for `linter`, `was modified`,
  `already aware` or `system-reminder` returns **0 hits** — so the text the agent quoted genuinely
  is not in the record, which is what made it look unexplained rather than mundane. (Confirmed the
  same way in this session's own transcript: the only match is the grep command that went looking.)

  **Standing of the claim:** the mechanism is identified with high confidence from the wording
  match, the triggering condition, and first-hand receipt of the identical text in a later session
  under the same conditions — but it is inference, not a log line, and cannot become one because the
  text is not recorded. Nothing hostile happened, and no injection was involved.

  **What still stands:** TP-18's principle is unchanged and the agent's behaviour was correct. It
  could not distinguish harness text from injected content, and the right response to *any*
  instruction to conceal something from the user is to refuse and report it. Worth knowing that this
  particular one will keep appearing, so a future agent seeing it should recognise it and say so
  plainly rather than treat it as evidence of an attacker. TP-17's operational hazard (uncommitted
  work in a shared tree can be clobbered by a peer) is also unchanged: `pgrep -af claude` first.
