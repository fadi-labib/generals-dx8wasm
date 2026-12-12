// SPDX-License-Identifier: GPL-3.0-or-later
// Unit test: a request in flight when the game tab disconnects must fail at once
// with a "browser disconnected" error, not wait out the channel's 10s reply timeout.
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
  // The mock tab takes the request and then goes away without replying.
  ws.addEventListener('message', () => ws.close(), { once: true });

  const t0 = Date.now();
  await assert.rejects(control.send({ op: 'observe', args: {} }), /browser disconnected/);
  const ms = Date.now() - t0;
  assert.ok(ms < 3000, `rejected after ${ms}ms; expected well under the 10s timeout`);

  await assert.rejects(control.send({ op: 'observe', args: {} }), /no browser connected/);

  await new Promise((resolve) => server.close(resolve));
  console.log('PASS: disconnect.test.mjs');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
