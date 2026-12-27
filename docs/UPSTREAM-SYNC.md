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

Repeat the `install` line after changing the script.

```bash
systemctl --user start gx-upstream-sync.service        # run now
journalctl --user -u gx-upstream-sync.service -n 50    # last result
DRY_RUN=1 scripts/sync-upstream.sh                     # show what it would do
systemctl --user disable --now gx-upstream-sync.timer  # stop it
```
