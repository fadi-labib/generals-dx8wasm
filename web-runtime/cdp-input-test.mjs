// SPDX-License-Identifier: GPL-3.0-only
// clickAt() must emit the hover nudge that the window manager needs before a press.
// Sequence contract: two mouseMoved (offset then exact), then pressed, then released.
import assert from 'node:assert/strict';
import { clickAt } from '../scripts/cdp-input.mjs';

const calls = [];
const send = async (method, params) => { calls.push({ method, ...params }); };

await clickAt(send, 'sess-1', 400, 300, { nudgeMs: 0, holdMs: 0 });

const kinds = calls.map(c => c.type);
assert.deepEqual(kinds, ['mouseMoved', 'mouseMoved', 'mousePressed', 'mouseReleased'],
  'nudge, settle, press, release');
assert.equal(calls[0].x, 399, 'first nudge is offset so the WM sees real motion');
assert.equal(calls[0].y, 300, 'nudge offsets x only, y stays on target');
assert.equal(calls[1].x, 400, 'second lands exactly on target');
assert.equal(calls[1].y, 300, 'settle move is on target y');
assert.equal(calls[2].x, 400, 'press is on target');
assert.equal(calls[2].y, 300, 'press is on target y');
assert.equal(calls[2].button, 'left');
assert.equal(calls[2].clickCount, 1);
assert.equal(calls[3].type, 'mouseReleased');
assert.equal(calls[3].x, 400, 'release is on target, not a stale nudge x');
assert.equal(calls[3].y, 300, 'release is on target y');
assert.ok(calls.every(c => c.method === 'Input.dispatchMouseEvent'), 'all via CDP input');

console.log('cdp-input-test.mjs: PASS (13/13)');
