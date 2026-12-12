// SPDX-License-Identifier: GPL-3.0-or-later
// Follow-up Task 3 (task-3-brief.md): the previous version of this test only ever exercised
// the refusal branch (an AI with no war factory yet always refuses train_now crusader_tank),
// so "any non-empty refusal reason" was enough to pass it — the positive (accepted) branch of
// train_now was never proven live. This version forces the positive branch by polling observe()
// until the AI has actually built a war factory, THEN calling train_now, so accepted:true and
// the production read-back are exercised for real instead of by luck.
//
// It keeps a separate, deliberately-early refusal assertion: train_now raptor_jet, called right
// after boot (before the AI could possibly have an airfield), must be refused with a reason that
// names what's missing. That assertion is proven by state, not just by wording: the same-moment
// observe() snapshot is asserted to have no /Airfield/i structure key, so a bridge that started
// refusing for the wrong reason (or a flaky boot that happens to already have an airfield) can't
// slip past it.
//
// fix-train: a rise in fielded+queued BattleMasters alone could not prove causation (a hard AI
// with a finished war factory builds them on its own). The positive oracle is now team_queue:
// the ordered team must gain a priority:true entry between the observe right before the accepted
// call and the one right after it. Mutation-checked: with the bridge's buildSpecificTeam call
// skipped (reply still accepted) this test fails on that assertion.
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';
const g = await bootGame({ extra: '-bridge -aidifficulty hard -slowmofps 30', port: 8151 });
let failure;
try {
  // 1) Early refusal: right after boot, the China AI cannot possibly have an airfield yet
  //    (it needs a war factory + tech + time first). Prove that with state, not just wording:
  //    the observe() snapshot taken at the same moment must show no /Airfield/i structure.
  const early = await g.send({ op: 'observe', args: {} });
  const earlyAirfield = Object.keys(early.structures || {}).find((k) => /airfield/i.test(k));
  assert.equal(
    earlyAirfield, undefined,
    `expected no airfield this early in the match, but found ${earlyAirfield}: ${JSON.stringify(early.structures)}`,
  );
  const refusal = await g.send({ op: 'train_now', args: { unit: 'raptor_jet' } });
  assert.equal(refusal.accepted, false, `train_now raptor_jet should be refused before an airfield exists: ${JSON.stringify(refusal)}`);
  assert.ok(
    typeof refusal.reason === 'string' && refusal.reason.length > 0 && /factory|airfield|cannot/i.test(refusal.reason),
    `refusal must name what is missing (factory/airfield/cannot): ${JSON.stringify(refusal)}`,
  );
  console.log(`ok — train_now raptor_jet refused before an airfield exists: "${refusal.reason}"`);

  // 2) Wait for the AI to build a war factory (up to 6 minutes, polled every 5 s). Without
  //    this, train_now crusader_tank would almost always be refused too (no factory yet),
  //    which is exactly the oracle problem this task exists to fix — see task-3-brief.md.
  let warFactoryTmpl;
  const waitEnd = Date.now() + 6 * 60 * 1000;
  let lastObserve;
  while (Date.now() < waitEnd && !warFactoryTmpl) {
    lastObserve = await g.send({ op: 'observe', args: {} });
    warFactoryTmpl = Object.keys(lastObserve.structures || {}).find((k) => /warfactory/i.test(k));
    if (!warFactoryTmpl) await new Promise((res) => setTimeout(res, 5000));
  }
  assert.ok(warFactoryTmpl, 'AI never built a war factory; cannot test train_now');

  // 3) The bridge side determines which template role train_now crusader_tank actually
  //    trains (kUnitLogicalMap in ControlBridge.cpp: Crusader/BattleMaster/Scorpion).
  //    This harness setup deterministically binds the bridge player to the China AI (see
  //    opponent.wire.test.mjs / set-team-priorities.wire.test.mjs), so we expect China ->
  //    BattleMaster. Fail loudly, naming the side, rather than guessing a mapping, if that
  //    ever changes.
  assert.equal(
    g.bind.side, 'China',
    `expected the bridge to bind to the China AI (BattleMaster role for crusader_tank), but bound side is '${g.bind.side}' — update the expected role/regex for this side`,
  );
  const roleRe = /battlemaster/i;
  // fielded + queued of the role: army.by_type entries plus production items matching roleRe.
  const roleTotal = (o) =>
    Object.entries(o.army?.by_type || {}).filter(([k]) => roleRe.test(k)).reduce((n, [, c]) => n + c, 0) +
    (o.production || []).filter((p) => roleRe.test(p.item)).length;

  // 4) train_now crusader_tank must be accepted now that a war factory exists.
  //
  // The war-factory KEY appearing in observe().structures only means the AI's build-list
  // entry got an Object (BuildListInfo::setObjectID happens the moment construction STARTS —
  // verified live against AISkirmishPlayer.cpp/AIPlayer.cpp), not that construction is
  // FINISHED. The bridge's train_now precondition mirror (hasFactoryForThing in
  // ControlBridge.cpp) correctly excludes factories still under OBJECT_STATUS_UNDER_CONSTRUCTION
  // (matching AIPlayer::findFactory), so calling train_now the instant the key appears can hit
  // a real "still building" refusal — not a bridge bug, just a race between "object exists" and
  // "object finished". Retry train_now (bounded, 5 s apart) until construction catches up and it
  // is accepted, or the budget runs out; a refusal is never treated as the final result.
  // Take a production reading immediately BEFORE the accepted call, so the oracle below can
  // require a role match that is NEW (not already present) — if the AI was already producing a
  // BattleMaster on its own (unprompted, same failure shape as build-now's barracks problem),
  // "production contains a matching item" alone would pass even if train_now did nothing.
  // The same snapshot also records the whole team_queue: the team name is only known from the
  // reply, so the priority-entry count for it is computed after the call from this list.
  let beforeCount = 0;
  let beforeQueue = [];
  let r;
  const trainEnd = Date.now() + 3 * 60 * 1000;
  for (;;) {
    const snap = await g.send({ op: 'observe', args: {} });
    assert.ok(Array.isArray(snap.team_queue), `observe must carry a team_queue array: ${JSON.stringify(snap.team_queue)}`);
    beforeCount = roleTotal(snap);
    beforeQueue = snap.team_queue;
    r = await g.send({ op: 'train_now', args: { unit: 'crusader_tank' } });
    if (r.accepted || Date.now() >= trainEnd) break;
    await new Promise((res) => setTimeout(res, 5000));
  }
  assert.equal(r.accepted, true, `train_now crusader_tank should be accepted once the war factory finishes construction: ${JSON.stringify(r)}`);
  assert.equal(r.effect, 'requested_now', JSON.stringify(r));
  assert.ok(typeof r.team === 'string' && r.team.length > 0, `accepted train_now should echo the matched team: ${JSON.stringify(r)}`);

  // 5) CAUSAL oracle: the ordered team must now sit in the AI's team build queue with
  //    priority:true, one more such entry than immediately before the call. priority is
  //    TeamInQueue::m_priorityBuild: only buildSpecificAITeam(proto, true) — the call train_now
  //    makes via Player::buildSpecificTeam — sets it for a named team; the AI's own team queuing
  //    passes false, and its priority dozer/supply-truck entries sit on the player's default
  //    team, not a named production team. The flag is never cleared on a queued entry, and a
  //    freshly queued BattleMaster team cannot finish building (and leave the queue) between
  //    two back-to-back bridge requests. So an AI building BattleMasters on its own cannot
  //    satisfy this; a bridge that replies accepted without calling the engine fails it.
  const isOurs = (e) => e && e.team === r.team && e.priority === true;
  const priorityBefore = beforeQueue.filter(isOurs).length;
  const afterSnap = await g.send({ op: 'observe', args: {} });
  assert.ok(Array.isArray(afterSnap.team_queue), `observe must carry a team_queue array: ${JSON.stringify(afterSnap.team_queue)}`);
  const priorityAfter = afterSnap.team_queue.filter(isOurs).length;
  assert.ok(
    priorityAfter > priorityBefore,
    `train_now crusader_tank was accepted (team ${r.team}) but team_queue gained no {team:"${r.team}", priority:true} ` +
    `entry (before ${priorityBefore}, after ${priorityAfter}); before=${JSON.stringify(beforeQueue)} ` +
    `after=${JSON.stringify(afterSnap.team_queue)} — the bridge must not claim accepted while doing nothing`,
  );
  console.log(`ok — train_now queued team ${r.team} with priority (priority entries ${priorityBefore} -> ${priorityAfter})`);

  // 6) Secondary liveness check only (step 5 is the causal proof: a hard AI builds
  //    BattleMasters on its own, so a rise here alone proves nothing). Within 90 s, fielded +
  //    queued BattleMasters must exceed the beforeCount baseline. Counting the queue alone raced: an AI-queued unit finishing between polls
  //    leaves the queue and hides our +1. A finished unit moves from production to army, so
  //    the sum is invariant to completion; only a BattleMaster dying lowers it.
  let gained = false;
  const end = Date.now() + 90 * 1000;
  while (Date.now() < end && !gained) {
    const o = await g.send({ op: 'observe', args: {} });
    const afterCount = roleTotal(o);
    gained = afterCount > beforeCount;
    if (!gained) await new Promise((res) => setTimeout(res, 3000));
  }
  assert.ok(
    gained,
    `train_now crusader_tank was accepted (team ${r.team}) but production never gained a new BattleMaster ` +
    `item within 90 s (baseline was ${beforeCount}) — the bridge must not claim accepted while doing nothing`,
  );
  console.log(`ok — liveness: fielded+queued BattleMasters rose above ${beforeCount} within 90s`);
} catch (e) { failure = e; } finally { await g.close(); }
if (failure) { console.error(failure.message); process.exit(1); }
process.exit(0);
