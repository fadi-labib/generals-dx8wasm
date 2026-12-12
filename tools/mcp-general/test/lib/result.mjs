// SPDX-License-Identifier: GPL-3.0-or-later
// The tool result's data: the last text block (compact JSON), always — never
// structuredContent. mcp-server.mjs no longer sends structuredContent
// (Claude Code 2.1.283 shows only structuredContent when present, hiding the
// human-readable report block), and reading it here too would let a stray
// structuredContent make a test pass without exercising the real two-block
// path.
export function parseResult(res) {
  return JSON.parse(res.content.at(-1).text);
}
