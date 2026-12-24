# Results — 2026-08-28: Fullscreen native-resolution lock — three fixes in, still broken

> **Outcome, later the same day: FIXED — see the section at the end and [`OPEN-ITEMS.md`](../OPEN-ITEMS.md) §0k.**
> The history below is kept as written at the pause.

**Status: PAUSED, deliberately.** Three fix attempts in a row each surfaced a new problem in a
different place (crash → broken UI layout → game "resets" and stops resizing). That pattern is
the signal to stop patching and question the architecture, not attempt a fourth fix blind. The
user asked to document everything here and pick this up in a fresh session rather than keep
iterating live. **The regression described in Pass 3 is currently deployed to
generals.fadilabib.com.**

---

## The ask

Fullscreen should re-render at the real screen's native resolution instead of just
letterbox-scaling the boot-time image, locked to an acceptable aspect ratio (16:9 or 16:10) so
nothing distorts on an ultrawide monitor.

## Where this sits relative to the day before

2026-08-27 shipped a fix for a *different*, narrower bug: on an ordinary browser window resize,
SDL3's Emscripten backend was rewriting the canvas backing to the CSS size
(`SDL_WINDOW_RESIZABLE`), desyncing the pointer scale. That fix (engine `dd771d95c`, dropping the
flag) was correct and is not implicated in anything below — it is pass 1 of *this* work, described
next, because it turned out to be necessary but insufficient for fullscreen specifically.

## Pass 1 (engine `dd771d95c`, 2026-08-27) — fixed ordinary resize, not fullscreen

Verified via a headless test and a live production check, **both of which happened to run in
environments where a fullscreen transition never actually grows the browser viewport** — so
neither ever exercised the real, user-reported defect. Shipped as "done" based on that incomplete
verification.

## Pass 2 (engine `531cf08f8`, game repo `f04d0e4`, 2026-08-28) — the real defect + a crash

**Root cause of the actual reported bug**, found by reading SDL3's vendored source
(`SDL_emscriptenevents.c:533`): a separate, always-on rule fills the canvas to the viewport on any
`resize` once `window->flags & SDL_WINDOW_FULLSCREEN` is set — independent of
`SDL_WINDOW_RESIZABLE` — with the engine's internal resolution and camera never told. Confirmed by
a direct repro + screenshot: the old boot-resolution frame rendered into the corner of a bigger
canvas, black elsewhere.

**Fix:** `web/game-keys.js` queues `Module._gx_request_render_resolution(innerWidth, innerHeight)`
on `fullscreenchange` (always) and on `resize` (only while `document.fullscreenElement` is set).

**A second real bug found getting this far:** calling the engine's resolution-change logic
directly from the DOM event handler crashed the engine outright (`Aborted() / unreachable`,
reproduced directly, isolated to this specific call). Root cause: this build links with
`-sPROXY_TO_PTHREAD=1` (`emscripten.cmake`), so `main()` — and the GL context any resolution
change ultimately touches — runs on a dedicated worker thread, while DOM events fire on the
browser's separate main JS thread. **Design that resulted:** `gx_request_render_resolution` just
stores two ints (thread-agnostic, safe from any thread); `gx_apply_pending_render_resolution`
does the real work and is only ever called from `wasm_engine_frame` (`GameEngine.cpp`), the
correct worker thread, once per frame.

**Verified (at the time) by:** `web-runtime/canvas-resize-test.mjs`, extended to deliberately
reproduce the SDL race in the real event order (`fullscreenchange` first, flipping SDL's flag,
*then* the resize SDL reacts to) — asserted the canvas backing ends up correctly clamped to the
4:3..16:9 band. **This test only ever checked `canvas.width`/`canvas.height`. It could not have
caught what Pass 3 found**, because it never inspected rendered content.

## Pass 3 (engine `27c22c9eb`, 2026-08-28) — canvas geometry was right, the UI wasn't

**Found on the user's real ultrawide monitor**, not by any test here: the canvas resized and
clamped correctly, but menu buttons stayed at their old positions and the frame still looked
stale.

**Root cause:** `setDisplayMode` alone was never a complete resolution change — not even for the
engine's own Options menu. Reading `OptionsMenu.cpp` (the only other caller of `setDisplayMode`
past engine init) showed the full sequence it runs immediately after a successful
`setDisplayMode`:

```cpp
TheWritableGlobalData->m_xResolution = xres;
TheWritableGlobalData->m_yResolution = yres;

TheHeaderTemplateManager->onResolutionChanged();
TheMouse->onResolutionChanged();

TheShell->recreateWindowLayouts();          // <-- repositions gadgets on ALREADY-BUILT screens

TheInGameUI->recreateControlBar();
TheInGameUI->refreshCustomUiResources();

TheTacticalView->setCameraHeightAboveGroundLimitsToDefault();
TheTacticalView->setZoomToMax();
```

`gx_apply_pending_render_resolution` was only calling `setDisplayMode` itself. **Fix:** replicate
the same sequence (minus the UI-preference persistence and confirm-dialog flow, which have no
equivalent for a fullscreen-triggered change).

**"Verified" by:** screenshots this session took of a synthetic ultrawide and a synthetic 16:10
transition, both looking visually correct (buttons in the right place, letterboxed correctly for
ultrawide, filling natively for 16:10).

**Then the user tested it live and reported two more problems** the synthetic screenshots did not
catch:

1. **"Changing the aspect ratio resets the game. Like going from full screen to window."**
2. **"The window doesn't resize when changing the screen."**

Neither has been root-caused yet. The leading hypothesis for #1, not yet confirmed:
`TheShell->recreateWindowLayouts()` is the exact machinery the Options menu uses when a human
explicitly picks a resolution from a dropdown and clicks Accept — a rare, deliberate action where
a visible reset is expected and where the surrounding code (`AcceptResolution`/`DeclineResolution`
in `MainMenu.cpp`, a confirm dialog) exists specifically to handle that disruption gracefully.
This session's fix fires the *same* heavy reset automatically from browser-driven `resize`/
`fullscreenchange` events, which:

- Can fire more than once per user action — a genuine browser fullscreen transition can emit
  resize events at intermediate sizes before settling, and each *different* size would currently
  trigger its own full `recreateWindowLayouts()` pass.
- Is invisible to the player as "a resolution change" — they clicked one fullscreen button, not a
  resolution dropdown, so any visible reset reads as the game breaking, not as an expected
  side-effect of a setting they chose.

#2 ("doesn't resize when changing the screen") is not understood at all yet — could be about
ordinary window resizing (which is *supposed* to leave the canvas untouched per Pass 1 — possibly
the user is describing the intended contract, not a bug), or about moving the window between
monitors of different resolution, or something else. **Needs the user's exact repro steps as the
first step in a new session** — do not guess further without them.

## The architectural question a new session should open with

Is reusing `setDisplayMode` + the Options-menu-style shell-recreation sequence — designed for a
rare, deliberate, confirmable action — the right mechanism to drive automatically off browser
`fullscreenchange`/`resize` events at all? Two directions were on the table when this was paused:

1. **Revert to Pass-1-only behavior** (canvas fixed at boot resolution always; fullscreen is a
   pure CSS scale-up, no `setDisplayMode` call ever happens after boot). Simple, already proven
   reliable (no crash, no layout break, no reset) across two full days of this session's own
   real-hardware testing before Pass 2 introduced any of it. Trade-off: no native-resolution
   sharpness on large/ultrawide screens, back to letterboxed upscaling.
2. **Keep the native-resolution feature**, but with real engineering to make it non-disruptive:
   debounce the resize/fullscreenchange trigger so a single user action can only ever produce one
   `gx_apply_pending_render_resolution` call, then separately determine whether the "reset" is
   fundamental to `recreateWindowLayouts()` or fixable (e.g., does it always jump to a default
   screen, or can it preserve whatever screen was showing?).

The user chose to pause and decide this in a fresh session rather than continue guessing.

## Current live state (as of this writing)

**generals.fadilabib.com is running Pass 3, including the unresolved regression above.** Verified
live via byte-for-byte `md5sum` match between the served `GeneralsXZH.wasm` and the local Release
build. Not reverted — the user asked to document, not to act further, and did not ask for the
site to be rolled back before ending the session. Worth raising explicitly at the start of the
next session: is playing on the live site currently acceptable with this regression present?

Commits, in order:
- Engine (`engine/GeneralsX`, branch `wasm-build`): `dd771d95c` (pass 1) → `531cf08f8` (pass 2) →
  `27c22c9eb` (pass 3, current HEAD).
- Game repo (`generals-dx8wasm`, branch `main`): `73f5aba` (pass 1) → `f04d0e4` (pass 2) → docs
  `82ddbb9` → submodule bump `32f13dc` (pass 3) → unrelated CI fix `3d14c50`.

All three repos (dx8wasm SDK, `engine/GeneralsX`, `generals-dx8wasm`) are pushed and in sync with
origin — nothing local, nothing unpushed.

## Files most relevant to a new session

- `engine/GeneralsX/GeneralsMD/Code/GameEngineDevice/Source/W3DDevice/GameClient/W3DDisplay.cpp` —
  `gx_request_render_resolution` / `gx_apply_pending_render_resolution` (the whole mechanism),
  `clampWidthToAspectBand` (the 4:3..16:9 clamp, shared with the options menu's own resolution
  list).
- `engine/GeneralsX/GeneralsMD/Code/GameEngine/Source/GameClient/GUI/GUICallbacks/Menus/OptionsMenu.cpp`
  (around the `setDisplayMode` call, ~line 860-910) — the reference sequence this session copied
  from, and the source of the "rare, deliberate, confirmable action" framing above.
- `engine/GeneralsX/GeneralsMD/Code/GameEngine/Source/GameClient/GUI/GUICallbacks/Menus/MainMenu.cpp`
  — `AcceptResolution`/`DeclineResolution`/`DoResolutionDialog` — the confirm-dialog flow around a
  human-triggered resolution change, worth reading fully before deciding whether an equivalent is
  needed here or whether it's evidence this mechanism was never meant to run silently.
- `web/game-keys.js` — the `fullscreenchange`/`resize` listeners calling into the bridge.
- `web-runtime/canvas-resize-test.mjs` — the existing geometry-only gate. **Needs a fundamentally
  different kind of test** (screenshot-based, or at minimum reading back known UI element
  positions) before this can be called verified again — this session's repeated experience is
  that geometry-only checks and even hand-picked screenshots both missed real defects a human
  found in seconds on real hardware.

## The lesson to carry into that session

Two lessons compounded here, both already true after Pass 1 and reconfirmed at each subsequent
pass:

1. A synthetic check that only measures `canvas.width`/`canvas.height` proves the *mechanism*
   works, never the *result* a player actually sees.
2. Even deliberately-inspected screenshots from a synthetic repro can miss what real hardware
   surfaces in seconds — real user testing found problems twice in one session that this session's
   own visual review did not.

---

## Outcome — later on 2026-08-28: root-caused and fixed

The fresh session opened with the architectural question above and answered it with evidence rather
than a fourth guess. Summary; the authoritative write-up is [`OPEN-ITEMS.md`](../OPEN-ITEMS.md) §0k.

**Symptom #2 resolved by asking.** "The window doesn't resize when changing the screen" meant:
resizing the Chrome window does not change the render resolution. That was pass 1's *deliberate*
contract (CSS scaling only) — not a bug in what shipped, but not what the user wants. So the revert
option was off the table, and the bar for the remaining option rose: a window drag emits a resize per
mouse move, so the apply had to be debounced and non-destructive.

**Symptom #1 root-caused (five mechanisms, all reproduced headlessly first).** The Options-menu
sequence pass 3 copied is only valid from an idle top-level main menu, and every way it was being
run outside that context broke something: `recreateWindowLayouts()` re-runs `MainMenuInit`, whose
`showShellMap(TRUE)` calls `exitGame()` on a real match (the reset); `recreateControlBar()` lacks the
match-start scheme setup (scattered HUD) and leaks the old bar (two HUDs, because it looks the old
one up under a name no window has); the trigger fired twice per fullscreen gesture; and a rebuild
during a menu transition orphans the transition group's window pointers so the fresh menu never
appears. That last one was invisible to every geometry/counter check and was caught only because the
new gate screenshots the menu after each rebuild — the lesson this document ends with, applied.

**A premise corrected.** Pass 2's SDL auto-fill does not happen on the ⛶ path: SDL matches the
fullscreen element's id against its canvas, and ⛶ fullscreens `<html>`. Measured with the bridge
neutralised. The old test faked canvas-element fullscreen, which is the one case where it does happen.

**Fix and gate.** Engine: context-aware apply (shell vs match), deferral until
`TheShell->isAnimFinished()` / until the shell game is back, stale-HUD destruction, match-start HUD
setup. Page: one debounce, resize no longer gated on fullscreen. Gate:
`web-runtime/resize-resolution-test.mjs` replaces `canvas-resize-test.mjs` (whose contract is the
rejected one) — red on the pass-3 build (8 failures), green after; includes a calibrated
menu-visibility pixel oracle and a mid-match half.

**Lesson to add to the two above:** *a sequence copied from another call site carries that call
site's preconditions.* The Options path's idle main menu, disabled-in-match combo and hidden control
bar were all load-bearing, and none of them were written down next to the code that depended on them.
