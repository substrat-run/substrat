import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
// @ts-expect-error a script module with no types
import { FROM_ENVIRONMENT, PRIVATE_RANGES, writeRegionNodeConfig } from '../scripts/region-node-config.mjs';

const dirs: string[] = [];
const out = () => { const d = mkdtempSync(join(tmpdir(), 'region-node-config-')); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const worker = new TextEncoder().encode('export default {}');

it('writes the app one network of public addresses minus every private range, no internet service, and nothing of a region or a node', async () => {
  const dir = out();
  const text = readFileSync(await writeRegionNodeConfig(worker, dir), 'utf8');
  expect(text).toContain('name = "net-EGRESS_NET", network = (allow = ["public"], deny = [');
  for (const range of PRIVATE_RANGES) expect(text).toContain(`"${range}"`);
  for (const range of ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']) expect(text).toContain(`"${range}"`);
  expect(text).toContain('"64:ff9b::/96"'); // the generator's fixed ranges stay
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

it('is the same bytes for every region and every run: the bundle holds nothing about one', async () => {
  const a = readFileSync(await writeRegionNodeConfig(worker, out()), 'utf8');
  const b = readFileSync(await writeRegionNodeConfig(worker, out()), 'utf8');
  expect(b).toBe(a);
  expect(a).not.toMatch(/eu-|west|region-id/i);
});
