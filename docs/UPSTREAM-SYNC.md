# Staying in sync with upstream

The engine fork ([fadi-labib/GeneralsX](https://github.com/fadi-labib/GeneralsX), branch `wasm-build`) follows
[fbraz3/GeneralsX](https://github.com/fbraz3/GeneralsX) `main`. Two rules:

1. **Take everything.** No upstream commit is skipped. If we cannot use one in the browser, that is written down.
2. **Keep our own diff small.** Upstream's version wins a conflict; we re-add only what the web build needs. Our code
   goes into our own files where possible, and a fix that helps everyone goes to upstream as a pull request, after
   which our copy is dropped at the next sync.

## The daily job

`scripts/sync-upstream.sh` runs once a day from a systemd user timer:

| Situation | What it does |
|---|---|
| Nothing new | Nothing |
| New commits, no conflicts | Merges them on `sync/upstream`, builds the engine, opens or updates one pull request |
| Conflicts | Pushes nothing; opens or updates one issue with the conflicting files and the waiting commits |

It never merges into `wasm-build` and never picks a side in a conflict. A clean merge that builds can still change how
the game plays, so before merging the pull request run the full suite and the replay checks with that engine. Use a merge
commit, never a squash: a squash loses the link to upstream's history and every commit would come back as new.

Install (once):

```bash
cat > ~/.config/gx-upstream-sync.env <<EOF
GX_WEB_REPO=$PWD
GX_SYNC_BUILD='cd "\$GX_WEB_REPO" && grep -q GX_ENGINE_BUILD_DIR scripts/build-engine.sh && GX_ENGINE_DIR="\$HOME/.local/share/gx-upstream-sync/src" GX_ENGINE_BUILD_DIR="\$HOME/.local/share/gx-upstream-sync/build" BUILD_TYPE=Release CMAKE_BUILD_PARALLEL_LEVEL=8 scripts/build-engine.sh z_generals'
EOF
install -m 755 scripts/sync-upstream.sh ~/.local/bin/gx-upstream-sync
cp scripts/systemd/gx-upstream-sync.* ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now gx-upstream-sync.timer
```

The `grep` keeps the build out of this checkout's own build folders if an older branch is checked out.
Repeat the `install` line after changing the script.

```bash
systemctl --user start gx-upstream-sync.service        # run now
journalctl --user -u gx-upstream-sync.service -n 50    # last result
DRY_RUN=1 scripts/sync-upstream.sh                     # show what it would do
systemctl --user disable --now gx-upstream-sync.timer  # stop it
```
