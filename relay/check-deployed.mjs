// SPDX-License-Identifier: GPL-3.0-or-later
// One-off check of a DEPLOYED relay against the real R2 bucket (run by the owner after
// `npx wrangler deploy`, see relay/README.md). It uploads one synthetic, already-anonymised test
// replay twice under the all-zero test session and expects 201 then 409 (write-once really holds on
// R2, which the archive's verify-then-delete relies on), and checks that a foreign origin gets 403.
// It leaves two small objects under .../00000000000000000000000000000000/ (delete them in the
// dashboard, or let the monthly pull archive them).
//   node relay/check-deployed.mjs https://gx-dataset-relay.YOUR-SUBDOMAIN.workers.dev [origin]
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createHash, randomBytes } from 'node:crypto';
import vm from 'node:vm';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { synthReplay } from '../web-runtime/dataset/synth-replay.mjs';

const [relay, origin = 'https://generals.fadilabib.com'] = process.argv.slice(2);
if (!relay) { console.error('usage: node relay/check-deployed.mjs <relay URL> [site origin]'); process.exit(2); }
const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const ctx = {}; vm.createContext(ctx);
vm.runInContext(readFileSync(join(repo, 'web', 'dataset-replay.js'), 'utf8'), ctx);
const a = ctx.GXDatasetReplay.anonymise(new Uint8Array(synthReplay()));
const bytes = Buffer.from(a.bytes), i = a.info;
const sidecar = { formatVersion: 2, session: '0'.repeat(32), matchId: randomBytes(16).toString('hex'), gameKey: '0'.repeat(32),
  build: { game: '0000000', engine: '0000000', dx8wasm: '0000000', date: new Date().toISOString().slice(0, 10) },
  map: i.map, slots: JSON.parse(JSON.stringify(i.slots)), humans: i.humans, localSlot: i.localSlot, frames: i.frames, desync: i.desync,
  quitEarly: i.quitEarly, gameMode: i.gameMode, difficulty: i.difficulty, commands: i.commands, replayBytes: bytes.length,
  replaySha256: createHash('sha256').update(bytes).digest('hex'), browser: { family: 'Other', version: '1' } };
const post = (o) => { const fd = new FormData(); fd.append('sidecar', JSON.stringify(sidecar)); fd.append('replay', new Blob([gzipSync(bytes)]), 'r.rep.gz');
  return fetch(relay.replace(/\/+$/, '') + '/v1/replay', { method: 'POST', headers: { Origin: o }, body: fd }).then((r) => r.status); };
const s1 = await post(origin), s2 = await post(origin), s3 = await post('https://example.com');
console.log(`first upload: ${s1} (want 201)\nsame match again: ${s2} (want 409: write-once)\nforeign origin: ${s3} (want 403)`);
process.exit(s1 === 201 && s2 === 409 && s3 === 403 ? 0 : 1);
