// SPDX-License-Identifier: GPL-3.0-or-later
// Touch controls for the wasm build.
//
// This is a port of the iOS/Android gesture translator from the Generals-Android fork
// (SDL3GameEngine.cpp, GX_TOUCH_UI; design doc docs/port/TOUCH_CONTROLS.md). That version was
// tuned on real hardware over many iterations, and nearly every rule below exists because a
// specific thing broke on a device. Do not "simplify" them without reading that doc.
//
// The engine understands exactly one input device: a mouse. Its 2003 GUI, unit selection,
// order issuing and camera all consume left/right buttons, motion and a wheel — and on wasm
// SDL3Mouse.cpp only handles SDL_EVENT_MOUSE_*, ignoring finger events entirely. So this file
// owns touch and synthesizes mouse input. No engine change is needed.
//
// Gestures match the game's stock scheme, which is LEFT-button-centric (left selects AND
// commands; right deselects) — NOT the modern right-click-to-order convention:
//
//   1-finger tap                 hover, then left click   select / command / press a button
//   1-finger drag                left drag from the press point   selection box, scroll bars
//   1-finger hold 600ms          right click              deselect
//   2-finger drag                right-button drag        camera scroll (engine's native RMB scroll)
//   2-finger pinch               wheel ticks              camera zoom
//
// Pan and pinch are mutually exclusive per gesture (see the mode lock below).
//
// Query parameters:
//   ?touch=1        force on  (desktop testing via DevTools device emulation)
//   ?touch=0        force off
//   ?touchdebug=1   overlay naming each recognised gesture
(function () {
  var params;
  try { params = new URLSearchParams(location.search); } catch (e) { params = null; }
  var force = params && params.get('touch');
  var hasTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
  if (force === '0') return;
  if (force !== '1' && !hasTouch) return;    // desktop is left completely alone

  var DEBUG = !!(params && params.get('touchdebug'));

  // --- tuning (see the Android doc's "Tunables" table) ------------------------------------
  var LONG_PRESS_MS = 600;    // stationary hold before the right click fires
  var SECOND_FINGER_GRACE_MS = 60;
  var PINCH_STEP_RATIO = 0.03; // fractional finger-distance change per wheel tick
  var PAN_GAIN = 1.0;          // 1.0 = camera tracks the fingers 1:1
  var EDGE_MARGIN_FRAC = 0.10;
  var EDGE_MARGIN_BOTTOM_FRAC = 0.18;  // higher: fingers never reach under the control bar
  var EDGE_SCROLL_FRAC = 0.015;        // per-move edge push, fraction of window width
  var WHEEL_TICK = 120;                // one notch, as a real wheel reports

  // The native ports convert a 3 mm physical threshold via display DPI, because a fixed 8 px
  // is ~0.7 mm on a high-density tablet and fingertip jitter turns taps into drag-boxes. The
  // web gives us this for free: a CSS pixel is defined against a ~96 dpi reference, so it is
  // already an approximately physical unit regardless of device pixel ratio. 3 mm ~= 11.3 CSS px.
  var GESTURE_THRESHOLD = 12;

  var canvas = document.getElementById('canvas');
  if (!canvas) return;

  var hud = null;
  if (DEBUG) {
    hud = document.createElement('div');
    hud.style.cssText = 'position:fixed;left:8px;top:8px;z-index:60;padding:6px 10px;' +
      'font:13px/1.4 system-ui,monospace;background:rgba(0,0,0,.65);color:#8f8;' +
      'border-radius:6px;pointer-events:none;white-space:pre';
    document.body.appendChild(hud);
  }
  function say(t) { if (hud) hud.textContent = t; }

  // --- synthetic input --------------------------------------------------------------------
  // clientX/clientY are what a real mouse reports, so emscripten's own canvas-rect scaling
  // maps them into the game's internal resolution exactly as it does for a mouse.
  // SDL3's Emscripten backend binds POINTER events — pointerdown/pointermove/pointerup, see
  // Emscripten_set_pointer_event_callbacks in SDL_emscriptenevents.c — and never listens for
  // mousedown/mouseup at all. A bare MouseEvent is therefore invisible to the engine.
  //
  // Measured, not assumed: web-runtime/options-roundtrip-test.mjs takes TOGGLE_VIA, which
  // actuates the same check box at the same coordinate with the same 40ms nudge and 60ms hold
  // and changes only the event constructor. TOGGLE_VIA=mouseevent fails; TOGGLE_VIA=pointerevent
  // passes. That is the whole defect behind "a check box never registers a touch tap".
  //
  // Not explained, and deliberately not guessed at: why push-button taps activated even while
  // this file emitted MouseEvents only. SDL's own touch->mouse synthesis is the obvious
  // candidate, but this file stopImmediatePropagation()s the touch events precisely to suppress
  // that, so it cannot be the answer. Whatever the second path is, the check box needed the
  // pointer events and now gets them; the push-button question is recorded in
  // docs/INPUT-WALL-wasm.md rather than answered with a plausible story.
  //
  // Real browser input delivers both families, so emit both: the pointer event is what the
  // engine reads, the mouse event is what page-level listeners use (game-html.mjs focuses the
  // canvas on 'mousedown', and any future handler will expect the pair too).
  function emit(pointerType, mouseType, x, y, button, buttons) {
    var init = {
      bubbles: true, cancelable: true, view: window, detail: 1,
      clientX: x, clientY: y, screenX: x, screenY: y,
      button: button, buttons: buttons,
    };
    if (typeof window.PointerEvent === 'function') {
      var pinit = {};
      for (var k in init) pinit[k] = init[k];
      pinit.pointerId = 1; pinit.pointerType = 'mouse'; pinit.isPrimary = true;
      canvas.dispatchEvent(new PointerEvent(pointerType, pinit));
    }
    canvas.dispatchEvent(new MouseEvent(mouseType, init));
  }
  function mouse(type, x, y, button) {
    emit(type === 'mousedown' ? 'pointerdown' : 'pointerup', type, x, y, button,
         type === 'mouseup' ? 0 : (button === 2 ? 2 : 1));
  }
  function move(x, y, buttons) {
    emit('pointermove', 'mousemove', x, y, 0, buttons || 0);
  }
  function wheel(dy, x, y) {
    canvas.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, view: window,
      clientX: x, clientY: y, deltaY: dy, deltaMode: 0,
    }));
  }
  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  var now = (window.performance && performance.now)
    ? function () { return performance.now(); }
    : function () { return Date.now(); };

  // --- state machine (mirrors TouchState::Phase in SDL3GameEngine.cpp) ---------------------
  var IDLE = 0, PENDING = 1, DRAGGING = 2, LONGPRESSED = 3,
      TWO_PENDING = 4, PAN = 5, PINCH = 6;
  var phase = IDLE;

  var downX = 0, downY = 0, lastX = 0, lastY = 0, downTime = 0;
  var thresholdCrossed = false, thresholdTime = 0;
  var holdTimer = null;
  var pinchDist = 0, twoDist0 = 0, twoCx0 = 0, twoCy0 = 0;
  var panAnchorX = 0, panAnchorY = 0, panLastX = 0, panLastY = 0;

  function clearHold() { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } }

  function dist(a, b) {
    var dx = a.clientX - b.clientX, dy = a.clientY - b.clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }
  function cx(ts) { return (ts[0].clientX + ts[1].clientX) / 2; }
  function cy(ts) { return (ts[0].clientY + ts[1].clientY) / 2; }

  function commitDragAnchor() {
    // Anchor the press at the ORIGINAL finger-down point, not the current one, so a selection
    // box starts where the finger landed — exactly like press-then-move with a mouse.
    mouse('mousedown', downX, downY, 0);
    phase = DRAGGING;
    say('drag (selection box)');
  }

  function endPan() {
    if (phase === PAN) mouse('mouseup', panLastX, panLastY, 2);
  }

  function onStart(e) {
    var ts = e.touches;

    if (ts.length >= 2) {
      // Second finger. If a drag had already committed, close its box first.
      clearHold();
      if (phase === DRAGGING) mouse('mouseup', lastX, lastY, 0);
      phase = TWO_PENDING;
      thresholdCrossed = false;
      twoDist0 = pinchDist = dist(ts[0], ts[1]);
      twoCx0 = panLastX = cx(ts); twoCy0 = panLastY = cy(ts);
      say('two fingers: drag = scroll, pinch = zoom');
      return;
    }

    var t = ts[0];
    downX = lastX = t.clientX; downY = lastY = t.clientY;
    downTime = now();
    thresholdCrossed = false;
    phase = PENDING;

    // Hover BEFORE click, and deliberately not in the same instant. The 2003 GUI has
    // hover-driven widgets (the Generals Challenge general-select buttons ignore a click
    // unless a prior mouse-enter set WIN_STATE_HILITED). A real mouse always hovers first; a
    // synthetic tap that teleports and clicks in one tick never fires mouse-enter. Sending
    // motion now and the click at finger-up gives the engine the real tap duration
    // (80-300ms = several frames) to process the hover. No button is sent yet: the gesture
    // could still become a drag, a long press, or the first finger of a two-finger pan, and a
    // premature click is a REAL click to the game (it drops rally points and issues orders).
    move(downX, downY, 0);
    say('touch…');

    clearHold();
    holdTimer = setTimeout(function () {
      holdTimer = null;
      if (phase !== PENDING) return;
      phase = LONGPRESSED;               // swallow the rest of this touch
      mouse('mousedown', downX, downY, 2);
      mouse('mouseup', downX, downY, 2);
      say('RIGHT click (deselect)');
    }, LONG_PRESS_MS);
  }

  function onMove(e) {
    var ts = e.touches;

    if (ts.length >= 2 && (phase === TWO_PENDING || phase === PAN || phase === PINCH)) {
      var d = dist(ts[0], ts[1]);
      var ccx = cx(ts), ccy = cy(ts);

      if (phase === TWO_PENDING) {
        // Mode lock. Running pan and pinch together is unusable: panning fingers never hold
        // their separation (spurious zoom) and pinching fingers never hold their centroid
        // (camera drift). Measure both from the second finger's landing and lock to whichever
        // crosses the threshold first; the loser is ignored until a finger lifts.
        var movedC = Math.hypot(ccx - twoCx0, ccy - twoCy0);
        var movedD = Math.abs(d - twoDist0);
        if (movedC < GESTURE_THRESHOLD && movedD < GESTURE_THRESHOLD) return;
        if (movedC >= movedD) {
          phase = PAN;
          panAnchorX = panLastX = ccx; panAnchorY = panLastY = ccy;
          mouse('mousedown', ccx, ccy, 2);   // engine's native RMB camera scroll
          say('scroll');
        } else {
          phase = PINCH;
          pinchDist = d;
          say('zoom');
        }
        return;
      }

      if (phase === PINCH) {
        // Proportional, not linear: a 3% change in finger separation is one wheel notch, so
        // zoom feels the same whether the fingers start close together or far apart.
        while (pinchDist > 0 && Math.abs(d - pinchDist) / pinchDist >= PINCH_STEP_RATIO) {
          var apart = d > pinchDist;
          wheel(apart ? -WHEEL_TICK : WHEEL_TICK, ccx, ccy);
          pinchDist *= apart ? (1 + PINCH_STEP_RATIO) : (1 - PINCH_STEP_RATIO);
        }
        return;
      }

      // PAN. The engine's RMB scroll is a velocity joystick: speed grows with the cursor's
      // distance from where the button went down, integrated every frame. Feeding it the full
      // finger displacement therefore pins it at max speed and it keeps scrolling while the
      // fingers merely stay displaced. Feed only THIS event's delta instead, so the camera
      // tracks the fingers 1:1 and stops when they stop.
      var dx = (ccx - panLastX) * PAN_GAIN, dy = (ccy - panLastY) * PAN_GAIN;
      panLastX = ccx; panLastY = ccy;

      // Edge hold. A pure 1:1 drag can only move the camera as far as a finger can travel, so
      // it stops dead at the screen edge and you cannot cross a map wider than one swipe.
      // While the centroid sits near an edge, add a steady push in that direction so the
      // joystick keeps scrolling. A normal drag never reaches these bands.
      var w = window.innerWidth, h = window.innerHeight;
      var push = w * EDGE_SCROLL_FRAC;
      if (ccx < w * EDGE_MARGIN_FRAC) dx -= push;
      else if (ccx > w * (1 - EDGE_MARGIN_FRAC)) dx += push;
      if (ccy < h * EDGE_MARGIN_FRAC) dy -= push;
      else if (ccy > h * (1 - EDGE_MARGIN_BOTTOM_FRAC)) dy += push;

      move(panAnchorX + dx, panAnchorY + dy, 2);
      return;
    }

    if (ts.length !== 1 || phase === LONGPRESSED) return;
    var t = ts[0];
    lastX = t.clientX; lastY = t.clientY;

    if (phase === PENDING) {
      if (Math.abs(lastX - downX) < GESTURE_THRESHOLD &&
          Math.abs(lastY - downY) < GESTURE_THRESHOLD) return;
      clearHold();
      // Two fingers rarely land in the same event: finger 1's own motion can cross the drag
      // threshold a few ms before finger 2 arrives, committing a real left click (deselecting
      // a unit, dropping a rally point) right before the gesture turns out to be a two-finger
      // pan. Defer the commit briefly so a same-gesture second finger can redirect us into
      // the two-finger path, which never sends a click.
      if (!thresholdCrossed) { thresholdCrossed = true; thresholdTime = now(); return; }
      if (now() - thresholdTime < SECOND_FINGER_GRACE_MS) return;
      commitDragAnchor();
      move(lastX, lastY, 1);
      return;
    }
    if (phase === DRAGGING) move(lastX, lastY, 1);
  }

  function onEnd(e, cancelled) {
    if (e.touches.length > 0) {
      // One of two fingers lifted. Close any pan and consume the rest of the touch rather
      // than letting the survivor continue as a new single-finger gesture.
      endPan();
      phase = e.touches.length >= 2 ? TWO_PENDING : LONGPRESSED;
      if (phase === TWO_PENDING && e.touches.length >= 2) {
        twoDist0 = pinchDist = dist(e.touches[0], e.touches[1]);
        twoCx0 = panLastX = cx(e.touches); twoCy0 = panLastY = cy(e.touches);
      }
      return;
    }

    clearHold();
    endPan();

    if (cancelled) {
      // An incoming call, the notification shade or palm rejection cancels a touch. Dropping
      // it silently matters: committing the deferred click here would ghost-click at the
      // cancel point — a phantom order or rally point the player never gave.
      if (phase === DRAGGING) mouse('mouseup', lastX, lastY, 0);
      phase = IDLE;
      say('cancelled');
      return;
    }

    if (phase === PENDING) {
      // Decide long-press on elapsed time here too, not only from the hold timer. Browsers
      // throttle setTimeout in hidden or backgrounded pages, and a long press that silently
      // degrades into a left click is the worst failure available: left click is the ORDER
      // button in this game, so instead of deselecting, the player would command their units
      // somewhere they never intended.
      if (now() - downTime >= LONG_PRESS_MS) {
        mouse('mousedown', downX, downY, 2);
        mouse('mouseup', downX, downY, 2);
        say('RIGHT click (deselect, on release)');
      } else {
        // The hover motion already went out at finger-down; just commit the click. Two taps
        // in quick succession are two click pairs, which is exactly what a real mouse sends,
        // so the engine's own double-click detection works unaided.
        //
        // History, kept because it is what ruled the wrong answer out: Task 8 tried a
        // two-motion nudge here (mirroring scripts/cdp-input.mjs's moveTo(), same-tick and
        // with real 40ms/60ms setTimeout gaps) to fix a check box that never registered a
        // tap. Neither helped — the timed nudge got the box into HILITED (its label lit up)
        // but the click still did not land, while push buttons activated fine with no nudge.
        // That correctly refuted hover-staleness as the cause and left the real one: these
        // were MouseEvents, and SDL3 binds POINTER events only. emit() above now sends both,
        // and the check box toggles. See the TOGGLE_VIA A/B in options-roundtrip-test.mjs.
        mouse('mousedown', downX, downY, 0);
        mouse('mouseup', downX, downY, 0);
        say('tap (select / command)');
      }
    } else if (phase === DRAGGING) {
      mouse('mouseup', lastX, lastY, 0);
      say('drag end');
    }
    phase = IDLE;
  }

  // Capture phase on `window` runs before anything SDL attaches to the canvas (this script
  // loads first), so stopImmediatePropagation keeps SDL's own touch->mouse synthesis and the
  // browser's compatibility mouse events from doubling every gesture. The native ports need
  // SDL_HINT_TOUCH_MOUSE_EVENTS=0 for the same reason; this is the web equivalent.
  function intercept(handler, cancelled) {
    return function (e) {
      if (e.target !== canvas && !canvas.contains(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      try { handler(e, cancelled); } catch (err) { console.error('[touch]', err); }
    };
  }
  var opts = { capture: true, passive: false };
  window.addEventListener('touchstart', intercept(onStart), opts);
  window.addEventListener('touchmove', intercept(onMove), opts);
  window.addEventListener('touchend', intercept(onEnd, false), opts);
  window.addEventListener('touchcancel', intercept(onEnd, true), opts);

  // SDL3 reads POINTER events, not touch events, and for a finger the browser fires pointer
  // events with pointerType "touch" alongside the touch events above. SDL turns those into a
  // left click of its own (touch->mouse synthesis), so the intercept above never stopped it and
  // every tap reached the engine TWICE: once from SDL, once from emit() (measured 2026-11-15:
  // 6 input.sdl_left_down for 3 taps). Two left presses a few frames apart is the shape of a
  // double-click, which in this game selects every unit of a type. Swallow native finger/pen
  // pointer events on the canvas so this file is the only source of the engine's mouse input
  // from touch; our own emit() events are pointerType "mouse" and untrusted, so they pass.
  // Gate: touch-gadget-test.mjs asserts one engine press per tap.
  function swallowNativeTouchPointer(e) {
    if (!e.isTrusted || (e.pointerType !== 'touch' && e.pointerType !== 'pen')) return;
    if (e.target !== canvas && !canvas.contains(e.target)) return;
    e.stopImmediatePropagation();
  }
  ['pointerover', 'pointerenter', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel',
   'pointerout', 'pointerleave'].forEach(function (t) {
    window.addEventListener(t, swallowNativeTouchPointer, { capture: true });
  });

  // The first-tap trap. The main menu boots hidden and waits for the mouse to move ~20px
  // before playing its reveal transition — a desktop assumption, since a touch device has no
  // idle mouse motion. On the native ports the first tap's hover woke the menu and its click
  // landed mid-transition on still-hidden buttons, so the player's entire first tap was spent
  // waking the UI. On the web we can simply supply the idle motion ourselves: nudge the
  // cursor around the middle of the screen until the player touches anything. Harmless
  // (centre-screen motion neither hovers a button nor triggers edge scroll) and it costs no tap.
  var wakeTicks = 0;
  var wake = setInterval(function () {
    if (phase !== IDLE || ++wakeTicks > 30) { clearInterval(wake); return; }
    var mx = window.innerWidth / 2, my = window.innerHeight / 2;
    move(mx + (wakeTicks % 2 ? 30 : -30), my, 0);
  }, 1000);
  window.addEventListener('touchstart', function () { clearInterval(wake); }, { once: true });

  console.log('[touch] touch controls active — tap=select/command, hold=right click, ' +
    'pinch=zoom, 2-finger drag=scroll. Disable with ?touch=0');
})();
