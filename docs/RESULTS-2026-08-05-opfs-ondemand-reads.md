# Results — on-demand OPFS archive reads (2026-08-05)

Execution record for
[`plans/2026-08-05-opfs-ondemand-reads.md`](superpowers/plans/2026-08-05-opfs-ondemand-reads.md),
against the design in
[`specs/2026-08-05-opfs-ondemand-reads-design.md`](superpowers/specs/2026-08-05-opfs-ondemand-reads-design.md).
All six tasks done, both repos' CI green. Remaining work stays in
[`OPEN-ITEMS.md`](OPEN-ITEMS.md) — this file is the narrative.

**What it is:** with `?opfs=1`, the bring-your-own-assets path stops copying the player's `.big`
archives into MEMFS. An I/O worker holds the OPFS sync access handles; the engine thread blocks on a
control block in the wasm heap (already a `SharedArrayBuffer` under `-pthread`) while that worker
serves ranged reads. Nothing else moves: `/gxuser` (IDBFS saves/replays/options), the bundled
`assets.data` path and the loose `Data/Scripts` files are untouched.

## What shipped

| Task | Result | Commit |
|---|---|---|
| 1 | dx8wasm: control block + blocking ranged-read API, protocol unit-tested without threads | dx8wasm `90cd3fb` |
| 2 | `web/opfs-io-worker.js` + standalone worker gate (no engine, no assets) | `59db706` |
| 3 | engine: `OpfsFile : LocalFile`, hooked into `StdLocalFileSystem::openFile` | engine `6f5ef449f` |
| 3b | engine: buffer small reads; export `HEAPU8`/`wasmMemory` | engine `54db2f189` |
| 4 | `web/byo-assets.js` serves archives from OPFS instead of copying them | `0031827` |
| 5 | `web-runtime/opfs-archive-test.mjs` + CI wiring | `0031827` |
| — | dx8wasm: batch the read counters so they cannot flood the telemetry ring | dx8wasm `edb918f` |
| 6 | docs: OPEN-ITEMS §1c, ASSET-SIZE, DISTRIBUTION, README | `f3029b4` |

## The numbers

Retail archive set (1.11 GB, 14 archives), desktop Chrome, Release engine, boot to menu:

| | archive bytes resident in the wasm heap | browser-tree Pss |
|---|---|---|
| copy into MEMFS (previous behaviour) | 1133 MiB | 1892 MiB |
| on demand from OPFS (`?opfs=1`) | **0 MiB** | **807 MiB** |

**208.8 MiB** was actually served through OPFS to reach the menu, with the simulation stepping
(22 `logic.frame` samples) and zero page exceptions. A second tab boots on the async fallback
(`sync=0 async=14`) and reads correctly while the first tab holds every exclusive lock.

Flag off is unchanged: an Alpine Assault skirmish captured before and after the engine change is the
same running match at 60 FPS, and the determinism gate re-recorded green — **0 mismatches over 4273
logic frames**, contiguous telemetry `seq`, no `tel.dropped`.

## Five places the plan was wrong

The plan was written from reading the code. Every one of these needed the thing to actually run,
and each is now a comment at the site of the fix rather than only here.

**1. The unit test could not exist as specified.** It called for a host binary and
`scripts/check.sh` as the gate. dx8wasm has no host build at all (`CMakeLists.txt` hard-fails unless
`EMSCRIPTEN`), has no `runtime/test/CMakeLists.txt`, and `check.sh` never compiles anything. The test
became an Emscripten smoke in the existing headless harness. The load-bearing detail: the atomics
path is keyed on `__EMSCRIPTEN_PTHREADS__`, not `__EMSCRIPTEN__` — `memory.atomic.wait32` is only
valid against a *shared* memory, so keying on the latter would have made it un-compilable in exactly
the non-pthread target that runs the test.

**2. The worker's dispatch loop as sketched burns a core.** `Atomics.waitAsync(hdr, STATE, 0)`
returns `not-equal` immediately while the state is still 2 — it stays 2 from the moment the worker
replies until the engine thread resets it — so the loop finds no work and spins for that whole
window, and forever if the engine thread dies mid-read. It has to wait on the value it just
observed.

**3. `LocalFile` does not implement the text primitives in terms of `read()`/`seek()`.** The plan
asserted it did (and named `readChar` specifically). In this tree `readChar`, `readWideChar`,
`scanInt`, `scanReal`, `scanString` and `nextLine` all call `_read`/`fread` on the **private** C
handle. Inheriting them would have read from a descriptor that was never opened — an EOF that looks
exactly like an empty file. They are overridden against the lookahead buffer instead.
(`readEntireAndClose` and `convertToRAMFile` genuinely do go through `size()`/`read()`, so those are
inherited as the plan assumed.)

**4. Discovery, not reading, was the first blocker.** Two related mistakes: the hook belongs
*before* `fixFilenameFromWindowsPath` (that helper resolves against the filesystem the archive is
deliberately absent from, and returns an empty path), and the archives' **names** must still exist in
MEMFS, because `StdBIGFileSystem::loadBigFilesFromDirectory` *globs* `*.big` to find them. The first
full-stack run had 14 OPFS handles open cleanly, **zero reads**, and an engine that never reached the
simulation. Zero-byte placeholders fix it page-side, and cost nothing because the `open()` that
follows is intercepted before it touches them.

**5. Small reads must be buffered, and the counters must be batched.** The archive table is parsed
one byte at a time (`StdBIGFileSystem.cpp:591`, plus two 4-byte reads per entry) — hundreds of
thousands of reads across the retail set, each a cross-thread round trip. On the async fallback that
measured ~370 reads/s: a boot that never completes, presenting as a hang. Separately, one telemetry
record per read overran the 1024-entry ring, under-reporting 2201 reads as 845 and 208.8 MiB as
50.5 MiB — a flooded ring drops records and, by dx8wasm's own contract, invalidates *every* counter
in that window.

## How #5 was actually diagnosed, and the tool it left behind

A blocked engine thread never reaches `present()`, so it never flushes telemetry. The second tab was
therefore completely silent: no records, no frames, no errors — indistinguishable from a deadlock,
which is what it was first assumed to be.

The control block itself settled it. `window.__gxOpfs.addr` now publishes its address, so a harness
(or DevTools) can read the live header — `state, op, idx, offset, length, result, err, epoch`. Two
samples three seconds apart:

```
[1, 1, 8, 1700, 1, 1, 0, 62389]  ->  [1, 1, 8, 3049, 1, 1, 0, 63504]
 state=pending  idx=8  length=1  epoch +1115 in 3 s
```

Not stuck — serving ~370 one-byte reads per second. `length=1` named the caller, the creeping offset
named the phase, and the climbing epoch ruled out a dead worker. **The lesson generalises: when the
thing you are debugging can block the thread that reports, put a reporter outside it.** That is the
same shape as the `MAIN_THREAD_EM_ASM`/telemetry problem this project already knew about, arrived at
from the other direction.

## What the gates assert, and why they assert that

Three gates, deliberately layered so that the one which cannot run everywhere is not the only cover.

| Gate | Needs | Covers |
|---|---|---|
| dx8wasm `opfs_smoke` | nothing (a wasm smoke) | the protocol: window chunking, contiguity, short reads at EOF, bad index, block left idle after failure |
| `web-runtime/opfs-worker-test.mjs` | a browser | the worker: list, ranged read, full window, EOF, bad index, epoch advance, **and the second-tab exclusive-lock fallback** |
| `web-runtime/opfs-archive-test.mjs` | the player's own game folder | the whole stack, on real archives |

The load-bearing assertion is `opfs.read.count > 0` with `opfs.read.bytes` past a floor. **Booting
proves nothing here**: every failure path in this feature falls back to copying archives into MEMFS,
and that path boots identically, just fat. Both new gates were also checked in the other direction —
sabotage the offset in the C++ responder and the smoke fails; sabotage it in the worker and three
worker assertions fail — because a test that cannot fail is not evidence.

Two measurement traps worth stating plainly:

- **A wasm-heap size delta cannot show this win.** The engine links `-sINITIAL_MEMORY=3.5G` with
  `ALLOW_MEMORY_GROWTH=0`, so `wasmMemory.buffer.byteLength` reads 3584 MiB on both paths regardless
  of what is stored. What changes is how much of that fixed reservation is written to. The gate
  measures resident archive bytes in MEMFS (exact, in-page) and browser-tree Pss (the
  `scripts/mem-peak.mjs` technique). No throttling is involved, because this is resident memory, not
  a download — unlike the download-peak work, where localhost hides the result entirely.
- **The design doc's "hundreds of MiB" threshold assumed a full skirmish.** A menu boot reads
  ~50 MiB unbuffered / 208.8 MiB buffered, so the gate's floor is 20 MiB — still far past anything a
  stray probe read could produce, which is all a floor is for.

And two harness traps, both of which produce a *passing* run that proves nothing:

- **Two Playwright contexts are two storage partitions.** A "second tab" in a fresh context gets its
  own empty OPFS and acquires the sync handle happily. The exclusive-lock case must be two pages in
  **one** context — which is also why the full-stack gate uses a persistent profile.
- **A background tab throttles the engine loop.** The engine's frame loop runs on the *worker's*
  `requestAnimationFrame`, so tab 2 behind tab 1 reads and steps nothing — identical in the logs to
  a broken async fallback. `bringToFront()` is required, with tab 1 left open because it is what
  holds the lock.

## Also fixed on the way past

- **`ci.sh`'s SPDX check scanned gitignored build output.** The recursive walk descended into
  emcc-generated `probe.js`/`fsprobe.js` under `scripts/opfs-probe/build/` and failed for a missing
  licence header on a file that is not ours. It now enumerates tracked files with `git ls-files`,
  which also drops the `node_modules` special case. Pre-existing, but it only trips after someone
  runs the probe — so it would have surfaced as a mystery failure for the next person.
- **`HEAPU8` and `wasmMemory` were not exported.** The page must hand the worker the wasm memory
  object itself, and Emscripten attaches neither to `Module` unless asked. The symptom was
  `Cannot read properties of undefined (reading 'buffer')` inside `byo-assets.js` — followed by a
  clean boot on the fallback, which is the failure mode this whole feature is designed to have and
  therefore the one that hides itself.

## Deliberately not done

- **The bundled `assets.data` path.** It needs a one-time streaming import into OPFS before it can
  benefit, whereas BYO already had the files there. The default dev bundle still holds its archives
  in RAM, and `OPEN-ITEMS.md` §1c keeps that slice open.
- **No read cache.** 1385 MB/s measured; a cache would re-add the memory this removes. Add one only
  if a measurement demands it.
- **Not on by default**, and **never tried on a phone or on iOS Safari** — the Pss figure above is
  desktop Chrome. That is [`MANUAL-TESTS.md`](MANUAL-TESTS.md)'s territory.
