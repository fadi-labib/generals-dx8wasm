# Autonomous session plan — 2026-07-17 (user away a few hours)

Context: Release build (`build/wasm-engine-rel`, staged into `build/wasm-engine/GeneralsMD`) is
MUCH faster (7.5MB wasm vs 78MB Debug — Debug `-g` was the slowdown). User tested it and reported
a bug list. Working autonomously through it. Reuse the GPL forks freely (Generals-Mac-iOS-iPad incl.
its android/ port; Generals-WebAssembly). Guarded build + capture harness per
`docs/NEXT-SESSION-*` / agent memory `generals-dx8wasm-capture-harness`.

## Bug list (user, testing the Release build)
1. Measure FPS — want an on-screen readout. (engine has `ShowMetrics` FPS overlay, off by default)
2. Enemy AI: builds nothing; not recognized as enemy; units selectable but NOT controllable.
3. Explosion smoke looks much larger than usual.
4. New effects (vehicle exhaust smoke) — NOT added by me; Release speed reveals particle systems the
   Debug build was too slow to run. Explain, sanity-check #3.
5. (skipped by user)
6. HUD distorted on widescreen (was fine ~4:3).
7. Black gap between HUD and map on widescreen.
8. **NO TEXT is shown anywhere in-game** (added late) — HUD labels, money, unit names, and the FPS
   overlay all depend on text. FOUNDATIONAL.

## Execution order (autonomous)
1. **TEXT RENDERING (#8)** — highest leverage; blocks the FPS overlay + makes the HUD usable. Text =
   GameFont/DisplayString → `render2dsentence.cpp` (Render2DSentenceClass) builds a font texture
   atlas + draws glyph quads via the 2D path. HUD *images* now render (BaseVertexIndex fix e90b572)
   but text doesn't → font atlas not built, or glyph draw sub-path broken, or font texture upload
   issue. Investigate with capture harness + instrumentation. Fix. Verify text appears headless.
2. **FPS OVERLAY (#1)** — once text works, force `m_showMetrics=TRUE` on wasm (GlobalData) so
   `drawFPSStats` shows live FPS. Verify readout appears.
3. **SKIRMISH AI (#2)** — enemy relationship + AI build list. Research agent `a716…` is investigating;
   apply its concrete fix (make AI a real enemy AISkirmishPlayer + give it a build list so it builds
   and fights). `-file` setup is in GameEngine.cpp `#ifdef __EMSCRIPTEN__` skirmish block.
4. **WIDESCREEN HUD (#6/#7)** — aspect-ratio handling; one root cause (control bar authored 4:3,
   stretched on widescreen + tactical view doesn't meet it → gap). Research agent `a0f6…` is mining
   the Mac-iOS-iPad/android port (handles all aspect ratios) for the reusable solution; apply it.
5. **EXPLOSION SMOKE (#3)** — sanity check whether particle size/lifetime is frame-delta-scaled and
   over-emitting at high FPS, vs just now-fully-animating (likely fine). Fix only if genuinely wrong.

## Rules (autonomous)
- Guarded build: `scripts/build-engine.sh GeneralsXZH.js >/tmp/b.log 2>&1; grep -nE " error:" /tmp/b.log`
  and confirm exe timestamp fresh. Watch the two-copies trap (GeneralsMD vs Core vs `#if 0`).
- Verify each fix HEADLESS (capture harness, `EDGE=r` into the map) before committing.
- Commit each fix separately, author `Fadi Labib <github@fadilabib.com>`, no AI co-author. Push at end.
- Keep the Release binary staged in the serve dir; each engine rebuild goes to `build/wasm-engine` now
  (the rel config `-DCMAKE_BUILD_TYPE=Release` matters — check which build dir the rebuild targets).
- Record progress + any dead-ends in agent memory (`generals-hud-missing` / new memories).

## Status log (append as I go)
- (start) plan written; agents dispatched for AI + aspect; starting on TEXT.
- ✅ TEXT (#8) FIXED + committed (engine 767c9ff97): `Locate_Font_FontConfig` web stub returned
  nullptr → FreeType loaded no face → no text. Ported the fork's `fonts/<name>` resolver +
  embedded `fonts/arial.ttf` (LiberationSans) via `--embed-file`. Verified: "$ 10000" money +
  timer render. HUD also fully renders now (Release + BaseVertexIndex).
- ✅ FPS OVERLAY (#1) done + committed (engine c7208c9e3): self-contained `__EMSCRIPTEN__` FPS
  readout top-left in W3DDisplay::draw (drawFPSStats is RTS_DEBUG-only). Verified "FPS 29".
- ✅ SKIRMISH AI (#2) ROOT CAUSE = missing DATA, not engine code. `SkirmishScripts.scb` (2.3MB,
  the AI's build/attack brain) + `MultiplayerScripts.scb` (10k, relationship/victory) are LOOSE
  files in `Data/Scripts/`, NOT in any .big → pack-assets.sh (bundles only .big) never included
  them → AI inert + reads neutral. FIX: pack-assets.sh now preloads `Data/Scripts@/Data/Scripts`
  under IN_GAME=1. Repack running. **CORRECTION to docs/RESULTS §4:** the `Player.cpp:905`
  build-list-copy plan is WRONG — build list comes from AIData.ini (in INIZH.big, already loaded)
  via AISkirmishPlayer::newMap(); keep `m_forceSkirmishAI=TRUE` + teamNumber=-1. "Select-but-not-
  command enemy" is CORRECT Generals behavior. Verify post-repack via `[SKIRMISH_DIAG]` console
  traces (want scriptCount=14) + AI building.
- ⏳ WIDESCREEN HUD (#6/#7): aspect agent still running.
- NOTE: my rebuilds target build/wasm-engine (Debug) for headless verify. FINAL STEP: produce a
  fresh RELEASE build (build/wasm-engine-rel) with ALL these commits and stage it for the user
  (assets.data with scripts is shared — both build dirs serve from build/wasm-engine/GeneralsMD).
- ⚠️ WIDESCREEN HUD (#6/#7) — DEFERRED (NOT applied), needs YOUR real-browser verification.
  Root cause (aspect agent, verified): our `SDL3Main.cpp` `__EMSCRIPTEN__` block injects
  `-xres/-yres` = the FULL widescreen canvas, so the 4:3-authored control bar is scaled with
  non-uniform x/y factors (ControlBarScheme.cpp:1043-1044 → ~33% wider than tall = distortion),
  and the tactical view is hard-coded to 0.80×height (GlobalData.cpp:864) which only meets the bar
  at 4:3 → black gap. The fork's aspect solution is the SAME code (they render native res and the
  4:3 HUD stretches too — a phone's ~2:1 tolerates it). BUT our fork uniquely has a pillarbox
  compositor (dx8wrapper.cpp:153-317, registered W3DDisplay.cpp:936, mouse-mapped SDL3Mouse.cpp:870
  → Pillarbox_Get_Rect). **Fix = keep internal res at 4:3 (height-driven) and let the existing
  pillarbox letterbox the whole 4:3 frame → HUD un-distorted, gap closed, black bars L/R.** One
  file: SDL3Main.cpp ~332-349, replace the `winW/winH` injection with a 4:3 height-driven xres/yres
  (see agent report / patch below). **WHY DEFERRED:** (1) can't verify headless — SwiftShader can't
  render/screenshot at non-4:3 (page.screenshot hangs at 1280x720; the user's real GPU browser is
  fine). (2) It changes the MOUSE-critical res injection (added specifically to stop click drift);
  clicks would then map through Pillarbox_Get_Rect — the path exists but must be verified in a real
  widescreen browser. Shipping an unverifiable input-regression blind while the user is away is the
  wrong call. Ready patch (paste into the `if (!userSetRes && winW>=640 && winH>=480)` block, replacing
  the winW/winH snprintf):
    int yres = winH & ~1;
    int xres = ((int)(yres * 4.0f/3.0f)) & ~1;              // 4:3, height-driven
    if (xres > winW) { xres = winW & ~1; yres = ((int)(xres * 3.0f/4.0f)) & ~1; }  // narrow → width-driven
    snprintf(xv, sizeof(xv), "%d", xres); snprintf(yv, sizeof(yv), "%d", yres);
  Then test in a widescreen browser: HUD un-distorted + no gap + bars L/R, AND clicks still land on
  units. If mouse drifts, check Pillarbox_Get_Rect returns CSS px (divides by s_pixelDensity,
  dx8wrapper.cpp:293-300). Alternative (full-bleed, no bars, riskier): uniform control-bar scale
  (ControlBarScheme.cpp:1043-1044) + tacticalHeight = displayHeight − controlBarPixelHeight.
- ⏸️ EXPLOSION SMOKE (#3) — not investigated; low priority. Likely just now-fully-animating at
  Release speed (particles are frame-budget-driven and were starved in the slow Debug build). If
  genuinely oversized, suspect particle size/lifetime scaled by frame-delta over-emitting at high
  FPS. Needs an in-browser explosion to judge.
