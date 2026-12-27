// SPDX-License-Identifier: GPL-3.0-or-later
// Persistent user-data mount for the wasm build.
//
// Everything the engine writes for the player -- saved games (Save/), replays (Replays/,
// ArchivedReplays/), options.ini, user maps -- is built from
// TheGlobalData->getPath_UserData(). On wasm that resolves to /gxuser/ (see GlobalData.cpp),
// which is plain MEMFS: RAM. Without this file every save, replay and settings change is
// silently discarded the moment the tab reloads.
//
// This mounts IDBFS (IndexedDB-backed) at /gxuser so those writes survive a reload:
//   - preRun: mount + syncfs(true) pulls the previous session's files out of IndexedDB,
//     gated behind a run dependency so the engine does not start reading before they land.
//   - flush: syncfs(false) pushes MEMFS -> IndexedDB. IDBFS never writes through on its own.
//
// Why IDBFS and not OPFS: this build uses classic emscripten FS (not -sWASMFS), where OPFS
// is not available as a mount. byo-assets.js uses OPFS directly for the read-only game data
// via the File System Access API, which is a different mechanism.
//
// Load order matters: this must run BEFORE the engine script so preRun is registered in time.
(function () {
  var MOUNT = '/gxuser';
  var FLUSH_MS = 4000;

  window.Module = window.Module || {};
  var Module = window.Module;

  var mounted = false;
  var pendingFlush = false;
  var flushing = false;

  // syncfs is async and cannot overlap; coalesce concurrent requests into one trailing run.
  function flush(reason) {
    if (!Module.FS || !mounted) return;
    // Never race the initial IndexedDB -> MEMFS load: two syncfs calls in flight make
    // emscripten warn, and a write-back that overlaps the read-in can push an empty MEMFS
    // over the stored data. 'pending' means that load has not finished.
    if (window.gxUserDataState === 'pending') { pendingFlush = true; return; }
    if (flushing) { pendingFlush = true; return; }
    flushing = true;
    try {
      Module.FS.syncfs(false, function (err) {
        flushing = false;
        if (err) console.error('[gxuser] flush failed (' + reason + '):', err);
        if (pendingFlush) { pendingFlush = false; flush('coalesced'); }
      });
    } catch (e) {
      flushing = false;
      console.error('[gxuser] flush threw:', e);
    }
  }

  // Loading a saved game unpacks its map into Save/.gx-map-N, with a marker file that names the map. The
  // engine removes it when that game ends, but closing the tab skips that, and in a browser it never takes
  // an old folder back. Nothing of this page uses one before the engine starts, so remove them here, unless
  // a folder holds anything besides the marker and the map it names.
  function removeOldMapCopies(FS) {
    var save = MOUNT + '/Save', names;
    try { names = FS.readdir(save); } catch (e) { return; }   // nothing saved yet
    names.forEach(function (n) {
      if (!/^\.gx-map-\d+$/.test(n)) return;
      var dir = save + '/' + n;
      try {
        var map = FS.readFile(dir + '/.gx-owner', { encoding: 'utf8' });
        var files = FS.readdir(dir).filter(function (f) { return f !== '.' && f !== '..'; });
        if (!files.every(function (f) { return f === '.gx-owner' || (f === map && /\.map$/i.test(f)); })) return;   // not only the engine's
        files.forEach(function (f) { FS.unlink(dir + '/' + f); });
        FS.rmdir(dir);
      } catch (e) { console.warn('[gxuser] kept ' + dir + ':', e && e.message || e); }
    });
  }

  // The engine calls this (via MAIN_THREAD_EM_ASM) right after it finishes writing a save or
  // closes a replay, so a player who reloads immediately does not lose the last few seconds.
  window.gxFlushUserData = function () { flush('engine'); };

  // Observable state, for the headless round-trip test and for diagnosing "my save vanished"
  // reports without a debugger: 'pending' -> 'ready', or 'unavailable'/'error' on failure.
  window.gxUserDataState = 'pending';

  Module.preRun = Module.preRun || [];
  Module.preRun.push(function () {
    var FS = Module.FS;
    // Reach IDBFS through FS.filesystems rather than a bare global: -lidbfs.js does not
    // reliably publish a top-level `IDBFS` binding, but the registered backend is always here.
    var idbfs = FS && FS.filesystems && FS.filesystems.IDBFS;
    if (!FS || !idbfs) {
      console.warn('[gxuser] IDBFS unavailable - saves/replays/options will not persist');
      window.gxUserDataState = 'unavailable';
      return;
    }
    Module.addRunDependency('gx-user-data');
    try {
      FS.mkdirTree ? FS.mkdirTree(MOUNT) : FS.mkdir(MOUNT);
    } catch (e) { /* already exists */ }
    try {
      FS.mount(idbfs, {}, MOUNT);
      mounted = true;
    } catch (e) {
      console.error('[gxuser] mount failed:', e);
      window.gxUserDataState = 'error';
      Module.removeRunDependency('gx-user-data');
      return;
    }
    // true = IndexedDB -> MEMFS (populate from the previous session).
    FS.syncfs(true, function (err) {
      if (err) { console.error('[gxuser] initial load failed:', err); window.gxUserDataState = 'error'; }
      else { removeOldMapCopies(FS); window.gxUserDataState = 'ready'; }
      Module.removeRunDependency('gx-user-data');
    });
  });

  // Safety net: the engine's explicit flush covers saves and replays, but options.ini and
  // map-cache writes have no single choke point. A periodic flush bounds any loss to FLUSH_MS.
  setInterval(function () { flush('interval'); }, FLUSH_MS);

  // pagehide fires on tab close/navigate/bfcache in every browser that matters; visibilitychange
  // catches the mobile background case, where pagehide is not guaranteed to run.
  window.addEventListener('pagehide', function () { flush('pagehide'); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flush('hidden');
  });
})();
