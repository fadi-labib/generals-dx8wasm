// SPDX-License-Identifier: GPL-3.0-or-later
// The only thread that touches OPFS handles.
//
// The engine thread cannot read OPFS through the filesystem layer: a read() syscall's JS
// handler runs on the MAIN browser thread (measured — scripts/opfs-probe/fsthread-probe.cpp),
// where createSyncAccessHandle does not exist and blocking is forbidden. So the engine thread
// instead blocks on a header in the wasm heap (which is a SharedArrayBuffer under -pthread) and
// this worker services ranged reads into a data window that follows that header. The protocol
// is defined in dx8wasm's runtime/platform/opfs_internal.h; the slot numbers below mirror it by
// hand, and dx8wasm's opfs_smoke plus web-runtime/opfs-worker-test.mjs are what keep the two
// sides honest.
//
// Sync access handles are the fast path (1385 MB/s measured). A second tab on the same origin
// cannot open one — the lock is exclusive per file (NoModificationAllowedError) — so for any
// file whose handle we cannot get, we record an async fallback and serve it with
// getFile()+slice(), which succeeds while the lock is held and returns the same bytes, just
// slower. That is the difference between a second tab being slow and a second tab being broken.
'use strict';

var HDR = { STATE: 0, OP: 1, IDX: 2, OFFSET: 3, LENGTH: 4, RESULT: 5, ERR: 6, EPOCH: 7 };
var OP_READ = 1, OP_LIST = 2;
var ERR_NONE = 0, ERR_BAD_INDEX = 1, ERR_RANGE = 2, ERR_READ = 3;
var HDR_INTS = 8, WINDOW = 4 * 1024 * 1024;

var hdr = null;        // Int32Array view of the header
var win = null;        // Uint8Array view of the data window
var files = [];        // { name, size, fh, h }  — h null means "async fallback"
// Whether a sync handle will read straight into a SharedArrayBuffer view. Chrome does today,
// but some structured-buffer APIs refuse SAB-backed views, and a refusal here would look like a
// read failure rather than a policy problem. So the first read tries direct and, if it throws,
// every later read goes through a private scratch buffer plus one memcpy — measurably slower,
// still correct, and reported so a harness can see which path it got.
var direct = true;
var scratch = null;

self.onmessage = function (e) {
  var m = e.data;
  if (!m || m.type !== 'init') return;
  init(m).catch(function (err) {
    postMessage({ type: 'error', message: String(err && err.message || err) });
  });
};

async function init(m) {
  hdr = new Int32Array(m.memory, m.addr, HDR_INTS);
  win = new Uint8Array(m.memory, m.addr + HDR_INTS * 4, WINDOW);
  var root = await navigator.storage.getDirectory();
  var sync = 0, fallback = 0;
  for (var i = 0; i < m.files.length; i++) {
    var f = m.files[i];
    var fh = await resolve(root, f.path);
    var entry = { name: f.name, size: 0, fh: fh, h: null };
    try {
      entry.h = await fh.createSyncAccessHandle();
      sync++;
    } catch (err) {
      // NoModificationAllowedError: another tab holds the exclusive lock. Async reads of the
      // same file still work, so keep the file, just on the slow path.
      fallback++;
    }
    // Take the size from storage, not from the caller's list. The engine clamps every read
    // against this number, so a stale or optimistic value from the page would turn into short
    // reads or reads past the end — a corrupt archive presented as a valid one.
    entry.size = entry.h ? entry.h.getSize() : (await fh.getFile()).size;
    files.push(entry);
  }
  postMessage({ type: 'ready', sync: sync, async: fallback, files: files.length });
  pump();
}

async function resolve(root, path) {
  var parts = path.split('/').filter(function (p) { return p.length > 0; });
  var dir = root;
  for (var i = 0; i < parts.length - 1; i++) dir = await dir.getDirectoryHandle(parts[i], { create: false });
  return dir.getFileHandle(parts[parts.length - 1], { create: false });
}

// Serve requests forever, sleeping between them.
//
// Note what this waits ON: the state's CURRENT value, not a fixed 0. Waiting on 0 would spin —
// after we store 'done' the state is 2 until the engine thread resets it, so waitAsync(…, 0)
// would return 'not-equal' immediately, find nothing to serve, and loop at 100% of a core for
// the whole window between our reply and their reset (and forever, if the engine thread died
// mid-read). Waiting on whatever we just observed means every iteration either has work or
// sleeps. Atomics.waitAsync (not Atomics.wait) because this thread must stay free to await the
// async-fallback reads, which a blocking wait could not do.
function pump() {
  if (!hdr) return;
  var cur = Atomics.load(hdr, HDR.STATE);
  if (cur === 1) { serve().then(pump); return; }
  var r = Atomics.waitAsync(hdr, HDR.STATE, cur);
  if (r.async) r.value.then(pump);
  else setTimeout(pump, 0);   // value changed under us; re-read on a fresh task, never inline
}

async function serve() {
  if (Atomics.load(hdr, HDR.STATE) !== 1) return;
  var err = ERR_NONE, result = 0;
  try {
    if (hdr[HDR.OP] === OP_LIST) {
      result = encodeList();
    } else if (hdr[HDR.OP] === OP_READ) {
      var idx = hdr[HDR.IDX];
      if (idx < 0 || idx >= files.length) err = ERR_BAD_INDEX;
      else {
        var off = hdr[HDR.OFFSET] >>> 0, len = hdr[HDR.LENGTH] >>> 0;
        if (len > WINDOW) err = ERR_RANGE;
        else result = await read(files[idx], off, len);
      }
    } else {
      err = ERR_RANGE;
    }
  } catch (e) {
    err = ERR_READ;
    result = 0;
  }
  // Order matters: the payload and its accounting must be visible before the state flips,
  // because the engine thread reads RESULT/ERR the instant it sees a state change.
  hdr[HDR.RESULT] = result;
  hdr[HDR.ERR] = err;
  Atomics.add(hdr, HDR.EPOCH, 1);
  Atomics.store(hdr, HDR.STATE, err === ERR_NONE ? 2 : 3);
  Atomics.notify(hdr, HDR.STATE);
}

// Returns bytes read, which may be short at end of file. A read wholly past the end is 0
// bytes, not an error — the caller treats that as EOF.
async function read(entry, off, len) {
  if (entry.h) {
    if (direct) {
      try { return entry.h.read(win.subarray(0, len), { at: off }); }
      catch (e) {
        // Once, for good — and said out loud, because it doubles the per-read copy cost and
        // nothing else about the run would look different.
        direct = false;
        console.warn('[opfs] sync-handle reads into shared memory refused (' +
          String(e && e.name || e) + '); falling back to a scratch copy');
      }
    }
    if (!scratch) scratch = new Uint8Array(WINDOW);
    var got = entry.h.read(scratch.subarray(0, len), { at: off });
    win.set(scratch.subarray(0, got));
    return got;
  }
  // Async fallback: valid while another tab holds the sync-handle lock.
  var file = await entry.fh.getFile();
  var blob = file.slice(off, off + len);
  var bytes = new Uint8Array(await blob.arrayBuffer());
  win.set(bytes);
  return bytes.length;
}

// "name\0size\0" per archive, decimal size — see gx_opfs_decode_list. Text because the
// producer is this hand-written JS and a mismatch is then legible in a hex dump; it is
// exchanged once per session, so its cost does not matter.
function encodeList() {
  var enc = new TextEncoder(), at = 0;
  for (var i = 0; i < files.length; i++) {
    var parts = [files[i].name, String(files[i].size)];
    for (var p = 0; p < 2; p++) {
      var b = enc.encode(parts[p]);
      if (at + b.length + 1 > WINDOW) return 0;
      win.set(b, at); at += b.length;
      win[at++] = 0;
    }
  }
  return at;
}
