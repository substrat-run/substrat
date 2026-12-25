import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type SourceBuildService, type TenantId } from '@substrat-run/contracts';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { ControlPlaneError, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type TenantStudioEnd } from '../src/index.js';

/**
 * #4379: a staff reap arms the removal of the tenant's own studio workspace before its last step, never
 * after, so a tenant is never reaped with nothing left to remove its workspace. The removal itself runs
 * on the tenant's due-work row (tenant-studio-end.test.ts, and the control plane's workerd suite).
 */
const staff = platformActorId.parse(ulid());
const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
let dir: string;
let host: SqliteScopeHost;

const api = (opts: { arm?: TenantStudioEnd['arm']; sourceBuilds?: SourceBuildService } = {}) =>
  createControlPlaneApi({
    host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    ...(opts.arm ? { tenantStudioEnd: { arm: opts.arm } } : {}),
    ...(opts.sourceBuilds ? { sourceBuilds: opts.sourceBuilds } : {}),
  });

async function deletingTenant(): Promise<TenantId> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `studio-${t.slice(-8).toLowerCase()}`, name: 'Studio team' });
  await host.provisionScope(staff, { tenantId: t, scopeId: s });
  await host.admin.activateScope(staff, t, s);
  await host.admin.setTenantStatus(staff, t, 'deleting');
  return t;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cp-tenant-studio-'));
  host = new SqliteScopeHost({ dir });
});
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a staff reap and the tenant's studio workspace (#4379)", () => {
  it('arms its removal once every scope is reaped and before the tenant ends', async () => {
    const t = await deletingTenant();
    const seen: string[] = [];
    const res = await api({
      arm: async (id) => {
        const scopes = await host.admin.listScopes(staff, { tenantId: id });
        seen.push(`${(await host.admin.getTenant(staff, id))?.status} ${scopes.map((s) => s.status).join(',')}`);
      },
    }).request(`/tenants/${t}/reap`, { method: 'POST', headers: auth, body: '{}' });
    expect(res.status).toBe(200);
    expect(seen).toEqual(['deleting reaped']);
    expect((await host.admin.getTenant(staff, t))?.status).toBe('reaped');
  });

  it('a removal that cannot be armed stops the reap with the tenant still deleting, and a retry finishes it', async () => {
    const t = await deletingTenant();
    const refused = await api({ arm: async () => { throw new ControlPlaneError(503, 'the tenant due-work object is not bound'); } })
      .request(`/tenants/${t}/reap`, { method: 'POST', headers: auth, body: '{}' });
    expect(refused.status).toBe(503);
    expect((await host.admin.getTenant(staff, t))?.status).toBe('deleting');
    const armed: string[] = [];
    expect((await api({ arm: async (id) => void armed.push(id) }).request(`/tenants/${t}/reap`, { method: 'POST', headers: auth, body: '{}' })).status).toBe(200);
    expect(armed).toEqual([t]);
    expect((await host.admin.getTenant(staff, t))?.status).toBe('reaped');
  });

  it('the dry run relays what the builder would delete, and says so where there is no build service', async () => {
    const t = await deletingTenant();
    const listing = { tenantId: t, tenantStatus: 'deleting', removable: false, projects: [{ projectId: 'p1', deleted: ['project-p1'], kept: 'acme/desk' }] };
    const asked: string[] = [];
    const sourceBuilds = { tenantWorkspace: { contents: async (id: string) => { asked.push(id); return listing; }, remove: async () => { throw new Error('a dry run removed'); } } } as unknown as SourceBuildService;
    const res = await api({ sourceBuilds }).request(`/tenants/${t}/studio-workspace`, { headers: auth });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(listing);
    expect(asked).toEqual([t]);
    expect((await api().request(`/tenants/${t}/studio-workspace`, { headers: auth })).status).toBe(501);
  });
});
