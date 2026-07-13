// SPDX-License-Identifier: GPL-3.0-only
// Serve the wasm GeneralsX build for a REAL browser, with the COOP/COEP headers
// that SharedArrayBuffer (pthreads) requires. Open the printed URL in Chrome to
// see the menu. Run scripts/pack-assets.sh first to produce the asset bundle.
//   node scripts/serve-game.mjs   ->   http://127.0.0.1:8100
import { createServer } from 'node:http';
import { statSync, existsSync, createReadStream } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const bd = join(repo, 'build', 'wasm-engine', 'GeneralsMD');
const port = Number(process.env.PORT || 8100);
const MIME = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.data': 'application/octet-stream' };

if (!existsSync(join(bd, 'GeneralsXZH.js'))) { console.error('build not found - run scripts/build-engine.sh z_generals'); process.exit(1); }
if (!existsSync(join(bd, 'assets.js'))) console.warn('assets.js missing - run scripts/pack-assets.sh (menu needs game data)');

// Optional: launch straight into a skirmish instead of the menu.
//   MAP='Maps\Alpine Assault.map' node scripts/serve-game.mjs
// The map must be in the cached map list (e.g. Alpine Assault, Armored Fury).
const mapArg = process.env.MAP ? JSON.stringify(['-file', process.env.MAP]) : '[]';

const html = `<!doctype html><meta charset=utf-8><title>GeneralsX (wasm)</title>
<style>html,body{margin:0;background:#111}canvas{display:block;margin:auto}</style>
<canvas id=canvas width=1024 height=768></canvas>
<script>var Module={canvas:document.getElementById('canvas'), arguments:${mapArg},
  print:t=>console.log(t),printErr:t=>console.error(t)};</script>
<script src="assets.js"></script>
<script src="GeneralsXZH.js"></script>`;

createServer((q, s) => {
  const p = decodeURIComponent(q.url.split('?')[0]);
  s.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  s.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  if (p === '/') { s.writeHead(200, { 'Content-Type': 'text/html' }); s.end(html); return; }
  const f = join(bd, p);
  let st; try { st = statSync(f); } catch { s.writeHead(404).end(); return; }
  s.writeHead(200, { 'Content-Type': MIME[f.slice(f.lastIndexOf('.'))] || 'application/octet-stream', 'Content-Length': st.size });
  createReadStream(f).pipe(s);
}).listen(port, '127.0.0.1', () => console.log(`GeneralsX wasm: http://127.0.0.1:${port}  (open in Chrome)`));
