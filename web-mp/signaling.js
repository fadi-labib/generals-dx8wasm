// SPDX-License-Identifier: GPL-3.0-or-later
// GeneralsX Web - serverless P2P signaling.
//
// Ported from https://github.com/Lolendor/Generals-WebAssembly (web/shell),
// GPL-3.0, by Lolendor, who based it on https://github.com/Lolendor/localhost. Modified here.
// A minimal MQTT 3.1.1 client over public WebSocket brokers with automatic
// broker failover, used purely as a signaling rendezvous. Players share a short room key (XXXX-XXXX); SDP
// offers/answers and trickle ICE flow over topics derived from the key:
//     p2pt/{key}/req         - broadcast (join requests / host discovery)
//     p2pt/{key}/to/{peer}   - unicast
// After the WebRTC DataChannels connect, the brokers are out of the loop -
// all game traffic is P2P (or via the TURN relay in gxNetConfig.iceServers).
//
// Used by Phase 5 multiplayer (the WebUDP bridge). No backend required.
//
// GeneralsX @build web-port 05/07/2026

'use strict';

// ICE servers and MQTT brokers. These are the defaults: public STUN, the SHARED free "Open Relay"
// TURN (public credentials, best effort) and three free public MQTT brokers. A static build can
// replace them at build time (scripts/build-static.mjs: BROKER / BROKER_ONLY, TURN_URLS /
// TURN_USERNAME / TURN_CREDENTIAL / STUN_URLS); the page then edits this object right after this
// file loads (see web/game-html.mjs). A TURN credential baked in that way is readable by every
// visitor and can be abused to relay other traffic; for a public launch use short-lived
// credentials from your TURN provider's API instead.
window.gxNetConfig = window.gxNetConfig || {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'turn:a.relay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:a.relay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
    { urls: 'turn:a.relay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
  ],
  mqttBrokers: [
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://test.mosquitto.org:8081/mqtt',
    'wss://broker.emqx.io:8084/mqtt',
  ],
};

const gxRndId = () =>
  Math.random().toString(36).slice(2, 7) + Math.random().toString(36).slice(2, 7);

// ── Peer identity: a certificate fingerprint (docs/SECURITY-MP.md) ───────────────
//
// Signaling is plain MQTT that every room-key holder can read and write, and `_from` is a field
// the sender fills in, so nothing said there proves who said it. A WebRTC connection does: the
// browser completes DTLS only if the far end holds the private key for the certificate whose
// fingerprint is in the SDP it applied. So each tab keeps ONE certificate for all its peer
// connections, its SHA-256 fingerprint is the player's identity, and GxRtcPeer refuses a remote
// description whose fingerprint is not the one expected. The certificate is persisted (IndexedDB,
// keyed per tab via sessionStorage) so a reload keeps the identity and can reclaim its slot.

// "AB:CD:…" (64 hex digits, upper case) from any spelling: colons or not, any case, an optional
// "sha-256 " prefix. null for anything that is not a SHA-256 fingerprint.
function gxNormalizeFp(s) {
  if (typeof s !== 'string') return null;
  const hex = s.replace(/^\s*sha-256\s+/i, '').replace(/[^0-9a-f]/gi, '').toUpperCase();
  return hex.length === 64 ? hex.match(/../g).join(':') : null;
}

// Every a=fingerprint in an SDP, normalised; non-SHA-256 ones as 'other:<alg>' so they never match.
function gxSdpFingerprints(sdp) {
  const out = [], re = /^a=fingerprint:(\S+)\s+([0-9A-Fa-f:]+)/gm;
  let m;
  while ((m = re.exec(sdp || ''))) out.push(m[1].toLowerCase() === 'sha-256' ? gxNormalizeFp(m[2]) : 'other:' + m[1]);
  return out;
}

function gxIdb(mode, fn) {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('gx-mp', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('certs');
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
      const db = r.result, tx = db.transaction('certs', mode), q = fn(tx.objectStore('certs'));
      tx.oncomplete = () => { db.close(); resolve(q && q.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}

async function gxCertFingerprint(cert) {
  try {
    const f = cert.getFingerprints().find((x) => x.algorithm.toLowerCase() === 'sha-256');
    if (f) return gxNormalizeFp(f.value);
  } catch {}
  // Fallback: read it back out of an offer made with the certificate.
  const pc = new RTCPeerConnection({ certificates: [cert] });
  try { pc.createDataChannel('fp'); const o = await pc.createOffer(); return gxSdpFingerprints(o.sdp)[0] || null; }
  finally { pc.close(); }
}

let gxIdentityP = null;
function gxMpIdentity() {
  if (gxIdentityP) return gxIdentityP;
  gxIdentityP = (async () => {
    let id = null;
    try { id = sessionStorage.getItem('gx-mp-cert'); } catch {}
    if (!id) { id = gxRndId() + gxRndId(); try { sessionStorage.setItem('gx-mp-cert', id); } catch {} }
    let cert = null;
    try { cert = await gxIdb('readonly', (st) => st.get(id)); } catch {}
    if (!cert || !(cert.expires > Date.now() + 86400000)) {
      cert = await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' });
      try { await gxIdb('readwrite', (st) => st.put(cert, id)); } catch {}   // in-memory if storage is blocked
    }
    return { cert, fp: await gxCertFingerprint(cert) };
  })();
  return gxIdentityP;
}

// Room key: 8 chars from an unambiguous alphabet, XXXX-XXXX.
function gxGenRoomKey() {
  const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let k = '';
  for (let i = 0; i < 4; i++) k += c[(Math.random() * c.length) | 0];
  k += '-';
  for (let i = 0; i < 4; i++) k += c[(Math.random() * c.length) | 0];
  return k;
}

function gxNormalizeRoomKey(s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length !== 8) return null;
  return clean.slice(0, 4) + '-' + clean.slice(4);
}

// ── Host code: a short, human-checkable form of the host's certificate fingerprint ──
//
// The invite link carries the full fingerprint; a code is what people can read aloud or paste in
// chat. 10 characters of the room-key alphabet = the fingerprint's first 50 bits, so forging a host
// with someone's code means generating ~2^49 certificates. Written XXXXX-XXXXX.
const GX_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function gxHostCode(fp) {
  fp = gxNormalizeFp(fp);
  if (!fp) return null;
  const hex = fp.replace(/:/g, '').slice(0, 13);              // 52 bits; we use the first 50
  let bits = '';
  for (const h of hex) bits += parseInt(h, 16).toString(2).padStart(4, '0');
  let code = '';
  for (let i = 0; i < 10; i++) code += GX_CODE_ALPHABET[parseInt(bits.slice(i * 5, i * 5 + 5), 2)];
  return code.slice(0, 5) + '-' + code.slice(5);
}
function gxNormalizeHostCode(s) {
  const clean = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length !== 10 || [...clean].some((ch) => !GX_CODE_ALPHABET.includes(ch))) return null;
  return clean.slice(0, 5) + '-' + clean.slice(5);
}

// Whatever a joiner pasted or typed -> { room, hfp, code } (any may be null).
// Accepts: a room key ("WXYZ-2345"); a room key and a host code in either order, with any
// separators ("WXYZ-2345 K7QMX-2RPWD", "WXYZ2345K7QMX2RPWD"); or an invite link, absolute or just its
// query ("https://host/GeneralsMD/?room=…&hfp=…", "?room=…&hc=…").
function gxParseJoinInput(text) {
  const out = { room: null, hfp: null, code: null };
  const t = String(text || '').trim();
  if (!t) return out;
  const q = t.indexOf('?');
  if (q >= 0 || /[=&]/.test(t)) {
    try {
      const u = new URLSearchParams(q >= 0 ? t.slice(q + 1).split('#')[0] : t);
      out.room = gxNormalizeRoomKey(u.get('room') || '');
      out.hfp = gxNormalizeFp(u.get('hfp') || '');
      out.code = gxNormalizeHostCode(u.get('hc') || '');
      if (out.room) return out;
    } catch {}
  }
  const tokens = t.toUpperCase().split(/[^A-Z0-9-]+/).map((x) => x.replace(/-/g, '')).filter(Boolean);
  for (const tok of tokens) {
    if (!out.room && tok.length === 8) out.room = gxNormalizeRoomKey(tok);
    else if (!out.code && tok.length === 10) out.code = gxNormalizeHostCode(tok);
  }
  if (!out.room) {                                     // one run of 18: key then code
    const all = t.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (all.length === 18) { out.room = gxNormalizeRoomKey(all.slice(0, 8)); out.code = gxNormalizeHostCode(all.slice(8)); }
    else if (all.length === 8) out.room = gxNormalizeRoomKey(all);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Minimal MQTT 3.1.1 over WebSocket (CONNECT/SUBSCRIBE/PUBLISH/PING only)
// ---------------------------------------------------------------------------

const gxEnc = (s) => new TextEncoder().encode(s);
const gxU16 = (n) => [n >> 8, n & 0xff];
function gxVarLen(n) {
  const r = [];
  do {
    let b = n & 0x7f;
    n >>= 7;
    if (n > 0) b |= 0x80;
    r.push(b);
  } while (n > 0);
  return r;
}

class GxMqttClient {
  constructor(brokers) {
    this.brokers = brokers && brokers.length ? brokers : window.gxNetConfig.mqttBrokers;
    this.ws = null;
    this.clientId = 'gxgen_' + gxRndId();
    this._subCallbacks = new Map();
    this._connected = false;
    this._queue = [];
    this._pingTimer = null;
    this._brokerIdx = 0;
    this._closed = false;
    this._connectPromise = null;
    this.currentBrokerUrl = null;   // broker picked by _tryBroker (labelled, never posted raw: see gxBrokerLabel)
  }

  connect() {
    if (this._connectPromise) return this._connectPromise;
    this._connectPromise = this._tryBroker();
    return this._connectPromise;
  }

  _tryBroker() {
    const url = this.brokers[this._brokerIdx % this.brokers.length];
    this.currentBrokerUrl = url;
    console.log('[mqtt] connecting to broker:', gxBrokerLabel(url));
    return new Promise((res, rej) => {
      const ws = new WebSocket(url, ['mqtt']);
      const timer = setTimeout(() => {
        ws.close();
        this._nextBroker(rej);
      }, 8000);
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        this.ws = ws;
        clearTimeout(timer);
        this._sendConnect();
      };
      ws.onmessage = (e) => {
        this._handlePacket(new Uint8Array(e.data), res, rej);
      };
      ws.onerror = () => {
        clearTimeout(timer);
        if (!this._connected) this._nextBroker(rej);
      };
      ws.onclose = () => {
        this._connected = false;
        clearInterval(this._pingTimer);
        if (!this._closed) {
          setTimeout(() => {
            this._brokerIdx++;
            this._connectPromise = null;
            this.connect();
          }, 3000);
        }
      };
    });
  }

  _nextBroker(rej) {
    this._brokerIdx++;
    if (this._brokerIdx >= this.brokers.length) {
      rej(new Error('All MQTT brokers unavailable'));
      return;
    }
    this._connectPromise = null;
    this._tryBroker().then(() => {}, rej);
  }

  _sendConnect() {
    const c = gxEnc(this.clientId);
    const p = new Uint8Array([0, 4, 0x4d, 0x51, 0x54, 0x54, 4, 2, 0, 60, ...gxU16(c.length), ...c]);
    this._send(new Uint8Array([0x10, ...gxVarLen(p.length), ...p]));
  }

  _handlePacket(buf, res, rej) {
    const t = buf[0] >> 4;
    if (t === 2) { // CONNACK
      if (buf[3] === 0) {
        this._connected = true;
        this._startPing();
        // Re-establish every subscription on this (possibly new) connection.
        // Without this, a broker failover reconnects us deaf: SUBSCRIBE was
        // only ever sent on the original socket, so signaling goes silent and
        // peer (re)connects become impossible.
        for (const topic of this._subCallbacks.keys()) this._sendSubscribe(topic);
        this._flush();
        if (res) res(this);
        res = null;
      } else if (rej) {
        rej(new Error('CONNACK ' + buf[3]));
      }
    } else if (t === 3) { // PUBLISH
      this._handlePublish(buf);
    }
  }

  _handlePublish(buf) {
    let pos = 1, rl = 0, m = 1;
    while (pos < buf.length) {
      const b = buf[pos++];
      rl += (b & 0x7f) * m;
      m <<= 7;
      if (!(b & 0x80)) break;
    }
    const tl = (buf[pos] << 8) | buf[pos + 1];
    pos += 2;
    const topic = new TextDecoder().decode(buf.slice(pos, pos + tl));
    pos += tl;
    const payload = new TextDecoder().decode(buf.slice(pos));
    this._subCallbacks.forEach((cb, pat) => {
      if (this._match(pat, topic)) {
        try { cb(topic, JSON.parse(payload)); } catch {}
      }
    });
  }

  _match(pat, topic) {
    if (pat === topic) return true;
    const pp = pat.split('/'), tp = topic.split('/');
    for (let i = 0; i < pp.length; i++) {
      if (pp[i] === '#') return true;
      if (pp[i] !== '+' && pp[i] !== tp[i]) return false;
    }
    return pp.length === tp.length;
  }

  _sendSubscribe(topic) {
    const t = gxEnc(topic);
    const p = new Uint8Array([0, ((Math.random() * 255) | 0) + 1, ...gxU16(t.length), ...t, 0]);
    this._send(new Uint8Array([0x82, ...gxVarLen(p.length), ...p]));
  }

  subscribe(topic, cb) {
    this._subCallbacks.set(topic, cb);
    if (this._connected) this._sendSubscribe(topic);
    // else: sent on CONNACK by the resubscribe loop in _handlePacket.
  }

  publish(topic, data) {
    const t = gxEnc(topic);
    const d = gxEnc(typeof data === 'string' ? data : JSON.stringify(data));
    const p = new Uint8Array([...gxU16(t.length), ...t, ...d]);
    const pkt = new Uint8Array([0x30, ...gxVarLen(p.length), ...p]);
    if (this._connected) this._send(pkt);
    else this._queue.push(pkt);
  }

  _send(buf) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(buf.buffer);
  }

  _flush() {
    while (this._queue.length && this._connected) this._send(this._queue.shift());
  }

  _startPing() {
    clearInterval(this._pingTimer);
    this._pingTimer = setInterval(() => this._send(new Uint8Array([0xc0, 0])), 30000);
  }

  destroy() {
    this._closed = true;
    clearInterval(this._pingTimer);
    try { this.ws && this.ws.close(); } catch {}
  }
}

// ---------------------------------------------------------------------------
// Room signaling on top of MQTT
// ---------------------------------------------------------------------------

class GxSignaling {
  constructor() {
    this.mqtt = new GxMqttClient(window.gxNetConfig.mqttBrokers);
    this.myId = gxRndId();
    this.key = null;
  }

  async init(roomKey, onMsg) {
    this.key = roomKey;
    await this.mqtt.connect();
    this.mqtt.subscribe(`p2pt/${roomKey}/to/${this.myId}`, (t, m) => {
      if (m && m._from !== this.myId) onMsg(m);
    });
    this.mqtt.subscribe(`p2pt/${roomKey}/req`, (t, m) => {
      if (m && m._from !== this.myId) onMsg(m);
    });
  }

  sendTo(peerId, data) {
    data._from = this.myId;
    this.mqtt.publish(`p2pt/${this.key}/to/${peerId}`, data);
  }

  broadcast(data) {
    data._from = this.myId;
    this.mqtt.publish(`p2pt/${this.key}/req`, data);
  }

  destroy() {
    this.mqtt.destroy();
  }
}

// ---------------------------------------------------------------------------
// One WebRTC peer connection with a DataChannel
// ---------------------------------------------------------------------------

// Keepalive frame: 8 bytes [magic 'GXKA'|u8 kind|u24 seq-ish time bits].
// Sent inside the same DataChannel; receivers recognize it by the magic and
// never hand it to the game. kind: 0 = ping, 1 = pong (echoes the timestamp).
const GX_KA_MAGIC = 0x474b4158; // 'GXKA' little-endian-ish tag
const GX_KA_INTERVAL_MS = 2000;
const GX_KA_DEAD_MISSES = 3;
// Send-side buffer cap: if SCTP is backed up past this, drop like UDP would.
const GX_MAX_BUFFERED = 512 * 1024;
// Reconnect queue cap: keep only the freshest frames while a channel re-opens.
const GX_MAX_QUEUE = 64;

// TEST-ONLY loss injection. A lossy-but-open link is the one failure mode the multiplayer stack
// had never been exercised against: clean drop/rejoin was covered, but the recovery ladder
// (keepalive misses -> ICE restart -> re-dial) only runs when a connection *degrades*, and closing
// a channel outright skips it. Set window.gxNetLoss = { in: 0.3, out: 0 } to drop that fraction of
// BINARY frames -- which includes keepalive ping/pong, so a brownout looks to the stack exactly
// like a silent peer. JSON control frames are deliberately left intact so a test isolates "lossy
// media path" from "broken handshake". Both default to 0; nothing reads this in normal play.
// Driven by web-runtime/mp-loss-test.mjs.
function gxLossDrop(dir, isBinary) {
  if (!isBinary) return false;
  const cfg = typeof window !== 'undefined' && window.gxNetLoss;
  if (!cfg) return false;
  const p = dir === 'in' ? cfg.in : cfg.out;
  return p > 0 && Math.random() < p;
}

// The ICE path a peer actually connected over, read from RTCPeerConnection.getStats().
// Issue #38 asks "whether it needed the relay": before this, nothing in the client called
// getStats(), so a cross-network report could only guess direct-vs-TURN from whether it worked.
// Candidate addresses are deliberately NOT copied out: candidate types (host/srflx/relay/prflx),
// protocol and relayProtocol are enough to answer, and a report pasted into a public issue must
// not carry either player's IP. `relayed` is true exactly when either end is a relay candidate
// (a TURN allocation); srflx<->srflx discovered via STUN is direct, not relayed.
// Accepts an RTCStatsReport or a plain array of stat objects. null when there is no usable pair:
// callers say "path unknown", never "direct", for that.
function gxPathFromStats(stats) {
  if (!stats) return null;
  let arr = [];
  try { arr = [...stats.values()]; } catch { try { arr = [...stats]; } catch { return null; } }
  arr = arr.filter((s) => s && typeof s === 'object' && s.type);
  const byId = new Map(arr.filter((s) => s.id).map((s) => [s.id, s]));
  const transport = arr.find((s) => s.type === 'transport' && s.selectedCandidatePairId);
  let pair = transport ? byId.get(transport.selectedCandidatePairId) : null;
  if (!pair) {
    const pairs = arr.filter((s) => s.type === 'candidate-pair');
    pair = pairs.find((p) => p.state === 'succeeded' && p.nominated) || pairs.find((p) => p.nominated) ||
      pairs.find((p) => p.state === 'succeeded') || pairs[0] || null;
  }
  if (!pair) return null;
  const lc = byId.get(pair.localCandidateId) || null;
  const rc = byId.get(pair.remoteCandidateId) || null;
  const localType = lc && lc.candidateType ? String(lc.candidateType) : null;
  const remoteType = rc && rc.candidateType ? String(rc.candidateType) : null;
  return {
    localType, remoteType,
    protocol: (lc && lc.protocol) || (rc && rc.protocol) || null,
    relayProtocol: (lc && lc.relayProtocol) || (rc && rc.relayProtocol) || null,
    relayed: localType === 'relay' || remoteType === 'relay',
    nominated: !!pair.nominated,
    state: pair.state || null,
  };
}

// Default public broker hostnames safe to name in a copy-paste report; any other broker
// (including a self-hosted broker on a private domain) is labelled "custom".
const GX_DEFAULT_BROKER_HOSTS = new Set([
  'broker.hivemq.com',
  'test.mosquitto.org',
  'broker.emqx.io',
]);

function gxBrokerLabel(url) {
  if (!url) return null;
  try {
    const h = new URL(url).hostname.toLowerCase();
    return GX_DEFAULT_BROKER_HOSTS.has(h) ? h : 'custom';
  } catch { return 'custom'; }
}

class GxRtcPeer {
  /**
   * @param sig       GxSignaling
   * @param remoteId  peer id on the other side
   * @param initiator true = we create the DataChannel + offer
   * @param opts      DataChannel options; game traffic uses
   *                  {ordered:false, maxPacketLifeTime:150} — bounded-latency
   *                  partial reliability: SCTP retransmits within 150 ms, then
   *                  gives up. Near-UDP latency, an order less effective loss.
   */
  constructor(sig, remoteId, initiator, opts) {
    this.sig = sig;
    this.rid = remoteId;
    this.initiator = initiator;
    this.dcOpts = opts || { ordered: true };
    this.pc = null;
    this.dc = null;
    this._open = false;
    this._q = [];
    this.onOpen = null;
    this.onClose = null;
    this.onMsg = null;  // (dataOrObj) - binary frames arrive as ArrayBuffer
    this.cert = null;      // RTCCertificate to present (the tab's identity), set before start()
    this.expectFp = null;  // fingerprint the far end must present, or null to accept any
    this.acceptFp = null;  // optional predicate a first fingerprint must satisfy (a host code)
    this.remoteFp = null;  // fingerprint of the remote description actually applied
    this.fpRejects = 0;    // remote descriptions refused for presenting another certificate
    this.onFpReject = null; // (fp) called on each such refusal, so the UI can say a peer answered but did not match
    this.onDead = null; // keepalive misses / ICE failed — candidate for reconnect
    this.onRtt = null;  // (ms) smoothed RTT updates
    // stats
    this.rttMs = -1;
    this.dropsQueue = 0;    // frames dropped by queue/buffer caps
    this._startedAt = 0;    // start() entered (per-peer connect timing, issue #38)
    this._openedAt = 0;     // DataChannel opened
    this.pathInfo = null;   // gxPathFromStats() result, filled on open and by collectPathInfo()
    this._kaTimer = null;
    this._kaMisses = 0;
    this._kaAwait = 0;      // timestamp of the ping we're waiting on (0 = none)
  }

  async start() {
    this._startedAt = Date.now();
    const cfg = { iceServers: window.gxNetConfig.iceServers };
    if (this.cert) cfg.certificates = [this.cert];
    this.pc = new RTCPeerConnection(cfg);
    this.pc.onicecandidate = (e) => {
      if (e.candidate) this.sig.sendTo(this.rid, { t: 'ice', c: e.candidate });
    };
    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState;
      if (s === 'failed') this._reportDead('ice failed');
      else if (s === 'closed') this.onClose && this.onClose();
      // 'disconnected' is transient — keepalive decides if it's real.
    };
    if (this.initiator) {
      this.dc = this.pc.createDataChannel('gx', this.dcOpts);
      this._bindDC(this.dc);
      const o = await this.pc.createOffer();
      await this.pc.setLocalDescription(o);
      this.sig.sendTo(this.rid, { t: 'offer', sdp: o });
    } else {
      this.pc.ondatachannel = (e) => {
        this.dc = e.channel;
        this._bindDC(e.channel);
      };
    }
  }

  // ICE restart: renegotiate candidate pairs on the SAME connection — survives
  // a network/IP change without tearing down the DataChannel. Initiator only.
  async restartIce() {
    if (!this.pc || !this.initiator) return false;
    try {
      this.pc.restartIce();
      const o = await this.pc.createOffer({ iceRestart: true });
      await this.pc.setLocalDescription(o);
      this.sig.sendTo(this.rid, { t: 'offer', sdp: o });
      return true;
    } catch (e) {
      console.warn('[rtc] restartIce:', e);
      return false;
    }
  }

  // ms from start() to the DataChannel opening, or null if it never opened. (Lobby-level timing
  // from clicking Host/Join is GxLobby's connectMs; this is one peer's dial.)
  connectMs() { return (this._startedAt && this._openedAt) ? this._openedAt - this._startedAt : null; }

  // Refresh pathInfo from getStats(). Never throws: a closed connection just means "unknown".
  async collectPathInfo() {
    if (!this.pc) { this.pathInfo = null; return null; }
    try { this.pathInfo = gxPathFromStats(await this.pc.getStats()); }
    catch { this.pathInfo = null; }
    return this.pathInfo;
  }

  _bindDC(dc) {
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => {
      this._open = true;
      this._openedAt = Date.now();
      this._kaMisses = 0;
      this._startKeepalive();
      this._flush();
      this.collectPathInfo();   // fire-and-forget; lobby.report() re-collects on demand
      this.onOpen && this.onOpen();
    };
    dc.onclose = () => {
      this._open = false;
      this._stopKeepalive();
      this.onClose && this.onClose();
    };
    dc.onmessage = (e) => {
      if (typeof e.data === 'string') {
        if (!this.onMsg) return;
        try { this.onMsg(JSON.parse(e.data)); } catch {}
        return;
      }
      // Test-only inbound loss. Deliberately BEFORE the keepalive interception below, so an
      // injected brownout costs the pings too and the link degrades the way a real one does.
      if (gxLossDrop('in', true)) { this.lossDroppedIn = (this.lossDroppedIn || 0) + 1; return; }
      // ANY inbound frame is proof of life, not just a pong. Without this, a lossy-but-working
      // link gets torn down: a keepalive round trip needs both the ping and the pong to survive,
      // so at 30% per-frame loss one succeeds only ~49% of the time and three consecutive misses
      // (the death threshold) arrives well inside a 14 s window — measured, it did, while 221/300
      // game datagrams were arriving on that same channel (web-runtime/mp-loss-test.mjs phase 2).
      // Death should mean "nothing at all is arriving", which is what this makes it mean; a true
      // blackout still trips it, since then nothing arrives either. _kaAwait is left alone so RTT
      // sampling still comes only from real pongs.
      this._kaMisses = 0;
      // Binary: intercept keepalive frames, pass everything else to the game.
      if (e.data.byteLength === 12) {
        const dv = new DataView(e.data);
        if (dv.getUint32(0, true) === GX_KA_MAGIC) {
          const kind = dv.getUint32(4, true);
          const ts = dv.getFloat32(8, true);
          if (kind === 0) {                       // ping → answer with pong
            this._sendKA(1, ts);
          } else {                                // pong → RTT sample
            this._kaMisses = 0;
            this._kaAwait = 0;
            if (this._kaVerify) this._kaVerify();  // a round-trip proves the link is alive
            const rtt = (performance.now() % 8388608) - ts;
            const sample = rtt >= 0 ? rtt : rtt + 8388608;
            this.rttMs = this.rttMs < 0 ? sample : this.rttMs * 0.7 + sample * 0.3;
            this.onRtt && this.onRtt(this.rttMs);
          }
          return;
        }
      }
      this.onMsg && this.onMsg(e.data);
    };
  }

  _sendKA(kind, ts) {
    if (!this._open || !this.dc || this.dc.readyState !== 'open') return;
    // Keepalive bypasses send(), so outbound loss has to be applied here too or an injected
    // brownout would leave the pings suspiciously immune to it.
    if (gxLossDrop('out', true)) { this.lossDroppedOut = (this.lossDroppedOut || 0) + 1; return; }
    const buf = new ArrayBuffer(12);
    const dv = new DataView(buf);
    dv.setUint32(0, GX_KA_MAGIC, true);
    dv.setUint32(4, kind, true);
    dv.setFloat32(8, ts, true);
    try { this.dc.send(buf); } catch {}
  }

  _startKeepalive() {
    this._stopKeepalive();
    this._kaTimer = setInterval(() => {
      if (!this._open) return;
      if (this._kaAwait) {
        this._kaMisses++;
        if (this._kaMisses >= GX_KA_DEAD_MISSES) {
          this._stopKeepalive();
          this._reportDead('keepalive: ' + this._kaMisses + ' misses');
          return;
        }
      }
      this._kaAwait = performance.now() % 8388608;
      this._sendKA(0, this._kaAwait);
    }, GX_KA_INTERVAL_MS);
  }

  _stopKeepalive() {
    if (this._kaTimer) { clearInterval(this._kaTimer); this._kaTimer = null; }
    this._kaAwait = 0;
  }

  // Prove the link still carries traffic, by round-tripping a keepalive.
  //
  // After _reportDead the channel's own flags are no longer evidence: an RTCPeerConnection
  // that goes to 'disconnected' leaves its DataChannel readyState === 'open', so `_open`
  // stays true for a peer whose browser tab has already closed. Anything that trusts `_open`
  // to decide "did it recover?" will always answer yes and keep a phantom peer forever --
  // fatal under lockstep, where the sim waits on every peer it believes is present.
  //
  // This also restarts keepalive, which _reportDead stopped; otherwise a peer that really
  // did recover would never be liveness-checked again.
  verifyAlive(timeoutMs) {
    return new Promise((resolve) => {
      if (!this.dc || this.dc.readyState !== 'open') return resolve(false);
      let done = false;
      const finish = (v) => { if (done) return; done = true; this._kaVerify = null; resolve(v); };
      this._kaVerify = () => finish(true);
      this._kaMisses = 0;
      this._startKeepalive();                      // resume liveness checking
      this._kaAwait = performance.now() % 8388608; // and probe immediately
      this._sendKA(0, this._kaAwait);
      setTimeout(() => finish(false), timeoutMs);
    });
  }

  _reportDead(why) {
    console.warn('[rtc] peer dead (' + why + '):', this.rid);
    if (this.onDead) this.onDead(why);
    else this.onClose && this.onClose();
  }

  async signal(msg) {
    if (!this.pc) return;
    try {
      if (msg.t === 'offer' || msg.t === 'answer') {
        // The browser completes DTLS only with the holder of the key behind the SDP's fingerprint,
        // so refusing a description with the wrong one is what makes this channel authentic.
        const fps = gxSdpFingerprints(msg.sdp && msg.sdp.sdp);
        const fp = fps.length && fps.every((f) => f === fps[0]) ? fps[0] : null;
        if ((this.expectFp && fp !== this.expectFp) || (!this.expectFp && this.acceptFp && !this.acceptFp(fp))) {
          this.fpRejects++;
          console.warn('[rtc] refused ' + msg.t + ' from ' + this.rid + ': it presents another certificate');
          if (this.onFpReject) { try { this.onFpReject(fp); } catch (e) { console.warn('[rtc]', e); } }
          return;
        }
        if (!fp) { this.fpRejects++; return; }   // no usable fingerprint: nothing to hold it to
        await this.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        // Recorded only once the description applied, and then pinned: every later offer or answer
        // on this connection (an ICE restart, a renegotiation, a forged one) must present the same
        // certificate, so the identity the first applied description established cannot be swapped.
        this.remoteFp = fp;
        if (!this.expectFp) this.expectFp = fp;
      }
      if (msg.t === 'offer') {
        const a = await this.pc.createAnswer();
        await this.pc.setLocalDescription(a);
        this.sig.sendTo(this.rid, { t: 'answer', sdp: a });
      } else if (msg.t === 'ice') {
        await this.pc.addIceCandidate(new RTCIceCandidate(msg.c));
      }
    } catch (e) {
      console.warn('[rtc]', e);
    }
  }

  send(data) {
    // Binary passthrough for the game's datagram bridge; JSON for control.
    const payload = data instanceof ArrayBuffer || ArrayBuffer.isView(data)
      ? data : JSON.stringify(data);
    if (this._open && this.dc && this.dc.readyState === 'open') {
      // Test-only outbound loss (see gxLossDrop). Binary only, so control JSON still gets through.
      if (gxLossDrop('out', typeof payload !== 'string')) {
        this.lossDroppedOut = (this.lossDroppedOut || 0) + 1;
        return;
      }
      // UDP semantics under congestion: if SCTP's send buffer is backed up,
      // drop instead of queueing latency (the game's own resends recover).
      if (typeof payload !== 'string' && this.dc.bufferedAmount > GX_MAX_BUFFERED) {
        this.dropsQueue++;
        return;
      }
      try { this.dc.send(payload); } catch { this.dropsQueue++; }
      return;
    }
    // Channel down (opening/reconnecting): keep only the freshest frames.
    this._q.push(payload);
    if (this._q.length > GX_MAX_QUEUE) { this._q.shift(); this.dropsQueue++; }
  }

  _flush() {
    while (this._q.length && this._open) this.dc.send(this._q.shift());
  }

  destroy() {
    this._stopKeepalive();
    this.onDead = null;
    try { this.dc && this.dc.close(); } catch {}
    try { this.pc && this.pc.close(); } catch {}
  }
}

window.GxMqttClient = GxMqttClient;
window.GxSignaling = GxSignaling;
window.GxRtcPeer = GxRtcPeer;
window.gxGenRoomKey = gxGenRoomKey;
window.gxNormalizeRoomKey = gxNormalizeRoomKey;
window.gxNormalizeFp = gxNormalizeFp;
window.gxHostCode = gxHostCode;
window.gxNormalizeHostCode = gxNormalizeHostCode;
window.gxParseJoinInput = gxParseJoinInput;
window.gxMpIdentity = gxMpIdentity;
window.gxPathFromStats = gxPathFromStats;
window.gxBrokerLabel = gxBrokerLabel;
