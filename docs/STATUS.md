# Status

Status as of v0.7.1 (2026-12-30). Newest sections come first; older ones keep their original wording and dates.

## v0.7.1 (2026-12-30)

- **Sound fixes:** the game is silent behind the ESC menu, and looping sounds come back after a pause or after sound was
  switched off and on.
- **Roads:** maps with more road pieces than the engine has room for no longer write past the end of its list. Found by
  reading the code; no such map was tried.
- **Engine synced with upstream** (15 changes): a crash in tunnel guarding, wrong bonuses after loading a save, damaged
  replay files. New in the GeneralsX menu, off by default and not measured in the browser: dynamic resolution.
- **Saved games from v0.5.2 load.**

## v0.7.0 (2026-12-28)

- **Firefox works:** import, sound, a skirmish, saving and loading, checked in a real window on Linux. Multiplayer in Firefox
  is untested ([`OPEN-ITEMS.md`](OPEN-ITEMS.md) §4f).
- **A repair can ask for the game folder again** and then copies only the damaged files.
- **Engine synced with upstream** (4 changes).

## v0.6.2 (2026-12-27)

- **Three more upstream fixes:** a crash when some spawned projectiles hit something, a damaged shadow list, and the
  engine's version number, which is now 1.4 instead of 1.0.
- **Older replays are marked as another version** in the replay menu, because the version number is stored in the replay.

## v0.6.1 (2026-12-27)

- **Maverick AI is stronger:** against Hard it now wins about as often as it loses (79 to 78 of 200 matches, 64 to 91
  before, [`DATASET.md`](DATASET.md)). Old replays with a Maverick player may play out differently.
- **Four more upstream fixes:** among them, the frame rate no longer stays at 30 after some cutscenes.

## v0.6.0 (2026-12-27)

- **The engine has everything from upstream GeneralsX** up to 2026-12-27, 113 changes. What the web build does not use is
  listed in [`UPSTREAM-SYNC.md`](UPSTREAM-SYNC.md); a daily job watches for new changes.
- **Replays from v0.5.x do not play back correctly**, because upstream changed the simulation. Saved games from v0.5.2 load.
- **Speed is about the same or a little better:** 24 paired matches, 0.70 against 0.73 ms of game logic per frame.
- **Checked:** the first mission of each campaign and a Challenge match start and run; nobody played them to the end.
- **Still not verified:** Windows, macOS, Edge, and a match between two home networks.

## v0.5.2 (2026-12-27)

- **Faster game logic, same simulation:** path searches and square roots ([`DATASET.md`](DATASET.md), "Stalls").
- **Movie sound has no more gaps** when the page is briefly busy ([`VIDEO.md`](VIDEO.md)).

## v0.5.1 (2026-12-27)

- **Maverick AI is stronger:** it no longer spends its opening on too many supply centers. Against Hard it wins 42% of the
  decided matches instead of 28% (300 matches each, [`DATASET.md`](DATASET.md)). Hard is still stronger. Old replays with
  a Maverick player may play out differently.

## v0.5.0 (2026-12-27)

- **Videos:** the import wizard can install the intro, campaign and Challenge movies (optional, off by default).
- **Loading screens show their progress.** The browser used to show them black or frozen.
- **Fewer stutters** when a building type first appears: faction models load with the match, except on touch devices.
- **Playing against Claude:** `scripts/play-vs-claude.sh`; more orders, clearer replies, and it knows when a match ends.
- **Maverick AI** searches less for supply places. Old replays with a Maverick player may play out differently.
- **Still not verified:** Windows, macOS, Edge, and a match between two home networks.

## v0.4.0 (2026-12-25)

- **Save backup:** the (i) panel downloads saves, replays and settings as one zip, and restores them.
- **Multiplayer version check:** a join between two different builds is refused, and the player is told to reload.
- **The post-processing checkbox is hidden**, because it does nothing on WebGL2 (#35).
- **Still not verified:** Windows, macOS, Edge, and a match between two home networks.

## Since v0.3.0: releases v0.3.1 to v0.3.8

- **Clicks and keys no longer stop working** (v0.3.5). SDL3 was built without thread support, so its
  event queue could break. It hit about 1 in 25 three-minute matches.
- **Imports are verified** (v0.3.6): each file is hashed, read back and hashed again. Missing archives,
  non-English installs and low disk space are reported before anything is copied.
- **Engine fixes from a sanitizer pass** (v0.3.6), including a 64 KB engine stack that map loading overran.
- **Memory no longer grows with every match** (v0.3.7); decoded audio was not being freed.
- **"Report a problem"** in the (i) panel (v0.3.2) opens a report you can read before sending.
- **The package import no longer crashes** when its buttons are clicked twice (v0.3.8).
- **Gameplay data collection** exists in the code but is switched off on the public site.
- **Not verified:** Windows, macOS, and a match between two home networks.

## Since 2026-12-12 — release v0.3.0

- **Source is public** under GPL-3.0-or-later, with a LICENSE, a third-party inventory, a privacy
  page ([`PRIVACY.md`](PRIVACY.md)), a security policy and issue templates.
- **Engine merged with upstream again** (128 commits, to `7de069bf8`): Maverick AI difficulty,
  tabbed GeneralsX options, 60 Hz replay playback, rescaled wheel zoom, more keys recognised,
  savegame and special-power fixes. Upstream now carries its own WebGPU browser port; its hooks are
  compiled out of this build.
- **A per-match memory leak is gone.** The v0.2.0 engine grew the heap by about 213 MB per skirmish
  (measured by the new soak test); the merged engine holds it flat.
- **New option:** GeneralsX Options, Audio tab, "Play Audio in Background". On by default on the web.
- **Multiplayer bar:** who you are connected to and whether the host was verified stays on screen;
  a wrong host code is reported instead of waiting forever; TURN/STUN servers can be set at build time.
- **The About panel is reachable during the first-run wizard** and links Privacy and Report a bug.
- **New gates:** `mp-bar-e2e-test`, `site-smoke-test` (also runs against a deployed site with
  `SITE_URL=`), `skirmish-soak-test`.
- **Save compatibility:** saves written by v0.3.0 store strings differently and may not load in
  v0.2.0. Older saves load in v0.3.0.
- **CI:** GitHub Actions runs the fast checks (`scripts/ci.sh` without `CI_HEAVY`: guardrails and engine-free suites) on every push and pull request. The GPU, engine and multiplayer gates (`CI_HEAVY=1`) run locally before a release.
- Record: [`SESSION-RECORD-2026-12.md`](archive/SESSION-RECORD-2026-12.md).

## Core state (verified 2026-07-26, still the baseline)

*Verified 2026-07-26; see "Since 2026-07-26" for what changed through 2026-08-06.*

The GeneralsX Zero Hour engine builds under Emscripten against the dx8wasm D3D8
backend and runs a real, playable build.

**Confirmed working (verified live or headless):**
- **Boots to the shell menu** with the correct ZH backdrop (D3D8→WebGL2).
- **Skirmish** with working AI opponents; `-aidifficulty easy|medium|hard`.
- **147 maps** in the picker (map-cache/archive-precedence fix).
- **Multiplayer** — a full 2-player WebRTC LAN match, clock-synced lockstep,
  room-code invite links, self-hosted signaling broker. See **[MULTIPLAYER.md](MULTIPLAYER.md)**.
  Tested so far: multi-tab and multi-context transport and lobby-driven matches on one machine
  (below). A match between two people on different home networks has **not been verified yet**;
  reports are welcome.
- **Audio** — ✅ user-confirmed live (OpenAL + minimal Emscripten FFmpeg).
- **Persistent player data** — saved games, replays and `options.ini` survive a reload
  (IDBFS mount at `/gxuser`; `web-runtime/user-data-test.mjs`). Before this they were
  written into MEMFS and lost on every reload.
- **4-player multiplayer transport** — full mesh, broadcast, joiner↔joiner unicast and
  drop/rejoin all verified (`web-runtime/mp-mesh-n.mjs`, 26/26).
- **3- and 4-player matches driven through the lobby GUI** — Main Menu → LAN lobby → host →
  join → launch, with every instance asserted to be in the *same* match: the `logic.frame`
  counter resets, match traffic appears on port 8088, and the lockstep spread stays at
  11–27 frames (`web-runtime/mp-lobby-n.mjs`).
- **Lossy links survive** — a 30%-loss channel is no longer mistaken for a dead one, and the
  full recovery ladder (keepalive death → ICE restart → re-dial) is exercised
  (`web-runtime/mp-loss-test.mjs`).
- **Campaign missions** — `MAP='maps\USA01.map' EXTRA='-campaign'` runs a real single-player
  mission with its own scripts and objectives.
- **Authentic cursors** (`.ico`/`.cur` decoder) and **smooth fonts** (bilinear).
- Render fixes: transparency/16-bit, infantry lighting, widescreen, camera-on-start,
  HUD/terrain seam, texture filtering/mipmaps, radar recenter, particle/smoke.
- **Release engine** — 8.6 MB wasm / **3.1 MB gzipped** (`BUILD_TYPE=Release`).
  The Debug default is 74.6 MB / 23.5 MB gzipped and much slower; ship Release.
- **Frame rate depends on Chrome's ANGLE backend, not on the GPU** ⚠️ — measured 2026-08-06 on an
  RTX 4080 SUPER + i9-14900K, live skirmish, full 22-archive bundle:

  | Step | `frame.client` | fps | GPU state |
  |---|---|---|---|
  | OpenGL (Chrome's Linux default) | 31.5 ms | **32** | P8, 210 MHz, 10 W — *idle* |
  | **+ `--use-angle=vulkan`** | 11.2 ms | 89 | P0, 2715 MHz, 55 W |
  | **+ `GL_DYNAMIC_DRAW`** (dx8wasm `7755c29`) | **7.7 ms** | **130** | |

  **4.1×**, no game code touched.

- **Buffer uploads are no longer the frame** ✅ — **2026-08-07** (`dx8wasm` `a17be3e`).
  `GLBuffer::Unlock` now honours the range `Lock` was given instead of re-sending the whole staging
  vector. Same RTX 4080 SUPER, same scene, both backends:

  | per frame | ANGLE=opengl | ANGLE=vulkan |
  |---|---|---|
  | **`frame.client`** | 24.96 → **5.43 ms** | 8.69 → **5.74 ms** |
  | **frames/sec (measured)** | 33.8 → **59.3** (browser rAF cap) | — |
  | `gl.buf_upload_ms` | 22.75 → **0.375** (−98.4%) | 5.25 → **0.379** (−92.8%) |
  | bytes uploaded | 49.8 MB → **2.0 MB** | |
  | `gl.buf_waste_ratio` | 28.1 → **1.000** | 1.000 |

  **The backend gap collapsed from 2.9× to 1.06×** (5.43 vs 5.74 ms). The cost that made Chrome's
  ANGLE backend matter *was* the whole-buffer respecification, so the finding above — that frame rate
  depends on a browser flag more than on the GPU — is now largely dissolved. `web/gl-backend.js`'s
  banner **no longer quantifies the difference at all**, and a gate stops the claim returning: a
  measured constant in UI is a claim with no owner, and this one shipped to players as an instruction
  after its premise was deleted (`AB-16`). Still unmeasured: a second GPU vendor, and a live skirmish
  rather than the menu.

  Measured GL cost per frame **24.58 → 2.88 ms (8.5×)**. The engine's dynamic VB is a ring
  sub-allocator locking ~24 KB of a ~672 KB buffer, so nearly every byte re-sent was already on the
  GPU. **`gl.buf_waste_ratio` now sits at 1.0 in every capture and is a standing regression
  detector.** The frame is no longer dominated by any single measured GL term, so the next
  performance question must start from a fresh measurement rather than from this one.

  Method matters here as much as the number: the fix was gated on **two** conditions fixed in
  advance, and the second (*does the cost scale with bytes at all, or is it fixed per call?*) is the
  one that could have killed it — see `IM-04` in
  **[LESSONS-2026-08-07.md](archive/LESSONS-2026-08-07.md)**.
  Full evidence: **[RESULTS-2026-08-07-buffer-upload-ranges.md](archive/RESULTS-2026-08-07-buffer-upload-ranges.md)**.

  **About a third of the saving relocated rather than vanished** — per-draw-call cost rose
  2.2 → 4.0 µs (GL) and 2.4 → 4.2 µs (Vulkan), because patching a buffer in place makes the driver
  synchronise where a full respecify let it orphan. Not recoverable here: WebGL2 has no buffer
  mapping and emscripten's `glMapBufferRange` rejects `GL_MAP_UNSYNCHRONIZED_BIT` (`AB-14`,
  `AB-18`). The sub-range path is now covered by a mutation-tested smoke (`buffer_range_smoke`).

  ✅ **The in-game render is now proven identical.** `-noshellmap` gives a static, deterministic menu;
  `web-runtime/pixel-proof.mjs` masks the FPS/clock strip and compares. Baseline and fixed builds —
  provably different, waste ratio **128.16 vs 1.00** — render **pixel-identically**, with coverage
  checked from the same run (49.4 uploads/frame, `gl.buf_whole_locks` = 0, so every upload took the
  path under test). CI_HEAVY gates determinism and coverage; the before/after comparison itself stays
  **manual**, because a reference PNG is EA artwork and this repo ships no game data (`GT-16`…`GT-19`).

  ⚠️ Still unestablished: the backend convergence is NVIDIA-only and menu-only, where `AB-04`'s
  original 2.3× was a live skirmish.

- **The frame accounts for itself again — and the port is browser-rAF-capped, not CPU-bound** ✅ — **2026-08-07**
  (engine `0bc86c21a`). Eleven per-second gauges around the phases of `GameClient::update()`, which
  is what `frame.client` wraps. **99.7% accounted, residual +0.3%.**

  | phase | ms | % of `frame.client` |
  |---|---|---|
  | **`client.display_draw_ms`** | **4.687** | **96.6%** — the 3D render, contains every GL call |
  | `client.drawables_ms` | 0.117 | 2.4% |
  | everything else (input, UI, shell, terrain, strings, window, video) | <0.04 | <1% |

  **The missing time was never spread across the client frame — it is all inside
  `TheDisplay->DRAW()`.** Inside that: **2.27 ms of GL calls against 2.42 ms of non-GL scene work**
  (traversal, culling, render-list building). That scene work has no breakdown — and is **marked
  do-not-start**, for the reason two paragraphs down.

  ⚠️ **CORRECTION — the port runs at ~60 fps, not 184.** Counting `frame.client` spans per emission
  window gives the real rate: **33.8 → 59.3 fps** (max 61), matching the on-screen counter's 37 → 58.
  An earlier line here read `1000/frame.client` as fps; that was ~true while uploads dominated
  (`frame.client` ≈ 84% of the wall-clock frame) and became **3× wrong** once the fix made it 29%
  (`IM-15`).

  **The cap is the browser's rAF cadence, not the engine's own limiter** — removing it
  (`--disable-gpu-vsync --disable-frame-rate-limit`) raises the rate. Both mechanisms
  predicted exactly 60 (`emscripten_set_main_loop(…, 0, …)`, and `m_framesPerSecondLimit = 60` with
  `FramePacer::update()`), which is why it was measured rather than read (`AB-23`).
  ⚠️ The uncapped *number* moved between sessions: **88 fps on 2026-08-07, 199–202 fps on
  2026-08-08** on the same machine and scene; the 08-07 rig was unrecorded and Chrome updated in
  between (`AB-30`, `IM-19`). The 08-08 runs are the reproducible ones.

  **Validated against a real battle, not just the menu** (`-stress`, up to 400 units in combat, 271
  windows): fps **min 57 / median 61, zero windows below 55**; `frame.client` **3.766 ms of a 16.67 ms
  budget** at the busiest 10%; `display_draw` still 91.5%; `drawables_ms` 2.4% → **4.7%**. Both
  pre-registered falsification conditions held, so the conclusions below are **not menu artifacts**
  (`AB-28`). Surprise: **a 400-unit battle costs LESS per client frame than the main menu** — the
  shell map is a full 3D scene, a battle view is mostly terrain (`AB-29`).

  **The port is not GPU-bound — measured on the GPU itself (2026-08-08).** The `gl.gpu_ms` timer
  gauge (`EXT_disjoint_timer_query_webgl2`) puts GPU execution at **2.0 ms of a ~5.0 ms uncapped
  frame at 21–46% utilization**. Engine CPU is **67%** of the uncapped frame (client 2.87 + logic
  0.45 + present 0.03 of 5.03 ms) — the *inverse* of `AB-24`'s 33.5%, whose 7.56 ms out-of-engine
  gap and 120 fps ceiling were derived from the unreproducible 88 and are dead (`AB-31`, `AB-30`).
  The out-of-engine residual is ~1.7 ms of browser scheduling/compositing. Capped, the same scene
  costs 8.67 ms of GPU time — idle-clock inflation, 4×, compare like-for-like rates only
  (`AB-32`). Consequence: **the scene-work breakdown stays do-not-start at 60 Hz** (`IM-16`), and
  becomes the *first* item only if a high-refresh target ever exists. **No open performance
  question remains on this rig.**
  Full evidence: **[RESULTS-2026-08-08-gpu-frame-time.md](archive/RESULTS-2026-08-08-gpu-frame-time.md)**,
  building on **[RESULTS-2026-08-07-client-frame-phases.md](archive/RESULTS-2026-08-07-client-frame-phases.md)**.
  ⚠️ **What none of this establishes** — including two claims from that session that did not hold up:
  **[VERIFICATION-GAPS-2026-08-07.md](archive/VERIFICATION-GAPS-2026-08-07.md)**.

  The port was **CPU-bound in the graphics layer, not GPU-bound** — under OpenGL the 4080 sat at
  *idle clocks* (P8 / 210 MHz / 10 W) mid-skirmish, which is why a machine with an integrated AMD
  GPU on Mesa beat it. Draw calls are **1.9%** — an earlier version of this line blamed
  per-draw-call overhead and was wrong by an order of magnitude, which is recorded rather than
  quietly edited (`AB-05`). The flat "60 FPS" claim that used to sit here was true only on a cheap
  backend and made 30 FPS look like a regression it was not.
  Measurements, and the six hypotheses eliminated on the way:
  **[RESULTS-2026-08-06-angle-backend.md](archive/RESULTS-2026-08-06-angle-backend.md)**.
  What Windows/Android need:
  **[RESULTS-2026-08-07-frame-cost-and-platforms.md](archive/RESULTS-2026-08-07-frame-cost-and-platforms.md)**.
- **Distribution** — static-host build (COI service worker supplies COOP/COEP) and
  **BYO-assets** (import your own install into OPFS; ships no game data). See **[DISTRIBUTION.md](DISTRIBUTION.md)**.
- **On-demand OPFS reads** (`?opfs=1`, BYO path) — archives are read from storage instead of held in
  memory: **1133 MiB → 0** of archive resident in the wasm heap, whole-browser Pss **1892 → 807 MiB**
  (retail set, boot to menu, desktop Chrome). Falls back to the in-memory copy if anything is
  unavailable, so it is opt-in and safe. Untried on any phone —
  **[RESULTS-2026-08-05-opfs-ondemand-reads.md](archive/RESULTS-2026-08-05-opfs-ondemand-reads.md)**.

- **BYO first-run wizard** (2026-08-06) — the one-button picker is now an eight-step flow: a browser
  capability check that fails Firefox/Safari up front with a reason, folder selection, choosing what
  to install with sizes measured from *that* install, a review, the import. Every later boot verifies
  the installed data against a manifest by byte size and offers a **targeted repair** instead of a
  multi-GB re-import; pre-wizard installs are adopted, not re-imported. **On-demand OPFS reads are
  now the DEFAULT** (`?opfs=0` opts out) — verified with no query string at `opfs.read.count = 2201`.
  12 suites in CI. **[RESULTS-2026-08-06-byo-wizard-and-findings.md](archive/RESULTS-2026-08-06-byo-wizard-and-findings.md)**.

**Not confirmed / parked (see [OPEN-ITEMS.md](OPEN-ITEMS.md) for the full backlog):**
- **Video / Bink cinematics:** optional in the import wizard since 2026-12-27. The intro, campaign
  and Challenge movies play with picture and sound in headless Chrome, and their sound stops before the mission
  starts. Nobody has watched them live yet. Needs an engine release. See **[VIDEO.md](VIDEO.md)**.
- **A bundle over ~2 GB silently loses half its data** (found 2026-08-06) — `file_packager` splits it
  and the page injects only the first chunk, so the engine boots into missing data and dies. The
  shipped 1.27 GiB bundle is under the threshold; adding the full movie set crosses it.
  [OPEN-ITEMS.md](OPEN-ITEMS.md) §2.
- **Campaign *from the menu*** — the missions themselves work (USA01 verified end-to-end via
  `-campaign`: 1036 objects, 9 players, correct camera and HUD). What is unverified is
  starting one by clicking through the shell menus, and mission-to-mission progression.
- **Replay menu** — the only one of the three still undriven. **Options and Save/Load menus are
  now driven headlessly and gated** (`options-roundtrip-test.mjs`, `save-load-test.mjs`); the
  save/load harness clicks six gadgets per run through menus, listbox rows and modal confirms,
  and asserts the *restore* (the simulation clock rewinds to the saved frame), not merely that a
  load ran. The old "headless cannot activate SDL buttons" caveat that used to sit here is
  **dead** — three input defects were found and fixed (`INPUT-WALL-wasm.md`). D2 (the replay menu)
  is specified but unbuilt: `SESSION-RECORD-2026-08.md` §4.
- **A live 3–4 player match** — the transport is proven; four instances through the lobby
  GUI into a real match is not.
- **Touch controls** — built and gesture-verified (tap / hold=right-click / pinch / two-finger
  scroll), but never used on an actual phone, so the tuning is unvalidated.
  ([`MANUAL-TESTS.md`](MANUAL-TESTS.md) T1/T3.)
- **LLM General** (v1 merged 2026-09-23, v2 merged 2026-09-29; opt-in behind `-control`/`-bridge`;
  the whole story is [`LLM-GENERAL-JOURNEY.md`](archive/LLM-GENERAL-JOURNEY.md)) — an MCP server lets a model steer the skirmish AI's build list, team
  priorities, attacks, scouting and direct build/train orders through a `/control` WebSocket into
  the engine's `ControlBridge`, with real combat awareness (`under_attack`, `attackers_this_match`,
  losses), a `build_plan` snapshot (with `under_construction`), a `team_queue` snapshot, a
  reload-safe `match_id` and game-time `wait` (interrupted by a match reset, cancellable, its
  consumed loss deltas carried match_id-safe to the next reply). Nine tools; every result is a
  short plain-text report plus compact JSON (no `structuredContent`), with `changes` since the last
  look and six factual `alerts`, a slim snapshot (alias-only `map.regions`, `list_regions` for the
  raw names) and a one-call loop (`wait` returns the state). Machine-verified: every wire test and a
  scripted end-to-end match (both `-control` and `-bridge`) on the real GPU
  (an earlier results log, "v2 verification", repo `e82c3cf`, engine
  `684a873a3`; E2E again at `b80bfad`), plus the engine-free unit suite (`tools/mcp-general`,
  no browser or engine needed). Three unattended
  model-driven matches (headless Claude Code, 2026-09-28): one **lost**, with `match` flipping and
  the model stopping by itself; one cut short when the game stopped answering while China was
  winning (cause unknown, the win path itself since ruled out); one **won** (run 4, repo
  `bd978b5`, engine `c859036d0`), `match` flipping to `won` and the model stopping by itself —
  both terminal states are now proven live. **No human has watched a model play a full match yet**
  — the one check still outstanding after the merge — and the remaining findings are in
  [`OPEN-ITEMS.md` §LG](OPEN-ITEMS.md).
  Reference: [`LLM-GENERAL.md`](LLM-GENERAL.md).

**Since 2026-07-26, in brief** (full narrative: [`SESSION-RECORD-2026-08.md`](archive/SESSION-RECORD-2026-08.md)):
- **Asset bundle 2.10 GB → 1.27 GiB** and signed off after a full play-through; the remaining size
  levers were explicitly declined ([`ASSET-SIZE.md`](ASSET-SIZE.md)).
- **Telemetry gained a `gauge` record kind**, and the engine emits `logic.frame` — which is what
  makes a saved-game restore provable from outside the engine ([`TELEMETRY.md`](TELEMETRY.md)).
- **The "mobile is blocked by the fixed heap" diagnosis was wrong** and is retracted: a Release
  engine at `GX_HEAP_MB=256` runs a full 60 FPS skirmish on the 1.27 GiB bundle, because MEMFS
  references the JS-side fetch buffer instead of copying into wasm memory. Mobile's real cost is
  that JS-side buffer — ~1× the bundle, resident for the session. See
  [`OPEN-ITEMS.md`](OPEN-ITEMS.md) §1c.
- **The transient ~2× download peak is gone** (`Module.getPreloadedPackage` in
  `web/game-html.mjs`): 3.10 → 1.66 GiB peak Pss on the 1.27 GiB bundle, throttled to 60 MB/s.
  Measure it with `scripts/mem-peak.mjs` — and always throttle, because over localhost the fix
  measures as worthless for a reason that has nothing to do with the fix
  ([`ASSET-SIZE.md`](ASSET-SIZE.md#why-this-still-matters-mobile)).
- **On-demand OPFS reads are not blocked** — the second untested claim of that week, also false.
  The engine thread is a worker, sync access handles open there, and reads run at 1385 MB/s while
  the thread is blocked in wasm (`scripts/opfs-probe/`). ✅ **Built the same day** for the BYO path;
  the measured result is in the feature list above. One correction that survived into the design: a
  `read()` syscall's JS handler runs on the **main** browser thread, so this could not be an
  Emscripten filesystem backend — it intercepts at the engine's file layer instead.
- **Gadget coordinates are derived from the game's own `.wnd` layouts** (`scripts/wnd-coords.mjs`)
  rather than read off screenshots, so a layout or canvas change fails calibration loudly.

Run it: `scripts/build-engine.sh z_generals` then `node scripts/serve-game.mjs` →
open the printed URL (needs the retail `.big` data bundled once via
`scripts/pack-assets.sh`; the data is never committed).

This file and `OPEN-ITEMS.md` are the public record.
Standing caveat: the `.scb` exe-CRC stays skipped on wasm (early-init MEMFS-proxy
limitation — see [RESULTS-hud-and-slowdown.md](archive/RESULTS-hud-and-slowdown.md)).

---

## Since 2026-11-15 — release v0.2.0

- **Engine merged with upstream GeneralsX** (711 commits; [`OPEN-ITEMS.md`](OPEN-ITEMS.md) §UP). The
  GeneralsX menu entry and options screen (`generalsx.big`) now ship to the browser.
- **The main menu shows at boot** with no input needed.
- **Multiplayer you can verify:** each player's identity is a WebRTC certificate fingerprint. Join
  by invite link, or by room key + a 10-character **host code**, in one box, with display names.
  Hand-typed keys alone still work and are marked unverified. Details:
  [`SECURITY-MP.md`](SECURITY-MP.md).
- **Firefox boots and plays** the packed build, gated in CI. BYO import was still Chromium-only (until v0.7.0).
- **Fixed:** the `-stress` heap corruption (§HEAP), the dx8wasm pixel-shader vtable order, the libc++
  link mismatch, the 1-in-3 replay-gate flake, and build scripts that failed silently without
  `emcc` on PATH.
- Record: [`SESSION-RECORD-2026-11.md`](archive/SESSION-RECORD-2026-11.md).

## Since 2026-09-03 — release v0.1.0

- **The lost-mouse bug (§0o) is root-caused and fixed:** a browser resize while the ESC menu and
  Options were open (DevTools docking is one) rebuilt the menus in the wrong order and left the match
  paused, input disabled, no menu on screen. The ESC menu now comes back first and the match is
  unpaused if it cannot. Gate: `esc-options-input-test.mjs`. One occurrence during plain play is
  still unexplained; the page watchdog now names the layer that dropped a click.
- **First public release, tagged in all three repos** (`v0.1.0`, engine `web-v0.1.0`, dx8wasm
  `v0.1.0`, the last made public that day). The page's About panel prints the deployed triple.
- **Branding:** main-menu credit line and default lobby name are per-deployment build strings
  (`GX_WEB_CREDIT`, `GX_WEB_DEFAULT_PLAYER`, with a migration for the saved old default), tab title
  "GeneralsX - Zero Hour in the browser", GPU-backend notice moved to the top edge off the lobby's
  buttons.
- **Engine diagnostics kept:** per-hop click counters and `gui.*` / `logic.paused` / `engine.active`
  gauges; `[gxwm]` / `[gxquit]` traces on every modal-stack and ESC-menu transition.
- Record: [`SESSION-RECORD-2026-09.md`](archive/SESSION-RECORD-2026-09.md); lessons `IL`, `GT-30…33`, `RL`
  in [`LESSONS-2026-09-03.md`](archive/LESSONS-2026-09-03.md).

## History — bring-up harness ✅

*(The section below predates the engine integration; kept for the record.)*

## Done — bring-up harness ✅

`bringup/bringup.cpp` drives the **dx8wasm SDK** exactly as the Generals engine
will — through the public surface only (`dx8wasm_init` + `dx8wasm_pump`, the stock
D3D8 API, and the compatlib `windows.h` timer) — and renders a lit+textured 3D
quad plus a 2D HUD in a real browser main loop. It builds against dx8wasm as an
external dependency (`CMakeLists.txt` compiles the SDK's libraries from
`../dx8wasm`), so this proves, **before** the ~500k-LOC game tree is wired in:

- the SDK links and its headers coexist (`d3d8.h` + `contract.h` + `compatlib/win32.h`),
- the full D3D8 device works when driven like an engine (device → lit textured
  `DrawIndexedPrimitive` → `DrawPrimitiveUP` → `Present`),
- the CMake seam pattern (build dx8wasm libs, link them) works.

Run it: `node scripts/serve.mjs` → http://127.0.0.1:8090 (or `--shot out.png`).

## Next — wire the Generals tree

The integration seam is a single point (see [`../PLAN.md`](../PLAN.md)): Generals
routes all D3D8 through `DX8Wrapper` (`Core/Libraries/Source/WWVegas/WW3D2/
dx8wrapper.cpp`), which resolves `Direct3DCreate8` at one swap point that every
platform substitutes a backend at (Windows=real d3d8, others=DXVK, existing
WASM=in-tree `d3d8webgl`). We substitute **dx8wasm**.

1. **Baseline tree.** Clone **`fbraz3/GeneralsX`** — the authoritative
   cross-platform upstream (CompatLib + SDL + the DXVK backend-swap seam). Both the
   Mac-iOS-iPad and WASM ports are third-party ports — behavioural references only,
   never extracted. Decide copy vs submodule vs in-place reference; wire it under
   this project's emscripten build.
2. **Header reconciliation (Phase A tail).** The engine compiles against DXVK's
   `native/directx` d3d8 headers; dx8wasm's `d3d8.h` is now the full standard COM
   vtable (done), but the two headers must produce the *same* vtable so calls
   dispatch correctly. Resolve by having the engine's TUs and dx8wasm agree on one
   d3d8.h (adopt dx8wasm's, or verify ABI-identical). Shake this out with a
   **dx8wrapper-only** compile before the full engine.
3. **CMake seam.** `cmake/dx8-seam.cmake` (skeleton here) points the engine's
   `CompatLib` `d3d8lib` INTERFACE target at `dx8wasm_backend` for the wasm build,
   so `dx8wrapper.cpp` + the direct users (`W3DDisplay.cpp`, shadow subsystem)
   bind to dx8wasm unchanged.
4. **Context model (Phase B).** The WASM port creates its WebGL2 context on a
   `PROXY_TO_PTHREAD` worker via `emscripten_webgl_create_context("#canvas")`
   (OffscreenCanvas); dx8wasm's platform layer currently uses SDL `SDL_GL_*`.
   Reconcile — likely a wasm-native context path in dx8wasm's platform layer.
5. **First frame → menu.** Reuse the WASM port's entry (`WebMain.cpp`), main loop
   (`GameEngine::execute` → `emscripten_set_main_loop`), OPFS/WASMFS assets, SDL3
   input, OpenAL audio (studied/re-derived). Target the menu first — 2D `XYZRHW`
   UI, dx8wasm's strongest path. Turn on `dx8wasm_set_unhandled_callback`; each gap
   it prints is a dx8wasm feature to add.

## Known remaining dx8wasm gaps for Generals (drive via coverage)

Second texture stage (terrain lightmaps), more `D3DTSS_*`/`D3DRS_*`, more FVF
(multi-texcoord), surfaces/depth-stencil objects, more formats (R5G6B5/DXT),
`.pso` pixel shaders. Most work lands in **dx8wasm** (the SDK), not here.
