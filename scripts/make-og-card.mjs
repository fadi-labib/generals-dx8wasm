// SPDX-License-Identifier: GPL-3.0-or-later
// Generates the link-preview card (Open Graph / Twitter / GitHub social preview) as plain original
// artwork: dark background, a title, a subtitle, one small tech line. No logos and no game imagery,
// on purpose (EA's terms and this project's own rule: no game art in the repo).
//
// An SVG is rendered to PNG through headless Chromium (Playwright, from web-runtime/node_modules).
//
// Usage: node scripts/make-og-card.mjs [extra-output.png WIDTHxHEIGHT]...
//   Always writes web/og-card.png at 1200x630 (what the page's og:image tags reference, copied into
//   the static export by scripts/build-static.mjs). Each extra pair writes one more size, e.g. the
//   1280x640 image GitHub wants for Settings > Social preview:
//   node scripts/make-og-card.mjs /tmp/social-preview.png 1280x640
import { createRequire } from 'node:module';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(repo, 'web-runtime', 'package.json'));
const { chromium } = require('playwright');

const TITLE = 'GeneralsX for Web';
const SUBTITLE = "Zero Hour's open-source engine, running in the browser";
const TECH = 'WebAssembly · WebGL2 · WebRTC';

// Drawn on a fixed 1200x630 canvas and scaled to the requested size (aspect differs slightly for
// 1280x640, so the artwork is centred on a background that fills the whole frame).
function svg(w, h) {
  const sx = w / 1200, sy = h / 630, s = Math.min(sx, sy);
  const ox = (w - 1200 * s) / 2, oy = (h - 630 * s) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0b0f17"/><stop offset="1" stop-color="#151d2e"/>
    </linearGradient>
    <linearGradient id="bar" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#4f9dff"/><stop offset="1" stop-color="#7be39a"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <g transform="translate(${ox} ${oy}) scale(${s})" font-family="Inter, 'DejaVu Sans', system-ui, sans-serif">
    <rect x="90" y="150" width="120" height="8" rx="4" fill="url(#bar)"/>
    <text x="90" y="290" font-size="104" font-weight="700" fill="#f2f6fc">${TITLE}</text>
    <text x="90" y="372" font-size="38" fill="#b8c4d8">${SUBTITLE}</text>
    <text x="90" y="540" font-size="28" fill="#7f8da6" letter-spacing="1">${TECH}</text>
  </g>
</svg>`;
}

async function render(browser, w, h, outPath) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  await page.setContent(`<!doctype html><style>html,body{margin:0;background:#0b0f17}svg{display:block}</style>${svg(w, h)}`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: outPath, clip: { x: 0, y: 0, width: w, height: h } });
  console.log(`wrote ${outPath} (${w}x${h})`);
}

const jobs = [[join(repo, 'web', 'og-card.png'), 1200, 630]];
const extra = process.argv.slice(2);
for (let i = 0; i < extra.length; i += 2) {
  const m = /^(\d+)x(\d+)$/.exec(extra[i + 1] || '');
  if (!m) { console.error('usage: node scripts/make-og-card.mjs [out.png WIDTHxHEIGHT]...'); process.exit(2); }
  jobs.push([resolve(extra[i]), Number(m[1]), Number(m[2])]);
}

let browser;
for (const opts of [{}, { channel: 'chrome' }]) {
  try { browser = await chromium.launch({ headless: true, ...opts }); break; } catch {}
}
if (!browser) { console.error('could not launch Chromium'); process.exit(1); }
for (const [p, w, h] of jobs) await render(browser, w, h, p);
await browser.close();
