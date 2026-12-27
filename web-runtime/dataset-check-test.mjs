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
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseReplay, parseGameOptions, buildMismatch } from './dataset/lib.mjs';
import { checkMatch, sabotageCases, decodeFog } from './dataset/check-dataset.mjs';
import { engineDir, normalizeC } from './dataset/sim-identity.mjs';

const EVERY = 30;
const FRAMES = 3600;
const T_CLEAR = 27; const T_CRC = 1095; const T_RETAL = 1097;
const AI_STATES = ['IDLE', 'MOVE_TO', ...Array.from({ length: 42 }, (_, i) => `S${i + 2}`)];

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

  const FW = 20, FH = 15, FOG_EVERY = 300;
  const header = { type: 'header', schema: 2, every: EVERY, map: 'maps/test', players: [
    { index: 0, side: '', template: '', playable: false, ai: false },
    { index: 2, side: 'America', template: 'FactionAmerica', playable: true, ai: true },
    { index: 3, side: 'China', template: 'FactionChina', playable: true, ai: true }],
    ai_states: AI_STATES,
    ai_module_states: { jet: { module: 'JetAIUpdate', first: 1001, names: ['TAXI_FROM_HANGAR', 'TAKING_OFF'] },
      chinook: { module: 'ChinookAIUpdate', first: 1001, names: ['TAKING_OFF'] },
      hack_internet: { module: 'HackInternetAIUpdate', first: 1000, names: ['UNPACKING', 'HACK_INTERNET', 'PACKING'] } },
    fog: { every: FOG_EVERY, w: FW, h: FH, cell: 40, origin: [0, 0], enc: 'rle2-leb128-b64' },
    supply_box_value: 75, keep_hulks: false };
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
    for (const pi of [2, 3]) {
      objects.push([pi * 1000 + 999, 'Factory', pi, 'S', 50, 50, 0, 1000, 1000, 0, 0, 0, 'Tank']);
      // unit k moves towards a goal while k is odd, idles otherwise
      for (let k = 0; k < n; k++) objects.push([pi * 1000 + k, 'Unit', pi, 'I', 100 + i + k, 200 + k, 0, 100, 100, 0, 0, k === 2 ? [1002, 0, null, null, -1, 'jet'] : k % 2 ? [1, 0, 500, 600, -1] : [0, 0, null, null, -1], 0]);
    }
    const fogDue = f % FOG_EVERY === 0 || i === frames.length - 1;
    states.push({ type: 'state', frame: f, final: i === frames.length - 1,
      players: [2, 3].map((pi) => ({ index: pi, money: 10000 - i * 10, power: [5, 0], defeated: false,
        rank: 1, xp: i, spp: 0, sciences: ['SCIENCE_X'], upgrades: i > 40 ? ['Upgrade_X'] : [],
        production: [[pi * 1000 + 999, 'U', 'Tank', (i * 7) % 100, 1]], obj_upgrades: i > 60 ? [[pi * 1000 + 999, ['Upgrade_Obj']]] : [] })),
      objects, supply: [[7, 400 - i], [8, 50]], dropped: i % 3,
      ...(fogDue ? { fog: [2, 3].map((pi) => fogGrid(pi, Math.floor(f / FOG_EVERY))) } : {}),
      ncmds: mine.length, cmds: mine });
    prev = f;
  }
  assert.equal(ci, cmds.length, 'synthetic fixture lost a command');
  const statesText = [header, ...states].map((x) => JSON.stringify(x)).join('\n') + '\n';
  const summary = { every: EVERY, dump: { records: states.length, cmds: cmds.length, frame: FRAMES + 1 },
    crc_compared: 5, crc_mismatch_engine: 0, crc_mismatches: [], tel_dropped: 0, tel_malformed: 0 };
  const sidecar = { seed: 7, frame_count: FRAMES, end: { reason: 'maxframes' } };
  return { sidecar, replay, statesText, summary, every: EVERY, cmds };
}

// A fog grid whose clear area grows with t: cells x < 2 + t (capped) are clear, the rest fogged.
function fogGrid(index, t) {
  const W = 20, H = 15; const cells = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) cells.push(x < Math.min(2 + t, W) ? 0 : (y > 12 ? 2 : 1));
  const bytes = []; const counts = [0, 0, 0];
  for (let i = 0; i < cells.length;) {
    let j = i; while (j < cells.length && cells[j] === cells[i]) j++;
    let v = ((j - i) << 2) | cells[i]; counts[cells[i]] += j - i;
    do { let c = v & 0x7f; v >>>= 7; if (v) c |= 0x80; bytes.push(c); } while (v);
    i = j;
  }
  return { index, counts, rle: Buffer.from(bytes).toString('base64') };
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

// The fog decoder reads back what the engine's encoder layout writes, and rejects a short grid.
{
  const g = fogGrid(2, 3); const cells = decodeFog(g.rle, 20, 15);
  assert.equal(cells.length, 300); checks++;
  assert.deepEqual([0, 1, 2].map((v) => cells.filter((c) => c === v).length), g.counts); checks++;
  assert.throws(() => decodeFog(g.rle, 20, 16), assert.AssertionError, 'a grid of the wrong size must be rejected'); checks++;
}

// The source identity ignores comments and whitespace but not code, strings or preprocessor lines.
{
  const base = '#include "a.h"\nint f(int x) {\n  return x + 1; // add one\n}\nconst char* s = "a // b /* c */";\n';
  const commented = '/* header\n   comment */\n#include "a.h"\n\nint f(int x)   {\n\treturn x + 1;   /* add */\n}  // tail\nconst char* s = "a // b /* c */";\n';
  assert.equal(normalizeC(base), normalizeC(commented), 'a comment/whitespace-only edit must not change the identity'); checks++;
  assert.notEqual(normalizeC(base), normalizeC(base.replace('x + 1', 'x + 2')), 'a code edit must change it'); checks++;
  assert.notEqual(normalizeC(base), normalizeC(base.replace('"a // b /* c */"', '"a // b"')), 'an edit inside a string must change it'); checks++;
  assert.notEqual(normalizeC('#define A 1\nint b;'), normalizeC('#define A 1 int b;'), 'line structure of preprocessor lines must count'); checks++;
  assert.equal(normalizeC("int n = 1'000; // sep\nchar c = '\\'';"), "int n = 1'000;\nchar c = '\\'';", 'digit separators and escaped char literals survive'); checks++;
  // a build made from another checkout must be labelled with that checkout, not with the submodule
  const bd = mkdtempSync(join(tmpdir(), 'gx-build-'));
  assert.match(engineDir(bd), /engine[\\/]GeneralsX$/, 'without a CMake cache the submodule is assumed'); checks++;
  writeFileSync(join(bd, 'CMakeCache.txt'), 'CMAKE_GENERATOR:INTERNAL=Ninja\nCMAKE_HOME_DIRECTORY:INTERNAL=/some/other/engine\nX:STRING=1\n');
  assert.equal(engineDir(bd), '/some/other/engine', 'the build tree names its own source'); checks++;
  rmSync(bd, { recursive: true });
}

// The build-match rule: same source identity -> playable even with a different wasm; different -> refused.
{
  const a = { sim_identity: 'aa', sim_identity_parts: { code: 'c1', data: { x: 1 } }, wasm_sha256: 'w1', engine: { rev: 'r1' } };
  assert.equal(buildMismatch(a, { ...a, wasm_sha256: 'w2' }), null, 'a different wasm with the same source identity is accepted'); checks++;
  assert.match(buildMismatch(a, { ...a, sim_identity: 'bb', sim_identity_parts: { code: 'c2', data: { x: 1 } } }), /engine\/runtime code/); checks++;
  assert.match(buildMismatch(a, { ...a, sim_identity: 'bb', sim_identity_parts: { code: 'c1', data: { x: 2 } } }), /game data/); checks++;
  assert.match(buildMismatch(a, { ...a, sim_identity: null, sim_identity_unavailable: 'stale' }), /no usable source identity/); checks++;
  assert.equal(buildMismatch({ wasm_sha256: 'w1' }, { wasm_sha256: 'w1', sim_identity: 'x' }), null, 'a pre-R7 sidecar still matches its exact wasm'); checks++;
  assert.match(buildMismatch({ wasm_sha256: 'w1' }, { wasm_sha256: 'w2', sim_identity: 'x' }), /pre-R7/); checks++;
}

// The checker accepts the consistent fixture...
const r = checkMatch(real); checks++;
assert.equal(r.records, FRAMES / EVERY + 1); checks++;

// ...and rejects every sabotaged copy of it.
const cases = sabotageCases(real);
assert.ok(cases.length >= 20, `only ${cases.length} sabotage cases`); checks++;
for (const c of cases) {
  assert.throws(() => checkMatch(c.input), assert.AssertionError, `sabotage "${c.label}" was accepted`);
  checks++;
}
console.log(`PASS: dataset-check-test -- ${checks} checks (parser round-trip, fog decoder, source identity, build-match rule, ` +
  `checker accepts a consistent schema-2 match, rejects ${cases.length}/${cases.length} sabotage cases)`);
