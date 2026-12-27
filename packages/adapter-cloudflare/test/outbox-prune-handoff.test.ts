/**
 * #3540 (c): the pass hands a scope its outbox prune (`takeOutboxPruneHandOff`, `LAKE_PASS_NET=on`), and the
 * scope's alarm deletes under that hand-over, with the same kernel function, while every check of it holds.
 * One of the two prunes at any time: a refused hand-over prunes in the same call, and a plain visit drops the
 * hand-over in the transaction it prunes in. The executors come from the host its vertical registers.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PLATFORM_LAKE_PRUNE_HANDOFF_MARK, permissionKey, principalId, scopeId, SCOPE_DUE_HOST_KEY, tenantId, type ScopeId } from '@substrat-run/contracts';
import { LOAD_STAMP_KEY, OUTBOX_PRUNE_BATCH, OUTBOX_RETENTION_DAYS, dumpMetaValue, outboxPruneHour, outboxPruneHourStart, ulid, type OutboxPruneHandOffAnswer, type OutboxSubscriber } from '@substrat-run/kernel';
import {
  OUTBOX_PRUNE_ALARM_KEY,
  OUTBOX_PRUNE_HANDOFF_KEY,
  OUTBOX_PRUNE_LAP_KEY,
  outboxPruneNextHour,
  type OutboxPruneAlarmState,
  type OutboxPruneHandOff,
} from '../src/outbox-prune-alarm.js';
import { purgeDueHost, ScopeDO } from './worker.js';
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
  takeOutboxPruneHandOff(versionId: string, leaseMs: number, drainedBefore: string, limit: number, executors: readonly OutboxSubscriber[], due?: boolean): Promise<OutboxPruneHandOffAnswer>;
}
const scopeDo = (s: ScopeId) => env.PURGE_DUE_SCOPE.get(env.PURGE_DUE_SCOPE.idFromName(s));
const stub = (s: ScopeId) => scopeDo(s) as unknown as HandOffScope;

let executors: OutboxSubscriber[] = [MAIL];
const slot = globalThis as unknown as Record<symbol, unknown>;
const KEY = Symbol.for(SCOPE_DUE_HOST_KEY);
beforeAll(async () => {
  slot[KEY] = (e: typeof env) => Object.assign(purgeDueHost(e.PURGE_DUE_SCOPE), { outboxExecutorSubscribers: () => executors });
  await warmDurableObject(() => runInDurableObject(scopeDo(scopeId.parse(ulid())), (_i, state) => state.storage.getAlarm()));
});
afterAll(() => {
  delete slot[KEY];
});

/** A scope whose prune hour is now, or (`inHour` false) is not: a hand-over is taken in its own hour only. */
const freshScope = async (inHour = true): Promise<ScopeId> => {
  let scope = scopeId.parse(ulid());
  while ((outboxPruneHour(scope) === new Date().getUTCHours()) !== inHour) scope = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: tenant, scopeId: scope, owner, roles: [{ key: 'boxer', permissions: KEYS, source: 'vertical' }], ownerRoleKey: 'boxer' });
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
const take = (s: ScopeId, over: { versionId?: string; leaseMs?: number; executors?: OutboxSubscriber[] } = {}) =>
  stub(s).takeOutboxPruneHandOff(over.versionId ?? RUNNING, over.leaseMs ?? DAY, retention(), 500, over.executors ?? [MAIL], true);

describe("the pass hands a scope its outbox prune, and the scope's alarm deletes under it (#3540 c)", () => {
  it('names its taking verb by the mark the push route reads', () => {
    expect(typeof Reflect.get(ScopeDO.prototype, PLATFORM_LAKE_PRUNE_HANDOFF_MARK)).toBe('function');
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
    expect(await take(s)).toEqual({ pruned: 0, handedOver: true });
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
      expect(await stub(s).takeOutboxPruneHandOff(RUNNING, DAY, retention(), 500, [MAIL], false), label).toEqual({ pruned: 0, handedOver: true });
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
    expect(await take(s)).toEqual({ pruned: 0, handedOver: true, lapDays: 2 });
  });
});
