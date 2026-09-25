// SPDX-License-Identifier: GPL-3.0-only
// The tool result's data: structuredContent, or the last text block (compact JSON).
export function parseResult(res) {
  if (res && res.structuredContent !== undefined) return res.structuredContent;
  return JSON.parse(res.content.at(-1).text);
}
