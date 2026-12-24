# Session record — November 2026

What changed between release v0.1.0 (September) and v0.2.0 (deployed 2026-11-16), as merged PRs,
in the order the work happened. Every item below was gated by `CI_HEAVY=1 scripts/ci.sh` locally.
GitHub Actions did not run for any of it at the time (the account's billing blocked job start), so the
local heavy run is the evidence. From 2026-12-12 the fast path runs on GitHub again.

## 1. Cleanup and the open-items pass (2026-11-15)

- **Assets** (#2): split bundles are refused outright; OPEN-ITEMS pruned to what is actually open.
- **Bring-up** (#3): telemetry linked into the bring-up backend; DXVK headers taken from the engine's
  reference.
- **MCP control channel** (#4): cross-site and DNS-rebinding WebSocket upgrades on `/control` refused.
- **Touch** (#5): one engine press per tap; the touch gate maps its taps through the canvas box.
- **Multiplayer trust** (#6): a peer's identity is its WebRTC certificate fingerprint. Frames are
  bound to their channel, slots can only be reclaimed by the certificate that held them, and the
  invite link pins the host. Details: [`SECURITY-MP.md`](../SECURITY-MP.md).
- **BYO** (#7): "Manage game data" in the About panel.
- **Harness** (#8): resize gates sample the game, not the GPU-backend banner.
- **§HEAP** (#9, engine #2): the `-stress` heap corruption was a null write into the recoil list
  when weapon barrels were validated late. Cherry-picked from upstream #394.
- **dx8wasm ABI** (dx8wasm #1): the pixel-shader trio was declared out of D3D8 vtable order.
  `scripts/abi-order.mjs` now checks every interface against D3D8's order.

## 2. Upstream merge (2026-11-16)

- **Engine #3 / game #10:** 711 upstream GeneralsX commits merged into `wasm-build`. The port-side
  fixes this needed are listed in [`OPEN-ITEMS.md`](../OPEN-ITEMS.md) §UP.
- **#11:** the M2 interop proof runs against the engine's own DXVK header, checks the pixel-shader
  slots, and is gated in CI.

## 3. Items 1, 2, 4, 5 and the host code (2026-11-16, engine #4 / game #12)

- **Main menu at boot.** The first-run path waits for 20 px of mouse movement or a key before
  showing the menu (original-game behaviour). On the web the menu now reveals itself once the
  fade-in ends. Also: `generalsx.big` (the GENERALSX menu button and options screen) had never
  reached the browser; it is now embedded and mounted last.
- **Replay flake (1 in 3).** Playback sometimes reached the end of the recording inside the
  sampling window and was screenshotted on the dark post-game screen. The canvas is now sampled
  throughout playback. Over 8 back-to-back runs, every CRC check passed in every run that got that far.
- **libc++ link warning.** GameSpy's `__linux__` leaked PUBLIC into 816 of 1405 engine files and
  flipped libc++'s `__cxx_contention_t` to 32-bit. The define is now private to GameSpy. The
  `__libcpp_atomic_wait` stub is gone and the link is clean.
- **Firefox.** It boots and runs a skirmish at full speed. Gated by `firefox-smoke-test.mjs`.
- **Host code, names, one-box join.** Covered in [`MULTIPLAYER.md`](../MULTIPLAYER.md) and
  [`SECURITY-MP.md`](../SECURITY-MP.md). A security review led to three changes: a link and a code
  that disagree refuse the join, a typed code outranks an earlier pin, and the "verified by" label
  comes from the certificate that actually opened.
- **Scripts.** `build.sh` and `pack-assets.sh` exited 1 silently whenever `emcc` was not already
  on PATH, because they only looked in `~/emsdk`. All three build scripts now share
  `scripts/emsdk-env.sh`.

## 4. Upstream WebRTC compared (2026-11-16)

Upstream has no browser transport. Its multiplayer is the original UDP/LAN stack plus
GeneralsOnline, which needs libcurl and native sockets and is off on the web. Nothing replaces our
WebRTC layer. Worth adopting later:
- a build-compatibility check in the `assign` handshake;
- a shorter `Connection.cpp` resend timeout on the web (measure stalls under loss first);
- TURN with token credentials.

## 5. Deploy

v0.2.0 to generals.fadilabib.com (Vercel project `generals-web`). Tags: `v0.2.0` here,
`web-v0.2.0` on the engine, `v0.2.0` on dx8wasm. Verify the deploy by the About panel's build stamp
and by the md5 of the served `GeneralsXZH.wasm` against `dist/`.
