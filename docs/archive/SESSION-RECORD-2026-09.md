<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Session record — September 2026

Continues [`SESSION-RECORD-2026-08.md`](SESSION-RECORD-2026-08.md). For what works today read
[`STATUS.md`](../STATUS.md); for what is left read [`OPEN-ITEMS.md`](../OPEN-ITEMS.md); the lessons with
stable IDs are in [`LESSONS-2026-09-03.md`](LESSONS-2026-09-03.md).

---

## 1. What shipped, by day

**09-03 — the pre-publish review, the lost-mouse root cause, and release v0.1.0.** One long
session, three repos, three deploys.

- **SDK pre-publish review (dx8wasm).** A full read of the runtime and the recent commits before the
  repo went public. Found and fixed: 32-bit index buffers drawn as 16-bit (`DrawIndexedPrimitive`
  hard-coded `GL_UNSIGNED_SHORT`), `CopyRects` with no format or bounds checks, a one-past-the-end
  `Lock`, `Texture8::LockRect` ignoring its rect, `GetIndices` returning base 0, stage ≥ 2 textures
  and stream ≠ 0 buffers dropped silently (now counted; caps say `MaxStreams = 1`), path traversal
  in all seven ad-hoc static servers, a Range-parsing bug in the HTTPS dev server, and a licensing
  narrative that contradicted itself across five files. Record with lessons `PPR-1…8`:
  `dx8wasm/docs/RESULTS-2026-09-03-pre-publish-review.md`. Every fix carries a smoke that failed first.
- **§0o root-caused and fixed** — see §2 below. Engine `wasm-build` `f3fa53022` (diagnostics),
  `18b20447d` (fix); game repo `8ffbe68`, `583beeb` (gate, watchdog verdicts, docs).
- **Release changes.** Per-deployment credit line and default player name (`GX_WEB_CREDIT`,
  `GX_WEB_DEFAULT_PLAYER`; engine `89c3df118`, set in `scripts/build-engine.sh`), a migration for
  the saved `emscripten` name (engine `0144e4df8`), the About panel with GPL source links, EA
  non-affiliation lines and a build stamp, the tab title, the GPU-backend banner moved to the top edge,
  CI on Node 24 action releases (game repo `752b7b1`, `13b91e4`, `acf0aa7`).
- **Deploys.** Three to generals.fadilabib.com, each verified by the served wasm's md5 against the
  local build and by the page stamp; the last is release v0.1.0 (§3).

---

## 2. The input-loss investigation (§0o), as evidence

The player's report, 2026-09-03: in a skirmish, ESC → Options → ESC, then "the cursor still moved
but clicking didn't bring anything back". The page watchdog captured `hasFocus:false`, the canvas
still `document.activeElement`, a 678×1067 viewport.

1. **Instrument first.** Counters on every hop a left click takes — SDL's queue, the window
   manager's entry, the window manager's "used" exit — and per-second gauges for the state that can
   swallow a click: modal window (and whether it is still a live root), captor, grab, keyboard focus,
   `gui.quit_menu_visible`, `gui.options_open`, `gui.input_enabled`, `logic.paused`,
   `engine.active`. Plus `[gxwm]`/`[gxquit]` stderr traces on every modal-stack and ESC-menu
   transition.
2. **Drive the exact sequence on the real game.** `web-runtime/esc-options-input-test.mjs`: a
   menu-started skirmish, then scenario A (ESC → Options → ESC → ESC → probe click) and scenario B
   (the same with a 700×1000 resize while Options is open).
3. **Run 1.** Input survived A and B, but two readings did not fit: Options showed `gui.modal = 0`
   while visibly open, and after B's resize the gauges read `quitVis=0 paused=1 inputEn=0` with no
   menu on screen — a match that is paused with input disabled and nothing to unpause it from.
4. **Run 2, with traces.** `winSetModal REFUSED non-root id=5070` explained the first: the Options
   popup is never modal here (IL-03), so ESC goes to the in-game hotkey path. The B state came from
   `gx_rebuildHudForResolution`: it reopened Options first, then `destroyQuitMenu()` (leaves the match
   paused) and `ToggleQuitMenu()` to bring the ESC menu back — which saw the Options layout, closed it
   and returned (IL-04, IL-05, IL-06). `canOpenQuitMenu()` also needs SDL window focus, which docking
   DevTools removes, so ESC could not reopen the menu either.
5. **Fix and gate.** Rebuild the ESC menu before Options, put Options back only if the menu came
   back, unpause if it cannot. Scenario B green; the gate's final step clicks the menu's Return button
   at layout coordinates in each geometry, so position and delivery are asserted together (GT-30).
6. **What is proven and what is not.** Scenario B is a real dead state and matches every field of
   the player's capture; the plain sequence without a resize passes, so the player's exact key order
   is consistent with B but not proven identical. The player also recalls one loss during plain play
   with no menus, which no mechanism found explains; the Aug-30 console's forty audio-permission
   warnings while clicking say those clicks never reached the page, pointing at the browser or OS
   layer. The watchdog now names the layer (IL-07) if it recurs.

Two details had misled the earlier hunt: `logic.frame` advances while paused (IL-02), and the 08-28
red-check of this very path looked at the wrong thing (GT-31).

---

## 3. Release v0.1.0

Semantic versioning, pre-1.0: public and usable, interfaces not frozen. One build, three tags, the
fork's namespaced so it never collides with upstream's `GeneralsX-Beta-N`:

| Repo | Tag | Commit | Visibility |
|---|---|---|---|
| `fadi-labib/dx8wasm` | `v0.1.0` | `303f4db` | public since 2026-09-03 |
| `fadi-labib/GeneralsX` (`wasm-build`) | `web-v0.1.0` | `0144e4df8` | public |
| `fadi-labib/generals-dx8wasm` | `v0.1.0` | `acf0aa7` | public |

The page's About panel prints the same three hashes (`Build acf0aa7 · engine 0144e4df8 · dx8wasm
303f4db`), so a bug report and a tag name the same build. **Verify a deploy** by the served wasm's
md5 against `dist/GeneralsMD/GeneralsXZH.wasm` and by that stamp — never by the CLI's "ready".

What a player sees new in v0.1.0: the main-menu credit "GeneralsX built for Web -
generals.fadilabib.com"; a fresh or previously-defaulted lobby name of "Commander" (typed names
stay); an (i) button opening the About panel (who built it, GPL-3.0 with the three source links,
"not affiliated with or endorsed by Electronic Arts", "a modified version of GeneralsX", no assets
distributed, the build stamp); the tab title "GeneralsX - Zero Hour in the browser"; the GPU-backend
notice at the top edge instead of over the lobby's buttons.

---

## 4. Claims corrected this session

| Claim | Reality |
|---|---|
| 08-28 audit: "ESC→Options→resize menu-destroy does not reproduce" | Reproduces; the red-check watched Options stay visible, the failure was the ESC menu and the pause state underneath (GT-31). |
| Watchdog: "mouse idle while sim runs" means the game is not paused | `logic.frame` advances while paused; the report now carries `logic.paused` and the menu flags (IL-02). |
| Options is a modal menu | Its `winSetModal` is refused (non-root parent); ESC over it is the in-game hotkey path (IL-03). |
| "Deploying the new default fixes the player name" | Existing profiles had the old default *saved*; a migration was needed (IL-08). |
| SDK README: "extracted from EA", "36 smokes", OpenAL/WebRTC/WebGPU, six vendored libraries | Independent reimplementation; 43 smokes (count removed from prose); none of those features or libraries exist in the tree (RL-01, RL-04). |
| "Verified" pre-publish review by subagents | Real, but each finding was red-checked against the code before being fixed; one (`GetTexture` stage ≥ 2 returning `D3D_OK` with null) was judged harmless and left. |

---

## 5. Open, and the next task

- **In-play mouse loss without menus** — unexplained. When it recurs on v0.1.0, the console's
  `[gxinput] … -> {…}` verdict line names the layer that dropped the clicks and carries the engine
  state; that line is the next piece of evidence. Two facts still wanted from the player: what
  happened in the ten seconds before (fullscreen, F11, alt-tab, a popup), and whether ESC still
  opened the menu.
- 120 Hz sim-speed measurement and the Windows/Android captures ([`OPEN-ITEMS.md`](../OPEN-ITEMS.md)).
- SDK follow-ups noted, not done: `GetTexture(stage ≥ 2)` returns `D3D_OK` with null rather than
  `D3DERR_INVALIDCALL`; the half-pixel translation divides by the backbuffer, exact only for
  full-backbuffer viewports (documented in `device.cpp`).
