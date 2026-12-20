// SPDX-License-Identifier: GPL-3.0-or-later
// GeneralsX gameplay-dataset relay: a Cloudflare Worker that accepts opt-in uploads from the game
// page and writes them to an R2 bucket. See relay/README.md (deploy) and docs/DATASET.md
// ("Field collection": formats, key layout, sidecar schema).
//
//   POST /v1/replay    multipart/form-data: "replay" = gzipped anonymised .rep, "sidecar" = JSON
//   POST /v1/snapshot  text/plain: a JSON envelope around one watchdog snapshot
//   POST /v1/error     text/plain: a JSON envelope around one page or engine error
//   GET  /v1/config    the per-stream switches the page obeys (STREAM_CONFIG var, budgets)
//   OPTIONS            CORS preflight, for the allowed site origin(s) only
//
// What it never does: read or store the client's IP address (no CF-Connecting-IP, X-Forwarded-For,
// X-Real-IP or request.cf anywhere in this code; worker-test.mjs greps for them), log request
// contents, or overwrite an object. Every R2 write is conditional (If-None-Match: *): an object,
// once written, cannot change, so the monthly archive (scripts/dataset-pull.sh) can verify a copy
// and then delete it without a write slipping in between. A repeated upload gets 409.
//
// Both POST bodies are CORS-"simple" (multipart/form-data, text/plain, no custom headers), so the
// browser sends them without a preflight -- which is also what lets the page use fetch(keepalive)
// on pagehide. The origin check therefore happens here, on the POST itself, before anything is
// read or stored.
import {
  LIMITS, SchemaError, checkSidecar, checkSnapshotEnvelope, checkErrorEnvelope, replayKeys, snapshotKey, errorKey, sessionPrefix,
} from './schema.mjs';
import { parseRelayConfig, streamOff, STREAMS } from './config.mjs';
import { reserveBudget, releaseBudget, budgetSpent } from './budget.mjs';
import { readReplayHeader, isAnonymised, HeaderError } from './replay-header.mjs';

export { BudgetCounter } from './budget.mjs';   // wrangler requires the Durable Object class in the main module

const WRITE_ONCE = () => ({ onlyIf: new Headers({ 'If-None-Match': '*' }) });

// Per-isolate burst limiter, keyed by the client's random session ID (never by address). A
// Worker runs in many isolates, so this is a brake on a looping client, not a global quota; the
// per-day cap below is counted in R2 itself.
const recent = new Map();
function burstOk(kind, session, perMinute, now) {
  if (recent.size > 20000) recent.clear();
  const k = kind + ':' + session;
  const e = recent.get(k);
  if (!e || now - e.start >= 60000) { recent.set(k, { start: now, n: 1 }); return true; }
  if (e.n >= perMinute) return false;
  e.n++;
  return true;
}
export function _resetLimiter() { recent.clear(); }

function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
}

function respond(status, body, origin) {
  const h = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (origin) { h['Access-Control-Allow-Origin'] = origin; h.Vary = 'Origin'; }
  return new Response(JSON.stringify(body), { status, headers: h });
}

async function dailyCount(env, prefix, suffix, cap) {
  const r = await env.DATASET.list({ prefix, limit: Math.min(1000, cap * 2 + 2) });
  return r.objects.filter((o) => o.key.endsWith(suffix)).length;
}

// Decompresses the whole replay into one buffer of exactly `size` bytes (the sidecar's replayBytes,
// itself capped by LIMITS.replayRawBytes in checkSidecar), refusing anything longer, so a small gzip
// that expands to a huge body (a "zip bomb") stops there and memory stays at one bounded copy.
class TooBig extends Error {}
async function gunzipExact(bytes, size) {
  const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = ds.getReader();
  const out = new Uint8Array(size); let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (n + value.length > size) throw new TooBig();
      out.set(value, n); n += value.length;
    }
  } finally { reader.cancel().catch(() => {}); }
  return n === size ? out : null;
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

// Spent-budget answers, remembered for 30 s per isolate (by stream and day) to spare the counter.
// Every POST asks this BEFORE its per-tab R2 list, so once a stream's budget is spent, further
// uploads are refused with no R2 operation at all (a list is a Class A operation, the costly kind).
const spentMemo = new WeakMap();
async function spentCached(env, name, cap, now) {
  if (!env.BUDGET) return false;
  let m = spentMemo.get(env.BUDGET); if (!m) spentMemo.set(env.BUDGET, m = new Map());
  const k = name + '/' + new Date(now).toISOString().slice(0, 10), e = m.get(k);
  if (e && now - e.at < 30000 && now >= e.at) return e.v;
  const v = await budgetSpent(env, name, cap, now); m.set(k, { at: now, v }); return v;
}
// A refused reservation proves the budget is spent: remember it, so the next uploads skip the list.
function markSpent(env, name, now) {
  if (!env.BUDGET) return;
  let m = spentMemo.get(env.BUDGET); if (!m) spentMemo.set(env.BUDGET, m = new Map());
  m.set(name + '/' + new Date(now).toISOString().slice(0, 10), { at: now, v: true });
}
const SPENT = (origin) => respond(429, { error: 'daily budget' }, origin);


// Reserve a unit of the stream's daily budget, run the write, and give the unit back unless it
// ended in 201 (a duplicate 409, any refusal or a throwing put). The reservation is atomic in the
// counter, so concurrent uploads cannot overshoot the cap. A counter error fails closed (503).
async function withBudget(env, stream, cap, now, origin, write) {
  const r = await reserveBudget(env, stream, cap, now);
  if (r === 'spent') { markSpent(env, stream, now); return respond(429, { error: 'daily budget' }, origin); }
  if (r === 'unavailable') return respond(503, { error: 'budget unavailable' }, origin);
  let res;
  try { res = await write(); } finally { if (!res || res.status !== 201) await releaseBudget(env, stream, now); }
  return res;
}

async function handleReplay(request, env, origin, now) {
  const ct = request.headers.get('Content-Type') || '';
  if (!/^multipart\/form-data;/i.test(ct)) return respond(415, { error: 'expected multipart/form-data' }, origin);
  const len = Number(request.headers.get('Content-Length'));
  if (!request.headers.has('Content-Length') || !Number.isFinite(len)) return respond(411, { error: 'Content-Length required' }, origin);
  if (len > LIMITS.replayRequestBytes) return respond(413, { error: 'too large' }, origin);
  let form;
  try { form = await request.formData(); } catch { return respond(400, { error: 'unreadable form' }, origin); }
  const names = [...form.keys()];
  if (names.length !== 2 || !names.includes('replay') || !names.includes('sidecar')) return respond(400, { error: 'expected exactly the fields replay and sidecar' }, origin);
  const file = form.get('replay'), sidecarText = form.get('sidecar');
  if (typeof file === 'string' || typeof sidecarText !== 'string') return respond(400, { error: 'replay must be a file, sidecar a string' }, origin);
  if (sidecarText.length > LIMITS.sidecarBytes) return respond(413, { error: 'sidecar too large' }, origin);
  if (file.size > LIMITS.replayGzBytes) return respond(413, { error: 'replay too large' }, origin);
  let sc;
  try { sc = JSON.parse(sidecarText); checkSidecar(sc); } catch (e) {
    return respond(400, { error: 'sidecar: ' + (e instanceof SchemaError ? e.message : 'not JSON') }, origin);
  }
  const { replays: cfg, result: resultCfg } = parseRelayConfig(env.STREAM_CONFIG).streams;
  if (streamOff(cfg)) return respond(403, { error: 'stream off' }, origin);
  // The result stream rides inside this upload: switched off, the replay is still stored, without it.
  if (streamOff(resultCfg)) delete sc.result;
  const gz = new Uint8Array(await file.arrayBuffer());
  if (gz.length < 20 || gz[0] !== 0x1f || gz[1] !== 0x8b || gz[2] !== 8) return respond(400, { error: 'replay is not gzip' }, origin);
  let raw, head;
  try { raw = await gunzipExact(gz, sc.replayBytes); } catch (e) {
    return respond(400, { error: e instanceof TooBig ? 'sidecar does not match the replay' : 'replay: bad gzip' }, origin);
  }
  // Shorter than declared: the header may still be readable, but the pair is refused below.
  if (raw === null) return respond(400, { error: 'sidecar does not match the replay' }, origin);
  try { head = readReplayHeader(raw); } catch (e) {
    return respond(400, { error: 'replay: ' + (e instanceof HeaderError ? e.message : 'bad header') }, origin);
  }
  if (!isAnonymised(head)) return respond(422, { error: 'replay is not anonymised' }, origin);
  // The sidecar's map must be the replay's own (already checked by isAnonymised), so it cannot carry
  // a name the replay header was cleaned of.
  const m = /(?:^|;)M=[0-9a-f]{2}([^;]*);/.exec(head.gameOptions);
  if (!m || sc.map !== m[1]) return respond(400, { error: 'sidecar does not match the replay header' }, origin);
  // The sidecar's size and fingerprint must be those of the replay actually sent, so the archive
  // can trust them (a mismatched pair would describe some other file).
  if (hex(await crypto.subtle.digest('SHA-256', raw)) !== sc.replaySha256)
    return respond(400, { error: 'sidecar does not match the replay' }, origin);
  if (head.frameCount !== sc.frames || head.localIndex !== sc.localSlot || head.humans.length !== sc.humans)
    return respond(400, { error: 'sidecar does not match the replay header' }, origin);
  if (!burstOk('r', sc.session, LIMITS.replaysPerMinute, now)) return respond(429, { error: 'slow down' }, origin);
  if (await spentCached(env, 'replays', cfg.dailyBudget, now)) return SPENT(origin);
  const prefix = sessionPrefix('replays', now, sc.build, sc.session);
  if (await dailyCount(env, prefix, '.rep.gz', LIMITS.replaysPerDay) >= LIMITS.replaysPerDay) return respond(429, { error: 'daily limit' }, origin);
  return withBudget(env, 'replays', cfg.dailyBudget, now, origin, () => storeReplay(env, origin, now, sc, gz));
}

async function storeReplay(env, origin, now, sc, gz) {
  const keys = replayKeys(now, sc);
  const put1 = await env.DATASET.put(keys.rep, gz, { ...WRITE_ONCE(), httpMetadata: { contentType: 'application/gzip' } });
  if (put1 === null) {
    // The replay key is client-chosen (session + matchId), not content-derived. The replay and its
    // sidecar are two separate puts, so a failed sidecar put (500 to the client) leaves a replay
    // with no sidecar, and the client's retry lands here. Complete the pair -- but only when the
    // retry carries the very bytes already stored; a different body for the same key is refused so
    // its sidecar can never be attached to someone else's replay. 409 when the pair is complete.
    if (await env.DATASET.head(keys.json) !== null) return respond(409, { error: 'already stored' }, origin);
    const stored = await env.DATASET.get(keys.rep);
    if (stored === null) return respond(409, { error: 'already stored' }, origin);
    const old = new Uint8Array(await stored.arrayBuffer());
    if (old.length !== gz.length || !old.every((b, i) => b === gz[i])) return respond(409, { error: 'already stored' }, origin);
  }
  const record = JSON.stringify({ ...sc, received: new Date(Math.floor(now / 1000) * 1000).toISOString() }) + '\n';
  const put2 = await env.DATASET.put(keys.json, record, { ...WRITE_ONCE(), httpMetadata: { contentType: 'application/json' } });
  if (put2 === null) return respond(409, { error: 'already stored' }, origin);
  return respond(201, { ok: true }, origin);
}

async function handleSnapshot(request, env, origin, now) {
  const ct = request.headers.get('Content-Type') || '';
  if (!/^text\/plain(;|$)/i.test(ct)) return respond(415, { error: 'expected text/plain' }, origin);
  const len = Number(request.headers.get('Content-Length'));
  if (!request.headers.has('Content-Length') || !Number.isFinite(len)) return respond(411, { error: 'Content-Length required' }, origin);
  if (len > LIMITS.snapshotBytes) return respond(413, { error: 'too large' }, origin);
  const text = await request.text();
  if (text.length > LIMITS.snapshotBytes) return respond(413, { error: 'too large' }, origin);
  let e;
  try { e = JSON.parse(text); checkSnapshotEnvelope(e); } catch (x) {
    return respond(400, { error: 'snapshot: ' + (x instanceof SchemaError ? x.message : 'not JSON') }, origin);
  }
  const cfg = parseRelayConfig(env.STREAM_CONFIG).streams.watchdog;
  if (streamOff(cfg)) return respond(403, { error: 'stream off' }, origin);
  if (!burstOk('s', e.session, LIMITS.snapshotsPerMinute, now)) return respond(429, { error: 'slow down' }, origin);
  if (await spentCached(env, 'watchdog', cfg.dailyBudget, now)) return SPENT(origin);
  const prefix = sessionPrefix('snapshots', now, e.build, e.session);
  if (await dailyCount(env, prefix, '.json', LIMITS.snapshotsPerDay) >= LIMITS.snapshotsPerDay) return respond(429, { error: 'daily limit' }, origin);
  return withBudget(env, 'watchdog', cfg.dailyBudget, now, origin, () => storeSnapshot(env, origin, now, e));
}

async function storeSnapshot(env, origin, now, e) {
  const record = JSON.stringify({ ...e, received: new Date(Math.floor(now / 1000) * 1000).toISOString() }) + '\n';
  // Two snapshots in the same millisecond: the next free millisecond, never an overwrite.
  for (let i = 0; i < 5; i++) {
    const r = await env.DATASET.put(snapshotKey(now, e, now + i), record, { ...WRITE_ONCE(), httpMetadata: { contentType: 'application/json' } });
    if (r !== null) return respond(201, { ok: true }, origin);
  }
  return respond(409, { error: 'already stored' }, origin);
}

async function handleError(request, env, origin, now) {
  const ct = request.headers.get('Content-Type') || '';
  if (!/^text\/plain(;|$)/i.test(ct)) return respond(415, { error: 'expected text/plain' }, origin);
  const len = Number(request.headers.get('Content-Length'));
  if (!request.headers.has('Content-Length') || !Number.isFinite(len)) return respond(411, { error: 'Content-Length required' }, origin);
  if (len > LIMITS.errorBytes) return respond(413, { error: 'too large' }, origin);
  const text = await request.text();
  if (text.length > LIMITS.errorBytes) return respond(413, { error: 'too large' }, origin);
  let e;
  try { e = JSON.parse(text); checkErrorEnvelope(e); } catch (x) {
    return respond(400, { error: 'error: ' + (x instanceof SchemaError ? x.message : 'not JSON') }, origin);
  }
  const cfg = parseRelayConfig(env.STREAM_CONFIG).streams.errors;
  if (streamOff(cfg)) return respond(403, { error: 'stream off' }, origin);
  if (!burstOk('e', e.session, LIMITS.errorsPerMinute, now)) return respond(429, { error: 'slow down' }, origin);
  if (await spentCached(env, 'errors', cfg.dailyBudget, now)) return SPENT(origin);
  const prefix = sessionPrefix('errors', now, e.build, e.session);
  if (await dailyCount(env, prefix, '.json', LIMITS.errorsPerDay) >= LIMITS.errorsPerDay) return respond(429, { error: 'daily limit' }, origin);
  return withBudget(env, 'errors', cfg.dailyBudget, now, origin, () => storeError(env, origin, now, e));
}

async function storeError(env, origin, now, e) {
  const record = JSON.stringify({ ...e, received: new Date(Math.floor(now / 1000) * 1000).toISOString() }) + '\n';
  // Same as snapshots: the next free millisecond, never an overwrite.
  for (let i = 0; i < 5; i++) {
    const r = await env.DATASET.put(errorKey(now, e, now + i), record, { ...WRITE_ONCE(), httpMetadata: { contentType: 'application/json' } });
    if (r !== null) return respond(201, { ok: true }, origin);
  }
  return respond(409, { error: 'already stored' }, origin);
}

// What the page may do, per stream. A stream that is switched off, or whose budget for today is
// spent, is reported as mode 'off' so pages stop sending; the budget itself is not disclosed.
async function handleConfig(env, origin, now) {
  const { streams } = parseRelayConfig(env.STREAM_CONFIG);
  const out = {};
  for (const name of STREAMS) {
    const { enabled, dailyBudget, mode, ...rest } = streams[name];
    const off = streamOff(streams[name]) || (dailyBudget !== undefined && await spentCached(env, name, dailyBudget, now));
    out[name] = { ...rest, mode: off ? 'off' : mode };
  }
  const r = respond(200, { formatVersion: 2, streams: out }, origin);
  r.headers.set('Cache-Control', 'public, max-age=300');
  r.headers.set('Vary', 'Origin');   // the CORS header depends on the caller's origin
  return r;
}

export async function handle(request, env, now = Date.now()) {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin') || '';
  const ok = allowedOrigins(env).includes(origin);
  const route = url.pathname === '/v1/replay' || url.pathname === '/v1/snapshot' || url.pathname === '/v1/error' || url.pathname === '/v1/config';
  if (!route) return respond(404, { error: 'not found' }, ok ? origin : null);
  if (url.pathname === '/v1/config' && request.method !== 'GET' && request.method !== 'OPTIONS') return respond(405, { error: 'method not allowed' }, ok ? origin : null);
  if (url.pathname === '/v1/config' && request.method === 'GET') {
    // Public and read-only: any origin may fetch it, but only the site's gets CORS headers.
    try { return await handleConfig(env, ok ? origin : null, now); } catch { return respond(500, { error: 'internal error' }, ok ? origin : null); }
  }
  if (request.method === 'OPTIONS') {
    if (!ok) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: {
      'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' } });
  }
  if (request.method !== 'POST') return respond(405, { error: 'method not allowed' }, ok ? origin : null);
  if (!ok) return respond(403, { error: 'origin not allowed' }, null);
  try {
    if (url.pathname === '/v1/replay') return await handleReplay(request, env, origin, now);
    if (url.pathname === '/v1/snapshot') return await handleSnapshot(request, env, origin, now);
    if (url.pathname === '/v1/error') return await handleError(request, env, origin, now);
    return respond(405, { error: 'method not allowed' }, origin);
  } catch {
    // No details: an exception message could echo request content into a log.
    return respond(500, { error: 'internal error' }, origin);
  }
}

export default {
  async fetch(request, env) { return handle(request, env); },
};
