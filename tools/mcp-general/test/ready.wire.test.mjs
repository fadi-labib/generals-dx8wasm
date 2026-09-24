// SPDX-License-Identifier: GPL-3.0-only
// observe must say ready:false until the bridge binds, then ready:true for the bound player.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';

const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8141, waitForBind: false });
let failure;
try {
  const early = await g.send({ op: 'observe', args: {} });
  const bound = g.console.some((l) => /bound bridge player/.test(l));
  if (!bound) {
    assert.equal(early.ready, false, `observe before the bind must be ready:false, got ${JSON.stringify(early).slice(0, 200)}`);
    assert.equal(early.self, undefined, 'a not-ready reply must not carry a player snapshot');
  }
  const m = await g.waitLine(/\[BRIDGE\] bound bridge player = (\d+) \(side '([^']*)'/, 120000);
  assert.ok(m, 'bridge never bound');
  const late = await g.send({ op: 'observe', args: {} });
  assert.equal(late.ready, true);
  assert.equal(late.self.faction, m[2], 'after the bind observe reports the bound player');
  console.log(`ok — ready:false before bind (${!bound ? 'observed' : 'bind was already done; early branch skipped'}), ready:true after`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
