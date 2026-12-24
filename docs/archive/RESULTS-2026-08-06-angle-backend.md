<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Results — 2026-08-06: the port is 2.3× faster on ANGLE/Vulkan, and the GPU was never the limit

A player reported the game "much slower overall than my other machine, which is less powerful",
topping out around 25–30 FPS. The slow machine had an **RTX 4080 SUPER + i9-14900K**. The fast one
had an **integrated AMD GPU and no discrete card at all**.

Both statements were true. The discrete GPU was losing to an iGPU by 2×, and it was not close.

**Root cause: Chrome's ANGLE backend.** On Linux it defaults to translating WebGL onto the
platform's *desktop OpenGL* driver. NVIDIA's proprietary GL driver charges far more CPU per GL call
than Mesa's (AMD/Intel) does, and this port makes a lot of calls per frame. Forcing ANGLE onto
**Vulkan** made the same hardware 2.3× faster.

> ⚠️ **The original wording here said "thousands of small draws per frame", and that was wrong.**
> Instrumenting the device layer found **264 draw calls per frame costing 0.79 ms** — under 3% of the
> frame — and Vulkan issues *more* of them while running twice as fast. The per-call cost is real but
> it is not in *drawing*; see [`AB-05`](#follow-up--the-frame-instrumented-ab-05) below. The
> plausible story survived four hours and one rebuild killed it.

```
--use-angle=vulkan
```

---

## The numbers

RTX 4080 SUPER, i9-14900K, live skirmish (`MAP='Maps\Alpine Assault.map'`), full 22-archive packed
bundle, 30 s samples, Release engine.

| Config | `frame.client` mean | p50 | p95 | implied FPS |
|---|---|---|---|---|
| ANGLE=**OpenGL**, vsync on *(the default)* | 32.83 ms | 31.86 | 44.33 | 30.5 |
| ANGLE=OpenGL, vsync off | 29.85 ms | 28.19 | 45.57 | 33.5 |
| ANGLE=OpenGL, pinned to P-cores | 34.00 ms | 32.50 | 50.41 | 29.4 |
| ANGLE=**Vulkan**, vsync on | **14.04 ms** | 13.50 | 21.84 | **71.2** |
| ANGLE=Vulkan, vsync off | **11.76 ms** | 10.54 | 18.68 | **85.0** |

`frame.logic` stayed at **0.47–0.63 ms** in every run. The simulation is ~1.5% of the frame; this is
entirely the client/render path.

### The measurement that actually explains it

Frame times say something got faster. The **GPU power state** says why:

| | pstate | SM clock | util | power |
|---|---|---|---|---|
| ANGLE=OpenGL, mid-skirmish | **P8** | **210 MHz** | 26% | **10 W** of 320 |
| ANGLE=Vulkan, mid-skirmish | **P0** | **2715 MHz** | 52% | **55 W** |

Under OpenGL the card sat at *idle clocks during live gameplay* — commands were not reaching it fast
enough to wake it. One Chrome thread ran at 88% while the 4080 drew 10 W. The bottleneck was never
drawing; it was **asking**.

---

## Why an integrated AMD GPU wins

Nothing above the last translation changes. Same game, same `dx8wasm`, same WebGL2 calls:

```
Generals  ──►  D3D8            (2003 game code, unchanged)
   ▼  dx8wasm                  D3D8 → OpenGL ES 3.0
   ▼  Emscripten               GLES3 → WebGL2      (MAX_WEBGL_VERSION=2, FULL_ES3=1)
   ▼  Chrome / ANGLE           WebGL2 → a native API
   ▼  ├─ NVIDIA OpenGL 4.5     29.9 ms   ← Chrome's Linux default
      └─ Vulkan                11.8 ms
   ▼  GPU
```

Four translation layers, each paying CPU per call. AMD goes through **Mesa**, whose GL path is far
cheaper per call, so ANGLE-over-OpenGL was already fine there. The "weaker" machine was never doing
less work — it was paying less tax to do it.

*Which* calls carry the tax is answered below and is **not** the draws: with draws, the swap and the
call counts all near-identical between a 27 FPS and a 74 FPS run, what is left is the ~750 state
changes and the texture/buffer uploads — counted, not yet timed.

---

## What this rules out

Everything below was tested and eliminated *before* the backend was found. Recorded because the
wrong turns are most of the value, and because the evidence that mattered was visible early and got
walked past three times.

| Suspect | Test | Verdict |
|---|---|---|
| BYO / OPFS / on-demand reads | 4 configs: BYO+OPFS, BYO+MEMFS (`?opfs=0`), BYO+real COOP/COEP, packed — all ~30 FPS | not it |
| Mount mode (OPFS vs MEMFS) | same origin, same import, only the mount differs — identical | not it |
| COI service worker overhead | real COOP/COEP headers vs service worker — identical | not it |
| GPU hardware / driver | `chrome://gpu`: hardware accelerated; boosts to P0/2610 MHz under synthetic load | not it |
| vsync half-rate lock | vsync off: 29.85 ms vs 32.83 — barely moved | not it |
| E-core scheduling (hybrid CPU) | `taskset -c 0-15` (P-cores only): 34.0 ms, *worse* | not it |
| Simulation / unit count | `frame.logic` 0.47–0.63 ms throughout | not it |
| Slow CPU | i9-14900K observed boosting to 5.5 GHz | not it |

**AB-01. A GPU at idle clocks during gameplay is a complete diagnosis on its own.** P8 / 210 MHz /
10 W means the GPU is not being *asked* to work. That points at the submission path immediately, and
excludes storage, vsync, scheduling and the simulation without testing any of them. It was on screen
before three of the hypotheses above were tried.

**AB-02. The renderer string names the backend, not just the GPU.** `chrome://gpu` said
`ANGLE (NVIDIA …, OpenGL 4.5.0)` from the start. Read as "which card", it looks like confirmation the
GPU is fine. Read fully, it says *which API ANGLE chose* — the actual variable.

**BY-03 / BY-04, applied here.** The mount comparison above is only clean because both sides shared
one origin. **OPFS is the store, MEMFS is the mount** (`BY-03`): BYO always imports into OPFS, and at
each boot the engine either reads from it on demand or copies it into RAM — `?opfs=0` picks the copy,
so "BYO vs MEMFS" is a query parameter, not a rebuild. And **OPFS is scoped per ORIGIN, port
included** (`BY-04`): running the two configs on two ports would have given them two separate stores
and two separate ~2 GB imports, confounding the very thing being compared.

**AB-03. A comparison is only valid if both sides carry the same content.** The first "packed is
fast" baseline (5.63 ms) was measured on a bundle built with `pack-assets.sh` defaults, which is
**menu-only** — models, terrain and maps sit behind `IN_GAME=1`. It was fast because there was almost
nothing to draw. That number briefly "proved" BYO was at fault. Re-packed with `IN_GAME=1` the packed
build showed the same ~30 FPS as BYO, and the BYO theory collapsed.

---

## Making it stick

The page **cannot** choose its own backend — it is a browser-level decision. Options, weakest to
strongest:

1. **Per launch:** `google-chrome --use-angle=vulkan`
2. **Per profile, persists:** `chrome://flags/#use-angle` → *Choose ANGLE graphics backend* →
   **Vulkan** → Relaunch. Verify at `chrome://gpu`: `GL implementation parts` should read
   `angle=vulkan`.
3. **Per desktop entry:** add the flag to `Exec=` in a copy of `google-chrome.desktop` under
   `~/.local/share/applications/`, so launcher and menu entries carry it.

**The page can, however, DETECT it** — which is the durable fix, because no player will find this on
their own. `WEBGL_debug_renderer_info` distinguishes the backends plainly:

```
--use-angle=gl      →  ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 4080 SUPER/PCIe/SSE2, OpenGL 4.5.0)
--use-angle=vulkan  →  ANGLE (NVIDIA, Vulkan 1.4.312 (NVIDIA … (0x00002702)), NVIDIA)
```

So `/ANGLE\b.*OpenGL/` on an NVIDIA renderer is a detectable, actionable state.

### Shipped: `web/gl-backend.js`

The game now detects its own backend, records it, and says something when it is the slow one:

![The in-game hint shown on the slow backend](../img/gl-backend-hint.png)

- **Always recorded**, on every backend, through `window.gxTelemetry` as `gl.backend`. This is the
  durable half: from now on every frame-rate number this build produces carries the backend that
  produced it, which is the omission that let the unqualified "60 FPS" claim stand (`AB-02`).
- **Warns only where warning is true.** Mesa (AMD/Intel) drives ANGLE-over-OpenGL cheaply — an
  integrated AMD part beat the 4080 on exactly that backend — so only *NVIDIA + OpenGL* is flagged.
  A false positive here trains players to ignore the hint.
- **Software renderers are a separate case.** SwiftShader/llvmpipe classify as `software` and never
  raise the Vulkan hint, because that is a different problem with a different fix.
- **Dismissible and remembered** (`localStorage`), so it does not nag.

Verified end to end on the real build, both ways:

```
--use-angle=gl      banner: true    {backend:"opengl", vendor:"nvidia", slow:true}
--use-angle=vulkan  banner: false   {backend:"vulkan", vendor:"nvidia", slow:false}
```

Gated by `web-runtime/gl-backend-test.mjs` in the **fast** CI list (no engine, no game data): 31
checks over renderer strings Chrome actually emitted, asserted per vendor rather than by "does it
mention OpenGL".

One trap found while wiring it: `scripts/serve-game.mjs` serves `web/` scripts from an **allowlist**,
so the file existed in `dist/` (static build copies its own set) and 404'd in the bundled build only
— and a 404 here is silent, the page simply never learns its backend. Both paths are now wired and
asserted.

---

## Anything better than WebGL?

**Yes: WebGPU**, and it targets exactly this cost. WebGPU maps to Vulkan/D3D12/Metal with explicit
command buffers and pipeline objects, so per-draw validation largely disappears — the same structural
change that produced the 2.3× above, but available to the app rather than hidden in a browser flag.
Chrome already reports `WebGPU: Available` and `WebGPU interop: Hardware accelerated` on this
machine.

The catch: `dx8wasm` targets GLES3/WebGL2 today, and a WebGPU backend is a substantial rewrite of the
SDK's device layer, not a flag. Two cheaper things come first and are worth measuring:

- **Reduce the number of draw calls.** The overhead is *per call*. Batching in `dx8wasm` helps on
  every backend and every vendor, and it is the only fix that also helps the AMD machine.
- **Confirm where the 30 ms goes.** `frame.client` is one span around the whole client update.
  Splitting it (draw submission / state changes / texture uploads / UI) would localise the cost —
  the same technique `SLOWDOWN-investigation.md` used to isolate `TheGameLogic->UPDATE()`. Without
  that split, "reduce draw calls" is still an assumption.

---

## Reproducing

```bash
# full in-game bundle — the defaults are menu-only, which invalidates the comparison (AB-03)
GENERALS_DATA='/path/to/Command and Conquer Generals Zero Hour' IN_GAME=1 SPEECH=1 \
  scripts/pack-assets.sh
GX_BUILD_DIR=build/wasm-engine-release PORT=8102 MAP='Maps\Alpine Assault.map' \
  node scripts/serve-game.mjs

# then load http://127.0.0.1:8102/ in Chrome, once per backend, and read frame.client:
#   google-chrome --use-angle=gl      http://127.0.0.1:8102/
#   google-chrome --use-angle=vulkan  http://127.0.0.1:8102/
```

In the page console:

```js
(() => {
  const r = (window.gxTelemetryBuffer||[]).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean);
  const a = r.filter(x => x.n === 'frame.client').map(x => x.ms ?? x.v).filter(v => typeof v === 'number');
  const s = [...a].sort((x, y) => x - y);
  return { samples: a.length, mean: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2),
           p50: s[s.length >> 1], p95: s[Math.floor(s.length * 0.95)] };
})()
```

And watch the card, which is the more honest instrument:

```bash
nvidia-smi --query-gpu=pstate,clocks.sm,utilization.gpu,power.draw --format=csv,noheader -l 2
```

---

# Appendix — every measurement from the 2026-08-06 session

Collected in one place because the frame-rate numbers only mean something next to the rig, the
bundle and the backend that produced them. Everything below was measured on this date on one
machine unless stated.

## The rig

| | |
|---|---|
| GPU | NVIDIA GeForce RTX 4080 SUPER, driver 580.167.08, `nvidia` kernel module |
| GPU limits | SM clock max **3105 MHz**, power limit **320 W**, 16376 MiB VRAM |
| CPU | Intel **i9-14900K** — 24 cores / 32 threads, max 6000 MHz, observed boosting to **5500 MHz** |
| CPU topology | P-cores = CPU **0–15**, E-cores = CPU **16–31** (hybrid) |
| OS / session | Ubuntu 24.04.4, Linux 6.17.0-35, **X11** + GNOME, `intel_pstate` governor `powersave` |
| Display | HDMI-0, **1280×1080 @ 60.05 Hz** |
| Browser | Chrome **151.0.7922.75**, Skia/Ganesh GL, passthrough command decoder |
| Engine | Release wasm **9,006,017 B** (8.6 MB) + 327,799 B JS glue, `INITIAL_MEMORY` **3584 MB** |
| Machine load | idle at test time — load average 1.97 across 32 threads |

## Frame timings

Live skirmish (`MAP='Maps\Alpine Assault.map'`), Release engine, 30 s sample each, telemetry read
from `frame.client` / `frame.logic` / `logic.frame`.

| # | Bundle | ANGLE | vsync | Other | `frame.client` mean / p50 / p95 / max (ms) | samples | `frame.logic` mean | logic f/s | FPS |
|---|---|---|---|---|---|---|---|---|---|
| 1 | **menu-only** ⚠️ | opengl | on | — | 5.63 / 1.07 / 15.30 / 69.42 | 1786 | 0.10 | 30.23 | 177.6 |
| 2 | full (22) | opengl | on | *default config* | 32.83 / 31.86 / 44.33 / 52.34 | 836 | 0.53 | 27.13 | 30.5 |
| 3 | full (22) | opengl | **off** | — | 29.85 / 28.19 / 45.57 / 75.10 | 962 | 0.54 | 27.33 | 33.5 |
| 4 | full (22) | opengl | off | `taskset -c 0-15` | 34.00 / 32.50 / 50.41 / 67.21 | 834 | 0.47 | 24.70 | 29.4 |
| 5 | full (22) | **vulkan** | off | — | **11.76** / 10.54 / 18.68 / 37.71 | 1227 | 0.59 | 28.97 | **85.0** |
| 6 | full (22) | **vulkan** | on | *recommended* | **14.04** / 13.50 / 21.84 / 41.76 | 1083 | 0.63 | 28.60 | **71.2** |

⚠️ **Run 1 is not comparable** and is kept only as the record of `AB-03`. It used a bundle packed
with `pack-assets.sh` defaults — menu-only, no models/terrain/maps — and was fast because there was
almost nothing to draw. It briefly appeared to prove the BYO path was at fault.

`tel.dropped` was **0** in every run, so no telemetry was lost and the distributions are complete.

## GPU power state — the measurement that explained it

| Condition | pstate | SM clock | util | power |
|---|---|---|---|---|
| Desktop idle | P8 | 210 MHz | 11–29% | 9.6–9.9 W |
| Synthetic WebGL shader load | P0 → P5 | 2610 → 945 MHz | 39–43% | 59 → 26 W |
| **In-game, ANGLE=opengl** | **P8** | **210–405 MHz** | 21–28% | **10.0–14.7 W** |
| **In-game, ANGLE=vulkan** | **P0** | **2715 MHz** | 52% | **54.8 W** |

A card at 210 MHz and 10 W *during live gameplay* is the whole finding: it is not being asked to
work. Under Vulkan the same scene wakes it to 2715 MHz and 55 W.

## CPU during gameplay (ANGLE=opengl)

One Chrome process climbed **64% → 88%** while a second fell **63% → 38%**; a third sat at 8.6%.
One saturated thread, a 32-thread CPU at 6% total, and an idle GPU — the shape of a single-threaded
submission bottleneck.

## Renderer strings (`WEBGL_debug_renderer_info`)

```
--use-angle=gl      ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 4080 SUPER/PCIe/SSE2, OpenGL 4.5.0)
--use-angle=vulkan  ANGLE (NVIDIA, Vulkan 1.4.312 (NVIDIA NVIDIA GeForce RTX 4080 SUPER (0x00002702)), NVIDIA)
```

Both report `WebGL: Hardware accelerated` in `chrome://gpu`. That is why the slow case is invisible
without reading the backend out of the string (`AB-02`).

## Storage and assets

| | |
|---|---|
| Retail install, source | USB stick, **SanDisk 3.2Gen1**, vfat |
| USB sequential read | **358 MB/s** (`dd iflag=direct`) |
| Local NVMe read, same method | **1.6 GB/s** |
| Retail `.big` total (both trees, with duplicates) | 3.28 GB |
| BYO import — **Skirmish** preset | **1.41 GB** |
| BYO import — **Full game** preset | **1.91 GB** |
| Packed bundle, `pack-assets.sh` defaults | 1,235,380,612 B (**1.18 GB**), 16 archives |
| Packed bundle, `IN_GAME=1 SPEECH=1` | 2,056,700,248 B (**1.92 GB**), **22 archives** |
| `cursors.data` (packed separately) | 236,304 B |
| `scanFolder()` over 22 archives, real handle | **7 ms** (metadata only, reads no bytes) |

Loose content outside the archives, which the BYO import originally skipped:

| `Data/` | files | size | imported now? |
|---|---|---|---|
| Scripts | 3 | 2.2 MB | yes (always was) |
| **Cursors** | **52** `.ani` | 0.2 MB | **yes — added this session** |
| **WaterPlane** | **32** `.tga` | 0.5 MB | **yes — added this session** |
| Movies | 2 `.bik` | 0.4 MB | no, deliberate |
| English | 37 `.bik` | 281.3 MB | no, deliberate |

## Environment / tooling numbers

| | |
|---|---|
| `git submodule update --init --recursive --depth 1` | **55 s** |
| `npm ci` in `web-runtime/` | 542 ms, 2 packages |
| `npx playwright install chromium` | 184.3 MiB (Chrome for Testing) + 114.7 MiB (headless shell) |
| Playwright pinned by lockfile | **1.62.1** → Chromium build **1234** |
| Fresh clone → `ALL GREEN` | verified end to end |

## Reproducing any row

Runs 2–6 differ only in the Chrome flags:

```bash
# rig: full bundle, direct-to-skirmish
GENERALS_DATA='…/Command and Conquer Generals Zero Hour' IN_GAME=1 SPEECH=1 scripts/pack-assets.sh
GX_BUILD_DIR=build/wasm-engine-release PORT=8102 MAP='Maps\Alpine Assault.map' node scripts/serve-game.mjs

# row 2  (default)        google-chrome                                                    http://127.0.0.1:8102/
# row 3  (vsync off)      google-chrome --disable-gpu-vsync --disable-frame-rate-limit     http://127.0.0.1:8102/
# row 4  (P-cores)        taskset -c 0-15 google-chrome --disable-gpu-vsync                http://127.0.0.1:8102/
# row 5  (vulkan, no vs)  google-chrome --use-angle=vulkan --disable-gpu-vsync             http://127.0.0.1:8102/
# row 6  (vulkan)         google-chrome --use-angle=vulkan                                 http://127.0.0.1:8102/
```

---

# Follow-up — the frame, instrumented (`AB-05`)

The ROADMAP note said to split the client frame span before spending anything on batching or
WebGPU. Four per-frame gauges were added to `dx8wasm/runtime/d3d8webgl/device.cpp` and emitted at
`Present()`. They falsified both plans on the first run.

Same build, live skirmish, 30 s samples:

| per frame | ANGLE=**opengl** | ANGLE=**vulkan** |
|---|---|---|
| **`frame.client`** | **37.41 ms** | **13.54 ms** |
| `gl.present_ms` | 0.21 (p50 **0.01**) | 0.16 (p50 **0.01**) |
| `gl.draw_ms` | 0.79 | 0.75 |
| `gl.draws` | 264 | 275 |
| `gl.state_calls` | 748 | 794 |
| `frame.logic` | 0.56 | 0.60 |
| implied FPS | 26.7 | 73.9 |

**Everything instrumented totals ~1.0 ms on both backends** — under 3% of the slow frame — and the
*counts* are near-identical between a 27 FPS run and a 74 FPS run.

**AB-05. The plausible mechanism was wrong on the one fact nobody had measured.**
"A 2003 RTS issues thousands of small draws; NVIDIA's GL driver is expensive per draw call" fit every
symptom — CPU-bound, GPU idle, NVIDIA slow, Mesa fast — and is false. There are **264** draws costing
**0.79 ms**, and *Vulkan issues more of them while running twice as fast*. Three proposals died to
one rebuild:

- **Batching / reduce draw calls** — nothing to win; draws are under 3% of the frame.
- **WebGPU** — its headline benefit is lower *per-draw-call* cost, and there is no per-draw-call cost
  here to recover.
- **The swap** — the leading hypothesis (a GL driver deferring work to flush time) is dead:
  `gl.present_ms` p50 is **0.01 ms**.

What remains is ~24 ms of **backend-sensitive** cost in GL calls that are counted but not timed: the
~750 state changes per frame, plus texture and buffer uploads. Identical call volume, very different
price depending on which driver validates it — which is why a browser flag was worth 2.3× and why
batching would not have been.

That is a hypothesis this data *supports*, not a measurement. The next round, if pursued, times the
state-change and upload paths. Recording it as unproven rather than concluding it is the whole point
of the exercise that just killed three better-sounding stories.

---

# Round 2 — it was buffer uploads (`AB-06`)

`AB-05` left ~24 ms unattributed and named the ~750 state calls as the likely home. **Wrong again.**
Splitting the upload gauge into texture vs buffer settles it:

| per frame | ANGLE=**opengl** | ANGLE=**vulkan** |
|---|---|---|
| **`frame.client`** | **31.51 ms** | **11.23 ms** |
| **`gl.buf_upload_ms`** | **27.71 (87.9%)** | **7.87 (70.1%)** |
| `gl.tex_upload_ms` | 1.10 (3.5%) | 0.55 |
| `gl.draw_ms` | 0.60 (1.9%) | 0.70 |
| `gl.state_ms` | **0.08 (0.3%)** | 0.11 |
| `gl.present_ms` | 0.37 | 0.37 |
| buffer uploads / frame | 60.1 | 60.1 |
| **cost per buffer upload** | **461 µs** | **131 µs** |

The frame now accounts for itself: identical upload *counts* on both backends, 3.5× the *cost*, and
the upload delta (19.8 ms) **is** the frame delta (20.3 ms).

**AB-06. It was one line.** `GLBuffer::Unlock()`:

```cpp
glBufferData(target, (GLsizeiptr)cpu.size(), cpu.data(), GL_STATIC_DRAW);
```

The **entire** staging vector, on **every** Unlock, **60 times a frame**, with a **`GL_STATIC_DRAW`**
hint on something rewritten every frame. At 461 µs per call this is not transfer cost — it is a
**pipeline stall**: the driver must wait for the GPU to finish reading the buffer before overwriting
it. `Lock(off, size)` already receives the range that changed, and the code discards it.

Fixes, none applied yet because each changes buffer semantics enough to want its own change with
dx8wasm's pixel smokes run against it: `glBufferSubData` over the locked range; a `DYNAMIC`/`STREAM`
usage hint; or orphan-then-write.

**This is worth more than the browser flag.** `--use-angle=vulkan` rescues NVIDIA users only. This is
the cost *every* vendor pays — including the Mesa machines that were already "fast" and are still
spending 70% of their frame here.

### The fix, measured (`AB-07`)

`GLBuffer::Unlock` now promotes a buffer to `GL_DYNAMIC_DRAW` after its first upload — a buffer
unlocked more than once is being rewritten, whatever it was created as. **The uploaded bytes are
identical**; only the hint changes, which is why it was tried first.

| | per buffer upload | `frame.client` | fps |
|---|---|---|---|
| ANGLE=**vulkan** before | 131 µs | 11.23 ms | 89 |
| ANGLE=**vulkan** after | **77 µs** | **7.70 ms** | **130** |
| ANGLE=opengl before | 461 µs | 31.51 ms | 31.7 |
| ANGLE=opengl after | 459 µs | 31.40 ms | 31.8 |

**1.5× on Vulkan. Nothing on NVIDIA's GL driver**, which ignores the hint — so its 460 µs stall is
not about memory placement and remains unexplained.

**Also tried, and reverted: explicit orphaning.** `glBufferData(size, NULL, hint)` then
`glBufferSubData` is the textbook fix for precisely this stall. It made things **worse** — 726 µs per
upload on GL (from 462; frame 31.6 → 48.7 ms, 20.5 fps) and slightly worse on Vulkan (77 → 82 µs).
Two calls plus a discard signal cost more than the single respecify ANGLE already lowers to whatever
it prefers. Recorded at the call site as well as here, so the next person does not re-derive it from
first principles and re-land it.

**AB-07. The textbook fix can be the wrong fix, and only measurement tells you which.** The hint was
the timid change and won 1.5×; orphaning was the "correct" one and lost 1.5×. Neither could have been
predicted from the GL specification — both depend on what ANGLE and a specific driver do underneath.

Still open: honouring the **locked range**. `Lock(off, size)` receives it and the code discards it.
That one stops uploading bytes outside the lock — correct per the D3D8 contract, but a genuine
behaviour change rather than a hint, so it wants dx8wasm's pixel smokes run against it.

### The scoreboard of dead hypotheses

Each was plausible, each explained the symptoms, each was killed by a measurement rather than an
argument:

| # | Hypothesis | Killed by |
|---|---|---|
| 1 | BYO / OPFS / on-demand reads | A=B=C=D, all ~30 FPS |
| 2 | vsync half-rate lock | vsync off: 29.85 vs 32.83 ms |
| 3 | E-core scheduling | P-cores only: 34.0 ms, *worse* |
| 4 | "thousands of small draws" | 264 draws, 0.79 ms (1.9%) |
| 5 | the swap defers driver work | `gl.present_ms` p50 **0.01 ms** |
| 6 | ~750 state changes | `gl.state_ms` **0.08 ms** (0.3%) |
| ✅ | **buffer uploads** | **27.71 ms, 87.9%** |

Six wrong answers, three rebuilds. Every one of them sounded better than the truth, and the only
thing that separated them was instrumentation.

## Lessons

| ID | Lesson |
|---|---|
| **AB-01** | A GPU at idle clocks during gameplay diagnoses the submission path by itself, and excludes storage, vsync, scheduling and simulation without testing them. |
| **AB-02** | The WebGL renderer string names the **backend API**, not only the GPU. `ANGLE (…, OpenGL 4.5.0)` is a finding, not a reassurance. |
| **AB-03** | A performance comparison is only valid if both sides carry the same content. `pack-assets.sh` defaults to a menu-only bundle and briefly "proved" the wrong conclusion. |
| **AB-04** | On Linux, per-GL-call driver cost can matter more than the GPU. An integrated AMD part on Mesa beat an RTX 4080 on NVIDIA GL by 2×. *Which* calls is `AB-06` — buffer uploads, not draws. |
| **AB-07** | The textbook fix can be the wrong fix. Promoting the usage hint won 1.5× on Vulkan; textbook orphaning (`glBufferData(NULL)` + `SubData`) *lost* 1.5× on OpenGL. Neither was predictable from the spec — both depend on the driver underneath. |
| **AB-06** | It was `GLBuffer::Unlock` re-uploading the whole staging vector with a `STATIC_DRAW` hint, 60×/frame at 461 µs — a pipeline stall, 88% of the frame. Fixing it helps every vendor; the browser flag helps only NVIDIA. |
| **AB-05** | A mechanism that explains every symptom can still be false. Draw calls were 264/frame and 0.79 ms — under 3% — and Vulkan issued *more* of them while running twice as fast. Instrument before optimising; the negative result killed three plans in one rebuild. |
