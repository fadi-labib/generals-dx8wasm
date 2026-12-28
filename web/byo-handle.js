// SPDX-License-Identifier: GPL-3.0-or-later
// Remember which folder the game was imported from, so a repair can re-copy three files instead
// of two gigabytes.
//
// FileSystemDirectoryHandles are structured-cloneable in Chromium, so IndexedDB can hold one
// across sessions -- localStorage cannot, it is strings only. The handle stays live: it can read
// files again later, subject to permission, which the browser may downgrade to 'prompt' between
// sessions. Re-granting needs a user gesture, so request() must be called from a click handler
// and never speculatively at boot.
(function () {
  'use strict';
  var DB = 'gx-byo', STORE = 'handles', KEY = 'gameFolder';

  function open() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB, 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function tx(mode, fn) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(STORE, mode);
        var result;
        var req = fn(t.objectStore(STORE));
        if (req && 'onsuccess' in req) req.onsuccess = function () { result = req.result; };
        t.oncomplete = function () { resolve(result); };
        t.onerror = function () { reject(t.error); };
      });
    });
  }

  async function save(dirHandle) {
    // A folder from <input webkitdirectory> (Firefox, Safari) cannot be stored. Forget any older
    // one too, so a repair does not offer a folder this install did not come from.
    if (dirHandle && dirHandle.gxFileList) { await clear(); return false; }
    try { await tx('readwrite', function (s) { return s.put(dirHandle, KEY); }); return true; }
    catch (e) { console.warn('[byo] could not persist the folder handle:', e); return false; }
  }

  async function load() {
    try { return (await tx('readonly', function (s) { return s.get(KEY); })) || null; }
    catch (e) { return null; }
  }

  async function clear() {
    try { await tx('readwrite', function (s) { return s.delete(KEY); }); } catch (e) {}
  }

  // 'gone' is distinct from 'denied': the folder was moved or deleted, so re-granting permission
  // would not help and the caller must fall back to the full wizard.
  async function permission(handle) {
    if (!handle || !handle.queryPermission) return 'gone';
    try {
      var state = await handle.queryPermission({ mode: 'read' });
      if (state === 'granted') {
        try { await handle.values().next(); } catch (e) { return 'gone'; }
      }
      return state;
    } catch (e) { return 'gone'; }
  }

  // Needs a user gesture. Calling this outside a click resolves to 'denied' in Chromium.
  async function request(handle) {
    try { return (await handle.requestPermission({ mode: 'read' })) === 'granted'; }
    catch (e) { return false; }
  }

  window.GXByoHandle = { save: save, load: load, clear: clear,
    permission: permission, request: request };
})();
