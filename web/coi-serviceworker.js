// SPDX-License-Identifier: MIT
// COI (cross-origin isolation) service worker — dx8wasm distribution (sub-project F).
//
// The wasm engine uses SharedArrayBuffer + pthreads, which the browser only enables when
// the page is "crossOriginIsolated" — i.e. served with:
//   Cross-Origin-Opener-Policy: same-origin
//   Cross-Origin-Embedder-Policy: require-corp
// Our own serve-game.mjs sends those, but many free static hosts (GitHub Pages, itch.io,
// plain object storage) cannot set response headers. This service worker injects them on the
// client so the game runs cross-origin-isolated on ANY static host.
//
// Adapted from coi-serviceworker (https://github.com/gzuidhof/coi-serviceworker), MIT License,
// Copyright (c) 2021 Guido Zuidhof. The MIT permission notice is reproduced in
// THIRD_PARTY_LICENSES.md at the repository root. Include it from index.html
// with <script src="coi-serviceworker.js"></script> BEFORE loading the engine; on first load
// it registers itself and reloads the page once so it can control all subsequent requests.

if (typeof window === 'undefined') {
  // ---- service worker context ----
  self.addEventListener('install', () => self.skipWaiting());
  self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

  self.addEventListener('fetch', (event) => {
    const r = event.request;
    if (r.cache === 'only-if-cached' && r.mode !== 'same-origin') return; // Chrome quirk

    event.respondWith(
      fetch(r)
        .then((response) => {
          if (response.status === 0) return response; // opaque, leave as-is
          const headers = new Headers(response.headers);
          headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
          headers.set('Cross-Origin-Opener-Policy', 'same-origin');
          // Needed so cross-origin subresources are usable under COEP=require-corp.
          headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        })
        .catch((e) => console.error('[coi-sw]', e))
    );
  });
} else {
  // ---- page context: register + reload once to take control ----
  (function () {
    if (window.crossOriginIsolated) return; // already isolated (e.g. host sent the headers)
    if (!window.isSecureContext) return;    // SW needs https or localhost
    navigator.serviceWorker &&
      navigator.serviceWorker
        .register(new URL('coi-serviceworker.js', location), { scope: './' })
        .then((reg) => {
          reg.addEventListener('updatefound', () => location.reload());
          if (reg.active && !navigator.serviceWorker.controller) location.reload();
        })
        .catch((e) => console.error('[coi-sw] register failed', e));
  })();
}
