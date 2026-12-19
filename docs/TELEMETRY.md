<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Telemetry: getting numbers and diagnostics out of a wasm build

## Why this exists

The wasm build runs under Emscripten with `-sPROXY_TO_PTHREAD=1`: the engine's `main()`
executes on a Web Worker, not the page's own JS thread. `fprintf(stderr, ...)` from that
worker never reaches the browser console — every diagnostic the engine already writes
(replay CRC mismatches, map-load failures, unhandled D3D8 tokens) is invisible in a normal
capture. The workaround used while debugging individual issues, `MAIN_THREAD_EM_ASM` at
each call site, works but costs a cross-thread proxy call per invocation, which is not
viable for anything emitted per frame.

The telemetry spine (`dx8wasm/runtime/include/dx8wasm/telemetry.h`,
`dx8wasm/runtime/telemetry/telemetry.cpp`) exists to fix that generally:

- Producers (`dx8wasm_tel_log`, `dx8wasm_tel_counter`, `dx8wasm_tel_span`) append
  fixed-size records to a lock-free, single-consumer/multi-producer ring. They never
  block, never allocate, and never call into JS — safe to call from any thread, including
  hot per-frame paths.
- A single consumer, `dx8wasm_tel_pump()`, is called every frame from the platform seam's
  `present()` (the one function that runs every frame on the thread owning the GL
  context — see `engine/GeneralsX/cmake/dx8.cmake`'s generated
  `dx8wasm_platform_seam.cpp`). It self-rate-limits to one flush per
  `DX8WASM_TEL_FLUSH_MS` (1000ms) and drains the ring into NDJSON, handed to the page via
  `window.gxTelemetry(text)` (falls back to `stdout` if that function does not exist).
- The ring holds `DX8WASM_TEL_CAPACITY` = 1024 records. A full ring drops the newest
  record and bumps a dropped-count rather than blocking or growing — bounded memory and
  never perturbing the frame time being measured matter more here than completeness.

## The NDJSON record shape

One JSON object per line, no envelope:

```
{"seq":123,"k":"span","n":"frame.logic","ms":2.7}
{"seq":124,"k":"counter","n":"d3d8.unhandled.rstate.00000024","v":1}
{"seq":125,"k":"log","n":"replay.crc_mismatch","d":"frame 4021 expected=... got=..."}
{"seq":126,"k":"gauge","n":"logic.frame","v":4021}
```

- `seq` — a monotonically increasing sequence number, assigned only once a record is
  actually written to the drain buffer (not on drop), so gaps in `seq` mean drops, not
  reordering.
- `k` — `"span"` (timed region, `ms`), `"counter"` (a delta `v`, summed by the reducer),
  `"gauge"` (a sampled absolute value `v`, kept as an ordered series and **not** summed),
  or `"log"` (free-text `d`etail).
  Gauges serialise with full double precision (`%.17g`) where spans use `%g`; 6
  significant digits is ample for a millisecond duration but would render a frame number
  of `1234567` as `1.23457e+06`, which parses back as `1234570`.
- `n` — a stable dotted key. This is what a consumer groups/aggregates on.

## Keys emitted today

- `frame.logic` — wall-clock time of `TheGameLogic->UPDATE()` per engine frame, in ms.
  Two call sites in `GameEngine::update()` (the `-stress` isolated-sim-time path and the
  normal path — exactly one runs per frame; see below).
- `frame.client` — wall-clock time of `TheGameClient->UPDATE()` per engine frame, in ms.
- `logic.frame` — a **gauge**: `TheGameLogic->getFrame()`, sampled once per logic update
  right after the update that advanced it (one call site, deliberately outside the
  `-stress`/normal branch so the two paths cannot diverge). `m_frame` only ever advances
  during play, so **a backwards step in this series is proof that the simulation state was
  replaced by an earlier one** — which in normal play only a saved-game restore does, and
  the value it resumes at says which state (a fresh game resumes near 0, a restore near
  the saved frame). This is the signal that lets `web-runtime/save-load-test.mjs` claim
  "the simulation clock was restored to the saved frame" rather than only "a load ran";
  the filesystem oracle cannot tell those apart, because the engine writes
  `Save/<map>.map` for a plain map load too. Read it from record *contents*, never from
  record arrival times — see "Timing observables lie" below.
- `d3d8.unhandled.<kind>.<hex>` — one counter per distinct unhandled D3D8 render-state /
  texture-stage-state / etc. token the engine asked for that the wasm backend does not
  implement. `<kind>` identifies the call family, `<hex>` the token value.
- `replay.crc_mismatch` — logged when a replay's per-frame CRC does not match what was
  recorded, with the frame number and the two CRCs in `d`.
- `tel.dropped` — emitted by `dx8wasm_tel_pump()` itself: the number of ring records lost
  to overflow since the last flush, appended as a delta per flush and suppressed when
  that delta is zero. Presence is the failure signal (records were lost between this
  flush and the last); absence is healthy but ambiguous — it also matches "no producer
  ran at all" (see "Known gaps" below).
- `replay.crc_compared` — a counter emitted at the replay CRC comparator call site itself,
  incremented once per frame the comparator actually runs. Its presence is positive proof
  that playback comparison executed, unlike `frame.logic`, which also ticks on the
  shell/menu map and so does not by itself prove playback ran. This is what closes a gate
  hole where a boot that never entered playback could pass a "zero mismatches" check
  vacuously — the fix is to require `replay.crc_compared > 0` alongside
  `replay.crc_mismatch` being absent.

Frame spans are the only keys guaranteed to appear in *every* capture that reaches the
in-game state, because they are emitted unconditionally once per frame — unlike the
D3D8-unhandled counters, which depend on which tokens a given scene actually exercises,
`replay.crc_mismatch`, which depends on a mismatch happening at all, `tel.dropped`, which
depends on the ring having overflowed, or `replay.crc_compared`, which only appears once
playback comparison actually runs.

## The live-tab one-command capture (`gxPlatformCapture`)

For a human at a real machine (the Windows/Android runs in `OPEN-ITEMS.md` section 0d, recipe
in `MANUAL-TESTS.md` T9), `web/platform-capture.js` defines `gxPlatformCapture()`: run
`await gxPlatformCapture()` in DevTools during a skirmish and it summarizes a sampled window
of `window.gxTelemetryBuffer` plus `window.__gxGL`, the About-panel build stamp and the
browser/OS fields into one pasteable block. It encodes the rules in this file: fps from the
`client.frames` gauge (never `1000/frame.client`), boot spans skipped, and `tel.dropped > 0`
(or no spans) reported as INVALID rather than quoted. `web-runtime/platform-capture-test.mjs`
pins it against fixtures with known answers; the NDJSON route below remains the harness path.

## How to read a capture

`scripts/cap-shot.mjs` collects the page's console log over the capture window and splits
lines prefixed `[gxotel] ` into `<out>.otel.ndjson` (stripping the prefix). Feed that file
to the reducer in the sibling `dx8wasm` repo:

```js
import { reduce, writeOtel } from '../dx8wasm/web-runtime/otel/ndjson-to-otel.mjs';
import { readFileSync } from 'node:fs';

const lines = readFileSync('/tmp/frames.otel.ndjson', 'utf8').split('\n');
const r = reduce(lines);
console.log(r.summary);   // { "frame.logic": { count, total, max, mean }, ... }
console.log(r.counters);  // { "d3d8.unhandled.rstate.00000024": 7, ... }
```

`reduce()` returns `{ spans, counters, logs, gauges, malformed, summary, gaugeSummary }`.
`gaugeSummary` is per-`n` `{ count, first, last, min, max, decreases, maxDecrease }` —
`decreases` counts backwards steps in the sample series and is the reason the gauge kind
exists (see `logic.frame` above); it is the one statistic here that depends on the input
lines being in producer order, which is what the ring emits and what a capture appends.
`summary` is per-`n`
`{ count, total, max, mean }` for span keys — this is what the performance work reads to
track `frame.logic`/`frame.client` regressions over time. `writeOtel(lines, filePath)`
additionally emits one OpenTelemetry-shaped span per timed record under a single
synthetic trace, file-based (no collector needed to get a readable trace).

## Adding a new key

Pick a stable dotted name (`area.thing` or `area.thing.<variant>`), then call the matching
producer at the point of interest:

- Something that happens and matters as a count → `dx8wasm_tel_counter(name, delta)`.
- A value that is **sampled** rather than accumulated (a frame number, a heap size, a unit
  count) → `dx8wasm_tel_gauge(name, value)`, and in engine code the `GX_TEL_GAUGE` macro in
  `GameEngine.cpp`. Do not reach for a counter here: the reducer sums counters by key, so an
  absolute value fed to one produces a triangular number. Do not reach for a span either —
  its summary is count/total/max/mean, statistics that say nothing about how consecutive
  samples compare, which is usually the whole point of a sampled value.
- Something with a free-text detail (a path, an error string) → `dx8wasm_tel_log(name, detail)`.
- A timed region → wrap it and call `dx8wasm_tel_span(name, ms)`. In engine code under
  `__EMSCRIPTEN__`, follow the pattern in `GameEngine.cpp`:

  ```cpp
  #ifdef __EMSCRIPTEN__
  #define GX_TEL_SPAN_BEGIN() const double gx_t0 = emscripten_get_now()
  #define GX_TEL_SPAN_END(name) dx8wasm_tel_span(name, emscripten_get_now() - gx_t0)
  #else
  #define GX_TEL_SPAN_BEGIN() do {} while (0)
  #define GX_TEL_SPAN_END(name) do {} while (0)
  #endif
  ```

  Each use needs its own `{ }` scope, since the macro declares a local (`gx_t0`).

Before trusting a new key's numbers, do the arithmetic against the ring: capacity is 1024
records, drained once a second. A key emitted `N` times per frame at 60 FPS costs `60*N`
records/second against that 1024/second budget — comfortable up to a few hundred
records/second, tight beyond that. `dx8wasm_tel_dropped()` is the ground truth if it ever
stops fitting.

## The rule: a non-zero drop count invalidates the measurement

`dx8wasm_tel_dropped()` returns the number of records lost to a full ring since process
start. **Non-zero means the telemetry itself lost data for that run — the resulting
counts/means/maxes are missing an unknown amount and must be treated as invalid, not
merely "a bit lossy".** Rerun rather than trying to correct for it.

## Timing observables lie; record contents do not

This stream reaches a Node-side harness through four buffers: the ring, the 1 Hz pump
flush, the Web Worker boundary, and CDP console events (which batch). **Nothing about
*when* a record arrives on the Node side is evidence about when the engine produced it.**

That is not a theoretical caveat. Proving "a saved game was restored" was attempted three
times through timing observables and failed three different ways — a long `frame.logic`
span (wrong shape: a restore is a blocking load with *no* logic frames, not one slow
frame), an inferred pause (refuted by the counters), and a gap in record *arrival*
(defeated by batching — it passed one run and failed the two before it, which as a gate is
worse than an honest failure, because it would have gone green and flaked later). The
fourth attempt read a filesystem artifact and worked. `logic.frame` works for the same
reason: batching distorts arrival times but cannot alter a record's **value**.

So when writing a gate: assert on what a record *says*, not on when it showed up, and poll
to a deadline rather than sampling once — the value is trustworthy, its arrival is up to a
flush interval late. The full narrative is in `docs/HARNESS-TRAPS.md` §1.

## Known gaps

1. **Absence of `tel.dropped` is ambiguous.** `dx8wasm_tel_pump()` now publishes
   `tel.dropped` as a delta-per-flush counter record, suppressed when the delta is zero
   (see "Status as observed" below), so a capture *can* assert "drops were zero" from the
   NDJSON alone — a non-zero `tel.dropped` is unambiguous proof of loss. But its absence
   is not by itself proof of health: it also means "no drops", but it is indistinguishable
   from "the producer/pump never ran at all" unless corroborated by other records (e.g.
   `frame.logic`) arriving in the same capture.
2. **The coverage layer's final tally can go unflushed.** The D3D8-unhandled-token
   coverage counters (`runtime/coverage/coverage.cpp`) flush on their own schedule; if
   token traffic stops before the next flush and nothing calls
   `dx8wasm_get_coverage()` afterward, the last partial tally sits unflushed and never
   reaches the NDJSON. A capture that ends abruptly (page closed, harness killed) can
   under-report unhandled-token counts for that reason — it is not evidence that no more
   tokens were hit.

## Status as observed in this capture (2026-07-31)

**Fixed, and verified end-to-end on a real GPU.** The pipeline previously delivered
nothing: zero `[gxotel] ` lines and zero `window.gxTelemetry` calls over 30 seconds of
live in-game play, even though `frame.logic`/`frame.client` were demonstrably being
produced every frame. Root cause was in `dx8wasm_tel_pump()`'s rate limit, not in the
ring and not in the engine instrumentation:

`now_ms()` computed `(uint32_t)emscripten_get_now()`. Under `-pthread` — which every
build that uses this ring is, because `PROXY_TO_PTHREAD` is the reason the ring exists —
Emscripten defines `emscripten_get_now()` as `performance.timeOrigin + performance.now()`
so that all pthreads share one time base. That is a Unix-epoch millisecond value of about
1.7e12, which does not fit in `uint32_t`, and wasm's non-trapping `fptoui` **saturates**
rather than wrapping. Every call therefore returned `0xFFFFFFFF`. The first `pump()` set
`g_lastFlushMs = 0xFFFFFFFF`; on every later frame `t - g_lastFlushMs == 0 < FLUSH_MS`, so
the pump early-returned forever. The one flush that did happen was the very first frame,
long before any producer had run, so it drained 0 bytes and never even called
`gxTelemetry`. Nothing about the failure was visible from inside: the ring worked, the
producers worked, the seam called the pump every frame, and the gate was simply always
shut.

`runtime/test/telemetry_smoke.cpp` could not have caught this, and still cannot — but not
for the reason it is tempting to give. The smoke targets do not link `-pthread`
(`CMakeLists.txt:10`, `DX8_WEBGL_LINK`, and no smoke target adds it), and the
`timeOrigin` variant of `emscripten_get_now()` is selected by that link-time setting. In
a smoke build the function is plain `performance.now()` — small, in range, harmless. The
built artifacts show the split directly: `d3d8_smoke.js` contains
`_emscripten_get_now=()=>performance.now()` while `GeneralsXZH.js` contains
`_emscripten_get_now=()=>performance.timeOrigin+performance.now()`. So **the buggy code
could not have misbehaved in a smoke build at all**, and a "produce, pump, wait past
`FLUSH_MS`, pump again" test would have passed before the fix. `telemetry_smoke` also
never calls `dx8wasm_tel_pump()` — it imports neither clock, because the pump is
dead-stripped from it — so the ring is tested and the thing that decides whether the ring
is ever read is not. Both gaps are real; only the second one is the one usually noticed.

The real gap is the pthread/no-pthread split in clock semantics between the SDK's smoke
targets and the engine link. A meaningful pump regression test must link `-pthread`, and
that needs a second `-pthread` copy of the backend static library (wasm-ld will not mix
atomics-emitting objects into a non-`--shared-memory` link), `-sPROXY_TO_PTHREAD` to match
the engine topology, COOP/COEP headers from the smoke server so `SharedArrayBuffer` is
available, and a widening of the suite's four-value `report_pixel` result contract. That
is its own task, not a footnote to this one. What guards the defect today instead is
`scripts/check.sh` guardrail 4, which rejects any 32-bit cast of `emscripten_get_now()` in
tracked sources — the right layer for a bug whose visibility depends on link flags. It was
verified to fail on the real pre-fix lines, not just to pass on the fixed ones.

Two further delivery-loss mechanisms are open and do **not** register in
`dx8wasm_tel_dropped()`: the pump stamps its clock and returns even when the drain yields
0, and `dx8wasm_tel_drain` stops at the buffer edge and leaves the remainder queued
(16 KB per flush). A sustained burst above ~16 KB/s is therefore delivered one buffer per
second while producers keep running, and only overflow past the ring becomes a counted
drop. This capture's contiguous `seq` shows it did not bite here. Together with the
unsurfaced drop count, it is why a gate asserting zero records of some key must also
assert `dropped == 0`.

The fix is `(uint64_t)emscripten_performance_now()` — still `performance.now()`,
thread-relative, but widened to 64 bits so the saturating cast can never recur, rather than
merely deferring it past the ~49-day fuse a `uint32_t` cast would still hit.
The rate limit only ever compares this clock against itself on
the single consumer thread, so a per-thread origin is all it needs. The same one-line
defect was present in `runtime/coverage/coverage.cpp`'s own `now_ms()`, silently disabling
that file's time-based tally flush, and is fixed by widening the same call to `uint64_t`
instead — that cursor is stamped from any thread via `dx8wasm_get_coverage()`, so it needs
`emscripten_get_now()`'s shared time base, not a per-thread one.

Verification capture (Release, `CAPGPU=1`, real AMD GPU via system Chrome,
`crossOriginIsolated: true`, in-game skirmish on Alpine Assault at 60 FPS, clock 00:01:53):

| key | count | mean | max |
|---|---|---|---|
| `frame.client` | 6748 | 7.454 ms | 98.825 ms |
| `frame.logic` | 3376 | 1.203 ms | 1675.650 ms |

10360 records total, `seq` contiguous 0..10359 (no gap in the delivered stream). Coverage
`d3d8.unhandled.*` counters now arrive as well, for the same reason. The `frame.logic`
maximum is a single map-load/first-frame outlier, not steady-state.

The honesty gap this used to leave open is now closed: `dx8wasm_tel_pump()` publishes
`tel.dropped` as a counter record (a delta per flush, suppressed when the delta is zero),
so a ring overflow is no longer silent — it shows up in the NDJSON as a non-zero
`tel.dropped` value. Anything that treats these counts as complete — in particular a gate
asserting *zero* records of some key — must assert `tel.dropped == 0` (or that it never
appears) to distinguish "did not happen" from "was dropped"; that is exactly the gap
"Known gaps" item 1 above describes now that publishing exists but absence still can't
prove the pump ran.
