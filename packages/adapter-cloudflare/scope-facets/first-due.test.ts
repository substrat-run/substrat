/**
 * K-69, K-74: a scope facet's executor first attempts, retries and freshness checks run from its
 * supervisor's alarm, as the object form's run from its own (`test/cadence-due.test.ts`). The facet has
 * no host of its own, so its alarm asks the sweeper its supervisor reaches (`ScopeAlarmWork`), and the
 * sweeper says what it took. The same cases as the object form's: a lost alarm, an eviction, a version
 * change, a move each way with a first attempt waiting; and the switch turned off with one held, the
 * net leaving a proven facet scope, the supervisor's alarm never set later by a back-off, and the
 * budget of one idle pass.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { permissionKey, principalId, scopeId, SCOPE_DUE_HOST_KEY, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { EXECUTOR_FIRST_ATTEMPT_GRACE_MS as GRACE, PURGE_ALARM_KEY, type PurgeAlarmState } from '../src/scope-do.js';
import { SCOPE_SWEEPER_NAME, SWEEP_NET_PREFIX, type ScopeSweeperDo, type ScopeSweepOutcome, type SweepNetMark } from '../src/scope-sweeper-do.js';
import { firstDueSchedMod } from './fixture/first-due-module.js';
import { firstDueFacetHost, firstDueFacetScript, type FirstDueFacetEnv } from './fixture/worker.js';

const e = env as unknown as FirstDueFacetEnv;
const SCHED = firstDueSchedMod.manifest.id;
const DAY = 86_400_000;
const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());
/** A caller addressing the supervisor class, as an app that runs it alone. */
const host = firstDueFacetHost(e.FIRST_DUE_FACET_SCOPE);
const script = firstDueFacetScript;
const supervisor = (s: ScopeId) => e.FIRST_DUE_FACET_SCOPE.get(e.FIRST_DUE_FACET_SCOPE.idFromName(s));
type Probes = {
  fixtureTally(): Promise<void>;
  fixtureTallyOf(): Promise<Record<string, number>>;
  fixtureSql(q: string, params: unknown[]): Promise<Record<string, unknown>[]>;
  fixtureGet(key: string): Promise<unknown>;
  fixturePut(key: string, value: unknown): Promise<void>;
  fixtureNoteFirstAttemptDue(): Promise<void>;
  fixtureInstance(): Promise<string>;
};
const facet = (s: ScopeId) => supervisor(s) as unknown as Probes;
const sql = (s: ScopeId, q: string, ...params: unknown[]) => facet(s).fixtureSql(q, params);
const held = async (s: ScopeId) => ((await facet(s).fixtureGet(PURGE_ALARM_KEY)) ?? null) as PurgeAlarmState | null;
const sweeper = () => e.FIRST_DUE_FACET_SWEEPER.get(e.FIRST_DUE_FACET_SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as unknown as ScopeSweeperDo;
const alarmOf = (s: ScopeId) => runInDurableObject(supervisor(s), (_i, state) => state.storage.getAlarm());
/** The supervisor's alarm, cleared with the wake the facet last asked for: no alarm comes until a call asks again. */
const unarm = (s: ScopeId) =>
  runInDurableObject(supervisor(s), async (_i, state) => {
    state.storage.sql.exec(`DELETE FROM _substrat_supervisor WHERE key = 'want_at'`);
    await state.storage.deleteAlarm();
  });
const deliveredTimes = (id: string) => script().delivered.filter((d) => d === id).length;
const attempts = async (s: ScopeId, id: string) =>
  (await sql(s, `SELECT attempts, error FROM _substrat_deliveries WHERE consumer_module = 'executor:ticked-out' AND event_id = ?`, id))[0];
/**
 * Waits until the delivery's row says it was made. The executor notes the event before the drain writes that
 * row, so `deliveredTimes` turns true first, and a step taken on it can start in between.
 */
const journaled = (s: ScopeId, id: string) =>
  vi.waitFor(async () => expect(await attempts(s, id)).toMatchObject({ error: null }), { timeout: 5_000, interval: 50 });
/** Clear the short wait an alarm's run leaves (`notBefore`, `untilPass`), as if it had lapsed. */
const opened = async (s: ScopeId) => {
  const { notBefore: _n, untilPass: _u, ...rest } = (await held(s))!;
  await facet(s).fixturePut(PURGE_ALARM_KEY, rest satisfies PurgeAlarmState);
};
/** Run the supervisor's alarm now, its facet's short wait lapsed: what the alarm makes, it makes here. */
const fire = async (s: ScopeId) => {
  await opened(s);
  await runInDurableObject(supervisor(s), (_i, state) => state.storage.setAlarm(Date.now() + 365 * DAY));
  return runDurableObjectAlarm(supervisor(s));
};
/**
 * A `sched.ticked` event whose operation committed and whose own tail never ran (an isolate lost
 * between the commit and the drain): a copy of the scope's tick event, `agoMs` old, with no delivery.
 */
const lose = async (s: ScopeId, agoMs: number) => {
  const row = (await sql(s, `SELECT * FROM _substrat_outbox WHERE type = 'sched.ticked' ORDER BY id LIMIT 1`))[0]!;
  const copy: Record<string, unknown> = { ...row, id: ulid(), occurred_at: new Date(Date.now() - agoMs).toISOString() };
  const cols = Object.keys(copy);
  await sql(s, `INSERT INTO _substrat_outbox (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map((c) => copy[c]));
  return copy['id'] as string;
};

/**
 * A facet scope handed over by a pass, whose alarm ran its tick (delivered by the sweeper host's tail),
 * on the roster of the sweeper its supervisor asks. Left with no wait open on the alarm and no alarm set.
 */
const handedOver = async () => {
  Object.assign(script(), { failures: 0, drainFails: 0, delivered: [] });
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({
    tenantId: tenant,
    scopeId: s,
    owner,
    roles: [{ key: 'boss', permissions: ['due:write', 'due:read'].map((k) => permissionKey.parse(k)), source: 'vertical' }],
    ownerRoleKey: 'boss',
  });
  // The platform's first call pins the supervisor's tenant, which its sweeper calls are held to.
  await (await host.getScope(owner, tenant, s)).invoke('due/fires', { id: 'none' });
  await sweeper().noteScope(tenant, s);
  const before = (await held(s)) ?? {};
  await facet(s).fixturePut(PURGE_ALARM_KEY, { ...before, tenantId: tenant, scopeId: s, notBefore: Date.now() + 365 * DAY } satisfies PurgeAlarmState);
  await unarm(s);
  await host.runDueSchedules(SCHED, tenant, s, { alarmRunsPurges: true, alarmRunsDue: true, alarmRunsCadence: true });
  expect(await fire(s)).toBe(true);
  const ticks = await sql(s, `SELECT id FROM _substrat_outbox WHERE type = 'sched.ticked'`);
  expect(ticks).toHaveLength(1);
  await journaled(s, ticks[0]!['id'] as string);
  expect(deliveredTimes(ticks[0]!['id'] as string)).toBe(1);
  await opened(s);
  await unarm(s);
  return s;
};

/** Age an event, as the clock would: its first attempt is then past the grace. */
const age = (s: ScopeId, id: string, agoMs: number) =>
  sql(s, `UPDATE _substrat_outbox SET occurred_at = ? WHERE id = ?`, new Date(Date.now() - agoMs).toISOString(), id);
/** The run a visit's hand-over armed has ended: no wait open on the facet's alarm, and none due at once. */
const settled = async (s: ScopeId) => {
  // The hourly wake standing: no alarm at all is also what a run in progress shows, so it is not taken for settled.
  await vi.waitFor(async () => expect(await alarmOf(s)).toBeGreaterThan(Date.now() + 60_000), { timeout: 5_000, interval: 50 });
  await opened(s);
};
/** A sweeper of the script's own class under a name of its own, so its net and roster are this test's alone. */
const netSweeper = () => e.FIRST_DUE_FACET_SWEEPER.get(e.FIRST_DUE_FACET_SWEEPER.idFromName(ulid())) as unknown as DurableObjectStub & ScopeSweeperDo;
const passOf = (net: ScopeSweeperDo) => async () => {
  const outcome: ScopeSweepOutcome = await net.sweepNow();
  if ('error' in outcome) throw new Error(`pass sank whole: ${outcome.error}`);
  return outcome.net!;
};
/** A facet scope the net would leave, in `mode`, with its hand-over's own run finished. */
const provenIn = async (mode: 'compare' | 'on') => {
  script().net = mode;
  const s = await handedOver();
  const net = netSweeper();
  const netPass = passOf(net);
  await net.noteScope(tenant, s);
  expect(await netPass()).toMatchObject({ mode, proven: 1 });
  await settled(s);
  return { s, net, netPass };
};
/** Bring the net's mark of `s` due, as twenty minutes would. */
const netDue = (net: DurableObjectStub, s: ScopeId) =>
  runInDurableObject(net, async (_i, state) => {
    const mark = (await state.storage.get<SweepNetMark>(`${SWEEP_NET_PREFIX}${s}`))!;
    await state.storage.put(`${SWEEP_NET_PREFIX}${s}`, { ...mark, at: Date.now() - 1 } satisfies SweepNetMark);
  });

beforeAll(() => {
  // The object form's own host, as `mountPlatformSurface` registers it: the routed one.
  (globalThis as Record<symbol, unknown>)[Symbol.for(SCOPE_DUE_HOST_KEY)] = (env: FirstDueFacetEnv) =>
    firstDueFacetHost(env.FIRST_DUE_OBJECT_SCOPE, env.FIRST_DUE_FACET_SCOPE);
});
afterAll(() => {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for(SCOPE_DUE_HOST_KEY)];
});
afterEach(() => {
  for (const key of ['firstDue', 'version', 'net', 'pulse', 'routed', 'olderSweeper', 'noSweeper'] as const) delete script()[key];
});

describe('a facet no sweeper visits (K-69)', () => {
  it.each([
    ['none is bound', { noSweeper: true }],
    ['the one bound is retired', { net: 'retired' }],
  ])('visits itself through its supervisor once noted, where %s: its schedule, and the first attempt its tail missed, with no pass', async (_why, off) => {
    Object.assign(script(), { ...off, firstDue: null, failures: 0, drainFails: 0, delivered: [] });
    const key = Symbol.for(SCOPE_DUE_HOST_KEY);
    const slot = globalThis as Record<symbol, unknown>;
    const hostFor = slot[key];
    slot[key] = (env: FirstDueFacetEnv) => firstDueFacetHost(env.FIRST_DUE_FACET_SCOPE);
    try {
      const s = scopeId.parse(ulid());
      await host.provisionScopeLocal({
        tenantId: tenant,
        scopeId: s,
        owner,
        roles: [{ key: 'boss', permissions: ['due:write', 'due:read'].map((k) => permissionKey.parse(k)), source: 'vertical' }],
        ownerRoleKey: 'boss',
      });
      expect(await host.noteServedLocal(tenant, s)).toEqual({ noted: false });
      const ticks = () => sql(s, `SELECT id FROM _substrat_outbox WHERE type = 'sched.ticked'`);
      await vi.waitFor(async () => expect(await ticks()).toHaveLength(1), { timeout: 5_000, interval: 50 });
      await vi.waitFor(async () => expect(await held(s)).toMatchObject({ passDefers: true, retries: true, firstAttempts: { 'executor:ticked-out': 'sched.ticked' } }), { timeout: 5_000, interval: 50 });
      await settled(s);
      const lost = await lose(s, 2 * GRACE);
      await fire(s);
      expect(deliveredTimes(lost)).toBe(1);
      expect(await held(s)).toMatchObject({ retries: true });
      expect(await ticks()).toHaveLength(2);
      // And its supervisor's alarm lost, with the first attempts never handed over: the next daily size reading has both back.
      await settled(s);
      const later = await lose(s, 2 * GRACE);
      const { retries: _r, firstAttempts: _f, ...rest } = (await held(s))!;
      await facet(s).fixturePut(PURGE_ALARM_KEY, rest satisfies PurgeAlarmState);
      await unarm(s);
      expect(await host.databaseSizeLocal(s)).toBeGreaterThan(0);
      await vi.waitFor(() => expect(deliveredTimes(later)).toBe(1), { timeout: 5_000, interval: 50 });
      // Held, each ask costs its alarm one run and takes nothing over; the lift runs what came due.
      await settled(s);
      const lifecycle = (to: 'active' | 'suspended', n: number) =>
        host.setLifecycleLocal(s, { scope: 'active', tenant: to, at: new Date().toISOString(), revision: { epoch: 0, scope: n, tenant: n } } as Parameters<typeof host.setLifecycleLocal>[1], tenant);
      await lifecycle('suspended', 1);
      await sql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule'`, new Date(Date.now() - DAY).toISOString());
      const before = (await ticks()).length;
      let runs = 0;
      await runInDurableObject(supervisor(s), (i) => {
        const at = i as unknown as { alarm(info?: unknown): Promise<void> };
        const alarm = at.alarm.bind(i);
        at.alarm = (info) => (runs++, alarm(info));
      });
      await host.databaseSizeLocal(s);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      expect(runs).toBeGreaterThan(0);
      expect(runs).toBeLessThanOrEqual(3);
      expect(await ticks()).toHaveLength(before);
      await lifecycle('active', 2);
      await vi.waitFor(async () => expect(await ticks()).toHaveLength(before + 1), { timeout: 5_000, interval: 50 });
    } finally {
      slot[key] = hostFor;
    }
  });
});

describe("a facet's first attempts run from its supervisor's alarm (K-69, K-74)", () => {
  it('a pass leaves a first attempt the tail missed to the alarm, which makes it once, with no pass', async () => {
    const s = await handedOver();
    const lost = await lose(s, 2 * GRACE);
    const handing = await host.drainDue(tenant, s, { alarmRunsRetries: true });
    expect(handing).toMatchObject({ attempted: 0, alarmOwned: true });
    expect(handing.overdue).toBeUndefined();
    expect(await held(s)).toMatchObject({ retries: true, firstAttempts: { 'executor:ticked-out': 'sched.ticked' } });
    // The supervisor's alarm, armed for the attempt, makes it.
    await journaled(s, lost);
    expect(deliveredTimes(lost)).toBe(1);
    expect(await attempts(s, lost)).toMatchObject({ attempts: 1, error: null });
    expect((await host.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
    await fire(s);
    expect(deliveredTimes(lost)).toBe(1);
  });

  it.each(['the object', 'the facet alone'] as const)('a first attempt the alarm holds survives a reset of %s before the alarm, and is made once after it', async (what) => {
    const s = await handedOver();
    // Younger than the grace: the pass leaves it to the alarm, armed for the grace's end.
    const fresh = await lose(s, 0);
    expect((await host.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
    expect(await held(s)).toMatchObject({ firstAttempts: { 'executor:ticked-out': 'sched.ticked' } });
    const before = await facet(s).fixtureInstance();
    // A call's pre-arm stands until it runs; its run makes nothing yet and settles the alarm at the grace's end.
    await fire(s);
    expect(deliveredTimes(fresh)).toBe(0);
    const armed = (await alarmOf(s))!;
    expect(armed).toBeGreaterThan(Date.now() + GRACE - 30_000);
    await runInDurableObject(supervisor(s), (_i, state) =>
      what === 'the object' ? state.abort('first-due test: reset') : state.facets.abort('scope', new Error('first-due test: reset')),
    ).catch(() => undefined);
    // The supervisor's alarm is durable and still stands for it; the facet is a new one.
    expect(await alarmOf(s)).toBe(armed);
    expect(await facet(s).fixtureInstance()).not.toBe(before);
    expect(deliveredTimes(fresh)).toBe(0);
    await age(s, fresh, 2 * GRACE);
    await fire(s);
    expect(deliveredTimes(fresh)).toBe(1);
    expect(await attempts(s, fresh)).toMatchObject({ attempts: 1, error: null });
    await fire(s);
    expect((await host.drainDue(tenant, s)).attempted).toBe(0);
    expect(deliveredTimes(fresh)).toBe(1);
  });

  it('with the net on, a lost supervisor alarm is re-armed by the net\'s visit, and the alarm makes the attempt once', async () => {
    const { s, net, netPass } = await provenIn('on');
    const lost = await lose(s, 2 * GRACE);
    await unarm(s);
    // Inside the net, the pass leaves the scope alone: the attempt waits, it is not lost.
    expect(await netPass()).toMatchObject({ skipped: 1 });
    expect(deliveredTimes(lost)).toBe(0);
    await netDue(net, s);
    // The visit found the attempt overdue with no alarm for it: said, and the scope is not marked.
    expect(await netPass()).toMatchObject({ skipped: 0, proven: 0, overdue: 1, overdueScopes: [s] });
    await journaled(s, lost);
    expect(deliveredTimes(lost)).toBe(1);
    await fire(s);
    expect((await host.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
    expect(deliveredTimes(lost)).toBe(1);
    expect(await attempts(s, lost)).toMatchObject({ attempts: 1, error: null });
  });

  it.each(['no alarm', 'an alarm a day out'] as const)('a wake a pre-arm over %s already covers is no lost alarm: the next pass finds it covered, not overdue', async (before) => {
    const s = await handedOver();
    await unarm(s);
    if (before === 'an alarm a day out') await runInDurableObject(supervisor(s), (_i, state) => state.storage.setAlarm(Date.now() + DAY));
    // Its grace ends ten seconds out: due soon enough to be judged, later than the pass's pre-arm, so the
    // alarm is not moved for it. The alarm a day out stands for less than this wake does: the wake replaces it.
    const fresh = await lose(s, GRACE - 10_000);
    expect((await host.drainDue(tenant, s, { alarmRunsRetries: true })).overdue).toBeUndefined();
    // The next pass inside the pre-arm's window judges the wake against the alarm as it stands without the
    // pre-arm: the wake it asked for. (Should the short pre-arm fire first, its run settles the alarm at that
    // wake, which reads as covered as well.)
    expect((await host.drainDue(tenant, s, { alarmRunsRetries: true })).overdue).toBeUndefined();
    expect(deliveredTimes(fresh)).toBe(0);
  });

  it.each(['compare', 'on'] as const)('%s: a retry due while a new version is served is made exactly once', async (mode) => {
    const { s, netPass } = await provenIn(mode);
    script().failures = 1;
    const id = await lose(s, 2 * GRACE);
    await fire(s);
    expect(await attempts(s, id)).toMatchObject({ attempts: 1, error: expect.stringMatching(/provider is down/) });
    // The retry comes due, its alarm with it, and the version changes under it: a promote serves new code.
    await sql(s, `UPDATE _substrat_deliveries SET next_attempt_at = ? WHERE consumer_module = 'executor:ticked-out' AND event_id = ?`, new Date(Date.now() - 1_000).toISOString(), id);
    // A promote serves a new script, which restarts the object and its facet under the new version.
    const before = await facet(s).fixtureInstance();
    script().version = `v-${ulid().toLowerCase()}`;
    await runInDurableObject(supervisor(s), (_i, state) => state.abort('first-due test: a new version')).catch(() => undefined);
    await runInDurableObject(supervisor(s), (_i, state) => state.storage.setAlarm(Date.now()));
    expect((await netPass()).skipped ?? 0).toBe(0);
    await journaled(s, id);
    expect(deliveredTimes(id)).toBe(1);
    expect(await facet(s).fixtureInstance()).not.toBe(before);
    expect(await attempts(s, id)).toMatchObject({ attempts: 2, error: null });
    await netPass();
    await fire(s);
    expect((await host.drainDue(tenant, s)).attempted).toBe(0);
    expect(deliveredTimes(id)).toBe(1);
  });

  it('a retry a call records is in its answer, so its wake is stored when the call answers, not only when the pre-arm runs', async () => {
    const s = await handedOver();
    const id = await lose(s, 2 * GRACE);
    await facet(s).fixturePut(PURGE_ALARM_KEY, { ...(await held(s))!, retries: true } satisfies PurgeAlarmState);
    await vi.waitFor(async () => expect(await alarmOf(s)).toBeNull(), { timeout: 8_000, interval: 50 }).catch(() => undefined);
    await unarm(s);
    const due = Date.now() + 2_500;
    await (supervisor(s) as unknown as { recordExecutorAttempt(...a: unknown[]): Promise<number> }).recordExecutorAttempt(id, 'executor:ticked-out', 'provider is down', new Date(due).toISOString());
    // The arm ran inside the call, where its switches are: the supervisor stored the retry's wake with the answer.
    const want = await runInDurableObject(supervisor(s), (_i, state) =>
      (state.storage.sql.exec(`SELECT value FROM _substrat_supervisor WHERE key = 'want_at'`).toArray()[0] as { value: string } | undefined)?.value ?? null,
    );
    expect(want).not.toBeNull();
    expect(Number(want)).toBeLessThanOrEqual(due);
  });

  it('a sweeper older than the alarm\'s work argument takes none of it: the next pass makes the first attempt, once', async () => {
    const s = await handedOver();
    script().olderSweeper = true;
    const lost = await lose(s, 2 * GRACE);
    // The pass leaves it to the alarm, which runs at once and asks the sweeper; it says it took none.
    expect((await host.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
    await vi.waitFor(async () => expect((await held(s))?.retries).toBeUndefined(), { timeout: 5_000, interval: 20 });
    expect(deliveredTimes(lost)).toBe(0);
    // So the record gives them back to the pass, which makes it.
    expect(await host.drainDue(tenant, s, { alarmRunsRetries: true })).toMatchObject({ attempted: 1, delivered: 1 });
    await fire(s);
    expect((await host.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
    expect(deliveredTimes(lost)).toBe(1);
  });

  it('a pass that makes a first attempt before the alarm does leaves the alarm nothing to make', async () => {
    const s = await handedOver();
    // Younger than the grace: the pass leaves it to the alarm, which waits for the grace's end.
    const fresh = await lose(s, 0);
    expect((await host.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
    expect(await held(s)).toMatchObject({ firstAttempts: { 'executor:ticked-out': 'sched.ticked' } });
    await age(s, fresh, 2 * GRACE);
    // A call's short pre-arm still stands and would run the alarm first: held a day out, so the pass comes first.
    await runInDurableObject(supervisor(s), (_i, state) => state.storage.setAlarm(Date.now() + DAY));
    // A pass that drains every delivery itself (as one from before the alarm's work does) comes first.
    expect(await host.drainDue(tenant, s)).toMatchObject({ attempted: 1, delivered: 1 });
    await fire(s);
    expect(deliveredTimes(fresh)).toBe(1);
    expect(await attempts(s, fresh)).toMatchObject({ attempts: 1, error: null });
  });

  it.each(['carried away', 'reaped', 'held by its tenant\'s suspension'] as const)('a facet scope %s after its alarm took a first attempt: the alarm makes nothing', async (what) => {
    const s = await handedOver();
    // Younger than the grace: the pass leaves it to the alarm.
    const fresh = await lose(s, 0);
    expect((await host.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
    expect(await held(s)).toMatchObject({ firstAttempts: { 'executor:ticked-out': 'sched.ticked' } });
    // The facet's own store says it no longer serves, as the object form's would (`ownPathHeld`), or the
    // platform delivered a hold, which the sweeper the alarm asks reads (`lifecycleHeld`).
    if (what === 'carried away') await sql(s, `INSERT INTO _substrat_meta (key, value) VALUES ('carried_away', '{}')`);
    else if (what === 'reaped') await facet(s).fixturePut('_substrat_reaped', true);
    else {
      const revision = { epoch: 0, scope: 1, tenant: 1 };
      await host.setLifecycleLocal(s, { scope: 'active', tenant: 'suspended', at: new Date().toISOString(), revision } as Parameters<typeof host.setLifecycleLocal>[1], tenant);
    }
    await age(s, fresh, 2 * GRACE);
    await fire(s);
    expect(deliveredTimes(fresh)).toBe(0);
    expect(await attempts(s, fresh)).toBeUndefined();
  });

  it('SUBSTRAT_EXECUTOR_FIRST_DUE off with the cadence switch on: the pass keeps a facet\'s retries, as before the switch', async () => {
    const s = await handedOver();
    script().firstDue = null;
    script().failures = 1;
    const id = await lose(s, 2 * GRACE);
    expect(await host.drainDue(tenant, s, { alarmRunsRetries: true })).toMatchObject({ attempted: 1, delivered: 0 });
    await sql(s, `UPDATE _substrat_deliveries SET next_attempt_at = ? WHERE consumer_module = 'executor:ticked-out' AND event_id = ?`, new Date(Date.now() - 1_000).toISOString(), id);
    // The facet does not take the retry for its alarm (retries and freshness share the one gate): the pass makes it.
    const retry = await host.drainDue(tenant, s, { alarmRunsRetries: true });
    expect(retry).toMatchObject({ attempted: 1, delivered: 1 });
    expect(retry.alarmOwned).toBeUndefined();
    expect((await held(s))?.retries).toBeUndefined();
    expect(deliveredTimes(id)).toBe(1);
  });

  it.each(['off while the alarm holds it', 'off, then on again'] as const)(
    'SUBSTRAT_EXECUTOR_FIRST_DUE turned %s, with no push: the first attempt is made once, by one side',
    async (order) => {
      const s = await handedOver();
      const lost = await lose(s, 2 * GRACE);
      if (order === 'off while the alarm holds it') {
        // The alarm took it (as a pass hands it over) and has not run: its record holds it.
        await facet(s).fixturePut(PURGE_ALARM_KEY, { ...(await held(s))!, retries: true, firstAttempts: { 'executor:ticked-out': 'sched.ticked' } } satisfies PurgeAlarmState);
        await unarm(s);
        script().firstDue = null;
        // The next pass makes it: with the switch off a facet's retries and first attempts are the pass's
        // alone, so the record's entry is read by nothing (`firstAttemptsOnAlarm` needs the switch), and
        // the alarm's next run below makes nothing.
        expect(await host.drainDue(tenant, s, { alarmRunsRetries: true })).toMatchObject({ attempted: 1, delivered: 1 });
      } else {
        script().firstDue = null;
        expect(await host.drainDue(tenant, s, { alarmRunsRetries: true })).toMatchObject({ attempted: 1, delivered: 1 });
        script().firstDue = undefined;
      }
      expect(deliveredTimes(lost)).toBe(1);
      // Neither the alarm's next run nor a pass makes it again, under either setting.
      await fire(s);
      expect((await host.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
      script().firstDue = order === 'off while the alarm holds it' ? undefined : null;
      await fire(s);
      expect((await host.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
      expect(deliveredTimes(lost)).toBe(1);
      expect(await attempts(s, lost)).toMatchObject({ attempts: 1, error: null });
    },
  );

  /**
   * Count one object's own writes from here on, as the object form's budget counts them: each statement's
   * rows (index entries included) under its table, each key a `put` or `delete` touches under `kv`, and
   * each alarm it sets or deletes under `alarm`. Installed on the object's own storage, so the writes an
   * RPC into it makes later are counted too. The facet's are counted inside it (`fixtureTally`).
   */
  const TALLY = Symbol.for('substrat.test.first-due-tally');
  const tallied = (stub: DurableObjectStub, name: string) =>
    runInDurableObject(stub, (_i, state) => {
      const tally: Record<string, number> = {};
      ((globalThis as Record<symbol, Map<string, Record<string, number>>>)[TALLY] ??= new Map()).set(name, tally);
      const add = (table: string, n: number) => {
        if (n > 0) tally[table] = (tally[table] ?? 0) + n;
      };
      const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
      const sqlApi = state.storage.sql as unknown as { exec: (q: string, ...b: unknown[]) => { rowsWritten: number } };
      const exec = sqlApi.exec.bind(sqlApi);
      sqlApi.exec = (q, ...b) => {
        const cursor = exec(q, ...b);
        const table = /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM|REPLACE\s+INTO)\s+(\w+)/i.exec(q)?.[1];
        if (table) queueMicrotask(() => add(table, cursor.rowsWritten));
        return cursor;
      };
      for (const method of ['put', 'delete', 'setAlarm', 'deleteAlarm'] as const) {
        const original = storage[method]!.bind(state.storage);
        storage[method] = (key: unknown, ...rest: unknown[]) => {
          const n = method === 'setAlarm' || method === 'deleteAlarm' ? 1 : typeof key === 'string' ? 1 : Array.isArray(key) ? key.length : Object.keys(key as object).length;
          add(method === 'setAlarm' || method === 'deleteAlarm' ? 'alarm' : 'kv', n);
          return original(key, ...rest);
        };
      }
    });
  const tallyOf = (name: string) => ({ ...(globalThis as Record<symbol, Map<string, Record<string, number>>>)[TALLY]?.get(name) });

  /**
   * The budget: what one idle pass over a proven facet scope writes, per table. The facet writes what the
   * object form's scope writes (`test/cadence-due.test.ts`): a visit in the pulse window reports the
   * scope's pulse, 3 rows of `_substrat_platform_requests` and 1 of `_substrat_meta`; a visit outside it
   * nothing; a pass the net leaves it in nothing. The net's sweeper writes what it writes for the object
   * form: its own alarm at every pass, and one key at each visit that proves the scope under `on`. The
   * supervisor writes no row, and at most two alarm writes for the whole visit (they were two per
   * forwarded call, thirteen or fourteen calls a visit, before `#preArm` covered the calls behind it).
   * A failure names the table that moved.
   */
  const PULSE = { _substrat_platform_requests: 3, _substrat_meta: 1 };
  it.each([
    ['compare, in the pulse window, mark held', 'compare', true, false, PULSE, {}, { alarm: 1 }],
    ['compare, outside the pulse window', 'compare', false, false, {}, {}, { alarm: 1 }],
    ['on, the scope left', 'on', true, false, {}, {}, { alarm: 1 }],
    ['on, the net due: visited and marked again', 'on', true, true, PULSE, {}, { kv: 1, alarm: 1 }],
  ] as const)('budget: one idle pass, %s, writes in the facet what the object form writes', async (name, mode, pulse, due, facetRows, supervisorRows, netRows) => {
    const { s, net, netPass } = await provenIn(mode);
    if (due) await netDue(net, s);
    await facet(s).fixtureTally();
    await tallied(supervisor(s), `supervisor-${name}`);
    await tallied(net, `net-${name}`);
    script().pulse = pulse;
    try {
      await netPass();
    } finally {
      delete script().pulse;
    }
    // The supervisor's and the net's first: reading the facet's tally is a forwarded call of its own.
    const supervisorTally = tallyOf(`supervisor-${name}`);
    const netTally = tallyOf(`net-${name}`);
    // The supervisor's alarm: an idle pass's calls find one due within the pre-arm and write none (they were
    // two per forwarded call before it). A loaded runner can reach the pass after the fixture's short pre-arm
    // has fired and been settled away, and then one pre-arm and its settle are written: at most two.
    const { alarm: supervisorAlarm, ...supervisorRest } = supervisorTally;
    expect({ facet: await facet(s).fixtureTallyOf(), supervisor: supervisorRest, net: netTally }).toEqual({ facet: facetRows, supervisor: supervisorRows, net: netRows });
    expect(supervisorAlarm ?? 0).toBeLessThanOrEqual(2);
  });

  describe('the supervisor\'s alarm is never set later by a back-off', () => {
    /**
     * A first attempt the alarm's run missed once (the sweeper's drain failed): the pass leaves it to the
     * alarm, which runs at once and misses, and the facet backs off, a minute and more.
     */
    const backedOff = async (s: ScopeId) => {
      await lose(s, 2 * GRACE);
      script().drainFails = 1;
      expect((await host.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
      await vi.waitFor(async () => expect((await held(s))?.firstBackoff).toMatchObject({ misses: 1 }), { timeout: 5_000, interval: 20 });
      const until = (await held(s))!.firstBackoff!.until;
      expect(until).toBeGreaterThan(Date.now() + 60_000);
      return until;
    };

    it('when a socket ends first: the alarm stands at the session end', async () => {
      const s = await handedOver();
      const ends = Date.now() + 45_000;
      const response = await host.liveReads.subscribe({
        tenantId: tenant,
        scopeId: s,
        principal: owner,
        request: new Request('https://app.test/live', { headers: { upgrade: 'websocket', connection: 'Upgrade' } }),
        expiresAt: new Date(ends).toISOString(),
      });
      expect(response.status).toBe(101);
      response.webSocket!.accept();
      try {
        const until = await backedOff(s);
        expect(until).toBeGreaterThan(ends);
        const alarm = (await alarmOf(s))!;
        expect(alarm).toBeLessThanOrEqual(ends);
      } finally {
        response.webSocket!.close(1000, 'test over');
      }
    });

    it('when the facet wants an earlier wake: the alarm stands at it', async () => {
      const s = await handedOver();
      // After the floor an alarm's run leaves (a minute), before the back-off ends (more than a minute and a half).
      const reminder = Date.now() + 80_000;
      await (await host.getScope(owner, tenant, s)).invoke('due/add', { id: ulid(), at: new Date(reminder).toISOString() });
      const until = await backedOff(s);
      expect(until).toBeGreaterThan(reminder);
      expect((await alarmOf(s))!).toBeLessThanOrEqual(reminder);
    });
  });

  describe('a first attempt waiting moves with the scope (Track B, scope-facets.md §6)', () => {
    /** The app that runs both classes: every call goes where the record says. */
    const routed = firstDueFacetHost(e.FIRST_DUE_OBJECT_SCOPE, e.FIRST_DUE_FACET_SCOPE);
    const objectDo = (s: ScopeId) => e.FIRST_DUE_OBJECT_SCOPE.get(e.FIRST_DUE_OBJECT_SCOPE.idFromName(s));
    const objectSql = (s: ScopeId, q: string, ...params: unknown[]) =>
      runInDurableObject(objectDo(s), (_i, state) => state.storage.sql.exec(q, ...params).toArray() as Record<string, unknown>[]);
    const objectHeld = (s: ScopeId) => runInDurableObject(objectDo(s), async (_i, state) => (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? null);
    const fireObject = async (s: ScopeId) => {
      await runInDurableObject(objectDo(s), async (_i, state) => {
        const { notBefore: _n, untilPass: _u, ...rest } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
        await state.storage.put(PURGE_ALARM_KEY, rest satisfies PurgeAlarmState);
        await state.storage.setAlarm(Date.now() + 365 * DAY);
      });
      return runDurableObjectAlarm(objectDo(s));
    };
    const loseIn = async (q: typeof objectSql, s: ScopeId, agoMs: number) => {
      const row = (await q(s, `SELECT * FROM _substrat_outbox WHERE type = 'sched.ticked' ORDER BY id LIMIT 1`))[0]!;
      const copy: Record<string, unknown> = { ...row, id: ulid(), occurred_at: new Date(Date.now() - agoMs).toISOString() };
      const cols = Object.keys(copy);
      await q(s, `INSERT INTO _substrat_outbox (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map((c) => copy[c]));
      return copy['id'] as string;
    };
    const FIRST = { 'executor:ticked-out': 'sched.ticked' };

    /** An object-form scope as it runs today, handed over by a pass, whose alarm ran its tick. */
    const existing = async () => {
      script().routed = true;
      Object.assign(script(), { failures: 0, drainFails: 0, delivered: [] });
      const s = scopeId.parse(ulid());
      // With the object form's host registered, a provision arms its alarm at once: the hand-over below is the pass's.
      const key = Symbol.for(SCOPE_DUE_HOST_KEY);
      const hostFor = (globalThis as Record<symbol, unknown>)[key];
      delete (globalThis as Record<symbol, unknown>)[key];
      try {
        await routed.provisionScopeLocal({
          tenantId: tenant,
          scopeId: s,
          owner,
          roles: [{ key: 'boss', permissions: ['due:write', 'due:read'].map((k) => permissionKey.parse(k)), source: 'vertical' }],
          ownerRoleKey: 'boss',
        });
        await routed.noteServedLocal(tenant, s);
      } finally {
        (globalThis as Record<symbol, unknown>)[key] = hostFor;
      }
      await sweeper().noteScope(tenant, s);
      await runInDurableObject(objectDo(s), async (_i, state) => {
        await state.storage.deleteAlarm();
        const before = await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY);
        await state.storage.put(PURGE_ALARM_KEY, { ...before, tenantId: tenant, scopeId: s, notBefore: Date.now() + 365 * DAY } satisfies PurgeAlarmState);
      });
      await routed.runDueSchedules(SCHED, tenant, s, { alarmRunsPurges: true, alarmRunsDue: true, alarmRunsCadence: true });
      expect(await fireObject(s)).toBe(true);
      expect(await objectSql(s, `SELECT id FROM _substrat_outbox WHERE type = 'sched.ticked'`)).toHaveLength(1);
      // No wait open on the alarm, which is what sends a pass to its own path, and the alarm out of reach.
      await runInDurableObject(objectDo(s), async (_i, state) => {
        const { notBefore: _n, untilPass: _u, ...rest } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
        await state.storage.put(PURGE_ALARM_KEY, rest satisfies PurgeAlarmState);
        await state.storage.setAlarm(Date.now() + 365 * DAY);
      });
      return s;
    };

    it('into the facet and back, each with a first attempt the alarm holds: made once, by the side that serves', async () => {
      const s = await existing();
      // Into the facet: the object form's alarm holds a first attempt younger than the grace.
      const first = await loseIn(objectSql, s, 0);
      expect((await routed.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
      expect(await objectHeld(s)).toMatchObject({ firstAttempts: FIRST });
      await routed.moveScopeIntoFacetLocal(s);
      expect(await routed.scopeClassLocal(s)).toBe('supervised');
      expect(await held(s)).toMatchObject({ firstAttempts: FIRST });
      // The app's next call pins the supervisor's tenant, which its sweeper calls are held to.
      await (await routed.getScope(owner, tenant, s)).invoke('due/fires', { id: 'none' });
      // The supervisor's alarm stands for it, after the move's own wake has run.
      await vi.waitFor(async () => expect((await alarmOf(s)) ?? 0).toBeGreaterThan(Date.now() + GRACE - 60_000), { timeout: 5_000, interval: 50 });
      await age(s, first, 2 * GRACE);
      await fire(s);
      expect(deliveredTimes(first)).toBe(1);
      expect(await attempts(s, first)).toMatchObject({ attempts: 1, error: null });

      // And back: the facet's alarm holds another.
      const second = await lose(s, 0);
      expect((await routed.drainDue(tenant, s, { alarmRunsRetries: true })).attempted).toBe(0);
      expect(await held(s)).toMatchObject({ firstAttempts: FIRST });
      await routed.rollbackScopeFromFacetLocal(s);
      expect(await routed.scopeClassLocal(s)).toBe('object');
      expect(await objectHeld(s)).toMatchObject({ firstAttempts: FIRST });
      await objectSql(s, `UPDATE _substrat_outbox SET occurred_at = ? WHERE id = ?`, new Date(Date.now() - 2 * GRACE).toISOString(), second);
      await fireObject(s);
      expect(deliveredTimes(second)).toBe(1);

      // Neither side's alarm, nor a pass, makes either again.
      await fireObject(s);
      await runInDurableObject(supervisor(s), (_i, state) => state.storage.setAlarm(Date.now() + 365 * DAY));
      await runDurableObjectAlarm(supervisor(s));
      expect((await routed.drainDue(tenant, s)).attempted).toBe(0);
      expect([deliveredTimes(first), deliveredTimes(second)]).toEqual([1, 1]);
    });
  });
});
