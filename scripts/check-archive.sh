#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Precondition for deploying a build that collects gameplay data (DATASET_RELAY_URL set): the
# engine build those replays need must already be in the owner's local archive, put there by
# scripts/release-archive.sh. Replays only re-simulate on the exact engine build that recorded them.
#
# Usage:  check-archive.sh <distDir>
#   <distDir>  the static build about to be deployed, e.g. dist
# Env:  GX_BUILD_ARCHIVE  local archive dir (default ~/gx-dataset/builds, as in release-archive.sh)
#
# Passes only if $GX_BUILD_ARCHIVE holds engine-<game>-<engine>-<dx8wasm>.tar.gz for the build
# stamp in <distDir>/GeneralsMD/index.html, its .sha256 matches it, and the GeneralsXZH.wasm inside
# it is byte-identical (sha256) to <distDir>/GeneralsMD/GeneralsXZH.wasm.
# Exit: 0 ok | 1 not archived or mismatch (message on stderr) | 2 usage.
set -euo pipefail

[ $# -eq 1 ] || { echo "usage: $0 <distDir>" >&2; exit 2; }
dist=$1
gmd="$dist/GeneralsMD"
fail() { echo "check-archive: $*" >&2; exit 1; }

[ -f "$gmd/index.html" ] || fail "$gmd/index.html is missing: cannot read the build stamp"
[ -f "$gmd/GeneralsXZH.wasm" ] || fail "$gmd/GeneralsXZH.wasm is missing"
id=$(node -e '
  const m = require("fs").readFileSync(process.argv[1], "utf8").match(/window\.__gxBuild=(\{[^<]*?\});/);
  if (!m) { console.error("check-archive: no window.__gxBuild in index.html"); process.exit(1); }
  const b = JSON.parse(m[1]);
  for (const k of ["game", "engine", "sdk"]) if (typeof b[k] !== "string" || !/^[0-9a-f]{7,40}$/.test(b[k])) {
    console.error("check-archive: __gxBuild." + k + " is missing or not a 7-40 char hex hash: " + JSON.stringify(b[k]));
    process.exit(1);
  }
  console.log([b.game, b.engine, b.sdk].join("-"));
' "$gmd/index.html") || exit 1
name="engine-$id.tar.gz"
arch=${GX_BUILD_ARCHIVE:-$HOME/gx-dataset/builds}
tgz="$arch/$name"

[ -f "$tgz" ] || fail "$tgz is missing: archive this build first (scripts/release-archive.sh <tag> $dist), then deploy"
[ -f "$tgz.sha256" ] || fail "$tgz.sha256 is missing: re-run scripts/release-archive.sh <tag> $dist"
want=$(cut -d' ' -f1 < "$tgz.sha256")
have=$(sha256sum "$tgz" | cut -d' ' -f1)
[ "$want" = "$have" ] || fail "$tgz does not match its .sha256 (recorded $want, file $have): the archive is damaged"

# The archive's members are written without a ./ prefix; accept either form.
member=$(tar -tzf "$tgz" | grep -x '\(\./\)\?GeneralsXZH\.wasm' | head -n1 || true)
[ -n "$member" ] || fail "$tgz holds no GeneralsXZH.wasm"
inner=$(tar -xzOf "$tgz" "$member" | sha256sum | cut -d' ' -f1)
local_wasm=$(sha256sum "$gmd/GeneralsXZH.wasm" | cut -d' ' -f1)
[ "$inner" = "$local_wasm" ] || fail "$tgz holds a different GeneralsXZH.wasm (sha256 $inner) than $gmd (sha256 $local_wasm): this dist is not the archived build; rebuild or archive it before deploying"
echo "archived: $name matches $gmd/GeneralsXZH.wasm ($local_wasm)"
