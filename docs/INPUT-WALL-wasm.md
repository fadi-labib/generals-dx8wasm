# The synthetic-click input wall on wasm

**Status:** diagnosed and worked around in the test harness (not the engine) — root cause
lives in `GeneralsMD/Code/GameEngine/Source/GameClient/GUI/GameWindowManager.cpp`
(`wasm-build`). One residual effect, the first click of a session appearing to be eaten, is
now **explained**: it is a reveal gate (the shell boots its menu hidden and needs ~20px of
pointer movement to reveal it), not a swallowed click — see "RESOLVED 2026-08-01" under "Open
observation" below.

Synthetic mouse clicks driven over the Chrome DevTools Protocol (CDP) could not activate a
shell UI button. This blocked headless testing of every screen reachable only through a
button click, and it cost more debugging time than it should have because the engine's
worker-thread logging was silently invisible. This documents the symptom, the root cause,
the fix, and why the fix belongs in the test harness rather than the engine.

---

## Symptom

A CDP-dispatched mouse click (move to `(x, y)`, then a DOWN/UP at the same coordinate) on a
shell menu button made the button **highlight** — the hover visual fired — but never
**activate**. No `GBM_SELECTED` message was ever produced for that click.

Every screen gated behind a button click was consequently unreachable headlessly: Options,
Save/Load, Replay, the map select screen, and the multiplayer lobby all sat permanently at
"needs a human in a live tab." Every launch flag added to route around a specific screen —
`-campaign`, `-aidifficulty`, `-skirmishonly`, and the `Options.ini`-seeding trick — was a
per-instance workaround for this one underlying wall. None of them fixed the wall itself;
they just avoided the screen that needed a click.

## Root cause

`GameWindowManager::winProcessMouseEvent` only forwards `GWM_LEFT_DOWN` / `GWM_LEFT_UP` to a
gadget's input handler while the window manager believes the cursor is **actively hovering**
that gadget's window. That hover belief is maintained by tracking mouse-move events.

A CDP-synthesized pointer teleports directly to the target coordinate and then **stops
moving** — there is no motion trail leading up to the click. With no further move events,
the window manager's hover tracking goes stale and it emits `GWM_MOUSE_LEAVING` for the
window the pointer is actually sitting on top of. `GWM_MOUSE_LEAVING` clears
`WIN_STATE_SELECTED` (`Core/GameEngine/Source/GameClient/GUI/Gadget/GadgetPushButton.cpp`,
the `GWM_MOUSE_LEAVING` case, around lines 135-137). By the time the DOWN/UP pair arrives,
the manager believes the cursor is off the button and drops the DOWN/UP messages instead of
routing them to the gadget at all.

The observable effect: `GadgetPushButtonInput` only ever received `GWM_MOUSE_ENTERING` (17)
and `GWM_MOUSE_LEAVING` (18) for a synthetic click — never `GWM_LEFT_DOWN` or `GWM_LEFT_UP`.
`WIN_STATE_SELECTED` is exactly the flag `GWM_LEFT_UP`'s handler checks before it will send
`GBM_SELECTED`; since the state was cleared (and the messages weren't even routed), the
button lit up on hover but nothing ever fired.

A real mouse never triggers this. Real pointer hardware produces a continuous stream of
small motion events on the way to the click target, which keeps hover tracking fresh right
up to the press. Only a pointer that appears at rest — teleport, then click, with no motion
in between — exposes the gap.

## The fix that was proven to work

Immediately before dispatching the press, send two extra synthetic motion events to
re-establish hover: `(x-1, y)`, then `(x, y)`, each separated by a small delay. This gives
the window manager a fresh, non-stale motion trail ending exactly on the button, so it
believes hover is current by the time DOWN/UP land.

Verified behavior with the nudge in place: `WIN_STATE_SELECTED` transitions 0→1 on
`GWM_LEFT_DOWN`, and `GWM_LEFT_UP` observes `selected == 1` and sends `GBM_SELECTED`. A
screenshot captured during the session confirmed the Options menu actually opened as a
result of a fully synthetic click sequence.

## Why the fix belongs in the harness, not the engine

The engine's behavior here is correct for a real pointer. A cursor that stops producing
motion events *should* eventually be treated as having left the window it's no longer
actively moving over — that's the whole point of hover tracking. The defect is not in the
window manager; it is in how the test harness synthesizes a pointer that never behaved like
a real one. The fix therefore lives in the click helper used by the test harness (see Task 6
— `clickAt()`), not in `GameWindowManager` or any gadget code.

## RESOLVED 2026-08-01: the first click of a session was never "eaten"

The shell boots its main menu **hidden** and plays the reveal transition only after roughly
20 px of pointer **movement**. A synthetic pointer teleports to its target and supplies no
motion, so the menu never woke and the first click landed on a still-hidden button. Nothing was
consuming the click; there was nothing there to click yet.

Measured with the `PRIME_VIA` knob now in `options-roundtrip-test.mjs`:

| `PRIME_VIA` | What it sends before the OPTIONS click | Result |
|---|---|---|
| `none` | nothing | **FAIL** — defect reproduces |
| `motion` | ~200 px of travel, **no button press** | **PASS** |
| `click` | the old throwaway click | PASS (the previous workaround) |

Movement alone is sufficient, which is what makes this a reveal gate rather than a swallowed
click. `motion` is now the default: it is cheaper and does not spend a click.

**This is not a live UX defect.** A real mouse produces continuous motion on its way to the
button, so a human's first click always lands. The touch path already handles it explicitly —
`web/touch-controls.js`'s "first-tap trap" comment documents the same ~20 px gate and nudges
the cursor once a second until the player touches something, because "a touch device has no
idle mouse motion". Only a teleporting synthetic pointer is affected.

### Known flake, with a named cause to test

`clickAt()`'s 60 ms hold separates DOWN from UP so the gadget state machine sees them in
**different engine frames** — but 60 ms is wall-clock while the requirement is frame-relative.
At 60 FPS (~16 ms/frame) it is comfortable; on a loaded box a single frame can exceed 60 ms and
the pair collapses back into one frame. Observed once in four consecutive runs, and it failed at
the **check box** while the push-button steps passed — exactly the signature that predicts,
since a push button latches on DOWN and survives a collapsed pair.

Next experiment: raise the hold (or derive it from measured frame time) and re-run the
check-box path under deliberate load; if the flake disappears, make the hold frame-based rather
than a fixed millisecond count.

## Superseded: the original open observation (kept for the evidence it rules out)

The nudge fixes the *steady-state* case, but the **first** synthetic click of a fresh CDP
session does not activate whatever it lands on, no matter how it is shaped. This is worked
around in `web-runtime/options-roundtrip-test.mjs` by firing a throwaway click on empty
backdrop first, so the click that matters is click #2. **The cause is unresolved.**

A/B evidence (all on the real GPU, `CAPGPU=1`, at ~40-60 FPS, clicking the main menu's
OPTIONS row at `(1029, 301)`):

| First interaction of the session | Result |
|---|---|
| `clickAt` with the default 40 ms nudge | button highlights, Options does **not** open; a second identical click opens it |
| `clickAt` with `nudgeMs: 450` (~27 engine frames of hover) | button highlights, Options does **not** open |
| 250 ms nudge + 500 ms hold | does not open |
| 15-event approach trail (~840 ms) ending on the button | does not open |
| `canvas.focus()` + `window.focus()`, then a default `clickAt` | does not open |
| throwaway `clickAt` on empty backdrop, then `clickAt` on OPTIONS | opens first try |

What that rules out:

- **Insufficient frames of hover before the press.** This was the leading hypothesis, because
  it would mean the workaround is timing-dependent and would resurface as flake on
  differently-paced machines — the fix then belonging in `moveTo` (more motions, longer
  nudge), not in a magic throwaway click. **Refuted:** 450 ms of hover at 60 FPS is ~27
  frames and still did not activate, and a 15-event trail did not either.
- **The session's first `mouseMoved` merely establishing the pointer position**, leaving
  `clickAt`'s `x-1 → x` approach with nothing to move *from* on click #1. **Not supported:**
  a long multi-event trail as the session's very first interaction supplies plenty of real
  motion after the position is established, and still failed.
- **The click that gives the canvas focus being swallowed** (the SDL
  `MOUSE_FOCUS_CLICKTHROUGH` shape of bug). **Refuted:** `document.hasFocus()` was already
  `true` and `document.activeElement` was already the `CANVAS` before any click was sent, and
  explicitly focusing the canvas first changed nothing.

What is left, untested: something consumes the **first press/release pair** of a session
regardless of hover — e.g. mouse state that is initialised on the first button event, or a
first-frame gadget-focus step in the shell. Distinguishing that needs engine-side telemetry
in `GadgetPushButtonInput` / `GameWindowManager::winProcessMouseEvent` on click #1 (use
`dx8wasm_tel_log`, not `MAIN_THREAD_EM_ASM` — see the method note below), which has not been
done.

**A fourth candidate, surfaced by Task 8's touch investigation and not yet tested against the
mouse path:** `web/touch-controls.js` documents (in its own header, the "first-tap trap"
comment right before the module's closing `console.log`) that the main menu boots **hidden**
and waits for the mouse to move roughly 20 px before playing its reveal transition — a
desktop assumption baked into the shell, unrelated to click handling. If the same reveal-gate
exists for a plain mouse session (no `?touch=1`, so none of `touch-controls.js`'s own
motion-supplying code runs), then the session's first click could be landing on a
**still-hidden or still-transitioning button**, not a hover-stale one — the click would be
"eaten" because there was nothing live to click yet, not because `GameWindowManager` dropped
it. This fits the existing evidence better than anything above: it explains why a *stationary*
450 ms hover before the click did not help (the button needed *movement* to reveal itself, not
time), why the throwaway priming click on backdrop does help (that click is preceded by
`clickAt`'s own `moveTo`, which supplies the reveal-triggering motion), and why the second
click always works (by then the menu has long since revealed). It was not tested here because
it requires only a doc-and-code change to the mouse gate, which is out of this task's scope
(`options-roundtrip-test.mjs` is off-limits to Task 8) — recording it for whoever picks this
up next.

**The cheap next experiment, not run:** does `options-roundtrip-test.mjs`'s throwaway priming
click still matter if the session is fed ~20px of idle mouse motion (matching
`touch-controls.js`'s own reveal threshold) before the first real click, instead of a
priming click? If the reveal-gate hypothesis is right, idle motion alone should be enough and
the priming click becomes unnecessary; if the priming click is still required even after the
menu has visibly revealed, this hypothesis is refuted the same way the first three were.

### CONFIRMED 2026-08-01: the reveal-gate hypothesis is right — movement alone suffices

The named experiment above was run. `options-roundtrip-test.mjs` gained a `PRIME_VIA` knob
(`click` / `motion` / `none`) at the "Absorb the session's first click" step, mirroring the
`TOGGLE_VIA` knob that settled the check-box defect. Three real boots, one per arm, real GPU
(`CAPGPU=1`), same server (`GX_BUILD_DIR=build/wasm-engine-release`, `PORT=8152`):

| `PRIME_VIA` | What it does | Result |
|---|---|---|
| `none` | no priming at all (control) | **FAIL** — OPTIONS click did not replace the animated backdrop with a static screen (backdrop still changing 7.69%/1.5s; the click only highlighted the button, exactly the original symptom) |
| `motion` | ~200px of travel in 20px steps, **no button press**, ending away from the menu panel | **PASS** — `UseAlternateMouse no->yes`, backdrop animRate 10.88%→0.33% |
| `click` | the old throwaway-click workaround | **PASS** — `UseAlternateMouse no->yes`, backdrop animRate 9.53%→0.49% |

`motion` passes and `none` fails, deciding it cleanly: a press is not what makes the priming
step work — movement alone is sufficient. This is the "motion passes, none fails" outcome, and
it confirms the reveal-gate hypothesis above: the shell boots its main menu hidden and plays
the reveal transition only after roughly 20px of pointer movement, so the session's first click
was being spent waking the UI, not being eaten by anything click-related.

**What this does and does not establish.** It establishes the mechanism: motion, not a press,
is what the priming step needs to supply, and that fully explains all three prior refutations
(stationary hover has no movement; a longer approach trail is still "movement", so it worked
for the same reason a priming click does; canvas focus is orthogonal to reveal state). It does
**not** establish how often a real user's incidental pointer travel already satisfies the same
20px threshold before their first real click or tap — that depends on human input patterns
this experiment did not measure. A real mouse produces continuous motion while travelling to a
target, and `web/touch-controls.js` already runs its own periodic wake-`mousemove` for touch
sessions (see "Does this affect real users?" below), so the gate may often be satisfied
incidentally in practice — but "often" is not "always," and this was not tested against a human
session, only against a synthetic pointer with a controlled travel path. The **mechanical**
consequence stands regardless: any pointer session (synthetic or real) whose first interaction
lands on the menu without at least ~20px of prior travel will spend that interaction waking the
UI instead of acting on it.

The `PRIME_VIA` knob stays in the harness (default `motion`) so this claim is re-runnable; see
`web-runtime/options-roundtrip-test.mjs`, "Absorb the session's first click".

**Left for a separate, reviewed change:** the shipped workaround (a throwaway priming click)
still works and is not changed here — this result means it could be replaced with a lighter
priming *motion* (no button press needed), but that is a decision for whoever owns the harness
next, not a byproduct of this experiment.

### RESOLVED 2026-08-01: it is a reveal gate, not a swallowed click

The experiment above was run. `options-roundtrip-test.mjs`'s "Absorb the session's first
click" step gained a `PRIME_VIA` knob (`click` / `motion` / `none`), the same knob-based A/B
design that settled the check-box defect via `TOGGLE_VIA`:

- `PRIME_VIA=click` — the shipped throwaway click (unchanged behavior, the control for "does
  the rig still work").
- `PRIME_VIA=motion` — ~200 px of pointer travel in 20 px steps, ending away from the menu
  panel, with **no button press at all**.
- `PRIME_VIA=none` — no priming of any kind.

All three arms ran on the same Release build (`build/wasm-engine-release`), real GPU
(`CAPGPU=1`), against the OPTIONS-click assertion:

| `PRIME_VIA` | Command | Result |
|---|---|---|
| `click` | `CAPGPU=1 PRIME_VIA=click node web-runtime/options-roundtrip-test.mjs` | **PASS** — `UseAlternateMouse no->yes` |
| `motion` | `CAPGPU=1 PRIME_VIA=motion node web-runtime/options-roundtrip-test.mjs` | **PASS** — `UseAlternateMouse no->yes` |
| `none` | `CAPGPU=1 PRIME_VIA=none node web-runtime/options-roundtrip-test.mjs` | **FAIL** — AssertionError at the OPTIONS step: "the OPTIONS click did not replace the animated backdrop with a static screen: the region is still changing 6.96% per 1.5s... A click that only highlights the button looks exactly like this." |

`motion` passing and `none` failing is exactly the reveal-gate prediction: movement alone,
with zero button presses, is sufficient to make the first real click land — so nothing is
being swallowed at the click-handling level. `none` failing on this same build also confirms
the underlying defect is still present, not something that quietly went away.

**This confirms the fourth hypothesis and retires the first three refutations' open question:**
the shell boots its main menu hidden and only plays its reveal transition after enough pointer
movement; the "eaten first click" was never a click defect at all, it is the session's first
click being spent waking a UI that had not yet appeared to receive it.

**Consequence beyond this rig.** A real user's first tap or click on a freshly loaded page is
in the same position as this harness's `none` arm: no priming motion happens by accident on
a fresh load, so a real player's first click on the main menu is plausibly spent revealing the
UI rather than activating whatever they clicked. This is a genuine UX defect, most acute on
touch/mobile where there is no incidental mouse-move before the first tap — "tap once, nothing
happens, tap again" is a bad first impression, not a test-harness artifact. Whether and how to
fix the shell so it does not need this warm-up is a product/engine decision outside this task's
scope; the workaround in `options-roundtrip-test.mjs` should eventually switch from priming via
a throwaway click to priming via idle motion (cheaper, and it no longer needs to pretend to be
a real click), but that change is left for separate review — see `PRIME_VIA` above, kept in the
gate specifically so this claim stays re-runnable.

Why this matters beyond the rig: because the effect is **per session, not per click**, it is
not obviously a synthetic-input artifact. If a real user's first click on a freshly loaded
page is eaten the same way, that is a live UX defect ("click once, nothing happens, click
again"), and the same question applies to the first *tap* — see below. Task 8 should check
the first tap specifically, not only a tap in steady state.

One case may not be purely a test-rig concern: a touch tap is *also* a teleporting pointer —
it has no motion trail before contact, just like the CDP-synthesized click. Whether real
touch input hits the same wall on wasm, and if so whether that pushes the fix back into the
engine, is answered in Task 8's touch-tap investigation below.

## Does this affect real users? Task 8's touch-tap findings

`web-runtime/touch-gadget-test.mjs` drives real `Input.dispatchTouchEvent` taps (not
`clickAt()`, which sends mouse events directly and would bypass `web/touch-controls.js`, the
layer this needs to exercise) at `web/touch-controls.js` running with `?touch=1`, on the same
1280x800 real-GPU capture as the mouse gate. Two questions, two separate results:

**Is the first tap of a session eaten, the way the first mouse click is?** Not established
either way — the comparison is confounded, and an earlier draft of this section stated the
opposite as fact. The very first `touchStart`/`touchEnd` pair of a fresh session — targeted
directly at the main menu's OPTIONS button — opened the Options screen on every run (4/4).
But `web/touch-controls.js` ships a "wake" interval (see that file, the block just before its
closing `console.log`) that fires a centre-screen `mousemove` every 1000ms, up to 30 times,
from page load until the first `touchstart` — and it only runs when the touch layer is
active, i.e. only in this test (`?touch=1`), never in the mouse gate. `touch-gadget-test.mjs`
waits 90s before sending the first tap, so on the order of **30 spaced mousemoves** almost
certainly reached the engine before that tap — real, spaced pointer motion over tens of
seconds, nothing like the "no motion trail at all" shape of a bare CDP
`Input.dispatchMouseEvent` press/release pair, and far more than the longest row in the mouse
A/B table above (~840ms). So **"whatever eats the first mouse click does not eat the first
tap" is not established** — the wake motion is an unexcluded alternative explanation, and this
result cannot be used to argue anything about the mouse-path mechanism.

What *is* unconfounded, because the wake interval ships to real users exactly as tested: **a
real mobile user's first tap on a real push button works on this build.** That is the
practical, user-facing claim this result supports — scoped to push buttons; see the check-box
finding below for why it must not be generalized to "taps have no defects."

Untangling the confound (does the wake motion, not touch itself, explain the difference)
would need a same-session comparison with the wake interval suppressed, or the analogous
"idle motion instead of priming click" experiment now recorded above for the mouse path — not
run here.

**Does a subsequent tap on a different push button work?** Yes, and this result is not
confounded by the wake interval (by the time ACCEPT is tapped, many prior taps and moves have
already occurred either way). After the OPTIONS tap, a tap on the Options screen's ACCEPT
button reliably saved the file (verified via keys that only `OptionsMenu`'s Accept handler
writes — `ScrollFactor`, `TextureFilter`, `MusicVolume`, `Gamma` — appearing in `Options.ini`
where it had none beforehand). Two different push buttons, two different taps, both activated,
no nudge required in `touch-controls.js`.

**A separate finding, since RESOLVED (see below): a check box never registered a tap at all.** The Options screen's
"Alternate Mouse Setup" check box (`UseAlternateMouse`, the same gadget the mouse gate flips)
did not toggle in any of 4 attempts, including two `touch-controls.js` experiments:

| Attempt | Result |
|---|---|
| Single hover move at finger-down (shipped code, unmodified) | check box stays unchecked, no visible hover |
| Same-tick two-motion nudge added before the click (mirrors `moveTo()`, no delay between events) | check box stays unchecked, no visible hover |
| Timed two-motion nudge (40ms between events, 60ms press/release hold — mirrors `moveTo()`+`clickAt()`'s actual timing) | check box's label lights up (HILITED/hover fires) but the box still does not check |

The third attempt is the interesting one: it reproduces exactly the classic symptom this
document opens with — "the button highlighted... but never activated" — on a check box
instead of a push button, and a timed nudge (which reliably fixes that symptom for the mouse
path) does not fix it here. Both nudge variants were reverted; neither helped, and the
untimed one plus the extra latency of the timed one were pure downside once that was clear.

**Attribution, corrected:** this is NOT simply "the engine's check-box handling is broken",
because `options-roundtrip-test.mjs` taps the *identical* coordinate (266, 372) with CDP's
native `Input.dispatchMouseEvent` via `clickAt()` and asserts — green — that `UseAlternateMouse`
flips there. The engine's check-box path demonstrably works at that exact coordinate for a
native click. So the failure is specific to the **event shape `touch-controls.js` produces**
versus native input, not to the engine's check-box handling in isolation. Candidate
differences, none yet tested in isolation: `touch-controls.js` dispatches untrusted
`new MouseEvent(...)` objects at the canvas (`mouse()`, near the top of the file) with
`detail` unset, and its tap-commit path fires `mousedown` immediately followed by `mouseup`
with **no gap at all** between them — whereas `clickAt()` deliberately separates press from
release by `holdMs` = 60ms specifically so the gadget state machine observes DOWN and UP in
*different* engine frames (see "The fix that was proven to work" above). A push button
latches `WIN_STATE_SELECTED` on DOWN and completes on UP, so a same-frame pair may still
register; a check box may require the two to be observed in separate frames the way `clickAt`
guarantees and `touch-controls.js` does not. The timed-nudge attempt above is the strongest
evidence the coordinate and gadget are both right (hover fires) while the click still isn't
satisfied — coordinate drift and gesture misclassification are effectively excluded by that
attempt plus the green mouse-path gate at the same coordinate.

### RESOLVED 2026-07-31: the cause was the event TYPE

The named experiment was run, and then narrowed twice.

**Step 1 — is touch mode itself to blame?** Ran the green mouse gate unchanged against
`?touch=1`: `node web-runtime/options-roundtrip-test.mjs 'http://127.0.0.1:8152/?touch=1'`.
**PASS** (`UseAlternateMouse no->yes`). So a `?touch=1` session activates check boxes perfectly
well when driven by native input — touch mode is innocent, and the defect is in the events
`touch-controls.js` synthesizes.

**Step 2 — which property of those events?** The remaining candidates were the zero-gap
down/up (already refuted above by the timed nudge), `isTrusted`, `detail`, and the event
*constructor*. `options-roundtrip-test.mjs` gained a `TOGGLE_VIA` knob that actuates the same
check box, at the same coordinate, with the same 40 ms nudge and 60 ms hold, dispatched
**in-page** (so untrusted) with `detail: 1` — changing only the constructor:

| `TOGGLE_VIA` | Result |
|---|---|
| `mouseevent` — what `touch-controls.js` emitted | **FAIL**, check box never toggles |
| `pointerevent` | **PASS**, `UseAlternateMouse no->yes` |

Both untrusted, both in-page, identical timing and coordinates. That isolates the constructor
and simultaneously rules out `isTrusted`, `detail` and timing.

**Why.** SDL3's Emscripten backend binds `pointerdown`/`pointermove`/`pointerup` only —
`Emscripten_set_pointer_event_callbacks` in `SDL_emscriptenevents.c`, which stores its handlers
as `target.sdlEventHandlerPointerGeneric`. It never listens for `mousedown`/`mouseup`. A bare
`MouseEvent` is therefore invisible to the engine, no matter how well-shaped.

**Fix.** `emit()` in `web/touch-controls.js` now dispatches the pointer event *and* the mouse
event, the way real browser input does: the engine reads the former, page-level listeners
(canvas focus, etc.) use the latter. `web-runtime/touch-gadget-test.mjs` now **gates** the
check-box tap rather than reporting it as a diagnostic — a push button latches on DOWN and
passes while a check box fails, which is exactly how this hid.

**Left open on purpose.** Why push-button taps activated at all while this path emitted
`MouseEvent`s only is *not* explained. SDL's own touch→mouse synthesis is the obvious
candidate, but `touch-controls.js` calls `stopImmediatePropagation()` on the touch events
precisely to suppress it, so it cannot be the answer. Some second input path is carrying those
taps and nobody has characterised it — worth resolving before anything is built on it.

Related: Task 8's test and report,
`.superpowers/sdd/2026-07-30-telemetry-and-verification-program/task-8-report.md`.

## Method note: worker-thread logging is invisible to the page console

During diagnosis, the first three instrumentation passes appeared to show "no code executing
at all" for the click path. That was wrong — the code was running; the logs were simply
never reaching anywhere visible. The engine runs its main loop on a pthread, which under
Emscripten's `PROXY_TO_PTHREAD` model is a Web Worker. Plain `fprintf(stderr, ...)` from that
worker does **not** reach the page's DevTools console, so a CDP harness attached to the page
sees nothing no matter how much the worker logs.

`MAIN_THREAD_EM_ASM` was the workaround used during this investigation: it proxies the log
call to the main thread, where `console.log` is actually visible to a page-attached CDP
session.

That workaround should not be re-derived. The supported replacement now exists:
`dx8wasm/runtime/include/dx8wasm/telemetry.h` provides `dx8wasm_tel_log` /
`dx8wasm_tel_counter` / `dx8wasm_tel_span`, backed by a ring buffer that is drained to the
page once a second (landed in the sibling `dx8wasm` repo, commit `8166ab2`). Any future
instrumentation that needs to be visible in a CDP-driven headless session should go through
that API rather than hand-rolling another `MAIN_THREAD_EM_ASM` call.

## Related

- The temporary `GXDBG-INPUTWALL` instrumentation used to diagnose this (in
  `GadgetPushButton.cpp`, `Mouse.cpp`, `GameWindowManager.cpp`, `SDL3Mouse.cpp`,
  `SDL3GameEngine.cpp`) has been removed from the engine tree; the diagnosis is preserved
  here instead of in the diff.
- Task 6: the reusable `clickAt()` helper that applies the two-motion-event nudge.
- Task 8: whether a real touch tap hits the same wall — see "Does this affect real users?
  Task 8's touch-tap findings" above. First tap: not eaten. Subsequent push-button tap:
  works. Check box tap: never registers, cause unresolved, distinct from the mouse defect.
- Task B2: the first-click reveal-gate hypothesis, confirmed via the `PRIME_VIA` knob in
  `options-roundtrip-test.mjs` — see "RESOLVED 2026-08-01" under "Open observation" above.
