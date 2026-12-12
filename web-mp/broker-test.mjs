// SPDX-License-Identifier: GPL-3.0-or-later
// Round-trip test for the standalone signaling broker (web-mp/broker-server.mjs):
//   node web-mp/broker-server.mjs &  then  node web-mp/broker-test.mjs   -> PASS
// Verify the standalone broker relays a pub/sub round-trip (its signaling job):
// client A subscribes to a topic, client B publishes, A must receive it.
const url = process.argv[2] || 'ws://127.0.0.1:8300/mqtt';

const encLen = (n) => { const o = []; do { let b = n % 128; n = (n / 128) | 0; if (n > 0) b |= 0x80; o.push(b); } while (n > 0); return o; };
const str = (s) => { const b = [...Buffer.from(s, 'utf8')]; return [(b.length >> 8) & 255, b.length & 255, ...b]; };
const CONNECT = () => Uint8Array.from([0x10, ...encLen(12), 0, 4, 77, 81, 84, 84, 0x04, 0x02, 0, 60, 0, 0]);
const SUBSCRIBE = (t) => { const body = [0, 1, ...str(t), 0]; return Uint8Array.from([0x82, ...encLen(body.length), ...body]); };
const PUBLISH = (t, p) => { const body = [...str(t), ...Buffer.from(p, 'utf8')]; return Uint8Array.from([0x30, ...encLen(body.length), ...body]); };

// Parse an incoming MQTT PUBLISH (type 3) -> {topic, payload}, else null.
function parsePublish(buf) {
  const b = new Uint8Array(buf);
  if ((b[0] >> 4) !== 3) return null;
  let mul = 1, val = 0, i = 1, d;
  do { d = b[i++]; val += (d & 127) * mul; mul *= 128; } while (d & 0x80);
  const body = b.slice(i, i + val);
  const tl = (body[0] << 8) | body[1];
  return { topic: Buffer.from(body.slice(2, 2 + tl)).toString(), payload: Buffer.from(body.slice(2 + tl)).toString() };
}

const TOPIC = 'gx/room/TEST', MSG = 'hello-mp';
let done = false;
const finish = (ok, why) => { if (done) return; done = true; console.log(ok ? 'PASS: ' + why : 'FAIL: ' + why); process.exit(ok ? 0 : 1); };
setTimeout(() => finish(false, 'timeout — no relayed message received'), 6000);

const A = new WebSocket(url, 'mqtt'); A.binaryType = 'arraybuffer';
const B = new WebSocket(url, 'mqtt'); B.binaryType = 'arraybuffer';

A.onopen = () => { A.send(CONNECT()); A.send(SUBSCRIBE(TOPIC)); };
A.onmessage = (e) => { const pub = parsePublish(e.data); if (pub && pub.topic === TOPIC) finish(pub.payload === MSG, `A received "${pub.payload}" on ${pub.topic}`); };
A.onerror = () => finish(false, 'A socket error');

B.onopen = () => { B.send(CONNECT()); setTimeout(() => B.send(PUBLISH(TOPIC, MSG)), 500); };
B.onerror = () => finish(false, 'B socket error');
