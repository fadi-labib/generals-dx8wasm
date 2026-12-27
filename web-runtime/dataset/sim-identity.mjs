// SPDX-License-Identifier: GPL-3.0-or-later
// Source-level identity of a simulation build, for the dataset's "may this build play that replay
// back?" check (docs/DATASET.md "Which build can play a replay back").
//
// A replay plays back only on a build whose simulation is bit-identical to the recording one. R1
// compared the wasm SHA-256, which refuses too much: a rebuild whose only change was a comment gave
// a different wasm (line numbers and paths are baked into it) yet extracted a byte-identical state
// file. This identity is computed from what the simulation is built FROM instead:
//
//   code  -- every C/C++ source and header of the engine (Core, GeneralsMD, Dependencies) and of the
//            dx8wasm runtime, with comments removed and whitespace normalised, plus the build files
//            (CMake, engine-shipped data) byte for byte, plus the toolchain (emcc version) and the
//            compile flags from the build tree's CMakeCache. Written next to the wasm by
//            scripts/build-engine.sh at build time, together with the wasm's own hash, so a wasm
//            rebuilt from other sources without a new stamp is detected (stamp.wasm_sha256 differs).
//   data  -- the game-data bundle the page loads (assets.js manifest hash + assets.data size).
//
// It is deliberately conservative: ANY code change outside comments and whitespace changes it,
// including code that cannot affect the simulation (GUI, telemetry). Telling those apart reliably is
// not possible from source, and the cost of a false refusal is a rebuild, while the cost of a false
// accept is only a wasted extraction run: playback compares the recorded CRCs every 100 frames and
// the extractor writes no states for a replay that diverges.
//
// Usage (copy/paste):
//   node web-runtime/dataset/sim-identity.mjs build/wasm-engine-release   (writes the stamp; build-engine.sh does this)
//   node web-runtime/dataset/sim-identity.mjs --print                     (prints the code identity of the working tree)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, isAbsolute, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENG = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const STAMP_NAME = 'sim-identity.json';
const C_EXT = new Set(['.c', '.cc', '.cpp', '.cxx', '.h', '.hh', '.hpp', '.hxx', '.inl']);

// Removes // and /* */ comments (not inside string or character literals, raw strings included),
// collapses runs of spaces/tabs, trims every line and drops empty ones. Newlines between non-empty
// lines are kept, because they end preprocessor directives.
export function normalizeC(src) {
  let out = '';
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i]; const d = src[i + 1];
    if (c === '/' && d === '/') {
      // a line comment ends at the newline; a backslash-newline continues it (as the compiler does)
      i += 2;
      while (i < n && src[i] !== '\n') { if (src[i] === '\\' && src[i + 1] === '\n') i++; i++; }
      continue;
    }
    if (c === '/' && d === '*') {
      const e = src.indexOf('*/', i + 2);
      i = e < 0 ? n : e + 2;
      out += ' ';
      continue;
    }
    if (c === 'R' && d === '"' && !/[A-Za-z0-9_]/.test(src[i - 1] || '')) {
      const open = src.indexOf('(', i + 2);
      if (open > 0 && open - i < 20) {
        const delim = src.slice(i + 2, open);
        const close = src.indexOf(')' + delim + '"', open);
        const end = close < 0 ? n : close + delim.length + 2;
        out += src.slice(i, end); i = end; continue;
      }
    }
    if (c === '"' || (c === "'" && !/[0-9A-Fa-f]/.test(src[i - 1] || ''))) {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') j++; j++; }
      out += src.slice(i, j + 1); i = j + 1; continue;
    }
    out += c; i++;
  }
  return out.split('\n').map((l) => l.replace(/[ \t\r\f\v]+/g, ' ').trim()).filter(Boolean).join('\n');
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
}

// Tracked and untracked-but-not-ignored files under `prefixes` of the repo at `root`.
function listFiles(root, prefixes) {
  const all = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...prefixes], root)
    .split('\0').filter(Boolean);
  return [...new Set(all)].sort();
}

function hashTree(root, prefixes) {
  const h = createHash('sha256');
  let files = 0; let bytes = 0;
  for (const rel of listFiles(root, prefixes)) {
    const p = join(root, rel);
    let buf;
    try { if (!statSync(p).isFile()) continue; buf = readFileSync(p); } catch { continue; }   // deleted in the worktree
    const body = C_EXT.has(extname(rel).toLowerCase()) ? Buffer.from(normalizeC(buf.toString('latin1')), 'latin1') : buf;
    h.update(rel); h.update('\0'); h.update(String(body.length)); h.update('\0'); h.update(body);
    files++; bytes += buf.length;
  }
  return { sha256: h.digest('hex'), files, bytes };
}

function toolchain(buildDir) {
  let emcc = null;
  try { emcc = execFileSync('emcc', ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')[0].trim(); } catch { /* not on PATH */ }
  const flags = {};
  const cache = join(buildDir, 'CMakeCache.txt');
  if (existsSync(cache)) {
    for (const line of readFileSync(cache, 'utf8').split('\n')) {
      const m = line.match(/^(CMAKE_BUILD_TYPE|CMAKE_(?:C|CXX)_FLAGS(?:_[A-Z]+)?|CMAKE_EXE_LINKER_FLAGS(?:_[A-Z]+)?|RTS_[A-Z_]+):[A-Z]+=(.*)$/);
      if (m) flags[m[1]] = m[2];
    }
  }
  return { emcc, flags };
}

// The engine checkout `buildDir` was configured from. Not always the submodule: GX_ENGINE_DIR
// (scripts/build-engine.sh) builds another checkout, such as an upstream sync, into its own tree.
export function engineDir(buildDir) {
  const cache = join(buildDir, 'CMakeCache.txt');
  const home = existsSync(cache) ? readFileSync(cache, 'utf8').match(/^CMAKE_HOME_DIRECTORY:INTERNAL=(.+)$/m)?.[1] : null;
  return home || join(ENG, 'engine', 'GeneralsX');
}

// The code half: what the wasm in `buildDir` was compiled from. Expensive (~38 MB of source);
// computed once per build by build-engine.sh, not per extraction.
export function codeIdentity(buildDir) {
  const engine = hashTree(engineDir(buildDir), ['Core', 'GeneralsMD', 'Dependencies', 'cmake', 'CMakeLists.txt', 'assets']);
  const dxRoot = join(ENG, '..', 'dx8wasm');
  const dx8wasm = existsSync(dxRoot) ? hashTree(dxRoot, ['runtime', 'cmake', 'CMakeLists.txt']) : null;
  const tc = toolchain(buildDir);
  const sha256 = createHash('sha256').update(JSON.stringify({ engine: engine.sha256, dx8wasm: dx8wasm?.sha256 ?? null, tc })).digest('hex');
  return { sha256, engine, dx8wasm, toolchain: tc };
}

// The data half: the bundle serve-game.mjs hands the page (its own build dir first, then the Debug
// tree's, as serve-game does).
export function dataIdentity(buildDir) {
  for (const dir of [join(buildDir, 'GeneralsMD'), join(ENG, 'build', 'wasm-engine', 'GeneralsMD')]) {
    const js = join(dir, 'assets.js'); const data = join(dir, 'assets.data');
    if (existsSync(js) && existsSync(data)) {
      return { assets_js_sha256: createHash('sha256').update(readFileSync(js)).digest('hex'), assets_data_bytes: statSync(data).size };
    }
  }
  return null;
}

export function wasmSha256(buildDir) {
  return createHash('sha256').update(readFileSync(join(buildDir, 'GeneralsMD', 'GeneralsXZH.wasm'))).digest('hex');
}

// The identity of the build in `buildDir` as recorded at build time, checked against its wasm.
// { sha256, code, data, stale } -- `stale` is a reason string when the stamp cannot be trusted.
export function simIdentity(buildDir) {
  const stampPath = join(buildDir, 'GeneralsMD', STAMP_NAME);
  const data = dataIdentity(buildDir);
  if (!existsSync(stampPath)) return { sha256: null, code: null, data, stale: `no ${STAMP_NAME} in ${buildDir} (built before R7, or not by scripts/build-engine.sh)` };
  const stamp = JSON.parse(readFileSync(stampPath, 'utf8'));
  const wasm = wasmSha256(buildDir);
  const stale = stamp.wasm_sha256 !== wasm ? `the wasm was rebuilt after ${STAMP_NAME} was written (stamp ${stamp.wasm_sha256.slice(0, 12)}…, wasm ${wasm.slice(0, 12)}…)` : null;
  const sha256 = createHash('sha256').update(JSON.stringify({ code: stamp.code.sha256, data })).digest('hex');
  return { sha256, code: stamp.code.sha256, data, stale };
}

function main() {
  const arg = process.argv[2];
  if (arg === '--print') { console.log(JSON.stringify(codeIdentity(join(ENG, 'build', 'wasm-engine-release')), null, 2)); return; }
  if (!arg) { console.error('usage: node web-runtime/dataset/sim-identity.mjs <build-dir> | --print'); process.exit(2); }
  const buildDir = isAbsolute(arg) ? arg : join(ENG, arg);
  const out = join(buildDir, 'GeneralsMD', STAMP_NAME);
  const t0 = Date.now();
  const code = codeIdentity(buildDir);
  writeFileSync(out, JSON.stringify({ schema: 1, created: new Date().toISOString(), wasm_sha256: wasmSha256(buildDir), code }, null, 2) + '\n');
  console.log(`sim identity ${code.sha256.slice(0, 16)}… (${code.engine.files} engine + ${code.dx8wasm?.files ?? 0} dx8wasm files, ${Date.now() - t0} ms) -> ${out}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
