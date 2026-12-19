// SPDX-License-Identifier: GPL-3.0-or-later
// Daily upload budget per stream: one Durable Object per "<stream>/<yyyy-mm-dd>" (UTC), holding a
// bare counter. R2 listing only counts per tab, so this is what bounds a whole stream per day. It
// is a plain fetch-based Durable Object (no base class, no RPC), which workerd runs as is and which
// Node can run too, so the tests exercise the shipped class.
//
// Policy (the Worker side, below): an upload RESERVES a unit atomically before it is written (so
// concurrent uploads cannot overshoot the cap) and RELEASES it if nothing was stored. If the
// counter is unreachable, uploads fail CLOSED (503, the page retries); only the read-only
// /v1/config fails open (a counter error reads as "not spent").
export class BudgetCounter {
  constructor(state) { this.state = state; this.chain = Promise.resolve(); }
  // GET /take?cap=N  reserves a unit: {ok:true} while the count is under N, else {ok:false}.
  // GET /release     gives one back (never below 0).   GET /spent?cap=N  {ok:true} once the count reached N.
  // Requests are run one at a time through a promise chain, so the read-modify-write below is atomic
  // even where storage calls interleave (the Node stub); in workerd input gates already guarantee it.
  fetch(request) {
    const run = this.chain.then(() => this.handle(request));
    this.chain = run.catch(() => {});
    return run;
  }
  async handle(request) {
    const url = new URL(request.url);
    const cap = Number(url.searchParams.get('cap'));
    const n = (await this.state.storage.get('n')) || 0;
    if (url.pathname === '/spent') return Response.json({ ok: n >= cap });
    if (url.pathname === '/take') {
      if (!(n < cap)) return Response.json({ ok: false });
      await this.state.storage.put('n', n + 1);
      return Response.json({ ok: true });
    }
    if (url.pathname === '/release') {
      await this.state.storage.put('n', Math.max(0, n - 1));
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
// /v1/config: fail open, a counter error reads as "not spent".
export async function budgetSpent(env, stream, cap, now) {
  if (!env.BUDGET) return false;
  try { return await ask(env, stream, now, 'spent', cap); } catch { return false; }
}
// Reserve one unit: 'ok', 'spent' (cap reached) or 'unavailable' (counter error: caller fails closed).
export async function reserveBudget(env, stream, cap, now) {
  if (!env.BUDGET) return 'ok';
  try { return (await ask(env, stream, now, 'take', cap)) ? 'ok' : 'spent'; } catch { return 'unavailable'; }
}
// Give a reservation back. Never throws (a lost release only under-counts capacity for the day).
export async function releaseBudget(env, stream, now) {
  if (!env.BUDGET) return;
  try { await ask(env, stream, now, 'release', 0); } catch { /* nothing more to do */ }
}
