# Session record — December 2026 (v0.3.0, public launch preparation)

What changed between v0.2.0 (2026-11-16) and v0.3.0, and why.

## 1. Publication

- **History audit before going public:** every commit on every ref checked for credentials, game
  data and personal data. None found. The only binaries ever committed were documentation
  screenshots; the four that showed the game were removed from the tree.
- **License:** this repository and dx8wasm move from GPL-3.0-only to GPL-3.0-or-later (sole
  copyright holder), matching the identifier the engine carries. Added `LICENSE`,
  `THIRD_PARTY_LICENSES.md` (including the MIT notice for the adapted COI service worker).
- **Docs for outside readers:** README badges, "Play it", requirements, browser table, disclaimer,
  bug reporting; `PRIVACY.md`, `SECURITY.md`, `CONTRIBUTING.md`, issue and PR templates.
- **Scrub:** internal planning notes left the tree; local paths neutralised; "clean-room" reworded
  to "independently written" (see LESSONS-2026-09-03 RL-02 for why the term was wrong).

## 2. Engine: second upstream merge

128 commits to `7de069bf8`. Details and the port-side fixes are in `OPEN-ITEMS.md` §UP. The notable
structural change: upstream now has its own browser port, and its hooks had to be fenced off.

## 3. What the new tests found

- **A per-match heap leak in v0.2.0** (~213 MB per skirmish, 515 to 3077 MB of a fixed 3584 MB over
  12 rounds). Not present after the upstream merge. Found by `skirmish-soak-test.mjs`, which was
  written to chase the §0p click report and did not reproduce that.
- **The click watchdog raised false alarms** (instant page counts against 1 Hz engine counters).
  Judging one window late reduced them (false alarms per soak run fell from 5-14 to 4) but did not remove them.
- **The first-run wizard covered the About button**, so a new visitor could not reach the source
  links. Fixed.
- **The "NOT verified" warning in the multiplayer bar was overwritten within a quarter second**
  by the peer count. The verification state is now persistent.
- **A wrong host code produced no message.** It now does.
- **`gxLobby.hostCode` was briefly null after Host.** The bar now waits for it.

## 4. New

- "Play Audio in Background" in GeneralsX Options (Audio). Upstream added the setting without a
  control and with a default of off; the web default is on, as before the merge.
- Build-time `TURN_URLS` / `TURN_USERNAME` / `TURN_CREDENTIAL` / `STUN_URLS`, with a build warning
  when the shared public relay or public brokers are still in use.
- Gates: `mp-bar-e2e-test`, `site-smoke-test`, `skirmish-soak-test`.

## 5. Still open

- §0p: the live "cursor moves, clicks do nothing" report is not reproduced.
- Multiplayer still defaults to shared public signaling brokers and a shared public TURN relay.
- No failure reporting leaves the browser; a field report depends on the player's console.
- Windows, macOS and low-end hardware have not been measured (§0d).
- The page's JS heap grew 45 to 60 MB per soak round on both engines; cause not separated from the
  harness's own DevTools connection.
- GitHub Actions runs the fast path (`scripts/ci.sh` without `CI_HEAVY`: guardrails and engine-free suites) on every push and pull request since the repo became public on 2026-12-12, and it is green on `main`. It does not build the engine or run the GPU and multiplayer gates; `CI_HEAVY=1 scripts/ci.sh` run locally before a release is the evidence for those.
