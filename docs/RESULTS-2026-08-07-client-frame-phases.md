<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Results — instrumenting the unaccounted 45% of the frame (2026-08-07)

**Outcome: the frame now accounts for itself to 99.7%. All of the missing time is inside
`TheDisplay->DRAW()`, split almost evenly between GL calls and W3D scene work. And the port is
vsync-capped at 60 fps, not running at the 184 fps an earlier reading of the same data implied.**

Follows [`RESULTS-2026-08-07-buffer-upload-ranges.md`](RESULTS-2026-08-07-buffer-upload-ranges.md),
which created the gap by removing the term that used to hide it.

## The question

After `GLBuffer::Unlock` stopped respecifying whole buffers, `frame.client` fell 24.96 → 5.43 ms and
the SDK's `gl.*` gauges — which had accounted for **98.5%** of the old frame — accounted for only
**53%**. The other ~2.5 ms was engine CPU work nothing had ever timed. It did not grow; removing the
dominant term made it visible.

## The instrument

Eleven per-second gauges around each phase of `GameClient::update()`, which is exactly what
`frame.client` wraps (`GameEngine.cpp:1191`).

**Aggregated in C++, not emitted per frame**, and that is not a detail. `GameEngine.cpp`'s own budget
note reasons from *"two spans plus one gauge a frame at 60 FPS is 180 records/second"* against a
1024-record ring — a premise the 4.6× had already made stale. Eleven more per frame would be ~700/s
on top of that, and this project has destroyed its own telemetry that way once already (`IM-07`).
Measured after: **zero dropped records**.

### `client.accounted_ms` — the completeness check, and it caught its own instrument

The sum of all phases is emitted alongside them, so `frame.client − client.accounted_ms` is what is
**still un-timed**. It is deliberately **signed**.

That mattered immediately. The first version counted frames only on the main path, while
`frame.client` counts *every* call to `update()` — including the intro/movie early return. Different
denominators, so the per-frame phase averages came out inflated, `client.accounted_ms` **exceeded**
`frame.client`, and the residual went **negative**:

```
display_draw_ms   5.620 ms   103.4% of frame.client     <- impossible
accounted         5.773 ms   106.2%
RESIDUAL         -0.338 ms    -6.2%                     <- impossible
```

A negative residual cannot occur in a correct accounting, so the check reported a bug in the
instrument rather than a fact about the frame. **An unsigned residual, or none, would have shown a
plausible ~94% and been believed.** Fixed by moving the frame count into a destructor so every exit
path is counted, and by timing the intro path into the same phases.

## Measured — ANGLE/OpenGL, RTX 4080 SUPER, menu shell map, 63 one-second windows

Numerator and denominator taken from the *same* window, so there is no mean-of-means and no
cross-window mixing.

| phase | ms | % of `frame.client` | what it is |
|---|---|---|---|
| **`display_draw_ms`** | **4.687** | **96.6%** | the 3D render — **contains every GL call** |
| `drawables_ms` | 0.117 | 2.4% | ghost objects + shroud + `updateDrawable` loop |
| `ingameui_ms` | 0.014 | 0.3% | `TheInGameUI` |
| `input_ms` | 0.010 | 0.2% | snow, anim2d, keyboard, Eva, mouse |
| `shell_ms` | 0.003 | 0.1% | `TheShell` |
| `strings_ms` | 0.002 | 0.0% | `DisplayStringManager` |
| `window_ms` | 0.002 | 0.0% | `TheWindowManager` |
| `video_ms` | 0.001 | 0.0% | `TheVideoPlayer` |
| `terrain_ms` | 0.001 | 0.0% | `TheTerrainVisual` |
| `display_update_ms` | 0.001 | 0.0% | `TheDisplay->UPDATE` |
| **accounted** | **4.838** | **99.7%** | |
| **residual** | **+0.015** | **+0.3%** | signed — negative would mean the instrument is wrong |

### The answer

**The unaccounted time was never spread across the client frame. It is all inside
`TheDisplay->DRAW()`**, which is 96.6% of `frame.client` on its own. Everything else in
`GameClient::update()` — input, UI, shell, terrain, strings, window, video, and the entire
per-drawable loop — sums to **under 3.4%**.

Splitting that phase against the SDK's GL gauges:

| inside `display_draw` (4.687 ms) | ms |
|---|---|
| GL calls timed by the SDK (`draw + state + tex + buf`) | **2.267** |
| **non-GL scene work** — traversal, culling, render-list building | **2.421** |

So the "missing 45%" is **W3D scene work that produces the draw calls**, and it is roughly the same
size as the driver cost it feeds.

## The correction: the port is vsync-capped at 60 fps, not running at 184

`frame.client` is emitted per frame, so counting its spans between the once-per-second gauge
emissions gives the **actual** frame rate:

| | frames/sec measured | on-screen FPS counter | previously published |
|---|---|---|---|
| ANGLE/GL before | **33.8** | 37 | 40 |
| ANGLE/GL after | **59.3** (max 61) | 58 | **184** ❌ |

**`1000 / frame.client` is not the frame rate.** It was *approximately* right before the fix, because
buffer uploads dominated so heavily that `frame.client` was ~84% of the wall-clock frame. After the
fix `frame.client` is **29% of a 16.7 ms frame**, and the same formula silently became 3× wrong. The
on-screen FPS counter — 37 → 58 — was correct the whole time and disagreed with the published number
without anyone noticing.

`client.frames` is now emitted for exactly this reason: **an average whose divisor is invisible
cannot be checked**, and here the divisor was itself the answer.

### What that means

The port is no longer CPU-bound in the client frame. It renders 4.85 ms of work into a 16.7 ms
budget and then waits. Further optimisation of `frame.client` **will not raise the frame rate on this
hardware** — it buys headroom for weaker GPUs, mobile, and high-refresh displays, which is a real but
different goal.

⚠️ Caveat: this is a **headless capture**, where the browser's rAF cadence may not match a normal
window. The 60 cap should be confirmed in a real browser before it is treated as settled.

## Findings

| ID | |
|---|---|
| `IM-11` | A completeness check must be **signed**. A negative residual is impossible and is how the instrument caught its own denominator bug. |
| `IM-12` | **Emit the denominator.** An average whose divisor is invisible cannot be checked — and here the divisor was the answer. |
| `IM-13` | **Count from a destructor** so every exit path is counted. One early return broke denominator parity between the span and the gauges. |
| `IM-14` | **Never compare a median against a mean.** The first analysis compared median-of-spans to mean-of-gauges and produced >100% accounting. |
| `IM-15` | **A derived quantity can be wrong while both its inputs are right.** `1000/frame.client` was ~right when the frame was one thing and 3× wrong when it stopped being. Re-derive ratios after the thing under them changes. |
| `AB-20` | The unaccounted time is **entirely inside `TheDisplay->DRAW()`** (96.6% of the client frame); everything else sums to under 3.4%. |
| `AB-21` | Inside that phase the split is ~50/50: **2.27 ms GL calls vs 2.42 ms non-GL scene work**. |
| `AB-22` | **The port is vsync-capped at ~60 fps** with `frame.client` at 29% of the wall-clock frame. Client-frame optimisation no longer raises frame rate on this hardware. |

## Open

- **The 2.42 ms of scene work is not broken down.** `TheDisplay->DRAW()` is one phase; what is inside
  it — W3D scene traversal, culling, sorting, the render list — has no instrument. That is the next
  layer, and it should follow the same rule: cheapest instrument that can kill a candidate first.
- **The 60 fps cap is unconfirmed outside headless.** See the caveat above.
- **Measured on the menu shell map only**, on NVIDIA. A live skirmish has more drawables and would
  shift the `drawables_ms` share, which is 2.4% here and might not stay there.
