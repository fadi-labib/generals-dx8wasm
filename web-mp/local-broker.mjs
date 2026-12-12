// SPDX-License-Identifier: GPL-3.0-or-later
// GeneralsX Web - local MQTT-over-WebSocket signaling relay (private broker).
//
// A self-contained, dependency-free MQTT 3.1.1 broker (the tiny subset the
// signaling layer uses: CONNECT / SUBSCRIBE / PUBLISH / PING) served over
// WebSocket by the same Node process that hosts the game. It exists so
// multiplayer rendezvous does NOT depend on flaky free public MQTT brokers:
// point gxNetConfig.mqttBrokers at ws://<this-host>/mqtt and room signaling
// stays entirely on-origin, private, and reliable. Once the WebRTC
// DataChannels connect, the broker is out of the loop (game traffic is P2P).
//
// It speaks exactly what web-mp/signaling.js (GxMqttClient) speaks, so the
// browser side is unchanged. Wildcards (+/#) are supported for completeness,
// though the client only ever subscribes to exact topics.
//
// attachLocalBroker(httpServer, { path = '/mqtt' }) wires an 'upgrade' handler.

import { wsAccept, wsFrame, wsParse } from './ws-frame.mjs';

// GX_BROKER_VERBOSE=1 logs SUBSCRIBE/PUBLISH topics. Off by default because a room key is a
// shared secret (it is the invite) and this would write it to a log; on, the broker becomes a
// witness that a rendezvous really went through THIS broker rather than a public fallback,
// which is what web-runtime/static-broker-test.mjs asserts on.
const VERBOSE = /^(1|true|yes|on)$/i.test(process.env.GX_BROKER_VERBOSE || '');

function mqttVarLen(buf, pos) {           // returns { value, next } or null if short
  let value = 0, mult = 1, next = pos;
  for (let i = 0; i < 4; i++) {
    if (next >= buf.length) return null;
    const b = buf[next++];
    value += (b & 0x7f) * mult; mult *= 128;
    if (!(b & 0x80)) return { value, next };
  }
  return { value, next };
}
function mqttEncLen(n) {
  const r = [];
  do { let b = n & 0x7f; n = Math.floor(n / 128); if (n > 0) b |= 0x80; r.push(b); } while (n > 0);
  return r;
}
function topicMatch(pat, topic) {
  if (pat === topic) return true;
  const pp = pat.split('/'), tp = topic.split('/');
  for (let i = 0; i < pp.length; i++) {
    if (pp[i] === '#') return true;
    if (pp[i] !== '+' && pp[i] !== tp[i]) return false;
  }
  return pp.length === tp.length;
}

export function attachLocalBroker(server, opts = {}) {
  const path = opts.path || '/mqtt';
  const log = opts.log || (() => {});
  // shared: another 'upgrade' handler on this server owns other paths, so leave them alone.
  // Standalone (web-mp/broker-server.mjs, the default) this broker is the only handler and
  // closes every upgrade it does not own, or a stray one would hold its socket open forever.
  const shared = !!opts.shared;
  const clients = new Set();            // { socket, subs:Set<topic>, send(buf) }

  server.on('upgrade', (req, socket) => {
    // serve-game.mjs attaches multiple 'upgrade' handlers to this same http
    // server (this broker at /mqtt, tools/mcp-general/control-channel.mjs at
    // /control) and Node fires ALL of them for every upgrade. So when shared, a
    // non-matching path must be left alone for the other handler to claim --
    // destroying it here would kill /control sockets too, regardless of listener
    // order. serve-game closes whatever nobody claims.
    if ((req.url || '').split('?')[0] !== path) { if (!shared) socket.destroy(); return; }
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.destroy(); return; }
    // Echo the 'mqtt' subprotocol the client requests (GxMqttClient asks for it).
    const proto = (req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
    const lines = [
      'HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade',
      'Sec-WebSocket-Accept: ' + wsAccept(key),
    ];
    if (proto) lines.push('Sec-WebSocket-Protocol: ' + proto);
    socket.write(lines.join('\r\n') + '\r\n\r\n');

    const client = { socket, subs: new Set(), send: (buf) => { try { socket.write(wsFrame(buf)); } catch {} } };
    clients.add(client);
    log('client connected (' + clients.size + ' total)');

    let wsBuf = Buffer.alloc(0);        // WebSocket byte stream
    let mq = Buffer.alloc(0);           // reassembled MQTT byte stream

    socket.on('data', (chunk) => {
      wsBuf = Buffer.concat([wsBuf, chunk]);
      let parsed;
      try { parsed = wsParse(wsBuf); } catch (e) { log(`dropping client: ${e.message}`); socket.destroy(); return; }
      const { frames, rest } = parsed; wsBuf = rest;
      for (const f of frames) {
        if (f.opcode === 0x8) { socket.end(); return; }              // close
        if (f.opcode === 0x9) { socket.write(wsFrame(f.payload, 0xA)); continue; } // ping->pong
        if (f.opcode !== 0x2 && f.opcode !== 0x1) continue;          // want binary (mqtt)
        mq = Buffer.concat([mq, f.payload]);
        mq = drainMqtt(mq, client, clients, log);
      }
    });
    const drop = () => { if (clients.delete(client)) log('client gone (' + clients.size + ' left)'); };
    socket.on('close', drop); socket.on('error', drop);
  });
  return { clients };
}

// Parse & act on every complete MQTT packet in `mq`; return the unconsumed tail.
function drainMqtt(mq, client, clients, log) {
  for (;;) {
    if (mq.length < 2) return mq;
    const type = mq[0] >> 4;
    const rl = mqttVarLen(mq, 1);
    if (!rl) return mq;                                  // remaining-length not all here
    const start = rl.next, end = start + rl.value;
    if (end > mq.length) return mq;                      // body not fully arrived
    const body = mq.slice(start, end);

    if (type === 1) {                                    // CONNECT -> CONNACK (accepted)
      client.send(Buffer.from([0x20, 0x02, 0x00, 0x00]));
    } else if (type === 8) {                             // SUBSCRIBE
      const pid = body.readUInt16BE(0);
      let p = 2; const grants = [];
      while (p < body.length) {
        const tl = body.readUInt16BE(p); p += 2;
        const topic = body.slice(p, p + tl).toString('utf8'); p += tl;
        p += 1;                                          // requested QoS byte
        client.subs.add(topic); grants.push(0x00);       // granted QoS 0
        if (VERBOSE) log('SUBSCRIBE ' + topic);
      }
      client.send(Buffer.from([0x90, ...mqttEncLen(2 + grants.length), (pid >> 8) & 0xff, pid & 0xff, ...grants]));
    } else if (type === 3) {                             // PUBLISH (QoS 0 expected)
      const tl = body.readUInt16BE(0);
      const topic = body.slice(2, 2 + tl).toString('utf8');
      const payload = body.slice(2 + tl);                // (no packet id at QoS 0)
      if (VERBOSE) log('PUBLISH ' + topic + ' (' + payload.length + 'B)');
      fanout(clients, topic, payload);
    } else if (type === 12) {                            // PINGREQ -> PINGRESP
      client.send(Buffer.from([0xd0, 0x00]));
    } else if (type === 14) {                            // DISCONNECT
      try { client.socket.end(); } catch {}
    }
    mq = mq.slice(end);
  }
}

// Re-publish to every client subscribed to a matching topic.
function fanout(clients, topic, payload) {
  const t = Buffer.from(topic, 'utf8');
  const varhdr = Buffer.concat([Buffer.from([(t.length >> 8) & 0xff, t.length & 0xff]), t, payload]);
  const pkt = Buffer.concat([Buffer.from([0x30, ...mqttEncLen(varhdr.length)]), varhdr]);
  const framed = wsFrame(pkt);
  for (const c of clients) {
    for (const sub of c.subs) { if (topicMatch(sub, topic)) { try { c.socket.write(framed); } catch {} break; } }
  }
}
