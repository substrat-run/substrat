import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error a script module with no types
import { isPrivateRange, regionNodeInputOf, writeRegionNodeConfig } from '../scripts/region-node-config.mjs';

const net = { name: 'EGRESS_NET', allow: ['public'], deny: ['172.16.0.0/22'], trustBrowserCas: true };
const input = { regionId: 'eu-north', networks: [net] };
const dirs: string[] = [];
const out = () => { const d = mkdtempSync(join(tmpdir(), 'region-node-config-')); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe('the region node config', () => {
  it('writes the app one network of public addresses minus the private range, no internet service, and nothing node-specific', async () => {
    const dir = out();
    const text = readFileSync(await writeRegionNodeConfig(input, new TextEncoder().encode('export default {}'), dir), 'utf8');
    expect(text).toContain('name = "net-EGRESS_NET", network = (allow = ["public"], deny = [');
    expect(text).toContain('"172.16.0.0/22"');
    expect(text).toContain('"64:ff9b::/96"'); // the generator's fixed ranges stay
    expect(text).toContain('tlsOptions = (trustBrowserCas = true)');
    expect(text).toContain('( name = "internet", network = (allow = ["local"]) )'); // loopback only
    for (const name of ['REGION_PLATFORM_SECRET', 'REGION_NODE_ID', 'REGION_CLUSTER_ADDRESSES', 'REGION_NODE_COUNT']) expect(text).toContain(`name = "${name}", fromEnvironment = "${name}"`);
    expect(text).not.toContain('LOOPBACK'); // the local proofs' way in is never bound by a node's config
    expect(text).toContain('durableObjectStorage = (localDisk = "do-storage")');
    expect(readFileSync(join(dir, 'var-REGION_ID.txt'), 'utf8')).toBe('eu-north');
    expect(text.match(/\d+\.\d+\.\d+\.\d+:\d+/g)).toEqual(['127.0.0.1:0', '127.0.0.1:0']); // only the placeholders the flags override: no node's address
    // the same input writes the same bytes: what a signed bundle needs
    expect(readFileSync(await writeRegionNodeConfig(input, new TextEncoder().encode('export default {}'), out()), 'utf8')).toBe(text);
  });

  it.each([
    ['no networks', { regionId: 'eu-north' }, /networks is missing/],
    ['no private range denied', { regionId: 'eu-north', networks: [{ ...net, deny: [] }] }, /no default/],
    ['a public range as the private one', { regionId: 'eu-north', networks: [{ ...net, deny: ['8.8.8.0/24'] }] }, /no default/],
    ['a range wider than a private one', { regionId: 'eu-north', networks: [{ ...net, deny: ['10.0.0.0/7'] }] }, /no default/],
    ['an allow beyond public', { regionId: 'eu-north', networks: [{ ...net, allow: ['public', 'private'] }] }, /only allow/],
    ['a port, which is the node\'s flag', { ...input, httpPort: 8080 }, /not an input/],
    ['a version, which is in the signed bundle', { ...input, version: '1' }, /not an input/],
    ['a bad region id', { ...input, regionId: 'EU North' }, /not a region id/],
    ['a network name used twice', { regionId: 'eu-north', networks: [net, net] }, /used twice/],
  ])('refuses %s', (_why, bad, message) => {
    expect(() => regionNodeInputOf(bad)).toThrow(message);
  });

  it('knows which ranges are private', () => {
    expect([ '10.1.0.0/16', '172.16.0.0/22', '172.31.255.0/24', '192.168.1.0/24' ].map(isPrivateRange)).toEqual([true, true, true, true]);
    expect(['172.32.0.0/16', '8.8.8.8/32', '0.0.0.0/0', '10.0.0.0/7', 'nope'].map(isPrivateRange)).toEqual([false, false, false, false, false]);
  });
});
