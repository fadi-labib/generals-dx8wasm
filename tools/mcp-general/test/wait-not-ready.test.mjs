// SPDX-License-Identifier: GPL-3.0-only
// Task 10 fix round 1 (a-c) — `wait` must tolerate observe replies that have
// no frame at all (the engine's `{ready:false, reason:'bound player not
// found'}` shape), rather than computing NaN game seconds from `undefined -
// undefined`.
//
// Task 1 follow-up (d-f) — `wait` must also tolerate observe replies that DO
// carry a finite frame while `ready:false` (the real bridge shape:
// ControlBridge.cpp:757/764 send a frame on every reply, ready or not), must
// treat the first ready snapshot as a baseline (its losses happened before
// the wait started, so they must not be summed in), and must say via
// `completed` whether the requested game seconds actually elapsed, instead of
// the old optional `capped` flag.
//
// Run: node tools/mcp-general/test/wait-not-ready.test.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { createMcpServer } from '../mcp-server.mjs';
import { parseResult } from './lib/result.mjs';

async function callWait(control, seconds, extra = {}) {
  const server = createMcpServer({ control, ...extra });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'wait-not-ready-test', version: '0.0.0' }, { capabilities: {} });
  await client.connect(clientTransport);
  const res = await client.callTool({ name: 'wait', arguments: { seconds } });
  assert.ok(!res.isError, `wait returned isError: ${JSON.stringify(res)}`);
  const parsed = parseResult(res);
  await client.close();
  return parsed;
}

// (a) The first two observes come back not-ready (no frame, no loss delta —
// exactly the engine's "bound player not found" shape); real frames follow.
// wait must: skip those two while looking for a ready snapshot, start
// counting from the first ready snapshot it sees (the clock baseline; its
// delta IS summed in, see (f)), and not let the frameless replies pollute the
// loss sum (they carry no losses_since_last_observe to sum).
{
  let frame = 1000;
  let observeCalls = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      observeCalls += 1;
      if (observeCalls <= 2) return { ready: false, reason: 'bound player not found' };
      return {
        ready: true,
        frame: (frame += 30),
        losses_since_last_observe: {
          units_lost: 1, buildings_lost: 0, units_destroyed: 0,
          buildings_destroyed: 0, units_built: 0, buildings_built: 0,
        },
      };
    },
  };

  const result = await callWait(control, 2);
  assert.equal(result.accepted, true);
  assert.equal(result.completed, true);
  assert.ok(Number.isFinite(result.waited_game_seconds), `waited_game_seconds should be finite, got ${result.waited_game_seconds}`);
  assert.ok(result.waited_game_seconds >= 2, `waited ${result.waited_game_seconds} game s, wanted >= 2`);
  // Every ready observe (call 3 onward, the baseline included) contributes its
  // delta; the two frameless replies contribute nothing.
  const readyObserves = observeCalls - 2;
  assert.equal(
    result.state.losses_since_last_observe.units_lost,
    readyObserves,
    'the frameless not-ready replies must be excluded from the sum; every ready snapshot, the baseline included, counts',
  );
  console.log('PASS: wait-not-ready (a) — skips frameless observes, counts from the first ready snapshot, baseline delta included');
}

// (b) Finding C: the wall cap is now injectable (waitWallCapMs), so a mock that
// never reports a ready snapshot can be exercised in a fast unit test with a tiny
// cap instead of waiting out the real 50s default.
{
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      return { ready: false, reason: 'bound player not found' };
    },
  };

  const t0 = Date.now();
  const result = await callWait(control, 2, { waitWallCapMs: 200 });
  const elapsedMs = Date.now() - t0;
  assert.equal(result.accepted, false);
  assert.equal(result.completed, false);
  assert.equal(result.reason, 'game not ready (bridge player not bound)');
  assert.ok(Number.isFinite(result.wall_seconds), 'wall_seconds should be finite');
  assert.ok(elapsedMs < 5000, `should give up near the tiny cap, took ${elapsedMs}ms`);
  console.log('PASS: wait-not-ready (b) — gives up at the (injectable) wall cap when no ready snapshot ever arrives');
}

// (c) Finding C: when the cap stops a wait short of the requested game seconds
// (but AFTER a ready snapshot was seen), the reply must say so via
// completed:false (no capped key at all), and frame must also be echoed at
// the top level (backward compat with clients that read `frame` directly
// instead of `state.frame`).
{
  let frame = 2000;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      return { ready: true, frame: (frame += 5) }; // advances far slower than real time
    },
  };

  const result = await callWait(control, 30, { waitWallCapMs: 200 });
  assert.equal(result.accepted, true);
  assert.equal(result.completed, false, 'completed:false expected when the wall cap cuts the wait short');
  assert.equal(result.capped, undefined, 'capped is removed; completed:false replaces it');
  assert.ok(Number.isFinite(result.frame), 'frame should be echoed at the top level');
  assert.equal(result.frame, result.state.frame, 'top-level frame must mirror state.frame');
  assert.ok(result.waited_game_seconds < 30, 'should not have reached the requested game seconds');
  console.log('PASS: wait-not-ready (c) — completed:false (no capped) + top-level frame when the cap cuts a wait short');
}

// (d) The real bridge shape (ControlBridge.cpp:757/764): ready:false replies
// carry a frame too, not just ready:true ones. The old "finite frame" loop
// condition would have latched onto one of these and started counting from
// an unready snapshot. The fix must require ready===true AND a finite frame
// before it starts the clock, and the frames counted must start from the
// first snapshot that satisfies both.
{
  let frame = 999; // the finite frame the not-ready replies bring; ready ones start at 1000
  let observeCalls = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      observeCalls += 1;
      if (observeCalls <= 2) return { ready: false, reason: 'bridge player not bound yet', frame: 100 };
      return { ready: true, frame: (frame += 30) };
    },
  };

  const result = await callWait(control, 2);
  assert.equal(result.accepted, true);
  assert.equal(result.completed, true);
  assert.ok(result.waited_game_seconds >= 2, `waited ${result.waited_game_seconds} game s, wanted >= 2`);
  // The first ready snapshot lands at frame 1029 (999 + 30); the count must
  // start there, not from the not-ready replies' frame:100.
  assert.equal(result.waited_game_seconds, (result.frame - 1029) / 30);
  console.log('PASS: wait-not-ready (d) — a finite frame on a ready:false reply does not start the clock');
}

// (e) Every snapshot reports ready:false, but each one carries a finite frame
// (the real bridge shape). wait must never mistake that for readiness: it
// must give up at the wall cap with accepted:false, completed:false, and a
// reason that says the game is not ready because the player is not bound.
{
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      return { ready: false, reason: 'bridge player not bound yet', frame: 100 };
    },
  };

  const result = await callWait(control, 2, { waitWallCapMs: 200 });
  assert.equal(result.accepted, false);
  assert.equal(result.completed, false);
  assert.match(result.reason, /not bound/);
  console.log('PASS: wait-not-ready (e) — a finite frame on every ready:false reply never starts the clock');
}

// (f) Baseline: the first ready snapshot's losses_since_last_observe covers the
// interval since the PREVIOUS observe the caller saw (the bridge resets its
// delta on every observe, including this internal one). Dropping it would make
// those losses vanish from every reply, breaking "the deltas sum to the
// cumulative counters" at the MCP layer. So the baseline delta IS included;
// every later internal observe's delta is added on top.
{
  let frame = 3000;
  let readyObserveCalls = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      readyObserveCalls += 1;
      const units_lost = readyObserveCalls === 1 ? 5 : 1; // baseline carries the pre-wait delta
      return {
        ready: true,
        frame: (frame += 30),
        losses_since_last_observe: {
          units_lost, buildings_lost: 0, units_destroyed: 0,
          buildings_destroyed: 0, units_built: 0, buildings_built: 0,
        },
      };
    },
  };

  const result = await callWait(control, 2);
  assert.equal(result.completed, true);
  const laterObserves = readyObserveCalls - 1;
  assert.equal(
    result.state.losses_since_last_observe.units_lost,
    5 + laterObserves,
    'the baseline snapshot\'s delta (5) must be included, plus every later observe\'s delta (1 each)',
  );
  console.log('PASS: wait-not-ready (f) — the baseline snapshot\'s delta is included in the total');
}

// (g) Finding 5: a capped wait whose inner accumulation loop runs zero
// iterations (the wall cap is already exhausted right after the baseline
// ready snapshot) must still report all six losses_since_last_observe keys
// as 0, not an empty object — §5 promises all six keys on every reply.
{
  let frame = 4000;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      return { ready: true, frame: (frame += 30) }; // no losses_since_last_observe at all
    },
  };

  const result = await callWait(control, 2, { waitWallCapMs: 0 });
  assert.equal(result.accepted, true);
  assert.equal(result.completed, false, 'the wall cap is already exhausted after the baseline, so 0 game seconds elapsed');
  const sixKeys = [
    'units_lost', 'buildings_lost', 'units_destroyed',
    'buildings_destroyed', 'units_built', 'buildings_built',
  ];
  for (const k of sixKeys) {
    assert.equal(
      result.state.losses_since_last_observe[k], 0,
      `losses_since_last_observe.${k} should be zero-filled on a zero-iteration wait, got ${JSON.stringify(result.state.losses_since_last_observe)}`,
    );
  }
  console.log('PASS: wait-not-ready (g) — a capped/zero-iteration wait still returns all six loss keys as 0');
}

process.exit(0);
