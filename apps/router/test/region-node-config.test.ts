import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EGRESS_FORM_DENY, nodeDenyFile } from '@substrat-run/contracts';
import { afterAll, expect, it } from 'vitest';
// @ts-expect-error a script module with no types
import { FROM_ENVIRONMENT, PRIVATE_RANGES, writeNodeAddresses, writeRegionNodeConfig } from '../scripts/region-node-config.mjs';

const dirs: string[] = [];
const out = () => { const d = mkdtempSync(join(tmpdir(), 'region-node-config-')); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const worker = new TextEncoder().encode('export default {}');

it('writes the app one network of public addresses whose deny list is the node\'s own file, no internet service, and nothing of a region or a node', async () => {
  const dir = out();
  const text = readFileSync(await writeRegionNodeConfig(worker, dir), 'utf8');
  expect(text).toContain('using NodeDeny = import "node-deny.capnp";');
  expect(text).toContain('name = "net-EGRESS_NET", network = (allow = ["public"], deny = NodeDeny.egressDeny, tlsOptions = (trustBrowserCas = true))');
  expect(text).not.toMatch(/\d+\.\d+\.\d+\.\d+\/\d+/); // no range in the config: the file holds them
  expect(readdirSync(dir)).not.toContain('node-deny.capnp'); // the node writes it when it learns the addresses
  expect(text).toContain('tlsOptions = (trustBrowserCas = true)');
  expect(text).toContain('( name = "internet", network = (allow = ["local"]) )'); // loopback only
  for (const name of ['REGION_ID', 'REGION_PLATFORM_SECRET', 'REGION_NODE_ID', 'REGION_CLUSTER_ADDRESSES', 'REGION_NODE_COUNT']) {
    expect(FROM_ENVIRONMENT).toContain(name);
    expect(text).toContain(`name = "${name}", fromEnvironment = "${name}"`);
  }
  expect(text).not.toContain('LOOPBACK'); // the local proofs' way in is never bound by a node's config
  expect(readdirSync(dir)).not.toContain('var-REGION_ID.txt'); // the region's id is the node's environment, not this file
  expect(text).toContain('durableObjectStorage = (localDisk = "do-storage")');
  expect(text.match(/\d+\.\d+\.\d+\.\d+:\d+/g)).toEqual(['127.0.0.1:0', '127.0.0.1:0']); // only the placeholders the flags override
});

it('contracts and the generator agree on the fixed forms, and the control plane\'s text is what the harness writes', async () => {
  // @ts-expect-error a script module with no types
  const { EGRESS_DENY } = await import('../../../tools/local-env/capnp.mjs');
  expect([...EGRESS_FORM_DENY]).toEqual(EGRESS_DENY);
  const dir = out();
  const env = writeNodeAddresses(dir, 2, '203.0.113.5,198.51.100.7');
  const made = nodeDenyFile(2, '203.0.113.5,198.51.100.7');
  expect(readFileSync(join(dir, 'node-deny.capnp'), 'utf8')).toBe(made?.file);
  expect(env).toEqual(made?.env);
  expect(nodeDenyFile(2, '203.0.113.5')).toBeNull();
});

it('the node file denies every private range, the fixed forms and the node addresses, the same list the probe asks about', () => {
  const dir = out();
  writeNodeAddresses(dir, 2, '203.0.113.5,198.51.100.7,10.1.0.4,2606:4700::1');
  const file = readFileSync(join(dir, 'node-deny.capnp'), 'utf8');
  for (const range of [...PRIVATE_RANGES, '64:ff9b::/96', '2002::/16', '198.18.0.0/15', '203.0.113.5/32', '198.51.100.7/32', '10.1.0.4/32', '2606:4700::1/128']) expect(file).toContain(`"${range}"`);
});

it('is the same bytes for every region and every run: the bundle holds nothing about one', async () => {
  const a = readFileSync(await writeRegionNodeConfig(worker, out()), 'utf8');
  const b = readFileSync(await writeRegionNodeConfig(worker, out()), 'utf8');
  expect(b).toBe(a);
  expect(a).not.toMatch(/eu-|west|region-id/i);
});
