// SPDX-License-Identifier: GPL-3.0-or-later
// relay/check-deployed.mjs must be able to pass: run it against the real Worker served by
// local-relay.mjs (in-memory R2, budget counter stub) and expect exit 0 (201, then 409, then 403).
// Its envelopes go through the same v2 schemas as the deployed Worker's, so a field the schema
// refuses (e.g. a browser family outside BROWSER_FAMILIES) fails here before the owner's deploy.
// Usage: node relay/test/check-deployed-test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLocalRelay } from '../local-relay.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'https://generals.fadilabib.com';
const relay = await startLocalRelay({ origins: [ORIGIN] });
let out = '';
const code = await new Promise((res) => {
  const c = spawn(process.execPath, [join(here, '..', 'check-deployed.mjs'), relay.url + '/'], { stdio: ['ignore', 'pipe', 'inherit'] });
  c.stdout.on('data', (d) => { out += d; });
  c.on('exit', res);
});
await relay.close();
process.stdout.write(out);
try {
  assert.deepEqual(relay.log.map((e) => [e.method, e.path, e.status]),
    [['POST', '/v1/replay', 201], ['POST', '/v1/replay', 409], ['POST', '/v1/replay', 403]], 'relay saw 201, 409, 403');
  assert.equal(code, 0, 'check-deployed exits 0 against a correct relay');
  assert.equal(relay.r2.keys().length, 2, 'it left exactly the replay and its sidecar');
  assert.ok(relay.r2.keys().every((k) => k.includes('/0000000/' + '0'.repeat(32) + '/')), '...under the all-zero test session');
} catch (e) { console.error('FAIL:', e.message); process.exit(1); }
console.log('PASS: check-deployed against local-relay -- exit 0, 201/409/403');
