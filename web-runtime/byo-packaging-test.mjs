// SPDX-License-Identifier: GPL-3.0-only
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

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo packaging — ${failures.length} failing check(s)`);
process.exit(failures.length ? 1 : 0);
