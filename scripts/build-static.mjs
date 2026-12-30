// SPDX-License-Identifier: GPL-3.0-or-later
// Emit a self-contained static site (dist/) that runs GeneralsX wasm on ANY static host
// (GitHub Pages, itch.io, object storage) — no server code required. A bundled COI service
// worker injects the COOP/COEP headers that pthreads/SharedArrayBuffer need, so the game
// works even on hosts that can't set response headers. The dev server's on-origin MQTT relay
// isn't available on a static host, so multiplayer signaling falls back to the public brokers
// unless you pass BROKER= (see below) to point it at one you run.
//
//   node scripts/build-static.mjs               -> dist/GeneralsMD/ (assets.data SYMLINKED — local testing only)
//   COPY_ASSETS=1 node scripts/build-static.mjs -> dist/ deployable as-is (copies the multi-GB bundle)
//   BYO=1 node scripts/build-static.mjs         -> ships no game data; players import their own install
//   BROKER=wss://host/mqtt [BROKER_ONLY=1]      -> MP signaling through a broker you run
//   TURN_URLS=turn:h:3478,turns:h:5349 TURN_USERNAME=u TURN_CREDENTIAL=c [STUN_URLS=stun:h:3478]
//                                               -> MP relay through a TURN server you run (replaces the shared public one)
//   DATASET_RELAY_URL=https://relay.example/   -> compile in the anonymous field data (on by default, notice +
//                                               per-stream opt-out in the About panel; uploads to that relay; relay/README.md).
//                                               Unset (the default): the feature is not in the site at all.
//   DIST_DIR=/tmp/somewhere                     -> write the site there instead of dist/ (tests)
//   npx serve dist  (or any static server)      -> open /GeneralsMD/
//
// BYO=1 is the preferred deployment: licensing-safe and it removes the multi-GB download.
import { writeFileSync, mkdirSync, copyFileSync, existsSync, symlinkSync, rmSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { gameHtml, parseIceEnv, socialMeta, SITE_URL } from '../web/game-html.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
// Build stamp for the page's About panel: the three repos the served wasm is built from, plus the
// date. Best effort -- a missing sibling checkout (the SDK lives beside this repo) stamps '?', it
// never fails the build.
const shortHash = (dir) => { try { return execSync('git rev-parse --short HEAD', { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return '?'; } };
const buildStamp = {
  game: shortHash(repo),
  engine: shortHash(join(repo, 'engine', 'GeneralsX')),
  sdk: shortHash(join(repo, '..', 'dx8wasm')),
  date: new Date().toISOString().slice(0, 10),
};
// GX_BUILD_DIR selects the build tree. A real deployment wants a RELEASE tree: a Debug wasm is
// roughly an order of magnitude larger, and with BYO-assets removing the game data it is now the
// dominant part of the download.
//   BUILD_TYPE=Release scripts/build-engine.sh z_generals
//   GX_BUILD_DIR=build/wasm-engine-release BYO=1 node scripts/build-static.mjs
const bd = join(repo, process.env.GX_BUILD_DIR || join('build', 'wasm-engine'), 'GeneralsMD');
// DIST_DIR (tests): only the two things this script writes there are replaced, never the folder.
const distRoot = process.env.DIST_DIR ? resolve(repo, process.env.DIST_DIR) : join(repo, 'dist');
const out = join(distRoot, 'GeneralsMD');
// Asset bundles are build-type independent and are packed into the default tree, so resolve them
// there when the selected tree lacks them — no second multi-GB copy needed for a Release build.
const bdFallback = join(repo, 'build', 'wasm-engine', 'GeneralsMD');
const asset = (f) => (existsSync(join(bd, f)) ? join(bd, f) : join(bdFallback, f));

if (!existsSync(join(bd, 'GeneralsXZH.js'))) {
  console.error('build not found - run scripts/build-engine.sh z_generals first'); process.exit(1);
}

// BYO=1 emits a bring-your-own-assets build: it ships NO game data (licensing-safe) and the
// player supplies their own install once via a first-run folder picker (web/byo-assets.js,
// stored in OPFS). Default: bundle the packed assets (assets.js + assets.data) as usual.
const byo = !!process.env.BYO;

// SKIRMISH_ONLY=1 bakes the lean variant into the page: skirmish is the whole game. Campaign,
// Generals Challenge, Load Game and Replays are hidden and cinematics are forced off, leaving
// Skirmish, Multiplayer (LAN), Options, Credits and Exit. Nothing a player can click leads
// somewhere unfinished. See parseSkirmishOnly in CommandLine.cpp for what each part covers.
//   SKIRMISH_ONLY=1 GX_BUILD_DIR=build/wasm-engine-release BYO=1 node scripts/build-static.mjs
const engineArgs = process.env.SKIRMISH_ONLY ? ['-skirmishonly'] : [];
if (engineArgs.length) console.log(`engine args: ${engineArgs.join(' ')}`);

if (process.env.DIST_DIR) { rmSync(out, { recursive: true, force: true }); rmSync(join(distRoot, 'index.html'), { force: true }); }
else rmSync(distRoot, { recursive: true, force: true });
mkdirSync(join(out, 'mp'), { recursive: true });

// BROKER=wss://your-host/mqtt points multiplayer signaling at a broker YOU run
// (web-mp/broker-server.mjs) instead of the three free public MQTT brokers in
// web-mp/signaling.js — which are shared, rate-limited, best-effort, and a dependency you do not
// control. Without it a static export has no relay of its own and falls back to those.
//   BROKER=wss://mp.example.com/mqtt BYO=1 node scripts/build-static.mjs
// BROKER_ONLY=1 additionally REMOVES the public fallbacks, so nothing you do not control is ever
// contacted — at the cost of no backup if your broker is down. Choose deliberately.
const brokerUrl = process.env.BROKER || '';
const brokerOnly = !!process.env.BROKER_ONLY;
if (brokerUrl) {
  console.log(`signaling broker: ${brokerUrl}${brokerOnly ? ' (ONLY — public fallbacks removed)' : ' (preferred; public brokers kept as fallback)'}`);
  // A ws:// broker is unreachable from an https:// page: browsers block mixed content, and a
  // static deployment is almost always https. Warn rather than fail — local testing is ws://.
  if (brokerUrl.startsWith('ws://'))
    console.warn('  !  ws:// broker — an https page cannot connect to it (mixed content). Use wss:// in production.');
} else if (brokerOnly) {
  console.error('BROKER_ONLY=1 without BROKER would leave the page with no broker at all'); process.exit(1);
} else {
  console.warn('no BROKER set — MP signaling will use the free PUBLIC brokers (shared, rate-limited).');
  console.warn('  fine for testing; for a public launch run your own.');
  console.warn('  run your own: node web-mp/broker-server.mjs, then BROKER=wss://…/mqtt when building.');
}

// ICE servers. By default the page uses public STUN plus the SHARED free "Open Relay" TURN with
// PUBLIC credentials (web-mp/signaling.js): fine to try things, but best effort, shared by everyone
// who uses it, and a dependency you do not control. TURN_URLS (+ TURN_USERNAME, TURN_CREDENTIAL)
// bakes your own relay in INSTEAD of it; STUN_URLS replaces the public STUN list.
//   TURN_URLS=turn:turn.example.com:3478,turns:turn.example.com:5349 TURN_USERNAME=u TURN_CREDENTIAL=c
// SECURITY: these values are written into the page's JavaScript, so every visitor can read the
// credential and use your relay with it (bandwidth abuse, relaying other traffic). A static
// credential suits a private group or a trial. For a public launch, mint short-lived credentials
// per visitor from your TURN provider's API (not implemented here).
let ice;
try { ice = parseIceEnv(process.env); } catch (e) { console.error(e.message); process.exit(1); }
const usingOwnTurn = ice.turnUrls.length > 0;
if (usingOwnTurn) {
  console.log(`TURN: ${ice.turnUrls.join(', ')} (the shared public Open Relay is NOT included)`);
  console.warn('  !  the TURN username/credential is baked into the page JS: anyone can read and reuse it.');
  console.warn('  !  fine for a private group; for a public launch use short-lived credentials from your TURN provider.');
} else {
  console.warn('no TURN_URLS set — MP relay will use the SHARED public Open Relay TURN (public credentials, best effort).');
  console.warn('  fine for testing; for a public launch run your own (coturn or a provider) and set');
  console.warn('  TURN_URLS=turn:…  TURN_USERNAME=…  TURN_CREDENTIAL=… when building.');
}
if (ice.stunUrls.length) console.log(`STUN: ${ice.stunUrls.join(', ')} (replaces the default public STUN servers)`);
if (brokerUrl && !brokerOnly)
  console.warn('  note: BROKER without BROKER_ONLY keeps the public MQTT brokers as fallback (third parties see room keys).');

// Anonymous field data (docs/PRIVACY.md, docs/DATASET.md "Field collection", relay/README.md).
// THE KILL SWITCH: without DATASET_RELAY_URL nothing of it reaches the site -- no notice, no data row in the
// About panel, no dataset*.js files, no upload code. dataset-killswitch-test.mjs checks both ways.
const datasetRelayUrl = (process.env.DATASET_RELAY_URL || '').trim().replace(/\/+$/, '');
if (datasetRelayUrl) {
  let u;
  try { u = new URL(datasetRelayUrl); } catch { console.error(`DATASET_RELAY_URL is not a URL: ${datasetRelayUrl}`); process.exit(1); }
  const local = u.protocol === 'http:' && /^(127\.0\.0\.1|localhost)$/.test(u.hostname);
  if (!(u.protocol === 'https:' || local) || u.search || u.hash || u.username) {
    console.error('DATASET_RELAY_URL must be https://host[/path] (http:// only for a local test relay), no query or credentials');
    process.exit(1);
  }
  console.log(`gameplay dataset: COMPILED IN, uploads go to ${datasetRelayUrl}`);
} else {
  console.log('gameplay dataset: not compiled in (set DATASET_RELAY_URL to compile it in)');
}

// Per-stream build ceiling: DATASET_STREAMS="errors=on,watchdog=on,replays=optin,result=on:0.5"
// (name=off|optin|on[:sample]). The remote config and the player can only lower it. A typo fails
// the build rather than silently collecting more or less than intended.
const STREAM_NAMES = ['errors', 'watchdog', 'replays', 'result'];
const datasetCeiling = { streams: {} };
for (const n of STREAM_NAMES) datasetCeiling.streams[n] = { mode: 'on', sample: 1 };
if (datasetRelayUrl && (process.env.DATASET_STREAMS || '').trim()) {
  for (const part of process.env.DATASET_STREAMS.split(',')) {
    const m = /^\s*([a-z]+)\s*=\s*(off|optin|on)(?::(\d*\.?\d+))?\s*$/.exec(part);
    const sample = m && m[3] !== undefined ? Number(m[3]) : 1;
    if (!m || !STREAM_NAMES.includes(m[1]) || !(sample >= 0 && sample <= 1)) {
      console.error(`DATASET_STREAMS: bad entry ${JSON.stringify(part)}; expected name=off|optin|on[:sample 0..1] with name in ${STREAM_NAMES.join('|')}`);
      process.exit(1);
    }
    datasetCeiling.streams[m[1]] = { mode: m[2], sample };
  }
  console.log('gameplay dataset ceiling: ' + STREAM_NAMES.map((n) => `${n}=${datasetCeiling.streams[n].mode}:${datasetCeiling.streams[n].sample}`).join(' '));
}

// Static page: MP scripts under a copied mp/ dir, COI service worker, broker per the above.
writeFileSync(join(out, 'index.html'),
  gameHtml({ arguments: engineArgs, preloadSides: true, mpPrefix: 'mp/', localBroker: false, coiServiceWorker: true,
    byoAssets: byo, brokerUrl, brokerOnly, build: buildStamp, datasetRelayUrl, datasetCeiling, ...ice }));
console.log(`  build stamp: game ${buildStamp.game}, engine ${buildStamp.engine}, dx8wasm ${buildStamp.sdk}, ${buildStamp.date}`);

// Root redirect: the game lives at /GeneralsMD/, and the deployment's ROOT URL is the first
// thing a person types — it 404'd live on generals.fadilabib.com before this existed. A meta
// refresh (not vercel.json or host config) keeps it host-agnostic, and the RELATIVE target
// keeps it correct if dist/ is ever served under a path prefix.
// It is also what link unfurlers fetch for the URL people share, and they run no JS and often ignore
// the refresh, so it carries the same Open Graph / Twitter tags as the game page plus a canonical.
writeFileSync(join(distRoot, 'index.html'), `<!doctype html><meta charset=utf-8>
<meta http-equiv="refresh" content="0; url=GeneralsMD/">
<title>GeneralsX for Web</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="canonical" href="${SITE_URL}">
${socialMeta()}
<p><a href="GeneralsMD/">GeneralsX for Web</a>: an unofficial browser port of the Zero Hour engine. Opening the game&hellip;</p>
<script>location.replace('GeneralsMD/' + location.search + location.hash);</script>`);

// Link-preview card (web/og-card.png: the project name over one in-game frame from this port).
// Absolute URL in the tags:
// https://generals.fadilabib.com/GeneralsMD/og-card.png.
copyFileSync(join(repo, 'web', 'og-card.png'), join(out, 'og-card.png'));

copyFileSync(join(repo, 'web', 'coi-serviceworker.js'), join(out, 'coi-serviceworker.js'));
// Page-side telemetry sink (window.gxTelemetry). Must load before the engine module — see
// game-html.mjs — so copy it alongside the other pre-engine scripts.
copyFileSync(join(repo, 'web', 'telemetry.js'), join(out, 'telemetry.js'));
// Graphics-backend detection. Records which ANGLE backend the browser handed us into telemetry, and
// warns the player when it is the slow one (NVIDIA + OpenGL, worth ~2x here). Referenced by
// game-html.mjs's script list, so a 404 would leave every frame-rate number unattributed.
copyFileSync(join(repo, 'web', 'gl-backend.js'), join(out, 'gl-backend.js'));
// One-command live-tab platform capture (docs/OPEN-ITEMS.md section 0d). Defines
// gxPlatformCapture() only; it must ship wherever gl-backend.js does or the Windows/Android
// capture recipe in docs/MANUAL-TESTS.md silently has nothing to run.
copyFileSync(join(repo, 'web', 'platform-capture.js'), join(out, 'platform-capture.js'));
// Keyboard capture (Ctrl+digit control groups vs Chrome's tab switch) + the fullscreen /
// keyboard-lock affordance. A 404 here is silent: the game still runs, but Ctrl+1 switches
// tabs mid-match instead of assigning a control group.
copyFileSync(join(repo, 'web', 'game-keys.js'), join(out, 'game-keys.js'));
// Problem report (window.gxProblem): error/abort/watchdog rings, the "Report a problem" dialog and
// the something-went-wrong toast. Loaded first in the page head; a 404 here is silent too -- the
// game runs, but the About button does nothing and no failure is ever offered for reporting.
copyFileSync(join(repo, 'web', 'problem-report.js'), join(out, 'problem-report.js'));
// The game's own icon as the browser-tab favicon, from the GPL-3.0 engine tree. EA open-sourced
// Generals and Zero Hour under GPL v3 and this project is GPL-3.0-or-later, so this art ships with us --
// unlike anything from the player's retail install, which is read-only source data and is never
// redistributed. Missing submodule is a warning, not a failure: a favicon is cosmetic, and the
// engine wasm has already failed louder by then if the submodule really is absent.
{
  const ico = join(repo, 'engine', 'GeneralsX', 'GeneralsMD', 'Code', 'Main', 'Generals.ico');
  if (existsSync(ico)) copyFileSync(ico, join(out, 'favicon.ico'));
  else console.warn('warn: no engine icon at ' + ico + ' — the page will have no favicon');
}
// PWA: web manifest + a 512px app icon, so the static build can be installed. The manifest uses
// relative URLs throughout, so this same file works whether the page is served from the site root
// (bundled build) or from /GeneralsMD/ (BYO). The icon is GeneralsX's own art rather than EA's --
// EA's .ico stops at 48px, and naming the installed app "GeneralsX" is both accurate and what EA's
// licence term about not identifying modified versions as the original asks for.
copyFileSync(join(repo, 'web', 'manifest.webmanifest'), join(out, 'manifest.webmanifest'));
{
  const png = join(repo, 'engine', 'GeneralsX', 'flatpak', 'generalsx-zh_icon_512.png');
  if (existsSync(png)) copyFileSync(png, join(out, 'icon-512.png'));
  else console.warn('warn: no 512px icon at ' + png + ' — the app will install without an icon');
}
// Persistent user data (saves, replays, options) — IDBFS mount at /gxuser. Needed in both the
// bundled and BYO builds; without it the engine writes to RAM and loses everything on reload.
copyFileSync(join(repo, 'web', 'user-data.js'), join(out, 'user-data.js'));
// The About panel's saves download / restore, over the same files.
copyFileSync(join(repo, 'web', 'save-backup.js'), join(out, 'save-backup.js'));
// The dataset scripts ship ONLY in a DATASET_RELAY_URL build (the kill switch above).
if (datasetRelayUrl)
  for (const f of ['dataset-replay.js', 'dataset-switches.js', 'dataset.js']) copyFileSync(join(repo, 'web', f), join(out, f));
// Touch controls (tap/hold/pinch/2-finger scroll). No-ops on non-touch devices.
copyFileSync(join(repo, 'web', 'touch-controls.js'), join(out, 'touch-controls.js'));
// OPFS I/O worker: serves archive reads on demand instead of holding them in RAM. Constructed by
// byo-assets.js with ?opfs=1, so it is only reachable if it sits at the site root — a 404 here
// makes the page fall back to the in-RAM mount silently, which is the whole failure mode this
// feature is designed to survive and therefore the one that would go unnoticed.
copyFileSync(join(repo, 'web', 'opfs-io-worker.js'), join(out, 'opfs-io-worker.js'));
for (const f of ['netbridge.js', 'signaling.js', 'lobby.js'])
  copyFileSync(join(repo, 'web-mp', f), join(out, 'mp', f));

// Engine outputs (always).
for (const f of ['GeneralsXZH.js', 'GeneralsXZH.wasm'])
  copyFileSync(join(bd, f), join(out, f));

// Guard against shipping a Debug engine. This is not hypothetical — every deployment before
// this check used one, because build-engine.sh hardcoded Debug and nothing said so. A Debug
// wasm is ~74 MB (23 MB gzipped) against ~8.6 MB (3.1 MB gzipped) for Release, and it also runs
// at roughly half the frame rate. With BYO-assets removing the game data, the engine IS the
// download, so this is the single biggest lever on it.
{
  const wasmMB = statSync(join(out, 'GeneralsXZH.wasm')).size / 1048576;
  if (wasmMB > 20) {
    console.warn(`\n  !  GeneralsXZH.wasm is ${wasmMB.toFixed(1)} MB — that is a DEBUG build.`);
    console.warn('  !  For a real deployment build Release instead (~8.6 MB, ~3.1 MB gzipped, 2x the FPS):');
    console.warn('  !    BUILD_TYPE=Release scripts/build-engine.sh z_generals');
    console.warn('  !    GX_BUILD_DIR=build/wasm-engine-release BYO=1 node scripts/build-static.mjs\n');
  } else {
    console.log(`engine: ${wasmMB.toFixed(1)} MB wasm (Release)`);
  }
}

if (byo) {
  // The BYO loader is five files now: the wizard and its data model load before it, because it
  // calls into them from Module.preRun. A missing one is a 404 that presents as "the wizard
  // never appeared".
  for (const f of ['byo-groups.js', 'byo-manifest.js', 'byo-handle.js', 'byo-wizard.js',
                   'byo-wizard-steps.js', 'byo-assets.js']) {
    copyFileSync(join(repo, 'web', f), join(out, f));
  }
  console.log('BYO build — no game data shipped; players import their own Zero Hour folder on first run.');
} else {
  // A split bundle (assets_1.js beside assets.js) cannot boot: the page injects only assets.js.
  // pack-assets.sh refuses to produce one, but a build dir packed by an older script may hold one.
  if (existsSync(asset('assets_1.js')) || existsSync(asset('assets_1.data')))
    throw new Error('asset bundle is split into chunks (assets_1.*) and the page loads only assets.js; '
      + 're-run scripts/pack-assets.sh with a smaller set (see docs/OPEN-ITEMS.md §2)');
  copyFileSync(asset('assets.js'), join(out, 'assets.js'));
  // Mouse-cursor bundle (small; the page loads cursors.js alongside assets.js).
  for (const f of ['cursors.js', 'cursors.data'])
    if (existsSync(asset(f))) copyFileSync(asset(f), join(out, f));
  // Asset bundle: by default SYMLINK the multi-GB data, because copying it doubles disk use
  // and the common case is testing dist/ locally. A symlinked dist/ is NOT deployable — most
  // upload tools (rsync without -L, `gh-pages`, object-storage CLIs) either skip the link or
  // upload a few bytes of path text, and the site then 404s on boot with no obvious cause.
  // COPY_ASSETS=1 materialises the real file so dist/ can be uploaded as-is.
  const dataSrc = asset('assets.data');
  if (existsSync(dataSrc)) {
    const gb = (statSync(dataSrc).size / 1e9).toFixed(2);
    if (process.env.COPY_ASSETS) {
      console.log(`copying assets.data (${gb} GB) — this takes a while…`);
      copyFileSync(dataSrc, join(out, 'assets.data'));
      console.log('assets.data copied — dist/ is deployable as-is');
    } else {
      symlinkSync(dataSrc, join(out, 'assets.data'));
      console.warn(`\n  !  assets.data is a SYMLINK (${gb} GB target). dist/ is for LOCAL TESTING ONLY.`);
      console.warn('  !  To deploy: re-run with COPY_ASSETS=1, or use the licensing-safe BYO build (BYO=1).\n');
    }
  } else {
    console.warn('assets.data missing - run scripts/pack-assets.sh (page will not boot without it)');
  }
}

console.log(`static site written to ${out}`);
// A build that collects replays is useless for research without its exact engine build kept
// forever: say which archive it needs and how to make it, and that check-archive.sh gates deploy.
if (datasetRelayUrl) {
  const rel = relative(repo, distRoot);
  const distArg = rel && !rel.startsWith('..') ? rel : distRoot;   // the commands run from the repository root
  const archiveName = `engine-${buildStamp.game}-${buildStamp.engine}-${buildStamp.sdk}.tar.gz`;
  console.log(`\n  gameplay dataset build: its replays need archive ${archiveName}`);
  if ([buildStamp.game, buildStamp.engine, buildStamp.sdk].some((h) => !/^[0-9a-f]{7,40}$/.test(h)))
    console.warn('  !  the build stamp is incomplete (a "?" above): release-archive.sh will refuse this build');
  console.log(`  before deploying it (from the repository root):  scripts/release-archive.sh <tag> ${distArg}`);
  console.log(`  then check (must pass before the deploy):         scripts/check-archive.sh ${distArg}\n`);
}
console.log('test:  (cd dist && python3 -m http.server 8200)  then open http://127.0.0.1:8200/GeneralsMD/');
