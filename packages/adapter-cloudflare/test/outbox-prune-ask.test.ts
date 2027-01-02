/**
 * K-74: a scope asks the control plane for its own outbox prune, in the alarm run about to delete, over the app's door, and
 * deletes under a grant that lasts one run. The door is the test's own function (`PRUNE_ASK_DOOR`).
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pinHour, unpinHour } from './pin-hour.js';
import { PLATFORM_LAKE_PRUNE_ASK_MARK, permissionKey, principalId, scopeId, SCOPE_DUE_HOST_KEY, tenantId, type ScopeId } from '@substrat-run/contracts';
import { OUTBOX_RETENTION_DAYS, outboxPruneHour, ulid, type OutboxSubscriber } from '@substrat-run/kernel';
import { OUTBOX_PRUNE_ALARM_KEY, OUTBOX_PRUNE_HANDOFF_KEY, OUTBOX_PRUNE_REPORT_KEY, SCOPE_SERVED_DIGEST_KEY, type OutboxPruneAlarmState } from '../src/outbox-prune-alarm.js';
import { PRUNE_ASK_DOOR, purgeDueHost, ScopeDO } from './worker.js';
import { warmDurableObject } from './do-warmup.js';

const DAY = 86_400_000;
const RUNNING = '01JTESTVRSN0000000000000AA';
const MAIL: OutboxSubscriber = { deliveryId: 'executor:mail', eventType: 'a.sent' };
const KEYS = ['box:read', 'box:write'].map((k) => permissionKey.parse(k));
const host = purgeDueHost(env.PURGE_DUE_SCOPE);
const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());
const slot = globalThis as unknown as Record<symbol, unknown>;
const KEY = Symbol.for(SCOPE_DUE_HOST_KEY);

interface AskScope {
  noteServed(tenantId: unknown, executors?: readonly OutboxSubscriber[]): Promise<void>;
}
const scopeDo = (s: ScopeId) => env.PURGE_DUE_SCOPE.get(env.PURGE_DUE_SCOPE.idFromName(s));

/** What the door has been asked, and what it answers next. */
const asked: Record<string, unknown>[] = [];
let answer: (prune: Record<string, unknown>) => unknown = () => ({});
beforeAll(async () => {
  pinHour();
  slot[KEY] = (e: typeof env) => Object.assign(purgeDueHost(e.PURGE_DUE_SCOPE), { outboxExecutorSubscribers: () => [MAIL] });
  slot[PRUNE_ASK_DOOR] = (body: Record<string, unknown>) => {
    if (body.prune === undefined) return {};
    asked.push(body);
    return { pruneHandOff: answer(body.prune as Record<string, unknown>) };
  };
  await warmDurableObject(() => runInDurableObject(scopeDo(scopeId.parse(ulid())), (_i, state) => state.storage.getAlarm()));
});
afterAll(() => {
  unpinHour();
  delete slot[KEY];
  delete slot[PRUNE_ASK_DOOR];
});

/** A scope outside its own prune hour, so only its alarm can prune it; `B1` is drained long ago and prunable. Its alarm has judged once, unless `judged` is false. */
const freshScope = async (judged = true): Promise<ScopeId> => {
  let scope = scopeId.parse(ulid());
  while (outboxPruneHour(scope) === new Date().getUTCHours()) scope = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: tenant, scopeId: scope, owner, roles: [{ key: 'boxer', permissions: KEYS, source: 'vertical' }], ownerRoleKey: 'boxer' });
  if (judged) await runAlarm(scope);
  asked.length = 0;
  await runInDurableObject(scopeDo(scope), (_i, state) => {
    for (const [id, type, entity] of [['A2', 'a.sent', 'e1'], ['B1', 'b.sent', 'e2'], ['B2', 'b.sent', 'e2']]) {
      state.storage.sql.exec(
        `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, drained_at)
           VALUES (?, ?, 1, '2020-01-01T00:00:00.000Z', ?, ?, 'a', 'thing', ?, 'none', '2020-01-02T00:00:00.000Z')`,
        `01J00000000000000000000${id}`, type, tenant, scope, entity,
      );
    }
  });
  return scope;
};
const noteServed = (s: ScopeId, executors: OutboxSubscriber[] = [MAIL]) => (scopeDo(s) as unknown as AskScope).noteServed(tenant, executors);
const outbox = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.sql.exec<{ id: string }>('SELECT id FROM _substrat_outbox ORDER BY id').toArray().map((r) => r.id.slice(-2)));
const kv = <T>(s: ScopeId, key: string) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.kv.get<T>(key));
const runAlarm = async (s: ScopeId) => {
  await runInDurableObject(scopeDo(s), async (_i, state) => {
    const held = await state.storage.get<OutboxPruneAlarmState>(OUTBOX_PRUNE_ALARM_KEY);
    await state.storage.put(OUTBOX_PRUNE_ALARM_KEY, { ...held, armedFor: Date.now() - 1 });
    if ((await state.storage.getAlarm()) === null) await state.storage.setAlarm(Date.now() + 30 * DAY);
  });
  expect(await runDurableObjectAlarm(scopeDo(s))).toBe(true);
};
const grant = (extra: object = {}) => ({ granted: { versionId: RUNNING, retentionDays: OUTBOX_RETENTION_DAYS, ...extra } });

describe("a scope asks for its outbox prune (K-74)", () => {
  it('names its asking step by the mark the push route reads', () => {
    expect(typeof Reflect.get(ScopeDO.prototype, PLATFORM_LAKE_PRUNE_ASK_MARK)).toBe('function');
  });

  it('deletes in an alarm run outside the pass’s hour once the control plane grants, and the grant is spent by that run', async () => {
    asked.length = 0;
    answer = () => grant();
    const s = await freshScope();
    await noteServed(s);
    await runAlarm(s);
    expect(asked.map((a) => a.prune)).toEqual([{ versionId: RUNNING }]);
    expect(asked[0]).toMatchObject({ tenantId: tenant, scopeId: s, platformRequests: false, events: false, source: 'scope' });
    expect(await outbox(s)).toEqual(['A2', 'B2']);
    expect(await kv(s, OUTBOX_PRUNE_HANDOFF_KEY)).toBeUndefined();
    expect(await kv(s, OUTBOX_PRUNE_REPORT_KEY)).toMatchObject({ count: 1 });
  });

  it('asks only once its own alarm has judged with the subscribers it has now: until then it says it cannot', async () => {
    answer = () => grant();
    const s = await freshScope(false);
    await noteServed(s);
    await runAlarm(s);
    expect(asked.map((a) => a.prune)).toEqual([{ cannot: 'its own alarm has not judged its prune yet' }]);
    expect(await outbox(s)).toEqual(['A2', 'B1', 'B2']);
    // That run judged, so the next one asks; but not where it was judged with other subscribers.
    await runInDurableObject(scopeDo(s), async (_i, state) => {
      const held = (await state.storage.get<OutboxPruneAlarmState>(OUTBOX_PRUNE_ALARM_KEY))!;
      await state.storage.put(OUTBOX_PRUNE_ALARM_KEY, { ...held, last: { ...held.last!, digest: 'another' } });
    });
    await runAlarm(s);
    expect(asked[1]!.prune).toEqual({ cannot: expect.stringMatching(/other subscribers than it has now/) });
    await runAlarm(s);
    expect(asked[2]!.prune).toEqual({ versionId: RUNNING });
    expect(await outbox(s)).toEqual(['A2', 'B2']);
  });

  it('reports what it deleted on its next ask, and drops the report in the transaction of the delete that follows the acknowledgement', async () => {
    const s = await freshScope();
    await noteServed(s);
    answer = () => grant();
    await runAlarm(s);
    const report = (await kv<{ count: number; through: string; at: string; upTo: number }>(s, OUTBOX_PRUNE_REPORT_KEY))!;
    asked.length = 0;
    answer = () => grant({ acknowledged: { at: report.at, upTo: report.upTo } });
    await runAlarm(s);
    expect(asked[0]!.prune).toEqual({ versionId: RUNNING, report });
    // What was acknowledged is counted off it; nothing is left to report.
    expect(await kv(s, OUTBOX_PRUNE_REPORT_KEY)).toMatchObject({ count: 0, upTo: report.upTo });
  });

  it('deletes nothing, and says why, without a served digest, or with one that is not its own', async () => {
    for (const [label, note, why] of [
      ['no note', false, /noted no digest/],
      ['another subscriber set', true, /different subscribers/],
    ] as const) {
      asked.length = 0;
      answer = () => ({ refused: 'cannot' });
      const s = await freshScope();
      if (note) await noteServed(s, []);
      await runAlarm(s);
      expect(asked.map((a) => a.prune), label).toEqual([{ cannot: expect.stringMatching(why) }]);
      expect(await outbox(s), label).toEqual(['A2', 'B1', 'B2']);
    }
  });

  // A pending timer keeps the object from hibernating (and is billed as idle time), so the ask's limit is cleared on every way out.
  it('leaves no timer running after a refused ask', async () => {
    answer = () => ({ refused: 'not selected' });
    const s = await freshScope();
    await noteServed(s);
    const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
    const live = new Set<unknown>();
    let started = 0;
    const set = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      const id = (real.set as (f: () => void, m?: number, ...a: unknown[]) => unknown)(fn, ms, ...rest);
      if (ms === 15_000) {
        started += 1;
        live.add(id);
      }
      return id;
    }) as unknown as typeof setTimeout);
    const clear = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((id: unknown) => {
      live.delete(id);
      return real.clear(id as number);
    }) as typeof clearTimeout);
    const signalTimeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      asked.length = 0;
      await runAlarm(s);
      expect(asked).toHaveLength(1);
      expect(started).toBe(1);
      expect([...live]).toEqual([]);
      expect(signalTimeout).not.toHaveBeenCalled();
    } finally {
      set.mockRestore();
      clear.mockRestore();
      signalTimeout.mockRestore();
    }
  });

  it('deletes nothing when refused, when the answer names another version, or when no control plane answers it', async () => {
    for (const reply of [() => ({ refused: 'not selected' }), () => ({ granted: { versionId: 'v-other', retentionDays: OUTBOX_RETENTION_DAYS } }), () => ({})]) {
      answer = reply;
      const s = await freshScope();
      await noteServed(s);
      await runAlarm(s);
      expect(await outbox(s)).toEqual(['A2', 'B1', 'B2']);
      expect(await kv(s, OUTBOX_PRUNE_HANDOFF_KEY)).toBeUndefined();
    }
  });

  it('cannot be told to keep fewer days than the platform’s own retention', async () => {
    answer = () => grant({ retentionDays: 1 });
    const s = await freshScope();
    await noteServed(s);
    // A row drained a day ago stays, whatever the answer said.
    await runInDurableObject(scopeDo(s), (_i, state) => state.storage.sql.exec(`UPDATE _substrat_outbox SET drained_at = ? WHERE id LIKE '%B1'`, new Date(Date.now() - DAY).toISOString()));
    expect(OUTBOX_RETENTION_DAYS).toBeGreaterThan(1);
    await runAlarm(s);
    expect(await outbox(s)).toEqual(['A2', 'B1', 'B2']);
  });

  it('keeps its served digest note under its own key, for the version it runs', async () => {
    const s = await freshScope();
    await noteServed(s);
    expect(await kv(s, SCOPE_SERVED_DIGEST_KEY)).toMatchObject({ versionId: RUNNING, digest: expect.any(String) });
  });
});

