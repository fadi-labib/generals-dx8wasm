<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Results — 2026-08-06: the harness suite could only ever run on one machine

`bash scripts/ci.sh` was run on a clean checkout and died on its second unit suite. Chasing that
produced two independent findings, neither of which was a bug in the code under test:

1. **The harness suite has an undocumented install step**, and nothing checks for it. The failure
   mode is a raw `ERR_MODULE_NOT_FOUND` stack trace three gates into a run.
2. **Fifteen harnesses hardcoded an absolute path to the author's home directory.** Six of them are
   gates `ci.sh` runs under `CI_HEAVY=1`. On any other checkout — a fresh clone, a second worktree,
   a different user — they could not start. This had never been noticed because the heavy path had
   never completed end to end (see [`HARNESS-TRAPS.md`](HARNESS-TRAPS.md) §4, the `curl` squatter
   entry, for the *other* reason it hadn't).

Both are the same species as this repo's characteristic failure, one step further out: not a test
that passes without touching what it names, but **a test that never runs at all and is never missed.**

---

## Finding 1 — the suite needs `npm ci`, and nobody says so

`web-runtime/node_modules/` is gitignored ([`.gitignore:3`](../.gitignore)) and `scripts/ci.sh` has
no install step; it assumes the packages are already there. Neither `AGENTS.md` nor `README.md`
mentioned installing them. So on a checkout where they are absent, the fast path runs
`cdp-input-test.mjs`, passes, and then explodes:

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'playwright'
    imported from …/web-runtime/opfs-worker-test.mjs
```

Two details made this read as a code regression rather than a missing dependency:

- **The failure is not at the top of the list.** `cdp-input-test.mjs` is the only fast-list gate that
  drives Chrome over raw CDP (`scripts/cdp-input.mjs`) instead of Playwright, so it passes with no
  `node_modules` at all. The suite therefore appears to break *midway*, which looks like the third
  gate broke rather than like nothing was installed.
- **There is a second layer behind it.** `package.json` asks for `playwright: ^1.48.0`;
  `package-lock.json` resolves that to **1.62.1**, which wants Chromium build **1234**. The machine's
  `~/.cache/ms-playwright` held 1217 and 1223 — browsers from an older Playwright. So `npm ci` alone
  fixes the import and then yields a *second*, differently-shaped failure:

  ```
  browserType.launch: Executable doesn't exist at …/chromium_headless_shell-1234/…
  ```

**HP-01. A gitignored dependency directory with no documented install step and no preflight turns
"you have not installed anything" into a stack trace pointing at an unrelated source file.** The
error names `opfs-worker-test.mjs`; the fault is in neither that file nor any file.

**HP-02. `npm ci` and the browser download are two separate installs, and a floating semver range
decouples them.** A `^` range that drifted 1.48 → 1.62 silently invalidated a browser cache that had
been correct for months. The lockfile is the authority on which Chromium build is needed.

**HP-03. A `try { … } catch {}` retry loop around browser launch converts an environment-wide fault
into a partial pass.** `opfs-worker-test.mjs:111` loops over launch options swallowing every error,
so it found a workable configuration and passed while every other Playwright gate hard-failed on the
identical missing browser. Useful resilience; it also means a browser-version mismatch presents as
"some gates pass, some fail" instead of one clear message.

### Fix

```bash
cd web-runtime && npm ci && npx playwright install chromium chromium-headless-shell
```

`npx playwright install chromium` is sufficient on its own — `--dry-run` confirms that target also
fetches `chromium-headless-shell`, which is what `headless: true` actually launches. Use **`npm ci`**,
not `npm install`: the floating `^` range is what caused HP-02 in the first place.

Recorded in [`AGENTS.md`](../AGENTS.md) under Orientation, and `scripts/ci.sh` now fails the fast
path with that exact command instead of a module-resolution stack trace.

---

## Finding 2 — fifteen harnesses pinned to `/home/fla/projects/personal/generals-dx8wasm`

`git ls-files | xargs grep -n "/home/"` over tracked non-markdown files returned **16 lines across 15
files**. The path is wrong twice over on any other checkout: wrong user (`fla`), and wrong repo
directory (`generals-dx8wasm` at the top of `personal/`, not under `personal/generals/`).

| Constant | Files | What it fed | Failure when wrong |
|---|---|---|---|
| `ENG` | 13 harnesses | `cwd:` for `spawn('node', ['scripts/serve-game.mjs'])`, and `join(ENG, …)` for the wasm artifact | spawn into a nonexistent directory — the gate dies before a browser opens |
| `WEBMP` | `mp-test.mjs` | the static root its own `createServer` serves `web-mp/` from | every asset 404s |
| `DIST` | `byo-mount-test.mjs` | the BYO static export to serve | `FAIL: no BYO build at /home/fla/…` and `exit 1` |
| `OUT` | `mp-nav.mjs`, `video-test.mjs` | screenshot/video output dir | defaulted into `~/.claude-dev/jobs/1a75cd54/tmp/…` — an **agent scratch directory from a single run**, gone even on the machine that created it |

Six of these are in the `CI_HEAVY=1` list in `ci.sh`: `user-data-test`, `mp-mesh-n`, `mp-loss-test`,
`mp-lobby-n`, `lifecycle-test`, `replay-determinism-test`. A seventh, `byo-mount-test`, was added to
that list **on 2026-08-06** — the same day, by the commit whose own comment reads:

> *Same prerequisites, and it was NOT in this list until 2026-08-06 — which is how it sat red,
> unnoticed … An ungated test is a test that rots.*

It was gated with a `DIST` default that resolved on exactly one machine, and `ci.sh` invokes it with
no `DIST` set. **Adding it to CI did not exercise it anywhere except the box it was written on.**

**HP-04. Gating a test is not the same as making it runnable.** The act that was supposed to stop the
rot — putting it in `ci.sh` — was performed, correctly and deliberately, on a test that still could
not start elsewhere. Adding a gate proves nothing until it has been observed running from a clean
checkout.

**HP-05. An absolute path in a harness is invisible to every check this repo has.** The SPDX gate,
the author gate, the submodule-clean gate and `node --check` all pass over
`const ENG = '/home/fla/…'`. Only *executing* it on another machine reveals it — and these gates are
the ones that execute least.

**HP-06. Scratch defaults inherited from an agent run outlive their meaning immediately.**
`~/.claude-dev/jobs/1a75cd54/tmp/vid` was a valid path for the duration of one job. Committing it as
a default made it permanently wrong, including for its author. Sibling harnesses already used
`/tmp/mp2p`, `/tmp/mp-lobby-n`, `/tmp/gx-shot.png` — the convention existed and these two missed it.

### Fix

Every one now resolves from the module's own location, matching the pattern already used by
`byo-boot-test.mjs` and `byo-packaging-test.mjs`:

```js
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENG = join(dirname(fileURLToPath(import.meta.url)), '..');
```

`OUT` defaults moved to `/tmp/mpnav` and `/tmp/vid`, matching the sibling convention.

#### One file could not use that pattern

`mp-loss-test.mjs` already binds `join` at top level — to the **joining peer**:

```js
const host = await newPeer('host');
const join = await newPeer('joiner');
```

Importing `node:path`'s `join` there is a redeclaration `SyntaxError`, not a shadow: both are
top-level `const`. It uses the URL form instead, which needs no `node:path` import at all:

```js
const ENG = fileURLToPath(new URL('..', import.meta.url));
```

**HP-07. Run `node --check` over every file in a mechanical multi-file sweep.** A find-and-replace
that is correct fourteen times can be a hard syntax error the fifteenth, because the identifier you
are introducing is already spoken for. This one would have surfaced as a crash in a GPU-only gate
that nobody runs on demand — the slowest possible place to learn it.

---

## Finding 3 — the `crossOriginIsolated` sanity check contradicts itself on the first load

Not a path bug; found while checking the other machine's test plan, which quotes
[`MANUAL-TESTS.md`](MANUAL-TESTS.md) verbatim:

> `crossOriginIsolated   // must be true. false => stop, fix the context, nothing else will work`

Immediately preceded, in the same plan, by *"Clear site data first, or you'll skip straight past the
first run."* Those two instructions cannot both be satisfied on the same page load.

On a header-less host the isolation comes **from** `web/coi-serviceworker.js`, and a service worker
cannot control the navigation that registers it. `coi-serviceworker.js:52-53` registers, then calls
`location.reload()` so the *second* load is isolated. Clearing site data unregisters the worker. So
the sequence is necessarily: load → **not isolated** → register → reload → isolated.

**HP-08. A readiness flag supplied by a service worker is false on the load that installs it, and
"clear site data" resets you to exactly that load.** Gate the check on
`navigator.serviceWorker.controller !== null` — a `false` read before the worker controls the page is
the expected transient, and only a `false` that persists *after* it does is the real failure. Both
`MANUAL-TESTS.md`'s secure-context section and T7 now say so.

---

## Verification

Run from a clean checkout after `npm ci` + `npx playwright install`:

| Check | Result |
|---|---|
| `bash scripts/ci.sh` (fast path) | **ALL GREEN** — 11 wizard gates + `cdp-input` + `opfs-worker` + broker round-trip |
| `node --check` on all 15 touched files | pass (caught the `mp-loss-test` collision) |
| `ENG` resolves to the real repo root, 14/14 | pass — `scripts/serve-game.mjs` found from each |
| `web-runtime/mp-test.mjs` | **PASS** — full transport, peer link + bidirectional datagrams (exercises the fixed `WEBMP`) |
| `web-runtime/broker-test.mjs` | **PASS** — `BROKER TEST: PASS` with `GX_BUILD_DIR=build/wasm-engine-release` (exercises the fixed `ENG` spawn) |
| `byo-packaging-test.mjs` | **PASS** — 18 checks |
| `byo-boot-test.mjs` | **PASS** — 11 checks |
| `byo-mount-test.mjs` | **PASS** — 5 checks, both the `?opfs=0` copy path and the default placeholder path |

`broker-test.mjs` is the cleanest evidence for Finding 2: before the fix it could not spawn at all;
after it, the first run printed `serve-game.mjs`'s own `build not found` message — proving `cwd: ENG`
now resolves — and passed once `GX_BUILD_DIR` was supplied.

### What was NOT verified

Twelve were originally checked for syntax and path resolution only. A later pass the same day
executed as many as this machine allows, which cut that list in half:

| Harness | Outcome |
|---|---|
| `glloss-test`, `touch-test`, `mp-loss-test`, `mp-mesh-n` (`N=2`) | **PASS** — Release engine, no game data needed |
| `user-data-test`, `lifecycle-test` | tried; genuinely need retail assets (`lifecycle-test`: *"engine never reached a running skirmish (0 logic.frame records)"*) |
| `mp-2p`, `mp-lobby-n`, `mp-nav`, `replay-determinism-test`, `scratch-capture`, `video-test` | **still unexecuted** — each drives the shell menu or loads a map, so each needs the retail install |

So six remain unproven rather than twelve, and **the full `CI_HEAVY=1` path has still never been
observed completing end to end** — it should be run before the next claim that it is green.

---

## Residual

- **`replay-determinism-test.mjs:85` imports from outside the repo:**
  `import { reduce } from '../../dx8wasm/web-runtime/otel/ndjson-to-otel.mjs'`. It resolves on this
  machine because a sibling `dx8wasm/` checkout happens to sit beside this one at the right depth. It
  is a relative path, so it survived the `/home/` sweep, but it encodes the same assumption: that the
  filesystem around the repo has a particular shape. Left as-is — it works here and vendoring or
  submoduling it is a larger decision — but it is the next instance of this class.
- **Markdown was not swept.** `docs/superpowers/plans/*` and the dated `RESULTS-*` files still contain
  the old `~/projects/personal/generals-dx8wasm` (missing the `generals/` level). Those are historical
  records of what was run at the time and are left alone deliberately. The **live** operational docs
  were corrected — `MANUAL-TESTS.md`, `MULTIPLAYER.md`, `VIDEO.md`, `SESSION-RECORD-2026-08.md` — since
  their command blocks exist to be pasted. The `ci.sh` gate covers `.mjs/.js/.sh` only, so markdown can
  drift again.

---

## Lessons added

| ID | Lesson |
|---|---|
| **HP-01** | A gitignored dependency dir with no documented install and no preflight reports "nothing is installed" as a stack trace in an unrelated file. |
| **HP-02** | `npm ci` and the browser download are separate installs; a floating `^` range silently invalidates a browser cache. |
| **HP-03** | A `catch {}` retry loop around browser launch turns an environment-wide fault into a confusing partial pass. |
| **HP-04** | Gating a test ≠ making it runnable. A gate proves nothing until it is observed running from a clean checkout. |
| **HP-05** | An absolute path in a harness is invisible to SPDX, author, submodule and syntax checks. Only execution elsewhere finds it. |
| **HP-06** | Scratch paths inherited from an agent run are wrong the moment they are committed — including for their author. |
| **HP-07** | `node --check` every file in a mechanical sweep; the identifier you introduce may already be taken. |
| **HP-08** | A readiness flag supplied by a service worker reads false on the load that installs it; "clear site data" puts you back on exactly that load. |
