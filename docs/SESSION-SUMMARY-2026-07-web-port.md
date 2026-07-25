# C&C Generals: Zero Hour in the browser — session summary (July 2026)

An end-to-end account of two work sessions that took the GeneralsX engine from "compiles under
Emscripten" to a **playable, deployable, multiplayer-capable browser game with authentic assets**.
This is the index/overview; deep dives live in the linked docs.

**Stack recap:** the retail DirectX-8 game (source EA-released 2025, GPL) → **GeneralsX** (a
cross-platform port that builds it on Linux/macOS) → our **`wasm-build`** fork that adds the browser
target, linked against the **dx8wasm** D3D8→WebGL2 backend. See `docs/ARCHITECTURE.md` and the
`what-is-generalsx` notes. Everything wasm-specific is behind `#ifdef __EMSCRIPTEN__` so desktop
builds are untouched.

---

## Session 1 — foundation: make it run and render (mid-July)

Getting from "links" to "plays a skirmish, renders, has sound and netcode."

**Rendering / display**
- `55f2230f9` d3dx8 A1R5G5B5 mip box-filter (GLI mangles 16-bit packed)
- `7dc89d882` internal resolution 4:3 + pillarbox; later `1e682956b` native-res widescreen instead
- `2abf21e9b` tactical view full-height (fixes HUD/map black line)
- `29a1ec789` keep vertex colours + lighting for skinned meshes (infantry detail)
- transparency/16-bit-fallback fix (mouse/smoke/light squares) — the D3D8 adapter enumerates the
  real 32-bit mode (see `RESULTS-2026-07-21-rendering-fixes.md`)
- `f947e7f08`/`030c709` survive frame exceptions instead of killing the rAF loop

**Text / fonts**
- `767c9ff97` resolve fonts from an embedded `arial.ttf` (fonts render at all)

**Audio / video / netcode**
- `bc71f769f` OpenAL + minimal FFmpeg on Emscripten (real in-game sound)
- `fe25df92f` `WebUDP.cpp` WebRTC transport (the LAN netcode over WebRTC)
- `21bfa980a` LANAPI advertises the gxNet mesh vip as the LAN local IP

**Gameplay / perf**
- `87533abd9` force skirmish AI on `-file` launch (AISkirmishPlayer opponent)
- `f09509f9c` fix the skirmish-AI startup hang (skip `.scb` chunked CRC read on wasm)
- `a74b92e4b` fire the periodic full-object CRC 6× less often (smooths stutter)
- `f539e737f`+ the `-stress` skirmish harness (deterministic headless slowdown repro)
- `eb2e5fbdc` no busy-wait frame cap (let rAF pace); `c7208c9e3` FPS readout
- `ae0fe4505` skip `-g` for Emscripten (wasm-opt crashes on `-O3`+DWARF)

**Camera**
- `072beaac6` don't screen-edge-scroll from the `(0,0)` mouse default on start (starts on base)

Result: a playable `-file` skirmish, rendering correctly, with sound and a working AI. Documented
in `RESULTS-2026-07-21-rendering-fixes.md` and `RESULTS-hud-and-slowdown.md`.

---

## Session 2 — the web roadmap + the polish that only live play surfaces

Planned as six sub-projects (spec: `docs/superpowers/specs/2026-07-21-web-roadmap-design.md`),
then executed, then hardened against real hands-on testing.

### A — Map cache / menu backdrop *(the keystone)*
The black menu backdrop, the short map list, and the empty MP map list were **one bug**: on wasm
the emscripten packager flattens all `.big` archives into one dir, so base-Generals `maps.big`
shadowed Zero Hour `MapsZH.big` (55 maps instead of 147; the ZH shell map `ShellMapMD` absent).
Fixed with explicit, order-independent **ZH-over-base precedence** (`f8946d8b5` → `9a6036d11`).
**Deep dive: `docs/ARCHIVE-PRECEDENCE-wasm.md`.**

### B — UX / menus
- `55de2af26` skip the EA-logo/sizzle intro on the menu boot → backdrop renders fast
- `3859a2524` Exit Game **reloads the tab** instead of hanging (no OS process to quit to)
- `ca1998c` collapse the always-on MP overlay into a small `MP ▾` button
- Parked (needs live menu clicks): hide WorldBuilder/Online dead-ends, Options-menu verification

### C — More maps
Delivered by A: the skirmish picker reads `TheMapCache`, now 147 maps.

### D — AI difficulty
- `ec36c7d85` `-aidifficulty easy|medium|hard` launch flag → drives AI slot skill + game difficulty
- The AI build-list (`AISkirmishPlayer::newMap`) was already present; the user's full playthrough
  confirmed the AI builds & fights

### E — Multiplayer
- Room-code discovery + the N-player WebRTC mesh + reconnect were **already built** (`web-mp/*`);
  the one missing piece was a reliable broker → `0acdec0` standalone `broker-server.mjs` + round-trip
  test (`web-mp/broker-test.mjs`, verified PASS)
- `bb5a0f2` shareable invite links (`?room=XXXX-XXXX` pre-fills + opens the MP bar; host/join stamp
  the URL)

### F — Distribution
- `796850e` static-host support via a **COI service worker** (supplies COOP/COEP so pthreads work on
  header-less hosts like GitHub Pages) + `build-static.mjs`
- `b9d7d1f` **bring-your-own-assets** (`BYO=1`): ships no game data; the player imports their own
  install into OPFS — legally safe *and* it eliminates the 2.1 GB download
- `d85f9e8` progress bar for the BYO import; `aed08b7` mobile touch groundwork
- **Deep dive: `docs/DISTRIBUTION.md`** (incl. hosting on Vercel with the BYO build)

### Rendering polish (live-play bugs)
- `26f923a60` font text was jagged/colour-fringed — the 4-bit glyph atlas point-sampled; bilinear
  on wasm fixes it
- `f0f249d7d` the mouse cursor never changed — the `.ico` decoder was stubbed AND the cursor art was
  in the Trash; wrote a `.cur` decoder, restored + bundled the art, added a full system-cursor fallback
- **Deep dive: `docs/CURSORS-AND-FONTS-wasm.md`** (includes the audit of every deferred wasm stub)

### Tooling
- `bc344b5`/`755f55d` `scripts/cap-shot.mjs` — headless real-GPU screenshot + console capture (with
  a `CLICKS` nav and a `crossOriginIsolated` probe)
- `16c3d52` `serve-game.mjs` graceful port handling (`AUTO_PORT`, `HOST`, clean errors)
- `217ee71` no-store on `.js/.wasm` so reloads never serve a stale build

---

## Verification methodology

- **Real-GPU headless capture** (`cap-shot.mjs CAPGPU=1`, ANGLE-GL) — SwiftShader *hides* these
  rendering bugs; the real GPU exposes them. Route diagnostics through
  `MAIN_THREAD_EM_ASM(console.log,…)` (worker-thread `stderr` isn't captured).
- **What headless can't do:** the software/OS cursor, in-game camera pans, and menu-button
  *activation* (synthetic clicks register hover but don't fire the engine's SDL buttons). Those need
  a human — which is why the user's live testing surfaced the Exit hang, MP overlay confusion, font
  fringe, and dead cursor that no screenshot caught.

---

## Open / next

- **Audio: ✅ confirmed working** (user-verified live 2026-07-25) — OpenAL + FFmpeg-from-source. The
  "deferred" comment chased during the audit was a dormant unused MiniAudio backend, not the active
  path. **Videos: ⏸️ deprioritized** (user: not important for now).
- **Genuinely missing / untested:** replays; campaign/single-player (skirmish is the only tested
  path); save-load; Options menu; MP >2-player + reconnect-under-loss; real mobile/touch controls.
- **Menu dead-ends** (WorldBuilder → `.exe`, Online → dead GameSpy) — hide them (needs a live menu
  sweep to verify).
- **Distribution loose ends:** static build symlinks the 2.1 GB assets (needs real upload); BYO not
  yet run end-to-end with a real folder.

## Document index

| Doc | Covers |
|---|---|
| `ARCHITECTURE.md` | the D3D8→WebGL2 + engine stack |
| `RESULTS-2026-07-21-rendering-fixes.md` | session-1 rendering fixes (transparency, infantry, widescreen, backdrop root cause) |
| `RESULTS-2026-07-21-roadmap-execution.md` | session-2 roadmap A–F execution notes |
| `ARCHIVE-PRECEDENCE-wasm.md` | the map-cache/backdrop keystone bug |
| `DISTRIBUTION.md` | static hosting, BYO-assets, self-hosted broker, Vercel |
| `CURSORS-AND-FONTS-wasm.md` | font 4-bit atlas fix, `.ico` cursor decoder, wasm stub audit |
| **this file** | overview tying both sessions together |
