/**
 * K-69's meter reading (owner decision 2026-12-21): a tenant's due-work object (`src/tenant-due-work-do.ts`)
 * adds its `meter` row on its first alarm of a UTC day and runs it before any other row; the run that
 * ends it marks the day read, so later alarms of the day add nothing. The object here
 * (`test/worker.ts`, `TenantDueMeterWorkDO`) opts in with `meterOnWake`, and its run fails for a tenant
 * whose id starts with `FAIL`. An object without `meterOnWake` adds nothing, which every other suite's
 * objects (owning every kind) already hold.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { tenantDueWorkName, type TenantDueWorkDo } from '../src/tenant-due-work-do.js';

const H = 60 * 60_000;
const stubOf = (tenant: string) => env.TENANT_DUE_METER_WORK.get(env.TENANT_DUE_METER_WORK.idFromName(tenantDueWorkName(tenant)));
const today = () => new Date().toISOString().slice(0, 10);
const stateOf = (tenant: string) =>
  runInDurableObject(stubOf(tenant), async (_i, state) => ({
    rows: [...(await state.storage.list({ prefix: 'row:' })).keys()],
    metered: (await state.storage.get<string>('metered')) ?? null,
  }));
/** An alarm due now: a row the run keeps for an hour, so the object stays armed. */
const wake = async (tenant: string) => {
  await (stubOf(tenant) as unknown as TenantDueWorkDo).ensure(tenant, [{ kind: 'tenant', unit: 'later', dueAt: Date.now() - 1 }]);
  return runDurableObjectAlarm(stubOf(tenant));
};

describe('the meter reading on a tenant object’s first wake of a day (K-69)', () => {
  it('reads once a day: the first alarm adds and runs the row, a later one of the day adds none', async () => {
    const t = ulid();
    expect(await wake(t)).toBe(true);
    expect(await stateOf(t)).toEqual({ rows: ['row:tenant:later'], metered: today() });
    expect(await wake(t)).toBe(true);
    expect(await stateOf(t)).toEqual({ rows: ['row:tenant:later'], metered: today() });

    // A day read before is not today: the next alarm reads again.
    await runInDurableObject(stubOf(t), (_i, state) => state.storage.put('metered', '2000-01-01'));
    await wake(t);
    expect((await stateOf(t)).metered).toBe(today());
  });

  it('keeps a failed reading as a row on its back-off and marks no day read', async () => {
    const t = `FAIL${ulid()}`;
    await wake(t);
    const after = await stateOf(t);
    expect(after).toEqual({ rows: [`row:meter:${t}`, 'row:tenant:later'], metered: null });
    const row = await runInDurableObject(stubOf(t), (_i, state) => state.storage.get<{ attempts: number; nextAt: number }>(`row:meter:${t}`));
    expect(row?.attempts).toBe(1);
    expect(row!.nextAt).toBeGreaterThan(Date.now() + 30_000);
    expect(row!.nextAt).toBeLessThan(Date.now() + H);
  });
});
