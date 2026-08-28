# Session record — August 2026

One record replacing four dated handovers (`HANDOVER-2026-08-01.md`,
`HANDOVER-2026-08-01-remaining-work.md`, `HANDOVER-2026-08-04.md`, `HANDOVER-2026-08-05.md`), which
had grown to ~1600 lines with load-bearing cross-references between them. Nothing is lost: the
originals are in git history, the reusable *guidance* moved to
[`HARNESS-TRAPS.md`](HARNESS-TRAPS.md), and everything still live — the D2 build sheet, the menu
coordinates, the parked root causes, the confidence levels — is preserved below.

**This is history plus still-unbuilt specs.** For what works today read [`STATUS.md`](STATUS.md); for
what is left read [`OPEN-ITEMS.md`](OPEN-ITEMS.md); before writing a test read
[`HARNESS-TRAPS.md`](HARNESS-TRAPS.md).

---

## 1. What shipped, by day

**08-01 — closed the verification backlog (Tiers A and B).** Backend link flags made explicit;
telemetry drained *before* the context-loss bail-out; the heavy CI path made runnable and then run
green end to end **for the first time** — it had never been able to pass on a clean machine, because
three of its gates spawn their own server and three others silently assumed a human had already
started one. Two input defects settled by A/B knobs left committed in the gates: a touch tap needed
**pointer** events, not `MouseEvent`, and the "eaten first click" was the shell's hidden-menu reveal
gate. Full record: [`RESULTS-2026-08-01-close-the-backlog.md`](RESULTS-2026-08-01-close-the-backlog.md).

**08-04 — Tier C (the bundle) and D1 (save/load UI).** Assets 2.10 → 1.27 GiB with byte-identical
textures and 22.05 kHz audio. The **save/load UI driven end to end in a real match**, asserted by two
independent oracles (§2). A telemetry **gauge** record kind added so a simulation frame number could be
sampled — which is what made a restore provable. And the heap myth was refuted: a Release engine at
`GX_HEAP_MB=256` runs a full 60 FPS match on the 1295.64 MiB bundle, a heap one *fifth* the bundle,
because MEMFS stores a *reference* into the JS-side fetch buffer. Mobile had been parked behind that
claim for weeks; one 15-second relink disproved it.

**08-05 (day) — OPEN-ITEMS items 2–7.** D3: 3- and 4-player matches driven through the lobby GUI and
asserted, not eyeballed. A real lossy-link defect found and fixed (keepalive declared a 30%-loss link
dead while it was still delivering traffic — `_kaMisses` now resets on *any* inbound frame, not just
pongs). Static-host `BROKER=` so a deployment needs no public broker. The timestep clamp proven, and
its premise corrected: the engine loop uses the **worker's** rAF, not the page's. CI-fires-on-a-runner
proven. And the "don't tell the user" text traced to the CLI's own file-changed notice — not an
injection.

**08-05 (evening) — on-demand OPFS archive reads, designed and built the same session.** Archive
bytes resident in the wasm heap **1133 MiB → 0**, whole-browser Pss **1892 → 807 MiB**. Full execution
record, including the five places the plan was wrong:
[`RESULTS-2026-08-05-opfs-ondemand-reads.md`](RESULTS-2026-08-05-opfs-ondemand-reads.md).

**08-06 — documentation pass** (this file, `HARNESS-TRAPS.md`, the SDK's public-surface entry for the
OPFS bridge).

**08-27 — first public deployment, and the things a real player hits in the first hour.** The BYO
static export went to Vercel as `generals-web` and `generals.fadilabib.com` (GoDaddy CNAME, TLS via
Vercel). Then, in the order a player finds them: the site root 404'd (`d9edd08`); Ctrl+1..9 switched
browser tabs instead of assigning control groups — a capture-phase `keydown` guard for what a page may
claim plus the Keyboard Lock API in fullscreen for what it may not (`d999419`, the ⛶ button); cursors
pointed at their top-left pixel, not their hotspot (engine `bac8df483`, gated by counters at boot);
a single-file `.gxpkg` import for the wizard and a tool to rebuild a wizard-importable folder from
the packed bundle (`761180d`, `198c7c9`); the wizard boots in place instead of reloading — which was
also spending the click that unlocks audio (`5e3fe1d`). And the first fullscreen report: the canvas
backing followed every page resize because the wasm window carried `SDL_WINDOW_RESIZABLE` (engine
`dd771d95c`, `73f5aba`). The **deploy pitfall** learned the hard way the next morning: `build-static`
wipes `dist/.vercel/`, so `vercel deploy` without a fresh `vercel link` creates a stray project named
"dist" and reports success.

**08-28 — native resolution, three passes that failed, then the day it took to get it right.**
Passes 2 and 3 (`531cf08f8`, `27c22c9eb`) chased a fullscreen defect with a mechanism copied from the
Options menu and shipped a live regression: the game "reset like going from fullscreen to window". The
session paused itself and wrote
[`RESULTS-2026-08-28-fullscreen-native-resolution-findings.md`](RESULTS-2026-08-28-fullscreen-native-resolution-findings.md)
rather than attempt a fourth blind fix. The fresh session then did what the pause asked for — root
cause before fix, each mechanism reproduced headlessly before being touched — and the day divides into
five rounds, every one of them recorded in `OPEN-ITEMS.md` §0k–§0o with the evidence:

1. **The reset** (engine `2a1d61e60`, game `c050ea6`). The Options-menu sequence is only valid from an
   idle top-level menu; run mid-match it re-ran `MainMenuInit → showShellMap(TRUE) → exitGame()`.
   Five mechanisms, one fix: a context-aware apply that rebuilds the shell only when
   `TheShell->isAnimFinished()` and never in a match, rebuilds the HUD the way `startNewGame` does,
   destroys the bar `recreateControlBar()` leaks, and one 250 ms debounce. The user's mid-turn
   clarification — "resizing the chrome window doesn't adjust the resolution" — killed the revert
   option and made windowed resizes follow the window too. `resize-resolution-test.mjs` replaced the
   old gate: red on pass 3 (8 failures), green after, with a **screenshot oracle** for menu visibility
   that caught a fifth defect (a rebuild mid-transition orphaned `TheTransitionHandler`'s window
   pointers) while every geometry check was green.
2. **Follow-ups** (`beed93ded`, `ec6d665`): HiDPI in device pixels with `?dpr=` as escape hatch;
   replay controls rebuilt; `skirmish-resize-test.mjs` starts a skirmish *through the menu* so the
   exitGame consequence is observed, not inferred (the `-file` boot masks it via `m_initialFile`).
3. **Real-hardware pass** (`c88140113`, `fcd5ce4`): boot clamped to the band like every later
   resize; the cached ESC menu rebuilt (a same-resolution round-trip had masked the stale cache).
4. **The "printer head" hairlines** — the SDK's D3D pixel-centre convention (dx8wasm `53c63fd`).
   W3D biases 2D geometry by −0.5 px for D3D's integer pixel centres and submits it as plain
   clip-space XYZ; under GL every UI sample landed on a texel boundary and bled the α=0 atlas
   neighbour of each tiled button piece. 7/16 px clip-space translation on every vertex path (not
   1/2: measured 1/16 px rasteriser snapping with the y-max edge exclusive). Three smokes, each
   red-checked. Also: the duplicate FPS readout removed (`009439015`).
5. **The black scene — my regression, three occurrences, fixed at the right layer on the third**
   (dx8wasm `4be7ebb`, `29a91b7`; engine `e411951c5`). The boot clamp made the engine request a
   resolution the SDK had never enumerated → `Find_Color_Mode` fell back to **16-bit** → texture alpha
   stripped, 3D viewport mismatched: black shell map, black squares around icons, misplaced HUD.
   Guessing the list better twice (16:9 box; device pixels; the canvas backing) still lost to timing —
   at 1280×713 the canvas read 1280×712 when the engine enumerated and asked for its 768 floor. The
   engine now accepts any resolution as a 32-bit mode on the web; the SDK logs its modes once.
   Same round: the pre-existing glyph dash (FreeType copy overflowing its atlas cell, `3b0fc1dda`),
   and inert Options controls hidden on wasm.

Numbers worth keeping: the SDK suite went 36 → 41 smokes; the game repo gained two heavy gates and
lost one whose contract had been rejected; the engine's wasm-only apply block is ~160 code lines with
~100 lines of comments explaining preconditions the Options path never wrote down. Left open: §0o, an
intermittent "mouse has no effect" report with no repro yet.

---

## 2. What D1 proves — and what it does not

D1 runs **oracles that answer different questions**, which is why the claim is worth more than "the
buttons work":

| oracle | asserts | claim |
|---|---|---|
| `.sav` appears under `/gxuser/Save` | the save UI wrote a file where none existed | **a save was created** |
| `Save/<map>.map` appears after the load | the restore path ran | **a load ran** |
| `logic.frame` steps **backwards**, then climbs | the sim state was replaced by an earlier one | **the simulation was rewound** |
| it resumes **near the saved frame, not near 0** | it was *that* earlier state, not a fresh match | **to the saved state** |

The last two close a hole the filesystem oracle cannot see: **the engine writes `Save/<map>.map` for a
plain map load too**, so "a load ran" was compatible with reloading the map into a *fresh* game. A
rewound frame counter is not. Measured on the first run against the rebuilt engine, with the numbers
corroborating each other rather than merely not contradicting:

```
logic.frame at save time: ~321   (upper bound: the FS poll is 2 s, so play continued after saveGame)
logic.frame series: peak=1034, last=1034, rewind=522 -> 287 (235 frames back), 747 samples after
```

The restore resumed at **287** against a save-time upper bound of **~321** — a 34-frame gap, in
exactly the direction and roughly the size the 2 s detection poll predicts.

**Still not proven:** that the restored **world** (unit positions, resources, fog) matches what was
saved. No engine signal exposes that, and nothing here claims it.

Why this is not a fourth timing proxy after three of them lied: all three failures read the *arrival
time* of records through a batched channel; this reads a record's **value**. See
[`HARNESS-TRAPS.md`](HARNESS-TRAPS.md) §1.

---

## 3. Menu coordinates

Solved for all of Tier D — no screenshot hunting. Derived from the game's own `.wnd` layouts by
`scripts/wnd-coords.mjs`, canvas 1280×713:

| gadget | layout | canvas |
|---|---|---|
| `ButtonOptions` | MainMenu | 1030,302 *(calibration reference)* |
| `ButtonLoadGame` | MainMenu | 1030,159 |
| `ButtonReplay` | MainMenu | 1030,206 |
| `ButtonSkirmish` | MainMenu | 1030,349 |
| `ButtonSaveLoad` | QuitMenu (ESC menu) | 640,241 |
| `ButtonSave` / `ButtonLoad` / `ButtonBack` | PopupSaveLoad | 347,585 / 559,585 / 965,585 |
| `ListboxGames` | PopupSaveLoad | 659,335 (centre; click **y≈120** for the first row) |
| `ButtonSaveDescConfirm` / `…Cancel` | PopupSaveLoad | 554,418 / 784,418 — **the click that actually saves** |
| `ButtonLoadConfirm` / `ButtonLoadCancel` | PopupSaveLoad | 554,418 / 784,418 — *same pixels, different dialog* |
| `ButtonOverwriteConfirm` / `…Cancel` | PopupSaveLoad | 554,418 / 784,418 — *same pixels again* |
| `EntryDesc` | PopupSaveLoad | 662,366 (prefilled; no typing needed) |
| `ListboxReplayFiles` | ReplayMenu *(D2)* | 496,345 |
| `ButtonLoadReplay` / `ButtonDeleteReplay` | ReplayMenu *(D2)* | 1038,203 / 1038,260 |
| `ButtonCopyReplay` / `ButtonBack` | ReplayMenu *(D2)* | 1038,317 / 1038,488 |

Note the three rows sharing 554,418 — a dialog's identity comes from what preceded it, not from the
pixel. Layouts are retail data and are **not committed**; to recreate them:

```bash
cd ~/projects/personal/generals/generals-dx8wasm
D="$HOME/Desktop/Command and Conquer Generals Zero Hour/Command and Conquer Generals Zero Hour"
python3 scripts/bigtool.py extract "$D/WindowZH.big" build/asset-work/wnd-all
mkdir -p build/asset-work/wnd
cp build/asset-work/wnd-all/Window/Menus/{MainMenu,QuitMenu,PopupSaveLoad,SaveLoad,ReplayMenu,LanLobbyMenu,SkirmishGameOptionsMenu}.wnd \
   build/asset-work/wnd/
```

---

## 4. D2 (replay menu) — **BUILT AND PASSING 2026-08-08** (`web-runtime/replay-menu-test.mjs`, gated in `CI_HEAVY`)

> Built exactly to this spec, which was right about the oracle and both corrections — and wrong
> about one more thing, found by the first run: **Correction 3 — the coordinate table below omits
> the flyout step.** MainMenu.wnd holds SIX overlapping button columns at x=1030 (top level plus
> one flyout per category, all sharing the same y positions), so `ButtonReplay` at (1030,206) is
> reachable only after clicking the top-level `ButtonLoadReplay` at (1030,254). Clicking (1030,206)
> from the top level hits `ButtonMultiplayer` (207) and opens the ONLINE/NETWORK flyout — the same
> square `mp-2p` died on. A y at x=1030 means nothing without saying which menu state is open.
> First live result: `replay.crc_compared` 0 before the LOAD REPLAY click, 1 after; final
> screenshot shows playback ("Press F to toggle Fast Forward"). The spec below is kept as written.

The expensive part is done: control flow, the oracle, and every way the chain ends somewhere other
than playback — all read out of `ReplayMenu.cpp` before a single ~4-minute boot was spent. Two things
an earlier handover *guessed* about D2 were found wrong on paper rather than in a run.

**The oracle already exists and is the right shape: `replay.crc_compared`.** `Recorder.cpp:1126`
increments it where a recorded CRC is dequeued and compared against a live one. Two properties make it
decisive:

- It is **positive proof playback ran.** `frame.logic` is not — `ReplaySimulation.cpp` calls
  `playbackFile()` then `execute()` **without checking the return value**, so a *rejected* replay still
  ticks thousands of logic frames, reports zero mismatches and contiguous `seq`: a full green run with
  nothing replayed.
- It **cannot be polluted by the recording phase.** The only call site
  (`GameLogicDispatch.cpp:2426`) is gated on `TheRecorder->isPlaybackMode()`, so a harness may record a
  skirmish first and the counter stays at exactly 0 until menu-driven playback starts. That makes the
  rise **causally tied to the button click** — a stronger claim than the determinism gate gets, since
  that one boots straight into `-replay`.

**Correction 1 — row 0 is a real replay here, not a placeholder.** `PopulateReplayFileListbox`
(`ReplayMenu.cpp:235`) resets the listbox and adds one entry per file; there is no
`***** NEW GAME *****` equivalent, so D1's `SAVE_ROW = 1` must **not** be copied. It also returns early
when `!TheMapCache`, so an empty list is a map-cache problem, not a replay problem.

**Correction 2 — `ButtonLoadReplay` is never disabled.** Unlike D1's `ButtonLoad` it has no
`updateMenuActions()`-style gating, so it is always clickable. That is worse, not better: with no row
selected it opens a **modal `MessageBoxOk`** that swallows every following click. Four dialog outcomes
from the handler at `ReplayMenu.cpp:585-620`:

| condition | outcome | note for the harness |
|---|---|---|
| no listbox selection | `MessageBoxOk` "no file selected" | modal; every later click is swallowed |
| `!readReplayMapInfo(...)` | `MessageBoxOk` "REPLAY NOT FOUND" | the file is unreadable, not absent from disk |
| `mapData == nullptr` | `MessageBoxOk` "MAP NOT FOUND" | **most likely first failure on wasm** — this build has a history of map-cache/archive-precedence bugs ([`ARCHIVE-PRECEDENCE-wasm.md`](ARCHIVE-PRECEDENCE-wasm.md)) |
| `!replayMatchesGameVersion(header)` | `MessageBoxOkCancel`, and **OK loads it anyway** | needs a SECOND click to proceed |
| otherwise | `playbackFile()`, menu hides | the intended path |

**⚠ Message-box coordinates are not `.wnd`-derivable** (see [`HARNESS-TRAPS.md`](HARNESS-TRAPS.md) §2),
which has two consequences: the version-mismatch branch cannot be driven from derived coordinates, and
**do not build D2 by exiting a match to the shell** — ESC → `ButtonExit` calls `QuitMessageBoxYesNo`
(`QuitMenu.cpp:490`), needing a click on a runtime-positioned YES. Boot **straight to the shell** (no
`MAP=`) and inject a replay instead: reuse the injector in `replay-determinism-test.mjs:480-512`,
including its hard-won detail — do not touch `Module.preRun` until the real `Module` exists (identified
by its `arguments` array), because `web/game-html.mjs` overwrites `window.Module` wholesale and
silently orphans an early hook.

`ListboxReplayFiles` spans layout y 152–428 → canvas y ≈ 181–509, so **row 0 centres near y ≈ 190**
with D1's ~17.4 px pitch. Click the row, screenshot, then click `ButtonLoadReplay` at 1038,203.

---

## 5. Textures — parked with a root cause, not a mystery

`TEXTURES=1` produces a bundle that aborts during `WW3D::Init`. **Do not ship it.**

```
Assertion failed: descSrc.Format == D3DFMT_A8R8G8B8 || descSrc.Format == D3DFMT_A1R5G5B5
                                 || descSrc.Format == D3DFMT_X8R8G8B8
at CompatLib/Source/d3dx8_compat.cpp,229, D3DXLoadSurfaceFromSurface
```

`D3DXLoadSurfaceFromSurface` implements **uncompressed** formats only. The 183 converted textures were
`.tga` — uncompressed — so that blit path worked for years; handing it DXT5 aborts. The honest fix is
teaching that function to decompress a DXT source: a **CompatLib** change, not an asset change.

A **better lever exists and is untested**: downscale instead of recompress. Half dimensions = 4× fewer
pixels with **no format change**, so the blit path keeps working — and the prize is the **418 MB that
is already `.dds`** (~310 MiB at half size), which loads correctly today. The original analysis missed
this by treating "already compressed" as "already optimal"; it was only optimal along the axis someone
had measured. The user has declined it for now.

---

## 6. Confidence levels worth keeping

**The click-flake fix is well-supported, not proven.** `options-roundtrip-test.mjs` toggles the exact
gadget type the old wall-clock hold was dropping, and D1 drives six clicks per run through menus,
listbox rows and confirm dialogs. Repeat tally: **5 pass, 0 fail out of 5**, each while a second GPU
capture competed for the same GPU — harder than an idle machine, since the flake was load-dependent.
But the flake was ~1-in-4, so a single pass is 75% likely even with the bug present; 5 consecutive
passes leave ~24%, and 10 would leave ~5.6%. For closure, run 10 — one failure means it survived:

```bash
cd ~/projects/personal/generals/generals-dx8wasm
GX_BUILD_DIR=build/shrunk-audio-only PORT=8192 node scripts/serve-game.mjs &
sleep 5 && curl -sf -o /dev/null http://127.0.0.1:8192/ && echo server-up
for i in $(seq 10); do CAPGPU=1 node web-runtime/options-roundtrip-test.mjs \
    http://127.0.0.1:8192/ 420000 >/tmp/rt-$i.log 2>&1 && echo "$i PASS" || echo "$i FAIL"; done
```

**Why push-button taps ever worked** — while check-box taps did not — was never explained, only fixed.
The fix (emit both pointer and mouse families) covers both, so the asymmetry is now moot in practice,
but nothing here claims to understand it.

---

## 6b. 2026-08-07 — the buffer session, and what the method bought

One rule, stated by the human at the outset: **always instrument before testing a hypothesis.** It
shaped every result below, and twice it changed the answer. Full index of 54 findings:
[LESSONS-2026-08-07.md](LESSONS-2026-08-07.md).

**What shipped**

| | |
|---|---|
| `GLBuffer::Unlock` honours the locked range | `frame.client` **24.96 → 5.43 ms** on ANGLE/OpenGL; buffer uploads 22.75 → 0.375 ms; bytes/frame 49.8 MB → 2.0 MB |
| Dependency preflight ported to the SDK | `HP-09`, closed after costing twice |
| `buffer_range_smoke` | the sub-range path had **no** cover; mutation-tested |
| `pixel-proof.mjs` + `-noshellmap` | first deterministic in-game render comparison this project has had |
| Client phase instrument (11 gauges) | the frame accounts for itself to **99.7%** |
| `gl-backend.js` banner | stopped asserting a multiplier that had expired |
| Three "harnesses" relabelled | they were viewers with zero assertions |

**Three times the method changed the outcome**

1. **`IM-04` — one condition would not have been enough.** A 28× waste ratio justified the buffer
   fix on its own. The second condition (*does cost scale with bytes, or is it fixed per call?*) was
   the one that could have killed it, because `AB-06` had shown the cost was once a pipeline stall.
   Without it: a correctness-risky change that saved nothing, with a number that looked like proof.
2. **`IM-16` — a three-minute experiment demoted hours of work.** Breaking down the remaining scene
   work was the top performance item. Removing the browser's frame cap showed it is worth ~21% in
   the best case and **0% in the common one**. Measure the *ceiling* on a win before chasing it.
3. **`IM-17` — the obvious validation was weaker than the claim.** A real skirmish had **211 draws
   against the menu's 531**; confirming against it would have proved nothing. `-stress` (400 units,
   forced combat) was needed to make the falsification attempt exceed the original conditions.

**Three things the instruments caught that reading would not**

- A **negative residual** — impossible in a real accounting — exposed a denominator bug *in the
  instrument itself* (`IM-11`). An unsigned residual would have shown a plausible 94%.
- A capture carrying the **old gauge names** revealed a `git stash pop` without a rebuild, before its
  numbers were published as an "after" (`IM-09`).
- Two mechanisms predicted **exactly 60 fps** — rAF and the engine's own `FramePacer`. Reading the
  code would have supported the wrong one; removing the browser cap settled it (`AB-23`).

**What was corrected, not quietly edited**

- **"184 fps" was wrong.** `1000/frame.client` is not the frame rate — true while uploads made
  `frame.client` ~84% of the wall-clock frame, **3× wrong** once the fix made it 29%. Real: **33.8 →
  59.3 fps**, which the game's own on-screen counter had been reporting all along (`IM-15`).
- **"−98.4% on uploads" was true and misleading.** About a third of the saving relocated into
  per-draw synchronisation; the net win is roughly two thirds of the headline (`AB-14`).
- **`AB-04` largely dissolved.** The backend-sensitive cost *was* the whole-buffer respecification;
  the two ANGLE backends now sit within 6%. A finding can expire when its cause is fixed — and this
  one had shipped to players as an instruction (`AB-16`).

**The one that surprised**

A **400-unit battle costs less per client frame than the main menu** (3.766 vs 4.853 ms). The shell
map is a fully detailed 3D scene behind the UI; a battle view is mostly terrain. Rendering work
validated on the menu is conservative, not optimistic (`AB-29`).

## 7. Claims this month corrected

Kept because each was load-bearing while it was believed, and because the pattern is the point: all
of them were plausible, repeated, and cheap to test.

| claim | verdict | what settled it |
|---|---|---|
| "The wasm heap must exceed the asset bundle, so no phone can start the game" | **false** — MEMFS holds a *reference*; 256 MiB runs the 1.27 GiB bundle | one 15-second relink |
| "On-demand OPFS reads are blocked because FS ops are proxied to the main thread" | **half right** — the engine thread *can* use sync handles (capability), but a `read()` handler really does run on the main thread (placement), so a filesystem backend is impossible and the interception moved one layer up | two probes, `scripts/opfs-probe/` |
| "The engine's frame loop uses the page's `requestAnimationFrame`" | **false** — it is the worker's, which is why a lifecycle test passed across nothing | rewriting the test to starve the right loop |
| "A 30%-loss link was dead" | **false** — it was delivering traffic; the keepalive was declaring it dead | counters, not inference |
| "The port runs at 184 fps after the buffer fix" (2026-08-07, *this session's own claim*) | **false** — `1000/frame.client` is not the frame rate; real is **33.8 → 59.3**, which the on-screen counter had said all along | counting `frame.client` spans per emission window |
| "Buffer uploads −98.4%, so the frame win is 98.4%" | **misleading** — about a third relocated into per-draw synchronisation; net win ≈ two thirds of the headline | per-draw-call cost, on a backend pair with equal draw counts |
| "Frame rate depends on Chrome's ANGLE backend more than on the GPU" (`AB-04`) | **expired** — the backend-sensitive cost *was* whole-buffer respecification; the two backends now sit within 6% | the fix that removed the cause |
| "The 60 fps cap is the engine's `FramePacer`" | **false** — it is the browser's rAF; the engine's limiter is deliberately disabled under Emscripten because stacking it halved the rate | removing the browser cap: 60 → 88 |
| "The scene work inside `DRAW()` is the next thing to optimise" | **false** — worth 0% at 60 Hz and ~21% uncapped as a ceiling | a three-minute experiment that bounded the payoff |

The transferable form: **when a documented constraint blocks a whole tier, price the experiment that
would disprove it before planning around it.**

The 2026-08-07 additions sharpen that into a second rule, because five of them are *this session
correcting itself within hours*: **a derived number, a headline percentage, and a conclusion whose
cause you have just removed are all things that go stale silently.** None of the five announced
itself. Each was caught by measuring one layer down from the number being quoted.

---

## 8. 2026-08-27/28 — fullscreen, native resolution, and a chain of black-scene regressions

Two days of work on one player-facing goal: **the render should follow the browser window** —
resize it, go fullscreen, drag it to another monitor, and the game re-renders at the new size
instead of scaling a boot-time image. The feature landed; getting it stable took a chain of
fixes, several of them regressions caused by the previous fix. The full technical ledger is
[`OPEN-ITEMS.md`](OPEN-ITEMS.md) §0k–§0o; this section is the narrative and the lessons.

### 8.1 What shipped, in order

1. **08-27 — ordinary window resize** (engine `dd771d95c`). The wasm window was created
   `SDL_WINDOW_RESIZABLE`; on SDL3's Emscripten backend that means "the canvas follows the page",
   so SDL rewrote the canvas on every resize with the engine's internal resolution never told —
   stale frame, cursor offset growing with distance. Fixed by dropping the flag.
2. **08-28 — genuine fullscreen** (engine `531cf08f8`). SDL has a *separate* rule: once its
   internal `SDL_WINDOW_FULLSCREEN` flag is set it fills the canvas to the viewport on any resize,
   independent of RESIZABLE. Added the queue-then-apply bridge: `web/game-keys.js` →
   `gx_request_render_resolution` (stores two ints, thread-agnostic) → `gx_apply_pending_render_resolution`
   on the engine thread (touching the GL context from a DOM handler aborts under
   `-sPROXY_TO_PTHREAD=1`).
3. **08-28 — pass 3, and the regression** (engine `27c22c9eb`). Copied the Options menu's
   post-`setDisplayMode` sequence to make the UI re-lay-out. Shipped a regression: on the user's
   ultrawide the game "reset like going from fullscreen to window."
4. **08-28 — root-caused, five defects** (engine `2a1d61e60`, game `c050ea6`). See §8.2.
5. **08-28 — HiDPI + replay controls + a menu-started skirmish gate** (engine `beed93ded`,
   game `ec6d665`): render at *device* pixels (`innerWidth × devicePixelRatio`, `?dpr=` override);
   rebuild `ReplayControl.wnd` on a resolution change; a gate that starts a skirmish through the
   menu so the `exitGame` consequence is *observed*, not just its cause.
6. **08-28 — boot clamp + ESC-menu cache** (engine `c88140113`, game `fcd5ce4`): boot goes through
   the same 4:3..16:9 clamp as every resize (a 21:9 screen no longer boots at 21:9 and snaps on the
   first resize); the cached ESC/quit menu is rebuilt after a mid-match resolution change so it
   stops opening at the old geometry.
7. **08-28 — the hairlines** (SDK `53c63fd`): D3D's pixel-centre convention, a 7/16-px clip-space
   translation on every vertex path. See §8.3.
8. **08-28 — one FPS readout** (engine `009439015`): the web's always-on `FPS N` was drawing over
   the SuperHackers HUD row; suppressed when the HUD's own render-fps display is on.
9. **08-28 — the black-scene chain** (SDK `4be7ebb`/`29a91b7`/`297dc3b`, engine `e411951c5`).
   Three occurrences, one real fix. See §8.4.
10. **08-28 — glyph dash + Options window** (engine `3b0fc1dda`): the FreeType glyph copy
    overflowed its atlas cell (a dash above flat-topped letters, pre-existing on both backends and
    native Linux); the Options window hides Resolution/Gamma/AA/GameSpy controls on wasm.

Every step deployed to generals.fadilabib.com and verified by md5 of the served wasm against the
local build. The resize behaviour is gated by `web-runtime/resize-resolution-test.mjs` (menu +
skirmish, geometry + a menu-visibility pixel oracle + a "scene not black" oracle at 21:9 and dpr 2)
and `web-runtime/skirmish-resize-test.mjs` (menu-started match), both in the `ci.sh` heavy path.

### 8.2 The pass-3 regression was five defects, each reproduced headlessly first

The Options menu's `setDisplayMode` sequence is only valid from an idle top-level main menu, and
every way it was run outside that context broke something:

1. **`Shell::recreateWindowLayouts()` re-runs every stacked screen's init.** The shell stack is
   kept during a match; mid-match this re-runs `MainMenuInit` → `showShellMap(TRUE)` →
   `TheGameLogic->exitGame()` — the match torn down, the shell map loaded. *That* is the reset.
2. **`recreateControlBar()` without the match-start setup** (scheme, shortcut bar, `ShowControlBar`)
   leaves the HUD scattered over the terrain.
3. **`recreateControlBar()` leaks the old bar** — it looks it up under `"ControlBar.wnd"`, a name no
   window carries (the root is `ControlBar.wnd:ControlBarParent`), so `deleteInstance` gets null.
   Hidden in the shell; mid-match the player gets two HUDs.
4. **No debounce** — a fullscreen transition emits `fullscreenchange` *and* `resize`: two rebuilds
   per gesture; a window drag would run one per mouse move.
5. **A rebuild while a menu transition is mid-flight kills the menu.** `TheTransitionHandler` binds
   window *pointers*; destroy them mid-group and the group never finishes and every later `setGroup`
   (the fresh menu's own logo fade) queues behind it forever — menu gone, no crash. The Options path
   only ever rebuilds from an idle menu, which is why it never saw this. **Caught only by the new
   gate's screenshot**, while every geometry and counter check was green.

A premise was also corrected: pass 2's "SDL auto-fills the canvas on fullscreen" is **false for the
⛶ path** — SDL matches the fullscreen element's *id* against its canvas, and ⛶ fullscreens `<html>`.
Measured directly with the bridge neutralised.

Fix: `gx_apply_pending_render_resolution` branches shell-vs-match; the shell rebuild is deferred
until `TheShell->isAnimFinished()` (with a ~3 s cap that resets the transition handler); the HUD is
rebuilt as `startNewGame` sets it up, stale bar destroyed first, money label re-seeded.

### 8.3 The menu-button hairlines were D3D's pixel-centre convention

User: "the menus/text have split visible lines like a misplaced printer head." Every menu button
had one brighter column every 10 px. The button middle is a 10-texel atlas piece drawn as repeated
native-size quads; the seam column carried exactly half the alpha of its uniform fill — a 50/50
blend with the transparent atlas texel beside it, i.e. sampling on the texel *boundary*.

Cause: D3D8/9 puts pixel centres at integer coordinates, GL at +0.5. `Render2DClass` compensates
the D3D way (`Set_Screen_UV_Bias(TRUE)`, −0.5 px geometry offset) and submits plain **XYZ**
clip-space vertices with identity matrices — not `XYZRHW`. Under GL every sample lands half a texel
off. Fix (`ff_shader.cpp`): translate clip space by **7/16 px** on every vertex path (wined3d's
approach; 7/16 not 1/2 because an exact half lands D3D-aligned samples on primitive edges where GL's
tie-break is implementation-defined — measured 1/16-px snapping, y-max edge exclusive,
`point_light_smoke` lost its pixel at 63/128 and 15/32). Three smokes pin it, each red-checked.

### 8.4 The black-scene chain: one bug, three triggers, and the fix that finally held

`DX8Wrapper::Find_Color_Mode` required the requested resolution to exist in the adapter's enumerated
modes; no match fell through from the 32-bit format table to the 16-bit one, where
`Get_Valid_Texture_Format` strips texture alpha — every transparent sprite becomes an opaque square,
the 3D viewport stops matching the canvas, the scene renders black and the HUD is misplaced. It is
decided **once** at device creation; no later `Reset` revisits it. So a boot that goes black stays
black through resizes.

The SDK builds its mode list from the browser (`window.innerWidth/Height`). Three times the engine
asked for a resolution the list didn't contain:

- **21:9 boot** (`4be7ebb`): the boot clamp asked for the 16:9 box; the list had the raw viewport,
  the 4:3 box and 1024×768. Added the 16:9 box.
- **Any `devicePixelRatio ≠ 1`** (`29a91b7`): the engine asks for *device* pixels; the list was in
  *CSS* pixels. Made the list device-pixel and put the **canvas backing itself** first.
- **1280×713** (headless Chrome's window) (`297dc3b` logs it, engine `e411951c5` fixes it): the
  engine asked for its 768 height floor; the canvas-backing entry read 712 because SDL's resize
  hadn't landed at `Direct3DCreate8` time.

No list built from the page can always contain what the engine is about to request. The durable fix
moved to the engine: on `__EMSCRIPTEN__`, `Find_Color_Mode` accepts any resolution for the 32-bit
formats — there is no display mode to switch to on the web, the canvas is whatever the engine sets,
and the exact-match rule only ever decided 32- vs 16-bit here.

### 8.5 Lessons

- **A sequence copied from another call site carries that call site's preconditions.** The Options
  path's idle main menu, disabled-in-match combo and hidden control bar were all load-bearing, and
  none were written next to the code that depended on them (§8.2). They are now.
- **A change to what a consumer requests must be checked against what the provider offers** — and
  when the two live in different repos with no shared rule, "verified" only means "verified where
  they happened to coincide." Three rounds of guessing the list better each fixed one window shape
  and lost to the next (§8.4). The fix was to stop predicting and remove the rule.
- **Gate sizes are part of coverage.** 1280×800, 1920×1080 and 2560×1080 were all "safe"; the size
  that failed was 1280×713, used only because an existing harness's window happened to be that tall.
- **Geometry green is not picture green.** The pass-3 menu-kill and every black scene passed
  backing-store and counter checks; only a pixel oracle (menu-fill, scene-brightness) caught them.
  Three "verified" passes over two days each shipped a defect a screenshot would have caught in
  seconds — the gates now screenshot.
- **`grep | head` on a test log hides failures.** A "no failures" read of the SDK suite was a
  truncated `head`; check the pass *count*, not the absence of red in the first screenful.
- **A harness that dispatches clicks in canvas pixels breaks the moment the canvas stops equalling
  the viewport.** Since the clamp/floor, the canvas is CSS-scaled and letterboxed; every such
  harness must map through the canvas's live CSS box (`resize-resolution-test` and
  `skirmish-resize-test` do; `options-roundtrip-test` was fixed to).

### 8.6 Still open

- **Intermittent "mouse has no effect while the game runs"** (§0o) — not reproduced; suspects:
  window-manager capture pointing at a window a rebuild destroyed, pointer scale stale for one frame
  during the debounced apply, keyboard-lock/focus on fullscreen exit.
- The 120 Hz sim-speed measurement (§4 of the work queue) and the Windows/Android platform captures
  remain the pre-existing open items, unchanged by this work.
