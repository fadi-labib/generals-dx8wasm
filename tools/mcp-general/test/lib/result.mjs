// SPDX-License-Identifier: GPL-3.0-only
// The tool result's data: the last text block (compact JSON). No
// structuredContent is sent (mcp-server.mjs no longer returns it — Claude
// Code 2.1.283 shows only structuredContent when present, hiding the
// human-readable report block); this branch is kept harmless in case some
// other result still carries it.
export function parseResult(res) {
  if (res && res.structuredContent !== undefined) return res.structuredContent;
  return JSON.parse(res.content.at(-1).text);
}
