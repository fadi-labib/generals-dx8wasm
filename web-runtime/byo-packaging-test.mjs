// SPDX-License-Identifier: GPL-3.0-or-later
// Packaging gate. A missing file here is a 404 at runtime that looks like "the wizard never
// appeared", and script ORDER is load-bearing: byo-assets.js must come after the inline
// `var Module={...}` block (a bare var, which clobbers window.Module) and before
// GeneralsXZH.js, and the wizard's dependencies must precede it.
//
// Prereq: BYO=1 node scripts/build-static.mjs
// Usage:  node web-runtime/byo-packaging-test.mjs
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.env.DIST || join(repo, 'dist', 'GeneralsMD');

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const NEEDED = ['byo-assets.js', 'byo-groups.js', 'byo-manifest.js', 'byo-handle.js',
  'byo-wizard.js', 'byo-wizard-steps.js'];
for (const f of NEEDED) check(existsSync(join(DIST, f)), `${f} is in the build`);

const html = readFileSync(join(DIST, 'index.html'), 'utf8');
const at = (needle) => html.indexOf(needle);

for (const f of NEEDED) check(at(f) >= 0, `${f} is referenced by index.html`);

check(at('var Module=') < at('byo-assets.js'),
  'byo-assets.js loads AFTER the inline Module block (a bare var would clobber it)');
check(at('byo-assets.js') < at('GeneralsXZH.js'),
  'byo-assets.js loads BEFORE the engine');
for (const dep of ['byo-groups.js', 'byo-manifest.js', 'byo-handle.js', 'byo-wizard.js', 'byo-wizard-steps.js'])
  check(at(dep) < at('byo-assets.js'), `${dep} loads before byo-assets.js`);

for (const f of NEEDED)
  check(readFileSync(join(repo, 'web', f), 'utf8').startsWith('// SPDX-License-Identifier:'),
    `web/${f} carries an SPDX header (scripts/ci.sh requires it)`);

// --- favicon: the game's own icon, and it must reach BOTH builds ---------------------------
// The static build copies its own set while serve-game.mjs serves from an ALLOWLIST, so a new
// page asset lands in one and 404s in the other (`GT-03` — gl-backend.js did exactly that, and
// the failure is silent). Assert the dist copy here and the served copy in the bundled build,
// and that the bytes are the engine's, not something regenerated or a placeholder.
const ICO = join(repo, 'engine', 'GeneralsX', 'GeneralsMD', 'Code', 'Main', 'Generals.ico');
check(existsSync(join(DIST, 'favicon.ico')), 'favicon.ico is in the build');
check(/<link rel="icon" href="favicon\.ico">/.test(html),
  'index.html links the favicon (the BYO page lives under /GeneralsMD/, not the site root, so a ' +
  'browser would not find it by convention)');
if (existsSync(ICO) && existsSync(join(DIST, 'favicon.ico'))) {
  const a = readFileSync(ICO), b = readFileSync(join(DIST, 'favicon.ico'));
  check(a.equals(b), 'the favicon is byte-identical to the GPL-3.0 engine icon');
  // Sanity on the source itself: an .ico starts 00 00 01 00 and then a little-endian image count.
  check(a[0] === 0 && a[1] === 0 && a[2] === 1 && a[3] === 0 && a.readUInt16LE(4) > 0,
    `the engine icon is a real .ico with ${a.readUInt16LE(4)} image(s)`);
}

// --- PWA: installable, and pointing at the right page --------------------------------------
// The manifest MUST use relative URLs. One file serves both builds — the bundled page is at the
// site root, the BYO page under /GeneralsMD/ — so an absolute "start_url": "/" would install an
// app that opens the wrong one (or nothing) for BYO. That is the failure this asserts.
check(existsSync(join(DIST, 'manifest.webmanifest')), 'manifest.webmanifest is in the build');
check(existsSync(join(DIST, 'icon-512.png')), 'icon-512.png is in the build');
check(/<link rel="manifest" href="manifest\.webmanifest">/.test(html), 'index.html links the manifest');
if (existsSync(join(DIST, 'manifest.webmanifest'))) {
  const mf = JSON.parse(readFileSync(join(DIST, 'manifest.webmanifest'), 'utf8'));
  check(!String(mf.start_url).startsWith('/') && !String(mf.scope).startsWith('/'),
    `start_url and scope are relative, so the same manifest works at / and at /GeneralsMD/ ` +
    `(got ${JSON.stringify(mf.start_url)} / ${JSON.stringify(mf.scope)})`);
  const icons = mf.icons || [];
  check(icons.length > 0 && icons.every((i) => !String(i.src).startsWith('/')),
    'icon srcs are relative too');
  check(icons.some((i) => i.sizes === '512x512'), 'ships a 512px icon (installable on Android/desktop)');
  for (const i of icons)
    check(existsSync(join(DIST, i.src)), `the manifest's icon "${i.src}" actually exists in the build`);
  // Honesty, not branding: EA's licence asks that modified versions not be identified as the
  // original program, and this is a port using GeneralsX's art. The installed app says so.
  check(/generalsx/i.test(mf.name) || /generalsx/i.test(mf.short_name),
    'the installed app is named as GeneralsX, not as the original game');
}

// The page lives at /GeneralsMD/, so a deployment's root URL is the first thing a person
// types and the first thing that 404s — which is exactly how it surfaced, live, on
// generals.fadilabib.com. The build must ship a root redirect so the site root lands on the
// game on ANY static host (meta refresh, not vercel.json, so it is host-agnostic).
{
  const rootIndex = join(dirname(DIST), 'index.html');
  check(existsSync(rootIndex), 'the dist ROOT has an index.html (the site root must not 404)');
  if (existsSync(rootIndex)) {
    const root = readFileSync(rootIndex, 'utf8');
    check(/url=GeneralsMD\//.test(root) || /location\.replace\(.GeneralsMD\//.test(root),
      'the root index redirects to GeneralsMD/ (relative, so it works under any prefix)');
  }
}

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo packaging — ${failures.length} failing check(s)`);
process.exit(failures.length ? 1 : 0);
