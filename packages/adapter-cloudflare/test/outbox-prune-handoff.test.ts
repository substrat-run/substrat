/**
 * #3540 (c): the pass hands a scope its outbox prune (`takeOutboxPruneHandOff`, `LAKE_PASS_NET=on`), and the
 * scope's alarm deletes under that hand-over, with the same kernel function, while every check of it holds.
 * One of the two prunes at any time: a refused hand-over prunes in the same call, and a plain visit drops the
 * hand-over in the transaction it prunes in. The executors come from the host its vertical registers.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pinHour, unpinHour } from './pin-hour.js';
import { PLATFORM_LAKE_PRUNE_HANDOFF_MARK, PLATFORM_LAKE_PRUNE_JUDGED_MARK, permissionKey, principalId, scopeId, SCOPE_DUE_HOST_KEY, tenantId, type ScopeId } from '@substrat-run/contracts';
import { LOAD_STAMP_KEY, OUTBOX_PRUNE_BATCH, OUTBOX_RETENTION_DAYS, dumpMetaValue, outboxPruneHour, outboxPruneHourStart, ulid, type OutboxAlarmPruned, type OutboxPruneAlarmAnswer, type OutboxPruneHandOffAnswer, type OutboxSubscriber } from '@substrat-run/kernel';
import {
  OUTBOX_PRUNE_ALARM_KEY,
  OUTBOX_PRUNE_HANDOFF_KEY,
  OUTBOX_PRUNE_LAP_KEY,
  OUTBOX_PRUNE_REPORT_KEY,
  outboxPruneNextHour,
  type OutboxPruneAlarmState,
  type OutboxPruneHandOff,
} from '../src/outbox-prune-alarm.js';
import { DELIVERY_HANDOFF_KEY } from '../src/delivery-handoff.js';
import { PRUNE_BROKER_FLAG as BROKER_FLAG, purgeDueHost, ScopeDO } from './worker.js';
import { warmDurableObject } from './do-warmup.js';

const DAY = 86_400_000;
/** The version the test worker's scopes run (`SUBSTRAT_VERSION_ID` in wrangler.jsonc). */
const RUNNING = '01JTESTVRSN0000000000000AA';
const MAIL: OutboxSubscriber = { deliveryId: 'executor:mail', eventType: 'a.sent' };
const KEYS = ['box:read', 'box:write'].map((k) => permissionKey.parse(k));
const host = purgeDueHost(env.PURGE_DUE_SCOPE);
const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());

/** The lifecycle the platform delivers to the scope: here, one that is not `active`. */
const deliver = (scope: 'suspended' | 'archived') => async (s: ScopeId): Promise<void> => {
  await (scopeDo(s) as unknown as { setLifecycle(next: unknown, tenant?: unknown): Promise<unknown> }).setLifecycle(
    { scope, tenant: 'active', at: new Date().toISOString(), revision: { epoch: 1, scope: 99, tenant: 0 } },
    tenant,
  );
};
const suspend = deliver('suspended');
interface HandOffScope {
  pruneDrainedEvents(drainedBefore: string, limit: number, executors: readonly OutboxSubscriber[], due?: boolean): Promise<number>;
  pruneDrainedEventsReporting(drainedBefore: string, limit: number, executors: readonly OutboxSubscriber[], due?: boolean): Promise<{ pruned: number; alarmPruned?: OutboxAlarmPruned }>;
  acknowledgeOutboxPruneReport(upTo: number): Promise<void>;
  pruneDrainedEventsCompared(drainedBefore: string, limit: number, executors: readonly OutboxSubscriber[], due?: boolean): Promise<{ pruned: number; alarm: OutboxPruneAlarmAnswer }>;
  takeOutboxPruneHandOff(versionId: string, leaseMs: number, drainedBefore: string, limit: number, executors: readonly OutboxSubscriber[], due?: boolean, retentionDays?: number): Promise<OutboxPruneHandOffAnswer>;
}
const scopeDo = (s: ScopeId) => env.PURGE_DUE_SCOPE.get(env.PURGE_DUE_SCOPE.idFromName(s));
const stub = (s: ScopeId) => scopeDo(s) as unknown as HandOffScope;

let executors: OutboxSubscriber[] = [MAIL];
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
 * A scope whose prune hour is now, or (`inHour` false) is not: a hand-over is taken in its own hour only. Its alarm has judged
 * once, over an empty outbox, as a compare day leaves it; `judged` false leaves it as provisioned.
 */
const freshScope = async (inHour = true, judged = true): Promise<ScopeId> => {
  let scope = scopeId.parse(ulid());
  while ((outboxPruneHour(scope) === new Date().getUTCHours()) !== inHour) scope = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: tenant, scopeId: scope, owner, roles: [{ key: 'boxer', permissions: KEYS, source: 'vertical' }], ownerRoleKey: 'boxer' });
  if (judged) await runAlarmPrune(scope);
  return scope;
};
/** `A1` is owed to the mail executor; `B1` is prunable; `A2` and `B2` are the newest of their type. */
const plant = (s: ScopeId) =>
  runInDurableObject(scopeDo(s), (_i, state) => {
    for (const [id, type, entity] of [['A1', 'a.sent', 'e1'], ['A2', 'a.sent', 'e1'], ['B1', 'b.sent', 'e2'], ['B2', 'b.sent', 'e2']]) {
      state.storage.sql.exec(
        `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, drained_at)
           VALUES (?, ?, 1, '2020-01-01T00:00:00.000Z', ?, ?, 'a', 'thing', ?, 'none', '2020-01-02T00:00:00.000Z')`,
        `01J00000000000000000000${id}`, type, tenant, s, entity,
      );
    }
  });
/** One more prunable row: `B0` is older than `B2`, about the same entity, drained long ago. */
const plantB0 = (s: ScopeId) =>
  runInDurableObject(scopeDo(s), (_i, state) => {
    state.storage.sql.exec(
      `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, drained_at)
         VALUES ('01J00000000000000000000B0', 'b.sent', 1, '2020-01-01T00:00:00.000Z', ?, ?, 'a', 'thing', 'e2', 'none', '2020-01-02T00:00:00.000Z')`,
      tenant, s,
    );
  });
const outbox = (s: ScopeId) =>
  runInDurableObject(scopeDo(s), (_i, state) => state.storage.sql.exec<{ id: string }>('SELECT id FROM _substrat_outbox ORDER BY id').toArray().map((r) => r.id.slice(-2)));
const handOffOf = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.kv.get<OutboxPruneHandOff>(OUTBOX_PRUNE_HANDOFF_KEY));
const pruneState = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.get<OutboxPruneAlarmState>(OUTBOX_PRUNE_ALARM_KEY));
/** The alarm prune's run, due now. */
const runAlarmPrune = async (s: ScopeId) => {
  await runInDurableObject(scopeDo(s), async (_i, state) => {
    const held = await state.storage.get<OutboxPruneAlarmState>(OUTBOX_PRUNE_ALARM_KEY);
    await state.storage.put(OUTBOX_PRUNE_ALARM_KEY, { ...held, armedFor: Date.now() - 1 });
    if ((await state.storage.getAlarm()) === null) await state.storage.setAlarm(Date.now() + 30 * DAY);
  });
  expect(await runDurableObjectAlarm(scopeDo(s))).toBe(true);
};
const retention = () => new Date(Date.now() - OUTBOX_RETENTION_DAYS * DAY).toISOString();
/** The pass's own retention is handed over with the rest, as the control plane does (`retentionDays`); `over.retentionDays: undefined` hands none. */
const take = (s: ScopeId, over: { versionId?: string; leaseMs?: number; executors?: OutboxSubscriber[]; retentionDays?: number | undefined } = {}) =>
  stub(s).takeOutboxPruneHandOff(over.versionId ?? RUNNING, over.leaseMs ?? DAY, retention(), 500, over.executors ?? [MAIL], true, 'retentionDays' in over ? over.retentionDays : OUTBOX_RETENTION_DAYS);

describe("the pass hands a scope its outbox prune, and the scope's alarm deletes under it (#3540 c)", () => {
  it('names its taking verb by the mark the push route reads', () => {
    expect(typeof Reflect.get(ScopeDO.prototype, PLATFORM_LAKE_PRUNE_HANDOFF_MARK)).toBe('function');
    expect(typeof Reflect.get(ScopeDO.prototype, PLATFORM_LAKE_PRUNE_JUDGED_MARK)).toBe('function');
  });

  it('refuses it until its own alarm has judged once with the subscribers it has now, pruned by the pass and armed meanwhile', async () => {
    executors = [MAIL];
    const s = await freshScope(true, false);
    await plant(s);
    // No compare visit ever reached it: the pass's prune runs in the same call, and the refusal sets its alarm.
    expect(await take(s)).toEqual({ pruned: 1, handedOver: false, reason: 'its own alarm has not judged its prune yet' });
    expect(await handOffOf(s)).toBeUndefined();
    expect((await pruneState(s))!.armedFor).toBe(outboxPruneHourStart(s, Date.now()) + DAY);
    expect(await runInDurableObject(scopeDo(s), (_i, state) => state.storage.getAlarm())).not.toBeNull();
    // Armed and not yet run is still no judgement.
    expect(await take(s)).toMatchObject({ handedOver: false, reason: 'its own alarm has not judged its prune yet' });
    await runAlarmPrune(s);
    expect(await take(s)).toEqual({ pruned: 0, handedOver: true });
    // A promote gives it an executor: the pass and the scope agree on them, and its alarm has not judged with them.
    const more = [MAIL, { deliveryId: 'executor:sms', eventType: 'b.sent' }];
    try {
      executors = more;
      expect(await take(s, { executors: more })).toMatchObject({ handedOver: false, reason: expect.stringMatching(/other subscribers than it has now/) });
      expect(await handOffOf(s)).toBeUndefined();
      await runAlarmPrune(s);
      expect(await take(s, { executors: more })).toMatchObject({ handedOver: true });
    } finally {
      executors = [MAIL];
    }
  });

  it("takes it, pruning the call's batch only until its alarm has deleted in the hour; the alarm deletes what the pass would, and keeps an executor's event", async () => {
    executors = [MAIL];
    const s = await freshScope();
    await plant(s);
    // A first hand-over: the alarm has not deleted this hour, so the call prunes as a plain visit would.
    expect(await take(s)).toEqual({ pruned: 1, handedOver: true });
    expect(await outbox(s)).toEqual(['A1', 'A2', 'B2']);
    expect(await handOffOf(s)).toMatchObject({ versionId: RUNNING });
    await plantB0(s);
    await runAlarmPrune(s);
    expect(await outbox(s)).toEqual(['A1', 'A2', 'B2']);
    expect(await pruneState(s)).toMatchObject({ deleted: 1, last: { count: 1 } });
    // Its alarm has deleted this hour: the next take in it leaves the rows to the alarm a day on.
    await plantB0(s);
    // The take answers what its alarm deleted since (below), once; nothing else changes.
    expect(await take(s)).toEqual({ pruned: 0, handedOver: true, alarmPruned: { count: 1, through: expect.any(String), at: expect.any(String), upTo: 1 } });
    expect(await outbox(s)).toEqual(['A1', 'A2', 'B0', 'B2']);
  });

  it('prunes in the call when its alarm has already run this hour without a hand-over, so the day is not lost', async () => {
    executors = [MAIL];
    const s = await freshScope();
    await plant(s);
    await runAlarmPrune(s);
    // No hand-over yet: the alarm judged and deleted nothing.
    expect((await pruneState(s))?.deleted).toBeUndefined();
    expect(await outbox(s)).toEqual(['A1', 'A2', 'B1', 'B2']);
    expect(await take(s)).toEqual({ pruned: 1, handedOver: true });
    expect(await outbox(s)).toEqual(['A1', 'A2', 'B2']);
  });

  it('refuses it, and prunes in the same call, for another version, other subscribers, outside its own hour, or no host to name them', async () => {
    executors = [MAIL];
    for (const [label, over, reason, inHour] of [
      ['another version', { versionId: '01JOTHERVRSN000000000000AA' }, /another version/, true],
      ['other subscribers', { executors: [] as OutboxSubscriber[] }, /subscribers/, true],
      ['outside its own hour', {}, /prune hour by its own clock/, false],
    ] as const) {
      const s = await freshScope(inHour);
      await plant(s);
      const answer = await take(s, over);
      expect(answer, label).toMatchObject({ handedOver: false, reason: expect.stringMatching(reason) });
      expect(answer.pruned, label).toBeGreaterThan(0);
      expect(await handOffOf(s), label).toBeUndefined();
    }
    const registered = slot[KEY];
    delete slot[KEY];
    try {
      const s = await freshScope();
      await plant(s);
      expect(await take(s)).toMatchObject({ pruned: 1, handedOver: false, reason: expect.stringMatching(/no scope host/) });
    } finally {
      slot[KEY] = registered;
    }
  });

  /** Taken, then changed, then the alarm's run: it deletes nothing. */
  const deletesNothingAfter = async (cases: [string, (s: ScopeId) => Promise<void>][]) => {
    for (const [label, change] of cases) {
      executors = [MAIL];
      const s = await freshScope();
      // `due` false: the call takes the hand-over and prunes nothing of its own.
      expect(await stub(s).takeOutboxPruneHandOff(RUNNING, DAY, retention(), 500, [MAIL], false, OUTBOX_RETENTION_DAYS), label).toEqual({ pruned: 0, handedOver: true });
      await plant(s);
      await change(s);
      await runAlarmPrune(s);
      expect(await outbox(s), label).toEqual(['A1', 'A2', 'B1', 'B2']);
      expect((await pruneState(s))?.deleted, label).toBeUndefined();
    }
    executors = [MAIL];
  };

  it('deletes nothing when no pass ever handed it the prune: its alarm only judges', async () => {
    const s = await freshScope();
    await plant(s);
    await runAlarmPrune(s);
    expect(await handOffOf(s)).toBeUndefined();
    expect(await outbox(s)).toEqual(['A1', 'A2', 'B1', 'B2']);
    expect((await pruneState(s))?.deleted).toBeUndefined();
  });

  it('deletes nothing once a plain visit took the prune back, or the lease lapsed', () =>
    deletesNothingAfter([
      ['a plain visit', async (s) => {
        await stub(s).pruneDrainedEvents(retention(), 500, [MAIL], false);
        expect(await handOffOf(s)).toBeUndefined();
      }],
      ['a lapsed lease', (s) => runInDurableObject(scopeDo(s), (_i, state) => {
        state.storage.kv.put(OUTBOX_PRUNE_HANDOFF_KEY, { ...state.storage.kv.get<OutboxPruneHandOff>(OUTBOX_PRUNE_HANDOFF_KEY)!, leaseUntil: Date.now() - 1 });
      })],
    ]));

  it('deletes nothing once another version runs, a promote added an executor, or the clock went back', () =>
    deletesNothingAfter([
      ['another version', (s) => runInDurableObject(scopeDo(s), (_i, state) => {
        state.storage.kv.put(OUTBOX_PRUNE_HANDOFF_KEY, { ...state.storage.kv.get<OutboxPruneHandOff>(OUTBOX_PRUNE_HANDOFF_KEY)!, versionId: '01JOTHERVRSN000000000000AA' });
      })],
      ['a clock gone back', (s) => runInDurableObject(scopeDo(s), (_i, state) => {
        state.storage.kv.put(OUTBOX_PRUNE_HANDOFF_KEY, { ...state.storage.kv.get<OutboxPruneHandOff>(OUTBOX_PRUNE_HANDOFF_KEY)!, grantedAt: Date.now() + DAY });
      })],
      ['a promote', async () => {
        executors = [MAIL, { deliveryId: 'executor:sms', eventType: 'b.sent' }];
      }],
    ]));

  // #3540 (c), condition 5: `on` reaches no scope that was restored, moved away, or is not active, each its own case.
  it('deletes nothing once a restore loaded the store again, and holds no hand-over after it', () =>
    deletesNothingAfter([
      ['a restore', async (s) => {
        await host.restoreScopeLocal(s, await host.exportScopeLocal(s));
        expect(await handOffOf(s)).toBeUndefined();
      }],
    ]));

  it('deletes nothing while the scope is suspended, and refuses it a hand-over', async () => {
    await deletesNothingAfter([['suspended', suspend]]);
    const s = await freshScope();
    await plant(s);
    await suspend(s);
    expect(await take(s)).toMatchObject({ handedOver: false, reason: expect.stringMatching(/scope not active/) });
    expect(await handOffOf(s)).toBeUndefined();
  });

  it('deletes nothing once the scope is archived', () => deletesNothingAfter([['archived', deliver('archived')]]));

  // The copy refuses the call outright, as it refuses every write: the pass reads a failed call, keeps the
  // scope behind for the day, and its landing is a load, which holds no hand-over (the restore case above).
  it('takes no hand-over in a copy carried away to another store', async () => {
    executors = [MAIL];
    const s = await freshScope();
    const stamp = dumpMetaValue(await host.exportScopeLocal(s), LOAD_STAMP_KEY);
    expect(await host.wipeCarriedLocal(s, stamp, { to: 'elsewhere', at: '2026-10-10T00:00:00.000Z' })).toBe(true);
    await expect(() => take(s)).rejects.toThrow(/carried to another script/);
    expect(await handOffOf(s)).toBeUndefined();
  });

  it("grants no lease past an hour after its next prune hour, whatever the pass asks, and refuses while its alarm is overdue, saying how late", async () => {
    executors = [MAIL];
    const s = await freshScope();
    const now = Date.now();
    expect(await take(s, { leaseMs: 7 * DAY })).toEqual({ pruned: 0, handedOver: true });
    expect((await handOffOf(s))!.leaseUntil).toBe(outboxPruneHourStart(s, now) + DAY + 2 * 3_600_000);
    await runInDurableObject(scopeDo(s), (_i, state) => state.storage.put(OUTBOX_PRUNE_ALARM_KEY, { armedFor: Date.now() - 3 * DAY, ranAt: Date.now() - 4 * DAY }));
    await plant(s);
    // And an event the lake has not had for three hours, which the answer says.
    await runInDurableObject(scopeDo(s), (_i, state) => {
      state.storage.sql.exec(
        `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class)
           VALUES ('01J0000000000000000000000U', 'c.sent', 1, ?, ?, ?, 'a', 'thing', 'e3', 'none')`,
        new Date(Date.now() - 3 * 3_600_000 - 60_000).toISOString(), tenant, s,
      );
    });
    expect(await take(s)).toMatchObject({ pruned: 1, handedOver: false, reason: 'its alarm prune is overdue', lateDays: 3, undrainedHours: 3 });
    expect(await handOffOf(s)).toBeUndefined();
  });

  it('continues a lap its cap stopped at the next whole hour, and says how many days the lap has run', async () => {
    executors = [MAIL];
    const s = await freshScope();
    expect(await take(s)).toEqual({ pruned: 0, handedOver: true });
    // More superseded rows than one batch, in one statement.
    await runInDurableObject(scopeDo(s), (_i, state) => {
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
         INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, drained_at)
         SELECT printf('01J000000000000000000%05d', i), 'b.sent', 1, '2020-01-01T00:00:00.000Z', ?, ?, 'a', 'thing', 'e2', 'none', '2020-01-02T00:00:00.000Z' FROM n`,
        OUTBOX_PRUNE_BATCH + 10, tenant, s,
      );
    });
    const before = Date.now();
    await runAlarmPrune(s);
    const state = await pruneState(s);
    expect(state?.deleted).toBe(OUTBOX_PRUNE_BATCH);
    expect([outboxPruneNextHour(before), outboxPruneNextHour(Date.now())]).toContain(state!.armedFor);
    // The lap opened two days ago by its record: the next hand-over says so.
    await runInDurableObject(scopeDo(s), (_i, st) => st.storage.kv.put(OUTBOX_PRUNE_LAP_KEY, Date.now() - 2 * DAY - 1000));
    expect(await take(s)).toEqual({ pruned: 0, handedOver: true, lapDays: 2, alarmPruned: { count: OUTBOX_PRUNE_BATCH, through: expect.any(String), at: expect.any(String), upTo: OUTBOX_PRUNE_BATCH } });
  });
});

/**
 * The alarm's deletes are recorded outside the scope (#5544): kept in the scope's own storage in the delete's transaction
 * and answered by the next visit the pass makes, whichever kind, until the pass acknowledges what it recorded. It deletes by the retention the pass handed over, never a
 * shorter one, and where a delivery broker is bound only up to what it has acknowledged, on both delete paths.
 */
describe("what the scope's alarm deleted is answered to the pass, and the alarm keeps the pass's retention and the broker's mark (#3540 c)", () => {
  const reportOf = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.kv.get<{ count: number; through: string; at: string; upTo: number }>(OUTBOX_PRUNE_REPORT_KEY));
  /** A scope handed its prune, with `B0` and `B1` superseded by `B2`, taken without the call's own prune. */
  const handedScope = async () => {
    executors = [MAIL];
    const s = await freshScope();
    expect(await stub(s).takeOutboxPruneHandOff(RUNNING, DAY, retention(), 500, [MAIL], false, OUTBOX_RETENTION_DAYS)).toEqual({ pruned: 0, handedOver: true });
    await plant(s);
    return s;
  };

  it('keeps the count in the delete\'s own transaction, and answers it once to a take, with who, how many and up to when', async () => {
    const s = await handedScope();
    expect(await reportOf(s)).toBeUndefined();
    const before = Date.now();
    await runAlarmPrune(s);
    expect(await outbox(s)).toEqual(['A1', 'A2', 'B2']);
    const kept = (await reportOf(s))!;
    expect(kept.count).toBe(1);
    // Up to the cutoff the alarm deleted by: the retention it was handed, counted back from its own run.
    expect(Math.abs(Date.parse(kept.through) - (before - OUTBOX_RETENTION_DAYS * DAY))).toBeLessThan(60_000);
    // Answered without being removed: a visit whose answer is lost, or read by a control plane too old to record it, answers it again.
    expect(await take(s)).toEqual({ pruned: 0, handedOver: true, alarmPruned: kept });
    expect(await take(s)).toEqual({ pruned: 0, handedOver: true, alarmPruned: kept });
    expect(await reportOf(s)).toEqual(kept);
    // The acknowledgement removes exactly what it names, and one that arrives twice changes nothing.
    await stub(s).acknowledgeOutboxPruneReport(kept.upTo);
    await stub(s).acknowledgeOutboxPruneReport(kept.upTo);
    // Nothing left to answer, but the running total stays, so a later report goes on from it.
    expect(await reportOf(s)).toMatchObject({ count: 0, upTo: kept.upTo });
    expect((await take(s)).alarmPruned).toBeUndefined();
    // An acknowledgement heard again after more was deleted cannot remove rows it never saw.
    await plantB0(s);
    await runAlarmPrune(s);
    expect(await reportOf(s)).toMatchObject({ count: 1, upTo: kept.upTo + 1 });
    await stub(s).acknowledgeOutboxPruneReport(kept.upTo);
    expect(await reportOf(s)).toMatchObject({ count: 1, upTo: kept.upTo + 1 });
    expect((await take(s)).alarmPruned).toMatchObject({ count: 1, upTo: kept.upTo + 1 });
  });

  it('answers a grown report as the same one after a lost acknowledgement, and an old acknowledgement after a full one clears nothing newer', async () => {
    const s = await handedScope();
    await runAlarmPrune(s);
    const first = (await take(s)).alarmPruned!;
    // The acknowledgement was lost; the alarm deletes again; the report grows and keeps its base.
    await plantB0(s);
    await runAlarmPrune(s);
    const grown = (await take(s)).alarmPruned!;
    expect(grown).toMatchObject({ count: first.count + 1, upTo: first.upTo + 1 });
    await stub(s).acknowledgeOutboxPruneReport(grown.upTo);
    expect(await reportOf(s)).toMatchObject({ count: 0, upTo: grown.upTo });
    // The total never goes back: more deleted continues it, and the first acknowledgement heard late changes nothing.
    await plantB0(s);
    await runAlarmPrune(s);
    await stub(s).acknowledgeOutboxPruneReport(first.upTo);
    await stub(s).acknowledgeOutboxPruneReport(grown.upTo);
    expect(await reportOf(s)).toMatchObject({ count: 1, upTo: grown.upTo + 1 });
  });

  it('removes only the part acknowledged when the alarm deleted again between the answer and the acknowledgement', async () => {
    const s = await handedScope();
    await runAlarmPrune(s);
    const seen = (await take(s)).alarmPruned!;
    await plantB0(s);
    await runAlarmPrune(s);
    const grown = (await reportOf(s))!;
    expect(grown).toMatchObject({ count: seen.count + 1, upTo: seen.upTo + 1 });
    await stub(s).acknowledgeOutboxPruneReport(seen.upTo);
    const left = (await reportOf(s))!;
    expect(left).toMatchObject({ count: 1, upTo: seen.upTo + 1, at: grown.at, through: grown.through });
    // A repeat of the same acknowledgement takes no more of it; one naming more than was ever deleted is not believed.
    await stub(s).acknowledgeOutboxPruneReport(seen.upTo);
    await stub(s).acknowledgeOutboxPruneReport(seen.upTo + 50);
    expect(await reportOf(s)).toEqual(left);
    await stub(s).acknowledgeOutboxPruneReport(left.upTo);
    expect(await reportOf(s)).toMatchObject({ count: 0, upTo: left.upTo });
  });

  it("answers it to a plain visit too, which forgets the alarm's state, and to a compare visit, so turning the setting off loses no count", async () => {
    for (const visit of ['plain', 'compare'] as const) {
      const s = await handedScope();
      await runAlarmPrune(s);
      expect((await reportOf(s))?.count, visit).toBe(1);
      if (visit === 'plain') {
        expect(await stub(s).pruneDrainedEventsReporting(retention(), 500, [MAIL], false), visit).toEqual({ pruned: 0, alarmPruned: expect.objectContaining({ count: 1 }) });
        // What it forgot is the alarm; a marker stays so the next plain visit, with the setting off, still has the report to answer.
        expect(await pruneState(s), visit).toEqual({ armedFor: 0, stopped: true });
        expect(await stub(s).pruneDrainedEventsReporting(retention(), 500, [MAIL], false), visit).toEqual({ pruned: 0, alarmPruned: expect.objectContaining({ count: 1 }) });
        await stub(s).acknowledgeOutboxPruneReport(1);
        expect(await pruneState(s), visit).toBeUndefined();
      } else {
        const answer = await stub(s).pruneDrainedEventsCompared(retention(), 500, [MAIL], false);
        expect(answer.alarm.alarmPruned, visit).toMatchObject({ count: 1 });
        await stub(s).acknowledgeOutboxPruneReport(1);
      }
      expect(await reportOf(s), visit).toMatchObject({ count: 0 });
      // The visit took the prune back (the way from `on` to `compare` and to off): the alarm then deletes nothing.
      expect(await handOffOf(s), visit).toBeUndefined();
      await plantB0(s);
      await runAlarmPrune(s).catch(() => undefined);
      expect(await outbox(s), visit).toContain('B0');
    }
  });

  it("adds the runs of a lap, so a scope's alarm that needs two hours answers one count, up to the later cutoff", async () => {
    const s = await handedScope();
    await runInDurableObject(scopeDo(s), (_i, state) => {
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
         INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, drained_at)
         SELECT printf('01J000000000000000000%05d', i), 'b.sent', 1, '2020-01-01T00:00:00.000Z', ?, ?, 'a', 'thing', 'e2', 'none', '2020-01-02T00:00:00.000Z' FROM n`,
        OUTBOX_PRUNE_BATCH + 10, tenant, s,
      );
    });
    await runAlarmPrune(s);
    const first = (await reportOf(s))!;
    await runAlarmPrune(s);
    const second = (await reportOf(s))!;
    expect(first.count).toBeGreaterThanOrEqual(OUTBOX_PRUNE_BATCH);
    expect(second.count).toBeGreaterThan(first.count);
    expect(Date.parse(second.through)).toBeGreaterThanOrEqual(Date.parse(first.through));
    expect((await take(s)).alarmPruned).toEqual(second);
  });

  it('deletes by the retention handed over, never a shorter one, and nothing when none was handed over', async () => {
    // Two rows about one entity, the older shipped 200 days ago: a 365-day retention keeps both, the default 90 takes the older.
    const plantOld = (s: ScopeId) =>
      runInDurableObject(scopeDo(s), (_i, state) => {
        for (const [id, drained] of [['D1', 200], ['D2', 199]] as const) {
          state.storage.sql.exec(
            `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, drained_at)
               VALUES (?, 'b.sent', 1, '2020-01-01T00:00:00.000Z', ?, ?, 'a', 'thing', 'e9', 'none', ?)`,
            `01J00000000000000000000${id}`, tenant, s, new Date(Date.now() - drained * DAY).toISOString(),
          );
        }
      });
    executors = [MAIL];
    for (const [label, retentionDays, kept] of [['365 days', 365, ['D1', 'D2']], ['90 days', 90, ['D2']]] as const) {
      const s = await freshScope();
      expect(await stub(s).takeOutboxPruneHandOff(RUNNING, DAY, new Date(Date.now() - retentionDays * DAY).toISOString(), 500, [MAIL], false, retentionDays), label).toEqual({ pruned: 0, handedOver: true });
      expect((await handOffOf(s))?.retentionDays, label).toBe(retentionDays);
      await plantOld(s);
      await runAlarmPrune(s);
      expect(await outbox(s), label).toEqual(kept);
    }
    // No retention handed over: the take is refused and prunes as a plain visit; one stored without it deletes nothing.
    const refused = await freshScope();
    await plant(refused);
    expect(await take(refused, { retentionDays: undefined })).toMatchObject({ handedOver: false, reason: expect.stringMatching(/no retention/) });
    expect(await handOffOf(refused)).toBeUndefined();
    const stored = await handedScope();
    await runInDurableObject(scopeDo(stored), (_i, state) => {
      const { retentionDays: _dropped, ...without } = state.storage.kv.get<OutboxPruneHandOff>(OUTBOX_PRUNE_HANDOFF_KEY)!;
      state.storage.kv.put(OUTBOX_PRUNE_HANDOFF_KEY, without);
    });
    await runAlarmPrune(stored);
    expect(await outbox(stored)).toEqual(['A1', 'A2', 'B1', 'B2']);
  });

  it('a plain visit of a scope that never took part writes and keeps no key, even with a lap its cap left open', async () => {
    const s = await freshScope(true, false);
    await plant(s);
    const keys = () => runInDurableObject(scopeDo(s), async (_i, state) => [...(await state.storage.list({ prefix: 'substrat:outbox-prune' })).keys()]);
    expect(await keys()).toEqual([]);
    // Four rows of one entity and a cap of one: the lap stays open.
    expect(await stub(s).pruneDrainedEvents(retention(), 1, [MAIL], true)).toBe(1);
    expect(await outbox(s)).toEqual(['A1', 'A2', 'B2']);
    expect(await keys()).toEqual([]);
  });
});

/**
 * K-74 (#3540 c): with a delivery broker bound, only what it has acknowledged may go. Both new delete paths, the alarm's and
 * the take's own, carry that mark: a row past it stays, and with no mark every row stays.
 */
describe('with a delivery broker bound, the alarm and the take delete only up to what it acknowledged', () => {
  /** A scope over the broker's handoff (`SUBSTRAT_DELIVERY_HANDOFF=always`), its mark set to `mark` (null: nothing acknowledged). */
  const brokered = async (mark: string | null) => {
    slot[BROKER_FLAG] = true;
    let s: ScopeId;
    try {
      executors = [MAIL];
      s = await freshScope();
      await plant(s);
      await runInDurableObject(scopeDo(s), (_i, state) => state.storage.put(DELIVERY_HANDOFF_KEY, { tenantId: tenant, scopeId: s, ...(mark === null ? {} : { marks: { event: mark } }), due: Date.now() + 30 * DAY }));
    } finally {
      delete slot[BROKER_FLAG];
    }
    return s;
  };
  /** `B1` is prunable by the kernel's rule (`B2` supersedes it); the mark decides whether it may go. */
  const B1 = '01J00000000000000000000B1';
  const B0 = '01J00000000000000000000B0';

  it('keeps a row past the mark, and every row where nothing is acknowledged, on the alarm\'s delete and on the take\'s', async () => {
    for (const [label, mark, left] of [['a row past the mark', B0, ['A1', 'A2', 'B1', 'B2']], ['no mark', null, ['A1', 'A2', 'B1', 'B2']], ['the row at the mark', B1, ['A1', 'A2', 'B2']]] as const) {
      // The alarm's delete: handed over without the call's own prune (`due` false), then its run.
      const a = await brokered(mark);
      expect(await stub(a).takeOutboxPruneHandOff(RUNNING, DAY, retention(), 500, [MAIL], false, OUTBOX_RETENTION_DAYS), label).toMatchObject({ handedOver: true });
      await runAlarmPrune(a);
      expect(await outbox(a), `${label}, the alarm`).toEqual(left);
      // The take's own prune, in the same call.
      const t = await brokered(mark);
      expect(await take(t), `${label}, the take`).toMatchObject({ handedOver: true });
      expect(await outbox(t), `${label}, the take`).toEqual(left);
    }
  });
});
