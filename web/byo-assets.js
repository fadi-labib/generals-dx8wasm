// SPDX-License-Identifier: GPL-3.0-only
// Bring-Your-Own-assets loader for GeneralsX wasm (distribution / sub-project F, slice 2).
//
// We cannot legally redistribute the retail Zero Hour game data, so for public/static
// deployment the player supplies their OWN installed copy once: this module shows a first-run
// screen, reads the needed .big archives (+ loose Data\Scripts) from the picked folder via the
// File System Access API, stores them in OPFS (persistent, origin-private), and on every later
// load mounts them into the engine's in-memory filesystem — exactly where the emscripten
// preload bundle would have put them (/<name>.big, /Data/Scripts/...). No asset ever leaves the
// user's machine or touches our server.
//
// Wiring (see web/game-html.mjs byoAssets option): include this BEFORE GeneralsXZH.js, do NOT
// include assets.js (the preload bundle). It defines Module.preRun to mount from OPFS, and if
// no assets are stored yet it shows the picker and holds boot until ingest completes.
(function () {
  'use strict';
  var OPFS_DIR = 'gx-assets';
  var MARKER = '.gx-complete';

  // Archives to ingest, mirroring pack-assets.sh IN_GAME=1. Each is searched in the folder
  // root first, then the base-Generals subdir; the first hit wins (root = Zero Hour). Both
  // maps.big and MapsZH.big are distinct names, so both are stored and the engine's ZH-over-
  // base archive precedence (StdBIGFileSystem) still decides files shared *inside* them.
  var ZH_BIGS = ['INIZH.big','EnglishZH.big','W3DEnglishZH.big','WindowZH.big','TexturesZH.big',
    'TerrainZH.big','AudioZH.big','AudioEnglishZH.big','MusicZH.big','SpeechZH.big',
    'SpeechEnglishZH.big','W3DZH.big','MapsZH.big','Music.big'];
  var BASE_BIGS = ['Textures.big','W3D.big','Terrain.big','maps.big','Audio.big',
    'AudioEnglish.big','Speech.big','SpeechEnglish.big'];
  var BASE_SUBDIRS = ['ZH_Generals','Generals']; // Steam layout / sibling install

  function opfsRoot() { return navigator.storage.getDirectory(); }

  async function getAssetDir(create) {
    var root = await opfsRoot();
    return root.getDirectoryHandle(OPFS_DIR, { create: !!create });
  }

  async function hasAssets() {
    try {
      var dir = await getAssetDir(false);
      await dir.getFileHandle(MARKER, { create: false });
      return true;
    } catch (e) { return false; }
  }

  // Find a named file in the picked directory (root first, then base subdirs).
  async function findFile(dirHandle, name) {
    try { return await dirHandle.getFileHandle(name, { create: false }); } catch (e) {}
    for (var i = 0; i < BASE_SUBDIRS.length; i++) {
      try {
        var sub = await dirHandle.getDirectoryHandle(BASE_SUBDIRS[i], { create: false });
        return await sub.getFileHandle(name, { create: false });
      } catch (e) {}
    }
    return null;
  }

  async function writeToOPFS(assetDir, relPath, file, onProgress) {
    // relPath may contain '/', create intermediate OPFS dirs.
    var parts = relPath.split('/');
    var dir = assetDir;
    for (var i = 0; i < parts.length - 1; i++) dir = await dir.getDirectoryHandle(parts[i], { create: true });
    var fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
    var w = await fh.createWritable();
    await w.write(file);
    await w.close();
    if (onProgress) onProgress(file.size);
  }

  async function ingestFromFolder(dirHandle, status, progress) {
    var assetDir = await getAssetDir(true);
    var wanted = [];
    ZH_BIGS.concat(BASE_BIGS).forEach(function (n) { if (wanted.indexOf(n) < 0) wanted.push(n); });

    // Pre-pass: locate the archives and total their size for a real progress bar.
    // getFile() is metadata-only (no bytes read), so this is fast.
    var files = [], total = 0;
    for (var i = 0; i < wanted.length; i++) {
      status('Scanning ' + wanted[i] + ' (' + (i + 1) + '/' + wanted.length + ')…');
      var fh = await findFile(dirHandle, wanted[i]);
      if (!fh) { console.warn('[byo] not found (skipping):', wanted[i]); continue; }
      var file = await fh.getFile();
      files.push({ name: wanted[i], file: file }); total += file.size;
    }
    if (files.length === 0) throw new Error('No .big archives found — pick your "Command & Conquer Generals Zero Hour" folder.');

    // Write pass with cumulative byte progress.
    var GB = 1073741824, written = 0;
    for (var j = 0; j < files.length; j++) {
      status('Importing ' + files[j].name + ' (' + (j + 1) + '/' + files.length + ')…');
      await writeToOPFS(assetDir, files[j].name, files[j].file);
      written += files[j].file.size;
      if (progress) progress(written / total, (written / GB).toFixed(2) + ' / ' + (total / GB).toFixed(2) + ' GB');
    }

    // Loose Data\Scripts (skirmish AI scripts) — best-effort.
    try {
      var data = await dirHandle.getDirectoryHandle('Data', { create: false });
      var scripts = await data.getDirectoryHandle('Scripts', { create: false });
      for await (var entry of scripts.values()) {
        if (entry.kind === 'file') {
          status('Reading Data/Scripts/' + entry.name + '…');
          await writeToOPFS(assetDir, 'Data/Scripts/' + entry.name, await entry.getFile());
        }
      }
    } catch (e) { /* optional */ }

    // Completion marker.
    var mfh = await assetDir.getFileHandle(MARKER, { create: true });
    var mw = await mfh.createWritable(); await mw.write(new Blob([String(Date.now())])); await mw.close();
  }

  // Recursively copy OPFS assets into the emscripten FS (MEMFS) at the root, matching the
  // preload bundle's mount points. Called from Module.preRun; gates boot via a run dependency.
  async function mountToFS(Module) {
    var assetDir = await getAssetDir(false);
    async function walk(dir, prefix) {
      for await (var entry of dir.values()) {
        if (entry.name === MARKER) continue;
        var path = prefix + entry.name;
        if (entry.kind === 'directory') {
          try { Module.FS.mkdirTree ? Module.FS.mkdirTree('/' + path) : Module.FS.mkdir('/' + path); } catch (e) {}
          await walk(entry, path + '/');
        } else {
          var file = await entry.getFile();
          var buf = new Uint8Array(await file.arrayBuffer());
          Module.FS.writeFile('/' + path, buf);
        }
      }
    }
    await walk(assetDir, '');
  }

  // ---- first-run picker UI ----
  function showPicker(onPick) {
    var ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;z-index:50;background:#0b0f17;color:#dfe6f2;' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
      'font:15px/1.5 system-ui,sans-serif;text-align:center;padding:24px';
    ov.innerHTML =
      '<h1 style="font-weight:700;margin:0 0 8px">Command &amp; Conquer Generals: Zero Hour</h1>' +
      '<p style="max-width:520px;opacity:.85">This runs your own installed game data — nothing is uploaded. ' +
      'Select your <b>Zero Hour</b> install folder (the one containing <code>INIZH.big</code>, ' +
      '<code>MapsZH.big</code>, …). It is stored privately in your browser and reused next time.</p>' +
      '<button id="gxpick" style="margin-top:14px;padding:10px 18px;font:15px system-ui;cursor:pointer;' +
      'border-radius:8px;border:1px solid #3a6;background:#1c6;color:#032">Select game folder</button>' +
      '<div id="gxbar" style="width:340px;max-width:80vw;height:8px;background:#1a2233;border-radius:4px;' +
      'margin-top:16px;overflow:hidden;display:none"><div id="gxfill" style="height:100%;width:0;' +
      'background:#1c6;transition:width .2s"></div></div>' +
      '<p id="gxstat" style="margin-top:10px;min-height:1.4em;opacity:.9"></p>';
    document.body.appendChild(ov);
    var stat = ov.querySelector('#gxstat'), bar = ov.querySelector('#gxbar'), fill = ov.querySelector('#gxfill');
    var setStat = function (t) { stat.textContent = t; };
    var setProgress = function (frac, text) {
      bar.style.display = 'block';
      fill.style.width = Math.max(0, Math.min(100, frac * 100)) + '%';
      if (text) stat.textContent = 'Importing ' + text + ' — do not close this tab';
    };
    ov.querySelector('#gxpick').onclick = async function () {
      if (!window.showDirectoryPicker) { setStat('This browser lacks the File System Access API — use desktop Chrome/Edge.'); return; }
      try {
        var dir = await window.showDirectoryPicker({ id: 'gx-zh', mode: 'read' });
        setStat('Importing… (first time only; this can take a minute)');
        await ingestFromFolder(dir, setStat, setProgress);
        fill.style.width = '100%'; setStat('Done — starting…');
        onPick();
      } catch (e) { setStat('' + (e && e.message ? e.message : e)); }
    };
  }

  // ---- boot integration ----
  window.Module = window.Module || {};
  var Module = window.Module;
  Module.preRun = Module.preRun || [];
  Module.preRun.push(function () {
    Module.addRunDependency('gx-byo-assets');
    (async function () {
      try {
        if (!(await hasAssets())) {
          // Hold here until the user picks a folder and ingest completes, then reload so the
          // engine starts cleanly with assets present.
          await new Promise(function (resolve) { showPicker(resolve); });
          location.reload();
          return; // never removes the dependency; the reload restarts boot with assets ready
        }
        await mountToFS(Module);
      } catch (e) {
        console.error('[byo] mount failed:', e);
      }
      Module.removeRunDependency('gx-byo-assets');
    })();
  });
})();
