// SPDX-License-Identifier: GPL-3.0-only
// Finding B (final-fixes.md §B): the previous oracle here was "a barracks appeared", but the
// AI builds a barracks unprompted early in every skirmish, so that assertion passed even if
// build_now were a complete no-op. Replaced with the REFUSAL-path oracle (finding B's option
// (2)): once the AI has already built its barracks on its own, build_now barracks must be
// REJECTED with the "already built or queued" reason — which only happens if the bridge's
// pre-check in ControlBridge.cpp (finding A) actually reads real BuildListInfo state (a live
// Object for the entry, or isPriorityBuild()) rather than always claiming requested_now. A
// pure no-op bridge (or one that doesn't consult real state) would wrongly accept this call.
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
  const waitEnd = Date.now() + 4 * 60 * 1000;
  while (Date.now() < waitEnd && !barracksTmpl) {
    const o = await g.send({ op: 'observe', args: {} });
    barracksTmpl = Object.keys(o.structures || {}).find((k) => /barracks/i.test(k));
    if (!barracksTmpl) await new Promise((res) => setTimeout(res, 5000));
  }
  assert.ok(barracksTmpl, 'AI never built a barracks within 4 minutes — cannot exercise the refusal oracle');

  // 2) NOW build_now barracks must be refused: the AI's build-list entry for it already has
  //    a live Object (built), so ControlBridge's pre-check must find no eligible entry.
  const r = await g.send({ op: 'build_now', args: { structure: 'barracks' } });
  assert.equal(r.accepted, false, `build_now barracks should be refused once the AI already built one, got: ${JSON.stringify(r)}`);
  assert.match(r.reason, /already built or queued/, `refusal reason should explain why, got: ${JSON.stringify(r)}`);
  console.log(`ok — build_now barracks refused post-hoc (${barracksTmpl} already built): "${r.reason}"`);

  // 3) Sanity: an op that IS still reorderable (power_plant is never the sole build-list
  //    entry the AI exhausts this fast) still works, proving the bridge itself is alive.
  const p = await g.send({ op: 'set_build_list', args: { order: ['power_plant'] } });
  assert.equal(p.effect, 'priority_changed');
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
