// SPDX-License-Identifier: GPL-3.0-only
// Task 10 fix round 1 — `wait` must tolerate observe replies that have no
// frame at all (the engine's `{ready:false, reason:'bound player not found'}`
// shape), rather than computing NaN game seconds from `undefined - undefined`.
//
// Run: node tools/mcp-general/test/wait-not-ready.test.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { createMcpServer } from '../mcp-server.mjs';

async function callWait(control, seconds, extra = {}) {
  const server = createMcpServer({ control, ...extra });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'wait-not-ready-test', version: '0.0.0' }, { capabilities: {} });
  await client.connect(clientTransport);
  const res = await client.callTool({ name: 'wait', arguments: { seconds } });
  assert.ok(!res.isError, `wait returned isError: ${JSON.stringify(res)}`);
  const parsed = JSON.parse(res.content[0].text);
  await client.close();
  return parsed;
}

// (a) The first two observes come back not-ready (no frame, no loss delta —
// exactly the engine's "bound player not found" shape); real frames follow.
// wait must: skip those two while looking for a finite frame, start counting
// from the first finite frame it sees, and not let the frameless replies
// pollute the loss sum (they carry no losses_since_last_observe to sum).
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
  assert.ok(Number.isFinite(result.waited_game_seconds), `waited_game_seconds should be finite, got ${result.waited_game_seconds}`);
  assert.ok(result.waited_game_seconds >= 2, `waited ${result.waited_game_seconds} game s, wanted >= 2`);
  // Only the ready:true observes (from call 3 onward) ever carried a loss
  // delta; the frameless replies must not have been summed in (e.g. as NaN
  // or by throwing on a missing losses_since_last_observe).
  const realObserves = observeCalls - 2;
  assert.equal(
    result.state.losses_since_last_observe.units_lost,
    realObserves,
    'the frameless not-ready replies must be skipped, not summed',
  );
  console.log('PASS: wait-not-ready (a) — skips frameless observes, counts from the first finite frame');
}

// (b) Finding C: the wall cap is now injectable (waitWallCapMs), so a mock that
// never reports a finite frame can be exercised in a fast unit test with a tiny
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
  assert.equal(result.reason, 'game not ready (no frame reported)');
  assert.ok(Number.isFinite(result.wall_seconds), 'wall_seconds should be finite');
  assert.ok(elapsedMs < 5000, `should give up near the tiny cap, took ${elapsedMs}ms`);
  console.log('PASS: wait-not-ready (b) — gives up at the (injectable) wall cap when no frame ever arrives');
}

// (c) Finding C: when the cap stops a wait short of the requested game seconds
// (but AFTER a real frame was seen), the reply must say so via capped:true, and
// frame must also be echoed at the top level (backward compat with pre-fix
// clients that read `frame` directly instead of `state.frame`).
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
  assert.equal(result.capped, true, 'capped:true expected when the wall cap cuts the wait short');
  assert.ok(Number.isFinite(result.frame), 'frame should be echoed at the top level');
  assert.equal(result.frame, result.state.frame, 'top-level frame must mirror state.frame');
  assert.ok(result.waited_game_seconds < 30, 'should not have reached the requested game seconds');
  console.log('PASS: wait-not-ready (c) — capped:true + top-level frame when the cap cuts a wait short');
}

process.exit(0);
