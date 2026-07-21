# Web Roadmap — Design Spec

**Date:** 2026-07-21
**Scope:** The next phase of Generals: Zero Hour in the browser (dx8wasm). Six
sub-projects, designed as a *sequence* because later ones depend on earlier
outcomes. This is a **roadmap spec**: each sub-project is designed to the level
of purpose / approach / components / scope / risk. Each then gets its **own**
detailed implementation plan (via `writing-plans`) at the time we build it —
so the concrete file-by-file steps for E and F are produced when we reach them,
not now, when their inputs (A–D) don't exist yet.

Repos in play:
- **dx8wasm** (`main`) — the D3D8→WebGL2 backend + `serve-game.mjs` + tooling.
- **engine** (`engine/GeneralsX`, branch `wasm-build`) — the GeneralsX fork; all
  engine changes go here behind `__EMSCRIPTEN__` guards.
- **integration** (`generals-dx8wasm`, `main`) — build scripts, serving, docs,
  and the submodule pointers.

---

## Goal

Take the current playable-but-rough browser build to a state where a player can:
land on a working menu with a live backdrop, pick from many maps, play skirmish
against a real AI at a chosen difficulty, watch/save replays, invite a friend to
a networked game via a link, and reach all of this from a statically-hosted page
using their own game files — with campaign/mission modes hidden.

## Global constraints (apply to every sub-project)

- Engine edits live in `engine/GeneralsX` (`wasm-build`) behind `#ifdef __EMSCRIPTEN__`;
  never regress the desktop path.
- **Commit after every small change.** Author `Fadi Labib <github@fadilabib.com>`.
  No AI co-author line.
- **Verify on the real GPU**, not headless SwiftShader (headless hides rendering
  bugs — see `docs/RESULTS-2026-07-21-rendering-fixes.md`). Use the real-GPU
  headless-Chrome capture for automated checks; the human is the final in-game
  verifier.
- **No asset redistribution.** The retail Zero Hour data is not ours to ship;
  every distribution path is bring-your-own-assets.
- Reuse the reference ports (`Generals-WebAssembly`, GeneralsX, Android/iOS forks)
  — study and match them rather than reinventing.

## Decisions locked this session

| Dial | Decision |
|------|----------|
| MP scope | Reuse the game's **existing lobby**; web-specific piece is **discovery only** |
| MP discovery | **Private room code / link** via the broker (no public games list) |
| MP reconnect | **Stretch goal**, not in the committed scope |
| Hosting | **Static host + tiny broker**; assets bring-your-own in **OPFS** |
| Replays | **Local record + playback** only (browser storage), no sharing |
| Campaign / missions | **Hidden** on web |

---

## Sequencing

```
(A) Map cache ──┬──> (B) UX completion ──> (D) AI difficulty ──> replays ──> (E) MP ──> (F) Distribution
                └──> (C) More maps
```

Rationale: **A is the keystone.** The black menu backdrop, the inability to
pick maps beyond a hardcoded `-file`, and the empty map list inside the MP/skirmish
lobby are *the same defect* — `TheMapCache` is never populated from the `.big`
archives on wasm (`docs/RESULTS-2026-07-21-rendering-fixes.md` §7). Fix it once
and B (backdrop + skirmish map picker), C (more maps), and E (lobby map list) all
unblock. F is last because it packages the finished product; only its
smaller-download work could start earlier if we chose.

---

## Sub-project A — Map cache foundation

**Goal:** On wasm, populate `TheMapCache` with the standard maps that live inside
the preloaded `.big` archives, so any code that asks "does map X exist?" or "list
the maps" gets a real answer.

**Approach:** `MapCache::updateCache()` (`MapUtil.cpp`) builds the cache two ways:
a loose-directory disk scan (`loadMapsFromDisk`) and loading the pre-built
`MapCache.ini` (`loadMapsFromMapCacheINI`, gated by `m_doLoadStandardMapCacheINI`).
On wasm there is no loose `Maps/` directory, so the disk scan finds nothing; the
`MapCache.ini` path is the one to make work. First step is a **runtime trace**
(systematic-debugging Phase 1): confirm whether `MapCache.ini` is being read from
the archive, whether entries land in the cache, and whether the shell-map check
(`GameEngine.cpp` ~919–927, which disables the backdrop when `ShellMap1` isn't
cached) runs before or after the cache is populated. The separator theory was
disproven (the archive VFS tokenizes both `\` and `/`), so this trace decides
between (a) the INI isn't loaded at all on wasm, vs (b) an init-order problem.
Fix the specific failure the trace reveals — do not fix blind.

**Key files:** `Code/GameEngine/Source/Common/MapUtil.cpp`;
`GeneralsMD/Code/GameEngine/Source/Common/GameEngine.cpp`;
`Code/GameEngine/Source/Common/System/ArchiveFileSystem.cpp` (VFS lookups).

**Scope — in:** standard maps from the shipped `.big` archives appear in the cache;
`ShellMap1` resolvable. **Out:** user-supplied maps (that's C), any UI.

**Depends on:** nothing. **Risk:** low–medium (init order). **Verify:** log the
cache contents at the shell-map check; assert `ShellMap1` present.

---

## Sub-project B — UX completion

**Goal:** A coherent front-end: live menu backdrop, working options, hidden
campaign/missions, in-game cinematics, and live window resize.

**Approach — five independent slices, each its own commit:**

1. **Menu backdrop** — with A done, `ShellMap1` is cached, so `m_shellMapOn` stays
   TRUE and `Shell.cpp` (~542–558) loads the 3D shell map. Verify the menu still
   boots (no hang) on wasm — the shell map is a full map load used as a backdrop.
2. **Options menu** — wire the settings that matter on web: resolution (drive the
   `-xres/-yres` / backbuffer path from §3/§9 of the rendering doc), audio volumes
   (OpenAL is in-tree), and a small graphics-detail set. Skip controls remapping
   and desktop-only toggles. `OptionsMenu.cpp` + the display/audio subsystems.
3. **Hide campaign / missions** — remove or disable those menu entries on wasm
   (`#ifdef __EMSCRIPTEN__` in the main-menu window init). Skirmish, MP, Options,
   Load/Replay remain.
4. **In-game cinematics** — the Bink/FFmpeg video player is already verified
   headless; make in-menu/in-game movies play (asset opt-in `MOVIES=1`) and
   confirm on the real build.
5. **Live window resize** — resize the backbuffer + re-inject resolution + reset
   viewport/HUD on a debounced window resize (engine has partial plumbing in
   `Pillarbox_Process_Resize`). Guarded, reversible; the current scale-to-fit
   stays as the fallback.

**Depends on:** A (for slices 1). **Risk:** medium (backdrop hang; resize device
reset). **Verify:** real-GPU screenshots per slice; menu boot smoke test.

---

## Sub-project C — More maps

**Goal:** Players can play maps beyond the current hardcoded `-file`, chosen from
the skirmish map picker.

**Approach:** Thin, because A does the heavy lifting. Once the cache reads from the
archives, the skirmish map-select UI lists whatever is cached. Work is: (1) ensure
the map-select screen reads `TheMapCache` on wasm (it already does on desktop);
(2) package additional official/free maps into the served `.big` (or a loose
`Maps/` mounted into the VFS) so there's more to choose from; (3) confirm the
picker + preview images render.

**Depends on:** A. **Scope — out:** an in-browser custom-map *upload* flow (that's
a natural F add-on, deferred). **Risk:** low. **Verify:** map picker lists ≥N maps,
each loads and plays.

---

## Sub-project D — AI difficulty

**Goal:** A skirmish AI opponent that actually builds and fights, selectable at
Easy / Medium / Hard / Brutal.

**Approach:** Two layers. **Layer 1 works** (`ForceSkirmishAI` enables
`AISkirmishPlayer`). **Layer 2 is incomplete** — the AI player's *build-list* isn't
copied (noted at `Player.cpp:~905`), so the AI has no build order and mostly sits
idle. Finish layer 2 so the AI constructs a base and army. Then wire the
difficulty selector: map the skirmish setup's difficulty to the engine's existing
AI difficulty knobs (`GameInfo`/`AISkirmishPlayer` parameters), defaulting to the
same values the desktop game uses per difficulty. Prefer engine-native difficulty
data over inventing new tuning.

**Key files:** `Code/GameEngine/Source/Common/Player.cpp`;
the `AISkirmishPlayer` sources; skirmish GameInfo/setup.

**Depends on:** A (AI needs a valid map from the cache). **Scope — out:** the
external AI-bot-over-MCP track (S2569) — that's a *separate* project, not this.
**Risk:** medium (AI build-list semantics). **Verify:** headless skirmish where the
AI's unit/structure count grows over time (reuse the `-stress`/capture harness);
spot-check each difficulty behaves distinctly.

---

## Replays (small, slots after D)

**Goal:** Record a game and play it back, from browser storage.

**Approach:** The engine has a native replay system (`.rep`, CRC-verified). Expose
it on web: (1) records already happen during play — make the `.rep` land in a
browser-persistent path (OPFS/IDBFS) instead of a desktop file path; (2) add a
"Replays" list in the Load/Replay menu that enumerates stored `.rep`s and plays
them back through the existing playback path. No file export, no sharing (locked
decision).

**Depends on:** a playable game (A–D). **Risk:** low–medium (FS path + determinism;
replays rely on lockstep determinism, which MP also needs). **Verify:** record a
skirmish, play it back, confirm it matches.

---

## Sub-project E — Multiplayer expansion

**Goal:** Two-plus players in the game's **existing lobby** over WebRTC, discovered
by a **private room code / link**.

**Approach:** Reuse the engine's native LAN/Network lobby *unchanged* — it already
handles slots, color, team, faction, map, and ready-up. The only web gap is
**discovery**: desktop LAN uses UDP broadcast, which the browser lacks. Replace
broadcast with a broker-mediated **room code**:

- Host creates a game → broker mints a short room code → host shares the code/link.
- Joiner enters the code → broker introduces the peers → WebRTC connection → the
  existing lobby's game-detection is fed this peer as if it had been "broadcast",
  so the lobby room populates and play proceeds over the already-working WebRTC
  transport (`WebUDP.cpp` bridge + the private on-origin signaling broker).

Extend the current 2-player bridge to N peers within the lobby's supported slot
count. **Reconnect** (lockstep resync after a drop) is a **stretch goal**, designed
for but not committed — it shares determinism machinery with Replays.

**Key files:** the LAN game-list / network lobby screens; `WebUDP.cpp` transport;
the signaling broker; the room-code addition to the broker.

**Depends on:** A (lobby map list), and benefits from Replays' determinism work.
**Risk:** high (multi-peer lockstep, NAT traversal). **Verify:** headless 2-player
match already exists — extend it to code-based join and, if feasible, 3–4 peers.

---

## Sub-project F — Distribution / hosting

**Goal:** Anyone can play from a static URL using their own game files.

**Approach:** Three pieces:

1. **BYO-assets flow** — a first-run screen that asks the user to point at / drop
   their Zero Hour install; the loader ingests the needed `.big`/`.w3d`/etc. into
   **OPFS**, so subsequent loads are instant and no assets are ever served by us.
2. **Static host + tiny broker** — the engine (`.js`/`.wasm`/small runtime data)
   is served as static files (Cloudflare Pages / Netlify / itch-style); only the
   MP signaling/room-code broker runs as a small always-on service. Keep the
   `no-store` policy for `.js/.wasm`; the big user data lives in OPFS, not on the
   host.
3. **Smaller download + touch** — trim the served engine payload; add basic
   touch/pointer controls so it's usable on tablets (design-level here; its own
   plan when we reach it).

**Depends on:** A–E (packages the finished product). **Scope — out:** app-store
packaging, accounts. **Risk:** medium (OPFS quota, asset-ingest UX). **Verify:**
cold load on a clean browser profile from the static URL + a fresh asset ingest.

---

## Out of scope (YAGNI, this roadmap)

- Campaign / mission modes (explicitly hidden).
- Public matchmaking / global games list / spectators (MP is room-code only).
- Replay sharing / shareable replay links.
- External AI-bot-over-MCP control (separate project, tracked elsewhere).
- Custom-map in-browser upload (possible later add-on to C/F).
- Accounts, persistence beyond OPFS, app stores.

## Verification approach (all sub-projects)

Real-GPU headless-Chrome capture against `serve-game.mjs` for automated checks;
route diagnostics through `MAIN_THREAD_EM_ASM(console.log,…)` (worker-thread
stderr isn't captured); the human confirms anything the automation can't see
(software cursor, in-game camera pans). Each sub-project ends with its own
verification listed above.

## Next step

Each sub-project gets its own `writing-plans` implementation plan when we start it,
beginning with **A (Map cache)**. This roadmap is the parent; the per-sub-project
plans are the children.
