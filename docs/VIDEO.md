# Video / Bink cinematics on wasm

> **2026-12-26: the movies play. They are switched off, not broken.** The web boot clears `PlayIntro` and
> `PlaySizzle` on purpose (`GameEngine.cpp`, the `__EMSCRIPTEN__` block before the `-file` handling),
> because the import copies no movie files. That is why the 2026-08-06 captures below showed only the menu
> even with the files packed. With the skip lifted and the retail files in `/Data/English/Movies`, headless
> Chrome on a real GPU showed the EA logo, then the sizzle reel; ESC skipped each, and the main menu
> followed. Checked by screenshot. **Not checked:** movie sound, campaign and Challenge movies, memory use.
>
> The engine change (skip only when `EA_LOGO.BIK` is absent) is on the engine branch `feat/intro-movies`,
> not in a release. What is missing for players is the import: see OPEN-ITEMS.md "Cinematics".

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

## Enabling movies

Movies are **opt-in** (the full reel is ~282 MB), via `pack-assets.sh`:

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
