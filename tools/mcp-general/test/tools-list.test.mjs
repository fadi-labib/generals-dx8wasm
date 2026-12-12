// SPDX-License-Identifier: GPL-3.0-or-later
// Task 5.4 — tools/list discovery conformance (spec Appendix B).
// Connects a real MCP client to the server over an in-memory transport pair and
// asserts tools/list returns all nine v2 tools with a name, description, and a
// well-formed object inputSchema. No game/browser needed (control is mocked).
//
// Run: node tools/mcp-general/test/tools-list.test.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { createMcpServer } from '../mcp-server.mjs';

const EXPECTED = [
  'attack',
  'build_now',
  'get_game_state',
  'list_regions',
  'scout',
  'set_build_priorities',
  'set_team_priorities',
  'train_now',
  'wait',
];

const server = createMcpServer({ control: { send: async () => ({}) } });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await server.connect(serverTransport);

const client = new Client({ name: 'conformance-test', version: '0.0.0' }, { capabilities: {} });
await client.connect(clientTransport);

const { tools } = await client.listTools();

assert.equal(tools.length, 9, `expected 9 tools, got ${tools.length}`);
assert.deepEqual(tools.map((t) => t.name).sort(), EXPECTED, 'tool names mismatch');

for (const t of tools) {
  assert.ok(t.description && t.description.length > 20, `${t.name}: missing/short description`);
  assert.ok(t.description.length <= 400, `${t.name}: description too long (${t.description.length} chars)`);
  assert.ok(t.inputSchema && t.inputSchema.type === 'object', `${t.name}: inputSchema not an object schema`);
  assert.ok(t.annotations && typeof t.annotations === 'object', `${t.name}: missing annotations`);
}

// Spot-check that the argument schemas came through (not just empty objects).
const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
assert.ok(byName.set_build_priorities.inputSchema.properties.order, 'set_build_priorities missing order');
assert.deepEqual(byName.set_build_priorities.inputSchema.required, ['order']);
assert.ok(byName.attack.inputSchema.properties.target_region, 'attack missing target_region');
assert.deepEqual(byName.get_game_state.inputSchema.properties, {}, 'get_game_state should take no args');

// attack's `commit` argument is ignored by the engine (docs/LLM-GENERAL.md §13); the schema no
// longer advertises it.
assert.ok(!('commit' in byName.attack.inputSchema.properties), 'attack schema should not have commit');

// Annotations (spec: honest, easy tools) — readOnlyHint distinguishes reads from writes.
assert.equal(byName.get_game_state.annotations.readOnlyHint, true);
assert.equal(byName.list_regions.annotations.readOnlyHint, true);
assert.equal(byName.list_regions.annotations.idempotentHint, true);
assert.equal(byName.wait.annotations.readOnlyHint, true);
assert.equal(byName.build_now.annotations.readOnlyHint, false);
for (const name of ['set_build_priorities', 'set_team_priorities', 'attack', 'scout', 'build_now', 'train_now']) {
  assert.equal(byName[name].annotations.readOnlyHint, false, `${name}: readOnlyHint`);
  assert.equal(byName[name].annotations.destructiveHint, false, `${name}: destructiveHint`);
  assert.equal(byName[name].annotations.openWorldHint, false, `${name}: openWorldHint`);
}
assert.equal(byName.set_build_priorities.annotations.idempotentHint, true);
assert.equal(byName.set_team_priorities.annotations.idempotentHint, true);

await client.close();
console.log(`PASS: tools-list conformance — ${tools.length} tools discovered with schemas`);
process.exit(0);
