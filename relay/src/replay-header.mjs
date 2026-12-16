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

// The non-slot options an anonymised replay may carry: exactly the engine's keys in its order,
// each value of its printf type; the map is a shipped one ("maps/<name>"), the anonymiser's
// placeholder for a player's own map, or "save". Written independently of web/dataset-replay.js.
const OPTION_RULES = [
  ['US', /^-?[0-9]+$/], ['M', /^[0-9a-f][0-9a-f](?:maps\/[^/\\%]*(?:%(?:25|5B|5D|3B|3D)[^/\\%]*)*|userdata\/maps\/custom|save)$/],
  ['MC', /^[0-9A-F]+$/], ['MS', /^-?[0-9]+$/], ['SD', /^-?[0-9]+$/], ['C', /^-?[0-9]+$/],
  ['SR', /^[0-9]+$/], ['SC', /^[0-9]+$/], ['O', /^[YN]$/], ['S', /^/],
];
export function optionsAllowed(gameOptions) {
  if (!gameOptions.endsWith(';')) return false;
  const kv = gameOptions.slice(0, -1).split(';');
  if (kv.length !== OPTION_RULES.length) return false;
  return kv.every((pair, i) => {
    const [key, re] = OPTION_RULES[i];
    if (!pair.startsWith(key + '=')) return false;
    const v = pair.slice(key.length + 1);
    // Printable ASCII only (the slot list is checked separately by isAnonymised).
    return /^[\x20-\x7e]*$/.test(v) && re.test(v) && v.length <= (key === 'S' ? 1024 : 128);
  });
}

// True when every human slot carries the placeholder name P<slot+1> and a small placeholder
// address (0 or 1..8), which is what the page's anonymiser writes, and the other options pass
// optionsAllowed.
export function isAnonymised(h) {
  return optionsAllowed(h.gameOptions) &&
    h.humans.every((x) => x.fields === 9 && x.name === `P${x.slot + 1}` && /^[0-8]$/.test(x.ip));
}
