<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Next session plan — after the 2026-08-07 buffer-upload session

**Read first:** [`LESSONS-2026-08-07.md`](LESSONS-2026-08-07.md) (56 findings, indexed) and
[`OPEN-ITEMS.md`](OPEN-ITEMS.md), which stays the authority on *what* is open. This file is the
*ordering*. Supersedes [`NEXT-SESSION-2026-08-07.md`](NEXT-SESSION-2026-08-07.md), which is history.

**Carry the rule forward:** *instrument before testing a hypothesis*, and design the instrument so it
can **kill** the work behind it (`IM-01`…`IM-05`). It closed the 63%-of-frame item in one session and
it nearly let through a fix that would have been worthless (`IM-04`).

## Where things were left

- **`frame.client` 24.96 → 5.43 ms on ANGLE/OpenGL (33.8 → 59.3 fps, vsync-capped)**, 8.69 → 5.74 on Vulkan
  (`dx8wasm` `a17be3e`). The two ANGLE backends converged to within 6%; `AB-04` largely dissolved.
- **About a third of that saving relocated into draws** rather than vanishing (`AB-14`), and the
  remainder is not recoverable in a browser (`AB-18`).
- The sub-range path is covered by a **mutation-tested** smoke (`90a1e6f`), the dependency preflight
  is ported (`ba57dce`), and the banner no longer carries a claim that can expire.
- **Both repos green and clean.**

### Closed since the previous plan
1. ✅ Cover the sub-range upload path — `buffer_range_smoke`, mutation-tested, gated.
2. ✅ Correct `web/gl-backend.js` — multiplier removed, and a gate stops it returning (`GT-15`).
3. ✅ Explain the `gl.draw_ms` doubling — per-draw sync cost, not scene volume.
4. ✅ Re-measure the frame — and it produced the new headline question, since answered.
5. ✅ Instrument the unaccounted 45% — it is all inside `TheDisplay->DRAW()`; 99.7% accounted.
6. ✅ Corrected a published fps figure: the port runs at ~60 fps, not 184 (`IM-15`).
7. ✅ Confirm what the cap is — the browser's rAF, not the engine's `FramePacer` (`AB-23`) — which
   demoted the scene-work breakdown to "do not start" (`IM-16`).
8. ✅ Deterministic in-game pixel proof — `-noshellmap` + `pixel-proof.mjs`; baseline and fixed
   builds render identically (`GT-16`…`GT-19`).

## Setup, once per checkout

```bash
git submodule update --init --recursive
cd web-runtime && npm ci && npx playwright install chromium && cd ..
cd ../dx8wasm/web-runtime && npm ci && cd ../..
```

Measuring anything needs a **Release** engine and the right build dir — both are easy to get wrong:

```bash
source ../emsdk/emsdk_env.sh
BUILD_TYPE=Release bash scripts/build-engine.sh z_generals

# real GPU + telemetry, the rig the whole 08-07 investigation ran on:
GX_BUILD_DIR=build/wasm-engine-release PORT=8199 node scripts/serve-game.mjs &
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8199/ /tmp/shot.png 70000
# -> /tmp/shot.otel.ndjson   ({"k":"span","n":"frame.client","ms":…} and the gl.* gauges)
```

`GX_BUILD_DIR` is **not optional** (`HP-10`); after any `git stash` cycle **rebuild before
measuring** (`HP-12`); and `cap-shot`'s `CAPGPU=1` selects ANGLE/OpenGL — Vulkan needs the flag in
`scripts/cdp-session.mjs` changed.

## Do these in order

### 1. ~~A deterministic in-game pixel proof~~ — **DONE** ✅
The obstacle was a missing *scene*, not a missing tool. `-noshellmap` (a flag the engine already had)
kills the animated backdrop; two runs of the same build then differ in **297 of 912640 pixels**, all
in the FPS-counter/clock strip, which `web-runtime/pixel-proof.mjs` masks.

**Baseline vs fixed render pixel-identically**, and the builds are provably different — waste ratio
**128.16 vs 1.00**. Coverage checked first: 49.4 uploads/frame, `gl.buf_whole_locks` = 0, so every
upload took the path under test (`GT-16`…`GT-18`).

CI_HEAVY gates determinism + coverage. It cannot gate the comparison itself: a reference PNG is EA
artwork and this repo ships no game data, so before/after stays a **manual** procedure, documented in
`pixel-proof.mjs`'s header (`GT-19`).

### 2. ~~Confirm the 60 fps cap~~ — **DONE** ✅, and it demoted item 3
Removing the browser's cap (`--disable-gpu-vsync --disable-frame-rate-limit`) took the port from
**60 to 88 fps median**. So the limit is the browser's **rAF cadence**, not the engine's own
`FramePacer` — both predicted exactly 60, which is why it had to be measured rather than read
(`AB-23`).

The consequence is the important part. Even **uncapped**, engine work (client + logic + present) is
**3.81 ms of an 11.36 ms frame — 33.5%**. Two thirds of the frame is outside the engine entirely
(`AB-24`).

### 3. ~~Break down the scene work inside `TheDisplay->DRAW()`~~ — **DEMOTED**, do not start
It was the top remaining performance item. It is now worth **0% at 60 Hz** (the frame is cap-bound)
and **~21% of frame time as an absolute ceiling** uncapped. Eliminating *every* millisecond of client
work would reach ~120 fps at best. A three-minute experiment demoted several hours of planned work
(`IM-16`).

Worth doing only if a specific weaker target demands it — mobile, an integrated GPU, or a
high-refresh display — and then with the payoff bounded *first*, as above.

### 3b. What is the 7.56 ms outside the engine? — the only performance question left ⚠️
Two thirds of every frame, uncapped, is not engine code. Candidates, **none tested**: GPU execution
of already-issued commands, canvas compositing, rAF scheduling overhead. Note the CPU-side `gl.*`
gauges time the API *call*, not the GPU work it queues, so that work necessarily lands here.

This would mean the port is **GPU-bound uncapped**, which sits in tension with the 2026-08-06
observation that the 4080 idled at P8/210 MHz mid-skirmish — that was measured when the CPU was the
bottleneck, so it is not a contradiction, but it is not evidence either.

**Instrument before hypothesising.** A GPU timer query (`EXT_disjoint_timer_query_webgl2`) would
separate GPU execution from compositing; check availability before designing around it, the way
`glMapBufferRange` was checked (`AB-18`).

### 4. Re-test the backend claim on a second vendor and in a skirmish
The banner is no longer *wrong*, but the vendor rule (`r.slow` for NVIDIA-on-OpenGL) rests on a
finding whose cause has been removed. The convergence measured this session is **NVIDIA-only and
menu-only**; `AB-04`'s original 2.3× was a **live skirmish**. An integrated AMD/Mesa machine beat the
4080 on the OpenGL path, so the rule may still be right for reasons untested.

If the gap is gone in a skirmish on two vendors, delete the banner and the `slow` classification with
it.

### 5. ~~Run the three harnesses that have never executed~~ — **DONE** ✅, and they are not tests
All three have **zero assertions** and unconditional `exit(0)` — viewers, not harnesses (`GT-20`).
`video-test` confirms cinematics never play (`GT-22`); `mp-2p` **stops at the ONLINE/NETWORK
submenu** and labels screenshots for stages it never reached (`GT-21`); `mp-nav` reports two objects
exist. All three now carry a header saying what they are.

**Left open:** decide whether `mp-2p` gets its menu walk fixed, gets deleted as superseded by the
asserting-and-gated `mp-lobby-n`, or stays as a screenshot tool with honest stage names.

### 6. ~~Fix `scratch-capture`'s own defects~~ — **DONE** ✅
`HP-10`/`HP-11` fixed, plus two more found while fixing them: the readiness check was written from
`ci.sh`'s comment and omitted the 200 ms that makes it work, so it passed the squatter case it
existed for (`HP-13`); and the "interesting tail" filter matched every `gl.*` gauge, so it showed
**3 diagnostic lines out of 2714** and buried the rest (`HP-14`).

### 7. Gate the buffer instrument itself
`buffer_range_smoke` covers the upload *path*; nothing covers the *gauges*. The planned synthetic
oracle — `Lock(0,0)` → `gl.buf_waste_ratio == 1.0`, `Lock(0, n/2)` → `2.0` — is still unwritten.
Note the obstacle honestly: those gauges emit **once per second from `Present`**, so a one-frame
smoke would assert across an emission that never happened. It needs either a multi-second harness or
a test hook that drains the accumulators directly.

### 8. Un-quarantine the Options check box
Low severity — `touch-gadget-test` gates the same gadget via a touch tap and passes. **Instrument
first:** `TOGGLE_VIA=pointerevent` isolates native-CDP dispatch from in-page dispatch and says *which
side* regressed, before bisecting two repos against 2026-07-31. `GX_REQUIRE_CHECKBOX=1` going green
is the definition of fixed, and the quarantine block says to delete itself then.

## Needs a human, not an agent

- **One capture on Windows, one on Android.** Both platform claims in
  [`RESULTS-2026-08-07-frame-cost-and-platforms.md`](RESULTS-2026-08-07-frame-cost-and-platforms.md)
  are predictions, explicitly unmeasured — and the Android one predicted the buffer work would matter
  *more* there, which is now testable and much more interesting.
- **A second GPU vendor** for item 4.
- **The judgment questions.** Everything green is machine-verified. Audio, a real second player, T7's
  trustworthiness items, and whether the game *feels* right at the new frame rate.

## The one habit worth carrying

The most valuable finding of 2026-08-07 was not the 4.6×. It was **`IM-04`** — the second condition.
"There are wasted bytes" was true and would have justified the change on its own; "and the cost
actually scales with bytes" was what made the change *worth* anything, and it was nearly not asked,
because the first condition already felt like enough.

**When a hypothesis has more than one way to be useless, one measurement is not a test.**

And its corollary, learned twice more the same day: the follow-up measurement is what tells you a
result is two thirds the size the headline number claims (`AB-14`), and that a guard you just wrote
misses the exact string it exists to catch (`GT-15`).
