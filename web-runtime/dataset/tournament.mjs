// SPDX-License-Identifier: GPL-3.0-or-later
// AI tournament: is AI A stronger than AI B? See docs/DATASET.md "AI tournament".
//
// Plays PAIRS of matches. Both matches of a pair have the same map, factions, start positions and
// seed; only the two AIs change places. So a strong faction or start position helps each AI once and
// cannot decide the result. A match with no winner at the frame cap counts for nobody.
//
// An AI is a level (easy|medium|hard|maverick), optionally with AIData overrides:
//   hard  |  maverick  |  hard:TeamSeconds=5,Wealthy=4000
//
// Usage (copy/paste):
//   CAPGPU=1 A=maverick B=hard PAIRS=20 JOBS=3 node web-runtime/dataset/tournament.mjs
//
// Env: A, B, PAIRS (default 10), JOBS (matches at once, default 2), GEN_SEED (default 1),
//      MAX_FRAMES (default 72000 = 40 game minutes), MAPS / FACTIONS (as generate-replays.mjs),
//      AI_LOG=1 (save decisions), OUT (default build/dataset/tournament), PORT (default 8640; clear of the ports ci.sh uses).
// Finished matches are kept and skipped on a re-run with the same OUT, so an interrupted run resumes.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { ENG, requireGpu, buildStamp } from './lib.mjs';
import { planMatches, generateOne, DEFAULT_MAPS, DEFAULT_FACTIONS } from './generate-replays.mjs';

const NAME = 'tournament.mjs';
const LEVELS = ['easy', 'medium', 'hard', 'maverick'];

export function parseAi(spec) {
  const i = spec.indexOf(':');
  const level = i < 0 ? spec : spec.slice(0, i);
  const tune = i < 0 ? '' : spec.slice(i + 1);
  if (!LEVELS.includes(level)) throw new Error(`unknown AI level "${level}" in "${spec}" (use ${LEVELS.join(', ')})`);
  if (tune && !/^[A-Za-z]+=-?[\d.]+(,[A-Za-z]+=-?[\d.]+)*$/.test(tune)) throw new Error(`bad overrides in "${spec}" (use Key=number,Key=number)`);
  return { level, tune };
}

export function planPairs({ pairs, genSeed, maps, factions, a, b }) {
  return planMatches({ n: pairs, genSeed, maps, factions, diffs: ['hard'] }).flatMap((p, i) => [0, 1].map((aSlot) => {
    const slots = aSlot === 0 ? [a, b] : [b, a];
    return { ...p, pair: i, aSlot, id: `p${String(i).padStart(3, '0')}-${aSlot === 0 ? 'ab' : 'ba'}`,
      diffs: slots.map((x) => x.level), tune: slots.map((x) => x.tune) };
  }));
}

// 'A', 'B' or null (no winner) for one sidecar.
export function winnerOf(sidecar, aSlot) {
  if (sidecar.end.reason !== 'defeat') return null;
  const w = sidecar.summary.players.find((p) => p.player === sidecar.end.winner_player_index);
  return w ? (w.slot === aSlot ? 'A' : 'B') : null;
}

// 95% Wilson interval for A's share of the decided matches.
export function wilson(wins, n, z = 1.96) {
  if (!n) return [0, 1];
  const p = wins / n; const d = 1 + z * z / n;
  const c = p + z * z / (2 * n); const h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [Math.max(0, (c - h) / d), Math.min(1, (c + h) / d)];
}

export function score(results) {
  const a = results.filter((r) => r.winner === 'A').length;
  const b = results.filter((r) => r.winner === 'B').length;
  const pairs = new Map();
  for (const r of results) pairs.set(r.pair, [...(pairs.get(r.pair) || []), r.winner]);
  // A pair is a clean win only if the same AI won from both sides.
  const swept = (x) => [...pairs.values()].filter((w) => w.length === 2 && w.every((v) => v === x)).length;
  return { played: results.length, a_wins: a, b_wins: b, no_winner: results.length - a - b,
    a_share: a + b ? a / (a + b) : null, a_share_ci95: wilson(a, a + b), a_sweeps: swept('A'), b_sweeps: swept('B') };
}

// Plays (or loads, if already in `out`) every planned match, `jobs` at a time.
export async function playAll(plans, { out, maxFrames, port, jobs, aiLog = false, names = ['A', 'B'] }) {
  const results = []; const failed = []; const queue = [...plans];
  const run = async (worker) => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      const file = join(out, `${p.id}.json`);
      try {
        const s = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8'))
          : await generateOne({ ...p, aiLog }, { out, id: p.id, port: port + worker, maxFrames,
            timeoutMs: 300000 + maxFrames / 15 * 1000 });
        const r = { id: p.id, pair: p.pair, winner: winnerOf(s, p.aSlot), map: p.map, factions: p.factions, a_slot: p.aSlot,
          frame: s.end.frame, speed: s.summary.speed, players: s.summary.players, wall_ms: s.wall_ms };
        results.push(r);
        console.log(`${p.id}: ${r.winner ? `${r.winner} (${names[r.winner === 'A' ? 0 : 1]}) won` : 'no winner'} after ` +
          `${(r.frame / 1800).toFixed(1)} game min, ${p.map} ${p.factions.join(' vs ')}, p99 ${r.speed?.p99_ms} ms, ` +
          `peak ${r.speed?.peak_objects} objects, ${(s.wall_ms / 1000).toFixed(0)} s wall`);
      } catch (e) { failed.push({ id: p.id, error: e.message }); console.error(`${p.id}: FAILED: ${e.message}`); }
    }
  };
  await Promise.all(Array.from({ length: jobs }, (_, i) => run(i)));
  results.sort((x, y) => x.id.localeCompare(y.id));
  return { results, failed };
}

async function main() {
  requireGpu(NAME);
  const env = process.env;
  const a = parseAi(env.A || 'maverick'); const b = parseAi(env.B || 'hard');
  const outArg = env.OUT || 'build/dataset/tournament';
  const out = isAbsolute(outArg) ? outArg : join(ENG, outArg);
  const maxFrames = Number(env.MAX_FRAMES ?? 72000);
  const port = Number(env.PORT || 8640);
  const jobs = Math.max(1, Number(env.JOBS || 2));
  const plans = planPairs({ pairs: Number(env.PAIRS || 10), genSeed: Number(env.GEN_SEED || 1), a, b,
    maps: env.MAPS ? env.MAPS.split(';').filter(Boolean) : DEFAULT_MAPS,
    factions: env.FACTIONS ? env.FACTIONS.split(',').filter(Boolean) : DEFAULT_FACTIONS });
  mkdirSync(out, { recursive: true });
  // Results of different builds or different AIs must not be added up.
  const setup = { a: env.A || 'maverick', b: env.B || 'hard', max_frames: maxFrames, wasm_sha256: buildStamp().wasm_sha256 };
  const setupFile = join(out, 'setup.json');
  if (existsSync(setupFile) && readFileSync(setupFile, 'utf8') !== JSON.stringify(setup)) {
    throw new Error(`${out} holds a tournament with another setup or build; use another OUT`);
  }
  writeFileSync(setupFile, JSON.stringify(setup));
  const { results, failed } = await playAll(plans, { out, maxFrames, port, jobs, aiLog: env.AI_LOG === '1',
    names: [setup.a, setup.b] });
  const total = score(results);
  writeFileSync(join(out, 'results.json'), JSON.stringify({ setup, total, failed, results }, null, 2) + '\n');
  const pct = (x) => `${(x * 100).toFixed(0)}%`;
  console.log(`\nA = ${setup.a}, B = ${setup.b}: A won ${total.a_wins}, B won ${total.b_wins}, no winner ${total.no_winner}, failed ${failed.length}`);
  if (total.a_share !== null) console.log(`A won ${pct(total.a_share)} of the decided matches (95% range ${total.a_share_ci95.map(pct).join(' to ')}); ` +
    `won both sides of a pair: A ${total.a_sweeps}, B ${total.b_sweeps}`);
  if (failed.length) process.exit(1);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => { console.error(`${NAME}: FAIL: ${e.message}`); process.exit(1); });
}
