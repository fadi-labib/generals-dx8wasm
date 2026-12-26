// SPDX-License-Identifier: GPL-3.0-or-later
// Automatic tuning of the skirmish AI's pacing values (AIData.ini) by playing matches.
// See docs/DATASET.md "Tuning the AI".
//
// Successive halving: random candidates each play the stock AI of the same level over the same
// pairs, the better half goes on to new pairs, and so on. The last one standing is then judged on
// pairs no round has used ("final"). Only that number counts: the best of many noisy scores is
// partly the luckiest one, so its score in the selection rounds is too high by construction.
//
// Usage (copy/paste):
//   CAPGPU=1 LEVEL=hard JOBS=3 node web-runtime/dataset/tune-ai.mjs
//
// Env: LEVEL (default hard), CANDIDATES (default 12), ROUND_PAIRS (default 3), FINAL_PAIRS (default 20),
//      SEED (default 1), JOBS (default 2), MAX_FRAMES (default 108000), OUT, PORT (default 8260).
// Resumes when re-run with the same OUT.
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { ENG, requireGpu, buildStamp } from './lib.mjs';
import { DEFAULT_MAPS, DEFAULT_FACTIONS } from './generate-replays.mjs';
import { parseAi, planPairs, playAll, score } from './tournament.mjs';

const NAME = 'tune-ai.mjs';
// [low, high, decimals]; stock value in the comment. StructureSeconds is 0 in the stock file, which
// makes the two Structures*Rate values dead (they divide it), so they are not searched.
export const SPACE = {
  TeamSeconds: [2, 20, 1],                          // 10
  Wealthy: [2000, 12000, 0],                        // 7000
  Poor: [500, 3000, 0],                             // 2000
  TeamsWealthyRate: [1, 6, 2],                      // 2.0
  TeamsPoorRate: [0.4, 1.5, 2],                     // 0.6
  TeamResourcesToStart: [0.05, 0.6, 2],             // 0.1
  RebuildDelayTimeSeconds: [5, 60, 0],              // 30
  SupplyCenterSafeRadius: [150, 500, 0],            // 300
  MaxRecruitRadius: [300, 1500, 0],                 // 500
  SkirmishBaseDefenseExtraDistance: [50, 300, 0],   // 150
};

function rng(a) {   // mulberry32, as in generate-replays.mjs
  return () => {
    a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Log-uniform, so halving and doubling a value are equally likely.
export function candidates(n, seed) {
  const rnd = rng(seed);
  return Array.from({ length: n }, (_, i) => ({ name: `c${String(i).padStart(2, '0')}`,
    tune: Object.entries(SPACE).map(([k, [lo, hi, dec]]) => `${k}=${(lo * (hi / lo) ** rnd()).toFixed(dec)}`).join(',') }));
}

// Share of points: 1 for a win, half for a match nobody won.
export const points = (t) => (t.played ? (t.a_wins + t.no_winner / 2) / t.played : 0);

async function main() {
  requireGpu(NAME);
  const env = process.env; const level = env.LEVEL || 'hard';
  const seed = Number(env.SEED || 1); const roundPairs = Number(env.ROUND_PAIRS || 3);
  const outArg = env.OUT || 'build/dataset/tune'; const out = isAbsolute(outArg) ? outArg : join(ENG, outArg);
  const opts = { maxFrames: Number(env.MAX_FRAMES || 108000), port: Number(env.PORT || 8260), jobs: Math.max(1, Number(env.JOBS || 2)) };
  mkdirSync(out, { recursive: true });
  const setup = JSON.stringify({ level, seed, roundPairs, candidates: Number(env.CANDIDATES || 12), maxFrames: opts.maxFrames, wasm: buildStamp().wasm_sha256 });
  const setupFile = join(out, 'setup.json');
  if (existsSync(setupFile) && readFileSync(setupFile, 'utf8') !== setup) throw new Error(`${out} holds a run with another setup or build; use another OUT`);
  writeFileSync(setupFile, setup);

  let failures = 0;
  const play = async (field, pairs, genSeed, dir) => {
    const plans = field.flatMap((c) => planPairs({ pairs, genSeed, maps: DEFAULT_MAPS, factions: DEFAULT_FACTIONS,
      a: parseAi(`${level}:${c.tune}`), b: parseAi(level) }).map((p) => ({ ...p, id: `${dir}-${c.name}-${p.id}`, cand: c.name })));
    const owner = new Map(plans.map((p) => [p.id, p.cand]));
    const { results, failed } = await playAll(plans, { out, ...opts, names: ['tuned', 'stock'] });
    failures += failed.length;
    return new Map(field.map((c) => [c.name, results.filter((r) => owner.get(r.id) === c.name)]));
  };

  let field = candidates(Number(env.CANDIDATES || 12), seed);
  const seen = new Map(field.map((c) => [c.name, []])); const rounds = [];
  for (let round = 1; field.length > 1; round++) {
    const got = await play(field, roundPairs * round, seed * 1000 + round, `r${round}`);
    for (const c of field) seen.get(c.name).push(...got.get(c.name));
    // Ranked on everything a candidate has played so far, not on the last round alone.
    const table = field.map((c) => ({ ...c, ...score(seen.get(c.name)) })).sort((x, y) => points(y) - points(x));
    rounds.push(table);
    console.log(`\nround ${round}:`);
    for (const t of table) console.log(`  ${t.name} ${(points(t) * 100).toFixed(0)}% points (${t.a_wins} won, ${t.b_wins} lost, ${t.no_winner} open)`);
    field = table.slice(0, Math.ceil(field.length / 2)).map(({ name, tune }) => ({ name, tune }));
  }
  const best = field[0];
  const final = score((await play([best], Number(env.FINAL_PAIRS || 20), seed * 1000 + 999, 'final')).get(best.name));
  writeFileSync(join(out, 'tune.json'), JSON.stringify({ setup: JSON.parse(setup), best, final, rounds, failures }, null, 2) + '\n');
  const [lo, hi] = final.a_share_ci95.map((x) => `${(x * 100).toFixed(0)}%`);
  console.log(`\nbest: ${best.name} ${best.tune}\nfinal, on unseen matches: tuned ${level} won ${final.a_wins}, stock ${level} won ${final.b_wins}, no winner ${final.no_winner} ` +
    `(95% range ${lo} to ${hi} of decided matches). ${final.a_share_ci95[0] > 0.5 ? 'Tuned is stronger.' : 'NOT proven stronger.'}${failures ? ` ${failures} matches failed.` : ''}`);
  if (failures) process.exit(1);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((e) => { console.error(`${NAME}: FAIL: ${e.message}`); process.exit(1); });
}
