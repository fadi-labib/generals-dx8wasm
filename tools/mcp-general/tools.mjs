// SPDX-License-Identifier: GPL-3.0-only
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

/** @type {Array<{name:string,description:string,inputSchema:object,op:(string|null)}>} */
export const TOOLS = [
  {
    name: 'get_game_state',
    op: 'observe',
    description:
      'Return a fog-limited snapshot of the current game: your economy, ' +
      'structures, army, production, and only the enemy units/structures you ' +
      'have actually scouted. Call this at the start of every decision cycle.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_build_priorities',
    op: 'set_build_list',
    description:
      'Set the ordered list of structures to build next. The executor ' +
      'constructs them in this order as resources allow. Replaces the current ' +
      'plan. Use to tech up, expand economy, or add production/defense.',
    inputSchema: {
      type: 'object',
      properties: {
        order: {
          type: 'array',
          items: {
            type: 'string',
            enum: [
              'power_plant',
              'supply_center',
              'barracks',
              'war_factory',
              'airfield',
              'defense_turret',
              'superweapon',
            ],
          },
          minItems: 1,
          maxItems: 12,
        },
      },
      required: ['order'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_team_priorities',
    op: 'set_team_priorities',
    description:
      'Set which unit squads to train and their relative priority (higher = ' +
      'built first). The executor trains the highest-priority affordable team, ' +
      'replacing losses by priority. Use to compose your army. The unit names are ' +
      'ROLES that map to your own faction: ranger = basic infantry, ' +
      'missile_defender = anti-tank infantry, crusader_tank = main battle tank, ' +
      'humvee = fast anti-infantry vehicle, tomahawk = artillery, raptor_jet = ' +
      'strike aircraft (GLA has none). Read active_teams back to see what took.',
    inputSchema: {
      type: 'object',
      properties: {
        teams: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              unit: {
                type: 'string',
                enum: [
                  'ranger',
                  'missile_defender',
                  'crusader_tank',
                  'humvee',
                  'tomahawk',
                  'raptor_jet',
                ],
              },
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
  },
  {
    name: 'attack',
    op: 'attack',
    description:
      'Order offensive teams to attack-move to a target region. Idle ' +
      'attack-role teams move out; the executor handles pathing and ' +
      'engagement. You may attack a region you cannot currently see — ' +
      'attacking into the fog is a valid strategy. When you do, the order is ' +
      'carried out and the result carries a warning that you are committing ' +
      'blind. Use a region name from get_game_state.map.regions.',
    inputSchema: {
      type: 'object',
      properties: {
        target_region: { type: 'string' },
        commit: { type: 'string', enum: ['all', 'ready_only'], default: 'ready_only' },
      },
      required: ['target_region'],
      additionalProperties: false,
    },
  },
  {
    name: 'scout',
    op: 'scout',
    description:
      "Send a cheap unit to reveal a region you can't currently see. Costs " +
      'one unit and some time; results appear in the next get_game_state under ' +
      '`enemy`. Scout before committing to an attack on an unseen area. Use a ' +
      'region name from get_game_state.map.regions.',
    inputSchema: {
      type: 'object',
      properties: { region: { type: 'string' } },
      required: ['region'],
      additionalProperties: false,
    },
  },
  {
    name: 'wait',
    op: null, // server-side only: sleep, then report the current frame via observe
    description:
      'Advance the game a short interval without issuing new orders, letting ' +
      'production finish and battles resolve. Use deliberately when the right ' +
      'move is to mass forces or tech up rather than act.',
    inputSchema: {
      type: 'object',
      properties: { seconds: { type: 'number', minimum: 1, maximum: 30, default: 5 } },
      additionalProperties: false,
    },
  },
];
