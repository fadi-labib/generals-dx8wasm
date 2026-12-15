// SPDX-License-Identifier: GPL-3.0-or-later
// Who retains objects of one constructor in a V8 .heapsnapshot? For every node named NAME, walk up
// its first non-weak retainers DEPTH levels and count the distinct retainer chains, so "860
// AudioBuffers" becomes "850 held by X.buffers[n].audioBuf, 10 by Y".
// Usage: node scripts/heapsnap-retainers.mjs FILE.heapsnapshot NAME [DEPTH=6] [topN=10]
import { readFileSync } from 'node:fs';

const [file, NAME, DEPTH = 6, TOP = 10] = process.argv.slice(2);
if (!file || !NAME) { console.error('usage: heapsnap-retainers.mjs FILE NAME [DEPTH] [topN]'); process.exit(2); }
const snap = JSON.parse(readFileSync(file, 'utf8'));
const m = snap.snapshot.meta;
const nf = m.node_fields, ef = m.edge_fields, N = nf.length, E = ef.length;
const ntypes = m.node_types[0], etypes = m.edge_types[0];
const iName = nf.indexOf('name'), iType = nf.indexOf('type'), iEdges = nf.indexOf('edge_count');
const eType = ef.indexOf('type'), eName = ef.indexOf('name_or_index'), eTo = ef.indexOf('to_node');
const { nodes, edges, strings } = snap;
const count = nodes.length / N;
const nodeName = (n) => strings[nodes[n * N + iName]];
const nodeType = (n) => ntypes[nodes[n * N + iType]];

// Reverse edges: for each node, the list of (fromNode, edgeIndex).
const firstEdge = new Uint32Array(count + 1);
for (let n = 0, e = 0; n < count; n++) { firstEdge[n] = e; e += nodes[n * N + iEdges] * E; }
firstEdge[count] = edges.length;
const ret = Array.from({ length: count }, () => []);
for (let n = 0; n < count; n++) {
  for (let e = firstEdge[n]; e < firstEdge[n + 1]; e += E) {
    const t = etypes[edges[e + eType]];
    if (t === 'weak' || t === 'shortcut') continue;
    ret[edges[e + eTo] / N].push([n, e]);
  }
}
const edgeLabel = (e) => {
  const t = etypes[edges[e + eType]];
  return t === 'element' || t === 'hidden' ? `[${edges[e + eName]}]` : `.${strings[edges[e + eName]]}`;
};
const chains = new Map();
let total = 0;
for (let n = 0; n < count; n++) {
  if (nodeName(n) !== NAME || nodeType(n) === 'string') continue;
  total++;
  const parts = [];
  let cur = n;
  const seen = new Set([cur]);
  for (let d = 0; d < Number(DEPTH); d++) {
    // prefer a non-system retainer
    const rs = ret[cur].filter(([f]) => !seen.has(f));
    if (!rs.length) break;
    const pick = rs.find(([f]) => !/^system|^\(/.test(nodeName(f))) || rs[0];
    parts.push(`${nodeName(pick[0]) || nodeType(pick[0])}${edgeLabel(pick[1]).replace(/\[\d+\]/, '[n]')}`);
    cur = pick[0]; seen.add(cur);
  }
  const k = parts.join(' <- ');
  chains.set(k, (chains.get(k) || 0) + 1);
}
console.log(`${total} nodes named ${NAME}`);
for (const [k, c] of [...chains].sort((a, b) => b[1] - a[1]).slice(0, Number(TOP))) console.log(`${String(c).padStart(6)}  ${NAME} <- ${k}`);
