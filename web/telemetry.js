// SPDX-License-Identifier: GPL-3.0-only
// Page-side telemetry sink. dx8wasm's dx8wasm_tel_pump() calls window.gxTelemetry once
// a second with a chunk of NDJSON. We keep it in a bounded in-page buffer (so a live
// tab can be inspected from DevTools) and echo each line to the console with a stable
// prefix, because the console is what the headless capture harness can actually read.
(function () {
  const MAX_LINES = 20000;   // ~ an hour of 1 Hz flushes; bounded so a long match cannot leak
  const buffer = [];
  window.gxTelemetryBuffer = buffer;

  window.gxTelemetry = function (text) {
    for (const line of String(text).split('\n')) {
      if (!line) continue;
      if (buffer.length >= MAX_LINES) buffer.shift();
      buffer.push(line);
      console.log('[gxotel] ' + line);
    }
  };
})();
