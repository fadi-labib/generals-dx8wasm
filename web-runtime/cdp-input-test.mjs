// SPDX-License-Identifier: GPL-3.0-or-later
// clickAt() must emit the hover nudge that the window manager needs before a press.
// Sequence contract: two mouseMoved (offset then exact), then pressed, then released.
//
// It must also separate press from release by real presented FRAMES rather than by a
// wall-clock sleep. See scripts/cdp-input.mjs for why: a frame can outlast a 60 ms hold
// under load, press and release then land in the same frame, and a check box (which
// toggles once on the DOWN->UP edge, with nothing to retry) silently misses the click.
// That was a ~1-in-4 flake. The tests below pin all three paths: frames available,
// frames throttled (ceiling), and evaluation unavailable (fallback).
import assert from 'node:assert/strict';
import { clickAt, waitFrames } from '../scripts/cdp-input.mjs';

let checks = 0;
const check = (fn, ...args) => { fn(...args); checks++; };

// --- 1. Event sequence, with a stub that cannot evaluate (the fallback path) -----------
{
  const calls = [];
  const send = async (method, params) => { calls.push({ method, ...params }); };

  await clickAt(send, 'sess-1', 400, 300, { nudgeMs: 0, holdMs: 0 });

  // Index the INPUT events only. The stub records every call it is handed, including the
  // Runtime.evaluate probes, so positional indexing into `calls` would drift — which is
  // exactly what this test caught when the frame waits were added.
  const input = calls.filter(c => c.method === 'Input.dispatchMouseEvent');
  const kinds = input.map(c => c.type);
  check(assert.deepEqual, kinds, ['mouseMoved', 'mouseMoved', 'mousePressed', 'mouseReleased'],
    'nudge, settle, press, release');
  check(assert.equal, input[0].x, 399, 'first nudge is offset so the WM sees real motion');
  check(assert.equal, input[0].y, 300, 'nudge offsets x only, y stays on target');
  check(assert.equal, input[1].x, 400, 'second lands exactly on target');
  check(assert.equal, input[1].y, 300, 'settle move is on target y');
  check(assert.equal, input[2].x, 400, 'press is on target');
  check(assert.equal, input[2].y, 300, 'press is on target y');
  check(assert.equal, input[2].button, 'left');
  check(assert.equal, input[2].clickCount, 1);
  check(assert.equal, input[3].type, 'mouseReleased');
  check(assert.equal, input[3].x, 400, 'release is on target, not a stale nudge x');
  check(assert.equal, input[3].y, 300, 'release is on target y');
  check(assert.equal, input.length, 4, 'no extra input events crept in');
}

// --- 2. With an evaluable page, the hold waits on FRAMES, not on holdMs ----------------
{
  const calls = [];
  const send = async (method, params, sessionId) => {
    calls.push({ method, ...params, sessionId });
    if (method === 'Runtime.evaluate') return { result: { value: 'frames' } };
  };

  // holdMs is deliberately huge: if the implementation slept it, this test would take
  // 30 seconds. Frame-waiting must make it instant.
  const started = Date.now();
  await clickAt(send, 'sess-2', 10, 20, { holdMs: 30000, nudgeMs: 30000 });
  const elapsed = Date.now() - started;

  check(assert.ok, elapsed < 2000,
    `frame path must not fall back to the ms sleep (took ${elapsed} ms)`);
  const evals = calls.filter(c => c.method === 'Runtime.evaluate');
  check(assert.equal, evals.length, 3, 'two nudge settles + one press/release hold');
  check(assert.ok, evals.every(e => e.awaitPromise === true),
    'the frame wait must be awaited, or it races the next input event');
  check(assert.ok, evals.every(e => /requestAnimationFrame/.test(e.expression)),
    'the wait must count real presented frames');
  check(assert.ok, evals.every(e => /setTimeout/.test(e.expression)),
    'a wall-clock ceiling is required: rAF is throttled to zero in a hidden tab');
  check(assert.ok, evals.every(e => e.sessionId === 'sess-2'),
    'evaluates go to the same session as the input events');
  const kinds = calls.filter(c => c.method === 'Input.dispatchMouseEvent').map(c => c.type);
  check(assert.deepEqual, kinds, ['mouseMoved', 'mouseMoved', 'mousePressed', 'mouseReleased'],
    'adding frame waits must not change the event sequence');
}

// --- 3. waitFrames reports which path ran, so a harness can tell throttling apart -----
{
  const frames = async () => ({ result: { value: 'frames' } });
  const timeout = async () => ({ result: { value: 'timeout' } });
  const broken = async () => { throw new Error('no such session'); };
  const garbage = async () => ({ result: { value: undefined } });

  check(assert.equal, await waitFrames(frames, 's', 2), 'frames');
  check(assert.equal, await waitFrames(timeout, 's', 2), 'timeout',
    'hitting the ceiling is reported, not silently treated as success');
  check(assert.equal, await waitFrames(broken, 's', 2), 'unavailable',
    'a throwing send degrades instead of propagating');
  check(assert.equal, await waitFrames(garbage, 's', 2), 'unavailable',
    'an unexpected return value is treated as unavailable, not as success');
  check(assert.equal, await waitFrames(broken, 's', 0), 'frames',
    'zero frames needs no evaluation at all');
}

console.log(`cdp-input-test.mjs: PASS (${checks}/${checks})`);
