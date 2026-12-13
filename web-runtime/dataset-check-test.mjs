// SPDX-License-Identifier: GPL-3.0-or-later
// Fast unit test (no browser, no engine, no game data) for the dataset R1 oracle:
// web-runtime/dataset/lib.mjs parseReplay and web-runtime/dataset/check-dataset.mjs checkMatch.
//
// Builds a synthetic replay in the engine's byte layout (RecorderClass::startRecording /
// writeToFile) plus a state file consistent with it, asserts the checker accepts it, and that it
// rejects every sabotage case -- the same cases dataset-r1-test.mjs runs on a real match. The
// heavy gate needs a GPU and runs rarely; this keeps the oracle itself honest on every fast CI run.
//
// Usage: node web-runtime/dataset-check-test.mjs
import assert from 'node:assert/strict';
import { parseReplay, parseGameOptions } from './dataset/lib.mjs';
import { checkMatch, sabotageCases } from './dataset/check-dataset.mjs';

const EVERY = 30;
const FRAMES = 3600;
const T_CLEAR = 27; const T_CRC = 1095; const T_RETAL = 1097;

function u16z(s) { const b = Buffer.alloc((s.length + 1) * 2); for (let i = 0; i < s.length; i++) b.writeUInt16LE(s.charCodeAt(i), i * 2); return b; }
function i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; }
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; }

function buildReplay(cmds, frameCount, gameOptions) {
  const parts = [Buffer.from('GENREP', 'latin1'), i32(1700000000), i32(1700000100), u32(frameCount),
    Buffer.alloc(2), Buffer.alloc(8), u16z('Last Replay'), Buffer.alloc(16), u16z('1.0'), u16z('now'),
    u32(1), u32(2), u32(3), Buffer.from(gameOptions + '\0', 'latin1'), Buffer.from('-1\0', 'latin1'),
    i32(2), i32(2), i32(0), i32(60)];
  for (const c of cmds) {
    parts.push(u32(c.frame), i32(c.type), i32(c.player));
    if (c.args.length === 0) { parts.push(Buffer.from([0])); continue; }
    // all args here share one type: 0 = INTEGER (4 bytes), 2 = BOOLEAN (1 byte)
    parts.push(Buffer.from([1, c.argType, c.args.length]));
    for (const a of c.args) parts.push(c.argType === 2 ? Buffer.from([a ? 1 : 0]) : i32(a));
  }
  return Buffer.concat(parts);
}

function synthetic() {
  const cmds = [{ frame: 0, type: T_RETAL, player: 0, argType: 2, args: [true] }];
  for (let f = 1; f < FRAMES; f += 600) cmds.push({ frame: f, type: T_CRC, player: 4, argType: 0, args: [f * 7] });
  cmds.push({ frame: FRAMES, type: T_CLEAR, player: 4, argType: 0, args: [] });
  const replay = buildReplay(cmds, FRAMES, 'US=1;M=00maps/test;MC=1;MS=1;SD=7;C=100;SR=0;SC=10000;O=N;S=CH,0,2,0,-1:CE,1,8,1,-1:X:X:X:X:X:X:;');

  const header = { type: 'header', schema: 1, every: EVERY, map: 'maps/test', players: [
    { index: 0, side: '', template: '', playable: false, ai: false },
    { index: 2, side: 'America', template: 'FactionAmerica', playable: true, ai: true },
    { index: 3, side: 'China', template: 'FactionChina', playable: true, ai: true }] };
  const frames = []; for (let f = EVERY; f <= FRAMES; f += EVERY) frames.push(f);
  frames.push(FRAMES + 1);
  const states = []; let prev = 0; let ci = 0;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const mine = [];
    while (ci < cmds.length && cmds[ci].frame < f) {
      const c = cmds[ci++];
      mine.push({ frame: c.frame, t: c.type, type: c.type === T_CLEAR ? 'MSG_CLEAR_GAME_DATA' : 'MSG_X', player: c.player, args: c.args });
    }
    const n = 3 + Math.floor(i / 10);
    const objects = [];
    for (const pi of [2, 3]) for (let k = 0; k < n; k++) objects.push([pi * 1000 + k, 'Unit', pi, 'I', 100 + i + k, 200 + k, 0, 100, 100, 0, 0]);
    states.push({ type: 'state', frame: f, final: i === frames.length - 1,
      players: [2, 3].map((pi) => ({ index: pi, money: 10000 - i * 10, power: [5, 0], defeated: false })),
      objects, ncmds: mine.length, cmds: mine });
    prev = f;
  }
  assert.equal(ci, cmds.length, 'synthetic fixture lost a command');
  const statesText = [header, ...states].map((x) => JSON.stringify(x)).join('\n') + '\n';
  const summary = { every: EVERY, dump: { records: states.length, cmds: cmds.length, frame: FRAMES + 1 },
    crc_compared: 5, crc_mismatch_engine: 0, crc_mismatches: [], tel_dropped: 0, tel_malformed: 0 };
  const sidecar = { seed: 7, frame_count: FRAMES, end: { reason: 'maxframes' } };
  return { sidecar, replay, statesText, summary, every: EVERY, cmds };
}

let checks = 0;
const real = synthetic();

// The parser reads back exactly what was written.
const rep = parseReplay(real.replay);
assert.equal(rep.header.frameCount, FRAMES); checks++;
assert.equal(rep.header.localIndex, -1); checks++;
assert.equal(rep.truncated, false); checks++;
assert.deepEqual(rep.commands.map((c) => [c.frame, c.type, c.player, c.nargs]),
  real.cmds.map((c) => [c.frame, c.type, c.player, c.args.length])); checks++;
assert.equal(parseGameOptions(rep.header.gameOptions).seed, 7); checks++;
assert.equal(parseReplay(real.replay.subarray(0, real.replay.length - 2)).truncated, true, 'a cut record must read as truncated'); checks++;

// The checker accepts the consistent fixture...
const r = checkMatch(real); checks++;
assert.equal(r.records, FRAMES / EVERY + 1); checks++;

// ...and rejects every sabotaged copy of it.
const cases = sabotageCases(real);
assert.ok(cases.length >= 8, `only ${cases.length} sabotage cases`); checks++;
for (const c of cases) {
  assert.throws(() => checkMatch(c.input), assert.AssertionError, `sabotage "${c.label}" was accepted`);
  checks++;
}
console.log(`PASS: dataset-check-test -- ${checks} checks (parser round-trip, checker accepts a consistent ` +
  `match, rejects ${cases.length}/${cases.length} sabotage cases)`);
