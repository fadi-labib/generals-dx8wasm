<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Results — 2026-08-06: the port is 2.3× faster on ANGLE/Vulkan, and the GPU was never the limit

A player reported the game "much slower overall than my other machine, which is less powerful",
topping out around 25–30 FPS. The slow machine had an **RTX 4080 SUPER + i9-14900K**. The fast one
had an **integrated AMD GPU and no discrete card at all**.

Both statements were true. The discrete GPU was losing to an iGPU by 2×, and it was not close.

**Root cause: Chrome's ANGLE backend.** On Linux it defaults to translating WebGL onto the
platform's *desktop OpenGL* driver. NVIDIA's proprietary GL driver has high per-draw-call CPU cost;
Mesa's (AMD/Intel) does not. Generals is a 2003 D3D8 engine that issues thousands of small draws per
frame, which is precisely the workload that multiplies that cost. Forcing ANGLE onto **Vulkan**
made the same hardware 2.3× faster.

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

So `/ANGLE\b.*OpenGL/` on an NVIDIA renderer is a detectable, actionable state: the game could tell
the player it is running on the slow backend and name the flag. **Not built yet** — recorded here as
the obvious next step.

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

## Lessons

| ID | Lesson |
|---|---|
| **AB-01** | A GPU at idle clocks during gameplay diagnoses the submission path by itself, and excludes storage, vsync, scheduling and simulation without testing them. |
| **AB-02** | The WebGL renderer string names the **backend API**, not only the GPU. `ANGLE (…, OpenGL 4.5.0)` is a finding, not a reassurance. |
| **AB-03** | A performance comparison is only valid if both sides carry the same content. `pack-assets.sh` defaults to a menu-only bundle and briefly "proved" the wrong conclusion. |
| **AB-04** | On Linux, per-draw-call driver cost can matter more than the GPU. An integrated AMD part on Mesa beat an RTX 4080 on NVIDIA GL by 2×. |
