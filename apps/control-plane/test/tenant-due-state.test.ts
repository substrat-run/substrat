import { SELF, env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantDueWorkName, type TenantDueItem } from '@substrat-run/adapter-cloudflare';
import { DEV_ACTOR_HEADER } from '@substrat-run/control-plane-api';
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

  it('answers through the real worker and the real stub, leaves the stored alarm and rows as they were, and keeps its gate', async () => {
    const tenant = ulid();
    const staff = { [DEV_ACTOR_HEADER]: ulid() };
    const url = `https://cp.test/api/tenant-due/evidence?tenant=${tenant}&directory=1`;
    const stored = () =>
      runInDurableObject(ownerOf(tenant), async (_i, state) => ({
        alarm: await state.storage.getAlarm(),
        rows: [...(await state.storage.list({ prefix: 'row:' })).entries()],
      }));
    await runInDurableObject(ownerOf(tenant), async (_instance, state) => {
      // A row past its time under a future alarm: a run in progress or a back-off, which the read says as it is.
      await new TenantDueWorkDO(state, { ...env } as never).ensure(tenant, [{ kind: 'tenant', unit: tenant, dueAt: Date.now() - 60_000 }]);
      await state.storage.setAlarm(Date.now() + 60 * 60_000);
    });
    try {
      const before = await stored();
      expect(before.alarm).not.toBeNull();
      const res = await SELF.fetch(url, { headers: staff });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        objects: { tenantId: string; read: string; rows: number; pastDue: number; alarmAt: number | null }[];
        directory: { read: string; alarmAt: number | null; kinds: Record<string, unknown> };
      };
      expect(body.objects).toHaveLength(1);
      expect(body.objects[0]).toMatchObject({ tenantId: tenant, read: 'read', rows: 1, pastDue: 1, alarmAt: before.alarm });
      expect(body.directory.read).toBe('read');
      expect(Object.keys(body.directory.kinds)).toContain('route-read-model');
      expect(await stored()).toEqual(before);

      expect((await SELF.fetch(url)).status).toBe(401);
      expect((await SELF.fetch(url.replace(tenant, tenant.toLowerCase()), { headers: staff })).status).toBe(400);
    } finally {
      await runInDurableObject(ownerOf(tenant), (_i, state) => state.storage.deleteAlarm());
    }
  });
});
