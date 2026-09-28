// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeChanges, computeAlerts } from '../changes.mjs';

const base = (over = {}) => ({
  ready: true, frame: 100, match_id: 5, match: 'ongoing',
  self: { cash: 1000, power: { produced: 10, consumed: 5, surplus: 5 }, under_attack: false },
  structures: { ChinaCommandCenter: 1, ChinaPowerPlant: 1 },
  army: { total: 2, by_type: { ChinaVehicleDozer: 1, ChinaTankBattleMaster: 1 } },
  economy: { supply_collectors: 1, income_per_min: 500 },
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
    units_new: { ChinaInfantryRedguard: 2 },
    units_gone: { ChinaTankBattleMaster: 1 },
    enemy_seen: { AmericaBarracks: 1, AmericaTankCrusader: 3 },
  });
});

test('structures_completed is order-independent: a reorder of the build plan still attributes the one that finished', () => {
  // Reorder the two prev entries in next, and finish the second (now first) one.
  const prev = base({
    build_plan: [
      { template: 'ChinaWarFactory', built: true, under_construction: true, queued: true },
      { template: 'ChinaBarracks', built: true, under_construction: true, queued: true },
    ],
  });
  const next = base({
    build_plan: [
      { template: 'ChinaBarracks', built: true, under_construction: false, queued: true }, // finished
      { template: 'ChinaWarFactory', built: true, under_construction: true, queued: true }, // still building
    ],
  });
  assert.deepEqual(computeChanges(prev, next), { structures_completed: { ChinaBarracks: 1 } });
});

test('a pure reorder with nothing finished reports no structures_completed', () => {
  const prev = base({
    build_plan: [
      { template: 'ChinaWarFactory', built: true, under_construction: true, queued: true },
      { template: 'ChinaBarracks', built: true, under_construction: true, queued: true },
    ],
  });
  const next = base({
    build_plan: [
      { template: 'ChinaBarracks', built: true, under_construction: true, queued: true },
      { template: 'ChinaWarFactory', built: true, under_construction: true, queued: true },
    ],
  });
  assert.deepEqual(computeChanges(prev, next), {});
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

test('alerts: economy_stalled and no_builders append after the existing ones', () => {
  const s = base({
    match: 'lost',
    self: { cash: 12000, power: { produced: 0, consumed: 1, surplus: -1 }, under_attack: true },
    build_plan: [{ template: 'ChinaWarFactory', built: false, under_construction: false, queued: true }],
    economy: { supply_collectors: 0, income_per_min: 0 },
    army: { total: 1, by_type: { ChinaTankBattleMaster: 1 } },
  });
  assert.deepEqual(computeAlerts(s),
    ['under_attack', 'power_negative', 'cash_unspent', 'match_over', 'economy_stalled', 'no_builders']);
});

test('economy_stalled needs both supply_collectors:0 and income_per_min:0', () => {
  assert.deepEqual(computeAlerts(base({ economy: { supply_collectors: 0, income_per_min: 500 } })), []);
  assert.deepEqual(computeAlerts(base({ economy: { supply_collectors: 1, income_per_min: 0 } })), []);
  assert.deepEqual(computeAlerts(base({ economy: { supply_collectors: 0, income_per_min: 0 } })), ['economy_stalled']);
});

test('economy_stalled and no_builders never fire without an economy/army section', () => {
  assert.deepEqual(computeAlerts({ ready: true, match: 'ongoing', self: {} }), []);
});

test('no_builders matches Dozer (China/USA) and Worker (GLA) regardless of faction prefix', () => {
  assert.deepEqual(computeAlerts(base({ army: { total: 1, by_type: { ChinaVehicleDozer: 1 } } })), []);
  assert.deepEqual(computeAlerts(base({ army: { total: 1, by_type: { AmericaVehicleDozer: 1 } } })), []);
  assert.deepEqual(computeAlerts(base({ army: { total: 1, by_type: { GLAInfantryWorker: 1 } } })), []);
  assert.deepEqual(computeAlerts(base({ army: { total: 1, by_type: { ChinaTankBattleMaster: 1 } } })), ['no_builders']);
});

test('no_builders does not fire when army.by_type is absent (only when it exists)', () => {
  assert.deepEqual(computeAlerts(base({ army: { total: 0 } })), []);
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
