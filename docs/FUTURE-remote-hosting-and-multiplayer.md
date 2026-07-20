# Future work — remote hosting + online multiplayer

Design captured 2026-07-18. Goal: host the wasm build so remote clients can play, with a
copyright-clean asset model, and enable online multiplayer.

> **Status update 2026-07-20 — the multiplayer half is realized.** Online multiplayer works
> browser↔browser: a full 2-player LAN match runs over a WebRTC mesh, verified end-to-end. The
> signaling server is now a **private MQTT-over-WebSocket broker built into `serve-game.mjs`**
> (no separate service to stand up for local/self-hosting). See **[MULTIPLAYER.md](MULTIPLAYER.md)**
> for the working design and **[RESULTS-2026-07-20-multiplayer-and-video.md](RESULTS-2026-07-20-multiplayer-and-video.md)**.
> **Video is NOT stubbed** — Bink cinematics decode + render on wasm; see **[VIDEO.md](VIDEO.md)**.
> Still future: the **BYO-assets client loader** (below) — assets are a server-side bundle today.

## Distribution model: host the code, BYO data

- **Server hosts only the engine: ~8 MB wasm + ~0.3 MB JS + a tiny HTML/net-bridge ≈ ~2.8 MB gzipped
  over the wire** (brotli ~2 MB). This is the *entire* game program (renderer, logic, AI, pathfinding,
  particles, UI, D3D8→WebGL layer, FreeType/SDL3/zlib). Downloads in seconds, cached after.
- **Client brings their own retail data** (they own the game) → sidesteps copyright entirely. Never
  served from us.
- **How the client supplies data:** browser `File System Access API` (`showDirectoryPicker()`) → user
  picks their install folder ONCE (works for a Steam install dir, EA App, or CD install — the page
  can't pull from Steam directly, only read an existing local folder). Read the `.big` archives into
  the wasm FS; cache in **OPFS** (persistent browser storage) so it's a one-time pick, not a
  re-download per visit. (The fork already uses an OPFS `build.data` pattern.)

## Asset sizes (client-local, not server bandwidth)

Whole retail install here = 2.8 GB, but that is NOT all needed:
- `.big` archives (the real assets) = **2.1 GB**
- `.bik` cutscene movies = ~0.7 GB → **optional** (video WORKS on web — Bink decodes via FFmpeg; see
  [VIDEO.md](VIDEO.md). Off by default to keep the bundle lean; `MOVIES=1` bundles them.)
- native exe/dll/redist = small → **not needed** (replaced by wasm)

Playable tiers (from the .big set):
- **~1.2 GB minimum** = Textures ~530MB + Models(W3D) ~357MB + Terrain+Maps ~115MB + INI/UI/strings
  ~130MB. Renders + plays skirmish (this is the current `IN_GAME=1` bundle).
- **~2.1 GB full** = above + Speech ~500MB + SFX ~300MB + Music ~185MB.

Current `scripts/pack-assets.sh` builds a preloaded `assets.{data,js}` bundle (server-side). For the
BYO model, replace that with a client-side loader that reads the user's `.big` files into MEMFS/OPFS
instead of preloading a server-hosted bundle.

## Hosting requirements (hard)

1. **COOP/COEP headers (mandatory)** — pthreads/SharedArrayBuffer need cross-origin isolation:
   `Cross-Origin-Opener-Policy: same-origin` + `Cross-Origin-Embedder-Policy: require-corp`
   (serve-game.mjs already sets these, lines 49-50). Rules out hosts that can't set headers.
2. **HTTPS** — SharedArrayBuffer needs a secure context (localhost exempt).
3. Minimal Caddy recipe:
   ```
   your-domain.com {
       root * /path/to/GeneralsMD
       header Cross-Origin-Opener-Policy same-origin
       header Cross-Origin-Embedder-Policy require-corp
       header /assets* Cache-Control "public, max-age=31536000, immutable"
       file_server
   }
   ```

## Online multiplayer — mostly solved in the reference fork

**KEY:** `~/projects/personal/Generals-WebAssembly` already implemented web networking:
`Core/GameEngine/Source/GameNetwork/WebUDP.cpp` (~197 lines) — a drop-in Emscripten replacement for
the game's single UDP socket that bridges it to a **WebRTC DataChannel peer-mesh (with relay
fallback)** via a JS bridge (`gxNet`). `udp.cpp` is `#ifndef __EMSCRIPTEN__`-guarded (line 36) so
WebUDP takes over on web, and the **entire rest of the MP stack runs unchanged** — LAN lobby, host
discovery (broadcast 255.255.255.255 → all peers in room), ConnectionManager, lockstep sync. GPL,
reusable.

Why it fits: Generals is **deterministic lockstep** — clients exchange only input commands (~KB/s
per player), never game state → ideal for browser P2P. All web clients run the SAME wasm binary, so
cross-machine float determinism is EASIER than native cross-platform. Desync CRC checks already exist
(the `generateForMP` CRC — see slowdown work). Up to 8 players = 28-connection mesh, all tiny.

**Server infra to stand up:**
- **Signaling server (WebSocket)** — brokers the WebRTC handshake + lobby/rooms. No game traffic
  through it; tiny.
- **TURN relay (coturn)** — the "relay fallback" for strict-NAT peers. Carries only the input stream,
  so one small instance backs MANY concurrent games. STUN can use free public servers.

**Build status (updated 2026-07-20):**
1. ~~Port `WebUDP.cpp` + the `gxNet` JS bridge~~ — **DONE** (ported + wired; see [MULTIPLAYER.md](MULTIPLAYER.md)).
2. Client-side BYO-assets loader (File System Access API → OPFS) replacing the server asset bundle — **still to do.**
3. ~~Stand up signaling server + TURN; wire the web lobby menu~~ — **signaling DONE** via a private
   MQTT-over-WebSocket broker in `serve-game.mjs` + the Host/Join overlay; **TURN** still uses public
   servers (`ice.json`) — a self-hosted coturn is the production hardening step.
4. ~~Verify lockstep across two browsers~~ — **DONE**: a clock-synced 2-player match verified headless
   (in-game lockstep traffic on port 8088, zero misrouted datagrams).

Effort was well-bounded, as predicted: the hard part (deterministic lockstep netcode) already existed
in the engine; this was transport-swap + a private signaling relay + one LAN-IP fix. The remaining
piece is the BYO-assets loader.

## Copyright posture
Code is GPL (freely hostable). Retail `.big` data is EA's proprietary content — the BYO model means
we never redistribute it (each player uses their own owned copy). Do NOT bundle/serve `assets.data`
publicly.
