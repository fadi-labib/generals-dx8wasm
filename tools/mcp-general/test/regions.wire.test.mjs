// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8145 });
let failure;
try {
  const o = await g.send({ op: 'observe', args: {} });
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
