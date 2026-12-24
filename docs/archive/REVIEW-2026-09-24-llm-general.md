<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Review: the LLM-general control channel (2026-09-23/24)

Three review passes over the `llm-general-mcp` branch — two before its merge into `main`
(`0c2c481`), one after — plus a line-by-line audit of every shared file it touches. This is the
feedback, what was done about it, and what a reader should take from it. The feature itself is
documented in [`LLM-GENERAL.md`](../LLM-GENERAL.md); the open items live in
[`OPEN-ITEMS.md` §LG](../OPEN-ITEMS.md).

## Verdict

**Ready, and safe for the game.** The feature is fully behind two engine flags (`-control`,
`-bridge`). A launch without them executes a handful of flag tests and nothing else: no bridge
object, no control client in the page, no `/control` endpoint, a byte-identical static export. The
third pass, whose only brief was that question, found the engine and page paths clean.

It got there through 28 findings across three passes and an audit, 23 of them fixed. Two would have hurt
ordinary players had the branch merged as it stood: **every web skirmish would have lost its human
player** (slot 0 was replaced by an AI unconditionally), and **every game paid a blocking
main-thread call per frame** for a bridge nobody asked for. One more would have broken the MCP
launch outright — the documented `EXTRA=bridge` never enabled anything and only worked because the
bridge was always on. The most useful thing the review did was to try the feature's own front
door.

## The numbers

| Pass | Scope | Found | Fixed now | Left open |
|---|---|---|---|---|
| 1 (pre-merge) | whole branch | 10 | 5 | 5 → §LG |
| 2 (pre-merge) | the fixes + rebase resolutions | 10 | 9 | 1 (deliberate design) |
| 3 (post-merge) | flag isolation; Node/tool side | 8 | 8 | 0 |
| audit | every shared file, by hand | — | 1 (`/control` always attached) | — |
| **total** | | **28** | **23** | **5 + 1** |

Plus one discovery outside the feature: a `-stress` skirmish aborts with heap corruption at logic
frame ~315 **on `main` too** — recorded as [§HEAP](../OPEN-ITEMS.md), not caused here.

## What was wrong, grouped

### Would have affected players who never turn the feature on

1. **Human slot replaced by an AI.** `77216afa5` made slot 0 of the `-file` skirmish an AI
   opponent for everyone, and the `-file` path is how a web skirmish starts. Fixed during the
   rebase: gated on `-bridge`; without it the human-slot code is the original, moved verbatim.
2. **A bridge in every game.** `ControlBridge` was created on every map load and ticked every
   rendered frame, each tick a synchronous proxy call from the game pthread to the browser main
   thread, outside the frame's try/catch. Fixed: the `-control` flag (implied by `-bridge`); no
   flag, no object, one NULL check per frame.
3. **Shared broker leaked sockets.** The branch removed `socket.destroy()` for foreign upgrade
   paths in `local-broker.mjs` so `/control` could coexist — and thereby left the **standalone**
   `broker-server.mjs` unable to close a stray upgrade ever. Fixed: `shared:true` opt-in; the
   default keeps the old behaviour.
4. **`/control` on every dev server.** Even with the flags off the endpoint accepted connections.
   Fixed: created only under the flags; a plain server exposes exactly `/mqtt` as before.
5. **`-control` in a LAN match.** The bridge writes one peer's state outside the lockstep command
   stream; one op would desync the match. Fixed: inert for any multiplayer game.

### Would have made the feature not work

6. **`EXTRA=bridge`** in every doc and in `mcp-server.mjs`. `serve-game` passes EXTRA verbatim;
   the engine wants `-bridge`. Fixed in docs; the server now exits with a clear error if the flag
   is missing instead of timing out every call.
7. **USA-only unit table.** The bridge steers the China AI; every schema-valid
   `set_team_priorities` call was rejected. The wire test passed because it sent a raw template
   name the schema does not admit, and the E2E never asserted `teams.accepted`. Fixed: the six
   logical names are roles resolved per faction (China and GLA rows added, keywords verified against
   the packed assets); the test now sends the logical name; the E2E asserts it.
8. **Stale bridge player.** `init()` never reset the bound player, so a second match steered the
   first match's index. Fixed.
9. **Oversized requests vanished.** The browser dropped anything over 8 KiB and the caller waited
   out a 10 s timeout; a request of exactly 8192 bytes lost its closing brace to the terminator.
   Fixed on both sides.
10. **Disconnect left requests hanging.** Fixed: every in-flight request rejects at once.
11. **A throwing op cost the frame.** After fix 2 moved `tick()` inside the engine-update try, a
    throw skipped that frame's update and never replied. Fixed: the op dispatch has its own
    catch and replies `{accepted:false}`; the call site has its own try.
12. **`null` as a reply killed the process.** `pending.get(null.id)` threw inside the socket
    listener. Fixed.
13. **Unbounded WebSocket buffer.** One header claiming a huge payload made the server append every
    later chunk forever. Fixed: a 1 MiB cap in a framing module now **shared** by `/mqtt` and
    `/control` (the RFC 6455 code had been copied, so a fix in one would have missed the other).
14. **No argument validation.** The low-level MCP `Server` does not check schemas;
    `wait({seconds:'soon'})` slept for NaN ms and reported success. Fixed: a small validator
    enforces every rule `tools/list` advertises.
15. **Telemetry times were HrTime tuples** under field names promising integers. Fixed, plus
    `durationMs`.

### Smaller

The engine kept dead state (`m_regionsBuilt`, `setBridgePlayerIndex`); the dev page loaded
`control.js` for every launch; the `[BRIDGE]` log filter matched any line containing "bridge";
the bridge faction was recorded even without `-bridge`; a caller's own `EXTRA` silently replaced
the tests' `-control`; the `logTags` option could have changed the static export (it does not:
defaults produce byte-identical output, verified); an unparseable oversized request got `id:null`.
All fixed.

### Left open, on purpose ([§LG](../OPEN-ITEMS.md))

Single-tab channel ownership; no reconnect after an MCP-server restart; no Origin/token check on
`/control` (a local-development posture, same as the MP relay); the `match` telemetry root span is
never ended; `observe` before the bind reads the neutral player; `-bridge` designates China for the
session; the bridge AI plays Easy against a Medium opponent by default (a deliberate choice in the
original commit, now documented as a choice).

## What the review says about the branch

- **The engineering was careful where it looked, and did not look at the seams.** The bridge's
  JSON reader is scope-aware and shadow-proof, `applied_order` is read back from the mutated list,
  the fog gate is the UI's own. But the flag that turns it all on was never tested from the
  outside, the unit table was verified against one faction's INI and used against another, and
  the `-file` bootstrap was changed for everyone to serve one test.
- **Tests that pass without touching the thing they name** ([`HARNESS-TRAPS.md`](../HARNESS-TRAPS.md)
  again): `set-team-priorities.wire` proved substring matching, not the schema; the E2E counted
  "some write accepted"; `observe.headless` had been unable to pass since a mid-branch commit
  removed the line it waits for. Two of the three are fixed; the dead one is deleted.
- **A shared helper changed for a feature must be checked in its other callers.** The broker leak
  (#3) and the copied framing (#13) are the same lesson from two sides.
- **Documentation was checked against the code, not the plan.** `EXTRA=bridge` came from the
  plan document and was never run through `serve-game`.

## Verification behind the verdict

- `scripts/ci.sh` ALL GREEN on the final tree.
- 10 unit suites, 7 wire tests, the scripted E2E under `-control` and under `-bridge`, all
  against the real GPU headless game — see [`LLM-GENERAL.md` §10](../LLM-GENERAL.md).
- A plain `node scripts/serve-game.mjs`: `/control` closed in 5 ms, `/mqtt` upgraded, page without
  `control.js`; a 90 s headless boot with no flags: zero `[BRIDGE]` lines, no errors.
- The default `gameHtml()` output compared byte-for-byte before and after.
- Every commit on both repos by `Fadi Labib <github@fadilabib.com>`, no co-author lines.

## Recommendations

1. **Before measuring a model's win rate**, decide the difficulty question (§LG last item) and run
   a full match with a human watching — none has yet (`STATUS.md`).
2. **Add the 10 unit suites to `scripts/ci.sh`.** They need no browser and no engine.
3. **Close the §LG items in this order:** observe-before-bind (`{"ready":false}`), reconnect with
   backoff, Origin check + per-launch token on `/control`, end the `match` span. Each is small; the
   first two change what a model experiences in its first minute.
4. **Track the §HEAP abort separately.** It is on `main`, under `-stress`, and the short wire
   tests will never see it; a `SAFE_HEAP=1` build names the write.
