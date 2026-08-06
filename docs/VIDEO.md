# Video / Bink cinematics on wasm

> **2026-08-06 — the intro does NOT play in a live tab.** Measured, not assumed: a Release engine
> served a bundle containing `EA_LOGO.BIK` and `sizzle_review.bik` preloaded at the paths the
> engine reads (`/Data/English/Movies/…`, confirmed in `assets.js`), with an empty
> `Module.arguments` so nothing suppressed the intro. Real-GPU captures at 7 s, 9 s, 11 s, 12 s,
> 16 s, 20 s and 30 s **all show the shell menu** — at 7 s with only 68 telemetry spans, so the
> menu is up essentially at boot and there is no window in which a movie played.
> Evidence: [`img/2026-08-06-cinematics-no-intro.png`](img/2026-08-06-cinematics-no-intro.png).
>
> **The cause was not investigated** and is not known. Two candidates, neither ruled out: an INI
> `PlayIntro` flag clearing `m_playIntro` (`GlobalData.cpp:450`) before
> `GameClient.cpp:531` ever tests it, or `playLogoMovie` failing to open the file and returning
> immediately. `GameClient.cpp` has no Emscripten guard around the intro, so the code path is
> compiled in.
>
> Note the engine's own output cannot help here: `web/game-html.mjs` filters `printErr` to
> error/warn lines only, so "no movie lines in the log" is not evidence of anything. Screenshots
> were the only usable oracle.

**Status of the claim below: unconfirmed in a live tab.** The headless verification
(`web-runtime/video-test.mjs`) still passes, which now means the decode path works in isolation
while the intro does not reach a player. Everything from here down describes the pipeline as
built, not as observed end to end.

**Previously (2026-07-20, headless only).** The EA logo and the Zero Hour sizzle reel decode
and render in the browser (full colour, multi-scene, letterboxed) before the shell
menu. Verified headless via
[`../web-runtime/video-test.mjs`](../web-runtime/video-test.mjs) — see
[RESULTS-2026-07-20-multiplayer-and-video.md](RESULTS-2026-07-20-multiplayer-and-video.md).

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
[RESULTS-2026-07-20-multiplayer-and-video.md](RESULTS-2026-07-20-multiplayer-and-video.md)
and the CRC skip in `GlobalData.cpp`). The intro movies play from `GameClient::update`
inside the **live, pumped main loop**, so `FFmpegFile`'s streaming `File::read`
callbacks work fine. This was confirmed empirically: screenshots stayed responsive the
entire time the movie decoded (no page-main-thread stall).

## How to test (headless)

```bash
cd ~/projects/personal/generals/generals-dx8wasm/web-runtime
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
