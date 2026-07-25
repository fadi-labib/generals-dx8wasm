# Open items & backlog — Generals Zero Hour web port

Living inventory of everything **not done, not tested, or parked** as of 2026-07-26. Ordered by
tier (unknown → missing → loose ends → known-rough). Each item lists where it lives and how to
verify. Update this file as items close; it is the single source of truth for "what's left."

**Legend:** ❌ not built · ⏸️ parked/deprioritized · ⚠️ untested (may already work or be broken) ·
🔧 partially done · ✅ done (kept briefly for context, then removed)

---

## 0. Recently resolved (context — remove once stale)

- ✅ **Audio** — confirmed working live (user, 2026-07-25). Active backend = **OpenAL + FFmpeg
  built-from-source** (`SDL3GameEngine::createAudioManager`, `SAGE_USE_OPENAL`; commit `bc71f769f`).
  The `MiniAudioManager.cpp:337` "FFmpeg decode deferred" comment is a **dormant unused backend** —
  not the compiled path. Do not re-investigate.
- ✅ Cursors (`.ico` decoder + authentic art), fonts (bilinear), map cache/backdrop (archive
  precedence). See `CURSORS-AND-FONTS-wasm.md`, `ARCHIVE-PRECEDENCE-wasm.md`.

---

## 1. Untested — real code exists, never confirmed in a live tab ⚠️

These are indistinguishable from "missing" until a human checks. Headless capture structurally
cannot verify them (no audio out, can't sit through movies, can't activate SDL menu buttons).

| Item | Where | How to verify | Risk |
|---|---|---|---|
| ⏸️ **Bink/FFmpeg cinematics** | `FFmpegVideoPlayer.cpp` (real); decode+render **verified headless** via `web-runtime/video-test.mjs` | Confirm in a live tab (headless already passed) | Parked — **user: "videos not important for now"** |
| ⚠️ **Options menu** | engine shell menus | Open Options from main menu, change a setting, does it apply/persist? | Unknown |
| ⚠️ **Campaign / single-player missions** | `-file` skirmish is the ONLY tested path; intro/movie flow deliberately skipped | Try to start a campaign mission | High — likely broken |
| ⚠️ **Save / load games** | no OPFS persistence wired for saves | Save mid-skirmish, reload page, load it | High — likely missing |

---

## 2. Genuinely missing — not built ❌

### Replays (task #24)
- ❌ Record skirmish input stream → OPFS; play it back locally.
- Engine already has replay plumbing (`TheGameLogic` replay path, `.rep` files); the work is wiring
  it to browser storage (OPFS) + a UI to pick/play. Deterministic lockstep makes this feasible.
- Verify: play a game, save the replay, reload, watch it back identically.

### Mobile / touch controls (part of task #26)
- 🔧 Groundwork only: `touch-action:none` on the canvas, event plumbing.
- ❌ No real touch scheme: no pinch-zoom, no touch-drag box-select, no on-screen command buttons,
  no long-press = right-click. Not playable on a phone/tablet yet.
- Verify: load on a real touch device, try to select + command units.

### Menu dead-ends (task #21, "hide campaign/dead routes")
- ❌ **WorldBuilder** button still launches a Windows `.exe` (nothing on wasm).
- ❌ **Online** button still routes to dead GameSpy/GameRanger.
- Fix: hide/disable both in the shell menu so players stop hitting nowhere. Needs a **live menu
  click-sweep** to verify (headless can't activate the buttons).

---

## 3. Multiplayer loose ends 🔧

- ⚠️ **>2 players** — mesh + reconnect code supports N, but only a **2-player** match is verified
  end-to-end (headless, clock-synced lockstep). 3–4 player untested.
- ⚠️ **Reconnect under real packet loss** — code path exists, never exercised live.
- 🔧 **Static-host MP uses the *public* broker** — the private on-origin signaling broker
  (`web-mp/broker-server.mjs`) only works when you self-host the page; `build-static.mjs` falls back
  to public brokers (a dependency you don't control). See `DISTRIBUTION.md`.
- Verify: host a 3–4 player room across tabs/machines; drop a peer and confirm rejoin.

---

## 4. Distribution loose ends 🔧 (task #26)

- 🔧 **Static build symlinks the 2.1 GB `assets.data`** (`scripts/build-static.mjs:59`) — a real
  deploy must upload the actual file, or use the BYO flow instead.
- ⚠️ **BYO-assets not run end-to-end** — the first-run folder picker → OPFS → mount flow is built
  (`web/byo-assets.js`) but hasn't been exercised with a real Zero Hour install from scratch.
- Verify: `BYO=1 node scripts/build-static.mjs`, serve, import your real folder, confirm it boots.

---

## 5. Known-rough — works, but not polished

- **Late-game slowdown** — per-frame logic scales with unit count (~2 ms → ~6 ms in the `-stress`
  repro; `generals-hud-missing` memory has the profile). Playable, dips in big battles. Real on GPU,
  render-masked in SwiftShader. Optimization deferred.

---

## Task-list mapping

| Task | State | Covered above |
|---|---|---|
| #21 B: Hide dead-end menus + verify Options | pending | §2 menu dead-ends, §1 Options |
| #24 Replays | pending | §2 Replays |
| #26 F: Distribution | pending | §4 + §2 touch |
| #27 Scope campaign + save/load | pending | §1 campaign, §1 save/load |
| #28 MP hardening 3-4p + reconnect | pending | §3 |
| #20/#22/#23/#25 (A/C/D/E) | done | — |

## Related docs
- `SESSION-SUMMARY-2026-07-web-port.md` — overview of both sessions
- `CURSORS-AND-FONTS-wasm.md §3` — the full stub audit (audio false-alarm lesson)
- `DISTRIBUTION.md` — hosting, BYO, broker
- `ARCHIVE-PRECEDENCE-wasm.md` — the map-cache keystone
