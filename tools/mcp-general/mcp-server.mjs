// SPDX-License-Identifier: GPL-3.0-or-later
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
// `ended` is the last delivered snapshot when it said won or lost: the engine leaves the match a few
// seconds after the end and then answers nothing, which must not read like a crash.
function explainControlError(message, ended) {
  if (/reply timeout/.test(message)) {
    if (ended) {
      return `The match is over: you ${ended.match}. The game stops answering after the end of a match; that is ` +
        `normal. Stop playing. To play again, the user reloads the game page. (${message})`;
    }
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

  // Casualty reports are derived HERE, from the engine's cumulative `losses`
  // counters, never from its `losses_since_last_observe`: the engine resets
  // that delta whenever it PROCESSES an observe, whether or not the reply
  // reaches us (a reply that lands after the 10 s control timeout, or never,
  // takes its delta with it). So, per match_id, keep the cumulative `losses`
  // of the last snapshot actually delivered to the caller, and deliver
  //   losses_since_last_observe = current cumulative - last delivered cumulative.
  // The first delivery of a match has no baseline and reports the match's
  // cumulative counters (the engine's counters start at 0 on map load, so
  // that is everything since the match began -- the same rule as the
  // engine's own first-observe-after-bind delta). A cancelled, failed,
  // timed-out, refused or not-ready call delivers nothing and moves nothing,
  // so the next delivered reply covers its losses. Cumulative counters never
  // decrease within a match, so a stale reply delivered after a newer one
  // (two concurrent calls finishing out of order) is clamped at 0 per key
  // and the baseline keeps the higher value: nothing negative, nothing twice.
  // `match_id` is set by the bridge on every map load to max(previous + 1,
  // wall-clock seconds), so it keeps increasing across a page reload too; a
  // new id is a new match with its own counters. A snapshot without an
  // integer match_id (an older engine) is keyed as one match, reset when a
  // counter goes down.
  const LOSS_KEYS = ['units_lost', 'buildings_lost', 'units_destroyed',
    'buildings_destroyed', 'units_built', 'buildings_built'];
  const lossBase = new Map(); // match key -> cumulative losses last delivered
  const deliveredLosses = (raw) => {
    const cur = raw.losses && typeof raw.losses === 'object' ? raw.losses : {};
    const num = (v) => (Number.isFinite(v) ? v : 0);
    const key = Number.isInteger(raw.match_id) ? raw.match_id : 'no-match-id';
    let base = lossBase.get(key);
    if (key === 'no-match-id' && base && LOSS_KEYS.some((k) => num(cur[k]) < base[k])) base = undefined;
    const delta = {}, next = {};
    for (const k of LOSS_KEYS) {
      const c = num(cur[k]), b = base ? base[k] : 0;
      delta[k] = Math.max(0, c - b);
      next[k] = Math.max(c, b);
    }
    lossBase.delete(key);           // re-insert: the Map's order is most-recent-last
    lossBase.set(key, next);
    while (lossBase.size > 8) lossBase.delete(lossBase.keys().next().value); // old matches
    return delta;
  };

  // Last raw snapshot actually DELIVERED to the caller (get_game_state's
  // result, or wait's returned `state`). Used as the baseline for `changes`;
  // a cancelled or failed call never updates it, so it keeps pointing at
  // what the caller last saw.
  //
  // Two overlapping calls (e.g. a `wait` and a `get_game_state` in flight at
  // once) can have their `control.send` replies land out of order: the
  // reply to the OLDER observe can resolve after a NEWER one already
  // delivered. Setting `lastLook = raw` unconditionally for whichever reply
  // arrives last would rewind the baseline to the older snapshot, and the
  // next delivered reply would then re-diff against it and re-report a
  // building lost between the older and newer snapshot as lost again (it
  // was already reported once, when the newer reply delivered first).
  // So: only ADVANCE `lastLook` when the incoming snapshot is not older than
  // it (a new match, or the same/greater frame, or no baseline yet); a
  // stale reply (older frame, same match) is never diffed against the
  // current (newer) baseline -- that comparison runs backwards in time and
  // is not meaningful -- it is flagged `{stale: true}` instead, and the
  // baseline is left exactly where it was.
  let lastLook = null, lastLookTab;   // lastLookTab: control.connections at that look
  const isOver = (o) => o?.match === 'won' || o?.match === 'lost';
  const isStaleLook = (raw) => !!(lastLook && raw.match_id === lastLook.match_id &&
    Number.isFinite(raw.frame) && Number.isFinite(lastLook.frame) && raw.frame < lastLook.frame);
  const isNewerLook = (raw) => !lastLook || raw.match_id !== lastLook.match_id ||
    !Number.isFinite(raw.frame) || !Number.isFinite(lastLook.frame) || raw.frame >= lastLook.frame;

  // Decorate a raw READY snapshot for delivery: diff against the last snapshot
  // the caller actually received, derive the loss delta from the cumulative
  // counters, compute alerts, then slim it. Call this only on the path that
  // returns the reply; a cancelled, failed, refused or not-ready call never
  // gets here, so both baselines keep pointing at what the caller last saw.
  const deliver = (raw) => {
    const stale = isStaleLook(raw);
    const changes = stale ? { stale: true } : computeChanges(lastLook, raw);
    const alerts = computeAlerts(raw);
    const losses_since_last_observe = deliveredLosses(raw);
    if (isNewerLook(raw)) { lastLook = raw; lastLookTab = control.connections; }
    return shapeSnapshot({ ...raw, losses_since_last_observe, changes, alerts }).view;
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
  // Shared by `wait`'s polling loop and get_game_state's delivery check.
  const isReady = (o) => !!(o && o.ready === true && Number.isFinite(o.frame));
  // The engine answers a failed op with `{accepted:false, reason}` and no
  // `ready` field (e.g. "exception in bridge op"): not a snapshot, never
  // delivered, and a wait stops on it instead of polling it until the cap.
  const isRefusal = (o) => !!(o && o.accepted === false && o.ready !== true);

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
    try {
      if (tool.name === 'wait') {
        // Game time, not wall time: under slow-mo, wall seconds are a fraction
        // of game seconds, so poll observe until the GAME clock has advanced.
        // Return the final snapshot, delivered like get_game_state's: its
        // losses_since_last_observe covers everything since the caller's last
        // delivered snapshot (derived from the cumulative counters, so every
        // internal observe is included without summing). The wall cap fits
        // generic MCP client timeouts (50s by default, injectable as
        // waitWallCapMs for tests).
        const seconds = args.seconds ?? 5;   // validated: a number in 1..30
        const FPS = 30, t0 = Date.now();
        const cancelledReply = () => {
          const cancelled = { accepted: false, completed: false, cancelled: true, wall_seconds: (Date.now() - t0) / 1000 };
          return {
            content: [
              { type: 'text', text: renderReport('wait', cancelled) },
              { type: 'text', text: JSON.stringify(cancelled) },
            ],
          };
        };
        if (signal?.aborted) return cancelledReply();
        // Poll until a ready snapshot (or a refusal), or give up at the wall cap.
        const observe = () => control.send({ op: 'observe', args: {} });
        let obs = await observe();
        while (!isReady(obs) && !isRefusal(obs) && Date.now() - t0 < waitWallCapMs) {
          if (signal?.aborted) return cancelledReply();
          await sleepAbortable(500, signal);
          if (signal?.aborted) return cancelledReply();
          obs = await observe();
        }
        if (signal?.aborted) return cancelledReply();
        if (isRefusal(obs)) {
          result = {
            accepted: false,
            completed: false,
            refused: true,
            reason: obs.reason ?? 'observe refused',
            wall_seconds: (Date.now() - t0) / 1000,
          };
        } else if (!isReady(obs)) {
          result = {
            accepted: false,
            completed: false,
            reason: 'game not ready (bridge player not bound)',
            wall_seconds: (Date.now() - t0) / 1000,
          };
        } else {
          // The first ready snapshot is the baseline for the CLOCK only.
          const matchId = obs.match_id;
          const start = obs.frame;
          let lastGood = obs; // last snapshot of THIS match
          let interrupted = null;
          // Nothing happens after the end, and the engine soon stops answering: return at once.
          while (!isOver(obs) && obs.frame - start < seconds * FPS && Date.now() - t0 < waitWallCapMs) {
            if (signal?.aborted) return cancelledReply();
            await sleepAbortable(500, signal);
            if (signal?.aborted) return cancelledReply();
            obs = await observe();
            // A match_id change or a not-ready snapshot means the match was
            // reset (or stopped) mid-wait: never build a `state` mixing two
            // matches. Nothing is delivered, so the next delivered snapshot's
            // losses cover this interval (same match) or start from the new
            // match's own counters (new match_id).
            if (!isReady(obs) || obs.match_id !== matchId) {
              if (isRefusal(obs)) interrupted = `bridge refused observe: ${obs.reason ?? 'no reason given'}`;
              else if (isReady(obs)) interrupted = 'match reset: match_id changed';
              else interrupted = 'game stopped being ready';
              break;
            }
            lastGood = obs;
          }
          if (signal?.aborted) return cancelledReply();
          if (interrupted) {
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
            result = {
              accepted: true,
              completed,
              ...(isOver(obs) ? { match_over: true } : {}),
              waited_game_seconds: (obs.frame - start) / FPS,
              wall_seconds: (Date.now() - t0) / 1000,
              frame: obs.frame,   // backward compat: top-level frame, mirrors state.frame
              state: deliver(obs),
            };
          }
        }
      } else if (tool.name === 'list_regions') {
        // One observe, discarded in shape: this reply never shows losses, and
        // since deltas are derived from cumulative counters at delivery, the
        // delta the engine reset on this observe is not lost.
        const obs = await control.send({ op: 'observe', args: {} });
        result = obs.ready !== true
          ? obs
          : { ready: true, regions: obs.map?.regions ?? [], aliases: (obs.map?.regions ?? []).filter(isRegionAlias),
              alias_owners: obs.map?.alias_owners ?? {} };
      } else {
        // Forward the validated args as the envelope's `args`; the C++ bridge
        // reads args.order / args.teams / args.target_region / args.region.
        result = await control.send({ op: tool.op, args });
        // get_game_state (the only other tool whose op is 'observe'): only a
        // ready, non-cancelled reply is delivered (gets `changes`/`alerts`/the
        // derived loss delta and moves both baselines). A refusal or a
        // not-ready reply passes through unchanged.
        if (tool.op === 'observe' && result) {
          result = (!signal?.aborted && isReady(result)) ? deliver(result) : shapeSnapshot(result).view;
        }
      }
    } catch (e) {
      // A failed send (e.g. reply timeout) delivers nothing, so neither
      // baseline moves: the next delivered reply still covers its losses.
      return {
        isError: true,
        content: [{ type: 'text', text: explainControlError(e && e.message ? e.message : String(e), 
          // A reloaded page is loading a new match, whatever the last one ended with.
          isOver(lastLook) && control.connections === lastLookTab ? lastLook : null) }],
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
    // The engine names every AI team it touched (60 and more): noise for the model, which only needs
    // to see its own request confirmed.
    if (name === 'set_team_priorities' && Array.isArray(result?.active_teams)) {
      const { active_teams, ...rest } = result;
      const missed = result.unmatched ?? [];
      result = { ...rest, set: (args?.teams ?? []).filter((t) => !missed.includes(t.unit)), teams_changed: active_teams.length };
    }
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
