// SPDX-License-Identifier: GPL-3.0-or-later
// GeneralsX Web - server-side WebSocket framing (RFC 6455), no dependencies.
//
// Shared by the two on-origin WebSocket endpoints, web-mp/local-broker.mjs (/mqtt) and
// tools/mcp-general/control-channel.mjs (/control), so the handshake, framing and the size
// guard exist exactly once. Client->server frames are masked; server->client frames are not.
//
// wsParse() refuses a frame whose declared length exceeds WS_MAX_FRAME by throwing a RangeError
// before a single payload byte is buffered: without that, one 10-byte header claiming a huge
// payload would make the caller append every later chunk forever. Callers destroy the socket.

import { createHash } from 'node:crypto';

// Largest frame either endpoint has any reason to see. MQTT signaling packets are a few hundred
// bytes; a control request is capped at 8 KiB by the engine's buffer; observe replies are ~10 KiB.
export const WS_MAX_FRAME = 1 << 20;

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
// ── WebSocket framing (RFC 6455), server side, no deps ──────────────────────

export function wsAccept(key) {
  return createHash('sha1').update(key + WS_GUID).digest('base64');
}

// Encode one server->client binary frame (never masked).
export function wsFrame(payload, opcode = 0x2) {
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
export function wsParse(buf, maxLen = WS_MAX_FRAME) {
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
    if (len > maxLen) throw new RangeError(`websocket frame of ${len} bytes exceeds the ${maxLen}-byte limit`);
    if (p + len > buf.length) break;                 // frame not fully arrived
    let payload = buf.slice(p, p + len);
    if (masked) { payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]; }
    frames.push({ opcode, payload });
    off = p + len;
  }
  return { frames, rest: buf.slice(off) };
}

// ── Minimal MQTT 3.1.1 broker ───────────────────────────────────────────────
