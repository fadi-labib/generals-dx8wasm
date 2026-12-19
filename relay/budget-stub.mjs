// SPDX-License-Identifier: GPL-3.0-or-later
// In-memory stand-in for the BUDGET Durable Object namespace (tests and local-relay.mjs). It runs
// the real BudgetCounter class on a Map-backed storage, so the counting logic is the shipped code.
import { BudgetCounter } from './src/budget.mjs';

class MemStorage {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.get(k); }
  async put(k, v) { this.m.set(k, v); }
}

export class BudgetNamespaceStub {
  constructor() { this.counters = new Map(); }
  idFromName(name) { return name; }
  get(id) {
    if (!this.counters.has(id)) this.counters.set(id, new BudgetCounter({ storage: new MemStorage() }, {}));
    const c = this.counters.get(id);
    return { fetch: (url) => c.fetch(new Request(url)), count: () => c.state.storage.m.get('n') || 0 };
  }
}
