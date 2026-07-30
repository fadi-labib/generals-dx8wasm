// SPDX-License-Identifier: GPL-3.0-only
// Reusable CDP input for the headless harnesses.
//
// Why clickAt() is not just press+release: GameWindowManager forwards click messages
// to a gadget only while it believes the cursor is actively hovering that window. A
// synthetic pointer teleports and then stops, so hover tracking goes stale, the WM
// emits GWM_MOUSE_LEAVING (clearing WIN_STATE_SELECTED, which LEFT_UP needs to send
// GBM_SELECTED) and drops the click. Two motion events immediately before the press
// re-establish hover — a real mouse gets this for free from continuous motion.
// Full analysis: docs/INPUT-WALL-wasm.md.
const sleep = (ms) => (ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve());

// Move the pointer, ending exactly on (x, y) after a 1px approach so the engine sees motion.
export async function moveTo(send, sessionId, x, y, { nudgeMs = 40 } = {}) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 1, y }, sessionId);
  await sleep(nudgeMs);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
  await sleep(nudgeMs);
}

// Activate whatever is at (x, y). holdMs separates press from release so the gadget
// state machine sees DOWN and UP in different frames.
export async function clickAt(send, sessionId, x, y, { nudgeMs = 40, holdMs = 60 } = {}) {
  await moveTo(send, sessionId, x, y, { nudgeMs });
  await send('Input.dispatchMouseEvent',
    { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
  await sleep(holdMs);
  await send('Input.dispatchMouseEvent',
    { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
}
