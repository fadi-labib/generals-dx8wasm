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
  return { formatVersion: 1, session: SESSION, matchId: MATCH, gameKey: 'f'.repeat(32), build: BUILD, map: i.map, slots: i.slots,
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
const snapEnv = (over = {}) => ({ formatVersion: 1, session: SESSION, build: BUILD, browser: { family: 'Firefox', version: '140' },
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
  ok(r2.keys().every((k) => /^v1\/(replays|snapshots)\/2026\/12\/[0-3][0-9]\/[A-Za-z0-9_-][A-Za-z0-9._-]*\/[A-Za-z0-9_-][A-Za-z0-9._-]*\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.(rep\.gz|json)$/.test(k)),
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
    ['sidecar wrong formatVersion', await replayRequest({ gz, sidecar: { ...sc, formatVersion: 2 } }), 400],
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

// ---------------------------------------------------------------- no IP handling, anywhere
{
  for (const f of ['src/worker.mjs', 'src/schema.mjs', 'src/replay-header.mjs']) {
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
