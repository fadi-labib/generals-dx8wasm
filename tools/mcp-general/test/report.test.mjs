// SPDX-License-Identifier: GPL-3.0-or-later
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
      units_gone: { ChinaTankBattleMaster: 2 }, enemy_seen: { AmericaTankCrusader: 3 } },
    alerts: ['under_attack', 'power_negative'],
    enemy: { players: [{ player: 2, threats_near_me: [{ type: 'AmericaTankCrusader', count: 3 }] }] },
    production: [{ factory: 'ChinaWarFactory', item: 'ChinaTankBattleMaster', kind: 'unit', percent: 40, remaining: 1 }],
  }));
  assert.match(r, /lost ChinaPowerPlant/);
  assert.match(r, /finished ChinaWarFactory/);
  assert.match(r, /units gone: ChinaTankBattleMaster x2/);
  assert.match(r, /enemy seen: AmericaTankCrusader x3/);
  assert.match(r, /^Alerts: under_attack, power_negative$/m);
  assert.match(r, /^Threats near base: AmericaTankCrusader x3$/m);
  assert.match(r, /^Building: .*ChinaTankBattleMaster/m);
  assert.ok(r.split('\n').length <= 6);
});

test('snapshot: structures_rebuilding renders as "rebuilding X"', () => {
  const r = renderReport('get_game_state', snap({
    changes: { structures_lost: { GLABarracks: 1 }, structures_rebuilding: { GLABarracks: 1 } },
  }));
  assert.match(r, /^Since last look: lost GLABarracks; rebuilding GLABarracks$/m);
});

test('snapshot: destroyed units/buildings from losses_since_last_observe append to "Since last look"', () => {
  const r = renderReport('get_game_state', snap({
    changes: { units_gone: { ChinaTankBattleMaster: 1 } },
    losses_since_last_observe: { units_destroyed: 5, buildings_destroyed: 2 },
  }));
  assert.match(r, /^Since last look: units gone: ChinaTankBattleMaster x1; totals: destroyed 5 units, 2 buildings$/m);
});

test('snapshot: destroyed appears alone when there is otherwise nothing new', () => {
  const r = renderReport('get_game_state', snap({
    losses_since_last_observe: { units_destroyed: 3, buildings_destroyed: 0 },
  }));
  assert.match(r, /^Since last look: totals: destroyed 3 units$/m);
});

test('snapshot: no destroyed clause when both counts are zero or missing', () => {
  const r1 = renderReport('get_game_state', snap({ losses_since_last_observe: { units_destroyed: 0, buildings_destroyed: 0 } }));
  assert.match(r1, /^Since last look: nothing new$/m);
  const r2 = renderReport('get_game_state', snap());
  assert.match(r2, /^Since last look: nothing new$/m);
});

test('snapshot: a same-turn replacement (build+destroy net to zero in changes) still shows our own loss', () => {
  const r = renderReport('get_game_state', snap({
    changes: {},
    losses_since_last_observe: { buildings_lost: 1 },
  }));
  assert.match(r, /^Since last look: totals: lost 1 building$/m);
  assert.ok(r.split('\n').length <= 6);
});

test('snapshot: lost units and buildings both render, alongside destroyed, in one totals clause', () => {
  const r = renderReport('get_game_state', snap({
    changes: {},
    losses_since_last_observe: { units_lost: 2, buildings_lost: 1, units_destroyed: 3 },
  }));
  assert.match(r, /^Since last look: totals: lost 2 units, 1 building, destroyed 3 units$/m);
});

test('snapshot: first look', () => {
  assert.match(renderReport('get_game_state', snap({ changes: { first_look: true } })), /first look of this match/);
});

test('snapshot: a stale reply (out-of-order, older than the current baseline) renders distinctly, never a diff', () => {
  const r = renderReport('get_game_state', snap({ changes: { stale: true } }));
  assert.match(r, /^Since last look: stale reply \(an older look arrived after a newer one\); not compared to your last look$/m);
  assert.doesNotMatch(r, /first look of this match|lost |started |finished /);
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

test('wait: raw float waited_game_seconds is rounded to one decimal in the report only', () => {
  const r = renderReport('wait', { accepted: true, completed: true, waited_game_seconds: 20.033333333333335, state: snap() });
  assert.match(r, /^Waited 20 game s \(completed\)/);
});

test('list_regions on ready:false points back at list_regions, not get_game_state', () => {
  assert.equal(renderReport('list_regions', { ready: false, reason: 'bridge player not bound yet', frame: 3 }),
    'Not ready: bridge player not bound yet. Wait a few seconds and call list_regions again.');
});

test('renderReport tolerates a null/undefined result instead of throwing', () => {
  assert.equal(typeof renderReport('get_game_state', null), 'string');
  assert.equal(typeof renderReport('get_game_state', undefined), 'string');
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
  // NOTE: attack's real reply fields are `target` and `teams_committed` (docs/LLM-GENERAL.md §5),
  // not `target_region`. `teams_committed` is incremented once per unit ordered
  // (ControlBridge.cpp:1303-1309,1324), so the report says "units".
  assert.equal(renderReport('attack', { accepted: true, effect: 'units_ordered', target: 'enemy_start_1', teams_committed: 4, warning: 'target not visible' }),
    'Attack ordered to enemy_start_1 (4 units committed). Warning: target not visible');
  assert.match(renderReport('set_build_priorities', { accepted: true, effect: 'priority_changed', applied_order: ['power_plant', 'war_factory'] }),
    /^Build order set: power_plant, war_factory\./);
});

test('list_regions', () => {
  assert.equal(renderReport('list_regions', { ready: true, regions: ['my_base', 'enemy_start_1', 'Waypoint 3'], aliases: ['my_base', 'enemy_start_1'] }),
    '3 regions. Named: my_base, enemy_start_1.');
});

test('list_regions names the owning player of my_base and enemy_start_N; start_N has none', () => {
  assert.equal(renderReport('list_regions', { ready: true, regions: ['my_base', 'enemy_start_1', 'start_3', 'Waypoint 3'],
    aliases: ['my_base', 'enemy_start_1', 'start_3'], alias_owners: { my_base: 1, enemy_start_1: 0 } }),
    '4 regions. Named: my_base (player 1), enemy_start_1 (player 0), start_3.');
});

test('list_regions: a bridge error reply (accepted:false, no ready field) renders REFUSED, not a crash', () => {
  assert.equal(
    renderReport('list_regions', { accepted: false, reason: 'exception in bridge op' }),
    'REFUSED: exception in bridge op',
  );
});

test('list_regions: any other reply lacking `regions` renders as not ready, instead of throwing', () => {
  assert.doesNotThrow(() => renderReport('list_regions', {}));
  assert.match(renderReport('list_regions', {}), /Not ready/);
  assert.doesNotThrow(() => renderReport('list_regions', { ready: true }));
  assert.match(renderReport('list_regions', { ready: true }), /Not ready/);
});

test('not ready with no reason given falls back to a plain phrase, not "undefined"', () => {
  assert.equal(renderReport('get_game_state', { ready: false, frame: 3 }),
    'Not ready: no reason given. Wait a few seconds and call get_game_state again.');
  assert.equal(renderReport('list_regions', {}),
    'Not ready: no reason given. Wait a few seconds and call list_regions again.');
});

// Finding 2: a failed observation must never render as a fabricated snapshot
// ("undefined | cash undefined | power +0 | 0 units | match undefined").
test('get_game_state: a bridge error reply (accepted:false, no ready) renders REFUSED, not a snapshot', () => {
  assert.equal(renderReport('get_game_state', { accepted: false, reason: 'exception in bridge op' }),
    'REFUSED: exception in bridge op');
});

test('get_game_state: a reply that is not ready:true renders as not ready, never a headline', () => {
  for (const r of [{}, { frame: 3 }, { ready: 'yes' }, { accepted: true }]) {
    const text = renderReport('get_game_state', r);
    assert.match(text, /^Not ready: /, JSON.stringify(r));
    assert.doesNotMatch(text, /undefined|cash|Since last look/, JSON.stringify(r));
  }
});

test('wait: a refused observation renders REFUSED; a state that is not a ready snapshot renders not ready', () => {
  assert.equal(renderReport('wait', { accepted: false, completed: false, refused: true, reason: 'exception in bridge op', wall_seconds: 0 }),
    'REFUSED: exception in bridge op');
  const r = renderReport('wait', { accepted: true, completed: true, waited_game_seconds: 1, state: { accepted: false, reason: 'boom' } });
  assert.doesNotMatch(r, /undefined|cash/);
  assert.match(r, /REFUSED: boom/);
  const r2 = renderReport('wait', { accepted: true, completed: true, waited_game_seconds: 1, state: undefined });
  assert.doesNotMatch(r2, /undefined|cash/);
  assert.match(r2, /Not ready/);
});
