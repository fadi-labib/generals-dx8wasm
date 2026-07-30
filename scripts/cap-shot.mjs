// SPDX-License-Identifier: GPL-3.0-only
// Headless real-GPU screenshot capture over the Chrome DevTools Protocol.
// Boots the wasm game in headless Chrome, waits for it to finish loading, and writes
// a PNG. Also collects console lines (incl. worker MAIN_THREAD_EM_ASM logs) to a .log.
//
// Usage: node scripts/cap-shot.mjs <url> <out.png> [waitMs]
//   node scripts/cap-shot.mjs http://127.0.0.1:8100/ /tmp/shot.png 90000
//
// Requires system Chrome. Uses --remote-debugging-port + the built-in WebSocket (Node 21+).
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] || 'http://127.0.0.1:8100/';
const out = process.argv[3] || '/tmp/shot.png';
const waitMs = Number(process.argv[4] || 90000);
const port = 9333 + Math.floor((Date.now() % 500));
const prof = mkdtempSync(join(tmpdir(), 'capshot-'));
const logPath = out.replace(/\.png$/, '') + '.log';

// CAPGPU=1 renders on the real GPU (AMD/ANGLE-GL) — much faster than SwiftShader and
// exposes rendering bugs SwiftShader hides. Default is software SwiftShader (always works
// headless, but ~5 FPS and hides GPU-only bugs).
const gpuFlags = process.env.CAPGPU
  ? ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu']
  : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

const chrome = spawn('google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
  ...gpuFlags,
  '--autoplay-policy=no-user-gesture-required',
  '--window-size=1280,800', `--remote-debugging-port=${port}`,
  `--user-data-dir=${prof}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore'] });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function cdp() {
  // Find the browser websocket endpoint.
  let target;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      target = (await r.json()).webSocketDebuggerUrl;
      if (target) break;
    } catch {}
    await sleep(250);
  }
  if (!target) throw new Error('chrome debug endpoint never came up');

  const ws = new WebSocket(target);
  let id = 0; const pending = new Map(); const logs = [];
  const send = (method, params = {}, sessionId) => new Promise((res) => {
    const mid = ++id; pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params, sessionId }));
  });
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
    if (m.method === 'Runtime.consoleAPICalled') {
      const txt = (m.params.args || []).map(a => a.value ?? a.description ?? '').join(' ');
      logs.push(txt);
    }
  };

  // Attach to a fresh page target.
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Page.navigate', { url }, sessionId);

  await sleep(waitMs);

  // CLICKS="x,y@afterMs;x,y@afterMs" — dispatch left clicks (canvas coords) with a wait
  // after each, to navigate menus before the final screenshot. afterMs defaults to 4000.
  if (process.env.CLICKS) {
    for (const step of process.env.CLICKS.split(';').filter(Boolean)) {
      const [xy, afterMs] = step.split('@');
      const [x, y] = xy.split(',').map(Number);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
      await sleep(Number(afterMs) || 4000);
    }
  }

  // Report cross-origin isolation (pthreads/SharedArrayBuffer gate) — useful for the static
  // COI-service-worker test where no COOP/COEP headers come from the host.
  try {
    const coi = await send('Runtime.evaluate',
      { expression: 'self.crossOriginIsolated', returnByValue: true }, sessionId);
    logs.push('[crossOriginIsolated] ' + coi.result.value);
  } catch {}

  const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  writeFileSync(out, Buffer.from(data, 'base64'));
  writeFileSync(logPath, logs.join('\n'));
  // Telemetry arrives as console lines prefixed [gxotel]; split it into its own file so
  // reducers and assertions do not have to re-parse the whole console log.
  const otelPath = out.replace(/\.png$/, '') + '.otel.ndjson';
  const otel = logs.filter(l => l.startsWith('[gxotel] ')).map(l => l.slice(9));
  writeFileSync(otelPath, otel.join('\n') + (otel.length ? '\n' : ''));
  ws.close();
  console.log(`shot=${out} log=${logPath} otel=${otelPath} spans=${otel.length} consoleLines=${logs.length}`);
}

cdp().catch(e => { console.error('cap-shot error:', e.message); }).finally(() => {
  try { chrome.kill('SIGKILL'); } catch {}
  setTimeout(() => process.exit(0), 500);
});
