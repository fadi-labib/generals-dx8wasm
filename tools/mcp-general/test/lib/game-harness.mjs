// SPDX-License-Identifier: GPL-3.0-or-later
// Boot the real game headless for a wire test: serve-game in-process with the given flags, a
// headless Chrome on the page over CDP, console capture, wait for the match and the bridge bind.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bridgeExtra } from './bridge-extra.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BIND_RE = /\[BRIDGE\] bound bridge player = (\d+) \(side '([^']*)'/;

export async function bootGame({ extra = '', port = 8140, map = 'Maps\\Alpine Assault.map', bootMs = 300000, waitForBind = true } = {}) {
  process.env.PORT = String(port);
  process.env.MAP = map;
  process.env.EXTRA = bridgeExtra(extra);
  process.env.GX_BUILD_DIR = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
  const { control } = await import(pathToFileURL(join(repo, 'scripts', 'serve-game.mjs')).href);

  const cdpPort = 9300 + (port % 500);
  const profile = mkdtempSync(join(tmpdir(), 'wire-'));
  const chrome = spawn('google-chrome', [
    '--headless=new', '--mute-audio', '--no-sandbox', '--disable-dev-shm-usage',
    '--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu',
    '--autoplay-policy=no-user-gesture-required', '--window-size=1280,800',
    `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore' });

  const lines = [];
  let target;
  for (let i = 0; i < 40 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json()).webSocketDebuggerUrl; } catch { await sleep(250); }
  }
  if (!target) { chrome.kill('SIGKILL'); throw new Error('chrome debug endpoint never came up'); }
  const ws = new WebSocket(target);
  let id = 0; const pending = new Map();
  const cdp = (method, params = {}, sessionId) => new Promise((res) => { const m = ++id; pending.set(m, res); ws.send(JSON.stringify({ id: m, method, params, sessionId })); });
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
    if (m.method === 'Runtime.consoleAPICalled') lines.push((m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '));
  };
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  await cdp('Runtime.enable', {}, sessionId);
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/` }, sessionId);

  const close = async () => { try { ws.close(); } catch {} try { chrome.kill('SIGKILL'); } catch {} await sleep(500); rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
  const waitLine = async (re, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { for (const l of lines) { const m = re.exec(l); if (m) return m; } await sleep(500); }
    return null;
  };
  const send = async (payload, budgetMs = 60000) => {
    const end = Date.now() + budgetMs; let last;
    while (Date.now() < end) { try { return await control.send(payload); } catch (e) { last = e; await sleep(1000); } }
    throw new Error(`${payload.op} never answered within ${budgetMs}ms: ${last && last.message}`);
  };

  if (!(await waitLine(/\[BRIDGE\]\s+\d+\s+regions derived/, bootMs))) { await close(); throw new Error(`match never loaded; last console:\n${lines.slice(-15).join('\n')}`); }
  let bind = null;
  if (waitForBind) {
    const m = await waitLine(BIND_RE, 120000);
    if (!m) { await close(); throw new Error(`bridge never bound; last console:\n${lines.slice(-15).join('\n')}`); }
    bind = { index: Number(m[1]), side: m[2] };
  }
  return { control, bind, console: lines, send, close, waitLine };
}
