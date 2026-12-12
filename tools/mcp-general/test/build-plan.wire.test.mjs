// SPDX-License-Identifier: GPL-3.0-or-later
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
    assert.equal(typeof e.under_construction, 'boolean');
    if (e.under_construction) assert.ok(e.built, 'under_construction implies built');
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
  const idx = after.build_plan.findIndex((e, i) => e.template === r.template && e.queued && !before.build_plan[i]?.queued);
  assert.ok(idx >= 0, `build_now ${role} (${r.template}) accepted, but no ${r.template} entry flipped to queued: ${JSON.stringify(after.build_plan)}`);
  // Skirmish map scripts also call Player::buildSpecificBuilding (the same priority flag), so
  // an unrelated entry may flip between the two observes on its own. Only entries of the
  // requested template are ours to count: exactly one of THOSE must have flipped.
  const flipped = after.build_plan.filter((e, i) => e.template === r.template && e.queued && !before.build_plan[i]?.queued);
  assert.equal(flipped.length, 1, `exactly one ${r.template} entry should flip to queued, got ${JSON.stringify(flipped)}`);
  console.log(`ok — build_now ${role} flipped ${r.template} (entry ${idx}) to queued`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
