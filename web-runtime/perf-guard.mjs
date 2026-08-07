// SPDX-License-Identifier: GPL-3.0-only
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
for (const line of readFileSync(path, 'utf8').split('\n')) {
  const m = line.match(/"n":"(gl\.[a-z_]+)","v":([0-9.eE+-]+)/);
  if (m) (g[m[1]] ||= []).push(Number(m[2]));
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

console.log(failures
  ? `\nFAIL: perf-guard — ${failures} failing check(s)`
  : `\nPASS: perf-guard — 0 failing checks (${uploads.toFixed(1)} uploads/frame, ratio ${ratio.toFixed(3)})`);
process.exit(failures ? 1 : 0);
