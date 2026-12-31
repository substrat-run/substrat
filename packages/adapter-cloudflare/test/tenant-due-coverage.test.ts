/**
 * K-69's safety net (#3540): the coverage reading (`src/tenant-due-coverage.ts`). It says, for each
 * tenant the pass's handoff check rescues, whether the tenant due index held it before the handoff,
 * which is the evidence the check's retirement waits on. Nothing here nudges or retires anything.
 *
 * Real due-work objects (`TENANT_DUE_INDEXED_WORK`, noting after the arm, the default order) over the
 * shared test index; each test reads back only its own tenants. Object state and index rows are
 * planted directly, which is how a lost alarm and a lost note are made without waiting for either.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import {
  readTenantDueIndexRows,
  tenantDueCoverage,
  TENANT_DUE_COVERAGE_NAMED,
  type TenantDueCoverageVerdict,
} from '../src/tenant-due-coverage.js';
import { TENANT_DUE_INDEX_NAME, type TenantDueIndexDo, type TenantDueIndexRow } from '../src/tenant-due-index-do.js';
import { tenantDueWorkName, type TenantDueCheck, type TenantDueWorkDo } from '../src/tenant-due-work-do.js';

const H = 60 * 60_000;
const ns = () => env.TENANT_DUE_INDEXED_WORK;
const objectOf = (tenant: string) => ns().get(ns().idFromName(tenantDueWorkName(tenant)));
const index = () => env.TENANT_DUE_INDEX_TEST.get(env.TENANT_DUE_INDEX_TEST.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo;

/** An object holding one `tenant` row due at `nextAt`, with the alarm given (null: lost). */
async function plant(tenant: string, nextAt: number, alarmAt: number | null) {
  await runInDurableObject(objectOf(tenant), async (_i, state) => {
    await state.storage.put('tenant', tenant);
    await state.storage.put('row:tenant:later', { kind: 'tenant', unit: 'later', dueAt: nextAt, nextAt, attempts: 0, generation: 1 });
    if (alarmAt === null) await state.storage.deleteAlarm();
    else await state.storage.setAlarm(alarmAt);
  });
}
const handOver = (tenant: string, dueAt: number): Promise<TenantDueCheck> =>
  (objectOf(tenant) as unknown as TenantDueWorkDo).ensure(tenant, [{ kind: 'tenant', unit: 'later', dueAt }]);

describe('the coverage reading (K-69 safety net)', () => {
  it("judges each tenant the handoff rescues by what the index held before it, and names the ones it did not cover", async () => {
    const now = Date.now();
    const t = Object.fromEntries(['onTime', 'covered', 'late', 'lowered', 'missed', 'cleared', 'failing', 'unheld'].map((k) => [k, ulid()])) as Record<string, string>;

    // On time: the object armed and noted itself; the handoff only finds it so.
    await handOver(t.onTime!, now + H);
    // Lost alarms, with the index holding: the row's own time, a later one (a note lost on an
    // earlier row), nothing (the first note lost), and a cleared row (a clear's note outran an arm's).
    await plant(t.covered!, now - 2 * H, null);
    await index().note(t.covered!, 1, now - 2 * H);
    await plant(t.late!, now - 2 * H, null);
    await index().note(t.late!, 1, now + H);
    // Not lost, but lowered: an unattempted row the index holds at its old, later deadline, whose
    // directory write's own handoff never landed. The handoff lowers it to two hours gone, so it is
    // due by then, and the index's later row would have the nudge name it only past its bound.
    await plant(t.lowered!, now + H, now + H);
    await index().note(t.lowered!, 1, now + H);
    await plant(t.missed!, now - 2 * H, null);
    await plant(t.cleared!, now - 2 * H, null);
    await index().note(t.cleared!, 1, null);
    // An alarm that stands but keeps failing: the row is past the hour, and the index has it.
    await plant(t.failing!, now - 3 * H, now + H);
    await index().note(t.failing!, 1, now - 3 * H);
    // Nothing held: the handoff starts the row, out of any index's reach.
    const tenants = Object.values(t);

    const before = await readTenantDueIndexRows(index(), tenants);
    expect(before.get(t.missed!)).toBeNull();
    expect(before.get(t.cleared!)).toMatchObject({ earliestAt: null, stamp: 1 });
    const coverage = tenantDueCoverage();
    const verdicts: Record<string, TenantDueCoverageVerdict> = {};
    for (const [name, tenant] of Object.entries(t)) {
      verdicts[name] = coverage.add(tenant, await handOver(tenant, name === 'onTime' ? now + H : now - 2 * H), before.get(tenant));
    }
    expect(verdicts).toEqual({
      onTime: 'quiet', covered: 'covered', late: 'late', lowered: 'late', missed: 'missed', cleared: 'missed', failing: 'covered', unheld: 'quiet',
    });
    expect(coverage.report()).toEqual({
      tenants: 8, rescued: 6, covered: 2, late: 2, missed: 2, unread: 0, unheld: 1,
      named: [
        { tenantId: t.late, verdict: 'late', dueAt: now - 2 * H, indexedAt: now + H },
        { tenantId: t.lowered, verdict: 'late', dueAt: now - 2 * H, indexedAt: now + H },
        { tenantId: t.missed, verdict: 'missed', dueAt: now - 2 * H, indexedAt: 'absent' },
        { tenantId: t.cleared, verdict: 'missed', dueAt: now - 2 * H, indexedAt: null },
      ],
    });

    // Why the read comes first: each handoff noted its object as it left (a newer stamp than any planted
    // here), so a read now holds what the check just put right, the misses included.
    const after = await readTenantDueIndexRows(index(), tenants);
    for (const name of ['late', 'missed', 'cleared']) {
      expect(after.get(t[name]!)).toMatchObject({ earliestAt: expect.any(Number), stamp: expect.any(Number) });
      expect(after.get(t[name]!)!.stamp).toBeGreaterThan(1);
    }
  });

  it('reads a page at a time, leaves a page that fails unread without throwing, and names a bounded few', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => `t-${String(i).padStart(3, '0')}`);
    const asked: number[] = [];
    const errors: unknown[] = [];
    const fake = {
      rows: async (page: readonly string[]): Promise<TenantDueIndexRow[]> => {
        asked.push(page.length);
        if (page[0] === 't-100') throw new Error('the index is down');
        return page.filter((id) => id.endsWith('0')).map((tenantId) => ({ tenantId, earliestAt: 5, stamp: 1 }));
      },
    };
    const read = await readTenantDueIndexRows(fake, ids, (err) => errors.push(err));
    expect(asked).toEqual([100, 100, 50]);
    expect(errors).toHaveLength(1);
    expect([read.get('t-010'), read.get('t-011'), read.get('t-110'), read.get('t-210')]).toEqual([
      { tenantId: 't-010', earliestAt: 5, stamp: 1 }, null, undefined, { tenantId: 't-210', earliestAt: 5, stamp: 1 },
    ]);

    // Every page unread: each rescue is `unread`, counted whole and named only up to the bound.
    const coverage = tenantDueCoverage();
    const lost = { held: 1, started: 0, overdue: 0, heldEarliestAt: 10, heldDueAt: 10, unarmed: true };
    for (const id of ids.slice(100, 200)) coverage.add(id, lost, read.get(id));
    expect(coverage.report()).toMatchObject({ tenants: 100, rescued: 100, unread: 100, covered: 0 });
    expect(coverage.report().named).toHaveLength(TENANT_DUE_COVERAGE_NAMED);
    expect(coverage.report().named[0]).toEqual({ tenantId: 't-100', verdict: 'unread', dueAt: 10, indexedAt: 'unread' });

    // The index itself refuses more than a page in one read.
    await expect(() => index().rows(ids.slice(0, 101))).rejects.toThrow(/at most 100/);
    expect(await index().rows([])).toEqual([]);
  });

  it('names the tenants a check started rows for, ids only and capped, only where it is asked to', () => {
    const started = { held: 0, started: 1, overdue: 0, heldEarliestAt: null, heldDueAt: null, unarmed: false };
    const held = { held: 1, started: 0, overdue: 0, heldEarliestAt: 10, heldDueAt: 10, unarmed: false };
    const named = tenantDueCoverage({ nameUnheld: true });
    const plain = tenantDueCoverage();
    for (const id of ['t-held', ...Array.from({ length: TENANT_DUE_COVERAGE_NAMED + 5 }, (_, i) => `t-${String(i).padStart(2, '0')}`)]) {
      for (const tally of [named, plain]) tally.add(id, id === 't-held' ? held : started, null);
    }
    expect(named.report().unheld).toBe(TENANT_DUE_COVERAGE_NAMED + 5);
    expect(named.report().unheldNamed).toEqual(Array.from({ length: TENANT_DUE_COVERAGE_NAMED }, (_, i) => `t-${String(i).padStart(2, '0')}`));
    expect(plain.report()).not.toHaveProperty('unheldNamed');
    expect(plain.report().unheld).toBe(TENANT_DUE_COVERAGE_NAMED + 5);
  });
});
