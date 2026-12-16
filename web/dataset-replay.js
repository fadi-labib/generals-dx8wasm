// SPDX-License-Identifier: GPL-3.0-or-later
// Replay anonymiser for the opt-in gameplay dataset (docs/DATASET.md, "Field collection").
//
// Loaded by the page only in builds made with DATASET_RELAY_URL (scripts/build-static.mjs), and by
// the Node tests (web-runtime/dataset-unit-test.mjs) through a vm context. It has no side effects
// beyond defining window.GXDatasetReplay (globalThis.GXDatasetReplay in Node).
//
// WHAT A .rep HOLDS (RecorderClass::startRecording / writeToFile in the engine, GameInfo.cpp
// buildGameInfoAsciiString for the slot list), little-endian:
//   "GENREP" | startTime i32 | endTime i32 | frameCount u32 | desync u8 | quitEarly u8 |
//   8 x disconnect u8 | replayName UTF-16 z | SYSTEMTIME (8 x u16, the LOCAL start time) |
//   version UTF-16 z | buildTime UTF-16 z | versionNumber u32 | exeCRC u32 | iniCRC u32 |
//   gameOptions ASCII z | localIndex ASCII z | difficulty i32 | gameMode i32 | rankPoints i32 |
//   maxFPS i32 | commands...
// A command is: frame u32 | type i32 | player i32 | nTypes u8 | nTypes x (argType u8, count u8) |
// the argument values, in the order of that run-length list.
//
// WHAT IS CHANGED, and why each change cannot alter the simulation:
//   * Human slot NAMES in the slot list ("S=H<name>,<ip>,<port>,...:") become P1..P8 by slot
//     number. Names are not part of the logic CRC (Player::crc) and playback reads the name only to
//     label the player.
//   * Human slot IP addresses (hex) become 1, 2, 3, ... in order of first appearance; 0 stays 0.
//     Playback finds the local slot by comparing slot IPs (Recorder.cpp, readReplayHeader), so the
//     mapping keeps distinct addresses distinct and equal ones equal.
//   * WIDECHAR command arguments (typed text: the only network message carrying any is the beacon
//     label, MSG_SET_BEACON_TEXT) are overwritten in place with '_' (same byte count).
//   * The replay name (localised "Last Replay"; playback only reads it) is replaced by "Last Replay".
//     The version and build-time strings are kept (playback compares them with the running
//     build's) and must be printable ASCII.
//   * The SYSTEMTIME (local wall clock, which would reveal the time zone) is rewritten as the UTC
//     time of startTime. It is display-only.
//   * A map from the player's own map folder ("userdata/maps/<folder the player named>") becomes
//     "userdata/maps/custom". Shipped maps ("maps/<name>") are kept. Every other option must be
//     one of the keys the engine writes, in its order, with a value of exactly its type.
// The slot list changes length, so everything after it moves; nothing in the file holds an
// absolute offset past the fixed header fields (the recorder only seeks to frameCount/endTime).
// The proof that playback is unaffected is web-runtime/dataset-e2e-test.mjs: an anonymised replay
// plays back with 0 CRC mismatches.
//
// FAIL CLOSED. Anything that does not parse exactly as above throws (the slot fields that are
// written back verbatim must be ints / the T/F flag pair, and the version and build-time strings
// must be printable ASCII): a replay we cannot fully account for is not uploaded at all.
(function (root) {
  'use strict';

  var MAX_SLOTS = 8;
  // Argument value sizes by ARGUMENTDATATYPE_* (MessageStream.h): INTEGER, REAL, BOOLEAN, OBJECTID,
  // DRAWABLEID, TEAMID, LOCATION, PIXEL, PIXELREGION, TIMESTAMP, WIDECHAR.
  var ARG_SIZE = [4, 4, 1, 4, 4, 4, 12, 8, 16, 4, 2];
  var WIDECHAR = 10;
  var AI_LEVEL = { E: 'easy', M: 'medium', H: 'hard', X: 'maverick' };

  function fail(msg) { throw new Error('replay: ' + msg); }

  function u16z(b, dv, o) {
    for (var p = o; p + 1 < b.length; p += 2) if (dv.getUint16(p, true) === 0) return p + 2;
    fail('unterminated UTF-16 string at ' + o);
  }
  function asciiz(b, o) {
    for (var p = o; p < b.length; p++) if (b[p] === 0) return p;
    fail('unterminated string at ' + o);
  }
  // A header string (UTF-16, NUL-terminated) that is carried through verbatim: it must be printable
  // ASCII, so it cannot hold a name, a host or anything else we did not account for. Returns the end.
  function u16asciiz(b, dv, o, what) {
    var e = u16z(b, dv, o);
    for (var p = o; p < e - 2; p += 2) {
      var c = dv.getUint16(p, true);
      if (c < 0x20 || c > 0x7e) fail(what + ' is not printable ASCII');
    }
    return e;
  }
  function latin1(b, s, e) { var r = ''; for (var i = s; i < e; i++) r += String.fromCharCode(b[i]); return r; }
  function toBytes(s) { var a = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i) & 0xff; return a; }

  // Header fields, with the byte offsets the rewrite needs.
  function parseHeader(b) {
    if (Object.prototype.toString.call(b) !== '[object Uint8Array]') fail('expected a Uint8Array');
    if (b.length < 64) fail('too short (' + b.length + ' bytes)');
    var dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    var sig = latin1(b, 0, 6);
    if (sig !== 'GENREP') fail('bad signature ' + JSON.stringify(sig));
    var h = { startTime: dv.getInt32(6, true), endTime: dv.getInt32(10, true), frameCount: dv.getUint32(14, true),
      desync: b[18], quitEarly: b[19] };
    var o = 28;
    o = u16z(b, dv, o);                 // replay name ("Last Replay", localised): replaced, see anonymise()
    h.nameEnd = o;
    h.systemTimeOffset = o; o += 16;    // SYSTEMTIME
    o = u16asciiz(b, dv, o, 'version string'); // version string
    o = u16asciiz(b, dv, o, 'build time string'); // build time string
    o += 12;                            // versionNumber, exeCRC, iniCRC
    if (o >= b.length) fail('truncated before the slot list');
    h.optionsStart = o;
    h.optionsEnd = asciiz(b, o);
    h.gameOptions = latin1(b, o, h.optionsEnd);
    var li = h.optionsEnd + 1, liEnd = asciiz(b, li);
    var lis = latin1(b, li, liEnd);
    if (!/^-?\d$/.test(lis)) fail('bad local slot ' + JSON.stringify(lis));
    h.localIndex = Number(lis);
    o = liEnd + 1;
    if (o + 16 > b.length) fail('truncated in the trailer');
    h.difficulty = dv.getInt32(o, true); h.gameMode = dv.getInt32(o + 4, true);
    h.rankPoints = dv.getInt32(o + 8, true); h.maxFPS = dv.getInt32(o + 12, true);
    h.commandsStart = o + 16;
    return h;
  }

  // The "S=" slot list, decoded. Throws on anything but exactly MAX_SLOTS well-formed slots.
  function parseSlots(value) {
    var parts = value.split(':');
    if (parts.length !== MAX_SLOTS + 1 || parts[MAX_SLOTS] !== '') fail('slot list does not have ' + MAX_SLOTS + ' slots');
    return parts.slice(0, MAX_SLOTS).map(function (s, i) {
      var c = s.charAt(0), f;
      if (c === 'H') {
        f = s.slice(1).split(',');
        if (f.length < 9) fail('human slot ' + i + ' has ' + f.length + ' fields');
        var tail = f.slice(f.length - 8);
        if (!/^[0-9A-Fa-f]{1,8}$/.test(tail[0])) fail('human slot ' + i + ' has a bad address');
        // After the address (engine: ",%X,%d,%c%c,%d,%d,%d,%d,%d"): port, accepted/hasMap flags
        // (TT/TF/FT/FF), color, template, startPos, team, NAT behaviour. They are written back
        // verbatim, so each must be exactly that and nothing else (a hostname would survive here).
        for (var k = 1; k < 8; k++)
          if (!(k === 2 ? /^[TF]{2}$/ : /^-?\d{1,11}$/).test(tail[k])) fail('human slot ' + i + ' has a bad field ' + k);
        return { slot: i, type: 'human', raw: s, name: f.slice(0, f.length - 8).join(','), ip: tail[0], rest: tail.slice(1),
          color: Number(tail[3]), template: Number(tail[4]), startPos: Number(tail[5]), team: Number(tail[6]) };
      }
      if (c === 'C') {
        f = s.slice(2).split(',');
        if (f.length !== 5 || !(s.charAt(1) in AI_LEVEL) || s.charAt(2) !== ',') fail('bad AI slot ' + i);
        if (f[0] !== '') fail('bad AI slot ' + i);
        f = f.slice(1);
        for (var m = 0; m < 4; m++) if (!/^-?\d{1,11}$/.test(f[m])) fail('AI slot ' + i + ' has a bad field');
        return { slot: i, type: 'ai', raw: s, ai: AI_LEVEL[s.charAt(1)], color: Number(f[0]), template: Number(f[1]),
          startPos: Number(f[2]), team: Number(f[3]) };
      }
      if (s === 'O') return { slot: i, type: 'open', raw: s };
      if (s === 'X') return { slot: i, type: 'closed', raw: s };
      fail('unknown slot type in slot ' + i);
    });
  }

  // Splits "K=V;K=V;...;" keeping order. Returns [[k, v], ...]; the final empty piece is checked.
  function parseOptions(s) {
    var parts = s.split(';');
    if (parts[parts.length - 1] !== '') fail('slot list string does not end with ";"');
    return parts.slice(0, -1).map(function (kv) {
      var i = kv.indexOf('=');
      if (i <= 0) fail('bad option ' + JSON.stringify(kv.slice(0, 20)));
      return [kv.slice(0, i), kv.slice(i + 1)];
    });
  }

  // The options the engine writes (GameInfo.cpp buildGameInfoAsciiString, Zero Hour), in its order.
  // Each value other than M and S is written back verbatim, so it must be exactly its printf type.
  var OPTION_KEYS = ['US', 'M', 'MC', 'MS', 'SD', 'C', 'SR', 'SC', 'O', 'S'];
  var OPTION_VALUE = { US: /^-?\d{1,11}$/, MC: /^[0-9A-F]{1,8}$/, MS: /^-?\d{1,11}$/, SD: /^-?\d{1,11}$/,
    C: /^-?\d{1,11}$/, SR: /^\d{1,10}$/, SC: /^\d{1,10}$/, O: /^[YN]$/ };
  var CUSTOM_MAP = 'userdata/maps/custom';
  // M = "%2.2x" content mask + the map's portable directory (lower case, '/'-separated,
  // percentEncodeMapName escapes % [ ] ; =). A shipped map ("maps/<name>") is kept: playback needs
  // it, and on the web it can only come from a .big archive (the BYO import copies no loose Maps
  // folder), so the game or a mod's author named it, not the player. A player's own map folder ("userdata/maps/...") was named by the
  // player, so it becomes CUSTOM_MAP (such a replay cannot be played back without the map file
  // anyway). "save" (a map from a save game) has no name. Anything else, such as the absolute
  // path realMapPathToPortableMapPath falls back to, is refused.
  function anonymiseMap(v) {
    var m = /^([0-9a-f]{2})(.*)$/.exec(v);
    if (!m || v.length > 128) fail('bad map option');
    var path = m[2];
    if (/^userdata\/maps\/./.test(path)) return { value: m[1] + CUSTOM_MAP, map: CUSTOM_MAP };
    if (path === 'save') return { value: v, map: path };
    // The leaf after "maps/": printable ASCII, no further separators, '%' only as the engine's escapes.
    var leaf = /^maps\/(.+)$/.exec(path);
    if (!leaf || !/^(?:[\x20-\x24\x26-\x2e\x30-\x5a\x5e-\x7e]|%(?:25|5B|5D|3B|3D))+$/.test(leaf[1])) fail('bad map path');
    return { value: v, map: path };
  }

  function anonymiseOptions(s) {
    var opts = parseOptions(s), slots = null, map = '', ipMap = {}, nextIp = 1;
    if (opts.length !== OPTION_KEYS.length) fail('expected ' + OPTION_KEYS.length + ' options, got ' + opts.length);
    var out = opts.map(function (kv, i) {
      if (kv[0] !== OPTION_KEYS[i]) fail('option ' + i + ' is not ' + OPTION_KEYS[i]);
      if (kv[0] === 'M') { var am = anonymiseMap(kv[1]); map = am.map; return 'M=' + am.value; }
      if (kv[0] !== 'S') {
        if (!OPTION_VALUE[kv[0]].test(kv[1])) fail('bad value for option ' + kv[0]);
        return kv[0] + '=' + kv[1];
      }
      if (slots) fail('two slot lists');
      slots = parseSlots(kv[1]);
      return 'S=' + slots.map(function (sl) {
        if (sl.type !== 'human') return sl.raw;   // AI / open / closed slots carry no name or address
        var key = sl.ip.toUpperCase(), anonIp;
        if ((parseInt(key, 16) >>> 0) === 0) anonIp = '0';
        else { if (!(key in ipMap)) ipMap[key] = (nextIp++).toString(16).toUpperCase(); anonIp = ipMap[key]; }
        return 'H' + ['P' + (sl.slot + 1), anonIp].concat(sl.rest).join(',');
      }).join(':') + ':';
    });
    if (!slots) fail('no slot list');
    return { options: out.join(';') + ';', slots: slots, map: map };
  }

  // Rewrites typed text in place and checks that the command stream parses to the end.
  function blankText(b, start) {
    var dv = new DataView(b.buffer, b.byteOffset, b.byteLength), o = start, n = 0, blanked = 0, truncated = false;
    while (o < b.length) {
      if (o + 13 > b.length) { truncated = true; break; }
      var nTypes = b[o + 12], p = o + 13, groups = [];
      if (p + 2 * nTypes > b.length) { truncated = true; break; }
      for (var i = 0; i < nTypes; i++) {
        var t = b[p], c = b[p + 1]; p += 2;
        if (t >= ARG_SIZE.length) fail('unknown argument type ' + t + ' at byte ' + o);
        groups.push([t, c]);
      }
      var end = p;
      for (var g = 0; g < groups.length; g++) end += ARG_SIZE[groups[g][0]] * groups[g][1];
      if (end > b.length) { truncated = true; break; }
      for (g = 0; g < groups.length; g++) {
        var len = ARG_SIZE[groups[g][0]] * groups[g][1];
        if (groups[g][0] === WIDECHAR) {
          for (var q = p; q < p + len; q += 2) { dv.setUint16(q, 0x5f, true); blanked++; }
        }
        p += len;
      }
      o = end; n++;
    }
    return { commands: n, blankedChars: blanked, truncated: truncated, end: o };
  }

  function utcSystemTime(dv, o, startTime) {
    var d = new Date(startTime * 1000);
    var v = startTime > 0 && !isNaN(d.getTime())
      ? [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDay(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), 0]
      : [0, 0, 0, 0, 0, 0, 0, 0];
    for (var i = 0; i < 8; i++) dv.setUint16(o + 2 * i, v[i], true);
  }

  var FIXED_NAME = 'Last Replay';
  function fixedName() {
    var a = new Uint8Array((FIXED_NAME.length + 1) * 2);
    for (var i = 0; i < FIXED_NAME.length; i++) a[2 * i] = FIXED_NAME.charCodeAt(i);
    return a;
  }

  // anonymise(bytes) -> { bytes: Uint8Array (a new buffer), info: {...} }. Throws if the replay
  // does not parse completely (fail closed).
  function anonymise(input) {
    var h = parseHeader(input);
    var a = anonymiseOptions(h.gameOptions);
    var opt = toBytes(a.options);
    // The replay name (the engine writes the localised "Last Replay"; playback only reads it) is
    // replaced by a fixed string, so whatever else it held is dropped.
    var name = fixedName();
    var head1 = input.subarray(0, 28), head2 = input.subarray(h.nameEnd, h.optionsStart), tail = input.subarray(h.optionsEnd);
    var out = new Uint8Array(head1.length + name.length + head2.length + opt.length + tail.length);
    out.set(head1, 0); out.set(name, 28); out.set(head2, 28 + name.length);
    out.set(opt, 28 + name.length + head2.length); out.set(tail, 28 + name.length + head2.length + opt.length);
    var dv = new DataView(out.buffer);
    var nameShift = name.length - (h.nameEnd - 28);
    utcSystemTime(dv, h.systemTimeOffset + nameShift, h.startTime);
    var shift = nameShift + opt.length - (h.optionsEnd - h.optionsStart);
    var cmd = blankText(out, h.commandsStart + shift);
    // Fail closed on a partial trailing record: its bytes were not parsed, so any typed text in
    // them was not blanked. Drop everything after the last complete command (playback treats a
    // short read as the end of the stream), then prove the kept stream parses to its end.
    if (cmd.truncated) {
      out = out.slice(0, cmd.end);
      dv = new DataView(out.buffer);
      var re = blankText(out, h.commandsStart + shift);
      if (re.truncated || re.commands !== cmd.commands) fail('could not cut the replay at a complete command');
    }
    var check = parseHeader(out);
    var again = anonymiseOptions(check.gameOptions);
    if (again.options !== check.gameOptions) fail('anonymisation is not stable');
    return {
      bytes: out,
      info: {
        gameOptions: check.gameOptions,
        map: a.map,
        slots: a.slots.map(function (s) {
          var r = { slot: s.slot, type: s.type };
          if (s.type === 'ai') r.ai = s.ai;
          if (s.type === 'human' || s.type === 'ai') { r.template = s.template; r.color = s.color; r.startPos = s.startPos; r.team = s.team; }
          return r;
        }),
        humans: a.slots.filter(function (s) { return s.type === 'human'; }).length,
        localSlot: h.localIndex,
        startTime: h.startTime,
        frames: h.frameCount,
        desync: !!h.desync,
        quitEarly: !!h.quitEarly,
        gameMode: h.gameMode,
        difficulty: h.difficulty,
        commands: cmd.commands,
        truncated: cmd.truncated,
        blankedChars: cmd.blankedChars,
      },
    };
  }

  root.GXDatasetReplay = { anonymise: anonymise, parseHeader: parseHeader, parseSlots: parseSlots, parseOptions: parseOptions,
    MAX_SLOTS: MAX_SLOTS };
})(typeof window !== 'undefined' ? window : globalThis);
