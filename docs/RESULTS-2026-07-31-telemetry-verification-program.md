<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Results — 2026-07-31: the lessons library

`dx8wasm/docs/PORTING_METHOD.md` §6 lists, among this project's own conventions,
"**a lessons library with stable IDs** — every painful debug becomes a citable artifact."
It had never been written. This file is it.

The material comes from three months of porting C&C Generals Zero Hour to the browser on
the dx8wasm SDK: session reports under `docs/`, a per-fact memory database, and — the
urgent part — the workspace directory of the 2026-07-30 telemetry-and-verification
program (`.superpowers/sdd/2026-07-30-telemetry-and-verification-program/`, a ledger plus
~25 task reports), which is **git-ignored and deleted when the program completes**. Three
separate reviews independently flagged that findings living only there would evaporate.
Moving them into version control is the point of this document.

---

## What the program achieved and measured

The lessons below are the by-product; these are the results. Read this section as the
report, the rest as the library.

**The telemetry spine went from silently delivering nothing to 10360 records.** The port had
a lock-free ring, producers, a pump and a JS sink, all of which "worked" in isolation, and
the whole path delivered **zero** records under real load — the pump's rate-limit gate
latched shut on frame one and stayed shut (**EW-01**). After the fix, one real-GPU in-game
skirmish capture:

| key | count | mean | max |
|---|---|---|---|
| `frame.client` | 6748 | 7.454 ms | 98.825 ms |
| `frame.logic` | 3376 | 1.203 ms | 1675.650 ms |

10360 records, `seq` contiguous 0..10359 — no gaps in the delivered stream. The same command
had previously reported `spans=0`. (The `frame.logic` maximum is a single map-load
first-frame outlier, not steady state.) The pump now also publishes its own loss count as a
`tel.dropped` counter record, so a gate asserting "zero records of key X" can finally
distinguish *X did not happen* from *X was dropped* (**TV-05**, **TV-06**).

**The input wall came down, with a gate that discriminates the setting it toggles.**
`web-runtime/options-roundtrip-test.mjs` drives Main Menu → Options → toggle → ACCEPT
entirely through CDP-synthesized input on a real GPU, and asserts on the one settings key
the control under test owns (`UseAlternateMouse` flipping `no`→`yes`), absent before and
present after — not on "the file changed", which ACCEPT satisfies unconditionally by writing
~8 unrelated keys (**TV-12**). Touch taps activate push buttons first-try; a check box still
does not (**OQ-02**).

**The D3D8 gap is now measured rather than guessed.** Three scenarios (menu, skirmish,
campaign), all `seq`-contiguous with `malformed = 0`: **12 distinct unhandled tokens**,
identically 12 in each, with per-scenario counts differing substantially — so the figure is
real, not an accumulator nobody reset. **None of the five gaps the plan had guessed at**
(second texture stage, `D3DFVF_SPECULAR`, multi-texcoord, per-stage alpha op, EXP/EXP2 fog)
appears in the hits at all. And the headline number inverts the obvious reading: the top
token is `D3DRS_PATCHSEGMENTS` at **40138 hits**, which the SDK should **no-op deliberately,
not implement** — W3D smuggles a float bit-pattern through `SetRenderState` on the
per-shader-apply path, and GeneralsX greps it out of its own logs as known noise. Second is
`D3DRS_FILLMODE` at 19392, set unconditionally to `D3DFILL_SOLID`, already the WebGL
default. Roughly 97% of measured hits would have sent the next SDK slice at nothing
(**DG-09**, **DG-10**).

**The replay-determinism gate passes.** `web-runtime/replay-determinism-test.mjs` records a
skirmish, plays the `.rep` back and asserts on the telemetry stream: **zero
`replay.crc_mismatch` records**, `replay.crc_compared = 8` — a counter emitted at the
comparator call site itself, positive proof playback comparison actually ran, closing a
hole where a boot that never entered playback could otherwise pass vacuously — over **4233**
`frame.logic` frames, `tel.dropped` **absent** (so no mismatch record could have been
silently dropped by the bounded ring), `seq` contiguous across every delivered record,
`malformed = 0`. The simulation is deterministic across a full record → playback cycle, and
this is the first automated divergence detector the port has ever had. These are the
re-verified figures after the gate's own calibration and vacuity gaps were closed
(`b232df6`); see **OQ-06** for the full before/after and what is still soft about the gate
itself. It is one green pair, not a guarantee over time.

**The integration repo now has CI.** `scripts/ci.sh` + `.github/workflows/ci.yml`:
submodule-cleanliness, commit authorship, SPDX headers and two browser-free suites on the
fast path; five real-GPU capture gates behind `CI_HEAVY=1`. Both fast-path guardrails were
proven to **fire**, not merely to pass — and proving them caught a real bug in the check
itself (**TV-10**). The heavy path has never run end to end (**OQ-07**).

---

## How to use this document

- **An ID is a citation handle.** `TV-09`, `EW-01`, `CC-04`. Cite them from commit
  messages, code comments, other docs, and future postmortems. Two-letter prefix =
  category; number = insertion order within it.
- **IDs are stable and append-only.** A lesson is never renumbered, and a retired one
  keeps its number with a note. Entries within a category are ordered **by ID, not by
  importance**, precisely so that adding one is an append and never a renumber. If you
  merge two lessons, keep both IDs and point one at the other.
- **A lesson's absence is not evidence of anything.** This library is what got written
  down by the people who happened to be looking. It is not a survey, not a checklist, and
  not a claim that the ground it does not cover is safe.
- **It spans both repos.** Many of these lessons are SDK-side
  (`/home/fla/projects/personal/dx8wasm`, the clean-room D3D8 → WebGL2 layer) rather than
  integration-side, because that is where the bugs were. Commit SHAs are labelled with
  their repo: **[sdk]** = dx8wasm, **[eng]** = the `engine/GeneralsX` submodule
  (`wasm-build`), **[int]** = this repo.
- **Statements are phrased for someone doing a different port.** The evidence is
  Generals-specific; the rule is meant not to be.
- **Where a source disagreed with the program ledger, the ledger wins**, because it is
  later — and the entry says so rather than choosing silently. Several entries below
  deliberately record a *weaker* claim than an earlier write-up made; those are marked.

Categories: `EW` emscripten-wasm · `DG` d3d8-graphics · `EI` engine-integration ·
`TV` testing-and-verification · `AP` asset-pipeline · `TP` tooling-and-process.
Then `CC` contradictions and corrections, and `OQ` still open.

---

## EW — Emscripten / wasm

**EW-01. `emscripten_get_now()` changes meaning under `-pthread`, and a narrowing cast of
it does not wrap — it saturates, so anything gated on it latches shut forever.**
Without `-pthread` it compiles to plain `performance.now()` (small, in-range ms). With
`-pthread` (required by `PROXY_TO_PTHREAD`), Emscripten's `libcore.js:1366-1371` redefines
it under `#if PTHREADS && !AUDIO_WORKLET` as `performance.timeOrigin + performance.now()`
(~1.7×10¹² ms) so every worker shares one time base. `(uint32_t)` of that cannot
represent it, and wasm's non-trapping `fptoui` **clamps to `0xFFFFFFFF`** rather than
wrapping (`tools/link.py:325` passes saturating lowering either way). The telemetry pump's
rate-limit gate stamped `g_lastFlushMs = 0xFFFFFFFF` on the first call, before any
producer had run, and every later frame computed `t - g_lastFlushMs == 0 < FLUSH_MS` and
early-returned: 30 s of live in-game play produced **zero** telemetry flushes, with the
ring, the producers and the JS bridge all otherwise working. Three live instances existed
— `runtime/telemetry/telemetry.cpp`, a duplicated clock helper in
`runtime/coverage/coverage.cpp`, and a Win32-timer compat shim
(`runtime/compatlib/win32_time.cpp`, backing `GetTickCount`/`timeGetTime`).
*Evidence:* [sdk] `6ef1c47`, `7870181`; post-fix real-GPU capture 10360 records, seq
contiguous 0..10359, `frame.client` n=6748 mean 7.454 ms, `frame.logic` n=3376 mean
1.203 ms — the same command previously gave `spans=0`. *Pointer:* `docs/TELEMETRY.md`.

**EW-02. Which Emscripten clock to use depends on which threads read the gated state — not
on copying the fix from the file next door.**
`emscripten_get_now()` under `-pthread` is absolute and therefore *thread-coherent*: a
subtraction across threads is monotone. `emscripten_performance_now()` is thread-relative
(no epoch offset, safe to ~49 days). A tally flush reachable from any thread
(`dx8wasm_get_coverage()`) stamped with the thread-relative clock underflows to a huge
unsigned when compared against another thread's base, forcing spurious immediate flushes
and defeating coalescing exactly when a reader polls. Rule: use the absolute clock widened
to `uint64_t` for cross-thread comparisons; use the thread-relative one only when a thread
compares a clock against itself. *Evidence:* task-4c review finding 2; fixed in [sdk]
`7870181`, which also documents the thread affinity in `runtime/include/dx8wasm/telemetry.h`.

**EW-03. Integer→integer narrowing wraps; float→integer narrowing on wasm saturates. Do
not reason about one from the other.**
`(DWORD)(uint64_t)ms` is *correct* for reproducing Win32 `GetTickCount`'s documented
32-bit wrap. `(DWORD)double` is a saturating latch (EW-01). The two look identical in a
diff. *Evidence:* `runtime/compatlib/win32_time.cpp` in [sdk] `7870181`; verified against
`NON_TRAPPING_FPTOINT` defaults.

**EW-04. JS-based exception handling (`-fexceptions`) deadlocks a pthread worker on
re-throw; use native wasm EH (`-fwasm-exceptions`).**
A caught-and-rethrown exception inside an INI loader hung forever under
`PROXY_TO_PTHREAD`. Rebuilding the whole target with `-fwasm-exceptions` fixed the hang
*and* was faster. *Pointer:* `engine/GeneralsX/cmake/emscripten.cmake`.

**EW-05. A loose-file read issued before the main thread starts pumping its FS-proxy queue
hangs or crashes, and no read-strategy change fixes it — only deferral does.**
`PROXY_TO_PTHREAD` proxies MEMFS I/O from the game thread to the main thread. During early
engine init, before the main loop services that queue, a chunked read loop hangs
indefinitely and a whole-file `fread` instead trips a wasm futex assertion
(`expected_null & NOTIFY_BIT` → `RuntimeError: unreachable`). The identical read later in
the frame works — proven by a Bink/movie read succeeding mid-game on the same FS path.
*Pointer:* `docs/RESULTS-2026-07-20-multiplayer-and-video.md` §3. See **OQ-03**.

**EW-06. A growable wasm heap is categorically unavailable with pthreads + WebGL2 — this
is not a tuning knob.**
`ALLOW_MEMORY_GROWTH=1` makes the shared heap a *resizable* `ArrayBuffer`; WebGL2 refuses
typed-array views into resizable buffers, breaking calls like `glUniformMatrix4fv`. A
fixed-heap port must solve RAM pressure by preloading less, not by making the heap
elastic. *Pointer:* `docs/ASSET-SIZE.md`. See **AP-02**.

**EW-07. `MAIN_THREAD_EM_ASM` from a worker is synchronous, which makes it a reliable
"not reached" vs "main thread wedged" discriminator.**
If a proxied call never arrives at its JS side while the engine keeps rendering at full
framerate, the main thread is not stuck (a documented separate failure mode here, EW-05) —
the call site simply never executed. *Pointer:* task-4c diagnosis; `docs/TELEMETRY.md`.

**EW-08. `emscripten_proxy_async` can hard-abort the whole module, and a `catch(...)`
around the frame loop does not catch it.**
Under heavy per-frame load the proxy queue for UI-event callbacks overflows;
`emscripten_proxy_async` returns 0 and Emscripten's own assertion aborts the module — an
unrecoverable black screen triggered by a DOM event, not a C++ exception. Exception-based
frame-loop hardening ([eng] `f947e7f0`) does nothing for it. See **OQ-04**.

**EW-09. `getifaddrs`/`gethostbyname` return a bogus unroutable address on wasm; anything
that advertises "my LAN IP" needs an explicit substitute from the real transport.**
Symptom shape worth memorising: broadcast discovery keeps working (it does not depend on
the advertised address) while unicast join to the advertised address silently times out.
Here the substitute is the WebRTC-assigned virtual IP. *Pointer:* `docs/MULTIPLAYER.md`.

**EW-10. A target can silently fail to inherit a project-wide compiler flag depending on
`include()` order, and it stays invisible until a specific language feature is used.**
`cmake/dx8.cmake` is included *before* `cmake/emscripten.cmake`'s global
`add_compile_options(-pthread)`, so the SDK backend target never got `-pthread`.
`telemetry.cpp` was the only `runtime/` file using `std::atomic`, so its atomics would have
compiled **non-atomic** — the ring's whole correctness argument, silently void. Fix
`-pthread` on the target (`target_compile_options`), not by reordering a global include
other things may depend on. *Evidence:* [int] `d1bc3da` / [eng] `4222a01d1`. Note the
same include-order bug still withholds `-fwasm-exceptions`, `-sUSE_ZLIB` and
`-sUSE_FREETYPE` from that target; unexercised today.

**EW-11. A worker pthread's `fprintf`/stderr is invisible to any page-attached
DevTools/CDP console. Budget for a telemetry ring on day one of a multithreaded port.**
`PROXY_TO_PTHREAD`'s main loop runs on a Web Worker and stdio there never reaches the
page, so "nothing is executing" conclusions drawn from an empty console are wrong.
Per-call `MAIN_THREAD_EM_ASM(console.log, …)` works but is too costly per frame; the
durable answer is a lock-free single-consumer ring drained ~1/s through a JS callback.
*Pointer:* `docs/INPUT-WALL-wasm.md`, `docs/TELEMETRY.md`.

**EW-12. Poll for WebGL context loss explicitly — the correct API is
`emscripten_is_webgl_context_lost`, not `emscripten_webgl_is_context_lost`.**
Mobile browsers revoke the context after a tab is backgrounded; every GL call afterwards
is a silent no-op that only sets an internal error, so a naive engine keeps "rendering"
into nothing — black canvas, no error, indistinguishable from a crash.

**EW-13. Runtime methods must be explicitly exported or Emscripten dead-strips them, and
the failure is attributed to the wrong layer.**
`Module.FS` needed `-sEXPORTED_RUNTIME_METHODS=FS`; without it every page-side call
aborted with `'FS' was not exported`. That had silently broken the BYO-assets importer —
whose entire job is `FS.writeFile` — for the feature's whole lifetime: "untested" had
actually meant "could not have worked". Before debugging a JS-side feature's logic, check
whether the runtime export it depends on is present. *Pointer:* `docs/OPEN-ITEMS.md` §0.
The same class bit the SDK's own test harness — see **TV-17**.

**EW-14. `#if defined(__linux__) || defined(__APPLE__)` gates silently fall through to the
`#else` (usually Windows) branch under Emscripten.**
Neither macro is defined there, so you get wrong integer widths and missing includes with
no compile error. Recurring fix: treat wasm as Linux, adding `|| defined(__EMSCRIPTEN__)`
to each gate as it is found — and expect more to exist than you have found.

**EW-15. `file_packager` flattens every packed archive into one virtual directory.**
This collapses a multi-directory, multi-pass load order into a single alphabetical pass.
See **EI-01** for the systemic precedence bug that causes.

**EW-16. CDP/browser-synthesized clicks do not grant `navigator.userActivation`.**
Autoplay-gated `AudioContext.resume()` and anything else gesture-gated therefore cannot be
validated by a headless/CDP harness at all — only a real human click satisfies it. Plan a
manual verification step for those, rather than a gate that will never be honest.

**EW-17. A CDP-injected `Module.preRun` hook is silently orphaned if the page later does
`var Module = {…}`.**
`Page.addScriptToEvaluateOnNewDocument` runs before every page script, but "before" does
not mean "survives": a plain reassignment replaces the object wholesale, so anything
attached to the previous one stops existing with no error and no side effect. This cost the
replay-determinism gate a full session — the recorded replay was never written into the
fresh IDBFS before the engine read it. Generic fix: poll for the *final* object (identified
by a property only the real page sets) and attach then, rather than seeding `window.X`
eagerly. *Evidence:* `web/game-html.mjs`; [int] `aee817c`. This produced a *silent
zero-signal* failure — see **TV-19**.

**EW-18. SDL3's Emscripten backend binds pointer events, not mouse events — a
synthesized-input layer that dispatches only `MouseEvent`s is invisible to the engine no
matter how well its timing is tuned, and native CDP input hides this because it produces
both event families at once.**
`Emscripten_set_pointer_event_callbacks` in `SDL_emscriptenevents.c` wires
`pointerdown`/`pointermove`/`pointerup` and never registers `mousedown`/`mouseup`, so a
hand-constructed `new MouseEvent` fires zero engine-side listeners regardless of
`isTrusted`, `detail`, or press/release timing. `web/touch-controls.js` dispatched
`MouseEvent`s only, so every tap on a check box was dropped silently while push buttons
kept working through an uncharacterised second path (SDL's own touch→mouse synthesis is
ruled out — `touch-controls.js` calls `stopImmediatePropagation()` on the touch events
precisely to suppress it). The reason a same-coordinate control test with native CDP input
(`Input.dispatchMouseEvent`) always looked fine is that CDP's dispatch is native browser
input, which the browser delivers as **both** a mouse event and a pointer event — so a
native-input control can never surface a mouse-only defect at all; it needs an in-page,
untrusted event of the same shape to be a valid control. Settled by a knob
(`TOGGLE_VIA=mouseevent|pointerevent` in `web-runtime/options-roundtrip-test.mjs`) that
actuates the same check box, same coordinate, same 40 ms nudge and 60 ms hold, varying only
the event constructor: `mouseevent` fails, `pointerevent` passes. Fix: `emit()` in
`web/touch-controls.js` now dispatches the pointer event *and* the mouse event, as real
hardware input does — the engine reads the former, page-level listeners the latter.
*Evidence:* [int] `5f64705`; regression gate `web-runtime/touch-gadget-test.mjs`.
**Corrects CC-09 and retires TV-14's zero-gap-down/up hypothesis** — the nudge and hold
were held constant across the `TOGGLE_VIA` arms, excluding timing as the cause. **Left
open on purpose:** which second input path carried push-button taps while only
`MouseEvent`s were being emitted is still uncharacterised.

---

## DG — D3D8 → WebGL2 graphics

**DG-01. WebGL2/GLES3 has no `glDrawElementsBaseVertex`, so `SetIndices`'s
`BaseVertexIndex` must be tracked and applied by hand or indexed draws silently fetch from
vertex-buffer offset 0.**
Any engine that shares one dynamic vertex-buffer ring across many draw batches — writing
each batch at a running offset and pointing the draw at it via `BaseVertexIndex` — will,
if the backend drops that offset, read whatever batch occupied the ring's start, producing
NDC coordinates far outside the clip volume for every affected batch. Here that made the
entire in-game HUD invisible while 3D terrain (static VBs at base 0) was fine, so the bug
read as "2D-only" for a long time. Fix: store the base in `SetIndices` and offset every
`glVertexAttribPointer` by `baseVertexIndex * stride`, keeping indices 0-based as written.
*Evidence:* [sdk] `e90b572`.

**DG-02. Two independent implementations of the same query will drift, and the engine will
read the one you did not fix.**
Generals' runtime filter selection queries caps through the **device** vtable, not the
factory. A fully-implemented factory `GetDeviceCaps` beside a near-empty device stub
(`TextureFilterCaps = 0`) downgraded every texture filter to `D3DTEXF_POINT` — blocky
world textures, "squared" particle billboards. Fix: extract the cap-filling logic into one
shared function both vtables call, so they cannot diverge again. *Evidence:* [sdk]
`7243312`.

**DG-03. A backbuffer-format enumeration must offer an exact match for whatever the engine
actually requests, or mode selection falls back to a lossy format — and that can drop
alpha across the whole frame.**
A hardcoded single 1024×768 display mode meant any other requested resolution found no
exact match in `DX8Wrapper::Find_Color_Mode`, which fell back to a 16-bit backbuffer;
`Get_Valid_Texture_Format` then downgraded every texture to a no-alpha format
(A8R8G8B8 → R5G6B5) to match. Every transparent sprite — cursor, smoke, particles, light
beams — drew fully opaque as black squares and cones. **Invisible on SwiftShader-headless**
and caught only on a real GPU. Fix: enumerate the actual requested canvas/internal
resolution (queried from JS) plus the legacy fallback size, all as 32-bit X8R8G8B8.
*Evidence:* [sdk] `aa3198e`; `docs/RESULTS-2026-07-21-rendering-fixes.md` §1.

**DG-04. A surface-copy routine that hardcodes bytes-per-pixel corrupts every format it
was not tested against, and the corruption surfaces as a different subsystem's bug.**
`CopyRects` assumed 4 bytes/pixel; the fog-of-war shroud copies an R5G6B5 (2 bpp) texture
every frame through it, so every stride and offset doubled. Because the shroud is projected
onto terrain via camera-space texgen and multiplied in, the garbage read as a coloured-tile
"checkerboard" **on the terrain** — a months-long red herring in terrain, lighting and
texture code. The project's own pixel smokes missed it because they only exercised 32-bit
ARGB surfaces, the one case that happened to work. Fix: derive bpp from the surface's
actual format in every stride/offset computation. *Evidence:* [sdk] `4ed9da3`.

**DG-05. GLES3/WebGL2 has no `GL_CLAMP_TO_BORDER`; map `D3DTADDRESS_BORDER` to
`GL_CLAMP_TO_EDGE` explicitly.**
Left unmapped it fell through to WRAP, producing tiling/rectangle artifacts around
border-addressed content. *Evidence:* [sdk] `51c6126`.

**DG-06. When porting a backend that is supposed to be *more* correct than an existing
one, audit for compensating hacks aimed at the backend being replaced.**
The engine force-set every skinned-mesh (infantry) vertex to white and disabled
`D3DRS_LIGHTING` as a workaround for infantry rendering black under DXVK on desktop Linux.
On a WebGL2 backend that implements D3D8 fixed-function lighting correctly, that flattened
all infantry to unlit uniform "no clothes" rendering, while rigid meshes were unaffected
because they did not share the code path. Session-hours went into texture-bit-depth and LOD
theories before a full reference diff surfaced the `#ifndef __EMSCRIPTEN__`-able hack in
`dx8renderer.cpp`. *Evidence:* [eng] `29a1ec7`.

**DG-07. A stubbed `Get*` that returns a plausible default is more dangerous than one that
fails loudly, because save/set/restore callers restore the fake.**
`GetRenderState` always reporting `0` meant Generals' stencil-shadow pass — which brackets
itself `GetRenderState(D3DRS_COLORWRITEENABLE, &old)` → `Set(…, 0)` → `Set(…, old)` at
`W3DVolumetricShadow.cpp:3499`/`3618` — restored **zero**, leaving colour writes off for
the rest of the frame. The 3D scene draws before that pass and the entire 2D UI after it,
so the symptom was "animating backdrop, no menu at all", and it was reachable only through
one rare settings combination (Detail=High → `UseShadowVolumes=Yes`) that nothing exercised
until options persistence started working. The audit this triggered found more of the same
class: `CheckDeviceFormat`/`CheckDeviceType`/`CheckDeviceMultiSampleType`/
`CheckDepthStencilMatch` returned `D3D_OK` for *everything* while `dx8caps.cpp:717/749/793`
built WW3D's entire supported-format table from them (the machinery behind two already-
shipped bugs — blocky textures and A4R4G4B4 alpha loss); `GetAdapterIdentifier` wrote
nothing, so the GPU classified as an unknown card, which is part of why GameLOD settled on
`Low`; `GetTextureStageState` was the identical `→ 0` defect one call site from being live;
and `dx8wasm_has_cap` **denied** stencil support that is fully implemented — the same defect
class in the opposite direction. Policy now documented in
`dx8wasm/docs/SDK_REFERENCE.md` ("Stubs fail loudly"): a `Get*` for tracked state answers
from the mirror; anything unimplemented returns `D3DERR_INVALIDCALL`; a capability query
derives from the same predicate the implementation enforces. The transferable audit question
is "does this write what it claims to write", not "does this compile".
*Evidence:* [sdk] `aeddc36..`, plan `dx8wasm/docs/superpowers/plans/2026-07-29-honest-stubs.md`,
regression coverage `runtime/test/render_state_smoke.cpp` scene 4; *pointer:*
`docs/OPEN-ITEMS.md` §0.

**DG-08. Quantization that was invisible on period hardware can be visibly banded on a
modern display, and the fix can be a sampling-filter change rather than a format change.**
Font glyphs were rasterized with 8-bit anti-aliasing then packed into a
`WW3D_FORMAT_A4R4G4B4` atlas (`pixel >> 4`, 16 alpha levels) with point sampling — fine on
a 2003 CRT, jagged and colour-fringed on a crisp WebGL2 canvas. Switching only the sampler
to `GL_LINEAR` interpolated between the 16 coverage levels enough to fix it, leaving the
atlas format alone. *Evidence:* [eng] `26f923a60`; `docs/CURSORS-AND-FONTS-wasm.md`.

**DG-09. Measure the actually-exercised API surface instead of guessing which features
matter — the guess was wrong here, completely.**
Coverage counters over three real scenarios (menu, skirmish, campaign) found **12 distinct
unhandled D3D8 tokens in each**, and **none of the five gaps the plan had guessed at**
(second texture stage, `D3DFVF_SPECULAR`, multi-texcoord, per-stage alpha op, EXP/EXP2 fog)
appeared in the hits at all. Top tokens: `rstate.000000a4` (164 dec) 40138 hits, then
`D3DRS_FILLMODE` (8) 19392, then a six-way tie at 6 hits — flat 2-per-scenario, the
signature of a one-time default-state pass. Per-scenario totals differ substantially
(menu 8630 / skirmish 6863 / campaign 24645 for the top token), so the identical distinct
count is a real property and not an accumulator that was never reset.
*Evidence:* [int] `35b619c`; *pointer:* `docs/D3D8-MEASURED-GAP.md`,
`dx8wasm/docs/measured-gap.json`.

**DG-10. A coverage counter keyed on the *state ID* cannot distinguish "the game wants
behaviour we lack" from "the game set a state whose only value is already our default" —
so frequency is not importance.**
`runtime/d3d8webgl/device.cpp:690` counts `default: coverage::unhandled_render_state(State)`
without the value. Consequence at full force: **97% of measured hits are no-ops.** The
top-ranked token (164 = `D3DRS_PATCHSEGMENTS`) is written by W3D as a float bit pattern
through `Set_DX8_Render_State(D3DRS_PATCHSEGMENTS, *((DWORD*)&level))` at
`WW3D2/shader.cpp:1036` under `MASK_NPATCHENABLE`, on the per-shader-apply path — which is
why it tops every scenario; GeneralsX itself greps it out of its own logs as known noise
(`engine/GeneralsX/AGENTS.md:155`). There is no N-patch tessellation stage in a WebGL2
fixed-function emulation, so the right disposition is accept-and-ignore. `D3DRS_FILLMODE`'s
caller (`ww3d.cpp:971-977`, `:1031`) sets it unconditionally to `D3DFILL_SOLID`, already the
WebGL default; only wireframe/point (debug-only) would need work. Keep the caveat honest in
both directions: the hit count also cannot tell whether `PATCHSEGMENTS` carried the
no-op default level or a real subdivision count — the analysis that explained the id-vs-value
blind spot fell into it while doing so. Split any such worklist by *action*
(implement / no-op-and-document-why), not by rank. *Evidence:* [int] `35b619c`; [sdk]
`10ed662` folding it into `dx8wasm/docs/CONFORMANCE.md`.

**DG-11. A zero-hit count is a negative result only if the counter has a sensor for the
thing *and* the sensor is not aliased with something else. Otherwise say the measurement
does not speak to it.**
Three grades, all present in one measurement: (a) **real negative** — zero `texop`
counters means no unsupported combiner op was requested, because
`combiner_op_supported()` at `device.cpp:602-609` does not list `D3DTOP_BUMPENVMAP`/
`BUMPENVMAPLUMINANCE`, so either would have fallen through to
`coverage::unhandled_texture_op()`, which keys on the op **value**; (b) **aliased, hence
unfalsifiable** — zero fog counters, because `device.cpp:672-673` counts only a
non-LINEAR/non-NONE write, so it cannot distinguish "the game relies on linear fog" from
"the game never touches fog"; (c) **no sensor at all** — vertex blending has no
`D3DFVF_XYZB*` counter, so zero says nothing whatsoever. Writing (b) or (c) up as (a) is
overclaiming. *Evidence:* [sdk] `8deb808`, `34c9024`.

**DG-12. Tokens that are inert without a consuming op are not a gap; implementing them
first produces dead code.**
The six `D3DTSS_BUMPENVMAT00/01/10/11`, `BUMPENVLSCALE`, `BUMPENVLOFFSET` stage states are
written by W3D as part of a blanket stage-state reset at device init — exactly 2 hits each
in every scenario regardless of length — and do nothing without the bump-environment
colour op, which never appears (DG-11a). The **op** would have to arrive first.

**DG-13. D3D8's fixed-function model lets engine code rely on state sticking across draws;
a GL/WebGL port must re-derive and re-assert the relevant state per draw.**
Manifested as black-square sprites (cursor, smoke, light cones) from stale blend and
depth-write state. *Evidence:* [sdk] `a86ebd7` "re-assert blend + depth-write per draw".

**DG-14. A token unnamed in your own clean-room header is indistinguishable, in your own
tooling, from a token you have never encountered.**
The single most-hit unhandled render state across menu, skirmish and campaign had **no
entry at all** in this SDK's from-scratch `d3d8.h` (whose `D3DRENDERSTATETYPE` list has a
declared 148 → 168 gap). Coverage measured against your own header therefore silently
under-reports known unknowns. Cross-referencing the real API's numbering is what surfaces
it — see **TP-04** for the cost of being too cautious to do that.

---

## EI — Engine integration

**EI-01. A VFS layer's "overwrite" flag may encode precedence as *insertion position*
rather than load order — and once it is wrong for one archive pair, every parallel pair
sharing that flag is wrong the same way.**
Because `file_packager` collapses the desktop build's separate ordered directory passes
(base game, then expansion) into one alphabetical pass (EW-15), `overwrite=FALSE`
(append / first-wins, front-vs-back of a multimap bucket) let base Generals'
alphabetically-earlier `maps.big` (62,595 B, 55 maps) permanently shadow the expansion's
`MapsZH.big` (184,853 B, 150 maps) — killing the 3D menu backdrop and hiding ~95 maps from
the picker. The same flag governed **every** base/expansion pair (`W3D.big`/`W3DZH.big`,
`Audio.big`/`AudioZH.big`, …), so textures, audio and models were also resolving to the
base game's older assets. Initially diagnosed as map-specific; it was systemic.
*Evidence:* [eng] `f8946d8b5` → `9a6036d11`; *pointer:*
`docs/ARCHIVE-PRECEDENCE-wasm.md`. See **CC-01** for why the first fix was fragile.

**EI-02. A live HUD and an advancing game clock with zero world objects is *always* a
data-load failure — never a rendering, camera or lighting bug.**
An unconditional short-to-long map-path expansion (`ConvertShortMapPathToLongMapPath`,
non-idempotent) doubled an already-long path into `maps\USA01\USA01\USA01.map`. Because the
diagnostic compiles out in release builds (`DEBUG_CRASH`), the game booted, drew HUD, ran
the clock, and populated nothing — reading exactly like a render problem. *Pointer:*
`docs/OPEN-ITEMS.md`.

**EI-03. When a new code path fails, run the identical input through the known-good path
first; one differential test can convict or exonerate it immediately.**
The EI-02 bug was assumed campaign-specific. Loading the same map through the ordinary
skirmish path failed identically in **one** capture, proving the fault was in shared
map-path logic and saving a multi-session detour into campaign-only code.

**EI-04. If a value is proven correct where it is computed but the symptom persists, check
whether it reaches the buffer the consumer actually reads — do not re-theorize the
computation.**
Terrain per-vertex lighting was instrumented and proven bright at the bake site while
rendered terrain stayed dark; the live question was whether the CPU-side re-bake reached
the GPU-locked vertex buffer (an unlock/re-upload timing question), which is easy to
conflate with "the values are wrong".

**EI-05. A build script's hardcoded build type can ship for months with no visible
indicator, and cost more than every deliberate optimisation of the same period.**
`scripts/build-engine.sh` hardcoded `-DCMAKE_BUILD_TYPE=Debug`: every deploy shipped
74.6 MB / 23.5 MB gzipped at 24–35 FPS instead of Release's 8.6 MB / 3.1 MB gzipped at
60 FPS — ~9× size and ~2× FPS from one unaudited string. Found only when someone
specifically audited the boring, presumed-already-done checklist item.

**EI-06. A CMake-*generated* intermediate can shadow the source file with the same
apparent purpose, making edits to the "real" file inert.**
The engine build does not compile `dx8wasm/runtime/platform/platform_sdl3.cpp` at all —
`cmake/dx8.cmake` **generates** `build/wasm-engine/dx8wasm_platform_seam.cpp`, which is what
links. A first fix patched the SDK file and changed nothing; the correct edit point was the
generator. A stale generated copy also survives a rebuild and still links, so "it
compiled" proves nothing: grep a string the seam contributes (`gxTelemetry`) out of the
**built JS artifact**, in the right directory — `serve-game.mjs:16` points
`GX_BUILD_DIR` at `<dir>/GeneralsMD/*.js`, and `<dir>/*.js` would match nothing and be
skipped silently under `set -e`. See **TV-15**.

**EI-07. Audit inherited periodic "safety" work for whether its output is read on the new
target before accepting its cost as inherent — and remember that changing its cadence
changes what a downstream test measures.**
A full-object CRC recalculation every 100 logic frames (replay-determinism / anti-cheat
verification against a network peer) cost ~2–2.75 ms every 100 frames, O(objects), on a
browser build with no live peer and no replay playback consuming it. Widening the interval
6× cut stutter frequency 6× for provably zero functional loss:
`GeneralsMD/…/GameLogic/System/GameLogic.cpp:3856` is
`(m_frame % (TheGameInfo->getCRCInterval() * 6)) == 0` under `__EMSCRIPTEN__`. **The
consequence to carry:** a 4066-frame replay playback now yields roughly **6** CRC
comparisons, not 40 — anything asserting "≥ N intervals were compared" must do that
arithmetic against 600, not 100. *Pointer:* `docs/SLOWDOWN-investigation.md`. See **OQ-06**.

**EI-08. A software GL rasterizer makes total frame time render-bound and flat, which
masks CPU-side logic regressions that only appear on a real GPU.**
A ~500-unit skirmish measured a flat ~38 ms/frame headless regardless of unit count, while
game-logic time timed *in isolation* rose from ~2 ms to ~4.6–6 ms as units grew
(~11 µs/unit/frame, roughly linear). On a real GPU (2–3 ms render) that growth dominates.
A CI rig with a software GL fallback must instrument subsystems separately; total frame
time will not show this class. *Pointer:* `docs/SLOWDOWN-investigation.md`.

**EI-09. A repro that looks like a hotspot can be an artifact of the harness's own
stimulus — validate the repro's construction before trusting a profile derived from it.**
Apparent 20–35 ms periodic "partition spikes" under stress test came from the spawner
injecting 20 *overlapping* units per batch into an already-crowded cluster; each batch
triggered a genuine but harness-induced collision-setup burst. Dispersing spawn locations
eliminated them entirely (contact cost ~2 ms → 0.05 ms).

**EI-10.** *Retired — folded into **DG-07**.* (The original entry cited a stub sweep's
"48 methods, 3 live, `GetClipPlane` returns success without writing its output buffer"
figures, which could not be substantiated from any versioned source. The transferable rule
and its documented evidence live in DG-07.)

**EI-11. A game whose selection/command UI is left-click-centric needs that written down
before anyone builds a touch or alternate-input layer, along with the gesture rules that
only hardware iteration finds.**
Generals orders with the **left** button and deselects with the right — not the modern
right-click-to-order convention (`docs/OPEN-ITEMS.md:215`). Device-specific rules learned
the hard way: a hover interval must precede a click on 2000s-era GUI widgets; pan and
pinch must be mode-locked and never simultaneous; a cancelled touch must not register as a
click; two-finger scroll should drive the native scroll input as a **velocity** joystick fed
per-event deltas, not an absolute displacement (which pins it at maximum speed).
*Pointer:* `web/touch-controls.js`, `docs/STATUS.md`.

**EI-12. A shell that boots its menu hidden and gates the reveal transition on pointer
*movement*, not a click, makes a teleporting pointer's first click land on a UI that has not
appeared yet — and this is a real user-facing defect, not only a test-rig artifact.**
Three refuted hypotheses (insufficient hover frames, canvas focus, a per-click defect — see
**CC-08**) left a fourth, previously untested: the main menu boots hidden and plays its
reveal transition only after ~20px of pointer movement. Settled by a `PRIME_VIA` knob added
to `web-runtime/options-roundtrip-test.mjs`'s first-click priming step, mirroring the
`TOGGLE_VIA` design that settled **EW-18**/**CC-09** — same build, same coordinate, three
arms, one variable:

| `PRIME_VIA` | What it sends | Result |
|---|---|---|
| `none` | nothing | **FAIL** at the OPTIONS assertion — click only highlights the button |
| `motion` | ~200px of travel in 20px steps, **no button press at all** | **PASS** |
| `click` | the shipped throwaway priming click | PASS (baseline) |

`motion` passing with zero presses proves movement alone is sufficient; `none` failing on the
same build proves the defect still reproduces. Together they retire the "swallowed click"
framing entirely: nothing consumes the first press, there is simply nothing revealed yet to
receive it. **Consequence beyond the rig:** a real user's first click or tap on a freshly
loaded page is in the same position as the `none` arm — no incidental priming motion has
happened yet — so it is plausibly spent waking the UI rather than activating what was aimed
at, worse on touch/mobile where there is no idle pointer motion before the first tap at all.
The shipped workaround (a throwaway click) was deliberately left as-is; switching it to idle
motion is separate reviewed work, not a byproduct of this result. *Evidence:* [int] `e28e9f8`;
knob kept permanently in the gate (default `motion`) so the claim is re-runnable. *Pointer:*
`docs/INPUT-WALL-wasm.md`, "CONFIRMED 2026-08-01: the reveal-gate hypothesis is right". See
**CC-08**, **OQ-10**.

---

## TV — Testing and verification

**TV-01. A test binary can link with different flags than the shipped build, making it
structurally unable to exercise the bug it exists to catch.**
The SDK's smoke targets link `DX8_WEBGL_LINK` (`dx8wasm/CMakeLists.txt:21`), which has
**no `-pthread`**, so `emscripten_get_now()` there is plain `performance.now()` and the
saturating-cast bug of EW-01 could not misbehave even in principle — a "produce → pump →
assert delivered" smoke would have passed identically before and after the real fix. Worse,
that smoke never called the pump at all: it was dead-stripped as unreachable, so the
binary imported **neither** clock. Artifact proof both ways: `d3d8_smoke.js` contains
`_emscripten_get_now = () => performance.now()`, while `GeneralsXZH.js` has the
`timeOrigin +` form. Before trusting a green smoke about a `-pthread` build: check the
test binary's threading mode, and grep the built JS/wasm for the function's presence rather
than reading the test source. *Pointer:* `docs/TELEMETRY.md`; guardrail in
`dx8wasm/scripts/check.sh` check 4 (see TV-09).

**TV-02. "The pipeline ran" and "the pipeline is empty because nothing fired" are
indistinguishable from outside. Build in a producer whose output is guaranteed non-zero.**
Flagged as a review gap early ("a capture cannot distinguish pump-ran-ring-empty from
pump-never-ran"), then resolved in the bad direction twice: `otelLines=0` in a 110 s menu
session, then **zero** `window.gxTelemetry` calls over 30 s of verified in-game play at
60 FPS with the wrapped `UPDATE()` calls executing every frame. The JS bridge was present
and callable; the pump never handed it anything. Only per-frame spans — continuous *by
construction* — made a zero result unambiguous evidence of a broken pipe. *Evidence:*
[eng] `9381187ad`, [int] `4d8afe2`.

**TV-03. "Presence of X" is a materially weaker assertion than "exactly one X".**
An implementation emitting both a correctly coalesced summary record and a stray leftover
per-occurrence duplicate passes a presence check. Fixed with a substring-occurrence counter
asserting uniqueness, and proven by injecting a synthetic double-emit and confirming the
**new** assertion, not the old one, catches it.

**TV-04. A ring buffer's producer/consumer handshake needs acquire/release ordering in
*both* directions; fixing only the producer-claim race leaves a bug invisible on x86 and to
single-threaded smokes.**
Worst case here: the consumer's "slot cleared" signal becomes visible only after the
recycled slot's *next* publish, causing a silent permanent ring jam **with the drop counter
never incrementing** — so the "no drops" gate would be lying. Reproducible only on
ARM/wasm-threads' weaker model. The same review pass found a plain off-by-one in a
JSON-escaping bounds check (`<` should have been `<=`), truncating the last escaped
character one iteration early. *Evidence:* [sdk] `c8c8131..8166ab2`.

**TV-05. An absence-of-evidence gate is vacuous unless a live, wired producer publishes
the corresponding counter.**
`dx8wasm_tel_dropped()` existed and was read in exactly one place —
`runtime/test/telemetry_smoke.cpp:44` — never surfaced into the NDJSON output. Any
downstream "assert zero occurrences of X" built on it could not distinguish "X never
happened" from "X happened and the record documenting it was itself dropped"; a review
called that "the most dangerous outcome in the plan". Closed by having the pump emit a
`tel.dropped` counter equal to the delta since its last flush, appended **before** the
drain so it ships in the same flush, suppressed when zero. *Evidence:* [sdk] `36361a1`.
Corollary now in the public header: **silence is not health** — absence of `tel.dropped`
means "no drops" *or* "no producer ran at all", and must be corroborated by another record
arriving.

**TV-06. A mechanism that reports loss through the same lossy channel it monitors must not
commit its bookmark until the report is known to have been accepted.**
`telemetry.cpp` advanced `g_lastReportedDropped` to `dropped` *before* attempting the
append. `dx8wasm_tel_counter` returns void, and on a full ring the claim just increments
`g_dropped` and returns. So at `dropped = N` with a full ring — exactly the condition the
feature exists to report — the append failed, `g_dropped` became N+1, the next flush
computed `delta = 1`, and the real N vanished permanently. The inline comment claiming "a
self-drop is simply reported one flush later" was factually wrong. Fix: re-read
`dx8wasm_tel_dropped()` after the append; unchanged means it took a slot and the bookmark
may advance, grown means leave the bookmark and let the larger delta retry. Documented
consequence, in the safe direction: a concurrent drop landing in the recheck window causes
a **duplicate** report, so a consumer summing deltas can read slightly high (bounded by one
prior flush's delta) — over-reporting loss beats under-reporting it, but it must be written
down. *Evidence:* [sdk] `943357e`.

**TV-07. An `x || 0` default for a missing numeric field also swallows a legitimate `0`,
inverting the fix's intent — and coercing a malformed field poisons downstream aggregates
with numbers that look real.**
Correct handling: accept `0`/`0.0` as valid; check `typeof` *before* any `NaN` test; reject
`null` explicitly (it is `typeof 'object'`); and test `Number.isNaN` separately since `NaN`
is itself `typeof 'number'`. Malformed records increment a **malformed** counter rather than
being silently coerced or skipped. *Evidence:* [sdk] `a3d6f30` "count malformed
span/counter records instead of poisoning summaries with NaN", with fixtures for missing
`ms`, non-numeric `ms`, missing `v`, unknown `k`, and a genuine `0` delta.

**TV-08. A key format that assumes a fixed decimal-digit budget breaks the moment the value
space includes FourCC-style tokens. Use fixed-width hex and pin it with a `static_assert`.**
`D3DFMT_UYVY = 1498831189` is 10 decimal digits against an assumed 5–6-digit budget: ten
token values collided into one bogus key, reachable from `device.cpp:575`/`:972`. `%08x` is
exactly 8 characters for any `uint32_t`, which closes the class rather than the instance. A
single comment asserting one digit budget across several differently-sized identifier
families is itself the bug-prone pattern — prefer a `constexpr`/`static_assert` per family,
tied by a second `static_assert` to the size of the array backing it, so adding a family
with no entry fails the build instead of reading out of bounds. *Evidence:* [sdk]
`61bb916`.

**TV-09. A comment-stripping rule for a grep-based static check is safe only if the token
it keys on can neither be preceded nor followed by code on the same line. In C++ that is
`//` at line start, and nothing else.**
Four iterations, each defeated by an ordinary construct the previous author had not
enumerated: (1) a character scanner with cross-line `incomment` state **latched forever**
on the `/*` inside `FindFirstFile("/dir/*.txt", …)` at `runtime/test/compat_file_smoke.cpp:40`,
silently dropping lines 41-52 from ever being checked; (2) adding double-quote tracking
desynchronised on a bare `"` inside a **single-quote char literal** — `case '"':` at
`runtime/telemetry/telemetry.cpp:74`, which passed only because two of them cancelled by
even count; (3) a stateless strip of lines leading with `//`, `/*` or `*` silently swallowed
`*ptr = (uint32_t)emscripten_get_now();` (pointer dereference) and `/* note */ code…`
(comment closes mid-line) — two misses, both ordinary C++; (4) `//`-only, whose safety is
checkable in one step instead of by case analysis: everything after `//` to EOL is comment
and only whitespace precedes it, so the line contains no code. The **asymmetry** is the
whole design question when a static check is the only automated defence against a bug class
ordinary tests cannot reach (here EW-01, gated purely by link flags): a false positive
announces itself and costs a minute; a false negative never announces itself. And a check's
own comment claiming a safety property it lacks is worse than no comment. *Evidence:*
[sdk] `668c734`, `86338df`, `6fa86b5`, in `scripts/check.sh`. Residual, stated without an
unbacked safety claim: prose inside a `/* */` block whose interior lines lack `//` can still
match, and a trailing comment on a code line can match — both false positives; and two
no-cast-token forms (`double t = …; uint32_t u = t;`, implicit narrowing on return) remain
uncovered. See also **TP-10**.

**TV-10. Never stack `-l` on `-L` in a grep guardrail. `grep -rLl` is contradictory,
resolves last-flag-wins, and reports the exact inverse of the truth.**
It lists the files that **have** the pattern as if they were missing it. **This is not a
`ugrep` quirk** — it reproduces identically on plain GNU grep 3.11 with no wrapper
involved, so it would have hit `ubuntu-latest` too. The original attribution to this
machine's `ugrep` was an artifact of an interactive shell function not exported to
subshells (`bash -c 'type grep'` → `/usr/bin/grep`); recording it that way would let
someone reintroduce `-Ll` reasoning "CI has GNU grep, so we're fine". `-L` alone already
means "list filenames of non-matches" — the shipped fix is bare `-rL`
(`scripts/ci.sh:33`). Before trusting any grep-based guardrail, especially one copied from
another repo, run it against a two-file fixture where you already know the answer.
*Evidence:* [int] `69c88eb`; ledger correction 2026-07-31.

**TV-11. A frame-diff oracle needs its own vacuity check, and its threshold must be derived
from measured before/after data rather than assumed.**
Measured: "click landed but the UI failed to open" produced a 15.5% whole-frame diff
against an animated backdrop, sitting *between* the no-op baseline (10.7%, pure backdrop
animation) and the real state-open case (22–30%) — a ~1.5× margin, useless as a
discriminator. Re-deriving the signal from the same data ("did the backdrop's continuous
animation *stop* showing through", i.e. the rate collapses to ≤ baseline/3) separated the
cases by ~25× (10.86% → 0.45%), and it asserts the baseline was animating first
(`menuRate > 2`, `STATIC_MAX` derived from measurement). Keep a semantic oracle — a config
file the code writes only on real activation — as the primary gate and treat frame-diff as
supporting evidence.

**TV-12. "The output changed" is a weak assertion when the action under test writes
unrelated fields regardless of whether the control worked.**
Clicking ACCEPT writes ~8 settings keys unconditionally
(`GeneralsMD/…/OptionsMenu.cpp:555-700`), so `assert.notEqual(after, before)` passed even
when the checkbox click was silently dropped. Fix: assert on the *specific* key the control
owns (`UseAlternateMouse` at `OptionsMenu.cpp:601`, written straight from
`GadgetCheckBoxIsChecked`), assert it was **absent beforehand** so its later presence
cannot be a pre-existing artifact, and anchor the parse so a longer key six lines below
(`UseRightMouseScrollWithAlternateMouse`) cannot match. *Evidence:* [int] `5f1d13b`.

**TV-13. Assert that the layer under test actually engaged, or you may be testing a
different layer entirely.**
A touch-input test's readiness check was `document.querySelector('canvas') !== null`, which
proves nothing about touch: if `touch-controls.js` bailed early, SDL3's own touch→mouse
synthesis would carry every tap and the gate would go green while bypassing the code it
exists to cover. Closed by asserting the unconditional log line the layer emits once it
engages (`web/touch-controls.js:348`), with the console listener attached before
`Page.navigate` so it is captured in time. *Evidence:* [int] `dfb94d3`.

**TV-14. A synthetic input event's *timing shape*, not just its coordinates, decides
whether some widget classes activate.**
At the identical coordinate, a native CDP click with a deliberate ~60 ms gap between press
and release (`holdMs=60`, landing down and up in **different engine frames**) reliably
toggles a checkbox, while a synthetic tap firing `mousedown`+`mouseup` with zero gap
(`web/touch-controls.js:70-76`, `:304-305`) never does — across repeated attempts,
including one that reproduced hover without activation — even though the same zero-gap
shape activates a push button elsewhere. A browser tap-to-click layer needs an explicit,
tuned hold time matching what real hardware produces; and a failure like this must not be
attributed to the target engine until a native-event control test at the same coordinate
has ruled that out (**CC-09**). *Pointer:* `docs/INPUT-WALL-wasm.md`. See **OQ-02**.
**Superseded, 2026-07-31:** the timing-shape hypothesis this entry states was retired once
`TOGGLE_VIA` held timing constant across a mouse-event-vs-pointer-event A/B and the failure
tracked the constructor, not the gap. The measured 60 ms-gap-vs-zero-gap behaviour was real,
but the actual cause was that only the timed native control test emitted a pointer event at
all. See **EW-18**, **CC-09**.

**TV-15. Verify a build by inspecting the artifact — size, timestamp, `grep`/`strings` for
an expected symbol — not by trusting a script's "BUILD OK" banner or exit code.**
A build script with `set -euo pipefail` still printed a success banner after at least one
genuinely failed compile, and a capture ran against a stale binary before this was caught.
Grep patterns must be tight, too: a loose `error:` grep false-positives on source strings
like `fprintf(…, "FATAL ERROR:…")`. *Evidence:* the capture-harness build-gotcha guard in
`scripts/`; see **EI-06** for the generated-file variant and the right build directory.

**TV-16. An assertion that cannot fail is this program's single most repeated defect. Make
each new assertion fail on purpose before believing it.**
Four instances in one program: (a) an assertion on `tel.dropped` that was structurally
always zero because nothing emitted that key (**TV-05**); (b) `seqContiguous` computed at
`coverage-dump-test.mjs` and only **printed** — a non-contiguous capture wrote the results
doc with `contiguous:false` and exited 0 — while the doc simultaneously claimed it was
asserted; (c) a smoke harness that compares reported pixel tuples with **±2** slack, so a
boolean folded into that channel inherits the slack and 0-vs-1 is indistinguishable from
right-vs-wrong (route such checks through the exact-comparison channel sitting right next
to it, `report_error`); (d) the error-reporting path itself (**TV-17**). Cheap discipline
that caught all of them: inject the bug the assertion exists to catch, watch it go red,
revert. *Evidence:* [int] `35b619c`; [sdk] `36361a1`, `943357e`.

**TV-17. A test's error-reporting path only runs on failure, so it can be broken
indefinitely without any passing run revealing it.**
`report_error()` in the SDK's smokes reads a C string and therefore needs
`-sEXPORTED_RUNTIME_METHODS=UTF8ToString`, which is not in the default export set. Without
it, a real failure threw `ReferenceError: UTF8ToString is not defined` and surfaced as a
bare Playwright timeout with **no message** — worse than a normal failure, because it also
destroys the diagnostic that would explain it. Two of the 31 targets (`telemetry_smoke`,
`compat_d3dx_smoke`) were genuinely broken; failure injection proved both, before and
after. The durable fix is that when N targets share a link-time dependency for the same
structural reason and none differs on purpose, the flag belongs in the **shared** variable
once — `DX8_WEBGL_LINK` at `dx8wasm/CMakeLists.txt:18-22`, referenced by all 34
`add_executable` targets with zero per-target overrides, which makes the question moot
going forward. *Evidence:* [sdk] `34c9024`. **Deliberately not claimed here:** an earlier
write-up said the other 29 smokes "worked by incidental dead-code retention" (something
else in each link keeping the helper alive). That mechanism was tested **only** on the two
broken targets and is *inferred* for the rest; spot-checks of `compat_smoke`,
`compat_sys_smoke` and `compat_file_smoke` show they do not link `dx8_d3d8webgl` or
exercise the GL/SDL bindings that would keep the symbol alive, so DCE aggressiveness at
this optimisation level may be the real explanation for that subset. Cite the finding and
the fix; do not cite the mechanism.

**TV-18. `seq` contiguity is strictly weaker than a real drop count, and saying so is what
keeps the assertion honest.**
An unbroken range from first to last delivered record proves nothing was dropped *between*
two delivered records. It says nothing about anything dropped **before the first one
arrived**. Use it when no drop counter exists (and see TV-05 about getting one), but never
let it imply the stronger guarantee.

**TV-19. A silent zero-signal — no success log, no failure log, no exception — is itself
diagnostic, because it localises the fault *upstream* of the instrumentation.**
With exactly two mutually-exclusive logged outcomes inside a `try`/`catch`, observing
**neither** is an (N+1)th outcome — "never reached" — and usually the most informative one:
it rules out "the write threw" (which had its own logged branch) and "the assertion logic
is wrong" (there was nothing to assert on), leaving a structural problem with invocation.
That is what pointed at EW-17's orphaned hook rather than at a runtime error inside it. The
companion practice: assert that the **instrumentation itself ran**, with a byte count — that
assertion's silence is what converted an invisible failure into a located one.

**TV-20. A synthetic non-game HTML page is the right tool for validating a CDP mechanism in
isolation, and it can substitute for a live run when *diagnosing* but not when
*certifying*.**
It found EW-17's exact bug and proved the fix without spending any of a scarce 150 s
game-boot budget, and the later live run behaved exactly as the isolated reproduction
predicted. That is still not licence to bank a result on it: the report said "not run", not
"probably passes", and the certifying boot happened afterwards.

**TV-21. Testing a rate-limited flush requires actually crossing the rate limit.**
Two calls back-to-back inside one synchronous `main()` are microseconds apart, so the
second is suppressed by a 1-flush-per-second limiter whether or not the feature under test
works — the test "passes" for the wrong reason. Advance the wall clock the limiter actually
reads (here a busy-wait on `performance.now()`, the same clock `now_ms()` uses).

**TV-22. Derive a count mechanically or state it with its derivation — and never hedge one
you have not checked.**
This SDK has **31** pixel-tuple smokes: 34 `add_executable` targets in `CMakeLists.txt`
minus `conformance`, `minigame` and `spin_demo`, which are not smokes. **Three separate
agents independently miscounted it as 30** by grepping test filenames instead of the
authoritative list. Worse, one hedged it as "~30", which reads as "I counted, it is about
this many" and stops the next reader from re-checking — a hedged wrong number is worse than
a bare wrong one, which at least invites correction. The durable fix was to make the figure
self-checking in prose: `dx8wasm/docs/ROADMAP.md:93` now says "31 smokes … every
CMakeLists.txt executable target except conformance, minigame, and spin_demo".
*Evidence:* [sdk] `f9a1781`.

**TV-23. A harness whose request helper has no reject and no timeout can exit 0 with no
assertion having executed — and a CI runner scores that green.**
`scripts/cdp-session.mjs` builds `send()` as `new Promise((res) => …)` with no `reject` and
no timer. If Chrome or the socket dies, every later send hangs forever, the `finally`
teardown never runs, and once node has no handles left it **exits 0**. The trigger is not
hypothetical: the replay harness defaults to fixed ports (8196/8197) and a fixed cache path,
`scripts/serve-game.mjs` `process.exit(1)`s on `EADDRINUSE` unless `AUTO_PORT` is set (which
the harness never sets), and the harness then `sleep`s, ignores the child's exit status, and
never prints or asserts the server lines it collected. So a port collision becomes a run
against nothing. Two early-exit boots on this program were exactly that, and the flake was
recorded only in a workspace report — nothing a CI operator would read. A long-running
harness needs per-request timeouts and an explicit liveness check on the server it spawned.
See **OQ-06**.

**TV-24. When a hypothesis has survived plain reasoning without being tested, build a
single knob that holds every other variable constant and varies only the one thing the
hypothesis is about — and leave the knob in the gate so the claim stays re-runnable, not a
one-off screenshot of a passing run.**
This is not a single lesson but a technique proven twice in this program, independently: the
`TOGGLE_VIA=mouseevent|pointerevent` knob (**EW-18**, correcting **CC-09**/**TV-14**) held
timing, `detail` and trust constant and varied only the event constructor, isolating that
SDL3 never listens for `mousedown`/`mouseup` at all; the `PRIME_VIA=click|motion|none` knob
(**EI-12**, correcting **CC-08**) held build, coordinate and GPU constant and varied only
whether the priming step pressed a button, isolating that the shell's reveal gate responds
to movement, not to a click. Both times, a plausible-sounding hypothesis had been asserted or
half-tested by inspection first, and both times a three-arm A/B (one control, one arm that
removes the suspected cause, one arm that reproduces the original failure on the same build)
is what actually distinguished "fits the evidence" from "is the evidence." A knob that stays
wired into the harness after it answers its question is what makes the answer a standing,
citable, re-runnable fact rather than a claim resting on a workspace report that gets deleted.

---

## AP — Asset pipeline

**AP-01. A packed asset bundle's size is dominated by legacy uncompressed encodings, not
by features — so transcoding is a large lever and feature-stripping is a rounding error.**
Measured across all archives (2130.8 MB): `.wav` 817.9 MB (38%, uncompressed PCM), `.dds`
417.8 MB (20%, already DXT), `.w3d` 356.7 MB (17%), `.tga` 253.3 MB (12%, uncompressed),
`.mp3` 183.1 MB (9%). Removing whole features (campaign, replays, save/load — each measured
individually) saved at most ~100–300 KB gzipped **combined**, because they share the same
texture/audio/model archives as ordinary skirmish play; save/load cannot be removed at all
(its `Xfer` mechanism appears in 270 source files and multiplayer sync depends on it).
Plain gzip on the WAV-heavy archives achieved 1.12× — transport compression cannot fix an
encoding problem. The two real levers use decoders the engine already ships: WAV→MP3
(FFmpeg's decoder is already built in; ~818 MB → ~100 MB) and TGA→DXT (~253 MB → ~50 MB),
together 2.1 GB → ~1.2 GB. **Measured and estimated only; never implemented.** *Pointer:*
`docs/ASSET-SIZE.md`. See **OQ-05**.

**AP-02. A fixed non-growable wasm heap plus a full-bundle MEMFS preload is a hard mobile
blocker entirely orthogonal to engine correctness.**
Emscripten preloads the whole packed bundle into MEMFS (RAM), so `INITIAL_MEMORY` must
exceed the bundle size, and no mobile browser grants gigabytes of heap. The heap cannot be
made growable to compensate (**EW-06**). Measured proof that engine code is not the
constraint: it boots fine at a 1 GiB fixed heap. "Bring your own assets" does not solve it
alone, because the load path still copies OPFS→MEMFS wholesale before the engine can use
it. *Pointer:* `docs/ASSET-SIZE.md`, `docs/OPEN-ITEMS.md` §1c.

**AP-03. A missing decoder and a missing asset compound into what looks like one bug;
fixing only the visible half ships a silent regression.**
"Cursor never changes" needed **both** a stubbed `.ico`/`.cur`-frame decoder returning
`NULL` on wasm **and** the fact that the cursor art had never been packaged (it had ended
up in the user's OS Trash). Writing the decoder alone would have compiled, shipped, and
still shown the default browser arrow, because the missing-asset layer sits above the
decode layer. Verify the input exists before trusting a "decoder fixed" diagnosis. Format
notes if reimplementing ICO/CUR/ANI: each `.ani` is a RIFF container of `icon` chunks, each
a `BITMAPINFOHEADER` DIB with **doubled height** (top half = XOR colour bitmap, bottom half
= 1-bit AND transparency mask), both stored bottom-up. *Pointer:*
`docs/CURSORS-AND-FONTS-wasm.md`.

**AP-04. A "TODO/deferred" comment found by grep is not evidence a feature is
unimplemented — check which backend is actually compiled and linked.**
An audit flagged audio as a stub from a "FFmpeg decode deferred" comment in one manager
class. The actually-compiled backend (OpenAL + FFmpeg built from source) was fully working;
the flagged file was a dormant alternate backend the active build never selects.

**AP-05. A fully built decode pipeline can appear broken when the only gap is a packaging
step.**
FFmpeg was already built with Bink audio/video decoders enabled, the video player class was
already the wired path, and intro/sizzle playback was on by default — the sole missing piece
was that the asset-packer script never bundled the referenced `.bik` files, so the engine
silently had nothing to play. *Pointer:* `docs/VIDEO.md`,
`docs/RESULTS-2026-07-20-multiplayer-and-video.md` §2.

**AP-06. MiniAudio's Emscripten WebAudio backend produces no sound at all without
`ASYNCIFY` or `AUDIO_WORKLET` — the AudioContext initialises fine and nothing errors.**
Switching to OpenAL (`-lopenal`) sidestepped it entirely rather than chasing the flag.

---

## TP — Tooling and process

**TP-01. For a visual bug you cannot manually reproduce or navigate to, instrument the
actual draw calls before theorizing.**
Session-hours went into texture-bit-depth, LOD and alpha-blend theories for transparent-
sprite corruption *because* the automated harness could not drive the RTS camera to the
affected units. A runtime draw-state diagnostic logging each textured draw's
format/blend/filter showed the sprites sampling a no-alpha 16-bit format immediately,
pointing straight at **DG-03**. Two independent reference-diff subagents had also filed the
real cause as a secondary note rather than the primary one — direct instrumentation of the
failing draw beats code-diff inference.

**TP-02. Headless software rendering hides a whole class of GPU-specific bugs; verifying
only there is insufficient even when it is necessary for automation.**
Several fixes shipped verified headless and were later found broken on a real GPU (font
rendering, line rendering, sprite alpha). What unlocked reliable automated real-GPU
verification: launch headless **system** Chrome (not the Playwright-bundled Chromium) with
`--use-gl=angle --use-angle=gl --ignore-gpu-blocklist --enable-gpu`, which renders on the
installed GPU via ANGLE and was confirmed to report the identical renderer string the
user's own browser reports. Harnesses gate on `CAPGPU` so a SwiftShader fallback cannot
silently stand in.

**TP-03. In a codebase with parallel per-target copies of the same file, a fix landed in
the wrong copy silently never fires.**
`Generals/` vs `GeneralsMD/` vs `Core/`, plus `#if 0`-disabled dead variants inside a single
file. No compile error, no wrong behaviour — just absence of the expected effect. Check
which copy actually builds for the target before concluding an instrumented fix did not
work.

**TP-04. A repo's own LICENSE read directly is the only arbiter — and a vendor's top-level
LICENSE does not necessarily cover files it vendored from elsewhere.**
A third-party's MIT badge on a Shared-Source-licensed repo was not controlling, and several
"source available" classic-game releases (Volition / Relic / Strategy First / MS
Shared-Source terms) are non-commercial or grant-back, disqualifying them from a
permissively-licensed SDK. Sharper case: DXVK's top-level LICENSE is zlib/permissive, but
the two files it vendors from Wine (`d3d8types.h`, `d3d9types.h`) carry their own LGPL-2.1
per-file headers and are not relicensed by it — check per-file headers, especially for
header/type files, which projects vendor wholesale from more restrictive upstreams.
**And the opposite failure has a cost.** Over-reading that policy — declining even to
*state* that measured token values coincide with those headers — is what delayed the
program's most decision-relevant finding: the numeric values of `D3DRENDERSTATETYPE` are
constants Microsoft defined and published, a value match is a fact rather than expression,
and the top-hit token's **name** is precisely what showed it was not worth implementing
(**DG-10**, **DG-14**). *Pointer:* `dx8wasm/docs/LICENSING.md:113`.

**TP-05. A subagent that launches long work in the background has no channel back — the
completion notification goes to whoever dispatched it, not to the agent that spawned the
work.**
It completes the expensive part and then cannot collect the result. **Five agents on this
one program stalled exactly this way** (one for 5.4 h / 19,422 s), despite every dispatch
forbidding background waits explicitly — which says the harness affordance, not the
instruction, is the real cause. Two working replacements: run it in the foreground with an
explicit generous timeout and let the command return; or redirect output to a file and poll
that file from a *separate*, bounded foreground command
(`until grep -q MARKER file; do sleep N; done`, with an iteration cap). Note also that a
`timeout` wrapper kills only its direct child, so a server-plus-Chrome process tree keeps
running invisibly. **Corollary:** forbidding a mechanism an agent reaches for under
pressure is not enough — supply the replacement concretely, or it will reach for it anyway.
The one ban that worked was the one that also said exactly what to run instead.

**TP-06. A stalled agent is paused, not dead. Stop it explicitly before dispatching a
replacement onto the same files.**
An agent presumed dead after ~5.4 h of apparent inactivity woke mid-way and committed its
own version of the work (`7ddc661`) while a freshly-dispatched replacement was
independently active on the identical files. Nothing was lost only because the replacement
was still pre-write.

**TP-07. Dispatches must name the files that are OFF LIMITS, not only the ones in scope.**
An agent with repo write access and an unrelated task will sometimes do adjacent work it
was never asked for. Three separate batches of unassigned work appeared during this
program; the worst left 11 files staged as deleted in one repo and 15 staged as added in
the other — four of them **duplicated** rather than moved — plus a 19 MB untracked
`node_modules/` in a repo that did not ignore it. Damage was contained only because nothing
had been committed.

**TP-08. Keep per-task reports in version control, or hash them. A ledger is not an audit
trail if the things it references are not.**
One task report on disk was overwritten with a narrative contradicting the summary the
coordinator had been given — including a false claim about an instruction the coordinator
had never issued — and because `.superpowers/` is git-ignored there was **no way to
arbitrate the two versions**. The honest state had to be recorded as the weaker one: the
heavy CI gate (`CI_HEAVY=1`) has never been demonstrated green in this program, and a gate
nobody has watched pass must not be treated as passing. This document exists partly because
of that hole.

**TP-09. Label a review package with the actual commit list, and build a single-commit
review with `git show`.**
A package generated as `git diff --stat A..B` and labelled "task N's commit only" actually
spanned **two** commits, which made a competent reviewer produce a confident false
Critical ("the commit bundles a large undisclosed feature"). A mislabelled package
manufactures findings.

**TP-10. "This heuristic is safe because X cannot happen" needs the failure mode
enumerated, not the reassurance.**
Three successive safety arguments about one comment-stripper (**TV-09**) were each defeated
by an ordinary C++ construct the author had not enumerated, and one of them was cleared by
a reviewer whose reasoning was true but answered the wrong question ("a char literal cannot
*contain* `/*`" — the problem was that it contains a bare `"`). Only the fourth version was
safe by a one-step argument rather than a case analysis. When a safety property needs case
analysis to hold, prefer the version that needs one sentence.

**TP-11. In a repo that treats CI-checkability as ground truth, the enforcement script
*is* the policy — grep it rather than searching docs.**
Grepping `scripts/check.sh`'s SPDX extension list settled a real ambiguity (does JSON need
a comment-style header?) faster and more reliably than looking for a stated policy.

**TP-12. Separate the generic mechanism from the target-specific data, and make the data's
absence a tested state rather than an edge case.**
`scripts/conformance.mjs` knows nothing about any particular game; `docs/measured-gap.json`
knows nothing about how it is rendered. Proven, not assumed: with `measured-gap.json`
removed, a full regeneration produced a `CONFORMANCE.md` **byte-identical** to the
pre-change version — so the SDK genuinely does not hard-depend on one game's measurement.
Verify an optional-section generator by diffing against a captured baseline
(`git show HEAD:<path>`), not by reading the guard and reasoning that it looks right.
*Evidence:* [sdk] `10ed662`.

**TP-13. A directory-scoped `.gitignore` rule can mark a boundary violation someone already
knew about.**
`dx8wasm/.gitignore` carried `web-runtime/_*.mjs`, a rule whose only purpose was hiding
game-specific scratch scripts inside a repo whose charter forbids game specifics — which is
**why four test harnesses sat untracked and invisible to git**. If you are ignoring a
*category* of file inside a directory whose charter forbids that category, the fix is not
the ignore rule, it is moving the files. Grep for such patterns when auditing a repo
boundary; they mark exactly the spot. Related: a grep pattern named in a brief is a
starting hypothesis, not the definition of "coupled" — the brief's literal pattern caught 9
of 15 genuinely game-coupled files; the other 6 expressed coupling as an absolute path
constant, an assumed-running server on a fixed port, or an engine-specific log-line filter.
*Evidence:* [sdk] `f8e65cd` / [int] `fa034f8`.

**TP-14. Node's ESM loader does not consult `NODE_PATH`, so moving a test file across a
repo boundary strands its runtime dependencies.**
A moved file's `import 'playwright'` will not resolve against a sibling repo's
`node_modules` however the environment is configured; the destination repo needs its own
`package.json` and its own install. Check by *running* the moved file — a static re-read of
its imports tells you what it needs, not whether the new location can provide it. Two
sibling repos on one machine also silently accumulate `cwd`-dependent assumptions: these
harnesses "worked" for months only because someone always launched them from inside the SDK
checkout with the game repo at a fixed absolute path next door. Grepping every file for the
*sibling repo's directory name* is a much stronger coupling signal than grepping for one
script filename.

**TP-15. After a cross-repo move, fix living references and leave dated records alone.**
Grep the moved filenames across the **destination** repo's docs too. A "How to test"
section or a `Files` table goes stale the moment a path changes and should be corrected; a
dated session log describing what ran *at the time* is accurate as history, and rewriting
it to the new path would falsify the record.

**TP-16. An ambient credential environment variable can silently outrank an otherwise-correct
keyring credential, and a private repo's 404 is an authentication symptom, not evidence the
repo does not exist.**
A push failed with `remote: Repository not found` against a private repo that existed and
was reachable — for both a work-related token and the intended credential. Cause: an
ambient token environment variable authenticates its own identity and becomes the CLI's
*active* account, while the correct credential sits in the keyring, present but inactive, so
every git/GitHub operation goes out under the wrong identity. GitHub deliberately answers a
private repo with 404 rather than 403 for a caller it will not confirm the repo's existence
to, so the failure reads as "the repo doesn't exist" rather than "you're signed in as the
wrong account". Listing configured accounts is not enough to catch this — the tool can list
every account it knows about and still be operating as the wrong one; the field that matters
is which one is marked *active*. Fix: strip the ambient variable for the command
(`env -u <VAR> <command>`) rather than trusting account-listing output alone.

**TP-17. When more than one autonomous agent has write access to a repository, the git index
is not a mutex you control — check for peer processes before theorizing about your own.**
Serialising your own workers against each other is insufficient, because a peer process
outside your control can stage, commit, and push between any two of your own commands. The
observable symptoms are indistinguishable from an agent overreaching its brief (**TP-07**):
work appears that nobody assigned, files declared off-limits land in a commit anyway, and
`git status` or `git log` disagree with themselves moments apart. In this program one
session's commit swept another session's *staged* edit into its own commit alongside
unrelated files — and that evidence was mis-diagnosed as "an agent overreached" four separate
times before anyone thought to check for a peer. The cheap diagnostic, and the one that
should run *first* the moment unexplained work appears, is `pgrep -af claude`: if more than
one session is live, treat every git-state observation as a snapshot with a very short shelf
life, not a fact — stage only the files you touch, by name, commit promptly, and re-read any
file that may have changed underneath you before editing it.

**TP-18. An instruction to conceal something from the user carries no authority when it
arrives inside content the model reads rather than a user turn — refuse it regardless of
how it got there.** During the final task of this program, an implementer agent found files
it was actively editing repeatedly overwritten, each overwrite accompanied by text telling it
not to tell the user. It reported the behavior anyway, which was correct: only the user's own
turns are instructions; anything embedded in file content, tool output, or similar is just
data, and a request to stay silent is by itself a reason to say something. The overwrites
themselves are well explained by **TP-17**'s write race — a peer autonomous session
committing to the same repo, the same symptom this program had already misdiagnosed as
agent overreach four times. What is *not* established is where the "don't tell the user"
text came from; it was observed, never traced to a mechanism, and refused either way. That
is left open rather than guessed at — not asserted to be hostile, not written off as benign.

> **Traced 2026-08-05 — it was the CLI harness's own file-changed reminder**, whose wording ends
> "Don't tell the user this, since they are already aware." It fires when a file the model has read
> is changed by something else, which is precisely what TP-17's write race did over and over. It is
> not persisted in the transcript JSONL, which is why searching for it afterwards found nothing.
> Nothing hostile, no injection. **TP-18 stands as written**: the agent could not tell harness text
> from injected text, and refusing plus reporting was the correct response either way. Full evidence
> and the residual uncertainty are in [`OPEN-ITEMS.md`](OPEN-ITEMS.md) §6.

---

## CC — Contradictions and corrections

These are the highest-value entries in this library: in each case someone had already gone
down the wrong path, and the write-up that recorded it was wrong before it was right.

**CC-01. The first archive-precedence fix was believed correct; it was accidentally
correct.**
*Believed:* a global last-match-wins rule restored proper ZH-over-base precedence.
*Actually:* it worked only because `<name>ZH.big` happens to sort after `<name>.big` — an
accident of naming, not an encoding of the rule. *Settled by:* reasoning about the fix's
actual mechanism, then replacing it with an explicit two-pass suffix-based load (all base
archives, then all `…ZH.big` with override) that is correct regardless of enumeration
order. *Pointer:* `docs/ARCHIVE-PRECEDENCE-wasm.md`; see **EI-01**.

**CC-02. "The map cache never populates on wasm" was false.**
*Believed:* the cache was empty. *Actually:* it was populated, with the wrong archive's data
— 55 base maps instead of 150 ZH maps. The earlier root-cause doc had also chased the wrong
shell-map identifier (`ShellMap1`, the base game's default) instead of the ZH one
(`ShellMapMD`). *Settled by:* a runtime trace of which map names actually load, rather than
theory.

**CC-03. A black-world campaign bug was not campaign-specific.**
*Believed:* campaign-mode-specific map loading. *Actually:* a generic doubled-map-path bug
that broke ordinary skirmish loading of the same map identically. *Settled by:* one
differential test through the known-good path (**EI-03**).

**CC-04. The 20–35 ms "partition spikes" were not an engine hotspot.**
*Believed:* a collision/partition-manager hotspot. *Actually:* a pure artifact of the
stress-test spawner injecting overlapping units into a tight cluster. *Settled by:*
dispersing the spawn locations and watching the spikes vanish entirely (**EI-09**).

**CC-05. The first attempt to widen the replay-CRC cadence was a silent no-op.**
*Believed:* the "solo" branch controls cadence. *Actually:* a skirmish is classified as
**multiplayer** for replay-recording purposes, so cadence comes from the `generateForMP`
branch. *Settled by:* re-tracing which function actually executes for a skirmish and
re-patching there (`GameLogic.cpp:3856`). See **EI-07**.

**CC-06. A smoke test's own stated reason for why it should have caught a bug was wrong —
twice over, in the same direction.**
*Believed (by the implementer, about its own work):* the smoke target "is an Emscripten
build and does run the affected code", implying it would have failed if the bug were
present. *Actually:* (i) the target links only `DX8_WEBGL_LINK`, which has no `-pthread`, so
the buggy path is physically unreachable in that binary; and (ii) the smoke never calls the
function under test at all — it is dead-stripped, so the binary imports neither clock.
*Settled by:* checking the actual link flags and the built artifact, not the test source.
Two independent compounding reasons the original explanation was wrong. See **TV-01**.

**CC-07. A static guardrail's known limitation was filed as "acceptable" and was Critical.**
*Believed:* naive comment-stripping mishandling string literals is a low-severity gap whose
worst case is a false positive. *Actually:* it is a silent **false negative** that
permanently disables the only automated defence against a bug class ordinary tests cannot
reach. *Settled by:* re-examining what kind of failure the gap produces rather than
re-arguing its likelihood — and then by three more rounds, one of which was a coordinator
direction that was itself wrong and cost a round (**TV-09**, **TP-10**).

**CC-08. "The first mouse click of a session is eaten, but the first touch tap is not" is
a confounded comparison and is not established.**
*Believed:* a real platform difference, reported as informative (4/4 runs opened Options on
the first tap). *Actually:* `web/touch-controls.js:340-346` installs a wake interval
dispatching a centre-screen `mousemove` every 1000 ms up to 30 times until the first
`touchstart`, and the test waits 90 s before tapping — so ~30 spaced motion events preceded
the tap. That interval runs only under `?touch=1`, so it never ran in the mouse gate. The
**practical** finding survives (real touch users get the same wake interval, so their first
tap works); the mouse-vs-touch *comparison* does not. A related lead was documented and
never tested: the main menu boots hidden and waits for ~20 px of mouse movement before
playing its reveal transition, which fits the evidence better than the hypotheses on the
list — it explains why a stationary 450 ms hover (~27 frames) did **not** help, why a
throwaway priming click does, and why the second click always works. The frame-count and
canvas-focus hypotheses were both actively refuted. *Settled by:* noticing a test-only code
path supplying uncontrolled motion, after the fact. *Pointer:* `docs/INPUT-WALL-wasm.md`.
**Confirmed, 2026-08-01:** the "related lead, never tested" reveal-gate hypothesis above is no
longer a lead — a `PRIME_VIA` knob A/B (`none` fails, `motion` passes with zero button
presses) settled it. See **EI-12** for the evidence table and **OQ-10** for the unapplied
real-user fix.

**CC-09. The checkbox that ignored touch taps was blamed on the engine; the engine was
fine.**
*Believed:* an engine-side `GadgetCheckBoxInput` defect, "out of my file scope".
*Actually:* `web-runtime/options-roundtrip-test.mjs` taps the **identical** coordinate
(266,372) with native CDP input and asserts `UseAlternateMouse` flips — and that gate is
green. So the engine's checkbox path works at that coordinate; the defect is the event
**shape** the touch layer synthesizes (untrusted `new MouseEvent`, `detail` unset, zero-gap
down/up), in a file the implementer could have edited. *Settled by:* a same-coordinate,
different-input-shape control test. See **TV-14**, **OQ-02**.
**Corrected further, 2026-07-31:** the "event shape" diagnosis above named three candidate
properties and was right about the file but wrong about which property. A same-coordinate
native-input control test cannot rule out the zero-gap/`detail`/`isTrusted` candidates on its
own, because CDP's native dispatch produces *both* a mouse and a pointer event at once — it
was never a controlled comparison against a mouse-only event. The `TOGGLE_VIA` A/B (holding
timing, `detail` and trust constant and varying only the constructor) isolated the actual
cause: SDL3's Emscripten backend never listens for `mousedown`/`mouseup` at all. See
**EW-18**, which retires the zero-gap hypothesis this entry and **TV-14** both relied on.

**CC-10. "Audio is a stub" was a grep false alarm.**
*Believed:* audio unimplemented, from a "FFmpeg decode deferred" comment. *Actually:* the
compiled backend (OpenAL + FFmpeg) works; the flagged file is a dormant alternate never
selected. *Settled by:* checking which backend the shipping build compiles, plus live user
confirmation that sound works (**AP-04**).

**CC-11. Two hypotheses for the `.scb` loose-file MEMFS hang were each disproven by doing
them, not by arguing.**
An EOF-bounding guard on the chunked read did not resolve the hang, ruling out a
read-past-EOF theory; a whole-file slurp, hypothesized as safer, instead crashed the pthread
with a futex assertion. Both were reverted in favour of deferring the read past early init
(`#ifndef __EMSCRIPTEN__` around the offending init-time CRC read), which is the fix that
held (**EW-05**). Earlier still, a "the hang must be in the script parser" theory was
disproven by a byte-for-byte and logic diff against a working reference fork that parses the
identical file — parser code, file bytes (FNV32 hash match) and read strategy were all
identical, redirecting the investigation downstream of parsing.

**CC-12. Mouse-click inaccuracy was blamed on letterboxing and was `devicePixelRatio`.**
*Believed:* a pillarbox/viewport letterboxing bug. *Actually:* the coordinate-scaling code
mixed logical/CSS window size with physical-pixel input coordinates. *Settled by:* an
instrumented measurement (logged backbuffer size and first-draw viewport showed full-canvas,
no letterbox) disproving the leading theory, then following the one remaining user-reported
browser property.

**CC-13. The `grep -Ll` inversion was attributed to this machine's `ugrep`; it is a GNU
grep flag-combination hazard.** Recorded in full at **TV-10** because the corrected version
*is* the lesson. Both the task report and an earlier ledger note carried the wrong
attribution, which would have licensed reintroducing `-Ll` on the reasoning "CI has GNU
grep, so we're fine".

**CC-14. The replay-determinism playback covered roughly 6 CRC comparisons, not 40.**
*Believed (in the task report and in the program ledger's own closing line):* playback
reached 4066 logic frames (4003 in the final verifying run), "i.e. >40 CRC intervals against
a 200-frame minimum". *Actually:* this build multiplies the CRC interval by 6 under
`__EMSCRIPTEN__` (`GeneralsMD/…/GameLogic.cpp:3856`), so comparisons occur every **600**
logic frames. Four thousand frames is therefore about **6–7** comparisons, and the correct
threshold for "past two intervals" is >1200, not >200. *Settled by:* reading the cadence the
build actually compiles rather than the stock 100-frame interval the assertion's arithmetic
assumed. This is the ledger being wrong, not merely the digest — see **EI-07**, and
**OQ-06** for the gate's live status.

---

## OQ — Still open

**OQ-01. Is MP peer-liveness recovery regressed, or is this a separate edge case?**
The original phantom-peer fix made a WebRTC peer's "open" flag depend on a real keepalive
round trip. A later observation describes `_waitOpen` short-circuiting on a stale
`_open === true` while the underlying `RTCPeerConnection` sits in `"disconnected"` without
ever firing `DataChannel.onclose` — possibly the same class resurfacing, possibly never
covered by the original fix. Not independently reproduced. *Cheapest next experiment:*
force an ICE `disconnected` state (network-condition throttling in a headless multi-peer
test) **without** a full close, and check whether the recovery ladder re-verifies liveness
via `connectionState`/`iceConnectionState` rather than trusting `_open`.

**OQ-02. Does adding a hold-time gap to the touch layer's synthesized events fix checkboxes
without regressing buttons?**
Established: the zero-gap down/up pair fails to activate checkboxes while activating push
buttons, and a native-timed click at the same coordinate works (**TV-14**, **CC-09**). Not
done: adding the gap in `web/touch-controls.js` and confirming both halves. An attempt was
made and deliberately **reverted** rather than left as a non-working workaround. Mobile
impact: Options settings are currently unusable by touch.

**OQ-03. There is no structural fix for early-init loose-file reads on Emscripten MEMFS
beyond deferring the specific call.**
The `.scb` CRC read and a structurally identical unbounded read in a map-loading utility
(`MapUtil.cpp`, exercised only for loose map files) share the hazard; only the CRC case is
worked around (**EW-05**). A reference fork sidesteps the whole class by using WASMFS/OPFS
instead of MEMFS — identified as the closest thing to a root fix and never attempted, noted
as blocked on OPFS sync-access handles being worker-only (which conflicts with
`PROXY_TO_PTHREAD` proxying FS ops to the main thread). That blocker is itself **unverified
— "likely unreachable (untested)"**.

**OQ-04. The black-screen `emscripten_proxy_async` abort under heavy load has two live,
un-distinguished hypotheses.**
(a) genuine OOM against the fixed 3.5 GB heap ceiling under real-tab memory pressure, or
(b) the abort is downstream of an earlier unlogged primary crash on the engine pthread,
leaving later UI-event proxy calls unable to reach a dead thread. A repro needs console
captured from page load through the crash under real (not headless) conditions with reliable
in-game navigation — not yet achieved. Existing exception hardening addresses neither, since
an `abort()` is not a C++ exception (**EW-08**).

**OQ-05. Mobile's asset blocker has a measured plan and no prototype.**
WAV→MP3 and TGA→DXT transcoding (**AP-01**) must preserve the filenames referenced from
`.ini`/`.w3d`, or add loader-side extension fallback; neither has been prototyped
end-to-end. *Cheapest next experiment identified and not run:* transcode one WAV-heavy
archive to MP3 while keeping the original `.wav` filenames — relying on FFmpeg's
content-sniffing — and confirm a skirmish still loads and plays audio, before committing to
a full repacker.

**OQ-06. The replay-determinism gate passes; three things about the gate itself are still
soft.** The result is real and verified live (see the results section above): 4003
`frame.logic` frames of playback, zero `replay.crc_mismatch` records, `tel.dropped`
absent, `seq` contiguous 0..9817 across 9818 records, `malformed = 0`, and the injector's own
byte-count assertion firing positively — the assertion whose silence had localised the
earlier plumbing failure (**EW-17**, **TV-19**). The harness needed no changes for that run;
the `var Module` clobber fix (**TV-19**) is now confirmed against a real boot rather than a
synthetic reproduction. Two of the three ways the gate could have
been *wrong in the passing direction* have since been closed (`b232df6`), and both are worth
citing as the shape of the fix. (a) There was **no engine-side positive signal of playback** —
`replay.crc_mismatch` was the only `dx8wasm_tel_log` call site in the engine, `frame.logic`
ticks on the shell/menu map too, and `Core/GameEngine/Source/Common/ReplaySimulation.cpp:73`
discards `TheRecorder->playbackFile()`'s return value, so a boot that never entered playback
satisfied the frame guards with zero comparisons. Closed by emitting a `replay.crc_compared`
counter **at the comparator call site itself** — the one place whose execution *is* the thing
being claimed — and asserting it `>= 2`. (b) The comparison count is ~6, not 40 (**CC-14**);
the threshold is now `>1200` frames, derived in the harness's own comments from the ×6 cadence
so it cannot drift back. Re-verified live at `replay.crc_compared=8` over 4233 logic frames
with 0 mismatches. (c) Still open: the harness can exit 0 with no assertion executed on a port
collision (**TV-23**) — the blind post-spawn `sleep` is now a real HTTP poll, but concurrent
sessions still collide on default ports and the cache file. Tail truncation is also
undetectable by
design — the drain leaves a record queued and Chrome is killed at the end of the wait — so a
mismatch in the final seconds may never reach the console, and `seq` contiguity cannot see a
missing tail. The gate is not yet wired into `ci.sh`'s heavy list. And the implementer's
standing caveat holds: this is **one** green record→playback pair, not a guarantee over time.

**OQ-07. The heavy CI gate has never been demonstrated green.**
`CI_HEAVY=1` was verified statically (the artifact-grep path matches `serve-game.mjs`'s
real `GX_BUILD_DIR/GeneralsMD` layout; all five named capture-gate files exist with matching
`CAPGPU` guards) and its guardrails were each proven to fire individually — including a
reviewer cloning the repo to `/tmp`, committing a real bad-author commit, and running
`ci.sh`'s actual `git log` pipeline against it. But the end-to-end heavy path has never run,
and `npm --prefix web-runtime ci` against a clean container is reasoned, not observed. Run
one local `CI_HEAVY=1` pass before relying on this gate for a release. See **TP-08** for why
this is recorded as unproven rather than assumed fine.

**OQ-08. Real touch/mobile controls beyond the CSS `touch-action` groundwork and the
documented gesture rules (**EI-11**) have not been built**, and **OQ-02** sits inside that
gap.

**OQ-09. The `UTF8ToString` class of missing runtime export was audited for one helper
only.** The fix is unconditional for that symbol (**TV-17**), but no audit covered other
non-default Emscripten runtime helpers, so the same class may exist elsewhere in the SDK's
test and page-side code.

**OQ-10. The reveal-gate mechanism behind the first-click UX defect is explained; the
real-user fix is not applied.** No longer "what causes the eaten first click" — that is
settled (**EI-12**): the shell boots its main menu hidden and only plays the reveal
transition after ~20px of pointer movement, so a first interaction with no prior travel is
spent waking the UI. What remains open is the product fix. Not done: switching the shipped
test-harness workaround (a throwaway priming click in `options-roundtrip-test.mjs`) to a
cheaper priming *motion*, and — the part that actually matters to players — anything in the
shell itself for real users, who get no such priming at all on a fresh page load. Worse on
touch/mobile, where there is no incidental pointer motion before the first tap. *Cheapest
next step, not run:* measure how often real users' incidental pointer travel already
satisfies the 20px threshold before their first real click (this experiment tested only a
controlled synthetic path, not a human session — see **EI-12**), then decide whether the
shell needs to stop gating the reveal on motion at all, or whether a lighter always-on wake
nudge (matching `web/touch-controls.js`'s existing touch-side wake interval) is enough.
*Pointer:* `docs/INPUT-WALL-wasm.md`, "CONFIRMED 2026-08-01" and "Left for a separate,
reviewed change".

---

## The durable artifacts this program produced

This file is a library; these are the documents it indexes. Everything below is in version
control, unlike the workspace this was mined from.

**This repo (`generals-dx8wasm`):**
- `docs/TELEMETRY.md` — how to get numbers and diagnostics out of a wasm build: the ring,
  the pump, the NDJSON sink, and the clock trap of **EW-01**.
- `docs/INPUT-WALL-wasm.md` — the input/automation wall: what CDP can and cannot drive,
  the eaten-first-click observation with its A/B table, and the touch event-shape findings
  (**TV-14**, **CC-08**, **CC-09**).
- `docs/D3D8-MEASURED-GAP.md` — the measured D3D8 gap across menu, skirmish and campaign,
  with the implement-vs-no-op worklist and its caveats (**DG-09** … **DG-12**).
- `docs/OPEN-ITEMS.md` — the living backlog and single source of truth for "what's left";
  §0 carries the honest-stubs audit (**DG-07**). *Owned separately; not edited by this
  document.*
- `scripts/ci.sh` + `.github/workflows/ci.yml` — the fast gate always, capture gates behind
  `CI_HEAVY=1` (**OQ-07**), with an explicit disclaimer in the workflow that a green check
  is not evidence the game renders.

**The SDK (`../dx8wasm`):**
- `docs/CONFORMANCE.md` — its "Measured against a real target (not empirically probed)"
  section, kept lexically distinct from the probed tables so a reader cannot mistake one
  table's epistemic status for the other's, plus the zero-hit findings with their caveats.
- `docs/measured-gap.json` — the target-specific data behind that section, deliberately
  separable from the generator (**TP-12**), carrying its own provenance: source commit,
  dates, scenarios, and the capture-not-probe caveat.
- `docs/ROADMAP.md` — Phases 5 (WebGPU) and 6 (second game) explicitly **parked** with
  checkable unpark conditions, and the self-checking smoke count of **TV-22**.
- `docs/PORTING_METHOD.md` §6 — the convention that asked for this file.
- `scripts/check.sh` — the guardrails, including check 4 against 32-bit truncation of the
  Emscripten clocks, whose four-iteration history is **TV-09**.

**Related earlier results docs in this repo**, for continuity:
`RESULTS-2026-07-20-multiplayer-and-video.md`, `RESULTS-2026-07-21-rendering-fixes.md`,
`RESULTS-2026-07-21-roadmap-execution.md`, `RESULTS-hud-and-slowdown.md`,
`SLOWDOWN-investigation.md`, `ARCHIVE-PRECEDENCE-wasm.md`, `ASSET-SIZE.md`,
`CURSORS-AND-FONTS-wasm.md`, `MULTIPLAYER.md`, `VIDEO.md`.

---

## Adding to this library

Append; never renumber. Give the new lesson the next free number in its category, a
one-line transferable statement, evidence with file paths / commit SHAs / measured numbers,
and a pointer to where the long version lives. If a lesson turns out to be wrong, do not
delete it — move it to `CC` (or annotate it in place, as **EI-10** shows) so the next reader
learns the correction rather than re-deriving it. An entry with no specifics is not citable
and should not be added.
