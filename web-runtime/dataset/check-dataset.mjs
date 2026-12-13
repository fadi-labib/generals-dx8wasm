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

export const STATE_SCHEMA = 2;

// Fog grid (DatasetDump.cpp appendFog): base64 of LEB128 varints, each (runLength << 2 | value),
// value 0 clear / 1 fogged / 2 shrouded, row-major from the map's low corner. Returns the cells.
export function decodeFog(b64, w, h) {
  const bytes = Buffer.from(b64, 'base64');
  const cells = new Uint8Array(w * h);
  let n = 0; let v = 0; let shift = 0;
  for (const byte of bytes) {
    v |= (byte & 0x7f) << shift;
    if (byte & 0x80) { shift += 7; continue; }
    const val = v & 3; const len = v >>> 2;
    assert.ok(val <= 2 && len > 0, `fog run with value ${val} length ${len}`);
    assert.ok(n + len <= cells.length, `fog runs overflow the ${w}x${h} grid`);
    cells.fill(val, n, n + len); n += len; v = 0; shift = 0;
  }
  assert.equal(n, cells.length, `fog runs cover ${n} cells, the grid has ${w}x${h} = ${w * h}`);
  return cells;
}

// The "Dropped objects" rule (docs/DATASET.md) as far as the file can show it: names that are
// never gameplay objects, at zero max health, must not be in a record unless keep_hulks was set.
const NON_GAMEPLAY_NAME = /Hulk|Debris|Rubble|DeadHull|BinaryDataStream|DisableStream|LaserBeam/;

// Schema-2 content: per-side production/upgrades/sciences, per-object orders, supply, fog, hulks.
// Every family must be shown non-empty and changing in a real match, so a dump that wrote the
// fields but never filled them fails here.
export function checkRichState(header, states) {
  assert.equal(header.schema, STATE_SCHEMA, `state schema ${header.schema}, expected ${STATE_SCHEMA}`);
  const nStates = header.ai_states?.length;
  assert.ok(nStates >= 40 && header.ai_states[0] === 'IDLE', 'header.ai_states is missing or not the AIStateType table');
  // AI modules with their own state machines (jets, Chinooks, hackers) use state IDs from 1000 up;
  // such a row carries the module key and the header names the states.
  const mods = header.ai_module_states || {};
  for (const k of ['jet', 'chinook', 'hack_internet'])
    assert.ok(Number.isInteger(mods[k]?.first) && mods[k].first >= 1000 && mods[k].names?.length > 0, `header.ai_module_states.${k} is missing`);
  const fog = header.fog;
  assert.ok(fog && fog.enc === 'rle2-leb128-b64' && fog.w > 0 && fog.h > 0 && fog.every > 0, `header.fog is not a usable grid: ${JSON.stringify(fog)}`);
  assert.ok(header.supply_box_value > 0, 'header.supply_box_value missing');
  const sides = header.players.filter((p) => p.playable).map((p) => p.index);
  const per = Object.fromEntries(sides.map((i) => [i, { prodRecs: 0, progress: 0, orders: 0, fogs: new Set(), clear: new Set(), upg: new Set(), objUpg: 0 }]));
  const lastUpg = {}; const lastProd = {};
  const boxes = new Map(); let boxesDrop = 0; let supplyRecs = 0;
  for (const s of states) {
    assert.ok(Number.isInteger(s.dropped) && s.dropped >= 0, `record ${s.frame}: no "dropped" count`);
    const owner = new Map();
    for (const o of s.objects) {
      assert.equal(o.length, 13, `record ${s.frame}: object row of ${o.length} fields, expected 13: ${JSON.stringify(o)}`);
      owner.set(o[0], o[2]);
      const ai = o[11];
      if (ai !== 0) {
        assert.ok(Array.isArray(ai) && Number.isInteger(ai[0]), `record ${s.frame}: object ${o[0]} order ${JSON.stringify(ai)} is not [state,target,gx,gy,task(,module)]`);
        if (ai[0] >= 1000) {
          assert.ok(ai.length === 6 && typeof ai[5] === 'string', `record ${s.frame}: object ${o[0]} module-private AI state ${ai[0]} without its module key`);
          const m = mods[ai[5]];
          assert.ok(ai[5] === 'other' || (m && ai[0] >= m.first && ai[0] < m.first + m.names.length),
            `record ${s.frame}: object ${o[0]} AI state ${ai[0]} outside module ${ai[5]}'s table`);
        } else {
          assert.ok(ai.length === 5, `record ${s.frame}: object ${o[0]} order ${JSON.stringify(ai)} is not [state,target,gx,gy,task]`);
          assert.ok(ai[0] >= 0 && ai[0] < nStates, `record ${s.frame}: object ${o[0]} AI state ${ai[0]} outside the header's table`);
        }
        assert.ok(Number.isInteger(ai[1]) && ai[1] >= 0, `record ${s.frame}: object ${o[0]} target ${ai[1]}`);
        assert.ok((ai[2] === null) === (ai[3] === null), `record ${s.frame}: object ${o[0]} half a goal position`);
        assert.ok([-1, 0, 1, 2].includes(ai[4]), `record ${s.frame}: object ${o[0]} dozer task ${ai[4]}`);
        if (per[o[2]] && ai[0] !== 0 && (ai[1] > 0 || ai[2] !== null)) per[o[2]].orders++;
      }
      assert.ok(o[12] === 0 || (typeof o[12] === 'string' && o[12].length), `record ${s.frame}: object ${o[0]} production field ${JSON.stringify(o[12])}`);
      if (!header.keep_hulks) {
        assert.ok(!(o[3] === 'O' && o[8] === 0 && NON_GAMEPLAY_NAME.test(o[1])),
          `record ${s.frame}: ${o[1]} (${o[0]}) is a non-gameplay object that should have been dropped`);
      }
    }
    for (const pl of s.players) {
      const st = per[pl.index];
      assert.ok(st, `record ${s.frame}: player ${pl.index} is not a playable side in the header`);
      assert.ok(Number.isInteger(pl.rank) && pl.rank >= 1 && Number.isInteger(pl.xp) && Number.isInteger(pl.spp),
        `record ${s.frame}: player ${pl.index} rank/xp/spp ${pl.rank}/${pl.xp}/${pl.spp}`);
      assert.ok(Array.isArray(pl.sciences) && pl.sciences.length >= 1, `record ${s.frame}: player ${pl.index} holds no science (every faction starts with one)`);
      assert.ok(Array.isArray(pl.upgrades), `record ${s.frame}: player ${pl.index} has no upgrades list`);
      // Completed player upgrades are permanent: the set only grows.
      for (const u of lastUpg[pl.index] || []) assert.ok(pl.upgrades.includes(u), `record ${s.frame}: player ${pl.index} lost upgrade ${u}`);
      lastUpg[pl.index] = pl.upgrades;
      pl.upgrades.forEach((u) => st.upg.add(u));
      const prodNow = {};
      for (const e of pl.production) {
        assert.ok(e.length === 5 && ['U', 'R'].includes(e[1]) && typeof e[2] === 'string' && e[2] && e[3] >= 0 && e[4] >= 0,
          `record ${s.frame}: player ${pl.index} production entry ${JSON.stringify(e)}`);
        assert.equal(owner.get(e[0]), pl.index, `record ${s.frame}: producer ${e[0]} of ${e[2]} is not an object of player ${pl.index} in this record`);
        const k = `${e[0]}:${e[2]}`; prodNow[k] = e[3];
        if (lastProd[pl.index]?.[k] !== undefined && e[3] > lastProd[pl.index][k]) st.progress++;
      }
      lastProd[pl.index] = prodNow;
      if (pl.production.length) st.prodRecs++;
      for (const [id, names] of pl.obj_upgrades) {
        assert.equal(owner.get(id), pl.index, `record ${s.frame}: object upgrade holder ${id} is not an object of player ${pl.index}`);
        assert.ok(Array.isArray(names) && names.length, `record ${s.frame}: object ${id} upgrade list empty`);
        st.objUpg++;
      }
    }
    if (s.supply.length) supplyRecs++;
    for (const [id, n] of s.supply) {
      assert.ok(Number.isInteger(n) && n >= 0, `record ${s.frame}: supply source ${id} holds ${n}`);
      if (boxes.has(id) && n < boxes.get(id)) boxesDrop++;
      boxes.set(id, n);
    }
    const fogDue = s.final || s.frame % fog.every === 0;
    assert.equal(!!s.fog, fogDue, `record ${s.frame}: fog ${s.fog ? 'present' : 'missing'}, cadence is every ${fog.every} frames + final`);
    if (s.fog) {
      assert.deepEqual(s.fog.map((f) => f.index).sort(), [...sides].sort(), `record ${s.frame}: fog is not one grid per playable side`);
      for (const f of s.fog) {
        const cells = decodeFog(f.rle, fog.w, fog.h);
        const c = [0, 0, 0]; for (const v of cells) c[v]++;
        assert.deepEqual(c, f.counts, `record ${s.frame}: player ${f.index} fog counts ${JSON.stringify(f.counts)} != decoded ${JSON.stringify(c)}`);
        assert.ok(c[0] > 0, `record ${s.frame}: player ${f.index} sees nothing (0 clear cells)`);
        per[f.index].fogs.add(f.rle); per[f.index].clear.add(c[0]);
      }
    }
  }
  for (const i of sides) {
    const st = per[i];
    assert.ok(st.prodRecs > 0, `player ${i} never had anything in production`);
    assert.ok(st.progress > 0, `player ${i}: no production entry ever advanced between records`);
    assert.ok(st.orders > 0, `player ${i}: no object ever had a non-idle order with a target or goal`);
    assert.ok(st.fogs.size >= 2 && st.clear.size >= 2, `player ${i}: the fog grid never changed (${st.fogs.size} distinct grids)`);
  }
  const upgrades = sides.reduce((n, i) => n + per[i].upg.size + per[i].objUpg, 0);
  assert.ok(upgrades > 0, 'no player or object upgrade was completed by anyone in the match');
  assert.ok(supplyRecs > 0, 'no supply source in any record');
  assert.ok(boxesDrop > 0, 'no supply source ever lost a box (nobody harvested, or supply is frozen)');
  return Object.fromEntries(sides.map((i) => [i, { prodRecords: per[i].prodRecs, ordersWithTarget: per[i].orders,
    fogGrids: per[i].fogs.size, playerUpgrades: [...per[i].upg], objUpgradeRows: per[i].objUpg }]));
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

  // ---- schema 2: the richer state --------------------------------------------------------
  const rich = checkRichState(header, states);

  return {
    frames: rep.header.frameCount, records: states.length, commands: fed.length,
    crcCompared: summary.crc_compared, sides: perSide, rich,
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
  // ---- schema 2 families -------------------------------------------------------------------
  const withText = (s, h = header) => ({ ...real, statesText: [h, ...s].map((x) => JSON.stringify(x)).join('\n') + '\n' });
  cases.push({ label: 'schema 1 header', input: withText(clone(), { ...header, schema: 1 }) });
  {
    const s = clone(); const first = s.find((x) => x.fog);
    for (const x of s) if (x.fog) x.fog = JSON.parse(JSON.stringify(first.fog));
    cases.push({ label: 'fog frozen', input: withText(s) });
  }
  {
    const s = clone(); const r = s.find((x) => x.fog); r.fog[0].rle = r.fog[0].rle.slice(0, -8);
    cases.push({ label: 'fog grid truncated', input: withText(s) });
  }
  {
    const s = clone(); const r = s.filter((x) => x.fog)[1]; delete r.fog;
    cases.push({ label: 'fog record missing at its cadence', input: withText(s) });
  }
  {
    const s = clone(); for (const x of s) for (const p of x.players) p.production = [];
    cases.push({ label: 'production queues empty', input: withText(s) });
  }
  {
    const s = clone(); const seen = {};
    for (const x of s) for (const p of x.players) for (const e of p.production) { const k = e[0] + e[2]; seen[k] ??= e[3]; e[3] = seen[k]; }
    cases.push({ label: 'production never advances', input: withText(s) });
  }
  {
    const s = clone(); const o = s[Math.floor(s.length / 2)].objects.find((x) => Array.isArray(x[11])); o[11][0] = 99;
    cases.push({ label: 'AI state outside the table', input: withText(s) });
  }
  {
    const s = clone(); const o = s[Math.floor(s.length / 2)].objects.find((x) => Array.isArray(x[11])); o[11][0] = 1003;
    cases.push({ label: 'module-private AI state without its module', input: withText(s) });
  }
  {
    const s = clone(); const o = s[Math.floor(s.length / 2)].objects.find((x) => Array.isArray(x[11])); o[11][0] = 1500; o[11][5] = 'jet';
    cases.push({ label: 'module-private AI state outside its module table', input: withText(s) });
  }
  {
    const s = clone(); for (const x of s) for (const o of x.objects) if (o[11] !== 0) o[11] = [0, 0, null, null, -1];
    cases.push({ label: 'every unit idle', input: withText(s) });
  }
  {
    const s = clone();
    for (const x of s) for (const p of x.players) { p.upgrades = []; p.obj_upgrades = []; }
    cases.push({ label: 'no upgrades anywhere', input: withText(s) });
  }
  {
    const s = clone(); const k = s.findIndex((x) => x.players.some((p) => p.upgrades.length));
    if (k >= 0 && k < s.length - 1) { const last = s[s.length - 1]; for (const p of last.players) p.upgrades = []; }
    cases.push({ label: 'a completed upgrade disappears', input: withText(s) });
  }
  {
    const s = clone(); const first = JSON.parse(JSON.stringify(s[0].supply)); for (const x of s) x.supply = JSON.parse(JSON.stringify(first));
    cases.push({ label: 'supply never consumed', input: withText(s) });
  }
  {
    const s = clone(); const pi = header.players.find((p) => p.playable).index;
    s[1].objects.push([999999, 'DeadPaladinHulk', pi, 'O', 10, 10, 0, 0, 0, 0, 0, 0, 0]);
    cases.push({ label: 'hulk not dropped', input: withText(s) });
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
  const { gzipSync } = await import('node:zlib');
  let ok = 0; let bad = 0; const LOGIC_FPS = 30;
  const totals = { hours: 0, raw: 0, gz: 0, fog: 0 };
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
      const gz = gzipSync(Buffer.from(statesText), { level: 6 }).length;
      // The fog field's share: re-serialise it per record (a regex would stop at the first ']').
      const fogBytes = statesText.split('\n').slice(1).reduce((n, l) => {
        if (!l.includes('"fog":[')) return n;
        const r = JSON.parse(l); return n + (r.fog ? JSON.stringify(r.fog).length + 7 : 0);
      }, 0);
      console.log(`${id}: OK ${sidecar.map} ${sidecar.slots.map((s) => s.faction).join(' vs ')} ` +
        `${sidecar.end.reason}@${r.frames} (${(hours * 60).toFixed(1)} game-min), ${r.records} records, ` +
        `${r.crcCompared} CRC checks | replay ${replay.length} B (${Math.round(replay.length / hours / 1024)} KB/h), ` +
        `states ${statesText.length} B (${(statesText.length / hours / 1048576).toFixed(1)} MB/h raw, ` +
        `${(gz / hours / 1048576).toFixed(2)} MB/h gzip -6; fog ${(fogBytes / hours / 1048576).toFixed(2)} MB/h raw)`);
      totals.hours += hours; totals.raw += statesText.length; totals.gz += gz; totals.fog += fogBytes;
      ok++;
    } catch (e) { console.log(`${id}: FAIL ${e.message}`); bad++; }
  }
  if (totals.hours) {
    console.log(`total ${(totals.hours * 60).toFixed(1)} game-min: states ${(totals.raw / totals.hours / 1048576).toFixed(1)} MB/h raw, ` +
      `${(totals.gz / totals.hours / 1048576).toFixed(2)} MB/h gzip -6, fog ${(totals.fog / totals.hours / 1048576).toFixed(2)} MB/h raw`);
  }
  console.log(`${ok} ok, ${bad} failed`);
  process.exit(bad || !ok ? 1 : 0);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
