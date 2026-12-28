// SPDX-License-Identifier: GPL-3.0-or-later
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
// include assets.js (the preload bundle). It defines Module.preRun to verify the install against
// its manifest and mount from OPFS, and if nothing is installed (or verification fails) it holds
// boot for the first-run/repair wizard (web/byo-wizard.js) to run instead.
(function () {
  'use strict';
  var OPFS_DIR = 'gx-assets';
  var MARKER = '.gx-complete';

  var BASE_SUBDIRS = ['ZH_Generals','Generals']; // Steam layout / sibling install

  function opfsRoot() { return navigator.storage.getDirectory(); }

  async function getAssetDir(create) {
    var root = await opfsRoot();
    return root.getDirectoryHandle(OPFS_DIR, { create: !!create });
  }

  // Find a named file in the picked directory (root first, then base subdirs). An exact-name
  // lookup first, because it is one call; then a case-insensitive pass, because a copy that went
  // through a FAT/exFAT stick, a zip tool or another OS can arrive as "inizh.BIG", and OPFS-era
  // Chrome on Linux/ChromeOS compares names case-sensitively where Windows never did.
  async function findFile(dirHandle, name) {
    var dirs = [dirHandle];
    for (var i = 0; i < BASE_SUBDIRS.length; i++) {
      try { dirs.push(await dirHandle.getDirectoryHandle(BASE_SUBDIRS[i], { create: false })); }
      catch (e) {}
    }
    for (var d = 0; d < dirs.length; d++) {
      try { return await dirs[d].getFileHandle(name, { create: false }); } catch (e) {}
    }
    var lower = name.toLowerCase();
    for (var k = 0; k < dirs.length; k++) {
      try {
        for await (var entry of dirs[k].values()) {
          if (entry.kind === 'file' && entry.name.toLowerCase() === lower) return entry;
        }
      } catch (e) {}
    }
    return null;
  }

  // findFile plus the File itself, with an empty file treated as absent: a 0-byte INIZH.big is
  // what an interrupted copy or a cloud-sync placeholder leaves behind, and importing it would
  // pass every size check (the manifest would simply record 0) and then fail deep in the engine.
  async function locate(dirHandle, name) {
    var fh = await findFile(dirHandle, name);
    if (!fh) return null;
    var file = await fh.getFile();
    return file.size > 0 ? file : null;
  }

  // The movies in the picked folder, as [{ name, dir, path, group, file }] under their stored
  // names. Each directory is listed once and matched without regard to case. An absent directory,
  // an absent movie, an empty one and an unknown extra file are all normal and simply not returned.
  async function findMovies(dirHandle) {
    var out = [], listed = {}, wanted = window.GXByoGroups.looseFor({ movies: true });
    for (var i = 0; i < wanted.length; i++) {
      var w = wanted[i];
      if (!listed[w.dir]) {
        var here = listed[w.dir] = {}, dir = dirHandle, parts = w.dir.split('/');
        try {
          for (var p = 0; dir && p < parts.length; p++) dir = await childDir(dir, parts[p]);
          if (dir) for await (var e of dir.values()) {
            if (e.kind === 'file') here[e.name.toLowerCase()] = e;
          }
        } catch (err) { console.warn('[byo] could not list ' + w.dir + ':', err); }
      }
      var fh = listed[w.dir][w.name.toLowerCase()];
      if (!fh) continue;
      try {
        var file = await fh.getFile();
        if (file.size > 0) out.push({ name: w.name, dir: w.dir, path: w.path, group: w.group, file: file });
      } catch (err2) { console.warn('[byo] could not open ' + w.path + ' (skipping):', err2); }
    }
    return out;
  }
  async function childDir(dir, name) {
    try { return await dir.getDirectoryHandle(name, { create: false }); } catch (e) {}
    for await (var e2 of dir.values()) {
      if (e2.kind === 'directory' && e2.name.toLowerCase() === name.toLowerCase()) return e2;
    }
    return null;
  }

  // ---- errors the player can act on ----
  //
  // The raw DOMException names are what used to reach the install screen. Each of these has a
  // concrete cause and a concrete fix, so say both.
  function readError(e, name) {
    var n = e && e.name;
    if (n === 'NotReadableError' || n === 'NotFoundError') {
      var err = new Error('Could not read ' + name + ' from your game folder. The file changed while it ' +
        'was being copied, or the drive was disconnected. Check the folder is still there and try again.');
      err.code = 'source-unreadable';
      return err;
    }
    return e;
  }
  function writeError(e) {
    if (e && e.name === 'QuotaExceededError') {
      var err = new Error('The browser ran out of storage space while copying. Free up disk space ' +
        '(or remove other site data in the browser settings) and try again.');
      err.code = 'quota';
      return err;
    }
    return e;
  }

  // Copy a File/Blob into OPFS and prove it landed: the bytes are hashed (SHA-256) on the way
  // in, the written file is read back and hashed again, and anything short of an exact match is
  // an error rather than an install. Before this, createWritable().write(file) was trusted
  // outright, and the only later check anywhere was the size.
  //
  // Chunked through File.slice so nothing larger than one chunk is ever in memory: the biggest
  // archive is ~330 MB. Returns the hex digest for the manifest.
  //
  // A file that is already stored with the same bytes is not written again. That is what lets
  // Manage add the videos to an existing install: the running game holds every archive open, so
  // writing one fails, while reading it back to compare does not.
  var CHUNK = 8 * 1048576;
  async function alreadyStored(assetDir, relPath, blob, label) {
    var M = window.GXByoManifest, have;
    try { have = await (await M.handleAt(assetDir, relPath)).getFile(); } catch (e) { return null; }
    if (have.size !== blob.size) return null;
    var got;
    try { got = await M.hashBlob(have); } catch (e) { return null; }
    try { return await M.hashBlob(blob) === got ? got : null; }
    catch (e) { throw readError(e, label); }
  }
  async function writeVerified(assetDir, relPath, blob, onBytes, label) {
    var M = window.GXByoManifest, name = label || relPath;
    var same = await alreadyStored(assetDir, relPath, blob, name);
    if (same) { if (onBytes) onBytes(blob.size); return same; }
    var parts = relPath.split('/');
    var dir = assetDir;
    for (var i = 0; i < parts.length - 1; i++) dir = await dir.getDirectoryHandle(parts[i], { create: true });
    var fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });

    var sha = new M.Sha256(), w;
    try { w = await fh.createWritable(); } catch (e) { throw writeError(e); }
    try {
      for (var off = 0; off < blob.size; off += CHUNK) {
        var u8;
        try {
          u8 = new Uint8Array(await blob.slice(off, Math.min(off + CHUNK, blob.size)).arrayBuffer());
        } catch (e) { throw readError(e, name); }
        sha.update(u8);
        try { await w.write(u8); } catch (e) { throw writeError(e); }
        if (onBytes) onBytes(u8.length);
      }
      try { await w.close(); } catch (e) { throw writeError(e); }
    } catch (e) {
      // abort() discards the swap file, so a failed copy never replaces a good file on disk.
      try { await w.abort(); } catch (e2) {}
      throw e;
    }
    var want = sha.hex();

    var back = await fh.getFile();
    var got = back.size === blob.size ? await M.hashBlob(back) : null;
    if (got !== want) {
      var err = new Error(name + ' did not copy correctly (' +
        (got === null ? 'wrong size on disk' : 'contents differ on disk') +
        '). Try the import again; if it keeps happening, the browser storage may be failing.');
      err.code = 'verify';
      throw err;
    }
    return want;
  }

  // Free space for a copy of `needBytes`, less what it overwrites. createWritable() writes to a
  // swap file and swaps it in on close, so the largest single file is briefly stored twice.
  // estimate() is approximate and some browsers return nothing; only a clear shortfall blocks.
  async function checkSpace(assetDir, plan) {
    var est;
    try { est = await navigator.storage.estimate(); } catch (e) { return; }
    if (!est || !est.quota) return;
    var need = 0, largest = 0, reclaimed = 0;
    for (var i = 0; i < plan.length; i++) {
      need += plan[i].size;
      if (plan[i].size > largest) largest = plan[i].size;
      try { reclaimed += (await (await window.GXByoManifest.handleAt(assetDir, plan[i].path)).getFile()).size; }
      catch (e) {}
    }
    var free = est.quota - (est.usage || 0) + reclaimed;
    if (free < need + largest) {
      var MB = 1048576;
      var err = new Error('Not enough browser storage for the game data: about ' +
        Math.ceil((need + largest) / MB) + ' MB is needed and about ' + Math.floor(free / MB) +
        ' MB is free. Free up disk space and try again.');
      err.code = 'quota';
      throw err;
    }
  }

  // The archives a game cannot boot without. The base-game ones (Textures.big, W3D.big, ...) are
  // NOT here: a Zero-Hour-only install lacks them and still plays, with some content missing,
  // which the scan step already warns about.
  function requiredArchives() {
    var G = window.GXByoGroups;
    return G.GROUPS.core.zh.concat(G.GROUPS.ingame.zh);
  }

  // A non-English install has GermanZH.big etc. instead of EnglishZH.big. The browser build
  // always runs in English (no registry, so the language is the default), so that install is
  // missing required files -- and "EnglishZH.big is missing" alone would confuse its owner.
  var LANGUAGE_RE = /^(German|French|Spanish|Italian|Korean|Chinese|Polish|Brazilian|Japanese|Russian)ZH\.big$/i;
  async function otherLanguages(dirHandle) {
    var out = [];
    try {
      for await (var e of dirHandle.values()) {
        var m = e.kind === 'file' && LANGUAGE_RE.exec(e.name);
        if (m) out.push(m[1][0].toUpperCase() + m[1].slice(1).toLowerCase());
      }
    } catch (e2) {}
    return out;
  }

  function missingMessage(missing, langs) {
    var msg = 'Required game files are missing from this folder: ' + missing.join(', ') + '.';
    if (langs.length) {
      msg += ' This looks like a ' + langs.join('/') + ' installation; the browser version needs ' +
        'the English game files.';
    } else {
      msg += ' Pick the Zero Hour folder that contains INIZH.big.';
    }
    return msg;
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
    var found = [], total = 0, missing = [], required = requiredArchives();
    for (var i = 0; i < wanted.length; i++) {
      status('Checking ' + wanted[i].name + ' (' + (i + 1) + '/' + wanted.length + ')');
      var file = await locate(dirHandle, wanted[i].name);
      if (!file) {
        if (required.indexOf(wanted[i].name) >= 0) missing.push(wanted[i].name);
        else console.warn('[byo] not found (skipping):', wanted[i].name);
        continue;
      }
      found.push({ name: wanted[i].name, path: wanted[i].name, group: wanted[i].group, file: file });
      total += file.size;
    }
    var archives = found.length;

    // The videos, only when chosen (or when a repair names one). Never required.
    var only = opts.only && opts.only.map(function (n) { return n.toLowerCase(); });
    if (only ? only.some(function (n) { return /\.bik$/.test(n); }) : G.enabled('movies', selection)) {
      status('Checking the videos');
      (await findMovies(dirHandle)).forEach(function (m) {
        if (only && only.indexOf(m.name.toLowerCase()) < 0) return;
        found.push(m);
        total += m.file.size;
      });
    }

    // A first run that finds no archive at all has the wrong folder; say that plainly rather
    // than listing eight missing files.
    if (archives === 0 && !opts.only) {
      throw new Error('No game files found here — pick the folder that contains INIZH.big.');
    }

    // A required archive that is absent fails the import BEFORE anything is written. It used to
    // be skipped with a console.warn, which produced an "installed" game that could not boot.
    // This holds for a repair too: a repair asked for MapsZH.big and cannot find it has nothing
    // to repair with.
    if (missing.length) {
      var e = new Error(missingMessage(missing, await otherLanguages(dirHandle)));
      e.code = 'missing'; e.missing = missing;
      throw e;
    }

    // A REPAIR whose damaged entries are all loose Data/Scripts files filters `wanted` (archives
    // only) to an empty list against a folder that is perfectly fine. Throwing there would tell
    // the player their install folder is wrong and leave a full re-import as the only way out,
    // so for repairs the emptiness check sits after the Data/Scripts pass below and fires only
    // if the run genuinely copies nothing.

    await checkSpace(assetDir, found.map(function (f) { return { path: f.path, size: f.file.size }; }));

    var GB = 1073741824, written = 0, entries = [];
    function tick(n) {
      written += n;
      progress(total ? Math.min(written / total, 1) : 1,
        (written / GB).toFixed(2) + ' of ' + (total / GB).toFixed(2) + ' GB');
    }
    for (var j = 0; j < found.length; j++) {
      status('Copying ' + found[j].name + ' (' + (j + 1) + '/' + found.length + ')');
      var sha;
      try { sha = await writeVerified(assetDir, found[j].path, found[j].file, tick, found[j].name); }
      catch (e) {
        // An unreadable video costs that video, not the install.
        if (found[j].group !== 'movies' || !e || e.code !== 'source-unreadable') throw e;
        console.warn('[byo] ' + e.message + ' (skipping this video)');
        continue;
      }
      entries.push({ name: found[j].name, path: found[j].path,
        size: found[j].file.size, group: found[j].group, sha256: sha });
    }

    // Loose Data\<dir> content that lives OUTSIDE the .big archives. Under a megabyte in total,
    // so all of it is always taken, best-effort, per directory.
    //
    // Scripts    - the skirmish AI reads these.
    // Cursors    - 52 .ani animated cursors. WITHOUT THEM THE GAME STILL RUNS, which is exactly
    //              why this was missed: the engine's .ico/.cur decoder (engine f0f249d7d) falls
    //              back to plain system cursors when it finds nothing, so a BYO install looked
    //              fine in every headless gate and simply had the wrong pointers on screen.
    //              Reported from a real playthrough, not caught here -- see
    //              docs/CURSORS-AND-FONTS-wasm.md §2 for why the pointer matters.
    // WaterPlane - 32 .tga water textures, same story: absent means wrong-looking water, not a
    //              crash, so nothing automated would ever have noticed.
    //
    // Data/Movies and Data/English/Movies are deliberately NOT here: this list is copied on every
    // run, repairs included, and they are ~282 MB. They are the optional 'movies' group above.
    var LOOSE_DATA_DIRS = ['Scripts', 'Cursors', 'WaterPlane'];
    for (var li = 0; li < LOOSE_DATA_DIRS.length; li++) {
      var sub = LOOSE_DATA_DIRS[li];
      try {
        var data = await dirHandle.getDirectoryHandle('Data', { create: false });
        var loose = await data.getDirectoryHandle(sub, { create: false });
        for await (var se of loose.values()) {
          if (se.kind !== 'file') continue;
          var rel = 'Data/' + sub + '/' + se.name;
          status('Copying ' + rel);
          var sf = await se.getFile();
          var lsha = await writeVerified(assetDir, rel, sf, null, rel);
          entries.push({ name: se.name, path: rel, size: sf.size, group: 'core', sha256: lsha });
        }
      } catch (e) {
        // The directory itself is optional (NotFoundError from getDirectoryHandle). A copy that
        // started and then failed is not: it is the same disk/quota/verify failure as above.
        if (e && (e.code === 'quota' || e.code === 'verify' || e.code === 'source-unreadable')) throw e;
      }
    }

    // Nothing at all was copied -- no archive matched and no loose script file existed either.
    // This is the only condition that genuinely means "there is no game data here", and it is
    // checked after both passes so a scripts-only repair is not accused of it.
    // A repair of videos alone may find none of them; they are optional, so that is not an error.
    if (entries.length === 0 && !(only && only.every(function (n) { return /\.bik$/.test(n); }))) {
      throw new Error('No game files found here — pick the folder that contains INIZH.big.');
    }

    // Merge on repair, replace on a first run.
    var prev = opts.only ? await window.GXByoManifest.read(assetDir) : null;
    var files = entries;
    if (prev) {
      var byPath = {};
      prev.files.forEach(function (f) {
        // A video this repair was asked for and did not find is dropped, not kept as damaged:
        // otherwise the same repair would be offered on every boot.
        if (/\.bik$/i.test(f.name) && only.indexOf(f.name.toLowerCase()) >= 0) return;
        byPath[f.path] = f;
      });
      entries.forEach(function (f) { byPath[f.path] = f; });
      files = Object.keys(byPath).map(function (k) { return byPath[k]; });
    }

    var manifest = {
      schema: 1,
      createdAt: new Date().toISOString(),
      selection: recordedSelection(selection, files),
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

  // What the manifest says is installed. `movies` is there only when a video really is: an install
  // without them keeps the manifest it always had.
  function recordedSelection(selection, files) {
    var out = { music: !!selection.music, speech: !!selection.speech };
    if (files.some(function (f) { return f.group === 'movies'; })) out.movies = true;
    return out;
  }

  // Single-FILE import: a .gxpkg is a plain uncompressed ustar of the retail layout (made by
  // scripts/extract-retail-from-bundle.mjs + tar, or tar -cf over a real install). One file
  // copies between machines trivially, where a 77-file folder does not. Parsed here with
  // File.slice — only the 512-byte headers are ever held in memory; entry bytes stream from
  // the Blob straight into OPFS. Same destination mapping as ingest(): archives flat by bare
  // name (ZH_Generals/Textures.big -> Textures.big, matching findFile's root-first lookup and
  // the Music.big shadowing rule), loose Data/ paths kept as-is, everything else skipped.
  // No compression on purpose: .big payloads barely compress (gzip 1.12x, docs/ASSET-SIZE.md)
  // and DecompressionStream cannot random-access; plain tar keeps this ~60 lines.
  async function ingestPackage(file, options) {
    var opts = options || {};
    var status = opts.onStatus || function () {};
    var progress = opts.onProgress || function () {};
    var assetDir = await getAssetDir(true);
    var G = window.GXByoGroups;
    var plan = [], off = 0, GB = 1073741824;
    function str(u8, s, n) { var t = ''; for (var i = s; i < s + n && u8[i]; i++) t += String.fromCharCode(u8[i]); return t; }
    function bad(why) {
      var e = new Error('This package is damaged (' + why + '). Make it again from the game folder.');
      e.code = 'package'; return e;
    }

    // Pass 1, headers only: build the plan and validate it before a single byte is written, so a
    // truncated download or a package missing INIZH.big fails up front instead of half-installed.
    status('Reading package');
    while (off + 512 <= file.size) {
      var hdr;
      try { hdr = new Uint8Array(await file.slice(off, off + 512).arrayBuffer()); }
      catch (e) { throw readError(e, file.name || 'the package'); }
      var name = str(hdr, 0, 100);
      if (!name) break;                                        // two zero blocks end a tar
      var prefix = str(hdr, 345, 155);                         // ustar long-path field
      if (prefix) name = prefix + '/' + name;
      var sizeField = str(hdr, 124, 12).trim();
      if (!/^[0-7]*$/.test(sizeField)) throw bad('unreadable entry header');
      var size = parseInt(sizeField || '0', 8);
      var type = hdr[156];
      name = name.replace(/^(\.\/|\/)+/, '');
      var dataOff = off + 512;
      if (dataOff + size > file.size) throw bad('it ends early, likely an incomplete download');
      off = dataOff + Math.ceil(size / 512) * 512;
      if (type !== 0 && type !== 48) continue;                 // regular files only ('\0' or '0')
      // No '..' segments: a crafted package must not write outside the asset directory's layout.
      if (name.split('/').indexOf('..') >= 0) continue;
      var base = name.split('/').pop();
      var dest = null, group = 'core';
      if (/\.big$/i.test(base)) { dest = base; group = G.groupOf(base) || 'core'; }
      else if (G.moviePath(name)) { dest = G.moviePath(name); base = dest.split('/').pop(); group = 'movies'; }
      else if (name.indexOf('Data/') === 0) dest = name;
      if (!dest || size === 0) continue;
      plan.push({ name: base, path: dest, size: size, group: group, off: dataOff });
    }
    if (!plan.some(function (e) { return /\.big$/i.test(e.name); })) {
      throw new Error('No archives found in this package — is it a .gxpkg made from a Zero Hour install?');
    }
    var have = {};
    plan.forEach(function (p) { have[p.path.toLowerCase()] = true; });
    var missing = requiredArchives().filter(function (n) { return !have[n.toLowerCase()]; });
    if (missing.length) {
      var me = new Error('This package is missing required game files: ' + missing.join(', ') +
        '. Make it again from a complete English Zero Hour install.');
      me.code = 'missing'; me.missing = missing;
      throw me;
    }
    await checkSpace(assetDir, plan);

    // Pass 2: copy and verify.
    var total = 0, written = 0, entries = [];
    plan.forEach(function (p) { total += p.size; });
    function tick(n) {
      written += n;
      progress(Math.min(written / total, 1),
        (written / GB).toFixed(2) + ' of ' + (total / GB).toFixed(2) + ' GB');
    }
    for (var k = 0; k < plan.length; k++) {
      var p = plan[k];
      status('Extracting ' + p.path);
      var sha = await writeVerified(assetDir, p.path, file.slice(p.off, p.off + p.size), tick, p.path);
      entries.push({ name: p.name, path: p.path, size: p.size, group: p.group, sha256: sha });
    }
    var manifest = { schema: 1, createdAt: new Date().toISOString(),
      selection: recordedSelection({ music: true, speech: true }, entries), skirmishOnly: false, files: entries };
    await window.GXByoManifest.write(assetDir, manifest);
    progress(1, 'Done');
    // No folder handle to save: a package import has no repair source. The boot verifier
    // still works (it checks sizes against the manifest); repair falls back to re-import.
    return manifest;
  }

  // ---- on-demand OPFS reads (default; ?opfs=0 to opt out) ----
  //
  // Without this, every archive is copied OPFS -> MEMFS at boot: ~1.3 GiB of the player's own
  // data, held in the wasm heap for the whole session, when it is already sitting in storage.
  // On the default path the archive list goes to an I/O worker instead and the engine reads
  // ranges through it on demand (dx8wasm_opfs_read). The videos go the same way. Loose Data/Scripts
  // files are kilobytes and are still written to MEMFS.
  //
  // Default ON as of the wizard (spec D1). The wizard tells the player their game data lives on
  // their disk and is read as needed; that is only true on this path, so shipping it opt-in
  // would make the copy a lie. ?opfs=0 remains as an escape hatch, and every internal failure
  // still falls back to the in-RAM mount by itself -- see mountViaOpfs, which returns false for
  // every unhappy case (no cross-origin isolation, missing engine exports, control-block
  // allocation failure, non-shared memory, a worker that never comes up) rather than throwing.
  // That is deliberate: this can ship enabled without the risk landing on the player. It is also
  // why a harness must assert on opfs.read.count and not on the game booting, since the fallback
  // boots too.
  function opfsRequested() {
    try {
      if (/(^|[?&])opfs=0(&|$)/.test(location.search)) return false;
      if (window.GX_OPFS === false) return false;
      return true;
    } catch (e) { return true; }
  }

  // Every unhappy path here used to be a console.warn and nothing else, so a downgrade to the
  // in-RAM mount was invisible: it boots identically, and the wizard had already promised the
  // player their game data would stay on disk. Record the outcome on window.__gxOpfs -- the same
  // place the success path publishes to -- so the state is inspectable (harness, DevTools, a
  // later UI) instead of only logged. Spec D1: a silent downgrade would go unnoticed.
  function opfsOff(reason) {
    console.warn('[byo] on-demand OPFS reads unavailable: ' + reason);
    window.__gxOpfs = { on: false, reason: reason };
    return false;
  }

  async function mountViaOpfs(Module, entries) {
    if (!self.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
      return opfsOff('no cross-origin isolation, so no shared memory');
    }
    if (!Module._dx8wasm_opfs_init || !Module._dx8wasm_opfs_control_addr) {
      return opfsOff('engine lacks the OPFS exports (rebuild needed)');
    }
    Module._dx8wasm_opfs_init();                     // 0 means "already allocated", not failure
    var addr = Module._dx8wasm_opfs_control_addr();
    if (!addr) return opfsOff('control block allocation failed');

    // The worker needs the wasm memory object itself — it is the SharedArrayBuffer the control
    // block lives in. Both of these are Emscripten runtime exports (see emscripten.cmake); if
    // neither is present, say so instead of throwing inside the promise below.
    var mem = (Module.HEAPU8 && Module.HEAPU8.buffer) || (Module.wasmMemory && Module.wasmMemory.buffer);
    if (!mem) return opfsOff('no HEAPU8/wasmMemory export on Module');
    if (typeof SharedArrayBuffer !== 'undefined' && !(mem instanceof SharedArrayBuffer)) {
      return opfsOff('wasm memory is not shared (build lacks -pthread?)');
    }

    var worker = new Worker('opfs-io-worker.js');
    var ready = await new Promise(function (resolve) {
      var t = setTimeout(function () { resolve(null); }, 15000);
      worker.onmessage = function (e) { clearTimeout(t); resolve(e.data); };
      worker.onerror = function (e) { clearTimeout(t); resolve({ type: 'error', message: String(e.message || e) }); };
      worker.postMessage({ type: 'init', memory: mem, addr: addr, files: entries });
    });
    if (!ready || ready.type !== 'ready') {
      worker.terminate();
      return opfsOff('the I/O worker did not come up' +
        (ready && ready.message ? ': ' + ready.message : ' within 15 s'));
    }
    // addr is published so a harness (or DevTools) can read the control header live — state,
    // epoch, current request — which is the only way to tell "the engine is blocked waiting on a
    // read" apart from "the engine never asked", since a blocked engine thread also stops
    // flushing telemetry.
    window.__gxOpfs = { on: true, sync: ready.sync, async: ready.async, addr: addr,
      files: entries.map(function (f) { return f.name; }) };
    console.log('[byo] OPFS on-demand reads active: ' + ready.sync + ' sync handle(s), ' +
      ready.async + ' async fallback(s), ' + entries.length + ' file(s) NOT copied to RAM');
    return true;
  }

  // The engine's table of on-demand files (GX_OPFS_MAX in dx8wasm). It ignores entries past the
  // end, so a file that does not fit must be copied to RAM instead of registered. 22 archives and
  // 41 videos fit; a package with extra archives may not.
  var ON_DEMAND_MAX = 64;

  // Videos stored but not in the manifest: deselected since, or left by an interrupted import. The
  // engine plays any movie it finds, so they are deleted before the mount. This happens at boot and
  // not when the player deselects them, because the running game still has the files open then.
  // An import lists its files in the manifest only at the end, so until then a second tab that boots
  // the game would take them for leftovers. Imports hold this lock; the clean-up skips when it is taken.
  function withImportLock(skipIfBusy, work) {
    if (!navigator.locks) return work();
    return navigator.locks.request('gx-byo-import', { ifAvailable: skipIfBusy }, function (lock) {
      return lock ? work() : undefined;
    });
  }

  async function removeStrayMovies(assetDir, manifest) {
    var known = {}, dirs = window.GXByoGroups.GROUPS.movies.loose;
    manifest.files.forEach(function (f) { known[f.path] = true; });
    for (var i = 0; i < dirs.length; i++) {
      var dir = assetDir, parts = dirs[i].dir.split('/'), names = [];
      try {
        for (var p = 0; p < parts.length; p++) dir = await dir.getDirectoryHandle(parts[p], { create: false });
        for await (var e of dir.values()) {
          if (e.kind === 'file' && /\.bik$/i.test(e.name) && !known[dirs[i].dir + '/' + e.name]) names.push(e.name);
        }
      } catch (err) { continue; }                       // no such directory: the normal case
      for (var n = 0; n < names.length; n++) {
        try { await dir.removeEntry(names[n]); }
        catch (err2) { console.warn('[byo] could not remove ' + names[n] + ':', err2); }
      }
    }
  }

  // The stored videos, as { name, stored, path, size }: `stored` is where the file is in OPFS,
  // `path` where the engine looks for it. English first, as the engine does; largest first after
  // that, so if the on-demand table ever fills up only small ones are copied to RAM.
  async function storedMovies(assetDir) {
    var G = window.GXByoGroups, out = [];
    async function walk(dir, prefix) {
      for await (var e of dir.values()) {
        if (e.kind === 'directory') { await walk(e, prefix + e.name + '/'); continue; }
        var to = G.moviePath(prefix + e.name);
        if (to) out.push({ name: to.split('/').pop(), stored: prefix + e.name, path: to, size: (await e.getFile()).size });
      }
    }
    try { await walk(await assetDir.getDirectoryHandle('Data', { create: false }), 'Data/'); } catch (e2) {}
    function rank(m) { return m.path.indexOf('Data/English/') === 0 ? 0 : 1; }
    out.sort(function (a, b) { return rank(a) - rank(b) || b.size - a.size; });
    return out;
  }

  // Recursively copy OPFS assets into the emscripten FS (MEMFS) at the root, matching the
  // preload bundle's mount points. Called from Module.preRun; gates boot via a run dependency.
  async function mountToFS(Module) {
    var assetDir = await getAssetDir(false);

    // With ?opfs=1, hand the top-level archives to the I/O worker and skip copying them. The
    // list is gathered before the walk so a worker failure can still fall back to copying
    // everything.
    var served = {}, movies = await storedMovies(assetDir), engineName = {};
    movies.forEach(function (m) { engineName[m.stored] = m.path; });
    if (opfsRequested()) {
      var entries = [];
      for await (var top of assetDir.values()) {
        if (top.kind === 'file' && /\.big$/i.test(top.name)) {
          entries.push({ name: top.name, path: OPFS_DIR + '/' + top.name, size: (await top.getFile()).size });
        }
      }
      // The engine finds a registered file by its bare name, so one name can be registered once.
      var taken = {};
      if (entries.length) movies.forEach(function (m) {
        if (taken[m.name] || entries.length >= ON_DEMAND_MAX) return;
        taken[m.name] = true;
        entries.push({ name: m.name, path: OPFS_DIR + '/' + m.stored, size: m.size, movie: m });
      });
      if (entries.length && await mountViaOpfs(Module, entries.map(function (e) {
        return { name: e.name, path: e.path, size: e.size };
      }))) {
        entries.forEach(function (e) {
          served[e.movie ? e.movie.stored : e.name] = true;
          if (e.movie) return;            // its placeholder is written by the walk below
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
          // A video served on demand still needs an empty file in place: the engine asks whether
          // EA_LOGO.BIK exists before it decides to play the intro.
          var file = await entry.getFile();
          var buf = served[path] ? new Uint8Array(0) : new Uint8Array(await file.arrayBuffer());
          var to = '/' + (engineName[path] || path);
          if (engineName[path]) Module.FS.mkdirTree(to.slice(0, to.lastIndexOf('/')));
          Module.FS.writeFile(to, buf);
        }
      }
    }
    await walk(assetDir, '');
  }

  // ---- capability probe (wizard step 1) ----
  //
  // Every dead-end this feature has is detectable before the player invests any effort: no way to
  // pick a folder (a phone), no secure context (an http:// LAN address), no browser storage this
  // page may write to, no cross-origin isolation (so no SharedArrayBuffer, so no on-demand
  // reads), or not enough room. Unasked, they surface at the picker or, worse, as a silent
  // fallback to the in-RAM mount that boots identically. Step 1 asks all of them up front.
  async function probeCapabilities() {
    // Firefox and Safari have no showDirectoryPicker; the wizard uses a folder input there.
    var picker = typeof window.showDirectoryPicker === 'function' ||
      'webkitdirectory' in HTMLInputElement.prototype;
    var secure = !!window.isSecureContext;
    var isolated = !!self.crossOriginIsolated;
    var shared = typeof SharedArrayBuffer !== 'undefined';

    var quota = 0, usage = 0;
    try {
      var est = await navigator.storage.estimate();
      quota = est.quota || 0; usage = est.usage || 0;
    } catch (e) {}

    // OPFS must open (Firefox refuses it in a private window) and be writable from the page.
    var storage = typeof FileSystemFileHandle !== 'undefined' && 'createWritable' in FileSystemFileHandle.prototype;
    var opened = false;
    if (storage) { try { await opfsRoot(); opened = true; } catch (e) {} }

    var blocking = null;
    if (!secure) blocking = 'This page is not a secure context. Use https:// or localhost.';
    else if (!picker) blocking = 'This browser cannot open a folder. Use Chrome, Edge or Firefox on a computer.';
    else if (!storage) blocking = 'This browser cannot store the game files. Update it, or use Chrome, Edge or Firefox on a computer.';
    else if (!opened) blocking = 'This browser does not let the page store files here. If this is a private window, open the page in a normal one.';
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

    var ids = Object.keys(G.GROUPS);
    for (var i = 0; i < ids.length; i++) {
      var def = G.GROUPS[ids[i]];
      var found = [], missing = [], bytes = 0;

      var wanted = def.zh.concat(def.base);
      for (var j = 0; j < wanted.length; j++) {
        var sf = await locate(dirHandle, wanted[j]);
        if (!sf) { missing.push(wanted[j]); continue; }
        found.push(wanted[j]);
        bytes += sf.size;
      }

      if (def.loose) {
        var loose = await findMovies(dirHandle), have = {};
        loose.forEach(function (m) { have[m.path] = true; found.push(m.name); bytes += m.file.size; });
        G.looseFor({ movies: true }).forEach(function (m) { if (!have[m.path]) missing.push(m.name); });
      }

      groups[def.id] = { id: def.id, label: def.label, required: def.required,
        found: found, missing: missing, bytes: bytes };
    }

    var totalRequired = 0;
    ids.forEach(function (id) { if (G.GROUPS[id].required) totalRequired += groups[id].bytes; });

    // Every required Zero Hour archive must be present to continue (ingest enforces the same).
    var missingRequired = requiredArchives().filter(function (n) {
      return groups.core.missing.indexOf(n) >= 0 || groups.ingame.missing.indexOf(n) >= 0;
    });
    var langs = missingRequired.length ? await otherLanguages(dirHandle) : [];

    return { groups: groups, hasBase: hasBase, totalRequiredBytes: totalRequired,
      missingRequired: missingRequired,
      otherLanguages: langs,
      missingMessage: missingRequired.length ? missingMessage(missingRequired, langs) : null };
  }

  // ---- boot in place after the wizard ----
  //
  // Until 2026-08-27 every completed wizard ended in location.reload(): the freshly written
  // install was picked up by the NEXT boot's manifest read, which was the simplest way to reuse
  // decideAndPrepare. It also meant a reload the player had not asked for, the extra click the
  // .gxpkg route had grown a whole "Reload and play" screen for, and a lost user gesture (the Play
  // click is exactly what lets the audio contexts resume without a second interaction). The
  // engine is still parked on its run dependency while the wizard is up, so nothing stops THIS
  // page from mounting what the wizard just wrote.
  //
  // What boots must be what is ON DISK, so the manifest is re-read from OPFS -- not taken from
  // the wizard's result -- and verified the same size-only way a returning player's boot verifies
  // it. Anything but a verified, completed install returns null and the caller keeps the old
  // reload: a cancelled or half-done flow has nothing this page can boot from, and re-routing
  // through a fresh boot is the one behaviour already known to be safe there.
  async function installedByWizard(result) {
    if (!result || (result.action !== 'installed' && result.action !== 'repaired')) return null;
    var assetDir = null;
    try { assetDir = await getAssetDir(false); } catch (e) { return null; }
    var manifest = await window.GXByoManifest.read(assetDir);
    if (!manifest) return null;
    var verdict = await window.GXByoManifest.verify(assetDir, manifest);
    if (!verdict.ok) {
      console.warn('[byo] the install the wizard just wrote does not verify; reloading to re-route:', verdict);
      return null;
    }
    return { assetDir: assetDir, manifest: manifest };
  }

  // ---- boot integration ----
  //
  // Order matters. The old check was "does .gx-complete exist" -- a marker that survives
  // eviction, a half-written import and partial site-data clearing, so the game booted into a
  // broken world with nothing to explain it. Now the manifest is read, the install is verified
  // against it by size, and the outcome decides which of three paths runs. An install made by
  // the pre-wizard build has no manifest and is ADOPTED, not re-imported: shipping this must not
  // cost existing players two gigabytes.
  async function decideAndPrepare(Module) {
    var assetDir = null;
    try { assetDir = await getAssetDir(false); } catch (e) { assetDir = null; }

    var manifest = assetDir ? await window.GXByoManifest.read(assetDir) : null;

    if (assetDir && !manifest) {
      manifest = await window.GXByoManifest.adopt(assetDir);
      if (manifest) {
        await window.GXByoManifest.write(assetDir, manifest);
        console.log('[byo] adopted a pre-wizard install: ' + manifest.files.length + ' file(s)');
      }
    }

    if (!manifest) {
      // setFlow's return is checked: if GXByoSteps exists but is missing FIRST_RUN (version
      // skew between files that should ship together), setFlow returns false, the wizard's step
      // list stays empty, and run() would throw indexing steps[idx] with a half-built #gxw-root
      // left covering the canvas. Fall back the same way the missing-GXByoSteps guard below does
      // rather than call run() on a flow that failed to arm.
      if (!window.GXByoWizard.setFlow('first-run')) {
        console.error('[byo] setFlow(\'first-run\') failed (GXByoSteps.FIRST_RUN missing?) -- ' +
          'falling back to a direct mount without the wizard.');
        await mountToFS(Module);
        return true;
      }
      var firstRun = await installedByWizard(await window.GXByoWizard.run({ mode: 'first-run' }));
      if (!firstRun) {
        location.reload();
        return false;                     // never returns; the reload restarts boot
      }
      assetDir = firstRun.assetDir; manifest = firstRun.manifest;
    } else {
      var verdict = await window.GXByoManifest.verify(assetDir, manifest);
      if (!verdict.ok) {
        console.warn('[byo] install verification failed:', verdict);
        if (!window.GXByoWizard.setFlow('repair')) {
          console.error('[byo] setFlow(\'repair\') failed (GXByoSteps.REPAIR missing?) -- ' +
            'falling back to a direct mount without the wizard.');
          await mountToFS(Module);
          return true;
        }
        var out = await window.GXByoWizard.run({ mode: 'repair', verdict: verdict, manifest: manifest });
        if (out.action === 'played-without') {
          // Played without: drop the damaged entries so the next boot verifies clean instead of
          // asking the same question forever. Filter by PATH, not name -- verify() itself keys off
          // path (two entries can share a name at different paths, e.g. an archive and a
          // same-named Data/Scripts file), and matching by name could drop an undamaged entry.
          var gone = {};
          verdict.missingPaths.concat(verdict.short.map(function (s) { return s.path; }))
            .forEach(function (p) { gone[p] = true; });
          manifest.files = manifest.files.filter(function (f) { return !gone[f.path]; });
          await window.GXByoManifest.write(assetDir, manifest);
        } else if (out.action === 'cancelled') {
          // The wizard could not navigate anywhere useful (e.g. setFlow/goTo both failed inside
          // it) and gave up rather than leave run() unresolved. Reloading here would just re-enter
          // the same failing repair prompt forever, so proceed with whatever is on disk instead --
          // released below via `return true`, not left held behind a reload that never helps.
          console.warn('[byo] repair cancelled — proceeding with the damaged install rather than reload-looping');
        } else {
          // 'repaired', or 'installed' when the player took "Choose folder again" / a package
          // from inside the repair prompt: the same in-place boot as a first run.
          var repaired = await installedByWizard(out);
          if (!repaired) {
            location.reload();
            return false;
          }
          assetDir = repaired.assetDir; manifest = repaired.manifest;
        }
      }
    }

    // Per-player skirmish choice (D5). Module already exists here -- game-html.mjs emits this
    // script after the inline `var Module={...}` block, and that bare `var` would clobber
    // anything set earlier.
    if (manifest.skirmishOnly && Module.arguments &&
        Module.arguments.indexOf('-skirmishonly') < 0) {
      Module.arguments.push('-skirmishonly');
    }

    await withImportLock(true, function () { return removeStrayMovies(assetDir, manifest); });
    await mountToFS(Module);
    return true;
  }

  window.Module = window.Module || {};
  var Module = window.Module;
  Module.preRun = Module.preRun || [];
  Module.preRun.push(function () {
    Module.addRunDependency('gx-byo-assets');

    // Guard against script-order accidents: if GXByoSteps (and therefore setFlow) is not
    // present yet, the wizard's step list stays empty and the shell throws indexing steps[idx].
    // Script order guarantees byo-wizard-steps.js loads before this file, but a wizard that
    // throws inside preRun would hang the engine behind an unresolved run dependency with no
    // visible cause, so fall back to the old in-memory mount instead of calling run() blind.
    if (!window.GXByoWizard || !window.GXByoSteps) {
      console.error('[byo] GXByoWizard/GXByoSteps missing at boot (script load order?) -- ' +
        'falling back to a direct mount without the wizard.');
      mountToFS(Module).catch(function (e) {
        console.error('[byo] fallback mount failed:', e);
      }).then(function () {
        Module.removeRunDependency('gx-byo-assets');
      });
      return;
    }

    decideAndPrepare(Module).then(function (proceed) {
      if (proceed) Module.removeRunDependency('gx-byo-assets');
      // When proceed is false a reload is already in flight: leaving the dependency in place
      // keeps the engine parked instead of starting against assets that are not there.
    }).catch(function (e) {
      console.error('[byo] boot preparation failed:', e);
      Module.removeRunDependency('gx-byo-assets');
    });
  });

  // Surface for the wizard (web/byo-wizard.js). Everything above stays private.
  window.GXByo = {
    probeCapabilities: probeCapabilities,
    scanFolder: scanFolder,
    getAssetDir: getAssetDir,
    ingest: function (dir, options) { return withImportLock(false, function () { return ingest(dir, options); }); },
    ingestPackage: function (file, options) { return withImportLock(false, function () { return ingestPackage(file, options); }); },
    opfsRequested: opfsRequested,
    OPFS_DIR: OPFS_DIR,
    // Re-entry point from the game's options (not the boot-time wizard): change what is
    // installed, delete everything, or run the opt-in deep contents check (it re-reads every
    // byte and compares the length -- it computes no hash).
    //
    // setFlow's return is checked here for the same reason every other call site checks it: a
    // GXByoSteps without MANAGE (version skew between files that ship together) leaves the step
    // list empty, and run() would then throw indexing steps[idx] with a half-built #gxw-root left
    // covering the canvas. Resolve like a cancelled flow instead, so the caller gets a result
    // rather than an exception or a hung promise.
    openManage: function () {
      if (!window.GXByoWizard.setFlow('manage')) {
        console.error('[byo] openManage: setFlow(\'manage\') failed (GXByoSteps.MANAGE missing?)');
        return Promise.resolve({ action: 'cancelled' });
      }
      return window.GXByoWizard.run({ mode: 'manage' });
    }
  };
})();
