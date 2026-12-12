// SPDX-License-Identifier: GPL-3.0-or-later
// The MCP server must exit when its client (stdin) goes away; an orphan keeps the game port
// and makes the next session's server fail with EADDRINUSE. Needs a built engine (serve-game
// refuses to start without one) but no browser.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('../mcp-server.mjs', import.meta.url));
const PORT = 8171;
const child = spawn(process.execPath, [server], {
  env: { ...process.env, PORT: String(PORT), EXTRA: '-control', OTEL_DISABLE: '1' },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let err = '';
child.stderr.on('data', (d) => { err += d; });
const up = Date.now() + 15000;
while (!/MCP server connected/.test(err) && Date.now() < up) await new Promise((r) => setTimeout(r, 100));
assert.match(err, /MCP server connected/, `server never started:\n${err}`);

child.stdin.end();   // the client goes away
const code = await Promise.race([
  new Promise((r) => child.on('exit', r)),
  new Promise((r) => setTimeout(() => r('still running'), 5000)),
]);
if (code === 'still running') child.kill('SIGKILL');
assert.equal(code, 0, 'server did not exit within 5s of stdin closing');

// And the port is free again.
await new Promise((resolve, reject) => {
  const s = createServer().once('error', reject).listen(PORT, '127.0.0.1', () => s.close(resolve));
});
console.log('PASS: lifecycle.wire.test.mjs');
