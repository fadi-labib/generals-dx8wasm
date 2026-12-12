// SPDX-License-Identifier: GPL-3.0-or-later
// observe must say ready:false until the bridge binds, then ready:true for the bound player.
//
// The bridge can bind very quickly (skirmish AI + -slowmofps 30 on a real GPU), so a single
// observe sent right after boot can lose the race and land after the bind. Rather than assert
// a specific ready:false observation (flaky), we poll observe every 100ms starting right after
// the match loads (bootGame's waitForBind:false returns at the "regions derived" line) until
// either the bind console line appears or a reply comes back ready:true. Every ready:false
// reply seen along the way must have the right shape; the test never fails just because none
// happened to land before the bind won the race, but it does report which happened.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8141, waitForBind: false });
let failure;
try {
  let notReadyCount = 0;
  let bound = false;
  let late;
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    bound = g.console.some((l) => /bound bridge player/.test(l));
    if (bound) break;
    const reply = await g.send({ op: 'observe', args: {} });
    if (reply && reply.ready === true) { late = reply; break; }
    if (reply && reply.ready === false) {
      notReadyCount++;
      assert.equal(reply.ready, false, 'ready must be false');
      assert.equal(typeof reply.frame, 'number', `frame must be a number, got ${JSON.stringify(reply.frame)}`);
      assert.equal(reply.self, undefined, 'a not-ready reply must not carry a player snapshot');
      assert.ok(Number.isInteger(reply.match_id) && reply.match_id >= 0, `a not-ready reply must carry match_id, got ${JSON.stringify(reply.match_id)}`);
      assert.equal(typeof reply.reason, 'string', `reason must be a string, got ${JSON.stringify(reply.reason)}`);
      assert.ok(reply.reason.length > 0, 'reason must be non-empty');
    }
    await sleep(100);
  }

  const m = await g.waitLine(/\[BRIDGE\] bound bridge player = (\d+) \(side '([^']*)'/, 120000);
  assert.ok(m, 'bridge never bound');

  if (!late) late = await g.send({ op: 'observe', args: {} });
  assert.equal(late.ready, true, `observe after the bind must be ready:true, got ${JSON.stringify(late).slice(0, 200)}`);
  assert.equal(late.self.faction, m[2], 'after the bind observe reports the bound player');
  assert.ok(Number.isInteger(late.match_id) && late.match_id >= 0, `a ready reply must carry match_id, got ${JSON.stringify(late.match_id)}`);

  if (notReadyCount > 0) console.log(`ready:false observed: yes (${notReadyCount} replies)`);
  else console.log('ready:false observed: no (bind won the race) -- match_id-on-ready:false assertion SKIPPED (bind won the race)');
  console.log(`ok — ready:true after the bind, with the bound player's faction (match_id ${late.match_id})`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
