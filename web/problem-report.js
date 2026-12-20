// SPDX-License-Identifier: GPL-3.0-or-later
// Problem report: turn a launch-week failure into a GitHub issue the maintainer can act on,
// without a server and without anything leaving the browser on its own.
//
// WHAT IT DOES. It keeps a few small rings in memory -- the page watchdog's [gxinput] verdicts,
// uncaught errors / unhandled rejections / engine aborts, WebGL context losses -- and, on demand,
// assembles them with coarse environment facts into a plain-text report. The player opens it from
// the About panel ("Report a problem") or from a toast that appears only when something clearly
// went wrong. The dialog shows EXACTLY the text and fields that will be prefilled into a GitHub
// issue; nothing is sent unless the player clicks "Open GitHub issue", and even then the browser
// only opens github.com in a new tab with the issue form filled in -- the player still reviews,
// edits and submits it there (or closes the tab). The issue is public.
//
// HOW THE ISSUE IS PREFILLED. GitHub's "create an issue from a URL query" accepts `template=` and
// `title=`, and for an ISSUE FORM it fills text fields (input / textarea) from query parameters
// named by each field's `id` (docs: "the id is the canonical identifier for the field in URL query
// parameter prefills"). Dropdowns are not documented as prefillable, so `where` is left to the
// player, and so is `what` (the player's own words). So the URL is
//   /issues/new?template=bug_report.yml&title=..&build=..&browser=..&gl=..&report=..
// and .github/ISSUE_TEMPLATE/bug_report.yml carries a `report` textarea for the body. GitHub
// answers 414 to an over-long URL and gives no number; ~8 KB is the practical ceiling, so the
// whole URL is kept under MAX_URL and the report is shortened (oldest ring entries first, then
// long lines, then a cut at a line boundary) to fit; "Copy report" always copies the full text.
//
// WHAT IS NEVER IN A REPORT (problem-report-test.mjs seeds each of these and asserts absence):
//   * the multiplayer display name (localStorage gx-mp-name, the #mpname box, gxLobby names);
//   * room keys, host codes, invite links and their query (?room=, &hc=, &hfp=, &hn=), the #mpkey
//     box, and anything matching the room-key / host-code shapes;
//   * certificate fingerprints (own and peers'), and IP addresses (v4 and v6);
//   * file system paths (from the game import or anywhere else) and the picked folder's name;
//   * anything the player typed: no key events are recorded and no input box is read for content
//     (the boxes above are read only to REDACT their values from free text);
//   * the page URL's query string and hash (only origin + path are reported);
//   * fingerprinting extras: only browser name + MAJOR version, OS family, screen size, DPR.
// Every free-text item (error messages, stacks, engine lines, watchdog JSON) passes scrub(), which
// removes the live values above literally and the shapes above by pattern; the final report text is
// scrubbed once more as a whole.
(function () {
  'use strict';
  if (window.gxProblem) return;

  var REPO_ISSUES = 'https://github.com/fadi-labib/generals-dx8wasm/issues/new';
  var TEMPLATE = 'bug_report.yml';
  var MAX_URL = 6000;   // github.com answered 500 above ~6900 chars (measured 2026-12-13, field report: the link failed)
  var OFF_KEY = 'gx-problem-toast-off';
  var RING = { verdicts: 20, errors: 10, glloss: 5 };
  var PAGE_BUT_NOT_SDL = 'clicks reach the page but not SDL';
  var GUI_SWALLOWED = 'the GUI swallowed every click';
  var REPEAT_N = 3, REPEAT_MS = 60000;
  var SNAP_WINDOW_MS = 5000, SNAP_MAX = 3, SNAP_TEL_MAX = 200, SNAP_BYTES = 32000;   // the relay takes <= 64 KB

  var verdicts = [], errors = [], glloss = [];
  var pnsTimes = [];                  // when "page but not SDL" fired, for the repeat rule
  var swallowTimes = [];              // when "GUI swallowed" fired with only plain-window hits, same rule
  var snapTaken = {}, snapCount = 0;  // dead-input snapshots handed over: once per kind, SNAP_MAX per page
  var toastShown = {};                // kind -> true, once per page session
  var lastTrigger = null;             // what made the toast appear, for the report's Trigger line

  function now() { return (window.performance && performance.now) ? performance.now() : 0; }
  function ts(t) { return 't=+' + (t / 1000).toFixed(1) + 's'; }
  function push(ring, item, max) { ring.push(item); if (ring.length > max) ring.splice(0, ring.length - max); }
  function store(get, k, v) {
    try { return get ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch (e) { return null; }
  }

  // ---- scrubbing ------------------------------------------------------------------------------
  function reEsc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  // Live sensitive values: whatever the page holds right now. Read at report time, never stored.
  function secrets() {
    var out = [];
    function add(v) {
      if (v == null) return;
      v = String(v).trim();
      if (v.length >= 2) out.push(v);
    }
    // A join box may hold "ROOM HOSTCODE" or a whole invite link: redact the value, each word, and
    // what the page's own parser makes of it (room, host code, fingerprint).
    function addAll(v) {
      if (v == null) return;
      add(v);
      String(v).split(/\s+/).forEach(add);
      try {
        if (typeof window.gxParseJoinInput === 'function') {
          var p = window.gxParseJoinInput(String(v)) || {};
          [p.room, p.code, p.hfp].forEach(function (x) { if (x) { add(x); add(String(x).replace(/:/g, '')); } });
        }
      } catch (e) {}
    }
    add(store(true, 'gx-mp-name'));
    ['mpname', 'mpkey'].forEach(function (id) { var el = document.getElementById(id); if (el) addAll(el.value); });
    try {
      var L = window.gxLobby;
      if (L) [L.key, L.hostCode, L.myName, L.hostName, L.myFp, L.hostSig, L.hostFp, L.hostFpFromLink].forEach(function (v) {
        if (typeof v === 'string') { add(v); add(v.replace(/:/g, '')); }
      });
    } catch (e) {}
    try {
      var q = new URLSearchParams(location.search);
      q.forEach(function (v) { add(v); });
    } catch (e) {}
    try {
      var id = JSON.parse(sessionStorage.getItem('gx-mp-identity') || 'null');
      if (id && typeof id === 'object') Object.keys(id).forEach(function (k) { if (typeof id[k] === 'string') add(id[k]); });
    } catch (e) {}
    // Longest first, so a value that contains another is removed whole.
    return out.sort(function (a, b) { return b.length - a.length; });
  }
  var PATTERNS = [
    // certificate fingerprints: 32 colon-separated hex pairs, or 64 bare hex digits
    [/\b(?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}\b/g, '[fingerprint]'],
    [/\b[0-9A-Fa-f]{64}\b/g, '[fingerprint]'],
    // URLs: keep scheme + host + path, drop query and hash (invite links carry room/hfp/hc/hn)
    [/\b((?:https?|wss?):\/\/[^\s?#"'<>]*)[?#][^\s"'<>)]*/g, '$1'],
    // file system paths
    // (folder names have spaces: take every component up to the last separator on the line, then
    // the final word -- over-redacting a little beats leaking "Zero Hour\\INIZH.big")
    [/\b[A-Za-z]:\\(?:[^\\\n"'<>|]{0,80}\\)*[^\s"'<>|\\]*/g, '[path]'],
    [/(^|[\s"'(=])\/(?:home|Users|mnt|media|Volumes|var|tmp|root|run)\/(?:[^/\n"'<>|]{0,80}\/)*[^\s"'<>)/]*/g, '$1[path]'],
    [/\\\\[^\s"'<>\\]+\\[^\s"'<>]*/g, '[path]'],
    // IPv4 (each octet <= 255, not part of a longer dotted run) and IPv6
    [/(^|[^\d.])((?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3})(?![\d.]*\d)/g, '$1[ip]'],
    [/\b(?:[0-9A-Fa-f]{1,4}:){3,7}[0-9A-Fa-f]{1,4}\b/g, '[ip]'],
    [/\b(?:[0-9A-Fa-f]{1,4}:){1,6}:(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)?/g, '[ip]'],
    // invite / room shapes: room key XXXX-XXXX, host code XXXXX-XXXXX (upper case + digits)
    [/\b[A-Z0-9]{5}-[A-Z0-9]{5}\b/g, '[host-code]'],
    [/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/g, '[room-key]'],
  ];
  function scrub(text, sec) {
    var s = String(text == null ? '' : text);
    sec = sec || secrets();
    for (var i = 0; i < sec.length; i++) s = s.replace(new RegExp(reEsc(sec[i]), 'gi'), '[redacted]');
    for (var j = 0; j < PATTERNS.length; j++) s = s.replace(PATTERNS[j][0], PATTERNS[j][1]);
    return s;
  }
  function clip(s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  // Source locations: same-origin URL -> file name only; anything else -> [other origin].
  function where(url, line, col) {
    if (!url) return '';
    var f = String(url);
    try { var u = new URL(f, location.href); f = u.origin === location.origin ? (u.pathname.split('/').pop() || u.pathname) : '[other origin]'; } catch (e) {}
    return f + (line ? ':' + line + (col ? ':' + col : '') : '');
  }
  function shortStack(stack) {
    if (!stack) return '';
    return String(stack).split('\n').slice(1, 4).map(function (l) {
      return l.trim().replace(/\(?((?:https?|blob|chrome-extension):[^\s)]+?):(\d+):(\d+)\)?/g, function (m, u, a, b) { return '(' + where(u, a, b) + ')'; });
    }).join(' | ');
  }

  // ---- capture --------------------------------------------------------------------------------
  // Messages that are not the game's problem: browser noise and extension errors.
  function benignError(msg, file) {
    if (/^Script error\.?$/.test(msg)) return true;                 // opaque cross-origin
    if (/ResizeObserver loop/.test(msg)) return true;
    if (/^unwind$|ExitStatus/.test(msg)) return true;               // emscripten control flow
    if (file && /^(chrome|moz|safari)-extension:/.test(file)) return true;
    return false;
  }
  // Hand an error to the anonymous field data (web/dataset.js; only in a DATASET_RELAY_URL build),
  // before this ring's own folding: dataset.js folds repeats itself and counts them in `n`. It
  // scrubs and clips what it sends; a failure there must never break the report.
  function toDataset(kind, msg, loc, stack) {
    try { if (window.gxDataset && typeof window.gxDataset.error === 'function') window.gxDataset.error({ kind: kind, msg: msg, loc: loc, stack: stack }); } catch (e) {}
  }
  function recordError(kind, msg, loc, stack) {
    toDataset(kind, String(msg || '(no message)'), loc || '', stack || '');
    var m = clip(String(msg || '(no message)'), 400);
    var last = errors[errors.length - 1];
    if (last && last.msg === m && now() - last.t < 1000) { last.n++; return; }
    push(errors, { t: now(), kind: kind, msg: m, loc: loc || '', stack: stack || '', n: 1 }, RING.errors);
  }
  window.addEventListener('error', function (e) {
    // Resource load failures reach window only in the capture phase, so this sees runtime errors.
    var msg = String((e && (e.message || (e.error && e.error.message))) || '').replace(/^Uncaught /, '');
    if (benignError(String(msg || ''), e && e.filename)) return;
    recordError('uncaught error', (e.error && e.error.name && !/^Error$/.test(e.error.name) && String(msg).indexOf(e.error.name) !== 0 ? e.error.name + ': ' : '') + msg,
      where(e.filename, e.lineno, e.colno), shortStack(e.error && e.error.stack));
    maybeToast('error', 'an uncaught error');
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason, msg = r && r.message ? (r.name ? r.name + ': ' : '') + r.message : String(r);
    if (benignError(msg, '')) return;
    recordError('unhandled rejection', msg, '', shortStack(r && r.stack));
    maybeToast('error', 'an unhandled promise rejection');
  });
  function hookCanvas() {
    var cv = document.getElementById('canvas');
    if (!cv || cv.__gxProblemHooked) return;
    cv.__gxProblemHooked = true;
    cv.addEventListener('webglcontextlost', function () { contextLost('webglcontextlost event on the canvas'); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hookCanvas); else hookCanvas();

  function contextLost(how) {
    toDataset('webgl context lost', how || 'engine reported context loss', '', '');
    push(glloss, { t: now(), how: how || 'engine reported context loss' }, RING.glloss);
    maybeToast('glloss', 'WebGL context loss');
  }
  // Emscripten abort (Module.onAbort) and engine stderr lines that mean the module died.
  function engineAbort(what) {
    recordError('engine abort', what);
    maybeToast('abort', 'an engine abort');
  }
  function engineLine(t) {
    t = String(t);
    if (/Aborted\(|RuntimeError|\babort\(/.test(t)) engineAbort(t);
    else if (/Assertion failed|\bfatal\b/i.test(t)) recordError('engine error line', t);
  }
  // The page watchdog (web/game-html.mjs) reports every [gxinput] verdict here as well.
  //
  // THE DEAD-INPUT RULE. One rule decides both the "Something went wrong" toast and the dead-input
  // snapshot handed to the opt-in dataset (see "dead-input snapshot" below):
  //   * "mouse idle while sim runs": never (an idle player);
  //   * "clicks reach the page but not SDL": only the 3rd within 60 s (a single one is the known
  //     false alarm, OPEN-ITEMS §0p);
  //   * "the GUI swallowed every click": at once if a mouse captor or a grab took a press, or a plain
  //     (non-gadget) window inside a modal did;
  //     if every press was taken by a plain window under the cursor (no gadget, outside the shell --
  //     the watchdog already drops gadget and shell presses), only the 3rd within 60 s, because a
  //     player clicking the HUD background or a disabled button looks the same once;
  //   * anything else (the §0o dead state): at once.
  function repeated(list, t) {
    list.push(t);
    while (list.length && t - list[0] > REPEAT_MS) list.shift();
    return list.length >= REPEAT_N;
  }
  function deadInput(kind, detail, t) {
    if (/^mouse idle while sim runs/.test(kind)) return false;
    if (kind.indexOf(PAGE_BUT_NOT_SDL) === 0) return repeated(pnsTimes, t);
    if (kind.indexOf(GUI_SWALLOWED) === 0) {
      var by = (detail && detail.by) || [];
      // Strong: a captor or grab took a press, or a modal's plain window did (a gadget in a modal is
      // a dialog being answered). "by" entries read outcome[/shell]:route[+gadget]:window.
      // An empty `by` is strong only for an engine without click records (detail.trace false/absent
      // there); with records the watchdog never sends an empty one.
      var strong = (!by.length && !(detail && detail.trace)) || by.some(function (b) { return /:(captor|grab)(\+gadget)?:|:modal:/.test(String(b)); });
      return strong || repeated(swallowTimes, t);
    }
    return true;
  }
  function verdict(kind, detail) {
    var d = '';
    try { d = JSON.stringify(detail); } catch (e) {}
    var t = now();
    kind = String(kind);
    push(verdicts, { t: t, kind: kind, detail: d || '' }, RING.verdicts);
    if (!deadInput(kind, detail, t)) return;
    maybeToast('input', 'the input watchdog: ' + kind);
    scheduleSnapshot(kind, detail, t);
  }

  // ---- report ---------------------------------------------------------------------------------
  function browserAndOs() {
    var name = '', ver = '', os = '';
    try {
      var ua = navigator.userAgentData;
      if (ua && ua.brands && ua.brands.length) {
        var pick = null, pref = ['Microsoft Edge', 'Google Chrome', 'Opera', 'Brave', 'Chromium'];
        for (var i = 0; i < pref.length && !pick; i++) ua.brands.forEach(function (b) { if (!pick && b.brand === pref[i]) pick = b; });
        if (!pick) ua.brands.forEach(function (b) { if (!pick && !/Not.?A.?Brand/i.test(b.brand)) pick = b; });
        if (pick) { name = pick.brand; ver = String(pick.version).split('.')[0]; }
        if (ua.platform) os = ua.platform;
      }
    } catch (e) {}
    var s = navigator.userAgent || '';
    if (!name) {
      var m;
      if ((m = s.match(/Edg\/(\d+)/))) { name = 'Microsoft Edge'; ver = m[1]; }
      else if ((m = s.match(/Firefox\/(\d+)/))) { name = 'Firefox'; ver = m[1]; }
      else if ((m = s.match(/Chrome\/(\d+)/))) { name = 'Chrome'; ver = m[1]; }
      else if ((m = s.match(/Version\/(\d+).*Safari/))) { name = 'Safari'; ver = m[1]; }
    }
    if (!os) {
      if (/Windows/.test(s)) os = 'Windows';
      else if (/Android/.test(s)) os = 'Android';
      else if (/iPhone|iPad|iPod/.test(s)) os = 'iOS';
      else if (/Mac OS X|Macintosh/.test(s)) os = 'macOS';
      else if (/CrOS/.test(s)) os = 'ChromeOS';
      else if (/Linux/.test(s)) os = 'Linux';
    }
    return (name || 'unknown browser') + (ver ? ' ' + ver : '') + ' on ' + (os || 'unknown OS');
  }
  var GAUGES = ['logic.frame', 'logic.paused', 'gui.quit_menu_visible', 'gui.options_open', 'gui.input_enabled',
    'gui.modal', 'gui.captor', 'gui.grab', 'gui.kbd_focus', 'engine.active'];
  function gauges() {
    var buf = window.gxTelemetryBuffer || [], want = {}, left = GAUGES.length, out = {};
    GAUGES.forEach(function (g) { want[g] = 1; });
    for (var j = buf.length - 1; j >= 0 && j > buf.length - 4000 && left > 0; j--) {
      var mm = String(buf[j]).match(/"k":"gauge","n":"([^"]+)","v":([-0-9.e+]+)/);
      if (mm && want[mm[1]] === 1) { out[mm[1]] = Number(mm[2]); want[mm[1]] = 0; left--; }
    }
    return out;
  }
  function placeGuess(g) {
    if (document.getElementById('gxlost')) return 'the "Graphics context lost" screen';
    var wiz = document.getElementById('gxw-root');
    if (wiz && wiz.offsetParent !== null) return 'the game-data import wizard';
    if (!('logic.frame' in g)) return 'loading (the engine has not reported running yet)';
    var p = [];
    if (g['gui.quit_menu_visible'] === 1) p.push('ESC menu open (so in a match)');
    if (g['gui.options_open'] === 1) p.push('Options open');
    var args = [];
    try { args = (window.Module && window.Module.arguments) || []; } catch (e) {}
    if (args.indexOf('-file') >= 0) p.push('page started straight into a map');
    if (!p.length) p.push('engine running: main menu or a match (the page cannot tell which)');
    return p.join('; ');
  }
  function mpState() {
    try {
      var L = window.gxLobby;
      if (!L || !L.role) return 'not in a room';
      var n = window.gxNet && window.gxNet.peers ? window.gxNet.peers.size : null;
      return (L.role === 'host' ? 'hosting a room' : 'joined a room') + (n != null ? ', ' + n + ' peer(s) connected' : '');
    } catch (e) { return 'unknown'; }
  }
  function gameData() {
    var o = window.__gxOpfs, a = window.__gxAssetLoad;
    if (window.GXByo) return 'your own files (BYO), ' + (o ? (o.on ? 'OPFS on-demand reads on' : 'OPFS on-demand reads off (copied to memory)') : 'not mounted yet');
    if (a) return 'bundled assets' + (a.prefetched ? ' (prefetched)' : '');
    return 'unknown';
  }
  function buildLine() {
    var b = window.__gxBuild;
    if (!b) return 'none (dev server)';
    return 'Build ' + (b.game || '?') + ' · engine ' + (b.engine || '?') + ' · dx8wasm ' + (b.sdk || '?') + ' · ' + (b.date || '');
  }
  function glLine() {
    var i = window.__gxGL;
    if (!i) return 'unknown';
    return 'backend=' + i.backend + ' vendor=' + i.vendor + (i.software ? ' software' : '') + (i.slow ? ' SLOW' : '') +
      ' :: ' + (i.renderer || 'renderer unavailable');
  }
  // The engine's click outcomes (web/game-html.mjs gxInputWatch, engine GxClickTrace.h): for each of
  // the last few left presses, who took it.
  function clickLines() {
    var w = window.gxInputWatch, list = [];
    try { list = w ? w.clicks() : []; } catch (e) {}
    return list.map(function (c) {
      var s = ts(c.t) + ' #' + c.n + ' ' + (c.outcome || '?') + (c.shell ? '(shell)' : '');
      if (c.window) s += ' ' + c.route + (c.gadget ? ' button ' : ' ') + c.window;
      if (c.handler) s += ' ' + c.handler + ' ' + c.commands + ' cmd' + (c.firstCommand ? ' ' + c.firstCommand.replace(/^MSG_/, '') : '');
      return s;
    });
  }
  // Verdicts, compact. The watchdog's raw detail is ~450 chars of mostly "normal" values (screen and
  // CSS boxes, every gauge); the Display and Engine gauges lines already carry the static part. So:
  // consecutive idle notes collapse into one line with a count and time range, and each other
  // verdict line keeps only the evidence -- hop counts, who took the clicks, and what was NOT normal.
  var NORMAL = { 'engine.active': 1, 'logic.paused': 0, 'gui.input_enabled': 1, 'gui.quit_menu_visible': 0, 'gui.options_open': 0,
    'gui.modal': 0, 'gui.captor': 0 };
  function evidence(raw) {
    var d; try { d = JSON.parse(raw); } catch (e) { return raw ? clip(raw, 160) : ''; }
    if (!d || typeof d !== 'object') return '';
    var out = [], c = d.clicks, eng = d.engine || {}, k;
    if (c) out.push('clicks page/sdl/wm/used ' + [c.page, c.sdl, c.wm, c.used].join('/') + (d.next ? ' (next ' + [d.next.page, d.next.sdl, d.next.wm, d.next.used].join('/') + ')' : ''));
    if (d.by && d.by.length) {
      var cnt = {}, order = [];
      d.by.forEach(function (b) { if (!cnt[b]) { cnt[b] = 0; order.push(b); } cnt[b]++; });
      out.push('by ' + order.map(function (b) { return b + (cnt[b] > 1 ? ' x' + cnt[b] : ''); }).join(', '));
    } else if (d.by) out.push('by (no click records)');
    var odd = [];
    for (k in NORMAL) if (k in eng && eng[k] !== NORMAL[k]) odd.push(k.replace(/^(gui|engine|logic)\./, '') + '=' + eng[k]);
    if (d.hasFocus === false) odd.push('page not focused');
    if (d.hidden) odd.push('tab hidden');
    if (d.pointerLock) odd.push('pointer lock');
    if (d.active && !/^CANVAS/.test(d.active)) odd.push('focus on ' + d.active);
    if (d.elementAtCentre && !/^CANVAS/.test(d.elementAtCentre)) odd.push('covered by ' + d.elementAtCentre);
    if (d.secSincePointer != null) odd.push(d.secSincePointer + ' s since last pointer event');
    if (odd.length) out.push(odd.join(', '));
    return out.join('; ');
  }
  function verdictLines() {
    var lines = [], i = 0;
    while (i < verdicts.length) {
      var v = verdicts[i], j = i;
      // Only the idle notes collapse (they are never the problem); every real verdict keeps its evidence.
      var idle = /^mouse idle while sim runs/.test(v.kind);
      while (idle && j + 1 < verdicts.length && verdicts[j + 1].kind === v.kind) j++;
      var last = verdicts[j], n = j - i + 1;
      var when = n > 1 ? ts(v.t) + '..' + ts(last.t).replace(/^t=/, '') + ' x' + n : ts(v.t);
      var ev = idle ? '' : evidence(last.detail);
      lines.push(when + ' ' + v.kind + (ev ? ': ' + ev : ''));
      i = j + 1;
    }
    return lines;
  }
  // The data, as lists the length fitter can shorten. Free text is scrubbed here.
  function model(trigger) {
    var sec = secrets(), g = gauges(), sc = function (s) { return scrub(s, sec); };
    var cv = document.getElementById('canvas');
    var screenLine = (screen && screen.width ? screen.width + 'x' + screen.height + ' screen, ' : '') +
      innerWidth + 'x' + innerHeight + ' window, DPR ' + (Math.round((devicePixelRatio || 1) * 100) / 100) +
      ', canvas backing ' + (cv ? cv.width + 'x' + cv.height : '?') +
      ', fullscreen ' + (document.fullscreenElement ? 'yes' : 'no') +
      ', crossOriginIsolated ' + (window.crossOriginIsolated ? 'yes' : 'no');
    return {
      head: [
        'GeneralsX for Web problem report (format 1)',
        'Trigger: ' + trigger,
        'Automatic notice this session: ' + (lastTrigger ? (trigger.indexOf(lastTrigger) >= 0 ? 'yes (the trigger)' : 'after ' + lastTrigger) : 'none'),
        'Page uptime: ' + (now() / 1000).toFixed(1) + ' s',
        'Build: ' + buildLine(),
        'Page: ' + sc(location.origin + location.pathname),
        'Browser: ' + browserAndOs(),
        'GPU: ' + sc(glLine()),
        'Display: ' + screenLine,
        'Game data: ' + gameData(),
        'Where: ' + placeGuess(g),
        'Multiplayer: ' + mpState(),
        'Engine gauges: ' + (Object.keys(g).length ? GAUGES.filter(function (k) { return k in g; }).map(function (k) { return k + '=' + g[k]; }).join(' ') : 'none yet'),
      ],
      verdicts: verdictLines().map(sc),
      errors: errors.map(function (e) {
        return ts(e.t) + ' ' + e.kind + (e.n > 1 ? ' (x' + e.n + ')' : '') + ': ' + sc(e.msg) + (e.loc ? ' @ ' + sc(e.loc) : '') +
          (e.stack ? ' | ' + sc(e.stack) : '');
      }),
      glloss: glloss.map(function (x) { return ts(x.t) + ' ' + x.how; }),
      clicks: clickLines().map(sc),
      sec: sec,
    };
  }
  function render(m, lim) {
    lim = lim || {};
    function section(title, list, n, lineMax, empty) {
      var l = list.slice(Math.max(0, list.length - (n == null ? list.length : n)));
      var out = [title + (l.length < list.length ? ' (latest ' + l.length + ' of ' + list.length + ')' : '') + ':'];
      if (!l.length) out.push('  ' + empty);
      l.forEach(function (s) { out.push('  ' + (lineMax ? clip(s, lineMax) : s)); });
      return out.join('\n');
    }
    var text = m.head.join('\n') + '\n\n' +
      section('Input watchdog verdicts, oldest first (t = s since page load)', m.verdicts, lim.v, lim.line, 'none') + '\n\n' +
      section('Last left presses, who took each', m.clicks, lim.c, lim.line, 'none recorded') + '\n\n' +
      section('Errors and engine aborts', m.errors, lim.e, lim.line, 'none') + '\n\n' +
      section('WebGL context loss', m.glloss, null, lim.line, 'none');
    return scrub(text, m.sec);
  }
  function fields(trigger) {
    var title = 'Problem report: ' + (lastTrigger || 'reported from the page');
    return { title: clip(scrub(title), 100), build: buildLine(), browser: browserAndOs(), gl: scrub(glLine()) };
  }
  function issueUrl(f, reportText) {
    var q = 'template=' + encodeURIComponent(TEMPLATE) + '&title=' + encodeURIComponent(f.title) +
      '&build=' + encodeURIComponent(f.build) + '&browser=' + encodeURIComponent(f.browser) +
      '&gl=' + encodeURIComponent(f.gl) + '&report=' + encodeURIComponent(reportText);
    return REPO_ISSUES + '?' + q;
  }
  // Shorten until the URL fits: fewer old entries, then shorter lines, then a cut at a line end.
  var STEPS = [{}, { line: 600 }, { v: 12, e: 8, line: 400 }, { v: 8, e: 5, c: 6, line: 300 }, { v: 5, e: 3, c: 4, line: 240 },
    { v: 3, e: 2, c: 3, line: 200 }, { v: 1, e: 1, c: 2, line: 160 }];
  var CUT = '\n[shortened to fit a link: use "Copy report" in the game page for the full text]';
  function build(trigger) {
    trigger = trigger || 'opened from the About panel';
    var m = model(trigger), f = fields(trigger), full = render(m), sent = full, i;
    for (i = 0; i < STEPS.length; i++) {
      sent = i === 0 ? full : render(m, STEPS[i]);
      if (i > 0) sent += CUT;
      if (issueUrl(f, sent).length <= MAX_URL) break;
    }
    if (issueUrl(f, sent).length > MAX_URL) {
      var lines = sent.split('\n');
      while (lines.length > 1 && issueUrl(f, lines.join('\n') + CUT).length > MAX_URL) lines.pop();
      sent = lines.join('\n') + CUT;
    }
    return { full: full, sent: sent, truncated: sent !== full, fields: f, url: issueUrl(f, sent) };
  }

  // ---- dead-input snapshot (OPEN-ITEMS §0p) -----------------------------------------------------
  // When the dead-input rule fires, wait SNAP_WINDOW_MS so the telemetry after the verdict arrives,
  // then build ONE plain object and hand it to the opt-in dataset's snapshot hook if the page has
  // it (handOver below: the one guarded call, the contract web/dataset.js implements; a build
  // without the dataset has no such object, so the call is inert -- dataset-killswitch-test.mjs
  // allows exactly that statement and nothing else). This file never sends anything and never
  // asks for consent; the upload code owns both. Once per verdict kind and at most SNAP_MAX per page load. Every string in it passes
  // scrub() (the same exclusions as a report: no names, room keys, host codes, IPs, paths, typed
  // text), and it carries only the fields listed in docs/TELEMETRY.md "Dead-input snapshot".
  var SNAP_TEL = /"n":"(input\.[a-z_.]+|gui\.[a-z_]+|logic\.(paused|frame)|engine\.active|tel\.dropped)"/;
  function deepScrub(v, sec) {
    if (typeof v === 'string') return scrub(v, sec);
    if (Array.isArray(v)) return v.map(function (x) { return deepScrub(x, sec); });
    if (v && typeof v === 'object') { var o = {}; Object.keys(v).forEach(function (k) { o[k] = deepScrub(v[k], sec); }); return o; }
    return v;
  }
  // Telemetry lines that ARRIVED between from and to (performance.now() ms), input/GUI/pause only.
  // logic.frame is a gauge per logic update (~30 a second): one per chunk (1 Hz) is kept, the last.
  // Over SNAP_TEL_MAX lines, the lines farthest from the verdict go first, so both sides survive.
  function telemetryBetween(from, to, at) {
    var buf = window.gxTelemetryBuffer || [], arr = window.gxTelemetryArrivals || [];
    var base = (window.gxTelemetryPushed || buf.length) - buf.length;   // line number of buf[0]
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var tArr = arr[i][0];
      if (tArr < from || tArr > to) continue;
      var frame = null;
      for (var g = Math.max(arr[i][1], base); g < arr[i][2]; g++) {
        var line = buf[g - base];
        if (!line || !SNAP_TEL.test(line)) continue;
        var rec; try { rec = JSON.parse(line); } catch (e) { continue; }
        rec.dt = Math.round(tArr - at) / 1000;      // seconds from the verdict (arrival; up to 1 s after production)
        if (rec.n === 'logic.frame') { frame = rec; continue; }
        out.push(rec);
      }
      if (frame) out.push(frame);
    }
    while (out.length > SNAP_TEL_MAX) {
      var far = 0;
      for (var k = 1; k < out.length; k++) if (Math.abs(out[k].dt) > Math.abs(out[far].dt)) far = k;
      out.splice(far, 1);
    }
    return out;
  }
  function browserParts() {
    var b = browserAndOs(), m = b.match(/^(.*?)(?: (\d+))? on (.*)$/);
    return m ? { family: m[1], major: m[2] ? Number(m[2]) : null, os: m[3] } : { family: b, major: null, os: null };
  }
  function buildSnapshot(kind, detail, at) {
    var sec = secrets(), cv = document.getElementById('canvas'), r = cv ? cv.getBoundingClientRect() : null;
    var watch = window.gxInputWatch, a = document.activeElement, b = window.__gxBuild;
    var snap = {
      schema: 'gx-input-snapshot/1',
      verdict: kind,
      detail: detail && typeof detail === 'object' ? detail : null,
      at_s: Math.round(at) / 1000,
      hops: watch ? watch.hops() : null,
      clicks: watch ? watch.clicks() : [],
      focus: {
        hasFocus: document.hasFocus(), visibility: document.visibilityState,
        active: a ? a.tagName + (a.id ? '#' + a.id : '') : null,
        pointerLock: !!document.pointerLockElement, fullscreen: !!document.fullscreenElement,
      },
      viewport: {
        inner: [innerWidth, innerHeight], screen: screen ? [screen.width, screen.height] : null,
        dpr: Math.round((devicePixelRatio || 1) * 100) / 100,
        canvas_backing: cv ? [cv.width, cv.height] : null, canvas_css: r ? [Math.round(r.width), Math.round(r.height)] : null,
      },
      gauges: gauges(),
      build: b ? { game: b.game || null, engine: b.engine || null, sdk: b.sdk || null, date: b.date || null } : null,
      browser: browserParts(),
      telemetry: telemetryBetween(at - SNAP_WINDOW_MS, at + SNAP_WINDOW_MS, at),
    };
    snap = deepScrub(snap, sec);
    // Stay well under the relay's 64 KB: drop the telemetry lines farthest from the verdict first.
    while (snap.telemetry.length && JSON.stringify(snap).length > SNAP_BYTES) {
      var far = 0;
      for (var i = 1; i < snap.telemetry.length; i++) if (Math.abs(snap.telemetry[i].dt) > Math.abs(snap.telemetry[far].dt)) far = i;
      snap.telemetry.splice(far, 1);
    }
    return snap;
  }
  function handOver(snap) {
    try { if (window.gxDataset && typeof window.gxDataset.snapshot === 'function') window.gxDataset.snapshot(snap); } catch (e) {}
  }
  function scheduleSnapshot(kind, detail, at) {
    if (snapTaken[kind] || snapCount >= SNAP_MAX) return;
    snapTaken[kind] = true; snapCount++;
    setTimeout(function () {
      var snap;
      try { snap = buildSnapshot(kind, detail, at); } catch (e) { return; }
      handOver(snap);
    }, SNAP_WINDOW_MS + 200);
  }

  // ---- UI -------------------------------------------------------------------------------------
  // Focus discipline. The game's input is fragile (OPEN-ITEMS §0o/§0p): the canvas must keep focus
  // and keep receiving pointer events. The toast therefore never takes focus (no focus() call, its
  // buttons preventDefault on pointerdown/mousedown so a click does not move focus either) and lets
  // pointer events through everywhere except its own buttons (pointer-events:none on the box, the
  // same rule web/gl-backend.js's banner learned). The dialog is opened deliberately by the player,
  // so it may hold focus while open; closing it hands focus back to the canvas.
  function canvasEl() { return document.getElementById('canvas'); }
  function refocusCanvas() { var cv = canvasEl(); try { if (cv && document.activeElement !== cv) cv.focus(); } catch (e) {} }
  function el(tag, css, text) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; }
  var BTN = 'font:13px system-ui,sans-serif;cursor:pointer;padding:6px 11px;border-radius:6px;border:1px solid #fff4;background:#1b2333;color:#dfe6f2';

  var dlg = null, dlgPrevActive = null;
  function closeDialog() {
    if (!dlg) return;
    if (dlg.parentNode) dlg.parentNode.removeChild(dlg);
    dlg = null;
    refocusCanvas();
  }
  function openDialog(trigger) {
    closeDialog();
    hideToast();
    var r = build(trigger);
    dlgPrevActive = document.activeElement;
    dlg = el('div', 'position:fixed;inset:0;z-index:110;background:#0008;display:flex;align-items:center;justify-content:center;padding:12px');
    dlg.id = 'gxreport';
    dlg.setAttribute('data-gx-keep-focus', '');
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-labelledby', 'gxreporttitle');
    var box = el('div', 'background:#0b0f17;color:#dfe6f2;font:13px/1.45 system-ui,sans-serif;border:1px solid #fff3;border-radius:8px;' +
      'box-shadow:0 10px 30px #0008;padding:14px 16px;width:min(760px,100%);max-height:calc(100vh - 24px);display:flex;flex-direction:column;gap:8px');
    var h = el('div', 'font-weight:700;font-size:15px', 'Report a problem'); h.id = 'gxreporttitle';
    box.appendChild(h);
    box.appendChild(el('div', 'opacity:.9', 'Nothing has been sent. "Open GitHub issue" opens a new tab on github.com with the fields below ' +
      'filled in; you can edit or delete anything there before you submit. The issue will be public. ' +
      'The report does not include your player name, room keys, host codes, IP addresses, file paths or anything you typed.'));
    var fl = el('div', 'font:12px monospace;background:#111827;border-radius:6px;padding:6px 8px;white-space:pre-wrap;word-break:break-word');
    fl.id = 'gxreportfields';
    fl.textContent = 'Title: ' + r.fields.title + '\nBuild stamp: ' + r.fields.build + '\nBrowser and OS: ' + r.fields.browser + '\nGPU line: ' + r.fields.gl;
    box.appendChild(fl);
    var ta = el('textarea', 'font:12px/1.4 monospace;background:#111827;color:#dfe6f2;border:1px solid #fff2;border-radius:6px;padding:6px 8px;' +
      'flex:1;min-height:200px;height:46vh;resize:vertical;white-space:pre');
    ta.id = 'gxreporttext';
    ta.readOnly = true;
    ta.spellcheck = false;
    ta.value = r.sent;
    box.appendChild(ta);
    var note = el('div', 'font-size:12px;opacity:.8', r.truncated
      ? 'Too long for a link: the issue gets the shortened text above (' + r.sent.length + ' of ' + r.full.length + ' characters). "Copy report" copies the full report to paste into the issue.'
      : 'This is the complete report.');
    note.id = 'gxreportnote';
    box.appendChild(note);
    var row = el('div', 'display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end');
    var open = el('a', BTN + ';text-decoration:none;background:#1c6;color:#032;border-color:#3a6', 'Open GitHub issue');
    open.id = 'gxreportopen'; open.href = r.url; open.target = '_blank'; open.rel = 'noopener noreferrer';
    var copy = el('button', BTN, 'Copy report'); copy.id = 'gxreportcopy'; copy.type = 'button';
    var status = el('span', 'align-self:center;font-size:12px;opacity:.85;margin-right:auto'); status.id = 'gxreportstatus';
    copy.onclick = function () {
      var done = function () { status.textContent = 'Copied the full report (' + r.full.length + ' characters).'; };
      var fallback = function () {
        var t = el('textarea', 'position:fixed;left:-9999px;top:0'); t.value = r.full; box.appendChild(t); t.select();
        try { document.execCommand('copy'); done(); } catch (e) { status.textContent = 'Copy failed: select the text and copy it by hand.'; }
        box.removeChild(t);
      };
      try { navigator.clipboard.writeText(r.full).then(done, fallback); } catch (e) { fallback(); }
    };
    var close = el('button', BTN, 'Close'); close.id = 'gxreportclose'; close.type = 'button';
    close.onclick = closeDialog;
    row.appendChild(status); row.appendChild(copy); row.appendChild(open); row.appendChild(close);
    box.appendChild(row);
    dlg.appendChild(box);
    // Clicks on the dialog never reach the game; a click on the dim backdrop closes it.
    dlg.addEventListener('pointerdown', function (e) { e.stopPropagation(); if (e.target === dlg) closeDialog(); });
    (document.body || document.documentElement).appendChild(dlg);
    dlg.__report = r;
    try { close.focus(); } catch (e) {}
    return r;
  }
  // Escape closes the dialog without reaching the game (which would open its ESC menu). Registered
  // before the engine's listeners because this file loads first.
  window.addEventListener('keydown', function (e) {
    if (dlg && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeDialog(); }
  }, true);

  var toast = null, toastTimer = 0;
  function hideToast() {
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = 0; }
    if (toast && toast.parentNode) toast.parentNode.removeChild(toast);
    toast = null;
  }
  function toastsOff() { return store(true, OFF_KEY) === '1'; }
  function maybeToast(kind, what) {
    if (toastShown[kind]) return false;
    if (toastsOff()) return false;
    toastShown[kind] = true;
    lastTrigger = what;
    if (dlg) return true;                         // the player is already looking at a report
    var show = function () { showToast(what, kind); };
    if (document.body) show(); else document.addEventListener('DOMContentLoaded', show);
    return true;
  }
  function showToast(what, kind) {
    hideToast();
    // Top centre, like gl-backend.js's banner: along the top edge nothing of the game is clickable,
    // while the engine's own buttons run along the bottom.
    toast = el('div', 'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:105;max-width:calc(100vw - 24px);' +
      'display:flex;gap:8px;align-items:center;padding:8px 10px;border-radius:8px;background:#1d2533f0;border:1px solid #fff3;' +
      'color:#e7ecf5;font:13px/1.4 system-ui,sans-serif;box-shadow:0 8px 24px #0007;pointer-events:none');
    toast.id = 'gxproblemtoast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    // Dead input (OPEN-ITEMS 0p) does not recover by itself; a reload is the only known remedy, so
    // say so and offer it. Reporting first keeps the evidence: a reload clears this page's rings.
    var dead = kind === 'input';
    toast.appendChild(el('span', '', dead ? 'Input stopped responding. Report it, then reload the page to keep playing.' : 'Something went wrong. Help fix it?'));
    function btn(id, label, fn) {
      var b = el('button', BTN + ';padding:4px 9px;pointer-events:auto', label);
      b.id = id; b.type = 'button'; b.tabIndex = -1;
      // No focus change on press: the canvas keeps keyboard focus.
      b.addEventListener('pointerdown', function (e) { e.preventDefault(); e.stopPropagation(); });
      b.addEventListener('mousedown', function (e) { e.preventDefault(); e.stopPropagation(); });
      b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); fn(); });
      toast.appendChild(b);
    }
    btn('gxproblemreport', 'Report', function () { hideToast(); openDialog('the "Something went wrong" notice, after ' + what); });
    if (dead) btn('gxproblemreload', 'Reload', function () { location.reload(); });
    btn('gxproblemdismiss', 'Dismiss', function () { hideToast(); refocusCanvas(); });
    btn('gxproblemnever', "Don't show again", function () { store(false, OFF_KEY, '1'); hideToast(); refocusCanvas(); });
    (document.body || document.documentElement).appendChild(toast);
    // Below the slow-backend banner when it is up (same top edge), not on top of it.
    try { var hint = document.getElementById('gx-gl-hint'); if (hint) toast.style.top = Math.round(hint.getBoundingClientRect().bottom + 8) + 'px'; } catch (e) {}
    toastTimer = setTimeout(hideToast, 60000);
  }

  window.gxProblem = {
    verdict: verdict,
    engineAbort: engineAbort,
    engineLine: engineLine,
    contextLost: contextLost,
    build: build,
    openDialog: openDialog,
    closeDialog: closeDialog,
    scrub: function (s) { return scrub(s); },
    // for tests and DevTools
    _state: function () { return { verdicts: verdicts.length, errors: errors.length, glloss: glloss.length, toastShown: Object.assign({}, toastShown), toastsOff: toastsOff(), snapshots: snapCount }; },
    snapshotNow: function (kind) { return buildSnapshot(String(kind || 'manual'), null, now()); },   // DevTools / tests
    MAX_URL: MAX_URL, OFF_KEY: OFF_KEY, TEMPLATE: TEMPLATE,
  };
})();
