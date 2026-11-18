<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Field Telemetry + Gameplay Dataset — Implementation Plan (DEFERRED)

> **Status: planned 2026-11-18, deliberately not started.** Kept for the future at the owner's
> request. Nothing here is built, deployed or collecting data. Re-check the vendor limits below
> before starting; they were read from pricing pages on 2026-11-18.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep, from consenting players of the public build, as much as possible of what the engine
and page already measure, plus each match's replay. The data must be correlated frame-exactly and
kept long term on the owner's local storage, for two uses:
1. **Training models later.** Gameplay, input and performance: the main purpose.
2. **Field debugging.** Reports such as OPEN-ITEMS §0p ("cursor moves, clicks do nothing"), where
   the page watchdog's verdict is lost when the tab closes.

**Architecture:**
1. **Browser.** Gzips 60 s batches of the raw telemetry stream (`CompressionStream`, no library)
   and sends them, plus the replay file at match end.
2. **Relay.** A small relay (Cloudflare Worker preferred; a Vercel function also works) holds the
   storage credential, caps size, rate-limits, drops IPs and writes each batch as an object to
   Cloudflare R2.
3. **Owner's PC.** A monthly `rclone` timer pulls everything to local storage and deletes it from
   R2. This is outbound only; no home-network exposure (owner's LAN rules).
4. **Optional.** The relay forwards a small summary (watchdog verdicts, errors) to Honeycomb for
   live debugging.

**Why not an observability SaaS as the store:** Honeycomb free is 20M events/month, and the raw
stream is 162 records/s, so it fits only about 34 player-hours a month. Its only data-access API
found (Query Data) is Enterprise-only and returns query results, not raw records. Observability
retention is 14–60 days. Object storage keeps everything, and R2 egress (the monthly download) is
free.

## Measured volume (2026-11-18, Release `a52b8e7c9`, live skirmish, 60 s)

| | |
|---|---|
| Records | **162/s** (`frame.client` 60/s, `frame.logic` 30/s, `logic.frame` 30/s, GL gauges 1/s, …) |
| Size | 57 bytes/record → **33.4 MB raw per player-hour** |
| Gzipped | **3.7 MB per player-hour** (9.0×) |
| Replay | ~360 KB per 2.5 min before gzip (from the replay-determinism gate) |

## Free-tier fit (re-check before starting)

| Resource | Free allowance | Fits |
|---|---|---|
| R2 storage | 10 GB-month (Standard) | ~2,700 player-hours/month with monthly pull-and-delete |
| R2 Class A ops (writes) | 1M/month | ~16,000 player-hours (60 s batches) |
| R2 egress | free, all classes | the monthly download costs nothing |
| Workers requests | 100k/day | ~1,600 player-hours/day |
| Beyond free | R2 $0.015/GB-month | stays cheap if the game gets popular |
| Alternative | Backblaze B2: 10 GB free, then $6.95/TB-month; free egress capped at 3× stored | |

## Correlation model (verified in code 2026-11-18)

- **Replay:** every command is stamped with `TheGameLogic->getFrame()`
  (`GeneralsMD/Code/GameEngine/Source/Common/Recorder.cpp`, `writeToFile`). The header holds
  wall-clock start and end (`time_t`, 1 s) and the frame count.
- **Engine telemetry:** no per-record timestamp. A session-wide `seq` (dx8wasm
  `runtime/telemetry/telemetry.cpp`) and a `logic.frame` gauge every frame
  (`GameEngine.cpp`, `GX_TEL_GAUGE("logic.frame", …)`). A record belongs to the frame of the last
  `logic.frame` before it in `seq` order.
- **Join:** replay command at frame N ↔ telemetry between `logic.frame = N` and `N+1`, exact to
  33 ms. Multiplayer is lockstep, so the same frame numbers line up across every player of a match.
- **Missing, added by this plan:** a frame↔wall-clock anchor, session and match IDs, explicit gap
  accounting, and page events in the same time base.

## Privacy and consent (must hold before any data leaves a browser)

- **Explicit opt-in**, not opt-out: model training is a separate purpose from debugging (GDPR), and
  there are EU players. Default off. The choice is stored per browser and reversible in the About
  panel.
- **Random session ID only.** No player name, no room key, no host code, no IP (the relay never
  stores `CF-Connecting-IP`), no user agent beyond browser family and version.
- **Strip from uploads:** MP chat, lobby names and anything typed. Replays include player names in
  the slot list; replace them with `P1..P8` before upload.
- **About panel:** a short "what is collected and why" note and a contact for deletion requests
  (by session ID, which the panel shows).

## File map

| File | Change |
|---|---|
| dx8wasm `runtime/telemetry/telemetry.cpp` | emit a `clock.anchor` gauge once a second: performance-clock ms paired with the current flush |
| engine `GameEngine.cpp` | emit `match.id` (log record) at match start; `logic.frame` is already there |
| engine `Recorder.cpp` | expose the finished replay path to the page at match end (`gxReplayReady(path)`) |
| `web/telemetry.js` | session ID, consent gate, 60 s gzip batching, upload with retry, gap accounting |
| `web/game-html.mjs` | stamp page events (watchdog, wizard) with `performance.timeOrigin + now()`; About-panel consent toggle |
| `web/replay-upload.js` (new) | read the replay from IDBFS at match end, anonymise names, gzip, upload |
| `relay/` (new) | Cloudflare Worker: validate, cap, rate-limit, write to R2 |
| `scripts/telemetry-pull.sh` (new) | `rclone` pull + delete + verify, plus the systemd timer unit |
| `web-runtime/telemetry-upload-test.mjs` (new) | end-to-end gate against a local relay stub |
| `docs/TELEMETRY.md` (new) | data format, consent text, retention, how to query |

## Tasks

### Task 1: Correlation fields (no upload yet)
- [ ] `clock.anchor` gauge: `{"k":"gauge","n":"clock.anchor","v":<performance ms>}` once per flush,
      on the engine thread, next to `logic.frame`.
- [ ] `match.id` log record at match start: hash of (replay start time, map, seed, slot count).
- [ ] Page events get `t = performance.timeOrigin + performance.now()`: the same base as the anchor,
      so each one maps to a frame within ~33 ms.
- [ ] Gate: a CI check that a skirmish shows ≥1 anchor per second, one `match.id`, and contiguous `seq`.

### Task 2: Consent and identity
- [ ] About-panel toggle "Share anonymous gameplay data to help train game AI", default off, with the
      data note.
- [ ] Random session ID (128-bit, `crypto.getRandomValues`), shown in the panel for deletion requests.
- [ ] Gate: with consent off, no network request leaves the page (checked by request interception).

### Task 3: Batch uploader
- [ ] Each batch: `{session, build: {game, engine, sdk}, browser, seqFrom, seqTo, droppedSoFar}` header
      plus the NDJSON lines, gzipped via `CompressionStream('gzip')`.
- [ ] 60 s cadence plus a flush on `visibilitychange`/`pagehide` (`fetch` with `keepalive`).
- [ ] Bounded retry queue (memory only, drop oldest past N MB, and count what was dropped).
- [ ] Gate: batches arrive in order, `seq` is contiguous across batches, and the upload throughput
      stays under budget during a skirmish (no frame-time regression in perf-guard).

### Task 4: Replays
- [ ] At match end, read `/gxuser/Replays/*.rep`, replace slot names with `P1..P8`, gzip, upload with
      `match.id`.
- [ ] Gate: an uploaded replay plays back with 0 CRC mismatches (reuse the replay-determinism harness).

### Task 5: Relay
- [ ] Cloudflare Worker. `POST /v1/batch` and `POST /v1/replay`. Size cap, per-session rate limit,
      origin check, header validation. Writes to `r2://<bucket>/v1/<yyyy>/<mm>/<dd>/<build>/<session>/<seqFrom>.ndjson.gz`.
- [ ] Never logs or stores IPs. The R2 token lives only in the Worker's secret store.
- [ ] Gate: a local `wrangler dev` stub plus the CI test from task 3.

### Task 6: Local archive
- [ ] `scripts/telemetry-pull.sh`: `rclone copy` the previous month, verify object count and sizes,
      then delete those objects from R2.
- [ ] A systemd user timer on the owner's PC, monthly. Outbound only.
- [ ] A per-month manifest (sessions, matches, builds, byte counts, gaps) written next to the data.

### Task 7: Optional live debugging
- [ ] The relay forwards watchdog verdicts and errors to Honeycomb (free, 20M events/month). Summary
      only, never the raw stream.

### Task 8: Docs and release
- [ ] `docs/TELEMETRY.md`: schema, correlation recipe (replay frame ↔ `logic.frame` ↔
      `clock.anchor` ↔ page `t`), consent text, retention, deletion.
- [ ] Update `OPEN-ITEMS.md` §0p: it closes once a field report arrives with its verdict.

## Open decisions (owner)

- Cloudflare R2 (recommended) vs Backblaze B2.
- Relay on Cloudflare Workers (same account as R2) vs Vercel (where the site already is).
- Local storage location and size for the archive.
- Whether to include Honeycomb at all (task 7).
- Final wording of the consent text.

## Accounts and secrets the owner provides

- A Cloudflare account, an R2 bucket and an R2 API token scoped to that bucket (stored as a
  Worker secret, never in the repo or page).
- Optional: a Honeycomb ingest key.

## Related

- OPEN-ITEMS §0p (the click report this would have captured), §0o (the watchdog).
- `docs/LLM-GENERAL.md`: the LLM General work; replays and frame-aligned state are the natural
  training and evaluation data for it.
