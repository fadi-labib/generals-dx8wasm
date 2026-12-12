// SPDX-License-Identifier: GPL-3.0-or-later
// Serve the bring-up harness (or --shot it headlessly for verification).
//   node scripts/serve.mjs            -> http://127.0.0.1:8090
//   node scripts/serve.mjs --shot out.png
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { statSync, writeFileSync, createReadStream } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
const buildDir = join(repo, 'build', 'emscripten');
const dx8wasm = join(repo, '..', 'dx8wasm');   // playwright lives in the SDK's web-runtime
const MIME = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html' };

execFileSync('bash', [join(repo, 'scripts', 'build.sh')], { stdio: 'inherit' });

writeFileSync(join(buildDir, 'bringup.html'),
  `<!doctype html><meta charset=utf-8><title>generals-dx8wasm bring-up</title>` +
  `<style>body{background:#0b0d10;margin:0;display:grid;place-items:center;height:100vh;font:14px system-ui;color:#9aa}</style>` +
  `<div style="text-align:center"><p>bring-up harness — dx8wasm SDK driven like the engine will (lit+textured 3D + 2D HUD)</p>` +
  `<canvas id=canvas width=512 height=512 tabindex=0 style="border:1px solid #222;border-radius:6px"></canvas></div>` +
  `<script>var Module={canvas:document.getElementById('canvas')};</script>` +
  `<script src="bringup.js"></script>`);

const server = createServer((req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  const file = join(buildDir, p === '/' ? 'bringup.html' : p);
  let st; try { st = statSync(file); } catch { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[file.slice(file.lastIndexOf('.'))] || 'application/octet-stream', 'Content-Length': st.size });
  createReadStream(file).pipe(res);
});

const si = process.argv.indexOf('--shot');
if (si === -1) {
  server.listen(8090, '127.0.0.1', () => console.log('bring-up at http://127.0.0.1:8090  (Ctrl-C to stop)'));
} else {
  const out = process.argv[si + 1];
  const require = createRequire(join(dx8wasm, 'web-runtime', 'package.json'));
  const { chromium } = require('playwright');
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  let browser;
  for (const o of [{ channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }, {}]) {
    try { browser = await chromium.launch({ headless: true, args, ...o }); break; } catch { /* next */ }
  }
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/bringup.html`);
  await page.waitForTimeout(1200);
  await page.locator('#canvas').screenshot({ path: out });
  console.log(errors.length ? `page errors:\n${errors.join('\n')}` : `saved ${out}`);
  await browser.close(); server.close();
}
