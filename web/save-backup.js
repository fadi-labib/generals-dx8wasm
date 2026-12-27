// SPDX-License-Identifier: GPL-3.0-or-later
// "Download my saves" / "Restore a backup" in the About panel.
//
// Saves, replays, options and custom maps live in this browser's storage (web/user-data.js), so clearing
// site data or changing computer loses them. This writes all of /gxuser into one ordinary .zip and
// reads such a file back. Everything happens in the page; nothing is uploaded.
//
// Restore is all or nothing: the whole file is checked (manifest, names, sizes, CRC-32) before the
// first byte is written. It adds and replaces files and never deletes any. The page then reloads,
// because the running engine holds its options in memory and would write the old ones back.
(function (root) {
  'use strict';
  var MOUNT = '/gxuser';
  var MANIFEST = 'generalsx-backup.json';
  var MAX_FILES = 20000, MAX_BYTES = 1024 * 1024 * 1024;

  var crcTable = null;
  function crc32(u8) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; crcTable[n] = c; }
    }
    var r = 0xFFFFFFFF;
    for (var i = 0; i < u8.length; i++) r = crcTable[(r ^ u8[i]) & 255] ^ (r >>> 8);
    return (r ^ 0xFFFFFFFF) >>> 0;
  }

  // A name from a backup file is untrusted: only a plain relative path may reach the file system.
  function safeName(name) {
    return typeof name === 'string' && name.length > 0 && name.length < 512 && !/[\\\u0000-\u001f:]/.test(name) &&
      name.split('/').every(function (p) { return p !== '' && p !== '.' && p !== '..'; });
  }

  // files: [{ name, data: Uint8Array, mtime: Date }] -> zip bytes (stored, UTF-8 names).
  function pack(files, info) {
    var enc = new TextEncoder(), parts = [], dir = [], at = 0;
    var all = [{ name: MANIFEST, mtime: new Date(), data: enc.encode(JSON.stringify({ format: 1, files: files.length, build: info || null }, null, 1)) }].concat(files);
    all.forEach(function (f) {
      var name = enc.encode(f.name), d = f.mtime instanceof Date && f.mtime.getFullYear() >= 1980 ? f.mtime : new Date(1980, 0, 1);
      var time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1;
      var date = (d.getFullYear() - 1980) << 9 | (d.getMonth() + 1) << 5 | d.getDate();
      var crc = crc32(f.data), size = f.data.length;
      var common = function (v, o) {      // the fields both headers share, from "version needed" on
        v.setUint16(o, 20, true); v.setUint16(o + 2, 0x0800, true); v.setUint16(o + 4, 0, true);
        v.setUint16(o + 6, time, true); v.setUint16(o + 8, date, true); v.setUint32(o + 10, crc, true);
        v.setUint32(o + 14, size, true); v.setUint32(o + 18, size, true); v.setUint16(o + 22, name.length, true);
      };
      var l = new DataView(new ArrayBuffer(30)); l.setUint32(0, 0x04034b50, true); common(l, 4);
      var c = new DataView(new ArrayBuffer(46)); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); common(c, 6);
      c.setUint32(42, at, true);
      parts.push(new Uint8Array(l.buffer), name, f.data);
      dir.push(new Uint8Array(c.buffer), name);
      at += 30 + name.length + size;
    });
    var dirSize = dir.reduce(function (n, p) { return n + p.length; }, 0);
    var e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, all.length, true); e.setUint16(10, all.length, true); e.setUint32(12, dirSize, true); e.setUint32(16, at, true);
    var out = new Uint8Array(at + dirSize + 22), o = 0;
    parts.concat(dir, [new Uint8Array(e.buffer)]).forEach(function (p) { out.set(p, o); o += p.length; });
    return out;
  }

  // Inflate at most `size` bytes: the size a file claims is checked against the limit before this, so
  // stopping there is what keeps a small file from unpacking into gigabytes.
  async function inflate(u8, size) {
    var rd = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    var out = new Uint8Array(size), at = 0;
    for (;;) {
      var r = await rd.read();
      if (r.done) break;
      if (at + r.value.length > size) { rd.cancel().catch(function () {}); throw new Error('longer than it claims'); }
      out.set(r.value, at); at += r.value.length;
    }
    if (at !== size) throw new Error('shorter than it claims');
    return out;
  }

  // zip bytes -> [{ name, data }] without the manifest. Throws an Error a player can read. Also takes a
  // backup that was unpacked and zipped again (deflate, folder entries).
  async function unpack(u8) {
    var v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), end = -1;
    for (var i = u8.length - 22; i >= 0 && i >= u8.length - 22 - 65535; i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
    if (end < 0) throw new Error('This is not a backup file, or it is incomplete.');
    var count = v.getUint16(end + 10, true), at = v.getUint32(end + 16, true), files = [], seen = {}, total = 0, manifest = null;
    if (count > MAX_FILES) throw new Error('This backup has too many files.');
    try {
      for (var n = 0; n < count; n++) {
        if (v.getUint32(at, true) !== 0x02014b50) throw new Error('bad directory');
        var flags = v.getUint16(at + 8, true), method = v.getUint16(at + 10, true), crc = v.getUint32(at + 16, true);
        var csize = v.getUint32(at + 20, true), size = v.getUint32(at + 24, true), nlen = v.getUint16(at + 28, true);
        var local = v.getUint32(at + 42, true);
        if (at + 46 + nlen > u8.length) throw new Error('bad directory');
        var name = new TextDecoder('utf-8', { fatal: true }).decode(u8.subarray(at + 46, at + 46 + nlen));
        at += 46 + nlen + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
        if (/\/$/.test(name)) continue;
        if (!safeName(name) || seen[name.toLowerCase()]) throw new Error('unsafe name');
        seen[name.toLowerCase()] = true;
        if ((flags & 1) || (method !== 0 && method !== 8)) throw new Error('unsupported entry');
        if ((total += size) > MAX_BYTES) throw new Error('too large');
        if (v.getUint32(local, true) !== 0x04034b50) throw new Error('bad entry');
        var from = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
        if (from + csize > u8.length || (method === 0 && csize !== size)) throw new Error('bad entry');
        var raw = u8.subarray(from, from + csize), data = method === 0 ? raw : await inflate(raw, size);
        if (crc32(data) !== crc) throw new Error('checksum');
        if (name === MANIFEST) manifest = JSON.parse(new TextDecoder().decode(data)); else files.push({ name: name, data: data });
      }
    } catch (e) {
      throw new Error('This backup is damaged (' + e.message + '). Nothing was changed.');
    }
    if (!manifest) throw new Error('This zip is not a backup made by this page. Nothing was changed.');
    if (manifest.format !== 1) throw new Error('This backup was made by a newer version of this page. Nothing was changed.');
    if (!files.length) throw new Error('This backup is empty. Nothing was changed.');
    return files;
  }

  // Every file under /gxuser, names relative to it.
  function collect(FS) {
    var out = [];
    (function walk(dir, rel) {
      FS.readdir(dir).forEach(function (n) {
        if (n === '.' || n === '..' || /^\.gx-map-\d+$/.test(n)) return;   // .gx-map-N: the engine's working copy
        var p = dir + '/' + n, st = FS.stat(p);
        if (FS.isDir(st.mode)) walk(p, rel + n + '/');
        else if (FS.isFile(st.mode)) out.push({ name: rel + n, data: FS.readFile(p), mtime: st.mtime });
      });
    })(MOUNT, '');
    return out;
  }

  function exists(FS, p) { try { FS.stat(p); return true; } catch (e) { return false; } }

  // Write the checked files, then wait until they are in IndexedDB.
  function apply(FS, files) {
    files.forEach(function (f) {
      var p = MOUNT + '/' + f.name;
      FS.mkdirTree(p.slice(0, p.lastIndexOf('/')));
      FS.writeFile(p, f.data);
    });
    return new Promise(function (res, rej) { FS.syncfs(false, function (e) { e ? rej(e) : res(); }); });
  }

  function storage() {
    var M = root.Module;
    if (!M || !M.FS || root.gxUserDataState !== 'ready') throw new Error('Start the game first: your saves are not loaded yet.');
    return M.FS;
  }

  function wire(doc) {
    var say = doc.getElementById('gxbackupmsg'), pick = doc.getElementById('gxbackupfile'), go = doc.getElementById('gxbackupgo');
    var pending = null;
    function show(t, ask) { say.textContent = t; go.hidden = !ask; if (!ask) pending = null; }
    doc.getElementById('gxbackupsave').onclick = function () {
      try {
        var files = collect(storage());
        if (!files.length) return show('There are no saves in this browser yet.');
        var url = URL.createObjectURL(new Blob([pack(files, root.__gxBuild)], { type: 'application/zip' }));
        var a = doc.createElement('a'), d = new Date(), two = function (n) { return (n < 10 ? '0' : '') + n; };
        a.href = url; a.download = 'generalsx-saves-' + d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + '.zip';
        a.click();
        setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
        show('Saved ' + files.length + ' files to ' + a.download + '.');
      } catch (e) { show(e.message); }
    };
    doc.getElementById('gxbackuprestore').onclick = function () { pick.value = ''; pick.click(); };
    pick.onchange = async function () {
      var f = pick.files[0];
      if (!f) return;
      show('Checking ' + f.name + '…');
      try {
        var FS = storage();
        if (f.size > MAX_BYTES) throw new Error('This file is too large to be a backup.');
        var files = await unpack(new Uint8Array(await f.arrayBuffer()));
        var old = files.filter(function (x) { return exists(FS, MOUNT + '/' + x.name); }).length;
        show(files.length + ' files in this backup' + (old ? '; ' + old + ' already exist here and will be replaced' : '') +
          '. The page reloads afterwards, so save a running game first.', true);
        pending = files;
      } catch (e) { show(e.message); }
    };
    go.onclick = async function () {
      var files = pending;
      if (!files) return;
      show('Restoring…');
      try { await apply(storage(), files); root.location.reload(); }
      catch (e) { show('The restore failed: ' + (e && e.message || e)); }
    };
  }

  var api = { pack: pack, unpack: unpack, safeName: safeName, collect: collect, wire: wire };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.gxSaveBackup = api;
})(typeof window !== 'undefined' ? window : globalThis);
