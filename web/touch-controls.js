// Touch controls for the wasm build.
//
// The engine's input device (SDL3Mouse.cpp) consumes ONLY mouse events -- motion, button
// down/up, wheel. It ignores SDL finger events entirely. On a touch device that leaves the
// game with whatever SDL's touch->mouse emulation produces: taps and drags work, but there is
// no right-click (every move/attack order in an RTS), no zoom, and no way to scroll the map
// without dragging a selection box across it.
//
// So this file owns touch and translates gestures into the mouse/wheel/key events the engine
// already understands. No engine change is needed.
//
//   1 finger tap            -> left click            (select, press HUD buttons)
//   1 finger drag           -> left drag             (box select)
//   1 finger hold ~450ms    -> RIGHT click           (move / attack / the primary order)
//   2 finger pinch          -> wheel                 (zoom)
//   2 finger drag           -> arrow keys            (scroll the map)
//
// Ownership matters. SDL's own touch->mouse emulation would fire alongside these synthetic
// events and double every input -- and worse, a long-press would produce BOTH a right click
// and a stray left click, which in Generals deselects whatever you just ordered. This script
// loads before the engine, so a capture-phase listener on `window` runs before any listener
// SDL attaches; stopImmediatePropagation() there prevents both SDL's touch handling and the
// browser's compatibility mouse events.
//
// Query parameters:
//   ?touch=1        force on  (desktop testing via DevTools device emulation)
//   ?touch=0        force off
//   ?touchdebug=1   show a small overlay naming each recognised gesture
(function () {
  var params;
  try { params = new URLSearchParams(location.search); } catch (e) { params = null; }
  var force = params && params.get('touch');
  var hasTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
  if (force === '0') return;
  if (force !== '1' && !hasTouch) return;    // desktop is left completely alone

  var DEBUG = !!(params && params.get('touchdebug'));

  // --- tuning ---------------------------------------------------------------------------
  var LONG_PRESS_MS = 450;   // hold this long without moving -> right click
  var MOVE_SLOP_PX = 12;     // finger jitter tolerated before a hold becomes a drag
  var PINCH_SLOP_PX = 8;     // pinch distance change before zooming starts
  var PAN_STEP_PX = 24;      // centroid travel per arrow-key scroll pulse
  var WHEEL_PER_PX = 2.0;    // wheel delta per pixel of pinch

  var canvas = document.getElementById('canvas');
  if (!canvas) return;

  // --- debug overlay --------------------------------------------------------------------
  var hud = null;
  if (DEBUG) {
    hud = document.createElement('div');
    hud.style.cssText = 'position:fixed;left:8px;top:8px;z-index:60;padding:6px 10px;' +
      'font:13px/1.4 system-ui,monospace;background:rgba(0,0,0,.65);color:#8f8;' +
      'border-radius:6px;pointer-events:none;white-space:pre';
    document.body.appendChild(hud);
  }
  function say(t) { if (hud) hud.textContent = t; }

  // --- synthetic input ------------------------------------------------------------------
  // clientX/clientY are what a real mouse would report, so emscripten's own canvas-rect
  // scaling handles the letterboxed//scaled canvas exactly as it does for a mouse.
  function mouse(type, x, y, button) {
    canvas.dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, view: window,
      clientX: x, clientY: y, screenX: x, screenY: y,
      button: button,
      buttons: type === 'mouseup' ? 0 : (button === 2 ? 2 : 1),
    }));
  }
  function move(x, y, buttons) {
    canvas.dispatchEvent(new MouseEvent('mousemove', {
      bubbles: true, cancelable: true, view: window,
      clientX: x, clientY: y, screenX: x, screenY: y,
      button: 0, buttons: buttons || 0,
    }));
  }
  function wheel(dy, x, y) {
    canvas.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, view: window,
      clientX: x, clientY: y, deltaY: dy, deltaMode: 0,
    }));
  }
  var KEYS = {
    ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
  };
  function key(type, name) {
    var k = KEYS[name];
    var ev = new KeyboardEvent(type, {
      bubbles: true, cancelable: true, view: window,
      key: name, code: name, keyCode: k, which: k,
    });
    // Some builds read keyCode/which, which the constructor does not always populate.
    try {
      Object.defineProperty(ev, 'keyCode', { get: function () { return k; } });
      Object.defineProperty(ev, 'which', { get: function () { return k; } });
    } catch (e) { /* already correct */ }
    (document.activeElement === canvas ? canvas : document).dispatchEvent(ev);
    window.dispatchEvent(ev);
  }

  var heldKeys = {};
  function holdKey(name, want) {
    if (want && !heldKeys[name]) { heldKeys[name] = 1; key('keydown', name); }
    else if (!want && heldKeys[name]) { delete heldKeys[name]; key('keyup', name); }
  }
  function releaseKeys() { for (var n in heldKeys) { delete heldKeys[n]; key('keyup', n); } }

  // Long-press produces a right click; never let the browser menu appear over the game.
  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  // --- gesture state --------------------------------------------------------------------
  var G_NONE = 0, G_PENDING = 1, G_DRAG = 2, G_DONE = 3, G_TWO = 4;
  var g = G_NONE;
  var startX = 0, startY = 0, lastX = 0, lastY = 0, startTime = 0;
  var holdTimer = null;
  var pinchDist = 0, panAnchorX = 0, panAnchorY = 0;

  function clearHold() { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } }

  function dist(t0, t1) {
    var dx = t0.clientX - t1.clientX, dy = t0.clientY - t1.clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }
  function centroid(ts) {
    return { x: (ts[0].clientX + ts[1].clientX) / 2, y: (ts[0].clientY + ts[1].clientY) / 2 };
  }

  function onStart(e) {
    var ts = e.touches;
    if (ts.length >= 2) {
      // A second finger cancels whatever the first was doing. If a left-drag had begun, end
      // it first or the engine is left holding a selection box open.
      clearHold();
      if (g === G_DRAG) mouse('mouseup', lastX, lastY, 0);
      g = G_TWO;
      pinchDist = dist(ts[0], ts[1]);
      var c = centroid(ts);
      panAnchorX = c.x; panAnchorY = c.y;
      say('2 fingers: pinch = zoom, drag = scroll');
      return;
    }
    var t = ts[0];
    startX = lastX = t.clientX; startY = lastY = t.clientY;
    startTime = (window.performance && performance.now) ? performance.now() : Date.now();
    g = G_PENDING;
    say('tap / hold…');
    clearHold();
    holdTimer = setTimeout(function () {
      holdTimer = null;
      if (g !== G_PENDING) return;
      g = G_DONE;                       // consume: touchend must not also emit a left click
      move(startX, startY, 0);          // put the cursor there first, as a real mouse would
      mouse('mousedown', startX, startY, 2);
      mouse('mouseup', startX, startY, 2);
      say('RIGHT click (order)');
    }, LONG_PRESS_MS);
  }

  function onMove(e) {
    var ts = e.touches;
    if (g === G_TWO && ts.length >= 2) {
      var d = dist(ts[0], ts[1]);
      var c = centroid(ts);
      var dd = d - pinchDist;
      if (Math.abs(dd) > PINCH_SLOP_PX) {
        // Fingers apart = zoom in, which is a negative wheel delta.
        wheel(-dd * WHEEL_PER_PX, c.x, c.y);
        pinchDist = d;
        say('pinch zoom');
      }
      // Scroll from centroid travel. Arrow keys rather than edge-of-screen mouse position:
      // the engine's edge scroll would run away as soon as a finger neared a border.
      var px = c.x - panAnchorX, py = c.y - panAnchorY;
      if (Math.abs(px) > PAN_STEP_PX || Math.abs(py) > PAN_STEP_PX) {
        // Drag content with the fingers: pulling right shows what is to the LEFT.
        holdKey('ArrowLeft', px > PAN_STEP_PX);
        holdKey('ArrowRight', px < -PAN_STEP_PX);
        holdKey('ArrowUp', py > PAN_STEP_PX);
        holdKey('ArrowDown', py < -PAN_STEP_PX);
        say('scroll');
      } else {
        releaseKeys();
      }
      return;
    }
    if (ts.length !== 1) return;
    var t = ts[0];
    lastX = t.clientX; lastY = t.clientY;
    if (g === G_PENDING) {
      if (Math.abs(lastX - startX) > MOVE_SLOP_PX || Math.abs(lastY - startY) > MOVE_SLOP_PX) {
        clearHold();
        g = G_DRAG;
        move(startX, startY, 0);
        mouse('mousedown', startX, startY, 0);
        say('drag (box select)');
      }
      return;
    }
    if (g === G_DRAG) move(lastX, lastY, 1);
  }

  function onEnd(e) {
    if (e.touches.length > 0) {
      // Lifting one of two fingers: stop scrolling, and do not let the remaining finger
      // continue the old gesture -- treat the rest of the touch as consumed.
      releaseKeys();
      g = e.touches.length >= 2 ? G_TWO : G_DONE;
      return;
    }
    clearHold();
    releaseKeys();
    if (g === G_PENDING) {
      // Decide on elapsed time, not solely on whether the hold timer fired. Browsers throttle
      // setTimeout in backgrounded or hidden pages, and a long press that silently degrades
      // into a left click is the worst possible failure here: in Generals a left click on
      // terrain deselects, so the player's order would both fail AND drop their selection.
      // The timer still exists for immediate feedback when it does fire; this is the net.
      var now = (window.performance && performance.now) ? performance.now() : Date.now();
      if (now - startTime >= LONG_PRESS_MS) {
        move(startX, startY, 0);
        mouse('mousedown', startX, startY, 2);
        mouse('mouseup', startX, startY, 2);
        say('RIGHT click (order, on release)');
      } else {
        move(startX, startY, 0);
        mouse('mousedown', startX, startY, 0);
        mouse('mouseup', startX, startY, 0);
        say('tap (select)');
      }
    } else if (g === G_DRAG) {
      mouse('mouseup', lastX, lastY, 0);
      say('drag end');
    }
    g = G_NONE;
  }

  // Capture phase on `window` runs before anything SDL attaches to the canvas (this script
  // loads first), so stopImmediatePropagation keeps SDL's touch->mouse emulation and the
  // browser's compatibility mouse events from doubling every gesture.
  function intercept(handler) {
    return function (e) {
      if (e.target !== canvas && !canvas.contains(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      try { handler(e); } catch (err) { console.error('[touch]', err); }
    };
  }
  var opts = { capture: true, passive: false };
  window.addEventListener('touchstart', intercept(onStart), opts);
  window.addEventListener('touchmove', intercept(onMove), opts);
  window.addEventListener('touchend', intercept(onEnd), opts);
  window.addEventListener('touchcancel', intercept(onEnd), opts);

  console.log('[touch] touch controls active — tap=select, hold=right click, ' +
    'pinch=zoom, 2-finger drag=scroll. Disable with ?touch=0');
})();
