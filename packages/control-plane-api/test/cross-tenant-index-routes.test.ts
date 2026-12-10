import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { applyCrossTenantIndexProjection, ulid, type CrossTenantIndexDb, type CrossTenantIndexStatement } from '@substrat-run/kernel';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';

/** K-68's cross-tenant index read by staff, over a real SQLite database behind the slice of D1 it uses. */
function d1Over(db: DatabaseSync): CrossTenantIndexDb {
  const statement = (sql: string, values: unknown[] = []): CrossTenantIndexStatement & { exec(): unknown } => ({
    bind: (...v: unknown[]) => statement(sql, v),
    all: async <T>() => ({ results: db.prepare(sql).all(...(values as never[])) as T[] }),
    run: async () => db.prepare(sql).run(...(values as never[])),
    exec: () => db.prepare(sql).run(...(values as never[])),
  });
  return {
    prepare: (sql) => statement(sql),
    batch: async (statements) => {
      db.exec('BEGIN');
      try {
        const out = statements.map((s) => (s as ReturnType<typeof statement>).exec());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

const secret = 'cross-tenant-index-secret';
const staff = { [DEV_ACTOR_HEADER]: platformActorId.parse(ulid()) };
const A = tenantId.parse(ulid());
let dir: string;
let host: SqliteScopeHost;
const index = d1Over(new DatabaseSync(':memory:'));
const apiWith = (crossTenantIndex?: CrossTenantIndexDb) =>
  createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, platformActorId.parse(ulid())), ...(crossTenantIndex ? { crossTenantIndex } : {}) });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-cross-tenant-index-'));
  host = new SqliteScopeHost({ dir });
  await applyCrossTenantIndexProjection(index, {
    tenantId: A,
    version: 1,
    asOf: '2026-12-10T10:00:00.000Z',
    tenant: { slug: 'acme', name: 'Acme', status: 'active', jurisdiction: 'eu', createdAt: '2026-12-01T00:00:00.000Z', provisionedByTenant: null, scopeCount: 2 },
    hostnames: [{ hostname: 'acme.example', scopeId: 'S1', surface: 'app', status: 'active' }],
  });
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('/cross-tenant-index (K-68)', () => {
  it('lists and finds what the tenant objects projected, dated, for staff only', async () => {
    const api = apiWith(index);
    const page = await api.request('/cross-tenant-index/tenants?q=ac', { headers: staff });
    expect(page.status, await page.clone().text()).toBe(200);
    expect(await page.json()).toMatchObject({ tenants: [{ tenantId: A, slug: 'acme', scopeCount: 2, hostnameCount: 1 }], asOf: '2026-12-10T10:00:00.000Z', consistency: 'eventual', nextCursor: null });
    expect(await (await api.request('/cross-tenant-index/hostnames/acme.example', { headers: staff })).json()).toMatchObject({ tenantId: A, scopeId: 'S1' });
    expect((await api.request('/cross-tenant-index/hostnames/nobody.example', { headers: staff })).status).toBe(404);
    const asTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: A }) };
    expect((await api.request('/cross-tenant-index/tenants', { headers: asTenant })).status).toBe(403);
  });

  it('answers 501 where no index is bound', async () => {
    expect((await apiWith().request('/cross-tenant-index/tenants', { headers: staff })).status).toBe(501);
  });
});
