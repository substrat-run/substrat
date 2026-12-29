/**
 * K-69's safety net, second half (#3540): the nudge (`src/tenant-due-nudge.ts`) over the tenant due
 * index's selection, and the re-check it asks each selected object for (`src/tenant-due-work-do.ts`,
 * `recheck`). Bound nowhere: these tests are the only caller.
 *
 * Each test drives a fleet of its own (`test/worker.ts`: `TENANT_DUE_NUDGE_FLEET`, `…_BOUNDS`), whose
 * objects note into an index of their own, so a run's counts are the test's alone. Object state is
 * planted directly (rows, alarm, tenant), which is how the cases a lost alarm or a lost note leave are
 * made without waiting for one.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { TenantDueIndexDo } from '../src/tenant-due-index-do.js';
import { runTenantDueNudge, type TenantDueNudgeOptions } from '../src/tenant-due-nudge.js';
import { tenantDueWorkName, type TenantDueKind, type TenantDueWorkDo } from '../src/tenant-due-work-do.js';

const H = 60 * 60_000;
const indexNamed = (name: string) =>
  env.TENANT_DUE_INDEX_TEST.get(env.TENANT_DUE_INDEX_TEST.idFromName(name)) as unknown as TenantDueIndexDo;
const objectOf = (ns: DurableObjectNamespace, tenant: string) => ns.get(ns.idFromName(tenantDueWorkName(tenant)));

/** Put an object in a state directly: its tenant, its rows (next looked at `nextAt`), and its alarm. */
async function plant(ns: DurableObjectNamespace, tenant: string, rows: { kind?: TenantDueKind; unit: string; nextAt: number }[], alarmAt: number | null) {
  await runInDurableObject(objectOf(ns, tenant), async (_i, state) => {
    await state.storage.put('tenant', tenant);
    for (const r of rows) {
      const kind = r.kind ?? 'tenant';
      await state.storage.put(`row:${kind}:${r.unit}`, { kind, unit: r.unit, dueAt: r.nextAt, nextAt: r.nextAt, attempts: 0, generation: 1 });
    }
    if (alarmAt === null) await state.storage.deleteAlarm();
    else await state.storage.setAlarm(alarmAt);
  });
}
const stateOf = (ns: DurableObjectNamespace, tenant: string) =>
  runInDurableObject(objectOf(ns, tenant), async (_i, state) => ({
    rows: [...(await state.storage.list({ prefix: 'row:' })).keys()],
    alarm: await state.storage.getAlarm(),
  }));

/** A note as an object that sent it a second ago would have: any note the object sends now is newer. */
let seq = 0;
const noteAgo = (index: TenantDueIndexDo, tenant: string, earliestAt: number | null) =>
  index.note(tenant, (Date.now() - 1_000) * 1_000 + (seq++ % 1_000), earliestAt);

/** Every tenant the index selects now, in order. */
async function selection(index: TenantDueIndexDo): Promise<string[]> {
  const out: string[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await index.overdue({ now: Date.now(), ...(after ? { after } : {}) });
    out.push(...page.tenants.map((t) => t.tenantId));
    if (page.next === null) return out;
    after = page.next;
  }
}

/** One nudge run over a fleet, recording which tenants it asked; `route` sends a tenant's re-check elsewhere. */
async function nudge(ns: DurableObjectNamespace, index: TenantDueIndexDo, opts: Partial<TenantDueNudgeOptions> = {}, route?: (t: string) => string) {
  const asked: string[] = [];
  const report = await runTenantDueNudge({
    index,
    now: Date.now(),
    objectOf: (t) => {
      asked.push(t);
      return objectOf(ns, route?.(t) ?? t) as unknown as TenantDueWorkDo;
    },
    onError: () => undefined,
    ...opts,
  });
  return { report, asked };
}

describe('the tenant due nudge (K-69 safety net)', () => {
  it('re-checks a mixed fleet once each: arms a lost alarm, heals stale rows, drops an unowned kind, refuses a stranger', async () => {
    const ns = env.TENANT_DUE_NUDGE_FLEET;
    const index = indexNamed('nudge-fleet');
    const now = Date.now();
    const [lost, ahead, empty, unowned, stranger, holder, recent] = [ulid(), ulid(), ulid(), ulid(), ulid(), ulid(), ulid()] as const;
    // An overdue row whose alarm was lost.
    await plant(ns, lost, [{ unit: 'later-lost', nextAt: now - 2 * H }], null);
    await noteAgo(index, lost, now - 2 * H);
    // The index is behind its object: the row moved an hour on, and that note never landed. Its alarm
    // is earlier than its row, as a recovery wake leaves it: the object's own, and not the nudge's to move.
    await plant(ns, ahead, [{ unit: 'later-ahead', nextAt: now + H }], now + 10 * 60_000);
    await noteAgo(index, ahead, now - 3 * H);
    // The index names an object that holds nothing.
    await noteAgo(index, empty, now - 5 * H);
    // An overdue row of a kind the deployment handed back to the pass.
    await plant(ns, unowned, [{ kind: 'retention', unit: 'scope-u', nextAt: now - 2 * H }], now + H);
    await noteAgo(index, unowned, now - 2 * H);
    // An index row whose object holds another tenant's work.
    await plant(ns, holder, [{ unit: 'later-holder', nextAt: now + 2 * H }], now + 2 * H);
    await noteAgo(index, stranger, now - 4 * H);
    // Overdue by less than the hour: not selected.
    await plant(ns, recent, [{ unit: 'later-recent', nextAt: now - 30 * 60_000 }], now + H);
    await noteAgo(index, recent, now - 30 * 60_000);

    const { report, asked } = await nudge(ns, index, {}, (t) => (t === stranger ? holder : t));
    expect(asked.sort()).toEqual([lost, ahead, empty, unowned, stranger].sort());
    expect(report).toMatchObject({
      pages: 1, selected: 5, duplicates: 0, truncated: false,
      armed: 1, onTime: 1, cleared: 2, dropped: 1, failed: 1, failedTenantIds: [stranger],
    });

    // The lost alarm is armed and its row kept; the alarm runs it, the nudge did not.
    expect(await stateOf(ns, lost)).toMatchObject({ rows: ['row:tenant:later-lost'], alarm: expect.any(Number) });
    // The object ahead of its index is untouched, its alarm where it was.
    expect(await stateOf(ns, ahead)).toEqual({ rows: ['row:tenant:later-ahead'], alarm: now + 10 * 60_000 });
    // The unowned row is gone unrun, and the object holds nothing.
    expect(await stateOf(ns, unowned)).toEqual({ rows: [], alarm: null });
    // The refused object is unchanged.
    expect(await stateOf(ns, holder)).toEqual({ rows: ['row:tenant:later-holder'], alarm: now + 2 * H });

    // Every stale index row is put right by its own re-check: what is left selected is the tenant
    // whose rows are still overdue until its alarm runs, and the one no object answers for.
    const left = await selection(index);
    expect(left).not.toContain(ahead);
    expect(left).not.toContain(empty);
    expect(left).not.toContain(unowned);
    expect(left).toContain(stranger);
  });

  it('stops at its bound, judges at the time it is given, skips a tenant selected twice, and leaves a missed note to the handoff', async () => {
    const ns = env.TENANT_DUE_NUDGE_BOUNDS;
    const index = indexNamed('nudge-bounds');
    const now = Date.now();
    // Five tenants the index calls overdue, whose objects are on time (each note behind its object).
    const five = Array.from({ length: 5 }, () => ulid());
    for (const [i, t] of five.entries()) {
      await plant(ns, t, [{ unit: `later-${i}`, nextAt: now + H }], now + H);
      await noteAgo(index, t, now - (6 - i) * H);
    }

    // Judged at a `now` six hours back, none of them was an hour overdue yet.
    expect((await nudge(ns, index, { now: now - 6 * H })).report).toMatchObject({ pages: 1, selected: 0 });

    // A bound of two: the oldest two, and the run says there was more.
    const first = await nudge(ns, index, { pageLimit: 2, maxTenants: 2 });
    expect(first.asked).toEqual(five.slice(0, 2));
    expect(first.report).toMatchObject({ selected: 2, onTime: 2, truncated: true });
    // The next run starts from the oldest left, the first two having healed out of the selection.
    const second = await nudge(ns, index, { pageLimit: 2, maxTenants: 3 });
    expect(second.asked).toEqual(five.slice(2));
    expect(second.report).toMatchObject({ pages: 2, selected: 3, onTime: 3, truncated: false });
    expect(await selection(index)).toEqual([]);

    // A re-check that moves a still-overdue tenant past the cursor meets it again: skipped, not re-asked.
    const moved = ulid();
    const between = ulid();
    await plant(ns, moved, [{ unit: 'later-moved', nextAt: now - 90 * 60_000 }], now + H);
    await noteAgo(index, moved, now - 8 * H);
    await plant(ns, between, [{ unit: 'later-between', nextAt: now + H }], now + H);
    await noteAgo(index, between, now - 3 * H);
    // Overdue with its alarm lost, and its note lost too: the one case the index cannot see.
    const missed = ulid();
    await plant(ns, missed, [{ unit: 'later-missed', nextAt: now - 2 * H }], null);

    const third = await nudge(ns, index, { pageLimit: 1 });
    expect(third.asked).toEqual([moved, between]);
    expect(third.report).toMatchObject({ pages: 3, selected: 2, duplicates: 1, armed: 1, onTime: 1 });
    expect((await stateOf(ns, missed)).alarm).toBeNull();

    // The fallback is the pass's handoff: its `ensure` holds the row, finds it overdue, arms the alarm
    // and notes the tenant, and from then on the nudge sees it too.
    const check = await (objectOf(ns, missed) as unknown as TenantDueWorkDo).ensure(missed, [
      { kind: 'tenant', unit: 'later-missed', dueAt: now - 2 * H },
    ]);
    expect(check).toEqual({ held: 0, started: 0, overdue: 1, heldEarliestAt: now - 2 * H, heldDueAt: now - 2 * H, unarmed: true });
    expect((await stateOf(ns, missed)).alarm).not.toBeNull();
    const fourth = await nudge(ns, index);
    expect(fourth.asked).toContain(missed);
    expect(fourth.report.failed).toBe(0);
  });
});

describe('an alarm standing well past is none to the object', () => {
  it.each(['gone', 'standing 40 s past'] as const)('the check calls the object unarmed and the re-check arms it (alarm %s)', async (alarm) => {
    const ns = env.TENANT_DUE_NUDGE_FLEET;
    const t = ulid();
    await plant(ns, t, [{ unit: 'later-past', nextAt: Date.now() + H }], null);
    // One left standing past, where the runtime will not fire it, read as such until the object sets one.
    let undo = () => {};
    if (alarm !== 'gone') {
      await runInDurableObject(objectOf(ns, t), (_i, state) => {
        const methods = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
        const realGet = methods['getAlarm']!.bind(state.storage);
        const realSet = methods['setAlarm']!.bind(state.storage);
        let set = false;
        methods['getAlarm'] = (...a: unknown[]) => (set ? realGet(...a) : Promise.resolve(Date.now() - 40_000));
        methods['setAlarm'] = (...a: unknown[]) => {
          set = true;
          return realSet(...a);
        };
        undo = () => {
          delete methods['getAlarm'];
          delete methods['setAlarm'];
        };
      });
    }
    try {
      const work = objectOf(ns, t) as unknown as TenantDueWorkDo;
      expect((await work.ensure(t, [])).unarmed).toBe(true);
      expect((await work.recheck(t)).outcome).toBe('armed');
      expect((await stateOf(ns, t)).alarm).toBeGreaterThan(Date.now());
    } finally {
      undo();
    }
  });
});
