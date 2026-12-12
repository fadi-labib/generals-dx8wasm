// SPDX-License-Identifier: GPL-3.0-or-later
// Task 7 — telemetry: each MCP tools/call records a span.
// Runs tool calls with telemetry on (via an in-memory span exporter) and asserts
// a span was recorded with the spec-§12 attributes tool.name, tool.result, and
// actor (co-op-ready), plus the fog `warning` when the bridge returns one.
//
// Run: node tools/mcp-general/test/telemetry.test.mjs
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base';
import assert from 'node:assert/strict';
import { initTelemetry } from '../telemetry.mjs';
import { createMcpServer } from '../mcp-server.mjs';

const exporter = new InMemorySpanExporter();
const { tracer } = initTelemetry({ exporter });

// Mock control: attack returns a fog warning so we can assert it lands on the span.
const control = {
  send: async (msg) => {
    if (msg.op === 'attack') return { accepted: true, teams_committed: 2, target: 'center', warning: 'committing into fog' };
    return { accepted: true, echoOp: msg.op };
  },
};

const server = createMcpServer({ control, tracer });
const [clientT, serverT] = InMemoryTransport.createLinkedPair();
await server.connect(serverT);
const client = new Client({ name: 'otel-test', version: '0.0.0' }, { capabilities: {} });
await client.connect(clientT);

await client.callTool({ name: 'set_build_priorities', arguments: { order: ['power_plant'] } });
await client.callTool({ name: 'attack', arguments: { target_region: 'center' } });

const spans = exporter.getFinishedSpans();
assert.ok(spans.length >= 2, `expected >=2 tool spans, got ${spans.length}`);

const build = spans.find((s) => s.attributes['tool.name'] === 'set_build_priorities');
assert.ok(build, 'no span for set_build_priorities');
assert.equal(build.attributes['tool.result'], 'ok', 'tool.result not ok');
assert.equal(build.attributes.actor, 'agent', 'missing actor attribute');

const attack = spans.find((s) => s.attributes['tool.name'] === 'attack');
assert.ok(attack, 'no span for attack');
assert.equal(attack.attributes.warning, 'committing into fog', 'fog warning not recorded on span');

await client.close();
console.log(`PASS: telemetry — ${spans.length} tool spans recorded with tool.name / tool.result / actor (+ fog warning)`);
process.exit(0);

// Times are unix nanoseconds as integers (the field names promise it), not HrTime tuples.
{
  const { FileSpanExporter, hrToNanos } = await import('../telemetry.mjs');
  const { mkdtempSync } = await import('node:fs');
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const file = join(mkdtempSync(join(tmpdir(), 'otel-')), 'spans.ndjson');
  await new Promise((resolve) => new FileSpanExporter(file).export(spans, resolve));
  const rows = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, spans.length);
  for (const r of rows) {
    assert.equal(typeof r.startTimeUnixNano, 'number');
    assert.ok(r.endTimeUnixNano >= r.startTimeUnixNano, 'end before start');
    assert.ok(r.durationMs >= 0 && r.durationMs < 60_000, `implausible durationMs ${r.durationMs}`);
  }
  assert.equal(hrToNanos([1, 5]), 1_000_000_005);
}
