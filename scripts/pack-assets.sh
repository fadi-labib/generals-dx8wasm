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
OUT=build/wasm-engine/GeneralsMD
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
# DISABLED 2026-07-18: preloading these makes the game HANG at skirmish load — the .scb
# script parser (SidesList::prepareForMP_or_Skirmish / DataChunkInput) stalls on wasm,
# a code path that was never exercised before because the file was missing/skipped. The
# game freezes on the load screen ("not running"). Re-enable (SCRIPTS=1) only once the
# .scb parse hang is fixed. See docs/AUTONOMOUS-SESSION-2026-07-17.md.
if [ "${IN_GAME:-0}" = "1" ] && [ "${SCRIPTS:-0}" = "1" ]; then
  if [ -d "$DATA/Data/Scripts" ]; then
    ARGS+=(--preload "$DATA/Data/Scripts@/Data/Scripts")
  else
    echo "warn: missing loose $DATA/Data/Scripts (skirmish AI will be inert)"
  fi
fi

python3 "$FP" "$OUT/assets.data" "${ARGS[@]}" --js-output="$OUT/assets.js" --export-name=Module
echo "packed -> $OUT/assets.{data,js}"
