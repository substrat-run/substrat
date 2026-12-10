import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantOwnerOf, ulid } from '@substrat-run/kernel';
import { durableRegistryReads, registryStub } from '../src/directory-objects.js';

/**
 * K-68 (owner decision 2026-12-10): staff read the team list and a hostname's tenant from the registry.
 * The team list is what the tenant objects project into it; a hostname's tenant is the registry's claim.
 */
describe('the registry staff reads (K-68)', () => {
  it('lists the summaries the registry took, and answers a hostname from its live claim only', async () => {
    const reads = durableRegistryReads(env)!;
    const registry = registryStub(env.DIRECTORY_REGISTRY);
    const tenantId = `t-${ulid()}`;
    const slug = `reg-${tenantId.toLowerCase()}`;
    const tenant = { slug, name: 'Registry Co', status: 'active', jurisdiction: 'global', createdAt: new Date().toISOString(), provisionedByTenant: null, scopeCount: 1, hostnameCount: 1 };
    expect(await registry.applyTenantSummary({ tenantId, version: 2, asOf: new Date().toISOString(), tenant })).toEqual({ applied: true });
    expect(await registry.applyTenantSummary({ tenantId, version: 1, asOf: new Date().toISOString(), tenant: { ...tenant, name: 'Older' } })).toEqual({ applied: false });
    expect((await reads.listTenants({ search: slug, limit: 10 })).tenants).toEqual([expect.objectContaining({ tenantId, name: 'Registry Co', scopeCount: 1 })]);

    const hostname = `${ulid().toLowerCase()}.example`;
    const claimId = ulid();
    await registry.claim({ namespace: 'hostname', key: hostname, claimId, holder: tenantOwnerOf(tenantId), scopeId: 'S1', leaseMs: 60_000 });
    expect(await reads.hostnameClaim(hostname)).toMatchObject({ hostname, tenantId, scopeId: 'S1', state: 'leased' });
    await registry.releaseClaim({ namespace: 'hostname', key: hostname, claimId });
    expect(await reads.hostnameClaim(hostname)).toBeNull();
    // A lease that ran out names nobody, though no other claim has replaced its row yet.
    const lapsed = `lapsed-${ulid().toLowerCase()}.example.com`;
    await registry.claim({ namespace: 'hostname', key: lapsed, claimId: ulid(), holder: tenantOwnerOf(tenantId), scopeId: 'S1', leaseMs: 0 });
    expect(await reads.hostnameClaim(lapsed)).toBeNull();
    expect(durableRegistryReads({})).toBeNull();
  });
});
