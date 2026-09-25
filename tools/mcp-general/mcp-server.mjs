// SPDX-License-Identifier: GPL-3.0-only
//
// MCP server for the LLM General. Exposes the six v1 tools (tools.mjs) over the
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

  // tools/list — the discovery mechanism (spec Appendix B): return every tool's
  // name, description, and JSON Schema. This is the entire way the agent
  // "learns" the API.
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })),
  }));

  // The bare forwarding logic: validate the name, run one op, return the reply.
  async function dispatch(name, args) {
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
        // Return the final snapshot: its losses_since_last_observe would
        // otherwise be lost, so accumulate every internal observe's deltas
        // into the returned snapshot's losses_since_last_observe.
        // Finding C: the wall cap must fit generic MCP client timeouts (several default
        // to well under 120s), so it is 50s by default and injectable (waitWallCapMs)
        // so tests don't have to burn 50 real seconds to exercise the cap.
        const seconds = args.seconds ?? 5;   // validated: a number in 1..30
        const FPS = 30, t0 = Date.now();
        // Finding 5: seed all six keys at 0 so a capped/zero-iteration wait (the
        // inner accumulation loop below never runs) still returns every key §5
        // promises, instead of an empty object.
        const totalLosses = {
          units_lost: 0, buildings_lost: 0, units_destroyed: 0,
          buildings_destroyed: 0, units_built: 0, buildings_built: 0,
        };
        const accumulate = (delta) => {
          if (!delta) return;
          for (const [k, v] of Object.entries(delta)) totalLosses[k] = (totalLosses[k] ?? 0) + v;
        };
        // The engine can reply `ready:false` (e.g. "bound player not found")
        // WITH a finite frame (ControlBridge.cpp:757/764 send a frame on
        // every reply, ready or not) — a finite frame alone is not enough to
        // start the clock. Keep polling through both the frameless and the
        // not-yet-ready-but-framed replies until one is truly ready, or give
        // up at the wall cap without ever starting the count.
        const isReady = (o) => !!(o && o.ready === true && Number.isFinite(o.frame));
        let obs = await control.send({ op: 'observe', args: {} });
        while (!isReady(obs) && Date.now() - t0 < waitWallCapMs) {
          await new Promise((r) => setTimeout(r, 500));
          obs = await control.send({ op: 'observe', args: {} });
        }
        if (!isReady(obs)) {
          result = {
            accepted: false,
            completed: false,
            reason: 'game not ready (bridge player not bound)',
            wall_seconds: (Date.now() - t0) / 1000,
          };
        } else {
          // The first ready snapshot is the baseline for the CLOCK only. Its
          // losses_since_last_observe covers the interval since the previous observe
          // the caller saw (the bridge resets its delta on every observe, this
          // internal one included), so it IS summed in -- otherwise those losses
          // would appear in no reply and the deltas would no longer add up to the
          // cumulative `losses` counters.
          accumulate(obs.losses_since_last_observe);
          const start = obs.frame;
          while (obs.frame - start < seconds * FPS && Date.now() - t0 < waitWallCapMs) {
            await new Promise((r) => setTimeout(r, 500));
            obs = await control.send({ op: 'observe', args: {} });
            accumulate(obs && obs.losses_since_last_observe);
          }
          const completed = (obs.frame - start) >= seconds * FPS;
          result = {
            accepted: true,
            completed,
            waited_game_seconds: (obs.frame - start) / FPS,
            wall_seconds: (Date.now() - t0) / 1000,
            frame: obs.frame,   // backward compat: top-level frame, mirrors state.frame
            state: { ...obs, losses_since_last_observe: totalLosses },
          };
        }
      } else {
        // Forward the validated args as the envelope's `args`; the C++ bridge
        // reads args.order / args.teams / args.target_region / args.region.
        result = await control.send({ op: tool.op, args });
      }
    } catch (e) {
      return {
        isError: true,
        content: [{ type: 'text', text: `control channel error: ${e && e.message ? e.message : e}` }],
      };
    }
    // The observation / apply reply is one JSON object; return it as the tool
    // result's text content (spec A.1: "returned as the tool result's text").
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  }

  // tools/call — wrap dispatch() in a span (attributes per spec §12) when a
  // tracer is present; otherwise call it directly.
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name } = req.params;
    const args = req.params.arguments ?? {};
    if (!tracer) return dispatch(name, args);

    const span = tracer.startSpan(`tool.call ${name}`, undefined, childCtx());
    span.setAttribute('tool.name', name);
    span.setAttribute('actor', 'agent'); // co-op-ready: distinguishes callers in v2
    try {
      const res = await dispatch(name, args);
      span.setAttribute('tool.result', res.isError ? 'error' : 'ok');
      const text = res && !res.isError ? res.content?.[0]?.text : undefined;
      if (text) {
        try {
          const parsed = JSON.parse(text);
          if (typeof parsed.accepted === 'boolean') span.setAttribute('tool.accepted', parsed.accepted);
          if (parsed.warning) span.setAttribute('warning', String(parsed.warning)); // fog annotation
        } catch { /* result wasn't JSON; skip enrichment */ }
      }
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
