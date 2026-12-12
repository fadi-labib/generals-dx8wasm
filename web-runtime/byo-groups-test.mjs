// SPDX-License-Identifier: GPL-3.0-or-later
// Unit test for web/byo-groups.js — the group/preset model. No engine, no game data:
// the file is loaded into a blank page and exercised through window.GXByoGroups.
//
// Usage: node web-runtime/byo-groups-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8171);
const src = readFileSync(join(repo, 'web', 'byo-groups.js'), 'utf8');

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><script>${src}</script>`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const r = await page.evaluate(() => {
  const G = window.GXByoGroups;
  const names = sel => G.archivesFor(sel).map(a => a.name);
  return {
    hasApi: !!(G && G.GROUPS && G.PRESETS && G.archivesFor && G.groupOf),
    coreRequired: G.GROUPS.core.required === true,
    speechOptional: G.GROUPS.speech.required === false,
    skirmish: names(G.PRESETS.skirmish),
    full: names(G.PRESETS.full),
    dupes: (() => { const n = names(G.PRESETS.full); return n.length !== new Set(n).size; })(),
    groupOfIni: G.groupOf('INIZH.big'),
    groupOfSpeech: G.groupOf('SpeechEnglishZH.big'),
    groupOfJunk: G.groupOf('nope.big'),
  };
});

check(r.hasApi, 'exposes GROUPS, PRESETS, archivesFor, groupOf');
check(r.coreRequired, 'core is a required group');
check(r.speechOptional, 'speech is an optional group');
check(!r.dupes, 'archivesFor returns no duplicate names');
check(r.groupOfIni === 'core', 'INIZH.big belongs to core');
check(r.groupOfSpeech === 'speech', 'SpeechEnglishZH.big belongs to speech');
check(r.groupOfJunk === null, 'an unknown archive has no group');
check(r.skirmish.includes('INIZH.big') && r.skirmish.includes('MapsZH.big'),
  'skirmish preset includes the required archives');
check(!r.skirmish.some(n => /^Speech/i.test(n)), 'skirmish preset excludes speech');
check(r.full.some(n => /^Speech/i.test(n)), 'full preset includes speech');
check(r.full.length > r.skirmish.length, 'full is a superset of skirmish');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo-groups — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
