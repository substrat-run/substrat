import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantDueWorkName, type TenantDueItem } from '@substrat-run/adapter-cloudflare';
import { ulid } from '@substrat-run/kernel';
import { TenantDueWorkDO } from '../src/worker.js';

const ownerOf = (tenant: string) => {
  const ns = Reflect.get(env, 'TENANT_DUE_WORK') as DurableObjectNamespace;
  return ns.get(ns.idFromName(tenantDueWorkName(tenant)));
};

describe('the staff read of a tenant due-work object', () => {
  it('reports rows by kind with their times and the stored alarm, and moves, sets and deletes nothing, also when the alarm lies in the past', async () => {
    const tenant = ulid();
    const old = Date.now() - 3 * 60 * 60_000;
    const later = Date.now() + 60 * 60_000;
    const items: TenantDueItem[] = [
      { kind: 'tenant', unit: tenant, dueAt: old },
      { kind: 'studio', unit: tenant, dueAt: later },
    ];
    await runInDurableObject(ownerOf(tenant), async (_instance, state) => {
      const owner = new TenantDueWorkDO(state, { ...env } as never);
      expect(await owner.state()).toMatchObject({ rows: 0, pastDue: 0, oldestDueAt: null, byKind: {}, alarmAt: null });
      await owner.ensure(tenant, items);
      // Disarmed in the same turn so the runtime cannot fire it; a stored alarm in the past is the case under test.
      const past = Date.now() - 10 * 60_000;
      await state.storage.setAlarm(past);
      // The runtime keeps what it was given or the present, whichever it does; the read must hand back that same value.
      const stored = await state.storage.getAlarm();
      expect(stored).not.toBeNull();
      expect(stored!).toBeLessThanOrEqual(Date.now());
      const rowsBefore = [...(await state.storage.list({ prefix: 'row:' })).entries()];
      try {
        const read = await owner.state();
        expect(read.rows).toBe(2);
        expect(read.pastDue).toBe(1);
        expect(read.oldestDueAt).toBe(old);
        expect(read.byKind.tenant).toEqual({ rows: 1, pastDue: 1, oldestDueAt: old });
        expect(read.byKind.studio).toEqual({ rows: 1, pastDue: 0, oldestDueAt: later });
        expect(read.alarmAt).toBe(stored);
        expect(await state.storage.getAlarm()).toBe(stored);
        expect([...(await state.storage.list({ prefix: 'row:' })).entries()]).toEqual(rowsBefore);
        // Nothing but counts and times: no unit, no tenant.
        expect(JSON.stringify(read)).not.toContain(tenant);
      } finally {
        await state.storage.deleteAlarm();
      }
    });
  });

  it('reads an object with no alarm as null, not as a time', async () => {
    const tenant = ulid();
    await runInDurableObject(ownerOf(tenant), async (_instance, state) => {
      const owner = new TenantDueWorkDO(state, { ...env } as never);
      await owner.ensure(tenant, [{ kind: 'tenant', unit: tenant, dueAt: Date.now() + 60 * 60_000 }]);
      await state.storage.deleteAlarm();
      expect((await owner.state()).alarmAt).toBeNull();
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });
});
