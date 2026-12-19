// SPDX-License-Identifier: GPL-3.0-or-later
// Daily upload budget per stream: one Durable Object per "<stream>/<yyyy-mm-dd>" (UTC), holding a
// counter. R2 listing only counts per tab, so this is what bounds a whole stream per day. The
// Worker never stores anything about who asked: the counter is a bare number.
//
// Under workerd the class must extend DurableObject for the Worker to call take()/spent() as RPC;
// that module exists only there, so under Node (tests, local-relay) a minimal base is used.
let Base = class { constructor(ctx, env) { this.ctx = ctx; this.env = env; } };
try { ({ DurableObject: Base } = await import('cloudflare:workers')); } catch { /* Node */ }

export class BudgetCounter extends Base {
  // Increments and answers true while the count is still under `cap`; false once it was reached
  // (a refused call does not count). Durable Object calls are serialised, so this is race-free.
  async take(cap) {
    const n = (await this.ctx.storage.get('n')) || 0;
    if (n >= cap) return false;
    await this.ctx.storage.put('n', n + 1);
    return true;
  }
  async spent(cap) { return ((await this.ctx.storage.get('n')) || 0) >= cap; }
}

const day = (now) => new Date(now).toISOString().slice(0, 10);
const counter = (env, stream, now) => env.BUDGET.get(env.BUDGET.idFromName(`${stream}/${day(now)}`));

// With no BUDGET binding (local development) budgets are not enforced; wrangler.toml always binds it.
export async function takeBudget(env, stream, cap, now) {
  return env.BUDGET ? counter(env, stream, now).take(cap) : true;
}
export async function budgetSpent(env, stream, cap, now) {
  return env.BUDGET ? counter(env, stream, now).spent(cap) : false;
}
