// SPDX-License-Identifier: GPL-3.0-or-later
// Seeded fuzz test of the dataset relay Worker (relay/src/worker.mjs), in-process with the in-memory
// R2 stand-in, like worker-test.mjs. Every request gets one of the Worker's deliberate answers
// (201/204/400/403/404/405/409/411/413/415/422/429), never 500 (the Worker turns any exception into
// 500, so a 500 here is a crash), and whatever was stored must hold up when read back:
//   - every key has the exact layout scripts/dataset-pull.sh accepts;
//   - a stored replay gunzips, its header reads, isAnonymised accepts it, and no planted canary is
//     in its header; its stored sidecar passes checkSidecar, carries no canary, and its map equals
//     the replay header's map, and its replayBytes/replaySha256 are the stored replay's;
//   - a stored snapshot passes checkSnapshotEnvelope, a stored error passes checkErrorEnvelope;
//   - a stored sidecar's result (when present) re-validates through checkSidecar, and is absent when
//     the result stream was off;
//   - nothing is stored for a request that was not answered 201.
// Families: S sidecar fields, R replay bytes (header edits, gzip damage), H the HTTP envelope
// (method, path, origin, headers, multipart shape), N snapshot envelopes, E error envelopes, C STREAM_CONFIG variants
// (garbage, switches, budgets) with /v1/config GETs: never 500, an off or spent stream never stores,
// and the config body never leaks dailyBudget/enabled.
// Usage: node relay/test/relay-fuzz-test.mjs   env: SEED (1), ITER (1500 per family)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle, _resetLimiter } from '../src/worker.mjs';
import { checkSidecar, checkSnapshotEnvelope, checkErrorEnvelope } from '../src/schema.mjs';
import { readReplayHeader, isAnonymised } from '../src/replay-header.mjs';
import { R2Stub } from '../r2-stub.mjs';
import { BudgetNamespaceStub } from '../budget-stub.mjs';
import { synthReplay, SKIRMISH_OPTIONS, MP_OPTIONS } from '../../web-runtime/dataset/synth-replay.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ctx = {}; vm.createContext(ctx);
vm.runInContext(readFileSync(join(repo, 'web', 'dataset-replay.js'), 'utf8'), ctx);
const anonymise = (buf) => { const r = ctx.GXDatasetReplay.anonymise(new Uint8Array(buf)); return { bytes: Buffer.from(r.bytes), info: r.info }; };

const SEED = Number(process.env.SEED || 1);
const ITER = Number(process.env.ITER || 1500);
let s = SEED >>> 0;
const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const ri = (n) => Math.floor(rnd() * n);
const pick = (a) => a[ri(a.length)];
const hex = (n) => Array.from({ length: n }, () => '0123456789abcdef'[ri(16)]).join('');

const ORIGIN = 'https://generals.fadilabib.com';
const CANARIES = ['QXZCANARY', 'Alice Liddell', 'ALICE-HOME-PC', '192.168.77.7'];
const canaryIn = (buf) => CANARIES.find((c) => [Buffer.from(c, 'latin1'), Buffer.from(c, 'utf16le')].some((n) => buf.includes(n)));
const KEY = /^v1\/(replays|snapshots|errors)\/\d{4}\/\d{2}\/\d{2}\/[A-Za-z0-9_-][A-Za-z0-9._-]*\/[0-9a-f]{32}\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.(rep\.gz|json)$/;
const ANSWERS = new Set([200, 201, 204, 400, 403, 404, 405, 409, 411, 413, 415, 422, 429]);
const BUILD = { game: '68bd801', engine: 'f44cb21', dx8wasm: '1a2b3c4', date: '2026-12-13' };
const T0 = Date.UTC(2026, 11, 13, 10, 0, 0), T_END = Date.UTC(2100, 0, 1);
let NOW = T0;

const COUNT = () => pick([0, 1, ri(500), ri(1e7), 1e7]);
function resultFor(slots) {
  const occ = slots.filter((x) => x.type === 'human' || x.type === 'ai').map((x) => x.slot);
  return { slots: occ.slice(0, 1 + ri(occ.length)).map((slot) => ({ slot, outcome: pick(['won', 'lost', 'none']), unitsBuilt: COUNT(), unitsLost: COUNT(),
    unitsDestroyed: COUNT(), buildingsBuilt: COUNT(), buildingsLost: COUNT(), buildingsDestroyed: COUNT(), moneyEarned: COUNT(), moneySpent: COUNT() })) };
}
function sidecarFor(anon) {
  const i = anon.info;
  const sc = { formatVersion: 2, session: hex(32), matchId: hex(32), gameKey: hex(32), build: { ...BUILD }, map: i.map, slots: i.slots,
    humans: i.humans, localSlot: i.localSlot, frames: i.frames, desync: i.desync, quitEarly: i.quitEarly, gameMode: i.gameMode,
    difficulty: i.difficulty, commands: i.commands, replayBytes: anon.bytes.length,
    replaySha256: createHash('sha256').update(anon.bytes).digest('hex'), browser: { family: 'Google Chrome', version: '143' } };
  if (rnd() < 0.6) sc.result = resultFor(sc.slots);
  return sc;
}
async function multipart(fields, { origin = ORIGIN, path = '/v1/replay', method = 'POST', ctype = null, length = 'exact' } = {}) {
  const fd = new FormData();
  for (const [k, v] of fields) fd.append(k, v instanceof Uint8Array ? new Blob([v], { type: 'application/gzip' }) : v, ...(v instanceof Uint8Array ? ['replay.rep.gz'] : []));
  const probe = new Request('http://x/', { method: 'POST', body: fd });
  const body = await probe.arrayBuffer();
  const headers = { 'Content-Type': ctype ?? probe.headers.get('Content-Type') };
  if (length === 'exact') headers['Content-Length'] = String(body.byteLength);
  else if (length !== null) headers['Content-Length'] = String(length);
  if (origin !== null) headers.Origin = origin;
  return new Request('https://relay.example' + path, { method, headers, body: method === 'GET' || method === 'HEAD' ? undefined : body });
}
const randValue = (d = 0) => pick([
  () => pick(CANARIES), () => '', () => 'x'.repeat(ri(400)), () => ri(1e6) - 5e5, () => 1e308 * 10, () => -0, () => 1.5,
  () => null, () => true, () => [], () => ({}), () => hex(32), () => hex(7), () => '../../etc', () => '\u0000‮',
  () => (d < 3 ? [randValue(d + 1), randValue(d + 1)] : 0), () => (d < 3 ? { [pick(['a', '__proto__', 'constructor', 'x y'])]: randValue(d + 1) } : 1),
])();

// The map a stored replay's header names (the M= value without the content mask).
const headerMap = (opts) => { const m = /(?:^|;)M=[0-9a-f]{2}([^;]*);/.exec(opts); return m ? m[1] : null; };

const stats = { requests: 0, stored: 0, byStatus: {} };
async function send(req, label, { expectStored = null, streamConfig, budget = true, json = null, resultOff = false } = {}) {
  _resetLimiter();
  const r2 = new R2Stub();
  const env = { DATASET: r2, ALLOWED_ORIGINS: ORIGIN };
  if (budget) env.BUDGET = new BudgetNamespaceStub();
  if (streamConfig !== undefined) env.STREAM_CONFIG = streamConfig;
  // Wrap: a long run used to walk past the year 2286, where the relay rightly refuses `t` (400).
  NOW += 3600 * 1000 * (1 + ri(30));
  if (NOW > T_END) NOW = T0;
  const res = await handle(req, env, NOW);
  stats.requests++; stats.byStatus[res.status] = (stats.byStatus[res.status] || 0) + 1;
  assert.ok(ANSWERS.has(res.status), `${label}: status ${res.status} (500 = the Worker threw)`);
  if (json) json.body = await res.clone().text();
  const keys = r2.keys();
  if (res.status !== 201) assert.equal(keys.length, 0, `${label}: stored ${keys.length} object(s) on a ${res.status}`);
  if (expectStored !== null && res.status === 201) assert.ok(expectStored, `${label}: stored something that should have been refused`);
  for (const k of keys) {
    assert.match(k, KEY, `${label}: key ${k}`);
    const body = Buffer.from(await (await r2.get(k)).arrayBuffer());
    if (k.endsWith('.rep.gz')) {
      const raw = gunzipSync(body); const h = readReplayHeader(new Uint8Array(raw));
      assert.ok(isAnonymised(h), `${label}: stored replay is not anonymised`);
      const leaked = canaryIn(raw.subarray(0, 4096));
      assert.ok(!leaked, `${label}: canary ${leaked} stored in a replay header`);
      const side = JSON.parse(await (await r2.get(k.replace(/\.rep\.gz$/, '.json'))).text());
      const { received, ...sc } = side; checkSidecar(sc);
      if (resultOff) assert.ok(!('result' in sc), `${label}: result stored although the result stream is off`);
      assert.ok(!canaryIn(Buffer.from(JSON.stringify(sc))), `${label}: canary stored in a sidecar: ${JSON.stringify(sc).match(/"[a-zA-Z]+":"[^"]*(QXZCANARY|Alice Liddell|ALICE-HOME-PC|192.168.77.7)[^"]*"/)?.[0]}`);
      assert.equal(sc.map, headerMap(h.gameOptions), `${label}: sidecar map ${JSON.stringify(sc.map)} is not the replay's map`);
      assert.equal(sc.replayBytes, raw.length, `${label}: sidecar replayBytes is not the stored replay's size`);
      assert.equal(sc.replaySha256, createHash('sha256').update(raw).digest('hex'), `${label}: sidecar replaySha256 is not the stored replay's`);
    } else if (k.includes('/snapshots/')) {
      const { received, ...e } = JSON.parse(body.toString()); checkSnapshotEnvelope(e);
    } else if (k.includes('/errors/')) {
      const { received, ...e } = JSON.parse(body.toString()); checkErrorEnvelope(e);
    }
    stats.stored++;
  }
  return res.status;
}

// A valid upload, to mutate.
function valid() {
  const anon = anonymise(synthReplay({ options: rnd() < 0.5 ? SKIRMISH_OPTIONS : MP_OPTIONS, localIndex: ri(2) }));
  return { anon, gz: new Uint8Array(gzipSync(anon.bytes)), sc: sidecarFor(anon) };
}
{ const v = valid(); assert.equal(await send(await multipart([['sidecar', JSON.stringify({ ...v.sc, frames: v.sc.frames + 1 })], ['replay', v.gz]]), 'mismatch'), 400, 'a sidecar that does not match its replay is refused'); }
{ const v = valid(); assert.equal(await send(await multipart([['sidecar', JSON.stringify(v.sc)], ['replay', v.gz]]), 'baseline'), 201, 'baseline upload stored'); }

// --- S: one sidecar field replaced (or added, or the JSON text itself damaged) ---
for (let i = 0; i < ITER; i++) {
  const v = valid(); const sc = structuredClone(v.sc); let text;
  const op = ri(5);
  if (op === 0) { const k = pick(Object.keys(sc)); sc[k] = randValue(); }
  else if (op === 1) { const sl = pick(sc.slots); sl[pick(['type', 'ai', 'color', 'name', 'ip', 'slot'])] = randValue(); }
  else if (op === 2) sc[pick(['name', 'ip', 'host', '__proto__', 'extra'])] = randValue();
  else if (op === 3) sc.map = pick([`userdata/maps/${pick(CANARIES)}`, `maps/${pick(CANARIES)}`, 'userdata/maps/custom', 'save', randValue()]);
  else sc.browser = { family: pick(CANARIES.concat(['Firefox'])), version: pick(['143', '1e3', '99999', ''])} ;
  text = JSON.stringify(sc);
  if (rnd() < 0.1) { const at = ri(text.length); text = text.slice(0, at) + pick(['"', '}', '\\u0000', ',', '__proto__']) + text.slice(at); }
  await send(await multipart([['sidecar', text], ['replay', v.gz]]), `S#${i}`);
}
// --- R: the replay (header edited before gzip, or the gzip bytes damaged) ---
for (let i = 0; i < ITER; i++) {
  const v = valid(); let raw = Buffer.from(v.anon.bytes); let gz;
  const op = ri(4);
  if (op === 0) {        // a real name back in a slot (a page that skipped the anonymiser)
    const t = raw.toString('latin1').replace(/HP(\d)/, `H${pick(CANARIES)}`); raw = Buffer.from(t, 'latin1'); gz = gzipSync(raw);
  } else if (op === 1) { // an option value changed in place, same length or not
    const t = raw.toString('latin1').replace(pick([/M=00[^;]*/, /SD=[^;]*/, /O=[YN]/, /MC=[^;]*/]), (x) => x.slice(0, x.indexOf('=') + 1) + pick([pick(CANARIES), 'userdata/maps/' + pick(CANARIES), '00maps/x', '1', '']));
    raw = Buffer.from(t, 'latin1'); gz = gzipSync(raw);
  } else if (op === 2) { // random header byte flips
    for (let k = 0; k < 1 + ri(6); k++) raw[ri(Math.min(raw.length, 600))] = ri(256); gz = gzipSync(raw);
  } else {               // damaged or truncated gzip, or not gzip at all
    gz = Buffer.from(v.gz); const m = ri(3);
    if (m === 0) for (let k = 0; k < 1 + ri(8); k++) gz[ri(gz.length)] = ri(256);
    else if (m === 1) gz = gz.subarray(0, ri(gz.length));
    else gz = Buffer.from(raw);
  }
  // The sidecar is re-derived where it can be, so the header check, not the sidecar mismatch, is hit.
  await send(await multipart([['sidecar', JSON.stringify(v.sc)], ['replay', new Uint8Array(gz)]]), `R#${i}`);
}
// --- H: the HTTP envelope ---
for (let i = 0; i < ITER; i++) {
  const v = valid(); const sc = JSON.stringify(v.sc);
  const fields = pick([[['sidecar', sc], ['replay', v.gz]], [['replay', v.gz]], [['sidecar', sc]], [['sidecar', sc], ['replay', v.gz], ['x', 'y']],
    [['sidecar', sc], ['sidecar', sc]], [['replay', sc], ['sidecar', v.gz]], [['sidecar', 'x'.repeat(70000)], ['replay', v.gz]]]);
  const opt = { origin: pick([ORIGIN, ORIGIN, null, 'https://evil.example', 'null', ORIGIN + '/', 'http://generals.fadilabib.com']),
    path: pick(['/v1/replay', '/v1/replay', '/v1/snapshot', '/v1/config', '/v1/replay/', '/', '/v1/../v1/replay', '/V1/REPLAY']),
    method: pick(['POST', 'POST', 'PUT', 'OPTIONS', 'GET', 'DELETE']),
    ctype: pick([null, null, 'text/plain', 'application/json', 'multipart/form-data', 'multipart/form-data; boundary=x']),
    length: pick(['exact', 'exact', null, 0, 99999999, 'abc', -1]) };
  await send(await multipart(fields, opt), `H#${i}`);
}
// --- N: snapshot envelopes ---
for (let i = 0; i < ITER; i++) {
  const e = { formatVersion: 2, session: hex(32), build: { ...BUILD }, browser: { family: 'Firefox', version: '140' }, t: NOW, snapshot: { verdict: 'x', clicks: { page: 1 } } };
  const op = ri(4);
  if (op === 0) e[pick(Object.keys(e).concat(['extra']))] = randValue();
  else if (op === 1) { let o = e.snapshot; for (let d = 0; d < ri(12); d++) o = o[`k${d}`] = {}; o.v = randValue(); }
  else if (op === 2) e.snapshot = Object.fromEntries(Array.from({ length: ri(30) }, (_, k) => [pick([`k${k}`, 'bad key\n', '', 'x'.repeat(70)]), randValue()]));
  let text = JSON.stringify(e);
  if (op === 3) { const at = ri(text.length); text = text.slice(0, at) + pick(['"', '{', 'NaN', '1e999']) + text.slice(at); }
  const headers = { 'Content-Type': pick(['text/plain;charset=UTF-8', 'text/plain', 'application/json']), 'Content-Length': String(Buffer.byteLength(text)), Origin: ORIGIN };
  await send(new Request('https://relay.example/v1/snapshot', { method: 'POST', headers, body: text }), `N#${i}`);
}

// --- E: error envelopes ---
const ERR_KINDS = ['uncaught error', 'unhandled rejection', 'engine abort', 'engine error line', 'webgl context lost'];
for (let i = 0; i < ITER; i++) {
  const e = { formatVersion: 2, session: hex(32), build: { ...BUILD }, browser: { family: 'Firefox', version: '140' }, t: NOW, matchId: rnd() < 0.5 ? hex(32) : null,
    frame: rnd() < 0.5 ? ri(1e6) : null, kind: pick(ERR_KINDS), msg: 'x'.repeat(ri(401)), loc: 'a.js:1:2', stack: 'y'.repeat(ri(1201)), n: 1 + ri(1000) };
  const op = ri(4);
  if (op === 0) e[pick(Object.keys(e).concat(['extra', '__proto__']))] = randValue();
  else if (op === 1) e[pick(['msg', 'loc', 'stack'])] = pick(['x'.repeat(ri(1500)), randValue()]);
  else if (op === 2) e[pick(['frame', 'n', 'kind', 'matchId', 't'])] = pick([-1, 1e8 + 1, 0, 1001, 'bogus', hex(32), null, 1e308 * 10, 1.5]);
  let text = JSON.stringify(e);
  if (op === 3) { const at = ri(text.length); text = text.slice(0, at) + pick(['"', '{', 'NaN', '1e999']) + text.slice(at); }
  const headers = { 'Content-Type': pick(['text/plain;charset=UTF-8', 'text/plain', 'application/json']), 'Content-Length': String(Buffer.byteLength(text)), Origin: ORIGIN };
  await send(new Request('https://relay.example/v1/error', { method: 'POST', headers, body: text }), `E#${i}`);
}

// --- C: STREAM_CONFIG variants and /v1/config GETs ---
const CFG_STREAMS = ['errors', 'watchdog', 'replays', 'result'];
const randCfg = () => {
  if (rnd() < 0.25) return pick(['{', '', 'null', '[]', '{"replays":', 'x'.repeat(ri(50)), undefined]);
  const o = {};
  for (const n of CFG_STREAMS.concat(rnd() < 0.2 ? ['bogus', '__proto__'] : [])) if (rnd() < 0.6) {
    const s = {}; for (const k of ['enabled', 'mode', 'sample', 'dailyBudget', 'maxPerTab', 'minFrames', 'modes', 'evil']) if (rnd() < 0.4) s[k] = randValue();
    if (rnd() < 0.3) s.mode = pick(['off', 'optin', 'on']);
    if (rnd() < 0.2) s.enabled = false;
    if (rnd() < 0.2) s.dailyBudget = pick([0, 1, 2]);
    o[n] = rnd() < 0.1 ? randValue() : s;
  }
  return JSON.stringify(o);
};
const streamIsOff = (cfgText, name) => {
  let j; try { j = JSON.parse(cfgText); } catch { return false; }
  const s = j && typeof j === 'object' ? j[name] : null;
  return !!s && typeof s === 'object' && (s.enabled === false || s.mode === 'off');
};
for (let i = 0; i < ITER; i++) {
  const cfg = randCfg(); const op = ri(4);
  if (op === 0) {            // config GET from any origin: always 200, no budget/enabled keys, only known streams
    const holder = {};
    const req = new Request('https://relay.example/v1/config', { method: 'GET', headers: pick([{ Origin: ORIGIN }, { Origin: 'https://evil.example' }, {}]) });
    assert.equal(await send(req, `C-get#${i}`, { streamConfig: cfg, json: holder, budget: rnd() < 0.8 }), 200, `C-get#${i}: config GET must answer 200 (cfg ${cfg})`);
    const body = JSON.parse(holder.body);
    assert.deepEqual(Object.keys(body.streams), CFG_STREAMS, `C-get#${i}: stream list`);
    assert.ok(!/dailyBudget|"enabled"/.test(holder.body), `C-get#${i}: body leaks a budget/enabled key`);
    for (const n of CFG_STREAMS) {
      assert.ok(['off', 'optin', 'on'].includes(body.streams[n].mode) && body.streams[n].sample >= 0 && body.streams[n].sample <= 1, `C-get#${i}: ${n} ${JSON.stringify(body.streams[n])}`);
      if (streamIsOff(cfg, n)) assert.equal(body.streams[n].mode, 'off', `C-get#${i}: ${n} switched off but served ${body.streams[n].mode}`);
    }
  } else if (op === 1) {     // a snapshot under that config: an off stream answers 403 and never stores
    const e = { formatVersion: 2, session: hex(32), build: { ...BUILD }, browser: { family: 'Firefox', version: '140' }, t: NOW, snapshot: { verdict: 'x', clicks: { page: 1 } } };
    const text = JSON.stringify(e);
    const st = await send(new Request('https://relay.example/v1/snapshot', { method: 'POST', headers: { 'Content-Type': 'text/plain', 'Content-Length': String(text.length), Origin: ORIGIN }, body: text }), `C-snap#${i}`, { streamConfig: cfg });
    if (streamIsOff(cfg, 'watchdog')) assert.equal(st, 403, `C-snap#${i}: off watchdog stream must answer 403 (cfg ${cfg})`);
  } else if (op === 2) {     // an error report under that config
    const e = { formatVersion: 2, session: hex(32), build: { ...BUILD }, browser: { family: 'Firefox', version: '140' }, t: NOW, matchId: null, frame: null, kind: 'engine abort', msg: 'm', loc: '', stack: '', n: 1 };
    const text = JSON.stringify(e);
    const st = await send(new Request('https://relay.example/v1/error', { method: 'POST', headers: { 'Content-Type': 'text/plain', 'Content-Length': String(text.length), Origin: ORIGIN }, body: text }), `C-err#${i}`, { streamConfig: cfg });
    if (streamIsOff(cfg, 'errors')) assert.equal(st, 403, `C-err#${i}: off errors stream must answer 403 (cfg ${cfg})`);
  } else {                   // a replay under that config
    const v = valid();
    const st = await send(await multipart([['sidecar', JSON.stringify(v.sc)], ['replay', v.gz]]), `C-rep#${i}`, { streamConfig: cfg, resultOff: streamIsOff(cfg, 'result') });
    if (streamIsOff(cfg, 'replays')) assert.equal(st, 403, `C-rep#${i}: off replays stream must answer 403 (cfg ${cfg})`);
  }
}

console.log(`status counts: ${Object.entries(stats.byStatus).map(([k, v]) => `${k}:${v}`).join(' ')}`);
console.log(`PASS: relay fuzz (seed ${SEED}) -- ${stats.requests} requests, ${stats.stored} stored objects checked, 0 crashes (500), 0 leaks`);
