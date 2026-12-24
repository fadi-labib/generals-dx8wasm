// SPDX-License-Identifier: GPL-3.0-or-later
// web/game-html.mjs: the page carries what a GPL deployment must and what a player wants to find.
//   * an About panel reachable from the game page: who built this ("GeneralsX built for Web",
//     fadilabib.com), the licence (GPL-3.0) with links to the THREE source repos the served wasm is
//     built from (the served binary is conveyed object code; GPLv3 §6 wants the corresponding source
//     reachable), the EA line (§7: no affiliation implied, modified version marked as such, assets not
//     distributed), and a build stamp so a bug report can say which build it saw;
//   * a tab title that names the game ("Zero Hour in the browser", matching the PWA manifest).
// Pure node: renders the template and asserts on the string. Usage: node web-runtime/about-panel-test.mjs
import assert from 'node:assert/strict';
import { gameHtml } from '../web/game-html.mjs';

const build = { game: 'abc1234', engine: 'def5678', sdk: '0123abc', date: '2026-09-03' };
const html = gameHtml({ arguments: [], mpPrefix: 'mp/', localBroker: false, coiServiceWorker: true, build });

assert.match(html, /<title>GeneralsX - Zero Hour in the browser<\/title>/, 'tab title names the game');
assert.match(html, /id=gxabout\b/, 'the About panel exists');
assert.match(html, /id=gxaboutbtn\b/, 'the About button exists');
assert.match(html, /GeneralsX built for Web/, 'says what it is');
assert.match(html, /fadilabib\.com/, 'says who built it');
assert.match(html, /GPL-3\.0/, 'names the licence');
for (const repo of ['github.com/fadi-labib/generals-dx8wasm', 'github.com/fadi-labib/GeneralsX', 'github.com/fadi-labib/dx8wasm']) {
  assert.ok(html.includes(repo), `links the source repo ${repo}`);
}
assert.match(html, /not affiliated with/i, 'the EA non-affiliation line');
assert.match(html, /modified version/i, 'marks itself as a modified version (EA §7)');
assert.match(html, /abc1234/, 'build stamp: game repo');
assert.match(html, /def5678/, 'build stamp: engine');
assert.match(html, /0123abc/, 'build stamp: sdk');
assert.match(html, /2026-09-03/, 'build stamp: date');
// Without a build stamp the panel must still render (dev server), just without the stamp line.
const dev = gameHtml({ arguments: [], mpPrefix: '/mp/', localBroker: true, coiServiceWorker: false });
assert.match(dev, /id=gxabout\b/, 'About panel renders without a build stamp');
const devAbout = dev.slice(dev.indexOf('<div id=gxabout'), dev.indexOf('<div id=mpbar'));
assert.doesNotMatch(devAbout, /Build <code>/, 'no stamp row when no stamp was given');
assert.doesNotMatch(devAbout, /undefined|\bnull\b/, 'no "undefined"/"null" leaks into the About panel when the stamp is absent');
// BYO builds: the About panel is the in-game entry to the Manage screen (OPEN-ITEMS §4); it calls
// GXByo.openManage and reloads only when the stored files changed. A bundled build has no such row.
const byo = gameHtml({ arguments: [], mpPrefix: 'mp/', localBroker: false, coiServiceWorker: true, byoAssets: true, build });
const byoAbout = byo.slice(byo.indexOf('<div id=gxabout'), byo.indexOf('<div id=mpbar'));
assert.match(byoAbout, /id=gxmanage\b/, 'BYO: the About panel offers Manage game data');
assert.match(byo, /GXByo\.openManage\(\)/, 'BYO: the Manage button opens the Manage screen');
assert.match(byo, /r\.action === 'installed' \|\| r\.action === 'deleted'\)\) location\.reload\(\)/,
  'BYO: reloads only after the stored files changed');
assert.doesNotMatch(html.slice(html.indexOf('<div id=gxabout'), html.indexOf('<div id=mpbar')), /id=gxmanage/,
  'bundled build: no Manage row (there is no stored game data to manage)');
// "Report a problem" (web/problem-report.js; behaviour in problem-report-test.mjs): a button in the
// About panel next to the plain "Report a bug" link, the script loaded in the head before any other
// script so its error hooks see everything, and the build stamp handed to it as window.__gxBuild.
const about = html.slice(html.indexOf('<div id=gxabout'), html.indexOf('<div id=mpbar'));
assert.match(about, /<button id=gxreportbtn\b[^>]*>Report a problem/, 'About: Report a problem button');
assert.match(about, /issues\/new\/choose[^>]*>Report a bug</, 'About: the Report a bug link stays');
assert.match(html, /window\.gxProblem\.openDialog\(\)/, 'the button opens the report dialog');
assert.ok(html.indexOf('<script src="problem-report.js">') > 0 && html.indexOf('<script src="problem-report.js">') < html.indexOf('<script>\n// Browser autoplay'),
  'problem-report.js loads before the page\'s other scripts');
assert.match(html, /window\.__gxBuild=\{"game":"abc1234","engine":"def5678","sdk":"0123abc","date":"2026-09-03"\};/, 'build stamp for the report');
assert.match(dev, /window\.__gxBuild=null;/, 'no stamp on the dev server: null, not undefined');
// Saves download / restore (web/save-backup.js; behaviour in save-backup-test.mjs), in every build.
for (const [h, n] of [[html, 'bundled'], [dev, 'dev'], [byo, 'BYO']]) {
  assert.match(h, /id=gxbackupsave\b/, n + ': Download my saves');
  assert.match(h, /id=gxbackuprestore\b/, n + ': Restore a backup');
  assert.match(h, /<script src="save-backup\.js">/, n + ': its script is loaded');
}
console.log('ok — about panel + title + build stamp + BYO Manage entry + Report a problem');
