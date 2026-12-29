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
  /** The scopes an app was asked to provision. */
  const called: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-scope-id-'));
    host = new SqliteScopeHost({ dir });
    const vertical = {
      exportScope: async () => [],
      deleteScope: async () => undefined,
      // A retried create meets the scope its first answer activated, with its owner seated.
      ownerSeat: async () => ({ state: 'unclaimed', owner: null, firstSignIn: null, claimLink: null }),
      provisionInstance: async (input: { scopeId: string }) => {
        called.push(input.scopeId);
        return {};
      },
    } as unknown as VerticalClient;
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'demo-vert': vertical, 'other-vert': vertical },
      scopeBackups: store,
    });
    await host.admin.registerVertical(staff, { slug: 'demo-vert', name: 'Demo', source: 'builtin' });
    await host.admin.registerVertical(staff, { slug: 'other-vert', name: 'Other', source: 'builtin' });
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

  /** Another app's scope under the id, with the slug the create asks for. */
  const taken = (['provisioning', 'active', 'suspended', 'archived'] as const).map((status) => ({
    what: `another app's scope, ${status}`,
    status,
    row: { vertical: 'other-vert' },
  }));
  const fork = { what: 'a fork of the same app', status: 'active' as const, row: { vertical: 'demo-vert', fork: true } };
  const renamed = { what: 'a scope of the same app under another slug', status: 'active' as const, row: { vertical: 'demo-vert', slug: 'elsewhere' } };

  const cases = doors.flatMap((d) => [...taken, fork].map((x) => ({ ...d, ...x })));

  it.each([...cases, { ...doors[1]!, ...renamed }])(
    '$door refuses the id of $what, and changes nothing',
    async ({ create, status, row }) => {
      const { t, home } = await team();
      const s = newScope();
      await host.provisionScope(staff, {
        tenantId: t,
        scopeId: s,
        slug: 'slug' in row ? row.slug : `s-${s.toLowerCase()}`,
        vertical: row.vertical,
        ...('fork' in row ? { forkedFrom: home, forkedAt: new Date().toISOString() } : {}),
      });
      if (status !== 'provisioning') await host.admin.activateScope(staff, t, s);
      if (status === 'suspended') await host.admin.suspendScope(staff, t, s);
      if (status === 'archived') await host.admin.archiveScope(staff, t, s);
      const before = await host.admin.getScopeRecord(staff, t, s);
      expect(before?.status).toBe(status);

      const res = await create(t, home, s);
      expect(res.status, await res.clone().text()).toBe(409);
      expect(await res.json()).toMatchObject({ reason: 'scope_id_used' });
      expect(called).not.toContain(s);
      expect(await host.admin.getScopeRecord(staff, t, s)).toEqual(before);
    },
  );

  it('finishes a site whose first pass stopped before it was active', async () => {
    const { t, home } = await team();
    const s = newScope();
    await host.provisionScope(staff, { tenantId: t, scopeId: s, slug: `s-${s.toLowerCase()}`, vertical: 'demo-vert' });
    const res = await doors[1]!.create(t, home, s);
    expect(res.status, await res.clone().text()).toBe(201);
    expect(await res.json()).toMatchObject({ id: s, status: 'active' });
  });

  it('refuses a site under the id of the scope it is made beside', async () => {
    const { t, home } = await team();
    const { slug } = (await host.admin.getScopeRecord(staff, t, home))!;
    const res = await call(`/tenants/${t}/scopes`, 'POST', { scopeId: home, parentScopeId: home, owner: ulid(), slug, name: 'Site' });
    expect(res.status).toBe(409);
    expect(called).not.toContain(home);
  });
});
