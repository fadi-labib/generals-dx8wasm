# BYO first-run onboarding wizard — design

> **Status: design settled, awaiting review.** Seven decisions (D1–D7) are recorded in §4; every
> question that was open has been closed. One prerequisite task (D6, verify cinematics live) must
> complete before the feature ships.

Target deployment: a public host (`generals.fadilabib.com` or similar). The site ships the GPL
engine only; the player supplies their own retail Zero Hour install. Nothing is uploaded.

---

## 1. What was asked for

A first-run screen that:

1. lets the player point at their own game files,
2. asks what they want — skirmish only, videos, sounds, …,
3. shows what each choice costs in size,
4. says plainly that this installs on their PC and does not use the internet,
5. then boots the game normally,
6. and, on every later boot, checks the installed data is still what it should be — re-running the
   wizard if it is not.

## 2. Where we are starting from

This is not greenfield. Two overlapping implementations already exist:

| | |
|---|---|
| `generals-dx8wasm/web/byo-assets.js` (284 lines) | The live path. First-run picker (one button + progress bar), a **hardcoded** archive list mirroring `pack-assets.sh IN_GAME=1`, OPFS ingest, and both mount paths (MEMFS copy, or on-demand reads under `?opfs=1`). |
| `dx8wasm/web-runtime/onboard.{html,js}` (217 lines) | An SDK-level, profile-driven variant: `pickerSupported()`, `pickGameFolder()`, `requestPersistence()`, `isImported(profile)`. Generic over games via a profile object. |

D4 settles which one grows: the game-repo module. The SDK one stays, serving other games.

## 3. Measured sizes

Measured on the retail install (2026-08-06, `du -m`), not estimated. These are the numbers the
wizard will show, so they need to be right.

| Group | Archives | Size |
|---|---|---|
| **Core + UI** (required) | `INIZH` 18, `EnglishZH` 77, `W3DEnglishZH` 3, `WindowZH` 9, `TexturesZH` 213, `TerrainZH` 9 | **329 MB** |
| **In-game** (required to play) | `W3DZH` 181, `MapsZH` 38, base `Textures` 318, `W3D` 177, `Terrain` 47, `maps` 23 | **784 MB** |
| **Music + SFX** | `AudioZH` 23, `AudioEnglishZH` 56, `MusicZH` 34, `Music` 1, base `Audio` 123, `AudioEnglish` 100, base `Music` 152 | **489 MB** |
| **Speech** (EVA + unit voices) | `SpeechZH` 6, `SpeechEnglishZH` 243, base `Speech` 13, `SpeechEnglish` 257 | **519 MB** |
| **Cinematics** | 70 loose `.bik` files | **589 MB** |

Required floor: **1113 MB**. Everything: **2710 MB**.

Note this is larger than the 1.11 GB figure in `RESULTS-2026-08-05-opfs-ondemand-reads.md` — that
measurement used the shrunk asset set, not raw retail.

## 4. Decisions made

### D1 — The size number means disk and import time, not RAM

The wizard defaults to the on-demand path (`?opfs=1`). Under it, archives hold **0 MiB** in the
wasm heap regardless of how many were imported, so no toggle can honestly claim a memory saving.
What the choices actually buy is **space on the player's disk** and **one-time import duration**.

This matches the framing asked for — "installed on your PC, does not use the internet" — because
under on-demand reads that is literally what it is: files on their disk, read as needed.

**Consequence, and it is a real cost:** `?opfs=1` is currently opt-in, is not default anywhere,
and has never run on a phone or on iOS Safari. Making it the default promotes an unproven path to
the first thing every visitor touches. Its fallback to the in-RAM mount boots *identically*, so a
silent downgrade would go unnoticed unless the wizard surfaces it.

### D2 — An eight-step wizard, not a single screen

One decision per screen, with back/next, and a review step before the irreversible import. A
single screen carrying presets plus a customise disclosure was proposed and rejected.

| Step | Screen | What it does |
|---|---|---|
| 0 | Welcome | What this is; your files stay on this PC and are never uploaded |
| 1 | Compatibility | Folder-picker support, cross-origin isolation, storage quota, whether on-demand reads are available — **fails Firefox/Safari here, in seconds, with a reason** |
| 2 | Find your game | Folder picker, then report what was found: ZH archives, base-Generals subfolder, cinematics |
| 3 | What to install | Preset cards with sizes measured from *their* install; `▸ Customise` opens per-group checkboxes; live total checked against the step-1 quota |
| 4 | How to play | Full shell vs skirmish-only. States explicitly that this does not change the size |
| 5 | Review | Total, estimated time, destination, what is uploaded (nothing) — the gate before the multi-GB action |
| 6 | Installing | Per-archive progress, current file, do-not-close warning; requests storage persistence here |
| 7 | Ready | What was installed and where; `Play →` boots the engine |
| R | Repair | Not part of the first run. Entered from the boot-time verifier (D7) when installed data has drifted: lists what is missing and offers repair, re-install, or — for optional groups only — play without |

Presets, from §3:

| Preset | Contents | Size |
|---|---|---|
| Skirmish | required + music/SFX, no speech, no cinematics | **1.56 GB** |
| Full game | + speech | **2.07 GB** |
| Everything | + cinematics | **2.65 GB** |

Three properties this shape buys over one screen:

- **Dead-ends move to the front.** Today Firefox and Safari fail at the picker, after the player
  has committed attention. Step 1 fails them immediately, and is also where a `?opfs=1` fallback
  is disclosed — *before* step 5 promises a disk-resident install. This closes open question 6.
- **Validation is separate from choosing.** Step 3's numbers are measured from the picked folder,
  not from the table in §3. A copy with no `ZH_Generals/` shrinks the numbers rather than lying.
- **The import is gated behind a review.** It is the only irreversible, multi-minute, multi-GB
  action in the flow and should never be one click from a radio button.

**Re-entry:** a "Manage game data" item in the game's options reopens the wizard at step 3 — add
speech later, drop cinematics, delete everything. This closes open question 3.

### D3 — Offline support is out of scope; the wording narrows to match

`web/coi-serviceworker.js` is a pure header-injecting proxy: its fetch handler is `fetch(r)` →
re-wrap with COOP/COEP/CORP → return. There is **no** Cache API use anywhere in it, and neither
`game-html.mjs` nor `build-static.mjs` contains cache or manifest logic. So today:

| | Where | Downloaded |
|---|---|---|
| Game data (~2 GB, `.big`) | OPFS, the player's disk | never |
| Engine + page (9.0 MB `.wasm`, 328 KB `.js`, ~3.1 MB gzipped) | the server | every visit, subject to HTTP cache |

The wizard therefore must **not** claim offline play. Approved wording: *"your game files stay on
this PC and are never uploaded or downloaded — only the 3 MB engine loads from the server."*

Real offline support is a **separate follow-up** (see §8), deliberately kept out of this design so
it does not grow it.

### D4 — The wizard lives in the game repo; the SDK component stays

`web/byo-assets.js` grows into the wizard. It is the code actually in production, it already holds
the OPFS mount with its placeholder and buffering traps, and it is covered by
`byo-mount-test.mjs` and `opfs-archive-test.mjs`. Nothing new needs packaging into `dist/`.

The SDK's `dx8wasm/web-runtime/onboard.{html,js}` is **kept as-is**, not deleted. It is exercised
by `web-runtime/test/onboard.browser.test.mjs` in that repo's `npm test` and documented in
`web-runtime/README.md` as shipped surface for other own-the-assets ports — a different consumer,
not a duplicate of this work.

**Stated cost:** two onboarding implementations now exist and will drift. The game repo's is the
richer one; the SDK's stays a minimal profile-driven importer. If the SDK component turns out to
have no second consumer, delete it then rather than pre-emptively.

### D5 — The step-4 choice is persisted client-side and applied at runtime

Stored in `localStorage` (`gx.skirmishOnly`) and appended to `Module.arguments` as
`-skirmishonly` before the engine starts. No build-time change: `game-html.mjs:142` emits
`byo-assets.js` *after* the inline `var Module={…}` block, so `Module` already exists when the BYO
script runs and can be mutated in place.

The build-time `SKIRMISH_ONLY=1 build-static.mjs` flag stays and continues to mean "this
deployment is skirmish-only". When it is set, step 4 is skipped rather than shown and overridden.

**Trap for the plan:** that inline block is a bare `var Module={…}` assignment, which *clobbers*
any earlier `window.Module`. Script order is load-bearing; anything that moves `byo-assets.js`
above it silently loses the arguments.

**Structural consequence:** `web/byo-assets.js` is 284 lines and already carries ingest, both
mount paths, and the picker UI. Adding eight wizard steps to one file would make it the largest
thing in `web/` and mix presentation with the filesystem code that has been the source of every
hard bug here. The wizard UI belongs in a new sibling module (`web/byo-wizard.js`), with
`byo-assets.js` retaining ingest and mount and exposing what the wizard needs: probe capabilities,
scan a folder, ingest a selection, report progress.

### D6 — Cinematics are verified in a live tab before they are offered

`docs/VIDEO.md` records the Bink decode path as working and **headless-verified**
(`web-runtime/video-test.mjs`), deprioritised since 2026-07-26, and never re-confirmed in a live
browser tab. The wizard will not ask anyone to spend 589 MB on that.

**Prerequisite task, before the wizard can ship:** play the cinematics in a real tab on a real
GPU. If they play, the "Everything" preset offers the full 589 MB with confidence. If they do not,
the cinematics option is cut and the presets collapse to Skirmish / Full game, with `docs/VIDEO.md`
corrected to say so.

> **OUTCOME, 2026-08-06 — they do not play. Cinematics are cut.** Real-GPU captures at 7 s, 9 s,
> 11 s, 12 s, 16 s, 20 s and 30 s against a bundle holding `EA_LOGO.BIK` and `sizzle_review.bik`
> at the engine's own paths, with empty `Module.arguments`, all show the shell menu — at 7 s with
> 68 telemetry spans, so no movie ever occupied the screen. The cause is unexamined (see
> `docs/VIDEO.md`); it does not change this decision. **The `cinematics` group and the
> "Everything" preset are removed from the design**: presets are Skirmish (1.56 GB) and Full game
> (2.07 GB), and the only optional groups are speech and music.
>
> Found on the way, unrelated to the wizard but recorded because it blocked this measurement: a
> bundle over ~2 GB is split by `file_packager` into two chunks and `web/game-html.mjs` loads only
> the first, so the engine boots into missing data and dies — `OPEN-ITEMS.md` §2.

This is deliberately a gate, not a caveat: the whole point of showing a size number is that the
player can trust it, and "2.65 GB, but 589 MB of it might not do anything" spends that trust.

### D7 — A manifest and a boot-time verifier; repair before re-import

**The problem with today's check.** `hasAssets()` tests for the presence of a single marker file,
`.gx-complete`. If OPFS evicted archives under storage pressure, or an import died mid-write, or
the player cleared some site data, that marker survives and the game boots into a broken world with
no explanation. It is the marker-file version of the mistake this project has already documented:
an oracle that passes for the wrong reason.

**The manifest.** Written at the end of a successful import as `gx-assets/.gx-manifest.json`, and
replacing `.gx-complete` as the installed-ness oracle:

```json
{
  "schema": 1,
  "createdAt": "2026-08-06T13:22:00Z",
  "selection": { "preset": "full", "speech": true, "music": true, "cinematics": false },
  "skirmishOnly": false,
  "files": [ { "name": "INIZH.big", "path": "INIZH.big", "size": 18874368 } ]
}
```

**The verifier.** Runs at boot, before mount. For every manifest entry it takes `getFile().size`
from OPFS and compares. Metadata only — no reads, no hashing — so ~22 entries resolve in
milliseconds and it can run on every boot without being noticeable. It catches the three failures
that actually occur: file missing (eviction), size short (interrupted write), manifest absent.

| Verdict | Action |
|---|---|
| Every entry present and the right size | Mount and boot |
| Entries missing or short, **required** groups affected | Repair screen — repair, or full re-install |
| Entries missing or short, **optional** groups only (speech, music, cinematics) | Repair screen, plus "play without them", which rewrites the manifest to match reality |
| No manifest, or unparseable | Full wizard from step 0 |

**Repair.** The `FileSystemDirectoryHandle` from step 2 is persisted in IndexedDB at import time
(handles are structured-cloneable in Chromium). On drift, `queryPermission({mode:'read'})` decides:
`granted` proceeds; `prompt` needs one click, because browsers require a user gesture to re-grant;
`denied`, a missing handle, or a moved folder falls through to the full wizard. Repair re-imports
only the damaged entries — "3 files missing, 240 MB to repair" rather than 2 GB.

**Deep verification is opt-in.** Reading 2 GB on every boot would add seconds to an otherwise
instant load, to catch corruption OPFS does not realistically produce. "Verify game data" is a
button in the Manage screen instead: it reads every byte of every file, on demand, when someone
suspects something. That still computes no hash and cannot detect a file of the right length with
wrong contents — it catches a read that errors or truncates mid-stream, which the byte-count check
below cannot.

**Migration trap for the plan.** Installs made by the current build have `.gx-complete` and no
manifest. Treating "no manifest" as "not installed" would force every existing player through a
2 GB re-import on the day this ships. On first boot after the upgrade, synthesise a manifest by
walking what is already in OPFS and mark it `"inferred": true` — the sizes become the baseline
from then on, and nobody is re-imported for upgrading.

## 5. Tradeoffs worth stating plainly

**"Skirmish only" saves no disk.** Campaign maps live *inside* `MapsZH.big` and a `.big` cannot be
split, so the skirmish choice is a **runtime flag** (`-skirmishonly`) that hides Campaign, Load
Game, Replays and cinematics from the shell. It pairs naturally with skipping movies, which is the
only place it produces a number. The UI must not present it as if it saved bytes — that is the
single easiest way for this screen to lie.

**Two different kinds of choice.** "What to import" costs disk; "what game to present" costs
nothing. Presenting them together would be misleading, which is why D2 gives them separate steps
(3 and 4) and why step 4 states outright that it does not change the size.

**Audio is where the honesty pressure is.** Dropping speech saves 519 MB and the game gets
noticeably quieter (no EVA, no unit responses). Dropping music/SFX too saves 1008 MB and the game
feels broken rather than lean. So music/SFX should probably not be a top-level toggle at all, only
a customise-level one with a warning.

**Cinematics are 589 MB for content of uncertain live status.** Settled by D6: verified in a live
tab before the option exists at all, or cut.

**Quota.** 2.65 GB may exceed the browser's storage allowance. `navigator.storage.estimate()` is
checked in step 1 and the step-3 totals are reconciled against it; a half-written import that dies
on quota is the worst outcome here. Storage persistence is requested in step 6, before ingest, so
the browser does not evict a multi-GB import. The SDK's `requestPersistence()` is a one-line
`navigator.storage.persist()` wrapper — under D4 the game repo implements its own rather than
taking a dependency on the SDK's web assets.

**A partial import degrades honestly already.** `mountToFS` walks whatever OPFS holds, so importing
a subset works today — the engine simply finds fewer archives. What does *not* exist today is the
player later wanting more; D2's "Manage game data" re-entry adds it.

**The verifier trusts sizes, not contents.** D7's boot check is deliberately metadata-only, so it
cannot detect a file that is the right length but wrong inside. That is the correct trade for a
per-boot check — the failure modes OPFS actually produces are eviction and truncation, both of
which show up in the size — but it means "verified" in this design means "present and the expected
length", and the UI should not say more than that. The Manage screen's deep check reads every byte
instead of just the length, so it catches a read that errors or truncates mid-stream too — but it
still computes no hash and cannot detect a file of the right length with the wrong contents.

## 6. What this does not change

The engine, the mount paths, the OPFS I/O worker, archive precedence, and the determinism gates
are all untouched. This is a web-layer feature confined to the first-run screen and whatever
records the player's selection.

## 7. Questions raised, and where each was settled

| | Question | Resolution |
|---|---|---|
| 1 | Which implementation grows into this? | D4 — the game repo; the SDK component is kept for other consumers |
| 2 | How to offer cinematics? | D6 — verify live first, then offer in full or cut |
| 3 | Changing your mind later? | D2 — "Manage game data" re-enters the wizard at step 3 |
| 4 | Where the skirmish-only flag lives | D5 — `localStorage` + `Module.arguments` at runtime |
| 5 | Firefox and Safari | D2 — step 1 is a capability gate that fails them with a reason |
| 6 | `?opfs=1` silent fallback | D2 — step 1 detects and discloses it before step 5 promises anything |

## 8. Follow-up, deliberately not in this design

**Offline play via engine precaching.** Extend `coi-serviceworker.js` with a cache-first branch
precaching the ~9.5 MB of engine and web assets (`index.html`, `GeneralsXZH.{js,wasm}`,
`byo-assets.js`, `opfs-io-worker.js`, `touch-controls.js`, `telemetry.js`, `user-data.js`), with a
cache-version and update path. Negligible next to the 2 GB already on disk, and it is the
difference between "your files are local" and "this works on a plane".

It also fixes a defect that exists today independent of the wizard: the service worker's fetch
handler `.catch`es network failure with only a `console.error`, so `respondWith` resolves to
`undefined` and the request fails outright. A disconnected reload currently yields a broken page
rather than a cached one.

---

## Session note

Unrelated to this design, from the same session: `scripts/build-engine.sh` now primes the
Emscripten ports cache (`embuilder build zlib freetype`) before configuring, fixing a
`duplicate symbol: inflate_copyright` link failure that only occurs on a fresh emsdk
(commit `8178e4b`).
