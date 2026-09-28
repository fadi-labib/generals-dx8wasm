// SPDX-License-Identifier: GPL-3.0-only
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

export function computeChanges(prev, next) {
  if (!prev || prev.match_id !== next.match_id) return { first_look: true };
  const out = {};
  const put = (k, o) => { if (Object.keys(o).length) out[k] = o; };
  const s = diffCounts(prev.structures, next.structures);
  put('structures_started', s.up);
  put('structures_completed', completed(prev.build_plan, next.build_plan));
  put('structures_lost', s.down);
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
