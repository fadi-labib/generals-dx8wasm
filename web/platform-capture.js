// SPDX-License-Identifier: GPL-3.0-or-later
// One-command platform capture for a live tab: `await gxPlatformCapture()`.
//
// WHY THIS EXISTS. docs/OPEN-ITEMS.md section 0d predicts that on Windows ANGLE defaults to
// Direct3D 11 and the frame cost is healthy, but that was reasoned from ANGLE's documented
// per-platform defaults, never measured (docs/RESULTS-2026-08-07-frame-cost-and-platforms.md).
// Settling it needs one capture on a Windows machine reporting the build stamp, GPU, browser
// version, the ANGLE backend window.__gxGL saw, and frame cost. Assembling that by hand in
// DevTools is exactly where this project's numbers went wrong before, so the assembly lives
// here, in code a test can reach, instead of in a copy-pasted snippet (the previous snippet in
// RESULTS-2026-08-07 derived fps as 1000/frame.client, which IM-15 showed overstates the rate
// roughly 3x once frame.client is a minority of the wall-clock frame).
//
// Rules baked in, each bought with a wrong number in a past session:
//   - fps comes from the client.frames gauge (frames per ~1 s window), NEVER 1000/frame.client.
//   - frame.client is a SPAN carrying "ms", not a gauge carrying "v" (AB-17).
//   - the first 200 frame.client spans are boot (map load, shader compiles) and are skipped,
//     matching web-runtime/perf-guard.mjs; the mean of the rest is reported, never the max alone.
//   - a non-zero tel.dropped invalidates the capture (docs/TELEMETRY.md): numbers from a ring
//     that dropped records are missing an unknown amount, so the report says INVALID and
//     the verdict refuses to judge the prediction from it.
//   - no spans is INVALID too, not a zero: absence must fail loudly rather than pass vacuously.
//   - the backend line is window.__gxGL verbatim (web/gl-backend.js); if that global is missing
//     the report says so instead of guessing a backend.
//
// Healthy, pre-registered before any Windows number exists, from numbers already in the repo:
// frame.client steady mean <= 8 ms (the perf-guard bound, ~5.8x the 1.38 ms measured basis) and
// client.frames median >= 50 fps (the port caps at the display cadence; AB-28 saw no window
// below 55 in a 400-unit battle on this rig). The verdict printed is only as strong as those
// thresholds: it says "prediction holds" solely when ANGLE reports d3d AND both bars pass AND
// the capture is valid.
(function () {
  'use strict';

  var BOOT_SPANS = 200;              // skipped in whole-buffer mode, as in perf-guard.mjs
  var FPS_HEALTHY = 50;
  var CLIENT_MEAN_HEALTHY_MS = 8.0;
  var GL_KEYS = ['gl.buf_upload_ms', 'gl.buf_waste_ratio', 'gl.buf_uploads',
                 'gl.buf_lock_oob', 'gl.buf_unlock_unmatched', 'gl.draws', 'gl.gpu_ms'];

  function num(x) { return typeof x === 'number' && isFinite(x) ? x : null; }

  function parseLines(lines) {
    var records = [], malformed = 0;
    (lines || []).forEach(function (line) {
      if (line && typeof line === 'object') { records.push(line); return; }
      if (!line) return;
      try { records.push(JSON.parse(String(line))); }
      catch (e) { malformed++; }
    });
    return { records: records, malformed: malformed };
  }

  function stats(values) {
    if (!values || !values.length) return null;
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var sum = sorted.reduce(function (s, v) { return s + v; }, 0);
    var pick = function (q) { return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]; };
    return { count: sorted.length, mean: sum / sorted.length,
             median: pick(0.5), p95: pick(0.95), max: sorted[sorted.length - 1] };
  }

  // Summarize telemetry lines (NDJSON strings or parsed records). Pure on purpose: the test
  // drives this directly with fixtures whose expected values are known exactly.
  function summarize(lines, opts) {
    opts = opts || {};
    var bootSpans = (opts.bootSpans == null ? BOOT_SPANS : opts.bootSpans);
    var parsed = parseLines(lines);
    var client = [], logic = [], framesGauge = [], telDropped = 0;
    var gl = {};
    parsed.records.forEach(function (r) {
      if (!r || typeof r.n !== 'string') return;
      if (r.k === 'span' && r.n === 'frame.client' && num(r.ms) !== null) client.push(r.ms);
      else if (r.k === 'span' && r.n === 'frame.logic' && num(r.ms) !== null) logic.push(r.ms);
      else if (r.k === 'gauge' && r.n === 'client.frames' && num(r.v) !== null) framesGauge.push(r.v);
      else if (r.k === 'counter' && r.n === 'tel.dropped' && num(r.v) !== null) telDropped += r.v;
      else if (r.k === 'gauge' && GL_KEYS.indexOf(r.n) >= 0 && num(r.v) !== null) {
        (gl[r.n] = gl[r.n] || []).push(r.v);
      }
    });
    var steady = client.slice(bootSpans);
    var invalid = [];
    if (telDropped > 0) invalid.push('tel.dropped=' + telDropped + ' (telemetry records were lost; rerun)');
    if (!steady.length) invalid.push('no frame.client spans past boot (' + client.length + ' total)');
    var lastFrames = framesGauge.slice(-10);
    var glSummary = {};
    GL_KEYS.forEach(function (k) {
      var s = stats((gl[k] || []).slice(-10));
      glSummary[k] = s ? s.mean : null;
    });
    return {
      valid: invalid.length === 0,
      invalidReasons: invalid,
      malformed: parsed.malformed,
      recordCount: parsed.records.length,
      frameClient: { total: client.length, steadyCount: steady.length, bootSkipped: bootSpans,
                     stats: stats(steady) },
      frameLogic: stats(logic),
      fps: lastFrames.length ? { source: 'client.frames gauge', median: stats(lastFrames).median,
                                 last: lastFrames[lastFrames.length - 1], count: lastFrames.length } : null,
      telDropped: telDropped,
      gl: glSummary,
    };
  }

  function browserLabel(ua) {
    var m;
    if ((m = /Edg\/([0-9.]+)/.exec(ua))) return 'Edge ' + m[1];
    if ((m = /Chrome\/([0-9.]+)/.exec(ua))) return 'Chrome ' + m[1];
    if ((m = /Firefox\/([0-9.]+)/.exec(ua))) return 'Firefox ' + m[1];
    if ((m = /Version\/([0-9.]+).*Safari/.exec(ua))) return 'Safari ' + m[1];
    return 'unknown browser';
  }

  // The build stamp exists only as About-panel DOM text (web/game-html.mjs), so read it there;
  // on the dev server there is no stamp and the report says so rather than inventing one.
  function parseBuildStamp() {
    try {
      var el = document.getElementById('gxabout');
      if (!el) return null;
      var m = /Build\s+(\S+)\s+·\s*engine\s+(\S+)\s+·\s*dx8wasm\s+(\S+)\s+·\s*(\d{4}-\d{2}-\d{2})/.exec(el.textContent || '');
      return m ? { game: m[1], engine: m[2], sdk: m[3], date: m[4] } : null;
    } catch (e) { return null; }
  }

  function healthyOf(summary) {
    var fpsOk = !!(summary.fps && summary.fps.median >= FPS_HEALTHY);
    var ms = summary.frameClient && summary.frameClient.stats ? summary.frameClient.stats.mean : null;
    var frameOk = ms !== null && ms <= CLIENT_MEAN_HEALTHY_MS;
    return { fpsOk: fpsOk, frameOk: frameOk, healthy: fpsOk && frameOk };
  }

  function assess(summary, gl) {
    if (!summary.valid) {
      return 'INVALID capture - ' + summary.invalidReasons.join('; ') +
             '. Do not quote these numbers; rerun in a live skirmish.';
    }
    if (!gl || !gl.backend || gl.backend === 'unknown') {
      return 'no ANGLE backend reported (window.__gxGL missing or unknown); ' +
             'the d3d prediction cannot be judged from this capture';
    }
    var h = healthyOf(summary);
    if (gl.backend === 'd3d') {
      return h.healthy
        ? 'prediction holds: ANGLE reports d3d and the frame is healthy (fps >= ' + FPS_HEALTHY +
          ', frame.client mean <= ' + CLIENT_MEAN_HEALTHY_MS + ' ms)'
        : 'backend as predicted (d3d) but the frame is NOT healthy by the pre-registered bars' +
          ' (fpsOk=' + h.fpsOk + ', frameOk=' + h.frameOk + ')';
    }
    return 'not as predicted: ANGLE reports "' + gl.backend + '", not d3d' +
           (h.healthy ? ', although the frame is healthy' : ' and the frame is not healthy either');
  }

  function f(v, digits) {
    return (v === null || v === undefined || isNaN(v)) ? 'n/a' : Number(v).toFixed(digits == null ? 2 : digits);
  }

  // Plain ASCII text sized for pasting into a GitHub issue comment.
  function format(report) {
    var s = report.summary, gl = report.gl, fc = s.frameClient.stats;
    var lines = ['Platform capture (docs/OPEN-ITEMS.md section 0d: Windows / ANGLE prediction)'];
    lines.push('Build: ' + (report.build
      ? 'game ' + report.build.game + ', engine ' + report.build.engine +
        ', dx8wasm ' + report.build.sdk + ', ' + report.build.date
      : 'no build stamp on this page (dev server) - read the About panel stamp and report it manually'));
    lines.push('Platform: ' + (report.platform || 'n/a') +
               ' (navigator.platform: ' + (report.navigatorPlatform || 'n/a') + ')');
    lines.push('Browser: ' + report.browser + ' - ' + (report.userAgent || 'n/a'));
    lines.push('GPU renderer: ' + (gl && gl.renderer ? gl.renderer : 'n/a (__gxGL unavailable)'));
    lines.push('ANGLE backend: ' + (gl ? gl.backend : 'n/a') +
               (gl ? ' (vendor ' + gl.vendor + ', slow=' + !!gl.slow + ', software=' + !!gl.software + ')' : ''));
    lines.push('Screen: ' + (report.screen || 'n/a') +
               ', crossOriginIsolated=' + report.crossOriginIsolated +
               ', hardwareConcurrency=' + (report.hardwareConcurrency == null ? 'n/a' : report.hardwareConcurrency) +
               ', maxTouchPoints=' + (report.maxTouchPoints == null ? 'n/a' : report.maxTouchPoints));
    lines.push('Sample: ' + report.windowSeconds + ' s window, ' + s.recordCount +
               ' telemetry records, ' + s.malformed + ' malformed lines' +
               (report.windowSeconds === 0 ? ' (whole buffer, first ' + s.frameClient.bootSkipped + ' frame.client spans skipped as boot)' : ''));
    lines.push('frame.client steady: mean ' + f(fc && fc.mean) + ' ms, median ' + f(fc && fc.median) +
               ' ms, p95 ' + f(fc && fc.p95) + ' ms, max ' + f(fc && fc.max) +
               ' ms (' + s.frameClient.steadyCount + ' spans past boot, ' + s.frameClient.total + ' total)');
    lines.push('fps: ' + (s.fps ? f(s.fps.median, 1) + ' (median of last ' + s.fps.count +
               ' client.frames gauge samples)' : 'n/a (no client.frames gauge in capture)'));
    lines.push('frame.logic: mean ' + f(s.frameLogic && s.frameLogic.mean) + ' ms (' +
               (s.frameLogic ? s.frameLogic.count : 0) + ' spans)');
    lines.push('gl gauges (mean of last samples): buf_upload_ms=' + f(s.gl['gl.buf_upload_ms']) +
               ', buf_waste_ratio=' + f(s.gl['gl.buf_waste_ratio'], 3) +
               ', buf_uploads=' + f(s.gl['gl.buf_uploads'], 1) +
               ', draws=' + f(s.gl['gl.draws'], 0) +
               ', gpu_ms=' + f(s.gl['gl.gpu_ms']));
    lines.push('tel.dropped: ' + s.telDropped);
    lines.push('Assessment: ' + assess(s, gl));
    return lines.join('\n');
  }

  function bufferLines() {
    return (typeof window !== 'undefined' && window.gxTelemetryBuffer) || [];
  }

  function maxSeq(lines) {
    var seen = parseLines(lines).records, max = 0;
    seen.forEach(function (r) { if (r && num(r.seq) !== null && r.seq > max) max = r.seq; });
    return max;
  }

  function sleep(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }

  // capture({seconds}) defaults to a 5 s forward window (records with seq past the mark taken
  // now), so boot spikes and menu time cannot pollute it; {seconds: 0} summarizes the whole
  // buffer with the usual boot skip. Resolves to the report object and prints format(report).
  async function capture(opts) {
    opts = opts || {};
    var seconds = opts.seconds == null ? 5 : opts.seconds;
    var before = bufferLines();
    var mark = maxSeq(before);
    if (seconds > 0) await sleep(seconds * 1000);
    var parsed = parseLines(bufferLines());
    var windowed = seconds > 0
      ? parsed.records.filter(function (r) { return r && num(r.seq) !== null && r.seq > mark; })
      : parsed.records;
    var summary = summarize(windowed, { bootSpans: seconds > 0 ? 0 : BOOT_SPANS });
    var nav = (typeof navigator !== 'undefined') ? navigator : {};
    var report = {
      windowSeconds: seconds,
      build: parseBuildStamp(),
      gl: (typeof window !== 'undefined' && window.__gxGL) || null,
      platform: (nav.userAgentData && nav.userAgentData.platform) || null,
      navigatorPlatform: nav.platform || null,
      browser: browserLabel(nav.userAgent || ''),
      userAgent: nav.userAgent || null,
      screen: (typeof screen !== 'undefined')
        ? screen.width + 'x' + screen.height + ' @' + (window.devicePixelRatio || 1) + 'x' : null,
      crossOriginIsolated: !!(typeof window !== 'undefined' && window.crossOriginIsolated),
      hardwareConcurrency: nav.hardwareConcurrency == null ? null : nav.hardwareConcurrency,
      maxTouchPoints: nav.maxTouchPoints == null ? null : nav.maxTouchPoints,
      summary: summary,
    };
    if (typeof window !== 'undefined') window.__gxPlatformCapture = report;
    console.log(format(report));
    return report;
  }

  if (typeof window !== 'undefined') {
    window.gxPlatformCapture = capture;
    window.GXPlatformCapture = { capture: capture, summarize: summarize, format: format,
                                 assess: assess, parseLines: parseLines };
  }
  console.log('[platform-capture] in a skirmish, run: await gxPlatformCapture()');
})();
