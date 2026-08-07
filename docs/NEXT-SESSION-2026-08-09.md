<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Next session plan — after the 2026-08-08 GPU-frame-time session

**Read first:** [`LESSONS-2026-08-08.md`](LESSONS-2026-08-08.md) (the day's full index),
[`RESULTS-2026-08-08-gpu-frame-time.md`](RESULTS-2026-08-08-gpu-frame-time.md), and
[`OPEN-ITEMS.md`](OPEN-ITEMS.md), which stays the authority on *what* is open. This file is the
*ordering*. Supersedes [`NEXT-SESSION-2026-08-08.md`](NEXT-SESSION-2026-08-08.md), which is history —
every agent-doable item in it was closed on 2026-08-08.

**Carry two rules forward.** *Instrument before testing a hypothesis* (it dissolved the last
performance question in one capture, `IM-20`), and the new one: **record the environment's moving
parts — `google-chrome --version` above all — in every measurement record** (`IM-19`). Two
anomalies crossed the 08-07/08-08 day boundary (uncapped 88 → ~200 fps; the check-box regression
vanishing) and both are stuck as correlations forever because nobody wrote the browser version down.

## Where things were left

- **No open performance question remains on this rig.** Uncapped ~200 fps, engine-CPU-bound (67%),
  GPU loafing at 21–46% (`AB-30`…`AB-32`). `gl.gpu_ms` is a standing gauge in every capture.
- The buffer gauges are **gated and mutation-tested** (`dx8wasm` `ebbeb69`).
- The check-box assertion is **unconditional again**; root cause of its one-day failure never found.
- `mp-2p` deleted; `mp-lobby-n` is the multiplayer verifier everywhere the docs point.
- Both repos green and clean; CI_HEAVY re-run at session close.

## Do these in order

> **Update, later the same day (2026-08-08):** items 1–3 were closed in the continuation of the
> same session that wrote this plan (`27e7c2e`, `9ead103`, `cb6af2a` — see OPEN-ITEMS for each),
> and item 4's measurement mode was built into `mp-lobby-n.mjs` (`THROTTLE=<rate>`). Only item
> 4's *verdict* and the human-only list below remain.

### 1. ~~Assert an upper bound on `frame.client` in CI_HEAVY (§0i)~~ — **DONE** ✅
The only remaining hole from `GT-23`: the waste ratio is gated, but a change could still take the
frame from 5.4 ms back to 25 ms with every gate green. It does not need to be tight — one that
catches an order of magnitude beats none. It can ride the pixel-proof capture the way `perf-guard`
does. Gate the hardware-independent number where possible; a loose time bound is acceptable here
because CI_HEAVY only runs on known hardware anyway (`GT-24` discusses the trade).

### 2. ~~The replay menu UI harness (§1, fully specified)~~ — **DONE** ✅
The expensive analysis is already done — `SESSION-RECORD-2026-08.md` §4 has the control flow,
the oracle (`replay.crc_compared`), the coordinates, and the four dialog dead-ends. Read
`HARNESS-TRAPS.md` §1 first. This is the last untested UI surface an agent can drive.

### 3. ~~Fix `replay-determinism-test.mjs`'s out-of-repo import (§0c)~~ — **DONE** ✅
It imports `../../dx8wasm/web-runtime/otel/ndjson-to-otel.mjs` — the `HP-05` class, surviving only
because a sibling checkout sits at the right depth. Vendor it, submodule it, or make it a soft
dependency.

### 4. ~~Measure the multiplayer logic-rate coupling (§0h)~~ — **DONE: coupling CONFIRMED ~1:1** ✅
`getMinimumFps()` says the slowest player sets everyone's simulation rate — read from source,
never measured. `mp-lobby-n` already drives a live match and asserts lockstep spread; add a
handicapped instance (`GX_CHROME_FLAGS` can now throttle one side cleanly) and check whether the
*other* instance's `logic.frame` rate drops to match.

## Needs a human, not an agent

Unchanged from the last plan, still true:
- **A second GPU vendor** for the banner rule (§0g) — the one reason the banner survives.
- **One capture on Windows, one on Android** (§0d) — both platform claims are still predictions.
- **The judgment questions** — audio in a live tab, and whether the game *feels* right at the new
  frame rate.
- **A real second player is NOT verified** — and this is a verification gap, not a judgment
  question (corrected 2026-08-08, user). Every piece of multiplayer evidence is machine-driven
  headless instances on ONE machine (`mp-lobby-n`). No match with a second human on a second
  machine over a real network has ever been run. [`MANUAL-TESTS.md`](MANUAL-TESTS.md) — start
  with the secure-context trap.

## The habit worth keeping from 2026-08-08

An instrument built to *attribute* a number may instead *falsify* it. That is the instrument
succeeding (`IM-20`) — but only if the decision rule was written before the capture (`IM-03`), and
only if the rig is recorded well enough that the contradiction is trustworthy (`IM-19`). The
88-vs-200 discrepancy could not be resolved backward precisely because yesterday's rig lived in a
hand-edited file that was never committed; today's lives in its command lines.
