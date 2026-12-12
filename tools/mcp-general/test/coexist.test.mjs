// SPDX-License-Identifier: GPL-3.0-or-later
// Integration test: attachLocalBroker + attachControlChannel coexisting on
// ONE http server (Task 2.2). serve-game.mjs wires up BOTH handlers on the
// same server -- Node fires every 'upgrade' listener for every upgrade, so
// this proves the /mqtt broker's path-mismatch branch does not destroy a
// /control upgrade meant for the other handler.
//
// Regression being guarded: web-mp/local-broker.mjs used to socket.destroy()
// any upgrade whose path wasn't /mqtt, including /control ones, which killed
// the control-channel socket out from under attachControlChannel regardless
// of handler registration order.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { attachLocalBroker } from '../../../web-mp/local-broker.mjs';
import { attachControlChannel } from '../control-channel.mjs';

async function main() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  // Both handlers attached to the SAME server, as serve-game.mjs does.
  attachLocalBroker(server, { path: '/mqtt', shared: true });
  const control = attachControlChannel(server, { path: '/control' });

  const ws = new WebSocket(`ws://127.0.0.1:${port}/control`);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  ws.addEventListener('message', (ev) => {
    const req = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
    ws.send(JSON.stringify({ id: req.id, result: { ok: true } }));
  });

  const reply = await control.send({ op: 'observe', args: {} });
  assert.deepEqual(reply, { ok: true });

  ws.close();
  await new Promise((resolve) => server.close(resolve));
  console.log('PASS: coexist.test.mjs');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
