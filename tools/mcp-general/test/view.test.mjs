// SPDX-License-Identifier: GPL-3.0-or-later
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

test('aliases are my_base, enemy_start_N and start_N only', () => {
  assert.equal(isRegionAlias('my_base'), true);
  assert.equal(isRegionAlias('enemy_start_1'), true);
  assert.equal(isRegionAlias('enemy_start_12'), true);
  assert.equal(isRegionAlias('enemy_start_'), false);
  // Round B: starts that are neither ours nor a resolved enemy's are start_<waypoint number>.
  assert.equal(isRegionAlias('start_3'), true);
  assert.equal(isRegionAlias('start_'), false);
  assert.equal(isRegionAlias('start_3x'), false);
  assert.equal(isRegionAlias('Player_1_Start'), false);
  assert.equal(isRegionAlias('Waypoint 3'), false);
});

test('map.regions keeps only aliases; the full list is returned separately', () => {
  const { view, regions } = shapeSnapshot(RAW);
  assert.deepEqual(view.map.regions, ['my_base', 'enemy_start_1']);
  assert.deepEqual(regions, RAW.map.regions);
});

test('build_plan keeps unfinished entries and counts finished, unqueued ones', () => {
  const { view } = shapeSnapshot(RAW);
  // finished = built && !under_construction (CommandCenter, Barracks).
  // ChinaBarracks is finished but still queued:true, so it stays in build_plan;
  // only ChinaCommandCenter (finished, queued:false) is dropped/counted.
  assert.deepEqual(view.build_plan.map((e) => e.template), ['ChinaPowerPlant', 'ChinaWarFactory', 'ChinaBarracks']);
  assert.equal(view.build_plan_done, 1);
});

test('a finished entry that is queued:true stays visible; a finished, unqueued one does not', () => {
  const raw = {
    ready: true, frame: 1, match_id: 1,
    build_plan: [
      { template: 'A', built: true, under_construction: false, queued: true },  // finished, queued: kept
      { template: 'B', built: true, under_construction: false, queued: false }, // finished, unqueued: dropped
    ],
  };
  const { view } = shapeSnapshot(raw);
  assert.deepEqual(view.build_plan.map((e) => e.template), ['A']);
  assert.equal(view.build_plan_done, 1);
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

test('map.alias_owners survives the view, and start_N stays in map.regions', () => {
  const raw = { ready: true, frame: 1, match_id: 1,
    map: { regions: ['my_base', 'enemy_start_1', 'start_3', 'Player_1_Start', 'Waypoint 3'],
      alias_owners: { my_base: 3, enemy_start_1: 2 } } };
  const { view } = shapeSnapshot(raw);
  assert.deepEqual(view.map.regions, ['my_base', 'enemy_start_1', 'start_3']);
  assert.deepEqual(view.map.alias_owners, { my_base: 3, enemy_start_1: 2 });
});
