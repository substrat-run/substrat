/**
 * A kept copy runs no schedules. A carry that finds its source changed since the export keeps that copy for
 * staff (#1722), and the scope runs where it was carried. Both copies hold the same cadence rows, so each of
 * the two things that start work by themselves is held in the kept one: the copy's own alarm, and the passes
 * of the script it is in. An erasure it owes still runs, and a copy that is released, or that the scope is
 * carried back into, works again.
 *
 * On real Durable Objects, one namespace per script, each running its schedules from the scope's own alarm.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { permissionKey, principalId, SCOPE_DUE_HOST_KEY, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { scheduleMod } from '@substrat-run/contract-tests';
import { PURGE_ALARM_KEY, SCOPE_SERVED_KEY, type PurgeAlarmState } from '../src/scope-do.js';
import { cadenceDueHost, firstDueScript } from './worker.js';
import { warmDurableObject } from './do-warmup.js';

const SCHED = scheduleMod.manifest.id;
const LONG_AGO = '2020-01-01T00:00:00.000Z';
const YEAR = 365 * 86_400_000;
const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());
const roles = [{ key: 'boss', permissions: ['due:write', 'due:read'].map((k) => permissionKey.parse(k)), source: 'vertical' as const }];

/** The script a scope leaves and the one it is carried to: the same modules, two namespaces. */
const FROM = env.CADENCE_DUE_SCOPE;
const TO = env.FIRST_DUE_SCOPE;
const from = cadenceDueHost(FROM);
const to = cadenceDueHost(TO);
const stub = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s));
const sql = (ns: DurableObjectNamespace, s: ScopeId, q: string, ...params: unknown[]) =>
  runInDurableObject(stub(ns, s), (_i, state) => state.storage.sql.exec(q, ...params).toArray());
const ticks = async (ns: DurableObjectNamespace, s: ScopeId) => Number((await sql(ns, s, 'SELECT COUNT(*) AS n FROM sched_ticks'))[0]!['n']);
const alarmAt = (ns: DurableObjectNamespace, s: ScopeId) => runInDurableObject(stub(ns, s), (_i, state) => state.storage.getAlarm());

/** Every schedule of one copy long due, and its alarm out of the way until the test fires it. */
const makeDue = async (ns: DurableObjectNamespace, s: ScopeId) => {
  await runInDurableObject(stub(ns, s), async (_i, state) => {
    await state.storage.setAlarm(Date.now() + YEAR);
    const { notBefore: _n, metAt: _m, ...held } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? { tenantId: tenant, scopeId: s };
    await state.storage.put(PURGE_ALARM_KEY, { ...held, schedules: true } as PurgeAlarmState);
    state.storage.sql.exec(`UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule'`, LONG_AGO);
  });
};
/** How many ticks one copy adds when its own alarm fires, and when its script's pass runs the schedules itself. */
const added = async (ns: DurableObjectNamespace, s: ScopeId, by: 'alarm' | 'pass') => {
  await makeDue(ns, s);
  const before = await ticks(ns, s);
  if (by === 'alarm') expect(await runDurableObjectAlarm(stub(ns, s))).toBe(true);
  else await (ns === FROM ? from : to).runDueSchedules(SCHED, tenant, s);
  return (await ticks(ns, s)) - before;
};

/** What an alarm runs of the scope's work, in order, and which of it one copy's alarm starts. */
const STEPS = ['runScopeWake', 'retryHandoff', 'runPurgeAlarm', 'runOutboxPruneAlarm'];
const stepsRun = (ns: DurableObjectNamespace, s: ScopeId) =>
  runInDurableObject(stub(ns, s), async (instance) => {
    const scope = instance as unknown as Record<string, unknown> & { alarm(): Promise<void> };
    const ran: string[] = [];
    for (const step of STEPS) scope[step] = async () => void ran.push(step);
    try {
      await scope.alarm();
    } finally {
      for (const step of STEPS) delete scope[step];
    }
    return ran;
  });

const slot = globalThis as unknown as Record<symbol, unknown>;
const HOST = Symbol.for(SCOPE_DUE_HOST_KEY);
beforeAll(async () => {
  await warmDurableObject(() => runInDurableObject(stub(FROM, scopeId.parse(ulid())), (_i, state) => state.storage.getAlarm()));
  // The vertical's own host, as `mountPlatformSurface` registers it; each class hands on its own namespace.
  slot[HOST] = (e: typeof env) => cadenceDueHost(e.CADENCE_DUE_SCOPE);
  firstDueScript().firstDue = null;
});
afterAll(() => {
  delete slot[HOST];
  delete firstDueScript().firstDue;
});

/** A scope carried from one script to the other with a write the copy missed: its source is kept. */
const carried = async () => {
  const s = scopeId.parse(ulid());
  await from.provisionScopeLocal({ tenantId: tenant, scopeId: s, owner, roles, ownerRoleKey: 'boss' });
  // The provision's own run of the schedules, so both copies hold their cadence rows.
  await from.runDueSchedules(SCHED, tenant, s);
  expect(await added(FROM, s, 'alarm')).toBe(1);
  const dump = await from.exportScopeStampedLocal(s);
  await to.restoreScopeLocal(s, dump.tables, { sourceScopeId: s, exact: true, tenantId: tenant, roles });
  await to.noteServedLocal(tenant, s);
  // The late write is the schedule's own: one more run after the export.
  expect(await added(FROM, s, 'pass')).toBe(1);
  expect(await from.wipeCarriedLocal(s, dump.loadStamp, { to: 'the-new-script', at: new Date().toISOString() }, { expectRevision: dump.revision })).toBe(false);
  expect(await from.keptCopyLocal(s)).toMatchObject({ carriedTo: 'the-new-script' });
  return s;
};

describe('a kept copy runs no schedules', () => {
  it('one schedule, due in both copies, runs where the scope is and not in the kept copy', async () => {
    const s = await carried();
    for (const by of ['alarm', 'pass'] as const) {
      expect([by, await added(TO, s, by), await added(FROM, s, by)]).toEqual([by, 1, 0]);
    }
    // Nothing the kept copy's cadence says moved, and its alarm set no next one.
    expect((await sql(FROM, s, `SELECT DISTINCT last_run_at FROM _substrat_schedule_state WHERE kind = 'schedule'`)).map((r) => r['last_run_at'])).toEqual([LONG_AGO]);
    await runDurableObjectAlarm(stub(FROM, s));
    expect(await alarmAt(FROM, s)).toBeNull();
  });

  it('every pass a script makes over its scopes leaves the kept copy alone', async () => {
    const s = await carried();
    // What a sweeper asks before it does anything else for a scope.
    expect([await from.lifecycleHeld(s), await to.lifecycleHeld(s)]).toEqual([true, false]);
    expect(await from.runDueSchedules(SCHED, tenant, s)).toMatchObject({ fired: 0, skipped: 2, lifecycleHeld: true });
    await expect(from.drainDue(tenant, s)).rejects.toThrow(/kept and runs no background work/);
    await expect(from.runDueJobs(tenant, s)).rejects.toThrow(/kept and runs no background work/);
    // A request's door is not one of them: what the copy holds is still read there.
    await expect(from.getScope(owner, tenant, s)).resolves.toBeDefined();
  });

  it('scope code that answers the lifecycle alone is held by it, as before', async () => {
    const s = scopeId.parse(ulid());
    const older = cadenceDueHost({
      idFromName: (name: string) => FROM.idFromName(name),
      get: () => ({ lifecycle: async () => answer }),
    } as unknown as DurableObjectNamespace);
    let answer: { scope: string; tenant: string; at: string } | null = null;
    expect(await older.lifecycleHeld(s)).toBe(false);
    answer = { scope: 'active', tenant: 'active', at: LONG_AGO };
    expect(await older.lifecycleHeld(s)).toBe(false);
    answer = { scope: 'suspended', tenant: 'active', at: LONG_AGO };
    expect(await older.lifecycleHeld(s)).toBe(true);
  });

  it('an erasure the kept copy owes runs on its alarm, and nothing else does', async () => {
    const s = await carried();
    await makeDue(FROM, s);
    const before = await ticks(FROM, s);
    const owes = () => runInDurableObject(stub(FROM, s), (_i, state) => state.storage.kv.get('owed-erasures') !== undefined);
    await runInDurableObject(stub(FROM, s), (instance) =>
      (instance as unknown as { oweErasures(subjects: string[], stage: undefined): void }).oweErasures([ulid()], undefined));
    expect(await owes()).toBe(true);
    const [kept, live] = [await stepsRun(FROM, s), await stepsRun(TO, s)];
    expect({ kept, live }).toEqual({ kept: [], live: STEPS });
    expect([await owes(), await ticks(FROM, s)]).toEqual([false, before]);
  });

  it('released, it is armed at once and runs what was left due', async () => {
    const s = await carried();
    expect(await added(FROM, s, 'alarm')).toBe(0);
    const before = await ticks(FROM, s);
    const marker = await from.loadMarkerLocal(s);
    // A release that is refused changes nothing.
    expect(await from.releaseKeptCopyLocal(s, 'another-revision')).toEqual({ refused: 'changed' });
    expect(await from.lifecycleHeld(s)).toBe(true);
    expect(await from.releaseKeptCopyLocal(s, marker.revision, undefined, marker.loadStamp)).toEqual({ released: true });
    // Set for now, so it may have fired already: either way the tick is made with no pass.
    await runDurableObjectAlarm(stub(FROM, s));
    await expect.poll(() => ticks(FROM, s), { timeout: 5_000 }).toBe(before + 1);
    expect([await from.lifecycleHeld(s), await added(FROM, s, 'pass')]).toEqual([false, 1]);
  });

  it('a mark without the word that the scope runs elsewhere holds nothing', async () => {
    const s = await carried();
    // As a mark stands that was set before that word was written, and it may stand on a scope's live store.
    await runInDurableObject(stub(FROM, s), (_i, state) => state.storage.kv.put(SCOPE_SERVED_KEY, tenant));
    expect(await from.keptCopyLocal(s)).not.toBeNull();
    expect([await from.lifecycleHeld(s), await added(FROM, s, 'alarm'), await added(FROM, s, 'pass')]).toEqual([false, 1, 1]);
    // The reconcile is told of it all the same, and one that reaches a copy that is held does not let it run.
    expect(await from.noteServedLocal(tenant, s)).toEqual({ noted: true, keptCopy: true });
    const other = await carried();
    expect(await from.noteServedLocal(tenant, other)).toEqual({ noted: false, keptCopy: true });
    expect([await from.lifecycleHeld(other), await added(FROM, other, 'alarm')]).toEqual([true, 0]);
  });

  it('to scope code from before that word, the empty value says the scope is not served here, and nothing fails', async () => {
    const s = await carried();
    // As that code can leave a store: its release takes the mark off and knows nothing of the word. It reads the word in
    // one place, unchanged in this code: the roster gate of the scope's own alarm, where the script has that switch on.
    await runInDurableObject(stub(TO, s), (_i, state) => state.storage.kv.put(SCOPE_SERVED_KEY, ''));
    const missing = () => runInDurableObject(stub(TO, s), (instance) => (instance as unknown as { servedNoteMissing(): boolean }).servedNoteMissing());
    expect([await missing(), await added(TO, s, 'alarm')]).toEqual([false, 1]); // the switch is off: not read
    firstDueScript().firstDue = 'alarm';
    try {
      expect([await missing(), await added(TO, s, 'alarm'), await added(TO, s, 'pass')]).toEqual([true, 0, 1]);
      // The next reconcile that reaches it writes the tenant there, as that code's does.
      expect(await to.noteServedLocal(tenant, s)).toEqual({ noted: true });
      expect([await missing(), await added(TO, s, 'alarm')]).toEqual([false, 1]);
    } finally {
      firstDueScript().firstDue = null;
    }
  });

  it('discarded, and the scope carried back into it, it runs them again', async () => {
    const s = await carried();
    const marker = await from.loadMarkerLocal(s);
    expect(await from.discardKeptCopyLocal(s, marker.revision, { to: 'the-new-script', at: new Date().toISOString() })).toEqual({ discarded: true });
    await from.restoreScopeLocal(s, (await to.exportScopeStampedLocal(s)).tables, { sourceScopeId: s, exact: true, tenantId: tenant, roles });
    await from.noteServedLocal(tenant, s);
    expect([await added(FROM, s, 'alarm'), await added(FROM, s, 'pass')]).toEqual([1, 1]);
  });
});
