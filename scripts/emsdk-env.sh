# SPDX-License-Identifier: GPL-3.0-or-later
# Sourced (not run) by the build scripts, from the repo root: put the Emscripten SDK on PATH.
#
# The old one-liner -- command -v emcc || source "$HOME/emsdk/emsdk_env.sh" >/dev/null 2>&1 --
# failed *silently*: this checkout's emsdk is the sibling ../emsdk, not ~/emsdk, so the source
# errored, the 2>&1 ate the message, and `set -e` aborted the script with exit 1 and no output.
# build-engine.sh was fixed for that first; build.sh and pack-assets.sh kept the one-liner, and
# CI_HEAVY's M2 step died exactly that way (2026-11-16) whenever emcc was not already on PATH.
# Try the likely locations, then insist -- loudly. `if ...; then` keeps the probes exempt from set -e.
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
