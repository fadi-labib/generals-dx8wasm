// SPDX-License-Identifier: GPL-3.0-or-later
// Headless real-GPU screenshot capture over the Chrome DevTools Protocol.
// Boots the wasm game in headless Chrome, waits for it to finish loading, and writes
// a PNG. Also collects console lines (incl. worker MAIN_THREAD_EM_ASM logs) to a .log.
//
// The .log is console output plus uncaught page exceptions: cdp-session.mjs also records
// `Runtime.exceptionThrown` as `[EXCEPTION] …` lines, so a line with that prefix in the .log
// is a real page exception rather than something the game printed. See cdp-session.mjs's
// header for why.
//
// Usage: node scripts/cap-shot.mjs <url> <out.png> [waitMs]
//   node scripts/cap-shot.mjs http://127.0.0.1:8100/ /tmp/shot.png 90000
//
// Requires system Chrome. Uses --remote-debugging-port + the built-in WebSocket (Node 21+).
import { writeFileSync } from 'node:fs';
import { clickAt } from './cdp-input.mjs';
import { withSession } from './cdp-session.mjs';

const url = process.argv[2] || 'http://127.0.0.1:8100/';
const out = process.argv[3] || '/tmp/shot.png';
const waitMs = Number(process.argv[4] || 90000);
const logPath = out.replace(/\.png$/, '') + '.log';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// CAPGPU=1 renders on the real GPU (AMD/ANGLE-GL) — much faster than SwiftShader and
// exposes rendering bugs SwiftShader hides. Default is software SwiftShader (always works
// headless, but ~5 FPS and hides GPU-only bugs).
async function cdp() {
  await withSession(url, async ({ send, sessionId, logs, screenshot }) => {
    await sleep(waitMs);

    // CLICKS="x,y@afterMs;x,y@afterMs" — dispatch left clicks (canvas coords) with a wait
    // after each, to navigate menus before the final screenshot. afterMs defaults to 4000.
    if (process.env.CLICKS) {
      for (const step of process.env.CLICKS.split(';').filter(Boolean)) {
        const [xy, afterMs] = step.split('@');
        const [x, y] = xy.split(',').map(Number);
        await clickAt(send, sessionId, x, y);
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

    const png = await screenshot();
    writeFileSync(out, png);
    writeFileSync(logPath, logs.join('\n'));
    // Telemetry arrives as console lines prefixed [gxotel]; split it into its own file so
    // reducers and assertions do not have to re-parse the whole console log.
    const otelPath = out.replace(/\.png$/, '') + '.otel.ndjson';
    const otel = logs.filter(l => l.startsWith('[gxotel] ')).map(l => l.slice(9));
    writeFileSync(otelPath, otel.join('\n') + (otel.length ? '\n' : ''));
    console.log(`shot=${out} log=${logPath} otel=${otelPath} spans=${otel.length} consoleLines=${logs.length}`);
  }, { gpu: !!process.env.CAPGPU, windowSize: [1280, 800] });
}

cdp().catch(e => { console.error('cap-shot error:', e.message); }).finally(() => {
  setTimeout(() => process.exit(0), 0);
});
