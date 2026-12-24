# Results — Multiplayer + Video session (2026-07-20)

Closed out the two remaining wasm-completeness items: an in-game **multiplayer LAN
match** and **video cinematics**. Also ran (and reverted) a deep investigation into
the wasm loose-file read hang. All work committed; the shipped build boots to menu,
plays skirmish + AI, runs a full 2-player LAN match, has audio, and plays Bink
cinematics.

Durable references produced this session: [MULTIPLAYER.md](../MULTIPLAYER.md),
[VIDEO.md](../VIDEO.md).

## Commits

| Repo | Commit | What |
|---|---|---|
| engine (`GeneralsX@wasm-build`) | `21bfa980a` | LANAPI: advertise the gxNet mesh VIP as the LAN local IP (wasm) |
| generals-dx8wasm | `8dde726` | private MQTT-over-WebSocket signaling relay + engine bump |
| generals-dx8wasm | `39a9c07` | pack-assets: `MOVIES` option to bundle Bink cinematics |
| dx8wasm (SDK) | `dc78e53` | headless MP LAN-match test harness + local-broker unit test |
| dx8wasm (SDK) | `72558f3` | headless Bink cinematics verification harness |

## 1. Multiplayer LAN match — fixed + verified

### The bug: join timed out
Two headless instances connected the WebRTC mesh and the host created a game, which
the joiner **discovered** (its Game Info panel showed the host's game + map). But
**JOIN GAME timed out** ("Connection timed out").

### Root cause: the host advertised an unroutable IP
`LanLobbyMenuInit` picks the LAN's advertised local IP from `IPEnumeration`
(`getifaddrs` skips loopback → falls through to `gethostbyname`), which on Emscripten
yields a bogus address. Discovery is a **broadcast** and gxNet stamps the sender's
real VIP independently, so discovery worked — but a **join is unicast to the
advertised address**, which matched no mesh peer and was dropped by the host relay.

Confirmed by instrumenting `gxNet`: before the fix, the host received frames aimed at
a non-VIP address (undeliverable); after, the host's `myVip` = `10.77.0.1`, the
joiner's = `10.77.0.2`, and `undeliverable == {}`.

### Fix — engine `21bfa980a`
`LANAPI::SetLocalIP` advertises the gxNet-assigned VIP under `__EMSCRIPTEN__`
(`MAIN_THREAD_EM_ASM_INT(gxNet.myVip)`), with a re-sync in `LANAPI::update` for the
joiner's VIP (which arrives only after the host answers). Symptom ladder while
verifying: *timeout* → *"Duplicate name already in game"* (both instances default to
`emscripten`; give the joiner a distinct name) → *success*.

### The private broker — `8dde726`
WebRTC signaling depended on flaky **public MQTT brokers**, so the mesh often failed
to form (`mesh peers -> A:0 B:0`), blocking any reliable MP test. Added
`web-mp/local-broker.mjs`: a dependency-free MQTT-over-WebSocket broker served by
`serve-game.mjs` at `ws://<host>/mqtt`, preferred over the public brokers (which stay
as fallback). `GxMqttClient` is unchanged — the relay speaks its exact wire format
(hand-rolled RFC-6455 framing incl. the 16-bit length path for SDP payloads).
Unit-tested green by `broker-test.mjs`. This is also the recommended self-hosting
answer to the public-broker dependency.

### Verification
`LAUNCH=1 node mp-2p.mjs`: mesh up (A:1 B:1) → host creates game → joiner joins →
both in **GAME OPTIONS** each showing both players (`emscripten` + `joiner2`, host has
PLAY GAME, joiner has ACCEPT) → PLAY GAME → **both instances render their own
perspective of the same match, clock-synced at `00:00:08`**, different start
bases/colours. gxNet diag showed bidirectional lockstep on the **game port 8088**
(host 248 ↔ joiner 184 packets) plus the lobby port 8086, `undeliverable == {}` on
both sides.

## 2. Video / Bink cinematics — verified

The whole thing was a **packaging gap**, not a feature to build. The wasm FFmpeg build
(`engine/GeneralsX/cmake/ffmpeg-emscripten.cmake`) already enables the `bink`/`binkaudio` decoders +
`bink` demuxer; `FFmpegVideoPlayer` is compiled on wasm; `m_playIntro`/`m_playSizzle`
default TRUE. The `.bik` files just weren't packed, so the engine silently skipped the
intro.

Fix — `39a9c07`: opt-in `MOVIES=1` (with `MOVIES_DIR` override) in `pack-assets.sh`
preloads `Data/Movies` + `Data/English/Movies`. Verified with `video-test.mjs`: the
sizzle reel rendered full-colour multi-scene frames ("YOU THOUGHT THE WAR WAS
OVER… YOU THOUGHT WRONG." → soldier/battleship montage), letterboxed, page responsive
throughout. See [VIDEO.md](../VIDEO.md) for the full how-to.

## 3. Loose-file read hang — investigated, root-caused, **reverted**

Attempted the "root fix" for the wasm loose-file chunked-read hang (the reason the
`.scb` exe-CRC is skipped on wasm, and a suspected blocker for video). **Two fix
approaches, both disproven** — the failures are the valuable result:

1. **EOF-bounding `LocalFile::read`** (clamp each read to bytes-remaining). Rebuilt
   with the `.scb` CRC re-enabled → still hung. So the hang is **not** an
   `fread`-past-EOF value bug.
2. **Whole-file slurp** (one full-size `fread` on first read, serve read/seek from a
   memory buffer). Rebuilt → the engine pthread **crashed**:
   `Aborted(Assertion failed: expected_null & NOTIFY_BIT, at emscripten_futex_wait.c)`
   → `RuntimeError: unreachable`.

**Root cause (definitive):** `GlobalData::generateExeCRC()` reads loose files during
**early engine init — before the main thread enters its loop and starts pumping the
Emscripten MEMFS proxy queue.** Any loose-file MEMFS read there proxies to a main
thread that isn't listening: the chunked loop hangs; the slurp's proxy calls trip the
futex assertion and crash. **No read strategy fixes an I/O call issued before the
proxy is alive.** This is why `prepareForMP_or_Skirmish`'s single read works (runs
later) and why the video `.bik` reads work (they run in the pumped main loop).

**Conclusion:** the committed `#ifndef __EMSCRIPTEN__` CRC skip is the *correct* fix.
All three experimental files (`LocalFile.h`, `LocalFile.cpp`, `GlobalData.cpp`) were
**reverted**; the engine tree is back to the committed state and re-verified (boots to
menu, FPS 27). If the `.scb` CRC is ever wanted on wasm, the options are: read the
`.scb` from inside a `.big` archive (RAMFile, no MEMFS), or defer the CRC until after
the main loop starts.

### Debugging note — two kinds of "black screen"
A reliable trap under headless SwiftShader: the 2.1 GB bundle needs **~55–75 s** to
reach the menu, so a black screenshot at 50 s is *inconclusive*. Distinguish:

- **screenshot returns black** = page responsive, still booting → wait ≥ 80 s.
- **screenshot times out (30 s)** = page main thread stuck → genuine hang.
- **screenshot returns tiny/black quickly + console shows `Aborted`/`unreachable`** =
  pthread crashed.

Watch the console, not just the pixels.

## Final state

All 15 tracked wasm-completeness items complete. Three repos clean and committed
(engine `21bfa980a`, generals-dx8wasm `39a9c07`, dx8wasm `72558f3`). Shipped bundle
carries the lean ~42 MB curated logo+sizzle set (`MOVIES=1` for the full reel).

Run it: `node scripts/serve-game.mjs` → open the printed URL → intro plays → menu with
a working Host/Join bar.
