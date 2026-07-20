# Multiplayer (WebRTC LAN over the browser)

**Status: working and verified.** A full 2-player LAN match runs browser↔browser —
host creates a game, the joiner discovers and joins it, both reach the shared game
lobby, and `PLAY GAME` launches a clock-synced lockstep match with no misrouted
packets. Verified headless (two SwiftShader instances) via
[`../web-runtime/mp-2p.mjs`](../../dx8wasm/web-runtime/mp-2p.mjs) — see
[RESULTS-2026-07-20-multiplayer-and-video.md](RESULTS-2026-07-20-multiplayer-and-video.md).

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
   **Host**; the other player enters the same key and clicks **Join**. When the
   status reads `MP: peers 1`, the WebRTC mesh is up and `window.gxNet` is live.
2. **In-game LAN lobby = the match.** Both players navigate **MULTIPLAYER →
   NETWORK**. The host clicks **CREATE GAME**; the joiner sees it in the Games list,
   selects it, and clicks **JOIN GAME**. Both land in **GAME OPTIONS**; the host
   clicks **PLAY GAME**.

> Give the two players **distinct names** — the engine rejects a duplicate name
> with "Duplicate name already in game". Both instances default to `emscripten`.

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
Unit-tested by [`../web-runtime/broker-test.mjs`](../../dx8wasm/web-runtime/broker-test.mjs).

**For self-hosting, this is also the recommended production answer** to the
public-broker dependency: run signaling on the same origin that serves the game. A
STUN/TURN server is still needed for ICE across NATs (public STUN + the `ice.json`
TURN entries are used today).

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

Both harnesses live in the SDK repo's `web-runtime/` and drive real headless
Chromium (SwiftShader), so they need no visible window:

```bash
cd ~/projects/personal/dx8wasm/web-runtime

# Broker unit test (fast, no engine boot): subscribe/publish fan-out + 4KB payload.
node broker-test.mjs                       # -> BROKER TEST: PASS

# Full 2-instance path: host a room, join, discover + join the in-game game.
node mp-2p.mjs                             # lobby join
LAUNCH=1 node mp-2p.mjs                    # + click PLAY GAME -> in-match
# screenshots -> /tmp/mp2p-*.png ; a healthy run prints sentDst on ports 8086 AND
# 8088 with undeliverable == {} (zero misrouted datagrams).
```

## Known limitations / future work

- **Assets are still a server-side bundle**, not the BYO-assets client loader
  (File System Access API → OPFS) described in
  [FUTURE-remote-hosting-and-multiplayer.md](FUTURE-remote-hosting-and-multiplayer.md).
- **ICE still uses public STUN/TURN** (`ice.json`). A self-hosted coturn is the
  production hardening step; the signaling broker is already self-hostable.
- Only the 2-player LAN path has been match-verified end-to-end; the star relay and
  VIP/grace logic support N players but N>2 is untested here.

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
| `../dx8wasm/web-runtime/mp-2p.mjs` | headless 2-instance match test |
| `../dx8wasm/web-runtime/broker-test.mjs` | broker unit test |
