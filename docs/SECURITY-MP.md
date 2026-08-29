<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Multiplayer trust model — known limitations

**Status: documented, not fixed (2026-08-29 review).** The WebRTC multiplayer transport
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

## If this is ever hardened

The fix is to bind identity to connections rather than trust content:
- In `netbridge.js addPeer`, capture the assigned `vip` in the `onMsg` closure and **reject (or
  overwrite) any frame whose header `srcIP` != that vip** before `_onFrame`/`recv`.
- Gate `rejoin` on a per-session secret issued in the original `welcome` (so only the peer that held
  a vip can reclaim it), and validate the reservation's `sigId`.
- Pin the host's signaling id at join time and reject `welcome`/`meet` from any other id.

None of this is a one-liner; it is a focused piece of work, deferred deliberately until the MP
threat model calls for it. Tracked in [`OPEN-ITEMS.md`](OPEN-ITEMS.md) §MP.
