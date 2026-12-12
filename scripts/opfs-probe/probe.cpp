// SPDX-License-Identifier: GPL-3.0-or-later
//
// Does the ENGINE THREAD get sync OPFS access handles?
//
// OPEN-ITEMS.md §1c claimed on-demand asset reads are blocked: sync OPFS access handles exist
// only on workers, and Emscripten proxies filesystem operations to the main thread. That claim
// was reasoned from the proxy model and never tested, while `-sPROXY_TO_PTHREAD` already puts
// main() on a worker. This probe answers it directly, with the same threading model the engine
// uses (-pthread -sPROXY_TO_PTHREAD), and nothing else in the picture.
//
// It reports four separate things, because "it works" is too coarse to design against:
//   1. what kind of global scope the engine thread actually is;
//   2. whether createSyncAccessHandle even exists there;
//   3. whether opening one succeeds -- this needs the thread to YIELD, since the open is async
//      and a spin-wait on the same thread would deadlock its own event loop;
//   4. whether reads through an already-open handle work while the thread is BLOCKED in wasm,
//      with no event loop turn available. This is the one that decides the feature: an FS
//      backend's read() is a synchronous call inside the engine's frame.
// Plus the contrast: the same open attempted on the main browser thread, which is where the
// original claim assumed the work would land.
#include <emscripten.h>
#include <emscripten/threading.h>
#include <cstdio>
#include <pthread.h>

// 32 MiB: big enough for the read throughput number to mean something, small enough to write
// from a JS loop without the probe itself becoming the slow part.
static const int FILE_BYTES = 32 * 1024 * 1024;
static const int READ_CHUNK = 64 * 1024;

int main() {
  printf("[probe] main() thread: is_main_browser_thread=%d is_main_runtime_thread=%d\n",
         emscripten_is_main_browser_thread(), emscripten_is_main_runtime_thread());

  // Step 1+2: what is this scope, and is the API here at all?
  char scope[128] = {0};
  EM_ASM({
    var s = 'unknown';
    try { s = self.constructor.name; } catch (e) {}
    stringToUTF8(s, $0, 127);
  }, scope);
  int hasApi = EM_ASM_INT({
    return (typeof FileSystemFileHandle !== 'undefined' &&
            typeof FileSystemFileHandle.prototype.createSyncAccessHandle === 'function') ? 1 : 0;
  });
  printf("[probe] engine-thread global scope: %s\n", scope);
  printf("[probe] createSyncAccessHandle present on engine thread: %s\n", hasApi ? "YES" : "NO");

  // Step 3: open a handle and populate the file. Async, so the thread must yield --
  // emscripten_sleep() (ASYNCIFY) is used here purely to let the probe's own event loop run.
  // A shipping engine would instead open its handles during startup, before it starts blocking.
  // NOTE for anyone editing the JS in these macros: a comma at BRACE level is eaten by the
  // preprocessor as an EM_ASM argument separator. Only parentheses protect one — hence one `var`
  // per statement and object literals wrapped in ().
  EM_ASM({
    self.__probe = null;
    (async function() {
      try {
        var root = await navigator.storage.getDirectory();
        var fh = await root.getFileHandle('probe.bin', { create: true });
        var h = await fh.createSyncAccessHandle();
        var n = $0;
        var buf = new Uint8Array(n);
        for (var i = 0; i < n; i++) buf[i] = i & 0xff;
        h.write(buf, { at: 0 });
        h.flush();
        self.__gxHandle = h;
        self.__probe = ({ ok: 1, size: h.getSize() });
      } catch (e) {
        self.__probe = ({ ok: 0, err: (e && e.name ? e.name : '?') + ': ' + (e && e.message) });
      }
    })();
  }, FILE_BYTES);

  for (int i = 0; i < 200; i++) {
    if (EM_ASM_INT({ return self.__probe ? 1 : 0; })) break;
    emscripten_sleep(50);
  }
  int opened = EM_ASM_INT({ return self.__probe && self.__probe.ok ? 1 : 0; });
  if (!opened) {
    char err[256] = {0};
    EM_ASM({ stringToUTF8(self.__probe ? (self.__probe.err || 'no result') : 'timed out', $0, 255); }, err);
    printf("[probe] OPEN on engine thread: FAILED — %s\n", err);
    printf("[probe] RESULT: sync OPFS handles are NOT available to the engine thread\n");
    return 1;
  }
  printf("[probe] OPEN on engine thread: OK (file %d bytes)\n",
         EM_ASM_INT({ return self.__probe.size; }));

  // Step 4: the decisive one. Read the whole file through the open handle in one wasm call,
  // so the thread never returns to its event loop -- exactly the situation a synchronous
  // FS backend read() is in. Verifies bytes, not just that read() returned a count.
  int bad = EM_ASM_INT({
    var h = self.__gxHandle;
    if (!h) return -1;
    var chunk = $0;
    var total = $1;
    var out = new Uint8Array(chunk);
    var bad = 0;
    var read = 0;
    var t0 = performance.now();
    for (var off = 0; off < total; off += chunk) {
      var n = h.read(out, { at: off });
      read += n;
      for (var i = 0; i < n; i++) if (out[i] !== ((off + i) & 0xff)) { bad++; break; }
    }
    self.__readMs = performance.now() - t0;
    self.__readBytes = read;
    return bad;
  }, READ_CHUNK, FILE_BYTES);
  double ms = EM_ASM_DOUBLE({ return self.__readMs; });
  int bytes = EM_ASM_INT({ return self.__readBytes; });
  printf("[probe] BLOCKING SYNC READ on engine thread: %s — %d bytes in %.1f ms (%.0f MB/s), "
         "mismatched chunks=%d\n",
         (bad == 0 && bytes == FILE_BYTES) ? "OK" : "PROBLEM", bytes, ms,
         bytes / 1048576.0 / (ms / 1000.0), bad);

  // Contrast: the main browser thread, where the original claim assumed FS work would happen.
  // MAIN_THREAD_EM_ASM proxies this call there. Chrome is expected to refuse.
  MAIN_THREAD_EM_ASM({
    (async function() {
      try {
        var root = await navigator.storage.getDirectory();
        var fh = await root.getFileHandle('probe-main.bin', { create: true });
        var h = await fh.createSyncAccessHandle();
        console.log('[probe] MAIN BROWSER THREAD open: OK (unexpected — sync handles allowed there)');
        h.close();
      } catch (e) {
        console.log('[probe] MAIN BROWSER THREAD open: REFUSED — ' + e.name + ': ' + e.message);
      }
    })();
  });
  emscripten_sleep(500);   // let the proxied attempt report before we finish

  printf("[probe] RESULT: sync OPFS handles ARE available to the engine thread%s\n",
         (bad == 0) ? ", and reads work while it is blocked in wasm" : " but reads misbehaved");
  printf("[probe] done\n");
  return 0;
}
