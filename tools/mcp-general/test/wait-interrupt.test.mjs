// SPDX-License-Identifier: GPL-3.0-only
// Bug fixes for `wait`:
//   1) After the baseline observe, `wait` never re-checked readiness or frame
//      direction, so a match reset mid-wait (frame goes backwards, or the
//      game stops being ready) got silently folded into the reply as if it
//      were the same match. Fix: detect both conditions and return
//      {accepted:false, completed:false, interrupted:true, reason, ...}
//      instead of a `state` built from mixed matches. Losses accumulated
//      before the reset belong to the OLD match; they are dropped (not
//      attached to anything, not carried forward) -- see mcp-server.mjs.
//   2) A cancelled wait (client sends notifications/cancelled) ignored
//      `extra.signal` and kept polling observe, silently discarding the
//      losses each of those extra observes consumed (the bridge resets its
//      delta on every observe). Fix: dispatch() takes an AbortSignal, checks
//      it before every observe and makes the inter-poll sleep abortable; any
//      losses consumed by a cancelled wait are held in a server-level
//      carry-over and delivered in the next reply that carries a snapshot
//      (next wait's totals, or next get_game_state's
//      losses_since_last_observe), then cleared.
//
// Run: node tools/mcp-general/test/wait-interrupt.test.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { createMcpServer } from '../mcp-server.mjs';

async function connect(control, extra = {}) {
  const server = createMcpServer({ control, ...extra });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'wait-interrupt-test', version: '0.0.0' }, { capabilities: {} });
  await client.connect(clientTransport);
  return { server, client };
}

async function callTool(client, name, args, options) {
  const res = await client.callTool({ name, arguments: args }, undefined, options);
  assert.ok(!res.isError, `${name} returned isError: ${JSON.stringify(res)}`);
  return JSON.parse(res.content[0].text);
}

// (1) Frame goes backwards mid-wait: the baseline is frame 3000 (units_lost:4
// on the baseline snapshot itself), then the match resets and frame 30
// arrives. `wait` must stop, report interrupted:true with a reset reason, and
// must NOT build a `state` that mixes the old match's losses with the new
// match's frame.
{
  let observeCalls = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      observeCalls += 1;
      if (observeCalls === 1) {
        return {
          ready: true, frame: 3000,
          losses_since_last_observe: {
            units_lost: 4, buildings_lost: 0, units_destroyed: 0,
            buildings_destroyed: 0, units_built: 0, buildings_built: 0,
          },
        };
      }
      // Match reset: frame goes backwards.
      return { ready: true, frame: 30, losses_since_last_observe: {
        units_lost: 0, buildings_lost: 0, units_destroyed: 0,
        buildings_destroyed: 0, units_built: 0, buildings_built: 0,
      } };
    },
  };

  const { client } = await connect(control);
  const result = await callTool(client, 'wait', { seconds: 5 });
  assert.equal(result.accepted, false, `expected accepted:false, got ${JSON.stringify(result)}`);
  assert.equal(result.completed, false);
  assert.equal(result.interrupted, true);
  assert.match(result.reason, /reset/i);
  assert.match(result.reason, /backwards/i);
  assert.equal(result.state, undefined, 'no state built from mixed matches');
  await client.close();
  console.log('PASS: wait-interrupt (1) — frame going backwards mid-wait stops the wait, no mixed-match state');
}

// (2) A ready:false snapshot mid-wait (the match stopped, e.g. between
// matches) must also interrupt the wait rather than being treated as the
// final state.
{
  let observeCalls = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      observeCalls += 1;
      if (observeCalls === 1) return { ready: true, frame: 1000 };
      return { ready: false, reason: 'bound player not found', frame: 1000 };
    },
  };

  const { client } = await connect(control);
  const result = await callTool(client, 'wait', { seconds: 5 });
  assert.equal(result.accepted, false, `expected accepted:false, got ${JSON.stringify(result)}`);
  assert.equal(result.completed, false);
  assert.equal(result.interrupted, true);
  assert.match(result.reason, /ready/i);
  assert.equal(result.state, undefined);
  await client.close();
  console.log('PASS: wait-interrupt (2) — a ready:false snapshot mid-wait interrupts the wait');
}

// (3) Cancellation: the client cancels a wait mid-poll. The mock must receive
// no further observe calls shortly after abort (at most one already in
// flight), and the losses the cancelled wait already consumed must show up
// in the NEXT get_game_state reply's losses_since_last_observe.
{
  let observeCalls = 0;
  let frame = 5000;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      observeCalls += 1;
      frame += 30;
      return {
        ready: true, frame,
        losses_since_last_observe: {
          units_lost: 1, buildings_lost: 0, units_destroyed: 0,
          buildings_destroyed: 0, units_built: 0, buildings_built: 0,
        },
      };
    },
  };

  const { client } = await connect(control);
  const ac = new AbortController();
  const waitPromise = callTool(client, 'wait', { seconds: 10 }, { signal: ac.signal })
    .catch((e) => ({ cancelled: true, error: e }));

  // Let the baseline observe happen, then abort while the loop is asleep
  // between polls (the poll interval is 500ms).
  await new Promise((r) => setTimeout(r, 100));
  ac.abort();
  const observeCallsAtAbort = observeCalls;
  assert.ok(observeCallsAtAbort >= 1, 'baseline observe should have happened before abort');

  await waitPromise;
  // Give the loop a moment to notice the abort and NOT issue another observe.
  await new Promise((r) => setTimeout(r, 700));
  assert.ok(
    observeCalls <= observeCallsAtAbort + 1,
    `expected at most one more observe in flight after abort, baseline=${observeCallsAtAbort} total=${observeCalls}`,
  );
  const stoppedAt = observeCalls;

  // The cancelled wait's consumed losses (units_lost: 1 per observe call)
  // must reach the next get_game_state reply, not vanish.
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(observeCalls, stoppedAt + 1, 'get_game_state issues exactly one more observe');
  assert.equal(
    state.losses_since_last_observe.units_lost,
    stoppedAt + 1,
    `carried-over losses from the cancelled wait (${stoppedAt}) plus this observe's own delta (1) should total ${stoppedAt + 1}, got ${JSON.stringify(state.losses_since_last_observe)}`,
  );

  await client.close();
  console.log('PASS: wait-interrupt (3) — cancellation stops polling promptly and carries consumed losses into the next reply');
}

process.exit(0);
