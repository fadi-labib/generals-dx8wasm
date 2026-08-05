// Which thread runs a JS filesystem read handler when the ENGINE thread calls read()?
//
// The OPFS probe proved the engine thread can open and use sync access handles. It did NOT prove
// that a read() syscall's JS handler executes on that thread — OPEN-ITEMS §1c claims Emscripten
// proxies filesystem operations to the main thread, which would put the handler somewhere sync
// handles do not exist and where blocking (Atomics.wait) is forbidden. That single fact decides the
// architecture, so measure it.
//
// Method: register a custom device whose read handler is JS, read from it on the proxied main()
// thread, and have the handler report its own context by writing a marker byte INTO the buffer.
// No console plumbing, no cross-thread globals — the answer arrives in the bytes we read.
#include <emscripten.h>
#include <emscripten/threading.h>
#include <cstdio>
#include <fcntl.h>
#include <unistd.h>

int main() {
  printf("[fsprobe] main(): is_main_browser_thread=%d is_main_runtime_thread=%d\n",
         emscripten_is_main_browser_thread(), emscripten_is_main_runtime_thread());

  // Marker values the JS read handler can return:
  //   1 = handler ran on a Window (main browser thread)
  //   2 = handler ran in a DedicatedWorkerGlobalScope
  //   3 = handler ran somewhere else
  // Report what the JS side even looks like from this thread before trying to register anything:
  // if `FS` is absent or a different instance here, that is itself the architectural answer.
  int fsHere = EM_ASM_INT({
    try { return (typeof FS !== 'undefined' && typeof FS.registerDevice === 'function') ? 1 : 0; }
    catch (e) { return -1; }
  });
  printf("[fsprobe] FS object usable from this thread: %d (1=yes 0=no -1=threw)\n", fsHere);
  // Register on the MAIN thread. The first attempt registered from the engine thread and the
  // subsequent open() failed with the node missing — the legacy FS is JS-side with per-thread JS
  // state, so a device registered on a worker is invisible to whichever thread actually services
  // the syscall. Registering on the main thread and then reading from here tells us which thread
  // that is.
  char err[192] = {0};
  MAIN_THREAD_EM_ASM({
    try {
    var dev = FS.makedev(64, 0);
    FS.registerDevice(dev, {
      read: function (stream, buffer, offset, length, pos) {
        var mark = 3;
        try {
          if (typeof window !== 'undefined' && typeof document !== 'undefined') mark = 1;
          else if (self.constructor && self.constructor.name === 'DedicatedWorkerGlobalScope') mark = 2;
        } catch (e) { mark = 3; }
        if (length <= 0) return 0;
        buffer[offset] = mark;
        // Second byte: whether sync OPFS access handles are even reachable from here.
        var hasSync = (typeof FileSystemFileHandle !== 'undefined' &&
                       typeof FileSystemFileHandle.prototype.createSyncAccessHandle === 'function');
        if (length > 1) buffer[offset + 1] = hasSync ? 1 : 0;
        return length > 1 ? 2 : 1;
      },
      write: function () { return 0; },
      llseek: function () { return 0; },
    });
    FS.mkdev('/fsprobe', dev);
    } catch (e) { stringToUTF8('' + (e && e.message ? e.message : e), $0, 191); }
  }, err);
  if (err[0]) printf("[fsprobe] device registration threw: %s\n", err);

  int fd = open("/fsprobe", O_RDONLY);
  if (fd < 0) { printf("[fsprobe] open(/fsprobe) failed (errno-ish path missing)\n"); return 1; }
  unsigned char buf[4] = {0, 0, 0, 0};
  int n = read(fd, buf, sizeof(buf));
  close(fd);

  const char *where = buf[0] == 1 ? "MAIN BROWSER THREAD (Window)"
                    : buf[0] == 2 ? "a DedicatedWorkerGlobalScope (the engine thread)"
                    : "unknown";
  printf("[fsprobe] read() returned %d; handler ran on: %s\n", n, where);
  printf("[fsprobe] sync OPFS handles reachable from the handler: %s\n", buf[1] ? "YES" : "NO");
  printf("[fsprobe] VERDICT: %s\n",
         buf[0] == 2 ? "FS reads are NOT proxied — the handler runs on the engine thread"
                     : "FS reads ARE proxied off the engine thread");
  printf("[fsprobe] done\n");
  return 0;
}
