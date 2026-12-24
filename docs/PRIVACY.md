<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Privacy

What the public site (https://generals.fadilabib.com) does with your data. This describes the code
in this repository as of the date below; it is not legal advice.

*Last checked against the code: 2026-12-24.*

## Short version

- **As of 2026-12-24 the public site is built without data collection. It uploads no gameplay data.**
  The code for it exists and is described below, so you can see what would be sent. If it is switched
  on, this page will say so and the site will show a notice.
- The site has **no accounts, no advertising and no tracking of who you are**. A build that enables
  collection gathers **anonymous gameplay data** (replays, match results, error reports and
  input-watchdog snapshots), **on by default**. Each of the four kinds is a separate switch you can
  turn off at any time, in the notice the page shows or in the About panel. Nothing in it
  identifies you. A problem report goes to GitHub only if you open and submit it yourself.
- Your game files are copied from your install folder into browser storage on your own computer.
  They are **never uploaded**.
- Single-player sends nothing to anyone but the host that serves the page and, for the streams you
  left on, the data relay (below).
- **Multiplayer reveals your IP address** to the other players, to third-party signaling brokers
  and to STUN/TURN servers (below).

## Where the page is served from

The site is hosted by Vercel. Like any web host, it sees standard request data (IP address,
user agent, requested URL, time) in its logs. The page itself loads no third-party scripts, fonts or
trackers: the About panel links open other sites only if you click them.

## Performance diagnostics stay in your tab

The engine and page produce performance and input diagnostics (frame timings, click counters,
watchdog messages). `web/telemetry.js` keeps them in an in-memory buffer (`window.gxTelemetryBuffer`,
bounded) and prints them to the browser console with the prefixes `[gxotel]` and `[gxinput]`. The
buffer as a whole is never sent. It is gone when you close the tab, and it is why a bug report asks
you to copy console lines by hand (or use **Report a problem**, below). Two things take pieces of
it: an **input watchdog snapshot** (one of the anonymous streams below, if you left it on) carries
up to 200 input, interface and pause lines from the 5 seconds around the watchdog's verdict, and an
**error report** carries the last logic frame number. Nothing else leaves the page from this area.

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

## Anonymous gameplay data

Match replays and results help research on how the game is played and train and evaluate
game-playing AI. Error reports and watchdog snapshots help find bugs. This data is collected
**anonymously and is on by default**; you can switch each kind off.

- **Only in builds that enable it.** The feature is compiled into the site only when the build sets
  `DATASET_RELAY_URL` (see [`relay/README.md`](../relay/README.md)). A build without it has no
  notice, no upload code and makes no extra requests (checked by
  `web-runtime/dataset-killswitch-test.mjs`). If the page shows no data notice and the About panel
  has no "Anonymous gameplay data" section, the build you are using collects nothing.
- **The notice.** While any stream is on and you have not dismissed it, the page shows a small bar:
  "This site collects anonymous gameplay data (replays, match results, errors) to improve the game
  and train its AI. Nothing identifies you." with **Turn off** (every stream off at once, anything
  waiting to be sent is dropped) and **Details** (the About panel section below).
- **The four streams.** The About (i) panel, under "Anonymous gameplay data", has one checkbox per
  stream and **Turn all off**:
  - **Error reports (what broke, browser, build)**: when the page hits an error (an uncaught script
    error, an unhandled rejection, an engine abort or error line, a lost graphics context), a short
    report: error kind and message, where in the code it happened (script and line), a short stack,
    how many times it repeated within a second, the time, the tab ID, the build stamp, browser name
    and major version, and, if it happened during a match, the match ID and logic frame. Text is
    scrubbed the same way as problem reports. At most 20 per page load.
  - **Input watchdog snapshots**: if the input watchdog finds that clicks are being lost, a short
    technical snapshot of engine and input state (at most 3 per page load, at most 64 KB, scrubbed
    the same way): the watchdog's verdict and the numbers behind it (for the clicks it judged: how
    many there were and which part of the game took each), how many clicks since the page loaded
    reached each stage (page, engine, game windows), the last 8 clicks the game traced (where each
    landed and which part of the game handled it), whether the tab was visible and had keyboard
    focus, which page element had it (its type and id, never its contents), fullscreen and
    pointer-lock state, window, screen and canvas sizes, the display scale (device pixel ratio),
    the engine state gauges, the build stamp, browser name, major version and OS family, the
    tab ID and the time, and **up to 200 recent telemetry lines** from the in-memory buffer above
    (input, interface, pause and frame-counter lines from the 5 seconds before and after the
    verdict).
  - **Match replays (player names removed)**: at the end of a match (skirmish or multiplayer, at least
    10 seconds of game time), the match replay, the game's own record of every order given, so the
    match can be re-simulated; every player name in it is replaced by `P1`...`P8`, network addresses
    by placeholders, beacon text by underscores, and the recorded start time is rewritten as UTC. With
    it goes a small description, and nothing else: the tab ID (sent under the name `session`); a
    match ID (a fingerprint of the tab ID and the match's start time, so the replay and that match's
    error reports can be matched up); a game key (a fingerprint of the match settings, so copies of
    the same multiplayer match can be grouped); the build stamp; browser name and major version; the
    map name (a map from your own map folder is sent as "custom"); for each of the 8 slots, whether
    it was a human, an AI, open or closed, and for players and AIs the faction, colour, start
    position, team and AI level; how many humans played; which slot was yours; the match length in
    frames; whether the game detected a desync; whether the match was quit early; the game mode and
    difficulty numbers; how many orders were recorded; the replay's size and SHA-256 fingerprint;
    and, if the results switch is on, the match result (next item).
  - **Match results and score stats**: with the replay's description, the outcome of each slot (won,
    lost or none) and its score counters (units and buildings built, lost and destroyed, money earned
    and spent). Numbers only, no names. If you were defeated and then left while three or more sides
    were still playing, your result is recorded as "no result" (`none`), because the game had not
    decided the match yet. If you switch results off but leave replays on, the replay is sent
    without them.
- **Anonymous.** Each upload carries only a random 128-bit **tab ID**, made when the page loads and
  kept in memory until the tab closes. It is not stored on your computer and is not linked to a
  name, account, multiplayer identity or IP address; a new tab or a reload gets a new one. There is
  no way to tell that two tab IDs came from the same person.
- **Never sent:** your name, chat, lobby or room names, room keys, host codes, invite links, IP
  addresses, anything you type, file or folder paths, the page address.
- **Your choices.** They are stored in this browser only (localStorage `gx-data-choices`: which
  streams you turned off or on, whether you chose **Turn all off**, and whether you dismissed the
  notice), and only after you change something or dismiss the notice. After **Turn all off**, only
  the kinds you tick again are sent, one box at a time; this also covers kinds of data a later
  version of the site may add, which stay off for you unless you tick their box. Nothing else identifying is stored on your device. Switching a
  stream off stops its sending at once and drops anything of it still waiting. The site operator can
  also lower a stream remotely (switch it off, ask for opt-in, or sample only part of the tabs);
  this can only reduce collection, never add a stream. Daily budgets on the relay can stop a stream
  for the rest of a tab's life.
- **Multiplayer.** In a multiplayer match your replay is uploaded if **your** replays switch is on,
  even if another player turned theirs off: the replay holds no names or addresses, so it identifies
  no one, and every player's copy of the same match is the same match. If you do not want your
  matches recorded, turn replays off before you play.
- **Where it goes.** Your browser sends it to a small relay (a Cloudflare Worker, code in
  [`relay/`](../relay/)) that checks it and stores it in a Cloudflare R2 bucket. Cloudflare, like
  any host, sees your IP address when the browser connects; the relay code never reads or stores
  it, and its request logging is switched off. Once a month the maintainer moves the data from R2
  to his own storage and deletes it from R2 (see [`DATASET.md`](DATASET.md)).
- **Why and who.** To study how the game is played, to train and evaluate game-playing AI and to fix
  bugs. **Replays and match results may be published as a research dataset. Error reports and
  watchdog snapshots stay private** and are never published. The operator is the maintainer (see
  Contact).
- **How long.** As long as the data is useful for these purposes.
- **Deletion is not possible.** Nothing in the data links it to a person: there is no account, no
  IP address and no ID that survives the tab, so the maintainer cannot find "your" data. The
  switches stop future collection; they cannot recall what was sent earlier, and data already in a
  published dataset release cannot be recalled from copies others have made.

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
| localStorage | `gx-data-choices` | only in builds with the anonymous gameplay data, and only after you changed a switch or dismissed the notice: the streams you turned off or on, whether you chose "Turn all off", and whether the notice was dismissed. Nothing that identifies you. The tab ID is not stored |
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

## Backing up your data

The **About (i)** panel can download your saves, replays, options and maps as one `.zip` file and load such a file back.
Both happen in your browser: the file goes from the browser's storage to your disk and back, and is not uploaded.

## Deleting your data

- In the game page, open the **About (i)** panel and use **Manage game data**, then **Delete game
  data**, to remove the imported game files. Your original install is not touched.
- To remove everything the site stored (saves, replays, options, identity, name, service worker),
  clear the site's data in the browser: in Chrome or Edge, open the padlock or tune icon next to the
  address bar, choose Site settings, then **Delete data** (or Settings, Privacy, Site settings,
  View permissions and data stored across sites, search for the site name).
- Turning off the anonymous gameplay data switches stops future uploads. Data already sent cannot be
  deleted, because it is not linked to you (see
  [Anonymous gameplay data](#anonymous-gameplay-data)). Clearing the site's data removes your
  choices (`gx-data-choices`), after which the defaults apply again.
- A fresh multiplayer identity is created next time if the old one is gone. Messages already seen by
  a broker or other players cannot be recalled by this project.

## Contact

Questions or concerns: open an issue at <https://github.com/fadi-labib/generals-dx8wasm/issues>.
For a security problem use [`SECURITY.md`](../SECURITY.md) instead.

Operator: Fadi Labib (individual, non-commercial project). Contact: GitHub issues or the security policy.
