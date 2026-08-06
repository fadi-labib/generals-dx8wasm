#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# Configure (once) + build a single engine target under Emscripten.
#
# Usage: scripts/build-engine.sh <cmake-target>
#        BUILD_TYPE=Release scripts/build-engine.sh z_generals
#
# BUILD_TYPE picks the CMake build type AND the build directory, so Debug and Release trees
# coexist instead of forcing a full reconfigure every time you switch:
#   Debug   (default) -> build/wasm-engine            <- what every harness/serve script uses
#   Release           -> build/wasm-engine-release
#
# This matters for distribution, not just for speed: a Debug wasm is roughly an order of
# magnitude larger than a Release one, and it is the single biggest lever on download size now
# that the BYO-assets flow has removed the multi-GB game data. Point the serve/static scripts at
# a Release tree with GX_BUILD_DIR (see scripts/serve-game.mjs).
set -euo pipefail
command -v emcc >/dev/null 2>&1 || source "$HOME/emsdk/emsdk_env.sh" >/dev/null 2>&1
cd "$(dirname "$0")/.."

BUILD_TYPE="${BUILD_TYPE:-Debug}"
case "$BUILD_TYPE" in
  Debug) BD=build/wasm-engine ;;
  *)     BD="build/wasm-engine-$(echo "$BUILD_TYPE" | tr '[:upper:]' '[:lower:]')" ;;
esac

if [ ! -f "$BD/CMakeCache.txt" ]; then
  # Materialise the Emscripten ports BEFORE configuring. Emscripten builds ports lazily, so on a
  # fresh SDK the sysroot holds no zlib.h/libz.a at configure time and the engine's
  # Core/Libraries/Source/Compression/CMakeLists.txt takes its find_package(ZLIB) else-branch,
  # fetching a second zlib from GitHub. -sUSE_ZLIB=1 (cmake/emscripten.cmake) then links the port
  # too, and wasm-ld dies on "duplicate symbol: inflate_copyright". A no-op once cached.
  embuilder build zlib freetype
  emcmake cmake -G Ninja -S engine/GeneralsX -B "$BD" \
    -DCMAKE_BUILD_TYPE="$BUILD_TYPE" \
    -DDX8WASM_DIR="$PWD/../dx8wasm" \
    -DRTS_BUILD_ZEROHOUR=ON -DRTS_BUILD_GENERALS=OFF
fi
echo "building $BUILD_TYPE in $BD"
cmake --build "$BD" --target "${1:?usage: build-engine.sh <target>}"
