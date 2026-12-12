// SPDX-License-Identifier: GPL-3.0-or-later
// Multiplayer trust: a room member can no longer speak as another player, take another player's
// slot, or redirect traffic with a forged introduction (docs/SECURITY-MP.md gaps 1-3).
//
// Transport only, like mp-mesh-n.mjs: no engine boot, gxNet/gxLobby driven directly. Each attack is
// paired with the legitimate action it imitates, so a check cannot pass by everything being broken:
//
//   1. spoofed srcIP  - a frame claiming another player's vip is dropped (host and direct channel),
//                       while the same frame with the sender's own vip is delivered
//   2. forged meet    - a signaling 'meet' naming an attacker id is ignored; the mesh still formed
//                       from the host channel's introductions
//   3. slot hijack    - a rejoin claiming a joiner's vip from another certificate, or the host's
//                       vip, gets a NEW vip; one presenting the victim's (public) fingerprint
//                       without its key never connects, and the victim keeps its slot throughout
//   4. real rejoin    - the holder, reloading the same tab (same persisted certificate), gets its
//                       own vip back on a new channel that replaced the old one
//   5. forged welcome - an attacker answers a joiner's join with a welcome AND a real WebRTC offer;
//                       a joiner holding the invite link's host fingerprint refuses it and commits
//                       to the real host
//   6. host code      - the same race against a joiner holding only the 10-character host code: it
//                       commits to the real host; a wrong code commits to nobody; names arrive as
//                       labels; an unverified join says so and shows the code to compare
//
// Usage: node web-runtime/mp-trust-test.mjs      (PORT defaults to 8134)
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENG = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8134);
const N = 3;
const PROBE_HANDLE = 777, PROBE_PORT = 9999;
const MESH_TIMEOUT = Number(process.env.MESH_TIMEOUT || 60000);

const srv = spawn('node', ['scripts/serve-game.mjs'], {
  cwd: ENG, env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore',
});
process.on('exit', () => { try { srv.kill('SIGKILL'); } catch {} });
await new Promise(r => setTimeout(r, 1500));

const args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
let browser;
for (const opts of [{}, { channel: 'chrome' }, { executablePath: '/usr/bin/google-chrome' }]) {
  try { browser = await chromium.launch({ headless: true, args, ...opts }); break; } catch {}
}
if (!browser) { console.error('FAIL: could not launch Chrome'); process.exit(1); }

const failures = [];
function check(ok, msg) {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`);
  if (!ok) failures.push(msg);
}
const ip = (v) => `${v >>> 24}.${(v >>> 16) & 255}.${(v >>> 8) & 255}.${v & 255}`;

async function open(ctx) {
  const p = await ctx.newPage();
  await p.addInitScript(() => { if (typeof window.HEAPU8 === 'undefined') window.HEAPU8 = new Uint8Array(64); });
  await p.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'load', timeout: 30000 });
  await p.waitForFunction(() => window.gxNet && window.gxLobby && window.gxGenRoomKey, null, { timeout: 30000 });
  await p.evaluate(({ h, port }) => window.gxNet.bind(h, 0, port), { h: PROBE_HANDLE, port: PROBE_PORT });
  return p;
}
async function newPeer() {
  const ctx = await browser.newContext({ viewport: { width: 640, height: 480 } });
  return { ctx, page: await open(ctx) };
}
const vipOf = (p) => p.evaluate(() => window.gxNet.myVip >>> 0);
const peerCount = (p) => p.evaluate(() => window.gxNet.peers.size);
const drain = (p) => p.evaluate(({ h }) => {
  const s = window.gxNet.sockets.get(h);
  if (!s) return [];
  const ips = s.queue.map(d => d.ip >>> 0);
  s.queue.length = 0;
  return ips;
}, { h: PROBE_HANDLE });
async function until(fn, ms, step = 1000) {
  for (let t = 0; t < ms; t += step) { if (await fn()) return true; await new Promise(r => setTimeout(r, step)); }
  return fn();
}
// Send a raw frame with an arbitrary header srcIP over the channel bound to `viaVip`.
const sendRaw = (p, viaVip, srcIP, dstIP) => p.evaluate(({ via, src, dst, port }) => {
  const peer = window.gxNet.peers.get(via >>> 0);
  if (!peer) return false;
  peer.send(window.gxNet._frame(src >>> 0, port, dst >>> 0, port, new Uint8Array(8)));
  return true;
}, { via: viaVip, src: srcIP, dst: dstIP, port: PROBE_PORT });

// ---- room ----
const H = await newPeer(), A = await newPeer(), B = await newPeer();
const key = await H.page.evaluate(async () => { const k = window.gxGenRoomKey(); await window.gxLobby.host(k, { name: 'Alice' }); return k; });
const hfp = await H.page.evaluate(() => window.gxLobby.myFp);
console.log(`host certificate ${hfp && hfp.slice(0, 23)}…`);
await A.page.evaluate(({ k, f }) => window.gxLobby.join(k, f), { k: key, f: hfp });
await B.page.evaluate(({ k, f }) => window.gxLobby.join(k, f), { k: key, f: hfp });
const formed = await until(async () =>
  (await peerCount(H.page)) === N - 1 && (await peerCount(A.page)) === N - 1 && (await peerCount(B.page)) === N - 1,
  MESH_TIMEOUT, 2000);
if (!formed) {
  console.error('MESH DID NOT FORM — signaling is flaky, re-run before treating this as a bug');
  await browser.close(); process.exit(2);
}
const [hv, av, bv] = [await vipOf(H.page), await vipOf(A.page), await vipOf(B.page)];
console.log(`room ${key}: host ${ip(hv)}, A ${ip(av)}, B ${ip(bv)}`);

console.log('\n0. full mesh formed with introductions on the host channel only');
check(true, 'every peer holds 2 channels (meet no longer rides signaling)');

console.log('\n1. spoofed source address');
for (const p of [H.page, A.page, B.page]) await drain(p);
await sendRaw(A.page, hv, av, hv);                      // honest: A as A, to the host
await sendRaw(A.page, hv, bv, hv);                      // spoof: A claims to be B, to the host
await sendRaw(A.page, bv, hv, bv);                      // spoof: A claims to be the host, direct to B
await sendRaw(A.page, bv, av, bv);                      // honest: A as A, direct to B
await H.page.waitForTimeout(1500);
const hostSaw = await drain(H.page), bSaw = await drain(B.page);
check(hostSaw.includes(av), 'host received A\'s honest frame');
check(!hostSaw.includes(bv), 'host dropped A\'s frame claiming to be B');
check(bSaw.includes(av), 'B received A\'s honest frame on the direct channel');
check(!bSaw.includes(hv), 'B dropped A\'s frame claiming to be the host');
check((await H.page.evaluate(() => window.gxNet.dropsSpoofed)) >= 1, 'host counted the spoof (dropsSpoofed)');
check((await B.page.evaluate(() => window.gxNet.dropsSpoofed)) >= 1, 'B counted the spoof (dropsSpoofed)');

console.log('\n2. forged introduction over signaling');
const bSig = await B.page.evaluate(() => window.gxLobby.sig.myId);
await A.page.evaluate(({ to }) => window.gxLobby.sig.sendTo(to, { t: 'meet', peers: [{ sig: 'attacker-sig', vip: 0x0a4d0063 }] }), { to: bSig });
await B.page.waitForTimeout(2000);
check(!(await B.page.evaluate(() => window.gxLobby.peersBySig.has('attacker-sig'))), 'B ignored a meet that came over signaling');
check(await peerCount(B.page) === N - 1, 'B\'s mesh is unchanged');

console.log('\n3. slot hijack');
const aSig = await A.page.evaluate(() => window.gxLobby.sig.myId);
const aFp = await A.page.evaluate(() => window.gxLobby.myFp);
const hostOwner = (v) => H.page.evaluate((v) => { const p = window.gxNet.peers.get(v >>> 0); return p ? p.rid : null; }, v);
check(await hostOwner(av) === aSig, 'the host routes A\'s vip to A\'s channel');
for (const [claim, fp, label] of [
  [av, null, 'A\'s vip from another certificate'],
  [hv, null, 'the host\'s vip'],
]) {
  const M = await newPeer();
  await M.page.evaluate(({ k, v }) => {
    sessionStorage.setItem('gx-mp-identity', JSON.stringify({ key: k, role: 'join', vip: v }));
    return window.gxLobby.join(k);
  }, { k: key, v: claim });
  const got = await until(async () => (await vipOf(M.page)) !== 0, 30000);
  const mv = await vipOf(M.page);
  check(got && mv !== claim && mv !== 0, `a rejoin claiming ${label} got a new vip (${ip(mv)}) instead`);
  check(await hostOwner(av) === aSig, 'A still owns its slot on the host');
  await M.ctx.close();
}
{
  // The strongest claim: A's real fingerprint (public: it is in every SDP A sends) without A's key.
  const M = await newPeer();
  await M.page.evaluate(({ k, v, f }) => {
    sessionStorage.setItem('gx-mp-identity', JSON.stringify({ key: k, role: 'join', vip: v }));
    window.gxLobby.identity = null;
    const realId = window.gxMpIdentity;
    window.gxMpIdentity = async () => { const id = await realId(); return { cert: id.cert, fp: f }; };
    return window.gxLobby.join(k);
  }, { k: key, v: av, f: aFp });
  await M.page.waitForTimeout(15000);
  check(await vipOf(M.page) === 0, 'a rejoin presenting A\'s fingerprint without A\'s key never got a vip');
  check(await hostOwner(av) === aSig, 'A was not unseated by the claim');
  const aOpen = await A.page.evaluate(() => { const p = window.gxNet.peers.get(window.gxVip(1)); return !!(p && p._open); });
  check(aOpen, 'A\'s channel to the host stayed open');
  await M.ctx.close();
}

console.log('\n4. legitimate rejoin (same tab, same certificate)');
await A.page.reload({ waitUntil: 'load' });
await A.page.waitForFunction(() => window.gxNet && window.gxLobby, null, { timeout: 30000 });
await A.page.evaluate(({ k, f }) => window.gxLobby.join(k, f), { k: key, f: hfp });
const back = await until(async () => (await vipOf(A.page)) === av, 30000);
check(back, `A reclaimed its own vip ${ip(av)} with its persisted certificate`);
const aSig2 = await A.page.evaluate(() => window.gxLobby.sig.myId);
const moved = await until(async () => (await hostOwner(av)) === aSig2, 20000);
check(moved, 'the host now routes A\'s vip to A\'s new channel (the old one was replaced)');

console.log('\n5. forged welcome against an invite-link joiner');
{
  const M = await newPeer();
  const realHostSig = await H.page.evaluate(() => window.gxLobby.sig.myId);
  await M.page.evaluate(async ({ k }) => {
    const sig = new GxSignaling();
    await sig.init(k, (m) => {
      const p = window.__evil;
      if (p && m._from === p.rid && (m.t === 'answer' || m.t === 'ice')) p.signal(m);
    });
    // Answer every join first with a welcome of our own, then dial the joiner as its "host".
    sig.mqtt.subscribe(`p2pt/${k}/req`, (t, m) => {
      if (!m || m.t !== 'join' || m._from === sig.myId) return;
      sig.sendTo(m._from, { t: 'welcome', vip: 0x0a4d0063, hostId: sig.myId });
      // And one forged in the REAL host's name (_from is just a field), carrying our address: if a
      // welcome's vip were believed, this would plant it on the real host's candidate channel.
      sig.mqtt.publish(`p2pt/${k}/to/${m._from}`, { t: 'welcome', vip: 0x0a4d0063, hostId: hs, _from: hs });
      const p = new GxRtcPeer(sig, m._from, true, { ordered: false, maxPacketLifeTime: 150 });
      window.__evil = p;
      // Speak the protocol too: once our channel opens, assign the joiner our address over it,
      // resending like the real host does. Only the certificate check stops this.
      p.onOpen = () => { let n = 0; const t = setInterval(() => {
        if (++n > 40) return clearInterval(t);
        p.send({ t: 'assign', vip: 0x0a4d0063, seq: 900000 + n });
      }, 250); };
      p.start();
    });
    window.__evilSig = sig.myId;
  }, { k: key });
  await M.page.waitForTimeout(1500);
  // Hold the real host back 5 s so the attacker is guaranteed to reach C first. Without that this
  // section is a race the host usually wins, and it would pass even with the fingerprint check
  // removed (it did, the first time this test was mutation-checked).
  await H.page.evaluate(() => {
    const orig = window.gxLobby._onJoin.bind(window.gxLobby);
    window.gxLobby._onJoin = (...a) => setTimeout(() => orig(...a), 5000);
    window.__restoreJoin = () => { window.gxLobby._onJoin = orig; };
  });
  const C = await newPeer();
  await C.page.evaluate(({ k, f }) => window.gxLobby.join(k, f), { k: key, f: hfp });
  const joined = await until(async () => (await vipOf(C.page)) !== 0, 40000);
  const evilSig = await M.page.evaluate(() => window.__evilSig);
  const hSig = await H.page.evaluate(() => window.gxLobby.sig.myId);
  const cHost = await C.page.evaluate(() => window.gxLobby.hostSig);
  check(joined && cHost === hSig, 'C committed to the real host');
  check((await vipOf(C.page)) !== 0x0a4d0063, 'C did not take the attacker\'s vip, even from a welcome forged in the host\'s name');
  const cVip = await vipOf(C.page);
  const hostSaysC = await H.page.evaluate((s) => { const e = window.gxLobby.peersBySig.get(s); return e ? e.vip >>> 0 : 0; },
    await C.page.evaluate(() => window.gxLobby.sig.myId));
  check(cVip !== 0 && cVip === hostSaysC, `C's vip ${ip(cVip)} is the one the host assigned over the verified channel`);
  const evilOpen = await M.page.evaluate(() => !!(window.__evil && window.__evil._open));
  check(!evilOpen, 'the attacker\'s channel to C never opened');
  check(cHost !== evilSig, 'C never treated the attacker as its host');
  await H.page.evaluate(() => window.__restoreJoin());
  await C.ctx.close(); await M.ctx.close();
}

console.log('\n6. host code, names, and the unverified path');
{
  const hostCode = await H.page.evaluate(() => window.gxLobby.hostCode);
  check(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(hostCode || ''), `the host has a 10-character code (${hostCode})`);
  const parsed = await H.page.evaluate(({ k, c, f }) => [
    window.gxParseJoinInput(k), window.gxParseJoinInput(k + ' ' + c), window.gxParseJoinInput(c.toLowerCase() + ' / ' + k.toLowerCase()),
    window.gxParseJoinInput('https://example.test/GeneralsMD/?room=' + k + '&hfp=' + f.replace(/:/g, '')),
  ], { k: key, c: hostCode, f: hfp });
  check(parsed[0].room === key && !parsed[0].code, 'parser: a bare room key');
  check(parsed[1].room === key && parsed[1].code === hostCode, 'parser: room key + host code');
  check(parsed[2].room === key && parsed[2].code === hostCode, 'parser: code first, lower case, any separator');
  check(parsed[3].room === key && parsed[3].hfp === hfp, 'parser: a pasted invite link');

  // The forged-host race again, against a joiner that has only the code.
  const realHostSig = await H.page.evaluate(() => window.gxLobby.sig.myId);
  const M = await newPeer();
  await M.page.evaluate(async ({ k }) => {
    const sig = new GxSignaling();
    await sig.init(k, (m) => { const p = window.__evil; if (p && m._from === p.rid && (m.t === 'answer' || m.t === 'ice')) p.signal(m); });
    sig.mqtt.subscribe(`p2pt/${k}/req`, (t, m) => {
      if (!m || m.t !== 'join' || m._from === sig.myId) return;
      // A welcome under the forger's OWN id: a self-consistent rival host whose channel really
      // opens, so only the code check stands between it and the joiner. (Sent in the real host's
      // name instead, the joiner's candidate would point at the real host and the forger's offer
      // would never match it -- a race the forger cannot win, which tests nothing about the code.)
      sig.mqtt.publish(`p2pt/${k}/to/${m._from}`, { t: 'welcome', hostId: sig.myId, _from: sig.myId });
      const p = new GxRtcPeer(sig, m._from, true, { ordered: false, maxPacketLifeTime: 150 });
      window.__evil = p;
      p.onOpen = () => { let n = 0; const t = setInterval(() => { if (++n > 40) return clearInterval(t); p.send({ t: 'assign', vip: 0x0a4d0063, seq: 900000 + n, name: 'Alice' }); }, 250); };
      p.start();
    });
  }, { k: key });
  await M.page.waitForTimeout(1500);
  await H.page.evaluate(() => {
    const orig = window.gxLobby._onJoin.bind(window.gxLobby);
    window.gxLobby._onJoin = (...a) => setTimeout(() => orig(...a), 5000);
    window.__restoreJoin = () => { window.gxLobby._onJoin = orig; };
  });
  const D = await newPeer();
  await D.page.evaluate(({ k, c }) => window.gxLobby.join(k, { code: c }, { name: 'Bob' }), { k: key, c: hostCode });
  const dJoined = await until(async () => (await vipOf(D.page)) !== 0, 40000);
  const dState = await D.page.evaluate(() => ({ host: window.gxLobby.hostSig, by: window.gxLobby.hostVerifiedBy, name: window.gxLobby.hostName, vip: window.gxNet.myVip >>> 0 }));
  check(dJoined && dState.host === realHostSig && dState.vip !== 0x0a4d0063, 'a code-only joiner committed to the real host despite the forged host');
  check(dState.by === 'code', `it reports the host as verified by the code (${dState.by})`);
  check(dState.name === 'Alice', `it shows the host's name (${dState.name})`);
  const bobSeen = await until(async () => H.page.evaluate(() => [...window.gxLobby.names.values()].includes('Bob')), 10000);
  check(bobSeen, 'the host shows the joiner\'s name');
  await H.page.evaluate(() => window.__restoreJoin());
  await D.ctx.close(); await M.ctx.close();

  // A wrong code must commit to nobody, even with the real host answering.
  const W = await newPeer();
  const wrong = hostCode.replace(/^./, (ch) => (ch === 'A' ? 'B' : 'A'));
  await W.page.evaluate(({ k, c }) => window.gxLobby.join(k, { code: c }), { k: key, c: wrong });
  await W.page.waitForTimeout(15000);
  check((await vipOf(W.page)) === 0 && !(await W.page.evaluate(() => window.gxLobby.hostSig)), 'a joiner with a wrong code connected to no host');
  await W.ctx.close();

  // A link fingerprint and a typed code that name different hosts: refused, not silently resolved.
  const X = await newPeer();
  const xErr = await X.page.evaluate(({ k, f, c }) => window.gxLobby.join(k, { hfp: f, code: c }).then(() => null, (e) => e.message), { k: key, f: hfp, c: wrong });
  check(!!xErr && /different hosts/.test(xErr), `a link and a code that disagree are refused (${xErr && xErr.slice(0, 60)})`);
  await X.ctx.close();

  // No link, no code: still joins, says so, and shows the code to compare out of band.
  const U = await newPeer();
  await U.page.evaluate((k) => window.gxLobby.join(k), key);
  const uJoined = await until(async () => (await vipOf(U.page)) !== 0, 40000);
  const uState = await U.page.evaluate(() => ({ by: window.gxLobby.hostVerifiedBy, code: window.gxLobby.hostCode }));
  check(uJoined && uState.by === null && uState.code === hostCode, `an unverified join is labelled unverified and shows the real host code (${uState.code})`);
  await U.ctx.close();
}

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: mp-trust — ${failures.length} failing check(s)`);
if (failures.length) failures.forEach(f => console.log(`  - ${f}`));
await browser.close();
process.exit(failures.length ? 1 : 0);
