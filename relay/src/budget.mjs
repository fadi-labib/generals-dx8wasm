// SPDX-License-Identifier: GPL-3.0-or-later
// Daily upload budget per stream: one Durable Object per "<stream>/<yyyy-mm-dd>" (UTC), holding a
// bare counter. R2 listing only counts per tab, so this is what bounds a whole stream per day. It
// is a plain fetch-based Durable Object (no base class, no RPC), which workerd runs as is and which
// Node can run too, so the tests exercise the shipped class.
//
// Policy (the Worker side, below): only a successfully stored upload counts, and any failure of the
// counter fails OPEN. A broken counter must neither refuse players nor take /v1/config down.
export class BudgetCounter {
  constructor(state) { this.state = state; }
  // GET /take?cap=N  increments and answers {ok:true} while the count is under N, else {ok:false}.
  // GET /spent?cap=N answers {ok:true} when the count has reached N. Calls are serialised per object.
  async fetch(request) {
    const url = new URL(request.url);
    const cap = Number(url.searchParams.get('cap'));
    const n = (await this.state.storage.get('n')) || 0;
    if (url.pathname === '/spent') return Response.json({ ok: n >= cap });
    if (url.pathname === '/take') {
      if (n >= cap) return Response.json({ ok: false });
      await this.state.storage.put('n', n + 1);
      return Response.json({ ok: true });
    }
    return new Response('not found', { status: 404 });
  }
}

const day = (now) => new Date(now).toISOString().slice(0, 10);
async function ask(env, stream, now, op, cap) {
  const stub = env.BUDGET.get(env.BUDGET.idFromName(`${stream}/${day(now)}`));
  const r = await stub.fetch(`https://budget/${op}?cap=${cap}`);
  return (await r.json()).ok === true;
}

// With no BUDGET binding (local development) budgets are not enforced; wrangler.toml always binds it.
export async function budgetSpent(env, stream, cap, now) {
  if (!env.BUDGET) return false;
  try { return await ask(env, stream, now, 'spent', cap); } catch { return false; }
}
// Called after a successful write. Never throws.
export async function countStored(env, stream, cap, now) {
  if (!env.BUDGET) return;
  try { await ask(env, stream, now, 'take', cap); } catch { /* fail open */ }
}
