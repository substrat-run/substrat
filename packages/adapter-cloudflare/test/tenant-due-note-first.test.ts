/**
 * K-69's order (#3540): under `indexOrder: 'note-first'` a tenant's due-work object
 * (`src/tenant-due-work-do.ts`) makes its index row durable first and sets its alarm after, never the
 * other way round. The index here (`test/worker.ts`, `TenantDueFaultyIndexDO`) fails on the test's
 * word, per tenant: refuses every note, refuses one, or writes a note and loses the reply. So each case
 * a failed write or a lost alarm leaves is made directly, and every tenant is the test's own.
 *
 * The default order (`'arm-first'`) is held unchanged by `tenant-due-index.test.ts` and
 * `tenant-due-nudge.test.ts`.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { TENANT_DUE_INDEX_NAME } from '../src/tenant-due-index-do.js';
import { tenantDueWorkName, type TenantDueItem, type TenantDueWorkDo } from '../src/tenant-due-work-do.js';
import type { TenantDueFaultyIndexDO, TenantDueIndexFault } from './worker.js';

const H = 60 * 60_000;
type FaultyIndex = Pick<TenantDueFaultyIndexDO, 'note' | 'overdue' | 'fault' | 'forget' | 'row' | 'isHeld' | 'release'>;
const index = () =>
  env.TENANT_DUE_FAULTY_INDEX.get(env.TENANT_DUE_FAULTY_INDEX.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as FaultyIndex;
const stubOf = (tenant: string) => env.TENANT_DUE_NOTE_FIRST_WORK.get(env.TENANT_DUE_NOTE_FIRST_WORK.idFromName(tenantDueWorkName(tenant)));
const objectOf = (tenant: string) => stubOf(tenant) as unknown as TenantDueWorkDo;
const fault = (tenant: string, f: TenantDueIndexFault | null) => index().fault(tenant, f);
const item = (unit: string, dueAt: number): TenantDueItem => ({ kind: 'tenant', unit, dueAt });

/** The object's rows, its alarm, and what it recorded the index as having taken. */
const stateOf = (tenant: string) =>
  runInDurableObject(stubOf(tenant), async (_i, state) => ({
    rows: [...(await state.storage.list({ prefix: 'row:' })).keys()],
    alarm: await state.storage.getAlarm(),
    noted: (await state.storage.get<{ earliestAt: number; stamp: number }>('noted')) ?? null,
  }));

describe('the note before the arm (K-69, indexOrder: note-first)', () => {
  it('arms only after the index took the note; a refused note keeps the rows and withholds the alarm until the next invocation', async () => {
    const now = Date.now();
    const t = ulid();

    // The index refuses: the row is held, no alarm is set, and the index holds nothing.
    await fault(t, 'down');
    expect(await objectOf(t).ensure(t, [item('later', now + H)])).toEqual({ held: 0, started: 1, overdue: 0, heldEarliestAt: null, heldDueAt: null, unarmed: false });
    expect(await stateOf(t)).toEqual({ rows: ['row:tenant:later'], alarm: null, noted: null });
    expect(await index().row(t)).toBeNull();

    // The pass's handoff check is the next invocation: it notes, and only then arms.
    await fault(t, null);
    expect(await objectOf(t).ensure(t, [item('later', now + H)])).toEqual({ held: 1, started: 0, overdue: 0, heldEarliestAt: now + H, heldDueAt: now + H, unarmed: true });
    const after = await stateOf(t);
    expect(after).toMatchObject({ rows: ['row:tenant:later'], alarm: now + H, noted: { earliestAt: now + H } });
    expect(await index().row(t)).toEqual({ earliestAt: now + H, stamp: after.noted?.stamp });

    // A note refused once is tried again within the same call, from a fresh read.
    const once = ulid();
    await fault(once, 'once');
    await objectOf(once).ensure(once, [item('later', now + 2 * H)]);
    expect(await stateOf(once)).toMatchObject({ alarm: now + 2 * H, noted: { earliestAt: now + 2 * H } });
    expect((await index().row(once))?.earliestAt).toBe(now + 2 * H);

    // A note written whose reply was lost is not taken as acknowledged: the alarm is withheld, though
    // the index holds the row, so the safety net still names the tenant. The next note replaces it.
    const lost = ulid();
    await fault(lost, 'lost-reply');
    await objectOf(lost).ensure(lost, [item('later', now + 3 * H)]);
    expect(await stateOf(lost)).toEqual({ rows: ['row:tenant:later'], alarm: null, noted: null });
    const written = await index().row(lost);
    expect(written?.earliestAt).toBe(now + 3 * H);
    await fault(lost, null);
    await objectOf(lost).ensure(lost, [item('later', now + 3 * H)]);
    expect((await stateOf(lost)).alarm).toBe(now + 3 * H);
    expect((await index().row(lost))?.stamp).toBeGreaterThan(written?.stamp ?? Infinity);
  });

  it('keeps an arm the index already covers, and leaves a row earlier than the index to its own note', async () => {
    const now = Date.now();

    // Covered: the index took a row due a minute ago. With the index down, the alarm runs it, the run
    // says "in an hour", and the alarm is set for then: the index's earlier row still names the tenant.
    const covered = ulid();
    await objectOf(covered).ensure(covered, [item('later', now - 60_000)]);
    await fault(covered, 'down');
    expect(await runDurableObjectAlarm(stubOf(covered))).toBe(true);
    const ran = await stateOf(covered);
    expect(ran.rows).toEqual(['row:tenant:later']);
    expect(ran.alarm).toBeGreaterThanOrEqual(now + H);
    expect((await index().row(covered))?.earliestAt).toBe(now - 60_000);

    // Not covered: a row earlier than what the index holds, its note refused. The alarm stays where the
    // index covers it, and the earlier row waits for its own note.
    const early = ulid();
    await objectOf(early).ensure(early, [item('later-a', now + H)]);
    await fault(early, 'down');
    await objectOf(early).ensure(early, [item('later-b', now + 10 * 60_000)]);
    expect(await stateOf(early)).toMatchObject({ rows: ['row:tenant:later-a', 'row:tenant:later-b'], alarm: now + H });
    expect((await index().row(early))?.earliestAt).toBe(now + H);
    // A re-check is the nudge's ask: refused while the index is down, so the nudge counts it and asks again.
    await expect(() => objectOf(early).recheck(early)).rejects.toThrow(/did not take/);
    await fault(early, null);
    expect(await objectOf(early).recheck(early)).toMatchObject({ outcome: 'on-time', rows: 2, earliestAt: now + 10 * 60_000 });
    expect(await stateOf(early)).toMatchObject({ alarm: now + 10 * 60_000, noted: { earliestAt: now + 10 * 60_000 } });
    expect((await index().row(early))?.earliestAt).toBe(now + 10 * 60_000);
  });

  it('never sends a stamp older than its own last, survives an object or an index reset, and clears through the index', async () => {
    const now = Date.now();

    // Stale protection: the object's last taken note carries a stamp an hour ahead of this host's
    // clock (it was sent from a host whose clock was ahead). Its next note is still newer, and is taken.
    const ahead = ulid();
    const future = (now + H) * 1_000;
    await index().note(ahead, future, now + 5 * H);
    await runInDurableObject(stubOf(ahead), async (_i, state) => {
      await state.storage.put('tenant', ahead);
      await state.storage.put('noted', { earliestAt: now + 5 * H, stamp: future });
    });
    await objectOf(ahead).ensure(ahead, [item('later', now + 4 * H)]);
    expect(await stateOf(ahead)).toMatchObject({ alarm: now + 4 * H, noted: { earliestAt: now + 4 * H } });
    expect((await index().row(ahead))?.stamp).toBeGreaterThan(future);

    // A newer note from elsewhere is never overwritten by this object's older one: the index answers
    // `stale`, which is no acknowledgement, so the alarm is withheld and the rows kept.
    const elsewhere = ulid();
    await index().note(elsewhere, future, now + 5 * H);
    await objectOf(elsewhere).ensure(elsewhere, [item('later', now + 4 * H)]);
    expect(await stateOf(elsewhere)).toEqual({ rows: ['row:tenant:later'], alarm: null, noted: null });
    expect(await index().row(elsewhere)).toEqual({ earliestAt: now + 5 * H, stamp: future });

    // An object reset loses its rows and what it recorded; the handoff's next `ensure` notes afresh
    // and arms, its note replacing the one the index held.
    const reset = ulid();
    await objectOf(reset).ensure(reset, [item('later', now + H)]);
    const before = await index().row(reset);
    await runInDurableObject(stubOf(reset), async (_i, state) => {
      await state.storage.deleteAlarm();
      await state.storage.deleteAll();
    });
    await objectOf(reset).ensure(reset, [item('later', now + 2 * H)]);
    expect(await stateOf(reset)).toMatchObject({ alarm: now + 2 * H, noted: { earliestAt: now + 2 * H } });
    expect((await index().row(reset))?.stamp).toBeGreaterThan(before?.stamp ?? Infinity);

    // An index that lost the tenant's row gets it back at the object's next invocation, rows unchanged.
    await index().forget(reset);
    await objectOf(reset).ensure(reset, [item('later', now + 2 * H)]);
    expect((await index().row(reset))?.earliestAt).toBe(now + 2 * H);

    // The last row finishing clears the object and then its index row. With the index down at that
    // moment the stale row stays, and a re-check, once the index answers, clears it.
    const done = ulid();
    await objectOf(done).ensure(done, [item('done', now - 60_000)]);
    await fault(done, 'down');
    await runDurableObjectAlarm(stubOf(done));
    // An empty object keeps only its clear's tombstone: no earliest, and the stamp its next note beats.
    expect(await stateOf(done)).toEqual({ rows: [], alarm: null, noted: { earliestAt: Infinity, stamp: expect.any(Number) } });
    expect((await index().row(done))?.earliestAt).toBe(now - 60_000);
    await fault(done, null);
    expect(await objectOf(done).recheck(done)).toMatchObject({ outcome: 'cleared', rows: 0, earliestAt: null });
    expect((await index().row(done))?.earliestAt).toBeNull();
  });

  it.each([
    ['as it stands', false],
    ['after a reset wiped the tombstone', true],
  ])('refuses an acknowledgement older than a clear (%s), so it never arms while the index holds null', async (_case, reset) => {
    const now = Date.now();
    const t = ulid();
    await objectOf(t).ensure(t, [item('done-r', now - 60_000)]);
    const first = (await stateOf(t)).noted;

    // A handoff's `ensure` moves the row's generation, and its note is written with its reply held.
    await fault(t, 'hold');
    const handoff = objectOf(t).ensure(t, [item('done-r', now - 60_000)]);
    while (!(await index().isHeld(t))) await new Promise((resolve) => setTimeout(resolve, 5));
    // Meanwhile the alarm runs the row to `done`, clears the object, and notes null after it.
    expect(await runDurableObjectAlarm(stubOf(t))).toBe(true);
    expect((await index().row(t))?.earliestAt).toBeNull();
    const tomb = (await stateOf(t)).noted;
    expect(tomb).toEqual({ earliestAt: Infinity, stamp: expect.any(Number) });
    expect(tomb?.stamp).toBeGreaterThan(first?.stamp ?? Number.MAX_VALUE);
    if (reset) await runInDurableObject(stubOf(t), (_i, state) => state.storage.deleteAll());

    // The handoff's reply comes last, older than the clear: it is never recorded.
    await index().release(t);
    expect(await handoff).toEqual({ held: 1, started: 0, overdue: 0, heldEarliestAt: now - 60_000, heldDueAt: now - 60_000, unarmed: false });
    expect((await stateOf(t)).noted).toEqual(reset ? null : tomb);

    // So the next note that fails arms nothing: the index holds null, and a lost alarm would be unseen.
    await fault(t, 'down');
    await objectOf(t).ensure(t, [item('later', now + H)]);
    expect(await stateOf(t)).toMatchObject({ rows: ['row:tenant:later'], alarm: null });
    expect((await index().row(t))?.earliestAt).toBeNull();

    // The next `ensure` the index takes notes the row, and only then arms.
    await fault(t, null);
    expect(await objectOf(t).ensure(t, [item('later', now + H)])).toEqual({ held: 1, started: 0, overdue: 0, heldEarliestAt: now + H, heldDueAt: now + H, unarmed: true });
    expect(await stateOf(t)).toMatchObject({ alarm: now + H, noted: { earliestAt: now + H } });
    expect((await index().row(t))?.earliestAt).toBe(now + H);
  });

  it.each(['gone', 'standing 40 s past'] as const)('loses no work when the alarm is lost after the note (%s): the index names the tenant and its re-check arms', async (lost) => {
    const now = Date.now();
    const t = ulid();
    await objectOf(t).ensure(t, [item('later', now + 10 * 60_000)]);
    // The alarm is lost after the note was taken (a failed `setAlarm`, or a crash between the two), or left standing past
    // where the runtime will not fire it (read as such until the object sets one).
    await runInDurableObject(stubOf(t), async (_i, state) => {
      await state.storage.deleteAlarm();
      if (lost === 'gone') return;
      const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
      const realGet = storage['getAlarm']!.bind(state.storage);
      const realSet = storage['setAlarm']!.bind(state.storage);
      storage['getAlarm'] = () => Promise.resolve(Date.now() - 40_000);
      storage['setAlarm'] = (...a: unknown[]) => {
        storage['getAlarm'] = realGet;
        storage['setAlarm'] = realSet;
        return realSet(...a);
      };
    });

    // Past the hour, the safety net's selection names it; the re-check it asks for arms the alarm.
    const later = now + 2 * H;
    const selected: string[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await index().overdue({ now: later, ...(after ? { after } : {}) });
      selected.push(...page.tenants.map((x) => x.tenantId));
      if (page.next === null) break;
      after = page.next;
    }
    expect(selected).toContain(t);
    expect(await objectOf(t).recheck(t)).toMatchObject({ outcome: 'armed', rows: 1, earliestAt: now + 10 * 60_000 });
    expect((await stateOf(t)).alarm).toBe(now + 10 * 60_000);
  });
});
