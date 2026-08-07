<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Results — buffer uploads: measured first, then fixed (2026-08-07)

**Outcome: `gl.buf_upload_ms` 22.75 ms → 0.375 ms on ANGLE/OpenGL (−98.4%), 5.25 → 0.38 ms on
ANGLE/Vulkan (−92.8%). Menu FPS 37 → 58 on the slow backend.**

Plan and decision rule: [`superpowers/specs/2026-08-07-buffer-upload-investigation-design.md`](superpowers/specs/2026-08-07-buffer-upload-investigation-design.md).

## The rule that shaped this session

`NEXT-SESSION-2026-08-07.md` had *fix `Unlock`* at #3 and *ask why there are 67 uploads* at #4.
**They were swapped**, because the fix rested on a belief about what the engine locks and the
investigation was what tested it. Fixing first would have left the measurement able only to confirm
a decision already made.

## What was wrong

`dx8wasm/runtime/d3d8webgl/device.cpp` declared:

```cpp
HRESULT Lock(UINT off, UINT, BYTE** pp) { ... }              // size parameter unnamed, discarded
HRESULT Lock(UINT o, UINT s, BYTE** pp, DWORD) override      // flags discarded in both wrappers
```

So `Unlock` could not know what had changed, and re-uploaded the whole staging vector every time.

The engine's dynamic vertex buffer is a **ring sub-allocator**
(`Core/Libraries/Source/WWVegas/WW3D2/dx8vertexbuffer.cpp:852-856`): it locks
`(VertexBufferOffset*fvf, vertex_count*fvf)` with `D3DLOCK_NOOVERWRITE`, wrapping to
`D3DLOCK_DISCARD` at offset 0. `DEFAULT_VB_SIZE` is 5000 vertices. So a few hundred vertices were
being written and ~200 KB re-sent.

## Stage A — the instrument, and the rule fixed before any number was taken

Zero behaviour change. Eight gauges at the existing once-per-second emit site. Ring budget checked
in advance (~407 records/s against a 1024 capacity) because *this file already records a run where
that arithmetic was skipped and `options-roundtrip-test` failed on `telemetry ring dropped 24693
record(s)`*.

**Both conditions were required to proceed:**

| # | Condition | Bar | Measured (ANGLE/GL) | Verdict |
|---|-----------|-----|---------------------|---------|
| 1 | There are bytes to save | waste ratio ≥ ~1.4 | **28.1×** (672 KB sent per 24 KB locked) | pass |
| 2 | Saving bytes saves time | cost bytes-correlated, not per-call | **r = 0.77** over 64 windows; bytes ×1.31 → time ×1.65 | pass |

**Condition 2 is the one that nearly did not get written down, and it was the important one.**
`AB-06` established this cost was a *pipeline stall*, and stall cost is per-call, not per-byte. A
waste-ratio-only instrument would have reported 28× waste, justified a correctness-risky change, and
potentially saved nothing — with a number that "proved" it was right. That is exactly the `AB-05`
failure mode.

### The instrument validated itself

From the same run, before trusting any of it:

- `buf_discard` ≈ 6/frame and `buf_nooverwrite` ≈ 49/frame — **93% of uploads carry a flag.** Had
  the flags plumbing been broken (the single most likely implementation bug, since both wrappers had
  been dropping the `DWORD` for the life of the file) *both would have read exactly 0*.
- The 6-vs-49 split independently matches `dx8vertexbuffer.cpp:856` — one `DISCARD` when the ring
  wraps, many `NOOVERWRITE` as it fills.
- `buf_lock_oob` = 0 and `buf_unlock_unmatched` = 0 — no accounting corruption, and the latent
  unbounded-`Lock` defect never fired.

## The fix

`Unlock` uploads `glBufferSubData(lock_off, effective_size)` for a genuine sub-range; whole-buffer
locks keep the existing `glBufferData` respecify, which lets the driver orphan.

**The first upload per buffer is always whole-buffer, and that is correctness, not an
optimisation.** `glBufferSubData` cannot create storage, and uploading everything once makes the GL
buffer an exact copy of the staging vector — which is what confines every later divergence to bytes
the app wrote inside a lock. Without it, a partially-filled buffer's tail would be undefined on the
GPU instead of the zeros the staging vector holds.

## Measured, same GPU (RTX 4080 SUPER), same scene, both backends

| metric | ANGLE/GL before | ANGLE/GL after | ANGLE/Vulkan before | ANGLE/Vulkan after |
|---|---|---|---|---|
| **`frame.client` median** | **24.96 ms** | **5.43 ms** | **8.69 ms** | **5.74 ms** |
| **frames/sec (measured)** | **33.8** | **59.3** (60 cap) | — | — |
| `gl.buf_upload_ms` | 22.749 | **0.375** (−98.4%) | 5.247 | **0.379** (−92.8%) |
| `gl.buf_uploads` | 73.1 | 75.9 | 73.5 | 75.1 |
| bytes/frame | 49.8 MB | **2.0 MB** (−96%) | — | — |
| `gl.buf_waste_ratio` | 28.1 | **1.000** | — | 1.000 |
| menu FPS (on-screen counter) | 37 | **58** | — | — |

`frame.client` is emitted as a **span**, not a gauge — a first parse that matched only gauge `"v"`
fields reported it missing. It is `{"k":"span","n":"frame.client","ms":…}`.

### The backend gap collapsed — `AB-04` is largely dissolved

**4.6× on ANGLE/OpenGL, 1.5× on ANGLE/Vulkan, and the two backends converged to within 6%**
(5.43 vs 5.74 ms) from a 2.9× spread.

This is the more consequential half of the result. `AB-04` said the port's frame rate depended more
on Chrome's ANGLE backend than on the GPU, and the game grew a warning banner telling players to
switch to Vulkan. **That is now close to false**: the backend-sensitive cost *was* the whole-buffer
respecification, and it is gone. The dependency on a browser flag nobody sets has been replaced by
code that is fast on the default.

⚠️ **`web/gl-backend.js` now tells users something untrue** — it claims OpenGL "costs about **2×**
the frame rate". Measured after this change: 1.06×. See the next-session plan.

`gl.buf_bytes_uploaded` now counts what is *actually* sent, so `gl.buf_waste_ratio` sits at 1.0 and
becomes a **permanent regression detector** in every ordinary capture, not a one-off diagnosis.

## Follow-up (same day): where the saving actually went, and what now covers the fix

### A third of it relocated — it did not all vanish

`gl.draw_ms` doubling was **not** scene volume. Per *draw call*:

| | GL before | GL after | VK before | VK after |
|---|---|---|---|---|
| draws/frame | 399 | 498 | 541 | 556 |
| µs per draw | 2.22 | **3.98** | 2.37 | **4.19** |

The Vulkan pair is the clean comparison — near-identical draw counts, and per-draw cost still rose
1.77×. On that pair: **uploads −4.87 ms, draws +1.09 ms, untimed CPU +0.61 ms, net frame −2.95 ms.**

So roughly **two thirds of the upload saving is genuinely eliminated and one third relocated.**
`−98.4% on uploads` is true and, on its own, misleading (`AB-14`).

### Full frame accounting

| | GL before | GL after | VK after |
|---|---|---|---|
| `frame.client` | 24.96 ms | 5.43 ms | 5.74 ms |
| measured GL subtotal | 24.58 (98.5%) | 2.88 (53.2%) | 3.34 (58.2%) |
| **unaccounted** | 0.38 (1.5%) | **2.54 (46.8%)** | **2.40 (41.8%)** |

The instrumentation accounted for 98.5% of the frame *before* only because one term dominated
everything. Now that it is gone, **~45% of the frame is engine CPU work outside any timed GL call**
— scene traversal, culling, render-list building — which was always there and always invisible. That
is where the next performance question lives, and it needs its own instrument.

### Why the relocated third is not recoverable here

`glBufferSubData` patches in place, so the driver must ensure prior draws reading that range have
completed; a full respecify let it orphan instead. `D3DLOCK_NOOVERWRITE` is exactly the app promising
that synchronisation is unnecessary — and **there is no way to pass that promise to GL in a
browser**. WebGL2 has no buffer mapping, and emscripten's `glMapBufferRange` rejects
`GL_MAP_UNSYNCHRONIZED_BIT` outright and emulates the map with `malloc` + copy
(`src/lib/libwebgl.js:4174`). Checked before designing an experiment, which is what stopped a
pointless build-and-measure cycle (`AB-18`).

**Orphaning is now unsafe, not merely slower** (`AB-19`) — it discards the bytes outside the lock
that the sub-range path depends on. Legal only on `DISCARD`, which is ~11% of uploads. The in-tree
comment was rewritten from "was slower" to "would corrupt geometry", because the old wording invited
exactly the wrong retry now that its premise (672 KB per upload) had changed.

### The sub-range path now has cover

`runtime/test/buffer_range_smoke.cpp`, gated in `dx8wasm/scripts/ci.sh`. One buffer, two quads:
whole-buffer lock writes both red, then a lock at a **non-zero offset** rewrites only the right quad
green. Left must stay red (bytes outside the lock survived); right must be green (the range landed at
the right offset). **Mutation-tested** — replacing `up_off` with `0` fails it (`GT-13`). This closes
the `GT-09` gap where all 24 existing smokes lock whole buffers and never execute the new branch.

## Open, and deliberately not claimed

- ~~No cover for the sub-range path~~ — **closed**: `buffer_range_smoke`, mutation-tested, gated.
- ~~`gl.draw_ms` doubling unexplained~~ — **closed**: it is per-draw synchronisation cost, ~a third
  of the saving relocated (`AB-14`), and not recoverable in WebGL (`AB-18`).
- **Still no frame-matched *in-game* pixel proof.** The smoke covers the mechanism on a synthetic
  scene; it does not prove the *game* renders identically. Every menu screen sits over the animated
  shell map, so two captures never share a camera (a matched attempt differed in 86% of pixels purely
  from the panning camera). Four independent captures show correct terrain, water, vegetation, units
  and UI with no corruption — evidence, not proof. **Closing this needs a deterministic capture:
  replay-driven, or the shell map animation pinned.**
- **~45% of the frame is now unaccounted for** — engine CPU work outside any timed GL call. It was
  always there; removing the dominant term merely made it visible. It needs its own instrument
  before anyone reasons about it.
- **The backend convergence is NVIDIA-only and menu-only.** `AB-04`'s original 2.3× was measured on a
  *live skirmish*; this session's 1.06× is the menu shell map on one vendor. The banner copy was
  changed to stop asserting a multiplier at all, which is correct regardless — but "the gap is
  closed in a skirmish, on AMD/Intel" is **not** established.
- Stage B (per-buffer attribution, "why 67 uploads") was **not needed** — the fix landed on Stage A
  evidence alone. The question of whether some of those uploads are static geometry needlessly
  respecified is still open and still worth free wins.

## Incidental findings

- **`scratch-capture` had never been run. It works — but only with `GX_BUILD_DIR` set.** Its own
  usage comment says `node scratch-capture.mjs`, and with the default it dies with
  `build not found`, because `serve-game.mjs` defaults to `build/wasm-engine` while the Release tree
  is `build/wasm-engine-release`.
- Its full console log goes to a **hardcoded `/tmp/gx-console.log`**; stdout carries only
  `interesting.slice(-40)`, which silently truncates telemetry analysis to the last few windows.
  Hardcoded absolute paths are the subject of `RESULTS-2026-08-06-hardcoded-paths.md`.
- `dx8wasm`'s `d3d8.h` never defined `D3DLOCK_*`; the engine gets them from a vendored dxvk header.
  They are now defined locally in `device.cpp` (standard D3D8 values) so the SDK's public surface
  does not grow for the sake of an instrument.
