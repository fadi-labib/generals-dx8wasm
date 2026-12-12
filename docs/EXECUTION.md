# Execution plan

Concrete, ordered milestones to get **GeneralsX** (submodule `engine/GeneralsX`,
human-authored `fbraz3/GeneralsX`) rendering in the browser via **dx8wasm**. Each
milestone has a checkable deliverable. We work top-down; most graphics work lands
in the dx8wasm SDK (sibling repo), driven by its coverage layer.

Verified seam (in the real tree): the engine funnels all D3D8 through
`engine/GeneralsX/Core/Libraries/Source/WWVegas/WW3D2/dx8wrapper.cpp`, which
obtains `Direct3DCreate8` from whatever satisfies the CompatLib `d3d8lib` target;
`cmake/dx8.cmake` selects the backend (DXVK today). We add a wasm branch → dx8wasm.

---

## M0 — Tree in place ✅
GeneralsX added as `engine/GeneralsX` (git submodule). Structure matches the plan
(dx8wrapper seam, CompatLib, `cmake/dx8.cmake`, no emscripten preset yet).

## M1 — Header reconciliation (the crux; do first)
The engine compiles `dx8wrapper.cpp` against **its** D3D8 header (CompatLib
`windows.h` + a `d3d8.h`, normally DXVK's `native/directx`). dx8wasm has **its
own** `d3d8.h`. COM dispatches by vtable slot, so the two must be **ABI-identical**
or calls land on the wrong method.
- **Investigate**: which `d3d8.h` does the engine actually include, and what types
  does it use (ULONG/HWND/etc. from CompatLib `windows.h`)? Where does `dx8.cmake`
  point the include path?
- **Decide** (one d3d8.h, shared): either (a) the engine uses **dx8wasm's**
  `d3d8.h` (add it to the include path via the seam), or (b) dx8wasm's `device.cpp`
  is compiled against the **engine's/DXVK** `d3d8.h`. Prefer (a) if dx8wasm's
  header is self-sufficient; else (b).
- **Deliverable**: a written decision + the exact include wiring.

## M2 — ABI-interop proof ✅
Proven the header reconciliation empirically, smaller than a full `dx8wrapper.cpp`
compile: `bringup/m2_interop.cpp` is an **engine-side TU compiled against DXVK's
`d3d8.h`** (the exact header GeneralsX uses — it compiles under emscripten out of
the box via DXVK's `native/windows` shim) that drives a device
(`CreateDevice`/`BeginScene`/`Clear`/`EndScene`/`Present`) through DXVK's
`IDirect3DDevice8` vtable. It links against **dx8wasm's backend** (which implements
`Direct3DCreate8` against its own separate, independently written `d3d8.h`). Result: it renders
the cleared colour correctly (`[51,102,204,255]`). → **Pure COM ABI interop works;
no shared header needed. Option (b1) from M1 holds.** Repeatable: `node scripts/m2-check.mjs`.

The bigger `dx8wrapper.cpp` compile is now de-risked (the ABI is proven) and folds
into M3/M4 (it needs CompatLib compiling under emscripten, which is the engine
build itself).

## M3 — Emscripten build target for the engine ✅
Added a `wasm` CMake preset + toolchain (`scripts/build-engine.sh`) and a
`dx8.cmake` wasm branch that compiles the dx8wasm backend sources into
`dx8wasm_backend` and points `d3d8lib` at it. `dx8wrapper.cpp` binds
`Direct3DCreate8` as a statically-linked symbol (no `dlopen`) under
`__EMSCRIPTEN__`. Bottom-up checkpoints M3.1–M3.6 (see the plan under
the internal plans, not published). Entry point is the engine's existing `SDL3Main.cpp`
(selected when not `WIN32`) — no separate `WebMain` was needed. GeneralsMD (ZH)
only; tools/tests/SagePatch off; audio via MiniAudio; FFmpeg/fontconfig/SDL3_image
deferred. **Deliverable met**: the engine configures **and** every library compiles.

## M4 — Link the engine ✅
Drove the link to zero undefined symbols: dx8wasm platform seam stubbed
(`platform::*_gl_context`/`present`), a libc++ `__libcpp_atomic_wait` shim (the
noexcept libc++ variant omits it), GameSpy routed through its POSIX path,
crashdump/deterministic-math/curl/OpenAL-FFmpeg turned off on wasm.
- **Deliverable met**: `GeneralsXZH.wasm` (~72 MB debug) links. Repeatable via
  `node scripts/link-check.mjs`. It does **not** run yet — see M5.

## M5 — Context + first frame (in progress)
**Context reconciliation DONE (2026-07-12).** The binary runs in-browser: the
PROXY_TO_PTHREAD worker boots, `SDL3Main.cpp` creates an SDL `SDL_WINDOW_OPENGL`
ES3 window (wasm branch, no Vulkan), the WebGL2 context is created on the worker
via **OffscreenCanvas** (`-sOFFSCREENCANVAS_SUPPORT=1 -sOFFSCREENCANVASES_TO_PTHREAD=#canvas`,
`-sMAX_WEBGL_VERSION=2 -sFULL_ES3=1`), and dx8wasm **adopts the engine's current
context** (`platform::create_gl_context` → `SDL_GL_GetCurrentContext`, `present`
→ `SDL_GL_SwapWindow` on the engine window — generated in `cmake/dx8.cmake`).
Verified by scouting the run headlessly (`scratchpad/run-scout.mjs`, a COOP/COEP
harness): the engine reaches `SDL3GameEngine::init()` → `GameEngine::init()` →
subsystem init and gets as far as loading `Data/INI/.../GameData.ini`.

**Menu renders (2026-07-12).** The engine boots end-to-end and draws the main
menu through dx8wasm. Fixes along the way: assets mounted via a `file_packager`
bundle (`scripts/pack-assets.sh` from the retail `.big` archives); `-fwasm-exceptions`
(native WASM EH — the JS-based one hangs under PROXY_TO_PTHREAD on re-throw);
`parseAndTranslateLabel` raw-token fallback (missing CSF labels no longer abort);
don't quit when music is unloaded (audio is stubbed); fixed (non-growable) heap so
WebGL accepts memory views. dx8wasm fixes: texture-surface subsystem, `SetStreamSource`
honors the stream index, and FVF texcoord-count parsing (the 2D UI uses `TEX2`).
A GL pixel probe (worker-side `glReadPixels`) confirms varied menu pixels — headless
screenshots can't capture the worker's OffscreenCanvas.

See it in a real browser: `scripts/pack-assets.sh` then `node scripts/serve-game.mjs`.

**Remaining:** verify/refine in a real browser (input wiring via SDL3, the second
texture stage for terrain, more `D3DRS_*`/`D3DTSS_*` as the coverage layer flags
them) toward in-game — see M6.

## M6 — Coverage-driven expansion → in-game
Turn on `dx8wasm_set_unhandled_callback`; grind the flagged gaps (second texture
stage for terrain, more `D3DRS_*`/`D3DTSS_*`, multi-texcoord FVFs, surfaces) toward
a rendering skirmish. Each dx8wasm feature: enum → device → shader → pixel smoke.

## M7 — Fidelity + polish
Terrain/water `.pso` effects (FF fallback first), shadows, D3DX texture loading,
formats (DXT), then perf/determinism/audio-video/multiplayer.

---

**Rule**: graphics/compat features land in **dx8wasm** (tested by its pixel
smokes), not here. This repo is the wiring + the game tree. The
Mac-iOS-iPad and WASM forks are behavioural references only; their code is never copied.


## M6 — 3D world rendering (shell map) — in progress
**Correction:** the 3D terrain that renders is the **shell map** (the main menu's
3D background battle scene), which loads once maps are mounted (`IN_GAME=1
scripts/pack-assets.sh`, ~1.1GB, 2GB heap). It is NOT yet a played skirmish — the
`-file <map>` command-line launch does **not** work on wasm (verified: a run with
and without `-file` render byte-identically, so `Module.arguments` isn't reaching
the engine's `parseCommandLineForStartup`, or the map path is rejected). So M6 so
far exercises the in-game **3D rendering path** (terrain heightmap + unit models
via dx8wasm), not gameplay.

Real dx8wasm gaps found+fixed via the coverage layer (all pixel-smoke verified),
which unblocked the 3D scene: `D3DTOP_DISABLE` stage-0 = untextured (was dropping
every 3D draw); **DXT1/3/5 decode** (terrain/unit textures are S3TC);
`SetTextureStageState`/`SetTexture` honoring the stage index (stage-1 state was
clobbering stage 0). The shell-map terrain
was rendering white at this point (see open items); the capture of it has been removed from the repo.

**Open:** (1) the shell-map **terrain renders white** — a stage-0 texture is bound
with MODULATE but samples white (bound texture is a lightmap/shroud, UVs, or a
render path not covered — needs investigation); (2) the **2D menu UI is overdrawn**
by the shell map (render order/depth); (3) **`-file` skirmish launch** doesn't
reach the engine. Then full fidelity: terrain multitexture blend, more
`D3DRS_*`/`D3DTSS_*`, shadows, water, D3DX texture load.
