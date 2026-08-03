#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
#
# Re-encode the retail .big archives into a smaller set, without changing what the game can find.
# This is Tier C / step C3 of docs/superpowers/plans/2026-07-31-close-the-backlog.md; the evidence
# behind every choice here is in docs/ASSET-SIZE.md.
#
#   GENERALS_DATA=".../Command and Conquer Generals Zero Hour" scripts/shrink-assets.sh
#   then: GENERALS_DATA=build/asset-work/shrunk GX_OUT_DIR=build/wasm-engine-release scripts/pack-assets.sh
#
# THE RETAIL INSTALL IS READ-ONLY. Everything is read from $GENERALS_DATA and written under
# $WORK (default build/asset-work). The output tree is a mirror of symlinks to the untouched
# originals, with only the re-encoded archives replaced by real files — so packing from it costs
# no extra disk for the archives that did not change, and the source can never be modified.
# scripts/bigtool.py additionally refuses to write inside anything that looks like an install.
#
# THE TWO ASSET TYPES NEED OPPOSITE TREATMENT. This is the central finding and the reason this
# script is not a single loop:
#
#   AUDIO  - KEEP the .wav filename, swap the payload to MP3. The engine decodes audio through
#            FFmpeg, which content-sniffs and ignores the extension. Proven end to end (C1: a
#            positive control, an isolation run, and a negative control whose console shows the
#            MP3 decoder running on a .wav-named file). Renaming would be actively wrong here -
#            the .ini sound definitions reference these names.
#
#   TEXTURES - RENAME .tga to .dds. The opposite, because textures are NOT content-sniffed: they
#            go through the engine's own loaders, chosen by extension. But DDSFileClass already
#            rewrites whatever extension it is given to .dds before opening
#            (WW3D2/ddsfile.cpp:59-62, "The name could be given in .tga or .dds format, so ensure
#            we're opening .dds") and falls back when that file is not available. So a .dds
#            sitting beside the original name is found automatically, and keeping the .tga name
#            on DDS bytes would instead hand DDS data to the TGA parser.
#
# Set AUDIO=0 or TEXTURES=0 to skip either half.
set -euo pipefail
cd "$(dirname "$0")/.."

DATA="${GENERALS_DATA:-$HOME/Desktop/Command and Conquer Generals Zero Hour/Command and Conquer Generals Zero Hour}"
WORK="${WORK:-build/asset-work}"
OUT="$WORK/shrunk"
# 48 kbit/s mono at 22.05 kHz. Measured basis in docs/ASSET-SIZE.md: the source speech is
# ADPCM at 44.1 kHz whose energy above 11 kHz sits 24-34 dB down, so the resample discards
# nothing measurable, and 48k mono is a conventional speech rate. Lower is available (32k gives
# another ~75 MB) but nobody has listened yet, so the default is the conservative end.
AUDIO_BITRATE="${AUDIO_BITRATE:-48k}"
AUDIO_RATE="${AUDIO_RATE:-22050}"
# dxt5 keeps an alpha channel; the UI textures that dominate the .tga mass have one.
DXT="${DXT:-dxt5}"
JOBS="${JOBS:-8}"

[ -d "$DATA" ] || { echo "retail data dir not found: $DATA (set GENERALS_DATA)"; exit 1; }
command -v ffmpeg  >/dev/null || { echo "need ffmpeg"; exit 1; }
command -v convert >/dev/null || { echo "need ImageMagick 'convert' for TGA->DDS (set TEXTURES=0 to skip)"; exit 1; }

echo "source : $DATA  (READ-ONLY)"
echo "work   : $WORK"
echo "output : $OUT   (symlink mirror; only re-encoded archives are real files)"

# Mirror the install as symlinks. Only archives we rewrite become real files.
#
# Idempotent on purpose: a real file already in $OUT is output from an earlier pass and is
# PRESERVED. The first version of this rebuilt the mirror with `rm -rf "$OUT"` every run, so
# `TEXTURES=1` followed by `AUDIO=1` silently discarded the texture archives — the two halves
# could not compose, and the second run looked like it had succeeded. Use FRESH=1 to force a
# clean mirror.
[ "${FRESH:-0}" = 1 ] && rm -rf "$OUT"
mkdir -p "$OUT/ZH_Generals"
link_if_absent() {  # <source> <dest>
  # -L catches symlinks too, so an existing link is refreshed but a real file is never clobbered.
  if [ -f "$2" ] && [ ! -L "$2" ]; then return 0; fi
  ln -sf "$1" "$2"
}
for f in "$DATA"/*.big;              do [ -e "$f" ] && link_if_absent "$f" "$OUT/$(basename "$f")"; done
for f in "$DATA"/ZH_Generals/*.big;  do [ -e "$f" ] && link_if_absent "$f" "$OUT/ZH_Generals/$(basename "$f")"; done
[ -d "$DATA/Data" ] && [ ! -e "$OUT/Data" ] && ln -sfn "$DATA/Data" "$OUT/Data"

# rewrite_archive <src.big> <dest-relative-path> <kind>
#   kind=audio    every .wav becomes MP3 bytes, name unchanged
#   kind=texture  every .tga becomes a DXT .dds, name changed to match
rewrite_archive() {
  local src="$1" rel="$2" kind="$3"
  [ -f "$src" ] || { echo "  skip (absent): $rel"; return 0; }
  local base ex; base="$(basename "$rel" .big)"; ex="$WORK/$base-$kind"
  rm -rf "$ex"; python3 scripts/bigtool.py extract "$src" "$ex" >/dev/null

  if [ "$kind" = audio ]; then
    # -nostdin matters: without it ffmpeg swallows the file list this loop is reading from,
    # and the run silently processes exactly one file.
    find "$ex" -type f -iname '*.wav' -print0 | xargs -0 -P "$JOBS" -I{} sh -c '
      f="$1"; t="$f.tmp.mp3"
      ffmpeg -nostdin -v error -y -i "$f" -f mp3 -codec:a libmp3lame \
             -b:a "'"$AUDIO_BITRATE"'" -ar "'"$AUDIO_RATE"'" -ac 1 "$t" && mv "$t" "$f" || rm -f "$t"
    ' _ {}
  else
    # The mip-chain length is NOT free to choose. WW3D2/ddsfile.cpp does not read per-level sizes
    # from the file — it MODELS them, starting from Calculate_DXTC_Surface_Size(w,h) and dividing
    # by 4 per level (clamping at one 16-byte block):
    #
    #     for (level=0; level<MipLevels; ++level) { LevelSizes[level]=level_size;
    #       LevelOffsets[level]=level_offset; level_offset+=level_size;
    #       if (level_size>16) level_size/=4; }
    #
    # That /4 assumption is exact only while BOTH dimensions are still >= 4. Once either axis drops
    # below 4 it rounds up to one block row and the true size stops quartering, so the engine's
    # computed offsets drift ahead of the real data and it reads past the buffer — a wasm
    # "memory access out of bounds" trap during WW3D::Init, which is exactly the crash a full
    # 1..1 mip chain produced here (8 of 183 textures are non-square; sacommandbar/sncommandbar/
    # sucommandbar at 1024x256 are the in-game command bar, loaded early).
    #
    # So cap the chain at levels where min(w,h)>>i >= 4, i.e. floor(log2(min(w,h))) - 1 levels.
    # Nothing is lost: the engine explicitly drops the two lowest levels anyway ("Drop the two
    # lowest miplevels!"), so those levels were never sampled — they only shifted every offset.
    # ImageMagick's dds:mipmaps is off by one (it counts levels BEYOND the base), hence levels-1.
    find "$ex" -type f -iname '*.tga' -print0 | xargs -0 -P "$JOBS" -I{} sh -c '
      f="$1"; d="${f%.*}.dds"
      read w h <<EOF
$(identify -format "%w %h" "$f" 2>/dev/null || echo "0 0")
EOF
      [ "${w:-0}" -gt 0 ] || { echo "warn: cannot read dimensions, left as .tga: $f" >&2; exit 0; }
      m=$w; [ "$h" -lt "$m" ] && m=$h
      levels=0; while [ "$m" -ge 4 ]; do levels=$((levels+1)); m=$((m/2)); done
      [ "$levels" -lt 1 ] && levels=1
      if convert "$f" -define dds:compression='"$DXT"' -define dds:mipmaps=$((levels-1)) "$d" 2>/dev/null; then
        rm -f "$f"
      else
        rm -f "$d"; echo "warn: convert failed, left as .tga: $f" >&2
      fi
    ' _ {}
  fi

  local before after
  before=$(stat -c %s "$src")
  python3 scripts/bigtool.py pack "$ex" "$WORK/$base-$kind.big" --force >/dev/null
  after=$(stat -c %s "$WORK/$base-$kind.big")
  rm -f "$OUT/$rel"; cp "$WORK/$base-$kind.big" "$OUT/$rel"
  printf '  %-26s %8.1f MiB -> %8.1f MiB  (%.2fx)\n' "$rel" \
    "$(echo "scale=4;$before/1048576" | bc)" "$(echo "scale=4;$after/1048576" | bc)" \
    "$(echo "scale=4;$before/$after" | bc)"
}

if [ "${AUDIO:-1}" = 1 ]; then
  echo "== audio: .wav entries re-encoded to MP3 $AUDIO_BITRATE @ ${AUDIO_RATE}Hz mono, names unchanged =="
  for a in AudioZH.big AudioEnglishZH.big SpeechZH.big SpeechEnglishZH.big; do
    rewrite_archive "$DATA/$a" "$a" audio
  done
  for a in Audio.big AudioEnglish.big Speech.big SpeechEnglish.big; do
    rewrite_archive "$DATA/ZH_Generals/$a" "ZH_Generals/$a" audio
  done
  # Music*.big are already .mp3 - re-encoding would only lose quality for no gain.
  echo "  (Music*.big left alone: already MP3)"
fi

if [ "${TEXTURES:-1}" = 1 ]; then
  echo "== textures: .tga entries re-encoded to $DXT .dds, RENAMED (engine prefers .dds) =="
  for a in TexturesZH.big; do rewrite_archive "$DATA/$a" "$a" texture; done
  for a in Textures.big;   do rewrite_archive "$DATA/ZH_Generals/$a" "ZH_Generals/$a" texture; done
fi

echo
echo "done. Pack it with:"
echo "  GENERALS_DATA=$PWD/$OUT GX_OUT_DIR=build/wasm-engine-release bash scripts/pack-assets.sh"
echo "Verify audio still decodes with web-runtime/audio-decode-test.mjs (see docs/ASSET-SIZE.md)."
