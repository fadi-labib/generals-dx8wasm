// SPDX-License-Identifier: GPL-3.0-or-later
// Unit tests for the dataset relay Worker (relay/src/worker.mjs), with no Cloudflare account and no
// network: the Worker's own fetch handler is called with fetch Requests and an in-memory R2
// stand-in (relay/r2-stub.mjs). Covers the happy paths, the exact key layout that
// scripts/dataset-pull.sh depends on, write-once storage, and every rejection the Worker makes.
// Usage: node relay/test/worker-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle, _resetLimiter } from '../src/worker.mjs';
import { LIMITS, checkSidecar, SchemaError } from '../src/schema.mjs';
import { R2Stub } from '../r2-stub.mjs';
import { BudgetNamespaceStub } from '../budget-stub.mjs';
import { parseRelayConfig } from '../src/config.mjs';
import { synthReplay, MP_OPTIONS } from '../../web-runtime/dataset/synth-replay.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const ORIGIN = 'https://generals.fadilabib.com';
const NOW = Date.UTC(2026, 11, 13, 10, 20, 30, 456);
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); checks++; };

// The page's own anonymiser, loaded the way the browser loads it.
const ctx = {}; vm.createContext(ctx);
vm.runInContext(readFileSync(join(repo, 'web', 'dataset-replay.js'), 'utf8'), ctx);
const anonymise = (buf) => { const r = ctx.GXDatasetReplay.anonymise(new Uint8Array(buf)); return { bytes: Buffer.from(r.bytes), info: r.info }; };

const SESSION = 'a'.repeat(32), MATCH = '0123456789abcdef0123456789abcdef';
const BUILD = { game: '68bd801', engine: 'f44cb21', dx8wasm: '1a2b3c4', date: '2026-12-13' };
function sidecarFor(anon, over = {}) {
  const i = anon.info;
  return { formatVersion: 2, session: SESSION, matchId: MATCH, gameKey: 'f'.repeat(32), build: BUILD, map: i.map, slots: i.slots,
    humans: i.humans, localSlot: i.localSlot, frames: i.frames, desync: i.desync, quitEarly: i.quitEarly, gameMode: i.gameMode,
    difficulty: i.difficulty, commands: i.commands, replayBytes: anon.bytes.length,
    replaySha256: createHash('sha256').update(anon.bytes).digest('hex'), browser: { family: 'Google Chrome', version: '143' }, ...over };
}
function replayRequest({ gz, sidecar, origin = ORIGIN, extra = null, path = '/v1/replay', sidecarText = null, noLength = false }) {
  const fd = new FormData();
  fd.append('sidecar', sidecarText ?? JSON.stringify(sidecar));
  if (gz) fd.append('replay', new Blob([gz], { type: 'application/gzip' }), 'replay.rep.gz');
  if (extra) fd.append(extra[0], extra[1]);
  const probe = new Request('http://x/', { method: 'POST', body: fd });
  return probe.arrayBuffer().then((body) => {
    const headers = { 'Content-Type': probe.headers.get('Content-Type') };
    if (!noLength) headers['Content-Length'] = String(body.byteLength);
    if (origin) headers.Origin = origin;
    return new Request('https://relay.example' + path, { method: 'POST', headers, body });
  });
}
function snapshotRequest(env, { origin = ORIGIN, type = 'text/plain;charset=UTF-8', text = null } = {}) {
  const body = text ?? JSON.stringify(env);
  const headers = { 'Content-Type': type, 'Content-Length': String(Buffer.byteLength(body)) };
  if (origin) headers.Origin = origin;
  return new Request('https://relay.example/v1/snapshot', { method: 'POST', headers, body });
}
const snapEnv = (over = {}) => ({ formatVersion: 2, session: SESSION, build: BUILD, browser: { family: 'Firefox', version: '140' },
  t: NOW - 5, snapshot: { verdict: 'clicks reach the page but not SDL', clicks: { page: 3, sdl: 0 }, engine: { 'logic.paused': 0 } }, ...over });
const fresh = () => { _resetLimiter(); const r2 = new R2Stub(); return { r2, env: { DATASET: r2, ALLOWED_ORIGINS: ORIGIN } }; };

// ---------------------------------------------------------------- happy path: replay
{
  const { r2, env } = fresh();
  const anon = anonymise(synthReplay());
  const gz = gzipSync(anon.bytes);
  const res = await handle(await replayRequest({ gz, sidecar: sidecarFor(anon) }), env, NOW);
  eq(res.status, 201, 'a valid replay is stored (201)');
  eq(res.headers.get('Access-Control-Allow-Origin'), ORIGIN, 'CORS header names the site origin');
  const base = `v1/replays/2026/12/13/68bd801/${SESSION}/${MATCH}`;
  eq(r2.keys(), [`${base}.json`, `${base}.rep.gz`], 'exact replay key layout (.rep.gz + .json)');
  const SEG = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
  ok(r2.keys().every((k) => k.split('/').every((s) => SEG.test(s))), 'every key segment is in [A-Za-z0-9._-] and does not start with "."');
  ok(r2.keys().every((k) => /^v1\/(replays|snapshots|errors)\/2026\/12\/[0-3][0-9]\/[A-Za-z0-9_-][A-Za-z0-9._-]*\/[A-Za-z0-9_-][A-Za-z0-9._-]*\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.(rep\.gz|json)$/.test(k)),
    'keys match scripts/dataset-pull.sh\'s accepted shape');
  const stored = (await r2.get(`${base}.rep.gz`));
  eq(Buffer.from(gunzipSync(Buffer.from(await stored.arrayBuffer()))), anon.bytes, 'stored replay = the uploaded anonymised bytes');
  const side = JSON.parse(await (await r2.get(`${base}.json`)).text());
  eq(side.session, SESSION, 'sidecar stored'); ok(/^2026-12-13T10:20:30\.000Z$/.test(side.received), 'relay adds only a second-precision receive time');

  // WRITE-ONCE: the same session + matchId again, with DIFFERENT bytes, must not change anything.
  const before = Buffer.from(await (await r2.get(`${base}.rep.gz`)).arrayBuffer());
  const anon2 = anonymise(synthReplay({ beacon: 'different' }));
  const res2 = await handle(await replayRequest({ gz: gzipSync(anon2.bytes), sidecar: sidecarFor(anon2) }), env, NOW + 1000);
  eq(res2.status, 409, 'second POST with the same session+matchId -> 409');
  eq(Buffer.from(await (await r2.get(`${base}.rep.gz`)).arrayBuffer()), before, 'stored bytes unchanged after the second POST');
  eq(r2.keys().length, 2, 'no extra object written');
  ok(r2.rejectedPuts >= 1, 'the refusal came from the conditional put');
}
// Orphan repair: the sidecar put fails after the replay put succeeded (client sees 500); the retry
// with the same bytes must complete the pair, and a retry with different bytes must not.
{
  const { r2, env } = fresh();
  const anon = anonymise(synthReplay());
  const gz = gzipSync(anon.bytes);
  const base = `v1/replays/2026/12/13/68bd801/${SESSION}/${MATCH}`;
  const realPut = r2.put.bind(r2); let failNext = true;
  r2.put = async (k, v, o) => { if (failNext && k.endsWith('.json')) { failNext = false; throw new Error('injected R2 failure'); } return realPut(k, v, o); };
  const res1 = await handle(await replayRequest({ gz, sidecar: sidecarFor(anon) }), env, NOW);
  eq(res1.status, 500, 'sidecar put failure -> 500');
  eq(r2.keys(), [`${base}.rep.gz`], 'orphan: replay stored, no sidecar');
  // A different body for the same key must NOT get a sidecar attached to the stored replay.
  const anon2 = anonymise(synthReplay({ beacon: 'different' }));
  const resBad = await handle(await replayRequest({ gz: gzipSync(anon2.bytes), sidecar: sidecarFor(anon2) }), env, NOW + 500);
  eq(resBad.status, 409, 'retry with a different replay body -> 409');
  eq(r2.keys(), [`${base}.rep.gz`], '...and no sidecar is written');
  // The honest retry completes the pair.
  const res2 = await handle(await replayRequest({ gz, sidecar: sidecarFor(anon) }), env, NOW + 1000);
  eq(res2.status, 201, 'retry with the same body completes the pair (201)');
  eq(r2.keys(), [`${base}.json`, `${base}.rep.gz`], 'pair complete after retry');
  const storedRep = Buffer.from(await (await r2.get(`${base}.rep.gz`)).arrayBuffer());
  eq(storedRep, Buffer.from(gz), 'replay bytes untouched by the repair');
  const sideBefore = await (await r2.get(`${base}.json`)).text();
  // Both objects exist now: a further retry is 409 and changes nothing.
  const res3 = await handle(await replayRequest({ gz, sidecar: sidecarFor(anon) }), env, NOW + 2000);
  eq(res3.status, 409, 'complete pair -> 409');
  eq(await (await r2.get(`${base}.json`)).text(), sideBefore, 'sidecar not overwritten');
}
// Multiplayer replay with names, addresses, commas and Unicode: anonymised by the page, accepted.
{
  const { r2, env } = fresh();
  const raw = synthReplay({ options: MP_OPTIONS, localIndex: 1 });
  const anon = anonymise(raw);
  const res = await handle(await replayRequest({ gz: gzipSync(anon.bytes), sidecar: sidecarFor(anon) }), env, NOW);
  eq(res.status, 201, 'anonymised multiplayer replay stored');
  // ...and the raw one is refused: the relay checks anonymisation itself.
  const { env: env2, r2: r2b } = fresh();
  const rawSide = sidecarFor(anon, { replayBytes: raw.length });
  const res2 = await handle(await replayRequest({ gz: gzipSync(raw), sidecar: rawSide }), env2, NOW);
  eq(res2.status, 422, 'a replay that still holds player names is refused (422)');
  eq(r2b.keys().length, 0, '...and nothing is stored');
}

// ---------------------------------------------------------------- replay rejections
{
  const anon = anonymise(synthReplay());
  const gz = gzipSync(anon.bytes);
  const sc = sidecarFor(anon);
  const cases = [
    ['no Origin', await replayRequest({ gz, sidecar: sc, origin: null }), 403],
    ['foreign Origin', await replayRequest({ gz, sidecar: sc, origin: 'https://evil.example' }), 403],
    ['lookalike Origin', await replayRequest({ gz, sidecar: sc, origin: ORIGIN + '.evil.example' }), 403],
    ['GET', new Request('https://relay.example/v1/replay', { headers: { Origin: ORIGIN } }), 405],
    ['unknown path', new Request('https://relay.example/v1/batch', { method: 'POST', headers: { Origin: ORIGIN } }), 404],
    ['JSON content type', new Request('https://relay.example/v1/replay', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'Content-Length': '2' }, body: '{}' }), 415],
    ['no Content-Length', await replayRequest({ gz, sidecar: sc, noLength: true }), 411],
    ['over-size Content-Length', new Request('https://relay.example/v1/replay', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'multipart/form-data; boundary=x', 'Content-Length': String(LIMITS.replayRequestBytes + 1) }, body: 'x' }), 413],
    ['gzip over 2 MB', await replayRequest({ gz: Buffer.concat([gz, Buffer.alloc(LIMITS.replayGzBytes)]), sidecar: sc }), 413],
    ['missing replay part', await replayRequest({ gz: null, sidecar: sc }), 400],
    ['extra form field', await replayRequest({ gz, sidecar: sc, extra: ['chat', 'hello'] }), 400],
    ['sidecar not JSON', await replayRequest({ gz, sidecarText: '{nope' }), 400],
    ['sidecar extra key (free text)', await replayRequest({ gz, sidecar: { ...sc, playerName: 'Zorblax' } }), 400],
    ['sidecar bad session', await replayRequest({ gz, sidecar: { ...sc, session: 'XYZ' } }), 400],
    ['sidecar path-like session', await replayRequest({ gz, sidecar: { ...sc, session: '../../../../etc/passwd'.padEnd(32, 'a') } }), 400],
    ['sidecar bad matchId', await replayRequest({ gz, sidecar: { ...sc, matchId: '.hidden'.padEnd(32, '0') } }), 400],
    ['sidecar bad build', await replayRequest({ gz, sidecar: { ...sc, build: { ...BUILD, game: '../x' } } }), 400],
    ['sidecar wrong formatVersion', await replayRequest({ gz, sidecar: { ...sc, formatVersion: 1 } }), 400],
    ['sidecar slot with a name', await replayRequest({ gz, sidecar: { ...sc, slots: sc.slots.map((s, i) => (i === 0 ? { ...s, name: 'Zorblax' } : s)) } }), 400],
    ['sidecar map with control chars', await replayRequest({ gz, sidecar: { ...sc, map: 'a\nb' } }), 400],
    ['sidecar frames mismatch header', await replayRequest({ gz, sidecar: { ...sc, frames: sc.frames + 1 } }), 400],
    ['sidecar sha256 of another file', await replayRequest({ gz, sidecar: { ...sc, replaySha256: 'f'.repeat(64) } }), 400],
    ['sidecar replayBytes too small', await replayRequest({ gz, sidecar: { ...sc, replayBytes: sc.replayBytes - 1 } }), 400],
    ['sidecar replayBytes too large', await replayRequest({ gz, sidecar: { ...sc, replayBytes: sc.replayBytes + 1 } }), 400],
    ['zip bomb past declared size', await replayRequest({ gz: gzipSync(Buffer.concat([anon.bytes, Buffer.alloc(32 * 1024 * 1024)])), sidecar: sc }), 400],
    ['gzip with trailing junk', await replayRequest({ gz: Buffer.concat([gz, Buffer.from('junkjunk')]), sidecar: sc }), 400],
    ['replay not gzip', await replayRequest({ gz: anon.bytes, sidecar: sc }), 400],
    ['gzip of something else', await replayRequest({ gz: gzipSync(Buffer.alloc(500, 65)), sidecar: sc }), 400],
  ];
  // The decompression buffer is sized from replayBytes, so the schema must cap it server-side.
  assert.throws(() => checkSidecar({ ...sc, replayBytes: LIMITS.replayRawBytes + 1 }), (e) => e instanceof SchemaError && /replayBytes/.test(e.message));
  checkSidecar({ ...sc, replayBytes: LIMITS.replayRawBytes });
  for (const [name, req, want] of cases) {
    const { r2, env } = fresh();
    const res = await handle(req, env, NOW);
    eq(res.status, want, `rejects ${name} with ${want}`);
    eq(r2.keys().length, 0, `rejected (${name}): nothing stored`);
  }
}

// ---------------------------------------------------------------- CORS preflight
{
  const { env } = fresh();
  const pre = (origin) => new Request('https://relay.example/v1/replay', { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } });
  const a = await handle(pre(ORIGIN), env, NOW);
  eq(a.status, 204, 'preflight from the site: 204');
  eq(a.headers.get('Access-Control-Allow-Origin'), ORIGIN, 'preflight allows exactly the site origin');
  const b = await handle(pre('https://evil.example'), env, NOW);
  eq(b.status, 403, 'preflight from another origin: 403');
  ok(!b.headers.get('Access-Control-Allow-Origin'), 'no CORS grant for another origin');
}

// ---------------------------------------------------------------- snapshots
{
  const { r2, env } = fresh();
  const res = await handle(snapshotRequest(snapEnv()), env, NOW);
  eq(res.status, 201, 'a valid snapshot is stored');
  eq(r2.keys(), [`v1/snapshots/2026/12/13/68bd801/${SESSION}/${NOW}.json`], 'exact snapshot key layout');
  const res2 = await handle(snapshotRequest(snapEnv()), env, NOW);
  eq(res2.status, 201, 'a second snapshot in the same millisecond is stored too');
  eq(r2.keys()[1], `v1/snapshots/2026/12/13/68bd801/${SESSION}/${NOW + 1}.json`, '...under the next free millisecond, not over the first');
  const first = await (await r2.get(r2.keys()[0])).text();
  ok(JSON.parse(first).t === NOW - 5, 'the first snapshot is unchanged');
  const res3 = await handle(snapshotRequest(snapEnv()), env, NOW);
  const res4 = await handle(snapshotRequest(snapEnv()), env, NOW);
  eq([res3.status, res4.status], [201, 429], 'burst limit: the 4th snapshot within a minute from one session is 429');
  eq(r2.keys().length, 3, 'rate-limited snapshot not stored');
}
{
  const cases = [
    ['foreign Origin', snapshotRequest(snapEnv(), { origin: 'https://evil.example' }), 403],
    ['application/json', snapshotRequest(snapEnv(), { type: 'application/json' }), 415],
    ['body over 64 KB', snapshotRequest(snapEnv({ snapshot: { s: 'x'.repeat(70000) } })), 413],
    ['not JSON', snapshotRequest(null, { text: 'hello' }), 400],
    ['extra envelope key', snapshotRequest(snapEnv({ ip: '1.2.3.4' })), 400],
    ['snapshot not an object', snapshotRequest(snapEnv({ snapshot: 'text' })), 400],
    ['snapshot too deep', snapshotRequest(snapEnv({ snapshot: JSON.parse('{"a":'.repeat(12) + '1' + '}'.repeat(12)) })), 400],
    ['bad session', snapshotRequest(snapEnv({ session: 'nope' })), 400],
    ['bad time', snapshotRequest(snapEnv({ t: 5 })), 400],
  ];
  for (const [name, req, want] of cases) {
    const { r2, env } = fresh();
    const res = await handle(req, env, NOW);
    eq(res.status, want, `snapshot: rejects ${name} with ${want}`);
    eq(r2.keys().length, 0, `snapshot rejected (${name}): nothing stored`);
  }
}
// Daily cap, counted in R2 (survives isolates): pre-fill the session's day with the cap.
{
  const { r2, env } = fresh();
  for (let i = 0; i < LIMITS.snapshotsPerDay; i++) await r2.put(`v1/snapshots/2026/12/13/68bd801/${SESSION}/${NOW - 1000 - i}.json`, '{}');
  const res = await handle(snapshotRequest(snapEnv()), env, NOW);
  eq(res.status, 429, 'daily snapshot cap per session (counted in R2) -> 429');
}

// ---------------------------------------------------------------- sidecar v2: match result
{
  const anon = anonymise(synthReplay());
  const gz = gzipSync(anon.bytes);
  const base = sidecarFor(anon);
  const humanSlot = base.slots.find((x) => x.type === 'human').slot;
  const openSlot = base.slots.find((x) => x.type === 'open' || x.type === 'closed').slot;
  const slotRes = (over = {}, slot = humanSlot) => ({ slot, outcome: 'won', unitsBuilt: 10, unitsLost: 2, unitsDestroyed: 5,
    buildingsBuilt: 4, buildingsLost: 1, buildingsDestroyed: 3, moneyEarned: 9000, moneySpent: 8500, ...over });
  const withResult = (slots) => sidecarFor(anon, { result: { slots } });
  {
    const { r2, env } = fresh();
    const res = await handle(await replayRequest({ gz, sidecar: withResult([slotRes()]) }), env, NOW);
    eq(res.status, 201, 'v2 sidecar with a valid result -> 201');
    const side = JSON.parse(await (await r2.get(r2.keys().find((k) => k.endsWith('.json')))).text());
    eq(side.result.slots[0].moneyEarned, 9000, 'stored sidecar contains the result');
    eq(side.formatVersion, 2, 'stored sidecar is formatVersion 2');
  }
  {
    const { r2, env } = fresh();
    const res = await handle(await replayRequest({ gz, sidecar: sidecarFor(anon) }), env, NOW + 7);
    eq(res.status, 201, 'a v2 sidecar without a result is still fine');
  }
  {
    const { r2, env } = fresh(); env.STREAM_CONFIG = '{"result":{"mode":"off"}}';
    const res = await handle(await replayRequest({ gz, sidecar: withResult([slotRes()]) }), env, NOW);
    eq(res.status, 201, 'result stream off: the replay is still stored (201)');
    const side = JSON.parse(await (await r2.get(r2.keys().find((k) => k.endsWith('.json')))).text());
    ok(!('result' in side) && side.session === SESSION, '...and the stored sidecar has no result');
  }
  const bigN = 1e7;
  const rcases = [
    ['result slot naming an open slot', withResult([slotRes({}, openSlot)])],
    ['result count 1e7+1', withResult([slotRes({ unitsBuilt: bigN + 1 })])],
    ['result negative count', withResult([slotRes({ unitsLost: -1 })])],
    ['result fractional count', withResult([slotRes({ unitsLost: 1.5 })])],
    ['extra key in a result slot', withResult([{ ...slotRes(), name: 'Zorblax' }])],
    ['missing key in a result slot', withResult([(({ moneySpent, ...r }) => r)(slotRes())])],
    ['unknown outcome', withResult([slotRes({ outcome: 'draw' })])],
    ['duplicate slot in result', withResult([slotRes(), slotRes()])],
    ['empty result slots', withResult([])],
    ['9 result slots', withResult(Array.from({ length: 9 }, (_, i) => slotRes({}, i)))],
    ['extra key in result', sidecarFor(anon, { result: { slots: [slotRes()], winner: 'x' } })],
    ['result not an object', sidecarFor(anon, { result: 'won' })],
    ['formatVersion 1', sidecarFor(anon, { formatVersion: 1 })],
  ];
  for (const [name, sidecar] of rcases) {
    const { r2, env } = fresh();
    const res = await handle(await replayRequest({ gz, sidecar }), env, NOW);
    eq(res.status, 400, `sidecar: rejects ${name} with 400`); eq(r2.keys().length, 0, `rejected (${name}): nothing stored`);
  }
  checkSidecar(withResult([slotRes({ unitsBuilt: bigN })]));
}

// ---------------------------------------------------------------- errors: /v1/error
function errorRequest(env, { origin = ORIGIN, type = 'text/plain;charset=UTF-8', text = null } = {}) {
  const body = text ?? JSON.stringify(env);
  const headers = { 'Content-Type': type, 'Content-Length': String(Buffer.byteLength(body)) };
  if (origin) headers.Origin = origin;
  return new Request('https://relay.example/v1/error', { method: 'POST', headers, body });
}
const errEnv = (over = {}) => ({ formatVersion: 2, session: SESSION, build: BUILD, browser: { family: 'Firefox', version: '140' },
  t: NOW - 5, matchId: MATCH, frame: 1234, kind: 'uncaught error', msg: 'TypeError: x is undefined', loc: 'main.js:10:5', stack: 'at f (main.js:10:5)', n: 1, ...over });
{
  const { r2, env } = fresh();
  const res = await handle(errorRequest(errEnv()), env, NOW);
  eq(res.status, 201, 'a valid error report is stored');
  eq(r2.keys(), [`v1/errors/2026/12/13/68bd801/${SESSION}/${NOW}.json`], 'exact error key layout');
  eq((await handle(errorRequest(errEnv({ matchId: null, frame: null })), env, NOW)).status, 201, 'matchId/frame null are fine');
  eq(r2.keys()[1], `v1/errors/2026/12/13/68bd801/${SESSION}/${NOW + 1}.json`, 'same millisecond: next free ms, no overwrite');
  const first = JSON.parse(await (await r2.get(r2.keys()[0])).text());
  ok(first.n === 1 && /^2026-12-13T10:20:30\.000Z$/.test(first.received), 'stored envelope + second-precision received');
  for (const kind of ['unhandled rejection', 'engine abort', 'engine error line', 'webgl context lost'])
    eq((await handle(errorRequest(errEnv({ kind, session: 'b'.repeat(32) })), env, NOW)).status, 201, `kind ${kind} accepted`);
  const eb = fresh();
  eq((await handle(errorRequest(errEnv({ msg: 'x'.repeat(400), loc: 'y'.repeat(200), stack: 'z'.repeat(1200), frame: 1e8, n: 1000 })), eb.env, NOW)).status, 201, 'every bound at its maximum is accepted');
}
{
  const cases = [
    ['foreign Origin', errorRequest(errEnv(), { origin: 'https://evil.example' }), 403],
    ['application/json', errorRequest(errEnv(), { type: 'application/json' }), 415],
    ['not JSON', errorRequest(null, { text: 'hello' }), 400],
    ['body over 8 KB', errorRequest(errEnv({ msg: 'x'.repeat(9000) })), 413],
    ['msg 401 chars', errorRequest(errEnv({ msg: 'x'.repeat(401) })), 400],
    ['loc 201 chars', errorRequest(errEnv({ loc: 'x'.repeat(201) })), 400],
    ['stack 1201 chars', errorRequest(errEnv({ stack: 'x'.repeat(1201) })), 400],
    ['unknown kind', errorRequest(errEnv({ kind: 'segfault' })), 400],
    ['extra key', errorRequest(errEnv({ ip: '1.2.3.4' })), 400],
    ['formatVersion 1', errorRequest(errEnv({ formatVersion: 1 })), 400],
    ['bad session', errorRequest(errEnv({ session: 'nope' })), 400],
    ['bad matchId', errorRequest(errEnv({ matchId: 'abc' })), 400],
    ['frame -1', errorRequest(errEnv({ frame: -1 })), 400],
    ['frame 1e8+1', errorRequest(errEnv({ frame: 1e8 + 1 })), 400],
    ['n 0', errorRequest(errEnv({ n: 0 })), 400],
    ['n 1001', errorRequest(errEnv({ n: 1001 })), 400],
    ['msg not a string', errorRequest(errEnv({ msg: 5 })), 400],
    ['bad browser', errorRequest(errEnv({ browser: { family: 'Evil', version: '1' } })), 400],
    ['bad build', errorRequest(errEnv({ build: { ...BUILD, game: '../x' } })), 400],
  ];
  for (const [name, req, want] of cases) {
    const { r2, env } = fresh();
    const res = await handle(req, env, NOW);
    eq(res.status, want, `error: rejects ${name} with ${want}`); eq(r2.keys().length, 0, `error rejected (${name}): nothing stored`);
  }
  // burst: 10 per minute per tab, the 11th is 429 'slow down'
  { const { r2, env } = fresh();
    const st = []; for (let i = 0; i < 11; i++) st.push((await handle(errorRequest(errEnv()), env, NOW + i * 10)).status);
    eq(st, [...Array(10).fill(201), 429], 'burst limit: the 11th error within a minute from one tab is 429'); eq(r2.keys().length, 10, 'rate-limited error not stored');
    eq((await handle(errorRequest(errEnv({ session: 'c'.repeat(32) })), env, NOW)).status, 201, 'another tab is not limited'); }
  // per-tab daily cap: counted in R2
  { const { r2, env } = fresh();
    for (let i = 0; i < LIMITS.errorsPerDay; i++) await r2.put(`v1/errors/2026/12/13/68bd801/${SESSION}/${NOW - 1000 - i}.json`, '{}');
    const res = await handle(errorRequest(errEnv()), env, NOW);
    eq(res.status, 429, 'the 51st error of a tab-day -> 429'); eq(await res.json(), { error: 'daily limit' }, '...with daily limit');
    eq(LIMITS.errorBytes, 8 * 1024, 'errorBytes'); eq(LIMITS.errorsPerMinute, 10, 'errorsPerMinute'); }
  // errors stream off -> 403; budget applies
  { const { r2, env } = fresh(); env.STREAM_CONFIG = '{"errors":{"mode":"off"}}';
    const res = await handle(errorRequest(errEnv()), env, NOW);
    eq(res.status, 403, 'errors stream off -> 403'); eq(await res.json(), { error: 'stream off' }, '...stream off'); eq(r2.keys(), [], '...nothing stored');
    eq((await handle(snapshotRequest(snapEnv()), env, NOW)).status, 201, 'watchdog unaffected by errors off'); }
  { const { r2, env } = fresh(); env.BUDGET = new BudgetNamespaceStub(); env.STREAM_CONFIG = '{"errors":{"dailyBudget":1}}';
    eq((await handle(errorRequest(errEnv({ session: '1'.repeat(32) })), env, NOW)).status, 201, 'error budget: first stored');
    const b = await handle(errorRequest(errEnv({ session: '2'.repeat(32) })), env, NOW + 1);
    eq(b.status, 429, 'error budget spent -> 429'); eq(await b.json(), { error: 'daily budget' }, '...daily budget');
    eq(r2.keys().length, 1, '...nothing more stored');
    eq((await handle(errorRequest(errEnv({ extra: 1 })), env, NOW)).status, 400, 'invalid error never reserves'); }
  { const { env } = fresh(); eq((await handle(new Request('https://relay.example/v1/error', { method: 'GET', headers: { Origin: ORIGIN } }), env, NOW)).status, 405, 'GET /v1/error -> 405'); }
}

// ---------------------------------------------------------------- /v1/config, stream switches, daily budgets
{
  const cfgEnv = (streamConfig) => { const f = fresh(); f.env.BUDGET = new BudgetNamespaceStub(); if (streamConfig !== undefined) f.env.STREAM_CONFIG = streamConfig; return f; };
  const getConfig = (env, origin = ORIGIN, now = NOW) => handle(new Request('https://relay.example/v1/config', { method: 'GET', headers: origin ? { Origin: origin } : {} }), env, now);
  const STREAMS4 = ['errors', 'watchdog', 'replays', 'result'];

  // (a) defaults: all four streams on, sample 1, no budgets in the body
  { const { env } = cfgEnv();
    const res = await getConfig(env);
    eq(res.status, 200, 'GET /v1/config -> 200');
    eq(res.headers.get('Cache-Control'), 'public, max-age=300', 'config is cacheable for 5 minutes');
    eq(res.headers.get('Access-Control-Allow-Origin'), ORIGIN, 'config carries CORS for the site');
    const body = await res.json();
    eq(body.formatVersion, 2, 'config formatVersion 2');
    eq(Object.keys(body.streams), STREAMS4, 'config lists exactly errors, watchdog, replays, result');
    ok(STREAMS4.every((n) => body.streams[n].mode === 'on' && body.streams[n].sample === 1), 'every stream on, sample 1 by default');
    ok(!JSON.stringify(body).includes('dailyBudget') && !JSON.stringify(body).includes('enabled'), 'no dailyBudget/enabled keys in the body');
    eq(body.streams.errors.maxPerTab, 20, 'errors.maxPerTab default is served');
    eq(body.streams.replays.minFrames, 300, 'replays.minFrames default is served');
    eq(body.streams.replays.modes, ['skirmish', 'multiplayer'], 'replays.modes default is served');
  }
  // (b) replays disabled: 403, R2 untouched, config says off
  { const { r2, env } = cfgEnv('{"replays":{"enabled":false}}');
    const anon = anonymise(synthReplay());
    const res = await handle(await replayRequest({ gz: gzipSync(anon.bytes), sidecar: sidecarFor(anon) }), env, NOW);
    eq(res.status, 403, 'replay POST on a disabled stream -> 403');
    eq(await res.json(), { error: 'stream off' }, '...with {error:"stream off"}');
    eq(r2.keys(), [], '...and nothing is stored');
    eq((await (await getConfig(env)).json()).streams.replays.mode, 'off', 'config reports the disabled stream as off');
    const sres = await handle(snapshotRequest(snapEnv()), env, NOW);
    eq(sres.status, 201, 'other streams keep working');
  }
  { const { r2, env } = cfgEnv('{"watchdog":{"mode":"off"}}');
    const res = await handle(snapshotRequest(snapEnv()), env, NOW);
    eq(res.status, 403, 'snapshot POST with watchdog mode off -> 403'); eq(r2.keys(), [], '...nothing stored');
  }
  // (c) daily budget: third snapshot of the day -> 429, next UTC day -> 201
  { const { r2, env } = cfgEnv('{"watchdog":{"dailyBudget":2}}');
    const snap = (i, at) => handle(snapshotRequest(snapEnv({ session: String(i).repeat(32) })), env, at);
    eq((await snap(1, NOW)).status, 201, 'budget: first snapshot stored');
    eq((await getConfig(env, ORIGIN, NOW + 1).then((r) => r.json())).streams.watchdog.mode, 'on', 'config: budget not yet spent -> on');
    eq((await snap(2, NOW + 1)).status, 201, 'budget: second snapshot stored');
    const third = await snap(3, NOW + 2);
    eq(third.status, 429, 'budget: third snapshot of the day -> 429');
    eq(await third.json(), { error: 'daily budget' }, '...with {error:"daily budget"}');
    eq(r2.keys().length, 2, '...and nothing more is stored');
    eq((await getConfig(env, ORIGIN, NOW + 40000).then((r) => r.json())).streams.watchdog.mode, 'off', 'config: spent budget -> mode off');
    eq((await getConfig(env, ORIGIN, NOW + 40000).then((r) => r.json())).streams.replays.mode, 'on', '...other streams unaffected');
    const nextDay = Date.UTC(2026, 11, 14, 0, 0, 1);
    eq((await snap(3, nextDay)).status, 201, 'budget: next UTC day -> 201 again');
    eq((await getConfig(env, ORIGIN, nextDay).then((r) => r.json())).streams.watchdog.mode, 'on', 'config: next day -> on again');
  }
  // R6: reserve before the write, release when nothing was stored: duplicates leave the count at 1
  { const { r2, env } = cfgEnv('{"replays":{"dailyBudget":5}}');
    const anon = anonymise(synthReplay()); const gz = gzipSync(anon.bytes);
    const count = () => env.BUDGET.get(env.BUDGET.idFromName('replays/2026-12-13')).count();
    eq((await handle(await replayRequest({ gz, sidecar: sidecarFor(anon) }), env, NOW)).status, 201, 'replay stored');
    eq(count(), 1, 'a stored replay counts once');
    for (let i = 0; i < 3; i++) eq((await handle(await replayRequest({ gz, sidecar: sidecarFor(anon) }), env, NOW + 1 + i)).status, 409, 'duplicate -> 409');
    eq(count(), 1, '3 duplicates (409): reserved then released, count stays 1');
    const sres = cfgEnv('{"watchdog":{"dailyBudget":5}}'); const sc = () => sres.env.BUDGET.get(sres.env.BUDGET.idFromName('watchdog/2026-12-13')).count();
    eq((await handle(snapshotRequest(snapEnv({ extra: 1 })), sres.env, NOW)).status, 400, 'invalid snapshot refused'); eq(sc(), 0, 'refused snapshot never reserves');
    // a put that throws releases the reservation
    sres.r2.put = async () => { throw new Error('R2 down'); };
    eq((await handle(snapshotRequest(snapEnv()), sres.env, NOW)).status, 500, 'throwing put -> 500'); eq(sc(), 0, '...and the reservation is released');
  }
  // R6: two concurrent uploads against cap 1: exactly one 201, one 429
  { const { r2, env } = cfgEnv('{"watchdog":{"dailyBudget":1}}');
    for (let round = 0; round < 5; round++) {
      const day = Date.UTC(2026, 11, 14 + round, 12, 0, 0);
      const rs = await Promise.all([1, 2, 3, 4].map((i) => handle(snapshotRequest(snapEnv({ session: String(i).repeat(32) })), env, day + i)));
      eq(rs.map((r) => r.status).sort(), [201, 429, 429, 429], 'concurrent uploads against cap 1: exactly one stored');
    }
    eq(r2.keys().length, 5, '...one object per day');
  }
  // R6: /release never goes below zero; the counter serialises take/release
  { const ns = new BudgetNamespaceStub(); const c = ns.get(ns.idFromName('x/2026-12-13'));
    const j = async (u) => (await c.fetch(u)).json();
    await j('https://budget/release'); await j('https://budget/release');
    eq(c.count(), 0, '/release on an empty counter stays at 0');
    eq((await j('https://budget/take?cap=1')).ok, true, 'take under cap'); eq((await j('https://budget/take?cap=1')).ok, false, 'take at cap refused');
    await j('https://budget/release'); eq(c.count(), 0, 'release decrements');
    eq((await j('https://budget/spent?cap=1')).ok, false, 'spent false below cap');
  }
  // R6: a failing counter: config fails open (200), uploads fail closed (503, nothing stored)
  { const { r2, env } = cfgEnv('{"watchdog":{"dailyBudget":1}}');
    env.BUDGET = { idFromName: (n) => n, get: () => ({ fetch: async () => { throw new Error('DO down'); } }) };
    const cres = await getConfig(env);
    eq(cres.status, 200, 'DO error -> config still 200');
    ok(Object.values((await cres.json()).streams).every((s) => s.mode === 'on'), '...streams reported on (config fails open)');
    const s = await handle(snapshotRequest(snapEnv()), env, NOW);
    eq(s.status, 503, 'DO error -> snapshot upload 503'); eq(await s.json(), { error: 'budget unavailable' }, '...budget unavailable');
    const anon = anonymise(synthReplay());
    eq((await handle(await replayRequest({ gz: gzipSync(anon.bytes), sidecar: sidecarFor(anon) }), env, NOW)).status, 503, 'DO error -> replay upload 503');
    eq(r2.keys(), [], '...nothing stored');
  }
  // I1: /v1/config only answers GET and OPTIONS; a POST must not reach the snapshot handler
  { const { r2, env } = cfgEnv();
    const body = JSON.stringify(snapEnv());
    for (const m of ['POST', 'PUT', 'DELETE']) {
      const res = await handle(new Request('https://relay.example/v1/config', { method: m, headers: { 'Content-Type': 'text/plain', 'Content-Length': String(body.length), Origin: ORIGIN }, body }), env, NOW);
      eq(res.status, 405, `${m} /v1/config -> 405`);
    }
    eq(r2.keys(), [], '...and nothing is stored');
    const cres = await getConfig(env); eq(cres.headers.get('Vary'), 'Origin', 'config always varies on Origin');
    eq((await getConfig(env, null)).headers.get('Vary'), 'Origin', '...also without an origin');
    eq((await handle(new Request('https://relay.example/v1/config', { method: 'OPTIONS', headers: { Origin: ORIGIN } }), env, NOW)).status, 204, 'OPTIONS /v1/config -> 204');
  }
  // replay budget
  { const { r2, env } = cfgEnv('{"replays":{"dailyBudget":0}}');
    const anon = anonymise(synthReplay());
    const res = await handle(await replayRequest({ gz: gzipSync(anon.bytes), sidecar: sidecarFor(anon) }), env, NOW);
    eq(res.status, 429, 'replay with a spent budget -> 429'); eq(r2.keys(), [], '...nothing stored');
    eq((await res.json()).error, 'daily budget', '...error is "daily budget"');
  }
  // I5 (cost): a POST to a spent stream is refused before the per-tab R2 list, on every route
  for (const [stream, req] of [
    ['watchdog', async () => snapshotRequest(snapEnv())],
    ['errors', async () => errorRequest(errEnv())],
    ['replays', async () => { const a = anonymise(synthReplay()); return replayRequest({ gz: gzipSync(a.bytes), sidecar: sidecarFor(a) }); }],
  ]) {
    const { r2, env } = cfgEnv(JSON.stringify({ [stream]: { dailyBudget: 0 } }));
    let lists = 0; const list = r2.list.bind(r2); r2.list = (o) => { lists++; return list(o); };
    for (let i = 0; i < 3; i++) {
      const res = await handle(await req(), env, NOW + i);
      eq(res.status, 429, `${stream}: spent budget -> 429 (#${i + 1})`); eq((await res.json()).error, 'daily budget', '...daily budget');
    }
    eq(lists, 0, `${stream}: a spent stream costs no R2 list operation`); eq(r2.keys(), [], '...nothing stored');
  }
  // ...and once a reservation is refused, the next uploads skip the list too (memoised as spent)
  { const { r2, env } = cfgEnv('{"watchdog":{"dailyBudget":1}}');
    let lists = 0; const list = r2.list.bind(r2); r2.list = (o) => { lists++; return list(o); };
    const snap = (i, at) => handle(snapshotRequest(snapEnv({ session: String(i).repeat(32) })), env, at);
    eq((await snap(1, NOW)).status, 201, 'memo: first stored'); eq(lists, 1, '...one list for it');
    eq((await snap(2, NOW + 1)).status, 429, 'memo: second refused by the counter'); eq(lists, 2, '...after its list');
    eq((await snap(3, NOW + 2)).status, 429, 'memo: third refused'); eq(lists, 2, '...without another list');
  }
  // a refused (invalid) upload does not consume budget: schema validation comes first
  { const { env } = cfgEnv('{"watchdog":{"dailyBudget":1}}');
    eq((await handle(snapshotRequest(snapEnv({ extra: 1 })), env, NOW)).status, 400, 'invalid snapshot -> 400');
    eq((await handle(snapshotRequest(snapEnv()), env, NOW)).status, 201, '...and it did not use the budget');
  }
  // (d) garbage STREAM_CONFIG -> defaults, never 500
  for (const g of ['{', '', 'null', '[]', '"x"', '{"replays":5}', '{"replays":{"mode":"bogus","sample":"x","dailyBudget":-3}}']) {
    const { env } = cfgEnv(g);
    const res = await getConfig(env);
    eq(res.status, 200, `STREAM_CONFIG ${JSON.stringify(g)} -> config 200`);
    ok(Object.values((await res.json()).streams).every((s) => s.mode === 'on' && s.sample === 1), `STREAM_CONFIG ${JSON.stringify(g)} -> defaults`);
    eq((await handle(snapshotRequest(snapEnv()), env, NOW)).status, 201, `STREAM_CONFIG ${JSON.stringify(g)}: uploads still work`);
  }
  // (e) sample clamped to 0..1; unknown keys dropped
  { const { env } = cfgEnv('{"errors":{"sample":7,"evil":1},"watchdog":{"sample":-2},"replays":{"sample":0.25,"minFrames":600},"bogus":{"mode":"off"}}');
    const body = await (await getConfig(env)).json();
    eq(body.streams.errors.sample, 1, 'sample 7 is served as 1');
    eq(body.streams.watchdog.sample, 0, 'sample -2 is served as 0');
    eq(body.streams.replays.sample, 0.25, 'sample 0.25 passes through');
    eq(body.streams.replays.minFrames, 600, 'a known extra can be overridden');
    ok(!('evil' in body.streams.errors) && !('bogus' in body.streams), 'unknown keys are dropped');
    eq(parseRelayConfig(undefined).streams.errors.dailyBudget, 10000, 'parseRelayConfig(undefined) -> defaults (errors 10000, Ruling R13)');
    eq(parseRelayConfig(undefined).streams.watchdog.dailyBudget, 5000, 'watchdog default budget');
    eq(parseRelayConfig(undefined).streams.replays.dailyBudget, 20000, 'replays default budget');
  }
  // (f) non-allowed origin: still readable, but no CORS header
  { const { env } = cfgEnv();
    for (const o of ['https://evil.example', null]) {
      const res = await getConfig(env, o);
      eq(res.status, 200, 'config GET from a foreign/no origin works');
      eq(res.headers.get('Access-Control-Allow-Origin'), null, 'config GET from a foreign/no origin has no Access-Control-Allow-Origin');
    }
  }
  // without a BUDGET binding (local dev) budgets are skipped
  { const { env } = fresh(); env.STREAM_CONFIG = '{"watchdog":{"dailyBudget":0}}';
    eq((await handle(snapshotRequest(snapEnv()), env, NOW)).status, 201, 'no BUDGET binding -> budget not enforced');
  }
  // the binding and migration are in wrangler.toml, and the DO class is exported by the main module
  { const toml = readFileSync(join(here, '..', 'wrangler.toml'), 'utf8');
    ok(/\[\[durable_objects\.bindings\]\]\s*\nname = "BUDGET"\s*\nclass_name = "BudgetCounter"/.test(toml), 'wrangler.toml binds BUDGET -> BudgetCounter');
    ok(/new_sqlite_classes = \["BudgetCounter"\]/.test(toml), 'wrangler.toml migrates BudgetCounter');
    const w = await import('../src/worker.mjs'); ok(typeof w.BudgetCounter === 'function', 'worker.mjs exports BudgetCounter');
  }
}

// ---------------------------------------------------------------- no IP handling, anywhere
{
  for (const f of ['src/worker.mjs', 'src/schema.mjs', 'src/replay-header.mjs', 'src/config.mjs', 'src/budget.mjs']) {
    const code = readFileSync(join(here, '..', f), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    ok(!/cf-connecting-ip|x-forwarded-for|x-real-ip|true-client-ip|request\.cf\b|\.cf\./i.test(code), `${f}: never reads an IP header or request.cf`);
    ok(!/console\.(log|info|warn|error)/.test(code), `${f}: logs nothing about requests`);
  }
  const toml = readFileSync(join(here, '..', 'wrangler.toml'), 'utf8');
  ok(/binding = "DATASET"/.test(toml) && /bucket_name = "gx-gameplay-dataset"/.test(toml), 'wrangler.toml binds bucket gx-gameplay-dataset as DATASET');
  ok(/\[observability\]\s*\nenabled = false/.test(toml), 'wrangler.toml keeps Workers Logs (which record IPs) off');
  ok(!/token|secret|api_key/i.test(toml.split('\n').filter((l) => !l.startsWith('#')).join('\n')), 'wrangler.toml holds no token or secret');
}

// ---------------------------------------------------------------- sabotage: the oracles can fail
{
  // If the Worker's conditional put were dropped, the write-once check above must notice: an R2
  // stub that ignores onlyIf lets the second POST overwrite, and the comparison then differs.
  const r2 = new R2Stub(); const orig = r2.put.bind(r2); r2.put = (k, v, o = {}) => orig(k, v, { ...o, onlyIf: undefined });
  _resetLimiter();
  const env = { DATASET: r2, ALLOWED_ORIGINS: ORIGIN };
  const a1 = anonymise(synthReplay()), a2 = anonymise(synthReplay({ beacon: 'different' }));
  await handle(await replayRequest({ gz: gzipSync(a1.bytes), sidecar: sidecarFor(a1) }), env, NOW);
  const k = r2.keys().find((x) => x.endsWith('.rep.gz'));
  const b1 = Buffer.from(await (await r2.get(k)).arrayBuffer());
  const r = await handle(await replayRequest({ gz: gzipSync(a2.bytes), sidecar: sidecarFor(a2) }), env, NOW + 1);
  const b2 = Buffer.from(await (await r2.get(k)).arrayBuffer());
  ok(r.status === 201 && !b1.equals(b2), 'sabotage: without the conditional put the bytes DO change (so the write-once check can fail)');
}

console.log(`PASS: relay worker -- ${checks} checks`);
