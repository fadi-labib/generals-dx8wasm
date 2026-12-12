// SPDX-License-Identifier: GPL-3.0-or-later
// Task 6.2 — human-via-chat NL translator.
// Verifies (with a mock Claude client, no live API key) that a natural-language
// order is translated into tool calls constrained to the v1 tool set, and that
// runChatCommand routes each translated call through the shared dispatch path.
//
// Run: node tools/mcp-general/test/nl-translator.test.mjs
import assert from 'node:assert/strict';
import { translate, runChatCommand } from '../nl-translator.mjs';
import { TOOLS } from '../tools.mjs';

const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

// Mock Claude client: records what it was asked, returns a fixed 2-call plan
// (build power+war factory, then attack a region) as tool_use blocks.
let seen = null;
const mockClient = {
  messages: {
    create: async (params) => {
      seen = params;
      return {
        content: [
          { type: 'text', text: "I'll build up then push." },
          { type: 'tool_use', id: 't1', name: 'set_build_priorities', input: { order: ['power_plant', 'war_factory'] } },
          { type: 'tool_use', id: 't2', name: 'attack', input: { target_region: 'enemy_base' } },
        ],
      };
    },
  },
};

// 1) translate() returns {name,args} pairs from tool_use blocks.
const calls = await translate('build up power and a war factory, then attack the enemy base', { client: mockClient });
assert.deepEqual(calls, [
  { name: 'set_build_priorities', args: { order: ['power_plant', 'war_factory'] } },
  { name: 'attack', args: { target_region: 'enemy_base' } },
]);

// 2) It sent the tool set + forced tool_choice to Claude, model default opus-4-8.
assert.equal(seen.model, 'claude-opus-4-8');
assert.deepEqual(seen.tool_choice, { type: 'any' });
assert.equal(seen.tools.length, TOOLS.length, 'all v1 tools offered to the model');
for (const t of seen.tools) assert.ok(TOOL_NAMES.has(t.name) && t.input_schema, `bad tool def ${t.name}`);

// 3) Every translated call names a real v1 tool.
for (const c of calls) assert.ok(TOOL_NAMES.has(c.name), `translated unknown tool ${c.name}`);

// 4) runChatCommand routes each call through dispatch in order.
const dispatched = [];
const { results } = await runChatCommand('same order', {
  client: mockClient,
  dispatch: async (name, args) => { dispatched.push({ name, args }); return { accepted: true, forName: name }; },
});
assert.deepEqual(dispatched.map((d) => d.name), ['set_build_priorities', 'attack']);
assert.equal(results.length, 2);
assert.equal(results[0].result.forName, 'set_build_priorities');

// 5) Missing dispatch is a clear error.
await assert.rejects(() => runChatCommand('x', { client: mockClient }), /requires a dispatch/);

console.log('PASS: nl-translator — NL -> tool calls (constrained to v1 tools) -> routed via dispatch');
process.exit(0);
