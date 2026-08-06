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

  // ---- ingest (wizard step 6, and repair) ----
  //
  // Two callers, one function. A first run passes only:null and imports everything the selection
  // names. A repair passes only:['SpeechZH.big', ...] and imports just those, merging the result
  // into the manifest already on disk instead of replacing it -- which is what keeps a repair
  // from silently forgetting the groups it was not asked about.
  async function ingest(dirHandle, options) {
    var opts = options || {};
    var selection = opts.selection || { music: true, speech: true };
    var status = opts.onStatus || function () {};
    var progress = opts.onProgress || function () {};
    var assetDir = await getAssetDir(true);
    var G = window.GXByoGroups;

    var wanted = G.archivesFor(selection);
    if (opts.only) {
      wanted = wanted.filter(function (a) { return opts.only.indexOf(a.name) >= 0; });
    }

    // Pre-pass: locate and total. getFile() is metadata-only, so this reads no bytes and gives
    // the progress bar a real denominator instead of a file count.
    var found = [], total = 0;
    for (var i = 0; i < wanted.length; i++) {
      status('Checking ' + wanted[i].name + ' (' + (i + 1) + '/' + wanted.length + ')');
      var fh = await findFile(dirHandle, wanted[i].name);
      if (!fh) { console.warn('[byo] not found (skipping):', wanted[i].name); continue; }
      var file = await fh.getFile();
      found.push({ name: wanted[i].name, group: wanted[i].group, file: file });
      total += file.size;
    }

    if (found.length === 0) {
      throw new Error('No game files found here — pick the folder that contains INIZH.big.');
    }

    var GB = 1073741824, written = 0, entries = [];
    for (var j = 0; j < found.length; j++) {
      status('Copying ' + found[j].name + ' (' + (j + 1) + '/' + found.length + ')');
      await writeToOPFS(assetDir, found[j].name, found[j].file);
      written += found[j].file.size;
      entries.push({ name: found[j].name, path: found[j].name,
        size: found[j].file.size, group: found[j].group });
      progress(total ? written / total : 1,
        (written / GB).toFixed(2) + ' of ' + (total / GB).toFixed(2) + ' GB');
    }

    // Loose Data\Scripts (the skirmish AI needs these) — kilobytes, always taken, best-effort.
    try {
      var data = await dirHandle.getDirectoryHandle('Data', { create: false });
      var scripts = await data.getDirectoryHandle('Scripts', { create: false });
      for await (var se of scripts.values()) {
        if (se.kind !== 'file') continue;
        status('Copying Data/Scripts/' + se.name);
        var sf = await se.getFile();
        await writeToOPFS(assetDir, 'Data/Scripts/' + se.name, sf);
        entries.push({ name: se.name, path: 'Data/Scripts/' + se.name, size: sf.size, group: 'core' });
      }
    } catch (e) { /* optional */ }

    // Merge on repair, replace on a first run.
    var prev = opts.only ? await window.GXByoManifest.read(assetDir) : null;
    var files = entries;
    if (prev) {
      var byPath = {};
      prev.files.forEach(function (f) { byPath[f.path] = f; });
      entries.forEach(function (f) { byPath[f.path] = f; });
      files = Object.keys(byPath).map(function (k) { return byPath[k]; });
    }

    var manifest = {
      schema: 1,
      createdAt: new Date().toISOString(),
      selection: selection,
      skirmishOnly: !!opts.skirmishOnly,
      files: files
    };
    await window.GXByoManifest.write(assetDir, manifest);
    progress(1, 'Done');

    // Remember the folder so a later repair can re-copy only what is damaged. Best-effort: a
    // failure here costs a repair path, not the import.
    if (window.GXByoHandle) await window.GXByoHandle.save(dirHandle);

    return manifest;
  }

  // ---- on-demand OPFS reads (?opfs=1) ----
  //
  // Without this, every archive is copied OPFS -> MEMFS at boot: ~1.3 GiB of the player's own
  // data, held in the wasm heap for the whole session, when it is already sitting in storage.
  // With ?opfs=1 the archive list goes to an I/O worker instead and the engine reads ranges
  // through it on demand (dx8wasm_opfs_read). Loose Data/Scripts files are kilobytes and are
  // still written to MEMFS, so only the archives change.
  //
  // Every failure path here returns false, and the caller then does the full in-RAM mount — the
  // previous behaviour, exactly. That is deliberate: this can ship enabled without the risk
  // landing on the player. It is also why a harness must assert on opfs.read.count and not on
  // the game booting, since the fallback boots too.
  function opfsRequested() {
    try { return /(^|[?&])opfs=1(&|$)/.test(location.search) || window.GX_OPFS === true; }
    catch (e) { return false; }
  }

  async function mountViaOpfs(Module, entries) {
    if (!self.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
      console.warn('[byo] ?opfs=1 ignored: no cross-origin isolation, so no shared memory');
      return false;
    }
    if (!Module._dx8wasm_opfs_init || !Module._dx8wasm_opfs_control_addr) {
      console.warn('[byo] ?opfs=1 ignored: engine lacks the OPFS exports (rebuild needed)');
      return false;
    }
    Module._dx8wasm_opfs_init();                     // 0 means "already allocated", not failure
    var addr = Module._dx8wasm_opfs_control_addr();
    if (!addr) { console.warn('[byo] ?opfs=1 ignored: control block allocation failed'); return false; }

    // The worker needs the wasm memory object itself — it is the SharedArrayBuffer the control
    // block lives in. Both of these are Emscripten runtime exports (see emscripten.cmake); if
    // neither is present, say so instead of throwing inside the promise below.
    var mem = (Module.HEAPU8 && Module.HEAPU8.buffer) || (Module.wasmMemory && Module.wasmMemory.buffer);
    if (!mem) { console.warn('[byo] ?opfs=1 ignored: no HEAPU8/wasmMemory export on Module'); return false; }
    if (typeof SharedArrayBuffer !== 'undefined' && !(mem instanceof SharedArrayBuffer)) {
      console.warn('[byo] ?opfs=1 ignored: wasm memory is not shared (build lacks -pthread?)');
      return false;
    }

    var worker = new Worker('opfs-io-worker.js');
    var ready = await new Promise(function (resolve) {
      var t = setTimeout(function () { resolve(null); }, 15000);
      worker.onmessage = function (e) { clearTimeout(t); resolve(e.data); };
      worker.onerror = function (e) { clearTimeout(t); resolve({ type: 'error', message: String(e.message || e) }); };
      worker.postMessage({ type: 'init', memory: mem, addr: addr, files: entries });
    });
    if (!ready || ready.type !== 'ready') {
      console.warn('[byo] OPFS I/O worker did not come up:', ready && ready.message || ready);
      worker.terminate();
      return false;
    }
    // addr is published so a harness (or DevTools) can read the control header live — state,
    // epoch, current request — which is the only way to tell "the engine is blocked waiting on a
    // read" apart from "the engine never asked", since a blocked engine thread also stops
    // flushing telemetry.
    window.__gxOpfs = { on: true, sync: ready.sync, async: ready.async, addr: addr,
      files: entries.map(function (f) { return f.name; }) };
    console.log('[byo] OPFS on-demand reads active: ' + ready.sync + ' sync handle(s), ' +
      ready.async + ' async fallback(s), ' + entries.length + ' archive(s) NOT copied to RAM');
    return true;
  }

  // Recursively copy OPFS assets into the emscripten FS (MEMFS) at the root, matching the
  // preload bundle's mount points. Called from Module.preRun; gates boot via a run dependency.
  async function mountToFS(Module) {
    var assetDir = await getAssetDir(false);

    // With ?opfs=1, hand the top-level archives to the I/O worker and skip copying them. The
    // list is gathered before the walk so a worker failure can still fall back to copying
    // everything.
    var served = {};
    if (opfsRequested()) {
      var entries = [];
      for await (var top of assetDir.values()) {
        if (top.kind === 'file' && /\.big$/i.test(top.name)) {
          entries.push({ name: top.name, path: OPFS_DIR + '/' + top.name, size: (await top.getFile()).size });
        }
      }
      if (entries.length && await mountViaOpfs(Module, entries)) {
        entries.forEach(function (e) {
          served[e.name] = true;
          // A ZERO-BYTE placeholder still has to exist in MEMFS. The engine discovers archives
          // by globbing the filesystem — StdBIGFileSystem::loadBigFilesFromDirectory asks
          // TheLocalFileSystem for "*.big" — so an archive that is not listed there is never
          // opened, never mounted, and the game boots with no assets at all. (Measured: without
          // these, opfs.read.count stayed 0 and the engine never reached the simulation, while
          // every OPFS handle opened perfectly.) The placeholder costs nothing: the open() that
          // follows is intercepted before it ever touches this file.
          try { Module.FS.writeFile('/' + e.name, new Uint8Array(0)); } catch (err) {}
        });
      }
    }

    async function walk(dir, prefix) {
      for await (var entry of dir.values()) {
        if (entry.name === MARKER) continue;
        var path = prefix + entry.name;
        if (entry.kind === 'directory') {
          try { Module.FS.mkdirTree ? Module.FS.mkdirTree('/' + path) : Module.FS.mkdir('/' + path); } catch (e) {}
          await walk(entry, path + '/');
        } else {
          if (prefix === '' && served[entry.name]) continue;   // served from OPFS on demand
          var file = await entry.getFile();
          var buf = new Uint8Array(await file.arrayBuffer());
          Module.FS.writeFile('/' + path, buf);
        }
      }
    }
    await walk(assetDir, '');
  }

  // ---- capability probe (wizard step 1) ----
  //
  // Every dead-end this feature has is detectable before the player invests any effort: no
  // picker (Firefox/Safari), no secure context (an http:// LAN address on a phone), no
  // cross-origin isolation (so no SharedArrayBuffer, so no on-demand reads), or not enough
  // storage. Today they surface at the picker or, worse, as a silent fallback to the in-RAM
  // mount that boots identically. Step 1 asks all of them up front.
  async function probeCapabilities() {
    var picker = typeof window.showDirectoryPicker === 'function';
    var secure = !!window.isSecureContext;
    var isolated = !!self.crossOriginIsolated;
    var shared = typeof SharedArrayBuffer !== 'undefined';

    var quota = 0, usage = 0;
    try {
      var est = await navigator.storage.estimate();
      quota = est.quota || 0; usage = est.usage || 0;
    } catch (e) {}

    var blocking = null;
    if (!secure) blocking = 'This page is not a secure context. Use https:// or localhost.';
    else if (!picker) blocking = 'This browser cannot open a folder picker. Use Chrome or Edge on a computer.';
    else if (quota && quota < 1200 * 1048576) blocking = 'Not enough browser storage available.';

    return {
      picker: picker, secure: secure, isolated: isolated, sharedMemory: shared,
      quotaBytes: quota, usageBytes: usage, freeBytes: Math.max(0, quota - usage),
      // On-demand reads need shared memory, which needs cross-origin isolation. Without them
      // the archives are copied into the wasm heap instead -- it still works, it is just fat,
      // and the wizard has to say so rather than promise a disk-resident install.
      opfsReads: isolated && shared,
      blocking: blocking
    };
  }

  // ---- folder scan (wizard step 2 -> step 3) ----
  //
  // Sizes shown to the player must come from THEIR copy, not from a table baked in here:
  // installs differ (no base-game subfolder, a language pack missing, movies deleted), and a
  // number that does not match what gets written is the fastest way for this screen to lose
  // trust. getFile() is metadata-only, so scanning ~22 archives reads no bytes.
  async function scanFolder(dirHandle) {
    var G = window.GXByoGroups, groups = {}, hasBase = false;

    // Base-game archives live in a subfolder on a Zero-Hour-over-Generals install.
    for (var s = 0; s < BASE_SUBDIRS.length; s++) {
      try { await dirHandle.getDirectoryHandle(BASE_SUBDIRS[s], { create: false }); hasBase = true; break; }
      catch (e) {}
    }

    // Cinematics never reach the player in a browser tab, so they no longer feed a group — but
    // the .bik count/size is still reported so a later step can tell the player what was found.
    var bikCount = 0, bikBytes = 0;
    try {
      for await (var entry of dirHandle.values()) {
        if (entry.kind === 'file' && /\.bik$/i.test(entry.name)) {
          bikCount++; bikBytes += (await entry.getFile()).size;
        }
      }
    } catch (e) {}

    var ids = Object.keys(G.GROUPS);
    for (var i = 0; i < ids.length; i++) {
      var def = G.GROUPS[ids[i]];
      var found = [], missing = [], bytes = 0;

      var wanted = def.zh.concat(def.base);
      for (var j = 0; j < wanted.length; j++) {
        var fh = await findFile(dirHandle, wanted[j]);
        if (!fh) { missing.push(wanted[j]); continue; }
        found.push(wanted[j]);
        bytes += (await fh.getFile()).size;
      }

      groups[def.id] = { id: def.id, label: def.label, required: def.required,
        found: found, missing: missing, bytes: bytes };
    }

    var totalRequired = 0;
    ids.forEach(function (id) { if (G.GROUPS[id].required) totalRequired += groups[id].bytes; });

    return { groups: groups, hasBase: hasBase, bikCount: bikCount, bikBytes: bikBytes,
      totalRequiredBytes: totalRequired };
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
        await ingest(dir, {
          selection: window.GXByoGroups.PRESETS.full,
          skirmishOnly: false,
          only: null,
          onStatus: setStat,
          onProgress: setProgress
        });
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

  // Surface for the wizard (web/byo-wizard.js). Everything above stays private.
  window.GXByo = {
    probeCapabilities: probeCapabilities,
    scanFolder: scanFolder,
    getAssetDir: getAssetDir,
    ingest: ingest,
    OPFS_DIR: OPFS_DIR
  };
})();
