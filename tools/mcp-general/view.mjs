// SPDX-License-Identifier: GPL-3.0-or-later
//
// Presentation layer for the engine snapshot: keep what the model decides on,
// drop what it re-reads every turn for nothing. The engine reply is not changed;
// this runs in the MCP server only.
//  - map.regions: only the semantic aliases (my_base, enemy_start_N, start_N). The
//    full raw waypoint/trigger list (~260 names) is served by the list_regions tool.
//    map.alias_owners (player index behind my_base and each enemy_start_N) is kept.
//  - build_plan: unfinished entries (not built, or still a scaffold), plus any
//    finished entry that is still `queued:true` (a build_now refusal can name
//    it); the other finished entries are dropped and counted in
//    build_plan_done.
//  - army.teams: a fixed placeholder in the engine, removed.

const ALIAS = /^(my_base|enemy_start_\d+|start_\d+)$/;

export function isRegionAlias(name) {
  return typeof name === 'string' && ALIAS.test(name);
}

export function shapeSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || raw.ready !== true) return { view: raw ?? null, regions: null };
  const view = { ...raw };
  let regions = null;
  if (raw.map && Array.isArray(raw.map.regions)) {
    regions = raw.map.regions.slice();
    view.map = { ...raw.map, regions: regions.filter(isRegionAlias) };
  }
  if (Array.isArray(raw.build_plan)) {
    const done = (e) => e && e.built === true && e.under_construction !== true;
    // A finished entry that is still `queued:true` is one a build_now refusal
    // ("already built or queued") can still point at; drop it only when it is
    // both finished AND not queued. Only the latter counts in build_plan_done.
    const dropped = (e) => done(e) && e.queued !== true;
    view.build_plan = raw.build_plan.filter((e) => !dropped(e));
    view.build_plan_done = raw.build_plan.filter(dropped).length;
  }
  if (raw.army && typeof raw.army === 'object') {
    const { teams, ...army } = raw.army;
    view.army = army;
  }
  return { view, regions };
}
