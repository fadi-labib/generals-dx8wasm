# Multiplayer (WebRTC LAN over the browser)

**Status: working, machine-verified only; not yet verified between two people on different networks.** A full N-player LAN match runs browser↔browser —
host creates a game, joiners discover and join it, all reach the shared game
lobby, and `PLAY GAME` launches a clock-synced lockstep match with no misrouted
packets. Verified headless via [`../web-runtime/mp-lobby-n.mjs`](../web-runtime/mp-lobby-n.mjs)
(asserting, gated under `CI_HEAVY`: frame-counter reset, match-port traffic, lockstep spread,
3- and 4-player runs). The original 2026-07-20 verification used `mp-2p.mjs`, which was later
found to be a zero-assertion viewer stuck at the ONLINE/NETWORK submenu (`GT-20`/`GT-21`,
deleted 2026-08-08) — the historical record is
[RESULTS-2026-07-20-multiplayer-and-video.md](archive/RESULTS-2026-07-20-multiplayer-and-video.md).

⚠️ **What has and has not been tested.** Tested (headless, one machine): multi-tab and multi-context
transport, the lobby GUI into live 2 to 4 instance matches, recovery from lossy links, and the trust
model ([SECURITY-MP.md](SECURITY-MP.md)). **Not verified yet:** a match between two people on
different home networks, or any match with a second human on a second machine over a real network.
That needs a human and lives in [MANUAL-TESTS.md](MANUAL-TESTS.md) T9, starting with the
secure-context trap (a phone on `http://<LAN-IP>` can never work). If you try it, please report
what happened (both outcomes help) with the "Multiplayer across networks" form:
<https://github.com/fadi-labib/generals-dx8wasm/issues/new/choose>. The lobby now records what
such a report needs - connect time and the selected ICE path (direct, or relayed via TURN) from
`getStats()`, candidate types only - in the console `[mp-report]` lines and on demand via
`await gxMpReportText()` on each side (gated by `web-runtime/mp-report-test.mjs`). Desync remains
the engine's own CRC verdict, read off the match, not inferred from transport stats.

This document is the durable reference for how it works, how to use it, and how to test it.

---

## The idea in one paragraph

Generals' netcode is **deterministic lockstep**: peers exchange only input commands,
never game state. None of that changes on the web. The only thing swapped is the
**transport**: the browser has no UDP sockets, so the game's single UDP socket is
bridged to a **WebRTC DataChannel peer-mesh**. The game's own LAN lobby (host
discovery via `255.255.255.255` broadcast, then per-IP unicast) runs completely
unchanged on top of virtual IPs. The player just does one extra step up front —
enter a room key and click **Host**/**Join** in a small browser overlay — to bring
the mesh up before opening the in-game LAN screen.

## Two-stage UX

```
┌─ Browser overlay (top-right) ────────┐     ┌─ Engine's own LAN lobby ─────────┐
│  [ROOM-KEY] [Host] [Join]  MP: peers │ →   │ MULTIPLAYER → NETWORK            │
│  establishes the WebRTC mesh         │     │ CREATE GAME / JOIN GAME / play   │
└──────────────────────────────────────┘     └──────────────────────────────────┘
   transport rendezvous                         the actual match, unchanged
```

1. **Overlay = transport rendezvous.** Host generates/enters a room key and clicks
   **Host**, then **Copy invite** (a link carrying the room, the host's certificate fingerprint and
   name) or reads out the room key and the **host code** shown next to it (`XXXXX-XXXXX`). The other
   player opens the link, or pastes/types the room key and code (any order or case; the key alone also
   works but is marked *NOT verified*) into the same box and clicks **Join**. Both can set a name; the
   bar then shows "Connected to NAME · host code … — verified by the invite link / host code". When the
   status reads `MP: peers 1`, the WebRTC mesh is up and `window.gxNet` is live.
2. **In-game LAN lobby = the match.** Both players navigate **MULTIPLAYER →
   NETWORK**. The host clicks **CREATE GAME**; the joiner sees it in the Games list,
   selects it, and clicks **JOIN GAME**. Both land in **GAME OPTIONS**; the host
   clicks **PLAY GAME**.

> Give the two players **distinct names** — the engine rejects a duplicate name
> with "Duplicate name already in game". Both instances default to `Commander`.

## Architecture / layers

Everything below `WebUDP.cpp` is the stock engine, unchanged. Everything above it is
the JS bridge in [`web-mp/`](../web-mp/), loaded by `scripts/serve-game.mjs` before
the engine.

```
 Engine (pthread)         │  game's LAN lobby, ConnectionManager, lockstep — UNCHANGED
   LANAPI.cpp             │  LAN discovery/lobby on port 8086; advertises the mesh VIP  ← wasm fix
   Network / Transport    │  in-game datagrams on port 8088
   UDP  (WebUDP.cpp)      │  Bind/Write/Read → gxNet via MAIN_THREAD_EM_ASM  (#ifdef __EMSCRIPTEN__)
 ───────────────────────  │  ── main-thread boundary (SharedArrayBuffer heap) ──
 JS bridge (main thread)  │
   netbridge.js  (gxNet)  │  UDP-over-WebRTC: virtual IPs 10.77.0.N, star relay, per-socket queues
   lobby.js   (gxLobby)   │  rooms, VIP assignment, mesh introductions, keepalive/reconnect
   signaling.js           │  GxMqttClient (MQTT/WS) · GxSignaling (room topics) · GxRtcPeer (WebRTC)
   local-broker.mjs       │  private MQTT-over-WebSocket relay served by serve-game.mjs   ← new
```

### `netbridge.js` — `gxNet` (UDP-over-WebRTC)

Presents a virtual UDP layer to `WebUDP.cpp`:

- `bind(handle, ip, port)` → register a virtual socket, return the assigned virtual IP.
- `send(handle, dstIP, dstPort, ptr, len)` → route one datagram from the wasm heap.
- `recv(handle, dstPtr, maxLen, ipPtr, portPtr)` → pop one queued datagram.

Topology is a **star with the host as relay**. Every player gets a host-order
virtual IPv4 `10.77.0.N` (host = `10.77.0.1`). Each joiner holds one DataChannel to
the host; the host forwards unicast between joiners and fans broadcasts out to
everyone — so the LAN lobby's `255.255.255.255` discovery and per-IP unicast work
unchanged for N players with no full mesh. Wire frame is a 12-byte little-endian
header (`srcIP|srcPort|dstIP|dstPort`) + payload; per-socket inbound queues drop
oldest at 256 (UDP semantics).

### `lobby.js` — `gxLobby`

Room create/join, VIP assignment, and peer lifecycle. The host assigns `10.77.0.N`,
introduces joiners to each other (`meet`), and holds a dropped joiner's VIP in a
grace window so a reconnect keeps the same address (the game never sees the player
change IP — it just experiences a lag spike). Each channel runs a 2 s ping/pong
keepalive with ICE-restart → full re-dial recovery.

### `signaling.js` — WebRTC rendezvous

- `GxMqttClient` — a minimal MQTT 3.1.1 client over WebSocket (CONNECT / SUBSCRIBE /
  PUBLISH / PING), used **purely as a signaling bus**.
- `GxSignaling` — room topics `p2pt/{key}/req` (broadcast) and `p2pt/{key}/to/{peer}`
  (unicast) carry the `join`/`welcome`/`meet`/`offer`/`answer`/`ice` handshake.
- `GxRtcPeer` — one `RTCPeerConnection` + DataChannel (`{ordered:false,
  maxPacketLifeTime:150}` — bounded-latency partial reliability, near-UDP).

Once the DataChannels connect, signaling is **out of the loop** — all game traffic is
peer-to-peer.

### `WebUDP.cpp` — the engine seam

`Core/GameEngine/Source/GameNetwork/WebUDP.cpp` (`#ifdef __EMSCRIPTEN__`) replaces
`udp.cpp`. `UDP::Bind/Write/Read/close` proxy to `gxNet` via `MAIN_THREAD_EM_ASM`
(the game runs on a `PROXY_TO_PTHREAD` worker; gxNet lives on the main thread; the
SharedArrayBuffer heap lets JS read/write the pthread's buffers directly).

## The private signaling broker

`web-mp/local-broker.mjs` is a **dependency-free MQTT-over-WebSocket broker** served
by `serve-game.mjs` itself at `ws://<host>/mqtt`. It exists because the WebRTC
signaling previously depended on **free public MQTT brokers** (HiveMQ / Mosquitto /
EMQX), which rate-limit and stall — making multiplayer setup an unreliable coin flip
(`mesh peers -> A:0 B:0`). The local relay makes signaling **on-origin, private, and
deterministic**; the public brokers remain in the list only as a fallback.

`serve-game.mjs` prepends `ws://<origin>/mqtt` to `gxNetConfig.mqttBrokers`, so it is
preferred automatically. `GxMqttClient` is **unchanged** — the relay speaks exactly
its wire format (CONNECT→CONNACK, SUBSCRIBE→SUBACK, PUBLISH→fan-out, PINGREQ→PINGRESP,
with hand-rolled RFC-6455 framing incl. the 16-bit length path for SDP payloads).
Unit-tested by [`../web-runtime/broker-test.mjs`](../web-runtime/broker-test.mjs).

**For self-hosting, this is also the recommended production answer** to the
public-broker dependency: run signaling on the same origin that serves the game. A
STUN/TURN server is still needed for ICE across NATs: by default public STUN plus the shared
"Open Relay" TURN from `web-mp/signaling.js`; a static build can bake in your own with
`TURN_URLS` / `TURN_USERNAME` / `TURN_CREDENTIAL` / `STUN_URLS` (see
[`DISTRIBUTION.md`](DISTRIBUTION.md#turn--stun-for-a-static-host); a static TURN credential is
visible to every visitor).

## The LAN-IP fix (why join used to time out)

The single bug that blocked the in-game match: on Emscripten there are no network
interfaces, so `IPEnumeration` (`getifaddrs`/`gethostbyname`) returns a **bogus** LAN
address, and `LanLobbyMenuInit` fed that to the LAN layer as the host's advertised
IP. Discovery still worked (it's a broadcast, and gxNet stamps the sender's real VIP
independently), but the joiner read the **advertised** address and unicast its join
request there — which matched no mesh peer and was dropped → **"Connection timed
out."**

Fix (engine commit `21bfa980a`): `LANAPI::SetLocalIP` advertises the gxNet-assigned
VIP under `__EMSCRIPTEN__` (queried via `MAIN_THREAD_EM_ASM_INT(gxNet.myVip)`), with a
re-sync in `LANAPI::update` so a joiner picks up its VIP once the host answers.

Ports involved: **8086** = LAN lobby / LANAPI (discovery + lobby state); **8088** =
in-game transport (the lockstep game-command channel).

## How to test (headless)

Both harnesses live in this repo's `web-runtime/` and drive real headless
Chromium (SwiftShader), so they need no visible window:

```bash
cd ~/projects/personal/generals/generals-dx8wasm/web-runtime

# Broker unit test (fast, no engine boot): subscribe/publish fan-out + 4KB payload.
node broker-test.mjs                       # -> BROKER TEST: PASS

# Connection-report instrumentation (issue #38): invite-link connect on both sides, asserting
# connect time, host-code agreement and the getStats direct-vs-relayed classification.
node mp-report-test.mjs

# Full N-instance path: lobby GUI into a live lockstep match, with assertions.
# (mp-2p.mjs, the old 2-instance viewer, was deleted 2026-08-08 — it had no
# assertions and never actually reached the LAN lobby, GT-21.)
node mp-lobby-n.mjs                        # default N; screenshots at every asserted stage
N=4 node mp-lobby-n.mjs                    # 4-player
```

## What keeps players in step (and what deliberately does not)

**Nothing stops one player rendering faster, and that is by design.** Render and simulation are
decoupled: `frame.client` runs at the browser's rAF cadence (display refresh) while the logic frame
is gated separately, so a player at 144 fps and one at 30 draw the same simulation more or less
often without desyncing. Four things hold the *simulation* together:

1. **A hard lockstep barrier.** `Network::update()` sets `m_frameDataReady` only when
   `AllCommandsReady(TheGameLogic->getFrame())`, and `GameEngine::canUpdateNetworkGameLogic()`
   refuses to advance without it. **No client runs a logic frame until every player's commands for
   that frame have arrived.** The fast machine simply waits.
2. **A run-ahead window, so the barrier rarely bites.** Commands are issued for
   `getFrame() + m_runAhead` (`Network.cpp:493`; run-ahead starts at 30 frames), so you execute
   frame N while transmitting for N+30 and ordinary latency is hidden. That window is exactly what
   `mp-lobby-n.mjs` observes as the "lockstep spread stays at 11–27 frames" — the spread is the
   cushion, not a defect.
3. **Adaptive self-slowdown ahead of the barrier.** If the minimum cushion across peers drops below
   `m_networkRunAheadSlack` (10%) of the run-ahead, a client lengthens its own frame delay by 10%
   and flags `m_didSelfSlug`, so a fast player throttles *before* a lag spike freezes everyone.
4. **A negotiated common rate — set by the SLOWEST player.**
   `ConnectionManager::updateRunAhead()` calls `getMinimumFps()`, which takes the minimum across all
   connected slots, clamps it to `[MIN_LOGIC_FRAMES, m_framesPerSecondLimit]`, and broadcasts it;
   peers adopt it via `processRunAheadCommand` (`m_frameRate = msg->getFrameRate()`). A comment at
   the call site notes the average is fed by the **display** frame rate, not the logic rate.

### Why that last point matters for this port

Because the negotiated rate follows the slowest player's *display* frame rate, **your rendering
performance is everyone's problem**. Before the 2026-08-07 buffer fix a client on Chrome's default
ANGLE/OpenGL backend rendered at **33.8 fps**, which would drag the whole match's simulation toward
~34 for every player; after the fix it is **59.3 fps**, putting the negotiation at the 60 clamp
(`AB-27`, [LESSONS-2026-08-07.md](archive/LESSONS-2026-08-07.md)).

So the ANGLE-backend warning in `web/gl-backend.js` was never only about the person reading it, and
the buffer fix is a multiplayer fix as much as a rendering one.

**Measured 2026-08-08 — the coupling is real and ~1:1.** `mp-lobby-n.mjs` with `THROTTLE=50`
(opt-in mode: CPU-throttles the last instance via CDP mid-match): the throttled instance fell
30.3 → 15.3 logic fps and the **un-throttled** peer fell 30.3 → 15.9 alongside it. The match
converges on the slowest player's rate, exactly as read from source above. Note `THROTTLE=8`
produced a 0% drop even on the throttled instance — a throttle below the logic tick's budget never
bites — so the mode carries an instrument-validity gate (throttled must drop ≥25%) that refuses to
interpret such runs.

⚠️ This was measured on one machine with a throttled instance. Two real machines of different speed
have not been tried: see [MANUAL-TESTS.md](MANUAL-TESTS.md).

### Both players must run the same build

Two different builds of the engine can compute different results, and the match then desyncs. The engine's own check
cannot see this on the web, because its executable checksum holds only the version number there. So the lobby compares
builds (`gxMpBuildId()` in `web-mp/lobby.js`: the game, engine and dx8wasm commits stamped into the page) before the
joiner gets an address. If they differ, the joiner is told to reload the page and the host is told why nobody joined.
This typically happens when a tab stays open across a release. Pages from before this check (v0.3.8 and older) are
refused too; only the host sees the reason for those. Two dev servers have no stamp and accept each other.
Test: `web-runtime/mp-version-test.mjs`.

## Known limitations / future work

- **The default TURN relay does not work.** On 2026-12-24 the shared public Open Relay server refused
  its public login from two different clients. Players whose networks can connect directly are not
  affected; players behind strict routers cannot connect. Set `TURN_URLS` to a relay of your own.
- **ICE defaults to public STUN and that shared public TURN** (`web-mp/signaling.js`). A self-hosted
  coturn is the production hardening step and is now a build option (`TURN_URLS` etc.). Its
  credential is baked into the page JS and so readable by everyone; short-lived credentials from a
  TURN provider's API are the follow-up (not implemented).
- Matches of 2 to 4 players are verified on one machine. A match between two home networks is not
  verified yet.

## Files

| File | Role |
|---|---|
| `web-mp/netbridge.js` | `gxNet` — UDP-over-WebRTC bridge |
| `web-mp/lobby.js` | `gxLobby` — rooms, VIPs, peer lifecycle |
| `web-mp/signaling.js` | MQTT/WS signaling + WebRTC peers |
| `web-mp/local-broker.mjs` | private MQTT-over-WebSocket relay (new) |
| `scripts/serve-game.mjs` | serves the game + attaches the broker + overlay |
| `engine/.../GameNetwork/WebUDP.cpp` | engine UDP → gxNet seam |
| `engine/.../GameNetwork/LANAPI.cpp` | LAN lobby; advertises the mesh VIP (fix) |
| `web-runtime/mp-lobby-n.mjs` | headless N-instance lobby→match harness (asserting, `CI_HEAVY`) |
| `web-runtime/broker-test.mjs` | broker unit test |
