<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Gameplay-dataset relay (Cloudflare Worker)

The receiving end of the anonymous field data. The game page collects it **on by default**, with one
switch per stream (errors, watchdog snapshots, replays, results) in its notice and About panel. At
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
Variables). Defaults: `errors` 50000/day, `watchdog` 5000/day, `replays` 20000/day.

The budgets are counted in a Durable Object (`BudgetCounter`, binding `BUDGET`, one per stream and
day). The plan is **Workers Paid ($5/month)**, the chosen deployment. `wrangler.toml` always binds it.
Without the binding (local development) budget checks are skipped.

An upload reserves one unit atomically before it is written (so concurrent uploads cannot overshoot
the cap) and gives it back if nothing was stored (a duplicate `409`, a refusal after the reservation,
a failed write): only stored uploads stay counted, so replaying one upload cannot drain the budget.
If the counter itself is unreachable, uploads **fail closed** with `503 {"error":"budget unavailable"}`
(the page retries 5xx); `GET /v1/config` **fails open** and reports the stream as not spent.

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
