import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { createR2BackupStore, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';
import { fakeBucket } from './fake-r2-bucket.js';

describe('a scope id is used once', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const store = createR2BackupStore(fakeBucket(2).bucket);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-scope-id-'));
    host = new SqliteScopeHost({ dir });
    const vertical = {
      exportScope: async () => [],
      deleteScope: async () => undefined,
      provisionInstance: async () => ({}),
    } as unknown as VerticalClient;
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': vertical },
      scopeBackups: store,
    });
    await host.admin.registerVertical(staff, { slug: 'demo-vert', name: 'Demo', source: 'builtin' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const call = (path: string, method: string, body?: object) =>
    app.request(path, { method, headers: auth, ...(body ? { body: JSON.stringify(body) } : {}) });
  const newScope = () => scopeId.parse(ulid());
  const team = async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'Acme' });
    const home = newScope();
    await host.provisionScope(staff, { tenantId: t, scopeId: home, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t, home);
    return { t, home };
  };
  const backUp = async (t: TenantId, s: ScopeId) => {
    const res = await call(`/tenants/${t}/scopes/${s}/backups`, 'POST');
    expect(res.status, await res.clone().text()).toBe(201);
  };

  /** Both routes whose caller names the new scope's id. */
  const doors = [
    {
      door: 'POST /scopes',
      create: (t: TenantId, _home: ScopeId, s: ScopeId) =>
        call('/scopes', 'POST', { tenantId: t, scopeId: s, slug: `s-${s.toLowerCase()}`, vertical: 'demo-vert' }),
    },
    {
      door: 'POST /tenants/:tenantId/scopes',
      create: (t: TenantId, home: ScopeId, s: ScopeId) =>
        call(`/tenants/${t}/scopes`, 'POST', { scopeId: s, parentScopeId: home, owner: ulid(), slug: `s-${s.toLowerCase()}`, name: 'Site' }),
    },
  ];

  it.each(doors)('$door refuses the id of a removed fork whose copies are held', async ({ create }) => {
    const { t, home } = await team();
    const fork = newScope();
    await host.provisionScope(staff, { tenantId: t, scopeId: fork, vertical: 'demo-vert', forkedFrom: home, forkedAt: new Date().toISOString() });
    await host.admin.activateScope(staff, t, fork);
    await backUp(t, fork);
    expect((await call(`/tenants/${t}/scopes/${fork}`, 'DELETE')).status).toBe(200);

    const res = await create(t, home, fork);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: 'scope_id_used' });
    expect(await host.admin.getScopeRecord(staff, t, fork)).toBeUndefined();
  });

  it('refuses the id while a copy past its end is still held', async () => {
    const { t, home } = await team();
    const fork = newScope();
    await host.provisionScope(staff, { tenantId: t, scopeId: fork, vertical: 'demo-vert', forkedFrom: home, forkedAt: new Date().toISOString() });
    await host.admin.activateScope(staff, t, fork);
    await backUp(t, fork);
    expect((await call(`/tenants/${t}/scopes/${fork}`, 'DELETE')).status).toBe(200);
    await store.endAll({ tenantId: t, scopeId: fork, expiresAt: new Date(Date.now() - 60_000).toISOString() });
    expect(Date.parse((await store.list({ tenantId: t, scopeId: fork }))[0]!.expiresAt!)).toBeLessThan(Date.now());

    expect((await doors[0]!.create(t, home, fork)).status).toBe(409);
  });

  it.each(doors)('$door answers a retried create whose first answer was lost, copies held or not', async ({ create }) => {
    const { t, home } = await team();
    const s = newScope();
    const first = await create(t, home, s);
    expect(first.status, await first.clone().text()).toBe(201);
    await backUp(t, s);
    const again = await create(t, home, s);
    expect(again.status, await again.clone().text()).toBe(201);
  });
});
