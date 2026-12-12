// SPDX-License-Identifier: GPL-3.0-or-later
// Reconstruct a wizard-importable "retail folder" from the packed asset bundle.
//
// Why this exists: the packed bundle (assets.data + assets.js manifest) stores every .big
// archive VERBATIM at recorded byte offsets, so it can be unpacked back into the folder shape
// the BYO wizard scans — Zero Hour archives at the root, base-Generals archives under
// ZH_Generals/, loose Data/ files at their own paths. docs/OPEN-ITEMS.md §4b documents this as
// the fallback for when the retail install is gone; on this machine (2026-08-27) the bundle IS
// the only copy, so the fallback is the route.
//
// The layout it writes is the wizard's ground truth (web/byo-groups.js): the base list below
// mirrors GROUPS[*].base exactly — everything else lands at the root, which also matches
// byo-assets.js findFile() (root first, then ZH_Generals/ or Generals/).
//
// Cursors ride the separate cursors.{js,data} bundle when present. Data/WaterPlane cannot be
// recovered here if the bundle predates the 2026-08-07 pack fix that added it — the wizard
// treats loose dirs as optional (byo-assets.js ingest), so the import still works; water
// visuals may miss a texture until a real retail copy provides it.
//
// Usage:
//   node scripts/extract-retail-from-bundle.mjs                 # -> build/asset-work/retail-extract/
//   BUNDLE_DIR=build/wasm-engine/GeneralsMD OUT=... FORCE=1 node scripts/extract-retail-from-bundle.mjs
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE_DIR = process.env.BUNDLE_DIR || join(repo, 'build', 'wasm-engine', 'GeneralsMD');
const OUT = process.env.OUT || join(repo, 'build', 'asset-work', 'retail-extract');

// Mirrors web/byo-groups.js GROUPS[*].base — the wizard looks these up in ZH_Generals/.
const BASE_BIGS = new Set(['Textures.big', 'W3D.big', 'Terrain.big', 'maps.big',
  'Audio.big', 'AudioEnglish.big', 'Speech.big', 'SpeechEnglish.big']);

function manifestOf(jsPath) {
  const js = readFileSync(jsPath, 'utf8');
  const m = js.match(/"files":\s*(\[.*?\}\])/s);
  if (!m) throw new Error(`no file manifest found in ${jsPath}`);
  return JSON.parse(m[1]);
}

async function extractBundle(name, intoLayout) {
  const jsPath = join(BUNDLE_DIR, `${name}.js`);
  const dataPath = join(BUNDLE_DIR, `${name}.data`);
  if (!existsSync(jsPath) || !existsSync(dataPath)) {
    console.log(`warn: ${name}.{js,data} not found in ${BUNDLE_DIR} — skipping`);
    return [];
  }
  const written = [];
  for (const f of manifestOf(jsPath)) {
    const rel = intoLayout(f.filename.replace(/^\//, ''));
    if (!rel) continue;
    const dst = join(OUT, rel);
    mkdirSync(dirname(dst), { recursive: true });
    await pipeline(createReadStream(dataPath, { start: f.start, end: f.end - 1 }),
      createWriteStream(dst));
    const got = statSync(dst).size, want = f.end - f.start;
    if (got !== want) throw new Error(`${rel}: wrote ${got} bytes, manifest says ${want}`);
    written.push({ rel, bytes: got });
  }
  return written;
}

if (existsSync(OUT) && readdirSync(OUT).length && process.env.FORCE !== '1') {
  console.error(`refusing to write into non-empty ${OUT} (set FORCE=1 to allow)`);
  process.exit(2);
}

const all = [];
// Archives + loose Data/ files from the main bundle. Base-game archives go under ZH_Generals/
// (the wizard's expected subfolder); every other path is kept as-is.
all.push(...await extractBundle('assets', (rel) =>
  BASE_BIGS.has(rel) ? `ZH_Generals/${rel}` : rel));
// Cursor art from its own small bundle (paths are already Data/Cursors/...).
all.push(...await extractBundle('cursors', (rel) => rel));

const bigs = all.filter(w => w.rel.toLowerCase().endsWith('.big'));
const total = all.reduce((s, w) => s + w.bytes, 0);
console.log(`\nwrote ${all.length} files (${(total / 1048576 / 1024).toFixed(2)} GiB) to ${OUT}`);
console.log(`  archives: ${bigs.length} (${bigs.filter(w => w.rel.startsWith('ZH_Generals/')).length} under ZH_Generals/)`);
console.log(`  loose:    ${all.length - bigs.length} files`);
if (!existsSync(join(OUT, 'Data', 'WaterPlane')))
  console.log('  note: Data/WaterPlane not in this bundle (pre-2026-08-07 pack) — optional for the wizard');
console.log(`\nverify against the wizard: node web-runtime/verify-byo-folder.mjs "${OUT}"`);
