# Open items & backlog — Generals Zero Hour web port

Living inventory of everything **not done, not tested, or parked** as of 2026-07-31 (updated
after the persistence + MP-hardening session, then after the telemetry-and-verification
program — see [`RESULTS-2026-07-31-telemetry-verification-program.md`](RESULTS-2026-07-31-telemetry-verification-program.md),
which carries the evidence and the next experiment for each item added below), then after
**Tiers A and B** of [`close-the-backlog`](superpowers/plans/2026-07-31-close-the-backlog.md) —
see [`RESULTS-2026-08-01-close-the-backlog.md`](RESULTS-2026-08-01-close-the-backlog.md) for that
session's narrative — which closed §4d entirely, the §4c heavy-path gap, and both §1d input
defects. Then **Tiers C and D1** on 2026-08-04 ([`SESSION-RECORD-2026-08.md`](SESSION-RECORD-2026-08.md)):
§4b shrunk and signed off (2.10 → 1.27 GiB), §1d's remaining flake fixed, and the save/load UI
driven end to end. Ordered by tier (unknown → missing → loose ends
→ known-rough). Each item lists where it lives and how to verify. Update this file as items
close; it is the single source of truth for "what's left" — and it drifted from the tree inside
six hours the one time nobody did, so close items in the same commit that fixes them.

> **August's narrative is [`SESSION-RECORD-2026-08.md`](SESSION-RECORD-2026-08.md)** (one record,
> replacing four dated handovers): Tier C closed and accepted (2.10 → 1.27 GiB), the `clickAt` frame
> flake fixed (5/5 under GPU contention), gadget coordinates derived from the game's own `.wnd`
> layouts, **D1 passing** (the save/load UI driven end to end, proving the *restore* and not just
> that a load ran), the mobile **heap blocker disproved** (§1c — a 256 MiB heap runs the 1.27 GiB
> bundle), §3 closed (3- and 4-player matches through the lobby GUI, plus a real lossy-link defect
> fixed), §4c (CI does run on hosted runners), §6 (the "don't tell the user" text traced to the
> CLI's own file-changed reminder), the §1b lifecycle claims settled — and then **on-demand OPFS
> archive reads built and measured**
> ([`RESULTS-2026-08-05-opfs-ondemand-reads.md`](RESULTS-2026-08-05-opfs-ondemand-reads.md)).
> It also carries the **still-unbuilt D2 build sheet** (§4) and the parked texture root cause (§5).
>
> **If you are writing a harness, read [`HARNESS-TRAPS.md`](HARNESS-TRAPS.md) first.** Six oracles
> here have lied, three of them *by passing* — including two harnesses that asserted a state the
> code was never in. That file is every instance, plus the rules they produced.
>
> **Tests that need a human live in [`MANUAL-TESTS.md`](MANUAL-TESTS.md)** — nothing in it has been
> run yet. Start with the secure-context trap: a phone on `http://<LAN-IP>` can never work.

**Legend:** ❌ not built · ⏸️ parked/deprioritized · ⚠️ untested (may already work or be broken) ·
🔧 partially done · ✅ done (kept briefly for context, then removed)

---

## 0. Recently resolved (context — remove once stale)

- ✅ **Detail = High blanked the whole UI on the next boot** (found by user play-testing
  2026-07-28, root-caused and fixed the same session). Setting Detail to High in Options and
  reloading came back to an animating 3D backdrop with **no menu at all** — no buttons, no
  logo, no FPS text, not even the pillarbox frame. Root cause was in **dx8wasm**, not the game:
  `IDirect3DDevice8::GetRenderState` was a stub that always reported `0`. Generals' stencil-shadow
  pass brackets itself with `GetRenderState(D3DRS_COLORWRITEENABLE, &old)` → `Set(…, 0)` →
  `Set(…, old)` (`W3DVolumetricShadow.cpp:3499`/`3618`), so the "restore" restored **zero** and
  colour writes stayed off for the rest of the frame. The 3D scene is drawn *before* the shadow
  pass and the entire 2D UI *after* it — hence backdrop yes, UI no. Each frame recovered because
  `DX8Wrapper::Pillarbox_End()` forces `COLORWRITEENABLE = 0xF` when compositing, which is why it
  read as "UI missing" rather than "black screen". Fixed by mirroring every `SetRenderState` value
  and answering `GetRenderState` from it (dx8wasm `runtime/d3d8webgl/device.cpp`, covered by
  `runtime/test/render_state_smoke.cpp` scene 4).
  - **Only reachable via High** because that is the one preset that sets `UseShadowVolumes=Yes`
    (`GameLOD.ini`); everything else High changes vs Medium is a particle cap and tank-track
    timings. And only reachable *at all* since `Options.ini` started persisting — the game writes
    `StaticGameLOD = Low` itself, so `applyStaticLODLevel` never ran with shadows on before.
  - **Lesson: a `Get*` stub that returns a plausible-looking `0` is worse than one that fails.**
    `CreateRenderTarget` returning `D3DERR_INVALIDCALL` gets noticed; a silent `0` gets *restored*.
    `GetTextureStageState` is still such a stub — no engine caller today, but the same trap.
  - **Method note:** reproduced headlessly with no menu clicking by seeding
    `/gxuser/Options.ini` through `Module.FS` and reloading — the setting *is* the whole input to
    the boot path, so the un-clickable menu was never actually needed to test it.
  - **Follow-up audit (2026-07-29): every other lying stub in dx8wasm was hunted down and fixed**
    upstream (dx8wasm `aeddc36..`, plan in `dx8wasm/docs/superpowers/plans/2026-07-29-honest-stubs.md`).
    The rule now documented in `dx8wasm/docs/SDK_REFERENCE.md` ("Stubs fail loudly"): a `Get*` for
    tracked state answers from it; anything unimplemented returns `D3DERR_INVALIDCALL`; capability
    queries derive from the same predicate the implementation enforces. What that turned up:
    - `CheckDeviceFormat`/`CheckDeviceType`/`CheckDeviceMultiSampleType`/`CheckDepthStencilMatch`
      returned `D3D_OK` for **everything**, and `dx8caps.cpp:717/749/793` builds WW3D's entire
      supported-format table from them — so the engine believed every texture format worked and
      only found out at upload. This is the machinery behind two already-shipped bugs (blocky
      textures, A4R4G4B4 alpha loss). Now answered from the texture path's own predicate.
    - `GetAdapterIdentifier` wrote nothing, so `DX8Caps` classified the GPU as an unknown card —
      part of why GameLOD settles on `Low` and the shadow path had never run.
    - `GetTextureStageState` was the identical `→ 0` defect, one call site from being live.
    - Unhandled *stage states* were silently dropped while render states were reported, so
      `CONFORMANCE.md` could not see that gap.
    - `dx8wasm_has_cap` denied stencil, which is fully implemented — the reverse lie.
    Verified no regression on a real GPU: menu (51 FPS) and an Alpine Assault skirmish (60 FPS,
    textured terrain, full HUD) both clean after rebuilding the Release engine.

- ✅ **The telemetry drop count is now published, so "zero records of X" gates can be honest**
  (2026-07-31). `dx8wasm_tel_dropped()` used to be read in exactly one place — its own unit
  test — and never reached the NDJSON stream, so any gate asserting *zero occurrences of some
  key* could not distinguish "it never happened" from "it happened and the record documenting
  it was itself dropped by the bounded ring". `dx8wasm_tel_pump()` now emits `tel.dropped` as
  a **delta per flush**, appended in the same flush as the records it drained and suppressed
  when zero (dx8wasm `36361a1`, `943357e`). `web-runtime/replay-determinism-test.mjs` asserts
  on it for real.
  - **Read absence carefully:** no `tel.dropped` record means "no drops **or** no producer
    ran at all". Silence must be corroborated by some other record arriving in the same
    capture — which is why the gates also assert record counts and `seq` contiguity.
  - The report is emitted through the same lossy channel it monitors, so the pump does not
    advance its bookmark until the append is known to have taken a slot. The accepted cost is
    a possible **duplicate** report (over-reporting loss, the safe direction), bounded by one
    prior flush's delta.
- ✅ **Persistent user data** — saved games, replays, `options.ini` and user maps now survive a
  reload. Root cause of *three* separate-looking backlog items: `getSaveDirectory()`,
  `getReplayDir()` and `UserPreferences` all derive from `getPath_UserData()`, which on wasm fell
  into the Linux XDG branch and landed in **MEMFS — RAM**. The engine was recording replays and
  writing saves correctly the whole time, into a filesystem that evaporates on reload. Fixed with
  an **IDBFS mount at `/gxuser`** (`web/user-data.js`) plus a flush at save/replay close.
  Verified by `web-runtime/user-data-test.mjs` (write → flush → reload → read back).
- ✅ **`Module.FS` was never exported** — found by the test above. Any page-side `Module.FS` call
  aborted with `'FS' was not exported`, which had also been silently breaking the **BYO-assets
  importer** (whose entire job is `FS.writeFile`). Fixed with `-sEXPORTED_RUNTIME_METHODS=FS`.
- ✅ **Phantom peers in multiplayer** — a player who closed their tab was never removed from the
  mesh, which stalls a lockstep match for everyone still playing. Invisible at 2 players, which is
  why "only 2p verified" hid it. Cause: an ICE-`disconnected` connection leaves its DataChannel
  `readyState === 'open'`, so the recovery check `_waitOpen` saw a stale `_open === true` and
  declared a dead peer recovered — after keepalive had already been stopped. Fixed with
  `GxRtcPeer.verifyAlive()` (real keepalive round-trip + restart liveness checking).
- ✅ **Menu dead ends hidden** — Online (GameSpy, dead since 2014) and WorldBuilder (`.exe` spawn)
  are hidden and their handlers swallow clicks. LAN ("Network") is untouched.
- ✅ **Audio** — confirmed working live (user, 2026-07-25). Active backend = **OpenAL + FFmpeg
  built-from-source** (`SDL3GameEngine::createAudioManager`, `SAGE_USE_OPENAL`; commit `bc71f769f`).
  The `MiniAudioManager.cpp:337` "FFmpeg decode deferred" comment is a **dormant unused backend** —
  not the compiled path. Do not re-investigate.
- ✅ Cursors (`.ico` decoder + authentic art), fonts (bilinear), map cache/backdrop (archive
  precedence). See `CURSORS-AND-FONTS-wasm.md`, `ARCHIVE-PRECEDENCE-wasm.md`.

---

## 0b. Frame cost: where the other 97% goes — **CLOSED 2026-08-07** ✅

> **Resolved.** `Unlock` now honours the locked range (`dx8wasm` `a17be3e`):
> `gl.buf_upload_ms` **22.75 → 0.375 ms** on ANGLE/OpenGL (−98.4%) and **5.25 → 0.379 ms** on
> ANGLE/Vulkan (−92.8%); bytes/frame 49.8 MB → 2.0 MB; menu FPS 37 → 58 on the slow backend.
> Measured *before* it was acted on, against a decision rule fixed in advance — see
> [RESULTS-2026-08-07-buffer-upload-ranges.md](RESULTS-2026-08-07-buffer-upload-ranges.md).
> `gl.buf_waste_ratio` now sits at 1.0 in every capture and is a standing regression detector.
>
> **Still open from this section:** no frame-matched pixel proof covers the new sub-range path (the
> pixel smokes lock whole buffers; the shell map animates so no two in-game captures share a
> camera), and `gl.draw_ms` roughly doubled on both backends for reasons not yet measured. Both are
> recorded in the results doc.

### Original entry (2026-08-06), kept as the record of what was believed


Chrome's ANGLE backend is worth **2.3×** on this port (30 → 71 FPS; `--use-angle=vulkan`), and the
game now detects and warns about the slow one (`web/gl-backend.js`). Full measurement, and the eight
hypotheses it eliminated: [RESULTS-2026-08-06-angle-backend.md](RESULTS-2026-08-06-angle-backend.md).

**What is still open is where the frame actually goes.** Instrumenting the device layer
(`dx8wasm` `c1611d6`) accounted for only ~1.0 ms of a 37 ms frame:

| per frame | ANGLE=opengl | ANGLE=vulkan |
|---|---|---|
| `frame.client` | 37.41 ms | 13.54 ms |
| `gl.draw_ms` | 0.79 | 0.75 |
| `gl.draws` | 264 | 275 |
| `gl.present_ms` | 0.21 (p50 0.01) | 0.16 (p50 0.01) |
| `gl.state_calls` | 748 | 794 |
| `frame.logic` | 0.56 | 0.60 |

Draw calls, the swap and the call *counts* are near-identical between a 27 FPS run and a 74 FPS run,
so the ~24 ms that is backend-sensitive is **cost per call in paths that are counted but not timed**:
the ~750 state changes (`SetRenderState`/`SetTexture`/`SetTextureStageState`/`SetTransform`) plus
texture and buffer uploads.

**ANSWERED 2026-08-07** (`dx8wasm` `17c30fd`). It is **buffer uploads**, and the frame now accounts
for itself:

| per frame | ANGLE=opengl | ANGLE=vulkan |
|---|---|---|
| `frame.client` | 31.51 ms | 11.23 ms |
| **`gl.buf_upload_ms`** | **27.71 (87.9%)** | **7.87 (70.1%)** |
| `gl.tex_upload_ms` | 1.10 | 0.55 |
| `gl.draw_ms` | 0.60 | 0.70 |
| `gl.state_ms` | 0.08 (0.3%) | 0.11 |
| `gl.present_ms` | 0.37 | 0.37 |
| buffer uploads/frame | 60.1 | 60.1 |
| **per buffer upload** | **461 µs** | **131 µs** |

Identical count, 3.5× the cost, and the upload delta *is* the frame delta. The state calls were the
standing hypothesis and are **0.3%** — wrong for the third time, which is why it was measured.

`GLBuffer::Unlock()` calls `glBufferData(target, cpu.size(), cpu.data(), GL_STATIC_DRAW)` — the whole
staging vector, every Unlock, 60× a frame, with a STATIC hint on something rewritten every frame. At
461 µs that is a **pipeline stall**, not transfer: the driver waits for the GPU to finish reading the
buffer before overwriting it. `Lock(off, size)` already knows the changed range and the code discards
it.

- [x] ~~usage hint~~ — **done** (`dx8wasm` `7755c29`): promote to `GL_DYNAMIC_DRAW` after the first
      upload. **1.5× on ANGLE/Vulkan** (11.23 → 7.70 ms, 89 → 130 fps); nothing on NVIDIA GL, which
      ignores the hint.
- [x] ~~orphan-then-write~~ — **tried, reverted, worse** (726 µs vs 462 on GL; 31.8 → 20.5 fps).
- [ ] **Honour the locked range** — `Lock(off, size)` receives it and `Unlock` discards it, uploading
      the whole staging vector every time. Correct per the D3D8 contract, but a genuine behaviour
      change rather than a hint, so run dx8wasm's pixel smokes against it.
- [ ] **NVIDIA GL's 460 µs stall is still unexplained.** It ignores the usage hint and got worse with
      orphaning, so it is not memory placement and not the discard signal. Each changes buffer semantics enough to want its own change
      with dx8wasm's pixel smokes run against it. **This is worth more than the browser flag:**
      `--use-angle=vulkan` rescues NVIDIA only, this is the cost every vendor pays — including the
      Mesa machines that were already "fast".
- [x] ~~Time the state-change and upload paths~~ — done, see above.
- [ ] **Why 67 buffer uploads per frame at all?** Nobody has looked at *what* the engine re-locks.
      If some of those are static geometry being needlessly respecified, removing them is free and
      helps every backend. Instrument by call site (`gl.uploads` is currently one number).
- [ ] **NVIDIA's OpenGL driver stalls ~460 µs per buffer upload and it is unexplained.** It ignores
      the `GL_DYNAMIC_DRAW` hint *and* got **worse** with textbook orphaning (726 µs), so it is
      neither memory placement nor the discard signal. Only affects players who never set
      `--use-angle=vulkan`, which `web/gl-backend.js` now warns about — so this is low priority
      unless the hint proves ineffective in the wild.
- [ ] **~1.7 ms per frame is unattributed**, and it is *stable across backends*, so it is probably
      game-side CPU (W3D scene walk / culling) rather than anything in the graphics layer. Would need
      a span inside `TheGameClient->UPDATE()` above the D3D8 boundary to confirm.
- [ ] **Still do NOT start batching or a WebGPU backend.** Both are falsified for this workload:
      draws are 1.9% of the frame (`AB-05`), and the cost is a per-upload stall that neither
      addresses. `dx8wasm`'s ROADMAP Phase 5 carries the same precondition.

## 0c. `CI_HEAVY=1` — **completed end to end for the first time** ✅ (2026-08-07)

**`ALL GREEN`, 381 checks, every gate** — on an RTX 4080 + i9-14900K with the full 22-archive
1.92 GB bundle and the retail folder. It had never run to completion before.

| | |
|---|---|
| `replay-determinism` | **0 mismatches over 3798 logic frames**, 7 real CRC comparisons, contiguous seq, no `tel.dropped` |
| `audio-decode` | **ran rather than skipping** — `maxRms=0.41851`, 63 of 64 sources non-silent |
| `opfs-archive` | 0 failures, with the repaired Pss oracle (`GT-07`) |
| `mp-lobby-n`, `lifecycle`, `user-data` | first execution since their paths were fixed (`HP-05`) |

**It took five attempts, and three of the four blockers were introduced this session** — an overlay
covering ACCEPT (`GT-05`), a telemetry flood (`AB-09`), and a rendering change committed without
running the rendering tests (`GT-08`). Only the check-box regression pre-dated it. Two *original*
blockers had already been cleared before anyone tried: the `curl` squatter guard, and 15 harnesses
that could not start on any machine but one (`HP-05`) — neither of which running it would have found,
because the first failure masks the second.

Remaining items below are what the completed run leaves open, not what blocks it.

- [x] ~~**QUARANTINED 2026-08-07 — `options-roundtrip-test`'s check-box assertion is a
      REGRESSION.**~~ — **UN-QUARANTINED 2026-08-08.** The assertion passed **4/4 consecutive
      runs** (one unflagged, three with `GX_REQUIRE_CHECKBOX=1` — the quarantine's own restore
      condition), so per its instruction the block deleted itself and the assertion is
      unconditional again. **The 08-07 failure's root cause was never established** — the defect
      stopped reproducing before it could be bisected. On record: the failures happened
      mid-CI_HEAVY under GPU contention with an unrecorded Chrome version; the same day boundary
      saw the uncapped-fps shift (88 → ~200,
      [RESULTS-2026-08-08-gpu-frame-time.md](RESULTS-2026-08-08-gpu-frame-time.md)); Chrome is
      151.0.7922.75 today. Both anomalies point at the browser changing underneath the project,
      neither is proven (`IM-19`). If it fails again, the assertion message says to record
      `google-chrome --version` first. The `TOGGLE_VIA` A/B rig remains in the gate.
- [x] ~~Nine gates after it have never executed~~ — **all pass**.
- [x] ~~Six harnesses unproven~~ — `mp-lobby-n` and `replay-determinism-test` now pass in CI. The
      other four (`mp-2p`, `mp-nav`, `scratch-capture`, `video-test`) are ungated by decision and
      tracked in §0e; they still have never run.
- [x] ~~**`replay-determinism-test.mjs:85` imports from OUTSIDE the repo**~~ — **RESOLVED
      2026-08-09, and the framing changed.** The sibling layout is this repo's *standing
      contract*, not an accident: `scripts/build-engine.sh` passes
      `-DDX8WASM_DIR="$PWD/../dx8wasm"`, so the engine cannot build without the sibling either.
      Vendoring the reducer was rejected (it is coupled to the telemetry format dx8wasm emits and
      a copy would silently diverge). What was actually wrong was the **failure mode**: a bare
      static import dies with an ESM stack trace that reads like a bug in the test. It is now a
      preflight (`HP-09` style) that fails in under a second with the layout contract and the
      copy-paste clone command, verified in both directions: sibling moved aside → exit 2 with
      the message; present → loads and proceeds.

## 0e. Verification gaps found by auditing this session ⚠️ (2026-08-07)

> **Ordered plan for picking this up:**
> [`NEXT-SESSION-2026-08-07.md`](NEXT-SESSION-2026-08-07.md). This file stays the authority on
> *what* is open; that one says *in what order* and why.

- [x] ~~`pack-assets.sh` was missing `Data/WaterPlane`~~ — **fixed 2026-08-07**. Audited by indexing
      all 25375 archive entries: all 127 loose files under `Data/` are disk-only, none duplicated in
      an archive. Full table in [`ASSET-COMPLETENESS.md`](ASSET-COMPLETENESS.md). The packed path was
      missing water textures while BYO had them — the cursors defect in mirror image, found only
      because someone asked "is anything else missed, like the cursors were?".

- [x] ~~**Port the dependency preflight to `dx8wasm/scripts/ci.sh`**~~ (`HP-09`) — **done
      2026-08-07** (`dx8wasm` `ba57dce`). Verified in both directions: with
      `node_modules/playwright` moved aside the run stops at the new gate with the install command,
      and with it present the full run is ALL GREEN. The failure it prevents was confirmed exactly
      as predicted — `npm test` runs `gaxd.test.mjs` first, which imports only node built-ins and so
      *passes* with nothing installed, surfacing the error one file later at
      `loader.browser.test.mjs`.
- [x] ~~**Three harnesses have still never run at all**~~ — **run 2026-08-07, and the framing was
      wrong.** `mp-2p`, `mp-nav` and `video-test` have **zero assertions** and unconditional
      `process.exit(0)`: they are **viewers, not tests**, so "run them to see if they are red" was
      never possible and gating them would only have made them permanently green (`GT-20`). All
      three now carry a header saying so.
      - `video-test`: captured the **menu**, zero video/FFmpeg lines — confirms §2 "cinematics do
        not reach the player" (`GT-22`).
      - `mp-2p`: **stops at the ONLINE/NETWORK submenu**, never reaches the LAN lobby, and names its
        screenshots for stages that never happened; documented healthy signature `sentDst` on 8086
        and 8088 came back **empty** (`GT-21`). **Not evidence multiplayer is broken** —
        `mp-lobby-n.mjs` asserts that chain and is gated under `CI_HEAVY`.
      - `mp-nav`: reports the MP overlay and gxNet objects exist, then stops. That is all it claims.
- [x] ~~**Decide what to do with the three viewers**~~ — **DECIDED 2026-08-08: `mp-2p` deleted,
      the other two stay.** The deciding fact: `mp-lobby-n` already screenshots every stage it
      *asserts* (i0-hosted, i*-joined, i0-lobby-full), so `mp-2p` had no unique capability — even
      renamed, it would be a worse screenshot tool than the gated harness. `MULTIPLAYER.md` no
      longer cites it as the verifier. `video-test` stays (it documents the real ungated
      cinematics defect, `GT-22`) and `mp-nav` stays (trivial, honestly labelled).
- [x] ~~`scratch-capture`'s own defects~~ — **FIXED 2026-08-07** (`HP-10`, `HP-11`, and two more
      found while fixing them). It now preflights the build directory and names `GX_BUILD_DIR` with a
      copy-paste command listing the trees that *do* exist; polls for server readiness instead of
      sleeping 1.5 s, and fails honestly when the port is held by something else; writes
      `<OUT>.log` and `<OUT>.otel.ndjson` beside the screenshot instead of a hardcoded
      `/tmp/gx-console.log`; reports how many lines the stdout tail is withholding; and no longer
      swallows browser-launch errors (`HP-03`, still present in the file that recorded it).
      - **`HP-13`**: the readiness check was written from `ci.sh`'s comment and **omitted the 200 ms
        that makes it work**, so it passed the exact squatter case it was written for. Found by
        running it against a real squatter, not by reading it.
      - **`HP-14`**: the "interesting tail" filter matches `gl`, so every `gl.*` gauge matched — the
        tail was **3 diagnostic lines out of 2714**, all pushed past the cut and invisible in every
        run this harness ever had.
      *Original entry:* ~~never run~~ — **run 2026-08-07, and it works** — but **only with
      `GX_BUILD_DIR` set**. Its usage comment says `node scratch-capture.mjs`; with the default it
      dies `build not found`, because `serve-game.mjs` defaults to `build/wasm-engine` while the
      Release tree is `build/wasm-engine-release`. It also writes its full console log to a
      hardcoded `/tmp/gx-console.log` while stdout carries only the last 40 "interesting" lines,
      which silently truncates any telemetry analysis done from stdout. It was the measurement rig
      for the whole buffer investigation.
- [x] ~~**No gated test covers the sub-range upload path**~~ — **closed 2026-08-07** (`dx8wasm`
      `90a1e6f`). `runtime/test/buffer_range_smoke.cpp` drives a non-zero-offset partial lock and
      asserts both halves of the result; **mutation-tested** by replacing `up_off` with `0`, which
      fails it (`GT-13`). Gated via `phase2.gpu.test.mjs` in `dx8wasm/scripts/ci.sh`.
- [x] ~~**Still no frame-matched *in-game* pixel proof**~~ — **PROVEN 2026-08-07**. `-noshellmap`
      makes the menu static; two runs of the same build then differ in 297 of 912640 pixels, all in
      the FPS-counter/clock strip, which `web-runtime/pixel-proof.mjs` masks. **Baseline vs fixed
      builds render pixel-identically**, and the two builds are provably different — waste ratio
      **128.16 vs 1.00**, `buf_upload_ms` 0.761 vs 0.133 (`GT-16`…`GT-18`). Coverage verified from
      the same run: 49.4 uploads/frame with `gl.buf_whole_locks` = 0, so *every* upload took the
      partial-range path.
      **Limit:** the before/after comparison is a **manual** procedure — a reference PNG is EA
      artwork and can never be committed. CI_HEAVY gates the *preconditions* (determinism +
      coverage), which is what makes the manual run trustworthy (`GT-19`).
- [x] ~~**~45% of the frame is unaccounted for**~~ — **instrumented and answered 2026-08-07**
      (engine `0bc86c21a`). Eleven per-second phase gauges around `GameClient::update()`; **99.7%
      accounted, residual +0.3%**. It was never spread across the client frame: **`TheDisplay->DRAW()`
      is 96.6% of `frame.client`** and everything else sums to under 3.4%. Inside that phase, GL calls
      are 2.27 ms and **non-GL scene work is 2.42 ms** (`AB-20`, `AB-21`).
      [RESULTS-2026-08-07-client-frame-phases.md](RESULTS-2026-08-07-client-frame-phases.md).
- [x] ~~**The 60 fps cap is unconfirmed**~~ — **measured 2026-08-07**. Removing the browser's cap
      gives **88 fps median**, so the limit is the browser's **rAF cadence**, not the engine's
      `FramePacer`. Both predicted exactly 60, which is why reading the code could not settle it
      (`AB-23`). The absolute 60 still belongs to this headless environment's refresh cadence.
- [ ] **DEMOTED — the 2.42 ms of scene work inside `TheDisplay->DRAW()` has no breakdown**
      (2026-08-07). Was the top performance item; **now marked do-not-start**. Even uncapped, engine
      work is 33.5% of the frame, so this is worth **0% at 60 Hz** and **~21% as an absolute ceiling**
      uncapped (`AB-24`, `IM-16`). **Re-validated under a 400-unit battle** — fps never below 57,
      peak `frame.client` 3.766 ms of a 16.67 ms budget — so the demotion is not a menu artifact
      (`AB-28`). Revisit only for a specific weaker target — mobile, integrated GPU, high-refresh
      display — and bound the payoff first.
- [x] ~~**What is the 7.56 ms outside the engine? The only performance question left**~~ —
      **CLOSED 2026-08-08, by falsifying its premise.** The GPU timer instrument was built
      (`gl.gpu_ms` via `EXT_disjoint_timer_query_webgl2`, probed available+functional first,
      `dx8wasm` `728ee05`) and its first captures showed the 7.56 ms does not exist on this rig:
      **uncapped runs at 199–202 fps, not 88** — the out-of-engine gap is ~1.7 ms, engine CPU is
      **67%** of the uncapped frame (the inverse of `AB-24`'s 33.5%), and the port is **not
      GPU-bound** (GPU execution 2.0 ms of a 5.0 ms frame at 21–46% utilization). The capped run's
      8.67 ms of GPU time vs 2.02 uncapped is idle-clock inflation (`AB-32`) and resolves the P8
      tension in the other direction. Yesterday's 88 fps does not reproduce and its rig was never
      recorded; Chrome updated to 151.0.7922.75 in between — correlation, not proven cause
      (`IM-19`). [RESULTS-2026-08-08-gpu-frame-time.md](RESULTS-2026-08-08-gpu-frame-time.md).
- [x] ~~**No gated test covers the buffer-upload *instrument***~~ — **CLOSED 2026-08-08**
      (`dx8wasm` `ebbeb69`). `runtime/test/buffer_gauge_smoke.cpp` drains a real once-per-second
      emission in-process and asserts two exact values: a correct whole+sub-range window reads
      `gl.buf_waste_ratio` exactly **1.0**, and a fresh buffer whose *first* lock is a sub-range
      reads exactly **2.0** — pinned by the first-upload-is-whole-buffer correctness rule
      (`AB-13`), so the "gauge can report waste" half cannot rot into vacuity. **Mutation-tested**
      (`GT-13`): forcing whole-buffer respecification fails it at exactly 4/3 while
      `buffer_range_smoke` stays green — pixel-identical output is why the pixel smoke could never
      gate this. Gated via `phase2.gpu.test.mjs` in `dx8wasm/scripts/ci.sh`.
- [ ] **Nothing was verified by a human.** Everything green tonight is machine-verified. Still
      unanswered: T7's judgment questions (does the wizard read as trustworthy?), audio, a real
      second player for multiplayer, and whether the game *feels* right at the new frame rate.
- [x] ~~SDK rendering tests after the buffer change~~ — **done**: `dx8wasm/scripts/ci.sh` ALL GREEN,
      24 pixel smokes + determinism stable across 3 runs (`70f71745`). Ran only *after* committing,
      which is `GT-08`.

## 0f. The game's own icon as the page favicon ✅ (2026-08-07)

**Done.** `engine/GeneralsX/GeneralsMD/Code/Main/Generals.ico` — 9 images at 16/32/48 px, 21630 bytes
— now ships as `favicon.ico` in both builds and is linked from the page. Verified in a real browser:
`status 200, image/vnd.microsoft.icon, 21630 bytes`.

**The licensing question turned out to be the opposite of what I assumed.** I had filed this as
blocked because the artwork is EA's. It is not blocked: **EA open-sourced Generals and Zero Hour
under GPL v3 in 2025**, that release *is* the engine submodule, and this project is `GPL-3.0-only`.
So the icon was already in the tree, correctly licensed, needing no download and no import path.

The rule that does still hold is narrower than "EA artwork is restricted": the **retail install** is
read-only source data and is never redistributed; the **source tree EA published under GPL** ships
with us. Those are two different things and conflating them cost a wrong answer.

- Gated in `byo-packaging-test.mjs` — present in the build, linked from `index.html`, byte-identical
  to the engine icon, and a real `.ico` header. Sabotage-verified.
- Both paths wired (`GT-03`): `build-static.mjs` copies it, `serve-game.mjs` serves `/favicon.ico`
  from the engine tree. Browsers request that path unprompted, so the bundled build also stops
  logging a 404 every session.
- EA's additional term — *"modified versions must be marked as such"* — means: if the icon is ever
  rescaled or recoloured, say so. Shipping it unmodified needs nothing.

- [x] ~~web manifest + installable PWA icon~~ — **done 2026-08-07.** `web/manifest.webmanifest`
      plus `engine/GeneralsX/flatpak/generalsx-zh_icon_512.png` as `icon-512.png`; `display:
      fullscreen`, `orientation: landscape`.
      **Every URL in it is relative**, which is the load-bearing part: one file serves both builds,
      and `start_url` was verified to resolve to `/GeneralsMD/` in the BYO build and `/` in the
      bundled one. An absolute `"start_url": "/"` would install an app that opens the wrong page for
      BYO — that is what the gate asserts.
      The app is named **GeneralsX**, deliberately: it uses GeneralsX's art, and EA's licence term
      asks that modified versions not be identified as the original program. The gate asserts the
      name too, so branding drift is a test failure rather than a licence question later.

## 0i. Performance regression gate — **the waste ratio is now gated** ✅, a time bound is not ⚠️ (2026-08-07)

Full gap inventory: [VERIFICATION-GAPS-2026-08-07.md](VERIFICATION-GAPS-2026-08-07.md).

Verified by search across `scripts/ci.sh` and every `web-runtime/*.mjs`: **`frame.client` is
referenced only for presence and count, never magnitude, and `gl.buf_waste_ratio` is asserted
nowhere.** A change could take the frame from 5.4 ms back to 25 ms and every gate stays green.

This also **retracts a claim made earlier the same day**: `gl.buf_waste_ratio` sitting at 1.0 was
written up as "a permanent regression detector … in every ordinary capture". It detects nothing,
because nothing reads it (`GT-23`).

- [x] ~~**Assert `gl.buf_waste_ratio` ≈ 1.0** in a CI_HEAVY capture~~ — **DONE 2026-08-07**.
      `web-runtime/perf-guard.mjs`, gated in `scripts/ci.sh` under `CI_HEAVY`, riding the pixel-proof
      capture rather than paying for its own. Threshold 1.5; fixed reads **1.004**, whole-buffer
      respecification reads **128.16**. **Verified against a real pre-fix build**, not a synthetic
      one, and it checks coverage first so a capture that drives no uploads fails instead of passing
      vacuously (`GT-24`). Also watches `buf_lock_oob` and `buf_unlock_unmatched`, either of which
      would silently corrupt the ratio and make the gate a liar.
- [x] ~~**Assert an upper bound on `gl.buf_upload_ms` or `frame.client`.**~~ — **DONE 2026-08-09.**
      `perf-guard.mjs` now bounds `frame.client`'s steady-state mean at 8 ms (measured basis:
      1.38 ms on this rig's `-noshellmap` capture — ~5.8× headroom, catches 10×). Parses the SPAN
      shape explicitly (`AB-17`), skips the 200 boot spans, bounds the mean never the max, and
      fails on span *absence* rather than sailing through on mean(0). **Verified in all three
      directions** (`GT-12`): real capture passes, ×10-inflated spans fail with the diagnostic,
      stripped spans fail on coverage. Deliberately NOT bounded: `gl.gpu_ms` — idle-P-state
      inflation makes any meaningful bound flake on power policy (`AB-32`). Also stated in the
      guard: the pre-fix *buffer* regression only costs ~0.6 ms on this light scene, so the waste
      ratio stays the guard for that; this bound exists for every OTHER way the frame decays.
- [x] ~~Obstacle, stated~~ — unchanged and accepted: the bound runs only under `CI_HEAVY` on known
      local hardware, which is also what makes a wall-clock threshold safe to carry (`GT-24`).

## 0j. The client-phase instrument is resolution-limited ⚠️ (2026-08-07)

`performance.now()` in the game's context ticks at **5 µs** (measured — `crossOriginIsolated` is
true, so the coarse 100 µs clamp does not apply). Five of the eleven client phases report
**0.001–0.003 ms, below a single tick**: `shell`, `strings`, `terrain`, `video`, `display_update`.

- [x] ~~Are the small phases real?~~ — **no, they are bounds.** Each is ≲5 µs/frame. That is still
      enough to conclude they do not matter, but **the printed values are not data** and must not be
      quoted as such (`IM-18`).
- [x] ~~Is the +0.3% residual real?~~ — **no.** Two clock reads per phase across ten phases allow
      ±50 µs of quantization against a +15 µs residual, so it is indistinguishable from zero. The
      accounting is *better* than "99.7%" implied, for a different reason than that number gave.
- [ ] If a future breakdown needs sub-5 µs phases, it needs a different technique — accumulate across
      frames before dividing, rather than timing each occurrence.

## 0h. The slowest player sets everyone's simulation rate — read from source, never measured ⚠️ (2026-08-07)

In a network game the common logic rate is `ConnectionManager::getMinimumFps()` — **the minimum
across all connected slots** — clamped to `[MIN_LOGIC_FRAMES, m_framesPerSecondLimit]` and broadcast
via `processRunAheadCommand`. A comment at the call site notes the average is fed by the **display**
frame rate, not the logic rate. Full mechanism, with the other three brakes (lockstep barrier,
run-ahead window, adaptive self-slowdown): [MULTIPLAYER.md](MULTIPLAYER.md).

**Consequence, if the code does what it says:** one player's rendering performance degrades
*everyone's* simulation. Before the 2026-08-07 buffer fix a client on Chrome's default ANGLE/OpenGL
rendered at **33.8 fps** and would have dragged the whole match toward ~34 for every player; after it,
59.3 puts the negotiation at the 60 clamp. That makes the buffer fix a multiplayer fix, and it means
the ANGLE-backend banner was never only about the person reading it (`AB-27`).

- [x] ~~**Nothing here has been measured.**~~ — **MEASURED 2026-08-08: coupling CONFIRMED, ~1:1.**
      `mp-lobby-n.mjs` grew an opt-in measurement mode (`THROTTLE=<rate>` CPU-throttles the last
      instance via CDP mid-match), decision rule fixed before the first number. At `THROTTLE=50`:
      the throttled instance fell 30.3 → 15.3 logic fps (−49%) and the **un-throttled** peer fell
      30.3 → 15.9 (−48%) — the match converges on the slowest player's rate, so
      `getMinimumFps()` is live and `AB-27` upgrades from read-from-source to measured.
      Two method notes: `THROTTLE=8` produced a 0% drop on the *throttled* instance itself — the
      instrument-validity gate (throttled must drop ≥25% or the run says nothing) correctly
      refused to interpret it; a throttle below the logic tick's budget never bites, which is why
      `lifecycle-test` had needed 50×. And this is headless SwiftShader on one machine — the
      mechanism is proven; absolute rates on real hardware may differ.
- [ ] **A real-network variant still needs two machines** — see
      [MANUAL-TESTS.md](MANUAL-TESTS.md). The coupling mechanism itself no longer depends on it.

## 0g. `web/gl-backend.js` told players something false — **FIXED**, one check still open ✅⚠️ (2026-08-07)

The in-game banner **said** Chrome on OpenGL "costs about **2× the frame rate**" and tells the player to
switch to Vulkan; it no longer quantifies the difference at all, and `gl-backend-test.mjs` asserts the
claim cannot return. That was true when it was written. After `Unlock` learned to honour the locked
range, `frame.client` is **5.43 ms on OpenGL vs 5.74 ms on Vulkan — a 1.06× gap**, because the
backend-sensitive cost *was* the whole-buffer respecification (`AB-16`).

- [x] ~~**Reword the banner**~~ — **done 2026-08-07**. The multiplier is gone entirely; the copy now
      names the backend in use and says trying Vulkan is cheap, which stays true regardless of the
      number. **`gl-backend-test.mjs` now asserts no performance multiplier can come back** — and
      that guard was itself verified against the historical `2×` string, because the first version of
      it matched `2x` and *missed* `2×` (`GT-15`).
- [ ] **Re-measure on a second GPU vendor.** Still open, and the reason the banner was softened
      rather than deleted. An integrated AMD/Mesa machine beat the 4080 on the OpenGL path, so the
      vendor rule (`r.slow`) may still be right for reasons this session did not test. **Needs
      hardware this session did not have.**
      ~~and in a live skirmish~~ — **the skirmish half is done**: measured under `-stress` with 400
      units in combat, the port stays at the 60 cap using 23% of its frame budget (`AB-28`), so the
      menu-only caveat no longer applies to the frame numbers. The *backend convergence* specifically
      was still only measured on the menu, on NVIDIA.

`AB-16` is the general lesson: **a conclusion can expire when its cause is fixed**, and this one had
been shipped to players as an instruction. Findings that become UI need an owner and a re-check.

## 0d. Platform coverage — claimed, not measured ⚠️ (2026-08-07)

[RESULTS-2026-08-07-frame-cost-and-platforms.md](RESULTS-2026-08-07-frame-cost-and-platforms.md)
predicts Windows is unaffected by the ANGLE finding (it defaults to **Direct3D 11** there, not
OpenGL) and that Android needs the *buffer* work more than desktop does. Both are reasoned from
ANGLE's documented per-platform defaults. **Neither has been run.**

- [ ] **One capture on Windows** — read `window.__gxGL` and `frame.client`. If ANGLE reports `d3d`
      and the frame is healthy, the prediction holds and can stop being hedged.
- [ ] **One capture on Android** — `adb reverse` recipe is in [MANUAL-TESTS.md](MANUAL-TESTS.md).
      Expect the buffer uploads to dominate harder: tile-based GPUs interact badly with mid-frame
      respecification, and bandwidth is shared with the CPU.
- [ ] **Neither claim should be repeated as fact until then.** This session spent four hours on a
      mechanism that explained every symptom and was false (`AB-05`).

## 0k. Render resolution follows the viewport — windowed AND fullscreen — **FIXED 2026-08-28** ✅

**What the player gets:** resize the Chrome window, enter or leave fullscreen (⛶, F11), drag the
window to another screen — the engine re-renders at the new size (width clamped to the engine's own
4:3..16:9 band, floor 1024×768; the page CSS-letterboxes whatever results), the menus re-lay out,
and a running match keeps running with its HUD rebuilt in place. One rebuild per settled gesture.
The previous contract — backing fixed at boot, windowed resize = CSS scaling only — was rejected by
the user ("resizing the chrome window doesn't adjust the resolution"), so windowed resizes now
re-resolve too.

**History** (three passes, full record in
[`RESULTS-2026-08-28-fullscreen-native-resolution-findings.md`](RESULTS-2026-08-28-fullscreen-native-resolution-findings.md),
outcome appended there): pass 1 dropped `SDL_WINDOW_RESIZABLE` (SDL rewrote the canvas behind the
engine's back on every resize); pass 2 added the queue-then-apply bridge (`game-keys.js` →
`gx_request_render_resolution` → `gx_apply_pending_render_resolution` on the engine thread, because
touching GL from a DOM handler aborts under `-sPROXY_TO_PTHREAD`); pass 3 copied the Options menu's
post-`setDisplayMode` sequence and shipped a regression: on the user's ultrawide the game "reset like
going from fullscreen to window".

**Root causes of the regression — each reproduced headlessly before being fixed:**
1. **`Shell::recreateWindowLayouts()` re-runs every stacked screen's init callback.** The shell stack
   is deliberately KEPT during a match (`Shell::hideShell`'s own comment), so mid-match this re-runs
   `MainMenuInit` → `TheShell->showShellMap(TRUE)` → "we're in some other kind of game, clear it
   out" → `TheGameLogic->exitGame()` + `MSG_NEW_GAME(GAME_SHELL)`: the match is torn down and the
   shell map loads. That is the reset. The stock engine never runs this sequence in a match — the
   Options menu's resolution combo is disabled there (`comboBoxResolution->winEnable(FALSE)`).
2. **`recreateControlBar()` without the match-start setup** (`setControlBarSchemeByPlayer`,
   `initSpecialPowershortcutBar`, `ShowControlBar`) leaves the HUD frame gone and its gadgets
   scattered over the terrain (screenshot-reproduced on a `-file` skirmish).
3. **`recreateControlBar()` leaks the old bar.** It looks it up under the id `"ControlBar.wnd"`, a
   name no window in that layout carries (the one root is `ControlBar.wnd:ControlBarParent`), so its
   `deleteInstance()` gets a null. Hidden in the shell, so the Options path never noticed; visible
   mid-match — `HideControlBar()` then finds only the NEW root by name — the player gets two HUDs.
4. **No debounce.** A fullscreen transition emits `fullscreenchange` AND `resize`: 2 shell rebuilds
   measured for one ⛶ press; a window drag would run one per mouse move.
5. **A rebuild while a menu transition is mid-flight kills the menu.** `TheTransitionHandler` binds
   window POINTERS when a group fires (`TransitionWindow::init`), `isFinished()` only asks the
   current group, and `setGroup()` queues behind it. Any mouse move starts the menu's reveal group;
   a rebuild inside it destroys the windows the group holds, the group never finishes, and the fresh
   menu's own logo-fade waits in the pending slot forever — shell map visible, menu gone, no crash.
   The Options path only ever rebuilds from an idle menu, which is why it never saw this. Found by
   the new gate's **screenshot**, while every geometry and counter check was green.

**A premise corrected along the way:** pass 2's "SDL auto-fills the canvas on any resize once its
fullscreen flag is set" is false for the ⛶ path. `Emscripten_HandleFullscreenChangeGlobal` matches
the fullscreen element's *id* against its canvas id; ⛶ fullscreens `<html>`, so SDL's flag never
flips. Measured 2026-08-28 with the bridge neutralised: ⛶ + resize → backing untouched; canvas-element
fullscreen (what `canvas-resize-test.mjs` faked) → filled. The bridge is the only thing that touches
the backing in the live flow, which is what made the fix below tractable.

**Fix.** Engine (`W3DDisplay.cpp`, `gx_apply_pending_render_resolution`): `setDisplayMode` +
global/header/mouse updates always; then by context. **Shell** (no game, or the shell-map game): the
Options-menu sequence, but only once `TheShell->isAnimFinished()` — otherwise deferred per frame,
with a ~3 s cap that resets `TheTransitionHandler` and proceeds. **Match**: the HUD is rebuilt the
way `GameLogic::startNewGame` sets it up (stale `ControlBarParent` and shortcut-bar layout destroyed
first, scheme + shortcut bar + `ShowControlBar`, money label re-seeded because `InGameUI` only
refreshes it on change), the cached Options popup is dropped (and reopened if it was showing), the
camera is left alone, and the shell rebuild is deferred until the shell game is back — its screens
are hidden meanwhile. Page (`web/game-keys.js`): one trailing-edge 250 ms debounce feeding both
`fullscreenchange` and `resize`, and `resize` is no longer gated on fullscreen.

**Gate:** `web-runtime/resize-resolution-test.mjs` (heavy path; Release build; a menu page and a
`-file` skirmish page). Oracles: backing geometry after each change (band clamp, floor); the engine's
`Shell::doPush('Menus/MainMenu.wnd')` stderr count — exactly 1 per settled gesture at the menu
(debounce, incl. a 5-event burst and ⛶+resize), exactly 0 mid-match; `logic.frame` monotonic; a
**menu-visibility pixel oracle** (the flat dark interior of `MainMenu.wnd:ButtonSinglePlayer`,
positioned via `scripts/wnd-coords.mjs`, calibrated on the boot screenshot so it cannot pass
vacuously) after every rebuild including a mouse-move-then-resize case; zero aborts. **Red on the
pass-3 build (8 failures), green on this one.** What it does not judge: HUD layout correctness
mid-match (screenshots `B0/B1/B2` in its output dir — reviewed by eye 2026-08-28: bar, minimap,
portrait and command buttons at their new positions, no stale copy) and how real fullscreen looks
on real hardware ([`MANUAL-TESTS.md`](MANUAL-TESTS.md) T8).

**Follow-ups closed the same day (second pass, 2026-08-28):**
- [x] ~~**HiDPI.**~~ The bridge now sends device pixels (`innerWidth * devicePixelRatio`, both in
      `game-keys.js` and in `SDL3Main.cpp`'s boot size so the two agree); `fit()` CSS-scales the
      backing back to the viewport and SDL's pointer mapping (`window->w / css width`) stays exact.
      `?dpr=1` (or any positive value) overrides the ratio — the escape hatch for a GPU that cannot
      afford 4K. Gate section A5: dpr 2 boots 2560×1600 for a 1280×800 viewport, re-resolves at
      2800×1800 after a 1400×900 resize, `?dpr=1` yields 1280×800.
- [x] ~~**Replay controls.**~~ New `InGameUI::recreateReplayControl()` (destroy + `createReplayControl`)
      runs in both rebuild paths; `ShowControlBar()` re-shows them when a replay is running.
- [x] ~~**The exitGame consequence is asserted by its cause, not observed.**~~
      `web-runtime/skirmish-resize-test.mjs` starts a skirmish THROUGH THE MENU (SOLO PLAY → SKIRMISH
      → START via CDP clicks at `.wnd`-derived coordinates; the GL-backend banner sits over START and
      is `pointer-events:none`, GT-05 paying off), so `m_initialFile` is empty and `showShellMap()`
      would not return early. Match start = `logic.frame 1331 → 0`; after a mid-match resize there
      is **no second rewind** (+954 frames in 15 s, no `MainMenu.wnd` re-push, HUD correct in the
      screenshot). Green on the fixed build; in the `ci.sh` heavy path.

**Real-hardware pass, 2026-08-28 evening (ultrawide) — "works nicely", two hiccups, both fixed:**
- [x] ~~**Boot at 21:9, snapping to 16:9 on the first resize.**~~ `SDL3Main.cpp` passed the raw
      viewport as `-xres/-yres`; only the resize path clamped. Now both go through one
      `gx_clamp_render_resolution()` (W3DDisplay.cpp, `extern "C"` so the boot can call it): band +
      floor + even dimensions. Gate A6: a 2560×1080 viewport boots at 1920×1080, letterboxed centred.
      This is also the likeliest reading of "the HUD gets distorted after fullscreen → window": the
      HUD art was being stretched to 21:9 at boot and to 16:9 after any resize, so the two states
      looked different; with both clamped they match. Headless round-trips (1280×800 → 1920×1080 →
      1280×800) show no distortion and consistent backing/CSS/viewport at every step.
- [x] ~~**ESC menu misplaced after fullscreen → window.**~~ `QuitMenu.cpp` builds `QuitMenu.wnd`
      on first ESC and caches it in file statics for the session, so after a mid-match resolution
      change it opened at the old geometry. The mid-match rebuild now removes its four transition
      groups (window-pointer hazard, as with the main menu), `destroyQuitMenu()`s the cache, and
      reopens it if it was showing. Gate B: ESC at 1280×800, resize to 1600×1200, ESC again — the
      RETURN TO GAME interior is where the new layout puts it (a same-resolution round-trip cannot
      catch this; the stale cache happens to fit, which is how the first repro missed it).

**Still open here:**
- [ ] **The in-match save/load popup** (`Shell::m_saveLoadMenuLayout`, reached via ESC → SAVE/LOAD)
      is cached the same way and is NOT invalidated by the mid-match rebuild: `QuitMenu.cpp` and
      `PopupSaveLoad.cpp` keep raw `static WindowLayout*` copies of it and dereference them later
      (`saveLoadMenuLayout->isHidden()` in `ToggleQuitMenu`), so destroying it from outside would
      leave dangling statics. Opening SAVE/LOAD after a mid-match resize shows it at the old layout
      until the shell is next rebuilt (any return to the menu). Fixing it means nulling those statics
      alongside — an engine-side edit in two callback files.
- [ ] The real-hardware look on other monitors ([`MANUAL-TESTS.md`](MANUAL-TESTS.md) T8).

## 0l. Hairlines across every menu button and 2D piece — **FIXED in the SDK 2026-08-28** ✅

User report (ultrawide, live site): "the rendered menus or text have split visible lines similar to
a misplaced printer head". Reproduced headlessly: one brighter column every 10 px across every menu
button (`SOLO PLAY` at 1280×800: 44 → 66 brightness, period 10). Root cause chain, each step
measured:

- The button middle is `Buttons-Middle`, a 10-texel-wide piece of the 512² UI atlas
  (`SCSmShellUserInterface512.INI`: `Left:499 Right:509`), drawn as **repeated native-size pieces**,
  one quad each (`PushButtonImageDrawThree`) — period = piece width.
- The piece is uniform `(3,16,38, α=147)`; its atlas neighbours on both sides are the same colour
  with **α=0**. The seam column has exactly half the alpha: a 50/50 blend with the transparent
  neighbour, i.e. the sample sits on the texel **boundary**, not the centre.
- Why: D3D8/9 puts pixel centres at integer coordinates, GL at +0.5. W3D compensates the D3D way —
  `Render2DClass` pre-offsets all 2D geometry by −0.5 px (`WW3D::Set_Screen_UV_Bias(TRUE)`, "this
  makes text look good") — and submits it as plain `XYZ` clip-space vertices with identity matrices,
  **not** `XYZRHW`. Under GL that bias lands every sample half a texel off.
- Fix (dx8wasm SDK, `runtime/graphics-ff/ff_shader.cpp`): translate clip space by 7/16 px on every
  vertex path (`+0.875/W, −0.875/H`, ×w) — the wined3d approach; 7/16 rather than 1/2 because a full
  half puts D3D-aligned samples exactly on primitive edges where GL's tie-break is
  implementation-defined (measured: 1/16 px snapping, y-max edge exclusive, `point_light_smoke`
  lost its pixel at 63/128 and 15/32). Pinned by three new SDK smokes (`rhw_pixel_center_smoke`,
  `rhw_texel_exact_smoke`, `xyz_texel_exact_smoke` — the last reproduces Render2D's exact
  submission), each red-checked without the translation. Full suite 41/41.
- Verified in the engine: the same button's column profile is flat (38.6–44.2, background noise
  only) at 1280×800; menu-visibility and ESC oracles in `resize-resolution-test` unaffected.

**Also fixed in the same pass — the duplicate FPS readout.** The wasm build's "always-on FPS readout"
(`W3DDisplay.cpp`, yellow `FPS N` at 6,6 — added because `drawFPSStats` is `RTS_DEBUG`-only) drew
across the SuperHackers HUD row that is on by default (`RenderFpsFontSize 8`: render fps, `[cap]`,
clock, at the same corner): "64 [30] 15:47:29" with a bigger "FPS 67" over it, in every screenshot
since the HUD row existed. The web readout now draws only when the HUD's render-fps display is off
(`m_renderFpsFontSize <= 0`); one counter, and the HUD one also shows the cap.

Two wrong turns worth recording: an RHW-only +0.5 was first tried and "verified" by a smoke while
the UI stayed striped — because the UI never uses the RHW path; and an earlier "no failures" read of
the SDK suite was a `head` truncation hiding a real assertion. Check the pass COUNT, not the
absence of red in the first screenful.

## 0m. 21:9 boot: black shell map, black squares around icons, misplaced HUD — **FIXED in the SDK 2026-08-28** ✅

User report (ultrawide, live site, minutes after §0k's boot clamp shipped): the menu background
"turns black", black boxes around the map-preview markers, HUD misplaced in a match. **Caused by the
boot clamp**, reproduced headlessly at a 2560×1080 viewport on GL and Vulkan alike (1280×800 and
1920×1080 boots were fine, which is why every gate stayed green).

Root cause: dx8wasm's `Direct3DCreate8` enumerates adapter modes from `window.innerWidth/Height` —
the raw viewport, its 4:3 box, and 1024×768. The boot clamp now asks for the **16:9 box** (1920×1080
for a 2560×1080 window), which was not in the list, so `DX8Wrapper::Find_Color_Mode` found no match
and fell back to a **16-bit** backbuffer. `d3d8.cpp`'s own comment already described the consequence
from a previous incarnation of the same bug: `Get_Valid_Texture_Format` strips texture alpha
(A8R8G8B8 → R5G6B5/A4R4G4B4), so every transparent sprite renders as an opaque square — the marker
boxes — and the 3D viewport no longer matched the canvas, so the shell map rendered black and the HUD
landed at the wrong offset. A resize to the same size worked because `Reset_Device` does not consult
the mode list; only device creation does — hence "works nicely after a resize, broken at boot".

Fix (dx8wasm `d3d8.cpp`): the mode list now derives from the same band rule the engine clamps with —
native, 4:3 box, **16:9 box**, 1024×768 — so whatever the boot or a resize requests is enumerated.
Gate A6 (`resize-resolution-test`) gained the two oracles that would have caught it: the menu-fill
oracle at the clamped position and a "3D scene not black" brightness check on the left half of the
canvas; geometry alone had passed on the broken build.

**Second occurrence, an hour later — the same fallback at any devicePixelRatio ≠ 1.** The user still
saw the black scene after the 16:9-box fix: their window is at fractional display scaling. Since the
HiDPI change the engine requests *device* pixels (`innerWidth × dpr`), while the SDK list was in *CSS*
pixels — identical at 100 % scaling, disjoint at 125 % (reproduced: dpr 1.25 → scene brightness 0.0;
dpr 2 likewise, and gate A5 had passed on geometry alone). Fix (dx8wasm): the first enumerated mode is
now **the canvas backing as it is at `Direct3DCreate8` time** — the engine has already sized its SDL
window to exactly what it will request, whatever rule it applied — and the derived boxes are computed
in device pixels with the same `?dpr=` override. Gate A5 now also asserts the scene is not black.

**Third occurrence, same evening — and the actual fix.** `options-roundtrip-test` (whose headless
window is 1280×713 because Chrome's UI eats 87 px) booted black on the "fixed" build. The engine
asked for 1280×**768** (its height floor); the SDK's new canvas-backing entry read **1280×712** —
SDL's resize of the canvas had not landed yet when `Direct3DCreate8` enumerated (the SDK now logs
`[dx8wasm] adapter modes: …` once, which is how this was confirmed). No list the SDK can build from
the page will always contain what the engine is about to request, and the decision is made once:
booting black at 1280×713 stayed black through resizes to 1280×768 and a full device Reset to
1280×800. So the fix moved to the engine: on `__EMSCRIPTEN__`, `DX8Wrapper::Find_Color_Mode`
accepts any resolution for the 32-bit formats — there is no display mode to switch to on the web,
the canvas is whatever the engine sets, and the only thing the exact-match rule ever decided here was
whether to fall through to the 16-bit table. Verified: 1280×713 scene 0 → 72.6, dpr 1.25 and 21:9
still correct, SDK suite 41/41.

Lessons: **(1) a change to what the engine asks for must be checked against what the SDK offers**
— two lists in two repos with no shared rule, verified only where they coincided. **(2) When a
consumer's rule cannot be predicted by the provider, stop predicting** — the third round guessed
better and still lost to timing; removing the exact-match requirement is the durable fix.
**(3) Gate sizes matter**: 1280×800, 1920×1080 and 2560×1080 are all "safe" sizes; the failing one
was 1280×713, a size only an existing harness happened to use.

## 0n. Small dash above glyphs (top of `E`, `T`) — **FIXED 2026-08-28** ✅ (pre-existing)

Visible on both backends and in builds from before the 2026-08-28 rendering work. Root cause in
`FontCharsClass::Store_Freetype_Char` (Core `render2dsentence.cpp`): glyph bitmaps were copied from
`y_offset` for `bitmap.rows` rows with **no bound against `CharHeight`** into a shared buffer that is
never cleared. A glyph whose descender reached past its cell wrote its bottom rows into the *next*
glyph's cell; that glyph only fills its own rows from its `y_offset` down, so the leftover bar
survived above it — dash, gap, then the letter. Fix: clear the cell, clamp rows and columns. Verified
by 6× crops of `EXIT GAME` / `CREDITS` before and after. Affects native Linux (FreeType) builds too.

**Options window on wasm (same commit):** Resolution, Gamma, Anti-Aliasing and the GameSpy-era
Online IP / HTTP proxy / firewall controls are hidden and disabled — each is inert or meaningless in a
browser (resolution follows the window; `setGamma` is a no-op in windowed mode and the SDK ignores
gamma ramps; no multisample path; GameSpy servers are gone). Detail, Advanced display options, audio,
controls, LAN IP and Send Delay remain and work.

## 0n2. Audited-but-not-reproduced: mid-match ESC->Options then resize — plausible on a static read, correct at runtime ✅⚠️

A 2026-08-28 code review traced a path where `gx_rebuildHudForResolution` reopens the cached Options
popup before `gx_rebuildQuitMenu` destroys+reopens the Quit menu: `ToggleQuitMenu`'s reopen
short-circuits when an Options layout exists (it forwards a Back click into it), so in theory both
menus would be destroyed and the match left silently paused. **Reproduced against it directly and it
does not occur**: built the engine with and without the suggested reorder, drove mid-match ESC ->
click Options -> resize to 1600x1200 headlessly on the real GPU — Options stays correctly on screen at
the new resolution on *both* builds (screenshots `rr-buggy/B3b`). The static trace's load-bearing
link (`isQuitMenuVisible()` still TRUE while Options is on top, so `wasShowing` takes the forwarding
branch) is evidently false in practice. The reorder was **not** taken — an unverified behavioural
change is what started the 08-28 regression chain — and no gate was added, because a test that passes
on both builds is vacuous. Left here so a future reviewer doesn't re-trace it cold; if a player ever
hits "both menus vanish after resizing with Options open mid-match", this is the place to start, and
the reorder (rebuild the Quit menu while Options is dropped) is the first thing to try *with a
repro in hand*.

## 0o. Mouse stops having any effect while the game keeps running — root cause found, fixed 2026-09-03 ✅ (deploy pending)

Player repro (2026-09-03, live site): in a skirmish, ESC -> Options -> ESC; "the cursor still moved
but clicking didn't bring anything back". The page watchdog showed `hasFocus:false`, the canvas still
`document.activeElement`, and a 678x1067 viewport -- DevTools docked beside the game, i.e. a RESIZE
while the menus were open.

Reproduced headlessly by `web-runtime/esc-options-input-test.mjs` (scenario B, real GPU). With the ESC
menu and Options open, a browser resize runs the mid-match GUI rebuild (`W3DDisplay.cpp`,
`gx_rebuildHudForResolution`), which (1) dropped and REOPENED the Options popup, then (2) destroyed
the ESC menu (`destroyQuitMenu()`, which leaves the match paused) and asked `ToggleQuitMenu()` to
bring it back -- but ToggleQuitMenu's first branch is "an Options layout is up -> close it and
return", so the ESC menu never came back. End state: game paused, in-game input disabled
(`GameLogic::pauseGameInput`), no menu on screen -- every click dead, the hardware cursor still
moving. ToggleQuitMenu has a second early return, `canOpenQuitMenu()`, which needs
`TheGameEngine->isActive()`: FALSE whenever the SDL window has lost focus, which docking DevTools
does -- so ESC could not reopen the menu either. Two details that misled the earlier hunt: the
`logic.frame` gauge keeps advancing while the game is paused (the watchdog's "sim runs" said
nothing), and the Options popup is never modal in this build (`winSetModal` refuses it: the .wnd's
root is a backdrop and `OptionsMenuParent` is its child), so ESC is handled by the in-game hotkey
path (`CommandXlat` -> `ToggleQuitMenu`), not by the menu.

Fix (engine `wasm-build`): the rebuild reopens the ESC menu BEFORE putting Options back on top, and if
the menu still cannot come back it unpauses the match instead of leaving it frozen (a playable match
with no menu beats a dead one; ESC reopens it). Gate: `esc-options-input-test.mjs` in `ci.sh`'s heavy
path -- scenario A (the plain sequence) and B (the resize) both assert every click still reaches the
world and ESC still opens the menu afterwards. §0n2's static trace was right after all; it "did not
reproduce" then because that check only looked at whether Options stayed on screen.

Instrumentation kept for next time: counters `input.sdl_left_down` / `input.wm_left_down` /
`input.wm_left_down_used` (which hop dropped a click) and per-second gauges `gui.quit_menu_visible`,
`gui.options_open`, `gui.modal` (2 = an entry pointing at a destroyed window), `gui.captor`,
`gui.grab`, `gui.kbd_focus`, `gui.input_enabled`, `logic.paused`, `engine.active`; the page watchdog
prints them in its `[gxinput]` report as `engine: {...}`; `[gxwm]` / `[gxquit]` stderr traces mark
every modal-stack and ESC-menu transition.

Not proven: that the player's exact key order matched scenario B -- the plain ESC -> Options -> ESC
sequence passes on this machine. Everything in the capture is consistent with B. If it recurs after
the deploy, the watchdog report now settles it in one line.

## MP. Multiplayer trust model — peers trusted by content, not identity ⚠️ (documented, not fixed)

A 2026-08-29 review found the WebRTC transport trusts connected peers by message content: the packet
`srcIP` is spoofable (`netbridge.js`), any room-key holder can hijack any vip incl. the host's
(`lobby.js _onJoin` rejoin), and `welcome`/`meet` control messages are unauthenticated. Threat model
and the hardening sketch are in [`SECURITY-MP.md`](SECURITY-MP.md). **Accepted for now**: this is a
private-lobby-over-a-shared-key setup, there is no RCE exposure, and the engine's CRC/desync
detection ends a match a diverging peer would corrupt. Fix is deferred (not a one-liner: bind vip↔
connection, per-session rejoin token, pin the host id).

## LG. LLM-general control channel — review follow-ups ⚠️ (2026-09-23)

The pre-merge review of `llm-general-mcp` (`tools/mcp-general/`, `web-mp/control.js`,
`ControlBridge.cpp`) found ten issues. Five were fixed before the merge: the bridge is now opt-in
(`-control`, implied by `-bridge`) instead of ticking in every game, its player binding resets per
map load, an oversized request gets an error reply instead of vanishing, in-flight requests fail
at once when the tab disconnects, and unclaimed WebSocket upgrades are closed. A second review
of the result fixed nine more (a throwing op now gets a reply and no longer costs the frame, the
dev page loads `control.js` only under `-control`/`-bridge`, `[BRIDGE]` log forwarding matches the
literal tag, the standalone broker closes stray upgrades again). A third pass on 2026-09-24,
aimed at flag isolation, found the engine and page paths clean and fixed eight more on the Node
and tool side: the `/control` endpoint itself is now created only under the flags; the unit and
structure keyword tables cover China and GLA (a USA-only table had made every schema-valid
`set_team_priorities` call fail against the China bridge AI, unnoticed because the wire test passed
a raw template name); the bridge is inert in a LAN/Internet match; a `null` reply no longer crashes
the server; WebSocket frames are capped at 1 MiB in one shared framing module; tool arguments are
validated against their schemas; telemetry times are integers. Reference:
[`LLM-GENERAL.md`](LLM-GENERAL.md); the whole history, including the v2 merge of 2026-09-29, is
[`LLM-GENERAL-JOURNEY.md`](LLM-GENERAL-JOURNEY.md); the lessons are [`LESSONS-2026-09-29.md`](LESSONS-2026-09-29.md). Open:

- **`wait` at the default slow-motion speed is unexercised.** The prompt suggests waiting 10-20
  game seconds (20-30 after priority changes). At the default `-slowmofps 8`, 20 game seconds take
  about 75 wall seconds, above `waitWallCapMs` (50 s, `mcp-server.mjs`), so `wait` would return
  `completed:false`. All four recorded matches used `-slowmofps 30`. Either scale the cap by the
  slow-mo factor or test the pairing. (Found 2026-09-29 by reading the numbers; not run.)
- **One tab owns the channel.** `control-channel.mjs` keeps a single `socket`; a second tab (local
  LAN testing loads `control.js` in every tab) silently takes over, and closing it leaves the first
  tab unreachable until reload. Either pin to the first `-bridge` tab or route by a tab id.
- **No reconnect.** `control.js` opens `/control` once. Restarting the MCP server (which hosts
  `serve-game` in-process) strands the tab until a reload, which throws away the match.
- **No auth on `/control`.** No Origin check and no token. With `HOST=0.0.0.0` anything on the LAN
  — or a web page opening `ws://127.0.0.1:<port>/control` — can take the channel and forge replies.
  Check `Origin` against the served origin and require a per-launch token in the URL.
- **The per-match `match` span never ends**, so `SimpleSpanProcessor` never exports it: every
  `tool.call` span in `$OTEL_FILE` names a parent that is not in the file. End it on exit and call
  `provider.shutdown()`.
- ~~**`observe` before the bridge binds reads player 0** (the neutral player) and returns its cash,
  structures and fog as if they were the bridge player's. Reply `{"ready":false}` until
  `m_bridgePlayerIndex >= 0`; the wire tests that observe early will need to wait for the bind.~~
  **Closed 2026-09-25** (`2026-09-24-llm-general-v2` Task 3): `observe` now replies
  `{"ready":false,"reason":"...","frame":N,"match_id":M}` until bound, `{"ready":true,...}` after.
- **`-bridge` designates China for the whole session.** `m_wasmBridgeSide` is set by the `-file`
  bootstrap and never cleared, so after that match a menu-started game without a China AI never
  binds. Harmless while `-bridge` sessions are one match long; clear it when a match ends if not.
- **The bridge AI plays Easy against a Medium opponent** by default (`aiState` vs `oppState` in the
  `-file` bootstrap). Deliberate in the original commit (strategy comes from the LLM, not the AI
  level), but it is also the bridge player's economy: worth an explicit choice before measuring win
  rates.

**Live match 2026-09-24 confirmed the observe placeholders cost matches** (base dismantled while
`under_attack` said `false`; report in `superpowers/RESULTS-llm-general.md`). The fix set —
real combat state, losses, threats, match result, production, semantic regions, `build_now` /
`train_now`, honest `effect` on every reply, game-time `wait`, `-slowmofps`, and the MCP server
exiting with its client (the orphan that held port 8100) — was implemented in
[`superpowers/plans/2026-09-24-llm-general-v2.md`](superpowers/plans/2026-09-24-llm-general-v2.md)
and verified 2026-09-25 by the scripted E2E under both `-control` and `-bridge` plus the wire
suite (`superpowers/RESULTS-llm-general.md` "v2 verification"). Closed by that plan:

- ~~The MCP server never exits when its client disconnects, orphaning port 8100.~~ **Closed**:
  the server now exits on stdin close, `SIGTERM` or `SIGINT`.
- ~~`under_attack`, `threats_near_me`, `production` and `army.teams` are fixed placeholders.~~
  **Closed** for `under_attack`/`last_attacked_seconds_ago`/`attackers_this_match` (renamed from
  `attacked_by` and filtered to enemies only — the followup plan's Task 4), `threats_near_me`,
  `production`, `losses`/`losses_since_last_observe` and `match` (`ongoing`/`won`/`lost`, from
  `VictoryConditions`). `speed` remained a placeholder until `-slowmofps` (below).
- ~~**`army.teams`** remains a fixed placeholder (`[]`) in the snapshot.~~ **Closed**
  (`2026-09-26-llm-general-tool-results`): it was never a real per-team roster, so it was dropped
  from the snapshot entirely rather than backfilled; `active_teams` (from `set_team_priorities`)
  and `team_queue` (from `train_now`) are the real read-backs for army composition.
- ~~`set_build_priorities`/`set_team_priorities` only nudge; no "do this now" path.~~ **Closed**:
  `build_now`/`train_now` request one thing immediately; every write reply now carries an
  `effect` (`priority_changed`/`units_ordered`/`requested_now`) so the caller can tell a nudge
  from an immediate order.
- ~~`wait` sleeps wall time, not game time, and drops what happened meanwhile.~~ **Closed**:
  `wait` polls `observe` until the GAME clock advances, returns the final snapshot with
  `losses_since_last_observe` summed over the whole wait.
- ~~Regions are raw waypoint names only.~~ **Closed**: the engine's `map.regions` now leads with
  `my_base` and `enemy_start_1..N` once the command center is found; since
  `2026-09-26-llm-general-tool-results` the MCP snapshot carries only those aliases and the raw
  waypoint/trigger names come from the `list_regions` tool.
- `-slowmofps N` (`1..30`, `30` = real time) makes the slow-mo rate configurable, new this plan.

**Follow-up fix wave, verified 2026-09-25 (repo `e82c3cf`, engine `684a873a3`,
`superpowers/RESULTS-llm-general.md` "v2 verification"). Closed:**

- ~~`wait` does not notice a match reset or a loss of readiness mid-wait.~~ **Closed**: `wait`
  detects a `match_id` change or the game no longer being ready and returns
  `{interrupted:true, reason:"match reset: match_id changed"|"game stopped being ready", ...}`
  instead of polling a dead or different match.
- ~~A cancelled `wait` silently drops the losses it had already accumulated.~~ **Closed**: `wait`
  honours client cancellation and puts back what it had taken or accumulated so a cancelled call
  never loses a delta; a failed `control.send` does the same.
- ~~Consumed-but-undelivered loss deltas had no reliable identity across observes.~~ **Closed**:
  carried deltas are now tagged with the engine's `match_id` (a counter bumped on every map load,
  seeded from `max(counter+1, wall-clock seconds)` so it keeps growing across a page reload):
  same id merges in any order, a higher id always wins over a lower one, and the carry survives
  error exits.
- ~~`train-now.wire`'s positive path could pass with no order at all (a hard AI finishing its own
  unit looked identical to a caused one).~~ **Closed**: the oracle is now causal and
  mutation-checked — the observe right after an accepted `train_now` must hold one more matching
  `team_queue` entry (new snapshot field, exposed via `Player::getAIPlayer()`) than the observe
  right before it.
- ~~`build_plan[].built` did not distinguish a GLA rebuild hole from "not built".~~ **Closed**: a
  rebuild hole now reports `built:true, under_construction:true`, matching `build_now`'s own
  precondition that the hole already counts as built.

Multi-agent / orchestrator is the plan after it, pending the one-army-vs-many-armies decision.
Still open from this feature (unchanged by this plan): single-tab channel with no reconnect/auth,
the `match` telemetry span never ending, `-bridge` designating China for the session, the
Easy-vs-Medium default, no in-browser chat UI, no human-playable bridge seat (a spectator overlay
is planned, `superpowers/plans/2026-09-24-llm-spectator-overlay.md`), `attack` committing every
idle team (its ignored `commit` argument was removed from the schema), and `scout` picking the
first mobile unit.
`under_attack`/`last_attacked_seconds_ago` use the player's last-attacked frame
(`ActiveBody.cpp:607`), which allied or self damage can also set, with no relationship filter —
unlike `attackers_this_match`, which is bridge-side filtered to enemies. Filtering the recency
fields the same way needs engine timestamps per attacker and is out of scope (followup plan
Task 4). ~~`enemy_start_N` aliases are not validated against an empty or allied start position~~
**Closed (2026-09-28, round B):** `enemy_start_N` is resolved per enemy player from its command
center and cached; other starts are `start_N`; `map.alias_owners` is the oracle
(`regions.wire.test.mjs`, `regions-4start.wire.test.mjs`). Also still open: `match` going
`won`/`lost` (rather than `ongoing`) is proven only by a live, played-to-completion match — no
automated test has observed either terminal state. **Update (2026-09-28, three headless
model-driven matches, `superpowers/RESULTS-llm-general.md` "Model-driven matches, headless
(2026-09-28)"):** ~~`won`/`lost` proven live~~ **Closed** — run 2 proved `lost` makes the model
stop on its own; run 4 (repo `bd978b5`, engine `c859036d0`, `--disallowedTools Bash`, no Bash
calls, no reply timeouts) proved the same for `won`: `match` flipped to `won`, the model's own
`wait` report read `match won` with `Alerts: match_over`, and the model stopped by itself. Both
terminal states are now observed live. Run 4 also shows a win does not stop the bridge by itself —
the model's own decision to stop is what ended the session — which rules out "the win path itself
kills the control channel" as run 1's cause. **Run 1's mid-match stop** — every
`get_game_state`/`wait` came back `control channel: reply timeout` from ~9 wall-minutes in (12
timeouts in a row), consistently, with the tab still alive (no console error) — is **still open,
cause unknown**: the win path is now ruled out (run 4 kept answering past a win); the page's JS
heap was measured at ~2.1 GB at the time, which is the remaining suspect but unconfirmed — nothing
on record ties the stop to memory pressure, only that no other cause has been found. Evidence
(screenshots, numbers, the models' own summaries):
`superpowers/evidence/2026-09-28-headless-matches/`. Also open from run 2, confirmed again by run
4's report: **an unexplained windfall/vanishing** of 24 `ChinaArtilleryCannon` with no order and
nothing in `changes` saying why, and **`attack`'s recall semantics** — whether `attack my_base`
redirects units still moving toward an earlier `attack` target. New from run 4's final summary,
open: `set_team_priorities`'s `active_teams` echoes dozens of unrelated internal skirmish-script
team names (Garrison P1-P8, Hard Base Expanders, wave-tank teams, etc.) alongside the requested
roles, making it hard to verify the requested composition actually took effect without cross-
checking `army.by_type`; army composition drifts from the roles requested via
`set_team_priorities`/`set_build_priorities` (e.g. asking for crusader_tank/tomahawk but getting
mostly ChinaTankBattleMaster/ChinaTankGattling/InfantryRedguard) — expected, since these are nudges
not commands, but worth documenting as a known gap; `under_attack` fires from a unit dying far from
the base (e.g. a scouting unit deep in enemy territory) with `threats_near_me` empty, conflating
"a unit died somewhere" with "the base is under threat" — needs a way to distinguish base threat
from a remote unit loss. Closed by the same day's fix commit (`f0e84d3`): ~~the tool report never
reached the model~~ (Claude Code 2.1.283 passed only `structuredContent` when present; results no
longer carry it, and a live check, run 3, showed the model receiving the report);
~~a reply timeout did not say whether the game was loading, over or stalled~~ (the error now
explains it); ~~no alert for a collapsed economy~~ (`economy_stalled`, `no_builders`);
~~kills were not in the report~~ ("destroyed: N units, M buildings").
- ~~`build_plan[].built` / `structures` count scaffolds.~~ **Closed** for `build_plan`:
  `build_plan[].under_construction` (from `OBJECT_STATUS_UNDER_CONSTRUCTION` on the entry's live
  object, or a GLA rebuild hole) tells a scaffold from a finished structure. `structures` still
  counts scaffolds.

New, from the follow-up fix wave (test-harness caveats, not product bugs):
- `regions.wire`'s first phase treats any refusal other than `"unknown region"` as proof that
  `my_base` resolved (e.g. `"no scoutable unit available"`); it does not independently confirm
  the alias bound to the right region, and it relies on the harness's own wait for the bridge
  bind rather than asserting that wait itself.
- `build-plan.wire`'s "exactly one entry flips" assertion can flake if a map script happens to
  flip a second entry of the same template in the same window as the requested `build_now`.
- `match_id` reload safety (`max(counter+1, wall-clock seconds)`) assumes the host's wall clock
  never steps backwards between a reload and the process that preceded it; an NTP step-back
  could in principle produce a stale-looking id.
- `ready.wire`'s `ready:false` `match_id` assertion only runs when the observe-before-bind call
  wins its race against the bridge bind; when the bind wins first (as it did in this run) the
  assertion is skipped and the test says so rather than failing.

## HEAP. `-file … -stress` aborts at logic frame ~315: heap address zero overwritten ❌ (found 2026-09-23)

A 180 s headless soak (`MAP='Maps\Alpine Assault.map' EXTRA=-stress`, Debug build, real GPU) aborts
with `Runtime error: The application has corrupted its heap memory area (address zero)!` at logic
frame 315, followed by `RuntimeError: unreachable` on the game pthread. **Present on `main`**
(engine `0144e4df8`), identical frame, so not the LLM-general branch; also reproduces there with and
without `-control`. Something writes through a null pointer during the Brutal-AI build-up. The short
wire tests never reach frame 315, which is why nothing caught it. Next: a `SAFE_HEAP=1` build to name
the write, and a soak without `-stress` to see whether the stress spawn or Brutal AI is required.

## UP. Engine is 360 commits behind upstream (fbraz3/GeneralsX main) ⏸️ (measured 2026-09-24, deferred)

`wasm-build` forked from upstream on 2026-07-11. Since then upstream took 360 commits (323 non-merge):
weekly syncs of TheSuperHackers/GeneralsGameCode (146 fixes — save/load versioning, replay, a LAN
room hang, INI errors, crater determinism; 57 `unify`/refactor moves of shared files into `Core/`;
14 perf — particle batching, pathfinder, ScriptEngine) plus fbraz3's own NGMP, Steam menu, MSVC
build and release pipeline. A trial merge (throwaway worktree, discarded): **14 files conflict, 21
hunks** — `dx8renderer.cpp` (4), `GameEngine.cpp`, `MainMenu.cpp`, `render2dsentence.cpp`,
`GameWindowManager.cpp` (2 each), single hunks in `udp.cpp`, `LANAPI.cpp` (WebUDP seam),
`GlobalData.h`, `GameClient.cpp`, `Recorder.cpp`, `GameState.cpp`, `StdBIGFileSystem.cpp`,
`W3DMainMenu.cpp`, `bittype.h`. The `Direct3DCreate8` swap in `dx8wrapper.cpp` merges clean. The
auto-merged remainder is 1,898 files (+63k/−73k) from the `unify` moves and the Miles/Bink
runtime-loader refactor, so the real cost is the rebuild and re-verification, not the hunks.

**Plan, when picked up:** merge on a new engine branch (keep `wasm-build` as the v0.1.0 release
point); resolve the 21 hunks; full Emscripten rebuild; `ci.sh`, `CI_HEAVY=1`, the MP lobby tests
and the LLM-general wire tests; only then fast-forward `wasm-build`. Budget a session. Cherry-picking
only the fixes is not cheaper: most sit on top of the `unify` moves.

## CMP. A parallel browser port exists upstream: `feat/wasm-browser-prototype` ⚠️ (compared 2026-09-24)

fbraz3/GeneralsX carries a branch by "Amir" (27 commits, all 2026-08-29/30, 231 files, +31k lines,
`Co-authored-by: Copilot`) that integrates **meerzulee's GeneralsXWeb** prototype into the GeneralsX
tree. It is not on their `main`. Its renderer (`d8web`) is not in the branch either: it is pulled
from `meerzulee/dvijoke` at a pinned commit. Read-only profile taken from the branch, no checkout.

**Same design, arrived at independently** — which is evidence the design is right: keep
`dx8wrapper.cpp` and swap a static `Direct3DCreate8`; leave lockstep alone and replace only the
`UDP` class with WebRTC DataChannels between synthetic per-slot IPs; SDL3; Zero Hour; bring-your-own
retail data verified in the browser, stored in OPFS.

**Where it is ahead of us** (each is a candidate item for us, in this order of value):
1. **Asset integrity** — SHA-256 per file (incremental, resumable `Range`/`If-Range`, atomic
   promotion, GC). Ours compares byte sizes only (`web/byo-manifest.js` says so itself). *Weakest
   thing in our BYO flow; adopt.*
2. **Compatibility gating** — rooms carry `{engine, protocol, determinism}` derived from the build
   and bound to the SHA-256 of the exact JS/wasm; mismatched clients are refused before a slot.
   We let a stale tab join and desync. *Adopt.*
3. **Signaling + TURN we own** — Cloudflare Worker + Durable Objects, TURN behind HMAC room-scoped
   admission tokens with per-IP/deployment quotas, release IDs, dry-run deploy, rollback, smoke.
   Ours defaults to three free public MQTT brokers; TURN is open (§FUTURE). Two symmetric NATs
   connect there and may not here. *Own the relay first, then TURN.*
4. **Deterministic-math build check** — CI verifies `SAGE_USE_DETERMINISTIC_MATH=ON` and
   `-ffp-contract=off`. Our wasm build turns determinism off (M3.2). Only matters if browser↔native
   play becomes a goal.
5. **Native↔browser interop** — optional libdatachannel backend lets a desktop client join a
   browser room.
6. **Upstreamable shape** — a CMake preset + `cmake/wasm-deps.cmake` + workflows inside GeneralsX.
   If upstream ever ships an official browser build, that shape merges and ours (integration repo
   around a submodule) does not. Positioning question, not technical.
7. Single-threaded, so no COOP/COEP and no COI service worker. ~533 vitest tests on the web side.

**Where we are ahead:**
- **Renderer**: dx8wasm is ours, clean-room, in its own repo with pixel smokes. Theirs is an
  external single-author dependency whose caps report no vertex/pixel shaders, 2 texture stages,
  4096 px cap, no stencil (shadows default OFF), `SetRenderTarget` "pretend success"; terrain is
  forced multipass and tiled at 128 px to fit. We render the in-game scene proven identical.
- **Threads**: `PROXY_TO_PTHREAD`; the page stays live during loads. Theirs blocks the main thread
  on map load (no ASYNCIFY/JSPI) and drains the texture loader synchronously.
- **Memory**: theirs copies OPFS→MEMFS before `main()` (~1.9 GB in the heap, under the 4 GiB
  ceiling); their docs say escaping it needs "a worker-hosted synchronous OPFS backend". We built
  that (on-demand OPFS reads, default; −1133 MiB measured).
- **Build**: their link is pinned to `-O1` (binaryen `-O3` crashes with wasm exceptions). We ship
  a Release tree.
- **Game surface**: campaign, save/load, replays, settings persistence, 147 maps, skirmish-only
  variant, touch controls, LLM General. Theirs: skirmish/LAN; Bink not handled at all.
- **Audio**: OpenAL + FFmpeg (music, SFX, voices). Theirs: threadless MiniAudio, per-file
  in-memory decode.
- **In-match verification**: 3- and 4-player lockstep asserted headless, real-GPU capture gates,
  `HARNESS-TRAPS.md`. Theirs: a build-flag check, a transport probe, one manual 30-minute
  observation; no automated in-match CRC comparison; their docs say real-match validation is pending.
- **Onboarding**: the 8-step wizard with repair. Theirs: an operator-run manifest script.
- Their docs contradict each other on whether anything is deployed.

**Pick-up:** items 1–3 above as separate tasks (none needs their code; all are ours to build in
our stack). Re-check the branch's status against upstream `main` when §UP is done.

## 1. Untested — real code exists, never confirmed in a live tab ⚠️

These are indistinguishable from "missing" until a human checks. Headless capture cannot verify
audio out or sit through movies. It *can* now activate SDL menu buttons —
`web-runtime/options-roundtrip-test.mjs` drives Main Menu -> Options -> toggle -> Back entirely
via CDP-synthesized clicks (see `docs/INPUT-WALL-wasm.md` and the "Test harnesses" table below) —
so that is no longer a structural limit on what can be checked headlessly, only on which screens
have been wired up yet.

| Item | Where | How to verify | Risk |
|---|---|---|---|
| ⏸️ **Bink/FFmpeg cinematics** | `FFmpegVideoPlayer.cpp` (real); decode+render **verified headless** via `web-runtime/video-test.mjs` | Confirm in a live tab (headless already passed) | Parked — **user: "videos not important for now"** |
| ✅ **Options menu** | engine shell menus; `Options.ini` persists via `/gxuser` | `web-runtime/options-lod-test.mjs` (persistence), `web-runtime/options-roundtrip-test.mjs` (the menu click path itself, end to end) | Resolved — persistence verified; found and fixed the Detail=High blanking bug; the click path is now driven, not just seeded |
| ✅ **Campaign / single-player missions** | `-campaign` flag; USA01 verified end-to-end | see the note below | Resolved — was a doubled map path, not campaign |
| ✅ **Save / load UI** | storage fixed (`/gxuser` IDBFS, flush on save); the **UI** is now driven end to end in a real match by `web-runtime/save-load-test.mjs` | `MAP='Maps\Alpine Assault.map' GX_BUILD_DIR=build/shrunk-audio-only PORT=8195 node scripts/serve-game.mjs` then `CAPGPU=1 node web-runtime/save-load-test.mjs http://127.0.0.1:8195/ 480000` | Resolved (task D1) — save half asserted by a real `.sav` appearing (~1.34 MB, 5 consecutive runs); load half by **two** oracles: `Save/<map>.map` appearing *and* the `logic.frame` gauge stepping backwards (522 → 287) then resuming near the saved frame (~321), which the engine field added since now makes provable. Still does **not** diff the restored **world** (unit positions, resources) — no engine signal exposes that; `SESSION-RECORD-2026-08.md` §2 |
| ✅ **Replay menu UI** | **driven end to end 2026-08-08** — `web-runtime/replay-menu-test.mjs`, gated in `CI_HEAVY` after the determinism gate (reuses its fingerprint-checked replay cache) | `CAPGPU=1 node web-runtime/replay-menu-test.mjs` — oracle `replay.crc_compared` 0-before/`>0`-after the LOAD REPLAY click; playback visually confirmed ("Press F to toggle Fast Forward") | Resolved — the spec's oracle and both corrections held; a third correction found by the first run (the §3 table omits the top-level flyout step, `SESSION-RECORD-2026-08.md` §4) |

### Campaign: ✅ works (task #27)

Campaign used to be unreachable for testing — it lives behind shell menu buttons, and
synthetic clicks register hover without activating SDL buttons. The `-campaign` flag starts a
mission directly:

```bash
MAP='maps\USA01.map' EXTRA='-campaign' PORT=8144 node scripts/serve-game.mjs
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8144/ /tmp/campaign.png 160000
```

**USA01 runs correctly**: 1036 objects, 9 players, camera on the armour column, populated
radar, full HUD, `$11800`.

**It was never a campaign bug.** The first attempt showed a black world with a working HUD and
a running clock. A probe gave `objects=0`, camera at the map-origin default, and
`map="maps\USA01\USA01\USA01.map" exists=0` — a **doubled path**.
`ConvertShortMapPathToLongMapPath` expands the short form `<dir>\<Name>.map` into the on-disk
`<dir>\<Name>\<Name>.map`, but did it unconditionally, so an already-long path got the
convention applied twice. `DEBUG_CRASH` compiles out of a release build, so there was no error
— just a black screen that looked exactly like a rendering or camera fault.

Two lessons worth keeping:
- The **differential test** is what cracked it: loading the same map through the *plain
  skirmish* path failed identically, which ruled out the campaign branch in one capture.
- A silent black screen with a live HUD and advancing clock now means **"the map did not
  load"**, and the engine says so (`[MAP] no objects in the world`). The expansion is also
  idempotent now, so both path forms work.

---

## 1b. Lifecycle: backgrounding a tab

- ✅ **WebGL context loss is now detected** (`platform::present()` via `cmake/dx8.cmake`'s
  generated seam). Mobile browsers revoke the context routinely once a tab has been
  backgrounded; every GL call afterwards is a silent no-op, so the game kept running and
  "rendering" into nothing — a black canvas with no diagnostic, almost certainly the old
  *render-loop-dies-on-background* report. It cannot be recovered transparently (that means
  re-uploading every texture, buffer and shader, and there is no device-reset path), so the
  page now explains it and offers a reload. `web-runtime/glloss-test.mjs`.
- 🔧 **No sim/render pause while hidden — the clamp is now PROVEN, the premise was about the wrong
  rAF, and the hidden-tab half is not testable headlessly** (`web-runtime/lifecycle-test.mjs`,
  2026-08-05). What this entry used to say: rAF stops when the tab hides, so the loop halts on its
  own and the accumulator clamps, therefore an explicit pause is unnecessary. Measured:
  - ✅ **The clamp holds.** Starving the loop for 15 s (CDP CPU throttle 50×) dropped it from 30.3
    to 8.3 logic frames/s; on recovery it advanced **104 frames in 4 s** where normal progress is
    ~121 and a full payback of the starved wall time would be ~576. Lost time is dropped, not
    replayed — no catch-up burst, as `canUpdateRegularGameLogic` intends.
  - ⚠️ **The premise names the wrong rAF.** While the sim ran at ~30 logic frames/s, the **page's**
    `requestAnimationFrame` was called **0 times/s** — the loop is not driven from the page at all.
    Under `PROXY_TO_PTHREAD` it runs on a worker, and Chrome *does* expose `requestAnimationFrame`
    in `DedicatedWorkerGlobalScope`, so Emscripten uses the real rAF there. Whether a hidden tab
    also stops its **workers'** rAF is the load-bearing question and it stays open.
  - ⚠️ **A hidden tab cannot be reproduced headlessly** — see the trap below. Belongs to
    [`MANUAL-TESTS.md`](MANUAL-TESTS.md) T4, along with the live-multiplayer interaction (lockstep
    peers keep sending while you are hidden, and if workers keep animating the hidden peer becomes
    the bottleneck rather than cleanly stalling).

  ⚠️ **Trap for the next harness: headless Chrome will not hide a tab.** `bringToFront()` on a
  second page leaves the first at `visibilityState: 'visible'` with rAF firing ~60/s, and
  `Page.setWebLifecycleState {state:'frozen'}` returns OK while changing nothing (121 rAF callbacks
  in the 2 s after "freezing"). Withholding the *page's* rAF does nothing either, for the reason
  above — and the first draft of `lifecycle-test.mjs` did exactly that and **passed** a
  no-catch-up-burst assertion measured across a stall that never happened. Starve the loop where it
  actually runs.
- ✅ **`emscripten_proxy_async failed` did not reproduce under focus churn** (2026-08-05). 40 rapid
  cycles of `blur`/`visibilitychange`/`focus` plus synthetic `pointerdown`/`pointerup` on the canvas
  — the events that get proxied to the engine pthread, and what `touch-controls.js` produces —
  yielded **0 aborts and 0 page errors**, with the simulation still advancing afterwards
  (frame 356 → 476). Consistent with the original "test-rig pressure" reading. Note the limit: this
  is **one** engine instance, and the incident happened with several 3.5 GB instances at once, so
  the multi-instance case is untouched by this result.

---

## 1c. Mobile viability: **the heap was never the blocker** — corrected 2026-08-04 ⚠️

This section used to say the wasm heap must exceed the asset bundle, so no phone could ever start
the game. **That was wrong**, and it parked mobile behind an imaginary wall for weeks. What is
below replaces it.

**The heap does not hold the assets.** `file_packager` calls `FS_createDataFile(..., canOwn=true)`,
and MEMFS then does `node.contents = buffer.subarray(start, end)` — it stores a **reference** into
the ArrayBuffer the fetch produced. That buffer is in the **JS heap, not wasm memory**, and the
read-only `.big` archives are never written to, so they are never copied in.

**Measured 2026-08-04** against the real 1295.64 MiB packed bundle (`build/shrunk-audio-only`),
Release engine, real GPU, Alpine Assault skirmish:

| `GX_HEAP_MB` | heap vs bundle | result |
|---|---|---|
| 1024 | 0.79× | full 60 FPS match, sim frame **8822**, 0 aborts |
| 512 | 0.40× | full 60 FPS match, sim frame **8788**, 0 aborts |
| 256 | **0.20×** | full 60 FPS match, sim frame **8780**, 0 aborts |

All three render terrain, HUD, radar, command bar and units — screenshots at `/tmp/heap{1024,512,256}.png`.
A heap **one fifth** the size of the bundle runs the game, which settles it: `GX_HEAP_MB` buys
nothing for asset delivery, and lowering it is not what unblocks mobile.

Reproduce (a heap change is **link-only**, ~15 s — not a rebuild):
```bash
cmake -S engine/GeneralsX -B build/wasm-engine-release -DGX_HEAP_MB=256
cmake --build build/wasm-engine-release --target z_generals
mkdir -p build/heap-test/GeneralsMD && cd build/heap-test/GeneralsMD
ln -f ../../shrunk-audio-only/GeneralsMD/{assets.data,assets.js,cursors.data,cursors.js} .
cp ../../wasm-engine-release/GeneralsMD/GeneralsXZH.{js,wasm} .
# then: MAP='Maps\Alpine Assault.map' GX_BUILD_DIR=build/heap-test PORT=8198 node scripts/serve-game.mjs
#       CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8198/ /tmp/heap256.png 300000
# RESTORE THE TREE AFTERWARDS: -DGX_HEAP_MB=3584, rebuild, and re-link the bundle (below).
```

⚠️ **Two limits on the numbers above, stated rather than buried.** Each run is one map, one human
player, ~8800 frames (~5 min) — a 4-player battle with heavy unit and particle counts will want
more heap than a quiet skirmish, so 256 MiB is "enough for this scenario", **not** a proven floor
for all play. And this is desktop Chrome: it shows the heap requirement is decoupled from the
bundle, **not** that a phone will grant what remains.

### The real memory cost, and where mobile is actually blocked

The bundle still occupies RAM — just not wasm RAM:

- **~1× for the whole session** (1.27 GiB), because MEMFS holds references into that buffer.
- **~2× transiently during download** — **FIXED 2026-08-05.** `fetchRemotePackage()` pushed every
  streamed chunk into a `chunks[]` array, then allocated a **second** full-size `Uint8Array` and
  copied them into it, with both live during the copy. `web/game-html.mjs` now streams the bundle
  itself into one buffer preallocated from `Content-Length` and hands it over via
  `Module.getPreloadedPackage`, which makes `file_packager` skip its own fetch. Measured peak Pss
  over the whole Chrome tree, throttled to 60 MB/s: **3.10 GiB → 1.66 GiB.** Page-side only, no
  engine or CMake involvement. Tools: `scripts/mem-peak.mjs`, `scripts/memtest-bundle.html`.

⚠️ **Do not benchmark this over localhost.** Unthrottled, the two paths measure the same (2.83 vs
2.78 GiB) and the fix looks worthless. Localhost delivers faster than the JS reader drains, so
Chrome buffers ~1.25 GiB in the network service — a transient the same size as the copy being
removed, overlapping it. A run that keeps **nothing at all** still peaks at 1.57 GiB, which is how
we caught it; `cache: 'no-store'` changes nothing, so it is backpressure, not the HTTP cache. The
throttled column is the one that describes a phone. Full numbers in
[`ASSET-SIZE.md`](ASSET-SIZE.md#why-this-still-matters-mobile).

After that, the remaining question is whether a phone will hold ~1.3 GiB of asset buffer plus a
small heap. If not, the levers are the ones that were always real: a **smaller archive subset** for
a mobile bundle, or **on-demand reads** so the bundle is never fully resident.

### The framing that makes this obvious: we replaced the disk with RAM

Zero Hour's retail minimum was **128 MB of RAM**, while shipping **3.28 GB** of `.big` archives —
a 25:1 storage-to-memory ratio, because the archives stayed *on the disk* and the engine read from
them on demand. **The engine still works exactly that way.** `ArchiveFile`/`FileSystem` read
per-file, and the measurement above is the proof: the working set fits in **under 256 MiB**, the
same order as 2003 hardware managed.

So `assets.data` is not a working set — **it is the hard drive, copied into memory.** We pay
1.27 GiB not because the game needs it, but because the delivery mechanism makes "storage" and
"memory" the same pool. That reframes on-demand reads from an optimisation into a **restoration of
the original architecture**: put a storage-backed FS under `ArchiveFile` and resident RAM should
fall back toward the working set.

Note a third pool while budgeting: textures are uploaded to **WebGL**, so they live in GPU/browser
memory, not the wasm heap — part of why 256 MiB suffices.

### On-demand reads: viable, but NOT the way this section first said

⚠️ **This subsection over-claimed when first written on 2026-08-05 and is corrected here the same
day.** It said "the blocker is NOT real". Two different claims were tangled:

- **Capability** — can the engine thread open and use a sync OPFS access handle? **Yes**, measured,
  and the evidence below stands.
- **Placement** — does a `read()` syscall's handler run on that thread? **No.** §1c's original
  sentence was *right* about this. Measured with `scripts/opfs-probe/fsthread-probe.cpp`: a device
  registered from the engine thread is invisible to `open()` (the legacy FS is JS-side with
  per-thread state, so the node does not exist where the syscall is serviced), and when the device is
  registered from the main thread the read handler reports `MAIN BROWSER THREAD (Window)` with
  `sync OPFS handles reachable: NO`.

**Built on this 2026-08-05 — see "Which fix is open" below for what shipped and what it measured.**

**Consequence: a drop-in JS filesystem backend for OPFS is not viable in this build**, and neither is
hiding a proxy behind the FS layer — the main thread is forbidden to block, so `Atomics.wait` is
unavailable exactly where the handler runs. On-demand reads are still open, but one layer up: at the
**engine's file layer**, where the caller is the engine thread and blocking is legal. That is the
approved design — see
[`docs/superpowers/specs/2026-08-05-opfs-ondemand-reads-design.md`](superpowers/specs/2026-08-05-opfs-ondemand-reads-design.md).

The capability evidence, with the engine's own threading model (`-pthread -sPROXY_TO_PTHREAD`,
nothing else in the picture):

```
[probe] main() thread: is_main_browser_thread=0 is_main_runtime_thread=0
[probe] engine-thread global scope: DedicatedWorkerGlobalScope
[probe] createSyncAccessHandle present on engine thread: YES
[probe] OPEN on engine thread: OK (file 33554432 bytes)
[probe] BLOCKING SYNC READ on engine thread: OK — 33554432 bytes in 23.1 ms (1385 MB/s), mismatched chunks=0
[probe] MAIN BROWSER THREAD open: REFUSED — TypeError: fh.createSyncAccessHandle is not a function
```

Run it with `source ~/emsdk/emsdk_env.sh && node scripts/opfs-probe/run.mjs`.

Four things that result establishes, and they are not the same claim:

1. `main()` runs in a `DedicatedWorkerGlobalScope`, so the engine thread **is** a worker.
2. Sync access handles exist and open there. On the main browser thread the method does not even
   exist — which is why the premise mattered, and why checking *which* thread was decisive.
3. **Reads through an already-open handle work while the engine thread is blocked inside wasm**,
   with no event loop turn available. That is the shape an archive read has — but note it is the
   shape of a read issued *from the engine thread*, which is not where the FS layer runs (above).
4. Throughput is not the constraint: **1385 MB/s** in 64 KiB chunks, bytes verified.

**What remains genuinely awkward** (a design question, not a blocker): `createSyncAccessHandle()` is
async, so handles must be opened *before* the engine starts blocking — during startup. The probe
sidesteps this with `-sASYNCIFY` to yield, which a shipping engine would not do. ~25 `.big` archives
means ~25 handles opened once at boot.

**Answered 2026-08-05 while building this:** a sync access handle does take an *exclusive* lock, and
a second tab's attempt fails with `NoModificationAllowedError` — but an async `getFile()` + `slice()`
read of the same file succeeds while the lock is held, so the I/O worker falls back per file and the
second tab is slower rather than broken. Both tabs verified booting and reading
(`web-runtime/opfs-worker-test.mjs`, `web-runtime/opfs-archive-test.mjs`). **Testing trap:** two
Playwright *contexts* are two storage partitions, so a "second tab" in a fresh context gets its own
empty OPFS and acquires the handle happily — the case must be two pages in ONE context. iOS Safari
is still untried.
- **`FS.createLazyFile`** (sync XHR range requests, fetch-on-read) — plausible for the
  HTTP-hosted bundle since the engine runs on a worker, but it does not help the BYO path at all,
  and fetched chunks still accumulate in RAM.
- **Smaller mobile archive subset** — no architecture risk, just a smaller game. Also the way to
  *decompose* the mobile question: a menu-only bundle separates "does the engine and touch input
  work on this phone at all" from "can this phone hold the assets" (see
  [`MANUAL-TESTS.md`](MANUAL-TESTS.md) T1/T2).

**Lesson worth carrying:** the false claim was load-bearing — it was quoted in
`cmake/emscripten.cmake`, `ASSET-SIZE.md` and here, and it justified both the 3.5 GB constant and
the entire framing of the asset-shrink work. It survived because it was plausible, repeated, and
never tested; **one 15-second relink refuted it.** When a documented constraint is blocking a whole
tier, price the experiment that would disprove it before planning around it.

### Which fix is open

- **On-demand OPFS reads, BYO path** — ✅ **DONE 2026-08-05** (`?opfs=1`). Not as a filesystem
  backend, which is not possible in this build (above), but at the engine's file layer:
  `OpfsFile : LocalFile` reads through `dx8wasm_opfs_read`, which blocks the engine thread on the
  wasm heap's own shared memory while `web/opfs-io-worker.js` — the only thread holding OPFS sync
  handles — serves ranged reads. Measured on the retail set (1.11 GB, 14 archives, boot to menu):
  archive bytes resident in the heap **1133 MiB → 0**, browser-tree Pss **1892 → 807 MiB**, with
  **208.8 MiB actually served through OPFS** and the simulation stepping. Gated by
  `web-runtime/opfs-archive-test.mjs` on `opfs.read.count`, not on booting — the fallback boots too.
  Full execution record, including five places the plan was wrong:
  [`RESULTS-2026-08-05-opfs-ondemand-reads.md`](RESULTS-2026-08-05-opfs-ondemand-reads.md).
  - **Still open: the bundled `assets.data` path.** It needs a one-time streaming import into OPFS
    before it can benefit, whereas BYO already had the files there. The default dev bundle therefore
    still holds its archives in RAM.
  - **Three findings worth keeping**, each of which only surfaced by running the whole stack:
    (a) a **zero-byte placeholder** per archive must remain in MEMFS, because archive discovery is a
    `*.big` glob over the filesystem — remove the names and no archive is ever opened, which
    presented as "14 OPFS handles open, zero reads, engine never reaches the simulation";
    (b) **small reads must be buffered** — the archive-table parse reads one byte at a time
    (`StdBIGFileSystem.cpp:591`), which unbuffered is ~370 reads/s on the async fallback and looked
    exactly like a hang; diagnosed by reading the live control header (`length=1`, offset creeping
    1700→3049, epoch advancing), which is why `window.__gxOpfs.addr` is published;
    (c) **a wasm-heap size delta cannot measure this** — `-sINITIAL_MEMORY=3.5G` with
    `ALLOW_MEMORY_GROWTH=0` means `byteLength` is 3584 MiB on both paths, so resident bytes and Pss
    are the metrics.
  - ⚠️ **Untested:** iOS Safari, and any phone at all — the Pss figure is desktop Chrome.
- **`FS.createLazyFile`** (sync XHR range requests, fetch-on-read) — plausible for the
  HTTP-hosted bundle since the engine runs on a worker, but it does not help the BYO path at all,
  and fetched chunks still accumulate in RAM.
- **Smaller mobile archive subset** — no architecture risk, just a smaller game. The pragmatic
  first step: measure how small the archive set can get and still boot a skirmish.

⚠️ Still not confirmed on a real device; the 1 GB result above only shows the engine starts.

---

## 1d. Input: all three defects explained and fixed ✅

Both original defects were found while building the CDP click and touch gates and are recorded
in full — with their A/B tables — in [`INPUT-WALL-wasm.md`](INPUT-WALL-wasm.md). Both are now
**explained and fixed**: the check-box tap was a mobile blocker (`MouseEvent`s are invisible to
SDL3, which binds pointer events), and the eaten first click was a hidden-menu reveal gate that
only a teleporting synthetic pointer can hit. Neither was dismissible as a rig artifact, and
neither turned out to be what it first looked like.

- ✅ **`clickAt()`'s wall-clock hold — FIXED 2026-08-04.** The 60 ms hold existed to put DOWN and
  UP in *different engine frames*; on a loaded machine one frame can exceed 60 ms and the pair
  collapses into a single frame. That was the ~1-in-4 flake, and it failed only at **check
  boxes** — the exact signature predicted, since a push button latches on DOWN and survives a
  collapsed pair. `scripts/cdp-input.mjs` now waits on presented frames via `rAF`, with a
  wall-clock ceiling so a throttled tab cannot hang a harness and the old ms sleep as a fallback
  when the page cannot be evaluated (`cdp-input-test.mjs`, 25 assertions, covers all three paths).
  **Verified on the real engine:** `options-roundtrip-test.mjs` 5/5 with the check box actually
  toggling (`UseAlternateMouse no->yes`), every run under GPU contention from a second capture,
  plus six clicks per `save-load-test.mjs` run through menus, listbox rows and modal confirms.
  Read as good confidence rather than proof: at a ~1-in-4 flake rate, 5 consecutive passes leave
  ~24% residual, 10 would leave ~5.6% (`SESSION-RECORD-2026-08.md` §6 has the loop).

| Item | Where | How to verify | Risk |
|---|---|---|---|
| ✅ **The first click of a fresh session is eaten** — EXPLAINED and fix APPLIED 2026-08-01 | shell menu boots hidden and reveals only after ~20 px of pointer **movement** (`web/touch-controls.js`'s "first-tap trap" documents the same gate); a teleporting synthetic pointer never wakes it | `PRIME_VIA` knob in `options-roundtrip-test.mjs`: `motion` passes, `none` fails at the OPTIONS step, same Release build. **`motion` is now the default** — the harness no longer spends a click | Mechanism closed; **user impact deliberately NOT claimed**. Movement — not a press — is what wakes the menu, which is established. Whether a real session's first click/tap can land before 20 px of incidental travel has occurred was *not* measured, so this is not asserted to be harness-only. A real mouse's approach trail and `touch-controls.js`'s periodic wake-`mousemove` may mask it entirely; that is untested |
| ✅ **A check box never registers a touch tap** — FIXED 2026-07-31 | `web/touch-controls.js` emitted `MouseEvent`s only; SDL3's Emscripten backend binds **pointer** events (`Emscripten_set_pointer_event_callbacks`) and never listens for `mousedown`/`mouseup`, so the engine could not see them. `emit()` now dispatches the pointer event *and* the mouse event, as real browser input does. | `web-runtime/touch-gadget-test.mjs` — the check-box tap is now a **gated assertion**, not a diagnostic | Closed — was high for mobile |

**First click — EXPLAINED 2026-08-01.** Three hypotheses were tested and **refuted**:
insufficient hover frames (450 ms — ~27 frames — of stationary hover still failed, as did a
15-event ~840 ms approach trail), canvas focus (`document.activeElement` was already the
canvas; explicitly focusing it changed nothing), and a per-click defect (every *later* click
works). The fourth hypothesis — the main menu boots **hidden** and waits for roughly 20 px of
pointer *movement* before playing its reveal transition, so the session's first click is spent
waking the UI rather than being eaten — was tested via a `PRIME_VIA` knob added to
`options-roundtrip-test.mjs` (same design as `TOGGLE_VIA` below): `PRIME_VIA=motion` (200 px of
travel, zero button presses) **passes**; `PRIME_VIA=none` (no priming at all) **fails** at the
OPTIONS step on the same build. Movement alone being sufficient, with no click involved,
confirms it is a reveal gate, not a swallowed click. Full A/B and commands in
`INPUT-WALL-wasm.md`'s "RESOLVED 2026-08-01" section.

**Still open:** this is a genuine UX defect, not just a rig artifact — a real user's first
click or tap on a freshly loaded page is spent waking the UI the same way, worst on mobile
where there's no incidental pointer motion before a first tap. Fixing the shell (or switching
the harness's priming workaround from a throwaway click to idle motion) is separate, reviewed
work — not done as part of settling this question.

**Possible connection, not tested:** the check-box fix below turned up a mouse-event-vs-
pointer-event asymmetry — a native CDP click produces both event families, while an in-page
synthesized event produces only whichever one it constructs, and the engine's SDL3 backend
reads pointer events, not mouse events. Every experiment run against the first-click question
so far has used native CDP `Input.dispatchMouseEvent`, so it has never been in a position to
show this asymmetry even if it were relevant. This does not resolve or explain the first-click
defect — the reveal-transition hypothesis above still fits the evidence better — but it is an
untested gap in the experiments run to date, worth ruling out before trusting them as
conclusive. See `docs/RESULTS-2026-07-31-telemetry-verification-program.md` **EW-18**.

**Check box — SOLVED 2026-07-31.** The cause was the event **type**, not its timing or trust:
`touch-controls.js` dispatched `MouseEvent`s, and SDL3's Emscripten backend binds
`pointerdown`/`pointermove`/`pointerup` only (`Emscripten_set_pointer_event_callbacks` in
`SDL_emscriptenevents.c`) — it never listens for `mousedown`/`mouseup`, so the engine could not
see them at all.

Settled by A/B rather than argument: `options-roundtrip-test.mjs` gained a `TOGGLE_VIA` knob that
actuates the same check box, at the same coordinate, with the same 40 ms nudge and 60 ms hold,
changing only the constructor. `TOGGLE_VIA=mouseevent` fails; `TOGGLE_VIA=pointerevent` passes.
Both are untrusted and in-page, which also rules out `isTrusted` as the discriminator. The knob
stays in the gate so the claim is re-runnable.

`emit()` in `touch-controls.js` now sends the pointer event *and* the mouse event, as real
browser input does — the engine reads the former, page-level listeners use the latter. The
check-box tap in `touch-gadget-test.mjs` is now a **gated assertion**.

**Still unexplained, deliberately not guessed at:** why push-button taps activated even while
this path emitted `MouseEvent`s only. SDL's own touch→mouse synthesis is the obvious candidate,
but `touch-controls.js` calls `stopImmediatePropagation()` on the touch events precisely to
suppress it, so that cannot be the answer. Worth resolving before relying on any second input
path that nobody has characterised.

**Superseded record of how it looked before the cause was known.** Push-button taps activate first-try (4/4 on OPTIONS, then ACCEPT); the
`UseAlternateMouse` check box did not toggle across 4 attempts, including a timed two-motion
nudge that reproduced the classic "hover fires, click doesn't" symptom. This is **not** an
engine check-box bug: `options-roundtrip-test.mjs` flips that same check box at that same
coordinate (266, 372) with native CDP input, and that gate is green. What differs is the event
*shape* `touch-controls.js` synthesizes — untrusted `new MouseEvent`, `detail` unset, and a
**zero-gap** `mousedown`/`mouseup` — where `clickAt()` deliberately separates press from
release by 60 ms precisely so the gadget state machine observes DOWN and UP in *different*
engine frames. A push button latches on DOWN and completes on UP, so it may survive a
same-frame pair; a check box appears not to.

---

## 2. Genuinely missing — not built ❌

### A bundle over ~2 GB silently loses half its data ❌ **found 2026-08-06**
`file_packager` splits a large bundle into `assets.data` + `assets_1.data` (+ `assets_1.js`), and
it warns while doing it: *"file packager is splitting bundle into 2 chunks"*. But
[`web/game-html.mjs:98`](../web/game-html.mjs) injects **only `assets.js`**. The second chunk is
never loaded, so the data it holds is simply absent and the engine dies during init.

Measured: a 2031 MB `IN_GAME=1 MOVIES=1` bundle reported `[gx] assets 100%`, logged
`WW3D::Init() returned: 0`, and then produced **zero telemetry spans** at 20 s, 55 s and 120 s —
never reaching the simulation. A 1467 MB single-chunk bundle on the *same engine* reached the shell
menu at 60 FPS in 7 s. Evidence:
[`img/2026-08-06-split-bundle-dead.png`](img/2026-08-06-split-bundle-dead.png).

Why it has not bitten before: the shipped bundle is 1.27 GiB, under the threshold. It bites the
moment anyone adds the full movie set, or full art plus speech.

**Fix:** have `game-html.mjs` inject every `assets_N.js` the build produced (or make
`pack-assets.sh` fail loudly on a split rather than emitting a bundle that cannot load). Either
way, a silent 100% progress bar in front of missing data is the part to remove.

### Cinematics do not reach the player ❌ **found 2026-08-06**
The intro never plays in a live tab even with the movies correctly packed — see
[`VIDEO.md`](VIDEO.md) for the measurement and the two unexamined candidate causes. The decode
path passes its headless test, so this is a "works in isolation, absent in the product" gap rather
than a broken decoder. Consequence for distribution: the BYO onboarding wizard does **not** offer
cinematics ([`superpowers/specs/2026-08-06-byo-onboarding-wizard-design.md`](superpowers/specs/2026-08-06-byo-onboarding-wizard-design.md) D6).

#### Turning the movies back on once it plays — the exact recipe (written 2026-08-07)

Recorded now, while the reasons are fresh, so whoever fixes the decoder does not have to
re-derive the design. **Players will not need to re-import everything**: the wizard's Manage screen
already offers "Change what is installed", and `ingest()` already merges into an existing manifest
rather than replacing it (the repair path uses exactly that). So this can be a later, additive step.

- [ ] **Do NOT simply add the movie directories to `LOOSE_DATA_DIRS`** in `web/byo-assets.js`. That
      list is copied **unconditionally, on every run including every repair** — which is correct for
      Cursors/WaterPlane/Scripts at ~700 KB combined, and would drag **282 MB through every repair**
      for movies. This is the trap; it looks like a one-line change and is not.
- [ ] Make cinematics a **selectable group** instead, alongside `music` and `speech`
      (`web/byo-groups.js`). Groups currently list `.big` archive names and movies are loose
      directories, so `GROUPS` needs a `loose: [...]` field (or equivalent) and `archivesFor()` a
      matching accessor.
- [ ] Gate the copy on the selection in `ingest()`, and extend `opts.only` to understand loose
      entries — today it filters archive **names** only, which is why an incremental "just add the
      movies" cannot be expressed yet.
- [ ] The size arithmetic is already done: `scanFolder()` counts `bikCount` / `bikBytes` today
      precisely "so a later step can tell the player what was found". Wire those into the content
      step's total.
- [ ] **Flip the assertion.** `web-runtime/byo-ingest-test.mjs` currently asserts
      `Data/Movies` is **not** imported. That check is the thing that will notice if this is
      half-done, so change it deliberately rather than deleting it.
- [ ] `scripts/pack-assets.sh` needs nothing — `MOVIES=1` already preloads `Data/Movies` and
      `Data/English/Movies`.
- [ ] Re-check the size claim in the wizard copy: with cinematics the "Full game" preset grows by
      ~282 MB, and [`ASSET-COMPLETENESS.md`](ASSET-COMPLETENESS.md) plus the design's honesty rules
      (D6) both need updating in the same commit.

**Why it was cut rather than shipped with a warning:** the wizard's whole proposition is that the
size it quotes can be trusted. An option costing 282 MB that does nothing makes every other number
on that screen less believable, so the group was removed rather than footnoted. That reasoning
expires the moment the videos play.

### Mobile / touch controls (part of task #26)
- ✅ **Built** — `web/touch-controls.js`, a port of the device-tuned iOS/Android translator
  (`Generals-Android` fork: `SDL3GameEngine.cpp` + `docs/port/TOUCH_CONTROLS.md`). The engine
  consumes only mouse events (`SDL3Mouse.cpp` ignores finger events), so the layer translates.
  **Note the stock scheme is LEFT-button-centric** — left selects *and* commands, right
  deselects — not the modern right-click-to-order convention:

  | Gesture | Sends | Does |
  |---|---|---|
  | tap | hover, then left click | select / command / press a button |
  | drag | left drag from the press point | selection box |
  | hold 600ms | right click | deselect |
  | two-finger drag | right-button drag | camera scroll (engine's native RMB scroll) |
  | pinch | wheel ticks (1 per 3% separation) | zoom |

  Pan and pinch are mode-locked (mutually exclusive per gesture) — running both at once is
  unusable, because panning fingers never hold their separation and pinching fingers never
  hold their centroid.

- Gesture→event mapping verified by `web-runtime/touch-test.mjs` (27/27, real multi-touch
  through CDP): the mode lock, a cancelled touch emitting no click, and that a long press
  emits **no** stray left click — which in this scheme would issue an unintended order.
- ⚠️ **Needs a real device to judge feel.** The tunables came from Android/iOS hardware, but
  a browser adds its own latency and the canvas is letterboxed, so they may need adjusting:
  `LONG_PRESS_MS` (600), `PINCH_STEP_RATIO` (0.03), `PAN_GAIN` (1.0), `EDGE_SCROLL_FRAC`
  (0.015), `GESTURE_THRESHOLD` (12 CSS px ≈ 3 mm). `?touchdebug=1` shows an overlay naming
  each recognised gesture, which makes reporting back easy. `?touch=1` forces it on for
  DevTools emulation; `?touch=0` disables it.
- Also unaddressed: on-screen command buttons for actions that need a keyboard on desktop.

---

## 3. Multiplayer 🔧

- ✅ **4-player transport verified** — `web-runtime/mp-mesh-n.mjs` (26/26): full-mesh formation,
  broadcast fan-out from every peer, every ordered joiner↔joiner unicast pair, and drop/rejoin.
  This is what surfaced the phantom-peer bug in §0.
- ✅ **Real 3- AND 4-player in-game matches, driven through the lobby GUI**
  (`web-runtime/mp-lobby-n.mjs`, 2026-08-05). N engine instances go Main Menu → MULTIPLAYER →
  NETWORK → LAN lobby → host CREATE GAME → joiners rename and JOIN → ACCEPT → PLAY GAME, and end up
  in one match. Host lobby confirmed showing `emscripten` + `joiner2` + `joiner3` on Dogs of War (4).
  Oracles, none of which the shell can fake:

  | | N=2 | N=3 | N=4 |
  |---|---|---|---|
  | `logic.frame` reset (shell value → ~0) | 1769, 2094 | 1584, 1905, 2239 | 1464, 1674, 1943, 2194 |
  | match traffic on port 8088 (datagrams) | 367, 242 | 568, 183, 184 | 488, 126, 125, 127 |
  | lockstep spread (frames) | **2** | **27** | **11** |
  | mesh in-game | `[1,1]` | `[2,2,2]` | `[3,3,3,3]` |
  | desync reports | 0 | 0 | 0 |

  - a match START is a **backwards step in `logic.frame`** — starting a game resets `TheGameLogic`;
  - the **port** says which screen an instance is on (8086 lobby, 8088 match), with no reference to
    any pixel;
  - the spread is comparable only *after* the reset, since each instance's counter otherwise starts
    at its own boot.

  Two traps cost most of the build and are written up in the harness header. **`logic.frame`
  advancing is NOT evidence of being in a match** — the shell runs a game world too, so the first
  version passed "advanced > 150 frames" on all three instances while every one of them sat in the
  submenu. And **the default LAN map is a 2-player map**, so a third player has nowhere to sit; the
  harness seeds `Map` into `/gxuser/Network.ini` (read when the game is *created*, so no reload is
  needed) with a 4-slot map.

  What a machine still cannot judge is whether a long match *feels* right — that stays in
  [`MANUAL-TESTS.md`](MANUAL-TESTS.md) T5, now narrowed to feel and drift over minutes rather than
  "does it work at all".
- ✅ **Reconnect under real packet loss — tested, and it found a real defect**
  (`web-runtime/mp-loss-test.mjs`, 2026-08-05). Loss is injected in `web-mp/signaling.js` via
  `window.gxNetLoss = {in,out}` (test-only, default 0, binary frames only so keepalive ping/pong is
  affected too while JSON control frames stay intact). Five phases, and every rung of the recovery
  ladder has now been observed:
  - 🐛 **Moderate loss tore down a working link.** At 30% inbound loss the host declared the channel
    dead inside 14 s and re-dialled it — while **221/300 game datagrams were arriving on that same
    channel**. Cause: `_kaMisses` was only cleared by a *pong*, and a keepalive round trip needs
    both the ping and the pong to survive, so at 30% per-frame loss one succeeds ~49% of the time
    and three consecutive misses is likely. **Fixed:** any inbound frame now counts as proof of
    life, so "dead" means "nothing at all is arriving". A true blackout still trips it (phase 3
    below), and `mp-mesh-n`'s drop/rejoin still passes 26/26, which is the check that real death
    detection survived. Asymmetry note: if our sends stop reaching *them*, they declare death and
    re-dial from their side, so the two-way case is still covered.
  - ✅ **A 24 s blackout runs the ladder and recovers** — the lobby reports the loss, a re-dial
    brings the channel back, and 100/100 datagrams flow again in **both** directions.
  - ✅ **ICE restart (ladder phase 1) actually works — first time observed.** It only ever runs on
    the *initiator*, which is the host, so blinding the joiner (the obvious way to write this test)
    always skips to re-dial and phase 1 stays untested — exactly why it had never been seen. With an
    8 s brownout on the **host** instead: `ICE restart on 10.77.0.2 recovered the link.`, zero fresh
    channels. The lobby now names the rung in its status text rather than reporting the same
    "restored" for both paths, so a future run can tell them apart without inference.
- ✅ **Static-host MP can now use a broker you control** (2026-08-05). `build-static.mjs` had no way
  to point a static export at `web-mp/broker-server.mjs`, so it fell back to three free public MQTT
  brokers — the documented workaround was to hand-edit the emitted page. Now `BROKER=wss://…/mqtt`
  bakes it in and `BROKER_ONLY=1` **removes** the public fallbacks, so nothing you do not control is
  contacted (at the cost of no backup — the build prints which mode it used, warns on a `ws://` URL
  an https page could never reach, and refuses `BROKER_ONLY=1` without `BROKER`).
  `web-runtime/static-broker-test.mjs` (heavy list) verifies it end to end and is careful about the
  oracle: a mesh forming only proves *some* broker worked, so it builds with the public list removed
  **and** asserts the broker's own topic log saw the room (`GX_BROKER_VERBOSE=1`, off by default
  because a room key is an invite secret). Serves `dist/` with no COOP/COEP, as a real static host
  does, so the COI service worker is exercised too — `crossOriginIsolated` asserted true. See
  [`DISTRIBUTION.md`](DISTRIBUTION.md).

---

## 4. Distribution (task #26)

- ✅ **Release engine builds** — every deployment before this shipped a **Debug** wasm, because
  `build-engine.sh` hardcoded `-DCMAKE_BUILD_TYPE=Debug` and nothing said so. With BYO-assets
  removing the game data, the engine *is* the download:

  | | wasm | gzipped | FPS |
  |---|---|---|---|
  | Debug | 74.6 MB | 23.51 MB | 24–35 |
  | **Release** | **8.6 MB** | **3.14 MB** | **60** |

  ```bash
  BUILD_TYPE=Release scripts/build-engine.sh z_generals
  GX_BUILD_DIR=build/wasm-engine-release BYO=1 node scripts/build-static.mjs
  ```
  Debug remains the default and keeps `build/wasm-engine`, so every harness is unaffected.
  Release is capture-verified (menu + full skirmish, 60 FPS, no console errors) — it has broken
  here before (`.scb` stall `f09509f9c`; `wasm-opt` on `-O3`+DWARF `ae0fe4505`).
  `build-static.mjs` now warns when packaging a >20 MB wasm.

- ✅ **Static build no longer looks deployable when it isn't** — the default `assets.data` symlink
  now warns loudly, and `COPY_ASSETS=1` materialises the real file. Most upload paths silently
  skip a symlink or upload a few bytes of path text, and the site then 404s on boot.
- ✅ **BYO OPFS → engine-FS mount verified** (`web-runtime/byo-mount-test.mjs`) — the half that
  runs on *every* launch, including nested paths. It could **never have worked** before this
  session: it is built entirely on `Module.FS`, which was not exported (see §0).
- ✅ **First-run onboarding wizard, done 2026-08-06** — replaces the old one-button picker with a
  browser-capability check, folder selection, a content step (Skirmish / Full game, sizes measured
  from the player's own copy — no "Everything" preset; cinematics were cut, see below), a review
  step, the import, and a boot-time verifier (`.gx-manifest.json`, byte-size check) that repairs
  rather than re-imports on drift. Installs made before the wizard shipped are adopted, not
  re-imported. Design: [`superpowers/specs/2026-08-06-byo-onboarding-wizard-design.md`](superpowers/specs/2026-08-06-byo-onboarding-wizard-design.md).
  Gated in CI (fast path: `byo-groups-test.mjs`, `byo-manifest-test.mjs`, `byo-probe-test.mjs`,
  `byo-scan-test.mjs`, `byo-ingest-test.mjs`, `byo-handle-test.mjs`, `byo-wizard-nav-test.mjs`,
  `byo-wizard-steps-test.mjs`, `byo-repair-test.mjs`, `byo-manage-test.mjs`,
  `byo-opfs-default-test.mjs`; heavy path: `byo-packaging-test.mjs`, `byo-boot-test.mjs`,
  `byo-mount-test.mjs`).
- ✅ **The wizard boots straight into the game — no reload, done 2026-08-27.** Every completed
  flow (folder install, repair, adoption, and the single-file `.gxpkg` import) used to end in
  `location.reload()`, relying on the *next* boot's manifest read to pick up what was just
  written. That cost every player an extra reload and, worse, threw away the click that unlocks
  audio (a user gesture is required to resume an `AudioContext`, and `location.reload()` spends
  it on nothing). `decideAndPrepare` now re-reads and verifies the manifest the wizard just wrote
  and mounts it in the same page — the `.gxpkg` route no longer needs its own "Reload and play"
  screen and lands on the same `ready` step the folder flow always used. Any result that doesn't
  verify falls back to the old reload rather than boot from something unconfirmed. All four
  routes (folder, `.gxpkg`, adopted legacy install, no-wizard fallback) are covered end to end in
  `byo-boot-test.mjs`, asserting both that the engine actually reached `main()` and mounted the
  file, and that no reload occurred (a page-scoped marker that a reload would destroy).
- ❌ **The Manage screen has no in-game entry point.** `GXByo.openManage()` is implemented,
  tested (`web-runtime/byo-manage-test.mjs`) and shipped in the BYO dist — change what is
  installed, run the opt-in deep contents check, delete everything — but **nothing calls it**.
  Reaching it today means typing `GXByo.openManage()` in the console. The missing half is an
  options-menu item inside the engine (a `.wnd` layout entry plus its callback), which is
  engine-side C++ work and was deliberately left outside the wizard branch. Until it exists, the
  re-entry half of spec D2 ("Manage game data" reopens the wizard) is API-only.
- ⚠️ **The folder picker itself is still manual** — it needs a real user gesture and a real
  install, so it cannot be automated. Verify: `BYO=1 node scripts/build-static.mjs`, serve, run the
  wizard, import your Zero Hour folder, confirm it boots. A human should also walk the full flow
  cold — see [`MANUAL-TESTS.md`](MANUAL-TESTS.md) T7.

---

## 4b. Asset size — the 2 GB (see [ASSET-SIZE.md](ASSET-SIZE.md))

**Status 2026-08-04: shrunk to 1.27 GiB and signed off.** `AUDIO=1 TEXTURES=0
scripts/shrink-assets.sh` took the bundle 2.10 GB → 1.27 GiB (−666 MiB); the user played a full
game on it and accepted the audio and visuals, and **explicitly declined the remaining size
levers**. Do not re-open this as an optimisation task without being asked. The one lever still
untried and untested is *downscaling* the 418 MB that is already `.dds` (~310 MiB at half size) —
recompressing them to DXT aborts in `WW3D::Init`, root cause in `SESSION-RECORD-2026-08.md` §5.

The numbers below describe the **original** 2.0 GB bundle and are kept because the analysis of
where the bytes are is still what matters: **it is not made of features — it is made of
uncompressed encodings**, so stripping campaign or videos saves essentially nothing.

| | MB | |
|---|---|---|
| `.wav` | 817.9 | raw PCM ← biggest lever |
| `.dds` | 417.8 | already compressed |
| `.w3d` | 356.7 | models |
| `.tga` | 253.3 | uncompressed ← second lever |
| `.mp3` | 183.1 | already compressed |

- ✅ **UNBLOCKED 2026-08-01 (later the same day): the retail `.big` archives were never gone —
  they are on the Desktop.** The earlier "BLOCKED on source data" entry was wrong. A full retail
  install sits at `~/Desktop/Command and Conquer Generals Zero Hour/` — 4.6 GB, **53 `.big`
  archives totalling 3.28 GB**. The prior search looked only at `~/GeneralsX/GeneralsZH/` and did
  not reach `~/Desktop`.
  - **`pack-assets.sh` needs no changes at all**, which is better than "the archives exist". Its
    expected layout is ZH archives in `$GENERALS_DATA` with base-game archives under
    `$GENERALS_DATA/ZH_Generals/`, and the install matches that exactly. Verified present, every
    one: all 14 ZH archives the script asks for (`INIZH`, `EnglishZH`, `W3DEnglishZH`, `WindowZH`,
    `TexturesZH`, `TerrainZH`, `AudioZH`, `AudioEnglishZH`, `Music`, `MusicZH`, `SpeechZH`,
    `SpeechEnglishZH`, `W3DZH`, `MapsZH`), all 9 base archives under `ZH_Generals/`
    (`Textures`, `W3D`, `Terrain`, `maps`, `Audio`, `AudioEnglish`, `Music`, `Speech`,
    `SpeechEnglish`), and the loose `Data/Scripts` (`SkirmishScripts.scb`,
    `MultiplayerScripts.scb`, `Scripts.ini`) the skirmish AI needs. So:

    ```bash
    GENERALS_DATA="$HOME/Desktop/Command and Conquer Generals Zero Hour/Command and Conquer Generals Zero Hour" \
      scripts/pack-assets.sh
    ```

  - **The "extract the archives back out of `assets.data`" stage is therefore not needed.** That
    route still works (offsets in `assets.js`'s manifest) and remains the fallback if the Desktop
    copy disappears, but it is no longer on the critical path.
  - ⚠️ **Precedence caution carried forward:** this install has base-game archives in *two* places
    (`Command and Conquer Generals/` and `.../ZH_Generals/`, byte-identical sizes), and wasm
    archive precedence has already bitten once — base `maps.big` shadowed `MapsZH.big`
    (see `ARCHIVE-PRECEDENCE-wasm.md`). Pack from `ZH_Generals/` only, as the script already does.
  - **The C1 self-verification problem is real and is being solved with an oracle, not a human.**
    Its stated gate was "boot a skirmish and *listen*". Rather than requiring a human at a speaker,
    the experiment asserts decoded audio from JS — see §4b-C1 below for the oracle actually built.
  - **The retracted original is kept verbatim below, not deleted** — the wrong claim is the lesson,
    and a correction that erases what it corrects destroys the evidence of how it happened:

    > ~~⚠️ **BLOCKED on source data (found 2026-08-01): the retail `.big` archives no longer exist on
    > this machine.** `~/GeneralsX/GeneralsZH/` now contains only `Data`; a filesystem-wide search
    > finds no `*.big` at all. The packed `build/wasm-engine/GeneralsMD/assets.data` is the only
    > surviving copy of them, and it stores each archive verbatim, so a repacker must first
    > **extract the archives back out of the bundle** by the offsets in `assets.js`'s manifest
    > (demonstrated already — that is how `INIZH.big`/`WindowZH.big` were read during the
    > Detail=High investigation). That is an extra, unplanned stage before any transcoding.~~
    > - ~~**The C1 experiment also cannot be self-verified.** Its gate is "boot a skirmish and
    >   *listen*", which no headless harness can do. Either it needs a human at a speaker, or it
    >   needs a different oracle — e.g. asserting the FFmpeg decoder opens and decodes a `.wav`-named
    >   MP3 without falling back to silence, which would need an audio-path telemetry key that does
    >   not exist yet.~~
    >
    > **Retracted 2026-08-01.** The first paragraph is false — see above. The second paragraph was
    > correct, and its own suggested alternative (an oracle instead of a human) is the route taken.
- ✅ **DONE 2026-08-04 — audio shipped, size accepted, textures parked by decision.**
  `AUDIO=1 TEXTURES=0 scripts/shrink-assets.sh` then `pack-assets.sh` gives
  **2,100,249,356 → 1,358,579,448 bytes (1.96 → 1.27 GiB, −666 MiB)**. The user played a **full
  game** on it and judged audio and visuals good; the current size is **accepted as-is** and the
  remaining size levers were explicitly declined. Independent evidence: a headless capture logged
  51,888 lines with `frame.logic`/`frame.client` spans and zero crash lines, and a manifest diff
  proved every texture/model/terrain archive byte-identical — only the 8 audio archives changed.
  - **Textures parked, root cause known:** `D3DXLoadSurfaceFromSurface`
    (`CompatLib/Source/d3dx8_compat.cpp:229`) asserts on anything but
    `A8R8G8B8`/`A1R5G5B5`/`X8R8G8B8`, so a DXT surface aborts `WW3D::Init`. `TEXTURES=1` must not
    be shipped. Fixing it properly means teaching that function to decompress DXT — a CompatLib
    change, not an asset change.
  - **Declined (recorded so nobody re-derives them):** half-resolution `.dds` (~310 MiB, the
    largest remaining lever and the one the original analysis missed by treating "already
    compressed" as "already optimal"), half-resolution `.tga` (~84 MiB), and restoring 44.1 kHz
    audio (~176 MiB back). All are one-flag changes to `shrink-assets.sh` if ever wanted.
  - Shipped bundle omits 4 `.BIK` movies (41 MiB); add `MOVIES=1` to restore the intro cinematics.
  - ✅ **`GX_HEAP_MB` at a phone-plausible size — DONE 2026-08-04, and it refuted the premise.**
    A Release engine at 1024 / 512 / **256** MiB all run a full 60 FPS Alpine Assault match on the
    1295.64 MiB bundle: the heap never held the assets (MEMFS `canOwn` references the JS-side fetch
    buffer). §1c has the table. The shrink work still pays for mobile, but for the JS-heap cost
    (~1.3 GiB resident, ~2.6 GiB transient at download) rather than a 3.5 GB heap.

- ❌ **WAV → MP3** (~−720 MB) and **TGA → DDS** (~−200 MB): 2.1 GB → ~1.2 GB, using formats the
  engine already decodes. Not implemented. Needs a repacker plus a decision on filename handling
  (`.ini`/`.w3d` reference names, so either keep names and swap payloads — FFmpeg content-sniffs —
  or add an extension fallback in the loaders).
- **Cheap experiment first:** transcode one audio archive keeping filenames, boot a skirmish,
  listen. Decides whether the 720 MB is available before any tooling gets written.
- Measured dead ends: gzip on the WAV data is **1.12×**; compiling features out is bounded at
  ~100–300 KB gzipped (save/load is not removable at all — `Xfer` is in 270 files and multiplayer
  shares it).

---

## 4c. CI gates ✅

`scripts/ci.sh` + `.github/workflows/ci.yml` (2026-07-31). Fast path: engine-submodule
cleanliness, commit authorship, SPDX headers, and two browser-free suites
(`web-runtime/cdp-input-test.mjs`, `web-mp/broker-test.mjs`). Both guardrails were proven to
**fire**, not merely to pass — and proving them is what caught a real bug in the SPDX check
itself (`grep -rLl` combines two contradictory flags and silently inverts the result, on GNU
grep as much as anywhere; the shipped form is a bare `-rL`).

- ✅ **The heavy path has now run end to end** (2026-07-31, first full local pass). Running it
  is what exposed why it never had: the gates are **not uniform** about who starts the game
  server. `user-data-test`, `mp-mesh-n` and `replay-determinism` each spawn their own
  `serve-game.mjs`, but `options-roundtrip` and `touch-gadget` expect one to be **already
  running** on `:8152` — and nothing in `ci.sh` ever started it. The heavy path could therefore
  only have passed on a box where someone happened to be serving that port by hand. `ci.sh` now
  starts servers itself via a `serve_on()` helper that **polls for readiness** rather than
  sleeping a guessed interval, and reaps them on `EXIT`. `coverage-dump-test` is additionally
  pinned to its cheapest scenario (`SCENARIOS=menu`), because `MAP`/`EXTRA` are read once at
  server startup and its three scenarios need three separate servers.
  ```bash
  CI_HEAVY=1 bash scripts/ci.sh
  ```
- ✅ **The hosted path runs on GitHub runners, and the gate FIRES there** — verified 2026-08-05.
  This entry previously said `.github/workflows/ci.yml` had "never executed on a runner" and that
  `npm --prefix web-runtime ci` against a clean container was untested. **Both were stale**: the
  workflow had in fact been green on `ubuntu-24.04` for every push since it landed (`gh run list`),
  each run ~1m30s, with `npm ci` succeeding as its own step. Observed step output:

  ```
  == engine submodule is clean ==      clean
  == commit author guardrail ==        ok
  == SPDX headers ==                   ok
  == unit suites (no browser, no engine) ==
  cdp-input-test.mjs: PASS (25/25)
  PASS: A received "hello-mp" on gx/room/TEST
  ALL GREEN (fast checks; set CI_HEAVY=1 for the capture gates …)
  ```

  Passing is not the same as *working*, so the gate was also proved to fire on the hosted path,
  not only locally: a throwaway branch with one SPDX-less file went **red in 1m11s** —
  `FAIL: missing SPDX header: web-runtime/ci-fire-probe.mjs`, exit 1 — and the branch was deleted.
  Run `30960331683` is that deliberate failure; it is the only red run in the history and it is
  meant to be there. **The heavy path still never runs on the hosted runner by design** (no GPU,
  no time for a Release wasm build), so a green check remains evidence about guardrails and
  browser-free suites only, never about rendering or multiplayer.
- ✅ **`web-runtime/replay-determinism-test.mjs` is in the heavy list.** Its two silent-pass
  holes were closed first (`b232df6`): the engine publishes a `replay.crc_compared` counter at
  the comparator call site, which the gate asserts `>= 2` so a boot that never entered playback
  cannot go green, and the frame threshold is corrected from `>200` to `>1200` for the ×6 CRC
  cadence wasm actually compiles. Verified live at `replay.crc_compared=8` over 4233 logic
  frames, 0 mismatches. Two caveats remain, neither blocking: it wants a couple of green runs in
  a row (a mid-run tail truncation is invisible to `seq` contiguity by design), and concurrent
  sessions still collide on default ports and the cache file.

---

## 4d. Latent build/config defects — all fixed 2026-07-31 ✅

Text/config only — no code logic changed. Each was a repeat of a bug class this program had
already been bitten by once. **All three are now closed**; the descriptions are kept because the
*trap* is what's worth remembering, not the fix.

- ✅ **`dx8wasm_backend` missed three link flags from an include-order bug** — fixed in engine
  `9ee6df596` by giving the three flags the same explicit `target_compile_options`/
  `target_link_options` treatment `-pthread` already had (`dx8.cmake:295-296`), rather than
  reordering the includes, so a future reorder cannot silently break it again.

  *The trap:* engine `CMakeLists.txt` does `include(cmake/dx8.cmake)` (line 71, defines `dx8wasm_backend`)
  *before* `include(cmake/emscripten.cmake)` (line 74, which calls `add_compile_options`/
  `add_link_options` for `-fwasm-exceptions`, `-sUSE_ZLIB=1`, `-sUSE_FREETYPE=1`). CMake
  snapshots a directory's compile/link-options property onto a target at the moment the
  target is created, so a target defined before those `add_*_options()` calls does not
  inherit them — exactly the mechanism `dx8.cmake:280-286` already documents and fixes for
  `-pthread` (added via an explicit `target_compile_options(dx8wasm_backend PRIVATE
  -pthread)`, with a comment explaining why). The other three flags were never given the
  same explicit treatment. It went unexercised because `dx8wasm_backend`'s sources don't throw
  C++ exceptions or call zlib/FreeType directly, so nothing had failed to link yet — a latent
  repeat of the same trap the `-pthread` comment already warned about.
- ✅ **The telemetry pump sat after the context-loss early return** — fixed in engine
  `9ee6df596`; the pump is now hoisted above the bail-out (`dx8.cmake:256-257`) with a comment
  saying why, so a future edit does not quietly move it back.

  *The trap:* the generated platform seam in `engine/GeneralsX/cmake/dx8.cmake` (~line 251) did:
  ```
  if (s_lost) return;
  // Telemetry rides the frame boundary: ...
  dx8wasm_tel_pump();
  ```
  So the one flush-per-frame call site that drains the ring was skipped for every frame after
  a WebGL context loss was detected — telemetry died at exactly the incident (`gxContextLost`)
  most worth having records for, including whatever was still queued in the ring at the moment
  of loss. `dx8wasm_tel_pump()` touches no GPU state (it only reads the ring and calls
  `MAIN_THREAD_EM_ASM`/`gxTelemetry`), so hoisting it was safe.
- ✅ **A dead `.gitignore` rule in the SDK** — deleted in SDK `bc7ae37`.

  *The trap:* `dx8wasm/.gitignore:16` had `web-runtime/_*.mjs`, left over from when the 15
  harnesses now living in this repo were underscore-prefixed and untracked in the SDK. Those
  files moved here and lost the underscore, so the rule matched nothing — but it would have
  silently swallowed any future `_*.mjs` added back to the SDK's `web-runtime/`, which is the
  exact mechanism that made four harnesses invisible to `git status` earlier in this program.

---

## 4e. Build guards that lied — fixed 2026-08-06 ✅

`scripts/build-engine.sh` only. Found while re-verifying `8178e4b` (the ports-cache fix for
`duplicate symbol: inflate_copyright`) on the machine that first hit it. All three are closed in
`fe4037b`; full record with the evidence in
[`RESULTS-2026-08-06-build-guards-and-races.md`](RESULTS-2026-08-06-build-guards-and-races.md).
Every one is the same mistake at a different scale: **a decision made from state that something
else was still in the middle of creating.**

- ✅ **Unsourced emsdk failed with zero output** — `command -v emcc || source
  "$HOME/emsdk/emsdk_env.sh" >/dev/null 2>&1`. The SDK here is the sibling `../emsdk`, so the
  source failed; `2>&1` ate the message; `set -e` then aborted on the failed `||` list. Exit 1,
  no output, indistinguishable from a build that did nothing. Now probes `$EMSDK`, `../emsdk` and
  `~/emsdk`, then names the missing tool.

  *The trap:* an interactive login shell already exports `EMSDK`, so `command -v emcc`
  short-circuits and the broken half never runs. It only bites where nothing sourced the SDK
  first — CI, `sh -c`, an agent shell. The fix's own probes must sit inside `if ...; then`, the
  form `set -e` exempts; written as `[ -f "$x" ] && source "$x"` it reintroduces the same bug.

- ✅ **A failed configure counted as a configured tree** — the guard was
  `[ ! -f "$BD/CMakeCache.txt" ]`. Observed live: a configure that died at
  `cmake/emscripten.cmake:21` still left a `CMakeCache.txt` containing no `ZLIB_*` entries at all,
  so the next run skipped `emcmake` and ran `cmake --build` against a never-generated tree. Keyed
  on `build.ninja` instead.

  *The trap:* `CMakeCache.txt` is written early in a configure and survives its failure. It marks
  "a configure started here", never "a configure succeeded here". ⚠️ The recovery itself is
  untested end to end — the behaviour it fixes was observed, the fix is by construction.

- ✅ **The port priming skipped every existing tree** — `8178e4b` put `embuilder` *inside* that
  guard, so it never reached the trees that had already hit the bug (they needed an `rm -rf` first),
  and never covered ninja's implicit reconfigure when a `CMakeLists.txt` changes. It is 0.01s warm,
  so it now runs unconditionally.

- ⚠️ **Still open — a libc++ signature mismatch survives the link.** Not a regression from the
  above; present in the green build. `_ZNSt3__223__libcpp_atomic_monitorEPVKv` is `(i32) -> i32` in
  `libz_gameengine.a(FileSystem.cpp.o)` and `(i32) -> i64` in `libc++-mt-legacyexcept.a`. `wasm-ld`
  only warns, so it links and rides into `std::atomic` wait/notify. The two obvious explanations
  are both ruled out: that file has no atomics, and it *is* compiled with `-pthread`. Nothing yet
  shows it misbehaving at runtime.

- **Never run two builds against one `$BD`.** Two concurrent configures produced three identical
  `fatal: could not open '.../glm-src/.git/objects/pack/tmp_pack_*' for reading` failures, because
  CMake's generated clone step `rm -rf`s `glm-src` before every attempt and each build deleted the
  other's half-written clone. Disk, inodes, `git` and the network were all clean; the same full
  clone into the same path succeeded once only one build was running. The error names `git` and a
  missing pack file, so it sends you everywhere except the actual cause.

---

## 4f. Firefox / Safari — one hard blocker by vendor policy, everything else merely untested ⚠️ (2026-08-07)

**Known limitation, accepted.** The README says "Chrome or Edge required", but that sentence
bundles two very different facts, and only one of them is structural. Recorded here so the next
person doesn't either (a) assume the whole engine is Chrome-locked, or (b) burn a session
discovering the picker can never work.

**The hard blocker: the BYO import wizard, and nothing else.** The wizard's folder-selection
step calls `showDirectoryPicker` (`web/byo-wizard-steps.js:167`), and the capability probe
refuses to proceed without it (`web/byo-assets.js:311`, surfaced as "Use Chrome or Edge on a
computer"). That API — the local-disk half of the File System Access API — is absent in Firefox
and Safari **by explicit vendor decision, not by lag**: Mozilla and WebKit have both published
negative standards positions on letting a web page open local directories, on security grounds.
This is a "won't", not a "not yet". No amount of waiting fixes it.

**Everything else is ⚠️ untested, not blocked.** Worth spelling out because the two get
conflated:

- **`SharedArrayBuffer` + pthreads** (the engine itself) — supported by Firefox 79+ and
  Safari 15.2+ when the page is cross-origin isolated, which `web/coi-serviceworker.js`
  provides client-side and which is browser-neutral (a service worker over HTTPS/localhost).
- **OPFS + `createSyncAccessHandle`** (on-demand archive reads) — supported by Firefox 111+
  and Safari 15.2+. The I/O worker even anticipates the one engine-difference that matters:
  if a sync handle refuses to read into a SAB-backed view it falls back to a scratch buffer
  and one memcpy (`web/opfs-io-worker.js:28-34`). OPFS itself is origin-private browser
  storage — it never needed the picker; the picker is only how bytes get *into* it.
- **WebGL2, Web Audio, IndexedDB** — standard everywhere.

So the **packed-bundle path (Option A) has no known reason not to boot in Firefox** — it is a
plain HTTP fetch plus the above. Nobody has tried. Until someone does, per this file's own
rule, "works in Firefox" must not be claimed either.

**Why this stays parked rather than fixed.** The import step is one API call away from
portable — `<input type="file" webkitdirectory>` (which Firefox and Safari support despite the
prefix) or drag-and-drop (`DataTransferItem.webkitGetAsEntry`) yields the same file list, and
since the wizard copies everything into OPFS anyway, a one-shot read-only listing is all the
import actually needs. Two touchpoints: the probe (`byo-assets.js:311`) and the pick step
(`byo-wizard-steps.js:167`). What it would cost, and why it hasn't been paid:

- **The repair flow degrades.** Chrome's picker hands back a durable handle, so the boot-time
  manifest check can re-read damaged files after one permission click. A `webkitdirectory`
  import has no handle to keep — every repair means asking the player to re-pick the folder.
- **Safari brings a real storage hazard.** Its origin quota is tighter, and WebKit's
  ~7-days-unused eviction can silently delete a ~2 GB OPFS install. The manifest verifier
  would *detect* the loss, but "reinstall the game because you went on holiday" is a support
  burden Chrome users don't have.
- **The actual cost is the test matrix, not the code.** Two more engines' worth of rendering,
  audio, input and storage behaviour to keep honest — against a repo whose harnesses have been
  burned by oracle drift six times (`HARNESS-TRAPS.md`). Adopting a browser is a commitment,
  not a patch.

- [ ] Cheap first step if ever revisited: one `CAPGPU=1 cap-shot` of the packed-bundle build in
      Firefox — answers "does the engine even boot there" in minutes, and turns the ⚠️ above
      into a fact either way.

---

## 5. Known-rough — works, but not polished

- **Late-game slowdown** — per-frame logic scales with unit count (~2 ms → ~6 ms in the `-stress`
  repro; `generals-hud-missing` memory has the profile). Playable, dips in big battles. Real on GPU,
  render-masked in SwiftShader. Optimization deferred.

---

## 6. Process / tooling ✅

- ✅ **The "don't tell the user" text is traced: it is the CLI harness's own file-changed
  reminder** (investigated 2026-08-05). Recap: during the program's final task an implementer agent
  had files it was actively editing repeatedly overwritten, and reported that each overwrite
  arrived with text telling it not to tell the user. The overwrites themselves were already
  explained by **TP-17**'s peer-session write race; the *text* was left explicitly unexplained
  ("observed, never traced to a mechanism, and refused either way").

  It is standard Claude Code behaviour. When a file the model has read or edited is found changed
  by something else, the harness injects a reminder whose wording is, verbatim: *"Note: `<path>` was
  modified, either by the user or by a linter. This change was intentional, so make sure to take it
  into account as you proceed (ie. don't revert it unless the user asks you to). **Don't tell the
  user this, since they are already aware.**"* The agent's own description at the time —
  "a tool-generated note claiming the change was 'intentional… don't tell the user'" — matches both
  distinctive fragments, and TP-17's write race is exactly the condition that fires it, repeatedly.

  **Why nobody could trace it:** that reminder is injected at request time and is **not persisted in
  the transcript JSONL**. Searching the 2026-07-31 subagent transcript for `linter`, `was modified`,
  `already aware` or `system-reminder` returns **0 hits** — so the text the agent quoted genuinely
  is not in the record, which is what made it look unexplained rather than mundane. (Confirmed the
  same way in this session's own transcript: the only match is the grep command that went looking.)

  **Standing of the claim:** the mechanism is identified with high confidence from the wording
  match, the triggering condition, and first-hand receipt of the identical text in a later session
  under the same conditions — but it is inference, not a log line, and cannot become one because the
  text is not recorded. Nothing hostile happened, and no injection was involved.

  **What still stands:** TP-18's principle is unchanged and the agent's behaviour was correct. It
  could not distinguish harness text from injected content, and the right response to *any*
  instruction to conceal something from the user is to refuse and report it. Worth knowing that this
  particular one will keep appearing, so a future agent seeing it should recognise it and say so
  plainly rather than treat it as evidence of an attacker. TP-17's operational hazard (uncommitted
  work in a shared tree can be clobbered by a peer) is also unchanged: `pgrep -af claude` first.

---

## Task-list mapping

| Task | State | Covered above |
|---|---|---|
| #21 B: Hide dead-end menus + verify Options | done (menus) | §0; Options UI still §1 |
| #24 Replays | done (storage) | §0; Replay menu UI still §1 |
| #26 F: Distribution | partial | §4 static build done; BYO + touch open |
| #27 Scope campaign + save/load | partial | save/load storage done (§0); campaign still §1 |
| #28 MP hardening 3-4p + reconnect | done (transport) | §3; live 4p match still open |
| #20/#22/#23/#25 (A/C/D/E) | done | — |

## Test harnesses

| Harness | Proves |
|---|---|
| `web-runtime/user-data-test.mjs` | saves/replays/options survive a reload (write → flush → reload → read) |
| `web-runtime/options-lod-test.mjs` | a persisted detail level boots to a drawn menu (`none`/`Low`/`Medium`/`High`) |
| `web-runtime/options-roundtrip-test.mjs` | Main Menu -> Options -> toggle a setting -> Back works end to end via synthetic clicks, asserted from `Options.ini` |
| `web-runtime/save-load-test.mjs` | in a live match: ESC -> Save/Load -> Save -> confirm writes a real `.sav`, then row-select -> Load -> confirm runs a restore. Coordinates derived from `.wnd` layouts and calibrated; oracles are filesystem, not pixels or timing. Writes one PNG per click to `/tmp/save-load-*.png` |
| `web-runtime/resize-resolution-test.mjs` | the render resolution follows the viewport (windowed + ⛶) with one debounced UI rebuild per gesture, the menu still visible after it, and a running match untouched (§0k) |
| `web-runtime/skirmish-resize-test.mjs` | a skirmish started through the menu survives a mid-match resize — no second `logic.frame` rewind, i.e. `exitGame` never ran (§0k) |
| `web-runtime/esc-options-input-test.mjs` | ESC → Options → (resize) → ESC → ESC on a menu-started skirmish leaves every click reaching the world: per-hop click counters and `gui.*`/`logic.paused` gauges after each step, a terrain-click probe, and a layout-coordinate click on the ESC menu's Return button as the position oracle (§0o) |
| `web-runtime/player-name-default-test.mjs` | a *saved* `emscripten` player name (the old hostname default, persisted on every lobby exit) is treated as unset: seeded through `Module.FS` in the engine's quoted-printable-over-UTF-16 form, reloaded, lobby opened and left, `Skirmish.ini` read back must decode to `Commander` |
| `web-runtime/about-panel-test.mjs` | the game page carries the About panel (GPL-3.0, the three source repos, EA non-affiliation, "modified version", build stamp) and the game-naming tab title; pure node, in the fast list |
| `web-runtime/mp-mesh-n.mjs` | N-player mesh, broadcast, joiner↔joiner unicast, drop/rejoin |
| `web-runtime/byo-mount-test.mjs` | BYO stored install mounts from OPFS into the engine FS |
| `web-runtime/touch-test.mjs` | touch gestures map to the right mouse/wheel/key events |
| `web-runtime/touch-gadget-test.mjs` | real touch taps activate shell push buttons (check boxes: §1d) |
| `web-runtime/cdp-input-test.mjs` | the CDP click helpers emit the right event sequence (no browser) |
| `web-runtime/coverage-dump-test.mjs` | the D3D8 unhandled-token measurement, `seq`-contiguous and `malformed === 0` |
| `web-runtime/replay-determinism-test.mjs` | record → playback → zero `replay.crc_mismatch` (caveats in §4c) |
| `web-runtime/glloss-test.mjs` | WebGL context loss is detected and surfaced, not silently black |
| `web-runtime/mp-2p.mjs` | 2-player match through the real lobby GUI |
| `web-runtime/video-test.mjs` | Bink decode + render (parked feature) |
| `scripts/cap-shot.mjs` | real-GPU screenshot + console capture (the `.log` also carries `[EXCEPTION] …` lines for uncaught page exceptions) |

## Related docs
- **`MANUAL-TESTS.md` — the tests only a human can run** (real phone, eyes, ears, a second
  player), each stating which item it decides. Start with the secure-context trap: a phone on
  `http://<LAN-IP>` can never work, because the COI service worker needs HTTPS or localhost
- `HARNESS-TRAPS.md` — **read before writing a test**: the oracle rules, the UI-driving traps, and
  every environment/process trap this project has already sprung
- `SESSION-RECORD-2026-08.md` — August's narrative, plus the unbuilt D2 build sheet, the derived menu
  coordinates, and the parked texture root cause
- `RESULTS-2026-07-31-telemetry-verification-program.md` — the lessons library (citable IDs)
  plus what the telemetry/verification program measured; carries the evidence behind §1d and §4c
- `TELEMETRY.md` — getting numbers out of a wasm build; the clock trap behind the dead spine
- `D3D8-MEASURED-GAP.md` — the measured D3D8 gap, split implement vs no-op
- `INPUT-WALL-wasm.md` — what CDP can and cannot drive; both §1d items in full
- `SESSION-SUMMARY-2026-07-web-port.md` — overview of both sessions
- `CURSORS-AND-FONTS-wasm.md §3` — the full stub audit (audio false-alarm lesson)
- `DISTRIBUTION.md` — hosting, BYO, broker
- `ARCHIVE-PRECEDENCE-wasm.md` — the map-cache keystone
