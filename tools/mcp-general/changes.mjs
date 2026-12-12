// SPDX-License-Identifier: GPL-3.0-or-later
//
// "Since your last look" and factual alerts, computed in the MCP server from two
// raw engine snapshots of the same match. The first live match showed the model
// diffing snapshots by hand and missing a lost Power Plant; this does the diff.
// Alerts are facts, never advice: the model decides what to do.

const counts = (o) => (o && typeof o === 'object' ? o : {});

function diffCounts(prev, next) {
  const up = {}, down = {};
  const p = counts(prev), n = counts(next);
  for (const k of new Set([...Object.keys(p), ...Object.keys(n)])) {
    const d = (n[k] ?? 0) - (p[k] ?? 0);
    if (d > 0) up[k] = d; else if (d < 0) down[k] = -d;
  }
  return { up, down };
}

function enemySeen(snap) {
  const total = {};
  for (const pl of snap?.enemy?.players ?? []) {
    for (const src of [pl?.last_seen?.army_seen, pl?.last_seen?.structures_seen]) {
      for (const [k, v] of Object.entries(counts(src))) total[k] = (total[k] ?? 0) + v;
    }
  }
  return total;
}

// Order-independent: `set_build_priorities` can reorder the engine's build
// list between two observes (ControlBridge.cpp ~1019-1069), so pairing plan
// entries by index misses or misattributes completions right after a
// reorder. Count finished entries (built && not a scaffold) per template on
// each side instead, and report the rise -- a reorder alone never changes
// those per-template counts.
function finishedCounts(plan) {
  const out = {};
  if (!Array.isArray(plan)) return out;
  for (const e of plan) {
    if (e && e.built === true && e.under_construction !== true) {
      out[e.template] = (out[e.template] ?? 0) + 1;
    }
  }
  return out;
}

const templatesIn = (plan) => new Set((Array.isArray(plan) ? plan : [])
  .filter((e) => e && typeof e.template === 'string').map((e) => e.template));

function completed(prevPlan, nextPlan) {
  const out = {};
  if (!Array.isArray(prevPlan) || !Array.isArray(nextPlan)) return out;
  const prevTemplates = templatesIn(prevPlan);
  const nextTemplates = templatesIn(nextPlan);
  const prev = finishedCounts(prevPlan);
  const next = finishedCounts(nextPlan);
  for (const t of prevTemplates) {
    if (!nextTemplates.has(t)) continue; // template must exist on both sides
    const d = (next[t] ?? 0) - (prev[t] ?? 0);
    if (d > 0) out[t] = d;
  }
  return out;
}

// `structures` counts alone net a building destroyed and a new one of the
// same type started in the same interval to zero. The build plan keeps both:
// per template, count entries that are finished (built, not a scaffold),
// scaffolds (built, under construction) and unbuilt. Order-independent, like
// completed(). Between two snapshots, for one template:
//   finished only drops by a loss      -> losses >= finished decrease
//   unbuilt only rises by a loss       -> losses >= unbuilt increase
//   scaffolds only rise by a start     -> starts >= scaffold increase
//   unbuilt only drops by a start      -> starts >= unbuilt decrease
// Each is a lower bound, so the max of them is safe to report. Only templates
// with the same number of entries on both sides are read. The engine's
// set_build_list (set_build_priorities) only reorders the list and never adds or
// drops entries, so this guard is defensive: a changed entry count (a different
// list, e.g. after the AI rewrote it) is read as neither.
//
// GLA rebuild holes: a destroyed GLA building leaves a hole that its entry points
// at (built:true, under_construction:true, rebuilding:true) and that rebuilds the
// building by itself. A hole is counted apart from scaffolds, so
//   holes only rise by a GLA loss      -> rebuilding = hole increase
// and the loss shows as lost + rebuilding, not lost + started. An engine without
// the `rebuilding` flag reads holes as scaffolds, as before.
function planStates(plan) {
  const out = {};
  if (!Array.isArray(plan)) return out;
  for (const e of plan) {
    if (!e || typeof e.template !== 'string') continue;
    const c = (out[e.template] ??= { n: 0, finished: 0, scaffold: 0, hole: 0, unbuilt: 0 });
    c.n += 1;
    if (e.built !== true) c.unbuilt += 1;
    else if (e.rebuilding === true) c.hole += 1;
    else if (e.under_construction === true) c.scaffold += 1;
    else c.finished += 1;
  }
  return out;
}

function planLostStarted(prevPlan, nextPlan) {
  const lost = {}, started = {}, rebuilding = {};
  if (!Array.isArray(prevPlan) || !Array.isArray(nextPlan)) return { lost, started, rebuilding };
  const p = planStates(prevPlan), n = planStates(nextPlan);
  for (const [t, a] of Object.entries(p)) {
    const b = n[t];
    if (!b || b.n !== a.n) continue;
    // A hole destroyed before it finished leaves the entry unbuilt; that building was
    // already reported lost when the hole appeared, so it is not a second loss.
    const l = Math.max(0, a.finished - b.finished, (b.unbuilt - a.unbuilt) - Math.max(0, a.hole - b.hole));
    // An unbuilt entry re-pointed at a hole (processBaseBuilding does it up to 2 s after
    // the loss) is a rebuild, not a start: take the hole rise off the unbuilt drop.
    const st = Math.max(0, b.scaffold - a.scaffold, (a.unbuilt - b.unbuilt) - Math.max(0, b.hole - a.hole));
    const rb = Math.max(0, b.hole - a.hole);
    if (l > 0) lost[t] = l;
    if (st > 0) started[t] = st;
    if (rb > 0) rebuilding[t] = rb;
  }
  return { lost, started, rebuilding };
}

// The hole is itself a structure (GLAHole, Chem_GLAHole, Demo_GLAHole,
// Slth_GLAHole). Its appearing is not a start, its going away not a loss.
const HOLE_RE = /(^|_)GLAHole$/;
const withoutHoles = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !HOLE_RE.test(k)));

// Templates with a rebuild hole in either snapshot's plan. For these the
// structures count is not evidence of a start or loss: the hole's worker places
// the rebuild scaffold (RebuildHoleBehavior, ~20 s after the loss) while the
// entry stays on the hole until the rebuild finishes (AIPlayer), so that
// scaffold appearing -- or being killed with the hole still there -- moves
// structures[t] without being a new start or a second loss. The plan's own
// evidence still counts. Only when that evidence is read at all: the same guard as
// planLostStarted (same entry count on both sides), else the count diff stays.
function holeTemplates(prevPlan, nextPlan) {
  const out = new Set();
  const p = planStates(prevPlan), n = planStates(nextPlan);
  for (const [t, a] of Object.entries(p)) {
    const b = n[t];
    if (b && b.n === a.n && (a.hole > 0 || b.hole > 0)) out.add(t);
  }
  return out;
}
const without = (o, drop) => Object.fromEntries(Object.entries(o).filter(([k]) => !drop.has(k)));

const maxMerge = (a, b) => {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = Math.max(out[k] ?? 0, v);
  return out;
};

export function computeChanges(prev, next) {
  if (!prev || prev.match_id !== next.match_id) return { first_look: true };
  const out = {};
  const put = (k, o) => { if (Object.keys(o).length) out[k] = o; };
  const s = diffCounts(prev.structures, next.structures);
  const bp = planLostStarted(prev.build_plan, next.build_plan);
  const holes = holeTemplates(prev.build_plan, next.build_plan);
  put('structures_started', maxMerge(without(withoutHoles(s.up), holes), bp.started));
  put('structures_completed', completed(prev.build_plan, next.build_plan));
  put('structures_lost', maxMerge(without(withoutHoles(s.down), holes), bp.lost));
  put('structures_rebuilding', bp.rebuilding);
  const u = diffCounts(prev.army?.by_type, next.army?.by_type);
  put('units_new', u.up);
  put('units_gone', u.down);
  put('enemy_seen', diffCounts(enemySeen(prev), enemySeen(next)).up);
  return out;
}

const BUILDER_RE = /Dozer|Worker/;

export function computeAlerts(snap) {
  const a = [];
  if (snap?.self?.under_attack === true) a.push('under_attack');
  if ((snap?.self?.power?.surplus ?? 0) < 0) a.push('power_negative');
  const building = (snap?.build_plan ?? []).some((e) => e && e.under_construction === true);
  if ((snap?.self?.cash ?? 0) >= 3000 && (snap?.production ?? []).length === 0 && !building) a.push('cash_unspent');
  if (snap?.match === 'won' || snap?.match === 'lost') a.push('match_over');
  if (snap?.economy && snap.economy.supply_collectors === 0 && snap.economy.income_per_min === 0) {
    a.push('economy_stalled');
  }
  if (snap?.army?.by_type && !Object.keys(snap.army.by_type).some((t) => BUILDER_RE.test(t))) {
    a.push('no_builders');
  }
  return a;
}
