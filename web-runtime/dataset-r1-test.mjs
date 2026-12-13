// SPDX-License-Identifier: GPL-3.0-or-later
// Gate for the gameplay dataset R1 (docs/DATASET.md): generate one short AI-vs-AI match, extract
// its per-interval state, and assert the result is non-vacuous (web-runtime/dataset/check-dataset.mjs):
// the replay ends cleanly through exitGame(), plays back with 0 CRC mismatches over >= 2 real
// comparisons, the state records cover the whole match contiguously, both sides have entities that
// change over time, and the commands the engine fed playback match the replay file one-for-one.
//
// It then proves the oracle can fail, two ways (HARNESS-TRAPS §1: "a gate nobody has watched fail
// is not evidence"):
//   1. in-process sabotage: the same checker on deliberately broken copies of the real data
//      (a dropped record, a dropped command, a frozen side, a cut-short dump, a CRC mismatch, a
//      replay that never closed) -- each must be rejected;
//   2. end-to-end sabotage: every recorded MSG_LOGIC_CRC in a copy of the replay is corrupted and
//      the copy is played back for real; the engine's comparator must report a divergence and the
//      checker must reject the result. SKIP_E2E_SABOTAGE=1 skips this second playback.
//
// Usage (copy/paste):
//   CAPGPU=1 node web-runtime/dataset-r1-test.mjs
// Env: MAX_FRAMES (default 7200 = 4 game minutes: long enough for hulks, upgrades and fog to change), OUT (default build/dataset/gate, gitignored),
//      GEN_PORT / EXTRACT_PORT (8234 / 8235), GX_BUILD_DIR (default the Release tree).
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { generateOne } from './dataset/generate-replays.mjs';
import { extractStates } from './dataset/replay-to-states.mjs';
import { checkMatch, sabotageCases } from './dataset/check-dataset.mjs';
import { ENG, requireGpu, parseReplay, buildMismatch } from './dataset/lib.mjs';

const NAME = 'dataset-r1-test.mjs';
const EVERY = 30;

let verdict = false;
process.on('beforeExit', () => {
  if (!verdict) { console.error(`${NAME}: FAIL: exiting with no verdict printed`); process.exitCode = 1; }
});

function mustReject(label, fn) {
  try { fn(); } catch (e) {
    if (e instanceof assert.AssertionError) { console.error(`  sabotage "${label}": rejected (${e.message.split('\n')[0].slice(0, 110)})`); return; }
    throw e;
  }
  throw new Error(`sabotage "${label}" was ACCEPTED -- that check cannot fail`);
}

async function main() {
  requireGpu(NAME);
  const outArg = process.env.OUT || 'build/dataset/gate';
  const out = isAbsolute(outArg) ? outArg : join(ENG, outArg);
  mkdirSync(out, { recursive: true });
  const maxFrames = Number(process.env.MAX_FRAMES || 7200);
  const plan = { map: 'Maps\\Alpine Assault.map', factions: ['FactionAmerica', 'FactionGLA'], diffs: ['hard', 'hard'], seed: 4242 };

  // ---- generate --------------------------------------------------------------------------
  console.error(`${NAME}: generating 1 AI-vs-AI match (${maxFrames} frames max)…`);
  const sidecar = await generateOne(plan, { out, id: 'gate', port: Number(process.env.GEN_PORT || 8234), maxFrames, timeoutMs: 900000 });
  const replay = readFileSync(join(out, 'gate.rep'));
  console.error(`${NAME}: match ended (${sidecar.end.reason}) at frame ${sidecar.frame_count}, ` +
    `${replay.length} bytes, ${(sidecar.wall_ms / 1000).toFixed(0)} s wall`);

  // ---- extract ---------------------------------------------------------------------------
  const port = Number(process.env.EXTRACT_PORT || 8235);
  const { states, summary } = await extractStates(replay, { every: EVERY, port });
  if (states) writeFileSync(join(out, 'gate.states.ndjson'), states);
  writeFileSync(join(out, 'gate.extract.json'), JSON.stringify(summary, null, 2) + '\n');
  console.error(`${NAME}: extracted ${summary.dump?.records ?? 0} records, ${summary.dump?.cmds ?? 0} commands, ` +
    `${summary.crc_compared} CRC comparisons, ${summary.crc_mismatches.length} mismatches, ${summary.states_bytes} bytes`);
  assert.ok(states, `no state file: playback diverged (${summary.crc_mismatches.join('; ')})`);

  // ---- the real check --------------------------------------------------------------------
  const real = { sidecar, replay, statesText: states.toString('utf8'), summary, every: EVERY };
  const r = checkMatch(real);
  console.error(`${NAME}: checks passed: ${JSON.stringify(r)}`);

  // ---- the build-match rule: this build may play back what it just recorded ---------------
  assert.ok(sidecar.build.sim_identity, `the sidecar carries no source identity (${sidecar.build.sim_identity_unavailable})`);
  assert.equal(buildMismatch(sidecar.build), null, 'the build that recorded the match refuses to play it back');
  const otherCode = { ...sidecar.build, sim_identity: 'f'.repeat(64), sim_identity_parts: { ...sidecar.build.sim_identity_parts, code: 'e'.repeat(64) } };
  assert.match(buildMismatch(otherCode) || '', /engine\/runtime code/, 'a replay stamped with other code is not refused');
  console.error(`${NAME}: build-match rule: own replay accepted (sim identity ${sidecar.build.sim_identity.slice(0, 12)}…), other code refused`);

  // ---- the dropped-objects rule, non-vacuously: -keephulks must give back exactly what was dropped
  const dropped = states.toString('utf8').split('\n').filter(Boolean).slice(1).map((l) => JSON.parse(l));
  const droppedTotal = dropped.reduce((n, s) => n + s.dropped, 0);
  assert.ok(droppedTotal > 0, `no object was dropped in ${dropped.length} records -- the match had no hulks to prove the rule on (raise MAX_FRAMES)`);
  const keep = await extractStates(replay, { every: EVERY, port, flags: '-keephulks' });
  assert.ok(keep.states, 'the -keephulks extraction produced no states');
  const kept = keep.states.toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(kept[0].keep_hulks, true, '-keephulks did not reach the dump (header.keep_hulks false)');
  assert.equal(kept.length - 1, dropped.length, 'the -keephulks run has a different number of records');
  let extraNonO = 0;
  for (let i = 0; i < dropped.length; i++) {
    const a = dropped[i]; const b = kept[i + 1];
    assert.equal(b.dropped, 0, `record ${b.frame}: -keephulks still dropped ${b.dropped}`);
    assert.equal(b.objects.length, a.objects.length + a.dropped,
      `record ${a.frame}: ${a.objects.length} kept + ${a.dropped} dropped != ${b.objects.length} with -keephulks`);
    const ids = new Set(a.objects.map((o) => o[0]));
    extraNonO += b.objects.filter((o) => !ids.has(o[0]) && o[3] !== 'O').length;
  }
  assert.equal(extraNonO, 0, `${extraNonO} dropped objects were structures/units/aircraft -- the rule dropped gameplay objects`);
  console.error(`${NAME}: dropped-objects rule: ${droppedTotal} object-records dropped by default, all of kind O, all restored by -keephulks`);

  // ---- in-process sabotage: every check family must be able to fail ------------------------
  for (const c of sabotageCases(real)) mustReject(c.label, () => checkMatch(c.input));

  // ---- end-to-end sabotage: a corrupted replay must diverge for real ----------------------
  if (process.env.SKIP_E2E_SABOTAGE) {
    console.error(`${NAME}: SKIP end-to-end sabotage (SKIP_E2E_SABOTAGE set)`);
  } else {
    const bad = Buffer.from(replay);
    const crcs = parseReplay(bad).commands.filter((c) => c.type === 1095 && c.frame > 1);   // MSG_LOGIC_CRC
    assert.ok(crcs.length >= 2, `only ${crcs.length} recorded CRCs to corrupt`);
    for (const c of crcs) bad.writeInt32LE(bad.readInt32LE(c.argOffset) ^ 0x5a5a5a5a, c.argOffset);
    console.error(`${NAME}: end-to-end sabotage: playing back a copy with ${crcs.length} corrupted CRC records…`);
    const sab = await extractStates(bad, { every: EVERY, port });
    console.error(`${NAME}:   engine reported ${sab.summary.crc_mismatches.length} mismatch(es) ` +
      `after ${sab.summary.crc_compared} comparisons`);
    assert.ok(sab.summary.crc_mismatches.length > 0,
      'a replay with corrupted CRCs played back with NO mismatch -- the CRC oracle cannot fail');
    mustReject('corrupted replay, real playback', () => checkMatch({
      ...real, replay: bad, statesText: sab.states ? sab.states.toString('utf8') : real.statesText, summary: sab.summary,
    }));
  }

  console.log(`PASS: dataset R1+R7 state -- ${r.frames} frames, ${r.records} contiguous state records (every ${EVERY}), ` +
    `${r.commands} commands matched the replay, ${r.crcCompared} CRC comparisons / 0 mismatches, ` +
    `sides ${JSON.stringify(r.sides)}, rich ${JSON.stringify(r.rich)}, ${droppedTotal} dropped object-records; ` +
    `${sabotageCases(real).length} sabotage cases rejected as expected`);
  verdict = true;
}

main().catch((e) => { console.error(`${NAME}: FAIL: ${e.message}`); verdict = true; process.exit(1); });
