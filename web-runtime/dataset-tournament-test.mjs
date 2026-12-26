// SPDX-License-Identifier: GPL-3.0-or-later
// Fast unit test (no browser, no engine) for the AI tournament: pairing, winner attribution, scoring
// and the parser of the engine's match summary lines. Usage: node web-runtime/dataset-tournament-test.mjs
import assert from 'node:assert/strict';
import { parseAi, planPairs, winnerOf, score, wilson } from './dataset/tournament.mjs';
import { candidates, points, SPACE } from './dataset/tune-ai.mjs';
import { parseSummary, planMatches, DEFAULT_MAPS, DEFAULT_FACTIONS, DEFAULT_DIFFS } from './dataset/generate-replays.mjs';

assert.deepEqual(parseAi('maverick'), { level: 'maverick', tune: '' });
assert.deepEqual(parseAi('hard:TeamSeconds=5,Wealthy=4000'), { level: 'hard', tune: 'TeamSeconds=5,Wealthy=4000' });
for (const bad of ['brutal', 'hard:', 'hard:TeamSeconds', 'hard:TeamSeconds=5 -stress', 'hard:TeamSeconds=x']) {
  if (bad === 'hard:') { assert.equal(parseAi(bad).tune, ''); continue; }
  assert.throws(() => parseAi(bad), undefined, bad);
}

const plans = planPairs({ pairs: 3, genSeed: 7, maps: DEFAULT_MAPS, factions: DEFAULT_FACTIONS,
  a: parseAi('maverick'), b: parseAi('hard:TeamSeconds=5') });
assert.equal(plans.length, 6);
assert.equal(new Set(plans.map((p) => p.id)).size, 6);
for (let i = 0; i < 6; i += 2) {
  const [x, y] = [plans[i], plans[i + 1]];
  // Same situation, AIs swapped; the overrides must move together with their AI.
  assert.deepEqual([x.map, x.factions, x.seed], [y.map, y.factions, y.seed]);
  assert.deepEqual(x.diffs, ['maverick', 'hard']); assert.deepEqual(x.tune, ['', 'TeamSeconds=5']);
  assert.deepEqual(y.diffs, ['hard', 'maverick']); assert.deepEqual(y.tune, ['TeamSeconds=5', '']);
}

const summary = parseSummary(['noise', '[DATASET] dataset.player slot=1 player=3 defeated=0 money=10',
  '[DATASET] dataset.player slot=0 player=2 defeated=1 money=0', '[DATASET] dataset.speed frames=9 p99_ms=1.5']);
assert.deepEqual(summary.players.map((p) => p.slot), [0, 1]);
assert.equal(summary.speed.p99_ms, 1.5);
const side = (reason, winner) => ({ end: { reason, winner_player_index: winner }, summary });
assert.equal(winnerOf(side('defeat', 3), 1), 'A');
assert.equal(winnerOf(side('defeat', 3), 0), 'B');
assert.equal(winnerOf(side('defeat', 2), 0), 'A');
assert.equal(winnerOf(side('defeat', -1), 0), null);
assert.equal(winnerOf(side('maxframes', -1), 0), null);

const t = score([{ pair: 0, winner: 'A' }, { pair: 0, winner: 'A' }, { pair: 1, winner: 'A' }, { pair: 1, winner: 'B' },
  { pair: 2, winner: null }, { pair: 2, winner: 'A' }]);
assert.deepEqual([t.a_wins, t.b_wins, t.no_winner, t.a_sweeps, t.b_sweeps], [4, 1, 1, 1, 0]);
assert.equal(t.a_share, 0.8);
const [lo, hi] = wilson(8, 10);   // published value: 0.490 to 0.943
assert.ok(Math.abs(lo - 0.490) < 0.001 && Math.abs(hi - 0.943) < 0.001, `${lo} ${hi}`);

// GEN_SEED plans must stay reproducible (sidecars and docs name them): pinned to a plan made on 26 Dec 2026.
assert.deepEqual(planMatches({ n: 2, genSeed: 1, maps: DEFAULT_MAPS, factions: DEFAULT_FACTIONS, diffs: DEFAULT_DIFFS }), [
  { map: 'Maps\\Bitter Winter.map', factions: ['FactionAmerica', 'FactionChinaTankGeneral'], diffs: ['hard', 'hard'], seed: 603665175 },
  { map: 'Maps\\Bitter Winter.map', factions: ['FactionChinaNukeGeneral', 'FactionAmericaSuperWeaponGeneral'], diffs: ['hard', 'medium'], seed: 1049664918 },
]);
const cands = candidates(50, 3);
assert.deepEqual(cands, candidates(50, 3));
for (const c of cands) {
  const got = Object.fromEntries(parseAi(`hard:${c.tune}`).tune.split(',').map((kv) => kv.split('=')));
  for (const [k, [min, max]] of Object.entries(SPACE)) assert.ok(Number(got[k]) >= min && Number(got[k]) <= max, `${k}=${got[k]}`);
}
assert.equal(points({ played: 4, a_wins: 2, no_winner: 1 }), 0.625);
console.log('dataset-tournament-test: PASS');
