// SPDX-License-Identifier: GPL-3.0-or-later
// Unit test for tools/mcp-general/control-channel.mjs.
//
// Starts a real node:http server, attaches the control channel, then connects
// a MOCK browser client using Node's built-in global WebSocket (Node >= 22).
// The mock stands in for web-mp/control.js: it receives a request frame,
// parses it, and replies with {id, result} — exactly the wire envelope fixed
// in Task 2.1. We then assert that `send()` resolves with the echoed result.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { attachControlChannel } from '../control-channel.mjs';

async function main() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const control = attachControlChannel(server);

  const ws = new WebSocket(`ws://127.0.0.1:${port}/control`);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  ws.addEventListener('message', (ev) => {
    const req = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
    ws.send(JSON.stringify({ id: req.id, result: { ok: true, echo: req.op } }));
  });

  const reply = await control.send({ op: 'observe', args: {} });
  assert.deepEqual(reply, { ok: true, echo: 'observe' });

  // Junk that parses as JSON but is not an object (`null`, a number) must be ignored, not
  // crash the server: `pending.get(null.id)` used to throw inside the socket listener.
  ws.send('null'); ws.send('42'); ws.send('"str"');
  const again = await control.send({ op: 'observe', args: {} });
  assert.deepEqual(again, { ok: true, echo: 'observe' });

  ws.close();
  await new Promise((resolve) => server.close(resolve));
  console.log('PASS: control-channel.test.mjs');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
