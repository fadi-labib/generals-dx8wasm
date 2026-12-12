// SPDX-License-Identifier: GPL-3.0-or-later
// Performance regression gate. Reads a capture's telemetry and asserts the buffer-upload fix is
// still in effect.
//
// WHY THIS EXISTS. The 2026-08-07 session made the frame 4.6x faster (frame.client 24.96 -> 5.43 ms
// on ANGLE/OpenGL) and left NOTHING that would notice it regressing: across ci.sh and every
// web-runtime harness, frame.client was referenced only for presence and count, never magnitude,
// and gl.buf_waste_ratio was asserted nowhere. The session's own write-up called that ratio "a
// permanent regression detector"; it detected nothing, because nothing read it (GT-23). This file
// is that claim made true.
//
// WHY THE WASTE RATIO AND NOT A TIME. gl.buf_waste_ratio is bytes-uploaded over bytes-actually-
// locked -- pure CPU-side accounting, computed from the engine's own Lock/Unlock calls. It does not
// depend on the GPU, the driver, the ANGLE backend, or how loaded the machine is, so it can carry a
// tight threshold without flaking. A wall-clock bound like gl.buf_upload_ms would be
// hardware-dependent and would either be so loose it catches nothing or so tight it fails on
// somebody else's box. The ratio is the rare performance number that is safe to assert exactly.
//
// THE SIGNAL IS ENORMOUS, which is what makes a loose threshold sufficient:
//   fixed        1.00   (every byte uploaded was inside a lock)
//   regressed   28-128  (whole-buffer respecification; measured 28.1 on the shell map,
//                        128.2 on -noshellmap, where locks are smaller relative to the buffer)
// Anything above ~1.5 means Unlock stopped honouring the locked range.
//
// USAGE
//   node web-runtime/perf-guard.mjs <capture.otel.ndjson>
import { readFileSync, existsSync } from 'node:fs';

const path = process.argv[2];
if (!path || !existsSync(path)) {
  console.error(`usage: node perf-guard.mjs <capture.otel.ndjson>   (got: ${path || 'nothing'})`);
  process.exit(2);
}

const g = {};
const clientSpans = [];
for (const line of readFileSync(path, 'utf8').split('\n')) {
  const m = line.match(/"n":"(gl\.[a-z_]+)","v":([0-9.eE+-]+)/);
  if (m) (g[m[1]] ||= []).push(Number(m[2]));
  // frame.client is a SPAN carrying "ms", not a gauge carrying "v" -- the exact shape a
  // gauge-only parser silently reports as absent (AB-17). Matched separately on purpose.
  const s = line.match(/"k":"span","n":"frame\.client","ms":([0-9.eE+-]+)/);
  if (s) clientSpans.push(Number(s[1]));
}
const mean = (a) => (a && a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);

let failures = 0;
const check = (ok, label, detail) => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
  if (!ok) failures++;
};

const uploads = mean(g['gl.buf_uploads']);
const ratio = mean(g['gl.buf_waste_ratio']);
const oob = mean(g['gl.buf_lock_oob']);
const unmatched = mean(g['gl.buf_unlock_unmatched']);

console.log(`perf-guard: ${path}`);

// COVERAGE FIRST. A capture that never uploaded a buffer would report a ratio of 0 and sail past
// the threshold below -- a gate passing across nothing, which is this project's characteristic
// failure. The scene has to actually drive the code being guarded before its verdict means
// anything.
check(uploads > 10, 'the capture actually drives buffer uploads',
  `${uploads.toFixed(1)}/frame` + (uploads > 10 ? '' : ' — a ratio from this capture would be meaningless'));

// The guard itself.
check(ratio > 0 && ratio <= 1.5,
  'gl.buf_waste_ratio is ~1.0 — Unlock still honours the locked range',
  ratio > 1.5
    ? `${ratio.toFixed(2)} — REGRESSED to whole-buffer respecification. dx8wasm GLBuffer::Unlock is ` +
      `uploading bytes outside the lock again; expect frame.client to be several times worse.`
    : ratio.toFixed(3));

// Both counters have always read 0. They are cheap to keep watching: buf_lock_oob would fire on the
// latent unbounded Lock in GLBuffer, and buf_unlock_unmatched on an Unlock with no matching Lock,
// either of which would silently corrupt the ratio above and make this whole gate a liar.
check(oob === 0, 'no out-of-range buffer locks', oob === 0 ? '0' : `${oob.toFixed(2)}/frame`);
check(unmatched === 0, 'no unmatched Unlocks', unmatched === 0 ? '0' : `${unmatched.toFixed(2)}/frame`);

// UPPER BOUND ON frame.client -- the broad net under the tight ratio above. The ratio catches one
// specific regression (whole-buffer respecification); NOTHING until 2026-08-08 would have caught
// any other way the client frame decays -- a new stall, pathological driver sync, a Debug engine
// slipping into the Release tree (GT-23's residual hole: 5.4 ms could go back to 25 ms with every
// gate green).
//
// THE THRESHOLD IS DELIBERATELY LOOSE, and hardware-dependent by nature (GT-24) -- acceptable
// because CI_HEAVY only runs on known local hardware, never hosted runners. Measured basis, this
// rig, 2026-08-08, on this exact -noshellmap capture: steady-state mean 1.38 ms (p50 1.12,
// p90 1.45). Bound of 8 ms = ~5.8x headroom against machine load, catches a 10x regression.
// NOTE what this deliberately does NOT catch: the pre-fix buffer regression only cost ~0.6 ms on
// this light static scene (buf_upload_ms 0.761 vs 0.133, GT-18) -- the ratio above is the guard
// for that. This bound exists for everything else.
//
// The first 200 spans are boot (map load, first-frame compiles, 20-45 ms spikes) and are skipped;
// the MEAN of the remainder is bounded, never the max -- a single GC pause must not flake the
// gate. Coverage first, as always: a capture with no frame.client spans at all must FAIL here,
// not sail through on mean(0) -- that absence is exactly how a span-vs-gauge parser mismatch
// (AB-17) or a renamed metric would present.
//
// gl.gpu_ms is deliberately NOT bounded: at a capped 60 fps the GPU parks at idle P-states and
// the same scene legitimately reads 4x slower than uncapped (13.1 ms here vs 2.0 uncapped,
// AB-32) -- any bound tight enough to mean something would flake on power policy.
const steady = clientSpans.slice(200);
const clientMean = mean(steady);
check(steady.length > 500, 'the capture carries frame.client spans past boot',
  `${clientSpans.length} spans` + (steady.length > 500 ? '' :
    ' — too few to bound; a missing/renamed span or a truncated capture looks exactly like this'));
check(steady.length > 500 && clientMean <= 8.0,
  'frame.client steady-state mean is bounded — no order-of-magnitude client regression',
  clientMean > 8.0
    ? `${clientMean.toFixed(2)} ms — REGRESSED (measured 1.38 ms on this rig 2026-08-08; ` +
      `the pre-buffer-fix frame was ~25 ms on the animated menu). If gl.buf_waste_ratio above ` +
      `is also failing, start there; otherwise this is a NEW cost.`
    : `${clientMean.toFixed(2)} ms over ${steady.length} frames`);

console.log(failures
  ? `\nFAIL: perf-guard — ${failures} failing check(s)`
  : `\nPASS: perf-guard — 0 failing checks (${uploads.toFixed(1)} uploads/frame, ratio ${ratio.toFixed(3)})`);
process.exit(failures ? 1 : 0);
