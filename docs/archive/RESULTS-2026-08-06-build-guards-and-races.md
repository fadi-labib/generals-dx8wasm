<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Results — 2026-08-06: three build guards that lied, and a race I caused

Continuation of [`RESULTS-2026-08-06-byo-wizard-and-findings.md`](RESULTS-2026-08-06-byo-wizard-and-findings.md)
§4, which diagnosed `wasm-ld: error: duplicate symbol: inflate_copyright` and fixed it in `8178e4b`
by priming the Emscripten ports cache before configuring.

Re-verifying that fix on the machine that first hit it turned up three more defects in
`scripts/build-engine.sh`, one self-inflicted race that looked exactly like a broken `git`, and one
warning that is still open. All four defects are the same mistake at different scales: **a decision
made from state that something else was still in the middle of creating.**

Fixed in `fe4037b`. The descriptions are kept because the *trap* is what is worth remembering.

---

## Finding 1 — with emsdk unsourced, the script failed with zero output

```bash
set -euo pipefail
command -v emcc >/dev/null 2>&1 || source "$HOME/emsdk/emsdk_env.sh" >/dev/null 2>&1
```

Three things compound here, and only together:

1. This checkout's SDK is the **sibling `../emsdk`**, not `~/emsdk`, so the `source` had nothing to
   read on this machine.
2. The `2>&1` ate `no such file or directory`.
3. `set -e` then aborted the script, because a failed `||` list *is* the whole command.

Result: **exit 1, not a single character of output** — indistinguishable from a build that ran and
did nothing. Reproduced directly:

```
$ env -i HOME=/nonexistent PATH=/usr/bin:/bin bash scripts/build-engine.sh z_generals
exit=1
```

It had never been noticed because an interactive login shell here already exports `EMSDK` and puts
`emcc` on `PATH`, so `command -v emcc` short-circuits before the broken half ever runs. It bites
only where nothing sourced the SDK first: CI, `sh -c`, an agent's non-interactive shell.

**Fix.** Probe `$EMSDK/emsdk_env.sh`, the sibling `../emsdk/emsdk_env.sh` and `~/emsdk` in turn,
then require `emcc`, `emcmake` *and* `embuilder` by name and say which one is missing:

```
error: emcc is not on PATH. Source the SDK first:
       source "${EMSDK:-<path-to>/emsdk}/emsdk_env.sh"
```

*The trap:* the probes now sit inside `if ...; then`, which is the form `set -e` exempts. Written
as `[ -f "$x" ] && source "$x"` inside the loop, the fix would have reintroduced the identical
silent-exit bug it was written to remove.

---

## Finding 2 — the port priming sat behind a guard that skips existing trees

`8178e4b` put `embuilder build zlib freetype` *inside* `if [ ! -f "$BD/CMakeCache.txt" ]`, so it ran
only on a tree's very first configure. That misses two live cases:

- a tree configured **before** the fix landed — which is every tree that had already hit the bug, so
  the fix did not reach the machines that needed it without an `rm -rf build/...` first;
- **ninja's own implicit reconfigure**, which re-runs `cmake` whenever a `CMakeLists.txt` changes and
  therefore re-evaluates `find_package(ZLIB)` somewhere no guard can see.

**Fix.** `embuilder` is 0.01s once warm, so it now runs unconditionally, ahead of both paths.

---

## Finding 3 — a *failed* configure counted as a configured tree

Observed live. A configure aborted at `cmake/emscripten.cmake:21` (glm, see Finding 4), which is
reached from `CMakeLists.txt:74` — long before `Core/Libraries/Source/Compression/CMakeLists.txt`
runs its `find_package(ZLIB)`. It still left a `CMakeCache.txt` behind:

```
$ grep -i "^ZLIB_INCLUDE_DIR\|^ZLIB_LIBRARY_RELEASE" build/wasm-engine-release/CMakeCache.txt
(nothing — the configure never got that far)
```

`[ ! -f "$BD/CMakeCache.txt" ]` reads that as "configured", skips `emcmake` entirely, and runs
`cmake --build` against a tree that was never generated.

**Fix.** Key the guard on **`build.ninja`**, which only exists after a configure that finished.

*The trap:* `CMakeCache.txt` is written *early* in a configure and survives its failure. It marks
"a configure started here", never "a configure succeeded here".

---

## Finding 4 — a `git` failure that was neither `git`, nor the network, nor the disk

Three identical failures, on two different machines, in the same minute:

```
Cloning into 'glm-src'...
fatal: could not open '.../_deps/glm-src/.git/objects/pack/tmp_pack_g35B22' for reading: No such file or directory
fatal: fetch-pack: invalid index-pack output
-- Had to git clone more than once: 3 times.
CMake Error: Failed to clone repository: 'https://github.com/g-truc/glm.git'
```

Everything the error implicates was fine: 171 GB free and 10% inodes; `git 2.43.0`; a full clone of
the same repo into the *same* `_deps` directory succeeded on the next attempt (75 MB `.git`, exit 0).

The cause is in CMake's generated clone step:

```cmake
execute_process(COMMAND ${CMAKE_COMMAND} -E rm -rf ".../_deps/glm-src")
# then: clone into glm-src, retrying up to 3 times
```

**Every configure deletes `glm-src` before cloning it.** Two builds were running against the one
tree — a background build I had left running, and one started by hand in a terminal. Each
configure's `rm -rf` deleted the other's half-written clone, so `index-pack` found its own
`tmp_pack_*` gone. Three retries, three deletions, then the fatal. The same collision explains a
`build/` directory that emptied itself mid-configure earlier the same hour.

*The trap:* this is self-inflicted and leaves no trace pointing at the real cause. The error names
`git`, a pack file and a missing path, so the instinct is to suspect the network, the disk or a
corrupt repo — and every one of those checks comes back clean, because nothing was ever wrong with
them. **Never run two builds against one `$BD`.** If a clone fails this way, check for a second
build before checking anything else.

---

## Still open — a libc++ signature mismatch in the link

Not a regression from any of the above; present in the green build.

```
wasm-ld: warning: function signature mismatch: _ZNSt3__223__libcpp_atomic_monitorEPVKv
>>> defined as (i32) -> i32 in libz_gameengine.a(FileSystem.cpp.o)
>>> defined as (i32) -> i64 in libc++-mt-legacyexcept.a(atomic.o)
```

`FileSystem.cpp.o` was compiled where `__cxx_contention_t` is 32-bit; the prebuilt libc++ says
64-bit. `wasm-ld` only warns, so the mismatch links and rides into `std::atomic` wait/notify.

Two obvious explanations were checked and **both are wrong**: `FileSystem.cpp` contains no atomics
and no OPFS code, and it *is* compiled with `-pthread`. So this needs real investigation. It is the
same species as the zlib bug — two versions of one thing in a single link — but nothing yet shows it
misbehaving at runtime.

---

## The half of the zlib bug the error message hid

Worth recording because a *clean* link here would have been worse than the error.

The vendored zlib is **1.1.4**, whose `Z_PREFIX` renames only the public API. Its internals stay
bare — `llvm-nm` on `liblibzlib.a` shows `D inflate_copyright`, `T inflate_fast`, `T inflate_blocks`
all unprefixed. Only `inflate_copyright` was reported, because archive extraction is lazy: freetype's
unprefixed `inflate*` calls pull the port's `inflate.c.o`, which references `inflate_table` — a
symbol 1.1.4 does not have — and *that* extracts the port's `inftrees.c.o`, colliding.

Relinking with `--error-limit=0` produced exactly one duplicate, which means the port's
`inffast.c.o` was **never extracted**: 1.1.4's `inflate_fast` was earlier on the command line and
already satisfied the reference. Modern `inflate()` would therefore have called 1.1.4's
`inflate_fast` — `(uInt, uInt, inflate_huft*, inflate_huft*, inflate_blocks_statef*, z_streamp)`
against the expected `(z_streamp, unsigned)`. The duplicate-symbol error was the lucky half.

---

## Verification

Release build, fresh tree, after `fe4037b`:

| Check | Failing tree | After |
|---|---|---|
| `ZLIB_INCLUDE_DIR` | `-NOTFOUND` | `…/sysroot/include` |
| `ZLIB_LIBRARY_RELEASE` | `-NOTFOUND` | `…/sysroot/lib/wasm32-emscripten/libz.a` |
| `liblibzlib.a` on the link line | present | **absent** |
| `libzlib` targets in the ninja graph | present | **0** |
| `_deps/zlib-1.1.4-src` | fetched | **never fetched** |
| ninja targets | 1308 | **1293** |

The delta of 15 is exactly the vendored zlib: the 14 `.c` files in `cmake/zlib.cmake` plus its
archive step. Links clean at `[1293/1293]`, `GeneralsXZH.wasm` 9.0 MB / **3,295,187 bytes gzipped**
(3.1 MB) — the figure `4d9f658` recorded for a good Release build, so the artifact is the right
shape and not merely a link that exited 0.

Running the script against the finished tree exercises both new paths: `embuilder` no-ops in 0.01s,
the `build.ninja` guard skips the configure, ninja finds nothing to do.

⚠️ **Not verified end to end:** the `build.ninja` guard itself. The behaviour it fixes was observed
directly (Finding 3), but proving the recovery means deliberately half-configuring a tree and
watching it re-run — a multi-minute `FetchContent` cycle that was not spent. The change is by
construction from the observation.

⚠️ **The Release wasm has not been run.** Everything above is link-time and configure-time evidence.
