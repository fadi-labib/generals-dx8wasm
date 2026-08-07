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
| **`frame.client` median** | **24.96 ms (40 fps)** | **5.43 ms (184 fps)** | **8.69 ms (115 fps)** | **5.74 ms (174 fps)** |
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

## Open, and deliberately not claimed

- **No frame-matched pixel proof exists for the sub-range path.** The 24 pixel smokes lock whole
  buffers, so they exercise the *unchanged* `glBufferData` path — `ci.sh` was green before the
  commit with the digest unchanged at `70f71745`, but that greenness does not cover the new code.
  An in-game comparison is also unavailable: every menu screen sits over the animated shell map, so
  two captures never share a camera (a matched attempt differed in 86% of pixels purely from the
  panning camera). Three independent captures show correct terrain, water, vegetation, units and UI
  with no corruption — evidence, not proof. **Closing this needs a deterministic capture:
  replay-driven, or the shell map animation pinned.**
- **`gl.draw_ms` roughly doubled** on both backends (0.96 → 1.99 GL, 1.29 → 2.38 Vulkan), and
  `gl.draws` per frame rose ~1.25×. Unexplained. Most likely the game simply renders more scene per
  frame once it is no longer upload-bound, but it has not been measured and should not be assumed.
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
