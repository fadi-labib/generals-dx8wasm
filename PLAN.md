# generals-dx8wasm — integration plan

Bring **C&C Generals: Zero Hour** to the browser using the independently written
**[dx8wasm](../dx8wasm)** SDK as the Direct3D 8 backend. **Base: `fbraz3/GeneralsX`**
— the authoritative cross-platform upstream (clone fresh). The
**macOS/iOS/Android** port (`../Generals-Mac-iOS-iPad`) and the **WASM** port
(`../Generals-WebAssembly`) are third-party ports, planned
as behavioral references. *Correction, 2026-12-24: the multiplayer transport was ported from the WASM port
after all. See [`THIRD_PARTY_LICENSES.md`](THIRD_PARTY_LICENSES.md).*

---

## The core idea (why this is tractable)

The Generals engine routes **all** D3D8 through one choke point — `DX8Wrapper`, a
static class in `Core/Libraries/Source/WWVegas/WW3D2/dx8wrapper.cpp` holding a
single `IDirect3D8*` + `IDirect3DDevice8*`. The engine obtains `Direct3DCreate8`
at one swap point and never touches the graphics API elsewhere (except a few
direct users: `W3DDisplay.cpp`, the shadow subsystem). Every platform swaps the
backend there:

| Platform | D3D8 backend at the seam |
|----------|--------------------------|
| Windows | real `d3d8.dll` |
| Linux | DXVK `libdxvk_d3d8.so` → Vulkan |
| macOS/iOS | DXVK `.dylib` → MoltenVK → Metal |
| Android | DXVK `.so` → Vulkan |
| **WASM (existing)** | in-tree `Core/Libraries/Source/d3d8webgl/` → WebGL2 |
| **WASM (this project)** | **dx8wasm** → WebGL2 |

So the integration is **"provide `Direct3DCreate8` + the D3D8 COM interfaces from
dx8wasm at the CompatLib `d3d8lib` seam"** — not "port a game." Everything
non-graphics (entry point, main loop, assets, input, audio, Win32 compat) is
already solved by the existing ports and is reused/re-derived.

---

## What's reusable from the existing ports (reference + re-derive)

All of this already works in `Generals-WebAssembly`; we study the approach and
re-derive into our clean tree:

- **Build**: the `emscripten` CMake preset — `PROXY_TO_PTHREAD` + `PTHREAD_POOL_SIZE`, `ALLOW_MEMORY_GROWTH`/`INITIAL_MEMORY=768MB`, `WASMFS` (OPFS backend), `OFFSCREENCANVAS_SUPPORT` + `OFFSCREENCANVASES_TO_PTHREAD=#canvas`, `MAX/MIN_WEBGL_VERSION=2 FULL_ES3=1`, SDL3-from-source, `-lopenal`. (`cmake/emscripten.cmake`, `CMakePresets.json`)
- **Entry point**: `GeneralsMD/Code/Main/WebMain.cpp` — mounts OPFS, sets asset env vars, calls `GameMain()`.
- **Main loop**: `GameEngine::execute()` under `__EMSCRIPTEN__` → `emscripten_set_main_loop_arg(tick, …, 0, 0)` (no blocking).
- **Assets**: JS loader downloads brotli-compressed `.big` archives → OPFS; engine reads via WASMFS + env vars (`CNC_GENERALS_ZH_PATH`, `XDG_DATA_HOME`). No engine FS changes.
- **Input / audio**: SDL3 (built from source) for keyboard/mouse; Emscripten OpenAL→WebAudio.
- **Web harness**: `web/dist/` (canvas `#canvas`, COOP/COEP service worker, loader, multiplayer stack).

---

## The real work: expand dx8wasm to Generals' full D3D8 surface

This is the bulk of the effort. Gap analysis — **dx8wasm today vs Generals needs**:

| Area | dx8wasm now | Generals needs |
|------|-------------|----------------|
| **COM ABI** | minimal subset (~20 device methods) | **full `IDirect3DDevice8` vtable** (~100 methods) matching the headers the engine compiles against |
| Render states | ~17 | **76 distinct `D3DRS_*`** |
| Texture stages | stage 0, 1 `COLOROP` | **2 stages, 30 `D3DTSS_*`, 26 `D3DTOP_*`** (+ alpha ops) |
| FVF | XYZ/NORMAL/DIFFUSE/TEX1 + XYZRHW | **~13 formats**: XYZN, XYZNUV1/2 (multi-texcoord), XYZNDUV*, tangent (UV1TG3), cube, dmap |
| Surfaces | none | `IDirect3DSurface8`, `CreateImageSurface`, `CreateDepthStencilSurface`, `GetBackBuffer`, `CopyRects` |
| Draw | `DrawIndexedPrimitive` | + `DrawPrimitiveUP`/`DrawIndexedPrimitiveUP` (user-pointer, no VB) |
| Device | create/clear/present | + `Reset`, `BeginScene`/`EndScene`, `SetViewport`, `TestCooperativeLevel`, `ValidateDevice` |
| Context | SDL3 `SDL_GL_CreateContext` (main thread) | **`emscripten_webgl_create_context("#canvas")` on the PROXY_TO_PTHREAD worker (OffscreenCanvas)** |
| D3DX8 | math only (compatlib Tier 3) | + texture loading (image decode) — CompatLib already has `d3dx8_compat.cpp` |
| Pixel shaders | none | ~7 optional 1.x `.pso` (terrain/water/monochrome) — **fixed-function fallback exists, defer** |

Already covered by dx8wasm: the full FF lighting equation (dir/point/spot,
ambient/diffuse/specular), linear fog, all primitive types, the shader-cache
architecture, the coverage/fallback layer — the coverage layer is exactly how we
drive filling the 76/30/26 gap: run the game, watch what it flags, implement it.

---

## Critical architectural decision (do this first)

**dx8wasm's `runtime/d3d8/d3d8.h` must become a full-ABI D3D8 header, not a
minimal subset.** The engine's TUs are compiled against complete COM vtables; a
call to any device method dispatches by vtable slot. If dx8wasm's
`IDirect3DDevice8` declares only 20 methods, the vtable layout mismatches and
calls land on the wrong slot (crash). Two options:

- **(A) Adopt the DXVK/Wine `native/directx` d3d8.h** (uncopyrightable API
  declarations, cf. Google v. Oracle — same stance dx8wasm already documents) and
  implement `Device8` against that full interface, stubbing the unimplemented
  ~80 methods → each stub logs + counts via the coverage layer. **Recommended** —
  it's the exact vtable the engine expects, zero reconciliation risk.
- **(B) Hand-declare the full independently written vtable** in dx8wasm's own header in the
  correct D3D8 order. More work, easy to get slot order subtly wrong.

This was pre-flagged in dx8wasm's roadmap ("drop the interface virtual-dtors
before real-ABI compat"). It is now the **critical path** — nothing links until
it's resolved. Recommend (A).

---

## Phases

**Phase A — ABI + link (no runtime).** Resolve the header decision above; expand
`dx8wasm` `Device8`/`D3D8`/resource objects to the full vtable (stubs →
coverage). Build a **bring-up harness**: compile `dx8wrapper.cpp` alone against
dx8wasm to shake out header/type/vtable mismatch in isolation. Then wire the
CMake seam (a `cmake/dx8.cmake` branch + `CompatLib/CMakeLists.txt` `d3d8lib` →
dx8wasm for the wasm target). **Goal: the engine links.**

**Phase B — context + first frame.** Reconcile the WebGL2 context: dx8wasm's
platform layer must create the context via `emscripten_webgl_create_context` on
the PROXY_TO_PTHREAD worker against the OffscreenCanvas `#canvas` (the WASM port's
model), not SDL3's `SDL_GL_CreateContext`. Get to `Clear` + `Present`. **Goal: a
cleared canvas, then the menu begins to draw** (2D `XYZRHW` UI — dx8wasm's
strongest, fully-proven path).

**Phase C — expand the surface, coverage-driven.** Turn on the coverage callback
and grind the flagged gaps toward a rendering menu → skirmish: multi-texture
stages (2), the `D3DRS_*`/`D3DTSS_*`/`D3DTOP_*` sets, the multi-texcoord FVFs,
surfaces + depth-stencil, `DrawPrimitiveUP`, `Reset`. Each new feature follows
dx8wasm's discipline: enum → device → shader → **pixel smoke** → conformance.

**Phase D — fidelity.** Terrain/water effects (the optional 1.x `.pso` shaders),
the shadow subsystem's direct D3D8 use (`W3DVolumetricShadow`/`W3DProjectedShadow`),
D3DX8 texture loading, format coverage (S3TC/DXT), edge cases.

**Phase E — polish.** Performance (dx8wasm is correctness-first so far),
determinism (replays), audio/video sync, multiplayer.

---

## Recommended first concrete steps

1. **Baseline tree**: clone **`fbraz3/GeneralsX`** (the authoritative
   cross-platform upstream — CompatLib + SDL + the DXVK backend-swap seam already
   there) as this project's starting tree. The third-party ports
   (Mac-iOS-iPad, WASM) are behavioural references only. Add a `wasm+dx8wasm` build target.
2. **Expand dx8wasm to the full D3D8 ABI** (decision A above) — this is a dx8wasm
   change, tested by its own smokes, before touching the game.
3. **Bring-up harness**: `dx8wrapper.cpp` (+ its headers) compiled/linked against
   dx8wasm alone — smallest thing that proves the ABI matches.
4. **CMake seam**: `dx8.cmake` + `d3d8lib` branch selecting dx8wasm for wasm.
5. Only then attempt the full engine link (Phase A goal).

---

## Top risks / open questions

- **Full-ABI header** (Phase A) — the make-or-break; resolve first.
- **Threading/context model** — PROXY_TO_PTHREAD + OffscreenCanvas vs dx8wasm's
  current SDL_GL context; dx8wasm's platform layer needs a wasm-native context path.
- **Scale** — 76 RS / 30 TSS / 26 TOP / 13 FVF + surfaces is weeks of expansion;
  the coverage layer makes it tractable and measurable, not small.
- **Behavioural references only** — study the WASM port's *approach*, re-derive; never
  paste its `d3d8webgl`/CompatLib code. The Mac/iOS DXVK path and the DXVK
  fixed-function reference remain the behavioral sources.
- **Two-repo workflow** — most work lands in **dx8wasm** (expanding the SDK), not
  here; this repo is the integration wiring + the game tree.
