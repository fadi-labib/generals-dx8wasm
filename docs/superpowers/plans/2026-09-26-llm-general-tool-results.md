<!-- SPDX-License-Identifier: GPL-3.0-only -->
# LLM General — Readable, Slim Tool Results Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Note (2026-09-28, after two live model-driven matches):** this plan's `structuredContent`
> decision below did not hold up. Claude Code 2.1.283 shows the model *only* `structuredContent`
> (as a JSON string) when a result carries it, dropping both text blocks — so the report this plan
> built was never actually seen. `mcp-server.mjs` no longer returns `structuredContent`; see
> `docs/LLM-GENERAL.md` "Result format" and `docs/superpowers/RESULTS-llm-general.md`
> "Model-driven matches, headless (2026-09-28)". The rest of this plan (as executed) is left as-is.

**Goal:** Make every MCP tool result readable at a glance and cheap to read, and give the model the signals it missed in the first live match (what changed, obvious problems), without changing the engine.

**Architecture:** A server-side presentation layer in `tools/mcp-general`: `view.mjs` slims the engine snapshot (named regions only, unfinished build-plan entries only), `changes.mjs` computes a "since your last look" diff and factual alerts, and `report.mjs` renders a short plain-text report. `mcp-server.mjs` returns each result as two text blocks (report, then compact JSON) plus MCP `structuredContent`. A new `list_regions` tool returns the full raw waypoint list on request. The engine and its control protocol are unchanged; wire tests (which talk to the engine directly) are unaffected.

**Tech Stack:** Node 22 ESM, `@modelcontextprotocol/sdk` 1.29.0 (supports `structuredContent` and tool `annotations`), `node:test`.

**Spec:** this plan. It implements the proposal agreed with the user on 2026-09-25/26: (A) readable results, (B) a decision-oriented snapshot, (C) honest and easy tools, (D) a one-call loop in the system prompt, (E) pre-allowed tools in Claude Code. Evidence: the largest early-game snapshot in `.superpowers/sdd/2026-09-25-llm-general-v2-followup/verification-2.log` is 6,495 bytes, of which `map.regions` (260 names) is 4,001 and `build_plan` 1,592; the first live match (`docs/superpowers/RESULTS-llm-general.md`, "Live match 2026-09-24") shows the model diffing snapshots by hand, missing a lost Power Plant, re-issuing priorities every few seconds and sitting on 12,000 cash.

---

## Starting a new session (read first)

- Work only in the worktree `~/projects/personal/generals-dx8wasm/.worktrees/llm-general-v2`, branch `llm-general-v2`. **Before any change, sync both trees:** `git fetch origin && git rebase origin/llm-general-v2` in the repo, `git submodule update engine/GeneralsX`, then in `engine/GeneralsX`: `git fetch origin && git checkout llm-general-v2 && git rebase origin/llm-general-v2`. Other sessions push to these branches.
- Unit suite (no game): `(cd tools/mcp-general && node --test $(ls test/*.test.mjs | grep -v -e wire -e e2e))` — 12 files green at the start.
- Scripted E2E (real game, headless Chrome, Release build): `timeout 1200 node tools/mcp-general/test/e2e.scripted.test.mjs`, and the same with `EXTRA=-bridge`. It takes about a minute. **Run it in the foreground** (Bash tool timeout 600000 ms); never background it and wait for a notification. Never add `-stress`.
- Gate: `bash scripts/ci.sh` must end ALL GREEN (needs a clean tree).
- Commits: `git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit`; **no AI co-author or attribution lines**. Conventional subjects. Never bare `git stash`.

## Global Constraints

- No engine change. Nothing under `engine/` is edited; the control protocol (`observe` and the write ops) is unchanged.
- The static export (`scripts/build-static.mjs`) and the default `gameHtml({})` output stay byte-identical (this plan does not touch them).
- Every tool result keeps its full data available: `structuredContent` carries the result object, and the last text block carries the same object as compact JSON. The first text block is the human-readable report.
- Tool arguments stay validated by `validate.mjs`; every changed schema gets unit cases.
- Snapshot contract changes (documented in `docs/LLM-GENERAL.md` §5 in the same task): `map.regions` holds only the named aliases (`my_base`, `enemy_start_N`); `build_plan` holds only unfinished entries plus `build_plan_done` (a count); `army.teams` is removed; new `changes` and `alerts` fields.
- The wire tests (`*.wire.test.mjs`) talk to the engine directly and must not need changes. If one does, stop and report it.

## Review Focus

1. **First look of a match, and after `match_id` changes** — `changes` must say it is a first look (no bogus "lost everything" diff against the previous match). Pinned in Task 2.
2. **A cancelled or failed call must not advance the "last look" baseline** — the model never saw that reply, so the next delivered reply's `changes` must cover the whole span. Pinned in Task 2.
3. **`ready:false` replies and interrupted/not-ready `wait` replies** have no `map`, `build_plan` or `state` — shaping, diffing and rendering must pass them through without throwing. Pinned in Tasks 1, 2 and 3.
4. **Raw region names still work** — `attack`/`scout` accept any name from `list_regions`, not only the aliases now in the snapshot. Pinned in Task 1 (E2E uses a raw name from `list_regions`).
5. **Refusals stay refusals** — the report of an `accepted:false` reply must lead with the refusal and its reason, never read like a success. Pinned in Task 3.

---

## File structure

| File | Change | Task |
|---|---|---|
| `tools/mcp-general/view.mjs` | **new** — `shapeSnapshot`, `isRegionAlias` | 1 |
| `tools/mcp-general/changes.mjs` | **new** — `computeChanges`, `computeAlerts` | 2 |
| `tools/mcp-general/report.mjs` | **new** — `renderReport` | 3 |
| `tools/mcp-general/mcp-server.mjs` | apply the view, `list_regions`, last-look baseline, two-block results | 1, 2, 3 |
| `tools/mcp-general/tools.mjs` | `list_regions`; annotations; descriptions; drop `commit` | 1, 4 |
| `tools/mcp-general/test/view.test.mjs`, `changes.test.mjs`, `report.test.mjs` | **new** | 1, 2, 3 |
| `tools/mcp-general/test/lib/result.mjs` | **new** — `parseResult(res)` | 3 |
| `tools/mcp-general/test/tools-list.test.mjs`, `tools-forward.test.mjs`, `wait-*.test.mjs`, `validate.test.mjs`, `e2e.scripted.test.mjs` | follow the changes | 1–4 |
| `tools/mcp-general/prompts/general-system.md`, `docs/LLM-GENERAL.md`, `docs/PLAY-WITH-AN-LLM.md`, `tools/mcp-general/AGENT.md` | docs | 1–5 |
| `docs/superpowers/RESULTS-llm-general.md` | measured bytes per cycle | 5 |

---

### Task 1: Slim snapshot and `list_regions`

**Files:**
- Create: `tools/mcp-general/view.mjs`
- Create: `tools/mcp-general/test/view.test.mjs`
- Modify: `tools/mcp-general/mcp-server.mjs` (the `get_game_state` path and `wait`'s returned `state`; a `list_regions` branch in `dispatch`)
- Modify: `tools/mcp-general/tools.mjs` (add the `list_regions` tool)
- Modify: `tools/mcp-general/test/tools-list.test.mjs` (9 tools), `tools/mcp-general/test/e2e.scripted.test.mjs` (region choice)
- Docs: `docs/LLM-GENERAL.md` §5 (snapshot example and field list), `tools/mcp-general/prompts/general-system.md` (regions line)

**Interfaces:**
- Produces: `export function isRegionAlias(name: string): boolean` — true for `my_base` and `enemy_start_<digits>`.
- Produces: `export function shapeSnapshot(raw: object|null): { view: object|null, regions: string[]|null }` — `view` is the slimmed snapshot (or `raw` unchanged when `raw` is not a ready snapshot); `regions` is the full raw `map.regions` list when present, else `null`.
- Produces: tool `list_regions` (no arguments) → `{ ready:true, regions:[...all names...], aliases:[...alias names...] }`, or the engine's `ready:false` reply unchanged.

- [x] **Step 1: Write the failing tests** in `tools/mcp-general/test/view.test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shapeSnapshot, isRegionAlias } from '../view.mjs';

const RAW = {
  ready: true, frame: 900, match_id: 1790351842, match: 'ongoing',
  self: { faction: 'China', cash: 5000, power: { produced: 10, consumed: 5, surplus: 5 } },
  structures: { ChinaCommandCenter: 1, ChinaPowerPlant: 1 },
  army: { total: 1, by_type: { ChinaVehicleDozer: 1 }, teams: [] },
  build_plan: [
    { template: 'ChinaCommandCenter', built: true, under_construction: false, queued: false },
    { template: 'ChinaPowerPlant', built: true, under_construction: true, queued: true },
    { template: 'ChinaWarFactory', built: false, under_construction: false, queued: false },
    { template: 'ChinaBarracks', built: true, under_construction: false, queued: true },
  ],
  map: { regions: ['my_base', 'enemy_start_1', 'Player_1_Start', 'Player_2_Start', 'Waypoint 3'] },
};

test('aliases are my_base and enemy_start_N only', () => {
  assert.equal(isRegionAlias('my_base'), true);
  assert.equal(isRegionAlias('enemy_start_1'), true);
  assert.equal(isRegionAlias('enemy_start_12'), true);
  assert.equal(isRegionAlias('enemy_start_'), false);
  assert.equal(isRegionAlias('Player_1_Start'), false);
  assert.equal(isRegionAlias('Waypoint 3'), false);
});

test('map.regions keeps only aliases; the full list is returned separately', () => {
  const { view, regions } = shapeSnapshot(RAW);
  assert.deepEqual(view.map.regions, ['my_base', 'enemy_start_1']);
  assert.deepEqual(regions, RAW.map.regions);
});

test('build_plan keeps unfinished entries and counts finished ones', () => {
  const { view } = shapeSnapshot(RAW);
  // finished = built && !under_construction (CommandCenter, Barracks)
  assert.deepEqual(view.build_plan.map((e) => e.template), ['ChinaPowerPlant', 'ChinaWarFactory']);
  assert.equal(view.build_plan_done, 2);
});

test('army.teams is dropped; other fields pass through untouched', () => {
  const { view } = shapeSnapshot(RAW);
  assert.equal('teams' in view.army, false);
  assert.deepEqual(view.army.by_type, RAW.army.by_type);
  assert.deepEqual(view.self, RAW.self);
  assert.equal(view.match_id, RAW.match_id);
});

test('the input object is not mutated', () => {
  const copy = structuredClone(RAW);
  shapeSnapshot(RAW);
  assert.deepEqual(RAW, copy);
});

test('ready:false and null pass through unchanged', () => {
  const nr = { ready: false, reason: 'bridge player not bound yet', frame: 3, match_id: 7 };
  assert.deepEqual(shapeSnapshot(nr), { view: nr, regions: null });
  assert.deepEqual(shapeSnapshot(null), { view: null, regions: null });
});

test('a ready snapshot without map or build_plan does not throw', () => {
  const { view, regions } = shapeSnapshot({ ready: true, frame: 1, match_id: 1 });
  assert.equal(regions, null);
  assert.equal(view.ready, true);
});
```

- [x] **Step 2: Run to verify it fails**

Run: `(cd tools/mcp-general && node --test test/view.test.mjs)`
Expected: FAIL — `Cannot find module '../view.mjs'`.

- [x] **Step 3: Implement `tools/mcp-general/view.mjs`**

```js
// SPDX-License-Identifier: GPL-3.0-only
//
// Presentation layer for the engine snapshot: keep what the model decides on,
// drop what it re-reads every turn for nothing. The engine reply is not changed;
// this runs in the MCP server only.
//  - map.regions: only the semantic aliases (my_base, enemy_start_N). The full
//    raw waypoint/trigger list (~260 names) is served by the list_regions tool.
//  - build_plan: only unfinished entries (not built, or still a scaffold);
//    finished ones are counted in build_plan_done.
//  - army.teams: a fixed placeholder in the engine, removed.

const ALIAS = /^(my_base|enemy_start_\d+)$/;

export function isRegionAlias(name) {
  return typeof name === 'string' && ALIAS.test(name);
}

export function shapeSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || raw.ready !== true) return { view: raw ?? null, regions: null };
  const view = { ...raw };
  let regions = null;
  if (raw.map && Array.isArray(raw.map.regions)) {
    regions = raw.map.regions.slice();
    view.map = { ...raw.map, regions: regions.filter(isRegionAlias) };
  }
  if (Array.isArray(raw.build_plan)) {
    const done = (e) => e && e.built === true && e.under_construction !== true;
    view.build_plan = raw.build_plan.filter((e) => !done(e));
    view.build_plan_done = raw.build_plan.length - view.build_plan.length;
  }
  if (raw.army && typeof raw.army === 'object') {
    const { teams, ...army } = raw.army;
    view.army = army;
  }
  return { view, regions };
}
```

- [x] **Step 4: Run to verify it passes**

Run: `(cd tools/mcp-general && node --test test/view.test.mjs)`
Expected: PASS (7 tests).

- [x] **Step 5: Add the `list_regions` tool and apply the view in the server.**

In `tools/mcp-general/tools.mjs`, add to `TOOLS` (after `get_game_state`):

```js
  {
    name: 'list_regions',
    op: null, // server-side: one observe, returns the full raw region list
    description:
      'List every region name on the map: the named ones (my_base, enemy_start_N) and all raw ' +
      'waypoint and trigger names. get_game_state only carries the named ones; call this when ' +
      'you need a specific raw location for attack or scout. The list does not change during a match.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
```

In `tools/mcp-general/mcp-server.mjs`:
- `import { shapeSnapshot, isRegionAlias } from './view.mjs';`
- In `dispatch`, add a branch for `tool.name === 'list_regions'`: `const obs = await control.send({ op: 'observe', args: {} });` — this observe resets the bridge's loss delta, so treat its `losses_since_last_observe` exactly like `get_game_state` does (fold it into the carry with the reply's `match_id` via the existing `addCarry`, since this reply does not show losses). If `obs.ready !== true`, return `obs` unchanged. Otherwise return `{ ready: true, regions: obs.map?.regions ?? [], aliases: (obs.map?.regions ?? []).filter(isRegionAlias) }`. Read how the `get_game_state` branch handles cancellation (`signal?.aborted`) and do the same.
- Wherever a snapshot is returned to the caller — the `get_game_state` result and `wait`'s `state` — replace it with `shapeSnapshot(snapshot).view` **after** the carry and loss merging (the merging reads `losses_since_last_observe`, which the view keeps). Do not shape snapshots used internally (the wait loop's readiness and `match_id` checks read the raw object).

- [x] **Step 6: Update the tests that depend on the old shape**
- `test/tools-list.test.mjs`: the expected tool count and name list gain `list_regions` (9 tools).
- `test/tools-forward.test.mjs`: add a case: a mock `control` whose `observe` returns the `RAW` snapshot above (copy it into the test) → `get_game_state`'s result has `map.regions` `['my_base','enemy_start_1']`; `list_regions`'s result has all five names and `aliases` `['my_base','enemy_start_1']`. Parse results the way the file already does (Task 3 changes the parsing later).
- `test/e2e.scripted.test.mjs` line ~136 picks `Player_2_Start` from `first.map.regions`, which no longer holds raw names. Change it to call `list_regions` once and pick `'Player_2_Start'` from its `regions` if present, else `regions[0]`; keep the existing assertion that `map.regions` is a non-empty array (the aliases).

- [x] **Step 7: Run the unit suite and the scripted E2E**

Run: `(cd tools/mcp-general && node --test $(ls test/*.test.mjs | grep -v -e wire -e e2e))` → all pass.
Run (foreground): `timeout 1200 node tools/mcp-general/test/e2e.scripted.test.mjs` → `ok — scripted general drove the full MCP -> control -> game loop`.

- [x] **Step 8: Docs.** `docs/LLM-GENERAL.md` §5: in the snapshot example, `map.regions` shows only aliases, `build_plan` only unfinished entries plus `"build_plan_done": 3`, no `army.teams`; in the field list, say what was trimmed and that `list_regions` returns the full list; add a `list_regions` row to the tools table (§6). `prompts/general-system.md`: replace "Region names come from get_game_state's map.regions" with "Use `my_base` and `enemy_start_N` from `map.regions`; call `list_regions` if you need a raw waypoint name."

- [x] **Step 9: Commit**

```bash
git add tools/mcp-general/view.mjs tools/mcp-general/test/view.test.mjs tools/mcp-general/mcp-server.mjs tools/mcp-general/tools.mjs tools/mcp-general/test/tools-list.test.mjs tools/mcp-general/test/tools-forward.test.mjs tools/mcp-general/test/e2e.scripted.test.mjs docs/LLM-GENERAL.md tools/mcp-general/prompts/general-system.md
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit -m "feat(mcp): slim snapshot (named regions, unfinished build plan) and list_regions"
```

---

### Task 2: "Since your last look" and alerts

**Files:**
- Create: `tools/mcp-general/changes.mjs`
- Create: `tools/mcp-general/test/changes.test.mjs`
- Modify: `tools/mcp-general/mcp-server.mjs` (last-look baseline; attach `changes` and `alerts`)
- Modify: `tools/mcp-general/test/tools-forward.test.mjs` and `tools/mcp-general/test/wait-interrupt.test.mjs` (baseline cases)
- Docs: `docs/LLM-GENERAL.md` §5, `tools/mcp-general/prompts/general-system.md`

**Interfaces:**
- Consumes: raw ready snapshots (the engine shape, before `shapeSnapshot`).
- Produces: `export function computeChanges(prev: object|null, next: object): object` — `{ first_look: true }` when `prev` is null or `prev.match_id !== next.match_id`; otherwise an object with only the non-empty keys among `structures_started`, `structures_completed`, `structures_lost`, `units_gained`, `units_lost`, `enemy_seen` (each `{ <template>: <count> }`), and `{}` when nothing changed.
- Produces: `export function computeAlerts(snap: object): string[]` — factual alerts, in this order when they apply: `under_attack`, `power_negative`, `cash_unspent`, `match_over`.
- Produces (server): `changes` and `alerts` keys on every ready snapshot returned by `get_game_state` and on `wait`'s `state`.

Definitions (all from raw snapshots of the same match):
- `structures_started[t]` = increase of `structures[t]` (the engine counts a scaffold as soon as it exists).
- `structures_completed[t]` = entries of `build_plan` with template `t` whose `under_construction` went from `true` in `prev` to `false` in `next` while `built` stayed `true` (match entries by index; the build list order is stable within a match).
- `structures_lost[t]` = decrease of `structures[t]`.
- `units_gained[t]` / `units_lost[t]` = increase / decrease of `army.by_type[t]`.
- `enemy_seen[t]` = increase, summed over `enemy.players[*].last_seen.army_seen` and `.structures_seen`, of the count for `t` (new types count fully).
- Alerts: `under_attack` when `self.under_attack === true`; `power_negative` when `self.power.surplus < 0`; `cash_unspent` when `self.cash >= 3000` and `production` is empty and no `build_plan` entry has `under_construction === true`; `match_over` when `match` is `won` or `lost`.

- [x] **Step 1: Write the failing tests** in `tools/mcp-general/test/changes.test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeChanges, computeAlerts } from '../changes.mjs';

const base = (over = {}) => ({
  ready: true, frame: 100, match_id: 5, match: 'ongoing',
  self: { cash: 1000, power: { produced: 10, consumed: 5, surplus: 5 }, under_attack: false },
  structures: { ChinaCommandCenter: 1, ChinaPowerPlant: 1 },
  army: { total: 2, by_type: { ChinaVehicleDozer: 1, ChinaTankBattleMaster: 1 } },
  production: [],
  build_plan: [
    { template: 'ChinaCommandCenter', built: true, under_construction: false, queued: false },
    { template: 'ChinaWarFactory', built: true, under_construction: true, queued: true },
  ],
  enemy: { players: [{ player: 2, last_seen: { structures_seen: {}, army_seen: {} } }] },
  ...over,
});

test('no previous look, or another match, is a first look', () => {
  assert.deepEqual(computeChanges(null, base()), { first_look: true });
  assert.deepEqual(computeChanges(base({ match_id: 4 }), base()), { first_look: true });
});

test('nothing changed gives an empty object', () => {
  assert.deepEqual(computeChanges(base(), base()), {});
});

test('structures started, completed and lost', () => {
  const next = base({
    structures: { ChinaCommandCenter: 1, ChinaBarracks: 1 },          // PowerPlant lost, Barracks started
    build_plan: [
      { template: 'ChinaCommandCenter', built: true, under_construction: false, queued: false },
      { template: 'ChinaWarFactory', built: true, under_construction: false, queued: true }, // finished
    ],
  });
  assert.deepEqual(computeChanges(base(), next), {
    structures_started: { ChinaBarracks: 1 },
    structures_completed: { ChinaWarFactory: 1 },
    structures_lost: { ChinaPowerPlant: 1 },
  });
});

test('units gained and lost, and enemies newly seen', () => {
  const next = base({
    army: { total: 3, by_type: { ChinaVehicleDozer: 1, ChinaTankBattleMaster: 0, ChinaInfantryRedguard: 2 } },
    enemy: { players: [{ player: 2, last_seen: { structures_seen: { AmericaBarracks: 1 }, army_seen: { AmericaTankCrusader: 3 } } }] },
  });
  assert.deepEqual(computeChanges(base(), next), {
    units_gained: { ChinaInfantryRedguard: 2 },
    units_lost: { ChinaTankBattleMaster: 1 },
    enemy_seen: { AmericaBarracks: 1, AmericaTankCrusader: 3 },
  });
});

test('missing sections do not throw', () => {
  assert.deepEqual(computeChanges({ ready: true, match_id: 1 }, { ready: true, match_id: 1 }), {});
});

test('alerts: none on a quiet base', () => {
  assert.deepEqual(computeAlerts(base()), []);
});

test('alerts: under attack, negative power, unspent cash, match over — in that order', () => {
  const s = base({
    match: 'lost',
    self: { cash: 12000, power: { produced: 0, consumed: 1, surplus: -1 }, under_attack: true },
    build_plan: [{ template: 'ChinaWarFactory', built: false, under_construction: false, queued: true }],
  });
  assert.deepEqual(computeAlerts(s), ['under_attack', 'power_negative', 'cash_unspent', 'match_over']);
});

test('cash is not "unspent" while something is building or producing', () => {
  assert.deepEqual(computeAlerts(base({ self: { cash: 9000, power: { surplus: 1 } } })), []); // WarFactory scaffold
  const producing = base({
    self: { cash: 9000, power: { surplus: 1 } },
    build_plan: [],
    production: [{ factory: 'ChinaWarFactory', item: 'ChinaTankBattleMaster', kind: 'unit', percent: 10, remaining: 1 }],
  });
  assert.deepEqual(computeAlerts(producing), []);
});
```

- [x] **Step 2: Run to verify it fails**

Run: `(cd tools/mcp-general && node --test test/changes.test.mjs)`
Expected: FAIL — `Cannot find module '../changes.mjs'`.

- [x] **Step 3: Implement `tools/mcp-general/changes.mjs`**

```js
// SPDX-License-Identifier: GPL-3.0-only
//
// "Since your last look" and factual alerts, computed in the MCP server from two
// raw engine snapshots of the same match. The first live match showed the model
// diffing snapshots by hand and missing a lost Power Plant; this does the diff.
// Alerts are facts, never advice: the model decides what to do.

const counts = (o) => (o && typeof o === 'object' ? o : {});

function diffCounts(prev, next) {
  const up = {}, down = {};
  const p = counts(prev), n = counts(next);
  for (const k of new Set([...Object.keys(p), ...Object.keys(n)])) {
    const d = (n[k] ?? 0) - (p[k] ?? 0);
    if (d > 0) up[k] = d; else if (d < 0) down[k] = -d;
  }
  return { up, down };
}

function enemySeen(snap) {
  const total = {};
  for (const pl of snap?.enemy?.players ?? []) {
    for (const src of [pl?.last_seen?.army_seen, pl?.last_seen?.structures_seen]) {
      for (const [k, v] of Object.entries(counts(src))) total[k] = (total[k] ?? 0) + v;
    }
  }
  return total;
}

function completed(prevPlan, nextPlan) {
  const out = {};
  if (!Array.isArray(prevPlan) || !Array.isArray(nextPlan)) return out;
  for (let i = 0; i < Math.min(prevPlan.length, nextPlan.length); i++) {
    const a = prevPlan[i], b = nextPlan[i];
    if (a && b && a.template === b.template && a.under_construction === true &&
        b.under_construction === false && b.built === true) {
      out[b.template] = (out[b.template] ?? 0) + 1;
    }
  }
  return out;
}

export function computeChanges(prev, next) {
  if (!prev || prev.match_id !== next.match_id) return { first_look: true };
  const out = {};
  const put = (k, o) => { if (Object.keys(o).length) out[k] = o; };
  const s = diffCounts(prev.structures, next.structures);
  put('structures_started', s.up);
  put('structures_completed', completed(prev.build_plan, next.build_plan));
  put('structures_lost', s.down);
  const u = diffCounts(prev.army?.by_type, next.army?.by_type);
  put('units_gained', u.up);
  put('units_lost', u.down);
  put('enemy_seen', diffCounts(enemySeen(prev), enemySeen(next)).up);
  return out;
}

export function computeAlerts(snap) {
  const a = [];
  if (snap?.self?.under_attack === true) a.push('under_attack');
  if ((snap?.self?.power?.surplus ?? 0) < 0) a.push('power_negative');
  const building = (snap?.build_plan ?? []).some((e) => e && e.under_construction === true);
  if ((snap?.self?.cash ?? 0) >= 3000 && (snap?.production ?? []).length === 0 && !building) a.push('cash_unspent');
  if (snap?.match === 'won' || snap?.match === 'lost') a.push('match_over');
  return a;
}
```

- [x] **Step 4: Run to verify it passes**

Run: `(cd tools/mcp-general && node --test test/changes.test.mjs)`
Expected: PASS (8 tests).

- [x] **Step 5: Wire it into the server with a delivered-only baseline.** In `tools/mcp-general/mcp-server.mjs`:
- `import { computeChanges, computeAlerts } from './changes.mjs';`
- Add server-level state `let lastLook = null; // raw snapshot most recently DELIVERED to the caller`.
- Add a helper used at the point a ready raw snapshot is about to be returned in a successful reply (the `get_game_state` result and `wait`'s `state`):

```js
  // Decorate a raw ready snapshot for delivery: diff against the last snapshot
  // the caller actually received, compute alerts, then slim it. Call this only
  // on the path that returns the reply; a cancelled or failed call never gets
  // here, so the baseline keeps pointing at what the caller last saw.
  const deliver = (raw) => {
    const changes = computeChanges(lastLook, raw);
    const alerts = computeAlerts(raw);
    lastLook = raw;
    return shapeSnapshot({ ...raw, changes, alerts }).view;
  };
```

  Replace Task 1's `shapeSnapshot(snapshot).view` calls on those two paths with `deliver(snapshot)` (after the loss/carry merge). Cancelled replies, error replies, interrupted/not-ready `wait` replies and `list_regions` do not call it.
- Add cases to `test/tools-forward.test.mjs`: (a) two `get_game_state` calls with a mock whose second snapshot has one fewer `ChinaPowerPlant` → first result `changes` is `{first_look:true}`, second is `{structures_lost:{ChinaPowerPlant:1}}`; (b) a mock snapshot with `self.under_attack:true` → `alerts` contains `'under_attack'`; (c) a `match_id` change between two calls → the second result is `{first_look:true}`.
- Add a case to `test/wait-interrupt.test.mjs`: deliver a `get_game_state` (baseline, 1 PowerPlant), then a `wait` that is **cancelled** after observing a snapshot with 0 PowerPlants, then a `get_game_state` returning 0 PowerPlants → its `changes.structures_lost` is `{ChinaPowerPlant:1}` (the cancelled wait did not move the baseline). Reuse the file's existing cancellation pattern.

- [x] **Step 6: Run the unit suite**

Run: `(cd tools/mcp-general && node --test $(ls test/*.test.mjs | grep -v -e wire -e e2e))` → all pass.

- [x] **Step 7: Docs.** `docs/LLM-GENERAL.md` §5: document `changes` (keys, `first_look`, baseline = the last snapshot delivered to the caller, a cancelled call does not move it) and `alerts` (the four values and their exact conditions, "facts, not advice"). `prompts/general-system.md`, "Reading the situation": add "Read `changes` first: it lists what started, finished, died and appeared since your last look. `alerts` flags facts that usually need action (`under_attack`, `power_negative`, `cash_unspent`, `match_over`)."

- [x] **Step 8: Commit**

```bash
git add tools/mcp-general/changes.mjs tools/mcp-general/test/changes.test.mjs tools/mcp-general/mcp-server.mjs tools/mcp-general/test/tools-forward.test.mjs tools/mcp-general/test/wait-interrupt.test.mjs docs/LLM-GENERAL.md tools/mcp-general/prompts/general-system.md
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit -m "feat(mcp): changes since the last look and factual alerts in every snapshot"
```

---

### Task 3: Readable report and two-block results

**Files:**
- Create: `tools/mcp-general/report.mjs`
- Create: `tools/mcp-general/test/report.test.mjs`
- Create: `tools/mcp-general/test/lib/result.mjs`
- Modify: `tools/mcp-general/mcp-server.mjs` (result construction and span enrichment)
- Modify: every test that reads `content[0].text` as JSON: `test/tools-forward.test.mjs`, `test/wait-not-ready.test.mjs`, `test/wait-interrupt.test.mjs`, `test/validate.test.mjs` (only where it parses a successful result), `test/e2e.scripted.test.mjs`
- Docs: `docs/LLM-GENERAL.md` (result format, §6 intro), `tools/mcp-general/AGENT.md`

**Interfaces:**
- Consumes: the delivered result objects (snapshots already decorated by Task 2).
- Produces: `export function renderReport(toolName: string, result: object): string` — plain text, at most 6 lines, no JSON.
- Produces: every successful tools/call result is `{ content: [ {type:'text', text: <report>}, {type:'text', text: JSON.stringify(result)} ], structuredContent: result }`. Error results (`isError:true`) keep their single text block.
- Produces (tests): `export function parseResult(res)` in `test/lib/result.mjs` → `res.structuredContent ?? JSON.parse(res.content.at(-1).text)`.

Report rules:
- **Snapshot** (`get_game_state`, and the `state` of a completed `wait`): line 1 `<faction> | cash <n> | power <surplus with sign> | <army.total> units | match <match>`; line 2 `Since last look: ...` from `changes` (`first look of this match`, `nothing new`, or `;`-joined parts such as `lost ChinaPowerPlant`, `finished ChinaWarFactory`, `started ChinaBarracks`, `units lost: ChinaTankBattleMaster x2`, `enemy seen: AmericaTankCrusader x3`); line 3 `Alerts: <comma list>` only when `alerts` is non-empty; line 4 `Threats near base: <type> x<count>, ...` only when any `threats_near_me` exists; line 5 `Building: ...` from `production` (items) and unfinished `build_plan` entries with `under_construction:true`, only when non-empty.
- **`ready:false`**: `Not ready: <reason>. Wait a few seconds and call get_game_state again.`
- **`wait`**: line 1 `Waited <waited_game_seconds> game s (completed)` or `(cut short by the wall cap)`, then the snapshot report of `state`. `interrupted:true`: `Wait interrupted: <reason>. Call get_game_state before acting.` `cancelled:true`: `Wait cancelled.` `accepted:false` without `interrupted` (not ready): `Wait did not start: <reason>.`
- **Write tools** (`set_build_priorities`, `set_team_priorities`, `build_now`, `train_now`, `attack`, `scout`): `accepted:false` → `REFUSED: <reason>` (always the first word, Review Focus 5), plus ` Retry once the factory is finished.` when the reason matches `/factor|tech/i`, or ` Wait; it is already a priority.` when it matches `/already built or queued/`. `accepted:true` → one sentence per tool: `Build order set: <applied_order joined>. The AI builds in this order on its own schedule.` / `Team priorities set for <active_teams names>.` / `Requested <template> now. Confirm: build_plan entry queued.` / `Requested team <team> now. Confirm: team_queue entry with priority:true.` / `Attack ordered to <target_region>.` (+ ` Warning: <warning>` when present) / `Scout sent to <region>.`
- **`list_regions`**: `<regions.length> regions. Named: <aliases joined>.`
- Anything else: `OK.`

- [x] **Step 1: Write the failing tests** in `tools/mcp-general/test/report.test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderReport } from '../report.mjs';

const snap = (over = {}) => ({
  ready: true, match_id: 5, match: 'ongoing',
  self: { faction: 'China', cash: 4200, power: { surplus: 20 }, under_attack: false },
  army: { total: 12, by_type: {} },
  production: [], build_plan: [], changes: {}, alerts: [],
  enemy: { players: [{ player: 2, threats_near_me: [] }] },
  ...over,
});

test('snapshot: headline and "nothing new"', () => {
  const r = renderReport('get_game_state', snap());
  assert.equal(r.split('\n')[0], 'China | cash 4200 | power +20 | 12 units | match ongoing');
  assert.match(r, /^Since last look: nothing new$/m);
  assert.doesNotMatch(r, /Alerts:|Threats|Building:|\{/);
});

test('snapshot: changes, alerts, threats and building are rendered', () => {
  const r = renderReport('get_game_state', snap({
    changes: { structures_lost: { ChinaPowerPlant: 1 }, structures_completed: { ChinaWarFactory: 1 },
      units_lost: { ChinaTankBattleMaster: 2 }, enemy_seen: { AmericaTankCrusader: 3 } },
    alerts: ['under_attack', 'power_negative'],
    enemy: { players: [{ player: 2, threats_near_me: [{ type: 'AmericaTankCrusader', count: 3 }] }] },
    production: [{ factory: 'ChinaWarFactory', item: 'ChinaTankBattleMaster', kind: 'unit', percent: 40, remaining: 1 }],
  }));
  assert.match(r, /lost ChinaPowerPlant/);
  assert.match(r, /finished ChinaWarFactory/);
  assert.match(r, /units lost: ChinaTankBattleMaster x2/);
  assert.match(r, /enemy seen: AmericaTankCrusader x3/);
  assert.match(r, /^Alerts: under_attack, power_negative$/m);
  assert.match(r, /^Threats near base: AmericaTankCrusader x3$/m);
  assert.match(r, /^Building: .*ChinaTankBattleMaster/m);
  assert.ok(r.split('\n').length <= 6);
});

test('snapshot: first look', () => {
  assert.match(renderReport('get_game_state', snap({ changes: { first_look: true } })), /first look of this match/);
});

test('not ready', () => {
  assert.equal(renderReport('get_game_state', { ready: false, reason: 'bridge player not bound yet', frame: 3 }),
    'Not ready: bridge player not bound yet. Wait a few seconds and call get_game_state again.');
});

test('wait: completed, cut short, interrupted, cancelled, not started', () => {
  assert.match(renderReport('wait', { accepted: true, completed: true, waited_game_seconds: 20, state: snap() }),
    /^Waited 20 game s \(completed\)\nChina \| cash 4200/);
  assert.match(renderReport('wait', { accepted: true, completed: false, waited_game_seconds: 7.5, state: snap() }),
    /^Waited 7\.5 game s \(cut short by the wall cap\)/);
  assert.equal(renderReport('wait', { accepted: false, completed: false, interrupted: true, reason: 'match reset: match_id changed' }),
    'Wait interrupted: match reset: match_id changed. Call get_game_state before acting.');
  assert.equal(renderReport('wait', { accepted: false, completed: false, cancelled: true }), 'Wait cancelled.');
  assert.equal(renderReport('wait', { accepted: false, completed: false, reason: 'game not ready (bridge player not bound)' }),
    'Wait did not start: game not ready (bridge player not bound).');
});

test('refusals lead with REFUSED and add a retry hint', () => {
  const r1 = renderReport('train_now', { accepted: false, reason: 'cannot train X now: required factories/tech missing' });
  assert.match(r1, /^REFUSED: cannot train X now/);
  assert.match(r1, /Retry once the factory is finished\.$/);
  const r2 = renderReport('build_now', { accepted: false, reason: 'every barracks in the build list is already built or queued' });
  assert.match(r2, /^REFUSED: .*Wait; it is already a priority\.$/);
  assert.match(renderReport('attack', { accepted: false, reason: 'no attack-role teams available' }), /^REFUSED: no attack-role teams available$/);
});

test('accepted write replies say what happened and how to confirm', () => {
  assert.equal(renderReport('build_now', { accepted: true, effect: 'requested_now', template: 'ChinaWarFactory' }),
    'Requested ChinaWarFactory now. Confirm: build_plan entry queued.');
  assert.equal(renderReport('train_now', { accepted: true, effect: 'requested_now', team: 'China Big Base Expanders1' }),
    'Requested team China Big Base Expanders1 now. Confirm: team_queue entry with priority:true.');
  assert.equal(renderReport('attack', { accepted: true, effect: 'units_ordered', target_region: 'enemy_start_1', warning: 'target not visible' }),
    'Attack ordered to enemy_start_1. Warning: target not visible');
  assert.match(renderReport('set_build_priorities', { accepted: true, effect: 'priority_changed', applied_order: ['power_plant', 'war_factory'] }),
    /^Build order set: power_plant, war_factory\./);
});

test('list_regions', () => {
  assert.equal(renderReport('list_regions', { ready: true, regions: ['my_base', 'enemy_start_1', 'Waypoint 3'], aliases: ['my_base', 'enemy_start_1'] }),
    '3 regions. Named: my_base, enemy_start_1.');
});
```

Before writing Step 3, read the actual reply shapes of `attack`, `scout` and `set_team_priorities` in `docs/LLM-GENERAL.md` §6 (field names such as `target_region`, `region`, `active_teams`) and use those names; if a field the rules name does not exist in the real reply, render without it rather than inventing it, and say so in your report.

- [x] **Step 2: Run to verify it fails**

Run: `(cd tools/mcp-general && node --test test/report.test.mjs)`
Expected: FAIL — `Cannot find module '../report.mjs'`.

- [x] **Step 3: Implement `tools/mcp-general/report.mjs`** following the rules above exactly (pure function, no I/O; `x<n>` counts; power sign `+` for `>= 0`). Keep it under ~150 lines.

- [x] **Step 4: Run to verify it passes**

Run: `(cd tools/mcp-general && node --test test/report.test.mjs)` → PASS.

- [x] **Step 5: Two-block results in the server.** In `mcp-server.mjs`, replace the final `return { content: [{ type: 'text', text: JSON.stringify(result) }] };` (and the `cancelledReply` builder) with:

```js
    return {
      content: [
        { type: 'text', text: renderReport(name, result) },
        { type: 'text', text: JSON.stringify(result) },
      ],
      structuredContent: result,
    };
```

  Update the span enrichment in the tools/call handler to read `res.structuredContent` (fall back to parsing the last text block) instead of `content[0].text`.

- [x] **Step 6: Migrate the tests.** Create `test/lib/result.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// The tool result's data: structuredContent, or the last text block (compact JSON).
export function parseResult(res) {
  if (res && res.structuredContent !== undefined) return res.structuredContent;
  return JSON.parse(res.content.at(-1).text);
}
```

  Replace every `JSON.parse(<res>.content[0].text)` on a successful result in the unit tests and `e2e.scripted.test.mjs` with `parseResult(<res>)`. Add one assertion in `tools-forward.test.mjs` that a successful result has exactly two text blocks, the first containing no `{`, and that `structuredContent` deep-equals the parsed second block.

- [x] **Step 7: Run the unit suite and both E2E runs** (foreground):
`(cd tools/mcp-general && node --test $(ls test/*.test.mjs | grep -v -e wire -e e2e))`; `timeout 1200 node tools/mcp-general/test/e2e.scripted.test.mjs`; `EXTRA=-bridge timeout 1200 node tools/mcp-general/test/e2e.scripted.test.mjs`. All pass.

- [x] **Step 8: Docs.** `docs/LLM-GENERAL.md`: a short "Result format" paragraph before the tools table (report block, JSON block, `structuredContent`; clients show the report, the data is identical in the other two). `tools/mcp-general/AGENT.md`: the same in one line.

- [x] **Step 9: Commit**

```bash
git add tools/mcp-general/report.mjs tools/mcp-general/test/report.test.mjs tools/mcp-general/test/lib/result.mjs tools/mcp-general/mcp-server.mjs tools/mcp-general/test/*.test.mjs docs/LLM-GENERAL.md tools/mcp-general/AGENT.md
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit -m "feat(mcp): readable report first in every tool result, data in structuredContent"
```

---

### Task 4: Honest, easy tools

**Files:**
- Modify: `tools/mcp-general/tools.mjs`, `tools/mcp-general/mcp-server.mjs` (tools/list passes `annotations`)
- Modify: `tools/mcp-general/test/tools-list.test.mjs`, `tools/mcp-general/test/validate.test.mjs`
- Docs: `docs/LLM-GENERAL.md` §6

**Interfaces:**
- Consumes: the tool list from Tasks 1–3.
- Produces: each tool object gains `annotations` (MCP `ToolAnnotations`): `get_game_state` and `list_regions` → `{ readOnlyHint: true, idempotentHint: true, openWorldHint: false }`; `wait` → `{ readOnlyHint: true, openWorldHint: false }`; the six write tools → `{ readOnlyHint: false, destructiveHint: false, openWorldHint: false }`, plus `idempotentHint: true` for `set_build_priorities` and `set_team_priorities`. `tools/list` returns `annotations` alongside `name`, `description`, `inputSchema`.
- Produces: `attack`'s schema drops the `commit` property (the engine ignores it). A call that still passes `commit` is rejected by validation (`additionalProperties:false`) with the usual "invalid arguments" error.

- [x] **Step 1: Failing tests.** In `test/tools-list.test.mjs`: assert every tool has an `annotations` object; `get_game_state.annotations.readOnlyHint === true`; `build_now.annotations.readOnlyHint === false`; every description is at most 400 characters; `attack.inputSchema.properties` has no `commit`. In `test/validate.test.mjs`: `validateArgs(attackSchema, { target_region: 'my_base', commit: 'all' })` returns a non-empty problem list.
- [x] **Step 2: Run — expect FAIL.** `(cd tools/mcp-general && node --test test/tools-list.test.mjs test/validate.test.mjs)`
- [x] **Step 3: Implement.** Add the annotations; remove `commit`; pass `annotations` through in the `ListToolsRequestSchema` handler. Rewrite every description to at most 400 characters in this pattern: what it does (one sentence), when to use it (one sentence), how to confirm (one sentence), and one short example reply, e.g. for `build_now`: `Example reply: "Requested ChinaWarFactory now. Confirm: build_plan entry queued."`. Move the edge cases now in the descriptions (queued never clears; team_queue exit conditions; fog warning detail) into `prompts/general-system.md` if they are not already there — check first; do not duplicate.
- [x] **Step 4: Run the unit suite — PASS.**
- [x] **Step 5: Docs.** `docs/LLM-GENERAL.md` §6: drop `commit` from the `attack` row; mention annotations in one sentence; note in §13 that `commit` was removed until the engine differentiates it (keep the open item about attack committing every team).
- [x] **Step 6: Commit** — `git add tools/mcp-general/tools.mjs tools/mcp-general/mcp-server.mjs tools/mcp-general/test/tools-list.test.mjs tools/mcp-general/test/validate.test.mjs tools/mcp-general/prompts/general-system.md docs/LLM-GENERAL.md` then `git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit -m "feat(mcp): tool annotations, short descriptions with examples; drop the ignored attack commit"`

---

### Task 5: One-call loop, pre-allowed tools, measured result

**Files:**
- Modify: `tools/mcp-general/prompts/general-system.md` (decision loop)
- Modify: `docs/PLAY-WITH-AN-LLM.md` (section 5 Step 4 prompt, Step 5 permissions, section 11 reference, limitations table rows about `army.teams` and regions)
- Modify: `tools/mcp-general/test/e2e.scripted.test.mjs` (print result sizes)
- Modify: `docs/superpowers/RESULTS-llm-general.md` (a "Tool result size" subsection inside the current v2 verification section)
- Modify: `docs/LLM-GENERAL.md` §13 / `docs/OPEN-ITEMS.md` §LG (close "`army.teams` placeholder"; record the new format)

- [x] **Step 1: The decision loop.** Rewrite "The decision loop" in `prompts/general-system.md`:

```markdown
## The decision loop

1. At the start, and after any `wait` that returns `interrupted`, call **`get_game_state`**.
2. Read the report's first lines: `changes` (what happened since your last look) and `alerts`.
3. Issue **one or a few** orders.
4. **`wait`** 10–20 game seconds (20–30 after changing priorities; 3–5 during a fight). `wait`
   returns the new state, so you do not need `get_game_state` after it. Go to step 2.
```

  Update "Knowing what your orders did" so it no longer says "start every cycle here", and make sure no other line in the prompt still tells the model to call `get_game_state` every cycle.
- [x] **Step 2: Pre-allowed tools.** In `docs/PLAY-WITH-AN-LLM.md` section 5, replace Step 5's "choose allow for the session" advice with the permission rule, keeping the old advice as the fallback:

```json
{ "permissions": { "allow": ["mcp__generals"] } }
```

  placed in `~/.claude/settings.json` (all projects) or `.claude/settings.json` in the directory you start Claude Code from, or passed as `claude --allowedTools mcp__generals`. Verify the rule syntax against the Claude Code documentation before writing it (search the docs for "mcp__" permission rules); if the documented form differs, use the documented form and say so in the report. Also update section 11 (tool table gains `list_regions`; snapshot table gains `changes`, `alerts`, `build_plan_done`; `map.regions` = named only) and section 7 (remove the `army.teams` row; add "Raw waypoint names are not in the snapshot — the model calls `list_regions`").
- [x] **Step 3: Measure.** In `e2e.scripted.test.mjs`, after each tool call, log `bytes <tool> text=<first block length> data=<JSON block length>` to stderr; at the end log the largest `get_game_state` data size and report size. Run both E2E runs (foreground) and record, in `RESULTS-llm-general.md` under the current v2 verification section, a small table: largest snapshot data bytes before (6,495, from `verification-2.log`) and after; report size; calls per cycle before (2: `get_game_state` + `wait`) and after (1: `wait`).
- [x] **Step 4: Run the unit suite and `bash scripts/ci.sh` (after committing) — ALL GREEN.**
- [x] **Step 5: Commit** — `git add tools/mcp-general/prompts/general-system.md docs/PLAY-WITH-AN-LLM.md tools/mcp-general/test/e2e.scripted.test.mjs docs/superpowers/RESULTS-llm-general.md docs/LLM-GENERAL.md docs/OPEN-ITEMS.md` then `git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit -m "docs(mcp): one-call loop, pre-allowed tools, measured result size"`

---

## Self-review notes

- Spec coverage: (A) readable results → Task 3; (B) decision-oriented snapshot → Tasks 1 (slim, `list_regions`) and 2 (`changes`, `alerts`); (C) one reply shape, honest schema, annotations, short descriptions → Tasks 3 (reply sentences, refusal hints) and 4; (D) one-call loop → Task 5; (E) pre-allowed tools → Task 5. Measurement → Task 5.
- Types: `shapeSnapshot` returns `{view, regions}` (Task 1) and Task 2's `deliver` uses `.view`; `computeChanges(prev, next)` / `computeAlerts(snap)` take raw snapshots, called before `shapeSnapshot` in `deliver`; `renderReport(toolName, result)` reads the delivered (decorated, slimmed) object; `parseResult(res)` is the only test-side reader after Task 3.
- Not in scope: engine changes; multi-agent control; a spectator overlay; changing the order of `set_*` semantics.
