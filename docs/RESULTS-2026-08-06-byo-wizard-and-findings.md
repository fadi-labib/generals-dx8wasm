# 2026-08-06 — BYO onboarding wizard, and everything the session found

One session, three separable outcomes: a build fix that unblocked a fresh machine, a shipped
feature (the bring-your-own-assets wizard), and a pile of findings — several of which changed the
feature before it was built, and two of which are open bugs in the port that have nothing to do
with the wizard.

Read §2 if you only want the bugs. Read §5 if you are about to test it.

---

## 1. What shipped

`main` merge commit `cbe5745`, 28 commits on `feat/byo-onboarding-wizard`.

The one-button asset picker is replaced by an **eight-step wizard**:

| Step | What it does |
|---|---|
| 0 Welcome | Your files stay on this PC and are never uploaded |
| 1 Compatibility | Folder-picker support, secure context, cross-origin isolation, storage quota — **fails Firefox/Safari here, in seconds, with a reason** |
| 2 Find your game | Folder picker, then reports what was found per group |
| 3 What to install | Skirmish / Full game, sizes measured from *that* install, `▸ Customise`, live total checked against quota |
| 4 How to play | Full shell vs skirmish-only, stating that this does not change the size |
| 5 Review | The gate before the only irreversible action |
| 6 Installing | Per-archive progress, requests storage persistence |
| 7 Ready | What was installed and where |
| R Repair | Not part of the first run — see below |

Plus, on **every later boot**: read the manifest, verify the install against it by byte size, and
route to one of four outcomes — boot, repair, first-run wizard, or *adopt* a pre-wizard install.

**Design decisions** are in
[`superpowers/specs/2026-08-06-byo-onboarding-wizard-design.md`](superpowers/specs/2026-08-06-byo-onboarding-wizard-design.md)
(D1–D7). The **implementation plan** and its 18 tasks are in
[`superpowers/plans/2026-08-06-byo-onboarding-wizard.md`](superpowers/plans/2026-08-06-byo-onboarding-wizard.md).

### The three claims the feature refuses to make

This is the spine of the whole design, and each is asserted by a test that fails if the wording
drifts back:

1. **Not "plays offline."** `coi-serviceworker.js` is a pure header-injecting proxy with no Cache
   API use, so the ~3 MB engine is fetched from the server on every visit. Only the *data* is
   local. Offline precaching is a follow-up, deliberately out of scope (design §8).
2. **Not "contents verified."** The boot check compares **byte length only** — metadata, no reads,
   ~22 entries in milliseconds. It catches the two failures browser storage actually produces
   (eviction, truncation) and cannot catch a file of the right length with wrong contents. Even
   the Manage screen's opt-in deep check re-reads every byte but still only compares length; it
   computes no hash, and the word "hash" was purged from the code and docs once that was noticed.
3. **Not "skirmish only saves space."** Campaign maps live inside `MapsZH.big` and a `.big` cannot
   be split, so that choice hides menu entries and saves zero bytes. Step 4 says so outright.

### Measured sizes (retail install, `du -m`)

| Group | Size |
|---|---|
| Core + UI (required) | 329 MB |
| Maps and models (required) | 784 MB |
| Music + SFX | 489 MB |
| Speech | 519 MB |

Floor **1113 MB**; presets land at **1.56 GB** (Skirmish) and **2.07 GB** (Full game). These are
larger than the 1.11 GB in the OPFS results doc — that measured the *shrunk* asset set, not raw
retail.

### On-demand OPFS reads are now the default

`?opfs=1` became the default with `?opfs=0` as the escape hatch, because the wizard tells the
player their data lives on their disk and is read as needed — which is only true on that path.
Verified by the counter gate, **with no query string**: `opfs.read.count = 2201`, 208.8 MiB served
through OPFS, archive bytes resident in the wasm heap **1133 → 0 MiB**.

---

## 2. Findings that are open bugs in the port

Neither is caused by the wizard. Both were found while building it.

### 2a. A bundle over ~2 GB silently loses half its data ❌

`file_packager` splits a large bundle into `assets.data` + `assets_1.data` (+ `assets_1.js`) and
warns while doing it. But [`web/game-html.mjs`](../web/game-html.mjs) injects **only
`assets.js`**. The second chunk is never loaded, so the data it holds is simply absent and the
engine dies during init.

Measured: a 2031 MB `IN_GAME=1 MOVIES=1` bundle reported `[gx] assets 100%`, logged
`WW3D::Init() returned: 0`, then produced **zero telemetry spans** at 20 s, 55 s and 120 s. A
1467 MB single-chunk bundle on the *same engine* reached the shell menu at 60 FPS in 7 s.
Evidence: [`img/2026-08-06-split-bundle-dead.png`](img/2026-08-06-split-bundle-dead.png).

It has not bitten before because the shipped bundle is 1.27 GiB, under the threshold. It bites the
moment anyone adds the full movie set, or full art plus speech. Tracked in
[`OPEN-ITEMS.md`](OPEN-ITEMS.md) §2.

### 2b. Cinematics never reach the player ❌

The intro does not play in a live tab even with the movies correctly packed. Real-GPU captures at
**7, 9, 11, 12, 16, 20 and 30 seconds** against a bundle holding `EA_LOGO.BIK` and
`sizzle_review.bik` at the engine's own paths (confirmed in `assets.js`), with an empty
`Module.arguments` so nothing suppressed the intro, **all show the shell menu** — at 7 s with only
68 telemetry spans, so the menu is up essentially at boot and no movie ever occupied the screen.
Evidence: [`img/2026-08-06-cinematics-no-intro.png`](img/2026-08-06-cinematics-no-intro.png).

**The cause was not investigated.** Two candidates, neither ruled out: an INI `PlayIntro` flag
clearing `m_playIntro` before `GameClient.cpp:531` tests it, or `playLogoMovie` failing to open the
file and returning immediately. `GameClient.cpp` has no Emscripten guard, so the code path is
compiled in. See [`VIDEO.md`](VIDEO.md).

**Consequence for this feature:** the cinematics group and the "Everything" preset were cut before
they were built. The design made this a gate rather than a caveat — the point of showing a size
number is that the player can trust it, and "2.65 GB, but 589 MB of it might not do anything"
spends that trust.

---

## 3. Findings in the wizard code, and where they came from

Every task was implemented against a written brief, reviewed by an independent agent, and
sabotage-tested. The interesting part is **which class of defect each layer caught**, because it
says something about where to spend review effort next time.

### 3a. Two Critical defects that only the whole-branch review could see

Both live at the seams *between* tasks written in separate sessions. Each task was individually
correct; together they dead-ended. Both were reproduced in a browser before being reported.

**C1 — re-entering the wizard dead-ended, and in one path parked the engine forever.**
`content.canAdvance` required `ctx.caps`, which only `compat.onEnter` ever wrote. Two flows switch
into the first-run list and jump straight to `folder`, skipping `compat`: Manage's "Change what is
installed", and the install step's "Start over" after a failed repair. Result: "What to install"
with Next permanently disabled and a quota line reading `0.56 GB of 0.00 GB free`. On the repair
path, `decideAndPrepare` was `await`ing `run()`, so the promise never resolved, no reload was in
flight, and `gx-byo-assets` was never released — **the engine hangs forever**. Fixed by giving
`content` its own lazy capability probe.

**C2 — a "full re-install" imported one file, after a review screen promising 0.93 GB.**
`ctx.repairOnly` was set by the repair button but never cleared on a flow switch, so a subsequent
full install called `ingest` with `only: ["SpeechZH.big"]` — and because `only` was truthy, took
the manifest-*merge* branch too, preserving stale entries for files still missing. The next boot
verified dirty and returned to repair: a loop, after the player was told they had reinstalled a
gigabyte. The review screen is this feature's stated trust gate and is the one screen that must not
be able to lie. Fixed by clearing `repairOnly` at every flow switch.

### 3b. Five Important defects from the same review

- **`adopt()` treated an interrupted import as complete.** It accepted any storage tree containing
  one `.big` and ignored `.gx-complete`, which the old build wrote *only* after a successful
  import. Close the tab after two archives are written and the next boot would synthesise a
  manifest from those two, `verify()` would pass forever, and the game would boot into missing
  assets with no repair prompt — precisely the "oracle that passes for the wrong reason" the
  manifest exists to kill. Now requires the marker.
- **Repairing a damaged `Data/Scripts` file threw "No game files found here"** against a perfectly
  good folder, because the repair list is filtered from archives while loose scripts are copied
  separately. The player's only remaining option was a full re-import.
- **The headline promise was asserted from a weaker probe than the path that runs.** The compat
  screen said "Game data can stay on disk" based on cross-origin isolation alone, while
  `mountViaOpfs` can additionally fall back for four other reasons — each a bare `console.warn`.
  Nothing recorded the downgrade anywhere the UI could see it. Now every failure path writes
  `window.__gxOpfs = { on: false, reason }`, and `?opfs=0` no longer shows the promise.
- **`Music.big` was in two group lists**, so the scan resolved both to the same file and
  **double-counted its size** — a wrong number on the screen whose entire premise is that the
  number is measured from the player's own copy — while the deduped import silently dropped the
  base-game copy (~152 MB) entirely.
- **The Manage screen has no entry point.** `GXByo.openManage()` is implemented, tested and
  shipped, but nothing calls it; its step list had a dead tail reading "Step 1 of 5". Trimmed, and
  the missing in-game menu item is recorded as engine-side work in `OPEN-ITEMS.md`.

### 3c. A gate this branch broke, red and unnoticed

Making on-demand reads the default turned archives into deliberate zero-byte MEMFS placeholders,
which broke `byo-mount-test.mjs`'s contents assertion. It survived four commits **because that test
was not wired into `scripts/ci.sh`**. It now loads with `?opfs=0` to exercise the fallback path it
was written for, carries a header explaining why the flag must not be deleted, gained a pass
asserting the placeholder design under the default, and **is wired into CI**.

That is the lesson worth keeping: a correct-looking test that is red and unreferenced is
indistinguishable from one that passes.

**The sweep is now done.** Seven harnesses were never named by `scripts/ci.sh`:

| Harness | State when found | Now |
|---|---|---|
| `mp-test.mjs` | green, ungated | **fast list** — browser, no engine, no game data |
| `touch-test.mjs` | green, ungated | heavy list — engine, no game data |
| `broker-test.mjs` (web-runtime) | green, ungated | heavy list — engine, no game data |
| `glloss-test.mjs` | **RED**, ungated | heavy list, after fixing it |
| `audio-decode-test.mjs` | needs game data, and starts no server | heavy list behind a loud SKIP, with `serve_on 8153` |
| `options-lod-test.mjs` | takes `<url> <LOD>` args | left out on purpose, reason recorded in `ci.sh` |
| `save-load-test.mjs` | ~8 min, GPU + assets | left out on purpose, reason recorded in `ci.sh` |

`glloss-test` is the one that mattered, and it had **the same shape as `byo-mount-test`**: red for a
config reason nobody could see. It read the context-lost glue from a hardcoded `build/wasm-engine`
while the server it spawned honoured `GX_BUILD_DIR`, so pointing the run at a Release tree made it
read one build and drive another — and with only a Release tree on disk it died on `ENOENT` before
its first assertion. One line. It passes now.

A note on the two left ungated: writing *why* into `ci.sh` is the point. An undocumented omission
is indistinguishable from an oversight, and the next sweep pays to rediscover it.

### What the sweep also settled about the 12 path-fixed harnesses

[`RESULTS-2026-08-06-hardcoded-paths.md`](RESULTS-2026-08-06-hardcoded-paths.md) had to record 12
harnesses as syntax- and path-checked but never executed. Running them moved four into "proven":
`glloss-test`, `touch-test`, `mp-loss-test` and `mp-mesh-n` (at `N=2`) all pass with a Release
engine and **no game data at all** — the MP ones are transport-only by design.

`user-data-test` and `lifecycle-test` were tried and genuinely need assets; `lifecycle-test` says so
itself (*"engine never reached a running skirmish (0 logic.frame records)"*). Those two plus
`mp-2p`, `mp-lobby-n`, `mp-nav`, `replay-determinism-test`, `scratch-capture` and `video-test` still
need the machine with the retail install. Six remain untested, not twelve.

### 3e. Player-supplied filenames could inject script ❌ → fixed (`BY-01`)

Found while restyling the wizard, not by a security pass — which is the uncomfortable part.

`byo-wizard-steps.js` renders through `innerHTML` so its own copy can carry `<b>` and `<code>`.
Several values flowing into it are **not** from that file:

| Value | Origin |
|---|---|
| the install status line | `byo-assets.js` builds `'Copying ' + found[j].name` — a filename from the picked folder |
| `Data/Scripts/` entries | enumerated from the folder, name used verbatim |
| the repair screen's damaged list | filenames out of the boot verdict |
| the deep check's problem list | the same |

A folder holding a file named `<img src=x onerror=…>` therefore executed script inside a
**cross-origin-isolated page holding the player's game data**. It needs a prepared folder rather
than a remote attacker, so it is self-XSS in the common case — but "download this Zero Hour rip"
is exactly how people acquire these files, and the wizard's entire pitch is that pointing it at a
folder is safe.

Fixed with an `esc()` on every value that is not a source literal. Gated in
`byo-wizard-steps-test.mjs` with three checks (no script ran, no element was created, the name is
shown as text), and **verified by sabotage**: deleting the one `esc(name)` call makes the gate fail
with `window.__pwned === 1` and a real `<img>` in the DOM.

The general rule now written into that file: **source literal → raw, anything else → `esc()`.**

### 3f. The import skipped loose content outside the archives ❌ → fixed (`BY-02`)

Reported by a player, mid-game: *"the pointer shapes are not matching the original."*

BYO copied the `.big` archives and loose `Data/Scripts`, and nothing else. A retail install also keeps
content the archives do not contain:

| `Data/` | contents | size | was imported? |
|---|---|---|---|
| Scripts | 3 files | 2.2 MB | yes |
| **Cursors** | **52 `.ani`** animated cursors | 0.2 MB | **no** |
| **WaterPlane** | **32 `.tga`** water textures | 0.5 MB | **no** |
| Movies + English | 39 `.bik` | 281.7 MB | no, deliberate |

Both missing directories are now imported. 700 KB, so there was no trade-off to weigh.

**Why nothing caught it, which is the part worth keeping.** Engine `f0f249d7d` added a
**system-cursor fallback**: with no cursor files the game does not fail, it draws plain arrows and
carries on. Water without its textures likewise renders, just wrongly. Every gate stayed green
because every gate asks *did it boot*, and it did. This is the project's characteristic failure in
new clothes — the checks confirmed a state that was real and said nothing about the state that
mattered. Only a human looking at the screen could see it.

**The two asset paths had drifted and nothing compared them.** `scripts/pack-assets.sh` has always
bundled `cursors.data` **separately** (236 KB) — the packed build was correct the whole time. BYO was
written later and reimplemented the file list without one. A diff of "what does each path put in the
filesystem" would have found it in a minute and nobody had reason to run one.

`Data/Movies` and `Data/English` stay out on purpose: ~282 MB of Bink video feeding a path that does
not reach the player at all yet (§2b). Revisit when cinematics work.

Gated in `byo-ingest-test.mjs` — the fake folder now contains Cursors, WaterPlane and Movies, and the
test asserts the first two arrive and the third does not. Sabotage-verified: dropping either
directory from the import list fails the run.

### 3d. Eight defects in the plan itself, caught by implementers

The plan was written with complete code in each task. Implementers found eight places where that
code was wrong — each caught because the task's own test failed first:

| # | Defect | Consequence had it shipped |
|---|---|---|
| 1 | `adopt()` carried a `cinematics: has('cinematics')` key that is structurally always false | Dead key inviting a group that does not exist |
| 2 | `showPicker` still called the deleted `ingestFromFolder` | Live `ReferenceError` on the folder-picker button |
| 3 | The IndexedDB `tx()` helper misread a legitimately-`undefined` result as "not ready" | `clear()` silently did nothing; the folder handle could never be forgotten |
| 4 | Back/Next handlers called `refresh()` instead of `enter()` | **`onEnter` would never fire on navigation** — the capability probe would silently never run |
| 5 | `run()` never called `setFlow` despite the interface saying it does | No flow would ever be selected from `mode` |
| 6 | The wizard's `ctx.selection` carried the same dead `cinematics` key | Flowed into `ingest`'s options |
| 7 | A test called `run()` twice, producing duplicate `#gxw-root` ids | Assertions passing by DOM order — accidental green |
| 8 | A delete-flow test raced the async chain, ~1-in-3 flaky | Intermittent CI failures with no real cause |

Defect 4 is the one worth remembering. It would not have thrown, would not have failed a build, and
would have made the compatibility step quietly do nothing.

---

## 4. The build fix (separate from the feature)

A fresh machine could not link the engine: `wasm-ld: error: duplicate symbol: inflate_copyright`.

**Root cause.** Emscripten builds its ports lazily. On a fresh SDK the sysroot holds no
`zlib.h`/`libz.a` at *configure* time, so the engine's
`Core/Libraries/Source/Compression/CMakeLists.txt` takes the else-branch of `find_package(ZLIB)`
and fetches a second zlib from GitHub. At *link* time `-sUSE_ZLIB=1` builds and links the port
anyway — two zlibs, one `inflate_copyright`.

Proven in isolation with a two-line `CMakeLists.txt` and a scratch `EM_CACHE`: cold cache →
`ZLIB_FOUND=FALSE`; after `embuilder build zlib` → `ZLIB_FOUND=TRUE`. Nothing changed but the ports
cache, and the branch flips.

Why it looked machine-specific: whoever builds anything with `-sUSE_ZLIB=1` first primes the cache
by accident and never sees it again.

**Fix** (`scripts/build-engine.sh`, commit `8178e4b`, since hardened further): run
`embuilder build zlib freetype` before configuring. A no-op once the cache is warm. A stale
`build/` dir must still be deleted, because `ZLIB_LIBRARY_RELEASE-NOTFOUND` is cached.

Re-verifying this fix on the machine that first hit the bug turned up three more defects in the
same script, plus the half of the zlib collision the error message hid — a `inflate_fast` ABI
mis-bind that a *clean* link would have carried into the binary silently:
[`RESULTS-2026-08-06-build-guards-and-races.md`](RESULTS-2026-08-06-build-guards-and-races.md)
(`fe4037b`).

---

## 5. How to test this

### Automated

```bash
bash scripts/ci.sh                      # 11 wizard gates, no engine or game data needed
```

Heavy gates need a real GPU and a Release engine:

```bash
BUILD_TYPE=Release scripts/build-engine.sh z_generals
BYO=1 GX_BUILD_DIR=build/wasm-engine-release node scripts/build-static.mjs
node web-runtime/byo-packaging-test.mjs
node web-runtime/byo-boot-test.mjs
node web-runtime/byo-mount-test.mjs
```

The one that proves on-demand reads actually happen (needs your retail files, read-only):

```bash
GX_ASSET_SRC="/path/to/Command and Conquer Generals Zero Hour" \
  node web-runtime/opfs-archive-test.mjs
```

**Booting is not evidence** for anything OPFS-related — every failure path falls back to the
in-memory mount and boots identically. Only `opfs.read.count` settles it.

### By hand

```bash
BYO=1 GX_BUILD_DIR=build/wasm-engine-release node scripts/build-static.mjs
cd dist && python3 -m http.server 8200
# Chrome → http://127.0.0.1:8200/GeneralsMD/
```

Clear site data first (DevTools → Application → Storage → Clear site data) or you will skip the
first run. Then walk **T7** in [`MANUAL-TESTS.md`](MANUAL-TESTS.md) — the only test that can say
whether a stranger would trust this screen with their game folder.

To exercise repair: delete one `.big` from OPFS (Application → Storage → File System) and reload.

Console checks:

```js
crossOriginIsolated     // false => stop, nothing else can work
window.__gxOpfs         // {on:true, sync:N, ...} or {on:false, reason:'...'}
```

---

## 6. Still open

| | |
|---|---|
| **Split bundles > 2 GB lose data** | §2a. Real bug, unrelated to the wizard |
| **Cinematics never play** | §2b. Cause unexamined |
| **Manage has no in-game entry point** | `GXByo.openManage()` is API-only; needs a `.wnd` entry plus callback in the engine |
| **Offline play** | Not supported; needs engine precaching in the service worker (design §8) |
| **No phone has run any of this** | `MANUAL-TESTS.md` T1/T2b remain the highest-value human tests |
| **The rest of `web-runtime/` unswept** | §3c — other tests may be red and unreferenced |
| **`opfs-archive-test`'s Pss check** | Fails at noise level (45 vs 47 MiB) on both paths; the MEMFS 1133→0 assertion above it carries the real proof |

### Known limitations accepted during the build

These were reviewed, judged non-blocking, and are recorded here because the execution ledger that
held them does not survive the branch.

- **Two fixes have no dedicated covering test.** The `setFlow` return-value check and the
  played-without `path`-vs-`name` filter were verified by inspection and are exercised indirectly
  (the former by the boot test's fallback paths, the latter only reachable through
  "play without them"). Worth a test; not worth blocking on.
- **The boot-completion oracle is a proxy.** It waits on an engine `[INI]` console line plus an
  `FS.stat`, because `Module.calledRun` is not an exported runtime method in this build and
  exporting it would need an engine relink. Both signals were sabotage-verified in both directions.
- **`ctx.repairOnly` is cleared at three call sites** rather than derived from `ctx.mode` where
  `install` builds its ingest options. A fourth flow switch added later would have to remember to
  clear it — the failure mode is C2 in §3a, which is not a cheap one to rediscover.
- **The plan document still names an "Everything" preset** in one place, a planning artifact
  predating the cinematics cut. The shipped docs and code do not.
- **The heavy CI gates need a real GPU and a Release engine**, so `byo-packaging`, `byo-boot` and
  `byo-mount` only run on a local `CI_HEAVY=1` pass. `byo-packaging-test.mjs` needs no GPU and
  could move to the fast list if a BYO `dist/` were built there.
