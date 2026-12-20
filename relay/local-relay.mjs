// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the REAL relay Worker (src/worker.mjs) under Node, with an in-memory R2 stand-in
// (r2-stub.mjs), for local development and the end-to-end tests. Nothing here re-implements the
// relay's checks: each HTTP request is turned into a fetch Request and handed to the Worker's own
// handler, exactly as the Workers runtime does.
//
//   node relay/local-relay.mjs                       # :8787, origin http://127.0.0.1:8200, objects in RAM
//   (switches: startLocalRelay({ streamConfig: '{"replays":{"mode":"off"}}' }) as a module)
//   PORT=8787 ORIGINS=http://127.0.0.1:8200 DIR=/tmp/gx-relay node relay/local-relay.mjs
//
// As a module: startLocalRelay({ port, origins, dir }) -> { url, r2, log, setHook(f), setStreamConfig(text), close() }. `log` gets one
// entry per request ({ method, path, status, origin }), the test's witness of "no request arrived".
// Like the Worker, it never records the client's address.
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { handle } from './src/worker.mjs';
import { R2Stub } from './r2-stub.mjs';
import { BudgetNamespaceStub } from './budget-stub.mjs';

export async function startLocalRelay({ port = 0, origins = [], dir = null, host = '127.0.0.1', hook = null, streamConfig = undefined } = {}) {
  const r2 = new R2Stub({ dir });
  const log = [];
  let hookFn = hook;
  const env = { DATASET: r2, BUDGET: new BudgetNamespaceStub(), ALLOWED_ORIGINS: origins.join(','), STREAM_CONFIG: streamConfig };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    const entry = { method: req.method, path: req.url, origin: req.headers.origin || null, bytes: body.length,
      contentType: req.headers['content-type'] || null, referer: !!req.headers.referer, cookie: !!req.headers.cookie,
      status: 0, at: Date.now() };
    log.push(entry);
    let resp;
    // Tests: a hook answers a bare status (e.g. 503 once, to exercise the retry queue), or
    // { status, error } to choose the body's error text, or { delay } (with or without a status) to
    // play a slow relay. A client that hangs up during the delay is never handed to the Worker and is
    // logged with status 499, like a request that did not finish arriving.
    let forced = hookFn ? hookFn(entry) : null;
    if (forced && forced.delay) {
      let gone = false;
      res.on('close', () => { if (!res.writableFinished) gone = true; });
      await new Promise((r) => setTimeout(r, forced.delay));
      if (gone) { entry.status = 499; return; }
      forced = forced.status ? forced : null;
    }
    if (forced) resp = new Response(JSON.stringify({ error: forced.error || 'forced by test' }),
      { status: forced.status || forced, headers: { 'Access-Control-Allow-Origin': entry.origin || '*' } });
    else {
      const request = new Request(`http://${host}${req.url}`, {
        method: req.method, headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
      });
      resp = await handle(request, env);
    }
    entry.status = resp.status;
    const out = Buffer.from(await resp.arrayBuffer());
    res.writeHead(resp.status, Object.fromEntries(resp.headers));
    res.end(out);
  });
  await new Promise((r) => server.listen(port, host, r));
  const url = `http://${host}:${server.address().port}`;
  return { url, r2, log, server, setHook: (f) => { hookFn = f; }, setStreamConfig: (t) => { env.STREAM_CONFIG = t; }, close: () => new Promise((r) => server.close(r)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8787);
  const origins = (process.env.ORIGINS || 'http://127.0.0.1:8200').split(',');
  const relay = await startLocalRelay({ port, origins, dir: process.env.DIR || null });
  console.log(`local relay on ${relay.url} (allowed origins: ${origins.join(', ')}${process.env.DIR ? `; objects mirrored to ${process.env.DIR}` : ''})`);
  setInterval(() => {}, 1 << 30);
}
