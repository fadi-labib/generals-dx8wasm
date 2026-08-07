<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Next session plan — after the 2026-08-06/07 performance + verification session

> **SUPERSEDED — this session is done.** Items 1–4 are complete
> ([`NEXT-SESSION-2026-08-08.md`](NEXT-SESSION-2026-08-08.md) is the live plan;
> [`LESSONS-2026-08-07.md`](LESSONS-2026-08-07.md) is what was learned). Kept as the record of what
> was believed and in what order on 2026-08-07.
>
> **The ORDERING below was superseded by**
> [`superpowers/specs/2026-08-07-buffer-upload-investigation-design.md`](superpowers/specs/2026-08-07-buffer-upload-investigation-design.md),
> which re-ranks by impact and inserts a measurement step ahead of every hypothesis. The two biggest
> changes: **items 3 and 4 swap** (instrument the buffer uploads *before* changing `Unlock`, because
> the fix rests on an untested assumption the investigation exists to test), and the dependency
> preflight moves first because the risk gate for item 3 depends on it. The reasoning in *this* file
> is kept as the record of what was believed on 2026-08-07.

**Read first:** [`LESSONS-2026-08-06.md`](LESSONS-2026-08-06.md) (31 findings, indexed) and
[`OPEN-ITEMS.md`](OPEN-ITEMS.md) §0b/§0d/§0e, which are the authority. This file is only the
*ordering* — what to pick up, in what sequence, and why that sequence.

## Where things were left

- **`CI_HEAVY=1` is green end to end** — `ALL GREEN`, 381 checks, first completion ever (§0c).
- **Frame cost 31.5 → 7.7 ms (4.1×)**, from two one-line changes: `--use-angle=vulkan` and a
  `GL_DYNAMIC_DRAW` usage hint. No game code touched.
- Both repos pushed and clean; `scripts/ci.sh` green here, `dx8wasm/scripts/ci.sh` green there
  (24 pixel smokes + determinism).

## Setup, once per checkout

```bash
git submodule update --init --recursive                 # ~1 min; ci.sh refuses without it
cd web-runtime && npm ci && npx playwright install chromium && cd ..
cd ../dx8wasm/web-runtime && npm ci && cd ../..          # the SDK needs it too — see item 1
```

**Set Chrome to Vulkan before measuring anything**: `chrome://flags/#use-angle` → Vulkan. On
Chrome's Linux default the port runs at less than half speed and every number you take is wrong
(`AB-04`). The game warns about this itself now (`web/gl-backend.js`), which is the check that it
still works.

## Do these in order

### 1. Port the dependency preflight to `dx8wasm/scripts/ci.sh` — 10 minutes
The SDK has the same gitignored `web-runtime/node_modules` and **no preflight**, so its CI dies with
the identical `ERR_MODULE_NOT_FOUND` naming an innocent file. This repo's `ci.sh` gained that check
hours before the SDK hit it (`HP-09`). Copy the block from `scripts/ci.sh`'s
`== harness dependencies ==`.

*Why first: cheapest item on the list, and this finding has already cost twice.*

### 2. Run the four harnesses that have never executed — one run each
`mp-2p`, `mp-nav`, `scratch-capture`, `video-test`. They are ungated **by decision** (`GT-04`), but
"not gated" was recorded as the *reason*, not as evidence they work. Record the result either way;
if one is red, it has been red for an unknown length of time.

### 3. `GLBuffer::Unlock` — honour the locked range
Buffer uploads are still **63% of the frame** (5.3 ms of 8.4). `Lock(off, size)` receives the range
that changed and `Unlock` discards it, re-uploading the whole staging vector 60+ times a frame.

- This is a **genuine behaviour change**, not a hint — it stops uploading bytes outside the lock,
  which is correct per the D3D8 contract but is the first change here that can alter what is drawn.
- **Run `dx8wasm/scripts/ci.sh` BEFORE committing** — 24 pixel smokes plus determinism. Last time a
  buffer change was committed on the strength of `check.sh`, which is four mechanical guardrails and
  not a rendering test (`GT-08`).
- Then measure both backends, same scene: `frame.client`, `gl.buf_upload_ms`, `gl.buf_uploads`.

**Do NOT start batching or a WebGPU backend.** Both are falsified for this workload: draws are 1.9%
of the frame (`AB-05`). The SDK roadmap Phase 5 and §0b both carry that as an explicit do-not-start.

### 4. Ask why there are 67 buffer uploads per frame
Nobody has looked at *what* the engine re-locks. If some are static geometry being needlessly
respecified, removing them is free — and unlike the browser flag it helps every vendor, including the
Mesa machines that were already fast. `gl.buf_uploads` is currently one number; instrument by call
site.

### 5. Un-quarantine the Options check box
`options-roundtrip-test`'s check-box assertion prints a `KNOWN REGRESSION` banner instead of failing.
**Severity is low**: `touch-gadget-test` gates the same gadget via a touch tap and passes, so real
players with a real mouse are almost certainly fine — it is the harness's native-CDP mouse path that
regressed (§0c).

Next step: `TOGGLE_VIA=pointerevent` isolates native-CDP dispatch from in-page dispatch, then bisect
`scripts/cdp-input.mjs` and the engine against 2026-07-31, when it last passed.
**`GX_REQUIRE_CHECKBOX=1` restores the assertion** — that flag going green is the definition of
fixed, and the quarantine block says to delete itself then.

## Needs a human, not an agent

- **One capture on Windows, one on Android.** Both platform claims in
  [`RESULTS-2026-08-07-frame-cost-and-platforms.md`](RESULTS-2026-08-07-frame-cost-and-platforms.md)
  are *predictions* from ANGLE's documented defaults, explicitly marked unmeasured. Read
  `window.__gxGL` and `frame.client`; that is the whole task.
- **The judgment questions.** Everything verified in that session was verified by machine.
  Unanswered: T7's trustworthiness items, audio, a real second player, and whether the game *feels*
  right at the new frame rate.

## The one habit worth carrying

The session's most valuable finding — cursors never being imported — came from a player looking at
the screen, not from any gate, because a missing cursor renders as a plain arrow rather than failing.
[`ASSET-COMPLETENESS.md`](ASSET-COMPLETENESS.md) now lists everything outside the archives so that
class is closed by construction. **When adding a loose asset directory, add it to both the packed and
BYO paths and to that table** — they have drifted twice.
