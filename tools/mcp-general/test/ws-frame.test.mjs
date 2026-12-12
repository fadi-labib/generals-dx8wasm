// SPDX-License-Identifier: GPL-3.0-or-later
// The shared framing refuses a frame whose header claims more than WS_MAX_FRAME bytes before
// buffering anything, and both endpoints drop that client instead of growing a buffer forever.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { wsParse, wsFrame, WS_MAX_FRAME } from '../../../web-mp/ws-frame.mjs';
import { attachControlChannel } from '../control-channel.mjs';
import { attachLocalBroker } from '../../../web-mp/local-broker.mjs';

// Round trip of a normal frame still works.
const frame = wsFrame(Buffer.from('{"id":1,"result":{}}'), 0x1);
const { frames } = wsParse(frame);
assert.equal(frames.length, 1);
assert.equal(frames[0].payload.toString(), '{"id":1,"result":{}}');

// A 64-bit length header far beyond the cap throws before any payload arrives.
const huge = Buffer.alloc(10);
huge[0] = 0x81; huge[1] = 127; huge.writeUInt32BE(0x100, 2); huge.writeUInt32BE(0, 6);   // 2^40 bytes
assert.throws(() => wsParse(huge), RangeError);
assert.throws(() => wsParse(Buffer.concat([Buffer.from([0x81, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(WS_MAX_FRAME + 1)); return b; })()])), RangeError);
assert.doesNotThrow(() => wsParse(Buffer.concat([Buffer.from([0x81, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(WS_MAX_FRAME)); return b; })()])));

// Both live endpoints close the socket on such a header.
async function probe(path) {
  const server = createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  attachLocalBroker(server, { path: '/mqtt', shared: true });
  attachControlChannel(server, { path: '/control' });
  const closed = await new Promise((resolve) => {
    const s = connect(port, '127.0.0.1', () => {
      // A real loopback Host: /control refuses any other (control-channel.mjs upgradeAllowed).
      s.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });
    let upgraded = false;
    s.on('data', (d) => { if (!upgraded && /101/.test(d.toString())) { upgraded = true; s.write(huge); } });
    const t = setTimeout(() => { s.destroy(); resolve(false); }, 2000);
    s.on('close', () => { clearTimeout(t); resolve(upgraded); });
  });
  await new Promise((r) => server.close(r));
  return closed;
}
assert.equal(await probe('/control'), true, '/control did not drop the oversized client');
assert.equal(await probe('/mqtt'), true, '/mqtt did not drop the oversized client');

console.log('PASS: ws-frame.test.mjs');
