# Staying in sync with upstream

The engine fork ([fadi-labib/GeneralsX](https://github.com/fadi-labib/GeneralsX), branch `wasm-build`) follows
[fbraz3/GeneralsX](https://github.com/fbraz3/GeneralsX) `main`. Two rules:

1. **Take everything.** No upstream commit is skipped. If we cannot use one in the browser, that is written down.
2. **Keep our own diff small.** Upstream's version wins a conflict, unless ours measures better: then ours is offered
   to upstream. We re-add only what the web build needs. Our code
   goes into our own files where possible, and a fix that helps everyone goes to upstream as a pull request, after
   which our copy is dropped at the next sync.

## The daily job

`scripts/sync-upstream.sh` runs once a day from a systemd user timer:

| Situation | What it does |
|---|---|
| Nothing new | Nothing |
| New commits, no conflicts | Merges them on `sync/upstream`, opens or updates one pull request |
| Upstream changed `.github` | Pushes nothing; the issue lists the files. Read them, then run the job once with `GX_SYNC_WORKFLOWS_OK=<commit>` (GitHub runs a pushed workflow at once, with access to our repository) |
| Conflicts | Pushes nothing; opens or updates one issue with the conflicting files and the waiting commits |

It never merges into `wasm-build`, never picks a side in a conflict, and never builds or runs the new code: nobody has
read it yet, and the job runs with the owner's logins. A clean merge can still break the build or change how the game
plays, so before merging the pull request read it, build it and run the full suite and the replay checks with it. To
build another engine checkout: `GX_ENGINE_DIR=... GX_ENGINE_BUILD_DIR=... BUILD_TYPE=Release scripts/build-engine.sh z_generals`. Use a merge
commit, never a squash: a squash loses the link to upstream's history and every commit would come back as new.

Install (once):

```bash
install -m 755 scripts/sync-upstream.sh ~/.local/bin/gx-upstream-sync
cp scripts/systemd/gx-upstream-sync.* ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now gx-upstream-sync.timer
```

Repeat the `install` line after changing the script. A failed run is tried again every 15 minutes, because right after a
restart the password store is still locked and the GitHub login fails.

```bash
systemctl --user start gx-upstream-sync.service        # run now
journalctl --user -u gx-upstream-sync.service -n 50    # last result
DRY_RUN=1 scripts/sync-upstream.sh                     # show what it would do
systemctl --user disable --now gx-upstream-sync.timer  # stop it
```

## What upstream has and the web build does not use

Everything below is in our tree, unchanged. Checked with the sync of 2026-12-30 (upstream `fec38713c`); go through the
list again at each larger sync.

| Upstream | What we do instead | Why |
|---|---|---|
| Browser runtime with one thread (`cmake/emscripten.cmake`, 2 GiB heap) | Our own page and threads (`cmake/dx8wasm.cmake`) | The page needs the game on its own thread for saves, imports and multiplayer |
| WebGPU and WebGL2 graphics drivers, GPU instancing, native anti-aliasing | Our dx8wasm driver, `Core/GeneralsX/Drivers/Graphics/DX8Wasm` | dx8wasm is this project's renderer. Not compared for speed yet |
| Bloom, HDR, FXAA, dynamic resolution scaling (all off by default) | Nothing: switched on, the picture stays the same | They need pixel shaders and `GetRenderTarget`, which dx8wasm does not have |
| MiniAudio | OpenAL | MiniAudio repeats old sound when the page is briefly busy. Measured below |
| SDL3_image, splash screen, extra fonts, ICU | Page loader and the player's own files | Smaller download |
| Online play and update checker | Direct browser-to-browser matches | They need servers and sockets a page does not have |
| Maverick opens supply centers fast, anywhere on the map | `MavExpandPace`, `MavExpandSide` | Ours wins more: 64 against 44 of 200 ([`DATASET.md`](DATASET.md)) |

## Measured: ours or theirs

- **Path search list** (2026-12-27): ours (one list per cost) against upstream's heap, same engine, 24 pairs of identical
  matches: 0.1% difference. We keep upstream's.
- **Maverick's supply center pace and regroup orders** (2026-12-27): ours win more matches ([`DATASET.md`](DATASET.md)). We
  keep ours; to be offered to upstream.
- **MiniAudio against OpenAL** (2026-12-28), Release builds, same match, 5 interleaved pairs on a busy PC. We keep OpenAL.

  | | OpenAL | MiniAudio |
  |---|---|---|
  | Engine time for sound, per frame | 2.24 ms | 0.08 ms |
  | CPU of the whole browser, in cores | 0.94 | 0.80 |
  | Frame rate | 51 fps | 54 fps, within the noise |
  | Download size, compressed | 3.35 MB | 3.47 MB |
  | One minute of a match, 2 runs | one 20 ms gap; none | 6 and 3 repeats of old sound, up to 256 ms in total |
  | Page blocked for 100 ms, 19 times | 3 gaps | 17 repeats |

  MiniAudio reaches the browser through SDL3, which mixes on the page's main thread. Each time the page is busy for about
  100 ms, the last piece of sound is heard again. Worth another look if SDL3 gets an AudioWorklet output. Its own web output
  does not start from the engine's thread, and it needed fixes for panning, pitch, falloff, endless loops and late movie sound.
- **To compare next:** `MavSupplySkip`, and square roots in hardware
  instead of software.
