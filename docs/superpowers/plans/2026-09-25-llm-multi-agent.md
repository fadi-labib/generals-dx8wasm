<!-- SPDX-License-Identifier: GPL-3.0-only -->
# LLM General — One Army, an Orchestrator and Specialists Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Interfaces changed since this plan was written (noted 2026-09-28; check `docs/LLM-GENERAL.md`
> §5 before executing):**
> - **Nine tools, not eight:** `list_regions` (read-only, server-side, one `observe`) was added.
>   It belongs in every role's `shared` list; the concrete lists below now include it, and the
>   tool count after Task 2 is 12.
> - **Result format.** A successful tool result is two text blocks: a plain-text report
>   (`report.mjs`) and then the compact JSON; there is deliberately no `structuredContent` (Claude
>   Code 2.1.283 shows the model only `structuredContent` when present, which hid the report).
>   Read data from the **last** block (`JSON.parse(res.content.at(-1).text)`, as
>   `test/lib/result.mjs` `parseResult` does), never from `content[0]`. Error results (`isError`,
>   e.g. the ownership denial below) are still one text block, so `content[0].text` is right there.
>   Every new host-side tool (`post_intent`, `read_intents`, `recent_events`) must return the same
>   two blocks and needs a `renderReport` case; Task 4's `actor` goes into the JSON block.
> - **Server-side per-caller state already exists.** `mcp-server.mjs` now keeps one `lastLook`
>   (the baseline for `changes`) and one `match_id`-keyed loss carry-over per server. In host mode
>   several roles share one server, so both must be keyed by actor alongside the Task 2 amendment's
>   `perActorLossDelta`, or one role's look moves another's `changes` baseline.
> - **Snapshot shape.** The MCP snapshot is slimmed (alias-only `map.regions`, `list_regions` for
>   raw names; unfinished `build_plan` + `build_plan_done`; no `army.teams`) and carries `changes`,
>   `alerts`, `build_plan`, `team_queue` and `match_id`. `attack` has no `commit` argument and its
>   `teams_committed` counts units.
> - **The loop.** The system prompt now uses one call per cycle (`wait` returns the state;
>   `get_game_state` only at the start and after an interrupted `wait`); role prompts should too.

**Goal:** Several agents command the same army together — an orchestrator that sets goals and specialists (economy, army, scout) that each own their domain — without undoing each other's orders.

**Architecture:** One **game host** (today's `mcp-server.mjs` in its default mode: it runs `serve-game` and the `/control` channel) plus any number of **attached MCP servers**, one per role, that forward tool calls to the host over a localhost endpoint instead of starting their own game. The host knows each caller's role, enforces **tool ownership** (only the economy role may change the build order, …), keeps an **intent board** (goals the orchestrator posts, specialists read) and an **event log** (every order with its actor and effect). Any MCP client and model can fill any role. The reference setup is Claude Code: the main session is the orchestrator, and three custom subagents (`.claude/agents/`) are the specialists, each allowed only its role's tools.

**Tech Stack:** Node 22 ESM (`tools/mcp-general`), MCP SDK, `node:http`; Claude Code custom subagents (`.claude/agents/*.md`, `tools:` allowlists, `model:` per agent).

**Spec:** this plan. User decision (2026-09-25): **one army, an orchestrator and specialists** (not agents fighting each other). Lesson from the first live match: *a writer needs exclusive control of its tools; two agents rewriting the build list undo each other.*

## Global Constraints

- **Depends on** `plans/2026-09-24-llm-general-v2.md` (the game tools — nine since `list_regions` was added — plus `effect`, validation, game-time `wait`). Independent of the spectator plan; if both land, the panel shows each order's actor (Task 6 note).
- A single-agent setup keeps working **unchanged**: `mcp-server.mjs` with no `GENERALS_HOST` behaves exactly as today (hosts the game, exposes all 9 tools, no role checks).
- The host endpoint binds **127.0.0.1 only** and requires a per-launch token; it adds no work on a launch without `-control`/`-bridge` (it exists only inside the MCP server process).
- No new dependencies. Commit author `Fadi Labib <github@fadilabib.com>`; no AI co-author lines. SPDX header on every new file.
- Why a host and not "each subagent runs the server": whether Claude Code subagents share the parent's MCP connection is not specified by its docs; if each started its own server, each would try to start the game on the same port. Attached servers remove the question.

## Roles and ownership (the default table)

| Role | Owns (may call) | Also may call |
|---|---|---|
| `orchestrator` | `post_intent`, `attack` | `get_game_state`, `list_regions`, `read_intents`, `recent_events`, `wait` |
| `economy` | `set_build_priorities`, `build_now` | `get_game_state`, `list_regions`, `read_intents`, `recent_events`, `wait` |
| `army` | `set_team_priorities`, `train_now` | `get_game_state`, `list_regions`, `read_intents`, `recent_events`, `wait` |
| `scout` | `scout` | `get_game_state`, `list_regions`, `read_intents`, `recent_events`, `wait` |
| (no role — single agent) | every tool | — |

`attack` belongs to the orchestrator because committing the army is the strategic decision; the army specialist composes it. The table lives in one file (`roles.mjs`) and is overridable with `GENERALS_ROLES=<path.json>`.

---

## File structure

| File | Responsibility | Task |
|---|---|---|
| `tools/mcp-general/roles.mjs` | **new** — default role table; `toolsForRole(role)`, `mayCall(role, tool)` | 1 |
| `tools/mcp-general/coordination.mjs` | **new** — intent board + event log (in memory, bounded) | 2 |
| `tools/mcp-general/tools.mjs` | add `post_intent`, `read_intents`, `recent_events` (op `null`, host-side) | 2 |
| `tools/mcp-general/host-endpoint.mjs` | **new** — localhost HTTP `POST /host/call`, token auth | 3 |
| `tools/mcp-general/mcp-server.mjs` | host mode starts the endpoint; attach mode (`GENERALS_HOST`) forwards; role-filtered `tools/list`; ownership check; actor in telemetry | 1–4 |
| `tools/mcp-general/prompts/orchestrator.md`, `prompts/specialist-*.md` | **new** — role prompts | 5 |
| `.claude/agents/generals-economy.md`, `-army.md`, `-scout.md` | **new** — Claude Code subagents, tool allowlists | 5 |
| `tools/mcp-general/test/*.test.mjs`, `multi-agent.wire.test.mjs` | tests | all |
| `docs/PLAY-WITH-AN-LLM.md`, `docs/LLM-GENERAL.md` | "several agents" section | 6 |

---

### Task 1: Roles, role-filtered tool lists, ownership check

**Files:** Create `tools/mcp-general/roles.mjs`; Modify `mcp-server.mjs` (`createMcpServer({ control, tracer, role })`); Test: `tools/mcp-general/test/roles.test.mjs` (create).

**Interfaces:**
- `export const DEFAULT_ROLES = { orchestrator: { owns: [...], shared: [...] }, economy: {...}, army: {...}, scout: {...} }` (the table above; `shared` = `get_game_state`, `list_regions`, `read_intents`, `recent_events`, `wait`).
- `export function loadRoles(env = process.env)` → the table (from `GENERALS_ROLES` JSON file if set, else default); throws on an unknown tool name.
- `export function mayCall(roles, role, tool)` → `true` when `role` is `undefined` (single agent) or the tool is in `owns ∪ shared`.
- `createMcpServer({ control, tracer, role, roles })`: `tools/list` returns only tools `mayCall` allows; `tools/call` of a disallowed tool returns `isError` with text `"<tool> belongs to <owner-role>; you are <role>"` and never reaches the channel.

- [ ] **Step 1: Failing test**

```js
// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp-server.mjs';
import { DEFAULT_ROLES, mayCall } from '../roles.mjs';

assert.equal(mayCall(DEFAULT_ROLES, undefined, 'attack'), true, 'no role = single agent = everything');
assert.equal(mayCall(DEFAULT_ROLES, 'economy', 'build_now'), true);
assert.equal(mayCall(DEFAULT_ROLES, 'economy', 'attack'), false);
assert.equal(mayCall(DEFAULT_ROLES, 'scout', 'get_game_state'), true);

async function connect(role) {
  const sent = [];
  const control = { send: async (m) => { sent.push(m); return m.op === 'observe' ? { ready: true, frame: 1 } : { accepted: true }; } };
  const server = createMcpServer({ control, role, roles: DEFAULT_ROLES });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const client = new Client({ name: `t-${role}`, version: '0' }, { capabilities: {} });
  await client.connect(c);
  return { client, sent };
}

const eco = await connect('economy');
const names = (await eco.client.listTools()).tools.map((t) => t.name).sort();
assert.deepEqual(names, ['build_now', 'get_game_state', 'list_regions', 'read_intents', 'recent_events', 'set_build_priorities', 'wait']);
const denied = await eco.client.callTool({ name: 'attack', arguments: { target_region: 'my_base' } });
assert.equal(denied.isError, true);
assert.match(denied.content[0].text, /attack belongs to orchestrator; you are economy/);
assert.equal(eco.sent.length, 0, 'a denied call must not reach the game');

const solo = await connect(undefined);
assert.equal((await solo.client.listTools()).tools.length >= 9, true, 'single agent still sees every game tool');
console.log('PASS: roles.test.mjs');
```

- [ ] **Step 2: Run, expect FAIL** (`roles.mjs` missing).
- [ ] **Step 3: Implement** `roles.mjs` (the table; `loadRoles` validates every listed tool exists in `TOOLS`); in `createMcpServer`, filter `ListTools` by `mayCall` and check `mayCall` at the top of `dispatch` (after the unknown-tool check, before validation). Owner lookup for the message: the first role whose `owns` contains the tool.
- [ ] **Step 4: PASS; all unit suites green. Step 5: Commit** `feat(mcp): roles with tool ownership and role-filtered tool lists`.

---

### Task 2: Intent board and event log

**Files:** Create `tools/mcp-general/coordination.mjs`; Modify `tools.mjs` (3 tools, `op: null`), `mcp-server.mjs` (dispatch host-side tools; record events); Test: `tools/mcp-general/test/coordination.test.mjs` (create).

**Interfaces:**
- `createCoordination({ now = () => Date.now(), maxEvents = 200, maxIntents = 20 })` → `{ postIntent(actor, text, ttlSeconds), readIntents(), record(event), recentEvents(sinceSeq) }`.
- Intent: `{ id, actor, text, posted_at, expires_at }`; `readIntents()` drops expired ones, newest first.
- Event: `{ seq, t, actor, tool, args, accepted, effect, reason }` — recorded by `dispatch` for every **write** tool call that reached the game (not for reads, not for denied calls). `recentEvents(sinceSeq)` → events with `seq > sinceSeq`, oldest first, plus `last_seq`.
- Tools: `post_intent {text: string 1..500, ttl_seconds: integer 10..600 default 120}` → `{accepted:true, id}`; `read_intents {}` → `{intents:[...]}`; `recent_events {since_seq?: integer >= 0}` → `{events:[...], last_seq}`. Descriptions tell the model what each is for (the orchestrator posts goals like "tech to war factory, then mass tanks"; specialists read them every cycle and act within their domain; everyone reads `recent_events` to see what the others did).
- `createMcpServer` takes an optional `coordination`; when absent it creates one (single process = one board).

- [ ] **Step 1: Failing tests** — unit-test `coordination.mjs` with an injected clock (TTL expiry; bounded sizes; `recentEvents` ordering and `last_seq`), and through `createMcpServer` with two roles sharing one `coordination` object: orchestrator posts an intent, economy reads it; economy's `set_build_priorities` appears in `recent_events` with `actor:'economy'` and the mock's `effect`; a denied call appears nowhere.
- [ ] **Step 2: FAIL. Step 3: Implement.** Update `tools-list.test.mjs` (12 tools) and `validate.test.mjs` (a bad `ttl_seconds`). **Step 4: PASS. Step 5: Commit** `feat(mcp): intent board and event log for multi-agent play`.

**Amendment (final-fixes.md §E, 2026-09-24 review):** the engine's `losses_since_last_observe`
is computed against ONE shared baseline per bridge player (`ControlBridge::m_lastLosses`), not per
caller — so with several roles all calling `get_game_state`, each reply's
`losses_since_last_observe` really means "since **whoever** last called observe", not "since
*this actor's* last call". A specialist that observes on a slower cadence than the others would
see deltas that double-count losses another actor already saw, or miss losses entirely if it
observes right after someone else did. Cumulative `losses` (not the `_since_last_observe` delta)
IS accurate and per-match, so the fix lives in the host, not the engine:
- `createCoordination` also keeps `lastLossesByActor: Map<actor, LossCounters>` (actor `undefined`
  = the single-agent/no-role caller, keyed as `"_default"`).
- Add `coordination.perActorLossDelta(actor, cumulativeLosses)` → computes the delta between
  `cumulativeLosses` (the engine's `losses` field, always trustworthy) and this actor's stored
  last-seen cumulative value, THEN updates the stored value to `cumulativeLosses`. First call for
  a never-seen actor returns the cumulative values unchanged (mirrors the engine's own
  first-observe-after-bind rule).
- In `dispatch`, whenever the tool is `get_game_state` (op `observe`) and the engine reply is
  `ready:true`, replace `result.losses_since_last_observe` with
  `coordination.perActorLossDelta(actor, result.losses)` before returning it to the caller. This
  makes each actor's `losses_since_last_observe` reflect deltas since **that actor's own** last
  `get_game_state` call, regardless of what any other role did in between — summing one actor's
  replies over time still reproduces the cumulative `losses` for that actor's own polling
  cadence (not a global invariant across actors, since they poll independently).
- **Interfaces addition:** `createCoordination(...)` → adds `perActorLossDelta(actor, cumulative)`
  to the returned object.
- **Tests addition (Step 1):** two roles calling `get_game_state` at different cadences (role A
  twice, role B once in between) must each see `losses_since_last_observe` computed from their
  OWN previous cumulative snapshot, not from the last call regardless of actor; a never-before-seen
  actor's first call reports its delta equal to the cumulative values (matches the engine's
  existing first-observe convention).

---

### Task 3: The host endpoint and attach mode

**Files:** Create `tools/mcp-general/host-endpoint.mjs`; Modify `mcp-server.mjs` (`main()`); Test: `tools/mcp-general/test/attach.test.mjs` (create).

**Interfaces:**
- Host mode (no `GENERALS_HOST`): after `serve-game` is up, `startHostEndpoint({ port: 0, host: '127.0.0.1', token, handle })` listens on an ephemeral localhost port and writes `{ url, token, pid }` to `$GENERALS_HOST_FILE` (default `${os.tmpdir()}/generals-mcp-host-${PORT}.json`, mode 0600). `handle({ role, tool, args })` runs the same `dispatch` the stdio server uses, with that role.
- `POST /host/call` body `{ role, tool, args }`, header `Authorization: Bearer <token>` → `200 { result }` where `result` is the MCP tool result object (`content`, `isError`). Wrong/missing token → `401`; anything but `POST /host/call` → `404`. Body limit 64 KiB.
- Attach mode (`GENERALS_HOST=1`): read `$GENERALS_HOST_FILE` (retry every 1 s up to 60 s — the orchestrator's host may still be booting), and serve MCP over stdio whose `tools/call` forwards to the host with `role = process.env.GENERALS_ROLE` (required in attach mode; exit 2 with a clear message if missing or unknown). It never imports `serve-game`.
- The host removes the file on shutdown (the Task-1-of-v2 shutdown path).

- [ ] **Step 1: Failing test** — start a host programmatically with a mock `control` (export a `startHost({ control })` helper from `mcp-server.mjs` so tests avoid booting the game), then spawn `node mcp-server.mjs` with `GENERALS_HOST=1 GENERALS_ROLE=economy GENERALS_HOST_FILE=<tmp>` and drive it with an MCP stdio client: `tools/list` is economy's; `set_build_priorities` reaches the mock control; `attack` is denied; a request with a bad token to the endpoint gets 401; after the host stops, the file is gone.
- [ ] **Step 2: FAIL. Step 3: Implement** (`node:http`, JSON bodies, constant-time token compare with `crypto.timingSafeEqual`). **Step 4: PASS; unit suites green; `lifecycle.wire.test.mjs` still passes. Step 5: Commit** `feat(mcp): a game host that role servers attach to`.

---

### Task 4: Actor in telemetry and in replies

**Files:** Modify `mcp-server.mjs`; Test: extend `telemetry.test.mjs`.

**Interfaces:** span attribute `actor` = the role (or `"agent"` with no role, as today); every write result gains `"actor"`; `recent_events` already carries it.

- [ ] **Steps:** failing assertion that a span from an economy call has `actor:'economy'`; implement; PASS; commit `feat(mcp): record the acting role on spans and replies`.

---

### Task 5: The Claude Code setup — orchestrator and three specialists

**Files:** Create `tools/mcp-general/prompts/orchestrator.md`, `prompts/specialist-economy.md`, `prompts/specialist-army.md`, `prompts/specialist-scout.md`, `.claude/agents/generals-economy.md`, `.claude/agents/generals-army.md`, `.claude/agents/generals-scout.md`; Test: `tools/mcp-general/test/agents-files.test.mjs` (create).

**Interfaces:** Each agent file:

```markdown
---
name: generals-economy
description: Economy specialist for a live Generals Zero Hour match. Owns the build order. Use when the orchestrator wants the base, power or supply changed.
tools: mcp__generals-economy__get_game_state, mcp__generals-economy__list_regions, mcp__generals-economy__read_intents, mcp__generals-economy__recent_events, mcp__generals-economy__set_build_priorities, mcp__generals-economy__build_now, mcp__generals-economy__wait
model: sonnet
---
<contents of prompts/specialist-economy.md>
```

(`generals-army` and `generals-scout` alike, with their role's MCP server name and tools.) Registration (documented in Task 6): one MCP server per role —

```bash
claude mcp add generals -s user -e PORT=8100 -e 'MAP=Maps\Alpine Assault.map' -e 'EXTRA=-bridge -slowmofps 15' -e GENERALS_ROLE=orchestrator -e GX_BUILD_DIR=build/wasm-engine-release -- node "$HOME/projects/personal/generals-dx8wasm/tools/mcp-general/mcp-server.mjs"
claude mcp add generals-economy -s user -e GENERALS_HOST=1 -e GENERALS_ROLE=economy -e PORT=8100 -- node "$HOME/projects/personal/generals-dx8wasm/tools/mcp-general/mcp-server.mjs"
claude mcp add generals-army    -s user -e GENERALS_HOST=1 -e GENERALS_ROLE=army    -e PORT=8100 -- node "$HOME/projects/personal/generals-dx8wasm/tools/mcp-general/mcp-server.mjs"
claude mcp add generals-scout   -s user -e GENERALS_HOST=1 -e GENERALS_ROLE=scout   -e PORT=8100 -- node "$HOME/projects/personal/generals-dx8wasm/tools/mcp-general/mcp-server.mjs"
```

(`PORT` in attach mode only names the host file; the host's own `GENERALS_ROLE=orchestrator` makes the main session the orchestrator.)

Prompts: the orchestrator reads state and `recent_events`, posts 1–3 intents per cycle, commits `attack` when the army specialist reports it is massed, and **dispatches the three specialists in parallel each cycle** with a one-line instruction ("act on the current intents; report in one line"); it never tries to change the build order or teams itself (it cannot — the tools are not in its list). Specialists: read intents + state, act only in their domain, re-read `recent_events` before writing so they do not repeat an order already in flight, report one line. All prompts carry the v2 lessons (priorities act on the AI's schedule; confirm `build_now` in `build_plan` (`queued`) and `train_now` in `team_queue` (`priority:true`); `ready:false` means wait; read the report's `changes` and `alerts` first; one call per cycle, since `wait` returns the state).

- [ ] **Step 1: Failing test** — parse each `.claude/agents/generals-*.md` frontmatter; assert its `tools` are exactly the role's `owns ∪ shared` from `roles.mjs`, prefixed `mcp__generals-<role>__`; the body equals the matching prompt file. (Keeps the agent files and the role table from drifting.)
- [ ] **Step 2: FAIL. Step 3: Write the files. Step 4: PASS. Step 5: Commit** `feat: Claude Code orchestrator and specialist agents for multi-agent play`.

---

### Task 6: A real multi-agent round trip, and docs

**Files:** Create `tools/mcp-general/test/multi-agent.wire.test.mjs`; Modify `docs/PLAY-WITH-AN-LLM.md` (new section "Several agents: an orchestrator and specialists" with the four `claude mcp add` commands, how to start, what to paste), `docs/LLM-GENERAL.md` (architecture: host + attached servers, roles table, coordination tools, security note: token + localhost), `docs/OPEN-ITEMS.md` §LG (multi-agent done; the single-tab channel remains).

- [ ] **Step 1: Wire test** — boot the real game via the host (`-bridge -slowmofps 30`, Release, `bootGame`-style browser), attach three role servers as child processes, and drive them with MCP stdio clients: orchestrator `post_intent("build a war factory")`; economy `read_intents` sees it and calls `build_now {structure:"war_factory"}` → `effect:"requested_now"`; army `set_team_priorities` → `priority_changed`; economy's attempt to `attack` is denied; orchestrator `recent_events` lists both writes with the right actors in order. Run in the foreground with `timeout 900`.
- [ ] **Step 2: FAIL (before Tasks 1–5 it cannot pass; run it after them to GREEN). Step 3: Docs. Step 4: Full verification** — `ci.sh`, unit suites, every wire test, the E2E single-agent (must be unchanged). **Step 5: A human-run match** with the Claude Code setup, recorded in `RESULTS-llm-general.md` (how the specialists split the work, any collisions, cost/latency per cycle). **Step 6: Commit.**
- Note for the spectator plan (if it lands after this): its panel's action log shows the `actor` of each order; `llm-panel-state.js` reads it from the reply.

---

## Self-review notes

- The live-match lesson (exclusive writers) is enforced twice: Claude Code's per-agent `tools` allowlist, and the host's ownership check — the second holds for any MCP client, not just Claude Code.
- Single-agent play is untouched (no `GENERALS_ROLE`, no `GENERALS_HOST` → today's behaviour), and every existing test runs without the new env vars.
- Security: the host endpoint is localhost-only, token-protected, per launch; it narrows §LG's "no auth on /control" for the multi-agent path but does not fix `/control` itself (still open).
- Not in scope: a standalone orchestrator program (the Claude Code setup is the reference; any MCP client can fill a role); agents on different machines; more than one army.
