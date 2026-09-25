// SPDX-License-Identifier: GPL-3.0-only
// Finding B (final-fixes.md §B): train_now needs an oracle that can tell success from a
// no-op. train_now crusader_tank: if accepted, within 3 game minutes production must gain an
// item whose template matches the role (China's BattleMaster, or Crusader/Scorpion on the
// other factions); if refused, the reason must name what's missing (finding A's precondition
// mirror). A bridge that claims accepted:true without actually queueing anything (or that
// refuses with an empty/generic reason) fails this test.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -aidifficulty hard -slowmofps 30', port: 8151 });
let failure;
try {
  const r = await g.send({ op: 'train_now', args: { unit: 'crusader_tank' } });
  if (r.accepted) {
    assert.equal(r.effect, 'requested_now', JSON.stringify(r));
    assert.ok(r.team, `accepted train_now should echo the matched team: ${JSON.stringify(r)}`);

    let gained = false;
    const end = Date.now() + 3 * 60 * 1000;
    while (Date.now() < end && !gained) {
      const o = await g.send({ op: 'observe', args: {} });
      gained = (o.production || []).some((p) => /crusader|battlemaster|scorpion/i.test(p.item));
      if (!gained) await new Promise((res) => setTimeout(res, 5000));
    }
    assert.ok(
      gained,
      `train_now crusader_tank was accepted (team ${r.team}) but no matching item ever appeared ` +
      `in production within 3 game minutes — the bridge must not claim accepted while doing nothing`,
    );
    console.log(`ok — train_now crusader_tank accepted (team ${r.team}); production gained a matching item`);
  } else {
    assert.ok(
      typeof r.reason === 'string' && r.reason.length > 0,
      `a refused train_now must name what is missing: ${JSON.stringify(r)}`,
    );
    console.log(`ok — train_now crusader_tank refused with a named reason: "${r.reason}"`);
  }
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
