// SPDX-License-Identifier: GPL-3.0-or-later
// Independent reader for the start of a .rep file, used by the relay to REFUSE a replay that was
// not anonymised. It is deliberately not web/dataset-replay.js (the page's anonymiser): if both
// came from one piece of code, a bug in it could not be caught here. Layout: see that file's
// header comment, or RecorderClass::startRecording in the engine.

export class HeaderError extends Error {}

const fail = (m) => { throw new HeaderError(m); };

// Reads the fixed header and the slot list from the first bytes of a decompressed replay.
// Returns { frameCount, gameOptions, localIndex, humans: [{slot, name, ip}] }.
export function readReplayHeader(buf) {
  if (!(buf instanceof Uint8Array)) fail('not bytes');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.length < 64) fail('too short');
  if (String.fromCharCode(...buf.subarray(0, 6)) !== 'GENREP') fail('not a GENREP replay');
  const frameCount = dv.getUint32(14, true);
  let o = 28;
  const skipWide = () => { while (o + 1 < buf.length && dv.getUint16(o, true) !== 0) o += 2; if (o + 1 >= buf.length) fail('truncated header'); o += 2; };
  const ascii = () => { const s = o; while (o < buf.length && buf[o] !== 0) o++; if (o >= buf.length) fail('truncated header'); const r = new TextDecoder('latin1').decode(buf.subarray(s, o)); o++; return r; };
  skipWide(); o += 16; skipWide(); skipWide(); o += 12;
  const gameOptions = ascii();
  const local = ascii();
  if (!/^-?\d$/.test(local)) fail('bad local slot');
  const sl = gameOptions.split(';').find((kv) => kv.startsWith('S='));
  if (!sl) fail('no slot list');
  const slots = sl.slice(2).split(':');
  if (slots.length !== 9 || slots[8] !== '') fail('slot list does not have 8 slots');
  const humans = [];
  slots.slice(0, 8).forEach((s, i) => {
    if (s[0] !== 'H') return;
    const f = s.slice(1).split(',');
    humans.push({ slot: i, name: f[0], ip: f[1], fields: f.length });
  });
  return { frameCount, gameOptions, localIndex: Number(local), humans };
}

// True when every human slot carries the placeholder name P<slot+1> and a small placeholder
// address (0 or 1..8), which is what the page's anonymiser writes.
export function isAnonymised(h) {
  return h.humans.every((x) => x.fields === 9 && x.name === `P${x.slot + 1}` && /^[0-8]$/.test(x.ip));
}
