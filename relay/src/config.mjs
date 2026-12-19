// SPDX-License-Identifier: GPL-3.0-or-later
// Remote switches for the field-data streams. The Worker var STREAM_CONFIG (JSON text, set with
// `wrangler deploy --var` or in the dashboard) can lower a stream's mode, sample rate or daily
// budget without shipping a new page build. Anything missing or unreadable falls back to the
// defaults below ("everything on"): a typo in the var must never take the relay down (never a 500)
// and never silently switch collection off.
export const STREAMS = ['errors', 'watchdog', 'replays', 'result'];
export const MODES = ['off', 'optin', 'on'];

// Per-stream extras and their checks, so an unknown or mistyped key is dropped, not passed on to
// every page. `result` rides inside the replay upload: its switch only strips `result` from the
// stored sidecar, so it has no budget of its own.
const DEFAULTS = {
  errors: { dailyBudget: 50000, maxPerTab: 20 },
  watchdog: { dailyBudget: 5000 },
  replays: { dailyBudget: 20000, minFrames: 300, modes: ['skirmish', 'multiplayer'] },
  result: {},
};
const isCount = (v) => Number.isInteger(v) && v >= 0 && v <= 1e9;
const CHECKS = {
  dailyBudget: isCount, maxPerTab: isCount, minFrames: isCount,
  modes: (v) => Array.isArray(v) && v.length <= 8 && v.every((m) => typeof m === 'string' && /^[a-z]{1,20}$/.test(m)),
};

export function parseRelayConfig(envText) {
  let raw = null;
  try {
    const j = JSON.parse(envText);
    if (j && typeof j === 'object' && !Array.isArray(j)) raw = j;
  } catch { /* undefined, '' or garbage: defaults */ }
  const streams = {};
  for (const name of STREAMS) {
    const def = DEFAULTS[name];
    const src = raw && raw[name] && typeof raw[name] === 'object' && !Array.isArray(raw[name]) ? raw[name] : {};
    const s = {
      enabled: typeof src.enabled === 'boolean' ? src.enabled : true,
      mode: MODES.includes(src.mode) ? src.mode : 'on',
      sample: typeof src.sample === 'number' && Number.isFinite(src.sample) ? Math.min(1, Math.max(0, src.sample)) : 1,
    };
    for (const k of Object.keys(def)) s[k] = Object.hasOwn(src, k) && CHECKS[k](src[k]) ? src[k] : def[k];
    streams[name] = s;
  }
  return { streams };
}

export const streamOff = (s) => !s.enabled || s.mode === 'off';
