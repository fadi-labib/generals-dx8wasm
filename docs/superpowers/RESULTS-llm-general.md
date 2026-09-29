<!-- SPDX-License-Identifier: GPL-3.0-only -->
# LLM General (MCP-controlled Zero Hour) — Results & Findings Log

Running log for the implementation of
`docs/superpowers/plans/2026-07-21-llm-general-mcp.md`.
Every phase records: what was done, what was found, evidence, and decisions.

---

## Phase −1 — Workspace setup (2026-07-21)

### What was done
- Chose **subagent-driven execution in an isolated worktree**, per user instruction.
- Created worktree of the **`generals-dx8wasm`** repo (not `dx8wasm` — the session's
  primary dir — because all implementation lives in `generals-dx8wasm`):
  - Branch: **`llm-general-mcp`**
  - Path: `generals-dx8wasm/.worktrees/llm-general-mcp`
  - Branched from `main` HEAD, which already carries the approved spec + plan.

### Findings (thoroughly documented per instruction)

**F1 — Native worktree tool doesn't fit; used git fallback.**
The harness's `EnterWorktree` tool only creates worktrees of the *current* repo
(`dx8wasm`) or a repo nested inside it. `generals-dx8wasm` is a **sibling** repo,
not nested, so the native tool can't target it. Fell back to `git worktree add`
(the using-git-worktrees skill's Step 1b), which is the correct path here.

**F2 — `.worktrees/` was not git-ignored.**
Added `/.worktrees/` to `generals-dx8wasm/.gitignore` and committed
(`chore: ignore local .worktrees/ dir`) before creating the worktree, so worktree
contents can never be accidentally tracked.

**F3 — `engine/GeneralsX` is a git SUBMODULE, not a normal directory.**
`.gitmodules`: path `engine/GeneralsX`, url `https://github.com/fadi-labib/GeneralsX.git`,
branch `wasm-build`. **All C++ bridge work (ControlBridge, GameEngine.cpp edits) are
commits in the SUBMODULE's own repo**, after which the parent repo records the new
submodule pointer. Execution implication (folded into the commit flow below):
  1. Make engine edits under `engine/GeneralsX/...`.
  2. Commit them **inside the submodule** on branch `wasm-build`
     (`git -C engine/GeneralsX commit ...`).
  3. In the parent worktree, `git add engine/GeneralsX` and commit the pointer bump.
  Non-engine changes (`web-mp/`, `tools/`, `scripts/`, `docs/`) commit normally in
  the parent worktree.

**F4 — The recorded submodule commit was LOCAL-ONLY (not on the fork remote).**
`git submodule update --init` in the fresh worktree tried to clone the fork and
**failed**: `upload-pack: not our ref f8946d8b5...` — the fork
(`fadi-labib/GeneralsX`) does not contain the recorded commit `f8946d8b5`. It exists
only in the **main checkout's** submodule working copy (local commits ahead of the
pushed fork). Fixed by fetching directly from the local main submodule and checking
it out on `wasm-build`:
```bash
cd .worktrees/llm-general-mcp/engine/GeneralsX
git fetch /home/fla/projects/personal/generals-dx8wasm/engine/GeneralsX \
    'refs/heads/wasm-build:refs/remotes/local-main/wasm-build'
git fetch /home/fla/projects/personal/generals-dx8wasm/engine/GeneralsX f8946d8b5...
git checkout -B wasm-build f8946d8b5...
```
Result: worktree submodule now at `f8946d8b5` on `wasm-build`; parent submodule
status is clean.
**Consequence for later:** the engine submodule (both here and in main) is **ahead
of the pushed fork**. Any push of engine work must go to `fadi-labib/GeneralsX`
`wasm-build`, and the local-only base commits must be pushed too (or the fork will
still be missing history). Flagged for the finish/merge step; not blocking local dev.

**F5 — No quick baseline test suite; the game is a heavy wasm build.**
`generals-dx8wasm` has no root `package.json` and no fast unit-test target — the
"baseline" is a full Emscripten game build (minutes) plus a headless boot. Per the
using-git-worktrees skill I did **not** run a redundant full build now; `main` is
known-good (it builds and runs per recent commits `aa3198e`, etc.). The first real
build happens in Phase 0 Task 0.1, which is also the first gate.

### State at end of Phase −1
- Worktree: `generals-dx8wasm/.worktrees/llm-general-mcp` on `llm-general-mcp`.
- Submodule `engine/GeneralsX`: `wasm-build` @ `f8946d8b5` (matches recorded pointer).
- Spec + plan present. Ready to start Phase 0 (the runtime knob-mutation spike).

---

### More findings (build environment)

**F6 — The game is a ~3 GB from-scratch Emscripten build; none exists in the worktree.**
Build command is `scripts/build-engine.sh <target>` (sources `~/emsdk/emsdk_env.sh`;
`emcc` is not on PATH by default). Output lands at **parent-repo** `build/wasm-engine`
(Debug) — the main checkout's is **2.9 GB** (plus a 641 MB `build/wasm-engine-rel`).
The worktree has **no** `build/` dir, so the first engine build here is **from
scratch** — a long (tens of minutes to hours) compile of the full Generals ZH engine,
and ~3 GB of disk. Every engine task after the first is incremental (fast), but the
first build is the dominant cost of Phase 0.

**F7 — Submodule commit flow for engine work (execution rule).**
Because `engine/GeneralsX` is a submodule (F3), each engine task commits **inside the
submodule** on `wasm-build`, then the parent worktree records the pointer bump. The
plan's per-task "git add engine/... && commit" steps must be executed as this
two-step flow. Subagents doing engine tasks will be briefed with this rule explicitly.

## Phase 0 — Runtime knob mutation spike — ✅ PROCEED

**Decision (Task 0.2): PROCEED.** The §8 de-risk question — *can a live skirmish-AI
player's build list + team priorities be mutated at runtime safely?* — is answered
**YES**. The `apply()`-mutates-`Player`-knobs design stands.

**Evidence (Task 0.1, DONE_WITH_CONCERNS).** Commits: submodule `60eaa4e54`
(`engine/GeneralsX` @ `wasm-build`), parent `c51e668`. From a clean (non-`-stress`)
real-GPU headless skirmish on *Alpine Assault*, captured verbatim:
```
[SPIKE] build list old head=ChinaCommandCenter
[SPIKE] build list reordered; new head=ChinaWarFactory
[SPIKE] bumped 116 team priorities
```
Player 3 (skirmish-AI China, 18-entry build list) reordered head→`ChinaWarFactory`;
116 team prototypes `m_productionPriority += 5`. Game ran ~150 s at 36 FPS, **no
crash / no CRC fault**; a post-fire monitor confirms the mutation **persists** (head
stays `ChinaWarFactory`, no revert).

### Concerns carried forward (do not lose these)

**C1 — Headless logic-clock slowdown blocks "AI visibly acts" confirmation.**
Step 6 was INCONCLUSIVE: after 300 s wall-clock the sim reached only ~frame 601, so
the AI had ~10 s of sim time — not enough to construct the reordered building
(`headObjId` stayed 0). This is the **pre-existing** wasm logic slowdown (project
memory: HUD/slowdown work), **not** a rejected mutation.
→ **Plan impact:** Phase 3 and Phase 8 acceptance criteria must assert what's
observable headless — mutation **persistence**, tool **round-trip**, and state
**deltas over available frames** — NOT "the AI wins the match." Softening Phase 8's
"win/army-advantage threshold" accordingly. Full-behavior verification needs a
faster-logic context (addressing the slowdown is out of scope for this feature).

**C2 — Worktree build requires a `.worktrees/dx8wasm` symlink (F8).**
`build-engine.sh` passes `-DDX8WASM_DIR="$PWD/../dx8wasm"`, which from the worktree
resolves to `.worktrees/dx8wasm`. Fixed by `ln -s /home/fla/projects/personal/dx8wasm
.worktrees/dx8wasm` (outside the git worktree, uncommitted, persistent). **Every
engine build in this worktree depends on this symlink.** Recreate it if lost.

**C3 — `serve-game.mjs` silently drops non-error stderr.** Its `printErr` filter only
forwards lines matching `/error|fatal|fail|warn|exception|abort/i`; the spike added
`|SPIKE`. When the real bridge lands (WS-based, not stderr), Task 3.5 should decide
whether to revert the `|SPIKE` filter addition.

### Deviations (spike code — all TEMPORARY, deleted in Task 3.5)
Fire-once latch `getFrame() >= 300` (robust vs multi-frame rAF catch-up);
`findAIPlayer()` prefers a skirmish-AI with a **non-empty** build list (the brief's
"first skirmish-AI" hit an empty-list slot → silent no-op); a Step-6 monitor block.

### Review note
The spike is throwaway code (removed in Task 3.5); its only shipping change is the
1-line `serve-game.mjs` filter. Rather than dispatch a code-quality reviewer on
soon-deleted code, the controller verified the de-risk **evidence** directly (quoted
`[SPIKE]` lines + persistence monitor). Full subagent task-reviews resume for Phase 1
(shipping code).

---

## Phase 1 — Control bridge: observe() — ✅ COMPLETE

**Task 1.1** (bridge skeleton + region derivation): review **Approved**. Commits
submodule `b7c9c05c8`, parent `1b486914e`. `[BRIDGE] 258 regions derived` on Alpine
Assault; init moved to `GameLogic.cpp` after `loadMap` (correct — `startGame` only
flips a flag). Minors: cosmetic include order; `m_regionsBuilt` used in 1.2; singleton
not freed (matches `The*` idiom).

**Task 1.2** (`observe()` fog-limited JSON): review **Approved**. Commits submodule
`6c1bdf362`, parent `60757b5`. Fog gating independently verified correct + defensive
(equality-checks `CLEAR`/`PARTIAL_CLEAR`, avoids an edge-case the engine's own radar
idiom has). Controller re-ran the headless test GREEN: real frame-90 observation, enemy
China `visible_objects:0` (unscouted base absent). Test asserts the fog invariant
structurally (`visible_objects == listed count`), not by eyeballing.

### Plan reconciliation — RESOLVE BEFORE PHASE 5 (controller decisions, user may veto)
Two Important review findings are **spec/plan** issues, not code defects (Task 1.2 did
exactly what its brief said). Decisions made to keep the autonomous run moving:

- **R1 — `enemy` shape: ADOPT `players[]` (array).** observe() emits
  `enemy.players[{player,faction,last_seen,visible_objects,threats_near_me}]` instead of
  §4's single `enemy` object. Decision: **keep the array** — it's the multi-opponent /
  agent-vs-agent shape §2 already anticipates; v1 (single built-in AI opponent) just uses
  `players[0]`. Action at Phase 5: `get_game_state` (Appendix A.1) exposes the array
  as-is; update spec §4 to the array shape when building the tool contract.
- **R2 — semantic map + region noise: DEFER to Phase 5 tool layer.** observe() ships a
  flat `map.regions:[…258 names]` (brief Step 2 authorized this), NOT §4's semantic keys
  (`my_base`/`enemy_bases`/`supply_points`/`tech_buildings`/`chokepoints`). The flat list
  also includes non-region noise (`CombatZone`, `Railroad277Tunnel`, path waypoints) —
  poor LLM vocabulary. Decision: v1 does **not** ship the semantic classification;
  instead, when Phase 5 builds the `Region` enum for the `attack`/`scout` tools, it will
  **curate** the region list (drop path-only/railroad/internal-trigger noise; keep player
  starts, named areas, supply/tech points) and the agent reasons over curated raw names.
  Full semantic labeling (which region *is* my_base) is a v2 enhancement. Action at
  Phase 5: add region-curation to the tool-surface task; amend §4/Appendix A accordingly.

Minors (for final review): `under_attack` hardcoded `false` and `speed` hardcoded `1.0`
are stubs — `speed` gets wired in Phase 4 (slow-mo); `under_attack` computation deferred
(add a `// TODO` or compute from recent damage in a later task).

---

## Phase 2 — WS transport — ✅ COMPLETE

End-to-end control channel: Node `control.send({op,args})` → browser `gxControl` →
wasm `ControlBridge::tick()` (render-loop, MAIN_THREAD_EM_ASM poll/deliver) →
`observe`/`apply` → reply. `observe` round-trips returning a valid §4 observation.

- **2.1** browser `gxControl` singleton + wire envelope `{id,op,args}`/`{id,result}`
  (par `334b2ef`, controller review Approved). Minor: `poll()` drops oversized
  requests (v1-harmless, 8192 buf).
- **2.2** Node `attachControlChannel` (RFC6455 helpers copied from `local-broker`,
  id-matched `send()` + 10s timeout) (par `04150b7`). **Review caught an IMPORTANT
  integration bug:** the MQTT broker's `upgrade` handler `destroy()`ed non-`/mqtt`
  sockets, killing `/control` — fixed (`6201c8b`) so it ignores foreign paths, with
  a coexistence test.
- **2.3** engine `tick()` drains the WS + answers `observe` (sub `121e24785`, par
  `efd4f8b`, review Approved; consolidated the tick call to the render loop, removed
  a double-tick hazard). **Review caught an IMPORTANT latent parser bug** (envelope
  emitted `args` before `id`; a nested `id`/`op` could shadow the top-level) — fixed
  by emitting id-first (`bfe3d01`).

## Phase 3 — apply() write-ops — ✅ COMPLETE

All four v1 write-ops implemented in `ControlBridge::apply()` with a depth/scope-aware
hand-rolled JSON reader; each round-trips over the WS with a headless wire test.

- **3.1 `set_build_priorities`** (sub `12da0538b`+`b0c0d0218`, par `36e2495`+`74754ab`,
  review Approved). Reorders the `Player`'s `BuildListInfo` on a `duplicate()`
  (memory-safety verified vs real source: deep copy, only prior head freed).
  `applied_order` read back from the mutated list. **Important fixed:** `matched==0`
  now returns `accepted:false` (was silent success).
- **3.2 `set_team_priorities`** (sub `4d84eba41`, par `d93107b`, review Approved).
  Matches unit→`TeamTemplateInfo::m_unitsInfo[]`, mutates `mutable m_productionPriority`;
  `hasProductionTeams()` selector; coverage on empty + no-match.
- **3.3 `attack`** (sub `cdd263d38`+`2db298a0a`, par `b10391f`+`f0ffe4b`, review
  Approved). **Fog WARNS, never blocks** (verified: shroud check runs after issuance,
  only appends `warning`). Issues per-unit `aiAttackMoveToPosition(...)`;
  weapon-bearing combat units only. **Important fixed:** `CMD_FROM_AI`→`CMD_FROM_PLAYER`
  (human-mirror: map-clip + forbid-gate).
- **3.4 `scout`** (sub `843e239`, par `26e15b7`, controller review Approved). Moves
  one mobile unit via `aiMoveToPosition(..., CMD_FROM_PLAYER)`. See **C4** below.
- **3.5** Phase-0 spike removed (sub `cd7a89dec`, par `b33f0c0`); build + observe GREEN.

### New concern
**C4 — scout/attack must command the OBSERVER's own units (Phase 4, load-bearing).**
Fog is per-player, so a scout only clears the bridge player's fog if it moves the bridge
player's OWN unit. With `m_bridgePlayerIndex` still -1 (unset until Phase 4), the
fallback ("first player owning a mobile unit") picked a neutral civilian (`CarLuxury02`)
— functionally useless. Phase 4 must bind `m_bridgePlayerIndex` to the bridge-controlled
AI slot AND likely drop the cross-player fallback for attack/scout. Not a 3.4 defect
(mirrors the accepted 3.1/3.2 fallback); a tracked dependency.

## Phase 4 — slow-mo + bridge-player bootstrap — ✅ COMPLETE
- **4.1** opt-in `-slowmo` via `FramePacer` logic-timescale (sub `9845a8d66`, par `7d3d09b`), default OFF.
- **4.2** bound `m_bridgePlayerIndex` to the knob-having China skirmish AI; `observe()` + all 4 ops **authoritative** on it (fixes **C4** — attack committed the bridge player's own 10 units). (sub `c7eaa3672`, par `300b089`)
- **4.3** flipped the idle human slot to a fighting `AISkirmishPlayer`; deterministic faction-side binding (`m_wasmBridgeSide`) so the bridge steers China (idx 3) not the opponent (idx 2). **Match topology: bridge China AI (LLM-steered) vs America AI (autonomous).** (sub `77216afa5`, par `b12cbe6`)

## Phase 5–8 — MCP server, modes, telemetry, E2E — ✅ (rogue-lane, verified via final review)
Committed outside the per-task loop by an autonomous agent during the session-limit window; **all verified in the final whole-branch review** (MERGE-READY):
- **5.1–5.4** `tools/mcp-general/`: `package.json` + `@modelcontextprotocol/sdk` (`720ff29`); `tools.mjs` — 6 v1 tools, Appendix-A schemas (`d23e1c1`); `mcp-server.mjs` forwards `{op,args}` to `control.send`, `wait` handled client-side (`10a311b`); `tools/list` conformance (`419989b`).
- **6.1** AI-autonomous mode — `AGENT.md` MCP-client config + `prompts/general-system.md` (`b690764`).
- **6.2 core** human-via-chat NL translator (`nl-translator.mjs`, injectable Anthropic client, shared dispatch, mock-tested) (`5b2b904`).
- **7** file-based OpenTelemetry — `telemetry.mjs` (NDJSON file exporter, span per tool call) + `otel-collector.yaml` (`fb6fa0c`).
- **8.1** scripted-agent E2E — full MCP→`/control`→game round-trip, headless GREEN (`932112b`).

## Final whole-branch review — ✅ MERGE-READY
No blocking issues. Verified end-to-end: all 6 tool→op mappings match the engine dispatch; all schema arg names match what the engine parses (`target_region`/`region`/`order`/`teams`); R1 (`enemy.players[]`) handled; hygiene clean (SPDX ×22, correct author, zero AI co-author, no secrets, no live-key in the server path, clean stdio). The full chain lines up: MCP `tools/call` → `control.send` → id-first WS envelope → `gxControl` → `ControlBridge::tick()` → `observe`/`apply` → reply.

## v1 status — what works / what's deferred
**Works (demo-ready):** an MCP client (Claude) connects, discovers the 6 tools, `observe`s the fog-limited state, and drives production (`set_build_priorities`/`set_team_priorities`) + movement (`attack` fog-warns-not-blocks / `scout`) over the wire against a fighting AI opponent; every call traced to a file (OTel); optional slow-mo; scripted E2E green.

**Deferred (documented, non-blocking for v1):**
- **6.2 chat UI** (`web-mp/chat.js` + `/chat` endpoint) — needs a live `ANTHROPIC_API_KEY` + running game to verify; left as designed wiring (translator core done + mock-tested).
- **R2 semantic map** (`my_base`/`enemy_bases`/curated region enum) — v2; v1 exposes raw `map.regions` (~250 names incl. noise) and the tool descriptions/prompt point the agent there.

**Minor follow-ups (from reviews):** scout may pick a civilian mobile unit; telemetry NDJSON writes to the MCP client's cwd (opt-out `OTEL_DISABLE`); enum-mapped unit path untested (only substring fallback); the `attack` `commit` field is parsed but not acted on (prompt no longer coaches it).

---

## Live match 2026-09-24 — the first match played by a live Claude Code session

The first end-to-end match driven through `claude mcp add generals` (not the scripted E2E). The
playing session wrote the report below mid-match; this is a faithful summary of it, with the
engine facts checked against `ControlBridge.cpp`.

**What happened.** The model's China base was dismantled in real time — Power Plant lost (power
went to produced 0 / consumed 1), the dozer gone, structures down to Barracks + Supply Center +
Command Center — while `self.under_attack` kept reporting `false`.

**Root causes the session found (all confirmed in the code):**
- `under_attack`, `threats_near_me`, `production` and `army.teams` are **fixed placeholders** in
  `observe()`, not computed from game state (`"under_attack":false`, `// ProductionUpdate scrape is
  v2`). The model had no attack signal at all; it could only detect losses by diffing snapshots by
  hand, and missed the Power Plant that way.
- The priority tools **nudge, they do not command**: `set_build_priorities` reorders the AI's
  build list and `set_team_priorities` sets `m_productionPriority` on the AI's pre-existing team
  templates (hence the scripted names like "China Big Base Expanders1" in `active_teams`). The
  skirmish AI decides when to act, on its own tick. `accepted:true` means "recorded", never "the
  action happened", and there is no way to tell "queued" from "recorded and ignored".
- Port failure on reconnect: after a session fork the MCP server was orphaned and kept port 8100;
  the new session's server could not bind. (Checked: `mcp-server.mjs` never exits when stdin
  closes — the HTTP server keeps Node alive. That is the root cause; the session's suggested
  `AUTO_PORT=1` would move the game to a URL the open tab is not on.)

**Lessons the session recorded:**
1. Don't trust unverified signals: `under_attack`/`threats_near_me` looked real but were never
   sanity-checked.
2. Poll cadence must match the AI's latency: re-issuing `set_build_priorities` inside 20–30 s
   looked like "stalls" but was the AI's own decision latency plus real combat.
3. Diff snapshots explicitly: structure/army counts were the only reliable signal.
4. A subagent that writes orders needs exclusive control; running writers truly in parallel undoes
   their work.

**Fixes requested:** real `under_attack`/`threats_near_me`; a combat log / loss delta; a direct
"build this now" mode beside the priority nudge; a port that survives reconnects.

**Where they went:** [`plans/2026-09-24-llm-general-v2.md`](plans/2026-09-24-llm-general-v2.md)
(Tasks 1, 4, 5, 9, 10, 11), together with match result, production, semantic regions, game-time
`wait`, `ready:false` before the bind and configurable slow motion.

---

## v2 verification (2026-09-25, repo e82c3cf, engine 684a873a3)

Full re-verification of `llm-general-v2` on its final tree (repo `e82c3cf`, engine submodule
`engine/GeneralsX` at `684a873a3`), run in the worktree (`.worktrees/llm-general-v2`). Both
wasm-engine trees (`build/wasm-engine` Debug, `build/wasm-engine-release` Release) were found
stale against `684a873a3` (build outputs older than the engine commit) and were rebuilt before
this run via `scripts/build-engine.sh z_generals` (Debug) and `BUILD_TYPE=Release
scripts/build-engine.sh z_generals` (Release); both relinked cleanly. Every command ran in the
foreground (long-running ones via a backgrounded PID polled in bounded foreground calls, per the
harness rules), one game test at a time, with an orphan-Chrome check after each; full output is
in `.superpowers/sdd/2026-09-25-llm-general-v2-followup/verification-2.log`.

What changed since the previous record (repo `f40fe92`, engine `0243f5bd9`), verified against
the commits in `git log f40fe92..HEAD` and the engine's `git log 0243f5bd9..HEAD`:
1. `build_plan.built` now means construction started, plus a new `under_construction` field; a
   GLA rebuild hole reports `built:true, under_construction:true` (matching `build_now`'s own
   precondition) — engine `e874021`/`0f53d2d7`, repo `ecab508`/`362abe7`/`d2be7a4`.
2. `wait` now sums the baseline's own delta into `losses_since_last_observe` instead of
   excluding it — the plan's original "exclude the baseline" rule was reversed on purpose,
   because the bridge resets its delta on every observe, so excluding it made those losses
   vanish from every reply (`362abe7`).
3. `wait` returns `interrupted:true` (`reason: "match reset: match_id changed"` or `"game
   stopped being ready"`) on a mid-wait match reset or loss of readiness (`d912d4c`).
4. `wait` honours client cancellation, putting back any losses it had accumulated so a
   cancelled wait never silently drops them (`d912d4c`, refined in `044b97b`/`1cc145c`).
5. Consumed-but-undelivered loss deltas now carry to the next reply keyed by the engine's
   `match_id` (a counter bumped on every map load, seeded from `max(counter+1, wall-clock
   seconds)` so it keeps growing across a page reload) instead of a frame number: same id
   merges in any order, a higher id always wins over a lower one, and a carry is kept across
   error exits from `control.send` — engine `deed88cc`/`684a873a3`, repo `09115b2`/`e82c3cf`.
6. New `team_queue` snapshot field (the bound player's AIPlayer team-build queue, head first,
   with `priority`) exposed via a new one-line `Player::getAIPlayer()` getter (engine
   `1cfe0199`); `train-now.wire`'s oracle is now causal and mutation-checked — the observe right
   after an accepted `train_now` must hold one more matching `team_queue` entry than the observe
   right before it, not just a coincidental army/production rise (`8de6799`).

| Command | Result | Key line / reason | Duration |
|---|---|---|---|
| `bash scripts/ci.sh` | **ALL GREEN** | `ALL GREEN (fast checks; set CI_HEAVY=1 for the capture gates …)` | 26 s |
| `(cd tools/mcp-general && node --test $(ls test/*.test.mjs \| grep -v -e wire -e e2e))` — 12 unit files | **12/12 pass** | `# tests 12 / # pass 12 / # fail 0` | 14 s |
| `attack.wire.test.mjs` | **PASS** | fogged-target `accepted:true` + warning; unknown region `accepted:false` | 75 s |
| `bridge-player.wire.test.mjs` | **PASS** | binds `China`; `observe()` reports the bound AI player; `set_build_list` acted on bridge AI | 24 s |
| `build-now.wire.test.mjs` | **PASS** | barracks refused post-hoc, `build_plan` confirms every barracks entry built/queued | 1 m 53 s |
| `build-plan.wire.test.mjs` | **PASS** | `build_now airfield` flipped `ChinaAirfield` (entry 10) to `queued` | 14 s |
| `combat-awareness.wire.test.mjs` | **PASS** | `under_attack`, `attackers_this_match` and losses track a real attack | 7 m 5 s |
| `lifecycle.wire.test.mjs` | **PASS** | `PASS: lifecycle.wire.test.mjs` | 14 s |
| `observe.wire.test.mjs` | **PASS** | full snapshot incl. `build_plan`, `team_queue`, `match_id`, semantic `map.regions` | 14 s |
| `opponent.wire.test.mjs` | **PASS** | bridge player + distinct fighting skirmish-AI opponent (`America`) confirmed | 24 s |
| `production.wire.test.mjs` | **PASS** | real production entry (`ChinaSupplyCenter` → `ChinaVehicleSupplyTruck`, `percent`, `remaining`) | 1 m 25 s |
| `ready.wire.test.mjs` | **PASS** | `ready:false` observed (bind won the race, `match_id` assertion skipped as documented); `ready:true` with faction and `match_id` | 14 s |
| `regions.wire.test.mjs` | **PASS** | `scout my_base` resolved before any observe (`accepted:false, reason:"no scoutable unit available"`); regions start with `my_base` + 1 enemy start | 14 s |
| `scout.wire.test.mjs` | **PASS** | `scout_dispatched:"ChinaInfantryRedguard"`; unknown region `accepted:false` | 1 m 14 s |
| `set-build-list.wire.test.mjs` | **PASS** | `effect:"priority_changed"`, `applied_order`; unmatched order `accepted:false` | 24 s |
| `set-team-priorities.wire.test.mjs` | **PASS** | `effect:"priority_changed"`, `active_teams` (24 China team prototypes); unmatched unit `accepted:false` | 25 s |
| `train-now.wire.test.mjs` | **PASS** | `raptor_jet` refused pre-airfield; team queued with priority (`team_queue` entries 0 → 1); fielded+queued BattleMasters rose above 0 | 2 m 15 s |
| `match-state.wire.test.mjs` (`timeout 1500`) | **SKIP** (documented-acceptable) | test's own verdict: `"the match did not end within 20 minutes; match field only proved 'ongoing'"`, exit 0 | 20 m 22 s |
| `timeout 1200 node tools/mcp-general/test/e2e.scripted.test.mjs` (default) | **PASS** | `ok — scripted general drove the full MCP -> control -> game loop`, 4 accepted write ops | 34 s |
| `EXTRA=-bridge timeout 1200 node tools/mcp-general/test/e2e.scripted.test.mjs` | **PASS** | same, 4 accepted write ops | 51 s |
| Flag-less 90 s boot probe (`console-probe.mjs`, `REPO=$PWD PORT=8190 EXTRA=''`) | **PASS** | `{"bridgeLines":0,"aborts":[],"lastFrame":2265}` | 94 s |

No re-runs were needed: every command produced a clean verdict (PASS or the documented-acceptable
`match-state` SKIP) on its first attempt, and no flake was observed.

*Since this record (noted 2026-09-28):* the MCP-side work after `e82c3cf`
(`2026-09-26-llm-general-tool-results`, then `f0e84d3`) added `view`, `changes`, `report` and
`control-error` unit files: the unit suite was then **16 files, 49 tests, all passing** (85 tests by the merge on 2026-09-29). It changed
no engine code, so the wire rows above still stand; the scripted E2E was re-run under both modes
at `b80bfad` (next subsection).

**Not run — needs a human (a human-watched match is still open; see the headless matches below):** the model-driven match (a human-attached MCP client playing a full
game start-to-finish) has not been run. Per the plan's own ruling, that requires a human at the
keyboard and is left for the handoff after this task: play one match with `claude mcp add
generals` per `docs/PLAY-WITH-AN-LLM.md` and record who won, whether `match` flipped, and
whether `under_attack` / `threats_near_me` / `build_plan` matched what was on screen. (Still not
run as of 2026-09-28; two unattended model-driven matches are recorded in "Model-driven matches,
headless (2026-09-28)" below, with no human comparing the signals with the screen.)

### Tool result size (2026-09-27, `2026-09-26-llm-general-tool-results` Task 5, repo b80bfad)

`e2e.scripted.test.mjs` now logs `bytes <tool> text=<report bytes> data=<JSON bytes>` to stderr
after every tool call and prints the largest `get_game_state` sizes at the end. Both scripted E2E
runs (`node tools/mcp-general/test/e2e.scripted.test.mjs` and `EXTRA=-bridge …`) passed; full
per-call logs are in `.superpowers/sdd/2026-09-26-llm-general-tool-results/task-5-report.md`.

| | Before (`verification-2.log`, repo e82c3cf) | After (repo b80bfad) |
|---|---|---|
| Largest `get_game_state` data (JSON block) bytes | 6,495 | 2,615 (`-bridge` run) |
| Largest `get_game_state` report (text block) bytes | — (no report block existed) | 215 (`-bridge` run) |
| MCP calls per decision cycle | 2 (`get_game_state` + `wait`) | 1 (`wait`; `get_game_state` only at the start and after an `interrupted` wait) |

The size drop comes from the earlier tasks in this plan (slim snapshot, named regions only,
unfinished `build_plan` only, dropped `army.teams`) landing before this task measured them; Task 5
itself only removes the extra `get_game_state` call per cycle and adds the measurement.

## Model-driven matches, headless (2026-09-28)

Two full, unattended matches: a headless `claude -p --model sonnet` session with the nine
`generals` tools pre-allowed and the shipped system prompt (`tools/mcp-general/prompts/general-system.md`)
as its brief, no human at the keyboard (command line, prompt, per-run numbers and the models' final
summaries: [`evidence/2026-09-28-headless-matches/`](evidence/2026-09-28-headless-matches/README.md)).
Pre-allowing did not restrict the session to those tools: in run 1 it also ran six Bash `sleep`
loops between retries, which the user's own Claude Code settings allowed. Both launched the engine with `-bridge -aidifficulty
medium -slowmofps 30`, map Alpine Assault, China (bridge) vs. America (skirmish AI, Medium).

**Run 1** — 51 turns, $0.96, ~9 wall-minutes before the first timeout (session ran ~15 min total,
mostly retries after that). Game time: frame 14,926, the last snapshot the model actually saw,
is **~8.3 game-minutes** at `-slowmofps 30` (real time, so game seconds = frame/30) — not the
"~15 game-minutes" the model's own final summary claimed, which was its own unbacked guess, not a
frame count. China was winning decisively at that last snapshot (66 enemy units / 9 enemy buildings
destroyed vs. 30 units lost, 0 buildings lost; a third full-army attack wave in flight) when the
game stopped answering: every `get_game_state`/`wait` from ~9 wall-minutes in came back
`control channel: reply timeout`, consistently, not a one-off blip. The browser tab was still alive
(main thread responsive, JS heap ~2.1 GB, no console error), so this was not a crashed tab; cause
unknown, possibly the win path ending the engine loop before America's command center was confirmed
destroyed. `match` never reported `won` before contact was lost — the model correctly inferred an
imminent win from the trend but could not confirm it.

**Run 2** — 21.6 min wall clock, 72 turns, $1.63. Game time: frame 38,266 at `-slowmofps 30` is
**~21.3 game-minutes**, matching the wall clock almost exactly (the model's own final summary said
"~32-33 game-minutes", which was its own miscalculation, not this figure). China lost after losing
all dozers and supply trucks in one wave (economy collapsed to 0 income with no way to rebuild);
the enemy then finished the base with a Daisy Cutter strike and a paratrooper assault. `match`
flipped to `"lost"` and the model stopped by itself on seeing it — the first live proof that the
`lost` terminal state is actually observed and acted on (`won` still is not). A GAME OVER screen
was captured ([`evidence/2026-09-28-headless-matches/run2-game-over.jpg`](evidence/2026-09-28-headless-matches/run2-game-over.jpg)).
Tool use: 49 `wait`, one `get_game_state` — the one-call loop held for the whole match.

**The report never reached the model in either run.** Both ran on repo `69e0bc7`, whose server
still set `structuredContent`; Claude Code 2.1.283 then passes the model only that (as a JSON
string) and drops the text blocks, so none of run 2's 70 `generals` results (71 tool results with
one `ToolSearch`) showed a report line. **Run 3** (a 27 s check on `f0e84d3`, same command line without the system
prompt: `get_game_state`, then `wait 5`, then print the result verbatim) received both blocks, report first; the model's verbatim print of
its `wait` result is
[`evidence/2026-09-28-headless-matches/run3-report-check.txt`](evidence/2026-09-28-headless-matches/run3-report-check.txt).

**The model's own feedback, verbatim from its final turn (this commit's fixes in brackets):**
- Run 1: *"No distinct error signal differentiates 'still loading' from 'connection permanently
  lost' — both surface as the same `reply timeout`, so I had to guess when to stop retrying."*
  [Finding 2 — the timeout error now explains loading/ended/stalled and gives a concrete retry
  rule.]
- Run 1: *"Nothing in the earlier reports flagged the enemy command center's destruction
  explicitly; I inferred it only from it disappearing from `structures_seen`... easy to miss."*
  [Finding 4 — the report now surfaces `losses_since_last_observe`'s destroyed counts directly.]
- Run 2: *"Losing all dozers and supply trucks silently stalled the entire economy (income → 0)
  with no explicit alert like `power_negative` — an `economy_stalled` or `no_dozers` alert would
  have been useful to react faster."* [Finding 3 — `economy_stalled` and `no_builders` alerts,
  named almost exactly as the model asked for them.]
- Run 2: *"Once cash/income hit 0, there was no tool to inspect *why*... a clearer root-cause hint
  in `alerts` would help correct course sooner."* [Finding 3, same fix.]
- Run 2 also flagged two items left open (out of scope for this commit): an unexplained windfall
  of 24 `ChinaArtilleryCannon` units with no order or reason shown in the snapshot, and uncertainty
  about whether `attack(my_base)` recalls units already in transit toward a prior `attack` order.

**Not addressed by this commit** (tracked in `docs/OPEN-ITEMS.md` §LG): run 1's mid-match stop
itself (why the game stops answering after an apparent win), the unexplained artillery windfall,
and `attack`'s recall semantics on units already in transit.

**Run 4 (same day, repo `bd978b5`, engine `c859036d0`) — the model won, live.** Same setup as
runs 1–2 (`-bridge -aidifficulty medium -slowmofps 30`, Alpine Assault, `claude -p --model
sonnet`, the same `prompt.txt`, the shipped system prompt), plus `--disallowedTools Bash` — the
manual's untested suggestion, now tested: the session made 48 tool calls (`wait` 29,
`set_team_priorities` 5, `set_build_priorities` 3, `scout` 2, `attack` 2, `build_now` 2,
`train_now` 2, `get_game_state` 1) and zero Bash calls. 14.6 wall-minutes, $1.20. Game time: last
frame received 25,609 is **853.6 game-seconds ≈ 14.2 game-minutes** at `-slowmofps 30` — not the
"~427 game seconds" the model's own final summary claimed, which was its own unbacked estimate,
not a frame count. Two 33-unit assaults on `enemy_start_1` (17:50:05Z, 17:58:23Z); the first was
thrown away for no kills against base defenses, the second broke through. The model's last `wait`
report read `match won`, with `Alerts: match_over`, and the model stopped by itself on seeing it —
**`won` proven live**, alongside `lost` (run 2). No reply timeouts. A GAME OVER screenshot, taken
from the USA seat's view, is
[`evidence/2026-09-28-headless-matches/run4-won-game-over.jpg`](evidence/2026-09-28-headless-matches/run4-won-game-over.jpg).
Full setup, numbers and the model's verbatim summary (including its four tool/report oddities):
[`evidence/2026-09-28-headless-matches/README.md`](evidence/2026-09-28-headless-matches/README.md)
"Run 4".

**A win does not stop the bridge by itself.** Run 4's session kept answering after `match` flipped
to `won` — the model's own decision to stop, on seeing the result, is what ended it, the same as
run 2's `lost`. That rules out "reaching the win state kills the control channel" as the cause of
run 1's silent mid-match stop (still unknown). The one concrete difference on record for run 1 at
the time it stopped answering: the page's JS heap was measured at ~2.1 GB. That is the remaining
suspect, not a conclusion — nothing here confirms memory pressure caused it, only that the win
path itself has now been ruled out.

## Merge and post-merge setup (2026-09-29)

`llm-general-v2` was merged after the last review fixes (repo `c362eb7`, engine `c0bb62e13`; unit
suite 85/85, wire tests, scripted E2E and CI green). Order: engine PR `fadi-labib/GeneralsX#1`
into `wasm-build` (20 commits, merge commit `54a4dd8d0`), then repo PR
`fadi-labib/generals-dx8wasm#1` into `main` (70 commits, merge commit `029c24b`). Afterwards the
main checkout was rebased, the engine submodule checked out at `c0bb62e13`, `npm ci` run in
`tools/mcp-general`, the Release engine rebuilt (the previous main build dated from 2026-08-05), the
packed assets linked into `build/wasm-engine-release/GeneralsMD/`, and the `generals` MCP
registration redone against the main checkout with `-control -aidifficulty medium`. The rebuilt
engine has not been driven by a match since. Overview: [`../LLM-GENERAL-JOURNEY.md`](../LLM-GENERAL-JOURNEY.md).
