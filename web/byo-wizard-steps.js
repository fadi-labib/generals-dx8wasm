// SPDX-License-Identifier: GPL-3.0-only
// The wizard's screens. Each step is { id, title, render(host, ctx), canAdvance(ctx) } plus the
// optional onEnter/onNext/nextLabel/hideBack hooks the shell honours.
//
// Copy rules that are not cosmetic and must not be "improved" away:
//   * never claim offline play -- the engine is fetched from the server on every visit
//     (coi-serviceworker.js is a header proxy with no cache), so only the DATA is local;
//   * step 4 must say the skirmish choice does not change the size, because it does not: a .big
//     cannot be split, so campaign maps ship inside MapsZH.big either way;
//   * "verified" means present and the expected length, never "contents checked".
(function () {
  'use strict';

  function h(tag, css, html) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function gb(bytes) { return (bytes / 1073741824).toFixed(2) + ' GB'; }

  var P = 'margin:0 0 12px';
  var MUTED = 'margin:0 0 12px;opacity:.75';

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

  var welcome = {
    id: 'welcome', title: 'Command & Conquer Generals: Zero Hour',
    nextLabel: 'Get started',
    render: function (host) {
      host.appendChild(h('p', P, 'This runs the real game in your browser. It needs your own ' +
        'copy of the game files — none are included here.'));
      host.appendChild(h('p', P, '<b>Your game files stay on this PC.</b> They are copied into ' +
        'private browser storage on this machine and are never uploaded or downloaded. Only the ' +
        '3 MB game engine loads from the server.'));
      host.appendChild(h('p', MUTED, 'You will choose what to copy and see exactly how much ' +
        'space it takes before anything is written.'));
    },
    canAdvance: function () { return true; }
  };

  var compat = {
    id: 'compat', title: 'Checking this browser',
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
        list.appendChild(h('li', 'margin:0 0 8px',
          (ok ? '<span style="color:#22c55e">✓</span> ' : '<span style="color:#f87171">✗</span> ') + text));
      }
      row(c.picker, 'Folder access');
      row(c.secure, 'Secure connection');
      row(c.quotaBytes > 0, 'Storage available — ' + gb(c.freeBytes) + ' free');
      // The probe only answers "could this browser do on-demand reads". Loading with ?opfs=0
      // opts out of them regardless, and the row must not promise a disk-resident install that
      // this page has already been told not to take.
      var onDisk = c.opfsReads && onDemandRequested();
      row(onDisk, onDisk
        ? 'Game data can stay on disk while you play'
        : 'Game data will be held in memory while you play, which uses more RAM');
      host.appendChild(list);

      if (c.blocking) {
        host.appendChild(h('p', 'margin:0;padding:12px;border-radius:8px;background:#3f1d1d;' +
          'border:1px solid #7f1d1d', c.blocking));
      } else if (!onDisk) {
        host.appendChild(h('p', MUTED, 'You can still play. The game will use more memory than ' +
          'it would otherwise.'));
      }
    },
    canAdvance: function (ctx) { return !!ctx.caps && !ctx.caps.blocking; }
  };

  var folder = {
    id: 'folder', title: 'Find your game',
    render: function (host, ctx) {
      host.appendChild(h('p', P, 'Choose the folder that contains <code>INIZH.big</code> — ' +
        'usually your <i>Command &amp; Conquer Generals Zero Hour</i> install folder.'));

      var btn = h('button', 'padding:10px 18px;border-radius:8px;border:1px solid #22c55e;' +
        'background:transparent;color:#dfe6f2;cursor:pointer;margin-bottom:16px',
        ctx.scan ? 'Choose a different folder' : 'Choose folder');
      btn.onclick = function () {
        window.showDirectoryPicker({ id: 'gx-zh', mode: 'read' }).then(function (dir) {
          ctx.dirHandle = dir;
          ctx.scanning = true; ctx.scanError = null; ctx.refresh();
          return window.GXByo.scanFolder(dir).then(function (scan) {
            ctx.scan = scan; ctx.scanning = false; ctx.refresh();
          });
        }).catch(function (e) {
          ctx.scanning = false;
          ctx.scanError = (e && e.name === 'AbortError') ? null : String(e && e.message || e);
          ctx.refresh();
        });
      };
      host.appendChild(btn);

      if (ctx.scanning) { host.appendChild(h('p', P, 'Looking through the folder…')); return; }
      if (ctx.scanError) {
        host.appendChild(h('p', 'margin:0;color:#f87171', ctx.scanError));
        return;
      }
      if (!ctx.scan) return;

      var G = window.GXByoGroups, table = h('div', '');
      Object.keys(G.GROUPS).forEach(function (id) {
        var g = ctx.scan.groups[id];
        var ok = g.found.length > 0;
        table.appendChild(h('div', 'display:flex;justify-content:space-between;padding:6px 0;' +
          'border-bottom:1px solid #1f2937',
          '<span>' + (ok ? '<span style="color:#22c55e">✓</span> ' : '<span style="opacity:.5">—</span> ') +
          g.label + '</span><span style="opacity:.7">' + (ok ? gb(g.bytes) : 'not found') + '</span>'));
      });
      host.appendChild(table);
      host.appendChild(h('p', 'margin:14px 0 0;opacity:.75',
        ctx.scan.hasBase
          ? 'Base Generals files found in a subfolder — good, Zero Hour needs both.'
          : 'No base Generals subfolder found. Zero Hour installs over Generals, so some content ' +
            'may be missing in game.'));
    },
    canAdvance: function (ctx) {
      return !!ctx.scan && ctx.scan.groups.core.found.length > 0 &&
        ctx.scan.groups.ingame.found.length > 0;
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

  var content = {
    id: 'content', title: 'What to install',
    // Lazily, and only when compat never ran -- see ensureCaps. The quota line and canAdvance
    // both read ctx.caps, so reaching this screen with caps still null is a dead end.
    onEnter: ensureCaps,
    render: function (host, ctx) {
      var G = window.GXByoGroups;
      var presets = [
        { id: 'skirmish', label: 'Skirmish', note: 'No voices' },
        { id: 'full', label: 'Full game', note: 'Recommended' }
      ];

      presets.forEach(function (p) {
        var chosen = ctx.preset === p.id;
        var b = h('button', 'display:block;width:100%;text-align:left;margin:0 0 8px;padding:12px 14px;' +
          'border-radius:10px;cursor:pointer;color:#dfe6f2;background:' +
          (chosen ? '#14351f' : 'transparent') + ';border:1px solid ' + (chosen ? '#22c55e' : '#374151'),
          '<b>' + p.label + '</b> — ' + gb(totalFor(ctx, G.PRESETS[p.id])) +
          '<br><span style="opacity:.7;font-size:13px">' + p.note + '</span>');
        b.id = 'gxw-preset-' + p.id;
        b.onclick = function () {
          ctx.preset = p.id;
          ctx.selection = { music: G.PRESETS[p.id].music, speech: G.PRESETS[p.id].speech };
          ctx.refresh();
        };
        host.appendChild(b);
      });

      var toggle = h('button', 'background:none;border:0;color:#93c5fd;cursor:pointer;padding:8px 0',
        (ctx.customising ? '▾ ' : '▸ ') + 'Customise');
      toggle.id = 'gxw-customise';
      toggle.onclick = function () { ctx.customising = !ctx.customising; ctx.refresh(); };
      host.appendChild(toggle);

      if (ctx.customising) {
        ['music', 'speech'].forEach(function (id) {
          var g = ctx.scan.groups[id];
          var row = h('label', 'display:flex;align-items:center;gap:10px;padding:6px 0;cursor:pointer');
          var cb = document.createElement('input');
          cb.type = 'checkbox'; cb.id = 'gxw-group-' + id; cb.checked = !!ctx.selection[id];
          cb.onchange = function () {
            ctx.selection[id] = cb.checked; ctx.preset = 'custom'; ctx.refresh();
          };
          row.appendChild(cb);
          row.appendChild(h('span', 'flex:1', g.label));
          row.appendChild(h('span', 'opacity:.7', gb(g.bytes)));
          host.appendChild(row);
        });
      }

      var total = totalFor(ctx, ctx.selection);
      var over = ctx.caps && total > ctx.caps.freeBytes;
      var line = h('p', 'margin:16px 0 0;font-weight:600;color:' + (over ? '#f87171' : '#dfe6f2'));
      line.innerHTML = '<span id="gxw-total">' + gb(total) + '</span> of ' +
        gb(ctx.caps ? ctx.caps.freeBytes : 0) + ' free' +
        (over ? ' — not enough space. Choose less, or free up storage.' : '');
      host.appendChild(line);
    },
    canAdvance: function (ctx) {
      if (!ctx.scan || !ctx.caps) return false;
      return totalFor(ctx, ctx.selection) <= ctx.caps.freeBytes;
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
        var chosen = ctx.skirmishOnly === o.on;
        var b = h('button', 'display:block;width:100%;text-align:left;margin:0 0 8px;padding:12px 14px;' +
          'border-radius:10px;cursor:pointer;color:#dfe6f2;background:' +
          (chosen ? '#14351f' : 'transparent') + ';border:1px solid ' + (chosen ? '#22c55e' : '#374151'),
          '<b>' + o.label + '</b><br><span style="opacity:.7;font-size:13px">' + o.note + '</span>');
        b.id = 'gxw-mode-' + o.id;
        b.onclick = function () { ctx.skirmishOnly = o.on; ctx.refresh(); };
        host.appendChild(b);
      });
      // Load-bearing sentence: campaign maps live inside MapsZH.big and a .big cannot be split,
      // so this choice genuinely costs nothing. Saying otherwise would make the size number a lie.
      host.appendChild(h('p', MUTED, 'This does not change the size of the install.'));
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
        ['Mode', ctx.skirmishOnly ? 'Skirmish only' : 'Full game'],
        ['Copied to', 'private storage on this PC'],
        ['Uploaded', 'nothing']
      ];
      var table = h('div', '');
      rows.forEach(function (r) {
        table.appendChild(h('div', 'display:flex;justify-content:space-between;padding:7px 0;' +
          'border-bottom:1px solid #1f2937',
          '<span style="opacity:.75">' + r[0] + '</span><span>' + r[1] + '</span>'));
      });
      host.appendChild(table);
      host.appendChild(h('p', 'margin:16px 0 0;opacity:.75',
        'Your game files are never uploaded. Copying happens entirely on this computer -- ' +
        'keep this tab open until it finishes. The 3 MB game engine is fetched from the server ' +
        'each time you play; only your game data stays local.'));
    },
    canAdvance: function () { return true; },
    onNext: function (ctx) { ctx.goTo('install'); }
  };

  var install = {
    id: 'install', title: 'Copying your game files', hideBack: true, nextLabel: 'Please wait',
    onEnter: function (ctx) {
      ctx.progress = 0; ctx.progressText = ''; ctx.status = 'Starting…'; ctx.installError = null;

      // Ask the browser not to evict a multi-GB import. Best-effort: a refusal is not fatal, it
      // only means the data may be reclaimed under storage pressure -- which the boot-time
      // verifier is there to notice.
      var persist = navigator.storage && navigator.storage.persist
        ? navigator.storage.persist().catch(function () { return false; })
        : Promise.resolve(false);

      persist.then(function () {
        return window.GXByo.ingest(ctx.dirHandle, {
          selection: ctx.selection,
          skirmishOnly: ctx.skirmishOnly,
          only: ctx.repairOnly || null,
          onStatus: function (t) { ctx.status = t; ctx.refresh(); },
          onProgress: function (f, t) { ctx.progress = f; ctx.progressText = t || ''; ctx.refresh(); }
        });
      }).then(function (manifest) {
        ctx.manifest = manifest;
        ctx.goTo('ready');
      }).catch(function (e) {
        ctx.installError = String((e && e.message) || e);
        ctx.refresh();
      });
    },
    render: function (host, ctx) {
      if (ctx.installError) {
        host.appendChild(h('p', 'margin:0 0 12px;color:#f87171', ctx.installError));
        var again = h('button', 'padding:10px 16px;border-radius:8px;border:1px solid #374151;' +
          'background:transparent;color:#dfe6f2;cursor:pointer', 'Start over');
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
      var bar = h('div', 'width:100%;height:10px;background:#1f2937;border-radius:5px;overflow:hidden');
      bar.id = 'gxw-bar';
      var fill = h('div', 'height:100%;width:' + Math.round((ctx.progress || 0) * 100) +
        '%;background:#22c55e;transition:width .2s');
      fill.id = 'gxw-fill';
      bar.appendChild(fill);
      host.appendChild(bar);
      host.appendChild(h('p', 'margin:12px 0 4px', ctx.status || ''));
      host.appendChild(h('p', MUTED, ctx.progressText || ''));
      host.appendChild(h('p', 'margin:16px 0 0;opacity:.75',
        'Please keep this tab open — do not close it until copying finishes.'));
    },
    canAdvance: function () { return false; }
  };

  var ready = {
    id: 'ready', title: 'Ready to play', hideBack: true, nextLabel: 'Play',
    render: function (host, ctx) {
      var count = ctx.manifest ? ctx.manifest.files.length : 0;
      host.appendChild(h('p', P, '<b>Installed.</b> ' + count + ' file(s) are now in private ' +
        'storage on this PC.'));
      host.appendChild(h('p', MUTED, 'Your game files were never uploaded. Next time you visit, ' +
        'the game starts straight away — only the 3 MB engine loads from the server.'));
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
    id: 'repair', title: 'Some game files are missing', hideBack: true, nextLabel: 'Repair',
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

      host.appendChild(h('p', P, 'Your installed game data is no longer complete. This usually ' +
        'means the browser reclaimed storage space.'));

      var list = h('ul', 'margin:0 0 16px;padding-left:20px');
      damaged.slice(0, 8).forEach(function (n) { list.appendChild(h('li', 'margin:0 0 4px', n)); });
      if (damaged.length > 8) list.appendChild(h('li', 'opacity:.7', (damaged.length - 8) + ' more'));
      host.appendChild(list);

      var canRepair = ctx.handle && ctx.handlePerm !== 'gone' && ctx.handlePerm !== 'denied';
      if (canRepair) {
        var btn = h('button', 'padding:10px 18px;border-radius:8px;border:0;background:#22c55e;' +
          'color:#052e16;font-weight:600;cursor:pointer;margin-right:8px',
          'Repair (' + damaged.length + ' file(s))');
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
        host.appendChild(h('p', MUTED, 'The folder you installed from can no longer be reached, ' +
          'so choose it again to reinstall.'));
      }

      var re = h('button', 'padding:10px 18px;border-radius:8px;border:1px solid #374151;' +
        'background:transparent;color:#dfe6f2;cursor:pointer;margin-right:8px', 'Choose folder again');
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
        var pw = h('button', 'padding:10px 18px;border-radius:8px;border:1px solid #374151;' +
          'background:transparent;color:#dfe6f2;cursor:pointer', 'Play without them');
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
      host.appendChild(h('p', P, m.files.length + ' file(s), ' + gb(bytes) +
        ', in private storage on this PC.'));

      var G = window.GXByoGroups;
      var rows = h('div', 'margin:0 0 16px');
      ['music', 'speech'].forEach(function (id) {
        rows.appendChild(h('div', 'display:flex;justify-content:space-between;padding:6px 0;' +
          'border-bottom:1px solid #1f2937',
          '<span>' + G.GROUPS[id].label + '</span><span style="opacity:.7">' +
          (m.selection[id] ? 'installed' : 'not installed') + '</span>'));
      });
      host.appendChild(rows);

      var change = h('button', 'padding:10px 16px;border-radius:8px;border:1px solid #374151;' +
        'background:transparent;color:#dfe6f2;cursor:pointer;margin:0 8px 8px 0', 'Change what is installed');
      change.id = 'gxw-change';
      change.onclick = function () {
        // Seed BOTH halves of what the manifest records, exactly as the repair step does: a
        // re-import writes manifest.skirmishOnly from the call's options, so carrying only the
        // selection across would silently flip a skirmish-only player back to the full game.
        ctx.selection = { music: !!m.selection.music, speech: !!m.selection.speech };
        ctx.skirmishOnly = !!m.skirmishOnly;
        ctx.preset = 'custom';
        ctx.repairOnly = null;          // nothing here is a repair; see the install step
        // Changing the selection means importing again, which needs the folder back.
        var ok = window.GXByoWizard.setFlow('first-run');
        if (ok) { ctx.mode = 'first-run'; ok = ctx.goTo('folder'); }
        if (!ok) ctx.finish({ action: 'cancelled' });
      };
      host.appendChild(change);

      var deep = h('button', 'padding:10px 16px;border-radius:8px;border:1px solid #374151;' +
        'background:transparent;color:#dfe6f2;cursor:pointer;margin:0 8px 8px 0', 'Check game data');
      deep.id = 'gxw-deep-check';
      deep.onclick = function () {
        ctx.deep = { running: true, read: 0, bad: [] }; ctx.refresh();
        // Reads every byte -- this is the ONE check that may speak about contents. It is opt-in
        // precisely because it costs seconds over gigabytes; the boot check is size-only.
        (async function () {
          for (var i = 0; i < m.files.length; i++) {
            var f = m.files[i];
            try {
              var parts = f.path.split('/'), d = ctx.assetDir;
              for (var k = 0; k < parts.length - 1; k++) d = await d.getDirectoryHandle(parts[k]);
              var fh = await d.getFileHandle(parts[parts.length - 1]);
              var buf = await (await fh.getFile()).arrayBuffer();
              if (buf.byteLength !== f.size) ctx.deep.bad.push(f.name);
            } catch (e) { ctx.deep.bad.push(f.name); }
            ctx.deep.read++;
            ctx.refresh();
          }
          ctx.deep.running = false; ctx.refresh();
        })();
      };
      host.appendChild(deep);

      var del = h('button', 'padding:10px 16px;border-radius:8px;border:1px solid #7f1d1d;' +
        'background:transparent;color:#fca5a5;cursor:pointer', 'Delete game data');
      del.id = 'gxw-delete';
      del.onclick = function () { ctx.confirmDelete = true; ctx.refresh(); };
      host.appendChild(del);

      if (ctx.deep) {
        host.appendChild(h('p', 'margin:16px 0 0',
          ctx.deep.running
            ? 'Reading ' + ctx.deep.read + ' of ' + m.files.length + ' file(s)…'
            : (ctx.deep.bad.length
                ? 'Read ' + ctx.deep.read + ' file(s). ' + ctx.deep.bad.length + ' problem(s): ' +
                  ctx.deep.bad.slice(0, 5).join(', ')
                // Not "contents complete": every byte was read, and each file turned out to be
                // the length the manifest recorded. No hash was computed, so a file of the right
                // length with the wrong bytes still passes -- say only what was checked.
                : 'Read ' + ctx.deep.read + ' file(s). Each one read back at the expected length.')));
      }

      if (ctx.confirmDelete) {
        var box = h('div', 'margin:16px 0 0;padding:12px;border-radius:8px;background:#3f1d1d;' +
          'border:1px solid #7f1d1d');
        box.appendChild(h('p', 'margin:0 0 10px',
          'Delete ' + gb(bytes) + ' of game data from this browser? Your original game folder is ' +
          'not touched — only this copy.'));
        var yes = h('button', 'padding:8px 14px;border-radius:8px;border:0;background:#dc2626;' +
          'color:#fff;cursor:pointer', 'Delete');
        yes.id = 'gxw-delete-confirm';
        yes.onclick = function () {
          navigator.storage.getDirectory().then(function (root) {
            return root.removeEntry(window.GXByo.OPFS_DIR || 'gx-assets', { recursive: true });
          }).catch(function () {}).then(function () {
            return window.GXByoHandle ? window.GXByoHandle.clear() : null;
          }).then(function () { ctx.finish({ action: 'deleted' }); });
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
