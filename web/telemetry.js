// SPDX-License-Identifier: GPL-3.0-or-later
// Page-side telemetry sink. dx8wasm's dx8wasm_tel_pump() calls window.gxTelemetry once
// a second with a chunk of NDJSON. We keep it in a bounded in-page buffer (so a live
// tab can be inspected from DevTools) and echo each line to the console with a stable
// prefix, because the console is what the headless capture harness can actually read.
(function () {
  const MAX_LINES = 20000;   // ~ an hour of 1 Hz flushes; bounded so a long match cannot leak
  const buffer = [];
  window.gxTelemetryBuffer = buffer;
  // When each chunk arrived, so a reader can find the lines of a time window (the input snapshot in
  // problem-report.js takes +-5 s around a watchdog verdict). The records carry no timestamps of
  // their own; arrival is at most one flush (1 s) after the engine produced them. Each entry is
  // [performance.now(), first line number, line number after the last]; buffer[i] is line number
  // gxTelemetryPushed - buffer.length + i.
  const arrivals = [];
  window.gxTelemetryArrivals = arrivals;
  window.gxTelemetryPushed = 0;

  window.gxTelemetry = function (text) {
    // GeneralsX @build dx8wasm - frame spans make this hot (~120 records/sec once
    // instrumented). A per-line buffer.shift() is O(n) per record, i.e. O(n*k) for a
    // k-line pump chunk. Push everything first, then trim the overflow once with a
    // single splice — O(n) per pump call (1 Hz), not per record. gxTelemetryBuffer
    // stays a plain array, so a live tab is still inspectable as-is from DevTools.
    const first = window.gxTelemetryPushed;
    for (const line of String(text).split('\n')) {
      if (!line) continue;
      buffer.push(line);
      window.gxTelemetryPushed++;
      console.log('[gxotel] ' + line);
    }
    if (buffer.length > MAX_LINES) buffer.splice(0, buffer.length - MAX_LINES);
    arrivals.push([performance.now(), first, window.gxTelemetryPushed]);
    if (arrivals.length > 4000) arrivals.splice(0, arrivals.length - 4000);
  };
})();
