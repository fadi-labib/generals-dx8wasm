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

# Minimal set to reach the menu; add more .big here for in-game (audio/maps/etc).
BIGS=(INIZH.big EnglishZH.big W3DEnglishZH.big WindowZH.big TexturesZH.big TerrainZH.big)
ARGS=()
for b in "${BIGS[@]}"; do
  [ -f "$DATA/$b" ] && ARGS+=(--preload "$DATA/$b@/$b") || echo "warn: missing $b"
done

python3 "$FP" "$OUT/assets.data" "${ARGS[@]}" --js-output="$OUT/assets.js" --export-name=Module
echo "packed -> $OUT/assets.{data,js}"
