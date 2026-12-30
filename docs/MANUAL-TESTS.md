# Manual tests — the things a harness cannot answer

Everything here needs a **human**: a real phone, a pair of eyes, an ear, or a second player. The
headless gates already cover what a machine can decide (see `OPEN-ITEMS.md` → "Test harnesses"), so
nothing below duplicates them.

Each test states **what it decides** — the open item it closes or the claim it refutes. If a test
cannot decide anything, it does not belong here.

**Report back with:** what you saw, plus the browser's console log if it failed. On a phone, add
`?touchdebug=1` for a gesture-name overlay.

---

## Before any phone test: the secure-context trap

The engine needs `SharedArrayBuffer`, which needs cross-origin isolation, which on a header-less
host comes from `web/coi-serviceworker.js`. **Service workers only register in a secure context** —
HTTPS or `localhost`. So browsing a phone to `http://192.168.x.x:8195` **cannot work**: no service
worker → no COOP/COEP → no SharedArrayBuffer → the engine never starts. It will look like a broken
build; it is not.

Pick one of these:

**Android — cleanest, free, no tunnel.** `adb reverse` makes the phone see your dev server as its
own `localhost`, which *is* a secure context:
```bash
adb devices                     # confirm the phone is listed (USB debugging on)
adb reverse tcp:8195 tcp:8195   # phone's localhost:8195 -> this machine's 8195
# then on the phone, browse to:  http://127.0.0.1:8195
```

**iOS, or no cable — a TLS tunnel.** Any tunnel that terminates HTTPS works:
```bash
cloudflared tunnel --url http://127.0.0.1:8195     # prints an https://… URL
```

**Either way, serve on all interfaces** (the default bind is loopback-only):
```bash
cd <repo>
GX_BUILD_DIR=build/shrunk-audio-only PORT=8195 HOST=0.0.0.0 node scripts/serve-game.mjs
```

Sanity check *before* blaming the game — on the phone's browser console:
```js
crossOriginIsolated            // must be true. false => stop, fix the context, nothing else works
navigator.serviceWorker.controller   // must be non-null FIRST -- see below
```

**Read `crossOriginIsolated` only once the service worker is in control.** On a header-less host the
isolation comes *from* `coi-serviceworker.js`, which cannot apply to the load that registers it: the
first visit is genuinely **not** isolated, the worker registers, calls `location.reload()`, and the
*second* load is isolated. So `crossOriginIsolated === false` immediately after **Clear site data**
— which unregisters the worker — is the expected transient, not a failure. Check
`navigator.serviceWorker.controller !== null` first; if it is null, you are on the pre-reload load
and the isolation flag means nothing yet. Only a `false` that persists *after* the worker is
controlling is the "stop, nothing else will work" case.

---

## T1 — Phone smoke test on a SMALL bundle ★ do this first

**Decides:** whether the engine, renderer and touch input work on real mobile hardware **at all** —
independently of whether the phone can hold 1.27 GiB. Those are two different questions and mixing
them is how "mobile is blocked" became folklore. Closes the platform half of `OPEN-ITEMS.md` §1c.

Build a menu-only bundle (no in-game data, no speech — small download, tiny footprint):
```bash
cd <repo>
D="<your Zero Hour install>"
GENERALS_DATA="$D" IN_GAME=0 SPEECH=0 GX_OUT_DIR=build/menu-only bash scripts/pack-assets.sh
du -sh build/menu-only/GeneralsMD/assets.data      # note the size
GX_BUILD_DIR=build/menu-only PORT=8195 HOST=0.0.0.0 node scripts/serve-game.mjs
```
Then reach it from the phone per the section above and check:

- [ ] the main menu draws, with correct fonts and cursor
- [ ] **a tap activates a button** (this is the mobile-critical one — a tap is not a click)
- [ ] tapping a **check box** in Options toggles it (the gadget type that used to fail)
- [ ] `?touchdebug=1` names each gesture you make
- [ ] does the **first** tap do something, or is it swallowed? (known UX defect, §1d — a real user
      has no incidental pointer motion to wake the shell, so mobile is its worst case)

## T2 — Phone with the FULL 1.27 GiB bundle

**Decides:** whether a phone survives the asset footprint — the half of §1c still open. Expected to
be the failure, and **how** it fails is the data: dying *after* the download points at the ~1×
resident buffer (~1.3 GiB), which is the cost that remains. Dying *during* the download would be a
surprise now that the page streams into one preallocated buffer (peak ~1× rather than ~2×, measured
3.10 → 1.66 GiB) — if that happens, check the console for `[gx] asset prefetch declined`, which
means the page fell back to `file_packager`'s own double-buffering loader.

```bash
GX_BUILD_DIR=build/shrunk-audio-only PORT=8195 HOST=0.0.0.0 node scripts/serve-game.mjs
```
- [ ] does it reach the menu? a skirmish?
- [ ] if the tab dies, **at which stage** — during the download progress, or after it completed?
- [ ] on Android you can watch it: `chrome://inspect` → the tab → Memory

⚠️ Do not conclude "mobile is impossible" from a T2 failure. It bounds the *current delivery*, not
the port. T1 is what tells you whether the platform works.

## T2b — Phone on the OPFS path (`?opfs=1`) ★ the one that most changes the answer

**Decides:** whether the asset footprint is still the mobile blocker *at all*. As of 2026-08-05 the
bring-your-own-assets path can read archives straight from OPFS instead of holding them in memory,
and on desktop that took whole-browser Pss from **1892 → 807 MiB** with **0 MiB** of archive resident
in the wasm heap (`RESULTS-2026-08-05-opfs-ondemand-reads.md`). Nobody has run it on a phone. If T2
fails and this passes, the delivery blocker is gone and §1c's mobile question changes shape.

This needs the BYO flow, so it needs a way to give the phone a Zero Hour folder — either the phone's
own copy (Android: the folder picker works in Chrome) or a desktop-hosted static export the phone
imports from. Serve the static export over **HTTPS or `localhost`**: OPFS and the folder picker need
a secure context, and `http://<LAN-IP>` is not one (see the secure-context note above).

```bash
SKIRMISH_ONLY=1 GX_BUILD_DIR=build/wasm-engine-release BYO=1 node scripts/build-static.mjs
# serve dist/ over HTTPS (or tunnel it), then on the phone open:  …/GeneralsMD/?opfs=1
```
- [ ] the import completes (it writes ~1.1 GB into OPFS — watch for a quota prompt or failure)
- [ ] the menu appears, and the console logs `[byo] OPFS on-demand reads active: N sync handle(s)`
- [ ] **if that line says `0 sync handle(s), N async fallback(s)`, note it** — that would mean iOS
      Safari (or that phone's Chrome) refuses sync access handles, which is the untested risk
- [ ] a skirmish starts and stays playable — reading on demand costs a round trip per read, so this
      is where a frame-rate cost would show up if there is one
- [ ] compare against the same build **without** `?opfs=1`: if that one dies and this one does not,
      that is the result worth writing down
- [ ] Android: `chrome://inspect` → Memory, to see the difference rather than infer it

⚠️ Everything about this feature falls back to the in-memory copy when it cannot run, **and the
fallback boots identically**. So "it worked" is not evidence the OPFS path was used — the console
line above, or `window.__gxOpfs`, is.

## T3 — Touch feel

**Decides:** the tunables, which came from Android/iOS native hardware and have never been judged in
a browser (browser adds latency; the canvas is letterboxed). §2, mobile/touch controls.

Play a skirmish on the phone (needs T2 to work, or a LAN-served small in-game bundle) and judge:

- [ ] **hold-to-deselect at 600 ms** (`LONG_PRESS_MS`) — too slow? too twitchy?
- [ ] **pinch zoom** (`PINCH_STEP_RATIO` 0.03) — too coarse/fine?
- [ ] **two-finger pan** (`PAN_GAIN` 1.0) and edge scroll (`EDGE_SCROLL_FRAC` 0.015)
- [ ] **drag = selection box** starts where you expect (`GESTURE_THRESHOLD` 12 CSS px ≈ 3 mm)
- [ ] anything that needs a keyboard on desktop and has no on-screen equivalent — list what you hit

Note the scheme is **left-button-centric** by design (tap selects *and* commands; hold deselects),
not the modern right-click-to-order convention. Judge it as that, or say you want it changed.

## T4 — Backgrounding a tab mid-match

**Decides:** the half of §1b a machine cannot reach. Two things changed on 2026-08-05
(`web-runtime/lifecycle-test.mjs`): the accumulator clamp is now **proven** — 15 s of starvation
produced no catch-up burst (104 frames recovered where a payback would be ~576) — and the old
premise turned out to name the wrong rAF. The loop is not driven by the **page's** rAF (measured 0
calls/s while simulating); it runs on a worker, where Chrome does expose `requestAnimationFrame`.
**So the open question is precisely whether a hidden tab stops its workers' rAF**, and headless
Chrome cannot hide a tab at all — hence this test.

- [ ] skirmish → switch tabs / lock the phone for ~30 s → come back. Does it resume, or freeze?
- [ ] **did it keep simulating while hidden?** Note the in-game clock before you switch away and
      after you return: if it advanced by roughly the time you were away, workers keep animating and
      a backgrounded tab is still burning CPU (and battery). If it barely moved, the loop halted.
- [ ] any catch-up burst (units teleporting/fast-forwarding) on return? The clamp says no; this is
      the confirmation on real hardware.
- [ ] on a phone, does the canvas come back **black**? That is WebGL context loss — the build now
      detects it and should offer a reload rather than silently render nothing. Confirm you get the
      message, not a black screen.
- [ ] **multiplayer:** background one peer for ~30 s in a live match. Does the match survive, desync,
      or drop the peer?

## T5 — Live 3–4 player match

**Decides:** what a machine still cannot judge. As of 2026-08-05 the lobby GUI chain **is** driven
headlessly and asserted for **3 players** (`web-runtime/mp-lobby-n.mjs`: frame-counter reset per
instance, match traffic on port 8088, lockstep spread 27 frames, zero desyncs). So this test is no
longer about whether it works at all — it is about what a human is uniquely good at: does the match
*feel* synchronised, do units respond, does anything drift over ten minutes rather than the ~20 s a
harness watches, and does a fourth player behave.

Easiest with 3–4 browser windows on one machine, or real people. **No separate broker needed** —
`serve-game.mjs` already attaches a private MQTT-over-WebSocket signaling relay at `ws://<host>/mqtt`
on the same server, so a LAN-served game does not touch the public brokers:
```bash
GX_BUILD_DIR=build/shrunk-audio-only PORT=8195 HOST=0.0.0.0 node scripts/serve-game.mjs
```
(A standalone `web-mp/broker-server.mjs` is only for fronting a *static* host, which has no relay of
its own and otherwise falls back to public brokers — see `DISTRIBUTION.md`.)
- [ ] all four reach the lobby and see each other
- [ ] the match starts for everyone
- [ ] play ~5 minutes: any desync (units diverging between screens) or stall?
- [ ] kill one peer's network briefly — does it rejoin? (lossy links are untested, §3)

## T6 — Save / load and campaign in a live tab

**Decides:** nothing about the *mechanism* — `save-load-test.mjs` proves the UI works and that a
restore rewinds the simulation clock. What no harness checks is whether the restored **world** looks
right, which only eyes can judge.

- [ ] mid-skirmish: build a few things, move units somewhere distinctive, ESC → Save/Load → Save
- [ ] load it back: are unit positions, structures, money and the minimap what you left?
- [ ] a campaign mission — served with `EXTRA='-campaign'` and a mission map:
      ```bash
      MAP='maps\USA01.map' EXTRA='-campaign' GX_BUILD_DIR=build/shrunk-audio-only PORT=8195 \
        node scripts/serve-game.mjs
      ```
      does the mission play with its own objectives, and can you save/load *inside* it?

---

## T7 — The first-run wizard, by a person who has never seen it

**Decides:** whether the flow reads as trustworthy to someone who is being asked to hand a game
folder to a web page. No harness can judge that.

Clear the site's storage first (DevTools → Application → Storage → Clear site data), then load the
BYO build and go through it. `cd dist && python3 -m http.server 8200` is enough — `localhost` is a
secure context, so `coi-serviceworker.js` registers and supplies the isolation. **Expect the page to
reload itself once on that first load** (that is the worker taking control) and expect
`crossOriginIsolated` to read `false` until it does — see the secure-context trap above before
concluding anything from it.

Two console checks worth more than "it looked fine":
```js
crossOriginIsolated   // true, once navigator.serviceWorker.controller is non-null
window.__gxOpfs       // {on:true, sync:N, …}  or  {on:false, reason:'…'} -- the downgrade is
                      // a downgrade, not a failure: the in-RAM mount still boots the game
```

- [ ] does step 1 tell you anything useful if it fails, or just stop you?
- [ ] are the sizes in step 3 believable against what you know your install to be?
- [ ] does the review step make you confident enough to press Install?
- [ ] is it clear, at every point, that your files are never uploaded — not that the game plays
      offline, since the engine itself still comes from the server on every visit?
- [ ] after installing, reload: does it go straight to the game?
- [ ] delete one `.big` from OPFS (Application → Storage → File System) and reload: do you get the
      repair screen, and does repairing take seconds rather than minutes?

---

## T8 — Keyboard shortcuts: does Ctrl+1 stay in the game?

**Decides:** whether the windowed keydown guard (`web/game-keys.js`) actually wins Ctrl+digit
against a REAL keystroke, and whether the fullscreen keyboard lock delivers the browser-reserved
combos. `game-keys-test.mjs` proves the page preventDefaults the right events — but synthetic
input never reaches the browser's own accelerator table, so only a human keystroke can decide
whether windowed Chrome honours it. (If windowed Ctrl+1 still switches tabs, that is Chrome
consuming it before the page — a fact worth recording here, not a bug in the guard; fullscreen
is then the only answer.)

Load any build, click the canvas, then — with at least two tabs open so a switch is visible:

- [ ] **windowed:** press Ctrl+1 with units selected. Does it assign a control group and stay on
      the game tab? Record `google-chrome --version` with the answer either way (IM-19).
- [ ] **fullscreen:** click the ⛶ button (top-right, next to MP). Now Ctrl+1, Ctrl+W and Ctrl+T —
      all three should reach the game / do nothing, and none should close or open a tab.
- [ ] a single Esc press should open the game's menu, NOT exit fullscreen; **holding** Esc is the
      exit gesture (Chrome's designed escape hatch — the ⛶ tooltip says so).
- [ ] leave fullscreen: do Ctrl+W / Ctrl+T work as browser shortcuts again?
- [ ] **native resolution follows the viewport (§0k):** with the game at the main menu, drag the
      Chrome window to a clearly different size and let go. Within a moment the menu should re-lay
      out for the new size (sharp, not a scaled copy of the old frame) — once, not flickering
      repeatedly during the drag. Then ⛶: the game should re-render at the screen's real resolution
      (sharp, filling the screen, HUD re-laid out) rather than a stretched/pillarboxed boot-time
      image; on an ultrawide the render narrows to a 16:9-equivalent width (letterboxed) rather than
      distorting. Move the mouse to points near the edges and corners: the in-game cursor lands under
      the OS pointer with no growing offset. Now do the same **inside a skirmish**: the match must keep
      running (no menu, no reload, no reset), the HUD rebuilt at the new size with no stale copy of
      the old bar left on screen, the money label showing the real amount. Finally open the ESC menu
      → Options while in the match, then resize: the options popup should come back at the new size.
      On a HiDPI screen (a laptop at 150–200 % scaling) the render is in DEVICE pixels — it should
      look as sharp as the desktop, not softer; if the machine's GPU cannot keep 60 fps at that size,
      `?dpr=1` on the URL drops back to CSS pixels. `resize-resolution-test.mjs` covers the mechanism
      end to end (geometry, one rebuild per gesture, menu visible afterwards, match untouched, HiDPI)
      and `skirmish-resize-test.mjs` a menu-started match; this is the only check on how it looks on
      real hardware, since headless Chromium cannot genuinely grow the viewport on fullscreen — and
      real hardware found two defects in one day (2026-08-28) that synthetic screenshots had missed.

## T9 — Two-player match across two home networks (issue #38)

**Decides:** whether the invite-link flow works between two people on different home networks -
the one multiplayer configuration that is still unverified. Headless gates prove up to 4 instances
on one machine (`mp-lobby-n.mjs`, `mp-report-test.mjs`); neither can put a real NAT pair, a real
ISP path, or a second human between the two browsers. Success and failure are both useful
results: post either.

What each side needs: the same published build reachable from both homes (for example the public
site, or one machine serving over HTTPS/a tunnel - see the secure-context note at the top; plain
`http://<LAN-IP>` from the other network cannot work), each player's own game data imported or
packed, and **distinct names** in the MP bar (both default to the same lobby name).

Try the defaults first: no port forwarding, no VPN, no router changes. Note (if you know it) each
network's shape: ordinary home NAT, or CGNAT (a WAN address in 100.64.0.0/10, or your ISP
says so), IPv4 only or IPv6 too.

1. Host: MP bar, set a name, **Host**, then **Copy invite**. Send the link to the other player.
2. Joiner: open the link (the bar opens pre-filled), set a name, **Join**. Note what the status
   line says and roughly how long it took.
3. Both: **MULTIPLAYER -> NETWORK**. Host **CREATE GAME**; joiner selects it, **JOIN GAME**; both
   land in GAME OPTIONS; host **PLAY GAME**.
4. Play at least 5 minutes. Note any desync (units/money diverging between screens), stall,
   freeze, drop or reconnect, and how the match ended.

**Report, from both players** (use the "Multiplayer across networks" issue form):

- [ ] browser and OS, build stamp (the (i) panel), host or joiner
- [ ] paste each side's connection report: open DevTools Console and run
      `await gxMpReportText()`. The lobby also logs an `[mp-report]` block at connect time; run
      the command again after a few minutes of play so the RTT in it is filled in. No console?
      Hover the `#mpinfo` line in the MP bar - its tooltip shows connect time and the path. The
      report states the connect time and whether the path was **direct or relayed via TURN**
      (candidate types such as `srflx -> host` or `relay -> srflx`), plus the signaling broker
      kind and TURN kind. It contains no IP addresses, room key or fingerprint by design.
- [ ] networks: home NAT/CGNAT as noted above, and what you shared (invite link on the public
      site, self-hosted build, tunnel)
- [ ] outcome: connected and played / connected but desynced or dropped / never connected. If it
      failed, paste the report anyway (it says "not connected" and why it gave up) plus the
      `[lobby]`, `[mqtt]` and `[rtc]` console lines from both sides, browser versions included.

Do not post a still-live invite link or room key. Do not attach game files.

## T10 — Windows (and Android) platform capture ★ settles OPEN-ITEMS section 0d

**Decides:** a prediction that has been repeated as fact-shaped prose without ever being run:
that on Windows Chrome/Edge's ANGLE defaults to Direct3D 11 and the frame cost is healthy
there (`RESULTS-2026-08-07-frame-cost-and-platforms.md`). One capture with `backend: d3d`, a
healthy frame and a valid telemetry stream turns "reasoned" into "measured"; anything else
turns it into "not as predicted", which is just as valuable and must be posted as-is.

Needs: a Windows machine, Chrome or Edge, and a Zero Hour install of your own (the deployed
site with the BYO flow, or a local serve: `node scripts/serve-game.mjs` after
`scripts/build-engine.sh z_generals` and `scripts/pack-assets.sh`).

1. Get into a **live skirmish** and play for at least 30 seconds (boot and loading spans are
   excluded by the sampler, but a menu capture is not a skirmish capture).
2. Open DevTools Console and run:
   ```js
   await gxPlatformCapture()
   ```
   It samples a 5-second forward window (`{seconds: 10}` for longer) and prints a plain-text
   block: build stamp (About panel), browser and version, GPU renderer string, the ANGLE
   backend from `window.__gxGL`, steady `frame.client` mean/median/p95, fps from the
   `client.frames` gauge, `frame.logic`, the buffer-upload gauges, `tel.dropped`, and a
   one-line assessment against the pre-registered bars (valid capture, fps >= 50,
   `frame.client` mean <= 8 ms).
3. Paste that block, unedited, as a comment on issue #31 (or reply wherever section 0d is
   being worked). Add one human line: did it feel healthy, and on what GPU/display.

**Only a valid capture counts.** If the block says `INVALID` (`tel.dropped > 0`, or no
`frame.client` spans), rerun inside the skirmish — a dropped-records stream is missing an
unknown amount and its means mean nothing (`TELEMETRY.md`).

**Android variant:** same command after the `adb reverse` recipe at the top of this file;
the report's platform/backend/fps lines are the section 0d Android numbers. Expect the
buffer-upload gauges to matter more there, which is why they are in the block.

Do not hand-roll the numbers from `gxTelemetryBuffer` instead: the earlier published snippet
derived fps as `1000/frame.client`, which overstates this port's rate roughly 3x (IM-15).
`platform-capture-test.mjs` pins the helper against fixtures with known answers.

||||||| ea200b9

---

## Machine tests you can just run

Not manual, but useful to have in one place. All are copy/paste:

```bash
cd <repo>
# Full CI (must print ALL GREEN). Heavy: builds the engine and runs every gate.
bash scripts/ci.sh

# Save/load UI round-trip, both halves, on a real GPU (~8 min)
GX_BUILD_DIR=build/shrunk-audio-only PORT=8195 MAP='Maps\Alpine Assault.map' \
  node scripts/serve-game.mjs &
sleep 5 && CAPGPU=1 node web-runtime/save-load-test.mjs http://127.0.0.1:8195/ 480000

# Replay determinism: record -> playback -> zero CRC mismatches
CAPGPU=1 GX_BUILD_DIR=build/wasm-engine-release node web-runtime/replay-determinism-test.mjs
```
