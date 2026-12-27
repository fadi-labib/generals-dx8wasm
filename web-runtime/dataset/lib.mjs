// SPDX-License-Identifier: GPL-3.0-or-later
// Shared plumbing for the gameplay-dataset tools (docs/DATASET.md): serve-game lifecycle, reading
// a MEMFS file out of a live page in chunks, the build stamp, and an independent .rep parser.
//
// The .rep parser here is deliberately NOT the engine's: dataset-r1-test.mjs compares the commands
// the engine reports it fed the simulation during playback (-statedump) against what this parser
// reads straight from the file. If both came from the same code the comparison could not fail.
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { engineDir, simIdentity } from './sim-identity.mjs';

export const ENG = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const BUILD_DIR = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
export const REPLAY_PATH = '/gxuser/Replays/00000000.rep';   // RecorderClass::lastReplayFileName
export const DECISIONS_PATH = '/tmp/gxdataset/decisions.ndjson';   // DatasetDump.cpp kDecisionPath
export const STATE_PATH = '/tmp/gxdataset/states.ndjson';    // DatasetDump.cpp kDumpPath

// Uncapped rendering: logic runs once per rendered frame under -aivsai and under replay
// fast-forward, so the frame-rate limit IS the simulation speed (AB-23/AB-24 flags).
export const FAST_CHROME_FLAGS = '--disable-gpu-vsync --disable-frame-rate-limit';

export function requireGpu(name) {
  if (!process.env.CAPGPU && !process.env.GX_ALLOW_SWIFTSHADER) {
    console.error(`${name}: refusing to run without CAPGPU=1 -- headless SwiftShader runs the game at ` +
      `~5 FPS, which makes a match take hours. Set GX_ALLOW_SWIFTSHADER=1 to override deliberately.`);
    process.exit(2);
  }
}

export function startServer(port, { map, extra }) {
  const env = { ...process.env, PORT: String(port), GX_BUILD_DIR: BUILD_DIR };
  if (map) env.MAP = map; else delete env.MAP;
  if (extra) env.EXTRA = extra; else delete env.EXTRA;
  delete env.AUTO_PORT;
  const child = spawn('node', ['scripts/serve-game.mjs'], { cwd: ENG, env, stdio: 'pipe' });
  const lines = [];
  child.stdout.on('data', (d) => lines.push(String(d)));
  child.stderr.on('data', (d) => lines.push(String(d)));
  return { child, lines, url: `http://127.0.0.1:${port}/` };
}

// Checks OUR child first, then HTTP: a squatter on the port answers curl instantly (HARNESS-TRAPS §4).
export async function waitForServerUp(server, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  await sleep(200);
  while (Date.now() < deadline) {
    if (server.child.exitCode !== null || server.child.signalCode !== null) {
      throw new Error(`serve-game.mjs (${server.url}) exited before it came up (code=${server.child.exitCode}) ` +
        `-- port collision or missing build. Output:\n${server.lines.join('') || '(none)'}`);
    }
    try { const r = await fetch(server.url); if (r.status) return; } catch { /* not yet */ }
    await sleep(250);
  }
  throw new Error(`serve-game.mjs (${server.url}) never answered within ${timeoutMs}ms`);
}

export async function stopServer(server) {
  try { server.child.kill('SIGKILL'); } catch { /* gone */ }
  await sleep(300);
}

// cdp-session's send() has no timeout of its own; a dead page would hang the harness and Node
// would exit 0 with no verdict. Race every session against a hard deadline.
export function withDeadline(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not finish within ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function evalValue(send, sessionId, expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
  return r?.result?.value;
}

// Reads a MEMFS file out of the live page in base64 chunks (a whole match of state is tens of MB;
// one Runtime.evaluate string of that size is fragile). Returns a Buffer, or null if absent.
export async function readPageFile(send, sessionId, path, chunk = 4 << 20) {
  const len = await evalValue(send, sessionId, `(() => { try {
      window.__gxdsFile = window.Module.FS.readFile(${JSON.stringify(path)});
      return window.__gxdsFile.length; } catch (e) { return -1; } })()`);
  if (typeof len !== 'number' || len < 0) return null;
  const parts = [];
  for (let off = 0; off < len; off += chunk) {
    const b64 = await evalValue(send, sessionId, `(() => {
      const b = window.__gxdsFile.subarray(${off}, ${Math.min(len, off + chunk)});
      let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
      return btoa(s); })()`);
    parts.push(Buffer.from(b64, 'base64'));
  }
  await evalValue(send, sessionId, 'delete window.__gxdsFile; 0');
  const buf = Buffer.concat(parts);
  if (buf.length !== len) throw new Error(`readPageFile(${path}): got ${buf.length} of ${len} bytes`);
  return buf;
}

function git(args, cwd) {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return null; }
}
function repoStamp(dir) {
  if (!existsSync(dir)) return null;
  const rev = git(['rev-parse', 'HEAD'], dir);
  const dirty = git(['status', '--porcelain', '--untracked-files=no'], dir);
  return rev ? { rev, dirty: !!dirty } : null;
}

// Which build recorded a replay. `sim_identity` is what decides whether another build may play it
// back (sim-identity.mjs: the sources the wasm was built from, comments ignored, plus the game
// data); the git revisions say how to rebuild it; the wasm hash is kept for the record.
export function buildStamp() {
  const wasm = join(ENG, BUILD_DIR, 'GeneralsMD', 'GeneralsXZH.wasm');
  const id = simIdentity(join(ENG, BUILD_DIR));
  return {
    game: repoStamp(ENG),
    engine: repoStamp(engineDir(join(ENG, BUILD_DIR))),
    dx8wasm: repoStamp(join(ENG, '..', 'dx8wasm')),
    build_dir: BUILD_DIR,
    wasm_sha256: createHash('sha256').update(readFileSync(wasm)).digest('hex'),
    sim_identity: id.stale ? null : id.sha256,
    sim_identity_parts: { code: id.code, data: id.data },
    ...(id.stale ? { sim_identity_unavailable: id.stale } : {}),
  };
}

// May the current build play back a replay recorded by `recorded` (a sidecar's `build`)?
// Returns null if yes, else the reason. Sidecars from before R7 carry no sim_identity and fall back
// to the old exact-wasm rule.
export function buildMismatch(recorded, now = buildStamp()) {
  if (!recorded) return 'the sidecar has no build stamp';
  if (recorded.sim_identity) {
    if (!now.sim_identity) return `this build has no usable source identity (${now.sim_identity_unavailable}); rebuild with scripts/build-engine.sh`;
    if (recorded.sim_identity === now.sim_identity) return null;
    const parts = [];
    if (recorded.sim_identity_parts?.code !== now.sim_identity_parts?.code) parts.push('engine/runtime code or toolchain');
    if (JSON.stringify(recorded.sim_identity_parts?.data) !== JSON.stringify(now.sim_identity_parts?.data)) parts.push('game data bundle');
    return `recorded by sim identity ${recorded.sim_identity.slice(0, 12)}…, this build is ${now.sim_identity.slice(0, 12)}… ` +
      `(differs in: ${parts.join(', ') || 'unknown'}); rebuild at the sidecar's engine revision ${recorded.engine?.rev?.slice(0, 9) ?? '?'}`;
  }
  if (recorded.wasm_sha256 === now.wasm_sha256) return null;
  return `recorded by wasm ${recorded.wasm_sha256?.slice(0, 12)}… (a pre-R7 sidecar without a source identity), this build is ` +
    `${now.wasm_sha256.slice(0, 12)}…; rebuild at the sidecar's engine revision`;
}

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// ---------------------------------------------------------------------------------------------
// .rep parser (layout: RecorderClass::startRecording / writeToFile / readReplayHeader).
// ---------------------------------------------------------------------------------------------
const ARG_SIZE = { 0: 4, 1: 4, 2: 1, 3: 4, 4: 4, 5: 4, 6: 12, 7: 8, 8: 16, 9: 4, 10: 2 };

export function parseReplay(buf) {
  let o = 0;
  const sig = buf.toString('latin1', 0, 6); o = 6;
  if (sig !== 'GENREP' && sig !== 'GX60Z4') throw new Error(`not a replay (signature ${JSON.stringify(sig)})`);
  const startTime = buf.readInt32LE(o); o += 4;
  const endTime = buf.readInt32LE(o); o += 4;
  const frameCount = buf.readUInt32LE(o); o += 4;
  const desync = buf[o++]; const quitEarly = buf[o++];
  o += 8; // per-slot disconnect flags
  const u16z = () => { let s = ''; for (;;) { const c = buf.readUInt16LE(o); o += 2; if (!c) return s; s += String.fromCharCode(c); } };
  const asciiz = () => { const e = buf.indexOf(0, o); const s = buf.toString('latin1', o, e); o = e + 1; return s; };
  const replayName = u16z();
  o += 16; // SYSTEMTIME
  const version = u16z(); const versionTime = u16z();
  const versionNumber = buf.readUInt32LE(o); o += 4;
  const exeCRC = buf.readUInt32LE(o); o += 4;
  const iniCRC = buf.readUInt32LE(o); o += 4;
  const gameOptions = asciiz();
  const localIndex = Number(asciiz());
  const difficulty = buf.readInt32LE(o); o += 4;
  const gameMode = buf.readInt32LE(o); o += 4;
  const rankPoints = buf.readInt32LE(o); o += 4;
  const maxFPS = buf.readInt32LE(o); o += 4;
  const header = { signature: sig, startTime, endTime, frameCount, desync, quitEarly, replayName, version,
    versionTime, versionNumber, exeCRC, iniCRC, gameOptions, localIndex, difficulty, gameMode, rankPoints, maxFPS,
    headerBytes: o };

  const commands = [];
  let truncated = false;
  while (o < buf.length) {
    if (o + 13 > buf.length) { truncated = true; break; }
    const frame = buf.readUInt32LE(o);
    const type = buf.readInt32LE(o + 4);
    const player = buf.readInt32LE(o + 8);
    const numTypes = buf[o + 12];
    let p = o + 13;
    let argBytes = 0; let nargs = 0;
    for (let i = 0; i < numTypes; i++) {
      const t = buf[p]; const n = buf[p + 1]; p += 2;
      if (!(t in ARG_SIZE)) throw new Error(`unknown argument type ${t} at byte ${o}`);
      argBytes += ARG_SIZE[t] * n; nargs += n;
    }
    if (p + argBytes > buf.length) { truncated = true; break; }
    commands.push({ frame, type, player, nargs, offset: o, argOffset: p });
    o = p + argBytes;
  }
  return { header, commands, truncated };
}

// The slot list ("M=...;MC=...;SD=<seed>;S=<slot>:<slot>:...;") as recorded, the replay's own
// statement of map, seed and slots. Only the fields the dataset uses are decoded.
export function parseGameOptions(s) {
  const out = { raw: s };
  for (const kv of s.split(';')) {
    const i = kv.indexOf('=');
    if (i < 0) continue;
    const k = kv.slice(0, i); const v = kv.slice(i + 1);
    if (k === 'M') out.map = v.replace(/^\d+/, '');
    else if (k === 'SD') out.seed = Number(v);
    else if (k === 'S') out.slots = v.split(':').filter(Boolean);
  }
  return out;
}
