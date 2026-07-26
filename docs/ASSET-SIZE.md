# Where the 2 GB goes — and how to shrink it

Measured 2026-07-26. The packed asset bundle is ~2.0 GB, and it dominates everything else about
distribution and memory use. This is the analysis of what it's actually made of, which levers are
real, and which are dead ends.

## The headline

**The bundle is not made of features. It's made of uncompressed encodings.**

That matters because the intuitive move — strip campaign, videos, replays to make the build
smaller — saves almost nothing. Campaign's assets *are* the textures, models and voice lines
skirmish uses, sitting in the same archives. There is no campaign-shaped slice to delete.

## Contents by file type

Scanned across all `.big` archives (ZH + base game):

| | MB | share | |
|---|---|---|---|
| **`.wav`** | **817.9** | 38.4% | uncompressed PCM ← **biggest lever** |
| `.dds` | 417.8 | 19.6% | already DXT-compressed |
| `.w3d` | 356.7 | 16.7% | models |
| **`.tga`** | **253.3** | 11.9% | uncompressed textures ← **second lever** |
| `.mp3` | 183.1 | 8.6% | already compressed (music) |
| `.map` | 50.7 | 2.4% | |
| `.ini` | 26.0 | 1.2% | |
| `.wnd` | 16.2 | 0.8% | |
| everything else | ~9 | 0.4% | `.sec`, `.bmp`, `.csf`, … |
| | **2130.8** | | |

Half the bundle (`.dds` + `.mp3`) is already compressed sensibly. The other half is stored in
2003 formats. Bringing the second half up to the standard of the first is where the savings are.

## Dead ends (measured, so you don't retry them)

**Serving it gzipped.** gzip on a WAV-heavy archive: **1.12×** — 11% off. Useless, and exactly
what you'd expect from raw PCM. Compression at the transport layer cannot fix an encoding problem.

**Compiling features out.** Also measured, by entanglement:

| Feature | Removable? | Why |
|---|---|---|
| Videos | already gone | The `.bik` reel is opt-in at packaging and isn't bundled. Only `FFmpegVideoPlayer` + bink decoders remain, and FFmpeg must stay for mp3/wav audio anyway |
| Campaign | yes, but tiny | `CampaignManager` + its menus, ~12 files |
| Save / load | **no** | `Xfer` appears in **270 source files** — every object implements `xfer()`, and multiplayer uses the same machinery for sync and CRC |
| Replays | not cleanly | `Recorder` drives multiplayer, not just replays (`TheRecorder->isMultiplayer()` gates game logic) |
| GameSpy | needs surgery | Engine TUs `#include` its headers directly; it's a hard build dependency |

Even doing all of the possible ones saves maybe 100–300 KB gzipped. For scale: the Release engine
is **3.1 MB gzipped against 2003 MB of assets** — 0.15% of the download. Feature-stripping to
reduce size is optimising the wrong thing by three orders of magnitude.

## The two real levers

| | from | to | saves | why it's plausible |
|---|---|---|---|---|
| **WAV → MP3** | 818 MB | ~100 MB | **~720 MB** | FFmpeg is already built with the mp3 decoder enabled — the engine decodes mp3 today for music |
| **TGA → DDS/DXT** | 253 MB | ~50 MB | **~200 MB** | `.dds` is already 20% of the bundle, so DXT demonstrably works in dx8wasm |

Together: **2.1 GB → ~1.2 GB (−44%)**, using only formats the shipped engine already handles.

### The unresolved risk

Sound and texture names come from `.ini` and `.w3d` references, so a repack can't simply rename
files. Two approaches:

1. **Keep the filenames, swap the payload.** Store MP3 bytes in a file still called `.wav`.
   FFmpeg content-sniffs rather than trusting extensions, so this may just work.
2. **Add an extension fallback** in the audio and texture loaders.

(1) is far less invasive if it holds.

### The cheap experiment that decides it

Before writing any tooling:

1. Extract one audio archive (e.g. `AudioEnglishZH.big`, 55.6 MB).
2. Transcode its `.wav` entries to MP3, **keeping the original filenames**.
3. Repack, boot a skirmish, listen.

If sounds play, the whole ~720 MB is available and a repacker is worth building. ~30 minutes to
find out. Nothing in this document has been implemented — it is analysis only.

## What you can do today, without tooling

| | Saves | Cost |
|---|---|---|
| `SPEECH=0` when packing | ~500 MB | No EVA announcer, no unit voice responses — a real loss of feel |
| Don't set `MOVIES=1` (default) | ~282 MB | No cinematics; already the default |
| `BYO=1` when publishing | **the entire download** | Player supplies their own install; needs Chrome/Edge |

`BYO=1` is why asset size is currently not a distribution problem at all: the download is just the
3.1 MB engine.

## Why this still matters: mobile

Asset size is no longer a *download* problem, but it is still a hard *memory* problem.

Emscripten preloads the bundle into MEMFS, which is RAM, so the wasm heap must exceed it — hence
`INITIAL_MEMORY = 3.5 GB`. No phone browser grants that. And the heap can't be made growable:
with threads plus WebGL2 a growable heap becomes a resizable `ArrayBuffer`, and WebGL refuses
typed-array views of those.

Measured: the engine boots fine at `GX_HEAP_MB=1024`. So the engine isn't the blocker — asset
delivery is.

Note the transcoding above **doesn't fully fix this either**: 2.0 GB → 1.2 GB preload is still far
past a phone's budget. Combined with `SPEECH=0` it would land under 1 GB, which might be enough.
The robust fix is on-demand reads instead of preloading everything:

- **Custom OPFS-backed filesystem** — reads straight from storage, no RAM copy. Blocked, probably:
  OPFS *synchronous* access handles are worker-only, but under `PROXY_TO_PTHREAD` the engine's
  filesystem operations are proxied to the **main thread** (the same queue behind the `.scb`
  early-init hang). ⚠️ Reasoned from the proxy model, not tested.
- **`FS.createLazyFile`** — sync XHR, fetch-on-read. Plausible for an HTTP-hosted bundle since the
  engine runs on a worker, but no help to BYO, and fetched chunks still accumulate in RAM.

## Reproducing these numbers

The type breakdown came from a throwaway `.big` parser (the format is a `BIGF` magic, a
big-endian entry count, then `offset/size/name` records). The packed-bundle breakdown is simpler —
`assets.js` carries a JSON `files` array with `start`/`end` offsets per entry, so per-file sizes
can be read straight out of it without touching the 2 GB `.data`.
