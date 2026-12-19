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
// the right length with the wrong contents. Nothing in the UI may claim more than that; the
// Manage screen's deep check reads every byte of every file instead of just its length -- it
// therefore also catches a read that errors or truncates mid-stream, but it still computes no
// hash and cannot detect a file of the right length with the wrong contents either. Closing that
// gap (hash while copying at import, boot check stays size-only) is designed in docs/HASH-DESIGN.md
// (issue 34); until it is implemented, nothing here may claim more than length.
(function () {
  'use strict';
  var NAME = '.gx-manifest.json';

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
    return {
      schema: 1,
      createdAt: new Date().toISOString(),
      inferred: true,
      selection: { music: has('music'), speech: has('speech') },
      skirmishOnly: false,
      files: files
    };
  }

  window.GXByoManifest = { NAME: NAME, write: write, read: read, verify: verify, adopt: adopt };
})();
