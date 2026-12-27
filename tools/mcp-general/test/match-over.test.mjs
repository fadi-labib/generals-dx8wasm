// SPDX-License-Identifier: GPL-3.0-or-later
// The end of a match. The engine answers for a few seconds after won/lost and then never again;
// seen in a live match on 2026-12-27, where every call after the win read like a crashed game.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { createMcpServer } from '../mcp-server.mjs';
import { renderReport } from '../report.mjs';
import { parseResult } from './lib/result.mjs';

let reply; let observes = 0;
const control = { connections: 1, send: async () => {
  observes += 1;
  const r = reply(observes);
  if (r instanceof Error) throw r;
  return r;
} };
const timeout = new Error('control channel: reply timeout (id=9, op=observe)');
const snap = (frame, match, match_id = 1) => ({ ready: true, frame, match_id, match, self: { faction: 'China', cash: 1, power: { surplus: 0 } }, losses: {} });

const server = createMcpServer({ control });
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(b);
const client = new Client({ name: 'match-over-test', version: '0' }, { capabilities: {} });
await client.connect(a);
const call = (name, args = {}) => client.callTool({ name, arguments: args });
const text = (r) => r.content[0].text;

// Before any end: a timeout stays the "loading or stalled" message.
reply = () => timeout;
assert.match(text(await call('get_game_state')), /may still be loading/);

// The match ends during a wait: it returns at once, not after 30 game seconds.
observes = 0;
reply = (n) => snap(1000 + n * 15, n >= 3 ? 'won' : 'ongoing');
let r = await call('wait', { seconds: 30 });
let d = parseResult(r);
assert.equal(d.match_over, true);
assert.equal(d.completed, false);
assert.equal(d.state.match, 'won');
assert.equal(observes, 3, 'wait stopped at the first won snapshot');
assert.match(text(r), /the match ended/);

// The engine is silent now: say the match is over, not that the game may have crashed.
reply = () => timeout;
for (const [name, args] of [['get_game_state', {}], ['wait', { seconds: 5 }], ['attack', { target_region: 'enemy_start_1' }]]) {
  r = await call(name, args);
  assert.equal(r.isError, true);
  assert.match(text(r), /match is over: you won/, name);
}

// A reloaded page is still loading: that is not "the match is over".
control.connections = 2;
assert.match(text(await call('get_game_state')), /may still be loading/);

// So does a new match without a reload.
control.connections = 1;
assert.match(text(await call('get_game_state')), /match is over/);
reply = () => snap(10, 'ongoing', 2);
await call('get_game_state');
reply = () => timeout;
assert.match(text(await call('get_game_state')), /may still be loading/);

// Report lines for the other replies this match exposed.
assert.equal(renderReport('set_build_priorities', { accepted: true, applied_order: ['barracks'], dropped: ['supply_center', 'defense_turret', 'supply_center'] }),
  'Build order set: barracks. The AI builds in this order on its own schedule. No (further) entry in the plan, ignored: supply_center, defense_turret. Use build_now for supply_center and defense_turret.');
assert.equal(renderReport('set_team_priorities', { accepted: true, set: [{ unit: 'ranger', priority: 6 }, { unit: 'crusader_tank', priority: 8 }], teams_changed: 66 }),
  "Priorities set: ranger 6, crusader_tank 8. 66 of the AI's teams contain these units and now follow them. Check army.by_type later.");
reply = () => ({ accepted: true, effect: 'priority_changed', active_teams: [{ name: 'Garrison P1', priority: 8 }, { name: 'Wave', priority: 8 }], unmatched: ['raptor_jet'] });
{
  const r = await client.callTool({ name: 'set_team_priorities', arguments: { teams: [{ unit: 'crusader_tank', priority: 8 }, { unit: 'raptor_jet', priority: 5 }] } });
  assert.match(r.content[0].text, /^Priorities set: crusader_tank 8\..*Ignored, your army has no such unit: raptor_jet\./);
  assert.deepEqual(JSON.parse(r.content[1].text), { accepted: true, effect: 'priority_changed', unmatched: ['raptor_jet'], set: [{ unit: 'crusader_tank', priority: 8 }], teams_changed: 2 });
}
assert.equal(renderReport('attack', { accepted: true, target: 'enemy_start_1', teams_committed: 9, kept_home: 4 }),
  'Attack ordered to enemy_start_1 (9 units committed, 4 kept home).');

await client.close();
console.log('match-over.test OK');
