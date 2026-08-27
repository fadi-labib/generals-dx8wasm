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

  window.GXKeys = { shouldCapture: shouldCapture, enterFullscreen: enterFullscreen };
})();
