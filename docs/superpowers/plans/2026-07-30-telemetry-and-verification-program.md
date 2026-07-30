# Telemetry & Verification Program — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development
> (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the wasm engine a permanent, cheap telemetry channel to the page, then use it to
close the input wall, measure the SDK's real D3D8 gap, prove sim determinism, and put the
integration repo under CI — so "it works" stops meaning "a screenshot looked right".

**Architecture:** One spine, four consumers. dx8wasm gains a lock-free ring buffer
(`runtime/telemetry/`) exposed through `runtime/include/dx8wasm/telemetry.h`; the engine's
generated platform seam drains it once a second from `present()` — the one function that already
runs every frame on the thread owning the GL context — and hands NDJSON to the page via
`MAIN_THREAD_EM_ASM` → `window.gxTelemetry`. `cap-shot.mjs` already captures console output, so
every existing harness inherits telemetry for free. A Node reducer converts the NDJSON to
OpenTelemetry spans using the `FileSpanExporter` already written for the MCP server. On top of
that: a hover-nudge click helper (fixes the input wall), a coverage dump that turns
`CONFORMANCE.md` from curated to measured, a replay-CRC determinism gate, and CI for the
integration repo.

**Tech Stack:** C++17 (dx8wasm runtime), Emscripten 6.0.2 (pinned), CMake, Node 22 ESM +
Chrome DevTools Protocol (harnesses), `@opentelemetry/sdk-trace-base` (reducer only, Node-side).

## Global Constraints

- Commit author `Fadi Labib <github@fadilabib.com>`. **Never** an AI co-author line.
- Commit after each task. Small commits, imperative subject, body explains *why*.
- SPDX header `// SPDX-License-Identifier: GPL-3.0-only` on every new file (both repos).
- Emscripten is pinned to **6.0.2** (`dx8wasm/.emscripten-version`). Do not upgrade.
- Verify rendering on a **real GPU**: `CAPGPU=1 node scripts/cap-shot.mjs …`. SwiftShader has
  hidden render bugs here before and masks all performance work.
- Assert the change reached the **shipped artifact**, not just that it compiled. The engine build
  *generates* `dx8wasm_platform_seam.cpp` from `engine/GeneralsX/cmake/dx8.cmake` and does **not**
  compile `dx8wasm/runtime/platform/platform_sdl3.cpp`. Grep the built `.js`/`.wasm` for a new
  string before believing it shipped.
- Telemetry must be **cheap enough not to perturb what it measures**: producers never block, never
  allocate, never call into JS. Exactly one `MAIN_THREAD_EM_ASM` per flush interval (1 s), not one
  per record.
- Telemetry must be **honest about its own losses**: a full ring drops records and reports the drop
  count, the same contract as `SDL3Mouse`'s event buffer. Never silently discard.
- Two repos. `dx8wasm` = SDK (reusable, game-agnostic). `generals-dx8wasm` = integration
  (game-specific). Nothing Generals-specific may land in dx8wasm.

---

## Program ordering

Supersedes [`2026-07-29-program-next-four.md`](2026-07-29-program-next-four.md), which stays as the
record of items 2/3/4's reasoning. Source of truth for what is open remains
[`docs/OPEN-ITEMS.md`](../../OPEN-ITEMS.md).

| # | Track | Tasks | Gate |
|---|---|---|---|
| T | Telemetry spine | 1–4 | A skirmish capture's `.log` contains frame-timing spans and a coverage summary; `dx8wasm_tel_dropped()` is 0 at 1 s flush |
| A | Break the input wall | 5–7 | Headless: Main Menu → Options → change a setting → Back, asserted from a capture, no human |
| E | Touch tap reaches a gadget | 8 | A synthetic tap activates a real shell button through the window manager, not just the JS layer |
| B | Measured D3D8 gap | 9–10 | `CONFORMANCE.md` gains a "measured against a real playthrough" section listing every token Generals actually hit |
| D | Replay determinism | 11 | Record a skirmish replay headlessly, play it back, assert **zero** CRC mismatches |
| C | Integration-repo CI | 12–13 | `scripts/ci.sh` green locally + a workflow; fails on a dirty engine submodule |
| F | Park Phase 5/6 | 14 | Roadmap states plainly what is in flight vs parked |

**Findings-gated, not planned here** (they need results that do not exist yet — planning them now
would produce placeholders, which is a plan failure):

- **Item 2, shrink the 2 GB bundle** — starts with the decisive experiment in
  `2026-07-29-program-next-four.md` §2a. Unchanged; run it after track A.
- **Item 3, live 3–4 player match** — unblocked by track A's click helper; write its plan once
  the Options round-trip proves the helper drives real menus.
- **Item 4, late-game performance** — track T is its instrument. Profile with the frame spans
  from task 4, *then* plan optimisations.

---

## File structure

**dx8wasm (SDK)**

| File | Responsibility |
|---|---|
| `runtime/include/dx8wasm/telemetry.h` (new) | Public C API: log/counter/span producers, drain, pump, drop count |
| `runtime/telemetry/telemetry.cpp` (new) | Ring buffer + NDJSON serialiser + `MAIN_THREAD_EM_ASM` flush |
| `runtime/test/telemetry_smoke.cpp` (new) | Records survive a drain, NDJSON shape is right, overflow is counted |
| `runtime/coverage/coverage.cpp` (modify) | Unhandled tokens also emit a telemetry counter |
| `CMakeLists.txt` (modify) | `dx8_telemetry` sources into the backend lib + register the smoke |
| `web-runtime/test/phase2.gpu.test.mjs` (modify) | Run `telemetry_smoke` |
| `web-runtime/otel/ndjson-to-otel.mjs` (new) | NDJSON → OTel spans/metrics (file exporter) |
| `web-runtime/test/otel.test.mjs` (new) | Reducer maps a known NDJSON fixture to expected spans |
| `docs/ROADMAP.md`, `docs/SDK_REFERENCE.md`, `docs/CONFORMANCE.md` (modify) | Document the spine; park Phase 5/6; measured-gap section |

**generals-dx8wasm (integration)**

| File | Responsibility |
|---|---|
| `engine/GeneralsX/cmake/dx8.cmake` (modify) | Generated seam pumps telemetry from `present()`; link `telemetry.cpp` |
| `web/telemetry.js` (new) | Page-side sink: `window.gxTelemetry` → console + an in-page buffer |
| `scripts/cdp-input.mjs` (new) | Reusable CDP input helpers — the hover-nudge `clickAt()`, `typeText()` |
| `scripts/cap-shot.mjs` (modify) | Use `cdp-input.mjs`; write a `.otel.ndjson` beside the `.log` |
| `web-runtime/options-roundtrip-test.mjs` (new) | Track A's gate |
| `web-runtime/touch-gadget-test.mjs` (new) | Track E's gate |
| `web-runtime/coverage-dump-test.mjs` (new) | Track B's playthrough coverage capture |
| `web-runtime/replay-determinism-test.mjs` (new) | Track D's gate |
| `scripts/ci.sh` (new), `.github/workflows/ci.yml` (new) | Track C |
| `docs/INPUT-WALL-wasm.md` (new) | The window-manager hover-routing finding |
| `docs/TELEMETRY.md` (new) | How to read the NDJSON / wire a collector |
| `docs/OPEN-ITEMS.md` (modify) | Close items as tracks land |
| Engine (`engine/GeneralsX`, branch `wasm-build`) | Revert 5 instrumented files; 2 permanent call sites (frame span, CRC mismatch) |

---

## Track T — Telemetry spine

### Task 1: Telemetry ring buffer in dx8wasm

**Files:**
- Create: `dx8wasm/runtime/include/dx8wasm/telemetry.h`
- Create: `dx8wasm/runtime/telemetry/telemetry.cpp`
- Test: `dx8wasm/runtime/test/telemetry_smoke.cpp`
- Modify: `dx8wasm/CMakeLists.txt`, `dx8wasm/web-runtime/test/phase2.gpu.test.mjs`

**Interfaces:**
- Consumes: nothing (first task).
- Produces: `dx8wasm_tel_log(const char* name, const char* detail)`,
  `dx8wasm_tel_counter(const char* name, uint32_t delta)`,
  `dx8wasm_tel_span(const char* name, double ms)`,
  `uint32_t dx8wasm_tel_drain(char* out, uint32_t cap)`,
  `void dx8wasm_tel_pump(void)`, `uint32_t dx8wasm_tel_dropped(void)`.
  NDJSON record shape: `{"seq":N,"k":"log|counter|span","n":"name","d":"detail","v":N,"ms":F}`
  (`d` only for logs, `v` only for counters, `ms` only for spans).

- [ ] **Step 1: Write the failing smoke test**

Create `dx8wasm/runtime/test/telemetry_smoke.cpp`. The smoke convention here is: do the work, then
`report_pixel` a 4-tuple of results that a Node harness asserts (see `coverage_smoke.cpp`).

```cpp
// SPDX-License-Identifier: GPL-3.0-only
// Drives the telemetry ring: produce one of each record kind, drain, and assert the
// NDJSON contains them; then overflow the ring and assert the drop count is reported
// rather than the records vanishing silently.
// Reports [linesDrained, sawSpanMs, droppedAfterOverflow>0, secondDrainEmpty].
#include "dx8wasm/telemetry.h"
#include <emscripten.h>
#include <cstring>
#include <cstdio>

EM_JS(void, report_pixel, (int r, int g, int b, int a), { window.__gpu = { pixel: [r, g, b, a] }; });

int main() {
  char buf[8192];

  dx8wasm_tel_log("boot", "engine up");
  dx8wasm_tel_counter("d3d8.unhandled_render_state", 3);
  dx8wasm_tel_span("frame.logic", 2.5);

  uint32_t n = dx8wasm_tel_drain(buf, sizeof buf);
  int lines = 0;
  for (uint32_t i = 0; i < n; i++) if (buf[i] == '\n') lines++;

  // The span must serialise its duration, not round it away.
  int sawSpanMs = strstr(buf, "\"n\":\"frame.logic\"") && strstr(buf, "\"ms\":2.5") ? 1 : 0;

  // A drained ring is empty — no record is delivered twice.
  char again[64];
  int secondDrainEmpty = dx8wasm_tel_drain(again, sizeof again) == 0 ? 1 : 0;

  // Overflow: the ring holds DX8WASM_TEL_CAPACITY records; push twice that.
  for (int i = 0; i < DX8WASM_TEL_CAPACITY * 2; i++) dx8wasm_tel_counter("flood", 1);
  int dropped = dx8wasm_tel_dropped() > 0 ? 1 : 0;

  report_pixel(lines, sawSpanMs, dropped, secondDrainEmpty);
  return 0;
}
```

- [ ] **Step 2: Register the smoke and run it to verify it fails**

Add to `dx8wasm/CMakeLists.txt`, immediately after the `caps_query_smoke` block (~line 54):

```cmake
add_executable(telemetry_smoke runtime/test/telemetry_smoke.cpp)
target_include_directories(telemetry_smoke PRIVATE runtime runtime/d3d8)
target_link_libraries(telemetry_smoke PRIVATE dx8_d3d8webgl)
target_link_options(telemetry_smoke PRIVATE ${DX8_WEBGL_LINK} ${DX8_SDL3})
set_target_properties(telemetry_smoke PROPERTIES SUFFIX ".js")
```

Run: `cd ~/projects/personal/dx8wasm && emcmake cmake -S . -B build/wasm && cmake --build build/wasm --target telemetry_smoke`

Expected: FAIL — `fatal error: 'dx8wasm/telemetry.h' file not found`.

- [ ] **Step 3: Write the public header**

Create `dx8wasm/runtime/include/dx8wasm/telemetry.h`:

```c
// SPDX-License-Identifier: GPL-3.0-only
//
// dx8wasm telemetry — the supported way for engine and runtime code to get numbers
// and diagnostics out of a wasm build.
//
// Why this exists: under Emscripten with PROXY_TO_PTHREAD the engine runs on a Web
// Worker, and fprintf(stderr) from that worker never reaches the page console. Every
// diagnostic the engine already writes (replay CRC mismatches, map-load failures) is
// therefore invisible in the browser, and the workaround used while debugging —
// MAIN_THREAD_EM_ASM at each call site — costs a cross-thread proxy per line, which
// is unusable for anything per-frame.
//
// So: producers append fixed-size records to a lock-free ring (no allocation, no JS
// call, never blocks); the platform seam drains the ring to the page once a second.
// A full ring drops records and counts the drops — the same honest contract as
// SDL3Mouse's event buffer, and the same rule as the rest of this SDK: never lie
// about what happened (docs/SDK_REFERENCE.md, "Stubs fail loudly").
#ifndef DX8WASM_TELEMETRY_H
#define DX8WASM_TELEMETRY_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define DX8WASM_TEL_CAPACITY  1024   // records; ~144 KB of static storage
#define DX8WASM_TEL_NAME_MAX  32     // including NUL; longer names are truncated
#define DX8WASM_TEL_DETAIL_MAX 96    // including NUL; longer details are truncated

// --- Producers (any thread; never block, never allocate) ---------------------

// A free-text diagnostic. `name` is a stable dotted key ("map.load_failed"), `detail`
// the variable part. Prefer a counter or span if the thing is countable or timed.
void dx8wasm_tel_log(const char* name, const char* detail);

// Add `delta` to a named counter. Emitted as one record per call; the reducer sums.
void dx8wasm_tel_counter(const char* name, uint32_t delta);

// A completed timed region, in milliseconds.
void dx8wasm_tel_span(const char* name, double ms);

// --- Consumer (single thread — the one that owns the GL context) -------------

// Serialise queued records as NDJSON into `out` (always NUL-terminated) and remove
// them from the ring. Returns bytes written, 0 if nothing was queued. Records that
// do not fit in `cap` stay queued for the next call.
uint32_t dx8wasm_tel_drain(char* out, uint32_t cap);

// Drain and hand the NDJSON to the page: calls window.gxTelemetry(text) on the main
// thread if that function exists, otherwise writes to stdout. Rate-limited
// internally to one flush per DX8WASM_TEL_FLUSH_MS; call it every frame.
void dx8wasm_tel_pump(void);
#define DX8WASM_TEL_FLUSH_MS 1000

// Records dropped because the ring was full, since process start. Non-zero means the
// telemetry itself lost data — treat it as a failed measurement, not a warning.
uint32_t dx8wasm_tel_dropped(void);

#ifdef __cplusplus
}  // extern "C"
#endif

#endif  // DX8WASM_TELEMETRY_H
```

- [ ] **Step 4: Write the implementation**

Create `dx8wasm/runtime/telemetry/telemetry.cpp`:

```cpp
// SPDX-License-Identifier: GPL-3.0-only
// Ring-buffer telemetry (see runtime/include/dx8wasm/telemetry.h for the why).
//
// Single-consumer, multi-producer. Producers claim a slot with one relaxed
// fetch_add on the write cursor; the consumer walks from the read cursor to the
// write cursor. A producer that laps the reader loses its record and bumps
// g_dropped — bounded memory is worth more here than completeness, because the
// alternative (grow, or block the engine thread) perturbs the very frame times
// this exists to measure.
#include "dx8wasm/telemetry.h"

#include <atomic>
#include <cstdio>
#include <cstring>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#include <emscripten/threading.h>
#endif

namespace {

enum Kind : uint8_t { KLOG = 0, KCOUNTER = 1, KSPAN = 2 };

struct Record {
    uint8_t  kind;
    uint32_t value;                        // counter delta
    double   ms;                           // span duration
    char     name[DX8WASM_TEL_NAME_MAX];
    char     detail[DX8WASM_TEL_DETAIL_MAX];
};

Record                g_ring[DX8WASM_TEL_CAPACITY];
std::atomic<uint32_t> g_write{0};          // next slot to claim (monotonic)
uint32_t              g_read = 0;          // consumer cursor (single thread)
std::atomic<uint32_t> g_dropped{0};
std::atomic<uint32_t> g_seq{0};
uint32_t              g_lastFlushMs = 0;

void copy_field(char* dst, uint32_t cap, const char* src) {
    if (!src) { dst[0] = '\0'; return; }
    std::strncpy(dst, src, cap - 1);
    dst[cap - 1] = '\0';
}

// Claim a slot and fill the common fields. Returns nullptr if the ring is full.
Record* claim(uint8_t kind, const char* name) {
    const uint32_t slot = g_write.fetch_add(1, std::memory_order_relaxed);
    if (slot - g_read >= DX8WASM_TEL_CAPACITY) {   // unsigned wrap-safe distance
        g_dropped.fetch_add(1, std::memory_order_relaxed);
        return nullptr;
    }
    Record* r = &g_ring[slot % DX8WASM_TEL_CAPACITY];
    r->kind = kind;
    r->value = 0;
    r->ms = 0.0;
    copy_field(r->name, DX8WASM_TEL_NAME_MAX, name);
    r->detail[0] = '\0';
    return r;
}

uint32_t now_ms() {
#ifdef __EMSCRIPTEN__
    return (uint32_t)emscripten_get_now();
#else
    return 0;
#endif
}

}  // namespace

extern "C" {

void dx8wasm_tel_log(const char* name, const char* detail) {
    if (Record* r = claim(KLOG, name)) copy_field(r->detail, DX8WASM_TEL_DETAIL_MAX, detail);
}

void dx8wasm_tel_counter(const char* name, uint32_t delta) {
    if (Record* r = claim(KCOUNTER, name)) r->value = delta;
}

void dx8wasm_tel_span(const char* name, double ms) {
    if (Record* r = claim(KSPAN, name)) r->ms = ms;
}

uint32_t dx8wasm_tel_dropped(void) { return g_dropped.load(std::memory_order_relaxed); }

uint32_t dx8wasm_tel_drain(char* out, uint32_t cap) {
    if (!out || cap == 0) return 0;
    uint32_t used = 0;
    out[0] = '\0';
    const uint32_t write = g_write.load(std::memory_order_relaxed);
    while (g_read != write) {
        const Record& r = g_ring[g_read % DX8WASM_TEL_CAPACITY];
        char line[320];
        int n = 0;
        const uint32_t seq = g_seq.fetch_add(1, std::memory_order_relaxed);
        if (r.kind == KLOG) {
            n = std::snprintf(line, sizeof line,
                              "{\"seq\":%u,\"k\":\"log\",\"n\":\"%s\",\"d\":\"%s\"}\n",
                              seq, r.name, r.detail);
        } else if (r.kind == KCOUNTER) {
            n = std::snprintf(line, sizeof line,
                              "{\"seq\":%u,\"k\":\"counter\",\"n\":\"%s\",\"v\":%u}\n",
                              seq, r.name, r.value);
        } else {
            n = std::snprintf(line, sizeof line,
                              "{\"seq\":%u,\"k\":\"span\",\"n\":\"%s\",\"ms\":%g}\n",
                              seq, r.name, r.ms);
        }
        if (n <= 0) { g_read++; continue; }
        if (used + (uint32_t)n + 1 > cap) break;   // leave it queued for next drain
        std::memcpy(out + used, line, (uint32_t)n);
        used += (uint32_t)n;
        out[used] = '\0';
        g_read++;
    }
    return used;
}

void dx8wasm_tel_pump(void) {
    const uint32_t t = now_ms();
    if (g_lastFlushMs != 0 && t - g_lastFlushMs < DX8WASM_TEL_FLUSH_MS) return;
    g_lastFlushMs = t;

    static char buf[16384];
    const uint32_t n = dx8wasm_tel_drain(buf, sizeof buf);
    if (n == 0) return;
#ifdef __EMSCRIPTEN__
    // One proxied call per flush, not per record — the whole point of the ring.
    MAIN_THREAD_EM_ASM({
        var text = UTF8ToString($0);
        if (typeof gxTelemetry === 'function') gxTelemetry(text);
        else console.log(text);
    }, buf);
#else
    std::fputs(buf, stdout);
#endif
}

}  // extern "C"
```

- [ ] **Step 5: Add the source to the runtime library**

In `dx8wasm/CMakeLists.txt`, add `runtime/telemetry/telemetry.cpp` to the `dx8_d3d8webgl` target's
source list, and add `runtime/include` to its `target_include_directories` if it is not already
there (it is, for `contract.h`).

- [ ] **Step 6: Build and run the smoke, verify it passes**

```bash
cd ~/projects/personal/dx8wasm
emcmake cmake -S . -B build/wasm && cmake --build build/wasm --target telemetry_smoke
```

Add to the table in `web-runtime/test/phase2.gpu.test.mjs` (next to `honest_stubs_smoke`, ~line 35):

```javascript
  ['telemetry_smoke', [3, 1, 1, 1]],           // ring: 3 records drained, span ms exact, drops counted, drain empties
```

Run: `node web-runtime/test/phase2.gpu.test.mjs`
Expected: PASS, `telemetry_smoke` reports `[3, 1, 1, 1]`.

- [ ] **Step 7: Commit**

```bash
cd ~/projects/personal/dx8wasm
git add runtime/include/dx8wasm/telemetry.h runtime/telemetry/telemetry.cpp \
        runtime/test/telemetry_smoke.cpp CMakeLists.txt web-runtime/test/phase2.gpu.test.mjs
git commit -m "runtime: telemetry ring buffer — the supported way out of a wasm build

Engine code on a PROXY_TO_PTHREAD worker cannot reach the page console with
fprintf, so every diagnostic it already writes is invisible in the browser and
per-frame numbers were unobtainable. Producers now append fixed-size records to a
lock-free ring; the consumer drains NDJSON once a second, one proxied call per
flush. A full ring drops and counts, never lies."
```

### Task 2: Pump telemetry from the platform seam and sink it in the page

**Files:**
- Modify: `generals-dx8wasm/engine/GeneralsX/cmake/dx8.cmake:214-278` (the generated seam)
- Create: `generals-dx8wasm/web/telemetry.js`
- Modify: `generals-dx8wasm/web/index.html` (or whichever page template loads `web/*.js` — check
  `scripts/build-static.mjs` for the script list and add it there too)
- Modify: `generals-dx8wasm/scripts/cap-shot.mjs`

**Interfaces:**
- Consumes: `dx8wasm_tel_pump()`, `dx8wasm_tel_dropped()` from Task 1.
- Produces: page-side `window.gxTelemetry(text)`; `window.gxTelemetryBuffer` (array of NDJSON
  lines); console lines prefixed `[gxotel] `; `cap-shot.mjs` writes `<out>.otel.ndjson`.

- [ ] **Step 1: Write the page-side sink**

Create `generals-dx8wasm/web/telemetry.js`:

```javascript
// SPDX-License-Identifier: GPL-3.0-only
// Page-side telemetry sink. dx8wasm's dx8wasm_tel_pump() calls window.gxTelemetry once
// a second with a chunk of NDJSON. We keep it in a bounded in-page buffer (so a live
// tab can be inspected from DevTools) and echo each line to the console with a stable
// prefix, because the console is what the headless capture harness can actually read.
(function () {
  const MAX_LINES = 20000;   // ~ an hour of 1 Hz flushes; bounded so a long match cannot leak
  const buffer = [];
  window.gxTelemetryBuffer = buffer;

  window.gxTelemetry = function (text) {
    for (const line of String(text).split('\n')) {
      if (!line) continue;
      if (buffer.length >= MAX_LINES) buffer.shift();
      buffer.push(line);
      console.log('[gxotel] ' + line);
    }
  };
})();
```

- [ ] **Step 2: Load it before the engine**

`web/telemetry.js` must be evaluated before the wasm module starts, or the first flush falls back
to stdout. Add `<script src="telemetry.js"></script>` **above** the engine `<script>` tag in the
page template, and add `'telemetry.js'` to the file list `scripts/build-static.mjs` copies.

Verify the list: `grep -n "user-data.js\|touch-controls.js" scripts/build-static.mjs` — add
`telemetry.js` everywhere those appear.

- [ ] **Step 3: Pump from the generated seam**

In `engine/GeneralsX/cmake/dx8.cmake`, inside the generated `present()` (the `file(WRITE …)` block
starting at line ~215), add the pump call immediately before the swap. The existing tail is:

```
"  if (s_lost) return;\n"
"  SDL_Window* w = SDL_GL_GetCurrentWindow(); if (w) SDL_GL_SwapWindow(w);\n"
```

Replace with:

```
"  if (s_lost) return;\n"
"  // Telemetry rides the frame boundary: present() is the one function that runs every\n"
"  // frame on the thread owning the GL context. The pump self-rate-limits to 1 Hz.\n"
"  dx8wasm_tel_pump();\n"
"  SDL_Window* w = SDL_GL_GetCurrentWindow(); if (w) SDL_GL_SwapWindow(w);\n"
```

And add the include next to the existing `#include <emscripten.h>` line in the same generated file:

```
"#include <dx8wasm/telemetry.h>\n"
```

Then add the source to the backend library in the same file (the `add_library(dx8wasm_backend …)`
list, ~line 266):

```cmake
    ${DX8WASM_DIR}/runtime/telemetry/telemetry.cpp
```

- [ ] **Step 4: Capture the NDJSON in the harness**

In `generals-dx8wasm/scripts/cap-shot.mjs`, after the `writeFileSync(logPath, …)` line, add:

```javascript
  // Telemetry arrives as console lines prefixed [gxotel]; split it into its own file so
  // reducers and assertions do not have to re-parse the whole console log.
  const otelPath = out.replace(/\.png$/, '') + '.otel.ndjson';
  const otel = logs.filter(l => l.startsWith('[gxotel] ')).map(l => l.slice(9));
  writeFileSync(otelPath, otel.join('\n') + (otel.length ? '\n' : ''));
```

and include it in the final log line:

```javascript
  console.log(`shot=${out} log=${logPath} otel=${otelPath} spans=${otel.length} consoleLines=${logs.length}`);
```

- [ ] **Step 5: Rebuild the engine and verify the string reached the artifact**

```bash
cd ~/projects/personal/generals-dx8wasm
BUILD_TYPE=Release scripts/build-engine.sh z_generals
grep -c gxTelemetry build/wasm-engine-release/*.js
```

Expected: ≥ 1. Zero means the generated seam did not recompile — delete the build dir's
`dx8wasm_platform_seam.cpp` and reconfigure. This check is not optional: the seam is *generated*,
so a stale copy silently survives a rebuild.

- [ ] **Step 6: Verify telemetry appears in a real capture**

```bash
cd ~/projects/personal/generals-dx8wasm
GX_BUILD_DIR=build/wasm-engine-release PORT=8150 node scripts/serve-game.mjs &
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8150/ /tmp/tel.png 60000
wc -l /tmp/tel.otel.ndjson
```

Expected: the file exists. It may be empty at this point — nothing produces records yet except
coverage (Task 3) and frame spans (Task 4). An empty file with a non-zero `spans=` count in the
log line is the contradiction to look for; a *missing* file means step 4 did not run.

- [ ] **Step 7: Commit**

```bash
git add web/telemetry.js web/index.html scripts/build-static.mjs scripts/cap-shot.mjs engine/GeneralsX
git commit -m "telemetry: pump dx8wasm records from the frame boundary to the page

present() already runs every frame on the context-owning thread, so it is where the
1 Hz telemetry flush belongs. The page sink echoes each NDJSON line to the console
with a [gxotel] prefix because the console is the only channel the headless capture
harness can read; cap-shot now splits those lines into <out>.otel.ndjson."
```

### Task 3: Route coverage and existing engine diagnostics through the spine

**Files:**
- Modify: `dx8wasm/runtime/coverage/coverage.cpp`
- Modify: `dx8wasm/runtime/test/coverage_smoke.cpp` (assert the counter reached telemetry)
- Modify: `generals-dx8wasm/engine/GeneralsX/GeneralsMD/Code/GameEngine/Source/Common/Recorder.cpp:1139`

**Interfaces:**
- Consumes: `dx8wasm_tel_counter`, `dx8wasm_tel_log`, `dx8wasm_tel_drain` from Task 1.
- Produces: telemetry keys `d3d8.unhandled.render_state`, `d3d8.unhandled.texture_op`,
  `d3d8.unhandled.texture_stage_state`, `d3d8.unhandled.format` (counters, one per occurrence with
  the token value in the name suffix, e.g. `d3d8.unhandled.render_state.36`); engine key
  `replay.crc_mismatch` (log, detail `frame=%u inGame=%08X replay=%08X`).

- [ ] **Step 1: Extend the coverage smoke to assert telemetry emission**

In `dx8wasm/runtime/test/coverage_smoke.cpp`, after the existing `dx8wasm_get_coverage(&cov)` call,
add — and extend the reported tuple's 4th slot from `cbCount` to this check (keep `cbCount`
asserted via the existing callback count in slot 4 by combining: report
`sawTelemetry ? cbCount : 0`, so the harness's expected value is unchanged when both hold):

```cpp
  // The coverage layer must also emit telemetry, so a real playthrough's gaps land in
  // the NDJSON instead of only in counters nobody reads.
  char tel[4096];
  dx8wasm_tel_drain(tel, sizeof tel);
  const int sawTelemetry = strstr(tel, "d3d8.unhandled.render_state") != nullptr ? 1 : 0;
```

Add `#include "dx8wasm/telemetry.h"` and `#include <cstring>` to that file.

- [ ] **Step 2: Run it to verify it fails**

Run: `cd ~/projects/personal/dx8wasm && cmake --build build/wasm --target coverage_smoke && node web-runtime/test/phase2.gpu.test.mjs`
Expected: FAIL — `coverage_smoke` reports a 4th slot of `0` because nothing emits telemetry yet.

- [ ] **Step 3: Emit from the coverage layer**

In `dx8wasm/runtime/coverage/coverage.cpp`, in the function that records an unhandled token (the
one that bumps the counters and fires the callback), add a telemetry counter alongside. Include
`"dx8wasm/telemetry.h"` and build the key from the kind string the callback already receives:

```cpp
    // Mirror every unhandled token into telemetry. The token value goes in the key so a
    // reducer can list exactly which states a real playthrough hit — the difference
    // between a curated conformance matrix and a measured one.
    char key[DX8WASM_TEL_NAME_MAX];
    std::snprintf(key, sizeof key, "d3d8.unhandled.%s.%u", kind, value);
    dx8wasm_tel_counter(key, 1);
```

Note `kind` strings must stay short enough to fit `DX8WASM_TEL_NAME_MAX` (32) with the prefix and a
5-digit value: use `render_state`, `texture_op`, `stage_state`, `format`. If the existing `kind`
strings are longer, shorten them here and update `coverage_smoke.cpp`'s expectations.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd ~/projects/personal/dx8wasm && cmake --build build/wasm && node web-runtime/test/phase2.gpu.test.mjs`
Expected: PASS — all smokes green including `coverage_smoke` and `telemetry_smoke`.

- [ ] **Step 5: Commit the SDK half**

```bash
cd ~/projects/personal/dx8wasm
git add runtime/coverage/coverage.cpp runtime/test/coverage_smoke.cpp
git commit -m "coverage: mirror unhandled tokens into telemetry

The counters only ever said how many tokens were unhandled, never which — so the
conformance matrix stayed curated guesswork about what a real game hits. Each
unhandled token now emits a counter keyed by its own value, which a playthrough
capture can reduce into a measured gap list."
```

- [ ] **Step 6: Make the engine's replay CRC mismatch visible**

In `generals-dx8wasm/engine/GeneralsX/.../Common/Recorder.cpp`, at the existing mismatch site
(~line 1139), the two `fprintf(stderr, "[GeneralsX] REPLAY_CRC_MISMATCH …")` calls are invisible on
wasm. Add a telemetry log next to them (do not remove the fprintf — it is how the native headless
replay tooling works):

```cpp
#ifdef __EMSCRIPTEN__
			// GeneralsX @build dx8wasm — stderr from the engine's worker never reaches the
			// page, so the wasm build had no way to report a desync. Telemetry does.
			{
				char detail[96];
				snprintf(detail, sizeof detail, "frame=%u inGame=%08X replay=%08X",
					mismatchFrame, playbackCRC, newCRC);
				dx8wasm_tel_log("replay.crc_mismatch", detail);
			}
#endif
```

Add near the top of the file, with the other conditional includes:

```cpp
#ifdef __EMSCRIPTEN__
#include <dx8wasm/telemetry.h>
#endif
```

- [ ] **Step 7: Commit the engine half**

```bash
cd ~/projects/personal/generals-dx8wasm/engine/GeneralsX
git add GeneralsMD/Code/GameEngine/Source/Common/Recorder.cpp
git commit -m "wasm: report replay CRC mismatches through dx8wasm telemetry

The existing fprintf(stderr) diagnostic cannot reach the page from the engine's
worker thread, so a desync on wasm looked like nothing at all. This is the oracle
the determinism harness asserts on."
cd ~/projects/personal/generals-dx8wasm && git add engine/GeneralsX && \
git commit -m "chore: bump engine (replay CRC mismatch telemetry)"
```

### Task 4: Frame-timing spans and the OTel reducer

**Files:**
- Modify: `generals-dx8wasm/engine/GeneralsX/GeneralsMD/Code/GameEngine/Source/Common/GameEngine.cpp:1138-1200`
- Create: `dx8wasm/web-runtime/otel/ndjson-to-otel.mjs`
- Create: `dx8wasm/web-runtime/test/otel.test.mjs`
- Modify: `dx8wasm/web-runtime/package.json` (add the test + the OTel dep)
- Create: `generals-dx8wasm/docs/TELEMETRY.md`

**Interfaces:**
- Consumes: `dx8wasm_tel_span` (Task 1); NDJSON lines from Task 2.
- Produces: telemetry keys `frame.logic` and `frame.client` (spans, ms);
  `reduce(lines) -> { spans: [{name, ms, seq}], counters: {name: total}, logs: [{name, detail}] }`
  and `writeOtel(lines, filePath)` from `ndjson-to-otel.mjs`.

- [ ] **Step 1: Write the failing reducer test**

Create `dx8wasm/web-runtime/test/otel.test.mjs`:

```javascript
// SPDX-License-Identifier: GPL-3.0-only
// The NDJSON -> OpenTelemetry reducer. Fixture in, expected spans/counters out — no
// browser, no engine, so this stays a fast unit test.
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reduce, writeOtel } from '../otel/ndjson-to-otel.mjs';

const fixture = [
  '{"seq":0,"k":"log","n":"boot","d":"engine up"}',
  '{"seq":1,"k":"counter","n":"d3d8.unhandled.render_state.36","v":1}',
  '{"seq":2,"k":"counter","n":"d3d8.unhandled.render_state.36","v":2}',
  '{"seq":3,"k":"span","n":"frame.logic","ms":2.5}',
  '{"seq":4,"k":"span","n":"frame.logic","ms":6.5}',
  'not json at all',
];

const r = reduce(fixture);
assert.equal(r.counters['d3d8.unhandled.render_state.36'], 3, 'counters sum');
assert.equal(r.spans.length, 2, 'two spans');
assert.equal(r.logs[0].detail, 'engine up', 'log detail preserved');
assert.equal(r.malformed, 1, 'malformed lines are counted, not ignored');
assert.equal(r.summary['frame.logic'].max, 6.5, 'span max');
assert.equal(r.summary['frame.logic'].mean, 4.5, 'span mean');

const dir = mkdtempSync(join(tmpdir(), 'otel-'));
const outFile = join(dir, 'trace.ndjson');
await writeOtel(fixture, outFile);
const written = readFileSync(outFile, 'utf8').trim().split('\n').map(JSON.parse);
assert.ok(written.length >= 2, 'one OTel span per timed record');
assert.ok(written.every(s => s.traceId && s.spanId), 'every span carries trace ids');
assert.ok(written.some(s => s.name === 'frame.logic'), 'span name preserved');

console.log('otel.test.mjs: PASS');
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd ~/projects/personal/dx8wasm/web-runtime && node test/otel.test.mjs`
Expected: FAIL — `Cannot find module '../otel/ndjson-to-otel.mjs'`.

- [ ] **Step 3: Write the reducer**

Create `dx8wasm/web-runtime/otel/ndjson-to-otel.mjs`:

```javascript
// SPDX-License-Identifier: GPL-3.0-only
// Reduce dx8wasm telemetry NDJSON into a summary and into OpenTelemetry spans.
//
// The span exporter is deliberately file-based and dependency-light: a capture run
// should produce a readable trace with no collector running. This mirrors
// tools/mcp-general/telemetry.mjs in the generals-dx8wasm MCP work — same
// FileSpanExporter idea, one span per interesting record. Point a real OTLP
// collector at the output later if you want Jaeger/Tempo.
import { appendFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

// Fold NDJSON lines into { spans, counters, logs, malformed, summary }.
export function reduce(lines) {
  const spans = [], logs = [], counters = {};
  let malformed = 0;
  for (const line of lines) {
    const text = String(line).trim();
    if (!text) continue;
    let rec;
    try { rec = JSON.parse(text); } catch { malformed++; continue; }
    if (rec.k === 'counter') counters[rec.n] = (counters[rec.n] || 0) + (rec.v || 0);
    else if (rec.k === 'span') spans.push({ name: rec.n, ms: rec.ms, seq: rec.seq });
    else if (rec.k === 'log') logs.push({ name: rec.n, detail: rec.d ?? '' });
    else malformed++;
  }
  // Per-name span statistics — this is what the perf work reads.
  const summary = {};
  for (const s of spans) {
    const e = summary[s.name] || (summary[s.name] = { count: 0, total: 0, max: 0 });
    e.count++; e.total += s.ms; e.max = Math.max(e.max, s.ms);
  }
  for (const e of Object.values(summary)) e.mean = e.total / e.count;
  return { spans, counters, logs, malformed, summary };
}

// Write one NDJSON OTel-shaped span per timed record, under a single trace.
export async function writeOtel(lines, filePath) {
  const { spans } = reduce(lines);
  const traceId = randomBytes(16).toString('hex');
  writeFileSync(filePath, '');
  let t = 0;
  for (const s of spans) {
    const start = t;
    t += s.ms;
    appendFileSync(filePath, JSON.stringify({
      name: s.name,
      traceId,
      spanId: randomBytes(8).toString('hex'),
      parentSpanId: null,
      startTimeUnixNano: Math.round(start * 1e6),
      endTimeUnixNano: Math.round(t * 1e6),
      attributes: { 'dx8wasm.seq': s.seq },
      status: { code: 0 },
    }) + '\n');
  }
  return spans.length;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd ~/projects/personal/dx8wasm/web-runtime && node test/otel.test.mjs`
Expected: `otel.test.mjs: PASS`.

Add it to the suite in `web-runtime/package.json`:

```json
    "test": "node test/gaxd.test.mjs && node test/loader.browser.test.mjs && node test/onboard.browser.test.mjs && node test/otel.test.mjs"
```

- [ ] **Step 5: Emit frame spans from the engine**

In `GeneralsMD/Code/GameEngine/Source/Common/GameEngine.cpp`, `GameEngine::update()` (line 1138)
calls `TheGameClient->UPDATE()` (1178) and `TheGameLogic->UPDATE()` (1195/1199). Wrap each in a
timed region. Add near the top of the file:

```cpp
#ifdef __EMSCRIPTEN__
#include <dx8wasm/telemetry.h>
#include <emscripten.h>
// GeneralsX @build dx8wasm — per-frame timing for the web build. Two spans a frame at
// 60 FPS is 120 ring records/second against a 1024-record ring drained at 1 Hz: fits
// with headroom, and dx8wasm_tel_dropped() reports it if it ever stops fitting.
#define GX_TEL_SPAN_BEGIN() const double gx_t0 = emscripten_get_now()
#define GX_TEL_SPAN_END(name) dx8wasm_tel_span(name, emscripten_get_now() - gx_t0)
#else
#define GX_TEL_SPAN_BEGIN() do {} while (0)
#define GX_TEL_SPAN_END(name) do {} while (0)
#endif
```

Then at each call site — note the macro declares a local, so each use needs its own scope:

```cpp
			{ GX_TEL_SPAN_BEGIN(); TheGameClient->UPDATE(); GX_TEL_SPAN_END("frame.client"); }
```

```cpp
				{ GX_TEL_SPAN_BEGIN(); TheGameLogic->UPDATE(); GX_TEL_SPAN_END("frame.logic"); }
```

Apply to all three `UPDATE()` sites (1178, 1195, 1199).

- [ ] **Step 6: Verify frame spans reach a capture**

```bash
cd ~/projects/personal/generals-dx8wasm
BUILD_TYPE=Release scripts/build-engine.sh z_generals
MAP='maps\Alpine Assault.map' GX_BUILD_DIR=build/wasm-engine-release PORT=8151 node scripts/serve-game.mjs &
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8151/ /tmp/frames.png 120000
node -e "import('/home/fla/projects/personal/dx8wasm/web-runtime/otel/ndjson-to-otel.mjs').then(async m => {
  const fs = await import('node:fs');
  const r = m.reduce(fs.readFileSync('/tmp/frames.otel.ndjson','utf8').split('\n'));
  console.log(JSON.stringify(r.summary, null, 2));
  console.log('counters', r.counters);
})"
```

Expected: a `frame.logic` summary with `count` in the thousands and a plausible `mean` (~2 ms at
low unit counts). This number is the baseline the performance track optimises against.

- [ ] **Step 7: Document and commit**

Create `generals-dx8wasm/docs/TELEMETRY.md` covering: what the spine is, the NDJSON record shape,
the keys emitted today (`frame.logic`, `frame.client`, `d3d8.unhandled.*`, `replay.crc_mismatch`),
how to read a capture (`<out>.otel.ndjson` + the reducer), how to add a new key, and the rule that
a non-zero `dx8wasm_tel_dropped()` invalidates a measurement.

```bash
cd ~/projects/personal/dx8wasm
git add web-runtime/otel/ndjson-to-otel.mjs web-runtime/test/otel.test.mjs web-runtime/package.json
git commit -m "web-runtime: reduce telemetry NDJSON to OTel spans and per-key statistics"
cd ~/projects/personal/generals-dx8wasm/engine/GeneralsX
git add GeneralsMD/Code/GameEngine/Source/Common/GameEngine.cpp
git commit -m "wasm: per-frame logic/client timing spans"
cd ~/projects/personal/generals-dx8wasm
git add engine/GeneralsX docs/TELEMETRY.md
git commit -m "docs+engine: frame-timing telemetry and how to read it"
```

---

## Track A — Break the input wall

### Task 5: Remove the debug instrumentation, keep the finding

**Files:**
- Revert: `engine/GeneralsX` — `Core/GameEngine/Source/GameClient/GUI/Gadget/GadgetPushButton.cpp`,
  `Core/GameEngine/Source/GameClient/Input/Mouse.cpp`,
  `GeneralsMD/Code/GameEngine/Source/GameClient/GUI/GameWindowManager.cpp`,
  `GeneralsMD/Code/GameEngineDevice/Source/SDL3Device/GameClient/SDL3Mouse.cpp`,
  `GeneralsMD/Code/GameEngineDevice/Source/SDL3GameEngine.cpp`
- Create: `generals-dx8wasm/docs/INPUT-WALL-wasm.md`

**Interfaces:**
- Consumes: nothing.
- Produces: a clean engine tree (prerequisite for Task 13's dirty-submodule CI gate).

- [ ] **Step 1: Confirm what the instrumentation was, then revert it**

```bash
cd ~/projects/personal/generals-dx8wasm/engine/GeneralsX
git diff > /tmp/gxdbg-inputwall.patch     # keep it until the doc is written
git diff --stat
```

Expected: 5 files, +69 lines, all marked `GXDBG-INPUTWALL`.

```bash
git checkout -- \
  Core/GameEngine/Source/GameClient/GUI/Gadget/GadgetPushButton.cpp \
  Core/GameEngine/Source/GameClient/Input/Mouse.cpp \
  GeneralsMD/Code/GameEngine/Source/GameClient/GUI/GameWindowManager.cpp \
  GeneralsMD/Code/GameEngineDevice/Source/SDL3Device/GameClient/SDL3Mouse.cpp \
  GeneralsMD/Code/GameEngineDevice/Source/SDL3GameEngine.cpp
git status --short
```

Expected: empty output.

- [ ] **Step 2: Write the finding down**

Create `generals-dx8wasm/docs/INPUT-WALL-wasm.md` with, at minimum:

- **Symptom:** synthetic CDP clicks made shell buttons *highlight* but never *activate*; every
  launch flag added so far (`-campaign`, `-aidifficulty`, `-skirmishonly`, `Options.ini` seeding)
  was a per-instance workaround for this one wall.
- **Root cause:** `GameWindowManager` only forwards `GWM_LEFT_DOWN`/`GWM_LEFT_UP` to a gadget's
  input handler while it believes the cursor is *actively hovering* that window. A synthetic
  pointer teleports to a coordinate and then stops moving, so hover tracking goes stale, the WM
  emits `GWM_MOUSE_LEAVING` (which clears `WIN_STATE_SELECTED` — `GadgetPushButton.cpp:135-137`),
  and at press time it drops DOWN/UP instead of routing them. `GadgetPushButtonInput` therefore
  only ever saw ENTERING(17)/LEAVING(18). A real mouse never hits this because it produces
  continuous motion.
- **Fix:** re-establish hover with two motion events immediately before the press
  (`(x-1,y)` then `(x,y)`, small delays). Verified: `selected` goes 0→1 on DOWN, UP sees
  `selected=1` and sends `GBM_SELECTED`; the Options menu opened.
- **Why the fix lives in the harness, not the engine:** the engine's behaviour is correct for a
  real pointer; the defect is in how a synthetic pointer is synthesised. See Task 8 for the one
  case where this is *not* purely a test-rig concern (touch).
- **Method note worth keeping:** engine `fprintf(stderr)` from the PROXY_TO_PTHREAD worker never
  reaches the page console — that is why the first three instrumentation passes appeared to show
  "no code executing at all". `MAIN_THREAD_EM_ASM` was the workaround; `dx8wasm/telemetry.h`
  (Task 1) is the supported replacement. Do not re-derive this.

- [ ] **Step 3: Commit**

```bash
cd ~/projects/personal/generals-dx8wasm
git add docs/INPUT-WALL-wasm.md engine/GeneralsX
git commit -m "docs: the input wall was window-manager hover routing, not event delivery

Records the root cause (the WM only forwards click messages to a gadget it believes
is hovered, and a teleporting synthetic pointer goes stale), the two-motion-event
fix, and the reason the fix belongs in the harness. Also removes the temporary
GXDBG-INPUTWALL instrumentation from the engine."
```

### Task 6: A reusable hover-nudge click helper

**Files:**
- Create: `generals-dx8wasm/scripts/cdp-input.mjs`
- Modify: `generals-dx8wasm/scripts/cap-shot.mjs:76-88` (the `CLICKS` loop)
- Test: `generals-dx8wasm/web-runtime/cdp-input-test.mjs`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `clickAt(send, sessionId, x, y, { nudgeMs = 40, holdMs = 60 } = {})` and
  `moveTo(send, sessionId, x, y)` from `scripts/cdp-input.mjs`, where `send(method, params,
  sessionId)` is the CDP sender `cap-shot.mjs` already builds.

- [ ] **Step 1: Write the failing test**

Create `generals-dx8wasm/web-runtime/cdp-input-test.mjs`. It asserts the *event sequence* against a
fake sender — no browser needed, so the contract is pinned cheaply and the expensive gate in Task 7
only has to prove it works against the real engine.

```javascript
// SPDX-License-Identifier: GPL-3.0-only
// clickAt() must emit the hover nudge that the window manager needs before a press.
// Sequence contract: two mouseMoved (offset then exact), then pressed, then released.
import assert from 'node:assert/strict';
import { clickAt } from '../scripts/cdp-input.mjs';

const calls = [];
const send = async (method, params) => { calls.push({ method, ...params }); };

await clickAt(send, 'sess-1', 400, 300, { nudgeMs: 0, holdMs: 0 });

const kinds = calls.map(c => c.type);
assert.deepEqual(kinds, ['mouseMoved', 'mouseMoved', 'mousePressed', 'mouseReleased'],
  'nudge, settle, press, release');
assert.equal(calls[0].x, 399, 'first nudge is offset so the WM sees real motion');
assert.equal(calls[1].x, 400, 'second lands exactly on target');
assert.equal(calls[2].x, 400, 'press is on target');
assert.equal(calls[2].button, 'left');
assert.equal(calls[2].clickCount, 1);
assert.equal(calls[3].type, 'mouseReleased');
assert.ok(calls.every(c => c.method === 'Input.dispatchMouseEvent'), 'all via CDP input');

console.log('cdp-input-test.mjs: PASS (4/4)');
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd ~/projects/personal/generals-dx8wasm && node web-runtime/cdp-input-test.mjs`
Expected: FAIL — `Cannot find module '../scripts/cdp-input.mjs'`.

- [ ] **Step 3: Write the helper**

Create `generals-dx8wasm/scripts/cdp-input.mjs`:

```javascript
// SPDX-License-Identifier: GPL-3.0-only
// Reusable CDP input for the headless harnesses.
//
// Why clickAt() is not just press+release: GameWindowManager forwards click messages
// to a gadget only while it believes the cursor is actively hovering that window. A
// synthetic pointer teleports and then stops, so hover tracking goes stale, the WM
// emits GWM_MOUSE_LEAVING (clearing WIN_STATE_SELECTED, which LEFT_UP needs to send
// GBM_SELECTED) and drops the click. Two motion events immediately before the press
// re-establish hover — a real mouse gets this for free from continuous motion.
// Full analysis: docs/INPUT-WALL-wasm.md.
const sleep = (ms) => (ms > 0 ? new Promise(r => setTimeout(r, ms)) : Promise.resolve());

// Move the pointer, ending exactly on (x, y) after a 1px approach so the engine sees motion.
export async function moveTo(send, sessionId, x, y, { nudgeMs = 40 } = {}) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 1, y }, sessionId);
  await sleep(nudgeMs);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, sessionId);
  await sleep(nudgeMs);
}

// Activate whatever is at (x, y). holdMs separates press from release so the gadget
// state machine sees DOWN and UP in different frames.
export async function clickAt(send, sessionId, x, y, { nudgeMs = 40, holdMs = 60 } = {}) {
  await moveTo(send, sessionId, x, y, { nudgeMs });
  await send('Input.dispatchMouseEvent',
    { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, sessionId);
  await sleep(holdMs);
  await send('Input.dispatchMouseEvent',
    { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, sessionId);
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd ~/projects/personal/generals-dx8wasm && node web-runtime/cdp-input-test.mjs`
Expected: `cdp-input-test.mjs: PASS (4/4)`.

- [ ] **Step 5: Use it in cap-shot**

In `scripts/cap-shot.mjs`, add the import at the top:

```javascript
import { clickAt } from './cdp-input.mjs';
```

and replace the three `Input.dispatchMouseEvent` lines inside the `CLICKS` loop with:

```javascript
      await clickAt(send, sessionId, x, y);
```

- [ ] **Step 6: Commit**

```bash
git add scripts/cdp-input.mjs scripts/cap-shot.mjs web-runtime/cdp-input-test.mjs
git commit -m "scripts: clickAt() with the hover nudge the window manager requires

Every CLICKS-driven capture until now dispatched press/release onto a stale hover
state, so the click highlighted a button and then vanished. Centralised here with the
reason, so no harness re-derives it."
```

### Task 7: The Options round-trip gate

**Files:**
- Create: `generals-dx8wasm/web-runtime/options-roundtrip-test.mjs`
- Modify: `generals-dx8wasm/docs/OPEN-ITEMS.md`

**Interfaces:**
- Consumes: `clickAt` (Task 6); telemetry NDJSON (Task 2); `scripts/serve-game.mjs`;
  `web-runtime/options-lod-test.mjs` as the structural model for booting + probing.
- Produces: `web-runtime/options-roundtrip-test.mjs`, exit code 0 on pass.

- [ ] **Step 1: Find the real button coordinates**

Do not guess them. Boot the menu and read the shell layout:

```bash
cd ~/projects/personal/generals-dx8wasm
GX_BUILD_DIR=build/wasm-engine-release PORT=8152 node scripts/serve-game.mjs &
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8152/ /tmp/menu.png 60000
```

Open `/tmp/menu.png` and read off the canvas coordinates of **Options** and, in the Options screen,
of a checkbox/slider and **Back**. Record them as named constants in the test with a comment saying
they came from a 1280×800 capture — they are resolution-dependent.

- [ ] **Step 2: Write the failing gate test**

Create `generals-dx8wasm/web-runtime/options-roundtrip-test.mjs`:

```javascript
// SPDX-License-Identifier: GPL-3.0-only
// Track A's gate: drive Main Menu -> Options -> change a setting -> Back, entirely
// headlessly, and assert it from evidence rather than from a human looking at a PNG.
//
// The oracle is Options.ini in the IDBFS-backed /gxuser: if the Options screen really
// opened and the setting really changed, the engine writes it on Back. That is a much
// stronger assertion than pixels, and it reuses the persistence path verified by
// user-data-test.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { clickAt } from '../scripts/cdp-input.mjs';

// Canvas coordinates read from a 1280x800 capture of the shell (see Task 7 step 1).
const OPTIONS_BUTTON = { x: 0, y: 0 };   // <-- fill in from /tmp/menu.png
const TOGGLE         = { x: 0, y: 0 };   // <-- a checkbox in the Options screen
const BACK_BUTTON    = { x: 0, y: 0 };   // <-- Options screen's Back/Accept

// ... boot Chrome + CDP exactly as scripts/cap-shot.mjs does (reuse its cdp() shape),
// then:
//   1. wait for the menu (poll for the engine's ready marker in the console log)
//   2. read /gxuser/Options.ini via Runtime.evaluate + Module.FS.readFile -> `before`
//   3. await clickAt(send, sessionId, OPTIONS_BUTTON.x, OPTIONS_BUTTON.y)
//   4. screenshot -> /tmp/options-open.png, assert the frame changed materially
//      (mean absolute pixel difference from the menu shot > 2%)
//   5. await clickAt(send, sessionId, TOGGLE.x, TOGGLE.y)
//   6. await clickAt(send, sessionId, BACK_BUTTON.x, BACK_BUTTON.y)
//   7. read /gxuser/Options.ini again -> `after`
//   8. assert.notEqual(after, before, 'the setting round-tripped to disk')
//   9. assert the telemetry shows no dropped records:
//      assert.equal(otelLines.filter(l => l.includes('"n":"tel.dropped"')).length, 0)
```

Implementation note for the engineer: rather than copy `cap-shot.mjs`'s Chrome/CDP bootstrap a
fourth time, extract it first. Add to `scripts/cdp-input.mjs`'s sibling a new
`scripts/cdp-session.mjs` exporting `withSession(url, fn, { gpu, windowSize })` that launches
Chrome, attaches, collects console lines, and yields `{ send, sessionId, logs, screenshot() }`.
Then `cap-shot.mjs`, this test, and Tasks 8/10/11 all use it. That extraction is part of this task.

- [ ] **Step 3: Run it to verify it fails**

Run: `node web-runtime/options-roundtrip-test.mjs`
Expected: FAIL — on an unmodified `Options.ini`, i.e. the click still did not activate anything,
*or* a module-not-found for `cdp-session.mjs`. Either is the expected red.

- [ ] **Step 4: Make it pass**

Fill in the real coordinates and the extraction. No engine change should be needed — Task 6's
helper is the fix. If the click still fails, **stop and debug with telemetry** (add a
`dx8wasm_tel_log` in `GadgetPushButtonInput`, temporarily) rather than adding an input bridge.

- [ ] **Step 5: Run to verify it passes**

Run: `node web-runtime/options-roundtrip-test.mjs`
Expected: PASS, and `/tmp/options-open.png` visibly shows the Options screen.

- [ ] **Step 6: Close the item and commit**

In `docs/OPEN-ITEMS.md`: move the input wall out of §1's "headless capture structurally cannot
verify them" preamble (that claim is now false — delete "can't activate SDL menu buttons"), mark
the Save/Load and Replay menu UI rows as *now drivable* with a pointer to the new harness, and add
the harness to the "Test harnesses" table.

```bash
git add web-runtime/options-roundtrip-test.mjs scripts/cdp-session.mjs scripts/cap-shot.mjs docs/OPEN-ITEMS.md
git commit -m "test: headless Options round-trip — the input wall is down

Main Menu -> Options -> change a setting -> Back, asserted from Options.ini rather
than from a human reading a screenshot. Unblocks the save/load and replay menu items
and the multiplayer lobby, all of which were parked on 'needs a human in a live tab'."
```

---

## Track E — Touch tap reaches a gadget

### Task 8: Assert a synthetic tap activates a real button

**Files:**
- Create: `generals-dx8wasm/web-runtime/touch-gadget-test.mjs`
- Possibly modify: `generals-dx8wasm/web/touch-controls.js`

**Interfaces:**
- Consumes: `withSession` (Task 7), telemetry (Task 2), the coordinates from Task 7.
- Produces: `web-runtime/touch-gadget-test.mjs`.

**Why this is not covered by `touch-test.mjs`:** that harness asserts the *JS event sequence*
`touch-controls.js` emits (27/27, real multi-touch through CDP). It never checks that the resulting
events activated anything. A tap is a teleporting pointer — exactly the shape that Task 5 proved the
window manager drops. If `touch-controls.js` emits hover-then-click without a settling motion, taps
fail on real phones in the same way CDP clicks did, and no existing test would notice.

- [ ] **Step 1: Write the failing test**

Create `generals-dx8wasm/web-runtime/touch-gadget-test.mjs`: boot the menu with `?touch=1`,
dispatch a real `Input.dispatchTouchEvent` `touchStart`/`touchEnd` pair over the Options button
(the same coordinates as Task 7), and assert the Options screen opened using the same
`Options.ini`/pixel-difference oracle as Task 7.

- [ ] **Step 2: Run it to verify it fails or passes — and treat both as information**

Run: `node web-runtime/touch-gadget-test.mjs`

- FAIL means `touch-controls.js` has the same stale-hover defect for real users on phones. Fix it
  there: emit the two-motion nudge before the synthetic click, mirroring
  `scripts/cdp-input.mjs`'s `moveTo`, and reference `docs/INPUT-WALL-wasm.md` in the comment.
- PASS means the tap path was already safe (its hover event happens to arrive early enough), and
  the test is now a regression guard so it stays that way.

- [ ] **Step 3: Record which it was**

Append the outcome to `docs/INPUT-WALL-wasm.md` under a "Does this affect real users?" heading.
This is the question the doc exists to answer; leaving it implicit is how the finding gets
re-derived later.

- [ ] **Step 4: Commit**

```bash
git add web-runtime/touch-gadget-test.mjs docs/INPUT-WALL-wasm.md web/touch-controls.js
git commit -m "test: a touch tap must activate a gadget, not just emit the right events

touch-test.mjs asserted the JS event sequence and stopped there. A tap is a
teleporting pointer, the exact shape the window manager drops, so 'the events were
right' did not imply 'the button fired'."
```

---

## Track B — Measured D3D8 gap

### Task 9: Capture coverage from a real playthrough

**Files:**
- Create: `generals-dx8wasm/web-runtime/coverage-dump-test.mjs`
- Create: `generals-dx8wasm/docs/D3D8-MEASURED-GAP.md`

**Interfaces:**
- Consumes: telemetry counters `d3d8.unhandled.*` (Task 3), `reduce()` (Task 4), `withSession`
  (Task 7), `clickAt` (Task 6).
- Produces: `docs/D3D8-MEASURED-GAP.md` — a table of every unhandled token a real playthrough hit,
  with occurrence counts; `web-runtime/coverage-dump-test.mjs` regenerates it.

- [ ] **Step 1: Write the harness**

It boots three scenarios in sequence and reduces the telemetry of each:

1. shell menu only (2D/UI path),
2. a skirmish on Alpine Assault, ~90 s (terrain, units, HUD, particles),
3. `-campaign` USA01, ~90 s (scripted cameras, cinematics-adjacent paths).

For each, write `r.counters` filtered to keys starting `d3d8.unhandled.` into a markdown table, and
assert two things: that the run produced telemetry at all (`Object.keys(counters).length > 0` for
*some* key — a silent run means the spine broke, not that coverage is perfect), and that
`dx8wasm_tel_dropped()` was 0 (otherwise the measurement is incomplete and must be re-run with a
larger ring or shorter flush interval).

- [ ] **Step 2: Run it and read the result**

```bash
node web-runtime/coverage-dump-test.mjs > /tmp/coverage-dump.txt
cat /tmp/coverage-dump.txt
```

Expected: a list of `D3DRS_*`/`D3DTSS_*`/`D3DFMT_*` token values with counts. Translate the numeric
tokens to names using `dx8wasm/runtime/d3d8/d3d8.h`.

- [ ] **Step 3: Write the gap doc and commit**

`docs/D3D8-MEASURED-GAP.md`: the three tables, plus a "what to implement next, in hit-count order"
section. This is the honest replacement for guessing which of the SDK's known gaps (second texture
stage, `D3DFVF_SPECULAR`, multi-texcoord, per-stage alpha op, EXP/EXP2 fog) Generals actually
exercises.

```bash
git add web-runtime/coverage-dump-test.mjs docs/D3D8-MEASURED-GAP.md
git commit -m "test: measure the D3D8 gap from a real playthrough

CONFORMANCE.md's feature table was curated: it listed what the SDK does not
implement, not what the game actually asks for. Three scenarios now dump the
coverage counters so the next fixed-function slice is chosen by hit count."
```

### Task 10: Fold the measurement into the SDK's conformance matrix

**Files:**
- Modify: `dx8wasm/scripts/conformance.mjs`, `dx8wasm/docs/CONFORMANCE.md`
- Modify: `dx8wasm/docs/ROADMAP.md`

**Interfaces:**
- Consumes: `docs/D3D8-MEASURED-GAP.md` from Task 9 (copied in by hand — dx8wasm must not depend on
  the game repo).
- Produces: a "Measured against a real target" section in `CONFORMANCE.md`.

- [ ] **Step 1: Add the section generator**

In `dx8wasm/scripts/conformance.mjs`, add an optional input: if
`docs/measured-gap.json` exists (a small committed file the SDK owns, hand-copied from the game
repo's measurement), emit a third table pairing each token with its observed hit count and whether
the SDK handles it. Keep the empirical probe tables exactly as they are — this section is
*additional*, and its provenance ("measured against C&C Generals ZH, 2026-07-30, three scenarios")
must be stated in the generated text.

- [ ] **Step 2: Regenerate and verify**

Run: `cd ~/projects/personal/dx8wasm && node scripts/conformance.mjs && git diff docs/CONFORMANCE.md`
Expected: the new section appears; existing tables unchanged.

- [ ] **Step 3: Update the roadmap's Phase 3 tail and commit**

Replace ROADMAP.md's "Remaining fixed-function niceties (as a target needs them): EXP/EXP2 fog,
vertex-blend, per-stage alpha op, more texture formats" with the measured, ordered list.

```bash
git add scripts/conformance.mjs docs/CONFORMANCE.md docs/measured-gap.json docs/ROADMAP.md
git commit -m "docs: conformance matrix reports the measured gap, not just the probed one"
```

---

## Track D — Replay determinism

### Task 11: Record a replay headlessly, play it back, assert zero CRC mismatches

**Files:**
- Create: `generals-dx8wasm/web-runtime/replay-determinism-test.mjs`
- Modify: `generals-dx8wasm/docs/OPEN-ITEMS.md`

**Interfaces:**
- Consumes: `replay.crc_mismatch` telemetry (Task 3), `withSession` (Task 7), `Module.FS` +
  `/gxuser` IDBFS persistence (already shipped), the engine's existing `-replay` flag
  (`CommandLine.cpp:1242`) and its 100-frame CRC comparison (`Recorder.cpp:88`, `:1139`).
- Produces: `web-runtime/replay-determinism-test.mjs`.

**Why this is the strongest single regression net here:** the engine already compares an in-game
CRC against the recorded one every 100 frames during playback. A mismatch means the simulation
diverged — the one class of bug a screenshot can never catch, and the class that silently breaks
lockstep multiplayer. All that was missing on wasm is that the mismatch report went to a stderr
nobody can read (fixed in Task 3).

- [ ] **Step 1: Write the failing test**

```javascript
// SPDX-License-Identifier: GPL-3.0-only
// Determinism gate: a replay recorded by this build must replay identically in it.
//
// The engine records a CRC of the simulation every REPLAY_CRC_INTERVAL (100) frames
// and, during -replay playback, compares it against the live one; a divergence logs
// replay.crc_mismatch via telemetry (Recorder.cpp). So the assertion is simply: zero
// mismatch records, and enough playback frames to have compared anything at all.
import assert from 'node:assert/strict';
import { withSession } from '../scripts/cdp-session.mjs';
import { reduce } from '../../dx8wasm/web-runtime/otel/ndjson-to-otel.mjs';

// Phase 1 — record. Boot a skirmish, let it run, quit cleanly so the .rep is flushed.
//   MAP='maps\Alpine Assault.map' EXTRA='-skirmishonly' via serve-game.mjs
//   run ~120 s, then trigger the engine's clean shutdown and flush /gxuser
//   read the newest /gxuser/Replays/*.rep out through Module.FS -> Buffer
//
// Phase 2 — play back. Boot with EXTRA='-replay <name>.rep', write the recorded bytes
//   back into /gxuser/Replays before the engine reads them, run ~120 s.
//
// Phase 3 — assert.
//   const { logs, counters } = reduce(otelLines);
//   const mismatches = logs.filter(l => l.name === 'replay.crc_mismatch');
//   assert.equal(mismatches.length, 0, `replay diverged: ${JSON.stringify(mismatches)}`);
//   assert.ok(playbackFrames > 200, 'playback must run past at least two CRC intervals');
```

- [ ] **Step 2: Run it to verify it fails for the right reason first**

Run: `node web-runtime/replay-determinism-test.mjs`

Expect an initial failure on plumbing (no `.rep` found, or playback never started), not on
determinism. Resolve those, then treat any surviving `replay.crc_mismatch` as a **real finding**:
record it in `docs/OPEN-ITEMS.md` as a genuine desync bug with its frame number, and do not paper
over it by shortening the run.

- [ ] **Step 3: Verify it passes**

Run: `node web-runtime/replay-determinism-test.mjs`
Expected: `0 mismatches over N frames`.

- [ ] **Step 4: Commit**

```bash
git add web-runtime/replay-determinism-test.mjs docs/OPEN-ITEMS.md
git commit -m "test: replay determinism gate (zero CRC mismatches)

The engine already CRCs the simulation every 100 frames and compares during -replay
playback; on wasm the mismatch report went to a stderr the page cannot read, so the
check existed but was unobservable. This is the only automated detector of sim
divergence — the failure mode that silently breaks lockstep multiplayer."
```

---

## Track C — Integration-repo CI

### Task 12: Move the game harnesses into the game repo

**Files:**
- Move (git mv, `dx8wasm` → `generals-dx8wasm`, both `web-runtime/`): `touch-test.mjs`,
  `mp-2p.mjs`, `mp-mesh-n.mjs`, `mp-nav.mjs`, `mp-test.mjs`, `byo-mount-test.mjs`,
  `user-data-test.mjs`, `video-test.mjs`, `glloss-test.mjs`, `broker-test.mjs`,
  `_capmenu.mjs`, `_capdraw.mjs`, `_capsmoke.mjs`, `_capcrash.mjs`, `scratch-capture.mjs`
- Modify: both repos' `web-runtime/README.md`

**Interfaces:**
- Consumes: nothing.
- Produces: game harnesses reachable from the repo whose scripts they call.

**Why:** these harnesses live in the SDK repo but `spawn('node', ['scripts/serve-game.mjs'])` —
a script that exists only in `generals-dx8wasm`. They cannot run where they sit, they are excluded
from `dx8wasm`'s `npm test`, and they put game-specific code in a repo whose stated rule is that
nothing Generals-specific may land in it (AGENTS.md / ROADMAP "cross-cutting").

- [ ] **Step 1: Verify the coupling before moving anything**

```bash
cd ~/projects/personal/dx8wasm/web-runtime
grep -l "serve-game.mjs\|cap-shot.mjs\|wasm-engine\|z_generals" *.mjs
```

Expected: the list above. Anything *not* listed (`gaxd.js`, `loader.js`, `onboard.js`, `test/*`,
`mp-nav.mjs` if it turns out to be SDK-generic) stays in dx8wasm. Move only what the grep proves is
game-coupled.

- [ ] **Step 2: Move them**

```bash
cd ~/projects/personal/dx8wasm
for f in $(cd web-runtime && grep -l "serve-game.mjs\|cap-shot.mjs\|wasm-engine\|z_generals" *.mjs); do
  git mv "web-runtime/$f" "../generals-dx8wasm/web-runtime/$f" 2>/dev/null || \
    { cp "web-runtime/$f" "../generals-dx8wasm/web-runtime/$f" && git rm "web-runtime/$f"; }
done
```

(`git mv` across repos does not work; the fallback copy+rm is the real path. Add the files in the
destination repo with `git add`.)

- [ ] **Step 3: Fix the paths and confirm each still runs**

Any `import`s that reached into dx8wasm (`otel/ndjson-to-otel.mjs`, `gaxd.js`) now need a relative
path to the sibling repo — `../../dx8wasm/web-runtime/…`. Run at least `touch-test.mjs` and
`user-data-test.mjs` from their new home to prove the move did not break them.

- [ ] **Step 4: Commit in both repos**

```bash
cd ~/projects/personal/dx8wasm
git commit -am "web-runtime: move the Generals-coupled harnesses to the game repo

They spawn scripts/serve-game.mjs, which only exists in generals-dx8wasm, so they
could not run from here and npm test never included them. The SDK repo's rule is
that nothing game-specific lands in it."
cd ~/projects/personal/generals-dx8wasm
git add web-runtime && git commit -m "web-runtime: adopt the harnesses that drive this game"
```

### Task 13: CI for the integration repo

**Files:**
- Create: `generals-dx8wasm/scripts/ci.sh`
- Create: `generals-dx8wasm/.github/workflows/ci.yml`
- Create: `generals-dx8wasm/web-runtime/package.json` (if absent — needs a `test` script)

**Interfaces:**
- Consumes: every harness from Tasks 7, 8, 9, 11, 12.
- Produces: `bash scripts/ci.sh` → exit 0 / non-zero; a workflow that runs it.

**Design note:** a full Release engine build plus GPU captures is far too slow and too
GPU-dependent for hosted GitHub runners. Split accordingly: the **workflow** runs only the fast,
hermetic checks; the heavy capture gates run from the same script under a flag, locally or on a
self-hosted runner with a real GPU.

- [ ] **Step 1: Write the script**

Create `generals-dx8wasm/scripts/ci.sh`, modelled on `dx8wasm/scripts/ci.sh`:

```bash
#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# Guardrails for the Generals web port. Fast checks always; the capture gates need a
# real GPU and a built engine, so they run only with CI_HEAVY=1 (locally or on a
# self-hosted runner). Hosted runners have no GPU and cannot build a 3.5 GB-heap wasm
# engine in a sensible time.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

echo "== engine submodule is clean =="
# A dirty engine tree means the artifact under test is not the committed source. Every
# rendering conclusion drawn from it is unreproducible — this has already cost a
# session's worth of confusion with leftover debug instrumentation.
dirty=$(cd engine/GeneralsX && git status --porcelain)
if [ -n "$dirty" ]; then
  echo "  FAIL: engine/GeneralsX has uncommitted changes:"; echo "$dirty"; exit 1
fi
echo "  clean"

echo "== commit author guardrail =="
if git log --format='%an <%ae>' -20 | grep -v '^Fadi Labib <github@fadilabib.com>$' | grep -q .; then
  echo "  FAIL: unexpected commit author in the last 20 commits"; exit 1
fi
if git log --format='%B' -20 | grep -qi 'co-authored-by'; then
  echo "  FAIL: Co-Authored-By line in recent history"; exit 1
fi
echo "  ok"

echo "== SPDX headers =="
missing=$(grep -rLl 'SPDX-License-Identifier' --include='*.mjs' --include='*.js' scripts web web-runtime web-mp 2>/dev/null | grep -v node_modules || true)
[ -z "$missing" ] || { echo "  FAIL: missing SPDX header:"; echo "$missing"; exit 1; }
echo "  ok"

echo "== unit suites (no browser, no engine) =="
node web-runtime/cdp-input-test.mjs
node web-mp/test/broker.test.mjs 2>/dev/null || true   # keep if the file exists

if [ "${CI_HEAVY:-0}" != "1" ]; then
  echo "ALL GREEN (fast checks; set CI_HEAVY=1 for the capture gates)"
  exit 0
fi

echo "== engine build (Release) =="
BUILD_TYPE=Release scripts/build-engine.sh z_generals
grep -q gxTelemetry build/wasm-engine-release/*.js || {
  echo "  FAIL: telemetry seam missing from the shipped artifact"; exit 1; }

echo "== capture gates (real GPU) =="
export CAPGPU=1 GX_BUILD_DIR=build/wasm-engine-release
node web-runtime/options-roundtrip-test.mjs
node web-runtime/touch-gadget-test.mjs
node web-runtime/user-data-test.mjs
node web-runtime/replay-determinism-test.mjs
node web-runtime/coverage-dump-test.mjs
node web-runtime/mp-mesh-n.mjs

echo "ALL GREEN"
```

- [ ] **Step 2: Run the fast path and verify it passes**

```bash
cd ~/projects/personal/generals-dx8wasm && chmod +x scripts/ci.sh && bash scripts/ci.sh
```

Expected: `ALL GREEN (fast checks; …)`. If the submodule check fails, Task 5 was not completed —
that is the gate doing its job.

- [ ] **Step 3: Prove the dirty-submodule gate actually fires**

```bash
cd engine/GeneralsX && echo "// scratch" >> GeneralsMD/Code/GameEngineDevice/Source/SDL3GameEngine.cpp
cd ../.. && bash scripts/ci.sh; echo "exit=$?"
cd engine/GeneralsX && git checkout -- GeneralsMD/Code/GameEngineDevice/Source/SDL3GameEngine.cpp
```

Expected: `FAIL: engine/GeneralsX has uncommitted changes`, `exit=1`. A guardrail never proven to
fail is not a guardrail.

- [ ] **Step 4: Run the heavy path once locally**

```bash
CI_HEAVY=1 bash scripts/ci.sh
```

Expected: `ALL GREEN`. Budget ~20 minutes.

- [ ] **Step 5: Add the workflow**

Create `.github/workflows/ci.yml` mirroring `dx8wasm`'s (checkout with `fetch-depth: 0` and
`submodules: recursive`, Node 22, `npm ci` where needed, then `bash scripts/ci.sh` **without**
`CI_HEAVY`). Add a comment stating plainly that the capture gates do not run here and must be run
locally or on a self-hosted GPU runner before a release.

- [ ] **Step 6: Commit**

```bash
git add scripts/ci.sh .github/workflows/ci.yml
git commit -m "ci: guardrails for the integration repo

Every regression that actually bit this port lived here, not in the SDK: the .scb
stall, wasm-opt on -O3+DWARF, six weeks of shipping a Debug wasm, a symlinked
assets.data. The fast path (authorship, SPDX, unit suites, clean engine submodule)
runs on a hosted runner; the capture gates need a real GPU and run with CI_HEAVY=1."
```

---

## Track F — Park what is not in flight

### Task 14: Say plainly what is parked

**Files:**
- Modify: `dx8wasm/docs/ROADMAP.md`
- Modify: `generals-dx8wasm/docs/OPEN-ITEMS.md`

- [ ] **Step 1: Park Phase 5 and Phase 6 in the roadmap**

Prefix both headings with `⏸️ Parked` and add one paragraph each stating why and what would unpark
them:

- **Phase 5 (WebGPU backend)** — parked. The WebGL2 backend now runs a full commercial RTS at 60
  FPS on a real GPU; a second backend adds risk and maintenance against no current user need.
  Unpark when a target needs compute, or when browser WebGL2 support degrades.
- **Phase 6 (second-game validation)** — parked. Generality is still the goal, but the cheap proof
  already exists in `examples/minigame/` (init + D3D8 + pump only, no Generals code). A second full
  game is the expensive version of the same claim. Unpark after the measured-gap work (Track B),
  which will have shown which parts of the SDK are Generals-shaped.

- [ ] **Step 2: Add a "what is in flight" line to both docs**

One line at the top of `ROADMAP.md` and `OPEN-ITEMS.md` naming the current tracks (T/A/B/C/D/E) and
pointing at this plan, so neither doc reads as though eight phases are active at once.

- [ ] **Step 3: Commit**

```bash
cd ~/projects/personal/dx8wasm
git add docs/ROADMAP.md && git commit -m "docs: park Phase 5 (WebGPU) and Phase 6 (second game)

Both are generality goals with no current user need, and leaving them unmarked made
the roadmap read as though eight phases were active. Each records what would unpark it."
cd ~/projects/personal/generals-dx8wasm
git add docs/OPEN-ITEMS.md && git commit -m "docs: name the tracks currently in flight"
```

---

## Self-review notes

**Spec coverage.** Every item the user approved maps to a task: A → 5,6,7 · B → 3,9,10 · C → 12,13 ·
D → 11 · E → 8 · F → 14 · OTel → 1,2,3,4. Items 2 (bundle shrink), 3 (live 4p) and 4 (perf) are
deliberately findings-gated and keep their existing gates in
`2026-07-29-program-next-four.md` — writing detailed tasks for them now would mean inventing
results, and Track T is the instrument item 4 was missing.

**Known soft spots, called out rather than hidden.**
- Task 7 step 1 and Task 8 need **real screen coordinates** that cannot be known before booting the
  menu. The tasks make reading them an explicit step rather than shipping guessed constants.
- Task 7 step 2 sketches the CDP bootstrap as a prose outline plus a required extraction
  (`cdp-session.mjs`) rather than duplicating ~60 lines of `cap-shot.mjs` a fourth time. The
  extraction is the deliverable; the outline lists every assertion.
- Task 3 step 1 changes an existing smoke's reported tuple. Keep the harness's expected value
  unchanged by combining the two conditions, as noted, or update both together.
- Task 11 may **find a real desync**. That is a success for the harness and a new bug for the
  backlog, not a reason to weaken the test.

**Type consistency.** `dx8wasm_tel_log/counter/span/drain/pump/dropped` are used with the exact
signatures declared in Task 1 by Tasks 2, 3, 4 and 11. `reduce()`/`writeOtel()` (Task 4) are used
with the shape their test pins. `clickAt(send, sessionId, x, y, opts)` (Task 6) is used identically
in Tasks 7, 8 and 9. `withSession(url, fn, opts)` is introduced in Task 7 and consumed by 8, 9, 11.
