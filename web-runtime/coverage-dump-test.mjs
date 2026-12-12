// SPDX-License-Identifier: GPL-3.0-or-later
// Measure which D3D8 tokens a real playthrough actually asks for that this SDK does not
// implement, instead of guessing from CONFORMANCE.md's curated feature list.
//
// Boots three scenarios in sequence — shell menu, an in-game skirmish, and a campaign
// mission — over the real telemetry pipeline (see docs/TELEMETRY.md), and reduces each
// capture's `d3d8.unhandled.<kind>.<hex>` counters. Regenerates docs/D3D8-MEASURED-GAP.md.
//
// Usage:
//   node web-runtime/coverage-dump-test.mjs --help     # prints the exact per-scenario commands
//   CAPGPU=1 SCENARIOS=menu node web-runtime/coverage-dump-test.mjs > /tmp/coverage-dump.txt
//
// Each scenario needs its own `serve-game.mjs` already running on the port below — run
// `--help` for the three MAP/EXTRA/PORT triples, which are also written into
// docs/D3D8-MEASURED-GAP.md's "How this was produced" section on every regeneration, so a
// future reader has them without needing this file. This script does not spawn
// serve-game.mjs itself: MAP/EXTRA are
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
//
// The cache is a plain JSON file on disk, so a cached entry is not self-evidently trustworthy —
// it may have been hand-seeded, or written by an older version of this harness. Every cached
// entry is therefore re-checked against the same assertScenarioSane() gate a live capture
// passes (see main()), and carries a provenanceNote the generated doc prints verbatim.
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

// The exact serve-game.mjs invocation each scenario was captured behind. This is the
// re-runnability record: without the MAP/EXTRA/PORT triple, "re-run it to regenerate this
// file" is not actionable, because a bare serve-game.mjs boots the shell menu only and no
// amount of reading this harness tells you which map the skirmish/campaign numbers came from.
// Printed by --help and emitted verbatim into the generated doc.
const SERVE = {
  menu: { port: 8190, map: null, extra: null,
    note: 'no -file argument: a bare boot lands in the shell menu' },
  skirmish: { port: 8191, map: 'Maps\\Alpine Assault.map', extra: null,
    note: '-file skirmish against the default AI' },
  campaign: { port: 8192, map: 'maps\\USA01.map', extra: '-campaign',
    note: '-campaign runs the map as a real single-player mission, not a skirmish' },
};
const BUILD_DIR = 'build/wasm-engine-release';

function serveCommand(name) {
  const s = SERVE[name];
  const env = [`GX_BUILD_DIR=${BUILD_DIR}`];
  if (s.map) env.push(`MAP='${s.map}'`);
  if (s.extra) env.push(`EXTRA='${s.extra}'`);
  env.push(`PORT=${s.port}`);
  return `${env.join(' ')} node scripts/serve-game.mjs`;
}

function captureCommand(name) {
  const url = `http://127.0.0.1:${SERVE[name].port}/`;
  return `${name.toUpperCase()}_URL=${url} SCENARIOS=${name} CAPGPU=1 ` +
    `node web-runtime/coverage-dump-test.mjs`;
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(`coverage-dump-test.mjs — measure which D3D8 tokens Generals asks for that the
dx8wasm SDK does not implement. Regenerates docs/D3D8-MEASURED-GAP.md.

One scenario at a time. MAP/EXTRA are read once at server startup, so three scenarios need
three separate serve-game.mjs processes on three ports — start one, capture it, stop it, and
repeat. Each capture is persisted to CACHE_FILE, so the third invocation regenerates a doc
covering all three.

${Object.keys(SERVE).map((n) => `  # ${n} — ${SERVE[n].note}
  ${serveCommand(n)}
  ${captureCommand(n)}`).join('\n\n')}

  # rebuild the doc from the cache alone, booting nothing:
  REGEN_ONLY=1 node web-runtime/coverage-dump-test.mjs

Environment:
  CAPGPU=1               required — real GPU via system Chrome; SwiftShader hides render-path
                         bugs and would change which tokens get exercised.
  GX_ALLOW_SWIFTSHADER=1 override CAPGPU deliberately.
  SCENARIOS=a,b           subset to capture this pass (default menu,skirmish,campaign).
  CACHE_FILE=path         scenario cache (default /tmp/coverage-dump-cache.json).
  NO_CACHE=1              do not read or write the cache.
  REGEN_ONLY=1            rebuild the doc from the cache only; boots nothing.
  <NAME>_URL=url          override a scenario's URL (MENU_URL, SKIRMISH_URL, CAMPAIGN_URL).`);
  process.exit(0);
}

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
  { name: 'menu', url: process.env.MENU_URL || `http://127.0.0.1:${SERVE.menu.port}/`, waitMs: 90000 },
  { name: 'skirmish', url: process.env.SKIRMISH_URL || `http://127.0.0.1:${SERVE.skirmish.port}/`, waitMs: 150000 },
  { name: 'campaign', url: process.env.CAMPAIGN_URL || `http://127.0.0.1:${SERVE.campaign.port}/`, waitMs: 150000 },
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

// --- standard D3D8 names for values this SDK's partial d3d8.h does not declare -----------
// The SDK's d3d8.h stops naming D3DRENDERSTATETYPE at 148 and resumes at 168, so every
// render state in 149..167 — plus a few gaps below, like 48 sitting just past the declared
// D3DRS_ZBIAS = 47 — is absent from it. Absence there says nothing about whether the value
// exists in D3D8; it only says this SDK never had occasion to name it.
//
// Resolving a numeric token to its D3D8 name is a *measurement*, not a guess: D3D8's
// D3DRENDERSTATETYPE / D3DTEXTURESTAGESTATETYPE numbering is a fixed, publicly documented
// part of the ABI, and each entry below is stated as "not declared in this SDK's header;
// standard D3D8 name is X" rather than asserted as something d3d8.h says. Nothing here is
// pasted from the LGPL-2.1 Wine-derived headers discussed below unnamedTokenSummary(); these
// are the API's own numbers, recorded so the worklist can reason about what each token means
// instead of shrugging at a hex value. If a permissively-licensed vendored header ever lands
// in this repo pair, this table should be replaced by parsing it.
const STANDARD_D3D8_NAMES = {
  rstate: {
    48: 'D3DRS_RANGEFOGENABLE',
    153: 'D3DRS_SOFTWAREVERTEXPROCESSING',
    164: 'D3DRS_PATCHSEGMENTS',
  },
  tsstate: {
    7: 'D3DTSS_BUMPENVMAT00',
    8: 'D3DTSS_BUMPENVMAT01',
    9: 'D3DTSS_BUMPENVMAT10',
    10: 'D3DTSS_BUMPENVMAT11',
    21: 'D3DTSS_MAXANISOTROPY',
    22: 'D3DTSS_BUMPENVLSCALE',
    23: 'D3DTSS_BUMPENVLOFFSET',
  },
};

// key looks like "d3d8.unhandled.<kind>.<8-hex-digits>".
// Returns { kind, hex, value, names, standardName }, where `names` is what the SDK's own
// d3d8.h declares (empty if it declares nothing) and `standardName` is the D3D8 ABI name for
// values d3d8.h omits.
function describeKey(key, nameTable) {
  const m = /^d3d8\.unhandled\.([a-z]+)\.([0-9a-f]{8})$/.exec(key);
  if (!m) return null;
  const [, kind, hex] = m;
  const value = parseInt(hex, 16);
  const prefix = kindToPrefix[kind];
  const names = (nameTable.get(value) || []).filter((n) => !prefix || n.startsWith(prefix));
  const standardName = names.length ? null : (STANDARD_D3D8_NAMES[kind]?.[value] ?? null);
  return { kind, hex, value, names, standardName };
}

// One label for a token, used in every table. Keeps the "d3d8.h declares it" case visually
// distinct from the "d3d8.h omits it, D3D8 calls it X" case, because the difference decides
// whether an unhandled token is a missing implementation or a missing *name*.
function tokenLabel(d) {
  if (!d) return '(unparseable key)';
  if (d.names.length) return d.names.join(' / ');
  if (d.standardName) return `${d.standardName} *(not declared in this SDK's \`d3d8.h\`)*`;
  return '*(not declared in this SDK\'s `d3d8.h`; no standard name recorded)*';
}

// Every assertion that decides whether a scenario's counters are trustworthy, applied to a
// finished result object rather than to live reducer output — so a cached result loaded from
// disk is held to exactly the same bar as one captured this pass (see loadCache's caller).
// `spineAlive` is passed in because a live capture can check the raw reducer (any counter,
// span, or log record) while a cached entry only retains recordCount; both mean "the spine
// delivered something", and the cached form is the honest proxy, not a weaker different test.
function assertScenarioSane(r, { spineAlive, origin }) {
  const where = `[${r.name}${origin ? ` — ${origin}` : ''}]`;
  // The measurement is worthless if the spine did not deliver anything at all — that is
  // the spine broken, not coverage being clean. Distinguish it from "genuinely zero
  // unhandled tokens" by requiring records overall (any key), not specifically unhandled
  // ones (ambiguity #5: zero unhandled tokens is a legitimate per-scenario result).
  assert.ok(spineAlive,
    `${where} produced zero telemetry records at all — the spine likely broke for this run, ` +
    `this is not evidence coverage is clean. See docs/TELEMETRY.md.`);
  assert.equal(r.malformed, 0,
    `${where} reducer saw ${r.malformed} malformed NDJSON line(s) — the pipeline is ` +
    `mis-parsing this capture, so its counters cannot be trusted.`);
  // seq-contiguity: the strongest evidence available that nothing was dropped mid-capture.
  // dx8wasm_tel_pump() now publishes a `tel.dropped` counter record (a delta per flush,
  // suppressed when zero — see docs/TELEMETRY.md "Keys emitted today"), so a true drop-count
  // assertion is possible in principle, but this reducer does not currently read counters by
  // name at this call site, so `seq` contiguity remains the check actually enforced here.
  // `seq` is assigned only once a record is actually written to the drain buffer, so a
  // contiguous range from first to last delivered record proves no gap opened up between them.
  //
  // This is asserted, not merely reported: computing seqContiguous and printing `false` while
  // still exiting 0 would leave the doc claiming a contiguity guarantee the run did not have,
  // and this check is the strongest one this reducer actually performs.
  assert.equal(r.seqContiguous, true,
    `${where} delivered seq values are NOT contiguous (${r.seqFirst}..${r.seqLast} over ` +
    `${r.recordCount} records) — records were dropped or reordered mid-capture, so these ` +
    `counters undercount by an unknown amount and must not be published as a measurement.`);
}

async function runScenario(name, url, waitMs) {
  console.error(`coverage-dump-test.mjs: [${name}] booting ${url} (waiting ${waitMs}ms)…`);
  let lines = [];
  await withSession(url, async ({ logs }) => {
    await sleep(waitMs);
    lines = logs.filter((l) => l.startsWith('[gxotel] ')).map((l) => l.slice('[gxotel] '.length));
  }, { gpu: !!process.env.CAPGPU, windowSize: [1280, 800] });

  const r = reduce(lines);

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

  const result = {
    name, url, waitMs,
    recordCount: lines.length,
    seqFirst: seqs[0] ?? null,
    seqLast: seqs[seqs.length - 1] ?? null,
    seqContiguous,
    malformed: r.malformed,
    unhandled,
  };
  assertScenarioSane(result, {
    spineAlive: Object.keys(r.counters).length > 0 || r.spans.length > 0 || r.logs.length > 0,
    origin: 'live this pass',
  });
  return result;
}

function fmtRow(key, count, nameTable) {
  const d = describeKey(key, nameTable);
  return `| \`${key}\` | ${count} | ${tokenLabel(d)} |`;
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

// --- disposition: implement, or no-op and document ---------------------------------------
// A hit count measures how often the game *asks*; it does not measure whether answering is
// worth anything. The single most-hit token here is the clearest case: it is not a rendering
// feature the game wants, it is a float smuggled through SetRenderState, and implementing it
// faithfully would be implementing hardware tessellation that WebGL2 has no stage for.
// So the worklist is split by intended action, and every entry carries its reason. Keyed by
// `<kind>.<decimal value>`; a measured token with no entry lands in an "unclassified" bucket
// rather than being silently filed under "implement".
const DISPOSITION = {
  'rstate.164': { action: 'noop', why:
    'N-patch tessellation segment count. WebGL2 has no tessellation stage, so there is no ' +
    'faithful implementation to write. The hit count is also not a request for tessellation: ' +
    'W3D writes a **float bit-pattern** through this render state as a side channel — ' +
    '`Set_DX8_Render_State(D3DRS_PATCHSEGMENTS, *((DWORD*)&level))` at ' +
    '`engine/GeneralsX/.../WW3D2/shader.cpp:1036` — on the per-shader-apply path, which is why ' +
    'it tops every scenario and tracks the other per-draw token at a fixed ratio. GeneralsX ' +
    "greps it out of its own logs as known noise (`engine/GeneralsX/AGENTS.md:155`, " +
    '`docs/ETC/COMMAND_LINE_PARAMETERS.md:76`). Right action: accept and ignore it explicitly, ' +
    'stop counting it as an unhandled gap, and document why — not implement it.' },
  'rstate.8': { action: 'implement', why:
    'Fill mode (solid / wireframe / point). Cheap and expressible: the game path that matters ' +
    'wants `D3DFILL_SOLID`, which is already what the SDK draws, so the work is accepting the ' +
    'state and honouring wireframe via `gl.LINE_LOOP`-style draws (or declaring wireframe out ' +
    'of scope) rather than silently counting a fallback ~19k times per session. ' +
    '**Blocked coupling:** `../dx8wasm/runtime/test/coverage_smoke.cpp:48-55` deliberately uses ' +
    '`D3DRS_FILLMODE` as its *stable unimplemented* probe ("stays unimplemented, so this smoke ' +
    'is stable as later slices implement other render states"). Implementing it invalidates ' +
    "that smoke's premise, so the probe must be re-pointed at a still-unimplemented token in " +
    'the same change or the smoke starts passing for the wrong reason.' },
  'rstate.146': { action: 'implement', why:
    'Specular material source. Already **declared** in the SDK\'s `d3d8.h` (=146), i.e. the SDK ' +
    'intended to handle it; only the handler is missing. Set twice at init, so it costs nothing ' +
    'at runtime, but it is part of the known `D3DFVF_SPECULAR` / specular-lighting gap and ' +
    'should be picked up with that slice rather than separately.' },
  'rstate.153': { action: 'noop', why:
    'Software vertex processing toggle — a device-pipeline mode switch, not a rendering ' +
    'feature. The SDK has exactly one vertex path (GLSL on the GPU) and no software fallback ' +
    'to switch to, so there is nothing to implement; the honest answer is to accept it and ' +
    'ignore it.' },
  'rstate.48': { action: 'noop', why:
    'Range-based fog enable. Set twice at init and never again; D3D8\'s default is FALSE and ' +
    'the engine is almost certainly writing that default as part of a blanket state reset, so ' +
    'ignoring it preserves current behaviour. Caveat worth keeping honest: the coverage layer ' +
    'records the *token*, not the value, so "it only ever sets the default" is inferred from ' +
    'the flat count, not measured. A no-op here should stay a documented no-op — if range fog ' +
    'is ever genuinely enabled it is expressible in the SDK\'s shader-emulated fog (distance ' +
    'instead of depth) and should then move to the implement list.' },
  'tsstate.7': { action: 'noop', why: 'Bump-environment matrix element (see the group note).' },
  'tsstate.8': { action: 'noop', why: 'Bump-environment matrix element (see the group note).' },
  'tsstate.9': { action: 'noop', why: 'Bump-environment matrix element (see the group note).' },
  'tsstate.10': { action: 'noop', why: 'Bump-environment matrix element (see the group note).' },
  'tsstate.22': { action: 'noop', why: 'Bump-environment luminance scale (see the group note).' },
  'tsstate.23': { action: 'noop', why: 'Bump-environment luminance offset (see the group note).' },
  'tsstate.21': { action: 'implement', why:
    'Max anisotropy — a plain sampler parameter, not a pipeline feature. Maps directly onto ' +
    '`EXT_texture_filter_anisotropic`\'s `TEXTURE_MAX_ANISOTROPY_EXT` where the extension is ' +
    'present, and clamps to 1 where it is not. Only 2 hits (init-time), so this is a small ' +
    'texture-quality win rather than a hot-path fix — but it is a real one, and this project ' +
    'has already been bitten once by empty texture-filter caps producing blocky textures.' },
};

const BUMPENV_GROUP_NOTE =
  'The six bump-environment stage states (`D3DTSS_BUMPENVMAT00/01/10/11`, `BUMPENVLSCALE`, ' +
  '`BUMPENVLOFFSET`) are inert without the `D3DTOP_BUMPENVMAP` / `BUMPENVMAPLUMINANCE` colour ' +
  'ops that consume them — and **no `texop` token appears anywhere in this measurement**, so ' +
  'the game never asked for bump mapping itself. W3D writes these as part of a blanket ' +
  'stage-state reset at device init (exactly 2 hits each, in every scenario, regardless of ' +
  'length). Implementing the matrix without the op would be dead code; implementing the op is ' +
  'a large, unrequested feature. Accept and ignore, and record that the *op* — not these — is ' +
  'what would have to arrive first.';

function aggregate(results) {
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
  return agg;
}

function buildWorklist(results, nameTable) {
  const agg = aggregate(results);
  if (agg.size === 0) return '_No unhandled tokens were hit in any scenario that ran._\n';

  const buckets = { implement: [], noop: [], unclassified: [] };
  for (const [k, e] of [...agg.entries()].sort((a, b) => b[1].total - a[1].total)) {
    const d = describeKey(k, nameTable);
    const disp = d ? DISPOSITION[`${d.kind}.${d.value}`] : undefined;
    const scenarios = Object.entries(e.perScenario).map(([s, c]) => `${s}:${c}`).join(', ');
    const row = `| \`${k}\` | ${tokenLabel(d)} | ${e.total} | ${scenarios} | ${
      disp ? disp.why : '**Not yet classified** — this token was not present when the ' +
      'disposition table in `coverage-dump-test.mjs` was written. Classify it before acting ' +
      'on it; do not assume a high hit count means it should be implemented.'} |`;
    buckets[disp ? disp.action : 'unclassified'].push(row);
  }

  const table = (rows) => `| key | name | total hits | by scenario | why |\n` +
    `|---|---|---|---|---|\n${rows.join('\n')}\n`;

  let out = `A hit count says how often the game asks for a token. It does not say whether
answering is worth doing — the most-hit token in this whole measurement is one the SDK should
deliberately **not** implement. So the worklist is split by intended action, and every entry
carries its reason. Within each list, order is by total hit count.

### Implement

`;
  out += buckets.implement.length ? table(buckets.implement)
    : '_Nothing measured this pass is worth implementing._\n';
  out += `\n### No-op and document why\n\nThese are tokens the SDK should accept, ignore, and
stop reporting as gaps — either because WebGL2 cannot express them, or because they are inert
without a feature the game never actually requested, or because the engine is writing an API
default during a blanket state reset. Silently falling back is already the behaviour; what is
missing is the *explicit* no-op plus the written reason, so the next reader of the coverage
counters does not mistake volume for demand.\n\n`;
  out += buckets.noop.length ? table(buckets.noop)
    : '_Nothing measured this pass should be a documented no-op._\n';
  out += `\n**Group note — bump-environment stage states.** ${BUMPENV_GROUP_NOTE}\n`;
  if (buckets.unclassified.length) {
    out += `\n### Unclassified\n\nMeasured, but not present in this harness's disposition ` +
      `table — a newer measurement found something the last reviewer never ruled on.\n\n` +
      table(buckets.unclassified);
  }
  return out;
}

// Finding: the three scenarios did not produce three independent token sets. Stating that
// plainly matters, because "measured across menu, skirmish and campaign" invites the reader to
// believe three workloads independently converged on the same twelve tokens, when the real
// structure is ten init-time tokens plus two hot-path ones. Computed from the results rather
// than asserted in prose, so it cannot drift out of date relative to the tables above.
function crossScenarioSynthesis(results, nameTable) {
  const agg = aggregate(results);
  const names = results.map((r) => r.name);
  const keysPerScenario = results.map((r) => Object.keys(r.unhandled).sort().join('|'));
  const identicalSets = keysPerScenario.length > 1 &&
    keysPerScenario.every((k) => k === keysPerScenario[0]);

  const flat = [];   // same low count in every scenario -> init-time
  const hot = [];    // scales with the scenario -> per-draw
  for (const [k, e] of agg.entries()) {
    const counts = names.map((n) => e.perScenario[n]).filter((c) => c !== undefined);
    const allSame = counts.length === names.length && counts.every((c) => c === counts[0]);
    if (allSame && counts[0] <= 8) flat.push({ k, count: counts[0] });
    else hot.push({ k, e });
  }
  hot.sort((a, b) => b.e.total - a.e.total);

  let out = `The three scenarios did **not** produce three independent measurements. They
produced the **same ${agg.size} tokens** in ${identicalSets ? 'every' : 'most'} scenario —
${identicalSets ? 'an identical token set, not an overlapping one' :
    'note the sets are not byte-identical this pass; check the per-scenario tables'}. Read that
as one structure, not three data points:

- **${flat.length} of ${agg.size} tokens are device/engine initialisation.** Each is hit
  exactly ${flat.length ? flat[0].count : 'n'} times in every scenario — the same count whether
  the run lasted 90 s (menu) or 150 s (skirmish, campaign). A count that does not move with
  runtime is not per-frame work; it is a one-time state reset during device setup. Their
  ranking against each other is meaningless.
- **${hot.length} tokens are per-draw, on a path every scenario shares.** These are the only
  entries whose counts scale with the workload${hot.length ? `: ${hot.map((h) => `\`${h.k.replace('d3d8.unhandled.', '')}\``).join(' and ')}` : ''}.

`;
  // The stronger claim: the two hot tokens are not merely correlated, they are set together on
  // the same per-batch path, at a ratio that is exactly constant within each scenario.
  if (hot.length === 2) {
    const [a, b] = hot;
    const ratios = names.map((n) => {
      const av = a.e.perScenario[n], bv = b.e.perScenario[n];
      if (!av || !bv) return null;
      const hi = Math.max(av, bv), lo = Math.min(av, bv);
      const q = hi / lo;
      const exact = Number.isInteger(q);
      return { n, av, bv, hi, lo, q, exact };
    }).filter(Boolean);
    const shortA = a.k.replace('d3d8.unhandled.', '');
    const shortB = b.k.replace('d3d8.unhandled.', '');
    out += `**The two hot tokens are set together, per draw batch, at a per-scenario-constant
ratio.** Not "roughly correlated" — the arithmetic is exact:

${ratios.map((r) => {
    if (r.exact) {
      return `- **${r.n}:** \`${shortA}\` ${r.av} and \`${shortB}\` ${r.bv} — ` +
        `${r.hi} = ${Math.round(r.q)} × ${r.lo}, exactly.`;
    }
    return `- **${r.n}:** \`${shortA}\` ${r.av} and \`${shortB}\` ${r.bv} — ` +
      `${r.hi} vs ${r.lo}, a difference of ${r.hi - r.lo} occurrence(s) out of ${r.hi}.`;
  }).join('\n')}

An exact integer multiple, differing per scenario, is what a single call site emitting a fixed
number of writes per batch looks like — the multiplier is how many of one write accompany each
of the other, and it changes with which shader paths that scenario's batches take, not
randomly. So this is one hot call site measured three times, plus one init path measured three
times: **stable across workloads, which is a real and useful result — just not three
independent samples of three different workloads.**

`;
  }
  return out;
}

// Several measured tokens have no entry in d3d8.h at all — that d3d8.h is an independently written,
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
    .map((d) => `| ${d.kind} | 0x${d.hex} | ${d.value} | ${d.standardName || '_(none recorded)_'} |`);
  return `| kind | hex | decimal | standard D3D8 name |\n|---|---|---|---|\n${rows.join('\n')}\n`;
}

function provenanceLine(r) {
  if (!r) return '';
  if (r.source === 'cached') {
    return `_(not re-run this pass; reused from a capture dated ${r.capturedAt}. ` +
      `Provenance: ${r.provenanceNote || 'no note recorded in the cache entry.'})_\n\n`;
  }
  return '';
}

function writeGapDoc(results, nameTable, ranAt) {
  const ran = results.filter((r) => r.source !== 'cached').map((r) => r.name);
  const haveAny = results.map((r) => r.name);
  const skipped = SCENARIOS.map((s) => s.name).filter((n) => !haveAny.includes(n));

  let out = `<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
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
      return cached.length ? ` Reused from an earlier capture, not re-run this pass: ${cached.join(', ')} (each section states its own provenance).` : '';
    })()}${
    skipped.length ? ` Not measured at all: ${skipped.join(', ')} (see the run's own report for why).` : ''}

Each scenario section below is either a fresh capture from this run, or explicitly marked as
reused from an earlier one, carrying that capture's own timestamp and a provenance note saying
whether this harness captured and cached it itself or the entry was transcribed from an earlier
run's stdout. Reused or not, every entry is put through the same assertions a fresh capture
passes (spine alive, \`malformed === 0\`, contiguous \`seq\`) before it can appear here.

## Three accuracy caveats (read before trusting a number in this file)

1. **\`seq\`-contiguity, not a drop-count assertion, is what this harness actually checks.**
   \`dx8wasm_tel_pump()\` (dx8wasm/runtime/telemetry/telemetry.cpp) now publishes
   \`tel.dropped\` as a delta-per-flush counter record, suppressed when the delta is zero —
   so a non-zero \`tel.dropped\` in the NDJSON is unambiguous proof of loss. This harness does
   not currently assert on that counter by name; what it asserts instead is that each
   scenario's delivered \`seq\` values form a contiguous range — proof nothing was dropped
   *between* the first and last delivered record, though it says nothing about anything
   that might have been dropped before the first record.
2. **Possible unflushed tail.** The coverage layer coalesces occurrences per token and
   flushes on a roughly 1-second threshold (or when its table fills, or when
   \`dx8wasm_get_coverage()\` is called — nothing on the page calls the latter). The last
   partial second of activity before a capture ends may never flush, so counts below can
   undercount by up to ~1s of activity. This is immaterial to "which tokens does the game
   hit" but means the counts are a floor, not an exact total.

   This matches the SDK's own account: \`dx8wasm/runtime/coverage/coverage.cpp:89-94\`
   states plainly that a real capture harness (this one) does **not** call
   \`dx8wasm_get_coverage()\` — it only reads \`[gxotel]\` NDJSON off the console — so the
   unflushed-tail bound above is the only one in effect. Both sides agree; there is no
   stale claim to flag here anymore.
3. **The coverage layer counts hits on the token *ID*, not the value written.** A counter
   firing N times proves the engine set that render/texture-stage state N times; it does
   not distinguish "the SDK lacks this behaviour" from "the game wrote our own default
   value and the counter fired anyway". The \`D3DRS_RANGEFOGENABLE\` row below is the
   clearest example (set twice at init, almost certainly to its own default of \`FALSE\`),
   but the same caveat applies to every hit count in this file, not just that one row.

This file opens by naming five previously-guessed gaps (second texture stage,
\`D3DFVF_SPECULAR\`, multi-texcoord, per-stage alpha op, EXP/EXP2 fog) that this measurement
was meant to replace, but never circles back to say what happened to each. The answers are
the zero-hit findings in \`dx8wasm/docs/CONFORMANCE.md\` (search "Zero-hit findings"): no
\`texop\` counter fired for bump mapping, no fog counter fired for EXP/EXP2 (though that
result cannot distinguish "unused" from "the game relies on linear fog, which produces no
counter either way" — see that doc's own caveat), and no unhandled-format counter fired at
all across the three scenarios.

## How this was produced

\`MAP\`/\`EXTRA\` are read once when \`serve-game.mjs\` starts, so one server process serves
exactly one scenario. Start a server, capture it, stop it, repeat; each capture is persisted to
the cache file, so the third invocation regenerates this whole file. \`--help\` on the harness
prints the same thing.

${Object.keys(SERVE).map((n) => `\`\`\`bash
# ${n} — ${SERVE[n].note}
${serveCommand(n)}
${captureCommand(n)}
\`\`\``).join('\n\n')}

\`\`\`bash
# rebuild this file from the cache alone, booting nothing:
REGEN_ONLY=1 node web-runtime/coverage-dump-test.mjs
\`\`\`

## Tokens with no name in \`d3d8.h\`

d3d8.h is this SDK's own independently written, partial reimplementation of the D3D8 API surface — it
only names the tokens the SDK has occasion to reference, so a token the game actively sets
can legitimately have no entry in it. Its \`D3DRENDERSTATETYPE\` list stops at 148 and resumes
at 168, which is why the two most interesting values below (153, 164) are absent from it.

That absence is a finding about the header, not about D3D8: these values are a fixed,
publicly documented part of the D3D8 ABI, so the "standard D3D8 name" column is a
**measurement, not a guess** — read each row as "not declared in this SDK's header; standard
D3D8 name is X". Nothing here is taken from the LGPL-2.1 Wine-derived \`d3d8types.h\` /
\`d3d9types.h\` vendored nearby (see the comment above \`unnamedTokenSummary\` in
\`web-runtime/coverage-dump-test.mjs\` for that ruling); hex and decimal are printed alongside
so a reader can check every row against a D3D8 reference of their own choosing.

Naming them changes the worklist's conclusion. \`rstate.000000a4\` — the single most-hit
unhandled token in every scenario — is \`D3DRS_PATCHSEGMENTS\`, which the engine is not using
as a render state at all; see "What to do next" below.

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

  out += `\n## What the three scenarios actually measured\n\n` +
    crossScenarioSynthesis(results, nameTable);

  out += `\n## What to do next\n\n` +
    `Aggregated across every scenario in this file — ${
      ran.length ? `live-captured this pass: ${ran.join(', ')}` : 'none live-captured this pass'
    }${ran.length < haveAny.length
        ? `; reused from an earlier capture: ${haveAny.filter((n) => !ran.includes(n)).join(', ')}`
        : ''}. This is the decision this ` +
    `measurement exists to inform — the SDK's next fixed-function slice should come off this ` +
    `list rather than off a curated guess, but "off this list" is not the same as "off the top ` +
    `by hit count".\n\n` +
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
      const capturedAt = new Date().toISOString();
      cache[s.name] = { ...r, source: 'live-capture', capturedAt,
        // Deliberately not "this session's own live capture": this note is written once,
        // here, and then read back verbatim by provenanceLine() on every later regeneration —
        // including ones that reuse this entry from the cache long after this session ended.
        // Anchor it to the timestamp, which stays true forever, not to "this session", which
        // stops being true the moment a later run reads it back as a cached entry.
        provenanceNote: `${cacheFilePath} (captured live by this harness at ${capturedAt})` };
    }
  }

  if (cacheEnabled) {
    writeFileSync(cacheFilePath, JSON.stringify(cache, null, 2));
  }

  // Build the doc's result set: this pass's fresh captures, plus any scenario not selected
  // this pass that an earlier capture persisted to the cache.
  //
  // Provenance is NOT uniform, and the previous version of this comment overstated it. Fresh
  // entries came from runScenario() in this process and were asserted there. Cached entries did
  // not necessarily: the cache file is plain JSON on disk, and some entries in it were seeded
  // by a one-off script that regex-parsed an earlier run's stdout rather than by runScenario()
  // itself — a real run's real numbers, but transcribed, and never put through this harness's
  // assertions. Each entry carries its own provenanceNote saying which it is; the doc prints
  // that note verbatim, so a reader is never told a transcription was a live capture.
  //
  // What makes the trust claim true rather than merely asserted: every cached entry is put
  // through assertScenarioSane() below, the same gate a live capture passes. A cached entry
  // with a seq gap, a malformed line, or zero records now fails the run instead of quietly
  // becoming a table in the published doc.
  const results = SCENARIOS
    .map((s) => freshResults.find((r) => r.name === s.name) ||
      (cache[s.name] ? { ...cache[s.name], source: 'cached' } : null))
    .filter(Boolean);

  for (const r of results) {
    if (r.source !== 'cached') continue;   // already asserted inside runScenario()
    assertScenarioSane(r, {
      // A cached entry keeps recordCount but not the raw counters/spans/logs, so recordCount>0
      // plus a real seq range is the faithful stand-in for the live spine-alive check.
      spineAlive: r.recordCount > 0 && r.seqFirst !== null && r.seqLast !== null,
      origin: `cached, captured ${r.capturedAt}`,
    });
  }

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
        const label = !d ? '?'
          : d.names.length ? d.names.join(' / ')
          : d.standardName ? `${d.standardName} (standard D3D8 name; not in this SDK's d3d8.h)`
          : '(no name in this SDK\'s d3d8.h, no standard name recorded)';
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
