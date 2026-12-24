<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Gameplay-dataset relay (Cloudflare Worker)

The receiving end of the anonymous field data. A game page built with `DATASET_RELAY_URL` collects it
**on by default** (the public site is not built that way as of 2026-12-24), with one switch per stream (errors, watchdog snapshots, replays, results) in its notice and About panel. At
the end of each match it sends an anonymised replay plus a small JSON sidecar (with the match
result), and, rarely, an input-watchdog snapshot or an error report. This Worker checks each upload and writes it to the R2 bucket
`gx-gameplay-dataset`. Once a month `scripts/dataset-pull.sh` moves everything to the maintainer's
own storage (docs/DATASET.md, "Local archive").

What it accepts and the key layout: docs/DATASET.md, "Field collection". What players are told:
docs/PRIVACY.md and the notice text in `web/dataset.js`.

| File | What |
|---|---|
| `src/worker.mjs` | the Worker: `POST /v1/replay`, `POST /v1/snapshot`, `POST /v1/error`, `GET /v1/config`, CORS preflight |
| `src/config.mjs` | parses the `STREAM_CONFIG` var into per-stream switches (`GET /v1/config`) |
| `src/budget.mjs` | `BudgetCounter` Durable Object: daily upload budget per stream |
| `budget-stub.mjs` | in-memory stand-in for the `BUDGET` namespace (tests, local relay) |
| `src/schema.mjs` | limits, sidecar and snapshot schemas, R2 key layout (shared with the tests and the local relay) |
| `src/replay-header.mjs` | independent replay-header reader: refuses a replay that still holds player names |
| `wrangler.toml` | Worker name, R2 binding `DATASET` -> bucket `gx-gameplay-dataset`, allowed origin |
| `local-relay.mjs` | runs the real Worker under Node with an in-memory R2, for development and the tests |
| `r2-stub.mjs` | the in-memory R2 stand-in |
| `test/worker-test.mjs` | unit tests (no account, no network): `node relay/test/worker-test.mjs` |
| `check-deployed.mjs` | one-off check of the deployed Worker on real R2 (write-once, origin check) |
| `test/check-deployed-test.mjs` | runs `check-deployed.mjs` against `local-relay.mjs` (CI): it must exit 0 |

Properties:

- **No IP addresses.** The code never reads `CF-Connecting-IP`, `X-Forwarded-For` or `request.cf`,
  and logs nothing about a request. Workers Logs (which would record the client address) are off in
  `wrangler.toml`; do not turn them on, attach Logpush, or leave `wrangler tail` running on it.
  Cloudflare itself still sees the connecting address at its edge, as any host does.
- **Only the site may upload**: the `Origin` header must equal `ALLOWED_ORIGINS`.
- **Write-once.** Every R2 write is conditional (`If-None-Match: *`). An object is never overwritten,
  so the monthly archive can verify a copy and then delete it safely. A repeated upload of the same
  match gets `409`, which the page treats as "already stored".
- **Limits**: replay gzip <= 2 MB, snapshot <= 64 KB, strict schemas (an unknown field is a
  rejection), per-session burst limit and per-session daily caps counted in R2.
- **No secrets.** The Worker reaches the bucket through the binding. No API token is created for it
  or stored anywhere. (The monthly pull uses its own read/delete token, on the maintainer's PC only.)

## Deploy (owner, once)

You need a Cloudflare account. R2 must be enabled on it once in the dashboard (R2 > Overview; it asks
for a payment method even on the free tier). Then, from the repository root:

```bash
cd relay
npx wrangler login
```

```bash
npx wrangler r2 bucket create gx-gameplay-dataset
```

```bash
npx wrangler deploy
```

`deploy` prints the Worker URL, for example `https://gx-dataset-relay.<your-subdomain>.workers.dev`.
Check that it answers and refuses foreign origins (expect `403`, then `204`):

```bash
RELAY=https://gx-dataset-relay.YOUR-SUBDOMAIN.workers.dev
curl -s -o /dev/null -w '%{http_code}\n' -X OPTIONS -H 'Origin: https://example.com' "$RELAY/v1/replay"
curl -s -o /dev/null -w '%{http_code}\n' -X OPTIONS -H 'Origin: https://generals.fadilabib.com' "$RELAY/v1/replay"
```

Then check write-once on the real R2 (the archive's verify-then-delete relies on it): this uploads one
synthetic test replay twice and expects `201`, then `409`, and `403` for a foreign origin:

```bash
node relay/check-deployed.mjs "$RELAY"
```

It leaves two small test objects under the all-zero session
(`v1/replays/<date>/0000000/00000000000000000000000000000000/`). Delete them in the dashboard
(R2 > gx-gameplay-dataset), or let the next monthly pull archive them. If the second line says
`201` instead of `409`, R2 did not honour the conditional put: do not run the monthly pull until
that is fixed.

## Stream switches and daily budgets

Four streams: `errors`, `watchdog` (snapshots), `replays`, `result` (rides in the replay sidecar; its
switch only strips `result` from the stored sidecar). `GET /v1/config` tells pages what to do
(`mode` `off | optin | on`, `sample` 0..1, plus per-stream extras); it is cached for 5 minutes. A
stream that is off, or whose budget for the UTC day is spent, is reported as `off`. An upload to an
off stream gets `403 {"error":"stream off"}`; one over the day's budget gets
`429 {"error":"daily budget"}` (the page stops that stream for the tab).

Turn a stream off (or lower it) without a new site build, from `relay/`. The value is JSON; unknown
keys are ignored, a missing or broken value means "everything on":

```bash
npx wrangler deploy --var STREAM_CONFIG:'{"replays":{"mode":"off"},"watchdog":{"sample":0.5,"dailyBudget":2000}}'
```

Or edit the `STREAM_CONFIG` variable in the dashboard (Workers > gx-dataset-relay > Settings >
Variables). Defaults: `errors` 10000/day, `watchdog` 5000/day, `replays` 20000/day.

The budgets are counted in a Durable Object (`BudgetCounter`, binding `BUDGET`, one per stream and
day). The plan is **Workers Paid ($5/month)**, the chosen deployment. `wrangler.toml` always binds it.
Without the binding (local development) budget checks are skipped.

An upload reserves one unit atomically before it is written (so concurrent uploads cannot overshoot
the cap) and gives it back if nothing was stored (a duplicate `409`, a refusal after the reservation,
a failed write): only stored uploads stay counted, so replaying one upload cannot drain the budget.
If the counter itself is unreachable, uploads **fail closed** with `503 {"error":"budget unavailable"}`
(the page retries 5xx); `GET /v1/config` **fails open** and reports the stream as not spent.

## Worst case per month at the default budgets

What a month costs if every stream hits its default daily budget every day (30 days), and what
it costs at the sizes real uploads have. Each budget counts **stored** uploads only; once a stream
is spent, `GET /v1/config` reports it `off` and an upload to it gets `429 {"error":"daily budget"}`
from the counter's cached answer, **before** any R2 operation.

Pricing assumptions (Cloudflare list prices when this was written; check
<https://developers.cloudflare.com/workers/platform/pricing/>,
<https://developers.cloudflare.com/r2/pricing/> and
<https://developers.cloudflare.com/durable-objects/platform/pricing/> before relying on them):

| Item | Included | Beyond |
|---|---|---|
| Workers Paid plan | $5/month, 10M requests, 30M CPU-ms | $0.30 per M requests, $0.02 per M CPU-ms |
| R2 Class A (put, list) | 1M/month | $4.50 per M |
| R2 Class B (get, head) | 10M/month | $0.36 per M |
| R2 storage | 10 GB-month | $0.015 per GB-month |
| Durable Object requests | 1M/month | $0.15 per M |
| Durable Object duration | 400,000 GB-s/month | $12.50 per M GB-s (128 MB per object while active) |
| Durable Object SQLite writes | 50M rows/month | $1.00 per M rows |

What one **stored** upload costs, and the per-stream object sizes:

| Stream | Default budget | Worker requests | R2 Class A | DO requests | Objects and size (cap / typical) |
|---|---|---|---|---|---|
| `replays` | 20,000/day | 1 | 3 (list, replay put, sidecar put) | <= 2 (spent check, take) | replay <= 2 MB gzip / ~1-2 KB; sidecar <= 8 KB / ~1.5 KB |
| `watchdog` | 5,000/day | 1 | 2 (list, put) | <= 2 | snapshot <= 64 KB / ~10-30 KB |
| `errors` | 10,000/day | 1 | 2 (list, put) | <= 2 | error <= 8 KB / ~1 KB |
| `result` | (inside the replay sidecar) | 0 | 0 | 0 | ~0.5 KB inside the sidecar |

Per month with every budget full (35,000 stored uploads a day, 1.05M a month):

| Item | Usage | Cost beyond the plan |
|---|---|---|
| Worker requests | 1.05M uploads (+ config fetches, below) | $0 (inside 10M) |
| R2 Class A | 3 x 600k + 2 x 150k + 2 x 300k = 2.7M (+ ~2k lists by the monthly pull) | (2.7M - 1M) x $4.50 = **$7.65** |
| R2 Class B | the monthly pull reads each object once: ~1.65M | $0 (inside 10M) |
| R2 storage, typical sizes | ~1.8 GB replays + ~4.5 GB snapshots + ~0.3 GB errors, at most ~7 GB before the pull | $0 (inside 10 GB) |
| R2 storage, every object at its cap | up to ~1.2 TB replays + 9.6 GB snapshots + 2.4 GB errors before the pull; ~610 GB-month on average (it grows through the month) | (610 - 10) x $0.015 = **$9.00** |
| DO requests | <= 2 per upload = 2.1M (+ up to 3 per config fetch when the 30 s cache is cold) | (2.1M - 1M) x $0.15 = **$0.17** |
| DO duration | worst: the three counters of the day kept active around the clock: 3 x 2.59M s x 0.128 GB = ~1.0M GB-s | (1.0M - 0.4M) x $12.50/M = **$7.44** |
| DO SQLite writes | 1 per upload (+1 per release) = ~1-2M rows | $0 (inside 50M) |
| CPU | replay check (gunzip + SHA-256 of <= 16 MB, typically KBs) | $0 at typical sizes |

**Worst case: about $5 + $7.65 + $9.00 + $0.17 + $7.44 = ~$29/month**, every budget full every
day and every replay at the 2 MB cap. **At typical upload sizes: about $5 + $7.65 + $0.17 + $7.44 =
~$20/month** with every budget full, and $5 (the plan alone) at the usage a small site really sees.

Not bounded by these budgets:

- **Config fetches.** Each open tab fetches `GET /v1/config` at load and every 10 minutes: 6 Worker
  requests per tab-hour. The ~8.9M requests left in the plan cover ~1.5M tab-hours a month; beyond
  that, $0.30 per M requests (~$0.05 per 100,000 tab-hours, plus up to 3 DO requests per fetch).
- **Refused requests.** A request refused before storage (bad origin, schema, `slow down`, `daily
  limit`, `daily budget`) still counts as a Worker request, and a refused request that reached the
  per-tab check costs one R2 list. A client that ignores 429s can make requests until the edge stops
  it; lower `STREAM_CONFIG` or add a Cloudflare rate-limiting rule if that ever happens.

## Switch it on in the site

The feature is compiled into the static site only when `DATASET_RELAY_URL` is set at build time.
Without it the site has no notice and no upload code (the kill switch). Build and deploy the site as
usual, with the variable:

```bash
cd ..
DATASET_RELAY_URL=https://gx-dataset-relay.YOUR-SUBDOMAIN.workers.dev BYO=1 GX_BUILD_DIR=build/wasm-engine-release node scripts/build-static.mjs
```

The build log says `gameplay dataset: COMPILED IN`. To switch collection off again, rebuild without
the variable and redeploy; the relay can stay (it only stores what pages send).

If the site moves to another origin, change `ALLOWED_ORIGINS` in `wrangler.toml` and run
`npx wrangler deploy` again.

## Develop locally

```bash
PORT=8787 ORIGINS=http://127.0.0.1:8200 DIR=/tmp/gx-relay node relay/local-relay.mjs
```

```bash
DATASET_RELAY_URL=http://127.0.0.1:8787 GX_BUILD_DIR=build/wasm-engine-release node scripts/build-static.mjs
```

Objects land under `/tmp/gx-relay/v1/...`. `http://` relay URLs are accepted only for
`127.0.0.1`/`localhost`. Tests: `node relay/test/worker-test.mjs`,
`node web-runtime/dataset-page-test.mjs`, `node web-runtime/dataset-killswitch-test.mjs`, and on a
GPU `CAPGPU=1 node web-runtime/dataset-e2e-test.mjs`.
