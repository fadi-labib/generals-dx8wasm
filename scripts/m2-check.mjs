// SPDX-License-Identifier: GPL-3.0-or-later
// M2 regression: build + run the ABI-interop harness (engine-side TU on DXVK's
// d3d8.h, driving dx8wasm's implementation) and assert the cleared pixel. Green
// means the DXVK-header <-> dx8wasm-backend vtable interop holds.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { statSync, existsSync, writeFileSync, createReadStream } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const bd = join(repo, 'build', 'emscripten');
const MIME = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html' };

execFileSync('bash', [join(repo, 'scripts', 'build.sh')], { stdio: 'inherit' });
assert.ok(existsSync(join(bd, 'm2_interop.js')), 'm2_interop.js not built (DXVK_NATIVE set?)');

writeFileSync(join(bd, 'm2.html'),
  `<!doctype html><canvas id=canvas width=4 height=4></canvas>` +
  `<script>var Module={canvas:document.getElementById('canvas')};</script>` +
  `<script src="m2_interop.js"></script>`);

const srv = createServer((q, s) => {
  const p = decodeURIComponent(q.url.split('?')[0]);
  const f = join(bd, p === '/' ? 'm2.html' : p);
  let st; try { st = statSync(f); } catch { s.writeHead(404).end(); return; }
  s.writeHead(200, { 'Content-Type': MIME[f.slice(f.lastIndexOf('.'))] || 'application/octet-stream', 'Content-Length': st.size });
  createReadStream(f).pipe(s);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const require = createRequire(join(repo, '..', 'dx8wasm', 'web-runtime', 'package.json'));
const { chromium } = require('playwright');
let b;
for (const o of [{ channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }, {}]) {
  try { b = await chromium.launch({ headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'], ...o }); break; } catch { /* next */ }
}
const pg = await b.newPage();
const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
await pg.goto(`${base}/m2.html`);
const r = await pg.waitForFunction(() => window.__gpu, null, { timeout: 30000 }).then((h) => h.jsonValue());
await b.close(); srv.close();

assert.ok(!r.error, `${r.error}\n${errs.join('\n')}`);
for (let i = 0; i < 3; i++) assert.ok(Math.abs(r.pixel[i] - [51, 102, 204][i]) <= 2, `pixel[${i}]=${r.pixel[i]}`);
console.log(`ok — M2 interop: DXVK header <-> dx8wasm backend rendered [${r.pixel}]`);
