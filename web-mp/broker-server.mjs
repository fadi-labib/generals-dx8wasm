// SPDX-License-Identifier: GPL-3.0-or-later
// Standalone self-hosted signaling broker for GeneralsX multiplayer (sub-project E hardening).
//
// Runs the same private MQTT-over-WebSocket relay the dev server embeds
// (web-mp/local-broker.mjs), but as its OWN process — so a real deployment can rendezvous
// players through a broker YOU control instead of the free public MQTT brokers (which are
// shared, rate-limited, best-effort, and public). Only the room-key handshake flows through
// it; once WebRTC connects, the match is peer-to-peer and the broker is idle.
//
//   node web-mp/broker-server.mjs                    -> ws://127.0.0.1:8300/mqtt
//   PORT=9000 HOST=0.0.0.0 node web-mp/broker-server.mjs
//
// Then point the game at it by prepending its URL to gxNetConfig.mqttBrokers, e.g. in the
// page: window.gxNetConfig.mqttBrokers.unshift('wss://your-broker.example.com/mqtt').
// Front it with TLS (wss://) in production — browsers require wss from an https page.
import { createServer } from 'node:http';
import { attachLocalBroker } from './local-broker.mjs';

const port = Number(process.env.PORT || 8300);
const host = process.env.HOST || '127.0.0.1';
const mqttPath = process.env.MQTT_PATH || '/mqtt';
const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;

const server = createServer((q, s) => {
  // Plain HTTP GET is just a health check; the broker itself is the WebSocket upgrade on mqttPath.
  s.writeHead(200, { 'Content-Type': 'text/plain' });
  s.end(`GeneralsX signaling broker up. Connect via ws://${displayHost}:${port}${mqttPath}\n`);
});

attachLocalBroker(server, { path: mqttPath, log: (m) => console.log('[broker]', m) });

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nPort ${port} is already in use. Set PORT=<n> to use another.\n`);
    process.exit(1);
  }
  console.error('broker error:', err.message);
  process.exit(1);
});
server.listen(port, host, () => console.log(`signaling broker: ws://${displayHost}:${port}${mqttPath}`));
