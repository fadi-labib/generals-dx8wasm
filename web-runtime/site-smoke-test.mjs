// SPDX-License-Identifier: GPL-3.0-or-later
// Deploy smoke test of the STATIC export: does what a visitor gets from a plain static host
// (no COOP/COEP headers, no dev server) actually work? Runs two ways:
//
//   default          uses dist/ (builds it first with `BYO=1 node scripts/build-static.mjs` if
//                    dist/GeneralsMD/index.html is missing; GX_BUILD_DIR defaults to the Release
//                    tree) and serves it with a plain static server that sends NO COOP/COEP, the
//                    way static-broker-test.mjs does -- so the COI service worker is exercised.
//   SITE_URL=https://host/   tests a deployed site READ-ONLY: no build, no local server, only page
//                    loads and plain GETs (never touches the multiplayer bar).
//
// Oracles (each independent of the page's own claims):
//   1. root redirect  - `/?room=..&hc=..&hn=..` lands on /GeneralsMD/ with the query intact, and
//                       the MP bar's key box shows "ROOM CODE" (the redirect did not eat the invite).
//   2. isolation      - crossOriginIsolated === true once the COI service worker has taken over
//                       (the first load may reload itself once), and SharedArrayBuffer exists.
//   3. wasm           - GeneralsXZH.wasm answers 200 with a non-trivial size and the wasm magic
//                       (00 61 73 6d), fetched by Node with no service worker in the way; locally
//                       its md5 equals dist's file (the server serves what was built).
//   4. About panel    - a REAL pointer click on the (i) button opens it even while the BYO
//                       first-run wizard overlay is up (it must sit above the wizard); it carries a
//                       build stamp (three short commit hashes + a date), the EA non-affiliation
//                       text, the GPL-3.0-or-later licence, and Privacy / Report a bug links; its
//                       "Report a problem" button opens the report dialog (web/problem-report.js) with
//                       the same build stamp and a prefilled issue link to the bug form.
//   5. source links   - every https://github.com/... link in the About panel is fetched with a
//                       plain GET (no auth) and must be 200 (GPLv3 s.6: the source must be
//                       reachable). EXPECTED-FAIL-UNTIL-PUBLIC: the main repo
//                       fadi-labib/generals-dx8wasm is private today (so are its docs/PRIVACY.md and
//                       issues/new/choose links); ALLOW_PRIVATE_SOURCE=1
//                       downgrades a 404 on THAT repo's URLs only to a warning. Delete the env switch
//                       when the repo is public. Other links are never excused.
//   6. BYO wizard     - this is a BYO build with no game data: the first-run wizard root
//                       (#gxw-root, web/byo-wizard.js) appears, and clicking "Get started" renders
//                       the browser-capability step ("Checking your browser" + its capability rows).
//   7. ICE config     - the page's gxNetConfig.iceServers has the default TURN (or the baked one),
//                       and a pure-node check that gameHtml() with TURN options emits them and drops
//                       the shared public openrelayproject entries (build-static TURN_URLS path).
//   8. hygiene        - no pageerror and no same-origin 4xx/5xx response during load.
//
// Usage: node web-runtime/site-smoke-test.mjs               (PORT defaults to 8402)
//        SITE_URL=https://generals.fadilabib.com/ ALLOW_PRIVATE_SOURCE=1 node web-runtime/site-smoke-test.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8402);
const SITE_URL = process.env.SITE_URL ? process.env.SITE_URL.replace(/\/*$/, '/') : '';
const LOCAL = !SITE_URL;
const ALLOW_PRIVATE_SOURCE = process.env.ALLOW_PRIVATE_SOURCE === '1';
// Everything under the main repo (root, docs/PRIVACY.md, issues/new/choose) is private together.
const PRIVATE_REPO = /^https:\/\/github\.com\/fadi-labib\/generals-dx8wasm(\/|$)/i;
const t0 = Date.now();

const failures = [], warnings = [];
let nChecks = 0;
const check = (ok, msg) => { nChecks++; console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };
const warn = (msg) => { console.log(`  WARN  ${msg}`); warnings.push(msg); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, step = 250) {
  const end = Date.now() + ms;
  for (;;) {
    try { if (await fn()) return true; } catch { /* mid-navigation */ }
    if (Date.now() >= end) return false;
    await sleep(step);
  }
}

// ---- site: local static export, or a deployed URL ----
let base = SITE_URL, site = null, distWasm = null;
if (LOCAL) {
  if (!existsSync(join(repo, 'dist/GeneralsMD/index.html'))) {
    console.log('dist/GeneralsMD/index.html missing: building the static export (BYO)');
    const b = spawn('node', ['scripts/build-static.mjs'], {
      cwd: repo, stdio: 'inherit',
      env: { ...process.env, BYO: '1', GX_BUILD_DIR: process.env.GX_BUILD_DIR || 'build/wasm-engine-release' },
    });
    if (await new Promise((r) => b.on('exit', r)) !== 0) { console.error('FAIL: build-static failed'); process.exit(1); }
  }
  distWasm = join(repo, 'dist/GeneralsMD/GeneralsXZH.wasm');
  const MIME = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.json': 'application/json',
    '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ico': 'image/x-icon', '.data': 'application/octet-stream' };
  site = createServer((q, s) => {
    let p = decodeURIComponent(q.url.split('?')[0]);
    if (p.endsWith('/')) p += 'index.html';
    const f = join(repo, 'dist', p.replace(/^\/+/, ''));
    if (!f.startsWith(join(repo, 'dist')) || !existsSync(f) || statSync(f).isDirectory()) { s.writeHead(404).end(); return; }
    // Deliberately NO COOP/COEP: that is the condition the COI service worker exists to fix.
    s.writeHead(200, { 'Content-Type': MIME[f.slice(f.lastIndexOf('.'))] || 'application/octet-stream' });
    s.end(readFileSync(f));
  });
  await new Promise((r) => site.listen(PORT, '127.0.0.1', r));
  base = `http://127.0.0.1:${PORT}/`;
}
const origin = new URL(base).origin;
console.log(`site-smoke: ${LOCAL ? 'local dist/ (no COOP/COEP) at ' : 'DEPLOYED site (read-only) '}${base}`);

const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
let browser;
for (const opts of [{}, { channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }]) {
  try { browser = await chromium.launch({ headless: true, args, ...opts }); break; } catch {}
}
if (!browser) { console.error('FAIL: could not launch Chrome'); process.exit(1); }
const ctx = await browser.newContext({ viewport: { width: 1024, height: 700 } });
const page = await ctx.newPage();
const pageErrors = [], badResponses = [], consoleBad = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
page.on('response', (r) => { if (r.status() >= 400 && r.url().startsWith(origin)) badResponses.push(`${r.status()} ${r.url()}`); });
// A service-worker-mediated miss does not always surface as a 'response' event, only as this line.
page.on('console', (m) => { if (m.type() === 'error' && /status of [45]\d\d/.test(m.text())) consoleBad.push(m.text() + ' ' + (m.location().url || '')); });

// ---- 1. root redirect keeps the invite query ----
console.log('\n1. root redirect preserves the query string');
const Q = '?room=ABCD-EFGH&hc=TD8UQ-YA67M&hn=Alice';
await page.goto(base + Q, { waitUntil: 'load', timeout: 60000 });
const landed = await until(async () => { const u = new URL(page.url()); return u.pathname.endsWith('/GeneralsMD/') && u.search.startsWith(Q); }, 20000);
check(landed, `root + ${Q} ends on /GeneralsMD/ with the query intact (${page.url()})`);
const keyBox = await until(() => page.evaluate(() => document.getElementById('mpkey') && document.getElementById('mpkey').value === 'ABCD-EFGH TD8UQ-YA67M'), 60000);
check(keyBox, `the MP bar key box shows "ABCD-EFGH TD8UQ-YA67M" (${await page.evaluate(() => document.getElementById('mpkey') && document.getElementById('mpkey').value).catch(() => '?')})`);

// ---- 2. cross-origin isolation via the COI service worker ----
console.log('\n2. cross-origin isolation');
const coi = await until(() => page.evaluate(() => self.crossOriginIsolated === true), 60000);
check(coi, 'crossOriginIsolated === true (service worker took over; first load may reload once)');
check(await page.evaluate(() => typeof SharedArrayBuffer !== 'undefined').catch(() => false), 'SharedArrayBuffer is defined');

// ---- 3. the wasm ----
console.log('\n3. GeneralsXZH.wasm');
const wasmUrl = new URL('GeneralsMD/GeneralsXZH.wasm', base).href;
const wr = await fetch(wasmUrl);
const wbuf = Buffer.from(await wr.arrayBuffer());
check(wr.status === 200, `${wasmUrl} responds 200 (${wr.status})`);
check(wbuf.length > 1_000_000, `non-trivial size (${(wbuf.length / 1048576).toFixed(2)} MiB)`);
check(wbuf.length >= 4 && wbuf[0] === 0x00 && wbuf[1] === 0x61 && wbuf[2] === 0x73 && wbuf[3] === 0x6d, 'starts with the wasm magic 00 61 73 6d');
const md5 = createHash('md5').update(wbuf).digest('hex');
console.log(`  wasm md5: ${md5}`);
if (LOCAL) check(md5 === createHash('md5').update(readFileSync(distWasm)).digest('hex'), 'served wasm md5 equals dist/GeneralsMD/GeneralsXZH.wasm');

// ---- 4. About panel ----
console.log('\n4. About panel');
// On a BYO build with no game data the first-run wizard (#gxw-root) is a full-screen overlay. The
// (i) button must sit ABOVE it, or a first-time visitor cannot reach the source links or privacy
// info until the wizard is done. So: wait for the wizard, then use a real pointer click.
const wizUp = await until(() => page.evaluate(() => !!document.getElementById('gxw-root')), 60000);
if (!wizUp) warn('no wizard overlay on this build: the About click is not tested over it');
const topIsAbout = await page.evaluate(() => {
  const b = document.getElementById('gxaboutbtn').getBoundingClientRect();
  const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
  return top && top.id === 'gxaboutbtn';
});
check(topIsAbout, `the (i) button is the topmost element at its position${wizUp ? ' while the wizard is up' : ''}`);
await page.click('#gxaboutbtn', { timeout: 5000 });
check(await page.isVisible('#gxabout'), 'the (i) button opens the About panel');
const aboutText = await page.innerText('#gxabout');
const m = aboutText.match(/Build\s+([0-9a-f]{7,12})\s+·\s+engine\s+([0-9a-f]{7,12})\s+·\s+dx8wasm\s+([0-9a-f]{7,12})\s+·\s+(\d{4}-\d{2}-\d{2})/);
check(!!m, 'a build stamp: three commit hashes + a date');
if (m) console.log(`  build stamp: game ${m[1]}, engine ${m[2]}, dx8wasm ${m[3]}, ${m[4]}`);
check(/Not affiliated with or endorsed by Electronic Arts/.test(aboutText), 'the EA non-affiliation text is present');
check(/GPL-3\.0-or-later/.test(aboutText), 'the licence is stated as GPL-3.0-or-later');
check(await page.isVisible('#gxabout >> text=Privacy') && await page.isVisible('#gxabout >> text=Report a bug'), 'the panel has Privacy and Report a bug links');
check(await page.evaluate(() => !!document.getElementById('gxw-root')) === wizUp && (!wizUp || await page.isVisible('#gxw-root')), 'the wizard is still there underneath (About did not dismiss it)');

// ---- 5. source links ----
console.log('\n5. GitHub source links in the About panel (plain unauthenticated GET)');
const links = [...new Set(await page.$$eval('#gxabout a[href^="https://github.com/"]', (as) => as.map((a) => a.href)))];
check(links.length >= 5, `${links.length} github link(s) collected`);
check(links.includes('https://github.com/fadi-labib/generals-dx8wasm/blob/main/docs/PRIVACY.md') &&
  links.includes('https://github.com/fadi-labib/generals-dx8wasm/issues/new/choose'), 'the Privacy and Report a bug targets are among them');
for (const u of links) {
  let status = 0;
  try { status = (await fetch(u, { redirect: 'follow', headers: { 'user-agent': 'site-smoke-test' } })).status; } catch (e) { status = 0; }
  console.log(`    ${status}  ${u}`);
  if (PRIVATE_REPO.test(u)) {
    // EXPECTED-FAIL-UNTIL-PUBLIC: remove ALLOW_PRIVATE_SOURCE handling once this repo is public.
    if (status === 200) check(true, `main repo is public and reachable: ${u}`);
    else if (ALLOW_PRIVATE_SOURCE && status === 404) warn(`EXPECTED-FAIL-UNTIL-PUBLIC: main repo returns 404 (private): ${u}`);
    else check(false, `source link ${u} returned ${status} (set ALLOW_PRIVATE_SOURCE=1 while the repo is private)`);
  } else check(status === 200, `source link ${u} returns 200 (${status})`);
}
await page.click('#gxaboutclose');
check(!(await page.isVisible('#gxabout')), 'Close hides the About panel');
// "Report a problem" (web/problem-report.js): reachable over the wizard too, shows the report the
// player would file, with this build's stamp, and a link to the repo's issue form. Nothing is sent.
await page.click('#gxaboutbtn', { timeout: 5000 });
await page.click('#gxreportbtn', { timeout: 5000 });
check(await page.isVisible('#gxreport'), 'About -> "Report a problem" opens the report dialog');
const rep = await page.evaluate(() => ({ text: document.getElementById('gxreporttext').value, href: document.getElementById('gxreportopen').href }));
check(!!m && rep.text.includes(`Build ${m[1]} · engine ${m[2]} · dx8wasm ${m[3]}`), 'the report carries the same build stamp as the About panel');
const ru = new URL(rep.href);
check(ru.origin + ru.pathname === 'https://github.com/fadi-labib/generals-dx8wasm/issues/new' && ru.searchParams.get('template') === 'bug_report.yml' &&
  ru.searchParams.get('report') === rep.text && rep.href.length <= 8000, `the "Open GitHub issue" link prefills the bug form with exactly the shown text (${rep.href.length} chars)`);
await page.keyboard.press('Escape');
check(!(await page.isVisible('#gxreport')), 'Escape closes the report dialog');

// ---- 6. BYO wizard ----
console.log('\n6. BYO first-run wizard');
const wiz = await until(() => page.evaluate(() => !!document.getElementById('gxw-root')), 60000);
check(wiz, 'the wizard root (#gxw-root) appears on a BYO build with no game data');
if (wiz) {
  const title0 = await until(() => page.evaluate(() => (document.getElementById('gxw-title') || {}).textContent), 15000);
  check(!!title0, `welcome step renders (${await page.evaluate(() => document.getElementById('gxw-title').textContent)})`);
  await page.click('#gxw-next');
  check(await until(() => page.evaluate(() => /Checking your browser/.test(document.getElementById('gxw-title').textContent)), 10000),
    'clicking "Get started" shows the "Checking your browser" step');
  const rows = await until(() => page.evaluate(() => document.querySelectorAll('#gxw-host li').length >= 3), 15000);
  check(rows, 'the capability step renders its rows');
  const caps = await page.evaluate(() => [...document.querySelectorAll('#gxw-host li')].map((li) => li.textContent.trim()));
  console.log('  capability rows: ' + JSON.stringify(caps));
}

// ---- 7. ICE config ----
console.log('\n7. ICE servers (page config; build-time TURN override)');
const iceUrls = await page.evaluate(() => (window.gxNetConfig.iceServers || []).flatMap((e) => [].concat(e.urls)));
check(iceUrls.some((u) => /^turns?:/.test(u)) && iceUrls.some((u) => /^stuns?:/.test(u)), `the page has STUN and TURN servers configured (${iceUrls.length} urls)`);
{
  const { gameHtml } = await import('../web/game-html.mjs');
  const withTurn = gameHtml({ byoAssets: true, localBroker: false, coiServiceWorker: true, mpPrefix: 'mp/',
    turnUrls: ['turn:example.test:3478', 'turns:example.test:5349'], turnUsername: 'u', turnCredential: 'c' });
  // Evaluate the emitted config script against the real signaling.js defaults, like the browser does.
  const sigSrc = readFileSync(join(repo, 'web-mp/signaling.js'), 'utf8').match(/window\.gxNetConfig = [\s\S]*?\n\};/)[0];
  const tag = withTurn.match(/<script>try\{\(function\(c,n\)[\s\S]*?<\/script>/)[0].replace(/^<script>|<\/script>$/g, '');
  const win = {}; new Function('window', sigSrc + '\n' + tag)(win);
  const out = JSON.stringify(win.gxNetConfig.iceServers);
  check(out.includes('turn:example.test:3478') && out.includes('turns:example.test:5349') && out.includes('"username":"u"'), 'TURN_URLS/USERNAME/CREDENTIAL end up in gxNetConfig.iceServers');
  check(!/openrelayproject|metered\.ca/.test(out), 'and the shared public openrelayproject TURN is not included');
  check(/stun:stun\.l\.google\.com/.test(out), 'the default STUN servers are kept unless STUN_URLS is given');
  const pageIce = JSON.stringify(await page.evaluate(() => window.gxNetConfig.iceServers));
  if (/openrelayproject/.test(pageIce)) warn('this build uses the SHARED public Open Relay TURN (fine for testing; set TURN_URLS for a public launch)');
  else check(true, 'this build ships its own TURN, not the shared public one');
  let threw = false; try { gameHtml({ turnUrls: ['turn:x:1'] }); } catch { threw = true; }
  check(threw, 'TURN_URLS without a username/credential is refused');
}

// ---- 8. hygiene ----
console.log('\n8. hygiene');
check(pageErrors.length === 0, `no pageerror${pageErrors.length ? ': ' + pageErrors.join(' | ') : ''}`);
check(badResponses.length === 0 && consoleBad.length === 0,
  `no failed same-origin requests${badResponses.length || consoleBad.length ? ': ' + [...badResponses, ...consoleBad].join(' | ') : ''}`);

await browser.close();
if (site) site.close();
console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: site-smoke — ${nChecks} checks, ${failures.length} failing, ${warnings.length} warning(s), ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (failures.length) failures.forEach((f) => console.log('  - ' + f));
process.exit(failures.length ? 1 : 0);
