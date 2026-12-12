// SPDX-License-Identifier: GPL-3.0-or-later
// Build, serve and run scripts/opfs-probe/probe.cpp in headless Chrome, then print what the
// engine thread reported. See probe.cpp's header for what is being asked and why.
//
//   node scripts/opfs-probe/run.mjs
//
// Needs emsdk (source ~/emsdk/emsdk_env.sh) and system Chrome. COOP/COEP are sent because
// pthreads need SharedArrayBuffer; OPFS needs a secure context, which 127.0.0.1 is.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withSession } from '../cdp-session.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'build');
mkdirSync(out, { recursive: true });

// ASYNCIFY is for the PROBE, not a proposal: the open is async and a spin-wait on the thread that
// must service the promise would deadlock. A shipping engine would open its handles during
// startup instead. Everything else mirrors the engine link: -pthread -sPROXY_TO_PTHREAD.
console.log('building probe…');
execFileSync('emcc', [
  join(here, 'probe.cpp'), '-o', join(out, 'probe.js'),
  '-O1', '-pthread', '-sPROXY_TO_PTHREAD', '-sASYNCIFY',
  '-sEXPORTED_RUNTIME_METHODS=stringToUTF8', '-sPTHREAD_POOL_SIZE=2',
], { stdio: 'inherit' });

writeFileSync(join(out, 'probe.html'),
  '<!doctype html><meta charset=utf-8><title>OPFS engine-thread probe</title><body>' +
  // print/printErr both to console.log so the CDP session sees the engine thread's printf output
  // (a worker's stderr is otherwise invisible to a page-attached harness).
  '<script>var Module={print:function(t){console.log(t)},printErr:function(t){console.log(t)}};</script>' +
  '<script src="probe.js"></script>');

const MIME = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html' };
const server = createServer((q, s) => {
  const p = q.url.split('?')[0] === '/' ? '/probe.html' : q.url.split('?')[0];
  const f = join(out, p);
  if (!existsSync(f)) { s.writeHead(404).end(); return; }
  s.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  s.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  s.writeHead(200, { 'Content-Type': MIME[f.slice(f.lastIndexOf('.'))] || 'text/plain' });
  s.end(readFileSync(f));
});
await new Promise((r) => server.listen(8207, '127.0.0.1', r));

await withSession('http://127.0.0.1:8207/', async ({ logs }) => {
  for (let i = 0; i < 60; i++) {                       // finish as soon as the probe says so
    await new Promise((r) => setTimeout(r, 1000));
    if (logs.some((l) => l.includes('[probe] done') || l.includes('RESULT:'))) break;
  }
  const mine = logs.filter((l) => l.includes('[probe]') || l.startsWith('[EXCEPTION]'));
  console.log('\n' + (mine.length ? mine.join('\n') : 'NO PROBE OUTPUT — see all console lines:\n' + logs.join('\n')));
});
server.close();
