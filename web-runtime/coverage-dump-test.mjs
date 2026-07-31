// SPDX-License-Identifier: GPL-3.0-only
// Measure which D3D8 tokens a real playthrough actually asks for that this SDK does not
// implement, instead of guessing from CONFORMANCE.md's curated feature list.
//
// Boots three scenarios in sequence — shell menu, an in-game skirmish, and a campaign
// mission — over the real telemetry pipeline (see docs/TELEMETRY.md), and reduces each
// capture's `d3d8.unhandled.<kind>.<hex>` counters. Regenerates docs/D3D8-MEASURED-GAP.md.
//
// Usage:
//   BUILD=build/wasm-engine-release node web-runtime/coverage-dump-test.mjs > /tmp/coverage-dump.txt
//
// Each scenario needs its own `serve-game.mjs` already running on the port below (see
// the per-scenario commands printed by --help, and docs/D3D8-MEASURED-GAP.md's "how this
// was produced" section). This script does not spawn serve-game.mjs itself: MAP/EXTRA are
// process-level env vars read once at server startup, so three scenarios needing three
// different MAP/EXTRA values cannot share one already-running server process. Because of
// that, a full three-scenario doc is normally built across separate invocations (one
// server up at a time) rather than one process with three servers live simultaneously.
//
// To make that honest — each invocation is still a live capture, never a hand-paste — this
// script persists every scenario result it actually captures to CACHE_FILE (default
// /tmp/coverage-dump-cache.json), keyed by scenario name with a capturedAt timestamp and
// source:'live-capture'. On each run, scenarios not selected via SCENARIOS this pass are
// filled in from that cache (source:'cached') if present, so re-running with a different
// SCENARIOS value regenerates the full doc without silently discarding earlier real runs.
// Set NO_CACHE=1 to disable reading/writing the cache entirely.
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withSession } from '../scripts/cdp-session.mjs';
import { reduce } from '../../dx8wasm/web-runtime/otel/ndjson-to-otel.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const d3d8HeaderPath = join(repo, '..', 'dx8wasm', 'runtime', 'd3d8', 'd3d8.h');
const gapDocPath = join(repo, 'docs', 'D3D8-MEASURED-GAP.md');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// REGEN_ONLY boots nothing (see main()), so the GPU-vs-SwiftShader concern this gate exists
// for does not apply — skip it rather than forcing a no-op CAPGPU=1 on a doc-only rebuild.
if (!process.env.CAPGPU && !process.env.GX_ALLOW_SWIFTSHADER &&
    !/^(1|true|yes|on)$/i.test(process.env.REGEN_ONLY || '')) {
  console.error('coverage-dump-test.mjs: refusing to run without CAPGPU=1 — SwiftShader ' +
    'hides render-path bugs and would change which D3D8 tokens actually get exercised. ' +
    'Set GX_ALLOW_SWIFTSHADER=1 to override deliberately.');
  process.exit(2);
}

// Each scenario is a URL this script assumes is already being served (see the module
// header / D3D8-MEASURED-GAP.md for the exact serve-game.mjs invocation per scenario) plus
// a boot wait long enough to reach steady in-game state.
const SCENARIOS = [
  { name: 'menu', url: process.env.MENU_URL || 'http://127.0.0.1:8190/', waitMs: 90000 },
  { name: 'skirmish', url: process.env.SKIRMISH_URL || 'http://127.0.0.1:8191/', waitMs: 150000 },
  { name: 'campaign', url: process.env.CAMPAIGN_URL || 'http://127.0.0.1:8192/', waitMs: 150000 },
];
// A subset can be run via SCENARIOS=menu,skirmish env var (used while iterating / recovering
// from a budget-exhausted run) — default is all three.
const wanted = new Set((process.env.SCENARIOS || 'menu,skirmish,campaign').split(','));

// --- d3d8.h token-name lookup ----------------------------------------------------------
// Parses "NAME = <int or 0x..>" enumerator lines out of the sibling SDK's D3D8 header.
// This header only defines the subset of the real D3D8 API this SDK implements — a token
// this SDK does not implement at all may have no entry here, which is itself a finding
// (see buildNameTable's caller) rather than something to guess a name for.
function loadTokenNames(headerSrc) {
  const table = new Map(); // value -> [names]
  const re = /\b((?:D3DRS|D3DTOP|D3DFMT|D3DTSS)_[A-Z0-9_]+)\s*=\s*(0x[0-9a-fA-F]+|\d+)/g;
  let m;
  while ((m = re.exec(headerSrc))) {
    const name = m[1];
    const value = Number(m[2]);
    if (!Number.isFinite(value)) continue;
    const list = table.get(value) || [];
    list.push(name);
    table.set(value, list);
  }
  return table;
}

const kindToPrefix = { rstate: 'D3DRS_', texop: 'D3DTOP_', format: 'D3DFMT_', tsstate: 'D3DTSS_' };

// key looks like "d3d8.unhandled.<kind>.<8-hex-digits>". Returns { kind, hex, value, names }.
function describeKey(key, nameTable) {
  const m = /^d3d8\.unhandled\.([a-z]+)\.([0-9a-f]{8})$/.exec(key);
  if (!m) return null;
  const [, kind, hex] = m;
  const value = parseInt(hex, 16);
  const prefix = kindToPrefix[kind];
  const names = (nameTable.get(value) || []).filter((n) => !prefix || n.startsWith(prefix));
  return { kind, hex, value, names };
}

async function runScenario(name, url, waitMs) {
  console.error(`coverage-dump-test.mjs: [${name}] booting ${url} (waiting ${waitMs}ms)…`);
  let lines = [];
  await withSession(url, async ({ logs }) => {
    await sleep(waitMs);
    lines = logs.filter((l) => l.startsWith('[gxotel] ')).map((l) => l.slice('[gxotel] '.length));
  }, { gpu: !!process.env.CAPGPU, windowSize: [1280, 800] });

  const r = reduce(lines);

  // The measurement is worthless if the spine did not deliver anything at all — that is
  // the spine broken, not coverage being clean. Distinguish it from "genuinely zero
  // unhandled tokens" by requiring records overall (any key), not specifically unhandled
  // ones (ambiguity #5: zero unhandled tokens is a legitimate per-scenario result).
  assert.ok(Object.keys(r.counters).length > 0 || r.spans.length > 0 || r.logs.length > 0,
    `[${name}] produced zero telemetry records at all (${lines.length} [gxotel] lines seen) — ` +
    `the spine likely broke for this run, this is not evidence coverage is clean. See docs/TELEMETRY.md.`);
  assert.equal(r.malformed, 0,
    `[${name}] reducer saw ${r.malformed} malformed NDJSON line(s) — the pipeline is ` +
    `mis-parsing this capture, so its counters cannot be trusted.`);

  // seq-contiguity: the strongest evidence available that nothing was dropped mid-capture
  // (dx8wasm_tel_dropped() exists but nothing publishes it as a record — see docs/TELEMETRY.md
  // "Known gaps" #1 — so a true drop-count assertion is not currently possible). `seq` is
  // assigned only once a record is actually written to the drain buffer, so a contiguous
  // range from first to last delivered record proves no gap opened up between them.
  const seqs = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    try {
      const rec = JSON.parse(t);
      if (typeof rec.seq === 'number') seqs.push(rec.seq);
    } catch { /* already counted in r.malformed */ }
  }
  seqs.sort((a, b) => a - b);
  let seqContiguous = seqs.length > 0;
  for (let i = 1; i < seqs.length; i++) {
    if (seqs[i] !== seqs[i - 1] + 1) { seqContiguous = false; break; }
  }

  const unhandled = {};
  for (const [k, v] of Object.entries(r.counters)) {
    if (k.startsWith('d3d8.unhandled.')) unhandled[k] = v;
  }

  console.error(`coverage-dump-test.mjs: [${name}] records=${lines.length} ` +
    `seqRange=${seqs.length ? `${seqs[0]}..${seqs[seqs.length - 1]}` : 'none'} ` +
    `seqContiguous=${seqContiguous} malformed=${r.malformed} ` +
    `distinctUnhandledTokens=${Object.keys(unhandled).length}`);

  return {
    name, url, waitMs,
    recordCount: lines.length,
    seqFirst: seqs[0] ?? null,
    seqLast: seqs[seqs.length - 1] ?? null,
    seqContiguous,
    malformed: r.malformed,
    unhandled,
  };
}

function fmtRow(key, count, nameTable) {
  const d = describeKey(key, nameTable);
  if (!d) return `| ${key} | ${count} | (unparseable key) |`;
  const label = d.names.length ? d.names.join(' / ') : '*(no name in d3d8.h — unnamed token)*';
  return `| \`${key}\` | ${count} | ${label} |`;
}

function scenarioTable(result, nameTable) {
  const entries = Object.entries(result.unhandled).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) {
    return '_No unhandled D3D8 tokens were recorded in this scenario._ (This is a legitimate ' +
      'result, not a failure, provided the spine-alive checks above passed for this run.)\n';
  }
  const rows = entries.map(([k, v]) => fmtRow(k, v, nameTable)).join('\n');
  return `| key | count | name |\n|---|---|---|\n${rows}\n`;
}

function buildWorklist(results, nameTable) {
  // Aggregate hit counts per token across all scenarios that actually ran, tagging which
  // scenario(s) hit it — a token the menu hits and the skirmish does not is a different
  // finding from one only the campaign hits (ambiguity #4).
  const agg = new Map(); // key -> { total, perScenario: {name: count} }
  for (const r of results) {
    for (const [k, v] of Object.entries(r.unhandled)) {
      const e = agg.get(k) || { total: 0, perScenario: {} };
      e.total += v;
      e.perScenario[r.name] = v;
      agg.set(k, e);
    }
  }
  const rows = [...agg.entries()].sort((a, b) => b[1].total - a[1].total).map(([k, e]) => {
    const d = describeKey(k, nameTable);
    const label = d && d.names.length ? d.names.join(' / ')
      : d ? '*(unnamed token)*' : '(unparseable key)';
    const scenarios = Object.entries(e.perScenario).map(([s, c]) => `${s}:${c}`).join(', ');
    return `| \`${k}\` | ${label} | ${e.total} | ${scenarios} |`;
  });
  if (rows.length === 0) return '_No unhandled tokens were hit in any scenario that ran._\n';
  return `| key | name | total hits | by scenario |\n|---|---|---|---|\n${rows.join('\n')}\n`;
}

// Several measured tokens have no entry in d3d8.h at all — that d3d8.h is a clean-room,
// partial reimplementation, so a token the game actively sets can legitimately be absent
// from it. This is itself a result (the SDK's header is missing names for tokens the game
// exercises), not a gap in this measurement's own work, so it gets its own section rather
// than being buried in three per-scenario tables.
//
// Deliberately does NOT attempt to name these from memory or from the LGPL-2.1 Wine-derived
// d3d8types.h/d3d9types.h vendored at
// ~/projects/personal/Generals-Mac-iOS-iPad/references/fadi-labib-dxvk/include/native/directx/
// (that tree's own top-level LICENSE is zlib, but those two specific header files carry their
// own LGPL-2.1 notice, and project convention — see the dxvk-ff-reference note — is "never
// paste wined3d"). A permissively-licensed vendored source could close this; none is
// available in this repo pair today, so the values below are reported unnamed, in hex and
// decimal so a reader can check them against a real D3D8 reference themselves.
function unnamedTokenSummary(results, nameTable) {
  const seen = new Map(); // key -> { kind, hex, value }
  for (const r of results) {
    for (const k of Object.keys(r.unhandled)) {
      const d = describeKey(k, nameTable);
      if (d && d.names.length === 0) seen.set(k, d);
    }
  }
  if (seen.size === 0) return '_Every unhandled token measured this pass has a name in `d3d8.h`._\n';
  const rows = [...seen.values()]
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.value - b.value)
    .map((d) => `| ${d.kind} | 0x${d.hex} | ${d.value} |`);
  return `| kind | hex | decimal |\n|---|---|---|\n${rows.join('\n')}\n`;
}

function provenanceLine(r) {
  if (!r) return '';
  if (r.source === 'cached') {
    return `_(reused from a prior live capture at ${r.capturedAt}, not re-run this pass — ` +
      `see ${r.provenanceNote || 'cache file'})_\n\n`;
  }
  return '';
}

function writeGapDoc(results, nameTable, ranAt) {
  const ran = results.filter((r) => r.source !== 'cached').map((r) => r.name);
  const haveAny = results.map((r) => r.name);
  const skipped = SCENARIOS.map((s) => s.name).filter((n) => !haveAny.includes(n));

  let out = `<!-- SPDX-License-Identifier: GPL-3.0-only -->
# D3D8 gap, as measured from a real playthrough

This replaces guessing which of the SDK's known gaps (second texture stage,
\`D3DFVF_SPECULAR\`, multi-texcoord, per-stage alpha op, EXP/EXP2 fog, …) Generals actually
exercises. \`web-runtime/coverage-dump-test.mjs\` boots three scenarios, reads the
\`d3d8.unhandled.<kind>.<hex>\` telemetry counters (see docs/TELEMETRY.md), and dumps every
token the SDK does not implement that the game actually asked for, with an occurrence
count. Re-run it to regenerate this file — it is not a one-shot transcript.

Generated ${ranAt}. Live-captured this pass: ${ran.length ? ran.join(', ') : '(none)'}.${
    (() => {
      const cached = results.filter((r) => r.source === 'cached').map((r) => r.name);
      return cached.length ? ` Reused from an earlier live capture, not re-run this pass: ${cached.join(', ')}.` : '';
    })()}${
    skipped.length ? ` Not measured at all: ${skipped.join(', ')} (see the run's own report for why).` : ''}

Each scenario section below is either a fresh capture from this run, or explicitly marked as
reused from an earlier one (with that capture's own timestamp) — never a hand-pasted number.

## Two accuracy caveats (read before trusting a number in this file)

1. **No true drop-count assertion.** \`dx8wasm_tel_dropped()\` (dx8wasm/runtime/telemetry/telemetry.cpp)
   is never published as a telemetry record, so nothing in the NDJSON stream can directly
   prove zero records were dropped. What this harness asserts instead is that each
   scenario's delivered \`seq\` values form a contiguous range — proof nothing was dropped
   *between* the first and last delivered record, though it says nothing about anything
   that might have been dropped before the first record; a producer that surfaces
   \`dx8wasm_tel_dropped()\` as a record would close this gap.
2. **Possible unflushed tail.** The coverage layer coalesces occurrences per token and
   flushes on a roughly 1-second threshold (or when its table fills, or when
   \`dx8wasm_get_coverage()\` is called — nothing on the page calls the latter). The last
   partial second of activity before a capture ends may never flush, so counts below can
   undercount by up to ~1s of activity. This is immaterial to "which tokens does the game
   hit" but means the counts are a floor, not an exact total.

## Tokens with no name in \`d3d8.h\`

d3d8.h is this SDK's own clean-room, partial reimplementation of the D3D8 API surface — it
only names the tokens the SDK has occasion to reference, so a token the game actively sets
can legitimately have no entry in it. That absence is itself a measured finding, not a gap
in this measurement: it means the SDK's header is missing names for values the game hits
often enough to matter (see the per-scenario tables below; \`rstate.000000a4\` is the single
most-hit unhandled token in every scenario captured so far). Reported in hex and decimal so
a reader can check them against a real D3D8 reference; no name is guessed here (see the
comment above \`unnamedTokenSummary\` in this file for why a nearby LGPL-licensed reference
was deliberately not used).

${unnamedTokenSummary(results, nameTable)}
## Scenario 1: shell menu (2D/UI path)

`;
  const menu = results.find((r) => r.name === 'menu');
  out += menu
    ? `${provenanceLine(menu)}records=${menu.recordCount}, seq ${menu.seqFirst}..${menu.seqLast} ` +
      `(contiguous: ${menu.seqContiguous}), malformed=${menu.malformed}, ` +
      `distinct unhandled tokens=${Object.keys(menu.unhandled).length}\n\n${scenarioTable(menu, nameTable)}`
    : '_Not measured._\n';

  out += `\n## Scenario 2: skirmish, Alpine Assault (~90s+ in-game: terrain, units, HUD, particles)\n\n`;
  const sk = results.find((r) => r.name === 'skirmish');
  out += sk
    ? `${provenanceLine(sk)}records=${sk.recordCount}, seq ${sk.seqFirst}..${sk.seqLast} ` +
      `(contiguous: ${sk.seqContiguous}), malformed=${sk.malformed}, ` +
      `distinct unhandled tokens=${Object.keys(sk.unhandled).length}\n\n${scenarioTable(sk, nameTable)}`
    : '_Not measured._\n';

  out += `\n## Scenario 3: campaign, USA01 -campaign (~90s+: scripted cameras, cinematics-adjacent paths)\n\n`;
  const cam = results.find((r) => r.name === 'campaign');
  out += cam
    ? `${provenanceLine(cam)}records=${cam.recordCount}, seq ${cam.seqFirst}..${cam.seqLast} ` +
      `(contiguous: ${cam.seqContiguous}), malformed=${cam.malformed}, ` +
      `distinct unhandled tokens=${Object.keys(cam.unhandled).length}\n\n${scenarioTable(cam, nameTable)}`
    : '_Not measured._\n';

  out += `\n## What to implement next, in hit-count order\n\n` +
    `Aggregated across every scenario that ran this pass, sorted by total occurrence count. ` +
    `This is the decision this measurement exists to inform: the SDK's next fixed-function ` +
    `slice should come off the top of this table, not off a curated guess.\n\n` +
    buildWorklist(results, nameTable);

  writeFileSync(gapDocPath, out);
}

const cacheFilePath = process.env.CACHE_FILE || '/tmp/coverage-dump-cache.json';
const cacheEnabled = process.env.NO_CACHE !== '1';

function loadCache() {
  if (!cacheEnabled || !existsSync(cacheFilePath)) return {};
  try {
    return JSON.parse(readFileSync(cacheFilePath, 'utf8'));
  } catch (e) {
    console.error(`coverage-dump-test.mjs: WARN — ${cacheFilePath} unparseable (${e.message}), ignoring it`);
    return {};
  }
}

// REGEN_ONLY=1: rebuild docs/D3D8-MEASURED-GAP.md purely from CACHE_FILE, booting nothing.
// Useful after editing the doc-generation logic itself (e.g. a new summary section) when
// every scenario already has a trustworthy cached live-capture and re-booting the game would
// just burn budget for the same numbers.
const regenOnly = /^(1|true|yes|on)$/i.test(process.env.REGEN_ONLY || '');

async function main() {
  const headerSrc = readFileSync(d3d8HeaderPath, 'utf8');
  const nameTable = loadTokenNames(headerSrc);
  const cache = loadCache();
  const freshResults = [];

  if (regenOnly) {
    assert.ok(cacheEnabled, 'REGEN_ONLY=1 requires the cache (NO_CACHE=1 was also set)');
    assert.ok(Object.keys(cache).length > 0, `REGEN_ONLY=1 but ${cacheFilePath} has no entries to regenerate from`);
  } else {
    const scenarios = SCENARIOS.filter((s) => wanted.has(s.name));
    assert.ok(scenarios.length > 0, `no scenarios selected (SCENARIOS=${process.env.SCENARIOS})`);
    for (const s of scenarios) {
      const r = await runScenario(s.name, s.url, s.waitMs);
      freshResults.push(r);
      cache[s.name] = { ...r, source: 'live-capture', capturedAt: new Date().toISOString(),
        provenanceNote: `${cacheFilePath} (this session's own live capture)` };
    }
  }

  if (cacheEnabled) {
    writeFileSync(cacheFilePath, JSON.stringify(cache, null, 2));
  }

  // Build the doc's result set: this pass's fresh captures, plus any scenario not selected
  // this pass that a previous invocation of this same script already captured live and
  // persisted to the cache. Never fabricated — every entry traces to a real runScenario()
  // call, either in this process or an earlier one, each of which enforced the spine-alive
  // and malformed===0 assertions above before being cached.
  const results = SCENARIOS
    .map((s) => freshResults.find((r) => r.name === s.name) ||
      (cache[s.name] ? { ...cache[s.name], source: 'cached' } : null))
    .filter(Boolean);

  for (const r of results) {
    console.log(`\n=== ${r.name} (${r.url}) ${r.source === 'cached' ? `[cached, captured ${r.capturedAt}]` : '[live this pass]'} ===`);
    console.log(`records=${r.recordCount} seq=${r.seqFirst}..${r.seqLast} ` +
      `contiguous=${r.seqContiguous} malformed=${r.malformed}`);
    const entries = Object.entries(r.unhandled).sort((a, b) => b[1] - a[1]);
    if (entries.length === 0) {
      console.log('  (no unhandled D3D8 tokens recorded)');
    } else {
      for (const [k, v] of entries) {
        const d = describeKey(k, nameTable);
        const label = d ? (d.names.length ? d.names.join(' / ') : '(unnamed token)') : '?';
        console.log(`  ${k}  count=${v}  ${label}`);
      }
    }
  }

  writeGapDoc(results, nameTable, new Date().toISOString());
  console.log(`\ncoverage-dump-test.mjs: wrote ${gapDocPath}`);
}

main().catch((e) => {
  console.error('coverage-dump-test.mjs: FAIL —', e.stack || e.message);
  process.exitCode = 1;
});
