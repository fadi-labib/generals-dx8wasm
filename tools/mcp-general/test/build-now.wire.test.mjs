// SPDX-License-Identifier: GPL-3.0-or-later
// Finding B (final-fixes.md §B): the previous oracle here was "a barracks appeared", but the
// AI builds a barracks unprompted early in every skirmish, so that assertion passed even if
// build_now were a complete no-op. Follow-up Task 2 adds `build_plan` to the snapshot, which
// lets this test prove either honest outcome by direct read-back instead of trusting the
// reply's text alone: accepted -> the matching build_plan entry flips to queued; refused ->
// build_plan shows every barracks entry already built or queued.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -slowmofps 30', port: 8146 });
let failure;
try {
  // 1) Wait for the AI to have built its own barracks (it always does, unprompted — that's
  //    exactly the oracle problem finding B calls out). Poll observe().structures for any
  //    template containing "Barracks" (case-insensitive; faction-agnostic keyword, mirrors
  //    the engine's kLogicalMap "barracks" row).
  let barracksTmpl;
  const waitEnd = Date.now() + 6 * 60 * 1000;
  while (Date.now() < waitEnd && !barracksTmpl) {
    const o = await g.send({ op: 'observe', args: {} });
    barracksTmpl = Object.keys(o.structures || {}).find((k) => /barracks/i.test(k));
    if (!barracksTmpl) await new Promise((res) => setTimeout(res, 5000));
  }
  assert.ok(barracksTmpl, 'AI never built a barracks within 6 minutes — cannot exercise the oracle');

  // 2) build_now barracks: accept either honest outcome, proven by build_plan read-back.
  const before = await g.send({ op: 'observe', args: {} });
  const r = await g.send({ op: 'build_now', args: { structure: 'barracks' } });

  if (r.accepted) {
    assert.equal(r.effect, 'requested_now');
    const after = await g.send({ op: 'observe', args: {} });
    const idx = after.build_plan.findIndex((e, i) => e.template === r.template && e.queued && !before.build_plan[i]?.queued);
    assert.ok(idx >= 0,
      `build_now barracks (${r.template}) accepted, but no ${r.template} entry flipped to queued: ${JSON.stringify(after.build_plan)}`);
    console.log(`ok — build_now barracks accepted, flipped ${r.template} (entry ${idx}) to queued`);
  } else {
    assert.match(r.reason, /already built or queued/, `refusal reason should explain why, got: ${JSON.stringify(r)}`);
    const after = await g.send({ op: 'observe', args: {} });
    const barracksEntries = after.build_plan.filter((e) => /Barracks/i.test(e.template));
    assert.ok(barracksEntries.length > 0, `no build_plan entry matched /Barracks/i: ${JSON.stringify(after.build_plan)}`);
    for (const e of barracksEntries) {
      assert.ok(e.built || e.queued,
        `refusal claims every barracks is built or queued, but ${e.template} is neither: ${JSON.stringify(after.build_plan)}`);
    }
    console.log(`ok — build_now barracks refused post-hoc ("${r.reason}"), and build_plan confirms every barracks entry is built or queued`);
  }

  // 3) Sanity: an op that IS still reorderable (power_plant is never the sole build-list
  //    entry the AI exhausts this fast) still works, proving the bridge itself is alive.
  const p = await g.send({ op: 'set_build_list', args: { order: ['power_plant'] } });
  assert.equal(p.effect, 'priority_changed');
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
