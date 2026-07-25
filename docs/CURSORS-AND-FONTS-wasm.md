# Fonts & cursors on wasm (jagged text, and the pointer that never changed)

Two rendering bugs a player hits immediately but headless testing structurally misses — the text
looks wrong up close, and the mouse cursor never changes. Both were traced with the systematic
debugging process. This documents the root causes, the fixes, and how to re-verify. It also
records the audit of *every* deferred wasm stub, done at the same time.

- Font fix: engine `26f923a60`
- Cursor fix: engine `f0f249d7d`, parent `7639d12`
- Memory: `generals-dx8wasm-cursor-font-stubs`

---

## 1. Text: jagged edges + coloured fringe

**Symptom (real GPU):** menu/HUD text has staircased edges and a coloured fringe along the glyphs.

**Root cause — a 4-bit glyph atlas, point-sampled.** The 2D text renderer
(`Core/Libraries/Source/WWVegas/WW3D2/render2dsentence.cpp`, `FontCharsClass`) rasterizes glyphs
with **FreeType** on wasm (`FT_Render_Glyph(FT_RENDER_MODE_NORMAL)` → 8-bit antialiased coverage),
then packs each glyph into a **`WW3D_FORMAT_A4R4G4B4`** texture — white RGB + a **4-bit alpha**
carrying the antialiasing (`alpha = pixel_value >> 4`, line ~1925). 4 bits = only **16 coverage
levels**. The atlas was also created with **`FILTER_TYPE_NONE`** (point/`GL_NEAREST`) sampling
(lines 370-372). So FreeType's smooth 8-bit AA is crushed to 16 hard steps and then point-sampled
— on the web GPU those steps read as jagged, colour-fringed edges (the fringe appears because the
game tints the white+alpha glyph with a vertex colour, so the 16-level coverage banding shows up
in the final coloured pixels).

**Why worse on web than the 2003 desktop:** desktop rasterized fonts with GDI and displayed them
point-sampled at exact native resolution, where 4-bit banding hid in CRT/LCD blur. On wasm it's
crisp FreeType AA → a crisp WebGL2 4444 texture — high-quality AA dumped into a low-precision
format and sampled hard. The two don't mix.

**Fix (`26f923a60`):** wasm-only, switch the font texture to **bilinear** (`FILTER_TYPE_FAST` →
`GL_LINEAR`) so the GPU interpolates between the 16 coverage levels, smoothing the edges. Desktop
keeps point sampling. User-confirmed the text now looks correct.

**Reserved full fix (not needed):** upgrade the atlas to 8-bit `A8R8G8B8` (256 levels) — a bigger
change (`uint16`→`uint32` buffers + packing throughout `FontCharsClass`). Bilinear sufficed.

---

## 2. The mouse cursor never changed (always the plain arrow)

**Symptom:** the pointer stayed the same arrow in *every* context — over enemies, terrain, own
units, UI. In Generals the cursor is contextual (attack/move/select/…), so "never changes
anywhere" pointed at the shared cursor-loading layer, not attack-detection.

**Root cause — two stacked failures.** `SDL3Mouse::setCursor` falls back to
`SDL_GetDefaultCursor()` (the browser arrow) when a cursor didn't load, and **nothing loaded**:

1. **The `.ico` frame decoder was stubbed to `NULL` on wasm.** Desktop decodes `.ico` cursor frames
   with **SDL3_image** (`IMG_LoadTyped_IO`), which isn't built for the Emscripten target. So
   `SDL3Mouse.cpp` had `#ifdef __EMSCRIPTEN__ … surface = NULL` with a "later plan" comment — every
   `loadCursorFromFile` bailed out.
2. **The cursor art wasn't even present.** The Generals cursors are loose `Data/Cursors/*.ani`
   files (52 of them). The whole loose `Data/` had been deleted — it was sitting in the user's
   **Trash** (`~/.local/share/Trash/files/GeneralsX/GeneralsZH/Data/`) — and `pack-assets.sh` never
   bundled `Data/Cursors` into the wasm assets anyway.

So even after fixing the decoder there'd be nothing to decode, and even with the art present the
decoder was a stub. Both had to be fixed.

**Diagnostic lesson:** the "obvious" task (write the decoder) would have compiled, shipped, and
*still* shown the plain arrow — because the missing-asset layer sits *above* the decode layer.
Verifying the input exists (searching the actual disk, finding the files in Trash) came first.

**The `.cur`/`.ico` format (confirmed by extracting a real cursor):** each `.ani` is a RIFF file
whose `icon` chunks each hold a `.cur`: an `ICONDIR` + a `BITMAPINFOHEADER` DIB, **32×32, 4-bit
palettized (16-colour)**, whose height is doubled (top half = XOR colour bitmap, bottom half =
1-bit AND transparency mask), both stored bottom-up.

**Fix (`f0f249d7d` engine, `7639d12` parent):**
1. **Restored `Data/`** from Trash to `~/GeneralsX/GeneralsZH/Data` (non-destructive copy).
2. **Wrote a minimal `.ico`/`.cur` decoder** in `SDL3Mouse.cpp` (`gx_decode_cur_frame`): parses the
   ICONDIR + BITMAPINFOHEADER, handles 1/4/8-bit palettized and 24/32-bit direct, applies the 1-bit
   AND mask for transparency, flips bottom-up → an RGBA `SDL_Surface`. Replaces the `NULL` stub.
3. **Packaged the cursors as a small SEPARATE bundle.** `pack-assets.sh` now emits
   `cursors.{js,data}` (~232 KB) from `Data/Cursors` — a second emscripten preload bundle, so the
   real art ships without rebuilding the multi-GB main `assets.data`. `web/game-html.mjs` loads
   `cursors.js` before the engine; `scripts/build-static.mjs` copies it into the bundled static build.
4. **Comprehensive system-cursor fallback.** `initCursorResources` loads the real art first and,
   only if a cursor is missing or fails to decode, synthesizes a built-in SDL system cursor. The
   map (`gx_system_cursor_for`) covers **all ~37 `MouseCursor` types**: attack/fire/place →
   crosshair, move/rally/waypoint/dock → move, select/enter/repair/capture/hack → hand (pointer),
   invalid/out-of-range → no-entry, else arrow (`#ifdef`-guarded for the conditional surrender/
   demoralize cursors).

**Verification (headless):** a temporary boot counter logged **`[CURSOR] decoded=44 fell_back=0`**
— every cursor the game requests decoded from the real art, none needed the fallback. (44, not 52,
because some `.ani` are directional variants / not every file maps to a live cursor slot.)

---

## 3. Audit of all deferred wasm stubs

Prompted by "check all stubs everywhere." There are ~26 `@build dx8wasm` interventions; **most are
real fixes** (archive precedence, intro-skip, Exit, font filter, command-line, backend export). The
genuine **deferred-feature** stubs (like the cursor one) are:

| Feature | Location | Status |
|---|---|---|
| **Cursor `.ico` decode** | `SDL3Mouse.cpp` | ✅ Fixed (decoder + art) |
| **Audio** | active backend = **OpenAL + FFmpeg-from-source** (`SDL3GameEngine::createAudioManager`, `SAGE_USE_OPENAL`; `bc71f769f`) | ✅ **Confirmed working live** (user 2026-07-25). The `MiniAudioManager.cpp:337` "FFmpeg decode deferred" comment is a **dormant unused backend**, not the active path — the earlier "audio stub" flag was a false alarm from grepping the wrong backend. |
| **Bink / FFmpeg video** | `FFmpegVideoPlayer.cpp` (real) + headless verify harness; `BinkVideoPlayerStub.cpp` is the Linux path | ⏸️ **Deprioritized** (user: "videos not important for now"). Likely works; parked. |

**Lesson:** a "deferred" comment in an *uncompiled* code path is noise. The audit must check *which
backend the build actually compiles* (`SAGE_USE_OPENAL` vs `SAGE_USE_MINIAUDIO`) before trusting a
grep hit. Everything else the grep surfaced is genuine noise: Windows debug-symbol flags (`SYMOPT_DEFERRED_LOADS`),
the engine's own "deferred rendering" architecture, and the `CompatLib` registry/COM/GDI/VFW shims
(Linux/macOS Win32 compatibility, not wasm features).

---

## 4. How to re-verify

- **Fonts:** load the menu on the real GPU (`scripts/cap-shot.mjs CAPGPU=1`) and look at the button
  text — smooth, no colour fringe.
- **Cursors:** rebuild the cursors bundle (`scripts/pack-assets.sh` — needs `Data/Cursors` present),
  serve, and in a skirmish confirm the pointer switches to the real Generals attack/move/select art.
  For a headless check, re-add the `[CURSOR] decoded=N fell_back=M` log in `initCursorResources` and
  read it from a boot capture; expect `fell_back=0`.
- **The two stale-stub suspects (audio, Bink):** play a skirmish with sound on and try a cinematic;
  if silent/black, those stubs are real and are the next fix.
