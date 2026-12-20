# Distributing GeneralsX wasm (hosting + bring-your-own-assets)

How to deploy the browser build so other people can play. Two independent concerns: **hosting
the engine** (small, ours to share) and **the game data** (2.1GB, retail, NOT ours to
redistribute). Sub-project F of the web roadmap.

## Build a static site

```
scripts/build-engine.sh z_generals     # engine -> build/wasm-engine-rel (deploy that build)
scripts/pack-assets.sh                  # (bundled-assets mode only) -> assets.{js,data}
node scripts/build-static.mjs           # -> dist/GeneralsMD/   (bundled assets)
BYO=1 node scripts/build-static.mjs     # -> dist/GeneralsMD/   (no data; players supply their own)
```

### Cutting a release

Replays only re-simulate on the exact engine build that recorded them, so every release's engine
files are kept forever. After `gh release create <tag> ...`, run:

```
scripts/release-archive.sh <tag> dist
```

It attaches `engine-<game>-<engine>-<dx8wasm>.tar.gz` (engine files + `build.json`, never game data) to the release,
verifies the asset is listed with the same size, and copies it plus a `.sha256` to
`$GX_BUILD_ARCHIVE` (default `~/gx-dataset/builds/`). The release is not done until it passes.

**A build that collects gameplay data (`DATASET_RELAY_URL` set) is never deployed without its
archive.** `build-static.mjs` prints the archive such a build needs and the exact
`release-archive.sh` command. Before deploying `dist` to Vercel, this must pass:

```
scripts/check-archive.sh dist
```

It exits 0 only if `$GX_BUILD_ARCHIVE` holds `engine-<game>-<engine>-<dx8wasm>.tar.gz` for the build
stamp in `dist/GeneralsMD/index.html`, its `.sha256` matches, and the `GeneralsXZH.wasm` inside it is
byte-identical to `dist/GeneralsMD/GeneralsXZH.wasm`. Otherwise it exits 1 and says what is wrong:
do not deploy.

Test locally on a plain static server (no special headers needed — see COI note):

```
cd dist && python3 -m http.server 8200      # open http://127.0.0.1:8200/GeneralsMD/
```

## Cross-origin isolation (why it works on any host)

The engine uses `SharedArrayBuffer` + pthreads, which the browser only enables when the page
is **cross-origin isolated** (`COOP: same-origin` + `COEP: require-corp`). Many free static
hosts can't set response headers, which would break the game. `web/coi-serviceworker.js`
(bundled into `dist/` by `build-static.mjs`) injects those headers **client-side**, so the
build is `crossOriginIsolated` on GitHub Pages, itch.io, object storage, etc. — verified by
booting from a header-less `python -m http.server`.

If your host *can* set headers, sending real COOP/COEP is slightly better (avoids the service
worker's one-time reload) but not required.

## Game data: two options

**A. Bundled assets** (default `build-static.mjs`). `assets.{js,data}` (~2.1GB) are served
alongside the engine. Fine for a private deployment of *your own* copy. `assets.data` is served
`immutable` so repeat visits don't re-download it. Do **not** publicly redistribute retail data.

**B. Bring-your-own-assets** (`BYO=1`, licensing-safe for public hosting). The site ships **no
game data**. On first run the player is asked to select their installed *Command & Conquer
Generals: Zero Hour* folder; `web/byo-assets.js` reads the needed `.big` archives (+ loose
`Data\Scripts`) via the File System Access API, stores them in **OPFS** (origin-private,
persistent), and on every later load mounts them into the engine's in-memory filesystem at the
same paths the bundle would have used. Nothing is uploaded; the data never leaves the machine.

- The first run is a wizard: it checks the browser, scans the chosen folder, and offers
  Skirmish / Full game with sizes measured from that install. Every later boot verifies the
  installed files against a manifest (`.gx-manifest.json`) by byte size — it catches a file
  evicted or truncated mid-write, but does not detect a right-length file with wrong contents —
  and offers a repair that re-imports only the damaged files instead of a full re-import. Installs
  made before the wizard shipped are adopted, not re-imported.
- **On-demand reads serve the archives from OPFS instead of copying them into memory, and are now
  the default (`?opfs=0` is the escape hatch).** Same data, same paths, but nothing is duplicated
  into the engine's in-memory filesystem: an I/O worker holds the OPFS handles and the engine reads
  ranges through it. Measured on the retail set (1.11 GB, 14 archives, boot to menu): archive bytes
  resident in the wasm heap **1133 MiB → 0**, whole-browser Pss **1892 → 807 MiB**. If anything
  about it fails — no cross-origin isolation, no worker, a missing engine export — the page falls
  back to the old in-RAM mount and boots exactly as before. Verified by
  `web-runtime/opfs-archive-test.mjs`, which asserts on read counters rather than on the game
  booting, precisely because the fallback boots too. Not yet tried on a phone or on iOS Safari.
- Requires a Chromium browser — but the hard dependency is narrower than that sounds: only the
  *import step* needs `showDirectoryPicker`, which Firefox and Safari refuse to implement by
  published vendor position (security stance on pages opening local folders). OPFS itself, the
  sync-handle reads, and the engine's `SharedArrayBuffer` are all supported there; the bundled
  path (Option A) is untested in those browsers rather than blocked. Known limitation, accepted —
  the why and the cost of lifting it are in [`OPEN-ITEMS.md`](OPEN-ITEMS.md) §4f. ~2.1GB of OPFS
  quota (desktop).
- The folder must contain the Zero Hour archives (`INIZH.big`, `MapsZH.big`, …); the base
  Generals archives (`maps.big`, `W3D.big`, …) are found in a `ZH_Generals/` or `Generals/`
  subfolder if present. Both are needed (ZH is an expansion over base — see
  `docs/ARCHIVE-PRECEDENCE-wasm.md`).

## Multiplayer on a static host

The in-game room-code multiplayer (ROOM-KEY / Host / Join) needs a signaling relay for the
initial handshake (once WebRTC connects, the match is peer-to-peer). The dev server runs its
own private relay; a static host has none, so signaling **falls back to the public MQTT
brokers** in `web-mp/signaling.js` — fine for playing with friends, but shared/rate-limited.

For a controlled, reliable, private deployment, run your **own** broker:
```
PORT=8300 HOST=0.0.0.0 node web-mp/broker-server.mjs      # ws://…:8300/mqtt
node web-mp/broker-test.mjs                                # round-trip self-test -> PASS
```
Front it with TLS (`wss://` — browsers require it from an https page), then bake it into the
static build. This used to mean hand-editing the emitted page; it is now a build flag:

```
BROKER=wss://broker.example.com/mqtt BYO=1 node scripts/build-static.mjs   # prefer yours, keep public fallback
BROKER_ONLY=1 BROKER=wss://…/mqtt BYO=1 node scripts/build-static.mjs      # yours ONLY, no public brokers
```

Which one to pick is a real decision, not a default. Plain `BROKER=` *prepends* yours and leaves
the public brokers as backup, so a rendezvous still works if your broker is down — but it means
players may contact a third party you do not control. `BROKER_ONLY=1` removes them entirely: no
outside dependency, no fallback either. The build prints which it did, and refuses
`BROKER_ONLY=1` with no `BROKER` (that would leave the page unable to rendezvous at all).

Verified end to end by `node web-runtime/static-broker-test.mjs` (in the `CI_HEAVY=1` list): it
builds a `BROKER_ONLY=1` export, serves it with **no** COOP/COEP headers the way a real static
host does, and asserts two peers meet — witnessed both by the mesh forming with the public list
removed and by the broker's own topic log (`GX_BROKER_VERBOSE=1`).

### TURN / STUN for a static host

Across NATs the browsers need STUN, and a TURN relay when no direct path exists. By default the
page uses public STUN (Google, Cloudflare) plus the **shared free "Open Relay" TURN** from
`web-mp/signaling.js`, which uses public credentials and is best effort. Fine for testing; for a
public launch run your own (coturn, or a provider) and bake it in at build time, the same way as `BROKER`:

```
TURN_URLS=turn:turn.example.com:3478,turns:turn.example.com:5349 \
TURN_USERNAME=user TURN_CREDENTIAL=secret \
  BYO=1 node scripts/build-static.mjs
STUN_URLS=stun:turn.example.com:3478 ...   # optional: replaces the default public STUN list
```

- `TURN_URLS` (comma-separated `turn:` / `turns:` URLs) needs `TURN_USERNAME` and `TURN_CREDENTIAL`;
  a typo or a missing half fails the build. When set, the shared `openrelayproject` entries are
  **not** in the page's `gxNetConfig.iceServers` (they are not kept as a fallback). The script still
  carries them as defaults in `mp/signaling.js`; the page config removes them before any connection.
- `STUN_URLS` replaces the default public STUN servers.
- The build prints a warning when it uses the default shared TURN and/or the public MQTT brokers.
- `scripts/serve-game.mjs` honours the same four variables.

**A static credential is public.** `TURN_USERNAME` / `TURN_CREDENTIAL` end up in the page's
JavaScript, so every visitor can read them and can use your relay with them, including to relay
unrelated traffic at your bandwidth cost. That is acceptable for a private group or a trial. For a
public launch the follow-up is short-lived credentials minted per visitor from your TURN
provider's API (not implemented here).

## Status

- Static hosting via COI service worker — **done & verified** (parent `796850e`).
- BYO-assets loader — **done, opt-in** (parent `b9d7d1f`); first-run UI + isolation verified
  headless; the folder-pick → OPFS → boot path needs a real game folder to verify end to end.
- Remaining F polish: smaller "lite" download profile, touch controls.

---

## The skirmish-only build

A lean variant where **skirmish is the whole game**. Nothing a player can click leads somewhere
unfinished, and it needs none of the ~282 MB cinematic reel.

```bash
BUILD_TYPE=Release scripts/build-engine.sh z_generals
SKIRMISH_ONLY=1 GX_BUILD_DIR=build/wasm-engine-release BYO=1 node scripts/build-static.mjs
```

| | |
|---|---|
| **Kept** | Skirmish (147 maps, all factions, `-aidifficulty`), Multiplayer (LAN over WebRTC), Options, Credits, Exit |
| **Hidden** | Campaign (faction picks + continue/save rows), Generals Challenge, Load Game, Replays, WorldBuilder, Online (GameSpy) |
| **Forced off** | Intro logo, sizzle reel, mission cinematics |

**Why LAN stays.** In Generals, multiplayer *is* skirmish — the same maps and the same
game-options menu, with human opponents instead of AI. Campaign is the mode that genuinely
differs, and the one whose mission-to-mission progression is unverified. To drop LAN as well,
hide `buttonMultiPlayer` alongside the others in `MainMenuInit`/`MainMenuUpdate`.

For local testing without a static build:

```bash
GX_BUILD_DIR=build/wasm-engine-release EXTRA='-skirmishonly' node scripts/serve-game.mjs
```

Verified by real-GPU capture: `SOLO PLAY / MULTIPLAYER / OPTIONS / CREDITS / EXIT GAME`, evenly
spaced with no gap where Load was. The submenu contents are reasoned, not captured — synthetic
clicks hover but do not activate SDL buttons.
