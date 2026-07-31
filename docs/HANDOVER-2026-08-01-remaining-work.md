<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Handover — 2026-08-01: the remaining work, in the order it should be done

Written for whoever picks this port up next, including the same person in three months with
no recall. Its job is **sequencing and entry points**, not enumeration.

[`OPEN-ITEMS.md`](OPEN-ITEMS.md) already says *what* is open, item by item, with evidence.
It does not say what to do first, what each costs, what blocks what, or how to start. That is
this file. Every item below points at its `OPEN-ITEMS.md` section instead of restating the
row — if the two ever disagree, **`OPEN-ITEMS.md` is the source of truth for status** and this
file is the source of truth for order and cost.

**Where the record lives:**

| For | Read |
|---|---|
| What is open, per item, with evidence | [`OPEN-ITEMS.md`](OPEN-ITEMS.md) |
| Transferable lessons, citable by ID (`EW-01`, `TV-09`, `OQ-06`…) | [`RESULTS-2026-07-31-telemetry-verification-program.md`](RESULTS-2026-07-31-telemetry-verification-program.md) |
| Getting numbers out of a wasm build | [`TELEMETRY.md`](TELEMETRY.md) |
| What CDP can and cannot drive; both input defects in full | [`INPUT-WALL-wasm.md`](INPUT-WALL-wasm.md) |
| The measured D3D8 gap, split implement vs no-op | [`D3D8-MEASURED-GAP.md`](D3D8-MEASURED-GAP.md) |
| Why the bundle is 2 GB and what shrinks it | [`ASSET-SIZE.md`](ASSET-SIZE.md) |
| The open plan this work is being executed from | [`superpowers/plans/2026-07-31-close-the-backlog.md`](superpowers/plans/2026-07-31-close-the-backlog.md) |
| Blow-by-blow program ledger (~30 task reports) | `.superpowers/sdd/2026-07-30-telemetry-and-verification-program/progress.md` |

⚠️ **The `.superpowers/` directory is git-ignored.** It is retained on this machine by an
explicit decision, but it will **not** travel with a clone. Anything load-bearing from it is
restated here or in `docs/`. Do not build a workflow that depends on it.

---

## Start here — the two highest-value next actions

**First, a correction to the two picks a reader may arrive with.** Two actions were nominated
as "start here" when this handover was commissioned: *wire the determinism gate into
`CI_HEAVY`*, and *fix the touch-checkbox defect*. **Both are already done**, after the
commissioning notes were written:

- The determinism gate is in `ci.sh`'s heavy list (commit `95abf40`), and `CI_HEAVY=1` ran end
  to end for the first time in that same pass — see `OPEN-ITEMS.md` §4c and Tier A of the
  close-the-backlog plan.
- The touch-checkbox defect is fixed (commit `5f64705`): `web/touch-controls.js` emitted
  `MouseEvent`s only, and SDL3's Emscripten backend binds **pointer** events and never listens
  for `mousedown`/`mouseup`. `INPUT-WALL-wasm.md` §"RESOLVED 2026-07-31" carries the `TOGGLE_VIA`
  A/B that settled it, and the check-box tap in `touch-gadget-test.mjs` is now a gated assertion.

The *reasoning* behind both picks was right, so here are their live successors — same logic,
current facts.

### 1. Re-run `CI_HEAVY=1` end to end on today's tree

The single green heavy pass was recorded against `95abf40`. Three commits have landed since
that change what the heavy path exercises, and none of them has been through it:

- `d074a7b` rewrote `serve_on()`'s readiness poll (PID-checked-before-curl, to refuse a stale
  server). The mechanism that starts every capture gate's server has therefore changed since
  the only green run.
- `5f64705` changed `web/touch-controls.js` — the code `touch-gadget-test.mjs` gates.
- `8dc4f92` re-captured the coverage-dump menu scenario.

One run buys: revalidation of the heavy gate itself, **green determinism pair #2** (`OPEN-ITEMS.md`
§4c wants a couple in a row), and a second exercise of the six capture gates on a real GPU.
It is the largest verification gap closable by a single command.

```bash
cd /home/fla/projects/personal/generals-dx8wasm
CI_HEAVY=1 bash scripts/ci.sh          # Release build + 6 capture gates; expect 30-70 min
```

Cost: one Release engine build (tens of minutes cold, ~16 s incremental if
`build/wasm-engine-release` is warm) plus roughly six 90–180 s boots. Depends on: a real GPU
being available to the box (see "How to run the gates"). Unblocks: treating the heavy gate as a
release gate at all.

### 2. The eaten-first-click experiment — done; here is what's left

`OPEN-ITEMS.md` §1d. This was the highest remaining **user-facing** unknown coming into this
handover. **It has been run and the question is settled** (commit `e28e9f8`, plus lessons-library
entries and `INPUT-WALL-wasm.md`'s "RESOLVED 2026-08-01" section — read those for full detail).
Do not re-run it; read the answer below instead.

**Answer: it is a hidden-menu reveal gate, not a swallowed click.** The shell boots its main menu
hidden and only plays its reveal transition after roughly 20 px of pointer **movement**, so the
session's first click is spent waking the UI rather than activating whatever it hit. A
`PRIME_VIA` knob in `web-runtime/options-roundtrip-test.mjs` held everything else constant and
varied only the priming action:

| arm | action | result |
|---|---|---|
| `click` | the shipped throwaway click | PASS (baseline) |
| `motion` | ~200 px of travel in 20 px steps, **no button press** | **PASS** — movement alone suffices |
| `none` | no priming at all | **FAIL** at the OPTIONS assertion — defect still reproduces |

This also *explains* the three previously refuted hypotheses rather than replacing them — do not
re-test them if you meet them elsewhere in the docs: stationary 450 ms hover failed because the
button needed **movement**, not dwell; the throwaway click has always worked because `clickAt`'s
own `moveTo` supplies the reveal-triggering motion; and the second click has always worked
because by then the menu has revealed.

**What genuinely remains, both still open:**

- **The workaround was deliberately left unchanged** — it still primes via a throwaway click.
  Switching it to idle motion instead is separate, reviewed work, and is still open.
- **Whether this affects real users was not tested.** A real mouse may supply incidental travel
  on its way to a button, and the touch path may nudge the cursor itself — either of which could
  mask the defect for a human — but a tap on mobile is a teleport with no travel, so the concern
  is plausible there. Treat this as **untested, do not assume either way**; see
  `INPUT-WALL-wasm.md`'s "RESOLVED 2026-08-01" section, which flags the same open question.

**A third, free action worth doing beside #1:** the determinism harness's own code
(`web-runtime/replay-determinism-test.mjs`, 664 lines) is the **only** deliverable in the
program that never received a code review — it got fix-round re-reviews of its findings, never
a review of the file. A determinism gate is exactly where a subtle harness bug is most
dangerous, because every future change gets validated against it. Cost: reading, no build,
no boot.

---

## Operational setup

A newcomer cannot start without this section.

### You are not the only writer

Multiple autonomous sessions can be running against these repos **right now**, writing to the
same `main` branch. This is not hypothetical: three `claude --dangerously-skip-permissions -r`
processes were live simultaneously across 2026-07-31/08-01, and one session's commit swept up
another session's *staged-but-uncommitted* edit alongside unrelated files. Commits and pushes can
land between two consecutive `git log` checks.

- **`git status` clean and `git log` matching what you expect are snapshots, not facts.** Both
  can go stale in the seconds it takes you to read them and act. Do not build a plan on "the tree
  is clean" or "nothing is unpushed" persisting past the moment you checked.
- **Stage only the files you touch, by name.** Never `git add -A`, `git add .`, or `git commit -a`
  — any of them can sweep a peer session's staged work into your commit.
- **Commit promptly.** Do not leave edits staged or uncommitted while you go do something else;
  that gap is exactly how the commingled commit above happened.
- **If a file changes underneath you, re-read it before editing it.** Do not edit or overwrite
  from a copy you read a few minutes ago — diff or re-read first.
- The port/cache collisions called out in Tier 1c (`8196`/`8197`,
  `/tmp/replay-determinism-cache.json`) are a symptom of this same fact, not a separate hazard.

### Three git roots

| Path | Remote | Notes |
|---|---|---|
| `generals-dx8wasm/` (this repo) | `origin` → `fadi-labib/generals-dx8wasm` (private) | The integration repo. Branch `main`. |
| `dx8wasm/` (sibling, `../dx8wasm`) | `origin` → `fadi-labib/dx8wasm` (private) | The clean-room D3D8-on-WebGL2 SDK. Branch `main`. |
| `generals-dx8wasm/engine/GeneralsX` (submodule) | `fork` → `fadi-labib/GeneralsX` · `origin` → **`fbraz3/GeneralsX` (upstream)** | Branch `wasm-build`. |

🚨 **The submodule's `origin` is upstream and must never be pushed to.** Push the engine with
`git -C engine/GeneralsX push fork wasm-build`. A submodule change is two commits: the
submodule's own, then a pointer bump in this repo.

The SDK is a **sibling directory, not a submodule**, and several harnesses import across the gap
by relative path (e.g. `coverage-dump-test.mjs` imports
`../../dx8wasm/web-runtime/otel/ndjson-to-otel.mjs`). The two checkouts must sit side by side
under the same parent.

### GitHub identity — the trap that costs an hour

All GitHub operations use the **personal** account `fadi-labib`. A `GH_TOKEN` environment
variable is set on this machine and authenticates as the **work** account, which makes it `gh`'s
active account and **overrides the keyring**, so `gh auth switch` alone is not sufficient. The
symptom is a *misleading* `remote: Repository not found` / HTTP 404 on push — GitHub returns 404
rather than 403 for a private repo the caller cannot see, so it reads as "the repo does not
exist."

```bash
# verify who you actually are before any push
env -u GH_TOKEN -u GITHUB_TOKEN gh api user --jq .login     # must print: fadi-labib

# and prefix git/gh operations
env -u GH_TOKEN -u GITHUB_TOKEN git push origin main
```

`gh auth status` alone will not reveal this — it lists both accounts, and you have to read which
one says `Active account: true`.

### Commit rules

Author every commit as `Fadi Labib <github@fadilabib.com>`. **Never** add a `Co-Authored-By`
line or any AI attribution. This is not a preference — `scripts/ci.sh` fails the build on either
violation, windowed to the last 20 commits.

### The real cost of the feedback loop

Plan around these numbers; they are why several tasks in the last program were split or
re-scoped:

| Operation | Cost |
|---|---|
| Game boot to a usable state (menu / in-game) | **90–180 s** |
| Release engine build, cold | tens of minutes |
| Release engine build, incremental | ~16 s |
| A single capture gate | one boot + overhead |
| `CI_HEAVY=1` full pass | build + ~6 boots |

Two rules that follow from those numbers:

1. **Captures need `CAPGPU=1`.** SwiftShader software rendering has hidden real render bugs on
   this project more than once — the late-game slowdown was render-masked by it, and the empty
   device caps producing blocky textures went unseen. Most harnesses refuse to run without
   `CAPGPU=1` unless you set `GX_ALLOW_SWIFTSHADER`.
2. **Never launch a long run in the background and wait for a notification.** Five agents on the
   last program each burned hours that way. Run it in the foreground and let the command return,
   or redirect to a file and poll the file with bounded sleeps. Backgrounding is fine for the
   *game server*, which must outlive the capture — kill it by PID afterwards.

---

## How to run the gates

A handover is useless if the reader cannot reproduce the current state.

### Browser-free (seconds, run these constantly)

```bash
cd /home/fla/projects/personal/generals-dx8wasm
bash scripts/ci.sh              # submodule cleanliness, authorship, SPDX, 2 unit suites
```

That fast path is exactly what `.github/workflows/ci.yml` runs. Its two suites are
`web-runtime/cdp-input-test.mjs` (CDP click-helper event sequence) and `web-mp/broker-test.mjs`
(the local signaling broker, spawned and reaped by the script).

The SDK has its own, independent gate:

```bash
cd /home/fla/projects/personal/dx8wasm
bash scripts/ci.sh              # check.sh guardrails + emcc pin + packer selftest + npm test + 31 GPU smokes
bash scripts/check.sh           # just the 4 mechanical guardrails, incl. the 32-bit-clock-cast one
node web-runtime/test/phase2.gpu.test.mjs   # the 31 smokes alone
```

**The smoke count is 31**, derived as 34 `add_executable` targets minus `conformance`,
`minigame` and `spin_demo` (which are not pixel-tuple smokes). Three separate agents
independently miscounted this as 30; `ROADMAP.md` now states the derivation so the number is
self-checking.

### The capture harnesses (real GPU + a built engine)

First build the engine once. **`Release` is not the default** — `build-engine.sh` builds Debug
into `build/wasm-engine` unless told otherwise, and a Debug wasm is 74.6 MB at 24–35 FPS versus
Release's 8.6 MB at 60 FPS.

```bash
cd /home/fla/projects/personal/generals-dx8wasm
BUILD_TYPE=Release scripts/build-engine.sh z_generals
export CAPGPU=1 GX_BUILD_DIR=build/wasm-engine-release
```

Then either run the whole heavy path, which starts and reaps its own servers:

```bash
CI_HEAVY=1 bash scripts/ci.sh
```

…or drive one gate at a time. The gates are **not uniform about who starts the game server** —
this is the trap that kept the heavy path from ever completing:

| Gate | Server | Invocation |
|---|---|---|
| `options-roundtrip-test.mjs` | expects one **already running** on `:8152` | `node web-runtime/options-roundtrip-test.mjs http://127.0.0.1:8152/` |
| `touch-gadget-test.mjs` | expects one **already running** on `:8152` | `node web-runtime/touch-gadget-test.mjs` |
| `user-data-test.mjs` | **spawns its own** (`:8131`) | `node web-runtime/user-data-test.mjs` |
| `mp-mesh-n.mjs` | **spawns its own** (`:8133`) | `node web-runtime/mp-mesh-n.mjs` |
| `replay-determinism-test.mjs` | **spawns its own** (`:8196` record, `:8197` playback) | `node web-runtime/replay-determinism-test.mjs` |
| `coverage-dump-test.mjs` | expects one per scenario; `MAP`/`EXTRA` are read once at server startup, so three scenarios need three servers | see below |

Start a server by hand like this:

```bash
GX_BUILD_DIR=build/wasm-engine-release PORT=8152 node scripts/serve-game.mjs &
# in-game instead of the menu: MAP='Maps\Alpine Assault.map'
# a campaign mission:          MAP='maps\USA01.map' EXTRA='-campaign'
```

Ad-hoc screenshot + console capture (the `.log` also carries `[EXCEPTION] …` lines for uncaught
page exceptions):

```bash
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8152/ /tmp/shot.png 120000
```

Regenerating `D3D8-MEASURED-GAP.md`, and rebuilding it from cache with no boot at all:

```bash
MENU_URL=http://127.0.0.1:8190/ SCENARIOS=menu CAPGPU=1 node web-runtime/coverage-dump-test.mjs
node web-runtime/coverage-dump-test.mjs --help    # prints all three MAP/EXTRA/PORT triples
REGEN_ONLY=1 node web-runtime/coverage-dump-test.mjs
```

The full harness inventory with one line per file is `web-runtime/README.md`; the
what-each-proves table is `OPEN-ITEMS.md` §"Test harnesses".

---

## Tier 1 — verification gaps in what was just built

Things written, but not proven. These are cheap relative to their risk, because the code already
exists and only the evidence is missing. Ordered by value per unit cost.

### 1a. `CI_HEAVY=1` is one commit-generation stale
See **Start here #1**. `OPEN-ITEMS.md` §4c, lesson `OQ-07`.
*Note that `OQ-07` in the lessons library still reads "has never been demonstrated green" — that
entry predates `95abf40` and is stale; `OPEN-ITEMS.md` §4c is correct.*
**Cost:** one build + ~6 boots. **Unblocks:** trusting the heavy gate for a release.

### 1b. The GitHub workflow has never executed on a runner
`.github/workflows/ci.yml` exists and was verified by reading; Actions has never run it. In
particular `npm --prefix web-runtime ci` against a clean container is **reasoned, not observed**,
and the fast path's SPDX and authorship checks have only ever run on this box.
**First action:** push any branch and watch the `ci` workflow, or force it:
```bash
env -u GH_TOKEN -u GITHUB_TOKEN gh workflow run ci --ref main
env -u GH_TOKEN -u GITHUB_TOKEN gh run list --workflow ci --limit 3
```
**Cost:** minutes. **Risk if skipped:** a green local gate and a permanently red remote one, or
worse, a workflow that silently never triggers. `OPEN-ITEMS.md` §4c.

### 1c. One green determinism pair, not a series
The gate passes for the right reasons — `replay.crc_compared=8` over 4233 logic frames, zero
`replay.crc_mismatch`, `tel.dropped` absent, `seq` contiguous, `malformed=0`. But it is **one**
record→playback pair. Two residual soft spots, neither blocking:
- a mid-run **tail truncation** is invisible to `seq` contiguity by design (the drain leaves a
  record queued and Chrome is killed at the end of the wait), so a mismatch in the final seconds
  may never reach the console;
- concurrent sessions still collide on the default ports (`8196`/`8197`) and the default cache
  file (`/tmp/replay-determinism-cache.json`) — see "You are not the only writer" above; this is
  the same hazard, not a separate one.

**Accuracy note that keeps re-breaking:** the playback covered **~6 CRC comparisons, not 40**.
This build multiplies the CRC interval by 6 under `__EMSCRIPTEN__` (`GameLogic.cpp:3856`), so
comparisons happen every ~600 logic frames. The threshold in the harness is correspondingly
`>1200` frames, not `>200`. Older reports say "40 intervals" and "`>200`" — both wrong; see
`CC-14`.
**First action:** free with Start here #1. Otherwise
`CAPGPU=1 GX_BUILD_DIR=build/wasm-engine-release node web-runtime/replay-determinism-test.mjs`
twice. **Cost:** two boots per pair. `OPEN-ITEMS.md` §4c, lesson `OQ-06`.

### 1d. The determinism harness's own code was never reviewed
See **Start here**, third action. Every other deliverable in the program went
implementer → review → fix-loop until clean; this file got fix-round re-reviews of specific
findings but never a review of the file. **Cost:** reading only.

### 1e. Two of three measured D3D8 scenarios are not first-party live captures
`D3D8-MEASURED-GAP.md` is honest about this per section, but read the provenance carefully — the
three are not equivalent:

| Scenario | Provenance |
|---|---|
| menu | **live** this pass (`8dc4f92`) |
| campaign | captured live *by this harness* in a different session, replayed from its cache |
| skirmish | **hand-transcribed** from a prior agent's stdout — the genuinely weak one |

Only skirmish is a transcription. Re-deriving it is one server plus one capture:
```bash
GX_BUILD_DIR=build/wasm-engine-release MAP='Maps\Alpine Assault.map' PORT=8191 node scripts/serve-game.mjs &
SKIRMISH_URL=http://127.0.0.1:8191/ SCENARIOS=skirmish CAPGPU=1 node web-runtime/coverage-dump-test.mjs
```
Every cached entry does pass the same `assertScenarioSane()` gate a live capture passes
(`malformed===0`, spine-alive, `seq` contiguity), so this is a provenance gap, not an unchecked
one. **Cost:** one boot.

**While you are there — a real cross-repo drift, found writing this handover.** The game repo's
regenerated doc now carries `D3DRS_PATCHSEGMENTS` = **40175** and `D3DRS_FILLMODE` = **19411**
(menu 8667/4334), because `8dc4f92` re-captured the menu live. The SDK's
`docs/measured-gap.json` and `docs/CONFORMANCE.md` still carry the pre-recapture **40138** and
**19392** (menu 8630/4315) and were never re-synced. Both are internally consistent; they are
one capture apart. Whoever touches this next should re-sync the SDK side and say which capture
it reflects. **Cost:** minutes, no boot.

### 1f. No pump regression test can exist under the current smoke topology
This is the structural one, and it is worth understanding before trusting the SDK's smokes.

The bug that killed the telemetry spine was `(uint32_t)emscripten_get_now()`. **Under `-pthread`,
Emscripten defines `emscripten_get_now()` as `performance.timeOrigin + performance.now()`**
(~1.7e12 ms), which does not fit in `uint32_t` and **saturates** to `0xFFFFFFFF` under wasm's
non-trapping float→int conversion. The rate-limit gate latched shut on frame one, permanently.

No test could catch it: **the SDK's smoke targets link without `-pthread`** (they get
`DX8_WEBGL_LINK`, which has no `-pthread`, and no smoke target adds it), where
`emscripten_get_now()` is plain `performance.now()` — a small value that fits fine. The shipped
engine links **with** `-pthread`. Unit test and production build were running different clocks.
Worse, the smoke never called the function at all — it was dead-stripped.

So that bug class is guarded **only** by `dx8wasm/scripts/check.sh` guardrail 4, a regex over
`git ls-files`. It catches `(uint32_t)`/`(DWORD)`/`(unsigned)`/`(int)`/`static_cast<uint32_t>`
and friends adjacent to the clock calls. **It cannot catch implicit narrowing** — an assignment
or return that narrows with no cast token present, arguably the likeliest accidental form — nor
`#define` aliases, nor untracked files.

A real regression test needs a second `-pthread` backend library (wasm-ld will not mix atomics
into a non-`--shared-memory` link), `PROXY_TO_PTHREAD`, COOP/COEP headers from the smoke server,
and a wider `report_pixel` contract. That was scoped and deliberately not built.
**First action:** read `dx8wasm/scripts/check.sh` guardrail 4 and its in-file HAZARD comment,
which documents the four iterations it took to get the comment-stripping rule safe (`TV-09`).
Do not "simplify" it — three successive safety arguments there were each defeated by an ordinary
C++ construct. **Cost:** the test is a day-plus of build-system work; knowing the gap is free.

---

## Tier 2 — defects found but not fixed

### 2a. The first click of a fresh session is eaten — RESOLVED, see Start here #2
`OPEN-ITEMS.md` §1d, `INPUT-WALL-wasm.md` §"RESOLVED 2026-08-01", lesson `CC-08`. Root cause: a
hidden-menu reveal gate needing ~20 px of pointer movement, not a swallowed click and not a
per-click defect. Settled in `e28e9f8` — see Start here #2 for the full A/B result. What remains
(the unapplied workaround change and the untested real-user question) is listed there too.

### 2b. Why push-button taps ever worked is still unexplained
The checkbox fix (`5f64705`) closed the user-facing defect but left a question open: while
`touch-controls.js` emitted `MouseEvent`s **only**, push-button taps activated anyway (4/4 on
OPTIONS, then ACCEPT). SDL's own touch→mouse synthesis is the obvious candidate, but
`touch-controls.js` calls `stopImmediatePropagation()` on the touch events precisely to suppress
it — so that cannot be the answer. Some second input path is carrying those taps and nobody has
characterised it.
**Why it matters:** an uncharacterised input path is a trap for anything built on top of touch,
and it is the kind of thing that resurfaces as a platform-specific regression.
**First action:** in a `?touch=1` session, log which listeners actually receive a synthesized
mouse-only event (the page-side listeners are enumerable; the engine's are installed by
`Emscripten_set_pointer_event_callbacks` in `SDL_emscriptenevents.c` and stored as
`target.sdlEventHandlerPointerGeneric`). **Cost:** one boot plus reading.
*Note: lesson `OQ-02` still describes the checkbox as unfixed and blames a zero-gap down/up.
That entry was superseded by `EW-18` and the correction appended to `CC-09`; the zero-gap
hypothesis is retired. `OPEN-ITEMS.md` §1d is correct.*

### 2c. The three latent build/config defects — **all fixed**
`OPEN-ITEMS.md` §4d. All three closed on 2026-07-31 (engine `9ee6df596`, SDK `bc7ae37`): the
`dx8wasm_backend` include-order flag loss, the telemetry pump sitting after the context-loss
early return, and the dead `.gitignore` rule. The section is kept because **the trap outlives
the fix** — read it for the mechanism, not for work. Nothing to do here.

### 2d. Still-open items that are genuinely defect-shaped
Not from this program, but they belong in the same mental bucket:
- ⚠️ **`emscripten_proxy_async failed` abort** under rapid focus/tab churn. Two live
  un-distinguished hypotheses: OOM against the fixed 3.5 GB heap, or an abort downstream of an
  earlier unlogged crash on the engine pthread. `OPEN-ITEMS.md` §1b, lesson `OQ-04`.
  **First action:** capture console from page load through the crash under real (not headless)
  conditions — that repro has never been achieved, which is the whole blocker.
- ⚠️ **No sim/render pause while hidden**, untested against a live multiplayer match (lockstep
  peers keep sending while you are hidden). Likely unnecessary — `requestAnimationFrame` stops
  and the accumulator is clamped to one frame — but untested. `OPEN-ITEMS.md` §1b.
- ⚠️ **MP peer-liveness recovery** may have a surviving edge case: `_waitOpen` short-circuiting
  on a stale `_open === true` while the `RTCPeerConnection` sits `"disconnected"` without firing
  `DataChannel.onclose`. Not independently reproduced. Lesson `OQ-01`.
  **First action:** force ICE `disconnected` via network-condition throttling in a headless
  multi-peer test, *without* a full close.

---

## Tier 3 — pre-existing roadmap work this program deliberately did not touch

This is where the remaining *feature* work is. Tiers C and D of the close-the-backlog plan cover
most of it.

### 3a. The 2 GB asset bundle — sole blocker for mobile viability
`OPEN-ITEMS.md` §1c and §4b, [`ASSET-SIZE.md`](ASSET-SIZE.md), lessons `AP-01`, `OQ-05`.

**Why it matters, precisely:** Emscripten preloads the asset bundle into **MEMFS, which is RAM**,
so the fixed heap must exceed the preload — `-sINITIAL_MEMORY=3758096384` (3.5 GB, fixed,
non-growable) against a 2.0 GB `assets.data`. No phone browser hands out 3.5 GB. `ALLOW_MEMORY_GROWTH`
is **not available**: with pthreads + WebGL2, growable shared memory is exposed as a *resizable*
`ArrayBuffer`, and WebGL rejects typed-array views of those. So mobile is not blocked by the
constant — it is blocked by assets being copied into RAM wholesale. BYO does not help; it copies
OPFS → MEMFS too.

The engine itself is fine small: a Release build at `GX_HEAP_MB=1024` boots with BYO assets
mounted. The blocker is confined to asset delivery.

The bundle is **not made of features** — stripping campaign or videos saves essentially nothing.
It is made of uncompressed encodings: `.wav` 817.9 MB raw PCM, `.tga` 253.3 MB. WAV→MP3
(~−720 MB) and TGA→DDS (~−200 MB) take 2.1 GB → ~1.2 GB using formats the engine already decodes.
Measured dead ends: gzip on the WAV data is 1.12×; compiling features out is bounded at
~100–300 KB gzipped.

**The decisive experiment, before any tooling** (this is Tier C step 1 of the plan): transcode
**one** audio archive to MP3 **keeping the original `.wav` filenames** — relying on FFmpeg's
content-sniffing — boot a skirmish, and listen. That single result decides whether the 720 MB is
available before a repacker gets written, and it settles the filename fork (`.ini`/`.w3d`
reference names, so either keep names and swap payloads, or add an extension fallback in the
loaders). **Cost:** half a day for the experiment; the repacker is a multi-day project.
**Unblocks:** all of mobile.

### 3b. A live 3–4 player match through the lobby GUI
`OPEN-ITEMS.md` §3. The **transport** is proven 26/26 (`mp-mesh-n.mjs`: full-mesh formation,
broadcast fan-out from every peer, every ordered joiner↔joiner unicast pair, drop/rejoin) — and
running it is what surfaced the phantom-peer bug. Driving four instances through the lobby GUI
into a live match is not proven. The lobby above the transport is stock retail code, so the risk
is lower than it was.
**First action:** `web-runtime/mp-2p.mjs` already drives a real 2-player match through the lobby
GUI end to end. Extend it to N instances — that is the entry point, not a new harness.
**Cost:** one to two days including boot latency (four concurrent 3.5 GB instances is itself the
constraint; memory pressure at that scale is a plausible source of `2d`'s abort).

### 3c. The save/load and replay menu UIs
`OPEN-ITEMS.md` §1 (Tier D tasks D1/D2 in the plan). Storage is **fixed and verified** —
`/gxuser` IDBFS, flush at save and replay close, `user-data-test.mjs` proves write → flush →
reload → read. What is missing is only the specific click sequence through the menus.
**First action:** `options-roundtrip-test.mjs` is the working recipe — Main Menu → Options →
toggle → Back, driven by CDP-synthesized clicks and asserted from `Options.ini`. Copy its
pattern onto the Save/Load and Replay buttons; the input wall that made this impossible is down.
**Cost:** a day each, mostly coordinate discovery against real 1280×800 captures.
**Depends on:** 2a — resolved, see Start here #2. The cause is known and the existing workaround
(a throwaway priming click) was deliberately left in place, so copy that same priming click into
your harness too.

### 3d. Late-game performance
`OPEN-ITEMS.md` §5. Per-frame logic scales with unit count: ~2 ms → ~6 ms in the `-stress` repro.
Playable, dips in big battles. **Real on GPU, render-masked in SwiftShader** — do not try to
measure it under software rendering. Optimization deferred deliberately.
**First action:** the telemetry spine now exists for exactly this. `frame.logic` and
`frame.client` spans are emitted per engine update and reduced to per-key statistics by
`dx8wasm/web-runtime/otel/ndjson-to-otel.mjs` — a real profile is now a capture away rather
than an instrumentation project. `TELEMETRY.md` has the reading instructions.
**Cost:** measurement is cheap now; the optimization is open-ended.

### 3e. Reconnect under real packet loss
`OPEN-ITEMS.md` §3. Clean drop/rejoin is covered; lossy links are not — the ICE-restart path
only runs when a connection actually degrades. **First action:** CDP network-condition
throttling in `mp-mesh-n.mjs` (same mechanism as `2d`'s third bullet). **Cost:** a day.

### 3f. A real device to judge touch feel
`OPEN-ITEMS.md` §2. Gesture→event mapping is verified 27/27 through real multi-touch CDP, but the
tunables came from Android/iOS hardware and a browser adds its own latency on a letterboxed
canvas: `LONG_PRESS_MS` (600), `PINCH_STEP_RATIO` (0.03), `PAN_GAIN` (1.0), `EDGE_SCROLL_FRAC`
(0.015), `GESTURE_THRESHOLD` (12 CSS px ≈ 3 mm). `?touchdebug=1` shows an overlay naming each
recognised gesture, which makes reporting back easy; `?touch=1` forces the layer on for DevTools
emulation, `?touch=0` disables it.
**Blocked on 3a** — the build almost certainly cannot start on a phone at all until the asset
bundle shrinks. Also unaddressed: on-screen command buttons for actions that need a keyboard on
desktop. **Cost:** an afternoon with a phone, once 3a lands.

### 3g. Smaller things that are cheap and easy to lose
- ⏸️ **Bink/FFmpeg cinematics** — decode+render verified headless (`video-test.mjs`); never
  confirmed in a live tab. **Parked at the user's direction** ("videos not important for now").
- 🔧 **Static-host MP falls back to a public broker.** The private on-origin broker
  (`web-mp/broker-server.mjs`) only works when you self-host the page; `build-static.mjs` falls
  back to public brokers — a dependency you do not control. `DISTRIBUTION.md`.
- ⚠️ **The BYO folder picker is manual by nature** — it needs a real user gesture and a real
  install, so it cannot be automated. Verify by hand:
  `BYO=1 node scripts/build-static.mjs`, serve, import your Zero Hour folder, confirm it boots.
- **The `UTF8ToString` class of missing runtime export** was audited for one symbol only
  (`TV-17`, `OQ-09`). Other non-default Emscripten runtime helpers may carry the same gap, which
  would mean a smoke that fails cannot report *why*.

---

## Traps this project has already sprung

The full library is
[`RESULTS-2026-07-31-telemetry-verification-program.md`](RESULTS-2026-07-31-telemetry-verification-program.md)
— 84 lessons with stable IDs. These are the handful most likely to bite in a first week. Read
the entry, not the summary.

| ID | The trap, in one line |
|---|---|
| `EW-01` | `emscripten_get_now()` changes semantics under `-pthread`; a 32-bit cast of it saturates and latches, and no smoke can reach the bug (Tier 1f). |
| `DG-07` | A `Get*` stub returning a plausible `0` is **worse** than one that fails — the engine *restores* the zero. This blanked the entire UI at Detail=High. Stubs must fail loudly. |
| `TV-10` | `grep -rLl` combines two contradictory flags and **silently inverts** the result. This is a **GNU grep** flag-combination hazard, not a `ugrep` quirk — the wrong attribution is still in circulation in older reports, and believing it would license reintroducing `-Ll` on the reasoning "CI has GNU grep, so we're fine". The shipped form is a bare `-rL`. |
| `TV-09` | A comment-stripping rule is only safe if its token can neither be preceded nor followed by code on the same line. In C++, `//` at line start is the **only** form that qualifies. Four iterations proved it; do not simplify `check.sh`. |
| `TV-19` | A CDP-injected `Module.preRun` hook is **silently orphaned** if the page later does `var Module = {…}` — the object is replaced wholesale, no error, just an absent side effect. |
| `EI-03` | A silent black world with a live HUD and an advancing clock means **"the map did not load"**, not a rendering fault. `DEBUG_CRASH` compiles out of Release, so there is no error to find. |
| `EI-07` | A skirmish is classified as **multiplayer** for replay-recording purposes, so CRC cadence comes from the `generateForMP` branch — and this build multiplies the interval by 6 under `__EMSCRIPTEN__`. |
| `EW-18` | SDL3's Emscripten backend binds **pointer** events only. A hand-constructed `MouseEvent` is invisible to the engine; CDP's native dispatch produces *both*, which is why the mouse gate worked where the touch layer could not. |
| `TP-08` | A gate nobody has watched pass must not be treated as passing. This program found four separate assertions or guardrails that could not fail. |
| — | **Worker logging is invisible.** The engine's main loop runs on a pthread (a Web Worker under `PROXY_TO_PTHREAD`); plain `fprintf(stderr)` reaches **nobody** a page-attached CDP harness can see. Use `dx8wasm_tel_log`/`_counter`/`_span`, not another hand-rolled `MAIN_THREAD_EM_ASM`. This cost three instrumentation passes that appeared to show "no code executing at all". |
| — | **The five-agent stall.** A long run launched in the background delivers its completion notification to the controller, never to the agent that spawned it. Foreground, or poll a file with bounded sleeps. |

---

## Known staleness in existing docs (reported, not edited)

This handover is additive; nothing existing was modified. Four things a reader should know are
out of date:

1. **`RESULTS-…-program.md` `OQ-07`** says the heavy CI gate "has never been demonstrated green".
   It has, once (`95abf40`); `OPEN-ITEMS.md` §4c is correct.
2. **`RESULTS-…-program.md` `OQ-06`** says the determinism gate "is not yet wired into `ci.sh`'s
   heavy list". It is (`95abf40`).
3. **`RESULTS-…-program.md` `OQ-02`** describes the touch checkbox as unfixed and attributes it
   to a zero-gap down/up. Fixed in `5f64705`; the zero-gap hypothesis was retired by the
   `TOGGLE_VIA` A/B. The same file's `EW-18` and the appended correction to `CC-09` are right —
   `OQ-02` is the stale copy.
4. **`INPUT-WALL-wasm.md`'s closing "Related" bullet** still summarises "Check box tap: never
   registers, cause unresolved" — contradicted by the "RESOLVED 2026-07-31" section higher in the
   same file.

Also, as noted in Tier 1e, the SDK's `docs/measured-gap.json` and `docs/CONFORMANCE.md` are one
capture behind this repo's `D3D8-MEASURED-GAP.md` (40138/19392 vs 40175/19411).

**Precedence rule for anything contradictory:** the program ledger
(`.superpowers/…/progress.md`) is the latest and most complete record and wins on facts, but it
is git-ignored — so where it and a committed doc disagree, fix the committed doc rather than
citing the ledger.
