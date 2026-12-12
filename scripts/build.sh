#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Configure + build the bring-up harness against the dx8wasm SDK.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/emsdk-env.sh
cmake --preset emscripten
cmake --build build/emscripten
echo "built build/emscripten/bringup.js"
