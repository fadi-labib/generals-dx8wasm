// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8144 });
let failure;
try {
  let seen;
  const end = Date.now() + 5 * 60 * 1000;
  while (Date.now() < end && !seen) {
    const o = await g.send({ op: 'observe', args: {} });
    if (o.production.length) seen = o;
    else await new Promise((r) => setTimeout(r, 3000));
  }
  assert.ok(seen, 'production stayed empty for 5 minutes while the AI was building');
  for (const p of seen.production) {
    assert.ok(p.factory in seen.structures, `factory ${p.factory} is not one of our structures`);
    assert.ok(p.percent >= 0 && p.percent <= 100, `percent out of range: ${p.percent}`);
    assert.ok(['unit', 'upgrade'].includes(p.kind));
  }
  console.log(`ok — production reports ${seen.production.length} queued item(s): ${JSON.stringify(seen.production[0])}`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
