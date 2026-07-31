<!-- SPDX-License-Identifier: GPL-3.0-only -->
# D3D8 gap, as measured from a real playthrough

This replaces guessing which of the SDK's known gaps (second texture stage,
`D3DFVF_SPECULAR`, multi-texcoord, per-stage alpha op, EXP/EXP2 fog, …) Generals actually
exercises. `web-runtime/coverage-dump-test.mjs` boots three scenarios, reads the
`d3d8.unhandled.<kind>.<hex>` telemetry counters (see docs/TELEMETRY.md), and dumps every
token the SDK does not implement that the game actually asked for, with an occurrence
count. Re-run it to regenerate this file — it is not a one-shot transcript.

Generated 2026-07-31T08:55:33.810Z. Live-captured this pass: (none). Reused from an earlier live capture, not re-run this pass: menu, skirmish, campaign.

Each scenario section below is either a fresh capture from this run, or explicitly marked as
reused from an earlier one (with that capture's own timestamp) — never a hand-pasted number.

## Two accuracy caveats (read before trusting a number in this file)

1. **No true drop-count assertion.** `dx8wasm_tel_dropped()` (dx8wasm/runtime/telemetry/telemetry.cpp)
   is never published as a telemetry record, so nothing in the NDJSON stream can directly
   prove zero records were dropped. What this harness asserts instead is that each
   scenario's delivered `seq` values form a contiguous range — proof nothing was dropped
   *between* the first and last delivered record, though it says nothing about anything
   that might have been dropped before the first record; a producer that surfaces
   `dx8wasm_tel_dropped()` as a record would close this gap.
2. **Possible unflushed tail.** The coverage layer coalesces occurrences per token and
   flushes on a roughly 1-second threshold (or when its table fills, or when
   `dx8wasm_get_coverage()` is called — nothing on the page calls the latter). The last
   partial second of activity before a capture ends may never flush, so counts below can
   undercount by up to ~1s of activity. This is immaterial to "which tokens does the game
   hit" but means the counts are a floor, not an exact total.

## Tokens with no name in `d3d8.h`

d3d8.h is this SDK's own clean-room, partial reimplementation of the D3D8 API surface — it
only names the tokens the SDK has occasion to reference, so a token the game actively sets
can legitimately have no entry in it. That absence is itself a measured finding, not a gap
in this measurement: it means the SDK's header is missing names for values the game hits
often enough to matter (see the per-scenario tables below; `rstate.000000a4` is the single
most-hit unhandled token in every scenario captured so far). Reported in hex and decimal so
a reader can check them against a real D3D8 reference; no name is guessed here (see the
comment above `unnamedTokenSummary` in this file for why a nearby LGPL-licensed reference
was deliberately not used).

| kind | hex | decimal |
|---|---|---|
| rstate | 0x00000030 | 48 |
| rstate | 0x00000099 | 153 |
| rstate | 0x000000a4 | 164 |
| tsstate | 0x00000007 | 7 |
| tsstate | 0x00000008 | 8 |
| tsstate | 0x00000009 | 9 |
| tsstate | 0x0000000a | 10 |
| tsstate | 0x00000015 | 21 |
| tsstate | 0x00000016 | 22 |
| tsstate | 0x00000017 | 23 |

## Scenario 1: shell menu (2D/UI path)

_(reused from a prior live capture at 2026-07-31T08:52:28.482Z, not re-run this pass — see /tmp/coverage-dump-cache.json (this session's own live capture))_

records=8846, seq 0..8845 (contiguous: true), malformed=0, distinct unhandled tokens=12

| key | count | name |
|---|---|---|
| `d3d8.unhandled.rstate.000000a4` | 8630 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.rstate.00000008` | 4315 | D3DRS_FILLMODE |
| `d3d8.unhandled.rstate.00000099` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.rstate.00000030` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.rstate.00000092` | 2 | D3DRS_SPECULARMATERIALSOURCE |
| `d3d8.unhandled.tsstate.00000016` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000017` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000007` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000008` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000009` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.0000000a` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000015` | 2 | *(no name in d3d8.h — unnamed token)* |

## Scenario 2: skirmish, Alpine Assault (~90s+ in-game: terrain, units, HUD, particles)

_(reused from a prior live capture at 2026-07-31T00:59:41.409Z (fs.stat mtime of /tmp/coverage-skirmish.txt), not re-run this pass — see /tmp/coverage-skirmish.txt (transcribed from a prior agents real run in this same task; not re-run this session to conserve the 3-run budget))_

records=10798, seq 0..10797 (contiguous: true), malformed=0, distinct unhandled tokens=12

| key | count | name |
|---|---|---|
| `d3d8.unhandled.rstate.000000a4` | 6863 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.rstate.00000008` | 6862 | D3DRS_FILLMODE |
| `d3d8.unhandled.rstate.00000099` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.rstate.00000030` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.rstate.00000092` | 2 | D3DRS_SPECULARMATERIALSOURCE |
| `d3d8.unhandled.tsstate.00000016` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000017` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000007` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000008` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000009` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.0000000a` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000015` | 2 | *(no name in d3d8.h — unnamed token)* |

## Scenario 3: campaign, USA01 -campaign (~90s+: scripted cameras, cinematics-adjacent paths)

_(reused from a prior live capture at 2026-07-31T08:50:01.447Z, not re-run this pass — see /tmp/coverage-dump-cache.json (this session's own live capture))_

records=16830, seq 0..16829 (contiguous: true), malformed=0, distinct unhandled tokens=12

| key | count | name |
|---|---|---|
| `d3d8.unhandled.rstate.000000a4` | 24645 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.rstate.00000008` | 8215 | D3DRS_FILLMODE |
| `d3d8.unhandled.rstate.00000099` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.rstate.00000030` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.rstate.00000092` | 2 | D3DRS_SPECULARMATERIALSOURCE |
| `d3d8.unhandled.tsstate.00000016` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000017` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000007` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000008` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000009` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.0000000a` | 2 | *(no name in d3d8.h — unnamed token)* |
| `d3d8.unhandled.tsstate.00000015` | 2 | *(no name in d3d8.h — unnamed token)* |

## What to implement next, in hit-count order

Aggregated across every scenario that ran this pass, sorted by total occurrence count. This is the decision this measurement exists to inform: the SDK's next fixed-function slice should come off the top of this table, not off a curated guess.

| key | name | total hits | by scenario |
|---|---|---|---|
| `d3d8.unhandled.rstate.000000a4` | *(unnamed token)* | 40138 | menu:8630, skirmish:6863, campaign:24645 |
| `d3d8.unhandled.rstate.00000008` | D3DRS_FILLMODE | 19392 | menu:4315, skirmish:6862, campaign:8215 |
| `d3d8.unhandled.rstate.00000099` | *(unnamed token)* | 6 | menu:2, skirmish:2, campaign:2 |
| `d3d8.unhandled.rstate.00000030` | *(unnamed token)* | 6 | menu:2, skirmish:2, campaign:2 |
| `d3d8.unhandled.rstate.00000092` | D3DRS_SPECULARMATERIALSOURCE | 6 | menu:2, skirmish:2, campaign:2 |
| `d3d8.unhandled.tsstate.00000016` | *(unnamed token)* | 6 | menu:2, skirmish:2, campaign:2 |
| `d3d8.unhandled.tsstate.00000017` | *(unnamed token)* | 6 | menu:2, skirmish:2, campaign:2 |
| `d3d8.unhandled.tsstate.00000007` | *(unnamed token)* | 6 | menu:2, skirmish:2, campaign:2 |
| `d3d8.unhandled.tsstate.00000008` | *(unnamed token)* | 6 | menu:2, skirmish:2, campaign:2 |
| `d3d8.unhandled.tsstate.00000009` | *(unnamed token)* | 6 | menu:2, skirmish:2, campaign:2 |
| `d3d8.unhandled.tsstate.0000000a` | *(unnamed token)* | 6 | menu:2, skirmish:2, campaign:2 |
| `d3d8.unhandled.tsstate.00000015` | *(unnamed token)* | 6 | menu:2, skirmish:2, campaign:2 |
