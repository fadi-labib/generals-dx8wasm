<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# What the 2026-08-07 session did NOT establish

A deliberate inventory of the gaps, written because the session produced a 4.6× frame improvement
and 60 findings, and a result of that size invites more confidence than the evidence supports. Every
item below is something a reader could reasonably assume was covered and is not.

Companion to [`LESSONS-2026-08-07.md`](LESSONS-2026-08-07.md) (what *was* found) and
[`OPEN-ITEMS.md`](../OPEN-ITEMS.md) (the authority on what is open).

---

## 1. Performance regression gating — ~~absent~~ **partly closed same day** ✅⚠️

> **Update:** `web-runtime/perf-guard.mjs` now asserts `gl.buf_waste_ratio` under `CI_HEAVY`
> (threshold 1.5; fixed 1.004, regressed 128.16), verified against a real pre-fix build and
> coverage-checked so it cannot pass vacuously. **A time bound on `frame.client` is still absent**,
> so a regression that keeps the ratio at 1.0 but doubles the frame some other way remains
> undetected. The section below is kept as written, because the reasoning is the point.

The session made the frame **4.6× faster**, built instruments that measure it precisely, and left
**no gate that would notice it regressing**. Verified by search: across `scripts/ci.sh` and every
`web-runtime/*.mjs`, `frame.client` is referenced only for **presence and count**, never magnitude,
and `gl.buf_waste_ratio` is asserted **nowhere**.

**This makes a claim made earlier in the session false.** `gl.buf_waste_ratio` sitting at exactly
1.0 was described as *"a permanent regression detector — anything that goes back to respecifying
whole buffers shows up here as the ratio climbing, in every ordinary capture."* It detects nothing,
because nothing reads it. That is the same defect class as everything else this session found: a
guard that describes a protection it does not provide (`GT-23`).

A change could take the frame from 5.4 ms back to 25 ms and every gate stays green.

- [x] ~~Assert `gl.buf_waste_ratio` in a CI_HEAVY capture~~ — **done**, see the update above.
- [ ] Assert an upper bound on `gl.buf_upload_ms` or `frame.client`. A loose bound that catches an
      order of magnitude is worth far more than none; it does not need to be tight to be useful.
- [ ] Note the obstacle honestly: these need a real GPU and a Release engine, so they belong in
      `CI_HEAVY`, which is not run on the hosted path.

## 2. The instrument is resolution-limited, and some numbers are below the floor

`performance.now()` in the game's context ticks at **5 µs** — measured, not assumed
(`crossOriginIsolated: true`, so the coarse 100 µs clamp does not apply; a non-isolated page in the
same browser measures 100 µs).

| phase | reported | clock ticks | reading |
|---|---|---|---|
| `client.display_draw_ms` | 4.687 ms | ~937 | real |
| `client.drawables_ms` | 0.117 ms | ~23 | real |
| `client.shell_ms`, `strings_ms`, `terrain_ms`, `video_ms`, `display_update_ms` | 0.001–0.003 ms | **< 1 tick** | **not measurements** |
| residual | +0.015 ms | ~3 | **within quantization noise** |

The small phases are **bounded, not measured** — each is ≲5 µs/frame, which is still sufficient to
conclude they do not matter, but their printed values must not be quoted as data.

More importantly this **corrects an overclaim**: "99.7% accounted, residual +0.3%" was reported as
though the 0.3% were a real residual. With two clock reads per phase across ten phases, up to ±50 µs
of quantization is possible against a residual of +15 µs. **The residual is statistically
indistinguishable from zero** — a better result than claimed, arrived at for a different reason than
given (`IM-18`).

## 3. Every measurement is one machine, one configuration

| dimension | what was tested | what was not |
|---|---|---|
| GPU | NVIDIA RTX 4080 SUPER | **AMD, Intel, Mesa** — and `AB-04`'s original finding was vendor-sensitive; an integrated AMD/Mesa box *beat* the 4080 on the OpenGL path |
| OS | Linux | **Windows** (predicted D3D11, unmeasured), **Android** (predicted to need the buffer work more) |
| Browser | Chromium | **Firefox, Safari** — both fail the BYO capability check by design, so the port is Chromium-only in practice |
| Mode | **headless** | a real browser window. The rAF-cap conclusion (`AB-23`) is headless-derived; the mechanism is settled but the absolute 60 belongs to this environment |

The backend-convergence claim (`AB-16`) is the most exposed: it is NVIDIA-only *and* menu-only, while
the finding it replaced was measured in a live skirmish.

## 4. No human has verified any of it

Everything green this session is machine-verified. Still unanswered, and unchanged from the previous
session's list:

- **Audio** — never checked in any of this work.
- **Does the game feel right** at the new frame rate — a question no gauge answers.
- **A real second player** — all multiplayer evidence is two headless instances on one box.
- **T7's trustworthiness items** — whether the BYO wizard reads as legitimate to a stranger.

## 5. The pixel proof is narrower than its name

`pixel-proof.mjs` establishes that baseline and fixed builds render **identically on a static menu
with `-noshellmap`**. It does not cover:

- **a live battle** — no frame-matched comparison exists for gameplay;
- **map loading, water, shadows, particles, cinematics** — none of these paths were compared;
- **anything automatable** — a reference PNG is EA artwork and can never be committed, so the
  before/after comparison is permanently a **manual** procedure. CI gates only that the scene stays
  deterministic and still drives the path (`GT-19`).

## 6. Known-missing capabilities, unchanged by this session

From [`OPEN-ITEMS.md`](../OPEN-ITEMS.md) §2, none of which this session touched:

- **A bundle over ~2 GB silently loses half its data** ❌
- **Cinematics do not reach the player** ❌ — *confirmed again today* by `video-test`, which captured
  the menu instead of the logo/sizzle and printed zero video/FFmpeg lines (`GT-22`)
- **Mobile / touch controls** ❌

## 7. Smaller gaps this session opened or left

- **The buffer instrument's gauges have no test.** `buffer_range_smoke` covers the upload *path*;
  nothing covers the `gl.buf_*` gauges. Blocked on a real obstacle: they emit once per second from
  `Present`, so a one-frame smoke would assert across an emission that never happened.
- **`mp-2p` is stale** — stuck at the ONLINE/NETWORK submenu, naming screenshots for stages it never
  reaches. Labelled, not fixed or retired.
- **The 7.56 ms outside the engine is unexplained.** `EXT_disjoint_timer_query_webgl2` *is*
  available, so the investigation is possible; the payoff is bounded low at 60 Hz, which is why it
  was not started.
- **The multiplayer slowest-player coupling (`AB-27`) is read from source, never measured.** No match
  with a deliberately handicapped client has been run.
- **The latent unbounded `Lock`** in `GLBuffer` still does no bounds check; `gl.buf_lock_oob` counts
  it and has always read 0, so it is watched rather than fixed.

---

## The through-line

Four of the seven sections above are gaps in **verification of things that were reported as
established**, and two of them — §1 and §2 — are this session's own claims failing the standard it
spent the day applying to everything else. That is not incidental: **the more measurement a session
does, the more authority its remaining unmeasured claims borrow from the measured ones.**

The transferable rule: after a session that produces numbers, audit which of *its own* statements
were measured and which were narration.
