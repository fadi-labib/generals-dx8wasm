// SPDX-License-Identifier: GPL-3.0-or-later
//
// Human-via-chat control mode (Phase 6.2): turn a natural-language command
// ("build up power then push their base") into concrete tool calls, then route
// each through the SAME control path the MCP tools use. This is what powers the
// in-browser chat box (web-mp/chat.js) — a human types, this translates, the
// game executes.
//
// Implementation note (deviation from the plan's "structured-output array"):
// we use Claude's native tool-calling with the exact v1 tool schemas
// (tools.mjs) and read the resulting tool_use blocks. This constrains the output
// to {name, args} valid against each tool's inputSchema — the same guarantee a
// structured-output array would give, but it reuses the one tool contract
// instead of maintaining a second schema, and lets one utterance map to several
// tool calls (parallel tool_use). Model defaults to claude-opus-4-8.

import Anthropic from '@anthropic-ai/sdk';
import { TOOLS } from './tools.mjs';

export const TRANSLATE_SYSTEM =
  'You translate a human RTS commander\'s natural-language order into concrete ' +
  'tool calls for a Command & Conquer: Generals skirmish. Call one or more of ' +
  'the provided tools to carry out exactly what the user asked — no more, no ' +
  'less. Use get_game_state only if the user explicitly asks to look at the ' +
  'situation. For attack/scout, use a region name the user named. Do not chat; ' +
  'just call the tools.';

// Tool defs in Anthropic Messages API shape (name/description/input_schema).
const ANTHROPIC_TOOLS = TOOLS.map(({ name, description, inputSchema }) => ({
  name,
  description,
  input_schema: inputSchema,
}));

// translate(text) -> [{ name, args }, ...]
// `client` is injectable for testing (default: real Anthropic SDK, which reads
// ANTHROPIC_API_KEY / an `ant auth login` profile from the environment).
export async function translate(text, { client, model = 'claude-opus-4-8', system = TRANSLATE_SYSTEM } = {}) {
  const anthropic = client || new Anthropic();
  const resp = await anthropic.messages.create({
    model,
    max_tokens: 1024,
    system,
    tools: ANTHROPIC_TOOLS,
    tool_choice: { type: 'any' }, // must pick at least one tool
    messages: [{ role: 'user', content: text }],
  });
  return (resp.content || [])
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({ name: b.name, args: b.input || {} }));
}

// runChatCommand(text, { dispatch }) — translate, then route each call through
// `dispatch(name, args) => Promise<result>`. In the app, `dispatch` forwards to
// the MCP server / control channel (same handler the LLM-autonomous mode uses),
// so both control modes share one execution path.
export async function runChatCommand(text, { dispatch, client, model, system } = {}) {
  if (typeof dispatch !== 'function') throw new Error('runChatCommand requires a dispatch(name, args) function');
  const calls = await translate(text, { client, model, system });
  const results = [];
  for (const call of calls) {
    results.push({ call, result: await dispatch(call.name, call.args) });
  }
  return { calls, results };
}
