// SPDX-License-Identifier: GPL-3.0-or-later
// When the bridge player loses something, observe must have said under_attack:true around it,
// and the loss must show up in losses/losses_since_last_observe. Hard AI, real time, no -stress
// (OPEN-ITEMS §HEAP). Long: up to ~12 minutes.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';

const g = await bootGame({ extra: '-bridge -aidifficulty hard -slowmofps 30', port: 8142 });
let failure;
try {
  const first = await g.send({ op: 'observe', args: {} });
  assert.equal(first.ready, true);
  for (const k of ['units_lost', 'buildings_lost', 'units_destroyed', 'buildings_destroyed', 'units_built', 'buildings_built'])
    assert.equal(typeof first.losses[k], 'number', `losses.${k} missing`);
  assert.equal(typeof first.self.under_attack, 'boolean');

  // Oracle guard (docs/HARNESS-TRAPS.md): a build that hardcoded under_attack:true would
  // otherwise pass this test just as easily as the original hardcoded-false bug. At game
  // start, before any attack has happened, under_attack MUST be false and the other combat
  // fields must show "never attacked" — this is impossible to satisfy with a stuck-true build.
  assert.equal(first.self.under_attack, false, 'under_attack should be false at game start (before any attack)');
  assert.equal(first.self.last_attacked_seconds_ago, null, 'last_attacked_seconds_ago should be null before any attack');
  assert.deepEqual(first.self.attackers_this_match, [], 'attackers_this_match should be empty before any attack');

  // Baseline rule: the first observe after a bind reports deltas equal to the cumulative
  // values, so deltaSum must start from the first reply's own delta, not zero.
  let sawAttack = false, sawLoss = false, lossWhileAttacked = false;
  let wasUnderAttack = false, sawReturnToFalse = false, sawThreat = false;
  let deltaSum = first.losses_since_last_observe.units_lost + first.losses_since_last_observe.buildings_lost;
  let lastObserved = first;
  const end = Date.now() + 12 * 60 * 1000;
  // checkAttackers: on every snapshot, every index in attackers_this_match (when non-empty)
  // must be one of this snapshot's own enemy.players[*].player indices — attackers_this_match
  // is cumulative for the whole match and enemies-only, so it can never point outside that set.
  const checkAttackers = (o) => {
    if (o.self.attackers_this_match.length === 0) return;
    const enemyIndices = new Set(o.enemy.players.map((p) => p.player));
    for (const pi of o.self.attackers_this_match)
      assert.ok(enemyIndices.has(pi), `attackers_this_match index ${pi} is not one of this snapshot's enemy.players indices`);
  };
  checkAttackers(first);
  // Second oracle guard: a stuck-true build never transitions back to false (attack windows
  // are 10 game seconds), so require a true->false transition too. Keep polling past the first
  // loss, up to the existing 12-minute budget, until that transition has been observed.
  while (Date.now() < end && !(sawLoss && lossWhileAttacked && sawReturnToFalse && sawThreat)) {
    await new Promise((r) => setTimeout(r, 3000));
    const o = await g.send({ op: 'observe', args: {} });
    lastObserved = o;
    checkAttackers(o);
    const d = o.losses_since_last_observe;
    deltaSum += d.units_lost + d.buildings_lost;
    if (o.self.under_attack) sawAttack = true;
    if (wasUnderAttack && !o.self.under_attack) sawReturnToFalse = true;
    wasUnderAttack = o.self.under_attack;
    if (o.self.under_attack && o.enemy.players.some((p) => p.threats_near_me.length > 0)) sawThreat = true;
    if (d.units_lost + d.buildings_lost > 0) {
      sawLoss = true;
      if (o.self.under_attack) lossWhileAttacked = true;
    }
  }
  assert.ok(sawLoss, 'the hard AI never killed anything of ours in 12 minutes — cannot test');
  assert.ok(sawAttack && lossWhileAttacked, 'lost units/buildings while under_attack never said true');
  assert.ok(sawReturnToFalse, 'under_attack never returned to false after an attack — it may be stuck true');
  assert.ok(sawThreat, 'under attack, yet no visible enemy was ever reported near our base');
  assert.ok(lastObserved.self.attackers_this_match.length > 0, 'attackers_this_match is empty even after a loss while under attack');
  const last = await g.send({ op: 'observe', args: {} });
  checkAttackers(last);
  assert.equal(last.losses.units_lost + last.losses.buildings_lost, deltaSum + last.losses_since_last_observe.units_lost + last.losses_since_last_observe.buildings_lost,
    'the deltas do not add up to the cumulative counters');
  console.log('ok — under_attack, attackers_this_match and losses track a real attack');
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
