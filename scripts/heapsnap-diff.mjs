// SPDX-License-Identifier: GPL-3.0-or-later
// Compare two V8 .heapsnapshot files (e.g. the soak's HEAPSNAP=1 output) by constructor: count and
// self size per (node type, name), and print the groups that grew the most from A to B. Strings are
// grouped by their first 60 characters so a flood of similar log lines shows up as one row.
// Usage: node scripts/heapsnap-diff.mjs A.heapsnapshot B.heapsnapshot [topN=25]
import { readFileSync } from 'node:fs';

function summarize(file) {
  const snap = JSON.parse(readFileSync(file, 'utf8'));
  const m = snap.snapshot.meta;
  const nf = m.node_fields, types = m.node_types[0], N = nf.length;
  const iType = nf.indexOf('type'), iName = nf.indexOf('name'), iSize = nf.indexOf('self_size');
  const nodes = snap.nodes, strings = snap.strings;
  const groups = new Map();
  let total = 0;
  for (let i = 0; i < nodes.length; i += N) {
    const t = types[nodes[i + iType]];
    let name = strings[nodes[i + iName]];
    if (t === 'string' || t === 'concatenated string' || t === 'sliced string') name = JSON.stringify(name.slice(0, 60));
    const key = `${t}\t${name}`;
    const sz = nodes[i + iSize];
    total += sz;
    const g = groups.get(key) || { count: 0, size: 0 };
    g.count++; g.size += sz;
    groups.set(key, g);
  }
  return { groups, total, count: nodes.length / N };
}

const [a, b, topN = 25] = process.argv.slice(2);
if (!a || !b) { console.error('usage: heapsnap-diff.mjs A.heapsnapshot B.heapsnapshot [topN]'); process.exit(2); }
const A = summarize(a), B = summarize(b);
const MB = (x) => (x / 1048576).toFixed(2);
console.log(`A: ${MB(A.total)} MB in ${A.count} nodes   B: ${MB(B.total)} MB in ${B.count} nodes   delta ${MB(B.total - A.total)} MB`);
const rows = [];
for (const [k, g] of B.groups) {
  const o = A.groups.get(k) || { count: 0, size: 0 };
  rows.push({ k, dc: g.count - o.count, ds: g.size - o.size, c: g.count, s: g.size });
}
for (const [k, o] of A.groups) if (!B.groups.has(k)) rows.push({ k, dc: -o.count, ds: -o.size, c: 0, s: 0 });
rows.sort((x, y) => y.ds - x.ds);
console.log('  delta MB | delta count |   B count | type / name');
for (const r of rows.slice(0, Number(topN))) {
  console.log(`${MB(r.ds).padStart(10)} | ${String(r.dc).padStart(11)} | ${String(r.c).padStart(9)} | ${r.k.replace('\t', ' / ')}`);
}
