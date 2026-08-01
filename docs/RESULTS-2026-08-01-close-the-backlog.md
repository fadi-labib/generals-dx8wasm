# Results — close-the-backlog, Tiers A and B (2026-07-31 → 08-01)

Execution record for [`plans/2026-07-31-close-the-backlog.md`](superpowers/plans/2026-07-31-close-the-backlog.md).
Tiers A and B are complete. Tier C is blocked on missing source data; Tier D was not started.
Remaining work lives in [`OPEN-ITEMS.md`](OPEN-ITEMS.md) — this file is the narrative, not the
backlog.

## What shipped

| Task | Result | Commit |
|---|---|---|
| A1 backend link flags | `dx8wasm_backend` now carries `-fwasm-exceptions`/`-sUSE_ZLIB=1`/`-sUSE_FREETYPE=1` explicitly, like `-pthread` already did | engine `9ee6df59` |
| A2 telemetry vs context loss | `dx8wasm_tel_pump()` drains **before** the `s_lost` bail-out | engine `9ee6df59` |
| A3 dead `.gitignore` rule | removed | dx8wasm `bc7ae37` |
| A4 heavy CI | made runnable, then run green end to end for the first time | `95abf40`, `d074a7b`, `8dc4f92` |
| B1 check-box touch tap | fixed — pointer events; tap now **gated** | `5f64705`, `108a7f7` |
| B2 eaten first click | explained — hidden-menu reveal gate; `motion` priming | `9da837a`, `ad29bca` |

Final heavy-CI state: `ALL GREEN` — options round-trip, touch taps (incl. the gated check box),
`/gxuser` persistence across reload, live menu coverage capture, 4-player transport, and 0 replay
mismatches over 4,236 logic frames with contiguous telemetry `seq`.

## The two input defects

Both were settled the same way, and the method is the transferable part: **add a knob to an
already-green gate, change exactly one variable, keep the knob committed** so the claim stays
re-runnable instead of becoming a paragraph someone has to believe.

**B1 — check box never registered a touch tap** (was a hard mobile blocker). `TOGGLE_VIA` in
`options-roundtrip-test.mjs` actuates the same check box, same coordinate, same 40 ms nudge and
60 ms hold, dispatched in-page, changing only the constructor:

| `TOGGLE_VIA` | Result |
|---|---|
| `mouseevent` — what `touch-controls.js` emitted | FAIL |
| `pointerevent` | PASS |

SDL3's Emscripten backend binds `pointerdown`/`pointermove`/`pointerup` only
(`Emscripten_set_pointer_event_callbacks`) and never listens for `mousedown`/`mouseup`, so a bare
`MouseEvent` was invisible to the engine. Both arms untrusted and in-page, which also killed
`isTrusted`, `detail` and timing as candidates in one shot. `emit()` now sends both families.

**B2 — first click of a session appeared eaten.** `PRIME_VIA`: `none` FAILS, `motion` PASSES with
no button press at all. The shell boots its menu **hidden** and reveals it after ~20 px of pointer
*movement*; a teleporting synthetic pointer never woke it, so the first click landed on a
still-hidden button. `motion` is now the default — the harness stops spending a click.

## What this cost us before it was found

A4 was filed as "wire a test into a list". It turned out the heavy path **could never have passed
on a clean machine**: three of its gates spawn their own `serve-game.mjs`, three others silently
assumed a human had already started one (:8152, :8190). On a dev box that assumption is invisible,
so the gates "passed" for the wrong reason.

That is the third instance of one meta-bug in a week — **a verification mechanism reporting success
without having verified**:

1. `GetRenderState` returning a plausible `0` (a getter that lied),
2. engine `fprintf(stderr)` never reaching a page-attached CDP harness (a log channel that dropped
   everything silently),
3. CI gates depending on undeclared ambient state.

Each looked like a working check right up until someone tested the checker. The gates behaved
*well* under this, though: `coverage-dump` refused to report clean coverage from zero records
("this is not evidence coverage is clean") rather than passing vacuously — the anti-vacuity work
from the telemetry program paying for itself.

## Corrections made to this session's own claims

Recorded because both were wrong in the same direction — asserting more than was measured:

- **"Not a live UX defect" (B2) was an overclaim.** The A/B established the *mechanism* (movement,
  not a press, wakes the menu). It did **not** measure whether a real user's incidental pointer
  travel clears 20 px before their first click or tap. `OPEN-ITEMS.md` now states what was
  measured and marks the rest open.
- **"SDL synthesizes mouse events from touch" (B1) was wrong.** A guard in the touch gate
  contradicted it: `touch-controls.js` calls `stopImmediatePropagation()` precisely to suppress
  that synthesis. **Why push-button taps activated at all while only `MouseEvent`s were emitted is
  still unexplained** — some uncharacterised second input path — and is filed as open rather than
  closed with a plausible story.

## Found and filed, not fixed

**`clickAt()`'s hold is wall-clock, not frame-relative.** The 60 ms hold exists to put DOWN and UP
in different engine frames; on a loaded box one frame can exceed 60 ms and the pair collapses.
Observed once in four consecutive runs, failing at the **check box** while every push-button step
passed — exactly the signature that predicts. Next experiment: derive the hold from measured frame
time. Filed in `OPEN-ITEMS.md` §1d rather than dismissed as noise, because a gate that fails ~25%
under load trains people to re-run instead of investigate.

## Why Tier C stopped — and why that reason was wrong

**Retracted the same day.** This section claimed the retail `.big` archives were "gone from this
machine". They were not: `~/Desktop/Command and Conquer Generals Zero Hour/` is a full retail
install (4.6 GB, 53 archives, 3.28 GB of `.big`), laid out exactly as `scripts/pack-assets.sh`
already expects — ZH archives at the root, base-game archives under `ZH_Generals/`, loose
`Data/Scripts` present. The script needs no changes; only `GENERALS_DATA` has to point there.

The original search covered `~/GeneralsX/GeneralsZH/` plus a filesystem scan that did not reach
`~/Desktop`, and the result was written up as an absolute ("a filesystem-wide search finds no
`*.big`") rather than as what it was (not found in the places looked). That phrasing is what made it
look settled enough to park a whole tier on, and it propagated into three documents and a memory
file before anyone re-checked.

**Lesson:** a negative result is only as broad as the search that produced it. Record the search
scope in the claim — "not present under `~/GeneralsX` or `$GENERALS_DATA`" — never "does not exist".
An over-broad negative is more expensive than no result at all, because it stops work with false
confidence. Corrected in `OPEN-ITEMS.md` §4b and the Tier C section of
`plans/2026-07-31-close-the-backlog.md`.

The second reason for stopping was genuine: C1's gate was "boot a skirmish and *listen*", which no
headless harness can close. That one is being solved with a machine oracle (asserting decoded,
non-silent PCM from a `.wav`-named MP3) rather than a human at a speaker.

## Where to resume

**Tier D**, in this order — nothing blocks it, and `options-roundtrip-test.mjs` is the pattern:

1. Save/load UI round-trip (storage already verified by `user-data-test.mjs`; only the click
   sequence is unwritten).
2. Replay menu UI — same shape.
3. Live 3–4 player match through the lobby GUI, at a reduced `GX_HEAP_MB` (measured to boot at
   1 GB) so four instances fit in RAM.

Then the `clickAt` hold experiment above, which protects all of them.

## Repo state at close

`generals-dx8wasm` `685c92b` · `dx8wasm` `bc7ae37` · engine `GeneralsX` `9ee6df596` — all verified
against their remotes with `ls-remote`, all clean. Note `engine/GeneralsX` is a **submodule**: push
it before the game repo or the pointer bump dangles for anyone else. `GH_TOKEN` being exported
shadows the keyring and produces misleading 404s; every remote op here ran under `env -u GH_TOKEN`.
