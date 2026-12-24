# Zero-Hour-over-base-Generals archive precedence on wasm

**Status:** fixed for good (order-independent) — engine `wasm-build`,
`Core/GameEngineDevice/Source/StdDevice/Common/StdBIGFileSystem.cpp`.

This is the single most consequential asset bug found porting Zero Hour to the browser. It
presented as three separate symptoms but had one root cause, and the first fix worked only
by luck of alphabetical ordering. This documents the issue, the diagnosis, and the durable
fix so it can't silently come back.

---

## Symptoms

1. **Black main-menu backdrop.** The menu buttons/logo drew fine, but the 3D shell-map scene
   behind them was black.
2. **Short map list.** The skirmish/MP map picker showed far fewer maps than a retail install.
3. **(Silent) base assets everywhere.** Any file shared between a Zero Hour and a base
   Generals archive resolved to the *base* version — textures, audio, models — not just maps.

## Background: how the game layers its data

Zero Hour (ZH) is an **expansion installed over** Command & Conquer: Generals. Both games
ship their data as `.big` archives, and **several filenames exist in both**. The important
one here is `Maps\MapCache.ini` — the index of every map, including which map is used as the
menu backdrop (`ShellMapName`, an INI setting):

| Archive | `Maps\MapCache.ini` | Backdrop map it lists |
|---|---|---|
| base Generals `maps.big` | 62,595 bytes, **55 maps** | `ShellMap1` |
| Zero Hour `MapsZH.big` | 184,853 bytes, **150 maps** | `ShellMapMD` ← the ZH one |

When the same path exists in two archives, the engine must pick a winner. The intended rule
is **Zero Hour overrides base** — that is what makes an expansion an expansion.

## Why it broke on wasm (and not on desktop)

The winner is decided by **load order** in `ArchiveFileSystem::loadIntoDirectoryTree`: with
the default `overwrite=FALSE`, entries are appended and lookups return the **first** one
loaded (first-match-wins).

- **Desktop:** ZH archives and base archives live in **separate directories**, loaded in two
  passes — `loadPrimaryGameAssets` (ZH dir) then `loadBaseGeneralsAssetsForZH` (base dir).
  ZH loads first, so ZH wins. Correct.
- **wasm:** the emscripten `file_packager` **flattens every archive into one virtual dir**
  (`/`). So `StdBIGFileSystem::loadBigFilesFromDirectory("")` enumerates them in a **single
  alphabetical pass**. `maps.big` sorts before `MapsZH.big` (`'.'` < `'z'`), loaded first,
  and **won** — the exact opposite of desktop. (`loadBaseGeneralsAssetsForZH` then finds no
  separate base dir and loads nothing.)

So the engine read base Generals' 55-map `MapCache.ini`. `ShellMapMD` wasn't in it, so the
shell-map gate (`GeneralsMD/.../GameEngine.cpp`, "disable backdrop if ShellMapName not in
TheMapCache") disabled the backdrop → black. The picker only saw 55 maps. And every other
shared file resolved to base.

## How it was diagnosed (evidence, not theory)

Two earlier theories were **wrong**: a `\` vs `/` path-separator mismatch (the archive VFS
tokenizes both and lowercases, so it was never the blocker), and "the cache never loads on
wasm" (it loaded fine — just the wrong one). The truth only appeared by instrumenting the
runtime with `MAIN_THREAD_EM_ASM(console.log, …)` (worker-thread `stderr` isn't captured by
the browser console) and reading it back from headless Chrome:

```
[MAPCACHE-INI] path=Maps/MapCache.ini reportedSize=62595 bytesRead=62595 blocksSeen=55
[MAPCACHE]     entries=55 shellMapName=maps\shellmapmd\shellmapmd.map found=0 shellMapOn=0
[BIGLOAD]      ./maps.big overwrite=0   ...   ./MapsZH.big overwrite=0
```

`reportedSize=62595` (not the 184,853 of the ZH file) was the smoking gun: the file being
read was a **different, smaller** MapCache.ini — the base archive was shadowing the ZH one.
The `[BIGLOAD]` order (`maps.big` before `MapsZH.big`, both `overwrite=0`) confirmed the
mechanism.

## The fix

**First (fragile) fix:** force `overwrite=TRUE` on wasm (last-match-wins). This happened to
work only because every `<name>ZH.big` sorts *alphabetically after* its base `<name>.big`,
so the ZH archive was loaded last and won. It relied on an accident of naming + ordering — if
the packer or filesystem ever returned a different order, base could win again.

**Durable fix (current):** make precedence **explicit and order-independent**. On wasm,
`loadBigFilesFromDirectory` loads in **two passes over the flattened list**:

1. every **base** archive first (first-match-wins among themselves), then
2. every **Zero Hour** archive with override, so ZH wins every shared file.

A ZH archive is identified by the retail `...ZH.big` suffix (`MapsZH.big`, `INIZH.big`,
`EnglishZH.big`, `AudioEnglishZH.big`, …); everything else is treated as base Generals. This
reproduces desktop precedence regardless of enumeration order. See the block comment in
`StdBIGFileSystem::loadBigFilesFromDirectory` (guarded by `#if defined(__EMSCRIPTEN__) &&
RTS_ZEROHOUR`).

## Verification

Real-GPU headless capture (`scripts/cap-shot.mjs CAPGPU=1`) against `serve-game.mjs`:
- map cache **55 → 147** maps (150 blocks; 3 skip on an empty localized name — cosmetic),
- `ShellMapMD` found → `m_shellMapOn` stays TRUE → the **3D menu backdrop renders**,
- a full skirmish plays with no regression (user-confirmed full playthrough, 2026-07-21).

**To re-verify** after any archive/packaging change: the menu backdrop rendering is a
sufficient binary proxy (a rendered shell map means the ZH `MapsZH.big` won). For an exact
count, temporarily log `TheMapCache->size()` at the shell-map gate via `MAIN_THREAD_EM_ASM`
and expect ~147.

## Related

- Root-cause session notes: `docs/archive/RESULTS-2026-07-21-rendering-fixes.md` §7,
  `docs/archive/RESULTS-2026-07-21-roadmap-execution.md`.
- Memory: `generals-dx8wasm-mapcache-precedence`.
- The same precedence rule benefits the MP lobby map list and any ZH-vs-base shared asset.
