// SPDX-License-Identifier: GPL-3.0-or-later
// `wait` interruption, and the guarantee that no casualty report is ever lost.
//
// The engine resets its losses_since_last_observe baseline whenever it
// PROCESSES an observe, whether or not the reply reaches the server (a reply
// that lands after the 10 s control timeout takes its delta with it). So the
// server no longer trusts that field: every delivered losses_since_last_observe
// is derived from the engine's cumulative `losses` counters, as
//   current cumulative - cumulative of the last snapshot DELIVERED to the caller
// (per match_id; the first delivery of a match reports the match's cumulative
// counters). A cancelled, failed, timed-out, refused or not-ready call never
// moves that baseline, so the next delivered reply covers everything.
//
// The mock below behaves like the engine: cumulative counters that grow, and
// its own reset-on-observe delta, which the server must ignore.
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

// A fake engine. Every observe first applies `perObserve` new losses (combat
// happens between looks), then answers like ControlBridge: cumulative `losses`
// plus its own reset-on-observe delta (zeroed on a new match, as on map load).
function engine({ matchId = 1, frame = 1000, perObserve = 1, framesPerObserve = 30 } = {}) {
  const e = { matchId, frame, lost: 0, base: 0, perObserve, framesPerObserve, ready: true, observes: 0 };
  e.observe = () => {
    e.observes += 1;
    e.lost += e.perObserve;
    e.frame += e.framesPerObserve;
    if (!e.ready) return { ready: false, reason: 'bound player not found', frame: e.frame, match_id: e.matchId };
    const delta = e.lost - e.base;
    e.base = e.lost;
    return { ready: true, match_id: e.matchId, frame: e.frame, losses: z(e.lost), losses_since_last_observe: z(delta) };
  };
  e.newMatch = (id, frame = 30) => { e.matchId = id; e.frame = frame; e.lost = 0; e.base = 0; };
  return e;
}
// Control over an engine; `hook(n, reply)` may delay or replace the n-th observe's reply.
const controlFor = (e, hook) => ({
  send: async (msg) => {
    if (msg.op !== 'observe') return { accepted: true, echoOp: msg.op };
    const reply = e.observe();
    return hook ? hook(e.observes, reply) : reply;
  },
});

// Start a call, abort it after `abortAfterMs`, then give in-flight work `settleMs` to finish.
async function cancelled(client, name, args, abortAfterMs, settleMs) {
  const ac = new AbortController();
  const p = callTool(client, name, args, { signal: ac.signal }).catch(() => ({}));
  await sleep(abortAfterMs);
  ac.abort();
  await p;
  await sleep(settleMs);
}
const lostIn = (snap) => snap.losses_since_last_observe.units_lost;

// (1) A match reset mid-wait is detected by match_id changing, even when the
// frame moves FORWARD.
{
  const e = engine({ frame: 3000 });
  const { client } = await connect(controlFor(e, (n, r) => {
    if (n === 1) e.newMatch(2, 3100);
    return r;
  }));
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
  const e = engine();
  const { client } = await connect(controlFor(e, (n, r) => { if (n === 1) e.ready = false; return r; }));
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
// => no further observe), and the next delivered reply covers every loss.
{
  const e = engine({ frame: 5000 });
  const { client } = await connect(controlFor(e));
  const first = await callTool(client, 'get_game_state', {});
  assert.equal(lostIn(first), 1, 'first look of a match reports the match cumulative counters');
  const ac = new AbortController();
  const p = callTool(client, 'wait', { seconds: 10 }, { signal: ac.signal }).catch(() => ({}));
  await sleep(100);
  ac.abort();
  const atAbort = e.observes;
  await p;
  await sleep(700);
  assert.equal(e.observes, atAbort, `abort landed during the sleep; expected no further observe (${atAbort} -> ${e.observes})`);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(e.observes, atAbort + 1, 'get_game_state issues exactly one more observe');
  assert.equal(lostIn(state), e.lost - 1, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (3) — cancellation stops polling promptly; the next reply covers every loss');
}

// (4) Confirmed finding: a delayed observe reply. The engine processed the
// observe (its own delta baseline moved) but the reply never reached the
// caller (reply timeout). The next delivered delta must still include those
// losses -- the engine's own losses_since_last_observe would say 0.
{
  const e = engine({ perObserve: 0 });
  const { client } = await connect(controlFor(e, (n, r) => {
    if (n === 2) throw new Error('control channel: reply timeout (id=2, op=observe)');
    return r;
  }));
  await callTool(client, 'get_game_state', {});             // baseline: 0 lost
  e.perObserve = 2;
  const res = await client.callTool({ name: 'get_game_state', arguments: {} }); // engine: +2, reply lost
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /did not answer within 10 s/);
  e.perObserve = 0;
  const next = await callTool(client, 'get_game_state', {});
  assert.equal(next.losses.units_lost, 2);
  assert.equal(next.losses_since_last_observe.units_lost, 2,
    `the timed-out observe's 2 losses must reach the next reply; got ${JSON.stringify(next.losses_since_last_observe)}`);
  assert.match((await client.callTool({ name: 'get_game_state', arguments: {} })).content[0].text, /nothing new/);
  await client.close();
  console.log('PASS: wait-interrupt (4) — losses consumed by a timed-out observe still reach the next reply');
}

// (5) Same, inside a wait: a poll whose reply times out after the engine
// counted losses. The wait errors; the next reply includes everything.
{
  const e = engine({ perObserve: 3 });
  const { client } = await connect(controlFor(e, (n, r) => {
    if (n === 3) throw new Error('control channel: reply timeout (id=3, op=observe)');
    return r;
  }));
  await callTool(client, 'get_game_state', {});                     // delivers 3
  const res = await client.callTool({ name: 'wait', arguments: { seconds: 10 } });
  assert.equal(res.isError, true, 'the failed poll surfaces as an error');
  assert.match(res.content[0].text, /reply timeout/);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(lostIn(state), e.lost - 3, `expected every loss since the first delivery; got ${JSON.stringify(state.losses_since_last_observe)}`);
  assert.equal(lostIn(state), 9);
  await client.close();
  console.log('PASS: wait-interrupt (5) — a failed poll mid-wait loses nothing');
}

// (6) A reply that arrives only after the caller gave up (the mock resolves
// late while the client already cancelled): not delivered, so not counted as seen.
{
  const e = engine({ perObserve: 0 });
  const { client } = await connect(controlFor(e, async (n, r) => {
    if (n === 2) await sleep(300);
    return r;
  }));
  await callTool(client, 'get_game_state', {});
  e.perObserve = 4;
  await cancelled(client, 'get_game_state', {}, 50, 400);
  e.perObserve = 0;
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(lostIn(state), 4, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (6) — a late reply to a cancelled get_game_state loses nothing');
}

// (7) A cancel landing while the wait's FINAL observe is in flight.
{
  const e = engine({ perObserve: 1 });
  const { client } = await connect(controlFor(e, async (n, r) => {
    if (n === 2) await sleep(300);
    return n === 2 ? { ...r, frame: r.frame + 300 } : r;
  }));
  await cancelled(client, 'wait', { seconds: 1 }, 650, 250);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(e.observes, 3);
  assert.equal(lostIn(state), 3, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (7) — a cancel during the final in-flight observe loses nothing');
}

// (8) Delivered exactly once: the reply after a delivery only has what is new.
{
  const e = engine({ perObserve: 1 });
  const { client } = await connect(controlFor(e));
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  const first = await callTool(client, 'get_game_state', {});
  assert.equal(lostIn(first), 2);
  const second = await callTool(client, 'get_game_state', {});
  assert.equal(lostIn(second), 1);
  await client.close();
  console.log('PASS: wait-interrupt (8) — each loss is delivered exactly once');
}

// (9) A wait's returned delta covers everything since the caller's last
// delivered snapshot, including observes of an earlier cancelled wait.
{
  const e = engine({ perObserve: 1 });
  const { client } = await connect(controlFor(e));
  await callTool(client, 'get_game_state', {});                  // delivers 1
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);     // consumes 1, delivers nothing
  const result = await callTool(client, 'wait', { seconds: 1 }); // baseline + one more poll
  assert.equal(result.completed, true);
  assert.equal(lostIn(result.state), e.lost - 1, JSON.stringify(result.state.losses_since_last_observe));
  assert.equal(lostIn(result.state), 3);
  await client.close();
  console.log('PASS: wait-interrupt (9) — wait\'s delta covers everything since the last delivered snapshot');
}

// (10) Overlapping waits of the same match, cancelled in reverse order: the
// next reply still has both of their losses.
{
  const e = engine({ perObserve: 0 });
  const { client } = await connect(controlFor(e, (n, r) => r));
  await callTool(client, 'get_game_state', {});
  e.perObserve = 4;
  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const p1 = callTool(client, 'wait', { seconds: 10 }, { signal: ac1.signal }).catch(() => ({}));
  await sleep(50);
  const p2 = callTool(client, 'wait', { seconds: 10 }, { signal: ac2.signal }).catch(() => ({}));
  await sleep(100);
  ac2.abort();
  await p2;
  await sleep(50);
  ac1.abort();
  await p1;
  await sleep(50);
  e.perObserve = 0;
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(lostIn(state), 8, `4 + 4 from the two cancelled waits; got ${JSON.stringify(state.losses_since_last_observe)}`);
  await client.close();
  console.log('PASS: wait-interrupt (10) — overlapping cancelled waits lose nothing');
}

// (11) A new match starts from its own counters: nothing from the old match
// leaks in, whether the reset lands between calls or mid-wait.
{
  const e = engine({ perObserve: 4 });
  const { client } = await connect(controlFor(e));
  await callTool(client, 'get_game_state', {});
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);     // 4 more in match 1, undelivered
  e.newMatch(2, 900);
  e.perObserve = 1;
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(state.match_id, 2);
  assert.equal(lostIn(state), 1, `only match 2's own counters; got ${JSON.stringify(state.losses_since_last_observe)}`);
  assert.deepEqual(state.changes, { first_look: true });
  await client.close();
}
{
  const e = engine({ frame: 3000, perObserve: 4 });
  const { client } = await connect(controlFor(e, (n, r) => {
    if (n === 1) { e.newMatch(2, 30); e.perObserve = 7; }
    return r;
  }));
  const result = await callTool(client, 'wait', { seconds: 5 });
  assert.equal(result.interrupted, true);
  e.perObserve = 0;
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(lostIn(state), 7, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (11) — a new match starts from its own counters (between calls and mid-wait)');
}

// (12) Page reload: the engine restarts with a higher, wall-clock match_id;
// the new process's counters start at 0 and are reported as they are.
{
  const e = engine({ matchId: 1_800_000_001, frame: 3000, perObserve: 7 });
  const { client } = await connect(controlFor(e));
  await callTool(client, 'get_game_state', {});
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  e.newMatch(1_800_000_500, 90);
  e.perObserve = 2;
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(lostIn(state), 2, JSON.stringify(state.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (12) — after a page reload the new engine\'s counters are reported on their own');
}

// (13) A page reload mid-wait is detected as a reset (higher match_id): no
// negative waited_game_seconds, no mixed state.
{
  const e = engine({ matchId: 1_800_000_001, frame: 3000 });
  const { client } = await connect(controlFor(e, (n, r) => { if (n === 2) e.newMatch(1_800_000_200, 60); return r; }));
  const r = await callTool(client, 'wait', { seconds: 2 });
  assert.equal(r.interrupted, true, JSON.stringify(r));
  assert.match(r.reason, /match_id changed/);
  assert.equal(r.state, undefined);
  assert.ok(r.waited_game_seconds >= 0, `waited_game_seconds must not go negative: ${r.waited_game_seconds}`);
  await client.close();
  console.log('PASS: wait-interrupt (13) — a page reload mid-wait is detected as a reset');
}

// (14) Not-ready replies never move the baseline: a not-ready get_game_state,
// and a wait interrupted by a not-ready snapshot, cancelled or not. When the
// same match resumes, the next reply has every loss since the last delivery.
for (const cancel of [false, true]) {
  const e = engine({ perObserve: 1 });
  const { client } = await connect(controlFor(e, async (n, r) => {
    if (n === 3) { await sleep(300); return { ready: false, reason: 'bound player not found', frame: r.frame, match_id: 1 }; }
    return r;
  }));
  await callTool(client, 'get_game_state', {});                   // delivers 1
  if (cancel) await cancelled(client, 'wait', { seconds: 10 }, 650, 250);
  else assert.equal((await callTool(client, 'wait', { seconds: 10 })).interrupted, true);
  e.ready = false;
  const nr = await callTool(client, 'get_game_state', {});
  assert.equal(nr.ready, false);
  e.ready = true;
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(lostIn(state), e.lost - 1, `cancel=${cancel}: ${JSON.stringify(state.losses_since_last_observe)}`);
  await client.close();
}
console.log('PASS: wait-interrupt (14) — not-ready replies never move the loss baseline, cancelled or not');

// (15) A stale reply delivered after a newer one of the same match (two
// concurrent calls finishing out of order) never produces a negative delta
// and never re-reports losses already delivered.
{
  const e = engine({ perObserve: 2 });
  const { client } = await connect(controlFor(e, async (n, r) => { if (n === 1) await sleep(200); return r; }));
  const slow = callTool(client, 'get_game_state', {});            // cumulative 2, arrives late
  await sleep(50);
  const fast = await callTool(client, 'get_game_state', {});      // cumulative 4, delivered first
  const late = await slow;
  assert.equal(lostIn(fast), 4);
  assert.equal(lostIn(late), 0, JSON.stringify(late.losses_since_last_observe));
  const next = await callTool(client, 'get_game_state', {});      // cumulative 6
  assert.equal(lostIn(next), 2, JSON.stringify(next.losses_since_last_observe));
  await client.close();
  console.log('PASS: wait-interrupt (15) — an out-of-order stale reply never goes negative or double-reports');
}

// (16) Older engine, no match_id on any snapshot: deltas still come from the
// cumulative counters, and wait works (no false reset detection).
{
  const e = engine({ frame: 5000 });
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      const { match_id, ...r } = e.observe();
      return r;
    },
  };
  const { client } = await connect(control);
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  const state = await callTool(client, 'get_game_state', {});
  assert.equal(lostIn(state), 2, JSON.stringify(state.losses_since_last_observe));
  const w = await callTool(client, 'wait', { seconds: 1 });
  assert.equal(w.accepted, true, 'no match_id: no false reset detection');
  assert.equal(w.completed, true);
  await client.close();
  console.log('PASS: wait-interrupt (16) — without match_id deltas still derive from cumulative counters and wait works');
}

// (17) The `changes` baseline only moves on a reply the caller actually
// receives: a cancelled `wait` that observed a snapshot with the
// ChinaPowerPlant gone must not become the baseline.
{
  let phase = 'baseline';
  const control = {
    send: async (msg) => {
      if (msg.op !== 'observe') return { accepted: true };
      if (phase === 'baseline') {
        return { ready: true, match_id: 7, frame: 1000, losses: z(0), structures: { ChinaPowerPlant: 1 } };
      }
      return { ready: true, match_id: 7, frame: 1060, losses: z(0), structures: {} };
    },
  };
  const { client } = await connect(control);
  const baseline = await callTool(client, 'get_game_state', {});
  assert.deepEqual(baseline.changes, { first_look: true });
  phase = 'during-wait';
  await cancelled(client, 'wait', { seconds: 10 }, 100, 50);
  const after = await callTool(client, 'get_game_state', {});
  assert.deepEqual(after.changes, { structures_lost: { ChinaPowerPlant: 1 } },
    `the cancelled wait must not move the changes baseline; got ${JSON.stringify(after.changes)}`);
  await client.close();
  console.log('PASS: wait-interrupt (17) — a cancelled wait does not move the changes baseline');
}

process.exit(0);
