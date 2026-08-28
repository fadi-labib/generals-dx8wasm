// SPDX-License-Identifier: GPL-3.0-only
// Keep game keyboard shortcuts in the game instead of triggering the browser's.
//
// The conflict this exists for: Ctrl+1..9 assigns a control group in Generals, and in Chrome
// the same combo switches to tab N -- so assigning a group mid-match throws the player out of
// the game. Two layers, because the browser splits shortcuts into two classes:
//
//   1. Combos a page may consume (Ctrl/Meta+digit, arrows, space): a capture-phase keydown
//      guard preventDefaults them. preventDefault only, NEVER stopPropagation -- SDL's own
//      listeners ride the same events, and a guard that stops propagation would fix the tab
//      switch by making the key dead in-game too.
//   2. Combos the browser handles before the page sees them (Ctrl+W/T/Tab...): only the
//      Keyboard Lock API can win those, and only while fullscreen. The #gxfs button enters
//      fullscreen; the fullscreenchange handler locks/unlocks. Chromium-only API, which this
//      project already requires (the BYO wizard is hard-blocked on Chromium anyway).
//
// While the lock is held a single Esc press is DELIVERED TO THE GAME (Generals uses Esc
// heavily); holding Esc exits fullscreen -- that is Chrome's designed escape hatch, and the
// button tooltip says so because nothing else on screen will.
//
// What a headless gate cannot decide -- whether a real windowed keystroke of Ctrl+1 stays on
// the page -- lives in docs/MANUAL-TESTS.md.
(function(){
  function isEditing(t){
    if (!t || !t.tagName) return false;
    var tag = t.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!t.isContentEditable;
  }
  // Accepts a KeyboardEvent or a plain {key, code, ctrlKey, metaKey, target} spec.
  function shouldCapture(e){
    if (isEditing(e.target)) return false;   // the MP room-key field keeps normal editing
    var key = e.key || '', code = e.code || '';
    // Control groups: Ctrl(+Meta on mac)+digit. Chrome's default is switch-to-tab-N. Match on
    // code so a Shift held during the chord ('!') still counts.
    if ((e.ctrlKey || e.metaKey) && (/^Digit\d$/.test(code) || /^[0-9]$/.test(key))) return true;
    // Camera scroll / pause (migrated from the old inline guard in game-html.mjs): the browser
    // would scroll the page. No claim on modified forms; the game binds the plain keys.
    if (!e.ctrlKey && !e.metaKey &&
        (code === 'Space' || key === ' ' ||
         /^Arrow(Up|Down|Left|Right)$/.test(key))) return true;
    // Everything else -- including Ctrl+W/T/Tab -- is deliberately not claimed: the browser
    // consumes those before the page runs, so claiming them here would be a lie. The keyboard
    // lock below is the honest fix.
    return false;
  }

  function enterFullscreen(){
    try {
      var p = document.documentElement.requestFullscreen();
      if (p && p.catch) p.catch(function(){});
    } catch(e){}
  }

  window.addEventListener('keydown', function(e){
    if (shouldCapture(e)) e.preventDefault();
  }, { capture: true });

  // Lock follows fullscreen, not the button: F11 or the PWA's display:fullscreen get the lock
  // too, and every exit path (hold-Esc, F11, tab switch-away) releases it.
  document.addEventListener('fullscreenchange', function(){
    var kb = navigator.keyboard;
    if (document.fullscreenElement) {
      if (kb && kb.lock) { try { kb.lock().catch(function(){}); } catch(e){} }
    } else {
      if (kb && kb.unlock) { try { kb.unlock(); } catch(e){} }
    }
  });

  // Fullscreen resolution locking. SDL3's Emscripten backend fills the canvas to the viewport on
  // ANY resize once its internal fullscreen flag is set (SDL_emscriptenevents.c -- "fullscreen
  // windows can resize on Emscripten, and the canvas should fill it"), independent of the
  // SDL_WINDOW_RESIZABLE-gated tracking SDL3Main.cpp disables for the ordinary-resize case. That
  // flag flips via SDL's OWN fullscreenchange listener the instant the browser grants fullscreen,
  // so a real transition still auto-fills the canvas UNCLAMPED with the engine never told --
  // reproduced directly: the old boot-resolution frame stays in a corner of the bigger canvas,
  // black everywhere else, same look as the original defect this session already fixed once.
  //
  // gx_request_render_resolution (W3DDisplay.cpp) just queues the real screen size; the engine's
  // own frame loop re-resolves it through setDisplayMode, clamped to the same 4:3..16:9 band the
  // options menu's resolution list uses, so 16:10 renders natively and anything wider narrows
  // instead of distorting or drawing into a corner. It has to be a queue, not a direct call: this
  // handler runs on the browser's main JS thread, but setDisplayMode touches the GL context,
  // which under -sPROXY_TO_PTHREAD=1 only lives on the separate worker thread main() runs on --
  // calling straight into it from here crashes the engine outright (confirmed by direct repro).
  //
  // Two listeners, gated differently, because "currently fullscreen" means something different
  // for each event. fullscreenchange fires exactly once per transition, in EITHER direction, and
  // both directions are legitimate: entering should lock to the new screen size, exiting should
  // restore to whatever the window is now -- by the time this fires, fullscreenElement already
  // reflects the new (post-transition) state either way, so it always re-resolves unconditionally.
  // resize is different: it also fires for ordinary windowed resizing, which must stay untouched
  // (scaled only via fit()'s CSS letterbox, yesterday's fix) -- so it only acts while genuinely
  // fullscreen, catching a resize *during* an active session (e.g. a display change) without
  // touching the plain-window case.
  function requestFullscreenResolution(){
    var fn = window.Module && window.Module._gx_request_render_resolution;
    if (typeof fn !== 'function') return;
    fn(window.innerWidth, window.innerHeight);
  }
  document.addEventListener('fullscreenchange', requestFullscreenResolution);
  window.addEventListener('resize', function(){
    if (document.fullscreenElement) requestFullscreenResolution();
  });

  function mountButton(){
    var bar = document.getElementById('mpbar');
    if (!bar || document.getElementById('gxfs')) return;
    var b = document.createElement('button');
    b.id = 'gxfs';
    b.textContent = '⛶';
    b.title = 'Fullscreen — keeps Ctrl+1…9 and other shortcuts in the game (hold Esc to exit)';
    b.style.cssText = 'font:12px system-ui;cursor:pointer;background:none;border:0;color:#fff;opacity:.65;padding:0';
    b.onclick = enterFullscreen;
    bar.insertBefore(b, bar.firstChild);
  }
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', mountButton);
  else
    mountButton();

  window.GXKeys = { shouldCapture: shouldCapture, enterFullscreen: enterFullscreen,
    requestFullscreenResolution: requestFullscreenResolution };
})();
