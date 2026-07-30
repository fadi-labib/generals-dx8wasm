# The synthetic-click input wall on wasm

**Status:** diagnosed and worked around in the test harness (not the engine) — root cause
lives in `GeneralsMD/Code/GameEngine/Source/GameClient/GUI/GameWindowManager.cpp`
(`wasm-build`). One residual effect is **still unexplained**: the first click of a session is
eaten regardless of how it is shaped (see "Open observation" below).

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

## Open observation: the first click of a session is still eaten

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

Why this matters beyond the rig: because the effect is **per session, not per click**, it is
not obviously a synthetic-input artifact. If a real user's first click on a freshly loaded
page is eaten the same way, that is a live UX defect ("click once, nothing happens, click
again"), and the same question applies to the first *tap* — see below. Task 8 should check
the first tap specifically, not only a tap in steady state.

One case may not be purely a test-rig concern: a touch tap is *also* a teleporting pointer —
it has no motion trail before contact, just like the CDP-synthesized click. Whether real
touch input hits the same wall on wasm, and if so whether that pushes the fix back into the
engine, is answered in Task 8's touch-tap investigation. *(Placeholder — fill in once Task 8
lands.)*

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
- Task 8: whether a real touch tap hits the same wall.
