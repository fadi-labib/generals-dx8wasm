<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Headless model-driven matches, 2026-09-28 — evidence

Kept from a temporary scratch folder that will not survive. The write-up is in
[`../../RESULTS-llm-general.md`](../../RESULTS-llm-general.md) ("Model-driven matches, headless
(2026-09-28)"). The full `stream-json` logs are not copied; the numbers below were read out of
them: turns, cost and duration from the `"type":"result"` line, tool counts by counting `tool_use`
blocks by name, game time from the last `"frame"` the model received (`-slowmofps 30` is real
time, so game seconds = frame / 30).

| File | What it is |
|---|---|
| `run2-game-over.jpg` | Headless Chrome screenshot of run 2's GAME OVER screen (23:33:50 UTC, one-minute capture interval) |
| `run3-report-check.txt` | Run 3's final output, verbatim: the model printing the tool result it received |
| `run4-won-game-over.jpg` | Headless Chrome screenshot of run 4's GAME OVER screen (17:59:41 UTC, from the USA seat's view), the first live `won` |

## How the runs were launched

Nobody at the keyboard. A script opened the game in headless Chrome (`--use-angle=gl`, real GPU)
once the port answered and logged the `[BRIDGE]` console lines; Claude Code ran headless:

```bash
claude -p --model sonnet --mcp-config mcp.json --strict-mcp-config \
  --allowedTools mcp__generals \
  --append-system-prompt-file tools/mcp-general/prompts/general-system.md \
  --output-format stream-json --verbose "$(cat prompt.txt)" > claude.jsonl
```

(`claude -p` requires `--verbose` with `--output-format stream-json`; the runs used it.)

`mcp.json` held one server, `generals`: `node tools/mcp-general/mcp-server.mjs` with
`PORT=8196`, `MAP=Maps\Alpine Assault.map`, `EXTRA=-bridge -aidifficulty medium -slowmofps 30`,
`GX_BUILD_DIR=build/wasm-engine-release`, `OTEL_FILE` pointing into the run folder. China (the
bridge AI, player 3) against America (skirmish AI, Medium) on Alpine Assault. Model reported by the
session: `claude-sonnet-5`; Claude Code 2.1.283. Engine `684a873a3` for all three runs. Runs 1 and 2
ran on repo commit `69e0bc7` (pushed right before they started), whose MCP server still sent
`structuredContent`; run 3 ran on `f0e84d3`, which removed it.

The prompt of runs 1 and 2 (the same `prompt.txt` for both), verbatim:

> You are commanding the China army in a live Command & Conquer: Generals Zero Hour skirmish (AI vs AI: a USA AI opponent) through the "generals" MCP tools. Follow the system prompt's instructions. Play the match to the end without stopping to ask anyone anything. The game page may still be loading when you start: if a call fails with "no browser connected" or "reply timeout", or get_game_state says not ready, call wait with 5 seconds and try again. Every ~10 cycles, print one short line on the situation. Stop when the match field is no longer "ongoing". Then print a final summary: the result, roughly how many game minutes it took, the main events, and any tool, report or signal that seemed wrong, confusing or missing.

## Run 1 — cut short: the game stopped answering

| | |
|---|---|
| Wall time | 22:55:26–23:10:37 UTC; `duration_ms` 915,659 (15.3 min) |
| Turns / cost | 51 / $0.96 (`total_cost_usd` 0.957948) |
| Game time | last frame received 14,926 = 8.3 game-minutes |
| Tool uses (50) | `wait` 22, `get_game_state` 9, `attack` 4, `set_build_priorities` 3, `set_team_priorities` 2, `scout` 1, `train_now` 1, `build_now` 1, `ToolSearch` 1, `Bash` 6 |
| Errors | 12 `control channel error: control channel: reply timeout (id=877…888, op=observe)` from 23:04:21 UTC (~9 min after the bind) to the end; 1 Bash call blocked by a user hook |
| Report block seen by the model | none of the 31 successful `generals` results |
| `[BRIDGE]` lines | bound at 22:55:32; attacks of 24, 23, 29 and 32 units at `enemy_start_1` (the first into fog) |

`--allowedTools mcp__generals` only pre-approves the `generals` tools; it does not remove
others. The six Bash calls were `sleep` loops (10 s up to ~90 s) the model used to wait between
retries after the timeouts, allowed by the user's own Claude Code settings.

The model's final summary, verbatim (its "~15 game-minutes" is a guess; the frame count says 8.3):

> The game connection has been unresponsive for several minutes now despite repeated retries with increasing delays, which points to the browser/game page having disconnected or crashed rather than a normal loading delay.
>
> **Match status before the connection dropped (last confirmed state, ~15 game-minutes in):**
> - Result so far: **winning decisively** — 66 enemy units destroyed vs. 30 of ours lost, **9 enemy buildings destroyed vs. 0 of ours**
> - Army: 50 units (redguard infantry, battlemaster tanks, gattling tanks, MIG jets, tank hunters)
> - Economy: healthy, 4 power plants, +24 power surplus, 6 supply collectors
> - Enemy (America AI): reduced to just a couple of patriot batteries and chinooks visible — their command center had dropped out of scouted view, suggesting it may already be destroyed or close to it
> - Last order given: third full-army attack wave sent to `enemy_start_1`, in flight when the connection dropped
>
> I can't currently reconnect to the game to confirm the final outcome or issue further orders — the `mcp__generals__get_game_state` and `wait` calls are timing out consistently (not just a one-off blip). I'll need the browser/game session to be restarted or reconnected before I can resume. Based on the trajectory, China was on the verge of a decisive victory when contact was lost.
>
> **Noteworthy tool/report issues:**
> - No distinct error signal differentiates "still loading" from "connection permanently lost" — both surface as the same `reply timeout`, so I had to guess when to stop retrying.
> - Nothing in the earlier reports flagged the enemy command center's destruction explicitly; I inferred it only from it disappearing from `structures_seen` in the fog-of-war snapshot, which is easy to miss.
>
> Let me know once the game page/connection is back up and I'll resume and see it through to the end.

## Run 2 — lost; `match` flipped and the model stopped

| | |
|---|---|
| Wall time | 23:11:53–23:33:27 UTC; `duration_ms` 1,297,678 (21.6 min) |
| Turns / cost | 72 / $1.63 (`total_cost_usd` 1.630063) |
| Game time | last frame received 38,266 = 21.3 game-minutes |
| Tool uses (71) | `wait` 49, `build_now` 7, `attack` 4, `train_now` 3, `set_build_priorities` 2, `set_team_priorities` 2, `scout` 2, `get_game_state` 1, `ToolSearch` 1 |
| Errors | none |
| Report block seen by the model | none of the 70 `generals` results (71 tool results in all) |
| `[BRIDGE]` lines | bound at 23:11:58; `scout` `ChinaInfantryRedguard` to `enemy_start_1`; attacks of 19 (`my_base`), 33 (`enemy_start_1`, into fog), 30 (`my_base`) and 14 (`enemy_start_1`) units |

One `get_game_state` in 71 calls: the one-call loop held for the whole match. The model's final
summary, verbatim (its "~32-33 game minutes" is a miscalculation; the frame count says 21.3):

> Match is over — `match: "lost"`. Stopping here.
>
> ## Final Summary
>
> **Result: Loss.** The match lasted roughly **32-33 game minutes** (frame 38266 at speed 1).
>
> **Main events:**
> 1. **Opening (0–8 min):** Standard China economy build — power plant, barracks, war factory, supply center, airfield. Army grew cleanly to ~25 units with tanks and infantry.
> 2. **First major assault (~8–10 min):** Enemy hit with humvees/rangers; I held, roughly even trades.
> 3. **Sustained attrition war (10–25 min):** Repeated USA attacks wore down my base. I kept reinforcing (power plants, gattling cannons, tanks) and mostly traded evenly, but each cycle a structure or two was lost (war factory, gattling cannons, supply center) while the enemy teched up through Crusader → Paladin → Avenger tanks, Patriot batteries, and Comanche helicopters.
> 4. **Turning point (~25 min):** Lost all dozers and supply trucks in one wave, collapsing my economy to 0 income with no way to rebuild. A sudden windfall of 24 artillery cannons appeared (unclear source — possibly a captured tech structure reward) but was thrown away in a blind offensive into fog and wiped out almost immediately.
> 5. **Collapse (~28–32 min):** With no economy and no army, the enemy leveled remaining structures with a Daisy Cutter superweapon strike and a 20-unit paratrooper assault, destroying the command center and finishing the base off.
>
> **Final tally:** 74 enemy units/2 buildings destroyed vs. 119 of my units/16 buildings lost.
>
> **Things that seemed wrong, confusing, or missing:**
> - The sudden appearance of 24 `ChinaArtilleryCannon` units with no corresponding order or explained source (likely a "Tech Building Capture" team reward, but the state snapshot gave no indication of *why* I suddenly had them) made it hard to judge whether committing them to an attack was sound.
> - Losing all dozers and supply trucks silently stalled the entire economy (income → 0) with no explicit alert like `power_negative` — an `economy_stalled` or `no_dozers` alert would have been useful to react faster.
> - `attack(my_base)` to recall units mid-fight didn't clearly show whether it pulled back the units that were mid-transit toward `enemy_start_1` from an earlier order, making it hard to tell if my "defend" order actually countermanded the "attack" order in flight.
> - Once cash/income hit 0, there was no tool to inspect *why* (e.g., which specific loss caused the stall) beyond inferring it from `supply_collectors:0` — a clearer root-cause hint in `alerts` would help correct course sooner.

## Run 3 — live check that the model now receives the report

On repo `f0e84d3` (no `structuredContent`), a short session with the same MCP settings and the
same command line **except `--append-system-prompt-file`** (no system prompt) ran this prompt,
verbatim:

> Use the generals tools. The game may still be loading: if a call fails or says not ready, call wait with 5 seconds and retry. Once get_game_state succeeds, call wait with 5 seconds once. Then stop and print, verbatim and complete, the full text you received as the result of that last wait call, inside a fenced code block. Do nothing else.

4 turns, $0.14 (`total_cost_usd` 0.1416316), `duration_ms`
27,018; tool uses `ToolSearch` 1, `get_game_state` 1, `wait` 1. Both `generals` results reached the
model as two text blocks, the report first:

```
China | cash 10600 | power +0 | 1 units | match ongoing
Since last look: first look of this match
Building: ChinaVehicleDozer (0%)
```

and the model then printed the `wait` result it had received, verbatim in
`run3-report-check.txt`: the report block, immediately followed (the model joined the two blocks
with no line break) by the JSON block, `match_id` 1790552622. Its report part:

```
Waited 5.2 game s (completed)
China | cash 9600 | power +0 | 1 units | match ongoing
Since last look: started ChinaPowerPlant; enemy seen: SpySatellitePing x1
Threats near base: SpySatellitePing x1
Building: ChinaVehicleDozer (71%), ChinaPowerPlant (under construction)
```

Runs 1 and 2 never saw a line like these: with `structuredContent` present, Claude Code 2.1.283
passed the model only the `structuredContent` JSON.

## Run 4 — won; `match` flipped and the model stopped

Same setup as runs 1 and 2: `-bridge -aidifficulty medium -slowmofps 30`, map Alpine Assault,
`claude -p --model sonnet`, the same `prompt.txt` as runs 1 and 2, and
`--append-system-prompt-file tools/mcp-general/prompts/general-system.md`. New this run:
`--disallowedTools Bash` — the manual's suggestion (run 1 used Bash `sleep` loops between retries
because nothing blocked it) tested for the first time. Repo `bd978b5`, engine `c859036d0` (both
later than runs 1–3's `69e0bc7`/`f0e84d3`/`684a873a3`).

| | |
|---|---|
| Wall time | `duration_ms` 874,518 (14.6 min) |
| Turns / cost | 48 / $1.20 (`total_cost_usd` 1.19575) |
| Game time | last frame received 25,609 = **853.6 game-seconds ≈ 14.2 game-minutes** at `-slowmofps 30` (frame/30) — not the "~427 game seconds" the model's own final summary claimed, which was its own unbacked estimate, not a frame count |
| Tool uses (48 total) | `wait` 29, `set_team_priorities` 5, `set_build_priorities` 3, `scout` 2, `attack` 2, `build_now` 2, `train_now` 2, `ToolSearch` 1, `get_game_state` 1 |
| Bash calls | 0 — `--disallowedTools Bash` held for the whole session |
| Errors | none; no reply timeouts |
| `[BRIDGE]` lines | bound at 17:45:18.979Z; scout to `enemy_start_1`; attacks of 33 units each at 17:50:05.618Z and 17:58:23.865Z, both to `enemy_start_1` |
| Result | `match` flipped to `won`; the model's last `wait` report read `match won`, with `Alerts: match_over`; the model stopped by itself on seeing it |

The first 33-unit assault (17:50) was thrown away for no kills against a Patriot Battery plus
Crusader tanks; the model rebuilt a larger combined-arms force and the second 33-unit assault
(17:58) broke through and ended the match. The GAME OVER screen, captured from the USA seat's view
(`-bridge` has no spectator view of the bridge player), is
[`run4-won-game-over.jpg`](run4-won-game-over.jpg) (028-17:59:41.jpg in the run's `shots/`
directory).

The model's final summary, verbatim (its "~427 game seconds" is wrong; the frame count says
853.6):

> Match is won — the second assault destroyed the last of the enemy's command structures.
>
> ## Final Summary
>
> **Result: Victory (China vs America AI)**
>
> **Duration:** ~427 game seconds ≈ 7 minutes of match time.
>
> **Main events:**
> - Opened with standard eco build (power plant → barracks → war factory → supply center), reached self-sufficient economy fast (income scaled from 1,600/min to 10,000+/min at peak).
> - Survived a series of enemy harassment waves (humvees, Comanche helicopters, Chinook air-drops, Crusader/Paladin tanks) that repeatedly picked off units, but base defenses (5 Gattling Cannons) and rebuilt tank squads held the line each time — final kill/death ratio ended roughly 64 kills vs 55 losses in our favor, plus 6 enemy buildings destroyed to our 1.
> - First massed attack (33 units) on the enemy base was premature and got wiped out by a Patriot Battery + Crusader tanks with zero kills — a costly lesson to scout/soften defenses before committing.
> - Rebuilt a much larger combined-arms force (tanks, artillery, jets, infantry) while banking a large cash surplus, then launched a second assault that broke through and ended the match in a win.
>
> **Tool/report oddities worth flagging:**
> 1. `set_team_priorities` responses are very noisy — instead of confirming just the roles I asked for (ranger/crusader_tank/etc.), it echoes back dozens of unrelated internal skirmish-script team names (Garrison P1-P8, Hard Base Expanders, H/N/E Wave Tanks, etc.) that I never requested and can't individually control. This makes it hard to verify my actual composition took effect — I had to infer success from `army.by_type` in later snapshots instead.
> 2. Army composition frequently drifted from what I set (e.g., asking for crusader_tank/tomahawk but receiving mostly ChinaTankBattleMaster/ChinaTankGattling/InfantryRedguard) — the role-to-unit mapping for China doesn't seem to reliably reflect the requested emphasis.
> 3. A sudden appearance of 24 `ChinaArtilleryCannon` units in one snapshot, then their complete disappearance in the very next snapshot, was unexplained — likely a captured/garrisoned structure or a scripted reinforcement wave, but nothing in `changes` clarified the source.
> 4. Early `under_attack` alerts sometimes fired from a scout unit dying deep in enemy territory rather than an actual base threat, with `threats_near_me` empty — worth distinguishing "your unit died somewhere" from "your base is under attack" more clearly.

A win does not stop the bridge by itself here either — the model's own tool call (seeing `match
won`) is what ended the session. Run 1's mid-match stop (game stopped answering while apparently
winning) had a different cause, still unknown: this run shows a clean win does not, on its own,
stall the `/control` channel.
