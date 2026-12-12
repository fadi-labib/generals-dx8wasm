// SPDX-License-Identifier: GPL-3.0-or-later
// M3.6 regression: build the Zero Hour wasm target and assert the artifact links.
// Green means the whole GeneralsX engine compiles + links against dx8wasm under
// Emscripten. Running the binary is a later plan.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = process.env.ZH_TARGET || 'z_generals';
execFileSync('bash', [join(repo, 'scripts', 'build-engine.sh'), TARGET], { stdio: 'inherit' });

// Find the .wasm the app target emits under the build dir.
function findWasm(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { const r = findWasm(p); if (r) return r; }
    else if (e.name.endsWith('.wasm')) return p;
  }
  return null;
}
const wasm = findWasm(join(repo, 'build', 'wasm-engine'));
assert.ok(wasm && existsSync(wasm), 'no .wasm artifact produced - link failed');
const mb = (statSync(wasm).size / (1024 * 1024)).toFixed(1);
console.log(`ok - ZH engine links: ${wasm} (${mb} MB)`);
