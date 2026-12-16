#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Sanitizer gate (docs/SANITIZERS.md): builds the engine with ASan + UBSan + Emscripten runtime
# checks, and separately relinks the Release objects with the stack-overflow check, plays one
# AI-vs-AI match on each, and fails on any report in the page console:
#   ERROR: AddressSanitizer / LeakSanitizer   memory errors
#   runtime error:                            UBSan
#   Aborted( / stack overflow                 Emscripten runtime checks, STACK_OVERFLOW_CHECK=2
# Known and accepted: UBSan in Emscripten's own libc fdlibm (e_sqrt.c, e_sqrtf.c bit tricks), not
# our code. A match that does not finish is a failure too (an abort ends it early).
# Needs a real GPU (CAPGPU=1) and the game data, like the CI_HEAVY gates. Run by scripts/ci.sh with
# CI_HEAVY=1 CI_SAN=1, or alone: bash scripts/sanitizer-gate.sh   env: SAN_FRAMES (9000)
set -uo pipefail
cd "$(dirname "$0")/.."
FRAMES="${SAN_FRAMES:-9000}"
ALLOW='e_sqrt\.c|e_sqrtf\.c'
REPORT='ERROR: AddressSanitizer|ERROR: LeakSanitizer|runtime error:|Aborted\(|stack overflow'
fail=0

run_match() { # $1 label, $2 build dir
  local out="build/dataset/san-gate-$1"
  rm -r "$out" 2>/dev/null; mkdir -p "$out"
  echo "== sanitizer gate: $1 match ($FRAMES frames) on $2 =="
  if ! GX_SAVE_PAGE_LOG=1 GX_BUILD_DIR="$2" CAPGPU=1 N=1 MAX_FRAMES="$FRAMES" OUT="$out" \
      node web-runtime/dataset/generate-replays.mjs; then
    echo "  FAIL: the $1 match did not finish"; fail=1
  fi
  local log; log=$(ls "$out"/*.console.log 2>/dev/null | head -1)
  if [ -z "$log" ]; then echo "  FAIL: no page console log for $1"; fail=1; return; fi
  local hits; hits=$(grep -E "$REPORT" "$log" | grep -Ev "$ALLOW" || true)
  local allowed; allowed=$(grep -E "$REPORT" "$log" | grep -Ec "$ALLOW" || true)
  if [ -n "$hits" ]; then
    echo "  FAIL: $(printf '%s\n' "$hits" | wc -l) report line(s) in $log (first 20):"
    printf '%s\n' "$hits" | head -20 | sed 's/^/    /'
    fail=1
  else
    echo "  ok    no sanitizer reports ($allowed known fdlibm sqrt line(s) ignored; $(wc -l < "$log") console lines)"
  fi
}

# 1. ASan + UBSan + ASSERTIONS=1 + STACK_OVERFLOW_CHECK=2 (its own tree, 4 MB thread stacks).
SANITIZE=1 BUILD_TYPE=Release scripts/build-engine.sh z_generals > build/sanitizer-gate-build.log 2>&1 \
  || { echo "FAIL: sanitizer build (build/sanitizer-gate-build.log)"; tail -20 build/sanitizer-gate-build.log; exit 1; }
run_match asan build/wasm-engine-release-asan

# 2. The stack check on the real Release objects and 1 MB stacks (ASan's 4 MB stacks would hide a
#    Release-only overflow). Only a relink: see docs/SANITIZERS.md.
( cd build/wasm-engine-release && source ../../scripts/emsdk-env.sh >/dev/null && mkdir -p ../wasm-stackcheck/GeneralsMD \
  && ninja -t commands GeneralsMD/GeneralsXZH.js | tail -1 \
  | sed 's# -o GeneralsMD/GeneralsXZH.js# -sSTACK_OVERFLOW_CHECK=2 --profiling-funcs -o ../wasm-stackcheck/GeneralsMD/GeneralsXZH.js#' | bash ) \
  > build/sanitizer-gate-stackcheck.log 2>&1 || { echo "FAIL: stack-check relink (build/sanitizer-gate-stackcheck.log)"; exit 1; }
run_match stackcheck build/wasm-stackcheck

if [ "$fail" = 0 ]; then echo "PASS: sanitizer gate (ASan + UBSan + runtime checks, stack check on Release)"; else echo "FAIL: sanitizer gate"; exit 1; fi
