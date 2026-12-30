<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Gameplay dataset: headless AI-vs-AI replays and full-information state

R1 is the first step of the gameplay dataset (docs/OPEN-ITEMS.md §0p). It needs no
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

Outputs go to `build/dataset/` by default, which is gitignored. **Never commit them.** State files
contain values derived from copyrighted game data and are not published. Replays that players send
are a separate flow with their own rules: see [Field collection](#field-collection).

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

Run the gate (one 4-minute match end to end, the `-keephulks` re-extraction, plus sabotage):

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

Extractor: `EVERY` (default 30, the interval K in logic frames), `FOG_EVERY` (default 300, passed
as `-fogevery`), `KEEP_HULKS=1` (passes `-keephulks`), `PORT` (8231), and `FORCE=1`. The extractor
refuses to play a replay recorded by a build whose simulation may differ (see "Which build can play a replay back") unless
`FORCE=1` is set; with `FORCE=1` it logs why it would have refused.

## How the all-AI match works

The engine changes sit on engine branches `feat/dataset-r1` and `feat/dataset-state-r7` (schema 2),
behind command-line flags. Without these
flags the engine behaves exactly as before:

| Flag | Effect |
|---|---|
| `-aivsai` | With `-file <map>`: slot 0 becomes a computer player too, so both slots are AISkirmishPlayer and the local player is an observer. Logic runs once per render (no 30 fps cap), and the replay camera is not recorded. |
| `-factions A,B` | Player templates for slots 0 and 1 (default USA and China). |
| `-aidiffs a,b` | `easy`, `medium`, `hard` or `maverick` per slot. |
| `-aitune S:Key=Value,...` | Override AI pacing values for slot S (0 or 1) only. See "Tuning the AI". |
| `-ailog` | Write the AI's decisions to `/tmp/gxdataset/decisions.ndjson`. |
| `-logicbatch N` | Run N logic frames per drawn frame. The generator uses 30 (`LOGIC_BATCH`). |
| `-preloadsides` | On the loading screen, load the models of the factions in the match. Not limited to `-aivsai`. See "Stalls". |
| `-gameseed N` | Game seed (default 1, as before). |
| `-maxframes N` | End the match at logic frame N if nobody has won. |
| `-statedump K` | During replay playback, write the state every K frames to `/tmp/gxdataset/states.ndjson` (MEMFS), fast-forwarded. |
| `-fogevery N` | With `-statedump`: write the fog-of-war grids every N frames (default 300; 0 = never). The final record always has them. |
| `-keephulks` | With `-statedump`: keep the non-gameplay objects the dump normally drops (see "Dropped objects"). |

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

### Match summary and decision log

Before `dataset.match_end` the engine prints one `dataset.player` line per AI (money, units, structures,
built, lost, killed, earned, spent) and one `dataset.speed` line (logic time per frame: mean, percentiles,
the slowest frame and how many objects were alive). They land in the sidecar as `summary`.

With `-ailog` (`AI_LOG=1`) the engine also writes one line per AI decision:
`{"frame":2791,"slot":0,"text":"pick team ... from ..."}`. The texts are the messages the skirmish AI has
always sent to EA's script debugger, plus `pick team X from <candidates>` and `build structure X`. `slot` is
the AI that was updated last, so a map script's own message can carry the wrong slot.

### Stalls

`dataset.slowest` lists the ten slowest logic frames, and `dataset.slow` names the steps of an operation that took
over 10 ms (AI building placement and Maverick's economy routine are instrumented). Both are in the sidecar summary.

Measured 2026-12-26, Release build, Tournament Desert, 6000 frames, on a busy PC, so read the milliseconds as rough:

- **The first building of each type stalled the game**, typically 20 to 110 ms and once 354 ms, nearly all of it while its
  model loaded. `-preloadsides` moves that to the loading screen. USA vs GLA, two pairs of runs: 9 and 6 frames above
  33 ms without it, 0 and 0 with it. It added 1.6 to 3.4 s of loading, and 42 MB of heap for two General factions.
  Replay CRCs were identical with and without it (10 of 10, both faction pairs). The website turns it on, except on
  touch devices (2026-12-27). There a match used about 180 MB more heap (593 against 410 MB). A player with it and one
  without it played 4,150 frames together and their state checksums agreed. Only logic time was measured, so stalls in
  drawing are not covered.
- **Maverick stalls about every 15 s** (15 to 96 ms). The time is in the supply step of `doAdaptiveEconomy`: it looks for a
  legal place for a supply centre by trying one position after another. Since 2026-12-27 a place where that failed is not
  searched again for 2 minutes: 40 matches had 113 such stalls above 10 ms, about 7 per game hour (median 27 ms, worst
  187 ms). Since v0.5.1 Maverick builds fewer supply centers, and in the same 300 matches such stalls fell from
  4.8 to 0.5 per game hour.
- **Repeated path searches over the whole map stall some matches** (100 to 370 ms each, often every 15 frames for a few
  seconds). Traced cases: Maverick orders units that cannot attack, such as spy drones, to regroup every 15 frames even
  if they cannot get there; and the stock tunnel-network guard repeats its return search. Since v0.5.2 each search is
  cheaper: old and new build side by side, 2 matches, 3 rounds, gave 8 to 26% less mean logic time in all 6 pairs, and
  in the worst match the longest stall was 103 to 134 ms instead of 229 to 372 ms. The searches themselves still
  happen. The simulation is unchanged: 385 of 385 replay CRCs in 7 matches, and 20 of 20 tournament matches with the
  same result. The two measurements are not like for like. Replays recorded with a Maverick player before this change may
  play out differently.

### Does running faster change the match?

No. Checked 2026-12-26 on one Tournament Desert match with the CRCs the game writes into the replay every 600
frames: batch 1 and batch 30 were identical (Maverick vs Hard, 3600 frames, 6 CRCs, and the same decision log), and
the live v0.4.0 engine and this one were identical (Hard vs Hard, 7200 frames, 12 CRCs).

## AI tournament

`tournament.mjs` answers "is AI A stronger than AI B?". It plays pairs: same map, factions, start positions and
seed, with the two AIs swapped, so a strong faction cannot decide the result.

```bash
CAPGPU=1 A=maverick B=hard PAIRS=20 JOBS=3 node web-runtime/dataset/tournament.mjs
```

It prints the wins and a 95% range for A's share of the decided matches. If that range includes 50%, the
tournament has not shown a difference. Re-running with the same `OUT` resumes; another build or setup is refused.

### Result: Maverick vs Hard (2026-12-26)

40 matches (20 side-swapped pairs, seed 2026, 60 game minutes at most): **Hard won 26, Maverick won 9, 5 had no
winner.** That is 26% of the decided matches for Maverick (95% range 14% to 42%). Hard won both sides of 6 pairs,
Maverick of none. Medians per match:

| | Maverick | Hard |
|---|---|---|
| Money earned | 99,974 | 92,544 |
| Units built | 211 | 207 |
| Units killed | 177 | 202 |
| Enemy buildings destroyed | 5 | 18 |

It earns as much, but destroys far fewer buildings.

### Why Maverick lost so often: too many supply centers (2026-12-27)

Up to v0.5.0 Maverick built supply centers from minute 1 instead of its base. Same faction, place, map and seed, 40
comparisons: 3.1 supply centers against Hard's 1.55 after 4 minutes, fewer other buildings (10.5 against 13.2) and fewer attack
teams (3.4 against 4.4). It did not earn more for it.

Parts of Maverick can be switched per slot with `-aitune`: `MavTactics`, `MavWaves`, `MavRetreats`, `MavEconomy`,
`MavSupplySkip`, `MavExpandPace` (one more supply center every 4 minutes) and `MavExpandSide` (none closer to the enemy
than to us). All are on by default, the last two since v0.5.1. First look, against Hard, 40 matches each, seed 4001, with
the last two off in "unchanged":

| Maverick | Won | Lost | No winner | Same match better / worse than unchanged |
|---|---|---|---|---|
| unchanged | 8 | 28 | 4 | |
| `MavExpandPace=1` | 11 | 22 | 7 | 11 / 4 |
| `MavExpandPace=1,MavExpandSide=1` | 13 | 21 | 6 | 11 / 3 |
| `MavEconomy=0` | 11 | 21 | 8 | 11 / 3 |

All three point the same way, but none is proven (sign test p 0.06 to 0.12). So `MavExpandPace=1,MavExpandSide=1` was
tested twice more on new seeds, each time judged alone against a limit fixed before the run:

| Test | Unchanged: won / lost / none | Both switches: won / lost / none | Same match better / worse | Sign test p | Limit |
|---|---|---|---|---|---|
| 150 matches each, seed 9001 | 31 / 92 / 27 | 46 / 78 / 26 | 39 / 23 | 0.06 | 0.05, missed |
| 300 matches each, seed 20001 | 70 / 178 / 52 | 105 / 147 / 48 | 87 / 43 | 0.00014 | 0.025, passed |

The last test was planned as the final one. Its limit was stricter because it was the second attempt. **Both switches are
on since v0.5.1.** Maverick now wins 42% of the decided matches against Hard (95% range 36% to 48%) instead of 28%, so
**Hard is still the stronger opponent.** To get the old behaviour: `-aitune` with `MavExpandPace=0,MavExpandSide=0`.

**Repeated on the engine after the upstream sync** (2026-12-27, 200 matches each against Hard, seed 80001, limit p < 0.05
fixed before the run). Both switches stay on, and `MavRegroupPace` (order a lone support unit to regroup every 5 seconds,
not every half second) is on since v0.6.1:

| Compared | Won / lost / none | Same match better / worse | Sign test p |
|---|---|---|---|
| Upstream's expansion, then ours | 44 / 114 / 42, then 64 / 91 / 45 | 54 / 25 | 0.002 |
| Ours, then ours with `MavRegroupPace=1` | 64 / 91 / 45, then 79 / 78 / 43 | 46 / 26 | 0.02 |

The regroup orders had been tried twice on the old engine: 53 / 22 (rejected: it had been meant to cut slow frames by 15%
and cut 9%) and 42 / 15 (199 pairs, one match did not start). Slow frames did not rise in any of the three runs. Maverick
now wins about as often as it loses against Hard: 50% of the decided matches, 95% range 43% to 58%.

**Attack waves and tactics are not what holds it back** (v0.5.1, 100 matches each against Hard, seed 30001). Switching
either off made no clear difference, so both stay on. Limit fixed before the run for a closer look: p < 0.10.

| Maverick | Won | Lost | No winner | Same match better / worse | Sign test p |
|---|---|---|---|---|---|
| v0.5.1 | 33 | 46 | 21 | | |
| `MavWaves=0` | 27 | 44 | 29 | 10 / 12 | 0.83 |
| `MavTactics=0` | 34 | 40 | 26 | 25 / 19 | 0.45 |

100 matches can miss a small effect. The unchanged v0.5.1 again won 42% of the decided matches, on new seeds.

**Two attempts to use "idle" units did not help** (v0.6.2 engine, 2026-12-28, 200 matches each against Hard, a new seed
per test, limit p < 0.05 fixed before the run). Neither is in the engine.

| Change | Won / lost / none without | With | Same match better / worse | Sign test p |
|---|---|---|---|---|
| Idle units go and meet enemies near any building (seed 100001) | 79 / 83 / 38 | 84 / 86 / 30 | 33 / 30 | 0.80 |
| Most idle units attack once a minute while the army is worth 1.5 times the enemy's (seed 110001) | 79 / 91 / 30 | 77 / 91 / 32 | 10 / 12 | 0.83 |

The second change left 79 of 200 matches exactly the same, because it rarely found a unit to send. The idea came from
state files in which about 60% of the army had the state `IDLE`. That count was misleading: 45% of those units were the
crews of Stinger Sites (`*InfantryStingerSoldier`), which cannot leave their building. A log in six matches showed that almost
all other idle units were damaged, anti-air support, or not able to attack. **Before counting idle units in state files, leave
out Stinger Site crews and units inside a building** (the files do not say which units are inside one).

**More war factories did not help either** (v0.7.0 engine, 2026-12-28 to 30, 200 matches each against Hard, seed 120001,
limit p < 0.05 fixed before the run). The change built another war factory, up to 5, when more than $4,000 was unspent and
every factory was busy. It is not in the engine.

| Maverick | Won | Lost | No winner | Same match better / worse | Sign test p | Frames over 33 ms per game hour |
|---|---|---|---|---|---|---|
| unchanged | 79 | 82 | 39 | | | 62.7 |
| more war factories | 77 | 83 | 40 | 21 / 25 | 0.66 | 57.7 |

The idea was that Maverick loses more units than Hard because it cannot spend its money fast enough: its army is 8 to 22%
smaller, and both AIs sit on $5,000 to $8,000 early on. That may still be true, but this fix for it wins no more
matches, so why Maverick loses more units stays open.

## Tuning the AI

`tune-ai.mjs` searches ten pacing values of `AIData.ini` (`SPACE` in the file). Random candidates play the stock AI
of the same level, the better half goes on, and the winner is judged on matches no round has used. Only that final
number counts.

```bash
CAPGPU=1 LEVEL=hard JOBS=3 node web-runtime/dataset/tune-ai.mjs
```

`AIData` is one object shared by all players, so `-aitune` gives one slot its own copy. A match recorded with it cannot
be played back (`replay-to-states.mjs` refuses it). `StructureSeconds` is 0 in the stock file, so `StructuresWealthyRate` and
`StructuresPoorRate` have no effect and are not searched.

### Result: tuning Hard did not help (2026-12-27)

12 candidates, 286 matches. The best one (`TeamSeconds=3.9,Wealthy=2816,Poor=540,TeamsWealthyRate=2.15,`
`TeamsPoorRate=0.87,TeamResourcesToStart=0.36,RebuildDelayTimeSeconds=10,SupplyCenterSafeRadius=192,`
`MaxRecruitRadius=865,SkirmishBaseDefenseExtraDistance=133`) won 22 to 16 on the tuner's unseen matches, which proves
nothing. In a separate run of 150 new matches (75 pairs, seed 770001) it won 66, stock Hard won 61, and 23 had no winner:
52% of the decided matches (95% range 43% to 60%). **Not adopted.** A gain of a few points is still possible, but this
search found no large one.

## Formats

### Sidecar `<id>.json`

`schema`, `id`, `generator`, `created`, and these fields:

- `build`: git rev and dirty flag for the game, engine and dx8wasm repos, the build dir,
  `wasm_sha256`, and (since R7) `sim_identity` with its parts `sim_identity_parts{code, data}`
  (see "Which build can play a replay back"), or `sim_identity_unavailable` with the reason.
- `map`, `slots[{slot, faction, ai_difficulty}]`, `seed`, `max_frames`.
- `end{reason, frame, winner_player_index}`, where the winner is -1 unless the reason is `defeat`.
- `frame_count` (from the replay header), `replay_commands`, `wall_ms`, `replay_bytes`,
  `replay_sha256`.
- `replay_game_options` (raw string plus parsed map, seed and slots), `telemetry_records`.

### State file `<id>.states.ndjson` (schema 2)

The first line is the header. Every following line is one state record. Schema 1 (R1) records had
no orders, production, upgrades, sciences, supply or fog; the checker rejects a schema 1 file.

```json
{"type":"header","schema":2,"every":30,"map":"Maps/alpine assault/alpine assault.map",
 "players":[{"index":2,"side":"America","template":"FactionAmerica","playable":true,"ai":true}, ...],
 "ai_states":["IDLE","MOVE_TO","FOLLOW_WAYPOINT_PATH_AS_TEAM", ... 44 names],
 "ai_module_states":{"jet":{"module":"JetAIUpdate","first":1001,"names":["TAXI_FROM_HANGAR", ...]},
                     "chinook":{"module":"ChinookAIUpdate","first":1001,"names":[...]},
                     "hack_internet":{"module":"HackInternetAIUpdate","first":1000,"names":[...]}},
 "fog":{"every":300,"w":60,"h":65,"cell":40.0,"origin":[0.0,0.0],"enc":"rle2-leb128-b64"},
 "supply_box_value":75,"keep_hulks":false}
```

The header lists all players, including neutral (0), Civilian (1) and Observer (4). `ai_states`
maps the state numbers in object rows to the engine's `AIStateType` names (`AI_IDLE` ... ).
Jets, Chinooks and Internet-hacking infantry run their own state machines with IDs from 1000 up
(take-off, landing, reloading, unpacking...); `ai_module_states` names those, per module, from
`first` on.
`supply_box_value` is the money one supply box is worth.

A record (frame 3000 of the gate match, shortened):

```json
{"type":"state","frame":3000,"final":false,
 "players":[{"index":2,"money":7750,"power":[10,2],"defeated":false,"score":[8,0,0,5,0,0,600,10900],
   "rank":1,"xp":0,"spp":0,
   "sciences":["SCIENCE_AMERICA","SCIENCE_Rank1","SCIENCE_PaladinTank"],
   "upgrades":["Upgrade_InfantryCaptureBuilding"],
   "production":[[255,"U","AmericaVehicleHumvee",98.7,1],[227,"U","AmericaInfantryMissileDefender",36.7,1]],
   "obj_upgrades":[[232,["Upgrade_AmericaAdvancedControlRods"]],[212,["Upgrade_AmericaRadar"]]]}, ...],
 "objects":[[275,"AmericaInfantryMissileDefender",2,"I",1443.1,1687.9,0.79,100,100,0,0,[7,0,1462.0,1706.8,-1],0],
            [272,"AmericaVehicleChinook",2,"A",1651.4,2189.0,3.08,300,300,0,0,[14,246,1655.8,2205.8,-1],0],
            [274,"GLAVehicleQuadCannon",3,"V",1044.7,638.5,-0.87,300,300,0,0,[0,0,null,null,-1],0],
            [255,"AmericaWarFactory",2,"S",1046.7,1862.1,0.79,2000,2000,0,0,0,"AmericaVehicleHumvee"], ...],
 "supply":[[110,50],[108,385],[107,400]],
 "dropped":0,
 "fog":[{"index":2,"counts":[1262,2638,0],"rle":"ySwczQEswQE0uQE8sQFE..."}, ...],
 "ncmds":0,"cmds":[]}
```

Fields:

- `frame`: the logic frame. Records are at K, 2K, 3K, and so on. The last record has
  `"final":true` and `frame` = replay frame count + 1, which is where playback ends.
- `players`: playable sides only.
  - `power` is `[production, consumption]`.
  - `score` is `[unitsBuilt, unitsLost, unitsDestroyed, buildingsBuilt, buildingsLost,
    buildingsDestroyed, moneyEarned, moneySpent]`.
  - `rank` is the general's rank, `xp` the skill points toward the next rank, `spp` the unspent
    science purchase points. `sciences` are all sciences the player has, including the faction
    and rank sciences the game grants.
  - `upgrades`: completed player upgrades (`Upgrade_*` of player type), in the engine's order.
  - `production`: every production queue entry of every object the player owns, head first:
    `[producerObjectId, "U" unit | "R" upgrade, name, percentComplete, countLeft]`.
    `percentComplete` can pass 100 for a finished unit still waiting to exit its factory.
  - `obj_upgrades`: completed object upgrades, `[objectId, [names]]`, only for objects with any.
- `objects`: one array per object: `[id, template, ownerPlayerIndex, kind, x, y, orientation, hp,
  maxHp, veterancy, underConstruction, ai, producing]`.
  - `kind` is `S` structure, `A` aircraft, `I` infantry, `V` vehicle or `O` other.
  - `ai` is `0` for an object without an AI (most structures), else `[state, targetId, goalX,
    goalY, dozerTask]`. `state` indexes the header's `ai_states`. `targetId` is the dozer's current
    build/repair target, else the current attack victim, else the AI's goal object, else 0.
    `goalX/goalY` is the guard location for the guard states, else the AI's goal position while it
    moves or attacks a position/area or attack-moves, else `null`. `dozerTask` is
    `0` build, `1` repair, `2` fortify, or `-1` (none or not a dozer). A state >= 1000 is
    module-private and the array has a sixth element, the module key (`jet`, `chinook`,
    `hack_internet`, or `other` for a module without a table): look the name up in the header's
    `ai_module_states[key].names[state - first]`. Jets spend most of their time in these states
    (in one 20-minute match, 1003-1011 for every MiG).
  - `producing`: the head of the object's production queue (unit or upgrade name), or `0`.
  - Kept: everything owned by a playable side, plus neutral structures, tech buildings and supply
    sources. Dropped: projectiles, shrubbery, inert objects, and the non-gameplay objects below.
- `supply`: supply boxes left per supply warehouse (dock or pile), `[objectId, boxes]`. Multiply by
  the header's `supply_box_value` for money.
- `dropped`: how many objects this record left out under "Dropped objects" (0 with `-keephulks`).
- `fog`: present on records whose frame is a multiple of `-fogevery`, and on the final record.
  One entry per playable player: `index`, `counts` = cells `[clear, fogged, shrouded]`, and `rle`,
  the player's grid (see below).
- `cmds`: replay commands executed in this record's interval, previous record's frame <= f < this
  record's frame, as fed by the Recorder during playback: `{frame, t, type, player, args}`.
  `ncmds` is the count.

#### Fog of war grid

The grid is the partition manager's own cells (`fog.cell` world units, `w` x `h` cells from
`origin`, row-major, y rows of x). Each cell is `0` clear (visible now), `1` fogged (seen before,
not now) or `2` shrouded (never seen). Encoding `rle2-leb128-b64`: runs of equal cells, each run
written as one unsigned LEB128 varint of `(runLength << 2) | value`, the bytes base64-encoded.
`check-dataset.mjs` exports `decodeFog(b64, w, h)`.

Size: on Alpine Assault's 60 x 65 grid (3900 cells) a player's grid was 76-304 bytes of base64
(mean 187) in the gate match, so the `fog` field of a record is about 0.4-0.6 KB for two players,
against 3900 bytes for one raw byte per cell. At the default `-fogevery 300` (every 10 game
seconds, 360 records per game-hour) that is about 0.2 MB per game-hour raw; see "Measured sizes"
for the share of the whole file. At `-fogevery 30` it is ten times that.

Skirmish maps reveal the map to every player at start (the engine's multiplayer shroud is off),
so `shrouded` is 0 in these matches; `fogged` versus `clear` is the information.

#### Dropped objects

An object is left out of `objects` (and counted in `dropped`) when all of these hold:

1. its kind is `O` (not a structure, aircraft, infantry or vehicle);
2. it is not a crate, mine, demo trap, booby trap, supply source, tech building or drone, and it
   cannot attack (`KINDOF_CRATE`, `MINE`, `DEMOTRAP`, `BOOBY_TRAP`, `SUPPLY_SOURCE`,
   `TECH_BUILDING`, `DRONE`, `CAN_ATTACK` all false);
3. it has no hit points (`maxHp` <= 0), or it is a hulk (`KINDOF_HULK`) or a parachute
   (`KINDOF_PARACHUTE`).

In practice this drops vehicle hulks and wreck debris (`DeadPaladinHulk`, `...Debris...`) and
parachutes, which have no gameplay effect. `-keephulks` (or `KEEP_HULKS=1`) keeps them;
`dataset-r1-test.mjs` checks that a second extraction with `-keephulks` restores exactly the
`dropped` objects, all of kind `O`.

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
- **The rich state is real (schema 2, `checkRichState()`).** Every object row has 13 fields; AI
  states index the header table and goals/targets have the right shape; no object matching the
  hulk/debris names survives unless `keep_hulks`; every side has a rank, sciences, and production
  entries whose producer it owns in the same record, and some production advances; some unit has
  a non-idle order with a target or goal; player upgrades never disappear and at least one is
  completed; supply counts are integers and some warehouse's count goes down; fog appears on
  exactly the records at the cadence plus the final one, one grid per playable side, each decoding
  to `w x h` cells whose counts match `counts`, with clear cells, and at least two distinct grids
  per side.

`sabotageCases()` builds 21 broken copies (9 from R1, 12 for schema 2: schema 1 header, fog frozen,
fog grid truncated, fog record missing, production empty, production never advances, AI state out
of the table, every unit idle, no upgrades anywhere, an upgrade disappears, supply never consumed,
a hulk not dropped) of a passing match, one per check family. The tests
require every copy to be rejected. The gate also corrupts every CRC in a real replay, plays it, and
requires the engine to report the mismatch.

## Measured sizes

Measured on the dev machine. "/h" means per hour of game time; MB = 10^6 bytes, K=30.

**Schema 2 (R7, 2026-12-13).** The first three matches of the R1 sample (same plan, `GEN_SEED=13`,
so the same games: same maps, factions and end frames), extracted with the default `-fogevery 300`:

| Match | Game time | State raw | gzip -6 | zstd -19 | Fog share |
|---|---|---|---|---|---|
| Tournament Island, Laser Gen vs USA, easy/easy, cap | 20.0 min | 7.2 MB (21.6 MB/h) | 215 KB (0.64 MB/h) | 110 KB | 0.19 MB/h (0.9%) |
| Alpine Assault, Laser Gen vs Tank Gen, hard/medium, defeat | 17.2 min | 12.9 MB (45.0 MB/h) | 490 KB (1.71 MB/h) | 309 KB | 0.18 MB/h (0.4%) |
| Tournament Desert, China vs Tank Gen, medium/medium, defeat | 11.5 min | 6.3 MB (33.0 MB/h) | 233 KB (1.21 MB/h) | 146 KB | 0.15 MB/h (0.5%) |
| **Total** | **48.7 min** | **26.4 MB (32.6 MB/h)** | **0.94 MB (1.15 MB/h)** | **0.57 MB (0.70 MB/h)** | **0.17 MB/h** |

The same three matches in schema 1 were 25.0 MB/h raw and 0.97 MB/h gzip, so schema 2 costs about
+30% raw and +19% gzipped: orders, production and upgrades add more than dropping hulks saves. Fog
of war is cheap at this cadence (under 1% of the file); at `-fogevery 30` it would be about 1.7
MB/h raw. Extraction took 30-60 s per match.

**Schema 1 (R1).** The sample is 5 matches from `GEN_SEED=13 N=5` (default 20-minute cap), plus one
longer match.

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
so gzip shrinks it about 30 times and `zstd -19` about 50 times. Replays are negligible. Time per
sample match: 53-82 s to generate and 28-53 s to extract, so the 88.7 game-minutes took about 10
minutes of wall time.

## Which build can play a replay back

A replay plays back only on a build whose simulation is bit-identical to the one that recorded it;
any engine or data change can desync it. R1 compared the wasm SHA-256, which refused too much: a
rebuild whose only change was a source comment gave a different wasm (line numbers and paths are
compiled in), yet with `FORCE=1` it extracted a byte-identical state file.

Since R7 the check compares a **sim identity**: a SHA-256 of what the simulation is built from
(`web-runtime/dataset/sim-identity.mjs`):

- **code**: every C/C++ source and header under the engine's `Core`, `GeneralsMD`, `Dependencies`
  and the dx8wasm runtime, with comments removed and whitespace normalised (string and character
  literals untouched), plus the CMake files and engine-shipped assets byte for byte, the `emcc`
  version, and the compile flags from the build tree's `CMakeCache.txt`. Files are those git
  tracks (or would track: untracked, not ignored).
- **data**: the game-data bundle the page loads (`assets.js` SHA-256 and `assets.data` size).

`scripts/build-engine.sh` writes the code part to `GeneralsMD/sim-identity.json` next to the wasm
right after the build, together with the wasm's SHA-256. The generator copies the identity into
the sidecar. The extractor compares it with the current build and says which part differs. If the
wasm no longer matches its stamp (rebuilt by hand), the identity counts as unavailable and the
extractor refuses. Pre-R7 sidecars have no identity and still get the exact wasm comparison.

Why this rule: it is conservative on purpose. Any code change outside comments and whitespace
changes the identity, including changes that cannot touch the simulation (GUI, telemetry):
telling those apart from source is not reliable, and a false refusal only costs a rebuild. A false
accept costs little too, because playback compares the recorded CRCs every 100 frames and the
extractor writes no states for a replay that diverges. `FORCE=1` still overrides the check, and
logs the reason it would have refused. To re-extract an old replay otherwise, rebuild the engine at
the sidecar's revision. Keep the replay and its states together; the states survive a build change.

## Limits

- **A replay plays back only on a build with the same simulation** (above).
- **AI-vs-AI data only teaches imitation of the built-in AI.** The skirmish AI is scripted and
  predictable, and a model trained on it learns that script, including its weaknesses. Human play
  (later dataset steps) is needed for anything else.
- **Actions are not recorded as commands** (see above); derive them from state deltas.
- **The state is still partial.** Schema 2 adds orders, production, upgrades, sciences, supply and
  fog, but not: weapon reload or ammo, special-power timers, the AI's own plans (build lists,
  attack teams), garrison or transport contents, or per-object visibility. `ai` is the AI state
  machine's top state, so "attack-move" and "guard" show, but sub-states (pathing, firing) do not.
  Fog is a 10-second sample, and shroud is always 0 in skirmish.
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

- Lists `v1/replays/<yyyy>/<mm>/`, `v1/snapshots/<yyyy>/<mm>/` and `v1/errors/<yyyy>/<mm>/` for the month and nothing else.
- Skips `relay/check-deployed.mjs` test uploads (session of 32 zeros): not archived, not counted,
  left on R2.
- Copies exactly the listed objects into `$GX_ARCHIVE_ROOT/v1/...` (same layout as the bucket).
- Verifies: object count, total bytes, per-object size, then `rclone check` (hashes where both
  sides support them). Any mismatch exits 4 and **deletes nothing**.
- Deletes exactly the verified keys from R2 (a key outside the month's prefixes aborts the run).
- Writes `$GX_ARCHIVE_ROOT/manifests/<yyyy-mm>.json`: counts and bytes per kind and extension,
  sessions, matches, builds, status, failures, and `replay_integrity`: every replay is unzipped
  and checked against its sidecar's `replayBytes` and `replaySha256`; mismatches, unreadable files
  and replays without a sidecar are listed there and logged as a WARN, but do not stop the run (the
  copy itself is already verified). It is built from the local files, so late arrivals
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

## Field collection

R2-R4 and field data phase 1. **Not active on the public site as of 2026-12-24.** A build that sets
`DATASET_RELAY_URL` (the kill switch) collects anonymous data from real players, **on by default, with
one switch per stream** (`errors`, `watchdog`, `replays`, `result`). Any other build contains none of it. Tabs carry a random tab ID and
nothing else identifying. What the player is told, and the privacy terms, are in
[`PRIVACY.md`](PRIVACY.md#anonymous-gameplay-data). The page's wording (`web/dataset.js`) and
PRIVACY.md use the same four stream labels (`web-runtime/dataset-page-test.mjs` greps both).
Not collected yet (phase 2): `perf`, `setup`, `visits` (docs/OPEN-ITEMS.md).

The player's choices are the only thing stored (localStorage `gx-data-choices`, written only after a
change or a dismissed notice): `{"v":1,"off":[...],"on":[...],"all":1,"notice":1}`. `off` lists
streams switched off, `on` opt-in streams ticked; `all` is set by **Turn all off** and is not cleared by
ticking a box: while it is set, `on` is an allow-list for every stream (mode `on` included), so only
streams the player ticked since collect, and a stream a later page adds stays off for that player.
A tick moves a stream from `off` to `on`, an untick the reverse; `off` beats `on`. Names the page does
not know are kept (at most 32, each `/^[a-z][a-z0-9_-]{0,31}$/`), so an older page never erases a
newer page's opt-out (`web/dataset-switches.js`). The page re-reads the relay's `GET /v1/config`
every 10 minutes and follows choice changes made in other tabs (the `storage` event).

```
browser (web/dataset.js) --POST--> relay (relay/, Cloudflare Worker) --write-once--> R2 bucket gx-gameplay-dataset
                                                                                     | monthly, scripts/dataset-pull.sh
                                                                                     v
                                                                           maintainer's archive
```

### Pieces

| Piece | File | Notes |
|---|---|---|
| kill switch | `scripts/build-static.mjs`, `web/game-html.mjs` | without `DATASET_RELAY_URL` the page has no notice, no switches, no `dataset*.js` and no `window.gxDataset` |
| collection and upload | `web/dataset.js` | notice bar and About-panel stream checkboxes (the page text lives here), tab ID, match ID, match-end detection, queue, snapshots, error reports |
| anonymiser | `web/dataset-replay.js` | parses the replay header and rewrites it (below); fails closed on anything it does not understand |
| relay | `relay/src/worker.mjs`, `relay/src/schema.mjs` | checks origin, type, size, schema and anonymisation, then writes to R2 |
| local relay | `relay/local-relay.mjs` | the same Worker code under Node with an in-memory R2, for tests and local development |

Turn it on in a build (the URL must be `https://`, or `http://127.0.0.1` / `localhost` for testing):

```bash
DATASET_RELAY_URL=https://gx-dataset-relay.YOUR-SUBDOMAIN.workers.dev node scripts/build-static.mjs
```

The build prints `gameplay dataset: COMPILED IN` or `gameplay dataset: not compiled in`.

### Match end and what is sent

The engine closes the replay `/gxuser/Replays/00000000.rep` and then calls `gxFlushUserData()`
(RecorderClass::stopRecording). Every way out of a match goes through it: the ESC menu, the score
screen, and leaving the game. `web/dataset.js` wraps that call and also checks the replay header
every 5 s. A replay is sent when it is new, has at least 300 frames (10 s), and finished while the
`replays` stream was active. A replay that finished while it was off is never sent later. In
multiplayer each page uploads by its own switch, regardless of what the other humans chose: the
anonymised replay identifies no one, and `gameKey` is equal for all copies of the match.

The `result` stream adds the match outcome and score stats to the sidecar. `outcome` is the outcome
once the match was decided (`won`, `lost`); a player who was defeated and then quit while three or
more sides were still fighting is recorded as `none`.

Anonymisation (`GXDatasetReplay.anonymise`), on the bytes of the replay:

- In the slot list `S=` of the game options, each human slot's name becomes `P<slot+1>`. Each
  nonzero IP becomes `1`, `2`, ... in order of first appearance (equal IPs stay equal, because
  playback finds the local player by IP). Ports and all other fields are kept. AI, open and closed
  slots are not changed.
- The replay name (offset 28) is replaced by the fixed "Last Replay" (the engine writes a
  localised fixed name there; playback only reads it). Version and build-time strings must be
  printable ASCII.
- The other game options must be exactly the keys the engine writes (`US M MC MS SD C SR SC O S`),
  in that order, each value of its type (ints, hex CRC, `Y`/`N`). A shipped map (`maps/<name>`)
  is kept; a map from the player's own map folder (`userdata/maps/<folder the player named>`)
  becomes `userdata/maps/custom`; any other map path is refused.
- Beacon text (`WIDECHAR` command arguments, the only typed text in a replay) is overwritten
  with `_`, keeping its length.
- The recorded local start time (`SYSTEMTIME`) is rewritten as UTC from the header's `startTime`,
  so it does not reveal the player's time zone.
- The result is parsed again and must be stable under a second pass; otherwise nothing is sent.

The anonymised replay still plays back with 0 CRC mismatches (`web-runtime/dataset-e2e-test.mjs`).
The relay parses the replay header again on its own and refuses (422) any upload where a human
slot is not in the `P<n>` form or the other options break the rule above.

### Requests

Both requests are CORS "simple" requests (no preflight), so they can be sent with
`fetch(keepalive)` when the page is closed. They carry no cookies and no Referer (the page URL can
hold an invite room key).

| Endpoint | Body | Limits | Answers |
|---|---|---|---|
| `POST /v1/replay` | `multipart/form-data` with exactly two parts: `sidecar` (JSON, ≤ 8 KiB) and `replay` (gzip of the anonymised `.rep`, ≤ 2 MiB) | 6 per minute and 60 per day per session | 201 stored, 409 already stored, 400/411/413/415/422 refused, 429 rate limit |
| `POST /v1/snapshot` | `text/plain` holding a JSON envelope | ≤ 64 KiB, 3 per minute and 20 per day per session; the page sends at most 3 per page load | as above |
| `POST /v1/error` | `text/plain` holding a JSON error envelope | ≤ 8 KiB, 10 per minute and 50 per day per tab | as above |

Other paths are 404, other methods 405, other origins 403. `OPTIONS` answers CORS for the site
origin only (`ALLOWED_ORIGINS` in `relay/wrangler.toml`). The relay never reads IP headers or
`request.cf`, and does not log.

The page retries a failed upload (network error, 429 or 5xx) after 5 s, 30 s, 2 min and 10 min,
from a memory-only queue of at most 4 items / 4 MB. A 409 counts as delivered.

### Replay sidecar (formatVersion 2)

Every key below is required and no other key is accepted (the relay's schema is an allowlist).

| Key | Type | Meaning |
|---|---|---|
| `formatVersion` | `2` | version 1 was never live and is refused |
| `session` | 32 lowercase hex | the **tab ID**: random 128-bit, made at page load, kept in memory only (the wire name `session` and the R2 key layout are unchanged) |
| `matchId` | 32 lowercase hex | first 128 bits of SHA-256(`session` `\n` `startTime`), `startTime` being the replay header's start time in decimal; the page knows it from the moment the match's replay header appears, so errors raised during the match carry the same ID |
| `gameKey` | 32 lowercase hex | first 128 bits of SHA-256(anonymised game options): equal for every player of the same multiplayer match |
| `build` | `{game, engine, dx8wasm, date}` | short revisions (7-40 hex, or `?`) and build date `YYYY-MM-DD` |
| `map` | string | map path from the game options, printable ASCII, ≤ 160 chars |
| `slots` | 8 objects | `{slot, type}` with `type` `human`, `ai`, `open` or `closed`; human and ai slots also have `template` (faction, -1 random), `color`, `startPos`, `team`; ai slots have `ai`: `easy`, `medium`, `hard` or `maverick` |
| `humans` | int | number of human slots |
| `localSlot` | int | slot of the player who recorded the replay, -1 if unknown |
| `frames` | int | logic frames (30 per second) |
| `desync`, `quitEarly` | bool | from the replay header |
| `gameMode`, `difficulty` | int | from the replay header |
| `commands` | int | number of commands in the replay |
| `replayBytes`, `replaySha256` | int, 64 hex | size and SHA-256 of the anonymised replay before gzip |
| `browser` | `{family, version}` | e.g. `Chrome`, `131` (major version only) |
| `result` | optional | the match outcome, below. Left out when the match end could not be read, and removed by the relay when the `result` stream is switched off (the replay is then stored without it) |

`result` is `{slots: [...]}` with 1 to 8 entries, one per human or AI slot (`slot` is unique and
names an occupied slot of this sidecar). Each entry is exactly `{slot, outcome, unitsBuilt,
unitsLost, unitsDestroyed, buildingsBuilt, buildingsLost, buildingsDestroyed, moneyEarned,
moneySpent}`: `outcome` is `won`, `lost` or `none`, every count an integer from 0 to 10,000,000.
Numbers and enums only; no names.

The relay checks that `frames`, `localSlot`, the human slots and `map` agree with the replay header,
and that `replayBytes` and `replaySha256` are the size and SHA-256 of the replay it received (it
unzips the whole file into one buffer of `replayBytes`, which the schema caps at 16 MB, so a gzip
bomb cannot expand past it). The
stored `.json` is the sidecar plus `received` (server time, ISO 8601, to the second).

### Snapshot envelope (formatVersion 2)

`{formatVersion: 2, session, build, browser, t, snapshot}`, where `t` is the page's Unix time in ms
and `snapshot` is the object passed to `window.gxDataset.snapshot(obj)` by the input watchdog. The
page scrubs strings in it the same way as problem reports. The relay limits it to depth 8, 5000
values, strings of 4000 chars and key names of 64 chars from `[A-Za-z0-9_.:@#$ -]`.

`window.gxDataset.snapshot(obj)` returns `true` if the snapshot was accepted for sending, `false`
otherwise (sharing off, more than 3 this page load, too large, not an object). It never throws.
`window.gxDataset` exists only in builds with the dataset compiled in.

### Error envelope (formatVersion 2)

`{formatVersion: 2, session, build, browser, t, matchId, frame, kind, msg, loc, stack, n}`, exactly
these keys. `session` is the tab ID, `build` and `browser` are as in the sidecar, `t` is the page's
Unix time in ms, `matchId` (32 hex) and `frame` (0 to 100,000,000) are `null` outside a match.
`kind` is one of `uncaught error`, `unhandled rejection`, `engine abort`, `engine error line`,
`webgl context lost`; `msg` is at most 400 characters, `loc` 200, `stack` 1200; `n` (1 to 1000)
counts how often this error occurred in the tab. The page scrubs the strings the same way as
snapshots. Posted to `POST /v1/error`, stored write-once under `v1/errors/` (next free
millisecond on a clash, like snapshots).

### Key layout

```
v1/replays/<yyyy>/<mm>/<dd>/<buildShort>/<session>/<matchId>.rep.gz
v1/replays/<yyyy>/<mm>/<dd>/<buildShort>/<session>/<matchId>.json
v1/snapshots/<yyyy>/<mm>/<dd>/<buildShort>/<session>/<unixms>.json
v1/errors/<yyyy>/<mm>/<dd>/<buildShort>/<session>/<unixms>.json
```

- Publishing split: `v1/replays/` (replay + sidecar, including `result`) is the publishable data.
  `v1/errors/` and `v1/snapshots/` are private diagnostics (free text, scrubbed but not
  anonymised by construction): keep them under their own prefixes and never publish them.
- The date is the relay's UTC receive date. `buildShort` is `build.game`, or `unknown` when the
  page does not know its build. `unixms` is the relay's receive time (the next free millisecond on
  a collision).
- Every segment is in `[A-Za-z0-9._-]` and never starts with `.`; the relay checks this before
  writing, and `scripts/dataset-pull.sh` rejects anything else.
- **Write-once.** Every put is conditional (`If-None-Match: *`): an existing object is never
  overwritten, so nothing can change between the archive's verify and its delete. The relay
  answers 409 when the object already exists. The `.rep.gz` is written before the `.json`, so a
  `.json` always has its replay.

### Tests

| Test | Path | What it proves |
|---|---|---|
| `relay/test/worker-test.mjs` | fast | keys, write-once (a second POST leaves the bytes unchanged), every rejection, rate limits, a spent stream refused before any R2 list, no IP headers, `wrangler.toml` |
| `relay/test/check-deployed-test.mjs` | fast | runs the owner's post-deploy check (`relay/check-deployed.mjs`) against `relay/local-relay.mjs`: it must exit 0 (201, 409, 403) |
| `web-runtime/dataset-unit-test.mjs` | fast | the anonymiser on skirmish and multiplayer headers, beacon text, UTC time, fail-closed cases |
| `web-runtime/dataset-fuzz-test.mjs` | fast | seeded fuzz: generated and mutated command streams, every option value, cuts and junk at the end of the file; refused or fully anonymised (checked by a third parser and the relay), never a crash or a surviving canary. `SEED`, `ITER`; `ANON_JS` runs it against another copy (sabotage check) |
| `web-runtime/dataset-page-test.mjs` | fast | `docs/PRIVACY.md` carries the four stream labels; the real page and the real Worker in headless Chromium with a fake engine FS: default on with a per-load tab ID, notice and Turn off, per-stream checkboxes, opt-in ceiling, relay config / 403 / daily budget / unreachable, errors (scrub, fold, maxPerTab), upload, retry, snapshots, pagehide keepalive |
| `web-runtime/dataset-killswitch-test.mjs` | fast | a build without `DATASET_RELAY_URL` has no notice, no dataset files and makes no requests |
| `web-runtime/dataset-e2e-test.mjs` | CI_HEAVY (GPU) | real skirmishes in Chrome: default on sends one replay with its result, nothing is sent after Turn off, the stored replay is anonymised and plays back with 0 CRC mismatches; the build without the relay sends nothing |

The deployed relay can be checked against real R2 with `node relay/check-deployed.mjs <relay URL>`
(see [`relay/README.md`](../relay/README.md)).
