// SPDX-License-Identifier: GPL-3.0-or-later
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

// Finding 4: `structures` counts alone net a destroyed building and a newly
// started one of the same type to zero. The build plan still shows both: a
// finished entry that is no longer finished (lost) and an unbuilt entry that
// became a scaffold (started), matched per template, order-independent.
const PP = (built, uc) => ({ template: 'ChinaPowerPlant', built, under_construction: uc, queued: false });

test('same-type swap across two plan entries: a Power Plant destroyed and a new one started are both reported', () => {
  const prev = base({
    structures: { ChinaCommandCenter: 1, ChinaPowerPlant: 1 },
    build_plan: [PP(true, false), PP(false, false)],
  });
  const next = base({
    structures: { ChinaCommandCenter: 1, ChinaPowerPlant: 1 },      // net zero
    build_plan: [PP(false, false), PP(true, true)],                  // first entry lost, second started (and reordered)
  });
  assert.deepEqual(computeChanges(prev, next), {
    structures_started: { ChinaPowerPlant: 1 },
    structures_lost: { ChinaPowerPlant: 1 },
  });
});

test('same entry destroyed and its rebuild started in one interval: lost and started', () => {
  const prev = base({ structures: { ChinaPowerPlant: 1 }, build_plan: [PP(true, false)] });
  const next = base({ structures: { ChinaPowerPlant: 1 }, build_plan: [PP(true, true)] });
  assert.deepEqual(computeChanges(prev, next), {
    structures_started: { ChinaPowerPlant: 1 },
    structures_lost: { ChinaPowerPlant: 1 },
  });
});

test('build-plan evidence and count diffs combine by max, never double-count', () => {
  // Two Power Plants lost (count 2 -> 0), the plan shows both entries unbuilt.
  const prev = base({ structures: { ChinaPowerPlant: 2 }, build_plan: [PP(true, false), PP(true, false)] });
  const next = base({ structures: {}, build_plan: [PP(false, false), PP(false, false)] });
  assert.deepEqual(computeChanges(prev, next), { structures_lost: { ChinaPowerPlant: 2 } });
  // A plain start (unbuilt -> scaffold, count 0 -> 1) is one start, not two.
  const p2 = base({ structures: {}, build_plan: [PP(false, false)] });
  const n2 = base({ structures: { ChinaPowerPlant: 1 }, build_plan: [PP(true, true)] });
  assert.deepEqual(computeChanges(p2, n2), { structures_started: { ChinaPowerPlant: 1 } });
});

test('a build list whose entry count for a template changed is not read as losses or starts', () => {
  // set_build_priorities can rewrite the list: an extra unbuilt entry is not a loss.
  const prev = base({ structures: { ChinaPowerPlant: 1 }, build_plan: [PP(true, false)] });
  const next = base({ structures: { ChinaPowerPlant: 1 }, build_plan: [PP(true, false), PP(false, false)] });
  assert.deepEqual(computeChanges(prev, next), {});
});

// Round B: a destroyed GLA building leaves a rebuild hole that its build-plan entry points at
// (built:true, under_construction:true, rebuilding:true); the hole itself is a structure
// named GLAHole (Chem_/Demo_/Slth_ variants). That is a loss plus a rebuild, not a new start.
const GB = (built, uc, rebuilding = false) => ({ template: 'GLABarracks', built, under_construction: uc, rebuilding, queued: false });

test('a destroyed GLA building whose rebuild hole appears is lost + rebuilding, not started', () => {
  const prev = base({ structures: { GLACommandCenter: 1, GLABarracks: 1 }, build_plan: [GB(true, false)] });
  const next = base({ structures: { GLACommandCenter: 1, GLAHole: 1 }, build_plan: [GB(true, true, true)] });
  assert.deepEqual(computeChanges(prev, next), {
    structures_lost: { GLABarracks: 1 },
    structures_rebuilding: { GLABarracks: 1 },
  });
});

test('faction-variant holes (Demo_GLAHole) are not reported as started or lost structures', () => {
  const prev = base({ structures: { Demo_GLABarracks: 1 }, build_plan: [{ ...GB(true, false), template: 'Demo_GLABarracks' }] });
  const next = base({ structures: { Demo_GLAHole: 1 }, build_plan: [{ ...GB(true, true, true), template: 'Demo_GLABarracks' }] });
  assert.deepEqual(computeChanges(prev, next), {
    structures_lost: { Demo_GLABarracks: 1 },
    structures_rebuilding: { Demo_GLABarracks: 1 },
  });
  // The hole going away again (rebuild done) is not a lost structure; the finished entry is a completion.
  const done = base({ structures: { Demo_GLABarracks: 1 }, build_plan: [{ ...GB(true, false), template: 'Demo_GLABarracks' }] });
  assert.deepEqual(computeChanges(next, done), { structures_completed: { Demo_GLABarracks: 1 } });
});

// Round B review: the real rebuild sequence, step by step (RebuildHoleBehavior spawns the
// worker ~20 s after the loss and it places the rebuild scaffold; AIPlayer keeps the entry on
// the hole until the rebuild finishes, and re-points an entry at most every 2 s).
const G = (structures, entry) => base({ structures, build_plan: [entry] });
const STEP = {
  finished: G({ GLABarracks: 1 }, GB(true, false)),
  unbuilt: G({ GLAHole: 1 }, GB(false, false)),               // destroyed; entry not yet re-pointed
  hole: G({ GLAHole: 1 }, GB(true, true, true)),              // entry on the hole
  holeScaffold: G({ GLAHole: 1, GLABarracks: 1 }, GB(true, true, true)), // worker placed the rebuild scaffold
  killed: G({ GLAHole: 1 }, GB(true, true, true)),            // rebuild scaffold killed, hole remains
};

test('rebuild steps: finished -> hole is lost + rebuilding', () => {
  assert.deepEqual(computeChanges(STEP.finished, STEP.hole),
    { structures_lost: { GLABarracks: 1 }, structures_rebuilding: { GLABarracks: 1 } });
});
test('rebuild steps: finished -> unbuilt (entry not re-pointed yet) is lost only', () => {
  assert.deepEqual(computeChanges(STEP.finished, STEP.unbuilt), { structures_lost: { GLABarracks: 1 } });
});
test('rebuild steps: unbuilt -> hole is rebuilding, not started', () => {
  assert.deepEqual(computeChanges(STEP.unbuilt, STEP.hole), { structures_rebuilding: { GLABarracks: 1 } });
});
test('rebuild steps: hole -> hole + rebuild scaffold is nothing new', () => {
  assert.deepEqual(computeChanges(STEP.hole, STEP.holeScaffold), {});
});
test('rebuild steps: hole (+ scaffold) -> finished is completed only', () => {
  assert.deepEqual(computeChanges(STEP.holeScaffold, STEP.finished), { structures_completed: { GLABarracks: 1 } });
  assert.deepEqual(computeChanges(STEP.hole, STEP.finished), { structures_completed: { GLABarracks: 1 } });
});
test('rebuild steps: the rebuild scaffold killed with the hole remaining is no second loss, and its re-placement no start', () => {
  assert.deepEqual(computeChanges(STEP.holeScaffold, STEP.killed), {});
  assert.deepEqual(computeChanges(STEP.killed, STEP.holeScaffold), {});
});
test('rebuild steps: the hole itself destroyed (entry back to unbuilt) is no second loss', () => {
  assert.deepEqual(computeChanges(STEP.hole, G({}, GB(false, false))), {});
});

test('a hole template whose entry count changed keeps the structures-count fallback (a real loss is not lost)', () => {
  const prev = base({ structures: { GLABarracks: 2, GLAHole: 1 }, build_plan: [GB(true, true, true), GB(true, false)] });
  const next = base({ structures: { GLABarracks: 1, GLAHole: 1 }, build_plan: [GB(true, true, true)] });
  assert.deepEqual(computeChanges(prev, next), { structures_lost: { GLABarracks: 1 } });
});

test('an ordinary scaffold (rebuilding:false) is still a start', () => {
  const prev = base({ structures: {}, build_plan: [GB(false, false)] });
  const next = base({ structures: { GLABarracks: 1 }, build_plan: [GB(true, true)] });
  assert.deepEqual(computeChanges(prev, next), { structures_started: { GLABarracks: 1 } });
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
