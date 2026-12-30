// SPDX-License-Identifier: GPL-3.0-or-later
// GeneralsX Web - multiplayer lobby (room rendezvous → WebRTC mesh → gxNet).
//
// Ported from https://github.com/Lolendor/Generals-WebAssembly by Lolendor, GPL-3.0. Modified here.
//
// Wires the signaling layer (GxSignaling over MQTT) and WebRTC peers
// (GxRtcPeer) into the UDP bridge (gxNet).
//
// Topology: full mesh with the host as coordinator and relay fallback. The
// host is 10.77.0.1 and assigns 10.77.0.N to joiners; it also introduces
// joiners to each other ({t:'meet'}), and each pair dials a direct DataChannel
// (the lower vip initiates). While a direct channel is down, unicast rides the
// host relay (gxNet falls back automatically), so the mesh upgrade is pure
// win: lower latency, host uplink relieved.
//
// Resilience: every peer channel runs keepalive (2s ping/pong, RTT). On death
// (3 misses / ICE failed) the initiator first tries an ICE restart (survives a
// network/IP change on the same connection), then a full re-dial through
// signaling — keeping the SAME vip, so the game never sees the player change
// address; it just experiences a lag spike. The host reserves a dropped
// joiner's vip for a grace period before declaring it gone for real.
//
// Identity (docs/SECURITY-MP.md). Signaling is readable and forgeable by every room-key holder, so
// nothing there is trusted. Each tab has one persistent certificate (gxMpIdentity); its fingerprint
// is the player's identity, and a GxRtcPeer refuses a remote description presenting any other
// certificate than the one expected, which the browser then enforces in the DTLS handshake:
//   - the invite link carries the host's fingerprint (?hfp=); a joiner commits to a host, its vip
//     and the relay role only once a candidate host channel OPENS with that certificate, so a
//     forged welcome can neither take the joiner over nor block the real one;
//   - the host binds each vip to the certificate that opened it, and a rejoin reclaims a vip only
//     from that certificate: the claim is checked, the new channel must open with it, and only
//     then does it replace the old one;
//   - introductions carry each peer's fingerprint and ride the host's verified DataChannel.
// The joiner can also verify with a HOST CODE (gxHostCode: 10 characters of the fingerprint, short
// enough to read out or paste), which is checked the same way. Without either, the first host
// channel to open wins: trust on first use, pinned for reconnects, and the status line shows the
// host's code so people can compare it by other means. Names (host and players) are labels shown
// next to codes; they are never what is verified.
//
// Rendezvous handshake (over MQTT topics p2pt/{key}/...):
//   joiner --broadcast--> {t:'join', fp, build}      (host listens on /req)
//   host   --unicast----> {t:'welcome', hostId}      (invites the joiner to dial; unverified)
//   {t:'offer'|'answer'|'ice'} route to the matching GxRtcPeer by _from.
//   joiner --broadcast--> {t:'rejoin', vip, fp, build}   (reconnect with old vip)
// Host -> joiner over the host's DataChannel, acked and resent (and only believed from there):
//   {t:'assign', vip, build}          (the joiner's virtual IP; commits the host)
//   {t:'version', build}              (instead of assign: the two pages run different builds)
//   {t:'meet', peers:[{sig,vip,fp}]}  (mesh introductions)
//
// Builds: the simulation runs in lockstep, so two different builds desync, and the engine's own check
// cannot tell them apart (its exeCRC holds only the version number on wasm). Both sides therefore
// compare gxMpBuildId(). The joiner believes only the host's id, sent over the verified channel. The
// id in a join is unverified and is used only to refuse that one attempt; nothing is remembered.
//
// GeneralsX @build web-port netcode 09/07/2026

'use strict';

const GX_REDIAL_AFTER_MS = 8000;    // ICE-restart window before full re-dial
const GX_VIP_GRACE_MS = 60000;      // host keeps a dead joiner's vip this long
// Control messages on the host channel. The game channel is unordered with a 150 ms packet
// lifetime, so a lone control message can simply be lost: resend until acked.
const GX_CTL_RESEND_MS = 500;
const GX_CTL_GIVEUP_MS = 30000;
// A join/rejoin is a single MQTT publish, and one sent before the host is listening (it is still
// setting up, or the broker dropped it) is simply lost. Re-announce until a host is committed.
const GX_ANNOUNCE_EVERY_MS = 3000;
const GX_ANNOUNCE_FOR_MS = 60000;
// Host: at most this many joiners still unproven (channel not yet open) at once. A join costs an
// attacker one MQTT publish but the host a peer connection; the game itself takes 8 players, and a
// genuine joiner re-announces, so a refused join is retried rather than lost.
const GX_MAX_UNPROVEN = 8;
// Joiner that named a host (code or link): after this long with no host verified, say why not.
const GX_VERIFY_REPORT_MS = 15000;

// Host: how long a joiner on another build keeps its channel, so the 'version' message can arrive.
const GX_VERSION_LINGER_MS = 5000;

// What this page runs: the game, engine and dx8wasm commits stamped into a static build. The dev
// server has no stamp and says 'dev'. A page from before this check sends nothing at all.
function gxMpBuildId() {
  const b = window.__gxBuild;
  return b ? [b.game, b.engine, b.sdk].map((x) => String(x || '?')).join('-') : 'dev';
}

class GxLobby {
  constructor() {
    this.sig = null;
    this.key = null;
    this.role = null;             // 'host' | 'join'
    this.peersBySig = new Map();  // signaling id -> { peer, vip, fp, pending, acked, seen }
    this.pending = new Map();     // signaling id -> [buffered signal msgs]
    this.nextHostId = 2;          // host is .1; joiners start at .2
    this.reserved = new Map();    // vip -> {sigId, timer} (host: grace holds)
    this.fps = new Map();         // host: vip -> fingerprint of the certificate that holds it
    this._introduced = new Set(); // host: joiners already introduced to the mesh
    this.identity = null;         // { cert, fp } (gxMpIdentity)
    this.expectHostFp = null;     // joiner: the host certificate we will accept
    this.expectHostCode = null;   // joiner: or the host code it must produce (gxHostCode)
    this.hostFpFromLink = false;  // joiner: expectHostFp came from the invite link
    this.hostVerifiedBy = null;   // joiner, once committed: 'link' | 'code' | null (trust on first use)
    this.myName = '';             // display name sent to the other side (a label, never verified)
    this.hostName = '';           // joiner: the committed host's name
    this.names = new Map();       // host: vip -> joiner's name
    this.hostSig = null;          // joiner: the committed host's signaling id
    this.joinProblem = null;      // joiner: 'mismatch' (a host answered, wrong certificate) | 'silent' (nothing in time) | 'version' (the host runs another build) | null
    this._hostRejects = 0;        // joiner: candidate-host descriptions refused for not matching the expected host
    this._verifyTimer = null;
    this._ctlSeq = 1;
    this._announceTimer = null;
    this.onStatus = null;         // (text) UI callback
    this.onPeers = null;          // (count) UI callback
    this.onQuality = null;        // (list of {vip, rtt, drops}) UI callback
    this._qualTimer = null;
    this._t0 = 0;                 // host()/join() entered (report timing, issue #38)
    this._connectedAt = 0;        // joiner: host committed; host: first joiner channel open
  }

  get myFp() { return this.identity ? this.identity.fp : null; }
  // The host's code: our own when hosting, the committed (or expected) host's when joining.
  get hostCode() {
    if (this.role === 'host') return gxHostCode(this.myFp);
    return this.expectHostFp ? gxHostCode(this.expectHostFp) : this.expectHostCode;
  }
  _cleanName(n) { return String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 24); }

  // The console copy leaves the room key out: players paste these lines into public issues.
  _status(t) {
    console.log('[lobby]', this.key ? String(t).split(this.key).join('(room key)') : t);
    if (this.onStatus) this.onStatus(t);
  }
  _peersChanged() {
    if (!this.onPeers) return;
    let n = 0;
    for (const e of this.peersBySig.values()) if (!e.pending) n++;
    this.onPeers(n);
  }

  // ── Public: host / join / leave ─────────────────────────────────────────────

  async host(roomKey, opts) {
    this.role = 'host';
    this.key = roomKey;
    this._t0 = Date.now(); this._connectedAt = 0;
    this.myName = this._cleanName(opts && opts.name);
    gxNet.reset();
    gxNet.setSelf(gxVip(1), true, 0);
    this.identity = await gxMpIdentity();
    this.sig = new GxSignaling();
    await this.sig.init(roomKey, (m) => this._onSignal(m));
    this._saveIdentity();
    this._startQuality();
    this._status('Room ' + roomKey + ' created. Host code ' + this.hostCode + '. Waiting for players…');
  }

  // verify: the host's fingerprint (string, from an invite link), or { hfp, code } -- either may be
  // absent. opts.name: our display name.
  async join(roomKey, verify, opts) {
    this.role = 'join';
    this.key = roomKey;
    this.hostSig = null;
    this.hostVerifiedBy = null;
    this.hostName = '';
    this.joinProblem = null;
    this._hostRejects = 0;
    this._clearVerifyTimer();
    this.myName = this._cleanName(opts && opts.name);
    const v = typeof verify === 'string' ? { hfp: verify } : (verify || {});
    const vFp = gxNormalizeFp(v.hfp), vCode = gxNormalizeHostCode(v.code);
    // A link's fingerprint and a code the player typed must name the same host. Silently letting
    // one win would enforce a check the player cannot see (a doctored link over a code read out by
    // the real host), so a disagreement refuses the join instead.
    if (vFp && vCode && gxHostCode(vFp) !== vCode)
      throw new Error('the invite link and the host code ' + vCode + ' name different hosts -- ' +
        'ask the host for a fresh link or join with the room key and code only');
    this.expectHostFp = vFp;
    this.expectHostCode = this.expectHostFp ? null : vCode;
    this.hostFpFromLink = !!this.expectHostFp;
    this._t0 = Date.now(); this._connectedAt = 0;
    gxNet.reset();
    this.identity = await gxMpIdentity();
    this.sig = new GxSignaling();
    await this.sig.init(roomKey, (m) => this._onSignal(m));
    const saved = this._loadIdentity();
    // A reload reconnects to the host this tab already verified (or trusted first).
    // A typed code outranks that pin: if they disagree the pin is dropped and the code enforced.
    if (!this.expectHostFp && saved && saved.key === roomKey && saved.hostFp &&
        (!this.expectHostCode || gxHostCode(gxNormalizeFp(saved.hostFp)) === this.expectHostCode))
      this.expectHostFp = gxNormalizeFp(saved.hostFp);
    // Reconnect path: if this tab already had a vip in this room, ask for it back. The host
    // gives it only to the certificate that held it, which this tab still has.
    if (saved && saved.key === roomKey && saved.role === 'join' && saved.vip) {
      this._announce({ t: 'rejoin', vip: saved.vip, fp: this.myFp, name: this.myName, build: gxMpBuildId() });
      this._status('Reconnecting to room ' + roomKey + '…');
    } else {
      this._announce({ t: 'join', fp: this.myFp, name: this.myName, build: gxMpBuildId() });
      this._status('Connecting to room ' + roomKey + '…' + (this.expectHostFp || this.expectHostCode ? ''
        : ' (host unverified: use the invite link or the host code to verify it)'));
    }
    this._startQuality();
    // A join that asked for a particular host (code or link) and has verified nothing after this long
    // says so, instead of sitting on "Connecting..." forever. Never relaxes the check: it only reports.
    if (vFp || vCode) this._verifyTimer = setTimeout(() => this._verifyTimeout(roomKey), GX_VERIFY_REPORT_MS);
  }

  _clearVerifyTimer() { if (this._verifyTimer) { clearTimeout(this._verifyTimer); this._verifyTimer = null; } }

  // What a join with a host code / link tells the player when it cannot find that host.
  _noMatchText() {
    const code = this.hostCode;
    return 'No host in room ' + this.key + ' matches ' + (this.hostFpFromLink ? 'the invite link (host code ' + code + ')' : 'host code ' + code) +
      '. Check the code with the host, or join with the room key only.';
  }

  // A candidate host presented a certificate other than the one expected (GxRtcPeer refused its
  // description; the connection is never made). Someone in the room answered, so the room exists
  // and the code or link is what does not fit.
  _onHostMismatch(sigId) {
    if (this.role !== 'join' || this.hostSig) return;
    this._hostRejects++;
    this.joinProblem = 'mismatch';
    this._status(this._noMatchText());
  }

  _verifyTimeout(roomKey) {
    this._verifyTimer = null;
    if (this.role !== 'join' || this.key !== roomKey || this.hostSig) return;
    if (this._hostRejects) {
      this.joinProblem = 'mismatch';
      this._status(this._noMatchText());
    } else {
      this.joinProblem = 'silent';
      this._status('No host has answered in room ' + roomKey + ' yet. Check the room key and that the host is online. ' +
        'Still waiting for the host with ' + (this.hostFpFromLink ? 'the invite link (host code ' + this.hostCode + ')' : 'host code ' + this.hostCode) + '.');
    }
  }

  // Joiner: broadcast a join/rejoin now and again every GX_ANNOUNCE_EVERY_MS until a host is
  // committed. The host ignores repeats from a signaling id it is already connecting.
  _announce(msg) {
    if (this._announceTimer) clearInterval(this._announceTimer);
    const t0 = Date.now();
    const send = () => {
      if (this.role !== 'join' || this.hostSig || !this.sig || Date.now() - t0 > GX_ANNOUNCE_FOR_MS) {
        clearInterval(this._announceTimer); this._announceTimer = null; return;
      }
      try { this.sig.broadcast(Object.assign({}, msg)); } catch {}
    };
    this._announceTimer = setInterval(send, GX_ANNOUNCE_EVERY_MS);
    send();
  }

  leave() {
    this._t0 = 0; this._connectedAt = 0;
    this._stopQuality();
    this._clearVerifyTimer();
    this.joinProblem = null;
    if (this._announceTimer) { clearInterval(this._announceTimer); this._announceTimer = null; }
    for (const { peer, vip, pending } of this.peersBySig.values()) {
      try { peer.destroy(); } catch {}
      if (!pending) gxNet.removePeer(vip);
    }
    for (const r of this.reserved.values()) clearTimeout(r.timer);
    this.reserved.clear();
    this.fps.clear();
    this.names.clear();
    this._introduced.clear();
    this.hostSig = null;
    this.expectHostFp = null;
    this.peersBySig.clear();
    this.pending.clear();
    if (this.sig) { try { this.sig.destroy(); } catch {} this.sig = null; }
    gxNet.reset();
    try { sessionStorage.removeItem('gx-mp-identity'); } catch {}
    this._status('Disconnected.');
    this._peersChanged();
  }

  // ── Identity (per-tab; survives reloads within the session) ────────────────

  _saveIdentity() {
    try {
      sessionStorage.setItem('gx-mp-identity', JSON.stringify({
        key: this.key, role: this.role, vip: gxNet.myVip,
        hostFp: this.role === 'join' ? this.expectHostFp : null,
      }));
    } catch {}
  }
  _loadIdentity() {
    try { return JSON.parse(sessionStorage.getItem('gx-mp-identity') || 'null'); }
    catch { return null; }
  }

  // ── Connection report (issue #38: a match across two home networks) ─────────
  //
  // A cross-network attempt has to answer three questions: how long connecting took, whether
  // the path needed the TURN relay or went direct, and whether the match stayed in step. The
  // first two are transport facts this object carries (per-peer ICE path from getStats(),
  // candidate types only - no addresses, see gxPathFromStats in signaling.js). The third is
  // the engine's call, not the transport's: a diverging peer ends the match with the engine's
  // own CRC/desync report, which the reporter reads off the screen/console (MANUAL-TESTS.md
  // T9); this report deliberately does not invent a desync verdict from RTT or drops.
  // The room key and the full fingerprint are left out of both forms: the formatted text is
  // meant to be pasted into a public issue after the match, and neither is needed there (the
  // short host code, which both sides can compare, is).

  _turnLabel() {
    const servers = (typeof window !== 'undefined' && window.gxNetConfig && window.gxNetConfig.iceServers) || [];
    const urls = [];
    for (const s of servers) for (const u of [].concat((s && s.urls) || [])) urls.push(String(u));
    const turn = urls.filter((u) => /^turns?:/i.test(u));
    if (!turn.length) return 'no TURN server configured';
    return turn.some((u) => /metered\.ca/i.test(u)) ? 'shared public TURN (default)' : 'custom TURN';
  }

  async report() {
    const entries = [...this.peersBySig.values()].sort((a, b) => (a.vip >>> 0) - (b.vip >>> 0));
    const peers = [];
    for (const e of entries) {
      let path = e.peer.pathInfo;
      if (e.peer._open) path = await e.peer.collectPathInfo();   // refresh: ICE restart/re-dial can move the path
      peers.push({
        vip: gxVipToString(e.vip),
        name: this.role === 'host' ? (this.names.get(e.vip) || '')
          : (e.vip === gxVip(1) ? this.hostName : ''),
        open: !!e.peer._open,
        pending: !!e.pending,
        connectMs: e.peer.connectMs(),
        rttMs: e.peer.rttMs >= 0 ? Math.round(e.peer.rttMs) : -1,
        dropsQueue: e.peer.dropsQueue,
        path: path || null,
      });
    }
    return {
      role: this.role,
      startedAt: this._t0 ? new Date(this._t0).toISOString() : null,
      connectMs: (this._t0 && this._connectedAt) ? this._connectedAt - this._t0 : null,
      verifiedBy: this.role === 'join' ? this.hostVerifiedBy : null,
      joinProblem: this.joinProblem,
      hostCode: this.hostCode,
      broker: (this.sig && this.sig.mqtt && typeof gxBrokerLabel === 'function')
        ? gxBrokerLabel(this.sig.mqtt.currentBrokerUrl) : null,
      turn: this._turnLabel(),
      peers,
    };
  }

  formatReport(r) {
    const L = ['Multiplayer connection report (issue #38, two home networks)'];
    L.push('role: ' + (r.role === 'join' ? 'joiner' : r.role || 'not connected'));
    L.push('verified by: ' + (r.role === 'host' ? 'host'
      : r.verifiedBy === 'link' ? 'invite link'
      : r.verifiedBy === 'code' ? 'host code' : 'not verified (room key only)'));
    if (r.hostCode) L.push('host code: ' + r.hostCode);
    L.push('connect time: ' + (r.connectMs != null
      ? r.connectMs + ' ms (Host/Join to connected)'
      : 'not connected (' + (r.joinProblem || 'still waiting') + ')'));
    L.push('signaling broker: ' + (r.broker || 'unknown'));
    L.push('ICE relay: ' + r.turn);
    if (!r.peers.length) L.push('peers: none');
    for (let i = 0; i < r.peers.length; i++) {
      const p = r.peers[i];
      const kind = !p.path ? 'path unknown' : p.path.relayed ? 'relayed via TURN' : 'direct (no TURN relay)';
      const types = p.path ? ' [' + (p.path.localType || '?') + ' -> ' + (p.path.remoteType || '?') +
        (p.path.protocol ? ', ' + p.path.protocol : '') + ']' : '';
      L.push('peer ' + (i + 1) + ': ' + kind + types +
        ', rtt ' + p.rttMs + ' ms, drops ' + p.dropsQueue +
        (p.connectMs != null ? ', dialled in ' + p.connectMs + ' ms' : '') + (p.open ? '' : ', not open'));
    }
    L.push('match outcome (fill in): played ___ min, desync/stall/drop: ___');
    return L.join('\n');
  }

  // Short synchronous form for the MP bar tooltip, from already-collected stats only
  // (getStats is async; report() above is the on-demand refresh).
  connectionSummaryText() {
    const parts = [];
    if (this._t0 && this._connectedAt) parts.push('connect ' + ((this._connectedAt - this._t0) / 1000).toFixed(1) + 's');
    for (const e of this.peersBySig.values()) {
      if (e.pending || !e.peer.pathInfo) continue;
      const p = e.peer.pathInfo;
      parts.push((p.relayed ? 'relayed via TURN' : 'direct') + ' ' + (p.localType || '?') + '->' + (p.remoteType || '?'));
      break;
    }
    if (this.sig && this.sig.mqtt && typeof gxBrokerLabel === 'function') {
      const b = gxBrokerLabel(this.sig.mqtt.currentBrokerUrl);
      if (b) parts.push('broker ' + b);
    }
    return parts.join(', ');
  }

  _logReport(tag) {
    this.report().then((r) => {
      console.log('[mp-report] ' + tag + '\n' + this.formatReport(r));
    }).catch(() => {});
  }

  // ── Signaling dispatch ──────────────────────────────────────────────────────

  _onSignal(m) {
    const from = m._from;
    if (!from) return;
    switch (m.t) {
      case 'join':    if (this.role === 'host') this._onJoin(from, 0, m.fp, m.name, m.build); break;
      case 'rejoin':  if (this.role === 'host') this._onJoin(from, (m.vip >>> 0) || 0, m.fp, m.name, m.build); break;
      case 'welcome': if (this.role === 'join') this._onWelcome(m, from); break;
      // 'meet' over signaling is ignored on purpose: it arrives only on the host channel.
      case 'offer':
      case 'answer':
      case 'ice':     this._routeSignal(from, m); break;
    }
  }

  // Host: a joiner announced itself → assign (or restore) a vip, welcome, dial.
  _onJoin(joinerSig, wantVip, fp, name, build) {
    if (this.peersBySig.has(joinerSig)) return;   // already connecting
    const who = this._cleanName(name) || 'A player';
    // A page from before the version check could not understand the refusal, so it is not dialled.
    if (typeof build !== 'string') {
      this._status(who + ' has an old version of this page open and cannot join. Ask them to reload it.');
      return;
    }
    const otherBuild = build !== gxMpBuildId();
    let unproven = 0;
    for (const e of this.peersBySig.values()) if (e.pending || !e.peer._open) unproven++;
    if (unproven >= GX_MAX_UNPROVEN) return;      // the joiner re-announces; try again then
    fp = gxNormalizeFp(fp);

    // A vip is reclaimed only by the certificate that holds it, and the host's never. Anything
    // else joins as a new player rather than being refused, so a player who lost their tab's
    // identity still gets in.
    if (otherBuild) wantVip = 0;                  // it gets no slot at all, so there is none to reclaim
    if (wantVip && !(wantVip !== gxVip(1) && fp && this.fps.get(wantVip) === fp)) {
      this._status('Rejoin for ' + gxVipToString(wantVip) + ' from another certificate -- joining as a new player.');
      wantVip = 0;
    }

    let vip, pending = null;
    if (wantVip) {
      vip = wantVip;
      // A claim is only a claim until the new channel OPENS with the certificate. Until then the
      // slot stays exactly as it was: a live holder keeps its channel, and a grace hold keeps its
      // timer. _makePeer's onOpen settles both once the claim is proved.
      let replaceSig = null;
      for (const [sid, e] of this.peersBySig) if (e.vip === vip && !e.pending) { replaceSig = sid; break; }
      pending = { reclaim: true, replaceSig };
      this._status('Player ' + gxVipToString(vip) + ' reconnecting…');
    } else {
      vip = this._allocVip();
      if (!vip) { this._status('Room full -- join refused.'); return; }
      if (otherBuild) {
        pending = { otherBuild: true };
        this._status(who + ' runs a different version of the game and cannot join. Both of you should reload the page.');
      } else this._status('Player ' + gxVipToString(vip) + ' connecting…');
    }

    // The welcome carries no address: anything in signaling can be forged. The vip is assigned
    // over the channel once it opens ({t:'assign'}).
    this.sig.sendTo(joinerSig, { t: 'welcome', hostId: this.sig.myId });
    const peer = this._makePeer(joinerSig, vip, true, fp, pending);
    this.peersBySig.get(joinerSig).name = this._cleanName(name);
    peer.start();
    // Mesh introductions wait for this channel to open (see _introduce), so the fingerprint they
    // pass on has been proved by DTLS rather than merely claimed in signaling.
  }

  // Host: the next free joiner vip, 0 if none. gxVip() keeps only 16 bits, so a plain counter wraps
  // after 65534 joins and would hand out the host's own address; skip every vip that is the host's,
  // routed, connecting, held in grace or bound to a certificate.
  _allocVip() {
    const used = new Set([gxVip(1)]);
    for (const e of this.peersBySig.values()) used.add(e.vip >>> 0);
    for (const v of this.reserved.keys()) used.add(v >>> 0);
    for (const v of this.fps.keys()) used.add(v >>> 0);
    for (const v of gxNet.peers.keys()) used.add(v >>> 0);
    for (let i = 0; i < 65533; i++) {
      const n = this.nextHostId;
      this.nextHostId = n >= 65534 ? 2 : n + 1;
      const v = gxVip(n);
      if (!used.has(v)) return v;
    }
    return 0;
  }

  // Host: introduce a joiner whose channel has opened to every other open joiner, and back.
  _introduce(sigId, vip) {
    if (this._introduced.has(sigId)) return;
    this._introduced.add(sigId);
    const fp = this.fps.get(vip) || null;
    const others = [];
    for (const [sid, e] of this.peersBySig) {
      if (sid === sigId || e.vip === vip || e.pending || !e.peer._open) continue;
      others.push({ sig: sid, vip: e.vip, fp: this.fps.get(e.vip) || null });
      this._sendCtl(sid, { t: 'meet', peers: [{ sig: sigId, vip: vip, fp: fp }] });
    }
    if (others.length) this._sendCtl(sigId, { t: 'meet', peers: others });
  }

  // Joiner: a welcome opens a CANDIDATE host channel only. Nothing is committed until one opens
  // with the expected certificate (_commitHost), so a forged welcome can't take us over or block
  // the real host's.
  _onWelcome(m, from) {
    if (m.hostId && m.hostId !== from) return;
    if (this.hostSig || this.peersBySig.has(from)) return;   // committed already, or a duplicate
    if (this.joinProblem === 'version') return;              // refused: only a new join starts over
    const peer = this._makePeer(from, gxVip(1), false, this.expectHostFp, { hostCandidate: true });
    if (!this.expectHostFp && this.expectHostCode) {
      const want = this.expectHostCode;
      peer.acceptFp = (fp) => gxHostCode(fp) === want;   // checked before the description applies
    }
    if (this.expectHostFp || this.expectHostCode) peer.onFpReject = () => this._onHostMismatch(from);
    peer.start();
    this._flushPending(from);
  }

  // Joiner: a candidate host channel opened and sent {t:'assign', vip} over it. The vip is believed
  // only because it arrived on a channel that proved the expected certificate (or, with no invite
  // link, the first one to do so).
  _commitHost(sigId, entry, vip, name) {
    const fp = entry.peer.remoteFp;
    for (const [sid, e] of [...this.peersBySig]) {
      if (sid !== sigId && e.pending && e.pending.hostCandidate) {
        try { e.peer.destroy(); } catch {}
        this.peersBySig.delete(sid);
      }
    }
    entry.pending = null;
    entry.fp = fp;                                          // re-dials must reach this same host
    this.hostSig = sigId;
    this._clearVerifyTimer();
    this.joinProblem = null;
    // Label what was actually checked against THIS channel's certificate, not what was asked for.
    this.hostVerifiedBy = this.hostFpFromLink && fp === this.expectHostFp ? 'link'
      : (this.expectHostCode && fp && gxHostCode(fp) === this.expectHostCode ? 'code' : null);
    this.hostName = this._cleanName(name);
    if (!this.expectHostFp && fp) this.expectHostFp = fp;   // pinned for reconnects (code or TOFU)
    gxNet.setSelf(vip, false, gxVip(1));
    gxNet.addPeer(gxVip(1), entry.peer);
    gxNet.meshEpoch++;
    if (!this._connectedAt) { this._connectedAt = Date.now(); this._logReport('connected'); }
    this._saveIdentity();
    this._peersChanged();
    const who = this.hostName ? this.hostName + ' · ' : '';
    this._status('Connected to ' + who + 'host code ' + gxHostCode(fp) + ' — ' +
      (this.hostVerifiedBy === 'link' ? 'verified by the invite link.'
        : this.hostVerifiedBy === 'code' ? 'verified by the host code.'
        : 'NOT verified: check this code with the host.'));
  }

  // Joiner: the host, over a channel that proved its certificate, runs another build. Take no address
  // and stop asking; the player has to reload one of the two pages.
  _refuseBuild(sigId) {
    this.joinProblem = 'version';
    this._clearVerifyTimer();
    if (this._announceTimer) { clearInterval(this._announceTimer); this._announceTimer = null; }
    this._dropPeer(sigId, gxVip(1));
    this._status('You and the host run different versions of the game. Reload this page and join again. ' +
      'If this message comes back, ask the host to reload.');
  }

  // Joiner: the host (over its verified channel) introduced other joiners — dial them directly.
  _onMeet(m) {
    if (!Array.isArray(m.peers)) return;
    for (const p of m.peers) {
      if (!p || !p.sig || !p.vip || p.sig === this.sig.myId) continue;
      const theirVip = p.vip >>> 0;
      if (theirVip === gxVip(1) || theirVip === gxNet.myVip) continue;
      if (this.peersBySig.has(p.sig)) continue;
      // A rejoined player has a new signaling id for an old vip: the host's word replaces the old channel.
      for (const [sid, e] of [...this.peersBySig]) if (e.vip === theirVip) this._dropPeer(sid, theirVip);
      // Deterministic initiator: lower vip dials, so both sides agree.
      const peer = this._makePeer(p.sig, theirVip, gxNet.myVip < theirVip, gxNormalizeFp(p.fp));
      peer.start();
      this._flushPending(p.sig);
    }
  }

  // ── Peer lifecycle: create, keepalive-death, reconnect ─────────────────────

  // expectFp: the certificate the far end must present (null: any). pending: null for a normal
  // peer, {replaceSig} (host: replaces that peer's channel once this one opens), or
  // {hostCandidate, vip} (joiner: a host to commit to once it opens). A pending peer is not in
  // gxNet, so it can carry no game traffic and displace no one until it has proved its certificate.
  _makePeer(sigId, vip, initiator, expectFp, pending) {
    const peer = new GxRtcPeer(this.sig, sigId, initiator,
      { ordered: false, maxPacketLifeTime: 150 }); // bounded-latency partial reliability
    peer.cert = this.identity ? this.identity.cert : null;
    peer.expectFp = expectFp || null;
    const entry = { peer, vip, fp: expectFp || null, pending: pending || null,
                    acked: new Set(), seen: new Set() };
    this.peersBySig.set(sigId, entry);
    peer.onMsg = (m) => this._onPeerCtl(sigId, vip, m);   // JSON only; gxNet takes the binary
    if (!entry.pending) gxNet.addPeer(vip, peer);

    peer.onOpen = () => {
      if (this.peersBySig.get(sigId) !== entry) return;
      // Pin what this channel proved, so a re-dial (_onPeerDead) demands the same certificate.
      if (!entry.fp && peer.remoteFp) entry.fp = peer.remoteFp;
      if (entry.pending && entry.pending.hostCandidate) {
        return;                                     // commits on {t:'assign'} (_onPeerCtl)
      }
      if (entry.pending && entry.pending.otherBuild) {
        // Never in gxNet and never introduced: the channel exists only to say why.
        this._sendCtl(sigId, { t: 'version', build: gxMpBuildId() });
        setTimeout(() => { if (this.peersBySig.get(sigId) === entry) this._dropPeer(sigId, vip); }, GX_VERSION_LINGER_MS);
        return;
      }
      if (entry.pending && entry.pending.reclaim) {
        // Proved (the SDP check let only the claimed certificate through): take the slot over.
        const rs = entry.pending.replaceSig;
        const old = rs && this.peersBySig.get(rs);
        if (old) {
          try { old.peer.destroy(); } catch {}
          this.peersBySig.delete(rs);
          this._introduced.delete(rs);
        }
        if (gxNet.peers.get(vip) && gxNet.peers.get(vip) !== peer) gxNet.removePeer(vip);
        entry.pending = null;
        gxNet.addPeer(vip, peer);
      }
      if (this.role === 'host' && vip !== gxVip(1)) {
        if (!this._connectedAt) { this._connectedAt = Date.now(); this._logReport('host connected'); }
        // The old channel may have died and gone into the grace hold while this one was opening;
        // the slot is live again, so its timer must not later erase the binding below.
        const r = this.reserved.get(vip);
        if (r) { clearTimeout(r.timer); this.reserved.delete(vip); }
        if (peer.remoteFp) this.fps.set(vip, peer.remoteFp);   // proved by DTLS
        if (entry.name) this.names.set(vip, entry.name);
        this._sendCtl(sigId, { t: 'assign', vip: vip, name: this.myName, build: gxMpBuildId() });   // over the verified channel
        this._introduce(sigId, vip);
      }
      gxNet.meshEpoch++;                            // force an instant LAN re-announce
      const nm = this.role === 'host' ? this.names.get(vip) : '';
      this._status('Channel to ' + gxVipToString(vip) + (nm ? ' (' + nm + ')' : '') + ' open.');
      this._peersChanged();
    };
    peer.onDead = () => this._onPeerDead(sigId, vip, initiator);
    peer.onClose = () => {
      // Explicit close (peer left / we tore down) — no reconnect dance.
      if (this.peersBySig.get(sigId) === entry) this._dropPeer(sigId, vip);
    };
    return peer;
  }

  // Keepalive/ICE declared the channel dead: try to recover before dropping.
  async _onPeerDead(sigId, vip, initiator) {
    const entry = this.peersBySig.get(sigId);
    if (!entry) return;
    if (entry.pending) { this._dropPeer(sigId, vip); return; }   // never proved anything: just drop it
    this._status('Link to ' + gxVipToString(vip) + ' lost — recovering…');

    // Phase 1: ICE restart on the same connection (survives IP/network change).
    // Verify with a keepalive round-trip, NOT _waitOpen: the channel we are trying to revive
    // still reports readyState 'open' (ICE 'disconnected' does not close DataChannels), so
    // _waitOpen would return true instantly for a peer whose tab has already closed and we
    // would keep it in the mesh forever. See GxRtcPeer.verifyAlive.
    // Which rung actually saves a link was invisible before: both phases end with the same
    // "restored" status, so a run could not tell an ICE restart from a full re-dial. Say so.
    let recovered = false;
    if (initiator) {
      const restarted = await entry.peer.restartIce();
      this._status('ICE restart on ' + gxVipToString(vip) + (restarted ? ' issued…' : ' not possible.'));
      if (restarted) {
        recovered = await entry.peer.verifyAlive(GX_REDIAL_AFTER_MS);
        this._status('ICE restart on ' + gxVipToString(vip) + (recovered ? ' recovered the link.' : ' did not recover it.'));
      }
    }

    // Phase 2: full re-dial via signaling with the same vip and the same certificate this channel
    // proved (entry.fp is pinned on open), so a re-dial can never reach anyone else.
    let current = entry;
    if (!recovered && this.peersBySig.get(sigId) === entry) {
      try { entry.peer.destroy(); } catch {}
      if (gxNet.peers.get(vip >>> 0) === entry.peer) gxNet.removePeer(vip);
      this.peersBySig.delete(sigId);
      const fresh = this._makePeer(sigId, vip, initiator, entry.fp);
      current = this.peersBySig.get(sigId);
      fresh.start();
      recovered = await this._waitOpen(fresh, GX_REDIAL_AFTER_MS);
    }

    // Someone else settled this slot meanwhile (a proven reclaim replaced the channel): not ours to drop.
    if (this.peersBySig.get(sigId) !== current) return;
    if (recovered) {
      gxNet.meshEpoch++;
      this._status('Link to ' + gxVipToString(vip) + ' restored.');
      this._peersChanged();
      return;
    }

    // Give up on the channel. Host: hold the vip in grace for a while — the
    // player may come back with {t:'rejoin'} from the same certificate.
    if (this.role === 'host') {
      this._dropPeer(sigId, vip);
      const timer = setTimeout(() => { this.reserved.delete(vip); this.fps.delete(vip); }, GX_VIP_GRACE_MS);
      this.reserved.set(vip, { sigId, timer });
      this._status('Player ' + gxVipToString(vip) + ' disconnected (slot held ' +
        (GX_VIP_GRACE_MS / 1000) + 's).');
    } else if (vip === gxVip(1)) {
      // Lost the HOST and could not recover: try the whole rendezvous again (rejoin with our
      // saved vip) — the room may still be alive. Only the same host certificate is accepted.
      this._dropPeer(sigId, vip);
      this.hostSig = null;
      this._status('Lost the host — retrying room connection…');
      this._announce({ t: 'rejoin', vip: gxNet.myVip, fp: this.myFp, build: gxMpBuildId() });
    } else {
      this._dropPeer(sigId, vip);
    }
  }

  _dropPeer(sigId, vip) {
    const e = this.peersBySig.get(sigId);
    if (e) { try { e.peer.destroy(); } catch {} }
    this.peersBySig.delete(sigId);
    this._introduced.delete(sigId);
    // Remove the vip from gxNet only if this entry's peer is the one routed there: a pending peer
    // never was, and a stale entry must not unseat whoever holds the vip now.
    if (e && gxNet.peers.get(vip >>> 0) === e.peer) gxNet.removePeer(vip);
    gxNet.meshEpoch++;
    this._peersChanged();
  }

  _waitOpen(peer, ms) {
    return new Promise((resolve) => {
      if (peer._open) return resolve(true);
      const t = setTimeout(() => { peer.onOpen = prevOpen; resolve(false); }, ms);
      const prevOpen = peer.onOpen;
      peer.onOpen = () => {
        clearTimeout(t);
        prevOpen && prevOpen();
        peer.onOpen = prevOpen;
        resolve(true);
      };
    });
  }

  // ── Control over the host channel ───────────────────────────────────────────

  // Host: send a control message to a joiner over its DataChannel, resending until acked. Waits
  // out a channel that is not open yet; gives up after GX_CTL_GIVEUP_MS or if the entry is replaced.
  _sendCtl(sigId, msg) {
    const e = this.peersBySig.get(sigId);
    if (!e) return;
    const out = Object.assign({}, msg, { seq: this._ctlSeq++ });
    const t0 = Date.now();
    const tick = () => {
      if (this.peersBySig.get(sigId) !== e || e.acked.has(out.seq)) return;
      if (Date.now() - t0 > GX_CTL_GIVEUP_MS) return;
      if (e.peer._open) e.peer.send(out);
      setTimeout(tick, GX_CTL_RESEND_MS);
    };
    tick();
  }

  // A JSON message arrived on the channel bound to (sigId, vip).
  _onPeerCtl(sigId, vip, m) {
    if (!m || typeof m !== 'object' || m instanceof ArrayBuffer) return;
    const e = this.peersBySig.get(sigId);
    if (!e) return;
    if (m.t === 'ack') { if (typeof m.seq === 'number') e.acked.add(m.seq); return; }
    if (this.role !== 'join' || vip !== gxVip(1) || typeof m.seq !== 'number') return;
    // A candidate host channel that has OPENED (so its certificate checked out) may assign our vip;
    // that commits it as the host. Nothing else is believed from a candidate, and unacked
    // messages are simply resent by the host until we have committed.
    if (!this.hostSig && e.pending && e.pending.hostCandidate && e.peer._open && (m.t === 'assign' || m.t === 'version')) {
      // The host's own word decides, also when it is an older page that sent no build with the assign.
      if (m.t === 'version' || m.build !== gxMpBuildId()) {
        e.peer.send({ t: 'ack', seq: m.seq });
        this._refuseBuild(sigId);
        return;
      }
      const v = m.vip >>> 0;
      if (!v || v === gxVip(1)) return;
      e.peer.send({ t: 'ack', seq: m.seq });
      e.seen.add(m.seq);
      this._commitHost(sigId, e, v, m.name);
      return;
    }
    // Everything else only from the committed host, over its own verified channel.
    if (sigId !== this.hostSig) return;
    e.peer.send({ t: 'ack', seq: m.seq });         // ack every copy; the first may have been lost
    if (e.seen.has(m.seq)) return;
    e.seen.add(m.seq);
    if (m.t === 'meet') this._onMeet(m);
  }

  // ── Signal routing ──────────────────────────────────────────────────────────

  _routeSignal(from, m) {
    const entry = this.peersBySig.get(from);
    if (entry) { entry.peer.signal(m); return; }
    if (!this.pending.has(from)) this.pending.set(from, []);
    const q = this.pending.get(from);
    q.push(m);
    if (q.length > 64) q.shift();
  }

  _flushPending(sigId) {
    const q = this.pending.get(sigId);
    const entry = this.peersBySig.get(sigId);
    if (!q || !entry) return;
    for (const m of q) entry.peer.signal(m);
    this.pending.delete(sigId);
  }

  // ── Link quality reporting (RTT / drops per peer) ───────────────────────────

  _startQuality() {
    this._stopQuality();
    this._qualTimer = setInterval(() => {
      if (!this.onQuality) return;
      const list = [];
      for (const { peer, vip, pending } of this.peersBySig.values()) {
        if (pending) continue;
        list.push({
          vip: gxVipToString(vip),
          rtt: peer.rttMs >= 0 ? Math.round(peer.rttMs) : -1,
          drops: peer.dropsQueue,
          open: peer._open,
        });
      }
      this.onQuality(list);
    }, 2000);
  }
  _stopQuality() {
    if (this._qualTimer) { clearInterval(this._qualTimer); this._qualTimer = null; }
  }
}

window.gxLobby = new GxLobby();
// Paste-ready connection report for a cross-network attempt (issue #38): run gxMpReportText()
// in the DevTools console on both sides and paste the two blocks into the report. No IPs,
// room key or fingerprint in the formatted text.
window.gxMpReport = () => window.gxLobby.report();
window.gxMpReportText = async () => window.gxLobby.formatReport(await window.gxLobby.report());
