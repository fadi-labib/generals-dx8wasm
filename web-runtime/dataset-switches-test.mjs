// SPDX-License-Identifier: GPL-3.0-or-later
// Per-stream switch resolution (web/dataset-switches.js): the build ceiling, the relay's remote
// config and the player's choices combine so that nothing can raise what a lower layer lowered.
// Engine-free, no browser. Usage: node web-runtime/dataset-switches-test.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { gameHtml } from '../web/game-html.mjs';
const S = createRequire(import.meta.url)('../web/dataset-switches.js');

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('  ok  ' + name); };
const mk = (mode = 'on', sample = 1, extra = {}) => ({ mode, sample, ...extra });
const ceil = (over = {}) => ({ streams: { errors: mk(), watchdog: mk(), replays: mk(), result: mk(), ...over } });
const remote = (over = {}) => ceil(over);
const none = { off: [], on: [] };
const d0 = { errors: 0, watchdog: 0, replays: 0, result: 0 };

t('all on, draw 0: every stream active', () => {
  const r = S.resolve(ceil(), remote(), none, d0);
  for (const k of ['errors', 'watchdog', 'replays', 'result']) assert.equal(r[k].active, true, k);
});
t('remote on cannot raise ceiling optin', () => {
  const r = S.resolve(ceil({ replays: mk('optin') }), remote({ replays: mk('on') }), none, d0);
  assert.equal(r.replays.mode, 'optin'); assert.equal(r.replays.active, false);
});
t('optin is active only when the player ticked it', () => {
  const c = ceil({ replays: mk('optin') });
  assert.equal(S.resolve(c, remote(), { off: [], on: ['replays'] }, d0).replays.active, true);
  assert.equal(S.resolve(c, remote(), { off: ['replays'], on: [] }, d0).replays.active, false);
  assert.equal(S.resolve(c, remote(), none, d0).replays.active, false);
});
t('a stream in both choices.off and choices.on: off wins (optin and on)', () => {
  const both = { off: ['replays', 'errors'], on: ['replays', 'errors'] };
  const r = S.resolve(ceil({ replays: mk('optin') }), remote(), both, d0);
  assert.equal(r.replays.active, false); assert.equal(r.errors.active, false);
});
t('choices.on does not activate an on stream the player switched off, nor an off stream', () => {
  const r = S.resolve(ceil({ errors: mk('off') }), remote(), { off: [], on: ['errors'] }, d0);
  assert.equal(r.errors.active, false);
});
t('remote off beats ceiling on', () => {
  const r = S.resolve(ceil(), remote({ errors: mk('off') }), none, d0);
  assert.equal(r.errors.mode, 'off'); assert.equal(r.errors.active, false);
});
t('remote null (fetch failed) -> ceiling alone', () => {
  const r = S.resolve(ceil({ watchdog: mk('on', 0.5) }), null, none, { ...d0, watchdog: 0.4 });
  assert.equal(r.watchdog.sample, 0.5); assert.equal(r.watchdog.active, true); assert.equal(r.errors.active, true);
});
t('sample: min of ceiling and remote', () => {
  assert.equal(S.resolve(ceil({ replays: mk('on', 0.5) }), remote({ replays: mk('on', 1) }), none, d0).replays.sample, 0.5);
  assert.equal(S.resolve(ceil(), remote({ replays: mk('on', 0.25) }), none, d0).replays.sample, 0.25);
});
t('draw 0.7 with sample 0.5 -> inactive; sample 0 never active', () => {
  const r = S.resolve(ceil({ replays: mk('on', 0.5), errors: mk('on', 0) }), remote(), none, { ...d0, replays: 0.7 });
  assert.equal(r.replays.active, false); assert.equal(r.errors.active, false);
});
t('choices.off replays -> only replays inactive', () => {
  const r = S.resolve(ceil(), remote(), { off: ['replays'], on: [] }, d0);
  assert.equal(r.replays.active, false);
  for (const k of ['errors', 'watchdog', 'result']) assert.equal(r[k].active, true, k);
});
t('modes: intersection, order of ceiling', () => {
  const c = ceil({ replays: mk('on', 1, { modes: ['skirmish', 'multiplayer'] }) });
  const r = S.resolve(c, remote({ replays: mk('on', 1, { modes: ['skirmish', 'campaign'] }) }), none, d0);
  assert.deepEqual(r.replays.modes, ['skirmish']);
});
t('minFrames: max; maxPerTab: min', () => {
  const c = ceil({ replays: mk('on', 1, { minFrames: 300 }), errors: mk('on', 1, { maxPerTab: 20 }) });
  const r = S.resolve(c, remote({ replays: mk('on', 1, { minFrames: 0 }), errors: mk('on', 1, { maxPerTab: 5 }) }), none, d0);
  assert.equal(r.replays.minFrames, 300); assert.equal(r.errors.maxPerTab, 5);
  const r2 = S.resolve(c, remote({ replays: mk('on', 1, { minFrames: 900 }), errors: mk('on', 1, { maxPerTab: 50 }) }), none, d0);
  assert.equal(r2.replays.minFrames, 900); assert.equal(r2.errors.maxPerTab, 20);
});
t('ceiling extras default to the relay defaults', () => {
  const r = S.resolve(ceil(), null, none, d0);
  assert.equal(r.errors.maxPerTab, 20); assert.equal(r.replays.minFrames, 300);
  assert.deepEqual(r.replays.modes, ['skirmish', 'multiplayer']);
});
t('malformed remote stream is treated as absent for that stream only', () => {
  const r = S.resolve(ceil(), { streams: { replays: 'yes', errors: mk('off') } }, none, d0);
  assert.equal(r.replays.active, true); assert.equal(r.errors.active, false);
  for (const bad of [{ streams: 5 }, 'x', [], { streams: { replays: { mode: 'sure', sample: 'a' } } }]) {
    assert.equal(S.resolve(ceil(), bad, none, d0).replays.active, true);
  }
});
t('missing/garbage ceiling or draw never throws; missing draw is inactive', () => {
  assert.equal(S.resolve(null, null, none, d0).errors.active, true);
  assert.equal(S.resolve(ceil(), null, none, {}).errors.active, false);
  assert.equal(S.resolve(ceil(), null, null, d0).errors.active, true);
});

const store = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m }; };
const withLS = (ls, fn) => { const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'); Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true });
  try { fn(); } finally { if (old) Object.defineProperty(globalThis, 'localStorage', old); else delete globalThis.localStorage; } };
t('loadChoices: defaults when empty, corrupt, or localStorage throws', () => {
  withLS(store(), () => assert.deepEqual(S.loadChoices(), { off: [], on: [], all: false, notice: false }));
  withLS(store({ 'gx-data-choices': '{nope' }), () => assert.deepEqual(S.loadChoices(), { off: [], on: [], all: false, notice: false }));
  const boom = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
  withLS(boom, () => { assert.deepEqual(S.loadChoices(), { off: [], on: [], all: false, notice: false }); assert.equal(S.saveChoices({ off: [], on: [] }), false); });
});
t('save/load round trip, v1 shape, malformed names dropped', () => {
  const ls = store();
  withLS(ls, () => {
    assert.equal(S.saveChoices({ off: ['replays', 'Bad Name', 7, '', 'x'.repeat(33), 'replays'], on: ['result'], notice: true }), true);
    assert.deepEqual(JSON.parse(ls.m.get('gx-data-choices')), { v: 1, off: ['replays'], on: ['result'], notice: 1 });
    assert.deepEqual(S.loadChoices(), { off: ['replays'], on: ['result'], all: false, notice: true });
  });
});
t('unknown (future) stream names survive load -> save, bounded to 32', () => {
  const ls = store({ 'gx-data-choices': JSON.stringify({ v: 1, off: ['perf', 'replays', 'setup'], on: ['visits'], notice: 1 }) });
  withLS(ls, () => {
    const c = S.loadChoices();
    assert.deepEqual(c, { off: ['perf', 'replays', 'setup'], on: ['visits'], all: false, notice: true });
    c.off.push('errors'); assert.equal(S.saveChoices(c), true);
    assert.deepEqual(JSON.parse(ls.m.get('gx-data-choices')), { v: 1, off: ['perf', 'replays', 'setup', 'errors'], on: ['visits'], notice: 1 });
  });
  const many = Array.from({ length: 50 }, (_, i) => 's' + i);
  withLS(store({ 'gx-data-choices': JSON.stringify({ v: 1, off: many, on: [] }) }), () => assert.equal(S.loadChoices().off.length, 32));
});
t('all: every stream off whatever off lists (so also streams a later page adds); survives load -> save', () => {
  const r = S.resolve(ceil(), remote(), { off: [], on: ['replays'], all: true }, d0);
  for (const k of ['errors', 'watchdog', 'replays', 'result']) assert.equal(r[k].active, false, k);
  const ls = store();
  withLS(ls, () => {
    assert.equal(S.saveChoices({ off: ['errors'], on: [], all: true, notice: true }), true);
    assert.deepEqual(JSON.parse(ls.m.get('gx-data-choices')), { v: 1, off: ['errors'], on: [], all: 1, notice: 1 });
    const c = S.loadChoices(); assert.equal(c.all, true);
    for (const k of ['errors', 'watchdog', 'replays', 'result']) assert.equal(S.resolve(ceil(), null, c, d0)[k].active, false, k);
    S.saveChoices(c); assert.equal(JSON.parse(ls.m.get('gx-data-choices')).all, 1, 'all kept on re-save');
  });
  withLS(store({ 'gx-data-choices': '{"v":1,"off":[],"on":[],"all":true}' }), () => assert.equal(S.loadChoices().all, false, 'all must be exactly 1'));
});
t('allOff / setChoice: all-off, then ticking one box', () => {
  const c = S.allOff({ off: ['perf'], on: ['replays'], all: false, notice: false });
  assert.deepEqual(c, { off: ['perf', 'errors', 'watchdog', 'replays', 'result'], on: [], all: true, notice: true });
  S.setChoice(c, 'replays', true, 'on');
  assert.equal(c.all, false, 'ticking a box clears all');
  const r = S.resolve(ceil(), remote(), c, d0);
  assert.equal(r.replays.active, true);
  for (const k of ['errors', 'watchdog', 'result']) assert.equal(r[k].active, false, k + ' stays off explicitly');
  assert.ok(c.off.includes('perf'), 'the unknown opt-out stays');
  // with all cleared by a tick on a stream not in off: the others still get written off
  const d = { off: [], on: [], all: true, notice: true };
  S.setChoice(d, 'result', true, 'optin');
  assert.deepEqual(d, { off: ['errors', 'watchdog', 'replays'], on: ['result'], all: false, notice: true });
  // unticking while all holds keeps all
  const e = S.setChoice({ off: [], on: [], all: true, notice: true }, 'errors', false, 'on');
  assert.equal(e.all, true); assert.deepEqual(e.off, ['errors']);
});
t('loadChoices deletes the old gx-dataset-consent key and writes nothing', () => {
  const ls = store({ 'gx-dataset-consent': '{"on":true}' });
  withLS(ls, () => { S.loadChoices(); });
  assert.equal(ls.m.has('gx-dataset-consent'), false); assert.equal(ls.m.has('gx-data-choices'), false);
});
t('page template: ceiling + script order only with a relay URL; missing ceiling = default', () => {
  const base = { arguments: [], mpPrefix: 'mp/', localBroker: false, coiServiceWorker: false };
  const h = gameHtml({ ...base, datasetRelayUrl: 'https://relay.example' });
  assert.ok(h.indexOf('src="dataset-switches.js"') > 0 && h.indexOf('src="dataset-switches.js"') < h.indexOf('src="dataset.js"'));
  const cfg = JSON.parse(/__gxDatasetCfg=(\{.*?\});<\/script>/.exec(h)[1]);
  for (const k of ['errors', 'watchdog', 'replays', 'result']) assert.deepEqual([cfg.ceiling.streams[k].mode, cfg.ceiling.streams[k].sample], ['on', 1]);
  const c2 = { streams: { errors: mk('off') } };
  assert.equal(JSON.parse(/__gxDatasetCfg=(\{.*?\});<\/script>/.exec(gameHtml({ ...base, datasetRelayUrl: 'https://relay.example', datasetCeiling: c2 }))[1]).ceiling.streams.errors.mode, 'off');
  assert.ok(!/ceiling|dataset-switches/.test(gameHtml(base)));
});
console.log(`PASS: dataset switches -- ${n} checks`);
