<!-- SPDX-License-Identifier: GPL-3.0-only -->
# LLM General — the whole story, from spike to merge (2026-07-21 → 2026-09-29)

One page that says what was built, why each step happened, how it was proven, what it cost us to
learn, and what is still open. It does not replace the detailed documents; it tells you which one
to open.

| You want | Open |
|---|---|
| How it works, the wire contract, the nine tools, testing, security | [`LLM-GENERAL.md`](LLM-GENERAL.md) |
| To play a match with a model, step by step | [`PLAY-WITH-AN-LLM.md`](PLAY-WITH-AN-LLM.md) |
| Phase-by-phase results, verification tables, the headless matches | [`superpowers/RESULTS-llm-general.md`](superpowers/RESULTS-llm-general.md) |
| The three review passes of the v1 merge | [`REVIEW-2026-09-24-llm-general.md`](REVIEW-2026-09-24-llm-general.md) |
| What is still open | [`OPEN-ITEMS.md` §LG](OPEN-ITEMS.md) |
| What it taught, what the record supports, housekeeping found | [`LESSONS-2026-09-29.md`](LESSONS-2026-09-29.md) |
| The MCP server's own README (for the model) | [`../tools/mcp-general/AGENT.md`](../tools/mcp-general/AGENT.md) |
| Evidence from the unattended matches | [`superpowers/evidence/2026-09-28-headless-matches/`](superpowers/evidence/2026-09-28-headless-matches/README.md) |

## 1. What it is

A language model commands a Zero Hour skirmish through nine MCP tools. It does not move units. It
reads a fog-limited snapshot of the match and turns the knobs of the engine's own skirmish AI
(`AISkirmishPlayer`): the build list, team priorities, attack and scout orders, and (from v2)
direct "build this now" / "train this now" orders. The AI does the pathing, targeting and micro.
Everything is opt-in behind the `-control` / `-bridge` engine flags; a normal game executes only
flag tests ([`LLM-GENERAL.md` §9](LLM-GENERAL.md)).

```
model ─MCP/stdio─▶ mcp-server.mjs ─WS /control─▶ browser tab (control.js) ─▶ ControlBridge (engine)
                     (tools, report, changes)                          observe() / apply(op)
```

## 2. Timeline

| Date | Step | Repo / engine | Documents |
|---|---|---|---|
| 2026-07-21 | Design spec, tool reference, implementation plan (spike first, 8 phases) | `55856be` … `a92feb5` | [spec](superpowers/specs/2026-07-21-llm-general-mcp-design.md), [plan](superpowers/plans/2026-07-21-llm-general-mcp.md) |
| 2026-07-21 | Phase 0 spike: can the AI's build list and team priorities be mutated at runtime? Yes, proceed | `8586036` | RESULTS "Phase 0" |
| 2026-07-21 → 23 | v1 built: bridge skeleton, `gxControl` browser singleton, Node control channel, wire tests per op, 6 MCP tools, autonomous mode + system prompt, OpenTelemetry file traces, scripted-agent E2E | `a6487e5` … `a0ee7f4` | RESULTS Phases 1–8 |
| 2026-09-23 | Two review passes, then merge of v1 into `main`; bridge made opt-in | `ce77652`, `3f9d136`, merge `0c2c481` | [review](REVIEW-2026-09-24-llm-general.md) |
| 2026-09-24 | Third review pass (flag isolation), reference docs, user manual | `b609256`, `e987b10` | LLM-GENERAL.md, PLAY-WITH-AN-LLM.md |
| 2026-09-24 | **First live match** played by a Claude Code session; China lost. The report drove v2 | RESULTS "Live match 2026-09-24" | [v2 plan](superpowers/plans/2026-09-24-llm-general-v2.md) |
| 2026-09-24 → 25 | **v2**: real combat awareness, match result, `build_now`/`train_now`, game-time `wait`, `ready:false` before bind, configurable slow motion, port fix | `4627aa0` … `c355c92` | v2 plan |
| 2026-09-25 | Four independent reviews of v2; follow-up plan; `wait` correctness (baseline, carry, cancellation, match reset), `build_plan`, `team_queue`, `match_id` | `429a50f` … `e15e5a6` | [follow-up plan](superpowers/plans/2026-09-25-llm-general-v2-followup.md), RESULTS "v2 verification" |
| 2026-09-26 → 28 | **Readable, slim tool results**: report first, changes since last look, factual alerts, `list_regions`, one-call loop | `d6393c9` … `314f852` | [tool-results plan](superpowers/plans/2026-09-26-llm-general-tool-results.md) |
| 2026-09-28 | Four unattended headless model-driven matches (one lost, one cut short, one report check, one **won**); fixes from the model's own feedback | `6a953e1` … `6e50b32` | RESULTS "Model-driven matches, headless" |
| 2026-09-28 | Final review fixes: order-safe change baseline, losses from cumulative counters, alias owners, GLA rebuild handling, unit suite in CI | `ea3e90e` … `f1912b1` | RESULTS, OPEN-ITEMS §LG |
| 2026-09-29 | **v2 merged**: engine PR first, then repo PR (§7) | merge `029c24b`; engine merge `54a4dd8d0` | this page |

Plans written but not built: the [spectator seat and overlay](superpowers/plans/2026-09-24-llm-spectator-overlay.md)
(watch a model play, panel and map overlay) and [one army, an orchestrator and specialists](superpowers/plans/2026-09-25-llm-multi-agent.md).
Both carry a note listing what changed since they were written; read it before executing either.

## 3. v1 — what shipped on 2026-09-23

- **Engine** (`ControlBridge.cpp` in the GeneralsX submodule): `observe()` returns the bound
  player's fog-limited view; `apply(op)` handles `set_build_list`, `set_team_priorities`, `attack`
  and `scout`. It ticks once per rendered frame, only under `-control`/`-bridge`.
- **Browser**: `web-mp/control.js` defines `window.gxControl` (an inbox plus the `/control`
  WebSocket); the engine polls it through `MAIN_THREAD_EM_ASM`.
- **Node**: `control-channel.mjs` (RFC 6455 framing shared with the MQTT relay, replies matched by
  id, 10 s timeout), `mcp-server.mjs` (boots `serve-game.mjs` in-process), `tools.mjs` (six tools).
- **Modes**: AI-autonomous (a model with the MCP tools and `prompts/general-system.md`) and
  human-via-chat (`nl-translator.mjs`, plain English to the same ops).
- **Telemetry**: file-based OpenTelemetry traces of every tool call.
- **Proof**: a wire test per op and a scripted-agent E2E, on the real GPU.

The reviews (28 findings, 23 fixed at once) found two defects that would have hurt players who never
enable the feature: every web skirmish would have lost its human slot, and every game paid a blocking
main-thread call per frame. Both were fixed before the merge, and isolation behind the flags was
then audited line by line.

## 4. The first live match, and what it taught us

On 2026-09-24 a live Claude Code session played China through the tools. The base was dismantled
while `self.under_attack` kept saying `false`. Causes, all confirmed in the code:

1. `under_attack`, `threats_near_me`, `production` and `army.teams` were fixed placeholders. The
   model had no attack signal and could only diff snapshots by hand.
2. The priority tools nudge, they do not command. `accepted:true` meant "recorded", never "the AI
   acted". There was no way to tell queued from ignored.
3. After a session fork the MCP server stayed alive as an orphan and held port 8100, so the next
   session could not bind. The HTTP server kept Node running after stdin closed.

Lessons the session wrote down: do not trust a signal you have not sanity-checked, match the poll
cadence to the AI's decision latency, diff snapshots explicitly, and give a writing subagent
exclusive control. Those became the v2 plan.

## 5. v2 — situational awareness and honest outcomes

| Area | What changed |
|---|---|
| Combat awareness | Real `under_attack`, `attackers_this_match` (enemies only; friendly fire and self-damage are filtered at the `setAttackedBy` call site), per-match loss counters, all read from state the engine already tracks |
| Match result | `match` is `ongoing`, `won` or `lost` (victory conditions); the model can stop by itself |
| Orders that act | `build_now` (queue-jumps the AI's build list, refuses honestly when already built or queued) and `train_now` (queues a team with priority); `accepted` now says what it means |
| Honest state | `build_plan` (with `built` = construction started and `under_construction`), `team_queue`, `production`, `match_id` (reload-safe) |
| Readiness | `observe` answers `{"ready":false,"reason":...}` until the bridge binds a player, so nothing reads the neutral player's data |
| Time | `wait` counts game time from a baseline, returns the final snapshot, is interrupted by a match reset or lost readiness, honours cancellation, and carries consumed loss deltas across replies keyed by `match_id` |
| Pace | Slow motion is configurable: `-slowmofps N` |
| Regions | Semantic names (`my_base`, `enemy_start_N`) resolved per player, `start_N` and alias owners handled, raw names reachable through `list_regions` |
| Robustness | The MCP server exits with its client so an orphan never holds the port |
| GLA | A rebuild hole in the build list reads as built and under construction, and a rebuild step never reads as started |

## 6. Tool results the model can actually read (2026-09-26 → 28)

Every successful result is two text blocks: a short plain-text **report** first, then compact JSON.
The report carries `changes` since the last look and six factual `alerts` (including
`economy_stalled` and `no_builders`, named after the model's own request). The snapshot is slim:
alias-only `map.regions`, only the unfinished part of `build_plan`, no `army.teams`. One `wait`
call returns the state, so the loop is one call per decision (2 before). The largest
`get_game_state` JSON went from 6,495 to 2,615 bytes.

**A finding that changed the design.** The first version returned `structuredContent` beside the
text. Claude Code 2.1.283 then passes the model only that (as a JSON string) and drops the text
blocks, so the model never saw the report in two full matches. The server no longer sets
`structuredContent`; a 27-second check (run 3) confirmed both blocks arrive, report first.

## 7. Matches played by a model, unattended (2026-09-28)

Headless `claude -p --model sonnet`, no human at the keyboard, the nine tools pre-allowed, the
shipped system prompt as brief. China (bridge) against America (skirmish AI, Medium), Alpine
Assault, `-bridge -aidifficulty medium -slowmofps 30`.

| Run | Repo / engine | Outcome | Game time | Notes |
|---|---|---|---|---|
| 1 | `69e0bc7` / `684a873a3` | Cut short | ~8.3 min | China was winning when the game stopped answering (`reply timeout` on every call). Cause unknown. The tab was alive with a ~2.1 GB JS heap, so memory is the suspect and nothing more |
| 2 | `69e0bc7` / `684a873a3` | **Lost** | ~21.3 min | China lost all dozers and supply trucks in one wave and its income fell to 0. `match` flipped to `lost` and the model stopped by itself. First live proof of the `lost` state |
| 3 | `f0e84d3` | Report check | 27 s | Confirmed the report reaches the model once `structuredContent` is gone |
| 4 | `bd978b5` / `c859036d0` | **Won** | ~14.2 min | 48 tool calls, no Bash (`--disallowedTools Bash`), $1.20. The second 33-unit assault broke through. The `wait` report read `match won` with `Alerts: match_over` and the model stopped by itself. First live proof of `won` |

Run 4 also ruled out "reaching the win state kills the control channel" as the cause of run 1: the
bridge kept answering after `won`. The models' own estimates of game time were wrong in every run
(unbacked guesses), so durations above come from the last frame received.

**Feedback the models gave in their final turns, and what became of it:** a distinct error for
"still loading" versus "connection lost" (the timeout error now explains loading, ended and stalled
and gives a retry rule); the enemy command center's destruction was easy to miss (destroyed counts
are now in the report); silent economy collapse (the `economy_stalled` and `no_builders` alerts).
Still open from run 2: an unexplained windfall of 24 `ChinaArtilleryCannon`, and whether
`attack my_base` recalls units already in transit.

## 8. Verification state at the merge

- **Unit suite** (`tools/mcp-general`, engine-free): **85 tests, all passing**, run in CI
  (`scripts/ci.sh`, including an empty-list check so a glob that matches nothing fails).
- **Wire tests** (built engine, headless Chrome, real GPU): attack, bridge-player, build-now,
  build-plan, combat-awareness, lifecycle, match-state, observe, opponent, production, ready,
  regions (2- and 4-start), scout, set-build-list, set-team-priorities, train-now. All pass, one at
  a time, in the foreground. `match-state` is documented-acceptable as a skip when the match does
  not end inside its 20-minute limit.
- **Scripted E2E** under both `-control` and `-bridge`: passing.
- **Live matches:** `won` and `lost` both seen (§7).
- **Isolation:** a flag-less 90-second boot probe shows zero bridge lines and no aborts.

## 9. The merge (2026-09-29)

| Step | Result |
|---|---|
| Engine PR `fadi-labib/GeneralsX#1` (`llm-general-v2` → `wasm-build`, 20 commits), merge commit | `54a4dd8d0` |
| Repo PR `fadi-labib/generals-dx8wasm#1` (`llm-general-v2` → `main`, 70 commits), merge commit | `029c24b` |
| Engine submodule pointer on `main` | `c0bb62e13` (the engine PR's head, reachable from `wasm-build`) |
| Main checkout | fetched, rebased, `npm ci` in `tools/mcp-general`, Release engine rebuilt (`BUILD_TYPE=Release scripts/build-engine.sh z_generals`) |
| Assets | `build/wasm-engine-release/GeneralsMD/assets.{data,js}` link to the pack in `build/wasm-engine` (never committed) |
| MCP registration | `generals`, user scope, `PORT=8100`, `MAP=Maps\Alpine Assault.map`, `EXTRA=-control -aidifficulty medium`, `GX_BUILD_DIR=build/wasm-engine-release`, server file in the main checkout |

Engine first, then repo, because the repo's submodule pointer must name a commit that exists on the
engine's shared branch.

## 10. Still open

- **A human-watched match.** Nobody has watched a model play a whole match and compared
  `under_attack`, `threats_near_me` and `build_plan` with the screen. Steps: [`PLAY-WITH-AN-LLM.md` §10](PLAY-WITH-AN-LLM.md).
- **Run 1's mid-match silence.** Cause unknown; the win path is ruled out; heap pressure is the
  suspect. [`OPEN-ITEMS.md` §LG](OPEN-ITEMS.md).
- **Model oddities**: the 24 artillery cannons, `attack` recall semantics, and the other items in §LG.
- **From the v1 review, still open:** one tab owns the channel, no reconnect after an MCP restart,
  no auth on `/control`, the per-match trace span never ends, `-bridge` designates China for the whole
  session, and the bridge AI plays Easy against a Medium opponent by default.
- **Unbuilt plans:** spectator seat and overlay; orchestrator with specialists.

## 11. Working rules that held up

- Wire and E2E tests run in the foreground with a timeout, one at a time, never with `-stress`
  (which aborts with heap corruption around logic frame 315 on `main` too, [§HEAP](OPEN-ITEMS.md)).
- Never `git stash` in this repo. Always fetch and rebase the repo and the engine submodule before a change.
- One-line const getters in the shared engine headers are acceptable for bridge reads
  (`Player::getAIPlayer()` is one).
- Commits are authored `Fadi Labib <github@fadilabib.com>`, with no AI attribution.
- `gh` is on the work account by default; the private repos need the `fadi-labib` account
  (`gh auth switch --user fadi-labib`).
