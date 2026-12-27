#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Test of scripts/sync-upstream.sh with throwaway repositories and a stand-in for gh: no network, a few seconds.
set -euo pipefail
S="$(cd "$(dirname "$0")" && pwd)/sync-upstream.sh"
T="$(mktemp -d)"; trap 'rm -r -f "$T"' EXIT
export GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1
git config --global user.name t; git config --global user.email t@example.invalid; git config --global init.defaultBranch main; git config --global advice.detachedHead false
mkdir "$T/bin"
cat > "$T/bin/gh" <<'G'
#!/usr/bin/env bash
# state: $GH/pr and $GH/issue exist while one is open; every write is logged
echo "$1 $2" >> "$GH/log"
while [ $# -gt 0 ]; do case "$1" in --body-file) cp "$2" "$GH/body";; --title) echo "$2" > "$GH/title";; esac; K="${K:-} $1"; shift; done
case "$K" in " pr list"*) [ -f "$GH/pr" ] && echo 7;; " issue list"*) [ -f "$GH/issue" ] && echo 9;; " pr create"*) touch "$GH/pr";; " issue create"*) touch "$GH/issue";; " issue close"*) rm "$GH/issue";; esac; true
G
printf '#!/bin/sh\n' > "$T/bin/notify-send"; chmod +x "$T"/bin/*
export PATH="$T/bin:$PATH" GH="$T/gh"; mkdir "$GH"
git init -q "$T/up"; U() { git -C "$T/up" "$@"; }
upc() { printf '%s\n' "$2" > "$T/up/$1"; U add -A; U commit -q -m "$3"; }
upc a "one" "base"; upc b "one" "base b"
git clone -q --bare "$T/up" "$T/origin.git"; git clone -q "$T/origin.git" "$T/ours"; O() { git -C "$T/ours" "$@"; }
O checkout -q -b wasm-build; echo web > "$T/ours/web"; O add -A; O commit -q -m web; O push -q origin wasm-build
export GX_SYNC_ORIGIN="$T/origin.git" GX_SYNC_UPSTREAM="$T/up" GX_SYNC_REPO=x/y GX_SYNC_DIR="$T/work"
run() { : > "$GH/log"; "$S" > "$T/out" 2>&1 || { cat "$T/out"; echo "FAIL: script exited with an error"; exit 1; }; }
n=0; ok() { n=$((n+1)); if eval "$2"; then echo "ok $n - $1"; else echo "FAIL $n - $1"; cat "$T/out" "$GH/log"; exit 1; fi; }
has() { git -C "$T/origin.git" merge-base --is-ancestor "$(U rev-parse HEAD)" "$1" 2> /dev/null; }

run; ok "nothing new: nothing is opened" 'grep -q "up to date" "$T/out" && ! grep -qE "create|edit" "$GH/log"'
upc a "two" "change a (#12) for @someone"
run
ok "clean merge: pull request opened" 'grep -q "pr create" "$GH/log" && has sync/upstream'
ok "our own branch is not touched" '! has wasm-build'
ok "our files survive" 'git -C "$T/origin.git" show sync/upstream:web | grep -q web'
ok "the pull request says it is untested" 'grep -q "Not built or tested yet" "$GH/body"'
ok "commit titles sit in a code block" 'awk "/^\`\`\`/{c=!c} /#12/{if(!c) exit 1}" "$GH/body"'
run; ok "second run changes nothing" 'grep -q "already current" "$T/out" && ! grep -qE "create|edit" "$GH/log"'
O fetch -q; O checkout -q sync/upstream; echo fix > "$T/ours/fix"; O add -A; O commit -q -m "manual fix"; O push -q origin sync/upstream
upc b "two" "change b"; run
ok "newer upstream is added to the same pull request" 'grep -q "pr edit" "$GH/log" && has sync/upstream'
ok "work added to the pull request is kept" 'git -C "$T/origin.git" show sync/upstream:fix | grep -q fix'
mkdir -p "$T/up/.github/workflows"; upc .github/workflows/x.yml "on: push" "new workflow"; run
ok "changed workflow files are held back" 'grep -q "issue create" "$GH/log" && grep -q "workflows/x.yml" "$GH/body" && ! has sync/upstream'
GX_SYNC_WORKFLOWS_OK="$(U rev-parse HEAD)" run
ok "after reading them: pushed and the issue closed" 'has sync/upstream && [ ! -f "$GH/issue" ]'
O fetch -q; O checkout -q wasm-build; O merge -q --no-ff -m m origin/sync/upstream; O push -q origin wasm-build; rm "$GH/pr"
run; ok "after merging: up to date" 'grep -q "up to date" "$T/out"'
echo ours > "$T/ours/a"; O commit -q -am "our a"; O push -q origin wasm-build; upc a "three" "conflicting a"
before="$(git -C "$T/origin.git" rev-parse sync/upstream)"; run
ok "conflict: issue names the file and the commit" 'grep -q "issue create" "$GH/log" && grep -qx a "$GH/body" && grep -q "conflicting a" "$GH/body"'
ok "conflict: nothing is pushed" '[ "$before" = "$(git -C "$T/origin.git" rev-parse sync/upstream)" ] && ! grep -q "pr create" "$GH/log"'
run; ok "conflict again: the same issue is updated" 'grep -q "issue edit" "$GH/log" && ! grep -q "issue create" "$GH/log"'
O fetch -q "$T/up" main; O merge -q FETCH_HEAD > /dev/null 2>&1 || true; echo both > "$T/ours/a"; O commit -q -am resolved; O push -q origin wasm-build
run; ok "conflict resolved: the issue is closed" 'grep -q "issue close" "$GH/log" && [ ! -f "$GH/issue" ]'
upc c "new" "change c"; DRY_RUN=1 run; ok "dry run writes nothing" '! grep -qE "create|edit|close" "$GH/log" && ! has sync/upstream'
echo "sync-upstream-test: $n checks passed"
