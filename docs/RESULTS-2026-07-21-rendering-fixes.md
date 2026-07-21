# Results — 2026-07-21: Rendering fixes (transparency, infantry, widescreen, robustness)

This session fixed a cluster of real-GPU rendering bugs in the browser build that
headless SwiftShader had hidden. Each fix is small and committed separately. Commits
span two repos: **dx8wasm** (the D3D8→WebGL2 backend) and the **GeneralsX engine**
submodule (`engine/GeneralsX`, branch `wasm-build`).

---

## 1. Transparent sprites rendered as opaque black squares (THE big one)

**Symptoms (real GPU only):** mouse cursor drew a black box around the arrow; smoke /
particle billboards were hard squares; light beams were hard cones. Full-image 2D UI
(e.g. the "YOU ARE DEFEATED" card) looked perfect, which is what made it confusing.

**Root cause:** the dx8wasm `IDirect3D8` adapter (`runtime/d3d8webgl/d3d8.cpp`) hardcoded
a single display mode of **1024×768**. The engine requests a backbuffer at the real
render resolution; `DX8Wrapper::Find_Color_Mode` needs an *exact* width/height/X8R8G8B8
match, found none, and silently fell back to a **16-bit backbuffer**. At 16-bit,
`Get_Valid_Texture_Format` down-converts every texture to a no-alpha format
(`A8R8G8B8 → R5G6B5`). With no per-texel alpha, a SRC_ALPHA-blended sprite (or an
alpha-tested one) can't be transparent → the whole quad, including the intended-
transparent region, draws opaque. The 2D card was immune because it is a full opaque
image with no transparent region.

**How it was found:** a runtime draw-state diagnostic (`GXDRAW`) logging each textured
draw's format + blend + alpha-test showed the sprites were `fmt=0x17` (R5G6B5, NO alpha).
That pointed straight at the 16-bit fallback. The reference `d3d8webgl` port documents
this exact trap (`d3d8webgl.cpp:1600-1617`): it enumerates the native canvas mode so the
backbuffer stays 32-bit.

**Fix — commit `aa3198e` (dx8wasm):** `d3d8.cpp` now enumerates the real resolution as
32-bit modes — the native canvas size (from `window.innerWidth/innerHeight`), the 4:3
box the engine may derive, and 1024×768 as a fallback — so `Find_Color_Mode` matches and
selects a **32-bit backbuffer**, and textures keep their alpha.

---

## 2. Infantry looked flat, identical, "no clothes", unnaturally lit

**Root cause:** the engine's skinned-mesh (infantry) render path
(`Core/Libraries/Source/WWVegas/WW3D2/dx8renderer.cpp`) force-whited every infantry
vertex color (`verts[v].diffuse = 0xFFFFFFFF`) and set `D3DRS_LIGHTING = FALSE` +
`COLOR1` material sources — a **DXVK-desktop workaround** for infantry rendering black
under DXVK. On the WebGL backend (which does fixed-function lighting correctly, like the
reference) that flattened all soldiers to an unlit `MODULATE(texture, white)`. Skin-only,
which is why vehicles/buildings (rigid path) were unaffected.

**Fix — commit `29a1ec7` (engine):** guard the whole workaround behind
`#ifndef __EMSCRIPTEN__`, so wasm keeps real vertex colors + lighting. Also skip the dead
`LogSkinRender()` debug call on wasm (it `fopen`ed a hardcoded desktop path per skin
category per frame).

---

## 3. 4:3 pillarbox / "resolution goes back to 4:3" + gap under the HUD

**Root cause:** `GeneralsMD/Code/Main/SDL3Main.cpp` injected `-xres/-yres` as the largest
**4:3 box** that fit the canvas, then letterboxed it into the widescreen canvas
(black side-bars + a gap under the HUD). The engine already supports non-4:3
(`W3DDisplay` clamps widths to 4:3..16:9 and rescales HUD/fonts), and the reference web
port renders at the native canvas resolution.

**Fix — commit (engine, this session):** inject `-xres/-yres` = the **native canvas
resolution** (widescreen), matching the reference. No pillarbox → no side-bars/gap, and
the backbuffer request now matches the adapter's native 32-bit mode (ties into fix #1).

---

## 4. Render loop died on any frame exception (black screen forever)

**Root cause:** `wasm_engine_frame` (`GameEngine.cpp`) caught any exception from
`update()` with `emscripten_cancel_main_loop()`, permanently tearing down the rAF loop.
One transient throw → black screen with no recovery.

**Fix — commit `f947e7f0` (engine):** log the exception and skip just that frame; a
transient throw now self-recovers. (Note: the black screens observed mid-session were
mostly a *testing* artifact — multiple concurrent instances exhausting the fixed 3.5 GB
heap; a single clean instance is stable.)

---

## 5. D3DTADDRESS_BORDER addressing

**Fix — commit `51c6126` (dx8wasm):** GLES3 has no `GL_CLAMP_TO_BORDER`; map BORDER to
`GL_CLAMP_TO_EDGE` (matches the reference). Correctness fix for BORDER-addressed content.

---

## 6. FPS: serve the Release build + no-cache headers

- The served build was **Debug** (78 MB wasm, ~11 FPS). Serving the **Release** build
  (9 MB, optimized) restores ~45–60 FPS (vsync-capped by requestAnimationFrame).
- **serve-game.mjs** now sends `Cache-Control: no-store` on `.js/.wasm` (commit in the
  integration repo) so a normal reload always gets the latest build — no hard-refresh.
  The multi-GB `.data` bundle stays cacheable.

---

## Verification method (important for future work)

- **Real-GPU headless capture:** headless *system* Chrome with
  `--use-gl=angle --use-angle=gl --ignore-gpu-blocklist --enable-gpu` renders on the real
  AMD GPU (not SwiftShader), which is what exposes these bugs. Point Playwright at the
  running `serve-game.mjs`.
- **Gotcha:** the engine runs on a worker pthread (`PROXY_TO_PTHREAD`); worker
  `fprintf(stderr)` is NOT captured by Playwright's `page.on('console')` — route
  diagnostics through `MAIN_THREAD_EM_ASM(console.log,…)`.
- **Limitation:** the automation can't pan the in-game camera (only real keyboard does)
  and can't capture the software cursor, so the human is the reliable in-game verifier.
- **Lesson:** for a visual bug you can't reproduce by looking, instrument the actual draw
  calls FIRST; don't theorize/fix blind.

---

## 7. Menu backdrop black + thin map list — ✅ ROOT-CAUSED & FIXED (map cache)

**Symptom:** the main-menu 3D backdrop is black; the skirmish/MP map picker showed far
fewer maps than a retail install.

**The earlier hypothesis was wrong.** A runtime trace (headless capture of a
`MAIN_THREAD_EM_ASM` log at the shell-map gate) showed the map cache *was* populated — but
with only **55** maps, and the shell map the ZH build actually uses is
**`Maps\ShellMapMD\ShellMapMD.map`** (set via GameData INI), **not** `ShellMap1` (that's the
base-Generals shell map). `ShellMapMD` was absent from the 55, so `GameEngine.cpp:919-927`
disabled the backdrop.

**Real root cause — inverted ZH-over-base archive precedence on wasm.** `MapCache.ini`
exists in *two* packaged archives: ZH `MapsZH.big` (**184853 B, 150 maps**, includes
ShellMapMD) and base-Generals `maps.big` (**62595 B, 55 maps**, ShellMap1 only). On desktop
ZH and base archives live in separate dirs loaded in two passes (ZH first-wins). The
emscripten `file_packager` flattens *every* `.big` into `/`, so they load in one
**alphabetical** pass with the engine's default **first-match-wins** — and `maps.big` sorts
before `MapsZH.big` (`.` < `z`), so base won. The engine silently used the 55-map base
cache (and, more broadly, base-Generals versions of *every* file shared with a `…ZH.big`).

**Fix — engine commit `f8946d8b5`** (`StdBIGFileSystem::loadBigFilesFromDirectory`): on
wasm force **last-match-wins** (`overwrite = TRUE`). Because each `<name>ZH.big` always
sorts after its base `<name>.big`, ZH now wins for every shared file, matching retail.

**Verified (headless):** map cache **55 → 147** maps; `ShellMapMD` found; `m_shellMapOn`
stays TRUE (backdrop gate passes); game still boots cleanly (no regression from the broader
ZH-wins change). Full method + gotchas in memory `generals-dx8wasm-mapcache-precedence`.
This is sub-project **A** of the web roadmap
(`docs/superpowers/specs/2026-07-21-web-roadmap-design.md`); it also unblocks the map picker
(C) and MP lobby map list (E). Whether the shell map *visually renders* (vs merely being
gate-enabled) is tracked under roadmap sub-project **B**.

---

## 8. Camera jumped to the top-left corner on game start ✅ FIXED

**Symptom:** every game start looked at the empty map corner (often water/void) instead
of the player's base, until you moved the mouse. (This also made automated screenshots
useless — they kept landing on the corner.)

**Root cause:** `LookAtXlat.cpp` initializes the mouse position to `m_currentPos = (0,0)`
(the top-left corner) and screen-edge-scroll triggers within `edgeScrollSize = 3` px of
any edge. On the web the mouse reads `(0,0)` until the pointer first moves; `(0,0)` sits
inside BOTH the left and top edge zones, so the camera edge-scrolled to the top-left every
start.

**Fix — commit `072beaac` (engine):** gate the screen-edge-scroll trigger on
`m_lastMouseMoveTimeMsec != 0` — i.e. don't edge-scroll until the pointer has genuinely
moved. Desktop gets a real cursor position on the first message so it's a no-op there.
Now the game starts on the base.

---

## 9. Window resize behavior (answered, not changed)

Resizing the browser **scales** the canvas to fill the window (aspect-preserved, centered,
via `serve-game.mjs`'s `resize` listener), and mouse mapping stays correct. But the game
renders at the resolution fixed at **page load** (now the native canvas size), so resizing
after load upscales that fixed image (slightly soft) rather than re-rendering at the new
size. Clean workaround: reload after resizing. True live re-render on resize is possible
(wire a resize handler to resize the backbuffer + re-inject `-xres/-yres` + reset the
viewport/HUD — the engine has partial plumbing in `Pillarbox_Process_Resize`) but is
deferred as its own change (device/state reset mid-run carries regression risk).

## Commit summary (this session)
**dx8wasm** (`main`):
- `51c6126` BORDER → CLAMP_TO_EDGE
- `a86ebd7` re-assert blend + depth-write per draw
- `aa3198e` adapter enumerates real resolution → 32-bit backbuffer (keeps texture alpha) — **the transparency fix**

**engine** (`wasm-build`):
- `f947e7f0` survive frame exceptions (don't kill the rAF loop)
- `29a1ec7` infantry vertex-color + lighting (undo DXVK skin workaround on wasm)
- `1e68295` native-resolution widescreen (drop the 4:3 pillarbox)
- `072beaac` no edge-scroll from the (0,0) mouse default (camera starts on base)

**integration repo** (`generals-dx8wasm`, `main`):
- `217ee71` serve-game `no-store` on `.js/.wasm`
- `030c709` / `cd3b9a8` / `f71a5ce` / `7afac5e` submodule bumps
- `cf74ca7` + this doc

## Status of the 6 originally-reported issues
1. Smoke/light/cursor as squares → **FIXED** (16-bit fallback; adapter fix `aa3198e`).
2. No in-game video + menu backdrop → video is asset opt-in (`MOVIES=1`); backdrop
   ROOT-CAUSED (map cache), **not yet fixed** (cosmetic, §7).
3. Black line / gap under HUD → **FIXED** (widescreen `1e68295`).
4. FPS capped ~30 / 11 fps → **FIXED** (Release build; vsync-capped ~60).
5. Russian names → fixed earlier (`cf49249`).
6. Font artifacts → render clean.
Plus: infantry flat/"no clothes" **FIXED**; camera-to-corner on start **FIXED**.
