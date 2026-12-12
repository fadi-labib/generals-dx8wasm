<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Privacy

What the public site (https://generals.fadilabib.com) does with your data. This describes the code
in this repository as of the date below; it is not legal advice.

*Last checked against the code: 2026-12-12.*

## Short version

- The site has **no accounts, no analytics, no advertising and no telemetry that leaves your
  browser**.
- Your game files are copied from your install folder into browser storage on your own computer.
  They are **never uploaded**.
- Single-player sends nothing to anyone but the host that serves the page.
- **Multiplayer reveals your IP address** to the other players, to third-party signaling brokers
  and to STUN/TURN servers (below).

## Where the page is served from

The site is hosted by Vercel. Like any web host, it sees standard request data (IP address,
user agent, requested URL, time) in its logs. The page itself loads no third-party scripts, fonts or
trackers: the About panel links open other sites only if you click them.

## Telemetry stays in your tab

The engine and page produce performance and input diagnostics (frame timings, click counters,
watchdog messages). `web/telemetry.js` keeps them in an in-memory buffer (`window.gxTelemetryBuffer`,
bounded) and prints them to the browser console with the prefixes `[gxotel]` and `[gxinput]`. Nothing
sends them anywhere. They are gone when you close the tab, and they are why a bug report asks you to
copy console lines by hand.

An **opt-in gameplay dataset for research, including training game-playing models, is planned but
not active**: nothing is collected today. If it is built, it will be opt-in, will be disclosed in the
About panel, and this file will be updated before it is switched on.

## What is stored on your computer

All of this stays in your browser profile, under the site's origin.

| Where | Name | What |
|---|---|---|
| OPFS (origin-private files) | `gx-assets/` | the game archives you imported, plus the manifest `.gx-manifest.json` used to check them |
| IndexedDB | `gx-byo` (store `handles`, key `gameFolder`) | a handle to the install folder you picked, so a repair can re-read it after a permission prompt |
| IndexedDB | database for the `/gxuser` mount (Emscripten IDBFS) | saved games, replays, `options.ini` and the map cache |
| IndexedDB | `gx-mp` (store `certs`) | the ECDSA certificate used as your multiplayer identity (see below) |
| localStorage | `gx-mp-name` | the multiplayer display name you typed |
| localStorage | `gx-gl-hint-dismissed` | set if you dismissed the slow-graphics-backend notice |
| sessionStorage (per tab) | `gx-mp-cert` | random id selecting this tab's certificate in `gx-mp` |
| sessionStorage (per tab) | `gx-mp-identity` | the room, role and virtual address of your current multiplayer session, for reconnecting after a reload; removed when you disconnect |
| Service worker | `coi-serviceworker.js` | adds the cross-origin-isolation headers the engine needs; it does not keep a cache of your data |

The browser may also ask to make storage persistent so the import is not evicted.

## Multiplayer

Multiplayer is optional and starts only when you host or join a room. Then:

- **Other players see your IP address.** Game traffic goes directly between browsers over WebRTC.
  The names you set are shown to the other players.
- **Signaling brokers.** To find each other, browsers exchange connection offers through a public
  MQTT broker, using topics derived from the room key (`p2pt/<room key>/...`). The broker therefore
  sees the room key, the connection offers and network candidates (which contain IP addresses and
  your certificate fingerprint), and your IP address as the client. Anyone who knows the room key
  can read and write those topics. The defaults in `web-mp/signaling.js` (replaceable at build time) are:
  - `wss://broker.hivemq.com:8884/mqtt`
  - `wss://test.mosquitto.org:8081/mqtt`
  - `wss://broker.emqx.io:8084/mqtt`

  These are third-party services outside this project's control. A build can be configured to use
  a broker of its own (`BROKER=` / `BROKER_ONLY=1`, see [`DISTRIBUTION.md`](DISTRIBUTION.md)); this
  file describes the defaults in the code, so check the build you are using. Likewise a build can
  use its own TURN/STUN servers (`TURN_URLS`, `STUN_URLS`), in which case the Metered entry below
  is not contacted.
- **STUN and TURN servers.** To connect across NATs the browser contacts these servers, which see
  your IP address; a TURN relay also carries the encrypted game traffic when no direct path exists.
  The defaults in `web-mp/signaling.js` (replaceable at build time with `TURN_URLS` / `STUN_URLS`) are:
  - `stun:stun.l.google.com:19302`, `stun:stun1.l.google.com:19302` (Google)
  - `stun:stun.cloudflare.com:3478` (Cloudflare)
  - `turn:a.relay.metered.ca` on ports 80 and 443, UDP and TCP (Metered "Open Relay", a shared
    free service using public credentials)
- **Identity.** Your identity in a room is the fingerprint of a certificate generated in your
  browser and kept in IndexedDB as above. It is not linked to a name, e-mail or account.
- After connection, the brokers are out of the loop, but the STUN/TURN involvement lasts as long
  as the connection needs it.

Single-player and the import wizard use none of these servers.

## Deleting your data

- In the game page, open the **About (i)** panel and use **Manage game data**, then **Delete game
  data**, to remove the imported game files. Your original install is not touched.
- To remove everything the site stored (saves, replays, options, identity, name, service worker),
  clear the site's data in the browser: in Chrome or Edge, open the padlock or tune icon next to the
  address bar, choose Site settings, then **Delete data** (or Settings, Privacy, Site settings,
  View permissions and data stored across sites, search for the site name).
- A fresh multiplayer identity is created next time if the old one is gone. Messages already seen by
  a broker or other players cannot be recalled by this project.

## Contact

Questions or concerns: open an issue at <https://github.com/fadi-labib/generals-dx8wasm/issues>.
For a security problem use [`SECURITY.md`](../SECURITY.md) instead.

Operator: Fadi Labib (individual, non-commercial project). Contact: GitHub issues or the security policy.
