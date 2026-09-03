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
cd "$(dirname "$0")/.."

# Locate the SDK if the caller has not sourced it. The previous one-liner --
#   command -v emcc || source "$HOME/emsdk/emsdk_env.sh" >/dev/null 2>&1
# -- failed *silently*: this checkout's emsdk is the sibling ../emsdk, not ~/emsdk, so the source
# errored, the 2>&1 ate the message, and `set -e` then aborted the whole script on the failed ||
# list. Exit 1, zero output, indistinguishable from a build that did nothing. Try the likely
# locations, then insist -- loudly. `if ...; then` keeps the probes exempt from `set -e`.
if ! command -v emcc >/dev/null 2>&1; then
  for env_sh in "${EMSDK:-}/emsdk_env.sh" ../emsdk/emsdk_env.sh "$HOME/emsdk/emsdk_env.sh"; do
    if [ -f "$env_sh" ] && source "$env_sh" >/dev/null 2>&1; then break; fi
  done
fi
for tool in emcc emcmake embuilder; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "error: $tool is not on PATH. Source the SDK first:" >&2
    echo "       source \"\${EMSDK:-<path-to>/emsdk}/emsdk_env.sh\"" >&2
    exit 1
  fi
done

BUILD_TYPE="${BUILD_TYPE:-Debug}"
case "$BUILD_TYPE" in
  Debug) BD=build/wasm-engine ;;
  *)     BD="build/wasm-engine-$(echo "$BUILD_TYPE" | tr '[:upper:]' '[:lower:]')" ;;
esac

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
  emcmake cmake -G Ninja -S engine/GeneralsX -B "$BD" \
    -DCMAKE_BUILD_TYPE="$BUILD_TYPE" \
    -DDX8WASM_DIR="$PWD/../dx8wasm" \
    -DGX_WEB_CREDIT="$GX_WEB_CREDIT" -DGX_WEB_DEFAULT_PLAYER="$GX_WEB_DEFAULT_PLAYER" \
    -DRTS_BUILD_ZEROHOUR=ON -DRTS_BUILD_GENERALS=OFF
elif ! grep -qF "GX_WEB_CREDIT:STRING=$GX_WEB_CREDIT" "$BD/CMakeCache.txt" 2>/dev/null \
  || ! grep -qF "GX_WEB_DEFAULT_PLAYER:STRING=$GX_WEB_DEFAULT_PLAYER" "$BD/CMakeCache.txt" 2>/dev/null; then
  # An existing tree keeps its CACHED strings through ninja's own reconfigures, so a changed value
  # must be pushed into the cache explicitly -- a cheap reconfigure, only when they differ.
  echo "updating GX_WEB_CREDIT / GX_WEB_DEFAULT_PLAYER in $BD"
  emcmake cmake -S engine/GeneralsX -B "$BD" -DGX_WEB_CREDIT="$GX_WEB_CREDIT" -DGX_WEB_DEFAULT_PLAYER="$GX_WEB_DEFAULT_PLAYER"
fi
echo "building $BUILD_TYPE in $BD"
cmake --build "$BD" --target "${1:?usage: build-engine.sh <target>}"
