// SPDX-License-Identifier: GPL-3.0-or-later
// Gameplay dataset R1, part 1: headless AI-vs-AI replay generator. See docs/DATASET.md.
//
// Runs N skirmishes with nobody playing: the engine's -aivsai flag puts a skirmish AI in BOTH -file
// slots, runs logic once per rendered frame with the render cap lifted, and ends the match itself
// (exitGame, which also closes the replay cleanly) when a side is defeated or -maxframes is
// reached. Map, factions, per-slot AI level and game seed are drawn from a seeded PRNG, so a run
// is reproducible from GEN_SEED. Each match writes, under OUT:
//   <id>.rep   the engine's own replay (/gxuser/Replays/00000000.rep read out of MEMFS)
//   <id>.json  sidecar: build stamp (game/engine/dx8wasm revisions + wasm sha256), map, slots,
//              seed, end reason, frame count, wall time, replay hash
//
// Usage (copy/paste):
//   CAPGPU=1 node web-runtime/dataset/generate-replays.mjs
//   CAPGPU=1 N=5 OUT=build/dataset/sample MAX_FRAMES=18000 node web-runtime/dataset/generate-replays.mjs
//
// Env: AI_LOG=1 also writes <id>.decisions.ndjson, the AI's decisions (engine flag -ailog).
// Env: GX_SAVE_PAGE_LOG=1 writes <id>.console.log (all page console lines) next to each match.
// Env: N (default 1), OUT (default build/dataset/replays, gitignored), GEN_SEED (default 1),
//      MAX_FRAMES (default 36000 = 20 game minutes; 0 = until a side is defeated),
//      MAPS / FACTIONS / DIFFS (comma-separated pools; ';' separates MAPS because map names have
//      spaces), LOGIC_BATCH (default 30, logic frames per drawn frame), PORT (default 8230), MATCH_TIMEOUT_MS, GX_BUILD_DIR (default the Release tree).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { withSession } from '../../scripts/cdp-session.mjs';
import {
  ENG, sleep, requireGpu, startServer, waitForServerUp, stopServer, withDeadline, evalValue,
  readPageFile, buildStamp, sha256, parseReplay, parseGameOptions, REPLAY_PATH, DECISIONS_PATH, FAST_CHROME_FLAGS,
} from './lib.mjs';

const NAME = 'generate-replays.mjs';

export const DEFAULT_MAPS = [
  'Maps\\Alpine Assault.map', 'Maps\\Tournament Desert.map', 'Maps\\Tournament Island.map',
  'Maps\\Bitter Winter.map', 'Maps\\Flash Fire.map',
];
export const DEFAULT_FACTIONS = [
  'FactionAmerica', 'FactionChina', 'FactionGLA',
  'FactionAmericaAirForceGeneral', 'FactionAmericaLaserGeneral', 'FactionAmericaSuperWeaponGeneral',
  'FactionChinaTankGeneral', 'FactionChinaInfantryGeneral', 'FactionChinaNukeGeneral',
  'FactionGLAToxinGeneral', 'FactionGLADemolitionGeneral', 'FactionGLAStealthGeneral',
];
export const DEFAULT_DIFFS = ['easy', 'medium', 'hard'];   // 'maverick' is opt-in (DIFFS=...), so GEN_SEED plans stay what they were

// Logic frames per drawn frame. The simulation does not depend on it (docs/DATASET.md), only speed does.
const LOGIC_BATCH = Number(process.env.LOGIC_BATCH || 30);

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function planMatches({ n, genSeed, maps, factions, diffs }) {
  const rnd = mulberry32(genSeed);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const plans = [];
  for (let i = 0; i < n; i++) {
    plans.push({
      map: pick(maps),
      factions: [pick(factions), pick(factions)],
      diffs: [pick(diffs), pick(diffs)],
      seed: Math.floor(rnd() * 0x7fffffff),
    });
  }
  return plans;
}

// The engine's '[DATASET] <name> k=v k=v' summary lines (DatasetDump.cpp matchSummary) as objects.
export function parseSummary(logs) {
  const kv = (l) => Object.fromEntries(l.split(' ').slice(2).filter((t) => t.includes('=')).map((t) => {
    const i = t.indexOf('='); const v = t.slice(i + 1);
    return [t.slice(0, i), v === '' || isNaN(Number(v)) ? v : Number(v)];
  }));
  const of = (name) => logs.filter((l) => l.startsWith(`[DATASET] ${name} `)).map(kv);
  return { players: of('dataset.player').sort((a, b) => a.slot - b.slot), speed: of('dataset.speed')[0] || null,
    slowest: String(of('dataset.slowest')[0]?.list || '').split(',').filter(Boolean).map((x) => x.split(':').map(Number)),
    slow_steps: of('dataset.slow'), preload_ms: of('dataset.preload')[0]?.ms ?? null };
}

const gxotel = (logs) => logs.filter((l) => l.startsWith('[gxotel] ')).map((l) => l.slice(9));

function lastLogicFrame(logs) {
  for (let i = logs.length - 1; i >= 0; i--) {
    const m = logs[i].match(/"n":"logic\.frame","v":(\d+)/);
    if (m) return Number(m[1]);
  }
  return null;
}

// One match: boot, wait for the engine's own dataset.match_end, then read the CLOSED replay.
// "Closed" is checked, not assumed: stopRecording() writes the header's frame count, which is 0
// while the file is still being recorded -- so frameCount > 0 is the oracle that the recorder
// finished, not a sleep.
export async function generateOne(plan, { out, id, port, maxFrames, timeoutMs, gpu = !!process.env.CAPGPU }) {
  if (!process.env.GX_CHROME_FLAGS) process.env.GX_CHROME_FLAGS = FAST_CHROME_FLAGS;
  const tune = plan.tune || ['', ''];
  const extra = ['-aivsai', '-factions', plan.factions.join(','), '-aidiffs', plan.diffs.join(','),
    '-gameseed', String(plan.seed), '-maxframes', String(maxFrames),
    ...tune.flatMap((t, s) => (t ? ['-aitune', `${s}:${t}`] : [])), ...(plan.aiLog ? ['-ailog'] : []),
    ...(LOGIC_BATCH > 1 ? ['-logicbatch', String(LOGIC_BATCH)] : []), ...(plan.flags || [])].join(' ');
  const stamp = buildStamp();
  const t0 = Date.now();
  const srv = startServer(port, { map: plan.map, extra });
  await waitForServerUp(srv);
  let replay = null; let decisions = null; let endLine = null; let logsCopy = []; let logsRef = null;
  try {
    await withDeadline(withSession(srv.url, async ({ send, sessionId, logs }) => {
      logsRef = logs;
      let lastReport = Date.now(); let lastFrameSeen = null;
      while (!endLine) {
        endLine = logs.find((l) => l.startsWith('[DATASET] dataset.match_end')) || null;
        const bad = logs.find((l) => l.includes('[MAP] no objects') || l.startsWith('[DATASET] unknown faction')
          || l.startsWith('[DATASET] dataset.tune_error') || l.startsWith('[EXCEPTION]') || l.includes('Aborted('));
        if (bad) throw new Error(`engine reported: ${bad}`);
        if (endLine) break;
        if (Date.now() - lastReport > 60000) {
          const f = lastLogicFrame(logs);
          console.error(`${NAME}: [${id}] logic frame ${f ?? '?'} after ${Math.round((Date.now() - t0) / 1000)} s`);
          // A stalled frame counter is the one failure this loop cannot see by itself: show what
          // the page said last so a hung or paused game is diagnosable from this log alone.
          if (f !== null && f === lastFrameSeen) {
            const tail = logs.filter((l) => !l.startsWith('[gxotel] ')).slice(-8);
            console.error(`${NAME}: [${id}] frame counter has not moved for 60 s; last page lines:\n  ${tail.join('\n  ')}`);
          }
          lastFrameSeen = f;
          lastReport = Date.now();
        }
        await sleep(1000);
      }
      // Wait for the recorder to close the file (header frame count filled in).
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const fc = await evalValue(send, sessionId, `(() => { try {
          const b = window.Module.FS.readFile(${JSON.stringify(REPLAY_PATH)});
          return new DataView(b.buffer, b.byteOffset).getUint32(14, true); } catch (e) { return -1; } })()`);
        if (fc > 0) { replay = await readPageFile(send, sessionId, REPLAY_PATH); break; }
        await sleep(500);
      }
      if (plan.aiLog) decisions = await readPageFile(send, sessionId, DECISIONS_PATH);
      logsCopy = logs.slice();
    }, { gpu, windowSize: [800, 600] }), timeoutMs, `[${id}] match`);
  } finally {
    await stopServer(srv);
    // GX_SAVE_PAGE_LOG=1: keep every page console line (scripts/sanitizer-gate.sh scans them for
    // ASan/UBSan/stack-check reports), also when the match failed or aborted.
    if (process.env.GX_SAVE_PAGE_LOG === '1' && logsRef) writeFileSync(join(out, `${id}.console.log`), logsRef.join('\n') + '\n');
  }
  if (!replay) throw new Error(`[${id}] match ended (${endLine}) but the replay header was never finalised -- ` +
    `stopRecording() did not run; not saving a half-written replay`);
  const wallMs = Date.now() - t0;
  const parsed = parseReplay(replay);
  const opts = parseGameOptions(parsed.header.gameOptions);
  const end = Object.fromEntries((endLine.split(' ').slice(2)).map((kv) => kv.split('=')).map(([k, v]) => [k, isNaN(Number(v)) ? v : Number(v)]));
  const sidecar = {
    schema: 1,
    id,
    generator: 'web-runtime/dataset/generate-replays.mjs',
    created: new Date().toISOString(),
    build: stamp,
    map: plan.map,
    slots: [0, 1].map((s) => ({ slot: s, faction: plan.factions[s], ai_difficulty: plan.diffs[s], ...(tune[s] ? { ai_tune: tune[s] } : {}) })),
    seed: plan.seed,
    max_frames: maxFrames,
    end: { reason: end.reason, frame: end.frame, winner_player_index: end.winner },
    summary: parseSummary(logsCopy),
    frame_count: parsed.header.frameCount,
    replay_commands: parsed.commands.length,
    wall_ms: wallMs,
    replay_bytes: replay.length,
    replay_sha256: sha256(replay),
    replay_game_options: opts,
    telemetry_records: gxotel(logsCopy).length,
  };
  writeFileSync(join(out, `${id}.rep`), replay);
  if (decisions) writeFileSync(join(out, `${id}.decisions.ndjson`), decisions);
  writeFileSync(join(out, `${id}.json`), JSON.stringify(sidecar, null, 2) + '\n');
  return sidecar;
}

async function main() {
  requireGpu(NAME);
  const n = Number(process.env.N || 1);
  const outArg = process.env.OUT || 'build/dataset/replays';
  const out = isAbsolute(outArg) ? outArg : join(ENG, outArg);
  const genSeed = Number(process.env.GEN_SEED || 1);
  const maxFrames = Number(process.env.MAX_FRAMES ?? 36000);
  const maps = process.env.MAPS ? process.env.MAPS.split(';').filter(Boolean) : DEFAULT_MAPS;
  const factions = process.env.FACTIONS ? process.env.FACTIONS.split(',').filter(Boolean) : DEFAULT_FACTIONS;
  const diffs = process.env.DIFFS ? process.env.DIFFS.split(',').filter(Boolean) : DEFAULT_DIFFS;
  const port = Number(process.env.PORT || 8230);
  const timeoutMs = Number(process.env.MATCH_TIMEOUT_MS || (300000 + (maxFrames || 108000) / 15 * 1000));
  mkdirSync(out, { recursive: true });
  const plans = planMatches({ n, genSeed, maps, factions, diffs });
  let ok = 0;
  for (let i = 0; i < plans.length; i++) {
    const id = `m${String(genSeed).padStart(4, '0')}-${String(i).padStart(4, '0')}`;
    const p = { ...plans[i], aiLog: process.env.AI_LOG === '1' };
    console.error(`${NAME}: [${id}] ${p.map} ${p.factions.join(' vs ')} (${p.diffs.join('/')}) seed=${p.seed}`);
    try {
      const s = await generateOne(p, { out, id, port, maxFrames, timeoutMs });
      ok++;
      console.log(`${id}: ${s.end.reason} at frame ${s.frame_count}, ${s.replay_bytes} bytes, ` +
        `${(s.wall_ms / 1000).toFixed(0)} s wall -> ${join(out, id)}.rep`);
    } catch (e) {
      console.error(`${NAME}: [${id}] FAILED: ${e.message}`);
    }
  }
  console.log(`${ok}/${plans.length} matches written to ${out}`);
  if (ok !== plans.length) process.exit(1);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => { console.error(`${NAME}: FAIL: ${e.message}`); process.exit(1); });
}
