<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Next session plan — after the 2026-08-07 buffer-upload session

**Read first:** [`LESSONS-2026-08-07.md`](LESSONS-2026-08-07.md) (25 findings, indexed) and
[`OPEN-ITEMS.md`](OPEN-ITEMS.md), which stays the authority on *what* is open. This file is the
*ordering*. Supersedes [`NEXT-SESSION-2026-08-07.md`](NEXT-SESSION-2026-08-07.md), which is now
history.

**Carry the rule forward:** *instrument before testing a hypothesis*, and design the instrument so it
can **kill** the work behind it (`IM-01`…`IM-05`). It closed the 63%-of-frame item in one session and
it nearly caught a fix that would have been worthless (`IM-04`).

## Where things were left

- **`frame.client` 24.96 → 5.43 ms on ANGLE/OpenGL (40 → 184 fps)**, 8.69 → 5.74 on Vulkan.
  `GLBuffer::Unlock` now honours the locked range (`dx8wasm` `a17be3e`).
- **The two ANGLE backends converged to within 6%.** `AB-04` is largely dissolved.
- `dx8wasm/scripts/ci.sh` gained the dependency preflight (`HP-09` closed); both repos green and
  clean.
- **A behaviour-changing rendering fix landed with no automated cover.** That is item 1.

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

`GX_BUILD_DIR` is **not optional** (`HP-10`), and after any `git stash` cycle **rebuild before
measuring** (`HP-12`).

## Do these in order

### 1. Cover the sub-range upload path — it has none ⚠️
The highest-risk item on the list, because it is the only one where the current state could be
silently *wrong* rather than merely unknown. `ci.sh` is green and the determinism digest is
unchanged, but the 24 pixel smokes **lock whole buffers** and so exercise the untouched
`glBufferData` branch (`GT-09`).

Two pieces, in this order:

- **The synthetic oracle that was planned and not written** (`GT-11`). `Lock(0,0)` → `Unlock` must
  yield `gl.buf_waste_ratio == 1.0`; `Lock(0, n/2)` → `Unlock` must yield `2.0`. An instrument that
  is hard-coded or accidentally always-1.0 cannot produce both. Add a `runtime/test/` smoke that
  *drives a sub-range lock and reads back the buffer*, so the `glBufferSubData` branch is executed
  and its result checked, then gate it in `dx8wasm/scripts/ci.sh`.
- **A deterministic in-game pixel proof.** No two menu captures share a camera, because the shell map
  animates (`GT-10` — a matched attempt differed in 86% of pixels from the camera alone). Options,
  cheapest first: pin the shell map animation behind a debug flag; or drive a **replay**
  (`replay.crc_compared` is the honest oracle — see `HARNESS-TRAPS.md` §1) and compare frames.

*Why first: a rendering fix without rendering cover is the one thing here that can hurt a player.*

### 2. Correct `web/gl-backend.js` — it now tells players something false ⚠️
The banner says OpenGL "costs about **2×** the frame rate". Measured after the fix: **1.06×**
(`AB-16`). Re-measure on a second GPU vendor before rewording — the convergence is confirmed on
NVIDIA only, and the original finding was vendor-sensitive (Mesa behaved differently).

Consider whether the banner should exist at all now. If it stays, it needs a number that is
re-derived rather than remembered.

*Cheap, user-visible, and currently misinformation.*

### 3. Explain why `gl.draw_ms` doubled (`AB-14`)
0.96 → 1.99 ms on GL, 1.29 → 2.38 on Vulkan, with `gl.draws` up ~1.25×. The likely story — more scene
rendered per frame once un-bottlenecked — is *exactly* the kind of story that fits every symptom and
may still be false (`IM-01`).

**Instrument first:** `gl.draw_ms / gl.draws` is µs per draw call. If that is flat and only the count
rose, it is scene volume and there is nothing to fix. If per-draw cost rose, something regressed.
One number decides it, and it is already being emitted.

### 4. Re-measure where the frame goes now
The old breakdown is obsolete: buffer uploads were 63% and are now ~7% of a much smaller total.
`frame.client` is 5.43 ms while the measured GL terms sum to ~2.88 ms — **about half the frame is
still unaccounted for**. Do not guess at it; the accounted/unaccounted split is the measurement.

**Do NOT start batching or a WebGPU backend** — draws are still a small fraction, and both carry an
explicit do-not-start (`AB-05`, §0b, SDK roadmap Phase 5).

### 5. Run the three harnesses that have still never executed
`mp-2p`, `mp-nav`, `video-test`. Ungated by decision (`GT-04`), but "not gated" was recorded as the
*reason*, not as evidence they work. `scratch-capture` — the fourth — ran on 2026-08-07 and works
(with `GX_BUILD_DIR`); expect the others to have similar undocumented preconditions.

### 6. Fix `scratch-capture`'s own defects (`HP-10`, `HP-11`)
Its usage comment omits `GX_BUILD_DIR`, and its full console log goes to a hardcoded
`/tmp/gx-console.log` while stdout carries only `interesting.slice(-40)` — which silently truncated
telemetry analysis to 3 windows out of 65. Both are ten-minute fixes in the file that is now the
project's main measurement rig.

### 7. Un-quarantine the Options check box
Unchanged from the previous plan and still low severity — `touch-gadget-test` gates the same gadget
via a touch tap and passes. **Instrument first:** `TOGGLE_VIA=pointerevent` isolates native-CDP
dispatch from in-page dispatch and says *which side* regressed, before bisecting two repos against
2026-07-31. `GX_REQUIRE_CHECKBOX=1` going green is the definition of fixed.

### 8. ~~Favicon / PWA~~ — **already done** (`0f` ✅)
Closed by `be4e9c3` ("installable PWA — manifest, 512px icon, relative URLs that survive both
builds"), which landed concurrently with the 08-07 buffer work. Nothing to do; listed only so it is
not picked up again from the older plan.

## Needs a human, not an agent

- **One capture on Windows, one on Android.** Both platform claims in
  [`RESULTS-2026-08-07-frame-cost-and-platforms.md`](RESULTS-2026-08-07-frame-cost-and-platforms.md)
  are predictions, explicitly unmeasured — and the Android one predicted the buffer work would matter
  *more* there, which is now testable and much more interesting.
- **A second GPU vendor** for the backend-convergence claim in item 2.
- **The judgment questions.** Everything green is machine-verified. Audio, a real second player, T7's
  trustworthiness items, and whether the game *feels* right at the new frame rate.

## The one habit worth carrying

The most valuable finding of 2026-08-07 was not the 4.6×. It was **`IM-04`** — the second condition.
"There are wasted bytes" was true and would have justified the change on its own; "and the cost
actually scales with bytes" was what made the change *worth* anything, and it was nearly not asked,
because the first condition already felt like enough.

**When a hypothesis has more than one way to be useless, one measurement is not a test.**
