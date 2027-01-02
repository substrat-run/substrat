/**
 * K-69 (#3540): a scope of a script that binds no sweeper does all of its recurring work from its own
 * alarm, with none of the due switches set (`SelfDueScopeDO`, test/worker.ts): nothing but the scope
 * itself hands that alarm the executor retries, the first attempts and the work a hold had kept.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { permissionKey, principalId, scopeId, SCOPE_DUE_HOST_KEY, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { scheduleMod } from '@substrat-run/contract-tests';
import { PURGE_ALARM_KEY, type PurgeAlarmState } from '../src/scope-do.js';
import { SELF_VISIT_KEY, SELF_VISIT_WAIT_MS } from '../src/scope-self-visit.js';
import { CADENCE_EXECUTOR_TEST, cadenceDueHost, FIRST_DUE_GRACE_MS, SELF_DUE_RETIRED, selfDuePlainHost, type CadenceExecutorTestState } from './worker.js';
import { warmDurableObject } from './do-warmup.js';

const SCHED = scheduleMod.manifest.id;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());
const slot = globalThis as unknown as Record<symbol, unknown>;
const KEY = Symbol.for(SCOPE_DUE_HOST_KEY);
const executor = () => (slot[CADENCE_EXECUTOR_TEST] ??= { failures: 0, delivered: [] }) as CadenceExecutorTestState;
const delivered = (id: string) => executor().delivered.filter((d) => d === id).length;

const host = cadenceDueHost(env.SELF_DUE_SCOPE);
const scopeDo = (s: ScopeId) => env.SELF_DUE_SCOPE.get(env.SELF_DUE_SCOPE.idFromName(s));
const sql = (s: ScopeId, q: string, ...params: unknown[]) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.sql.exec(q, ...params).toArray());
const held = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY));
const alarmAt = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.getAlarm());
const owed = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.kv.get<number>(SELF_VISIT_KEY));
const ticks = async (s: ScopeId) => Number((await sql(s, 'SELECT COUNT(*) AS n FROM sched_ticks'))[0]!['n']);
const soon = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 5_000, interval: 50 });
const switchTo = (s: ScopeId, to: 'on' | 'off') =>
  (scopeDo(s) as unknown as { switchSystemSchedules(m: string, s: string, to: 'on' | 'off', at: string): Promise<unknown> }).switchSystemSchedules(SCHED, s, to, new Date().toISOString());

/** A scope the platform provisioned and, unless a test says not, noted as served here. */
const provisioned = async (note = true, on = host) => {
  const s = scopeId.parse(ulid());
  await on.provisionScopeLocal({
    tenantId: tenant,
    scopeId: s,
    owner,
    roles: [{ key: 'boss', permissions: ['due:write', 'due:read'].map((k) => permissionKey.parse(k)), source: 'vertical' }],
    ownerRoleKey: 'boss',
  });
  if (note) expect(await on.noteServedLocal(tenant, s)).toEqual({ noted: true });
  return s;
};
/** One that visited itself and ran its tick, its alarm standing for the next hour. */
const settled = async () => {
  const s = await provisioned();
  await soon(async () => {
    expect(await ticks(s)).toBe(1);
    expect(await owed(s)).toBeUndefined();
    expect(await alarmAt(s)).toBeGreaterThan(Date.now() + HOUR / 2);
  });
  return s;
};
/** The short wait its last run left behind, over; the alarm itself is set far away, for the test to run. */
const waited = (s: ScopeId) =>
  runInDurableObject(scopeDo(s), async (_i, state) => {
    const { notBefore: _n, untilPass: _u, ...rest } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
    await state.storage.put(PURGE_ALARM_KEY, rest satisfies PurgeAlarmState);
    await state.storage.setAlarm(Date.now() + 365 * DAY);
  });
/** Run the alarm now. */
const fire = async (s: ScopeId) => {
  await waited(s);
  return runDurableObjectAlarm(scopeDo(s));
};
/** Count the scope's alarm runs from now on. */
const countAlarms = async (s: ScopeId) => {
  const runs = { n: 0 };
  await runInDurableObject(scopeDo(s), (i) => {
    const at = i as unknown as { alarm(info?: unknown): Promise<void> };
    const alarm = at.alarm.bind(i);
    at.alarm = (info) => (runs.n++, alarm(info));
  });
  return runs;
};
/** A `sched.ticked` event whose own tail never ran, `agoMs` old. */
const lose = async (s: ScopeId, agoMs: number) => {
  const copy: Record<string, unknown> = { ...(await sql(s, `SELECT * FROM _substrat_outbox WHERE type = 'sched.ticked' ORDER BY id LIMIT 1`))[0]!, id: ulid(), occurred_at: new Date(Date.now() - agoMs).toISOString() };
  const cols = Object.keys(copy);
  await sql(s, `INSERT INTO _substrat_outbox (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map((c) => copy[c]));
  return copy['id'] as string;
};

beforeAll(async () => {
  await warmDurableObject(() => runInDurableObject(scopeDo(scopeId.parse(ulid())), (_i, state) => state.storage.getAlarm()));
  slot[KEY] = (e: typeof env) => cadenceDueHost(e.SELF_DUE_SCOPE);
});
afterEach(() => {
  executor().failures = 0;
});
afterAll(() => {
  delete slot[KEY];
});

describe('a scope no sweeper visits (K-69)', () => {
  it('once the platform notes it, runs its schedules and holds its retries and first attempts, with no pass', async () => {
    const s = await settled();
    expect(await held(s)).toMatchObject({ tenantId: tenant, scopeId: s, schedules: true, passDefers: true, retries: true, firstAttempts: { 'executor:ticked-out': 'sched.ticked' } });
    // The hour after, by its alarm alone.
    await sql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule'`, new Date(Date.now() - HOUR).toISOString());
    expect(await fire(s)).toBe(true);
    expect(await ticks(s)).toBe(2);
    expect(await alarmAt(s)).toBeGreaterThan(Date.now() + HOUR / 2);
  });

  it('does all of it with its sweeper still bound, once that is retired', async () => {
    slot[SELF_DUE_RETIRED] = true;
    try {
      const s = await settled();
      expect(await held(s)).toMatchObject({ schedules: true, passDefers: true, retries: true, firstAttempts: { [`executor:ticked-out`]: 'sched.ticked' } });
      const lost = await lose(s, 2 * FIRST_DUE_GRACE_MS);
      await sql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule'`, new Date(Date.now() - HOUR).toISOString());
      // A pass still under way, or of a build that cannot stand down, finds all of it the alarm's, before and after.
      const pass = async () => [
        (await host.drainDue(tenant, s, { alarmRunsRetries: true })).attempted,
        (await host.runDueSchedules(SCHED, tenant, s, { alarmRunsPurges: true, alarmRunsDue: true, alarmRunsCadence: true })).fired,
      ];
      await waited(s);
      expect(await pass()).toEqual([0, 0]);
      await fire(s);
      await soon(async () => expect([delivered(lost), await ticks(s)]).toEqual([1, 2]));
      expect(await pass()).toEqual([0, 0]);
      expect([delivered(lost), await ticks(s)]).toEqual([1, 2]);
    } finally {
      delete slot[SELF_DUE_RETIRED];
    }
  });

  it('makes a first attempt its tail missed, and its retry, once each', async () => {
    const s = await settled();
    executor().failures = 1;
    const id = await lose(s, 2 * FIRST_DUE_GRACE_MS);
    await fire(s);
    expect(delivered(id)).toBe(0);
    await sql(s, `UPDATE _substrat_deliveries SET next_attempt_at = ? WHERE event_id = ?`, new Date(Date.now() - 1_000).toISOString(), id);
    await fire(s);
    expect(delivered(id)).toBe(1);
    await fire(s);
    expect(delivered(id)).toBe(1);
  });

  it('a module switched off runs nothing, and its schedules run once it is back on, without a pass to notice', async () => {
    const s = await settled();
    await switchTo(s, 'off');
    await sql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule'`, new Date(Date.now() - 2 * HOUR).toISOString());
    await fire(s);
    expect(await ticks(s)).toBe(1);
    await switchTo(s, 'on');
    await soon(async () => expect(await ticks(s)).toBe(2));
  });

  it.each([
    ['its host could not be built', () => { throw new Error('a binding is missing'); }],
    ['a hold landed as it began', () => Object.assign(cadenceDueHost(env.SELF_DUE_SCOPE), { lifecycleHeld: async () => true })],
  ])('a run it could not make, since %s, is asked again within the hour', async (_why, hostNow) => {
    const s = await settled();
    await sql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule'`, new Date(Date.now() - DAY).toISOString());
    // Its own cadence is a day, which a pass would have cut short: with none, the hour does.
    await runInDurableObject(scopeDo(s), (i) => {
      const { cadenceSchedules } = i as unknown as { cadenceSchedules: Map<string, { everyMinutes: number }> };
      for (const [key, schedule] of cadenceSchedules) cadenceSchedules.set(key, { ...schedule, everyMinutes: DAY / 60_000 });
    });
    const hostFor = slot[KEY];
    slot[KEY] = hostNow;
    // Without the freshness checks, whose own hourly look would cover the wait.
    await runInDurableObject(scopeDo(s), async (_i, state) => {
      const { freshness: _f, ...rest } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
      await state.storage.put(PURGE_ALARM_KEY, rest satisfies PurgeAlarmState);
    });
    try {
      await fire(s);
    } finally {
      slot[KEY] = hostFor;
    }
    // Nothing left the record: with no pass, nobody would take the retries back.
    expect(await held(s)).toMatchObject({ retries: true, firstAttempts: { 'executor:ticked-out': 'sched.ticked' } });
    expect(await alarmAt(s)).toBeGreaterThan(Date.now());
    expect(await alarmAt(s)).toBeLessThanOrEqual(Date.now() + SELF_VISIT_WAIT_MS);
    await fire(s);
    expect(await ticks(s)).toBe(2);
  });

  const DAYS_ON = new Date(Date.now() + 20 * DAY).toISOString();
  it.each([
    ['suspended', { scope: 'suspended' }, null],
    ['its tenant suspended', { tenant: 'suspended' }, null],
    ['paused', { pausedUntil: DAYS_ON }, Date.parse(DAYS_ON)],
    ['at its serving limit', { heldUntil: DAYS_ON }, Date.parse(DAYS_ON)],
  ] as const)('%s, runs its alarm once for each ask and waits for the lift, which runs what came due', async (_why, hold, standing) => {
    const s = await settled();
    let scope = 0;
    const deliver = (to: object) =>
      host.setLifecycleLocal(s, { scope: 'active', tenant: 'active', at: new Date().toISOString(), revision: { epoch: 0, scope: ++scope, tenant: scope }, ...to } as never, tenant);
    await deliver(hold);
    await sql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule'`, new Date(Date.now() - DAY).toISOString());
    await fire(s);
    expect(await alarmAt(s)).toBe(standing);
    const runs = await countAlarms(s);
    for (const ask of [() => host.databaseSizeLocal(s), () => host.noteServedLocal(tenant, s), () => switchTo(s, 'on')]) {
      await ask();
      await soon(async () => expect(await alarmAt(s)).toBe(standing));
    }
    // Nothing more comes of them: a spin would run hundreds in this time.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(runs.n).toBeGreaterThan(0);
    expect(runs.n).toBeLessThanOrEqual(6);
    expect(await ticks(s)).toBe(1);
    await deliver({});
    await soon(async () => expect(await ticks(s)).toBe(2));
  });

  it.each([
    ['whatever arms it', false],
    ['with a closed live socket whose client never answers still listed', true],
  ])('an alarm that arms itself for now and does no work is slowed down, %s', async (_what, socket) => {
    const s = await settled();
    const clients: WebSocket[] = [];
    const runs = await countAlarms(s);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runInDurableObject(scopeDo(s), async (i, state) => {
      const at = i as unknown as { runSelfVisit(): Promise<void>; armAlarmBy(at: number): Promise<void> };
      at.runSelfVisit = () => at.armAlarmBy(Date.now());
      if (socket) {
        const pair = new WebSocketPair();
        state.acceptWebSocket(pair[1]);
        pair[0].accept();
        const past = new Date(Date.now() - HOUR).toISOString();
        pair[1].serializeAttachment({ principal: owner, tenantId: tenant, scopeId: s, since: past, expiresAt: past });
        clients.push(pair[0]);
      }
      await state.storage.setAlarm(Date.now());
    });
    await soon(() => expect(runs.n).toBeGreaterThanOrEqual(20));
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(runs.n).toBeLessThanOrEqual(23);
    expect(errors.mock.calls.filter(([m]) => String(m).includes('again and again'))).toHaveLength(1);
    errors.mockRestore();
    expect(clients).toHaveLength(socket ? 1 : 0); // held until here, so the client is not collected
    await runInDurableObject(scopeDo(s), (i) => void delete (i as unknown as { runSelfVisit?: unknown }).runSelfVisit);
  });

  it('a record lost to a fault is made again on the next wake', async () => {
    const s = await settled();
    await runInDurableObject(scopeDo(s), async (_i, state) => {
      await state.storage.delete(PURGE_ALARM_KEY);
      await state.storage.setAlarm(Date.now() + 365 * DAY);
    });
    await runDurableObjectAlarm(scopeDo(s));
    expect(await held(s)).toMatchObject({ passDefers: true, retries: true });
  });

  it('a restore that makes a schedule due runs it then, not when the alarm stood', async () => {
    const s = await settled();
    const dump = await host.exportScopeLocal(s);
    const state = dump.find((t) => t.name === '_substrat_schedule_state')!;
    const at = state.columns.indexOf('last_run_at');
    for (const row of state.rows) row[at] = new Date(Date.now() - DAY).toISOString();
    await host.restoreScopeLocal(s, dump as never);
    await soon(async () => expect(await alarmAt(s)).toBeLessThanOrEqual(Date.now() + 60_000));
    await fire(s);
    expect(await ticks(s)).toBe(2);
  });

  it('loaded by a move, sets no alarm for its visit and runs nothing until it is opened, and makes the visit then', async () => {
    const s = await settled();
    const dump = await host.exportScopeLocal(s);
    const state = dump.find((t) => t.name === '_substrat_schedule_state')!;
    for (const row of state.rows) row[state.columns.indexOf('last_run_at')] = new Date(Date.now() - DAY).toISOString();
    const moveId = ulid();
    const before = Date.now();
    await host.restoreScopeLocal(s, dump as never, { loadStamp: ulid(), awaits: moveId } as never);
    // The look the load itself set, and no earlier one.
    expect(await alarmAt(s)).toBeGreaterThan(before + 2_000);
    expect(await owed(s)).toBeDefined();
    await fire(s);
    expect([await ticks(s), (await owed(s)) !== undefined]).toEqual([1, true]);
    await waited(s);
    expect(await host.moveSealLocal(s, { act: 'open', moveId })).toEqual({ done: true });
    await soon(async () => expect([await ticks(s), await owed(s)]).toEqual([2, undefined]));
  });

  it('with its alarm lost, and its retries never handed over, has both back at the next daily size reading', async () => {
    const s = await settled();
    await sql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule'`, new Date(Date.now() - DAY).toISOString());
    await runInDurableObject(scopeDo(s), async (_i, state) => {
      // As a sweeper left it: the schedules are the alarm's, the retries and first attempts its own.
      const { retries: _r, firstAttempts: _f, notBefore: _n, ...rest } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
      await state.storage.put(PURGE_ALARM_KEY, rest satisfies PurgeAlarmState);
      await state.storage.deleteAlarm();
    });
    expect(await host.databaseSizeLocal(s)).toBeGreaterThan(0);
    await soon(async () => expect(await ticks(s)).toBe(2));
    await soon(async () => expect(await held(s)).toMatchObject({ retries: true, firstAttempts: { 'executor:ticked-out': 'sched.ticked' } }));
  });

  it('runs nothing until the platform notes it', async () => {
    const s = await provisioned(false);
    // The daily reading is not that word, and does not pass it by in silence.
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await host.databaseSizeLocal(s);
      await soon(() => expect(warned).toHaveBeenCalledWith(expect.stringContaining(`"scope-not-noted","scopeId":"${s}"`)));
    } finally {
      warned.mockRestore();
    }
    await runInDurableObject(scopeDo(s), (_i, state) => state.storage.setAlarm(Date.now() + 365 * DAY));
    await runDurableObjectAlarm(scopeDo(s));
    expect(await ticks(s)).toBe(0);
    expect(await held(s)).toBeUndefined();
  });

  it('an app with an executor and no schedule has its retries on the alarm too', async () => {
    const plain = selfDuePlainHost(env.SELF_DUE_PLAIN_SCOPE);
    const hostFor = slot[KEY];
    slot[KEY] = (e: typeof env) => selfDuePlainHost(e.SELF_DUE_PLAIN_SCOPE);
    try {
      const s = await provisioned(true, plain);
      const at = env.SELF_DUE_PLAIN_SCOPE.get(env.SELF_DUE_PLAIN_SCOPE.idFromName(s));
      await soon(async () =>
        expect(await runInDurableObject(at, (_i, state) => state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))).toMatchObject({
          retries: true,
          firstAttempts: { 'executor:placed-out': 'test.order-placed' },
        }),
      );
    } finally {
      slot[KEY] = hostFor;
    }
  });
});
