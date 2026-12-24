// SPDX-License-Identifier: GPL-3.0-or-later
// web/save-backup.js, the file format: what it writes is an ordinary zip (python's zipfile is the
// independent reader and writer), and a wrong, damaged or hostile file is refused as a whole.
// Pure node + python3. The buttons and the reload are in save-backup-e2e-test.mjs.
// Usage: node web-runtime/save-backup-test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
await import('../web/save-backup.js');
const { pack, unpack, safeName } = globalThis.gxSaveBackup;

const dir = mkdtempSync(join(tmpdir(), 'gx-backup-'));
process.on('exit', () => rmSync(dir, { recursive: true }));
const py = (code, ...a) => execFileSync('python3', ['-I', '-c', code, ...a], { encoding: 'utf8' });
const bytes = (n) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + (i >> 8)) & 255);
const files = [
  { name: 'Options.ini', data: new TextEncoder().encode('Volume = 70\r\n'), mtime: new Date(2026, 11, 24, 20, 30, 10) },
  { name: 'Save/00000001.sav', data: bytes(200000), mtime: new Date() },
  { name: 'Replays/Zoë – last.rep', data: bytes(3000), mtime: new Date(0) },
  { name: 'Maps/empty.txt', data: new Uint8Array(0), mtime: new Date() },
];
const zip = pack(files, { game: 'abc1234' });
const same = (got) => {
  assert.deepEqual(got.map((f) => f.name).sort(), files.map((f) => f.name).sort());
  for (const f of files) assert.deepEqual(Buffer.from(got.find((g) => g.name === f.name).data), Buffer.from(f.data), f.name);
};
same(await unpack(zip));

// Another program reads it, CRCs included, and a backup it zipped again (compressed) reads back.
const a = join(dir, 'a.zip'), b = join(dir, 'b.zip');
writeFileSync(a, zip);
assert.equal(py('import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(len(z.namelist()), z.getinfo("Options.ini").date_time)', a).trim(),
  '5 (2026, 12, 24, 20, 30, 10)');
py('import sys,zipfile\ni=zipfile.ZipFile(sys.argv[1]); o=zipfile.ZipFile(sys.argv[2],"w",zipfile.ZIP_DEFLATED)\no.writestr("Save/","")\nfor n in i.namelist(): o.writestr(n,i.read(n))\no.close()', a, b);
same(await unpack(new Uint8Array(readFileSync(b))));

// Refused as a whole, each for its own reason.
const no = (u8, re, what) => assert.rejects(unpack(u8), re, what);
const made = async (code) => { const p = join(dir, 'c.zip'); py('import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED)\nM="generalsx-backup.json"\n' + code + '\nz.close()', p); return new Uint8Array(readFileSync(p)); };
await no(new Uint8Array(0), /not a backup file/, 'empty');
await no(bytes(5000), /not a backup file/, 'garbage');
await no(zip.slice(0, zip.length - 100), /not a backup file/, 'cut off');
const flipped = zip.slice(); flipped[150000] ^= 1;
await no(flipped, /damaged \(checksum\)/, 'one changed bit');
await no(await made('z.writestr("Save/x.sav","x")'), /not a backup made by this page/, 'some other zip');
await no(await made('z.writestr(M,\'{"format":2}\'); z.writestr("Save/x.sav","x")'), /newer version/, 'later format');
await no(await made('z.writestr(M,\'{"format":1}\')'), /empty/, 'no files');
for (const n of ['../x', '/etc/x', 'Save/../../x', 'Save//x', 'C:/x', 'Save\\\\x'])
  await no(await made(`z.writestr(M,'{"format":1}'); z.writestr("${n}","x")`), /unsafe name/, n);
await no(await made('z.writestr(M,\'{"format":1}\'); z.writestr("Save/a","x"); z.writestr("Save/A","y")'), /unsafe name/, 'same name twice');
// A size that lies: 5 MB of zeros claiming to be 10 bytes must stop at 10, not unpack.
const bomb = await made('z.writestr(M,\'{"format":1}\'); z.writestr("Save/z",b"\\0"*5000000)');
const v = new DataView(bomb.buffer);
for (let i = 0; i < bomb.length - 4; i++) if (v.getUint32(i, true) === 0x02014b50 && v.getUint32(i + 24, true) === 5000000) v.setUint32(i + 24, 10, true);
await no(bomb, /longer than it claims/, 'lying size');
for (const [n, ok] of [['Save/a.sav', true], ['', false], ['a/', false], ['./a', false], ['a\u0000b', false]]) assert.equal(safeName(n), ok, JSON.stringify(n));
console.log('ok — save backup: round trip, readable by other programs, bad files refused');
