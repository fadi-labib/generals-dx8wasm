// SPDX-License-Identifier: GPL-3.0-or-later
// Builds synthetic .rep files in the engine's byte layout (RecorderClass::startRecording /
// writeToFile) for the engine-free dataset tests: a skirmish slot list, a multiplayer one with
// several named humans and real-looking addresses, and commands including a beacon label (the one
// network message that carries typed text). The real-engine proof is dataset-e2e-test.mjs.
const u16z = (s) => { const b = Buffer.alloc((s.length + 1) * 2); for (let i = 0; i < s.length; i++) b.writeUInt16LE(s.charCodeAt(i), i * 2); return b; };
const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };

export const SKIRMISH_OPTIONS = 'US=1;M=00maps/alpine assault;MC=5A1B2C3D;MS=123456;SD=987654;C=100;SR=0;SC=10000;O=N;' +
  'S=HZorblax Quux,0,8088,TT,0,-1,0,-1,0:CE,1,-1,1,-1:O:X:X:X:X:X:;';
export const MP_NAMES = ['Alice Liddell', 'Bob, the Builder', 'Ünïcødé 名前'];
export const MP_OPTIONS = 'US=1;M=00maps/tournament desert;MC=11111111;MS=2222;SD=31337;C=100;SR=0;SC=10000;O=N;' +
  'S=HAlice Liddell,C0A8B20A,8088,TT,1,3,0,-1,0:HBob, the Builder,C0A8B20B,8088,TT,2,4,1,-1,0:' +
  'CH,3,5,2,-1:HÜnïcødé 名前,C0A8B20A,8089,TT,4,6,3,1,0:O:X:X:X:;';

export function command(frame, type, player, args) {
  // args: [[argType, [values...]], ...] -- values already encoded as Buffers of the right size
  const parts = [u32(frame), i32(type), i32(player), Buffer.from([args.length])];
  for (const [t, vals] of args) parts.push(Buffer.from([t, vals.length]));
  for (const [, vals] of args) parts.push(...vals);
  return Buffer.concat(parts);
}
export const wchar = (s) => [...s].map((c) => { const b = Buffer.alloc(2); b.writeUInt16LE(c.charCodeAt(0)); return b; });

export function synthReplay({ options = SKIRMISH_OPTIONS, localIndex = 0, frames = 1800, startTime = 1765630000, beacon = 'meet at 192.168.1.7' } = {}) {
  const sys = Buffer.alloc(16); [2026, 12, 6, 13, 23, 59, 1, 0].forEach((v, i) => sys.writeUInt16LE(v, i * 2));
  const head = Buffer.concat([
    Buffer.from('GENREP', 'latin1'), i32(startTime), i32(startTime + 60), u32(frames), Buffer.from([0, 0]), Buffer.alloc(8),
    u16z('Last Replay'), sys, u16z('Version 1.04'), u16z('Dec 13 2026'), u32(0x10004), u32(0xdeadbeef), u32(0xcafef00d),
    Buffer.from(Buffer.from(options, 'utf8').toString('latin1'), 'latin1'), Buffer.from([0]),
    Buffer.from(String(localIndex), 'latin1'), Buffer.from([0]), i32(1), i32(0), i32(0), i32(30),
  ]);
  const cmds = [
    command(0, 1092, 2, [[0, [i32(1)]]]),                                   // INTEGER
    command(120, 1080, 2, [[6, [Buffer.alloc(12)]], [10, wchar(beacon)]]),  // LOCATION + WIDECHAR (beacon label)
    command(600, 1099, 2, [[0, [u32(0x12345678)]], [2, [Buffer.from([1])]]]),
    command(frames, 27, 2, []),                                             // end
  ];
  return Buffer.concat([head, ...cmds]);
}
