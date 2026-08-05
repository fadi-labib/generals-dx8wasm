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

**Corrected 2026-08-04.** This paragraph used to say the wasm heap must exceed the bundle — hence
`INITIAL_MEMORY = 3.5 GB` — and that no phone grants that. **The premise was wrong.** MEMFS takes
the preloaded bytes with `canOwn`, storing a *reference* into the JS-side fetch buffer rather than
copying them into wasm memory; a Release engine at `GX_HEAP_MB=256` runs a full 60 FPS match on
the 1295.64 MiB bundle. See [`OPEN-ITEMS.md`](OPEN-ITEMS.md) §1c for the measurements.

Memory is still the mobile problem, just not in the heap: the bundle sits outside wasm memory, in
one JS-side `ArrayBuffer`, for the whole session. Shrinking the bundle therefore still pays — it is
that ~1.3 GiB resident buffer a phone has to survive, not a 3.5 GB heap. The heap does remain
non-growable, for an unrelated reason: with threads plus WebGL2 a growable heap becomes a resizable
`ArrayBuffer`, and WebGL refuses typed-array views of those.

**The transient download peak was ~2× that, and is now ~1× (fixed 2026-08-05).** `file_packager`'s
own loader buffers every chunk and *then* allocates a second full-size array to concatenate them, so
the browser briefly holds two copies. `web/game-html.mjs` now streams the bundle itself into one
buffer preallocated from `Content-Length` and hands it to the packager via
`Module.getPreloadedPackage`, which makes the packager skip its own fetch. Measured on the 1295.64
MiB bundle, peak Pss across the whole Chrome process tree:

| download path | localhost (disk speed) | throttled to 60 MB/s |
|---|---|---|
| `file_packager` chunks + concatenate | 2.83 GiB | **3.10 GiB** |
| one preallocated buffer (current) | 2.78 GiB | **1.66 GiB** |

⚠️ **Side effect worth knowing:** because the hook must have the bundle in hand synchronously, the
page now injects `cursors.js`/`assets.js`/`GeneralsXZH.js` itself *after* the stream completes, so
the engine script (and the globals it defines, e.g. `HEAPU8`) arrives later than it used to. Two
transport harnesses were quietly depending on `HEAPU8` existing within a few seconds of page load
and started failing with `HEAPU8 is not defined`; they now seed a stand-in buffer, which is what
they should have done anyway since they run without the engine on purpose.

**Read the throttled column, not the localhost one.** Over localhost the bytes arrive faster than
the JS reader drains them, so Chrome buffers ~1.25 GiB inside the network service — a transient the
same size as the copy being removed, overlapping it, which hides the entire effect. Proof that it is
browser-side and not ours: a run that reads every chunk and *keeps nothing* still peaks at 1.57 GiB.
It is not the HTTP cache either — `cache: 'no-store'` moves it by nothing. It is backpressure, and
it does not happen when delivery is slower than the reader, which is every real network. Under
throttling the two paths separate cleanly: the preallocated one ramps monotonically to 1.66 GiB, the
chunked one ramps to 1.77 GiB and then jumps 1.4 GiB in one step as it concatenates.

Reproduce with `scripts/memtest-bundle.html` (engine-free, so it measures only the download) and
`scripts/mem-peak.mjs` (samples summed Pss over the Chrome process tree, applies CDP throttling):

```bash
cp scripts/memtest-bundle.html build/shrunk-audio-only/GeneralsMD/
GX_BUILD_DIR=build/shrunk-audio-only PORT=8199 node scripts/serve-game.mjs &
U=http://127.0.0.1:8199/memtest-bundle.html
node scripts/mem-peak.mjs "$U?mode=chunks"   55 60   # 3.10 GiB — jumps at the concatenate
node scripts/mem-peak.mjs "$U?mode=prealloc" 55 60   # 1.66 GiB — monotonic ramp
node scripts/mem-peak.mjs "$U?mode=discard"  55 60   # keeps nothing: the browser-side floor
```

Modes: `chunks` reproduces `file_packager`'s loader, `prealloc` reproduces the current page,
`discard` reads and drops every chunk. `&nostore=1` adds `cache: 'no-store'`. The third argument is
the throttle in MB/s — omit it and you measure the localhost artifact instead.

Measured: the engine boots fine at `GX_HEAP_MB=1024`. So the engine isn't the blocker — asset
delivery is.

Note the transcoding above **doesn't fully fix this either**: 2.0 GB → 1.2 GB preload is still far
past a phone's budget. Combined with `SPEECH=0` it would land under 1 GB, which might be enough.
The robust fix is on-demand reads instead of preloading everything:

- **On-demand OPFS reads** — ✅ **BUILT AND MEASURED for the BYO path, 2026-08-05** (`?opfs=1`).
  Archives are served from OPFS through an I/O worker; nothing is copied into MEMFS. Measured on the
  retail set (1.11 GB, 14 archives; desktop Chrome, Release engine, boot to menu):

  | | archive bytes resident in the heap | browser-tree Pss |
  |---|---|---|
  | copy into MEMFS (previous behaviour) | 1133 MiB | 1892 MiB |
  | on demand from OPFS (`?opfs=1`) | **0 MiB** | **807 MiB** |

  208.8 MiB was actually served through OPFS to reach the menu, with the simulation stepping and no
  page exceptions — asserted, because the fallback path boots identically and would otherwise look
  like success (`web-runtime/opfs-archive-test.mjs`). No throttling is involved or needed: this
  measures resident memory, not a download.

  Three things learned building it, each of which had to be found by running the whole stack:
  1. **It is at the engine's file layer, not a filesystem backend.** A `read()` syscall's JS handler
     runs on the **main browser thread**, where `createSyncAccessHandle` does not exist and blocking
     is forbidden. The engine thread is a worker and may block; that is where the interception sits.
  2. **A zero-byte placeholder per archive must stay in MEMFS.** The engine discovers archives by
     globbing `*.big` over the filesystem, so removing the names means no archive is ever opened.
  3. **Small reads must be buffered.** The archive-table parse reads one byte at a time; unbuffered
     that is ~370 reads/s on the async fallback, i.e. a boot that never completes.

  ⚠️ **A wasm-heap size delta cannot show this win** — the engine links `-sINITIAL_MEMORY=3.5G` with
  `ALLOW_MEMORY_GROWTH=0`, so `wasmMemory.buffer.byteLength` reads 3584 MiB either way. What changes
  is how much of that reservation is written to, which is what the OS pages in. Still open: the
  bundled `assets.data` path (needs a one-time streaming import into OPFS first), and whether a phone
  grants what remains — the Pss figure above is desktop Chrome.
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

---

# C1 — the decisive experiment: RESOLVED, it works (2026-08-01)

The question that gated everything: **can a file still named `.wav`, holding MP3 bytes, be decoded
and played by the shipped wasm engine?** If yes, the whole saving is available with no loader
changes and no renaming of the `.ini`/`.w3d` asset references.

**Answer: yes.** Proven headlessly, with a positive control, an isolation run, and a negative
control — no human listening required.

## The oracle that replaced "boot a skirmish and listen"

`web/game-html.mjs` now instruments the Web Audio path and publishes `window.__gxAudio`:
`{ ctxs, buffers, played, nonSilent, maxRms }`. `web-runtime/audio-decode-test.mjs` drives the
shell and asserts on it.

The design point worth keeping: **counts cannot answer the question, only sample values can.** A
failed decode that falls back to silence still allocates buffers and still starts sources, so
`played` proves nothing on its own. `maxRms` is the load-bearing number. The counts are still
reported, because they separate "the audio path never ran" (harness fault) from "the audio path ran
and produced silence" (a real result about the data).

## The four runs

All at 48 kbit/s mono @ 22.05 kHz, filenames unchanged, `SPEECH=0`, real GPU (`CAPGPU=1`).

| Run | audio archives | `played` | `maxRms` | verdict |
|---|---|---|---|---|
| **Control** | all original | 11 | **0.273** | PASS — proves the oracle detects working audio |
| **Experiment** | `AudioZH`+base `Audio` transcoded, music still original | 11 | **0.153** | PASS |
| **Isolation** | *only* the two transcoded archives; music and all other audio removed | 11 | **0.153** | PASS |
| **Negative control** | same two archives filled with random bytes | **0** | **0** | FAIL, correctly |

Why all four were needed:

- The **control** establishes the oracle can see working audio. Without it a PASS means nothing.
- The **experiment** alone was *not* trustworthy: the shell plays music from `MusicZH.big`, which is
  already `.mp3` and was never transcoded, so 11 non-silent sources could have been music while
  every transcoded SFX failed silently.
- The **isolation** run removed music and every other audio archive. `maxRms` came back
  **identical to 17 significant figures** (0.15290781102316528), i.e. the very same buffer — so the
  played sound was never music.
- The **negative control** closes it causally: with the same two archives holding undecodable bytes,
  playback drops from 11 sources to **zero**. The sounds in the PASS runs therefore did come from
  those archives. It also proves the oracle is falsifiable rather than a test that always passes.

## Direct evidence of the mechanism

The negative control's console is the clincher:

```
[mp3 @ 0x662fd30] Failed to find two consecutive MPEG audio frames.
```

The engine ran its **MP3 decoder** on files named `.wav`. It content-sniffs via FFmpeg and does not
trust the extension. That is not inferred from the size or the RMS — it is the decoder naming itself.

## What this settles

**The C2 design fork is decided by evidence, not judgment.** Of the two options recorded above —
(1) keep filenames and swap payloads, (2) add an extension fallback to the loaders — **(1) works as
is.** No loader change, no `.ini`/`.w3d` rewriting, no risk to asset-name references. Option (2)
should not be built.

Measured savings on real archives at this bitrate:

| archive | original | transcoded | ratio |
|---|---|---|---|
| `AudioZH.big` | 22.8 MiB | 3.7 MiB | 6.19× |
| base `Audio.big` | 121.9 MiB | 21.8 MiB | 5.59× |
| `SpeechEnglishZH.big` (150-file sample) | — | — | 3.63× |

Bundle effect already demonstrated end to end: transcoding just those two archives took the packed
`assets.data` from **692,346,948 → 567,272,296 bytes (−119 MiB)** with audio still working.

Projecting the full `.wav` mass (818 MB) with the measured ratios — ~500 MB of ADPCM speech at
3.63× (~138 MB) plus ~318 MB of mixed SFX at ~5.7× (~56 MB) — lands at **~194 MB, a saving of
roughly 620 MB.** That is a projection from measured components, not a guess, and it is short of the
original 720 MB estimate for the reason established earlier: most of this audio was never raw PCM.

## Still open

- ~~**Nobody has listened yet.**~~ **CLOSED 2026-08-03: the user listened and reported the audio
  "looks ok" at the default 48 kbit/s mono @ 22.05 kHz.** That closes the one gate no harness could
  close — `audio-decode-test.mjs` can only prove "decoded to non-silent PCM", never "sounds good".
  The default bitrate is therefore confirmed acceptable, not merely defensible. 32 kbit/s (another
  ~75 MB) remains untested by ear and should not be adopted without its own listen.
- The `.tga` → DDS lever (~200 MB) is untouched by this experiment.
- No repacker script yet: the transcode was a `find | xargs ffmpeg` loop plus `bigtool.py pack`.
  C3 is now unblocked and its design is settled — keep filenames, transcode in place into a work
  tree, repack.

---

# Textures: the opposite rule, and why (2026-08-01)

## Finding — the engine already prefers `.dds`, so RENAME rather than keep the name

Audio works by keeping the `.wav` name because FFmpeg content-sniffs. **Textures must not be treated
the same way**, and the reason is in the engine:

```cpp
// WW3D2/ddsfile.cpp:59-62
// The name could be given in .tga or .dds format, so ensure we're opening .dds...
int len=strlen(Name);
Name[len-3]='d'; Name[len-2]='d'; Name[len-1]='s';
file_auto_ptr file(_TheFileFactory,Name);
if (!file->Is_Available()) { return; }
```

`DDSFileClass` rewrites whatever extension it is handed to `.dds` and checks availability, falling
back when the file is absent. Textures are **not** content-sniffed — they go to loaders chosen by
extension — so putting DDS bytes in a file still named `.tga` would hand DDS data to the TGA parser.
Renaming to `.dds` is both correct and free: the engine looks for exactly that name already, which
is why the retail archives can mix 3,615 `.dds` files with 133 `.tga` files and load both.

So the "design fork" the plan recorded as one decision has **two opposite answers**, one per asset
type. That is now encoded in `scripts/shrink-assets.sh` rather than left to whoever runs it.

## Measured — the TGA lever is smaller than recorded

The 253.3 MB `.tga` figure covers every archive. The two main texture archives hold much less:

| archive | payload | `.dds` already | `.tga` |
|---|---|---|---|
| `TexturesZH.big` | 212.3 MiB | 177.8 MiB | **34.5 MiB** |
| `ZH_Generals/Textures.big` | 317.5 MiB | 240.0 MiB | **77.5 MiB** |

Re-encoded to DXT5 with mipmaps (ImageMagick `convert -define dds:compression=dxt5`; a 1024×1024
UI texture goes 4.19 MB → 1.40 MB, 3.0×):

| archive | before | after | saved |
|---|---|---|---|
| `TexturesZH.big` | 212.4 MiB | 187.1 MiB | 25.3 MiB |
| `ZH_Generals/Textures.big` | 317.6 MiB | 261.3 MiB | 56.3 MiB |
| | | **total** | **81.6 MiB** |

So textures give **~82 MiB from these two archives**, not the ~200 MB the earlier estimate implied
for the whole `.tga` mass. The remaining `.tga` bytes live in other archives and are not covered
here.

## Tooling note

No dedicated DXT encoder is installed (`nvcompress`, `crunch`, `texconv`, `compressonatorcli`,
`basisu`, `toktx` are all absent). ImageMagick's DDS coder does the job and emits mipmaps — which
dx8wasm samples, since trilinear filtering over the engine's uploaded mip chain landed earlier.
**Pillow is not a substitute:** `Image.save('x.dds')` writes an *uncompressed* DDS (4.19 MB in,
4.19 MB out), so it would produce a bigger bundle while looking like it worked.

## Not yet verified

The texture half has **not** had its C1-equivalent boot test. The reasoning above is read from the
engine source and is strong, but "the code says it prefers .dds" is not the same evidence as the
audio result, which was proven with a negative control. Before trusting it: pack a texture-only
shrunk bundle, boot, and compare a menu capture against a known-good frame — DXT artifacts on UI
art are exactly what a pixel diff should catch, and UI textures are the bulk of this `.tga` mass.

---

# Texture ROOT CAUSE: the compat shim rejects compressed surfaces (2026-08-04)

`TGA -> DXT5` **crashes the game**, and the reason is not the DDS files. From a Debug-engine boot
with the shrunk bundle:

```
Assertion failed: descSrc.Format == D3DFMT_A8R8G8B8 || descSrc.Format == D3DFMT_A1R5G5B5
                                 || descSrc.Format == D3DFMT_X8R8G8B8
at CompatLib/Source/d3dx8_compat.cpp,229, D3DXLoadSurfaceFromSurface
```

**`D3DXLoadSurfaceFromSurface` only implements uncompressed formats.** The 183 textures in question
were `.tga` — uncompressed — so they went through that blit path fine for years. Re-encoding them to
DXT5 hands it a compressed source surface and it aborts (`RuntimeError: unreachable`, which the
Release build reports only as `memory access out of bounds` with no assert text).

## A wrong root cause worth recording

Before this log existed, the mip chain looked like the cause: `ddsfile.cpp` models level sizes by
quartering rather than reading them, and 8 of 183 textures are non-square, where that model diverges.
That divergence is **real** and the cap is worth keeping (`shrink-assets.sh` now emits
`floor(log2(min(w,h)))-1` levels), but fixing it changed nothing — the crash was identical.

The mistake was reasoning from source while blind: the Release build emits **4 log lines**, because
engine `fprintf(stderr)` runs on a pthread/Web Worker that a page-attached CDP harness never sees
(a blind spot already documented in this repo). The fix was to hardlink the shrunk bundle next to the
**Debug** engine, which logs the assert verbatim. **Restore observability before theorising** — the
debug swap took under a minute and replaced a confident wrong answer with the real one.

## The better lever: downscale, don't recompress

The assert points at a strictly better approach. Halving dimensions gives 4x fewer pixels with **no
format change**, so the blit path keeps working:

| approach | saving | format change | status |
|---|---|---|---|
| `.tga` -> DXT5 | ~82 MiB | yes | ✗ crashes at `d3dx8_compat.cpp:229` |
| `.tga` -> half-size `.tga` | ~84 MiB | no | untested, expected fine |
| `.dds` -> half-size `.dds` | **~310 MiB** | no (already DXT) | untested, expected fine |

The third row is the real prize and had been overlooked: `.dds` is 418 MB of the bundle and those
textures already load correctly today, so re-encoding them at half resolution stays entirely on a
proven path. Cost is visibly softer textures — a taste judgement, not a correctness one.

If DXT for the `.tga` set is ever wanted, the honest fix is to teach
`D3DXLoadSurfaceFromSurface` to decompress a DXT source. That is a CompatLib change, not an asset
change.

## Where this leaves Tier C

**Audio is done and verified**: 2.10 -> 1.27 GiB, **666 MiB saved (84% of the total win)**, a full
game played through it by the user with audio judged good, plus an independent headless capture
showing 51,888 log lines with `frame.logic`/`frame.client` spans and zero crash lines. That is the
shippable configuration (`AUDIO=1 TEXTURES=0`).

**Textures are parked, not solved.** `TEXTURES=1` produces a bundle that aborts during
`WW3D::Init`. Do not ship it.
