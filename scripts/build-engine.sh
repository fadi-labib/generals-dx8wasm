#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# Configure (once) + build a single engine target under Emscripten.
# Usage: scripts/build-engine.sh <cmake-target>
set -euo pipefail
command -v emcc >/dev/null 2>&1 || source "$HOME/emsdk/emsdk_env.sh" >/dev/null 2>&1
cd "$(dirname "$0")/.."
BD=build/wasm-engine
if [ ! -f "$BD/CMakeCache.txt" ]; then
  emcmake cmake -G Ninja -S engine/GeneralsX -B "$BD" \
    -DCMAKE_BUILD_TYPE=Debug \
    -DDX8WASM_DIR="$PWD/../dx8wasm" \
    -DRTS_BUILD_ZEROHOUR=ON -DRTS_BUILD_GENERALS=OFF
fi
cmake --build "$BD" --target "${1:?usage: build-engine.sh <target>}"
