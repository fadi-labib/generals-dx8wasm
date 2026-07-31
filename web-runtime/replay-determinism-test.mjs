// SPDX-License-Identifier: GPL-3.0-only
// Determinism gate: a replay recorded by this build must replay identically in it.
//
// The engine already CRCs the simulation every REPLAY_CRC_INTERVAL (100) frames and, during
// -replay playback, compares it against the live one; a divergence logs replay.crc_mismatch
// via telemetry (Recorder.cpp, ~line 1151). That check has existed for years — it was simply
// unobservable on wasm, because the report went to a stderr the browser cannot see. So the
// assertion here is: zero mismatch records, over a playback long enough to have compared
// anything at all, with four independent guards against a gate that would pass by having
// checked nothing (see assertSpineSane()/assertPhase2Sane() below).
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
// Usage:
//   CAPGPU=1 node web-runtime/replay-determinism-test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { withSession } from '../scripts/cdp-session.mjs';
import { reduce } from '../../dx8wasm/web-runtime/otel/ndjson-to-otel.mjs';

const ENG = '/home/fla/projects/personal/generals-dx8wasm';
const BUILD_DIR = process.env.GX_BUILD_DIR || 'build/wasm-engine-release';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  assert.equal(r.counters['tel.dropped'], undefined,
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
// enough to have compared anything". >200 logic frames means playback advanced past two full
// CRC intervals (REPLAY_CRC_INTERVAL=100, Recorder.cpp:89) -- otherwise "zero mismatches" would
// just mean "nothing was ever compared", the exact vacuous pass this whole file exists to rule
// out.
function assertPhase2Sane(r, seq, where) {
  const { logicFrames, clientFrames } = assertSpineSane(r, seq, where);
  assert.ok(logicFrames > 200,
    `${where}: only ${logicFrames} frame.logic spans -- playback did not demonstrably advance ` +
    `past two CRC intervals (need >200), so "zero mismatches" would be vacuous`);
  return { logicFrames, clientFrames };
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
  await sleep(1500);

  let recordLogs = [];
  let replayB64 = null;
  let injectedListing = null;
  try {
    await withSession(recSrv.url, async ({ send, sessionId, logs }) => {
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
    }, { gpu: !!process.env.CAPGPU, windowSize: [1280, 800] });
  } finally {
    await stopServer(recSrv);
  }

  console.error(`replay-determinism-test.mjs: [record] /gxuser/Replays listing: ${injectedListing}`);
  assert.ok(replayB64, `phase 1 (record) could not read ${REPLAY_PATH} out of the live page -- ` +
    `see the readFile error above. This is plumbing, not determinism -- fix the record path ` +
    `before drawing any conclusion about CRC mismatches.`);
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
  console.error(`replay-determinism-test.mjs: [playback] using cached recording from ` +
    `${cache.capturedAt} (${replayBytes.length} bytes)`);

  // ---- Phase 2: playback --------------------------------------------------------------------
  console.error(`replay-determinism-test.mjs: [playback] booting with -replay 00000000.rep ` +
    `(waiting ${PLAYBACK_WAIT_MS}ms)…`);
  const playSrv = startServer(PLAYBACK_PORT, { map: null, extra: '-replay 00000000.rep' });
  await sleep(1500);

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
  const injectSource = `(() => {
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

  let playbackLogs = [];
  let finalPng = null;
  try {
    await withSession('about:blank', async ({ send, sessionId, logs, screenshot }) => {
      await send('Page.addScriptToEvaluateOnNewDocument', { source: injectSource }, sessionId);
      await send('Page.navigate', { url: playSrv.url }, sessionId);
      await sleep(PLAYBACK_WAIT_MS);
      playbackLogs = logs.slice();
      try { finalPng = await screenshot(); } catch {}
    }, { gpu: !!process.env.CAPGPU, windowSize: [1280, 800] });
  } finally {
    await stopServer(playSrv);
  }

  if (finalPng) {
    writeFileSync('/tmp/replay-determinism-playback.png', finalPng);
    console.error('replay-determinism-test.mjs: [playback] screenshot -> /tmp/replay-determinism-playback.png');
  }

  // Two [gxreplay] lines are expected on success: "preRun hook installed after N polls" (the
  // Module-clobber workaround landed), then "injected N bytes ..." (the write itself ran).
  // Match the second specifically -- the first alone would prove the hook attached but not
  // that anything was written.
  const gxreplayLines = playbackLogs.filter((l) => l.startsWith('[gxreplay] '));
  console.error(`replay-determinism-test.mjs: [playback] injector lines: ` +
    `${gxreplayLines.length ? JSON.stringify(gxreplayLines) : '(none seen)'}`);
  const injected = gxreplayLines.find((l) => l.includes('injected') && l.includes('bytes'));
  assert.ok(injected,
    'phase 2 (playback) injector never wrote the file (hook may not have installed, or the ' +
    'write threw) -- the replay file was not placed before the engine could read it. This is ' +
    'plumbing, not determinism.');
  const injectedBytesMatch = injected.match(/injected (\d+) bytes/);
  assert.ok(injectedBytesMatch && Number(injectedBytesMatch[1]) === replayBytes.length,
    `phase 2 (playback) injector wrote a different byte count (${injected}) than phase 1 ` +
    `recorded (${replayBytes.length}) -- the injected file does not match what was captured`);

  const playLines = gxotelLines(playbackLogs);
  const play = reduce(playLines);
  const playSeq = seqContiguity(playLines);
  const { logicFrames } = assertPhase2Sane(play, playSeq, '[playback]');

  const mismatches = play.logs.filter((l) => l.name === 'replay.crc_mismatch');
  console.error(`replay-determinism-test.mjs: [playback] records=${playLines.length} ` +
    `malformed=${play.malformed} seq=${playSeq.first}..${playSeq.last} ` +
    `contiguous=${playSeq.contiguous} tel.dropped=${play.counters['tel.dropped']} ` +
    `frame.logic.count=${logicFrames} mismatches=${mismatches.length}`);

  if (mismatches.length > 0) {
    console.error('replay-determinism-test.mjs: REPLAY DIVERGED -- this is a real finding, not a harness bug:');
    for (const m of mismatches) console.error(`  ${m.name}: ${m.detail}`);
  }
  assert.equal(mismatches.length, 0,
    `replay diverged: ${JSON.stringify(mismatches)} -- see docs/OPEN-ITEMS.md`);

  console.log(`PASS: 0 mismatches over ${logicFrames} logic frames ` +
    `(record ${replayBytes.length} bytes, playback records=${playLines.length}, ` +
    `contiguous seq, no tel.dropped, malformed=0)`);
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
