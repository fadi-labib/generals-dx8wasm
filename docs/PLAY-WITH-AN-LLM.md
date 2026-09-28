<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Play Zero Hour with an LLM — user manual

This manual takes you from nothing to a finished match in which a language model commands one army,
tells you what you will see at each stage, and says what to do about every known limitation. For
how the feature works inside, the full tool contract and the snapshot fields in depth, see
[`LLM-GENERAL.md`](LLM-GENERAL.md).

**Any model works, not only Claude.** The game is driven by an MCP server, so any MCP client that
supports tool use can connect: Claude Code, Claude Desktop, Cursor, Cline, or your own. This manual
uses Claude Code; [section 9](#9-using-another-mcp-client) has the generic config.

Contents:

1. [What you are about to do](#1-what-you-are-about-to-do)
2. [Pick a mode](#2-pick-a-mode)
3. [One-time setup](#3-one-time-setup)
4. [Register the MCP server](#4-register-the-mcp-server)
5. [Run a match, step by step](#5-run-a-match-step-by-step)
6. [What to expect while it plays](#6-what-to-expect-while-it-plays)
7. [Limitations and what to do about them](#7-limitations-and-what-to-do-about-them)
8. [Troubleshooting](#8-troubleshooting)
9. [Using another MCP client](#9-using-another-mcp-client)
10. [The pre-merge validation match](#10-the-pre-merge-validation-match)
11. [Reference: tools and signals](#11-reference-tools-and-signals)

---

## 1. What you are about to do

Three programs work together:

```
 Claude Code (the model)  ──MCP (stdio)──►  MCP server (node)  ──WebSocket /control──►  game tab (Chrome)
                                              │ also serves the game
                                              └─ http://127.0.0.1:8100/
```

- **Claude Code** runs the model and starts the MCP server for you.
- **The MCP server** (`tools/mcp-general/mcp-server.mjs`) serves the game over HTTP on localhost and
  relays the model's tool calls to the game.
- **The game tab** runs the engine in the browser. Inside it, a small bridge reads the game state
  and turns the model's orders into instructions for the game's own skirmish AI.

**The model does not click or move units.** It sets priorities and gives high-level orders
("build a war factory now", "train tanks", "attack the enemy start"). The game's built-in AI
executes them: pathing, targeting and micro stay with the engine. The AI also keeps playing on its
own between the model's turns, so a slow model never freezes its army.

A match typically lasts 20–40 minutes of real time.

## 2. Pick a mode

| You want to… | Flag | What happens |
|---|---|---|
| **Play against the model** | `-control` | You are the human player (slot 0, USA) at normal speed, with the normal HUD. The model steers the China AI against you. **Use this for the validation match.** |
| **Watch the model play** | `-bridge` | AI vs AI. The model steers the China AI; a USA AI fights it. The match runs in slow motion (8 logic fps by default) so the model keeps up. |

**`-bridge` has no spectator seat yet.** The tab shows the USA AI's raw view without a usable HUD.
A spectator overlay is planned
([`superpowers/plans/2026-09-24-llm-spectator-overlay.md`](superpowers/plans/2026-09-24-llm-spectator-overlay.md))
but not built. If you want to see and understand the match, use `-control`.

**Speed.** Under `-control` the game runs in real time: 30 game seconds pass in 30 real seconds,
whether or not the model is thinking. A model that takes 10–20 s per turn therefore reacts slowly to
fast events. That is expected; the AI underneath still defends and builds on its own.

## 3. One-time setup

### Which checkout

Until the `llm-general-v2` branch is merged, everything below must use the **worktree**:

```
~/projects/personal/generals-dx8wasm/.worktrees/llm-general-v2
```

The main checkout (`~/projects/personal/generals-dx8wasm`) does not have this work yet. After the
merge, use the main checkout and rebuild there (see [section 10](#10-the-pre-merge-validation-match), last step).

Set a shell variable so the commands below can be pasted as they are:

```bash
REPO=~/projects/personal/generals-dx8wasm/.worktrees/llm-general-v2
```

### Check whether setup is already done

```bash
ls -la "$REPO/build/wasm-engine-release/GeneralsMD/GeneralsXZH.wasm" \
       "$REPO/build/wasm-engine-release/GeneralsMD/assets.data"
git -C "$REPO/engine/GeneralsX" log -1 --format='engine %h %ci'
```

Both files must exist, and the `.wasm` must be newer than the engine commit shown. If so, skip to
[section 4](#4-register-the-mcp-server). In the worktree, `assets.data` is a symlink to the main
checkout's packed data; that is fine.

### Otherwise, build

```bash
cd "$REPO"

# the engine submodule (NOT --recursive: that clones upstream test repos this project never uses)
git submodule update --init engine/GeneralsX

# Release engine: smaller and faster, and what the MCP registration below points at (~2 min incremental)
BUILD_TYPE=Release bash scripts/build-engine.sh z_generals

# the MCP server's dependencies
(cd tools/mcp-general && npm ci)
```

Then pack **your** retail Zero Hour data into the build (never committed; about 2 GB; a few
minutes). Point `GENERALS_DATA` at the folder that holds `INIZH.big`, `MapsZH.big`, … on your
machine. `IN_GAME=1` is required, or only the menu loads and a match can never start.

```bash
GENERALS_DATA="$HOME/GeneralsX/GeneralsZH" IN_GAME=1 GX_OUT_DIR=build/wasm-engine-release \
  bash scripts/pack-assets.sh
```

Re-run the check above; both files must now exist.

You also need **Chrome or another Chromium**. Firefox and Safari do not run the game.

## 4. Register the MCP server

Register it once with Claude Code. `-s user` makes it available in every directory.

**For the validation match (you play, the model steers China):**

```bash
claude mcp remove generals -s user 2>/dev/null
claude mcp add generals -s user \
  -e PORT=8100 \
  -e 'MAP=Maps\Alpine Assault.map' \
  -e 'EXTRA=-control -aidifficulty medium' \
  -e GX_BUILD_DIR=build/wasm-engine-release \
  -- node "$HOME/projects/personal/generals-dx8wasm/.worktrees/llm-general-v2/tools/mcp-general/mcp-server.mjs"
```

**To watch AI vs AI instead**, use `-e 'EXTRA=-bridge -aidifficulty medium -slowmofps 15'`.

Check it:

```bash
claude mcp list
```

`generals` must be listed. It may show as not connected until a session starts it; that is normal,
because the server only runs while a Claude Code session is open.

What each setting does:

| Variable | Meaning |
|---|---|
| `PORT` | Where the game is served, on `127.0.0.1`. Change it if 8100 is taken. |
| `MAP` | The map to boot straight into. `Maps\Alpine Assault.map` and `Maps\Armored Fury.map` are known to work. Keep the single quotes so the backslash reaches the server. Required: without it the match never starts and every call times out. |
| `EXTRA` | Engine flags. **Must contain `-control` or `-bridge`, with the dash**, or the server exits at once with an error. Add `-aidifficulty easy\|medium\|hard` to set the AI level; set it explicitly, because the default leaves the model's AI on Easy. Add `-slowmofps N` (`1..30`) to change the `-bridge` slow-motion rate; `30` is real time. Never add `-stress` (the engine crashes after about five minutes with it). |
| `GX_BUILD_DIR` | The build tree to serve, relative to the checkout the server file lives in. `build/wasm-engine-release` for the Release build. |
| `OTEL_DISABLE` | Optional. `-e OTEL_DISABLE=1` turns off the decision trace. Otherwise every tool call is appended to `mcp-general.otel.ndjson` in the directory you start Claude Code from. |

To change mode, map or difficulty later: remove and add again.

## 5. Run a match, step by step

**Step 1. Start Claude Code** in a directory where a trace file is welcome (for example `/tmp`):

```bash
cd /tmp && claude
```

Starting the session starts the MCP server, and the MCP server starts the game server. There is no
separate command to launch the game. Inside Claude Code, type `/mcp`: `generals` must show as
connected. If it does not, see [section 8](#8-troubleshooting).

**Step 2. Open the game** in Chrome, in exactly **one** tab:

```
http://127.0.0.1:8100/
```

A second tab takes the connection away from the first.

**Step 3. Open the browser console** (F12 → Console) and wait. The match loads by itself straight
into Alpine Assault; there is no menu. After 30–90 seconds you will see lines like:

```
[BRIDGE] 258 regions derived
[BRIDGE] bound bridge player = 3 (side 'China', skirmishAI=1)
```

**Wait for the `bound bridge player` line.** Until then the model's first look at the game answers
`ready:false`. The exact player number and region count can differ. Under `-bridge` you will also
see `[BRIDGE] bridge opt-in enabled (-bridge): …` and `[BRIDGE] logic slow-mo enabled: …`.

**Step 4. Give the model its instructions.** Paste this into Claude Code:

```
Read ~/projects/personal/generals-dx8wasm/.worktrees/llm-general-v2/tools/mcp-general/prompts/general-system.md
and follow it as your instructions for this session. You are commanding the China army in a live
Command & Conquer: Generals Zero Hour skirmish through the "generals" MCP tools, against a human
player (USA). Play the match to the end: call get_game_state once to start, then loop reading the
report, issuing orders, and waiting (wait returns the new state, so you do not need to call
get_game_state again unless a wait comes back interrupted), and keep going without asking me for
permission between moves. Every few cycles, tell me in one or two lines what you see and what you
are doing. Stop when the match field is no longer "ongoing".
```

**Step 5. Allow the tools.** Claude Code asks permission the first time the model uses a
`generals` tool. Rather than clicking through nine prompts, pre-allow the whole server once, before
starting the session, by adding this to `~/.claude/settings.json` (all projects) or
`.claude/settings.json` in the directory you start Claude Code from:

```json
{ "permissions": { "allow": ["mcp__generals"] } }
```

or pass it on the command line: `claude --allowedTools mcp__generals`. If you would rather approve
each tool as it comes up, choose the option that allows it for the rest of the session at each
prompt — there are nine tools, so expect up to nine prompts in the first minutes.

**Step 6. Play.** You control USA with mouse and keyboard as in a normal skirmish. The model's
China base builds, trains and attacks. See [section 6](#6-what-to-expect-while-it-plays) for what
you should notice.

**Step 7. End.** When one side has no buildings left, the game ends. The model's next report (from
`wait` or `get_game_state`) shows `match won` or `match lost` with the `match_over` alert, and it
should stop and say so. Then end the Claude
Code session (`/exit` or Ctrl+C twice). That stops the MCP server and the game server with it.
Close the tab.

## 6. What to expect while it plays

**First 1–3 minutes.** The model calls `get_game_state`, sets build priorities (power, supply,
barracks, war factory) and team priorities, then waits. China builds its base much like a normal AI.
Its first `wait` calls may report `completed:false` while the match is still settling; that only
means less game time passed than it asked for.

**Early orders you can check on screen.**
- After `build_now` is accepted, that structure's entry in the model's `build_plan` shows
  `queued:true`, and a China dozer soon starts it.
- After `train_now` is accepted, the named team appears in `team_queue` with `priority:true`, and the
  China war factory starts that unit.
- Before a factory is finished, `train_now` is refused with "required factories/tech missing". The
  model should wait and retry, not treat it as an error.

**First contact.** When you attack China, the model's next snapshot shows `under_attack:true`,
`last_attacked_seconds_ago` near zero, and your units under `enemy.players[*].threats_near_me`. A
good model reacts with `train_now` counters, `build_now` defenses, or `attack my_base` to pull its
army home. Reactions arrive with a delay of one model turn plus the wait it chose.

**Attacks.** `attack` sends every idle combat team to a region at once (see the limitations). Expect
China to move out in one wave toward your base (`enemy_start_1` or similar), not in small groups.

**Scouting.** `scout` sends one unit. What it reveals appears in the next snapshot under `enemy`.
The model sees only what China's units can see; the rest is fog.

**What the model reads.** Every tool result is two text blocks: a short plain-text report (a
headline with faction, cash, power, unit count and `match`; then "Since last look", alerts, threats
near base, what is building), then the same data as compact JSON. Tool errors are one block of
plain text.

**How it narrates.** Every few cycles the model tells you in Claude Code what it sees and does.
Compare that with the screen: this is the main thing the validation match checks.

**Long matches.** A long session fills the model's context. Claude Code may compact the
conversation; the model then keeps playing from the summary. If it forgets the instructions, paste
the Step 4 prompt again.

## 7. Limitations and what to do about them

| Limitation | What it means for you | What to do |
|---|---|---|
| **One tab only** | A second tab takes the connection; the first stops responding. | Keep one tab. If you opened two, close the extra and reload the one you keep. |
| **Reloading the tab restarts the match** | The engine restarts from scratch. The model sees a new `match_id` and, if a `wait` was running, an `interrupted` result. | Avoid reloading mid-match. If you must, tell the model a new match started; it should re-read the state. |
| **No reconnect after an MCP server restart** | If Claude Code restarts the server, the open tab does not reconnect by itself. Every call fails. | Reload the tab (this restarts the match). |
| **No authentication on `/control`** | Any program on your machine could send orders to the game. The server listens on `127.0.0.1` only. | Do not set `HOST=0.0.0.0`. |
| **`attack` commits every idle combat team** | No "send half". The `commit` argument was removed; a call that still passes it is rejected with `invalid arguments`. | Expect all-in waves. Judge the model on timing and target, not group size. |
| **`scout` picks the first mobile unit**, not the cheapest | It may send a tank or a dozer to scout. | Note it if it happens; it is a known gap. |
| ~~**`enemy_start_N` may point at an empty or allied start**~~ **Fixed** | `enemy_start_N` now names only enemy players' starts (found from each enemy's command center; `map.alias_owners` says which player). Other starts are `start_N` (the waypoint number: `start_3` = `Player_3_Start`): empty, allied, or an enemy never found. | On a 4-start map with two players the model sees `my_base`, `enemy_start_1`, `start_3`, `start_4`. |
| **`under_attack` also reacts to allied or self damage** | Friendly fire or a unit hurting itself can light it up for a moment. | Trust `threats_near_me` for what is really at the base. |
| **`attackers_this_match` is history, not now** | It lists everyone who ever attacked China this match. | For what is happening now, use `under_attack` and `threats_near_me`. |
| **`build_plan` `built` means started, not finished** | `built:true` appears as soon as the scaffold exists; `under_construction:true` says it is still building. `queued` never clears once set. | Do not count a scaffold as usable. A refusal "already built or queued" for a destroyed building means it is still a priority; wait. |
| **Raw waypoint names are not in the snapshot** | `map.regions` only lists `my_base`, `enemy_start_N` and `start_N`. | The model calls `list_regions` if it needs a raw name. |
| **Model's AI defaults to Easy** | Without `-aidifficulty`, China's own AI is Easy, which also sets its economy handicap. | Keep `-aidifficulty medium` (as registered above) or use `hard`. |
| ~~**`won` has never been seen live**~~ **Fixed** | Both terminal states are now seen live: in headless model-driven matches (2026-09-28) `match` flipped to `lost` in one run and to `won` in another (run 4), and the model stopped by itself both times. | Nothing to do; if you want to watch it happen, [section 10](#10-the-pre-merge-validation-match) still asks for one human-watched match. |
| **The game once stopped answering mid-match** | In one headless match (run 1) every call timed out from about 9 minutes in, while China was clearly winning; the tab was alive and showed no error. A later run (run 4) reached a real `won` and kept answering, so reaching the win state is not the cause. Cause still unknown; the page's JS heap was ~2.1 GB at the time, the remaining suspect but unconfirmed. The timeout error tells the model the match may have ended or stalled, and to stop and tell you if it lasts a minute. | Look at the tab: game-over screen, or frozen? Note the time and what you saw. |
| **Units can appear with no explanation** | In one match 24 artillery units appeared with no order and nothing in the snapshot saying why. | Note it if it happens. |
| **Does `attack my_base` recall units already on the way?** | Not known: an earlier attack's units may keep going. | Watch the screen when the model pulls back. |
| **`-bridge` has no spectator view** | You watch the USA AI's raw view. | Use `-control` to see a real match. |
| **Real-time lag under `-control`** | The model reacts one turn late to fast events. | Expected. Use `-bridge` with slow motion if you want to judge pure decision quality. |
| **The `match` telemetry span never closes** | The trace file has one span per tool call, but no match summary. | Read the per-call spans in `mcp-general.otel.ndjson`. |
| **Two rare edge cases in loss accounting** | Loss deltas are keyed by `match_id`, seeded from the wall clock; they assume the clock does not jump backwards between reloads. | Nothing to do. The cumulative `losses` counters are always right. |

## 8. Troubleshooting

| You see | Do this |
|---|---|
| `generals` missing from `/mcp` in Claude Code | `claude mcp list`. If absent, redo [section 4](#4-register-the-mcp-server). If present but failing, start `claude` again and read the error in `/mcp`. |
| The server exits with `EXTRA must contain -bridge (or -control)` | Re-register with `-e 'EXTRA=-control …'`, dash included. |
| `http://127.0.0.1:8100/` does not load | The server only runs while a Claude Code session is open. Start `claude` first. If the port is busy, stop whatever uses it (`node scripts/serve-game.mjs` is a common culprit) or re-register with another `PORT`. |
| The page loads the menu, not a match | `MAP` is missing or wrong. Re-register with `-e 'MAP=Maps\Alpine Assault.map'`. |
| Every tool call: `No game tab is connected. Ask the user to open or reload the game page.` | Open or reload the game tab. |
| Every tool call: `The game tab is connected but the game did not answer within 10 s. …` | At the start: the match is still loading. Wait for the `bound bridge player` console line, then let the model retry. Mid-match, for a minute or more: look at the tab (game-over screen, frozen game). A reload restarts the match. |
| `get_game_state` returns `ready:false` | Normal before the bind. The model should `wait` and look again. |
| `wait` returns `completed:false` | Less game time passed than requested before the 50 s wall cap. Normal early on and under heavy slow motion. |
| `wait` returns `interrupted:true` | The match restarted (tab reload) or stopped. The model should call `get_game_state` before acting. |
| `set_team_priorities` → `no requested units matched any team` | Early in the match China has no team for that unit yet. Wait and retry. |
| `attack` → `no attack-role teams available` | China has no combat units yet. Wait. |
| `unknown region` | The name is not in `map.regions` (case-sensitive). Use `my_base` / `enemy_start_1`, or a name from `list_regions`. |
| Tool calls failing after Claude Code restarted the server | Reload the tab (restarts the match). |
| The model stops after a few moves and asks what to do | Reply: "keep playing until the match ends; don't ask me between moves". |
| The game tab crashes with an `Aborted(...)` heap message | Only known with `-stress`. Remove it from `EXTRA`. |

More in [`LLM-GENERAL.md` §12](LLM-GENERAL.md).

## 9. Using another MCP client

Add this to the client's MCP configuration (Claude Desktop: `claude_desktop_config.json`; Cursor:
`.cursor/mcp.json`; others: see their docs). Use the absolute path on your machine:

```json
{
  "mcpServers": {
    "generals": {
      "command": "node",
      "args": ["/home/YOU/projects/personal/generals-dx8wasm/.worktrees/llm-general-v2/tools/mcp-general/mcp-server.mjs"],
      "env": {
        "PORT": "8100",
        "MAP": "Maps\\Alpine Assault.map",
        "EXTRA": "-control -aidifficulty medium",
        "GX_BUILD_DIR": "build/wasm-engine-release"
      }
    }
  }
}
```

In JSON the backslash is doubled. Then follow [section 5](#5-run-a-match-step-by-step) from Step 2.
If the client lets you set a system prompt, paste `tools/mcp-general/prompts/general-system.md`
there instead of Step 4's "read this file" line.

The model needs tool use (function calling) and must be able to run a long agentic loop. Stronger
models play better; the tools and prompt were written for Claude.

**Unattended (headless) Claude Code.** The recorded model-driven matches ran with nobody at the
keyboard, a Chrome tab opened by a script, and this command line (the MCP config file holds the
same `generals` entry as above, with `-bridge -aidifficulty medium -slowmofps 30` in `EXTRA`):

```bash
claude -p --model sonnet --mcp-config /path/to/mcp.json --strict-mcp-config \
  --allowedTools mcp__generals \
  --append-system-prompt-file tools/mcp-general/prompts/general-system.md \
  --output-format stream-json --verbose "$(cat prompt.txt)" > claude.jsonl
```

`--verbose` is required by `claude -p` with `--output-format stream-json`. `prompt.txt` is a
Step 4-style instruction that also says to play to the end without asking
anyone; the exact text is in the evidence folder below. `--allowedTools` only pre-approves the `generals` tools; it does not take other tools away. In one
of those runs the session also used Bash (`sleep`) to wait between retries, because the user's own
Claude Code settings allowed Bash. Add `--disallowedTools Bash` if an unattended session must not
run shell commands — tested in run 4: with the flag set, the session made zero Bash calls over 48
tool uses and no reply timeouts. Details and logs:
[`superpowers/evidence/2026-09-28-headless-matches/`](superpowers/evidence/2026-09-28-headless-matches/README.md).

## 10. The pre-merge validation match

Every review of this branch asked for one full match played by a live model before merging, with a
human watching. Three unattended model-driven matches have been played (headless, 2026-09-28, see
`superpowers/RESULTS-llm-general.md`); they proved both `lost` and `won` flip and stop the model on
their own, but nobody compared the signals with the screen. This match is the check that the
signals match what is on screen.

**Play it:** follow sections 4 and 5 with the `-control` registration. Play normally; attack China
at least once so the combat signals fire, and let the match run to the end.

**Watch for these, and note what you saw:**

1. Did `match` change to `won` or `lost` when the game ended, and did the model stop? (Both have
   been seen headless; this is the first check with a human watching the screen.)
2. When you attacked, did the model report `under_attack` and name the right threats
   (`threats_near_me`) within a turn or two?
3. After a `build_now`, did the structure appear on screen, and did the model's report of
   `build_plan` (`queued`, then `built`, then `under_construction:false`) match it?
4. After a `train_now`, did the team show in `team_queue` with `priority:true` and did the unit
   come out of the war factory?
5. Did `attack` and `scout` move the units the model said they would move?
6. Anything that looked wrong or confusing, with the time it happened.

The decision trace (`/tmp/mcp-general.otel.ndjson` if you started Claude Code in `/tmp`) holds every
tool call with its arguments and result, so you can check details afterwards.

**Record it** in `docs/superpowers/RESULTS-llm-general.md` under a new heading, for example:

```markdown
## Model-driven match (<date>, repo <sha>, engine <sha>)

Mode `-control -aidifficulty medium`, map Alpine Assault, model <name>. Human: USA. Model: China.
Result: <won / lost>, after <minutes>. `match` flipped: <yes / no>. Model stopped by itself: <yes / no>.

| Signal | Matched the screen? | Notes |
|---|---|---|
| under_attack / threats_near_me | | |
| build_plan after build_now | | |
| team_queue after train_now | | |
| attack / scout | | |

Other observations: …
```

You can ask the Claude Code session that played the match to draft this from its own transcript
and the trace file; check it before committing.

**Then merge, engine first**, or `main` points at an engine commit nobody can fetch:

```bash
cd ~/projects/personal/generals-dx8wasm/.worktrees/llm-general-v2/engine/GeneralsX
git checkout wasm-build && git merge --ff-only llm-general-v2 && git push origin wasm-build
cd ~/projects/personal/generals-dx8wasm
git merge llm-general-v2 && git submodule update engine/GeneralsX && bash scripts/ci.sh && git push origin main
```

(Or merge the two pull requests on GitHub in that order.) After the merge, build the main checkout's
Release engine and point the registration back at it:

```bash
cd ~/projects/personal/generals-dx8wasm && BUILD_TYPE=Release bash scripts/build-engine.sh z_generals
claude mcp remove generals -s user
claude mcp add generals -s user -e PORT=8100 -e 'MAP=Maps\Alpine Assault.map' \
  -e 'EXTRA=-control -aidifficulty medium' -e GX_BUILD_DIR=build/wasm-engine-release \
  -- node "$HOME/projects/personal/generals-dx8wasm/tools/mcp-general/mcp-server.mjs"
```

## 11. Reference: tools and signals

**The nine tools**, all the model sees:

| Tool | What it does | How to confirm it worked |
|---|---|---|
| `get_game_state` | The fog-limited snapshot: economy, base, army, combat state, production, build plan, team queue, scouted enemies, `changes`, `alerts` | — |
| `list_regions` | The full raw waypoint/trigger name list (not in the snapshot) | — |
| `set_build_priorities` | Reorders the structures China builds next | `applied_order` in the reply; `structures` 20–30 game seconds later |
| `set_team_priorities` | Which unit roles China trains, by priority | `active_teams` in the reply; `production` later |
| `build_now` | One structure now, ahead of the plan | `build_plan` entry `queued:true` |
| `train_now` | One squad of a role now | `team_queue` entry for the named team with `priority:true` |
| `attack` | Send all idle combat teams to a region | Units move; `teams_committed` in the reply counts units, not teams (despite the name); `warning` if the target is in fog |
| `scout` | Send one unit to reveal a region | New entries under `enemy` next turn |
| `wait` | Let 1–30 game seconds pass and return the state at the end | `completed`; `interrupted` if the match reset |

**Snapshot signals worth knowing:**

| Field | Meaning |
|---|---|
| `ready` | `false` until the bridge has found China's player. |
| `changes` | What started, finished, died, is rebuilding (a destroyed GLA building's hole) and appeared since your last look — read this first. |
| `alerts` | Facts that usually need action: `under_attack`, `power_negative`, `cash_unspent`, `match_over`, `economy_stalled`, `no_builders`. |
| `match_id` | Changes when a new match starts (a restart or a tab reload). |
| `match` | `ongoing`, `won` or `lost`. |
| `self.under_attack`, `last_attacked_seconds_ago` | Whether China was hit recently, and how long ago. |
| `self.attackers_this_match` | Everyone who attacked China at any time this match. |
| `enemy.players[*].threats_near_me` | Visible enemy units near China's base now. |
| `losses`, `losses_since_last_observe` | Cumulative and since-last-look counts of units and buildings lost, destroyed and built. |
| `production` | What China's factories are building right now. |
| `build_plan[]` | Unfinished entries, plus any finished entry still `queued:true` (so a refusal can still name it): `built` (construction started), `under_construction`, `rebuilding` (a GLA rebuild hole standing in for a destroyed building), `queued` (requested as a priority). `build_plan_done` counts only the finished, unqueued entries dropped from the list. |
| `team_queue[]` | China's AI team build queue; `priority:true` means requested by `train_now` or a map script. |
| `map.regions` | Only the semantic aliases: `my_base`, `enemy_start_N` (enemy players' starts) and `start_N` (other starts: empty or allied). `map.alias_owners` names the player behind `my_base` and each `enemy_start_N`. Raw waypoint names are not in the snapshot — call `list_regions` if you need one. |

---

*Automated verification (see `superpowers/RESULTS-llm-general.md`) covers every tool and signal
under both modes with a scripted client. Three full matches played by a live model without a human
watching are recorded there (2026-09-28: one lost, one cut short by the game stopping, one won); a
match watched by a human has not been recorded yet. [Section 10](#10-the-pre-merge-validation-match)
is how to do it.*
