// SPDX-License-Identifier: GPL-3.0-or-later
// Anonymous field data: match replays (+ match results), error reports and input-watchdog
// snapshots, on by default, each stream switchable off by the player. docs/PRIVACY.md says what is
// collected and why; docs/DATASET.md ("Field collection") has the formats; relay/ is the receiving
// end; web/dataset-switches.js decides which streams are active.
//
// KILL SWITCH. This file (with dataset-replay.js and dataset-switches.js) is shipped, and its
// <script> tag written into the page, ONLY by a static build made with DATASET_RELAY_URL set
// (scripts/build-static.mjs). Without it the page has no notice, no window.gxDataset and no code
// that could send anything.
//
// STREAMS AND SWITCHES. errors, watchdog, replays, result. A stream sends only while it is active:
// the build ceiling (window.__gxDatasetCfg.ceiling), the relay's GET /v1/config (fetched at load
// and every 10 minutes; until it first answers, or if it never does, the ceiling alone decides),
// the player's choices (localStorage gx-data-choices, written only when the player changes
// something or dismisses the notice; re-read when another tab changes them; "all":1 once "Turn all
// off" was chosen: from then on only streams the player ticked collect, including any a later page
// adds) and a per-tab random draw for sampling, each able only to lower the one before it. A 403
// or a 429 "daily budget" from the relay stops that stream for the rest of the tab.
//
// ANONYMOUS. Uploads carry a TAB ID: 128 random bits made when this script starts, kept in memory
// only, so two page loads cannot be linked and nothing identifying is stored on the device. It is
// sent in the wire field `session`. A MATCH ID = sha256(tab \n replay start time) tags a match's
// replay and the errors raised during it. Never sent: names, chat, room keys, host codes, lobby
// names, IP addresses (the relay never reads them either), typed text, file paths. Requests carry
// no cookies and no Referer (the page URL can hold an invite link).
//
// NOTICE. While any stream is active and the player has not dismissed it, a small bar says what
// is collected, with "Turn off" (every stream off, queued and in-flight uploads dropped) and
// "Details" (the About panel's data section: one checkbox per stream, "Turn all off").
//
// MATCH END. The engine closes the replay (RecorderClass::stopRecording: frame count written into
// the header, file closed) and immediately calls window.gxFlushUserData() through
// MAIN_THREAD_EM_ASM, while its own thread waits. We wrap that function and read
// /gxuser/Replays/00000000.rep right there, before the next match can overwrite it. Skirmish,
// multiplayer, a victory and a quit all end through stopRecording. A 5 s poll of the 18-byte header
// is the fallback, and also what notices a match START (a header with frame count 0) for the match
// ID. A replay counts as finished when its header frame count is non-zero; the replay already on
// disk when the page loaded (an earlier session's) is never sent, nor one that finished while the
// replays stream was inactive.
//
// WHAT A REPLAY UPLOAD HOLDS: the replay anonymised by dataset-replay.js (names -> P1..P8,
// addresses -> placeholders, typed beacon text blanked, local clock -> UTC), gzipped, plus a JSON
// sidecar (schema: relay/src/schema.mjs checkSidecar), with the match result when the engine
// reported one and the result stream is active.
//
// DELIVERY. A bounded, memory-only retry queue; on pagehide, what is left and small enough goes
// out with fetch(keepalive). Anything still queued when the tab closes is lost, by design.
(function () {
  'use strict';
  var cfg = window.__gxDatasetCfg;
  var SW = window.GXDataSwitches;
  if (!cfg || !cfg.relay || !SW || window.gxDataset) return;
  var RELAY = String(cfg.relay).replace(/\/+$/, '');
  var CEILING = cfg.ceiling || SW.defaultCeiling();
  var STREAMS = SW.STREAMS;

  // ---- the page text. docs/PRIVACY.md says the same; Task 7's page test greps both. -------------
  var TEXT = {
    notice: 'This site collects anonymous gameplay data (replays, match results, errors) to improve the game and train its AI. Nothing identifies you.',
    labels: {
      errors: 'Error reports (what broke, browser, build)',
      watchdog: 'Input watchdog snapshots',
      replays: 'Match replays (player names removed)',
      result: 'Match results and score stats',
    },
    heading: 'Anonymous gameplay data',
    plain: 'Each upload carries only a random ID that lives while this tab is open, never your name, chat, ' +
      'room keys, IP address or anything you type. Replays and match results may be published as a research ' +
      'dataset for studying the game and training game-playing AI; error reports and watchdog snapshots stay ' +
      'private. Your choices below are kept in this browser only.',
    allOff: 'Turn all off',
    privacy: 'Privacy details',
  };
  var PRIVACY_URL = 'https://github.com/fadi-labib/generals-dx8wasm/blob/main/docs/PRIVACY.md';

  var FORMAT = 2;
  var REPLAY_PATH = '/gxuser/Replays/00000000.rep';
  var MAX_GZ = 2 * 1024 * 1024;         // relay limit (relay/src/schema.mjs LIMITS.replayGzBytes)
  var MAX_RAW = 16 * 1024 * 1024;       // relay limit (relay/src/schema.mjs LIMITS.replayRawBytes)
  var SNAP_MAX = 64 * 1024;             // relay limit for a snapshot request body
  var SNAP_PER_PAGE = 3;
  var ERROR_KINDS = ['uncaught error', 'unhandled rejection', 'engine abort', 'engine error line', 'webgl context lost'];
  var ERR_CLIP = { msg: 400, loc: 200, stack: 1200 };   // relay/src/schema.mjs checkErrorEnvelope
  var FOLD_MS = 1000;                   // a repeat of the same error within this is counted, not sent
  var CONFIG_TIMEOUT_MS = 5000;
  var CONFIG_REFRESH_MS = 10 * 60 * 1000;
  var KEEPALIVE_BUDGET = 60000;         // browsers cap in-flight keepalive bodies at 64 KiB in total
  // Each stream has its own slots, and only an item of the same stream is ever evicted for a new
  // one: an error storm cannot push out (or abort) a replay. QUEUE_BYTES caps the replays' share;
  // the small streams add at most 4 x 8 KB + 3 x 64 KB on top.
  var QUEUE_ITEMS = { replays: 2, watchdog: 3, errors: 4 }, QUEUE_BYTES = 4 * 1024 * 1024;
  var ERR_PRECLIP = 4096;               // raw error text is cut to this before any scrub work
  // The pre-clip can cut a secret in two, and scrub() does not recognise the half that is left (a
  // literal secret no longer matches, a shape pattern like XXXX-XXXX no longer fits). So when the
  // cut happened, the last BOUNDARY_MARGIN characters of the scrubbed text are dropped as well: the
  // unrecognised fragment is always at the very end, and is shorter than the secret it came from.
  // 1024 is well above what scrub() matches in practice: room keys, host codes and fingerprints
  // (<= 95 chars), display names, invite links and their query values (a few hundred at most).
  // The final clips (400/200/1200/2000) are far below 4096 - 1024, so normal output is unchanged.
  var BOUNDARY_MARGIN = 1024;
  var RETRY_MS = [5000, 30000, 120000, 600000];
  var POLL_MS = 5000;

  var stats = { replaysSeen: 0, replaysQueued: 0, sent: 0, failed: 0, dropped: 0, skipped: 0, snapshots: 0, snapshotsDropped: 0, errors: 0, errorsDropped: 0, lastError: '' };
  var queue = [];                       // { stream, kind, path, size, attempts, timer, inflight, abort, body() }
  var snapsThisPage = 0, errorsThisPage = 0;
  var log = function (m) { try { console.log('[gxdataset] ' + m); } catch (e) {} };

  function hex(bytes) { var s = ''; for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16); return s; }

  // ---- tab ID, sampling draw, switches -------------------------------------------------------------
  var TAB = (function () { var b = new Uint8Array(16); crypto.getRandomValues(b); return hex(b); })();
  // One uniform [0,1) draw per stream for this tab: a sampled stream is either on or off for the
  // whole tab, never per upload (that would bias which matches are kept).
  var DRAW = {};
  (function () { var u = new Uint32Array(STREAMS.length); crypto.getRandomValues(u); STREAMS.forEach(function (n, i) { DRAW[n] = u[i] / 4294967296; }); })();
  var remote = null, remoteState = 'pending';
  var choices = SW.loadChoices();      // also removes the old gx-dataset-consent key
  var stopped = {};                    // stream -> why the relay stopped it for this tab
  var resolved = SW.resolve(CEILING, null, choices, DRAW);
  function active(stream) { return !stopped[stream] && !!resolved[stream] && resolved[stream].active; }
  function anyActive() { return STREAMS.some(active); }
  // Re-resolve after any change, drop what a now-inactive stream still has queued, redraw the UI.
  function update() {
    resolved = SW.resolve(CEILING, remote, choices, DRAW);
    STREAMS.forEach(function (n) { if (!active(n)) dropStream(n, 'stream inactive'); });
    render();
  }
  function stopStream(stream, why) {
    if (stopped[stream]) return;
    stopped[stream] = why;
    log(stream + ' stopped for this tab: ' + why);
    update();
  }
  // In memory first, so a choice holds for the tab even when localStorage refuses to save it.
  // The rules (and "Turn all off" -> "all":1) are dataset-switches.js setChoice / allOff.
  function choose(stream, on) {
    SW.setChoice(choices, stream, on, resolved[stream] && resolved[stream].mode);
    SW.saveChoices(choices);
    update();
  }
  function allOff() {
    SW.allOff(choices);
    SW.saveChoices(choices);
    update();
    log('every stream turned off');
  }
  function dismissNotice() { choices.notice = true; SW.saveChoices(choices); render(); }

  function loadConfig() {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, CONFIG_TIMEOUT_MS);
    var init = { method: 'GET', mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' };
    if (ctl) init.signal = ctl.signal;
    fetch(RELAY + '/v1/config', init).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (j) {
      clearTimeout(timer);
      var merged = SW.mergeRemote(remote, j);
      if (!merged) { remoteState = 'failed'; log('config reply not readable; keeping the last good one'); return; }
      remote = merged;
      remoteState = 'ok';
      update();
    }, function (e) {
      clearTimeout(timer);
      remoteState = 'failed';
      log('config not available (' + ((e && e.message) || 'network error') + '); ' + (remote ? 'keeping the last good one' : 'using the build ceiling'));
    });
  }

  // ---- notice bar and About panel row -----------------------------------------------------------
  function el(tag, text, id) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (id) e.id = id; return e; }
  var BTN = 'font:12px system-ui;cursor:pointer;margin-left:6px';
  function renderNotice() {
    var bar = document.getElementById('gxdatanotice');
    var want = anyActive() && !choices.notice;
    if (!want) { if (bar) bar.parentNode.removeChild(bar); return; }
    if (bar || !document.body) return;
    bar = el('div', null, 'gxdatanotice');
    bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Data collection notice');
    // Bottom-left: the About button owns the bottom-right corner; z-index above the wizard (60).
    bar.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:99;max-width:min(560px,calc(100vw - 48px));' +
      'background:#0b0f17f2;color:#dfe6f2;font:12px system-ui,sans-serif;padding:6px 8px;border-radius:6px;' +
      'border:1px solid #fff3;display:flex;align-items:center;flex-wrap:wrap;gap:4px';
    // Clicks on the bar must not reach the game canvas underneath.
    bar.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    var txt = el('span', TEXT.notice, 'gxdatanoticetext'); txt.style.flex = '1 1 260px';
    var off = el('button', 'Turn off', 'gxdataoff'); off.style.cssText = BTN;
    var det = el('button', 'Details', 'gxdatadetails'); det.style.cssText = BTN;
    var x = el('button', '\u2715', 'gxdataclose'); x.style.cssText = BTN; x.title = 'Close'; x.setAttribute('aria-label', 'Close');
    off.addEventListener('click', allOff);
    det.addEventListener('click', function () {
      dismissNotice();
      var ab = document.getElementById('gxabout'), row = document.getElementById('gxdatasetrow');
      if (ab) ab.hidden = false;
      if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
    });
    x.addEventListener('click', dismissNotice);
    bar.appendChild(txt); bar.appendChild(off); bar.appendChild(det); bar.appendChild(x);
    document.body.appendChild(bar);
  }
  function renderRow() {
    var row = document.getElementById('gxdatasetrow');
    if (!row) return;
    row.textContent = '';
    row.appendChild(el('b', TEXT.heading));
    var shown = 0;
    STREAMS.forEach(function (n) {
      var r = resolved[n];
      // A stream switched off by the build, the relay, or a relay refusal has nothing to choose.
      if (!r || r.mode === 'off' || stopped[n]) return;
      shown++;
      var line = el('div'); line.style.cssText = 'display:flex;gap:6px;align-items:center;margin:3px 0';
      var box = el('input', null, 'gxdata-' + n); box.type = 'checkbox';
      box.checked = choices.off.indexOf(n) < 0 && ((r.mode === 'on' && !choices.all) || choices.on.indexOf(n) >= 0);
      box.addEventListener('change', function () { choose(n, box.checked); });
      var lab = el('label', TEXT.labels[n]); lab.htmlFor = box.id; lab.style.cursor = 'pointer';
      line.appendChild(box); line.appendChild(lab);
      row.appendChild(line);
    });
    if (shown) {
      var b = el('button', TEXT.allOff, 'gxdataalloff');
      b.addEventListener('click', allOff);
      row.appendChild(b);
    }
    var p = el('div', TEXT.plain); p.style.margin = '4px 0';
    row.appendChild(p);
    var a = el('a', TEXT.privacy); a.href = PRIVACY_URL; a.target = '_blank'; a.rel = 'noopener';
    row.appendChild(a);
  }
  function render() { renderNotice(); renderRow(); }

  // ---- facts for the sidecar and envelopes ------------------------------------------------------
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
  function matchIdFor(start) { return sha256hex(utf8(TAB + '\n' + start)).then(function (h) { return h.slice(0, 32); }); }
  function gzip(bytes) {
    return new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
      .then(function (b) { return new Uint8Array(b); });
  }

  // ---- delivery -----------------------------------------------------------------------------------
  function dropItem(it) {
    clearTimeout(it.timer);
    if (it.abort) try { it.abort.abort(); } catch (e) {}
  }
  function dropStream(stream, why) {
    var keep = [], n = 0;
    queue.forEach(function (it) { if (it.stream === stream) { dropItem(it); n++; } else keep.push(it); });
    queue = keep;
    if (stream === 'errors' && pendingErr) { clearTimeout(pendingErr.timer); pendingErr = null; n++; }
    if (n) { stats.dropped += n; log('dropped ' + n + ' queued ' + stream + ' upload(s): ' + why); }
  }
  function enqueue(it, keepalive) {
    it.attempts = 0;
    queue.push(it);
    var bytes = queue.reduce(function (a, x) { return a + x.size; }, 0);
    var mine = function () { return queue.filter(function (x) { return x.stream === it.stream; }); };
    var own = mine();
    while (own.length > (QUEUE_ITEMS[it.stream] || 1) || (bytes > QUEUE_BYTES && own.length > 1)) {
      var old = own[0]; dropItem(old); remove(old); bytes -= old.size; stats.dropped++;
      log('queue full: dropped the oldest ' + old.kind);
      own = mine();
    }
    send(it, !!keepalive);
  }
  function remove(it) { var i = queue.indexOf(it); if (i >= 0) queue.splice(i, 1); }
  function send(it, keepalive) {
    if (it.inflight || queue.indexOf(it) < 0) return;
    if (!active(it.stream)) { remove(it); stats.dropped++; return; }
    it.inflight = true; it.attempts++;
    // Keepalive sends get one too, so Turn off or an untick also stops an upload made at pagehide.
    it.abort = typeof AbortController === 'function' ? new AbortController() : null;
    var init = { method: 'POST', body: it.body(), mode: 'cors', credentials: 'omit', cache: 'no-store',
      referrerPolicy: 'no-referrer', keepalive: !!keepalive };
    if (it.abort) init.signal = it.abort.signal;
    fetch(RELAY + it.path, init).then(function (r) {
      // `inflight` stays true until the answer is decided (a 429 needs its body read first), so a
      // pagehide flush in between cannot send the same item twice.
      // 409: the relay already holds this object (a retry whose first answer was lost): done.
      if (r.status !== 429) it.inflight = false;
      if (r.ok || r.status === 409) { remove(it); stats.sent++; log('sent ' + it.kind + ' (' + r.status + ')'); return; }
      // 403 "stream off": the relay no longer takes this stream. Stop asking for this tab.
      if (r.status === 403) { remove(it); stats.failed++; stopStream(it.stream, 'relay: stream off'); return; }
      if (r.status === 429) {
        // "daily budget" is the whole site's cap for the day: stop. "slow down" / "daily limit" are
        // per-tab rates: wait and retry.
        return r.json().then(function (j) { return j && j.error; }, function () { return ''; }).then(function (why) {
          it.inflight = false;
          if (why === 'daily budget') { remove(it); stats.failed++; stopStream(it.stream, 'relay: daily budget'); return; }
          retry(it, 'HTTP 429');
        });
      }
      if (r.status >= 500) return retry(it, 'HTTP ' + r.status);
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
    var budget = KEEPALIVE_BUDGET;
    budget -= flushPendingError(true);   // the held error goes out now, with keepalive, or never
    if (flushedOnHide || !queue.length) return;
    flushedOnHide = true;
    queue.slice().forEach(function (it) {
      if (it.inflight || it.size > budget || !active(it.stream)) return;
      budget -= it.size; clearTimeout(it.timer);
      send(it, true);
    });
  }
  window.addEventListener('pagehide', flushOnHide);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushOnHide(); else flushedOnHide = false; });

  // ---- match start / end ----------------------------------------------------------------------------
  var baselineTaken = false, baselineStart = null, handled = {};
  var matchStart = null, matchId = null;
  var pendingResult = null;            // the engine's result for the match that is ending (matchResult())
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
    if (h.missing || h.start === baselineStart) return;
    if (h.frames === 0) {
      // A match is being recorded: from now on its errors carry its match ID.
      if (matchStart !== h.start) {
        matchStart = h.start; matchId = null;
        var s = h.start;
        matchIdFor(s).then(function (id) { if (matchStart === s) matchId = id; });
      }
      return;
    }
    if (handled[h.start]) return;
    handled[h.start] = true;
    if (matchStart === h.start) { matchStart = null; matchId = null; }
    var result = pendingResult; pendingResult = null;
    stats.replaysSeen++;
    var rc = resolved.replays;
    if (!active('replays')) { stats.skipped++; return; }        // finished while replays were off
    if (h.frames < rc.minFrames) { stats.skipped++; log('match too short (' + h.frames + ' frames); not sent'); return; }
    var raw;
    try { raw = FS().readFile(REPLAY_PATH); } catch (e) { stats.failed++; return; }
    log('match finished (' + h.frames + ' frames, ' + why + ')');
    prepare(raw, h.start, result).catch(function (e) { stats.failed++; stats.lastError = 'prepare: ' + (e && e.message); log('not sent: ' + (e && e.message)); });
  }
  // The engine's numbers re-checked against the relay's bounds (checkResult in schema.mjs), so a bad
  // result costs only itself, never the replay it rides with.
  var OUTCOMES = ['won', 'lost', 'none'];
  var COUNTS = ['unitsBuilt', 'unitsLost', 'unitsDestroyed', 'buildingsBuilt', 'buildingsLost', 'buildingsDestroyed', 'moneyEarned', 'moneySpent'];
  function cleanResult(r, slots) {
    if (!r || typeof r !== 'object' || !Array.isArray(r.slots) || r.slots.length < 1 || r.slots.length > 8) return null;
    var seen = {}, out = [];
    for (var i = 0; i < r.slots.length; i++) {
      var e = r.slots[i];
      if (!e || typeof e !== 'object' || Object.keys(e).length !== COUNTS.length + 2) return null;
      if (!Number.isInteger(e.slot) || e.slot < 0 || e.slot > 7 || seen[e.slot]) return null;
      if (!slots[e.slot] || (slots[e.slot].type !== 'human' && slots[e.slot].type !== 'ai')) return null;
      if (OUTCOMES.indexOf(e.outcome) < 0) return null;
      var o = { slot: e.slot, outcome: e.outcome };
      for (var k = 0; k < COUNTS.length; k++) {
        var v = e[COUNTS[k]];
        if (!Number.isInteger(v) || v < 0 || v > 1e7) return null;
        o[COUNTS[k]] = v;
      }
      seen[e.slot] = true; out.push(o);
    }
    return { slots: out };
  }
  function prepare(raw, startTime, result) {
    var a = window.GXDatasetReplay.anonymise(new Uint8Array(raw));    // throws -> nothing is sent
    var info = a.info;
    // The engine's gameMode values do not separate skirmish from multiplayer; the humans in the
    // slot list do. Campaign is not reachable in this skirmish-only build.
    var mode = info.humans > 1 ? 'multiplayer' : 'skirmish';
    if (resolved.replays.modes.indexOf(mode) < 0) { stats.skipped++; log(mode + ' replays are not collected'); return Promise.resolve(); }
    return Promise.all([
      matchIdFor(startTime),
      sha256hex(utf8(info.gameOptions)),
      sha256hex(a.bytes),
      gzip(a.bytes),
    ]).then(function (r) {
      if (!active('replays')) { stats.dropped++; return; }          // switched off meanwhile
      var gz = r[3];
      if (gz.length > MAX_GZ || a.bytes.length > MAX_RAW) { stats.skipped++; log('replay too large to send (' + gz.length + ' bytes gzipped)'); return; }
      var sc = {
        formatVersion: FORMAT, session: TAB, matchId: r[0], gameKey: r[1].slice(0, 32), build: build(),
        map: info.map.replace(/[^\x20-\x7e]/g, '?').slice(0, 160), slots: info.slots, humans: info.humans, localSlot: info.localSlot,
        frames: info.frames, desync: info.desync, quitEarly: info.quitEarly, gameMode: info.gameMode, difficulty: info.difficulty,
        commands: info.commands, replayBytes: a.bytes.length, replaySha256: r[2], browser: browser(),
      };
      var res = cleanResult(result, info.slots);
      var blob = new Blob([gz], { type: 'application/gzip' });
      var size = gz.length + JSON.stringify(sc).length + (res ? JSON.stringify(res).length + 10 : 0) + 400;
      stats.replaysQueued++;
      enqueue({ stream: 'replays', kind: 'replay', path: '/v1/replay', size: size, body: function () {
        // Built at SEND time: unticking "Match results" while this replay waits for a retry must
        // keep the result out of that retry.
        var out = {};
        Object.keys(sc).forEach(function (k) { out[k] = sc[k]; });
        if (res && active('result')) out.result = res;
        var fd = new FormData(); fd.append('sidecar', JSON.stringify(out)); fd.append('replay', blob, 'replay.rep.gz'); return fd;
      } });
    });
  }
  // The engine reports the result just before it closes the replay (RecorderClass::stopRecording,
  // recording only, never in playback), then calls gxFlushUserData(). The result rides with the
  // replay that flush finds, or with none: every engine flush clears it, so a result whose replay
  // was not picked up (too short, replays off, user data still loading) is dropped, never carried
  // over to a later match. Validation is cleanResult's, at prepare time, against that replay's slots.
  function matchResult(json) {
    try { pendingResult = typeof json === 'string' ? JSON.parse(json) : json; } catch (e) { pendingResult = null; }
  }
  window.gxMatchResult = function (jsonText) { try { matchResult(jsonText); } catch (e) {} };
  // Wrap the engine's flush hook (user-data.js defines it; this script loads after it).
  var origFlush = window.gxFlushUserData;
  window.gxFlushUserData = function () {
    try {
      var r = typeof origFlush === 'function' ? origFlush.apply(this, arguments) : undefined;
      try { check('engine'); } catch (e) {}
      return r;
    } finally { pendingResult = null; }
  };
  setInterval(function () { try { check('poll'); } catch (e) {} }, POLL_MS);

  // ---- snapshots (the input watchdog in problem-report.js calls this) -----------------------------
  // Fails CLOSED: without a working gxProblem.scrub, text is not sent at all (the caller drops the
  // snapshot or error), never sent raw.
  function Unscrubbed() {}
  function scrub(s) {
    var out;
    try { out = window.gxProblem.scrub(s); } catch (e) { throw new Unscrubbed(); }
    if (typeof out !== 'string') throw new Unscrubbed();
    return out;
  }
  function clean(v, depth) {
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v === 'string') { var s = scrubBounded(v); return s.length > 2000 ? s.slice(0, 2000) : s; }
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
      if (!active('watchdog') || !obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
      if (snapsThisPage >= SNAP_PER_PAGE) { stats.snapshotsDropped++; return false; }
      var text = JSON.stringify({ formatVersion: FORMAT, session: TAB, build: build(), browser: browser(), t: Date.now(), snapshot: clean(obj, 0) });
      var size = utf8(text).length;
      if (size > SNAP_MAX) { stats.snapshotsDropped++; return false; }
      snapsThisPage++; stats.snapshots++;
      enqueue({ stream: 'watchdog', kind: 'snapshot', path: '/v1/snapshot', size: size, body: function () { return new Blob([text], { type: 'text/plain;charset=UTF-8' }); } });
      return true;
    } catch (e) { stats.snapshotsDropped++; return false; }   // includes Unscrubbed: never sent raw
  }

  // ---- errors (problem-report.js hands every recorded error and context loss here) ----------------
  // The last logic frame the engine reported: a backwards scan of the telemetry buffer, done only
  // when an error is reported, never per frame. Bounded, so a buffer without the gauge costs little.
  function lastFrame() {
    var buf = window.gxTelemetryBuffer;
    if (!buf || !buf.length) return null;
    for (var i = buf.length - 1, n = 0; i >= 0 && n < 2000; i--, n++) {
      var line = buf[i];
      if (typeof line !== 'string' || line.indexOf('"logic.frame"') < 0) continue;
      try { var v = JSON.parse(line).v; return Number.isInteger(v) && v >= 0 && v <= 1e8 ? v : null; } catch (e) { return null; }
    }
    return null;
  }
  function preClip(s) { s = String(s == null ? '' : s); return s.length > ERR_PRECLIP ? s.slice(0, ERR_PRECLIP) : s; }
  // Pre-clip, scrub, and if the pre-clip cut anything, drop the boundary region (see BOUNDARY_MARGIN).
  function scrubBounded(s) {
    s = String(s == null ? '' : s);
    if (s.length <= ERR_PRECLIP) return scrub(s);
    var t = scrub(s.slice(0, ERR_PRECLIP));
    return t.slice(0, Math.max(0, t.length - BOUNDARY_MARGIN));
  }
  function clipText(s, n) {
    s = scrubBounded(s);
    return s.length > n ? s.slice(0, n - 1) + '\u2026' : s;
  }
  var pendingErr = null;               // the newest error, held FOLD_MS so repeats fold into its n
  // Returns the bytes handed to the queue (0 if none), for the pagehide keepalive budget.
  function flushPendingError(keepalive) {
    if (!pendingErr) return 0;
    var p = pendingErr; pendingErr = null; clearTimeout(p.timer);
    if (!active('errors')) { stats.errorsDropped++; return 0; }
    var text = JSON.stringify(p.env), size = utf8(text).length;
    enqueue({ stream: 'errors', kind: 'error', path: '/v1/error', size: size, body: function () { return new Blob([text], { type: 'text/plain;charset=UTF-8' }); } }, keepalive === true);
    return size;
  }
  // Called for every error the page records, possibly every frame: the cheap checks (stream, cap,
  // repeat of the held error on the pre-clipped raw text) come first, and only a NEW error that
  // will be sent pays for scrubbing.
  function error(rec) {
    try {
      if (!active('errors') || !rec || ERROR_KINDS.indexOf(rec.kind) < 0) return false;
      if (errorsThisPage >= resolved.errors.maxPerTab && !pendingErr) { stats.errorsDropped++; return false; }
      var raw = preClip(rec.msg), now = Date.now();
      if (pendingErr && pendingErr.kind === rec.kind && pendingErr.raw === raw && now - pendingErr.last < FOLD_MS) {
        if (pendingErr.env.n < 1000) pendingErr.env.n++;
        pendingErr.last = now;
        return true;
      }
      flushPendingError(false);
      if (errorsThisPage >= resolved.errors.maxPerTab) { stats.errorsDropped++; return false; }
      var env = { formatVersion: FORMAT, session: TAB, build: build(), browser: browser(), t: now,
        matchId: matchId, frame: matchId ? lastFrame() : null, kind: rec.kind,
        msg: clipText(rec.msg, ERR_CLIP.msg), loc: clipText(rec.loc, ERR_CLIP.loc), stack: clipText(rec.stack, ERR_CLIP.stack), n: 1 };
      errorsThisPage++; stats.errors++;
      pendingErr = { env: env, kind: rec.kind, raw: raw, last: now, timer: setTimeout(function () { flushPendingError(false); }, FOLD_MS) };
      return true;
    } catch (e) { stats.errorsDropped++; return false; }   // includes Unscrubbed: never sent raw
  }

  window.gxDataset = {
    snapshot: snapshot,
    error: error,
    matchResult: matchResult,
    // Read-only view for DevTools and tests. Choices change only through the notice and About panel.
    // streams[n].active is false too for a stream the relay stopped for this tab (see `stopped`).
    state: function () {
      var streams = JSON.parse(JSON.stringify(resolved));
      STREAMS.forEach(function (n) { if (streams[n]) streams[n].active = active(n); });
      return { tab: TAB, matchId: matchId, remote: remoteState, streams: streams, stopped: JSON.parse(JSON.stringify(stopped)),
        queued: queue.length, stats: JSON.parse(JSON.stringify(stats)) };
    },
    relay: RELAY,
    text: TEXT,
  };
  loadConfig();
  // The relay's switches are re-read while the tab stays open, so a stream the operator lowers
  // stops in long sessions too (dataset-switches.js still lets the remote only lower).
  setInterval(loadConfig, CONFIG_REFRESH_MS);
  // Choices changed in another tab of this site (Turn off there stops uploads here too).
  window.addEventListener('storage', function (e) {
    if (e.key !== SW.KEY && e.key !== null) return;     // null: the other tab cleared all storage
    choices = SW.loadChoices();
    update();
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render); else render();
})();
