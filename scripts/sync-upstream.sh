#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Bring everything new from upstream (fbraz3/GeneralsX main) into our engine fork, as a pull request.
#
#   up to date          -> nothing to do (an old "needs help" issue is closed)
#   merges cleanly      -> merge commit on branch sync/upstream, pull request opened or updated
#   workflow files      -> .github changed upstream: held back until someone has read it (GX_SYNC_WORKFLOWS_OK),
#                          because a pushed workflow runs at once with access to our repository
#   conflicts           -> nothing is pushed; one issue lists the files that need a decision, updated every run
#
# It never merges into our branch by itself and never resolves a conflict by picking a side, so no upstream
# change can be dropped silently: a commit is either in our branch, in the open pull request, or in the issue.
# It never builds or runs the new code: nobody has read it yet, and this runs with the owner's logins.
# See docs/UPSTREAM-SYNC.md. Test: scripts/sync-upstream-test.sh.
set -euo pipefail

ORIGIN_URL="${GX_SYNC_ORIGIN:-https://github.com/fadi-labib/GeneralsX.git}"
UPSTREAM_URL="${GX_SYNC_UPSTREAM:-https://github.com/fbraz3/GeneralsX.git}"
REPO="${GX_SYNC_REPO:-fadi-labib/GeneralsX}"
BASE="${GX_SYNC_BASE:-wasm-build}"
UP="${GX_SYNC_UPSTREAM_BRANCH:-main}"
BRANCH=sync/upstream
DIR="${GX_SYNC_DIR:-$HOME/.local/share/gx-upstream-sync}"
WORKFLOWS_OK="${GX_SYNC_WORKFLOWS_OK:-}"   # upstream commit up to which the .github changes were read
DRY="${DRY_RUN:-0}"
ISSUE_TITLE="Upstream sync needs help"

say() { echo "sync-upstream: $*"; }
gh_do() { if [ "$DRY" = 1 ]; then say "dry run, not done: gh $1 $2"; else gh "$@"; fi; }
open_issue() { gh issue list -R "$REPO" --state open --search "in:title \"$ISSUE_TITLE\"" --json number,title -q ".[]|select(.title==\"$ISSUE_TITLE\")|.number" | head -1; }
open_pr() { gh pr list -R "$REPO" --state open --head "$BRANCH" --base "$BASE" --json number -q '.[].number' | head -1; }

mkdir -p "$DIR"
exec 9> "$DIR/lock"
flock -n 9 || { say "another run is active"; exit 0; }
SRC="$DIR/src"; TMP="$(mktemp -d)"; trap 'rm -r "$TMP"' EXIT
if [ ! -d "$SRC/.git" ]; then
  git clone -q --no-checkout "$ORIGIN_URL" "$SRC"
  git -C "$SRC" remote add upstream "$UPSTREAM_URL"
fi
cd "$SRC"
git config user.name "${GX_SYNC_NAME:-Fadi Labib}"
git config user.email "${GX_SYNC_EMAIL:-github@fadilabib.com}"
git config rerere.enabled true      # a decision made once in this checkout is offered again
git config merge.renameLimit 20000  # upstream moves many files at once
git fetch -q --prune origin
git fetch -q upstream "$UP"
UPREF="upstream/$UP"

if git merge-base --is-ancestor "$UPREF" "origin/$BASE"; then
  say "up to date: $BASE already contains $(git log -1 --format=%h "$UPREF")"
  n="$(open_issue)"; if [ -n "$n" ]; then gh_do issue close "$n" -R "$REPO" --comment "Resolved: \`$BASE\` contains all of upstream \`$UP\` again."; fi
  exit 0
fi

# Continue the sync branch while it holds anything we do not have yet, so work someone added to it is kept.
# Otherwise start from our branch. Either way the push is a plain fast-forward, never a forced one.
START="origin/$BASE"; pr="$(open_pr)"
if git rev-parse -q --verify "origin/$BRANCH" > /dev/null && ! git merge-base --is-ancestor "origin/$BRANCH" "origin/$BASE"; then START="origin/$BRANCH"; fi
git merge --abort 2> /dev/null || true
git checkout -q -f -B "$BRANCH" "$START"

merge_in() { # ref, message
  git merge-base --is-ancestor "$1" HEAD && return 0
  git merge -q --no-ff -m "$2" "$1" > "$TMP/merge" 2>&1 && return 0
  git diff --name-only --diff-filter=U > "$TMP/conflicts"
  git merge --abort
  [ -s "$TMP/conflicts" ] || { cat "$TMP/merge" >&2; say "merge failed without conflicts"; exit 1; }
  return 1
}
count="$(git rev-list --count --no-merges "origin/$BASE..$UPREF")"
# Commit titles go into a code block: outside one, "#123" and "@name" would ping people upstream.
git log --no-merges --format='%h %ad %s' --date=short "origin/$BASE..$UPREF" > "$TMP/log"
commits() { echo '```'; head -"$1" "$TMP/log" | sed 's/```/~~~/g'; [ "$count" -le "$1" ] || echo "... and $((count - $1)) more"; echo '```'; }

help_wanted() { # reason, heading, file with the list: report in the one issue, push nothing
  say "$count upstream commits waiting: $1"
  { echo "The daily sync stopped: $1. Nothing was changed or skipped; these commits wait."
    echo; echo "**Upstream:** \`$(git log -1 --format=%h "$UPREF")\`, **$count commits** not in \`$BASE\` yet."
    echo; echo "**$2**"; echo '```'; cat "$3"; echo '```'
    echo; echo "**Waiting commits:**"; commits 100; } > "$TMP/body"
  n="$(open_issue)"
  if [ -n "$n" ]; then gh_do issue edit "$n" -R "$REPO" --body-file "$TMP/body"; else gh_do issue create -R "$REPO" --title "$ISSUE_TITLE" --body-file "$TMP/body"; fi
  if [ "$DRY" = 1 ]; then cat "$TMP/body"; fi
  command -v notify-send > /dev/null && notify-send "GeneralsX upstream sync" "$count commits wait: $1" 2> /dev/null || true
  exit 0
}

if ! merge_in "origin/$BASE" "merge: $BASE into the upstream sync" || ! merge_in "$UPREF" "merge: upstream $UP ($count commits) into $BASE"; then
  help_wanted "merge conflicts in $(wc -l < "$TMP/conflicts") files" "Files that need a decision:" "$TMP/conflicts"
fi
git diff --name-only "$START" HEAD -- .github > "$TMP/workflows"
if [ -s "$TMP/workflows" ] && [ "$WORKFLOWS_OK" != "$(git rev-parse "$UPREF")" ]; then
  help_wanted "upstream changed files that GitHub runs by itself" "Read these changes, then run the job once with GX_SYNC_WORKFLOWS_OK=$(git rev-parse "$UPREF"):" "$TMP/workflows"
fi

if [ "$(git rev-parse HEAD)" = "$(git rev-parse -q --verify "origin/$BRANCH" || true)" ]; then if [ -n "$pr" ]; then say "pull request #$pr is already current"; exit 0; fi; fi
{ echo "All $count new upstream commits, merged without conflicts."
  echo; echo "- Upstream: \`$(git log -1 --format=%h "$UPREF")\`"
  echo "- Our own changes on top of upstream: $(git diff --shortstat "$UPREF" HEAD | sed 's/^ *//')"
  echo; echo "Not built or tested yet. Before merging: read the changes, then build this branch and run the full suite and the replay checks with it. Merge with a merge commit, never a squash, or the next sync sees every commit again."
  echo; commits 200
  echo; echo "🤖 Generated with [Claude Code](https://claude.com/claude-code)"; } > "$TMP/body"
title="Sync upstream: $count commits up to $(git log -1 --format=%h "$UPREF")"
if [ "$DRY" = 1 ]; then say "dry run, not pushed: $title"; cat "$TMP/body"; exit 0; fi
git push -q origin "$BRANCH"
if [ -n "$pr" ]; then gh pr edit "$pr" -R "$REPO" --title "$title" --body-file "$TMP/body"; else gh pr create -R "$REPO" --base "$BASE" --head "$BRANCH" --title "$title" --body-file "$TMP/body"; fi
n="$(open_issue)"; if [ -n "$n" ]; then gh issue close "$n" -R "$REPO" --comment "Resolved; see the open sync pull request."; fi
command -v notify-send > /dev/null && notify-send "GeneralsX upstream sync" "$title" 2> /dev/null || true
