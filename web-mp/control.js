// SPDX-License-Identifier: GPL-3.0-or-later
//
// GeneralsX Web - LLM control channel bridge (gxControl).
//
// Wire envelope (settles spec §13):
//   Request (Node -> browser -> wasm): {"id":<int>,"op":"observe"|"set_build_list"|
//                                        "set_team_priorities"|"attack"|"scout","args":{...}}
//   Reply   (wasm -> browser -> Node): {"id":<int>,"result":{...}}
//
// The C++ side (game pthread) polls gxControl.poll() for the next queued
// request and calls gxControl.deliver() to send back a reply, mirroring the
// gxNet bind/send/recv idiom (see netbridge.js). The browser side just relays
// raw JSON strings over a plain WebSocket to this server's own /control
// endpoint (the Node control channel from Task 2.2 sits on the other end).
'use strict';

(function () {
  class GxControl {
    constructor() {
      this._inbox = [];
      this._ws = null;
    }

    attachWS(ws) {
      this._ws = ws;
      ws.addEventListener('message', (e) => {
        try { this._inbox.push(String(e.data)); } catch (_) {}
      });
    }

    // Called from wasm (MAIN_THREAD_EM_ASM_INT): copy next request into heap buf.
    // Returns byte length written, 0 if none. The engine does not retry, so a
    // request too big for its buffer is answered here with an error reply rather
    // than dropped (the caller would otherwise wait out its timeout for nothing).
    poll(bufPtr, bufLen) {
      if (!this._inbox.length) return 0;
      const s = this._inbox.shift();
      const bytes = new TextEncoder().encode(s);
      if (bytes.length > bufLen) {
        // Same id rule as the engine's reader (first "id", top level first on the wire);
        // a regex, so even a request that is not valid JSON gets its reply matched.
        const m = /"id"\s*:\s*(-?\d+)/.exec(s);
        const id = m ? Number(m[1]) : null;
        this._reply(JSON.stringify({ id, result: { accepted: false,
          reason: `request too large (${bytes.length} bytes, limit ${bufLen})` } }));
        return 0;
      }
      HEAPU8.set(bytes, bufPtr);
      return bytes.length;
    }

    _reply(s) {
      if (this._ws && this._ws.readyState === 1) this._ws.send(s);
    }

    // Called from wasm: send a reply string back over the WS.
    deliver(strPtr, strLen) {
      this._reply(UTF8ToString(strPtr, strLen));
    }
  }

  window.gxControl = new GxControl();

  // Open the control WS to this same server's /control endpoint.
  try {
    const url = location.origin.replace(/^http/, 'ws') + '/control';
    const ws = new WebSocket(url);
    window.gxControl.attachWS(ws);
  } catch (e) {
    console.warn('[control]', e);
  }
})();
