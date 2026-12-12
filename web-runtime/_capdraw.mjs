// SPDX-License-Identifier: GPL-3.0-or-later
// Real-GPU headless. Capture GXDRAW draw-state diag lines from page load, after the
// game reaches in-game render. Move the mouse so the software cursor draws.
import { chromium } from 'playwright';
const args = ['--use-gl=angle','--use-angle=gl','--ignore-gpu-blocklist','--enable-gpu'];
const b = await chromium.launch({ headless:true, args, executablePath:'/usr/bin/google-chrome' });
const p = await (await b.newContext({ viewport:{width:1200,height:800} })).newPage();
const draws = [];
p.on('console', m => { const t = m.text(); if (t.startsWith('GXDRAW')) draws.push(t); });
await p.goto('http://127.0.0.1:8100/', { waitUntil:'load', timeout:30000 });
await p.waitForTimeout(72000);
for (const [x,y] of [[600,400],[500,300],[700,450],[600,400]]) { await p.mouse.move(x,y); await p.waitForTimeout(500); }
await p.waitForTimeout(4000);
await p.screenshot({ path: '/tmp/capdraw.png' });
console.log('=== GXDRAW lines (' + draws.length + ') ===');
console.log(draws.join('\n'));
await b.close();
