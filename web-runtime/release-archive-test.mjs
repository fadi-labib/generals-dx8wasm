// SPDX-License-Identifier: GPL-3.0-or-later
// Gate for scripts/release-archive.sh. Runs the real script against a temp dist dir with a FAKE
// `gh` first on PATH (records its args, answers `release view`); never touches the network or the
// real gh. GX_BUILD_ARCHIVE points into the temp dir.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, '../scripts/release-archive.sh');
let pass = 0, failed = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { failed++; console.log('  FAIL ' + m); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gx-relarch-test-'));
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
const ghLog = path.join(tmp, 'gh.log');
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
echo "$@" >> "$GH_LOG"
case "$1 $2" in
  "release upload") cp "$4" "$GH_STATE"; exit 0;;
  "release view")
    size=$(wc -c < "$GH_STATE"); size=$((size + \${GH_SIZE_DELTA:-0}))
    echo "{\\"assets\\":[{\\"name\\":\\"$(cat "$GH_STATE.name")\\",\\"size\\":$size}]}"; exit 0;;
esac
exit 9
`, { mode: 0o755 });
// upload stores the tarball; remember its basename for the view answer
fs.writeFileSync(path.join(bin, 'gh'), fs.readFileSync(path.join(bin, 'gh'), 'utf8')
  .replace('cp "$4" "$GH_STATE"; exit 0;;', 'cp "$4" "$GH_STATE"; basename "$4" > "$GH_STATE.name"; exit 0;;'), { mode: 0o755 });

function mkDist(name, { wasm = true, extra = [] } = {}) {
  const d = path.join(tmp, name);
  const g = path.join(d, 'GeneralsMD');
  fs.mkdirSync(g, { recursive: true });
  fs.writeFileSync(path.join(g, 'GeneralsXZH.js'), 'js');
  if (wasm) fs.writeFileSync(path.join(g, 'GeneralsXZH.wasm'), 'wasm-bytes');
  fs.writeFileSync(path.join(g, 'opfs-io-worker.js'), 'w');
  fs.writeFileSync(path.join(g, 'GeneralsXZH.worker.js'), 'tw');
  fs.writeFileSync(path.join(g, 'telemetry.js'), 'not engine glue');
  fs.writeFileSync(path.join(g, 'index.html'),
    '<html><script>window.__gxBuild={"game":"abc1234","engine":"e5e5e5e","sdk":"5d5d5d5","date":"2026-12-15"};</script></html>');
  for (const e of extra) fs.writeFileSync(path.join(g, e), 'x');
  return d;
}
function run(dist, extraEnv = {}) {
  fs.rmSync(ghLog, { force: true });
  const arch = path.join(tmp, 'archive');
  const r = spawnSync('bash', [script, 'v1.2.3', dist], {
    encoding: 'utf8',
    env: { ...process.env, PATH: bin + ':' + process.env.PATH, GH_LOG: ghLog, GH_STATE: path.join(tmp, 'gh-state'),
           GX_BUILD_ARCHIVE: arch, ...extraEnv },
  });
  return { ...r, arch, log: fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8') : '' };
}

try {
  // happy path
  let r = run(mkDist('d1'));
  ok(r.status === 0, 'happy path exits 0 ' + (r.status === 0 ? '' : r.stderr + r.stdout));
  ok(/release upload v1\.2\.3 \S*engine-abc1234\.tar\.gz --clobber/.test(r.log), 'uploads engine-<game>.tar.gz with --clobber');
  ok(/release view v1\.2\.3 --json assets/.test(r.log), 'verifies via gh release view');
  const tgz = path.join(r.arch, 'engine-abc1234.tar.gz');
  ok(fs.existsSync(tgz), 'tarball copied to GX_BUILD_ARCHIVE');
  ok(fs.existsSync(tgz + '.sha256') && /^[0-9a-f]{64}\s/.test(fs.readFileSync(tgz + '.sha256', 'utf8')), 'sha256 alongside');
  const ls = spawnSync('tar', ['-tzf', tgz], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
    .map((s) => s.replace(/^\.\//, '')).sort();
  ok(JSON.stringify(ls) === JSON.stringify(['GeneralsXZH.js', 'GeneralsXZH.wasm', 'GeneralsXZH.worker.js', 'build.json', 'opfs-io-worker.js']),
    'tarball has exactly the engine files + build.json: ' + ls.join(','));
  const bj = JSON.parse(spawnSync('tar', ['-xzOf', tgz, 'build.json'], { encoding: 'utf8' }).stdout || spawnSync('tar', ['-xzOf', tgz, './build.json'], { encoding: 'utf8' }).stdout);
  ok(JSON.stringify(bj) === JSON.stringify({ game: 'abc1234', engine: 'e5e5e5e', dx8wasm: '5d5d5d5', date: '2026-12-15' }), 'build.json maps sdk -> dx8wasm');

  // missing wasm
  r = run(mkDist('d2', { wasm: false }));
  ok(r.status === 1 && /GeneralsXZH\.wasm/.test(r.stderr + r.stdout), 'missing .wasm -> exit 1 naming the file');
  ok(!/upload/.test(r.log), 'missing .wasm: nothing uploaded');

  // game data
  r = run(mkDist('d3', { extra: ['assets.data'] }));
  ok(r.status === 1 && /assets\.data/.test(r.stderr + r.stdout), 'assets.data in dist -> exit 1');
  ok(!/upload/.test(r.log), 'assets.data: nothing uploaded');

  // size mismatch
  r = run(mkDist('d4'), { GH_SIZE_DELTA: '1' });
  ok(r.status === 1, 'gh view with different size -> exit 1');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`${pass} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
