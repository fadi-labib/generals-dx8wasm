// SPDX-License-Identifier: GPL-3.0-or-later
// Real-GPU headless. Capture the FULL console from page load, let the unattended
// -file skirmish run until it crashes to black, and dump every error chronologically
// so the FIRST fatal error (the primary crash) is visible before the proxy_async cascade.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
const OUT = process.env.OUT || '/tmp/capc'; mkdirSync(OUT, { recursive: true });
const args = ['--use-gl=angle','--use-angle=gl','--ignore-gpu-blocklist','--enable-gpu'];
const b = await chromium.launch({ headless:true, args, executablePath:'/usr/bin/google-chrome' });
const page = await (await b.newContext({ viewport:{width:1491,height:824} })).newPage();
const log = [];
const stamp = () => `+${Math.round(page.__t? (Date.now()-page.__t)/1000: 0)}s`;
page.__t = Date.now();
page.on('console', m => log.push(`[${stamp()}][${m.type()}] ${m.text().slice(0,300)}`));
page.on('pageerror', e => log.push(`[${stamp()}][PAGEERROR] ${String(e.message).slice(0,400)}`));
await page.goto('http://127.0.0.1:8100/', { waitUntil:'load', timeout:30000 });
const wait = (ms)=>page.waitForTimeout(ms);
// Poll for the first fatal error; snapshot at intervals up to ~200s.
for (const t of [60,120,160,190]) {
  await wait((t - Math.round((Date.now()-page.__t)/1000))*1000).catch(()=>{});
  await page.screenshot({path:`${OUT}/t${t}.png`}).catch(()=>{});
  log.push(`--- screenshot t${t} ---`);
}
writeFileSync(`${OUT}/console.log`, log.join('\n'));
// Print just the error/abort/pageerror lines + the first 3 fatal
const fatal = log.filter(l=>/error|abort|Aborted|unreachable|PAGEERROR|assert|exception|OOM|memory/i.test(l));
console.log('=== FIRST 12 error-ish lines (chronological) ===');
console.log(fatal.slice(0,12).join('\n'));
console.log(`\n(full log -> ${OUT}/console.log, ${log.length} lines)`);
await b.close();
