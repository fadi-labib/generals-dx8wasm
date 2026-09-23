// SPDX-License-Identifier: GPL-3.0-only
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

import { createHash } from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const REPLY_TIMEOUT_MS = 10_000;

// ── WebSocket framing (RFC 6455), server side, no deps ──────────────────────
// Copied verbatim from web-mp/local-broker.mjs (attachLocalBroker) so both
// on-origin WS endpoints share the exact same zero-dependency handshake and
// framing logic.

function wsAccept(key) {
  return createHash('sha1').update(key + WS_GUID).digest('base64');
}

// Encode one server->client binary frame (never masked).
function wsFrame(payload, opcode = 0x2) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.from([0x80 | opcode, 126, (len >> 8) & 0xff, len & 0xff]);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode; header[1] = 127;
    // 64-bit length; high 32 bits are 0 for our payload sizes.
    header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
    header.writeUInt32BE(len >>> 0, 6);
  }
  return Buffer.concat([header, payload]);
}

// Pull as many complete frames as `buf` holds. Returns { frames, rest }.
// Each frame: { opcode, payload:Buffer }. Client->server frames are masked.
function wsParse(buf) {
  const frames = [];
  let off = 0;
  while (off + 2 <= buf.length) {
    const b0 = buf[off], b1 = buf[off + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let p = off + 2;
    if (len === 126) { if (p + 2 > buf.length) break; len = buf.readUInt16BE(p); p += 2; }
    else if (len === 127) { if (p + 8 > buf.length) break; len = Number(buf.readBigUInt64BE(p)); p += 8; }
    let mask = null;
    if (masked) { if (p + 4 > buf.length) break; mask = buf.slice(p, p + 4); p += 4; }
    if (p + len > buf.length) break;                 // frame not fully arrived
    let payload = buf.slice(p, p + len);
    if (masked) { payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]; }
    frames.push({ opcode, payload });
    off = p + len;
  }
  return { frames, rest: buf.slice(off) };
}

// ── Control channel ──────────────────────────────────────────────────────

export function attachControlChannel(server, opts = {}) {
  const path = opts.path || '/control';
  const log = opts.log || (() => {});

  let socket = null;             // the one connected browser (game tab) socket
  let nextId = 1;
  const pending = new Map();     // id -> { resolve, reject, timer }

  server.on('upgrade', (req, sock) => {
    if ((req.url || '').split('?')[0] !== path) return;   // let other handlers (e.g. /mqtt) see it
    const key = req.headers['sec-websocket-key'];
    if (!key) { sock.destroy(); return; }
    sock.write([
      'HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade',
      'Sec-WebSocket-Accept: ' + wsAccept(key),
    ].join('\r\n') + '\r\n\r\n');

    socket = sock;
    log('browser connected');

    let wsBuf = Buffer.alloc(0);

    sock.on('data', (chunk) => {
      wsBuf = Buffer.concat([wsBuf, chunk]);
      const { frames, rest } = wsParse(wsBuf); wsBuf = rest;
      for (const f of frames) {
        if (f.opcode === 0x8) { sock.end(); return; }                      // close
        if (f.opcode === 0x9) { sock.write(wsFrame(f.payload, 0xA)); continue; } // ping->pong
        if (f.opcode !== 0x1 && f.opcode !== 0x2) continue;                // want text/binary
        let msg;
        try { msg = JSON.parse(f.payload.toString('utf8')); } catch { continue; }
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

  return { send };
}
