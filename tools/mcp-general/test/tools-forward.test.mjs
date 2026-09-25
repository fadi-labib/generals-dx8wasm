// SPDX-License-Identifier: GPL-3.0-only
// Task 5.3 — each MCP tool forwards the correct control-channel op.
// Drives every tool through a real MCP client (in-memory transport) with a
// capturing mock control, and asserts the op + args that reach control.send().
// No game/browser needed.
//
// Run: node tools/mcp-general/test/tools-forward.test.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { createMcpServer } from '../mcp-server.mjs';

const sent = [];
const control = {
  send: async (msg) => {
    sent.push(msg);
    // wait's observe needs a frame back; everything else just echoes.
    return msg.op === 'observe' ? { frame: 4242 } : { accepted: true, echoOp: msg.op };
  },
};

const server = createMcpServer({ control });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await server.connect(serverTransport);
const client = new Client({ name: 'forward-test', version: '0.0.0' }, { capabilities: {} });
await client.connect(clientTransport);

async function call(name, args) {
  const res = await client.callTool({ name, arguments: args });
  assert.ok(!res.isError, `${name} returned isError: ${JSON.stringify(res)}`);
  return JSON.parse(res.content[0].text);
}

// 1) get_game_state -> observe {}
let r = await call('get_game_state', {});
assert.deepEqual(sent.at(-1), { op: 'observe', args: {} });

// 2) set_build_priorities -> set_build_list {order}
await call('set_build_priorities', { order: ['power_plant', 'war_factory'] });
assert.deepEqual(sent.at(-1), { op: 'set_build_list', args: { order: ['power_plant', 'war_factory'] } });

// 3) set_team_priorities -> set_team_priorities {teams}
await call('set_team_priorities', { teams: [{ unit: 'ranger', priority: 5 }] });
assert.deepEqual(sent.at(-1), { op: 'set_team_priorities', args: { teams: [{ unit: 'ranger', priority: 5 }] } });

// 4) attack -> attack {target_region}
await call('attack', { target_region: 'center' });
assert.deepEqual(sent.at(-1), { op: 'attack', args: { target_region: 'center' } });

// 5) scout -> scout {region}
await call('scout', { region: 'center' });
assert.deepEqual(sent.at(-1), { op: 'scout', args: { region: 'center' } });

// 5b) build_now -> build_now {structure}
await call('build_now', { structure: 'power_plant' });
assert.deepEqual(sent.at(-1), { op: 'build_now', args: { structure: 'power_plant' } });

// 5c) train_now -> train_now {unit}
await call('train_now', { unit: 'crusader_tank' });
assert.deepEqual(sent.at(-1), { op: 'train_now', args: { unit: 'crusader_tank' } });

// 6) wait -> no bridge op; sleeps then observes; result echoes frame.
const waitRes = await call('wait', { seconds: 1 });
assert.deepEqual(sent.at(-1), { op: 'observe', args: {} }, 'wait should observe to read the frame');
assert.equal(waitRes.accepted, true);
assert.equal(waitRes.waited_seconds, 1);
assert.equal(waitRes.frame, 4242);

// Full forwarded op sequence (wait contributes the trailing observe).
assert.deepEqual(
  sent.map((m) => m.op),
  ['observe', 'set_build_list', 'set_team_priorities', 'attack', 'scout', 'build_now', 'train_now', 'observe'],
);

// Unknown tool is a clean tool error, not a throw.
const bad = await client.callTool({ name: 'does_not_exist', arguments: {} });
assert.ok(bad.isError, 'unknown tool should return isError');

await client.close();
console.log('PASS: tools-forward — all eight tools forward the correct op');
process.exit(0);
