<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Results — instrumenting the unaccounted 45% of the frame (2026-08-07)

**Outcome: the frame now accounts for itself to 99.7%. All of the missing time is inside
`TheDisplay->DRAW()`, split almost evenly between GL calls and W3D scene work. The port runs at
~60 fps — not the 184 an earlier reading of the same data implied — capped by the browser's rAF
cadence, and even with that cap removed two thirds of the frame is outside the engine entirely.**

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

⚠️ Caveat: this is a **headless capture**. The *mechanism* is now settled (see the follow-up below:
removing the browser's cap raises the rate, so it is rAF and not the engine's `FramePacer`), but the
absolute 60 belongs to this environment's refresh cadence and should still be sanity-checked in a
normal window.

## Follow-up: what the 60 cap actually is — and why that demotes the next item

`AB-22` said "vsync-capped" and flagged it unconfirmed. Two mechanisms predicted **exactly 60**:

- **H1 — the browser.** `emscripten_set_main_loop(wasm_engine_frame, 0, 1)`; the `0` means
  requestAnimationFrame drives the loop, which follows display refresh.
- **H2 — the engine's own limiter.** `GlobalData.cpp:653` sets `m_framesPerSecondLimit = 60`, and
  `FramePacer::update()` calls `m_frameRateLimit.wait(maxFps)`.

**Both fit the observation perfectly, which is precisely why neither could be believed** — a
coincidence that reads as confirmation. Decision rule fixed first: remove the browser's cap; if fps
rises the limit was H1, if it stays at 60 it was H2.

| | fps median | mean | p10 | p90 | `frame.client` |
|---|---|---|---|---|---|
| default (rAF) | **60** | 59.8 | 59 | 61 | 4.84 ms |
| `--disable-gpu-vsync --disable-frame-rate-limit` | **88** | 92.4 | 85 | 90 | 3.06 ms |

**H1. The cap is the browser's rAF cadence.** The engine's `FramePacer` is not what holds it at 60 —
and the reason turns out to be recorded, in a code comment and nowhere else (`AB-26`).
`FrameRateLimit.cpp:52-58` short-circuits the limiter under `__EMSCRIPTEN__`:

> *"never limit on the browser. requestAnimationFrame already paces the engine loop to the display
> refresh; an extra sleep + busy-wait here spins each frame out to the full frame budget, which
> pushes it past the vsync window so the compositor locks to half-rate (60 -> 30 fps), AND it burns
> the engine thread."*

So the alternative was already tried: **stacking the engine's limiter on top of rAF halved the frame
rate**, because the inner limiter converts slack into missed vsync deadlines. Two frame limiters in
series are worse than one (`AB-25`).

### So why is there a cap at all?

Because rAF *is* the browser's frame contract, and it is the right default:

- it fires **once per display refresh**, so there is no tearing and no frame rendered that nobody
  sees;
- hidden and background tabs are throttled automatically, which is free power saving;
- the alternative measured here (`--disable-gpu-vsync --disable-frame-rate-limit`) burns CPU and GPU
  producing invisible frames.

**And the cap is the display's, not the number 60.** rAF follows refresh rate: on a 144 Hz monitor it
fires at 144, and since measured capability is ~88 fps the port would be **capability-bound there,
not cap-bound** — which is exactly the case where the demoted scene-work breakdown would start to
pay (`AB-22`).

### The part that changes the roadmap

| | capped (rAF 60) | uncapped |
|---|---|---|
| wall-clock frame | 16.67 ms | 11.36 ms (88 fps) |
| `frame.client` | 4.84 ms (29.0%) | 3.06 ms (26.9%) |
| `frame.logic` | 1.12 ms (6.7%) | 0.71 ms (6.3%) |
| `gl.present_ms` | 0.105 ms (0.6%) | 0.036 ms (0.3%) |
| **engine total** | **6.06 ms (36.4%)** | **3.81 ms (33.5%)** |
| **outside the engine** | **10.60 ms (63.6%)** | **7.56 ms (66.5%)** |

**Even uncapped, two thirds of the frame is spent outside the engine** — browser compositing, GPU
execution of already-issued commands, and rAF scheduling. The CPU-side `gl.*` gauges time the *API
call*, not the GPU work it queues, so that work lands here.

**This demotes breaking down the 2.42 ms of scene work.** At 60 Hz it buys nothing at all — the
frame is cap-bound. Uncapped, removing *every millisecond of client work* would take 88 → ~120 fps as
a hard ceiling, and the 2.42 ms specifically is worth ~21% of frame time in the best case and 0% in
the common one. A three-minute measurement demoted several hours of planned work.

**What the 7.56 ms is remains unknown**, and is now the only performance question worth asking.
Candidates, none tested: GPU execution time, canvas compositing, rAF scheduling overhead. Note this
would mean the port is GPU-bound uncapped — which is in tension with the 2026-08-06 observation that
the 4080 sat at *idle clocks* mid-skirmish (that was measured when the CPU was the bottleneck, so it
is not a contradiction, but it is not evidence either).

## Validation: the menu-only numbers, checked against a real battle

Everything above was measured on the menu shell map. That is a caveat on *all* of it, and the two
conclusions most exposed to it were "`TheDisplay->DRAW()` is 96.6% of the frame" and the cap-bound
demotion of the scene-work item. **Falsification conditions were fixed before measuring:**

- if skirmish fps drops below 60, the port is not cap-bound in real play and the demotion is wrong;
- if `drawables_ms` exceeds ~20% of `frame.client`, the phase table was a menu artifact.

### First attempt was a weaker test than the thing it checked

A live skirmish (`Maps\Alpine Assault.map`, hard AI) reached a real match — and produced **211 draws
against the menu's 531**. An early base is emptier than the shell map, so this "more realistic"
scenario stressed the system *less* than the measurement being validated. Confirming against it would
have proved nothing (`IM-17`). The engine's own `-stress` mode was needed: it spawns up to **400
units** in batches of 20 and forces mutual hostility so they actually fight (`GameEngine.cpp:1260`).

### Result — 271 windows, up to 400 units in combat, run to defeat

| | menu | sparse skirmish | **stress, busiest 10%** |
|---|---|---|---|
| fps | 59.8 | 60.5 | **60.4** |
| `gl.draws` | 531 | 211 | **566** |
| `frame.client` | 4.853 ms | 3.920 | **3.766 ms** (of a 16.67 budget) |
| `display_draw_ms` | 96.6% | 94.5% | **91.5%** |
| `drawables_ms` | 2.4% | 3.1% | **4.7%** |
| residual | +0.015 | +0.015 | **+0.004** |

**FPS across the whole run: min 57.0, median 61.0, and zero of 271 windows below 55.**

Both conditions held. `drawables_ms` roughly doubled — the direction the concern predicted — but
stayed marginal, and the frame never left the cap. **The cap-bound conclusion and the scene-work
demotion survive.** The instrument's signed residual stayed at +0.004 ms under full load, which is
also the strongest evidence so far that the phase accounting is correct.

### The surprise: the menu is the heaviest scene

**A 400-unit battle costs less per client frame than the main menu** (3.766 ms vs 4.853 ms). The
shell map is a fully detailed 3D scene rendered behind the menu; a battle view is mostly terrain plus
sprites. So rendering work validated on the menu is, if anything, **conservative** — the opposite of
the natural assumption that gameplay must be the harder case (`AB-29`).

Even at peak the port uses **23% of its frame budget**, leaving ~77% idle.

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
| `AB-28` | **The menu-only numbers were NOT artifacts** — confirmed under a 400-unit battle: fps min 57 / median 61 / zero windows below 55, `display_draw` still 91.5%, `drawables_ms` 2.4% → 4.7%. Both pre-registered falsification conditions held. |
| `AB-29` | **The main menu is a heavier client frame than a 400-unit battle** (4.853 ms vs 3.766 ms). Menu-validated rendering work is conservative, not optimistic. |
| `IM-17` | **A more realistic scenario can be a weaker test.** The first skirmish had 211 draws against the menu's 531; confirming against it would have proved nothing. Check that a falsification attempt actually exceeds the original conditions. |
| `AB-22` | **The port is capped at ~60 fps** with `frame.client` at 29% of the wall-clock frame. Client-frame optimisation no longer raises frame rate on this hardware. |
| `AB-23` | **The cap is the browser's rAF cadence, not the engine's own limiter** — confirmed by removing it (60 → 88 fps median). Both mechanisms predicted *exactly 60*: `emscripten_set_main_loop(..., 0, ...)` follows display refresh, and `m_framesPerSecondLimit = 60` with `FramePacer::update()` calling `m_frameRateLimit.wait()`. **Two independent causes agreeing on the observed value is not confirmation of either** — it is the strongest possible reason to measure. |
| `AB-24` | **Even uncapped, two thirds of the frame is outside the engine**: client + logic + present is 3.81 ms of an 11.36 ms frame (33.5%). The port is not limited by engine CPU work at all. Eliminating *every* millisecond of client work would reach ~120 fps as a hard ceiling. The CPU-side `gl.*` gauges time the API call, not the GPU work it queues, so that work lands in this 7.56 ms. |
| `IM-16` | **A three-minute discriminating experiment can demote hours of planned work.** Breaking down the 2.42 ms of scene work was the top remaining performance item; removing the browser frame cap showed it is worth ~21% of frame time in the best case and **0% in the common one**. Run the cheap experiment that bounds the payoff *before* the expensive one that pursues it. |

## Open

- **The 2.42 ms of scene work is not broken down.** `TheDisplay->DRAW()` is one phase; what is inside
  it — W3D scene traversal, culling, sorting, the render list — has no instrument. That is the next
  layer, and it should follow the same rule: cheapest instrument that can kill a candidate first.
- **The 60 fps cap is unconfirmed outside headless.** See the caveat above.
- **Measured on the menu shell map only**, on NVIDIA. A live skirmish has more drawables and would
  shift the `drawables_ms` share, which is 2.4% here and might not stay there.
