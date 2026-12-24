// SPDX-License-Identifier: GPL-3.0-or-later
// Determinism gate: a replay recorded by this build must replay identically in it.
//
// The engine already CRCs the simulation and, during -replay playback, compares it against
// the live one; a divergence logs replay.crc_mismatch via telemetry (Recorder.cpp, ~line
// 1151). That check has existed for years — it was simply unobservable on wasm, because the
// report went to a stderr the browser cannot see. So the assertion here is: zero mismatch
// records, over a playback long enough to have actually compared anything, with several
// independent guards against a gate that would pass by having checked nothing (see
// assertSpineSane()/assertPhase2Sane() below, and the screenshot check in runPlayback()).
//
// The CRC cadence, precisely (this matters for the frame-count guard below): under
// __EMSCRIPTEN__, GameLogic.cpp:3856 generates a CRC message every
// `TheGameInfo->getCRCInterval() * 6` frames, not every getCRCInterval() frames -- a skirmish
// is recorded with CRCInterval=100 (Recorder.cpp:619/627), so CRC messages actually appear
// every 600 logic frames, and Recorder.cpp:1112 additionally skips the frame-0 message. A
// >200-frame playback (an earlier, wrong version of this guard) would therefore pass having
// compared NOTHING -- exactly the vacuity this file exists to prevent.
//
// Phase 1 (record): boot a skirmish directly (`-file <map>`, no -skirmishonly needed — see
// coverage-dump-test.mjs's own `skirmish` scenario, which this borrows MAP/waitMs from
// verbatim), let it run ~90s of active play, then read the replay straight out of the live
// page's MEMFS. RecorderClass::startRecording() always (over)writes a fixed filename —
// "00000000.rep" (Recorder.cpp's `lastReplayFileName`), under getPath_UserData()+"Replays/",
// which on wasm is /gxuser/Replays/ (GlobalData.cpp). No IndexedDB round-trip is needed to
// get the bytes out: MEMFS already reflects every flushed write within the same live session,
// and RecorderClass::updateRecord() flushes on every frame that appends a network message
// (i.e. almost every active frame), so Module.FS.readFile() sees a well-formed *prefix* of the
// full stream — a sequence of complete records with no trailing partial one, because writes
// are flushed synchronously as whole records. We deliberately do NOT drive the in-game quit
// menu to get a "clean" stopRecording(): RecorderClass::readNextFrame()/appendNextCommand()
// both already treat short reads as ordinary end-of-stream (Recorder.cpp ~1393-1425, calling
// stopPlayback() rather than asserting), and RecorderClass::isPlaybackInProgress() tracks
// m_nextFrame from the command stream itself, never from the header's frameCount field — so
// an unfinalized header (frameCount/endTime left at their reserved-zero placeholders) does not
// stop playback from reading and CRC-checking every command that was actually flushed. This
// was verified by reading Recorder.cpp directly (see the report for line numbers), not assumed.
//
// Phase 2 (playback): boot a *fresh* headless Chrome profile (a fresh IDBFS, so the recorded
// file is not there unless we put it there) with EXTRA='-replay 00000000.rep', and inject the
// recorded bytes into /gxuser/Replays/00000000.rep before the engine's main() runs — i.e.
// before GameMain() -> ReplaySimulation::simulateReplays() -> RecorderClass::playbackFile()
// opens that path. withSession() always navigates once internally before handing control to
// the callback, so there is no hook point to register a script "before the page's own scripts
// run" through it alone. The workaround used here, entirely within this file (cdp-session.mjs
// is off limits): pass it 'about:blank' (already there — a no-op navigation), then inside the
// callback call CDP's Page.addScriptToEvaluateOnNewDocument with our injector source, and only
// THEN navigate (again, ourselves) to the real game URL. That guarantees our injector runs
// before every script tag in web/game-html.mjs, including user-data.js, which is exactly the
// ordering /gxuser needs: our injector's own Module.preRun entry (added via
// Module.addRunDependency, mirroring user-data.js's own pattern) waits for
// window.gxUserDataState to leave 'pending' before writing the file, so it never races the
// IDBFS mount taking over the /gxuser subtree. See web/user-data.js for that state machine.
//
// Phase 3 (assert): see assertSpineSane()/assertPhase2Sane() below for the exact four-way guard
// against a false pass (malformed==0, dropped==0 via absence of tel.dropped, seq contiguity,
// and frame.logic/frame.client presence + count -- the last leg exists because absence of
// tel.dropped only proves no loss was pending, never that the pump ran at all).
//
// What seq-contiguity does NOT cover: a missing TAIL. The drain leaves a record queued when it
// doesn't fit in one flush (../dx8wasm/runtime/telemetry/telemetry.cpp's dx8wasm_tel_pump(),
// ~line 249), and this harness kills Chrome right after its fixed wait -- so a record emitted in
// the final seconds (in particular a replay.crc_mismatch from a divergence near the very end of
// the run) can be sitting queued, undelivered, when the page dies. `seq` contiguity only proves
// nothing was lost BETWEEN the first and last record this harness actually saw; it cannot see a
// gap after the last one. This is accepted as a residual gap, not fixed here.
//
// Operational note for whoever runs this concurrently (e.g. two CI jobs, or two engineers on the
// same box): RECORD_PORT/PLAYBACK_PORT/CACHE_FILE all default to FIXED values. Two sessions
// running with defaults WILL collide -- observed directly during this file's own development as
// a silent early-return (a few log lines, then nothing, exit 0, no PASS/FAIL) when a second
// session's `record`/`playback` reused the first session's port and/or cache file mid-run. Pass
// distinct `RECORD_PORT`/`PLAYBACK_PORT`/`CACHE_FILE` env vars per concurrent session; this is
// not optional hygiene once more than one session touches this gate at a time.
//
// Usage:
//   CAPGPU=1 node web-runtime/replay-determinism-test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { withSession } from '../scripts/cdp-session.mjs';

// Repo root, resolved from this file -- never a hardcoded absolute path.
// See docs/archive/RESULTS-2026-08-06-hardcoded-paths.md.
const ENG = join(dirname(fileURLToPath(import.meta.url)), '..');

// The telemetry reducer lives in the SIBLING dx8wasm checkout -- deliberately not vendored: it
// is coupled to the telemetry format dx8wasm emits, so a copy here would silently diverge the
// first time the format moved. The sibling layout is already this repo's standing contract
// (scripts/build-engine.sh passes -DDX8WASM_DIR="$PWD/../dx8wasm" to build the engine at all);
// what was wrong until 2026-08-09 was the FAILURE MODE: a bare static import of
// ../../dx8wasm/... dies with an ESM resolution stack trace that reads like a bug in this file
// (the HP-05 class). Preflight it like the playwright preflight (HP-09): check, then explain.
const REDUCER = join(ENG, '..', 'dx8wasm', 'web-runtime', 'otel', 'ndjson-to-otel.mjs');
if (!existsSync(REDUCER)) {
  console.error(
    `replay-determinism-test.mjs: missing sibling checkout: ${REDUCER}\n` +
    `  This repo expects dx8wasm checked out BESIDE it (the engine build has the same\n` +
    `  dependency via -DDX8WASM_DIR in scripts/build-engine.sh). Fix:\n` +
    `    git -C "${join(ENG, '..')}" clone git@github.com:fadi-labib/dx8wasm.git\n` +
    `  Failing now, before the ~150 s boot, rather than as an import stack trace.`);
  process.exit(2);
}
const { reduce } = await import(REDUCER);
const BUILD_DIR = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A cache written by phase 1 has no build identity of its own -- a .rep recorded against a
// DIFFERENT wasm build would be accepted silently by phase 2, producing either a spurious
// divergence (false FAIL, if the sim genuinely differs) or a header rejection that lands
// straight in the "gate passes with nothing replayed" failure mode this file guards against
// elsewhere (see the screenshot check below). Fingerprint the actual engine binary the record
// boot ran against, and refuse to play a cached recording back against a different one.
function buildFingerprint() {
  const wasmPath = join(ENG, BUILD_DIR, 'GeneralsMD', 'GeneralsXZH.wasm');
  const buf = readFileSync(wasmPath);
  const st = statSync(wasmPath);
  return {
    path: wasmPath,
    size: st.size,
    mtimeMs: st.mtimeMs,
    sha256: createHash('sha256').update(buf).digest('hex'),
  };
}

if (!process.env.CAPGPU && !process.env.GX_ALLOW_SWIFTSHADER) {
  console.error('replay-determinism-test.mjs: refusing to run without CAPGPU=1 -- this gate ' +
    'must be verified on a real GPU. Set GX_ALLOW_SWIFTSHADER=1 to override deliberately.');
  process.exit(2);
}

// Same map + wait budget as coverage-dump-test.mjs's `skirmish` scenario (Task-adjacent, proven
// to reach "~90s+ in-game: terrain, units, HUD, particles" in that time on this build).
const MAP = 'Maps\\Alpine Assault.map';
const RECORD_PORT = Number(process.env.RECORD_PORT || 8196);
const PLAYBACK_PORT = Number(process.env.PLAYBACK_PORT || 8197);
const RECORD_WAIT_MS = Number(process.env.RECORD_WAIT_MS || 150000);
const PLAYBACK_WAIT_MS = Number(process.env.PLAYBACK_WAIT_MS || 150000);
const REPLAY_PATH = '/gxuser/Replays/00000000.rep'; // RecorderClass::lastReplayFileName ("00000000")

function startServer(port, { map, extra }) {
  const env = { ...process.env, PORT: String(port), GX_BUILD_DIR: BUILD_DIR };
  if (map) env.MAP = map; else delete env.MAP;
  if (extra) env.EXTRA = extra; else delete env.EXTRA;
  const child = spawn('node', ['scripts/serve-game.mjs'], { cwd: ENG, env, stdio: 'pipe' });
  const lines = [];
  child.stdout.on('data', (d) => lines.push(String(d)));
  child.stderr.on('data', (d) => lines.push(String(d)));
  return { child, lines, url: `http://127.0.0.1:${port}/` };
}

async function stopServer(server) {
  try { server.child.kill('SIGKILL'); } catch {}
  await sleep(500);
}

// Actively confirms serve-game.mjs bound its port and is answering HTTP, instead of the old
// fixed `sleep(1500)` -- which assumed success and left a dead/never-bound server (port already
// in use -> serve-game.mjs's EADDRINUSE handler calls process.exit(1) without AUTO_PORT, which
// this harness never sets) to be discovered only much later, indirectly, as "could not read the
// replay file" or "injector never ran", with the actually-informative serve-game.mjs output
// (`server.lines`) never surfaced. Fails loudly and immediately instead, including that output.
async function waitForServerUp(server, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (server.child.exitCode !== null || server.child.signalCode !== null) {
      throw new Error(`serve-game.mjs (${server.url}) exited before it came up ` +
        `(code=${server.child.exitCode}, signal=${server.child.signalCode}) -- likely a port ` +
        `collision (see the file header's concurrent-session note) or a build/asset problem. ` +
        `Its output was:\n${server.lines.join('') || '(none captured)'}`);
    }
    try {
      const r = await fetch(server.url);
      if (r.status) return; // any HTTP response at all means the port is bound and answering
    } catch { /* connection refused / not listening yet -- keep polling */ }
    await sleep(250);
  }
  throw new Error(`serve-game.mjs (${server.url}) never answered an HTTP request within ` +
    `${timeoutMs}ms -- output so far:\n${server.lines.join('') || '(none captured)'}`);
}

// Guarantees a verdict is printed no matter how the process would otherwise end. Without this,
// a dead CDP session hangs every subsequent `send()` forever (scripts/cdp-session.mjs's send()
// has no reject/timeout of its own, and is off limits to edit here) -- once nothing else is
// keeping the event loop alive, Node exits with code 0 having printed neither PASS nor FAIL,
// which a CI runner scores green. This was observed directly during this file's own
// development: two runs returned after their full wait with only two log lines and exit 0.
// `withDeadline()` below is the primary fix (it turns a hang into a normal, diagnosed FAIL via
// main().catch); this is the backstop for anything that hangs by some OTHER path this file's
// author did not anticipate.
let verdictPrinted = false;
process.on('beforeExit', () => {
  if (!verdictPrinted) {
    console.error('replay-determinism-test.mjs: FAIL: process is exiting with no PASS or FAIL ' +
      'verdict ever printed -- something hung and the event loop simply ran dry (see the file ' +
      'header). Forcing a non-zero exit so this cannot read as green.');
    process.exitCode = 1;
  }
});

// Races `promise` against a hard deadline so a dead CDP session (see above) fails loudly,
// through the normal main().catch -> FAIL -> exit(1) path, instead of hanging until something
// else notices. Margin is generous (+60s over the scenario's own wait) so it never fires on a
// merely-slow-but-alive run. NOTE: if this DOES fire, the underlying withSession() call is still
// running (its own send()s are still pending) -- its `finally` (Chrome teardown) will not run
// until/unless those ever resolve, so the spawned headless Chrome can be left orphaned even
// though this harness now exits promptly and loudly. That is a residual gap in
// scripts/cdp-session.mjs's send() (no reject/timeout), which is off limits to fix here; a
// caller-side `pgrep -af "headless=new"` sweep after any FAIL is the current mitigation.
function withDeadline(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(
      `${label} did not complete within ${ms}ms -- most likely a dead CDP session (Chrome ` +
      `crashed or the debugger socket died) leaving a send() that will never resolve. Without ` +
      `this deadline, that hang would silently drain the event loop and Node would exit 0 with ` +
      `no verdict ever printed.`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function gxotelLines(logs) {
  return logs.filter((l) => l.startsWith('[gxotel] ')).map((l) => l.slice('[gxotel] '.length));
}

// Same seq-contiguity derivation as coverage-dump-test.mjs's runScenario(): parse every line's
// raw `seq` (not just the ones reduce() keeps typed fields for — logs do not carry seq through
// reduce(), so this has to walk the NDJSON itself to get the full picture), sort, and check for
// gaps. seq is assigned only once a record is actually written to the drain buffer (never on
// drop), so a contiguous run from first to last delivered record proves nothing was lost
// between them — the second, independent leg of the "not lost" case, alongside tel.dropped.
function seqContiguity(lines) {
  const seqs = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    try {
      const rec = JSON.parse(t);
      if (typeof rec.seq === 'number') seqs.push(rec.seq);
    } catch { /* counted by reduce()'s malformed */ }
  }
  seqs.sort((a, b) => a - b);
  let contiguous = seqs.length > 0;
  for (let i = 1; i < seqs.length; i++) if (seqs[i] !== seqs[i - 1] + 1) { contiguous = false; break; }
  return { contiguous, first: seqs[0] ?? null, last: seqs[seqs.length - 1] ?? null, count: seqs.length };
}

// The guard against a gate that passes by having checked nothing. Four independent legs,
// each closing a different way the other three could still be lying:
//   1. malformed === 0 -- the reducer itself did not choke on the NDJSON.
//   2. tel.dropped ABSENT. dx8wasm_tel_pump() now publishes its own drop count as a
//      "tel.dropped" counter, emitted as a delta per flush and suppressed when zero -- so
//      *absence* means "no drops or no producer" and *presence* means real loss. Either way,
//      presence must fail this gate.
//   3. seq contiguous, over the whole capture -- nothing dropped between the first and last
//      delivered record (see seqContiguity() above).
//   4. the spine was DEMONSTRABLY live, not merely silent: absence of tel.dropped proves only
//      that no loss report was pending when the pump last ran, never that the pump ran at
//      all. frame.logic and frame.client are emitted once per TheGameLogic->UPDATE() /
//      TheGameClient->UPDATE() call respectively (docs/TELEMETRY.md) -- i.e. continuously, by
//      construction, for as long as the engine is actually simulating and rendering. Their
//      mere presence (count > 0, for BOTH) is the corroboration that the spine was live for
//      this capture, independent of whether anything was ever dropped.
function assertSpineSane(r, seq, where) {
  assert.equal(r.malformed, 0,
    `${where}: reducer saw ${r.malformed} malformed NDJSON line(s) -- this capture cannot be trusted`);
  // !r.counters['tel.dropped'], not === undefined: dx8wasm_tel_pump() suppresses the record
  // entirely when the delta is zero (telemetry.cpp ~line 304), so in practice it should never
  // appear with value 0 -- but if it ever did, `0` is falsy and correctly reads as "no loss",
  // whereas `=== undefined` would wrongly fail a legitimately-zero delta with a "real
  // telemetry loss occurred" message that is not true.
  assert.ok(!r.counters['tel.dropped'],
    `${where}: tel.dropped=${r.counters['tel.dropped']} -- real telemetry loss occurred, ` +
    `any "zero mismatches" result from this capture is unsound`);
  assert.equal(seq.contiguous, true,
    `${where}: delivered seq values are NOT contiguous (${seq.first}..${seq.last} over ` +
    `${seq.count} records) -- records were dropped or reordered mid-capture`);
  const logicFrames = r.summary['frame.logic']?.count ?? 0;
  const clientFrames = r.summary['frame.client']?.count ?? 0;
  assert.ok(logicFrames > 0,
    `${where}: zero frame.logic spans -- the telemetry spine was never observed running; ` +
    `silence here is not evidence of health, it means nothing was ever compared`);
  assert.ok(clientFrames > 0,
    `${where}: zero frame.client spans -- the telemetry spine was never observed running; ` +
    `silence here is not evidence of health, it means nothing was ever compared`);
  return { logicFrames, clientFrames };
}

// Playback-specific tightening of assertSpineSane: not just "the spine ran", but "it ran long
// enough to have compared anything, and the comparator provably ran". Two independent legs,
// deliberately checked by the CALLER only after the actual mismatch assertion (see runPlayback):
// a genuine divergence pauses the game (Recorder.cpp's mismatch handler, ~1157-1166), which can
// shorten playback below either threshold below -- checking these first would misreport a real
// bug as "didn't run long enough" and the mismatch detail would never reach the console.
//   - frame.logic count > 1200. The real CRC-message cadence for a recorded skirmish is every
//     600 logic frames (getCRCInterval()=100 * 6 under __EMSCRIPTEN__ -- see the file header
//     comment for the exact citation), with frame 0 skipped -- so >1200 logic frames is needed
//     for TWO real comparisons to have happened, not the >200 an earlier version of this guard
//     used (calibrated to REPLAY_CRC_INTERVAL=100 directly, a cadence this build does not
//     actually use for CRC messages).
//   - `replay.crc_compared` counter >= 2. frame.logic/frame.client tick from pure frame-pacing
//     (GameEngine.cpp:canUpdateGameLogic()) regardless of whether any game or replay is
//     actually in progress -- so the frame-count leg above is necessary but NOT sufficient: a
//     boot that fell back to the menu, or whose playbackFile() silently rejected the header
//     (bad GENREP magic, wrong build -- ReplaySimulation.cpp does not check its return value),
//     would still tick thousands of frame.logic spans and pass that leg alone. This counter is
//     incremented in Recorder.cpp's handleCRCMessage(), at the exact line that dequeues a
//     recorded CRC and compares it against the live one -- i.e. it is incremented if and only
//     if a real comparison happened, which is the direct, engine-side, positive proof that
//     playback opened the file and the comparator actually ran (as opposed to the canvas
//     luma-stddev sampler in runPlayback(), which is a weaker, page-visual proxy for the same
//     question, kept as defense-in-depth). Requires >= 2 for the same "two full intervals"
//     reasoning as the frame-count leg.
function assertPhase2Sane(r, seq, where) {
  const { logicFrames, clientFrames } = assertSpineSane(r, seq, where);
  const compared = r.counters['replay.crc_compared'] ?? 0;
  assert.ok(compared >= 2,
    `${where}: replay.crc_compared=${compared} -- the engine's own CRC comparator ` +
    `(Recorder.cpp handleCRCMessage) ran fewer than 2 times. frame.logic/frame.client can look ` +
    `perfectly healthy from pure frame-pacing alone even when no replay is actually in ` +
    `progress (a silently-rejected header, or a fallback to the menu) -- this counter is the ` +
    `one signal that only exists if the comparator itself ran, so its absence means "0 ` +
    `mismatches" would prove nothing.`);
  assert.ok(logicFrames > 1200,
    `${where}: only ${logicFrames} frame.logic spans -- playback did not demonstrably advance ` +
    `past two real CRC comparisons (every 600 frames; need >1200), so "zero mismatches" would ` +
    `be vacuous`);
  return { logicFrames, clientFrames, compared };
}

// Bridges the two phases across two separate process invocations (see CLI usage at the
// bottom). Each phase is one game-booting run; keeping them in separate `node` invocations,
// each returning to a shell prompt when done, means a caller can run them as two bounded
// foreground commands instead of one long-lived one -- see the file's own history for why
// that distinction matters (a backgrounded multi-boot run has no channel back once the
// harness that launched it stops watching for it).
const CACHE_FILE = process.env.CACHE_FILE || '/tmp/replay-determinism-cache.json';

async function runRecord() {
  // ---- Phase 1: record --------------------------------------------------------------------
  // One boot does double duty: it is both the telemetry capture AND the source of the replay
  // bytes, read out of the SAME live page (a second boot would be a wasted budget slot, and
  // MEMFS does not survive across processes anyway -- there is nothing to read from a second,
  // freshly-launched Chrome).
  console.error(`replay-determinism-test.mjs: [record] booting ${MAP} (waiting ${RECORD_WAIT_MS}ms)…`);
  const recSrv = startServer(RECORD_PORT, { map: MAP, extra: null });
  await waitForServerUp(recSrv);

  let recordLogs = [];
  let replayB64 = null;
  let injectedListing = null;
  try {
    await withDeadline(withSession(recSrv.url, async ({ send, sessionId, logs }) => {
      await sleep(RECORD_WAIT_MS);
      recordLogs = logs.slice();
      const listing = await send('Runtime.evaluate', {
        expression: `(() => { try {
          const FS = window.Module && window.Module.FS;
          if (!FS) return 'ERR:no FS';
          const dir = '/gxuser/Replays';
          let names;
          try { names = FS.readdir(dir); } catch (e) { return 'ERR:readdir:' + e.message; }
          return JSON.stringify(names.filter(n => n.toLowerCase().endsWith('.rep')));
        })()`,
        returnByValue: true,
      }, sessionId);
      injectedListing = listing?.result?.value ?? null;

      const read = await send('Runtime.evaluate', {
        expression: `(() => { try {
          const FS = window.Module && window.Module.FS;
          const bytes = FS.readFile('${REPLAY_PATH}');
          let s = '';
          for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
          return 'OK:' + bytes.length + ':' + btoa(s);
        } catch (e) { return 'ERR:' + e.message; } })()`,
        returnByValue: true,
      }, sessionId);
      const val = read?.result?.value ?? 'ERR:no result';
      if (val.startsWith('OK:')) {
        const idx2 = val.indexOf(':', 3);
        replayB64 = val.slice(idx2 + 1);
      } else {
        replayB64 = null;
        console.error(`replay-determinism-test.mjs: [record] readFile(${REPLAY_PATH}) -> ${val}`);
      }
    }, { gpu: !!process.env.CAPGPU, windowSize: [1280, 800] }), RECORD_WAIT_MS + 60000, '[record] withSession');
  } finally {
    await stopServer(recSrv);
  }

  console.error(`replay-determinism-test.mjs: [record] /gxuser/Replays listing: ${injectedListing}`);
  if (!replayB64) {
    // Without this, a server that failed to bind (port in use, wrong GX_BUILD_DIR, missing
    // assets.js) shows up only as "could not read the replay file" with no clue why -- the
    // actual cause (serve-game.mjs's own stdout/stderr) was collected but never surfaced.
    console.error(`replay-determinism-test.mjs: [record] serve-game.mjs output was:\n` +
      (recSrv.lines.join('') || '(none captured)'));
  }
  assert.ok(replayB64, `phase 1 (record) could not read ${REPLAY_PATH} out of the live page -- ` +
    `see the readFile error and serve-game.mjs output above. This is plumbing, not ` +
    `determinism -- fix the record path before drawing any conclusion about CRC mismatches.`);
  const replayBytes = Buffer.from(replayB64, 'base64');
  console.error(`replay-determinism-test.mjs: [record] captured ${replayBytes.length} bytes`);
  assert.ok(replayBytes.length > 64,
    `phase 1 (record) produced only ${replayBytes.length} bytes -- smaller than the fixed ` +
    `GENREP header alone, so no gameplay was actually recorded`);

  const rec = reduce(gxotelLines(recordLogs));
  const recSeq = seqContiguity(gxotelLines(recordLogs));
  console.error(`replay-determinism-test.mjs: [record] telemetry records=${gxotelLines(recordLogs).length} ` +
    `malformed=${rec.malformed} seq=${recSeq.first}..${recSeq.last} contiguous=${recSeq.contiguous} ` +
    `frame.logic.count=${rec.summary['frame.logic']?.count ?? 0} tel.dropped=${rec.counters['tel.dropped']}`);

  // Sanity on the record-phase telemetry too, same rigor as playback -- not the gate itself
  // (that is phase 2's job), but a record-phase spine that dropped records, was never
  // demonstrably alive, or never ran is a reason to distrust everything that follows, so it is
  // checked and reported, not silently trusted.
  assertSpineSane(rec, recSeq, '[record]');

  writeFileSync(CACHE_FILE, JSON.stringify({
    capturedAt: new Date().toISOString(),
    replayB64,
    replayBytesLength: replayBytes.length,
    // Fingerprints the actual GeneralsXZH.wasm this recording ran against -- see
    // buildFingerprint() above for why: without this, playback would silently accept a
    // recording made by a DIFFERENT build, and a header rejection from that mismatch would
    // still tick frame.logic spans and report a false PASS (the exact failure mode the
    // screenshot check in runPlayback() exists to catch from a different angle).
    buildFingerprint: buildFingerprint(),
    recordSummary: {
      recordCount: gxotelLines(recordLogs).length,
      malformed: rec.malformed,
      seq: recSeq,
      logicFrames: rec.summary['frame.logic']?.count ?? 0,
      telDropped: rec.counters['tel.dropped'] ?? null,
    },
  }));
  console.log(`RECORD OK: ${replayBytes.length} bytes cached to ${CACHE_FILE} ` +
    `(telemetry: records=${gxotelLines(recordLogs).length}, malformed=0, seq contiguous, ` +
    `frame.logic.count=${rec.summary['frame.logic']?.count ?? 0}, no tel.dropped)`);
  verdictPrinted = true;
}

async function runPlayback() {
  let cache;
  try {
    cache = JSON.parse(readFileSync(CACHE_FILE, 'utf8'));
  } catch (e) {
    throw new Error(`could not read ${CACHE_FILE} (run "record" first): ${e.message}`);
  }
  const replayB64 = cache.replayB64;
  const replayBytes = Buffer.from(replayB64, 'base64');
  assert.equal(replayBytes.length, cache.replayBytesLength,
    'cache file is internally inconsistent (base64 does not match recorded length)');

  // The cache carries no build identity otherwise: a .rep recorded against a DIFFERENT wasm
  // build would otherwise be accepted silently here, producing either a spurious divergence
  // (false FAIL) or a header rejection that ReplaySimulation.cpp ignores the return value of
  // (false PASS -- see the file header comment and the report's "finding 1" fix). Refuse to
  // play a cached recording back against a build it was not recorded against.
  const nowFp = buildFingerprint();
  const cacheFp = cache.buildFingerprint;
  assert.ok(cacheFp && cacheFp.sha256 === nowFp.sha256,
    `cached recording's build fingerprint does not match the current build under ` +
    `${BUILD_DIR} -- recorded against ${cacheFp ? `${cacheFp.path} (sha256 ${cacheFp.sha256?.slice(0, 12)}…, ` +
    `${cacheFp.size} bytes)` : '(no fingerprint in cache -- record with the current harness version)'}, ` +
    `now running ${nowFp.path} (sha256 ${nowFp.sha256.slice(0, 12)}…, ${nowFp.size} bytes). ` +
    `Re-run "record" against this build before trusting a "playback" result.`);

  console.error(`replay-determinism-test.mjs: [playback] using cached recording from ` +
    `${cache.capturedAt} (${replayBytes.length} bytes, build sha256 ${nowFp.sha256.slice(0, 12)}…)`);

  // ---- Phase 2: playback --------------------------------------------------------------------
  console.error(`replay-determinism-test.mjs: [playback] booting with -replay 00000000.rep ` +
    `(waiting ${PLAYBACK_WAIT_MS}ms)…`);
  const playSrv = startServer(PLAYBACK_PORT, { map: null, extra: '-replay 00000000.rep' });
  await waitForServerUp(playSrv);

  // Injected BEFORE the real navigation (see the file header comment for why this needs its
  // own Page.navigate rather than relying on withSession's). Writes the recorded bytes into a
  // fresh profile's /gxuser/Replays/00000000.rep from inside Module.preRun, gated on
  // window.gxUserDataState leaving 'pending' so it can never race the IDBFS mount taking over
  // that subtree (see web/user-data.js). Logs a plain (non-gxotel) console line with the byte
  // count so this file's own assertions can tell "we truly wrote N bytes" from "the write threw
  // and playback ran against nothing" without trusting the engine's behavior to reveal it.
  // web/game-html.mjs (line ~168) does `var Module={canvas:...,arguments:...}` -- a plain
  // overwrite, NOT `window.Module = window.Module || {}` -- which runs AFTER this injected
  // script (it is a later <script> tag in that same document) but BEFORE user-data.js loads.
  // Pushing onto Module.preRun eagerly, at document-creation time (before that overwrite
  // runs), attaches to an object that line then discards, silently orphaning the injector --
  // this was diagnosed against a real capture (zero [gxreplay] lines, black canvas with only
  // the page's own HTML overlay visible) and confirmed against a synthetic page reproducing
  // the exact clobber before being trusted here; see the report for both. The fix: don't
  // touch Module.preRun until the REAL Module object exists, identified by its `arguments`
  // array (only that overwrite sets it) -- polled every 10ms from document-creation time, so
  // it lands long before GeneralsXZH.js itself is even fetched, let alone reads Module.preRun.
  // Also a spy on window.gxMatchResult (web/dataset.js defines it in a relay build; this page has
  // none): RecorderClass::stopRecording calls it only while RECORDING, so a playback must never
  // reach it. Each call logs one [gxmatchresult] line; the count is printed with the verdict.
  const injectSource = `(() => {
    window.gxMatchResult = function (j) { console.log('[gxmatchresult] called (' + String(j).length + ' chars)'); };
    var B64 = ${JSON.stringify(replayB64)};
    var tries = 0;
    (function waitForModule() {
      if (window.Module && Array.isArray(window.Module.arguments)) {
        var Module = window.Module;
        Module.preRun = Module.preRun || [];
        Module.preRun.push(function () {
          Module.addRunDependency('gx-replay-inject');
          (function poll() {
            if (window.gxUserDataState === 'pending') { setTimeout(poll, 50); return; }
            try {
              var FS = Module.FS;
              try { FS.mkdirTree('/gxuser/Replays'); } catch (e) {}
              var bin = atob(B64);
              var bytes = new Uint8Array(bin.length);
              for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              FS.writeFile('${REPLAY_PATH}', bytes);
              console.log('[gxreplay] injected ' + bytes.length + ' bytes into ${REPLAY_PATH} ' +
                '(gxUserDataState=' + window.gxUserDataState + ')');
            } catch (e) {
              console.log('[gxreplay] injection FAILED: ' + e.message);
            }
            Module.removeRunDependency('gx-replay-inject');
          })();
        });
        console.log('[gxreplay] preRun hook installed after ' + tries + ' polls');
        return;
      }
      if (++tries > 4000) { console.log('[gxreplay] gave up waiting for window.Module'); return; }
      setTimeout(waitForModule, 10);
    })();
  })();`;

  // Downscale + luma stddev of the game canvas (same technique as options-roundtrip-test.mjs).
  const SAMPLE_EXPR = `(() => { try {
          const c = document.querySelector('canvas');
          if (!c || !c.width || !c.height) return 'ERR:no usable canvas';
          const g = document.createElement('canvas'); g.width = 160; g.height = 100;
          const ctx = g.getContext('2d');
          ctx.drawImage(c, 0, 0, c.width, c.height, 0, 0, 160, 100);
          const d = ctx.getImageData(0, 0, 160, 100).data;
          let n = 0, s = 0, s2 = 0;
          for (let i = 0; i < d.length; i += 4) {
            const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
            n++; s += y; s2 += y * y;
          }
          return 'OK:' + Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2)).toFixed(2);
        } catch (e) { return 'ERR:' + e.message; } })()`;
  const SAMPLE_EVERY_MS = Number(process.env.SAMPLE_EVERY_MS || 10000);
  let playbackLogs = [];
  let finalPng = null;
  let canvasStdDev = null;
  let canvasSampleErr = null;
  try {
    await withDeadline(withSession('about:blank', async ({ send, sessionId, logs, screenshot }) => {
      await send('Page.addScriptToEvaluateOnNewDocument', { source: injectSource }, sessionId);
      await send('Page.navigate', { url: playSrv.url }, sessionId);
      // Sample the canvas THROUGHOUT the wait and keep the busiest frame, not one sample at the
      // end: a fast playback finishes well inside PLAYBACK_WAIT_MS and the shell moves on to the
      // post-game score screen, which is mostly black (measured stddev 4.84, 1 run in 3 failing
      // with a perfectly good replay). The question this signal answers is "was anything drawn
      // during playback", so the maximum over the run is the right reduction.
      const samples = [];
      const sampleNow = async () => {
        const r = await send('Runtime.evaluate', { expression: SAMPLE_EXPR, returnByValue: true }, sessionId);
        const v = r?.result?.value ?? 'ERR:no result';
        samples.push(v);
        if (v.startsWith('OK:')) {
          const x = Number(v.slice(3));
          if (canvasStdDev === null || x > canvasStdDev) {
            canvasStdDev = x;
            try { finalPng = await screenshot(); } catch {}
          }
        } else canvasSampleErr = v;
      };
      const waitEnd = Date.now() + PLAYBACK_WAIT_MS;
      while (Date.now() < waitEnd) {
        await sleep(Math.min(SAMPLE_EVERY_MS, Math.max(0, waitEnd - Date.now())));
        await sampleNow();
      }
      console.error(`replay-determinism-test.mjs: [playback] luma stddev samples: ${samples.join(' ')}`);
      if (canvasStdDev !== null) canvasSampleErr = null;
      playbackLogs = logs.slice();
      // frame.logic/frame.client tick from pure frame-pacing (GameEngine.cpp:canUpdateGameLogic()
      // -> canUpdateRegularGameLogic()) regardless of whether any game or replay is actually in
      // progress, and ReplaySimulation.cpp's non-headless path calls playbackFile() then
      // execute() WITHOUT checking playbackFile()'s return value -- so a rejected replay (bad
      // GENREP magic, missing file, unparseable GameInfo, bad slot index -- all reported only
      // via DEBUG_LOG, stripped in this release build) still produces thousands of frame.logic
      // spans, zero replay.crc_mismatch, contiguous seq, and no tel.dropped: a full PASS with
      // NOTHING replayed. The durable fix for that is engine-side, not page-visual: Recorder.cpp
      // handleCRCMessage() now increments a "replay.crc_compared" telemetry counter at the exact
      // line that dequeues a recorded CRC and compares it against a live one, so
      // assertPhase2Sane() can assert that counter is >= 2 -- direct, positive proof the
      // comparator ran, independent of frame pacing. This canvas sample is kept anyway as a
      // second, independent, defense-in-depth signal (same downscale + luma-stddev technique as
      // options-roundtrip-test.mjs's sampler): it is deliberately weak evidence on its own (a
      // static but non-uniform error dialog would also pass it), and is documented as such
      // below, but a "replay.crc_compared >= 2" pass AND a near-uniform canvas would itself be
      // worth investigating (mismatched signals), so both are kept rather than dropping this one.
    }, { gpu: !!process.env.CAPGPU, windowSize: [1280, 800] }), PLAYBACK_WAIT_MS + 60000, '[playback] withSession');
  } finally {
    await stopServer(playSrv);
  }

  if (finalPng) {
    writeFileSync('/tmp/replay-determinism-playback.png', finalPng);
    console.error('replay-determinism-test.mjs: [playback] screenshot -> /tmp/replay-determinism-playback.png');
  }
  console.error(`replay-determinism-test.mjs: [playback] canvas luma stddev = ` +
    `${canvasStdDev ?? `(sample failed: ${canvasSampleErr})`}`);

  // Two [gxreplay] lines are expected on success: "preRun hook installed after N polls" (the
  // Module-clobber workaround landed), then "injected N bytes ..." (the write itself ran).
  // Match the second specifically -- the first alone would prove the hook attached but not
  // that anything was written. Checked BEFORE the canvas assertion below: if the injector
  // never ran, that is the more specific and more useful diagnostic to fail on first.
  const gxreplayLines = playbackLogs.filter((l) => l.startsWith('[gxreplay] '));
  console.error(`replay-determinism-test.mjs: [playback] gxMatchResult calls: ` +
    `${playbackLogs.filter((l) => l.startsWith('[gxmatchresult] ')).length}`);
  console.error(`replay-determinism-test.mjs: [playback] injector lines: ` +
    `${gxreplayLines.length ? JSON.stringify(gxreplayLines) : '(none seen)'}`);
  const injected = gxreplayLines.find((l) => l.includes('injected') && l.includes('bytes'));
  if (!injected) {
    console.error(`replay-determinism-test.mjs: [playback] serve-game.mjs output was:\n` +
      (playSrv.lines.join('') || '(none captured)'));
  }
  assert.ok(injected,
    'phase 2 (playback) injector never wrote the file (hook may not have installed, or the ' +
    'write threw) -- the replay file was not placed before the engine could read it. This is ' +
    'plumbing, not determinism.');
  const injectedBytesMatch = injected.match(/injected (\d+) bytes/);
  assert.ok(injectedBytesMatch && Number(injectedBytesMatch[1]) === replayBytes.length,
    `phase 2 (playback) injector wrote a different byte count (${injected}) than phase 1 ` +
    `recorded (${replayBytes.length}) -- the injected file does not match what was captured`);

  // Weak positive signal only (see the long comment where canvasStdDev was sampled, above): a
  // near-uniform canvas (near-0 luma stddev) is what an idle/black/menu frame looks like, which
  // is exactly what a silently-rejected replay (bad GENREP magic, missing file,
  // ReplaySimulation.cpp ignores playbackFile()'s return value) would produce -- despite
  // frame.logic/frame.client/seq/tel.dropped all still looking perfectly healthy, because those
  // are gated on frame pacing, not on a game or replay actually being in progress. This does
  // NOT prove playback happened -- a static but visually busy error screen would also pass it
  // -- it only rules out the specific "nothing was drawn" shape of that failure mode. The
  // injector-wrote-the-file check above proves the write; assertPhase2Sane()'s
  // `replay.crc_compared` check below (after the mismatch assertion) is the strong, engine-side
  // proof about the read -- this stddev check is a cheap, independent second opinion, not the
  // primary evidence.
  assert.ok(canvasStdDev !== null && canvasStdDev > 5,
    `[playback] canvas luma stddev=${canvasStdDev} (sample: ${canvasSampleErr ?? 'ok'}) -- the ` +
    `rendered frame stayed near-uniform for the whole playback (busiest sample saved to /tmp/replay-determinism-playback.png). This is a weak ` +
    `signal, not proof of playback -- see the report.`);

  const playLines = gxotelLines(playbackLogs);
  const play = reduce(playLines);
  const playSeq = seqContiguity(playLines);

  // Base spine sanity ONLY (malformed/tel.dropped/seq/frame-presence) -- deliberately not
  // assertPhase2Sane() yet. See that function's own comment: its two vacuity legs (frame
  // count > 1200, replay.crc_compared >= 2) must run AFTER the mismatch check below, because a
  // genuine divergence pauses the game and can shorten playback below either threshold -- if
  // checked first, a real bug would be misreported as "didn't run long enough" and its detail
  // would never reach the console.
  assertSpineSane(play, playSeq, '[playback]');

  const compared = play.counters['replay.crc_compared'] ?? 0;
  const mismatches = play.logs.filter((l) => l.name === 'replay.crc_mismatch');
  console.error(`replay-determinism-test.mjs: [playback] records=${playLines.length} ` +
    `malformed=${play.malformed} seq=${playSeq.first}..${playSeq.last} ` +
    `contiguous=${playSeq.contiguous} tel.dropped=${play.counters['tel.dropped']} ` +
    `frame.logic.count=${play.summary['frame.logic']?.count ?? 0} replay.crc_compared=${compared} ` +
    `mismatches=${mismatches.length}`);

  if (mismatches.length > 0) {
    console.error('replay-determinism-test.mjs: REPLAY DIVERGED -- this is a real finding, not a harness bug:');
    for (const m of mismatches) console.error(`  ${m.name}: ${m.detail}`);
  }
  assert.equal(mismatches.length, 0,
    `replay diverged: ${JSON.stringify(mismatches)} (${compared} comparisons performed before ` +
    `this point) -- see docs/OPEN-ITEMS.md`);

  // Only reached with zero mismatches -- now confirm that "zero" means "compared repeatedly and
  // never diverged", not "nothing was ever compared" (see assertPhase2Sane()'s own comment for
  // why this check belongs here, after the mismatch assertion, not before).
  const { logicFrames } = assertPhase2Sane(play, playSeq, '[playback]');

  console.log(`PASS: 0 mismatches over ${logicFrames} logic frames, ${compared} real CRC ` +
    `comparisons performed (record ${replayBytes.length} bytes, playback records=${playLines.length}, ` +
    `contiguous seq, no tel.dropped, malformed=0)`);
  verdictPrinted = true;
}

// CLI: `node replay-determinism-test.mjs [record|playback|both]` (default: both, run as two
// boots in the same process -- fine for a from-scratch pass, but see the file header for why
// running "record" and "playback" as two SEPARATE, SHORTER foreground invocations is the
// steadier choice when running under a wall-clock budget).
const mode = process.argv[2] || 'both';
async function main() {
  if (mode === 'record') return runRecord();
  if (mode === 'playback') return runPlayback();
  if (mode === 'both') { await runRecord(); return runPlayback(); }
  throw new Error(`unknown mode "${mode}" -- expected record, playback, or both`);
}

main().catch((e) => { console.error('FAIL:', e.message || e); process.exit(1); });
