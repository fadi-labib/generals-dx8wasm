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
      row(c.opfsReads, c.opfsReads
        ? 'Game data can stay on disk while you play'
        : 'Game data will be held in memory while you play, which uses more RAM');
      host.appendChild(list);

      if (c.blocking) {
        host.appendChild(h('p', 'margin:0;padding:12px;border-radius:8px;background:#3f1d1d;' +
          'border:1px solid #7f1d1d', c.blocking));
      } else if (!c.opfsReads) {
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

  window.GXByoSteps = { FIRST_RUN: [welcome, compat, folder] };
})();
