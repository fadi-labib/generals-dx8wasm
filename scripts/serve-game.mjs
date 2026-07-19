// SPDX-License-Identifier: GPL-3.0-only
// Serve the wasm GeneralsX build for a REAL browser, with the COOP/COEP headers
// that SharedArrayBuffer (pthreads) requires. Open the printed URL in Chrome to
// see the menu. Run scripts/pack-assets.sh first to produce the asset bundle.
//   node scripts/serve-game.mjs   ->   http://127.0.0.1:8100
import { createServer } from 'node:http';
import { statSync, existsSync, createReadStream } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const bd = join(repo, 'build', 'wasm-engine', 'GeneralsMD');
const port = Number(process.env.PORT || 8100);
const MIME = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.data': 'application/octet-stream' };

if (!existsSync(join(bd, 'GeneralsXZH.js'))) { console.error('build not found - run scripts/build-engine.sh z_generals'); process.exit(1); }
if (!existsSync(join(bd, 'assets.js'))) console.warn('assets.js missing - run scripts/pack-assets.sh (menu needs game data)');

// Optional: launch straight into a skirmish instead of the menu.
//   MAP='Maps\Alpine Assault.map' node scripts/serve-game.mjs
// The map must be in the cached map list (e.g. Alpine Assault, Armored Fury).
// EXTRA passes extra engine flags (space-separated), e.g. EXTRA='-stress' to make
// the -file skirmish a Brutal-AI + big-cash battle (headless slowdown repro).
const extraArgs = process.env.EXTRA ? process.env.EXTRA.split(' ').filter(Boolean) : [];
const argList = process.env.MAP ? ['-file', process.env.MAP, ...extraArgs] : extraArgs;
const mapArg = JSON.stringify(argList);

const html = `<!doctype html><meta charset=utf-8><title>GeneralsX (wasm)</title>
<style>html,body{margin:0;height:100%;overflow:hidden;background:#111}
/* Canvas fills the viewport; SDL sets the backing store to the same viewport at startup
   and the engine's internal resolution is injected to match (see SDL3Main.cpp). All three
   coordinate spaces (canvas CSS box, backing store, internal res) coincide, so the
   browser's CSS->backing mouse scaling is exact — matching Generals-WebAssembly's shell. */
canvas{display:block;width:100vw;height:100vh;background:#000;outline:none}
#mpbar{position:fixed;top:6px;right:6px;z-index:10;font:12px system-ui,sans-serif;
  background:#000a;color:#fff;padding:6px 8px;border-radius:5px;display:flex;gap:5px;align-items:center}
#mpbar input{width:88px;text-transform:uppercase;font:12px monospace}
#mpbar button{font:12px system-ui;cursor:pointer}
#mpstat{opacity:.85;max-width:220px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}</style>
<canvas id=canvas tabindex=0></canvas>
<!-- Multiplayer room rendezvous overlay: establishes the WebRTC mesh + window.gxNet
     BEFORE you enter the game's in-game LAN lobby, which then runs unchanged over it
     (WebUDP.cpp answers Bind/Write/Read from gxNet). Host generates a key if blank. -->
<div id=mpbar>
  <input id=mpkey placeholder="ROOM-KEY" maxlength=9 autocomplete=off spellcheck=false>
  <button id=mphost>Host</button><button id=mpjoin>Join</button>
  <span id=mpstat>MP: idle</span>
</div>
<script>
// Browser autoplay policy starts every WebAudio context suspended until a user gesture.
// The engine (OpenAL over Web Audio) creates its context during boot, before any click,
// so it stays muted. Track every AudioContext the engine makes and resume them on the
// first interaction — backend-agnostic and harmless if the runtime already auto-resumes.
(function(){
  var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
  var ctxs = [];
  function Wrapped(){ var c = Reflect.construct(AC, arguments); ctxs.push(c); return c; }
  Wrapped.prototype = AC.prototype;
  window.AudioContext = window.webkitAudioContext = Wrapped;
  function resume(){ ctxs.forEach(function(c){ if (c.state === 'suspended') c.resume().catch(function(){}); }); }
  ['pointerdown','keydown','touchstart','click'].forEach(function(ev){
    window.addEventListener(ev, resume, { capture:true });
  });
})();
// Browser input capture for the game canvas. (1) Suppress the context menu so a
// RIGHT-click reaches SDL as SDL_BUTTON_RIGHT -> GWM_RIGHT_DOWN: this is the engine's
// default radar-recenter gesture (LeftHUDInput) and every RTS right-click command;
// without it the browser menu eats the event and the camera never jumps. (2) Keep
// keyboard focus on the canvas and stop the browser from consuming the camera-scroll
// navigation keys (arrows) so LookAtTranslator receives them. preventDefault only
// (never stopPropagation) so SDL's own window listeners still get every event.
(function(){
  var cv = document.getElementById('canvas'); if (!cv) return;
  cv.addEventListener('contextmenu', function(e){ e.preventDefault(); }, { capture:true });
  cv.setAttribute('tabindex','0');
  function focusCanvas(){ try { cv.focus(); } catch(e){} }
  ['pointerdown','mousedown','touchstart'].forEach(function(ev){
    cv.addEventListener(ev, focusCanvas, { capture:true });
  });
  window.addEventListener('load', focusCanvas);
  var nav = { 37:1, 38:1, 39:1, 40:1, 32:1 };   // arrows + space (camera scroll / pause)
  window.addEventListener('keydown', function(e){ if (nav[e.keyCode]) e.preventDefault(); }, { capture:true });
})();
// The engine fprintf's thousands of debug lines/sec to stderr. Routing every one to
// console.error makes DevTools capture a stack per line and hang the game the moment
// F12 opens. Keep only real errors/warnings on the console; drop the routine spam.
var Module={canvas:document.getElementById('canvas'), arguments:${mapArg},
  print:function(t){},
  printErr:function(t){ if(/error|fatal|fail|warn|exception|abort/i.test(t)) console.error(t); }};
</script>
<!-- MP transport bridge: define window.gxNet on the main thread before the engine,
     so WebUDP.cpp's MAIN_THREAD_EM_ASM(gxNet.bind/send/recv) resolve during LAN play. -->
<script src="/mp/netbridge.js"></script>
<script src="/mp/signaling.js"></script>
<script src="/mp/lobby.js"></script>
<script>
(function(){
  var stat=document.getElementById('mpstat'), key=document.getElementById('mpkey');
  function ready(){
    if(!window.gxLobby||!window.gxGenRoomKey){ return setTimeout(ready,150); }
    gxLobby.onStatus=function(t){ stat.textContent='MP: '+t; };
    gxLobby.onPeers=function(n){ stat.textContent='MP: peers '+n; };
    document.getElementById('mphost').onclick=function(){
      var k=gxNormalizeRoomKey(key.value)||gxGenRoomKey(); key.value=k;
      stat.textContent='MP: hosting '+k+'…'; gxLobby.host(k).catch(function(e){stat.textContent='MP: '+e;});
    };
    document.getElementById('mpjoin').onclick=function(){
      var k=gxNormalizeRoomKey(key.value);
      if(!k){ stat.textContent='MP: enter a XXXX-XXXX key'; return; }
      stat.textContent='MP: joining '+k+'…'; gxLobby.join(k).catch(function(e){stat.textContent='MP: '+e;});
    };
  }
  ready();
})();
</script>
<script src="assets.js"></script>
<script src="GeneralsXZH.js"></script>`;

createServer((q, s) => {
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
  const f = join(bd, p);
  let st; try { st = statSync(f); } catch { s.writeHead(404).end(); return; }
  s.writeHead(200, { 'Content-Type': MIME[f.slice(f.lastIndexOf('.'))] || 'application/octet-stream', 'Content-Length': st.size });
  createReadStream(f).pipe(s);
}).listen(port, '127.0.0.1', () => console.log(`GeneralsX wasm: http://127.0.0.1:${port}  (open in Chrome)`));
