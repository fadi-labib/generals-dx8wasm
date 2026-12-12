// SPDX-License-Identifier: GPL-3.0-or-later
// Unit test for web-mp/control.js poll(): a request that fits is copied into the
// engine's buffer; one that does not is answered with an error reply (the engine
// never retries, so dropping it would leave the caller waiting on its timeout).
//
// control.js is a classic browser script, so it runs here in a vm context with the
// few globals it touches stubbed: window, location, WebSocket and the wasm HEAPU8.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const src = readFileSync(fileURLToPath(new URL('../../../web-mp/control.js', import.meta.url)), 'utf8');

const sent = [];
class FakeWS {
  constructor() { this.readyState = 1; this.listeners = {}; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  send(s) { sent.push(s); }
}
const heap = new Uint8Array(64);
const ctx = { location: { origin: 'http://127.0.0.1:8100' }, WebSocket: FakeWS, HEAPU8: heap,
  TextEncoder, console };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const gx = ctx.gxControl;
const inject = (s) => gx._ws.listeners.message({ data: s });

// Nothing queued.
assert.equal(gx.poll(0, 32), 0);

// A request that fits is copied verbatim.
const small = '{"id":1,"op":"observe"}';
inject(small);
const n = gx.poll(0, 32);
assert.equal(n, small.length);
assert.equal(Buffer.from(heap.subarray(0, n)).toString(), small);
assert.equal(sent.length, 0);

// A request over the limit is consumed and answered, never written to the heap.
heap.fill(0);
const big = JSON.stringify({ id: 7, op: 'set_build_list', args: { items: 'x'.repeat(100) } });
inject(big);
assert.equal(gx.poll(0, 32), 0);
assert.equal(heap[0], 0);
assert.equal(sent.length, 1);
const reply = JSON.parse(sent[0]);
assert.equal(reply.id, 7);
assert.equal(reply.result.accepted, false);
assert.match(reply.result.reason, /request too large/);
assert.equal(gx.poll(0, 32), 0);   // and it is gone from the queue

console.log('PASS: control-poll.test.mjs');
