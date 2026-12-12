// SPDX-License-Identifier: GPL-3.0-or-later
// Real-GPU headless. Only CLICKS reach the worker (OffscreenCanvas), so navigate via
// the minimap. Click a spread of minimap points and screenshot each to find the base.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
const OUT = process.env.OUT || '/tmp/cap';
mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.PORT || 8100);
const args = ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu'];

const b = await chromium.launch({ headless: true, args, executablePath: '/usr/bin/google-chrome' });
const ctx = await b.newContext({ viewport: { width: 1491, height: 824 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const shot = (n) => page.screenshot({ path: `${OUT}/${n}.png` });
const wait = (ms) => page.waitForTimeout(ms);

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 30000 });
console.log('booting...'); await wait(48000); await shot('00-start');

// Minimap panel occupies ~x[220..420], y[605..800]. Jump the camera around it.
const pts = [
  ['nw', 240, 620], ['ne', 400, 620], ['c', 320, 700],
  ['sw', 240, 790], ['se', 400, 790], ['n', 320, 615], ['s', 320, 790],
];
for (const [name, x, y] of pts) {
  await page.mouse.click(x, y); await wait(2500); await shot(`mm-${name}`);
}
await b.close(); console.log(`shots -> ${OUT}`);
