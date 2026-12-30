#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Guardrails for the Generals web port. Fast checks always; the capture gates need a
# real GPU and a built engine, so they run only with CI_HEAVY=1 (locally or on a
# self-hosted runner). Hosted runners have no GPU and cannot build a 3.5 GB-heap wasm
# engine in a sensible time.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

echo "== engine submodule is clean =="
# A dirty engine tree means the artifact under test is not the committed source. Every
# rendering conclusion drawn from it is unreproducible -- this has already cost a
# session's worth of confusion with leftover debug instrumentation.
#
# The `cd engine/GeneralsX && git status` below is NOT sufficient on its own, and failed in the
# most this-project way possible: on a FRESH CLONE that directory exists but is EMPTY, so git finds
# no repo there, walks up, reports the PARENT repo's status -- and this gate printed "clean" while
# there was no engine in the tree at all. A check that passes without touching the thing it names,
# which is the exact failure docs/HARNESS-TRAPS.md opens with. Verified against a real fresh clone.
#
# `git submodule status` prefixes the sha: '-' not initialised, '+' checked out at a commit other
# than the one this tree records. Both defeat the guarantee this gate exists to give, so both fail.
sm=$(git submodule status -- engine/GeneralsX)
case "$sm" in
  -*) echo "  FAIL: engine/GeneralsX is not initialised -- there is no engine here to be clean."
      echo "        run: git submodule update --init --recursive"; exit 1;;
  +*) echo "  FAIL: engine/GeneralsX sits at a commit this tree does not record:"; echo "  $sm"
      echo "        commit the submodule pointer, or check the recorded commit back out"; exit 1;;
esac
dirty=$(cd engine/GeneralsX && git status --porcelain)
if [ -n "$dirty" ]; then
  echo "  FAIL: engine/GeneralsX has uncommitted changes:"; echo "$dirty"; exit 1
fi
echo "  clean"

echo "== commit author guardrail =="
# -20: a PR-sized push, not "check all history" -- deliberately a window, not a shortcut.
# Dependabot's own commits are the one other author allowed: its PRs (dependency bumps under
# tools/mcp-general and web-runtime) could never pass this gate otherwise, and 9 of them sat red the
# day the repository went public. People whose pull requests were reviewed are listed by name.
if git log --format='%an <%ae>' -20 | grep -v -e '^flaviomartil <' -e '^Flavio Wormstall Martil <' -e '+flaviomartil@users.noreply.github.com>$' -e '^Fadi Labib <github@fadilabib.com>$' -e '^dependabot\[bot\] <[0-9]*+dependabot\[bot\]@users.noreply.github.com>$' | grep -q .; then
  echo "  FAIL: unexpected commit author in the last 20 commits"; exit 1
fi
if git log --format='%B' -20 | grep -qi 'co-authored-by'; then
  echo "  FAIL: Co-Authored-By line in recent history"; exit 1
fi
echo "  ok"

echo "== SPDX headers =="
# .mjs/.js only: JSON has no comment syntax to carry a header. Enumerated with `git ls-files`
# rather than a bare `grep -r`, because the recursive walk also descended into GITIGNORED build
# output: running scripts/opfs-probe/run.mjs leaves emcc-generated probe.js/fsprobe.js under
# scripts/opfs-probe/build/, and this check then failed for the absence of a licence header on a
# file that is not ours and is not in the repo. Tracked files are exactly the set this rule is
# about, and it drops the node_modules special case for free.
missing=$(git ls-files -- scripts web web-runtime web-mp | grep -E '\.(mjs|js)$' |
  { xargs -r grep -L 'SPDX-License-Identifier' || true; })
[ -z "$missing" ] || { echo "  FAIL: missing SPDX header:"; echo "$missing"; exit 1; }
echo "  ok"

echo "== no hardcoded absolute paths =="
# Every harness must resolve paths from its own location. Fifteen of them once pinned an absolute
# home-directory path -- six in the CI_HEAVY list below -- and none could start on any other
# checkout: `cwd: ENG` spawned into a directory that existed on exactly one machine. Nothing else in
# this file catches that. The SPDX, author and submodule gates all pass straight over a wrong
# absolute path, and so does `node --check`; only EXECUTING the gate somewhere else reveals it, and
# these are the gates that get executed least. See docs/archive/RESULTS-2026-08-06-hardcoded-paths.md.
#
# The bracket in `[/]` is not decoration: it makes the pattern match a real home path while this
# line itself does NOT contain that literal substring, so the check does not flag its own source.
# Written the obvious way, it failed on first run pointing at itself. /Users is the macOS spelling.
# Same `git ls-files` reasoning as the SPDX check above: tracked files, not a walk into build output.
hardcoded=$(git ls-files -- scripts web web-runtime web-mp | grep -E '\.(mjs|js|sh)$' |
  { xargs -r grep -nE '/home[/]|/Users[/]' || true; })
[ -z "$hardcoded" ] || {
  echo "  FAIL: hardcoded absolute path -- resolve it from the module instead:"
  echo "        const ENG = join(dirname(fileURLToPath(import.meta.url)), '..')"
  echo "$hardcoded"; exit 1; }
echo "  ok"

echo "== harness dependencies =="
# web-runtime/node_modules/ is gitignored and this script has no install step, so on a fresh checkout
# the first Playwright gate below dies with ERR_MODULE_NOT_FOUND naming an innocent test file --
# three gates in, because cdp-input-test.mjs is the only fast gate on raw CDP rather than Playwright
# and passes with nothing installed. Fail here, with the command, rather than there with a stack
# trace. The browsers are a SECOND install: package.json's ^1.48.0 currently locks to 1.62.1, which
# wants a Chromium build an older ~/.cache/ms-playwright will not have. Playwright's own launch error
# is explicit about that half, so this only guards the package half.
if [ ! -d web-runtime/node_modules/playwright ]; then
  echo "  FAIL: harness dependencies not installed. Run:"
  echo "    (cd web-runtime && npm ci && npx playwright install chromium firefox)"
  exit 1
fi
echo "  ok"

echo "== unit suites (no browser, no engine) =="
node web-runtime/cdp-input-test.mjs

# The OPFS I/O worker against a stand-in SharedArrayBuffer: needs a browser but no engine and no
# game data, so it belongs in the fast list. It is the only automated cover for the second-tab
# exclusive-lock fallback, which the asset-dependent gate below cannot run on a hosted runner.
node web-runtime/opfs-worker-test.mjs

# The wizard's data model and its screens: a browser but no engine and no game data, so these
# belong in the fast list. They are what stops a copy change from quietly claiming offline play
# or a size saving that does not exist.
node web-runtime/byo-groups-test.mjs
node web-runtime/byo-manifest-test.mjs
node web-runtime/byo-probe-test.mjs
node web-runtime/byo-scan-test.mjs
# Firefox and Chromium without the native picker. The Firefox half needs `npx playwright install firefox`.
node web-runtime/byo-folder-input-test.mjs
node web-runtime/byo-ingest-test.mjs
node web-runtime/byo-handle-test.mjs
node web-runtime/byo-wizard-nav-test.mjs
node web-runtime/byo-wizard-steps-test.mjs
node web-runtime/byo-repair-test.mjs
node web-runtime/byo-manage-test.mjs
node web-runtime/byo-opfs-default-test.mjs

# The MP signaling/datagram transport end to end (WebRTC peer link + WebUDP Bind/Write/Read)
# against a page it serves itself out of web-mp/. Browser, but NO engine and NO game data, so it
# belongs in the fast list. It was ungated until 2026-08-06 and passing the whole time -- found by
# sweeping web-runtime/ for harnesses ci.sh never names, which docs/archive/RESULTS-2026-08-06-byo-wizard
# -and-findings.md §3c had listed as still-not-done.
node web-runtime/mp-test.mjs

# Issue #38 (two home networks) instrumentation: both sides' gxLobby.report() after a real
# invite-link connect -- connect time, verified-by, host-code agreement, and the getStats ICE
# path classification (direct vs relayed via TURN, candidate types only) plus the guarantee that
# the paste-ready report carries no IP, broker host or fingerprint. Local broker, loopback path,
# so it is engine-free and belongs in the fast list beside mp-test.
node web-runtime/mp-report-test.mjs

# Graphics-backend detection (web/gl-backend.js). Pure classifier plus its banner, so no engine and
# no game data. It warns a player to change a browser setting, which makes a FALSE POSITIVE the
# expensive failure: Mesa (AMD/Intel) drives ANGLE-over-OpenGL cheaply and must never be warned, or
# the hint becomes noise people learn to ignore. Asserted per vendor against renderer strings Chrome
# actually emitted -- docs/archive/RESULTS-2026-08-06-angle-backend.md.
node web-runtime/gl-backend-test.mjs

# One-command live-tab platform capture (web/platform-capture.js; OPEN-ITEMS section 0d). No
# engine and no game data, so it belongs in the fast list next to gl-backend-test: it pins the
# traps that made past DevTools snippets lie (fps as 1000/frame.client, boot spans included,
# tel.dropped or span-absence passing vacuously) and the GT-03 wiring for its own script tag.
node web-runtime/platform-capture-test.mjs

# Keyboard capture (web/game-keys.js). Browser but no engine: Ctrl+digit control groups must be
# preventDefaulted (Chrome's default is switch-to-tab-N, which throws the player out mid-match),
# text inputs must keep normal editing, propagation must never be stopped (SDL rides the same
# events), and the fullscreen button must wire navigator.keyboard.lock() to fullscreenchange.
# What it cannot decide -- a REAL windowed keystroke of Ctrl+1 -- is docs/MANUAL-TESTS.md T8.
node web-runtime/game-keys-test.mjs
# The game page's About panel: GPL source links for the served wasm, the EA non-affiliation line, the
# build stamp, and the tab title. Pure node, so it belongs in the fast list.
node web-runtime/about-panel-test.mjs
# Saves download / restore (web/save-backup.js): the zip is readable by other programs, and a damaged,
# foreign or hostile file is refused as a whole.
node web-runtime/save-backup-test.mjs
# Dataset R1 checker (web-runtime/dataset/check-dataset.mjs) on a synthetic match: replay parser
# round-trip, and every sabotage case must be rejected. Pure node; the real-engine run is
# dataset-r1-test.mjs in the CI_HEAVY list. docs/DATASET.md.
node web-runtime/dataset-check-test.mjs
# AI tournament: side-swapped pairs, winner attribution and scoring (docs/DATASET.md).
node web-runtime/dataset-tournament-test.mjs
# Dataset R5 local-archive pull (scripts/dataset-pull.sh) against a local rclone remote: month
# selection, verify-before-delete, dry-run, idempotence. Skips itself when rclone is missing.
node web-runtime/dataset-pull-test.mjs
# Release engine archive (scripts/release-archive.sh): fake gh on PATH, temp dist; replays need the exact
# build, so the engine files must reach the release + local archive and never any game data.
node web-runtime/release-archive-test.mjs   # also scripts/check-archive.sh (deploy precondition)
# Daily upstream sync (scripts/sync-upstream.sh, docs/UPSTREAM-SYNC.md): throwaway repos, fake gh.
scripts/sync-upstream-test.sh
# Opt-in gameplay dataset (R2-R4; docs/DATASET.md "Field collection", docs/PRIVACY.md). Engine-free:
#   worker-test      the relay Worker with an in-memory R2: exact key layout, write-once (a second
#                    POST of a match is 409 and changes no byte), every rejection, no IP handling;
#   unit-test        the replay anonymiser on synthetic replays (names, addresses, typed text,
#                    clock), refusing anything it cannot fully parse;
#   fuzz-test        seeded fuzz of the anonymiser + the relay's header check: generated and mutated
#                    command streams, every option value, cuts and junk at the end of the file;
#                    refused or fully anonymised, never a crash or a surviving canary;
#   relay-fuzz-test  seeded fuzz of the relay Worker: sidecar fields, replay bytes, the HTTP envelope,
#                    snapshot envelopes; never a 500, and everything stored reads back anonymised,
#                    schema-valid, with the sidecar's map equal to the replay's;
#   page-test        the real page against the real Worker run under Node: consent off -> 0
#                    requests (relay log + interception), toggle, session ID, upload, snapshots,
#                    retry, pagehide keepalive, withdrawal;
#   killswitch-test  a build without DATASET_RELAY_URL has none of it and sends nothing.
# The real-engine run (anonymised replay plays back with 0 CRC mismatches) is dataset-e2e-test.mjs
# in the CI_HEAVY list.
node relay/test/worker-test.mjs
node relay/test/relay-fuzz-test.mjs
# check-deployed (the owner's post-deploy check) run against local-relay: it must be able to pass.
node relay/test/check-deployed-test.mjs
node web-runtime/dataset-unit-test.mjs
node web-runtime/dataset-fuzz-test.mjs
node web-runtime/dataset-switches-test.mjs
node web-runtime/dataset-page-test.mjs
node web-runtime/dataset-killswitch-test.mjs

# web-mp/broker-test.mjs is a plain WebSocket/MQTT client against the standalone
# broker (web-mp/broker-server.mjs) -- no browser, no engine boot. Spawn the broker,
# run the round-trip, and make sure it's dead either way.
node web-mp/broker-server.mjs >/tmp/gx-ci-broker.log 2>&1 &
broker_pid=$!
trap 'kill "$broker_pid" 2>/dev/null || true' EXIT
sleep 1
node web-mp/broker-test.mjs
kill "$broker_pid" 2>/dev/null || true
trap - EXIT

echo "== MCP server unit suite (tools/mcp-general, no browser, no engine) =="
# The LLM General's MCP server (tools/mcp-general) had a full engine-free unit suite -- mock control
# channels over an in-memory MCP transport -- that no CI path ran, so a regression in the loss
# accounting, the report renderer or the snapshot diff could go green here. The *.wire.* and e2e.*
# tests boot the real game in headless Chrome with a GPU and a built engine, so they are excluded
# BY NAME rather than by some other property: a new wire test is kept out automatically.
# node_modules is gitignored; install from the lockfile when it is missing (a fresh clone, the
# hosted runner), never touching an existing local install.
if [ ! -d tools/mcp-general/node_modules ]; then
  npm ci --prefix tools/mcp-general --no-audit --no-fund
fi
mcp_tests=$(cd tools/mcp-general && ls test/*.test.mjs 2>/dev/null | grep -v -e wire -e e2e || true)
if [ -z "$mcp_tests" ]; then
  # Under `set -euo pipefail`, `ls | grep` with no matching line failing silently
  # (grep exits 1 when nothing matches) would otherwise make this assignment kill
  # the script with no explanation. Make the empty case explicit instead.
  echo "  FAIL: MCP unit suite -- no MCP unit tests found (test/*.test.mjs matched none after"
  echo "  excluding -e wire -e e2e); check tools/mcp-general/test/"
  exit 1
fi
if (cd tools/mcp-general && node --test $mcp_tests); then
  echo "  PASS: MCP unit suite ($(echo "$mcp_tests" | wc -l) files)"
else
  echo "  FAIL: MCP unit suite -- run: (cd tools/mcp-general && node --test \$(ls test/*.test.mjs | grep -v -e wire -e e2e))"
  exit 1
fi

# Secret scan of this repo's whole history (default gitleaks rules + .gitleaks.toml). GitHub CI
# always runs it (.github/workflows/ci.yml installs a pinned gitleaks); locally only if installed.
GITLEAKS=$(command -v gitleaks || { [ -x build/tools/gitleaks ] && echo build/tools/gitleaks; } || true)
if [ -n "$GITLEAKS" ]; then
  echo "== secret scan (gitleaks) =="
  "$GITLEAKS" git . --no-banner --redact -c .gitleaks.toml || { echo "FAIL: gitleaks found a possible secret"; exit 1; }
else
  echo "== secret scan skipped (no gitleaks; GitHub CI runs it) =="
fi

if [ "${CI_HEAVY:-0}" != "1" ]; then
  echo "ALL GREEN (fast checks; set CI_HEAVY=1 for the capture gates -- real GPU + Release"
  echo "engine build, run locally or on a self-hosted GPU runner, never on this hosted path)"
  exit 0
fi

echo "== engine build (Release) =="
BUILD_TYPE=Release scripts/build-engine.sh z_generals
# The artifact is build/wasm-engine-release/GeneralsMD/GeneralsXZH.js, not the tree root --
# see scripts/serve-game.mjs's GX_BUILD_DIR handling. The platform seam is generated by
# CMake, so "it compiled" is not evidence it shipped: grep the actual built JS.
grep -q gxTelemetry build/wasm-engine-release/GeneralsMD/*.js || {
  echo "  FAIL: telemetry seam missing from the shipped artifact"; exit 1; }

echo "== D3D8 ABI interop (DXVK header <-> dx8wasm backend) =="
# The one check that compiles a caller against DXVK's d3d8.h -- the header the engine uses -- and
# links dx8wasm's backend. It covers the pixel-shader slots that dx8wasm once declared out of order
# (CreatePixelShader trapped the merged engine at boot). Uses the DXVK headers the engine build above
# fetched; it was ungated until 2026-11, and its default header path had silently gone stale.
node scripts/m2-check.mjs

echo "== capture gates (real GPU) =="
export CAPGPU=1 GX_BUILD_DIR=build/wasm-engine-release

# The gates are not uniform about this. user-data-test, mp-mesh-n and replay-determinism each
# spawn their own serve-game.mjs; options-roundtrip and touch-gadget instead expect one to be
# ALREADY RUNNING on :8152, and nothing here ever started it. So the heavy path could only pass
# on a box where someone happened to be serving that port by hand -- which is exactly why it had
# never actually completed end to end. Start it here and take it down on the way out.
CI_SERVE_PIDS=""
trap 'for p in $CI_SERVE_PIDS; do kill "$p" 2>/dev/null || true; done' EXIT

# PORT is scoped to the server command on purpose: exporting it would override the per-gate
# defaults the self-contained harnesses rely on (user-data-test 8131, mp-mesh-n 8133).
# Polls for readiness rather than sleeping a guessed interval -- a fixed sleep is either flaky
# or slow, and it is the difference between a gate that fails honestly and one that fails
# because the server had not finished binding.
#
# A curl success alone does not prove *our* process answered: if something was already bound
# to the port (a leftover from an aborted run, or a second concurrent ci.sh), our
# `node scripts/serve-game.mjs` dies immediately with EADDRINUSE (its tryListen calls
# process.exit(1) with AUTO_PORT unset) while curl happily talks to the stale squatter. That
# would mean silently running the capture gates against whatever build the stale server
# happens to be serving -- possibly Debug, a stale GX_BUILD_DIR, or a pre-fix engine -- which is
# exactly the kind of silent invalidation this whole function exists to prevent. So the PID we
# spawned is checked FIRST on every poll, before curl: a squatter answers curl instantly, on the
# very first iteration, which would otherwise race ahead of our own child noticing EADDRINUSE and
# exiting (node needs a moment after fork to attempt the bind and error out). Checking the PID
# first means a dead child is caught even when curl would have looked like success.
serve_on() {
  local port="$1"
  PORT="$port" node scripts/serve-game.mjs >"/tmp/ci-serve-$port.$$.log" 2>&1 &
  local pid=$!
  CI_SERVE_PIDS="$CI_SERVE_PIDS $pid"
  # Give node a moment to attempt the bind and, on EADDRINUSE, exit -- measured at ~80ms on
  # this box. Without this, the very first poll below can catch the child mid-startup (still
  # alive) while curl already gets an instant reply from a squatter, and would wrongly declare
  # success one iteration before the child's own failure became observable.
  sleep 0.2
  local _
  for _ in $(seq 1 40); do
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "  FAIL: port $port already in use by another process; the heavy path refuses to" \
           "run against a server it did not start (our server, pid $pid, exited immediately --" \
           "see /tmp/ci-serve-$port.$$.log)"
      return 1
    fi
    if curl -sf -o /dev/null "http://127.0.0.1:$port/"; then return 0; fi
    sleep 0.25
  done
  echo "  FAIL: game server never came up on :$port"
  return 1
}

serve_on 8152
node web-runtime/options-roundtrip-test.mjs
node web-runtime/touch-gadget-test.mjs
node web-runtime/user-data-test.mjs
# The same data through the About panel's buttons: download in one browser profile, restore in another.
node web-runtime/save-backup-e2e-test.mjs
# coverage-dump is a per-scenario documentation regenerator, not a single-shot gate: MAP/EXTRA
# are read once at server startup, so its three scenarios need three separate servers. CI
# live-captures the cheapest one (menu, no -file) and lets the other two come from CACHE_FILE --
# which is not a loophole, because every cached entry is re-checked against the same
# assertScenarioSane() gate a live capture passes and carries a provenance note into the doc.
serve_on 8190
MENU_URL=http://127.0.0.1:8190/ SCENARIOS=menu node web-runtime/coverage-dump-test.mjs
# The deterministic in-game render check. Every other capture gate here renders over the ANIMATED
# shell map, so no two of its frames share a camera: a before/after attempt on 2026-08-07 differed
# in 86% of pixels purely from the panning camera, with both frames correct (GT-10). `-noshellmap`
# makes the menu static, and two runs of the same build then differ only in the FPS counter and the
# clock, which pixel-proof masks.
#
# WHAT THIS GATES, precisely: the RIG, not a golden image. A rendered frame contains EA artwork and
# this repo ships no game data, so a reference PNG can never be committed -- which means the
# before/after comparison itself is a documented MANUAL procedure (see pixel-proof.mjs's header),
# not something CI can run. What CI can prove is that the scene is still deterministic and still
# drives the partial-range upload path, and those two properties are exactly what make the manual
# procedure trustworthy when someone runs it. Without them it could go green over nothing.
EXTRA='-noshellmap' serve_on 8193
node scripts/cap-shot.mjs http://127.0.0.1:8193/ /tmp/ci-pixel-a.png 40000
node scripts/cap-shot.mjs http://127.0.0.1:8193/ /tmp/ci-pixel-b.png 40000
node web-runtime/pixel-proof.mjs /tmp/ci-pixel-a.png /tmp/ci-pixel-b.png /tmp/ci-pixel-a.otel.ndjson

# The performance regression gate, riding the capture above rather than paying for its own.
# Until this existed, the 2026-08-07 buffer fix -- frame.client 24.96 -> 5.43 ms -- had NOTHING
# guarding it: frame.client was asserted only for presence and count, and gl.buf_waste_ratio
# nowhere at all, so a change could put the frame back to 25 ms with every gate green (GT-23).
#
# It asserts the RATIO rather than a time on purpose. gl.buf_waste_ratio is bytes-uploaded over
# bytes-actually-locked: pure CPU-side accounting, independent of GPU, driver, ANGLE backend and
# machine load, so it carries a tight threshold without flaking. Fixed reads 1.00; whole-buffer
# respecification reads 28-128. Verified against a real pre-fix build, not a synthetic one.
node web-runtime/perf-guard.mjs /tmp/ci-pixel-a.otel.ndjson

node web-runtime/mp-mesh-n.mjs
# Multiplayer trust (docs/SECURITY-MP.md): a room member cannot speak as another player (spoofed
# srcIP), take another player's or the host's slot (wrong certificate, or the victim's fingerprint
# without its key), redirect traffic with a forged signaling 'meet', or pose as the host to an
# invite-link joiner. Each attack is paired with the honest action it imitates. Transport only, but
# it serves the game page through serve-game.mjs like mp-mesh-n, which needs a built engine.
node web-runtime/mp-trust-test.mjs
# Two pages on different builds would desync, and the engine cannot tell: the lobby must refuse and say
# "reload". Transport only.
node web-runtime/mp-version-test.mjs
# Static export + a broker YOU run: builds dist/ with BROKER_ONLY=1, serves it with NO COOP/COEP
# (the condition the COI service worker exists for), and asserts a rendezvous happened through
# that broker -- witnessed twice, by the mesh forming with public brokers removed and by the
# broker's own topic log. Self-contained: it starts its own broker and static server.
node web-runtime/static-broker-test.mjs
# The multiplayer bar as a player drives it (real clicks/typing on Host, Join, Copy invite): host
# code + invite URL on the clipboard, then joiners by invite link / room+code / key only / wrong
# code / empty box, with the visible status ("verified by ...", "NOT verified") as the oracle.
# Transport only (no engine boot); serves the game page through serve-game.mjs.
node web-runtime/mp-bar-e2e-test.mjs
# Deploy smoke of the static export: serves dist/ with NO COOP/COEP and checks the root redirect
# keeps the invite query, COI + SharedArrayBuffer, the wasm (200/magic/md5), the About build stamp
# and EA text, GitHub source links, and the BYO wizard. The main repo link is 404 while the repo
# is private, hence ALLOW_PRIVATE_SOURCE=1 (drop it once public). Run it read-only against a live
# site with SITE_URL=https://.../ instead.
ALLOW_PRIVATE_SOURCE=1 node web-runtime/site-smoke-test.mjs
# Lossy-but-open links: injects loss at the signaling layer and walks the whole recovery ladder
# (keepalive death -> ICE restart -> re-dial). Guards the fix that stopped a 30%-loss link from
# being torn down while it was still delivering traffic. Transport only, starts its own server.
node web-runtime/mp-loss-test.mjs
# D3: the lobby GUI chain into a live match, asserted (frame-counter reset + match-port traffic +
# lockstep spread), not eyeballed. Pinned to N=2 here because each extra player is another full
# engine instance and boot; run N=3 by hand for the mesh-shaped case.
N=2 node web-runtime/mp-lobby-n.mjs
# Backgrounded-tab behaviour: starves the engine loop (CDP CPU throttle) and asserts the timestep
# accumulator drops the lost time rather than paying it back, then churns focus/pointer events over
# the proxied path. Self-contained (starts its own server on the shrunk bundle). It canNOT test a
# genuinely hidden tab -- headless Chrome will not hide one; that half is MANUAL-TESTS.md T4.
node web-runtime/lifecycle-test.mjs
# Firefox: every other gate drives Chromium, so a Gecko-only regression would ship unseen. Boots
# the Release tree into a skirmish in Playwright Firefox and asserts COI/WebGL2/OffscreenCanvas,
# 30 Hz logic and a drawn frame. Needs `npx playwright install firefox` (see the prereq hint above).
node web-runtime/firefox-smoke-test.mjs
# Needs the built engine above: it drives a replay and asserts on the telemetry stream,
# including tel.dropped. Without it in this list the drop-count gate -- the thing that lets a
# "zero records of X" claim be honest -- was only ever run by hand.
node web-runtime/replay-determinism-test.mjs
# D2: the replay MENU driven into live playback (menu -> flyout -> select row -> LOAD REPLAY),
# oracle replay.crc_compared which is gated on isPlaybackMode() and so cannot be polluted by
# anything before the click. Runs AFTER the determinism gate ON PURPOSE: it reuses that gate's
# fingerprint-checked replay cache instead of paying its own ~150 s record boot.
node web-runtime/replay-menu-test.mjs
# Dataset R1 (docs/DATASET.md): one headless AI-vs-AI skirmish recorded with -aivsai, played back
# with -statedump, and checked: 0 CRC mismatches with the comparator proven to run, contiguous state
# coverage to the replay's last frame, both sides changing, commands one-for-one with the replay,
# the recorded outcome reached -- plus sabotage, including a real playback of a CRC-corrupted replay.
node web-runtime/dataset-r1-test.mjs
# --- three harnesses that were ungated until 2026-08-06 -------------------------------------
# All found by sweeping web-runtime/ for files ci.sh never names -- the sweep that
# docs/archive/RESULTS-2026-08-06-byo-wizard-and-findings.md §3c recorded as still not done. Each needs
# the engine built above but NO game data, so this is the cheapest place they can live.
#
# glloss-test was RED when found, and only because it read the context-lost glue from a hardcoded
# 'build/wasm-engine' while its server honoured GX_BUILD_DIR: pointed at a Release tree it read one
# build and drove another, and with only a Release tree present it died on ENOENT before its first
# assertion. Ungated, so nobody saw it. Exactly the shape byo-mount-test had.
node web-runtime/glloss-test.mjs
# Cursor hotspots reach SDL (the "cursor points ~15px off" defect, found live 2026-08-27):
# gx_decode_cur_frame must publish the .cur hotspot as surface properties, or the caller's
# default-0 anchors every cursor at its top-left pixel. Asserts the batched boot counters
# cursor.hotspot_nonzero/zero; self-serves the Debug tree on :8186.
node web-runtime/cursor-hotspot-test.mjs
# The touch gesture layer: real multi-touch in over CDP, spies on what reaches the canvas. Passing
# the whole time it was ungated. The engine consumes only mouse events, so this is the only cover
# for the translation every phone player depends on.
node web-runtime/touch-test.mjs
# WebRTC signaling over the LOCAL broker attached to serve-game (not the standalone one the fast
# list uses, and not the public brokers) -- the path a self-hosted deployment actually takes.
node web-runtime/broker-test.mjs

# On-demand OPFS archive reads. Needs the player's OWN game folder, which no CI runner has and
# which cannot be shipped, so this SKIPS loudly rather than failing when the assets are absent --
# a silent skip would let the gate rot unnoticed. Everything it covers that does NOT need assets
# is already gated above by dx8wasm's opfs_smoke (the protocol) and opfs-worker-test (the worker).
if [ -d "${GX_ASSET_SRC:-build/asset-work/shadow-sfxonly}" ]; then
  BYO=1 SKIRMISH_ONLY=1 GX_BUILD_DIR=build/wasm-engine-release node scripts/build-static.mjs >/dev/null
  node web-runtime/opfs-archive-test.mjs
else
  echo "  SKIP: opfs-archive-test (no game folder at ${GX_ASSET_SRC:-build/asset-work/shadow-sfxonly};" \
       "set GX_ASSET_SRC to run it)"
fi

# Audio decode, also ungated until 2026-08-06. Same deal as opfs-archive-test: it needs REAL game
# data, because the oracle is an AudioContext the engine only creates once it has booted far enough
# to play something. Without assets it fails as "no AudioContext in 120 s", which is a true
# statement about a game that never started rather than anything about audio -- so guard it and
# SKIP loudly. Unlike the others it also does NOT start its own server (it asserts one is already
# on :8153 and says so), which is the same defect options-roundtrip and touch-gadget have; serve_on
# is right here, so use it.
if [ -f build/wasm-engine/GeneralsMD/assets.js ]; then
  serve_on 8153
  node web-runtime/audio-decode-test.mjs
else
  echo "  SKIP: audio-decode-test (no packed assets at build/wasm-engine/GeneralsMD/assets.js;" \
       "run scripts/pack-assets.sh to enable it)"
fi

# NOT gated, deliberately -- both are named here so the next sweep does not rediscover them as gaps
# and so the reason survives outside somebody's memory:
#   * web-runtime/options-lod-test.mjs takes `<url> <LOD> [bootMs]` and drives a server someone else
#     is running. A parameterised investigation tool, not a self-contained gate; wiring it in would
#     mean inventing a scenario it was never written to defend.
#   * web-runtime/save-load-test.mjs is the D1 save/load UI round-trip: a real GPU, real assets, a
#     real match and ~8 minutes. Its cost is the whole reason it is a MANUAL-TESTS.md entry rather
#     than a gate. Both live in docs/MANUAL-TESTS.md under "Machine tests you can just run".

# The onboarding wizard's packaging (script load order, byo-assets.js shipped) and its boot-time
# verify/repair path against a real BYO dist/. Needs the engine built above and a BYO static
# export, so it belongs here rather than the fast list.
BYO=1 node scripts/build-static.mjs
node web-runtime/byo-packaging-test.mjs
node web-runtime/byo-boot-test.mjs
# Same prerequisites, and it was NOT in this list until 2026-08-06 -- which is how it sat red,
# unnoticed, from the moment on-demand OPFS reads became the default (2fbbfb0) until the
# whole-branch review. It covers the OPFS -> MEMFS copy that every non-isolated browser gets,
# plus the placeholder shape of the default path. An ungated test is a test that rots.
node web-runtime/byo-mount-test.mjs
# Provision the .wnd layouts the two resize gates below derive their click/oracle coordinates from.
# Both hard-fail without these (the menu-visibility pixel oracle is the whole point of the resize
# gate -- a skipped oracle would let ci print ALL GREEN with the picture unguarded), so extract them
# here rather than assume a manual step ran. WindowZH.big comes from the retail extract that
# pack-assets.sh / the BYO build already produce under build/asset-work.
if [ ! -f build/asset-work/wnd/MainMenu.wnd ] || [ ! -f build/asset-work/wnd-all/Window/Menus/QuitMenu.wnd ]; then
  BIG=build/asset-work/retail-extract/WindowZH.big
  if [ ! -f "$BIG" ]; then
    echo "  FAIL: $BIG missing -- run scripts/extract-retail-from-bundle.mjs (or pack-assets.sh) first"; exit 1
  fi
  python3 scripts/bigtool.py extract "$BIG" build/asset-work/wnd-all
  mkdir -p build/asset-work/wnd
  cp build/asset-work/wnd-all/Window/Menus/{MainMenu,QuitMenu,SkirmishGameOptionsMenu}.wnd build/asset-work/wnd/ 2>/dev/null || true
fi

# The render resolution follows the viewport (windowed resize AND fullscreen) with exactly one
# debounced UI rebuild per gesture, the main menu still visible afterwards (pixel oracle), and a
# running skirmish left untouched (no shell rebuild mid-match -- the 2026-08-28 "game resets on
# fullscreen" regression). Boots a menu page and a -file skirmish against the engine built above.
GX_BUILD_DIR=build/wasm-engine node web-runtime/resize-resolution-test.mjs
# The same regression's CONSEQUENCE, observable only here: a skirmish started through the menu
# (SOLO PLAY -> SKIRMISH -> START via CDP clicks, so m_initialFile is empty and showShellMap would
# not return early) must survive a resize with no second logic.frame rewind -- the signature of
# exitGame + the shell map reloading. The -file boot the gate above uses cannot show this.
GX_BUILD_DIR=build/wasm-engine node web-runtime/skirmish-resize-test.mjs
# OPEN-ITEMS §0o: ESC -> Options -> (resize) -> ESC must leave the match playable. Drives the sequence
# on a menu-started skirmish and reads the engine's input-hop counters and gui.*/logic.paused gauges
# after every step; scenario B (a browser resize while Options is open) used to leave the match
# paused, input disabled and no menu on screen -- every click dead.
GX_BUILD_DIR=build/wasm-engine node web-runtime/esc-options-input-test.mjs
# Problem report (web/problem-report.js): the About panel's "Report a problem" dialog and the
# something-went-wrong toast, the only capture path for launch-week failures (OPEN-ITEMS §0p) since
# nothing leaves the browser on its own. Asserts the report carries build/browser/GPU/gauges/verdicts/
# errors and NONE of the seeded player name, room key, host code, fingerprint, IP or file path; the
# prefilled GitHub URL stays under 8000 chars with every ring full; the toast rules (an error, a
# context loss, an abort, three "page but not SDL" in 60 s -- not one, not "mouse idle"); and, on the
# Release engine booted to the menu, that a click on the toast still reaches SDL and the window
# manager with the canvas keeping focus. Starts its own serve-game.mjs on :8501.
GX_BUILD_DIR=build/wasm-engine-release node web-runtime/problem-report-test.mjs
# OPEN-ITEMS §0p, R7: who consumed each left click. On the Release engine, a SOLO PLAY press must be
# attributed (input.click) to the shell gadget MainMenu.wnd:ButtonSinglePlayer, a terrain press in a
# menu-started skirmish to the world (input.click_world, same press number), and the ESC menu's Return
# to QuitMenu.wnd:ButtonReturn; the page ring (gxInputWatch) must mirror them and the watchdog's hop
# sums must match the console. Then presses blocked from SDL until the dead-input rule fires must hand
# exactly ONE scrubbed snapshot to a stub window.gxDataset (none after a single verdict), and broken
# snapshots / mislabelled clicks must be rejected. Starts its own serve-game.mjs on :8236.
GX_BUILD_DIR=build/wasm-engine-release node web-runtime/click-consumer-test.mjs
# OPEN-ITEMS §0p ("the cursor moves but clicks do nothing", not reproduced) and §0o: five skirmishes
# back to back in ONE page, menu -> SOLO PLAY -> SKIRMISH -> START -> play 60 s -> ESC -> EXIT -> YES
# -> score screen -> main menu, all through the GUI with CDP-native input. Fails on a logic.frame
# stall in any ticking phase, a menu transition past its deadline, any lost left press (page vs
# input.sdl_left_down vs input.wm_left_down, settled per round), a state-based [gxinput] watchdog
# verdict, a dirty gui.*/logic.paused state back at the menu, a crash or context loss, and on
# pathological growth round after round (heap high-water > 40 MB/round, renderer RSS > 150 MB/round,
# fps halved). ~9 min on the Release engine the export above selects. ROUNDS=30 for a long soak.
# What it caught on 2026-12-12: the v0.2.0 engine (a52b8e7c9) leaked ~213 MB of heap per skirmish
# (515 -> 3077 MB of the fixed 3584 MB over 12 rounds), a real per-match leak. The engine merged
# with upstream 7de069bf8 holds the heap flat (~380 MB) and passes.
node web-runtime/skirmish-soak-test.mjs
# Anonymous field data (on by default) end to end on the real engine (docs/DATASET.md "Field
# collection"): a DATASET_RELAY_URL build against the relay Worker run locally; collection on with no
# click; "Match replays" unticked -> a played skirmish sends no replay; ticked -> exactly one
# anonymised replay + sidecar (with the engine's match result) and 3 of 4 snapshots stored; the
# STORED replay plays back with 0 CRC mismatches (replay-determinism-test.mjs playback); a decided
# skirmish whose local outcome the engine reports as won; a build without the variable boots with
# no notice and no foreign request. Needs the .wnd layouts above.
node web-runtime/dataset-e2e-test.mjs
# Sanitizers (docs/SANITIZERS.md), opt-in on top of CI_HEAVY because the ASan build alone takes a
# long while: ASan + UBSan + Emscripten runtime checks on one AI-vs-AI match, and the stack check
# relinked onto the Release objects on another; any report in the page console fails.
if [ "${CI_SAN:-0}" = "1" ]; then bash scripts/sanitizer-gate.sh; fi
# The lobby's default player name on the web: a SAVED "emscripten" (the hostname the old fallback
# persisted for every existing player) is treated as unset and replaced by GX_WEB_DEFAULT_PLAYER,
# and leaving the lobby writes the replacement back. Read through Module.FS, not a screenshot.
GX_BUILD_DIR=build/wasm-engine node web-runtime/player-name-default-test.mjs
echo "ALL GREEN"
