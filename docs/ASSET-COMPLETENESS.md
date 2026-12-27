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
| Movies + English/Movies | 41 `.bik` | **no** | optional (`MOVIES=1`) | optional, "Videos" in the wizard, *added 2026-12-27* |

Everything else in a retail install is either inside an archive or is not game content:
`Core/` (DLLs), `MSS/` (Miles audio drivers), `Manuals/` (PDFs), `RedistInstallers/` (installers),
and the root `.exe` / `.dll` / `.ico` / `.doc` files.

The movies are a separate choice because of their size: ~282 MB, off by default ([VIDEO.md](VIDEO.md)).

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

## The movies, and one deliberate exclusion

**The movies (`Data/Movies`, `Data/English/Movies`: 41 `.bik`, ~282 MB).** Optional since 2026-12-27, as the
`movies` group in `web/byo-groups.js`. **Do not add them to `LOOSE_DATA_DIRS`**: that list is copied on every
run, repairs included, which is right for the ~700 KB of Cursors/WaterPlane/Scripts and wrong for 282 MB.

**The root `.ico` files.** `Generals.ico` (4 MB) and `GeneralsZH.ico` (410 KB) are *not* read by the
engine: the cursor loader only ever builds `Data/Cursors/*.ani` paths
(`SDL3Mouse.cpp:590-592`), and on wasm falls back to a system cursor when that fails. Nothing opens a
root `.ico`. They are still **useful** though: the page favicon now ships the GPL-3.0 engine icon (`engine/GeneralsX/GeneralsMD/Code/Main/Generals.ico`), which comes from EA's own open-source release rather than from anyone's retail install — see OPEN-ITEMS §0f and `BY-07`.

## Keeping it true

- `byo-ingest-test.mjs` asserts Cursors and WaterPlane arrive, and movies only when they were
  chosen. Sabotage-verified for the first two (drop either directory from the import list and it fails).
- `pack-assets.sh` warns loudly per directory when one is absent from the source install.
- **When adding a loose directory, add it to BOTH paths and to the table above.** They have drifted
  twice now.
