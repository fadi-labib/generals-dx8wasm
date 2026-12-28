// SPDX-License-Identifier: GPL-3.0-or-later
// The wizard's screens. Each step is { id, title, render(host, ctx), canAdvance(ctx) } plus the
// optional onEnter/onNext/nextLabel/hideBack hooks the shell honours.
//
// Copy rules that are not cosmetic and must not be "improved" away:
//   * never claim offline play -- the engine is fetched from the server on every visit
//     (coi-serviceworker.js is a header proxy with no cache), so only the DATA is local;
//   * step 4 must say the skirmish choice does not change the size, because it does not: a .big
//     cannot be split, so campaign maps ship inside MapsZH.big either way;
//   * "verified" means present and the expected length, never "contents checked". The Manage
//     screen must not use the words "verified" or "complete" at all -- byo-manage-test asserts
//     their ABSENCE, because both overclaim what a size check proves.
//
// Tone: this screen asks a stranger to hand over their game folder. It should read like a person
// explaining that, not a EULA. Short sentences, the reassurance BEFORE the mechanics, and the
// scary parts said plainly rather than softened -- a hedge here reads as something being hidden.
(function () {
  'use strict';

  function h(tag, css, html) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function gb(bytes) { return (bytes / 1073741824).toFixed(2) + ' GB'; }
  // For the videos: "0.26 GB" says less than "270 MB".
  function mb(bytes) { return Math.max(1, Math.round(bytes / 1048576)) + ' MB'; }
  // The videos measured in the picked folder, or null when it has none. Then nothing about videos
  // is shown anywhere in the import, the same as before the option existed.
  function videosIn(ctx) {
    var g = ctx.scan && ctx.scan.groups.movies;
    return g && g.found.length ? g : null;
  }
  // Free space for a copy: what is stored already is replaced, not added (checkSpace() counts it
  // exactly before anything is written).
  function roomFor(ctx) { return ctx.caps ? ctx.caps.freeBytes + (ctx.installedBytes || 0) : 0; }
  // "3 file(s)" is how a form letter counts. Say "1 file" or "3 files" like a person would.
  function n(count, word) { return count + ' ' + word + (count === 1 ? '' : 's'); }

  // h() assigns innerHTML so the copy above can carry <b>/<code>, which means ANY value that did
  // not come from this file must be escaped on the way in. That is not hypothetical: the install
  // status line is built in byo-assets.js as 'Copying ' + <filename>, and those filenames come
  // from whatever folder the player pointed the picker at -- including a folder someone else
  // prepared. A file called `<img src=x onerror=...>` would otherwise execute inside a
  // cross-origin-isolated page holding their game data. Rule: source literal -> raw, anything
  // else -> esc().
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var P = 'margin:0 0 12px';
  var MUTED = 'margin:0 0 12px;color:#9aa4b2';

  // ---- inline SVG, because the page must stay self-contained (no external requests at all) ----
  function icon(body, color, size) {
    var s = size || 16;
    return '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" stroke="' +
      (color || 'currentColor') + '" stroke-width="2" stroke-linecap="round" ' +
      'stroke-linejoin="round" style="vertical-align:-3px;flex:none">' + body + '</svg>';
  }
  var I_CHECK = '<polyline points="20 6 9 17 4 12"/>';
  var I_X = '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>';
  var I_DASH = '<line x1="5" y1="12" x2="19" y2="12"/>';
  var I_WARN = '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>' +
    '<line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>';
  var I_SHIELD = '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>';
  var I_FOLDER = '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>';

  // A callout with an icon down the left. `tone` picks the palette: amber warns, red is damage,
  // olive reassures. The wizard's two genuinely irreversible moments both get one.
  function callout(tone, iconBody, html) {
    var c = tone === 'danger'
      ? { bg: 'var(--gx-red-dk)', line: 'var(--gx-red)', ink: '#f3a9a1' }
      : tone === 'good'
        ? { bg: '#16210f', line: '#4d6b2c', ink: 'var(--gx-olive)' }
        : { bg: 'var(--gx-amber-dk)', line: '#7a5a1e', ink: 'var(--gx-amber)' };
    var box = h('div', 'display:flex;gap:11px;align-items:flex-start;margin:0 0 14px;' +
      'padding:12px 14px;border-radius:10px;background:' + c.bg + ';border:1px solid ' + c.line);
    box.appendChild(h('span', 'flex:none;line-height:0;margin-top:3px', icon(iconBody, c.ink, 18)));
    box.appendChild(h('div', 'flex:1', html));
    return box;
  }

  // Whether THIS page load will even attempt on-demand OPFS reads (?opfs=0 opts out). Guarded
  // because the step tests stub window.GXByo down to the handful of calls they exercise.
  function onDemandRequested() {
    return !window.GXByo || typeof window.GXByo.opfsRequested !== 'function' ||
      window.GXByo.opfsRequested();
  }

  // ctx.caps is filled by compat.onEnter -- but two flows jump straight past compat (Manage's
  // "Change what is installed", and "Start over" after a failed repair install), so any step
  // that reads caps has to be able to fill them itself. Without this the content step showed
  // "0.56 GB of 0.00 GB free" and disabled Next permanently; on the repair path that also left
  // decideAndPrepare awaiting a run() that could never resolve, so the engine hung forever
  // behind its run dependency.
  function ensureCaps(ctx) {
    if (ctx.caps) return;
    window.GXByo.probeCapabilities().then(function (caps) {
      ctx.caps = caps;
      ctx.refresh();
    });
  }

  // ---- picking the folder or the package ----
  //
  // Chrome and Edge have showDirectoryPicker/showOpenFilePicker. Firefox and Safari refuse to add
  // them, but <input type="file" webkitdirectory> hands over the same files, and the import only
  // has to read them once. folderFromFiles() wraps that flat list in the few directory-handle
  // calls the scan and the import use. What it cannot do is come back later without the player:
  // a list has no permission to renew, so a repair has to ask for the folder again.
  var hasDirPicker = typeof window.showDirectoryPicker === 'function';
  var hasFilePicker = typeof window.showOpenFilePicker === 'function';

  // Settles only when files are chosen. Not every browser reports a cancelled dialog, so nothing
  // waits for that: after a cancel the player just clicks the button again (see busy() below).
  function pickWithInput(setup) {
    return new Promise(function (resolve) {
      var old = document.getElementById('gxw-file-input'); if (old) old.remove();
      var inp = document.createElement('input');
      inp.type = 'file'; inp.id = 'gxw-file-input'; inp.style.display = 'none';
      setup(inp);
      inp.onchange = function () { if (inp.files.length) { inp.remove(); resolve(inp.files); } };
      document.body.appendChild(inp);            // Safari ignores click() on a detached input
      inp.click();
    });
  }

  function notFound(name) { var e = new Error(name + ' not found'); e.name = 'NotFoundError'; return e; }
  function dirHandle(name) {
    var dirs = new Map(), files = new Map();
    return {
      kind: 'directory', name: name, gxFileList: true, _dirs: dirs, _files: files,
      getDirectoryHandle: async function (n) { if (!dirs.has(n)) throw notFound(n); return dirs.get(n); },
      getFileHandle: async function (n) { if (!files.has(n)) throw notFound(n); return files.get(n); },
      values: async function* () { yield* dirs.values(); yield* files.values(); }
    };
  }
  function folderFromFiles(list) {
    // webkitRelativePath starts with the picked folder's own name: "Zero Hour/Data/Scripts/x.scb".
    var root = dirHandle(list[0].webkitRelativePath.split('/')[0]);
    Array.prototype.forEach.call(list, function (file) {
      var parts = file.webkitRelativePath.split('/').slice(1), dir = root;
      for (var i = 0; i < parts.length - 1; i++) {
        if (!dir._dirs.has(parts[i])) dir._dirs.set(parts[i], dirHandle(parts[i]));
        dir = dir._dirs.get(parts[i]);
      }
      dir._files.set(file.name, { kind: 'file', name: file.name, getFile: async function () { return file; } });
    });
    return root;
  }

  function pickFolder() {
    if (hasDirPicker) return window.showDirectoryPicker({ id: 'gx-zh', mode: 'read' });
    return pickWithInput(function (inp) { inp.webkitdirectory = true; }).then(folderFromFiles);
  }
  function pickPackage() {
    if (hasFilePicker) {
      return window.showOpenFilePicker({ id: 'gx-zh-pkg',
        types: [{ description: 'GeneralsX asset package', accept: { 'application/x-tar': ['.gxpkg'] } }] })
        .then(function (handles) { return handles[0].getFile(); });
    }
    return pickWithInput(function (inp) { inp.accept = '.gxpkg'; }).then(function (files) { return files[0]; });
  }
  // The browser's own question calls it an upload, right after this page promised there is none.
  function uploadWordingNote() {
    var p = h('p', MUTED, 'Your browser may ask if you want to <b>upload</b> the files. That is only its ' +
      'wording: they are copied inside this browser and never leave this PC.');
    p.id = 'gxw-upload-note';
    return p;
  }

  var welcome = {
    id: 'welcome', title: 'GeneralsX for Web',
    nextLabel: 'Get started',
    render: function (host) {
      host.appendChild(h('p', P, 'An unofficial browser port of the open-source engine of Command & Conquer ' +
        'Generals: Zero Hour. It plays from your own copy of the game. No game files are ' +
        'bundled with this page.'));
      host.appendChild(callout('good', I_SHIELD,
        '<b>Your files never leave this PC.</b> They are copied into private browser storage on ' +
        'this machine, and nothing is uploaded. The only thing that comes down from the server ' +
        'is the 3 MB game engine.'));
      host.appendChild(h('p', MUTED, 'Next you will pick what to copy. You will see the exact ' +
        'size before a single byte is written.'));
    },
    canAdvance: function () { return true; }
  };

  var compat = {
    id: 'compat', title: 'Checking your browser',
    // Always re-probes: this screen's whole job is to report the browser's state now.
    onEnter: function (ctx) {
      window.GXByo.probeCapabilities().then(function (caps) {
        ctx.caps = caps;
        ctx.refresh();
      });
    },
    render: function (host, ctx) {
      if (!ctx.caps) { host.appendChild(h('p', P, 'Checking…')); return; }
      var c = ctx.caps;
      var list = h('ul', 'list-style:none;padding:0;margin:0 0 16px');
      function row(ok, text) {
        list.appendChild(h('li', 'display:flex;gap:10px;align-items:center;padding:7px 0;' +
          'border-bottom:1px solid #222b36',
          icon(ok ? I_CHECK : I_X, ok ? 'var(--gx-olive)' : 'var(--gx-red)') +
          '<span>' + text + '</span>'));
      }
      row(c.picker, 'Folder access');
      row(c.secure, 'Secure connection');
      row(c.quotaBytes > 0, 'Storage available, ' + gb(c.freeBytes) + ' free');
      // The probe only answers "could this browser do on-demand reads". Loading with ?opfs=0
      // opts out of them regardless, and the row must not promise a disk-resident install that
      // this page has already been told not to take.
      var onDisk = c.opfsReads && onDemandRequested();
      row(onDisk, onDisk
        ? 'Game data can stay on disk while you play'
        : 'Game data will be held in memory while you play, which uses more RAM');
      host.appendChild(list);

      if (c.blocking) {
        host.appendChild(callout('danger', I_WARN, esc(c.blocking)));
      } else if (!onDisk) {
        host.appendChild(h('p', MUTED, 'You can still play. The game will just use more memory ' +
          'while it runs.'));
      }
    },
    canAdvance: function (ctx) { return !!ctx.caps && !ctx.caps.blocking; }
  };

  var folder = {
    id: 'folder', title: 'Find your game',
    render: function (host, ctx) {
      host.appendChild(h('p', P, 'Pick your Zero Hour install folder. It is the one with ' +
        '<code style="color:var(--gx-sand)">INIZH.big</code> inside, usually called ' +
        '<i>Command &amp; Conquer Generals Zero Hour</i>.'));
      if (!hasDirPicker) host.appendChild(uploadWordingNote());

      var btn = h('button', 'display:inline-flex;align-items:center;gap:9px;padding:11px 18px;' +
        'border-radius:9px;border:1px solid var(--gx-amber);background:transparent;' +
        'color:var(--gx-amber);cursor:pointer;margin-bottom:18px;font-weight:600',
        icon(I_FOLDER, 'var(--gx-amber)', 17) +
        '<span>' + (ctx.scan ? 'Choose a different folder' : 'Choose folder') + '</span>');
      // One import at a time (#57). ctx.picking covers the gap between the click and the picker's
      // answer, ctx.scanning the work after it; two package imports would write the same files.
      function busy() { return !!(ctx.picking || ctx.scanning); }
      btn.disabled = !!ctx.scanning;
      if (ctx.scanning) { btn.style.opacity = '.45'; btn.style.cursor = 'default'; }
      btn.onclick = function () {
        if (busy()) return;
        ctx.picking = hasDirPicker;
        pickFolder().then(function (dir) {
          ctx.picking = false;
          ctx.pkgStatus = null;
          ctx.dirHandle = dir;
          ctx.scanning = true; ctx.scanError = null; ctx.refresh();
          return window.GXByo.scanFolder(dir).then(function (scan) {
            ctx.scan = scan; ctx.scanning = false; ctx.refresh();
          });
        }).catch(function (e) {
          ctx.picking = false; ctx.scanning = false;
          ctx.scanError = (e && e.name === 'AbortError') ? null : String(e && e.message || e);
          ctx.refresh();
        });
      };
      host.appendChild(btn);

      // Single-file alternative: a .gxpkg package (plain tar of the retail layout). Imports
      // everything in one step, so on success the wizard jumps straight to the SAME 'ready' step
      // the folder flow ends on — the content/review steps exist to choose what to copy, and a
      // package has already chosen. It must be that step and not a screen of its own: 'ready' is
      // what resolves run(), and run() resolving is what lets byo-assets.js mount the install and
      // boot in this page. The first version had its own "Reload and play" button here instead,
      // which never reached the completion path and cost the player a reload the folder flow did
      // not need (byo-boot-test covers the route end to end).
      var pkgBtn = h('button', 'display:inline-flex;align-items:center;gap:8px;padding:8px 12px;' +
        'border-radius:8px;border:1px solid #3a4656;background:transparent;color:var(--gx-fg);' +
        'opacity:.8;cursor:pointer;margin:0 0 18px 12px',
        '<span>…or import a .gxpkg package file</span>');
      pkgBtn.disabled = !!ctx.scanning;
      if (ctx.scanning) { pkgBtn.style.opacity = '.45'; pkgBtn.style.cursor = 'default'; }
      pkgBtn.onclick = function () {
        if (busy()) return;
        ctx.picking = hasFilePicker;
        // Same warning the folder install gives: closing the tab now leaves half an install.
        function guard(e) { e.preventDefault(); e.returnValue = ''; return ''; }
        function unguard() { window.removeEventListener('beforeunload', guard); }
        pickPackage().then(function (file) {
          ctx.picking = false; ctx.pkgStatus = 'Reading package…';
          ctx.scanning = true; ctx.scanError = null; ctx.refresh();
          window.addEventListener('beforeunload', guard);
          return window.GXByo.ingestPackage(file, {
            onStatus: function (s) { ctx.pkgStatus = s; ctx.refresh(); },
            onProgress: function (frac, text) {
              ctx.pkgStatus = 'Extracting package — ' + text; ctx.refresh();
            }
          });
        })
        .then(function (manifest) {
          unguard();
          ctx.scanning = false;
          // The ready step reports from ctx.manifest and finish()es with ctx.selection /
          // ctx.skirmishOnly, so seed all three from what the package actually wrote.
          ctx.manifest = manifest;
          ctx.selection = manifest.selection;
          ctx.skirmishOnly = !!manifest.skirmishOnly;
          ctx.repairOnly = null;
          // goTo's return is checked like every other navigation here: the folder step only
          // lives in flows that also carry 'ready', but if that ever stops being true, resolve
          // run() directly rather than leave the caller (and the engine's run dependency) hung.
          if (!ctx.goTo('ready')) {
            ctx.finish({ action: 'installed', selection: ctx.selection,
              skirmishOnly: ctx.skirmishOnly, manifest: manifest });
          }
        })
        .catch(function (e) {
          unguard();
          ctx.picking = false; ctx.scanning = false;
          ctx.scanError = (e && e.name === 'AbortError') ? null : String(e && e.message || e);
          ctx.refresh();
        });
      };
      host.appendChild(pkgBtn);

      if (ctx.scanning) { host.appendChild(h('p', P, esc(ctx.pkgStatus || 'Looking through the folder…'))); return; }
      if (ctx.scanError) {
        host.appendChild(callout('danger', I_WARN, esc(ctx.scanError)));
        return;
      }
      if (!ctx.scan) return;

      var G = window.GXByoGroups, table = h('div', '');
      Object.keys(G.GROUPS).forEach(function (id) {
        var g = ctx.scan.groups[id];
        if (id === 'movies' && !videosIn(ctx)) return;
        var ok = g.found.length > 0;
        table.appendChild(h('div', 'display:flex;justify-content:space-between;align-items:center;' +
          'padding:8px 0;border-bottom:1px solid #222b36',
          '<span style="display:flex;gap:10px;align-items:center">' +
          icon(ok ? I_CHECK : I_DASH, ok ? 'var(--gx-olive)' : '#5c6672') + g.label + '</span>' +
          '<span style="color:' + (ok ? 'var(--gx-sand)' : '#5c6672') + '">' +
          (!ok ? 'not found' : id === 'movies' ? mb(g.bytes) + ', optional' : gb(g.bytes)) + '</span>'));
      });
      host.appendChild(table);
      // Every required Zero Hour archive, by name: "Core and UI: 1.2 GB" with INIZH.big absent
      // used to pass this screen and fail at boot.
      if (ctx.scan.missingMessage) {
        var miss = callout('danger', I_WARN, esc(ctx.scan.missingMessage));
        miss.id = 'gxw-missing';
        host.appendChild(miss);
      }
      host.appendChild(h('p', 'margin:14px 0 0;color:#9aa4b2',
        ctx.scan.hasBase
          ? 'Found the base Generals files in a subfolder too. Zero Hour needs both, so that is ' +
            'exactly what you want.'
          : 'No base Generals subfolder here. Zero Hour installs on top of Generals, so some ' +
            'content may be missing in game.'));
    },
    canAdvance: function (ctx) {
      return !ctx.scanning && !!ctx.scan && ctx.scan.groups.core.found.length > 0 &&
        ctx.scan.groups.ingame.found.length > 0 &&
        !(ctx.scan.missingRequired && ctx.scan.missingRequired.length);
    }
  };

  // Sum a selection against the sizes measured from THIS player's folder (ctx.scan), never
  // against a table in the source -- installs differ, and a number that does not match what gets
  // written is how this screen would lose trust.
  function totalFor(ctx, selection) {
    var G = window.GXByoGroups, total = 0;
    Object.keys(G.GROUPS).forEach(function (id) {
      if (G.enabled(id, selection)) total += (ctx.scan.groups[id] || { bytes: 0 }).bytes;
    });
    return total;
  }

  // Shared look for the big pick-one buttons on the content and mode screens.
  function choice(chosen, id, titleHtml, note) {
    var b = h('button', 'display:block;width:100%;text-align:left;margin:0 0 9px;padding:13px 15px;' +
      'border-radius:10px;cursor:pointer;color:var(--gx-text);background:' +
      (chosen ? '#241a09' : 'transparent') + ';border:1px solid ' +
      (chosen ? 'var(--gx-amber)' : 'var(--gx-line)'),
      '<span style="display:flex;justify-content:space-between;align-items:center;gap:12px">' +
      titleHtml + '</span>' +
      '<span style="display:block;color:#9aa4b2;font-size:13px;margin-top:3px">' + note + '</span>');
    b.id = id;
    return b;
  }

  var content = {
    id: 'content', title: 'What to install',
    // Lazily, and only when compat never ran -- see ensureCaps. The quota line and canAdvance
    // both read ctx.caps, so reaching this screen with caps still null is a dead end.
    onEnter: ensureCaps,
    render: function (host, ctx) {
      var G = window.GXByoGroups;
      var presets = [
        { id: 'skirmish', label: 'Skirmish', note: 'Everything except the spoken voices' },
        { id: 'full', label: 'Full game', note: 'Recommended' }
      ];

      presets.forEach(function (p) {
        var b = choice(ctx.preset === p.id, 'gxw-preset-' + p.id,
          '<b>' + p.label + '</b><span style="color:var(--gx-sand);font-weight:600">' +
          gb(totalFor(ctx, G.PRESETS[p.id])) + '</span>', p.note);
        b.onclick = function () {
          ctx.preset = p.id;
          ctx.selection = { music: G.PRESETS[p.id].music, speech: G.PRESETS[p.id].speech,
            movies: !!ctx.selection.movies };       // an add-on to either preset, so it survives
          ctx.refresh();
        };
        host.appendChild(b);
      });

      var toggle = h('button', 'background:none;border:0;color:var(--gx-amber);cursor:pointer;' +
        'padding:9px 0;font-weight:600',
        (ctx.customising ? '▾ ' : '▸ ') + 'Customise');
      toggle.id = 'gxw-customise';
      toggle.onclick = function () { ctx.customising = !ctx.customising; ctx.refresh(); };
      host.appendChild(toggle);

      function groupRow(id, label, size, onChange) {
        var row = h('label', 'display:flex;align-items:center;gap:11px;padding:7px 0;' +
          'cursor:pointer;border-bottom:1px solid #222b36');
        var cb = document.createElement('input');
        cb.type = 'checkbox'; cb.id = 'gxw-group-' + id; cb.checked = !!ctx.selection[id];
        cb.style.cssText = 'accent-color:#f0a23c;width:16px;height:16px;cursor:pointer';
        cb.onchange = function () {
          ctx.selection[id] = cb.checked;
          if (onChange) onChange();
          ctx.refresh();
        };
        row.appendChild(cb);
        row.appendChild(h('span', 'flex:1', label));
        row.appendChild(h('span', 'color:var(--gx-sand)', size));
        host.appendChild(row);
      }

      if (ctx.customising) {
        ['music', 'speech'].forEach(function (id) {
          var g = ctx.scan.groups[id];
          groupRow(id, g.label, gb(g.bytes), function () { ctx.preset = 'custom'; });
        });
      }

      // Outside Customise and off by default: an extra for either preset, and nobody would find it
      // inside a closed section. The size is what this folder's own movie files add.
      var videos = videosIn(ctx);
      if (videos) {
        groupRow('movies', videos.label + '<span style="display:block;color:#9aa4b2;font-size:13px">' +
          'Intro, campaign briefings and Generals Challenge. Optional. Esc skips one.</span>', '+ ' + mb(videos.bytes));
        if (ctx.selection.movies && ctx.caps && !(ctx.caps.opfsReads && onDemandRequested())) {
          var ram = callout('warn', I_WARN, 'This browser has to hold the game data in memory, so the ' +
            'videos will use ' + mb(videos.bytes) + ' more memory the whole time you play.');
          ram.id = 'gxw-movies-ram';
          host.appendChild(ram);
        }
      }

      var total = totalFor(ctx, ctx.selection);
      var over = ctx.caps && total > roomFor(ctx);
      var line = h('p', 'margin:18px 0 0;font-weight:600;font-size:16px;color:' +
        (over ? 'var(--gx-red)' : 'var(--gx-text)'));
      line.innerHTML = '<span id="gxw-total">' + gb(total) + '</span>' +
        '<span style="color:#9aa4b2;font-weight:400"> of ' +
        gb(roomFor(ctx)) + ' free</span>';
      host.appendChild(line);
      if (over) {
        host.appendChild(callout('danger', I_WARN,
          'That is not enough room. Pick less, or clear some space in this browser.'));
      }
    },
    canAdvance: function (ctx) {
      if (!ctx.scan || !ctx.caps) return false;
      return totalFor(ctx, ctx.selection) <= roomFor(ctx);
    }
  };

  var mode = {
    id: 'mode', title: 'How to play',
    render: function (host, ctx) {
      [
        { id: 'full', on: false, label: 'Full game', note: 'Campaign, skirmish and multiplayer' },
        { id: 'skirmish', on: true, label: 'Skirmish only',
          note: 'Hides campaign, saved games and replays' }
      ].forEach(function (o) {
        var b = choice(ctx.skirmishOnly === o.on, 'gxw-mode-' + o.id, '<b>' + o.label + '</b>', o.note);
        b.onclick = function () { ctx.skirmishOnly = o.on; ctx.refresh(); };
        host.appendChild(b);
      });
      // Load-bearing sentence: campaign maps live inside MapsZH.big and a .big cannot be split,
      // so this choice genuinely costs nothing. Saying otherwise would make the size number a lie.
      host.appendChild(h('p', MUTED, 'Either one is fine. This does not change the size of the ' +
        'install, so you can pick on taste alone.'));
    },
    canAdvance: function () { return true; }
  };

  var review = {
    id: 'review', title: 'Ready to install', nextLabel: 'Install',
    render: function (host, ctx) {
      var G = window.GXByoGroups;
      var rows = [
        ['Game data', gb(totalFor(ctx, ctx.selection))],
        ['Voices', G.enabled('speech', ctx.selection) ? 'included' : 'skipped'],
        ['Music and sound', G.enabled('music', ctx.selection) ? 'included' : 'skipped'],
        (videosIn(ctx) || ctx.selection.movies) && ['Videos', !videosIn(ctx) ? 'will be removed' : !ctx.selection.movies ? 'skipped'
          : ctx.skirmishOnly ? 'included, but Skirmish only never plays them' : 'included'],
        ['Mode', ctx.skirmishOnly ? 'Skirmish only' : 'Full game'],
        ['Copied to', 'private storage on this PC'],
        ['Uploaded', 'nothing']
      ].filter(Boolean);
      var table = h('div', 'margin:0 0 18px');
      rows.forEach(function (r) {
        table.appendChild(h('div', 'display:flex;justify-content:space-between;padding:8px 0;' +
          'border-bottom:1px solid #222b36',
          '<span style="color:#9aa4b2">' + r[0] + '</span>' +
          '<span style="color:var(--gx-sand)">' + r[1] + '</span>'));
      });
      host.appendChild(table);

      // Only "Change what is installed" gets here with videos selected and none in the folder.
      if (ctx.selection.movies && !videosIn(ctx)) {
        var gone = callout('warn', I_WARN, '<b>The folder you picked has no videos.</b> Installing from it ' +
          'removes the videos you have now. To keep them, go back and pick a folder that has them.');
        gone.id = 'gxw-movies-gone';
        host.appendChild(gone);
      }

      host.appendChild(callout('warn', I_WARN,
        '<b>Keep this tab open while it copies.</b> Closing it partway leaves an unfinished ' +
        'install, and you will have to run this again from the start.'));

      host.appendChild(h('p', 'margin:0;color:#9aa4b2',
        'Nothing is uploaded. The copying happens entirely on this computer. Each time you play, ' +
        'the 3 MB engine loads from the server, and your game data stays here.'));
    },
    canAdvance: function () { return true; },
    onNext: function (ctx) { ctx.goTo('install'); }
  };

  var install = {
    id: 'install', title: 'Copying your game files', hideBack: true, hideNext: true,
    nextLabel: 'Please wait',
    onEnter: function (ctx) {
      ctx.progress = 0; ctx.progressText = ''; ctx.status = 'Starting…'; ctx.installError = null;

      // Ask the browser not to evict a multi-GB import. Best-effort: a refusal is not fatal, it
      // only means the data may be reclaimed under storage pressure -- which the boot-time
      // verifier is there to notice. Not waited for: Firefox asks the player, and an unanswered
      // question would leave this screen at "Starting…" for good.
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(function () { return false; });
      }

      // Closing the tab mid-copy leaves an unfinished install; the callout says so, and this
      // makes the browser ask before it happens. Removed on success and on failure alike.
      function guard(e) { e.preventDefault(); e.returnValue = ''; return ''; }
      window.addEventListener('beforeunload', guard);
      function unguard() { window.removeEventListener('beforeunload', guard); }

      Promise.resolve().then(function () {
        return window.GXByo.ingest(ctx.dirHandle, {
          selection: ctx.selection,
          skirmishOnly: ctx.skirmishOnly,
          only: ctx.repairOnly || null,
          onStatus: function (t) { ctx.status = t; ctx.refresh(); },
          onProgress: function (f, t) { ctx.progress = f; ctx.progressText = t || ''; ctx.refresh(); }
        });
      }).then(function (manifest) {
        unguard();
        ctx.manifest = manifest;
        ctx.goTo('ready');
      }).catch(function (e) {
        unguard();
        ctx.installError = String((e && e.message) || e);
        ctx.refresh();
      });
    },
    render: function (host, ctx) {
      if (ctx.installError) {
        host.appendChild(callout('danger', I_WARN, esc(ctx.installError)));
        var again = h('button', 'padding:10px 16px;border-radius:8px;border:1px solid var(--gx-line);' +
          'background:transparent;color:var(--gx-text);cursor:pointer', 'Start over');
        // A repair's step list is [repair, install, ready] -- it has no 'folder' step, so a plain
        // goTo('folder') here fails silently (returns false, nothing re-renders) and run()'s
        // promise never resolves, leaking the boot-time run dependency forever. Switch to the
        // first-run flow (which does have 'folder') before navigating, and only navigate if both
        // calls actually succeed; if either cannot, finish() so the caller is not left hanging.
        // ctx.repairOnly must die with the repair. It is passed straight to ingest as `only:`,
        // so leaving it set turns the "full re-install" the player just asked for into a
        // one-file import -- and, because `only` is truthy, into a manifest MERGE that preserves
        // stale entries for files that are still missing. The next boot verifies dirty and lands
        // back here: a loop, after telling the player they had reinstalled a gigabyte.
        again.onclick = function () {
          var ok = window.GXByoWizard.setFlow('first-run');
          if (ok) { ctx.mode = 'first-run'; ctx.repairOnly = null; ok = ctx.goTo('folder'); }
          if (!ok) ctx.finish({ action: 'cancelled' });
        };
        host.appendChild(again);
        return;
      }
      var bar = h('div', 'width:100%;height:12px;background:#0e131b;border:1px solid #222b36;' +
        'border-radius:7px;overflow:hidden');
      bar.id = 'gxw-bar';
      var fill = h('div', 'height:100%;width:' + Math.round((ctx.progress || 0) * 100) +
        '%;transition:width .2s');
      fill.id = 'gxw-fill';
      bar.appendChild(fill);
      host.appendChild(bar);
      host.appendChild(h('p', 'margin:14px 0 4px;font-weight:600', esc(ctx.status || '')));
      host.appendChild(h('p', MUTED, esc(ctx.progressText || '')));
      host.appendChild(callout('warn', I_WARN,
        'Keep this tab open. Closing it now leaves the copy unfinished.'));
    },
    canAdvance: function () { return false; }
  };

  var ready = {
    id: 'ready', title: 'Ready to play', hideBack: true, nextLabel: 'Play',
    render: function (host, ctx) {
      var count = ctx.manifest ? ctx.manifest.files.length : 0;
      host.appendChild(callout('good', I_CHECK,
        '<b>Done.</b> ' + n(count, 'file') + ' now sit in private storage on this PC.'));
      // A video that could not be read is skipped rather than failing the install, so say so here.
      var picked = ctx.selection && ctx.selection.movies && !ctx.repairOnly && videosIn(ctx);
      var got = ctx.manifest ? ctx.manifest.files.filter(function (f) { return f.group === 'movies'; }).length : 0;
      if (picked && got < picked.found.length) {
        host.appendChild(callout('warn', I_WARN, n(picked.found.length - got, 'video') +
          ' could not be read and will not play. Everything else is installed.'));
      }
      host.appendChild(h('p', MUTED, 'Nothing was uploaded. Next time you visit, the game starts ' +
        'straight away, and only the 3 MB engine loads from the server.'));
    },
    canAdvance: function () { return true; },
    onNext: function (ctx) {
      ctx.finish({ action: ctx.mode === 'repair' ? 'repaired' : 'installed',
        selection: ctx.selection, skirmishOnly: ctx.skirmishOnly, manifest: ctx.manifest });
    }
  };

  // Entered from the boot-time verifier when the installed data no longer matches the manifest.
  // Repair beats re-import: one evicted 6 MB archive should not cost two gigabytes. It needs the
  // folder handle saved at import time, and the browser may have downgraded its permission to
  // 'prompt' -- which needs a click, so the re-grant happens inside the button handler and never
  // speculatively at boot.
  var repair = {
    id: 'repair', title: 'Some game files are missing', hideBack: true, hideNext: true,
    nextLabel: 'Repair',
    onEnter: function (ctx) {
      // ingest() writes manifest.selection/skirmishOnly from the CALL's options, merging only the
      // files array. Seed from the manifest already on disk so a repair does not silently flip a
      // skirmish-only player back to the full game.
      ctx.skirmishOnly = !!(ctx.manifest && ctx.manifest.skirmishOnly);
      ctx.selection = (ctx.manifest && ctx.manifest.selection) || ctx.selection;

      ctx.handle = null; ctx.handlePerm = 'gone';
      window.GXByoHandle.load().then(function (hnd) {
        ctx.handle = hnd;
        return hnd ? window.GXByoHandle.permission(hnd) : 'gone';
      }).then(function (p) { ctx.handlePerm = p; ctx.refresh(); });
    },
    render: function (host, ctx) {
      var v = ctx.verdict || { missing: [], short: [], groups: [], requiredAffected: false };
      var damaged = v.missing.concat(v.short.map(function (s) { return s.name; }));

      host.appendChild(callout('warn', I_WARN,
        'Some of your installed game data has gone. Usually that means the browser reclaimed the ' +
        'space for something else. Nothing is wrong with your original folder.'));

      var list = h('div', 'margin:0 0 18px');
      damaged.slice(0, 8).forEach(function (name) {
        list.appendChild(h('div', 'display:flex;gap:10px;align-items:center;padding:6px 0;' +
          'border-bottom:1px solid #222b36;color:var(--gx-sand)',
          icon(I_X, 'var(--gx-red)', 14) + '<span>' + esc(name) + '</span>'));
      });
      if (damaged.length > 8) {
        list.appendChild(h('div', 'padding:6px 0;color:#9aa4b2', n(damaged.length - 8, 'more file')));
      }
      host.appendChild(list);

      var canRepair = ctx.handle && ctx.handlePerm !== 'gone' && ctx.handlePerm !== 'denied';
      if (canRepair) {
        var btn = h('button', 'padding:11px 20px;border-radius:9px;border:0;background:var(--gx-amber);' +
          'color:#241703;font-weight:700;cursor:pointer;margin:0 8px 8px 0',
          'Repair ' + n(damaged.length, 'file'));
        btn.id = 'gxw-repair';
        btn.onclick = function () {
          ctx.repairOnly = damaged;
          // requestPermission needs the user gesture we are inside right now.
          var ready = ctx.handlePerm === 'granted'
            ? Promise.resolve(true)
            : window.GXByoHandle.request(ctx.handle);
          ready.then(function (ok) {
            if (!ok) { ctx.handlePerm = 'denied'; ctx.refresh(); return; }
            ctx.dirHandle = ctx.handle;
            ctx.goTo('install');
          });
        };
        host.appendChild(btn);
      } else {
        host.appendChild(h('p', MUTED, 'To repair this, choose your Zero Hour folder again. Only the ' +
          'damaged files are copied.'));
        if (!hasDirPicker) host.appendChild(uploadWordingNote());
        var pick = h('button', 'padding:11px 20px;border-radius:9px;border:0;background:var(--gx-amber);' +
          'color:#241703;font-weight:700;cursor:pointer;margin:0 8px 8px 0',
          'Choose folder and repair ' + n(damaged.length, 'file'));
        pick.id = 'gxw-repair-pick';
        pick.onclick = function () {
          if (ctx.picking) return;
          ctx.picking = hasDirPicker;
          pickFolder().then(function (dir) {
            ctx.picking = false; ctx.dirHandle = dir; ctx.repairOnly = damaged;
            ctx.goTo('install');
          }).catch(function (e) {
            ctx.picking = false;
            if (!e || e.name !== 'AbortError') console.warn('[byo] could not open the folder:', e);
          });
        };
        host.appendChild(pick);
      }

      var re = h('button', 'padding:11px 20px;border-radius:9px;border:1px solid var(--gx-line);' +
        'background:transparent;color:var(--gx-text);cursor:pointer;margin:0 8px 8px 0',
        'Reinstall everything');
      re.id = 'gxw-reinstall';
      re.onclick = function () {
        ctx.mode = 'first-run';
        ctx.repairOnly = null;          // a re-install is not a repair; see the install step
        window.GXByoWizard.setFlow('first-run');
        ctx.goTo('folder');
      };
      host.appendChild(re);

      // Only when nothing required is damaged: the game runs, just quieter or without movies.
      // Offering this for a missing MapsZH.big would boot into a black world.
      if (!v.requiredAffected) {
        var pw = h('button', 'padding:11px 20px;border-radius:9px;border:1px solid var(--gx-line);' +
          'background:transparent;color:var(--gx-text);cursor:pointer', 'Play without them');
        pw.id = 'gxw-play-without';
        pw.onclick = function () { ctx.finish({ action: 'played-without', damaged: damaged }); };
        host.appendChild(pw);
      }
    },
    canAdvance: function () { return false; }
  };

  // Entered from the game's options, not from a boot failure. Everything here is a deliberate
  // choice by someone who already has the game installed.
  var manage = {
    id: 'manage', title: 'Game data', hideBack: true, nextLabel: 'Close',
    onEnter: function (ctx) {
      ctx.deep = null; ctx.confirmDelete = false;
      window.GXByo.getAssetDir(false).then(function (dir) {
        ctx.assetDir = dir;
        return window.GXByoManifest.read(dir);
      }).then(function (m) { ctx.manifest = m; ctx.refresh(); })
        .catch(function () { ctx.manifest = null; ctx.refresh(); });
    },
    render: function (host, ctx) {
      var m = ctx.manifest;
      if (!m) { host.appendChild(h('p', P, 'Nothing is installed yet.')); return; }

      var bytes = m.files.reduce(function (a, f) { return a + f.size; }, 0);
      host.appendChild(h('p', P, '<b style="color:var(--gx-sand)">' + n(m.files.length, 'file') +
        ', ' + gb(bytes) + '</b> in private storage on this PC.'));

      var G = window.GXByoGroups;
      var rows = h('div', 'margin:0 0 18px');
      ['music', 'speech', 'movies'].forEach(function (id) {
        var on = !!m.selection[id];
        rows.appendChild(h('div', 'display:flex;justify-content:space-between;align-items:center;' +
          'padding:8px 0;border-bottom:1px solid #222b36',
          '<span style="display:flex;gap:10px;align-items:center">' +
          icon(on ? I_CHECK : I_DASH, on ? 'var(--gx-olive)' : '#5c6672') +
          G.GROUPS[id].label + '</span><span style="color:#9aa4b2">' +
          (on ? 'installed' : 'not installed') + '</span>'));
      });
      host.appendChild(rows);

      var ghost = 'padding:10px 16px;border-radius:9px;border:1px solid var(--gx-line);' +
        'background:transparent;color:var(--gx-text);cursor:pointer;margin:0 8px 8px 0';

      var change = h('button', ghost, 'Change what is installed');
      change.id = 'gxw-change';
      change.onclick = function () {
        // Seed BOTH halves of what the manifest records, exactly as the repair step does: a
        // re-import writes manifest.skirmishOnly from the call's options, so carrying only the
        // selection across would silently flip a skirmish-only player back to the full game.
        ctx.selection = { music: !!m.selection.music, speech: !!m.selection.speech,
          movies: !!m.selection.movies };
        ctx.skirmishOnly = !!m.skirmishOnly;
        ctx.installedBytes = m.files.reduce(function (sum, f) { return sum + (f.size || 0); }, 0);
        ctx.preset = 'custom';
        ctx.repairOnly = null;          // nothing here is a repair; see the install step
        // Changing the selection means importing again, which needs the folder back.
        var ok = window.GXByoWizard.setFlow('first-run');
        if (ok) { ctx.mode = 'first-run'; ok = ctx.goTo('folder'); }
        if (!ok) ctx.finish({ action: 'cancelled' });
      };
      host.appendChild(change);

      var deep = h('button', ghost, 'Check game data');
      deep.id = 'gxw-deep-check';
      deep.onclick = function () {
        ctx.deep = { running: true, read: 0, bad: [], unhashed: 0 }; ctx.refresh();
        // Reads every byte -- this is the ONE check that may speak about contents. It is opt-in
        // precisely because it costs seconds over gigabytes; the boot check is size-only.
        // Streams each file through SHA-256 (GXByoManifest.deepCheck) rather than holding a
        // whole ~330 MB archive in one ArrayBuffer, and compares against the hash recorded at
        // import. Installs made before hashing have no hash; those are read and length-checked.
        window.GXByoManifest.deepCheck(ctx.assetDir, m, function (r) {
          if (r.status === 'unhashed') ctx.deep.unhashed++;
          else if (r.status !== 'ok') ctx.deep.bad.push(r.name + ' (' + r.status + ')');
          ctx.deep.read++;
          ctx.refresh();
        }).catch(function (e) {
          ctx.deep.bad.push(String((e && e.message) || e));
        }).then(function () { ctx.deep.running = false; ctx.refresh(); });
      };
      host.appendChild(deep);

      var del = h('button', 'padding:10px 16px;border-radius:9px;border:1px solid var(--gx-red);' +
        'background:transparent;color:#f3a9a1;cursor:pointer', 'Delete game data');
      del.id = 'gxw-delete';
      del.onclick = function () { ctx.confirmDelete = true; ctx.refresh(); };
      host.appendChild(del);

      if (ctx.deep) {
        // Wording is asserted by byo-manage-test: it says what was READ and what it was compared
        // against, and never uses "verified" or "complete". A file with an import-time hash is
        // compared byte for byte; one from an older install only at the expected length, and the
        // message says which of the two happened.
        var dk = ctx.deep, hashed = dk.read - dk.unhashed - dk.bad.length;
        var okText = 'Read ' + n(dk.read, 'file') + '. ' +
          (dk.unhashed === 0
            ? 'Each one matches the checksum recorded when it was copied.'
            : (hashed > 0 ? n(hashed, 'file') + ' matched the checksum recorded when copied; ' : '') +
              n(dk.unhashed, 'file') + ' predate checksums and read back at the expected length. ' +
              'Import again to add checksums.');
        host.appendChild(h('p', 'margin:18px 0 0;color:var(--gx-sand)',
          dk.running
            ? 'Reading ' + dk.read + ' of ' + n(m.files.length, 'file') + '…'
            : (dk.bad.length
                ? 'Read ' + n(dk.read, 'file') + '. ' + n(dk.bad.length, 'problem') +
                  ': ' + dk.bad.slice(0, 5).map(esc).join(', ')
                : okText)));
      }

      if (ctx.confirmDelete) {
        var box = h('div', 'margin:18px 0 0;padding:14px;border-radius:10px;' +
          'background:var(--gx-red-dk);border:1px solid var(--gx-red)');
        box.appendChild(h('p', 'margin:0 0 12px;display:flex;gap:11px;align-items:flex-start',
          icon(I_WARN, '#f3a9a1', 18) +
          '<span>Delete ' + gb(bytes) + ' of game data from this browser? Your original game ' +
          'folder is not touched. Only this copy goes.</span>'));
        var yes = h('button', 'padding:9px 16px;border-radius:8px;border:0;background:var(--gx-red);' +
          'color:#fff;font-weight:600;cursor:pointer', 'Delete');
        yes.id = 'gxw-delete-confirm';
        yes.onclick = function () {
          // removeEntry throws NoModificationAllowedError if the on-demand OPFS I/O worker still
          // holds a sync-access handle on an archive (the default boot path keeps them open for the
          // page's life). Swallowing that and reporting "deleted" is a lie -- the multi-GB archives
          // would survive, possibly with the manifest already gone (half-deleted). Surface the real
          // outcome so the caller can tell the player to reload first, rather than claim success.
          yes.disabled = true;
          navigator.storage.getDirectory().then(function (root) {
            return root.removeEntry(window.GXByo.OPFS_DIR || 'gx-assets', { recursive: true });
          }).then(function () {
            return window.GXByoHandle ? window.GXByoHandle.clear() : null;
          }).then(function () {
            ctx.finish({ action: 'deleted' });
          }).catch(function (e) {
            var locked = e && (e.name === 'NoModificationAllowedError' || e.name === 'InvalidStateError');
            ctx.finish({ action: 'delete-failed', error: (e && e.name) || 'unknown',
              message: locked
                ? 'Could not delete: the game is still using this data. Reload the page and try again before starting the game.'
                : 'Could not delete the game data (' + ((e && e.message) || 'unknown error') + ').' });
          });
        };
        box.appendChild(yes);
        host.appendChild(box);
      }
    },
    canAdvance: function () { return true; },
    onNext: function (ctx) { ctx.finish({ action: 'closed' }); }
  };

  window.GXByoSteps = {
    FIRST_RUN: [welcome, compat, folder, content, mode, review, install, ready],
    REPAIR: [repair, install, ready],
    // ONE step, not five. Manage is a single screen whose every action leaves it: "Change what
    // is installed" switches the step list to FIRST_RUN before navigating, delete resolves run(),
    // and Close resolves run(). A [manage, content, review, install, ready] list was a tail no
    // navigation could ever reach, and it made the crumb read "Step 1 of 5" on a screen with no
    // step 2.
    MANAGE: [manage]
  };
})();
