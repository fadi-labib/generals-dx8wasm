<!-- SPDX-License-Identifier: GPL-3.0-only -->
# D3D8 gap, as measured from a real playthrough

This replaces guessing which of the SDK's known gaps (second texture stage,
`D3DFVF_SPECULAR`, multi-texcoord, per-stage alpha op, EXP/EXP2 fog, …) Generals actually
exercises. `web-runtime/coverage-dump-test.mjs` boots three scenarios, reads the
`d3d8.unhandled.<kind>.<hex>` telemetry counters (see docs/TELEMETRY.md), and dumps every
token the SDK does not implement that the game actually asked for, with an occurrence
count. Re-run it to regenerate this file — it is not a one-shot transcript.

Generated 2026-07-31T15:57:48.578Z. Live-captured this pass: (none). Reused from an earlier capture, not re-run this pass: menu, skirmish, campaign (each section states its own provenance).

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

d3d8.h is this SDK's own clean-room, partial reimplementation of the D3D8 API surface — it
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

| kind | hex | decimal | standard D3D8 name |
|---|---|---|---|
| rstate | 0x00000030 | 48 | D3DRS_RANGEFOGENABLE |
| rstate | 0x00000099 | 153 | D3DRS_SOFTWAREVERTEXPROCESSING |
| rstate | 0x000000a4 | 164 | D3DRS_PATCHSEGMENTS |
| tsstate | 0x00000007 | 7 | D3DTSS_BUMPENVMAT00 |
| tsstate | 0x00000008 | 8 | D3DTSS_BUMPENVMAT01 |
| tsstate | 0x00000009 | 9 | D3DTSS_BUMPENVMAT10 |
| tsstate | 0x0000000a | 10 | D3DTSS_BUMPENVMAT11 |
| tsstate | 0x00000015 | 21 | D3DTSS_MAXANISOTROPY |
| tsstate | 0x00000016 | 22 | D3DTSS_BUMPENVLSCALE |
| tsstate | 0x00000017 | 23 | D3DTSS_BUMPENVLOFFSET |

## Scenario 1: shell menu (2D/UI path)

_(not re-run this pass; reused from a capture dated 2026-07-31T08:52:28.482Z. Provenance: captured live by this harness and cached by it (SCENARIOS=menu); see 'How this was produced' above for the exact command.)_

records=8846, seq 0..8845 (contiguous: true), malformed=0, distinct unhandled tokens=12

| key | count | name |
|---|---|---|
| `d3d8.unhandled.rstate.000000a4` | 8630 | D3DRS_PATCHSEGMENTS *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.rstate.00000008` | 4315 | D3DRS_FILLMODE |
| `d3d8.unhandled.rstate.00000099` | 2 | D3DRS_SOFTWAREVERTEXPROCESSING *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.rstate.00000030` | 2 | D3DRS_RANGEFOGENABLE *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.rstate.00000092` | 2 | D3DRS_SPECULARMATERIALSOURCE |
| `d3d8.unhandled.tsstate.00000016` | 2 | D3DTSS_BUMPENVLSCALE *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000017` | 2 | D3DTSS_BUMPENVLOFFSET *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000007` | 2 | D3DTSS_BUMPENVMAT00 *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000008` | 2 | D3DTSS_BUMPENVMAT01 *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000009` | 2 | D3DTSS_BUMPENVMAT10 *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.0000000a` | 2 | D3DTSS_BUMPENVMAT11 *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000015` | 2 | D3DTSS_MAXANISOTROPY *(not declared in this SDK's `d3d8.h`)* |

## Scenario 2: skirmish, Alpine Assault (~90s+ in-game: terrain, units, HUD, particles)

_(not re-run this pass; reused from a capture dated 2026-07-31T00:59:41.409Z (fs.stat mtime of /tmp/coverage-skirmish.txt). Provenance: transcribed from a prior agent's real run in this same task (its stdout, captured to /tmp/coverage-skirmish.txt at the time); not re-run since, to conserve the run budget. Numbers match this task's brief exactly. Re-run the skirmish command in 'How this was produced' above to replace it with a first-party capture.)_

records=10798, seq 0..10797 (contiguous: true), malformed=0, distinct unhandled tokens=12

| key | count | name |
|---|---|---|
| `d3d8.unhandled.rstate.000000a4` | 6863 | D3DRS_PATCHSEGMENTS *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.rstate.00000008` | 6862 | D3DRS_FILLMODE |
| `d3d8.unhandled.rstate.00000099` | 2 | D3DRS_SOFTWAREVERTEXPROCESSING *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.rstate.00000030` | 2 | D3DRS_RANGEFOGENABLE *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.rstate.00000092` | 2 | D3DRS_SPECULARMATERIALSOURCE |
| `d3d8.unhandled.tsstate.00000016` | 2 | D3DTSS_BUMPENVLSCALE *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000017` | 2 | D3DTSS_BUMPENVLOFFSET *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000007` | 2 | D3DTSS_BUMPENVMAT00 *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000008` | 2 | D3DTSS_BUMPENVMAT01 *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000009` | 2 | D3DTSS_BUMPENVMAT10 *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.0000000a` | 2 | D3DTSS_BUMPENVMAT11 *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000015` | 2 | D3DTSS_MAXANISOTROPY *(not declared in this SDK's `d3d8.h`)* |

## Scenario 3: campaign, USA01 -campaign (~90s+: scripted cameras, cinematics-adjacent paths)

_(not re-run this pass; reused from a capture dated 2026-07-31T08:50:01.447Z. Provenance: captured live by this harness and cached by it (SCENARIOS=campaign); see 'How this was produced' above for the exact command.)_

records=16830, seq 0..16829 (contiguous: true), malformed=0, distinct unhandled tokens=12

| key | count | name |
|---|---|---|
| `d3d8.unhandled.rstate.000000a4` | 24645 | D3DRS_PATCHSEGMENTS *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.rstate.00000008` | 8215 | D3DRS_FILLMODE |
| `d3d8.unhandled.rstate.00000099` | 2 | D3DRS_SOFTWAREVERTEXPROCESSING *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.rstate.00000030` | 2 | D3DRS_RANGEFOGENABLE *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.rstate.00000092` | 2 | D3DRS_SPECULARMATERIALSOURCE |
| `d3d8.unhandled.tsstate.00000016` | 2 | D3DTSS_BUMPENVLSCALE *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000017` | 2 | D3DTSS_BUMPENVLOFFSET *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000007` | 2 | D3DTSS_BUMPENVMAT00 *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000008` | 2 | D3DTSS_BUMPENVMAT01 *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000009` | 2 | D3DTSS_BUMPENVMAT10 *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.0000000a` | 2 | D3DTSS_BUMPENVMAT11 *(not declared in this SDK's `d3d8.h`)* |
| `d3d8.unhandled.tsstate.00000015` | 2 | D3DTSS_MAXANISOTROPY *(not declared in this SDK's `d3d8.h`)* |

## What the three scenarios actually measured

The three scenarios did **not** produce three independent measurements. They
produced the **same 12 tokens** in every scenario —
an identical token set, not an overlapping one. Read that
as one structure, not three data points:

- **10 of 12 tokens are device/engine initialisation.** Each is hit
  exactly 2 times in every scenario — the same count whether
  the run lasted 90 s (menu) or 150 s (skirmish, campaign). A count that does not move with
  runtime is not per-frame work; it is a one-time state reset during device setup. Their
  ranking against each other is meaningless.
- **2 tokens are per-draw, on a path every scenario shares.** These are the only
  entries whose counts scale with the workload: `rstate.000000a4` and `rstate.00000008`.

**The two hot tokens are set together, per draw batch, at a per-scenario-constant
ratio.** Not "roughly correlated" — the arithmetic is exact:

- **menu:** `rstate.000000a4` 8630 and `rstate.00000008` 4315 — 8630 = 2 × 4315, exactly.
- **skirmish:** `rstate.000000a4` 6863 and `rstate.00000008` 6862 — 6863 vs 6862, a difference of 1 occurrence(s) out of 6863.
- **campaign:** `rstate.000000a4` 24645 and `rstate.00000008` 8215 — 24645 = 3 × 8215, exactly.

An exact integer multiple, differing per scenario, is what a single call site emitting a fixed
number of writes per batch looks like — the multiplier is how many of one write accompany each
of the other, and it changes with which shader paths that scenario's batches take, not
randomly. So this is one hot call site measured three times, plus one init path measured three
times: **stable across workloads, which is a real and useful result — just not three
independent samples of three different workloads.**


## What to do next

Aggregated across every scenario in this file — none live-captured this pass; reused from an earlier capture: menu, skirmish, campaign. This is the decision this measurement exists to inform — the SDK's next fixed-function slice should come off this list rather than off a curated guess, but "off this list" is not the same as "off the top by hit count".

A hit count says how often the game asks for a token. It does not say whether
answering is worth doing — the most-hit token in this whole measurement is one the SDK should
deliberately **not** implement. So the worklist is split by intended action, and every entry
carries its reason. Within each list, order is by total hit count.

### Implement

| key | name | total hits | by scenario | why |
|---|---|---|---|---|
| `d3d8.unhandled.rstate.00000008` | D3DRS_FILLMODE | 19392 | menu:4315, skirmish:6862, campaign:8215 | Fill mode (solid / wireframe / point). Cheap and expressible: the game path that matters wants `D3DFILL_SOLID`, which is already what the SDK draws, so the work is accepting the state and honouring wireframe via `gl.LINE_LOOP`-style draws (or declaring wireframe out of scope) rather than silently counting a fallback ~19k times per session. **Blocked coupling:** `../dx8wasm/runtime/test/coverage_smoke.cpp:48-55` deliberately uses `D3DRS_FILLMODE` as its *stable unimplemented* probe ("stays unimplemented, so this smoke is stable as later slices implement other render states"). Implementing it invalidates that smoke's premise, so the probe must be re-pointed at a still-unimplemented token in the same change or the smoke starts passing for the wrong reason. |
| `d3d8.unhandled.rstate.00000092` | D3DRS_SPECULARMATERIALSOURCE | 6 | menu:2, skirmish:2, campaign:2 | Specular material source. Already **declared** in the SDK's `d3d8.h` (=146), i.e. the SDK intended to handle it; only the handler is missing. Set twice at init, so it costs nothing at runtime, but it is part of the known `D3DFVF_SPECULAR` / specular-lighting gap and should be picked up with that slice rather than separately. |
| `d3d8.unhandled.tsstate.00000015` | D3DTSS_MAXANISOTROPY *(not declared in this SDK's `d3d8.h`)* | 6 | menu:2, skirmish:2, campaign:2 | Max anisotropy — a plain sampler parameter, not a pipeline feature. Maps directly onto `EXT_texture_filter_anisotropic`'s `TEXTURE_MAX_ANISOTROPY_EXT` where the extension is present, and clamps to 1 where it is not. Only 2 hits (init-time), so this is a small texture-quality win rather than a hot-path fix — but it is a real one, and this project has already been bitten once by empty texture-filter caps producing blocky textures. |

### No-op and document why

These are tokens the SDK should accept, ignore, and
stop reporting as gaps — either because WebGL2 cannot express them, or because they are inert
without a feature the game never actually requested, or because the engine is writing an API
default during a blanket state reset. Silently falling back is already the behaviour; what is
missing is the *explicit* no-op plus the written reason, so the next reader of the coverage
counters does not mistake volume for demand.

| key | name | total hits | by scenario | why |
|---|---|---|---|---|
| `d3d8.unhandled.rstate.000000a4` | D3DRS_PATCHSEGMENTS *(not declared in this SDK's `d3d8.h`)* | 40138 | menu:8630, skirmish:6863, campaign:24645 | N-patch tessellation segment count. WebGL2 has no tessellation stage, so there is no faithful implementation to write. The hit count is also not a request for tessellation: W3D writes a **float bit-pattern** through this render state as a side channel — `Set_DX8_Render_State(D3DRS_PATCHSEGMENTS, *((DWORD*)&level))` at `engine/GeneralsX/.../WW3D2/shader.cpp:1036` — on the per-shader-apply path, which is why it tops every scenario and tracks the other per-draw token at a fixed ratio. GeneralsX greps it out of its own logs as known noise (`engine/GeneralsX/AGENTS.md:155`, `docs/ETC/COMMAND_LINE_PARAMETERS.md:76`). Right action: accept and ignore it explicitly, stop counting it as an unhandled gap, and document why — not implement it. |
| `d3d8.unhandled.rstate.00000099` | D3DRS_SOFTWAREVERTEXPROCESSING *(not declared in this SDK's `d3d8.h`)* | 6 | menu:2, skirmish:2, campaign:2 | Software vertex processing toggle — a device-pipeline mode switch, not a rendering feature. The SDK has exactly one vertex path (GLSL on the GPU) and no software fallback to switch to, so there is nothing to implement; the honest answer is to accept it and ignore it. |
| `d3d8.unhandled.rstate.00000030` | D3DRS_RANGEFOGENABLE *(not declared in this SDK's `d3d8.h`)* | 6 | menu:2, skirmish:2, campaign:2 | Range-based fog enable. Set twice at init and never again; D3D8's default is FALSE and the engine is almost certainly writing that default as part of a blanket state reset, so ignoring it preserves current behaviour. Caveat worth keeping honest: the coverage layer records the *token*, not the value, so "it only ever sets the default" is inferred from the flat count, not measured. A no-op here should stay a documented no-op — if range fog is ever genuinely enabled it is expressible in the SDK's shader-emulated fog (distance instead of depth) and should then move to the implement list. |
| `d3d8.unhandled.tsstate.00000016` | D3DTSS_BUMPENVLSCALE *(not declared in this SDK's `d3d8.h`)* | 6 | menu:2, skirmish:2, campaign:2 | Bump-environment luminance scale (see the group note). |
| `d3d8.unhandled.tsstate.00000017` | D3DTSS_BUMPENVLOFFSET *(not declared in this SDK's `d3d8.h`)* | 6 | menu:2, skirmish:2, campaign:2 | Bump-environment luminance offset (see the group note). |
| `d3d8.unhandled.tsstate.00000007` | D3DTSS_BUMPENVMAT00 *(not declared in this SDK's `d3d8.h`)* | 6 | menu:2, skirmish:2, campaign:2 | Bump-environment matrix element (see the group note). |
| `d3d8.unhandled.tsstate.00000008` | D3DTSS_BUMPENVMAT01 *(not declared in this SDK's `d3d8.h`)* | 6 | menu:2, skirmish:2, campaign:2 | Bump-environment matrix element (see the group note). |
| `d3d8.unhandled.tsstate.00000009` | D3DTSS_BUMPENVMAT10 *(not declared in this SDK's `d3d8.h`)* | 6 | menu:2, skirmish:2, campaign:2 | Bump-environment matrix element (see the group note). |
| `d3d8.unhandled.tsstate.0000000a` | D3DTSS_BUMPENVMAT11 *(not declared in this SDK's `d3d8.h`)* | 6 | menu:2, skirmish:2, campaign:2 | Bump-environment matrix element (see the group note). |

**Group note — bump-environment stage states.** The six bump-environment stage states (`D3DTSS_BUMPENVMAT00/01/10/11`, `BUMPENVLSCALE`, `BUMPENVLOFFSET`) are inert without the `D3DTOP_BUMPENVMAP` / `BUMPENVMAPLUMINANCE` colour ops that consume them — and **no `texop` token appears anywhere in this measurement**, so the game never asked for bump mapping itself. W3D writes these as part of a blanket stage-state reset at device init (exactly 2 hits each, in every scenario, regardless of length). Implementing the matrix without the op would be dead code; implementing the op is a large, unrequested feature. Accept and ignore, and record that the *op* — not these — is what would have to arrive first.
