// SPDX-License-Identifier: GPL-3.0-or-later
// Does a STATIC export actually rendezvous through a broker you run?
//
// OPEN-ITEMS §3 carried this as a loose end: the private on-origin signaling relay only exists
// when you self-host the page, so `build-static.mjs` fell back to three free PUBLIC MQTT brokers
// — shared, rate-limited, and a dependency you do not control. `BROKER=`/`BROKER_ONLY=1` now bake
// your own broker into the page; this proves the baked config is load-bearing rather than
// decorative.
//
// The oracle is the BROKER'S OWN LOG, not the page: a mesh that forms proves *some* broker worked,
// and with public fallbacks present that could be a public one. So the test builds with
// BROKER_ONLY=1 (public list removed entirely — if our broker is not used, nothing is) and
// additionally asserts the broker process logged the room's MQTT traffic. Two independent
// witnesses of the same event.
//
// It deliberately serves dist/ with NO COOP/COEP headers, the way a real static host behaves, so
// the COI service worker is exercised. That means the first load reloads itself; the harness
// tolerates that. Note the transport under test (window.gxNet / gxLobby) is plain main-thread JS
// and does not need the engine to boot, so this stays fast and does not need a Release build or
// the asset bundle.
//
// Usage: node web-runtime/static-broker-test.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const BROKER_PORT = Number(process.env.BROKER_PORT || 8311);
const SITE_PORT = Number(process.env.SITE_PORT || 8312);
const BROKER_URL = `ws://127.0.0.1:${BROKER_PORT}/mqtt`;

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. the broker we control ----
const brokerLog = [];
const broker = spawn('node', ['web-mp/broker-server.mjs'], {
  cwd: repo,
  // VERBOSE makes the broker log SUBSCRIBE/PUBLISH topics, which is what turns it into an
  // independent witness of the rendezvous instead of just "a process that was running".
  env: { ...process.env, PORT: String(BROKER_PORT), GX_BROKER_VERBOSE: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
broker.stdout.on('data', (d) => brokerLog.push(...String(d).split('\n').filter(Boolean)));
broker.stderr.on('data', (d) => brokerLog.push(...String(d).split('\n').filter(Boolean)));
process.on('exit', () => { try { broker.kill('SIGKILL'); } catch {} });
await sleep(1200);

// ---- 2. build the static export against it ----
console.log(`building static export with BROKER_ONLY -> ${BROKER_URL}`);
const build = spawn('node', ['scripts/build-static.mjs'], {
  cwd: repo,
  env: { ...process.env, BYO: '1', BROKER: BROKER_URL, BROKER_ONLY: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let buildOut = '';
build.stdout.on('data', (d) => { buildOut += d; });
build.stderr.on('data', (d) => { buildOut += d; });
const buildCode = await new Promise((r) => build.on('exit', r));
if (buildCode !== 0) { console.error('build-static failed:\n' + buildOut); process.exit(1); }

const out = join(repo, 'dist', 'GeneralsMD');
const html = readFileSync(join(out, 'index.html'), 'utf8');
console.log('\n1. the page carries our broker and nothing else');
check(html.includes(BROKER_URL), 'index.html names our broker URL');
check(/mqttBrokers=\[/.test(html), 'the public list is REPLACED (mqttBrokers=[…]), not merely prepended');
check(!html.includes('hivemq') && !html.includes('mosquitto') && !html.includes('emqx'),
  'no public broker hostname appears in the page');

// ---- 3. serve dist the way a static host does: no COOP/COEP ----
const MIME = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.data': 'application/octet-stream' };
const site = createServer((q, s) => {
  let p = decodeURIComponent(q.url.split('?')[0]);
  if (p === '/' || p === '/GeneralsMD/') p = '/GeneralsMD/index.html';
  const f = join(repo, 'dist', p.replace(/^\/+/, ''));
  if (!existsSync(f) || statSync(f).isDirectory()) { s.writeHead(404).end(); return; }
  // Deliberately no COOP/COEP: that is the condition the COI service worker exists to fix.
  s.writeHead(200, { 'Content-Type': MIME[f.slice(f.lastIndexOf('.'))] || 'application/octet-stream' });
  s.end(readFileSync(f));
});
await new Promise((r) => site.listen(SITE_PORT, '127.0.0.1', r));

const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  executablePath: '/usr/bin/google-chrome',
});

async function peer(name) {
  const ctx = await browser.newContext({ viewport: { width: 640, height: 480 } });
  const p = await ctx.newPage();
  p.on('console', (m) => { if (/error|fail/i.test(m.text())) console.log(`    [${name}] ${m.text()}`); });
  // Name any 404 rather than leaving a bare "failed to load resource" in the output: in a static
  // export a missing file would be a packaging bug. Note this does NOT catch every 404 — the COI
  // service worker intercepts fetches, and a SW-mediated miss (the favicon the browser asks for
  // unprompted, which is the one seen here) surfaces only as a console line. Every script the
  // page actually requests is asserted present by dist/ containing it.
  p.on('response', (r) => { if (r.status() === 404) console.log(`    [${name}] 404 ${r.url()}`); });
  await p.goto(`http://127.0.0.1:${SITE_PORT}/GeneralsMD/`, { waitUntil: 'load', timeout: 30000 });
  // The COI service worker reloads the page on first visit, so a waitForFunction can be cut off
  // mid-navigation; retry across reloads rather than assuming one settled document.
  for (let i = 0; i < 30; i++) {
    try {
      await p.waitForFunction(() => window.gxNet && window.gxLobby && window.gxGenRoomKey, null, { timeout: 2000 });
      return p;
    } catch { /* navigated or not ready yet */ }
  }
  throw new Error(`${name}: gxNet/gxLobby never appeared`);
}

console.log('\n2. two peers meet through it');
const host = await peer('host');
const join1 = await peer('joiner');
check(await host.evaluate(() => self.crossOriginIsolated) === true,
  'COI service worker made the static page cross-origin isolated (no server headers)');
const brokers = await host.evaluate(() => window.gxNetConfig.mqttBrokers.slice());
check(brokers.length === 1 && brokers[0] === BROKER_URL,
  `the live page has exactly one broker configured: ${JSON.stringify(brokers)}`);

const key = await host.evaluate(() => { const k = window.gxGenRoomKey(); window.gxLobby.host(k); return k; });
console.log(`  room key: ${key}`);
await join1.evaluate((k) => window.gxLobby.join(k), key);

let formed = false;
for (let t = 0; t < 60000 && !formed; t += 2000) {
  await sleep(2000);
  const [a, b] = await Promise.all([host.evaluate(() => window.gxNet.peers.size),
    join1.evaluate(() => window.gxNet.peers.size)]);
  formed = a === 1 && b === 1;
  if (!formed) console.log(`    …forming: host=${a} joiner=${b}`);
}
check(formed, 'WebRTC mesh formed with the public brokers removed — so it went through ours');

// ---- 4. the broker's own log is the second witness ----
console.log('\n3. the broker saw the traffic');
const roomLines = brokerLog.filter((l) => l.includes(key) || /gx\/room/.test(l));
check(brokerLog.length > 0, `broker process logged activity (${brokerLog.length} lines)`);
check(roomLines.length > 0, `broker log mentions the room topic (${roomLines.length} lines)`);
if (roomLines.length) console.log('    e.g. ' + roomLines.slice(0, 2).join(' | '));

await browser.close();
site.close();
broker.kill('SIGKILL');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: static-broker-test — ${failures.length} failure(s)`);
if (failures.length) { failures.forEach((f) => console.log('  - ' + f)); process.exit(1); }
