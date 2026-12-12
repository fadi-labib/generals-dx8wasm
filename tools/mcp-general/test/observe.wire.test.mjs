// SPDX-License-Identifier: GPL-3.0-or-later
// End-to-end wire test for the LLM control channel (Task 2.3): drive the real
// wasm game over the WebSocket and get an `observe` reply back.
//
// Round-trip under test:
//   Node control.send({op:'observe'})  --/control WS-->  browser gxControl inbox
//     --gxControl.poll()-->  wasm ControlBridge::tick()  --observe()-->
//     gxControl.deliver()  --/control WS-->  Node send() resolves with result.
//
// Uses the shared harness (tools/mcp-general/test/lib/game-harness.mjs) to serve the game
// in-process, drive headless Chrome over CDP, and wait for the match AND the bridge bind
// before the first observe. (Task 3: since the engine now answers a pre-bind observe with
// {"ready":false,...} instead of throwing/timing out, a bare retry-on-throw loop would stop
// on the first ready:false reply and fail assertObservation on the missing `self` — bootGame's
// default waitForBind:true avoids that by construction.)
//
// Run: node tools/mcp-general/test/observe.wire.test.mjs
// (Requires system google-chrome + a built build/wasm-engine/GeneralsMD.)
import assert from 'node:assert/strict';
import { bootGame } from './lib/game-harness.mjs';

const PORT = Number(process.env.PORT || 8137);
const MAP = process.env.MAP || 'Maps\\Alpine Assault.map';
// The wasm boots the menu then loads the skirmish map; on the real GPU this is
// ~60s. Wait for the "[BRIDGE]" match-init console line, then give the round
// trip its own budget (tick() polls at render framerate once in-game).
const BOOT_MS = Number(process.env.WIRE_BOOT_MS || 240000);
const SEND_MS = Number(process.env.WIRE_SEND_MS || 90000);

function assertObservation(r) {
  assert.ok(r && typeof r === 'object', 'reply result is not an object');
  assert.equal(r.ready, true, `observe should be ready:true post-bind, got ${JSON.stringify(r).slice(0, 200)}`);
  assert.equal(typeof r.frame, 'number', 'missing frame');
  assert.ok(Number.isInteger(r.match_id) && r.match_id >= 0, `match_id must be a non-negative integer, got ${JSON.stringify(r.match_id)}`);
  assert.ok(r.self && typeof r.self === 'object', 'missing self');
  assert.equal(typeof r.self.cash, 'number', 'missing self.cash');
  assert.ok(r.self.power && typeof r.self.power === 'object', 'missing self.power');
  assert.ok('faction' in r.self, 'missing self.faction');
  assert.ok(r.structures && typeof r.structures === 'object', 'missing structures');
  assert.ok(r.army && typeof r.army === 'object', 'missing army');
  assert.equal(typeof r.army.total, 'number', 'missing army.total');
  assert.ok(r.army.by_type && typeof r.army.by_type === 'object', 'missing army.by_type');
  assert.ok(r.map && Array.isArray(r.map.regions), 'missing map.regions[]');
  assert.ok(r.map.regions.length > 0, 'map.regions empty (region derivation broken)');
  assert.ok(r.enemy && Array.isArray(r.enemy.players), 'missing enemy.players[]');
  // The bridge player owns a base at match start.
  assert.ok(Object.keys(r.structures).length > 0,
    'observed player has no structures — bridge player selection likely picked the wrong slot');
}

const g = await bootGame({ port: PORT, map: MAP, bootMs: BOOT_MS });
let failure;
try {
  assert.ok(g.bind, 'bridge never bound');

  // Round-trip: retry observe (transport errors only — bootGame already waited for the
  // bind, so the reply should be ready:true) until the render-loop tick() answers it.
  const result = await g.send({ op: 'observe', args: {} }, SEND_MS);
  assert.ok(result, `observe never came back over the wire within ${SEND_MS}ms. ` +
    `last console:\n${g.console.slice(-15).join('\n')}`);

  assertObservation(result);

  console.log('ok — observe round-tripped over the /control WS and returned a valid §4 observation');
  console.log(JSON.stringify(result));
} catch (e) {
  failure = e;
} finally {
  await g.close();
}

if (failure) { console.error(failure.message || failure); process.exit(1); }
process.exit(0);
