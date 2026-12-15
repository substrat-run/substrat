import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { applyRegistryTenantSummaryIn, listRegistryTenantsIn, REGISTRY_TENANTS_DDL, ulid, type SwitchSql } from '@substrat-run/kernel';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth, type DirectoryRegistryReads } from '../src/index.js';

/** K-68: the directory registry's two staff reads, over the kernel's list on a real SQLite database. */
const db = new DatabaseSync(':memory:');
for (const stmt of REGISTRY_TENANTS_DDL) db.exec(stmt);
const sql: SwitchSql = {
  all: (s, ...p) => db.prepare(s).all(...p) as Record<string, unknown>[],
  run: (s, ...p) => void db.prepare(s).run(...p),
};

const secret = 'directory-registry-secret';
const actor = platformActorId.parse(ulid());
const staff = { [DEV_ACTOR_HEADER]: actor };
const A = tenantId.parse(ulid());
const registry: DirectoryRegistryReads = {
  listTenants: async (q) => listRegistryTenantsIn(sql, q),
  hostnameClaim: async (h) =>
    h === 'acme.example' ? { hostname: h, tenantId: A, scopeId: 'S1', state: 'confirmed', claimedAt: '2026-12-10T10:00:00.000Z', confirmedAt: '2026-12-10T10:00:01.000Z' } : null,
};
let dir: string;
let host: SqliteScopeHost;
const apiWith = (directoryRegistry?: DirectoryRegistryReads) =>
  createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, platformActorId.parse(ulid())), ...(directoryRegistry ? { directoryRegistry } : {}) });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cp-directory-registry-'));
  host = new SqliteScopeHost({ dir });
  applyRegistryTenantSummaryIn(sql, {
    tenantId: A, version: 1, asOf: '2026-12-10T10:00:00.000Z',
    tenant: { slug: 'acme', name: 'Acme', status: 'active', jurisdiction: 'global', createdAt: '2026-12-01T00:00:00.000Z', provisionedByTenant: null, scopeCount: 2, hostnameCount: 1 },
  });
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('/directory-registry (K-68)', () => {
  it('lists the team summaries and finds a hostname claim, dated, for staff only, each read on the access log', async () => {
    const api = apiWith(registry);
    const page = await api.request('/directory-registry/tenants?q=ac&limit=10', { headers: staff });
    expect(page.status, await page.clone().text()).toBe(200);
    expect(await page.json()).toMatchObject({ tenants: [{ tenantId: A, slug: 'acme', scopeCount: 2, hostnameCount: 1 }], asOf: '2026-12-10T10:00:00.000Z', consistency: 'eventual', nextCursor: null });
    expect(await (await api.request('/directory-registry/hostnames/ACME.example', { headers: staff })).json()).toMatchObject({ tenantId: A, scopeId: 'S1' });
    expect((await api.request('/directory-registry/hostnames/nobody.example', { headers: staff })).status).toBe(404);

    // The log keeps a row's params as the JSON it was written as.
    expect((await host.admin.accessLog(actor, { method: 'listRegistryTenants' })).map((e) => [e.tenantId, JSON.parse(String(e.params)), e.resultCount])).toEqual([
      [null, { q: 'ac', limit: 10 }, 1],
    ]);
    expect((await host.admin.accessLog(actor, { method: 'readHostnameClaim' })).map((e) => [JSON.parse(String(e.params)), e.resultCount])).toEqual(
      expect.arrayContaining([[{ hostname: 'acme.example' }, 1], [{ hostname: 'nobody.example' }, 0]]),
    );

    const asTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: A }) };
    expect((await api.request('/directory-registry/tenants', { headers: asTenant })).status).toBe(403);
  });

  it('answers 501 where the host has no registry', async () => {
    expect((await apiWith().request('/directory-registry/tenants', { headers: staff })).status).toBe(501);
  });
});
