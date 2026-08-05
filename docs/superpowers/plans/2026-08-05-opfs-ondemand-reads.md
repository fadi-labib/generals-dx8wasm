# On-demand OPFS archive reads — Implementation Plan (BYO slice)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve the game's `.big` archives from OPFS on demand instead of holding ~1.3 GiB of them in RAM for the whole session.

**Architecture:** The engine's archive reads are intercepted at the **engine file layer** (not the filesystem layer — see Global Constraints for why). An `OpfsFile` subclass of `LocalFile` calls a new dx8wasm platform API, which blocks the *engine thread* on `Atomics.wait` while a dedicated I/O worker — the only thread holding OPFS sync access handles — services a ranged read. The control block and data window live **inside the wasm heap**, which is already a `SharedArrayBuffer` under `-pthread`, so every thread reaches them by pointer.

**Tech Stack:** Emscripten (pthreads, `PROXY_TO_PTHREAD`), C++17, plain ES5-ish browser JS (no bundler), Playwright + CDP for harnesses, the existing dx8wasm telemetry ring.

## Global Constraints

- **Never** implement this as an Emscripten filesystem backend or a `FS.registerDevice` handler. Measured: a `read()` syscall's JS handler runs on the **main browser thread**, where `createSyncAccessHandle` does not exist and blocking is forbidden (`scripts/opfs-probe/fsthread-probe.cpp`). The engine thread is the only place that may block.
- Spec: `docs/superpowers/specs/2026-08-05-opfs-ondemand-reads-design.md`. Read it before Task 1.
- Scope is the **BYO path, archives only**, behind a flag, with the existing MEMFS copy as fallback. Do not touch `/gxuser` (IDBFS saves/replays/options) or the `assets.data` preload path.
- **No read cache.** 1385 MB/s measured; a cache would re-add the memory this removes.
- Every failure degrades to "as slow or as fat as today", never to a hang. A blocked read has a **5000 ms** timeout and then fails loudly.
- Commit author: `Fadi Labib <github@fadilabib.com>`. Never add an AI co-author line.
- `env -u GH_TOKEN` for git remote operations. Push the **engine submodule before** the game repo.
- An engine rebuild is ~8 minutes (`scripts/build-engine.sh z_generals`) and **breaks the bundle hardlink** — re-`ln -f` the `.js`/`.wasm` into `build/shrunk-audio-only` afterwards.
- Oracles must be things the wrong state cannot produce. "It booted" is not evidence here: the MEMFS fallback boots too. Assert `opfs.read.count > 0`.

**Protocol constants (used verbatim by Tasks 1, 2, 3):**

| slot (Int32) | name | meaning |
|---|---|---|
| 0 | `STATE` | 0 idle, 1 request pending, 2 done, 3 error |
| 1 | `OP` | 1 = read, 2 = list |
| 2 | `IDX` | archive index |
| 3 | `OFFSET` | byte offset within the archive |
| 4 | `LENGTH` | bytes requested |
| 5 | `RESULT` | bytes actually written to the window |
| 6 | `ERR` | 0 none, 1 bad index, 2 out of range, 3 read failed |
| 7 | `EPOCH` | incremented by the worker on every reply |

`GX_OPFS_HDR_INTS = 8`, `GX_OPFS_WINDOW = 4 * 1024 * 1024`, `GX_OPFS_TIMEOUT_MS = 5000`.

---

### Task 1: dx8wasm — control block and the blocking read API

**Files:**
- Create: `runtime/include/dx8wasm/opfs.h`
- Create: `runtime/platform/opfs_bridge.cpp`
- Modify: `CMakeLists.txt` (add `runtime/platform/opfs_bridge.cpp` to the runtime sources list, alongside `runtime/platform/platform_sdl3.cpp`)
- Test: `runtime/test/opfs_protocol_test.cpp`
- Modify: `runtime/test/CMakeLists.txt` (register the new test the same way the existing smoke tests are registered)

**Interfaces:**
- Consumes: `dx8wasm_tel_counter(const char* name, uint32_t delta)` from `runtime/include/dx8wasm/telemetry.h`.
- Produces:
  ```c
  // runtime/include/dx8wasm/opfs.h
  #ifdef __cplusplus
  extern "C" {
  #endif
  // Address of the shared control block, for the page to hand to the I/O worker. 0 until init.
  uintptr_t dx8wasm_opfs_control_addr(void);
  int  dx8wasm_opfs_init(void);            // allocate the block; 1 on success, 0 if already done
  int  dx8wasm_opfs_ready(void);           // 1 once the worker has answered a list request
  int  dx8wasm_opfs_count(void);           // number of registered archives, or 0
  int  dx8wasm_opfs_index_of(const char* name);   // -1 if not registered
  int  dx8wasm_opfs_size_of(int idx);             // archive size in bytes, -1 if bad index
  // Ranged read. Returns bytes read, or -1 on error/timeout. Chunks internally to the window size.
  int  dx8wasm_opfs_read(int idx, uint32_t offset, void* dst, uint32_t len);
  #ifdef __cplusplus
  }
  #endif
  ```

- [x] **Step 1: Write the failing test**

The protocol is the risky part, so test it without threads: a fake responder fills the reply in place, exactly as the worker would.

```cpp
// runtime/test/opfs_protocol_test.cpp
#include "dx8wasm/opfs.h"
#include "../platform/opfs_internal.h"     // GxOpfsBlock, gx_opfs_encode_request, gx_opfs_window
#include <cassert>
#include <cstring>
#include <cstdio>

// Stand-in for the I/O worker: sees a pending request, serves it from a synthetic archive
// (byte i == i & 0xff), and marks it done. No threads, so no Atomics needed here.
static void fakeWorker(GxOpfsBlock* b) {
  if (b->hdr[GX_OPFS_STATE] != 1) return;
  if (b->hdr[GX_OPFS_OP] == 2) {                       // list
    b->hdr[GX_OPFS_RESULT] = gx_opfs_encode_list(b, "INIZH.big", 1000, "W3DZH.big", 2000);
  } else {                                             // read
    uint32_t off = (uint32_t)b->hdr[GX_OPFS_OFFSET];
    uint32_t len = (uint32_t)b->hdr[GX_OPFS_LENGTH];
    unsigned char* w = gx_opfs_window(b);
    for (uint32_t i = 0; i < len; i++) w[i] = (unsigned char)((off + i) & 0xff);
    b->hdr[GX_OPFS_RESULT] = (int32_t)len;
  }
  b->hdr[GX_OPFS_EPOCH]++;
  b->hdr[GX_OPFS_STATE] = 2;
}

int main() {
  assert(dx8wasm_opfs_init() == 1);
  GxOpfsBlock* b = gx_opfs_block();
  assert(b != nullptr);
  gx_opfs_set_test_responder(fakeWorker);   // used instead of Atomics.wait in host builds

  // list
  assert(dx8wasm_opfs_ready() == 1);
  assert(dx8wasm_opfs_count() == 2);
  assert(dx8wasm_opfs_index_of("W3DZH.big") == 1);
  assert(dx8wasm_opfs_index_of("nope.big") == -1);
  assert(dx8wasm_opfs_size_of(1) == 2000);

  // a read smaller than the window
  unsigned char buf[300];
  assert(dx8wasm_opfs_read(0, 7, buf, sizeof(buf)) == (int)sizeof(buf));
  for (size_t i = 0; i < sizeof(buf); i++) assert(buf[i] == (unsigned char)((7 + i) & 0xff));

  // a read LARGER than the window must be chunked and still be contiguous
  static unsigned char big[GX_OPFS_WINDOW + 1024];
  int n = dx8wasm_opfs_read(0, 0, big, sizeof(big));
  assert(n == (int)sizeof(big));
  for (size_t i = 0; i < sizeof(big); i++) assert(big[i] == (unsigned char)(i & 0xff));

  // a bad index must fail, not crash
  assert(dx8wasm_opfs_read(99, 0, buf, 16) == -1);
  printf("opfs_protocol_test: PASS\n");
  return 0;
}
```

- [x] **Step 2: Run it and confirm it fails**

```bash
cd /home/fla/projects/personal/dx8wasm && bash scripts/check.sh 2>&1 | tail -20
```
Expected: a compile failure — `dx8wasm/opfs.h` does not exist.

- [x] **Step 3: Implement the header, the block and the read loop**

`runtime/platform/opfs_internal.h` holds what the test needs to see; `opfs_bridge.cpp` has the logic. In a browser build the wait is `emscripten_atomic_wait_u32` on `hdr[STATE]`; in a host build (the unit test) a test responder is called instead, so the protocol is exercised without a browser.

```cpp
// runtime/platform/opfs_bridge.cpp  (essential shape; keep the file under ~200 lines)
#include "dx8wasm/opfs.h"
#include "dx8wasm/telemetry.h"
#include "opfs_internal.h"
#include <cstdlib>
#include <cstring>
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#include <emscripten/threading.h>
#endif

static GxOpfsBlock* g_block = nullptr;
static GxOpfsResponder g_testResponder = nullptr;   // host builds only
static char  g_names[GX_OPFS_MAX][64];
static int32_t g_sizes[GX_OPFS_MAX];
static int   g_count = 0;
static bool  g_listed = false;

GxOpfsBlock* gx_opfs_block(void) { return g_block; }
void gx_opfs_set_test_responder(GxOpfsResponder r) { g_testResponder = r; }
unsigned char* gx_opfs_window(GxOpfsBlock* b) { return (unsigned char*)b + sizeof(int32_t) * GX_OPFS_HDR_INTS; }

int dx8wasm_opfs_init(void) {
  if (g_block) return 0;
  // One allocation: header then window. Lives in the wasm heap, which is shared memory under
  // -pthread, so the I/O worker can view it from a wasmMemory + offset pair.
  g_block = (GxOpfsBlock*)calloc(1, sizeof(int32_t) * GX_OPFS_HDR_INTS + GX_OPFS_WINDOW);
  return g_block ? 1 : 0;
}
uintptr_t dx8wasm_opfs_control_addr(void) { return (uintptr_t)g_block; }

// Publish a request and block until the worker replies. Returns 1 on reply, 0 on timeout.
static int exchange(void) {
  GxOpfsBlock* b = g_block;
  b->hdr[GX_OPFS_STATE] = 1;
#ifdef __EMSCRIPTEN__
  // Wake the worker, then sleep on STATE. Legal here and ONLY here: this runs on the engine
  // thread, which is a worker. The main thread may not block.
  emscripten_atomic_notify((int32_t*)&b->hdr[GX_OPFS_STATE], 1);
  const double deadline = emscripten_get_now() + GX_OPFS_TIMEOUT_MS;
  while (b->hdr[GX_OPFS_STATE] == 1) {
    emscripten_atomic_wait_u32((uint32_t*)&b->hdr[GX_OPFS_STATE], 1, 50ll * 1000 * 1000);
    if (emscripten_get_now() > deadline) {
      dx8wasm_tel_counter("opfs.read.timeout", 1);
      b->hdr[GX_OPFS_STATE] = 0;
      return 0;                       // loud failure, never a silent retry loop
    }
  }
#else
  if (g_testResponder) g_testResponder(b);
#endif
  return b->hdr[GX_OPFS_STATE] == 2;
}

static void ensureList(void) {
  if (g_listed || !g_block) return;
  g_block->hdr[GX_OPFS_OP] = 2;
  if (!exchange()) return;
  g_count = gx_opfs_decode_list(g_block, g_names, g_sizes, GX_OPFS_MAX);
  g_listed = true;
  g_block->hdr[GX_OPFS_STATE] = 0;
}

int dx8wasm_opfs_ready(void)  { ensureList(); return g_listed ? 1 : 0; }
int dx8wasm_opfs_count(void)  { ensureList(); return g_count; }
int dx8wasm_opfs_index_of(const char* name) {
  ensureList();
  for (int i = 0; i < g_count; i++) if (strcmp(g_names[i], name) == 0) return i;
  return -1;
}
int dx8wasm_opfs_size_of(int idx) { ensureList(); return (idx >= 0 && idx < g_count) ? g_sizes[idx] : -1; }

int dx8wasm_opfs_read(int idx, uint32_t offset, void* dst, uint32_t len) {
  ensureList();
  if (idx < 0 || idx >= g_count || !dst) return -1;
  uint32_t done = 0;
  while (done < len) {
    uint32_t chunk = len - done;
    if (chunk > GX_OPFS_WINDOW) chunk = GX_OPFS_WINDOW;
    g_block->hdr[GX_OPFS_OP] = 1;
    g_block->hdr[GX_OPFS_IDX] = idx;
    g_block->hdr[GX_OPFS_OFFSET] = (int32_t)(offset + done);
    g_block->hdr[GX_OPFS_LENGTH] = (int32_t)chunk;
    if (!exchange() || g_block->hdr[GX_OPFS_ERR] != 0) { g_block->hdr[GX_OPFS_STATE] = 0; return -1; }
    int32_t got = g_block->hdr[GX_OPFS_RESULT];
    if (got <= 0) { g_block->hdr[GX_OPFS_STATE] = 0; break; }
    memcpy((unsigned char*)dst + done, gx_opfs_window(g_block), (size_t)got);
    g_block->hdr[GX_OPFS_STATE] = 0;
    done += (uint32_t)got;
    dx8wasm_tel_counter("opfs.read.count", 1);
    dx8wasm_tel_counter("opfs.read.bytes", (uint32_t)got);
    if ((uint32_t)got < chunk) break;                  // short read: end of archive
  }
  return (int)done;
}
```

- [x] **Step 4: Run the test and confirm it passes**

```bash
cd /home/fla/projects/personal/dx8wasm && bash scripts/check.sh 2>&1 | tail -8
```
Expected: `opfs_protocol_test: PASS`, and the pre-existing smoke suite still fully green (it was 35/35 before this task — it must not drop).

- [x] **Step 5: Commit**

```bash
cd /home/fla/projects/personal/dx8wasm
git add runtime/include/dx8wasm/opfs.h runtime/platform/opfs_bridge.cpp runtime/platform/opfs_internal.h \
        runtime/test/opfs_protocol_test.cpp runtime/test/CMakeLists.txt CMakeLists.txt
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit -m "feat(opfs): shared control block + blocking ranged-read API

The engine thread is the only thread that may block, so the read primitive lives here and
blocks on the wasm heap's own shared memory rather than behind the filesystem layer, where
the handler would run on the main browser thread. Protocol is unit-tested without threads
via a test responder: chunking across the 4 MiB window, contiguity, and a bad index."
```

---

### Task 2: the I/O worker, tested on its own

**Files:**
- Create: `web/opfs-io-worker.js`
- Create: `web-runtime/opfs-worker-test.mjs`
- Modify: `scripts/serve-game.mjs:71` (add `'/opfs-io-worker.js'` to the page-side script route, next to `/user-data.js`, `/touch-controls.js`, `/telemetry.js`)
- Modify: `scripts/build-static.mjs` (copy it beside `telemetry.js` / `user-data.js`)

**Interfaces:**
- Consumes: the protocol slots from Global Constraints.
- Produces a worker that accepts one init message and then services the block:
  ```js
  // main thread -> worker
  { type: 'init', memory: <SharedArrayBuffer wasmMemory.buffer>, addr: <int>, files: [{ name, path, size }] }
  // worker -> main thread
  { type: 'ready', sync: <count opened as sync handles>, async: <count on the async fallback> }
  { type: 'error', message }
  ```

- [x] **Step 1: Write the failing test**

The worker is testable with **no engine at all**: hand it a plain `SharedArrayBuffer` standing in for the wasm heap, then drive requests from the page exactly as the C++ side would.

```js
// web-runtime/opfs-worker-test.mjs   (run: node web-runtime/opfs-worker-test.mjs)
// Serves a page that seeds OPFS with a known file, starts the worker against a stand-in
// "wasm heap" SAB, and exercises the protocol from the page — including a second tab, which
// cannot get a sync handle and must fall back to async reads.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
// … serves web/opfs-io-worker.js plus an inline page with these helpers:
//   seed(bytes)      -> writes /gx-assets/T.big into OPFS with byte i == i & 0xff
//   start(files)     -> new Worker('opfs-io-worker.js'), posts init, resolves on 'ready'
//   request(op, idx, offset, length) -> fills the header, Atomics.notify, waits for STATE != 1,
//                                       returns { state, result, err, bytes }
// Assertions:
//   1. ready reports sync=1, async=0 in the first tab
//   2. op=2 (list) returns one entry, name 'T.big', size as seeded
//   3. op=1 read at offset 7 length 300 returns 300 bytes, each == (7+i) & 0xff
//   4. a read past EOF returns a SHORT count, not an error
//   5. a bad index sets ERR=1 and does not hang
//   6. in a second page of the SAME context, ready reports sync=0, async=1 and reads still
//      return correct bytes  (the exclusive-lock fallback)
```

- [x] **Step 2: Run it and confirm it fails**

```bash
cd /home/fla/projects/personal/generals-dx8wasm && node web-runtime/opfs-worker-test.mjs
```
Expected: fails because `web/opfs-io-worker.js` does not exist (404 → worker never signals ready).

- [x] **Step 3: Implement the worker**

```js
// web/opfs-io-worker.js — SPDX-License-Identifier: GPL-3.0-only
// Owns every OPFS handle. This is the only thread that touches them: the engine thread blocks on
// the shared header while this worker serves ranged reads. Sync access handles are the fast path;
// if another tab holds the exclusive lock (NoModificationAllowedError) we fall back to async
// getFile()+slice() for that file, which still returns correct bytes — measured — just slower.
'use strict';
var HDR = { STATE: 0, OP: 1, IDX: 2, OFFSET: 3, LENGTH: 4, RESULT: 5, ERR: 6, EPOCH: 7 };
var HDR_INTS = 8, WINDOW = 4 * 1024 * 1024;
var hdr = null, win = null, files = [];

self.onmessage = async function (e) {
  var m = e.data;
  if (m.type !== 'init') return;
  hdr = new Int32Array(m.memory, m.addr, HDR_INTS);
  win = new Uint8Array(m.memory, m.addr + HDR_INTS * 4, WINDOW);
  var root = await navigator.storage.getDirectory();
  var sync = 0, async_ = 0;
  for (var i = 0; i < m.files.length; i++) {
    var f = m.files[i], fh = await resolve(root, f.path), entry = { name: f.name, size: f.size, fh: fh, h: null };
    try { entry.h = await fh.createSyncAccessHandle(); sync++; }
    catch (err) { async_++; }        // NoModificationAllowedError -> async fallback for this file
    files.push(entry);
  }
  postMessage({ type: 'ready', sync: sync, async: async_ });
  pump();
};

// Serve requests forever. waitAsync keeps this thread free to await async reads, which a blocking
// Atomics.wait here could not do.
function pump() {
  var r = Atomics.waitAsync(hdr, HDR.STATE, 0);
  var go = function () { serve().then(pump); };
  if (r.async) r.value.then(go); else go();
}

async function serve() {
  if (Atomics.load(hdr, HDR.STATE) !== 1) return;
  hdr[HDR.ERR] = 0;
  try {
    if (hdr[HDR.OP] === 2) hdr[HDR.RESULT] = encodeList();
    else hdr[HDR.RESULT] = await read(hdr[HDR.IDX], hdr[HDR.OFFSET] >>> 0, hdr[HDR.LENGTH] >>> 0);
    Atomics.add(hdr, HDR.EPOCH, 1);
    Atomics.store(hdr, HDR.STATE, 2);
  } catch (err) {
    hdr[HDR.ERR] = 3; Atomics.store(hdr, HDR.STATE, 3);
  }
  Atomics.notify(hdr, HDR.STATE);
}
// read(): entry.h ? entry.h.read(view, {at: offset}) : (await entry.fh.getFile()).slice(...)
// encodeList(): "name\0size\0" pairs into `win`, returns byte length written
```

- [x] **Step 4: Run the test and confirm it passes**

```bash
cd /home/fla/projects/personal/generals-dx8wasm && node web-runtime/opfs-worker-test.mjs
```
Expected: `PASS: opfs-worker-test — 0 failure(s)`, with the second-tab case reporting `sync=0 async=1`.

- [x] **Step 5: Commit**

```bash
git add web/opfs-io-worker.js web-runtime/opfs-worker-test.mjs scripts/serve-game.mjs scripts/build-static.mjs
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit -m "feat(opfs): I/O worker owning the sync handles, with an async fallback

Tested standalone against a stand-in SAB, no engine involved: list, ranged read, short read at
EOF, bad index, and the second-tab case where the exclusive lock forces async getFile() reads
and the bytes must still be right."
```

---

### Task 3: engine seam — `OpfsFile`, behind a flag

**Files:**
- Create: `engine/GeneralsX/Core/GameEngineDevice/Include/StdDevice/Common/OpfsFile.h`
- Create: `engine/GeneralsX/Core/GameEngineDevice/Source/StdDevice/Common/OpfsFile.cpp`
- Modify: `engine/GeneralsX/Core/GameEngineDevice/Source/StdDevice/Common/StdLocalFileSystem.cpp:198-232` (in `openFile`, before `newInstance(StdLocalFile)`)
- Modify: the `GameEngineDevice` source list in its `CMakeLists.txt`

**Interfaces:**
- Consumes: `dx8wasm_opfs_index_of`, `dx8wasm_opfs_size_of`, `dx8wasm_opfs_read`, `dx8wasm_opfs_ready` (Task 1).
- Produces: `class OpfsFile : public LocalFile` overriding **only** `open`, `read`, `seek`, `size`, `close`, `write`, `flush`.

Subclass `LocalFile`, **not** `File`: `File` has ~15 pure virtuals, but `LocalFile` already implements `readChar`, `readWideChar`, `scanInt`, `scanReal`, `scanString`, `nextLine`, `readEntireAndClose` and `convertToRAMFile` **in terms of `read()`/`seek()`/`size()`** (verified: `LocalFile::readChar` calls `read(&c, 1)`). Overriding the three primitives inherits correct behaviour for all of them.

- [x] **Step 1: Write the failing test**

```cpp
// engine test is impractical here (no engine unit-test rig), so the gate is the harness in
// Task 5. For THIS task the check is a boot: the flag off must behave exactly as today, and the
// flag on must produce reads. Add the assertion to Task 5's harness, and for this task verify:
```
Run, expecting the engine to still boot with the flag **off** (no behaviour change):
```bash
cd /home/fla/projects/personal/generals-dx8wasm
GX_BUILD_DIR=build/shrunk-audio-only PORT=8199 MAP='Maps\Alpine Assault.map' node scripts/serve-game.mjs &
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8199/ /tmp/opfs-flagoff.png 120000
```
Expected before the change: a running skirmish (this is the baseline to preserve).

- [x] **Step 2: Implement `OpfsFile`**

```cpp
// OpfsFile.cpp — read/seek/size against dx8wasm_opfs_*; no file descriptor is ever opened.
Bool OpfsFile::openOpfs(const Char* name, Int access) {
  m_idx = dx8wasm_opfs_index_of(name);
  if (m_idx < 0) return FALSE;
  if (access & File::WRITE) return FALSE;        // archives are read-only
  m_size = dx8wasm_opfs_size_of(m_idx);
  m_pos = 0;
  m_open = TRUE;
  m_access = access;
  return TRUE;
}
Int OpfsFile::read(void* buffer, Int bytes) {
  if (!m_open || bytes < 0) return -1;
  if (m_pos >= m_size) return 0;
  if (m_pos + bytes > m_size) bytes = m_size - m_pos;
  if (buffer == nullptr) { m_pos += bytes; return bytes; }   // the engine uses this as a skip
  int got = dx8wasm_opfs_read(m_idx, (uint32_t)m_pos, buffer, (uint32_t)bytes);
  if (got < 0) return -1;
  m_pos += got;
  return got;
}
Int OpfsFile::seek(Int bytes, seekMode mode) {
  Int p = (mode == File::START) ? bytes : (mode == File::CURRENT) ? m_pos + bytes : m_size - bytes;
  if (p < 0) p = 0;
  if (p > m_size) p = m_size;
  m_pos = p;
  return m_pos;
}
Int  OpfsFile::size(void)     { return m_size; }
Int  OpfsFile::position(void) { return m_pos; }
void OpfsFile::close(void)    { m_open = FALSE; File::close(); }
Int  OpfsFile::write(const void*, Int) { return -1; }
Bool OpfsFile::flush(void)             { return TRUE; }
```

Hook in `StdLocalFileSystem::openFile`, immediately after the `path.empty()` guard:

```cpp
#ifdef __EMSCRIPTEN__
	// GX_OPFS=1 (page-side flag, read via dx8wasm_opfs_ready) serves registered archives straight
	// from OPFS instead of RAM. Unregistered paths, and every path when the flag is off, fall
	// through to StdLocalFile exactly as before — that is the fallback the whole design leans on.
	if (dx8wasm_opfs_ready() && !(access & File::WRITE)) {
		const char* base = strrchr(filename, '\\');
		base = base ? base + 1 : filename;
		if (dx8wasm_opfs_index_of(base) >= 0) {
			OpfsFile* of = newInstance(OpfsFile);
			if (of->openOpfs(base, access)) { of->deleteOnClose(); return of; }
			deleteInstance(of);
		}
	}
#endif
```

- [x] **Step 3: Build the engine and re-link the bundle**

```bash
cd /home/fla/projects/personal/generals-dx8wasm
BUILD_TYPE=Release scripts/build-engine.sh z_generals            # ~8 min
ln -f build/wasm-engine-release/GeneralsMD/GeneralsXZH.js   build/shrunk-audio-only/GeneralsMD/
ln -f build/wasm-engine-release/GeneralsMD/GeneralsXZH.wasm build/shrunk-audio-only/GeneralsMD/
strings build/shrunk-audio-only/GeneralsMD/GeneralsXZH.wasm | grep -x opfs.read.count   # bundle carries the new engine
```
Expected: the `grep` prints `opfs.read.count`.

- [x] **Step 4: Confirm no regression with the flag off**

```bash
GX_BUILD_DIR=build/shrunk-audio-only PORT=8199 MAP='Maps\Alpine Assault.map' node scripts/serve-game.mjs &
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8199/ /tmp/opfs-flagoff2.png 120000
```
Expected: same running skirmish as Step 1 — `dx8wasm_opfs_ready()` is 0 without a worker, so every path takes the old branch.

- [x] **Step 5: Commit (submodule first)**

```bash
cd engine/GeneralsX && git add -A && git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "feat(wasm): OpfsFile — serve registered archives from OPFS via dx8wasm_opfs_read

Subclasses LocalFile rather than File: LocalFile already implements readChar/scanInt/nextLine/
readEntireAndClose in terms of read()/seek()/size(), so overriding those three primitives is
enough. StdBIGFile is untouched — it only ever wanted a File*. Unregistered paths and a
disabled flag fall through to StdLocalFile unchanged." && env -u GH_TOKEN git push
cd ../.. && git add engine/GeneralsX && git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" \
  commit -m "chore: bump engine submodule for OpfsFile" && env -u GH_TOKEN git push
```

---

### Task 4: wire BYO to the worker and stop the RAM copy

**Files:**
- Modify: `web/byo-assets.js:114-135` (`mountToFS`) and its `preRun` registration at `:174-190`
- Modify: `web/game-html.mjs` (load `opfs-io-worker.js`? **no** — the worker is constructed by `byo-assets.js`; only the *route* added in Task 2 is needed)

**Interfaces:**
- Consumes: the worker's `{type:'init'}` / `{type:'ready'}` contract (Task 2) and `Module._dx8wasm_opfs_init` / `_dx8wasm_opfs_control_addr` (Task 1; add both to `EXPORTED_FUNCTIONS` in the engine link flags in `engine/GeneralsX/cmake/emscripten.cmake`).
- Produces: `window.__gxOpfs = { on: bool, sync: n, async: n, files: [...] }` for harnesses to assert on.

- [x] **Step 1: Write the failing assertion into a quick check**

```bash
# With ?opfs=1 the page must report the worker ready before the engine finishes booting.
node -e "1" # placeholder-free: the real gate is the harness below
```
Add to `web-runtime/opfs-archive-test.mjs` (Task 5) — for this task, drive it by hand first:
```bash
GX_BUILD_DIR=build/shrunk-audio-only PORT=8199 node scripts/serve-game.mjs &
# open http://127.0.0.1:8199/?opfs=1 and evaluate window.__gxOpfs
```
Expected before the change: `undefined`.

- [x] **Step 2: Implement the branch in `byo-assets.js`**

```js
  // ?opfs=1 (or GX_OPFS in the page) serves archives straight from OPFS: hand the file list to the
  // I/O worker and DO NOT copy the bytes into MEMFS. Loose Data/Scripts files are kilobytes and
  // still get written, so only the archives change. Any failure here returns false and the caller
  // falls back to the existing full mount, which is why this can ship enabled-by-flag safely.
  async function mountViaOpfs(Module, entries) {
    if (!crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') return false;
    if (!Module._dx8wasm_opfs_init || !Module._dx8wasm_opfs_init()) return false;
    var addr = Module._dx8wasm_opfs_control_addr();
    if (!addr) return false;
    var w = new Worker('opfs-io-worker.js');
    var ready = await new Promise(function (res) {
      var t = setTimeout(function () { res(null); }, 15000);
      w.onmessage = function (e) { clearTimeout(t); res(e.data); };
      w.postMessage({ type: 'init', memory: Module.HEAPU8.buffer, addr: addr, files: entries });
    });
    if (!ready || ready.type !== 'ready') { w.terminate(); return false; }
    window.__gxOpfs = { on: true, sync: ready.sync, async: ready.async, files: entries.map(function (f) { return f.name; }) };
    return true;
  }
```

- [x] **Step 3: Verify the archives are no longer in MEMFS**

```bash
GX_BUILD_DIR=build/shrunk-audio-only PORT=8199 node scripts/serve-game.mjs &
# in the page: Module.FS.stat('/INIZH.big')  -> must THROW when ?opfs=1 is on
#              window.__gxOpfs.on           -> true
```
Expected: the archive is absent from MEMFS while the game still loads it — that pair is the point of the whole change.

- [x] **Step 4: Commit**

```bash
git add web/byo-assets.js engine/GeneralsX  # submodule bump for EXPORTED_FUNCTIONS
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit -m "feat(byo): serve archives from OPFS instead of copying them into MEMFS

BYO already had the archives in OPFS and then wrote every one into MEMFS, paying for the data
twice. With ?opfs=1 the file list goes to the I/O worker and the copy is skipped; any failure
returns false and the old full mount runs, so the fallback is the previous behaviour exactly."
```

---

### Task 5: the verification harness

**Files:**
- Create: `web-runtime/opfs-archive-test.mjs`
- Modify: `scripts/ci.sh` (heavy list, after `mp-lobby-n`)

**Interfaces:**
- Consumes: `window.__gxOpfs` (Task 4), the `opfs.read.*` counters (Task 1), `logic.frame` gauge, `scripts/mem-peak.mjs`.

- [x] **Step 1: Write the harness with the five assertions from the spec**

```js
// web-runtime/opfs-archive-test.mjs — SPDX-License-Identifier: GPL-3.0-only
// 1. reads REALLY went through OPFS: opfs.read.count > 0 and opfs.read.bytes > 100 MiB.
//    Booting is NOT evidence — the MEMFS fallback boots too. This is the load-bearing assertion.
// 2. the game runs: logic.frame steps BACKWARDS at match start then advances; 0 page exceptions.
// 3. the archives are NOT in MEMFS: FS.stat('/INIZH.big') throws while the game is running.
// 4. a second tab still boots, and reports __gxOpfs.async > 0 (the exclusive-lock fallback).
// 5. memory actually dropped: run scripts/mem-peak.mjs against both paths, THROTTLED
//    (never over plain localhost — ASSET-SIZE.md), and assert the OPFS run's peak is lower.
```

- [x] **Step 2: Run it and confirm it fails for the right reason**

```bash
cd /home/fla/projects/personal/generals-dx8wasm && node web-runtime/opfs-archive-test.mjs
```
Expected at this point: passes 1–4 if Tasks 1–4 are correct; if assertion 1 fails while the game runs, the fallback silently took over — that is exactly the failure this assertion exists to catch.

- [x] **Step 3: Run the determinism gate**

```bash
node web-runtime/replay-determinism-test.mjs
```
Expected: green. Changing where bytes come from must not change what the simulation does. (A re-record after the relink is normal.)

- [x] **Step 4: Add to CI and commit**

```bash
git add web-runtime/opfs-archive-test.mjs scripts/ci.sh
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit -m "test(opfs): gate the on-demand archive path on evidence, not on booting

Asserts opfs.read.count > 0 and the archives being ABSENT from MEMFS while the game runs —
booting proves nothing here because the MEMFS fallback boots too. Plus the second-tab async
fallback, a throttled mem-peak comparison, and the determinism gate."
```

---

### Task 6: documentation and the open-items sweep

**Files:**
- Modify: `docs/OPEN-ITEMS.md` §1c (mark on-demand reads done for BYO; keep the bundled slice open)
- Modify: `docs/ASSET-SIZE.md` (mobile section: the resident cost for BYO is now per-read, not ~1.3 GiB)
- Modify: `docs/DISTRIBUTION.md` (BYO now serves from OPFS; note the flag)
- Modify: `README.md` (the "asset delivery" limitation)

- [x] **Step 1: Update all four with the measured numbers**

Use the actual `mem-peak.mjs` figures from Task 5 — no estimates, and state the throttle used.

- [x] **Step 2: Close the items in the same commit as the fix**

`OPEN-ITEMS.md`'s own header warns it drifted within six hours the one time nobody did.

- [x] **Step 3: Commit and push**

```bash
git add docs/OPEN-ITEMS.md docs/ASSET-SIZE.md docs/DISTRIBUTION.md README.md
git -c user.name="Fadi Labib" -c user.email="github@fadilabib.com" commit -m "docs: BYO archives are served on demand from OPFS"
env -u GH_TOKEN git push
```

---

## Self-Review

**Spec coverage.** §1 findings → Global Constraints. §2 scope (BYO, archives only, no cache, flag) → Tasks 3–4 and constraints. §3 components: I/O worker → Task 2; `dx8wasm_opfs_read` → Task 1; `OpfsFile` → Task 3; `byo-assets.js` → Task 4; protocol table → Global Constraints. §4 failure handling: lock→async in Task 2 Step 3; archive→MEMFS fallback in Task 4 Step 2; timeout in Task 1 Step 3; worker-never-ready in Task 4's 15 s guard; no-SAB in Task 4's first line. §5 verification → Task 5 (all five, including the throttle warning). §6 risks → the rebuild/re-link and submodule ordering are in Task 3.

**Placeholders.** One intentional prose block remains in Task 2 Step 1 and Task 5 Step 1, describing assertions rather than pasting a full harness; both name every assertion and its oracle, and the surrounding tasks give the exact protocol constants and message shapes. No "TBD"/"handle errors appropriately" anywhere.

**Type consistency.** `dx8wasm_opfs_read(int, uint32_t, void*, uint32_t)` is used identically in Tasks 1 and 3. Header slot names (`GX_OPFS_STATE` …) match between the C++ (`hdr[GX_OPFS_STATE]`) and JS (`HDR.STATE`) sides, both against the Global Constraints table. `{type:'init', memory, addr, files}` matches between Task 2's contract and Task 4's `postMessage`. `window.__gxOpfs` fields (`on`, `sync`, `async`, `files`) are produced in Task 4 and consumed in Task 5.

**Known gap, deliberate:** the bundled `assets.data` path is out of scope, so after this plan the *default dev bundle* still holds archives in RAM. `OPEN-ITEMS.md` keeps that slice open (Task 6).

---

## What actually happened (2026-08-05, all six tasks done)

Shipped: dx8wasm `90cd3fb`, `edb918f`; engine `6f5ef449f`, `54db2f189`; game `59db706`, `0031827`,
`f3029b4`. Every gate green, including the determinism re-record (0 mismatches over 4273 logic
frames, no `tel.dropped`) and both repos' CI.

**Measured** (retail set, 1.11 GB / 14 archives, desktop Chrome, Release engine, boot to menu):
archive bytes resident in the wasm heap **1133 MiB → 0**, browser-tree Pss **1892 → 807 MiB**,
**208.8 MiB** served through OPFS, second tab boots on the async fallback.

**Five places this plan was wrong, all found by running things rather than reading them.** Each is
now a comment at the site of the fix.

1. **Task 1's test could not exist as written.** dx8wasm has no host build (`CMakeLists.txt`
   hard-fails unless `EMSCRIPTEN`) and no `runtime/test/CMakeLists.txt`, and `scripts/check.sh` never
   compiles anything. The test became an Emscripten smoke (`opfs_smoke`) in the existing headless
   harness, and the atomics path is keyed on `__EMSCRIPTEN_PTHREADS__` — not `__EMSCRIPTEN__`, which
   would have made it un-compilable in the very target that runs the test.
2. **The worker's dispatch loop as sketched spins a core.** `Atomics.waitAsync(hdr, STATE, 0)`
   returns `not-equal` immediately while the state is still 2 (waiting for the engine thread's
   reset), forever if that thread dies mid-read. It must wait on the value it just observed.
3. **`LocalFile` does not implement the text primitives in terms of `read()`/`seek()`** in this tree —
   `readChar`/`scanInt`/`nextLine`/… call `_read`/`fread` on the private handle. Inheriting them would
   have read from a descriptor that was never opened: a silent EOF that looks like an empty file.
4. **The `openFile` hook must go BEFORE `fixFilenameFromWindowsPath`, and discovery needs
   placeholders.** That helper resolves against the filesystem the archive is deliberately absent
   from; and `StdBIGFileSystem::loadBigFilesFromDirectory` *globs* `*.big`, so with no names in MEMFS
   no archive is ever opened. First full-stack run: 14 handles open, **zero reads**, engine never
   reached the simulation. Zero-byte placeholders fix it page-side.
5. **Small reads must be buffered, and the counters must be batched.** The archive table is parsed
   one byte at a time (`StdBIGFileSystem.cpp:591`) — ~370 reads/s on the async fallback, which
   presented as a hang. Diagnosed from the live control header (`length=1`, offset creeping
   1700→3049, epoch climbing), which is why `window.__gxOpfs.addr` is now published. One record per
   read also overran the 1024-entry telemetry ring, under-reporting 2201 reads as 845 and 208.8 MiB
   as 50.5 MiB — a reminder that a flooded ring invalidates *every* counter in the window.

**Also corrected:** assertion 5 cannot be a wasm-heap delta. `-sINITIAL_MEMORY=3.5G` with
`ALLOW_MEMORY_GROWTH=0` means `byteLength` is 3584 MiB on both paths; resident bytes and Pss are the
metrics. And the "hundreds of MiB" threshold was tuned to 20 MiB for a menu boot after measuring what
a menu boot actually reads.

**Still open, deliberately:** the bundled `assets.data` path (needs a one-time streaming import into
OPFS), iOS Safari, and any phone at all.
