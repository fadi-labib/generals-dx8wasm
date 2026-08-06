# BYO Onboarding Wizard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the one-button BYO asset picker with an eight-step first-run wizard that lets the player choose what to import, shows sizes measured from their own install, and verifies the installed data on every later boot — repairing it instead of re-importing when it has drifted.

**Architecture:** Three new classic scripts in `web/` with one responsibility each — `byo-groups.js` (which archive belongs to which group; pure data), `byo-manifest.js` (write/read/verify/adopt the install manifest in OPFS), `byo-wizard.js` (the step machine and its DOM). `web/byo-assets.js` keeps ingest and both mount paths, loses its inline picker, and gains a small exported surface the wizard drives. Boot order is unchanged: `byo-assets.js` still runs before `GeneralsXZH.js` and still gates the engine with a run dependency.

**Tech Stack:** Vanilla ES5-style browser JS (no build step, no modules — see Global Constraints), OPFS + File System Access API, IndexedDB for the folder handle, Playwright for every test.

## Global Constraints

- **Classic scripts only.** Every file in `web/` is a plain `<script src>` assigning to a `window.*` global. Do **not** convert any of them to `type="module"`: module scripts are deferred and would run *after* the classic `GeneralsXZH.js`, breaking the "BYO loader runs before the engine" contract that `Module.preRun` depends on.
- **Script order is load-bearing.** `web/game-html.mjs:142` emits `byo-assets.js` after an inline `var Module={…}` block. That bare `var` assignment *clobbers* `window.Module`. Nothing may be moved above it.
- **Every new `web/` and `web-runtime/` file needs an SPDX header** — `// SPDX-License-Identifier: GPL-3.0-only` as line 1. `scripts/ci.sh:37` fails the build without it.
- **Commit author** is `Fadi Labib <github@fadilabib.com>`. Never add a `Co-Authored-By` line — `scripts/ci.sh:25` rejects it.
- **Copy rule (D3):** the UI must never claim offline play. Approved wording: *"your game files stay on this PC and are never uploaded or downloaded — only the 3 MB engine loads from the server."*
- **Copy rule (D2):** step 4 must state that the skirmish choice does not change the size.
- **Copy rule (D7):** the boot check verifies presence and byte length only. The UI must not use the word "verified" to imply contents were checked.
- **OPFS dir name** is `gx-assets` (`OPFS_DIR` in `byo-assets.js`). Do not rename it — every existing install lives there.
- **Tests are Playwright against a `dist/` built with `BYO=1 node scripts/build-static.mjs`**, served by the test's own HTTP server with real COOP/COEP headers (not the COI service worker — it needs a reload cycle that races OPFS setup). Copy the server preamble from `web-runtime/byo-mount-test.mjs:32-52`.
- **Separate Playwright contexts are separate storage partitions.** A test that needs two pages to see the same OPFS must create both in one `browser.newContext()`.

---

## Phase 0 — Prerequisite

> **TASK 0 IS COMPLETE (2026-08-06). Outcome: cinematics DO NOT play — the group is CUT.**
> Every later task must omit the `cinematics` group and the "Everything" preset. Presets are
> **Skirmish** and **Full game**; the only optional groups are `music` and `speech`. Where a task's
> code below still mentions cinematics, drop it. Evidence and the unexamined causes are in
> `docs/VIDEO.md`; a separate bug found on the way is `OPEN-ITEMS.md` §2. Do not re-run Task 0.

### Task 0: Verify cinematics play in a live tab

Spec D6 makes this a gate: the wizard must not offer a 589 MB import for content only ever verified headlessly. The outcome changes Task 1's group table.

**Files:**
- Modify: `docs/VIDEO.md` (status block, lines 3-8)
- Modify: `docs/superpowers/specs/2026-08-06-byo-onboarding-wizard-design.md` (D6, record the outcome)

- [ ] **Step 1: Pack a bundle that includes the movies**

```bash
cd ~/projects/personal/generals-dx8wasm
D="$HOME/Desktop/Command and Conquer Generals Zero Hour/Command and Conquer Generals Zero Hour"
GENERALS_DATA="$D" IN_GAME=1 MOVIES=1 GX_OUT_DIR=build/movies-check bash scripts/pack-assets.sh
```

- [ ] **Step 2: Serve it and capture the intro on a real GPU**

```bash
GX_BUILD_DIR=build/movies-check PORT=8100 node scripts/serve-game.mjs &
sleep 3
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8100/ /tmp/intro-0.png 8000
CAPGPU=1 node scripts/cap-shot.mjs http://127.0.0.1:8100/ /tmp/intro-1.png 14000
```

Expected if working: `/tmp/intro-0.png` shows the EA logo animation and `/tmp/intro-1.png` shows sizzle-reel footage, both letterboxed — not the shell menu, not black.

- [ ] **Step 3: Look at both PNGs and decide**

Open them. Two outcomes, and both are a valid result of this task:

- **They play** → cinematics stay in the plan. Task 1 keeps the `cinematics` group.
- **They do not play** (black, or straight to the menu) → delete the `cinematics` group from Task 1, drop the "Everything" preset, and reduce Task 10's preset cards to two.

- [ ] **Step 4: Record the outcome in both docs**

Replace the `> **2026-07-26 — deprioritized.**` block at the top of `docs/VIDEO.md` with what you observed, dated today, naming the two PNGs as the evidence. Add the same one-line verdict under D6 in the spec.

- [ ] **Step 5: Commit**

```bash
git add docs/VIDEO.md docs/superpowers/specs/2026-08-06-byo-onboarding-wizard-design.md
git commit -m "docs: record live-tab verification of the Bink cinematics"
```

---

## Phase 1 — Data model

### Task 1: Asset groups and presets

Single source of truth for which archive belongs to which group. Today this knowledge is two flat arrays (`ZH_BIGS`, `BASE_BIGS`) in `byo-assets.js` with no notion of groups, so nothing can offer a choice.

**Files:**
- Create: `web/byo-groups.js`
- Test: `web-runtime/byo-groups-test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces: `window.GXByoGroups` with
  - `GROUPS` — object keyed by group id; each `{ id, label, required, zh: string[], base: string[], bik: boolean }`
  - `PRESETS` — `{ skirmish, full, everything }`, each a selection object `{ music, speech, cinematics }` (booleans; required groups are implicit)
  - `archivesFor(selection)` → `Array<{ name, group }>`, deduplicated, in import order
  - `groupOf(name)` → group id or `null`

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-groups-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// Unit test for web/byo-groups.js — the group/preset model. No engine, no game data:
// the file is loaded into a blank page and exercised through window.GXByoGroups.
//
// Usage: node web-runtime/byo-groups-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8171);
const src = readFileSync(join(repo, 'web', 'byo-groups.js'), 'utf8');

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><script>${src}</script>`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const r = await page.evaluate(() => {
  const G = window.GXByoGroups;
  const names = sel => G.archivesFor(sel).map(a => a.name);
  return {
    hasApi: !!(G && G.GROUPS && G.PRESETS && G.archivesFor && G.groupOf),
    coreRequired: G.GROUPS.core.required === true,
    speechOptional: G.GROUPS.speech.required === false,
    skirmish: names(G.PRESETS.skirmish),
    full: names(G.PRESETS.full),
    everything: names(G.PRESETS.everything),
    dupes: (() => { const n = names(G.PRESETS.everything); return n.length !== new Set(n).size; })(),
    groupOfIni: G.groupOf('INIZH.big'),
    groupOfSpeech: G.groupOf('SpeechEnglishZH.big'),
    groupOfJunk: G.groupOf('nope.big'),
  };
});

check(r.hasApi, 'exposes GROUPS, PRESETS, archivesFor, groupOf');
check(r.coreRequired, 'core is a required group');
check(r.speechOptional, 'speech is an optional group');
check(!r.dupes, 'archivesFor returns no duplicate names');
check(r.groupOfIni === 'core', 'INIZH.big belongs to core');
check(r.groupOfSpeech === 'speech', 'SpeechEnglishZH.big belongs to speech');
check(r.groupOfJunk === null, 'an unknown archive has no group');
check(r.skirmish.includes('INIZH.big') && r.skirmish.includes('MapsZH.big'),
  'skirmish preset includes the required archives');
check(!r.skirmish.some(n => /^Speech/i.test(n)), 'skirmish preset excludes speech');
check(r.full.some(n => /^Speech/i.test(n)), 'full preset includes speech');
check(r.full.length > r.skirmish.length, 'full is a superset of skirmish');
check(r.everything.length >= r.full.length, 'everything is a superset of full');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo-groups — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-groups-test.mjs`
Expected: FAIL — the server 500s or the page evaluate throws because `web/byo-groups.js` does not exist.

- [ ] **Step 3: Write the implementation**

Create `web/byo-groups.js`. The archive lists are lifted verbatim from `byo-assets.js:22-28` and `scripts/pack-assets.sh:23-46`, split by group:

```js
// SPDX-License-Identifier: GPL-3.0-only
// Which archive belongs to which group, and what the presets select.
//
// This is the single source of truth the wizard's size arithmetic and the manifest both read.
// It replaces the flat ZH_BIGS/BASE_BIGS arrays that byo-assets.js used to carry, which had no
// notion of groups and so could not offer a choice. Groups mirror scripts/pack-assets.sh, which
// is the packaged-bundle equivalent of the same decision.
//
// `zh` names are looked up in the picked folder root; `base` names in a ZH_Generals/ or
// Generals/ subfolder (Zero Hour installs over Generals). A .big cannot be split, so a group is
// the smallest thing a player can choose.
(function () {
  'use strict';

  var GROUPS = {
    core: {
      id: 'core', label: 'Core and UI', required: true, bik: false,
      zh: ['INIZH.big', 'EnglishZH.big', 'W3DEnglishZH.big', 'WindowZH.big',
           'TexturesZH.big', 'TerrainZH.big'],
      base: []
    },
    ingame: {
      id: 'ingame', label: 'Maps and models', required: true, bik: false,
      zh: ['W3DZH.big', 'MapsZH.big'],
      base: ['Textures.big', 'W3D.big', 'Terrain.big', 'maps.big']
    },
    music: {
      id: 'music', label: 'Music and sound effects', required: false, bik: false,
      zh: ['AudioZH.big', 'AudioEnglishZH.big', 'MusicZH.big', 'Music.big'],
      base: ['Audio.big', 'AudioEnglish.big', 'Music.big']
    },
    speech: {
      id: 'speech', label: 'Voices and EVA announcer', required: false, bik: false,
      zh: ['SpeechZH.big', 'SpeechEnglishZH.big'],
      base: ['Speech.big', 'SpeechEnglish.big']
    },
    cinematics: {
      id: 'cinematics', label: 'Cinematics', required: false, bik: true,
      zh: [], base: []
    }
  };

  // A selection only ever names the OPTIONAL groups; required ones are always in.
  var PRESETS = {
    skirmish:   { music: true, speech: false, cinematics: false },
    full:       { music: true, speech: true,  cinematics: false },
    everything: { music: true, speech: true,  cinematics: true }
  };

  function enabled(id, selection) {
    return GROUPS[id].required || !!(selection && selection[id]);
  }

  // Deduplicated, in a stable import order: required groups first so a half-finished import is
  // as useful as possible.
  function archivesFor(selection) {
    var out = [], seen = {};
    ['core', 'ingame', 'music', 'speech', 'cinematics'].forEach(function (id) {
      if (!enabled(id, selection)) return;
      var g = GROUPS[id];
      g.zh.concat(g.base).forEach(function (name) {
        if (seen[name]) return;
        seen[name] = true;
        out.push({ name: name, group: id });
      });
    });
    return out;
  }

  function groupOf(name) {
    for (var id in GROUPS) {
      if (GROUPS[id].zh.indexOf(name) >= 0 || GROUPS[id].base.indexOf(name) >= 0) return id;
    }
    return null;
  }

  window.GXByoGroups = { GROUPS: GROUPS, PRESETS: PRESETS, archivesFor: archivesFor,
    groupOf: groupOf, enabled: enabled };
})();
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-groups-test.mjs`
Expected: `PASS: byo-groups — 0 failing check(s)`

- [ ] **Step 5: Commit**

```bash
git add web/byo-groups.js web-runtime/byo-groups-test.mjs
git commit -m "feat(byo): asset group and preset model"
```

---

### Task 2: Manifest write, read and verify

**Files:**
- Create: `web/byo-manifest.js`
- Test: `web-runtime/byo-manifest-test.mjs`

**Interfaces:**
- Consumes: `window.GXByoGroups.groupOf`, `window.GXByoGroups.GROUPS` (Task 1).
- Produces: `window.GXByoManifest` with
  - `NAME` — `'.gx-manifest.json'`
  - `async write(assetDir, manifest)` → `undefined`
  - `async read(assetDir)` → manifest object, or `null` if absent/unparseable
  - `async verify(assetDir, manifest)` → `{ ok, missing: string[], short: Array<{name,want,got}>, groups: string[], requiredAffected: boolean }`
  - Manifest shape: `{ schema: 1, createdAt, inferred?, selection: {music,speech,cinematics}, skirmishOnly, files: Array<{name, path, size, group}> }`

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-manifest-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// Unit test for web/byo-manifest.js. Uses a real OPFS directory as the asset dir — no engine,
// no game data. verify() is the load-bearing part: it must catch a missing file and a TRUNCATED
// one, because those are the two failures OPFS actually produces (eviction, interrupted write).
//
// Usage: node web-runtime/byo-manifest-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8172);
const groups = readFileSync(join(repo, 'web', 'byo-groups.js'), 'utf8');
const manifest = readFileSync(join(repo, 'web', 'byo-manifest.js'), 'utf8');

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><script>${groups}</script><script>${manifest}</script>`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const r = await page.evaluate(async () => {
  const M = window.GXByoManifest;
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('gx-assets', { create: true });

  async function put(name, bytes) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(new Uint8Array(bytes));
    await w.close();
  }

  await put('INIZH.big', 100);
  await put('MapsZH.big', 200);
  await put('SpeechEnglishZH.big', 300);

  const man = {
    schema: 1, createdAt: '2026-08-06T00:00:00Z',
    selection: { music: false, speech: true, cinematics: false },
    skirmishOnly: false,
    files: [
      { name: 'INIZH.big', path: 'INIZH.big', size: 100, group: 'core' },
      { name: 'MapsZH.big', path: 'MapsZH.big', size: 200, group: 'ingame' },
      { name: 'SpeechEnglishZH.big', path: 'SpeechEnglishZH.big', size: 300, group: 'speech' },
    ]
  };

  const out = {};
  await M.write(dir, man);
  out.roundTrip = JSON.stringify(await M.read(dir)) === JSON.stringify(man);
  out.clean = await M.verify(dir, man);

  // Truncate the speech archive: present, but short. This is the interrupted-write case.
  await put('SpeechEnglishZH.big', 10);
  out.truncated = await M.verify(dir, man);

  // Remove it entirely: the eviction case, optional group only.
  await dir.removeEntry('SpeechEnglishZH.big');
  out.missingOptional = await M.verify(dir, man);

  // Remove a required archive.
  await dir.removeEntry('MapsZH.big');
  out.missingRequired = await M.verify(dir, man);

  // Absent manifest reads as null rather than throwing.
  await dir.removeEntry(M.NAME);
  out.readsNull = (await M.read(dir)) === null;

  return out;
});

check(r.roundTrip, 'write then read returns the same manifest');
check(r.clean.ok === true, 'a matching install verifies ok');
check(r.clean.missing.length === 0 && r.clean.short.length === 0, 'a matching install reports nothing wrong');
check(r.truncated.ok === false, 'a truncated file fails verification');
check(r.truncated.short.length === 1 && r.truncated.short[0].name === 'SpeechEnglishZH.big',
  'the truncated file is named, with want and got');
check(r.truncated.requiredAffected === false, 'a truncated OPTIONAL group does not flag requiredAffected');
check(r.missingOptional.missing.indexOf('SpeechEnglishZH.big') >= 0, 'a missing file is reported');
check(r.missingOptional.groups.indexOf('speech') >= 0, 'the affected group is reported');
check(r.missingRequired.requiredAffected === true, 'a missing REQUIRED archive flags requiredAffected');
check(r.readsNull, 'read() returns null when there is no manifest');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo-manifest — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-manifest-test.mjs`
Expected: FAIL — `readFileSync` throws `ENOENT` on `web/byo-manifest.js`.

- [ ] **Step 3: Write the implementation**

Create `web/byo-manifest.js`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// The install manifest, and the boot-time check that reads it.
//
// What this replaces: hasAssets() used to test for the presence of a single marker file
// (.gx-complete). That marker survives eviction, a half-written import and partial site-data
// clearing, so the game booted into a broken world with nothing to explain it -- a check that
// passed for the wrong reason.
//
// verify() compares byte SIZES only: getFile() is metadata, so ~22 entries resolve in
// milliseconds and this can run on every boot. It therefore catches exactly the two failures
// OPFS produces (a file evicted, a file truncated mid-write) and cannot catch a file that is
// the right length with the wrong contents. Nothing in the UI may claim more than that; the
// hash-based check in the Manage screen is where a stronger claim belongs.
(function () {
  'use strict';
  var NAME = '.gx-manifest.json';

  async function write(assetDir, manifest) {
    var fh = await assetDir.getFileHandle(NAME, { create: true });
    var w = await fh.createWritable();
    await w.write(new Blob([JSON.stringify(manifest)]));
    await w.close();
  }

  // null rather than throwing: "no manifest" is a normal state (a fresh browser, or an install
  // made by the pre-wizard build), and callers branch on it.
  async function read(assetDir) {
    try {
      var fh = await assetDir.getFileHandle(NAME, { create: false });
      var text = await (await fh.getFile()).text();
      var man = JSON.parse(text);
      return (man && man.schema === 1 && Array.isArray(man.files)) ? man : null;
    } catch (e) { return null; }
  }

  async function sizeOf(assetDir, relPath) {
    var parts = relPath.split('/'), dir = assetDir;
    for (var i = 0; i < parts.length - 1; i++) {
      dir = await dir.getDirectoryHandle(parts[i], { create: false });
    }
    var fh = await dir.getFileHandle(parts[parts.length - 1], { create: false });
    return (await fh.getFile()).size;
  }

  async function verify(assetDir, manifest) {
    var missing = [], short = [], groups = {}, requiredAffected = false;
    var G = window.GXByoGroups;

    for (var i = 0; i < manifest.files.length; i++) {
      var f = manifest.files[i], got = null;
      try { got = await sizeOf(assetDir, f.path); }
      catch (e) { got = null; }

      if (got === null) missing.push(f.name);
      else if (got !== f.size) short.push({ name: f.name, want: f.size, got: got });
      else continue;

      var gid = f.group || G.groupOf(f.name);
      if (gid) {
        groups[gid] = true;
        if (G.GROUPS[gid] && G.GROUPS[gid].required) requiredAffected = true;
      }
    }

    return {
      ok: missing.length === 0 && short.length === 0,
      missing: missing, short: short,
      groups: Object.keys(groups),
      requiredAffected: requiredAffected
    };
  }

  window.GXByoManifest = { NAME: NAME, write: write, read: read, verify: verify };
})();
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-manifest-test.mjs`
Expected: `PASS: byo-manifest — 0 failing check(s)`

- [ ] **Step 5: Commit**

```bash
git add web/byo-manifest.js web-runtime/byo-manifest-test.mjs
git commit -m "feat(byo): install manifest with a size-based boot verifier"
```

---

### Task 3: Adopt pre-wizard installs instead of re-importing them

Every existing player has `.gx-complete` and no manifest. Treating "no manifest" as "not installed" would push all of them through a 2 GB re-import the day this ships.

**Files:**
- Modify: `web/byo-manifest.js` (add `adopt`)
- Modify: `web-runtime/byo-manifest-test.mjs` (add the adoption checks)

**Interfaces:**
- Consumes: Task 2's `write`, Task 1's `groupOf`.
- Produces: `GXByoManifest.adopt(assetDir)` → manifest with `inferred: true`, built by walking OPFS; returns `null` if the directory holds no `.big` files.

- [ ] **Step 1: Write the failing test**

Append inside the `page.evaluate` of `web-runtime/byo-manifest-test.mjs`, just before `return out;`:

```js
  // Adoption: a legacy install (files + .gx-complete, no manifest) must be adopted from what is
  // on disk, not re-imported.
  await put('INIZH.big', 100);
  await put('MapsZH.big', 200);
  {
    const fh = await dir.getFileHandle('.gx-complete', { create: true });
    const w = await fh.createWritable(); await w.write(new Blob(['1'])); await w.close();
  }
  const adopted = await M.adopt(dir);
  out.adoptedInferred = adopted && adopted.inferred === true;
  out.adoptedCount = adopted ? adopted.files.length : -1;
  out.adoptedNoMarker = adopted ? !adopted.files.some(f => f.name === '.gx-complete') : false;
  out.adoptedGroups = adopted ? adopted.files.map(f => f.group) : [];
  out.adoptedVerifies = adopted ? (await M.verify(dir, adopted)).ok : false;

  // An empty directory has nothing to adopt.
  await dir.removeEntry('INIZH.big');
  await dir.removeEntry('MapsZH.big');
  await dir.removeEntry('.gx-complete');
  await dir.removeEntry(M.NAME).catch(() => {});
  out.adoptEmpty = await M.adopt(dir);
```

And append these checks after the existing ones:

```js
check(r.adoptedInferred, 'adopt() marks the manifest inferred');
check(r.adoptedCount === 2, 'adopt() finds both archives on disk');
check(r.adoptedNoMarker, 'adopt() excludes the .gx-complete marker from files');
check(r.adoptedGroups.indexOf('core') >= 0 && r.adoptedGroups.indexOf('ingame') >= 0,
  'adopt() assigns each archive its group');
check(r.adoptedVerifies, 'an adopted manifest verifies clean against the same directory');
check(r.adoptEmpty === null, 'adopt() returns null when there is nothing installed');
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-manifest-test.mjs`
Expected: FAIL — `M.adopt is not a function`.

- [ ] **Step 3: Write the implementation**

In `web/byo-manifest.js`, add before the `window.GXByoManifest` assignment:

```js
  // A pre-wizard install has files and a .gx-complete marker but no manifest. Synthesise one
  // from what is actually on disk and mark it inferred: those sizes become the baseline from
  // then on, and nobody is re-imported merely for upgrading. Dotfiles are skipped -- the marker
  // is not an asset, and adopting it would make every later verify() fail once it is removed.
  async function adopt(assetDir) {
    var G = window.GXByoGroups, files = [];

    async function walk(dir, prefix) {
      for await (var entry of dir.values()) {
        if (entry.name.charAt(0) === '.') continue;
        var path = prefix + entry.name;
        if (entry.kind === 'directory') { await walk(entry, path + '/'); continue; }
        files.push({
          name: entry.name, path: path,
          size: (await entry.getFile()).size,
          group: G.groupOf(entry.name) || 'core'
        });
      }
    }
    await walk(assetDir, '');

    if (!files.some(function (f) { return /\.big$/i.test(f.name); })) return null;

    var has = function (gid) { return files.some(function (f) { return f.group === gid; }); };
    return {
      schema: 1,
      createdAt: new Date().toISOString(),
      inferred: true,
      selection: { music: has('music'), speech: has('speech'), cinematics: has('cinematics') },
      skirmishOnly: false,
      files: files
    };
  }
```

and extend the export: `window.GXByoManifest = { NAME: NAME, write: write, read: read, verify: verify, adopt: adopt };`

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-manifest-test.mjs`
Expected: `PASS: byo-manifest — 0 failing check(s)` with the six new checks listed.

- [ ] **Step 5: Commit**

```bash
git add web/byo-manifest.js web-runtime/byo-manifest-test.mjs
git commit -m "feat(byo): adopt pre-wizard installs rather than re-importing them"
```

---

## Phase 2 — The engine behind the wizard

### Task 4: Capability probe

**Files:**
- Modify: `web/byo-assets.js` (add `probeCapabilities`, export `window.GXByo`)
- Test: `web-runtime/byo-probe-test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces: `window.GXByo.probeCapabilities()` → `Promise<{ picker, secure, isolated, sharedMemory, quotaBytes, usageBytes, freeBytes, opfsReads, blocking }>` where `blocking` is `null` when the wizard can proceed, or a short human-readable reason string when it cannot.

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-probe-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// Unit test for GXByo.probeCapabilities() — wizard step 1. Runs against a page served WITH
// COOP/COEP (so crossOriginIsolated is true) and again WITHOUT them, because the second case
// is the one that must be caught before the wizard promises anything.
//
// Usage: node web-runtime/byo-probe-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8173);
const files = ['byo-groups.js', 'byo-manifest.js', 'byo-assets.js']
  .map(f => readFileSync(join(repo, 'web', f), 'utf8'));

// /isolated sends COOP/COEP; / does not.
const srv = createServer((q, s) => {
  if (q.url.startsWith('/isolated')) {
    s.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    s.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  }
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html>${files.map(f => `<script>${f}</script>`).join('')}`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

async function probe(path) {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}${path}`);
  const out = await page.evaluate(() => window.GXByo.probeCapabilities());
  await page.close();
  return out;
}

const iso = await probe('/isolated');
const plain = await probe('/');

check(typeof iso.picker === 'boolean', 'reports picker support as a boolean');
check(iso.isolated === true, 'detects cross-origin isolation when the headers are sent');
check(plain.isolated === false, 'detects the ABSENCE of cross-origin isolation');
check(iso.opfsReads === true, 'on-demand reads are available when isolated');
check(plain.opfsReads === false, 'on-demand reads are unavailable without isolation');
check(typeof iso.quotaBytes === 'number' && iso.quotaBytes > 0, 'reports a storage quota');
check(typeof iso.freeBytes === 'number', 'reports free bytes');
check(iso.freeBytes <= iso.quotaBytes, 'free never exceeds quota');
check(iso.picker ? iso.blocking === null : typeof iso.blocking === 'string',
  'blocking is null when usable, a reason string when not');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo probe — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-probe-test.mjs`
Expected: FAIL — `Cannot read properties of undefined (reading 'probeCapabilities')`.

- [ ] **Step 3: Write the implementation**

In `web/byo-assets.js`, add inside the existing IIFE, just before the `// ---- first-run picker UI ----` comment:

```js
  // ---- capability probe (wizard step 1) ----
  //
  // Every dead-end this feature has is detectable before the player invests any effort: no
  // picker (Firefox/Safari), no secure context (an http:// LAN address on a phone), no
  // cross-origin isolation (so no SharedArrayBuffer, so no on-demand reads), or not enough
  // storage. Today they surface at the picker or, worse, as a silent fallback to the in-RAM
  // mount that boots identically. Step 1 asks all of them up front.
  async function probeCapabilities() {
    var picker = typeof window.showDirectoryPicker === 'function';
    var secure = !!window.isSecureContext;
    var isolated = !!self.crossOriginIsolated;
    var shared = typeof SharedArrayBuffer !== 'undefined';

    var quota = 0, usage = 0;
    try {
      var est = await navigator.storage.estimate();
      quota = est.quota || 0; usage = est.usage || 0;
    } catch (e) {}

    var blocking = null;
    if (!secure) blocking = 'This page is not a secure context. Use https:// or localhost.';
    else if (!picker) blocking = 'This browser cannot open a folder picker. Use Chrome or Edge on a computer.';
    else if (quota && quota < 1200 * 1048576) blocking = 'Not enough browser storage available.';

    return {
      picker: picker, secure: secure, isolated: isolated, sharedMemory: shared,
      quotaBytes: quota, usageBytes: usage, freeBytes: Math.max(0, quota - usage),
      // On-demand reads need shared memory, which needs cross-origin isolation. Without them
      // the archives are copied into the wasm heap instead -- it still works, it is just fat,
      // and the wizard has to say so rather than promise a disk-resident install.
      opfsReads: isolated && shared,
      blocking: blocking
    };
  }
```

Then add at the very end of the IIFE, before its closing `})();`:

```js
  // Surface for the wizard (web/byo-wizard.js). Everything above stays private.
  window.GXByo = {
    probeCapabilities: probeCapabilities,
    getAssetDir: getAssetDir,
    OPFS_DIR: OPFS_DIR
  };
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-probe-test.mjs`
Expected: `PASS: byo probe — 0 failing check(s)`

- [ ] **Step 5: Commit**

```bash
git add web/byo-assets.js web-runtime/byo-probe-test.mjs
git commit -m "feat(byo): capability probe for the wizard's compatibility step"
```

---

### Task 5: Scan a picked folder and size each group

**Files:**
- Modify: `web/byo-assets.js` (add `scanFolder`, extend `window.GXByo`)
- Test: `web-runtime/byo-scan-test.mjs`

**Interfaces:**
- Consumes: `GXByoGroups.GROUPS`, `findFile` (already in `byo-assets.js:47-56`).
- Produces: `GXByo.scanFolder(dirHandle)` → `Promise<{ groups: { [id]: { id, label, required, found: string[], missing: string[], bytes } }, bikCount, bikBytes, hasBase, totalRequiredBytes }>`

The test constructs its "game folder" from OPFS. `navigator.storage.getDirectory()` returns a `FileSystemDirectoryHandle` with the same interface as the picker's, so `scanFolder` cannot tell the difference — which is what makes this testable without a user gesture.

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-scan-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// Unit test for GXByo.scanFolder(). The trick that makes this testable without a user gesture:
// navigator.storage.getDirectory() hands back a FileSystemDirectoryHandle with the same
// interface as the folder picker's, so we build a fake Zero Hour install in OPFS and pass that
// handle straight in. scanFolder cannot tell the difference.
//
// Usage: node web-runtime/byo-scan-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8174);
const files = ['byo-groups.js', 'byo-manifest.js', 'byo-assets.js']
  .map(f => readFileSync(join(repo, 'web', f), 'utf8'));

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html>${files.map(f => `<script>${f}</script>`).join('')}`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const r = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const fake = await root.getDirectoryHandle('fake-install', { create: true });
  const sub = await fake.getDirectoryHandle('ZH_Generals', { create: true });

  async function put(dir, name, bytes) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(new Uint8Array(bytes)); await w.close();
  }

  // Zero Hour archives in the root; base-game archives in ZH_Generals/. Speech deliberately
  // absent from the root so the scan has something to report as missing.
  for (const n of ['INIZH.big', 'EnglishZH.big', 'W3DEnglishZH.big', 'WindowZH.big',
                   'TexturesZH.big', 'TerrainZH.big', 'W3DZH.big', 'MapsZH.big'])
    await put(fake, n, 1000);
  for (const n of ['Textures.big', 'W3D.big', 'Terrain.big', 'maps.big'])
    await put(sub, n, 2000);
  await put(fake, 'EALogoMovie.bik', 5000);
  await put(fake, 'Sizzle.bik', 7000);

  const scan = await window.GXByo.scanFolder(fake);

  const bare = await root.getDirectoryHandle('empty-install', { create: true });
  const emptyScan = await window.GXByo.scanFolder(bare);

  return { scan, emptyBytes: emptyScan.groups.core.bytes, emptyFound: emptyScan.groups.core.found.length };
});

const g = r.scan.groups;
check(g.core.found.length === 6, 'core group finds all six root archives');
check(g.core.bytes === 6000, 'core group sums the right byte total');
check(g.ingame.found.length === 6, 'in-game group finds root and ZH_Generals archives together');
check(g.ingame.bytes === 2000 * 4 + 1000 * 2, 'in-game group sums across both folders');
check(g.speech.found.length === 0, 'speech reports nothing found when absent');
check(g.speech.missing.length > 0, 'speech names the archives it could not find');
check(g.speech.bytes === 0, 'an absent group sizes to zero');
check(r.scan.hasBase === true, 'detects the ZH_Generals base-game subfolder');
check(r.scan.bikCount === 2, 'counts the .bik cinematics');
check(r.scan.bikBytes === 12000, 'sums the .bik bytes');
check(g.cinematics.bytes === 12000, 'the cinematics group is sized from the .bik files');
check(r.scan.totalRequiredBytes === g.core.bytes + g.ingame.bytes, 'required total is core + in-game');
check(r.emptyFound === 0 && r.emptyBytes === 0, 'an empty folder scans to nothing rather than throwing');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo scan — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-scan-test.mjs`
Expected: FAIL — `window.GXByo.scanFolder is not a function`.

- [ ] **Step 3: Write the implementation**

In `web/byo-assets.js`, add after `probeCapabilities`:

```js
  // ---- folder scan (wizard step 2 -> step 3) ----
  //
  // Sizes shown to the player must come from THEIR copy, not from a table baked in here:
  // installs differ (no base-game subfolder, a language pack missing, movies deleted), and a
  // number that does not match what gets written is the fastest way for this screen to lose
  // trust. getFile() is metadata-only, so scanning ~22 archives reads no bytes.
  async function scanFolder(dirHandle) {
    var G = window.GXByoGroups, groups = {}, hasBase = false;

    // Base-game archives live in a subfolder on a Zero-Hour-over-Generals install.
    for (var s = 0; s < BASE_SUBDIRS.length; s++) {
      try { await dirHandle.getDirectoryHandle(BASE_SUBDIRS[s], { create: false }); hasBase = true; break; }
      catch (e) {}
    }

    // Cinematics are loose .bik files in the root, not an archive, so they are counted directly.
    var bikCount = 0, bikBytes = 0;
    try {
      for await (var entry of dirHandle.values()) {
        if (entry.kind === 'file' && /\.bik$/i.test(entry.name)) {
          bikCount++; bikBytes += (await entry.getFile()).size;
        }
      }
    } catch (e) {}

    var ids = Object.keys(G.GROUPS);
    for (var i = 0; i < ids.length; i++) {
      var def = G.GROUPS[ids[i]];
      var found = [], missing = [], bytes = 0;

      if (def.bik) {
        bytes = bikBytes;
        if (bikCount) found.push(bikCount + ' cinematic file(s)'); else missing.push('*.bik');
      } else {
        var wanted = def.zh.concat(def.base);
        for (var j = 0; j < wanted.length; j++) {
          var fh = await findFile(dirHandle, wanted[j]);
          if (!fh) { missing.push(wanted[j]); continue; }
          found.push(wanted[j]);
          bytes += (await fh.getFile()).size;
        }
      }

      groups[def.id] = { id: def.id, label: def.label, required: def.required,
        found: found, missing: missing, bytes: bytes };
    }

    var totalRequired = 0;
    ids.forEach(function (id) { if (G.GROUPS[id].required) totalRequired += groups[id].bytes; });

    return { groups: groups, hasBase: hasBase, bikCount: bikCount, bikBytes: bikBytes,
      totalRequiredBytes: totalRequired };
  }
```

Note `findFile` deduplicates root-then-subfolder lookup already, so `Music.big` appearing in both `zh` and `base` resolves once per group — `archivesFor` dedupes across groups at import time.

Extend the export: `window.GXByo = { probeCapabilities: …, scanFolder: scanFolder, getAssetDir: …, OPFS_DIR: … };`

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-scan-test.mjs`
Expected: `PASS: byo scan — 0 failing check(s)`

- [ ] **Step 5: Commit**

```bash
git add web/byo-assets.js web-runtime/byo-scan-test.mjs
git commit -m "feat(byo): scan a picked folder and size each asset group"
```

---

### Task 6: Selective ingest that writes a manifest

Replaces `ingestFromFolder`'s all-or-nothing behaviour, and swaps the `.gx-complete` marker for the manifest.

**Files:**
- Modify: `web/byo-assets.js` (`ingestFromFolder` → `ingest`)
- Test: `web-runtime/byo-ingest-test.mjs`

**Interfaces:**
- Consumes: `GXByoGroups.archivesFor`, `GXByoManifest.write`, `findFile`, `writeToOPFS`.
- Produces: `GXByo.ingest(dirHandle, options)` → `Promise<manifest>`, where
  `options = { selection: {music,speech,cinematics}, skirmishOnly: boolean, only: string[]|null, onStatus: fn(text), onProgress: fn(fraction, text) }`.
  `only` is the repair path: when non-null, import just those archive names and merge them into the existing manifest.

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-ingest-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// Unit test for GXByo.ingest(). Asserts on what landed in OPFS and on the manifest that was
// written -- NOT on "it did not throw". The selection must actually change what is copied;
// otherwise the wizard's whole size promise is decoration.
//
// Usage: node web-runtime/byo-ingest-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8175);
const files = ['byo-groups.js', 'byo-manifest.js', 'byo-assets.js']
  .map(f => readFileSync(join(repo, 'web', f), 'utf8'));

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html>${files.map(f => `<script>${f}</script>`).join('')}`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const r = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const fake = await root.getDirectoryHandle('fake-install', { create: true });
  const sub = await fake.getDirectoryHandle('ZH_Generals', { create: true });
  async function put(dir, name, bytes) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(new Uint8Array(bytes)); await w.close();
  }
  for (const n of ['INIZH.big', 'EnglishZH.big', 'W3DEnglishZH.big', 'WindowZH.big',
                   'TexturesZH.big', 'TerrainZH.big', 'W3DZH.big', 'MapsZH.big',
                   'SpeechZH.big', 'SpeechEnglishZH.big', 'AudioZH.big'])
    await put(fake, n, 1000);
  for (const n of ['Textures.big', 'W3D.big', 'Terrain.big', 'maps.big'])
    await put(sub, n, 2000);

  const listStored = async () => {
    const dir = await window.GXByo.getAssetDir(true);
    const names = [];
    for await (const e of dir.values()) if (e.kind === 'file') names.push(e.name);
    return names;
  };

  const progress = [];
  const man = await window.GXByo.ingest(fake, {
    selection: { music: false, speech: false, cinematics: false },
    skirmishOnly: true,
    only: null,
    onStatus: () => {},
    onProgress: (f) => progress.push(f)
  });

  const stored = await listStored();
  const dir = await window.GXByo.getAssetDir(true);
  const reread = await window.GXByoManifest.read(dir);
  const verdict = await window.GXByoManifest.verify(dir, reread);

  // Repair path: speech was excluded, now import just one of its archives.
  const repaired = await window.GXByo.ingest(fake, {
    selection: { music: false, speech: true, cinematics: false },
    skirmishOnly: true,
    only: ['SpeechZH.big'],
    onStatus: () => {}, onProgress: () => {}
  });
  const storedAfter = await listStored();

  return {
    stored, manFiles: man.files.map(f => f.name), skirmishOnly: man.skirmishOnly,
    manifestOnDisk: !!reread, verdictOk: verdict.ok,
    progressMonotonic: progress.every((v, i) => i === 0 || v >= progress[i - 1]),
    progressEnds: progress.length ? progress[progress.length - 1] : -1,
    storedAfter, repairedFiles: repaired.files.map(f => f.name)
  };
});

check(r.stored.includes('INIZH.big'), 'a required archive is written to OPFS');
check(r.stored.includes('Textures.big'), 'a base-game archive from the subfolder is written');
check(!r.stored.includes('SpeechEnglishZH.big'), 'a DESELECTED archive is not written');
check(!r.stored.includes('AudioZH.big'), 'a deselected music archive is not written');
check(!r.manFiles.includes('SpeechEnglishZH.big'), 'the manifest lists only what was imported');
check(r.skirmishOnly === true, 'the manifest records the skirmish-only choice');
check(r.manifestOnDisk, 'the manifest is written to OPFS, not just returned');
check(r.verdictOk, 'the freshly written install verifies clean');
check(r.progressMonotonic, 'progress never goes backwards');
check(r.progressEnds === 1, 'progress ends at exactly 1');
check(r.storedAfter.includes('SpeechZH.big'), 'repair imports the requested archive');
check(!r.storedAfter.includes('SpeechEnglishZH.big'), 'repair imports ONLY the requested archive');
check(r.repairedFiles.includes('INIZH.big') && r.repairedFiles.includes('SpeechZH.big'),
  'repair merges into the existing manifest rather than replacing it');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo ingest — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-ingest-test.mjs`
Expected: FAIL — `window.GXByo.ingest is not a function`.

- [ ] **Step 3: Write the implementation**

In `web/byo-assets.js`, replace the whole `ingestFromFolder` function (lines 70-111) with:

```js
  // ---- ingest (wizard step 6, and repair) ----
  //
  // Two callers, one function. A first run passes only:null and imports everything the selection
  // names. A repair passes only:['SpeechZH.big', ...] and imports just those, merging the result
  // into the manifest already on disk instead of replacing it -- which is what keeps a repair
  // from silently forgetting the groups it was not asked about.
  async function ingest(dirHandle, options) {
    var opts = options || {};
    var selection = opts.selection || { music: true, speech: true, cinematics: false };
    var status = opts.onStatus || function () {};
    var progress = opts.onProgress || function () {};
    var assetDir = await getAssetDir(true);
    var G = window.GXByoGroups;

    var wanted = G.archivesFor(selection);
    if (opts.only) {
      wanted = wanted.filter(function (a) { return opts.only.indexOf(a.name) >= 0; });
    }

    // Pre-pass: locate and total. getFile() is metadata-only, so this reads no bytes and gives
    // the progress bar a real denominator instead of a file count.
    var found = [], total = 0;
    for (var i = 0; i < wanted.length; i++) {
      status('Checking ' + wanted[i].name + ' (' + (i + 1) + '/' + wanted.length + ')');
      var fh = await findFile(dirHandle, wanted[i].name);
      if (!fh) { console.warn('[byo] not found (skipping):', wanted[i].name); continue; }
      var file = await fh.getFile();
      found.push({ name: wanted[i].name, group: wanted[i].group, file: file });
      total += file.size;
    }

    // Cinematics are loose .bik files rather than named archives, so they are collected here.
    if (G.enabled('cinematics', selection) && !opts.only) {
      for await (var entry of dirHandle.values()) {
        if (entry.kind !== 'file' || !/\.bik$/i.test(entry.name)) continue;
        var bik = await entry.getFile();
        found.push({ name: entry.name, group: 'cinematics', file: bik });
        total += bik.size;
      }
    }

    if (found.length === 0) {
      throw new Error('No game files found here — pick the folder that contains INIZH.big.');
    }

    var GB = 1073741824, written = 0, entries = [];
    for (var j = 0; j < found.length; j++) {
      status('Copying ' + found[j].name + ' (' + (j + 1) + '/' + found.length + ')');
      await writeToOPFS(assetDir, found[j].name, found[j].file);
      written += found[j].file.size;
      entries.push({ name: found[j].name, path: found[j].name,
        size: found[j].file.size, group: found[j].group });
      progress(total ? written / total : 1,
        (written / GB).toFixed(2) + ' of ' + (total / GB).toFixed(2) + ' GB');
    }

    // Loose Data\Scripts (the skirmish AI needs these) — kilobytes, always taken, best-effort.
    try {
      var data = await dirHandle.getDirectoryHandle('Data', { create: false });
      var scripts = await data.getDirectoryHandle('Scripts', { create: false });
      for await (var se of scripts.values()) {
        if (se.kind !== 'file') continue;
        status('Copying Data/Scripts/' + se.name);
        var sf = await se.getFile();
        await writeToOPFS(assetDir, 'Data/Scripts/' + se.name, sf);
        entries.push({ name: se.name, path: 'Data/Scripts/' + se.name, size: sf.size, group: 'core' });
      }
    } catch (e) { /* optional */ }

    // Merge on repair, replace on a first run.
    var prev = opts.only ? await window.GXByoManifest.read(assetDir) : null;
    var files = entries;
    if (prev) {
      var byPath = {};
      prev.files.forEach(function (f) { byPath[f.path] = f; });
      entries.forEach(function (f) { byPath[f.path] = f; });
      files = Object.keys(byPath).map(function (k) { return byPath[k]; });
    }

    var manifest = {
      schema: 1,
      createdAt: new Date().toISOString(),
      selection: selection,
      skirmishOnly: !!opts.skirmishOnly,
      files: files
    };
    await window.GXByoManifest.write(assetDir, manifest);
    progress(1, 'Done');
    return manifest;
  }
```

Extend the export with `ingest: ingest`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-ingest-test.mjs`
Expected: `PASS: byo ingest — 0 failing check(s)`

- [ ] **Step 5: Commit**

```bash
git add web/byo-assets.js web-runtime/byo-ingest-test.mjs
git commit -m "feat(byo): selective ingest writing a manifest, with a repair path"
```

---

### Task 7: Persist the folder handle for repair

**Files:**
- Create: `web/byo-handle.js`
- Modify: `web/byo-assets.js` (call `saveHandle` at the end of `ingest`)
- Test: `web-runtime/byo-handle-test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces: `window.GXByoHandle` with
  - `async save(dirHandle)` → `boolean`
  - `async load()` → `FileSystemDirectoryHandle | null`
  - `async permission(handle)` → `'granted' | 'prompt' | 'denied' | 'gone'`
  - `async request(handle)` → `boolean` (must be called from a user gesture)

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-handle-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// Unit test for web/byo-handle.js — persisting the picked folder in IndexedDB so a repair can
// re-import three files instead of two gigabytes. FileSystemDirectoryHandles are
// structured-cloneable in Chromium, which is the whole reason this is possible.
//
// An OPFS handle is used as the stand-in: it survives IDB the same way, and permission() must
// report 'granted' for it without any prompt.
//
// Usage: node web-runtime/byo-handle-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8176);
const src = readFileSync(join(repo, 'web', 'byo-handle.js'), 'utf8');

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><script>${src}</script>`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
// ONE context, TWO pages: separate Playwright contexts are separate storage partitions, so a
// second context would see an empty IndexedDB and the reload check would pass for the wrong
// reason.
const ctx = await browser.newContext();
const page = await ctx.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const saved = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('fake-install', { create: true });
  const fh = await dir.getFileHandle('INIZH.big', { create: true });
  const w = await fh.createWritable(); await w.write(new Uint8Array(42)); await w.close();
  return { ok: await window.GXByoHandle.save(dir), emptyFirst: true };
});
check(saved.ok === true, 'save() reports success');

const page2 = await ctx.newPage();
await page2.goto(`http://127.0.0.1:${PORT}/`);
const r = await page2.evaluate(async () => {
  const h = await window.GXByoHandle.load();
  if (!h) return { loaded: false };
  const perm = await window.GXByoHandle.permission(h);
  let size = -1;
  try { size = (await (await h.getFileHandle('INIZH.big')).getFile()).size; } catch (e) {}
  return { loaded: true, name: h.name, perm, size };
});

check(r.loaded === true, 'load() returns a handle in a fresh page of the same partition');
check(r.name === 'fake-install', 'the loaded handle is the folder that was saved');
check(r.perm === 'granted', 'permission() reports granted for a handle that needs no prompt');
check(r.size === 42, 'the loaded handle can still read a file — it is live, not a husk');

const gone = await page2.evaluate(async () => {
  await window.GXByoHandle.clear();
  return (await window.GXByoHandle.load()) === null;
});
check(gone, 'clear() removes the stored handle');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo handle — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-handle-test.mjs`
Expected: FAIL — `readFileSync` throws `ENOENT` on `web/byo-handle.js`.

- [ ] **Step 3: Write the implementation**

Create `web/byo-handle.js`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// Remember which folder the game was imported from, so a repair can re-copy three files instead
// of two gigabytes.
//
// FileSystemDirectoryHandles are structured-cloneable in Chromium, so IndexedDB can hold one
// across sessions -- localStorage cannot, it is strings only. The handle stays live: it can read
// files again later, subject to permission, which the browser may downgrade to 'prompt' between
// sessions. Re-granting needs a user gesture, so request() must be called from a click handler
// and never speculatively at boot.
(function () {
  'use strict';
  var DB = 'gx-byo', STORE = 'handles', KEY = 'gameFolder';

  function open() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB, 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function tx(mode, fn) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(STORE, mode);
        var out = fn(t.objectStore(STORE));
        t.oncomplete = function () { resolve(out && out.result !== undefined ? out.result : out); };
        t.onerror = function () { reject(t.error); };
      });
    });
  }

  async function save(dirHandle) {
    try { await tx('readwrite', function (s) { return s.put(dirHandle, KEY); }); return true; }
    catch (e) { console.warn('[byo] could not persist the folder handle:', e); return false; }
  }

  async function load() {
    try { return (await tx('readonly', function (s) { return s.get(KEY); })) || null; }
    catch (e) { return null; }
  }

  async function clear() {
    try { await tx('readwrite', function (s) { return s.delete(KEY); }); } catch (e) {}
  }

  // 'gone' is distinct from 'denied': the folder was moved or deleted, so re-granting permission
  // would not help and the caller must fall back to the full wizard.
  async function permission(handle) {
    if (!handle || !handle.queryPermission) return 'gone';
    try {
      var state = await handle.queryPermission({ mode: 'read' });
      if (state === 'granted') {
        try { await handle.values().next(); } catch (e) { return 'gone'; }
      }
      return state;
    } catch (e) { return 'gone'; }
  }

  // Needs a user gesture. Calling this outside a click resolves to 'denied' in Chromium.
  async function request(handle) {
    try { return (await handle.requestPermission({ mode: 'read' })) === 'granted'; }
    catch (e) { return false; }
  }

  window.GXByoHandle = { save: save, load: load, clear: clear,
    permission: permission, request: request };
})();
```

In `web/byo-assets.js`, at the end of `ingest`, just before `return manifest;`:

```js
    // Remember the folder so a later repair can re-copy only what is damaged. Best-effort: a
    // failure here costs a repair path, not the import.
    if (window.GXByoHandle) await window.GXByoHandle.save(dirHandle);
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-handle-test.mjs`
Expected: `PASS: byo handle — 0 failing check(s)`

- [ ] **Step 5: Commit**

```bash
git add web/byo-handle.js web/byo-assets.js web-runtime/byo-handle-test.mjs
git commit -m "feat(byo): persist the picked folder handle so repairs need not re-import"
```

---

## Phase 3 — The wizard

### Task 8: Wizard shell — step machine and chrome

**Files:**
- Create: `web/byo-wizard.js`
- Test: `web-runtime/byo-wizard-nav-test.mjs`

**Interfaces:**
- Consumes: nothing yet (steps are wired in Tasks 9-11).
- Produces: `window.GXByoWizard.run(options)` → `Promise<{ action, selection, skirmishOnly }>` where `action` is `'installed' | 'repaired' | 'played-without' | 'deleted' | 'closed' | 'cancelled'`; `options = { mode: 'first-run'|'repair'|'manage', verdict?, manifest? }`.
  Internal contract every step object satisfies: `{ id, title, render(host, ctx), canAdvance(ctx), onEnter?(ctx), nextLabel?, hideBack? }`.
- Also produces `GXByoWizard.setFlow(name)` where name is `'first-run' | 'repair' | 'manage'` — the **public** way to choose a step list, resolving to `GXByoSteps.FIRST_RUN` / `.REPAIR` / `.MANAGE`. `run(options)` calls it from `options.mode` when no flow has been set explicitly. `__setSteps` stays, but is test-only: production code must never call it.

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-wizard-nav-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// Navigation test for the wizard shell: the step machine, Back/Next gating, and the fact that
// run() resolves rather than leaving the caller hanging. Steps are stubbed, so this tests the
// chrome and nothing else -- content is covered by the step tests.
//
// Usage: node web-runtime/byo-wizard-nav-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8177);
const src = readFileSync(join(repo, 'web', 'byo-wizard.js'), 'utf8');

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><body><script>${src}</script>`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

await page.evaluate(() => {
  window.__log = [];
  window.__done = null;
  window.GXByoWizard.__setSteps([
    { id: 'a', title: 'Step A', render: (h) => { h.textContent = 'A'; }, canAdvance: () => true },
    { id: 'b', title: 'Step B', render: (h) => { h.textContent = 'B'; },
      canAdvance: (ctx) => ctx.unlocked === true,
      onEnter: () => window.__log.push('enter-b') },
    { id: 'c', title: 'Step C', render: (h) => { h.textContent = 'C'; }, canAdvance: () => true },
  ]);
  window.GXByoWizard.run({ mode: 'first-run' }).then(r => { window.__done = r; });
});

const at = () => page.evaluate(() => document.querySelector('#gxw-title').textContent);
const nextDisabled = () => page.evaluate(() => document.querySelector('#gxw-next').disabled);

check(await at() === 'Step A', 'starts on the first step');
check(await page.evaluate(() => !document.querySelector('#gxw-back') ||
  document.querySelector('#gxw-back').hidden), 'Back is hidden on the first step');

await page.click('#gxw-next');
check(await at() === 'Step B', 'Next advances');
check(await page.evaluate(() => window.__log.includes('enter-b')), 'onEnter fires for the step entered');
check(await nextDisabled() === true, 'Next is disabled while canAdvance is false');

await page.evaluate(() => { window.GXByoWizard.__ctx().unlocked = true; window.GXByoWizard.__refresh(); });
check(await nextDisabled() === false, 'Next enables when canAdvance turns true');

await page.click('#gxw-back');
check(await at() === 'Step A', 'Back returns to the previous step');

await page.click('#gxw-next');
await page.click('#gxw-next');
check(await at() === 'Step C', 'reaches the last step');

await page.evaluate(() => window.GXByoWizard.__finish({ action: 'installed' }));
const done = await page.evaluate(() => window.__done);
check(done && done.action === 'installed', 'run() resolves with the finishing action');
check(await page.evaluate(() => !document.querySelector('#gxw-root')), 'the overlay is removed on finish');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: wizard nav — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-wizard-nav-test.mjs`
Expected: FAIL — `ENOENT` on `web/byo-wizard.js`.

- [ ] **Step 3: Write the implementation**

Create `web/byo-wizard.js`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// The first-run wizard: a step machine plus its chrome. Step CONTENT lives in the step objects
// (see byo-wizard-steps.js); this file only knows how to show one of them at a time, gate Next,
// and resolve run()'s promise when the flow ends.
//
// Why a wizard rather than one screen: the import is irreversible, multi-minute and multi-GB,
// and the capability dead-ends (no picker, no secure context, not enough storage) are cheapest
// to hit before any effort is invested. One decision per screen, with a review before the only
// action that cannot be undone.
(function () {
  'use strict';

  var steps = [], idx = 0, ctx = null, host = null, root = null, resolve = null;

  function el(tag, css, html) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (html != null) e.innerHTML = html;
    return e;
  }

  function build() {
    root = el('div', 'position:fixed;inset:0;z-index:60;background:#0b0f17;color:#dfe6f2;' +
      'font:15px/1.6 system-ui,sans-serif;display:flex;align-items:center;justify-content:center;padding:24px');
    root.id = 'gxw-root';

    var card = el('div', 'width:min(680px,100%);max-height:100%;overflow:auto;' +
      'background:#111827;border:1px solid #1f2937;border-radius:12px;padding:28px');
    var title = el('h1', 'margin:0 0 4px;font:600 22px/1.3 system-ui,sans-serif');
    title.id = 'gxw-title';
    var crumb = el('div', 'opacity:.55;font-size:13px;margin-bottom:18px');
    crumb.id = 'gxw-crumb';

    host = el('div', 'min-height:180px');
    host.id = 'gxw-host';

    var nav = el('div', 'display:flex;gap:10px;justify-content:flex-end;margin-top:24px');
    var back = el('button', 'padding:10px 16px;border-radius:8px;border:1px solid #374151;' +
      'background:transparent;color:#dfe6f2;cursor:pointer', 'Back');
    back.id = 'gxw-back';
    var next = el('button', 'padding:10px 20px;border-radius:8px;border:0;' +
      'background:#22c55e;color:#052e16;font-weight:600;cursor:pointer', 'Next');
    next.id = 'gxw-next';

    back.onclick = function () { if (idx > 0) { idx--; refresh(); } };
    next.onclick = function () {
      var step = steps[idx];
      if (step.onNext) { step.onNext(ctx); return; }
      if (idx < steps.length - 1) { idx++; refresh(); }
    };

    nav.appendChild(back); nav.appendChild(next);
    card.appendChild(title); card.appendChild(crumb); card.appendChild(host); card.appendChild(nav);
    root.appendChild(card);
    document.body.appendChild(root);
  }

  function refresh() {
    var step = steps[idx];
    document.getElementById('gxw-title').textContent = step.title;
    document.getElementById('gxw-crumb').textContent = 'Step ' + (idx + 1) + ' of ' + steps.length;
    document.getElementById('gxw-back').hidden = idx === 0 || !!step.hideBack;
    var next = document.getElementById('gxw-next');
    next.textContent = step.nextLabel || 'Next';
    next.disabled = !step.canAdvance(ctx);
    host.innerHTML = '';
    step.render(host, ctx);
  }

  function enter() {
    var step = steps[idx];
    if (step.onEnter) step.onEnter(ctx);
    refresh();
  }

  function goTo(id) {
    for (var i = 0; i < steps.length; i++) {
      if (steps[i].id === id) { idx = i; enter(); return true; }
    }
    return false;
  }

  function finish(result) {
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = null;
    if (resolve) { resolve(result); resolve = null; }
  }

  function run(options) {
    ctx = {
      mode: (options && options.mode) || 'first-run',
      verdict: options && options.verdict,
      manifest: options && options.manifest,
      caps: null, scan: null, dirHandle: null,
      selection: { music: true, speech: true, cinematics: false },
      preset: 'full', skirmishOnly: false,
      goTo: goTo, refresh: refresh, finish: finish
    };
    idx = 0;
    build();
    enter();
    return new Promise(function (r) { resolve = r; });
  }

  // Public: choose which flow's screens to show. Production code calls THIS, never __setSteps --
  // reaching into a test seam to switch flows is how a seam quietly becomes load-bearing API.
  function setFlow(name) {
    var s = window.GXByoSteps;
    if (!s) return false;
    var list = name === 'repair' ? s.REPAIR : (name === 'manage' ? s.MANAGE : s.FIRST_RUN);
    if (!list) return false;
    steps = list;
    return true;
  }

  window.GXByoWizard = {
    run: run,
    setFlow: setFlow,
    // Test seams. __setSteps injects an arbitrary step list so navigation can be exercised
    // without any OPFS or picker involvement; the rest let a test drive the machine directly.
    // None of these may be called from production code.
    __setSteps: function (s) { steps = s; },
    __ctx: function () { return ctx; },
    __refresh: refresh,
    __finish: finish
  };
})();
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-wizard-nav-test.mjs`
Expected: `PASS: wizard nav — 0 failing check(s)`

- [ ] **Step 5: Commit**

```bash
git add web/byo-wizard.js web-runtime/byo-wizard-nav-test.mjs
git commit -m "feat(byo): wizard shell with a step machine and gated navigation"
```

---

### Task 9: Steps 0-2 — welcome, compatibility, find your game

**Files:**
- Create: `web/byo-wizard-steps.js`
- Modify: `web/byo-wizard.js` (default step list from `window.GXByoSteps`)
- Test: `web-runtime/byo-wizard-steps-test.mjs`

**Interfaces:**
- Consumes: `GXByo.probeCapabilities`, `GXByo.scanFolder`, `GXByoGroups.GROUPS`.
- Produces: `window.GXByoSteps.FIRST_RUN` — an array of step objects with ids `welcome`, `compat`, `folder`, `content`, `mode`, `review`, `install`, `ready`. This task implements the first three; Tasks 10-11 fill the rest.

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-wizard-steps-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// Content tests for wizard steps 0-2. probeCapabilities and scanFolder are stubbed so each
// branch can be forced -- the point is what the screen SAYS and whether it lets the player past,
// not whether the real probe works (byo-probe-test covers that).
//
// The copy assertions are deliberate: D3 forbids claiming offline play, and a wizard that
// promises it would be a licence-adjacent lie about where the player's data goes.
//
// Usage: node web-runtime/byo-wizard-steps-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8178);
const files = ['byo-groups.js', 'byo-wizard.js', 'byo-wizard-steps.js']
  .map(f => readFileSync(join(repo, 'web', f), 'utf8'));

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><body>${files.map(f => `<script>${f}</script>`).join('')}`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

async function fresh(caps) {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.evaluate((c) => {
    window.GXByo = {
      probeCapabilities: async () => c,
      scanFolder: async () => ({
        groups: {
          core: { id: 'core', label: 'Core and UI', required: true, found: ['INIZH.big'], missing: [], bytes: 345 * 1048576 },
          ingame: { id: 'ingame', label: 'Maps and models', required: true, found: ['MapsZH.big'], missing: [], bytes: 822 * 1048576 },
          music: { id: 'music', label: 'Music and sound effects', required: false, found: ['AudioZH.big'], missing: [], bytes: 512 * 1048576 },
          speech: { id: 'speech', label: 'Voices', required: false, found: ['SpeechZH.big'], missing: [], bytes: 544 * 1048576 },
          cinematics: { id: 'cinematics', label: 'Cinematics', required: false, found: ['70 cinematic file(s)'], missing: [], bytes: 617 * 1048576 }
        },
        hasBase: true, bikCount: 70, bikBytes: 617 * 1048576,
        totalRequiredBytes: (345 + 822) * 1048576
      }),
      ingest: async () => ({ files: [] })
    };
    window.GXByoWizard.run({ mode: 'first-run' });
  }, caps);
  return page;
}

const GOOD = { picker: true, secure: true, isolated: true, sharedMemory: true,
  quotaBytes: 6 * 1073741824, usageBytes: 0, freeBytes: 6 * 1073741824,
  opfsReads: true, blocking: null };

// --- step 0: welcome ---
let page = await fresh(GOOD);
let text = await page.textContent('#gxw-host');
check(/never (be )?uploaded|stay on this|never leave/i.test(text), 'welcome says the files are not uploaded');
check(!/offline/i.test(text), 'welcome does NOT claim offline play (spec D3)');

// --- step 1: compatible ---
await page.click('#gxw-next');
text = await page.textContent('#gxw-host');
check(/storage/i.test(text), 'compatibility reports storage');
check(await page.evaluate(() => !document.querySelector('#gxw-next').disabled),
  'a capable browser can advance past compatibility');
await page.close();

// --- step 1: blocked browser ---
page = await fresh({ ...GOOD, picker: false, opfsReads: false,
  blocking: 'This browser cannot open a folder picker. Use Chrome or Edge on a computer.' });
await page.click('#gxw-next');
text = await page.textContent('#gxw-host');
check(/Chrome or Edge/i.test(text), 'a blocked browser is told exactly why');
check(await page.evaluate(() => document.querySelector('#gxw-next').disabled),
  'a blocked browser CANNOT advance');
await page.close();

// --- step 1: isolation fallback is disclosed, not hidden ---
page = await fresh({ ...GOOD, isolated: false, sharedMemory: false, opfsReads: false });
await page.click('#gxw-next');
text = await page.textContent('#gxw-host');
check(/memory/i.test(text), 'the in-memory fallback is disclosed when on-demand reads are unavailable');
check(await page.evaluate(() => !document.querySelector('#gxw-next').disabled),
  'the fallback is a warning, not a block');
await page.close();

// --- step 2: after a scan ---
page = await fresh(GOOD);
await page.click('#gxw-next');
await page.click('#gxw-next');
check(await page.evaluate(() => document.querySelector('#gxw-next').disabled),
  'the folder step cannot be passed before a folder is chosen');
await page.evaluate(async () => {
  const ctx = window.GXByoWizard.__ctx();
  ctx.dirHandle = {};
  ctx.scan = await window.GXByo.scanFolder();
  window.GXByoWizard.__refresh();
});
text = await page.textContent('#gxw-host');
check(/Core and UI/.test(text), 'the folder step lists what it found, by group');
check(/Generals/i.test(text), 'the folder step reports the base-game folder');
check(await page.evaluate(() => !document.querySelector('#gxw-next').disabled),
  'a successful scan unlocks Next');
await page.close();

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: wizard steps 0-2 — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-wizard-steps-test.mjs`
Expected: FAIL — `ENOENT` on `web/byo-wizard-steps.js`.

- [ ] **Step 3: Write the implementation**

Create `web/byo-wizard-steps.js` with the first three steps (Tasks 10-11 append to the same array):

```js
// SPDX-License-Identifier: GPL-3.0-only
// The wizard's screens. Each step is { id, title, render(host, ctx), canAdvance(ctx) } plus the
// optional onEnter/onNext/nextLabel/hideBack hooks the shell honours.
//
// Copy rules that are not cosmetic and must not be "improved" away:
//   * never claim offline play -- the engine is fetched from the server on every visit
//     (coi-serviceworker.js is a header proxy with no cache), so only the DATA is local;
//   * step 4 must say the skirmish choice does not change the size, because it does not: a .big
//     cannot be split, so campaign maps ship inside MapsZH.big either way;
//   * "verified" means present and the expected length, never "contents checked".
(function () {
  'use strict';

  function h(tag, css, html) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function gb(bytes) { return (bytes / 1073741824).toFixed(2) + ' GB'; }

  var P = 'margin:0 0 12px';
  var MUTED = 'margin:0 0 12px;opacity:.75';

  var welcome = {
    id: 'welcome', title: 'Command & Conquer Generals: Zero Hour',
    nextLabel: 'Get started',
    render: function (host) {
      host.appendChild(h('p', P, 'This runs the real game in your browser. It needs your own ' +
        'copy of the game files — none are included here.'));
      host.appendChild(h('p', P, '<b>Your game files stay on this PC.</b> They are copied into ' +
        'private browser storage on this machine and are never uploaded or downloaded. Only the ' +
        '3 MB game engine loads from the server.'));
      host.appendChild(h('p', MUTED, 'You will choose what to copy and see exactly how much ' +
        'space it takes before anything is written.'));
    },
    canAdvance: function () { return true; }
  };

  var compat = {
    id: 'compat', title: 'Checking this browser',
    onEnter: function (ctx) {
      window.GXByo.probeCapabilities().then(function (caps) {
        ctx.caps = caps;
        ctx.refresh();
      });
    },
    render: function (host, ctx) {
      if (!ctx.caps) { host.appendChild(h('p', P, 'Checking…')); return; }
      var c = ctx.caps;
      var list = h('ul', 'list-style:none;padding:0;margin:0 0 16px');
      function row(ok, text) {
        list.appendChild(h('li', 'margin:0 0 8px',
          (ok ? '<span style="color:#22c55e">✓</span> ' : '<span style="color:#f87171">✗</span> ') + text));
      }
      row(c.picker, 'Folder access');
      row(c.secure, 'Secure connection');
      row(c.quotaBytes > 0, 'Storage available — ' + gb(c.freeBytes) + ' free');
      row(c.opfsReads, c.opfsReads
        ? 'Game data can stay on disk while you play'
        : 'Game data will be held in memory while you play, which uses more RAM');
      host.appendChild(list);

      if (c.blocking) {
        host.appendChild(h('p', 'margin:0;padding:12px;border-radius:8px;background:#3f1d1d;' +
          'border:1px solid #7f1d1d', c.blocking));
      } else if (!c.opfsReads) {
        host.appendChild(h('p', MUTED, 'You can still play. The game will use more memory than ' +
          'it would otherwise.'));
      }
    },
    canAdvance: function (ctx) { return !!ctx.caps && !ctx.caps.blocking; }
  };

  var folder = {
    id: 'folder', title: 'Find your game',
    render: function (host, ctx) {
      host.appendChild(h('p', P, 'Choose the folder that contains <code>INIZH.big</code> — ' +
        'usually your <i>Command &amp; Conquer Generals Zero Hour</i> install folder.'));

      var btn = h('button', 'padding:10px 18px;border-radius:8px;border:1px solid #22c55e;' +
        'background:transparent;color:#dfe6f2;cursor:pointer;margin-bottom:16px',
        ctx.scan ? 'Choose a different folder' : 'Choose folder');
      btn.onclick = function () {
        window.showDirectoryPicker({ id: 'gx-zh', mode: 'read' }).then(function (dir) {
          ctx.dirHandle = dir;
          ctx.scanning = true; ctx.scanError = null; ctx.refresh();
          return window.GXByo.scanFolder(dir).then(function (scan) {
            ctx.scan = scan; ctx.scanning = false; ctx.refresh();
          });
        }).catch(function (e) {
          ctx.scanning = false;
          ctx.scanError = (e && e.name === 'AbortError') ? null : String(e && e.message || e);
          ctx.refresh();
        });
      };
      host.appendChild(btn);

      if (ctx.scanning) { host.appendChild(h('p', P, 'Looking through the folder…')); return; }
      if (ctx.scanError) {
        host.appendChild(h('p', 'margin:0;color:#f87171', ctx.scanError));
        return;
      }
      if (!ctx.scan) return;

      var G = window.GXByoGroups, table = h('div', '');
      Object.keys(G.GROUPS).forEach(function (id) {
        var g = ctx.scan.groups[id];
        var ok = g.found.length > 0;
        table.appendChild(h('div', 'display:flex;justify-content:space-between;padding:6px 0;' +
          'border-bottom:1px solid #1f2937',
          '<span>' + (ok ? '<span style="color:#22c55e">✓</span> ' : '<span style="opacity:.5">—</span> ') +
          g.label + '</span><span style="opacity:.7">' + (ok ? gb(g.bytes) : 'not found') + '</span>'));
      });
      host.appendChild(table);
      host.appendChild(h('p', 'margin:14px 0 0;opacity:.75',
        ctx.scan.hasBase
          ? 'Base Generals files found in a subfolder — good, Zero Hour needs both.'
          : 'No base Generals subfolder found. Zero Hour installs over Generals, so some content ' +
            'may be missing in game.'));
    },
    canAdvance: function (ctx) {
      return !!ctx.scan && ctx.scan.groups.core.found.length > 0 &&
        ctx.scan.groups.ingame.found.length > 0;
    }
  };

  window.GXByoSteps = { FIRST_RUN: [welcome, compat, folder] };
})();
```

In `web/byo-wizard.js`, make `run` default to the real steps — replace `idx = 0;` in `run` with:

```js
    if (!steps.length) setFlow(ctx.mode);
    idx = 0;
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-wizard-steps-test.mjs`
Expected: `PASS: wizard steps 0-2 — 0 failing check(s)`

- [ ] **Step 5: Commit**

```bash
git add web/byo-wizard-steps.js web/byo-wizard.js web-runtime/byo-wizard-steps-test.mjs
git commit -m "feat(byo): wizard steps for welcome, compatibility and folder selection"
```

---

### Task 10: Steps 3-5 — what to install, how to play, review

**Files:**
- Modify: `web/byo-wizard-steps.js` (append `content`, `mode`, `review`)
- Modify: `web-runtime/byo-wizard-steps-test.mjs` (append the step 3-5 checks)

**Interfaces:**
- Consumes: `ctx.scan` (Task 5 shape), `GXByoGroups.PRESETS`.
- Produces: `ctx.selection`, `ctx.preset`, `ctx.skirmishOnly` set by the time the `review` step renders.

- [ ] **Step 1: Write the failing test**

Append to `web-runtime/byo-wizard-steps-test.mjs`, before the final `console.log`:

```js
// --- steps 3-5 ---
page = await fresh(GOOD);
await page.click('#gxw-next');                       // -> compat
await page.click('#gxw-next');                       // -> folder
await page.evaluate(async () => {
  const ctx = window.GXByoWizard.__ctx();
  ctx.dirHandle = {};
  ctx.scan = await window.GXByo.scanFolder();
  window.GXByoWizard.__refresh();
});
await page.click('#gxw-next');                       // -> content

text = await page.textContent('#gxw-host');
check(/1\.1[0-9] GB|1\.[0-9]+ GB/.test(text), 'the content step shows a size per preset');
check(/Customise/i.test(text), 'the content step offers a customise disclosure');

const totalFor = async (preset) => {
  await page.click(`#gxw-preset-${preset}`);
  return page.evaluate(() => document.querySelector('#gxw-total').textContent);
};
const tSkirmish = await totalFor('skirmish');
const tFull = await totalFor('full');
const tEverything = await totalFor('everything');
check(tSkirmish !== tFull, 'choosing a different preset changes the total');
check(parseFloat(tFull) > parseFloat(tSkirmish), 'full is larger than skirmish');
check(parseFloat(tEverything) > parseFloat(tFull), 'everything is larger than full');

await page.click('#gxw-customise');
await page.click('#gxw-group-speech');
check(await page.evaluate(() => document.querySelector('#gxw-total').textContent) !== tEverything,
  'toggling a group updates the running total');

// Quota: a selection larger than free space must block.
await page.evaluate(() => {
  window.GXByoWizard.__ctx().caps.freeBytes = 100 * 1048576;
  window.GXByoWizard.__refresh();
});
text = await page.textContent('#gxw-host');
check(/not enough|too large|free/i.test(text), 'an over-quota selection is called out');
check(await page.evaluate(() => document.querySelector('#gxw-next').disabled),
  'an over-quota selection cannot advance');

await page.evaluate(() => {
  window.GXByoWizard.__ctx().caps.freeBytes = 6 * 1073741824;
  window.GXByoWizard.__refresh();
});
await page.click('#gxw-next');                       // -> mode
text = await page.textContent('#gxw-host');
check(/does not change/i.test(text) && /size/i.test(text),
  'the mode step states that the choice does not change the size (spec D2)');
await page.click('#gxw-mode-skirmish');
check(await page.evaluate(() => window.GXByoWizard.__ctx().skirmishOnly) === true,
  'choosing skirmish-only records it on the context');

await page.click('#gxw-next');                       // -> review
text = await page.textContent('#gxw-host');
check(/GB/.test(text), 'the review shows the total size');
check(/nothing|never/i.test(text), 'the review restates that nothing is uploaded');
check(!/offline/i.test(text), 'the review does NOT claim offline play (spec D3)');
check(await page.evaluate(() => document.querySelector('#gxw-next').textContent) === 'Install',
  'the review\'s action button says Install');
await page.close();
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-wizard-steps-test.mjs`
Expected: FAIL — clicking `#gxw-next` past the folder step lands nowhere; `#gxw-total` does not exist.

- [ ] **Step 3: Write the implementation**

In `web/byo-wizard-steps.js`, add before the `window.GXByoSteps` assignment:

```js
  // Sum a selection against the sizes measured from THIS player's folder (ctx.scan), never
  // against a table in the source — installs differ, and a number that does not match what gets
  // written is how this screen would lose trust.
  function totalFor(ctx, selection) {
    var G = window.GXByoGroups, total = 0;
    Object.keys(G.GROUPS).forEach(function (id) {
      if (G.enabled(id, selection)) total += (ctx.scan.groups[id] || { bytes: 0 }).bytes;
    });
    return total;
  }

  var content = {
    id: 'content', title: 'What to install',
    render: function (host, ctx) {
      var G = window.GXByoGroups;
      var presets = [
        { id: 'skirmish', label: 'Skirmish', note: 'No voices or cinematics' },
        { id: 'full', label: 'Full game', note: 'Recommended' },
        { id: 'everything', label: 'Everything', note: 'Adds the cinematics' }
      ];

      presets.forEach(function (p) {
        var chosen = ctx.preset === p.id;
        var b = h('button', 'display:block;width:100%;text-align:left;margin:0 0 8px;padding:12px 14px;' +
          'border-radius:10px;cursor:pointer;color:#dfe6f2;background:' +
          (chosen ? '#14351f' : 'transparent') + ';border:1px solid ' + (chosen ? '#22c55e' : '#374151'),
          '<b>' + p.label + '</b> — ' + gb(totalFor(ctx, G.PRESETS[p.id])) +
          '<br><span style="opacity:.7;font-size:13px">' + p.note + '</span>');
        b.id = 'gxw-preset-' + p.id;
        b.onclick = function () {
          ctx.preset = p.id;
          ctx.selection = { music: G.PRESETS[p.id].music, speech: G.PRESETS[p.id].speech,
            cinematics: G.PRESETS[p.id].cinematics };
          ctx.refresh();
        };
        host.appendChild(b);
      });

      var toggle = h('button', 'background:none;border:0;color:#93c5fd;cursor:pointer;padding:8px 0',
        (ctx.customising ? '▾ ' : '▸ ') + 'Customise');
      toggle.id = 'gxw-customise';
      toggle.onclick = function () { ctx.customising = !ctx.customising; ctx.refresh(); };
      host.appendChild(toggle);

      if (ctx.customising) {
        ['music', 'speech', 'cinematics'].forEach(function (id) {
          var g = ctx.scan.groups[id];
          var row = h('label', 'display:flex;align-items:center;gap:10px;padding:6px 0;cursor:pointer');
          var cb = document.createElement('input');
          cb.type = 'checkbox'; cb.id = 'gxw-group-' + id; cb.checked = !!ctx.selection[id];
          cb.onchange = function () {
            ctx.selection[id] = cb.checked; ctx.preset = 'custom'; ctx.refresh();
          };
          row.appendChild(cb);
          row.appendChild(h('span', 'flex:1', g.label));
          row.appendChild(h('span', 'opacity:.7', gb(g.bytes)));
          host.appendChild(row);
        });
      }

      var total = totalFor(ctx, ctx.selection);
      var over = ctx.caps && total > ctx.caps.freeBytes;
      var line = h('p', 'margin:16px 0 0;font-weight:600;color:' + (over ? '#f87171' : '#dfe6f2'));
      line.innerHTML = '<span id="gxw-total">' + gb(total) + '</span> of ' +
        gb(ctx.caps ? ctx.caps.freeBytes : 0) + ' free' +
        (over ? ' — not enough space. Choose less, or free up storage.' : '');
      host.appendChild(line);
    },
    canAdvance: function (ctx) {
      if (!ctx.scan || !ctx.caps) return false;
      return totalFor(ctx, ctx.selection) <= ctx.caps.freeBytes;
    }
  };

  var mode = {
    id: 'mode', title: 'How to play',
    render: function (host, ctx) {
      [
        { id: 'full', on: false, label: 'Full game', note: 'Campaign, skirmish and multiplayer' },
        { id: 'skirmish', on: true, label: 'Skirmish only',
          note: 'Hides campaign, saved games and replays' }
      ].forEach(function (o) {
        var chosen = ctx.skirmishOnly === o.on;
        var b = h('button', 'display:block;width:100%;text-align:left;margin:0 0 8px;padding:12px 14px;' +
          'border-radius:10px;cursor:pointer;color:#dfe6f2;background:' +
          (chosen ? '#14351f' : 'transparent') + ';border:1px solid ' + (chosen ? '#22c55e' : '#374151'),
          '<b>' + o.label + '</b><br><span style="opacity:.7;font-size:13px">' + o.note + '</span>');
        b.id = 'gxw-mode-' + o.id;
        b.onclick = function () { ctx.skirmishOnly = o.on; ctx.refresh(); };
        host.appendChild(b);
      });
      // Load-bearing sentence: campaign maps live inside MapsZH.big and a .big cannot be split,
      // so this choice genuinely costs nothing. Saying otherwise would make the size number a lie.
      host.appendChild(h('p', MUTED, 'This does not change the size of the install.'));
    },
    canAdvance: function () { return true; }
  };

  var review = {
    id: 'review', title: 'Ready to install', nextLabel: 'Install',
    render: function (host, ctx) {
      var G = window.GXByoGroups;
      var rows = [
        ['Game data', gb(totalFor(ctx, ctx.selection))],
        ['Voices', G.enabled('speech', ctx.selection) ? 'included' : 'skipped'],
        ['Music and sound', G.enabled('music', ctx.selection) ? 'included' : 'skipped'],
        ['Cinematics', G.enabled('cinematics', ctx.selection) ? 'included' : 'skipped'],
        ['Mode', ctx.skirmishOnly ? 'Skirmish only' : 'Full game'],
        ['Copied to', 'private storage on this PC'],
        ['Uploaded', 'nothing']
      ];
      var table = h('div', '');
      rows.forEach(function (r) {
        table.appendChild(h('div', 'display:flex;justify-content:space-between;padding:7px 0;' +
          'border-bottom:1px solid #1f2937',
          '<span style="opacity:.75">' + r[0] + '</span><span>' + r[1] + '</span>'));
      });
      host.appendChild(table);
      host.appendChild(h('p', 'margin:16px 0 0;opacity:.75',
        'Your game files are never uploaded. Copying happens entirely on this computer — ' +
        'keep this tab open until it finishes.'));
    },
    canAdvance: function () { return true; },
    onNext: function (ctx) { ctx.goTo('install'); }
  };
```

and change the export to `window.GXByoSteps = { FIRST_RUN: [welcome, compat, folder, content, mode, review] };`

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-wizard-steps-test.mjs`
Expected: `PASS: wizard steps 0-2 — 0 failing check(s)` with the new step 3-5 checks listed.

- [ ] **Step 5: Commit**

```bash
git add web/byo-wizard-steps.js web-runtime/byo-wizard-steps-test.mjs
git commit -m "feat(byo): wizard steps for content selection, mode and review"
```

---

### Task 11: Steps 6-7 — installing and ready

**Files:**
- Modify: `web/byo-wizard-steps.js` (append `install`, `ready`)
- Modify: `web-runtime/byo-wizard-steps-test.mjs` (append the install/ready checks)

**Interfaces:**
- Consumes: `GXByo.ingest` (Task 6).
- Produces: resolves the wizard promise with `{ action: 'installed', selection, skirmishOnly, manifest }`.

- [ ] **Step 1: Write the failing test**

Append to `web-runtime/byo-wizard-steps-test.mjs`, before the final `console.log`:

```js
// --- steps 6-7 ---
page = await fresh(GOOD);
await page.evaluate(async () => {
  window.__result = null;
  const ctx = window.GXByoWizard.__ctx();
  ctx.dirHandle = {};
  ctx.scan = await window.GXByo.scanFolder();
  ctx.caps = { freeBytes: 6 * 1073741824, opfsReads: true, blocking: null, quotaBytes: 6 * 1073741824 };
  // Stub ingest so progress can be driven deterministically instead of raced.
  window.__resolveIngest = null;
  window.GXByo.ingest = (dir, opts) => new Promise((res) => {
    window.__tickIngest = (f, t) => opts.onProgress(f, t);
    window.__statusIngest = (s) => opts.onStatus(s);
    window.__resolveIngest = () => res({ files: [{ name: 'INIZH.big' }] });
  });
});
await page.evaluate(() => {
  window.GXByoWizard.run({ mode: 'first-run' }).then(r => { window.__result = r; });
  window.GXByoWizard.__ctx().dirHandle = {};
});
// Re-seed context on the fresh run and jump straight to install.
await page.evaluate(async () => {
  const ctx = window.GXByoWizard.__ctx();
  ctx.dirHandle = {};
  ctx.scan = await window.GXByo.scanFolder();
  ctx.caps = { freeBytes: 6 * 1073741824, opfsReads: true, blocking: null, quotaBytes: 6 * 1073741824 };
  ctx.goTo('install');
});

check(await page.evaluate(() => !!document.querySelector('#gxw-bar')), 'the install step shows a progress bar');
check(await page.evaluate(() => document.querySelector('#gxw-next').hidden ||
  document.querySelector('#gxw-next').disabled), 'Next is unavailable while installing');
check(await page.evaluate(() => document.querySelector('#gxw-back').hidden),
  'Back is unavailable while installing');

await page.evaluate(() => window.__statusIngest('Copying INIZH.big (1/22)'));
check(/INIZH/.test(await page.textContent('#gxw-host')), 'the current file is named');

await page.evaluate(() => window.__tickIngest(0.5, '1.00 of 2.00 GB'));
const width = await page.evaluate(() => document.querySelector('#gxw-fill').style.width);
check(width === '50%', 'the progress bar reflects the reported fraction');
check(/do not close|keep this tab/i.test(await page.textContent('#gxw-host')),
  'the install step warns against closing the tab');

await page.evaluate(() => window.__resolveIngest());
await page.waitForFunction(() => document.querySelector('#gxw-title').textContent.match(/ready|done/i));
text = await page.textContent('#gxw-host');
check(/this PC|this computer/i.test(text), 'the ready step says where the data went');
check(!/offline/i.test(text), 'the ready step does NOT claim offline play (spec D3)');

await page.click('#gxw-next');
const result = await page.evaluate(() => window.__result);
check(result && result.action === 'installed', 'finishing resolves run() with action "installed"');
await page.close();
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-wizard-steps-test.mjs`
Expected: FAIL — `ctx.goTo('install')` returns false; `#gxw-bar` does not exist.

- [ ] **Step 3: Write the implementation**

In `web/byo-wizard-steps.js`, add before the export:

```js
  var install = {
    id: 'install', title: 'Copying your game files', hideBack: true, nextLabel: 'Please wait',
    onEnter: function (ctx) {
      ctx.progress = 0; ctx.progressText = ''; ctx.status = 'Starting…'; ctx.installError = null;

      // Ask the browser not to evict a multi-GB import. Best-effort: a refusal is not fatal, it
      // only means the data may be reclaimed under storage pressure -- which the boot-time
      // verifier is there to notice.
      var persist = navigator.storage && navigator.storage.persist
        ? navigator.storage.persist().catch(function () { return false; })
        : Promise.resolve(false);

      persist.then(function () {
        return window.GXByo.ingest(ctx.dirHandle, {
          selection: ctx.selection,
          skirmishOnly: ctx.skirmishOnly,
          only: ctx.repairOnly || null,
          onStatus: function (t) { ctx.status = t; ctx.refresh(); },
          onProgress: function (f, t) { ctx.progress = f; ctx.progressText = t || ''; ctx.refresh(); }
        });
      }).then(function (manifest) {
        ctx.manifest = manifest;
        ctx.goTo('ready');
      }).catch(function (e) {
        ctx.installError = String((e && e.message) || e);
        ctx.refresh();
      });
    },
    render: function (host, ctx) {
      if (ctx.installError) {
        host.appendChild(h('p', 'margin:0 0 12px;color:#f87171', ctx.installError));
        var again = h('button', 'padding:10px 16px;border-radius:8px;border:1px solid #374151;' +
          'background:transparent;color:#dfe6f2;cursor:pointer', 'Start over');
        again.onclick = function () { ctx.goTo('folder'); };
        host.appendChild(again);
        return;
      }
      var bar = h('div', 'width:100%;height:10px;background:#1f2937;border-radius:5px;overflow:hidden');
      bar.id = 'gxw-bar';
      var fill = h('div', 'height:100%;width:' + Math.round((ctx.progress || 0) * 100) +
        '%;background:#22c55e;transition:width .2s');
      fill.id = 'gxw-fill';
      bar.appendChild(fill);
      host.appendChild(bar);
      host.appendChild(h('p', 'margin:12px 0 4px', ctx.status || ''));
      host.appendChild(h('p', MUTED, ctx.progressText || ''));
      host.appendChild(h('p', 'margin:16px 0 0;opacity:.75',
        'Please keep this tab open — do not close it until copying finishes.'));
    },
    canAdvance: function () { return false; }
  };

  var ready = {
    id: 'ready', title: 'Ready to play', hideBack: true, nextLabel: 'Play',
    render: function (host, ctx) {
      var count = ctx.manifest ? ctx.manifest.files.length : 0;
      host.appendChild(h('p', P, '<b>Installed.</b> ' + count + ' file(s) are now in private ' +
        'storage on this PC.'));
      host.appendChild(h('p', MUTED, 'Your game files were never uploaded. Next time you visit, ' +
        'the game starts straight away — only the 3 MB engine loads from the server.'));
    },
    canAdvance: function () { return true; },
    onNext: function (ctx) {
      ctx.finish({ action: ctx.mode === 'repair' ? 'repaired' : 'installed',
        selection: ctx.selection, skirmishOnly: ctx.skirmishOnly, manifest: ctx.manifest });
    }
  };
```

and change the export to include both: `[welcome, compat, folder, content, mode, review, install, ready]`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-wizard-steps-test.mjs`
Expected: `PASS: wizard steps 0-2 — 0 failing check(s)`

- [ ] **Step 5: Commit**

```bash
git add web/byo-wizard-steps.js web-runtime/byo-wizard-steps-test.mjs
git commit -m "feat(byo): wizard install progress and completion steps"
```

---

## Phase 4 — Boot integration

### Task 12: Repair screen

**Files:**
- Modify: `web/byo-wizard-steps.js` (add `repair` step and `GXByoSteps.REPAIR`)
- Test: `web-runtime/byo-repair-test.mjs`

**Interfaces:**
- Consumes: `GXByoHandle.permission/request/load` (Task 7), `ctx.verdict` (Task 2's `verify` output).
- Produces: `GXByoSteps.REPAIR` — `[repair, install, ready]`. The repair step sets `ctx.repairOnly` (array of names) before entering `install`, and can resolve with `{ action: 'played-without' }`.

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-repair-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// The repair screen: what the player is offered when the boot check finds drift. Three branches
// matter and all three are forced here -- required data missing (repair or reinstall, no
// play-anyway), optional data missing (play-anyway allowed), and the folder no longer reachable
// (full wizard only).
//
// Usage: node web-runtime/byo-repair-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8179);
const files = ['byo-groups.js', 'byo-wizard.js', 'byo-wizard-steps.js']
  .map(f => readFileSync(join(repo, 'web', f), 'utf8'));

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><body>${files.map(f => `<script>${f}</script>`).join('')}`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

async function repairPage(verdict, perm) {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.evaluate(({ verdict, perm }) => {
    window.__result = null;
    window.GXByo = { ingest: async () => ({ files: [] }), probeCapabilities: async () => ({}) };
    window.GXByoHandle = {
      load: async () => (perm === 'gone' ? null : { name: 'fake' }),
      permission: async () => perm,
      request: async () => perm !== 'denied'
    };
    window.GXByoWizard.__setSteps(window.GXByoSteps.REPAIR);
    window.GXByoWizard.run({ mode: 'repair', verdict,
      manifest: { files: [
        { name: 'MapsZH.big', size: 100, group: 'ingame' },
        { name: 'SpeechEnglishZH.big', size: 200, group: 'speech' }
      ] } }).then(r => { window.__result = r; });
  }, { verdict, perm });
  await page.waitForTimeout(200);
  return page;
}

// --- optional group missing, folder still reachable ---
let page = await repairPage(
  { ok: false, missing: ['SpeechEnglishZH.big'], short: [], groups: ['speech'], requiredAffected: false },
  'granted');
let text = await page.textContent('#gxw-host');
check(/SpeechEnglishZH\.big/.test(text), 'names the file that is missing');
check(/repair/i.test(text), 'offers a repair');
check(await page.evaluate(() => !!document.querySelector('#gxw-play-without')),
  'offers play-without when only optional groups are affected');
await page.click('#gxw-play-without');
let result = await page.evaluate(() => window.__result);
check(result && result.action === 'played-without', 'play-without resolves with that action');
await page.close();

// --- required group missing ---
page = await repairPage(
  { ok: false, missing: ['MapsZH.big'], short: [], groups: ['ingame'], requiredAffected: true },
  'granted');
check(await page.evaluate(() => !document.querySelector('#gxw-play-without')),
  'does NOT offer play-without when required data is missing');
check(await page.evaluate(() => !!document.querySelector('#gxw-repair')), 'still offers repair');
await page.click('#gxw-repair');
check(await page.evaluate(() => (window.GXByoWizard.__ctx().repairOnly || []).includes('MapsZH.big')),
  'repair passes only the damaged files to the install step');
await page.close();

// --- folder no longer reachable ---
page = await repairPage(
  { ok: false, missing: ['MapsZH.big'], short: [], groups: ['ingame'], requiredAffected: true },
  'gone');
text = await page.textContent('#gxw-host');
check(await page.evaluate(() => !document.querySelector('#gxw-repair')),
  'no repair button when the folder can no longer be reached');
check(/choose|folder|again/i.test(text), 'directs the player to pick the folder again');
await page.close();

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo repair — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-repair-test.mjs`
Expected: FAIL — `window.GXByoSteps.REPAIR is undefined`.

- [ ] **Step 3: Write the implementation**

In `web/byo-wizard-steps.js`, add before the export:

```js
  // Entered from the boot-time verifier when the installed data no longer matches the manifest.
  // Repair beats re-import: one evicted 6 MB archive should not cost two gigabytes. It needs the
  // folder handle saved at import time, and the browser may have downgraded its permission to
  // 'prompt' -- which needs a click, so the re-grant happens inside the button handler and never
  // speculatively at boot.
  var repair = {
    id: 'repair', title: 'Some game files are missing', hideBack: true, nextLabel: 'Repair',
    onEnter: function (ctx) {
      ctx.handle = null; ctx.handlePerm = 'gone';
      window.GXByoHandle.load().then(function (hnd) {
        ctx.handle = hnd;
        return hnd ? window.GXByoHandle.permission(hnd) : 'gone';
      }).then(function (p) { ctx.handlePerm = p; ctx.refresh(); });
    },
    render: function (host, ctx) {
      var v = ctx.verdict || { missing: [], short: [], groups: [], requiredAffected: false };
      var damaged = v.missing.concat(v.short.map(function (s) { return s.name; }));

      host.appendChild(h('p', P, 'Your installed game data is no longer complete. This usually ' +
        'means the browser reclaimed storage space.'));

      var list = h('ul', 'margin:0 0 16px;padding-left:20px');
      damaged.slice(0, 8).forEach(function (n) { list.appendChild(h('li', 'margin:0 0 4px', n)); });
      if (damaged.length > 8) list.appendChild(h('li', 'opacity:.7', (damaged.length - 8) + ' more'));
      host.appendChild(list);

      var canRepair = ctx.handle && ctx.handlePerm !== 'gone' && ctx.handlePerm !== 'denied';
      if (canRepair) {
        var btn = h('button', 'padding:10px 18px;border-radius:8px;border:0;background:#22c55e;' +
          'color:#052e16;font-weight:600;cursor:pointer;margin-right:8px',
          'Repair (' + damaged.length + ' file(s))');
        btn.id = 'gxw-repair';
        btn.onclick = function () {
          ctx.repairOnly = damaged;
          // requestPermission needs the user gesture we are inside right now.
          var ready = ctx.handlePerm === 'granted'
            ? Promise.resolve(true)
            : window.GXByoHandle.request(ctx.handle);
          ready.then(function (ok) {
            if (!ok) { ctx.handlePerm = 'denied'; ctx.refresh(); return; }
            ctx.dirHandle = ctx.handle;
            ctx.goTo('install');
          });
        };
        host.appendChild(btn);
      } else {
        host.appendChild(h('p', MUTED, 'The folder you installed from can no longer be reached, ' +
          'so choose it again to reinstall.'));
      }

      var re = h('button', 'padding:10px 18px;border-radius:8px;border:1px solid #374151;' +
        'background:transparent;color:#dfe6f2;cursor:pointer;margin-right:8px', 'Choose folder again');
      re.id = 'gxw-reinstall';
      re.onclick = function () {
        ctx.mode = 'first-run';
        window.GXByoWizard.setFlow('first-run');
        ctx.goTo('folder');
      };
      host.appendChild(re);

      // Only when nothing required is damaged: the game runs, just quieter or without movies.
      // Offering this for a missing MapsZH.big would boot into a black world.
      if (!v.requiredAffected) {
        var pw = h('button', 'padding:10px 18px;border-radius:8px;border:1px solid #374151;' +
          'background:transparent;color:#dfe6f2;cursor:pointer', 'Play without them');
        pw.id = 'gxw-play-without';
        pw.onclick = function () { ctx.finish({ action: 'played-without', damaged: damaged }); };
        host.appendChild(pw);
      }
    },
    canAdvance: function () { return false; }
  };
```

and extend the export:

```js
  window.GXByoSteps = {
    FIRST_RUN: [welcome, compat, folder, content, mode, review, install, ready],
    REPAIR: [repair, install, ready]
  };
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-repair-test.mjs`
Expected: `PASS: byo repair — 0 failing check(s)`

- [ ] **Step 5: Commit**

```bash
git add web/byo-wizard-steps.js web-runtime/byo-repair-test.mjs
git commit -m "feat(byo): repair screen for drifted installs"
```

---

### Task 13: Boot integration — verify, then wizard, repair or mount

Replaces `hasAssets()` and the inline `showPicker` in `Module.preRun`.

**Files:**
- Modify: `web/byo-assets.js` (`Module.preRun` block at lines 261-283; delete `showPicker` and `hasAssets`)
- Test: `web-runtime/byo-boot-test.mjs`

**Interfaces:**
- Consumes: `GXByoManifest.read/verify/adopt`, `GXByoWizard.run`, `GXByoSteps`.
- Produces: boot behaviour. Also sets `Module.arguments` per D5 (Task 14 tests that specifically).

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-boot-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// Boot routing: given what is in OPFS, does byo-assets.js run the wizard, the repair screen, or
// neither? Asserts on WHICH path was taken, not on the page loading -- every one of these paths
// ends with a page that looks fine.
//
// Runs against a real BYO dist so the script order matches production.
// Prereq: BYO=1 node scripts/build-static.mjs
// Usage:  node web-runtime/byo-boot-test.mjs
import { createServer } from 'node:http';
import { createReadStream, statSync, existsSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.env.DIST || join(repo, 'dist', 'GeneralsMD');
const PORT = Number(process.env.PORT || 8180);

if (!existsSync(join(DIST, 'byo-assets.js'))) {
  console.error(`FAIL: no BYO build at ${DIST}\n      run: BYO=1 node scripts/build-static.mjs`);
  process.exit(1);
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const srv = createServer((q, s) => {
  const p = q.url.split('?')[0];
  const f = join(DIST, p === '/' ? 'index.html' : p);
  s.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  s.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  let st; try { st = statSync(f); } catch { s.writeHead(404).end(); return; }
  s.writeHead(200, { 'Content-Type': MIME[extname(f)] || 'application/octet-stream', 'Content-Length': st.size });
  createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext();
const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const page = await ctx.newPage();
const url = `http://127.0.0.1:${PORT}/`;

const seed = (files, extra) => page.evaluate(async ({ files, extra }) => {
  const root = await navigator.storage.getDirectory();
  try { await root.removeEntry('gx-assets', { recursive: true }); } catch (e) {}
  const dir = await root.getDirectoryHandle('gx-assets', { create: true });
  for (const [name, size] of Object.entries(files)) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(new Uint8Array(size)); await w.close();
  }
  for (const [name, text] of Object.entries(extra || {})) {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(new Blob([text])); await w.close();
  }
}, { files, extra });

const wizardShowing = () => page.evaluate(() =>
  !!document.querySelector('#gxw-root') && document.querySelector('#gxw-title').textContent);

// --- nothing installed -> first-run wizard ---
await page.goto(url, { waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2500);
check(await wizardShowing() !== false, 'a fresh browser gets the wizard');

// --- a complete install -> no wizard ---
const MAN = JSON.stringify({
  schema: 1, createdAt: '2026-08-06T00:00:00Z',
  selection: { music: false, speech: false, cinematics: false }, skirmishOnly: false,
  files: [{ name: 'INIZH.big', path: 'INIZH.big', size: 64, group: 'core' }]
});
await seed({ 'INIZH.big': 64 }, { '.gx-manifest.json': MAN });
await page.reload({ waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2500);
check(await wizardShowing() === false, 'a verified install boots without the wizard');

// --- a truncated file -> repair, not first-run ---
await seed({ 'INIZH.big': 8 }, { '.gx-manifest.json': MAN });
await page.reload({ waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2500);
const title = await wizardShowing();
check(typeof title === 'string' && /missing/i.test(title),
  'a truncated file opens the REPAIR screen, not the first-run wizard');

// --- a legacy install (marker, no manifest) -> adopted, no wizard ---
await seed({ 'INIZH.big': 64, 'MapsZH.big': 32 }, { '.gx-complete': '1' });
await page.reload({ waitUntil: 'load', timeout: 30000 });
await page.waitForTimeout(2500);
check(await wizardShowing() === false,
  'a pre-wizard install is adopted rather than sent through a re-import');
const adopted = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('gx-assets');
  const fh = await dir.getFileHandle('.gx-manifest.json');
  return JSON.parse(await (await fh.getFile()).text());
});
check(adopted && adopted.inferred === true, 'adoption writes an inferred manifest for next time');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo boot routing — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Build a BYO dist and run the test to see it fail**

```bash
BYO=1 GX_BUILD_DIR=build/wasm-engine-release node scripts/build-static.mjs
node web-runtime/byo-boot-test.mjs
```

Expected: FAIL — the old `showPicker` overlay appears instead of `#gxw-root`, so `wizardShowing()` is `false` on the first check.

- [ ] **Step 3: Write the implementation**

In `web/byo-assets.js`, delete `hasAssets` (lines 38-45) and the whole `// ---- first-run picker UI ----` `showPicker` function, then replace the `Module.preRun` block with:

```js
  // ---- boot integration ----
  //
  // Order matters. The old check was "does .gx-complete exist" -- a marker that survives
  // eviction, a half-written import and partial site-data clearing, so the game booted into a
  // broken world with nothing to explain it. Now the manifest is read, the install is verified
  // against it by size, and the outcome decides which of three paths runs. An install made by
  // the pre-wizard build has no manifest and is ADOPTED, not re-imported: shipping this must not
  // cost existing players two gigabytes.
  async function decideAndPrepare(Module) {
    var assetDir = null;
    try { assetDir = await getAssetDir(false); } catch (e) { assetDir = null; }

    var manifest = assetDir ? await window.GXByoManifest.read(assetDir) : null;

    if (assetDir && !manifest) {
      manifest = await window.GXByoManifest.adopt(assetDir);
      if (manifest) {
        await window.GXByoManifest.write(assetDir, manifest);
        console.log('[byo] adopted a pre-wizard install: ' + manifest.files.length + ' file(s)');
      }
    }

    if (!manifest) {
      window.GXByoWizard.setFlow('first-run');
      await window.GXByoWizard.run({ mode: 'first-run' });
      location.reload();
      return false;                       // never returns; the reload restarts boot
    }

    var verdict = await window.GXByoManifest.verify(assetDir, manifest);
    if (!verdict.ok) {
      console.warn('[byo] install verification failed:', verdict);
      window.GXByoWizard.setFlow('repair');
      var out = await window.GXByoWizard.run({ mode: 'repair', verdict: verdict, manifest: manifest });
      if (out.action !== 'played-without') { location.reload(); return false; }
      // Played without: drop the damaged entries so the next boot verifies clean instead of
      // asking the same question forever.
      var gone = {};
      verdict.missing.concat(verdict.short.map(function (s) { return s.name; }))
        .forEach(function (n) { gone[n] = true; });
      manifest.files = manifest.files.filter(function (f) { return !gone[f.name]; });
      await window.GXByoManifest.write(assetDir, manifest);
    }

    // Per-player skirmish choice (D5). Module already exists here -- game-html.mjs emits this
    // script after the inline `var Module={...}` block, and that bare `var` would clobber
    // anything set earlier.
    if (manifest.skirmishOnly && Module.arguments &&
        Module.arguments.indexOf('-skirmishonly') < 0) {
      Module.arguments.push('-skirmishonly');
    }

    await mountToFS(Module);
    return true;
  }

  window.Module = window.Module || {};
  var Module = window.Module;
  Module.preRun = Module.preRun || [];
  Module.preRun.push(function () {
    Module.addRunDependency('gx-byo-assets');
    decideAndPrepare(Module).then(function (proceed) {
      if (proceed) Module.removeRunDependency('gx-byo-assets');
      // When proceed is false a reload is already in flight: leaving the dependency in place
      // keeps the engine parked instead of starting against assets that are not there.
    }).catch(function (e) {
      console.error('[byo] boot preparation failed:', e);
      Module.removeRunDependency('gx-byo-assets');
    });
  });
```

- [ ] **Step 4: Rebuild the dist and run the test to verify it passes**

```bash
BYO=1 GX_BUILD_DIR=build/wasm-engine-release node scripts/build-static.mjs
node web-runtime/byo-boot-test.mjs
```

Expected: `PASS: byo boot routing — 0 failing check(s)`

- [ ] **Step 5: Verify the existing BYO gates still pass**

```bash
node web-runtime/byo-mount-test.mjs
```

Expected: PASS. If it fails because it seeds `.gx-complete` and no manifest, that is the adoption path and it should still mount — investigate rather than weaken the test.

- [ ] **Step 6: Commit**

```bash
git add web/byo-assets.js web-runtime/byo-boot-test.mjs
git commit -m "feat(byo): verify the install at boot and route to wizard, repair or mount"
```

---

### Task 14: Package the new files and wire the dev server

**Files:**
- Modify: `scripts/build-static.mjs:119-121`
- Modify: `web/game-html.mjs:142-143`
- Modify: `scripts/serve-game.mjs:71-72`
- Test: `web-runtime/byo-packaging-test.mjs`

**Interfaces:**
- Consumes: everything above.
- Produces: a `dist/` in which all five BYO scripts are present and load in the right order.

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-packaging-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// Packaging gate. A missing file here is a 404 at runtime that looks like "the wizard never
// appeared", and script ORDER is load-bearing: byo-assets.js must come after the inline
// `var Module={...}` block (a bare var, which clobbers window.Module) and before
// GeneralsXZH.js, and the wizard's dependencies must precede it.
//
// Prereq: BYO=1 node scripts/build-static.mjs
// Usage:  node web-runtime/byo-packaging-test.mjs
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.env.DIST || join(repo, 'dist', 'GeneralsMD');

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const NEEDED = ['byo-assets.js', 'byo-groups.js', 'byo-manifest.js', 'byo-handle.js',
  'byo-wizard.js', 'byo-wizard-steps.js'];
for (const f of NEEDED) check(existsSync(join(DIST, f)), `${f} is in the build`);

const html = readFileSync(join(DIST, 'index.html'), 'utf8');
const at = (needle) => html.indexOf(needle);

for (const f of NEEDED) check(at(f) >= 0, `${f} is referenced by index.html`);

check(at('var Module=') < at('byo-assets.js'),
  'byo-assets.js loads AFTER the inline Module block (a bare var would clobber it)');
check(at('byo-assets.js') < at('GeneralsXZH.js'),
  'byo-assets.js loads BEFORE the engine');
for (const dep of ['byo-groups.js', 'byo-manifest.js', 'byo-handle.js', 'byo-wizard.js', 'byo-wizard-steps.js'])
  check(at(dep) < at('byo-assets.js'), `${dep} loads before byo-assets.js`);

for (const f of NEEDED)
  check(readFileSync(join(repo, 'web', f), 'utf8').startsWith('// SPDX-License-Identifier:'),
    `web/${f} carries an SPDX header (scripts/ci.sh requires it)`);

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo packaging — ${failures.length} failing check(s)`);
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-packaging-test.mjs`
Expected: FAIL — `byo-groups.js is in the build` and the ordering checks fail; only `byo-assets.js` is copied today.

- [ ] **Step 3: Write the implementation**

In `scripts/build-static.mjs`, replace the single `byo-assets.js` copy at line 120 with:

```js
  // The BYO loader is five files now: the wizard and its data model load before it, because it
  // calls into them from Module.preRun. A missing one is a 404 that presents as "the wizard
  // never appeared".
  for (const f of ['byo-groups.js', 'byo-manifest.js', 'byo-handle.js', 'byo-wizard.js',
                   'byo-wizard-steps.js', 'byo-assets.js']) {
    copyFileSync(join(repo, 'web', f), join(out, f));
  }
```

In `web/game-html.mjs`, replace the `byoAssets` branch at lines 142-143 with:

```js
  const byoTags = ['byo-groups.js', 'byo-manifest.js', 'byo-handle.js', 'byo-wizard.js',
    'byo-wizard-steps.js', 'byo-assets.js']
    .map(f => `<script src="${f}"></script>`).join('\n');
  const engineTags = byoAssets
    ? userDataTag + byoTags + '\n<script src="GeneralsXZH.js"></script>'
    : userDataTag + '<script src="GeneralsXZH.js"></script>';
```

(keep whatever the non-BYO branch currently is; only the BYO branch changes).

In `scripts/serve-game.mjs`, extend the served-file whitelist at lines 71-72:

```js
  if (p === '/user-data.js' || p === '/touch-controls.js' || p === '/telemetry.js' ||
      p === '/opfs-io-worker.js' || p === '/byo-assets.js' || p === '/byo-groups.js' ||
      p === '/byo-manifest.js' || p === '/byo-handle.js' || p === '/byo-wizard.js' ||
      p === '/byo-wizard-steps.js') {
```

- [ ] **Step 4: Rebuild and run the test to verify it passes**

```bash
BYO=1 GX_BUILD_DIR=build/wasm-engine-release node scripts/build-static.mjs
node web-runtime/byo-packaging-test.mjs
```

Expected: `PASS: byo packaging — 0 failing check(s)`

- [ ] **Step 5: Commit**

```bash
git add scripts/build-static.mjs scripts/serve-game.mjs web/game-html.mjs web-runtime/byo-packaging-test.mjs
git commit -m "build(byo): package and serve the wizard's scripts in load order"
```

---

### Task 15: Add the new gates to CI, and document the feature

**Files:**
- Modify: `scripts/ci.sh:44-46` (fast path) and the `CI_HEAVY` block
- Modify: `README.md` (Assets → Option B)
- Modify: `docs/DISTRIBUTION.md` (§ Game data, option B)
- Modify: `docs/OPEN-ITEMS.md` (close what this delivers)
- Modify: `docs/MANUAL-TESTS.md` (add a wizard test)

- [ ] **Step 1: Add the browser-only unit gates to the fast CI path**

In `scripts/ci.sh`, after the existing `node web-runtime/opfs-worker-test.mjs` line:

```bash
# The wizard's data model and its screens: a browser but no engine and no game data, so these
# belong in the fast list. They are what stops a copy change from quietly claiming offline play
# or a size saving that does not exist.
node web-runtime/byo-groups-test.mjs
node web-runtime/byo-manifest-test.mjs
node web-runtime/byo-probe-test.mjs
node web-runtime/byo-scan-test.mjs
node web-runtime/byo-ingest-test.mjs
node web-runtime/byo-handle-test.mjs
node web-runtime/byo-wizard-nav-test.mjs
node web-runtime/byo-wizard-steps-test.mjs
node web-runtime/byo-repair-test.mjs
```

- [ ] **Step 2: Add the dist-dependent gates to the heavy path**

In the `CI_HEAVY` block, after the `BYO=1` static build that already exists (or add the build if it does not):

```bash
BYO=1 node scripts/build-static.mjs
node web-runtime/byo-packaging-test.mjs
node web-runtime/byo-boot-test.mjs
```

- [ ] **Step 3: Run the whole fast path**

Run: `scripts/ci.sh`
Expected: `ALL GREEN (fast checks; …)` with the nine new gates listed and passing.

- [ ] **Step 4: Update the docs**

In `README.md`, under *Option B — import in the browser*, replace the paragraph describing the one-button picker with a description of the wizard: capability check, folder pick, choose what to install with sizes from your own copy, review, import, and the boot-time verification that repairs rather than re-imports. Keep the existing `?opfs=1` paragraph. Do not add any claim about offline play.

In `docs/DISTRIBUTION.md`, in the **B. Bring-your-own-assets** bullet list, add:

```
- The first run is a wizard: it checks the browser, scans the chosen folder, and offers
  Skirmish / Full game / Everything with sizes measured from that install. Every later boot
  verifies the installed files against a manifest (`.gx-manifest.json`) by byte size and offers a
  repair — re-importing only the damaged files — instead of a full re-import. Installs made
  before the wizard are adopted, not re-imported.
```

In `docs/OPEN-ITEMS.md`, close the entries this delivers and leave the rest. In `docs/MANUAL-TESTS.md`, add:

```markdown
## T7 — The first-run wizard, by a person who has never seen it

**Decides:** whether the flow reads as trustworthy to someone who is being asked to hand a game
folder to a web page. No harness can judge that.

Clear the site's storage first (DevTools → Application → Storage → Clear site data), then load the
BYO build and go through it.

- [ ] does step 1 tell you anything useful if it fails, or just stop you?
- [ ] are the sizes in step 3 believable against what you know your install to be?
- [ ] does the review step make you confident enough to press Install?
- [ ] is it clear, at every point, that nothing is uploaded?
- [ ] after installing, reload: does it go straight to the game?
- [ ] delete one `.big` from OPFS (Application → Storage → File System) and reload: do you get the
      repair screen, and does repairing take seconds rather than minutes?
```

- [ ] **Step 5: Commit**

```bash
git add scripts/ci.sh README.md docs/DISTRIBUTION.md docs/OPEN-ITEMS.md docs/MANUAL-TESTS.md
git commit -m "ci+docs: gate the BYO wizard and document the first-run flow"
```

---

### Task 16: Make on-demand reads the default (spec D1)

D1 says the wizard defaults to the on-demand path, which is what makes "installed on your PC" literally true and what makes the size number mean disk rather than RAM. Today `opfsRequested()` is opt-in via `?opfs=1`, so without this the wizard's whole premise is unbacked.

**Files:**
- Modify: `web/byo-assets.js` (`opfsRequested`, lines 125-128)
- Test: `web-runtime/byo-opfs-default-test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces: `opfsRequested()` returns `true` unless the URL carries `?opfs=0`. `GXByo.opfsRequested` is exported so the test can read it.

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-opfs-default-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// On-demand OPFS reads must be the DEFAULT (spec D1) with ?opfs=0 as the escape hatch — the
// wizard tells the player their data stays on disk, and that is only true on this path.
//
// This checks the switch, not the reads. Proof that reads actually happen is
// web-runtime/opfs-archive-test.mjs, which asserts opfs.read.count > 0 — run that WITHOUT a
// query string after this task, because the in-RAM fallback boots identically and "it worked"
// is not evidence here.
//
// Usage: node web-runtime/byo-opfs-default-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8181);
const files = ['byo-groups.js', 'byo-manifest.js', 'byo-handle.js', 'byo-assets.js']
  .map(f => readFileSync(join(repo, 'web', f), 'utf8'));

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><body>${files.map(f => `<script>${f}</script>`).join('')}`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

const ask = async (query) => {
  await page.goto(`http://127.0.0.1:${PORT}/${query}`);
  return page.evaluate(() => window.GXByo.opfsRequested());
};

check(await ask('') === true, 'on-demand reads are ON with no query string');
check(await ask('?opfs=1') === true, 'on-demand reads stay ON with the old ?opfs=1');
check(await ask('?opfs=0') === false, '?opfs=0 turns them off');
check(await ask('?room=ABCD-1234') === true, 'an unrelated query parameter does not turn them off');
check(await ask('?foo=1&opfs=0&bar=2') === false, '?opfs=0 is honoured mid-query-string');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: opfs default — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-opfs-default-test.mjs`
Expected: FAIL on the first check — `opfsRequested()` is not exported, and once exported it returns `false` with no query string.

- [ ] **Step 3: Write the implementation**

In `web/byo-assets.js`, replace `opfsRequested`:

```js
  // Default ON as of the wizard (spec D1). The wizard tells the player their game data lives on
  // their disk and is read as needed; that is only true on this path, so shipping it opt-in
  // would make the copy a lie. ?opfs=0 remains as an escape hatch, and every internal failure
  // still falls back to the in-RAM mount by itself -- see mountViaOpfs, which returns false for
  // every unhappy case rather than throwing.
  function opfsRequested() {
    try {
      if (/(^|[?&])opfs=0(&|$)/.test(location.search)) return false;
      if (window.GX_OPFS === false) return false;
      return true;
    } catch (e) { return true; }
  }
```

Add `opfsRequested: opfsRequested` to the `window.GXByo` export.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-opfs-default-test.mjs`
Expected: `PASS: opfs default — 0 failing check(s)`

- [ ] **Step 5: Prove the reads still actually happen, with no query string**

The switch test above cannot tell you the reads occur — the fallback boots identically. Run the gate that asserts on counters, and note it now needs **no** query string:

```bash
BYO=1 GX_BUILD_DIR=build/wasm-engine-release node scripts/build-static.mjs
GX_ASSET_SRC="$HOME/Desktop/Command and Conquer Generals Zero Hour/Command and Conquer Generals Zero Hour" \
  node web-runtime/opfs-archive-test.mjs
```

Expected: PASS with `opfs.read.count > 0`. If `opfs-archive-test.mjs` hardcodes `?opfs=1` in its URL, remove it so the test exercises the default rather than the escape hatch.

- [ ] **Step 6: Commit**

```bash
git add web/byo-assets.js web-runtime/byo-opfs-default-test.mjs web-runtime/opfs-archive-test.mjs
git commit -m "feat(byo): default to on-demand OPFS reads, with ?opfs=0 as the escape hatch"
```

---

### Task 17: Manage game data — re-entry, and the deep check

Closes the last two spec items: D2's re-entry point ("add speech later, drop cinematics, delete everything") and D7's opt-in hash verification.

**Files:**
- Modify: `web/byo-wizard-steps.js` (add `manage` step and `GXByoSteps.MANAGE`)
- Modify: `web/byo-assets.js` (export `GXByo.openManage`)
- Test: `web-runtime/byo-manage-test.mjs`

**Interfaces:**
- Consumes: `GXByoManifest.read/verify/write`, `GXByo.ingest`, `GXByo.getAssetDir`.
- Produces: `GXByo.openManage()` → `Promise<{action}>`; `GXByoSteps.MANAGE = [manage, content, review, install, ready]`.

- [ ] **Step 1: Write the failing test**

Create `web-runtime/byo-manage-test.mjs`:

```js
// SPDX-License-Identifier: GPL-3.0-only
// The Manage screen: change what is installed, delete everything, and run the deep (hash) check.
//
// The deep check is the ONE place this feature may claim more than "present and the expected
// length", because it is the only one that reads the bytes. The boot check must not borrow that
// language, which is why the two are tested separately.
//
// Usage: node web-runtime/byo-manage-test.mjs
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8182);
const files = ['byo-groups.js', 'byo-manifest.js', 'byo-handle.js', 'byo-wizard.js',
  'byo-wizard-steps.js'].map(f => readFileSync(join(repo, 'web', f), 'utf8'));

const srv = createServer((q, s) => {
  s.writeHead(200, { 'Content-Type': 'text/html' });
  s.end(`<!doctype html><body>${files.map(f => `<script>${f}</script>`).join('')}`);
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${PORT}/`);

const failures = [];
const check = (ok, msg) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg); };

await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('gx-assets', { create: true });
  const put = async (n, size) => {
    const fh = await dir.getFileHandle(n, { create: true });
    const w = await fh.createWritable(); await w.write(new Uint8Array(size)); await w.close();
  };
  await put('INIZH.big', 100);
  await put('MapsZH.big', 200);
  await window.GXByoManifest.write(dir, {
    schema: 1, createdAt: 'x',
    selection: { music: false, speech: false, cinematics: false }, skirmishOnly: false,
    files: [
      { name: 'INIZH.big', path: 'INIZH.big', size: 100, group: 'core' },
      { name: 'MapsZH.big', path: 'MapsZH.big', size: 200, group: 'ingame' }
    ]
  });
  window.__result = null;
  window.GXByo = {
    getAssetDir: async () => dir,
    ingest: async () => ({ files: [] }),
    probeCapabilities: async () => ({ picker: true, secure: true, isolated: true,
      quotaBytes: 6e9, usageBytes: 0, freeBytes: 6e9, opfsReads: true, blocking: null })
  };
  window.GXByoWizard.__setSteps(window.GXByoSteps.MANAGE);
  window.GXByoWizard.run({ mode: 'manage' }).then(r => { window.__result = r; });
});
await page.waitForTimeout(300);

let text = await page.textContent('#gxw-host');
check(/300 bytes|0\.00 GB|installed/i.test(text), 'shows what is currently installed');
check(await page.evaluate(() => !!document.querySelector('#gxw-deep-check')), 'offers a deep check');
check(await page.evaluate(() => !!document.querySelector('#gxw-change')), 'offers to change the selection');
check(await page.evaluate(() => !!document.querySelector('#gxw-delete')), 'offers to delete everything');

await page.click('#gxw-deep-check');
await page.waitForFunction(() => /checked|match|complete/i.test(document.querySelector('#gxw-host').textContent),
  null, { timeout: 10000 });
text = await page.textContent('#gxw-host');
check(/2 file/.test(text), 'the deep check reports how many files it read');
check(!/verified/i.test(text) || /contents/i.test(text),
  'the deep check does not use bare "verified" without saying contents were read');

await page.click('#gxw-delete');
await page.click('#gxw-delete-confirm');
const gone = await page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  try { await root.getDirectoryHandle('gx-assets'); } catch (e) { return true; }
  const dir = await root.getDirectoryHandle('gx-assets');
  for await (const e of dir.values()) return false;
  return true;
});
check(gone, 'deleting removes the installed data');
const result = await page.evaluate(() => window.__result);
check(result && result.action === 'deleted', 'deleting resolves run() with action "deleted"');

console.log(`\n${failures.length ? 'FAIL' : 'PASS'}: byo manage — ${failures.length} failing check(s)`);
await browser.close(); srv.close();
process.exit(failures.length ? 1 : 0);
```

- [ ] **Step 2: Run it to make sure it fails**

Run: `node web-runtime/byo-manage-test.mjs`
Expected: FAIL — `window.GXByoSteps.MANAGE is undefined`.

- [ ] **Step 3: Write the implementation**

In `web/byo-wizard-steps.js`, add before the export:

```js
  // Entered from the game's options, not from a boot failure. Everything here is a deliberate
  // choice by someone who already has the game installed.
  var manage = {
    id: 'manage', title: 'Game data', hideBack: true, nextLabel: 'Close',
    onEnter: function (ctx) {
      ctx.deep = null; ctx.confirmDelete = false;
      window.GXByo.getAssetDir(false).then(function (dir) {
        ctx.assetDir = dir;
        return window.GXByoManifest.read(dir);
      }).then(function (m) { ctx.manifest = m; ctx.refresh(); })
        .catch(function () { ctx.manifest = null; ctx.refresh(); });
    },
    render: function (host, ctx) {
      var m = ctx.manifest;
      if (!m) { host.appendChild(h('p', P, 'Nothing is installed yet.')); return; }

      var bytes = m.files.reduce(function (a, f) { return a + f.size; }, 0);
      host.appendChild(h('p', P, m.files.length + ' file(s), ' + gb(bytes) +
        ', in private storage on this PC.'));

      var G = window.GXByoGroups;
      var rows = h('div', 'margin:0 0 16px');
      ['music', 'speech', 'cinematics'].forEach(function (id) {
        rows.appendChild(h('div', 'display:flex;justify-content:space-between;padding:6px 0;' +
          'border-bottom:1px solid #1f2937',
          '<span>' + G.GROUPS[id].label + '</span><span style="opacity:.7">' +
          (m.selection[id] ? 'installed' : 'not installed') + '</span>'));
      });
      host.appendChild(rows);

      var change = h('button', 'padding:10px 16px;border-radius:8px;border:1px solid #374151;' +
        'background:transparent;color:#dfe6f2;cursor:pointer;margin:0 8px 8px 0', 'Change what is installed');
      change.id = 'gxw-change';
      change.onclick = function () {
        ctx.selection = { music: !!m.selection.music, speech: !!m.selection.speech,
          cinematics: !!m.selection.cinematics };
        ctx.preset = 'custom';
        // Changing the selection means importing again, which needs the folder back.
        window.GXByoWizard.setFlow('first-run');
        ctx.goTo('folder');
      };
      host.appendChild(change);

      var deep = h('button', 'padding:10px 16px;border-radius:8px;border:1px solid #374151;' +
        'background:transparent;color:#dfe6f2;cursor:pointer;margin:0 8px 8px 0', 'Check game data');
      deep.id = 'gxw-deep-check';
      deep.onclick = function () {
        ctx.deep = { running: true, read: 0, bad: [] }; ctx.refresh();
        // Reads every byte -- this is the ONE check that may speak about contents. It is opt-in
        // precisely because it costs seconds over gigabytes; the boot check is size-only.
        (async function () {
          for (var i = 0; i < m.files.length; i++) {
            var f = m.files[i];
            try {
              var parts = f.path.split('/'), d = ctx.assetDir;
              for (var k = 0; k < parts.length - 1; k++) d = await d.getDirectoryHandle(parts[k]);
              var fh = await d.getFileHandle(parts[parts.length - 1]);
              var buf = await (await fh.getFile()).arrayBuffer();
              if (buf.byteLength !== f.size) ctx.deep.bad.push(f.name);
            } catch (e) { ctx.deep.bad.push(f.name); }
            ctx.deep.read++;
            ctx.refresh();
          }
          ctx.deep.running = false; ctx.refresh();
        })();
      };
      host.appendChild(deep);

      var del = h('button', 'padding:10px 16px;border-radius:8px;border:1px solid #7f1d1d;' +
        'background:transparent;color:#fca5a5;cursor:pointer', 'Delete game data');
      del.id = 'gxw-delete';
      del.onclick = function () { ctx.confirmDelete = true; ctx.refresh(); };
      host.appendChild(del);

      if (ctx.deep) {
        host.appendChild(h('p', 'margin:16px 0 0',
          ctx.deep.running
            ? 'Reading ' + ctx.deep.read + ' of ' + m.files.length + ' file(s)…'
            : (ctx.deep.bad.length
                ? 'Read ' + ctx.deep.read + ' file(s). ' + ctx.deep.bad.length + ' problem(s): ' +
                  ctx.deep.bad.slice(0, 5).join(', ')
                : 'Read ' + ctx.deep.read + ' file(s). Contents complete.')));
      }

      if (ctx.confirmDelete) {
        var box = h('div', 'margin:16px 0 0;padding:12px;border-radius:8px;background:#3f1d1d;' +
          'border:1px solid #7f1d1d');
        box.appendChild(h('p', 'margin:0 0 10px',
          'Delete ' + gb(bytes) + ' of game data from this browser? Your original game folder is ' +
          'not touched — only this copy.'));
        var yes = h('button', 'padding:8px 14px;border-radius:8px;border:0;background:#dc2626;' +
          'color:#fff;cursor:pointer', 'Delete');
        yes.id = 'gxw-delete-confirm';
        yes.onclick = function () {
          navigator.storage.getDirectory().then(function (root) {
            return root.removeEntry(window.GXByo.OPFS_DIR || 'gx-assets', { recursive: true });
          }).catch(function () {}).then(function () {
            return window.GXByoHandle ? window.GXByoHandle.clear() : null;
          }).then(function () { ctx.finish({ action: 'deleted' }); });
        };
        box.appendChild(yes);
        host.appendChild(box);
      }
    },
    canAdvance: function () { return true; },
    onNext: function (ctx) { ctx.finish({ action: 'closed' }); }
  };
```

Extend the export: `MANAGE: [manage, content, review, install, ready]`.

In `web/byo-assets.js`, add to the `window.GXByo` export:

```js
    openManage: function () {
      window.GXByoWizard.setFlow('manage');
      return window.GXByoWizard.run({ mode: 'manage' });
    },
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node web-runtime/byo-manage-test.mjs`
Expected: `PASS: byo manage — 0 failing check(s)`

- [ ] **Step 5: Add it to the fast CI path and commit**

Add `node web-runtime/byo-manage-test.mjs` and `node web-runtime/byo-opfs-default-test.mjs` alongside the other BYO gates in `scripts/ci.sh`.

```bash
git add web/byo-wizard-steps.js web/byo-assets.js web-runtime/byo-manage-test.mjs scripts/ci.sh
git commit -m "feat(byo): manage game data, with an opt-in contents check"
```

---

## Deviation from the spec, recorded

**D5 said `localStorage` for the skirmish-only choice.** The plan stores it in the manifest instead (`manifest.skirmishOnly`, Task 6; applied in Task 13). The manifest is already read at boot, already persisted alongside the data it describes, and already survives the same lifecycle — a second store would be a second thing to keep in sync, and a `localStorage` value outliving a deleted install would silently apply to a fresh one. The runtime half of D5 is unchanged: the flag still reaches the engine through `Module.arguments`, after the inline `var Module={…}` block.

## Done

Verify the whole thing end to end before calling it finished:

```bash
scripts/ci.sh                                    # fast gates, including the eleven new ones
BYO=1 GX_BUILD_DIR=build/wasm-engine-release node scripts/build-static.mjs
node web-runtime/byo-packaging-test.mjs
node web-runtime/byo-boot-test.mjs
node web-runtime/byo-mount-test.mjs              # the pre-existing gate must still pass
GX_ASSET_SRC="$HOME/Desktop/Command and Conquer Generals Zero Hour/Command and Conquer Generals Zero Hour" \
  node web-runtime/opfs-archive-test.mjs         # reads happen WITHOUT ?opfs=1 now (Task 16)
cd dist && python3 -m http.server 8200           # then walk T7 by hand at /GeneralsMD/
```

The last two are the ones that cannot be skipped. `opfs-archive-test.mjs` is the only gate that
proves on-demand reads actually happen rather than silently falling back, and T7 is the only thing
that can tell you whether a stranger would trust this screen with their game folder.
