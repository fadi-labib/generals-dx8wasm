// SPDX-License-Identifier: GPL-3.0-or-later
// GeneralsX Web - Node-side LLM control channel (server side of gxControl).
//
// The BROWSER (web-mp/control.js) connects TO this /control endpoint as the
// WebSocket client — one connection = the game tab. This module is the
// SERVER side: it accepts that connection over the same node:http server
// that hosts the game (mirroring web-mp/local-broker.mjs's upgrade
// handshake) and holds the socket so Node-side callers (the Phase 5 MCP
// server) can drive the game via send().
//
// Wire envelope (fixed in Task 2.1 — do not change):
//   Request: {"id":<int>,"op":"...","args":{...}}
//   Reply:   {"id":<int>,"result":{...}}
//
// attachControlChannel(httpServer, { path = '/control' }) wires an 'upgrade'
// handler and returns { send(obj): Promise<reply> }. send() assigns an
// incrementing integer id, merges it into obj, frames the JSON as a WS text
// frame to the connected browser socket, and resolves when a reply frame
// with a matching id arrives (or rejects after a 10s timeout, or immediately
// if no browser is currently connected — see the design note below).

import { wsAccept, wsFrame, wsParse } from '../../web-mp/ws-frame.mjs';

const REPLY_TIMEOUT_MS = 10_000;

// ── Who may connect ──────────────────────────────────────────────────────
//
// Browsers let ANY page open a WebSocket to 127.0.0.1 (there is no CORS for WebSockets), so
// without a check a page in another tab could connect while a bridge session runs, replace the
// game tab as `socket`, and feed the model a fake game or read its orders. Two checks close it:
//
//  1. Origin: a browser always sends one on a WebSocket upgrade. If present, its host must equal
//     the Host the request was sent to, i.e. the page is one this server served. A missing Origin
//     means a non-browser client (Node's WebSocket in the tests, a local script), which can reach
//     the port directly anyway and is outside this threat.
//  2. Host must be loopback or an IP literal. Origin == Host alone is beaten by DNS rebinding:
//     evil.example re-resolves to 127.0.0.1, and its page's Origin and Host then agree. Rebinding
//     needs a domain name, so refusing any non-IP Host other than `localhost` blocks it, while
//     HOST=0.0.0.0 LAN use (http://192.168.x.y:8100) keeps working.
//
// A same-origin reconnect still replaces the current socket: that is the game tab reloading, and
// after these checks only this server's own page can be same-origin.
const IP_HOST = /^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-fA-F:.]+\])$/;

export function upgradeAllowed(headers) {
  const host = headers.host || '';
  const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  if (!(hostname === 'localhost' || IP_HOST.test(hostname))) return false;
  const origin = headers.origin;
  if (origin === undefined) return true;
  try { return new URL(origin).host === host; } catch { return false; }   // includes Origin: null
}

// ── Control channel ──────────────────────────────────────────────────────

export function attachControlChannel(server, opts = {}) {
  const path = opts.path || '/control';
  const log = opts.log || (() => {});

  let socket = null;             // the one connected browser (game tab) socket
  let nextId = 1;
  let connections = 0;           // tabs that ever connected: a new one is a reloaded page, so a new match
  const pending = new Map();     // id -> { resolve, reject, timer }

  server.on('upgrade', (req, sock) => {
    if ((req.url || '').split('?')[0] !== path) return;   // let other handlers (e.g. /mqtt) see it
    const key = req.headers['sec-websocket-key'];
    if (!key) { sock.destroy(); return; }
    if (!upgradeAllowed(req.headers)) {
      log(`refused upgrade: origin=${req.headers.origin} host=${req.headers.host}`);
      sock.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    sock.write([
      'HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade',
      'Sec-WebSocket-Accept: ' + wsAccept(key),
    ].join('\r\n') + '\r\n\r\n');

    socket = sock;
    connections += 1;
    log('browser connected');

    let wsBuf = Buffer.alloc(0);

    sock.on('data', (chunk) => {
      wsBuf = Buffer.concat([wsBuf, chunk]);
      let parsed;
      try { parsed = wsParse(wsBuf); } catch (e) { log(`dropping browser: ${e.message}`); sock.destroy(); return; }
      const { frames, rest } = parsed; wsBuf = rest;
      for (const f of frames) {
        if (f.opcode === 0x8) { sock.end(); return; }                      // close
        if (f.opcode === 0x9) { sock.write(wsFrame(f.payload, 0xA)); continue; } // ping->pong
        if (f.opcode !== 0x1 && f.opcode !== 0x2) continue;                // want text/binary
        let msg;
        try { msg = JSON.parse(f.payload.toString('utf8')); } catch { continue; }
        if (!msg || typeof msg !== 'object') continue;   // `null`, a number, a string: not a reply
        const waiter = pending.get(msg.id);
        if (!waiter) continue;                       // unknown/late id: drop
        pending.delete(msg.id);
        clearTimeout(waiter.timer);
        waiter.resolve(msg.result);
      }
    });
    // Losing the current tab fails every in-flight request at once: its replies can
    // never arrive, and waiting out each 10s timeout would only hide the disconnect.
    const drop = () => {
      if (socket !== sock) return;               // a superseded socket; its successor owns pending
      socket = null;
      log('browser gone');
      for (const [id, waiter] of pending) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`control channel: browser disconnected (id=${id})`));
      }
      pending.clear();
    };
    sock.on('close', drop);
    sock.on('error', drop);
  });

  // send(): assigns an incrementing id, frames {id, op, args} as JSON text to
  // the connected browser, and resolves with `result` when a reply with the
  // matching id arrives. Design notes:
  //  - No queueing: if no browser is connected yet, reject immediately with a
  //    clear error rather than silently buffering requests the caller has no
  //    visibility into. Callers (the Phase 5 MCP server) are expected to
  //    retry/report this upstream rather than have requests pile up here.
  //  - 10s timeout: rejects and cleans up the pending entry so a wedged
  //    request can't leak forever.
  function send(obj) {
    return new Promise((resolve, reject) => {
      if (!socket) { reject(new Error('control channel: no browser connected')); return; }
      const id = nextId++;
      // id FIRST so the wire envelope serializes as {"id":..,"op":..,"args":{..}}.
      // The engine's minimal JSON reader (ControlBridge.cpp) scans for the top-level
      // "id"/"op" with first-match-wins; keeping them ahead of "args" means a nested
      // key named "id"/"op" inside a Phase-3 op's args can never shadow the real ones.
      const frame = Object.assign({ id }, obj);
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`control channel: reply timeout (id=${id}, op=${obj.op})`));
      }, REPLY_TIMEOUT_MS);
      pending.set(id, { resolve, reject, timer });
      try {
        socket.write(wsFrame(Buffer.from(JSON.stringify(frame), 'utf8'), 0x1));
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  return { send, get connections() { return connections; } };
}
