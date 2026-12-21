import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  applyRegistryTenantSummaryIn,
  listRegistryTenantsIn,
  REGISTRY_TENANTS_COLUMNS,
  REGISTRY_TENANTS_DDL,
  type RegistryTenant,
  type RegistryTenantSummary,
} from '../src/directory-registry-tenants.js';
import type { SwitchSql } from '../src/system-switch.js';

/** K-68: the staff team list the registry holds, written whole by each tenant object's summary. */
function registry(): SwitchSql {
  const db = new DatabaseSync(':memory:');
  for (const stmt of REGISTRY_TENANTS_DDL) db.exec(stmt);
  return {
    all: (sql, ...params) => db.prepare(sql).all(...params) as Record<string, unknown>[],
    run: (sql, ...params) => void db.prepare(sql).run(...params),
  };
}

const tenant = (over: Partial<RegistryTenant> = {}): RegistryTenant => ({
  slug: 'acme', name: 'Acme', status: 'active', jurisdiction: 'global', createdAt: '2026-12-01T00:00:00.000Z',
  provisionedByTenant: null, scopeCount: 2, hostnameCount: 1, ...over,
});
const summary = (tenantId: string, version: number, t: RegistryTenant | null, asOf = `2026-12-10T10:00:0${version}.000Z`): RegistryTenantSummary => ({ tenantId, version, asOf, tenant: t });

describe('the registry tenant list (K-68)', () => {
  it('takes a newer summary whole, ignores an older or repeated one, and keeps a removal as a tombstone', () => {
    const sql = registry();
    expect(applyRegistryTenantSummaryIn(sql, summary('T1', 2, tenant({ name: 'Acme Two' })))).toEqual({ applied: true });
    expect(applyRegistryTenantSummaryIn(sql, summary('T1', 1, tenant({ name: 'Acme One' })))).toEqual({ applied: false });
    expect(applyRegistryTenantSummaryIn(sql, summary('T1', 2, tenant({ name: 'Acme Again' })))).toEqual({ applied: false });
    expect(listRegistryTenantsIn(sql, { limit: 10 }).tenants).toEqual([expect.objectContaining({ tenantId: 'T1', name: 'Acme Two', scopeCount: 2 })]);

    expect(applyRegistryTenantSummaryIn(sql, summary('T1', 3, null))).toEqual({ applied: true });
    expect(applyRegistryTenantSummaryIn(sql, summary('T1', 2, tenant()))).toEqual({ applied: false });
    expect(listRegistryTenantsIn(sql, { limit: 10 }).tenants).toEqual([]);
    expect(listRegistryTenantsIn(sql, { status: 'deleted', limit: 10 }).tenants).toEqual([
      expect.objectContaining({ tenantId: 'T1', name: 'Acme Two', status: 'deleted', scopeCount: 0 }),
    ]);
    // A removal that arrives before any summary of its tenant still holds its version: the delayed
    // summary it overtook does not bring the tenant back.
    expect(applyRegistryTenantSummaryIn(sql, summary('T9', 3, null))).toEqual({ applied: true });
    expect(applyRegistryTenantSummaryIn(sql, summary('T9', 2, tenant({ slug: 'late' })))).toEqual({ applied: false });
    expect(listRegistryTenantsIn(sql, { limit: 10 }).tenants).toEqual([]);
  });

  it('searches by slug prefix or name, narrows, pages, and says when the page was true', () => {
    const sql = registry();
    applyRegistryTenantSummaryIn(sql, summary('T1', 1, tenant({ slug: 'acme', name: 'École Acme' }), '2026-12-10T10:00:00.000Z'));
    applyRegistryTenantSummaryIn(sql, summary('T2', 1, tenant({ slug: 'beta', name: 'Beta Holdings', provisionedByTenant: 'T1' }), '2026-12-10T10:30:00+02:00'));
    applyRegistryTenantSummaryIn(sql, summary('T3', 1, tenant({ slug: 'gamma', name: 'Gamma', status: 'suspended' }), '2026-12-10T11:00:00.000Z'));

    expect(listRegistryTenantsIn(sql, { search: 'AC', limit: 10 }).tenants.map((t) => t.tenantId)).toEqual(['T1']);
    expect(listRegistryTenantsIn(sql, { search: 'holdings', limit: 10 }).tenants.map((t) => t.tenantId)).toEqual(['T2']);
    // Case folded past ASCII, the same way on both sides: SQLite's `lower` would miss it.
    expect(listRegistryTenantsIn(sql, { search: 'ÉCOLE', limit: 10 }).tenants.map((t) => t.tenantId)).toEqual(['T1']);
    expect(listRegistryTenantsIn(sql, { provisionedByTenant: 'T1', limit: 10 }).tenants.map((t) => t.tenantId)).toEqual(['T2']);
    expect(listRegistryTenantsIn(sql, { status: 'suspended', limit: 10 }).tenants.map((t) => t.tenantId)).toEqual(['T3']);

    const first = listRegistryTenantsIn(sql, { limit: 2 });
    // The oldest row's time, by instant: T2 was sent as 10:30+02:00, which is before T1's 10:00Z.
    expect(first).toMatchObject({ asOf: '2026-12-10T08:30:00.000Z', consistency: 'eventual', nextCursor: 'T2' });
    expect(listRegistryTenantsIn(sql, { after: first.nextCursor!, limit: 2 })).toMatchObject({ tenants: [{ tenantId: 'T3' }], nextCursor: null });
  });

  it('carries when a tenant entered deleting, takes the column on a registry built before it, and reads an older sender’s as null (K-68 3f, B3)', () => {
    const db = new DatabaseSync(':memory:');
    // The table as it was first built, without `deleting_at`.
    db.exec(REGISTRY_TENANTS_DDL[0]!.replace(/,\s*deleting_at\s+TEXT/, ''));
    for (const [table, column] of REGISTRY_TENANTS_COLUMNS) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column}`);
    const sql: SwitchSql = {
      all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, ...p) => void db.prepare(q).run(...p),
    };
    applyRegistryTenantSummaryIn(sql, summary('T1', 1, tenant({ status: 'deleting', deletingAt: '2026-12-09T00:00:00.000Z' })));
    applyRegistryTenantSummaryIn(sql, summary('T2', 1, tenant({ slug: 'older' })));
    expect(listRegistryTenantsIn(sql, { limit: 10 }).tenants.map((t) => [t.tenantId, t.deletingAt])).toEqual([['T1', '2026-12-09T00:00:00.000Z'], ['T2', null]]);
    // A removal clears it with the rest of the row's live fields.
    applyRegistryTenantSummaryIn(sql, summary('T1', 2, null));
    expect(listRegistryTenantsIn(sql, { status: 'deleted', limit: 10 }).tenants[0]).toMatchObject({ tenantId: 'T1', deletingAt: null });
  });

  it('refuses a malformed summary or page', () => {
    const sql = registry();
    expect(() => applyRegistryTenantSummaryIn(sql, summary('T1', 0, tenant()))).toThrow(/positive integer/);
    expect(() => applyRegistryTenantSummaryIn(sql, { ...summary('T1', 1, tenant()), asOf: 'yesterday' })).toThrow(/asOf is a time/);
    expect(() => listRegistryTenantsIn(sql, { limit: 201 })).toThrow(/1 to 200/);
  });
});
