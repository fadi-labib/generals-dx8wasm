#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Archive the engine files of a release, forever. Gameplay replays only re-simulate on the exact
# engine build that recorded them, so every release's engine files must outlive the live site:
# they are attached to the GitHub release AND copied to the owner's local archive. Never game data.
#
# Usage:  release-archive.sh <tag> <distDir>
#   <tag>      the GitHub release (must already exist: run `gh release create` first)
#   <distDir>  the static build, e.g. dist (engine files live in <distDir>/GeneralsMD/)
# Env:  GX_BUILD_ARCHIVE  local archive dir (default ~/gx-dataset/builds)
#
# Collects GeneralsXZH.js, GeneralsXZH.wasm, opfs-io-worker.js, any *.worker.js / *.mjs engine
# glue, and build.json (window.__gxBuild from index.html as {game, engine, dx8wasm, date}) into
# engine-<game>.tar.gz. Refuses if the engine is incomplete or any game data is in <distDir>.
# Exit: 0 ok | 1 failure (message on stderr) | 2 usage.
set -euo pipefail

[ $# -eq 2 ] || { echo "usage: $0 <tag> <distDir>" >&2; exit 2; }
tag=$1; dist=$2
gmd="$dist/GeneralsMD"
fail() { echo "release-archive: $*" >&2; exit 1; }

[ -d "$gmd" ] || fail "$gmd: no such directory"
for f in GeneralsXZH.js GeneralsXZH.wasm; do
  [ -f "$gmd/$f" ] || fail "$gmd/$f is missing: not archiving an incomplete engine"
done

# Never game data, anywhere under dist (checked before anything is built or uploaded).
bad=$(find "$dist" -type f \( -name '*.big' -o -name '*.data' -o -name 'assets.js' -o -name '*.rep' \) | sort)
[ -z "$bad" ] || fail "game data found under $dist, refusing to archive:"$'\n'"$bad"

stage=$(mktemp -d)
trap 'rm -r "$stage"' EXIT

# window.__gxBuild -> build.json, with the page's `sdk` key named `dx8wasm` in the archive.
[ -f "$gmd/index.html" ] || fail "$gmd/index.html is missing: cannot read the build stamp"
node -e '
  const fs = require("fs");
  const m = fs.readFileSync(process.argv[1], "utf8").match(/window\.__gxBuild=(\{[^<]*?\});/);
  if (!m) { console.error("release-archive: no window.__gxBuild in index.html"); process.exit(1); }
  const b = JSON.parse(m[1]);
  if (!b.game) { console.error("release-archive: __gxBuild has no game"); process.exit(1); }
  fs.writeFileSync(process.argv[2], JSON.stringify({ game: b.game, engine: b.engine, dx8wasm: b.sdk, date: b.date }, null, 2) + "\n");
' "$gmd/index.html" "$stage/build.json" || fail "could not extract build stamp"
game=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).game)' "$stage/build.json")
case "$game" in *[!A-Za-z0-9._-]*|'') fail "unsafe build id '$game'";; esac

for f in GeneralsXZH.js GeneralsXZH.wasm opfs-io-worker.js "$gmd"/*.worker.js "$gmd"/*.mjs; do
  f=$(basename "$f")
  [ -f "$gmd/$f" ] && cp "$gmd/$f" "$stage/$f"
done
[ -f "$stage/opfs-io-worker.js" ] || fail "$gmd/opfs-io-worker.js is missing"

out="$stage/engine-$game.tar.gz"
files=$(cd "$stage" && LC_ALL=C ls -1 | grep -v '^engine-.*\.tar\.gz$')
tar_opts=(--owner=0 --group=0 --numeric-owner --mtime=@0)
# shellcheck disable=SC2086
(cd "$stage" && tar "${tar_opts[@]}" -czf "engine-$game.tar.gz" $files) || fail "tar failed"
size=$(wc -c < "$out" | tr -d ' ')

gh release upload "$tag" "$out" --clobber || fail "gh release upload failed"
listed=$(gh release view "$tag" --json assets | node -e '
  const a = JSON.parse(require("fs").readFileSync(0, "utf8")).assets || [];
  const x = a.find((e) => e.name === process.argv[1]);
  console.log(x ? x.size : "");
' "engine-$game.tar.gz")
[ -n "$listed" ] || fail "engine-$game.tar.gz is not listed on release $tag after upload"
[ "$listed" = "$size" ] || fail "release $tag lists engine-$game.tar.gz as $listed bytes, uploaded $size"

arch=${GX_BUILD_ARCHIVE:-$HOME/gx-dataset/builds}
mkdir -p "$arch"
cp "$out" "$arch/"
(cd "$arch" && sha256sum "engine-$game.tar.gz" > "engine-$game.tar.gz.sha256")
echo "archived engine-$game.tar.gz ($size bytes) on release $tag and in $arch"
