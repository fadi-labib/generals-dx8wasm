// SPDX-License-Identifier: GPL-3.0-or-later
// Bug: the engine can answer a failed op with `{"accepted":false,"reason":
// "exception in bridge op"}` (no `ready` field; ControlBridge.cpp ~787).
// Before the fix, list_regions passed that reply through unchanged and
// renderReport threw reading `result.regions.length`; renderReport runs
// outside dispatch()'s try/catch, so the whole call became a JSON-RPC
// internal error instead of a tool result. This drives that exact reply
// through a real MCP client/server pair (no game/browser needed) and
// asserts the call still returns a normal two-block tool result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp-server.mjs';

test('list_regions: a bridge error reply (accepted:false, no ready) does not crash the call', async () => {
  const control = { send: async () => ({ accepted: false, reason: 'exception in bridge op' }) };
  const server = createMcpServer({ control });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'render-safe-test', version: '0.0.0' }, { capabilities: {} });
  await client.connect(clientTransport);

  const res = await client.callTool({ name: 'list_regions', arguments: {} });

  assert.ok(!res.isError, `expected a normal result, got isError: ${JSON.stringify(res)}`);
  assert.equal(res.content.length, 2, 'a result has exactly two text blocks');
  assert.equal(res.content[0].text, 'REFUSED: exception in bridge op');
  assert.doesNotThrow(() => JSON.parse(res.content.at(-1).text));

  await client.close();
});

// A second, independent proof that the renderReport wrap in mcp-server.mjs's
// dispatch() (not the list_regions fix above) is what saves the call: a
// snapshot whose `enemy.players[].threats_near_me` is a plain object instead
// of an array. `computeChanges`/`computeAlerts` (run inside dispatch's try,
// via `deliver()`) never look at `threats_near_me`, and `JSON.stringify`
// serialises a plain object fine -- only report.mjs's `threatsNearBase`
// (`for (const t of p.threats_near_me ?? [])`) does a bare `for...of` over
// it, which throws "is not iterable" on a non-array object. That throw
// happens in the final `renderReport(name, result)` call, after dispatch's
// try/catch has already exited -- exactly the code path spec item 1(b)
// covers. Verified by temporarily removing mcp-server.mjs's try/catch around
// that call: this test failed (isError:true, JSON-RPC internal error) before
// the wrap and passes with it.
test('get_game_state: a renderReport-only throw (bad-shaped enemy.threats_near_me) still returns a normal result', async () => {
  const badSnapshot = {
    ready: true, frame: 100, match_id: 1, match: 'ongoing',
    self: { faction: 'China', cash: 100, power: { produced: 1, consumed: 1, surplus: 1 }, under_attack: false },
    structures: {},
    army: { total: 1, by_type: {} },
    economy: { supply_collectors: 1, income_per_min: 1 },
    production: [],
    build_plan: [],
    enemy: {
      players: [
        // threats_near_me should be an array of {type,count}; a plain object
        // here is not iterable, but every field computeChanges/computeAlerts
        // read (last_seen.*, self.*, build_plan, production, economy) is fine.
        { player: 2, last_seen: { structures_seen: {}, army_seen: {} }, threats_near_me: { not: 'an array' } },
      ],
    },
  };
  const control = { send: async () => badSnapshot };
  const server = createMcpServer({ control });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'render-safe-test-2', version: '0.0.0' }, { capabilities: {} });
  await client.connect(clientTransport);

  const res = await client.callTool({ name: 'get_game_state', arguments: {} });

  assert.ok(!res.isError, `expected a normal result, got isError: ${JSON.stringify(res)}`);
  assert.equal(res.content.length, 2, 'a result has exactly two text blocks');
  assert.equal(res.content[0].text, 'Could not summarise this reply; the data is below.');
  assert.doesNotThrow(() => JSON.parse(res.content.at(-1).text));

  await client.close();
});

// Finding 2 at the MCP level: the same bridge error reply on get_game_state
// and on wait's internal observe. It must render as REFUSED (never a made-up
// "undefined | cash undefined" snapshot), carry no `changes`/`alerts`, and
// not move the `changes` baseline: the next ready snapshot is still a first look.
async function connectWith(send, extra = {}) {
  const server = createMcpServer({ control: { send }, ...extra });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'render-safe-refused', version: '0.0.0' }, { capabilities: {} });
  await client.connect(clientTransport);
  return client;
}
const REFUSED_REPLY = { accepted: false, reason: 'exception in bridge op' };
const READY = { ready: true, frame: 100, match_id: 3, match: 'ongoing', self: { faction: 'China', cash: 1, power: { surplus: 0 } },
  structures: {}, army: { total: 0, by_type: {} }, production: [], build_plan: [], enemy: { players: [] },
  losses: { units_lost: 0, buildings_lost: 0, units_destroyed: 0, buildings_destroyed: 0, units_built: 0, buildings_built: 0 } };

test('get_game_state: a refused observe renders REFUSED, gets no changes, and does not move the baseline', async () => {
  let reply = REFUSED_REPLY;
  const client = await connectWith(async () => structuredClone(reply));
  const res = await client.callTool({ name: 'get_game_state', arguments: {} });
  assert.ok(!res.isError, JSON.stringify(res));
  assert.equal(res.content[0].text, 'REFUSED: exception in bridge op');
  const data = JSON.parse(res.content.at(-1).text);
  assert.deepEqual(data, REFUSED_REPLY, 'the JSON block is the bridge reply, untouched');
  reply = READY;
  const next = JSON.parse((await client.callTool({ name: 'get_game_state', arguments: {} })).content.at(-1).text);
  assert.deepEqual(next.changes, { first_look: true }, 'a refused reply never became the baseline');
  await client.close();
});

test('wait: a refused observe stops the wait with REFUSED, not a fabricated snapshot or a 50 s poll', async () => {
  let observes = 0;
  const client = await connectWith(async () => { observes += 1; return structuredClone(REFUSED_REPLY); });
  const t0 = Date.now();
  const res = await client.callTool({ name: 'wait', arguments: { seconds: 5 } });
  assert.ok(!res.isError, JSON.stringify(res));
  assert.equal(res.content[0].text, 'REFUSED: exception in bridge op');
  const data = JSON.parse(res.content.at(-1).text);
  assert.equal(data.accepted, false);
  assert.equal(data.completed, false);
  assert.equal(data.refused, true);
  assert.equal(data.state, undefined, 'no snapshot built from a refusal');
  assert.equal(observes, 1, 'the wait stops at the first refusal');
  assert.ok(Date.now() - t0 < 2000, 'returns at once');
  await client.close();
});

test('wait: a refused observe after the baseline interrupts the wait without a state', async () => {
  let n = 0;
  const client = await connectWith(async () => {
    n += 1;
    return n === 1 ? structuredClone(READY) : structuredClone(REFUSED_REPLY);
  });
  const res = await client.callTool({ name: 'wait', arguments: { seconds: 5 } });
  const data = JSON.parse(res.content.at(-1).text);
  assert.equal(data.interrupted, true, JSON.stringify(data));
  assert.equal(data.state, undefined);
  assert.match(data.reason, /exception in bridge op/);
  assert.doesNotMatch(res.content[0].text, /undefined|cash/);
  await client.close();
});
