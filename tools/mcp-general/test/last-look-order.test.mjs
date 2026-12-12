// SPDX-License-Identifier: GPL-3.0-or-later
//
// Order-safety for `deliver()`'s "since last look" baseline (mcp-server.mjs
// `lastLook`). Two concurrent tool calls can have their `control.send`
// replies land out of order (an older/lower-frame observe answered after a
// newer one). Before this fix, `deliver()` set `lastLook = raw`
// unconditionally for whichever reply arrived LAST, so a stale reply
// rewound the baseline and the next delivered snapshot re-reported a
// building that was already reported lost.
//
// This test drives that exact race with a controllable mock control channel
// (each observe's reply is released on demand, in whatever order the test
// picks) through a real MCP client, so it exercises createMcpServer's actual
// dispatch/deliver path, not a reimplementation of it.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { createMcpServer } from '../mcp-server.mjs';
import { parseResult } from './lib/result.mjs';

// A queue of pending {resolve} for each observe send, released explicitly by
// the test so it can pick the resolution order.
const pending = [];
const control = {
  send: async (msg) => new Promise((resolve) => { pending.push({ msg, resolve }); }),
};

function snapshot({ frame, structures }) {
  return {
    ready: true, match_id: 1, frame, match: 'ongoing',
    self: { faction: 'China', cash: 1000, power: { surplus: 5 } },
    army: { total: 1, by_type: {} },
    structures, build_plan: [], production: [],
    losses: { units_lost: 0, buildings_lost: 0, units_destroyed: 0, buildings_destroyed: 0, units_built: 0, buildings_built: 0 },
    enemy: { players: [] },
  };
}

const server = createMcpServer({ control });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await server.connect(serverTransport);
const client = new Client({ name: 'last-look-order-test', version: '0.0.0' }, { capabilities: {} });
await client.connect(clientTransport);

// Call A: get_game_state, frame 1000, has ChinaPowerPlant. Its reply is
// released LAST (after B), simulating a slow/stale reply.
const callA = client.callTool({ name: 'get_game_state', arguments: {} });
// Wait a tick so A's send() has definitely been queued before B's.
await new Promise((r) => setImmediate(r));
assert.equal(pending.length, 1, 'call A should have queued its observe');

// Call B: a second get_game_state, frame 2000, ChinaPowerPlant already gone
// (destroyed). Its reply is released FIRST (arrives before A's).
const callB = client.callTool({ name: 'get_game_state', arguments: {} });
await new Promise((r) => setImmediate(r));
assert.equal(pending.length, 2, 'call B should have queued its observe');

// Release B first (the newer snapshot), then A (the stale one).
pending[1].resolve(snapshot({ frame: 2000, structures: {} }));
const resB = parseResult(await callB);
assert.equal(resB.changes.first_look, true, 'B is the first delivered snapshot of the match');

pending[0].resolve(snapshot({ frame: 1000, structures: { ChinaPowerPlant: 1 } }));
const resA = parseResult(await callA);

// The stale reply (older frame, same match) must not report ChinaPowerPlant
// as newly appeared, and it must not become the new baseline.
assert.ok(!resA.changes.structures_started, 'a stale reply must not read as a structure appearing');
assert.equal(resA.changes.stale, true, 'a stale reply is flagged, not diffed against the newer baseline');

// The NEXT delivered snapshot (frame 3000, still no ChinaPowerPlant) must
// not re-report it as lost -- it was already reported lost when B was
// delivered. Before the fix, A's delivery rewound lastLook to frame 1000
// (WITH ChinaPowerPlant), so this call would incorrectly report it lost
// again.
const callC = client.callTool({ name: 'get_game_state', arguments: {} });
await new Promise((r) => setImmediate(r));
pending[2].resolve(snapshot({ frame: 3000, structures: {} }));
const resC = parseResult(await callC);
assert.ok(!resC.changes.structures_lost, 'a building already reported lost must not be re-reported after a stale reply');

console.log('PASS: last-look-order.test.mjs');
