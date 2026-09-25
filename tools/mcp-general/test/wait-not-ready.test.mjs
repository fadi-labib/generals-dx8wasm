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

async function callWait(control, seconds) {
  const server = createMcpServer({ control });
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

// (b) A mock that never reports a finite frame would need the wall cap
// (120 s) to elapse before wait gives up — there is no way to exercise that
// path in a fast unit test without an injectable cap, which this task did
// not add. Skipped here; see the report for why.

process.exit(0);
