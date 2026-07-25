// SPDX-License-Identifier: GPL-3.0-only
// Emit a self-contained static site (dist/) that runs GeneralsX wasm on ANY static host
// (GitHub Pages, itch.io, object storage) — no server code required. A bundled COI service
// worker injects the COOP/COEP headers that pthreads/SharedArrayBuffer need, so the game
// works even on hosts that can't set response headers. The private MQTT relay isn't
// available on a static host, so multiplayer signaling falls back to the public brokers.
//
//   node scripts/build-static.mjs            -> dist/GeneralsMD/
//   npx serve dist  (or any static server)   -> open /GeneralsMD/
//
// The 2.1GB asset bundle is SYMLINKED, not copied. For a real deployment, either upload the
// asset bundle too, or (preferred, licensing-safe) wire the BYO-assets OPFS flow (F slice 2).
import { writeFileSync, mkdirSync, copyFileSync, existsSync, symlinkSync, rmSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gameHtml } from '../web/game-html.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const bd = join(repo, 'build', 'wasm-engine', 'GeneralsMD');
const out = join(repo, 'dist', 'GeneralsMD');

if (!existsSync(join(bd, 'GeneralsXZH.js'))) {
  console.error('build not found - run scripts/build-engine.sh z_generals first'); process.exit(1);
}

// BYO=1 emits a bring-your-own-assets build: it ships NO game data (licensing-safe) and the
// player supplies their own install once via a first-run folder picker (web/byo-assets.js,
// stored in OPFS). Default: bundle the packed assets (assets.js + assets.data) as usual.
const byo = !!process.env.BYO;

rmSync(join(repo, 'dist'), { recursive: true, force: true });
mkdirSync(join(out, 'mp'), { recursive: true });

// Static page: MP scripts under a copied mp/ dir, public-broker fallback, COI service worker.
writeFileSync(join(out, 'index.html'),
  gameHtml({ arguments: [], mpPrefix: 'mp/', localBroker: false, coiServiceWorker: true, byoAssets: byo }));

copyFileSync(join(repo, 'web', 'coi-serviceworker.js'), join(out, 'coi-serviceworker.js'));
for (const f of ['netbridge.js', 'signaling.js', 'lobby.js'])
  copyFileSync(join(repo, 'web-mp', f), join(out, 'mp', f));

// Engine outputs (always).
for (const f of ['GeneralsXZH.js', 'GeneralsXZH.wasm'])
  copyFileSync(join(bd, f), join(out, f));

if (byo) {
  copyFileSync(join(repo, 'web', 'byo-assets.js'), join(out, 'byo-assets.js'));
  console.log('BYO build — no game data shipped; players import their own Zero Hour folder on first run.');
} else {
  copyFileSync(join(bd, 'assets.js'), join(out, 'assets.js'));
  // Mouse-cursor bundle (small; the page loads cursors.js alongside assets.js).
  for (const f of ['cursors.js', 'cursors.data'])
    if (existsSync(join(bd, f))) copyFileSync(join(bd, f), join(out, f));
  // Asset bundle: symlink the multi-GB data (copying it would double disk use). A real
  // deploy uploads the actual file; the symlink is for local static-server testing.
  const dataSrc = join(bd, 'assets.data');
  if (existsSync(dataSrc)) {
    const gb = (statSync(dataSrc).size / 1e9).toFixed(2);
    symlinkSync(dataSrc, join(out, 'assets.data'));
    console.log(`symlinked assets.data (${gb} GB) — replace with the real file for deployment`);
  } else {
    console.warn('assets.data missing - run scripts/pack-assets.sh (page will not boot without it)');
  }
}

console.log(`static site written to ${out}`);
console.log('test:  (cd dist && python3 -m http.server 8200)  then open http://127.0.0.1:8200/GeneralsMD/');
