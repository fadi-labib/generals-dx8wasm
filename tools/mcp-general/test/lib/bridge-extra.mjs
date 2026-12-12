// SPDX-License-Identifier: GPL-3.0-or-later
// The engine's ControlBridge is opt-in (-control, or -bridge which implies it), and serve-game
// reads EXTRA verbatim. A test that set EXTRA to its own default would lose the bridge the moment
// a caller exported an EXTRA of their own, then fail with a misleading timeout. This keeps the
// caller's flags and adds -control only when neither bridge flag is there.
export function bridgeExtra(defaultExtra = '') {
  const extra = (process.env.EXTRA ?? defaultExtra).trim();
  const flags = extra.split(/\s+/);
  return flags.includes('-control') || flags.includes('-bridge') ? extra : `-control ${extra}`.trim();
}
