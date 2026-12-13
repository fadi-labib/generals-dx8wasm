// SPDX-License-Identifier: GPL-3.0-or-later
// The dataset R1 oracle: does one generated match + its extracted states hold together? Pure
// function over data (no browser), so dataset-r1-test.mjs can prove every check can fail by
// running it on deliberately broken copies of the same data. See docs/DATASET.md.
//
// What each check stands on:
//   - The replay is parsed HERE, independently of the engine (lib.mjs parseReplay); the commands in
//     the state file come from the ENGINE (RecorderClass::appendNextCommand during playback). They
//     must match one-for-one, so a playback that skipped, reordered or invented a command fails.
//   - The CRC verdict is the engine's own comparator (replay.crc_compared / replay.crc_mismatch),
//     and "0 mismatches" only counts if the comparator demonstrably ran (crc_compared >= 2).
//   - Coverage is checked against the replay header's frame count, which only stopRecording()
//     writes, so a truncated dump cannot look complete.
import assert from 'node:assert/strict';
import { parseReplay, parseGameOptions } from './lib.mjs';

const MSG_CLEAR_GAME_DATA = 27;   // GameMessage::MSG_CLEAR_GAME_DATA, checked by name below too

export function parseStates(text) {
  const lines = text.split('\n').filter(Boolean).map((l, i) => {
    try { return JSON.parse(l); } catch (e) { throw new assert.AssertionError({ message: `states line ${i + 1} is not JSON: ${e.message}` }); }
  });
  return { header: lines[0], states: lines.slice(1) };
}

export function checkMatch({ sidecar, replay, statesText, summary, every }) {
  // ---- the replay itself -------------------------------------------------------------------
  const rep = parseReplay(replay);
  assert.equal(rep.truncated, false, 'replay ends in a partial record');
  assert.ok(rep.header.frameCount > 0, 'replay header frame count is 0 -- the recorder never closed the file');
  const last = rep.commands[rep.commands.length - 1];
  assert.ok(last && last.type === MSG_CLEAR_GAME_DATA && last.frame === rep.header.frameCount,
    `replay does not end with MSG_CLEAR_GAME_DATA at the header frame ${rep.header.frameCount} ` +
    `(last: ${JSON.stringify(last)}) -- the match did not end through exitGame()`);
  assert.ok(['defeat', 'maxframes'].includes(sidecar.end.reason), `unexpected end reason ${sidecar.end.reason}`);
  assert.equal(sidecar.frame_count, rep.header.frameCount, 'sidecar frame_count != replay header');
  const opts = parseGameOptions(rep.header.gameOptions);
  assert.equal(opts.seed, sidecar.seed, 'replay seed != requested seed (-gameseed not applied)');
  const aiSlots = (opts.slots || []).filter((s) => /^C[EMH],/.test(s));
  assert.equal(aiSlots.length, 2, `expected 2 computer slots in the replay, got ${JSON.stringify(opts.slots)}`);
  assert.ok(!(opts.slots || []).some((s) => s.startsWith('H')), 'a human slot is recorded -- not an all-AI match');

  // ---- the engine's playback verdict -------------------------------------------------------
  assert.deepEqual(summary.crc_mismatches, [], `playback DIVERGED from the recording: ${summary.crc_mismatches.join('; ')}`);
  assert.ok(summary.crc_compared >= 2, `replay.crc_compared=${summary.crc_compared}: the CRC comparator ran < 2 times, ` +
    `so "0 mismatches" would prove nothing`);
  assert.equal(summary.crc_mismatch_engine, 0, 'the engine Recorder saw a CRC mismatch (sawCRCMismatch)');
  assert.ok(!summary.tel_dropped, `tel.dropped=${summary.tel_dropped}: telemetry lost records, the CRC verdict is unsound`);
  assert.equal(summary.tel_malformed, 0, 'malformed telemetry lines');
  assert.ok(summary.dump, 'the engine never reported dataset.dump_done');

  // ---- the state file: shape and contiguous coverage ---------------------------------------
  const { header, states } = parseStates(statesText);
  assert.equal(header?.type, 'header', 'first line is not the header');
  assert.equal(header.every, every, 'header.every != requested interval');
  const ais = header.players.filter((p) => p.playable && p.ai).map((p) => p.index);
  assert.equal(ais.length, 2, `expected 2 playable AI players in the header, got ${JSON.stringify(header.players)}`);
  assert.equal(states.length, summary.dump.records, 'state line count != engine-reported records');
  assert.ok(states.length >= 3, `only ${states.length} state lines`);
  const finals = states.filter((s) => s.final);
  assert.equal(finals.length, 1, `expected exactly one final record, got ${finals.length}`);
  assert.ok(states[states.length - 1].final, 'the final record is not last');
  assert.equal(states[0].frame, every, `first record at frame ${states[0].frame}, expected ${every}`);
  for (let i = 1; i < states.length - 1; i++) {
    assert.equal(states[i].frame - states[i - 1].frame, every,
      `gap in coverage: record ${i} at frame ${states[i].frame} follows ${states[i - 1].frame}`);
  }
  const fin = states[states.length - 1];
  const prevFin = states[states.length - 2];
  assert.ok(fin.frame > prevFin.frame && fin.frame <= prevFin.frame + every,
    `final record at ${fin.frame} does not continue ${prevFin.frame} within ${every} frames`);
  assert.equal(fin.frame, rep.header.frameCount + 1,
    `final record at frame ${fin.frame}, but the replay ends at ${rep.header.frameCount}: playback did not reach the end`);

  // ---- the playback reached the recorded outcome -------------------------------------------
  // The generator saw the end live (dataset.match_end); the replay's final state must agree, which
  // a playback that drifted without tripping a CRC check would not.
  const standing = ais.filter((i) => !fin.players.find((p) => p.index === i)?.defeated);
  if (sidecar.end.reason === 'defeat') {
    assert.deepEqual(standing, [sidecar.end.winner_player_index],
      `recorded a defeat won by player ${sidecar.end.winner_player_index}, but the final state has ${JSON.stringify(standing)} standing`);
  } else {
    assert.deepEqual(standing, ais, `ended on max frames, but the final state has only ${JSON.stringify(standing)} standing`);
  }

  // ---- both sides are present and change over time -----------------------------------------
  const perSide = {};
  for (const pi of ais) {
    const counts = []; const money = []; const sigs = new Set();
    for (const s of states) {
      const pl = s.players.find((p) => p.index === pi);
      assert.ok(pl, `player ${pi} missing from the record at frame ${s.frame}`);
      money.push(pl.money);
      const objs = s.objects.filter((o) => o[2] === pi);
      counts.push(objs.length);
      sigs.add(objs.map((o) => `${o[0]}:${o[4]}:${o[5]}:${o[7]}`).join('|'));
    }
    const mid = states.slice(1, -1);
    assert.ok(mid.every((s) => s.objects.some((o) => o[2] === pi)), `player ${pi} has no entities in some record`);
    assert.ok(sigs.size >= states.length / 2,
      `player ${pi}'s entities changed in only ${sigs.size} of ${states.length} records -- the state is not evolving`);
    assert.ok(new Set(counts).size > 1, `player ${pi}'s entity count never changes (${counts[0]})`);
    assert.ok(new Set(money).size > 1, `player ${pi}'s money never changes`);
    perSide[pi] = { minEntities: Math.min(...counts), maxEntities: Math.max(...counts), distinctSnapshots: sigs.size };
  }

  // ---- commands: engine-fed vs. independently parsed ---------------------------------------
  let prev = 0; const fed = [];
  for (const s of states) {
    assert.equal(s.cmds.length, s.ncmds, `record at ${s.frame}: ncmds ${s.ncmds} != cmds ${s.cmds.length}`);
    for (const c of s.cmds) {
      assert.ok(c.frame >= prev && c.frame < s.frame,
        `command at frame ${c.frame} filed under the record at ${s.frame} (interval [${prev}, ${s.frame}))`);
      fed.push(c);
    }
    prev = s.frame;
  }
  assert.equal(fed.length, summary.dump.cmds, 'commands in the file != engine-reported count');
  assert.equal(fed.length, rep.commands.length,
    `the engine fed ${fed.length} commands during playback, the replay file holds ${rep.commands.length}`);
  for (let i = 0; i < fed.length; i++) {
    const a = fed[i]; const b = rep.commands[i];
    assert.ok(a.frame === b.frame && a.t === b.type && a.player === b.player && a.args.length === b.nargs,
      `command ${i} differs: engine ${JSON.stringify({ f: a.frame, t: a.t, p: a.player, n: a.args.length })} ` +
      `vs file ${JSON.stringify({ f: b.frame, t: b.type, p: b.player, n: b.nargs })}`);
  }
  assert.equal(fed[fed.length - 1].type, 'MSG_CLEAR_GAME_DATA', 'last fed command is not MSG_CLEAR_GAME_DATA');

  return {
    frames: rep.header.frameCount, records: states.length, commands: fed.length,
    crcCompared: summary.crc_compared, sides: perSide,
  };
}

// Deliberately broken copies of a real (passing) input, one per check family. Every one must be
// rejected by checkMatch(); a case it accepts names a check that cannot fail. Used by
// dataset-r1-test.mjs on real data and by dataset-check-test.mjs on synthetic data.
export function sabotageCases(real) {
  const { summary } = real;
  const { header, states } = parseStates(real.statesText);
  const clone = () => JSON.parse(JSON.stringify(states));
  const text = (s) => [header, ...s].map((x) => JSON.stringify(x)).join('\n') + '\n';
  const withRecords = (s) => ({ ...summary, dump: { ...summary.dump, records: s.length } });
  const cases = [];
  {
    const s = clone(); const mid = Math.floor(s.length / 2); const [gone] = s.splice(mid, 1);
    s[mid].cmds.unshift(...gone.cmds); s[mid].ncmds += gone.cmds.length;
    cases.push({ label: 'drop a middle record', input: { ...real, statesText: text(s), summary: withRecords(s) } });
  }
  {
    const s = clone(); const rec = s.find((x) => x.cmds.length); rec.cmds.pop(); rec.ncmds--;
    cases.push({ label: 'drop one command', input: { ...real, statesText: text(s),
      summary: { ...summary, dump: { ...summary.dump, cmds: summary.dump.cmds - 1 } } } });
  }
  {
    const s = clone(); const pi = header.players.find((p) => p.playable && p.ai).index;
    const frozen = s[0].objects.filter((o) => o[2] === pi);
    for (const x of s) x.objects = x.objects.filter((o) => o[2] !== pi).concat(frozen);
    cases.push({ label: 'freeze one side', input: { ...real, statesText: text(s) } });
  }
  {
    const s = clone().slice(0, -3); s[s.length - 1].final = true;
    cases.push({ label: 'dump cut short', input: { ...real, statesText: text(s), summary: withRecords(s) } });
  }
  cases.push({ label: 'CRC mismatch reported', input: { ...real, summary: { ...summary, crc_mismatches: ['frame=600'] } } });
  cases.push({ label: 'engine Recorder flagged a mismatch', input: { ...real, summary: { ...summary, crc_mismatch_engine: 1 } } });
  cases.push({ label: 'comparator never ran', input: { ...real, summary: { ...summary, crc_compared: 0 } } });
  {
    const end = real.sidecar.end.reason === 'defeat'
      ? { reason: 'maxframes', frame: real.sidecar.end.frame, winner_player_index: -1 }
      : { reason: 'defeat', frame: real.sidecar.end.frame, winner_player_index: header.players.find((p) => p.playable && p.ai).index };
    cases.push({ label: 'outcome differs from the recording', input: { ...real, sidecar: { ...real.sidecar, end } } });
  }
  {
    const b = Buffer.from(real.replay); b.writeUInt32LE(0, 14);
    cases.push({ label: 'replay never closed', input: { ...real, replay: b } });
  }
  return cases;
}

// CLI: check every generated match in a directory (<id>.rep + <id>.json + <id>.states.ndjson +
// <id>.extract.json) and print per-match sizes scaled to one hour of game time.
async function main() {
  const { readdirSync, readFileSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = process.argv[2];
  if (!dir) { console.error('usage: node web-runtime/dataset/check-dataset.mjs <dir>'); process.exit(2); }
  let ok = 0; let bad = 0; const LOGIC_FPS = 30;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.rep')).sort()) {
    const id = f.slice(0, -4); const p = (ext) => join(dir, id + ext);
    if (![ '.json', '.states.ndjson', '.extract.json'].every((e) => existsSync(p(e)))) {
      console.log(`${id}: SKIP (not extracted yet)`); continue;
    }
    const sidecar = JSON.parse(readFileSync(p('.json'), 'utf8'));
    const summary = JSON.parse(readFileSync(p('.extract.json'), 'utf8'));
    const replay = readFileSync(p('.rep')); const statesText = readFileSync(p('.states.ndjson'), 'utf8');
    try {
      const r = checkMatch({ sidecar, replay, statesText, summary, every: summary.every });
      const hours = r.frames / LOGIC_FPS / 3600;
      console.log(`${id}: OK ${sidecar.map} ${sidecar.slots.map((s) => s.faction).join(' vs ')} ` +
        `${sidecar.end.reason}@${r.frames} (${(hours * 60).toFixed(1)} game-min), ${r.records} records, ` +
        `${r.crcCompared} CRC checks | replay ${replay.length} B (${Math.round(replay.length / hours / 1024)} KB/h), ` +
        `states ${statesText.length} B (${(statesText.length / hours / 1048576).toFixed(1)} MB/h)`);
      ok++;
    } catch (e) { console.log(`${id}: FAIL ${e.message}`); bad++; }
  }
  console.log(`${ok} ok, ${bad} failed`);
  process.exit(bad || !ok ? 1 : 0);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
