# Security policy

## Reporting a vulnerability

Please report security problems **privately**, not in a public issue.

Use GitHub private vulnerability reporting: open
<https://github.com/fadi-labib/generals-dx8wasm/security/advisories/new> (the **Security** tab of
this repository, then **Report a vulnerability**). Include what you found, how to reproduce it, the
build stamp from the page's About (i) panel, and your browser and OS.

This is a hobby project maintained by one person. Expect an acknowledgement within a few days, not
hours. There is no bounty.

## Scope

In scope:

- **The page's JavaScript** in `web/` and `web-mp/`, as served on https://generals.fadilabib.com
  and in a static export (`scripts/build-static.mjs`), including the game-data import wizard and
  browser storage handling.
- **The multiplayer transport** (`web-mp/`): signaling, certificate-fingerprint identity, the
  lobby, and the datagram bridge. The known trust limits and what was already fixed are written up in
  [`docs/SECURITY-MP.md`](docs/SECURITY-MP.md); a malicious participant who already holds the room
  key is a documented limitation, not a new finding. Bypasses of the fingerprint checks are in scope.
- **The development server's `/control` endpoint** (`scripts/serve-game.mjs`, used by the optional
  LLM General bridge, `tools/mcp-general/`). It is meant for loopback use on a development machine.
  Static exports do not include it.
- **The static export** itself: files and headers it ships, and the service worker.

Out of scope:

- The engine fork ([fadi-labib/GeneralsX](https://github.com/fadi-labib/GeneralsX)) and its
  upstream. Report engine bugs there; upstream's policy is in its `SECURITY.md`.
- The dx8wasm SDK: report to [fadi-labib/dx8wasm](https://github.com/fadi-labib/dx8wasm).
- Third-party services the page can contact in multiplayer (public MQTT brokers, STUN/TURN
  servers) and the hosting provider. See [`docs/PRIVACY.md`](docs/PRIVACY.md).
- Game data (EA's) and anything about the retail game's own behaviour.
- Denial of service against free public brokers, or reports that need a stolen room key.

## Supported versions

Only the **latest tag** of this repository, which is what the live site serves, receives fixes.
