// SPDX-License-Identifier: GPL-3.0-or-later
// Exercise web/opfs-io-worker.js on its own — no engine, no wasm, no build.
//
// The worker's contract is "given a SharedArrayBuffer and a list of OPFS files, service ranged
// reads through a header at a given offset". Nothing in that needs the engine, so this hands it
// a plain SAB standing in for the wasm heap and drives requests from the page exactly as
// dx8wasm's dx8wasm_opfs_read would. That keeps the failure signal sharp: a defect here reports
// as a wrong byte count, not as a game that boots to a black screen.
//
// The second-tab case is the reason this test opens two pages in ONE browser context. Separate
// Playwright contexts are separate storage partitions, so a "second tab" in a second context
// gets its own empty OPFS and would cheerfully acquire the sync handle — the test would pass
// while proving nothing about the exclusive lock.
//
// Usage: node web-runtime/opfs-worker-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
const PORT = Number(process.env.PORT || 8151);
// Under the 4 MiB window on purpose: chunking across the window is the C++ side's job and is
// pinned by dx8wasm's opfs_smoke. What this file pins is the worker, whose largest legal
// request is one window.
const SEED = 3_000_000;

const WORKER_JS = readFileSync(join(repo, 'web', 'opfs-io-worker.js'), 'utf8');
const PAGE = `<!doctype html><meta charset=utf-8><title>opfs worker probe</title>
<script>
'use strict';
const HDR = { STATE: 0, OP: 1, IDX: 2, OFFSET: 3, LENGTH: 4, RESULT: 5, ERR: 6, EPOCH: 7 };
const HDR_INTS = 8, WINDOW = 4 * 1024 * 1024;
let sab, hdr, win, worker;

// Seed one OPFS file whose byte i is (i & 0xff), so a wrong offset or a dropped chunk shows up
// as a value mismatch instead of as a plausible-looking buffer.
window.seed = async function (name, size) {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('gx-assets', { create: true });
  const fh = await dir.getFileHandle(name, { create: true });
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = i & 0xff;
  const w = await fh.createWritable();
  await w.write(bytes);
  await w.close();
  return size;
};

window.start = function (files) {
  sab = new SharedArrayBuffer(HDR_INTS * 4 + WINDOW);
  hdr = new Int32Array(sab, 0, HDR_INTS);
  win = new Uint8Array(sab, HDR_INTS * 4, WINDOW);
  worker = new Worker('opfs-io-worker.js');
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve({ type: 'timeout' }), 15000);
    worker.onmessage = (e) => { clearTimeout(t); resolve(e.data); };
    worker.onerror = (e) => { clearTimeout(t); resolve({ type: 'error', message: String(e.message || e) }); };
    worker.postMessage({ type: 'init', memory: sab, addr: 0, files });
  });
};

// One request/reply, driven the way the engine thread drives it — except that the page may not
// block, so the wait is Atomics.waitAsync rather than Atomics.wait.
window.request = async function (op, idx, offset, length) {
  hdr[HDR.OP] = op; hdr[HDR.IDX] = idx; hdr[HDR.OFFSET] = offset; hdr[HDR.LENGTH] = length;
  Atomics.store(hdr, HDR.STATE, 1);
  Atomics.notify(hdr, HDR.STATE);
  const deadline = performance.now() + 10000;
  while (Atomics.load(hdr, HDR.STATE) === 1) {
    const r = Atomics.waitAsync(hdr, HDR.STATE, 1, 100);
    if (r.async) await r.value;
    if (performance.now() > deadline) return { state: -1, timeout: true };
  }
  const state = Atomics.load(hdr, HDR.STATE);
  const out = { state, result: hdr[HDR.RESULT], err: hdr[HDR.ERR], epoch: hdr[HDR.EPOCH] };
  Atomics.store(hdr, HDR.STATE, 0);
  return out;
};

// Verify the window's first \`len\` bytes are the pattern for \`offset\`, without shipping
// megabytes back to node: the page checks and returns the first mismatch, or -1.
window.verify = function (offset, len) {
  for (let i = 0; i < len; i++) if (win[i] !== ((offset + i) & 0xff)) return i;
  return -1;
};

window.listText = function (len) {
  return Array.from(win.subarray(0, len)).map((b) => (b === 0 ? '|' : String.fromCharCode(b))).join('');
};
</script>`;

const srv = createServer((q, s) => {
  const p = q.url.split('?')[0];
  // COOP/COEP: without cross-origin isolation there is no SharedArrayBuffer and this test
  // cannot run at all — the same headers the real page needs for pthreads.
  s.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  s.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  if (p === '/opfs-io-worker.js') {
    s.writeHead(200, { 'Content-Type': 'text/javascript' }); s.end(WORKER_JS); return;
  }
  s.writeHead(200, { 'Content-Type': 'text/html' }); s.end(PAGE);
});
await new Promise((r) => srv.listen(PORT, '127.0.0.1', r));
process.on('exit', () => { try { srv.close(); } catch {} });

let browser;
for (const opts of [{}, { channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }]) {
  try { browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'], ...opts }); break; } catch {}
}
if (!browser) { console.error('FAIL: could not launch Chrome'); process.exit(1); }

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };
const base = `http://127.0.0.1:${PORT}/`;

// ONE context: two pages in it share the storage partition, which is what makes the
// exclusive-lock case real.
const ctx = await browser.newContext();
try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { failures.push(`page exception: ${e}`); console.log(`  FAIL  page exception: ${e}`); });
  // Surface the worker's own degradation notice: reads into a SAB view being refused is not a
  // failure, but it halves the throughput and would otherwise be invisible.
  page.on('console', (m) => { if (m.type() === 'error' || /\[opfs\]/.test(m.text())) console.log(`  [page] ${m.text()}`); });
  await page.goto(base, { waitUntil: 'load' });

  const size = await page.evaluate(([n, s]) => window.seed(n, s), ['T.big', SEED]);
  check(size === SEED, `seeded T.big (${size} bytes)`);

  const files = [{ name: 'T.big', path: 'gx-assets/T.big', size: SEED }];
  const ready = await page.evaluate((f) => window.start(f), files);
  check(ready.type === 'ready', `worker signalled ready (${JSON.stringify(ready)})`);
  check(ready.sync === 1 && ready.async === 0, 'first tab got a sync access handle (sync=1 async=0)');

  // --- list ------------------------------------------------------------------------
  const list = await page.evaluate(() => window.request(2, 0, 0, 0));
  check(list.state === 2 && list.err === 0, `list replied (state=${list.state} err=${list.err})`);
  const text = await page.evaluate((n) => window.listText(n), list.result);
  check(text === `T.big|${SEED}|`, `list payload is "T.big|${SEED}|" (got "${text}")`);

  // --- a plain ranged read ---------------------------------------------------------
  const r1 = await page.evaluate(() => window.request(1, 0, 7, 300));
  check(r1.state === 2 && r1.result === 300, `read(off=7,len=300) returned 300 (got ${r1.result}, state=${r1.state})`);
  const bad1 = await page.evaluate(() => window.verify(7, 300));
  check(bad1 === -1, `bytes match the pattern at offset 7 (first mismatch: ${bad1})`);

  // --- a full-window read: the largest single request the protocol allows ----------
  const r2 = await page.evaluate(() => window.request(1, 0, 1024, 2_000_000));
  check(r2.result === 2_000_000, `read(off=1024,len=2000000) returned ${r2.result}`);
  const bad2 = await page.evaluate(() => window.verify(1024, 2_000_000));
  check(bad2 === -1, `2 MB of bytes match the pattern at offset 1024 (first mismatch: ${bad2})`);

  // --- straddling EOF is a SHORT read, not an error --------------------------------
  const r3 = await page.evaluate(([s]) => window.request(1, 0, s - 100, 500), [SEED]);
  check(r3.state === 2 && r3.err === 0 && r3.result === 100,
    `read straddling EOF is short, not an error (result=${r3.result} err=${r3.err})`);

  // --- wholly past EOF is 0 bytes, still not an error -----------------------------
  const r4 = await page.evaluate(([s]) => window.request(1, 0, s + 4096, 64), [SEED]);
  check(r4.state === 2 && r4.err === 0 && r4.result === 0,
    `read past EOF returns 0 bytes, no error (result=${r4.result} err=${r4.err})`);

  // --- a bad index errors and does not hang ---------------------------------------
  const r5 = await page.evaluate(() => window.request(1, 99, 0, 16));
  check(!r5.timeout && r5.err === 1, `bad index sets ERR=1 without hanging (err=${r5.err}, timeout=${!!r5.timeout})`);

  // --- the worker is still alive after the error ----------------------------------
  const r6 = await page.evaluate(() => window.request(1, 0, 0, 16));
  check(r6.state === 2 && r6.result === 16, `a good read after an error still works (result=${r6.result})`);
  check(r6.epoch > r5.epoch, `epoch advances on every reply (${r5.epoch} -> ${r6.epoch})`);

  // --- second tab, SAME context: the sync-handle lock is held, async must serve ----
  const page2 = await ctx.newPage();
  page2.on('pageerror', (e) => { failures.push(`tab2 exception: ${e}`); });
  await page2.goto(base, { waitUntil: 'load' });
  const ready2 = await page2.evaluate((f) => window.start(f), files);
  check(ready2.type === 'ready', `second tab's worker signalled ready (${JSON.stringify(ready2)})`);
  check(ready2.sync === 0 && ready2.async === 1,
    `second tab is on the async fallback (sync=${ready2.sync} async=${ready2.async})`);

  const t2list = await page2.evaluate(() => window.request(2, 0, 0, 0));
  const t2text = await page2.evaluate((n) => window.listText(n), t2list.result);
  check(t2text === `T.big|${SEED}|`, `second tab reports the real size without a handle (got "${t2text}")`);

  const t2 = await page2.evaluate(() => window.request(1, 0, 7, 300));
  check(t2.state === 2 && t2.result === 300, `async fallback read returned 300 (got ${t2.result})`);
  const bad3 = await page2.evaluate(() => window.verify(7, 300));
  check(bad3 === -1, `async fallback bytes are correct too (first mismatch: ${bad3})`);
} finally {
  await browser.close();
  srv.close();
}

console.log(`${failures.length ? 'FAIL' : 'PASS'}: opfs-worker-test — ${failures.length} failure(s)`);
process.exit(failures.length ? 1 : 0);
