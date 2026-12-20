// SPDX-License-Identifier: GPL-3.0-or-later
// What the relay accepts, in one place: limits, the replay sidecar schema, the snapshot envelope
// schema and the R2 key layout. Shared by the Worker (src/worker.mjs), its tests and the local
// Node relay used by the end-to-end test (local-relay.mjs), so the stub cannot drift from the
// real thing. The field list is documented in docs/DATASET.md, "Field collection".
//
// Validation is an allowlist: an unknown key anywhere is a rejection, so free-form data (names,
// text, paths) cannot ride along in a field nobody looks at.

// v2: `session` is the per-page-load tab ID, the sidecar may carry the match `result`, and
// /v1/error exists. v1 bodies were never live, so they are refused rather than translated.
export const FORMAT_VERSION = 2;
export const LIMITS = {
  replayGzBytes: 2 * 1024 * 1024,          // the gzipped replay
  replayRawBytes: 16 * 1024 * 1024,        // the replay unzipped (a 5-minute match is ~125 KB); the
                                           // relay unzips into one buffer of the declared size
  sidecarBytes: 8 * 1024,
  replayRequestBytes: 2 * 1024 * 1024 + 32 * 1024,   // multipart overhead included
  snapshotBytes: 64 * 1024,                // the whole snapshot request body
  errorBytes: 8 * 1024,                    // the whole error request body
  replaysPerMinute: 6,                     // per session, per Worker isolate
  snapshotsPerMinute: 3,
  errorsPerMinute: 10,
  replaysPerDay: 60,                       // per session, counted in R2
  snapshotsPerDay: 20,
  errorsPerDay: 50,
};

export class SchemaError extends Error {}
const bad = (m) => { throw new SchemaError(m); };

const HEX32 = /^[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const REV = /^([0-9a-f]{7,40}|\?)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

function keysExactly(o, required, optional = [], where = 'object') {
  if (!isObj(o)) bad(`${where} is not an object`);
  for (const k of required) if (!(k in o)) bad(`${where}.${k} missing`);
  for (const k of Object.keys(o)) if (!required.includes(k) && !optional.includes(k)) bad(`${where}.${k} is not allowed`);
}

export function checkBuild(b) {
  keysExactly(b, ['game', 'engine', 'dx8wasm', 'date'], [], 'build');
  for (const k of ['game', 'engine', 'dx8wasm']) if (typeof b[k] !== 'string' || !REV.test(b[k])) bad(`build.${k} is not a short revision`);
  if (typeof b.date !== 'string' || !DATE.test(b.date)) bad('build.date is not YYYY-MM-DD');
}

// Exactly the names web/dataset.js browser() can produce: a free-text field here could carry
// anything a modified client put in it.
export const BROWSER_FAMILIES = ['Microsoft Edge', 'Google Chrome', 'Opera', 'Brave', 'Chromium', 'Firefox', 'Chrome', 'Safari', 'Other'];
export function checkBrowser(b) {
  keysExactly(b, ['family', 'version'], [], 'browser');
  if (!BROWSER_FAMILIES.includes(b.family)) bad('browser.family');
  if (typeof b.version !== 'string' || !/^\d{0,4}$/.test(b.version)) bad('browser.version');
}

export function checkSession(s) {
  if (typeof s !== 'string' || !HEX32.test(s)) bad('session is not 32 lowercase hex digits');
}

const SLOT_TYPES = ['human', 'ai', 'open', 'closed'];
const AI_LEVELS = ['easy', 'medium', 'hard', 'maverick'];

export function checkSidecar(s) {
  keysExactly(s, ['formatVersion', 'session', 'matchId', 'gameKey', 'build', 'map', 'slots', 'humans', 'localSlot',
    'frames', 'desync', 'quitEarly', 'gameMode', 'difficulty', 'commands', 'replayBytes', 'replaySha256', 'browser'], ['result'], 'sidecar');
  if (s.formatVersion !== FORMAT_VERSION) bad(`formatVersion must be ${FORMAT_VERSION}`);
  checkSession(s.session);
  if (typeof s.matchId !== 'string' || !HEX32.test(s.matchId)) bad('matchId is not 32 lowercase hex digits');
  if (typeof s.gameKey !== 'string' || !HEX32.test(s.gameKey)) bad('gameKey is not 32 lowercase hex digits');
  checkBuild(s.build);
  checkBrowser(s.browser);
  if (typeof s.map !== 'string' || !/^[\x20-\x7e]{0,160}$/.test(s.map)) bad('map is not short printable ASCII');
  if (!Array.isArray(s.slots) || s.slots.length !== 8) bad('slots must list 8 slots');
  s.slots.forEach((sl, i) => {
    const w = `slots[${i}]`;
    if (!isObj(sl) || !SLOT_TYPES.includes(sl.type)) bad(`${w}.type`);
    if (sl.type === 'open' || sl.type === 'closed') keysExactly(sl, ['slot', 'type'], [], w);
    else keysExactly(sl, ['slot', 'type', 'template', 'color', 'startPos', 'team'], sl.type === 'ai' ? ['ai'] : [], w);
    if (sl.slot !== i) bad(`${w}.slot must be ${i}`);
    if (sl.type === 'ai' && !AI_LEVELS.includes(sl.ai)) bad(`${w}.ai`);
    if (sl.type === 'human' || sl.type === 'ai') {
      for (const k of ['template', 'color', 'startPos', 'team']) if (!isInt(sl[k], -2, 1000)) bad(`${w}.${k}`);
    }
  });
  const humans = s.slots.filter((x) => x.type === 'human').length;
  if (s.humans !== humans) bad('humans does not match the slot list');
  if (!isInt(s.localSlot, -1, 7)) bad('localSlot');
  if (!isInt(s.frames, 1, 0xffffffff)) bad('frames');
  if (typeof s.desync !== 'boolean' || typeof s.quitEarly !== 'boolean') bad('desync/quitEarly');
  for (const k of ['gameMode', 'difficulty']) if (!isInt(s[k], -1000, 1000)) bad(k);
  if (!isInt(s.commands, 0, 1e8)) bad('commands');
  if (!isInt(s.replayBytes, 64, LIMITS.replayRawBytes)) bad('replayBytes');
  if (typeof s.replaySha256 !== 'string' || !HEX64.test(s.replaySha256)) bad('replaySha256');
  if ('result' in s) checkResult(s.result, s.slots);
}

// The match outcome: numbers and enums only, per occupied slot, so it cannot carry a name. Each
// entry must name a human or AI slot of this very sidecar.
const OUTCOMES = ['won', 'lost', 'none'];
const RESULT_COUNTS = ['unitsBuilt', 'unitsLost', 'unitsDestroyed', 'buildingsBuilt', 'buildingsLost', 'buildingsDestroyed', 'moneyEarned', 'moneySpent'];
function checkResult(r, slots) {
  keysExactly(r, ['slots'], [], 'result');
  if (!Array.isArray(r.slots) || r.slots.length < 1 || r.slots.length > 8) bad('result.slots must list 1..8 slots');
  const seen = new Set();
  r.slots.forEach((e, i) => {
    const w = `result.slots[${i}]`;
    keysExactly(e, ['slot', 'outcome', ...RESULT_COUNTS], [], w);
    if (!isInt(e.slot, 0, 7) || seen.has(e.slot)) bad(`${w}.slot`);
    seen.add(e.slot);
    if (slots[e.slot].type !== 'human' && slots[e.slot].type !== 'ai') bad(`${w}.slot is not an occupied slot`);
    if (!OUTCOMES.includes(e.outcome)) bad(`${w}.outcome`);
    for (const k of RESULT_COUNTS) if (!isInt(e[k], 0, 1e7)) bad(`${w}.${k}`);
  });
}

// A snapshot is produced by page code (the input watchdog) as a small JSON object. Its content is
// not fixed here, but its shape is bounded: depth, key count and string length, and key names
// from a safe alphabet.
export function checkSnapshotEnvelope(e) {
  keysExactly(e, ['formatVersion', 'session', 'build', 'browser', 't', 'snapshot'], [], 'envelope');
  if (e.formatVersion !== FORMAT_VERSION) bad(`formatVersion must be ${FORMAT_VERSION}`);
  checkSession(e.session);
  checkBuild(e.build);
  checkBrowser(e.browser);
  if (!isInt(e.t, 1.5e12, 1e13)) bad('t is not a unix time in ms');
  if (!isObj(e.snapshot)) bad('snapshot is not an object');
  let nodes = 0;
  (function walk(v, depth) {
    if (++nodes > 5000) bad('snapshot has too many values');
    if (depth > 8) bad('snapshot is nested too deeply');
    if (v === null || typeof v === 'boolean') return;
    if (typeof v === 'number') { if (!Number.isFinite(v)) bad('snapshot has a non-finite number'); return; }
    if (typeof v === 'string') { if (v.length > 4000) bad('snapshot has an over-long string'); return; }
    if (Array.isArray(v)) { v.forEach((x) => walk(x, depth + 1)); return; }
    if (isObj(v)) {
      for (const k of Object.keys(v)) {
        if (!/^[A-Za-z0-9_.:@#$ -]{1,64}$/.test(k)) bad('snapshot has an unusual key');
        walk(v[k], depth + 1);
      }
      return;
    }
    bad('snapshot has an unsupported value');
  })(e.snapshot, 0);
}

// An error report from the page: one uncaught error, rejection or engine failure. Free text is
// allowed here (it is an error message) but bounded; the data is private, see docs/DATASET.md.
export const ERROR_KINDS = ['uncaught error', 'unhandled rejection', 'engine abort', 'engine error line', 'webgl context lost'];
export function checkErrorEnvelope(e) {
  keysExactly(e, ['formatVersion', 'session', 'build', 'browser', 't', 'matchId', 'frame', 'kind', 'msg', 'loc', 'stack', 'n'], [], 'error');
  if (e.formatVersion !== FORMAT_VERSION) bad(`formatVersion must be ${FORMAT_VERSION}`);
  checkSession(e.session);
  checkBuild(e.build);
  checkBrowser(e.browser);
  if (!isInt(e.t, 1.5e12, 1e13)) bad('t is not a unix time in ms');
  if (e.matchId !== null && (typeof e.matchId !== 'string' || !HEX32.test(e.matchId))) bad('matchId is not 32 lowercase hex digits or null');
  if (e.frame !== null && !isInt(e.frame, 0, 1e8)) bad('frame');
  if (!ERROR_KINDS.includes(e.kind)) bad('kind');
  for (const [k, max] of [['msg', 400], ['loc', 200], ['stack', 1200]]) if (typeof e[k] !== 'string' || e[k].length > max) bad(k);
  if (!isInt(e.n, 1, 1000)) bad('n');
}

// ---- R2 key layout (scripts/dataset-pull.sh depends on it exactly) ----------------------------
// v1/replays/<yyyy>/<mm>/<dd>/<buildShort>/<session>/<matchId>.rep.gz  (+ <matchId>.json)
// v1/snapshots/<yyyy>/<mm>/<dd>/<buildShort>/<session>/<unixms>.json
// v1/errors/<yyyy>/<mm>/<dd>/<buildShort>/<session>/<unixms>.json
// `session` is the tab ID. Every segment is in [A-Za-z0-9._-] and never starts with '.'.
export const buildShort = (build) => (REV.test(build.game) && build.game !== '?' ? build.game : 'unknown');

function day(nowMs) {
  const d = new Date(nowMs);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())}`;
}
const SAFE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
function assertSafe(key) {
  for (const seg of key.split('/')) if (!SAFE.test(seg)) throw new Error(`unsafe key segment ${JSON.stringify(seg)}`);
  return key;
}
export const sessionPrefix = (kind, nowMs, build, session) => `v1/${kind}/${day(nowMs)}/${buildShort(build)}/${session}/`;
export const replayKeys = (nowMs, sc) => {
  const base = sessionPrefix('replays', nowMs, sc.build, sc.session) + sc.matchId;
  return { rep: assertSafe(`${base}.rep.gz`), json: assertSafe(`${base}.json`) };
};
export const snapshotKey = (nowMs, env, ms) => assertSafe(`${sessionPrefix('snapshots', nowMs, env.build, env.session)}${ms}.json`);
export const errorKey = (nowMs, env, ms) => assertSafe(`${sessionPrefix('errors', nowMs, env.build, env.session)}${ms}.json`);
