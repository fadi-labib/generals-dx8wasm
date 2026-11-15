#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# Bundle the retail Zero Hour .big archives into an emscripten file_packager
# data bundle (build/wasm-engine/GeneralsMD/assets.{data,js}) that the game loads
# at runtime. The archives are your own retail game data - never committed.
#   GENERALS_DATA=/path/to/GeneralsZH scripts/pack-assets.sh
set -euo pipefail
command -v emcc >/dev/null 2>&1 || source "$HOME/emsdk/emsdk_env.sh" >/dev/null 2>&1
cd "$(dirname "$0")/.."
DATA="${GENERALS_DATA:-$HOME/GeneralsX/GeneralsZH}"
# GX_OUT_DIR overrides where assets.{data,js} land. Needed to hold two bundles side by side —
# the asset-shrink work has to compare an original-audio CONTROL against a transcoded EXPERIMENT,
# and with a single hardcoded output the second pack silently destroys the first, which turns the
# comparison into two runs of whatever was packed last.
OUT="${GX_OUT_DIR:-build/wasm-engine}/GeneralsMD"
FP="$(dirname "$(command -v emcc)")/tools/file_packager.py"
[ -f "$FP" ] || FP="$EMSDK/upstream/emscripten/tools/file_packager.py"

[ -d "$DATA" ] || { echo "Retail data dir not found: $DATA (set GENERALS_DATA)"; exit 1; }
mkdir -p "$OUT"

# ZH archives (in the game root) - a fast bundle that reaches an interactive menu.
BIGS=(INIZH.big EnglishZH.big W3DEnglishZH.big WindowZH.big TexturesZH.big TerrainZH.big)
# Audio archives — SFX (ubuttons.wav etc.), music, and voices/EVA all live in these .big
# files, NOT loose. Without them TheFileSystem->openFile() returns null for every sound and
# the game is silent (OpenAL/FFmpeg are fine; there is just nothing to decode). Speech is the
# EVA announcer + unit voice responses; SpeechEnglishZH is large (~242MB) — set SPEECH=0 to skip.
BIGS+=(AudioZH.big AudioEnglishZH.big Music.big MusicZH.big)
[ "${SPEECH:-1}" = "1" ] && BIGS+=(SpeechZH.big SpeechEnglishZH.big)
# Base-game archives (ZH installs over Generals; the menu BACKDROP + base textures
# live in ZH_Generals/Textures.big). Off by default: adding the 318MB base
# textures ~doubles the bundle and load time. Set FULL_ART=1 to include it.
BASE_BIGS=()
[ "${FULL_ART:-0}" = "1" ] && BASE_BIGS=(Textures.big)
# IN_GAME=1: everything needed to load a skirmish map (models, terrain, base
# textures, maps). Big (~1GB); pairs with a 2GB heap.
if [ "${IN_GAME:-0}" = "1" ]; then
  BIGS+=(W3DZH.big MapsZH.big)
  BASE_BIGS=(Textures.big W3D.big Terrain.big maps.big)
fi
# Base-game audio: ZH installs OVER Generals, so MOST SFX / unit + weapon sounds / music /
# voices live in the BASE Audio.big/AudioEnglish.big/Music.big/Speech* (in ZH_Generals/) — the
# *ZH.big audio archives only add ZH-specific sounds. Without these, most in-game audio is silent
# ("opened=NO(missing)"). ~640MB; needs the raised heap (INITIAL_MEMORY in cmake/emscripten.cmake).
BASE_BIGS+=(Audio.big AudioEnglish.big Music.big)
[ "${SPEECH:-1}" = "1" ] && BASE_BIGS+=(Speech.big SpeechEnglish.big)
ARGS=()
for b in "${BIGS[@]}"; do
  [ -f "$DATA/$b" ] && ARGS+=(--preload "$DATA/$b@/$b") || echo "warn: missing $b"
done
for b in "${BASE_BIGS[@]}"; do
  [ -f "$DATA/ZH_Generals/$b" ] && ARGS+=(--preload "$DATA/ZH_Generals/$b@/$b") || echo "warn: missing base $b"
done

# Loose Data/Scripts files (SkirmishScripts.scb, MultiplayerScripts.scb) are NOT inside
# any .big archive — the game loads them by path (Data\Scripts\...). Without them the
# skirmish AI opponent is inert (no build/attack scripts) AND the enemy relationship /
# game-end conditions don't apply (reads as "neutral").
# ENABLED BY DEFAULT 2026-07-20: the startup HANG these caused was fixed — it was NOT the
# .scb parser but GlobalData::generateExeCRC folding them into the exe CRC via a chunked
# read-to-EOF loop, which never terminates for a LOOSE MEMFS file on wasm (engine commit
# f09509f9c skips the .scb CRC folding on wasm). Set SCRIPTS=0 to opt out (inert AI).
if [ "${IN_GAME:-0}" = "1" ] && [ "${SCRIPTS:-1}" = "1" ]; then
  if [ -d "$DATA/Data/Scripts" ]; then
    ARGS+=(--preload "$DATA/Data/Scripts@/Data/Scripts")
  else
    echo "warn: missing loose $DATA/Data/Scripts (skirmish AI will be inert)"
  fi
fi

# Loose Data/WaterPlane (32 .tga water textures). DISK ONLY -- audited 2026-08-07 by indexing all
# 25375 entries across every .big and checking each loose file against them: NONE of these 32 are
# inside an archive, so if they are not preloaded the game simply has no water textures.
#
# This was missing here while the BYO path imports it, which is the same defect as the cursors in
# mirror image: the two asset paths drifted and nothing compared them until someone asked "is
# anything else missed, like the cursors were?". Absence renders wrong rather than failing, so no
# gate could have caught it (BY-02).
#
# In-game only: a menu-only bundle never draws water.
if [ "${IN_GAME:-0}" = "1" ]; then
  if [ -d "$DATA/Data/WaterPlane" ]; then
    ARGS+=(--preload "$DATA/Data/WaterPlane@/Data/WaterPlane")
  else
    echo "warn: missing loose $DATA/Data/WaterPlane (water will render untextured)"
  fi
fi

# Bink cinematics (EA logo, sizzle reel, mission intros). Loose .bik files the game
# plays by path (Data\Movies, Data\English\Movies) via FFmpegVideoPlayer — the wasm
# FFmpeg build includes the bink/binkaudio decoders. OFF by default: the full set is
# ~282MB. MOVIES=1 packs them; MOVIES_DIR overrides the source root (e.g. a curated
# logo-only subset for a quick check without the whole reel).
if [ "${MOVIES:-0}" = "1" ]; then
  MDIR="${MOVIES_DIR:-$DATA}"
  for md in "Data/Movies" "Data/English/Movies"; do
    if [ -d "$MDIR/$md" ]; then
      ARGS+=(--preload "$MDIR/$md@/$md")
    fi
  done
fi

# A bundle over file_packager's per-file limit (~2 GB) is split into assets.data + assets_1.data
# (+ assets_1.js, ...). The page injects only assets.js, so the later chunks would never load: the
# progress bar reaches 100% and the engine dies in init with half its data absent (OPEN-ITEMS §2,
# measured on a 2031 MB IN_GAME=1 MOVIES=1 bundle). Refuse to emit such a bundle rather than ship one
# that cannot boot. Stale chunks from an earlier oversized pack are removed first, so their presence
# afterwards can only mean THIS pack split.
rm -f "$OUT"/assets_[0-9]*.data "$OUT"/assets_[0-9]*.js
python3 "$FP" "$OUT/assets.data" "${ARGS[@]}" --js-output="$OUT/assets.js" --export-name=Module
if compgen -G "$OUT/assets_[0-9]*.data" >/dev/null; then
  rm -f "$OUT/assets.data" "$OUT/assets.js" "$OUT"/assets_[0-9]*.data "$OUT"/assets_[0-9]*.js
  echo "ERROR: the bundle exceeded file_packager's per-file limit and was split into chunks." >&2
  echo "       The page loads only assets.js, so the extra chunks would never load. Nothing was kept." >&2
  echo "       Pack less: leave out MOVIES=1, or set SPEECH=0 / FULL_ART=0 (see docs/ASSET-SIZE.md)." >&2
  exit 1
fi
echo "packed -> $OUT/assets.{data,js}"

# Mouse cursors (loose Data/Cursors/*.ani) as a SMALL separate bundle, so the wasm .cur
# decoder (SDL3Mouse) has the real cursor art without bloating/rebuilding the multi-GB main
# bundle. The page loads cursors.js alongside assets.js. ~232KB; skipped if the dir is absent.
if [ -d "$DATA/Data/Cursors" ]; then
  python3 "$FP" "$OUT/cursors.data" --preload "$DATA/Data/Cursors@/Data/Cursors" \
    --js-output="$OUT/cursors.js" --export-name=Module
  echo "packed -> $OUT/cursors.{data,js} (mouse cursors)"
else
  echo "warn: no $DATA/Data/Cursors (mouse cursors will fall back to system cursors)"
fi
