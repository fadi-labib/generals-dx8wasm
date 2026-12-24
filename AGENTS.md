# AGENTS.md — generals-dx8wasm

Integration project: **C&C Generals: Zero Hour in the browser via the independently written
[dx8wasm](../dx8wasm) SDK.** Read [`PLAN.md`](PLAN.md) and [`docs/STATUS.md`](docs/STATUS.md) first.

## Orientation
- **Build the game**: `scripts/build-engine.sh z_generals` (the full GeneralsX ZH engine under
  Emscripten). `bash scripts/build.sh` builds the standalone `bringup/` harness.
- **Run the game**: `node scripts/serve-game.mjs` → open the printed URL (needs the retail `.big`
  data bundled once via `scripts/pack-assets.sh`; never committed). `node scripts/serve.mjs` runs the
  bring-up harness instead.
- **Run the tests**: **first**, once per checkout — two setup steps, both required:
  ```bash
  git submodule update --init --recursive        # ~1 min; ci.sh refuses to run without it
  cd web-runtime && npm ci && npx playwright install chromium
  ```
  Verified end to end on a throwaway clone of this repo: those two commands, then
  `bash scripts/ci.sh`, go from nothing to ALL GREEN. The second target also pulls the
  headless shell, which is what `headless: true` actually launches. Prefer `npm ci` over
  `npm install`: `package.json` floats `^1.48.0`, the lockfile pins **1.62.1**, and letting it drift
  re-invalidates the Chromium build the cache holds. Then
  `bash scripts/ci.sh` (fast gates, no GPU or engine needed) and `CI_HEAVY=1 bash scripts/ci.sh`
  (adds the capture gates: real GPU + Release engine, never on a hosted runner). `node_modules/` is
  gitignored and the lockfile pins the Chromium build, so **both** installs are required — skipping
  them fails three gates in with an `ERR_MODULE_NOT_FOUND` naming an unrelated file
  ([`docs/archive/RESULTS-2026-08-06-hardcoded-paths.md`](docs/archive/RESULTS-2026-08-06-hardcoded-paths.md)).
- **Committing to the engine?** `engine/GeneralsX` checks out **detached**, so you need
  `git checkout -B wasm-build` first — and that leaves the branch with **no upstream**, which makes
  `git rev-parse @{u}` fail in a way that looks like the fork is missing. It is not: the fork is
  `fadi-labib/GeneralsX` and `origin/wasm-build` exists. Run `git push -u origin wasm-build` once
  (`HP-15`). **Push the submodule before the parent**, or the parent publishes a pointer to a commit
  nobody else can fetch.
- **Layout**: `engine/GeneralsX/` (the GeneralsX engine submodule, `wasm-build` branch — the actual
  game tree), `web-mp/` (multiplayer JS bridge + signaling broker), `bringup/` (the standalone SDK
  harness), `cmake/`, `docs/`, `scripts/`, `PLAN.md`.
- **Starting a session?** Read `docs/OPEN-ITEMS.md` (what to pick up) and `docs/HARNESS-TRAPS.md`
  (the setup gotchas that invalidate measurements).
- **About to act on a belief about why something is slow or broken?**
  [`docs/archive/LESSONS-2026-08-07.md`](docs/archive/LESSONS-2026-08-07.md) `IM-01…IM-18`. **Instrument first**, and
  build the instrument so it can *kill* the work behind it. A mechanism that explains every symptom
  is a prior, not evidence — `AB-05` cost four hours proving that, and `IM-04` nearly repeated it.
  Give any breakdown a **signed** completeness check and emit its denominator (`IM-11`, `IM-12`):
  both caught real bugs here, one of them in the instrument itself.
- **About to trust a number from 2026-08-07?** Read
  [`docs/archive/VERIFICATION-GAPS-2026-08-07.md`](docs/archive/VERIFICATION-GAPS-2026-08-07.md) first — a deliberate
  inventory of what that session did *not* establish, including two of its own claims that failed the
  standard it applied to everything else: no gate asserts any performance number, and five client
  phases report values below the clock's 5 µs resolution.
- **Reading a frame number?** `frame.client` is a **span**, not a gauge, and it is only ~29% of the
  wall-clock frame — `1000/frame.client` is **not** fps and once overstated this port by 3×
  (`IM-15`, `AB-22`). Count `frame.client` spans per one-second window, or read `client.frames`.
- **Picking this up cold**: [`docs/STATUS.md`](docs/STATUS.md) for what works, then
  [`docs/OPEN-ITEMS.md`](docs/OPEN-ITEMS.md), which is the authority on *what is left* (close items in
  the same commit that fixes them — it has drifted otherwise).
- **Before writing a test or a harness**: [`docs/HARNESS-TRAPS.md`](docs/HARNESS-TRAPS.md). This
  project's characteristic failure is a test that passes without touching the thing it names; that
  file is every instance so far, with the oracle rules they produced.
  [`docs/archive/SESSION-RECORD-2026-08.md`](docs/archive/SESSION-RECORD-2026-08.md) is the narrative behind it, and
  holds the still-unbuilt D2 build sheet and the derived menu coordinates.
- **Writing a capture harness?** Read §2.0 of the 08-04 handover and §1 of the 08-05 one. Between
  them, six oracles have now lied here, and **three lied by passing** — including two that asserted
  a state the code was never in (a stall that never happened; "in a match" while sitting in a menu).
  Pick an oracle the wrong state cannot produce.
- **Needs a human** (phone, eyes, ears, a second player):
  [`docs/MANUAL-TESTS.md`](docs/MANUAL-TESTS.md).
- **Subsystem docs**: [`docs/STATUS.md`](docs/STATUS.md) (current state),
  [`docs/TELEMETRY.md`](docs/TELEMETRY.md) (how to get numbers out, and why timing read out of
  telemetry lies while record *contents* do not),
  [`docs/MULTIPLAYER.md`](docs/MULTIPLAYER.md), [`docs/VIDEO.md`](docs/VIDEO.md),
  [`docs/LLM-GENERAL.md`](docs/LLM-GENERAL.md) (the MCP control bridge: `-control`/`-bridge` only;
  §9 there lists every line a normal game runs because of it), and the dated
  records in [`docs/archive/`](docs/archive/README.md) (results, lessons, session notes: history, not current state).

## The one idea
Generals routes all D3D8 through `DX8Wrapper` (`dx8wrapper.cpp`) → `Direct3DCreate8`
at one swap point. Every platform substitutes a backend there. **We substitute
dx8wasm.** The bulk of the work is *expanding dx8wasm* (in the sibling repo) to
Generals' full D3D8 surface, driven by its coverage layer; this repo is the
integration wiring + the game tree.

## Rules
- **Credit ported code.** `fbraz3/GeneralsX` is the base. The multiplayer transport is ported from
  Lolendor's `Generals-WebAssembly` and the touch controls from `Generals-Android`; both are listed in
  `THIRD_PARTY_LICENSES.md`. Any further port needs a header naming its source and an entry there.
  Do not copy their `d3d8webgl`/CompatLib code into this repo or dx8wasm. The game tree
  itself is EA GPL via GeneralsX.
- **Most graphics/compat work belongs in dx8wasm**, tested by its pixel smokes,
  not here. Keep dx8wasm a clean reusable SDK.
- **Coverage-driven**: run, watch `dx8wasm_set_unhandled_callback` + link errors,
  fill the gap (usually in dx8wasm), repeat.
- SPDX header on sources; commit author `Fadi Labib <github@fadilabib.com>`, no AI co-author.

## Current state
The full engine is wired and runs: boots to the shell menu, plays skirmish vs. AI, a
2-player WebRTC **multiplayer** LAN match, and audio. See [`docs/STATUS.md`](docs/STATUS.md).

**Bring-your-own assets shipped** (2026-08-06) and is the interesting part of `web/`. Six classic
scripts, loaded in this order and **never as `type="module"`** — module scripts are deferred and
would run after `GeneralsXZH.js`, breaking the `Module.preRun` contract everything here depends on:

| File | Responsibility |
|---|---|
| `byo-groups.js` | Which archive belongs to which group; the presets |
| `byo-manifest.js` | Write/read/verify/adopt the install manifest in OPFS |
| `byo-handle.js` | Persist the picked folder handle in IndexedDB, so a repair need not re-import |
| `byo-wizard.js` | The step machine and its chrome |
| `byo-wizard-steps.js` | The screens (first-run, repair, manage) |
| `byo-assets.js` | Capability probe, folder scan, ingest, both mount paths, boot routing |

Imports are SHA-256 verified and "Check game data" re-hashes every file. Verification at boot compares
**byte sizes only**; nothing in the UI may imply more about the boot check. On-demand OPFS
reads are the **default** (`?opfs=0` opts out). Full record:
[`docs/archive/RESULTS-2026-08-06-byo-wizard-and-findings.md`](docs/archive/RESULTS-2026-08-06-byo-wizard-and-findings.md).

**Corrected 2026-08-06: Bink cinematics do NOT reach the player.** This file previously listed them
as working. The decode path passes its headless test, but the intro never appears in a live tab —
see [`docs/VIDEO.md`](docs/VIDEO.md). Remaining work: self-hosted TURN, an in-game entry point for
the Manage screen, offline engine precaching, and expanding dx8wasm coverage as gaps surface.
