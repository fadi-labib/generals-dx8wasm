// SPDX-License-Identifier: GPL-3.0-or-later
// Serve the wasm GeneralsX build for a REAL browser, with the COOP/COEP headers
// that SharedArrayBuffer (pthreads) requires. Open the printed URL in Chrome to
// see the menu. Run scripts/pack-assets.sh first to produce the asset bundle.
//   node scripts/serve-game.mjs   ->   http://127.0.0.1:8100
import { createServer } from 'node:http';
import { statSync, existsSync, createReadStream } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachLocalBroker } from '../web-mp/local-broker.mjs';
import { gameHtml, parseIceEnv } from '../web/game-html.mjs';
import { attachControlChannel } from '../tools/mcp-general/control-channel.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
// GX_BUILD_DIR points at a build tree root, so a Release build can be served without
// disturbing the Debug one: GX_BUILD_DIR=build/wasm-engine-release node scripts/serve-game.mjs
const bd = join(repo, process.env.GX_BUILD_DIR || join('build', 'wasm-engine'), 'GeneralsMD');
// Asset bundles (assets.{js,data}, cursors.{js,data}) are produced by pack-assets.sh into the
// default tree and are build-type independent — the same ~2 GB works for Debug and Release. So
// fall back to the default tree for anything the selected one lacks, rather than making you pack
// a second multi-GB copy (or hand-symlink it) just to serve a Release build.
const bdFallback = join(repo, 'build', 'wasm-engine', 'GeneralsMD');
// PORT: starting port (default 8100). HOST: bind address (default 127.0.0.1; use 0.0.0.0 to
// let other machines on your LAN reach it for cross-machine multiplayer). AUTO_PORT=1: if the
// port is busy, try the next one instead of failing (handy when a stale server is lingering).
const basePort = Number(process.env.PORT || 8100);
const host = process.env.HOST || '127.0.0.1';
const autoPort = /^(1|true|yes|on)$/i.test(process.env.AUTO_PORT || '');
const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
const MIME = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.data': 'application/octet-stream' };

if (!existsSync(join(bd, 'GeneralsXZH.js'))) { console.error('build not found - run scripts/build-engine.sh z_generals'); process.exit(1); }
if (!existsSync(join(bd, 'assets.js')) && !existsSync(join(bdFallback, 'assets.js')))
  console.warn('assets.js missing - run scripts/pack-assets.sh (menu needs game data)');

// Optional: launch straight into a skirmish instead of the menu.
//   MAP='Maps\Alpine Assault.map' node scripts/serve-game.mjs
// The map must be in the cached map list (e.g. Alpine Assault, Armored Fury).
// EXTRA passes extra engine flags (space-separated), e.g. EXTRA='-stress' to make
// the -file skirmish a Brutal-AI + big-cash battle (headless slowdown repro), or
// EXTRA='-aidifficulty hard' to pick the skirmish AI level (easy|medium|hard).
//
// EXTRA='-campaign' runs the map as a single-player MISSION (its own scripts, objectives
// and scripted opponents) instead of the synthetic 2-player skirmish:
//   MAP='maps\USA01.map' EXTRA='-campaign' node scripts/serve-game.mjs
// Either the short (maps\USA01.map) or long (maps\USA01\USA01.map) path works. If a map
// fails to resolve the game still starts, with a working HUD over an empty black world —
// the console prints a "[MAP] no objects in the world" error when that happens.
const extraArgs = process.env.EXTRA ? process.env.EXTRA.split(' ').filter(Boolean) : [];
const argList = process.env.MAP ? ['-file', process.env.MAP, ...extraArgs] : extraArgs;

// Page HTML comes from the shared module (web/game-html.mjs) so the dev server and the
// static-host export (scripts/build-static.mjs) never drift. Dev server: MP scripts under
// /mp/, its own on-origin MQTT relay, no COI service worker (it sends COOP/COEP itself).
// With -control or -bridge in EXTRA the engine runs the LLM-general bridge: load its control
// client (web-mp/control.js) and let its [BRIDGE] lines through the stderr filter. A plain launch
// gets neither, so a normal tab never opens a /control socket to a bridge that does not exist.
// TURN_URLS / TURN_USERNAME / TURN_CREDENTIAL / STUN_URLS: same ICE overrides as build-static.mjs.
let iceOpts;
try { iceOpts = parseIceEnv(process.env); } catch (e) { console.error(e.message); process.exit(1); }
const bridgeOn = argList.includes('-control') || argList.includes('-bridge');
const html = gameHtml({ arguments: argList, mpPrefix: '/mp/', localBroker: true, coiServiceWorker: false,
  logTags: bridgeOn ? ['BRIDGE'] : [], controlChannel: bridgeOn, ...iceOpts });

const server = createServer((q, s) => {
  const p = decodeURIComponent(q.url.split('?')[0]);
  s.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  s.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  if (p === '/') { s.writeHead(200, { 'Content-Type': 'text/html' }); s.end(html); return; }
  // MP bridge scripts live in the repo (web-mp/), not the build output dir.
  if (p.startsWith('/mp/')) {
    const mf = join(repo, 'web-mp', p.slice(4));
    let mst; try { mst = statSync(mf); } catch { s.writeHead(404).end(); return; }
    s.writeHead(200, { 'Content-Type': 'text/javascript', 'Content-Length': mst.size });
    createReadStream(mf).pipe(s); return;
  }
  // Page-side scripts that live in the repo (web/) rather than the engine build output.
  // user-data.js must be reachable here or the IDBFS mount never happens and saves/replays
  // silently fall back to RAM-only MEMFS.
  // This is an ALLOWLIST, so a new pre-engine script added to game-html.mjs must be added here too
  // or it 404s in the bundled build only -- the static build copies its own set and would look fine.
  // gl-backend.js was exactly that: present in dist/, missing here, and its absence is silent
  // (the page just never learns which graphics backend it got).
  // The game's own icon, from the GPL-3.0 engine tree. Browsers ask for /favicon.ico whether or
  // not the page links it, so serving it here also stops a 404 in every dev session's log.
  // Icons and the web manifest. The .ico and the 512px PNG come from the GPL-3.0 engine tree; the
  // manifest is ours. Same allowlist hazard as the scripts below -- these have to be served here as
  // well as copied by build-static.mjs, or they exist in dist/ and 404 in the bundled build.
  {
    const assets = {
      '/favicon.ico':          [join(repo, 'engine', 'GeneralsX', 'GeneralsMD', 'Code', 'Main', 'Generals.ico'), 'image/x-icon'],
      '/icon-512.png':         [join(repo, 'engine', 'GeneralsX', 'flatpak', 'generalsx-zh_icon_512.png'), 'image/png'],
      '/manifest.webmanifest': [join(repo, 'web', 'manifest.webmanifest'), 'application/manifest+json'],
    };
    if (assets[p]) {
      const [file, type] = assets[p];
      let ist; try { ist = statSync(file); } catch { s.writeHead(404).end(); return; }
      s.writeHead(200, { 'Content-Type': type, 'Content-Length': ist.size, 'Cache-Control': 'no-store' });
      createReadStream(file).pipe(s); return;
    }
  }
  if (p === '/user-data.js' || p === '/save-backup.js' || p === '/touch-controls.js' || p === '/telemetry.js' ||
      p === '/gl-backend.js' || p === '/platform-capture.js' || p === '/game-keys.js' || p === '/problem-report.js' ||
      p === '/opfs-io-worker.js' || p === '/byo-assets.js' || p === '/byo-groups.js' ||
      p === '/byo-manifest.js' || p === '/byo-handle.js' || p === '/byo-wizard.js' ||
      p === '/byo-wizard-steps.js') {
    const uf = join(repo, 'web', p.slice(1));
    let ust; try { ust = statSync(uf); } catch { s.writeHead(404).end(); return; }
    s.setHeader('Cache-Control', 'no-store');
    s.writeHead(200, { 'Content-Type': 'text/javascript', 'Content-Length': ust.size });
    createReadStream(uf).pipe(s); return;
  }
  let f = join(bd, p);
  let st; try { st = statSync(f); } catch { st = null; }
  if (!st && bd !== bdFallback) {           // asset bundles live in the default tree
    f = join(bdFallback, p);
    try { st = statSync(f); } catch { st = null; }
  }
  if (!st) { s.writeHead(404).end(); return; }
  const ext = f.slice(f.lastIndexOf('.'));
  // The engine build outputs (.js/.wasm) change on every rebuild — never cache them, or a
  // reload silently serves the stale build (this bit us: a new build looked "not applied"
  // until a hard refresh). The multi-GB asset bundle (.data) rarely changes, so let it cache.
  s.setHeader('Cache-Control', (ext === '.wasm' || ext === '.js') ? 'no-store' : 'public, max-age=31536000');
  s.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size });
  createReadStream(f).pipe(s);
});
// Private MQTT-over-WebSocket signaling relay on this same server (ws://host/mqtt).
const MQTT_PATH = '/mqtt', CONTROL_PATH = '/control';
attachLocalBroker(server, { path: MQTT_PATH, shared: true, log: (m) => console.log('[broker]', m) });
// LLM General control channel (ws://host/control): the game tab connects as the
// WS client (web-mp/control.js); this holds the server side so the MCP server
// (tools/mcp-general) can drive the game via control.send({op, args}). Only with
// -control/-bridge in EXTRA: without them the endpoint does not exist, so a plain
// dev server exposes exactly the one upgrade path (/mqtt) it did before the bridge.
export const control = bridgeOn ? attachControlChannel(server, { path: CONTROL_PATH }) : null;
// Each upgrade handler above ignores paths that are not its own so the others can claim
// them; this one closes whatever nobody claims, so a stray upgrade cannot hold a socket open.
const UPGRADE_PATHS = new Set(bridgeOn ? [MQTT_PATH, CONTROL_PATH] : [MQTT_PATH]);
server.on('upgrade', (req, sock) => {
  if (!UPGRADE_PATHS.has((req.url || '').split('?')[0])) sock.destroy();
});

// Listen with graceful port-in-use handling instead of a raw unhandled 'error' throw.
// One persistent 'listening' handler prints the ACTUAL bound port (each failed attempt used
// to leave a stale success callback that fired on the eventual bind — printing the wrong port).
const MAX_PORT_TRIES = 20;
server.on('listening', () => {
  console.log(`GeneralsX wasm: http://${displayHost}:${server.address().port}  (open in Chrome)`);
});
function tryListen(p, triesLeft) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      if (autoPort && triesLeft > 0) {
        console.warn(`port ${p} is in use — trying ${p + 1}…`);
        tryListen(p + 1, triesLeft - 1);
      } else {
        console.error(`\nPort ${p} is already in use (a server may still be running).`);
        console.error(`  • free it:        fuser -k ${p}/tcp     (or: kill the old node process)`);
        console.error(`  • use another:    PORT=${p + 1} node scripts/serve-game.mjs`);
        console.error(`  • auto-pick one:  AUTO_PORT=1 node scripts/serve-game.mjs\n`);
        process.exit(1);
      }
    } else {
      console.error('server error:', err.message);
      process.exit(1);
    }
  });
  server.listen(p, host);
}
tryListen(basePort, MAX_PORT_TRIES);
