#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# R5 of the opt-in gameplay dataset: pull one calendar month of collected data from Cloudflare R2
# to a local archive, verify it, then delete exactly those objects from R2. docs/DATASET.md,
# "Local archive".
#
# Usage:  dataset-pull.sh --archive DIR [--month YYYY-MM] [--dry-run]
#   --archive DIR   archive root (or env GX_ARCHIVE_ROOT). No default; refuses to run without it.
#   --month YYYY-MM month to pull (default: the previous calendar month; the current or a future
#                   month is refused, since it is still being written).
#   --dry-run       list what would be pulled and deleted; writes and deletes nothing.
# Env:  GX_RCLONE_REMOTE (default gxr2)   rclone remote name, configured by the owner
#       GX_BUCKET        (default gx-gameplay-dataset)
#       GX_LOG           log file (default <archive>/logs/dataset-pull-YYYY-MM.log)
# The R2 API token lives only in the owner's rclone config, never in this repo.
#
# Exit codes: 0 ok (or nothing to do) | 1 unexpected error | 2 usage/config | 3 remote list or
#   pull failed | 4 verify failed (NOTHING deleted) | 5 delete failed | 6 manifest failed |
#   7 another run holds the lock.
#
# Remote layout (fixed by the relay):
#   v1/replays/<yyyy>/<mm>/<dd>/<buildShort>/<session>/<matchId>.rep.gz  and  .json
#   v1/snapshots/<yyyy>/<mm>/<dd>/<buildShort>/<session>/<unixms>.json
#   v1/errors/<yyyy>/<mm>/<dd>/<buildShort>/<session>/<unixms>.json
# Only objects under v1/replays/, v1/snapshots/ and v1/errors/ <yyyy>/<mm>/ are ever touched.
set -euo pipefail

REMOTE="${GX_RCLONE_REMOTE:-gxr2}"
BUCKET="${GX_BUCKET:-gx-gameplay-dataset}"
ARCHIVE="${GX_ARCHIVE_ROOT:-}"
MONTH=""
DRY=0

die() { echo "dataset-pull: $2" >&2; exit "$1"; }
usage() { sed -n '3,22p' "$0" | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    --archive) [ $# -ge 2 ] || die 2 "--archive needs a value"; ARCHIVE="$2"; shift 2 ;;
    --month)   [ $# -ge 2 ] || die 2 "--month needs a value"; MONTH="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die 2 "unknown argument: $1 (try --help)" ;;
  esac
done

command -v rclone >/dev/null || die 2 "rclone not found in PATH"
[ -n "$ARCHIVE" ] || die 2 "no archive root: pass --archive DIR or set GX_ARCHIVE_ROOT (there is no default)"
[[ "$REMOTE" =~ ^[A-Za-z0-9_-]+$ ]] || die 2 "bad remote name: $REMOTE"
[[ "$BUCKET" =~ ^[A-Za-z0-9._/-]+$ ]] || die 2 "bad bucket name: $BUCKET"
case "$ARCHIVE" in /*) ;; *) ARCHIVE="$PWD/$ARCHIVE" ;; esac
ARCHIVE="$(realpath -m "$ARCHIVE")"

# The archive must not live inside this repo (data would end up in git status / a commit).
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
case "$ARCHIVE/" in "$REPO"/*) die 2 "archive root $ARCHIVE is inside the repo $REPO" ;; esac

NOW_MONTH="$(date +%Y-%m)"
if [ -z "$MONTH" ]; then
  MONTH="$(date -d "$(date +%Y-%m-01) -1 month" +%Y-%m)"
fi
[[ "$MONTH" =~ ^[0-9]{4}-(0[1-9]|1[0-2])$ ]] || die 2 "bad month '$MONTH' (want YYYY-MM)"
[[ "$MONTH" < "$NOW_MONTH" ]] || die 2 "month $MONTH is the current or a future month; refusing"
YYYY="${MONTH%-*}"; MM="${MONTH#*-}"
PREFIXES=("v1/replays/$YYYY/$MM/" "v1/snapshots/$YYYY/$MM/" "v1/errors/$YYYY/$MM/")
SRC="$REMOTE:$BUCKET"

MANIFEST="$ARCHIVE/manifests/$MONTH.json"
if [ "$DRY" = 1 ]; then
  LOG=/dev/stderr
else
  mkdir -p "$ARCHIVE/logs" "$ARCHIVE/manifests"
  LOG="${GX_LOG:-$ARCHIVE/logs/dataset-pull-$MONTH.log}"
  exec 9>"$ARCHIVE/.dataset-pull.lock"
  flock -n 9 || die 7 "another dataset-pull holds the lock in $ARCHIVE"
fi
log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | { if [ "$LOG" = /dev/stderr ]; then cat >&2; else tee -a "$LOG" >&2; fi; }; }

WORK="$(mktemp -d)"
trap 'find "$WORK" -type f -delete 2>/dev/null; rmdir "$WORK" 2>/dev/null || true' EXIT
LIST="$WORK/remote.tsv"      # key<TAB>size
KEYS="$WORK/keys.txt"        # keys only, for --files-from-raw
FAILS="$WORK/failures.txt"; : >"$FAILS"
fail() { log "FAIL: $*"; printf '%s\n' "$*" >>"$FAILS"; }

# ---- 1. list the remote month ------------------------------------------------------------
log "month=$MONTH remote=$SRC archive=$ARCHIVE dry_run=$DRY"
: >"$LIST"
for p in "${PREFIXES[@]}"; do
  rc=0
  rclone lsf -R --files-only --format "ps" --separator $'\t' "$SRC/$p" >"$WORK/ls.part" 2>"$WORK/ls.err" || rc=$?
  if [ "$rc" = 3 ]; then : >"$WORK/ls.part"            # directory not found == nothing there
  elif [ "$rc" != 0 ]; then cat "$WORK/ls.err" >&2; die 3 "listing $SRC/$p failed (rclone exit $rc)"; fi
  # lsf with format "ps" prints path<TAB>size relative to the listed dir; re-root the key.
  awk -F'\t' -v p="$p" 'NF==2 {print p $1 "\t" $2}' "$WORK/ls.part" >>"$LIST"
done
# relay/check-deployed.mjs uploads one synthetic match per run under the all-zero session. Those are
# not games: never archive them. They stay on R2 (a few KB each) and are not counted below.
TEST_SEG="/$(printf '0%.0s' {1..32})/"
N_TEST="$(grep -cF "$TEST_SEG" "$LIST" || true)"
if [ "$N_TEST" != 0 ]; then
  grep -vF "$TEST_SEG" "$LIST" >"$WORK/real.tsv" || true
  mv "$WORK/real.tsv" "$LIST"
  log "skipping $N_TEST check-deployed test object(s) (all-zero session); left on the remote"
fi
LC_ALL=C sort -o "$LIST" "$LIST"
cut -f1 "$LIST" >"$KEYS"
N_REMOTE="$(wc -l <"$KEYS")"
B_REMOTE="$(awk -F'\t' '{s+=$2} END {print s+0}' "$LIST")"
log "remote objects=$N_REMOTE bytes=$B_REMOTE"

# Hard guard: every key must sit under this month's prefixes. Nothing else may ever be deleted.
if [ "$N_REMOTE" -gt 0 ]; then
  # Exact shape only: v1/<kind>/<yyyy>/<mm>/<dd>/<build>/<session>/<file>, every segment from a
  # safe alphabet (no '..', '/', '\\', whitespace or control chars), file = *.rep.gz or *.json.
  # Keys are written by our relay, but a key we would delete must never be trusted on shape alone.
  SEG='[A-Za-z0-9_-][A-Za-z0-9._-]*'
  bad="$(LC_ALL=C grep -v -E "^v1/(replays|snapshots|errors)/$YYYY/$MM/[0-3][0-9]/$SEG/$SEG/$SEG\.(rep\.gz|json)\$" "$KEYS" | head -3 || true)"
  if [ -z "$bad" ] && LC_ALL=C grep -q -E '(^|/)\.\.?(/|$)' "$KEYS"; then bad="dot segment"; fi
  [ -z "$bad" ] || die 1 "refusing: listed keys outside the month prefixes, e.g. $bad"
fi

if [ "$DRY" = 1 ]; then
  log "DRY RUN: would pull $N_REMOTE objects ($B_REMOTE bytes) into $ARCHIVE, verify, then delete them from $SRC"
  head -20 "$KEYS" | sed 's/^/  /' >&2
  [ "$N_REMOTE" -le 20 ] || echo "  ... ($((N_REMOTE-20)) more)" >&2
  exit 0
fi

# ---- 2. manifest writer (built from the LOCAL files, so re-runs and late arrivals stay right) --
write_manifest() { # $1 = status
  python3 -I - "$ARCHIVE" "$MONTH" "$1" "$FAILS" "$SRC" "$MANIFEST" <<'PY'
import json, os, sys, datetime, gzip, hashlib
archive, month, status, fails, src, out = sys.argv[1:7]
y, m = month.split("-")
kinds, sessions, matches, builds, odd = {}, set(), set(), set(), []
# Replay integrity: each .rep.gz must match the replayBytes/replaySha256 of its .json sidecar. The
# relay refuses a mismatched pair (since 2026-12-18), so a hit here means data stored before that,
# or damage after upload. Recorded, never a reason to stop: the copy itself is verified above.
integ = {"checked": 0, "mismatched": [], "unreadable": [], "no_sidecar": []}
def check_replay(p, rel):
    side = p[:-len(".rep.gz")] + ".json"
    if not os.path.exists(side):
        integ["no_sidecar"].append(rel); return
    try:
        sc = json.load(open(side))
        want_n, want_h = int(sc["replayBytes"]), str(sc["replaySha256"])
        h, n = hashlib.sha256(), 0
        with gzip.open(p, "rb") as f:
            while True:
                b = f.read(65536)
                if not b: break
                n += len(b)
                if n > want_n: break          # stop at the declared size: no zip bomb
                h.update(b)
    except Exception:
        integ["unreadable"].append(rel); return
    integ["checked"] += 1
    if n != want_n or h.hexdigest() != want_h:
        integ["mismatched"].append(rel)
for kind in ("replays", "snapshots", "errors"):
    k = {"objects": 0, "bytes": 0, "by_extension": {}}
    root = os.path.join(archive, "v1", kind, y, m)
    for dp, _, fns in os.walk(root):
        for fn in fns:
            if fn.endswith(".partial"):
                continue
            p = os.path.join(dp, fn)
            sz = os.path.getsize(p)
            rel = os.path.relpath(p, os.path.join(archive, "v1", kind, y, m)).split(os.sep)
            k["objects"] += 1; k["bytes"] += sz
            ext = ".rep.gz" if fn.endswith(".rep.gz") else os.path.splitext(fn)[1] or "(none)"
            e = k["by_extension"].setdefault(ext, {"objects": 0, "bytes": 0})
            e["objects"] += 1; e["bytes"] += sz
            if kind == "replays" and fn.endswith(".rep.gz"):
                check_replay(p, f"v1/{kind}/{y}/{m}/" + "/".join(rel))
            if len(rel) == 4:                      # dd/build/session/file
                _, build, session, _f = rel
                builds.add(build); sessions.add(f"{build}/{session}")
                if kind == "replays":
                    matches.add(fn[:-len(".rep.gz")] if fn.endswith(".rep.gz") else os.path.splitext(fn)[0])
            else:
                odd.append(f"v1/{kind}/{y}/{m}/" + "/".join(rel))
    kinds[kind] = k
failures = [l.rstrip("\n") for l in open(fails) if l.strip()]
doc = {
    "month": month, "status": status,
    "generated_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "source": src,
    "kinds": kinds,
    "total": {"objects": sum(k["objects"] for k in kinds.values()), "bytes": sum(k["bytes"] for k in kinds.values())},
    "sessions": len(sessions), "matches": len(matches),
    "builds": sorted(builds), "unexpected_paths": sorted(odd), "failures": failures,
    "replay_integrity": {k: (sorted(v) if isinstance(v, list) else v) for k, v in integ.items()},
}
tmp = out + ".tmp"
with open(tmp, "w") as f:
    json.dump(doc, f, indent=2, sort_keys=True); f.write("\n")
os.replace(tmp, out)
bad = len(integ["mismatched"]) + len(integ["unreadable"])
if bad:
    print(f"WARN: {bad} replay(s) do not match their sidecar's replayBytes/replaySha256; see replay_integrity in {out}", file=sys.stderr)
PY
}

# ---- 3. nothing remote: idempotent no-op -------------------------------------------------
if [ "$N_REMOTE" = 0 ]; then
  if [ -f "$MANIFEST" ]; then
    log "nothing left on the remote for $MONTH and a manifest exists: nothing to do"
  else
    write_manifest complete || die 6 "manifest write failed"
    log "nothing on the remote for $MONTH; wrote manifest from local data (if any): $MANIFEST"
  fi
  exit 0
fi

# ---- 4. pull exactly the listed objects --------------------------------------------------
mkdir -p "$ARCHIVE"
rc=0
rclone copy "$SRC" "$ARCHIVE" --files-from-raw "$KEYS" --no-traverse --transfers 8 \
  --log-level NOTICE 2>>"$LOG" || rc=$?
if [ "$rc" != 0 ]; then
  fail "rclone copy exited $rc"
  write_manifest pull_failed || true
  die 3 "pull failed (rclone exit $rc); nothing deleted. See $LOG"
fi

# ---- 5. verify: count, size, then hashes where both sides have them ------------------------
verify_ok=1
n_local=0; b_local=0
while IFS=$'\t' read -r key size; do
  f="$ARCHIVE/$key"
  if [ ! -f "$f" ]; then fail "missing locally: $key"; verify_ok=0; continue; fi
  n_local=$((n_local+1))
  ls_=$(stat -c %s "$f"); b_local=$((b_local+ls_))
  if [ "$ls_" != "$size" ]; then fail "size mismatch: $key remote=$size local=$ls_"; verify_ok=0; fi
done <"$LIST"
[ "$n_local" = "$N_REMOTE" ] || { fail "count mismatch: remote=$N_REMOTE local=$n_local"; verify_ok=0; }
[ "$b_local" = "$B_REMOTE" ] || { fail "byte total mismatch: remote=$B_REMOTE local=$b_local"; verify_ok=0; }
if [ "$verify_ok" = 1 ]; then
  rc=0
  rclone check "$SRC" "$ARCHIVE" --files-from-raw "$KEYS" --one-way \
    --combined "$WORK/check.txt" --log-level NOTICE 2>>"$LOG" || rc=$?
  if [ "$rc" != 0 ]; then
    verify_ok=0
    grep -v '^= ' "$WORK/check.txt" 2>/dev/null | while IFS= read -r l; do printf 'rclone check: %s\n' "$l" >>"$FAILS"; done || true
    [ -s "$FAILS" ] || fail "rclone check exited $rc"
  fi
fi
if [ "$verify_ok" != 1 ]; then
  write_manifest verify_failed || true
  die 4 "VERIFY FAILED; nothing was deleted from $SRC. Details: $MANIFEST and $LOG"
fi
log "verify ok: $n_local objects, $b_local bytes"

# ---- 6. delete exactly the verified objects from the remote ------------------------------------
rc=0
rclone delete "$SRC" --files-from-raw "$KEYS" --log-level NOTICE 2>>"$LOG" || rc=$?
if [ "$rc" != 0 ]; then
  fail "rclone delete exited $rc"
  write_manifest delete_failed || true
  die 5 "delete failed (rclone exit $rc); data is safe locally, re-run to retry. See $LOG"
fi
log "deleted $N_REMOTE objects from $SRC"

write_manifest complete || die 6 "manifest write failed (data pulled and remote deleted)"
log "done: $MANIFEST"
