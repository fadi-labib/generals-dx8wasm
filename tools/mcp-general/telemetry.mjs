// SPDX-License-Identifier: GPL-3.0-or-later
//
// File-based OpenTelemetry for the LLM General MCP server (spec §12). Emits one
// span per tools/call (child of a per-match root span), so a full match's
// decision trace is recorded to a local file — no running collector required.
//
// initTelemetry() returns { tracer, provider, exporter, shutdown }. By default it
// writes NDJSON spans to $OTEL_FILE (or ./mcp-general.otel.ndjson). Tests inject
// an InMemorySpanExporter instead (see test/telemetry.test.mjs). A real OTLP →
// collector → file pipeline is available via otel-collector.yaml for anyone who
// wants the standard exporter; the built-in FileSpanExporter is the zero-setup
// path.

import { appendFileSync } from 'node:fs';
import { BasicTracerProvider, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';

export const hrToNanos = ([sec, nanos]) => sec * 1e9 + nanos;

// Minimal SpanExporter that appends one NDJSON line per finished span.
export class FileSpanExporter {
  constructor(filePath) {
    this.filePath = filePath;
  }

  export(spans, resultCallback) {
    try {
      for (const s of spans) {
        const ctx = s.spanContext();
        const parent = s.parentSpanContext?.spanId ?? s.parentSpanId ?? null;
        // OTel keeps times as HrTime tuples [seconds, nanos]; the field names promise integers
        // (as OTLP does), so convert. A Number holds unix nanoseconds to ~256 ns precision,
        // which is far below anything a 1-5 s decision loop can resolve.
        const start = hrToNanos(s.startTime), end = hrToNanos(s.endTime);
        appendFileSync(
          this.filePath,
          JSON.stringify({
            name: s.name,
            traceId: ctx.traceId,
            spanId: ctx.spanId,
            parentSpanId: parent,
            startTimeUnixNano: start,
            endTimeUnixNano: end,
            durationMs: (end - start) / 1e6,
            attributes: s.attributes,
            status: s.status,
          }) + '\n',
        );
      }
      resultCallback({ code: 0 }); // ExportResultCode.SUCCESS
    } catch (error) {
      resultCallback({ code: 1, error });
    }
  }

  shutdown() {
    return Promise.resolve();
  }

  forceFlush() {
    return Promise.resolve();
  }
}

// Build a tracer whose spans flow to `exporter` (default: FileSpanExporter).
export function initTelemetry({ exporter, serviceName = 'mcp-general', filePath } = {}) {
  const exp =
    exporter ||
    new FileSpanExporter(filePath || process.env.OTEL_FILE || 'mcp-general.otel.ndjson');
  const provider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(exp)],
  });
  const tracer = provider.getTracer(serviceName);
  return { tracer, provider, exporter: exp, shutdown: () => provider.shutdown() };
}
