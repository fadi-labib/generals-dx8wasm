# Generals-on-dx8wasm — Completeness Plan (gaps 1–6)

**Goal:** close the six gaps to a *complete single-player* + *playable multiplayer* browser build.

**Grounding:** surveyed against the working `Generals-WebAssembly` fork. Where the fork
solved it, we port (fast, proven); where it didn't, we build. **Verification reality:** the
headless SwiftShader environment cannot observe the in-game path (proven this session), so the
*build/port* work is done here and *functional verification is done by the user in a real GPU
browser*. Each item marks its verification owner.

---

## Item 1 — MP determinism  → REDUCED to a verification task
- **Finding:** fork ships MP with `SAGE_USE_DETERMINISTIC_MATH=OFF`. Browser↔browser = same wasm
  binary = IEEE-754-deterministic float + shared libm ⇒ no per-client divergence. fdlibm is only
  for cross-platform replay. **No fdlibm port needed.**
- **Do:** after Item 2, run a 2-client match; watch the engine's periodic full-object CRC
  (`a74b92e4b` touched it) for an "out of sync" / CRC mismatch. If clean → item closed.
- **If desync appears:** hunt the non-deterministic source (uninit memory, wall-clock in sim,
  container iteration order) — NOT a blanket fdlibm switch.
- **Verify:** user (2 browsers). **Effort:** S (verify) / M (only if desync).

## Item 2 — In-game LAN lobby over gxNet
- **Finding:** `LANAPI` broadcasts on UDP 8086 → `WebUDP` → `gxNet` (all in place). `gxNet` exposes
  `meshEpoch` (bumps on peer connect) so the engine can force an instant LAN re-announce.
- **Do:** (a) confirm `LANAPI`/Transport actually run on wasm (init path, port bind); (b) port the
  fork's `meshEpoch`-poll re-announce hook if OUR engine lacks it (check LANAPI.cpp for the
  `__EMSCRIPTEN__` hook); (c) after joining a room in the overlay, the game's Multiplayer→Network
  screen should list the host.
- **Files:** `Core/.../GameNetwork/LANAPI.cpp`, maybe `Transport.cpp`.
- **Verify:** user (2 browsers: host lists, join sees host). **Effort:** M.

## Item 3 — Audio (OpenAL + minimal FFmpeg)   [shares dep with Item 5]
- **Finding:** fork uses `-lopenal` (Emscripten's Web-Audio-backed OpenAL) + a minimal FFmpeg
  ExternalProject decoding `mp3,wav,binkaudio`. We currently force MiniAudio→MilesStub (silent).
- **Do:** (a) port `cmake/ffmpeg-emscripten.cmake` (builds libav* for wasm, audio codecs);
  (b) flip `SAGE_USE_OPENAL=ON` / `SAGE_USE_MINIAUDIO=OFF` on the emscripten path + add `-lopenal`;
  (c) reconcile the OpenAL device against dx8wasm's audio device layer; (d) link + confirm the
  audio device init path executes (headless-checkable) before user hears it.
- **Files:** `cmake/emscripten.cmake`, new `cmake/ffmpeg-emscripten.cmake`, audio device glue.
- **Risk:** FFmpeg wasm build is slow/finicky; OpenAL device may need a user-gesture to start
  (browser autoplay policy) — wire a "click to enable sound" via the lobby overlay.
- **Verify:** link headless (me) → user hears music/SFX/EVA. **Effort:** L.

## Item 4 — Skirmish AI (.scb hang)
- **Finding:** parse REFUTED as the cause (bytes/ code identical to fork); hang is downstream of a
  successful parse. Leading hypothesis: heap headroom (1.2 GB MEMFS assets in a 2 GB fixed heap).
- **Do:** (a) user localizes via the staged instrumented build + DevTools (2-min, recipe in memory
  `generals-dx8wasm-web-assets-and-fixes`); (b) apply the fix the marker points to — first try
  bumping `INITIAL_MEMORY` for headroom; the real cure is the OPFS asset move (project item #7).
- **Verify:** user (DevTools marker) then me (fix). **Effort:** M–L (bounded by localization).

## Item 5 — Video / cinematics (Bink via FFmpeg)   [reuses Item 3's FFmpeg]
- **Finding:** fork adds `cmake/bink.cmake` (`bink-sdk-stub`) + FFmpeg `--enable-decoder=bink` +
  `--enable-demuxer=bink`. Same FFmpeg as audio.
- **Do:** (a) port `bink.cmake`; (b) enable bink decode/demux in the FFmpeg config (do it in Item 3's
  build); (c) route decoded frames to the engine's `VideoStreamInterface` / a canvas surface.
- **Files:** new `cmake/bink.cmake`, video player glue (`Core/.../VideoDevice` area).
- **Verify:** user sees intro/briefing/victory movies. **Effort:** M (given Item 3's FFmpeg).

## Item 6 — Widescreen HUD
- **Finding:** distortion + black gap off 4:3; documented ready patch (keep internal res 4:3
  height-driven, let the existing pillarbox letterbox). Fork uses the same `-xres/-yres` injection
  (didn't solve it either).
- **Do:** apply the documented patch: stop injecting full-widescreen `-xres/-yres`; drive internal
  res from height at 4:3; rely on `dx8wrapper.cpp` pillarbox + `SDL3Mouse.cpp` mouse-map.
- **Files:** `SDL3Main.cpp` (res injection), `GlobalData.cpp` (tactical 0.80×height).
- **Risk:** touches MOUSE-critical res injection — must be verified with real clicks.
- **Verify:** user (widescreen browser + mouse accuracy). **Effort:** S–M.

---

## Dependencies & suggested order
```
6 (widescreen patch)         — self-contained, build now
3 (FFmpeg + OpenAL audio) ──► 5 (Bink video reuses FFmpeg)
2 (LAN wiring) ─────────────► 1 (determinism = verify during a 2-client match)
4 (.scb) — gated on user DevTools localization (can run in parallel)
```
**Recommended execution:** 6 → 3 → 5 → 2 → 1 → 4, with 4's localization kicked to the user early
so it proceeds in parallel. Audio (3) is the long pole; everything else is short once it lands.
