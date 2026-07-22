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
import { TOOLS } from './tools.mjs';

// Build an MCP server whose tools forward to the given control channel.
// `control` must expose `send({op, args}) => Promise<result>` (the Task-2.2
// Node control channel, or a mock in tests).
export function createMcpServer({ control }) {
  const server = new Server(
    { name: 'mcp-general', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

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

  // tools/call — validate the name, forward one op, return the bridge reply.
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name } = req.params;
    const args = req.params.arguments ?? {};
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) {
      return { isError: true, content: [{ type: 'text', text: `unknown tool: ${name}` }] };
    }

    let result;
    try {
      if (tool.name === 'wait') {
        // No bridge op: the sim runs in real-time slow-mo the whole interval;
        // sleep, then report the current frame via a plain observe so the agent
        // can choose to just pass time. (spec A.6)
        const seconds = Math.max(1, Math.min(30, Number(args.seconds ?? 5)));
        await new Promise((r) => setTimeout(r, seconds * 1000));
        const obs = await control.send({ op: 'observe', args: {} });
        result = { accepted: true, waited_seconds: seconds, frame: obs ? obs.frame : undefined };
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
  // Configure the skirmish via env: MAP=..., EXTRA=bridge, PORT=... (Phase 4).
  const serveGame = new URL('../../scripts/serve-game.mjs', import.meta.url);
  const { control } = await import(serveGame.href);

  const server = createMcpServer({ control });
  await server.connect(new StdioServerTransport());
  console.error('[mcp-general] MCP server connected over stdio; game control channel ready');
}

// Only run main() when executed directly, not when imported by a test.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error('[mcp-general] fatal:', e);
    process.exit(1);
  });
}
