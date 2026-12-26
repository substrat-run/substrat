import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeCapnp } from './capnp.mjs';
import { listenersOf, nodeServeArgs } from './node-binds.mjs';

const base = { dataDir: '/d', config: '/c.capnp', entry: 'config', service: { address: '10.1.2.3', port: 8080 }, cluster: { address: '10.1.2.3', port: 9000 } };

test('a node opens its service port and its cluster port, and the cluster port is on one private address', () => {
  const args = nodeServeArgs(base);
  assert.deepEqual(listenersOf(args, '').flagged, ['10.1.2.3:8080', '10.1.2.3:9000']);
  assert.equal(args[args.indexOf('--cluster-advertise') + 1], '10.1.2.3:9000');
});

test('all addresses is possible only for the declared public service port, and never for the cluster', () => {
  assert.throws(() => nodeServeArgs({ ...base, service: { address: '0.0.0.0', port: 8080 } }), /public service port/);
  assert.throws(() => nodeServeArgs({ ...base, service: { address: '::', port: 8080 } }), /public service port/);
  assert.deepEqual(listenersOf(nodeServeArgs({ ...base, service: { address: '0.0.0.0', port: 8080, allAddresses: true } }), '').flagged[0], '0.0.0.0:8080');
  for (const address of ['0.0.0.0', '::', '[::]', '*', '']) assert.throws(() => nodeServeArgs({ ...base, cluster: { address, port: 9000 } }), /all addresses/);
  // A public address, a name, and an IPv6 address are not a private cluster address.
  for (const address of ['93.184.216.34', 'node-a.internal', '[fd00::1]', '100.64.0.1', '169.254.1.1']) assert.throws(() => nodeServeArgs({ ...base, cluster: { address, port: 9000 } }), /private address/, address);
  assert.throws(() => nodeServeArgs({ ...base, service: { address: 'example.com', port: 8080 } }), /not an IP/);
});

test('an inspector or an inherited socket is another way in, and is refused', () => {
  for (const flag of ['--inspector-addr', '--control-fd', '--socket-fd']) assert.throws(() => listenersOf(['serve', flag, 'x'], ''), /another way in/);
});

test('the generated config binds loopback only: its two sockets are replaced by the flags, never widened', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'node-binds-'));
  const file = await writeCapnp({ compatibility_date: '2026-01-01', vars: {} }, dir, { workerJs: new TextEncoder().encode('export default {}'), cluster: true });
  assert.deepEqual(listenersOf([], readFileSync(file, 'utf8')).config, ['127.0.0.1:0', '127.0.0.1:0']);
});
