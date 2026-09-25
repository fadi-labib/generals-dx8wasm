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
  assert.equal(result.waited_game_seconds, 0, 'no time elapsed past the baseline before the reset was seen');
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
  assert.equal(result.waited_game_seconds, 0, 'no time elapsed past the baseline before the reset was seen');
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
  // Round-1 review fix (Important 4): the abort lands during the 500ms sleep
  // between polls (not mid-observe), so no further observe should happen at
  // all -- this must hold exactly, not just "at most one more".
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(
    observeCalls, observeCallsAtAbort,
    `abort landed during the inter-poll sleep; expected no further observe, baseline=${observeCallsAtAbort} total=${observeCalls}`,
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

const z = (u) => ({
  units_lost: u, buildings_lost: 0, units_destroyed: 0,
  buildings_destroyed: 0, units_built: 0, buildings_built: 0,
});

// (4) Round-1 review Important 1 (reviewer's repro A): a wait is cancelled
// while consuming match 1's losses at frame 3000; the match then restarts.
// The next get_game_state, now on the NEW match at frame 30, must NOT see
// the old match's carried-over losses folded in -- they are stale (their
// frame tag is 3000, ahead of the new match's frame 30) and must be dropped.
{
  let match = 1;
  let frame = 3000;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      if (match === 1) return { ready: true, frame: (frame += 30), losses_since_last_observe: z(4) };
      return { ready: true, frame: 30, losses_since_last_observe: z(0) };
    },
  };

  const { client } = await connect(control);
  const ac = new AbortController();
  const waitPromise = callTool(client, 'wait', { seconds: 10 }, { signal: ac.signal }).catch(() => ({}));
  await new Promise((r) => setTimeout(r, 100));
  ac.abort();
  await waitPromise;
  await new Promise((r) => setTimeout(r, 50));

  match = 2; // the match restarted; frame is now behind the cancelled wait's carry
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.frame, 30);
  assert.equal(
    state.losses_since_last_observe.units_lost, 0,
    `stale carry (tagged frame 3000) must be dropped, not folded into the new match's frame-30 reply, got ${JSON.stringify(state.losses_since_last_observe)}`,
  );
  await client.close();
  console.log('PASS: wait-interrupt (4) — a stale carry from a cancelled wait is dropped across a match reset, never delivered to the new match');
}

// (5) Round-1 review Important 2 (reviewer's repro B): the abort lands while
// the FINAL observe of the wait's accumulation loop is still in flight (the
// one that will satisfy the target-frame condition). The old code only
// checked signal.aborted before starting an observe / sleep, never after the
// loop exits on its own condition, so this observe's delta was silently
// lost. It must instead be carried into the next reply.
{
  let n = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      n += 1;
      if (n === 2) await new Promise((r) => setTimeout(r, 300)); // hold observe #2 in flight past t=500..800
      return { ready: true, frame: n === 1 ? 1000 : 1000 + 30 * 10, losses_since_last_observe: z(1) };
    },
  };

  const { client } = await connect(control);
  const ac = new AbortController();
  const waitPromise = callTool(client, 'wait', { seconds: 1 }, { signal: ac.signal }).catch(() => ({}));
  // Timeline: baseline (n=1) resolves immediately; the poll loop then sleeps
  // 500ms before sending observe #2, which itself takes 300ms (resolves
  // ~t=800). Abort at t=650 lands while observe #2 is in flight -- neither
  // before it was sent (that's covered by test 3) nor after it resolved.
  await new Promise((r) => setTimeout(r, 650));
  ac.abort();
  await waitPromise;
  await new Promise((r) => setTimeout(r, 250)); // let observe #2 actually resolve (~t=800) and the abort path run

  const state = await callTool(client, 'get_game_state', {});
  assert.equal(n, 3, 'baseline + the in-flight final observe + get_game_state\'s own observe');
  assert.equal(
    state.losses_since_last_observe.units_lost, 3,
    `the baseline's, the in-flight final observe's, AND get_game_state's own delta (1 each) must all reach this reply; got ${JSON.stringify(state.losses_since_last_observe)}`,
  );
  await client.close();
  console.log('PASS: wait-interrupt (5) — a cancel landing during the wait\'s final in-flight observe still carries its delta forward');
}

// (6) Round-1 review Important 3: on an in-wait reset (frame went backwards),
// the resetting snapshot's own losses_since_last_observe IS the new match's
// first delta (the bridge clears its loss baseline on map load) -- it must
// become the new carry, not be dropped alongside the old match's losses.
{
  let observeCalls = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      observeCalls += 1;
      if (observeCalls === 1) return { ready: true, frame: 3000, losses_since_last_observe: z(4) };
      if (observeCalls === 2) return { ready: true, frame: 30, losses_since_last_observe: z(7) }; // reset; 7 is the NEW match's first delta
      return { ready: true, frame: 30 + 30 * observeCalls, losses_since_last_observe: z(0) };
    },
  };

  const { client } = await connect(control);
  const result = await callTool(client, 'wait', { seconds: 5 });
  assert.equal(result.interrupted, true);
  assert.match(result.reason, /backwards/i);

  const state = await callTool(client, 'get_game_state', {});
  assert.equal(
    state.losses_since_last_observe.units_lost, 7,
    `the reset snapshot's own delta (7, the new match's first) must become the carry, not be dropped with the old match's 4; got ${JSON.stringify(state.losses_since_last_observe)}`,
  );
  await client.close();
  console.log('PASS: wait-interrupt (6) — an in-wait reset keeps the new match\'s first delta as the carry instead of dropping it');
}

// (7) Carry delivered exactly once: a SECOND get_game_state after the one
// that received the carry must show only its own delta, not the carry again.
{
  let frame = 6000;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      frame += 30;
      return { ready: true, frame, losses_since_last_observe: z(1) };
    },
  };

  const { client } = await connect(control);
  const ac = new AbortController();
  const waitPromise = callTool(client, 'wait', { seconds: 10 }, { signal: ac.signal }).catch(() => ({}));
  await new Promise((r) => setTimeout(r, 100));
  ac.abort();
  await waitPromise;
  await new Promise((r) => setTimeout(r, 50));

  const first = await callTool(client, 'get_game_state', {});
  assert.ok(first.losses_since_last_observe.units_lost > 1, 'first reply after cancel includes the carry plus its own delta');
  const second = await callTool(client, 'get_game_state', {});
  assert.equal(second.losses_since_last_observe.units_lost, 1, 'second reply gets only its own delta -- the carry was consumed once');
  await client.close();
  console.log('PASS: wait-interrupt (7) — the carry is delivered exactly once');
}

// (8) The carry also reaches the next `wait`, not just get_game_state.
{
  let frame = 7000;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      frame += 30;
      return { ready: true, frame, losses_since_last_observe: z(1) };
    },
  };

  const { client } = await connect(control);
  const ac = new AbortController();
  const waitPromise = callTool(client, 'wait', { seconds: 10 }, { signal: ac.signal }).catch(() => ({}));
  await new Promise((r) => setTimeout(r, 100));
  ac.abort();
  await waitPromise;
  await new Promise((r) => setTimeout(r, 50));

  const result = await callTool(client, 'wait', { seconds: 1 });
  assert.ok(
    result.state.losses_since_last_observe.units_lost > 1,
    `next wait's totals should include the carried-over losses from the cancelled wait, got ${JSON.stringify(result.state.losses_since_last_observe)}`,
  );
  await client.close();
  console.log('PASS: wait-interrupt (8) — the carry reaches the next wait\'s totals too');
}

// (9) Round-2 review Minor 1 (reviewer's repro A): a wait is cancelled in
// match 1, leaving a carry tagged with match 1's frame (3030). The match
// resets; a get_game_state is cancelled in match 2 at frame 30 with its own
// delta (5) -- addCarry must REPLACE the stale match-1 carry with this one
// (frame 30 < 3030), not merge them under Math.max's frame (which would tag
// the combined total 3030, past match 2's actual frame, and drop it later).
{
  let phase = 'match1';
  let frame = 3000;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      if (phase === 'match1') { frame += 30; return { ready: true, frame, losses_since_last_observe: z(4) }; }
      if (phase === 'match2-cancel') {
        await new Promise((r) => setTimeout(r, 200)); // hold this observe in flight
        return { ready: true, frame: 30, losses_since_last_observe: z(5) };
      }
      return { ready: true, frame: 60, losses_since_last_observe: z(1) }; // match2-final
    },
  };

  const { client } = await connect(control);

  // Match 1: cancel a wait, leaving carryLosses = {units_lost:4, frame:3030}.
  let ac = new AbortController();
  let p = callTool(client, 'wait', { seconds: 10 }, { signal: ac.signal }).catch(() => ({}));
  await new Promise((r) => setTimeout(r, 100));
  ac.abort();
  await p;
  await new Promise((r) => setTimeout(r, 50));

  // Match resets; a cancelled get_game_state consumes match 2's first delta (5, frame 30).
  phase = 'match2-cancel';
  ac = new AbortController();
  p = callTool(client, 'get_game_state', {}, { signal: ac.signal }).catch(() => ({}));
  await new Promise((r) => setTimeout(r, 50));
  ac.abort();
  await p;
  await new Promise((r) => setTimeout(r, 250));

  phase = 'match2-final';
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.frame, 60);
  assert.equal(
    state.losses_since_last_observe.units_lost, 6,
    `expected 6 = 5 (match 2's carried delta) + 1 (this call's own); the match-1 carry must have been replaced, not merged, got ${JSON.stringify(state.losses_since_last_observe)}`,
  );
  await client.close();
  console.log('PASS: wait-interrupt (9) — addCarry replaces (not merges) a carry across a match reset');
}

// (10) Round-2 review Minor 2 (reviewer's repro B): the abort lands while the
// RESET snapshot itself (frame went backwards) is in flight, inside the
// accumulation loop. That snapshot's own delta is the new match's first
// delta (bridge clears its baseline on reset) and must become the carry on
// its own -- the old match's totalLosses (4) must NOT be carried alongside it.
{
  let n = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      n += 1;
      if (n === 1) return { ready: true, frame: 3000, losses_since_last_observe: z(4) };
      if (n === 2) {
        await new Promise((r) => setTimeout(r, 300)); // hold the reset snapshot in flight
        return { ready: true, frame: 30, losses_since_last_observe: z(7) };
      }
      return { ready: true, frame: 30 + 30 * n, losses_since_last_observe: z(0) };
    },
  };

  const { client } = await connect(control);
  const ac = new AbortController();
  const waitPromise = callTool(client, 'wait', { seconds: 10 }, { signal: ac.signal }).catch(() => ({}));
  // Timeline: baseline (n=1) resolves immediately; the loop sleeps 500ms, then
  // sends observe #2 (the reset snapshot), which itself takes 300ms (resolves
  // ~t=800). Abort at t=650 lands while it's in flight.
  await new Promise((r) => setTimeout(r, 650));
  ac.abort();
  await waitPromise;
  await new Promise((r) => setTimeout(r, 250));

  const state = await callTool(client, 'get_game_state', {});
  assert.equal(
    state.losses_since_last_observe.units_lost, 7,
    `the reset snapshot's own delta (7, the new match's first) must become the carry -- not the old match's 4 -- even when the abort landed while it was in flight; got ${JSON.stringify(state.losses_since_last_observe)}`,
  );
  await client.close();
  console.log('PASS: wait-interrupt (10) — a cancel landing while the reset snapshot is in flight keeps the new match\'s first delta, not the old one');
}

// (11) Round-2 review untested path: the abort check right after the
// readiness (not-ready-polling) loop. Seed a valid pending carry, then cancel
// a `wait` whose baseline observe is in flight when the abort lands and whose
// accumulation loop runs zero iterations (waitWallCapMs:0) -- so without this
// check, the code would fall through, destructively consume the seeded carry
// into a reply that then gets silently discarded (the SDK drops a cancelled
// request's result), losing it for good.
{
  let call = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      call += 1;
      await new Promise((r) => setTimeout(r, 150)); // give the matching cancel time to land first
      if (call === 1) return { ready: true, frame: 2000, losses_since_last_observe: z(9) }; // seed
      if (call === 2) return { ready: true, frame: 2000, losses_since_last_observe: z(1) }; // doomed wait's baseline
      return { ready: true, frame: 2000 + 30 * call, losses_since_last_observe: z(0) };
    },
  };

  const { client } = await connect(control, { waitWallCapMs: 0 });

  // Seed: a cancelled get_game_state leaves carryLosses = {units_lost:9, frame:2000}.
  let ac = new AbortController();
  let p = callTool(client, 'get_game_state', {}, { signal: ac.signal }).catch(() => ({}));
  await new Promise((r) => setTimeout(r, 50));
  ac.abort();
  await p;
  await new Promise((r) => setTimeout(r, 150));

  // The doomed wait: cancel lands while its baseline observe is in flight.
  ac = new AbortController();
  p = callTool(client, 'wait', { seconds: 5 }, { signal: ac.signal }).catch(() => ({}));
  await new Promise((r) => setTimeout(r, 50));
  ac.abort();
  await p;
  await new Promise((r) => setTimeout(r, 200));

  const state = await callTool(client, 'get_game_state', {});
  assert.equal(
    state.losses_since_last_observe.units_lost, 10,
    `the seeded carry (9) plus the doomed wait's own baseline delta (1) must survive into the next reply; got ${JSON.stringify(state.losses_since_last_observe)}`,
  );
  await client.close();
  console.log('PASS: wait-interrupt (11) — the abort check right after the readiness loop preserves a pending carry instead of consuming-then-discarding it');
}

// (12) Round-2 review untested path: get_game_state's own `signal?.aborted`
// put-back branch. A get_game_state call is cancelled while its own observe
// is in flight; its consumed delta must be preserved into the carry (not
// silently dropped) and reach the next reply.
{
  let call = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      call += 1;
      if (call === 1) {
        await new Promise((r) => setTimeout(r, 200)); // hold this observe in flight
        return { ready: true, frame: 9000, losses_since_last_observe: z(3) };
      }
      return { ready: true, frame: 9000 + 30 * call, losses_since_last_observe: z(1) };
    },
  };

  const { client } = await connect(control);
  const ac = new AbortController();
  const p = callTool(client, 'get_game_state', {}, { signal: ac.signal }).catch(() => ({}));
  await new Promise((r) => setTimeout(r, 50));
  ac.abort();
  await p;
  await new Promise((r) => setTimeout(r, 250));

  const state = await callTool(client, 'get_game_state', {});
  assert.equal(
    state.losses_since_last_observe.units_lost, 4,
    `the cancelled get_game_state's own delta (3) must be preserved into the carry and reach this reply (plus its own 1); got ${JSON.stringify(state.losses_since_last_observe)}`,
  );
  await client.close();
  console.log('PASS: wait-interrupt (12) — get_game_state\'s abort check preserves its own consumed delta into the carry');
}

process.exit(0);
