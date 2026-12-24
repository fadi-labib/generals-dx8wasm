# Open items & backlog — Generals Zero Hour web port

Living inventory of everything **not done, not tested, or parked** as of 2026-07-31 (updated
after the persistence + MP-hardening session, then after the telemetry-and-verification
program — see [`RESULTS-2026-07-31-telemetry-verification-program.md`](RESULTS-2026-07-31-telemetry-verification-program.md),
which carries the evidence and the next experiment for each item added below), then after
**Tiers A and B** of the close-the-backlog plan —
see [`RESULTS-2026-08-01-close-the-backlog.md`](RESULTS-2026-08-01-close-the-backlog.md) for that
session's narrative — which closed §4d entirely, the §4c heavy-path gap, and both §1d input
defects. Then **Tiers C and D1** on 2026-08-04 ([`SESSION-RECORD-2026-08.md`](SESSION-RECORD-2026-08.md)):
§4b shrunk and signed off (2.10 → 1.27 GiB), §1d's remaining flake fixed, and the save/load UI
driven end to end. Ordered by tier (unknown → missing → loose ends
→ known-rough). Each item lists where it lives and how to verify. Update this file as items
close; it is the single source of truth for "what's left" — and it drifted from the tree inside
six hours the one time nobody did, so close items in the same commit that fixes them.

> **August's narrative is [`SESSION-RECORD-2026-08.md`](SESSION-RECORD-2026-08.md)** (one record,
> replacing four dated handovers): Tier C closed and accepted (2.10 → 1.27 GiB), the `clickAt` frame
> flake fixed (5/5 under GPU contention), gadget coordinates derived from the game's own `.wnd`
> layouts, **D1 passing** (the save/load UI driven end to end, proving the *restore* and not just
> that a load ran), the mobile **heap blocker disproved** (§1c — a 256 MiB heap runs the 1.27 GiB
> bundle), §3 closed (3- and 4-player matches through the lobby GUI, plus a real lossy-link defect
> fixed), §4c (CI does run on hosted runners), §6 (the "don't tell the user" text traced to the
> CLI's own file-changed reminder), the §1b lifecycle claims settled — and then **on-demand OPFS
> archive reads built and measured**
> ([`RESULTS-2026-08-05-opfs-ondemand-reads.md`](RESULTS-2026-08-05-opfs-ondemand-reads.md)).
> It also carries the **still-unbuilt D2 build sheet** (§4) and the parked texture root cause (§5).
>
> **If you are writing a harness, read [`HARNESS-TRAPS.md`](HARNESS-TRAPS.md) first.** Six oracles
> here have lied, three of them *by passing* — including two harnesses that asserted a state the
> code was never in. That file is every instance, plus the rules they produced.
>
> **Tests that need a human live in [`MANUAL-TESTS.md`](MANUAL-TESTS.md)** — nothing in it has been
> run yet. Start with the secure-context trap: a phone on `http://<LAN-IP>` can never work.

> **Closed sections live in [`OPEN-ITEMS-CLOSED.md`](OPEN-ITEMS-CLOSED.md)** (pruned 2026-11-15:
> §0, 0b, 0c, 0f, 0k, 0l, 0m, 0n, 0n2, 1d, 4c, 4d, 6), verbatim and under the same section numbers,
> so a `§1d`-style reference still finds its text. Move a section there once nothing in it is open.

**Legend:** ❌ not built · ⏸️ parked/deprioritized · ⚠️ untested (may already work or be broken) ·
🔧 partially done · ✅ done (kept briefly for context, then removed)

---

## 0e. Verification gaps found by auditing this session ⚠️ (2026-08-07)

> **Ordered plan for picking this up:**
> earlier session notes. This file stays the authority on
> *what* is open; that one says *in what order* and why.

- [x] ~~`pack-assets.sh` was missing `Data/WaterPlane`~~ — **fixed 2026-08-07**. Audited by indexing
      all 25375 archive entries: all 127 loose files under `Data/` are disk-only, none duplicated in
      an archive. Full table in [`ASSET-COMPLETENESS.md`](ASSET-COMPLETENESS.md). The packed path was
      missing water textures while BYO had them — the cursors defect in mirror image, found only
      because someone asked "is anything else missed, like the cursors were?".

- [x] ~~**Port the dependency preflight to `dx8wasm/scripts/ci.sh`**~~ (`HP-09`) — **done
      2026-08-07** (`dx8wasm` `ba57dce`). Verified in both directions: with
      `node_modules/playwright` moved aside the run stops at the new gate with the install command,
      and with it present the full run is ALL GREEN. The failure it prevents was confirmed exactly
      as predicted — `npm test` runs `gaxd.test.mjs` first, which imports only node built-ins and so
      *passes* with nothing installed, surfacing the error one file later at
      `loader.browser.test.mjs`.
- [x] ~~**Three harnesses have still never run at all**~~ — **run 2026-08-07, and the framing was
      wrong.** `mp-2p`, `mp-nav` and `video-test` have **zero assertions** and unconditional
      `process.exit(0)`: they are **viewers, not tests**, so "run them to see if they are red" was
      never possible and gating them would only have made them permanently green (`GT-20`). All
      three now carry a header saying so.
      - `video-test`: captured the **menu**, zero video/FFmpeg lines — confirms §2 "cinematics do
        not reach the player" (`GT-22`).
      - `mp-2p`: **stops at the ONLINE/NETWORK submenu**, never reaches the LAN lobby, and names its
        screenshots for stages that never happened; documented healthy signature `sentDst` on 8086
        and 8088 came back **empty** (`GT-21`). **Not evidence multiplayer is broken** —
        `mp-lobby-n.mjs` asserts that chain and is gated under `CI_HEAVY`.
      - `mp-nav`: reports the MP overlay and gxNet objects exist, then stops. That is all it claims.
- [x] ~~**Decide what to do with the three viewers**~~ — **DECIDED 2026-08-08: `mp-2p` deleted,
      the other two stay.** The deciding fact: `mp-lobby-n` already screenshots every stage it
      *asserts* (i0-hosted, i*-joined, i0-lobby-full), so `mp-2p` had no unique capability — even
      renamed, it would be a worse screenshot tool than the gated harness. `MULTIPLAYER.md` no
      longer cites it as the verifier. `video-test` stays (it documents the real ungated
      cinematics defect, `GT-22`) and `mp-nav` stays (trivial, honestly labelled).
- [x] ~~`scratch-capture`'s own defects~~ — **FIXED 2026-08-07** (`HP-10`, `HP-11`, and two more
      found while fixing them). It now preflights the build directory and names `GX_BUILD_DIR` with a
      copy-paste command listing the trees that *do* exist; polls for server readiness instead of
      sleeping 1.5 s, and fails honestly when the port is held by something else; writes
      `<OUT>.log` and `<OUT>.otel.ndjson` beside the screenshot instead of a hardcoded
      `/tmp/gx-console.log`; reports how many lines the stdout tail is withholding; and no longer
      swallows browser-launch errors (`HP-03`, still present in the file that recorded it).
      - **`HP-13`**: the readiness check was written from `ci.sh`'s comment and **omitted the 200 ms
        that makes it work**, so it passed the exact squatter case it was written for. Found by
        running it against a real squatter, not by reading it.
      - **`HP-14`**: the "interesting tail" filter matches `gl`, so every `gl.*` gauge matched — the
        tail was **3 diagnostic lines out of 2714**, all pushed past the cut and invisible in every
        run this harness ever had.
      *Original entry:* ~~never run~~ — **run 2026-08-07, and it works** — but **only with
      `GX_BUILD_DIR` set**. Its usage comment says `node scratch-capture.mjs`; with the default it
      dies `build not found`, because `serve-game.mjs` defaults to `build/wasm-engine` while the
      Release tree is `build/wasm-engine-release`. It also writes its full console log to a
      hardcoded `/tmp/gx-console.log` while stdout carries only the last 40 "interesting" lines,
      which silently truncates any telemetry analysis done from stdout. It was the measurement rig
      for the whole buffer investigation.
- [x] ~~**No gated test covers the sub-range upload path**~~ — **closed 2026-08-07** (`dx8wasm`
      `90a1e6f`). `runtime/test/buffer_range_smoke.cpp` drives a non-zero-offset partial lock and
      asserts both halves of the result; **mutation-tested** by replacing `up_off` with `0`, which
      fails it (`GT-13`). Gated via `phase2.gpu.test.mjs` in `dx8wasm/scripts/ci.sh`.
- [x] ~~**Still no frame-matched *in-game* pixel proof**~~ — **PROVEN 2026-08-07**. `-noshellmap`
      makes the menu static; two runs of the same build then differ in 297 of 912640 pixels, all in
      the FPS-counter/clock strip, which `web-runtime/pixel-proof.mjs` masks. **Baseline vs fixed
      builds render pixel-identically**, and the two builds are provably different — waste ratio
      **128.16 vs 1.00**, `buf_upload_ms` 0.761 vs 0.133 (`GT-16`…`GT-18`). Coverage verified from
      the same run: 49.4 uploads/frame with `gl.buf_whole_locks` = 0, so *every* upload took the
      partial-range path.
      **Limit:** the before/after comparison is a **manual** procedure — a reference PNG is EA
      artwork and can never be committed. CI_HEAVY gates the *preconditions* (determinism +
      coverage), which is what makes the manual run trustworthy (`GT-19`).
- [x] ~~**~45% of the frame is unaccounted for**~~ — **instrumented and answered 2026-08-07**
      (engine `0bc86c21a`). Eleven per-second phase gauges around `GameClient::update()`; **99.7%
      accounted, residual +0.3%**. It was never spread across the client frame: **`TheDisplay->DRAW()`
      is 96.6% of `frame.client`** and everything else sums to under 3.4%. Inside that phase, GL calls
      are 2.27 ms and **non-GL scene work is 2.42 ms** (`AB-20`, `AB-21`).
      [RESULTS-2026-08-07-client-frame-phases.md](RESULTS-2026-08-07-client-frame-phases.md).
- [x] ~~**The 60 fps cap is unconfirmed**~~ — **measured 2026-08-07**. Removing the browser's cap
      gives **88 fps median**, so the limit is the browser's **rAF cadence**, not the engine's
      `FramePacer`. Both predicted exactly 60, which is why reading the code could not settle it
      (`AB-23`). The absolute 60 still belongs to this headless environment's refresh cadence.
- [ ] **DEMOTED — the 2.42 ms of scene work inside `TheDisplay->DRAW()` has no breakdown**
      (2026-08-07). Was the top performance item; **now marked do-not-start**. Even uncapped, engine
      work is 33.5% of the frame, so this is worth **0% at 60 Hz** and **~21% as an absolute ceiling**
      uncapped (`AB-24`, `IM-16`). **Re-validated under a 400-unit battle** — fps never below 57,
      peak `frame.client` 3.766 ms of a 16.67 ms budget — so the demotion is not a menu artifact
      (`AB-28`). Revisit only for a specific weaker target — mobile, integrated GPU, high-refresh
      display — and bound the payoff first.
- [x] ~~**What is the 7.56 ms outside the engine? The only performance question left**~~ —
      **CLOSED 2026-08-08, by falsifying its premise.** The GPU timer instrument was built
      (`gl.gpu_ms` via `EXT_disjoint_timer_query_webgl2`, probed available+functional first,
      `dx8wasm` `728ee05`) and its first captures showed the 7.56 ms does not exist on this rig:
      **uncapped runs at 199–202 fps, not 88** — the out-of-engine gap is ~1.7 ms, engine CPU is
      **67%** of the uncapped frame (the inverse of `AB-24`'s 33.5%), and the port is **not
      GPU-bound** (GPU execution 2.0 ms of a 5.0 ms frame at 21–46% utilization). The capped run's
      8.67 ms of GPU time vs 2.02 uncapped is idle-clock inflation (`AB-32`) and resolves the P8
      tension in the other direction. Yesterday's 88 fps does not reproduce and its rig was never
      recorded; Chrome updated to 151.0.7922.75 in between — correlation, not proven cause
      (`IM-19`). [RESULTS-2026-08-08-gpu-frame-time.md](RESULTS-2026-08-08-gpu-frame-time.md).
- [x] ~~**No gated test covers the buffer-upload *instrument***~~ — **CLOSED 2026-08-08**
      (`dx8wasm` `ebbeb69`). `runtime/test/buffer_gauge_smoke.cpp` drains a real once-per-second
      emission in-process and asserts two exact values: a correct whole+sub-range window reads
      `gl.buf_waste_ratio` exactly **1.0**, and a fresh buffer whose *first* lock is a sub-range
      reads exactly **2.0** — pinned by the first-upload-is-whole-buffer correctness rule
      (`AB-13`), so the "gauge can report waste" half cannot rot into vacuity. **Mutation-tested**
      (`GT-13`): forcing whole-buffer respecification fails it at exactly 4/3 while
      `buffer_range_smoke` stays green — pixel-identical output is why the pixel smoke could never
      gate this. Gated via `phase2.gpu.test.mjs` in `dx8wasm/scripts/ci.sh`.
- [ ] **Nothing was verified by a human.** Everything green tonight is machine-verified. Still
      unanswered: T7's judgment questions (does the wizard read as trustworthy?), audio, a real
      second player for multiplayer, and whether the game *feels* right at the new frame rate.
- [x] ~~SDK rendering tests after the buffer change~~ — **done**: `dx8wasm/scripts/ci.sh` ALL GREEN,
      24 pixel smokes + determinism stable across 3 runs (`70f71745`). Ran only *after* committing,
      which is `GT-08`.

---

## 0i. Performance regression gate — **the waste ratio is now gated** ✅, a time bound is not ⚠️ (2026-08-07)

Full gap inventory: [VERIFICATION-GAPS-2026-08-07.md](VERIFICATION-GAPS-2026-08-07.md).

Verified by search across `scripts/ci.sh` and every `web-runtime/*.mjs`: **`frame.client` is
referenced only for presence and count, never magnitude, and `gl.buf_waste_ratio` is asserted
nowhere.** A change could take the frame from 5.4 ms back to 25 ms and every gate stays green.

This also **retracts a claim made earlier the same day**: `gl.buf_waste_ratio` sitting at 1.0 was
written up as "a permanent regression detector … in every ordinary capture". It detects nothing,
because nothing reads it (`GT-23`).

- [x] ~~**Assert `gl.buf_waste_ratio` ≈ 1.0** in a CI_HEAVY capture~~ — **DONE 2026-08-07**.
      `web-runtime/perf-guard.mjs`, gated in `scripts/ci.sh` under `CI_HEAVY`, riding the pixel-proof
      capture rather than paying for its own. Threshold 1.5; fixed reads **1.004**, whole-buffer
      respecification reads **128.16**. **Verified against a real pre-fix build**, not a synthetic
      one, and it checks coverage first so a capture that drives no uploads fails instead of passing
      vacuously (`GT-24`). Also watches `buf_lock_oob` and `buf_unlock_unmatched`, either of which
      would silently corrupt the ratio and make the gate a liar.
- [x] ~~**Assert an upper bound on `gl.buf_upload_ms` or `frame.client`.**~~ — **DONE 2026-08-09.**
      `perf-guard.mjs` now bounds `frame.client`'s steady-state mean at 8 ms (measured basis:
      1.38 ms on this rig's `-noshellmap` capture — ~5.8× headroom, catches 10×). Parses the SPAN
      shape explicitly (`AB-17`), skips the 200 boot spans, bounds the mean never the max, and
      fails on span *absence* rather than sailing through on mean(0). **Verified in all three
      directions** (`GT-12`): real capture passes, ×10-inflated spans fail with the diagnostic,
      stripped spans fail on coverage. Deliberately NOT bounded: `gl.gpu_ms` — idle-P-state
      inflation makes any meaningful bound flake on power policy (`AB-32`). Also stated in the
      guard: the pre-fix *buffer* regression only costs ~0.6 ms on this light scene, so the waste
      ratio stays the guard for that; this bound exists for every OTHER way the frame decays.
- [x] ~~Obstacle, stated~~ — unchanged and accepted: the bound runs only under `CI_HEAVY` on known
      local hardware, which is also what makes a wall-clock threshold safe to carry (`GT-24`).

---

## 0j. The client-phase instrument is resolution-limited ⚠️ (2026-08-07)

`performance.now()` in the game's context ticks at **5 µs** (measured — `crossOriginIsolated` is
true, so the coarse 100 µs clamp does not apply). Five of the eleven client phases report
**0.001–0.003 ms, below a single tick**: `shell`, `strings`, `terrain`, `video`, `display_update`.

- [x] ~~Are the small phases real?~~ — **no, they are bounds.** Each is ≲5 µs/frame. That is still
      enough to conclude they do not matter, but **the printed values are not data** and must not be
      quoted as such (`IM-18`).
- [x] ~~Is the +0.3% residual real?~~ — **no.** Two clock reads per phase across ten phases allow
      ±50 µs of quantization against a +15 µs residual, so it is indistinguishable from zero. The
      accounting is *better* than "99.7%" implied, for a different reason than that number gave.
- [ ] If a future breakdown needs sub-5 µs phases, it needs a different technique — accumulate across
      frames before dividing, rather than timing each occurrence.

---

## 0h. The slowest player sets everyone's simulation rate — read from source, never measured ⚠️ (2026-08-07)

In a network game the common logic rate is `ConnectionManager::getMinimumFps()` — **the minimum
across all connected slots** — clamped to `[MIN_LOGIC_FRAMES, m_framesPerSecondLimit]` and broadcast
via `processRunAheadCommand`. A comment at the call site notes the average is fed by the **display**
frame rate, not the logic rate. Full mechanism, with the other three brakes (lockstep barrier,
run-ahead window, adaptive self-slowdown): [MULTIPLAYER.md](MULTIPLAYER.md).

**Consequence, if the code does what it says:** one player's rendering performance degrades
*everyone's* simulation. Before the 2026-08-07 buffer fix a client on Chrome's default ANGLE/OpenGL
rendered at **33.8 fps** and would have dragged the whole match toward ~34 for every player; after it,
59.3 puts the negotiation at the 60 clamp. That makes the buffer fix a multiplayer fix, and it means
the ANGLE-backend banner was never only about the person reading it (`AB-27`).

- [x] ~~**Nothing here has been measured.**~~ — **MEASURED 2026-08-08: coupling CONFIRMED, ~1:1.**
      `mp-lobby-n.mjs` grew an opt-in measurement mode (`THROTTLE=<rate>` CPU-throttles the last
      instance via CDP mid-match), decision rule fixed before the first number. At `THROTTLE=50`:
      the throttled instance fell 30.3 → 15.3 logic fps (−49%) and the **un-throttled** peer fell
      30.3 → 15.9 (−48%) — the match converges on the slowest player's rate, so
      `getMinimumFps()` is live and `AB-27` upgrades from read-from-source to measured.
      Two method notes: `THROTTLE=8` produced a 0% drop on the *throttled* instance itself — the
      instrument-validity gate (throttled must drop ≥25% or the run says nothing) correctly
      refused to interpret it; a throttle below the logic tick's budget never bites, which is why
      `lifecycle-test` had needed 50×. And this is headless SwiftShader on one machine — the
      mechanism is proven; absolute rates on real hardware may differ.
- [ ] **A real-network variant still needs two machines** — see
      [MANUAL-TESTS.md](MANUAL-TESTS.md). The coupling mechanism itself no longer depends on it.

---

## 0g. `web/gl-backend.js` told players something false — **FIXED**, one check still open ✅⚠️ (2026-08-07)

The in-game banner **said** Chrome on OpenGL "costs about **2× the frame rate**" and tells the player to
switch to Vulkan; it no longer quantifies the difference at all, and `gl-backend-test.mjs` asserts the
claim cannot return. That was true when it was written. After `Unlock` learned to honour the locked
range, `frame.client` is **5.43 ms on OpenGL vs 5.74 ms on Vulkan — a 1.06× gap**, because the
backend-sensitive cost *was* the whole-buffer respecification (`AB-16`).

- [x] ~~**Reword the banner**~~ — **done 2026-08-07**. The multiplier is gone entirely; the copy now
      names the backend in use and says trying Vulkan is cheap, which stays true regardless of the
      number. **`gl-backend-test.mjs` now asserts no performance multiplier can come back** — and
      that guard was itself verified against the historical `2×` string, because the first version of
      it matched `2x` and *missed* `2×` (`GT-15`).
- [ ] **Re-measure on a second GPU vendor.** Still open, and the reason the banner was softened
      rather than deleted. An integrated AMD/Mesa machine beat the 4080 on the OpenGL path, so the
      vendor rule (`r.slow`) may still be right for reasons this session did not test. **Needs
      hardware this session did not have.**
      ~~and in a live skirmish~~ — **the skirmish half is done**: measured under `-stress` with 400
      units in combat, the port stays at the 60 cap using 23% of its frame budget (`AB-28`), so the
      menu-only caveat no longer applies to the frame numbers. The *backend convergence* specifically
      was still only measured on the menu, on NVIDIA.

`AB-16` is the general lesson: **a conclusion can expire when its cause is fixed**, and this one had
been shipped to players as an instruction. Findings that become UI need an owner and a re-check.

---

## 0d. Platform coverage — claimed, not measured ⚠️ (2026-08-07)

[RESULTS-2026-08-07-frame-cost-and-platforms.md](RESULTS-2026-08-07-frame-cost-and-platforms.md)
predicts Windows is unaffected by the ANGLE finding (it defaults to **Direct3D 11** there, not
OpenGL) and that Android needs the *buffer* work more than desktop does. Both are reasoned from
ANGLE's documented per-platform defaults. **Neither has been run.**

- [ ] **One capture on Windows** — read `window.__gxGL` and `frame.client`. If ANGLE reports `d3d`
      and the frame is healthy, the prediction holds and can stop being hedged.
- [ ] **One capture on Android** — `adb reverse` recipe is in [MANUAL-TESTS.md](MANUAL-TESTS.md).
      Expect the buffer uploads to dominate harder: tile-based GPUs interact badly with mid-frame
      respecification, and bandwidth is shared with the CPU.
- [ ] **Neither claim should be repeated as fact until then.** This session spent four hours on a
      mechanism that explained every symptom and was false (`AB-05`).

---

## 0p. v0.2.0: cursor moves but clicks do nothing, reported live — ROOT CAUSE FOUND, fixed in v0.3.5 ✅ (2026-11-18, fixed 2026-12-14)

**Root cause (2026-12-14):** SDL3 was compiled with `SDL_THREADS_DISABLED` (SDL defaults `SDL_PTHREADS`
to OFF on Emscripten), so its event-queue mutex was a no-op. Under `PROXY_TO_PTHREAD` the canvas
pointer handlers run on the **browser main thread** and push into SDL's queue
(`SDL_emscriptenevents.c`: `MAIN_THREAD_EM_ASM` listeners call `Emscripten_HandlePointerGeneric`
directly), while the engine thread pops from it in `SDL_PollEvent`. The unlocked doubly-linked
queue can tear (head lost, tail detached); every later event, mouse and keyboard alike, is then
appended where `SDL_PollEvent` never looks. That is exactly the field state: the page sees every
press, SDL's button mask still changes (state is updated before the push), the sim runs, and
nothing reaches the engine until a reload. Fix: engine `cmake/sdl3.cmake` sets `SDL_PTHREADS=ON`
(engine PR #9). Proof, `MODE=flood` in `input-load-repro.mjs` (page-thread pointermove bursts that
widen the race):

| engine | clicks during flood | clicks after flood | ESC |
|---|---|---|---|
| before (v0.3.4) | 0/21, 0/21 | **0/8, 0/8 (dead for good)** | 0/8, 0/8 |
| after | 0/27, 1/21 | **8/8, 8/8** | 10/10, 8/9 |

Clicks lost *during* the fixed engine's flood are the engine's own mouse ring overflowing
(`input.sdl_ring_full_dropped` 20-26k) at the flood's ~6000 synthetic moves/s, far above any real
mouse; input recovers as soon as the burst ends. The dead-input toast now says to report and
reload and offers a Reload button.

**2026-12-15, recheck under load on v0.3.6 (plus the AUD audio fix, which does not touch input):** the
14 Dec matrix again, `input-load-repro.mjs`, 5 runs each at 0 / 100 / 200% `stress-ng` load (measured
load1 means 2.5-6.3 / 28-32 / 49-57 on 32 cores): **15/15 CLEAN**, 418 match presses all landed, 88 ESC
probes all opened the quit menu (worst lag 2.3 s). The 5-round skirmish soak that failed on 13 Dec, rerun
under 64 `stress-ng` CPU workers (load1 up to 68): **PASS 5/5**, fps 37-46, no dead-input verdict. With the
pre-fix rate (~4% of runs) 15 clean runs alone would not prove much; the flood A/B above is the proof of
the fix, this only confirms load does not bring the state back.


**Report (owner, generals.fadilabib.com, v0.2.0):** "after starting the game, the mouse was moving
but not clicking." Where exactly (menu / match / right after the BYO wizard), browser, OS,
fullscreen, and whether it recovered: **not yet known**.

**What changed in input since v0.1.0:** the upstream merge rewrote `SDL3Mouse::scaleMouseCoordinates`
(it recomputes the aspect-fit rectangle in SDL logical coordinates instead of using our
`getViewportRect` pixels); the web now reveals the main menu without waiting for motion (engine
#4); `touch-controls.js` swallows native touch/pen pointer events (mouse untouched); the MP bar
gained a name box and a join box.

**Ruled out headlessly, 2026-11-18, Release build `a52b8e7c9`, real-GPU Chrome:**
- clicking the auto-revealed main menu with no prior motion opens SOLO PLAY;
- in a skirmish, a click reaches every hop (`input.sdl_left_down`, `input.wm_left_down`,
  `input.wm_left_down_used` all 1);
- at device-pixel ratios 1.25, 1.5 and 2, SOLO PLAY is hit where it is drawn (the coordinate
  rewrite was the main suspect);
- the canvas holds focus throughout.
Not covered by that: a real OS window and mouse, the BYO import flow before boot, fullscreen.

**When it happens again, before reloading:** DevTools Console, click a few times, wait 3 s, filter
`gxinput`. The page watchdog (`web/game-html.mjs`) names the hop that lost the click:
- `clicks reach the page but not SDL` -> browser focus/pointer routing (page side);
- `... in-game input is disabled with no menu up (the §0o dead state)` -> §0o again;
- `the GUI swallowed every click with no menu up` -> stale modal/captor in the engine GUI;
- `mouse idle while sim runs -> {...}` -> its JSON has focus, fullscreen, pointer lock, canvas
  coverage, backing vs CSS size and the engine gauges.
These lines exist only in that tab; field telemetry (below) would keep them.

**Capture path for launch (2026-12-13): the problem report.** `web/problem-report.js` keeps the last
20 watchdog verdicts, the last 10 uncaught errors / rejections / engine aborts, WebGL context losses
and the latest `gui.*` / `logic.*` / `engine.active` gauges in the tab, and turns them into a
GitHub issue the player reviews and files: About (i) -> **Report a problem**, or the "Something went
wrong. Help fix it?" toast. The toast appears for an uncaught error, an engine abort, a context loss,
the §0o dead-state or GUI-swallowed verdicts, and for "clicks reach the page but not SDL" only after
**3 within 60 s** (one or two is the known false alarm above); never for "mouse idle". Once per kind
per page load; "Don't show again" persists. The issue lands in `bug_report.yml`'s `report` field with
build, browser and GPU prefilled. Nothing is sent automatically, so a report needs a player who
clicks. Gate: `web-runtime/problem-report-test.mjs` (CI_HEAVY), including that a click through the
toast still reaches SDL. What a report excludes: `docs/PRIVACY.md` "Problem reports".

**2026-12-12:** `skirmish-soak-test.mjs` (repeated skirmishes in one page, real input) did not
reproduce it: no lost press in any run on either engine. It did show that the watchdog's "clicks
reach the page but not SDL" verdict was a false alarm caused by comparing instant page counts with
1 Hz engine counters. The watchdog now judges one window late, which reduced the false alarms
(from 5-14 per soak run to 4) but did not remove them, so that verdict alone is not evidence
of a lost click on any version. Still open; needs a capture from a real machine.

**2026-12-14: the dead state REPRODUCED headlessly, and it is not caused by CPU load.** Question: does
"under heavy CPU load the §0p state reproduces; busy machines are a likely trigger" hold? Rig:
`web-runtime/input-load-repro.mjs` (boot a skirmish on the Release engine, real GPU; for 150 s move,
left-click terrain, press/release ESC, presses whose mouse-up lands outside the canvas or after a window
blur + background tab; 1 Hz sampling of every hop counter, `input.sdl_buttons`, `gui.*`, `logic.frame`;
then 40-45 s of recovery probes after the load stops; a "dead-state battery" runs the first time 3 presses in
a row do not reach SDL). Load is `stress-ng --cpu N` started and killed by the script itself (own process
group, `--timeout` as a second stop), from just before START until the match phase ends. The box was
**never quiet** (foreign load 5-37 on 32 cores, other agents' Chromes), so the table gives the *measured*
1-minute loadavg mean per run, not only the nominal level.

| nominal load (stress-ng workers) | runs | measured load1 mean (min / median / max) | dead-input occurrences | transient | sticky | worst START-to-match / worst ESC lag |
|---|---|---|---|---|---|---|
| 0 (none of mine) | 5 | 5 / 18 / 37 | 1 | 0 | **1** | 6 s / 2 s |
| 50% (16) | 5 | 17 / 23 / 71 | 0 | 0 | 0 | 8 s / 2 s |
| 100% (32) | 5 | 29 / 32 / 34 | 0 | 0 | 0 | 8 s / 1.8 s |
| 200% (64) | 5 | 51 / 57 / 87 | 0 | 0 | 0 | 13 s / 1.8 s |
| mechanism and wider runs, no injected load, 2-5 game instances in parallel: lost-mouse-up shapes only (8), plain (37), ESC-only (6), clicks-only (4) | 55 | 4.5 / 14 / 57 | 2 | 0 | **2** | 9 s / 2 s |

Totals: 75 runs, 1,889 match-phase presses (1,402 plain clicks, 267 up-outside, 220 up-after-blur) and 582
ESC probes. **3 STICKY occurrences, 0 TRANSIENT.** With
stress-ng on (15 runs, up to 200% of cores, loadavg up to 87): 0 occurrences, 0 late or lost presses,
ESC always open within 2 s, match start at most 13 s after START. Without it: 3 of 60 runs. 3/60 vs 0/15
is not a significant difference; what it excludes is a strong load effect (a 200% CPU burn never even
delayed input beyond the 4 s settle window). Pure CPU starvation does not produce this state.

The three sticky runs (all with the engine still ticking, `logic.frame` advancing about 30/s):

| run | onset | loadavg at onset | other browser instances | page presses vs `input.sdl_left_down` | `input.sdl_buttons` at rest | ESC | recovered |
|---|---|---|---|---|---|---|---|
| L0-r2 | 11 s after match start, right after a press whose mouse-up was outside the canvas | 30 (foreign) | foreign Chromes | 35 vs 6 | 0 | quit menu never opens (4 of 5 probes) | no, 200 s later still dead; load had stopped |
| M-outside-3 | 177 s after match start, during recovery | 22 | 2-3 of mine | 45 vs 41 | 0 | dead | no, 45 s |
| Qa-6 | 165 s after match start, during recovery | 5 | 2 of mine | 42 vs 33 | 0 | dead | no, 48 s while every remedy was tried |

In every case: the page counted each press and release (trusted `pointerdown` on the canvas and
`pointerup` on the document, equal counts, no `pointercancel`), `document.hasFocus()` true, canvas
focused, no pointer capture or lock; `input.sdl_left_down`, `input.wm_left_down` and the `input.click`
records simply stop; `sdl_left_down_dropped` and `sdl_ring_full_dropped` stay 0; `gui.modal`,
`gui.captor`, `gui.grab` 0, `gui.input_enabled` 1, `logic.paused` 0, `engine.active` 1. **The keyboard is
dead too** (ESC does not open the quit menu; a synthetic Escape on the canvas does not either). This is
the state the soak's round-4 failure showed (page-but-not-SDL plus ESC dead while `logic.frame` advances),
so that failure was real input death, not a harness lie; it is also what the owner described.

What the battery established on Qa-6 (the only occurrence where it ran while the page was alive; the
other two died before it existed or outside the match loop):
- a synthetic `pointerdown` held on the canvas makes the `input.sdl_buttons` gauge read **1**: SDL's JS
  handlers still run and SDL's own button state still updates. So the page-to-SDL hop is alive;
- a synthetic `pointerdown`+`pointerup` and a synthetic Escape produce **no** engine-side counter and no
  quit menu: the loss is **downstream of SDL's state machine, between SDL's event queue and the
  engine's `SDL3Mouse::addSDLEvent` / `SDL3Keyboard::addSDLEvent`** (`SDL3GameEngine::pollSDL3Events`
  still runs: it publishes the 1 Hz gauge). Candidates: `SDL_PollEvent` not surfacing events (SDL's queue
  caps at 65,535 events and then `SDL_PushEvent` fails silently), or events surfacing and being dropped before
  the counter. **Not located**: the Release engine exposes neither the queue depth nor the poll result;
- none of these revived it: `canvas.focus()`, a synthetic and a trusted pointer leave+enter, window
  blur+focus events, a background tab and back, a trusted right click. Reload is the only known remedy.

**Ruled out (with the evidence):**
- *A lost mouse-up leaving SDL's left button "down"* (the leading hypothesis): `input.sdl_buttons` was 0 at
  rest in every occurrence; 487 presses whose mouse-up was outside the canvas or after a blur + tab switch
  produced 5 not-landed presses, all inside the already-dead L0-r2 run, none before it died; SDL registers the up
  through a `document`-level `pointerup` listener (SDL3 emscripten backend, `SDL_emscriptenevents.c`:
  down on the canvas, up on `document`), so a release outside the canvas still arrives (page up count ==
  down count in all 75 runs). Forced experiment (`MODE=stuck`: a synthetic `pointerdown` the browser never saw,
  so SDL believes LEFT is held; the gauge reads 1): the **first** real click is dropped, its release clears
  the state, the second click works, and the state never recurs. A stuck button costs one click, never "clicks
  do nothing for ever", and it cannot kill the keyboard.
- *CPU load as the trigger*: above. *Page-only starvation* (CDP `setCPUThrottlingRate`): not run, unnecessary
  after the above; the script supports `THROTTLE=n`.
- *Harness artefacts*: counters and per-press fates are reconciled against cumulative engine counters with
  a 4 s settle (1 Hz batches), a late batch never counted as a loss, input is released and clicked with
  frame-counted waits (`cdp-input.mjs`), and the dead state persisted for minutes after all injected load
  stopped, with synthetic non-CDP events dead too.
- *The `[gxwm] winUnsetModal REFUSED id=... (head=-1)` storm* is **not** a signal: it is ~60 lines/s in every
  healthy run from the first frame (10,000-12,000 per run, load 0 to 200%). It means some window callback
  calls `winUnsetModal` on a window that is not modal, every frame, and that is harmless noise. (Whoever
  reads the soak's trace should discount it.)

**Verdict on the claim: REFUTED as stated.** "Heavy CPU load reproduces §0p" is not supported (0/15 under
up to 200% injected CPU load) and "heavy tests are only reliable on a quiet machine" is the wrong lesson:
the dead state occurred at loadavg 5 (Qa-6), roughly **4% of runs of a 3-minute match, independent of
injected load**. An 8-minute soak (5 matches) therefore has a double-digit-percent chance of hitting it on a
perfectly quiet machine, so a soak failure of this shape is a real, rare engine/SDL input death, not
evidence of a busy box, and a run of 5/5 passes proves little. What this does not exclude: concurrent
browser/GPU instances (other projects' headless Chromes) as an aggravating factor. All three sticky runs
had two or more WebGL browsers running at once, but so did many clean runs, and the sample is too small to say.
The soak's second failure (score screen -> shell map did not load in 180 s) is a different symptom and was
not investigated here.

**Proposed fix (NOT implemented; needs the location first).**
1. Instrument the engine (one build): in `pollSDL3Events` publish 1 Hz gauges `input.sdl_queue_depth`
   (`SDL_PeepEvents(nullptr, 0, SDL_PEEKEVENT, SDL_EVENT_FIRST, SDL_EVENT_LAST)`), a counter of events
   returned by `SDL_PollEvent` per type, and `SDL_GetError()` text when it is non-empty. The next occurrence then
   says "queue full / empty / events dropped after poll". Add them to the dead-input snapshot.
2. Page side, today: treat "page presses rising, `input.sdl_left_down` flat for 6 s, and `engine.active` 1"
   joined with an ESC that does nothing as a real dead verdict (it already is, via the 3-verdict rule), and make the
   toast's first line "Input stopped responding: reload the page" since reload is the only remedy found.
3. Once located: a self-heal in the engine (drain/flush the SDL queue, or re-run input init) if the
   cause is queue state; otherwise a fix at the producer.
Repro for the next session: `LOAD_PCT=0 DUR_S=150 node web-runtime/input-load-repro.mjs`, about 4%
per run; run it 3-4 in parallel (own `PORT`) to collect occurrences faster, and read `*.json` `battery` entries.

**Anonymous field data (replaces the opt-in dataset; phase 1 built 2026-12-20, still dark on the live
site).** Phase 1 is done: default-on, anonymous, one switch per stream. Streams `errors`, `watchdog`,
`replays`, `result`; relay switches, daily budgets and `/v1/config`; replay sidecar v2 with the
match outcome and score stats; a notice and About-panel checkboxes; `gx-data-choices` is the only
thing in localStorage; a per-tab random ID instead of a stored session ID; `scripts/release-archive.sh`
(archives each release's engine build, which replays need to re-simulate) and
`scripts/check-archive.sh` (a collecting build is deployed only once its engine build is archived). docs/PRIVACY.md and docs/DATASET.md describe it. **The live site is still
dark:** it collects nothing until the owner deploys the relay (Cloudflare Workers Paid, R2 bucket
`gx-gameplay-dataset`, `npx wrangler deploy` from `relay/`, `node relay/check-deployed.mjs` green) and
rebuilds and deploys the site with `DATASET_RELAY_URL` (after `scripts/release-archive.sh` and a green
`scripts/check-archive.sh dist`). **Phase 2 is open:** streams `perf`, `setup`
and `visits` (not collected, not described as collected in PRIVACY.md).

History of the first, opt-in version follows.

**Opt-in gameplay dataset (scheduled 2026-12-13; R1 built, nothing collected from players yet).**
Scope, replay-first: at match end, a consenting player's replay (player names replaced by P1..P8,
plus the build stamp) is compressed and sent through a small relay to object storage, then archived
by the maintainer. Replays plus the deterministic simulation are the training data; the raw
per-frame performance stream is not uploaded. The same opt-in also sends a short snapshot when the
input watchdog fires (verdict, click-hop counters, focus and viewport), which is what this item
needs. Default off, a toggle in the About panel, a random session ID only, no IPs kept, and
`PRIVACY.md` changes in the same release that ships it. First step needs no players: headless
AI-vs-AI replays and a replay-to-state extractor. **R1 exists:** `-aivsai` skirmish generator,
`-statedump` full-information extractor, and the CI_HEAVY gate `web-runtime/dataset-r1-test.mjs`
(docs/DATASET.md); nothing leaves the machine. **R2-R4 exist:** consent toggle, anonymised replay
upload and snapshot API (`web/dataset.js`), and the relay (`relay/`), compiled into the site only
when the build sets `DATASET_RELAY_URL`; the public site does not set it yet, so nothing is
collected (docs/DATASET.md "Field collection"). **R7 exists (2026-12-13):** the click-consumer
counter this item needed. For every left press the engine logs who took it (`input.click`: GUI
window by decorated name, e.g. `QuitMenu.wnd:ButtonReturn`, with route captor/grab/hit/modal, or
shell / input disabled / view locked / world), and for a press that reached the world, which
message translator consumed it and how many commands it made (`input.click_world`). SDL3's mouse
ring now counts the presses it drops when full, and SDL's own button mask is a 1 Hz gauge
(`input.sdl_buttons`): SDL ignores a press while it thinks the button is still held, and that
press never reaches `input.sdl_left_down`. The page keeps the last 8 outcomes
(`window.gxInputWatch.clicks()`), the problem report lists them, and when the dead-input rule fires
(the toast's rule) the page builds one scrubbed snapshot (verdict, hop counters, click outcomes,
focus, viewport/DPR, gauges, build, browser, the ±5 s of input/GUI telemetry) and hands it to the
dataset's `snapshot()` hook. docs/TELEMETRY.md "Who consumed a left click"; gate
`web-runtime/click-consumer-test.mjs` (CI_HEAVY). The state records also grew (schema 2: orders,
production, upgrades, sciences, supply, fog of war; docs/DATASET.md).

**Two findings from building it (2026-12-13).** (1) The page watchdog never counted a hop: its
regexes live inside a template literal in `web/game-html.mjs` and had single backslashes, so the
served page matched `(d+)` instead of `(\d+)` (since 583beeb). Every "clicks reach the page but
not SDL" verdict before the fix compared page presses with zero, which explains the false alarms
in the soak runs better than the 1 Hz timing did; the soak test's own oracle read the console and
was not affected. Fixed in the same change. With the hops counted, the "GUI swallowed every click"
verdict could fire for the first time, and the soak showed it would have fired on every quit
confirmation (YES is a gadget inside a modal, and the modal is gone when the gauges are read).
That verdict now ignores gadget presses unless a mouse captor or grab took them. (2) In one of six runs of the new gate, on the Release
engine at 1280x800, the ESC menu opened and every later press -- RETURN TO GAME and the clicks after
it -- reached the page but never `input.sdl_left_down`, with the canvas focused, no pointer lock,
`gui.quit_menu_visible=1` and `logic.paused=1`. That is this item's symptom at the first hop, live.
It happened before the `input.sdl_buttons` / ring-full probes existed, so the cause (SDL's held-button
state or a full ring) is not known; the gate now prints both when it happens again.
Earlier sketch: The page already produces OTel-shaped telemetry (~120
records/s: frame spans, the click-hop counters, `gui.*` gauges) but keeps it in-tab
(`window.gxTelemetryBuffer`, console). Shipping a *summary* — watchdog verdicts, errors, gauges
every 10 s, session/build/browser attributes, never raw spans — through a small Vercel function
that holds the ingest token and rate-limits, to a free OTLP backend, would have caught this report
with its verdict. Needs: an anonymous session id only, no IPs kept, disclosed in the About panel
with an opt-out (EU visitors).

## 0o. Mouse stops having any effect while the game keeps running — root cause found, fixed 2026-09-03 ✅ (shipped in v0.1.0; one plain-play occurrence unexplained ⚠️)

Player repro (2026-09-03, live site): in a skirmish, ESC -> Options -> ESC; "the cursor still moved
but clicking didn't bring anything back". The page watchdog showed `hasFocus:false`, the canvas still
`document.activeElement`, and a 678x1067 viewport -- DevTools docked beside the game, i.e. a RESIZE
while the menus were open.

Reproduced headlessly by `web-runtime/esc-options-input-test.mjs` (scenario B, real GPU). With the ESC
menu and Options open, a browser resize runs the mid-match GUI rebuild (`W3DDisplay.cpp`,
`gx_rebuildHudForResolution`), which (1) dropped and REOPENED the Options popup, then (2) destroyed
the ESC menu (`destroyQuitMenu()`, which leaves the match paused) and asked `ToggleQuitMenu()` to
bring it back -- but ToggleQuitMenu's first branch is "an Options layout is up -> close it and
return", so the ESC menu never came back. End state: game paused, in-game input disabled
(`GameLogic::pauseGameInput`), no menu on screen -- every click dead, the hardware cursor still
moving. ToggleQuitMenu has a second early return, `canOpenQuitMenu()`, which needs
`TheGameEngine->isActive()`: FALSE whenever the SDL window has lost focus, which docking DevTools
does -- so ESC could not reopen the menu either. Two details that misled the earlier hunt: the
`logic.frame` gauge keeps advancing while the game is paused (the watchdog's "sim runs" said
nothing), and the Options popup is never modal in this build (`winSetModal` refuses it: the .wnd's
root is a backdrop and `OptionsMenuParent` is its child), so ESC is handled by the in-game hotkey
path (`CommandXlat` -> `ToggleQuitMenu`), not by the menu.

Fix (engine `wasm-build`): the rebuild reopens the ESC menu BEFORE putting Options back on top, and if
the menu still cannot come back it unpauses the match instead of leaving it frozen (a playable match
with no menu beats a dead one; ESC reopens it). Gate: `esc-options-input-test.mjs` in `ci.sh`'s heavy
path -- scenario A (the plain sequence) and B (the resize) both assert every click still reaches the
world and ESC still opens the menu afterwards. §0n2's static trace was right after all; it "did not
reproduce" then because that check only looked at whether Options stayed on screen.

Instrumentation kept for next time: counters `input.sdl_left_down` / `input.wm_left_down` /
`input.wm_left_down_used` (which hop dropped a click) and per-second gauges `gui.quit_menu_visible`,
`gui.options_open`, `gui.modal` (2 = an entry pointing at a destroyed window), `gui.captor`,
`gui.grab`, `gui.kbd_focus`, `gui.input_enabled`, `logic.paused`, `engine.active`; the page watchdog
prints them in its `[gxinput]` report as `engine: {...}`; `[gxwm]` / `[gxquit]` stderr traces mark
every modal-stack and ESC-menu transition.

Not proven: that the player's exact key order matched scenario B -- the plain ESC -> Options -> ESC
sequence passes on this machine. Everything in the capture is consistent with B. If it recurs after
the deploy, the watchdog report now settles it in one line.

---

## MP. Multiplayer trust model — identity is a certificate fingerprint now ✅, hand-typed keys are trust-on-first-use ⚠️ (2026-11-15)

**Fixed 2026-11-15:** each tab has one persistent WebRTC certificate and its fingerprint is the
player's identity; peers refuse an SDP presenting any other, which DTLS then enforces. Frames are bound
to their channel, a slot is reclaimed only by the certificate that held it (and replaced only once the
new channel opens), the invite link pins the host's certificate so a forged welcome cannot take a
joiner over, and introductions ride the verified host channel. Gate `web-runtime/mp-trust-test.mjs`.
**Added 2026-11-16:** a 10-character **host code** (`XXXXX-XXXXX`, from the fingerprint) and display
names. Join with the invite link, or the room key plus the host code, and the host is verified;
the MP bar takes any of these in one box and shows who you are connected to and how it was verified.
**Still open:** a room key typed *alone* has no host fingerprint, so that join trusts the first host
to answer (and says so, showing the code to compare). Details: [`SECURITY-MP.md`](SECURITY-MP.md). The original entry follows.


A 2026-08-29 review found the WebRTC transport trusts connected peers by message content: the packet
`srcIP` is spoofable (`netbridge.js`), any room-key holder can hijack any vip incl. the host's
(`lobby.js _onJoin` rejoin), and `welcome`/`meet` control messages are unauthenticated. Threat model
and the hardening sketch are in [`SECURITY-MP.md`](SECURITY-MP.md). **Accepted for now**: this is a
private-lobby-over-a-shared-key setup, there is no RCE exposure, and the engine's CRC/desync
detection ends a match a diverging peer would corrupt. Fix is deferred (not a one-liner: bind vip↔
connection, per-session rejoin token, pin the host id).

---

## LG. LLM-general control channel — review follow-ups ⚠️ (2026-09-23)

The pre-merge review of `llm-general-mcp` (`tools/mcp-general/`, `web-mp/control.js`,
`ControlBridge.cpp`) found ten issues. Five were fixed before the merge: the bridge is now opt-in
(`-control`, implied by `-bridge`) instead of ticking in every game, its player binding resets per
map load, an oversized request gets an error reply instead of vanishing, in-flight requests fail
at once when the tab disconnects, and unclaimed WebSocket upgrades are closed. A second review
of the result fixed nine more (a throwing op now gets a reply and no longer costs the frame, the
dev page loads `control.js` only under `-control`/`-bridge`, `[BRIDGE]` log forwarding matches the
literal tag, the standalone broker closes stray upgrades again). A third pass on 2026-09-24,
aimed at flag isolation, found the engine and page paths clean and fixed eight more on the Node
and tool side: the `/control` endpoint itself is now created only under the flags; the unit and
structure keyword tables cover China and GLA (a USA-only table had made every schema-valid
`set_team_priorities` call fail against the China bridge AI, unnoticed because the wire test passed
a raw template name); the bridge is inert in a LAN/Internet match; a `null` reply no longer crashes
the server; WebSocket frames are capped at 1 MiB in one shared framing module; tool arguments are
validated against their schemas; telemetry times are integers. Reference:
[`LLM-GENERAL.md`](LLM-GENERAL.md); the whole history, including the v2 merge of 2026-09-29, is
[`LLM-GENERAL-JOURNEY.md`](LLM-GENERAL-JOURNEY.md); the lessons are [`LESSONS-2026-09-29.md`](LESSONS-2026-09-29.md). Open:

- **`wait` at the default slow-motion speed is unexercised.** The prompt suggests waiting 10-20
  game seconds (20-30 after priority changes). At the default `-slowmofps 8`, 20 game seconds take
  about 75 wall seconds, above `waitWallCapMs` (50 s, `mcp-server.mjs`), so `wait` would return
  `completed:false`. All four recorded matches used `-slowmofps 30`. Either scale the cap by the
  slow-mo factor or test the pairing. (Found 2026-09-29 by reading the numbers; not run.)
- **One tab owns the channel.** `control-channel.mjs` keeps a single `socket`; a second tab (local
  LAN testing loads `control.js` in every tab) silently takes over, and closing it leaves the first
  tab unreachable until reload. Either pin to the first `-bridge` tab or route by a tab id.
- **No reconnect.** `control.js` opens `/control` once. Restarting the MCP server (which hosts
  `serve-game` in-process) strands the tab until a reload, which throws away the match.
- **No auth on `/control`.** No Origin check and no token. With `HOST=0.0.0.0` anything on the LAN
  — or a web page opening `ws://127.0.0.1:<port>/control` — can take the channel and forge replies.
  Check `Origin` against the served origin and require a per-launch token in the URL.
- **The per-match `match` span never ends**, so `SimpleSpanProcessor` never exports it: every
  `tool.call` span in `$OTEL_FILE` names a parent that is not in the file. End it on exit and call
  `provider.shutdown()`.
- ~~**`observe` before the bridge binds reads player 0** (the neutral player) and returns its cash,
  structures and fog as if they were the bridge player's. Reply `{"ready":false}` until
  `m_bridgePlayerIndex >= 0`; the wire tests that observe early will need to wait for the bind.~~
  **Closed 2026-09-25** (`2026-09-24-llm-general-v2` Task 3): `observe` now replies
  `{"ready":false,"reason":"...","frame":N,"match_id":M}` until bound, `{"ready":true,...}` after.
- **`-bridge` designates China for the whole session.** `m_wasmBridgeSide` is set by the `-file`
  bootstrap and never cleared, so after that match a menu-started game without a China AI never
  binds. Harmless while `-bridge` sessions are one match long; clear it when a match ends if not.
- **The bridge AI plays Easy against a Medium opponent** by default (`aiState` vs `oppState` in the
  `-file` bootstrap). Deliberate in the original commit (strategy comes from the LLM, not the AI
  level), but it is also the bridge player's economy: worth an explicit choice before measuring win
  rates.

**Live match 2026-09-24 confirmed the observe placeholders cost matches** (base dismantled while
`under_attack` said `false`; report in an earlier results log). The fix set —
real combat state, losses, threats, match result, production, semantic regions, `build_now` /
`train_now`, honest `effect` on every reply, game-time `wait`, `-slowmofps`, and the MCP server
exiting with its client (the orphan that held port 8100) — was implemented in
an earlier plan
and verified 2026-09-25 by the scripted E2E under both `-control` and `-bridge` plus the wire
suite (an earlier results log, "v2 verification"). Closed by that plan:

- ~~The MCP server never exits when its client disconnects, orphaning port 8100.~~ **Closed**:
  the server now exits on stdin close, `SIGTERM` or `SIGINT`.
- ~~`under_attack`, `threats_near_me`, `production` and `army.teams` are fixed placeholders.~~
  **Closed** for `under_attack`/`last_attacked_seconds_ago`/`attackers_this_match` (renamed from
  `attacked_by` and filtered to enemies only — the followup plan's Task 4), `threats_near_me`,
  `production`, `losses`/`losses_since_last_observe` and `match` (`ongoing`/`won`/`lost`, from
  `VictoryConditions`). `speed` remained a placeholder until `-slowmofps` (below).
- ~~**`army.teams`** remains a fixed placeholder (`[]`) in the snapshot.~~ **Closed**
  (`2026-09-26-llm-general-tool-results`): it was never a real per-team roster, so it was dropped
  from the snapshot entirely rather than backfilled; `active_teams` (from `set_team_priorities`)
  and `team_queue` (from `train_now`) are the real read-backs for army composition.
- ~~`set_build_priorities`/`set_team_priorities` only nudge; no "do this now" path.~~ **Closed**:
  `build_now`/`train_now` request one thing immediately; every write reply now carries an
  `effect` (`priority_changed`/`units_ordered`/`requested_now`) so the caller can tell a nudge
  from an immediate order.
- ~~`wait` sleeps wall time, not game time, and drops what happened meanwhile.~~ **Closed**:
  `wait` polls `observe` until the GAME clock advances, returns the final snapshot with
  `losses_since_last_observe` summed over the whole wait.
- ~~Regions are raw waypoint names only.~~ **Closed**: the engine's `map.regions` now leads with
  `my_base` and `enemy_start_1..N` once the command center is found; since
  `2026-09-26-llm-general-tool-results` the MCP snapshot carries only those aliases and the raw
  waypoint/trigger names come from the `list_regions` tool.
- `-slowmofps N` (`1..30`, `30` = real time) makes the slow-mo rate configurable, new this plan.

**Follow-up fix wave, verified 2026-09-25 (repo `e82c3cf`, engine `684a873a3`,
an earlier results log "v2 verification"). Closed:**

- ~~`wait` does not notice a match reset or a loss of readiness mid-wait.~~ **Closed**: `wait`
  detects a `match_id` change or the game no longer being ready and returns
  `{interrupted:true, reason:"match reset: match_id changed"|"game stopped being ready", ...}`
  instead of polling a dead or different match.
- ~~A cancelled `wait` silently drops the losses it had already accumulated.~~ **Closed**: `wait`
  honours client cancellation and puts back what it had taken or accumulated so a cancelled call
  never loses a delta; a failed `control.send` does the same.
- ~~Consumed-but-undelivered loss deltas had no reliable identity across observes.~~ **Closed**:
  carried deltas are now tagged with the engine's `match_id` (a counter bumped on every map load,
  seeded from `max(counter+1, wall-clock seconds)` so it keeps growing across a page reload):
  same id merges in any order, a higher id always wins over a lower one, and the carry survives
  error exits.
- ~~`train-now.wire`'s positive path could pass with no order at all (a hard AI finishing its own
  unit looked identical to a caused one).~~ **Closed**: the oracle is now causal and
  mutation-checked — the observe right after an accepted `train_now` must hold one more matching
  `team_queue` entry (new snapshot field, exposed via `Player::getAIPlayer()`) than the observe
  right before it.
- ~~`build_plan[].built` did not distinguish a GLA rebuild hole from "not built".~~ **Closed**: a
  rebuild hole now reports `built:true, under_construction:true`, matching `build_now`'s own
  precondition that the hole already counts as built.

Multi-agent / orchestrator is the plan after it, pending the one-army-vs-many-armies decision.
Still open from this feature (unchanged by this plan): single-tab channel with no reconnect/auth,
the `match` telemetry span never ending, `-bridge` designating China for the session, the
Easy-vs-Medium default, no in-browser chat UI, no human-playable bridge seat (a spectator overlay
is planned), `attack` committing every
idle team (its ignored `commit` argument was removed from the schema), and `scout` picking the
first mobile unit.
`under_attack`/`last_attacked_seconds_ago` use the player's last-attacked frame
(`ActiveBody.cpp:607`), which allied or self damage can also set, with no relationship filter —
unlike `attackers_this_match`, which is bridge-side filtered to enemies. Filtering the recency
fields the same way needs engine timestamps per attacker and is out of scope (followup plan
Task 4). ~~`enemy_start_N` aliases are not validated against an empty or allied start position~~
**Closed (2026-09-28, round B):** `enemy_start_N` is resolved per enemy player from its command
center and cached; other starts are `start_N`; `map.alias_owners` is the oracle
(`regions.wire.test.mjs`, `regions-4start.wire.test.mjs`). Also still open: `match` going
`won`/`lost` (rather than `ongoing`) is proven only by a live, played-to-completion match — no
automated test has observed either terminal state. **Update (2026-09-28, three headless
model-driven matches, an earlier results log "Model-driven matches, headless
(2026-09-28)"):** ~~`won`/`lost` proven live~~ **Closed** — run 2 proved `lost` makes the model
stop on its own; run 4 (repo `bd978b5`, engine `c859036d0`, `--disallowedTools Bash`, no Bash
calls, no reply timeouts) proved the same for `won`: `match` flipped to `won`, the model's own
`wait` report read `match won` with `Alerts: match_over`, and the model stopped by itself. Both
terminal states are now observed live. Run 4 also shows a win does not stop the bridge by itself —
the model's own decision to stop is what ended the session — which rules out "the win path itself
kills the control channel" as run 1's cause. **Run 1's mid-match stop** — every
`get_game_state`/`wait` came back `control channel: reply timeout` from ~9 wall-minutes in (12
timeouts in a row), consistently, with the tab still alive (no console error) — is **still open,
cause unknown**: the win path is now ruled out (run 4 kept answering past a win); the page's JS
heap was measured at ~2.1 GB at the time, which is the remaining suspect but unconfirmed — nothing
on record ties the stop to memory pressure, only that no other cause has been found. Evidence
(screenshots, numbers, the models' own summaries):
earlier run evidence. Also open from run 2, confirmed again by run
4's report: **an unexplained windfall/vanishing** of 24 `ChinaArtilleryCannon` with no order and
nothing in `changes` saying why, and **`attack`'s recall semantics** — whether `attack my_base`
redirects units still moving toward an earlier `attack` target. New from run 4's final summary,
open: `set_team_priorities`'s `active_teams` echoes dozens of unrelated internal skirmish-script
team names (Garrison P1-P8, Hard Base Expanders, wave-tank teams, etc.) alongside the requested
roles, making it hard to verify the requested composition actually took effect without cross-
checking `army.by_type`; army composition drifts from the roles requested via
`set_team_priorities`/`set_build_priorities` (e.g. asking for crusader_tank/tomahawk but getting
mostly ChinaTankBattleMaster/ChinaTankGattling/InfantryRedguard) — expected, since these are nudges
not commands, but worth documenting as a known gap; `under_attack` fires from a unit dying far from
the base (e.g. a scouting unit deep in enemy territory) with `threats_near_me` empty, conflating
"a unit died somewhere" with "the base is under threat" — needs a way to distinguish base threat
from a remote unit loss. Closed by the same day's fix commit (`f0e84d3`): ~~the tool report never
reached the model~~ (Claude Code 2.1.283 passed only `structuredContent` when present; results no
longer carry it, and a live check, run 3, showed the model receiving the report);
~~a reply timeout did not say whether the game was loading, over or stalled~~ (the error now
explains it); ~~no alert for a collapsed economy~~ (`economy_stalled`, `no_builders`);
~~kills were not in the report~~ ("destroyed: N units, M buildings").
- ~~`build_plan[].built` / `structures` count scaffolds.~~ **Closed** for `build_plan`:
  `build_plan[].under_construction` (from `OBJECT_STATUS_UNDER_CONSTRUCTION` on the entry's live
  object, or a GLA rebuild hole) tells a scaffold from a finished structure. `structures` still
  counts scaffolds.

New, from the follow-up fix wave (test-harness caveats, not product bugs):
- `regions.wire`'s first phase treats any refusal other than `"unknown region"` as proof that
  `my_base` resolved (e.g. `"no scoutable unit available"`); it does not independently confirm
  the alias bound to the right region, and it relies on the harness's own wait for the bridge
  bind rather than asserting that wait itself.
- `build-plan.wire`'s "exactly one entry flips" assertion can flake if a map script happens to
  flip a second entry of the same template in the same window as the requested `build_now`.
- `match_id` reload safety (`max(counter+1, wall-clock seconds)`) assumes the host's wall clock
  never steps backwards between a reload and the process that preceded it; an NTP step-back
  could in principle produce a stale-looking id.
- `ready.wire`'s `ready:false` `match_id` assertion only runs when the observe-before-bind call
  wins its race against the bridge bind; when the bind wins first (as it did in this run) the
  assertion is skipped and the test says so rather than failing.
- ✅ **`/control` accepted a WebSocket from any page** (found by an automated security review,
  fixed 2026-11-15). Browsers have no CORS for WebSockets, so while a bridge session ran, a page
  in another tab could connect to `ws://127.0.0.1:<port>/control`, replace the game tab as the
  connected socket, and feed the model a fake game or read its orders. `upgradeAllowed()` in
  `tools/mcp-general/control-channel.mjs` now refuses (403) an upgrade whose `Origin` host differs
  from `Host`, and any `Host` that is not loopback or an IP literal, which blocks DNS rebinding.
  An absent `Origin` (a non-browser local client) stays allowed. Gate:
  `tools/mcp-general/test/control-origin.test.mjs` (11 predicate cases plus the wire); with the
  check disabled it fails.

---

## EM. Emscripten upgrade: stay on 6.0.2; two prerequisites before any later version ⏸️ (2026-11-15)

Read the upstream changelog from 6.0.3 to 7.0.0 against this port. **Nothing in it improves what
we measure:** there is no `glMapBufferRange`/unsynchronized-mapping change, no `file_packager`
split-limit or double-copy change, nothing on `SAFE_HEAP`, OpenAL or the libc++
`__libcpp_atomic_monitor` mismatch (§4e), and the SDL3 port is 3.4.2 in both. The small wins
(6.0.4 musl `qsort` CVE fix; 6.0.3 `GROWABLE_ARRAYBUFFERS` default back to 0) are not worth a
toolchain change while §HEAP is open, because a new libc++ would confound that hunt.

Before moving to a later version:
- **6.0.13+ silently breaks save persistence.** "The undocumented `FS.filesystems` object was
  removed." `web/user-data.js` reaches IDBFS through `FS.filesystems.IDBFS`; on 6.0.13 it would
  log "IDBFS unavailable" and carry on, so saves, replays and options stop surviving a reload with
  no error. Export IDBFS from the engine link (`EXPORTED_RUNTIME_METHODS` in
  `engine/GeneralsX/cmake/emscripten.cmake`) and read that first; `user-data-test.mjs` is the gate.
- **7.0.0 moves to libc++ 23**, which drops many transitive includes. Expect missing-include build
  errors across the engine (stopgap `-D_LIBCPP_KEEP_TRANSITIVE_INCLUDES_LLVM23`), a rebuild of the
  from-source FFmpeg. (The `std::__libcpp_atomic_wait` stub this list used to name is gone: it only
  covered the §4e mismatch, fixed 2026-11-16.)

If a version bump is wanted for the CVE fix alone, 6.0.12 is the newest that avoids both.

---

## AUD. Every skirmish leaked ~40 MB of decoded audio — **FIXED 2026-12-15** ✅

The soak's "page JS heap grows ~55 MB/round" (seen since the v0.3.0 merge, written off as harness
overhead) was a real leak, and real players hit it: renderer memory grew every match until a reload.

**How it was found.** `performance.memory.usedJSHeapSize` counts external memory, not just JS
objects. After a forced GC (`HeapProfiler.collectGarbage` + `Runtime.getHeapUsage`) the page's JS
heap was ~5 MB and flat, so nothing in our JS leaked. A heap snapshot diff between rounds 1 and 5
(`HEAPSNAP=1` in the soak, `scripts/heapsnap-diff.mjs`) showed +864 `AudioBuffer`s holding +230 MB
of sample data, and `scripts/heapsnap-retainers.mjs` showed 1094 of 1103 retained by Emscripten's
OpenAL buffer table (`AL.buffers`).

**Cause (engine, `OpenALAudioCache.cpp`).** A finished sample drops its cache entry's `m_openCount` to
0 while the source that played it can still have the buffer attached. When the 14 MB cache later
evicts that entry, `releaseOpenAudioFile` skips `closeAnySamplesUsingFile` (open count 0) and calls
`alDeleteBuffers`, which OpenAL refuses with `AL_INVALID_OPERATION` while a source holds the buffer.
Nobody checked, the handle was forgotten, and when the source was deleted the buffer stayed for
ever. Upstream's desktop releases are not affected: they build with MiniAudio (`linux64-deploy`,
`macos-vulkan`; OpenAL is marked legacy/deprecated), which has no shared decoded-buffer cache. Only
the opt-in `linux64-openal`/`macos-openal` presets use this code (read from the code, not measured).

**Fix.** Refused deletes are kept and retried before the cache opens a new file and at teardown
(GeneralsX `c6c8d2faf`). Measured with the soak's new OpenAL census, 3 × 60 s skirmishes:

| | after round 1 | round 2 | round 3 |
|---|---|---|---|
| before: AL buffers / decoded audio | 368 / 62 MB | 538 / 108 MB | 704 / 150 MB |
| after | 281 / 38 MB | 280 / 38 MB | 285 / 38 MB |

`performance.memory` stayed at ~2007 MB instead of climbing ~45 MB per round. The soak now fails
if decoded OpenAL audio grows by more than `AL_STEP_MB` (10) per round.

Not explained by this: renderer RSS still moved +11 and +65 MB in the two rounds after the fix.
A 15-round soak on the released v0.3.7 build (2026-12-16) shows it levels off: renderer RSS
3016 -> 3136 MB by round 6, then within 4 MB through round 15 (steps 16, 67, -1, 4, 33, then
|step| <= 4). GPU RSS stepped 389 -> 529 MB by round 4 and 555 -> 566 MB in rounds 11-15; heap
high-water jumped once (+260 MB, round 8) and stayed flat. OpenAL audio 38-42 MB, JS after GC
~5 MB, every round. **Explained 2026-12-16** (`MEMDUMP=1` in the soak: Chrome memory-infra dumps plus the renderer's
`/proc/<pid>/smaps` per round): the rise is the game's own wasm heap reaching a new peak. The
3.5 GB wasm Memory is one mapping; its resident part went 570 MB (menu) -> 699 (round 1) -> 699
-> 747 (round 3) -> 747 -> 747. A wasm heap cannot return pages to the OS, so resident = the
highest working set so far: the first skirmish touches ~130 MB of heap the menu never used, a
later one with a slightly bigger peak ~50 MB more, and after that freed blocks are reused and
nothing new is touched. The rest of the renderer rose ~45 MB once in round 1 (Chrome's
partition_alloc caches, per memory-infra) and then stayed flat. A fixed 1962 MB mapping is the
dev server's preloaded `assets.data` (game data held in RAM by the test setup only; the live
site reads game data from OPFS, so players do not carry it). Not a leak; nothing to fix.

## SAN. Sanitizer pass, 2026-12-14 — all findings fixed ✅ (anonymiser fuzz follow-up done 2026-12-16)

How to build and run each check: [SANITIZERS.md](SANITIZERS.md).

**Fixed: the engine thread had a 64 KB stack.** Emscripten's default `STACK_SIZE` is 64 KB and
every pthread inherits it, including the PROXY_TO_PTHREAD thread the whole engine runs on.
`PathfindZoneManager::calculateZones` alone takes a 144 KB frame (`zoneEquivalency[24000]` and
more) and runs on every map load and zone rebuild. wasm has no guard page and the Release build no
stack check, so every shipped version up to v0.3.5 silently wrote ~80 KB past the end of that stack
into the memory below it. Evidence: the Release objects relinked with `-sSTACK_OVERFLOW_CHECK=2`
abort at map load of an `-aivsai` match; with `-sSTACK_SIZE=1048576` the same check passes a full
9000-frame match. Other large frames (from `wasm-dis`): `GameTextManager::parseCSF` 41 KB,
`RTS3DScene::Flush` 33 KB, `W3DShadowManager::addShadow` 32 KB, all now well inside 1 MB. Fix:
GeneralsX `43fa6d3ac` (1 MB, same as Windows and upstream's own wasm build). What the overflow
corrupted in the field was not measured.

**Fixed: critical sections leaked lock levels.** The `CRITICAL_SECTION` shim in
`threads_compat.h` (both the `Generals/` and `GeneralsMD/` copies, both on the Zero Hour include
path, wasm included) locked a recursive mutex on every enter but unlocked it only on the outermost
leave, so every nested enter leaked a level. The first thread to nest held the lock for good; any
other thread taking it would block forever. Found when TSan stopped itself: `TheAsciiStringCriticalSection`
was 16305 levels deep. Fix: GeneralsX `303d440d6`. Upstream has the same code.

**TSan (native Linux, gcc 13, `-DRTS_BUILD_OPTION_TSAN=ON`):** headless replays (the CI replay plus
three long dataset replays, ~58 game minutes) and two offscreen windowed replays to the score screen
(lavapipe Vulkan, DXVK and miniaudio threads live): **0 races in engine code.** 18 distinct reports,
all third party: 17 in Mesa lavapipe/LLVM (uninstrumented futex locks, likely false positives), 1 in
SDL3's signal flag (`SDL_quit.c`, only because the run was stopped with SIGINT). Limits: native
Linux has little engine-owned threading (the texture-loader thread is a no-op on Unix, GameSpy not
exercised), and TSan cannot see the browser-main-thread vs engine-worker split behind §0p. Recipe
and caveats (gcc not clang, `setarch -R`, NVIDIA driver crashes TSan) in SANITIZERS.md. Also seen:
the windowed runs crash at exit after SIGINT (call into an unmapped address); not investigated.

**ASan:** a full 9000-frame AI-vs-AI match (China vs GLA, Alpine Assault, both AIs hard): 0 reports.

**UBSan, same match: 66 distinct sites, all fixed (GeneralsX `91a84fa1b`).** After the fix the
same match reports only fdlibm's `e_sqrt.c`/`e_sqrtf.c` bit tricks (Emscripten's libc, not ours).
- Negative float to `unsigned char` (`REAL_TO_UNSIGNEDBYTE`: radar flicker, `W3DParticleSys.cpp:367`
  particle angle): now converted via `Int`, so it wraps as on Windows/x86 (-6 -> 250). The wasm build
  used to saturate to 0, so this is a small visible change in rendering only; logic and replays
  are unaffected.
- `Dict` pairs were misaligned by 6 bytes: `DictPairData` padded to 8, key enum given a fixed type.
- `SDL3Mouse.cpp` RIFF/ANI headers packed to 1 and each chunk bounds-checked before reading.
- `WWMath::Float_To_Int*` shift counts masked; `setVeterancyLevelFlag` shift by -1 spelled `& 31`;
  `WorldHeightMap::ParseObjectData` made static (was called through a null `this`).

**Emscripten bug:** `-sASSERTIONS=2` falsely aborts on 64-bit GL query results above 2^32
(`writeI53ToI64` range-checks its deliberately truncating low-word store); dx8wasm's GPU frame timer
hits it when one frame spans a slow load. Sanitizer builds use `ASSERTIONS=1`. Already reported
upstream: emscripten-core/emscripten PR #26410 (same fix, open since 2026-03, waiting for a test).

**Static analysis and fuzzing** (cppcheck + clang-tidy over dx8wasm and our engine changes; ~470k
mutated + 240k generated replays through the anonymiser; ~460k requests through the relay): no
exploitable defect. Fixed:
- Relay (`relay/src/worker.mjs` `handleReplay`): the `.rep.gz` and its `.json` are two write-once
  puts; if the second failed, the retry got 409 and the sidecar was never written. Now a 409 retry
  writes the missing sidecar and returns 201.
- Anonymiser (`web/dataset-replay.js`): slot trailing fields, AI slot fields and the header's
  name/version/build strings are now validated (ints / `[TF]{2}` / printable ASCII) and fail closed.
- `OpfsFile::read`/`seek`: 64-bit offset math (GeneralsX `91a84fa1b`).

Follow-up done 2026-12-16: the command stream, the option values and the end of the file are now
fuzzed too (`web-runtime/dataset-fuzz-test.mjs`, seeded, in `scripts/ci.sh`). It found that every
option except the slot list went through verbatim and unchecked: a map from the player's own map
folder carried the folder name the player chose, and the engine's fallback for an unknown map
directory is the absolute path. Now the options must be exactly the engine's keys in its order,
each value of its type; `userdata/maps/<name>` becomes `userdata/maps/custom`; any other map
path but `maps/<name>` and `save` is refused. The relay checks the same rule independently
(`optionsAllowed` in `relay/src/replay-header.mjs`); the fuzz also caught the two disagreeing on
length (the anonymiser passed a 130-character map name the relay refused), now both capped. Run:
8 seeds x 60k per family, ~2.9M inputs: 0 crashes, 0 leaks, anonymiser and relay agree. The 15
real engine replays on disk are all accepted; dataset-e2e still plays the stored replay back with
0 CRC mismatches. Sabotage check: a copy of the anonymiser without text blanking, without the
option check, or without the map rename each fails the fuzz.

**Automated 2026-12-16** (docs/SANITIZERS.md "What runs where"): both fuzz tests on every PR and
weekly with fresh seeds, gitleaks on every PR, and `CI_SAN=1` runs ASan/UBSan and the Release stack
check in the heavy path. First runs found, in the relay (both fixed, each proven by removing the fix):
- the sidecar's `map` was never compared with the replay's, so a modified client could store a
  custom map's folder name there while the replay said `custom`; now it must equal the header's;
- `browser.family` accepted any letters, so a name fitted; now only the 9 values the page sends.
Then fixed 2026-12-18 (integrity, not privacy): nothing verified the sidecar's `replaySha256`. Now
the relay refuses a pair whose size or SHA-256 doesn't match the replay sent, the relay fuzz checks
it on every stored pair, and the archive pull lists mismatches in the manifest's `replay_integrity`.
Relay fuzz: 4 seeds, 240k requests, no 500s. Sanitizer
gate on the current engine: 0 reports (ASan match and Release stack-check match, 9000 frames each).
gitleaks over the full history: 3 hits in this repo, all RFC 6455's sample WebSocket key in tests
(allowlisted); 0 in dx8wasm; 14 in the engine, all upstream code (constant names, the DirectX SDK
header), none secrets.

**BYO import hardening (same day):** every file is SHA-256 hashed while copied, read back and
hashed again; the hash goes in the manifest and "Check game data" compares it. A missing required
archive blocks the import (named in the folder step), non-English installs get a clear message,
free space is checked first, `.gxpkg` headers are validated before any write, and a tab close
mid-copy asks first. Tests: `web-runtime/byo-ingest-test.mjs` (hardening checks).

## HEAP. `-file … -stress` aborted at logic frame ~315: heap address zero overwritten — **FIXED 2026-11-15** ✅

Found 2026-09-23: a 180 s headless soak (`MAP='Maps\Alpine Assault.map' EXTRA=-stress`, Debug, real GPU)
aborted with `The application has corrupted its heap memory area (address zero)!` around logic frame 300.

**Root cause, named by SAFE_HEAP:** `W3DModelDraw::handleWeaponFireFX` on the first shot of the battle.
The recoil list `m_weaponRecoilInfoVec[wslot]` is sized when a model state is set; if that happened
before the state's barrel info was validated (it is built during a logic update), the list was still
empty, and `m_weaponRecoilInfoVec[wslot][barrel].m_state = …` wrote through the empty vector's null
data pointer. The barrel bound check also let `index == size()` through. Upstream fixed both on
2026-11-03 (fbraz3/GeneralsX `da42afe47`, #394); cherry-picked into `wasm-build` (GeneralsX PR #2).

Evidence, same 480 s `-stress` soak: SAFE_HEAP build 0 faults to frame 2100, plain Debug 0 faults to
frame 5300; before, the abort at frame 300 every run.

**SAFE_HEAP recipe** (relinks the Debug tree, no recompile; restore with an empty value):
`emcmake cmake -S engine/GeneralsX -B build/wasm-engine -DCMAKE_EXE_LINKER_FLAGS="-sSAFE_HEAP=2 -g2 -Wl,--strip-debug"`
then `cmake --build build/wasm-engine --target z_generals`. `=2` skips alignment checks (wasm allows
unaligned access; `=1` stops at a harmless unaligned read during boot). `-g2 -Wl,--strip-debug` is
required: with DWARF present, emsdk 6.0.2's `wasm-opt --safe-heap` aborts on an assertion in
`wasm-debug.cpp`; names are kept, so stacks still read as C++ functions. Capture with
`web-runtime/_capcrash.mjs`, but note it truncates console lines to 300 chars, which cuts stacks.

## UP. Engine merged with upstream (fbraz3/GeneralsX main, 711 commits) — **DONE 2026-11-16** ✅

**Second merge, 2026-12-12 (128 commits, to `7de069bf8`):** 18 files / 25 hunks conflicted. Upstream
`main` now ships its own browser port (WebGPU renderer, MiniAudio, its own main loop) whose hooks
were guarded by `__EMSCRIPTEN__` alone; they are restricted to `SAGE_USE_WEBGPU` so they stay out of
this build (they would have replaced `wasm_engine_frame` and failed to link). Also needed: ICU from
Emscripten's port (upstream's `utf8.cpp` requires it), `GetWebLanVirtualIP` defined from the gxNet
mesh, FreeType linked through the port flags rather than a CMake target, and the injected GeneralsX
main-menu button moved with the `-skirmishonly` compaction. Kept ours over upstream's web choices:
window sizing in `W3DDisplay`, a visible Exit button, animated cursors, the solo CRC cadence.
Not audited: the base-game (`Generals/`) code, which the web build does not compile.

Merged on engine branch `merge/upstream-2026-11`: 20 files / 32 hunks conflicted, each resolved keeping
upstream's change and our `__EMSCRIPTEN__` behaviour (the merge commit lists them). What the merge
then needed, each found by building or by the smoke and GPU gates rather than by reading:
- **NGMP (GeneralsOnline) is off on the web**: it needs libcurl and native sockets. Its headers are
  included by always-built online menus, so they compile without curl, and `NGMP_Disabled.cpp`
  supplies loud-aborting link stubs for the unreachable online menus.
- **GameMath's FP-exception flags** are defined as 0 on Emscripten (wasm has none; only raised/tested).
- **glibc's `__forced_unwind` catch** is desktop-Linux only.
- **Archive precedence**: upstream folded `StdBIGFileSystem` into `BIGFileSystem`; our ZH-over-base
  two-pass load is ported as a web-only early pass (the ZH shell map and logo render).
- **dx8wasm ABI bug exposed**: upstream's new post-processing is the first caller of
  `CreatePixelShader`, which trapped ("function signature mismatch") because dx8wasm declared the
  pixel-shader trio in the wrong vtable order. Fixed in dx8wasm (`scripts/abi-order.mjs` gate).
  Post-processing now declines when its copy shader could not be created instead of drawing black.
  On WebGL2 every post-process shader fails to create (`hr=0x8876086c`, seen in Chrome and Firefox),
  so the GeneralsX Options post-processing toggles (bloom, FXAA, tone map) do nothing on the web.
  Cosmetic; porting them means dx8wasm pixel-shader support beyond D3D8 1.x.
- **Intro refactor (#2267) and `-file`**: the Intro read its flags before `-file` turned the movies
  off (stuck forever behind the never-ending web logo movie); it now reads them when it advances.
  A `-file` launch must not show the shell when the intro ends, and must clear `m_breakTheMovie`
  that `MainMenu` normally clears — otherwise the match runs behind a black screen.
- **lifecycle-test** starves at 100x now: the cheaper merged frame no longer dropped below 75% at 50x.
- **replay-determinism-test failed 1 run in 3** (2026-11-16) on its "near-uniform canvas" check, with
  a good replay. The recording is ~4,325 logic frames and playback reaches 4,250-4,330 frames in the
  same 150 s window, so a run that boots a little faster plays to the end and is sampled on the dark
  post-game screen (stddev 4.84). The canvas is now sampled every 10 s through playback and the
  busiest frame is kept (the question is "was anything drawn", so max is the right reduction); 8
  back-to-back runs: every CRC check passed in every run that reached it.

- **The engine's minimum resolution** is the original 800x600 again (`DEFAULT_DISPLAY_WIDTH/HEIGHT`;
  the fork had 1024x768). `resize-resolution-test` reads it from `GameDefines.h` now.

Main menu at boot ✅ (2026-11-16): after the merge the menu stayed hidden until the first pointer
movement of more than 20 px or a key. That is the original game's first-run path in `MainMenuInit`
(`FirstTimeRunningTheGame`: fade the shell map in, wait for input); before the merge an incidental
second `MainMenuInit` took the other branch and showed it at frame 1. On the web, `MainMenuUpdate` now
plays the same reveal itself once the fade-in finishes (at most ~3 s), so the menu is up at boot
with no input; native builds are unchanged. The `revealMenu` movement in `resize-resolution-test`
is now harmless redundancy. Found on the way: upstream's `generalsx.big` (GeneralsX's own UI,
including the GENERALSX main-menu button and its options screen) was built but never shipped to the
browser. It is now embedded at `/generalsx.big` and mounted in a third, last pass so it overrides
the base and ZH archives as on desktop.

Still worth knowing: upstream removed the `references/fbraz3-dxvk` submodule, which the bring-up
`m2_interop` proof defaulted to.

## CMP. Upstream's browser port: how the two differ ⚠️ (branch compared 2026-09-24; upstream `main` and play.generalsx.org checked 2026-12-13)

Upstream fbraz3/GeneralsX now carries its own browser port. On 2026-09-24 it was a prototype branch,
`feat/wasm-browser-prototype`, profiled read-only from the branch with no checkout. As of
2026-12-13 upstream's README describes the browser build as live at https://play.generalsx.org/
(WebAssembly and WebGPU, single-player, your own game data, "multiplayer is currently desktop-only").
The table below was written from the 2026-09-24 branch profile plus that README; I have not
re-profiled upstream `main` since, so treat the right-hand column as a dated snapshot, not as current
fact. Corrections are welcome.

**Design overlap.** Both keep `dx8wrapper.cpp` and swap in a static `Direct3DCreate8`, leave lockstep
alone, target Zero Hour with SDL3, and use bring-your-own retail data held in OPFS.

**Differences (snapshot, dated above).**

| Area | This project | Upstream's browser port |
|---|---|---|
| Renderer | WebGL2, through the dx8wasm Direct3D 8 translation layer (own repo, pixel smokes) | WebGPU (README, 2026-12-13); on the 2026-09-24 branch the renderer was an external dependency pinned at one commit |
| Multiplayer | WebRTC DataChannels in the browser, 2 to 4 players asserted headless; public MQTT signaling brokers and a shared public TURN relay by default | README (2026-12-13): desktop-only multiplayer. On the 2026-09-24 branch: WebRTC DataChannels over a Cloudflare Worker and Durable Objects signaling service, TURN behind room-scoped tokens |
| Threads | `PROXY_TO_PTHREAD`; the page stays live during loads | Single-threaded on the 2026-09-24 branch |
| Game data import | 8-step import wizard with repair; archives read on demand from OPFS (default) | Operator-run manifest script on the 2026-09-24 branch; README: your own data files |
| Asset integrity | Byte-size comparison (`web/byo-manifest.js`) | SHA-256 per file on the 2026-09-24 branch |
| Room compatibility | Not checked: a stale tab can join and desync | Rooms carried `{engine, protocol, determinism}` bound to the build hash on the 2026-09-24 branch |
| Game surface | Skirmish, campaign, save/load, replays, settings persistence, 147 maps, skirmish-only variant, touch controls, LLM General | Skirmish and LAN on the 2026-09-24 branch; single-player per the README |
| Audio | OpenAL + FFmpeg (music, SFX, voices) | MiniAudio on the 2026-09-24 branch |
| Build shape | Integration repo around an engine submodule | CMake preset and workflows inside GeneralsX (2026-09-24 branch) |
| Verification | Headless in-match lockstep checks and real-GPU capture gates, see `HARNESS-TRAPS.md` | Not assessed beyond the 2026-09-24 branch docs |

**Candidates for this project** (ordered by value; none needs upstream's code):
1. **Asset integrity.** SHA-256 per file, incremental and resumable, atomic promotion. Ours compares
   byte sizes only (`web/byo-manifest.js` says so itself). The weakest part of our import flow.
2. **Compatibility gating.** Rooms carry `{engine, protocol, determinism}` bound to the hash of the
   exact JS and wasm, and mismatched clients are refused before a slot.
3. **Signaling and TURN we own.** Own the relay first, then TURN. Our defaults are free public
   services (see `docs/MULTIPLAYER.md`, `docs/SECURITY-MP.md`).
4. **Deterministic-math build check** (`SAGE_USE_DETERMINISTIC_MATH=ON`, `-ffp-contract=off`). Our
   wasm build turns determinism off (M3.2). Only matters if browser-to-native play becomes a goal.
5. **Native-to-browser interop** through an optional libdatachannel backend.
6. **Upstreamable shape.** Now that upstream ships its own browser build, how our fixes flow back is
   a positioning question rather than a technical one.

**Pick-up:** items 1-3 above as separate tasks, built in our stack. Re-check against upstream `main`
before starting, since this snapshot is dated.

---

## 1. Untested — real code exists, never confirmed in a live tab ⚠️

These are indistinguishable from "missing" until a human checks. Headless capture cannot verify
audio out or sit through movies. It *can* now activate SDL menu buttons —
`web-runtime/options-roundtrip-test.mjs` drives Main Menu -> Options -> toggle -> Back entirely
via CDP-synthesized clicks (see `docs/INPUT-WALL-wasm.md` and the "Test harnesses" table below) —
so that is no longer a structural limit on what can be checked headlessly, only on which screens
have been wired up yet.

| Item | Where | How to verify | Risk |
|---|---|---|---|
| ⏸️ **Bink/FFmpeg cinematics** | `FFmpegVideoPlayer.cpp` (real); decode+render **verified headless** via `web-runtime/video-test.mjs` | Confirm in a live tab (headless already passed) | Parked — **user: "videos not important for now"** |
| ✅ **Options menu** | engine shell menus; `Options.ini` persists via `/gxuser` | `web-runtime/options-lod-test.mjs` (persistence), `web-runtime/options-roundtrip-test.mjs` (the menu click path itself, end to end) | Resolved — persistence verified; found and fixed the Detail=High blanking bug; the click path is now driven, not just seeded |
| ✅ **Campaign / single-player missions** | `-campaign` flag; USA01 verified end-to-end | see the note below | Resolved — was a doubled map path, not campaign |
| ✅ **Save / load UI** | storage fixed (`/gxuser` IDBFS, flush on save); the **UI** is now driven end to end in a real match by `web-runtime/save-load-test.mjs` | `MAP='Maps\Alpine Assault.map' GX_BUILD_DIR=build/shrunk-audio-only PORT=8195 node scripts/serve-game.mjs` then `CAPGPU=1 node web-runtime/save-load-test.mjs http://127.0.0.1:8195/ 480000` | Resolved (task D1) — save half asserted by a real `.sav` appearing (~1.34 MB, 5 consecutive runs); load half by **two** oracles: `Save/<map>.map` appearing *and* the `logic.frame` gauge stepping backwards (522 → 287) then resuming near the saved frame (~321), which the engine field added since now makes provable. Still does **not** diff the restored **world** (unit positions, resources) — no engine signal exposes that; `SESSION-RECORD-2026-08.md` §2 |
| ✅ **Replay menu UI** | **driven end to end 2026-08-08** — `web-runtime/replay-menu-test.mjs`, gated in `CI_HEAVY` after the determinism gate (reuses its fingerprint-checked replay cache) | `CAPGPU=1 node web-runtime/replay-menu-test.mjs` — oracle `replay.crc_compared` 0-before/`>0`-after the LOAD REPLAY click; playback visually confirmed ("Press F to toggle Fast Forward") | Resolved — the spec's oracle and both corrections held; a third correction found by the first run (the §3 table omits the top-level flyout step, `SESSION-RECORD-2026-08.md` §4) |

### Campaign: ✅ works (task #27)

Campaign used to be unreachable for testing — it lives behind shell menu buttons, and
synthetic clicks register hover without activating SDL buttons. The `-campaign` flag starts a
mission directly:

```bash
MAP='maps\USA01.map' EXTRA='-campaign' PORT=8144 node scripts/serve-game.mjs
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8144/ /tmp/campaign.png 160000
```

**USA01 runs correctly**: 1036 objects, 9 players, camera on the armour column, populated
radar, full HUD, `$11800`.

**It was never a campaign bug.** The first attempt showed a black world with a working HUD and
a running clock. A probe gave `objects=0`, camera at the map-origin default, and
`map="maps\USA01\USA01\USA01.map" exists=0` — a **doubled path**.
`ConvertShortMapPathToLongMapPath` expands the short form `<dir>\<Name>.map` into the on-disk
`<dir>\<Name>\<Name>.map`, but did it unconditionally, so an already-long path got the
convention applied twice. `DEBUG_CRASH` compiles out of a release build, so there was no error
— just a black screen that looked exactly like a rendering or camera fault.

Two lessons worth keeping:
- The **differential test** is what cracked it: loading the same map through the *plain
  skirmish* path failed identically, which ruled out the campaign branch in one capture.
- A silent black screen with a live HUD and advancing clock now means **"the map did not
  load"**, and the engine says so (`[MAP] no objects in the world`). The expansion is also
  idempotent now, so both path forms work.

---

## 1b. Lifecycle: backgrounding a tab

- ✅ **WebGL context loss is now detected** (`platform::present()` via `cmake/dx8.cmake`'s
  generated seam). Mobile browsers revoke the context routinely once a tab has been
  backgrounded; every GL call afterwards is a silent no-op, so the game kept running and
  "rendering" into nothing — a black canvas with no diagnostic, almost certainly the old
  *render-loop-dies-on-background* report. It cannot be recovered transparently (that means
  re-uploading every texture, buffer and shader, and there is no device-reset path), so the
  page now explains it and offers a reload. `web-runtime/glloss-test.mjs`.
- 🔧 **No sim/render pause while hidden — the clamp is now PROVEN, the premise was about the wrong
  rAF, and the hidden-tab half is not testable headlessly** (`web-runtime/lifecycle-test.mjs`,
  2026-08-05). What this entry used to say: rAF stops when the tab hides, so the loop halts on its
  own and the accumulator clamps, therefore an explicit pause is unnecessary. Measured:
  - ✅ **The clamp holds.** Starving the loop for 15 s (CDP CPU throttle 50×) dropped it from 30.3
    to 8.3 logic frames/s; on recovery it advanced **104 frames in 4 s** where normal progress is
    ~121 and a full payback of the starved wall time would be ~576. Lost time is dropped, not
    replayed — no catch-up burst, as `canUpdateRegularGameLogic` intends.
  - ⚠️ **The premise names the wrong rAF.** While the sim ran at ~30 logic frames/s, the **page's**
    `requestAnimationFrame` was called **0 times/s** — the loop is not driven from the page at all.
    Under `PROXY_TO_PTHREAD` it runs on a worker, and Chrome *does* expose `requestAnimationFrame`
    in `DedicatedWorkerGlobalScope`, so Emscripten uses the real rAF there. Whether a hidden tab
    also stops its **workers'** rAF is the load-bearing question and it stays open.
  - ⚠️ **A hidden tab cannot be reproduced headlessly** — see the trap below. Belongs to
    [`MANUAL-TESTS.md`](MANUAL-TESTS.md) T4, along with the live-multiplayer interaction (lockstep
    peers keep sending while you are hidden, and if workers keep animating the hidden peer becomes
    the bottleneck rather than cleanly stalling).

  ⚠️ **Trap for the next harness: headless Chrome will not hide a tab.** `bringToFront()` on a
  second page leaves the first at `visibilityState: 'visible'` with rAF firing ~60/s, and
  `Page.setWebLifecycleState {state:'frozen'}` returns OK while changing nothing (121 rAF callbacks
  in the 2 s after "freezing"). Withholding the *page's* rAF does nothing either, for the reason
  above — and the first draft of `lifecycle-test.mjs` did exactly that and **passed** a
  no-catch-up-burst assertion measured across a stall that never happened. Starve the loop where it
  actually runs.
- ✅ **`emscripten_proxy_async failed` did not reproduce under focus churn** (2026-08-05). 40 rapid
  cycles of `blur`/`visibilitychange`/`focus` plus synthetic `pointerdown`/`pointerup` on the canvas
  — the events that get proxied to the engine pthread, and what `touch-controls.js` produces —
  yielded **0 aborts and 0 page errors**, with the simulation still advancing afterwards
  (frame 356 → 476). Consistent with the original "test-rig pressure" reading. Note the limit: this
  is **one** engine instance, and the incident happened with several 3.5 GB instances at once, so
  the multi-instance case is untouched by this result.

---

## 1c. Mobile viability: **the heap was never the blocker** — corrected 2026-08-04 ⚠️

This section used to say the wasm heap must exceed the asset bundle, so no phone could ever start
the game. **That was wrong**, and it parked mobile behind an imaginary wall for weeks. What is
below replaces it.

**The heap does not hold the assets.** `file_packager` calls `FS_createDataFile(..., canOwn=true)`,
and MEMFS then does `node.contents = buffer.subarray(start, end)` — it stores a **reference** into
the ArrayBuffer the fetch produced. That buffer is in the **JS heap, not wasm memory**, and the
read-only `.big` archives are never written to, so they are never copied in.

**Measured 2026-08-04** against the real 1295.64 MiB packed bundle (`build/shrunk-audio-only`),
Release engine, real GPU, Alpine Assault skirmish:

| `GX_HEAP_MB` | heap vs bundle | result |
|---|---|---|
| 1024 | 0.79× | full 60 FPS match, sim frame **8822**, 0 aborts |
| 512 | 0.40× | full 60 FPS match, sim frame **8788**, 0 aborts |
| 256 | **0.20×** | full 60 FPS match, sim frame **8780**, 0 aborts |

All three render terrain, HUD, radar, command bar and units — screenshots at `/tmp/heap{1024,512,256}.png`.
A heap **one fifth** the size of the bundle runs the game, which settles it: `GX_HEAP_MB` buys
nothing for asset delivery, and lowering it is not what unblocks mobile.

Reproduce (a heap change is **link-only**, ~15 s — not a rebuild):
```bash
cmake -S engine/GeneralsX -B build/wasm-engine-release -DGX_HEAP_MB=256
cmake --build build/wasm-engine-release --target z_generals
mkdir -p build/heap-test/GeneralsMD && cd build/heap-test/GeneralsMD
ln -f ../../shrunk-audio-only/GeneralsMD/{assets.data,assets.js,cursors.data,cursors.js} .
cp ../../wasm-engine-release/GeneralsMD/GeneralsXZH.{js,wasm} .
# then: MAP='Maps\Alpine Assault.map' GX_BUILD_DIR=build/heap-test PORT=8198 node scripts/serve-game.mjs
#       CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8198/ /tmp/heap256.png 300000
# RESTORE THE TREE AFTERWARDS: -DGX_HEAP_MB=3584, rebuild, and re-link the bundle (below).
```

⚠️ **Two limits on the numbers above, stated rather than buried.** Each run is one map, one human
player, ~8800 frames (~5 min) — a 4-player battle with heavy unit and particle counts will want
more heap than a quiet skirmish, so 256 MiB is "enough for this scenario", **not** a proven floor
for all play. And this is desktop Chrome: it shows the heap requirement is decoupled from the
bundle, **not** that a phone will grant what remains.

### The real memory cost, and where mobile is actually blocked

The bundle still occupies RAM — just not wasm RAM:

- **~1× for the whole session** (1.27 GiB), because MEMFS holds references into that buffer.
- **~2× transiently during download** — **FIXED 2026-08-05.** `fetchRemotePackage()` pushed every
  streamed chunk into a `chunks[]` array, then allocated a **second** full-size `Uint8Array` and
  copied them into it, with both live during the copy. `web/game-html.mjs` now streams the bundle
  itself into one buffer preallocated from `Content-Length` and hands it over via
  `Module.getPreloadedPackage`, which makes `file_packager` skip its own fetch. Measured peak Pss
  over the whole Chrome tree, throttled to 60 MB/s: **3.10 GiB → 1.66 GiB.** Page-side only, no
  engine or CMake involvement. Tools: `scripts/mem-peak.mjs`, `scripts/memtest-bundle.html`.

⚠️ **Do not benchmark this over localhost.** Unthrottled, the two paths measure the same (2.83 vs
2.78 GiB) and the fix looks worthless. Localhost delivers faster than the JS reader drains, so
Chrome buffers ~1.25 GiB in the network service — a transient the same size as the copy being
removed, overlapping it. A run that keeps **nothing at all** still peaks at 1.57 GiB, which is how
we caught it; `cache: 'no-store'` changes nothing, so it is backpressure, not the HTTP cache. The
throttled column is the one that describes a phone. Full numbers in
[`ASSET-SIZE.md`](ASSET-SIZE.md#why-this-still-matters-mobile).

After that, the remaining question is whether a phone will hold ~1.3 GiB of asset buffer plus a
small heap. If not, the levers are the ones that were always real: a **smaller archive subset** for
a mobile bundle, or **on-demand reads** so the bundle is never fully resident.

### The framing that makes this obvious: we replaced the disk with RAM

Zero Hour's retail minimum was **128 MB of RAM**, while shipping **3.28 GB** of `.big` archives —
a 25:1 storage-to-memory ratio, because the archives stayed *on the disk* and the engine read from
them on demand. **The engine still works exactly that way.** `ArchiveFile`/`FileSystem` read
per-file, and the measurement above is the proof: the working set fits in **under 256 MiB**, the
same order as 2003 hardware managed.

So `assets.data` is not a working set — **it is the hard drive, copied into memory.** We pay
1.27 GiB not because the game needs it, but because the delivery mechanism makes "storage" and
"memory" the same pool. That reframes on-demand reads from an optimisation into a **restoration of
the original architecture**: put a storage-backed FS under `ArchiveFile` and resident RAM should
fall back toward the working set.

Note a third pool while budgeting: textures are uploaded to **WebGL**, so they live in GPU/browser
memory, not the wasm heap — part of why 256 MiB suffices.

### On-demand reads: viable, but NOT the way this section first said

⚠️ **This subsection over-claimed when first written on 2026-08-05 and is corrected here the same
day.** It said "the blocker is NOT real". Two different claims were tangled:

- **Capability** — can the engine thread open and use a sync OPFS access handle? **Yes**, measured,
  and the evidence below stands.
- **Placement** — does a `read()` syscall's handler run on that thread? **No.** §1c's original
  sentence was *right* about this. Measured with `scripts/opfs-probe/fsthread-probe.cpp`: a device
  registered from the engine thread is invisible to `open()` (the legacy FS is JS-side with
  per-thread state, so the node does not exist where the syscall is serviced), and when the device is
  registered from the main thread the read handler reports `MAIN BROWSER THREAD (Window)` with
  `sync OPFS handles reachable: NO`.

**Built on this 2026-08-05 — see "Which fix is open" below for what shipped and what it measured.**

**Consequence: a drop-in JS filesystem backend for OPFS is not viable in this build**, and neither is
hiding a proxy behind the FS layer — the main thread is forbidden to block, so `Atomics.wait` is
unavailable exactly where the handler runs. On-demand reads are still open, but one layer up: at the
**engine's file layer**, where the caller is the engine thread and blocking is legal. That is the
approved design — see
an earlier design spec.

The capability evidence, with the engine's own threading model (`-pthread -sPROXY_TO_PTHREAD`,
nothing else in the picture):

```
[probe] main() thread: is_main_browser_thread=0 is_main_runtime_thread=0
[probe] engine-thread global scope: DedicatedWorkerGlobalScope
[probe] createSyncAccessHandle present on engine thread: YES
[probe] OPEN on engine thread: OK (file 33554432 bytes)
[probe] BLOCKING SYNC READ on engine thread: OK — 33554432 bytes in 23.1 ms (1385 MB/s), mismatched chunks=0
[probe] MAIN BROWSER THREAD open: REFUSED — TypeError: fh.createSyncAccessHandle is not a function
```

Run it with `source ~/emsdk/emsdk_env.sh && node scripts/opfs-probe/run.mjs`.

Four things that result establishes, and they are not the same claim:

1. `main()` runs in a `DedicatedWorkerGlobalScope`, so the engine thread **is** a worker.
2. Sync access handles exist and open there. On the main browser thread the method does not even
   exist — which is why the premise mattered, and why checking *which* thread was decisive.
3. **Reads through an already-open handle work while the engine thread is blocked inside wasm**,
   with no event loop turn available. That is the shape an archive read has — but note it is the
   shape of a read issued *from the engine thread*, which is not where the FS layer runs (above).
4. Throughput is not the constraint: **1385 MB/s** in 64 KiB chunks, bytes verified.

**What remains genuinely awkward** (a design question, not a blocker): `createSyncAccessHandle()` is
async, so handles must be opened *before* the engine starts blocking — during startup. The probe
sidesteps this with `-sASYNCIFY` to yield, which a shipping engine would not do. ~25 `.big` archives
means ~25 handles opened once at boot.

**Answered 2026-08-05 while building this:** a sync access handle does take an *exclusive* lock, and
a second tab's attempt fails with `NoModificationAllowedError` — but an async `getFile()` + `slice()`
read of the same file succeeds while the lock is held, so the I/O worker falls back per file and the
second tab is slower rather than broken. Both tabs verified booting and reading
(`web-runtime/opfs-worker-test.mjs`, `web-runtime/opfs-archive-test.mjs`). **Testing trap:** two
Playwright *contexts* are two storage partitions, so a "second tab" in a fresh context gets its own
empty OPFS and acquires the handle happily — the case must be two pages in ONE context. iOS Safari
is still untried.
- **`FS.createLazyFile`** (sync XHR range requests, fetch-on-read) — plausible for the
  HTTP-hosted bundle since the engine runs on a worker, but it does not help the BYO path at all,
  and fetched chunks still accumulate in RAM.
- **Smaller mobile archive subset** — no architecture risk, just a smaller game. Also the way to
  *decompose* the mobile question: a menu-only bundle separates "does the engine and touch input
  work on this phone at all" from "can this phone hold the assets" (see
  [`MANUAL-TESTS.md`](MANUAL-TESTS.md) T1/T2).

**Lesson worth carrying:** the false claim was load-bearing — it was quoted in
`cmake/emscripten.cmake`, `ASSET-SIZE.md` and here, and it justified both the 3.5 GB constant and
the entire framing of the asset-shrink work. It survived because it was plausible, repeated, and
never tested; **one 15-second relink refuted it.** When a documented constraint is blocking a whole
tier, price the experiment that would disprove it before planning around it.

### Which fix is open

- **On-demand OPFS reads, BYO path** — ✅ **DONE 2026-08-05** (`?opfs=1`). Not as a filesystem
  backend, which is not possible in this build (above), but at the engine's file layer:
  `OpfsFile : LocalFile` reads through `dx8wasm_opfs_read`, which blocks the engine thread on the
  wasm heap's own shared memory while `web/opfs-io-worker.js` — the only thread holding OPFS sync
  handles — serves ranged reads. Measured on the retail set (1.11 GB, 14 archives, boot to menu):
  archive bytes resident in the heap **1133 MiB → 0**, browser-tree Pss **1892 → 807 MiB**, with
  **208.8 MiB actually served through OPFS** and the simulation stepping. Gated by
  `web-runtime/opfs-archive-test.mjs` on `opfs.read.count`, not on booting — the fallback boots too.
  Full execution record, including five places the plan was wrong:
  [`RESULTS-2026-08-05-opfs-ondemand-reads.md`](RESULTS-2026-08-05-opfs-ondemand-reads.md).
  - **Still open: the bundled `assets.data` path.** It needs a one-time streaming import into OPFS
    before it can benefit, whereas BYO already had the files there. The default dev bundle therefore
    still holds its archives in RAM.
  - **Three findings worth keeping**, each of which only surfaced by running the whole stack:
    (a) a **zero-byte placeholder** per archive must remain in MEMFS, because archive discovery is a
    `*.big` glob over the filesystem — remove the names and no archive is ever opened, which
    presented as "14 OPFS handles open, zero reads, engine never reaches the simulation";
    (b) **small reads must be buffered** — the archive-table parse reads one byte at a time
    (`StdBIGFileSystem.cpp:591`), which unbuffered is ~370 reads/s on the async fallback and looked
    exactly like a hang; diagnosed by reading the live control header (`length=1`, offset creeping
    1700→3049, epoch advancing), which is why `window.__gxOpfs.addr` is published;
    (c) **a wasm-heap size delta cannot measure this** — `-sINITIAL_MEMORY=3.5G` with
    `ALLOW_MEMORY_GROWTH=0` means `byteLength` is 3584 MiB on both paths, so resident bytes and Pss
    are the metrics.
  - ⚠️ **Untested:** iOS Safari, and any phone at all — the Pss figure is desktop Chrome.
- **`FS.createLazyFile`** (sync XHR range requests, fetch-on-read) — plausible for the
  HTTP-hosted bundle since the engine runs on a worker, but it does not help the BYO path at all,
  and fetched chunks still accumulate in RAM.
- **Smaller mobile archive subset** — no architecture risk, just a smaller game. The pragmatic
  first step: measure how small the archive set can get and still boot a skirmish.

⚠️ Still not confirmed on a real device; the 1 GB result above only shows the engine starts.

---

## 2. Genuinely missing — not built ❌

### A bundle over ~2 GB silently loses half its data — **now fails loudly** ✅, a >2 GB bundle still cannot load ⏸️ (found 2026-08-06, guarded 2026-11-15)
`file_packager` splits a large bundle into `assets.data` + `assets_1.data` (+ `assets_1.js`), and
it warns while doing it: *"file packager is splitting bundle into 2 chunks"*. But
[`web/game-html.mjs:98`](../web/game-html.mjs) injects **only `assets.js`**. The second chunk is
never loaded, so the data it holds is simply absent and the engine dies during init.

Measured: a 2031 MB `IN_GAME=1 MOVIES=1` bundle reported `[gx] assets 100%`, logged
`WW3D::Init() returned: 0`, and then produced **zero telemetry spans** at 20 s, 55 s and 120 s —
never reaching the simulation. A 1467 MB single-chunk bundle on the *same engine* reached the shell
menu at 60 FPS in 7 s. Evidence:
[`img/2026-08-06-split-bundle-dead.png`](img/2026-08-06-split-bundle-dead.png).

Why it has not bitten before: the shipped bundle is 1.27 GiB, under the threshold. It bites the
moment anyone adds the full movie set, or full art plus speech.

**Fix:** have `game-html.mjs` inject every `assets_N.js` the build produced (or make
`pack-assets.sh` fail loudly on a split rather than emitting a bundle that cannot load). Either
way, a silent 100% progress bar in front of missing data is the part to remove.

**Done (2026-11-15), the fail-loud half.** `scripts/pack-assets.sh` deletes stale `assets_N.*` before
packing and, if the packager split anyway, deletes the whole bundle and exits 1 naming the knobs
(`MOVIES`, `SPEECH`, `FULL_ART`); `scripts/build-static.mjs` refuses a build dir that holds an
`assets_1.*` packed by an older script. Verified by forcing a split on 4×2 MB fake archives with
`EM_FILE_PACKAGER_MAX_CHUNK_SIZE_MB=3`: the old script exited 0 with `assets_1…3` beside
`assets.js`; the new one exits 1 with nothing left, and still packs normally (exit 0, stale chunks
removed) under the limit. **Still open, parked:** actually loading a multi-chunk bundle (inject every
`assets_N.js`; only chunk 0 can use the one-copy prefetch). Not worth building while ~2 GB in RAM is
itself the mobile blocker in §1c and `?opfs=1` is the better route for big sets.

### Cinematics do not reach the player ❌ **found 2026-08-06**
The intro never plays in a live tab even with the movies correctly packed — see
[`VIDEO.md`](VIDEO.md) for the measurement and the two unexamined candidate causes. The decode
path passes its headless test, so this is a "works in isolation, absent in the product" gap rather
than a broken decoder. Consequence for distribution: the BYO onboarding wizard does **not** offer
cinematics (decision D6 of the earlier design spec).

#### Turning the movies back on once it plays — the exact recipe (written 2026-08-07)

Recorded now, while the reasons are fresh, so whoever fixes the decoder does not have to
re-derive the design. **Players will not need to re-import everything**: the wizard's Manage screen
already offers "Change what is installed", and `ingest()` already merges into an existing manifest
rather than replacing it (the repair path uses exactly that). So this can be a later, additive step.

- [ ] **Do NOT simply add the movie directories to `LOOSE_DATA_DIRS`** in `web/byo-assets.js`. That
      list is copied **unconditionally, on every run including every repair** — which is correct for
      Cursors/WaterPlane/Scripts at ~700 KB combined, and would drag **282 MB through every repair**
      for movies. This is the trap; it looks like a one-line change and is not.
- [ ] Make cinematics a **selectable group** instead, alongside `music` and `speech`
      (`web/byo-groups.js`). Groups currently list `.big` archive names and movies are loose
      directories, so `GROUPS` needs a `loose: [...]` field (or equivalent) and `archivesFor()` a
      matching accessor.
- [ ] Gate the copy on the selection in `ingest()`, and extend `opts.only` to understand loose
      entries — today it filters archive **names** only, which is why an incremental "just add the
      movies" cannot be expressed yet.
- [ ] The size arithmetic is already done: `scanFolder()` counts `bikCount` / `bikBytes` today
      precisely "so a later step can tell the player what was found". Wire those into the content
      step's total.
- [ ] **Flip the assertion.** `web-runtime/byo-ingest-test.mjs` currently asserts
      `Data/Movies` is **not** imported. That check is the thing that will notice if this is
      half-done, so change it deliberately rather than deleting it.
- [ ] `scripts/pack-assets.sh` needs nothing — `MOVIES=1` already preloads `Data/Movies` and
      `Data/English/Movies`.
- [ ] Re-check the size claim in the wizard copy: with cinematics the "Full game" preset grows by
      ~282 MB, and [`ASSET-COMPLETENESS.md`](ASSET-COMPLETENESS.md) plus the design's honesty rules
      (D6) both need updating in the same commit.

**Why it was cut rather than shipped with a warning:** the wizard's whole proposition is that the
size it quotes can be trusted. An option costing 282 MB that does nothing makes every other number
on that screen less believable, so the group was removed rather than footnoted. That reasoning
expires the moment the videos play.

### Mobile / touch controls (part of task #26)
- ✅ **Built** — `web/touch-controls.js`, a port of the device-tuned iOS/Android translator
  (`Generals-Android` fork: `SDL3GameEngine.cpp` + `docs/port/TOUCH_CONTROLS.md`). The engine
  consumes only mouse events (`SDL3Mouse.cpp` ignores finger events), so the layer translates.
  **Note the stock scheme is LEFT-button-centric** — left selects *and* commands, right
  deselects — not the modern right-click-to-order convention:

  | Gesture | Sends | Does |
  |---|---|---|
  | tap | hover, then left click | select / command / press a button |
  | drag | left drag from the press point | selection box |
  | hold 600ms | right click | deselect |
  | two-finger drag | right-button drag | camera scroll (engine's native RMB scroll) |
  | pinch | wheel ticks (1 per 3% separation) | zoom |

  Pan and pinch are mode-locked (mutually exclusive per gesture) — running both at once is
  unusable, because panning fingers never hold their separation and pinching fingers never
  hold their centroid.

- Gesture→event mapping verified by `web-runtime/touch-test.mjs` (27/27, real multi-touch
  through CDP): the mode lock, a cancelled touch emitting no click, and that a long press
  emits **no** stray left click — which in this scheme would issue an unintended order.
- ⚠️ **Needs a real device to judge feel.** The tunables came from Android/iOS hardware, but
  a browser adds its own latency and the canvas is letterboxed, so they may need adjusting:
  `LONG_PRESS_MS` (600), `PINCH_STEP_RATIO` (0.03), `PAN_GAIN` (1.0), `EDGE_SCROLL_FRAC`
  (0.015), `GESTURE_THRESHOLD` (12 CSS px ≈ 3 mm). `?touchdebug=1` shows an overlay naming
  each recognised gesture, which makes reporting back easy. `?touch=1` forces it on for
  DevTools emulation; `?touch=0` disables it.
- Also unaddressed: on-screen command buttons for actions that need a keyboard on desktop.

---

## 3. Multiplayer 🔧

- ✅ **4-player transport verified** — `web-runtime/mp-mesh-n.mjs` (26/26): full-mesh formation,
  broadcast fan-out from every peer, every ordered joiner↔joiner unicast pair, and drop/rejoin.
  This is what surfaced the phantom-peer bug in §0.
- ✅ **Real 3- AND 4-player in-game matches, driven through the lobby GUI**
  (`web-runtime/mp-lobby-n.mjs`, 2026-08-05). N engine instances go Main Menu → MULTIPLAYER →
  NETWORK → LAN lobby → host CREATE GAME → joiners rename and JOIN → ACCEPT → PLAY GAME, and end up
  in one match. Host lobby confirmed showing `emscripten` + `joiner2` + `joiner3` on Dogs of War (4).
  Oracles, none of which the shell can fake:

  | | N=2 | N=3 | N=4 |
  |---|---|---|---|
  | `logic.frame` reset (shell value → ~0) | 1769, 2094 | 1584, 1905, 2239 | 1464, 1674, 1943, 2194 |
  | match traffic on port 8088 (datagrams) | 367, 242 | 568, 183, 184 | 488, 126, 125, 127 |
  | lockstep spread (frames) | **2** | **27** | **11** |
  | mesh in-game | `[1,1]` | `[2,2,2]` | `[3,3,3,3]` |
  | desync reports | 0 | 0 | 0 |

  - a match START is a **backwards step in `logic.frame`** — starting a game resets `TheGameLogic`;
  - the **port** says which screen an instance is on (8086 lobby, 8088 match), with no reference to
    any pixel;
  - the spread is comparable only *after* the reset, since each instance's counter otherwise starts
    at its own boot.

  Two traps cost most of the build and are written up in the harness header. **`logic.frame`
  advancing is NOT evidence of being in a match** — the shell runs a game world too, so the first
  version passed "advanced > 150 frames" on all three instances while every one of them sat in the
  submenu. And **the default LAN map is a 2-player map**, so a third player has nowhere to sit; the
  harness seeds `Map` into `/gxuser/Network.ini` (read when the game is *created*, so no reload is
  needed) with a 4-slot map.

  What a machine still cannot judge is whether a long match *feels* right — that stays in
  [`MANUAL-TESTS.md`](MANUAL-TESTS.md) T5, now narrowed to feel and drift over minutes rather than
  "does it work at all".
- ✅ **Reconnect under real packet loss — tested, and it found a real defect**
  (`web-runtime/mp-loss-test.mjs`, 2026-08-05). Loss is injected in `web-mp/signaling.js` via
  `window.gxNetLoss = {in,out}` (test-only, default 0, binary frames only so keepalive ping/pong is
  affected too while JSON control frames stay intact). Five phases, and every rung of the recovery
  ladder has now been observed:
  - 🐛 **Moderate loss tore down a working link.** At 30% inbound loss the host declared the channel
    dead inside 14 s and re-dialled it — while **221/300 game datagrams were arriving on that same
    channel**. Cause: `_kaMisses` was only cleared by a *pong*, and a keepalive round trip needs
    both the ping and the pong to survive, so at 30% per-frame loss one succeeds ~49% of the time
    and three consecutive misses is likely. **Fixed:** any inbound frame now counts as proof of
    life, so "dead" means "nothing at all is arriving". A true blackout still trips it (phase 3
    below), and `mp-mesh-n`'s drop/rejoin still passes 26/26, which is the check that real death
    detection survived. Asymmetry note: if our sends stop reaching *them*, they declare death and
    re-dial from their side, so the two-way case is still covered.
  - ✅ **A 24 s blackout runs the ladder and recovers** — the lobby reports the loss, a re-dial
    brings the channel back, and 100/100 datagrams flow again in **both** directions.
  - ✅ **ICE restart (ladder phase 1) actually works — first time observed.** It only ever runs on
    the *initiator*, which is the host, so blinding the joiner (the obvious way to write this test)
    always skips to re-dial and phase 1 stays untested — exactly why it had never been seen. With an
    8 s brownout on the **host** instead: `ICE restart on 10.77.0.2 recovered the link.`, zero fresh
    channels. The lobby now names the rung in its status text rather than reporting the same
    "restored" for both paths, so a future run can tell them apart without inference.
- ⚠️ **Two home networks (issue #38) - prepared, still needs two humans.** No match between two
  people on different networks has been run yet, and nothing headless can substitute for it. What
  changed so the attempt produces the evidence the issue asks for (connection time, whether the
  relay was needed, any desync): `GxRtcPeer` now records dial-to-open time and the selected ICE
  candidate pair from `getStats()` (candidate types and protocol only, no addresses;
  `gxPathFromStats` in `web-mp/signaling.js`), and `GxLobby.report()` / `gxMpReportText()` in
  `web-mp/lobby.js` formats role, verified-by, host code, connect time, broker kind, TURN kind
  and per-peer path/RTT for both sides; the MP bar keeps the short form in the `#mpinfo` tooltip
  and the lobby logs an `[mp-report]` block at connect. Procedure and report form:
  [`MANUAL-TESTS.md`](MANUAL-TESTS.md) T9 and the "Multiplayer across networks" issue template.
  Gate: `web-runtime/mp-report-test.mjs` (fast list; loopback direct path plus the classifier's
  relayed branch - a real TURN path across real NATs is exactly what T9 still has to supply).
  **Close this only when a cross-network report (success or failure) is posted on #38.**
- ✅ **Static-host MP can now use a broker you control** (2026-08-05). `build-static.mjs` had no way
  to point a static export at `web-mp/broker-server.mjs`, so it fell back to three free public MQTT
  brokers — the documented workaround was to hand-edit the emitted page. Now `BROKER=wss://…/mqtt`
  bakes it in and `BROKER_ONLY=1` **removes** the public fallbacks, so nothing you do not control is
  contacted (at the cost of no backup — the build prints which mode it used, warns on a `ws://` URL
  an https page could never reach, and refuses `BROKER_ONLY=1` without `BROKER`).
  `web-runtime/static-broker-test.mjs` (heavy list) verifies it end to end and is careful about the
  oracle: a mesh forming only proves *some* broker worked, so it builds with the public list removed
  **and** asserts the broker's own topic log saw the room (`GX_BROKER_VERBOSE=1`, off by default
  because a room key is an invite secret). Serves `dist/` with no COOP/COEP, as a real static host
  does, so the COI service worker is exercised too — `crossOriginIsolated` asserted true. See
  [`DISTRIBUTION.md`](DISTRIBUTION.md).

---

## 4. Distribution (task #26)

- ✅ **Release engine builds** — every deployment before this shipped a **Debug** wasm, because
  `build-engine.sh` hardcoded `-DCMAKE_BUILD_TYPE=Debug` and nothing said so. With BYO-assets
  removing the game data, the engine *is* the download:

  | | wasm | gzipped | FPS |
  |---|---|---|---|
  | Debug | 74.6 MB | 23.51 MB | 24–35 |
  | **Release** | **8.6 MB** | **3.14 MB** | **60** |

  ```bash
  BUILD_TYPE=Release scripts/build-engine.sh z_generals
  GX_BUILD_DIR=build/wasm-engine-release BYO=1 node scripts/build-static.mjs
  ```
  Debug remains the default and keeps `build/wasm-engine`, so every harness is unaffected.
  Release is capture-verified (menu + full skirmish, 60 FPS, no console errors) — it has broken
  here before (`.scb` stall `f09509f9c`; `wasm-opt` on `-O3`+DWARF `ae0fe4505`).
  `build-static.mjs` now warns when packaging a >20 MB wasm.

- ✅ **Static build no longer looks deployable when it isn't** — the default `assets.data` symlink
  now warns loudly, and `COPY_ASSETS=1` materialises the real file. Most upload paths silently
  skip a symlink or upload a few bytes of path text, and the site then 404s on boot.
- ✅ **BYO OPFS → engine-FS mount verified** (`web-runtime/byo-mount-test.mjs`) — the half that
  runs on *every* launch, including nested paths. It could **never have worked** before this
  session: it is built entirely on `Module.FS`, which was not exported (see §0).
- ✅ **First-run onboarding wizard, done 2026-08-06** — replaces the old one-button picker with a
  browser-capability check, folder selection, a content step (Skirmish / Full game, sizes measured
  from the player's own copy — no "Everything" preset; cinematics were cut, see below), a review
  step, the import, and a boot-time verifier (`.gx-manifest.json`, byte-size check) that repairs
  rather than re-imports on drift. Installs made before the wizard shipped are adopted, not
  re-imported. Design: an earlier design spec.
  Gated in CI (fast path: `byo-groups-test.mjs`, `byo-manifest-test.mjs`, `byo-probe-test.mjs`,
  `byo-scan-test.mjs`, `byo-ingest-test.mjs`, `byo-handle-test.mjs`, `byo-wizard-nav-test.mjs`,
  `byo-wizard-steps-test.mjs`, `byo-repair-test.mjs`, `byo-manage-test.mjs`,
  `byo-opfs-default-test.mjs`; heavy path: `byo-packaging-test.mjs`, `byo-boot-test.mjs`,
  `byo-mount-test.mjs`).
- ✅ **The wizard boots straight into the game — no reload, done 2026-08-27.** Every completed
  flow (folder install, repair, adoption, and the single-file `.gxpkg` import) used to end in
  `location.reload()`, relying on the *next* boot's manifest read to pick up what was just
  written. That cost every player an extra reload and, worse, threw away the click that unlocks
  audio (a user gesture is required to resume an `AudioContext`, and `location.reload()` spends
  it on nothing). `decideAndPrepare` now re-reads and verifies the manifest the wizard just wrote
  and mounts it in the same page — the `.gxpkg` route no longer needs its own "Reload and play"
  screen and lands on the same `ready` step the folder flow always used. Any result that doesn't
  verify falls back to the old reload rather than boot from something unconfirmed. All four
  routes (folder, `.gxpkg`, adopted legacy install, no-wizard fallback) are covered end to end in
  `byo-boot-test.mjs`, asserting both that the engine actually reached `main()` and mounted the
  file, and that no reload occurred (a page-scoped marker that a reload would destroy).
- ✅ **The Manage screen now has an in-game entry point** (2026-11-15): in BYO builds the page's
  About panel (the `i` button) carries **Manage game data…**, which calls `GXByo.openManage()` and
  reloads the page only when the stored files changed (`installed` / `deleted`), because the running
  engine is still on the old ones. It lives on the page rather than in the game's Options menu
  because that menu is a `.wnd` layout from the player's retail data, which this project cannot ship
  a modified copy of. Gate: `web-runtime/about-panel-test.mjs`. The original entry follows.
- ~~❌ **The Manage screen has no in-game entry point.**~~ `GXByo.openManage()` is implemented,
  tested (`web-runtime/byo-manage-test.mjs`) and shipped in the BYO dist — change what is
  installed, run the opt-in deep contents check, delete everything — but **nothing calls it**.
  Reaching it today means typing `GXByo.openManage()` in the console. The missing half is an
  options-menu item inside the engine (a `.wnd` layout entry plus its callback), which is
  engine-side C++ work and was deliberately left outside the wizard branch. Until it exists, the
  re-entry half of spec D2 ("Manage game data" reopens the wizard) is API-only.
- ⚠️ **The folder picker itself is still manual** — it needs a real user gesture and a real
  install, so it cannot be automated. Verify: `BYO=1 node scripts/build-static.mjs`, serve, run the
  wizard, import your Zero Hour folder, confirm it boots. A human should also walk the full flow
  cold — see [`MANUAL-TESTS.md`](MANUAL-TESTS.md) T7.

---

## 4b. Asset size — the 2 GB (see [ASSET-SIZE.md](ASSET-SIZE.md))

**Status 2026-08-04: shrunk to 1.27 GiB and signed off.** `AUDIO=1 TEXTURES=0
scripts/shrink-assets.sh` took the bundle 2.10 GB → 1.27 GiB (−666 MiB); the user played a full
game on it and accepted the audio and visuals, and **explicitly declined the remaining size
levers**. Do not re-open this as an optimisation task without being asked. The one lever still
untried and untested is *downscaling* the 418 MB that is already `.dds` (~310 MiB at half size) —
recompressing them to DXT aborts in `WW3D::Init`, root cause in `SESSION-RECORD-2026-08.md` §5.

The numbers below describe the **original** 2.0 GB bundle and are kept because the analysis of
where the bytes are is still what matters: **it is not made of features — it is made of
uncompressed encodings**, so stripping campaign or videos saves essentially nothing.

| | MB | |
|---|---|---|
| `.wav` | 817.9 | raw PCM ← biggest lever |
| `.dds` | 417.8 | already compressed |
| `.w3d` | 356.7 | models |
| `.tga` | 253.3 | uncompressed ← second lever |
| `.mp3` | 183.1 | already compressed |

- ✅ **UNBLOCKED 2026-08-01 (later the same day): the retail `.big` archives were never gone —
  they were on the same machine.** The earlier "BLOCKED on source data" entry was wrong. A full retail
  install sat in a user folder (`<your Zero Hour install>/`) — 4.6 GB, **53 `.big`
  archives totalling 3.28 GB**. The prior search looked only at `~/GeneralsX/GeneralsZH/` and did
  not reach the folder holding the retail install.
  - **`pack-assets.sh` needs no changes at all**, which is better than "the archives exist". Its
    expected layout is ZH archives in `$GENERALS_DATA` with base-game archives under
    `$GENERALS_DATA/ZH_Generals/`, and the install matches that exactly. Verified present, every
    one: all 14 ZH archives the script asks for (`INIZH`, `EnglishZH`, `W3DEnglishZH`, `WindowZH`,
    `TexturesZH`, `TerrainZH`, `AudioZH`, `AudioEnglishZH`, `Music`, `MusicZH`, `SpeechZH`,
    `SpeechEnglishZH`, `W3DZH`, `MapsZH`), all 9 base archives under `ZH_Generals/`
    (`Textures`, `W3D`, `Terrain`, `maps`, `Audio`, `AudioEnglish`, `Music`, `Speech`,
    `SpeechEnglish`), and the loose `Data/Scripts` (`SkirmishScripts.scb`,
    `MultiplayerScripts.scb`, `Scripts.ini`) the skirmish AI needs. So:

    ```bash
    GENERALS_DATA="<your Zero Hour install>" \
      scripts/pack-assets.sh
    ```

  - **The "extract the archives back out of `assets.data`" stage is therefore not needed.** That
    route still works (offsets in `assets.js`'s manifest) and remains the fallback if the Desktop
    copy disappears, but it is no longer on the critical path.
  - ⚠️ **Precedence caution carried forward:** this install has base-game archives in *two* places
    (`Command and Conquer Generals/` and `.../ZH_Generals/`, byte-identical sizes), and wasm
    archive precedence has already bitten once — base `maps.big` shadowed `MapsZH.big`
    (see `ARCHIVE-PRECEDENCE-wasm.md`). Pack from `ZH_Generals/` only, as the script already does.
  - **The C1 self-verification problem is real and is being solved with an oracle, not a human.**
    Its stated gate was "boot a skirmish and *listen*". Rather than requiring a human at a speaker,
    the experiment asserts decoded audio from JS — see §4b-C1 below for the oracle actually built.
  - **The retracted original is kept verbatim below, not deleted** — the wrong claim is the lesson,
    and a correction that erases what it corrects destroys the evidence of how it happened:

    > ~~⚠️ **BLOCKED on source data (found 2026-08-01): the retail `.big` archives no longer exist on
    > this machine.** `~/GeneralsX/GeneralsZH/` now contains only `Data`; a filesystem-wide search
    > finds no `*.big` at all. The packed `build/wasm-engine/GeneralsMD/assets.data` is the only
    > surviving copy of them, and it stores each archive verbatim, so a repacker must first
    > **extract the archives back out of the bundle** by the offsets in `assets.js`'s manifest
    > (demonstrated already — that is how `INIZH.big`/`WindowZH.big` were read during the
    > Detail=High investigation). That is an extra, unplanned stage before any transcoding.~~
    > - ~~**The C1 experiment also cannot be self-verified.** Its gate is "boot a skirmish and
    >   *listen*", which no headless harness can do. Either it needs a human at a speaker, or it
    >   needs a different oracle — e.g. asserting the FFmpeg decoder opens and decodes a `.wav`-named
    >   MP3 without falling back to silence, which would need an audio-path telemetry key that does
    >   not exist yet.~~
    >
    > **Retracted 2026-08-01.** The first paragraph is false — see above. The second paragraph was
    > correct, and its own suggested alternative (an oracle instead of a human) is the route taken.
- ✅ **DONE 2026-08-04 — audio shipped, size accepted, textures parked by decision.**
  `AUDIO=1 TEXTURES=0 scripts/shrink-assets.sh` then `pack-assets.sh` gives
  **2,100,249,356 → 1,358,579,448 bytes (1.96 → 1.27 GiB, −666 MiB)**. The user played a **full
  game** on it and judged audio and visuals good; the current size is **accepted as-is** and the
  remaining size levers were explicitly declined. Independent evidence: a headless capture logged
  51,888 lines with `frame.logic`/`frame.client` spans and zero crash lines, and a manifest diff
  proved every texture/model/terrain archive byte-identical — only the 8 audio archives changed.
  - **Textures parked, root cause known:** `D3DXLoadSurfaceFromSurface`
    (`CompatLib/Source/d3dx8_compat.cpp:229`) asserts on anything but
    `A8R8G8B8`/`A1R5G5B5`/`X8R8G8B8`, so a DXT surface aborts `WW3D::Init`. `TEXTURES=1` must not
    be shipped. Fixing it properly means teaching that function to decompress DXT — a CompatLib
    change, not an asset change.
  - **Declined (recorded so nobody re-derives them):** half-resolution `.dds` (~310 MiB, the
    largest remaining lever and the one the original analysis missed by treating "already
    compressed" as "already optimal"), half-resolution `.tga` (~84 MiB), and restoring 44.1 kHz
    audio (~176 MiB back). All are one-flag changes to `shrink-assets.sh` if ever wanted.
  - Shipped bundle omits 4 `.BIK` movies (41 MiB); add `MOVIES=1` to restore the intro cinematics.
  - ✅ **`GX_HEAP_MB` at a phone-plausible size — DONE 2026-08-04, and it refuted the premise.**
    A Release engine at 1024 / 512 / **256** MiB all run a full 60 FPS Alpine Assault match on the
    1295.64 MiB bundle: the heap never held the assets (MEMFS `canOwn` references the JS-side fetch
    buffer). §1c has the table. The shrink work still pays for mobile, but for the JS-heap cost
    (~1.3 GiB resident, ~2.6 GiB transient at download) rather than a 3.5 GB heap.

- ❌ **WAV → MP3** (~−720 MB) and **TGA → DDS** (~−200 MB): 2.1 GB → ~1.2 GB, using formats the
  engine already decodes. Not implemented. Needs a repacker plus a decision on filename handling
  (`.ini`/`.w3d` reference names, so either keep names and swap payloads — FFmpeg content-sniffs —
  or add an extension fallback in the loaders).
- **Cheap experiment first:** transcode one audio archive keeping filenames, boot a skirmish,
  listen. Decides whether the 720 MB is available before any tooling gets written.
- Measured dead ends: gzip on the WAV data is **1.12×**; compiling features out is bounded at
  ~100–300 KB gzipped (save/load is not removable at all — `Xfer` is in 270 files and multiplayer
  shares it).

---

## 4e. Build guards that lied — fixed 2026-08-06 ✅

`scripts/build-engine.sh` only. Found while re-verifying `8178e4b` (the ports-cache fix for
`duplicate symbol: inflate_copyright`) on the machine that first hit it. All three are closed in
`fe4037b`; full record with the evidence in
[`RESULTS-2026-08-06-build-guards-and-races.md`](RESULTS-2026-08-06-build-guards-and-races.md).
Every one is the same mistake at a different scale: **a decision made from state that something
else was still in the middle of creating.**

- ✅ **Unsourced emsdk failed with zero output** — `command -v emcc || source
  "$HOME/emsdk/emsdk_env.sh" >/dev/null 2>&1`. The SDK here is the sibling `../emsdk`, so the
  source failed; `2>&1` ate the message; `set -e` then aborted on the failed `||` list. Exit 1,
  no output, indistinguishable from a build that did nothing. Now probes `$EMSDK`, `../emsdk` and
  `~/emsdk`, then names the missing tool.

  *The trap:* an interactive login shell already exports `EMSDK`, so `command -v emcc`
  short-circuits and the broken half never runs. It only bites where nothing sourced the SDK
  first — CI, `sh -c`, an agent shell. The fix's own probes must sit inside `if ...; then`, the
  form `set -e` exempts; written as `[ -f "$x" ] && source "$x"` it reintroduces the same bug.

- ✅ **A failed configure counted as a configured tree** — the guard was
  `[ ! -f "$BD/CMakeCache.txt" ]`. Observed live: a configure that died at
  `cmake/emscripten.cmake:21` still left a `CMakeCache.txt` containing no `ZLIB_*` entries at all,
  so the next run skipped `emcmake` and ran `cmake --build` against a never-generated tree. Keyed
  on `build.ninja` instead.

  *The trap:* `CMakeCache.txt` is written early in a configure and survives its failure. It marks
  "a configure started here", never "a configure succeeded here". ⚠️ The recovery itself is
  untested end to end — the behaviour it fixes was observed, the fix is by construction.

- ✅ **The port priming skipped every existing tree** — `8178e4b` put `embuilder` *inside* that
  guard, so it never reached the trees that had already hit the bug (they needed an `rm -rf` first),
  and never covered ninja's implicit reconfigure when a `CMakeLists.txt` changes. It is 0.01s warm,
  so it now runs unconditionally.

- ✅ **The libc++ signature mismatch that survived the link — fixed 2026-11-16.**
  `_ZNSt3__223__libcpp_atomic_monitorEPVKv` was `(i32) -> i32` in the engine and `(i32) -> i64` in
  `libc++-mt-legacyexcept.a`. Cause: `cmake/gamespy.cmake` set `__linux__` **PUBLIC** on the GameSpy
  libraries, so it reached 816 of 1405 engine TUs, and libc++'s `<__atomic/contention_t.h>` picks a
  32-bit `__cxx_contention_t` only `#if defined(__linux__)` -- the library itself was built without
  it, so 64-bit. (Not atomics in FileSystem.cpp, not `-pthread`: both were ruled out earlier; the
  define was the variable.) `__linux__` is now PRIVATE to the GameSpy .c files; its public headers
  only use it to derive `_UNIX`/`_LINUX`, which stay PUBLIC. The engine sites that had been taking
  their Linux branch on the web keep doing so explicitly (`|| defined(__EMSCRIPTEN__)`): the
  version-based EXE CRC in `GlobalData.cpp` (multiplayer/replay CRC), `endian_compat.h`,
  `memory_compat.h`, `ReplaySimulation.cpp`, the NGMP client id. The `__libcpp_atomic_wait(…, int32_t)`
  stub in `cmake/dx8.cmake` existed only to satisfy the 32-bit side and is removed; the link is clean
  of both.

- **Never run two builds against one `$BD`.** Two concurrent configures produced three identical
  `fatal: could not open '.../glm-src/.git/objects/pack/tmp_pack_*' for reading` failures, because
  CMake's generated clone step `rm -rf`s `glm-src` before every attempt and each build deleted the
  other's half-written clone. Disk, inodes, `git` and the network were all clean; the same full
  clone into the same path succeeded once only one build was running. The error names `git` and a
  missing pack file, so it sends you everywhere except the actual cause.

---

## 4f. Firefox / Safari — one hard blocker by vendor policy, everything else merely untested ⚠️ (2026-08-07)

**Known limitation, accepted.** The README says "Chrome or Edge required", but that sentence
bundles two very different facts, and only one of them is structural. Recorded here so the next
person doesn't either (a) assume the whole engine is Chrome-locked, or (b) burn a session
discovering the picker can never work.

**The hard blocker: the BYO import wizard, and nothing else.** The wizard's folder-selection
step calls `showDirectoryPicker` (`web/byo-wizard-steps.js:167`), and the capability probe
refuses to proceed without it (`web/byo-assets.js:311`, surfaced as "Use Chrome or Edge on a
computer"). That API — the local-disk half of the File System Access API — is absent in Firefox
and Safari **by explicit vendor decision, not by lag**: Mozilla and WebKit have both published
negative standards positions on letting a web page open local directories, on security grounds.
This is a "won't", not a "not yet". No amount of waiting fixes it.

**Everything else is ⚠️ untested, not blocked.** Worth spelling out because the two get
conflated:

- **`SharedArrayBuffer` + pthreads** (the engine itself) — supported by Firefox 79+ and
  Safari 15.2+ when the page is cross-origin isolated, which `web/coi-serviceworker.js`
  provides client-side and which is browser-neutral (a service worker over HTTPS/localhost).
- **OPFS + `createSyncAccessHandle`** (on-demand archive reads) — supported by Firefox 111+
  and Safari 15.2+. The I/O worker even anticipates the one engine-difference that matters:
  if a sync handle refuses to read into a SAB-backed view it falls back to a scratch buffer
  and one memcpy (`web/opfs-io-worker.js:28-34`). OPFS itself is origin-private browser
  storage — it never needed the picker; the picker is only how bytes get *into* it.
- **WebGL2, Web Audio, IndexedDB** — standard everywhere.

So the **packed-bundle path (Option A) has no known reason not to boot in Firefox** — it is a
plain HTTP fetch plus the above. **Tried 2026-11-16 ✅:** Playwright Firefox 153 (headless, real GPU)
is crossOriginIsolated, has WebGL2 on the page and on an OffscreenCanvas, boots the Release build
into a skirmish in ~15 s and runs it at 30 logic frames/s with terrain, base and HUD drawn. The only
Gecko-specific console line is one `beginQuery: Bad target 0x88bf`: dx8wasm's GPU-timer probe
asking for `EXT_disjoint_timer_query_webgl2`, which Firefox does not expose; the probe takes that one
error and turns itself off, by design. Gate: `web-runtime/firefox-smoke-test.mjs` (CI_HEAVY). That is
a boot-and-render gate, not the full matrix: audio, input, saves and multiplayer in Firefox are still
untested, and the BYO folder import above is still Chromium-only.

**Why this stays parked rather than fixed.** The import step is one API call away from
portable — `<input type="file" webkitdirectory>` (which Firefox and Safari support despite the
prefix) or drag-and-drop (`DataTransferItem.webkitGetAsEntry`) yields the same file list, and
since the wizard copies everything into OPFS anyway, a one-shot read-only listing is all the
import actually needs. Two touchpoints: the probe (`byo-assets.js:311`) and the pick step
(`byo-wizard-steps.js:167`). What it would cost, and why it hasn't been paid:

- **The repair flow degrades.** Chrome's picker hands back a durable handle, so the boot-time
  manifest check can re-read damaged files after one permission click. A `webkitdirectory`
  import has no handle to keep — every repair means asking the player to re-pick the folder.
- **Safari brings a real storage hazard.** Its origin quota is tighter, and WebKit's
  ~7-days-unused eviction can silently delete a ~2 GB OPFS install. The manifest verifier
  would *detect* the loss, but "reinstall the game because you went on holiday" is a support
  burden Chrome users don't have.
- **The actual cost is the test matrix, not the code.** Two more engines' worth of rendering,
  audio, input and storage behaviour to keep honest — against a repo whose harnesses have been
  burned by oracle drift six times (`HARNESS-TRAPS.md`). Adopting a browser is a commitment,
  not a patch.

- [x] Cheap first step: does the engine even boot in Firefox? Yes (above, 2026-11-16).

---

## 5. Known-rough — works, but not polished

- **Late-game slowdown** — per-frame logic scales with unit count (~2 ms → ~6 ms in the `-stress`
  repro; `generals-hud-missing` memory has the profile). Playable, dips in big battles. Real on GPU,
  render-masked in SwiftShader. Optimization deferred.

---

## Task-list mapping

| Task | State | Covered above |
|---|---|---|
| #21 B: Hide dead-end menus + verify Options | done (menus) | §0; Options UI still §1 |
| #24 Replays | done (storage) | §0; Replay menu UI still §1 |
| #26 F: Distribution | partial | §4 static build done; BYO + touch open |
| #27 Scope campaign + save/load | partial | save/load storage done (§0); campaign still §1 |
| #28 MP hardening 3-4p + reconnect | done (transport) | §3; live 4p match still open |
| #20/#22/#23/#25 (A/C/D/E) | done | — |

---

## Test harnesses

| Harness | Proves |
|---|---|
| `web-runtime/user-data-test.mjs` | saves/replays/options survive a reload (write → flush → reload → read) |
| `web-runtime/options-lod-test.mjs` | a persisted detail level boots to a drawn menu (`none`/`Low`/`Medium`/`High`) |
| `web-runtime/options-roundtrip-test.mjs` | Main Menu -> Options -> toggle a setting -> Back works end to end via synthetic clicks, asserted from `Options.ini` |
| `web-runtime/save-load-test.mjs` | in a live match: ESC -> Save/Load -> Save -> confirm writes a real `.sav`, then row-select -> Load -> confirm runs a restore. Coordinates derived from `.wnd` layouts and calibrated; oracles are filesystem, not pixels or timing. Writes one PNG per click to `/tmp/save-load-*.png` |
| `web-runtime/resize-resolution-test.mjs` | the render resolution follows the viewport (windowed + ⛶) with one debounced UI rebuild per gesture, the menu still visible after it, and a running match untouched (§0k) |
| `web-runtime/skirmish-resize-test.mjs` | a skirmish started through the menu survives a mid-match resize — no second `logic.frame` rewind, i.e. `exitGame` never ran (§0k) |
| `web-runtime/esc-options-input-test.mjs` | ESC → Options → (resize) → ESC → ESC on a menu-started skirmish leaves every click reaching the world: per-hop click counters and `gui.*`/`logic.paused` gauges after each step, a terrain-click probe, and a layout-coordinate click on the ESC menu's Return button as the position oracle (§0o) |
| `web-runtime/player-name-default-test.mjs` | a *saved* `emscripten` player name (the old hostname default, persisted on every lobby exit) is treated as unset: seeded through `Module.FS` in the engine's quoted-printable-over-UTF-16 form, reloaded, lobby opened and left, `Skirmish.ini` read back must decode to `Commander` |
| `web-runtime/about-panel-test.mjs` | the game page carries the About panel (GPL-3.0, the three source repos, EA non-affiliation, "modified version", build stamp) and the game-naming tab title; pure node, in the fast list |
| `web-runtime/mp-mesh-n.mjs` | N-player mesh, broadcast, joiner↔joiner unicast, drop/rejoin |
| `web-runtime/byo-mount-test.mjs` | BYO stored install mounts from OPFS into the engine FS |
| `web-runtime/touch-test.mjs` | touch gestures map to the right mouse/wheel/key events |
| `web-runtime/touch-gadget-test.mjs` | real touch taps activate shell push buttons (check boxes: §1d) |
| `web-runtime/cdp-input-test.mjs` | the CDP click helpers emit the right event sequence (no browser) |
| `web-runtime/coverage-dump-test.mjs` | the D3D8 unhandled-token measurement, `seq`-contiguous and `malformed === 0` |
| `web-runtime/replay-determinism-test.mjs` | record → playback → zero `replay.crc_mismatch` (caveats in §4c) |
| `web-runtime/glloss-test.mjs` | WebGL context loss is detected and surfaced, not silently black |
| `web-runtime/mp-2p.mjs` | 2-player match through the real lobby GUI |
| `web-runtime/video-test.mjs` | Bink decode + render (parked feature) |
| `scripts/cap-shot.mjs` | real-GPU screenshot + console capture (the `.log` also carries `[EXCEPTION] …` lines for uncaught page exceptions) |

---

## Related docs
- `OPEN-ITEMS-CLOSED.md` — every section of this file that has fully closed, same numbering
- **`MANUAL-TESTS.md` — the tests only a human can run** (real phone, eyes, ears, a second
  player), each stating which item it decides. Start with the secure-context trap: a phone on
  `http://<LAN-IP>` can never work, because the COI service worker needs HTTPS or localhost
- `HARNESS-TRAPS.md` — **read before writing a test**: the oracle rules, the UI-driving traps, and
  every environment/process trap this project has already sprung
- `SESSION-RECORD-2026-08.md` — August's narrative, plus the unbuilt D2 build sheet, the derived menu
  coordinates, and the parked texture root cause
- `RESULTS-2026-07-31-telemetry-verification-program.md` — the lessons library (citable IDs)
  plus what the telemetry/verification program measured; carries the evidence behind §1d and §4c
- `TELEMETRY.md` — getting numbers out of a wasm build; the clock trap behind the dead spine
- `D3D8-MEASURED-GAP.md` — the measured D3D8 gap, split implement vs no-op
- `INPUT-WALL-wasm.md` — what CDP can and cannot drive; both §1d items in full
- `CURSORS-AND-FONTS-wasm.md §3` — the full stub audit (audio false-alarm lesson)
- `DISTRIBUTION.md` — hosting, BYO, broker
- `ARCHIVE-PRECEDENCE-wasm.md` — the map-cache keystone
