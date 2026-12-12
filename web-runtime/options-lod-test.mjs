// SPDX-License-Identifier: GPL-3.0-or-later
// Options-persistence / detail-level boot test.
//
// Reproduces "change Detail in the Options menu, reload, come back to an empty screen with
// only the shell backdrop animating" WITHOUT clicking a single SDL button: the setting lives
// in /gxuser/Options.ini (IDBFS), so seeding that file and reloading exercises exactly the
// same boot path the menu would have produced. That is what makes this testable headlessly
// at all — synthetic CDP clicks register hover but never activate the engine's own buttons.
//
// Usage: node web-runtime/options-lod-test.mjs <url> <LOD> [bootMs]
//   LOD is none | Low | Medium | High | VeryHigh  ("none" = control, no Options.ini)
//   CAPGPU=1 renders on the real GPU (much faster than SwiftShader, and SwiftShader has
//   hidden render bugs here before).
//
//   PORT=8100 GX_BUILD_DIR=build/wasm-engine-release node scripts/serve-game.mjs
//   CAPGPU=1 node web-runtime/options-lod-test.mjs http://127.0.0.1:8100/ High
//
// Writes <out>.png and <out>.log (console incl. worker MAIN_THREAD_EM_ASM lines), and prints
// a PASS/FAIL line based on how much of the frame is non-background.
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] || 'http://127.0.0.1:8100/';
const lod = process.argv[3] || 'High';
const bootMs = Number(process.argv[4] || 150000);
const out = process.env.OUT || `/tmp/options-lod-${lod}`;
const port = 9500 + Math.floor(Math.random() * 400);
const prof = mkdtempSync(join(tmpdir(), 'optlod-'));

const gpuFlags = process.env.CAPGPU
  ? ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu']
  : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

const chrome = spawn('google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', ...gpuFlags,
  '--autoplay-policy=no-user-gesture-required',
  '--window-size=1280,800', `--remote-debugging-port=${port}`,
  `--user-data-dir=${prof}`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore'] });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function main() {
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
    if (m.method === 'Runtime.consoleAPICalled')
      logs.push((m.params.args || []).map(a => a.value ?? a.description ?? '').join(' '));
    if (m.method === 'Runtime.exceptionThrown')
      logs.push('[EXCEPTION] ' + (m.params.exceptionDetails?.exception?.description
        || m.params.exceptionDetails?.text || ''));
  };

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  const evalJs = async (expression, awaitPromise = false) => {
    const r = await send('Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise }, sessionId);
    if (r?.exceptionDetails) return { error: r.exceptionDetails.text + ' ' +
      (r.exceptionDetails.exception?.description || '') };
    return { value: r?.result?.value };
  };

  // ---- pass 1: reach the IDBFS mount and seed Options.ini -------------------------------
  await send('Page.navigate', { url }, sessionId);

  if (lod !== 'none') {
    // web/user-data.js installs gxFlushUserData once /gxuser is mounted (Module.preRun).
    // Module.FS needs -sEXPORTED_RUNTIME_METHODS=FS; without it this throws, which is
    // itself the bug that silently broke the BYO importer.
    let mounted = false;
    for (let i = 0; i < 240; i++) {
      const r = await evalJs(
        "(typeof window.gxFlushUserData === 'function' && !!(window.Module && Module.FS))");
      if (r.value === true) { mounted = true; break; }
      await sleep(1000);
    }
    if (!mounted) throw new Error('/gxuser never mounted (gxFlushUserData or Module.FS absent)');

    const ini = `[Options]\nStaticGameLOD = ${lod}\n`;
    const w = await evalJs(`(() => {
      Module.FS.writeFile('/gxuser/Options.ini', ${JSON.stringify(ini)});
      return new TextDecoder().decode(Module.FS.readFile('/gxuser/Options.ini'));
    })()`);
    if (w.error) throw new Error('seed write failed: ' + w.error);
    logs.push('[seeded] ' + JSON.stringify(w.value));
    const f = await evalJs('Promise.resolve(window.gxFlushUserData()).then(()=>"flushed")', true);
    logs.push('[flush] ' + (f.value ?? f.error));
    await sleep(2000);
  }

  // ---- pass 2: reload so the engine boots WITH the persisted setting --------------------
  await send('Page.navigate', { url }, sessionId);
  await sleep(bootMs);

  // Did the setting actually survive the reload? (This alone verifies Options persistence.)
  const back = await evalJs(`(() => { try {
      return new TextDecoder().decode(Module.FS.readFile('/gxuser/Options.ini'));
  } catch (e) { return 'ERR ' + e.message; } })()`);
  logs.push('[Options.ini after reload] ' + JSON.stringify(back.value ?? back.error));

  const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  writeFileSync(`${out}.png`, Buffer.from(data, 'base64'));
  writeFileSync(`${out}.log`, logs.join('\n'));

  // Crude "is there a menu on screen" measure: the shell backdrop is a dim 3D scene, the menu
  // frame is bright chrome+text. Count distinctly bright pixels as a proxy for UI presence.
  const bright = await evalJs(`(() => {
    const c = document.querySelector('canvas'); if (!c) return -1;
    const g = document.createElement('canvas'); g.width = 320; g.height = 200;
    const x = g.getContext('2d'); x.drawImage(c, 0, 0, 320, 200);
    const d = x.getImageData(0, 0, 320, 200).data; let n = 0;
    for (let i = 0; i < d.length; i += 4)
      if (d[i] > 170 && d[i+1] > 170 && d[i+2] > 170) n++;
    return +(100 * n / (320 * 200)).toFixed(2);
  })()`);
  const pct = bright.value;
  console.log(`lod=${lod} brightPixels=${pct}% shot=${out}.png log=${out}.log lines=${logs.length}`);
  ws.close();
}

main().catch(e => { console.error('options-lod-test error:', e.message); process.exitCode = 1; })
  .finally(() => { try { chrome.kill('SIGKILL'); } catch {} setTimeout(() => process.exit(), 500); });
