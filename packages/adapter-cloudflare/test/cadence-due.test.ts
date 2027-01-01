/**
 * K-69 (#3540): ordinary schedules run from their scope's own alarm, on a real scope object.
 * `CadenceDueScopeDO` runs with `SUBSTRAT_CADENCE_DUE=alarm` and its sweeper bound as `SWEEPER`
 * (test/worker.ts): the sweeper's pass runs no schedule and only arms the alarm, for the last run plus
 * the cadence, and the alarm runs what is due and arms itself for the next. With the switch off
 * `purge-due.test.ts` holds that nothing here changes.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { moduleId, permissionKey, principalId, scopeId, SCOPE_DUE_HOST_KEY, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid, ulidFloor } from '@substrat-run/kernel';
import { armAlarmNoLaterThan, runAlarm } from '@substrat-run/kernel/alarm';
import { DUE_MODULE_ID, DUE_SCHEDULE, scheduleMod } from '@substrat-run/contract-tests';
import { OVERDUE_SEEN_KEY, PURGE_ALARM_KEY, SCOPE_SERVED_KEY, type PurgeAlarmState } from '../src/scope-do.js';
import { SCOPE_SWEEPER_NAME, SWEEP_NET_PREFIX, type ScopeSweeperDo, type ScopeSweepOutcome, type SweepNetMark } from '../src/scope-sweeper-do.js';
import { CADENCE_EXECUTOR_TEST, cadenceDueHost, FIRST_DUE_GRACE_MS, FIRST_DUE_NET_MODE, FIRST_DUE_NET_PULSE, firstDueScript, SCOPE_WORK_POINTS, type CadenceExecutorTestState } from './worker.js';
import { warmDurableObject } from './do-warmup.js';

const SCHED = scheduleMod.manifest.id;
const DUE = moduleId.parse(DUE_MODULE_ID);
const TICK = 'sched/tick';
const HOUR = 3_600_000;
const MINUTE = 60_000;
const DAY = 24 * HOUR;
const host = cadenceDueHost(env.CADENCE_DUE_SCOPE);
const sweeper = () => env.CADENCE_DUE_SWEEPER.get(env.CADENCE_DUE_SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as unknown as ScopeSweeperDo;
const scopeDo = (s: ScopeId) => env.CADENCE_DUE_SCOPE.get(env.CADENCE_DUE_SCOPE.idFromName(s));
const alarmAt = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.getAlarm());
const sql = (s: ScopeId, q: string, ...params: unknown[]) =>
  runInDurableObject(scopeDo(s), (_i, state) => state.storage.sql.exec(q, ...params).toArray());
const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());

/**
 * A scope provisioned by a bundle that registers no host of its own, so nothing is armed until a pass
 * hands the work over. `withHost` provisions it with the vertical's own host registered, which arms the
 * alarm at once.
 */
const freshScope = async (withHost = false) => {
  const scope = scopeId.parse(ulid());
  const hostFor = slot[KEY];
  if (!withHost) delete slot[KEY];
  try {
    await host.provisionScopeLocal({
      tenantId: tenant,
      scopeId: scope,
      owner,
      roles: [{ key: 'boss', permissions: ['due:write', 'due:read'].map((k) => permissionKey.parse(k)), source: 'vertical' }],
      ownerRoleKey: 'boss',
    });
  } finally {
    slot[KEY] = hostFor;
  }
  return scope;
};
/** The schedules of one module as the sweeper's pass asks for them. */
const pass = (s: ScopeId, module = SCHED) => host.runDueSchedules(module, tenant, s, { alarmRunsPurges: true, alarmRunsDue: true, alarmRunsCadence: true });
/** Hold the real alarm off, so workerd does not fire one armed in the past during the assertions. */
const hold = (s: ScopeId) =>
  runInDurableObject(scopeDo(s), async (_i, state) => {
    await state.storage.deleteAlarm();
    const held = await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY);
    await state.storage.put(PURGE_ALARM_KEY, { ...held, tenantId: tenant, scopeId: s, notBefore: Date.now() + 365 * DAY } satisfies PurgeAlarmState);
  });
const fire = async (s: ScopeId): Promise<boolean> => {
  await runInDurableObject(scopeDo(s), async (_i, state) => {
    const { notBefore: _gone, ...held } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
    await state.storage.put(PURGE_ALARM_KEY, held satisfies PurgeAlarmState);
    await state.storage.setAlarm(Date.now() + 365 * DAY);
  });
  return runDurableObjectAlarm(scopeDo(s));
};
const ticks = async (s: ScopeId) => Number((await sql(s, 'SELECT COUNT(*) AS n FROM sched_ticks'))[0]!['n']);
/** Every recorded run of `SCHED`'s two schedules moved to `agoMs` ago, `stagger` apart. */
const lastRan = async (s: ScopeId, agoMs: number, stagger = 0) => {
  const at = Date.now() - agoMs;
  await sql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule' AND schedule_op = ?`, new Date(at).toISOString(), TICK);
  await sql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule' AND schedule_op = 'freshness:sched.ticked'`, new Date(at + stagger).toISOString());
};
/** A scope whose pass has handed its schedules over, and whose alarm has run them once. */
const running = async () => {
  const s = await freshScope();
  await hold(s);
  expect(await pass(s)).toMatchObject({ fired: 0, skipped: 2 });
  expect(await fire(s)).toBe(true);
  return s;
};

const slot = globalThis as unknown as Record<symbol, unknown>;
const KEY = Symbol.for(SCOPE_DUE_HOST_KEY);
beforeAll(async () => {
  // The inter-file reload lands on the first call of this file (do-warmup.ts).
  await warmDurableObject(() => runInDurableObject(sweeper() as unknown as DurableObjectStub, (_i, state) => state.storage.getAlarm()));
  // The vertical's own host, as `mountPlatformSurface` registers it.
  slot[KEY] = (e: typeof env) => cadenceDueHost(e.CADENCE_DUE_SCOPE);
});
afterAll(() => {
  delete slot[KEY];
});

describe('ordinary schedules run from the scope’s own alarm (K-69)', () => {
  it('a pass runs none and arms the alarm, which runs them once and arms itself a cadence on', async () => {
    const s = await freshScope();
    await hold(s);
    // Each skip is the alarm's, which is what lets a sweeper visit the scope only as a net.
    expect(await pass(s)).toMatchObject({ fired: 0, skipped: 2, byAlarm: 2 });
    expect(await ticks(s)).toBe(0);
    expect(await alarmAt(s)).not.toBeNull();

    const before = Date.now();
    expect(await fire(s)).toBe(true);
    expect(await ticks(s)).toBe(1);
    const next = (await alarmAt(s))!;
    expect(next).toBeGreaterThanOrEqual(before + HOUR);
    expect(next).toBeLessThanOrEqual(Date.now() + HOUR);
    // Not due again: neither a pass nor an early wake runs them.
    expect((await pass(s)).fired).toBe(0);
    await fire(s);
    expect(await ticks(s)).toBe(1);
  });

  it('a pass that finds a schedule overdue and the alarm lost re-arms it, and says so (overdue)', async () => {
    const s = await running();
    await runInDurableObject(scopeDo(s), async (_i, state) => {
      const { notBefore: _n, untilPass: _u, ...held } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
      await state.storage.put(PURGE_ALARM_KEY, held satisfies PurgeAlarmState);
      await state.storage.deleteAlarm();
    });
    await lastRan(s, 2 * HOUR);
    const r = await pass(s);
    expect(r).toMatchObject({ fired: 0, byAlarm: 2 });
    // At least the first gate found the alarm unset; the second may meet the alarm the first armed.
    expect(r.overdue).toBeGreaterThan(0);
    // Set for now, it may be running as this reads, which shows none: the next one stands once it has run.
    await vi.waitFor(async () => expect((await alarmAt(s)) ?? 0).toBeGreaterThan(Date.now()), { timeout: 2_000 });
  });

  it('a pass that finds the alarm set a day after a schedule came due re-arms it, and says so (overdue)', async () => {
    const s = await running();
    await runInDurableObject(scopeDo(s), async (_i, state) => {
      // The run that met nothing due: the last run is moved two hours back below, so its `metAt` goes too.
      const { notBefore: _n, untilPass: _u, metAt: _m, ...held } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
      await state.storage.put(PURGE_ALARM_KEY, held satisfies PurgeAlarmState);
      await state.storage.setAlarm(Date.now() + DAY);
    });
    // Only the tick: the other schedule's gate then meets no work of its own due.
    await sql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule' AND schedule_op = ?`, new Date(Date.now() - 2 * HOUR).toISOString(), TICK);
    // Not lost but late: the alarm is set, a day after the work it holds.
    expect(await pass(s)).toMatchObject({ fired: 0, overdue: 1 });
    // Set for now, it may be running as this reads, which shows none: the one its run leaves stands well before the day.
    await vi.waitFor(async () => {
      const next = (await alarmAt(s)) ?? 0;
      expect(next).toBeGreaterThan(Date.now());
      expect(next).toBeLessThan(Date.now() + HOUR + 60_000);
    }, { timeout: 2_000 });
  });

  it('an arm inside the scope’s alarm run that reads the time being run as the alarm standing still sets the next one; a pass 30 s on sets it again', async () => {
    const s = await running();
    const seen = await runInDurableObject(scopeDo(s), async (instance, state) => {
      const scope = instance as unknown as { armAlarmBy(at: number, byPass: boolean): Promise<void> };
      const getAlarm = state.storage.getAlarm.bind(state.storage);
      const answering = async (time: number, body: () => Promise<void>) => {
        let once = true;
        state.storage.getAlarm = async (...a: Parameters<typeof getAlarm>) => {
          if (!once) return getAlarm(...a);
          once = false;
          return time;
        };
        try {
          await body();
        } finally {
          state.storage.getAlarm = getAlarm;
        }
      };
      await state.storage.deleteAlarm();
      // Inside the run, a read answering the time being run as the alarm standing, once (a stand-in: the runtime never
      // answers so by itself): the next work is a second away.
      const scheduledTime = Date.now() - 5;
      await answering(scheduledTime, () => runAlarm(state.storage, { scheduledTime }, () => scope.armAlarmBy(Date.now() + 1_000, false)));
      const afterRun = await getAlarm();
      // A pass 30 s on, outside a run, meeting that time still standing (the runtime has dropped it): work due now.
      await state.storage.deleteAlarm();
      await answering(Date.now() - 31_000, () => scope.armAlarmBy(Date.now(), true));
      return { afterRun, afterPass: await getAlarm() };
    });
    expect(seen.afterRun).toBeGreaterThan(Date.now());
    expect(seen.afterPass).not.toBeNull();
  });

  it('a lift of what the alarm kept for a pass is noted late where a pass answers, and not at a projection, which no pass reads', async () => {
    const s = await running();
    const noted = await runInDurableObject(scopeDo(s), async (instance, state) => {
      const scope = instance as unknown as {
        armPurgeAlarm(t: string, s: string, takesSchedules?: boolean, fromPass?: boolean, cadenceAt?: number, passAnswers?: boolean): Promise<boolean>;
      };
      const lift = async (passAnswers: boolean) => {
        const held = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
        await state.storage.put(PURGE_ALARM_KEY, { ...held, tenantId: tenant, scopeId: s, schedules: true, passDefers: true, untilPass: true } satisfies PurgeAlarmState);
        state.storage.kv.delete(OVERDUE_SEEN_KEY);
        // A projection's arm and a gate's arm alike: from a pass's word, with the hour due a second back.
        await scope.armPurgeAlarm(tenant, s, true, true, Date.now() - 1_000, passAnswers);
        return state.storage.kv.get(OVERDUE_SEEN_KEY) !== undefined;
      };
      return { projection: await lift(false), gate: await lift(true) };
    });
    expect(noted).toEqual({ projection: false, gate: true });
  });

  it('a pass that finds the alarm set in the past and never fired calls it late (overdue) and sets it again; one just due, or one whose run is in progress, is not', async () => {
    const s = await running();
    const seen = await runInDurableObject(scopeDo(s), async (instance, state) => {
      const scope = instance as unknown as { armAlarmBy(at: number, byPass: boolean): Promise<void>; alarm(): Promise<void>; runScopeWake(): Promise<void> };
      const noted = () => state.storage.kv.get(OVERDUE_SEEN_KEY) !== undefined;
      // Each arm: whether it noted the alarm late, and whether it set the alarm.
      const arm = async (): Promise<{ late: boolean; set: boolean }> => {
        state.storage.kv.delete(OVERDUE_SEEN_KEY);
        const setAlarm = state.storage.setAlarm.bind(state.storage);
        let set = false;
        state.storage.setAlarm = async (...args: Parameters<typeof setAlarm>) => {
          set = true;
          return setAlarm(...args);
        };
        try {
          await scope.armAlarmBy(Date.now(), true);
        } finally {
          state.storage.setAlarm = setAlarm;
        }
        const late = noted();
        state.storage.kv.delete(OVERDUE_SEEN_KEY);
        return { late, set };
      };
      await state.storage.setAlarm(Date.now());
      const justDue = await arm();
      // workerd stores a past time as now and its clock stands still inside a call, so the alarm a runtime
      // never delivered is what `getAlarm` reads once the clock has moved on: two minutes past.
      const getAlarm = state.storage.getAlarm.bind(state.storage);
      state.storage.getAlarm = async () => Date.now() - 2 * MINUTE;
      let stale: { late: boolean; set: boolean };
      let running: { late: boolean; set: boolean };
      try {
        stale = await arm();
        // The alarm's own run in progress, held in its wake: its next alarm is its own to set, not lost.
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        scope.runScopeWake = () => gate;
        const run = scope.alarm();
        try {
          running = await arm();
        } finally {
          release();
          await run;
          delete (scope as Partial<typeof scope>).runScopeWake;
        }
      } finally {
        state.storage.getAlarm = getAlarm;
      }
      return { justDue, stale, running };
    });
    expect(seen).toEqual({
      justDue: { late: false, set: false },
      stale: { late: true, set: true },
      running: { late: false, set: false },
    });
  });

  it('a due: event schedule whose alarm was lost is re-armed by the pass, which says so (overdue)', async () => {
    const s = await running();
    // `due/fire` handed over and run once, so it is on the event form; then a reminder makes it due.
    await hold(s);
    await pass(s, DUE);
    await fire(s);
    await hold(s);
    const stub = await host.getScope(owner, tenant, s);
    const id = ulid();
    await stub.invoke('due/add', { id, at: new Date(Date.now() - 1_000).toISOString() });
    expect(await stub.invoke('due/fires', { id })).toEqual({ fires: 0 });
    await runInDurableObject(scopeDo(s), async (_i, state) => {
      const { notBefore: _n, untilPass: _u, ...held } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
      await state.storage.put(PURGE_ALARM_KEY, held satisfies PurgeAlarmState);
      await state.storage.deleteAlarm();
    });
    expect(await pass(s, DUE)).toMatchObject({ fired: 0, byAlarm: 1, overdue: 1 });
    await vi.waitFor(async () => expect(await stub.invoke('due/fires', { id })).toEqual({ fires: 1 }), { timeout: 5_000, interval: 50 });
  });

  it('a scope provisioned with the vertical’s own host arms its alarm itself, and runs its schedules with no pass', async () => {
    const s = await freshScope(true);
    const state = await runInDurableObject(scopeDo(s), (_i, st) => st.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY));
    expect(state).toMatchObject({ tenantId: tenant, scopeId: s, schedules: true, passDefers: true });
    // Armed for now, so workerd fires it by itself: no pass and no call here runs it.
    await vi.waitFor(async () => expect(await ticks(s)).toBe(1), { timeout: 5_000, interval: 50 });
    await vi.waitFor(async () => expect(await alarmAt(s)).toBeGreaterThan(Date.now() + HOUR - MINUTE), { timeout: 5_000, interval: 50 });
    // A pass that comes later finds the work on the alarm and runs none of it.
    expect((await pass(s)).fired).toBe(0);
    expect(await ticks(s)).toBe(1);
  });

  it('a scope whose sweeper cannot say it leaves the work to scopes waits for a pass, as before', async () => {
    // A sweeper from before `leavesDueWorkToScopes`, whose pass may still run the work itself.
    // Taken off the class `defineScopeSweeperDO` returns, wherever it sits under the test's own, and put back after.
    const owner = await runInDurableObject(sweeper() as unknown as DurableObjectStub, (instance) => {
      let proto = Object.getPrototypeOf(instance) as Record<string, unknown>;
      while (!Object.prototype.hasOwnProperty.call(proto, 'leavesDueWorkToScopes')) proto = Object.getPrototypeOf(proto) as Record<string, unknown>;
      return proto;
    });
    const was = owner['leavesDueWorkToScopes'];
    delete owner['leavesDueWorkToScopes'];
    try {
      const s = await freshScope(true);
      expect(await alarmAt(s)).toBeNull();
      expect(await runInDurableObject(scopeDo(s), (_i, st) => st.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))).toBeUndefined();
      expect(await ticks(s)).toBe(0);
    } finally {
      owner['leavesDueWorkToScopes'] = was;
    }
  });

  it('schedules recorded a moment apart are run in one wake', async () => {
    const s = await running();
    await lastRan(s, HOUR, 30_000);
    await fire(s);
    expect(await ticks(s)).toBe(2);
    const [other] = await sql(s, `SELECT last_run_at FROM _substrat_schedule_state WHERE schedule_op = 'freshness:sched.ticked'`);
    expect(Date.now() - Date.parse(String(other!['last_run_at']))).toBeLessThan(MINUTE);
    // Both a whole cadence on, so the next wake is one too.
    expect(await alarmAt(s)).toBeGreaterThan(Date.now() + HOUR - MINUTE);
  });

  it('counts a wake only a cadence asked for as the cadence’s, and one with work due by event as due', async () => {
    const s = await running();
    const object = scopeDo(s).id.toString();
    const points = () =>
      ((globalThis as unknown as Record<symbol, unknown>)[SCOPE_WORK_POINTS] as { blobs: string[] }[])
        .filter((p) => p.blobs[2] === object && p.blobs[5] === 'schedule')
        .map((p) => p.blobs[7]);
    const first = points();
    expect(first.length).toBeGreaterThan(0);
    expect(new Set(first)).toEqual(new Set(['cadence']));
    // `due/fire` joins: its first run is on its cadence, and after it a reminder makes it due by event.
    await hold(s);
    await pass(s, DUE);
    await fire(s);
    expect(await sql(s, 'SELECT due_at FROM _substrat_schedule_state WHERE schedule_op = ?', DUE_SCHEDULE)).toEqual([{ due_at: 'none' }]);
    await hold(s);
    const stub = await host.getScope(owner, tenant, s);
    const id = ulid();
    await stub.invoke('due/add', { id, at: new Date(Date.now() - 1_000).toISOString() });
    const seen = points().length;
    await fire(s);
    expect(await stub.invoke('due/fires', { id })).toEqual({ fires: 1 });
    expect(new Set(points().slice(seen))).toEqual(new Set(['due']));
  });

  it('switched off, the alarm stops; switched back on, the pass arms it and the schedule runs', async () => {
    const s = await running();
    await lastRan(s, HOUR);
    await sql(s, `INSERT INTO _substrat_tuples (subject, relation, object) VALUES (?, 'switch:off', ?)`, `system:${SCHED}`, `scope:${s}`);
    await fire(s);
    expect(await ticks(s)).toBe(1);
    // Nothing armed for it, so a scope whose schedules are off is not woken for them.
    expect(await alarmAt(s)).toBeNull();
    await sql(s, `DELETE FROM _substrat_tuples WHERE relation = 'switch:off'`);
    await hold(s);
    expect((await pass(s)).fired).toBe(0);
    await fire(s);
    expect(await ticks(s)).toBe(2);
  });

  it('a run refused while the scope was held is made up after the next pass, not a whole cadence on', async () => {
    const s = await running();
    const lifecycle = (to: 'suspended' | 'active', scope: number) =>
      (scopeDo(s) as unknown as { setLifecycle(next: unknown, t: typeof tenant): Promise<unknown> }).setLifecycle(
        { scope: to, tenant: 'active', at: new Date().toISOString(), revision: { epoch: 1, scope, tenant: 0 } },
        tenant,
      );
    await lastRan(s, HOUR);
    await lifecycle('suspended', 1);
    await fire(s);
    expect(await ticks(s)).toBe(1);
    expect(await alarmAt(s)).toBeNull();

    await lifecycle('active', 2);
    expect((await pass(s)).fired).toBe(0);
    // The alarm itself, armed for now: nothing here fires it.
    await vi.waitFor(async () => expect(await ticks(s)).toBe(2), { timeout: 10_000 });
  });

  it('a due schedule the host answers for without running it waits its cadence, not a minute', async () => {
    const s = await running();
    await lastRan(s, HOUR + 1_000);
    const own = slot[KEY];
    // A host that runs none of them and gives no reason (one without the cadence switch): not held, not failed.
    slot[KEY] = (e: typeof env) =>
      Object.assign(cadenceDueHost(e.CADENCE_DUE_SCOPE), { runDueSchedules: async () => ({ fired: 0, skipped: 2, failed: 0, errors: [], runs: [] }) });
    const t = Date.now();
    try {
      await fire(s);
    } finally {
      slot[KEY] = own;
    }
    expect(await ticks(s)).toBe(1);
    expect((await alarmAt(s))!).toBeGreaterThanOrEqual(t + HOUR);
  });

  describe('a run another caller holds the claim of', () => {
    const OPS = [TICK, 'freshness:sched.ticked'];
    type Claims = {
      claimScheduleRun(o: string, ms: number): Promise<{ token: string } | null>;
      releaseScheduleRun(o: string, t: string): Promise<void>;
      recordScheduleRun(...a: unknown[]): Promise<void>;
    };
    const claims = (s: ScopeId) => scopeDo(s) as unknown as Claims;
    const record = (s: ScopeId) => runInDurableObject(scopeDo(s), async (_i, st) => ({ held: (await st.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!, at: await st.storage.getAlarm() }));
    /** The scope's alarm, run directly, with its wait lifted and its real alarm parked: only this call runs it. */
    const alarm = async (s: ScopeId) => {
      await runInDurableObject(scopeDo(s), async (_i, st) => {
        const { notBefore: _n, untilPass: _u, ...held } = (await st.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
        await st.storage.put(PURGE_ALARM_KEY, held satisfies PurgeAlarmState);
        await st.storage.deleteAlarm();
      });
      await runInDurableObject(scopeDo(s), (i) => (i as unknown as { alarm(x: unknown): Promise<void> }).alarm({ isRetry: false, retryCount: 0, scheduledTime: Date.now() }));
    };
    const switchOff = (s: ScopeId) => sql(s, `INSERT INTO _substrat_tuples (subject, relation, object) VALUES (?, 'switch:off', ?)`, `system:${DUE}`, `scope:${s}`);
    const take = async (s: ScopeId) => {
      const tokens: string[] = [];
      for (const o of OPS) tokens.push((await claims(s).claimScheduleRun(o, 15 * MINUTE))!.token);
      return tokens;
    };

    // `off`: another module's schedules are switched off on the scope, which its sweeper reports as held: the claim still says why nothing ran.
    it.each([false, true])('is asked for again after the floor’s minute, not a cadence on, when its holder ends without recording it (another module off: %s)', async (off) => {
      const s = await running();
      await lastRan(s, HOUR + 1_000);
      if (off) await switchOff(s);
      const tokens = await take(s);
      const n0 = await ticks(s);
      const t = Date.now();
      await alarm(s);
      expect(await ticks(s)).toBe(n0);
      const { held, at } = await record(s);
      // The floor, not the hour's cadence; and the record does not wait for a pass.
      expect(held.notBefore! - t).toBeLessThanOrEqual(MINUTE + 5_000);
      expect(held.untilPass).toBeUndefined();
      expect(at! - t).toBeLessThanOrEqual(MINUTE + 5_000);
      // The holder gives the claim back with no run recorded, and no pass comes: the alarm, a minute on, runs it.
      for (const [k, o] of OPS.entries()) await claims(s).releaseScheduleRun(o, tokens[k]!);
      await alarm(s);
      expect(await ticks(s)).toBe(n0 + 1);
    });

    it.each([false, true])('is next asked for at its due time when another caller ran it between the alarm’s look and its claim (another module off: %s)', async (off) => {
      const s = await running();
      await lastRan(s, HOUR + 1_000);
      if (off) await switchOff(s);
      const ran = Date.now() - 5_000;
      // The other caller's run is recorded just before the alarm takes the claim: the claim is given, the last run
      // has moved. On the class, where a call through the stub finds it, for this scope alone, and put back.
      const proto = await runInDurableObject(scopeDo(s), (instance) => Object.getPrototypeOf(instance) as Claims & Record<string, unknown>);
      const take = proto.claimScheduleRun;
      proto['claimScheduleRun'] = async function (this: Claims & { ctx: DurableObjectState }, o: string, ms: number) {
        if (this.ctx.id.name === s) await this.recordScheduleRun(o, new Date(ran).toISOString(), 'ok', 'schedule', ulid());
        return take.call(this, o, ms);
      };
      const n0 = await ticks(s);
      try {
        await alarm(s);
      } finally {
        proto['claimScheduleRun'] = take;
      }
      expect(await ticks(s)).toBe(n0);
      const { held, at } = await record(s);
      expect(held.untilPass).toBeUndefined();
      expect(at!).toBeLessThanOrEqual(ran + HOUR + 1_000);
    });

    it('leaves no wait past the next due time when the holder ran it (two alarms at that time run it once)', async () => {
      const s = await running();
      await lastRan(s, HOUR);
      const tokens = await take(s);
      const T = Date.now();
      // The skipping alarm writes its record after the holder began, and before it records its run.
      await alarm(s);
      for (const [k, o] of OPS.entries()) {
        await claims(s).recordScheduleRun(o, new Date(T).toISOString(), 'ok', 'schedule', ulid());
        await claims(s).releaseScheduleRun(o, tokens[k]!);
      }
      const { held } = await record(s);
      expect(held.notBefore!).toBeLessThan(T + HOUR);
      // At the next due time, both alarms at once: the run is made, once.
      await runInDurableObject(scopeDo(s), async (_i, st) => {
        st.storage.sql.exec(`UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule'`, new Date(Date.now() - HOUR).toISOString());
      });
      const n0 = await ticks(s);
      await Promise.all([alarm(s), alarm(s)]);
      expect(await ticks(s)).toBe(n0 + 1);
    });
  });

  // A move compares this marker to tell whether its source was written to (#1722).
  it('a pass that hands over nothing and an alarm that finds nothing due leave the load marker as it was', async () => {
    const s = await running();
    const at = await host.loadMarkerLocal(s);
    expect(at).not.toBe('unfenced');
    expect(await pass(s)).toMatchObject({ fired: 0, skipped: 2 });
    expect(await host.loadMarkerLocal(s)).toEqual(at);
    expect(await fire(s)).toBe(true);
    expect(await ticks(s)).toBe(1);
    expect(await host.loadMarkerLocal(s)).toEqual(at);
  });

  it('a copy arms nothing, and the sweeper runs the work where the bundle gives the scope no host', async () => {
    const copy = await freshScope();
    await (scopeDo(copy) as unknown as { markCopy(): Promise<boolean> }).markCopy();
    await pass(copy);
    expect(await alarmAt(copy)).toBeNull();

    const s = await freshScope();
    await sweeper().noteScope(tenant, s);
    await hold(s);
    expect('error' in (await sweeper().sweepNow())).toBe(false);
    expect(await ticks(s)).toBe(0);
    const hostFor = slot[KEY];
    delete slot[KEY];
    try {
      await fire(s);
    } finally {
      slot[KEY] = hostFor;
    }
    expect(await ticks(s)).toBe(1);
  });

  describe('executor retries (K-69)', () => {
    /** The fixture executor's state (test/worker.ts): it fails `failures` times, then delivers. */
    const executor = () => (slot[CADENCE_EXECUTOR_TEST] ??= { failures: 0, delivered: [] }) as CadenceExecutorTestState;
    const delivery = async (s: ScopeId) =>
      (await sql(s, `SELECT attempts, error, next_attempt_at FROM _substrat_deliveries WHERE consumer_module = 'executor:ticked-out'`))[0];
    const alarmState = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY));
    /**
     * What the fixture executor delivered of THIS scope's events. Its list is the isolate's, so a late
     * delivery of an earlier test's scope lands in it too: count by the scope's own event ids, never its length.
     */
    const deliveredIn = async (s: ScopeId) => {
      const ids = new Set((await sql(s, `SELECT id FROM _substrat_outbox WHERE type = 'sched.ticked'`)).map((r) => r['id']));
      return executor().delivered.filter((d) => ids.has(d));
    };
    /** Waits for the retry's row, which the drain writes after the executor has noted the event. */
    const journaled = (s: ScopeId) =>
      vi.waitFor(async () => expect(await delivery(s)).toMatchObject({ error: null }), { timeout: 5_000, interval: 50 });
    /** A handed-over scope whose alarm ran its tick, the tick's event failing its first attempt, its retry made due. */
    const retrying = async () => {
      Object.assign(executor(), { failures: 1, delivered: [] });
      const s = await freshScope();
      await hold(s);
      expect(await pass(s)).toMatchObject({ fired: 0, skipped: 2 });
      expect(await fire(s)).toBe(true);
      expect(await delivery(s)).toMatchObject({ attempts: 1, error: expect.stringMatching(/provider is down/) });
      await sql(s, `UPDATE _substrat_deliveries SET next_attempt_at = ? WHERE consumer_module = 'executor:ticked-out'`, new Date(Date.now() - 1_000).toISOString());
      return s;
    };

    it('a pass leaves a due retry to the scope’s alarm, which delivers it with no pass', async () => {
      const s = await retrying();
      // The alarm's run leaves a short wait on it; the pass drains everything until that ends.
      await runInDurableObject(scopeDo(s), async (_i, state) => {
        const { notBefore: _n, untilPass: _u, ...held } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
        await state.storage.put(PURGE_ALARM_KEY, held satisfies PurgeAlarmState);
      });
      const drained = await host.drainDue(tenant, s, { alarmRunsRetries: true });
      expect(drained.attempted).toBe(0);
      // The retries are the alarm's, the first attempts still the pass's: the scope's alarm does not own it all.
      expect(drained.alarmOwned).toBeUndefined();
      expect(await alarmState(s)).toMatchObject({ retries: true, passDefers: true });
      await journaled(s);
      expect(await deliveredIn(s)).toHaveLength(1);
      expect(await delivery(s)).toMatchObject({ attempts: 2, error: null, next_attempt_at: null });
    });

    it('a retry the alarm lost is re-armed by the drain, which says so (overdue)', async () => {
      const s = await retrying();
      // Left to the alarm already, the wait lapsed, and the alarm gone.
      await runInDurableObject(scopeDo(s), async (_i, state) => {
        const { notBefore: _n, untilPass: _u, ...held } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
        await state.storage.put(PURGE_ALARM_KEY, { ...held, retries: true } satisfies PurgeAlarmState);
        await state.storage.deleteAlarm();
      });
      expect(await host.drainDue(tenant, s, { alarmRunsRetries: true })).toMatchObject({ attempted: 0, overdue: 1 });
      await journaled(s);
      expect(await deliveredIn(s)).toHaveLength(1);
    });

    it('while a wait is open on the alarm, the pass drains the retry itself, as before', async () => {
      const s = await retrying();
      expect(await host.drainDue(tenant, s, { alarmRunsRetries: true })).toMatchObject({ attempted: 1, delivered: 1 });
      expect(await deliveredIn(s)).toHaveLength(1);
      expect((await alarmState(s))?.retries).toBeUndefined();
    });
  });

  describe('freshness checks (K-69)', () => {
    const verdict = async (s: ScopeId) =>
      (await sql(s, `SELECT last_status, last_run_at FROM _substrat_schedule_state WHERE kind = 'freshness' AND schedule_op = 'freshness:sched.ticked'`))[0];
    const alarmState = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY));
    /** The alarm's run leaves a short wait on it; cleared, as it would have lapsed. */
    const opened = (s: ScopeId) =>
      runInDurableObject(scopeDo(s), async (_i, state) => {
        const { notBefore: _n, untilPass: _u, ...held } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
        await state.storage.put(PURGE_ALARM_KEY, held satisfies PurgeAlarmState);
      });
    /** A handed-over scope whose alarm ran its tick, so `sched.ticked` was just observed and never judged. */
    const ticked = async () => {
      const s = await freshScope();
      await hold(s);
      expect(await pass(s)).toMatchObject({ fired: 0, skipped: 2 });
      expect(await fire(s)).toBe(true);
      expect(await verdict(s)).toBeUndefined();
      return s;
    };

    it('a pass leaves them to the scope’s alarm, which records them, and a commit wakes it for a stale type', async () => {
      const s = await ticked();
      await opened(s);
      expect(await host.checkFreshness(SCHED, tenant, s, { alarmRunsFreshness: true })).toEqual({ checks: [], byAlarm: true });
      expect(await alarmState(s)).toMatchObject({ freshness: { 'sched.ticked': 1 } });
      await vi.waitFor(async () => expect(await verdict(s)).toMatchObject({ last_status: 'ok' }), { timeout: 5_000, interval: 50 });
      // Next due when the one-hour window lapses (or the heartbeat, the same hour here), not sooner.
      await vi.waitFor(async () => expect(await alarmAt(s)).toBeGreaterThan(Date.now() + HOUR - 5 * MINUTE), { timeout: 5_000, interval: 50 });
      expect(await alarmAt(s)).toBeLessThanOrEqual(Date.now() + HOUR);

      // Recorded stale a moment ago, so its heartbeat is an hour off; a commit outside the alarm (a
      // pass that runs the tick itself) wakes the alarm, which finds the type fresh and says so.
      await sql(s, `UPDATE _substrat_schedule_state SET last_status = 'failed', last_run_at = ? WHERE kind = 'freshness' AND schedule_op = 'freshness:sched.ticked'`, new Date().toISOString());
      await lastRan(s, 2 * HOUR);
      await opened(s);
      expect((await host.runDueSchedules(SCHED, tenant, s)).fired).toBeGreaterThan(0);
      await vi.waitFor(async () => expect(await verdict(s)).toMatchObject({ last_status: 'ok' }), { timeout: 5_000, interval: 50 });
    });

    it('a check the alarm lost is re-armed by the pass, which says so (overdue)', async () => {
      const s = await ticked();
      await opened(s);
      expect(await host.checkFreshness(SCHED, tenant, s, { alarmRunsFreshness: true })).toEqual({ checks: [], byAlarm: true });
      await vi.waitFor(async () => expect(await verdict(s)).toMatchObject({ last_status: 'ok' }), { timeout: 5_000, interval: 50 });
      await vi.waitFor(async () => expect(await alarmAt(s)).toBeGreaterThan(Date.now() + HOUR - 5 * MINUTE), { timeout: 5_000, interval: 50 });
      // Its heartbeat came due an hour ago, and the alarm is gone.
      await sql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'freshness' AND schedule_op = 'freshness:sched.ticked'`, new Date(Date.now() - 2 * HOUR).toISOString());
      await opened(s);
      await runInDurableObject(scopeDo(s), (_i, state) => state.storage.deleteAlarm());
      expect(await host.checkFreshness(SCHED, tenant, s, { alarmRunsFreshness: true })).toEqual({ checks: [], byAlarm: true, overdue: true });
      await vi.waitFor(async () => expect(Date.parse(String((await verdict(s))!['last_run_at']))).toBeGreaterThan(Date.now() - MINUTE), { timeout: 5_000, interval: 50 });
    });

    it('while a wait is open on the alarm, the pass judges them itself, as before', async () => {
      const s = await ticked();
      const judged = await host.checkFreshness(SCHED, tenant, s, { alarmRunsFreshness: true });
      expect(judged.checks).toMatchObject([{ eventType: 'sched.ticked', outcome: 'ok' }]);
      expect(judged.byAlarm).toBeUndefined();
      expect((await alarmState(s))?.freshness).toBeUndefined();
    });
  });
});

describe('executor first attempts run from the scope’s own alarm (K-69, K-74)', () => {
  // `FirstDueScopeDO`: the classes above with `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm` and a minute's grace.
  const fdHost = cadenceDueHost(env.FIRST_DUE_SCOPE);
  const fdDo = (s: ScopeId) => env.FIRST_DUE_SCOPE.get(env.FIRST_DUE_SCOPE.idFromName(s));
  const fdSql = (s: ScopeId, q: string, ...params: unknown[]) =>
    runInDurableObject(fdDo(s), (_i, state) => state.storage.sql.exec(q, ...params).toArray());
  const fdState = (s: ScopeId) => runInDurableObject(fdDo(s), (_i, state) => state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY));
  const executor = () => (slot[CADENCE_EXECUTOR_TEST] ??= { failures: 0, delivered: [] }) as CadenceExecutorTestState;
  const attempts = async (q: (s: ScopeId, q: string, ...p: unknown[]) => Promise<Record<string, unknown>[]>, s: ScopeId, id: string) =>
    (await q(s, `SELECT attempts, error FROM _substrat_deliveries WHERE consumer_module = 'executor:ticked-out' AND event_id = ?`, id))[0];
  const deliveredTimes = (id: string) => executor().delivered.filter((d) => d === id).length;
  /** Waits for the delivery's row, which the drain writes after the executor has noted the event. */
  const journaled = (s: ScopeId, id: string) =>
    vi.waitFor(async () => expect(await attempts(fdSql, s, id)).toMatchObject({ error: null }), { timeout: 5_000, interval: 50 });
  /** Clear the short wait an alarm's run leaves, as if it had lapsed. */
  const opened = (stub: DurableObjectStub) =>
    runInDurableObject(stub, async (_i, state) => {
      const { notBefore: _n, untilPass: _u, ...held } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
      await state.storage.put(PURGE_ALARM_KEY, held satisfies PurgeAlarmState);
    });
  /**
   * A `sched.ticked` event whose operation committed and whose own tail never ran (an isolate lost
   * between the commit and the drain): a copy of the scope's tick event, `agoMs` old, with no delivery.
   */
  const lose = (stub: DurableObjectStub, agoMs: number) =>
    runInDurableObject(stub, (_i, state) => {
      const row = state.storage.sql.exec(`SELECT * FROM _substrat_outbox WHERE type = 'sched.ticked' ORDER BY id LIMIT 1`).toArray()[0]!;
      // The id minted at the event's time, as every outbox id is (#956): the first-attempt reads take id order for time order.
      const at = Date.now() - agoMs;
      const copy: Record<string, unknown> = { ...row, id: ulidFloor(at).slice(0, 10) + ulid().slice(10), occurred_at: new Date(at).toISOString() };
      const cols = Object.keys(copy);
      state.storage.sql.exec(`INSERT INTO _substrat_outbox (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map((c) => copy[c]));
      return copy['id'] as string;
    });
  /** A first-due scope handed over by a pass, whose alarm ran its tick (delivered inline, by the tail). */
  const handedOver = async () => {
    Object.assign(executor(), { failures: 0, delivered: [] });
    const s = scopeId.parse(ulid());
    // Provisioned and noted served with no host registered, as `freshScope` does: with one, each
    // projection arms the scope's alarm at once (`armDueAtProjection`). That alarm may already be
    // dispatched when the hold below deletes it, and its run can then read the state after `opened()`
    // lifts the hold, run the tick beside this helper's own run of it, and write its floor
    // (`notBefore`) after the wait below has passed: the pass in `lost()` then finds a wait open and
    // makes the attempt itself (main, run 51866590470).
    const hostFor = slot[KEY];
    delete slot[KEY];
    try {
      await fdHost.provisionScopeLocal({
        tenantId: tenant,
        scopeId: s,
        owner,
        roles: [{ key: 'boss', permissions: ['due:write', 'due:read'].map((k) => permissionKey.parse(k)), source: 'vertical' }],
        ownerRoleKey: 'boss',
      });
      // K-69: the platform's word that the scope is served here, which the switch's roster gate reads (roster-gate.test.ts).
      await fdHost.noteServedLocal(tenant, s);
    } finally {
      slot[KEY] = hostFor;
    }
    await runInDurableObject(fdDo(s), async (_i, state) => {
      await state.storage.deleteAlarm();
      const held = await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY);
      await state.storage.put(PURGE_ALARM_KEY, { ...held, tenantId: tenant, scopeId: s, notBefore: Date.now() + 365 * DAY } satisfies PurgeAlarmState);
    });
    await fdHost.runDueSchedules(SCHED, tenant, s, { alarmRunsPurges: true, alarmRunsDue: true, alarmRunsCadence: true });
    await opened(fdDo(s));
    await runInDurableObject(fdDo(s), (_i, state) => state.storage.setAlarm(Date.now() + 365 * DAY));
    expect(await runDurableObjectAlarm(fdDo(s))).toBe(true);
    // This scope's own tick, once. The executor's list is the isolate's, so a late delivery of another scope's
    // event (an earlier test's tail or alarm) may sit in it: never count its length.
    const ticks = await fdSql(s, `SELECT id FROM _substrat_outbox WHERE type = 'sched.ticked'`);
    expect(ticks).toHaveLength(1);
    await journaled(s, ticks[0]!['id'] as string);
    expect(deliveredTimes(ticks[0]!['id'] as string)).toBe(1);
    await opened(fdDo(s));
    // The state every first-attempt test starts from: no wait open on the alarm (`notBefore`), which is what
    // sends a pass to its own path (`leavesExecutorRetries`), and the alarm out of reach, so none runs under it.
    await vi.waitFor(async () => {
      const held = await runInDurableObject(fdDo(s), (_i, state) => state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY));
      expect(held?.notBefore).toBeUndefined();
    });
    await runInDurableObject(fdDo(s), (_i, state) => state.storage.setAlarm(Date.now() + 365 * DAY));
    return s;
  };
  /**
   * What a pass's choice rests on, read from inside the scope: the held alarm record (its `notBefore`,
   * `retries`, `firstAttempts`), the armed alarm, the clock, whether the scope has a due host, and each
   * delivery row. For an assertion's message, so a failure names the state behind it.
   */
  const passState = (s: ScopeId) =>
    runInDurableObject(fdDo(s), async (_i, state) => ({
      now: Date.now(),
      alarm: await state.storage.getAlarm(),
      held: (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null,
      dueHost: typeof (globalThis as unknown as Record<symbol, unknown>)[Symbol.for('substrat.scope-due-host')],
      deliveries: state.storage.sql.exec(`SELECT event_id, consumer_module, attempts, next_attempt_at, error FROM _substrat_deliveries`).toArray(),
    }));
  const fireFd = async (s: ScopeId) => {
    await opened(fdDo(s));
    await runInDurableObject(fdDo(s), (_i, state) => state.storage.setAlarm(Date.now() + 365 * DAY));
    return runDurableObjectAlarm(fdDo(s));
  };

  it('a pass leaves a first attempt the tail missed to the alarm, which makes it once, with no pass', async () => {
    const s = await handedOver();
    const lost = await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
    // Retries and first attempts both the alarm's: the pass read nothing, and says the alarm owns it. This
    // pass hands the attempt over: the alarm never held it, so its arm is no repair of a lost alarm.
    const handing = await fdHost.drainDue(tenant, s, { alarmRunsRetries: true });
    expect(handing).toMatchObject({ attempted: 0, alarmOwned: true });
    expect(handing.overdue).toBeUndefined();
    expect(await fdState(s)).toMatchObject({ retries: true, firstAttempts: { 'executor:ticked-out': 'sched.ticked' } });
    await journaled(s, lost);
    expect(deliveredTimes(lost)).toBe(1);
    expect(await attempts(fdSql, s, lost)).toMatchObject({ attempts: 1, error: null });
    // The pass beside it still reads none, and the alarm's next run has nothing left to make.
    expect((await fdHost.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
    await fireFd(s);
    expect(deliveredTimes(lost)).toBe(1);
  });

  it('callers that overlap on one first attempt run its handler once, and none repeats it after (a wait open on the alarm sends the pass to it)', async () => {
    const s = await handedOver();
    const fresh = await lose(fdDo(s), 0);
    // A wait open on the alarm: the pass drains the delivery itself (`leavesExecutorRetries`), young as it is.
    await runInDurableObject(fdDo(s), async (_i, state) => {
      const held = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
      await state.storage.put(PURGE_ALARM_KEY, { ...held, notBefore: Date.now() + 3_600_000 } satisfies PurgeAlarmState);
    });
    // The operation's tail and the pass, in flight together: the journal row is written after the handler ran.
    await Promise.all([fdHost.drainDue(tenant, s), fdHost.drainDue(tenant, s, { alarmRunsRetries: true })]);
    expect(deliveredTimes(fresh)).toBe(1);
    await fdHost.drainDue(tenant, s);
    expect(deliveredTimes(fresh)).toBe(1);
  });

  it('a first attempt younger than the grace is its tail’s: the alarm waits for it, and never repeats it', async () => {
    const s = await handedOver();
    const fresh = await lose(fdDo(s), 0);
    const before = await passState(s);
    const passed = await fdHost.drainDue(tenant, s, { alarmRunsRetries: true });
    // CI run 51672953987 failed here (`attempted` 1) in 75 ms, so not by the clock, and the state behind the
    // pass's choice was not kept: a failure now says it.
    expect(passed.attempted, passed.attempted === 0 ? '' : `the pass took the first attempt itself; state before it: ${JSON.stringify(before)}; after: ${JSON.stringify(await passState(s))}; fresh=${fresh}`).toBe(0);
    // Armed for the event plus the grace, not at once.
    const armed = await runInDurableObject(fdDo(s), (_i, state) => state.storage.getAlarm());
    expect(armed).toBeGreaterThan(Date.now() + FIRST_DUE_GRACE_MS - 10_000);
    // The alarm fires while the tail is still in flight, for an older event that is due: it makes that
    // one, and leaves the fresh one alone.
    const old = await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
    await fireFd(s);
    expect(deliveredTimes(old)).toBe(1);
    expect(deliveredTimes(fresh)).toBe(0);
    expect(await attempts(fdSql, s, fresh)).toBeUndefined();
    // The tail lands (the operation's own drain reads every due delivery)…
    expect(await fdHost.drainDue(tenant, s)).toMatchObject({ attempted: 1, delivered: 1 });
    // …and once the grace has passed the alarm finds nothing more to make.
    await fdSql(s, `UPDATE _substrat_outbox SET occurred_at = ? WHERE id = ?`, new Date(Date.now() - 2 * FIRST_DUE_GRACE_MS).toISOString(), fresh);
    await fireFd(s);
    expect(deliveredTimes(fresh)).toBe(1);
  });

  describe('a first attempt that stays undelivered', () => {
    /** The vertical's host, its drain failing as long as `failing.on` (a drain that throws answers no `drained`). */
    const failing = { on: true, inject: null as null | (() => Promise<unknown>) };
    let real: unknown;
    beforeAll(() => {
      real = slot[KEY];
      slot[KEY] = (e: typeof env) =>
        Object.assign((real as (e: typeof env) => ReturnType<typeof cadenceDueHost>)(e), {
          drainDue: async (...a: unknown[]) => {
            if (failing.on) {
              const inject = failing.inject;
              failing.inject = null;
              await inject?.();
              throw new Error('the drain fails');
            }
            return (real as (e: typeof env) => ReturnType<typeof cadenceDueHost>)(e).drainDue(...(a as Parameters<ReturnType<typeof cadenceDueHost>['drainDue']>));
          },
        });
    });
    afterAll(() => {
      slot[KEY] = real;
    });
    /** Let the back-off the last wake set lapse, as the clock would: the next wake is then a real one. */
    const lapse = (s: ScopeId) =>
      runInDurableObject(fdDo(s), async (_i, state) => {
        const held = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
        if (held.firstBackoff) await state.storage.put(PURGE_ALARM_KEY, { ...held, firstBackoff: { ...held.firstBackoff, until: 0 } } satisfies PurgeAlarmState);
      });
    const armedIn = async (s: ScopeId) => ((await runInDurableObject(fdDo(s), (_i, state) => state.storage.getAlarm())) ?? Infinity) - Date.now();
    /**
     * A first attempt the alarm has missed once: the pass leaves it to the alarm, armed for its grace,
     * which has passed, so workerd runs it at once. That run is the first miss, and it is waited for
     * here: a test's own `fireFd` racing it would count one miss or two by timing.
     */
    const lost = async () => {
      failing.on = false;
      const s = await handedOver();
      const id = await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
      failing.on = true;
      await fdHost.drainDue(tenant, s, { alarmRunsRetries: true }); // the pass leaves it to the alarm
      await vi.waitFor(async () => expect((await fdState(s))?.firstBackoff).toMatchObject({ misses: 1 }), { timeout: 5_000, interval: 20 });
      return { s, id };
    };

    it('a pass during the back-off does not call the alarm lost: its run met the attempt and chose to wait', async () => {
      const { s } = await lost();
      // The run's own short wait lapsed, as the clock would; the alarm is set for the back-off, minutes after the attempt.
      await opened(fdDo(s));
      expect(await armedIn(s)).toBeGreaterThan(60_000);
      expect((await fdHost.drainDue(tenant, s, { alarmRunsRetries: true })).overdue).toBeUndefined();
    });

    it('backs off, bounded: a day of it is a few dozen wakes, not one a minute', async () => {
      const { s } = await lost();
      // lost()'s own miss is the first back-off: measure it before the loop adds more.
      const delays: number[] = [await armedIn(s)];
      let simulated = delays[0]!;
      while (simulated < 24 * 60 * 60_000 && delays.length < 200) {
        await lapse(s);
        await fireFd(s);
        const wait = await armedIn(s);
        delays.push(wait);
        simulated += wait;
      }
      // One wake a minute would be 1 440 of them; the 200 above is only the loop's own stop.
      expect(delays.length).toBeLessThanOrEqual(30);
      expect(delays[0]).toBeGreaterThan(90_000);
      delays.forEach((d, i) => i > 0 && expect(d + 2_000).toBeGreaterThanOrEqual(delays[i - 1]!));
      expect(Math.max(...delays)).toBeLessThanOrEqual(60 * 60_000 + 5_000);
      expect(delays.at(-1)).toBeGreaterThan(55 * 60_000);
    });

    it('a success resets it, and a delivery then is the attempt it was', async () => {
      const { s, id } = await lost();
      expect(deliveredTimes(id)).toBe(0);
      failing.on = false;
      await lapse(s);
      await fireFd(s);
      expect(deliveredTimes(id)).toBe(1);
      expect((await fdState(s))?.firstBackoff).toBeUndefined();
    });

    it('an event committed while the failing drain runs is not waited on past its own grace', async () => {
      const { s } = await lost();
      // Its commit lands inside the alarm's own drain, where no commit arms anything (`#purgeAlarmRunning`).
      failing.inject = () => lose(fdDo(s), 0);
      await lapse(s);
      await fireFd(s);
      // The newest event is due a grace after itself: the alarm is armed for that, not for the back-off.
      expect(await armedIn(s)).toBeLessThanOrEqual(FIRST_DUE_GRACE_MS + 2_000);
    });

    it('a newer event that fails during a back-off extends it, not the 60 s floor', async () => {
      const { s } = await lost();
      await lapse(s);
      await fireFd(s);
      const held = (await fdState(s))!.firstBackoff!;
      expect(held.misses).toBe(2);
      // A newer first attempt falls due while the back-off holds: the run it wakes makes it, and it fails too.
      await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
      await fireFd(s);
      const after = (await fdState(s))!.firstBackoff!;
      expect(after.misses).toBe(3);
      expect(after.newest > held.newest).toBe(true);
      expect(await armedIn(s)).toBeGreaterThan(7 * 60_000); // 8 minutes, not the minute's floor
    });

    it('a scope the roster gate holds counts no miss, starts no back-off, and a commit does not clear one', async () => {
      const { s } = await lost();
      const before = (await fdState(s))!.firstBackoff!;
      expect(before.misses).toBe(1);
      // The platform's word that the scope is served here goes missing: the alarm acts on nothing.
      await runInDurableObject(fdDo(s), (_i, state) => state.storage.kv.delete(SCOPE_SERVED_KEY));
      await lose(fdDo(s), 0);
      await runInDurableObject(fdDo(s), (i) => (i as unknown as { noteFirstAttemptDue(): Promise<void> }).noteFirstAttemptDue());
      expect((await fdState(s))?.firstBackoff).toEqual(before); // the commit's note did not clear it
      await lapse(s);
      await fireFd(s);
      expect(await fdState(s)).toBeUndefined(); // the held alarm drops its record: no miss, no new back-off
    });

    it('a new intent is never made to wait: it clears the back-off and arms the grace after itself', async () => {
      const { s } = await lost();
      await lapse(s);
      await fireFd(s);
      expect((await fdState(s))?.firstBackoff).toMatchObject({ misses: 2 });
      expect(await armedIn(s)).toBeGreaterThan(FIRST_DUE_GRACE_MS); // 4 minutes out, past the grace
      await lose(fdDo(s), 0);
      await runInDurableObject(fdDo(s), (i) => (i as unknown as { noteFirstAttemptDue(): Promise<void> }).noteFirstAttemptDue());
      expect((await fdState(s))?.firstBackoff).toBeUndefined();
      expect(await armedIn(s)).toBeLessThanOrEqual(FIRST_DUE_GRACE_MS + 2_000);
    });
  });

  /**
   * The run a hand-over started has re-armed the alarm for later, and the short wait it opened after its
   * run (`notBefore`, during which a pass drains the scope itself) is over, as it is a minute on.
   */
  const settled = async (s: ScopeId) => {
    await vi.waitFor(
      async () => {
        const at = await runInDurableObject(fdDo(s), (_i, state) => state.storage.getAlarm());
        expect(at).toBeGreaterThan(Date.now() + 60_000);
      },
      { timeout: 5_000, interval: 50 },
    );
    await runInDurableObject(fdDo(s), async (_i, state) => {
      const { notBefore: _over, ...held } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
      await state.storage.put(PURGE_ALARM_KEY, held satisfies PurgeAlarmState);
    });
  };

  it('with the sweeper’s net on, a lost alarm is re-armed by the net’s visit, and the alarm, late and then again, makes the attempt once', async () => {
    const s = await handedOver();
    const net = env.FIRST_DUE_NET_SWEEPER.get(env.FIRST_DUE_NET_SWEEPER.idFromName(ulid())) as unknown as DurableObjectStub & ScopeSweeperDo;
    const netPass = async () => {
      const outcome: ScopeSweepOutcome = await net.sweepNow();
      if ('error' in outcome) throw new Error(`pass sank whole: ${outcome.error}`);
      return outcome.net;
    };
    await net.noteScope(tenant, s);
    // The scope's alarm holds every kind of its work, so the visit marks it for the net.
    expect(await netPass()).toMatchObject({ mode: 'on', proven: 1 });
    // The run the visit's hand-over armed ends first: while one runs, an unset alarm is not a lost one.
    await settled(s);
    // The operation's tail is lost, and so is the alarm that would make its first attempt.
    const lost = await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
    await runInDurableObject(fdDo(s), (_i, state) => state.storage.deleteAlarm());
    // Inside the net, the pass leaves the scope alone: the attempt waits, it is not lost.
    expect(await netPass()).toMatchObject({ skipped: 1 });
    expect(deliveredTimes(lost)).toBe(0);
    expect(await attempts(fdSql, s, lost)).toBeUndefined();
    // The net comes due. Its visit makes no attempt itself and re-arms the alarm, which makes it, late.
    await runInDurableObject(net as unknown as DurableObjectStub, async (_i, state) => {
      const mark = (await state.storage.get<SweepNetMark>(`${SWEEP_NET_PREFIX}${s}`))!;
      await state.storage.put(`${SWEEP_NET_PREFIX}${s}`, { ...mark, at: Date.now() - 1 } satisfies SweepNetMark);
    });
    // The visit found the attempt overdue with no alarm for it: said, and the scope is not marked.
    expect(await netPass()).toMatchObject({ skipped: 0, proven: 0, overdue: 1, overdueScopes: [s] });
    await journaled(s, lost);
    expect(deliveredTimes(lost)).toBe(1);
    // The alarm once more, and a pass beside it: nothing is made twice.
    await fireFd(s);
    expect((await fdHost.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
    expect(deliveredTimes(lost)).toBe(1);
    expect(await attempts(fdSql, s, lost)).toMatchObject({ attempts: 1, error: null });
  });

  it('compared, the visit the net would have left that re-armed a lost alarm is counted missed', async () => {
    slot[FIRST_DUE_NET_MODE] = 'compare';
    try {
      const s = await handedOver();
      const net = env.FIRST_DUE_NET_SWEEPER.get(env.FIRST_DUE_NET_SWEEPER.idFromName(ulid())) as unknown as DurableObjectStub & ScopeSweeperDo;
      const netPass = async () => {
        const outcome: ScopeSweepOutcome = await net.sweepNow();
        if ('error' in outcome) throw new Error(`pass sank whole: ${outcome.error}`);
        return outcome.net;
      };
      await net.noteScope(tenant, s);
      expect(await netPass()).toMatchObject({ mode: 'compare', proven: 1, missed: 0 });
      await settled(s); // the run the visit's hand-over armed ends first, as above
      // A visit inside the net with nothing lost: one `on` would have left, rightly.
      expect(await netPass()).toMatchObject({ mode: 'compare', wouldSkip: 1, missed: 0, overdue: 0 });
      const lost = await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
      await runInDurableObject(fdDo(s), (_i, state) => state.storage.deleteAlarm());
      // Inside the net: `on` would have left this visit out, and it is the one that re-arms the alarm.
      expect(await netPass()).toMatchObject({ wouldSkip: 1, missed: 1, missedScopes: [s], overdue: 1 });
      await journaled(s, lost);
      expect(deliveredTimes(lost)).toBe(1);
    } finally {
      delete slot[FIRST_DUE_NET_MODE];
    }
  });

  describe('compared, then on, through what moves the net (K-69)', () => {
    afterEach(() => {
      delete slot[FIRST_DUE_NET_MODE];
      for (const key of Object.keys(firstDueScript())) delete (firstDueScript() as Record<string, unknown>)[key];
    });
    let revision = 0;
    const lifecycle = (tenantStatus: 'active' | 'suspended') => {
      revision += 1;
      return { scope: 'active' as const, tenant: tenantStatus, at: new Date().toISOString(), revision: { epoch: 0, scope: revision, tenant: revision } } as Parameters<typeof fdHost.setLifecycleLocal>[1];
    };
    /** A first-due scope the net would leave, in `mode`, with its hand-over's own run finished. */
    const provenIn = async (mode: 'compare' | 'on') => {
      slot[FIRST_DUE_NET_MODE] = mode;
      const s = await handedOver();
      const net = env.FIRST_DUE_NET_SWEEPER.get(env.FIRST_DUE_NET_SWEEPER.idFromName(ulid())) as unknown as DurableObjectStub & ScopeSweeperDo;
      const netPass = async () => {
        const outcome: ScopeSweepOutcome = await net.sweepNow();
        if ('error' in outcome) throw new Error(`pass sank whole: ${outcome.error}`);
        return outcome.net!;
      };
      await net.noteScope(tenant, s);
      expect(await netPass()).toMatchObject({ proven: 1 });
      await settled(s);
      return { s, net, netPass };
    };
    /**
     * Work of every kind the scope's alarm holds, made due as it is in use: a reminder (`due: 'event'`)
     * added by an operation, a first attempt whose operation's tail was lost after its commit armed the
     * alarm for it, and the hourly schedules with their freshness check, their hour come round.
     */
    const workDue = async (s: ScopeId) => ({ ...(await hourDue(s)), ...(await appWork(s)) });
    /** The hourly schedules' hour come round: the alarm their last run armed fires now. */
    const hourDue = async (s: ScopeId) => {
      const ticked = Number((await fdSql(s, 'SELECT COUNT(*) AS n FROM sched_ticks'))[0]!['n']);
      await fdSql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule' AND schedule_op IN (?, 'freshness:sched.ticked')`, new Date(Date.now() - HOUR - 1_000).toISOString(), TICK);
      await runInDurableObject(fdDo(s), async (_i, state) => {
        const at = await state.storage.getAlarm();
        if (at === null || at > Date.now()) await state.storage.setAlarm(Date.now());
      });
      return { ticked };
    };
    /** What the app's operations make due: a reminder, and a first attempt whose tail was lost after its commit armed the alarm. */
    const appWork = async (s: ScopeId) => {
      const stub = await fdHost.getScope(owner, tenant, s);
      const reminder = ulid();
      await stub.invoke('due/add', { id: reminder, at: new Date(Date.now() - 1_000).toISOString() });
      const lost = await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
      await runInDurableObject(fdDo(s), (i) => (i as unknown as { noteFirstAttemptDue(): Promise<void> }).noteFirstAttemptDue());
      return { stub, reminder, lost };
    };
    /** That work, each kind made once, by whatever made it. */
    const doneOnce = async ({ stub, reminder, lost, ticked }: Awaited<ReturnType<typeof workDue>>, s: ScopeId) => {
      await vi.waitFor(
        async () => {
          expect(deliveredTimes(lost)).toBe(1);
          expect(await stub.invoke('due/fires', { id: reminder })).toEqual({ fires: 1 });
          expect(Number((await fdSql(s, 'SELECT COUNT(*) AS n FROM sched_ticks'))[0]!['n'])).toBe(ticked + 1);
        },
        { timeout: 5_000, interval: 50 },
      );
    };
    const notDone = async ({ stub, reminder, lost, ticked }: Awaited<ReturnType<typeof workDue>>, s: ScopeId) => {
      expect(deliveredTimes(lost)).toBe(0);
      expect(await stub.invoke('due/fires', { id: reminder })).toEqual({ fires: 0 });
      expect(Number((await fdSql(s, 'SELECT COUNT(*) AS n FROM sched_ticks'))[0]!['n'])).toBe(ticked);
    };
    const netDue = (net: DurableObjectStub, s: ScopeId) =>
      runInDurableObject(net, async (_i, state) => {
        const mark = (await state.storage.get<SweepNetMark>(`${SWEEP_NET_PREFIX}${s}`))!;
        await state.storage.put(`${SWEEP_NET_PREFIX}${s}`, { ...mark, at: Date.now() - 1 } satisfies SweepNetMark);
      });

    /**
     * Every write one object makes from here on, per table, into a tally the test reads back: each SQL
     * statement's `rowsWritten` (index entries included) under the table it names, and each key a storage
     * `put` or `delete` touches, and each `setAlarm`, under `kv` and `alarm`. Installed on the object's own
     * storage, so the writes an RPC into it makes later are counted too.
     */
    const TALLY = Symbol.for('substrat.test.write-tally');
    const tallied = (stub: DurableObjectStub, name: string) =>
      runInDurableObject(stub, (_i, state) => {
        const tallies = ((globalThis as Record<symbol, Record<string, Record<string, number>>>)[TALLY] ??= {});
        const tally = (tallies[name] = {} as Record<string, number>);
        const add = (table: string, n: number) => {
          if (n > 0) tally[table] = (tally[table] ?? 0) + n;
        };
        const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
        const sql = state.storage.sql as unknown as { exec: (q: string, ...b: unknown[]) => { rowsWritten: number } };
        const exec = sql.exec.bind(sql);
        sql.exec = (q, ...b) => {
          const cursor = exec(q, ...b);
          const table = /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM|REPLACE\s+INTO)\s+(\w+)/i.exec(q)?.[1];
          // Read once the statement has run: a cursor counts its rows as they are stepped.
          if (table) queueMicrotask(() => add(table, cursor.rowsWritten));
          return cursor;
        };
        for (const method of ['put', 'delete'] as const) {
          const original = storage[method]!.bind(state.storage);
          storage[method] = (key: unknown, ...rest: unknown[]) => {
            add('kv', typeof key === 'string' ? 1 : Array.isArray(key) ? key.length : Object.keys(key as object).length);
            return original(key, ...rest);
          };
        }
        const setAlarm = storage['setAlarm']!.bind(state.storage);
        storage['setAlarm'] = (...a: unknown[]) => {
          add('alarm', 1);
          return setAlarm(...a);
        };
      });
    const tallyOf = (name: string) => ({ ...(globalThis as Record<symbol, Record<string, Record<string, number>>>)[TALLY]?.[name] });

    /**
     * The budget: what one idle pass over a proven scope writes, per table, counted as `tallied` counts. A visit
     * in the pulse window reports the scope's pulse: 3 rows of `_substrat_platform_requests` (the queued
     * report, index entries included) and 1 of `_substrat_meta`. A visit outside it writes nothing. The net
     * adds one key in the sweeper's own storage (`kv`) at each visit that proves the scope, which `on` makes
     * once per net interval (twenty minutes, so about 72 a day per scope). A pass the net leaves the scope in
     * writes nothing. Every pass re-arms the sweeper's own alarm, which is no row. A failure names the table
     * that moved.
     */
    it.each([
      ['compare, in the pulse window, mark held', 'compare', true, false, { _substrat_platform_requests: 3, _substrat_meta: 1 }, { alarm: 1 }],
      ['compare, outside the pulse window', 'compare', false, false, {}, { alarm: 1 }],
      ['on, the scope left', 'on', true, false, {}, { alarm: 1 }],
      ['on, the net due: visited and marked again', 'on', true, true, { _substrat_platform_requests: 3, _substrat_meta: 1 }, { kv: 1, alarm: 1 }],
    ] as const)('budget: one idle pass, %s, writes per table what it did', async (_name, mode, pulse, due, scopeRows, netRows) => {
      const { s, net, netPass } = await provenIn(mode);
      if (due) await netDue(net as unknown as DurableObjectStub, s);
      await tallied(fdDo(s), `scope-${_name}`);
      await tallied(net, `net-${_name}`);
      (globalThis as Record<symbol, unknown>)[FIRST_DUE_NET_PULSE] = pulse;
      try {
        await netPass();
      } finally {
        delete (globalThis as Record<symbol, unknown>)[FIRST_DUE_NET_PULSE];
      }
      expect({ scope: tallyOf(`scope-${_name}`), net: tallyOf(`net-${_name}`) }).toEqual({ scope: scopeRows, net: netRows });
    });

    it.each(['compare', 'on'] as const)('%s: a retry due while a new version is served is made exactly once', async (mode) => {
      const { s, netPass } = await provenIn(mode);
      Object.assign(executor(), { failures: 1, delivered: [] });
      // A first attempt the tail missed, made by the alarm and failed: its retry is written.
      const id = await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
      await fireFd(s);
      expect(await attempts(fdSql, s, id)).toMatchObject({ attempts: 1, error: expect.stringMatching(/provider is down/) });
      // The retry comes due, its alarm with it, and the version changes under it: a promote serves new code.
      await fdSql(s, `UPDATE _substrat_deliveries SET next_attempt_at = ? WHERE consumer_module = 'executor:ticked-out' AND event_id = ?`, new Date(Date.now() - 1_000).toISOString(), id);
      await runInDurableObject(fdDo(s), (_i, state) => state.storage.setAlarm(Date.now()));
      firstDueScript().version = `v-${ulid().toLowerCase()}`;
      // The new version's mark does not hold, so the pass visits; whichever of it and the alarm makes the retry, once.
      const visited = await netPass();
      expect(visited.skipped).toBe(0);
      await journaled(s, id);
      expect(deliveredTimes(id)).toBe(1);
      expect(await attempts(fdSql, s, id)).toMatchObject({ attempts: 2, error: null });
      // Neither a later pass, the alarm, nor an operation's own drain (which reads every due delivery) makes it again.
      await netPass();
      await fireFd(s);
      expect((await fdHost.drainDue(tenant, s)).attempted).toBe(0);
      expect(deliveredTimes(id)).toBe(1);
    });

    it.each(['compare', 'on'] as const)('%s: a promote moves the version, so the next pass visits the scope, and work its alarm holds is not lost', async (mode) => {
      const { s, netPass } = await provenIn(mode);
      firstDueScript().version = `v-${ulid().toLowerCase()}`;
      const work = await workDue(s);
      // Visited though the old version's mark is still there; the work came due after the promote with its alarm
      // armed, so the visit finds nothing lost.
      const visited = await netPass();
      expect(visited).toMatchObject({ overdue: 0, ...(mode === 'compare' ? { wouldSkip: 0, missed: 0 } : { skipped: 0 }) });
      expect(visited.repaired).toBeUndefined();
      await doneOnce(work, s);
    });

    it.each(['promote', 'reconcile'] as const)('on: a loss while the net left the scope is the net’s, though a %s ended its mark before the visit', async (what) => {
      const { s, net, netPass } = await provenIn('on');
      const lost = await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
      await runInDurableObject(fdDo(s), (_i, state) => state.storage.deleteAlarm());
      expect(await netPass()).toMatchObject({ skipped: 1 });
      expect(deliveredTimes(lost)).toBe(0);
      if (what === 'promote') firstDueScript().version = `v-${ulid().toLowerCase()}`;
      else await net.noteScope(tenant, s);
      const found = await netPass();
      expect(found).toMatchObject({ skipped: 0, overdue: 1, overdueScopes: [s] });
      expect(found.repaired).toBeUndefined();
      await journaled(s, lost);
      expect(deliveredTimes(lost)).toBe(1);
    });

    it('on: a loss in flight when SUBSTRAT_EXECUTOR_FIRST_DUE is unbound is the net’s, said once by the pass that makes it', async () => {
      const { s, netPass } = await provenIn('on');
      const lost = await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
      // The alarm lost: unset, and its last run began before the attempt came due, so no run met it (`metAt`).
      await runInDurableObject(fdDo(s), async (_i, state) => {
        await state.storage.deleteAlarm();
        const held = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
        await state.storage.put(PURGE_ALARM_KEY, { ...held, metAt: Date.now() - 3 * FIRST_DUE_GRACE_MS } satisfies PurgeAlarmState);
      });
      expect(await netPass()).toMatchObject({ skipped: 1 });
      firstDueScript().firstDue = null;
      try {
        // The pass reads the first attempt again and makes it: the alarm held it and lost it.
        const found = await netPass();
        expect(found).toMatchObject({ skipped: 0, overdue: 1, overdueScopes: [s] });
        await journaled(s, lost);
        expect(deliveredTimes(lost)).toBe(1);
        // From here the first attempts are the pass's own, so an old one it meets later is not the alarm's loss.
        await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
        const after = await netPass();
        expect(after.overdue).toBe(0);
        expect(after.repaired).toBeUndefined();
      } finally {
        firstDueScript().firstDue = undefined;
      }
    });

    it.each(['compare', 'on'] as const)('%s: a switch unbound with no push sends the scope back to every pass, which makes what the alarm no longer does', async (mode) => {
      const { s, netPass } = await provenIn(mode);
      firstDueScript().firstDue = null;
      const work = await workDue(s);
      expect(await netPass()).toMatchObject(mode === 'compare' ? { wouldSkip: 0, missed: 0 } : { skipped: 0 });
      await doneOnce(work, s);
    });

    it.each(['compare', 'on'] as const)('%s: a restore of the scope leaves its alarm holding its work, so the net may leave it', async (mode) => {
      const { s, netPass } = await provenIn(mode);
      const dump = await fdHost.exportScopeLocal(s);
      await fdHost.restoreScopeLocal(s, dump, { sourceScopeId: s, tenantId: tenant });
      const work = await workDue(s);
      expect(await netPass()).toMatchObject(mode === 'compare' ? { wouldSkip: 1, missed: 0, overdue: 0 } : { skipped: 1 });
      await doneOnce(work, s);
    });

    it.each(['compare', 'on'] as const)('%s: a hold placed and lifted inside the net leaves the work to the net’s visit, which compare counts and on makes late', async (mode) => {
      const { s, net, netPass } = await provenIn(mode);
      await fdHost.setLifecycleLocal(s, lifecycle('suspended'), tenant);
      // The hour comes round inside the hold: the alarm meets it, keeps its record until a pass, and arms nothing.
      const hour = await hourDue(s);
      await vi.waitFor(async () => expect((await fdState(s))?.untilPass).toBe(true), { timeout: 5_000, interval: 50 });
      await fdHost.setLifecycleLocal(s, lifecycle('active'), tenant);
      const work = { ...hour, ...(await appWork(s)) };
      if (mode === 'compare') {
        // The visit `on` would have left is the one that hands the work back to the alarm: counted.
        expect(await netPass()).toMatchObject({ wouldSkip: 1, missed: 1, missedScopes: [s] });
        await doneOnce(work, s);
        return;
      }
      expect(await netPass()).toMatchObject({ skipped: 1 });
      await notDone(work, s);
      // The net comes due: its visit hands it back, says so, and the work is made, late.
      await netDue(net as unknown as DurableObjectStub, s);
      expect(await netPass()).toMatchObject({ skipped: 0, proven: 0, overdue: 1, overdueScopes: [s] });
      await doneOnce(work, s);
    });

    it.each(['compare', 'on'] as const)('%s: a hold the net saw and let go of, then lifted, is the pass’s own repair: not overdue, no row', async (mode) => {
      const { s, net, netPass } = await provenIn(mode);
      await fdHost.setLifecycleLocal(s, lifecycle('suspended'), tenant);
      // The net comes due inside the hold: its visit sees the hold and drops the mark, so every pass visits it.
      await netDue(net as unknown as DurableObjectStub, s);
      expect(await netPass()).toMatchObject({ skipped: 0, overdue: 0 });
      const { ticked } = await hourDue(s);
      await vi.waitFor(async () => expect((await fdState(s))?.untilPass).toBe(true), { timeout: 5_000, interval: 50 });
      expect(await netPass()).toMatchObject({ skipped: 0, overdue: 0 });
      await fdHost.setLifecycleLocal(s, lifecycle('active'), tenant);
      // The lift's re-arm is a repair the pass makes as it would with the net off: counted apart, and no row.
      const lifted = await netPass();
      expect(lifted).toMatchObject({ overdue: 0, repaired: 1, ...(mode === 'compare' ? { wouldSkip: 0, missed: 0 } : { skipped: 0 }) });
      expect(lifted.overdueScopes).toBeUndefined();
      await vi.waitFor(async () => expect(Number((await fdSql(s, 'SELECT COUNT(*) AS n FROM sched_ticks'))[0]!['n'])).toBe(ticked + 1), { timeout: 5_000, interval: 50 });
    });

    it('compare: a hold placed and lifted with only the hour come round is counted too', async () => {
      const { s, netPass } = await provenIn('compare');
      await fdHost.setLifecycleLocal(s, lifecycle('suspended'), tenant);
      const { ticked } = await hourDue(s);
      await vi.waitFor(async () => expect((await fdState(s))?.untilPass).toBe(true), { timeout: 5_000, interval: 50 });
      await fdHost.setLifecycleLocal(s, lifecycle('active'), tenant);
      // The visit lifts what the hold left and arms the alarm for the hour it kept: `on` would have left that late.
      expect(await netPass()).toMatchObject({ wouldSkip: 1, missed: 1, overdue: 1 });
      await vi.waitFor(async () => expect(Number((await fdSql(s, 'SELECT COUNT(*) AS n FROM sched_ticks'))[0]!['n'])).toBe(ticked + 1), { timeout: 5_000, interval: 50 });
    });
  });

  it('the set-up counts its own scope’s tick, whatever another scope delivers beside it', async () => {
    // The executor's list is the isolate's. Another scope's first attempt made inside the set-up window used
    // to read as a second handoff (CI, #5329 shard 4/6: "expected 1 handoff and saw 2"): forced here, in
    // the order the race has.
    const x = await handedOver();
    const strayId = await lose(fdDo(x), 2 * FIRST_DUE_GRACE_MS);
    await fdHost.drainDue(tenant, x, { alarmRunsRetries: true });
    await runInDurableObject(fdDo(x), (_i, state) => state.storage.setAlarm(Date.now() + 365 * DAY));
    const real = fdHost.runDueSchedules.bind(fdHost);
    fdHost.runDueSchedules = (async (...args: Parameters<typeof real>) => {
      await fireFd(x); // X's alarm makes its first attempt while Y is being set up
      return real(...args);
    }) as typeof real;
    try {
      await handedOver();
    } finally {
      fdHost.runDueSchedules = real;
    }
    // The stray did land in the list during the set-up, and the set-up still passed.
    expect(deliveredTimes(strayId)).toBe(1);
  });

  it.each(['off while the alarm holds it', 'on after the pass made it'] as const)(
    'SUBSTRAT_EXECUTOR_FIRST_DUE turned %s, with no push: the first attempt is made once, by one side',
    async (order) => {
      const s = await handedOver();
      const lost = await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
      try {
        if (order === 'off while the alarm holds it') {
          // The alarm took it (as a pass hands it over) and has not run: its record holds it, its run far off.
          await runInDurableObject(fdDo(s), async (_i, state) => {
            const held = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
            await state.storage.put(PURGE_ALARM_KEY, { ...held, retries: true, firstAttempts: { 'executor:ticked-out': 'sched.ticked' } } satisfies PurgeAlarmState);
            await state.storage.setAlarm(Date.now() + 365 * DAY);
          });
          firstDueScript().firstDue = null;
          // The next pass takes it back from the record and makes it, late, so it says so.
          const taken = await fdHost.drainDue(tenant, s, { alarmRunsRetries: true });
          expect(taken, JSON.stringify(await passState(s))).toMatchObject({ attempted: 1, delivered: 1 });
          expect((await fdState(s))?.firstAttempts).toBeUndefined();
        } else {
          firstDueScript().firstDue = null;
          expect(await fdHost.drainDue(tenant, s, { alarmRunsRetries: true })).toMatchObject({ attempted: 1, delivered: 1 });
          firstDueScript().firstDue = undefined;
        }
        expect(deliveredTimes(lost)).toBe(1);
        // Neither the alarm's next run nor a pass makes it again, under either setting.
        await fireFd(s);
        expect((await fdHost.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
        firstDueScript().firstDue = order === 'off while the alarm holds it' ? undefined : null;
        await fireFd(s);
        expect((await fdHost.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
        expect(deliveredTimes(lost)).toBe(1);
        expect(await attempts(fdSql, s, lost)).toMatchObject({ attempts: 1, error: null });
      } finally {
        firstDueScript().firstDue = undefined;
      }
    },
  );

  it('a copy takes nothing on its alarm, and its lost first attempt starts nothing', async () => {
    const s = await handedOver();
    await (fdDo(s) as unknown as { markCopy(): Promise<boolean> }).markCopy();
    const lost = await lose(fdDo(s), 2 * FIRST_DUE_GRACE_MS);
    const r = await fdHost.drainDue(tenant, s, { alarmRunsRetries: true });
    expect(r.delivered).toBe(0);
    expect((await fdState(s))?.firstAttempts).toBeUndefined();
    await fireFd(s);
    expect(deliveredTimes(lost)).toBe(0);
  });

  it('switched off, the pass makes the first attempt the tail missed, as before', async () => {
    Object.assign(executor(), { failures: 0, delivered: [] });
    const s = await running();
    await opened(scopeDo(s));
    const lost = await lose(scopeDo(s), 2 * FIRST_DUE_GRACE_MS);
    const drained = await host.drainDue(tenant, s, { alarmRunsRetries: true });
    expect(drained).toMatchObject({ attempted: 1, delivered: 1 });
    expect(drained.alarmOwned).toBeUndefined();
    expect(deliveredTimes(lost)).toBe(1);
    expect((await runInDurableObject(scopeDo(s), (_i, state) => state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)))?.firstAttempts).toBeUndefined();
  });
});

describe('an alarm coming due, set again for its own time as the runtime starts it, with a handler that arms nothing', () => {
  for (const cold of [false, true]) {
    it(`leaves no time standing that blocks a later arm${cold ? ', on an object its alarm woke from cold' : ''}`, async () => {
      // The handler of these objects only is the kernel's runAlarm around a body that arms nothing. An alarm a
      // little out; once the runtime has started it (the alarm reads as none) and before the handler has begun, one arm
      // asks for now with the clock at that time, as an arm can with nothing known of the storage, or its clock
      // standing still. Then a later arm must run.
      const prefix = `end-check-${cold}-`;
      const runs = new Map<string, number>();
      const realNow = Date.now.bind(Date);
      const proto = Object.getPrototypeOf(await runInDurableObject(scopeDo(scopeId.parse(ulid())), (i) => i)) as { alarm(info?: unknown): Promise<void> };
      const own = proto.alarm;
      proto.alarm = async function (this: { ctx: DurableObjectState }, info?: { scheduledTime: number }) {
        const name = this.ctx.id.name ?? '';
        if (!name.startsWith(prefix)) return own.call(this, info);
        runs.set(name, (runs.get(name) ?? 0) + 1);
        await runAlarm(this.ctx.storage, info, () => new Promise((r) => setTimeout(r, 10)));
      };
      const stub = (n: string) => env.CADENCE_DUE_SCOPE.get(env.CADENCE_DUE_SCOPE.idFromName(n));
      const hits: string[] = [];
      try {
        // Twenty attempts, then more until one lands in the gap, up to sixty. One that comes to the object after the
        // alarm's time (waking it from cold took longer) cannot land there: the next ones give it more time.
        let lead = 30;
        for (let k = 0; k < 20 || (hits.length === 0 && k < 60); k += 1) {
          const n = `${prefix}${k}`;
          runs.set(n, 0);
          const due = realNow() + lead;
          await runInDurableObject(stub(n), async (_i, state) => {
            await armAlarmNoLaterThan(state.storage, due);
            await state.storage.sync();
          });
          if (cold) await runInDurableObject(stub(n), (_i, state) => state.abort('evicted')).catch(() => undefined);
          // A fresh stub each time: one an abort went through answers nothing after it.
          await runInDurableObject(stub(n), async (_i, state) => {
            if (realNow() >= due) lead = Math.min(lead * 2, 240);
            const end = realNow() + 400;
            for (let c = 0; (await state.storage.getAlarm()) !== null && realNow() < end; c += 1) if (c % 20 === 0) await new Promise((r) => setTimeout(r, 0));
            if (realNow() >= end || runs.get(n)) return;
            Date.now = () => due;
            try {
              await armAlarmNoLaterThan(state.storage, Date.now());
            } finally {
              Date.now = realNow;
            }
            if ((await state.storage.getAlarm()) === due) hits.push(n);
          });
        }
        expect(hits.length).toBeGreaterThan(0);
        await new Promise((r) => setTimeout(r, 200));
        const blocked: string[] = [];
        for (const n of hits) {
          const before = runs.get(n)!;
          await runInDurableObject(stub(n), (_i, state) => armAlarmNoLaterThan(state.storage, Date.now()));
          await vi.waitFor(() => expect(runs.get(n)).toBeGreaterThan(before), { timeout: 1_000 }).catch(() => blocked.push(n));
        }
        expect(blocked).toEqual([]);
      } finally {
        proto.alarm = own;
      }
    }, 20_000);
  }
});
