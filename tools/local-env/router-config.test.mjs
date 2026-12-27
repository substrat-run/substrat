/**
 * The router's workerd config (`start --apps`): it listens on loopback and nowhere else. A config naming
 * all addresses would put every local app on the network the machine is on, which is the one thing this
 * environment promises it does not do, so the sockets are held to exactly the two loopback addresses.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { routeTable, writeRouterConfig } from './apps.mjs';
import { writeCapnp } from './capnp.mjs';

const node = { tenantId: '01JZ00000000000000000DEV01', scopeId: '01JZ00000000000000000DEV02' };

test('the router listens on 127.0.0.1 and [::1] only, and calls the apps on 127.0.0.1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'local-env-router-'));
  try {
    const file = await writeRouterConfig({
      dir,
      entry: 'unused',
      apps: ['todo', 'tock'],
      node,
      ports: { todo: 18941, tock: 18942 },
      routerPort: 18949,
      secret: 'x'.repeat(64),
      compat: { compatibility_date: '2026-01-01' },
      writeCapnp,
      workerJs: new TextEncoder().encode('export default {}'),
    });
    const text = readFileSync(file, 'utf8');
    const addresses = [...text.matchAll(/address = "([^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual(addresses.sort(), ['127.0.0.1:18941', '127.0.0.1:18942', '127.0.0.1:18949', '[::1]:18949']);
    assert.doesNotMatch(text, /0\.0\.0\.0|\[::\]|address = "\*/);
    assert.ok(!text.includes('x'.repeat(64)), 'the secret is in a var file, not in the config');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('each app has one route, at its own name under .localhost, and nothing else resolves', () => {
  const table = routeTable(['todo', 'tock'], node);
  assert.deepEqual(Object.keys(table), ['todo.localhost', 'tock.localhost']);
  assert.equal(table['tock.localhost'].verticalSlug, 'tock');
  assert.equal(table['tock.localhost'].scopeId, node.scopeId);
});
