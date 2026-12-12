#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Build a stand-in "Zero Hour install" folder so the BYO first-run wizard can be walked end to
// end on a machine with no retail game data.
//
// WHY THIS IS SOUND, and exactly where it stops being sound.
// The wizard never reads a byte of archive content. scanFolder() in web/byo-assets.js is
// metadata-only by design ("getFile() is metadata-only, so scanning ~22 archives reads no
// bytes"), ingest() copies files verbatim without inspecting them, and web/byo-manifest.js:9 is
// explicit that verify() "compares byte SIZES only". There is no BIGF magic check and no minimum
// size anywhere in the path. So a folder holding correctly-NAMED files of any size exercises the
// real code for: the capability probe, the folder picker and permission grant, the scan, group
// detection, the size arithmetic every screen quotes, preset selection, the OPFS write with its
// progress bar, the manifest, the boot-time verify, the repair flow and the manage flow.
//
// It does NOT make the game playable. The engine needs real archives to reach a menu, so the
// final boot will fail inside the engine -- AFTER the wizard has done its whole job. That is the
// same boundary web-runtime/byo-mount-test.mjs draws for itself: "The engine will not get far
// without real .big archives -- that is fine and expected."
//
// Usage:
//   node scripts/make-fake-zh.mjs                          # ~2 MB, fast, tests all the logic
//   node scripts/make-fake-zh.mjs --scale real             # ~2.900 GB, the real import experience
//   node scripts/make-fake-zh.mjs --missing MapsZH.big     # exercises the missing/repair paths
//   node scripts/make-fake-zh.mjs --no-base                # a ZH-only install, no base subfolder
//   node scripts/make-fake-zh.mjs --out ~/fake-zh --force
import { mkdirSync, readFileSync, rmSync, existsSync, openSync, writeSync, closeSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { runInNewContext } from 'node:vm';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- read the REAL group definitions, so this cannot drift from the wizard ----
// web/byo-groups.js is a browser IIFE that assigns window.GXByoGroups. Run it in a bare vm
// context holding just a `window` and it yields the live definitions -- which keeps this
// generator honest when the groups change, instead of duplicating the archive list here.
// The input is a tracked file in this repo, not user input; nothing is interpolated into it.
const win = {};
runInNewContext(readFileSync(join(repo, 'web', 'byo-groups.js'), 'utf8'), { window: win });
const { GROUPS } = win.GXByoGroups;

// ---- approximate retail sizes ----
// APPROXIMATE, not measured -- no retail install was available here. They exist so `--scale real`
// totals something near a genuine import (~2.9 GB) and the progress bar and quota gate get a
// realistic workout. The wizard shows sizes from the PLAYER's copy, never a table baked into the
// app, so exact fidelity is not required for any screen to be correct.
const MB = 1048576;
const REAL_MB = {
  'INIZH.big': 9, 'EnglishZH.big': 6, 'W3DEnglishZH.big': 1, 'WindowZH.big': 3,
  'TexturesZH.big': 220, 'TerrainZH.big': 90,
  'W3DZH.big': 180, 'MapsZH.big': 60,
  'Textures.big': 300, 'W3D.big': 180, 'Terrain.big': 100, 'maps.big': 40,
  'AudioZH.big': 30, 'AudioEnglishZH.big': 90, 'MusicZH.big': 90, 'Music.big': 152,
  'Audio.big': 25, 'AudioEnglish.big': 80,
  'SpeechZH.big': 130, 'SpeechEnglishZH.big': 130, 'Speech.big': 100, 'SpeechEnglish.big': 100,
};

// ---- args ----
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const has = (name) => argv.includes(name);

const OUT = arg('--out', join(homedir(), 'fake-zh')).replace(/^~(?=$|\/)/, homedir());
const SCALE = arg('--scale', 'tiny');
const MISSING = new Set((arg('--missing', '') || '').split(',').map((s) => s.trim()).filter(Boolean));
const NO_BASE = has('--no-base');
const FORCE = has('--force');
const BIKS = Number(arg('--biks', '3'));

if (!['tiny', 'real'].includes(SCALE)) {
  console.error(`--scale must be "tiny" or "real" (got "${SCALE}")`); process.exit(1);
}

// Refuse to write into anything that looks like a REAL install. docs/HARNESS-TRAPS.md §5 makes
// the retail tree read-only source data, and bigtool.py already guards its own output this way.
for (const sentinel of ['Generals.exe', 'GeneralsZH.exe', '__Installer', 'INIZH.big']) {
  if (existsSync(join(OUT, sentinel)) && !FORCE) {
    console.error(`REFUSING to write into ${OUT}: it contains ${sentinel} and looks like a real`);
    console.error(`install. Pick another --out. (--force overrides, but do not point it at retail data.)`);
    process.exit(1);
  }
}

if (existsSync(OUT)) {
  if (!FORCE) { console.error(`${OUT} already exists. Re-run with --force to replace it.`); process.exit(1); }
  rmSync(OUT, { recursive: true, force: true });
}

// ---- write ----
// Files are sparse where the filesystem allows it: seek to size-1 and write one byte. `--scale
// real` then costs ~0 disk here while File.size still reports the full length, which is all the
// wizard reads. The browser materialises real (zero) bytes when it copies into OPFS, so the OPFS
// side of a `--scale real` run does consume the full ~2.9 GB -- that is the point of that mode.
function makeFile(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  const header = Buffer.from(
    `NOT A REAL .BIG ARCHIVE. Generated by scripts/make-fake-zh.mjs for BYO wizard testing.\n` +
    `The wizard never reads archive contents (metadata only), so this is enough to drive it.\n` +
    `The game engine WILL NOT boot on this data.\n`);
  const fd = openSync(path, 'w');
  try {
    writeSync(fd, header, 0, Math.min(header.length, bytes), 0);
    if (bytes > header.length) writeSync(fd, Buffer.alloc(1), 0, 1, bytes - 1); // sparse tail
  } finally { closeSync(fd); }
}

const sizeOf = (name) => (SCALE === 'real' ? (REAL_MB[name] ?? 20) * MB : 64 * 1024);

mkdirSync(OUT, { recursive: true });
let wrote = 0, bytes = 0, skipped = [];

for (const id of Object.keys(GROUPS)) {
  const g = GROUPS[id];
  for (const name of g.zh) {
    if (MISSING.has(name)) { skipped.push(name); continue; }
    makeFile(join(OUT, name), sizeOf(name)); wrote++; bytes += sizeOf(name);
  }
  if (NO_BASE) continue;
  for (const name of g.base) {
    if (MISSING.has(name)) { skipped.push(name); continue; }
    // findFile() looks in the root first, then ZH_Generals/ then Generals/. Base archives belong
    // in the subfolder -- that is the Zero-Hour-over-Generals layout scanFolder detects.
    makeFile(join(OUT, 'ZH_Generals', name), sizeOf(name)); wrote++; bytes += sizeOf(name);
  }
}

// Loose Data/Scripts -- ingest() copies these unconditionally and the skirmish AI needs them, so
// leaving them out would make every install look subtly incomplete.
for (const n of ['SkirmishScripts.scb', 'Scripts.scb', 'MultiplayerScripts.scb']) {
  makeFile(join(OUT, 'Data', 'Scripts', n), 8 * 1024); wrote++; bytes += 8 * 1024;
}

// .bik cinematics: not a group any more, but scanFolder still counts and reports them, and the
// review screen quotes that count. Zero of them is a different screen from three.
for (let i = 0; i < BIKS; i++) {
  makeFile(join(OUT, `Movie${i + 1}.bik`), SCALE === 'real' ? 40 * MB : 32 * 1024);
  wrote++; bytes += SCALE === 'real' ? 40 * MB : 32 * 1024;
}

// ---- self-check against the real group definitions ----
// A fixture that silently misses a required archive would send you to the wrong screen and look
// like a wizard bug. Assert the folder satisfies what scanFolder will look for.
let problems = 0;
for (const id of Object.keys(GROUPS)) {
  const g = GROUPS[id];
  for (const name of g.zh) {
    const want = !MISSING.has(name);
    if (want !== existsSync(join(OUT, name))) { console.error(`  MISMATCH root/${name}`); problems++; }
  }
  for (const name of g.base) {
    const want = !MISSING.has(name) && !NO_BASE;
    if (want !== existsSync(join(OUT, 'ZH_Generals', name))) {
      console.error(`  MISMATCH ZH_Generals/${name}`); problems++;
    }
  }
}

const GB = 1073741824;
console.log(`fake Zero Hour install -> ${OUT}`);
console.log(`  ${wrote} files, ${(bytes / GB).toFixed(3)} GB apparent (sparse on disk)`);
console.log(`  scale=${SCALE}  base-subfolder=${NO_BASE ? 'no' : 'ZH_Generals/'}  .bik=${BIKS}`);
if (skipped.length) console.log(`  deliberately missing: ${skipped.join(', ')}`);
console.log(`  self-check: ${problems === 0 ? 'OK — matches web/byo-groups.js' : problems + ' MISMATCH(es)'}`);
console.log(`\nPoint the wizard's folder picker at:  ${OUT}`);
console.log(`The wizard will complete. The ENGINE will not boot — these are not real archives.`);
if (problems) process.exit(1);
