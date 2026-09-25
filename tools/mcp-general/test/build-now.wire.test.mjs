// SPDX-License-Identifier: GPL-3.0-only
// build_now must lead to that structure being produced; effect fields must be present.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8146 });
let failure;
try {
  const before = await g.send({ op: 'observe', args: {} });
  const r = await g.send({ op: 'build_now', args: { structure: 'barracks' } });
  assert.equal(r.accepted, true, JSON.stringify(r));
  assert.equal(r.effect, 'requested_now');
  const tmpl = r.template;
  const had = before.structures[tmpl] || 0;
  let built = false;
  const end = Date.now() + 4 * 60 * 1000;
  while (Date.now() < end && !built) {
    await new Promise((res) => setTimeout(res, 5000));
    const o = await g.send({ op: 'observe', args: {} });
    built = (o.structures[tmpl] || 0) > had || o.production.some((p) => p.item === tmpl);
  }
  assert.ok(built, `build_now ${tmpl}: never appeared in structures or production within 4 minutes`);
  const p = await g.send({ op: 'set_build_list', args: { order: ['power_plant'] } });
  assert.equal(p.effect, 'priority_changed');
  console.log(`ok — build_now ${tmpl} was built/queued; effects reported`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
