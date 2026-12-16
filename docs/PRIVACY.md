<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Privacy

What the public site (https://generals.fadilabib.com) does with your data. This describes the code
in this repository as of the date below; it is not legal advice.

*Last checked against the code: 2026-12-13.*

## Short version

- The site has **no accounts, no analytics, no advertising and no telemetry that leaves your
  browser**, unless you turn on the **opt-in gameplay dataset** (below), which is off by default
  and exists only in builds that enable it. A problem report goes to GitHub only if you open and
  submit it yourself.
- Your game files are copied from your install folder into browser storage on your own computer.
  They are **never uploaded**.
- Single-player sends nothing to anyone but the host that serves the page (and the dataset relay,
  if you turned the gameplay dataset on).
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
copy console lines by hand (or use **Report a problem**, below).

## Problem reports

When something goes wrong, the page can help you report it, but **it never sends anything on its
own**. `web/problem-report.js` keeps a short in-memory record of the session's failures, and you
decide whether to report them.

- **How you get there.** The About (i) panel has a **Report a problem** button. The page may also
  show a small "Something went wrong. Help fix it?" notice, only after an uncaught script error, an
  engine crash (abort), a lost graphics context, or an input watchdog verdict that indicates clicks
  are being lost. It shows at most once per kind per page load. "Don't show again" stores
  `gx-problem-toast-off` in localStorage (see the table below). The notice never sends anything.
- **What you see.** A dialog shows the complete report text and the issue fields it fills in.
  **Nothing has been sent at that point.**
- **What happens when you click "Open GitHub issue".** Your browser opens a new tab on github.com
  with this repository's bug form filled in from the link (title, build stamp, browser and OS, GPU
  line, and the report). You can edit or delete anything there, and nothing is filed unless you
  submit it yourself on GitHub, with your GitHub account. **A submitted issue is public.**
  "Copy report" puts the text on your clipboard instead. If the report is too long for a link, the
  link carries a shortened version and "Copy report" copies the full text.
- **What the report contains:** the build stamp; browser name, major version and OS family; the
  GPU renderer string and graphics backend the page detected; screen and window size,
  device-pixel ratio, whether the page is fullscreen and cross-origin isolated; whether the game
  data is your own imported copy (and whether on-demand OPFS reads are on) or bundled; the last
  20 `[gxinput]` watchdog verdicts and the last 10 uncaught errors, unhandled promise rejections
  and engine abort messages, timed from page load; recent WebGL context losses; the latest engine
  state gauges (`logic.frame`, `logic.paused`, `gui.*`, `engine.active`); a rough "where" (loading,
  import wizard, ESC menu open, and so on); and whether you are hosting or joined a multiplayer room
  and how many peers are connected.
- **What it never contains:** your multiplayer name, room keys, host codes, invite links,
  certificate fingerprints (yours or other players'), IP addresses, file or folder paths, the page
  URL's query string, or anything you typed. The page removes these from error messages and other
  free text before showing the report (by value and by pattern). Check the text before you submit
  anyway: it is shown to you for exactly that reason.

## Opt-in gameplay dataset

Match replays can help research on how the game is played and train and evaluate game-playing AI.
You can choose to share yours. This is **off by default** and nothing is sent unless you turn it on.

- **Only in builds that enable it.** The feature is compiled into the site only when the build sets
  `DATASET_RELAY_URL` (see [`relay/README.md`](../relay/README.md)). A build without it has no
  toggle, no upload code and makes no extra requests (checked by
  `web-runtime/dataset-killswitch-test.mjs`). If the About panel shows no "Share anonymous gameplay
  data" switch, the build you are using does not collect anything.
- **How you turn it on or off.** The About (i) panel has the switch "Share anonymous gameplay data
  (match replays) to help research and train game-playing AI", with a short note on what it does.
  The choice is stored in this browser only (localStorage `gx-dataset-consent`) and you can switch
  it off at any time. Switching off stops sending at once and drops anything still waiting to be
  sent. Switching on again starts a new session ID.
- **Session ID.** Turning it on creates a random 128-bit session ID in your browser. Uploads carry
  only this ID; it is not linked to a name, account, multiplayer identity or IP address. The panel
  shows it, and the last few earlier IDs, so you can ask for deletion.
- **What is sent, at the end of a match** (skirmish or multiplayer, at least 10 seconds of game
  time, only matches that finished while the switch was on):
  - the match replay, the game's own record of every order given, so the match can be re-simulated;
    every player name in it is replaced by `P1`…`P8`, network addresses by placeholders, beacon
    text by underscores, and the recorded start time is rewritten as UTC;
  - a small description: map name (a map from your own map folder is sent as "custom", not by
    its folder name), slot factions, colours, start positions and teams, AI levels,
    number of frames, game mode, build stamp (game, engine and graphics-layer version), and
    browser name and major version.
- **Snapshots.** If the input watchdog finds that clicks are being lost, the page may also send a
  short technical snapshot of engine and input state (at most 3 per page load, at most 64 KB, with
  the same scrubbing as problem reports), only while the switch is on.
- **Never sent:** your name, chat, lobby or room names, room keys, host codes, invite links, IP
  addresses, anything you type, file or folder paths, the page address.
- **Where it goes.** Your browser sends it to a small relay (a Cloudflare Worker, code in
  [`relay/`](../relay/)) that checks it and stores it in a Cloudflare R2 bucket. Cloudflare, like
  any host, sees your IP address when the browser connects; the relay code never reads or stores
  it, and its request logging is switched off. Once a month the maintainer moves the data from R2
  to his own storage and deletes it from R2 (see [`DATASET.md`](DATASET.md)).
- **Why and who.** To study how the game is played and to train and evaluate game-playing AI. The
  data may be published as a research dataset. The legal basis is your consent, which you can
  withdraw at any time with the switch; withdrawal does not affect data sent before it.
- **How long.** As long as the dataset is useful for this purpose. Deleted on request.
- **Deletion.** Send the session ID shown in the About panel to the maintainer (see Contact) and
  all data stored under it is deleted. Without the ID the data cannot be found, because nothing
  else identifies you. Data already included in a published dataset release cannot be recalled
  from copies others have made.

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
| localStorage | `gx-problem-toast-off` | set if you chose "Don't show again" on the "Something went wrong" notice |
| localStorage | `gx-dataset-consent` | only in builds with the gameplay dataset: whether you turned sharing on, your current session ID and up to 3 earlier ones |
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
- Turning off the gameplay dataset switch stops future uploads. To delete data already sent, see
  [Opt-in gameplay dataset](#opt-in-gameplay-dataset) (note the session ID before clearing the
  site's data: it is stored only in your browser).
- A fresh multiplayer identity is created next time if the old one is gone. Messages already seen by
  a broker or other players cannot be recalled by this project.

## Contact

Questions or concerns: open an issue at <https://github.com/fadi-labib/generals-dx8wasm/issues>.
For a security problem use [`SECURITY.md`](../SECURITY.md) instead.

Operator: Fadi Labib (individual, non-commercial project). Contact: GitHub issues or the security policy.

Gameplay dataset deletion requests: use the contact details on <https://fadilabib.com>, or a GitHub
issue (a session ID posted in a public issue becomes public, which links that data to your GitHub
account; prefer the private route).
