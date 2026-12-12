// SPDX-License-Identifier: GPL-3.0-or-later
// Peak-memory probe: load a URL in headless Chrome (optionally with download throttling) and
// report the peak memory of the whole browser process tree, plus a coarse timeline.
//
// Why this exists: "does the bundle fit on a phone" is a question about the PEAK, and the peak
// is a transient a few seconds wide. performance.measureUserAgentSpecificMemory() cannot see it
// (Chrome rate-limits it to roughly one sample per 20 s), and in-page JS heap counters miss it
// entirely because a big ArrayBuffer is not on the JS heap.
//
// Sums Pss (proportional set size) rather than RSS, so memory shared between the browser, GPU
// and renderer processes is not counted several times.
//
// ALWAYS THROTTLE when comparing download strategies. Over localhost the bytes arrive faster
// than a JS reader can drain them and Chrome buffers ~1.25 GiB inside the network service; that
// transient is big enough to hide the very thing you are measuring, and it does not happen on a
// real network. See docs/ASSET-SIZE.md ("Why this still matters: mobile") for the numbers this
// produced and the trap it exposed.
//
// Usage: node scripts/mem-peak.mjs <url> [holdSec] [mbps]
//   node scripts/mem-peak.mjs http://127.0.0.1:8199/memtest-bundle.html?mode=chunks 55 60
import { readFileSync, readdirSync } from 'node:fs';
import { withSession } from './cdp-session.mjs';

const url = process.argv[2];
const holdSec = Number(process.argv[3] || 60);
const mbps = Number(process.argv[4] || 0);
if (!url) { console.error('usage: node scripts/mem-peak.mjs <url> [holdSec] [mbps]'); process.exit(2); }

const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
const pids = () => readdirSync('/proc').filter((d) => /^\d+$/.test(d));
const ppid = (pid) => {
  const s = read(`/proc/${pid}/stat`);
  return s ? s.slice(s.lastIndexOf(')') + 2).split(' ')[1] : null;
};
const pssKb = (pid) => {
  const m = read(`/proc/${pid}/smaps_rollup`).match(/^Pss:\s+(\d+) kB/m);
  return m ? Number(m[1]) : 0;
};
// The tree rooted at the browser cdp-session.mjs launched (it is the one with a cdpsess- profile
// and a debugging port). Renderer/GPU processes are descendants and do not carry those flags.
function tree() {
  const all = pids();
  const roots = all.filter((p) => {
    const c = read(`/proc/${p}/cmdline`);
    return c.includes('cdpsess-') && c.includes('--remote-debugging-port');
  });
  if (!roots.length) return [];
  const parent = new Map(all.map((p) => [p, ppid(p)]));
  const inTree = new Set(roots);
  // Fixed point rather than one pass: a renderer's parent may itself have been added late.
  for (let i = 0; i < 8; i++)
    for (const p of all) { const pp = parent.get(p); if (pp && inTree.has(pp)) inTree.add(p); }
  return [...inTree];
}

let peak = 0, peakProcs = 0, samples = 0;
const series = [];
const t0 = Date.now();
const timer = setInterval(() => {
  const ps = tree();
  if (!ps.length) return;
  const kb = ps.reduce((a, p) => a + pssKb(p), 0);
  samples++;
  series.push([(Date.now() - t0) / 1000, kb]);
  if (kb > peak) { peak = kb; peakProcs = ps.length; }
}, 100);

// about:blank first, then navigate: throttling must be in place before the page starts fetching.
await withSession('about:blank', async ({ send, sessionId, logs }) => {
  if (mbps) {
    await send('Network.enable', {}, sessionId);
    await send('Network.emulateNetworkConditions', {
      offline: false, latency: 20, downloadThroughput: mbps * 1e6, uploadThroughput: mbps * 1e6,
    }, sessionId);
  }
  await send('Page.navigate', { url }, sessionId);
  await new Promise((r) => setTimeout(r, holdSec * 1000));
  // The page's own last line is the completion signal (memtest-bundle.html logs read/total), so
  // report it: a peak with no completion line means the load was still running when time ran out.
  console.log(`consoleLines=${logs.length} last=${JSON.stringify(logs[logs.length - 1] || null)}`);
}, { gpu: !!process.env.CAPGPU });

clearInterval(timer);
const gib = (kb) => (kb / 1048576).toFixed(2);
console.log(`peakPss=${gib(peak)} GiB (${peak} kB) procs=${peakProcs} samples=${samples}` +
  (mbps ? ` throttled=${mbps}MB/s` : ' UNTHROTTLED (localhost peaks are misleading — see header)'));
// Max per 2 s bucket: enough to tell a download ramp from the step a second full-size copy makes.
const buckets = new Map();
for (const [t, kb] of series) {
  const b = Math.floor(t / 2) * 2;
  buckets.set(b, Math.max(buckets.get(b) || 0, kb));
}
console.log([...buckets].map(([b, kb]) => `${b}s=${gib(kb)}`).join(' '));
