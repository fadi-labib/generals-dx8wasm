// SPDX-License-Identifier: GPL-3.0-or-later
// One-line machine-load stamp for the timing-sensitive input gates (docs/HARNESS-TRAPS.md "A busy
// machine is part of the test"). Printed at the start and end of skirmish-soak-test.mjs and
// click-consumer-test.mjs so a red run can be read against how loaded the box was.
import os from 'node:os';
export function loadStamp(label) {
  const [a, b, c] = os.loadavg();
  const cores = os.cpus().length;
  return `[load] ${label}: loadavg ${a.toFixed(1)} ${b.toFixed(1)} ${c.toFixed(1)} on ${cores} cores (1 min = ${(100 * a / cores).toFixed(0)}% of cores)`;
}
