// SPDX-License-Identifier: GPL-3.0-or-later
// Opt-in gameplay dataset: consent, session ID, match-end replay upload and watchdog snapshots.
// docs/PRIVACY.md says what is collected and why; docs/DATASET.md ("Field collection") has the
// formats; relay/ is the receiving end.
//
// KILL SWITCH. This file (and dataset-replay.js) is shipped, and its <script> tag written into the
// page, ONLY by a static build made with DATASET_RELAY_URL set (scripts/build-static.mjs). Without
// it the page has no toggle, no window.gxDataset and no code that could send anything.
//
// CONSENT. Off by default. The choice lives in localStorage "gx-dataset-consent" (per browser).
// Turning it on creates a random 128-bit session ID (crypto.getRandomValues) that tags every
// upload and is shown in the About panel, so a player can ask for that data to be deleted. Turning
// it off stops all sending at once (queued uploads are dropped, in-flight ones aborted); turning
// it on again creates a NEW session ID. The last few withdrawn IDs stay listed in the panel for
// deletion requests. With consent off this file makes no network request at all.
//
// MATCH END. The engine closes the replay (RecorderClass::stopRecording: frame count written into
// the header, file closed) and immediately calls window.gxFlushUserData() through
// MAIN_THREAD_EM_ASM, while its own thread waits. We wrap that function and read
// /gxuser/Replays/00000000.rep right there, before the next match can overwrite it. Skirmish,
// multiplayer, a victory and a quit all end through stopRecording. A 5 s poll of the 18-byte header
// is the fallback. A replay counts as finished when its header frame count is non-zero; the replay
// already on disk when the page loaded (an earlier session's) is never sent, and neither is one
// that finished while consent was off.
//
// WHAT IS SENT per match: the replay anonymised by dataset-replay.js (names -> P1..P8, addresses
// -> placeholders, typed beacon text blanked, local clock -> UTC), gzipped, plus a JSON sidecar
// (schema: relay/src/schema.mjs checkSidecar). Never chat, room keys, host codes, lobby names,
// IP addresses, typed text or file paths. Requests carry no cookies and no Referer (the page URL
// can hold an invite link).
//
// DELIVERY. A bounded, memory-only retry queue; on pagehide, what is left and small enough goes
// out with fetch(keepalive). Anything still queued when the tab closes is lost, by design.
(function () {
  'use strict';
  var cfg = window.__gxDatasetCfg;
  if (!cfg || !cfg.relay || window.gxDataset) return;
  var RELAY = String(cfg.relay).replace(/\/+$/, '');

  // ---- DRAFT consent text (owner approval pending). The ONE place it lives. ------------------
  var TEXT = {
    toggle: 'Share anonymous gameplay data (match replays) to help research and train game-playing AI',
    note: [
      'Off unless you turn it on. When on, at the end of each match this browser sends the match replay ' +
        '(the game’s own record of every order given, so the match can be re-simulated) with player ' +
        'names replaced by P1…P8, plus the map, factions, build and browser name and version. If the ' +
        'input watchdog detects that clicks are being lost, it may also send a short technical snapshot ' +
        '(at most 3 per page load).',
      'Never sent: your name, chat, room keys or host codes, IP addresses, anything you type, file names.',
      'Why: to study how the game is played and to train and evaluate game-playing AI; the data may be ' +
        'published as a research dataset.',
      'Where: Cloudflare R2 storage, then moved monthly to the maintainer’s own storage. Uploads are tagged ' +
        'only with a random session ID. Kept as long as the dataset is useful.',
      'Turning this off stops sending immediately; turning it on again starts a new session ID. To have the ' +
        'data of a session deleted, send its ID (below) to the maintainer (contact: fadilabib.com).',
    ],
    session: 'Session ID (quote it to have this data deleted): ',
    previous: 'Earlier session IDs: ',
  };

  var KEY = 'gx-dataset-consent';
  var FORMAT = 1;
  var REPLAY_PATH = '/gxuser/Replays/00000000.rep';
  var MIN_FRAMES = 300;                 // 10 s of game time: shorter "matches" are not worth keeping
  var MAX_GZ = 2 * 1024 * 1024;         // relay limit (relay/src/schema.mjs LIMITS.replayGzBytes)
  var MAX_RAW = 16 * 1024 * 1024;       // relay limit (relay/src/schema.mjs LIMITS.replayRawBytes)
  var SNAP_MAX = 64 * 1024;             // relay limit for a snapshot request body
  var SNAP_PER_PAGE = 3;
  var KEEPALIVE_BUDGET = 60000;         // browsers cap in-flight keepalive bodies at 64 KiB in total
  var QUEUE_ITEMS = 4, QUEUE_BYTES = 4 * 1024 * 1024;
  var RETRY_MS = [5000, 30000, 120000, 600000];
  var POLL_MS = 5000;

  var stats = { replaysSeen: 0, replaysQueued: 0, sent: 0, failed: 0, dropped: 0, skipped: 0, snapshots: 0, snapshotsDropped: 0, lastError: '' };
  var queue = [];                       // { kind, size, attempts, timer, inflight, abort, body() }
  var snapsThisPage = 0;
  var log = function (m) { try { console.log('[gxdataset] ' + m); } catch (e) {} };

  // ---- consent + session ------------------------------------------------------------------------
  function hex(bytes) { var s = ''; for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16); return s; }
  function load() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
    if (!s || typeof s !== 'object') s = { on: false };
    if (s.on && !/^[0-9a-f]{32}$/.test(s.session || '')) s = { on: false, prev: s.prev };
    if (!Array.isArray(s.prev)) s.prev = [];
    s.prev = s.prev.filter(function (x) { return /^[0-9a-f]{32}$/.test(x); }).slice(0, 3);
    return s;
  }
  function save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); return true; } catch (e) { return false; } }
  function consent() { var s = load(); return s.on ? s.session : null; }
  function setConsent(on) {
    var s = load();
    if (on && !s.on) {
      var b = new Uint8Array(16); crypto.getRandomValues(b);
      s = { on: true, session: hex(b), since: new Date().toISOString().slice(0, 10), prev: s.prev };
      if (!save(s)) { log('cannot store consent (storage blocked); staying off'); render(); return; }
      log('consent on');
    } else if (!on && s.on) {
      s = { on: false, prev: [s.session].concat(s.prev).slice(0, 3) };
      save(s);
      dropAll('consent withdrawn');
      log('consent off');
    }
    render();
  }

  // ---- About panel row --------------------------------------------------------------------------
  function el(tag, text) { var e = document.createElement(tag); if (text != null) e.textContent = text; return e; }
  function render() {
    var row = document.getElementById('gxdatasetrow');
    if (!row) return;
    var s = load();
    row.textContent = '';
    var label = el('label'); label.style.cssText = 'display:flex;gap:6px;align-items:flex-start;cursor:pointer';
    var box = el('input'); box.type = 'checkbox'; box.id = 'gxdataset'; box.checked = !!s.on;
    box.addEventListener('change', function () { setConsent(box.checked); });
    label.appendChild(box); label.appendChild(el('span', TEXT.toggle));
    row.appendChild(label);
    var det = el('details'); det.appendChild(el('summary', 'What is collected, why, and how to delete it'));
    TEXT.note.forEach(function (p) { var d = el('div', p); d.style.margin = '4px 0'; det.appendChild(d); });
    row.appendChild(det);
    if (s.on) { var id = el('div', TEXT.session); id.id = 'gxdatasetid'; id.appendChild(el('code', s.session)); row.appendChild(id); }
    if (s.prev.length) { var pv = el('div', TEXT.previous); pv.id = 'gxdatasetprev'; pv.appendChild(el('code', s.prev.join(' '))); row.appendChild(pv); }
  }

  // ---- facts for the sidecar --------------------------------------------------------------------
  function build() {
    var b = window.__gxBuild || {};
    var r = function (v) { return /^[0-9a-f]{7,40}$/.test(v || '') ? v : '?'; };
    return { game: r(b.game), engine: r(b.engine), dx8wasm: r(b.sdk), date: /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : '1970-01-01' };
  }
  function browser() {
    var name = '', ver = '';
    try {
      var ua = navigator.userAgentData;
      if (ua && ua.brands) {
        var pref = ['Microsoft Edge', 'Google Chrome', 'Opera', 'Brave', 'Chromium'], pick = null;
        pref.forEach(function (p) { ua.brands.forEach(function (b) { if (!pick && b.brand === p) pick = b; }); });
        if (pick) { name = pick.brand; ver = String(pick.version).split('.')[0]; }
      }
    } catch (e) {}
    if (!name) {
      var s = navigator.userAgent || '', m;
      if ((m = s.match(/Edg\/(\d+)/))) { name = 'Microsoft Edge'; ver = m[1]; }
      else if ((m = s.match(/Firefox\/(\d+)/))) { name = 'Firefox'; ver = m[1]; }
      else if ((m = s.match(/Chrome\/(\d+)/))) { name = 'Chrome'; ver = m[1]; }
      else if ((m = s.match(/Version\/(\d+).*Safari/))) { name = 'Safari'; ver = m[1]; }
    }
    return { family: name || 'Other', version: /^\d{1,4}$/.test(ver) ? ver : '' };
  }
  function sha256hex(bytes) { return crypto.subtle.digest('SHA-256', bytes).then(function (d) { return hex(new Uint8Array(d)); }); }
  function utf8(s) { return new TextEncoder().encode(s); }
  function gzip(bytes) {
    return new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
      .then(function (b) { return new Uint8Array(b); });
  }

  // ---- delivery -----------------------------------------------------------------------------------
  function dropAll(why) {
    queue.forEach(function (it) { clearTimeout(it.timer); if (it.abort) try { it.abort.abort(); } catch (e) {} });
    if (queue.length) log('dropped ' + queue.length + ' queued upload(s): ' + why);
    stats.dropped += queue.length;
    queue = [];
  }
  function enqueue(it) {
    it.attempts = 0;
    queue.push(it);
    var bytes = queue.reduce(function (a, x) { return a + x.size; }, 0);
    while (queue.length > QUEUE_ITEMS || (bytes > QUEUE_BYTES && queue.length > 1)) {
      var old = queue.shift(); clearTimeout(old.timer); bytes -= old.size; stats.dropped++;
      log('queue full: dropped the oldest ' + old.kind);
    }
    send(it, false);
  }
  function remove(it) { var i = queue.indexOf(it); if (i >= 0) queue.splice(i, 1); }
  function send(it, keepalive) {
    if (it.inflight || queue.indexOf(it) < 0) return;
    if (!consent()) { remove(it); stats.dropped++; return; }
    it.inflight = true; it.attempts++;
    it.abort = (typeof AbortController === 'function' && !keepalive) ? new AbortController() : null;
    var init = { method: 'POST', body: it.body(), mode: 'cors', credentials: 'omit', cache: 'no-store',
      referrerPolicy: 'no-referrer', keepalive: !!keepalive };
    if (it.abort) init.signal = it.abort.signal;
    fetch(RELAY + it.path, init).then(function (r) {
      it.inflight = false;
      // 409: the relay already holds this object (a retry whose first answer was lost): done.
      if (r.ok || r.status === 409) { remove(it); stats.sent++; log('sent ' + it.kind + ' (' + r.status + ')'); return; }
      if (r.status === 429 || r.status >= 500) return retry(it, 'HTTP ' + r.status);
      remove(it); stats.failed++; stats.lastError = it.kind + ' HTTP ' + r.status; log('relay refused ' + it.kind + ': HTTP ' + r.status);
    }, function (e) { it.inflight = false; retry(it, (e && e.name) || 'network error'); });
  }
  function retry(it, why) {
    if (queue.indexOf(it) < 0) return;
    if (it.attempts > RETRY_MS.length) { remove(it); stats.failed++; stats.lastError = it.kind + ' ' + why; log('giving up on ' + it.kind + ': ' + why); return; }
    var ms = RETRY_MS[it.attempts - 1];
    log(it.kind + ' failed (' + why + '); retry in ' + Math.round(ms / 1000) + ' s');
    clearTimeout(it.timer);
    it.timer = setTimeout(function () { send(it, false); }, ms);
  }
  var flushedOnHide = false;
  function flushOnHide() {
    if (flushedOnHide || !queue.length || !consent()) return;
    flushedOnHide = true;
    var budget = KEEPALIVE_BUDGET;
    queue.slice().forEach(function (it) {
      if (it.inflight || it.size > budget) return;
      budget -= it.size; clearTimeout(it.timer);
      send(it, true);
    });
  }
  window.addEventListener('pagehide', flushOnHide);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushOnHide(); else flushedOnHide = false; });

  // ---- match end ----------------------------------------------------------------------------------
  var baselineTaken = false, baselineStart = null, handled = {};
  function FS() { return window.Module && window.Module.FS; }
  function readHead() {
    var fs = FS(); if (!fs) return null;
    var st;
    try { st = fs.open(REPLAY_PATH, 'r'); } catch (e) { return { missing: true }; }
    try {
      var b = new Uint8Array(18), n = fs.read(st, b, 0, 18, 0);
      if (n < 18 || String.fromCharCode.apply(null, b.subarray(0, 6)) !== 'GENREP') return { missing: true };
      var dv = new DataView(b.buffer);
      return { start: dv.getInt32(6, true), frames: dv.getUint32(14, true) };
    } catch (e) { return null; } finally { try { fs.close(st); } catch (e) {} }
  }
  function check(why) {
    if (!FS() || window.gxUserDataState === 'pending') return;
    var h = readHead(); if (!h) return;
    if (!baselineTaken) { baselineTaken = true; baselineStart = h.missing ? null : h.start; return; }
    if (h.missing || h.frames === 0 || h.start === baselineStart || handled[h.start]) return;
    handled[h.start] = true;
    stats.replaysSeen++;
    var session = consent();
    if (!session) { stats.skipped++; return; }                     // finished while consent was off
    if (h.frames < MIN_FRAMES) { stats.skipped++; log('match too short (' + h.frames + ' frames); not sent'); return; }
    var raw;
    try { raw = FS().readFile(REPLAY_PATH); } catch (e) { stats.failed++; return; }
    log('match finished (' + h.frames + ' frames, ' + why + ')');
    prepare(raw, h.start, session).catch(function (e) { stats.failed++; stats.lastError = 'prepare: ' + (e && e.message); log('not sent: ' + (e && e.message)); });
  }
  function prepare(raw, startTime, session) {
    var a = window.GXDatasetReplay.anonymise(new Uint8Array(raw));    // throws -> nothing is sent
    var info = a.info;
    return Promise.all([
      sha256hex(utf8(session + '\n' + startTime + '\n' + info.gameOptions)),
      sha256hex(utf8(info.gameOptions)),
      sha256hex(a.bytes),
      gzip(a.bytes),
    ]).then(function (r) {
      if (consent() !== session) { stats.dropped++; return; }          // withdrawn meanwhile
      var gz = r[3];
      if (gz.length > MAX_GZ || a.bytes.length > MAX_RAW) { stats.skipped++; log('replay too large to send (' + gz.length + ' bytes gzipped)'); return; }
      var sidecar = JSON.stringify({
        formatVersion: FORMAT, session: session, matchId: r[0].slice(0, 32), gameKey: r[1].slice(0, 32), build: build(),
        map: info.map.replace(/[^\x20-\x7e]/g, '?').slice(0, 160), slots: info.slots, humans: info.humans, localSlot: info.localSlot,
        frames: info.frames, desync: info.desync, quitEarly: info.quitEarly, gameMode: info.gameMode, difficulty: info.difficulty,
        commands: info.commands, replayBytes: a.bytes.length, replaySha256: r[2], browser: browser(),
      });
      var blob = new Blob([gz], { type: 'application/gzip' });
      stats.replaysQueued++;
      enqueue({ kind: 'replay', path: '/v1/replay', size: gz.length + sidecar.length + 400, body: function () {
        var fd = new FormData(); fd.append('sidecar', sidecar); fd.append('replay', blob, 'replay.rep.gz'); return fd;
      } });
    });
  }
  // Wrap the engine's flush hook (user-data.js defines it; this script loads after it).
  var origFlush = window.gxFlushUserData;
  window.gxFlushUserData = function () {
    var r = typeof origFlush === 'function' ? origFlush.apply(this, arguments) : undefined;
    try { check('engine'); } catch (e) {}
    return r;
  };
  setInterval(function () { try { check('poll'); } catch (e) {} }, POLL_MS);

  // ---- snapshots (R7 producers call this) ---------------------------------------------------------
  function clean(v, depth) {
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v === 'string') {
      var s = v;
      try { if (window.gxProblem && window.gxProblem.scrub) s = window.gxProblem.scrub(s); } catch (e) {}
      return s.length > 2000 ? s.slice(0, 2000) : s;
    }
    if (depth >= 8 || typeof v !== 'object') return undefined;
    if (Array.isArray(v)) return v.slice(0, 200).map(function (x) { var c = clean(x, depth + 1); return c === undefined ? null : c; });
    var o = {}, n = 0;
    Object.keys(v).forEach(function (k) {
      if (n >= 200 || !/^[A-Za-z0-9_.:@#$ -]{1,64}$/.test(k)) return;
      var c = clean(v[k], depth + 1); if (c !== undefined) { o[k] = c; n++; }
    });
    return o;
  }
  function snapshot(obj) {
    try {
      var session = consent();
      if (!session || !obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
      if (snapsThisPage >= SNAP_PER_PAGE) { stats.snapshotsDropped++; return false; }
      var text = JSON.stringify({ formatVersion: FORMAT, session: session, build: build(), browser: browser(), t: Date.now(), snapshot: clean(obj, 0) });
      var size = utf8(text).length;
      if (size > SNAP_MAX) { stats.snapshotsDropped++; return false; }
      snapsThisPage++; stats.snapshots++;
      enqueue({ kind: 'snapshot', path: '/v1/snapshot', size: size, body: function () { return new Blob([text], { type: 'text/plain;charset=UTF-8' }); } });
      return true;
    } catch (e) { return false; }
  }

  window.gxDataset = {
    snapshot: snapshot,
    // Read-only view for DevTools and tests. Consent can only be changed by the About panel toggle.
    state: function () { var s = load(); return { on: !!s.on, session: s.on ? s.session : null, queued: queue.length, stats: JSON.parse(JSON.stringify(stats)) }; },
    relay: RELAY,
    text: TEXT,
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render); else render();
})();
