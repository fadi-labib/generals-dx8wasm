// SPDX-License-Identifier: GPL-3.0-or-later
// The backup buttons as a player uses them: play in one browser, download, open a DIFFERENT browser
// profile (nothing stored), restore, and find the files there after the page reloaded by itself.
// Needs a built engine (it provides the file system) but not the game's menu.
// Usage: node web-runtime/save-backup-e2e-test.mjs      (PORT defaults to 8403)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { rmSync, writeFileSync } from 'node:fs';

const ENG = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8403), URL_ = `http://127.0.0.1:${PORT}/`;
const srv = spawn('node', ['scripts/serve-game.mjs'], { cwd: ENG, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
const file = join(tmpdir(), `gx-backup-${process.pid}.zip`), bad = file + '.bad.zip';
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} for (const f of [file, bad]) rmSync(f, { force: true }); });
for (let i = 0; ; i++) { try { if ((await fetch(URL_)).ok) break; } catch {} if (i > 80) throw new Error('server did not start'); await new Promise((r) => setTimeout(r, 250)); }

const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
let browser;
for (const opts of [{}, { channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }]) {
  try { browser = await chromium.launch({ headless: true, args, ...opts }); break; } catch {}
}
assert.ok(browser, 'could not launch Chrome');
const mounted = (p) => p.waitForFunction(() => window.gxUserDataState === 'ready', null, { timeout: 120000 });
async function profile() {
  const p = await (await browser.newContext({ viewport: { width: 1024, height: 768 }, acceptDownloads: true })).newPage();
  p.on('pageerror', (e) => console.log('  [pageerror] ' + e.message));
  await p.goto(URL_, { waitUntil: 'load', timeout: 30000 });
  return p;
}
const put = (p, name, text) => p.evaluate(([n, t]) => { const FS = Module.FS, f = '/gxuser/' + n; FS.mkdirTree(f.slice(0, f.lastIndexOf('/'))); FS.writeFile(f, t); }, [name, text]);
const get = (p, name) => p.evaluate((n) => { try { return new TextDecoder().decode(Module.FS.readFile('/gxuser/' + n)); } catch { return null; } }, name);
const msg = (p, re) => p.waitForFunction((s) => new RegExp(s).test(document.getElementById('gxbackupmsg').textContent), re.source, { timeout: 30000 });

const A = await profile();
await mounted(A);
await put(A, 'Save/00000001.sav', 'mission four');
await put(A, 'Replays/best.rep', 'gg');
await A.click('#gxaboutbtn');
const [dl] = await Promise.all([A.waitForEvent('download'), A.click('#gxbackupsave')]);
assert.match(dl.suggestedFilename(), /^generalsx-saves-\d{4}-\d\d-\d\d\.zip$/);
await dl.saveAs(file);
await A.context().close();
console.log('  ok    downloaded ' + dl.suggestedFilename());

const B = await profile();
await mounted(B);
assert.equal(await get(B, 'Save/00000001.sav'), null, 'the second profile starts empty');
await put(B, 'Save/00000001.sav', 'older game');
await put(B, 'Save/mine.sav', 'only here');
await B.click('#gxaboutbtn');
writeFileSync(bad, 'not a zip');
await B.setInputFiles('#gxbackupfile', bad);
await msg(B, /not a backup file/);
assert.ok(await B.isHidden('#gxbackupgo'), 'a bad file offers nothing to restore');
await B.setInputFiles('#gxbackupfile', file);
await msg(B, /files in this backup; [1-9]\d* already exist here and will be replaced/);
assert.equal(await get(B, 'Save/00000001.sav'), 'older game', 'nothing is written before the player agrees');
await B.screenshot({ path: process.env.SHOT || '/dev/null', type: 'png' }).catch(() => {});
await Promise.all([B.waitForEvent('load', { timeout: 60000 }), B.click('#gxbackupgo')]);
await mounted(B);
assert.equal(await get(B, 'Save/00000001.sav'), 'mission four', 'the save is back after the reload');
assert.equal(await get(B, 'Replays/best.rep'), 'gg', 'so is the replay');
assert.equal(await get(B, 'Save/mine.sav'), 'only here', 'a file that is not in the backup is kept');
console.log('PASS: save-backup-e2e — download, restore in a clean browser, survives the reload');
await browser.close();
process.exit(0);
