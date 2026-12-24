// SPDX-License-Identifier: GPL-3.0-or-later
// Which graphics backend did the browser actually give us, and is it the slow one?
//
// WHY THIS EXISTS. Chrome does not talk to the GPU directly; it goes through ANGLE, which
// re-implements OpenGL ES on top of a native API. On Linux it defaults to the platform's DESKTOP
// OPENGL driver, and NVIDIA's has high per-draw-call CPU cost while Mesa's does not. Generals is a
// 2003 D3D8 engine that issues thousands of small draws per frame, so that per-call cost dominates:
// measured 2026-08-06 on one machine, same build, same GPU, live skirmish --
//
//     ANGLE over OpenGL   frame.client 32.8 ms   30 FPS   GPU idle at P8 / 210 MHz / 10 W
//     ANGLE over Vulkan   frame.client 14.0 ms   71 FPS   GPU awake at P0 / 2715 MHz / 55 W
//
// 2.3x, from a browser flag. An RTX 4080 lost to an integrated AMD part until it was set, because
// the GPU was never the bottleneck -- the driver's CPU-side work was, and the card sat at idle
// clocks waiting for commands. Full write-up: docs/archive/RESULTS-2026-08-06-angle-backend.md.
//
// A page cannot choose its own backend; that is a browser-level decision. But it CAN see which one
// it got, and no player will ever discover this on their own -- `chrome://gpu` says "Hardware
// accelerated" either way, which reads as reassurance. So: detect, record, and say so once.
//
// The renderer string names the API, not only the card (lesson AB-02):
//     ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 4080 SUPER/PCIe/SSE2, OpenGL 4.5.0)
//     ANGLE (NVIDIA, Vulkan 1.4.312 (NVIDIA NVIDIA GeForce RTX 4080 SUPER (0x2702)), NVIDIA)
(function () {
  'use strict';

  var DISMISS_KEY = 'gx-gl-hint-dismissed';

  function readRenderer() {
    try {
      var c = document.createElement('canvas');
      var gl = c.getContext('webgl2') || c.getContext('webgl');
      if (!gl) return null;
      var dbg = gl.getExtension('WEBGL_debug_renderer_info');
      // Without the debug extension the string is a generic "WebGL 2.0" and tells us nothing about
      // the backend. Report unknown rather than guessing -- a wrong hint is worse than none.
      return dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : null;
    } catch (e) { return null; }
  }

  // Order matters: swiftshader/llvmpipe first, because a software renderer string can also mention
  // OpenGL and must never be reported as "the slow ANGLE backend" -- it is a different, worse
  // problem with a different fix.
  function classify(renderer) {
    var r = { renderer: renderer || null, backend: 'unknown', vendor: 'unknown', software: false,
              slow: false };
    if (!renderer) return r;
    var s = renderer.toLowerCase();
    r.software = /swiftshader|llvmpipe|software|basic render/.test(s);
    if (r.software) { r.backend = 'software'; return r; }
    if (/\bvulkan\b/.test(s)) r.backend = 'vulkan';
    else if (/\bmetal\b/.test(s)) r.backend = 'metal';
    else if (/direct3d|d3d11|d3d9/.test(s)) r.backend = 'd3d';
    else if (/\bopengl\b/.test(s)) r.backend = 'opengl';
    if (/nvidia/.test(s)) r.vendor = 'nvidia';
    else if (/\bamd\b|radeon|\bati\b/.test(s)) r.vendor = 'amd';
    else if (/intel/.test(s)) r.vendor = 'intel';
    else if (/apple/.test(s)) r.vendor = 'apple';
    // Only NVIDIA-on-OpenGL is called out. Mesa (AMD/Intel) drives ANGLE-over-GL cheaply and is NOT
    // slow here, so warning those users would be a lie -- and would train people to ignore the hint.
    r.slow = (r.backend === 'opengl' && r.vendor === 'nvidia');
    return r;
  }

  // The innerHTML below is ENTIRELY source literals. info.renderer is deliberately NOT interpolated
  // into it: that string comes from the GPU driver, not from this file, and the same rule the wizard
  // learned the hard way applies -- source literal goes in raw, anything else gets escaped or stays
  // out. It is already in the console line and in telemetry, which is where it is useful.
  function banner(info) {
    if (document.getElementById('gx-gl-hint')) return;
    var box = document.createElement('div');
    box.id = 'gx-gl-hint';
    // pointer-events:none is LOAD-BEARING, not styling. This sits over a full-window game canvas,
    // and the engine's own UI is drawn inside it -- so an overlay that accepts pointer events eats
    // clicks meant for the game. It did exactly that: the first CI_HEAVY run to ever reach the
    // capture gates failed on options-roundtrip-test because this box covered the Options screen's
    // ACCEPT button, and the harness's click landed on the banner instead. Only the Dismiss button
    // re-enables pointer events, below.
    // TOP, not bottom: the engine's own buttons run along the bottom of the canvas (the lobby's PLAY
    // GAME / BACK TO MAIN MENU row, the in-match command bar), and a bottom-anchored banner put the
    // Dismiss button -- the one part of this box that takes clicks -- exactly over BACK TO MAIN MENU
    // at 1280x800, so a player's first click on Back only dismissed the banner (2026-09-03). Along the
    // top edge nothing of the game is clickable. gl-backend-test.mjs pins the placement.
    box.style.cssText = 'position:fixed;left:12px;right:12px;top:12px;z-index:70;max-width:760px;' +
      'margin:0 auto;padding:13px 15px;border-radius:10px;background:#3a2a12;border:1px solid #7a5a1e;' +
      'color:#e7e2d6;font:14px/1.55 system-ui,sans-serif;display:flex;gap:12px;align-items:flex-start;' +
      'box-shadow:0 10px 30px rgba(0,0,0,.5);pointer-events:none';
    box.innerHTML =
      '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="#f0a23c" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" style="flex:none;margin-top:2px">' +
      '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>' +
      '<line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>' +
      // NO PERFORMANCE MULTIPLIER APPEARS IN THIS TEXT, deliberately, and gl-backend-test.mjs
      // asserts that it never comes back. This banner used to say OpenGL "costs about 2x the frame
      // rate", which was true when written (AB-04: 31.5 ms vs 11.2 ms on a live skirmish) and became
      // false when the cause was fixed. The backend-sensitive cost WAS GLBuffer::Unlock respecifying
      // whole buffers; with Unlock honouring the locked range, frame.client measures 5.43 ms on
      // OpenGL against 5.74 ms on Vulkan -- a 1.06x gap, on the same NVIDIA GPU and scene
      // (docs/archive/RESULTS-2026-08-07-buffer-upload-ranges.md).
      //
      // A measured constant baked into UI is a claim with no owner: it cannot notice that its own
      // premise was removed. So the copy now says only what stays true -- which backend is in use,
      // and that trying the other one is cheap -- and the suggestion is framed as worth testing
      // rather than as a known cost. The remaining measurement gap is honest: the convergence was
      // measured on the menu shell map on NVIDIA, not in a live skirmish and not on a second vendor.
      '<div style="flex:1"><b>Chrome is driving this GPU through OpenGL.</b> On some NVIDIA drivers ' +
      'the Vulkan backend performs better, and switching costs nothing to try. If the game feels ' +
      'slow, change it and restart Chrome:<br>' +
      '<code style="display:inline-block;margin-top:6px;padding:3px 7px;border-radius:5px;' +
      'background:#1b1408;color:#f0a23c">chrome://flags/#use-angle</code> ' +
      '<span style="color:#cbbb93">&rarr; Choose ANGLE graphics backend &rarr; Vulkan</span></div>';
    var x = document.createElement('button');
    x.textContent = 'Dismiss';
    // The one element that must still be clickable -- see the pointer-events note above.
    x.style.cssText = 'flex:none;align-self:center;padding:7px 13px;border-radius:7px;cursor:pointer;' +
      'border:1px solid #7a5a1e;background:transparent;color:#cbbb93;font:inherit;pointer-events:auto';
    x.onclick = function () {
      try { localStorage.setItem(DISMISS_KEY, '1'); } catch (e) {}
      if (box.parentNode) box.parentNode.removeChild(box);
    };
    box.appendChild(x);
    (document.body || document.documentElement).appendChild(box);
  }

  var info = classify(readRenderer());
  window.__gxGL = info;

  // Record it unconditionally, even when it is the fast backend. Every frame-rate number this build
  // produces should carry the backend that produced it -- the 60 FPS claim in docs/STATUS.md was
  // wrong for a year precisely because it did not (AB-02).
  try {
    if (typeof window.gxTelemetry === 'function') {
      window.gxTelemetry(JSON.stringify({ k: 'log', n: 'gl.backend', v: info.backend,
        vendor: info.vendor, slow: info.slow ? 1 : 0, renderer: info.renderer }));
    }
  } catch (e) {}
  console.log('[gl] backend=' + info.backend + ' vendor=' + info.vendor +
    (info.slow ? ' SLOW (see chrome://flags/#use-angle)' : '') +
    ' :: ' + (info.renderer || 'renderer unavailable'));

  if (info.slow) {
    var dismissed = false;
    try { dismissed = localStorage.getItem(DISMISS_KEY) === '1'; } catch (e) {}
    if (!dismissed) {
      if (document.body) banner(info);
      else document.addEventListener('DOMContentLoaded', function () { banner(info); });
    }
  }

  window.GXGLBackend = { classify: classify, info: info, __banner: banner };
})();
