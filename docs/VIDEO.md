# Video / Bink cinematics on wasm

> **2026-12-27: players can import the movies, and the intro plays from browser storage.** The import
> wizard has an optional "Videos" choice (below). It needs an engine with the change on the engine branch
> `feat/intro-movies` (skip the intro only when `EA_LOGO.BIK` is absent); without that engine the movies are
> stored but the intro is still skipped.
>
> **Broken: the picture of campaign and Challenge movies.** See "Checked on 2026-12-27". Fix the engine
> before offering this choice on the public site.

## The "Videos" choice in the import wizard

- **Off by default**, no preset includes it. It is a checkbox under the presets, shown only when the chosen
  folder has movies, with the size measured in that folder (282 MB for a full retail copy).
- **Files.** The 41 names Zero Hour's `Video.ini` uses, from `Data/English/Movies` and `Data/Movies`
  (`web/byo-groups.js`, group `movies`). Names and directories match in any case. Other files are ignored,
  and an absent, empty or unreadable movie is skipped; none of them stops an install. The 29 base-game movies
  in `ZH_Generals/Data/Movies` are not copied, because Zero Hour never plays them.
- **Stored under the name the engine asks for** (`EA_LOGO.bik`, not the retail `EA_LOGO.BIK`). The on-demand
  lookup is case-sensitive.
- **Read on demand.** Movies are registered with the same I/O worker as the archives, so they are not in RAM;
  the in-RAM filesystem holds empty placeholders. The engine table holds 64 files and a full install uses 63
  (22 archives + 41 movies). If a package has more archives, the smallest movies are copied to RAM instead.
- **In-RAM fallback** (`?opfs=0`, or no cross-origin isolation): all chosen movies are copied to RAM, 282 MB
  for the full set. The wizard shows that number when it applies.
- **Adding them later:** the `i` panel, Manage game data, Change what is installed. Files that are already stored
  with the same contents are compared and not rewritten, so this works while the game is running.
- **Removing them:** the same way. The next boot deletes movies the manifest does not list.
- **Skirmish only** never plays movies; the review step says so.

## Checked on 2026-12-27

Headless Chrome on a real GPU, a retail install imported through the wizard, 1280x800. The machine was
heavily loaded (load average about 100 on 32 threads), so the timing numbers are pessimistic. One run each.

| Movie | Picture | Sound |
|---|---|---|
| EA logo | plays | complete |
| Sizzle reel | plays, ESC skips | plays; 52 of about 1,500 blocks missing, up to 2 s late |
| Campaign briefing (USA 1) | **black for the whole 64 s**, ESC skips | plays; 241 of about 1,470 blocks missing |
| Challenge, General Granger | **frozen on the menu**, then the final "VS" picture | background sound plays; 20 of about 140 blocks missing |

- **How sound was checked:** every audio block the page started was compared with the same movie decoded by
  desktop FFmpeg. All audible blocks matched. That shows the right samples reach Web Audio; nobody has
  listened to it. How much of the loss is this machine's load is not known.
- **Why the campaign picture is probably black:** `LoadScreen.cpp` plays these movies in a loop that does not
  return to the browser, and a canvas drawn from a worker is only shown when the worker does. The intro plays
  from the normal frame loop and is fine. This is read from the code and fits what was seen; no fix was tried.
- **Memory** (all Chrome processes, PSS, median):

  | State | MB |
  |---|---|
  | Menu, videos not installed | 1,153 |
  | Sizzle reel playing | 1,061 |
  | Menu, videos installed, after the intro | 1,178 |
  | Campaign movie playing (peak 1,944 while the mission loads) | 1,305 |

  The wasm memory stayed at its fixed 3,584 MB reservation throughout. Installing the videos does not add their
  282 MB.

**Previously (2026-07-20, headless only).** The EA logo and the Zero Hour sizzle reel decode
and render in the browser (full colour, multi-scene, letterboxed) before the shell
menu. Verified headless via
[`../web-runtime/video-test.mjs`](../web-runtime/video-test.mjs) — see
[RESULTS-2026-07-20-multiplayer-and-video.md](archive/RESULTS-2026-07-20-multiplayer-and-video.md).

## The key finding

Video was **never a large task** — it was a **packaging gap**. The decode pipeline
was already built and linked; the `.bik` movie files simply were never bundled, so
the engine silently skipped the intro.

What was already in place:

- **FFmpeg is built for wasm with the Bink codecs.** `engine/GeneralsX/cmake/ffmpeg-emscripten.cmake`
  builds a minimal FFmpeg 7.1 from source via ExternalProject with
  `--enable-decoder=bink,binkaudio_dct,binkaudio_rdft` and `--enable-demuxer=bink`
  (plus WAV/MP3 for audio). No threads, no asm — the game decodes on its own pthread.
- **`FFmpegVideoPlayer` is compiled on wasm.** `W3DGameClient::createVideoPlayer()`
  returns `NEW FFmpegVideoPlayer` (the Windows-only `BinkVideoPlayer` path is not
  used). `FFmpegFile` streams the `.bik` through a 64 KB `avio` `readPacket` callback
  that calls `File::read`.
- **The intro plays automatically.** `m_playIntro` and `m_playSizzle` default to
  `TRUE`, so `GameClient::update` calls `TheDisplay->playLogoMovie("EALogoMovie")`
  then `playMovie("Sizzle")` on a normal (no `-file MAP`) boot — the EA logo, then
  the sizzle reel, then the shell.

The only missing piece: `scripts/pack-assets.sh` never packed the loose `.bik` files.

## Enabling movies in a packed development build

Players use the import wizard (above). For a packed bundle, movies are **opt-in** (the full reel is ~282 MB), via `pack-assets.sh`:

```bash
# Curated logo + sizzle only (~42 MB) from a custom directory:
MOVIES=1 MOVIES_DIR=/path/to/curated IN_GAME=1 SCRIPTS=1 SPEECH=1 scripts/pack-assets.sh

# The full retail reel from the retail data root:
MOVIES=1 IN_GAME=1 SCRIPTS=1 SPEECH=1 scripts/pack-assets.sh
```

`MOVIES=1` preloads `Data/Movies` and `Data/English/Movies` (loose `.bik` files the
game opens by path). `MOVIES_DIR` overrides the source root — point it at a directory
containing just the movies you want (e.g. `EA_LOGO.BIK`, `sizzle_review.bik`) for a
small bundle.

### Movie name → file mapping

The `playMovie("Name")` → filename map lives in `Video.ini` **inside `INIZH.big`**
(already packed). Examples:

| Movie name | File | Size |
|---|---|---|
| `EALogoMovie` | `Data/English/Movies/EA_LOGO.BIK` | 1.6 MB |
| `EALogoMovie640` | `EA_LOGO640.BIK` | 840 KB |
| `Sizzle` | `sizzle_review.bik` | 24 MB |
| `Sizzle640` | `sizzle_review640.bik` | 17 MB |
| mission intros | `MD_USA01_0.bik`, `MD_GLA05_0.bik`, … | 14–24 MB each |

The whole `Data/English/Movies` set is ~282 MB; `Data/Movies` is ~456 KB.

## Why the loose-file read does *not* hang here

The `.bik` files are loose files, and loose-file chunked reads on wasm MEMFS *can*
hang — but **only during early engine init, before the main thread starts pumping the
MEMFS proxy queue** (that is the `.scb` exe-CRC hang; see
[RESULTS-2026-07-20-multiplayer-and-video.md](archive/RESULTS-2026-07-20-multiplayer-and-video.md)
and the CRC skip in `GlobalData.cpp`). The intro movies play from `GameClient::update`
inside the **live, pumped main loop**, so `FFmpegFile`'s streaming `File::read`
callbacks work fine. This was confirmed empirically: screenshots stayed responsive the
entire time the movie decoded (no page-main-thread stall).

## How to test (headless)

```bash
cd <repo>/web-runtime
node video-test.mjs
# boots with no -file so the logos/sizzle play, captures a burst of screenshots
# across the movie window + every video/FFmpeg console line.
# -> /tmp/vid-00..11.png show the sizzle frames; a healthy run has no
#    "Failed avformat_open_input" error and the page never stalls.
```

## Cost / shipping note

- Bink decode under SwiftShader is heavy (~7–8 FPS while a movie plays); on a real
  GPU/decoder it is fine.
- The curated logo+sizzle set adds ~42 MB to the bundle; the full reel adds ~282 MB.
  Keep `MOVIES` off for the lean default bundle and enable it when cinematics are
  wanted.
- `.bik` movies are EA proprietary content — same BYO-assets posture as the `.big`
  archives; never redistribute them.
