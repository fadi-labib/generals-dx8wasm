<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# What the game needs that is NOT inside a `.big` archive

**The complete list, audited 2026-08-07.** Both asset paths — the packed bundle and the BYO import —
have shipped missing something from it, in opposite directions, because each was written separately
and nothing ever compared them.

| `Data/` | files | in an archive? | packed (`pack-assets.sh`) | BYO (`byo-assets.js`) |
|---|---|---|---|---|
| **Cursors** | 52 `.ani` | **no** | ✅ separate `cursors.data` bundle | ✅ *added 2026-08-06* |
| **WaterPlane** | 32 `.tga` | **no** | ✅ *added 2026-08-07* | ✅ *added 2026-08-06* |
| **Scripts** | 2 `.scb` + `Scripts.ini` | **no** | ✅ whole directory | ✅ whole directory |
| Movies + English/Movies | 41 `.bik` | **no** | optional (`MOVIES=1`) | **skipped on purpose** |

Everything else in a retail install is either inside an archive or is not game content:
`Core/` (DLLs), `MSS/` (Miles audio drivers), `Manuals/` (PDFs), `RedistInstallers/` (installers),
and the root `.exe` / `.dll` / `.ico` / `.doc` files.

`Data/Movies` and `Data/English/Movies` are excluded from BYO deliberately: ~282 MB of Bink video
feeding a path that does not reach the player at all
([RESULTS-2026-08-06-byo-wizard-and-findings.md](archive/RESULTS-2026-08-06-byo-wizard-and-findings.md) §2b).
Since 2026-12-26 they are known to play (VIDEO.md); the import option is still to be built.

## How this was audited, so it can be redone

Not by reading code — both paths *looked* right. By indexing every archive and checking each loose
file against it:

```bash
ZH='…/Command and Conquer Generals Zero Hour'
: > /tmp/archive-names.txt
for a in "$ZH"/*.big "$ZH"/ZH_Generals/*.big; do
  python3 scripts/bigtool.py list -v "$a" | awk '{ $1=""; sub(/^ /,""); print tolower($0) }' \
    >> /tmp/archive-names.txt
done
sort -u -o /tmp/archive-names.txt /tmp/archive-names.txt      # 25375 entries

# then, for each loose file under Data/, ask whether the archives already carry it
find "$ZH/Data" -type f -printf '%P\n' | while read -r f; do
  key=$(echo "data\\$f" | tr '/' '\\' | tr 'A-Z' 'a-z')
  grep -qxF "$key" /tmp/archive-names.txt || echo "DISK ONLY: $f"
done
```

**All 127 loose files under `Data/` are disk-only. Zero are duplicated in an archive.** So the rule
is simple and worth stating plainly: *anything loose under `Data/` must be imported, or it is gone.*

## Why no test could have caught either gap

Both absences **render wrong rather than failing**:

- Missing cursors → engine `f0f249d7d` falls back to plain system arrows and carries on.
- Missing water textures → water renders untextured and carries on.

Every gate asks whether the thing booted, and it did. This is the project's characteristic failure
(`BY-02`, and see [HARNESS-TRAPS.md](HARNESS-TRAPS.md)): a check that confirms a state that is real
while saying nothing about the state that matters. The cursors were found by a **player looking at
the screen** — *"the pointer shapes are not matching the original"* — and the water was found only
because that prompted this audit.

## Two deliberate exclusions, and why

**Cinematics (`Data/Movies`, `Data/English/Movies` — 41 `.bik`, ~282 MB).** Not an oversight and not
my call: it is the shipped design decision. The wizard's cinematics group and its "Everything" preset
were **cut before they were built**, because on 2026-08-06 cinematics did not reach the player at all
([RESULTS-2026-08-06-byo-wizard-and-findings.md](archive/RESULTS-2026-08-06-byo-wizard-and-findings.md) §2b —
real-GPU captures at seven times from 7 s to 30 s all show the shell menu). The design treats that as
a gate rather than a caveat: the point of showing the player a size number is that they can trust it,
and *"2.65 GB, but 589 MB of it might not do anything"* spends that trust. `pack-assets.sh` keeps
`MOVIES=1` for whoever debugs the cinematics path.

**Unpark when cinematics play.** The exact recipe is written down —
[`OPEN-ITEMS.md`](OPEN-ITEMS.md) → *"Cinematics: they play, but the import does not offer them"* → *"Turning the movies back
on once it plays"*. Two things there are worth knowing before touching this:

- **Players will not need to re-import everything.** Manage → "Change what is installed" exists, and
  `ingest()` already merges into an existing manifest rather than replacing it (the repair path uses
  exactly that). Cinematics can be added later as an additive step.
- **Do NOT just add the movie directories to `LOOSE_DATA_DIRS`.** That list is copied
  *unconditionally, on every run including every repair* — fine for the ~700 KB of
  Cursors/WaterPlane/Scripts, catastrophic for 282 MB of video. Movies must be a **selectable
  group**, which needs `GROUPS` to grow a `loose:` field since groups currently name `.big` archives
  only. It looks like a one-line change and is not.

**The root `.ico` files.** `Generals.ico` (4 MB) and `GeneralsZH.ico` (410 KB) are *not* read by the
engine: the cursor loader only ever builds `Data/Cursors/*.ani` paths
(`SDL3Mouse.cpp:590-592`), and on wasm falls back to a system cursor when that fails. Nothing opens a
root `.ico`. They are still **useful** though: the page favicon now ships the GPL-3.0 engine icon (`engine/GeneralsX/GeneralsMD/Code/Main/Generals.ico`), which comes from EA's own open-source release rather than from anyone's retail install — see OPEN-ITEMS §0f and `BY-07`.

## Keeping it true

- `byo-ingest-test.mjs` asserts Cursors and WaterPlane arrive and Movies does not, and is
  sabotage-verified (drop either directory from the import list and it fails).
- `pack-assets.sh` warns loudly per directory when one is absent from the source install.
- **When adding a loose directory, add it to BOTH paths and to the table above.** They have drifted
  twice now.
