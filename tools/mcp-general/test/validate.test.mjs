// SPDX-License-Identifier: GPL-3.0-or-later
// The MCP server enforces the schemas tools/list advertises: a bad call is refused with
// isError and never reaches the control channel; wait() never sleeps for NaN.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp-server.mjs';
import { validateArgs } from '../validate.mjs';
import { TOOLS } from '../tools.mjs';

const schema = (name) => TOOLS.find((t) => t.name === name).inputSchema;
const ok = (name, args) => assert.deepEqual(validateArgs(schema(name), args), [], `${name} ${JSON.stringify(args)} should be valid`);
const bad = (name, args, re) => {
  const errs = validateArgs(schema(name), args);
  assert.ok(errs.length, `${name} ${JSON.stringify(args)} should be invalid`);
  if (re) assert.match(errs.join('; '), re);
};

ok('get_game_state', {});
ok('list_regions', {});
ok('set_build_priorities', { order: ['power_plant', 'war_factory'] });
ok('set_team_priorities', { teams: [{ unit: 'crusader_tank', priority: 8, count: 4 }] });
ok('attack', { target_region: 'Waypoint 12' });
ok('scout', { region: 'Waypoint 12' });
ok('wait', { seconds: 5 });
ok('wait', {});
ok('build_now', { structure: 'power_plant' });
ok('train_now', { unit: 'crusader_tank' });

bad('get_game_state', { extra: 1 }, /unknown property/);
bad('list_regions', { extra: 1 }, /unknown property/);
bad('set_build_priorities', { order: 'power_plant' }, /expected array/);
bad('set_build_priorities', { order: [] }, /at least 1/);
bad('set_build_priorities', { order: Array(13).fill('barracks') }, /at most 12/);
bad('set_build_priorities', { order: ['castle'] }, /must be one of/);
bad('set_team_priorities', { teams: [{ unit: 'ranger' }] }, /priority: required/);
bad('set_team_priorities', { teams: [{ unit: 'ranger', priority: 11 }] }, /<= 10/);
bad('set_team_priorities', { teams: [{ unit: 'ranger', priority: 2.5 }] }, /expected integer/);
bad('attack', {}, /target_region: required/);
// `commit` is ignored by the engine and no longer part of the schema (docs/LLM-GENERAL.md §13);
// a caller that still passes it is rejected as an unknown property.
bad('attack', { target_region: 'my_base', commit: 'all' }, /unknown property/);
bad('wait', { seconds: 'soon' }, /expected number/);
bad('wait', { seconds: 0 }, />= 1/);
bad('wait', { seconds: 31 }, /<= 30/);
bad('build_now', { structure: 'castle' }, /must be one of/);

// End to end through the MCP layer: the bad call is an isError result and nothing was forwarded.
const sent = [];
const control = { send: async (msg) => { sent.push(msg); return { accepted: true }; } };
const server = createMcpServer({ control });
const [ct, st] = InMemoryTransport.createLinkedPair();
await server.connect(st);
const client = new Client({ name: 'validate-test', version: '0.0.0' }, { capabilities: {} });
await client.connect(ct);

let res = await client.callTool({ name: 'set_build_priorities', arguments: { order: 'power_plant' } });
assert.equal(res.isError, true);
assert.match(res.content[0].text, /invalid arguments for set_build_priorities/);
assert.equal(sent.length, 0, 'an invalid call must not reach the control channel');

const t0 = Date.now();
res = await client.callTool({ name: 'wait', arguments: { seconds: 'soon' } });
assert.equal(res.isError, true);
assert.ok(Date.now() - t0 < 500, 'an invalid wait must not sleep');

res = await client.callTool({ name: 'scout', arguments: { region: 'Waypoint 1' } });
assert.equal(res.isError, undefined);
assert.deepEqual(sent.at(-1), { op: 'scout', args: { region: 'Waypoint 1' } });

await client.close();
console.log('PASS: validate.test.mjs');
