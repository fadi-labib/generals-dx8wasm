// SPDX-License-Identifier: GPL-3.0-only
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
