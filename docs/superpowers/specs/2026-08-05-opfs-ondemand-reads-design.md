# On-demand OPFS archive reads — design

**Status:** approved 2026-08-05. Supersedes the "custom OPFS filesystem backend" idea that
`OPEN-ITEMS.md` §1c and `ASSET-SIZE.md` used to propose.

**Goal:** stop holding the game's `.big` archives in RAM. Today the whole set is resident for the
whole session — ~1.3 GiB for the shrunk bundle — which is the last structural reason a phone cannot
run this build. Reads should come from storage instead, at a cost the frame budget does not notice.

---

## 1. What the measurements already settled

Three facts constrain the design, each with a probe in the tree.

**The engine thread can use sync OPFS access handles.** It is a `DedicatedWorkerGlobalScope`
(`is_main_browser_thread=0`), handles open there, and reads through an open handle work *while the
thread is blocked inside wasm* — 32 MiB in 23.1 ms, **1385 MB/s**, bytes verified.
`scripts/opfs-probe/`.

**A `read()` syscall's handler does NOT run on that thread.** It runs on the **main browser thread**,
where `createSyncAccessHandle` does not exist. A device registered from the engine thread is invisible
to `open()`, because the legacy filesystem is JS-side with per-thread state; registered from the main
thread, the read handler reports `Window` and `sync OPFS handles reachable: NO`.
`scripts/opfs-probe/fsthread-probe.cpp`.

> This is why a **custom filesystem backend is not viable**, and why proxying cannot hide behind the
> FS layer either: the main thread is forbidden to block, so `Atomics.wait` is unavailable exactly
> where the handler runs. The interception has to sit one layer up, at the engine's own file layer,
> where the caller *is* the engine thread and blocking is legal.

**The exclusive lock is real, and survivable.** A second tab attempting a sync handle on the same
file gets `NoModificationAllowedError — Access Handles cannot be created if there is another open
Access Handle or Writable stream associated with the same file`; the lock frees when the first tab
closes. **But an async `getFile()` + `slice()` read of that same file succeeds while the lock is
held.** Since the I/O worker is a thread that can await, the second tab degrades in speed rather than
failing.

A fourth fact makes the whole thing cheap: `StdBIGFile::openFromArchive(file, name, offset, size)`
already extracts each asset with a **seek + ranged read** rather than slurping the archive, and the
engine's `LocalFile::read` is plain `fread`/`_read`. The access pattern we need to serve is the
pattern the engine already has.

---

## 2. Scope

**In:** the 22 `.big` archives `web/byo-assets.js` ingests (~99% of the bytes), on the **BYO** path
only, behind a flag, with the current in-RAM path as fallback.

**Out, deliberately:**
- Loose `Data/Scripts/*` — kilobytes; they stay in MEMFS.
- The bundled `assets.data` path — a later slice; it needs a one-time streaming import into OPFS
  before it can benefit, whereas BYO already has the files in OPFS *and* copies them into RAM, so
  this slice mostly deletes work.
- Saves, replays and options (`/gxuser`, IDBFS) — untouched. Nothing here changes persistence.
- Any read cache. 1385 MB/s is far above a frame's need; a cache would re-add the memory this feature
  exists to remove. Add one only if a measurement demands it.

---

## 3. Architecture

```
engine thread (worker)                    I/O worker                     OPFS
──────────────────────                    ──────────                     ────
StdBIGFile / LocalFile
  └─ OpfsFile::read()        SAB request   ┌──────────────────┐  sync handle.read()
       └─ dx8wasm_opfs_read ─────────────► │ waitAsync loop   │ ─────────────────►
            Atomics.wait  ◄──────────────  │ owns handles     │  or, if locked,
                             SAB reply     └──────────────────┘  getFile().slice()
```

**`web/opfs-io-worker.js`** *(new)*. Owns every handle. On start it opens one sync access handle per
registered archive; for any file whose lock is already held it records an **async fallback** instead,
then signals ready. It serves ranged reads in a loop driven by `Atomics.waitAsync`, so awaiting an
async read never blocks its own dispatch.

**`web/byo-assets.js`** *(changed)*. Stops `FS.writeFile`-ing archives into MEMFS. Instead it hands
the I/O worker the archive list (name → OPFS path → size) and registers the same names with the
engine-side reader, so path resolution is unchanged from the engine's point of view. Ingest, the
completion marker and the folder picker are untouched.

**dx8wasm: `dx8wasm_opfs_read(idx, offset, ptr, len)`** *(new platform API)*. Called on the engine
thread. Writes the request into the SAB, wakes the worker, blocks on `Atomics.wait` with a timeout,
then copies the bytes into `ptr`. This belongs in the SDK rather than the game because it is a
platform service, and it keeps the engine diff small — which matters, since the engine is a submodule
and every change there costs a rebuild and a push-order dance.

**engine: `OpfsFile : File`** *(small seam)*. `StdLocalFileSystem::openFile` returns one of these for
a registered path, implementing `read`, `seek` and `size` against the API above. `StdBIGFile` needs no
change at all — it only ever wanted a `File*`.

### Protocol

One `SharedArrayBuffer`: an `Int32Array` control header followed by a 4 MiB data window.

| slot | meaning |
|---|---|
| 0 | `state` — 0 idle, 1 request pending, 2 done, 3 error |
| 1 | `op` — 1 read (room for `size`/`close` later) |
| 2 | `idx` — archive index |
| 3, 4 | `offset`, `length` |
| 5 | `resultLen` — bytes actually written into the window |
| 6 | `err` — 0 none, 1 bad index, 2 out of range, 3 read failed |
| 7 | `epoch` — bumped by the worker on every reply; a stalled epoch identifies a dead worker |

Requests larger than the window are chunked by the caller, which also bounds the copy cost per
handshake. The engine thread's sequence is: fill slots → `Atomics.store(state, 1)` →
`Atomics.notify` → `Atomics.wait(state, 1, timeout)` → read `resultLen` → copy out → `state = 0`.

---

## 4. Failure handling

Every failure mode degrades toward "as slow or as fat as today", never toward a hang or a silent
corruption.

| failure | behaviour |
|---|---|
| sync handle blocked by another tab | I/O worker uses async `getFile()` + `slice()` for that file; run continues, slower |
| handle *and* async read both fail | that one archive falls back to the MEMFS copy (today's path) — costs memory, not the run |
| `Atomics.wait` timeout (5 s) | `opfs.read.timeout` counter, then a hard read error. **Not** a retry loop and not a silent stall: a wedged worker must be loud, because this project already lost a day to a quiet main-thread hang (the `.scb` stall) |
| I/O worker never signals ready | boot does not proceed on the OPFS path at all; `byo-assets.js` falls back wholesale to the current mount |
| `SharedArrayBuffer` unavailable (no COI) | feature disables itself; the page already cannot run pthreads in that state, so this is belt-and-braces |

---

## 5. Verification

The oracle must be the event, not a side effect — this project has now had six oracles lie, three of
them by *passing* (`HANDOVER-2026-08-05.md` §1).

`web-runtime/opfs-archive-test.mjs` (heavy list):

1. **Reads really went through OPFS** — assert `opfs.read.count > 0` and `opfs.read.bytes` in the
   hundreds of MiB. Booting successfully is *not* evidence; the MEMFS fallback would boot too.
2. **The game runs** — a real skirmish, asserted by the `logic.frame` gauge stepping backwards at
   match start and then advancing (the D1/D3 oracle), with zero page exceptions.
3. **Memory actually dropped** — `scripts/mem-peak.mjs` against the same scenario on both paths;
   expect the ~1.3 GiB resident archive buffer to be gone. Throttle: never benchmark this over
   plain localhost (`ASSET-SIZE.md`).
4. **A second tab still boots**, exercising the async fallback, with
   `opfs.read.fallback > 0` proving that is the path taken.
5. **Determinism gate green** — `web-runtime/replay-determinism-test.mjs`. Changing where bytes come
   from must not change what the simulation does.

New telemetry: counters `opfs.read.count`, `opfs.read.bytes`, `opfs.read.fallback`,
`opfs.read.timeout`, and a gauge `opfs.read.worst_ms`.

---

## 6. Risks

- **A new hang class.** A blocking read from the engine thread is new here. Mitigated by the timeout
  and by making a timeout loud, but it is the thing most likely to bite.
- **Engine submodule change**, so this is not page-side-only: ~8-minute rebuild, submodule pushed
  first, and the determinism gate re-records after any relink (normal, not a failure).
- **Two archive read paths** to keep green, doubling that test surface. The flag is what keeps this
  honest: both paths must pass the same gates.
- **iOS Safari untested.** It implements the API but has not been tried; the async fallback is the
  likely landing place if sync handles misbehave there.
