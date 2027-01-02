/**
 * The supervisor's alarm writes (`scope-supervisor-do.ts`, `#preArm`, `#settleAlarm`): a call that
 * commits nothing (`SUPERVISED_READS`) writes no alarm, also on a facet that has just loaded; a call
 * that may commit arms once, and the calls behind it in that window write nothing, until the wake it
 * set has run and settled; and the alarm's own run arms only when the runtime retries it, which no run
 * of resets in a row ever leaves without a wake. The calls that arm for themselves, once they have
 * something to write, are `unarmed-calls.test.ts`.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { OVERDUE_SLACK_MS } from '../src/scope-do.js';
import { DEFAULT_PREARM_MS, SUPERVISED_READS } from '../src/scope-supervisor-do.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import { tallyRows } from './fixture/row-tally.js';
import { HELD_PREARM_MS, type FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());

interface SupervisedStub {
  probe(): Promise<{ alarms: number }>;
  holdAlarms(on: boolean): Promise<void>;
  holdUntilReleased(): Promise<void>;
  release(): Promise<void>;
  storageDigest(): Promise<string>;
  rowsTallied(): Promise<Record<string, number>>;
  lifecycle(): Promise<unknown>;
  admission(t: string): Promise<unknown>;
  scopeTypeHere(): Promise<unknown>;
  hold(ms: number): Promise<number>;
  holdUntilReleased(): Promise<void>;
  release(): Promise<void>;
  failDestroy(on: boolean): Promise<void>;
  destroyStorage(): Promise<void>;
}

const hostOver = (ns: DurableObjectNamespace) => {
  const host = new CloudflareScopeHost({ scope: ns, permissions });
  for (const m of MODULES) host.registerModule(m);
  return host;
};
const held = hostOver(e.HELD_SCOPE);
const logged = hostOver(e.ALARM_LOG_SCOPE);
const stubIn = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as DurableObjectStub & SupervisedStub;

async function freshScope(host: CloudflareScopeHost): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'first' });
  return { t, s };
}

/** New code (a promote) restarts the facet; the supervisor is not told. */
const promote = (stub: DurableObjectStub) =>
  runInDurableObject(stub, (_i, state) => state.facets.abort('scope', new Error('alarm-writes test: a promote')));

const alarmOf = (stub: DurableObjectStub) => runInDurableObject(stub, (_i, state) => state.storage.getAlarm());

/** Count the alarm writes this object makes from here on, until it resets. */
const TALLY = Symbol.for('substrat.test.alarm-writes');
const tally = (stub: DurableObjectStub, name: string) =>
  runInDurableObject(stub, (_i, state) => {
    const counts = { alarm: 0, sync: 0 };
    ((globalThis as Record<symbol, Map<string, { alarm: number; sync: number }>>)[TALLY] ??= new Map()).set(name, counts);
    const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const method of ['setAlarm', 'deleteAlarm', 'sync'] as const) {
      const original = storage[method]!.bind(state.storage);
      storage[method] = (...a: unknown[]) => {
        counts[method === 'sync' ? 'sync' : 'alarm'] += 1;
        return original(...a);
      };
    }
  });
const countsOf = (name: string) => (globalThis as Record<symbol, Map<string, { alarm: number; sync: number }>>)[TALLY]!.get(name)!;
const writesOf = (name: string) => countsOf(name).alarm;

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms: number): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('the supervisor\'s alarm writes', () => {
  it('pre-arms no further ahead than a lost alarm is judged by, so a pre-arm is never counted late', () => {
    // A pass judges work due now as uncovered when the alarm is set more than `OVERDUE_SLACK_MS` after it
    // (`armAlarmBy`): a pre-arm further out than that would read as a lost alarm on every visit.
    expect(DEFAULT_PREARM_MS).toBeLessThanOrEqual(OVERDUE_SLACK_MS);
  });

  it('writes no alarm for a read, and one for a run of committing calls until the wake it set has run', async () => {
    const { t, s } = await freshScope(held);
    const stub = stubIn(e.HELD_SCOPE, s);
    // The provision's own pre-arm, run and settled: nothing is wanted, so no alarm is left.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await alarmOf(stub)).toBeNull();
    await tally(stub, s);

    await stub.lifecycle();
    await stub.admission(t);
    expect([writesOf(s), countsOf(s).sync, await alarmOf(stub)]).toEqual([0, 0, null]);

    // Every call that may commit waits until the alarm is durable, also one that found it set and
    // wrote nothing: that alarm may be a write of this object's not landed yet.
    for (const noteId of ['a', 'b', 'c']) {
      const synced = countsOf(s).sync;
      await (await held.getScope(owner, t, s)).invoke('facets/touch', { noteId });
      expect(countsOf(s).sync).toBeGreaterThan(synced);
    }
    await stub.scopeTypeHere();
    // Armed once by the first call; the rest found that alarm due within the pre-arm and wrote nothing.
    expect(writesOf(s)).toBe(1);
    expect(await alarmOf(stub)).toBeLessThanOrEqual(Date.now() + HELD_PREARM_MS);

    // The wake runs and finds nothing wanted, so its settle writes nothing. The second write is the
    // harness's: `runDurableObjectAlarm` deletes the alarm it runs, where the runtime writes none.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect([writesOf(s), await alarmOf(stub)]).toEqual([2, null]);
  });

  describe('a scope that is not there is never woken', () => {
    /** A scope never provisioned, its facet loaded by one call that found nothing and left no alarm. */
    const empty = async () => {
      const s = scopeId.parse(ulid());
      const stub = stubIn(e.HELD_SCOPE, s);
      await stub.hold(0);
      expect(await alarmOf(stub)).toBeNull();
      return { s, stub };
    };

    it('a call that finds no scope takes back the pre-arm it wrote', async () => {
      const s = scopeId.parse(ulid());
      const stub = stubIn(e.HELD_SCOPE, s);
      await tally(stub, s);
      await stub.lifecycle();
      expect([writesOf(s), await alarmOf(stub)]).toEqual([0, null]);
      // A call that may commit is armed; it finds no scope, so it commits nothing a wake is owed for.
      await stub.hold(0);
      expect([writesOf(s), await alarmOf(stub)]).toEqual([2, null]);
    });

    it('and never an alarm it found standing, which then costs one wake that finds nothing and arms nothing', async () => {
      const { stub } = await empty();
      const standing = Date.now() + 30_000;
      await runInDurableObject(stub, (_i, state) => state.storage.setAlarm(standing));
      await stub.hold(0);
      expect(await alarmOf(stub)).toBe(standing);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await alarmOf(stub)).toBeNull();
    });

    it('takes nothing back while another call is inside the facet, which keeps its wake', async () => {
      const { stub } = await empty();
      const inside = stub.holdUntilReleased();
      await until(() => alarmOf(stub), (a) => a !== null, 5_000);
      // The pre-arm covering the call inside runs while it waits, and a call that finds no scope then
      // writes its own pre-arm beside it: that one is all that stands for the call inside.
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      await stub.hold(0);
      expect(await alarmOf(stub)).not.toBeNull();
      await stub.release();
      await inside;
      expect(await alarmOf(stub)).not.toBeNull();
    });

    it('takes nothing back while a wake is wanted', async () => {
      const { stub } = await empty();
      await runInDurableObject(stub, (_i, state) => {
        state.storage.sql.exec(`INSERT OR REPLACE INTO _substrat_supervisor (key, value) VALUES ('want_at', ?)`, String(Date.now() + 30 * 60_000));
      });
      await stub.hold(0);
      expect(await alarmOf(stub)).not.toBeNull();
    });

    it('a deletion that completes while another call is inside the facet keeps the alarm, and that call gets its wake', async () => {
      const { s } = await freshScope(held);
      const stub = stubIn(e.HELD_SCOPE, s);
      const inside = stub.holdUntilReleased();
      await until(() => alarmOf(stub), (a) => a !== null, 5_000);
      await stub.destroyStorage();
      expect(await alarmOf(stub)).not.toBeNull();
      await stub.release();
      await inside.catch(() => undefined);
      // The call that was inside settles with its wake standing, and the wake runs.
      expect(await alarmOf(stub)).not.toBeNull();
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    });

    it('a completed deletion drops the alarm standing from an earlier call; one that fails keeps it', async () => {
      const failed = await freshScope(held);
      const failing = stubIn(e.HELD_SCOPE, failed.s);
      await failing.failDestroy(true);
      expect(await alarmOf(failing)).not.toBeNull();
      await expect(() => failing.destroyStorage()).rejects.toThrow(/this deletion fails/);
      expect(await alarmOf(failing)).not.toBeNull();

      const { s } = await freshScope(held);
      const stub = stubIn(e.HELD_SCOPE, s);
      // The provision's and the touch's pre-arm stands: nothing has run it.
      expect(await alarmOf(stub)).not.toBeNull();
      await stub.destroyStorage();
      expect(await alarmOf(stub)).toBeNull();
    });
  });

  it('holds every listed read to leaving the facet\'s storage as it found it, on a facet it starts', async () => {
    const { t, s } = await freshScope(held);
    const stub = stubIn(e.HELD_SCOPE, s) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>> & SupervisedStub;
    const calls: Record<string, unknown[]> = {
      admission: [t],
      executorAttempts: [ulid(), 'facets'],
      freshnessProbe: [['facets.touched']],
      jobRunsDueKeys: [new Date().toISOString(), 10],
      lifecycle: [],
      migrationFailure: [],
      peerDoorState: ['facets-fixture'],
      pendingPlatformRequestPage: [null],
      refuseUnlessServed: [],
      scheduleLastRun: ['facets/touch'],
      scopeTypeHere: [],
      systemDoorState: [MODULES[0]!.manifest.id],
      undrainedEventsReadIfHeld: [10],
    };
    expect(Object.keys(calls).sort()).toEqual([...SUPERVISED_READS].sort());
    for (const [method, args] of Object.entries(calls)) {
      const before = await stub.storageDigest();
      await promote(stubIn(e.HELD_SCOPE, s));
      // A read that refuses still must not write.
      await stub[method]!(...args).catch(() => undefined);
      expect({ method, digest: await stub.storageDigest() }).toEqual({ method, digest: before });
    }
  });

  it('arms the first committing call after the facet loads, never a read, and its wake reaches the facet', async () => {
    const { s } = await freshScope(held);
    const stub = stubIn(e.HELD_SCOPE, s);
    while ((await alarmOf(stub)) !== null) await runDurableObjectAlarm(stub);

    await promote(stub);
    await stub.lifecycle();
    expect(await alarmOf(stub)).toBeNull();

    await promote(stub);
    await stub.hold(0);
    expect(await alarmOf(stub)).toBeLessThanOrEqual(Date.now() + HELD_PREARM_MS);
    const alarms = (await stub.probe()).alarms;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.probe()).alarms).toBe(alarms + 1);
  });

  it('keeps a wake for a call in flight when the alarm covering it runs meanwhile, through a reset before the call settles', async () => {
    const { s } = await freshScope(held);
    const stub = stubIn(e.HELD_SCOPE, s);
    while ((await alarmOf(stub)) !== null) await runDurableObjectAlarm(stub);
    const alarms = (await stub.probe()).alarms;
    // A call that may commit, in flight: its pre-arm is the only alarm.
    const inFlight = stub.holdUntilReleased().catch(() => undefined);
    await vi.waitFor(async () => expect(await alarmOf(stub)).not.toBeNull(), { timeout: 5_000, interval: 10 });
    // That alarm runs before the call settles. Its first run arms nothing; nothing else is wanted.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await alarmOf(stub)).toBeLessThanOrEqual(Date.now() + HELD_PREARM_MS);
    // The object resets before the call's own settle: what it committed is still woken, with no visit.
    await runInDurableObject(stub, (_i, state) => state.abort('alarm-writes test: reset with a call in flight')).catch(() => undefined);
    await inFlight;
    const after = stubIn(e.HELD_SCOPE, s);
    expect(await runDurableObjectAlarm(after)).toBe(true);
    expect((await after.probe()).alarms).toBe(alarms + 2);
  });

  it('writes in the facet, per table, for a committing visit and the wake behind it, no more than the object form writes for the visit', async () => {
    const objectForm = hostOver(e.OBJECT_SCOPE);
    const visit = (host: CloudflareScopeHost, t: TenantId, s: ScopeId) => host.getScope(owner, t, s).then((scope) => scope.invoke('facets/touch', { noteId: 'visit' }));
    const settled = async (stub: DurableObjectStub) => {
      while ((await alarmOf(stub)) !== null) await runDurableObjectAlarm(stub);
    };
    // Today: the object form, one visit and its own alarm if it set one.
    const plain = await freshScope(objectForm);
    const plainStub = stubIn(e.OBJECT_SCOPE, plain.s);
    await settled(plainStub);
    const counter = await runInDurableObject(plainStub, (_i, state) => tallyRows(state.storage));
    await visit(objectForm, plain.t, plain.s);
    const objectVisit = counter.read();
    await settled(plainStub);
    const objectAll = counter.read();
    counter.stop();
    // Supervised: the same visit in the facet, then the wake its pre-arm set.
    const { t, s } = await freshScope(held);
    const stub = stubIn(e.HELD_SCOPE, s);
    // A facet is loaded again for the visit, so that visit is the scope's first wake with nothing to migrate,
    // which writes the migration-proof stamp once (`writeMigrationProof`). The object form writes it at its
    // own next wake, which this test does not reach, so the facet is counted from its second visit on.
    await visit(held, t, s);
    await settled(stub);
    await stub.rowsTallied();
    await stub.rowsTallied();
    await visit(held, t, s);
    const facetVisit = await stub.rowsTallied();
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const facetWake = await stub.rowsTallied();
    const tables = [...new Set([...Object.keys(objectAll), ...Object.keys(facetVisit), ...Object.keys(facetWake)])].sort();
    const table = tables.map((name) => ({ name, objectVisit: objectVisit[name] ?? 0, objectAll: objectAll[name] ?? 0, facetVisit: facetVisit[name] ?? 0, facetWake: facetWake[name] ?? 0 }));
    // Each table named where the facet writes more than the object form does.
    expect(table.filter((r) => r.facetVisit + r.facetWake > r.objectAll).map((r) => `${r.name}: facet ${r.facetVisit} + wake ${r.facetWake}, object form ${r.objectAll}`)).toEqual([]);
  });

  // Over the 2 s workerd budget, unavoidably: it waits on the runtime's own retries, as workerd
  // schedules them (about 2 s after a failed first run, growing), which no option of ours shortens,
  // so it runs for about 12 s; its timeout is over three times that.
  it('never leaves the scope without a wake when the object resets inside its alarm, again and again', { timeout: 45_000 }, async () => {
    const { s } = await freshScope(logged);
    // A stub that saw the object reset stays broken: each step takes a new one.
    const stub = () => stubIn(e.ALARM_LOG_SCOPE, s);
    await until(() => alarmOf(stub()), (a) => a === null, 5_000);
    type Run = { isRetry: boolean; retryCount: number };
    // Read between resets: an object still breaking from the last one answers nothing new.
    let seen: Run[] = [];
    const runs = () =>
      runInDurableObject(stub(), (_i, state) => state.storage.kv.get<Run[]>('fixture:alarm-runs') ?? []).then(
        (r) => (seen = r),
        () => seen,
      );
    const start = (await runs()).length;

    // Every alarm now waits inside the facet, and each is reset there: more resets than the runtime retries.
    await stub().holdAlarms(true);
    const RESETS = 8;
    for (let i = 1; i <= RESETS; i++) {
      await until(runs, (r) => r.length >= start + i, 10_000);
      await runInDurableObject(stub(), (_i, state) => state.abort('alarm-writes test: reset inside the alarm')).catch(() => undefined);
    }
    // Nothing called the scope since: it woke by itself once more.
    const after = await until(runs, (r) => r.length >= start + RESETS + 1, 10_000);
    expect(after.length).toBe(start + RESETS + 1);
    expect(after.slice(start).filter((r) => r.isRetry).length).toBeGreaterThan(0);
    expect(Math.max(...after.slice(start).map((r) => r.retryCount))).toBeLessThan(6);

    await stub().holdAlarms(false);
    expect(await until(() => alarmOf(stub()), (a) => a === null, 10_000)).toBeNull();
  });
});

/**
 * K-69: the supervisor's own settle at the end of its alarm. The alarm that ran is spent, so a settle that throws can
 * leave none standing: the run fails, the runtime runs it again, and that retry pre-arms before anything else. Each
 * test calls `alarm()` itself, as the runtime does, with the alarm that fired already gone, and makes the settle's
 * `getAlarm` throw (on a first run it is the run's first `getAlarm`; on a retry, the pre-arm's comes first).
 */
describe("the supervisor's alarm whose own settle throws", () => {
  const SETTLE_FAILED = new Error('alarm-writes test: the settle could not read the alarm');
  type Outcome = 'ok' | 'settle-error' | { other: string };
  const runAlarm = (stub: DurableObjectStub, isRetry: boolean, failing: (call: number) => boolean, more?: (state: DurableObjectState, alarmCalls: () => number) => () => void) =>
    runInDurableObject(stub, async (instance, state): Promise<Outcome> => {
      await state.storage.deleteAlarm();
      const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
      const real = storage['getAlarm']!.bind(state.storage);
      let call = 0;
      storage['getAlarm'] = (...a: unknown[]) => (failing(++call) ? Promise.reject(SETTLE_FAILED) : real(...a));
      const undo = more?.(state, () => call);
      try {
        await (instance as unknown as { alarm(info: AlarmInvocationInfo): Promise<void> }).alarm({ isRetry, retryCount: isRetry ? 1 : 0, scheduledTime: Date.now() });
        return 'ok';
      } catch (err) {
        return err === SETTLE_FAILED ? 'settle-error' : { other: String(err) };
      } finally {
        delete storage['getAlarm'];
        undo?.();
      }
    });
  const wantOf = (stub: DurableObjectStub) =>
    runInDurableObject(stub, (_i, state) => {
      const row = state.storage.sql.exec<{ value: string }>(`SELECT value FROM _substrat_supervisor WHERE key = 'want_at'`).toArray()[0];
      return row === undefined ? null : Number(row.value);
    });
  const setWant = (stub: DurableObjectStub, at: number) =>
    runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(`INSERT OR REPLACE INTO _substrat_supervisor (key, value) VALUES ('want_at', ?)`, String(at));
    });
  const settledScope = async () => {
    const { t, s } = await freshScope(held);
    const stub = stubIn(e.HELD_SCOPE, s);
    expect(await runAlarm(stub, false, () => false)).toBe('ok');
    return { t, s, stub };
  };
  let errors: { mock: { calls: unknown[][] }; mockRestore(): void };
  beforeEach(() => {
    errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errors.mockRestore());

  it('a run that reads its own time as the alarm standing, until it sets one, leaves the next alarm set for what it wants', async () => {
    const { stub } = await settledScope();
    // A wake the run leaves wanted (one due is the run's own work, and the facet here asks for none after it).
    const wanted = Date.now() + 5_000;
    await setWant(stub, wanted);
    let ran = 0;
    // Every read inside the run answers the time being run until the run sets an alarm, which a read then shows. The
    // runtime never answers so by itself (inside a handler the time being run reads as none); the stand-in holds that
    // the settles inside the run only bring the alarm earlier, so the run's closing settle sets the next one.
    const outcome = await runAlarm(stub, false, () => false, (state) => {
      const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
      const realGet = storage['getAlarm']!;
      const realSet = storage['setAlarm']!.bind(state.storage);
      let set = false;
      ran = Date.now();
      storage['getAlarm'] = (...a: unknown[]) => (set ? realGet(...a) : Promise.resolve(ran));
      storage['setAlarm'] = (...a: unknown[]) => {
        set = true;
        return realSet(...a);
      };
      return () => void delete storage['setAlarm'];
    });
    expect(outcome).toBe('ok');
    expect(await alarmOf(stub)).toBe(wanted);
  });

  it('fails the run once, keeping what the facet wanted, and the retry leaves the alarm standing for it', async () => {
    const { stub } = await settledScope();
    const want = Date.now() + 10 * 60_000;
    await setWant(stub, want);
    expect(await runAlarm(stub, false, (call) => call === 1)).toBe('settle-error');
    // Nothing stands: before this the run returned here, and only the runtime's retry of a failed run wakes the scope.
    expect(await alarmOf(stub)).toBeNull();
    expect(await wantOf(stub)).toBe(want);
    expect(await runAlarm(stub, true, () => false)).toBe('ok');
    expect(await alarmOf(stub)).toBe(want);
  });

  it('never leaves the scope to the runtime\'s cap on retries when the settle throws every time: each retry pre-arms first', async () => {
    const { stub } = await settledScope();
    for (let retry = 1; retry <= 3; retry++) {
      const before = Date.now();
      expect(await runAlarm(stub, true, (call) => call >= 2)).toBe('settle-error');
      const at = await alarmOf(stub);
      expect(at).toBeGreaterThanOrEqual(before + HELD_PREARM_MS);
      expect(at).toBeLessThanOrEqual(Date.now() + HELD_PREARM_MS);
    }
  });

  it('keeps the want of an alarm a held door deferred, whose settle then throws', async () => {
    const { stub } = await settledScope();
    const supervisor = stub as unknown as { holdCalls(id: string, ms: number): Promise<{ held: boolean }>; releaseCalls(id: string): Promise<void> };
    const holdMs = 5_000;
    const before = Date.now();
    expect(await supervisor.holdCalls('settle-test', holdMs)).toEqual({ held: true });
    try {
      expect(await runAlarm(stub, false, (call) => call === 1)).toBe('settle-error');
      expect(await wantOf(stub)).toBeGreaterThanOrEqual(before + holdMs);
    } finally {
      await supervisor.releaseCalls('settle-test');
    }
  });

  it("runs the facet's alarm again on the retry, which finds nothing left to do and writes nothing in the facet", async () => {
    const { stub } = await settledScope();
    await stub.rowsTallied();
    const { alarms } = await stub.probe();
    expect(await runAlarm(stub, false, (call) => call === 1)).toBe('settle-error');
    await stub.rowsTallied();
    expect(await runAlarm(stub, true, () => false)).toBe('ok');
    expect((await stub.probe()).alarms).toBe(alarms + 2);
    expect(await stub.rowsTallied()).toEqual({});
  });

  it("throws the settle's error when what follows it throws too, and that one alone when the settle did not", async () => {
    const { stub } = await settledScope();
    // Only once the settle has read the alarm (a first run's first `getAlarm`): it reads the sockets before that, and
    // after it only the catch-up does.
    const socketsThrow = (state: DurableObjectState, alarmCalls: () => number) => {
      const ctx = state as unknown as Record<string, unknown>;
      const real = state.getWebSockets.bind(state);
      ctx['getWebSockets'] = (...a: [string?]) => {
        if (alarmCalls() === 0) return real(...a);
        throw new Error('alarm-writes test: no sockets to read');
      };
      return () => delete ctx['getWebSockets'];
    };
    expect(await runAlarm(stub, false, (call) => call === 1, socketsThrow)).toBe('settle-error');
    expect(errors.mock.calls.some((c) => String(c[0]).includes('could not finish its alarm after an unsettled alarm'))).toBe(true);
    expect(await runAlarm(stub, false, () => false, socketsThrow)).toEqual({ other: expect.stringContaining('no sockets to read') });
  });

  it('BUDGET: an idle alarm writes the same rows as before in the supervisor and in the facet, and fails nothing', async () => {
    const { stub } = await settledScope();
    await stub.rowsTallied();
    await stub.rowsTallied();
    const counter = await runInDurableObject(stub, (_i, state) => tallyRows(state.storage));
    expect(await runAlarm(stub, false, () => false)).toBe('ok');
    const supervisorRows = counter.read();
    counter.stop();
    // MEASURED on main before this change, and the same after.
    expect({ supervisor: supervisorRows, facet: await stub.rowsTallied() }).toEqual({ supervisor: {}, facet: {} });
  });
});
