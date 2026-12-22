// SPDX-License-Identifier: GPL-3.0-or-later
// Per-stream switch resolution for the field-data collection (docs/DATASET.md, docs/PRIVACY.md).
//
// Four layers decide whether a stream collects in this tab, and each can only LOWER the one
// before it: the build ceiling (DATASET_STREAMS in scripts/build-static.mjs), the relay's remote
// config (GET /v1/config, can switch a stream off or sample it without a new build), the player's
// choices (localStorage gx-data-choices) and a per-tab random draw for sampling. Pure functions
// plus two guarded localStorage helpers; loaded only by DATASET_RELAY_URL builds and by the Node
// test (web-runtime/dataset-switches-test.mjs) through require().
(function (root) {
  'use strict';
  var STREAMS = ['errors', 'watchdog', 'replays', 'result'];
  var MODES = ['off', 'optin', 'on'];
  var KEY = 'gx-data-choices';
  var OLD_KEY = 'gx-dataset-consent';
  // Stream names kept in gx-data-choices: the four of this page AND any a later page knows (so a
  // phase-1 page loading and saving the choices never erases a phase-2 opt-out), within a bound.
  var NAME = /^[a-z][a-z0-9_-]{0,31}$/, MAX_NAMES = 32;
  // Same defaults as relay/src/config.mjs, so a ceiling that only sets mode/sample still carries
  // the extras the page enforces.
  var EXTRAS = { errors: { maxPerTab: 20 }, replays: { minFrames: 300, modes: ['skirmish', 'multiplayer'] } };

  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function isCount(v) { return typeof v === 'number' && isFinite(v) && v >= 0 && Math.floor(v) === v; }
  function isModes(v) { return Array.isArray(v) && v.every(function (m) { return typeof m === 'string'; }); }
  var CHECKS = { maxPerTab: isCount, minFrames: isCount, modes: isModes };
  // How a remote extra combines with the ceiling's: always the stricter.
  var STRICTER = {
    maxPerTab: Math.min,
    minFrames: Math.max,
    modes: function (a, b) { return a.filter(function (m) { return b.indexOf(m) >= 0; }); },
  };

  function defaultCeiling() {
    var s = {};
    STREAMS.forEach(function (n) { s[n] = { mode: 'on', sample: 1 }; });
    return { streams: s };
  }
  // A stream entry that is not {mode: off|optin|on, ...} counts as absent.
  function validStream(src, name) {
    if (!isObj(src) || !isObj(src.streams) || !isObj(src.streams[name])) return null;
    return MODES.indexOf(src.streams[name].mode) >= 0 ? src.streams[name] : null;
  }
  function sampleOf(s) {
    return typeof s.sample === 'number' && isFinite(s.sample) ? Math.min(1, Math.max(0, s.sample)) : 1;
  }
  function has(list, name) { return Array.isArray(list) && list.indexOf(name) >= 0; }

  function resolve(ceiling, remote, choices, draw) {
    var c = isObj(ceiling) && isObj(ceiling.streams) ? ceiling : defaultCeiling();
    var out = {};
    STREAMS.forEach(function (name) {
      var cs = validStream(c, name) || { mode: 'off', sample: 0 }; // a stream the ceiling does not name stays off
      var rs = validStream(remote, name);
      var mode = cs.mode, sample = sampleOf(cs);
      if (rs) {
        if (MODES.indexOf(rs.mode) < MODES.indexOf(mode)) mode = rs.mode;
        sample = Math.min(sample, sampleOf(rs));
      }
      var res = { mode: mode, sample: sample, active: false };
      var defs = EXTRAS[name] || {};
      Object.keys(defs).forEach(function (k) {
        var v = CHECKS[k](cs[k]) ? cs[k] : defs[k];
        if (rs && CHECKS[k](rs[k])) v = STRICTER[k](v, rs[k]);
        res[k] = v;
      });
      // `off` always wins: a stream the player switched off stays off even if a stale `on` entry
      // (an opt-in tick from before) still lists it. While `all` ("Turn all off") is set, `on` is an
      // explicit allow-list for EVERY stream, mode 'on' included: a stream is active only if the
      // player ticked it since, so a stream a later page adds stays off for this player.
      var off = has(choices && choices.off, name), ticked = has(choices && choices.on, name);
      var wanted = !off && mode !== 'off' && (choices && choices.all ? ticked : (mode === 'on' || (mode === 'optin' && ticked)));
      var d = draw && draw[name];
      res.active = wanted && typeof d === 'number' && d >= 0 && d < sample;
      out[name] = res;
    });
    return out;
  }

  // The remote config to use after a fetch. Null when the reply is not a config at all (a proxy's
  // error page as JSON, an empty object): the caller keeps what it had. A stream the reply does not
  // carry in a readable form keeps its last good entry, because resolve() treats a missing entry as
  // "no limit", so one garbled field would switch a stream the operator turned off back on.
  function mergeRemote(prev, next) {
    if (!isObj(next) || !isObj(next.streams)) return null;
    var out = {}, any = false;
    STREAMS.forEach(function (n) {
      var s = validStream(next, n);
      if (s) any = true; else s = validStream(prev, n);
      if (s) out[n] = s;
    });
    return any ? { streams: out } : null;
  }

  function names(list) {
    var out = [];
    if (!Array.isArray(list)) return out;
    for (var i = 0; i < list.length && out.length < MAX_NAMES; i++) {
      var n = list[i];
      if (typeof n === 'string' && NAME.test(n) && out.indexOf(n) < 0) out.push(n);
    }
    return out;
  }
  // gx-data-choices = {"v":1,"off":[...],"on":[...],"all":1,"notice":1}; `all` only while set.
  function loadChoices() {
    var res = { off: [], on: [], all: false, notice: false };
    try { root.localStorage.removeItem(OLD_KEY); } catch (e) { /* storage blocked: nothing to remove */ }
    try {
      var raw = root.localStorage.getItem(KEY);
      var j = raw ? JSON.parse(raw) : null;
      if (isObj(j) && j.v === 1) { res.off = names(j.off); res.on = names(j.on); res.all = j.all === 1; res.notice = !!j.notice; }
    } catch (e) { /* corrupt or blocked: defaults */ }
    return res;
  }
  function saveChoices(c) {
    try {
      var o = { v: 1, off: names(c && c.off), on: names(c && c.on) };
      if (c && c.all) o.all = 1;
      o.notice = c && c.notice ? 1 : 0;
      root.localStorage.setItem(KEY, JSON.stringify(o));
      return true;
    } catch (e) { return false; }
  }

  // The player's two actions, on a choices object (mutated and returned). setChoice: one box ticked
  // (on) or unticked; `mode` is that stream's resolved mode. A tick removes the stream from `off`
  // and, for an opt-in stream or while `all` is set, adds it to `on`; an untick does the reverse.
  // `all` is never cleared here: once the player chose "Turn all off", only streams ticked since
  // collect. allOff: every known stream off, `on` emptied and `all` set (which also covers streams
  // a later page adds); names in `off` this page does not know are kept.
  function setChoice(c, stream, on, mode) {
    c.off = c.off.filter(function (n) { return n !== stream; });
    c.on = c.on.filter(function (n) { return n !== stream; });
    if (!on) c.off.push(stream);
    else if (mode === 'optin' || c.all) c.on.push(stream);
    c.notice = true;
    return c;
  }
  function allOff(c) {
    STREAMS.forEach(function (n) { if (c.off.indexOf(n) < 0) c.off.push(n); });
    c.on = []; c.all = true; c.notice = true;
    return c;
  }

  var api = { resolve: resolve, mergeRemote: mergeRemote, setChoice: setChoice, allOff: allOff, loadChoices: loadChoices, saveChoices: saveChoices, defaultCeiling: defaultCeiling, STREAMS: STREAMS, KEY: KEY };
  root.GXDataSwitches = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
