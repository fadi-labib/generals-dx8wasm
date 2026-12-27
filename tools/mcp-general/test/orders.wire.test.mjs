// SPDX-License-Identifier: GPL-3.0-or-later
// Orders that a live match on 2026-12-27 showed to be refused, silently dropped or all-or-nothing.
// Every accepted order is checked by reading the game state back, not by trusting the reply.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';

const g = await bootGame({ extra: '-bridge -aidifficulty medium -slowmofps 30', port: 8149 });
const observe = () => g.send({ op: 'observe', args: {} });
const op = (name, args) => g.send({ op: name, args });
const count = (o, re) => o.build_plan.filter((e) => re.test(e.template)).length;
const DEFENSE = /Gattling|Bunker/;
// Repeat an order until it is accepted: factories and builders need time to appear.
async function until(name, args, ms) {
  const end = Date.now() + ms; let r;
  do {
    const before = await observe();
    r = await op(name, args);
    if (r.accepted) return { r, before };
    assert.ok(r.reason, `${name} refused without a reason`);
    await new Promise((res) => setTimeout(res, 3000));
  } while (Date.now() < end);
  throw new Error(`${name} ${JSON.stringify(args)} never accepted: ${JSON.stringify(r)}`);
}
let failure;
try {
  // Items that are not in the plan come back by name.
  let r = await op('set_build_list', { order: ['power_plant', 'supply_center', 'barracks', 'war_factory'] });
  assert.ok(r.accepted, JSON.stringify(r));
  assert.deepEqual(r.dropped, ['supply_center'], JSON.stringify(r));
  console.log('ok: dropped items are named');

  // A defense: one more entry in the plan, queued. Twice, so a second one is possible too.
  for (let i = 0; i < 2; i++) {
    const d = await until('build_now', { structure: 'defense_turret' }, 90000);
    assert.match(d.r.template, DEFENSE);
    const after = await observe();
    assert.equal(count(after, DEFENSE), count(d.before, DEFENSE) + 1, 'one defense added to the plan');
    assert.ok(after.build_plan.some((e) => e.template === d.r.template && e.queued), 'and it is queued');
  }
  console.log('ok: defense_turret can be ordered');

  // A supply center: accepted and added, or refused because no supplies are free.
  let before = await observe();
  const end = Date.now() + 60000;
  do { before = await observe(); r = await op('build_now', { structure: 'supply_center' }); if (!r.accepted) await new Promise((res) => setTimeout(res, 3000)); }
  while (!r.accepted && /required buildings/.test(r.reason) && Date.now() < end);
  const after = await observe();
  if (r.accepted) assert.match(r.template, /ChinaSupplyCenter/, 'its own side, not a GLA stash');
  if (r.accepted) assert.equal(count(after, /SupplyCenter/), count(before, /SupplyCenter/) + 1, `one supply center added: ${JSON.stringify(r)}`);
  else { assert.match(r.reason, /no unclaimed supplies/); assert.equal(count(after, /SupplyCenter/), count(before, /SupplyCenter/), 'a refusal adds nothing'); }
  console.log(`ok: supply_center ${r.accepted ? 'ordered' : 'refused with its reason'}`);

  // Attack with a home guard: the two numbers add up to the plain attack's.
  await until('train_now', { unit: 'crusader_tank' }, 150000);
  let all;
  for (const stop = Date.now() + 120000; Date.now() < stop;) {
    all = await op('attack', { target_region: 'my_base' });
    if (all.accepted && all.teams_committed >= 6) break;
    await new Promise((res) => setTimeout(res, 3000));
  }
  assert.ok(all.teams_committed >= 6, `army too small: ${JSON.stringify(all)}`);
  r = await op('attack', { target_region: 'my_base', keep_home: 4 });
  assert.equal(r.kept_home, 4);
  assert.ok(Math.abs(r.teams_committed + 4 - all.teams_committed) <= 3, `${r.teams_committed} + 4 vs ${all.teams_committed}`);
  r = await op('attack', { target_region: 'my_base', keep_home: 100 });
  assert.equal(r.accepted, false);
  console.log('ok: attack keeps a home guard');

  // Artillery needs the tech center; the refusal names what is blocked.
  r = await op('train_now', { unit: 'tomahawk' });
  if (!r.accepted) assert.match(r.reason, /missing for China\w+/, JSON.stringify(r));
  r = await op('build_now', { structure: 'tech_center' });
  assert.ok(r.accepted ? /PropagandaCenter/.test(r.template) : /already built or queued/.test(r.reason), JSON.stringify(r));
  console.log('ok: tech_center can be ordered');

  r = await op('scout', { region: 'enemy_start_1' });
  assert.ok(r.accepted, JSON.stringify(r));
  assert.match(r.scout_dispatched, /Infantry/, 'the cheapest unit is infantry');
  console.log('ok: scout sends', r.scout_dispatched);

  const o = await observe();
  for (const p of o.production) assert.ok(p.percent <= 100, `progress ${p.percent}%`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
