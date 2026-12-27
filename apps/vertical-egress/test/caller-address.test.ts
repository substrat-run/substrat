import { afterEach, describe, expect, it, vi } from 'vitest';
import { rateLimitKey, RATE_LIMIT_BUCKETS, tenantAddress } from '@substrat-run/contracts';
import worker, { type Env, type OutboundPolicy } from '../src/worker.js';

/**
 * The address a call over the router binding is counted under: the edge's headers come off the
 * script's request and the address is the calling tenant's. The key is the router's own
 * (`rateLimitKey`, fed the `cf-connecting-ip` the router reads), the destination being one scope.
 */
const policy = (tenant: string): OutboundPolicy => ({ slug: 'acme', tenant, scope: 's1', hosts: [] });

function setup(tenant: string | undefined) {
  const seen: Request[] = [];
  const env: Env = {
    ROUTER: { fetch: async (r: Request) => (seen.push(r), new Response('routed')) } as unknown as Fetcher,
    PLATFORM_BASE_DOMAINS: 'substrat.run',
    PLATFORM_CP_URL: 'https://console.substrat.net',
    ...(tenant === undefined ? {} : { OUTBOUND_POLICY: policy(tenant) }),
  };
  return { env, seen };
}

const keyOf = (request: Request) =>
  Promise.all(
    RATE_LIMIT_BUCKETS.map((bucket) =>
      rateLimitKey(bucket, { tenantId: 'dest', scopeId: 'dest-scope', headers: request.headers, clientIp: request.headers.get('cf-connecting-ip') }),
    ),
  );

afterEach(() => vi.restoreAllMocks());

describe('the address a call over the router binding is counted under', () => {
  it('is the calling tenant for any headers on the request, and two tenants never share one', async () => {
    const a = setup('tenant-a');
    const b = setup('tenant-b');
    for (const address of ['198.51.100.1', '203.0.113.9', 'unknown']) {
      await worker.fetch(new Request('https://dest.substrat.run/x', { headers: { 'cf-connecting-ip': address, 'x-real-ip': address, 'x-forwarded-for': address } }), a.env);
    }
    await worker.fetch(new Request('https://dest.substrat.run/x', { headers: { 'cf-connecting-ip': '198.51.100.1' } }), b.env);

    const keysA = await Promise.all(a.seen.map(keyOf));
    expect(new Set(keysA.map((k) => k.join('|'))).size).toBe(1);
    expect(a.seen[0]!.headers.get('cf-connecting-ip')).toBe(await tenantAddress('tenant-a'));
    expect(a.seen[0]!.headers.has('x-real-ip')).toBe(false);
    expect(a.seen[0]!.headers.has('x-forwarded-for')).toBe(false);
    expect((await keyOf(b.seen[0]!)).join('|')).not.toBe(keysA[0]!.join('|'));
  });

  it('is a valid address outside what the edge hands out, one per tenant, and keeps the origin headers', async () => {
    expect(await tenantAddress('tenant-a')).toMatch(/^fd[0-9a-f]{2}(:[0-9a-f]{4}){3}::1$/);
    expect(await tenantAddress('tenant-a')).not.toBe(await tenantAddress('tenant-b'));
    const a = setup('tenant-a');
    await worker.fetch(new Request('https://dest.substrat.run/x', { headers: { 'x-forwarded-host': 'h.example', 'x-forwarded-proto': 'https', authorization: 'Bearer k', 'cf-aig-metadata': '{}', 'cf-worker': 'z' } }), a.env);
    const got = a.seen[0]!.headers;
    expect([got.get('x-forwarded-host'), got.get('x-forwarded-proto'), got.get('authorization'), got.get('cf-aig-metadata'), got.has('cf-worker')]).toEqual(['h.example', 'https', 'Bearer k', '{}', false]);
  });

  it('is none without a tenant in the policy, and a public visitor keeps the edge address', async () => {
    const none = setup(undefined);
    await worker.fetch(new Request('https://dest.substrat.run/x', { headers: { 'cf-connecting-ip': '198.51.100.1' } }), none.env);
    expect(none.seen[0]!.headers.has('cf-connecting-ip')).toBe(false);

    const empty = setup('');
    await worker.fetch(new Request('https://dest.substrat.run/x', { headers: { 'cf-connecting-ip': '198.51.100.1' } }), empty.env);
    expect(empty.seen[0]!.headers.has('cf-connecting-ip')).toBe(false);

    // A visitor reaches the router without this worker: the key is their own address, and the
    // tenants' addresses are not one a visitor's can equal.
    const visitor = new Request('https://dest.substrat.run/x', { headers: { 'cf-connecting-ip': '198.51.100.1' } });
    expect((await keyOf(visitor))[0]).toContain('ip:198.51.100.1');
    const relayed = setup('tenant-a');
    await worker.fetch(visitor.clone(), relayed.env);
    expect((await keyOf(visitor)).join('|')).not.toBe((await keyOf(relayed.seen[0]!)).join('|'));
  });
});
