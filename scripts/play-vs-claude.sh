#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Play Zero Hour against Claude: you are USA in the browser, Claude Code commands China.
#   scripts/play-vs-claude.sh [easy|medium|hard] [extra claude options]
# Then open the printed address in ONE Chrome tab on this machine. Needs a built engine, packed
# assets and Claude Code; registers nothing. docs/PLAY-WITH-AN-LLM.md explains every part.
# Env: PORT (8100), MAP, GX_BUILD_DIR (build/wasm-engine-release), PLAY_PROMPT (replaces the prompt).
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
level=${1:-medium}; [ $# -gt 0 ] && shift
case "$level" in easy|medium|hard) ;; *) echo "usage: $0 [easy|medium|hard]" >&2; exit 2;; esac
command -v claude >/dev/null || { echo "Claude Code (claude) is not installed" >&2; exit 2; }
build=${GX_BUILD_DIR:-build/wasm-engine-release}; port=${PORT:-8100}
[ -f "$repo/$build/GeneralsMD/GeneralsXZH.wasm" ] || { echo "no engine in $build: run BUILD_TYPE=Release scripts/build-engine.sh z_generals" >&2; exit 2; }
[ -d "$repo/tools/mcp-general/node_modules" ] || npm ci --prefix "$repo/tools/mcp-general" --no-audit --no-fund

# An empty directory, so Claude does not load a project's files and settings into the match.
work=$(mktemp -d); trap 'rm -r "$work"' EXIT; cd "$work"
REPO="$repo" PORT="$port" LEVEL="$level" BUILD="$build" MAP="${MAP:-Maps\\Alpine Assault.map}" node -e '
const e = process.env;
require("fs").writeFileSync("mcp.json", JSON.stringify({ mcpServers: { generals: { command: "node",
  args: [e.REPO + "/tools/mcp-general/mcp-server.mjs"],
  env: { PORT: e.PORT, MAP: e.MAP, EXTRA: "-control -aidifficulty " + e.LEVEL, GX_BUILD_DIR: e.BUILD, OTEL_DISABLE: "1" } } } }));'
prompt=${PLAY_PROMPT:-"$(cat "$repo/tools/mcp-general/prompts/general-system.md")

You command the China army in a live skirmish through the generals tools, against a human player (USA). The human
opens the game page after you start; until then calls fail, so wait a few seconds and retry. Play the match to the
end without asking for permission between moves. Every few turns say in one line what you see and do. Stop when the
match field is no longer ongoing."}
echo "Open http://127.0.0.1:$port/ in one Chrome tab once Claude has started."
claude --mcp-config mcp.json --strict-mcp-config --allowedTools mcp__generals "$@" -- "$prompt"
