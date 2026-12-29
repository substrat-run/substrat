/**
 * #3540 (K-69, the lake phase): a scope judges its own outbox prune from its alarm, beside the pass's prune,
 * and, with no hand-over from the pass, deletes nothing (what it does under one is `outbox-prune-handoff.test.ts`). The pass's prune is what deletes, as before; `pruneDrainedEventsCompared` is that prune
 * with the alarm's judgement set beside it over the same rows, in the same transaction. The alarm names its
 * executors through the host its vertical registers (`SCOPE_DUE_HOST_KEY`), here the purge-due scope's.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pinHour, unpinHour } from './pin-hour.js';
import { permissionKey, principalId, scopeId, SCOPE_DUE_HOST_KEY, tenantId, type ScopeId } from '@substrat-run/contracts';
import { outboxPruneHour, outboxPruneHourStart, OUTBOX_RETENTION_DAYS, ulid, type OutboxPruneAlarmAnswer, type OutboxSubscriber } from '@substrat-run/kernel';
import { OUTBOX_PRUNE_ALARM_KEY, outboxPruneAlarmStateOf, outboxPruneWakeWanted, type OutboxPruneAlarmState } from '../src/outbox-prune-alarm.js';
import { purgeDueHost } from './worker.js';
import { warmDurableObject } from './do-warmup.js';

const DAY = 86_400_000;
const MAIL: OutboxSubscriber = { deliveryId: 'executor:mail', eventType: 'a.sent' };
const KEYS = ['box:read', 'box:write'].map((k) => permissionKey.parse(k));
const host = purgeDueHost(env.PURGE_DUE_SCOPE);
const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());

interface ComparingScope {
  pruneDrainedEvents(drainedBefore: string, limit: number, executors: readonly OutboxSubscriber[], due?: boolean): Promise<number>;
  pruneDrainedEventsCompared(drainedBefore: string, limit: number, executors: readonly OutboxSubscriber[], due?: boolean): Promise<{ pruned: number; alarm: OutboxPruneAlarmAnswer }>;
}
const scopeDo = (s: ScopeId) => env.PURGE_DUE_SCOPE.get(env.PURGE_DUE_SCOPE.idFromName(s));
const stub = (s: ScopeId) => scopeDo(s) as unknown as ComparingScope;

/** The executors the vertical's host names now: what a promote changes. */
let executors: OutboxSubscriber[] = [];
const slot = globalThis as unknown as Record<symbol, unknown>;
const KEY = Symbol.for(SCOPE_DUE_HOST_KEY);
beforeAll(async () => {
  pinHour();
  slot[KEY] = (e: typeof env) => Object.assign(purgeDueHost(e.PURGE_DUE_SCOPE), { outboxExecutorSubscribers: () => executors });
  await warmDurableObject(() => runInDurableObject(scopeDo(scopeId.parse(ulid())), (_i, state) => state.storage.getAlarm()));
});
afterAll(() => {
  unpinHour();
  delete slot[KEY];
});

/**
 * A provisioned scope whose prune hour is the current one, so the pass's `due` and the alarm's agree, as
 * they do in a real pass outside the minutes around an hour's turn.
 */
const freshScope = async (inHour = true): Promise<ScopeId> => {
  let scope = scopeId.parse(ulid());
  while ((outboxPruneHour(scope) === new Date().getUTCHours()) !== inHour) scope = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: tenant, scopeId: scope, owner, roles: [{ key: 'boxer', permissions: KEYS, source: 'vertical' }], ownerRoleKey: 'boxer' });
  return scope;
};

/** Events drained long before retention: `A1` and `B1` are each superseded by a newer row of their entity and type. */
const plant = (s: ScopeId) =>
  runInDurableObject(scopeDo(s), (_i, state) => {
    for (const [id, type, entity] of [['A1', 'a.sent', 'e1'], ['A2', 'a.sent', 'e1'], ['B1', 'b.sent', 'e2'], ['B2', 'b.sent', 'e2']]) {
      state.storage.sql.exec(
        `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, drained_at)
           VALUES (?, ?, 1, '2020-01-01T00:00:00.000Z', ?, ?, 'a', 'thing', ?, 'none', '2020-01-02T00:00:00.000Z')`,
        `01J00000000000000000000${id}`,
        type,
        tenant,
        s,
        entity,
      );
    }
  });
const outbox = (s: ScopeId) =>
  runInDurableObject(scopeDo(s), (_i, state) =>
    state.storage.sql.exec<{ id: string }>('SELECT id FROM _substrat_outbox ORDER BY id').toArray().map((r) => r.id.slice(-2)),
  );
const pruneState = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.get<OutboxPruneAlarmState>(OUTBOX_PRUNE_ALARM_KEY));
const alarmAt = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.getAlarm());
/** The alarm prune's run, due now: its state moved back, the scope's alarm fired. */
const runAlarmPrune = async (s: ScopeId) => {
  await runInDurableObject(scopeDo(s), async (_i, state) => {
    const held = await state.storage.get<OutboxPruneAlarmState>(OUTBOX_PRUNE_ALARM_KEY);
    await state.storage.put(OUTBOX_PRUNE_ALARM_KEY, { ...held, armedFor: Date.now() - 1 });
    // `runDurableObjectAlarm` runs only an alarm that is set; one far off, so workerd does not fire it itself.
    if ((await state.storage.getAlarm()) === null) await state.storage.setAlarm(Date.now() + 30 * DAY);
  });
  expect(await runDurableObjectAlarm(scopeDo(s))).toBe(true);
};
const retention = () => new Date(Date.now() - OUTBOX_RETENTION_DAYS * DAY).toISOString();
const ID = (tail: string) => `01J00000000000000000000${tail}`;

describe("a scope's alarm prune judges beside the pass's and deletes nothing (#3540)", () => {
  it("reads a run as done only until an hour past the hour it is armed for, then waiting, then overdue past a day's grace", () => {
    const armedFor = Date.UTC(2026, 0, 2, 5);
    const ran = { armedFor, ranAt: armedFor - DAY };
    const hour = 3_600_000;
    expect([armedFor + hour, armedFor + hour + 1, armedFor + DAY + hour + 1].map((t) => outboxPruneAlarmStateOf(ran, t))).toEqual(['ran', 'armed', 'overdue']);
  });

  it("takes what the pass takes, and keeps with it an executor's undelivered event past retention", async () => {
    executors = [MAIL];
    const s = await freshScope();
    await plant(s);
    await runInDurableObject(scopeDo(s), (_i, state) => state.storage.put(OUTBOX_PRUNE_ALARM_KEY, { armedFor: 0 }));
    await runAlarmPrune(s);
    // The alarm judged `B1` alone, `A1` being owed to the executor, and deleted nothing.
    expect(await outbox(s)).toEqual(['A1', 'A2', 'B1', 'B2']);
    const ran = await pruneState(s);
    expect(ran?.last).toMatchObject({ count: 1, oldestId: ID('B1'), newestId: ID('B1') });
    expect(ran?.armedFor).toBe(outboxPruneHourStart(s, Date.now()) + DAY);

    const { pruned, alarm } = await stub(s).pruneDrainedEventsCompared(retention(), 500, [MAIL], true);
    expect(pruned).toBe(1);
    expect(alarm).toMatchObject({ state: 'ran', compare: { onlyPass: 0, onlyAlarm: 0, pass: { count: 1 }, alarm: { count: 1 } } });
    expect(alarm.compare!.pass.digest).toBe(alarm.compare!.alarm.digest);
    expect(alarm.digestChanged).toBeUndefined();
    expect(await outbox(s)).toEqual(['A1', 'A2', 'B2']);
  });

  it('sees an executor a promote added after its run, and keeps that executor its event', async () => {
    executors = [];
    const s = await freshScope();
    await plant(s);
    await runInDurableObject(scopeDo(s), (_i, state) => state.storage.put(OUTBOX_PRUNE_ALARM_KEY, { armedFor: 0 }));
    await runAlarmPrune(s);
    expect((await pruneState(s))?.last).toMatchObject({ count: 2 });

    // The promote: the vertical's host names an executor of `a.sent` now, and so does the pass's.
    executors = [MAIL];
    const { pruned, alarm } = await stub(s).pruneDrainedEventsCompared(retention(), 500, [MAIL], true);
    expect(alarm).toMatchObject({ digestChanged: true, compare: { onlyPass: 0, onlyAlarm: 0, alarm: { count: 1 } } });
    expect(pruned).toBe(1);
    await runAlarmPrune(s);
    expect((await pruneState(s))?.last).toMatchObject({ count: 0 });
    expect(await outbox(s)).toEqual(['A1', 'A2', 'B2']);
  });

  it('is armed by a compare visit, once, and forgotten by a plain visit', async () => {
    executors = [MAIL];
    const fresh = await freshScope();
    const first = await stub(fresh).pruneDrainedEventsCompared(retention(), 500, [MAIL], true);
    expect(first.alarm.state).toBe('never');
    const armedFor = (await pruneState(fresh))!.armedFor;
    expect(armedFor).toBe(outboxPruneHourStart(fresh, Date.now()) + DAY);
    expect(await alarmAt(fresh)).toBe(armedFor);
    expect((await stub(fresh).pruneDrainedEventsCompared(retention(), 500, [MAIL], true)).alarm.state).toBe('armed');
    expect(await alarmAt(fresh)).toBe(armedFor);

    await stub(fresh).pruneDrainedEvents(retention(), 500, [MAIL], true);
    expect(await pruneState(fresh)).toBeUndefined();
  });

  it('asks a wake of its own where none will fire: none set, one more than a day away, or one standing well past', () => {
    const now = Date.now();
    expect([null, now + DAY + 1, now - 30_001].map((current) => outboxPruneWakeWanted(current, now))).toEqual([true, true, true]);
    // Due within the day, or just past (a run the runtime may still be retrying): that wake runs the prune.
    expect([now + DAY - 1, now, now - 30_000].map((current) => outboxPruneWakeWanted(current, now))).toEqual([false, false, false]);
  });

  it("shares the scope's one alarm slot: no wake of its own while another is due within the day", async () => {
    executors = [MAIL];
    // Another wake due within the day, even after the prune's hour: the prune asks none of its own (245's
    // rule). One further off than a day: moved earlier, to the prune's hour.
    for (const [other, expected] of [[Date.now() + DAY - 1000, 'other'], [Date.now() + 3 * DAY, 'prune']] as const) {
      const s = await freshScope();
      await runInDurableObject(scopeDo(s), (_i, state) => state.storage.setAlarm(other));
      await stub(s).pruneDrainedEventsCompared(retention(), 500, [MAIL], true);
      expect(await alarmAt(s)).toBe(expected === 'other' ? other : (await pruneState(s))!.armedFor);
    }
  });

  it("says on every visit, in the prune hour or not, when the pass's subscribers are not the alarm's", async () => {
    executors = [MAIL];
    for (const inHour of [true, false]) {
      const s = await freshScope(inHour);
      await plant(s);
      // The pass names no executor; the app's own host names one.
      const { alarm } = await stub(s).pruneDrainedEventsCompared(retention(), 500, [], inHour);
      expect(alarm.subscribersDiffer, `in the hour: ${inHour}`).toBe(true);
      expect(alarm.compare === undefined, `in the hour: ${inHour}`).toBe(!inHour);
      expect((await stub(s).pruneDrainedEventsCompared(retention(), 500, [MAIL], inHour)).alarm.subscribersDiffer).toBeUndefined();
    }
  });

  it('reports a last run that could not name the executors, and arms a lost wake again on the next visit', async () => {
    executors = [MAIL];
    const s = await freshScope();
    await stub(s).pruneDrainedEventsCompared(retention(), 500, [MAIL], true);
    const registered = slot[KEY];
    delete slot[KEY];
    try {
      await runAlarmPrune(s);
    } finally {
      slot[KEY] = registered;
    }
    const after = await stub(s).pruneDrainedEventsCompared(retention(), 500, [MAIL], true);
    expect(after.alarm).toMatchObject({ state: 'ran', unavailable: expect.stringMatching(/^its last run: .*no scope host/) });

    await runInDurableObject(scopeDo(s), (_i, state) => state.storage.deleteAlarm());
    await stub(s).pruneDrainedEventsCompared(retention(), 500, [MAIL], true);
    expect(await alarmAt(s)).toBe((await pruneState(s))!.armedFor);
  });

  it('arms nothing where its vertical registers no host to name the executors', async () => {
    const registered = slot[KEY];
    delete slot[KEY];
    try {
      const s = await freshScope();
      await plant(s);
      const { pruned, alarm } = await stub(s).pruneDrainedEventsCompared(retention(), 500, [MAIL], true);
      expect(pruned).toBe(1);
      expect(alarm).toEqual({ state: 'never', unavailable: expect.stringMatching(/no scope host/) });
      expect(await pruneState(s)).toBeUndefined();
    } finally {
      slot[KEY] = registered;
    }
  });
});
