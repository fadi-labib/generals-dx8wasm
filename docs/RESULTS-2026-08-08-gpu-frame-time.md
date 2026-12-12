<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Results 2026-08-08 — GPU frame time, and the question that dissolved when measured

**The plan's item 3b asked: what is the 7.56 ms outside the engine?** The answer is that the
7.56 ms does not exist on this rig today. Building the instrument that was supposed to attribute
it instead falsified its premise: the uncapped frame rate is **~200 fps, not 88**, the
out-of-engine gap is **~1.7 ms, not 7.56**, and the engine's CPU work is now **two thirds** of the
uncapped frame — the exact inverse of `AB-24`'s headline. The port is **not GPU-bound uncapped**,
by direct measurement on the GPU itself.

Everything here ran on the 2026-08-07 rig: RTX 4080 SUPER (driver 580.167.08), headless Chrome
**151.0.7922.75** via `scripts/cdp-session.mjs` (`CAPGPU=1`, ANGLE/GL), Release engine, menu scene,
70 s captures. Chrome's version is stated because it turned out to be the variable yesterday's
records lost — see "What did not reproduce".

## The instrument: `gl.gpu_ms` — GPU execution time per frame

The CPU-side `gl.*` gauges time the API *call*, not the GPU work it queues, so GPU execution
necessarily landed in the unexplained out-of-engine gap alongside compositing and rAF scheduling —
three candidates nothing had ever separated (`AB-24`).

`EXT_disjoint_timer_query_webgl2` separates the first from the other two: a timer query begun
right after present N and ended right after present N+1 brackets every GL command of frame N+1,
swap included, so `gl.gpu_ms` is GPU execution of **our** commands only. Compositing is the
browser drawing the canvas into the page and is deliberately outside the bracket.

Method notes, in the order the method demanded them:

- **Probed before designed-around** (`AB-18`'s rule): the extension is present *and functional* on
  ANGLE/GL and ANGLE/Vulkan on this rig — a 200-draw workload returned 52–56 µs with the result
  available within 10 ms. Probe: this session's scratchpad `timer-query-probe.mjs`.
- **An emscripten trap found by the probe:** the `gl*EXT` query entry points (`glGenQueriesEXT`,
  `glBeginQueryEXT`…) call `createQueryEXT()`/`beginQueryEXT()`, which exist only on the WebGL1
  extension object. On a WebGL2 context the **core ES3 query API** must be used with the EXT
  enum; only the 64-bit result read goes through `glGetQueryObjectui64vEXT`, whose WebGL2 branch
  correctly calls `getQueryParameter`. Verified in `emsdk/.../src/lib/libwebgl.js` before writing
  a line of C++.
- **Decision rule fixed before the first capture** (`IM-03`), written into the code comment in
  `dx8wasm` `runtime/d3d8webgl/device.cpp` (commit `728ee05`), with thresholds against the then-
  believed 7.56 ms gap.
- **Self-validating denominator** (`IM-05`/`IM-12`): `gl.gpu_frames` counts harvested samples and
  reads exactly zero if the plumbing breaks. Measured, it matched `client.frames` to two decimals
  in every window (59.27 vs 59.27 capped; 199.07 vs 198.84, 202.03 vs 202.03 uncapped), with
  `gl.gpu_disjoint` and `gl.gpu_unmeasured` at zero throughout. Ring of 8 queries, harvested
  oldest-first, never blocking.

## What it measured

| | capped (rAF 60) | uncapped, run 1 | uncapped, run 2 |
|---|---|---|---|
| fps (from `client.frames`) | 59.3 | 198.8 | 202.0 |
| frame period | 16.87 ms | 5.03 ms | 4.95 ms |
| **`gl.gpu_ms`** (mean) | **8.67** | **2.05** | **2.02** |
| `frame.client` (mean / p50) | 6.14 / 5.74 | 2.87 / 2.62 | 2.87 / 2.65 |
| `frame.logic` (mean) | 0.92 | 0.45 | 0.45 |
| `gl.present_ms` | 0.15 | 0.032 | — |
| `gl.draw_ms` | 2.24 | 1.04 | — |
| GPU clocks / util during run | (idle before: P8, 210 MHz) | — | P3–P5, 915–1350 MHz, 21–46 % |

Uncapped flags: `GX_CHROME_FLAGS="--disable-gpu-vsync --disable-frame-rate-limit"`, via the new
env passthrough in `cdp-session.mjs` (this session; previously these runs required hand-editing a
shared launcher, which is presumably why yesterday's rig went unrecorded).

## Findings

**1. The port is not GPU-bound uncapped — measured on the GPU, not inferred.** GPU execution is
2.0 ms of a ~5.0 ms frame, and utilization never exceeded 46 %. The 2026-08-06 tension ("would
GPU-bound not contradict the 4080 idling at P8?") is resolved in the other direction: the GPU is
loafing even while uncapped.

**2. The engine-CPU share of the uncapped frame INVERTED.** `AB-24` measured engine work at 33.5 %
of the uncapped frame and concluded "the port is not limited by engine CPU work". Today:
client 2.87 + logic 0.45 + present 0.03 = **3.35 ms of a 5.03 ms frame — 67 %**. The out-of-engine
residual is ~1.7 ms of scheduling/compositing. At 60 Hz nothing changes (the frame is still
cap-bound at 23–30 % budget); on a high-refresh display the demoted scene-work breakdown (`IM-16`)
would now be the *first* item, not the last — its ceiling is `1000/2.16 ms ≈ 460 fps` if client
work vanished entirely.

**3. Idle clocks inflate GPU-side numbers 4×.** The *same scene* costs 8.67 ms of GPU time capped
and 2.02 ms uncapped: at 60 fps the GPU parks at low P-states and executes slowly; uncapped work
keeps clocks up. `gl.draw_ms` halving uncapped (2.24 → 1.04) is the same mechanism seen from the
CPU side. Any future comparison of GPU-side numbers between runs must compare like-for-like frame
rates or state the P-state, or it will report a 4× "regression" that is actually a power policy.

**4. `gl.gpu_ms` is a standing gauge in every capture now** — emitted only when the extension
probes supported (SwiftShader lacks it: probed at runtime, disabled cleanly), so absence means
"unsupported context", never "zero GPU cost".

## What did NOT reproduce — stated as its own result

**Yesterday's uncapped 88 fps.** `AB-23`/`AB-24` rested on one uncapped measurement: 88 fps median,
92.4 mean, frame 11.36 ms, 7.56 ms unexplained, "~120 fps as a hard ceiling". Today, the same
flags on the same machine and scene give **199–202 fps sustained** across two runs — the "hard
ceiling" is exceeded by 65 %. Two candidate explanations, **neither testable backward**:

- **Chrome updated underneath the project.** Today it is 151.0.7922.75; yesterday's version was
  not recorded anywhere. The same day boundary also saw the quarantined check-box regression
  vanish (see below) — two independent behaviour shifts across one day on one machine both point
  at the browser, and neither is proven.
- **Yesterday's rig was never recorded.** `cdp-session.mjs` had no flag passthrough on 08-07, so
  that run required a hand-edited launcher or a bare `google-chrome` invocation — nothing in the
  docs says which, so its exact configuration (headed? which backend? what else ran concurrently?)
  is unrecoverable.

What survives of yesterday's conclusions: **`AB-23`'s mechanism stands and is strengthened** —
removing the browser cap raises the rate (now 60 → ~200), so the cap is rAF, not the engine's
`FramePacer`. **`AB-24`'s arithmetic is dead**: the 7.56 ms, the 33.5 %, and the 120 fps ceiling
were all derived from the 88, and none of them describes this machine today.

The lesson already had a number: `IM-15`, "a derived quantity can be wrong while both its inputs
are right". This is its sharper cousin — **a derived conclusion inherits the shelf life of its
weakest measurement, and a measurement whose rig went unrecorded has no shelf life at all.**

## The check-box quarantine lifted the same way

`options-roundtrip-test.mjs`'s check-box assertion — quarantined 2026-08-07 as a regression after
passing on 07-31 — **passed 4/4 runs today** (1 unflagged + 3 with `GX_REQUIRE_CHECKBOX=1`, the
quarantine's own restore condition). The root cause of the 08-07 failure was **never established**;
the defect stopped existing before it could be bisected. Per the quarantine block's instruction it
deleted itself and the assertion is unconditional again, with the history and the
record-the-Chrome-version instruction written into the assertion message. `TOGGLE_VIA` (the
event-shape A/B rig) remains for the next input investigation.

## Also closed this session

- **The buffer gauges are gated** (`GT-11` closed): `dx8wasm` `runtime/test/buffer_gauge_smoke.cpp`
  (commit `ebbeb69`) drains a real once-per-second emission in-process and asserts
  `gl.buf_waste_ratio` reads exactly **1.0** for a correct whole+sub-range window and exactly
  **2.0** for a fresh buffer whose first lock is a sub-range — the latter pinned by the
  first-upload-is-whole-buffer *correctness* rule (`AB-13`), so the "gauge can report waste" half
  cannot rot into vacuity. **Mutation-tested** (`GT-13`): forcing whole-buffer respecification
  fails it at exactly 4/3 while `buffer_range_smoke` stays green — pixel-identical output is
  precisely why the pixel smoke could never gate this.
- **`mp-2p.mjs` deleted** as superseded (`GT-20`/`GT-21`): zero assertions, stuck at the
  ONLINE/NETWORK submenu, screenshots named for stages it never reached — while `mp-lobby-n.mjs`
  asserts the same chain, screenshots every *asserted* stage, and is gated. `MULTIPLAYER.md` no
  longer cites the viewer as the verifier. `video-test` and `mp-nav` stay, honestly labelled.
- **`GX_CHROME_FLAGS`** passthrough in `cdp-session.mjs`, so uncapped and Vulkan runs are one env
  var instead of a hand-edit of a shared launcher — which is how this session's rig, unlike
  yesterday's, is reproducible from its command lines.

## Lessons (continuing the 2026-08-07 index)

> The full day's index — including the afternoon continuation that closed the remaining backlog
> (`AB-33`, `IM-21`/`IM-22`, `GT-26`…`GT-28`, `HP-15`/`HP-16`) — is
> [`LESSONS-2026-08-08.md`](LESSONS-2026-08-08.md). The table below is the morning's subset.

| ID | Lesson |
|---|---|
| **AB-30** | **The uncapped capability is ~200 fps, not 88, and the "120 fps hard ceiling" is falsified.** A derived conclusion inherits the shelf life of its weakest measurement; a measurement whose rig went unrecorded has no shelf life at all. `AB-23`'s mechanism (the cap is rAF) survives and is strengthened; `AB-24`'s arithmetic does not. |
| **AB-31** | **The port is not GPU-bound uncapped** — GPU execution 2.0 ms of a 5.0 ms frame at 21–46 % utilization, measured by timer query on the GPU itself. Engine CPU is 67 % of the uncapped frame, the inverse of `AB-24`'s 33.5 %. |
| **AB-32** | **Idle clocks inflate GPU-side timings 4×.** 8.67 ms capped vs 2.02 ms uncapped for the same scene is P-state policy, not workload. Compare GPU numbers only at like frame rates, or state the P-state. |
| **IM-19** | **Record the environment's moving parts — browser version above all — in the measurement record itself.** Two independent anomalies (88→200 fps, the check-box regression) appeared/vanished across one day; the one variable that plausibly changed, Chrome's version, was recorded in neither yesterday's rig nor the failure record, so both stay correlations forever. |
| **IM-20** | **An instrument built to attribute a number can instead falsify it — let it.** The GPU timer was designed to split 7.56 ms three ways; its first capture showed the 7.56 ms did not exist. That is the instrument succeeding, not failing (`IM-02`'s kill-switch principle applied to a *question* rather than a fix). |
| **GT-25** | **A quarantine with a written restore condition executes itself.** The check-box block said "4/4 with the flag = fixed, then delete me"; today that condition was met mechanically, no judgment call needed. Quarantines without a restore condition rot into permanent skips (`GT-04`). |

## Where this leaves the port

At 60 Hz: unchanged — cap-bound, 23–30 % of frame budget used, nothing worth optimizing.
Uncapped/high-refresh: ~200 fps capability, engine-CPU-bound (67 %), GPU loafing. The only
engine-side lever left is the client frame (2.87 ms), whose breakdown was demoted at 60 Hz
(`IM-16`) and stays demoted until a high-refresh target actually exists. The out-of-engine
residual is ~1.7 ms of browser scheduling/compositing, unaddressable from the engine.

No open performance question remains on this rig.
