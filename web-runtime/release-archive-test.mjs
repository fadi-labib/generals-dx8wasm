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
const checker = path.resolve(here, '../scripts/check-archive.sh');
let pass = 0, failed = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { failed++; console.log('  FAIL ' + m); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gx-relarch-test-'));
const bin = path.join(tmp, 'bin');
fs.mkdirSync(bin);
const ghLog = path.join(tmp, 'gh.log');
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
echo "$@" >> "$GH_LOG"
case "$1 $2" in
  "release upload") [ -z "$GH_FAIL_UPLOAD" ] || exit 1; cp "$4" "$GH_STATE"; basename "$4" > "$GH_STATE.name"; exit 0;;
  "release view")
    size=$(wc -c < "$GH_STATE"); size=$((size + \${GH_SIZE_DELTA:-0}))
    echo "{\\"assets\\":[{\\"name\\":\\"$(cat "$GH_STATE.name")\\",\\"size\\":$size}]}"; exit 0;;
esac
exit 9
`, { mode: 0o755 });

function mkDist(name, { wasm = true, extra = [], setup, stamp } = {}) {
  const d = path.join(tmp, name);
  const g = path.join(d, 'GeneralsMD');
  fs.mkdirSync(g, { recursive: true });
  fs.writeFileSync(path.join(g, 'GeneralsXZH.js'), 'js');
  if (wasm) fs.writeFileSync(path.join(g, 'GeneralsXZH.wasm'), 'wasm-bytes');
  fs.writeFileSync(path.join(g, 'opfs-io-worker.js'), 'w');
  fs.writeFileSync(path.join(g, 'GeneralsXZH.worker.js'), 'tw');
  fs.writeFileSync(path.join(g, 'glue.mjs'), 'm');
  fs.writeFileSync(path.join(g, 'telemetry.js'), 'not engine glue');
  fs.writeFileSync(path.join(g, 'index.html'),
    '<html><script>window.__gxBuild=' + JSON.stringify(stamp || { game: 'abc1234', engine: 'e5e5e5e', sdk: '5d5d5d5', date: '2026-12-15' }) + ';</script></html>');
  for (const e of extra) { fs.mkdirSync(path.dirname(path.join(g, e)), { recursive: true }); fs.writeFileSync(path.join(g, e), 'x'); }
  if (setup) setup(d, g);
  return d;
}
let archN = 0;
function run(dist, extraEnv = {}) {
  fs.rmSync(ghLog, { force: true });
  const arch = extraEnv.ARCH || path.join(tmp, 'archive' + (archN++));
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
  ok(/release upload v1\.2\.3 \S*engine-abc1234-e5e5e5e-5d5d5d5\.tar\.gz --clobber/.test(r.log), 'uploads engine-<game>.tar.gz with --clobber');
  ok(/release view v1\.2\.3 --json assets/.test(r.log), 'verifies via gh release view');
  const tgz = path.join(r.arch, 'engine-abc1234-e5e5e5e-5d5d5d5.tar.gz');
  ok(fs.existsSync(tgz), 'tarball copied to GX_BUILD_ARCHIVE');
  ok(fs.existsSync(tgz + '.sha256') && /^[0-9a-f]{64}\s/.test(fs.readFileSync(tgz + '.sha256', 'utf8')), 'sha256 alongside');
  const ls = spawnSync('tar', ['-tzf', tgz], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
    .map((s) => s.replace(/^\.\//, '')).sort();
  ok(JSON.stringify(ls) === JSON.stringify(['GeneralsXZH.js', 'GeneralsXZH.wasm', 'GeneralsXZH.worker.js', 'build.json', 'glue.mjs', 'opfs-io-worker.js']),
    'tarball has exactly the engine files + build.json: ' + ls.join(','));
  const bj = JSON.parse(spawnSync('tar', ['-xzOf', tgz, 'build.json'], { encoding: 'utf8' }).stdout || spawnSync('tar', ['-xzOf', tgz, './build.json'], { encoding: 'utf8' }).stdout);
  ok(JSON.stringify(bj) === JSON.stringify({ game: 'abc1234', engine: 'e5e5e5e', dx8wasm: '5d5d5d5', date: '2026-12-15' }), 'build.json maps sdk -> dx8wasm');

  // check-archive.sh: the deploy precondition for a collecting build
  const check = (dist, arch) => spawnSync('bash', [checker, dist], { encoding: 'utf8', env: { ...process.env, GX_BUILD_ARCHIVE: arch } });
  const d1 = path.join(tmp, 'd1');
  let c = check(d1, r.arch);
  ok(c.status === 0 && /archived: engine-abc1234-e5e5e5e-5d5d5d5\.tar\.gz/.test(c.stdout), 'check-archive passes after release-archive ' + c.stderr);
  const emptyArch = path.join(tmp, 'empty-arch'); fs.mkdirSync(emptyArch);
  c = check(d1, emptyArch);
  ok(c.status === 1 && /is missing: archive this build first \(scripts\/release-archive\.sh <tag>/.test(c.stderr), 'check-archive fails on a missing archive, saying what to run: ' + c.stderr.trim());
  const dOther = mkDist('d1other', { setup: (d, g) => fs.writeFileSync(path.join(g, 'GeneralsXZH.wasm'), 'other-wasm-bytes') });
  c = check(dOther, r.arch);
  ok(c.status === 1 && /different GeneralsXZH\.wasm/.test(c.stderr), 'check-archive fails when the dist wasm differs from the archived one: ' + c.stderr.trim());
  const badSha = path.join(tmp, 'badsha-arch'); fs.mkdirSync(badSha);
  fs.copyFileSync(tgz, path.join(badSha, path.basename(tgz)));
  fs.writeFileSync(path.join(badSha, path.basename(tgz) + '.sha256'), '0'.repeat(64) + '  x\n');
  c = check(d1, badSha);
  ok(c.status === 1 && /does not match its \.sha256/.test(c.stderr), 'check-archive fails when the .sha256 does not match');
  fs.rmSync(path.join(badSha, path.basename(tgz) + '.sha256'));
  c = check(d1, badSha);
  ok(c.status === 1 && /\.sha256 is missing/.test(c.stderr), 'check-archive fails without a .sha256');
  ok(check(path.join(tmp, 'nope'), r.arch).status === 1 && spawnSync('bash', [checker], { encoding: 'utf8' }).status === 2, 'check-archive: no dist -> 1, no args -> 2');

  // an orphan .sha256 (from an earlier failed run) is rewritten when the archive is newly written
  const O = path.join(tmp, 'orphan'); fs.mkdirSync(O);
  fs.writeFileSync(path.join(O, 'engine-abc1234-e5e5e5e-5d5d5d5.tar.gz.sha256'), 'f'.repeat(64) + '  engine-abc1234-e5e5e5e-5d5d5d5.tar.gz\n');
  r = run(mkDist('dorph'), { ARCH: O });
  ok(r.status === 0 && check(path.join(tmp, 'dorph'), O).status === 0, 'orphan .sha256 replaced by the real one when the archive is newly written ' + r.stderr);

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
  ok(!fs.existsSync(path.join(r.arch, 'engine-abc1234-e5e5e5e-5d5d5d5.tar.gz')), 'size mismatch: no local copy left');

  const sym = (rel, target) => (d, g) => fs.symlinkSync(target, path.join(g, rel));
  const bail = (label, dist, env) => {
    const x = run(dist, env);
    ok(x.status === 1, label + ' -> exit 1');
    ok(!/upload/.test(x.log), label + ': nothing uploaded');
    return x;
  };
  fs.writeFileSync(path.join(tmp, 'real.bin'), 'x');
  bail('symlinked assets.data', mkDist('d5', { setup: sym('assets.data', path.join(tmp, 'real.bin')) }));
  fs.mkdirSync(path.join(tmp, 'realdir')); fs.writeFileSync(path.join(tmp, 'realdir', 'x.big'), 'x');
  bail('symlinked dir containing x.big', mkDist('d6', { setup: sym('linkdir', path.join(tmp, 'realdir')) }));
  bail('uppercase sub/FOO.BIG', mkDist('d7', { extra: ['sub/FOO.BIG'] }));
  bail('uppercase ASSETS.JS', mkDist('d7b', { extra: ['ASSETS.JS'] }));
  bail('symlinked engine file', mkDist('d8', { setup: (d, g) => {
    fs.rmSync(path.join(g, 'opfs-io-worker.js')); fs.symlinkSync(path.join(tmp, 'real.bin'), path.join(g, 'opfs-io-worker.js')); } }));

  // never overwrite an archived build
  const A = path.join(tmp, 'keep'); fs.mkdirSync(A);
  const nm = 'engine-abc1234-e5e5e5e-5d5d5d5.tar.gz';
  fs.writeFileSync(path.join(A, nm), 'different');
  r = bail('existing archive with different content', mkDist('d9'), { ARCH: A });
  ok(fs.readFileSync(path.join(A, nm), 'utf8') === 'different', 'existing archive untouched');
  fs.rmSync(path.join(A, nm));
  r = run(mkDist('d10'), { ARCH: A });
  ok(r.status === 0, 're-run setup ok');
  r = run(mkDist('d10'), { ARCH: A });
  ok(r.status === 0, 'same archive re-run -> exit 0 ' + r.stderr);

  // incomplete or malformed build stamp
  for (const [label, st] of [['sdk', { game: 'abc1234', engine: 'e5e5e5e' }], ['engine', { game: 'abc1234', sdk: '5d5d5d5' }],
                              ['game', { engine: 'e5e5e5e', sdk: '5d5d5d5' }], ['sdk', { game: 'abc1234', engine: 'e5e5e5e', sdk: '?' }]]) {
    const x = bail('stamp without valid ' + label, mkDist('s' + label + (archN++), { stamp: st }));
    ok(new RegExp('__gxBuild\\.' + label).test(x.stderr), 'stamp error names ' + label);
  }

  // archive path symlinks and sidecar handling
  const B = path.join(tmp, 'symarch'); fs.mkdirSync(B);
  fs.symlinkSync(path.join(tmp, 'nowhere'), path.join(B, nm));
  bail('broken symlink at archive path', mkDist('d12'), { ARCH: B });
  ok(!fs.existsSync(path.join(tmp, 'nowhere')), 'nothing written through the symlink');
  fs.rmSync(path.join(A, nm + '.sha256'));
  r = run(mkDist('d10'), { ARCH: A });
  ok(r.status === 0 && fs.existsSync(path.join(A, nm + '.sha256')), 'missing sidecar rewritten on accepted re-run');
  fs.writeFileSync(path.join(A, nm + '.sha256'), '0'.repeat(64) + '  ' + nm + '\n');
  bail('wrong sidecar', mkDist('d10'), { ARCH: A });

  // failed upload leaves no local copy
  r = run(mkDist('d11'), { GH_FAIL_UPLOAD: '1' });
  ok(r.status === 1, 'failed gh upload -> exit 1');
  ok(!fs.existsSync(path.join(r.arch, nm)), 'failed upload: no local copy');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`${pass} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
