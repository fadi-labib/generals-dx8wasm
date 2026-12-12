// SPDX-License-Identifier: GPL-3.0-or-later
// Real-GPU headless capture of the SHELL MENU (menu-mode server, no MAP). Verifies the
// shell-map backdrop fix: a 3D scene should render behind the menu instead of black.
// Two shots ~8s apart confirm it's animating (shell map running) and not hung.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
const OUT = process.env.OUT || '/tmp/capm'; mkdirSync(OUT, { recursive: true });
const PORT = Number(process.env.PORT || 8102);
const args = ['--use-gl=angle','--use-angle=gl','--ignore-gpu-blocklist','--enable-gpu'];
const b = await chromium.launch({ headless:true, args, executablePath:'/usr/bin/google-chrome' });
const ctx = await b.newContext({ viewport:{width:1491,height:824}, deviceScaleFactor:1 });
const page = await ctx.newPage();
const logs = [];
page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`));
const wait = (ms)=>page.waitForTimeout(ms);
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil:'load', timeout:30000 });
console.log('booting menu...');
await wait(50000); await page.screenshot({path:`${OUT}/menu-a.png`});
await wait(8000);  await page.screenshot({path:`${OUT}/menu-b.png`});
console.log('=== console tail (shellmap-related) ===');
console.log(logs.filter(l=>/shell|ShellMap|map|backdrop|hang|abort/i.test(l)).slice(-15).join('\n') || '(no shellmap logs)');
await b.close(); console.log(`shots -> ${OUT}`);
