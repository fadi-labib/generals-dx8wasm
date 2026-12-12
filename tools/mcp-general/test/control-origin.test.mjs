// SPDX-License-Identifier: GPL-3.0-or-later
// Cross-site WebSocket hijacking guard for tools/mcp-general/control-channel.mjs.
//
// Any page in the browser can open ws://127.0.0.1:<port>/control, so the upgrade must be refused
// unless it comes from this server's own page (Origin host == Host) and the Host is loopback or an
// IP literal (DNS rebinding sends a domain-name Host that matches its own Origin). Raw upgrade
// requests over node:http set the headers exactly, including ones a browser would set itself.
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { attachControlChannel, upgradeAllowed } from '../control-channel.mjs';

function upgrade(port, headers) {
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, path: '/control',
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers,
      },
    });
    req.on('upgrade', (res, sock) => { sock.destroy(); resolve(res.statusCode); });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  // Pure predicate: the decisions, independent of any socket.
  const cases = [
    [{ host: '127.0.0.1:8100', origin: 'http://127.0.0.1:8100' }, true, 'own page'],
    [{ host: 'localhost:8100', origin: 'http://localhost:8100' }, true, 'own page via localhost'],
    [{ host: '192.168.1.20:8100', origin: 'http://192.168.1.20:8100' }, true, 'HOST=0.0.0.0 LAN page'],
    [{ host: '[::1]:8100', origin: 'http://[::1]:8100' }, true, 'IPv6 loopback page'],
    [{ host: '127.0.0.1:8100' }, true, 'no Origin: a non-browser client'],
    [{ host: '127.0.0.1:8100', origin: 'https://evil.example' }, false, 'another site'],
    [{ host: '127.0.0.1:8100', origin: 'http://127.0.0.1:9999' }, false, 'another local port'],
    [{ host: '127.0.0.1:8100', origin: 'null' }, false, 'opaque origin (sandboxed frame, file://)'],
    [{ host: 'evil.example:8100', origin: 'http://evil.example:8100' }, false, 'DNS rebinding'],
    [{ host: 'evil.example:8100' }, false, 'domain Host without Origin'],
    [{}, false, 'no Host at all'],
  ];
  for (const [headers, want, why] of cases)
    assert.equal(upgradeAllowed(headers), want, `${why}: ${JSON.stringify(headers)}`);

  // On the wire: a refused upgrade gets 403 and never becomes the game socket.
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const control = attachControlChannel(server);

  assert.equal(await upgrade(port, { Origin: 'https://evil.example' }), 403, 'cross-site upgrade refused');
  assert.equal(await upgrade(port, { Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` }), 403,
    'rebinding upgrade refused');
  await assert.rejects(control.send({ op: 'observe', args: {} }), /no browser connected/,
    'a refused client must not have become the connected browser');

  assert.equal(await upgrade(port, { Origin: `http://127.0.0.1:${port}` }), 101, 'own page accepted');

  await new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); });
  console.log(`PASS: control-origin.test.mjs (${cases.length} predicate cases + wire)`);
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
