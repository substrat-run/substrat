import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { registryStub, tenantDirectoryStub, TenantDirectoryDO } from '../src/directory-objects.js';
import type { ControlPlaneDO } from '../src/control-plane-do.js';

/**
 * D-101 under K-68: an app's model budget is the tenant's own row. The directory writes it and its
 * dual-write copies it to the tenant's object alone; a tenant object built before the table gains
 * it when new code constructs it over that storage, as a deploy does.
 */
const NOW = '2026-12-12T12:00:00.000Z';
const mirrorDirectory = () => env.MIRROR_CONTROL_PLANE.get(env.MIRROR_CONTROL_PLANE.idFromName(`budget-${ulid()}`));
const tenantObject = (tenantId: string) => tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
const rowsOf = (stub: DurableObjectStub, sql: string, ...params: unknown[]) =>
  runInDurableObject(stub, (_i, state) => state.storage.sql.exec(sql, ...params).toArray() as Record<string, unknown>[]);

describe('an app’s model budget in the split directory (D-101, K-68)', () => {
  it('is copied to the tenant’s object and never to the registry', async () => {
    const directory = mirrorDirectory();
    const t = ulid();
    await directory.createTenant(t, `b-${t.toLowerCase()}`, 'Budget', NOW);
    await runInDurableObject(directory, (instance) => {
      const audit = { id: ulid(), actor: 'staff:ops', action: 'setModelBudget', tenantId: t, scopeId: null, vertical: 'todo', before: null, after: null, at: NOW };
      (instance as ControlPlaneDO).setModelBudgetAndAudit(t, 'todo', { bytesPerDay: 9_000_000_000, until: '2026-12-14T12:00:00.000Z' }, 'staff:ops', NOW, audit);
    });
    await directory.settleDirectoryMirror();
    expect(await tenantObject(t).mirrorStatus()).toMatchObject({ parked: 0 });

    const budget = `SELECT app, raise_bytes, raise_until FROM app_model_budgets WHERE tenant_id = ?`;
    expect(await rowsOf(tenantObject(t), budget, t)).toEqual([{ app: 'todo', raise_bytes: 9_000_000_000, raise_until: '2026-12-14T12:00:00.000Z' }]);
    expect(await rowsOf(registryStub(env.DIRECTORY_REGISTRY), `SELECT name FROM sqlite_master WHERE name = 'app_model_budgets'`)).toEqual([]);
  });

  it('carries a raise cleared on read, and a row deleted by a clear, to the tenant’s object', async () => {
    const directory = mirrorDirectory();
    const t = ulid();
    await directory.createTenant(t, `b-${t.toLowerCase()}`, 'Budget', NOW);
    const audit = { id: ulid(), actor: 'staff:ops', action: 'setModelBudget', tenantId: t, scopeId: null, vertical: 'todo', before: null, after: null, at: NOW };
    await runInDurableObject(directory, (instance) => {
      const cp = instance as ControlPlaneDO;
      cp.setModelBudgetAndAudit(t, 'todo', { bytesPerDay: 2_000, until: null }, 'staff:ops', NOW, audit);
      cp.setModelBudgetAndAudit(t, 'todo', { bytesPerDay: 9_000, until: '2026-12-13T12:00:00.000Z' }, 'staff:ops', NOW, { ...audit, id: ulid() });
    });
    const budget = `SELECT standing_bytes, raise_bytes, raise_until FROM app_model_budgets WHERE tenant_id = ?`;
    await directory.settleDirectoryMirror();
    expect(await rowsOf(tenantObject(t), budget, t)).toEqual([{ standing_bytes: 2_000, raise_bytes: 9_000, raise_until: '2026-12-13T12:00:00.000Z' }]);
    // Read after the raise's end: the directory clears it, and the clear is mirrored like any write.
    expect(await runInDurableObject(directory, (instance) => (instance as ControlPlaneDO).modelBudgetOf(t, 'todo', '2026-12-14T00:00:00.000Z')))
      .toEqual({ bytesPerDay: 2_000, standing: 2_000, raise: null });
    await directory.settleDirectoryMirror();
    expect(await rowsOf(tenantObject(t), budget, t)).toEqual([{ standing_bytes: 2_000, raise_bytes: null, raise_until: null }]);
    // Clearing the standing figure deletes the row, there too.
    await runInDurableObject(directory, (instance) => {
      (instance as ControlPlaneDO).setModelBudgetAndAudit(t, 'todo', { bytesPerDay: null, until: null }, 'staff:ops', '2026-12-14T00:00:00.000Z', { ...audit, id: ulid() });
    });
    await directory.settleDirectoryMirror();
    expect(await rowsOf(tenantObject(t), budget, t)).toEqual([]);
    expect(await tenantObject(t).mirrorStatus()).toMatchObject({ parked: 0 });
  });

  it('is a table a tenant object built before it gains when it is constructed again', async () => {
    const seen = await runInDurableObject(tenantObject(ulid()), (_instance, state) => {
      const has = () => state.storage.sql.exec(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'app_model_budgets'`).one().n;
      state.storage.sql.exec('DROP TABLE app_model_budgets');
      const before = has();
      new TenantDirectoryDO(state, env);
      return { before, after: has() };
    });
    expect(seen).toEqual({ before: 0, after: 1 });
  });
});
