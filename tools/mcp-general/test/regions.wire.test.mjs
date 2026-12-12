// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8145 });
let failure;
try {
  // Task 5: region aliases must resolve before the FIRST observe is ever sent.
  // resolveMyStart() used to run only from observe(); attack/scout sent before
  // any observe would reject "my_base" as unknown-region even once the command
  // center existed. Boot already waits for the bind line (waitForBind:true is
  // the harness default); without sending any observe, retry `scout my_base`
  // every 2s for up to 60s until the reply stops being an unknown-region
  // refusal (a scout accept, or a resource-only rejection, both prove the
  // alias resolved).
  {
    const deadline = Date.now() + 60000;
    let last;
    for (;;) {
      last = await g.send({ op: 'scout', args: { region: 'my_base' } }, 15000);
      const isUnknownRegion = last.accepted === false && /unknown region/.test(last.reason || '');
      if (!isUnknownRegion) break;
      if (Date.now() > deadline) {
        throw new Error(`my_base still "unknown region" after 60s with no observe sent; last reply: ${JSON.stringify(last)}`);
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    console.log(`ok — scout my_base resolved before any observe: ${JSON.stringify(last)}`);
  }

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
  // Round B: enemy_start_N is resolved per ENEMY player (nearest start to that player's
  // command center), lazily like my_base, so it can appear an observe or two later.
  // Poll until enemy_start_1 exists, then check the destination oracle: every
  // enemy_start_N alias must be owned (map.alias_owners) by a player that the same
  // snapshot lists under enemy.players, and my_base by the bound bridge player.
  {
    const end = Date.now() + 60000;
    while (!o.map.regions.includes('enemy_start_1')) {
      if (Date.now() > end) throw new Error(`enemy_start_1 never resolved within 60s; regions: ${JSON.stringify(o.map.regions.slice(0, 6))}`);
      await new Promise((r) => setTimeout(r, 2000));
      o = await g.send({ op: 'observe', args: {} });
    }
  }
  const owners = o.map.alias_owners;
  assert.ok(owners && typeof owners === 'object', `map.alias_owners missing: ${JSON.stringify(o.map).slice(0, 300)}`);
  assert.equal(owners.my_base, g.bind.index, `alias_owners.my_base ${owners.my_base} is not the bound player ${g.bind.index}`);
  const enemyIdx = new Set(o.enemy.players.map((p) => p.player));
  assert.ok(enemyIdx.has(owners.enemy_start_1),
    `alias_owners.enemy_start_1 = ${owners.enemy_start_1} is not an enemy player (${[...enemyIdx]})`);
  const enemyStarts = o.map.regions.filter((r) => /^enemy_start_\d+$/.test(r));
  for (const e of enemyStarts) {
    assert.ok(enemyIdx.has(owners[e]), `${e} is owned by ${owners[e]}, not by an enemy player (${[...enemyIdx]})`);
  }
  console.log(`ok — alias_owners ${JSON.stringify(owners)}; enemy players ${JSON.stringify([...enemyIdx])}`);
  const s = await g.send({ op: 'scout', args: { region: enemyStarts[0] } }, 180000);
  assert.ok(s.accepted === true || s.reason === 'no scoutable unit available', `scout rejected the alias: ${JSON.stringify(s)}`);
  if (s.accepted) assert.equal(s.region, enemyStarts[0]);

  // Finding G: assert my_base really is OUR start, without a map_info op to compare extents
  // directly (out of scope). Weak-but-cheap oracle: (a) scout my_base (if accepted) must echo
  // "my_base" back exactly, proving the alias resolves to a real, scoutable region; (b) "my_base"
  // is never equal to any "enemy_start_N" name (trivially true by construction, but pins the
  // aliasing contract that the two label spaces never collide).
  const sm = await g.send({ op: 'scout', args: { region: 'my_base' } }, 180000);
  assert.ok(sm.accepted === true || sm.reason === 'no scoutable unit available', `scout my_base rejected: ${JSON.stringify(sm)}`);
  if (sm.accepted) assert.equal(sm.region, 'my_base');
  for (const e of enemyStarts) assert.notEqual('my_base', e, 'my_base must never equal an enemy_start_N alias');

  console.log(`ok — regions start with my_base + ${enemyStarts.length} enemy start(s); scout accepted my_base and ${enemyStarts[0]}`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
