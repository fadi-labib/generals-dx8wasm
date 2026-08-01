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

> ### ⚠️ Correction, measured 2026-08-01 — the `.wav` mechanism above is wrong
>
> The table's WAV row assumes the 818 MB is **raw PCM**. It mostly is not: it is **already
> ADPCM-compressed**, and the "→ ~100 MB / saves 720 MB" figure is only reachable at a bitrate
> nobody has listened to yet. Measured directly from the retail archives with
> `scripts/bigtool.py` + `ffprobe` — see "What the `.wav` mass actually is" below for the numbers
> and the revised savings curve. The row is left in place because the *conclusion* (audio is the
> biggest lever) survives; only the mechanism and the magnitude change.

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

---

# What the `.wav` mass actually is — measured 2026-08-01

Everything below is measured from the retail archives at
`~/Desktop/Command and Conquer Generals Zero Hour/Command and Conquer Generals Zero Hour/`
(read-only source data — see the hard rule at the end of this section), using the new
`scripts/bigtool.py` to read `.big` indexes and extract payloads, and `ffprobe` to identify codecs.
Nothing here is estimated.

## Finding 1 — most of the "uncompressed PCM" is already compressed

`.wav` is a container, not a codec, and these archives use it for **IMA ADPCM** as well as PCM.
Byte-weighted, by archive:

| Archive | payload | `adpcm_ima_wav` | `pcm_s16le` |
|---|---|---|---|
| `SpeechEnglishZH.big` | 242.4 MiB | **239.3 MiB (98.7%)** | 3.1 MiB |
| `AudioZH.big` | 22.8 MiB | 10.2 MiB (44.6%) | 12.7 MiB |

`SpeechEnglishZH` + base `SpeechEnglish` are ~500 MiB of the ~818 MB `.wav` total, so the dominant
mass is ADPCM at 44.1 kHz mono — roughly **176 kbit/s, already about 4:1 against raw PCM.** The
headline "raw PCM ← biggest lever" is therefore wrong about the mechanism: the win is
re-encoding *already-compressed* audio to a better codec, not compressing uncompressed audio.

## Finding 2 — the 44.1 kHz sample rate is wasted on this material

Measured RMS of the full band against RMS above 11 kHz, ten random speech files:

| | full band | > 11 kHz | gap |
|---|---|---|---|
| ten samples | −10.7 … −18.5 dB | −39.7 … −48.1 dB | **23.6 … 34.0 dB** |

Energy above 11 kHz is consistently 24–34 dB down, i.e. ~0.1–0.4% of signal power. These are
band-limited 2003 voice recordings stored at 44.1 kHz. **Resampling to 22.05 kHz discards
essentially nothing audible**, and it roughly doubles the saving — which is what makes the
aggressive rows in the table below defensible rather than reckless.

## Finding 3 — the real savings curve

150 random `SpeechEnglishZH` files (14.60 MiB source, ADPCM-dominated), transcoded to MP3 mono with
libmp3lame, extrapolated to the full 818 MB `.wav` mass:

| encoding | ratio | 818 MB becomes | saves |
|---|---|---|---|
| mp3 64 kbit/s @ 44.1 kHz | 2.74× | 297 MB | 521 MB |
| **mp3 48 kbit/s @ 22.05 kHz** | **3.63×** | **225 MB** | **593 MB** |
| mp3 32 kbit/s @ 22.05 kHz | 5.42× | 150 MB | 668 MB |
| mp3 24 kbit/s @ 22.05 kHz | 7.19× | 113 MB | 705 MB |

So the original "→ ~100 MB, saves ~720 MB" is only reached at **24 kbit/s**, which no one has
listened to. At a bitrate that is defensible without a listening test, the saving is **~593 MB, not
~720 MB** — still the single biggest lever in the bundle by a wide margin, and still worth doing.

**Chosen default: 48 kbit/s mono @ 22.05 kHz.** Rationale: Finding 2 makes the resample free, and
48 kbit/s mono is a conventional speech bitrate. The lower rows are left in the table deliberately —
if a human listens and finds 32 kbit/s acceptable, another 75 MB is available for a one-line change.
The bitrate is a parameter, not a decision baked into the tooling.

## Tooling

`scripts/bigtool.py` — `list` / `extract` / `pack` / `verify` for BIGF archives. Round-trip
verified against `AudioZH.big`: extract → pack → `verify` reports **287 common entries, 0 differ,
IDENTICAL PAYLOADS**. A repack is *not* byte-identical to the original (the tool writes entries in
sorted order; retail order is arbitrary), which is why `verify` compares payloads by entry name
rather than hashing whole files.

Format note, verified empirically rather than from documentation: `BIGF` magic, then total size as
**little-endian** uint32, then entry count and first-data offset as **big-endian** uint32s. The
mixed endianness is real — `AudioZH.big` stores `66 af 6d 01` for a 23,965,542-byte file. Reading
that field big-endian yields 1.7 billion and looks like a corrupt archive.

## Hard rule — the retail install is read-only

User instruction, 2026-08-01: **never remove or modify the original resources in the Desktop
install.** It is the only copy on this machine, and it is what unblocked this work after a previous
session wrongly recorded the archives as gone. Every tool here reads from it and writes to
`build/asset-work/` (gitignored). `bigtool.py pack` enforces this: it refuses to write into any
directory tree containing a retail-install marker (`Generals.exe`, `__Installer`, `ZH_Generals`),
verified by attempting exactly that. `pack-assets.sh` is already safe — it only reads
`$GENERALS_DATA`.
