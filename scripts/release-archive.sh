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
# engine-<game>-<engine>-<dx8wasm>.tar.gz. Refuses if the engine is incomplete or any game data is in <distDir>.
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
# Case-insensitive, and symlinks (also to directories) are followed or refused, so none can hide data.
bad=$(find -L "$dist" ! -type d \( -iname '*.big' -o -iname '*.data' -o -iname 'assets.js' -o -iname '*.rep' \) | sort)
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
  for (const k of ["game", "engine", "sdk"]) {
    if (typeof b[k] !== "string" || !/^[0-9a-f]{7,40}$/.test(b[k])) {
      console.error("release-archive: __gxBuild." + k + " is missing or not a 7-40 char hex hash: " + JSON.stringify(b[k]));
      process.exit(1);
    }
  }
  fs.writeFileSync(process.argv[2], JSON.stringify({ game: b.game, engine: b.engine, dx8wasm: b.sdk, date: b.date }, null, 2) + "\n");
' "$gmd/index.html" "$stage/build.json" || fail "could not extract build stamp"
name_of() { node -e 'const b=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log([b.game,b.engine,b.dx8wasm].join("-"))' "$1"; }
id=$(name_of "$stage/build.json")
case "$id" in *[!A-Za-z0-9._-]*|'') fail "unsafe build id '$id'";; esac
name="engine-$id.tar.gz"

for f in GeneralsXZH.js GeneralsXZH.wasm opfs-io-worker.js "$gmd"/*.worker.js "$gmd"/*.mjs; do
  f=$(basename "$f")
  [ ! -L "$gmd/$f" ] || fail "$gmd/$f is a symlink: engine files must be real files"
  if [ -f "$gmd/$f" ]; then cp "$gmd/$f" "$stage/$f"; fi
done
[ -f "$stage/opfs-io-worker.js" ] || fail "$gmd/opfs-io-worker.js is missing"

out="$stage/$name"
files=$(cd "$stage" && LC_ALL=C ls -1 | grep -v '^engine-.*\.tar\.gz$' || true)
tar_opts=(--owner=0 --group=0 --numeric-owner --mtime=@0)
# shellcheck disable=SC2086
(cd "$stage" && tar "${tar_opts[@]}" -cf - $files | gzip -n > "$name") || fail "tar failed"
size=$(wc -c < "$out" | tr -d ' ')

# A build is never overwritten: an archived file with different content stops the release.
arch=${GX_BUILD_ARCHIVE:-$HOME/gx-dataset/builds}
sha=$(sha256sum "$out" | cut -d' ' -f1)
[ ! -L "$arch/$name" ] || fail "$arch/$name is a symlink: refusing to write through it"
[ ! -L "$arch/$name.sha256" ] || fail "$arch/$name.sha256 is a symlink: refusing to write through it"
have=0
if [ -e "$arch/$name" ]; then
  have=1
  old=$(sha256sum "$arch/$name" | cut -d' ' -f1)
  [ "$old" = "$sha" ] || fail "$arch/$name already exists with different content (sha256 $old, new $sha); refusing to overwrite an archived build"
  if [ -e "$arch/$name.sha256" ]; then
    [ "$(cut -d' ' -f1 < "$arch/$name.sha256")" = "$sha" ] || fail "$arch/$name.sha256 does not match $name"
  fi
fi

gh release upload "$tag" "$out" --clobber || fail "gh release upload failed"
listed=$(gh release view "$tag" --json assets | node -e '
  const a = JSON.parse(require("fs").readFileSync(0, "utf8")).assets || [];
  const x = a.find((e) => e.name === process.argv[1]);
  console.log(x ? x.size : "");
' "$name")
[ -n "$listed" ] || fail "$name is not listed on release $tag after upload"
[ "$listed" = "$size" ] || fail "release $tag lists $name as $listed bytes, uploaded $size"

mkdir -p "$arch"
# A newly written archive always gets a fresh .sha256 (an orphan one from an earlier failed run
# must not survive next to it); an existing, verified archive only gets one if it lacks it.
if [ "$have" = 0 ]; then
  cp "$out" "$arch/"
  (cd "$arch" && sha256sum "$name" > "$name.sha256")
elif [ ! -e "$arch/$name.sha256" ]; then
  (cd "$arch" && sha256sum "$name" > "$name.sha256")
fi
echo "archived $name ($size bytes) on release $tag and in $arch"
