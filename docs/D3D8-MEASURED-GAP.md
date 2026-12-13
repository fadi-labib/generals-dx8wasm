<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# D3D8 gap, as measured from a real playthrough

This replaces guessing which of the SDK's known gaps (second texture stage,
`D3DFVF_SPECULAR`, multi-texcoord, per-stage alpha op, EXP/EXP2 fog, …) Generals actually
exercises. `web-runtime/coverage-dump-test.mjs` boots three scenarios, reads the
`d3d8.unhandled.<kind>.<hex>` telemetry counters (see docs/TELEMETRY.md), and dumps every
token the SDK does not implement that the game actually asked for, with an occurrence
count. Re-run it to regenerate this file — it is not a one-shot transcript.

Generated 2026-12-12T23:35:56.333Z. Live-captured this pass: menu. Not measured at all: skirmish, campaign (see the run's own report for why).

Each scenario section below is either a fresh capture from this run, or explicitly marked as
reused from an earlier one, carrying that capture's own timestamp and a provenance note saying
whether this harness captured and cached it itself or the entry was transcribed from an earlier
run's stdout. Reused or not, every entry is put through the same assertions a fresh capture
passes (spine alive, `malformed === 0`, contiguous `seq`) before it can appear here.

## Three accuracy caveats (read before trusting a number in this file)

1. **`seq`-contiguity, not a drop-count assertion, is what this harness actually checks.**
   `dx8wasm_tel_pump()` (dx8wasm/runtime/telemetry/telemetry.cpp) now publishes
   `tel.dropped` as a delta-per-flush counter record, suppressed when the delta is zero —
   so a non-zero `tel.dropped` in the NDJSON is unambiguous proof of loss. This harness does
   not currently assert on that counter by name; what it asserts instead is that each
   scenario's delivered `seq` values form a contiguous range — proof nothing was dropped
   *between* the first and last delivered record, though it says nothing about anything
   that might have been dropped before the first record.
2. **Possible unflushed tail.** The coverage layer coalesces occurrences per token and
   flushes on a roughly 1-second threshold (or when its table fills, or when
   `dx8wasm_get_coverage()` is called — nothing on the page calls the latter). The last
   partial second of activity before a capture ends may never flush, so counts below can
   undercount by up to ~1s of activity. This is immaterial to "which tokens does the game
   hit" but means the counts are a floor, not an exact total.

   This matches the SDK's own account: `dx8wasm/runtime/coverage/coverage.cpp:89-94`
   states plainly that a real capture harness (this one) does **not** call
   `dx8wasm_get_coverage()` — it only reads `[gxotel]` NDJSON off the console — so the
   unflushed-tail bound above is the only one in effect. Both sides agree; there is no
   stale claim to flag here anymore.
3. **The coverage layer counts hits on the token *ID*, not the value written.** A counter
   firing N times proves the engine set that render/texture-stage state N times; it does
   not distinguish "the SDK lacks this behaviour" from "the game wrote our own default
   value and the counter fired anyway". The `D3DRS_RANGEFOGENABLE` row below is the
   clearest example (set twice at init, almost certainly to its own default of `FALSE`),
   but the same caveat applies to every hit count in this file, not just that one row.

This file opens by naming five previously-guessed gaps (second texture stage,
`D3DFVF_SPECULAR`, multi-texcoord, per-stage alpha op, EXP/EXP2 fog) that this measurement
was meant to replace, but never circles back to say what happened to each. The answers are
the zero-hit findings in `dx8wasm/docs/CONFORMANCE.md` (search "Zero-hit findings"): no
`texop` counter fired for bump mapping, no fog counter fired for EXP/EXP2 (though that
result cannot distinguish "unused" from "the game relies on linear fog, which produces no
counter either way" — see that doc's own caveat), and no unhandled-format counter fired at
all across the three scenarios.

## How this was produced

`MAP`/`EXTRA` are read once when `serve-game.mjs` starts, so one server process serves
exactly one scenario. Start a server, capture it, stop it, repeat; each capture is persisted to
the cache file, so the third invocation regenerates this whole file. `--help` on the harness
prints the same thing.

```bash
# menu — no -file argument: a bare boot lands in the shell menu
GX_BUILD_DIR=build/wasm-engine-release PORT=8190 node scripts/serve-game.mjs
MENU_URL=http://127.0.0.1:8190/ SCENARIOS=menu CAPGPU=1 node web-runtime/coverage-dump-test.mjs
```

```bash
# skirmish — -file skirmish against the default AI
GX_BUILD_DIR=build/wasm-engine-release MAP='Maps\Alpine Assault.map' PORT=8191 node scripts/serve-game.mjs
SKIRMISH_URL=http://127.0.0.1:8191/ SCENARIOS=skirmish CAPGPU=1 node web-runtime/coverage-dump-test.mjs
```

```bash
# campaign — -campaign runs the map as a real single-player mission, not a skirmish
GX_BUILD_DIR=build/wasm-engine-release MAP='maps\USA01.map' EXTRA='-campaign' PORT=8192 node scripts/serve-game.mjs
CAMPAIGN_URL=http://127.0.0.1:8192/ SCENARIOS=campaign CAPGPU=1 node web-runtime/coverage-dump-test.mjs
```

```bash
# rebuild this file from the cache alone, booting nothing:
REGEN_ONLY=1 node web-runtime/coverage-dump-test.mjs
```

## Tokens with no name in `d3d8.h`

d3d8.h is this SDK's own independently written, partial reimplementation of the D3D8 API surface — it
only names the tokens the SDK has occasion to reference, so a token the game actively sets
can legitimately have no entry in it. Its `D3DRENDERSTATETYPE` list stops at 148 and resumes
at 168, which is why the two most interesting values below (153, 164) are absent from it.

That absence is a finding about the header, not about D3D8: these values are a fixed,
publicly documented part of the D3D8 ABI, so the "standard D3D8 name" column is a
**measurement, not a guess** — read each row as "not declared in this SDK's header; standard
D3D8 name is X". Nothing here is taken from the LGPL-2.1 Wine-derived `d3d8types.h` /
`d3d9types.h` vendored nearby (see the comment above `unnamedTokenSummary` in
`web-runtime/coverage-dump-test.mjs` for that ruling); hex and decimal are printed alongside
so a reader can check every row against a D3D8 reference of their own choosing.

Naming them changes the worklist's conclusion. `rstate.000000a4` — the single most-hit
unhandled token in every scenario — is `D3DRS_PATCHSEGMENTS`, which the engine is not using
as a render state at all; see "What to do next" below.

_Every unhandled token measured this pass has a name in `d3d8.h`._

## Scenario 1: shell menu (2D/UI path)

records=13473, seq 0..13471 (contiguous: true), malformed=0, distinct unhandled tokens=0

_No unhandled D3D8 tokens were recorded in this scenario._ (This is a legitimate result, not a failure, provided the spine-alive checks above passed for this run.)

## Scenario 2: skirmish, Alpine Assault (~90s+ in-game: terrain, units, HUD, particles)

_Not measured._

## Scenario 3: campaign, USA01 -campaign (~90s+: scripted cameras, cinematics-adjacent paths)

_Not measured._

## What the three scenarios actually measured

The three scenarios did **not** produce three independent measurements. They
produced the **same 0 tokens** in most scenario —
note the sets are not byte-identical this pass; check the per-scenario tables. Read that
as one structure, not three data points:

- **0 of 0 tokens are device/engine initialisation.** Each is hit
  exactly n times in every scenario — the same count whether
  the run lasted 90 s (menu) or 150 s (skirmish, campaign). A count that does not move with
  runtime is not per-frame work; it is a one-time state reset during device setup. Their
  ranking against each other is meaningless.
- **0 tokens are per-draw, on a path every scenario shares.** These are the only
  entries whose counts scale with the workload.


## What to do next

Aggregated across every scenario in this file — live-captured this pass: menu. This is the decision this measurement exists to inform — the SDK's next fixed-function slice should come off this list rather than off a curated guess, but "off this list" is not the same as "off the top by hit count".

_No unhandled tokens were hit in any scenario that ran._
