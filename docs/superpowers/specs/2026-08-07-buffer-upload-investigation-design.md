<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Design — impact-ordered plan, with instrumentation before every hypothesis

**Date:** 2026-08-07
**Supersedes the *ordering* in** [`../../NEXT-SESSION-2026-08-07.md`](../../NEXT-SESSION-2026-08-07.md).
[`../../OPEN-ITEMS.md`](../../OPEN-ITEMS.md) remains the authority on *what* is open; this file is the
authority on *in what order and on what evidence*.

## The governing rule

**Instrument before testing a hypothesis.** Every item below that rests on a belief about why
something is slow or broken gets a measurement step *first*, and that measurement step is designed so
it can **kill** the work that follows it.

This is not a stylistic preference here. `AB-05` is four hours this project spent on a mechanism that
explained every symptom and was false. `GT-08` is a buffer change committed on the strength of four
mechanical guardrails that were not a rendering test. The rule is the scar tissue from both.

## Why the order changed

`NEXT-SESSION-2026-08-07.md` lists *fix `GLBuffer::Unlock`* at #3 and *ask why there are 67 buffer
uploads per frame* at #4. **Those swap.** The fix rests on an untested assumption about what the
engine actually locks; the investigation is what tests it. Fixing first means the measurement can
only ever confirm a decision already made.

Two other moves:

- **The SDK dependency preflight goes first** — for dependency, not impact. The approved risk gate
  requires `dx8wasm/scripts/ci.sh` green *before* the buffer commit, and that is precisely the script
  with no preflight (`HP-09`). Ten minutes so the gate we are about to lean on cannot die with a
  misleading `ERR_MODULE_NOT_FOUND` naming an innocent file.
- **`scratch-capture` is pulled out of the "four never-run harnesses" group** and run early. It is a
  *capture* harness — measurement infrastructure for everything below it. If it has been red for an
  unknown length of time, that should be known before its numbers are trusted, not after.

## Impact order

| P | Item | Rationale |
|---|------|-----------|
| 0 | SDK dependency preflight (`HP-09`) | Dependency of the P3 risk gate. ~10 min. |
| 0 | Run `scratch-capture` once | Measurement infrastructure for P1–P3. |
| 1 | **Stage A instrument** | Decides the fate of 5.3 ms of an 8.4 ms frame (63%). No behaviour change. |
| 2 | **Stage B instrument** + "why 67 uploads" | Only if A survives. Also finds static geometry needlessly respecified — free to remove, and helps every vendor, unlike the ANGLE flag. |
| 3 | `Unlock` honours the locked range | Gated on A+B evidence **and** the full pixel proof. |
| 4 | `mp-2p`, `mp-nav`, `video-test` | Cheap, unbounded unknown, no dependents. |
| 5 | Options check-box un-quarantine | Self-declared low severity; `touch-gadget-test` covers the same gadget. |
| 6 | Favicon from the player's own install (`0f`) | Cosmetic, self-contained. |
| — | Windows + Android captures; judgment questions | Human-only, no dependencies, parallel to all of the above. |

---

## The hypothesis under test

`Core/Libraries/Source/WWVegas/WW3D2/dx8vertexbuffer.cpp:852-856` locks the dynamic vertex buffer as a
**ring-buffer sub-allocation**:

```cpp
Lock(VertexBufferOffset * fvf_size,                       // offset
     Get_Vertex_Count() * fvf_size,                       // size
     &Vertices,
     D3DLOCK_NOSYSLOCK | (!VertexBufferOffset ? D3DLOCK_DISCARD : D3DLOCK_NOOVERWRITE));
```

`DEFAULT_VB_SIZE` is 5000 vertices (`:50`), so the buffer is roughly 160–200 KB while a typical batch
lock is a few hundred vertices. `dx8indexbuffer.cpp:438` does the same for indices.

Meanwhile `dx8wasm/runtime/d3d8webgl/device.cpp:120` is:

```cpp
HRESULT Lock(UINT off, UINT, BYTE** pp) { ... }   // the size parameter is unnamed and discarded
```

and both wrappers (`:176`, `:190`) discard the `DWORD` flags. So `Unlock` re-uploads `cpu.size()` —
the entire buffer — every time, because it has no way to know otherwise.

**Hypothesis:** honouring the locked range with `glBufferSubData` removes most of 5.3 ms.

**This is exactly the shape of `AB-05`** — a mechanism that explains the symptom perfectly. It is a
prior, not a finding. Stage A exists to kill it cheaply if it is wrong.

---

## Stage A — the kill switch (~25 lines, zero behaviour change)

### State

`Lock` and `Unlock` are separated in time, so the range must be stashed on the buffer:

```cpp
UINT  lock_off = 0, lock_size = 0;
DWORD lock_flags = 0;
// D3D8: Lock(0, 0, ...) means the ENTIRE buffer.
effective = lock_size ? lock_size : (cpu.size() - lock_off);
```

Threading the flags through requires touching `VertexBuffer8::Lock` (`:176`) and
`IndexBuffer8::Lock` (`:190`), which currently drop them.

### Gauges

Six new, emitted at the existing once-per-second site (`device.cpp:741-757`) as per-frame averages:

`gl.buf_bytes_uploaded` · `gl.buf_bytes_locked` · `gl.buf_waste_ratio` ·
`gl.buf_whole_locks` · `gl.buf_discard` · `gl.buf_nooverwrite`

### Ring budget — stated because this is a documented failure mode

The engine emits ~3 records/frame: 390/s at 130 fps. Existing gauges 9/s, new 6/s → **~405/s against
a 1024-record ring**. Fits with margin.

The comment at `device.cpp:73-89` records the run where this arithmetic was not done: the
`GL_DYNAMIC_DRAW` fix made the game fast enough that per-frame emission overflowed the ring, and
`options-roundtrip-test` failed on `telemetry ring dropped 24693 record(s)` — correctly refusing to
trust counts it knew were incomplete. **Instrumentation has to budget for the best case, not the case
that motivated it.**

### The decision rule — fixed before any number is taken

Both conditions are required to proceed to Stage B and P3.

**1. There are bytes to save.**
`predicted_saving = 5.3 ms × (1 − 1/waste_ratio)`. Require **≥ 1.5 ms** (~18% of frame) to justify a
change that can alter what is drawn. That is `waste_ratio ≥ ~1.4`.

**2. Saving bytes actually saves time.**
`AB-06` established the 461 µs upload was a **pipeline stall, not transfer cost**, and stall cost is
per-call, not per-byte. The `GL_DYNAMIC_DRAW` hint already attacked the stall. If the remaining
~79 µs/upload is *still* stall-dominated, cutting bytes buys nothing.

*Test:* compare a light and a heavy scene. If `buf_upload_ms / buf_uploads` stays flat while
`buf_bytes_uploaded` varies, the cost is fixed per call and **P3 is dead regardless of the waste
ratio**.

Either condition failing closes the item as *measured, no win available* — for ~25 lines and no
rendering risk.

> Condition 2 is the one a waste-ratio-only instrument would let you walk past: you would measure a
> 10× waste, land a correctness-risky fix, save nothing, and have a number that "proved" you were
> right. A hypothesis needs an instrument that can distinguish the *mechanism*, not merely confirm
> the *symptom*.

### Error handling

- **Out-of-range locks.** `Lock` currently does no bounds check at all — `*pp = cpu.data() + off`
  hands out a pointer past the staging vector for an out-of-range offset. This is a latent defect
  independent of this work. Stage A **clamps for accounting purposes and counts**
  (`gl.buf_lock_oob`); it does not otherwise change behaviour. Fix only if the counter fires.
- **Unmatched `Unlock`.** Counted as `gl.buf_unlock_unmatched`; lock state is cleared at `Unlock` so
  a stale range cannot silently corrupt the ratio.
- **Doubles throughout, never cast to 32-bit.** The file records that a saturating `fptoui` silently
  killed the telemetry pump once (`runtime/telemetry/telemetry.cpp`, `now_ms()`).

### Testing — the oracle problem

`HARNESS-TRAPS.md` records that this project's characteristic failure is a test that passes without
touching the thing it names, and instrumentation is unusually easy to fake green. So:

1. **Synthetic oracle.** `Lock(0, 0)` → `Unlock` must yield `waste_ratio == 1.0`; `Lock(0, n/2)` →
   `Unlock` must yield `2.0`. A ratio hard-coded or accidentally always-1.0 cannot produce both.
2. **Ring-drop assertion.** The run must contain no `telemetry ring dropped` record. This is the
   exact failure that bit before, so it is asserted rather than assumed.
3. **Pixel proof.** `dx8wasm/scripts/ci.sh` (24 pixel smokes + determinism) must be green. Stage A
   changes no GL call, so this should be trivially green — which is the point: it establishes the
   baseline the P3 comparison is made against.

---

## Stage B — where the waste is (only if A survives)

Per-`GLBuffer` stats stored inline (no hot-path map lookup), with a registry walked at dump time by
an `EMSCRIPTEN_KEEPALIVE` function returning JSON, called once by the harness after N seconds.

**Not through the telemetry ring.** ~67 uploads/frame × 60 fps ≈ 4000 records/s against a 1024
capacity. One snapshot record instead of thousands.

Answers the "why 67 uploads" question directly by shape:

- same buffer id uploading ~60×/frame → the dynamic ring, behaving as designed
- ~60 distinct buffers uploading once each → **static geometry being needlessly respecified**, which
  is free to remove and helps every vendor including the Mesa machines that were already fast

## P3 — the fix, and its gate

Land only on: a measured win satisfying **both** Stage A conditions, **and**
`dx8wasm/scripts/ci.sh` green **before** the commit, **and** a before/after frame measurement on both
ANGLE backends (`frame.client`, `gl.buf_upload_ms`, `gl.buf_uploads`).

This is `GT-08` applied as a gate rather than recorded as a regret.

**Explicitly out of scope, falsified:** draw-call batching and a WebGPU backend. Draws are 1.9% of
the frame (`AB-05`). Both carry an explicit do-not-start in §0b and the SDK roadmap Phase 5.

**Also recorded as tried and worse:** explicit orphaning (`glBufferData(size, NULL, hint)` then
`glBufferSubData`) cost 726 µs/upload on GL, up from 462 (`device.cpp:144-149`). The comment exists so
nobody re-derives it from first principles and re-lands it.

## P5 — Options check-box: the instrument is the discriminator

Before bisecting `scripts/cdp-input.mjs` and the engine against 2026-07-31, run
`TOGGLE_VIA=pointerevent`. It isolates native-CDP dispatch from in-page dispatch and says *which side*
regressed. Bisecting two repos without that is searching a space twice as large as necessary.

`GX_REQUIRE_CHECKBOX=1` going green is the definition of fixed, and the quarantine block says to
delete itself then.
