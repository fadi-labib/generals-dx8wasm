# web-runtime/

Headless test harnesses for the Generals wasm port itself — the game-specific counterpart
to [`../../dx8wasm/web-runtime/`](../../dx8wasm/web-runtime/README.md), which stays
game-agnostic on purpose (see `dx8wasm/AGENTS.md`). Everything here either spawns
`scripts/serve-game.mjs` (this repo's dev server for the built engine) or hardcodes a path into
this repo's `dist/`, `web-mp/`, or `engine/` trees — that coupling is exactly why these files
live here and not in the SDK.

Most of these files moved here from `dx8wasm/web-runtime/` on 2026-07-31: they spawned
`scripts/serve-game.mjs`, a script that only exists in this repo, so they could not run where
they used to sit and were excluded from the SDK's `npm test`.

Run directly with `node` — plain ESM, `node:assert/strict`, no test framework. A few
(anything importing `playwright`) need `npm install` in this directory first.

## Setup

```bash
cd web-runtime && npm install
```

## Files

| File | Proves |
|---|---|
| `cdp-input-test.mjs` | `clickAt()` emits the right hover-then-press CDP event sequence |
| `coverage-dump-test.mjs` | which D3D8 tokens a real playthrough exercises that the SDK doesn't implement |
| `options-lod-test.mjs` | a changed Detail-level setting survives a reload without an empty screen |
| `options-roundtrip-test.mjs` | Main Menu → Options → change a setting → Back, driven headlessly, verified via `Options.ini` |
| `touch-gadget-test.mjs` | a synthetic TOUCH tap activates a real shell gadget (not just the right mouse-event shape) |
| `user-data-test.mjs` | saves, replays and settings survive a reload (`/gxuser` IDBFS round trip) |
| `touch-test.mjs` | touch gestures (tap/hold/drag/pinch/two-finger-pan) map to the right mouse/wheel/key events |
| `byo-mount-test.mjs` | a stored bring-your-own-assets install mounts from OPFS into the engine FS |
| `skirmish-soak-test.mjs` | ROUNDS skirmishes back to back in one page through the GUI (menu -> match -> ESC/EXIT -> score screen -> menu): no logic.frame hang, every left press reaches SDL and the window manager, no dead-input watchdog verdict, sane gui.* state at the menu, no crash, and the per-round RSS / heap / fps trend (`ROUNDS=30` for a long soak) |
| `glloss-test.mjs` | WebGL context loss is detected and surfaced, not silently rendered black |
| `video-test.mjs` | Bink/FFmpeg cinematics (EA logo, sizzle reel) decode and render before the shell menu |
| `mp-test.mjs` | the ported MP transport end-to-end, no engine: WebRTC peer-up + gxNet datagram round trip |
| `mp-lobby-n.mjs` | a real 2- to 4-player LAN match through the in-game lobby GUI, all instances on one machine |
| `mp-mesh-n.mjs` | N-player mesh transport: broadcast, joiner↔joiner unicast, drop/rejoin |
| `mp-bar-e2e-test.mjs` | the real multiplayer bar UI (click/type Host, Join, Copy invite): host code, invite URL, and every join path (link / room+code / key only / wrong code / empty) with the visible status as oracle |
| `mp-report-test.mjs` | issue #38 connection report: invite-link connect on both sides (local broker), asserting `gxLobby.report()` connect time, verified-by, host-code agreement, the getStats ICE path (direct vs relayed) and that the paste-ready text carries no IPs or fingerprint |
| `site-smoke-test.mjs` | deploy smoke of the static export (local `dist/` or read-only `SITE_URL=`): redirect keeps query, COI, wasm 200/magic/md5, About stamp + source links, BYO wizard |
| `mp-nav.mjs` | scripted menu navigation via click sequences, screenshotting each step (manual debugging aid) |
| `broker-test.mjs` | the local MQTT-over-WebSocket signaling broker (subscribe/publish fan-out, large payload) |
| `scratch-capture.mjs` | ad hoc headless capture of a running skirmish (screenshots + console dump) |
| `_capcrash.mjs` | scratch: chronological error capture for diagnosing an unattended crash-to-black |
| `_capdraw.mjs` | scratch: captures `GXDRAW` draw-state diagnostic lines from in-game render |
| `_capmenu.mjs` | scratch: verifies the shell-menu 3D backdrop renders and animates behind the menu |
| `_capsmoke.mjs` | scratch: clicks around the minimap to locate the camera/map bounds |

Files prefixed `_` are one-off debugging scratch scripts, not maintained regression tests —
they are kept because they are cheap to keep and have been useful for re-diagnosing similar
symptoms.

## Real-GPU capture

Several harnesses (and `scripts/cap-shot.mjs`) can run against a real GPU instead of
SwiftShader software rendering, which hides a whole class of rendering bugs:

```bash
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8100/ /tmp/shot.png 120000
```

## One structural limit

Synthetic clicks register as *hover* but do not activate the engine's own buttons, so menus
cannot be driven end-to-end by a plain click — harnesses that need a real button press (e.g.
`options-roundtrip-test.mjs`, `touch-gadget-test.mjs`) go through CDP's
`Input.dispatchMouseEvent`/`dispatchTouchEvent` instead of Playwright's `click()`.
