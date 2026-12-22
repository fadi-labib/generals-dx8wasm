// SPDX-License-Identifier: GPL-3.0-or-later
// Gate for scripts/dataset-pull.sh (dataset R5). Runs the real script against a LOCAL rclone remote
// (RCLONE_CONFIG_GXTEST_TYPE=local) seeded with fake objects across two months. Offline; no R2.
// Skips (exit 0) with a message when rclone is not installed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, '../scripts/dataset-pull.sh');
if (spawnSync('sh', ['-c', 'command -v rclone'], { stdio: 'ignore' }).status !== 0) {
  console.log('SKIP dataset-pull-test: rclone is not installed (https://rclone.org/install/)');
  process.exit(0);
}

let pass = 0, failed = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { failed++; console.log('  FAIL ' + m); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gx-pull-test-'));
const bucket = path.join(tmp, 'bucket');
const TARGET = '2025-11', OTHER = '2025-12';

function put(key, content) {
  const f = path.join(bucket, key);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
}
function seed() {
  for (const [mon, dd] of [[TARGET, '03'], [TARGET, '17'], [OTHER, '02']]) {
    const [y, m] = mon.split('-');
    for (const sess of ['sessA', 'sessB']) {
      const base = `v1/replays/${y}/${m}/${dd}/abc1234/${sess}`;
      for (const id of ['match1', 'match2']) {
        const raw = crypto.randomBytes(300 + id.length * 7);
        // One planted bad pair in the target month: its sidecar fingerprints some other file.
        const lie = mon === TARGET && dd === '17' && sess === 'sessB' && id === 'match2';
        put(`${base}/${id}.rep.gz`, zlib.gzipSync(raw));
        put(`${base}/${id}.json`, JSON.stringify({ id, mon, sess, replayBytes: raw.length,
          replaySha256: crypto.createHash('sha256').update(lie ? Buffer.from('other') : raw).digest('hex') }));
      }
      put(`v1/snapshots/${y}/${m}/${dd}/abc1234/${sess}/1764000000000.json`, `{"snap":"${mon}${sess}"}`);
      if (dd === '03') put(`v1/errors/${y}/${m}/${dd}/abc1234/${sess}/1764000000001.json`, `{"err":"${mon}${sess}"}`);
    }
  }
  put(`v1/replays/${TARGET.split('-')[0]}/11/05/def5678/sessC/m9.rep.gz`, 'x'.repeat(50)); // 2nd build
  for (const e of ['rep.gz', 'json']) put(`v1/replays/${TARGET.replace('-', '/')}/06/abc1234/${ZERO}/probe.${e}`, 'check-deployed');
  put('v1/other/keep.txt', 'not ours');
  put('stray.txt', 'stray');
}
function files(root) {
  const out = [];
  const walk = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
    const p = path.join(d, e.name); e.isDirectory() ? walk(p) : out.push(path.relative(root, p)); } };
  walk(root); return out.sort();
}
const ZERO = '0'.repeat(32);   // check-deployed.mjs test session: never archived, left on the remote
const inMonth = (k, mon) => { if (k.includes(`/${ZERO}/`)) return false; const [y, m] = mon.split('-'); return k.startsWith(`v1/replays/${y}/${m}/`) || k.startsWith(`v1/snapshots/${y}/${m}/`) || k.startsWith(`v1/errors/${y}/${m}/`); };
const remoteKeys = () => files(bucket);

function run(args, extraEnv = {}) {
  const env = { ...process.env, RCLONE_CONFIG: '/dev/null', RCLONE_CONFIG_GXTEST_TYPE: 'local',
    GX_RCLONE_REMOTE: 'gxtest', GX_BUCKET: bucket, ...extraEnv };
  delete env.GX_ARCHIVE_ROOT; Object.assign(env, extraEnv);
  const r = spawnSync('bash', [script, ...args], { env, encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

try {
  seed();
  const all0 = remoteKeys();
  const targetKeys = all0.filter((k) => inMonth(k, TARGET));
  const otherKeys = all0.filter((k) => !inMonth(k, TARGET));
  console.log(`seeded ${all0.length} objects; ${targetKeys.length} in ${TARGET}, ${otherKeys.length} elsewhere`);
  const snapshotAll = () => JSON.stringify(all0.map((k) => [k, fs.readFileSync(path.join(bucket, k)).toString('hex')]));
  const before = snapshotAll();

  console.log('refusals');
  let r = run(['--month', TARGET]);
  ok(r.code === 2 && /no archive root/.test(r.out), 'no archive root -> exit 2');
  r = run(['--archive', path.join(tmp, 'a0'), '--month', '2999-01']);
  ok(r.code === 2 && /current or a future month/.test(r.out), 'future month refused -> exit 2');
  r = run(['--archive', path.resolve(here, '../scripts/inrepo'), '--month', TARGET]);
  ok(r.code === 2 && /inside the repo/.test(r.out), 'archive inside repo refused -> exit 2');
  r = run(['--archive', path.join(tmp, 'a0'), '--month', '2025-13']);
  ok(r.code === 2, 'bad month -> exit 2');

  console.log('dry run');
  const aDry = path.join(tmp, 'a-dry');
  r = run(['--archive', aDry, '--month', TARGET, '--dry-run']);
  ok(r.code === 0 && r.out.includes(`would pull ${targetKeys.length} objects`), 'dry-run exit 0, reports the right count');
  ok(!fs.existsSync(aDry), 'dry-run created nothing locally');
  ok(snapshotAll() === before && remoteKeys().length === all0.length, 'dry-run left remote untouched');
  const prev = new Date(); prev.setUTCDate(1); prev.setUTCMonth(prev.getUTCMonth() - 1);
  const prevMonth = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
  r = run(['--archive', aDry, '--dry-run']);
  ok(r.out.includes(`month=${prevMonth} `), `default month is the previous calendar month (${prevMonth})`);

  console.log('simulated verify failure');
  const aBad = path.join(tmp, 'a-bad');
  const victim = targetKeys.find((k) => k.endsWith('match1.rep.gz'));
  const vsrc = path.join(bucket, victim), vdst = path.join(aBad, victim);
  fs.mkdirSync(path.dirname(vdst), { recursive: true });
  const bytes = fs.readFileSync(vsrc); bytes[0] ^= 0xff;            // same size, different content
  fs.writeFileSync(vdst, bytes);
  const T = 1764000000;                                             // identical whole-second mtimes: rclone copy skips it
  fs.utimesSync(vsrc, T, T); fs.utimesSync(vdst, T, T);
  r = run(['--archive', aBad, '--month', TARGET]);
  ok(r.code === 4, `corrupted local file -> exit 4 (got ${r.code})`);
  ok(remoteKeys().length === all0.length && snapshotAll() === before, 'nothing deleted from remote after verify failure');
  const mBad = JSON.parse(fs.readFileSync(path.join(aBad, 'manifests', `${TARGET}.json`), 'utf8'));
  ok(mBad.status === 'verify_failed' && mBad.failures.length > 0, 'manifest records verify_failed and the failure');
  fs.unlinkSync(vdst);                                              // owner fixes it; re-run recovers
  r = run(['--archive', aBad, '--month', TARGET]);
  ok(r.code === 0, 're-run after removing the corrupt file succeeds');
  ok(remoteKeys().every((k) => !inMonth(k, TARGET)), 'then the month is deleted from remote');

  // fresh remote for the main scenario
  for (const k of remoteKeys()) fs.unlinkSync(path.join(bucket, k));
  seed();

  console.log('real run');
  const A = path.join(tmp, 'archive');
  r = run(['--archive', A, '--month', TARGET]);
  ok(r.code === 0, `exit 0 (got ${r.code})`);
  const local = files(path.join(A, 'v1')).map((k) => 'v1/' + k);
  ok(JSON.stringify(local) === JSON.stringify(targetKeys), 'local archive holds exactly the target month objects');
  for (const k of targetKeys) {
  }
  const after = remoteKeys();
  ok(after.every((k) => !inMonth(k, TARGET)), 'target month deleted from remote');
  ok(JSON.stringify(after) === JSON.stringify(otherKeys), 'other month and unrelated keys untouched on remote');
  ok(otherKeys.every((k) => fs.existsSync(path.join(bucket, k))), 'other-month objects still readable');
  ok(after.filter((k) => k.includes(ZERO)).length === 2 && !local.some((k) => k.includes(ZERO)), 'check-deployed test uploads are not archived and stay on the remote');
  const log = fs.readFileSync(path.join(A, 'logs', `dataset-pull-${TARGET}.log`), 'utf8');
  ok(log.indexOf('verify ok') > 0 && log.indexOf('verify ok') < log.indexOf('deleted '), 'log: verify precedes delete');

  const mf = path.join(A, 'manifests', `${TARGET}.json`);
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  const sz = (ks) => ks.reduce((s, k) => s + fs.statSync(path.join(A, k)).size, 0);
  const rep = targetKeys.filter((k) => k.startsWith('v1/replays/')), snap = targetKeys.filter((k) => k.startsWith('v1/snapshots/')), errs = targetKeys.filter((k) => k.startsWith('v1/errors/'));
  ok(m.status === 'complete' && m.month === TARGET, 'manifest: status complete, month');
  ok(m.kinds.replays.objects === rep.length && m.kinds.replays.bytes === sz(rep), 'manifest: replay count and bytes');
  ok(m.kinds.snapshots.objects === snap.length && m.kinds.snapshots.bytes === sz(snap), 'manifest: snapshot count and bytes');
  ok(errs.length === 2 && m.kinds.errors.objects === 2 && m.kinds.errors.bytes === sz(errs), 'manifest: 2 error objects counted under errors');
  ok(errs.every((k) => fs.existsSync(path.join(A, k)) && !fs.existsSync(path.join(bucket, k))), 'error objects pulled and deleted from remote');
  ok(m.total.objects === targetKeys.length, 'manifest: total objects');
  ok(m.kinds.replays.by_extension['.rep.gz'].objects === 9 && m.kinds.replays.by_extension['.json'].objects === 8, 'manifest: .rep.gz=9 .json=8');
  ok(m.sessions === 3 && m.builds.join() === 'abc1234,def5678', `manifest: 3 sessions, builds abc1234,def5678 (got ${m.sessions}, ${m.builds})`);
  ok(m.matches === 3, `manifest: 3 distinct matches (got ${m.matches})`);
  ok(Array.isArray(m.failures) && m.failures.length === 0 && m.unexpected_paths.length === 0, 'manifest: no failures');
  const ri = m.replay_integrity;
  ok(ri && ri.checked === 8 && ri.unreadable.length === 0, `manifest: 8 replays fingerprint-checked (got ${ri && ri.checked})`);
  ok(ri && ri.mismatched.join() === 'v1/replays/2025/11/17/abc1234/sessB/match2.rep.gz', `manifest: the planted bad pair is flagged (got ${ri && ri.mismatched})`);
  ok(ri && ri.no_sidecar.join() === 'v1/replays/2025/11/05/def5678/sessC/m9.rep.gz', 'manifest: replay without a sidecar listed');
  ok(/WARN: 1 replay\(s\) do not match/.test(r.out), 'run warns about the mismatch');

  console.log('idempotent re-run');
  const mfBytes = fs.readFileSync(mf);
  r = run(['--archive', A, '--month', TARGET]);
  ok(r.code === 0 && /nothing to do/.test(r.out), 're-run exit 0, nothing to do');
  ok(fs.readFileSync(mf).equals(mfBytes), 'manifest unchanged by re-run');
  ok(JSON.stringify(remoteKeys()) === JSON.stringify(otherKeys), 'remote unchanged by re-run');

  console.log('late arrival in the same month');
  put('v1/replays/2025/11/29/abc1234/sessLate/late1.rep.gz', 'late-data');
  r = run(['--archive', A, '--month', TARGET]);
  ok(r.code === 0, 'late object pulled');
  ok(!fs.existsSync(path.join(bucket, 'v1/replays/2025/11/29/abc1234/sessLate/late1.rep.gz')), 'late object deleted from remote');
  const m2 = JSON.parse(fs.readFileSync(mf, 'utf8'));
  ok(m2.total.objects === targetKeys.length + 1 && m2.sessions === 4 && m2.matches === 4, 'manifest cumulative: +1 object, +1 session, +1 match');

  console.log('other month works too, nothing else disturbed');
  r = run(['--archive', A, '--month', OTHER]);
  ok(r.code === 0 && remoteKeys().filter((k) => !k.includes(ZERO)).join() === ['stray.txt', 'v1/other/keep.txt'].join(), 'other month pulled; unrelated keys still there');
} catch (e) {
  failed++; console.log('  FAIL exception: ' + (e && e.stack || e));
} finally {
  const rm = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
    const p = path.join(d, e.name); e.isDirectory() ? rm(p) : fs.unlinkSync(p); } if (fs.existsSync(d)) fs.rmdirSync(d); };
  rm(tmp);
}
console.log(`\ndataset-pull-test: ${pass} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
