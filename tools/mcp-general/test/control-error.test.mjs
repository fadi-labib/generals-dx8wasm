// SPDX-License-Identifier: GPL-3.0-or-later
// A `control.send` failure must not just surface `control-channel.mjs`'s bare
// wire message: the model cannot tell "loading" from "the game stopped" from
// `control channel: reply timeout (id=…, op=observe)` alone. mcp-server.mjs's
// dispatch catch must explain the two real control-channel.mjs failure modes
// (reply timeout, no browser connected) in isError text, with the original
// error kept at the end in parentheses; any other control-channel error keeps
// the old `control channel error: <message>` shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../mcp-server.mjs';

async function callWithFailingControl(err) {
  const control = { send: async () => { throw err; } };
  const server = createMcpServer({ control });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'control-error-test', version: '0.0.0' }, { capabilities: {} });
  await client.connect(clientTransport);
  const res = await client.callTool({ name: 'get_game_state', arguments: {} });
  await client.close();
  return res;
}

test('reply timeout explains loading/ended/stalled and how to retry', async () => {
  const err = new Error('control channel: reply timeout (id=3, op=observe)');
  const res = await callWithFailingControl(err);
  assert.equal(res.isError, true);
  assert.equal(res.content.length, 1);
  const text = res.content[0].text;
  assert.match(text, /game tab is connected/i);
  assert.match(text, /did not answer within 10 s/i);
  assert.match(text, /may still be loading/i);
  assert.match(text, /may have ended \(game-over screen\)/i);
  assert.match(text, /may have stalled/i);
  assert.match(text, /call get_game_state again in a few seconds/i);
  assert.match(text, /keeps timing out for a minute, stop and tell the user/i);
  assert.match(text, /\(control channel: reply timeout \(id=3, op=observe\)\)$/);
});

test('no browser connected explains there is no game tab', async () => {
  const err = new Error('control channel: no browser connected');
  const res = await callWithFailingControl(err);
  assert.equal(res.isError, true);
  const text = res.content[0].text;
  assert.match(text, /no game tab is connected/i);
  assert.match(text, /ask the user to open or reload the game page/i);
  assert.match(text, /\(control channel: no browser connected\)$/);
});

test('other control-channel errors keep the old plain shape', async () => {
  const err = new Error('control channel: browser disconnected (id=9)');
  const res = await callWithFailingControl(err);
  assert.equal(res.isError, true);
  assert.equal(res.content[0].text, 'control channel error: control channel: browser disconnected (id=9)');
});

console.log('PASS: control-error.test.mjs');
