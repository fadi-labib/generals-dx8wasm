// SPDX-License-Identifier: GPL-3.0-or-later
// Seeded fuzz test of the replay anonymiser (web/dataset-replay.js) and the relay's independent
// header check (relay/src/replay-header.mjs), for the parts the 2026-12-14 fuzz pass did not cover
// (OPEN-ITEMS §SAN): the command stream, the option values (map name and the rest) and the end of
// the file. Every input must either be refused with a "replay: ..." error (fail closed) or produce
// output that passes ALL of:
//   - this file's own command walker (a third parser) reads the stream to its exact end, and every
//     WIDECHAR argument in it is '_' only;
//   - no planted canary (names, hosts, addresses, typed text) is left anywhere in the bytes, in
//     Latin-1, UTF-16LE or UTF-8;
//   - the relay's readReplayHeader + isAnonymised accept it;
//   - anonymising it again changes nothing.
// Any other exception (TypeError, RangeError, a hang) fails the test. Families:
//   A generated command streams    B byte mutations of the stream   C every option value
//   D the end of the file (cuts at every offset, junk after the last command, the trailer ints)
// Usage: node web-runtime/dataset-fuzz-test.mjs   env: SEED (1), ITER (4000 per family)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { synthReplay, command, wchar, SKIRMISH_OPTIONS, MP_OPTIONS } from './dataset/synth-replay.mjs';
import { readReplayHeader, isAnonymised } from '../relay/src/replay-header.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const ctx = {}; vm.createContext(ctx);
// ANON_JS: run against another copy of the anonymiser (sabotage check: a broken copy must fail).
vm.runInContext(readFileSync(process.env.ANON_JS || join(repo, 'web', 'dataset-replay.js'), 'utf8'), ctx);
const R = ctx.GXDatasetReplay;

const SEED = Number(process.env.SEED || 1);
const ITER = Number(process.env.ITER || 4000);
let s = SEED >>> 0;
const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];

// Distinctive strings that must never survive. Typed text, names, hosts, addresses.
// (Not hex-only strings: an 8-digit hex value is a valid map CRC in MC=.)
const CANARIES = ['QXZCANARY', 'Alice Liddell', 'ALICE-HOME-PC', 'Ünïcødé名前', '192.168.77.7', 'fadi.example'];
const canaryIn = (buf) => CANARIES.find((c) => [Buffer.from(c, 'latin1'), Buffer.from(c, 'utf16le'), Buffer.from(c, 'utf8')]
  .some((needle) => needle.length > 2 && buf.includes(needle)));

const ARG_SIZE = { 0: 4, 1: 4, 2: 1, 3: 4, 4: 4, 5: 4, 6: 12, 7: 8, 8: 16, 9: 4, 10: 2 };
// Third, independent walker: returns { commands, widechar: [[offset, bytes]] } or throws.
function walk(buf, start) {
  let o = start, commands = 0; const widechar = [];
  while (o < buf.length) {
    assert.ok(o + 13 <= buf.length, `partial command header at ${o}`);
    const n = buf[o + 12]; let p = o + 13; const g = [];
    assert.ok(p + 2 * n <= buf.length, `partial argument list at ${o}`);
    for (let i = 0; i < n; i++, p += 2) { assert.ok(buf[p] in ARG_SIZE, `argument type ${buf[p]}`); g.push([buf[p], buf[p + 1]]); }
    for (const [t, c] of g) { const len = ARG_SIZE[t] * c; assert.ok(p + len <= buf.length, `partial arguments at ${o}`); if (t === 10) widechar.push([p, len]); p += len; }
    o = p; commands++;
  }
  return { commands, widechar };
}
// Where the command stream starts, read without the anonymiser's code.
function commandsStart(buf) {
  let o = 28;
  const wz = () => { while (buf.readUInt16LE(o) !== 0) o += 2; o += 2; };
  wz(); o += 16; wz(); wz(); o += 12;
  o = buf.indexOf(0, o) + 1; o = buf.indexOf(0, o) + 1;
  return o + 16;
}

const stats = { accepted: 0, refused: 0, cut: 0, checks: 0 };
const refusals = new Map();
// Runs one input through the anonymiser and every oracle. mustAccept: a valid input that a
// too-strict anonymiser would refuse (the test also catches over-refusal).
function trial(raw, label, { mustAccept = false } = {}) {
  let r;
  try { r = R.anonymise(new Uint8Array(raw)); } catch (e) {
    // (The anonymiser runs in its own vm realm, so check the class by name, not instanceof.)
    if (!e || e.name !== 'Error' || e.constructor.name !== 'Error' || !/^replay: /.test(e.message))
      throw new Error(`${label}: anonymiser threw a non-refusal ${e && e.constructor && e.constructor.name}: ${e && e.message}`);
    if (mustAccept) throw new Error(`${label}: a valid replay was refused: ${e.message}`);
    stats.refused++; const k = e.message.replace(/\d+/g, 'N'); refusals.set(k, (refusals.get(k) || 0) + 1);
    return null;
  }
  const out = Buffer.from(r.bytes);
  const w = walk(out, commandsStart(out));
  assert.equal(w.commands, r.info.commands, `${label}: command count`);
  for (const [p, len] of w.widechar) for (let q = p; q < p + len; q += 2)
    assert.equal(out.readUInt16LE(q), 0x5f, `${label}: unblanked WIDECHAR at ${q}`);
  const leaked = canaryIn(out);
  assert.ok(!leaked, `${label}: canary ${JSON.stringify(leaked)} survived`);
  { const hh = readReplayHeader(new Uint8Array(out)); assert.ok(isAnonymised(hh), `${label}: the relay refuses the output (options ${JSON.stringify(hh.gameOptions.slice(0, 200))})`); }
  assert.deepEqual(Buffer.from(R.anonymise(new Uint8Array(out)).bytes), out, `${label}: not idempotent`);
  stats.accepted++; if (r.info.truncated) stats.cut++; stats.checks += 5 + w.widechar.length;
  return r;
}

const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v | 0); return b; };
const randBytes = (n) => Buffer.from(Array.from({ length: n }, () => ri(256)));
const header = (opts = SKIRMISH_OPTIONS) => { const b = synthReplay({ options: opts }); return b.subarray(0, commandsStart(b)); };
const textOf = () => { let t = ''; const n = 1 + ri(3); for (let i = 0; i < n; i++) t += pick([pick(CANARIES), ' ', String.fromCharCode(32 + ri(95)), String.fromCharCode(0x100 + ri(0xd000))]); return t; };
function randomCommand() {
  const args = []; const n = ri(8);
  for (let i = 0; i < n; i++) {
    const t = ri(11);
    if (t === 10) args.push([10, wchar(textOf()).slice(0, 255)]);
    else args.push([t, Array.from({ length: ri(4) }, () => randBytes(ARG_SIZE[t]))]);
  }
  return command(ri(100000), ri(2000) - 10, ri(10) - 1, args);
}

// --- A: generated command streams (valid by construction: every one must be accepted) ---
for (let i = 0; i < ITER; i++) {
  const opts = rnd() < 0.5 ? SKIRMISH_OPTIONS : MP_OPTIONS;
  const raw = Buffer.concat([header(opts), ...Array.from({ length: ri(40) }, randomCommand)]);
  const r = trial(raw, `A#${i}`, { mustAccept: true });
  assert.ok(!r.info.truncated, `A#${i}: a complete stream was reported truncated`);
}
// --- B: byte mutations of the command stream (flip, insert, delete, splice a canary) ---
for (let i = 0; i < ITER; i++) {
  const base = Buffer.concat([header(), ...Array.from({ length: 1 + ri(20) }, randomCommand)]);
  const start = commandsStart(base); let b = Buffer.from(base);
  const k = 1 + ri(4);
  for (let j = 0; j < k; j++) {
    const at = start + ri(Math.max(1, b.length - start));
    const op = ri(4);
    if (op === 0) b[at] = ri(256);
    else if (op === 1) b = Buffer.concat([b.subarray(0, at), randBytes(1 + ri(8)), b.subarray(at)]);
    else if (op === 2) b = Buffer.concat([b.subarray(0, at), b.subarray(Math.min(b.length, at + 1 + ri(8)))]);
    else b = Buffer.concat([b.subarray(0, at), Buffer.from(pick(CANARIES), pick(['latin1', 'utf16le'])), b.subarray(at)]);
  }
  // A canary spliced into a non-text argument cannot be told from numbers; only typed text (WIDECHAR)
  // is text. So the canary oracle applies only when no raw canary bytes were spliced in.
  const spliced = !!canaryIn(b.subarray(start));
  try { trial(b, `B#${i}`); } catch (e) {
    if (spliced && /canary .* survived/.test(e.message)) {
      // Acceptable only if the canary sits outside every WIDECHAR argument: re-check that.
      const r = R.anonymise(new Uint8Array(b)); const out = Buffer.from(r.bytes); const w = walk(out, commandsStart(out));
      for (const [p, len] of w.widechar) for (let q = p; q < p + len; q += 2) assert.equal(out.readUInt16LE(q), 0x5f, `B#${i}: unblanked WIDECHAR`);
      stats.accepted++; continue;
    }
    throw e;
  }
}
// --- C: option values ---
const VALID_MAPS = ['00maps/alpine assault', '00maps/tournament desert', '1fmaps/a%3Bb%3Dc%25d%5Be%5Df', '00save',
  '00userdata/maps/' + 'alice liddell', '00userdata/maps/sub/QXZCANARY map', '00userdata/maps/Ünïcødé名前'];
const VALID = { US: ['0', '1'], MC: ['0', 'DEADBEEF', '5A1B2C3D'], MS: ['0', '275491', '-1'], SD: ['0', '-1630681163', '4242'],
  C: ['100', '0'], SR: ['0', '1', '4294967295'], SC: ['10000', '0'], O: ['Y', 'N'] };
const KEYS = ['US', 'M', 'MC', 'MS', 'SD', 'C', 'SR', 'SC', 'O', 'S'];
const SLOTS = SKIRMISH_OPTIONS.slice(SKIRMISH_OPTIONS.indexOf(';S=') + 1);
const build = (vals) => KEYS.slice(0, -1).map((k) => `${k}=${vals[k]}`).join(';') + ';' + SLOTS;
const valid = () => Object.fromEntries(KEYS.slice(0, -1).map((k) => [k, k === 'M' ? pick(VALID_MAPS) : pick(VALID[k])]));
// A fake home path, built in two pieces: ci.sh's no-hardcoded-paths gate matches the literal.
const FAKE_HOME = '/ho' + 'me/alice/';
const junk = () => {
  let t = ''; const n = ri(6);
  for (let i = 0; i < n; i++) t += pick([pick(CANARIES), '/', '\\', '%', '%3', '%zz', ':', ',', ' ', '-', '0', 'maps/', 'userdata/maps/',
    'C:\\Users\\alice\\Documents\\', FAKE_HOME, String.fromCharCode(ri(32)), String.fromCharCode(0x7f + ri(0x80)), 'x'.repeat(ri(300))]);
  return t;
};
for (let i = 0; i < ITER; i++) {
  const v = valid();
  // Valid values (including a player's own map, whose name must not survive) are accepted.
  const r = trial(synthReplay({ options: build(v) }), `C-valid#${i}`, { mustAccept: true });
  if (v.M.includes('userdata/maps/')) assert.equal(r.info.map, 'userdata/maps/custom', `C-valid#${i}: custom map renamed`);
  // One value replaced by junk, or the key list damaged: refused, or (if the junk happens to be
  // valid) accepted with every oracle passing.
  const bad = { ...v }; const key = pick(KEYS.slice(0, -1)); bad[key] = rnd() < 0.5 ? junk() : (key === 'M' ? pick(['00', '0', 'zz', '00maps/']) : '') + junk();
  let opts = build(bad);
  const d = ri(6);
  if (d === 1) opts = opts.replace(`${key}=`, `${key}${key}=`);                    // renamed key
  else if (d === 2) opts = `X=${junk()};` + opts;                                   // extra key in front
  else if (d === 3) opts = opts.replace(/^([^;]*;)([^;]*;)/, '$2$1');              // swapped order
  else if (d === 4) opts = opts.replace(`;${key}=`, `;${key}=1;${key}=`);          // duplicate key
  try { trial(synthReplay({ options: opts }), `C-bad#${i} ${key}`); } catch (e) {
    // By policy a shipped map's name ("maps/<name>") is kept: on the web it can only come from a
    // .big archive (the BYO import copies no loose Maps folder), so its author, not the player,
    // named it. A canary that survives there and only there is that policy, not a leak.
    if (!/canary .* survived/.test(e.message)) throw e;
    const r = R.anonymise(new Uint8Array(synthReplay({ options: opts })));
    const where = Buffer.from(r.bytes).toString('latin1').replace(/M=[0-9a-f]{2}maps\/[^;]*;/, 'M=;');
    if (!r.info.map.startsWith('maps/') || canaryIn(Buffer.from(where, 'latin1'))) throw e;
    stats.accepted++; stats.shippedMapNames = (stats.shippedMapNames || 0) + 1;
  }
}
// --- D: the end of the file ---
{
  const base = synthReplay({ options: MP_OPTIONS }); const start = commandsStart(base);
  // A cut at every offset after the header: refused or cut back to the last complete command.
  for (let at = start - 20; at <= base.length; at++) trial(base.subarray(0, at), `D-cut@${at}`, { mustAccept: at >= start });
}
for (let i = 0; i < ITER; i++) {
  const base = Buffer.concat([header(MP_OPTIONS), ...Array.from({ length: ri(10) }, randomCommand)]);
  // Junk (random bytes or a canary) after the last complete command.
  const tail = rnd() < 0.5 ? randBytes(1 + ri(40)) : Buffer.concat([randBytes(ri(14)), Buffer.from(pick(CANARIES), 'utf16le')]);
  const b = Buffer.concat([base, tail]);
  try { trial(b, `D-junk#${i}`); } catch (e) {
    // A canary in junk that happens to parse as non-text arguments is numbers, not text; the
    // WIDECHAR oracle has already passed when the canary oracle runs, so only that may fail here.
    if (!/canary .* survived/.test(e.message)) throw e;
    stats.accepted++;
  }
  // The trailer ints and the local slot: any int is fine; the local slot must be one digit.
  const t = Buffer.from(synthReplay({ options: MP_OPTIONS, localIndex: pick([0, 1, 7, -1, 'x', '10', '', ' 1', '1 ']) }));
  const ts = commandsStart(t) - 16; randBytes(16).copy(t, ts);
  trial(t, `D-trailer#${i}`);
}

console.log(`refusals by reason: ${[...refusals].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => `${v} "${k}"`).join(', ')}`);
console.log(`PASS: dataset anonymiser fuzz (seed ${SEED}) -- ${stats.accepted} accepted (${stats.cut} cut at the last complete command), ${stats.refused} refused, ${stats.checks} output checks, ${stats.shippedMapNames || 0} junk names kept as shipped-map names by policy, 0 crashes, 0 leaks`);
