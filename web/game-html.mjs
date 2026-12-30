// SPDX-License-Identifier: GPL-3.0-or-later
// Single source of truth for the GeneralsX wasm game page, shared by the dev server
// (scripts/serve-game.mjs) and the static-host export (scripts/build-static.mjs).
//
// Options:
//   arguments        - engine argv array (e.g. ['-file','Maps\\...','-aidifficulty','hard'])
//   mpPrefix         - URL prefix for the MP bridge scripts ('/mp/' on the dev server where
//                      they're served from web-mp/, 'mp/' for a static export that copies them)
//   localBroker      - true: prepend this origin's own ws://…/mqtt relay to the signaling
//                      broker list (dev server). false: use only the public fallback brokers
//                      (a static host has no relay of its own).
//   coiServiceWorker - true: register coi-serviceworker.js first, so pthreads/SharedArrayBuffer
//                      work on static hosts that can't send COOP/COEP headers.
//   logTags          - engine stderr tags (e.g. ['BRIDGE']) whose literal "[TAG]" lines are
//                      forwarded to the console alongside errors/warnings. Dev server only.
//   brokerUrl/brokerOnly - bake an MQTT signaling broker you run into the page (build-static.mjs BROKER=).
//   turnUrls/turnUsername/turnCredential/stunUrls - bake your own ICE servers into the page
//                      (build-static.mjs TURN_URLS= etc.; see parseIceEnv below).
//   controlChannel   - true: load the LLM-general control client (control.js, window.gxControl)
//                      before the engine. Dev server only; the static export never drives a bot.
//   datasetRelayUrl  - anonymous field data (web/dataset.js): the relay to upload to. Empty (the
//                      default) compiles the feature out completely: no notice, no data row, no script,
//                      no window.gxDataset. Set only by build-static.mjs DATASET_RELAY_URL=.
//   datasetCeiling   - {streams:{errors|watchdog|replays|result:{mode,sample}}}: the build-time ceiling
//                      per stream (build-static.mjs DATASET_STREAMS=). Missing = all four on, sample 1.
// Asset-bundle prefetch: halves the peak memory of the download.
//
// file_packager's own loader (assets.js) streams the .data into a chunks[] array and THEN
// allocates a second buffer the full size of the bundle and copies every chunk into it, so the
// browser holds ~2x the bundle (~2.5 GB for the 1.27 GiB bundle) at the moment the copy runs.
// That peak, not the wasm heap, is what makes the bundled build hostile to phones — see
// docs/ASSET-SIZE.md.
//
// The packager skips its own fetch entirely when the page defines Module.getPreloadedPackage,
// so we stream the bundle here into ONE Uint8Array preallocated from Content-Length and hand
// back its ArrayBuffer: one copy, ~1x peak. Nothing is wasted holding it afterwards either —
// MEMFS keeps canOwn subarrays into this very buffer, so it has to stay alive regardless.
//
// Two things about that hook shape the code:
//   1. It is called SYNCHRONOUSLY while assets.js evaluates, and its return value goes straight
//      into processPackageData(), which asserts an ArrayBuffer -- a Promise is rejected (and,
//      being truthy, would suppress the fallback fetch and abort the boot). So the bundle must
//      already be in hand, which is why this script injects cursors.js/assets.js/GeneralsXZH.js
//      itself once the stream finishes instead of them being static tags. Relative order is
//      preserved; only the start time moves.
//   2. Anything the hook returns is trusted blindly. A short read or a wrong URL therefore does
//      not fail loudly, it produces a silently corrupt filesystem. So the hook DECLINES
//      (returns undefined, and the packager fetches the bundle the old way) unless the name it
//      asks for is the one we streamed and the byte count matches the packager's own metadata.
const assetPrefetchScript = `<script>
(function(){
  var URL_NAME = 'assets.data';
  var got = null, len = 0;
  window.__gxAssetLoad = { loaded: 0, total: 0, prefetched: false };

  // Called by assets.js. Declining is always safe; returning the wrong bytes never is.
  Module.getPreloadedPackage = function(name, size){
    // name comes from Module.locateFile if the page ever defines one; we fetched a fixed URL.
    if (!got || name !== URL_NAME || len !== size) return undefined;
    window.__gxAssetLoad.prefetched = true;
    return got.buffer;
  };

  function inject(src){
    return new Promise(function(resolve, reject){
      var s = document.createElement('script');
      s.src = src; s.async = false;
      s.onload = resolve;
      // cursors.js is optional (the engine falls back to system cursors), so a miss is not fatal.
      s.onerror = function(){ (src === 'cursors.js' ? resolve : reject)(new Error('load failed: ' + src)); };
      document.body.appendChild(s);
    });
  }

  async function prefetch(){
    var r = await fetch(URL_NAME);
    if (!r.ok) throw new Error(r.status + ' ' + URL_NAME);
    var total = Number(r.headers.get('Content-Length') || 0);
    // No length (chunked or compressed transfer) or no stream: decline and let assets.js fetch
    // it. Preallocating from a compressed length would be worse than the double it replaces.
    if (!total || !r.body) return;
    window.__gxAssetLoad.total = total;

    var buf = new Uint8Array(total), written = 0, read = 0, overflow = null;
    var reader = r.body.getReader(), step = Math.max(1, Math.floor(total / 10)), next = step;
    for (;;) {
      var c = await reader.read();
      if (c.done) break;
      // Once a chunk does not fit, everything after it must queue too, or the bytes reorder.
      if (!overflow && written + c.value.length <= total) { buf.set(c.value, written); written += c.value.length; }
      else { (overflow = overflow || []).push(c.value); }
      read += c.value.length;
      window.__gxAssetLoad.loaded = read;
      if (read >= next) { next += step; console.log('[gx] assets ' + Math.round(read * 100 / total) + '%'); }
    }
    if (overflow) {
      // Content-Length undercounted the body: rebuild exactly. This is the 2x path again, but
      // correctness first -- and __gxAssetLoad tells a harness the optimisation did not apply.
      var merged = new Uint8Array(read), at = written;
      merged.set(buf.subarray(0, written));
      for (var i = 0; i < overflow.length; i++) { merged.set(overflow[i], at); at += overflow[i].length; }
      buf = merged;
    }
    got = buf; len = read;
  }

  prefetch()
    .catch(function(e){ console.log('[gx] asset prefetch declined (' + e.message + '); assets.js will fetch'); })
    .then(function(){ return inject('cursors.js'); })
    .then(function(){ return inject('assets.js'); })
    .then(function(){ return inject('GeneralsXZH.js'); })
    .catch(function(e){ console.error('engine load failed: ' + e.message);
      try { window.gxProblem && window.gxProblem.engineAbort('engine load failed: ' + e.message); } catch (x) {} });
})();
</script>`;

// Validate the ICE options; returns { stun?: [...], turn?: {urls, username, credential} } or null
// when nothing is set (defaults stay). Throws on a malformed value so a typo fails the build instead
// of shipping a page that silently has no relay.
function parseIceOpts({ turnUrls, turnUsername, turnCredential, stunUrls }) {
  const out = {};
  if (stunUrls.length) {
    for (const u of stunUrls)
      if (!/^stuns?:[^\s,]+$/.test(u)) throw new Error(`STUN URL must look like stun:host:port, got ${JSON.stringify(u)}`);
    out.stun = stunUrls;
  }
  if (turnUrls.length) {
    for (const u of turnUrls)
      if (!/^turns?:[^\s,]+$/.test(u)) throw new Error(`TURN URL must look like turn:host:port or turns:host:port, got ${JSON.stringify(u)}`);
    if (!turnUsername || !turnCredential)
      throw new Error('TURN_URLS needs TURN_USERNAME and TURN_CREDENTIAL (a TURN relay refuses unauthenticated use)');
    out.turn = { urls: turnUrls, username: turnUsername, credential: turnCredential };
  } else if (turnUsername || turnCredential) {
    throw new Error('TURN_USERNAME / TURN_CREDENTIAL set without TURN_URLS');
  }
  return out.stun || out.turn ? out : null;
}

// ICE options from the environment, shared by scripts/build-static.mjs and scripts/serve-game.mjs:
//   TURN_URLS=turn:host:3478,turns:host:5349  TURN_USERNAME=u  TURN_CREDENTIAL=c  [STUN_URLS=stun:host:3478]
export function parseIceEnv(env = process.env) {
  const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
  return { turnUrls: list(env.TURN_URLS), turnUsername: env.TURN_USERNAME || '',
    turnCredential: env.TURN_CREDENTIAL || '', stunUrls: list(env.STUN_URLS) };
}

// Link-preview metadata (Open Graph + Twitter card). Unfurlers (Reddit, Mastodon, Bluesky, Discord,
// LinkedIn) do not run JS and many do not follow a meta refresh, so the same block goes into the
// game page AND the site-root landing page that scripts/build-static.mjs emits. The card image is
// the project name over one in-game frame captured from this port (no logo, no title art). URLs are absolute because unfurlers
// need them; the game page is served at /GeneralsMD/ (dist/GeneralsMD/og-card.png).
export const SITE_URL = 'https://generals.fadilabib.com/';
export const OG_IMAGE_URL = 'https://generals.fadilabib.com/GeneralsMD/og-card.png';
export function socialMeta() {
  const title = 'GeneralsX for Web';
  const desc = 'An unofficial browser port of the Zero Hour engine (WebAssembly, WebGL2, WebRTC multiplayer) that runs from your own copy of the game data; nothing is uploaded.';
  return `<meta name="description" content="${desc}">
<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta property="og:url" content="${SITE_URL}">
<meta property="og:image" content="${OG_IMAGE_URL}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="GeneralsX for Web: Zero Hour's open-source engine, running in the browser">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${desc}">
<meta name="twitter:image" content="${OG_IMAGE_URL}">`;
}

// Everything on, sample 1: the ceiling when a caller (dev server, tests) names none.
function defaultDatasetCeiling() {
  const streams = {};
  for (const n of ['errors', 'watchdog', 'replays', 'result']) streams[n] = { mode: 'on', sample: 1 };
  return { streams };
}

export function gameHtml(opts = {}) {
  const {
    arguments: argList = [],
    preloadSides = false, // -preloadsides, except on touch devices
    mpPrefix = '/mp/',
    localBroker = true,
    coiServiceWorker = false,
    byoAssets = false,
    brokerUrl = '',
    brokerOnly = false,
    turnUrls = [],        // ICE: your own TURN server(s) (turn:/turns: URLs); replaces the shared public relay
    turnUsername = '',
    turnCredential = '',
    stunUrls = [],        // ICE: STUN server(s) replacing the default public ones (optional)
    build = null,   // { game, engine, sdk, date } short hashes + ISO date, stamped by build-static.mjs; absent on the dev server
    logTags = [],
    controlChannel = false,
    datasetRelayUrl = '',
    datasetCeiling = null,
  } = opts;
  if (datasetRelayUrl && !/^https:\/\/[^\s"'<>]+$|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/[^\s"'<>]*)?$/.test(datasetRelayUrl))
    throw new Error(`datasetRelayUrl must be an https:// URL (http:// only for 127.0.0.1/localhost), got ${JSON.stringify(datasetRelayUrl)}`);
  // A static host cannot run the dev server's on-origin relay, and the fallback list in
  // web-mp/signaling.js is three FREE PUBLIC MQTT brokers — shared, rate-limited, best-effort,
  // and a dependency you do not control. brokerUrl bakes your own (web-mp/broker-server.mjs)
  // into the page so a static deployment can rendezvous through it instead.
  if (brokerUrl && !/^wss?:\/\//.test(brokerUrl))
    throw new Error(`brokerUrl must be a ws:// or wss:// URL, got ${JSON.stringify(brokerUrl)}`);
  if (brokerOnly && !brokerUrl)
    throw new Error('brokerOnly needs a brokerUrl — otherwise the page would have no broker at all');
  // -preloadsides loads the match's factions on the loading screen, instead of stalling the game the first time
  // each building appears (docs/DATASET.md "Stalls"). It costs memory (42 MB for two factions), and a phone
  // browser kills a tab that uses too much, so touch devices keep loading on demand.
  const mapArg = JSON.stringify(argList) + (preloadSides ? ".concat(matchMedia('(pointer: coarse)').matches ? [] : ['-preloadsides'])" : '');
  if (!logTags.every((t) => /^[A-Za-z0-9_-]+$/.test(t)))
    throw new Error(`logTags must be plain words, got ${JSON.stringify(logTags)}`);
  // Tags match only as a literal, case-sensitive "[TAG]", never as a substring: 'BRIDGE' under
  // the error filter's /i would promote every engine line that mentions a map bridge.
  const tagTest = logTags.length ? ` || /\\[(${logTags.join('|')})\\]/.test(t)` : '';

  // LLM General control channel: define window.gxControl on the main thread before the engine,
  // so the bridge's MAIN_THREAD_EM_ASM(gxControl.poll/deliver) resolve.
  const controlTag = controlChannel ? `<script src="${mpPrefix}control.js"></script>\n` : '';
  const coiTag = coiServiceWorker ? '<script src="coi-serviceworker.js"></script>\n' : '';
  // Assets come from either the emscripten preload bundle (assets.js) or, for public/static
  // deployment where we can't ship the retail data, the bring-your-own loader (byo-assets.js).
  // cursors.js is a small separate preload bundle (Data/Cursors/*.ani, ~232KB) built by
  // pack-assets; loading it before the engine puts the cursor art in the FS for the wasm
  // .cur decoder. Harmless if absent (the engine falls back to system cursors).
  // user-data.js mounts IDBFS at /gxuser before the engine boots, so saved games, replays and
  // options.ini survive a reload. It must precede the engine script (it registers Module.preRun)
  // and, in the BYO path, byo-assets.js too -- both push onto preRun and both must be present
  // before the runtime consumes the list.
  // touch-controls.js must also precede the engine: it claims touch events in the capture
  // phase, which only beats SDL's own touch handling if it registers first. It no-ops on
  // non-touch devices.
  // telemetry.js defines window.gxTelemetry before the engine boots. present() calls it once
  // a second via dx8wasm_tel_pump(); if it loaded after the module started, the first flush
  // would find the function missing and fall back to stdout (unreadable by the headless
  // capture harness, which only sees the console).
  // gl-backend.js goes AFTER telemetry.js and before everything else: it records the graphics
  // backend through window.gxTelemetry, so the sink has to exist first, and every later frame-rate
  // record should be preceded by the backend that produced it.
  // game-keys.js owns keyboard capture (Ctrl+digit control groups vs Chrome's tab switch,
  // arrows/space vs page scroll) and the fullscreen + keyboard-lock affordance. It replaced
  // the inline nav-key guard that used to live in the input-capture block below.
  // platform-capture.js only defines gxPlatformCapture(); it reads __gxGL, the build stamp and
  // gxTelemetryBuffer lazily when called, so it can load before the engine without any ordering
  // constraint beyond telemetry/gl-backend existing first on the page.
  // dataset.js wraps window.gxFlushUserData (the engine's "replay closed" hook), so it must come
  // after user-data.js, and before the engine so the wrap is in place when the first match ends.
  const datasetTag = datasetRelayUrl
    ? '<script>window.__gxDatasetCfg=' + JSON.stringify({ relay: datasetRelayUrl, ceiling: datasetCeiling || defaultDatasetCeiling() }).replace(/</g, '\\u003c') +
      ';</script>\n<script src="dataset-replay.js"></script>\n<script src="dataset-switches.js"></script>\n<script src="dataset.js"></script>\n'
    : '';
  const userDataTag = '<script src="telemetry.js"></script>\n<script src="gl-backend.js"></script>\n<script src="platform-capture.js"></script>\n<script src="game-keys.js"></script>\n<script src="user-data.js"></script>\n<script src="save-backup.js"></script>\n' + datasetTag + '<script src="touch-controls.js"></script>\n';
  const byoTags = ['byo-groups.js', 'byo-manifest.js', 'byo-handle.js', 'byo-wizard.js',
    'byo-wizard-steps.js', 'byo-assets.js']
    .map(f => `<script src="${f}"></script>`).join('\n');
  const engineTags = byoAssets
    ? userDataTag + byoTags + '\n<script src="GeneralsXZH.js"></script>'
    : userDataTag + assetPrefetchScript;
  // Broker selection, in precedence order. brokerOnly REPLACES the public list (nothing you do
  // not control is contacted, at the cost of no fallback if your broker is down); otherwise the
  // URL is merely preferred and the public brokers remain as backup.
  let brokerTag = '';
  if (localBroker) {
    brokerTag = `<script>try{window.gxNetConfig.mqttBrokers.unshift(location.origin.replace(/^http/,'ws')+'/mqtt');}catch(e){}</script>\n`;
  } else if (brokerUrl) {
    const u = JSON.stringify(brokerUrl);
    brokerTag = brokerOnly
      ? `<script>try{window.gxNetConfig.mqttBrokers=[${u}];}catch(e){}</script>\n`
      : `<script>try{window.gxNetConfig.mqttBrokers.unshift(${u});}catch(e){}</script>\n`;
  }

  // ICE servers, same idea as the broker above. The defaults in web-mp/signaling.js are public STUN
  // plus the SHARED free "Open Relay" TURN with public credentials. Setting turnUrls REPLACES that
  // TURN entry (it is not kept as a fallback: the point is to stop depending on it); stunUrls
  // replaces the default STUN list. Note for operators: a TURN username/credential written here is
  // in the page JS, so everyone who loads the page can read it and can use your relay with it
  // (bandwidth abuse). Fine for a small private group; for a public launch issue short-lived
  // credentials from your TURN provider's API instead (not implemented here).
  const iceCfg = parseIceOpts({ turnUrls, turnUsername, turnCredential, stunUrls });
  const iceTag = iceCfg
    ? `<script>try{(function(c,n){var s=c.iceServers.filter(function(e){var u=[].concat(e.urls)[0]||'';` +
      `return /^turns?:/.test(u)?!n.turn:!n.stun;});` +
      `if(n.stun)s.unshift({urls:n.stun});if(n.turn)s.push(n.turn);c.iceServers=s;})` +
      `(window.gxNetConfig,${JSON.stringify(iceCfg).replace(/</g, '\\u003c')});}catch(e){}</script>\n`
    : '';

  // favicon.ico is the game's own icon, taken from the GPL-3.0 engine tree
  // (engine/GeneralsX/GeneralsMD/Code/Main/Generals.ico) -- EA open-sourced Generals and Zero Hour
  // under GPL v3 in 2025, and this project is GPL-3.0-or-later, so that art ships with us. It is NOT
  // from the player's retail install: THAT is read-only source data and never redistributed.
  // Browsers request /favicon.ico unprompted, so the link tag is belt-and-braces for the BYO build
  // where the page lives under /GeneralsMD/ rather than at the site root.
  // The web manifest makes this installable. Everything in it is RELATIVE ("start_url": ".") so one
  // file serves both builds: the bundled page sits at the site root, the BYO page under
  // /GeneralsMD/, and an absolute start_url would send the installed app to the wrong one.
  //
  // The PWA icon is GeneralsX's own 512px art, NOT EA's. EA's .ico tops out at 48px and would look
  // soft as an app icon, and EA's licence term says modified versions must not be identified as the
  // original program -- so the installed app is honestly named "GeneralsX", which is what it is.
  // What a GPL deployment must carry and what a player wants to find, one panel: the served wasm
  // is conveyed object code, so the corresponding source (all three repos it is built from) must be
  // reachable from the page (GPLv3 §6); EA's §7 terms want no implied affiliation and a modified
  // version marked as such; and a build stamp lets a bug report name the build it saw.
  const stamp = build
    ? `<div class=gxrow>Build <code>${build.game || '?'}</code> · engine <code>${build.engine || '?'}</code> · dx8wasm <code>${build.sdk || '?'}</code> · ${build.date || ''}</div>`
    : '';
  // BYO builds keep the player's own game files in browser storage; this is the in-game way back
  // to the wizard's Manage screen (change what is installed, deep check, delete everything).
  // It lives on the page rather than in the game's Options menu because that menu is a .wnd layout
  // from the player's retail data, which this project cannot ship a modified copy of.
  const manageRow = byoAssets
    ? `<div class=gxrow><button id=gxmanage title="Change, check or delete the game files stored in this browser">Manage game data…</button></div>\n  `
    : '';
  // web/problem-report.js loads in the head, before every other script, so its error and
  // unhandled-rejection hooks see failures from all of them; the watchdog, the context-loss hook
  // and Module.printErr/onAbort below feed it. It reads the build stamp from window.__gxBuild.
  const problemTag = '<script>window.__gxBuild=' + JSON.stringify(build || null).replace(/</g, '\\u003c') +
    ';</script>\n<script src="problem-report.js"></script>\n';
  const aboutPanel = `<button id=gxaboutbtn title="About this build">i</button>
<div id=gxabout hidden>
  <div class=gxrow><b>GeneralsX built for Web</b> — by Fadi Labib, <a href="https://fadilabib.com" target=_blank rel=noopener>fadilabib.com</a></div>
  <div class=gxrow>A modified version of <a href="https://github.com/fbraz3/GeneralsX" target=_blank rel=noopener>GeneralsX</a>, the cross-platform port of EA's GPL-3.0 <i>Command &amp; Conquer: Generals — Zero Hour</i> source, compiled to WebAssembly.</div>
  <div class=gxrow>Free software, <b>GPL-3.0-or-later</b>. Source of everything this page runs:
    <a href="https://github.com/fadi-labib/generals-dx8wasm" target=_blank rel=noopener>generals-dx8wasm</a> (this site),
    <a href="https://github.com/fadi-labib/GeneralsX/tree/wasm-build" target=_blank rel=noopener>GeneralsX wasm-build</a> (the engine),
    <a href="https://github.com/fadi-labib/dx8wasm" target=_blank rel=noopener>dx8wasm</a> (DirectX 8 on WebGL2).</div>
  <div class=gxrow><a href="https://github.com/fadi-labib/generals-dx8wasm/blob/main/docs/PRIVACY.md" target=_blank rel=noopener>Privacy</a>
    (what this page stores and which servers multiplayer contacts) ·
    <a href="https://github.com/fadi-labib/generals-dx8wasm/issues/new/choose" target=_blank rel=noopener>Report a bug</a> ·
    <button id=gxreportbtn title="Show a diagnostic report of this session that you can review and file as a GitHub issue">Report a problem…</button></div>
  ${datasetRelayUrl ? '<div class=gxrow id=gxdatasetrow></div>' : ''}
  <div class=gxrow>EA has not endorsed and does not support this product. Not affiliated with or endorsed by Electronic Arts. "Command &amp; Conquer" is an EA trademark. No game assets are distributed: you bring your own copy of the game.</div>
  ${stamp}
  <div class=gxrow id=gxbackuprow>Your saves, replays, options and maps are stored only in this browser.
    <button id=gxbackupsave title="Save them all as one .zip file on this computer">Download my saves</button>
    <button id=gxbackuprestore title="Load a .zip made by the button next to this one">Restore a backup…</button>
    <input id=gxbackupfile type=file accept=".zip,application/zip" hidden>
    <div><span id=gxbackupmsg role=status></span> <button id=gxbackupgo hidden>Restore and reload</button></div></div>
  ${manageRow}<div class=gxrow><button id=gxaboutclose>Close</button></div>
</div>`;
  return `<!doctype html><meta charset=utf-8><title>GeneralsX - Zero Hour in the browser</title>
${socialMeta()}
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0b0f17">
<link rel="icon" href="favicon.ico">
<link rel="manifest" href="manifest.webmanifest">
<link rel="apple-touch-icon" href="icon-512.png">
${coiTag}<style>html,body{margin:0;height:100%;overflow:hidden;background:#111}
/* touch-action:none stops mobile browsers from stealing touch for scroll/zoom/pull-to-refresh,
   so the game canvas actually receives touch (SDL3 emulates mouse from it). No tap highlight or
   text selection on the game surface. */
canvas{display:block;width:100vw;height:100vh;background:#000;outline:none;
  touch-action:none;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent}
#mpbar{position:fixed;top:6px;right:6px;z-index:10;font:12px system-ui,sans-serif;
  background:#000a;color:#fff;padding:5px 7px;border-radius:6px;display:flex;gap:6px;align-items:center}
#mpbar.collapsed #mpwrap{display:none}
#mptoggle{font:12px system-ui;cursor:pointer;background:none;border:0;color:#fff;opacity:.65;padding:0}
#mpbar:hover #mptoggle,#mpbar.peers #mptoggle{opacity:1}
#mpbar.peers #mptoggle{color:#5d8}
#mpwrap{display:flex;gap:5px;align-items:center;flex-wrap:wrap;justify-content:flex-end;max-width:min(640px,calc(100vw - 40px))}
#mpkey{width:170px;font:12px monospace}
#mpname{width:84px;font:12px system-ui}
#mpinfo{font:11px monospace;opacity:.9;flex-basis:100%;text-align:right}
#mpinfo:empty{display:none}
#mpinfo.mpok{color:#7be39a}
#mpinfo.mpwarn{opacity:1;color:#1a1000;background:#ffb020;font-weight:700;padding:2px 6px;border-radius:4px}
#mpinfo.mpbad{opacity:1;color:#fff;background:#b3261e;font-weight:700;padding:2px 6px;border-radius:4px}
#mpbar button{font:12px system-ui;cursor:pointer}
#mpstat{opacity:.85;max-width:240px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* z-index 100/101: above the first-run wizard (#gxw-root, 60) so source links and privacy info are
   reachable before the wizard is finished */
#gxaboutbtn{position:fixed;bottom:6px;right:6px;z-index:100;width:22px;height:22px;border-radius:50%;border:1px solid #fff6;
  background:#000a;color:#fff;font:italic 13px Georgia,serif;cursor:pointer;opacity:.55}
#gxaboutbtn:hover{opacity:1}
#gxabout{position:fixed;right:6px;bottom:34px;z-index:101;max-width:min(520px,calc(100vw - 24px));background:#0b0f17f2;color:#dfe6f2;
  font:13px/1.45 system-ui,sans-serif;padding:12px 14px;border-radius:8px;border:1px solid #fff3;box-shadow:0 10px 30px #0008}
#gxabout a{color:#8fc1ff}#gxabout code{font:12px monospace;color:#cbd5e1}#gxabout .gxrow{margin:0 0 8px}#gxabout .gxrow:last-child{margin:0}
#gxabout button{font:12px system-ui;cursor:pointer}</style>
${problemTag}<canvas id=canvas tabindex=0></canvas>
<!-- Multiplayer room rendezvous overlay: establishes the WebRTC mesh + window.gxNet
     BEFORE you enter the game's in-game LAN lobby, which then runs unchanged over it
     (WebUDP.cpp answers Bind/Write/Read from gxNet). Host generates a key if blank.
     Collapsed by default to a small ⚔ MP button so it doesn't clutter the game. -->
${aboutPanel}
<div id=mpbar class=collapsed>
  <button id=mptoggle title="Multiplayer (host/join by room key)">MP &#9662;</button>
  <span id=mpwrap>
    <input id=mpname placeholder="Your name" maxlength=24 autocomplete=off spellcheck=false title="Shown to the other players (a label, not verified)">
    <input id=mpkey placeholder="ROOM-KEY [HOST-CODE] or invite link" autocomplete=off spellcheck=false
      title="Room key alone; room key plus the host's code (verified); or the host's invite link (verified)">
    <button id=mphost>Host</button><button id=mpjoin>Join</button><button id=mpcopy hidden title="Copy the invite link">Copy invite</button>
    <span id=mpstat>idle</span>
    <span id=mpinfo></span>
  </span>
</div>
<script>
// Browser autoplay policy starts every WebAudio context suspended until a user gesture.
// The engine (OpenAL over Web Audio) creates its context during boot, before any click,
// so it stays muted. Track every AudioContext the engine makes and resume them on the
// first interaction — backend-agnostic and harmless if the runtime already auto-resumes.
(function(){
  var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
  var ctxs = [];
  function Wrapped(){ var c = Reflect.construct(AC, arguments); ctxs.push(c); instrument(c); return c; }
  Wrapped.prototype = AC.prototype;
  window.AudioContext = window.webkitAudioContext = Wrapped;
  function resume(){ ctxs.forEach(function(c){ if (c.state === 'suspended') c.resume().catch(function(){}); }); }
  ['pointerdown','keydown','touchstart','click'].forEach(function(ev){
    window.addEventListener(ev, resume, { capture:true });
  });
  window.__gxAudioCtxs = ctxs;

  // --- Audio observability: the machine substitute for "boot it and listen" -----------------
  // Whether audio actually WORKS was previously only answerable by a human at a speaker, which
  // left the asset-shrink experiment (docs/ASSET-SIZE.md: does a .wav-named MP3 decode?) with no
  // headless gate. This records what reached Web Audio, so a harness can assert decoded,
  // non-silent PCM instead.
  //
  // Reading the numbers: buffers counts AudioBuffers the engine allocated (a decode produced
  // something), played counts buffer sources actually started (it reached the mixer), and
  // maxRms/nonSilent measure the samples. maxRms > 0 is the load-bearing one: a failed decode
  // that falls back to silence still allocates buffers and still starts sources, so counts alone
  // cannot tell "played audio" from "played nothing". Only the sample values can.
  var stats = { buffers: 0, played: 0, nonSilent: 0, maxRms: 0, ctxs: 0 };
  window.__gxAudio = stats;
  function rmsOf(buf) {
    // Sample rather than scan: buffers can be seconds long and this runs on the main thread.
    // A stride over the whole buffer beats a prefix — game sounds often start with near-silence
    // (attack envelope, leading padding), so the first N frames can read as silent when the
    // sound is fine.
    var peakRms = 0;
    for (var ch = 0; ch < buf.numberOfChannels; ch++) {
      var d = buf.getChannelData(ch), n = d.length;
      if (!n) continue;
      var stride = Math.max(1, Math.floor(n / 4096)), sum = 0, cnt = 0;
      for (var i = 0; i < n; i += stride) { sum += d[i] * d[i]; cnt++; }
      if (cnt) { var r = Math.sqrt(sum / cnt); if (r > peakRms) peakRms = r; }
    }
    return peakRms;
  }
  function instrument(c) {
    stats.ctxs++;
    try {
      var cb = c.createBuffer.bind(c);
      c.createBuffer = function(){ stats.buffers++; return cb.apply(null, arguments); };
      var cbs = c.createBufferSource.bind(c);
      c.createBufferSource = function(){
        var src = cbs.apply(null, arguments);
        var start = src.start.bind(src);
        src.start = function(){
          stats.played++;
          try {
            if (src.buffer) {
              var r = rmsOf(src.buffer);
              if (r > stats.maxRms) stats.maxRms = r;
              if (r > 1e-4) stats.nonSilent++;   // -80 dBFS: below any real game sound
            }
          } catch (e) { /* never let observability break playback */ }
          return start.apply(null, arguments);
        };
        return src;
      };
    } catch (e) { /* older//partial implementations: counts stay zero, harness reports that */ }
  }
})();
// WebGL context loss. Browsers may revoke the context at any time, and mobile browsers do it
// routinely when a tab is backgrounded. The engine cannot recover on this path (restoring means
// re-uploading every texture, buffer and shader, and there is no device-reset route), so the
// SDK stops presenting and calls this — see platform::present() in dx8wasm. Without it the game
// keeps running while drawing into nothing: a black canvas with no explanation, which reads as
// a crash. Say what happened and offer the one action that works.
window.gxContextLost = function(){
  if (document.getElementById('gxlost')) return;
  var d = document.createElement('div');
  d.id = 'gxlost';
  d.style.cssText = 'position:fixed;inset:0;z-index:80;background:rgba(8,12,22,.92);color:#dfe6f2;'+
    'display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;'+
    'font:15px/1.6 system-ui,sans-serif;padding:24px';
  d.innerHTML = '<h2 style="margin:0 0 8px">Graphics context lost</h2>'+
    '<p style="max-width:460px;opacity:.85;margin:0">The browser revoked the WebGL context — this '+
    'usually happens after the tab has been in the background, or when the GPU driver resets. '+
    'The game cannot restore its graphics resources, so it needs to reload.</p>'+
    '<button id="gxlostr" style="margin-top:16px;padding:10px 18px;font:15px system-ui;cursor:pointer;'+
    'border-radius:8px;border:1px solid #3a6;background:#1c6;color:#032">Reload</button>'+
    '<p style="margin-top:10px;opacity:.6;font-size:13px">Saved games and replays are kept.</p>';
  document.body.appendChild(d);
  d.querySelector('#gxlostr').onclick = function(){ location.reload(); };
  // Flush player data first: a lost context often precedes the tab being discarded outright.
  try { if (typeof gxFlushUserData === 'function') gxFlushUserData(); } catch(e){}
  try { window.gxProblem && window.gxProblem.contextLost('the engine reported a lost WebGL context'); } catch(e){}
};
// Browser input capture for the game canvas. (1) Suppress the context menu so a
// RIGHT-click reaches SDL as SDL_BUTTON_RIGHT -> GWM_RIGHT_DOWN: this is the engine's
// default radar-recenter gesture (LeftHUDInput) and every RTS right-click command;
// without it the browser menu eats the event and the camera never jumps. (2) Keep
// keyboard focus on the canvas. Keyboard capture itself (arrows/space, Ctrl+digit
// control groups) lives in game-keys.js.
(function(){
  var cv = document.getElementById('canvas'); if (!cv) return;
  cv.addEventListener('contextmenu', function(e){ e.preventDefault(); }, { capture:true });
  cv.setAttribute('tabindex','0');
  function focusCanvas(){ try { cv.focus(); } catch(e){} }
  ['pointerdown','mousedown','touchstart'].forEach(function(ev){
    cv.addEventListener(ev, focusCanvas, { capture:true });
  });
  // Stop touch-drags on the canvas from scrolling/refreshing the page (mobile). preventDefault
  // cancels only the browser's default gesture; SDL's own touch listeners still fire, so the
  // engine keeps receiving the input. passive:false is required to be allowed to preventDefault.
  cv.addEventListener('touchmove', function(e){ e.preventDefault(); }, { passive:false });
  window.addEventListener('load', focusCanvas);
})();
// Aspect-preserving canvas fit. The engine renders at an internal resolution that becomes
// the canvas BACKING store (canvas.width/height). Display it at its true backing aspect,
// centered, letting the dark page show through as pillarbox bars; this also keeps
// Emscripten's client->backing mouse scaling exact. The engine changes the backing size at
// runtime with no DOM event, so poll it in addition to the resize listener.
(function(){
  var cv = document.getElementById('canvas'); if (!cv) return;
  function fit(){
    var bw = cv.width || 4, bh = cv.height || 3;
    var vw = window.innerWidth, vh = window.innerHeight;
    var s = Math.min(vw / bw, vh / bh);
    var w = Math.max(1, Math.round(bw * s)), h = Math.max(1, Math.round(bh * s));
    cv.style.position = 'absolute';
    cv.style.width = w + 'px'; cv.style.height = h + 'px';
    cv.style.left = Math.round((vw - w) / 2) + 'px';
    cv.style.top  = Math.round((vh - h) / 2) + 'px';
  }
  window.addEventListener('resize', fit);
  var lw = 0, lh = 0;
  setInterval(function(){ if (cv.width !== lw || cv.height !== lh) { lw = cv.width; lh = cv.height; fit(); } }, 250);
  fit();
})();
// --- Input-loss watchdog + self-heal (2026-08-30) -------------------------------------------
// Symptom: mid-game the mouse stops having any effect while the game keeps rendering, and the
// console spams "AudioContext must be resumed after a user gesture". Not a lost GL context
// (emscripten_is_webgl_context_lost is false; there is no "[gl] WebGL context lost" line). This
// captures the decisive state the moment it recurs -- above all whether something is covering the
// canvas (document.elementFromPoint at the canvas centre != the canvas) -- and self-heals what it
// safely can: re-focus the canvas and resume any suspended AudioContext on any user gesture and on
// tab re-show. Logging is rate-limited so it never becomes spam of its own.
(function(){
  var cv = document.getElementById('canvas'); if (!cv) return;
  var lastPointer = Date.now(), lastReport = 0, healed = 0;
  ['pointerdown','pointermove','mousedown','wheel'].forEach(function(ev){
    window.addEventListener(ev, function(){ lastPointer = Date.now(); }, { capture:true, passive:true });
  });
  function audioContexts(){
    var out = [];
    try { if (window.Module && Module.SDL2 && Module.SDL2.audioContext) out.push(Module.SDL2.audioContext); } catch(e){}
    try { if (window.Module && Module.SDL3 && Module.SDL3.audioContext) out.push(Module.SDL3.audioContext); } catch(e){}
    try { (window.__gxAudioCtx || []).forEach(function(a){ out.push(a); }); } catch(e){}
    return out;
  }
  function resumeAudio(){ audioContexts().forEach(function(a){ try { if (a && a.state === 'suspended') a.resume().catch(function(){}); } catch(e){} }); }
  // Also the problem-report dialog (data-gx-keep-focus): while the player reads or copies a report,
  // a keystroke must not yank focus back to the canvas.
  function editing(){ var a = document.activeElement; return a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || !!(a.closest && a.closest('[data-gx-keep-focus]'))); }
  function heal(reason){
    resumeAudio();                              // always safe
    if (editing()) return;                      // never steal focus from a text field (MP room key, rename)
    try { if (document.activeElement !== cv) cv.focus(); } catch(e){}
    if (healed++ < 3) try { console.log('[gxinput] self-heal on ' + reason + ' (refocus + audio resume)'); } catch(e){}
  }
  window.addEventListener('pointerdown', function(){ heal('pointerdown'); }, { capture:true });
  window.addEventListener('keydown', function(){ heal('keydown'); }, { capture:true });
  document.addEventListener('visibilitychange', function(){ if (!document.hidden) heal('visible'); });
  window.addEventListener('focus', function(){ heal('focus'); });
  // Second watchdog (2026-09-03): the first one only speaks when the PAGE stops seeing pointer
  // events. The reproduced §0o state is the opposite -- the page sees every click, SDL sees every
  // click, and the engine drops them because the match is paused with input disabled and no menu on
  // screen. So: count trusted left presses on the canvas, sum the engine's per-hop click counters
  // out of the telemetry buffer (by seq, so a record is never counted twice), and every 2 s say
  // which hop lost them and what the engine state was. Each verdict is rate-limited.
  var pageClicks = 0, hops = { sdl: 0, wm: 0, used: 0 }, lastSeq = -1, lastVerdict = {};
  // Click outcomes (engine GxClickTrace.h, docs/TELEMETRY.md "input.click"): for each left press
  // that reached the engine, who took it -- a named GUI window and by which route, the shell, the
  // "input disabled" gate, or the world (and then which translator and how many commands). The last
  // CLICK_RING are kept for the problem report and the dead-input snapshot (window.gxInputWatch).
  var CLICK_RING = 8, clickRing = [], clickById = {}, newClicks = [], traceSeen = false;
  cv.addEventListener('pointerdown', function (e) { if (e.isTrusted && e.button === 0) pageClicks++; }, { capture: true, passive: true });
  var HOP = { 'input.sdl_left_down': 'sdl', 'input.wm_left_down': 'wm', 'input.wm_left_down_used': 'used' };
  // NOTE: this script is inside a JS template literal, so every regex backslash is written twice.
  // (Before 2026-12-13 they were written once, the served regex read "(d+)", and no hop counter was
  // ever counted: "page but not SDL" fired on any two clicks and the engine-side verdicts never could.)
  function kv(d) { var o = {}, m, re = /(\\w)=(\\S+)/g; while ((m = re.exec(d))) { if (m[1] === 'w') { o.w = d.slice(m.index + 2); break; } o[m[1]] = m[2]; } return o; }
  function ingestHops() {
    var buf = window.gxTelemetryBuffer || [];
    var pushed = window.gxTelemetryPushed || buf.length;
    for (var i = 0; i < buf.length; i++) {
      var line = buf[i];
      var ms = line.match(/^\\{"seq":(\\d+),"k":"(counter|log)","n":"(input\\.[a-z_.]+)"/);
      if (!ms) continue;
      var seq = +ms[1]; if (seq <= lastSeq) continue;
      lastSeq = seq;
      if (ms[2] === 'counter') {
        var mv = line.match(/"v":(\\d+)/);
        if (mv && HOP[ms[3]]) hops[HOP[ms[3]]] += +mv[1];
        continue;
      }
      var rec; try { rec = JSON.parse(line); } catch (e) { continue; }
      var f = kv(String(rec.d || ''));
      if (rec.n === 'input.click') {
        var c = { n: +f.n, t: Math.round(performance.now()), outcome: f.o, shell: f.s === '1', route: f.r, gadget: f.g === '1', window: f.w && f.w !== '-' ? f.w : null };
        traceSeen = true; clickById[c.n] = c; clickRing.push(c); newClicks.push(c);
        if (clickRing.length > CLICK_RING) delete clickById[clickRing.shift().n];
      } else if (rec.n === 'input.click_world' && clickById[+f.n]) {
        var w = clickById[+f.n]; w.handler = f.h; w.commands = +f.c; w.firstCommand = f.m !== '-' ? f.m : null;
      }
    }
  }
  window.gxInputWatch = {
    clicks: function () { ingestHops(); return clickRing.map(function (c) { var o = {}; for (var k in c) o[k] = c[k]; return o; }); },
    hops: function () { ingestHops(); return { page: pageClicks, sdl: hops.sdl, wm: hops.wm, used: hops.used }; },
  };
  function engineState() {
    var buf = window.gxTelemetryBuffer || [], eng = {}, want = { 'logic.paused': 1, 'gui.quit_menu_visible': 1, 'gui.options_open': 1, 'gui.input_enabled': 1, 'gui.modal': 1, 'gui.captor': 1, 'engine.active': 1 }, left = 7;
    for (var j = buf.length - 1; j >= 0 && j > buf.length - 800 && left > 0; j--) {
      var mm = buf[j].match(/"k":"gauge","n":"([^"]+)","v":([-0-9.e+]+)/);
      if (mm && want[mm[1]] === 1) { eng[mm[1]] = Number(mm[2]); want[mm[1]] = 0; left--; }
    }
    return eng;
  }
  function verdict(kind, detail) {
    var now = Date.now(); if (lastVerdict[kind] && now - lastVerdict[kind] < 8000) return;
    lastVerdict[kind] = now;
    try { console.warn('[gxinput] ' + kind + ' -> ' + JSON.stringify(detail)); } catch (e) {}
    try { window.gxProblem && window.gxProblem.verdict(kind, detail); } catch (e) {}   // problem report ring + toast rule
  }
  var prev = { page: 0, sdl: 0, wm: 0, used: 0 };
  var prevWin = { page: 0, sdl: 0, wm: 0, used: 0 };
  setInterval(function () {
    ingestHops();
    var d = { page: pageClicks - prev.page, sdl: hops.sdl - prev.sdl, wm: hops.wm - prev.wm, used: hops.used - prev.used };
    prev = { page: pageClicks, sdl: hops.sdl, wm: hops.wm, used: hops.used };
    var win = newClicks; newClicks = [];
    // The page counts a click the instant it happens; the engine's hop counters arrive in 1 Hz
    // telemetry batches. Judged inside one 2 s window, clicks made late in the window always look
    // lost ({page:2, sdl:0} fired 5-14 times per soak run with every press accounted for once the
    // counters settled). So "page but not SDL" is judged one window late: the PREVIOUS window's
    // clicks against what SDL reported in that window and this one.
    var lag = prevWin; prevWin = d;
    if (lag.page >= 2 && lag.sdl + d.sdl === 0) verdict('clicks reach the page but not SDL', { clicks: lag, next: d, engine: engineState(), hasFocus: document.hasFocus(), active: document.activeElement && document.activeElement.tagName });
    if (!d.page && !d.sdl) return;                       // nothing was clicked in this window
    var eng = engineState();
    var noMenu = eng['gui.quit_menu_visible'] === 0 && eng['gui.options_open'] === 0;
    var by = win.map(function (c) { return (c.outcome || '?') + (c.shell ? '/shell' : '') + (c.window ? ':' + c.route + (c.gadget ? '+gadget' : '') + ':' + c.window : ''); });
    // A press the GUI took with a gadget (button, slider, list...) or in the shell's menus is the GUI
    // WORKING, not swallowing -- a gadget inside a modal too: that is how a dialog is answered (the
    // soak's quit-confirmation YES; the modal is gone by the time the gauges are sampled). Only
    // presses taken by a plain window outside the shell, or by the mouse captor or a grab (neither
    // should exist at a fresh press), count. With no click records (an engine without GxClickTrace)
    // every swallowed press counts, as before.
    // With per-press records (GxClickTrace) the swallow verdict is judged from the records ALONE.
    // The hop counter "used" is not GUI-only -- a selection click is "used" by the selection
    // translator -- and records and counters can land in different 2 s windows, so a window with
    // counters but no records said nothing (2026-12-13 field report: a toast during normal play,
    // judged from {sdl:4, used:4} with by:[] while the presses were world selections). A press on
    // the in-game HUD's own windows (ControlBar.wnd: radar, panel backgrounds) is the HUD working.
    // So: at least 2 presses in the window, every one taken by a plain non-shell, non-HUD window or by
    // a captor/grab, and none reaching the world or a gadget. Without records (an older engine) the
    // counter rule stays as it was.
    var hud = function (c) { return /^ControlBar\\.wnd/.test(String(c.window || '')); };
    var bad = function (c) { return c.outcome === 'gui' && !c.shell && (c.route === 'captor' || c.route === 'grab' || (!c.gadget && !hud(c))); };
    var swallowed = traceSeen
      ? win.length >= 2 && win.every(bad)
      : d.sdl > 0 && d.wm > 0 && d.used === d.wm && d.used > 0;
    if (d.sdl > 0 && eng['gui.input_enabled'] === 0 && noMenu) verdict('clicks reach the engine but in-game input is disabled with no menu up (the §0o dead state)', { clicks: d, engine: eng, by: by });
    else if (swallowed && noMenu && eng['gui.modal'] !== 1) verdict('the GUI swallowed every click with no menu up (stale modal/captor?)', { clicks: d, engine: eng, by: by, trace: traceSeen });
  }, 2000);
  // event has arrived for a while, dump the state -- this is the "mouse has no effect" window.
  // NOTE logic.frame advances while the match is paused, so "sim runs" does not mean unpaused; the
  // engine: {...} block in the report is what says so.
  var lastFrame = -1, lastFrameChange = Date.now();
  setInterval(function(){
    var buf = window.gxTelemetryBuffer || [];
    for (var i = buf.length - 1; i >= 0 && i > buf.length - 40; i--) {
      var m = buf[i].indexOf('logic.frame'); if (m < 0) continue;
      var v = parseInt((buf[i].match(/"v":\\s*(\\d+)/) || [])[1], 10);
      if (!isNaN(v)) { if (v !== lastFrame) { lastFrame = v; lastFrameChange = Date.now(); } break; }
    }
    var simRunning = (Date.now() - lastFrameChange) < 3000;   // logic frames advanced in the last 3s
    var mouseIdle  = (Date.now() - lastPointer) > 4000;       // but no pointer event for 4s
    if (simRunning && mouseIdle && (Date.now() - lastReport) > 8000) {
      lastReport = Date.now();
      var r = cv.getBoundingClientRect();
      var cxp = r.left + r.width / 2, cyp = r.top + r.height / 2;
      var el = null, hit = null; try { el = document.elementFromPoint(cxp, cyp); hit = el ? (el.tagName + (el.id ? '#' + el.id : '')) : null; } catch(e){}
      // Engine-side state from the telemetry gauges (GameClient GxFrameEnd, once a second): whether the
      // match is paused, whether a menu is up, whether the SDL window thinks it has focus. These are
      // what decide if a click can do anything, and they are what the 2026-09-03 capture lacked --
      // logic.frame keeps advancing while the game is paused, so it cannot stand in for them.
      var eng = {}, want = { 'logic.paused': 1, 'gui.quit_menu_visible': 1, 'gui.options_open': 1, 'gui.input_enabled': 1, 'gui.modal': 1, 'engine.active': 1 };
      for (var j = buf.length - 1, left = 6; j >= 0 && j > buf.length - 600 && left > 0; j--) {
        var mm = buf[j].match(/"k":"gauge","n":"([^"]+)","v":([-0-9.e+]+)/);
        if (mm && want[mm[1]] === 1) { eng[mm[1]] = Number(mm[2]); want[mm[1]] = 0; left--; }
      }
      var st = { hasFocus: document.hasFocus(), active: (document.activeElement && (document.activeElement.tagName + (document.activeElement.id ? '#' + document.activeElement.id : ''))) || null,
        engine: eng,
        pointerLock: !!document.pointerLockElement, fullscreen: !!document.fullscreenElement, hidden: document.hidden,
        canvasCoversCentre: el === cv, elementAtCentre: hit,
        audio: audioContexts().map(function(a){ return a && a.state; }),
        backing: [cv.width, cv.height], css: [Math.round(r.width), Math.round(r.height), Math.round(r.left), Math.round(r.top)],
        viewport: [window.innerWidth, window.innerHeight], secSincePointer: ((Date.now() - lastPointer) / 1000) | 0 };
      try { console.warn('[gxinput] mouse idle while sim runs -> ' + JSON.stringify(st)); } catch(e){}
      try { window.gxProblem && window.gxProblem.verdict('mouse idle while sim runs', st); } catch(e){}   // recorded, never toasts
    }
  }, 1000);
})();
// Load screens and campaign movies draw in a loop that never returns to the worker's event loop, so
// the browser would not show those frames. The engine posts each one here (GameEngine.cpp,
// wasm_present_blocking_frame) and null once its normal frame loop draws again.
window.gxBlockingFrame = (function(){
  var over = null, ctx = null, game = document.getElementById('canvas');
  return function(bitmap){
    if (!bitmap) { if (over) { over.remove(); over = ctx = null; } return; }
    if (!over) {
      over = document.createElement('canvas'); over.id = 'gxblocking';
      // A manual popover is in the top layer, so it also shows above a canvas that is fullscreen.
      if (over.showPopover) over.popover = 'manual';
      over.style.cssText = 'position:fixed;margin:0;padding:0;border:0;max-width:none;max-height:none;pointer-events:none;background:#000';
      game.after(over); ctx = over.getContext('bitmaprenderer');
    }
    if (over.showPopover) {
      var full = document.fullscreenElement === game, open = over.matches(':popover-open');
      over.style.display = 'block';
      if (full && !open) over.showPopover(); else if (!full && open) over.hidePopover();
    }
    var r = game.getBoundingClientRect();
    over.style.left = r.left + 'px'; over.style.top = r.top + 'px';
    over.style.width = r.width + 'px'; over.style.height = r.height + 'px';
    over.width = bitmap.width; over.height = bitmap.height;
    ctx.transferFromImageBitmap(bitmap);
  };
})();
// The engine fprintf's thousands of debug lines/sec to stderr. Routing every one to
// console.error makes DevTools capture a stack per line and hang the game the moment
// F12 opens. Keep only real errors/warnings on the console; drop the routine spam.
var Module={canvas:document.getElementById('canvas'), arguments:${mapArg},
  print:function(t){},
  printErr:function(t){ if(/error|fatal|fail|warn|exception|abort/i.test(t)${tagTest}) { console.error(t);
    try { window.gxProblem && window.gxProblem.engineLine(t); } catch(e){} } },
  // Emscripten calls this when the module aborts; the problem report records it and offers a report.
  onAbort:function(w){ try { window.gxProblem && window.gxProblem.engineAbort('Module aborted: ' + w); } catch(e){} }};
</script>
<!-- MP transport bridge: define window.gxNet on the main thread before the engine,
     so WebUDP.cpp's MAIN_THREAD_EM_ASM(gxNet.bind/send/recv) resolve during LAN play. -->
<script src="${mpPrefix}netbridge.js"></script>
<script src="${mpPrefix}signaling.js"></script>
${controlTag}${brokerTag}${iceTag}<script src="${mpPrefix}lobby.js"></script>
<script>
(function(){
  var stat=document.getElementById('mpstat'), key=document.getElementById('mpkey');
  var bar=document.getElementById('mpbar');
  // Collapsed by default; the ⚔ MP button expands the host/join controls on demand.
  document.getElementById('mptoggle').onclick=function(){ bar.classList.toggle('collapsed'); };
  // About panel: a toggle, closed again by its own button, Escape, or a click elsewhere. Clicks on
  // it must not reach the game canvas (SDL listens on the canvas, and these overlays sit above it).
  (function(){
    var ab = document.getElementById('gxabout'), btn = document.getElementById('gxaboutbtn');
    btn.onclick = function(e){ e.stopPropagation(); ab.hidden = !ab.hidden; };
    document.getElementById('gxaboutclose').onclick = function(){ ab.hidden = true; };
    document.getElementById('gxreportbtn').onclick = function(){
      ab.hidden = true;
      if (window.gxProblem) window.gxProblem.openDialog(); else console.error('[gx] problem-report.js not loaded');
    };
    if (window.gxSaveBackup) window.gxSaveBackup.wire(document);
    else window.addEventListener('load', function(){ if (window.gxSaveBackup) window.gxSaveBackup.wire(document); else console.error('[gx] save-backup.js not loaded'); });
    ab.addEventListener('pointerdown', function(e){ e.stopPropagation(); });
    document.addEventListener('pointerdown', function(e){ if (!ab.hidden && !ab.contains(e.target) && e.target !== btn) ab.hidden = true; }, true);
    window.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !ab.hidden) ab.hidden = true; }, true);
    // BYO only. The engine is already running on the old files, so a change that touched them
    // (installed / deleted) reloads to boot from what is stored now; closed / cancelled leave the game alone.
    var mg = document.getElementById('gxmanage');
    if (mg) mg.onclick = function(){
      ab.hidden = true;
      if (!window.GXByo || !window.GXByo.openManage) { console.error('[byo] Manage: GXByo not loaded'); return; }
      window.GXByo.openManage().then(function(r){
        if (r && (r.action === 'installed' || r.action === 'deleted')) location.reload();
      }, function(e){ console.error('[byo] Manage failed: ' + (e && e.message)); });
    };
  })();
  function ready(){
    if(!window.gxLobby||!window.gxGenRoomKey){ return setTimeout(ready,150); }
    var nameIn=document.getElementById('mpname'), info=document.getElementById('mpinfo'), copyBtn=document.getElementById('mpcopy');
    try{ nameIn.value=localStorage.getItem('gx-mp-name')||''; }catch(e){}
    nameIn.onchange=function(){ try{ localStorage.setItem('gx-mp-name', nameIn.value.trim()); }catch(e){} };
    // Who we are connected to, and how it was verified: the host code is the thing to compare;
    // names are labels anyone can type (docs/SECURITY-MP.md). #mpinfo is the PERSISTENT line: unlike
    // the status text it is never replaced by progress messages, so the verification state stays on
    // screen for the whole session. The peer count sits beside it. An unverified host is styled
    // apart (amber, bold) and says what to do about it.
    var peerCount=0;
    function showInfo(){
      var L=gxLobby, code=L.hostCode, t='', cls='', pc=peerCount>0?' · peers '+peerCount:'';
      if (L.role==='host' && code) t='host code '+code+(L.myName?' · '+L.myName:'')+pc;
      else if (L.role==='join' && L.hostSig && code) {
        t=(L.hostName?'connected to '+L.hostName+' · ':'connected · ')+'host code '+code;
        if (L.hostVerifiedBy) { t+=' ✓ verified by '+(L.hostVerifiedBy==='link'?'invite link':'host code'); cls='mpok'; }
        else { t+=' ⚠ NOT verified: compare this code with the host'; cls='mpwarn'; }
        t+=pc;
      }
      else if (L.role==='join' && L.joinProblem==='version') { t='⚠ different game version: reload this page, then join again'; cls='mpbad'; }
      else if (L.role==='join' && L.joinProblem==='mismatch') { t='⚠ no host matches code '+code+': check it with the host'; cls='mpbad'; }
      else if (L.role==='join' && code) t='waiting for a host with code '+code;
      info.textContent=t; info.className=cls;
      // The tooltip carries the issue #38 facts (connect time, direct vs relayed path, broker)
      // without changing the persistent line players read: hover #mpinfo, or run gxMpReportText()
      // in the console for the paste-ready report. connectionSummaryText reads cached getStats
      // only, so this never blocks on stats collection.
      var extra=(L.connectionSummaryText||function(){return '';}).call(L);
      info.title=t+(extra?' - '+extra:'');
    }
    function setStat(t){ stat.textContent=t; stat.title=t; }
    gxLobby.onStatus=function(t){ setStat(t); showInfo(); };
    // Turn the ⚔ MP button green once browsers are linked; the count goes in #mpinfo, so it does
    // not erase the connected/verified message the status line carries.
    gxLobby.onPeers=function(n){ peerCount=n; bar.classList.toggle('peers', n>0); showInfo(); };
    // Link quality was computed by the lobby every 2 s and thrown away here: wire it so the
    // tooltip refreshes with fresh RTT/path instead of only on status changes.
    gxLobby.onQuality=function(){ showInfo(); };
    // Stamp the room into the address bar so the current URL is a shareable invite link. A host's
    // link also carries its certificate fingerprint (hfp) and, as a label, its name (hn): a joiner who
    // opens it accepts only that host (docs/SECURITY-MP.md). hfp is public, not a secret; it only
    // has to arrive unaltered. The host code is the same check in a form people can read out.
    function inviteQuery(k, fp, hn){
      return '?room='+k+(fp?'&hfp='+String(fp).replace(/:/g,''):'')+(hn?'&hn='+encodeURIComponent(hn):'');
    }
    function shareable(k, fp, hn){ try{ history.replaceState(null,'',location.pathname+inviteQuery(k, fp, hn)); }catch(e){} }
    function linkParams(k){
      try{ var u=new URLSearchParams(location.search);
           if (gxNormalizeRoomKey(u.get('room')||'')!==k) return {};
           return { hfp: u.get('hfp'), code: u.get('hc'), hn: u.get('hn') }; }catch(e){ return {}; }
    }
    document.getElementById('mphost').onclick=function(){
      var k=gxParseJoinInput(key.value).room||gxGenRoomKey(), nm=nameIn.value.trim(); key.value=k; shareable(k);
      // Not "hosting" yet: the host code is the fingerprint of the tab's certificate, which exists
      // only once host() has made it. Announcing hosting (or offering Copy invite) before that
      // would show a room with no code to hand out.
      setStat('starting room '+k+'…');
      gxLobby.host(k, { name: nm }).then(function(){
        shareable(k, gxLobby.myFp, nm); copyBtn.hidden=false; showInfo();
        setStat('hosting '+k+' — share the invite, or the room key and host code');
      }, function(e){ setStat(''+e); });
    };
    copyBtn.onclick=function(){
      var url=location.origin+location.pathname+inviteQuery(gxLobby.key, gxLobby.myFp, gxLobby.myName);
      var done=function(){ setStat('invite copied — or tell them: room '+gxLobby.key+', code '+gxLobby.hostCode); };
      try{ navigator.clipboard.writeText(url).then(done, function(){ key.value=url; key.select(); done(); }); }
      catch(e){ key.value=url; key.select(); done(); }
    };
    document.getElementById('mpjoin').onclick=function(){
      var p=gxParseJoinInput(key.value);
      if(!p.room){ setStat('enter a room key (XXXX-XXXX), optionally with the host code, or paste an invite link'); return; }
      // A fingerprint from the page URL applies only when it agrees with any code in the box: a code
      // the player typed is never overridden by a hidden one (and lobby.join refuses a disagreement).
      var lp=linkParams(p.room), lfp=lp.hfp&&gxNormalizeFp(lp.hfp);
      var hfp=p.hfp||(lfp&&(!p.code||gxHostCode(lfp)===p.code)?lfp:null), code=p.code||lp.code||null;
      shareable(p.room, hfp); setStat('joining '+p.room+'…');
      gxLobby.join(p.room, { hfp: hfp, code: code }, { name: nameIn.value.trim() }).catch(function(e){setStat(''+e);});
    };
    // Shareable invite: opening the game with ?room=… pre-fills the room (and a host code given as
    // &hc=) and opens the MP bar, so a shared link is one click ('Join') from the host's room.
    try {
      var u0 = new URLSearchParams(location.search), rk = gxNormalizeRoomKey(u0.get('room')||'');
      if (rk) {
        // Show the code the link will actually ENFORCE: derived from its fingerprint when it has one.
        var lfp = gxNormalizeFp(u0.get('hfp')||'');
        var hc = lfp ? gxHostCode(lfp) : gxNormalizeHostCode(u0.get('hc')||''), hn = (u0.get('hn')||'').slice(0,24);
        key.value = rk + (hc ? ' ' + hc : '');
        bar.classList.remove('collapsed');
        setStat('click Join to enter '+rk+(hn?' (host: '+hn+')':'')+(hc?' — host code '+hc+' will be verified':''));
      }
    } catch(e){}
  }
  ready();
})();
</script>
${engineTags}`;
}
