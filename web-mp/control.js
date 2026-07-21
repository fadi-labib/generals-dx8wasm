// SPDX-License-Identifier: GPL-3.0-only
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
    // Returns byte length written, 0 if none.
    poll(bufPtr, bufLen) {
      if (!this._inbox.length) return 0;
      const s = this._inbox.shift();
      const bytes = new TextEncoder().encode(s);
      if (bytes.length > bufLen) return 0;               // caller retries w/ bigger buf
      HEAPU8.set(bytes, bufPtr);
      return bytes.length;
    }

    // Called from wasm: send a reply string back over the WS.
    deliver(strPtr, strLen) {
      const s = UTF8ToString(strPtr, strLen);
      if (this._ws && this._ws.readyState === 1) this._ws.send(s);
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
