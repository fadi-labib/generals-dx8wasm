<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
# Multiplayer trust model — known limitations

**Status: the three gaps below are closed (2026-11-15) by certificate-fingerprint identity; see Residual risk.**
Originally documented, not fixed, by the 2026-08-29 review. The WebRTC multiplayer transport
(`web-mp/`) trusts connected peers **by message content, not identity**. This is acceptable for the
current use — a private lobby you share a room key with people you invite — but it is a real
limitation and is written down here so it is a decision, not an accident.

## Threat model

The room key is a shared secret handed to everyone you invite (and to the public MQTT broker, unless
you run your own with `BROKER=`/`BROKER_ONLY=1`). Anyone who holds it — an invited player, or someone
who obtained/guessed the key — is inside the trust boundary. There is **no** protection against a
*malicious participant who already has the key*. There is no RCE exposure: peer data reaches the
engine as virtual-UDP datagrams, and the engine's lockstep simulation detects a diverging peer as a
**CRC/desync** (`sawCRCMismatch`), which ends the match rather than letting a peer silently rewrite
another player's game state.

## The specific gaps (all same root cause)

1. **Spoofable packet source.** `web-mp/netbridge.js` `_onFrame`/`recv` take the datagram's `srcIP`
   from the attacker-controlled 12-byte header and hand it to the engine as the "from" address;
   `addPeer` wraps the channel's `onMsg` but discards the `vip` it knows for that physical
   connection. A peer can therefore send frames claiming to be any other player's virtual IP.
2. **Slot hijack.** `web-mp/lobby.js` `_onJoin` honours a `rejoin` for **any** vip, including the
   host's (`gxVip(1)`), with no token binding the request to the peer that originally held it — it
   drops the real occupant and hands the address to the requester. The grace reservation is keyed by
   vip only (it never checks `r.sigId`).
3. **Unauthenticated control messages.** A joiner accepts the first `welcome`/`meet` from anyone
   (dispatched purely by `this.role`), and `_onMeet` will dial a channel to any `{sig, vip}` a
   signaling message names at any time — so a room member can race the host with a forged `welcome`
   or inject a forged `meet` to redirect a victim's unicast traffic.

## What was done (2026-11-15)

The root problem is that signaling proves nothing: it is plain MQTT every key holder can read and
write, and `_from` is a field the sender fills in. A WebRTC connection does prove something: the
browser completes DTLS only with the holder of the private key behind the certificate fingerprint in
the SDP it applied. So identity is now a **certificate fingerprint**, and every trust decision waits
for a channel that has opened with the expected one.

- **Identity.** Each tab keeps one ECDSA certificate (`gxMpIdentity`, persisted in IndexedDB, keyed
  per tab), used for all its peer connections. `GxRtcPeer` refuses an offer or answer presenting any
  certificate but the one expected (`expectFp`, counted in `fpRejects`).
- **Gap 1, spoofed source.** `netbridge.js` drops (counting `gxNet.dropsSpoofed`) any frame whose
  header `srcIP` differs from the vip of the channel it arrived on. Only a joiner's channel to its
  committed host may carry other sources (the relay), and that channel is verified, below.
- **Gap 2, slot hijack.** The host binds each vip to the fingerprint that opened its channel. A
  `rejoin` reclaims a vip only from that fingerprint, never the host's vip; the new channel must open
  with it, and only then replaces the old one, so a claim alone unseats no one. Presenting the
  victim's fingerprint (it is public) without the key yields a channel that never opens.
- **Gap 3, forged control.** The host's invite link carries its fingerprint (`&hfp=`). A `welcome`
  carries no address and only creates a candidate host channel; the host assigns the vip over the
  channel once it opens (`{t:'assign'}`), and the joiner commits to a host, that vip and the relay
  role only from a candidate that opened with the expected certificate. A forged welcome, even one
  sent in the real host's name, neither takes the joiner over nor blocks the real host. `meet` introductions travel only on the host's verified DataChannel (acked and
  resent, because the game channel drops anything older than 150 ms), carry each peer's fingerprint,
  are sent only after the introduced peer's channel opened, and a `meet` over signaling is ignored.
  No secret ever crosses signaling.
- **Host code (the no-link path).** The host's status line and the MP bar show a 10-character code,
  e.g. `TD8UQ-YA67M`: the first 50 bits of its certificate fingerprint in a 32-letter alphabet with no
  0/O/1/I (`gxHostCode`). A joiner who types the room key **and** that code (any order, any case, any
  separator, or pasted inside an invite link: `gxParseJoinInput`) commits only to a candidate whose
  certificate hashes to it (`GxRtcPeer.acceptFp`), the same way the link's full fingerprint pins it.
  Read over a phone or a chat, the code is the out-of-band check a link otherwise provides.
  50 bits makes forging one a 2^50 certificate search per targeted host, far beyond a lobby session;
  the link keeps the full 256-bit fingerprint, and the status line keeps the two apart ("verified by
  the invite link" / "by the host code"). A link and a typed code that name different hosts refuse the
  join rather than letting either win silently; a code outranks a host pinned by an earlier visit; and
  the "verified by" label is computed from the certificate that actually opened, not from what was
  asked for. Names (`?hn=`, the MP bar's name box) are display only,
  sent over the verified channel and never used for trust.

Gate: `web-runtime/mp-trust-test.mjs` (CI_HEAVY, beside `mp-mesh-n`) pairs each attack with the honest
action it imitates; with the fingerprint check removed, 10 of its 24 checks fail (the test's attacker
speaks the protocol, including `assign`). `mp-test`, `mp-mesh-n`,
`mp-loss-test`, `static-broker-test` and `mp-lobby-n` (a live 2-engine match) pass on the new lobby.
Section 6 (2026-11-16) covers the host code: a code-only joiner commits to the real host past a rival
host (a self-consistent one, answering under its own id, 5 s sooner), a wrong code connects to no host,
and an unverified join is labelled so and shows the code to compare. With the `acceptFp` check
removed, 3 of section 6's checks fail (the joiner takes the rival; a wrong code connects).

## Residual risk

- **A room key typed by hand has no host fingerprint**, so the joiner trusts the first host channel
  that opens (trust on first use; the status line says the host is unverified) and pins it for
  reconnects. A key holder racing the real host can win that one join. Opening the host's invite link,
  or typing the host code next to the key, closes it; without either, the status line shows the
  host's code with "NOT verified: check this code with the host".
- **Joins are re-announced** every 3 s for up to a minute, because a single join published before the
  host is listening is otherwise lost; the host ignores repeats.
- **The build id in a join is unverified.** The host uses it only to refuse that one attempt and remembers nothing; the
  joiner believes only the id the host sends over its verified channel. A modified page can lie about its build, which
  gains it nothing but a desync.
- **Signaling is still unauthenticated**, so a key holder can disrupt (not hijack) a handshake by
  injecting messages for a peer id it has seen: the connection fails rather than reaching the wrong
  party. That is a denial of service inside a private room, the same as simply leaving the match.
- **The invite link must arrive unaltered.** The fingerprint is not secret, but whoever can rewrite
  the link can substitute their own.

## Original hardening sketch (2026-08-29)

The fix is to bind identity to connections rather than trust content:
- In `netbridge.js addPeer`, capture the assigned `vip` in the `onMsg` closure and **reject (or
  overwrite) any frame whose header `srcIP` != that vip** before `_onFrame`/`recv`.
- Gate `rejoin` on a per-session secret issued in the original `welcome` (so only the peer that held
  a vip can reclaim it), and validate the reservation's `sigId`.
- Pin the host's signaling id at join time and reject `welcome`/`meet` from any other id.

None of this is a one-liner; it is a focused piece of work, deferred deliberately until the MP
threat model calls for it. Tracked in [`OPEN-ITEMS.md`](OPEN-ITEMS.md) §MP.
