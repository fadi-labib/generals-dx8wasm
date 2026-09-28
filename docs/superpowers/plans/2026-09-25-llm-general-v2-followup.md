<!-- SPDX-License-Identifier: GPL-3.0-only -->
# LLM General v2 — Review Follow-up Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the findings four independent reviews raised against the finished `llm-general-v2` branch, so that every signal the model reads is honest and every order tool has a test that proves a real effect — then make the branch ready to merge.

**Architecture:** Small, independent fixes on the existing branch: two `wait` bugs in the MCP server; a new `build_plan` field in the engine snapshot that makes `build_now` provable; positive wire tests for `build_now`/`train_now`; `attacked_by` renamed and filtered in the bridge; three small cleanups; a fresh verification record. No new dependencies; everything stays behind `-control`/`-bridge`.

**Tech Stack:** Node 22 ESM (`tools/mcp-general`), C++ (GeneralsX engine via Emscripten), headless-Chrome wire tests.

**Spec:** this plan. Sources: the four reviews of 2026-09-25 (summarised per task below, each re-verified against the code before writing this plan); `docs/superpowers/plans/2026-09-24-llm-general-v2.md` (what was built); `docs/LLM-GENERAL.md` (the reference).

---

## Starting a new session (read first)

**Where the work is.** Worktree `generals-dx8wasm/.worktrees/llm-general-v2`, branch `llm-general-v2` (repo) — do all work there, never in the main checkout. The engine submodule inside it (`engine/GeneralsX`) is on its own branch **`llm-general-v2`**, 14 commits ahead of `wasm-build` and **not pushed**. `main` (repo `ab734c9`) and the fork's `wasm-build` (`b69560e39`) do not contain any v2 work yet.

**Builds.** Both trees exist in the worktree: `build/wasm-engine` (Debug) and `build/wasm-engine-release` (Release). Asset bundles are symlinked into both from the main checkout. Rebuild both after every engine change: `bash scripts/build-engine.sh z_generals` and `BUILD_TYPE=Release bash scripts/build-engine.sh z_generals` (incremental, ~2 min).

**Tests.**
- Unit (no game): `(cd tools/mcp-general && node --test $(ls test/*.test.mjs | grep -v -e wire -e e2e))`.
- Wire (real game, headless Chrome, Release build): `timeout 900 node tools/mcp-general/test/<name>.wire.test.mjs`. Shared harness `tools/mcp-general/test/lib/game-harness.mjs` → `bootGame({ extra, port, map, bootMs, waitForBind=true }) => { control, bind:{index,side}, console, send(payload, budgetMs), close(), waitLine(re, ms) }`.
- Gate: `bash scripts/ci.sh` must end ALL GREEN (it refuses a dirty or unrecorded submodule — commit engine + pointer first).
- Ports in use by existing wire tests: 8137–8151 (one each). New tests: 8152, 8153.

**Rules learned the hard way in the last session.**
- **Run every wire test in the foreground** with `timeout 900` (Bash tool timeout at its 600000 ms maximum). Four implementers stalled for hours waiting on background-test notifications that never came. If you must background one, poll its output file.
- **Never `-stress`** in a wire test: the engine aborts around logic frame 315 (`docs/OPEN-ITEMS.md` §HEAP). Use `-aidifficulty hard -slowmofps 30`.
- A watcher using `pgrep -f "<name>"` matches its own command line; bracket one character (`"[a]ttack.wire"`).
- Oracles follow `docs/HARNESS-TRAPS.md`: an assertion must be impossible to satisfy in the wrong state; read values back from the engine.
- Commits: author `Fadi Labib <github@fadilabib.com>` (`git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit`), **no AI co-author lines**. Engine commit (inside `engine/GeneralsX`) first, then the repo commit with the pointer. Conventional subjects.
- Execution records of the previous plan (ledger, reports, logs) are in `.superpowers/sdd/2026-09-24-llm-general-v2/` (git-ignored). This plan gets its own workspace.

**Housekeeping to do first.** Another session left an **uncommitted edit** to `docs/superpowers/plans/2026-09-24-llm-general-v2.md` in the **main checkout** (`generals-dx8wasm/`, not the worktree). It rewrites the already-executed plan and includes an engine change we reject (Task 4 below explains why). Confirm with the user, then discard it there: `git -C ~/projects/personal/generals-dx8wasm checkout -- docs/superpowers/plans/2026-09-24-llm-general-v2.md`. Also untracked there: `mcp-general.otel.ndjson` (a decision trace from a played match; the branch's `.gitignore` covers it after the merge).

## Global Constraints

- Nothing new may run on a launch without `-control`/`-bridge`; engine changes stay inside `ControlBridge` (no edits to shared engine code such as `ActiveBody.cpp` or `Player.cpp`).
- The static export (`scripts/build-static.mjs`) and the default `gameHtml({})` output stay byte-identical.
- The v2 snapshot contract (`docs/LLM-GENERAL.md` §5) changes only where a task says so; every changed field is updated in the docs, the system prompt, and any plan that references it, in the same task.
- Tool arguments are validated (`validate.mjs`); new/changed schemas get unit cases.

---

## File structure

| File | Change | Task |
|---|---|---|
| `tools/mcp-general/mcp-server.mjs` | `wait`: ready gate, baseline, `completed` | 1 |
| `tools/mcp-general/tools.mjs` | `wait` description | 1 |
| `tools/mcp-general/test/wait-not-ready.test.mjs`, `tools-forward.test.mjs` | unit cases | 1 |
| `engine/.../GameLogic/ControlBridge.cpp` | `build_plan` field; `attackers_this_match`; `resolveMyStart` in `apply()` | 2, 4, 5 |
| `tools/mcp-general/test/build-now.wire.test.mjs` | positive + refusal oracles | 2 |
| `tools/mcp-general/test/build-plan.wire.test.mjs` | **new** | 2 |
| `tools/mcp-general/test/train-now.wire.test.mjs` | controlled positive path | 3 |
| `tools/mcp-general/test/combat-awareness.wire.test.mjs` | rename field; drop per-loss assert | 4 |
| `tools/mcp-general/test/regions.wire.test.mjs` | alias before any observe | 5 |
| `tools/mcp-general/test/lifecycle.test.mjs` → `lifecycle.wire.test.mjs` | rename | 6 |
| `tools/mcp-general/prompts/general-system.md`, `docs/LLM-GENERAL.md`, `docs/PLAY-WITH-AN-LLM.md`, `tools/mcp-general/AGENT.md`, spectator/multi-agent plans | docs | 1–6, 7 |
| `docs/superpowers/RESULTS-llm-general.md` | fresh verification section | 7 |

`engine/...` = `engine/GeneralsX/GeneralsMD/Code/GameEngine`.

---

### Task 1: `wait` — count only when ready, count only what happened during the wait, say whether it finished

**Findings (verified):**
- `mcp-server.mjs:98-111` starts the game clock on the first snapshot with a finite `frame`, but both `ready:false` replies carry a frame (`ControlBridge.cpp:757`, `:764`). A wait in a match that never binds returns `accepted:true` with an unready snapshot.
- `mcp-server.mjs:94` adds the first internal observe's `losses_since_last_observe` to the total. That delta covers the time since the *previous* observe — before the wait started — so pre-wait losses are reported as if they happened during it.
- A capped wait returns `accepted:true` + `capped:true`; a model must infer "didn't finish" from an optional field.

**Interfaces (changed):** `wait` → `{ accepted, completed, waited_game_seconds, wall_seconds, frame, state }`.
- The clock starts at the first snapshot with `ready === true` **and** a finite `frame`. Snapshots before that are polled through (500 ms, same wall cap) and contribute nothing to the loss total.
- The first ready snapshot is the **baseline**: its `losses_since_last_observe` is **not** added. Every later internal observe's delta is added.
- `completed` = the requested game seconds elapsed. `capped` is removed (replaced by `completed:false`).
- If no ready snapshot arrives before the cap: `{ accepted:false, completed:false, reason:'game not ready (bridge player not bound)', wall_seconds }`.

- [x] **Step 1: Failing unit tests** in `tools/mcp-general/test/wait-not-ready.test.mjs` (it already has an injectable `waitWallCapMs`; reuse its mock-control pattern):
  - (d) mock whose first two observes are `{ready:false, reason:'bridge player not bound yet', frame:100}` then ready snapshots with advancing frames: assert `completed:true`, `waited_game_seconds >= requested`, and that the frames counted start from the first **ready** snapshot (e.g. make ready snapshots start at frame 1000 and assert `waited_game_seconds` equals `(final - 1000)/30`).
  - (e) mock where every snapshot is `ready:false` with a frame, tiny cap: assert `accepted:false`, `completed:false`, reason matches `/not bound/`.
  - (f) baseline: first ready snapshot reports `losses_since_last_observe.units_lost: 5` (pre-wait), later ones `1` each: assert the returned total equals the number of later observes (the 5 is excluded).
  - Update the existing capped case to assert `completed:false` and no `capped` key; update `tools-forward.test.mjs`'s wait assertions to `completed:true`.
- [x] **Step 2: Run the unit suites — expect FAIL.**
- [x] **Step 3: Implement** in `mcp-server.mjs`'s `wait` branch: replace the "finite frame" loop condition with a `ready(obs) = obs && obs.ready === true && Number.isFinite(obs.frame)` predicate; do not call `accumulate` before or on the baseline snapshot; set `completed`; drop `capped`; keep the top-level `frame` mirror. Update the `wait` description in `tools.mjs` ("…returns `completed:false` if it could not advance the full time before the wall cap").
- [x] **Step 4: PASS; all unit suites green. Step 5: Docs** — `docs/LLM-GENERAL.md` (wait reply shape, §6), `prompts/general-system.md` ("if `completed` is false, the game did not advance the full time"), and `docs/superpowers/plans/2026-09-24-llm-spectator-overlay.md` / `2026-09-25-llm-multi-agent.md` wherever they mention `capped`. **Step 6: Commit** `fix(mcp): wait counts only once ready, from a baseline, and reports completed`.

---

### Task 2: `build_plan` in the snapshot, and a `build_now` test that proves a real effect

**Findings (verified):** the `build_now` wire test only proves the refusal path; no test shows a successful `build_now` changed anything, because nothing in the snapshot exposes the build list. Three reviews independently proposed the same oracle: the requested build-list entry must flip to priority immediately.

**Interfaces (new snapshot field):** `build_plan: [{ "template": "<ThingTemplate name>", "built": bool, "queued": bool }]` — the bound player's build list in order. `built` = the entry has a live object (`TheGameLogic->findObjectByID(info->getObjectID()) != NULL`); `queued` = `info->isPriorityBuild()`. Omitted (`[]`) for a player with no build list. Accessors (all exist, `Include/GameLogic/SidesList.h`): `getNext()` :322, `getTemplateName()` :324, `getObjectID()` :349, `isPriorityBuild()` :356.

- [x] **Step 1: Failing wire test** `tools/mcp-general/test/build-plan.wire.test.mjs` (port 8152):

```js
// SPDX-License-Identifier: GPL-3.0-only
// build_plan mirrors the AI's build list, and a successful build_now flips exactly the
// requested entry to queued -- the read-back no other cause can produce.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -aidifficulty hard -slowmofps 30', port: 8152 });
let failure;
try {
  const before = await g.send({ op: 'observe', args: {} });
  assert.ok(Array.isArray(before.build_plan) && before.build_plan.length > 0, 'build_plan missing or empty');
  for (const e of before.build_plan) {
    assert.equal(typeof e.template, 'string');
    assert.equal(typeof e.built, 'boolean');
    assert.equal(typeof e.queued, 'boolean');
  }
  // Pick a role whose entry is neither built nor queued, late in the list (the AI will not
  // queue it on its own in the next few seconds).
  const ROLES = ['airfield', 'superweapon', 'war_factory', 'defense_turret', 'supply_center', 'power_plant', 'barracks'];
  let r, role;
  for (role of ROLES) {
    r = await g.send({ op: 'build_now', args: { structure: role } });
    if (r.accepted) break;
  }
  assert.ok(r.accepted, `no role could be requested: last reply ${JSON.stringify(r)}`);
  assert.equal(r.effect, 'requested_now');
  const after = await g.send({ op: 'observe', args: {} });
  const idx = after.build_plan.findIndex((e, i) => e.template === r.template && e.queued && !before.build_plan[i].queued);
  assert.ok(idx >= 0, `build_now ${role} (${r.template}) accepted, but no ${r.template} entry flipped to queued: ${JSON.stringify(after.build_plan)}`);
  const flipped = after.build_plan.filter((e, i) => e.queued && !before.build_plan[i].queued);
  assert.equal(flipped.length, 1, `exactly one entry should flip to queued, got ${JSON.stringify(flipped)}`);
  console.log(`ok — build_now ${role} flipped ${r.template} (entry ${idx}) to queued`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
```

(The observe right after `build_now` must run before the AI finishes that structure; a queued entry stays queued until its object exists, which takes far longer than one round trip.)

- [x] **Step 2: Run — expect FAIL** (`build_plan` missing).
- [x] **Step 3: Implement** in `ControlBridge::observe()` right after the `production` fragment:

```cpp
  // build_plan: the AI's own build list, in order. `queued` is the priority flag build_now
  // sets, so it is the direct read-back of a build_now order (Follow-up Task 2).
  j.concat(",\"build_plan\":[");
  Bool firstB = TRUE;
  for (BuildListInfo* n = me->getBuildList(); n; n = n->getNext()) {
    if (!firstB) j.concat(',');
    firstB = FALSE;
    const Bool built = TheGameLogic->findObjectByID(n->getObjectID()) != NULL;
    j.concat("{\"template\":\""); jsonEscape(j, n->getTemplateName().str());
    tmp.format("\",\"built\":%s,\"queued\":%s}", built ? "true" : "false", n->isPriorityBuild() ? "true" : "false");
    j.concat(tmp);
  }
  j.concat("]");
```

- [x] **Step 4: Rewrite `build-now.wire.test.mjs`** to accept either honest outcome after the AI's first barracks exists: if `build_now barracks` is accepted, the `build_plan` entry for its `template` must flip to queued (as above); if refused, the reason must match `/already built or queued/` **and** `build_plan` must show every barracks entry as built or queued (the refusal is proven by state, not just its text).
- [x] **Step 5: Rebuild both; run `build-plan.wire`, `build-now.wire`, `observe.wire` — PASS.** **Step 6: Docs** — `build_plan` in `docs/LLM-GENERAL.md` §5 (snapshot example + field list), `prompts/general-system.md` ("after `build_now`, the entry's `queued` turns true; after it is built, `built` turns true"), the `build_now` tool description in `tools.mjs` ("confirm in `build_plan`"). **Step 7: Commit** (engine, then repo).

---

### Task 3: A `train_now` test with a controlled positive path

**Finding (verified):** `train-now.wire.test.mjs` passes whenever it receives any non-empty refusal reason; the recorded run only ever took the refusal branch.

**Interfaces:** none new. The test controls the preconditions so the positive branch is the one exercised.

- [x] **Step 1: Rewrite the test** (port 8151 kept): boot `-bridge -aidifficulty hard -slowmofps 30`; poll `observe` (every 5 s, up to 6 min) until `structures` contains a war factory (`/WarFactory/i` key) — fail with "AI never built a war factory; cannot test train_now" otherwise; then `train_now crusader_tank` **must** be accepted (`assert.equal(r.accepted, true, …)`) with `effect:'requested_now'` and a `team`; then within 90 s `production` must contain an item whose `item` matches the role for the bridge side (China → `/BattleMaster/i`). Keep a separate, second assertion for the refusal wording by calling `train_now raptor_jet` for a China AI **before** it has an airfield: must be refused, reason non-empty and naming what is missing (`/factory|airfield|cannot/i`).
- [x] **Step 2: Run against the current build — the positive branch must PASS** (if it fails, the bridge's precondition mirror from the previous fix wave is wrong: fix the cause in `ControlBridge.cpp` apply `train_now`, rebuild, re-run). **Step 3: Commit** `test: train_now proves a queued unit once the factory exists`.

---

### Task 4: `attacked_by` → `attackers_this_match`, enemies only

**Findings (verified):**
- The engine's attacker flags persist for the whole match (`Player::m_attackedBy[]`, no timestamps). Beside the live `under_attack`, a field called `attacked_by` reads as "who is attacking now" — the same class of misreading that lost the first live match.
- The flags are set for any damage source with no relationship check (`ActiveBody.cpp:607`), so allied or self damage can appear.
- **Rejected alternative:** gating `setAttackedBy` in `ActiveBody.cpp` on `ENEMIES`. `getAttackedBy()` also drives AI retaliation, so that edit would change behaviour in every game — it violates the Global Constraint. The relationship filter belongs in the bridge, which only runs under the flags; the recency problem is solved by naming, not by the engine.

**Interfaces (changed):** `self.attacked_by` → `self.attackers_this_match` (same array of player indices), containing only players whose default team we are `ENEMIES` with. `under_attack` / `last_attacked_seconds_ago` unchanged. Known limitation, documented: `under_attack` uses the player's last-attacked frame, which allied or self damage can also set; filtering that needs engine timestamps and is out of scope.

- [x] **Step 1: Failing test** — in `combat-awareness.wire.test.mjs` replace every `attacked_by` with `attackers_this_match`; add: every index in `attackers_this_match` is one of the `enemy.players[*].player` indices of the same snapshot.
- [x] **Step 2: Run — expect FAIL** (field missing).
- [x] **Step 3: Implement** in `observe()` (`ControlBridge.cpp` ~:817-851): skip `pi` unless `ThePlayerList->getNthPlayer(pi)` exists and `me->getRelationship(other->getDefaultTeam()) == ENEMIES` (the same test the `enemy` section uses); emit the key `attackers_this_match`.
- [x] **Step 4: Also in this task — drop the flaky per-loss assert** at `combat-awareness.wire.test.mjs:47` (`last_attacked_seconds_ago <= 10` on every loss). Losses come from object death (`Object.cpp:3012`) and the attacked frame from `ActiveBody.cpp:601`; a kill whose source object is already gone can leave the frame stale, so the assert can fail on a correct build. `lossWhileAttacked` remains the oracle; assert `attackers_this_match` is non-empty once at the end.
- [x] **Step 5: Rebuild both; run `combat-awareness.wire` (foreground, `timeout 900`) — PASS. Step 6: Docs** — rename everywhere: `docs/LLM-GENERAL.md`, `prompts/general-system.md` (add: "`attackers_this_match` is who has attacked you at any time this match — not who is attacking now; use `under_attack` and `threats_near_me` for now"), `docs/superpowers/plans/2026-09-24-llm-spectator-overlay.md` (Task 5 reducer). `grep -rn attacked_by` over the worktree must return only dated historical docs. **Step 7: Commit** (engine, then repo).

---

### Task 5: Region aliases work before the first observe

**Finding (verified):** `resolveMyStart()` is only called from `observe()` (`ControlBridge.cpp:932`); `regionByName()` is `const` and refuses aliases while `m_myStart < 0` (`:1469`). An `attack my_base` / `scout enemy_start_1` sent before any `observe` is refused as `unknown region` even when the command center exists.

**Interfaces:** `attack` and `scout` call `resolveMyStart(p)` (the bound player) before `regionByName`, so aliases resolve on the first order.

- [x] **Step 1: Failing test** — add to `regions.wire.test.mjs` a first phase that runs **before** any observe: boot with `waitForBind:true`, wait until the console shows the bind line, sleep until the command center exists (poll `waitLine` for nothing — instead retry `scout my_base` every 2 s for up to 60 s), and assert that `scout my_base` returns something other than `unknown region` within 60 s without any `observe` having been sent. (The existing phases follow unchanged.)
- [x] **Step 2: FAIL. Step 3: Implement** — in `apply()`'s `attack` and `scout` branches, before `regionByName`: `if (m_bridgePlayerIndex >= 0) resolveMyStart(ThePlayerList->getNthPlayer(m_bridgePlayerIndex));`. **Step 4: Rebuild both; run `regions.wire`, `scout.wire`, `attack.wire` — PASS. Step 5: Commit** (engine, then repo).

---

### Task 6: `lifecycle.test.mjs` → `lifecycle.wire.test.mjs`

**Finding:** the test needs a built engine, but its name puts it in the "no game" unit glob.

- [x] **Steps:** `git mv tools/mcp-general/test/lifecycle.test.mjs tools/mcp-general/test/lifecycle.wire.test.mjs`; update its `console.log`, every doc reference (`docs/LLM-GENERAL.md` §10 table, `tools/mcp-general/AGENT.md` unit-suite count), and any count of unit suites; run it once (`node tools/mcp-general/test/lifecycle.wire.test.mjs`, needs the Debug build) and the unit suites (one fewer); commit `test: lifecycle needs a built engine, so it is a wire test`.

---

### Task 7: A fresh verification record, then the merge handoff

**Finding (verified):** `docs/superpowers/RESULTS-llm-general.md` §"v2 verification (2026-09-25)" (line ~317) was written at `792e995`, before the final fix wave (`c355c92`) changed the order tests. It no longer describes the tree.

- [x] **Step 1: Run the full set on the final tree, foreground, saving every command's full output to `.superpowers/sdd/<this plan>/verification.log`** (header line, output, exit code per command): `bash scripts/ci.sh`; unit suites; every `*.wire.test.mjs` (including `lifecycle.wire`, `build-plan.wire`, `train-now.wire`, `combat-awareness.wire`, `match-state.wire` — the last may SKIP after 20 min); `timeout 1200 node tools/mcp-general/test/e2e.scripted.test.mjs` and the same with `EXTRA=-bridge`; the flag-less boot probe (`.superpowers/sdd/2026-09-24-llm-general-v2/console-probe.mjs`, `EXTRA=''`, 90 s → `bridgeLines:0`, no aborts).
- [x] **Step 2: Rewrite the RESULTS section** as "v2 verification (<date>, commit <sha>)": one row per command with the result, taken from the log; replace the old section rather than appending a second one. Keep the "not run — needs a human" note for the model-driven match.
- [x] **Step 3: Update `docs/OPEN-ITEMS.md` §LG** (close what this plan closed) and `docs/STATUS.md` if it lists v2 state. **Step 4: Commit** `docs: v2 verification on the final tree`.
- [x] **Step 5: Final whole-branch review** (most capable model) over this plan's commits; one fix wave if needed.
- [ ] **Step 6: Hand back to the user — do not merge on your own.** Tell them the branch is ready for **the model-driven match** (all reviews asked for one before merging), with these exact steps, then offer the merge:

```bash
# watch a model play against you (you are USA, the model steers China)
claude mcp remove generals -s user
claude mcp add generals -s user -e PORT=8100 -e 'MAP=Maps\Alpine Assault.map' -e EXTRA=-control -e GX_BUILD_DIR=build/wasm-engine-release -- node "$HOME/projects/personal/generals-dx8wasm/.worktrees/llm-general-v2/tools/mcp-general/mcp-server.mjs"
# new `claude` session, open http://127.0.0.1:8100/, wait for the "[BRIDGE] bound" console line,
# paste the prompt from docs/PLAY-WITH-AN-LLM.md, play to the end; note whether match went won/lost
```

  Record the outcome in `RESULTS-llm-general.md` (who won, whether `match` flipped, whether `under_attack` / `threats_near_me` / `build_plan` matched what was on screen). Then, **on the user's approval**, merge in this order — engine first, or `main` points at a commit nobody can fetch:

```bash
cd ~/projects/personal/generals-dx8wasm/.worktrees/llm-general-v2/engine/GeneralsX
git checkout wasm-build && git merge --ff-only llm-general-v2 && git push fork wasm-build
cd ~/projects/personal/generals-dx8wasm
git merge llm-general-v2 && git submodule update engine/GeneralsX && bash scripts/ci.sh && git push origin main
git worktree remove .worktrees/llm-general-v2 && git branch -d llm-general-v2
```

  After the merge the main checkout needs its own Release build (`BUILD_TYPE=Release bash scripts/build-engine.sh z_generals`) and the MCP registration pointed back at the main checkout's `tools/mcp-general/mcp-server.mjs`.

---

## Self-review notes

- Coverage of the four reviews: `wait` ready gate + baseline + honest completion (T1); positive `build_now` proof via `build_plan` (T2, the oracle three reviews proposed); controlled positive `train_now` (T3); `attacked_by` recency and relationship (T4, bridge-side — the engine-wide `ActiveBody.cpp` edit is rejected and the reason recorded); aliases before observe (T5); lifecycle naming (T6); stale verification record + the model-driven match every review asked for (T7). Already fixed on the branch and deliberately not repeated: `build_now` false success, forward-test coverage, `wait` frameless crash.
- Out of scope, still open (`docs/OPEN-ITEMS.md` §LG): `attack` commits every unit / `commit` ignored; `scout` picks the first mobile unit; single-tab channel, no reconnect, no `/control` auth; `enemy_start_N` on empty or allied starts; `won`/`lost` proven only by a live match.
- Verify before building: `Player::getRelationship` signature used in `observe()`'s enemy section (reuse it exactly); `BuildListInfo` accessors listed in Task 2 (lines checked 2026-09-25).
