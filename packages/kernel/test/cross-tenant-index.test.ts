import { beforeEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import {
  applyCrossTenantIndexProjection,
  lookupCrossTenantIndexHostname,
  readCrossTenantIndex,
  type CrossTenantIndexDb,
  type CrossTenantIndexProjection,
  type CrossTenantIndexStatement,
} from '../src/cross-tenant-index.js';

/**
 * K-68's cross-tenant index over a real SQLite database (D1 is SQLite), behind the slice of D1's API
 * the index uses: `batch()` runs its statements as one transaction, as D1's does.
 */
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

const T1 = '01JTENANT00000000000000001';
const T2 = '01JTENANT00000000000000002';
const tenant = { slug: 'acme', name: 'Acme Repairs', status: 'active', jurisdiction: 'eu', createdAt: '2026-12-01T00:00:00.000Z', provisionedByTenant: null, scopeCount: 3 };
const projection = (over: Partial<CrossTenantIndexProjection>): CrossTenantIndexProjection => ({
  tenantId: T1,
  version: 1,
  asOf: '2026-12-10T10:00:00.000Z',
  tenant,
  hostnames: [{ hostname: 'Acme.example', scopeId: 'S1', surface: 'app', status: 'active' }],
  ...over,
});

let db: CrossTenantIndexDb;
beforeEach(() => {
  db = d1Over(new DatabaseSync(':memory:'));
});
const page = (q: Partial<Parameters<typeof readCrossTenantIndex>[1]> = {}) => readCrossTenantIndex(db, { limit: 50, ...q });

describe('the cross-tenant index (K-68)', () => {
  it('takes a newer snapshot whole and ignores an older or repeated one, whatever order they land in', async () => {
    const v2 = projection({ version: 2, asOf: '2026-12-10T10:05:00.000Z', tenant: { ...tenant, status: 'suspended' }, hostnames: [{ hostname: 'shop.acme.example', scopeId: 'S2', surface: 'app', status: 'active' }] });
    await applyCrossTenantIndexProjection(db, v2);
    // The older snapshot lands late: neither its row nor its hostname comes back.
    await applyCrossTenantIndexProjection(db, projection({}));
    await applyCrossTenantIndexProjection(db, v2);
    expect(await page({ status: 'suspended' })).toEqual({
      tenants: [{ tenantId: T1, slug: 'acme', name: 'Acme Repairs', status: 'suspended', jurisdiction: 'eu', createdAt: tenant.createdAt, provisionedByTenant: null, scopeCount: 3, hostnameCount: 1, asOf: '2026-12-10T10:05:00.000Z' }],
      asOf: '2026-12-10T10:05:00.000Z',
      consistency: 'eventual',
      nextCursor: null,
    });
    expect(await lookupCrossTenantIndexHostname(db, 'acme.example')).toBeNull();
    expect(await lookupCrossTenantIndexHostname(db, 'SHOP.acme.example')).toMatchObject({ tenantId: T1, scopeId: 'S2' });
  });

  it('keeps a gone tenant as a tombstone an older snapshot cannot bring back', async () => {
    await applyCrossTenantIndexProjection(db, projection({}));
    await applyCrossTenantIndexProjection(db, projection({ version: 3, tenant: null, hostnames: [] }));
    await applyCrossTenantIndexProjection(db, projection({ version: 2 }));
    expect((await page()).tenants).toEqual([]);
    expect((await page({ status: 'deleted' })).tenants).toEqual([expect.objectContaining({ tenantId: T1, slug: 'acme', status: 'deleted', hostnameCount: 0 })]);
    expect(await lookupCrossTenantIndexHostname(db, 'acme.example')).toBeNull();
  });

  it('gives a hostname that moved between tenants to the later reading, not the higher version', async () => {
    await applyCrossTenantIndexProjection(db, projection({ version: 9 }));
    await applyCrossTenantIndexProjection(db, projection({ tenantId: T2, version: 1, asOf: '2026-12-10T11:00:00.000Z', tenant: { ...tenant, slug: 'beta' }, hostnames: [{ hostname: 'acme.example', scopeId: 'B1', surface: 'app', status: 'active' }] }));
    // T1's snapshot from before the move, sent again: it does not take the hostname back.
    await applyCrossTenantIndexProjection(db, projection({ version: 9 }));
    expect(await lookupCrossTenantIndexHostname(db, 'acme.example')).toMatchObject({ tenantId: T2, scopeId: 'B1', asOf: '2026-12-10T11:00:00.000Z' });
  });

  it('searches by slug prefix or part of the name, pages by tenant id, and dates the page by its oldest row', async () => {
    await applyCrossTenantIndexProjection(db, projection({}));
    await applyCrossTenantIndexProjection(db, projection({ tenantId: T2, asOf: '2026-12-10T09:00:00.000Z', tenant: { ...tenant, slug: 'beta', name: 'Beta Holdings' }, hostnames: [] }));
    expect((await page({ search: 'ac' })).tenants.map((t) => t.slug)).toEqual(['acme']);
    expect((await page({ search: 'HOLDINGS' })).tenants.map((t) => t.slug)).toEqual(['beta']);
    const first = await page({ limit: 1 });
    expect(first).toMatchObject({ tenants: [{ tenantId: T1 }], asOf: '2026-12-10T10:00:00.000Z', nextCursor: T1 });
    expect(await page({ limit: 1, after: first.nextCursor! })).toMatchObject({ tenants: [{ tenantId: T2 }], asOf: '2026-12-10T09:00:00.000Z', nextCursor: null });
  });

  it('refuses a snapshot it cannot take whole', async () => {
    await expect(applyCrossTenantIndexProjection(db, projection({ version: 0 }))).rejects.toThrow(/positive integer/);
    await expect(applyCrossTenantIndexProjection(db, projection({ tenant: null }))).rejects.toThrow(/binds no hostname/);
    await expect(readCrossTenantIndex(db, { limit: 0 })).rejects.toThrow(/a page is/);
  });
});
