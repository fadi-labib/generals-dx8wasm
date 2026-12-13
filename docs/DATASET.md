<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Gameplay dataset, R1: headless AI-vs-AI replays and full-information state

R1 is the first step of the opt-in gameplay dataset (docs/OPEN-ITEMS.md §0p). It needs no
players, no network and no accounts, and it runs on one machine with a GPU. It does three things:

1. **Generator** (`web-runtime/dataset/generate-replays.mjs`) plays N skirmishes between two
   built-in AIs in headless Chrome. It varies the map, factions, AI difficulty and game seed, and
   saves each replay with a sidecar JSON.
2. **Extractor** (`web-runtime/dataset/replay-to-states.mjs`) plays a replay back and writes the
   full game state every K logic frames as NDJSON. "Full" means all objects of every player, so it
   is not limited by fog of war.
3. **Checker** (`web-runtime/dataset/check-dataset.mjs`) shows that a generated match and its
   state file hold together. It is gated by `web-runtime/dataset-r1-test.mjs` (CI_HEAVY) and
   `web-runtime/dataset-check-test.mjs` (fast).

Outputs go to `build/dataset/` by default, which is gitignored. Replays and state files are derived
from copyrighted game data, so **never commit them** and never upload them anywhere.

## How to run

Both scripts need the Release engine (`build/wasm-engine-release`) and a real GPU (`CAPGPU=1`).

Build the engine:

```bash
cd generals-dx8wasm
BUILD_TYPE=Release bash scripts/build-engine.sh z_generals
```

Generate 5 matches (random map, factions and difficulty, 20 game-minutes cap):

```bash
CAPGPU=1 N=5 node web-runtime/dataset/generate-replays.mjs
```

Pin the plan instead:

```bash
CAPGPU=1 N=1 MAPS='Maps\Tournament Desert.map' FACTIONS=FactionAmerica,FactionGLA DIFFS=hard MAX_FRAMES=54000 OUT=build/dataset/mine node web-runtime/dataset/generate-replays.mjs
```

Extract the state of one replay (writes `<id>.states.ndjson` and `<id>.extract.json` beside it):

```bash
CAPGPU=1 node web-runtime/dataset/replay-to-states.mjs build/dataset/replays/m0001-0000.rep
```

Check every extracted match in a directory and print sizes per game-hour:

```bash
node web-runtime/dataset/check-dataset.mjs build/dataset/replays
```

Run the gate (one 2-minute match end to end, plus sabotage):

```bash
CAPGPU=1 node web-runtime/dataset-r1-test.mjs
```

Generator environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `N` | 1 | matches to generate |
| `OUT` | `build/dataset/replays` | output directory |
| `GEN_SEED` | 1 | seed of the match plan (same seed, same plan) |
| `MAX_FRAMES` | 36000 | end the match here if nobody has won (30 frames = 1 game second) |
| `MAPS` | 5 two-player maps | `;`-separated, in `Maps\Name.map` form |
| `FACTIONS` | the 12 Zero Hour factions | `,`-separated template names |
| `DIFFS` | `easy,medium,hard` | `,`-separated |
| `PORT` | 8230 | local game server port |
| `MATCH_TIMEOUT_MS` | from `MAX_FRAMES` | wall-clock limit per match |

Extractor: `EVERY` (default 30, the interval K in logic frames), `PORT` (8231), and `FORCE=1`. The
extractor refuses to play a replay whose sidecar names a different wasm build unless `FORCE=1` is
set.

## How the all-AI match works

The engine changes sit on engine branch `feat/dataset-r1`, behind command-line flags. Without these
flags the engine behaves exactly as before:

| Flag | Effect |
|---|---|
| `-aivsai` | With `-file <map>`: slot 0 becomes a computer player too, so both slots are AISkirmishPlayer and the local player is an observer. Logic runs once per render (no 30 fps cap), and the replay camera is not recorded. |
| `-factions A,B` | Player templates for slots 0 and 1 (default USA and China). |
| `-aidiffs a,b` | `easy`, `medium` or `hard` per slot. |
| `-gameseed N` | Game seed (default 1, as before). |
| `-maxframes N` | End the match at logic frame N if nobody has won. |
| `-statedump K` | During replay playback, write the state every K frames to `/tmp/gxdataset/states.ndjson` (MEMFS), fast-forwarded. |

The engine (`GameLogic/DatasetDump.cpp`) decides when a match ends. It checks every rendered frame.
The match ends when only one playable AI side is not defeated (reason `defeat`), or when
`-maxframes` is reached (reason `maxframes`). It then calls `exitGame()`, which writes
`MSG_CLEAR_GAME_DATA` and closes the replay. The map's Civilian player is an AISkirmishPlayer too,
so it is excluded; counting it meant a defeat was never noticed.

The generator waits for the engine's `[DATASET] dataset.match_end` console line. It then waits until
the replay header has a non-zero frame count, which only `stopRecording()` writes, and reads the
file out of the page.

Speed: about 250 logic frames per second on the dev GPU, roughly 8x real time. An 18-minute match
took 92 s to generate, including boot.

### Why the replay holds almost no commands

The built-in AI acts inside the simulation; it does not issue GameMessages. An AI-vs-AI replay
therefore contains only these records:

- `MSG_ENABLE_RETALIATION_MODE` at frame 0;
- `MSG_LOGIC_CRC` from the observer every 600 frames;
- `MSG_CLEAR_GAME_DATA` at the end.

The replay is a few hundred bytes to a few KB. All the behaviour comes from re-simulating it with
the same seed, so **actions for imitation learning must be derived from consecutive states** (new
objects, deaths, moves, money spent); they are not in the command list. Player replays will hold
real commands.

`-aivsai` records the local slot as -1 (observer). The CRC comparator only checks CRCs from the
recorded local slot, so this is what makes playback compare the observer's CRCs at all.

## Formats

### Sidecar `<id>.json`

`schema`, `id`, `generator`, `created`, and these fields:

- `build`: git rev and dirty flag for the game, engine and dx8wasm repos, the build dir, and
  `wasm_sha256`.
- `map`, `slots[{slot, faction, ai_difficulty}]`, `seed`, `max_frames`.
- `end{reason, frame, winner_player_index}`, where the winner is -1 unless the reason is `defeat`.
- `frame_count` (from the replay header), `replay_commands`, `wall_ms`, `replay_bytes`,
  `replay_sha256`.
- `replay_game_options` (raw string plus parsed map, seed and slots), `telemetry_records`.

### State file `<id>.states.ndjson`

The first line is the header. Every following line is one state record.

```json
{"type":"header","schema":1,"every":30,"map":"Maps/tournament desert/tournament desert.map",
 "players":[{"index":2,"side":"America","template":"FactionAmerica","playable":true,"ai":true}, ...]}
```

The header lists all players, including neutral (0), Civilian (1) and Observer (4).

```json
{"type":"state","frame":17970,"final":false,
 "players":[{"index":2,"money":875,"power":[50,39],"defeated":false,
             "score":[88,48,69,25,2,1,39800,49500]}, ...],
 "objects":[[3060,"DeadPaladinHulk",2,"O",1135.0,1494.1,1.54,0,0,0,0], ...],
 "ncmds":0,"cmds":[]}
```

Fields:

- `frame`: the logic frame. Records are at K, 2K, 3K, and so on. The last record has
  `"final":true` and `frame` = replay frame count + 1, which is where playback ends.
- `players`: playable sides only.
  - `power` is `[production, consumption]`.
  - `score` is `[unitsBuilt, unitsLost, unitsDestroyed, buildingsBuilt, buildingsLost,
    buildingsDestroyed, moneyEarned, moneySpent]`.
- `objects`: one array per object: `[id, template, ownerPlayerIndex, kind, x, y, orientation, hp,
  maxHp, veterancy, underConstruction]`.
  - `kind` is `S` structure, `A` aircraft, `I` infantry, `V` vehicle or `O` other. "Other" includes
    hulks and debris, which have `maxHp` 0.
  - Kept: everything owned by a playable side, plus neutral structures, tech buildings and supply
    sources.
  - Dropped: projectiles, shrubbery and inert objects.
- `cmds`: replay commands executed in this record's interval, previous record's frame <= f < this
  record's frame, as fed by the Recorder during playback: `{frame, t, type, player, args}`.
  `ncmds` is the count.

### Extract summary `<id>.extract.json`

The engine's verdict:

- `dump{records, cmds, frame, bytes, compared, mismatch}`;
- `crc_compared` (engine count), `crc_mismatch_engine`, `crc_mismatches`;
- telemetry health (`tel_seq_gaps`, `tel_dropped`, `tel_malformed`), `states_bytes`,
  `states_sha256`, `wall_ms`, and the build stamp.

## What the checker proves

`checkMatch()` passes only if all of these hold:

- **The replay closed.** It parses without a partial record, its header frame count is above 0, and
  it ends with `MSG_CLEAR_GAME_DATA` at that frame.
- **The match was all-AI.** The seed in the replay matches the requested one, there are 2 computer
  slots, and there is no human slot.
- **Playback did not diverge.** It saw 0 CRC mismatches, both from telemetry and from the engine's
  `sawCRCMismatch()`, and the comparator demonstrably ran (`crc_compared >= 2`).
- **Coverage is contiguous.** Records step by exactly K from K, and the final record is at the
  replay's last frame + 1.
- **Both sides change.** Each playable AI is present in every record, and its entity count, money
  and snapshots change over time.
- **Commands match the replay.** They are the same one-for-one by frame, type, player and argument
  count, each lies in its interval, and the totals agree with the replay.
- **The outcome agrees.** The players standing in the final state match the end the generator saw
  live: the winner for `defeat`, both sides for `maxframes`.

`sabotageCases()` builds 9 broken copies of a passing match, one per check family. The tests
require every copy to be rejected. The gate also corrupts every CRC in a real replay, plays it, and
requires the engine to report the mismatch.

## Measured sizes

Measured on the dev machine. The sample is 5 matches from `GEN_SEED=13 N=5` (default 20-minute cap,
K=30), plus one longer match. "/h" means per hour of game time.

| Match | Game time | Replay | State raw | State gzip -6 |
|---|---|---|---|---|
| Tournament Island, Laser Gen vs USA, easy/easy, cap | 20.0 min | 1442 B | 5.7 MB (16.3 MB/h) | 150 KB |
| Alpine Assault, Laser Gen vs Tank Gen, hard/medium, defeat | 17.2 min | 1289 B | 10.0 MB (33.3 MB/h) | 449 KB |
| Tournament Desert, China vs Tank Gen, medium/medium, defeat | 11.5 min | 969 B | 4.6 MB (22.8 MB/h) | 185 KB |
| Alpine Assault, Infantry Gen vs Superweapon Gen, medium/medium, cap | 20.0 min | 1440 B | 9.7 MB (27.7 MB/h) | 287 KB |
| Bitter Winter, Laser Gen vs China, easy/easy, cap | 20.0 min | 1439 B | 8.8 MB (25.3 MB/h) | 191 KB |
| **Sample total** | **88.7 min** | **6.6 KB (4.4 KB/h)** | **38.8 MB (26.2 MB/h)** | **1.26 MB (0.85 MB/h)** |
| Tournament Desert, USA vs GLA, hard/hard, defeat | 18.0 min | 1329 B | 13.1 MB (41.9 MB/h) | |

The state size grows with army size and with K: halving K doubles it. The JSON is very repetitive,
so gzip shrinks it about 30 times and `zstd -19` about 50 times (0.52 MB/h). Replays are
negligible. Time per sample match: 53-82 s to generate and 28-53 s to extract, so the 88.7
game-minutes took about 10 minutes of wall time.

## Limits

- **A replay plays back only on the build that recorded it.** The simulation must be bit-identical,
  so any engine or data change can desync old replays. The sidecar records the wasm SHA-256, and
  the extractor refuses a mismatch. To re-extract an old replay, rebuild the engine at the
  sidecar's revision. Keep the replay and its states together, since the states are what survives a
  build change. The hash check is stricter than it needs to be: a rebuild whose only change was a source comment
  produced a different wasm hash, yet with `FORCE=1` it extracted a byte-identical state file. It
  cannot tell harmless changes from real ones, so it refuses both.
- **AI-vs-AI data only teaches imitation of the built-in AI.** The skirmish AI is scripted and
  predictable, and a model trained on it learns that script, including its weaknesses. Human play
  (later dataset steps) is needed for anything else.
- **Actions are not recorded as commands** (see above); derive them from state deltas.
- **The state is partial in other ways.** It has no production queues, upgrades, sciences, supply
  amounts left in docks, unit targets or orders, and no shroud or fog maps.
- **Telemetry is unreliable at fast-forward speed.** The telemetry ring (1024 records, flushed once
  per second) saturates, and its own drop report is dropped with it. The run then shows no
  `tel.dropped` and a contiguous `seq`, yet records are missing: a run showed
  `replay.crc_compared=2` while the engine had compared 5. The verdict therefore comes from the
  engine's `[DATASET] dataset.dump_done ... compared=N mismatch=M` console line, written directly
  via `MAIN_THREAD_EM_ASM`. Do not trust telemetry counters from a `-statedump` run.
- **A CRC mismatch pauses the game.** The extractor stops at the first mismatch, and that match's
  states are not written.
- **One match per page load.** Matches are run one after another; parallel matches on different
  ports were not measured.

## Local archive

R5: once a month a job on the maintainer's own Linux PC downloads the previous month's objects from
Cloudflare R2 (bucket `gx-gameplay-dataset`), checks them, and only then deletes exactly those
objects from R2. R2 is a collection buffer; the archive is the permanent copy. The job only makes
outbound HTTPS connections. Script: `scripts/dataset-pull.sh`. Test: `web-runtime/dataset-pull-test.mjs`
(runs against a local rclone remote, skips if rclone is missing).

### One-time setup

1. In the Cloudflare dashboard: R2, Manage API tokens, create a token with **Object Read & Write**
   permission, scoped to the bucket `gx-gameplay-dataset` only. Note the Access Key ID, Secret
   Access Key, and your account ID. (Object Read & Write covers list, get and delete.)
2. Install rclone (https://rclone.org/install/) and add the remote. The token goes only into your
   rclone config (`~/.config/rclone/rclone.conf`), never into the repo:

```bash
rclone config create gxr2 s3 \
  provider=Cloudflare \
  access_key_id=YOUR_ACCESS_KEY_ID \
  secret_access_key=YOUR_SECRET_ACCESS_KEY \
  endpoint=https://YOUR_ACCOUNT_ID.r2.cloudflarestorage.com \
  acl=private no_check_bucket=true
chmod 600 ~/.config/rclone/rclone.conf
rclone lsd gxr2:            # may be denied for a bucket-scoped token; this one should work:
rclone lsf gxr2:gx-gameplay-dataset/v1/ | head
```

3. Try it without changing anything (the archive root has no default and must be outside the repo):

```bash
export GX_ARCHIVE_ROOT="$HOME/gx-dataset-archive"
bash scripts/dataset-pull.sh --dry-run                 # previous calendar month
bash scripts/dataset-pull.sh --dry-run --month 2026-11
```

4. Real run (pull, verify, delete from R2, write manifest):

```bash
bash scripts/dataset-pull.sh                           # previous month
bash scripts/dataset-pull.sh --month 2026-11           # a specific month
```

### What it does

- Lists `v1/replays/<yyyy>/<mm>/` and `v1/snapshots/<yyyy>/<mm>/` for the month and nothing else.
- Copies exactly the listed objects into `$GX_ARCHIVE_ROOT/v1/...` (same layout as the bucket).
- Verifies: object count, total bytes, per-object size, then `rclone check` (hashes where both
  sides support them). Any mismatch exits 4 and **deletes nothing**.
- Deletes exactly the verified keys from R2 (a key outside the month's prefixes aborts the run).
- Writes `$GX_ARCHIVE_ROOT/manifests/<yyyy-mm>.json`: counts and bytes per kind and extension,
  sessions, matches, builds, status, failures. It is built from the local files, so late arrivals
  for a month are added on a re-run. Log: `$GX_ARCHIVE_ROOT/logs/dataset-pull-<yyyy-mm>.log`.
- Safe to re-run: with nothing left on R2 for the month it does nothing. The current month is refused.

Exit codes: 0 ok, 2 usage/config, 3 list or pull failed, 4 verify failed (nothing deleted), 5 delete
failed (data is safe locally; re-run), 6 manifest failed, 7 another run holds the lock.
Env: `GX_ARCHIVE_ROOT`, `GX_RCLONE_REMOTE` (default `gxr2`), `GX_BUCKET` (default
`gx-gameplay-dataset`), `GX_LOG`.

### Monthly timer (systemd user units)

Runs on the 2nd of each month at 03:30 plus a random delay of up to 3 hours, and at next login or
boot if the PC was off (`Persistent=true`). Run from the repo root:

```bash
mkdir -p ~/.local/bin ~/.config/systemd/user
install -m 755 scripts/dataset-pull.sh ~/.local/bin/gx-dataset-pull
install -m 644 scripts/systemd/gx-dataset-pull.service scripts/systemd/gx-dataset-pull.timer ~/.config/systemd/user/
printf 'GX_ARCHIVE_ROOT=%s\n' "$HOME/gx-dataset-archive" > ~/.config/gx-dataset-pull.env
systemctl --user daemon-reload
systemctl --user enable --now gx-dataset-pull.timer
systemctl --user list-timers gx-dataset-pull.timer
```

The installed script is a copy: re-run the `install` line after updating the repo. Check and test:

```bash
systemctl --user start gx-dataset-pull.service      # run now (previous month)
journalctl --user -u gx-dataset-pull.service -n 50
loginctl enable-linger "$USER"                       # optional: run even when not logged in
```

The archive root must not be inside the repo (the script refuses). Back it up like any other data:
once a month is deleted from R2, the archive holds the only copy.
