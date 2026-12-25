import { describe, expect, it, vi } from 'vitest';
import { platformActorId, tenantId, type Tenant, type TenantStatus } from '@substrat-run/contracts';
import { ControlPlaneError } from '../src/errors.js';
import { endTenantStudio, TENANT_STUDIO_RECHECK_MS } from '../src/tenant-studio-end.js';

const T = tenantId.parse('01M6M2KNCVEV3AFPHTAMYRMC1X');
const actor = platformActorId.parse('01M6M2KNCVEV3AFPHTAMYRMC1Y');
const NOW = Date.parse('2026-12-25T12:00:00.000Z');

function world(status: TenantStatus | null, remove: () => Promise<void> = async () => undefined, deletingAt: string | null = null) {
  const removed: string[] = [];
  const tenant = status === null ? undefined : ({ id: T, slug: 'acme', name: 'Acme', status, createdAt: '2026-01-01T00:00:00.000Z', deletingAt, provisionedByTenant: null } satisfies Tenant);
  const deps = {
    admin: { getTenant: vi.fn(async () => tenant) },
    actor,
    studio: {
      contents: async () => ({}),
      remove: async (id: string) => {
        await remove();
        removed.push(id);
      },
    },
  };
  return { deps, removed };
}

describe("a tenant's own studio workspace, removed once the tenant is reaped (#4379)", () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  it('asks the studio to remove it once the tenant is reaped, and is then done', async () => {
    const w = world('reaped');
    expect(await endTenantStudio(w.deps, T, NOW)).toBe('done');
    expect(w.removed).toEqual([T]);
  });

  it.each(['active', 'suspended', null] as const)('removes nothing for a tenant that is %s, and is done', async (status) => {
    const w = world(status);
    expect(await endTenantStudio(w.deps, T, NOW)).toBe('done');
    expect(w.removed).toEqual([]);
  });

  it('waits for a tenant still deleting, until its reap is due', async () => {
    const w = world('deleting', undefined, '2026-12-20T12:00:00.000Z');
    expect(await endTenantStudio({ ...w.deps, retentionDays: 30 }, T, NOW)).toEqual({ at: Date.parse('2027-01-19T12:00:00.000Z') });
    expect(await endTenantStudio(w.deps, T, NOW)).toEqual({ at: NOW + TENANT_STUDIO_RECHECK_MS });
    expect(w.removed).toEqual([]);
  });

  it('retries, never done, while the studio refuses or cannot be reached', async () => {
    for (const fail of [
      async () => { throw new ControlPlaneError(409, 'a build of desk is running'); },
      async () => { throw new ControlPlaneError(502, 'the build service did not answer'); },
      async () => { throw new TypeError('fetch failed'); },
    ]) {
      expect(await endTenantStudio(world('reaped', fail).deps, T, NOW)).toBe('retry');
    }
  });

  it('is done with nothing to remove where the control plane was given no build service', async () => {
    const w = world('reaped');
    expect(await endTenantStudio({ ...w.deps, studio: undefined }, T, NOW)).toBe('done');
    expect(w.deps.admin.getTenant).not.toHaveBeenCalled();
  });
});
