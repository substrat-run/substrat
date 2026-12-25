import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { applyRegistryTenantSummaryIn, listRegistryTenantsIn, REGISTRY_TENANTS_DDL, ulid, type HostAdmin, type SwitchSql } from '@substrat-run/kernel';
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

  it('serves the staff team list (`GET /tenants`) from the registry when switched, dated, and from the copy otherwise (K-68 3f, B3)', async () => {
    const B = tenantId.parse(ulid());
    applyRegistryTenantSummaryIn(sql, {
      tenantId: B, version: 1, asOf: '2026-12-10T09:00:00.000Z',
      tenant: {
        slug: 'bravo', name: 'Bravo', status: 'deleting', jurisdiction: 'global', createdAt: '2026-12-02T00:00:00.000Z',
        provisionedByTenant: null, scopeCount: 0, hostnameCount: 0, deletingAt: '2026-12-09T00:00:00.000Z',
      },
    });
    const copy = { id: tenantId.parse(ulid()), slug: `copy-${ulid().toLowerCase()}`, name: 'Copy' };
    await host.admin.createTenant(actor, copy);

    const switched = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, platformActorId.parse(ulid())),
      directoryRegistry: registry, fleetListsFrom: 'registry',
    });
    const first = await switched.request('/tenants?limit=1', { headers: staff });
    expect(first.status, await first.clone().text()).toBe(200);
    const one = (await first.json()) as { entries: { id: string }[]; nextCursor: string };
    expect(one).toMatchObject({ entries: [{ id: [A, B].sort()[0] }], consistency: 'eventual' });
    const rest = await (await switched.request(`/tenants?limit=5&cursor=${one.nextCursor}`, { headers: staff })).json();
    expect(rest).toMatchObject({ entries: [{ id: [A, B].sort()[1] }], nextCursor: null });
    const all = (await (await switched.request('/tenants?limit=5', { headers: staff })).json()) as { entries: unknown[]; asOf: string };
    expect(all.asOf).toBe('2026-12-10T09:00:00.000Z');
    expect(all.entries).toContainEqual({ id: B, slug: 'bravo', name: 'Bravo', status: 'deleting', createdAt: '2026-12-02T00:00:00.000Z', deletingAt: '2026-12-09T00:00:00.000Z', provisionedByTenant: null });

    // A descending page, which the registry's keyset does not serve, and the default, read the copy.
    for (const api of [switched, apiWith(registry)]) {
      const path = api === switched ? '/tenants?order=desc' : '/tenants';
      const body = (await (await api.request(path, { headers: staff })).json()) as { entries: { id: string }[]; asOf?: string };
      expect(body.entries.map((t) => t.id)).toEqual([copy.id]);
      expect(body.asOf).toBeUndefined();
    }
  });

  it('serves the fleet’s scopes (`GET /scopes`, no tenant, no app) from the host’s install-index read when switched, and the copy otherwise (K-68 3f, B3)', async () => {
    const asked: unknown[] = [];
    const fleet: NonNullable<HostAdmin['listFleetScopes']> = async (_actor, filter) => {
      asked.push(filter);
      return filter.cursor === 'none' ? null : { entries: [], nextCursor: 'S9', asOf: '2026-12-21T10:00:00.000Z', consistency: 'eventual', apps: 3 };
    };
    const admin = new Proxy(host.admin, { get: (t, k) => (k === 'listFleetScopes' ? fleet : Reflect.get(t, k)) });
    const withFleet = new Proxy(host, { get: (t, k) => (k === 'admin' ? admin : Reflect.get(t, k)) });
    const api = (fleetListsFrom?: 'registry') => createControlPlaneApi({
      host: withFleet, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, platformActorId.parse(ulid())),
      ...(fleetListsFrom ? { fleetListsFrom } : {}),
    });

    const read = await api('registry').request('/scopes?limit=7&status=active&order=desc', { headers: staff });
    expect(read.status, await read.clone().text()).toBe(200);
    expect(await read.json()).toEqual({ entries: [], nextCursor: 'S9', asOf: '2026-12-21T10:00:00.000Z', consistency: 'eventual' });
    expect(asked).toEqual([{ limit: 7, status: ['active'], order: 'desc' }]);

    // A tenant or an app named, the switch off, or the host not reading the indexes: the copy, undated.
    for (const [which, path] of [['registry', `/scopes?tenantId=${A}`], ['registry', '/scopes?vertical=board'], [undefined, '/scopes'], ['registry', '/scopes?cursor=none']] as const) {
      const res = await api(which).request(path, { headers: staff });
      expect(res.status, await res.clone().text()).toBe(200);
      const body = (await res.json()) as { entries: unknown[]; nextCursor: unknown; asOf?: string };
      expect(body).toMatchObject({ entries: expect.any(Array) });
      expect(body).toHaveProperty('nextCursor');
      expect(body.asOf).toBeUndefined();
    }
    expect(asked).toHaveLength(2);
  });

  it('serves the fleet’s connections (`GET /connections/health`, no tenant) from the lake under `DIRECTORY_CONNECTION_LIST=lake`, dated, and the copy otherwise (K-68 3f, B3)', async () => {
    const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    const [c1, c2, c3, c4] = [ulid(), ulid(), ulid(), ulid()].sort();
    const T = tenantId.parse(ulid());
    const conn = (id: string, over: Record<string, unknown> = {}) => ({
      id, tenant_id: T, vertical: 'crm', provider: 'scrive', status: 'active', last_ok_at: ago(2), last_error_at: null,
      expires_at: null, created_at: ago(100), revoked_at: null, owner_scope_id: null, ...over,
    });
    const version = (row: Record<string, unknown>, capturedAt: number, dataset = 'connections') => ({
      seq: null, dataset, row_key: row.id, tenant_id: T, scope_id: null, at: capturedAt, kind: row.deleted ? 'delete' : 'upsert', actor: null, captured_at: capturedAt, row,
    });
    const newest = Date.parse('2026-12-21T10:00:00.000Z');
    const rows = [
      // The older version of c1 says it last worked 200 hours ago; the newer wins.
      version(conn(c1!, { last_ok_at: ago(200) }), newest - 60_000),
      version(conn(c1!), newest - 30_000),
      version(conn(c2!, { status: 'revoked', revoked_at: ago(1) }), newest - 30_000),
      version(conn(c3!), newest - 90_000),
      version({ id: c3, tenant_id: T, deleted: true }, newest),
      version(conn(c4!, { provider: 'fortnox', last_error_at: ago(1), expires_at: new Date(Date.now() + 86_400_000).toISOString() }), newest - 10_000),
    ];
    const asked: string[] = [];
    let answer: Record<string, unknown>[] | Error = rows;
    const lakeQuery = { query: async (q: string) => (asked.push(q), answer instanceof Error ? Promise.reject(answer) : answer) };
    const api = (connectionListFrom?: 'lake') => createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, platformActorId.parse(ulid())),
      lakeQuery, ...(connectionListFrom ? { connectionListFrom } : {}),
    });
    const read = async (path: string, which: 'registry' | 'copy' = 'registry') => {
      const res = await api(which === 'registry' ? 'lake' : undefined).request(path, { headers: staff });
      expect(res.status, await res.clone().text()).toBe(200);
      return (await res.json()) as { entries: Record<string, unknown>[]; nextCursor: string | null; summary: Record<string, number>; asOf: string | null; consistency?: string };
    };

    const all = await read('/connections/health');
    expect(asked[0]).toMatch(/FROM kernel\.directory WHERE dataset = 'connections'\) AS latest WHERE version_rank = 1 ORDER BY row_key ASC LIMIT \d+$/);
    expect(all).toMatchObject({ asOf: '2026-12-21T10:00:00.000Z', consistency: 'eventual', nextCursor: null, summary: { total: 2, healthy: 1, erroring: 1, expiring: 1 } });
    expect(all.entries).toEqual([
      expect.objectContaining({ id: c1, tenantId: T, provider: 'scrive', health: 'healthy', label: null, lastError: null, externalAccountRef: null, expiryWarning: null }),
      expect.objectContaining({ id: c4, provider: 'fortnox', health: 'erroring', expiryWarning: 'soon' }),
    ]);
    expect((await read('/connections/health?provider=fortnox')).entries.map((e) => e.id)).toEqual([c4]);
    expect((await read('/connections/health?status=healthy')).entries.map((e) => e.id)).toEqual([c1]);
    const first = await read('/connections/health?limit=1');
    expect([first.entries.map((e) => e.id), first.nextCursor]).toEqual([[c1], c1]);
    expect((await read(`/connections/health?limit=1&cursor=${c1}`)).entries.map((e) => e.id)).toEqual([c4]);
    expect((await host.admin.accessLog(actor, { method: 'lakeDirectory' })).map((e) => JSON.parse(String(e.params)))).toContainEqual({ dataset: 'connections', provider: 'fortnox', limit: 20 });

    // A tenant named, the switch off, a lake that fails, or one answering another data set: the copy, undated.
    const before = asked.length;
    for (const [path, which] of [[`/connections/health?tenantId=${T}`, 'registry'], ['/connections/health', 'copy']] as const) {
      const body = await read(path, which);
      expect([body.consistency, typeof body.asOf, body.entries]).toEqual([undefined, 'string', []]);
    }
    expect(asked).toHaveLength(before);
    for (const wrong of [new Error('lake down'), [version(conn(c1!), newest, 'access_log')]]) {
      answer = wrong;
      expect((await read('/connections/health')).consistency).toBeUndefined();
    }
  });

  it('answers 501 where the host has no registry', async () => {
    expect((await apiWith().request('/directory-registry/tenants', { headers: staff })).status).toBe(501);
  });
});
