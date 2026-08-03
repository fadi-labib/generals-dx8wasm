# Close the Backlog — Program Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this
> plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close every item in [`docs/OPEN-ITEMS.md`](../../OPEN-ITEMS.md) that can be closed
without a human at a keyboard or a physical phone, and reduce the rest to a single named,
documented experiment.

**Architecture:** Four tiers ordered by *certainty*, not by value. Tier A is mechanical (the fix
is already known and written down). Tier B is one named experiment each, then a fix whose shape
depends on the result. Tier C is experiment → design fork → build. Tier D is work the input-wall
fix newly unblocked — items filed as "needs a human" that are now drivable by `clickAt()`.
Anything left is genuinely human/device-bound and gets documented, not attempted.

**Tech Stack:** C++17, Emscripten 6.0.2, CMake+Ninja, CDP-driven headless Chromium harnesses in
`web-runtime/`, `scripts/cap-shot.mjs` for real-GPU capture.

## Global Constraints

- Author every commit as `Fadi Labib <github@fadilabib.com>`. Never add an AI co-author line.
- `bash scripts/ci.sh` (SDK) must print `ALL GREEN`; the game repo's gate is
  `CI_HEAVY=1 bash scripts/ci.sh`.
- Verify rendering on a **real GPU** (`CAPGPU=1`) — SwiftShader has hidden render bugs here before.
- The engine build **generates** `dx8wasm_platform_seam.cpp` from `engine/GeneralsX/cmake/dx8.cmake`
  and does **not** compile `dx8wasm/runtime/platform/platform_sdl3.cpp`. Patch the generator.
- Engine `fprintf(stderr)` runs on a pthread (Web Worker) and **never reaches a page-attached CDP
  harness**. Use `MAIN_THREAD_EM_ASM` for anything a harness must observe.
- Assert a change reached the shipped artifact (`strings -a … | grep`), not just that it compiled.
- Two repos: SDK `dx8wasm/`, game `generals-dx8wasm/`. Commit each side separately.

---

## Tier A — mechanical, cause already known

Each of these was found by review with the fix written down. No investigation required.

### Task A1: `dx8wasm_backend` inherits the project-wide link flags

`engine/GeneralsX/CMakeLists.txt` includes `cmake/dx8.cmake` (which defines `dx8wasm_backend`)
*before* `cmake/emscripten.cmake` (which calls `add_compile_options`/`add_link_options` for
`-fwasm-exceptions`, `-sUSE_ZLIB=1`, `-sUSE_FREETYPE=1`). CMake snapshots a directory's options
onto a target when the target is created, so `dx8wasm_backend` never inherits them. `dx8.cmake`
**already documents and works around this exact trap for `-pthread`** — the other three flags
never got the same treatment. Latent today only because the backend's sources don't throw or call
zlib/FreeType directly.

**Files:** Modify `engine/GeneralsX/cmake/dx8.cmake` (beside the existing `-pthread` line)

- [x] **Step 1: Apply the same explicit treatment the `-pthread` comment prescribes**

Directly after the existing `target_compile_options(dx8wasm_backend PRIVATE -pthread)`:

```cmake
  # Same inclusion-order trap as -pthread above: this target is created before
  # cmake/emscripten.cmake adds the project-wide options, so it inherits none of them. Set them
  # explicitly rather than relying on include order, which a future reorder would silently break.
  target_compile_options(dx8wasm_backend PRIVATE -fwasm-exceptions -sUSE_ZLIB=1 -sUSE_FREETYPE=1)
  target_link_options(dx8wasm_backend PRIVATE -fwasm-exceptions -sUSE_ZLIB=1 -sUSE_FREETYPE=1)
```

- [x] **Step 2: Rebuild and confirm the flags reached the compile line**

```bash
cd generals-dx8wasm && BUILD_TYPE=Release bash scripts/build-engine.sh z_generals 2>&1 | tail -3
grep -m1 'dx8wasm_backend' build/wasm-engine-release/CMakeFiles/dx8wasm_backend.dir/*.o.d 2>/dev/null
grep -o 'fwasm-exceptions' build/wasm-engine-release/CMakeFiles/dx8wasm_backend.dir/flags.make | head -1
```
Expected: build succeeds; `fwasm-exceptions` appears in `flags.make`.

- [x] **Step 3: Capture-verify no regression, then commit**

```bash
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8100/ /tmp/a1.png 120000
git commit -am "build: give dx8wasm_backend the project-wide flags the -pthread comment warns about"
```

### Task A2: the telemetry pump must run after context loss

`engine/GeneralsX/cmake/dx8.cmake` generates a seam with `if (s_lost) return;` at line 251 and
`dx8wasm_tel_pump();` at line 254. So the only call site that drains the telemetry ring is skipped
for every frame after WebGL context loss — telemetry dies at exactly the incident most worth
recording, and whatever is queued in the ring at the moment of loss is never flushed.
`dx8wasm_tel_pump()` touches no GPU state.

**Files:** Modify `engine/GeneralsX/cmake/dx8.cmake:240-255`

- [x] **Step 1: Move the pump above the early return in the generated seam**

Reorder so the emitted C++ reads:

```cpp
  // Telemetry rides the frame boundary and touches no GPU state, so it must drain BEFORE the
  // context-loss bail-out below. Otherwise the ring stops flushing at exactly the incident
  // (gxContextLost) whose records matter most, and anything already queued is lost with it.
  dx8wasm_tel_pump();
  if (s_lost) return;
```

- [x] **Step 2: Assert the reorder reached the generated seam, not just the generator**

```bash
cd generals-dx8wasm && BUILD_TYPE=Release bash scripts/build-engine.sh z_generals 2>&1 | tail -2
grep -n -B2 -A2 'dx8wasm_tel_pump' build/wasm-engine-release/dx8wasm_platform_seam.cpp
```
Expected: `dx8wasm_tel_pump();` appears **before** `if (s_lost) return;`.

- [x] **Step 3: Commit**

```bash
git commit -am "telemetry: drain the ring before the context-loss bail-out, not after"
```

### Task A3: remove the dead `.gitignore` rule

`dx8wasm/.gitignore:16` ignores `web-runtime/_*.mjs`, but the `web-runtime/` harnesses moved to
the game repo. The rule now only risks silently ignoring a future SDK file.

**Files:** Modify `dx8wasm/.gitignore:16`

- [x] **Step 1: Delete the line, confirm nothing tracked depends on it**

```bash
cd dx8wasm && git check-ignore -v web-runtime/_x.mjs   # shows the rule before
sed -i '\#^web-runtime/_\*\.mjs$#d' .gitignore
git status --short   # expect: only .gitignore modified, no newly-appearing files
```

- [x] **Step 2: Commit**

```bash
git commit -am "chore: drop the .gitignore rule for harnesses that moved to the game repo"
```

### Task A4: wire the determinism gate into the heavy CI path

`web-runtime/replay-determinism-test.mjs` asserts on `tel.dropped` for real but is not in the
heavy list, and the heavy path (`CI_HEAVY=1 bash scripts/ci.sh`) has never been run end to end,
nor has `.github/workflows/ci.yml` ever executed.

**Files:** Modify `generals-dx8wasm/scripts/ci.sh`, `.github/workflows/ci.yml`

- [x] **Step 1: Add the gate to the heavy list**

In `scripts/ci.sh`, alongside the other `CI_HEAVY` entries, add
`node web-runtime/replay-determinism-test.mjs` with a comment noting it needs a built engine.

- [x] **Step 2: Run the heavy path end to end — the thing that has never happened**

```bash
cd generals-dx8wasm && CI_HEAVY=1 bash scripts/ci.sh 2>&1 | tail -30
```
Expected: every gate reports, ending green. **If it fails, that failure is the deliverable** —
file it in `docs/OPEN-ITEMS.md` §4c with the exact output rather than papering over it.

- [x] **Step 3: Commit**

```bash
git commit -am "ci: put the determinism gate in the heavy path and record its first full run"
```

---

## Tier B — one named experiment each, then a fix

Both defects are recorded in [`INPUT-WALL-wasm.md`](../../INPUT-WALL-wasm.md) with A/B tables and
a named next experiment. Run the experiment **first**; the fix depends on the answer, so writing
one now would be a guess.

### Task B1: the check box that never registers a touch tap — ✅ DONE 2026-07-31

**Result:** cause was the event **type**, not timing or trust. `touch-controls.js` emitted
`MouseEvent`s; SDL3's Emscripten backend binds pointer events only. Proven by the `TOGGLE_VIA`
A/B now living in `options-roundtrip-test.mjs` (`mouseevent` fails, `pointerevent` passes, same
coordinate/timing, both untrusted). Fixed in `web/touch-controls.js`; the check-box tap is now a
gated assertion in `touch-gadget-test.mjs`. Commit `5f64705`.

**Highest value in the program** — a hard mobile blocker with the bisect already done. Native
`clickAt()` flips that same check box at the same coordinate (266, 372) and that gate is green, so
this is not an engine check-box bug; it is the event *shape* `touch-controls.js` synthesizes
(untrusted `new MouseEvent`, `detail` unset, **zero-gap** `mousedown`/`mouseup`).

- [x] **Step 1: Run the discriminating experiment**

Call native `clickAt()` (60 ms hold) on the check box's coordinate *inside* a `?touch=1` session.
This separates "touch mode breaks the gadget" from "the synthesized event shape is wrong".

- [x] **Step 2: Branch on the result**
  - **Check box toggles** → touch mode is innocent; the defect is the event shape. Fix
    `web/touch-controls.js` to hold the tap across frames (mirror `clickAt`'s 60 ms press→release
    gap) and set `detail: 1`. Add a `?touch=1` check-box case to the touch gate.
  - **Check box still fails** → touch mode itself changes gadget routing. Instrument the gadget
    (`GadgetCheckBox` input) with `MAIN_THREAD_EM_ASM` and bisect as with the push button.

- [x] **Step 3: Regression-test and commit**

Extend the touch gate so a check box toggle is asserted, not just a push button.

### Task B2: the eaten first click — ✅ DONE 2026-08-01

**Result:** confirmed. The shell boots the menu hidden and reveals it after ~20 px of pointer
movement; the first click was landing on a still-hidden button. `PRIME_VIA` A/B: `none` FAILS,
`motion` PASSES with no button press. `motion` is now the harness default. **Not** a live UX
defect — a real mouse supplies the motion, and the touch path nudges the cursor itself. One new
item filed: `clickAt()`'s 60 ms hold is wall-clock rather than frame-relative (§1d).

The best-fitting hypothesis is recorded but **untested**: the main menu boots hidden and waits for
~20 px of pointer *movement* before playing its reveal transition, so the first click is spent
waking the UI. It fits all evidence — stationary hover does not help (no movement), a priming
click does (it moves), the second click always works.

- [x] **Step 1: Run the cheap named experiment**

Feed the mouse gate idle pointer **motion** (≥20 px of travel, no button) instead of the throwaway
priming click, then click once. If the click lands, the hypothesis is confirmed.

- [x] **Step 2: Branch on the result**
  - **Confirmed** → find the reveal-transition gate in the shell menu code and determine whether a
    human is affected (does a real player's first click get eaten?). If yes it is a **live UX
    defect**, and the fix belongs in the engine, not the harness. If no, replace the priming click
    in `options-roundtrip-test.mjs` with motion and document why.
  - **Refuted** → record the refutation in `INPUT-WALL-wasm.md` beside the other three and name the
    next hypothesis. Do not leave the workaround undocumented.

- [x] **Step 3: Commit the finding either way**

---

## Tier C — the 2 GB bundle (experiment → design fork → build) — ✅ UNBLOCKED 2026-08-01

**The "⛔ BLOCKED" note that stood here was wrong, and is kept below struck through because the
mistake is the lesson.** It claimed the retail `.big` archives no longer existed on this machine.
They do: `~/Desktop/Command and Conquer Generals Zero Hour/` is a full retail install — 4.6 GB,
53 archives, 3.28 GB of `.big`. The earlier search covered `~/GeneralsX/GeneralsZH/` and a
filesystem scan that did not reach `~/Desktop`, and the negative was written up as fact.

Better than "the archives exist": **`scripts/pack-assets.sh` needs no modification.** Its expected
layout is ZH archives in `$GENERALS_DATA` with base-game archives under `$GENERALS_DATA/ZH_Generals/`,
and the install matches exactly — all 14 ZH archives, all 9 base archives, and the loose
`Data/Scripts` the skirmish AI needs, every one verified present:

```bash
GENERALS_DATA="$HOME/Desktop/Command and Conquer Generals Zero Hour/Command and Conquer Generals Zero Hour" \
  scripts/pack-assets.sh
```

So the "extract the archives back out of `assets.data` first" stage is off the critical path (it
still works as a fallback). The second blocker — C1's "boot a skirmish and *listen*" gate — is being
closed with a machine oracle rather than a human, as that same note suggested was possible.

> ~~**Blocked before step C1 can run.** The retail `.big` archives no longer exist on this machine:
> `~/GeneralsX/GeneralsZH/` contains only `Data`, and a filesystem-wide search finds no `*.big`.~~
> ~~The packed `assets.data` is the only surviving copy… an unplanned stage ahead of any
> transcoding.~~ — **retracted 2026-08-01**, see above. A filesystem search that does not cover the
> whole filesystem should be written up as "not found in X and Y", never as "does not exist".

Unchanged in shape from the earlier analysis: the bundle is uncompressed *encodings*, not features.
`.wav` 817.9 MB and `.tga` 253.3 MB are the levers; `.dds`/`.mp3` are already compressed. Measured
dead ends, **do not retry**: gzip on WAV-heavy archives is 1.12×, and compiling features out is
bounded at ~100–300 KB gzipped.

- [x] **Step C1: The decisive experiment — DONE 2026-08-01, it works.** MP3 payloads in
  `.wav`-named entries decode and play. Proven headlessly with four runs (control / experiment /
  isolation / negative control) rather than by listening: the new oracle in `web/game-html.mjs`
  publishes `window.__gxAudio`, and `web-runtime/audio-decode-test.mjs` asserts non-silent decoded
  PCM. The negative control is what makes it conclusive — corrupting the same two archives dropped
  playback from 11 sources to zero and logged `[mp3 @ …] Failed to find two consecutive MPEG audio
  frames`, i.e. the engine's **MP3 decoder** running on a `.wav`-named file. Full write-up:
  `docs/ASSET-SIZE.md`, "C1 — the decisive experiment".
- [x] **Step C2: Design fork — DECIDED BY EVIDENCE, no brainstorm needed.** The fork turned out to
  have **two opposite answers**, one per asset type, which is why it could not be settled as a
  single decision:
  - **Audio → keep the filename.** FFmpeg content-sniffs; option (1) works untouched, so no loader
    change and no `.ini` rewriting. Option (2), an extension fallback, should not be built.
  - **Textures → rename `.tga` to `.dds`.** The opposite, because textures are not sniffed.
    `DDSFileClass` already rewrites any extension to `.dds` and falls back if absent
    (`WW3D2/ddsfile.cpp:59-62`), so the renamed file is found by design.
- [x] **Step C3: Repacker built** — `scripts/shrink-assets.sh` (+ `scripts/bigtool.py`, a BIGF
  reader/writer round-trip-verified against `AudioZH.big`). Reads the read-only install, writes a
  symlink mirror with only re-encoded archives as real files, and encodes the two asset types by
  their two different rules. Measured so far: textures −81.6 MiB across the two texture archives;
  audio 6–11× per archive.
- [x] **Step C4: Gate — PASSED for audio, FAILED for textures (2026-08-04).**
  **Ship `AUDIO=1 TEXTURES=0`.** Verified: **2,100,249,356 -> 1,358,579,448 bytes (1.96 -> 1.27 GiB,
  666 MiB saved)**, and the user played **a full game** through it and judged the audio good. An
  independent headless capture logged 51,888 lines with `frame.logic`/`frame.client` spans and zero
  crash lines. Textures in that bundle are provably untouched — a manifest diff against the original
  shows every texture/model/terrain archive byte-identical in size, only the 8 audio archives
  changed.
  - **Textures FAIL and are parked with a root cause**, not a mystery:
    `D3DXLoadSurfaceFromSurface` (`CompatLib/Source/d3dx8_compat.cpp:229`) asserts on any format
    other than `A8R8G8B8`/`A1R5G5B5`/`X8R8G8B8`, so handing it a DXT surface aborts during
    `WW3D::Init`. The 183 converted textures were `.tga` — uncompressed — which is why that blit
    path worked before. Do not ship `TEXTURES=1`.
  - **Better lever identified, untested:** downscale instead of recompress. Half dimensions = 4x
    fewer pixels with **no format change**, so the blit path keeps working — and the big prize is
    the 418 MB that is *already* `.dds` (~310 MiB at half size), which loads correctly today.
    See `docs/ASSET-SIZE.md`.
  - `GX_HEAP_MB` at a phone-plausible size is still **not** re-tested.
  - Two caveats on the shipped bundle: it omits 4 `.BIK` movies (41 MiB, add `MOVIES=1`), and the
    audio is 22.05 kHz — `AUDIO_BITRATE=64k AUDIO_RATE=44100` restores the full rate for ~176 MiB.

---

## Tier D — newly unblocked by the input-wall fix — ⏸️ NOT STARTED 2026-08-01

Deliberately not begun: each task is a new capture harness, and starting one without finishing
and verifying it would have left a half-written gate behind. Nothing blocks these — the input
wall is down and `options-roundtrip-test.mjs` is the working pattern to clone. This is the
highest-value place to resume.

These are filed as "needs a human in a live tab" **only because clicks did not work**. They are now
drivable. Re-classifying them is part of the work.

- [ ] **Task D1: Save/load UI round-trip.** Drive Skirmish → save → reload page → load, with
  `clickAt()`. The storage underneath is already verified by `user-data-test.mjs`; this closes the
  UI half. Mirror `options-roundtrip-test.mjs`.
- [ ] **Task D2: Replay menu UI.** Play a short match, open the Replay menu, play it back. Same
  shape as D1.
- [ ] **Task D3: Live 3–4 player match through the lobby GUI.** The transport is proven 26/26; the
  GUI above it is unexercised. Four instances at 3.5 GB will not fit in 30 GB of RAM — run at a
  reduced `GX_HEAP_MB` (measured to boot fine at 1 GB) and drive the lobby with `clickAt()`.
- [ ] **Task D4: Re-file §1 and §3 in `OPEN-ITEMS.md`** as each closes, and delete the "synthetic
  clicks cannot activate SDL buttons" caveat wherever it still appears — it is no longer true.

---

## Explicitly NOT attempted (human or device bound)

State these in the final report rather than leaving them looking forgotten:

- **Touch feel on real hardware** — tunables came from Android/iOS devices; a browser adds latency
  and the canvas is letterboxed. `?touchdebug=1` names each recognised gesture to make reporting easy.
- **The BYO folder picker** — needs a real user gesture and a real install; File System Access
  cannot run headless. Chrome/Edge only (`showDirectoryPicker` absent in FF/Safari).
- **Pushing 66 commits** (34 game + 32 SDK) — needs your credentials. Everything above adds to that
  count; push before it grows further.
- **Reconnect under real packet loss** — clean drop/rejoin is covered; simulating lossy links needs
  network shaping this harness does not have.

---

## Self-Review

**Coverage against `OPEN-ITEMS.md`:** §1d→B1/B2 · §4d→A1/A2/A3 · §4c→A4 · §4b→C · §1 Save-Load and
Replay→D1/D2 · §3 live 3–4p→D3 · §1b lifecycle (no pause while hidden, `emscripten_proxy_async`
abort under focus churn)→**not covered**; both are ⚠️-untested rather than known-broken, and the
proxy abort is worth revisiting only once touch churn is exercised by D-tier work. §2 touch feel,
§4 folder picker, §3 lossy reconnect→explicitly not attempted, above.

**Ordering rationale:** Tier A first because it is certain and cheap, so the unpushed pile stops
growing while carrying known-latent defects. B1 before B2 because it is a hard mobile blocker with
the bisect already done. C is last of the buildable work because it is the largest and gated on an
experiment. D is opportunistic — each task is a harness clone of a gate that already passes.
