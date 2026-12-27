// SPDX-License-Identifier: GPL-3.0-or-later
// The install manifest, and the boot-time check that reads it.
//
// What this replaces: hasAssets() used to test for the presence of a single marker file
// (.gx-complete). That marker survives eviction, a half-written import and partial site-data
// clearing, so the game booted into a broken world with nothing to explain it -- a check that
// passed for the wrong reason.
//
// verify() compares byte SIZES only: getFile() is metadata, so ~22 entries resolve in
// milliseconds and this can run on every boot. It therefore catches exactly the two failures
// OPFS produces (a file evicted, a file truncated mid-write) and cannot catch a file that is
// the right length with the wrong contents.
//
// Contents are covered separately. Every import hashes each file (SHA-256) as it copies it,
// reads the written file back and hashes it again, and records the hash in the manifest
// (files[].sha256). deepCheck() -- the Manage screen's "Check game data" -- streams every file
// and compares against that hash, so it DOES catch a right-length file with wrong contents.
// Manifests written before hashing existed have no sha256; for those deepCheck() can only say
// the file read back completely at the right size, and reports them as unhashed, not as good.
(function () {
  'use strict';
  var NAME = '.gx-manifest.json';

  // ---- SHA-256, incremental ----
  //
  // crypto.subtle.digest() only hashes a whole buffer, and the archives are up to ~330 MB each:
  // holding one in memory to hash it is exactly what the import must not do. This is a plain
  // FIPS 180-4 implementation fed chunk by chunk from a stream (checked against node:crypto by
  // web-runtime/byo-hash-test.mjs, including chunk boundaries that split a 64-byte block).
  var K = new Int32Array([
    0x428a2f98, 0x71374491, -0x4a3f0431, -0x164a245b, 0x3956c25b, 0x59f111f1, -0x6dc07d5c, -0x54e3a12b,
    -0x27f85568, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, -0x7f214e02, -0x6423f959, -0x3e640e8c,
    -0x1b64963f, -0x1041b87a, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    -0x67c1aeae, -0x57ce3993, -0x4ffcd838, -0x40a68039, -0x391ff40d, -0x2a586eb9, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, -0x7e3d36d2, -0x6d8dd37b,
    -0x5d40175f, -0x57e599b5, -0x3db47490, -0x3893ae5d, -0x2e6d17e7, -0x2966f9dc, -0xbf1ca7b, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, -0x7b3787ec, -0x7338fdf8, -0x6f410006, -0x5baf9315, -0x41065c09, -0x398e870e
  ]);

  function Sha256() {
    this.h = new Int32Array([0x6a09e667, -0x4498517b, 0x3c6ef372, -0x5ab00ac6,
                             0x510e527f, -0x64fa9774, 0x1f83d9ab, 0x5be0cd19]);
    this.w = new Int32Array(64);
    this.buf = new Uint8Array(64);
    this.bufLen = 0;
    this.total = 0;            // bytes, as a double: exact far beyond any archive size
  }

  Sha256.prototype._block = function (b, o) {
    var w = this.w, h = this.h, i, t1, t2;
    for (i = 0; i < 16; i++, o += 4) w[i] = (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
    for (i = 16; i < 64; i++) {
      var x = w[i - 15], y = w[i - 2];
      var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    var a = h[0], bb = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (i = 0; i < 64; i++) {
      var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      t2 = (S0 + ((a & bb) ^ (a & c) ^ (bb & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + bb) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
  };

  Sha256.prototype.update = function (u8) {
    var i = 0, n = u8.length;
    this.total += n;
    if (this.bufLen) {
      while (i < n && this.bufLen < 64) this.buf[this.bufLen++] = u8[i++];
      if (this.bufLen < 64) return this;
      this._block(this.buf, 0);
      this.bufLen = 0;
    }
    for (; i + 64 <= n; i += 64) this._block(u8, i);
    while (i < n) this.buf[this.bufLen++] = u8[i++];
    return this;
  };

  Sha256.prototype.hex = function () {
    var bits = this.total * 8, pad = new Uint8Array(((this.bufLen < 56) ? 56 : 120) - this.bufLen + 8);
    pad[0] = 0x80;
    var hi = Math.floor(bits / 4294967296), lo = bits >>> 0, L = pad.length;
    pad[L - 8] = hi >>> 24; pad[L - 7] = hi >>> 16; pad[L - 6] = hi >>> 8; pad[L - 5] = hi;
    pad[L - 4] = lo >>> 24; pad[L - 3] = lo >>> 16; pad[L - 2] = lo >>> 8; pad[L - 1] = lo;
    var total = this.total;
    this.update(pad);
    this.total = total;
    var out = '';
    for (var i = 0; i < 8; i++) out += ('00000000' + (this.h[i] >>> 0).toString(16)).slice(-8);
    return out;
  };

  // Stream a File/Blob through SHA-256. onBytes(n) reports progress per chunk. Reads in slices
  // rather than via blob.stream() so the chunk size is ours (8 MiB) and every chunk is awaited,
  // which keeps the page responsive while a few hundred MB go through.
  var CHUNK = 8 * 1048576;
  async function hashBlob(blob, onBytes) {
    var sha = new Sha256();
    for (var off = 0; off < blob.size; off += CHUNK) {
      var u8 = new Uint8Array(await blob.slice(off, Math.min(off + CHUNK, blob.size)).arrayBuffer());
      sha.update(u8);
      if (onBytes) onBytes(u8.length);
    }
    return sha.hex();
  }

  async function handleAt(assetDir, relPath) {
    var parts = relPath.split('/'), dir = assetDir;
    for (var i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i], { create: false });
    }
    return dir.getFileHandle(parts[parts.length - 1], { create: false });
  }

  // The Manage screen's opt-in "Check game data": reads every byte of every file in the manifest.
  // Each result is one of: 'ok' (hash matches), 'unhashed' (read back completely at the right
  // size, but the manifest predates hashing, so contents could not be compared), 'missing',
  // 'size' (wrong length), 'content' (right length, wrong hash), 'unreadable' (a read failed).
  async function deepCheck(assetDir, manifest, onFile) {
    var results = [];
    for (var i = 0; i < manifest.files.length; i++) {
      var f = manifest.files[i], r = { name: f.name, path: f.path, status: 'ok' };
      try {
        var file = await (await handleAt(assetDir, f.path)).getFile();
        if (file.size !== f.size) r.status = 'size';
        else {
          var hex = await hashBlob(file);
          if (!f.sha256) r.status = 'unhashed';
          else if (hex !== f.sha256) r.status = 'content';
        }
      } catch (e) {
        r.status = (e && e.name === 'NotFoundError') ? 'missing' : 'unreadable';
      }
      results.push(r);
      if (onFile) onFile(r, i + 1, manifest.files.length);
    }
    return results;
  }

  async function write(assetDir, manifest) {
    var fh = await assetDir.getFileHandle(NAME, { create: true });
    var w = await fh.createWritable();
    await w.write(new Blob([JSON.stringify(manifest)]));
    await w.close();
  }

  // null rather than throwing: "no manifest" is a normal state (a fresh browser, or an install
  // made by the pre-wizard build), and callers branch on it.
  async function read(assetDir) {
    try {
      var fh = await assetDir.getFileHandle(NAME, { create: false });
      var text = await (await fh.getFile()).text();
      var man = JSON.parse(text);
      return (man && man.schema === 1 && Array.isArray(man.files)) ? man : null;
    } catch (e) { return null; }
  }

  async function sizeOf(assetDir, relPath) {
    var parts = relPath.split('/'), dir = assetDir;
    for (var i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i], { create: false });
    }
    var fh = await dir.getFileHandle(parts[parts.length - 1], { create: false });
    return (await fh.getFile()).size;
  }

  async function verify(assetDir, manifest) {
    // missing/short are keyed by NAME for display (a repair screen lists file names), but a
    // caller that needs to drop entries afterwards (played-without) must not match by name --
    // two entries can share a name at different paths (an archive vs. a same-named
    // Data/Scripts file), and sizeOf() above already keys off path, not name. missingPaths and
    // short[].path carry the same information keyed correctly, additively, so nothing that
    // already reads .missing or .short.name/.want/.got breaks.
    var missing = [], missingPaths = [], short = [], groups = {}, requiredAffected = false;
    var G = window.GXByoGroups;

    for (var i = 0; i < manifest.files.length; i++) {
      var f = manifest.files[i], got = null;
      try { got = await sizeOf(assetDir, f.path); }
      catch (e) { got = null; }

      if (got === null) { missing.push(f.name); missingPaths.push(f.path); }
      else if (got !== f.size) short.push({ name: f.name, path: f.path, want: f.size, got: got });
      else continue;

      var gid = f.group || G.groupOf(f.name);
      if (gid) {
        groups[gid] = true;
        if (G.GROUPS[gid] && G.GROUPS[gid].required) requiredAffected = true;
      }
    }

    return {
      ok: missing.length === 0 && short.length === 0,
      missing: missing, missingPaths: missingPaths, short: short,
      groups: Object.keys(groups),
      requiredAffected: requiredAffected
    };
  }

  // A pre-wizard install has files and a .gx-complete marker but no manifest. Synthesise one
  // from what is actually on disk and mark it inferred: those sizes become the baseline from
  // then on, and nobody is re-imported merely for upgrading. Dotfiles are skipped from the file
  // list -- the marker is not an asset, and adopting it would make every later verify() fail once
  // it is removed.
  //
  // The .gx-complete marker is REQUIRED, and its absence returns null. That is the whole
  // difference between the two states this function has to tell apart, because both look like
  // "OPFS holds some .big files and no manifest":
  //   * a pre-wizard install -- the old build wrote .gx-complete only after a successful import;
  //   * an INTERRUPTED import -- the player closed the tab after two archives were written, and
  //     neither the marker nor (in the wizard build) the manifest was ever written.
  // Adopting the second would synthesise a manifest from a half-copied tree, verify() would then
  // pass forever against those sizes, and the game would boot into missing assets with no repair
  // ever offered -- exactly the oracle-that-passes-for-the-wrong-reason the manifest exists to
  // kill. A marker-less, manifest-less tree is therefore treated as a fresh install.
  async function adopt(assetDir) {
    var G = window.GXByoGroups, files = [];

    try { await assetDir.getFileHandle('.gx-complete', { create: false }); }
    catch (e) { return null; }

    async function walk(dir, prefix) {
      for await (var entry of dir.values()) {
        if (entry.name.charAt(0) === '.') continue;
        var path = prefix + entry.name;
        if (entry.kind === 'directory') { await walk(entry, path + '/'); continue; }
        files.push({
          name: entry.name, path: path,
          size: (await entry.getFile()).size,
          group: G.groupOf(entry.name) || 'core'
        });
      }
    }
    await walk(assetDir, '');

    if (!files.some(function (f) { return /\.big$/i.test(f.name); })) return null;

    var has = function (gid) { return files.some(function (f) { return f.group === gid; }); };
    var selection = { music: has('music'), speech: has('speech') };
    if (has('movies')) selection.movies = true;
    return {
      schema: 1,
      createdAt: new Date().toISOString(),
      inferred: true,
      selection: selection,
      skirmishOnly: false,
      files: files
    };
  }

  window.GXByoManifest = { NAME: NAME, write: write, read: read, verify: verify, adopt: adopt,
    deepCheck: deepCheck, hashBlob: hashBlob, Sha256: Sha256, handleAt: handleAt };
})();
