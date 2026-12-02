import { afterEach, describe, expect, it } from 'vitest';
import { formatEntitlements, formatScopeEntitlements, grantEntitlement, planOf, revokeEntitlement } from '../src/entitlements.js';

const target = { controlPlaneUrl: 'http://cp', header: { authorization: 'Bearer t' }, tenantId: 'T1' };
const row = { entitlementKey: 'reports', plan: 'pro', quota: 5, expiresAt: null, grantedAt: null, grantedBy: null };

describe('substrat entitlements', () => {
  const orig = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = orig;
  });

  it('grant PUTs the plan to the path-encoded key and prints the resulting list', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json([row]);
    }) as unknown as typeof fetch;

    const rows = await grantEntitlement(target, 't-01/reports', planOf({ plan: 'pro', quota: '5' }));

    expect(calls[0]!.url).toBe('http://cp/tenants/T1/entitlements/t-01%2Freports');
    expect(calls[0]!.init.method).toBe('PUT');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ plan: 'pro', quota: 5 });
    expect(formatEntitlements(rows)).toBe('reports  pro         5       perpetual');
  });

  it("revoke shows the plane's refusal of a tenant credential", async () => {
    globalThis.fetch = (async () =>
      Response.json({ error: 'staff only', title: 'Forbidden', status: 403, detail: 'revoking an entitlement is staff-only', code: 'permission_denied' }, { status: 403 })) as unknown as typeof fetch;

    await expect(revokeEntitlement(target, 'reports')).rejects.toThrow(/entitlements revoke refused \(403 permission_denied\): revoking an entitlement is staff-only/);
  });

  it('a quota that is not a positive integer is refused before the wire', () => {
    expect(() => planOf({ quota: 'many' })).toThrow('--quota must be a positive integer');
    expect(planOf({})).toBeUndefined();
  });
});

/** #3721: `substrat scope status` names the gap between the workspace's keys and the scope's. */
describe('formatScopeEntitlements', () => {
  it.each([
    ['a scope trusting upstream says so and compares nothing', { enforced: false, projected: [] }, ['podcasts'], /not enforced/, null],
    ['a granted key not yet projected is named, with the command', { enforced: true, projected: ['podcast'] }, ['podcast', 'podcasts'], /granted but not projected: podcasts .*substrat scope provision/, null],
    ['a revoked key still projected is named', { enforced: true, projected: ['podcast', 'old'] }, ['podcast'], /projected but no longer granted: old/, null],
    ['an agreeing projection carries no warning', { enforced: true, projected: ['podcasts'] }, ['podcasts'], /podcasts \(workspace\)/, /⚠/],
    ['an unreadable workspace list prints the projection alone', { enforced: true, projected: ['podcasts'] }, undefined, /podcasts \(projected\)/, /workspace/],
  ] as const)('%s', (_name, projection, held, shows, omits) => {
    const text = formatScopeEntitlements(projection, held).join('\n');
    expect(text).toMatch(shows);
    if (omits) expect(text).not.toMatch(omits);
  });
});
