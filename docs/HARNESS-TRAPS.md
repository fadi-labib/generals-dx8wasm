# Harness traps — read this before writing another test

Every entry here cost time in this repo. This is the guidance layer, extracted from four dated
handovers so it stops being archaeology: the narrative of *when* each was learned is in
[`SESSION-RECORD-2026-08.md`](archive/SESSION-RECORD-2026-08.md) and the RESULTS files, and the full
84-lesson library with stable IDs is
[`RESULTS-2026-07-31-telemetry-verification-program.md`](archive/RESULTS-2026-07-31-telemetry-verification-program.md).

**The one-line version:** this project's characteristic failure is not a test that breaks, it is a
test that **passes without touching the thing it names**. That has happened at least six times, three
of them by passing. Assume your harness is one of them until an oracle says otherwise.

---

## 1. Oracle discipline

**Prefer an oracle that IS the event over one that is a consequence of it.** Five oracles were tried
for "a saved game was restored":

| # | oracle | outcome |
|---|---|---|
| 1 | one `frame.logic` span > 400 ms | **wrong shape.** A restore is a *blocking load with no logic frames*, not one slow frame. 7199 spans, none over 51 ms. |
| 2 | "the game must be paused" | **refuted by counters.** Source-backed and plausible (`QuitMenu.cpp` really calls `setGamePaused(TRUE)`); logic never stopped. |
| 3 | a gap in span *arrival* | **defeated by batching.** Telemetry reaches the harness in batches via CDP console events. **It passed one run and failed the two before it** — as a gate it would have gone green and flaked later, which is worse than an honest failure. |
| 4 | `Save/<map>.map` appears on disk | **works, but under-claims.** The engine writes that file for a plain map load too, so it cannot tell a restore from a reload into a fresh game. |
| 5 | the `logic.frame` gauge steps **backwards** | **works and claims more.** Only a new/restored `TheGameLogic` resets it. Needed one engine field. |

Three corollaries, each earned separately:

- **It is not telemetry that lies, it is *timing* read out of telemetry.** #1–#3 all asked "when did a
  record arrive" through a channel that batches. #5 asks "what does the record say", over the same
  channel, and is trustworthy — batching delays arrival, it cannot alter contents. So **assert on
  values, not on schedules**, and poll to a deadline because the value is late, not wrong.
- **A working oracle can still be the wrong one.** #4 passes, is deterministic, and was correct about
  everything it claimed — it just claimed less than the test's name implied. Ask what a passing
  assertion would *fail* to catch.
- **"Something changed" is not an oracle when the system writes to the same tree for other reasons.**
  A match continuously records `/gxuser/Replays/00000000.rep`, so any change-detector in `/gxuser`
  fires on the replay first. Name the artifact you expect.

### 1b. Instruments are oracles too (2026-08-07)

A performance counter is an assertion about the world, and it can be wrong in the same ways a test
can. Four rules, earned during the buffer-upload investigation
([RESULTS-2026-08-07-buffer-upload-ranges.md](archive/RESULTS-2026-08-07-buffer-upload-ranges.md)):

- **Pick a counter that would read *exactly zero* if the plumbing were broken** (`IM-05`). Both
  buffer wrappers had discarded `Lock`'s `DWORD` flags for the life of the file, so "the flags never
  arrive" was the likeliest bug in the new code. `buf_discard` ≈ 6/frame and `buf_nooverwrite` ≈
  49/frame — 93% of uploads — is an outcome broken plumbing cannot produce. A merely *plausible*
  number would have proven nothing.
- **Make the instrument able to kill the work it precedes** (`IM-02`). An instrument that can only
  ever say "proceed" is a formality. State the decision rule and its numeric bar *before* the first
  measurement (`IM-03`), or the bar will be chosen to fit the number.
- **One condition is not enough when the mechanism has more than one failure mode** (`IM-04`). "There
  are wasted bytes" was necessary and *not sufficient*: the cost had previously been a pipeline
  stall, and stall cost is per-call, so bytes could have been 28× wasteful and worth nothing to cut.
- **The instrument tells you which binary you measured** (`IM-09`). A capture came back carrying the
  *old* gauge names, which is how a `git stash pop` without a rebuild was caught before its numbers
  were published as an "after". Artifacts do not follow source (`HP-12`).
- **Give a breakdown a SIGNED completeness check, and emit the denominator** (`IM-11`, `IM-12`). A
  phase breakdown of `GameClient::update()` emitted `accounted_ms` next to the phases, so
  `frame.client − accounted` is what is still un-timed. The residual came out **negative** — which is
  impossible, and therefore reported a bug in the instrument (the intro early return was counted by
  the span but not by the gauges) rather than a fact about the frame. An unsigned residual would have
  shown a plausible ~94% and been believed. Count from a **destructor** so every exit path counts
  (`IM-13`), and emit the divisor: an average whose denominator is invisible cannot be checked.
- **Do not compare a median against a mean** (`IM-14`), and **re-derive a ratio after the thing under
  it changes** (`IM-15`). `1000/frame.client` was read as fps: ~right while buffer uploads made
  `frame.client` ~84% of the wall-clock frame, and **3× wrong** once a fix made it 29%. The published
  figure said 184 fps; the game's own on-screen counter said 58, and had been right all along.

### Two ways a pixel comparison lied (2026-08-07)

- **Green smokes need not touch the changed code** (`GT-09`). All 24 pixel smokes and the determinism
  digest passed *byte-identically* across a deliberate behaviour change — because those smokes lock
  **whole buffers** and so exercise the untouched `glBufferData` path, never the new sub-range one.
  An unchanged digest across a behaviour change is a prompt to ask what the tests cover, not a
  licence to relax.
- **An animated background makes a frame-matched comparison impossible, and the diff will not say
  so** (`GT-10`). A before/after of the same menu screen differed in **86% of pixels**, entirely from
  the shell map's panning camera; both frames were correct. Without a deterministic scene, neither a
  large nor a small pixel diff carries information. Pin the animation or drive a replay.

### 1c. Count the assertions before calling something a test (2026-08-07)

Four files were tracked for months as "harnesses that have never run", and `GT-04` recorded them as
*ungated by decision*. On first execution all four — `mp-2p`, `mp-nav`, `video-test`,
`scratch-capture` — turned out to have **zero assertions and an unconditional `process.exit(0)`**.

- **They cannot be red** (`GT-20`). The plan to "run each once and record the result" had no possible
  outcome; gating them would only have made them permanently green. Their absence from `ci.sh` was
  never a coverage gap, because there was no verdict to gate.
- **A viewer will happily narrate a journey it did not take** (`GT-21`). `mp-2p` writes
  `A-hostgame.png`, `B-gamelist.png` and `B-joined.png` while both instances sit at the
  ONLINE/NETWORK submenu — the same place `mp-lobby-n` v1 got stuck (§1). Its own documented healthy
  signature, `sentDst` on ports 8086 and 8088, came back empty. **Filenames are not evidence.**
- **But keep them, labelled** (`GT-22`). `video-test` captured the menu instead of the logo/sizzle
  and printed zero video/FFmpeg lines, confirming a real defect (`OPEN-ITEMS.md` §2, cinematics never
  reach the player) that **no gate covers**. A human looking at output found what no automated check
  reports.

**The rule:** `grep -c 'assert\|exit(1)\|throw'` before reasoning about what a file's CI status
means. A test that cannot fail and a tool that was never meant to fail look identical from the
outside — and only one of them is a gap.

### Oracles that were measuring nothing

- `lifecycle-test.mjs` v1 withheld the **page's** `requestAnimationFrame` and asserted "no catch-up
  burst". The engine's loop runs on a **worker** and never uses the page's rAF, so the stall never
  happened and the assertion passed across nothing.
- `mp-lobby-n.mjs` v1 asserted "advanced > 150 logic frames after launch" as proof of being in a
  match. **The shell runs a game world too** (ShellMapMD), so all three instances passed while every
  one was still sitting in the ONLINE/NETWORK submenu. A screenshot caught it; the test could not.
- The OPFS gate cannot assert on the game booting: **every failure path falls back to the in-RAM
  mount, which boots identically**. It asserts `opfs.read.count > 0` and archives being zero bytes in
  MEMFS instead.
- D2 must not be gated on frame counts: `ReplaySimulation.cpp` calls `playbackFile()` then
  `execute()` **without checking the return value**, so a *rejected* replay still ticks thousands of
  logic frames with zero mismatches — a full green run with nothing replayed. Use
  `replay.crc_compared`, which only the playback path can increment.

**Check that a new gate can fail.** Both OPFS gates were verified by sabotage — corrupt the offset in
the C++ test responder and the smoke fails; corrupt it in the worker and three worker assertions
fail. A gate nobody has watched fail is not evidence. (This program found four separate assertions or
guardrails that *could not* fail.)

**A false negative is the expensive kind of test bug.** A false positive is self-limiting — someone
eventually notices the claim is hollow. A false negative sends you to debug a healthy subsystem with
your own broken instrument as the evidence. So **encode a harness's known failure modes into its
error message**: D1's FAIL text says outright "if shot 6 shows a fresh game, the load worked and this
oracle is what is broken."

**A step screenshot is worth more than a better assertion.** Five PNGs, one per click, resolved in one
look what three rounds of oracle-tuning could not (a still-open `QuitMenu`, a greyed-out LOAD GAME, a
placeholder row). They cost nothing next to the ~4-minute boot they save.

---

## 2. Driving the UI

- **Clicking the same pixel twice does not work, and the Generals shell does it constantly** —
  submenus replace the list in place, so MULTIPLAYER and NETWORK are one pixel. The second click
  highlights the button and never fires it. `clickAt` takes `approachFrom: [x, y]`, and the dwell
  there is **wall clock and not small**. Measured with two instances at ~41 logic frames/s each:

  | approach | result |
  |---|---|
  | one stray motion event, 1-frame settle | fails |
  | full `moveTo` + 2-frame dwell (~33 ms) | fails |
  | full `moveTo` + 12-frame dwell (~200 ms) | works with ONE instance, fails with two |
  | full `moveTo` + 600 ms | fails |
  | **full `moveTo` + 1200 ms** | **works** |

  Both instances ran at full speed, so this is not frame starvation and frame counting cannot see it.
  It is the one deliberate millisecond wait in `cdp-input.mjs`.
- **SDL3's Emscripten backend binds pointer events only.** A hand-constructed `MouseEvent` is
  invisible to the engine (`EW-18`); CDP's native dispatch produces both families, which is why the
  mouse gate worked where the touch layer could not.
- **The shell boots its menu hidden and reveals it after ~20 px of pointer *movement*.** A teleporting
  synthetic pointer never wakes it, so the first click lands on a still-hidden button. `PRIME_VIA=motion`
  is the default for this reason. A real user on a phone has no incidental motion either — that is a
  UX defect, not just a harness one.
- **Message-box coordinates are NOT `.wnd`-derivable.** `ExtendedMessageBox.cpp:77-159` resizes the
  parent to fit the text, then `winSetPosition`s the parent *and each button* to runtime-computed
  values, so `wnd-coords.mjs` numbers for `ButtonOk`/`ButtonYes` are wrong by construction. Avoid the
  branches that need them, or derive geometry from that arithmetic.
- Everything else is derivable: gadget coordinates come from the game's own `.wnd` layouts via
  `scripts/wnd-coords.mjs`, not from screenshots, so a layout or canvas change fails calibration
  loudly. Table in [`SESSION-RECORD-2026-08.md`](archive/SESSION-RECORD-2026-08.md) §3.

---

## 3. Observability

- **Engine `fprintf(stderr)` reaches nobody.** The main loop runs on a pthread (a Web Worker under
  `PROXY_TO_PTHREAD`), and a page-attached CDP harness never sees it. Use
  `dx8wasm_tel_log`/`_counter`/`_span`/`_gauge`, not another hand-rolled `MAIN_THREAD_EM_ASM`. This
  cost three instrumentation passes that appeared to show "no code executing at all".
- **A blocked engine thread stops flushing telemetry**, so a page can go completely silent —
  indistinguishable from a deadlock — while working fine. **When the thing you are debugging can
  block the reporter, put a reporter outside it.** `window.__gxOpfs.addr` exists for exactly this: it
  publishes the OPFS control-block address so the live header can be read from a harness or DevTools,
  which is what separated "waiting on a reply" from "never asked".
- **A flooded telemetry ring invalidates every counter in its window**, not just the noisy one. The
  ring is 1024 records; one record per OPFS read under-reported 2201 reads as 845 and 208.8 MiB as
  50.5 MiB. Batch high-frequency counters, and **assert `tel.dropped` is absent** in any gate that
  concludes something from an absence.
- **...but an absent `tel.dropped` does not prove nothing was dropped when the ring stays full.**
  At fast-forward replay speed (dataset `-statedump`, 2026-12-13) the drop report claims a slot in
  the same full ring and is lost with it: `seq` stayed contiguous and `tel.dropped` never appeared,
  yet `replay.crc_compared` read 2 while the engine had compared 5, and a real
  `replay.crc_mismatch` never arrived. A verdict a gate depends on at that rate goes out on its own
  console line (`[DATASET] dataset.dump_done ... compared= mismatch=`, docs/DATASET.md).
- **The Release engine emits ~4 log lines.** When observability is the bottleneck, fix it first:
  hardlink the bundle next to the **Debug** engine (`build/wasm-engine`), which logs asserts verbatim.
  Reasoning from source instead produced a confident, testable, wrong root cause.
- **`DEBUG_CRASH` compiles out of Release** (`EI-03`), so a silent black world with a live HUD and an
  advancing clock means "the map did not load", with no error to find.

---

## 4. Environment and plumbing

- **Headless Chrome cannot hide a tab.** `bringToFront()` on a second page leaves the first at
  `visibilityState: 'visible'` with rAF firing ~60/s, and `Page.setWebLifecycleState {state:'frozen'}`
  returns OK while changing nothing (121 rAF callbacks in the 2 s after "freezing"). Test
  backgrounding by starving the loop (CDP CPU throttling), or hand it to a human
  ([`MANUAL-TESTS.md`](MANUAL-TESTS.md) T4).
- **But a background tab *does* throttle the engine.** The frame loop runs on the **worker's** rAF, so
  a second page behind the first reads and steps nothing — identical in the logs to a broken feature.
  Call `bringToFront()` on the page under test, and keep the other one open if it is holding
  something you need it to hold (e.g. an OPFS lock).
- **`crossOriginIsolated` is false on the load that installs the COI service worker** (`HP-08`). The
  isolation comes *from* `coi-serviceworker.js`, which cannot control its own registering navigation;
  it reloads the page to take over. **Clear site data puts you back on exactly that load.** Gate the
  check on `navigator.serviceWorker.controller !== null`; only a `false` that persists after the
  worker controls the page is the real "stop, nothing works" signal.
- **Two Playwright contexts are two storage partitions.** A "second tab" in a fresh context gets its
  own empty OPFS, acquires the sync handle happily, and proves nothing about locking. Two pages in
  **one** context; a persistent profile if the data must survive the run.
- **A CDP-injected `Module.preRun` hook is silently orphaned** if the page later does
  `var Module = {…}` — the object is replaced wholesale, no error, just an absent side effect
  (`TV-19`). Wait for the real `Module`, identified by its `arguments` array.
- **Frame rate on Linux depends on Chrome's ANGLE backend more than on the GPU** (`AB-01`..`AB-04`).
  Chrome defaults to translating WebGL onto the platform's desktop GL driver; NVIDIA's is expensive
  per draw call, Mesa's is not. Measured 2.3× (30 → 71 FPS) from `--use-angle=vulkan` alone, same
  hardware — and an integrated AMD GPU beat an RTX 4080 until the flag was set. **Record the backend
  with any frame-rate number**, because `ANGLE (…, OpenGL 4.5.0)` in the renderer string names the
  API, not just the card. The tell is the GPU sitting at **idle clocks during gameplay** (P8 /
  210 MHz / 10 W): that means it is not being *asked* to work, which indicts the submission path and
  clears storage, vsync, scheduling and the simulation at a stroke.
  [`RESULTS-2026-08-06-angle-backend.md`](archive/RESULTS-2026-08-06-angle-backend.md).
- **A performance A/B is only valid if both sides carry the same content** (`AB-03`).
  `scripts/pack-assets.sh` defaults to a **menu-only** bundle — models, terrain and maps are behind
  `IN_GAME=1`. A baseline packed with the defaults measured 5.63 ms, "proved" the BYO path was at
  fault, and was wrong: there was almost nothing to draw. Re-packed with `IN_GAME=1` both sides
  matched.
- **Never benchmark download memory over localhost.** Delivery outruns the JS reader, Chrome buffers
  ~1.25 GiB in the network service, and the effect disappears into it. Throttle, and add a
  keeps-nothing control run ([`ASSET-SIZE.md`](ASSET-SIZE.md)).
- **A bare `curl -sf` readiness poll trusts any listener**, including a stale one from a previous run
  on the same port. Check the PID you spawned *first* — a squatter answers instantly, before your own
  child has finished failing to bind. (This is why the heavy CI path had never truly run end to end.)
- **Harness children outlive their parent.** Node's `spawn` sets no `PR_SET_PDEATHSIG`, so a killed
  harness leaves `serve-game.mjs` and headless Chrome reparented to init and still listening; ~7 GB of
  `/tmp/cdpsess-*` profiles was reclaimed in one day. PPID 1 means orphan; a live parent chain means
  someone is using it.
- **`pkill -f <pattern>` matches the shell running it** and has killed the session three times
  (exit 144). Kill by port (`ss -ltnp | grep :8192`) or resolve PIDs, print them, then kill by number
  in a separate invocation.
- **A long run launched in the background notifies the controller, not the agent that spawned it.**
  Foreground it, or poll with bounded waits.
- **Sweep `web-runtime/` for harnesses `ci.sh` never names, and match by FULL PATH** (`GT-01`).
  Two files share the basename `broker-test.mjs`, so a basename check reports the ungated one as
  gated. The sweep found seven; one (`glloss-test`) was **red** for a config reason nobody could see.
  And **write down why a test is deliberately not gated** (`GT-04`) — an undocumented omission is
  indistinguishable from an oversight, and the next sweep pays to rediscover it.
- **Never hardcode an absolute path in a harness.** Fifteen of them pinned
  `/home/<user>/projects/generals-dx8wasm`, six in the `CI_HEAVY=1` list, and none could start
  on any other checkout (`HP-05`). Resolve from the module:
  `const ENG = join(dirname(fileURLToPath(import.meta.url)), '..')`. SPDX, author, submodule and
  syntax checks all pass straight over a wrong absolute path — **only running it elsewhere finds it**,
  and these are the gates that run least. Scratch defaults are the same trap one step worse: two
  harnesses defaulted `OUT` into `<agent-scratch>/jobs/<id>/tmp/`, an agent scratch dir that was already
  gone on the machine that wrote it (`HP-06`). Use `/tmp/<name>`, as `mp-2p` and `scratch-capture` do.
- **The harness suite has an install step, and it is two installs.**
  `cd web-runtime && npm ci && npx playwright install chromium chromium-headless-shell`.
  `node_modules/` is gitignored, so without it the fast path dies *three gates in* with
  `ERR_MODULE_NOT_FOUND` naming an innocent file — `cdp-input-test.mjs` passes first because it is the
  only fast gate on raw CDP rather than Playwright (`HP-01`). The lockfile floated `^1.48.0` → 1.62.1,
  which needs Chromium **1234**; an older cache produces a second, different failure after `npm ci`
  succeeds (`HP-02`).
- **`opfs-worker-test.mjs`'s launch loop swallows every error** (`try { … } catch {}` over several
  option sets). It will find *a* working browser config and pass while every other Playwright gate
  fails identically, so an environment fault looks like a per-test bug (`HP-03`).

---

### 4a. A busy machine is part of the test; a red input gate is not proof of load (2026-12-14)

`skirmish-soak-test.mjs` and `click-consumer-test.mjs` failed twice while another project's headless tests
ran (loadavg ~29) and passed 5/5 on a quiet box, which read as "load breaks input". A controlled
experiment (`web-runtime/input-load-repro.mjs`, 75 runs, see OPEN-ITEMS §0p 2026-12-14) says otherwise:
- **The dead-input state is real and load-independent.** 3 of 60 runs without injected load died (page counts
  presses, `input.sdl_left_down` flat, ESC dead, `logic.frame` advancing, never recovers), one at loadavg 5;
  0 of 15 with `stress-ng` up to 200% of cores. So a red soak of that shape is a genuine rare input death
  (about 4% of a 3-minute match), not a busy-box artefact, and a green 5/5 on a quiet box proves little.
  Do not rerun until green and call it load.
- **The timeouts are not what failed.** Under 200% injected load the match still started within 13 s of
  START and ESC opened the quit menu within 2 s; input is not delayed by CPU starvation at these levels.
- **`[gxwm] winUnsetModal REFUSED ... (head=-1)` is background noise** (~60/s in every healthy run), not a
  symptom; do not cite it as evidence of the dead state.
- **A 1 Hz oracle needs a settle window, and a lost-press verdict needs the cumulative reconcile**: judge a
  press 4 s after the release and re-check against the cumulative counters at the end; a late batch is not a
  loss.
- Machines are never quiet here (other agents' Chromes): both gates now print `[load] start/end` (the
  `scripts/loadavg.mjs` stamp) so a red run is read against the box. Measure the loadavg, do not assume it.

## 4b. Three traps the BYO wizard added (2026-08-06)

- **A test that is red and unreferenced by `ci.sh` is indistinguishable from one that passes.**
  `byo-mount-test.mjs` went red the moment on-demand OPFS reads became the default — archives are
  now deliberately zero-byte MEMFS placeholders, so its contents assertion could never match — and
  it stayed red across four commits because nothing ran it. Two task-level regression lists named
  it and passed *before* the flip; the flip came later. **If a suite is worth writing, wire it into
  `ci.sh` in the same commit.** Nobody has swept the rest of `web-runtime/` for the same shape.
- **Asserting the absence of something proves nothing about the thing you wanted.** The boot-routing
  gate originally checked "no wizard appeared" for the routes that are supposed to boot. Sabotaging
  the run-dependency release so the engine hung *forever* still produced `PASS: 0 failing checks`,
  and so did making the mount copy nothing. Absence of a wizard is not evidence of a boot. The gate
  now asserts positively that the engine started **and** a file is mounted — and note the oracle is
  a `[INI]` console line plus `FS.stat`, not `Module.calledRun`, because `calledRun` is not an
  exported runtime method in this build and exporting it would cost an engine relink. A dual-signal
  proxy that was sabotage-verified in both directions beats a single clean-looking one you cannot
  have.
- **The OPFS I/O worker holds an exclusive sync access handle for the life of a loaded page**, so a
  harness that writes into OPFS directly while a page is still open will race it — and this only
  started biting when on-demand reads became the default. The fix is choreography, not
  synchronisation: navigate the page away (or close it) before seeding, and re-open afterwards. A
  test that starts failing the week a default flips is usually being told something true.

## 4c. Three traps the resolution work added (2026-08-28)

- **A pixel-coordinate click harness silently breaks when the canvas stops equalling the viewport.**
  Every capture harness hardcodes click coordinates as canvas pixels read off a 1280x800 screenshot.
  That held only while the canvas backing == the CSS box == the viewport. Since the boot clamp/floor
  (2026-08-28) the engine renders at a clamped resolution and `web/game-html.mjs` `fit()` CSS-scales
  the canvas into the viewport, letterboxed — so canvas pixels and page pixels diverge, and a raw
  coordinate lands on the background. `options-roundtrip-test` reported the "Alternate Mouse Setup"
  check box "did not toggle": a real-looking product failure that was a harness-coordinate bug.
  **Map every canvas-space constant through the canvas's live `getBoundingClientRect` box** (the
  `P()` helper in `options-roundtrip-test.mjs`, `toPage()` in `skirmish-resize-test.mjs`). The others
  in `web-runtime/` that click by pixel have not all been swept.
- **A geometry oracle passes on a black picture.** `canvas-resize-test` (now retired) and the first
  version of `resize-resolution-test` asserted `canvas.width/height` and event counts. Both were
  green through the pass-3 menu-kill (a transition group holding destroyed windows) and through
  every 16-bit-fallback black scene. **A rendering gate needs a picture oracle**: sample a known
  gadget's flat fill for the menu, and the region where the 3D scene should be for "not black" —
  calibrated on the boot frame so it cannot pass vacuously. Both are red-checked against the broken
  build in `resize-resolution-test.mjs`.
- **Boot at the sizes that actually break, not round numbers.** The black scene reproduced only at
  21:9, at `devicePixelRatio != 1`, and at 1280x713 — the last found solely because
  `options-roundtrip-test` opens a 713px-tall window. Gate A5/A6 now boot 2560x1080 and dpr 2
  explicitly; a harness whose window height is unusual is a coverage asset, not a nuisance.

## 5. Repo and process

- **An exported `GH_TOKEN` overrides `gh`'s stored login**, so pushes to the repos here fail as
  `Permission denied` or — worse, because it reads as a missing repo — `Repository not found`, when
  the token belongs to a different account. Prefix remote operations with `env -u GH_TOKEN`.
- **Push the submodule before its parent**, or the parent's pointer names a commit nobody can fetch.
  Order: engine → game → SDK. `ci.sh` guards a *dirty* submodule, not a *forgotten push*.
- **A new pre-engine script must be added in TWO places, or it 404s in one build only** (`GT-03`).
  `scripts/serve-game.mjs` serves `web/` scripts from an explicit **allowlist**; the static build
  copies its own set. `gl-backend.js` was added to `game-html.mjs`, copied by `build-static.mjs`, and
  missing from the allowlist — so it worked in `dist/` and 404'd under `serve-game.mjs`. The failure
  is silent: the page simply never runs it.
- **`cd <submodule> && git status` reports the PARENT repo when the submodule is uninitialised**
  (`GT-02`).
  The directory exists and is empty, git finds no repo there, walks up, and answers about the tree
  above — so the engine-clean gate printed `clean` on a fresh clone with **no engine in it at all**.
  Found by actually cloning this repo into `/tmp` and running `ci.sh`, not by reading it. Gate on
  `git submodule status` instead: `-` means uninitialised, `+` means checked out at a commit the
  parent does not record. Both defeat "the artifact under test is the committed source".
- **"It compiled" is not evidence it shipped.** Assert the change reached the artifact:
  `grep gxTelemetry build/wasm-engine-release/GeneralsMD/*.js`, `strings -a … | grep opfs.read.count`.
  And after any engine rebuild, re-`ln -f` the `.js`/`.wasm` into `build/shrunk-audio-only` or the
  harnesses keep testing the old binary.
- **The platform seam is generated.** `engine/GeneralsX/cmake/dx8.cmake` emits
  `dx8wasm_platform_seam.cpp`; `dx8wasm/runtime/platform/platform_sdl3.cpp` is **not** compiled. Patch
  the generator.
- **An A/B across two build directories varies more than you think.** "Shrunk vs original" initially
  compared a Release engine with new assets against a **Debug** engine with old ones. Hardlink the
  reference bundle beside the *same* engine and diff the engine hashes first.
- **A negative result is only as broad as the search that produced it.** "A filesystem-wide search
  finds no `*.big`" parked a whole tier; the archives were on the Desktop the whole time. Record the
  search scope inside the claim.
- **Close ledger items in the same commit that fixes them.** `OPEN-ITEMS.md` drifted from the tree
  inside six hours the one time that didn't happen.
- **Adding a test to `ci.sh` is not the same as making it runnable** (`HP-04`). `byo-mount-test` was
  added to the heavy list precisely *because* "an ungated test is a test that rots" — with a `DIST`
  default that resolved on one machine, and `ci.sh` passes no `DIST`. The gate existed and still
  exercised nothing anywhere else. **Watch a newly gated test run from a clean checkout**, not from
  the tree you wrote it in.
- **`node --check` every file in a mechanical multi-file sweep.** A replacement correct in fourteen
  files was a hard `SyntaxError` in the fifteenth: `mp-loss-test.mjs` already binds `join` at top
  level to the *joining peer*, so importing `node:path`'s `join` is a redeclaration, not a shadow
  (`HP-07`). Use `fileURLToPath(new URL('..', import.meta.url))` when the name is taken. Uncaught, it
  would have surfaced only inside a GPU-only gate.
- **A `Get*` stub that returns a plausible `0` is worse than one that fails loudly** (`DG-07`) — a `0`
  gets *restored* into real state, which blanked the entire UI at Detail=High.
- **`grep -rLl` combines two contradictory flags and silently inverts the result** (`TV-10`, a GNU
  grep hazard). Use a bare `-rL`. Relatedly, prefer `git ls-files` over a recursive walk when the rule
  is about *tracked* files — a walk descends into gitignored build output.
- **`ffmpeg` consumes stdin** and swallows the file list inside a `while read` loop; always
  `ffmpeg -nostdin`. **Backticks inside `web/game-html.mjs`** terminate the page template literal.
- **HARD RULE:** the retail install at `<your Zero Hour install>/` is
  **read-only source data**. Tools read from it and write to `build/asset-work/` (gitignored);
  `bigtool.py pack` refuses to write into any tree containing `Generals.exe`, `__Installer` or
  `ZH_Generals`.

---

## 6. Where truth lives

| Doc | Covers |
|---|---|
| [`OPEN-ITEMS.md`](OPEN-ITEMS.md) | **the backlog** — everything not done, not tested, or parked |
| [`STATUS.md`](STATUS.md) | what works today, in one page |
| [`SESSION-RECORD-2026-08.md`](archive/SESSION-RECORD-2026-08.md) | August's narrative, the D2 build sheet, menu coordinates, parked root causes |
| [`MANUAL-TESTS.md`](MANUAL-TESTS.md) | the tests that need a human — phone, eyes, ears, a second player |
| [`RESULTS-2026-07-31-telemetry-verification-program.md`](archive/RESULTS-2026-07-31-telemetry-verification-program.md) | the 84-lesson library with stable IDs |
| [`RESULTS-2026-08-06-hardcoded-paths.md`](archive/RESULTS-2026-08-06-hardcoded-paths.md) | why the harness suite only ran on one machine; the install step; `HP-01`–`HP-08` |
| [`RESULTS-2026-08-06-angle-backend.md`](archive/RESULTS-2026-08-06-angle-backend.md) | 2.3× from Chrome's ANGLE backend; why an iGPU beat a 4080; `AB-01`–`AB-09`; every measurement from that session |
| [`RESULTS-2026-08-07-frame-cost-and-platforms.md`](archive/RESULTS-2026-08-07-frame-cost-and-platforms.md) | the 4× (31.5 → 7.7 ms), what is left, and what Windows/Android do and do not need |
| [`ASSET-COMPLETENESS.md`](ASSET-COMPLETENESS.md) | everything the game needs that is NOT in a `.big` — both asset paths have shipped missing part of it |
| [`LESSONS-2026-08-06.md`](archive/LESSONS-2026-08-06.md) | **index** of all 34 findings from 2026-08-06 — `HP`, `GT`, `BY`, `AB` — with the ledger of what shipped |
| [`INPUT-WALL-wasm.md`](INPUT-WALL-wasm.md) | what CDP can and cannot drive; both input defects in full |
| [`TELEMETRY.md`](TELEMETRY.md) | getting numbers out of a wasm build; the clock trap |
| [`ASSET-SIZE.md`](ASSET-SIZE.md) | the asset-size problem, and the memory measurements |
| [`../AGENTS.md`](../AGENTS.md) | repo rules, build/verify commands, commit conventions |

**Commit convention:** author every commit `Fadi Labib <github@fadilabib.com>`; never add an AI
co-author line. `ci.sh` enforces both over the last 20 commits.
