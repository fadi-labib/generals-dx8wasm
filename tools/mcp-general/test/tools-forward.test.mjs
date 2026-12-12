// SPDX-License-Identifier: GPL-3.0-or-later
// Task 5.3 — each MCP tool forwards the correct control-channel op.
// Drives every tool through a real MCP client (in-memory transport) with a
// capturing mock control, and asserts the op + args that reach control.send().
// No game/browser needed.
//
// Run: node tools/mcp-general/test/tools-forward.test.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { createMcpServer } from '../mcp-server.mjs';
import { parseResult } from './lib/result.mjs';

const sent = [];
let frame = 1000;
const control = {
  send: async (msg) => {
    sent.push(msg);
    // wait's observe needs a frame back (advancing 30/call = 1 game second at
    // 30 FPS) plus cumulative loss counters growing by one per observe, so
    // wait's delivered delta can be asserted; everything else just echoes.
    return msg.op === 'observe'
      ? {
          ready: true,
          frame: (frame += 30),
          losses: {
            units_lost: sent.filter((m) => m.op === 'observe').length, // one more per observe
            buildings_lost: 0,
            units_destroyed: 0,
            buildings_destroyed: 0,
            units_built: 0,
            buildings_built: 0,
          },
        }
      : { accepted: true, echoOp: msg.op };
  },
};

const server = createMcpServer({ control });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
await server.connect(serverTransport);
const client = new Client({ name: 'forward-test', version: '0.0.0' }, { capabilities: {} });
await client.connect(clientTransport);

async function call(name, args) {
  const res = await client.callTool({ name, arguments: args });
  assert.ok(!res.isError, `${name} returned isError: ${JSON.stringify(res)}`);
  return parseResult(res);
}

// 1) get_game_state -> observe {}
const gsRes = await client.callTool({ name: 'get_game_state', arguments: {} });
assert.ok(!gsRes.isError, `get_game_state returned isError: ${JSON.stringify(gsRes)}`);
assert.equal(gsRes.content.length, 2, 'a successful result has exactly two text blocks');
assert.doesNotMatch(gsRes.content[0].text, /\{/, 'the report block is plain text, no JSON');
assert.equal(gsRes.structuredContent, undefined,
  'no structuredContent: Claude Code 2.1.283 shows only structuredContent when present, hiding the report');
assert.doesNotThrow(() => JSON.parse(gsRes.content.at(-1).text), 'block 2 parses to the data');
let r = parseResult(gsRes);
assert.deepEqual(sent.at(-1), { op: 'observe', args: {} });

// 2) set_build_priorities -> set_build_list {order}
await call('set_build_priorities', { order: ['power_plant', 'war_factory'] });
assert.deepEqual(sent.at(-1), { op: 'set_build_list', args: { order: ['power_plant', 'war_factory'] } });

// 3) set_team_priorities -> set_team_priorities {teams}
await call('set_team_priorities', { teams: [{ unit: 'ranger', priority: 5 }] });
assert.deepEqual(sent.at(-1), { op: 'set_team_priorities', args: { teams: [{ unit: 'ranger', priority: 5 }] } });

// 4) attack -> attack {target_region}
await call('attack', { target_region: 'center' });
assert.deepEqual(sent.at(-1), { op: 'attack', args: { target_region: 'center' } });

// 5) scout -> scout {region}
await call('scout', { region: 'center' });
assert.deepEqual(sent.at(-1), { op: 'scout', args: { region: 'center' } });

// 5b) build_now -> build_now {structure}
await call('build_now', { structure: 'power_plant' });
assert.deepEqual(sent.at(-1), { op: 'build_now', args: { structure: 'power_plant' } });

// 5c) train_now -> train_now {unit}
await call('train_now', { unit: 'crusader_tank' });
assert.deepEqual(sent.at(-1), { op: 'train_now', args: { unit: 'crusader_tank' } });

// 6) wait -> no bridge op; polls observe until the GAME clock (not wall
// clock) has advanced by `seconds`, and returns the final snapshot with
// losses_since_last_observe covering every internal observe.
const beforeWait = sent.length;
const waitRes = await call('wait', { seconds: 2 });
const internalObserves = sent.slice(beforeWait).filter((m) => m.op === 'observe').length;
assert.equal(waitRes.accepted, true);
assert.equal(waitRes.completed, true);
assert.ok(waitRes.waited_game_seconds >= 2, `waited ${waitRes.waited_game_seconds} game s`);
assert.equal(waitRes.state.ready, true, 'wait must return the snapshot it ended on');
// The delta covers everything since the caller's last delivered snapshot
// (get_game_state above): every internal observe, the clock baseline included.
assert.equal(
  waitRes.state.losses_since_last_observe.units_lost,
  internalObserves,
  'wait\'s delta must cover every internal observe since the last delivered snapshot, baseline included',
);

// Full forwarded op sequence up to wait, then every op wait sent is an observe.
assert.deepEqual(
  sent.slice(0, beforeWait).map((m) => m.op),
  ['observe', 'set_build_list', 'set_team_priorities', 'attack', 'scout', 'build_now', 'train_now'],
);
assert.ok(internalObserves >= 1, 'wait should have observed at least once');
assert.ok(
  sent.slice(beforeWait).every((m) => m.op === 'observe'),
  'wait should only forward observe ops',
);

// Unknown tool is a clean tool error, not a throw.
const bad = await client.callTool({ name: 'does_not_exist', arguments: {} });
assert.ok(bad.isError, 'unknown tool should return isError');

await client.close();

// 7) get_game_state slims map.regions to aliases; list_regions returns the
// full raw list plus the alias subset. Same RAW fixture as view.test.mjs.
const RAW = {
  ready: true, frame: 900, match_id: 1790351842, match: 'ongoing',
  self: { faction: 'China', cash: 5000, power: { produced: 10, consumed: 5, surplus: 5 } },
  structures: { ChinaCommandCenter: 1, ChinaPowerPlant: 1 },
  army: { total: 1, by_type: { ChinaVehicleDozer: 1 }, teams: [] },
  build_plan: [
    { template: 'ChinaCommandCenter', built: true, under_construction: false, queued: false },
    { template: 'ChinaPowerPlant', built: true, under_construction: true, queued: true },
    { template: 'ChinaWarFactory', built: false, under_construction: false, queued: false },
    { template: 'ChinaBarracks', built: true, under_construction: false, queued: true },
  ],
  map: { regions: ['my_base', 'enemy_start_1', 'start_3', 'Player_1_Start', 'Player_2_Start', 'Player_3_Start', 'Waypoint 3'],
    alias_owners: { my_base: 1, enemy_start_1: 0 } },
};
const rawControl = { send: async () => structuredClone(RAW) };
const rawServer = createMcpServer({ control: rawControl });
const [rawClientTransport, rawServerTransport] = InMemoryTransport.createLinkedPair();
await rawServer.connect(rawServerTransport);
const rawClient = new Client({ name: 'forward-test-raw', version: '0.0.0' }, { capabilities: {} });
await rawClient.connect(rawClientTransport);

const gs = await rawClient.callTool({ name: 'get_game_state', arguments: {} });
const gsParsed = parseResult(gs);
assert.deepEqual(gsParsed.map.regions, ['my_base', 'enemy_start_1', 'start_3']);
assert.deepEqual(gsParsed.map.alias_owners, { my_base: 1, enemy_start_1: 0 });

const lr = await rawClient.callTool({ name: 'list_regions', arguments: {} });
const lrParsed = parseResult(lr);
assert.equal(lrParsed.ready, true);
assert.deepEqual(lrParsed.regions, RAW.map.regions);
assert.deepEqual(lrParsed.aliases, ['my_base', 'enemy_start_1', 'start_3']);
assert.deepEqual(lrParsed.alias_owners, { my_base: 1, enemy_start_1: 0 });

await rawClient.close();

// 8) `changes`/`alerts`: baseline is the last snapshot actually DELIVERED to
// this caller. (a) two get_game_state calls, second with one fewer
// ChinaPowerPlant -> first look, then a structures_lost diff. (b)
// self.under_attack:true -> alerts contains 'under_attack'. (c) a match_id
// change between calls -> the second result is a first look again.
{
  let snap = {
    ready: true, frame: 100, match_id: 42, match: 'ongoing',
    self: { cash: 0, power: { produced: 5, consumed: 5, surplus: 0 }, under_attack: false },
    structures: { ChinaCommandCenter: 1, ChinaPowerPlant: 1 },
    army: { total: 0, by_type: {} },
    production: [],
    build_plan: [],
    enemy: { players: [] },
  };
  const changesControl = { send: async () => structuredClone(snap) };
  const changesServer = createMcpServer({ control: changesControl });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await changesServer.connect(st);
  const changesClient = new Client({ name: 'changes-test', version: '0.0.0' }, { capabilities: {} });
  await changesClient.connect(ct);

  const first = parseResult(await changesClient.callTool({ name: 'get_game_state', arguments: {} }));
  assert.deepEqual(first.changes, { first_look: true });

  snap = { ...snap, structures: { ChinaCommandCenter: 1 } }; // ChinaPowerPlant lost
  const second = parseResult(await changesClient.callTool({ name: 'get_game_state', arguments: {} }));
  assert.deepEqual(second.changes, { structures_lost: { ChinaPowerPlant: 1 } });

  snap = { ...snap, self: { ...snap.self, under_attack: true } };
  const third = parseResult(await changesClient.callTool({ name: 'get_game_state', arguments: {} }));
  assert.ok(third.alerts.includes('under_attack'), 'alerts should include under_attack');

  snap = { ...snap, match_id: 43 };
  const fourth = parseResult(await changesClient.callTool({ name: 'get_game_state', arguments: {} }));
  assert.deepEqual(fourth.changes, { first_look: true }, 'a match_id change is a first look again');

  await changesClient.close();
  console.log('PASS: tools-forward — changes/alerts baseline follows delivered snapshots');
}

console.log('PASS: tools-forward — all nine tools forward the correct op');
process.exit(0);
