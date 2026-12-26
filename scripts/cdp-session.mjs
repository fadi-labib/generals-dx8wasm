// SPDX-License-Identifier: GPL-3.0-or-later
// Shared Chrome/CDP bootstrap for the headless capture harnesses.
//
// Extracted from scripts/cap-shot.mjs's cdp() so there is exactly one place that launches
// headless Chrome, finds the debugger websocket, attaches to a fresh page target, and
// collects console lines. cap-shot.mjs and any new boot-and-probe test (options round-trip,
// touch, replay, …) should go through this instead of re-deriving the bootstrap.
//
// `logs` is console output *plus* uncaught page exceptions, which arrive as
// `Runtime.exceptionThrown` (not a console API call) and are pushed as `[EXCEPTION] …`
// lines. That is deliberate and is a behaviour change from the pre-extraction cap-shot.mjs,
// which only collected `Runtime.consoleAPICalled`: a wasm boot failure or a throw inside a
// JS glue callback is often the only trace of why a harness saw a black canvas, and it was
// previously invisible. Consumers that parse `logs` should expect the prefix — the ones in
// this repo filter for their own prefixes (`[gxotel] `, …) and are unaffected.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Launch headless Chrome, attach to a fresh page, navigate to `url`, run `fn({ send,
// sessionId, logs, screenshot })`, then tear Chrome down — reliably, including on throw.
//
// gpu: falsy uses SwiftShader (always works headless, ~5 FPS, hides GPU-only bugs);
//      truthy (CAPGPU=1 convention) renders on the real GPU via ANGLE/GL.
// windowSize: [width, height] for --window-size, default 1280x800.
//
// GX_CHROME_FLAGS: extra Chrome flags, space-separated, appended AFTER the standard set so
// they win where Chrome takes the last occurrence. Exists because two measurement rigs kept
// requiring a hand-edit of this shared file: the uncapped-frame runs
// (`--disable-gpu-vsync --disable-frame-rate-limit`, AB-23/AB-24) and the ANGLE/Vulkan
// backend (`--use-angle=vulkan`). A hand-edited shared launcher is exactly how a stray flag
// leaks into every other harness in the same checkout; an env var scopes it to one command.
export async function withSession(url, fn, { gpu, windowSize = [1280, 800] } = {}) {
  // Fail fast when nothing is serving `url`. Without this, a dead or never-started server looks
  // exactly like a slow boot: Chrome attaches fine, the page loads nothing, and the harness sits
  // out its full boot timeout before reporting a miss. That cost 25 minutes of polling a server
  // that had already exited, and the failure it printed pointed at the game rather than the setup.
  //
  // Only a CONNECTION failure is fatal. A non-2xx status is not: some harnesses point at a path
  // that legitimately 404s while the origin is up, and turning that into a hard error here would
  // break them for no gain. Reaching the socket at all is the thing worth checking.
  if (/^https?:/.test(url)) {
    try {
      await fetch(url, { method: 'GET', signal: AbortSignal.timeout(5000) });
    } catch (e) {
      // Node wraps connection errors as `TypeError: fetch failed` and hides the useful part in
      // `cause`, so name/message alone reads as a bug in this file rather than a dead server.
      const why = e?.cause?.code || e?.cause?.message || e?.name || 'unknown';
      throw new Error(`nothing is serving ${url} (${why}). ` +
        `Start the server first and confirm it with ` +
        `\`curl -sf -o /dev/null ${url} && echo server-up\`. Failing now rather than waiting out ` +
        `the boot timeout, which makes a dead server look like a slow game.`);
    }
  }

  // Randomised over a wide range rather than the older `9333 + (Date.now() % 500)`: that
  // derivation collided whenever two captures started within the same 500 ms window (and
  // wrapped onto the same 500 ports every half-second), which is easy to hit when harnesses
  // run back-to-back or in parallel. Chrome fails to attach on a busy port, so a collision
  // looks like "chrome debug endpoint never came up".
  const port = 9333 + Math.floor(Math.random() * 20000);
  const prof = mkdtempSync(join(tmpdir(), 'cdpsess-'));

  const gpuFlags = gpu
    ? ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu']
    : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

  const extraFlags = (process.env.GX_CHROME_FLAGS || '').split(/\s+/).filter(Boolean);

  const chrome = spawn('google-chrome', [
    '--headless=new', '--mute-audio', '--disable-component-update', '--no-sandbox', '--disable-dev-shm-usage',
    ...gpuFlags,
    '--autoplay-policy=no-user-gesture-required',
    `--window-size=${windowSize[0]},${windowSize[1]}`, `--remote-debugging-port=${port}`,
    ...extraFlags,
    `--user-data-dir=${prof}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore'] });

  let ws;
  try {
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

    ws = new WebSocket(target);
    let id = 0;
    const pending = new Map();
    const logs = [];
    const send = (method, params = {}, sessionId) => new Promise((res) => {
      const mid = ++id;
      pending.set(mid, res);
      ws.send(JSON.stringify({ id: mid, method, params, sessionId }));
    });
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
      if (m.method === 'Runtime.consoleAPICalled') {
        const txt = (m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        logs.push(txt);
      }
      if (m.method === 'Runtime.exceptionThrown') {
        logs.push('[EXCEPTION] ' + (m.params.exceptionDetails?.exception?.description
          || m.params.exceptionDetails?.text || ''));
      }
    };

    // Attach to a fresh page target.
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Page.navigate', { url }, sessionId);

    const screenshot = async () => {
      const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
      return Buffer.from(data, 'base64');
    };

    return await fn({ send, sessionId, logs, screenshot });
  } finally {
    try { ws?.close(); } catch {}
    try { chrome.kill('SIGKILL'); } catch {}
    // Give Chrome's process tree a moment to actually exit before the caller proceeds. Its children
    // still write to the profile until then, so deleting it earlier leaves up to 150 MB in /tmp.
    await sleep(500);
    try { rmSync(prof, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
  }
}
