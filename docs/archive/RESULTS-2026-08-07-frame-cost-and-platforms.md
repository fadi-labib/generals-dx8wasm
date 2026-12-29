<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Results — 2026-08-07: 4× on one machine, and what it means for Windows and Android

The port went from **31.5 ms** to **7.7 ms** per frame on the same hardware in one session, without
touching a line of game code. Two changes, both one-liners, found by measurement after six wrong
answers.

![Frame cost, before and after](../img/2026-08-07-frame-cost.svg)

| Step | Change | `frame.client` | vs start |
|---|---|---|---|
| baseline | Chrome's Linux default | 31.5 ms | — |
| `--use-angle=vulkan` | one browser flag | 11.2 ms | **2.8×** |
| `GL_DYNAMIC_DRAW` | one usage hint, identical bytes | **7.7 ms** | **4.1×** |

The player's display caps at 60 Hz, so what this actually bought is **headroom**: the frame costs
8.4 ms against a 16.7 ms budget, roughly 2× margin instead of 2× over.

*(Screenshot removed: the port running a live skirmish after both fixes, terrain, HUD and radar rendering at 46 FPS.)*

---

## Is there room left?

Yes, and it is in the same place. Post-fix breakdown, live skirmish on ANGLE/Vulkan:

| | ms | share |
|---|---|---|
| **buffer uploads** | **5.30** | **62.9%** |
| unattributed | 1.68 | 19.9% |
| draw calls | 0.77 | 9.1% |
| swap | 0.38 | 4.5% |
| texture uploads | 0.18 | 2.1% |
| state changes | 0.12 | 1.4% |
| **total** | **8.43** | |

Buffer uploads are *still* nearly two thirds of the frame at **66.8 uploads per frame**. Three things
are worth doing, in this order:

1. **Honour the locked range.** `GLBuffer::Lock(off, size)` receives the range that changed and
   `Unlock` throws it away, re-uploading the entire staging vector. `glBufferSubData` over the locked
   range only. This is correct per the D3D8 contract but is a genuine behaviour change rather than a
   hint, so it wants dx8wasm's pixel smokes run against it.
2. **Ask why there are 67 uploads a frame at all.** Nobody has looked at what the engine is
   re-locking. If a handful of those are static geometry being needlessly respecified, that is free.
3. **NVIDIA's OpenGL driver still stalls at ~460 µs per upload** and is unexplained: it ignores the
   usage hint *and* got worse with textbook orphaning. Only matters for users who never set the flag,
   which the in-game hint now catches.

The **unattributed 1.68 ms** is the other loose end — it is stable across backends, so it is probably
game-side CPU in the W3D scene walk rather than anything in the graphics layer.

---

## Does Windows need the same thing?

**No, and for a specific reason: ANGLE does not default to OpenGL there.**

| Platform | ANGLE's default backend | Affected by this? |
|---|---|---|
| **Windows** | **Direct3D 11** | **No** — D3D11 is ANGLE's original and best-tuned backend |
| **macOS** | Metal | No |
| **Linux** | **desktop OpenGL** | **Yes** — this is the whole finding |
| **Android** | native GLES, Vulkan on newer Chrome | Partly — see below |

So the `--use-angle=vulkan` half of this is a **Linux-specific rescue**, and mostly an NVIDIA-on-Linux
one, since Mesa (AMD/Intel) drives ANGLE-over-OpenGL cheaply. That is exactly why an integrated AMD
GPU beat an RTX 4080 until the flag was set.

**The `GL_DYNAMIC_DRAW` half is different: it is in our code and applies everywhere.** A buffer
respecified with a STATIC hint 60+ times a frame is wrong on every platform and every driver. Windows
players get that fix for free with no flag to set.

> **Not measured.** No Windows or Android run has been done. The platform-default table is ANGLE's
> documented behaviour, not something observed here, and the claim "Windows is unaffected" is a
> prediction that deserves one capture on a Windows box before it is repeated as fact. This session
> spent four hours on a mechanism that explained every symptom and was false (`AB-05`); the same
> discipline applies to a platform nobody has run.

---

## Does Android need it?

**Probably more than desktop, and for the opposite reason.**

The `--use-angle=vulkan` flag is not the interesting part on Android — Chrome there talks to the
device's own GLES driver, or Vulkan on newer versions, and there is no NVIDIA-proprietary-GL problem
to escape.

The **buffer upload** work matters more:

- **Mobile GPUs are tile-based** (Mali, Adreno, PowerVR). Respecifying a buffer mid-frame interacts
  badly with tiled rendering, which wants to know the whole scene's geometry before it starts
  binning. A full re-upload 67 times a frame is a worse pattern there than on a desktop immediate-mode
  GPU, not a better one.
- **Memory bandwidth is the scarce resource on a phone**, and shared with the CPU. Uploading whole
  buffers when only a range changed spends the one budget mobile has least of.
- **The frame budget is the same 16.7 ms** but the hardware behind it is a fraction of a 4080. At
  8.4 ms on a desktop with 63% of it in uploads, a phone has no margin to absorb that.

So the ordering flips: on desktop the browser flag was worth more than the code fix; on Android the
code fix is worth everything and the flag is worth nothing.

**What the repo already knows about mobile**, which is the useful part: the heap is *not* the blocker.
That was measured on 2026-08-04 — a `GX_HEAP_MB=256` build ran a full 60 FPS skirmish against a
1295 MiB bundle, a heap one fifth the size of the assets, because `file_packager` stores MEMFS
contents as references into the JS-heap ArrayBuffer rather than copying into wasm memory. Mobile was
parked behind that imaginary wall for weeks. See [`OPEN-ITEMS.md`](../OPEN-ITEMS.md) §1c.

The actual mobile blockers are elsewhere: download size, the secure-context requirement for
`SharedArrayBuffer` (see [`MANUAL-TESTS.md`](../MANUAL-TESTS.md), the `adb reverse` recipe), and touch
input — all of which have their own sections.

---

## Reproducing

```bash
# full in-game bundle — the defaults are menu-only and invalidate any comparison (AB-03)
GENERALS_DATA='…/Command and Conquer Generals Zero Hour' IN_GAME=1 SPEECH=1 scripts/pack-assets.sh
GX_BUILD_DIR=build/wasm-engine-release PORT=8102 MAP='Maps\Alpine Assault.map' node scripts/serve-game.mjs

google-chrome --use-angle=gl      http://127.0.0.1:8102/    # the slow path
google-chrome --use-angle=vulkan  http://127.0.0.1:8102/    # the fast path
```

In the page console, during a match, run the shipped capture helper:

```js
await gxPlatformCapture()
```

It prints the ANGLE backend (`window.__gxGL`), build stamp, browser, steady `frame.client`
(boot spans excluded), fps, buffer-upload gauges and `tel.dropped` — see
[`MANUAL-TESTS.md`](MANUAL-TESTS.md) T10. **Correction (2026-12-13):** the snippet that stood
here derived fps as `1000/frame.client`. That formula is wrong for this port (IM-15: it
overstated the rate roughly 3x once `frame.client` became a minority of the wall-clock frame);
fps must come from the `client.frames` gauge or a span count over a timed window, which is
what the helper does. The tables above predate the correction and are left as recorded.

And watch the card, which is the more honest instrument — a GPU at idle clocks during gameplay means
it is not being asked to work:

```bash
nvidia-smi --query-gpu=pstate,clocks.sm,utilization.gpu,power.draw --format=csv,noheader -l 2
```
