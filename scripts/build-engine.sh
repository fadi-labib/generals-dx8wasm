#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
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
cd "$(dirname "$0")/.."

# Put the SDK on PATH if the caller has not sourced it (see scripts/emsdk-env.sh).
source scripts/emsdk-env.sh

BUILD_TYPE="${BUILD_TYPE:-Debug}"
# GX_ENGINE_DIR / GX_ENGINE_BUILD_DIR: build another engine checkout into its own tree (scripts/sync-upstream.sh).
ENGINE_DIR="${GX_ENGINE_DIR:-engine/GeneralsX}"
case "$BUILD_TYPE" in
  Debug) BD=build/wasm-engine ;;
  *)     BD="build/wasm-engine-$(echo "$BUILD_TYPE" | tr '[:upper:]' '[:lower:]')" ;;
esac
BD="${GX_ENGINE_BUILD_DIR:-$BD}"

# SANITIZE=1 builds the same engine with AddressSanitizer + UndefinedBehaviorSanitizer and
# Emscripten's runtime checks (ASSERTIONS=1, STACK_OVERFLOW_CHECK=2), in its own tree
# (<dir>-asan) so it never replaces a tree the harness or the deploy uses. It is a test build:
# several times slower and larger, never shipped. See docs/SANITIZERS.md.
SAN_ARGS=()
if [ "${SANITIZE:-0}" = "1" ]; then
  BD="$BD-asan"
  # ASan's shadow (1/8 of all memory) counts against wasm32's 4 GB cap, so the default 3.5 GB heap
  # no longer links ("initial memory too large"). 3 GB + shadow + static data fits.
  SAN_ARGS=(-DRTS_BUILD_OPTION_ASAN=ON -DRTS_BUILD_OPTION_UBSAN=ON -DGX_HEAP_MB="${GX_HEAP_MB:-3072}")
fi

# Materialise the Emscripten ports BEFORE any configure. Emscripten builds ports lazily, so on a
# fresh SDK the sysroot holds no zlib.h/libz.a at configure time and the engine's
# Core/Libraries/Source/Compression/CMakeLists.txt takes its find_package(ZLIB) else-branch,
# fetching a second zlib from GitHub. -sUSE_ZLIB=1 (cmake/emscripten.cmake) then links the port
# too, and wasm-ld dies on "duplicate symbol: inflate_copyright". A no-op (0.01s) once cached.
#
# Unconditional, not inside the guard below: ninja re-runs cmake by itself whenever a CMakeLists.txt
# changes, and that implicit reconfigure re-evaluates find_package(ZLIB) where no guard can see it.
embuilder build zlib freetype

# Keyed on build.ninja rather than CMakeCache.txt: a *failed* configure still leaves a cache behind
# (a glm FetchContent error, say, aborts long before Compression/CMakeLists.txt is even read), and
# keying on the cache made this skip straight to `cmake --build` against a never-generated tree.
# This deployment's strings (cmake/emscripten.cmake declares them with generic defaults, so the
# engine branch carries no one's domain): the main-menu credit line and the player name a lobby
# starts with before one is saved. Override per build with the same-named environment variables.
GX_WEB_CREDIT="${GX_WEB_CREDIT:-GeneralsX built for Web - generals.fadilabib.com}"
GX_WEB_DEFAULT_PLAYER="${GX_WEB_DEFAULT_PLAYER:-Commander}"
if [ ! -f "$BD/build.ninja" ]; then
  emcmake cmake -G Ninja -S "$ENGINE_DIR" -B "$BD" \
    -DCMAKE_BUILD_TYPE="$BUILD_TYPE" \
    -DDX8WASM_DIR="$PWD/../dx8wasm" \
    -DGX_WEB_CREDIT="$GX_WEB_CREDIT" -DGX_WEB_DEFAULT_PLAYER="$GX_WEB_DEFAULT_PLAYER" \
    -DRTS_BUILD_ZEROHOUR=ON -DRTS_BUILD_GENERALS=OFF ${SAN_ARGS[@]+"${SAN_ARGS[@]}"}
elif ! grep -qF "GX_WEB_CREDIT:STRING=$GX_WEB_CREDIT" "$BD/CMakeCache.txt" 2>/dev/null \
  || ! grep -qF "GX_WEB_DEFAULT_PLAYER:STRING=$GX_WEB_DEFAULT_PLAYER" "$BD/CMakeCache.txt" 2>/dev/null; then
  # An existing tree keeps its CACHED strings through ninja's own reconfigures, so a changed value
  # must be pushed into the cache explicitly -- a cheap reconfigure, only when they differ.
  echo "updating GX_WEB_CREDIT / GX_WEB_DEFAULT_PLAYER in $BD"
  emcmake cmake -S "$ENGINE_DIR" -B "$BD" -DGX_WEB_CREDIT="$GX_WEB_CREDIT" -DGX_WEB_DEFAULT_PLAYER="$GX_WEB_DEFAULT_PLAYER"
fi
echo "building $BUILD_TYPE in $BD"
cmake --build "$BD" --target "${1:?usage: build-engine.sh <target>}"

# The dataset's source-level build identity (docs/DATASET.md "Which build can play a replay back"):
# what this wasm was compiled from, comments and whitespace ignored, stamped next to it with its hash.
# Cheap (~2 s); a failure here never fails the build, it only leaves replay extraction without a stamp.
if [ "$1" = "z_generals" ] && [ -f "$BD/GeneralsMD/GeneralsXZH.wasm" ]; then
  node web-runtime/dataset/sim-identity.mjs "$BD" || echo "warning: could not write $BD/GeneralsMD/sim-identity.json"
fi
