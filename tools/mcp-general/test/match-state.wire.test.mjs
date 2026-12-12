// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -aidifficulty hard -slowmofps 30', port: 8143 });
let failure, verdict = 'SKIP: the match did not end within 20 minutes; match field only proved "ongoing"';
try {
  let o = await g.send({ op: 'observe', args: {} });
  assert.equal(o.match, 'ongoing');
  const end = Date.now() + 20 * 60 * 1000;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 5000));
    o = await g.send({ op: 'observe', args: {} });
    const iAmGone = Object.keys(o.structures).length === 0 && o.army.total === 0;
    if (iAmGone) { assert.equal(o.match, 'lost', 'no structures and no army, yet match is not "lost"'); verdict = 'ok — reported lost when wiped out'; break; }
    if (o.match === 'lost') assert.equal(Object.keys(o.structures).length, 0, 'match says lost but we still have structures');
    if (o.match === 'won') assert.ok(Object.keys(o.structures).length > 0, 'match says won but we have no structures');
    if (o.match !== 'ongoing') { verdict = `ok — match ended: ${o.match}`; break; }
  }
  console.log(verdict);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
