// SPDX-License-Identifier: GPL-3.0-or-later
// web/dataset-replay.js (the replay anonymiser) on synthetic replays in the engine's byte layout:
// what it changes, what it must leave alone, and that it refuses (throws) rather than upload
// anything it cannot fully parse. The real-engine proof that an anonymised replay still plays
// back with 0 CRC mismatches is dataset-e2e-test.mjs. Usage: node web-runtime/dataset-unit-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { synthReplay, SKIRMISH_OPTIONS, MP_OPTIONS, MP_NAMES } from './dataset/synth-replay.mjs';
import { parseReplay } from './dataset/lib.mjs';
import { readReplayHeader, isAnonymised } from '../relay/src/replay-header.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const ctx = {}; vm.createContext(ctx);
vm.runInContext(readFileSync(join(repo, 'web', 'dataset-replay.js'), 'utf8'), ctx);
const R = ctx.GXDatasetReplay;
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const anon = (buf) => { const r = R.anonymise(new Uint8Array(buf)); return { b: Buffer.from(r.bytes), info: JSON.parse(JSON.stringify(r.info)) }; };
const has = (buf, s) => buf.includes(Buffer.from(Buffer.from(s, 'utf8').toString('latin1'), 'latin1'));

// --- skirmish ---
{
  const raw = synthReplay();
  const { b, info } = anon(raw);
  ok(has(raw, 'Zorblax Quux') && !has(b, 'Zorblax'), 'skirmish: the player name is gone');
  ok(b.toString('latin1').includes('S=HP1,0,8088,TT,0,-1,0,-1,0:CE,1,-1,1,-1:O:X:X:X:X:X:;'), 'skirmish: slot 0 is P1, address 0 stays 0, AI slot untouched');
  eq(info.humans, 1, 'one human'); eq(info.slots[1], { slot: 1, type: 'ai', ai: 'easy', template: -1, color: 1, startPos: 1, team: -1 }, 'AI slot decoded');
  eq(info.map, 'maps/alpine assault', 'map without the content mask');
  // Everything but the slot list, the clock and the beacon text is byte-identical: compare the
  // independent parser's view (lib.mjs) of both files.
  const p0 = parseReplay(raw), p1 = parseReplay(b);
  for (const k of ['startTime', 'endTime', 'frameCount', 'desync', 'quitEarly', 'version', 'versionNumber', 'exeCRC', 'iniCRC', 'localIndex', 'difficulty', 'gameMode', 'rankPoints', 'maxFPS'])
    eq(p1.header[k], p0.header[k], `header field ${k} unchanged`);
  eq(p1.commands.map((c) => [c.frame, c.type, c.player, c.nargs]), p0.commands.map((c) => [c.frame, c.type, c.player, c.nargs]), 'same commands, same order, same argument counts');
  ok(!p1.truncated && info.commands === 4 && !info.truncated, 'command stream parses to the end');
  // Non-text arguments are byte-identical.
  const argBytes = (buf, p, i) => buf.subarray(p.commands[i].argOffset, i + 1 < p.commands.length ? p.commands[i + 1].offset : buf.length);
  ok(argBytes(raw, p0, 2).equals(argBytes(b, p1, 2)), 'non-text arguments unchanged');
  ok(has(raw, 'm\0e\0e\0t\0') && !has(b, 'm\0e\0e\0t\0') && has(b, '_\0_\0_\0'), 'beacon (typed) text blanked in place');
  eq(info.blankedChars, 'meet at 192.168.1.7'.length, 'every typed character blanked, nothing else');
  ok(!has(b, '192.168'), 'no address left in the file');
  // SYSTEMTIME -> UTC of startTime (1765630000 = 2025-12-13 12:46:40 UTC, a Saturday).
  const sys = (buf) => { const o = 28 + ('Last Replay'.length + 1) * 2; return [...Array(8)].map((_, i) => buf.readUInt16LE(o + i * 2)); };
  eq(sys(raw), [2026, 12, 6, 13, 23, 59, 1, 0], 'original clock is the local one');
  eq(sys(b), [2025, 12, 6, 13, 12, 46, 40, 0], 'clock rewritten to UTC from startTime');
  eq(anon(b).b, b, 'anonymising twice changes nothing more (idempotent)');
  const h = readReplayHeader(new Uint8Array(b));
  ok(isAnonymised(h) && !isAnonymised(readReplayHeader(new Uint8Array(raw))), 'the relay\'s independent check agrees: anonymised vs not');
}
// --- fail closed: a partial trailing record (typed text in it never parsed) is cut off ---
{
  const raw = synthReplay();
  const full = anon(raw);
  // Cut inside the beacon command's typed text: the partial record still holds "meet".
  const at = raw.indexOf(Buffer.from('m\0e\0e\0t\0', 'latin1')) + 6;
  ok(at > 6, 'found the typed text to cut inside');
  const { b, info } = anon(raw.subarray(0, at));
  ok(info.truncated === true, 'partial record detected');
  ok(!has(b, 'm\0e\0e\0') && !has(b, 'm\0e\0'), 'no unblanked typed text survives from the partial record');
  ok(info.commands < full.info.commands && b.length < at, 'output ends at the last complete command');
  const re = R.anonymise(new Uint8Array(b));
  ok(!re.info.truncated && re.info.commands === info.commands, 'the kept stream parses cleanly to its end');
}
// --- multiplayer: commas and Unicode in names, shared and distinct addresses ---
{
  const raw = synthReplay({ options: MP_OPTIONS, localIndex: 1 });
  const { b, info } = anon(raw);
  for (const nm of [...MP_NAMES, 'Alice', 'Bob', 'Builder']) ok(has(raw, nm) && !has(b, nm), `multiplayer: "${nm}" is gone`);
  ok(!/C0A8B20[AB]/i.test(b.toString('latin1')), 'multiplayer: real addresses are gone');
  ok(b.toString('latin1').includes('S=HP1,1,8088,TT,1,3,0,-1,0:HP2,2,8088,TT,2,4,1,-1,0:CH,3,5,2,-1:HP4,1,8089,TT,4,6,3,1,0:O:X:X:X:;'),
    'names by slot number; the shared address stays shared (1,2,..,1), so the local-slot lookup still works');
  eq([info.humans, info.localSlot], [3, 1], 'humans and local slot');
  eq(info.slots.map((s) => s.type), ['human', 'human', 'ai', 'human', 'open', 'closed', 'closed', 'closed'], 'slot types');
  ok(info.slots.every((s) => !('name' in s) && !('ip' in s)), 'slot info carries no name or address');
}
// --- fail closed ---
{
  const bad = [
    ['not a replay', Buffer.from('NOTREP' + 'x'.repeat(100))],
    ['too short', Buffer.from('GENREP')],
    ['7 slots', synthReplay({ options: SKIRMISH_OPTIONS.replace('O:X:X:X:X:X:;', 'O:X:X:X:X:;') })],
    ['a name with ":" (slot list ambiguous)', synthReplay({ options: SKIRMISH_OPTIONS.replace('Zorblax Quux', 'Zor:blax') })],
    ['human slot missing fields', synthReplay({ options: SKIRMISH_OPTIONS.replace(',0,8088,TT,0,-1,0,-1,0:', ',0,8088:') })],
    ['bad address', synthReplay({ options: SKIRMISH_OPTIONS.replace(',0,8088,', ',zz,8088,') })],
    ['no slot list', synthReplay({ options: 'M=00maps/x;SD=1;' })],
    ['unknown slot type', synthReplay({ options: SKIRMISH_OPTIONS.replace(':O:', ':Q:') })],
    ['bad local slot', synthReplay({ localIndex: 'x' })],
  ];
  for (const [name, buf] of bad) assert.throws(() => R.anonymise(new Uint8Array(buf)), /replay:/, `refuses: ${name}`), n++;
  const t = synthReplay(); const cut = t.subarray(0, 100);
  assert.throws(() => R.anonymise(new Uint8Array(cut)), /replay:/, 'refuses a truncated header'); n++;
  // An unknown argument type in the command stream is refused (it could hide text).
  const p = parseReplay(t); const u = Buffer.from(t); u[p.commands[0].offset + 13] = 42;
  assert.throws(() => R.anonymise(new Uint8Array(u)), /unknown argument type/, 'refuses an unknown argument type'); n++;
}
// --- sabotage: the checks above would notice a no-op anonymiser ---
{
  const raw = synthReplay({ options: MP_OPTIONS });
  ok(MP_NAMES.some((nm) => has(raw, nm)), 'sabotage: an identity "anonymiser" would leave names the checks look for');
  ok(!isAnonymised(readReplayHeader(new Uint8Array(raw))), 'sabotage: ...and the relay would refuse it');
}
console.log(`PASS: dataset anonymiser -- ${n} checks`);
