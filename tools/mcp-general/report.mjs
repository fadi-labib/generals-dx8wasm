// SPDX-License-Identifier: GPL-3.0-or-later
//
// Plain-text report line(s) for a tool result, meant for a human or a model
// to skim before it bothers with the JSON block. Pure function, no I/O.
// docs/LLM-GENERAL.md §5/§6 give the exact reply shapes this reads; field
// names here are the real ones, not invented (see the `attack` note below).

const WRITE_TOOLS = new Set([
  'set_build_priorities', 'set_team_priorities', 'build_now', 'train_now', 'attack', 'scout',
]);

const join = (obj) => Object.keys(obj).join(', ');
const joinCounts = (obj) => Object.entries(obj).map(([t, c]) => `${t} x${c}`).join(', ');

// The per-template parts of "Since last look" (from `changes`) already use
// "lost <template>" for a structure named by the build plan/structures diff
// (e.g. "lost AmericaPowerPlant"). The engine's own cumulative loss COUNTERS
// (`losses_since_last_observe`) used to render as a second, differently
// shaped "lost: N building(s)" clause right after it -- on a single loss
// that read as "lost AmericaPowerPlant; lost: 1 building", which looks like
// two separate losses. Render the counters as one unambiguous `totals:`
// clause instead (never starting with the bare word "lost"), always after
// the per-template parts, carrying both the "lost" and "destroyed" counters
// together so there is exactly one totals clause per report line.
function countBits(units, buildings) {
  const bits = [];
  if (units) bits.push(`${units} unit${units === 1 ? '' : 's'}`);
  if (buildings) bits.push(`${buildings} building${buildings === 1 ? '' : 's'}`);
  return bits;
}

function totalsClause(losses) {
  const bits = [];
  const lost = countBits(losses?.units_lost ?? 0, losses?.buildings_lost ?? 0);
  if (lost.length) bits.push(`lost ${lost.join(', ')}`);
  const destroyed = countBits(losses?.units_destroyed ?? 0, losses?.buildings_destroyed ?? 0);
  if (destroyed.length) bits.push(`destroyed ${destroyed.join(', ')}`);
  return bits.length ? `totals: ${bits.join(', ')}` : null;
}

function sinceLastLook(changes, losses) {
  const parts = [];
  if (changes) {
    if (changes.first_look) parts.push('first look of this match');
    else if (changes.stale) {
      // An older reply that arrived after a newer one already delivered
      // (two overlapping calls resolving out of order): never diffed
      // against the newer baseline (see mcp-server.mjs `isStaleLook`).
      parts.push('stale reply (an older look arrived after a newer one); not compared to your last look');
    } else {
      if (changes.structures_started) parts.push(`started ${join(changes.structures_started)}`);
      if (changes.structures_completed) parts.push(`finished ${join(changes.structures_completed)}`);
      if (changes.structures_lost) parts.push(`lost ${join(changes.structures_lost)}`);
      if (changes.structures_rebuilding) parts.push(`rebuilding ${join(changes.structures_rebuilding)}`);
      if (changes.units_new) parts.push(`units new: ${joinCounts(changes.units_new)}`);
      if (changes.units_gone) parts.push(`units gone: ${joinCounts(changes.units_gone)}`);
      if (changes.enemy_seen) parts.push(`enemy seen: ${joinCounts(changes.enemy_seen)}`);
    }
  }
  const totals = totalsClause(losses);
  if (totals) parts.push(totals);
  return parts.length ? parts.join('; ') : 'nothing new';
}

function threatsNearBase(enemy) {
  const threats = [];
  for (const p of enemy?.players ?? []) {
    for (const t of p.threats_near_me ?? []) threats.push(`${t.type} x${t.count}`);
  }
  return threats;
}

function buildingNow(snap) {
  const parts = [];
  for (const p of snap.production ?? []) parts.push(`${p.item} (${p.percent}%)`);
  for (const b of snap.build_plan ?? []) {
    if (b.under_construction) parts.push(`${b.template} (under construction)`);
  }
  return parts;
}

// Rendering for a ready snapshot (get_game_state's result, or wait's `state`).
function renderSnapshot(snap) {
  const { faction, cash, power } = snap.self ?? {};
  const surplus = power?.surplus ?? 0;
  const sign = surplus >= 0 ? '+' : '';
  const lines = [
    `${faction} | cash ${cash} | power ${sign}${surplus} | ${snap.army?.total ?? 0} units | match ${snap.match}`,
    `Since last look: ${sinceLastLook(snap.changes, snap.losses_since_last_observe)}`,
  ];
  if (snap.alerts?.length) lines.push(`Alerts: ${snap.alerts.join(', ')}`);
  const threats = threatsNearBase(snap.enemy);
  if (threats.length) lines.push(`Threats near base: ${threats.join(', ')}`);
  const building = buildingNow(snap);
  if (building.length) lines.push(`Building: ${building.join(', ')}`);
  return lines.join('\n');
}

function notReady(toolName, result) {
  const retry = toolName === 'list_regions' ? 'list_regions' : 'get_game_state';
  return `Not ready: ${result?.reason ?? 'no reason given'}. Wait a few seconds and call ${retry} again.`;
}

// Anything that should be a snapshot (get_game_state's result, wait's
// `state`): only a `ready:true` reply renders as one. A bridge error reply
// (`{accepted:false, reason}`, no `ready`) is a refusal, and anything else is
// not ready -- never a made-up "undefined | cash undefined" headline.
function renderObservation(toolName, snap) {
  if (snap && snap.accepted === false && snap.ready !== true) return `REFUSED: ${snap.reason ?? 'no reason given'}`;
  if (!snap || snap.ready !== true) return notReady(toolName, snap);
  return renderSnapshot(snap);
}

// Report-only rounding; the JSON block still carries the raw float.
function roundGameSeconds(x) {
  return Math.round(x * 10) / 10;
}

function renderWait(result) {
  if (result.cancelled) return 'Wait cancelled.';
  if (result.refused) return `REFUSED: ${result.reason ?? 'no reason given'}`;
  if (result.interrupted) return `Wait interrupted: ${result.reason}. Call get_game_state before acting.`;
  if (!result.accepted) return `Wait did not start: ${result.reason}.`;
  const how = result.completed ? 'completed' : result.match_over ? 'the match ended' : 'cut short by the wall cap';
  const headline = `Waited ${roundGameSeconds(result.waited_game_seconds)} game s (${how})`;
  return `${headline}\n${renderObservation('wait', result.state)}`;
}

function refusalHint(reason) {
  if (/factor|tech/i.test(reason)) return ' Retry once the factory is finished.';
  if (/already built or queued/.test(reason)) return ' Wait; it is already a priority.';
  return '';
}

function renderWrite(toolName, result) {
  if (!result.accepted) return `REFUSED: ${result.reason}${refusalHint(result.reason)}`;
  switch (toolName) {
    case 'set_build_priorities':
      return `Build order set: ${(result.applied_order ?? []).join(', ')}. The AI builds in this order on its own schedule.` +
        (result.dropped?.length ? ` No (further) entry in the plan, ignored: ${[...new Set(result.dropped)].join(', ')}.` : '') +
        (result.dropped?.some((d) => d === 'supply_center' || d === 'defense_turret') ? ' Use build_now for supply_center and defense_turret.' : '');
    case 'set_team_priorities': {
      const set = (result.set ?? []).map((t) => `${t.unit} ${t.priority}`).join(', ');
      return `Priorities set: ${set}. ${result.teams_changed ?? 0} of the AI's teams contain these units and now follow them.${result.unmatched?.length ? ` Ignored, your army has no such unit: ${result.unmatched.join(', ')}.` : ''} Check army.by_type later.`;
    }
    case 'build_now':
      return `Requested ${result.template} now. Confirm: build_plan entry queued.`;
    case 'train_now':
      return `Requested team ${result.team} now. Confirm: team_queue entry with priority:true.`;
    case 'attack': {
      // The reply's fields are `target` and `teams_committed` (docs/LLM-GENERAL.md §5), not
      // `target_region` (that name is only the request arg). Despite its name, `teams_committed`
      // is incremented once per unit ordered (ControlBridge.cpp:1303-1309,1324), so the report
      // says "units", not "teams".
      let r = `Attack ordered to ${result.target} (${result.teams_committed} units committed${result.kept_home ? `, ${result.kept_home} kept home` : ''}).`;
      if (result.warning) r += ` Warning: ${result.warning}`;
      return r;
    }
    case 'scout':
      return `Scout sent to ${result.region}.`;
    default:
      return 'OK.';
  }
}

export function renderReport(toolName, result) {
  // A bad/missing reply should still produce a tool result, not a thrown JSON-RPC error.
  result = result ?? {};
  if (result.ready === false) return notReady(toolName, result);
  if (toolName === 'wait') return renderWait(result);
  if (toolName === 'get_game_state') return renderObservation(toolName, result);
  if (toolName === 'list_regions') {
    if (result.accepted === false) return `REFUSED: ${result.reason}`;
    if (!Array.isArray(result.regions)) return notReady(toolName, result);
    const owners = result.alias_owners ?? {};
    const named = (result.aliases ?? []).map((a) => (Number.isInteger(owners[a]) ? `${a} (player ${owners[a]})` : a));
    return `${result.regions.length} regions. Named: ${named.join(', ')}.`;
  }
  if (WRITE_TOOLS.has(toolName)) return renderWrite(toolName, result);
  return 'OK.';
}
