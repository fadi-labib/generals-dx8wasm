// SPDX-License-Identifier: GPL-3.0-or-later
//
// The v1 MCP tool surface for the LLM General — the single source of truth the
// agent reads at connect time (spec Appendix B). Each entry carries:
//   - name/description/inputSchema : the agent-facing contract (spec Appendix A,
//     schemas copied verbatim except the Region enums, see note below)
//   - op                           : the control-channel bridge op string it
//     compiles to (null for `wait`, which is server-side only)
//
// The mcp-server handler forwards {op, args} over the /control WS unchanged;
// the C++ ControlBridge::apply() consumes the same `args`. Add a tool = one
// entry here + (for a write op) one `op` case in the bridge.
//
// REGION ENUM DEVIATION (v1, tracked as plan R2): spec A.4/A.5 declare
// target_region/region as a closed `Region` enum filled at connect time from
// get_game_state's map.regions. The live map yields ~250 raw
// waypoint/trigger/railroad names (noise), and filling the enum requires a
// booted game at server start. v1 therefore types these as a plain string whose
// description points the agent at get_game_state's `map.regions`; the bridge
// resolves the name (unknown names return accepted:false). Curating a semantic
// Region enum (my_base/enemy_base/etc.) is deferred to v2.

const STRUCTURES = [
  'power_plant',
  'supply_center',
  'barracks',
  'war_factory',
  'airfield',
  'defense_turret',
  'tech_center',
  'superweapon',
];

const UNITS = [
  'ranger',
  'missile_defender',
  'crusader_tank',
  'humvee',
  'tomahawk',
  'raptor_jet',
];

/** @type {Array<{name:string,description:string,inputSchema:object,op:(string|null)}>} */
export const TOOLS = [
  {
    name: 'get_game_state',
    op: 'observe',
    description:
      'Returns a fog-limited snapshot: economy, structures, army, production, build_plan, ' +
      'team_queue, changes since your last look, alerts, and scouted enemies only. ' +
      'Call at the start of the match and after an interrupted wait; wait returns state ' +
      'otherwise. Confirm orders by reading the field back. Example reply: "China | cash 4200 | ' +
      'power +20 | 12 units | match ongoing\nSince last look: nothing new"',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'list_regions',
    op: null, // server-side: one observe, returns the full raw region list
    description:
      'Lists every region name: the named ones (my_base; enemy_start_N, an enemy player\'s start; ' +
      'start_N, a start with no enemy found: empty or allied) plus all raw waypoint/trigger names ' +
      'get_game_state omits. Call this when attack or scout need a raw location. Example reply: ' +
      '"4 regions. Named: my_base (player 3), enemy_start_1 (player 2), start_3."',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'set_build_priorities',
    op: 'set_build_list',
    description:
      'Sets the order in which to build structures, as a priority the AI follows on its own ' +
      'schedule (use build_now for "now"). supply_center and defense_turret are not in the plan and ' +
      'come back as dropped: use build_now. Confirm via applied_order, then build_plan. Example reply: "Build order set: power_plant, war_factory. The AI ' +
      'builds in this order on its own schedule."',
    inputSchema: {
      type: 'object',
      properties: {
        order: {
          type: 'array',
          items: { type: 'string', enum: STRUCTURES },
          minItems: 1,
          maxItems: 12,
        },
      },
      required: ['order'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'set_team_priorities',
    op: 'set_team_priorities',
    description:
      'Sets which unit squads (roles mapped to your faction, e.g. crusader_tank = main battle ' +
      'tank) to train and their priority, replacing losses by priority. Use to compose your ' +
      'army; this is a priority, so the AI acts on it on its own schedule (use train_now for ' +
      '"now"). Confirm via active_teams in the reply, then team_queue later. Example reply: ' +
      '"Team priorities set for China Big Base Expanders1."',
    inputSchema: {
      type: 'object',
      properties: {
        teams: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              unit: { type: 'string', enum: UNITS },
              priority: { type: 'integer', minimum: 1, maximum: 10 },
              count: { type: 'integer', minimum: 1, maximum: 20 },
            },
            required: ['unit', 'priority'],
            additionalProperties: false,
          },
          minItems: 1,
          maxItems: 8,
        },
      },
      required: ['teams'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'attack',
    op: 'attack',
    description:
      'Orders combat units to attack-move to a region. Everybody goes unless keep_home leaves that ' +
      'many, the ones nearest your base, to defend it. Use once you have a force ready; fog never ' +
      'blocks the order, but the reply carries a warning. Confirm via teams_committed (it counts ' +
      'units). Example reply: "Attack ordered to enemy_start_1 (4 units committed)."',
    inputSchema: {
      type: 'object',
      properties: {
        target_region: { type: 'string' },
        keep_home: { type: 'integer', minimum: 0, maximum: 100 },
      },
      required: ['target_region'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'scout',
    op: 'scout',
    description:
      "Sends one cheap unit to reveal a region you can't currently see, costing that unit and " +
      'some time. Use before committing to an attack on unseen ground. Confirm via enemy in the ' +
      'next snapshot. Example reply: "Scout sent to Waypoint 12."',
    inputSchema: {
      type: 'object',
      properties: { region: { type: 'string' } },
      required: ['region'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'build_now',
    op: 'build_now',
    description:
      'Starts one structure now, ahead of the build plan. Each call for supply_center (placed at the ' +
      'nearest free supplies) or defense_turret (at your base\'s front) adds one. tech_center unlocks ' +
      'artillery. Confirm via build_plan (queued, then built/under_construction); requested is not ' +
      'yet built. Example reply: "Requested ChinaWarFactory now. Confirm: build_plan entry queued."',
    inputSchema: { type: 'object', properties: { structure: { type: 'string', enum: STRUCTURES } }, required: ['structure'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'train_now',
    op: 'train_now',
    description:
      'Trains one squad of this unit role now, ahead of team priorities. Use when you need ' +
      'reinforcements immediately rather than on the AI\'s own schedule. Confirm via team_queue ' +
      'in the next snapshot (entry with priority:true); requested is not yet built. ' +
      'Example reply: "Requested team China Big Base Expanders1 now. Confirm: team_queue entry ' +
      'with priority:true."',
    inputSchema: { type: 'object', properties: { unit: { type: 'string', enum: UNITS } }, required: ['unit'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'wait',
    op: null, // server-side only: polls observe until the GAME clock advances by
              // `seconds` (or a wall cap), then returns the final snapshot
    description:
      'Advances the game clock by this many game seconds (longer in real time under slow ' +
      'motion) and returns the final snapshot, including everything lost or built meanwhile. ' +
      'Use to let production finish or battles resolve between decisions. Check completed and ' +
      'interrupted before acting on the result. Example reply: "Waited 20 game s (completed)\n' +
      'China | cash 4200 | power +20 | 12 units | match ongoing"',
    inputSchema: {
      type: 'object',
      properties: { seconds: { type: 'number', minimum: 1, maximum: 30, default: 5 } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];
