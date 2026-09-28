// SPDX-License-Identifier: GPL-3.0-only
//
// MCP server for the LLM General. Exposes the nine v2 tools (tools.mjs) over the
// Model Context Protocol; every tools/call validates the tool name, then
// forwards one control-channel op to the running game via `control.send({op,
// args})` and returns the bridge's JSON reply as the tool result. This is the
// piece any MCP client (Claude Desktop / Claude Code / the Phase 6 chat mode)
// connects to.
//
// Architecture: an MCP client launches this file over stdio. On startup it
// imports scripts/serve-game.mjs, which starts the game's HTTP server + the
// /control WebSocket endpoint IN THIS PROCESS and exports the Node-side
// `control` channel. The user opens the printed URL in a browser (which
// connects to /control); tool calls then drive that game tab. Because MCP's
// stdio transport owns stdout for JSON-RPC, serve-game's console.log is routed
// to stderr before it is imported (see the entrypoint below).
//
// Testability: createMcpServer({control}) takes the control channel as a
// dependency so tests can inject a mock (no game/browser needed) — see
// test/tools-list.test.mjs and test/tools-forward.test.mjs.

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { pathToFileURL } from 'node:url';
import { trace, context } from '@opentelemetry/api';
import { TOOLS } from './tools.mjs';
import { validateArgs } from './validate.mjs';
import { shapeSnapshot, isRegionAlias } from './view.mjs';
import { computeChanges, computeAlerts } from './changes.mjs';
import { renderReport } from './report.mjs';

// A `control.send` failure surfaces a wire-level message from
// control-channel.mjs (`control channel: reply timeout (id=…, op=…)` or
// `control channel: no browser connected`) that does not tell the model
// whether the game is merely slow or has actually stopped. A live match
// showed the model unable to distinguish "still loading" from "the game
// stopped answering" from that raw text alone (docs/OPEN-ITEMS.md §LG,
// 2026-09-28). Explain the two real failure modes in plain language, with the
// original wire message kept at the end in parentheses for debugging; any
// other control-channel error (e.g. "browser disconnected") keeps the old
// plain shape.
function explainControlError(message) {
  if (/reply timeout/.test(message)) {
    return 'The game tab is connected but the game did not answer within 10 s. The match may ' +
      'still be loading, may have ended (game-over screen), or the game may have stalled. Call ' +
      'get_game_state again in a few seconds; if it keeps timing out for a minute, stop and tell ' +
      `the user. (${message})`;
  }
  if (/no browser connected/.test(message)) {
    return `No game tab is connected. Ask the user to open or reload the game page. (${message})`;
  }
  return `control channel error: ${message}`;
}

// Build an MCP server whose tools forward to the given control channel.
// `control` must expose `send({op, args}) => Promise<result>` (the Task-2.2
// Node control channel, or a mock in tests). Optional `tracer` (Phase 7) records
// one OpenTelemetry span per tools/call, child of a per-match root span.
export function createMcpServer({ control, tracer, waitWallCapMs = 50_000 } = {}) {
  const server = new Server(
    { name: 'mcp-general', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  // A single root span represents the match; each tools/call is a child of it
  // (spec §12). Created lazily on the first tool call, when telemetry is on.
  let matchSpan = null;
  const childCtx = () => {
    if (!tracer) return undefined;
    if (!matchSpan) matchSpan = tracer.startSpan('match');
    return trace.setSpan(context.active(), matchSpan);
  };

  // Server-level carry-over: losses_since_last_observe deltas that were
  // consumed by an internal observe (inside `wait`, or by an observe-based
  // tool whose own reply got cancelled or errored) but never delivered in any
  // reply. The bridge resets its delta on every observe, so those losses
  // exist nowhere else; keep them here and fold them into the next READY
  // reply of the same match.
  //
  // "Same match" is the engine's match_id, sent on every observe reply (ready
  // or not). The bridge sets it on every map load to max(previous + 1,
  // wall-clock seconds), so it keeps increasing across a page reload too
  // (which restarts the engine while this server lives on) -- assuming the
  // wall clock does not step backwards between reloads. Hence:
  //   - addCarry with the carry's own id merges (sums), in any order;
  //   - a different id: the higher id wins, the lower one is dropped;
  //   - a ready reply with the same id receives the carry; a reply with a
  //     higher id (ready or not) drops it; a not-ready reply with the same id,
  //     or a reply with a lower id, leaves it pending.
  // A snapshot without an integer match_id (an older engine) cannot be tied
  // to a match: its deltas are never carried and it never receives a carry.
  let carryLosses = null; // { delta: {...}, matchId: N } | null

  // Last raw snapshot actually DELIVERED to the caller (get_game_state's
  // result, or wait's returned `state`). Used as the baseline for `changes`;
  // a cancelled or failed call never updates it, so it keeps pointing at
  // what the caller last saw.
  let lastLook = null;

  // Decorate a raw ready snapshot for delivery: diff against the last snapshot
  // the caller actually received, compute alerts, then slim it. Call this only
  // on the path that returns the reply; a cancelled or failed call never gets
  // here, so the baseline keeps pointing at what the caller last saw.
  const deliver = (raw) => {
    const changes = computeChanges(lastLook, raw);
    const alerts = computeAlerts(raw);
    lastLook = raw;
    return shapeSnapshot({ ...raw, changes, alerts }).view;
  };
  const hasId = (id) => Number.isInteger(id);
  const addCarry = (delta, matchId) => {
    if (!delta || !hasId(matchId)) return;
    if (carryLosses && carryLosses.matchId > matchId) return;           // older match: drop the incoming
    if (!carryLosses || carryLosses.matchId < matchId) carryLosses = { delta: {}, matchId }; // newer match wins
    for (const [k, v] of Object.entries(delta)) carryLosses.delta[k] = (carryLosses.delta[k] ?? 0) + v;
  };
  // Return the carry if `reply` should receive it (and clear it), per the
  // rules above; otherwise null (the carry is dropped or kept as they say).
  const takeCarryFor = (reply) => {
    if (!carryLosses || !reply || !hasId(reply.match_id)) return null;
    if (reply.match_id > carryLosses.matchId) { carryLosses = null; return null; } // stale: drop
    if (reply.match_id < carryLosses.matchId || !isReady(reply)) return null;       // keep pending
    const { delta } = carryLosses;
    carryLosses = null;
    return delta;
  };

  // tools/list — the discovery mechanism (spec Appendix B): return every tool's
  // name, description, and JSON Schema. This is the entire way the agent
  // "learns" the API.
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({
      name,
      description,
      inputSchema,
      annotations,
    })),
  }));

  // An abortable version of the 500ms inter-poll sleep: resolves early (no
  // throw -- the caller just checks signal.aborted and stops) if `signal`
  // fires first, so a cancelled wait doesn't sit out the rest of the sleep
  // before noticing it should stop.
  const sleepAbortable = (ms, signal) => new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    const onAbort = () => { cleanup(); resolve(); };
    function cleanup() { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }
    signal?.addEventListener('abort', onAbort, { once: true });
  });

  // The engine can reply `ready:false` (e.g. "bound player not found") WITH a
  // finite frame (ControlBridge.cpp:757/764 send a frame on every reply,
  // ready or not) -- a finite frame alone does not mean the match is ready.
  // Shared by `wait`'s polling loop and the carry-over delivery check above
  // (only deliver the carry into a reply that is actually ready).
  const isReady = (o) => !!(o && o.ready === true && Number.isFinite(o.frame));

  // The bare forwarding logic: validate the name, run one op, return the
  // reply. `signal` (from tools/call's `extra.signal`) fires when the client
  // sends notifications/cancelled; `wait`'s poll loop checks it before every
  // observe and treats it as "stop now, don't deliver a result".
  async function dispatch(name, args, signal) {
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) {
      return { isError: true, content: [{ type: 'text', text: `unknown tool: ${name}` }] };
    }
    // Enforce the contract tools/list advertises. The low-level Server does not, and the
    // engine's parser should never be the first thing to see a malformed request.
    const problems = validateArgs(tool.inputSchema, args);
    if (problems.length) {
      return { isError: true, content: [{ type: 'text', text: `invalid arguments for ${name}: ${problems.join('; ')}` }] };
    }
    let result;
    // Losses this call has taken out of the carry or consumed from the bridge
    // but not yet handed to a reply or back to the carry. Every exit path
    // must settle it; the catch below puts it back if a send throws.
    let owed = null; // { delta, matchId } | null
    try {
      if (tool.name === 'wait') {
        // Game time, not wall time: under slow-mo, wall seconds are a fraction
        // of game seconds, so poll observe until the GAME clock has advanced.
        // Return the final snapshot, with losses_since_last_observe replaced by
        // the sum of every internal observe's delta (the bridge resets it on
        // each one). The wall cap fits generic MCP client timeouts (50s by
        // default, injectable as waitWallCapMs for tests).
        const seconds = args.seconds ?? 5;   // validated: a number in 1..30
        const FPS = 30, t0 = Date.now();
        // All six keys start at 0 so a capped/zero-iteration wait still
        // returns every key §5 promises.
        const totalLosses = {
          units_lost: 0, buildings_lost: 0, units_destroyed: 0,
          buildings_destroyed: 0, units_built: 0, buildings_built: 0,
        };
        const accumulate = (delta) => {
          if (!delta) return;
          for (const [k, v] of Object.entries(delta)) totalLosses[k] = (totalLosses[k] ?? 0) + v;
        };
        const cancelledReply = () => {
          const cancelled = { accepted: false, completed: false, cancelled: true, wall_seconds: (Date.now() - t0) / 1000 };
          return {
            content: [
              { type: 'text', text: renderReport('wait', cancelled) },
              { type: 'text', text: JSON.stringify(cancelled) },
            ],
          };
        };
        // Hand the accumulated totals back to the carry (cancel, interruption).
        const carryTotals = () => { addCarry(totalLosses, owed?.matchId); owed = null; };
        // Nothing to deliver to: don't consume a delta into the void.
        if (signal?.aborted) return cancelledReply();
        // Poll until a ready snapshot, or give up at the wall cap. A
        // not-ready reply carries no losses, but its match_id still counts:
        // if it is already a newer match, the pending carry is stale and is
        // dropped (takeCarryFor), whether or not a cancel follows.
        const pollReady = async () => {
          const o = await control.send({ op: 'observe', args: {} });
          if (!isReady(o)) takeCarryFor(o);
          return o;
        };
        let obs = await pollReady();
        while (!isReady(obs) && Date.now() - t0 < waitWallCapMs) {
          if (signal?.aborted) return cancelledReply();
          await sleepAbortable(500, signal);
          if (signal?.aborted) return cancelledReply();
          obs = await pollReady();
        }
        // A cancel can land during that last observe: carry its delta.
        if (signal?.aborted) {
          if (isReady(obs)) addCarry(obs.losses_since_last_observe, obs.match_id);
          return cancelledReply();
        }
        if (!isReady(obs)) {
          result = {
            accepted: false,
            completed: false,
            reason: 'game not ready (bridge player not bound)',
            wall_seconds: (Date.now() - t0) / 1000,
          };
        } else {
          // The first ready snapshot is the baseline for the CLOCK only: its
          // delta covers the interval since the previous observe and IS summed
          // in, as is any pending carry of this same match.
          const matchId = obs.match_id;
          const start = obs.frame;
          owed = { delta: totalLosses, matchId };
          accumulate(obs.losses_since_last_observe);
          accumulate(takeCarryFor(obs));
          let lastGood = obs; // last snapshot of THIS match
          let interrupted = null;
          while (obs.frame - start < seconds * FPS && Date.now() - t0 < waitWallCapMs) {
            // Stop promptly on cancellation; the consumed totals go to the carry.
            if (signal?.aborted) { carryTotals(); return cancelledReply(); }
            await sleepAbortable(500, signal);
            if (signal?.aborted) { carryTotals(); return cancelledReply(); }
            obs = await control.send({ op: 'observe', args: {} });
            // A match_id change or a not-ready snapshot means the match was
            // reset (or stopped) mid-wait: never build a `state` mixing two
            // matches. Same handling whether or not a cancel landed meanwhile:
            // the old totals go to the carry under the old id, and on a reset
            // the new snapshot's own delta (the new match's first, the bridge
            // cleared its baseline on map load) goes in under the new id --
            // the higher id wins, so the old totals are dropped. After a
            // not-ready snapshot they stay pending: delivered if this match
            // resumes, dropped once a newer match replies.
            if (!isReady(obs) || obs.match_id !== matchId) {
              carryTotals();
              if (isReady(obs)) {
                addCarry(obs.losses_since_last_observe, obs.match_id);
                interrupted = 'match reset: match_id changed';
              } else {
                interrupted = 'game stopped being ready';
              }
              break;
            }
            accumulate(obs.losses_since_last_observe);
            lastGood = obs;
            if (signal?.aborted) { carryTotals(); return cancelledReply(); }
          }
          if (interrupted) {
            if (signal?.aborted) return cancelledReply();
            result = {
              accepted: false,
              completed: false,
              interrupted: true,
              reason: interrupted,
              waited_game_seconds: (lastGood.frame - start) / FPS,
              wall_seconds: (Date.now() - t0) / 1000,
            };
          } else {
            const completed = (obs.frame - start) >= seconds * FPS;
            owed = null; // delivered in this reply
            result = {
              accepted: true,
              completed,
              waited_game_seconds: (obs.frame - start) / FPS,
              wall_seconds: (Date.now() - t0) / 1000,
              frame: obs.frame,   // backward compat: top-level frame, mirrors state.frame
              state: deliver({ ...obs, losses_since_last_observe: totalLosses }),
            };
          }
        }
      } else if (tool.name === 'list_regions') {
        // One observe, discarded in shape: this reply never shows losses, so
        // its delta always goes to the carry (same match_id bookkeeping as
        // get_game_state) whether or not the client already cancelled --
        // there is no "merge into this reply" path to take instead.
        const obs = await control.send({ op: 'observe', args: {} });
        if (isReady(obs)) addCarry(obs.losses_since_last_observe, obs.match_id);
        result = obs.ready !== true
          ? obs
          : { ready: true, regions: obs.map?.regions ?? [], aliases: (obs.map?.regions ?? []).filter(isRegionAlias) };
      } else {
        // Forward the validated args as the envelope's `args`; the C++ bridge
        // reads args.order / args.teams / args.target_region / args.region.
        result = await control.send({ op: tool.op, args });
        // get_game_state (the only other tool whose op is 'observe'): deliver
        // any carry into this reply per the match_id rules. If the client
        // already cancelled this call, the SDK discards the reply, so leave
        // the carry alone and add this call's own delta to it instead.
        if (tool.op === 'observe' && result) {
          if (signal?.aborted) {
            if (isReady(result)) addCarry(result.losses_since_last_observe, result.match_id);
          } else {
            // Taken only after the send succeeded, and merged synchronously:
            // a failed send leaves the carry untouched.
            const carry = takeCarryFor(result);
            if (carry) {
              const merged = { ...(result.losses_since_last_observe ?? {}) };
              for (const [k, v] of Object.entries(carry)) merged[k] = (merged[k] ?? 0) + v;
              result = { ...result, losses_since_last_observe: merged };
            }
          }
          // Slim the snapshot for the caller only after carry/loss merging
          // above (which reads losses_since_last_observe on the raw shape).
          // Only a ready, non-cancelled reply gets `changes`/`alerts` and
          // moves the `changes` baseline.
          result = (!signal?.aborted && isReady(result)) ? deliver(result) : shapeSnapshot(result).view;
        }
      }
    } catch (e) {
      // A failed send (e.g. reply timeout): put back whatever this call had
      // taken from the carry or consumed, so the next reply still sees it.
      if (owed) addCarry(owed.delta, owed.matchId);
      return {
        isError: true,
        content: [{ type: 'text', text: explainControlError(e && e.message ? e.message : String(e)) }],
      };
    }
    // The observation / apply reply is one JSON object; the first text block
    // is a short human-readable report of it (report.mjs), the second the
    // compact JSON itself (spec A.1: "returned as the tool result's text").
    // Deliberately no `structuredContent`: no outputSchema is declared, so it
    // is optional, and Claude Code 2.1.283 passes the model ONLY
    // structuredContent (as a JSON string) when it is present, dropping the
    // text blocks entirely -- which silently hid the report in a live match
    // (0 of 71 tool results showed report text; see docs/LLM-GENERAL.md
    // "Result format" and RESULTS-llm-general.md 2026-09-28).
    // renderReport is a best-effort summary; it must never be the reason a
    // call fails. A reply shape it does not expect (a bridge error reply
    // list_regions never anticipated, or any future renderer bug) still
    // must reach the model as a normal tool result -- the JSON block always
    // has the real data.
    let report;
    try {
      report = renderReport(name, result);
    } catch {
      report = 'Could not summarise this reply; the data is below.';
    }
    return {
      content: [
        { type: 'text', text: report },
        { type: 'text', text: JSON.stringify(result) },
      ],
    };
  }

  // tools/call — wrap dispatch() in a span (attributes per spec §12) when a
  // tracer is present; otherwise call it directly.
  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const { name } = req.params;
    const args = req.params.arguments ?? {};
    const signal = extra?.signal;
    if (!tracer) return dispatch(name, args, signal);

    const span = tracer.startSpan(`tool.call ${name}`, undefined, childCtx());
    span.setAttribute('tool.name', name);
    span.setAttribute('actor', 'agent'); // co-op-ready: distinguishes callers in v2
    try {
      const res = await dispatch(name, args, signal);
      span.setAttribute('tool.result', res.isError ? 'error' : 'ok');
      try {
        const parsed = !res.isError ? JSON.parse(res.content.at(-1).text) : undefined;
        if (parsed) {
          if (typeof parsed.accepted === 'boolean') span.setAttribute('tool.accepted', parsed.accepted);
          if (parsed.warning) span.setAttribute('warning', String(parsed.warning)); // fog annotation
        }
      } catch { /* result wasn't JSON; skip enrichment */ }
      return res;
    } finally {
      span.end();
    }
  });

  return server;
}

// Entrypoint: run this file directly (as an MCP client would over stdio).
async function main() {
  // MCP stdio uses stdout for the JSON-RPC stream — anything else on stdout
  // corrupts it. serve-game.mjs (and the local broker) log via console.log;
  // route those to stderr BEFORE importing it so the protocol stays clean.
  console.log = (...a) => console.error(...a);

  // Boot the game HTTP server + /control endpoint in-process and grab the
  // Node-side control channel. Requires a built engine (build/wasm-engine).
  // Configure the skirmish via env: MAP=..., EXTRA=-bridge, PORT=... (Phase 4).
  const serveGame = new URL('../../scripts/serve-game.mjs', import.meta.url);
  const { control } = await import(serveGame.href);
  if (!control) {
    // serve-game only opens /control when the engine will read it. Failing here beats
    // a server that connects, then times out every tool call.
    console.error('[mcp-general] fatal: EXTRA must contain -bridge (or -control); got',
      JSON.stringify(process.env.EXTRA || ''), '-- see docs/LLM-GENERAL.md');
    process.exit(2);
  }

  // File-based OpenTelemetry (spec §12): one span per tool call → $OTEL_FILE
  // (default ./mcp-general.otel.ndjson). Set OTEL_DISABLE=1 to turn it off.
  let tracer;
  if (!process.env.OTEL_DISABLE) {
    const { initTelemetry } = await import(new URL('./telemetry.mjs', import.meta.url).href);
    ({ tracer } = initTelemetry({ filePath: process.env.OTEL_FILE }));
    console.error(`[mcp-general] telemetry -> ${process.env.OTEL_FILE || 'mcp-general.otel.ndjson'}`);
  }

  const server = createMcpServer({ control, tracer });
  await server.connect(new StdioServerTransport());
  console.error('[mcp-general] MCP server connected over stdio; game control channel ready');

  // An MCP stdio server lives exactly as long as its client. On client disconnect, close the
  // MCP transport and exit the process; exiting is what releases the game's HTTP port.
  // serve-game's HTTP server is not ours to close and does not need a graceful drain.
  let closing = false;
  const shutdown = (why) => {
    if (closing) return;
    closing = true;
    console.error(`[mcp-general] ${why}; shutting down`);
    server.close().catch(() => {});   // best-effort close of MCP transport
    // Fallback: if server.close() stalls, exit anyway to free the port (live match, 2026-09-24).
    setTimeout(() => process.exit(0), 1000).unref();
    process.exit(0);
  };
  process.stdin.on('end', () => shutdown('client closed stdin'));
  process.stdin.on('close', () => shutdown('client closed stdin'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

// Only run main() when executed directly, not when imported by a test.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error('[mcp-general] fatal:', e);
    process.exit(1);
  });
}
