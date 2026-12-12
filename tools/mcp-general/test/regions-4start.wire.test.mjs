// SPDX-License-Identifier: GPL-3.0-or-later
// Round B: start aliases on a map with more starts than players. A bare -file/-bridge launch
// fills only slots 0 (USA, Player_1_Start) and 1 (China, the bridge, Player_2_Start), so on a
// 4-start map two starts belong to nobody. Before the fix the bridge named every start except
// ours enemy_start_N, which sent attack/scout at empty corners. Now: my_base (ours), one
// enemy_start_N per enemy player (resolved from that player's command center), and every other
// start as start_<waypoint number> (start_3, start_4 here) -- addressable, but not called enemy.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const MAP = process.env.MAP4 || 'Maps\\Tournament Island.map';   // Player_1..4_Start
const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8153, map: MAP });
let failure;
try {
  assert.ok(g.bind, 'bridge never bound');
  let o;
  const end = Date.now() + 90000;
  for (;;) {
    o = await g.send({ op: 'observe', args: {} });
    if (o.map && o.map.regions.includes('my_base') && o.map.regions.includes('enemy_start_1')) break;
    if (Date.now() > end) throw new Error(`my_base/enemy_start_1 never resolved; regions: ${JSON.stringify(o.map && o.map.regions.slice(0, 8))}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  const raw = o.map.regions.filter((r) => /^Player_\d+_Start$/.test(r));
  assert.equal(raw.length, 4, `expected a 4-start map, got ${JSON.stringify(raw)}`);
  const aliases = o.map.regions.filter((r) => /^(my_base|enemy_start_\d+|start_\d+)$/.test(r));
  const enemies = aliases.filter((r) => r.startsWith('enemy_start_'));
  const others = aliases.filter((r) => /^start_\d+$/.test(r));
  const enemyIdx = new Set(o.enemy.players.map((p) => p.player));
  // One start per player that exists: ours + one per enemy; the rest are start_N.
  assert.equal(enemies.length, enemyIdx.size, `enemy_start aliases ${JSON.stringify(enemies)} vs enemy players ${[...enemyIdx]}`);
  assert.equal(1 + enemies.length + others.length, raw.length, `every start must carry exactly one alias: ${JSON.stringify(aliases)}`);
  // alias_owners is produced by the same resolution as the names, so these owner checks are
  // self-consistent only; the count check above (one enemy_start per enemy player, one alias per
  // start) is what catches the old bug (enemy_start_1..3 on this map with one enemy).
  const owners = o.map.alias_owners;
  assert.equal(owners.my_base, g.bind.index);
  for (const e of enemies) assert.ok(enemyIdx.has(owners[e]), `${e} owned by ${owners[e]}, not an enemy`);
  for (const s of others) assert.equal(owners[s], undefined, `${s} must have no owner`);
  // start_N keeps the waypoint's own number. start_3/start_4 depend on the bare -file launch
  // putting slot 0 at start 0 and slot 1 at start 1 (GameEngine.cpp setStartPos), i.e. on
  // Player_1/2_Start; change those slot starts and this expectation changes with them.
  assert.deepEqual(others.slice().sort(), ['start_3', 'start_4']);
  // start_N resolves as a destination (scout echoes the alias back).
  const s = await g.send({ op: 'scout', args: { region: others[0] } }, 180000);
  assert.ok(s.accepted === true || s.reason === 'no scoutable unit available', `scout ${others[0]} rejected: ${JSON.stringify(s)}`);
  if (s.accepted) assert.equal(s.region, others[0]);
  console.log(`ok — ${MAP}: aliases ${JSON.stringify(aliases)}; owners ${JSON.stringify(owners)}; scout ${others[0]}: ${JSON.stringify(s)}`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
