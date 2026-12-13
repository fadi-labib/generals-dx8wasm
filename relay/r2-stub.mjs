// SPDX-License-Identifier: GPL-3.0-or-later
// A small stand-in for the Workers R2 binding, covering exactly what src/worker.mjs uses: put
// (with the conditional If-None-Match: * form: returns null when the key exists, as R2 does when
// a put's precondition fails), head, get and list({prefix, limit}). Optionally mirrors every
// object to a directory, keyed by its R2 key, so a test can inspect what was "uploaded".
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

async function toBytes(v) {
  if (typeof v === 'string') return new TextEncoder().encode(v);
  if (v instanceof Uint8Array) return new Uint8Array(v);
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (v && typeof v.arrayBuffer === 'function') return new Uint8Array(await v.arrayBuffer());
  throw new Error('r2-stub: unsupported put value');
}

function ifNoneMatchStar(onlyIf) {
  if (!onlyIf) return false;
  if (onlyIf instanceof Headers) return onlyIf.get('If-None-Match') === '*';
  return onlyIf.etagDoesNotMatch === '*';
}

export class R2Stub {
  constructor({ dir = null } = {}) { this.objects = new Map(); this.dir = dir; this.puts = 0; this.rejectedPuts = 0; }
  async put(key, value, opts = {}) {
    if (ifNoneMatchStar(opts.onlyIf) && this.objects.has(key)) { this.rejectedPuts++; return null; }
    const body = await toBytes(value);
    this.objects.set(key, { body, httpMetadata: opts.httpMetadata || {} });
    this.puts++;
    if (this.dir) { const f = join(this.dir, key); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); }
    return { key, size: body.length };
  }
  async head(key) { const o = this.objects.get(key); return o ? { key, size: o.body.length } : null; }
  async get(key) {
    const o = this.objects.get(key);
    return o ? { key, size: o.body.length, arrayBuffer: async () => o.body.slice().buffer, text: async () => new TextDecoder().decode(o.body) } : null;
  }
  async list({ prefix = '', limit = 1000 } = {}) {
    const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
    return { objects: keys.slice(0, limit).map((key) => ({ key, size: this.objects.get(key).body.length })), truncated: keys.length > limit };
  }
  keys() { return [...this.objects.keys()].sort(); }
}
