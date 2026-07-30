<!-- SPDX-License-Identifier: GPL-3.0-only -->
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
{"seq":124,"k":"counter","n":"d3d8.unhandled.render_state.36","v":1}
{"seq":125,"k":"log","n":"replay.crc_mismatch","d":"frame 4021 expected=... got=..."}
```

- `seq` — a monotonically increasing sequence number, assigned only once a record is
  actually written to the drain buffer (not on drop), so gaps in `seq` mean drops, not
  reordering.
- `k` — `"span"` (timed region, `ms`), `"counter"` (a delta `v`, summed by the reducer),
  or `"log"` (free-text `d`etail).
- `n` — a stable dotted key. This is what a consumer groups/aggregates on.

## Keys emitted today

- `frame.logic` — wall-clock time of `TheGameLogic->UPDATE()` per engine frame, in ms.
  Two call sites in `GameEngine::update()` (the `-stress` isolated-sim-time path and the
  normal path — exactly one runs per frame; see below).
- `frame.client` — wall-clock time of `TheGameClient->UPDATE()` per engine frame, in ms.
- `d3d8.unhandled.<kind>.<hex>` — one counter per distinct unhandled D3D8 render-state /
  texture-stage-state / etc. token the engine asked for that the wasm backend does not
  implement. `<kind>` identifies the call family, `<hex>` the token value.
- `replay.crc_mismatch` — logged when a replay's per-frame CRC does not match what was
  recorded, with the frame number and the two CRCs in `d`.

Frame spans are the only keys guaranteed to appear in *every* capture that reaches the
in-game state, because they are emitted unconditionally once per frame — unlike the
D3D8-unhandled counters, which depend on which tokens a given scene actually exercises,
or `replay.crc_mismatch`, which depends on a mismatch happening at all.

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
console.log(r.counters);  // { "d3d8.unhandled.render_state.36": 7, ... }
```

`reduce()` returns `{ spans, counters, logs, malformed, summary }`; `summary` is per-`n`
`{ count, total, max, mean }` for span keys — this is what the performance work reads to
track `frame.logic`/`frame.client` regressions over time. `writeOtel(lines, filePath)`
additionally emits one OpenTelemetry-shaped span per timed record under a single
synthetic trace, file-based (no collector needed to get a readable trace).

## Adding a new key

Pick a stable dotted name (`area.thing` or `area.thing.<variant>`), then call the matching
producer at the point of interest:

- Something that happens and matters as a count → `dx8wasm_tel_counter(name, delta)`.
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

## Known gaps

1. **No producer publishes the drop count today.** `dx8wasm_tel_dropped()` exists and is
   correct, but nothing calls it and pushes it into the ring as a record (doing so from
   inside the telemetry module itself would need care to avoid the drop counter's own
   record being what gets dropped under exactly the overflow condition it's reporting).
   Until something does, no capture can currently assert "drops were zero" from the
   NDJSON alone — you would need to add that plumbing, or check `dx8wasm_tel_dropped()`
   in-process (e.g. from a debug build) before trusting a capture's counts.
2. **The coverage layer's final tally can go unflushed.** The D3D8-unhandled-token
   coverage counters (`runtime/coverage/coverage.cpp`) flush on their own schedule; if
   token traffic stops before the next flush and nothing calls
   `dx8wasm_get_coverage()` afterward, the last partial tally sits unflushed and never
   reaches the NDJSON. A capture that ends abruptly (page closed, harness killed) can
   under-report unhandled-token counts for that reason — it is not evidence that no more
   tokens were hit.

## Status as observed in this capture (2026-07-30)

`frame.logic`/`frame.client` are now emitted unconditionally every engine frame (three
call sites in `GameEngine::update()`, see the source for the exact lines), so a capture
that reaches in-game state should produce a `frame.logic` summary with `count` in the
thousands. In the capture run for this change, the game genuinely reached in-game state
(screenshot confirms a running skirmish, live FPS counter, advancing clock), and the
per-frame code paths that carry the spans (`TheGameClient->UPDATE()`,
`TheGameLogic->UPDATE()`) were visibly executing — but **zero `[gxotel] ` lines reached
the page console**, confirmed two ways: `cap-shot.mjs`'s own console capture, and a
CDP-injected wrapper around `window.gxTelemetry` that recorded `0` calls over 30 seconds
of live gameplay. `window.gxTelemetry` was present and callable (`telemetry.js` loaded
correctly); it was simply never invoked, which — given `dx8wasm_tel_pump()`'s own
early-return-on-empty-drain — is consistent with `dx8wasm_tel_drain()` reporting the ring
as empty every time it was polled, despite spans that must be getting produced every
frame. This contradicts the isolated unit test for the same ring
(`dx8wasm/runtime/test/telemetry_smoke.cpp`), which passes. **This is an open,
unresolved discrepancy in the spine under real engine load** (as opposed to the
synthetic single-threaded smoke test) and blocks treating any capture's `frame.*`
numbers as ground truth until root-caused. Do not build a later task's measurements on
top of this path without first re-verifying it end-to-end.
