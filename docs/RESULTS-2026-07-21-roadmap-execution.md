# Results — 2026-07-21: Web roadmap autonomous execution (session 2)

Executing the approved web roadmap (`docs/superpowers/specs/2026-07-21-web-roadmap-design.md`)
autonomously: commit + verify each change, log to docs + memory. This note records what
landed, how it was verified, and the two verification walls that bound headless autonomy.

> **User-confirmed 2026-07-21:** played a full game, "looks quite good." This validates end
> to end — the map-cache/backdrop fix (A), intro-skip + menu (B1), 147-map picker (C), and a
> working AI opponent (D1: a full game vs the AI proves it builds and fights) — and confirms
> **no regression** from the broad ZH-over-base archive precedence change.

## ✅ A — Map cache foundation (DONE, verified)

Root cause (proven by runtime trace, not theory): on wasm the emscripten file_packager
flattens every `.big` into `/`, so archives load in ONE alphabetical pass with the engine's
default first-match-wins. Base-Generals `maps.big` sorts before `MapsZH.big` and won, so its
55-map `MapCache.ini` shadowed the ZH 150-map one — the ZH shell map `ShellMapMD` (not
`ShellMap1`) was absent → black backdrop + thin map list. **Fix:** force last-match-wins on
wasm (`StdBIGFileSystem::loadBigFilesFromDirectory`), so each `<name>ZH.big` overrides its
base `<name>.big` — retail precedence.

- Engine `f8946d8b5`, parent `02c733f`, doc §7 of RESULTS-2026-07-21-rendering-fixes `ff1d82f`.
- Verified: map cache **55 → 147**, `ShellMapMD` found, `m_shellMapOn` stays TRUE.
- Detail + method: memory `generals-dx8wasm-mapcache-precedence`.

## ✅ B slice 1 — Skip intro on menu boot (DONE, verified visually)

The Bink logo/sizzle intro isn't packaged on web and parked `GameClient::update` in the movie
branch for a long time before `showShellMap()`/`showShell()` ran. **Fix:** clear
`PlayIntro`/`PlaySizzle` for the no-`-file` boot (`GameEngine.cpp`), so the after-intro path
runs on frame one. Engine `55de2af26`, parent `44cc2f0`.

**Verified on the real GPU** (`scripts/cap-shot.mjs CAPGPU=1`): the main menu appears in ~60s
and the `ShellMapMD` 3D backdrop renders (coastal scene, ~58 FPS) — the backdrop that was
black for the entire project. No regression from the broad ZH-wins change.

## ✅ C — More maps (delivered by A)

The skirmish map picker (`populateMapListbox`) iterates `TheMapCache`, now 147 maps (was 55).
No separate code needed for the retail asset set; packaging extra maps is optional/future.

## ◑ D — AI difficulty (D2 landed; D1 runtime unverified)

**D2 (difficulty selection) — DONE** as a launch flag, since the skirmish setup UI isn't
wired on web yet. `-aidifficulty easy|medium|hard` (engine `ec36c7d85`, parent `9038975`)
drives both the AI slot skill (`SLOT_EASY/MED/BRUTAL_AI`) and the game difficulty
(`DIFFICULTY_EASY/NORMAL/HARD`, which scales AI handicap bonuses). `-stress` still forces
Brutal. Launcher: `EXTRA='-aidifficulty hard' MAP='...' node scripts/serve-game.mjs`.
Verified headless: `-aidifficulty hard` → `[SKIRMISH] AI difficulty=2`, playable USA-vs-Hard-AI
skirmish renders (HUD, base, minimap, ~24 FPS real GPU) with no regression.

### Original D analysis (build-list / D1):

- The AI build-list copy exists and looks correct: `AISkirmishPlayer::newMap()` duplicates the
  faction's `SkirmishBuildList` (from INI, packaged) and assigns it. Combined with
  `ForceSkirmishAI` (already set on the wasm `-file` path), the AI should build. The old
  "layer-2 build-list missing" note appears outdated — it's present.
- **Unverified:** whether the AI actually builds on wasm. Note the `-stress` path artificially
  spawns units (`wasm_stress_spawn`), so prior "unit growth" is NOT evidence of AI building.
  Confirming needs a *non-stress* skirmish run long enough for the Easy AI to build — slow
  under headless SwiftShader.
- **Difficulty selection** lives in the skirmish setup UI (menu). On web the game auto-launches
  a skirmish via `-file` with difficulty hardcoded (Easy, or Brutal under `-stress`). Making it
  user-selectable is either menu work (verification wall below) or exposing it as a launch
  param.

## New tooling

`scripts/cap-shot.mjs` — headless screenshot capture over the Chrome DevTools Protocol.
`CAPGPU=1` uses the real AMD GPU (ANGLE-GL, ~58 FPS, exposes GPU-only bugs); default is
SwiftShader. `CLICKS="x,y@ms;..."` navigates menus (see caveat). Collects console (incl.
worker `MAIN_THREAD_EM_ASM` logs) to a `.log`.

## Verification walls (bound what's doable headless-autonomous)

1. **Menu input**: synthetic CDP clicks reach the canvas and register hover (button
   highlights) but do NOT reliably *activate* the engine's SDL-driven buttons — so submenu
   flows (map-select, options, hide-campaign, skirmish difficulty) can't be reliably verified
   headlessly. Needs the real browser + human, or an engine-side input bridge.
2. **Headless skirmish speed**: SwiftShader runs ~5 FPS, so accumulating enough game-time to
   watch the AI build/fight is slow. Real-GPU headless (`CAPGPU=1`) helps but interaction is
   still limited by wall #1.

## Next (when the above walls are addressed)

B slices 2–5 (options menu, hide campaign/missions, in-game cinematics, live resize),
D2 (difficulty selection), replays, E (MP room-code), F (distribution). The remaining B/D UX
pieces are best verified in a live browser; E/F are larger standalone efforts.
