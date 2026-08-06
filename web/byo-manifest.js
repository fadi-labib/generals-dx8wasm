// SPDX-License-Identifier: GPL-3.0-only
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
// hash-based check in the Manage screen is where a stronger claim belongs.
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
    var missing = [], short = [], groups = {}, requiredAffected = false;
    var G = window.GXByoGroups;

    for (var i = 0; i < manifest.files.length; i++) {
      var f = manifest.files[i], got = null;
      try { got = await sizeOf(assetDir, f.path); }
      catch (e) { got = null; }

      if (got === null) missing.push(f.name);
      else if (got !== f.size) short.push({ name: f.name, want: f.size, got: got });
      else continue;

      var gid = f.group || G.groupOf(f.name);
      if (gid) {
        groups[gid] = true;
        if (G.GROUPS[gid] && G.GROUPS[gid].required) requiredAffected = true;
      }
    }

    return {
      ok: missing.length === 0 && short.length === 0,
      missing: missing, short: short,
      groups: Object.keys(groups),
      requiredAffected: requiredAffected
    };
  }

  window.GXByoManifest = { NAME: NAME, write: write, read: read, verify: verify };
})();
