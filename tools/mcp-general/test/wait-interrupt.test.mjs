// SPDX-License-Identifier: GPL-3.0-only
// `wait` interruption and the server's loss carry-over, keyed by match_id.
//
// The bridge resets losses_since_last_observe on every successful observe, so
// a delta consumed by a call whose result the client never sees (a cancelled
// wait, a cancelled get_game_state, a call that errors out) exists nowhere
// else. The server keeps it as a carry-over, tagged with the engine's
// match_id (bumped on every map load, only ever increasing within one engine
// process), and folds it into the next READY reply of the SAME match:
//   - same id: merge (sum), whatever order the deltas arrive in;
//   - different id: the higher id wins, the lower one is dropped;
//   - a reply with a higher id drops the carry; a not-ready reply of the same
//     id leaves it pending;
//   - `wait` detects a mid-wait reset by a change of match_id and returns
//     interrupted:true; the new match's first delta becomes the carry. A
//     not-ready snapshot mid-wait also interrupts; the old match's totals
//     stay in the carry under the old id. Cancelled or not, same rule.
//   - every error exit puts back what it had taken or accumulated.
//
// Run: node tools/mcp-general/test/wait-interrupt.test.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { createMcpServer } from '../mcp-server.mjs';
import { parseResult } from './lib/result.mjs';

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
  return parseResult(res);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const z = (u) => ({
  units_lost: u, buildings_lost: 0, units_destroyed: 0,
  buildings_destroyed: 0, units_built: 0, buildings_built: 0,
});
const ready = (match_id, frame, u) => ({ ready: true, match_id, frame, losses_since_last_observe: z(u) });
const notReady = (match_id, frame) => ({ ready: false, reason: 'bound player not found', frame, match_id });

// Start a call, abort it after `abortAfterMs`, then give in-flight work `settleMs` to finish.
async function cancelled(client, name, args, abortAfterMs, settleMs) {
  const ac = new AbortController();
  const p = callTool(client, name, args, { signal: ac.signal }).catch(() => ({}));
  await sleep(abortAfterMs);
  ac.abort();
  await p;
  await sleep(settleMs);
}

// (1) A match reset mid-wait is detected by match_id changing, even when the
// frame moves FORWARD (the old heuristic only caught a backwards frame).
{
  let n = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      n += 1;
      if (n === 1) return ready(1, 3000, 4);
      return ready(2, 3100, 0); // new match, frame happens to be ahead
    },
  };
  const { client } = await connect(control);
  const result = await callTool(client, 'wait', { seconds: 5 });
  assert.equal(result.accepted, false, JSON.stringify(result));
  assert.equal(result.completed, false);
  assert.equal(result.interrupted, true);
  assert.match(result.reason, /match_id changed/);
  assert.equal(result.state, undefined, 'no state built from mixed matches');
  assert.equal(result.waited_game_seconds, 0);
  await client.close();
  console.log('PASS: wait-interrupt (1) — a match_id change mid-wait interrupts the wait, frame direction irrelevant');
}

// (2) A ready:false snapshot mid-wait interrupts the wait.
{
  let n = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      n += 1;
      return n === 1 ? ready(1, 1000, 0) : notReady(1, 1000);
    },
  };
  const { client } = await connect(control);
  const result = await callTool(client, 'wait', { seconds: 5 });
  assert.equal(result.accepted, false);
  assert.equal(result.completed, false);
  assert.equal(result.interrupted, true);
  assert.match(result.reason, /ready/i);
  assert.equal(result.state, undefined);
  assert.equal(result.waited_game_seconds, 0);
  await client.close();
  console.log('PASS: wait-interrupt (2) — a ready:false snapshot mid-wait interrupts the wait');
}

// (3) Cancellation stops polling promptly (abort during the inter-poll sleep
// => no further observe at all), and the consumed losses reach the next reply.
{
  let n = 0;
  let frame = 5000;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      n += 1;
      return ready(1, (frame += 30), 1);
    },
  };
  const { client } = await connect(control);
  const ac = new AbortController();
  const p = callTool(client, 'wait', { seconds: 10 }, { signal: ac.signal }).catch(() => ({}));
  await sleep(100);
  ac.abort();
  const atAbort = n;
  assert.ok(atAbort >= 1, 'baseline observe should have happened before abort');
  await p;
  await sleep(700);
  assert.equal(n, atAbort, `abort landed during the sleep; expected no further observe (${atAbort} -> ${n})`);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(n, atAbort + 1, 'get_game_state issues exactly one more observe');
  assert.equal(state.losses_since_last_observe.units_lost, atAbort + 1, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (3) — cancellation stops polling promptly and carries consumed losses into the next reply');
}

// (4) A carry from a cancelled wait in match 1 is dropped once the reply
// comes from match 2 -- never delivered to the new match.
{
  let match = 1;
  let frame = 3000;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      return match === 1 ? ready(1, (frame += 30), 4) : ready(2, 30, 0);
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  match = 2;
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 0, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (4) — a stale carry is dropped when the next reply has a newer match_id');
}

// (5) The abort lands while the wait's FINAL observe is in flight: its delta
// must still be carried.
{
  let n = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      n += 1;
      if (n === 2) await sleep(300);
      return ready(1, n === 1 ? 1000 : 1300, 1);
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 1 }, 650, 250);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(n, 3);
  assert.equal(state.losses_since_last_observe.units_lost, 3, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (5) — a cancel during the final in-flight observe still carries its delta');
}

// (6) On an in-wait reset, the new match's first snapshot's delta becomes the
// carry; the old match's totals are dropped.
{
  let n = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
      n += 1;
      if (n === 1) return ready(1, 3000, 4);
      if (n === 2) return ready(2, 30, 7);
      return ready(2, 30 + 30 * n, 0);
    },
  };
  const { client } = await connect(control);
  const result = await callTool(client, 'wait', { seconds: 5 });
  assert.equal(result.interrupted, true);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 7, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (6) — an in-wait reset keeps the new match\'s first delta as the carry');
}

// (7) The carry is delivered exactly once.
{
  let frame = 6000;
  const control = {
    send: async (msg) => (msg.op !== 'observe' ? { accepted: true } : ready(1, (frame += 30), 1)),
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  const first = await callTool(client, 'get_game_state', {});
  assert.ok(first.losses_since_last_observe.units_lost > 1);
  const second = await callTool(client, 'get_game_state', {});
  assert.equal(second.losses_since_last_observe.units_lost, 1);
  await client.close();
  console.log('PASS: wait-interrupt (7) — the carry is delivered exactly once');
}

// (8) The carry reaches the next `wait` too.
{
  let frame = 7000;
  const control = {
    send: async (msg) => (msg.op !== 'observe' ? { accepted: true } : ready(1, (frame += 30), 1)),
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  const result = await callTool(client, 'wait', { seconds: 1 });
  // cancelled wait consumed 1 (its baseline); this wait's baseline + one more poll = 2.
  assert.equal(result.state.losses_since_last_observe.units_lost, 3, JSON.stringify(result.state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (8) — the carry reaches the next wait\'s totals');
}

// (9) A carry from match 1, then a cancelled get_game_state in match 2 (5):
// the higher id replaces the match-1 carry.
{
  let phase = 'm1';
  let frame = 3000;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      if (phase === 'm1') return ready(1, (frame += 30), 4);
      if (phase === 'm2-cancel') { await sleep(200); return ready(2, 30, 5); }
      return ready(2, 60, 1);
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  phase = 'm2-cancel';
  await cancelled(client, 'get_game_state', {}, 50, 250);
  phase = 'm2';
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 6, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (9) — a higher match_id carry replaces a lower one');
}

// (10) The abort lands while the RESET snapshot is in flight: the carry is the
// new match's first delta only.
{
  let n = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      n += 1;
      if (n === 1) return ready(1, 3000, 4);
      if (n === 2) { await sleep(300); return ready(2, 30, 7); }
      return ready(2, 30 + 30 * n, 0);
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 650, 250);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 7, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (10) — a cancel during the in-flight reset snapshot keeps only the new match\'s delta');
}

// (11) The abort check right after the readiness loop: a pending carry plus
// the doomed wait's baseline delta both survive.
{
  let call = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      call += 1;
      await sleep(150);
      if (call === 1) return ready(1, 2000, 9);
      if (call === 2) return ready(1, 2000, 1);
      return ready(1, 2000 + 30 * call, 0);
    },
  };
  const { client } = await connect(control, { waitWallCapMs: 0 });
  await cancelled(client, 'get_game_state', {}, 50, 150);
  await cancelled(client, 'wait', { seconds: 5 }, 50, 200);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 10, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (11) — the abort check after the readiness loop preserves a pending carry');
}

// (12) A cancelled get_game_state keeps its own consumed delta in the carry.
{
  let call = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      call += 1;
      if (call === 1) { await sleep(200); return ready(1, 9000, 3); }
      return ready(1, 9000 + 30 * call, 1);
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'get_game_state', {}, 50, 250);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 4, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (12) — a cancelled get_game_state keeps its own consumed delta in the carry');
}

// (13) Finding 1a: two overlapping waits of the SAME match, cancelled in
// reverse order. The second-cancelled one holds the older snapshot; the old
// frame heuristic took that as a reset and replaced the other's losses (5
// instead of 8). Same match_id => merge, in any order.
{
  let frame = 100;
  let n = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      n += 1;
      frame += 30;
      if (n === 1) return ready(1, frame, 5); // W1's baseline
      if (n === 2) return ready(1, frame, 3); // W2's baseline
      return ready(1, frame, 0);
    },
  };
  const { client } = await connect(control);
  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const p1 = callTool(client, 'wait', { seconds: 10 }, { signal: ac1.signal }).catch(() => ({}));
  await sleep(50);
  const p2 = callTool(client, 'wait', { seconds: 10 }, { signal: ac2.signal }).catch(() => ({}));
  await sleep(100);
  ac2.abort(); // the newer wait first
  await p2;
  await sleep(50);
  ac1.abort(); // then the older one
  await p1;
  await sleep(50);
  assert.equal(n, 2, 'both aborts landed during the sleep; only the two baselines were observed');
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 8, `5 + 3 from the two cancelled waits must merge; got ${JSON.stringify(state.losses_since_last_observe)}`);
  await client.close();
  console.log('PASS: wait-interrupt (13) — overlapping waits cancelled in reverse order merge (8, not 5)');
}

// (14) Finding 1b: restart between calls, and the new match has already
// passed the old carry's frame. The stale carry (match 1, frame ~630) must
// not be delivered into match 2 at frame 900.
{
  let match = 1;
  let frame = 600;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      return match === 1 ? ready(1, (frame += 30), 4) : ready(2, 900, 0);
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  match = 2;
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.frame, 900);
  assert.equal(state.losses_since_last_observe.units_lost, 0, `stale match-1 carry delivered into match 2: ${JSON.stringify(state.losses_since_last_observe)}`);
  await client.close();
  console.log('PASS: wait-interrupt (14) — a restart whose new match passes the old frame still drops the stale carry');
}

// (15) Finding 2: a not-ready snapshot mid-wait keeps the old match's totals
// in the carry under the old id, whether or not a cancel landed while that
// observe was in flight. Delivered if the same match resumes, dropped if the
// next ready reply is a newer match.
for (const cancel of [false, true]) {
  for (const resume of ['same', 'new']) {
    let n = 0;
    const control = {
      send: async (msg) => {
        if (msg.op !== 'observe') return { accepted: true };
        n += 1;
        if (n === 1) return ready(1, 1000, 4);
        if (n === 2) { await sleep(300); return notReady(1, 1030); }
        return resume === 'same' ? ready(1, 1100, 1) : ready(2, 1100, 1);
      },
    };
    const { client } = await connect(control);
    if (cancel) {
      await cancelled(client, 'wait', { seconds: 10 }, 650, 250);
    } else {
      const r = await callTool(client, 'wait', { seconds: 10 });
      assert.equal(r.interrupted, true);
    }
    const state = await callTool(client, 'get_game_state', {});
    const want = resume === 'same' ? 5 : 1;
    assert.equal(
      state.losses_since_last_observe.units_lost, want,
      `cancel=${cancel} resume=${resume}: expected ${want}, got ${JSON.stringify(state.losses_since_last_observe)}`,
    );
    await client.close();
  }
}
console.log('PASS: wait-interrupt (15) — a not-ready snapshot mid-wait carries the old totals the same way, cancelled or not');

// (16) Finding 3: a control.send rejection mid-wait (e.g. reply timeout) must
// put back the carry the wait had taken and the deltas it had consumed.
// Cancelled wait carries 2; the next wait takes it, adds its baseline's 3,
// then its next poll rejects; get_game_state's own 1 => 6, not 1.
{
  let n = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      n += 1;
      if (n === 1) return ready(1, 1000, 2);
      if (n === 2) return ready(1, 1030, 3);
      if (n === 3) throw new Error('reply timeout');
      return ready(1, 1100, 1);
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  const res = await client.callTool({ name: 'wait', arguments: { seconds: 10 } });
  assert.equal(res.isError, true, 'the failed poll surfaces as an error');
  assert.match(res.content[0].text, /reply timeout/);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 6, `expected 2 + 3 + 1; got ${JSON.stringify(state.losses_since_last_observe)}`);
  await client.close();
  console.log('PASS: wait-interrupt (16) — a failed poll mid-wait puts back the carry and consumed totals (6, not 1)');
}

// (17) Finding 3, get_game_state: a pending carry survives a get_game_state
// whose observe rejects.
{
  let n = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      n += 1;
      if (n === 1) return ready(1, 1000, 5);
      if (n === 2) throw new Error('reply timeout');
      return ready(1, 1100, 1);
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  const res = await client.callTool({ name: 'get_game_state', arguments: {} });
  assert.equal(res.isError, true);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 6, `expected 5 + 1; got ${JSON.stringify(state.losses_since_last_observe)}`);
  await client.close();
  console.log('PASS: wait-interrupt (17) — a failed get_game_state keeps the pending carry (6, not 1)');
}

// (18) A late cancel of a wait still holding match-1 totals must not displace
// a carry that already belongs to match 2 (lower id is dropped).
{
  let phase = 'm1';
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      if (phase === 'm1') return ready(1, 3000, 4);
      if (phase === 'm2-cancel') { await sleep(100); return ready(2, 30, 5); }
      return ready(2, 60, 1);
    },
  };
  const { client } = await connect(control);
  const ac = new AbortController();
  const pw = callTool(client, 'wait', { seconds: 10 }, { signal: ac.signal }).catch(() => ({}));
  await sleep(50); // W's baseline (match 1) is in; W now sleeps
  phase = 'm2-cancel';
  await cancelled(client, 'get_game_state', {}, 20, 150); // carry = 5 @ match 2
  ac.abort(); // W is still asleep: carries its match-1 totals (4) -- must be dropped
  await pw;
  await sleep(50);
  phase = 'm2';
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 6, `expected 5 + 1; got ${JSON.stringify(state.losses_since_last_observe)}`);
  await client.close();
  console.log('PASS: wait-interrupt (18) — a lower-id carry never displaces a newer match\'s carry');
}

// (19) Older engine, no match_id on any snapshot: the carry is never
// delivered (no way to tell matches apart), and nothing else breaks.
{
  let frame = 5000;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      return { ready: true, frame: (frame += 30), losses_since_last_observe: z(1) };
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 1, JSON.stringify(state.losses_since_last_observe));
  const w = await callTool(client, 'wait', { seconds: 1 });
  assert.equal(w.accepted, true, 'no match_id: no false reset detection');
  assert.equal(w.completed, true);
  await client.close();
  console.log('PASS: wait-interrupt (19) — without match_id the carry is not delivered and wait still works');
}

// (20) Page reload (probe A): the engine restarts but the MCP server does
// not. The bridge seeds match_id from the wall clock, so the reloaded
// engine's first match has a HIGHER id; a carry cancelled before the reload
// must then be dropped, not delivered into the new process's match.
{
  const OLD = 1_800_000_001, NEW = 1_800_000_500;
  let proc = 1;
  let frame = 3000;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      return proc === 1 ? ready(OLD, (frame += 30), 7) : ready(NEW, 90, 0);
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  proc = 2;
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 0, `stale pre-reload carry delivered: ${JSON.stringify(state.losses_since_last_observe)}`);
  await client.close();
  console.log('PASS: wait-interrupt (20) — a carry from before a page reload is dropped by the reloaded engine\'s higher match_id');
}

// (21) Page reload (probe B): the pre-reload carry must not block the new
// process's carries. Old carry 7, new-process cancelled wait 2 => 2.
{
  const OLD = 1_800_000_003, NEW = 1_800_000_100;
  let phase = 'old';
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      if (phase === 'old') return ready(OLD, 5000, 7);
      if (phase === 'new') return ready(NEW, 100, 2);
      return ready(NEW, 130, 0);
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  phase = 'new';
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  phase = 'new2';
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 2, `expected only the new process's 2; got ${JSON.stringify(state.losses_since_last_observe)}`);
  await client.close();
  console.log('PASS: wait-interrupt (21) — after a reload the new process\'s carries replace the old one');
}

// (22) Page reload mid-wait (probe C): the new engine's id is higher, so the
// wait sees a match_id change and is interrupted -- no negative
// waited_game_seconds, no mixed state.
{
  const OLD = 1_800_000_001, NEW = 1_800_000_200;
  let n = 0;
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      n += 1;
      if (n <= 2) return ready(OLD, 3000 + 30 * n, 1);
      return ready(NEW, 60 + 30 * n, 0);
    },
  };
  const { client } = await connect(control);
  const r = await callTool(client, 'wait', { seconds: 2 });
  assert.equal(r.interrupted, true, JSON.stringify(r));
  assert.match(r.reason, /match_id changed/);
  assert.equal(r.state, undefined);
  assert.ok(r.waited_game_seconds >= 0, `waited_game_seconds must not go negative: ${r.waited_game_seconds}`);
  await client.close();
  console.log('PASS: wait-interrupt (22) — a page reload mid-wait is detected as a reset (higher match_id)');
}

// (23) N-1: a cancel before the baseline that lands on a not-ready reply of a
// newer match drops the stale carry, like the uncancelled not-ready path.
{
  let phase = 'm1';
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      if (phase === 'm1') return ready(1, 1000, 4);
      if (phase === 'm2-notready') { await sleep(150); return notReady(2, 10); }
      return ready(1, 1100, 1); // a straggling old-match reply: must not receive the dropped carry
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50); // carry 4 @ match 1
  phase = 'm2-notready';
  await cancelled(client, 'wait', { seconds: 10 }, 50, 200);
  phase = 'late';
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.losses_since_last_observe.units_lost, 1, `the match-1 carry should have been dropped by the match-2 reply; got ${JSON.stringify(state.losses_since_last_observe)}`);
  await client.close();
  console.log('PASS: wait-interrupt (23) — a cancel landing on a newer match\'s not-ready reply drops the stale carry');
}

// (24) The `changes` baseline only moves on a reply the caller actually
// receives: a cancelled `wait` that observed a snapshot with the
// ChinaPowerPlant gone must not become the baseline, so the following
// get_game_state still diffs against the ORIGINAL get_game_state baseline.
{
  let phase = 'baseline';
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      if (phase === 'baseline') {
        return { ready: true, match_id: 7, frame: 1000, losses_since_last_observe: z(0), structures: { ChinaPowerPlant: 1 } };
      }
      // During the wait (and afterward): the Power Plant is gone.
      return { ready: true, match_id: 7, frame: 1060, losses_since_last_observe: z(0), structures: {} };
    },
  };
  const { client } = await connect(control);
  const baseline = await callTool(client, 'get_game_state', {});
  assert.deepEqual(baseline.changes, { first_look: true });

  phase = 'during-wait';
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);

  const after = await callTool(client, 'get_game_state', {});
  assert.deepEqual(
    after.changes,
    { structures_lost: { ChinaPowerPlant: 1 } },
    `the cancelled wait must not move the changes baseline; got ${JSON.stringify(after.changes)}`,
  );
  await client.close();
  console.log('PASS: wait-interrupt (24) — a cancelled wait does not move the changes baseline');
}

process.exit(0);
