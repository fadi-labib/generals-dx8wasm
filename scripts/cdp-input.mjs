// SPDX-License-Identifier: GPL-3.0-or-later
// Reusable CDP input for the headless harnesses.
//
// Why clickAt() is not just press+release: GameWindowManager forwards click messages
// to a gadget only while it believes the cursor is actively hovering that window. A
// synthetic pointer teleports and then stops, so hover tracking goes stale, the WM
// emits GWM_MOUSE_LEAVING (clearing WIN_STATE_SELECTED, which LEFT_UP needs to send
// GBM_SELECTED) and drops the click. Two motion events immediately before the press
// re-establish hover — a real mouse gets this for free from continuous motion.
// Full analysis: docs/INPUT-WALL-wasm.md.
//
// WHY THE WAITS COUNT FRAMES INSTEAD OF MILLISECONDS
//
// The gadget state machine advances once per engine frame: it has to observe the hover
// motion, then DOWN, then UP in *different* frames. So the quantity that matters is
// "how many frames elapsed", and a fixed millisecond sleep only approximates that at
// one particular frame rate. Under load — a cold texture upload, a 1.2 GB asset
// preload, SwiftShader at a few FPS, or another harness competing for the box — a
// single frame can outlast a 60 ms sleep, press and release land inside one frame, and
// the click is silently dropped.
//
// That was a ~1-in-4 flake, and it hit CHECK BOXES specifically: a push button is
// re-sent GBM_SELECTED on a later frame anyway, whereas a check box toggles once on the
// DOWN->UP edge and has nothing to retry with. Fixing it here fixes it for every
// harness rather than each one growing its own retry loop.
//
// Two properties keep the frame wait safe:
//   * a wall-clock CEILING (holdMsMax): requestAnimationFrame is throttled to zero in a
//     hidden or occluded tab, so an unbounded frame wait could hang a harness forever.
//     Whichever of frames-elapsed or ceiling-reached arrives first wins.
//   * a graceful FALLBACK: if the caller's `send` cannot evaluate (cdp-input-test.mjs
//     passes a recording stub, and other callers may too), fall back to the old sleep.
//     The emitted event sequence is identical either way, which is what that test pins.
const sleep = (ms) => (ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve());

// Resolve once `frames` animation frames have been presented, or once `capMs` has elapsed,
// whichever comes first. Returns 'frames' | 'timeout' | 'unavailable' so callers and tests
// can tell which path ran rather than having to infer it from timing.
export async function waitFrames(send, sessionId, frames, capMs = 1000) {
  if (frames <= 0) return 'frames';
  // Evaluated in the page, so the counting happens where the frames are. The race against
  // a page-side timer is inside the same promise, so a throttled rAF cannot strand the await.
  const expression = `new Promise((resolve) => {
    let left = ${frames};
    const tick = () => { if (--left <= 0) return resolve('frames'); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    setTimeout(() => resolve('timeout'), ${capMs});
  })`;
  try {
    const res = await send('Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true }, sessionId);
    const how = res?.result?.value;
    return how === 'frames' || how === 'timeout' ? how : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

// Wait `frames` presented frames; if the page cannot be evaluated, sleep `fallbackMs`.
async function settle(send, sessionId, frames, fallbackMs, capMs) {
  if (await waitFrames(send, sessionId, frames, capMs) === 'unavailable') await sleep(fallbackMs);
}

// Move the pointer, ending exactly on (x, y) after a 1px approach so the engine sees motion.
export async function moveTo(send, sessionId, x, y,
                             { nudgeMs = 40, nudgeFrames = 1, holdMsMax = 1000 } = {}) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 1, y }, sessionId);
  await settle(send, sessionId, nudgeFrames, nudgeMs, holdMsMax);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
  await settle(send, sessionId, nudgeFrames, nudgeMs, holdMsMax);
}

// Activate whatever is at (x, y). Press and release are separated by real presented frames
// so the gadget state machine sees DOWN and UP in different frames — see the header for why
// a millisecond hold is not equivalent. holdMs remains the fallback when frames are
// unavailable, so existing callers keep their previous behaviour in that case.
//
// approachFrom: [x, y] — travel via that point before clicking. Needed when the PREVIOUS click was
// at the same coordinates and a different gadget has since appeared underneath the stationary
// cursor, which the Generals shell does constantly: MainMenu's submenus replace the list IN PLACE,
// so MULTIPLAYER and NETWORK are the same pixel. The 1px approach above is not enough there —
// measured: clicking that pixel twice highlights NETWORK (so hover tracking is fine) and never
// activates it, while moving away first and clicking makes it fire every time. The gadget needs a
// genuine leave/enter transition, not just a cursor that is nominally over it. This cost a run's
// worth of confusion: the chain silently stayed in the submenu and every later click hit nothing.
export async function clickAt(send, sessionId, x, y,
                              { nudgeMs = 40, holdMs = 60, nudgeFrames = 1,
                                holdFrames = 2, holdMsMax = 1000,
                                approachFrom = null, approachDwellMs = 1200 } = {}) {
  // The dwell at the away point is the load-bearing part, and it is WALL CLOCK — the one place in
  // this file that is deliberately not frame-counted. Measured on the MULTIPLAYER->NETWORK pair
  // (one pixel, submenu replaces the list in place), driving two engine instances at ~41 logic
  // frames/s each:
  //     one stray motion event + 1-frame settle   -> fails
  //     full moveTo + 2-frame dwell (~33 ms)      -> fails
  //     full moveTo + 12-frame dwell (~200 ms)    -> works with ONE instance, fails with two
  //     full moveTo + 600 ms                      -> fails
  //     full moveTo + 1200 ms                     -> works
  // Both instances were running at full speed, so this is not frame starvation and counting frames
  // does not capture it; something in the menu's own state machine needs the time. If a future
  // change makes this cheaper, shorten it with a measurement, not a guess.
  if (approachFrom) {
    await moveTo(send, sessionId, approachFrom[0], approachFrom[1], { nudgeMs, nudgeFrames, holdMsMax });
    await sleep(approachDwellMs);
  }
  await moveTo(send, sessionId, x, y, { nudgeMs, nudgeFrames, holdMsMax });
  await send('Input.dispatchMouseEvent',
    { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
  await settle(send, sessionId, holdFrames, holdMs, holdMsMax);
  await send('Input.dispatchMouseEvent',
    { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
}
