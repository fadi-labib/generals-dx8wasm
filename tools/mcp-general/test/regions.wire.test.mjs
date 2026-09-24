// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8145 });
let failure;
try {
  // resolveMyStart is lazy ("try again next observe" until the command center
  // exists), so poll until my_base resolves rather than asserting on the first
  // observe. While it's unresolved, every snapshot must show NO start aliases
  // at all (neither my_base nor any enemy_start_N) -- proves the fix for
  // "our own start mislabeled as an enemy's" before resolution completes.
  let o;
  const deadline = Date.now() + 60000;
  for (;;) {
    o = await g.send({ op: 'observe', args: {} });
    const hasMyBase = o.map.regions[0] === 'my_base';
    const enemyAliasesNow = o.map.regions.filter((r) => /^enemy_start_\d+$/.test(r));
    if (!hasMyBase) {
      assert.equal(enemyAliasesNow.length, 0,
        `enemy_start_N alias present without my_base (unresolved my_base must yield NO start aliases): ${JSON.stringify(o.map.regions.slice(0, 5))}`);
    }
    if (hasMyBase) break;
    if (Date.now() > deadline) throw new Error(`my_base never resolved within 60s; last regions: ${JSON.stringify(o.map.regions.slice(0, 5))}`);
    await new Promise((r) => setTimeout(r, 2000));
  }

  assert.equal(o.map.regions[0], 'my_base');
  const enemyStarts = o.map.regions.filter((r) => /^enemy_start_\d+$/.test(r));
  assert.ok(enemyStarts.length >= 1, `no enemy_start_N aliases: ${o.map.regions.slice(0, 5)}`);
  const s = await g.send({ op: 'scout', args: { region: enemyStarts[0] } }, 180000);
  assert.ok(s.accepted === true || s.reason === 'no scoutable unit available', `scout rejected the alias: ${JSON.stringify(s)}`);
  if (s.accepted) assert.equal(s.region, enemyStarts[0]);
  console.log(`ok — regions start with my_base + ${enemyStarts.length} enemy start(s); scout accepted ${enemyStarts[0]}`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
