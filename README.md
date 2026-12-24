# GeneralsX for Web

An unofficial browser port of the open-source engine of Command & Conquer Generals: Zero Hour.

<p align="center">
  <a href="https://generals.fadilabib.com"><img src="web/og-card.png" alt="GeneralsX for Web: the Zero Hour engine running in a browser tab, showing a GLA base and units in a campaign mission" width="720"></a>
</p>

[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE)
[![Latest tag](https://img.shields.io/github/v/tag/fadi-labib/generals-dx8wasm?label=release)](https://github.com/fadi-labib/generals-dx8wasm/tags)
[![fast checks](https://img.shields.io/github/actions/workflow/status/fadi-labib/generals-dx8wasm/ci.yml?branch=main&label=fast%20checks)](https://github.com/fadi-labib/generals-dx8wasm/actions/workflows/ci.yml)
[![Play in browser](https://img.shields.io/badge/play-generals.fadilabib.com-green.svg)](https://generals.fadilabib.com)

The GitHub check covers lint-level guardrails and engine-free tests only. Engine, GPU and multiplayer
gates run locally (`CI_HEAVY=1 scripts/ci.sh`); see [Testing](#testing).

The Zero Hour engine running in a browser tab: WebAssembly engine, WebGL2 renderer, real audio,
LAN multiplayer over WebRTC. You bring your own copy of the game data.

The game is [GeneralsX](https://github.com/fbraz3/GeneralsX) (a cross-platform port of the
source EA released in 2025) compiled to WebAssembly, with its DirectX 8 calls translated to
WebGL2 by the [**dx8wasm**](https://github.com/fadi-labib/dx8wasm) SDK, an independent
reimplementation of the D3D8 subset the engine uses. Everything web-specific sits behind
`#ifdef __EMSCRIPTEN__`, so desktop builds are untouched.

**No game data is included.** You supply your own retail Zero Hour install, see
[Assets](#assets-bring-your-own).

> **Disclaimer.** EA has not endorsed and does not support this product. Not affiliated with
> Electronic Arts. "Command & Conquer", "Generals" and "Zero Hour" are trademarks of Electronic Arts
> Inc., used here only to name the game this engine runs. See
> [Disclaimer and legal](#disclaimer-and-legal).

---

## How it works

```mermaid
flowchart LR
  subgraph tab["Browser tab"]
    direction LR
    eng["Zero Hour engine<br/>(GeneralsX, C++)<br/>compiled to WebAssembly"]
    d3d["dx8wasm<br/>Direct3D 8 calls<br/>translated to WebGL2"]
    gl["WebGL2 canvas"]
    fs["Your game data<br/>in private browser storage (OPFS)"]
    net["Multiplayer bridge<br/>(game LAN packets)"]
    eng --> d3d --> gl
    fs -->|"files read on demand"| eng
    eng <--> net
  end
  inst["Your Zero Hour install"] -->|"first-run import wizard,<br/>nothing is uploaded"| fs
  net <-->|"WebRTC DataChannels,<br/>peer to peer"| peers["Other players"]
  net -.->|"signaling only"| brk["MQTT signaling brokers"]
```

The engine runs on a worker thread and draws through WebGL2; audio goes through OpenAL to Web Audio.
In multiplayer, each player's browser talks to the others directly over WebRTC once a public signaling
broker has introduced them (a relay server is used only when a direct connection is impossible).

## Play it

**https://generals.fadilabib.com**

You need:

- **Your own copy of Command & Conquer Generals: Zero Hour**, installed on the computer you play
  on. On first run a wizard asks you to select the install folder and copies the files you choose
  into private browser storage (OPFS). They are not uploaded.
- **Desktop Chrome or Edge.** The import step needs the File System Access folder picker, which
  only Chromium browsers provide.
- **Disk and memory.** Measured on the retail set (14 archives, 1.11 GB) with archives read from
  browser storage: about 807 MiB of whole-browser memory at the main menu, desktop Chrome. The
  wizard shows the exact install size for your copy before it copies anything. Details and
  caveats: [`docs/DISTRIBUTION.md`](docs/DISTRIBUTION.md), [`docs/ASSET-SIZE.md`](docs/ASSET-SIZE.md).
  No gameplay-length memory figure has been measured.

| Browser | Status |
|---|---|
| Chrome, Edge (desktop) | Supported: data import, play, multiplayer |
| Firefox (desktop) | Boots and plays a packed build (a local test gate, not run on GitHub). It cannot import game data, so **the public site does not work in Firefox**. Audio, input, saves and multiplayer there are untested |
| Safari | Untested. It has no folder picker either, so the import wizard cannot work |
| Phones and tablets | Unsupported. Touch controls exist but no phone has run the game. The wizard asks for a computer |

The reasons are in [Troubleshooting](#troubleshooting) and
[`docs/OPEN-ITEMS.md`](docs/OPEN-ITEMS.md) §4f.

## Reporting a bug

Open an issue: <https://github.com/fadi-labib/generals-dx8wasm/issues/new/choose>. Please include:

- browser and OS;
- the **build stamp**: click the **(i)** button at the bottom right of the page, copy the
  "Build ... engine ... dx8wasm ..." line;
- where it happened: menu, match, the import wizard, or multiplayer;
- for **mouse or keyboard not responding**: open DevTools (F12), Console, click a few times, wait
  3 seconds, filter by `gxinput` and paste those lines (the background is in
  [`docs/OPEN-ITEMS.md`](docs/OPEN-ITEMS.md) §0p);
- for graphics problems: the line starting `[gl] backend=` from the Console.

Security problems: see [`SECURITY.md`](SECURITY.md), not a public issue. What the site stores and
sends: [`docs/PRIVACY.md`](docs/PRIVACY.md).

## Source

This project is three public repositories, all GPL-3.0:

| Repo | Role |
|---|---|
| [fadi-labib/generals-dx8wasm](https://github.com/fadi-labib/generals-dx8wasm) | this repo: web page, multiplayer bridge, build scripts, tests, docs |
| [fadi-labib/GeneralsX](https://github.com/fadi-labib/GeneralsX/tree/wasm-build) (`wasm-build` branch) | the engine fork, a submodule here. Upstream: [fbraz3/GeneralsX](https://github.com/fbraz3/GeneralsX), itself derived from EA's GPL-3.0 source release and [TheSuperHackers](https://github.com/TheSuperHackers) |
| [fadi-labib/dx8wasm](https://github.com/fadi-labib/dx8wasm) | the DirectX 8 to WebGL2 SDK |

Contributing: [`CONTRIBUTING.md`](CONTRIBUTING.md). Conduct: [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).

### Related work

Upstream GeneralsX also ships its own browser build at [play.generalsx.org](https://play.generalsx.org/)
(WebGPU renderer, single-player, your own game data; checked 2026-12-13), and other people have built
browser ports of Zero Hour too, among them
[GeneralsXWeb](https://github.com/meerzulee/GeneralsXWeb) by meerzulee (announced in July 2026, also
GeneralsX on Emscripten with its own Direct3D 8 to WebGL2 layer, played through
[Igroteka](https://github.com/meerzulee/igroteka)), developed in parallel, and
[Generals-WebAssembly](https://github.com/Lolendor/Generals-WebAssembly) by Lolendor. **The multiplayer
transport here is ported from Lolendor's project** and extended with host verification and reconnect
handling; thank you. The exact files are in [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md).
This port differs in its Direct3D 8 translation layer to WebGL2 (dx8wasm), an import wizard that reads your own
install in the browser, and an optional MCP server so a language model can command a skirmish. A dated
side-by-side of the two designs is in [`docs/OPEN-ITEMS.md`](docs/OPEN-ITEMS.md) §CMP. Upstream
GeneralsX is merged here regularly, and fixes should flow both ways.

---

## Contents

- [How it works](#how-it-works)
- [Play it](#play-it)
- [Reporting a bug](#reporting-a-bug)
- [Source](#source)
- [What works](#what-works)
- [Prerequisites](#prerequisites)
- [Quick start](#quick-start)
- [Assets: bring your own](#assets-bring-your-own)
- [Build variants](#build-variants)
- [Runtime flags](#runtime-flags)
- [Environment variables](#environment-variables)
- [URL parameters](#url-parameters)
- [Multiplayer](#multiplayer)
- [Publishing a build](#publishing-a-build)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)
- [Further reading](#further-reading)
- [Disclaimer and legal](#disclaimer-and-legal)
- [Licence](#licence)

---

## What works

Verified either in a live tab or by a real-GPU headless capture:

- **Boots to the shell menu** with the correct Zero Hour backdrop
- **Skirmish** against AI opponents — 147 maps, all factions, selectable difficulty
- **Campaign missions** — single-player, with their own scripts and objectives
- **Multiplayer** — LAN over WebRTC, room-code invite links; 2 to 4 instances in live matches on one machine verified, two people on different home networks not yet (see [Multiplayer](#multiplayer))
- **Audio** — music, SFX, unit voices (OpenAL + FFmpeg)
- **Saved games, replays and settings persist** across reloads (IndexedDB)
- **Authentic mouse cursors** and smooth text
- **Touch controls** — tap, hold-for-right-click, pinch-zoom, two-finger scroll
- **LLM General** (opt-in, `-bridge`) — a language model commands the skirmish AI over MCP;
  off by default and invisible to a normal game ([how to play](docs/PLAY-WITH-AN-LLM.md),
  [reference](docs/LLM-GENERAL.md))

Gaps and unverified areas are tracked in [`docs/OPEN-ITEMS.md`](docs/OPEN-ITEMS.md), and the tests
that need a human are in [`docs/MANUAL-TESTS.md`](docs/MANUAL-TESTS.md). The short version:
cinematics are deprioritised, phones are limited by how the assets are *delivered* (not by the heap
size, which was a long-standing mistake — see [Troubleshooting](#troubleshooting)), and several menus
have never been clicked through by a human. The browser-import path reads its archives **straight from storage on demand**
(the default; `?opfs=0` falls back to an in-memory copy), which takes 1133 MiB of archive out of
memory (whole-browser Pss 1892 → 807 MiB, measured on desktop); the packaged-bundle path still loads
everything into memory, and no phone has run either yet.

---

## Prerequisites

| | |
|---|---|
| **Emscripten SDK** | **pinned to the version in [`.emscripten-version` in dx8wasm](https://github.com/fadi-labib/dx8wasm/blob/main/.emscripten-version)** — `scripts/ci.sh` hard-fails on any other. See below |
| **CMake + Ninja** | |
| **Node.js** | 20+ (dev server and test harnesses) |
| **Chrome or Edge** | recommended — the folder picker for browser-side asset import is Chromium-only. Firefox boots and plays the packed build (gated by `firefox-smoke-test.mjs` in the `CI_HEAVY=1` suite since 2026-11-16, not by the GitHub workflow) |
| **dx8wasm SDK** | [fadi-labib/dx8wasm](https://github.com/fadi-labib/dx8wasm) checked out as a sibling directory (`../dx8wasm`), or point `-DDX8WASM_DIR=` at it |
| **Your Zero Hour install** | the `.big` archives — see below |

Budget ~12 GB of disk for build trees and packed assets.

### Installing Emscripten on a fresh machine

The version is pinned and enforced, so install that one rather than `latest`:

```bash
git clone https://github.com/emscripten-core/emsdk.git ~/emsdk
cd ~/emsdk
PIN=$(tr -d '[:space:]' < ../dx8wasm/.emscripten-version)   # adjust the path to your checkout
./emsdk install "$PIN" && ./emsdk activate "$PIN"
source ~/emsdk/emsdk_env.sh
emcc --version | head -1        # must match the pin
```

`scripts/build-engine.sh` finds the SDK at `$EMSDK`, `../emsdk` or `~/emsdk`, and runs
`embuilder build zlib freetype` before configuring. That last step is not optional and not a
speed-up: Emscripten builds its ports lazily, so on a cold SDK the sysroot has no `zlib.h` at
*configure* time, the engine's `find_package(ZLIB)` falls through to fetching a second zlib from
GitHub, and `-sUSE_ZLIB=1` then links the port as well — `wasm-ld` dies on
`duplicate symbol: inflate_copyright`. It only ever happens on a machine that has never built
anything with `-sUSE_ZLIB=1`, which is why it reads as "works on my machine".

If you hit that error on an existing checkout, delete the build tree before retrying — a failed
configure caches `ZLIB_LIBRARY_RELEASE-NOTFOUND` and keeps taking the wrong branch:

```bash
rm -rf build/wasm-engine-release
```

---

## Quick start

Get the code first. The two repositories must sit next to each other:

```bash
mkdir generals && cd generals
git clone --recurse-submodules https://github.com/fadi-labib/generals-dx8wasm.git
git clone https://github.com/fadi-labib/dx8wasm.git
cd generals-dx8wasm
```

Then install the pinned Emscripten ([above](#installing-emscripten-on-a-fresh-machine)) and build:

```bash
# 1. build the engine (Release — see Build variants for why this matters)
BUILD_TYPE=Release scripts/build-engine.sh z_generals

# 2. pack your game data once (~2 GB, a few minutes)
GENERALS_DATA=/path/to/GeneralsZH IN_GAME=1 scripts/pack-assets.sh

# 3. run it
GX_BUILD_DIR=build/wasm-engine-release node scripts/serve-game.mjs
```

Open the printed URL (`http://127.0.0.1:8100`) in Chrome. The first load streams the whole asset
bundle and takes a while; later loads are cached.

---

## Assets: bring your own

The game data is EA's, so none of it ships here. Two ways to supply it, for different purposes.

### Option A — pack it into the build (local development)

Bakes the data into a bundle the page loads directly. Best while working on the engine.

```bash
GENERALS_DATA=/path/to/GeneralsZH IN_GAME=1 scripts/pack-assets.sh
```

`GENERALS_DATA` points at the folder containing `INIZH.big`, `MapsZH.big`, … (default
`~/GeneralsX/GeneralsZH`). Zero Hour installs *over* Generals, so base-game archives are picked
up from a `ZH_Generals/` or `Generals/` subfolder if present.

Control what goes in:

| Variable | Default | Effect |
|---|---|---|
| `IN_GAME=1` | off | Everything needed to load and play a map — models, terrain, textures, maps. **Required to actually play**; without it you only reach the menu |
| `SPEECH=0` | on | Skip the EVA announcer and unit voices. Saves ~500 MB, but the game gets noticeably quieter |
| `FULL_ART=1` | off | Add the base-game texture archive (~318 MB). Implied by `IN_GAME=1` |
| `SCRIPTS=0` | on | Skip loose `Data/Scripts` — the skirmish AI needs these, so leave it on |
| `MOVIES=1` | off | Bundle the `.bik` cinematics (~282 MB full, ~42 MB curated) |
| `MOVIES_DIR=…` | data root | Point at a folder holding only the movies you want |

The bundle lands in `build/wasm-engine/GeneralsMD/assets.{js,data}` and is shared by every build
tree — no need to re-pack when switching between Debug and Release.

### Option B — import in the browser (for publishing)

First run is a wizard, not a picker. It checks the browser can do this (File System Access API,
storage quota), then the player selects their install folder, chooses what to install — Skirmish
or Full game, with sizes measured from their own copy, not an estimate — reviews the total, and the
files are copied privately into the browser (OPFS). **The player's files stay on their PC and are
never uploaded.** The site ships no game data, which is both the licensing-safe option and the one
that removes the multi-GB download.

Every later boot verifies the installed files against a manifest (`.gx-manifest.json`) by byte
size — fast enough to run on every load — and if something has been evicted or truncated it offers
a targeted repair that re-imports only the damaged files, not the whole install. Installs made
before the wizard existed are adopted as-is rather than re-imported.

On-demand reads — archives read straight from OPFS rather than copied into the wasm heap — are now
the **default** (1133 MiB → 0 of archive resident in the wasm heap, whole-browser Pss 1892 → 807
MiB, retail set, boot to menu, desktop Chrome). Add `?opfs=0` to the URL to fall back to the
in-memory copy instead; the page also falls back automatically if on-demand reads are unavailable,
so either way it is safe. See [`docs/DISTRIBUTION.md`](docs/DISTRIBUTION.md).

```bash
SKIRMISH_ONLY=1 GX_BUILD_DIR=build/wasm-engine-release BYO=1 node scripts/build-static.mjs
cd dist && python3 -m http.server 8200
# open http://127.0.0.1:8200/GeneralsMD/ and select your Zero Hour folder
```

Chrome or Edge only — the File System Access API this relies on is absent in Firefox and Safari
by deliberate vendor policy, not lag (see [Troubleshooting](#troubleshooting) and
[`docs/OPEN-ITEMS.md`](docs/OPEN-ITEMS.md) §4f). The page detects that and says so rather than
failing silently.

---

## Build variants

### Debug vs Release

**Always ship Release.** The difference isn't subtle:

| | wasm | gzipped | frame rate |
|---|---|---|---|
| Debug *(default)* | 74.6 MB | 23.5 MB | 24–35 FPS |
| **Release** | **8.6 MB** | **3.1 MB** | **60 FPS** |

```bash
BUILD_TYPE=Release scripts/build-engine.sh z_generals    # -> build/wasm-engine-release
scripts/build-engine.sh z_generals                       # -> build/wasm-engine  (Debug)
```

Both trees coexist, so switching costs nothing. `build-static.mjs` warns if you try to package a
Debug engine.

### Skirmish-only

A lean variant where skirmish *is* the game: nothing a player can click leads somewhere
unfinished, and it needs none of the cinematic reel.

```bash
# locally
GX_BUILD_DIR=build/wasm-engine-release EXTRA='-skirmishonly' node scripts/serve-game.mjs

# baked into a published build
SKIRMISH_ONLY=1 GX_BUILD_DIR=build/wasm-engine-release BYO=1 node scripts/build-static.mjs
```

| | |
|---|---|
| **Kept** | Skirmish, Multiplayer, Options, Credits, Exit |
| **Hidden** | Campaign, Generals Challenge, Load Game, Replays, WorldBuilder, Online (GameSpy) |
| **Forced off** | Intro logo, sizzle reel, mission cinematics |

Multiplayer stays because in this game multiplayer *is* skirmish — same maps, same options menu,
human opponents instead of AI. To drop it too, hide `buttonMultiPlayer` alongside the rest in
`MainMenuInit` / `MainMenuUpdate`.

This is purely a runtime flag: nothing is removed from the binary, and without the flag the
build behaves exactly as before.

### Heap size

```bash
emcmake cmake -S engine/GeneralsX -B build/wasm-engine-mobile \
  -DCMAKE_BUILD_TYPE=Release -DGX_HEAP_MB=1024 -DDX8WASM_DIR="$PWD/../dx8wasm" \
  -DRTS_BUILD_ZEROHOUR=ON -DRTS_BUILD_GENERALS=OFF
```

Default 3584 MB. It must stay a **fixed** size — with threads plus WebGL2 a growable heap becomes
a resizable `ArrayBuffer`, and WebGL refuses typed-array views of those.

It does **not** need to exceed the preloaded assets. That was believed for months and is false:
MEMFS takes the packed bundle with `canOwn`, keeping a reference into the JS-side fetch buffer
rather than copying it into wasm memory. Measured 2026-08-04 — a Release engine at
`GX_HEAP_MB=256` runs a full 60 FPS skirmish on the 1.27 GiB bundle, a heap one *fifth* the bundle
size. A heap change is link-only (~15 s), not a rebuild. See
[`docs/OPEN-ITEMS.md`](docs/OPEN-ITEMS.md) §1c.

---

## Runtime flags

These go to the engine, not the scripts. Locally pass them with `EXTRA='…'`; a published build
bakes them into the page.

| Flag | Effect |
|---|---|
| `-file <map>` | Boot straight into a map, skipping the menu. Short or long path both work: `Maps\Alpine Assault.map`, `maps\USA01\USA01.map` |
| `-campaign` | With `-file`, run the map as a single-player **mission** — its own scripts, objectives and scripted opponents — instead of a synthetic skirmish |
| `-aidifficulty easy\|medium\|hard` | AI skill and game difficulty for a `-file` skirmish; also sets mission difficulty under `-campaign` |
| `-skirmishonly` | The lean variant above |
| `-stress` | Brutal AI plus huge starting cash — a deterministic repro for performance work |
| `-xres N` / `-yres N` | Force an internal render resolution |
| `-control` | Create the LLM-general control bridge so an external model can steer the skirmish AI over `/control`; nothing else changes. See [`docs/LLM-GENERAL.md`](docs/LLM-GENERAL.md) |
| `-bridge` | `-control` plus slow-mo and an AI-vs-AI `-file` match: the model's AI in slot 1, a fighting AI opponent in slot 0. What the MCP server uses |
| `-slowmo` | Run logic at 8 fps (~0.25×) while rendering at full rate |
| `-slowmofps N` | Set the logic fps `-slowmo`/`-bridge` run at, `1..30` (`30` = real time; default `8`) |

```bash
# hard skirmish on a specific map
MAP='Maps\Alpine Assault.map' EXTRA='-aidifficulty hard' \
  GX_BUILD_DIR=build/wasm-engine-release node scripts/serve-game.mjs

# the first USA campaign mission
MAP='maps\USA01.map' EXTRA='-campaign' \
  GX_BUILD_DIR=build/wasm-engine-release node scripts/serve-game.mjs
```

If a map fails to resolve the game still starts — a working HUD over an empty black world. The
console prints `[MAP] no objects in the world`, so it doesn't look like a rendering bug.

---

## Environment variables

**`scripts/build-engine.sh`**

| | Default | |
|---|---|---|
| `BUILD_TYPE` | `Debug` | `Release` builds into `build/wasm-engine-release` |
| `GX_WEB_CREDIT` | `GeneralsX built for Web - generals.fadilabib.com` | The main-menu credit line (replaces "GeneralsX - Multiplatform C&C Generals" on the web build); a changed value is pushed into an existing build tree's cache |
| `GX_WEB_DEFAULT_PLAYER` | `Commander` | The lobby name a profile starts with; a saved `emscripten` (the old hostname default) is treated as unset and replaced on the next lobby exit |

**`scripts/serve-game.mjs`**

| | Default | |
|---|---|---|
| `GX_BUILD_DIR` | `build/wasm-engine` | Which build tree to serve. Asset bundles fall back to the default tree if the selected one lacks them |
| `MAP` | – | Boot into this map (passes `-file`) |
| `EXTRA` | – | Extra engine flags, space-separated |
| `PORT` | `8100` | |
| `HOST` | `127.0.0.1` | `0.0.0.0` lets other machines on your LAN connect for multiplayer |
| `AUTO_PORT=1` | off | If the port is busy, try the next one |
| `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL`, `STUN_URLS` | – | Same ICE overrides as `build-static.mjs` |

**`scripts/pack-assets.sh`** — `GENERALS_DATA`, `IN_GAME`, `SPEECH`, `FULL_ART`, `SCRIPTS`,
`MOVIES`, `MOVIES_DIR`; see [Assets](#option-a--pack-it-into-the-build-local-development).

**`scripts/build-static.mjs`**

| | Default | |
|---|---|---|
| `BYO=1` | off | Ship no game data; players import their own install |
| `SKIRMISH_ONLY=1` | off | Bake `-skirmishonly` into the page |
| `COPY_ASSETS=1` | off | Copy the real asset bundle instead of symlinking it — **required for a deployable `dist/`** |
| `GX_BUILD_DIR` | `build/wasm-engine` | Which build tree to package |
| `BROKER=wss://…/mqtt` | – | Prefer an MQTT signaling broker you run (`web-mp/broker-server.mjs`); the public ones stay as fallback |
| `BROKER_ONLY=1` | off | With `BROKER`: drop the public brokers entirely |
| `TURN_URLS` | – | Comma-separated `turn:` / `turns:` URLs of a relay you run; **replaces** the shared public Open Relay TURN. Needs `TURN_USERNAME` and `TURN_CREDENTIAL`, which end up in the page JS (visible to everyone) |
| `TURN_USERNAME`, `TURN_CREDENTIAL` | – | Credentials for `TURN_URLS` |
| `STUN_URLS` | public STUN | Comma-separated `stun:` URLs replacing the default public STUN servers |

The build warns when it uses the default shared TURN and/or public brokers (fine for testing; run
your own for a public launch). Details: [`docs/DISTRIBUTION.md`](docs/DISTRIBUTION.md#turn--stun-for-a-static-host).

---

## URL parameters

Appended to the game's URL — handy for testing without rebuilding.

| | |
|---|---|
| `?room=XXXX-XXXX` | Pre-fill a multiplayer room code and open the MP bar; a shared link is one click from joining |
| `&hfp=…` | The host's certificate fingerprint, added by **Copy invite**: the joiner connects only to that host |
| `&hc=XXXXX-XXXXX` | A host code instead of a fingerprint (same check, shorter, readable aloud) |
| `&hn=Name` | The host's display name, shown before joining (a label only, never used for trust) |
| `?touch=1` / `?touch=0` | Force touch controls on or off (they enable themselves only on touch devices) |
| `?touchdebug=1` | Overlay naming each recognised gesture — use this when reporting touch problems |

---

## Multiplayer

LAN play carried over WebRTC. One player hosts; the others join with whatever is easiest:

- **the invite link** (**Copy invite** in the MP bar) — one click, and the host is verified;
- **the room key and the host code** read out or pasted (`ABCD-EFGH TD8UQ-YA67M`, any order or case)
  — also verified;
- **the room key alone** — joins, but the bar says *NOT verified* and shows the host's code so you can
  compare it with the host.

All three go in the same box. Set a name and the bar shows who you are connected to, e.g.
"Connected to Alice · host code TD8UQ-YA67M — verified by the host code". Why this matters:
[`docs/SECURITY-MP.md`](docs/SECURITY-MP.md).

- **Same machine, several tabs** — works out of the box; the dev server runs its own signaling
  relay.
- **Across machines** — start with `HOST=0.0.0.0` and have others open `http://<your-ip>:8100`.
- **Over the internet** — designed to connect through public STUN/TURN relays, not yet verified
  between two home networks (see below). A published static build falls back to public signaling
  brokers, which are third-party services outside your control. Both are
  defaults you can replace when building: `BROKER` / `BROKER_ONLY` for signaling, `TURN_URLS` /
  `TURN_USERNAME` / `TURN_CREDENTIAL` / `STUN_URLS` for the relay (see the tables above; a TURN
  credential in a static page is visible to every visitor).

**What is tested.** Multi-tab and multi-context transport, the lobby GUI into live 2 to 4 instance
matches on one machine, recovery from lossy links, and the trust model
([`docs/SECURITY-MP.md`](docs/SECURITY-MP.md)). **Not verified yet:** a match between two people on
different home networks. Internet play relies on free public signaling brokers, and the default public
relay currently refuses connections, so players behind strict routers cannot connect; same-network play and invite links are the most reliable
path. If you try it across networks, reports are welcome, whether it worked or not.

Details in [`docs/MULTIPLAYER.md`](docs/MULTIPLAYER.md).

---

## Publishing a build

```bash
BUILD_TYPE=Release scripts/build-engine.sh z_generals
SKIRMISH_ONLY=1 GX_BUILD_DIR=build/wasm-engine-release BYO=1 node scripts/build-static.mjs
# upload dist/ to any static host
```

`dist/` is self-contained and needs no server code: a bundled service worker supplies the
COOP/COEP headers threads require, so it works on hosts that can't set headers — GitHub Pages,
object storage, itch.io.

The page carries an **About (i) panel** with the GPL-3.0 source links for the three repos the served
wasm is built from (this one, the engine's `wasm-build`, dx8wasm), the EA non-affiliation line, and a
**build stamp** — the three short commit hashes plus the date — that `build-static.mjs` computes.
Verify a deploy by that stamp and by the served `GeneralsXZH.wasm`'s md5 against `dist/`, not by the
upload tool's "done". Released builds are tagged in all three repos (this repo `vX.Y.Z`, the engine `web-vX.Y.Z`,
dx8wasm `vX.Y.Z`; e.g. `v0.2.0` / `web-v0.2.0` / `v0.2.0`), one triple per deployed build.

With `BYO=1` the entire download is the ~3.1 MB engine. **Don't** publish a non-BYO build with the
default symlinked `assets.data`: most upload tools skip the symlink and the site 404s on boot. Use
`COPY_ASSETS=1` if you genuinely mean to ship the data.

More in [`docs/DISTRIBUTION.md`](docs/DISTRIBUTION.md).

---

## Testing

Headless harnesses live in this repo under [`web-runtime/`](web-runtime/README.md):

| | Proves |
|---|---|
| `user-data-test.mjs` | Saves, replays and settings survive a reload |
| `esc-options-input-test.mjs` | ESC → Options → (resize) → ESC leaves every click reaching the world, read from the engine's per-hop click counters and state gauges |
| `player-name-default-test.mjs` | a saved `emscripten` lobby name is replaced by the default and written back |
| `about-panel-test.mjs` | the page's About panel, GPL source links, EA lines, build stamp and tab title (pure node) |
| `mp-mesh-n.mjs` | N-player mesh, broadcast, peer-to-peer routing, drop and rejoin |
| `mp-lobby-n.mjs` | 2 to 4 players through the real lobby into a live match (one machine) |
| `byo-mount-test.mjs` | A stored install mounts from browser storage into the engine |
| `touch-test.mjs` | Touch gestures produce the right mouse/wheel/key events |
| `glloss-test.mjs` | WebGL context loss is detected and surfaced, not silently black |

Real-GPU screenshots:

```bash
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8100/ /tmp/shot.png 120000
```

Use `CAPGPU=1` — software rendering hides a whole class of rendering bugs.

**Menus *can* be driven headlessly.** This section used to claim the opposite — that synthetic
clicks only ever register as hover — and that was wrong; it was three fixable input defects, not a
structural limit (`docs/INPUT-WALL-wasm.md`). `web-runtime/options-roundtrip-test.mjs` and
`web-runtime/save-load-test.mjs` click through real menus, listbox rows and modal confirms today.

Two things that *do* still bite, and that a harness must handle explicitly:
- **The shell boots hidden** and reveals only after ~20 px of pointer **movement**, so a
  teleporting synthetic pointer spends its first click waking the UI. Prime with motion, not a
  throwaway click. (It is also a real UX defect for first-time users, worst on mobile.)
- **A click's press and release must land in different engine frames**, because gadgets advance
  their state machine per frame. `scripts/cdp-input.mjs` derives the hold from measured frame time
  for that reason; a wall-clock hold drops check-box clicks under load.

What still needs a human is judgement — feel, visual correctness, a real phone — collected in
[`docs/MANUAL-TESTS.md`](docs/MANUAL-TESTS.md).

---

## Troubleshooting

**Black screen, but the HUD draws and the clock runs.** The map didn't load. Look for
`[MAP] no objects in the world` in the console and check the map path.

**No sound.** Browsers keep audio muted until you interact with the page — click once. If it's
still silent you probably packed without the audio archives: use `IN_GAME=1` and don't set
`SPEECH=0`.

**Moving to another computer, or clearing the browser.** Saves, replays and options live only in the browser. Use
**Download my saves** in the About (i) panel, and **Restore a backup** in the other browser once the game has started there.

**"You and the host run different versions of the game."** One of the two tabs was opened before an update. Reload the
page and join again; if the message comes back, the host has to reload.

**"Graphics context lost" overlay.** The browser revoked the WebGL context, usually after the tab
sat in the background. The engine can't rebuild its graphics resources, so reload — saves and
replays are kept.

**It won't start on a phone.** Not an input problem, and **not the heap** — that was a
long-standing wrong diagnosis (a 256 MB heap runs the game fine). Two real causes, in order:

1. **Not a secure context.** The engine needs `SharedArrayBuffer`, which needs cross-origin
   isolation, which on a header-less host comes from a service worker — and service workers only
   register over **HTTPS or localhost**. Browsing a phone to `http://<LAN-IP>:8100` therefore
   cannot work. Check `crossOriginIsolated` in the phone's console; if it is `false`, fix that
   first. `adb reverse tcp:8100 tcp:8100` lets an Android phone reach the dev server as its own
   localhost. See [`docs/MANUAL-TESTS.md`](docs/MANUAL-TESTS.md).
2. **Asset delivery.** The whole packed bundle is downloaded into memory and stays resident at ~1×
   its size. (The transient ~2× download peak is fixed — the page streams into one preallocated
   buffer.) For a 1.27 GiB bundle, ~1.3 GiB resident is still more than a phone will like: use a
   smaller bundle, or BYO. See [`docs/ASSET-SIZE.md`](docs/ASSET-SIZE.md).

**Port already in use.** `AUTO_PORT=1`, or `fuser -k 8100/tcp`.

**A rebuild seems not to apply.** The dev server sends `no-store` for `.js`/`.wasm` so this
shouldn't happen — check you're serving the tree you actually built (`GX_BUILD_DIR`).

**Firefox or Safari.** Two different facts hide in "Chrome or Edge required". The browser asset
import (Option B) calls `showDirectoryPicker`, which Firefox and Safari lack **by vendor
decision** — both have published standards positions against letting a page open local folders —
so the import wizard can never work there and says so up front. Everything else the game needs
(`SharedArrayBuffer`, OPFS, WebGL2) those browsers do have. **Firefox, measured 2026-11-16:** the
packed build boots into a skirmish and runs it at full speed, gated by
`web-runtime/firefox-smoke-test.mjs`; audio, input, saves and multiplayer there are still untested.
Safari is untested. Why it stays this way — and what a fix would cost — is in
[`docs/OPEN-ITEMS.md`](docs/OPEN-ITEMS.md) §4f.

---

## Further reading

| | |
|---|---|
| [`docs/STATUS.md`](docs/STATUS.md) | What works right now |
| [`docs/archive/RESULTS-2026-08-06-byo-wizard-and-findings.md`](docs/archive/RESULTS-2026-08-06-byo-wizard-and-findings.md) | The onboarding wizard, and every finding from building it — including two open bugs unrelated to it |
| [`docs/OPEN-ITEMS.md`](docs/OPEN-ITEMS.md) | Everything not done, not tested, or parked |
| [`docs/ASSET-SIZE.md`](docs/ASSET-SIZE.md) | Where the bundle's bytes go, and how it got to 1.27 GiB |
| [`docs/MANUAL-TESTS.md`](docs/MANUAL-TESTS.md) | The tests that need a human — phone, eyes, ears, a second player |
| [`docs/DISTRIBUTION.md`](docs/DISTRIBUTION.md) | Hosting, bring-your-own-assets, the skirmish-only build |
| [`docs/MULTIPLAYER.md`](docs/MULTIPLAYER.md) | The WebRTC transport and lobby |
| [`docs/PLAY-WITH-AN-LLM.md`](docs/PLAY-WITH-AN-LLM.md) | Step by step: play or watch a match commanded by an LLM (any MCP client) |
| [`docs/LLM-GENERAL.md`](docs/LLM-GENERAL.md) | Letting a language model command the skirmish AI over MCP — opt-in, off by default |
| [`docs/archive/`](docs/archive/README.md) | Dated results, lessons and session notes: history, not current state |
| [`AGENTS.md`](AGENTS.md) | Repo layout and conventions, for contributors |
| [`PLAN.md`](PLAN.md) | The original phased plan |

The original bring-up harness — dx8wasm proven in isolation, before the game tree was wired in —
is preserved in `bringup/` (`node scripts/serve.mjs`).

## Disclaimer and legal

- **EA has not endorsed and does not support this product.** Not affiliated with or endorsed by
  Electronic Arts. "Command & Conquer", "Generals" and
  "Zero Hour" are trademarks of Electronic Arts Inc. This is an independent, unofficial project.
- **No game data is distributed.** The site and this repo contain no `.big` archives, movies or
  extracted game files. The preview image is a screenshot of the running game; the artwork in it
  belongs to Electronic Arts. You bring your own copy; the import wizard copies it into your own browser's
  storage and nothing is uploaded.
- **The engine code derives from EA's GPL-3.0 source release** (2025), through
  [fbraz3/GeneralsX](https://github.com/fbraz3/GeneralsX) and
  [TheSuperHackers](https://github.com/TheSuperHackers), and is modified here for WebAssembly. EA's
  additional terms (in `LICENSE.md` of the engine tree) apply to it: modified versions must be
  marked as such and not presented as the original.
- This is a modified version, and the page says so in its About (i) panel.

## Licence

GPL-3.0-or-later for this repo's own files, see [`LICENSE`](LICENSE), following the GeneralsX source
release; the engine submodule carries its upstream `LICENSE.md` with EA's additional terms.
**Game data is not covered:** the `.big` archives and `.bik` movies are EA's proprietary content.
Never redistribute them.
