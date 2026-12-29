/**
 * #3540 (K-69's first step): purges due by event, on a real scope object. `PurgeDueScopeDO` runs with
 * `SUBSTRAT_PURGE_DUE=event` and its sweeper bound as `SWEEPER` (test/worker.ts): a commit that bins a
 * row arms the scope's one alarm for the earliest due row, the alarm asks the sweeper to run this
 * scope's purges through the host's door, and the sweeper's pass only re-arms it.
 *
 * The shared suite holds what both adapters must do; the cases after it are this adapter's own —
 * who the alarm asks, and what it does when the answer is no.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { moduleId, permissionKey, principalId, scopeId, SCOPE_DUE_HOST_KEY, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { JOB_NOT_PLACED_NOTE, ulid, type JobStarted } from '@substrat-run/kernel';
import { DUE_MODULE_ID, JOB_START_MODULE_ID, jobStartMod, purgeDueByEventContractSuite, scheduleDueByEventContractSuite, TBOX_PURGE_DAYS, TRASH_MODULE_ID } from '@substrat-run/contract-tests';
import { PURGE_ALARM_KEY, type PurgeAlarmState } from '../src/scope-do.js';
import { SCOPE_SWEEPER_NAME, type ScopeSweeperDo } from '../src/scope-sweeper-do.js';
import { purgeDueHost, SCOPE_WORK_POINTS } from './worker.js';
import { warmDurableObject } from './do-warmup.js';

const MODULE = moduleId.parse(TRASH_MODULE_ID);
const DUE_MODULE = moduleId.parse(DUE_MODULE_ID);
const KEYS = ['box:read', 'box:write', 'box:archive', 'box:trash', 'box:delete', 'due:write', 'due:read', 'js:start'].map((k) => permissionKey.parse(k));
const DAY = 86_400_000;
const host = purgeDueHost(env.PURGE_DUE_SCOPE);
const sweeper = () => env.PURGE_DUE_SWEEPER.get(env.PURGE_DUE_SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as unknown as ScopeSweeperDo;
const scopeDo = (s: ScopeId) => env.PURGE_DUE_SCOPE.get(env.PURGE_DUE_SCOPE.idFromName(s));
const alarmAt = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.getAlarm());
const raw = async (_t: TenantId, s: ScopeId, sql: string, params: readonly unknown[] = []) => {
  await runInDurableObject(scopeDo(s), (_i, state) => {
    state.storage.sql.exec(sql, ...params);
  });
};
/**
 * workerd fires a real alarm armed in the past at once, so a pass that arms one for an overdue row
 * would race the test's own assertions. Holding the alarm off with a far `notBefore` keeps it to the
 * test: the scope still arms it, for that instant, and `fire` lifts the hold and runs it now.
 */
const holdAlarm = (t: TenantId, s: ScopeId) =>
  runInDurableObject(scopeDo(s), async (_i, state) => {
    await state.storage.deleteAlarm();
    await state.storage.put(PURGE_ALARM_KEY, { tenantId: t, scopeId: s, notBefore: Date.now() + 365 * DAY } satisfies PurgeAlarmState);
  });
const fire = async (s: ScopeId): Promise<boolean> => {
  await runInDurableObject(scopeDo(s), async (_i, state) => {
    const held = await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY);
    if (held?.notBefore !== undefined) await state.storage.put(PURGE_ALARM_KEY, { tenantId: held.tenantId, scopeId: held.scopeId });
  });
  return runDurableObjectAlarm(scopeDo(s));
};
const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());

/** A provisioned primary scope; `rostered` puts it on the sweeper's roster, as a provision does. */
const freshScope = async (rostered = true) => {
  const scope = scopeId.parse(ulid());
  await host.provisionScopeLocal({
    tenantId: tenant,
    scopeId: scope,
    owner,
    roles: [{ key: 'boxer', permissions: KEYS, source: 'vertical' }],
    ownerRoleKey: 'boxer',
  });
  if (rostered) await sweeper().noteScope(tenant, scope);
  return { tenant, scope, owner };
};

beforeAll(async () => {
  // The inter-file reload lands on the first call of this file (do-warmup.ts).
  await warmDurableObject(() => runInDurableObject(sweeper() as unknown as DurableObjectStub, (_i, state) => state.storage.getAlarm()));
});

purgeDueByEventContractSuite('adapter-cloudflare', async () => ({
  host,
  freshScope: () => freshScope(),
  raw,
  alarmAt: (_t, s) => alarmAt(s),
  fireAlarm: async (_t, s) => {
    await fire(s);
  },
  // As the sweeper's own pass calls it: it can take the alarm's call.
  pass: (t, s) => host.runDueSchedules(MODULE, t, s, { alarmRunsPurges: true }),
  // Nothing armed, and the real alarm held off for the pass's re-arm (`holdAlarm`).
  forgetAlarm: (t, s) => holdAlarm(t, s),
  passRunsPurges: false,
  cleanup: async () => {},
}));

describe('who a scope’s purge alarm asks, and what a no means (#3540)', () => {
  const world = async (rostered = true) => {
    const { scope } = await freshScope(rostered);
    const stub = await host.getScope(owner, tenant, scope);
    const exists = async (boxId: string) => ((await stub.invoke('trash/box-exists', { boxId })) as { exists: boolean }).exists;
    const overdueBox = async () => {
      const id = ulid();
      await stub.invoke('trash/add-box', { id, name: `box ${id}` });
      await stub.invoke('trash/trash-box', { boxId: id });
      const at = new Date(Date.now() - (TBOX_PURGE_DAYS + 1) * DAY).toISOString();
      await raw(tenant, scope, `INSERT INTO _substrat_state_moves (entity_type, entity_id) VALUES ('tbox', ?)`, [id]);
      await raw(tenant, scope, `UPDATE trash_boxes SET _substrat_trashed_at = ? WHERE id = ?`, [at, id]);
      await raw(tenant, scope, `DELETE FROM _substrat_state_moves WHERE entity_type = 'tbox' AND entity_id = ?`, [id]);
      return id;
    };
    return { scope, stub, exists, overdueBox };
  };

  it('a copy arms nothing: a fork, a snapshot or a preview runs no schedule', async () => {
    const w = await world();
    await (scopeDo(w.scope) as unknown as { markCopy(): Promise<boolean> }).markCopy();
    await w.overdueBox();
    expect(await alarmAt(w.scope)).toBeNull();
  });

  it('a scope off the sweeper’s roster purges nothing from its alarm, which is not re-armed, and a call re-arms it no sooner than the cadence', async () => {
    const w = await world(false);
    const id = await w.overdueBox();
    expect(await runDurableObjectAlarm(scopeDo(w.scope))).toBe(true);
    expect(await alarmAt(w.scope)).toBeNull();
    // Any call's tail arms the alarm for what is due — held off for the purge cadence (an hour).
    const before = Date.now();
    expect(await w.exists(id)).toBe(true);
    expect(await alarmAt(w.scope)).toBeGreaterThanOrEqual(before + 59 * 60_000);
  });

  it('the sweeper’s own pass leaves a due purge to the alarm, which then runs it', async () => {
    const w = await world();
    const id = await w.overdueBox();
    await holdAlarm(tenant, w.scope);
    const outcome = await sweeper().sweepNow();
    expect('error' in outcome).toBe(false);
    expect(await w.exists(id)).toBe(true);
    expect(await alarmAt(w.scope)).not.toBeNull();
    expect(await fire(w.scope)).toBe(true);
    expect(await w.exists(id)).toBe(false);
  });

  it('counts a purge a pass runs as the cadence’s and one the alarm runs as due (K-69)', async () => {
    const w = await world();
    const object = scopeDo(w.scope).id.toString();
    const scheduled = () =>
      ((globalThis as unknown as Record<symbol, unknown>)[SCOPE_WORK_POINTS] as { blobs: string[] }[] | undefined ?? [])
        .filter((p) => p.blobs[2] === object && ['schedule', 'purge', 'sweep'].includes(p.blobs[5]!))
        .map((p) => `${p.blobs[5]}/${p.blobs[7]}`);
    // A pass on its cadence, from a sweeper that runs the purge itself.
    await w.overdueBox();
    expect((await host.runDueSchedules(MODULE, tenant, w.scope)).fired).toBe(1);
    // And the sweeper's own pass, which leaves the next due purge to the alarm and arms it.
    await w.overdueBox();
    await holdAlarm(tenant, w.scope);
    expect('error' in (await sweeper().sweepNow())).toBe(false);
    const byPass = scheduled();
    expect(byPass).toContain('purge/cadence');
    expect(byPass.every((p) => p.endsWith('/cadence'))).toBe(true);
    // The scope's own alarm, for the row due by event.
    expect(await fire(w.scope)).toBe(true);
    const byAlarm = scheduled().slice(byPass.length);
    expect(byAlarm).toContain('purge/due');
    expect(byAlarm.every((p) => p.endsWith('/due'))).toBe(true);
  });

  it('a purge come due with the alarm set for later is re-armed by the pass, which says so (overdue, K-69)', async () => {
    const w = await world();
    // A bin due in a week, handed over by a pass: a first hand-over is not a lost alarm.
    const later = ulid();
    await w.stub.invoke('trash/add-box', { id: later, name: `box ${later}` });
    await w.stub.invoke('trash/trash-box', { boxId: later });
    expect(await host.runDueSchedules(MODULE, tenant, w.scope, { alarmRunsPurges: true })).toMatchObject({ byAlarm: 1 });
    // A row due now, the alarm still set for the week's.
    const id = await w.overdueBox();
    expect(await alarmAt(w.scope)).toBeGreaterThan(Date.now() + DAY);
    expect(await host.runDueSchedules(MODULE, tenant, w.scope, { alarmRunsPurges: true })).toMatchObject({ fired: 0, byAlarm: 1, overdue: 1 });
    await vi.waitFor(async () => expect(await w.exists(id)).toBe(false), { timeout: 5_000, interval: 50 });
  });

  it('a pass from a sweeper that cannot take the alarm’s call still purges, so a mixed deploy loses nothing', async () => {
    const w = await world();
    const id = await w.overdueBox();
    const report = await host.runDueSchedules(MODULE, tenant, w.scope);
    expect(report.fired).toBe(1);
    expect(await w.exists(id)).toBe(false);
  });
});

/**
 * #3540, step 2: a schedule declared `due: 'event'`, on the same scopes and sweeper. The pass says it
 * takes `runScopeDue` (`alarmRunsDue`), which the scope remembers; from then on the alarm covers the
 * schedule. `holdDue` keeps that, where `holdAlarm` above writes the purge-only state.
 */
const holdDue = (t: TenantId, s: ScopeId) =>
  runInDurableObject(scopeDo(s), async (_i, state) => {
    await state.storage.deleteAlarm();
    const held = await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY);
    await state.storage.put(PURGE_ALARM_KEY, {
      tenantId: t,
      scopeId: s,
      notBefore: Date.now() + 365 * DAY,
      ...(held?.schedules ? { schedules: true as const } : {}),
    } satisfies PurgeAlarmState);
  });
const fireDue = async (s: ScopeId): Promise<boolean> => {
  await runInDurableObject(scopeDo(s), async (_i, state) => {
    const held = await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY);
    if (held?.notBefore !== undefined) {
      await state.storage.put(PURGE_ALARM_KEY, { tenantId: held.tenantId, scopeId: held.scopeId, ...(held.schedules ? { schedules: true as const } : {}) });
    }
  });
  return runDurableObjectAlarm(scopeDo(s));
};
const duePass = (t: TenantId, s: ScopeId) => host.runDueSchedules(DUE_MODULE, t, s, { alarmRunsPurges: true, alarmRunsDue: true });

scheduleDueByEventContractSuite('adapter-cloudflare', async () => ({
  host,
  freshScope: () => freshScope(),
  raw,
  alarmAt: (_t, s) => alarmAt(s),
  fireAlarm: async (_t, s) => {
    await fireDue(s);
  },
  // As the sweeper's own pass calls it: it can take the alarm's `runScopeDue`.
  pass: duePass,
  forgetAlarm: (t, s) => holdDue(t, s),
  passRunsDue: false,
  cleanup: async () => {},
}));

describe('who a due-by-event schedule’s alarm asks, and an older sweeper (#3540)', () => {
  const overdue = async (rostered = true) => {
    const { scope } = await freshScope(rostered);
    const stub = await host.getScope(owner, tenant, scope);
    const id = ulid();
    const past = new Date(Date.now() - 1_000).toISOString();
    await raw(tenant, scope, 'INSERT INTO due_reminders (id, at) VALUES (?, ?)', [id, past]);
    const fires = async () => ((await stub.invoke('due/fires', { id })) as { fires: number }).fires;
    return { scope, fires };
  };

  it('a pass from a sweeper that cannot take `runScopeDue` runs the schedule on its cadence, and the scope arms nothing for it', async () => {
    const w = await overdue();
    // The pass of a sweeper carrying #3580 alone: it says it takes purges, not due schedules.
    const report = await host.runDueSchedules(DUE_MODULE, tenant, w.scope, { alarmRunsPurges: true });
    expect(report.fired).toBe(1);
    expect(await w.fires()).toBe(1);
    // On the form now, but no pass has said the sweeper takes the call: nothing is armed for it.
    await raw(tenant, w.scope, `UPDATE _substrat_schedule_state SET due_at = ? WHERE kind = 'schedule' AND schedule_op = 'due/fire'`, [
      new Date(Date.now() + DAY).toISOString(),
    ]);
    await w.fires();
    expect(await alarmAt(w.scope)).toBeNull();
  });

  it('the sweeper’s own pass leaves a due schedule to the alarm, which runs it through `runScopeDue`', async () => {
    const w = await overdue();
    expect((await duePass(tenant, w.scope)).fired).toBe(1); // the first run, on the cadence
    await raw(tenant, w.scope, 'INSERT INTO due_reminders (id, at) VALUES (?, ?)', [ulid(), new Date(Date.now() - 1_000).toISOString()]);
    await raw(tenant, w.scope, `UPDATE _substrat_schedule_state SET due_at = ? WHERE kind = 'schedule' AND schedule_op = 'due/fire'`, [
      new Date(Date.now() - 1_000).toISOString(),
    ]);
    await holdDue(tenant, w.scope);
    const outcome = await sweeper().sweepNow();
    expect('error' in outcome).toBe(false);
    const [left] = await runInDurableObject(scopeDo(w.scope), (_i, state) =>
      state.storage.sql.exec('SELECT COUNT(*) AS n FROM due_reminders WHERE fired_at IS NULL').toArray(),
    );
    expect(left).toEqual({ n: 1 });
    expect(await fireDue(w.scope)).toBe(true);
    const [after] = await runInDurableObject(scopeDo(w.scope), (_i, state) =>
      state.storage.sql.exec('SELECT COUNT(*) AS n FROM due_reminders WHERE fired_at IS NULL').toArray(),
    );
    expect(after).toEqual({ n: 0 });
  });

  it('counts a declared schedule through a system door as `schedule`, and any other call through one as `system`, with no trigger (#3316)', async () => {
    const w = await overdue();
    const object = scopeDo(w.scope).id.toString();
    const invokes = () =>
      ((globalThis as unknown as Record<symbol, unknown>)[SCOPE_WORK_POINTS] as { blobs: string[] }[] | undefined ?? [])
        .filter((p) => p.blobs[2] === object && p.blobs[6] === 'invoke')
        .map((p) => `${p.blobs[5]}/${p.blobs[7]}`);
    const before = invokes().length;
    const system = await host.getSystemScope(DUE_MODULE, tenant, w.scope);
    // The app's own code acting as the module, as its sweep does: no schedule ran it, so it is no
    // cadence's cost. A read the module holds no key for, refused, and counted all the same.
    await expect(() => system.invoke('due/fires', { id: ulid() })).rejects.toMatchObject({ code: 'permission_denied' });
    // The schedule the module declares, through the same door.
    await system.invoke('due/fire', {});
    expect(invokes().slice(before)).toEqual(['system/', 'schedule/cadence']);
  });

  it('a copy arms nothing for a due schedule either', async () => {
    const w = await overdue();
    // On the form, and the sweeper takes the call: a primary scope would arm for the reminder below.
    await duePass(tenant, w.scope);
    await (scopeDo(w.scope) as unknown as { markCopy(): Promise<boolean> }).markCopy();
    await (await host.getScope(owner, tenant, w.scope)).invoke('due/add', { id: ulid(), at: new Date(Date.now() + DAY).toISOString() });
    expect(await alarmAt(w.scope)).toBeNull();
  });
});

/**
 * #3540, the next step: the scope runs its due work itself, through the vertical's own host — the one
 * `mountPlatformSurface` registers under `SCOPE_DUE_HOST_KEY` — once a pass has said it leaves that work
 * to the alarm. No sweeper is asked, so a scope off the sweeper's roster shows it: the sweeper would
 * have answered that one `held`. The sweeper stays the safety net, and the fallback when no host is given.
 */
describe('a scope runs its due work from its own alarm, without the sweeper (#3540)', () => {
  const slot = globalThis as unknown as Record<symbol, unknown>;
  const KEY = Symbol.for(SCOPE_DUE_HOST_KEY);
  const register = (hostFor: (e: typeof env) => unknown) => {
    slot[KEY] = hostFor;
  };
  beforeAll(() => register((e) => purgeDueHost(e.PURGE_DUE_SCOPE)));
  afterAll(() => {
    delete slot[KEY];
  });

  /** The alarm held off, every flag the scope recorded kept (`holdAlarm` writes the purge-only state). */
  const hold = (s: ScopeId) =>
    runInDurableObject(scopeDo(s), async (_i, state) => {
      await state.storage.deleteAlarm();
      const held = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
      await state.storage.put(PURGE_ALARM_KEY, { ...held, notBefore: Date.now() + 365 * DAY } satisfies PurgeAlarmState);
    });
  const fireNow = async (s: ScopeId): Promise<boolean> => {
    await runInDurableObject(scopeDo(s), async (_i, state) => {
      const { notBefore: _gone, ...held } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))!;
      await state.storage.put(PURGE_ALARM_KEY, held satisfies PurgeAlarmState);
    });
    return runDurableObjectAlarm(scopeDo(s));
  };
  const stateOf = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY));
  const binned = async (rostered: boolean) => {
    const { scope } = await freshScope(rostered);
    const stub = await host.getScope(owner, tenant, scope);
    const id = ulid();
    await stub.invoke('trash/add-box', { id, name: `box ${id}` });
    await stub.invoke('trash/trash-box', { boxId: id });
    const at = new Date(Date.now() - (TBOX_PURGE_DAYS + 1) * DAY).toISOString();
    await raw(tenant, scope, `INSERT INTO _substrat_state_moves (entity_type, entity_id) VALUES ('tbox', ?)`, [id]);
    await raw(tenant, scope, `UPDATE trash_boxes SET _substrat_trashed_at = ? WHERE id = ?`, [at, id]);
    await raw(tenant, scope, `DELETE FROM _substrat_state_moves WHERE entity_type = 'tbox' AND entity_id = ?`, [id]);
    const exists = async () => ((await stub.invoke('trash/box-exists', { boxId: id })) as { exists: boolean }).exists;
    return { scope, exists };
  };

  it('once a pass leaves a purge to the alarm, the alarm runs it with no sweeper, once', async () => {
    const w = await binned(false);
    await hold(w.scope);
    // The pass leaves it here, re-arms the alarm and remembers that it does; it purges nothing itself.
    const pass = await host.runDueSchedules(MODULE, tenant, w.scope, { alarmRunsPurges: true });
    expect(pass.fired).toBe(0);
    expect((await stateOf(w.scope))?.passDefers).toBe(true);
    expect(await fireNow(w.scope)).toBe(true);
    expect(await w.exists()).toBe(false);
    // Nothing left due: nothing armed, and a later pass runs nothing either.
    expect(await alarmAt(w.scope)).toBeNull();
    expect((await host.runDueSchedules(MODULE, tenant, w.scope, { alarmRunsPurges: true })).fired).toBe(0);
  });

  it('a due-by-event schedule the pass left to the alarm runs once, from the alarm alone', async () => {
    const { scope } = await freshScope(false);
    const stub = await host.getScope(owner, tenant, scope);
    const past = () => new Date(Date.now() - 1_000).toISOString();
    await raw(tenant, scope, 'INSERT INTO due_reminders (id, at) VALUES (?, ?)', [ulid(), past()]);
    expect((await duePass(tenant, scope)).fired).toBe(1); // the first run, on the cadence
    const id = ulid();
    await raw(tenant, scope, 'INSERT INTO due_reminders (id, at) VALUES (?, ?)', [id, past()]);
    await raw(tenant, scope, `UPDATE _substrat_schedule_state SET due_at = ? WHERE kind = 'schedule' AND schedule_op = 'due/fire'`, [past()]);
    // Its cadence has come too, and the pass still leaves it to the alarm.
    await raw(tenant, scope, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule' AND schedule_op = 'due/fire'`, [
      new Date(Date.now() - DAY).toISOString(),
    ]);
    await hold(scope);
    expect((await duePass(tenant, scope)).fired).toBe(0);
    expect(await fireNow(scope)).toBe(true);
    expect(((await stub.invoke('due/fires', { id })) as { fires: number }).fires).toBe(1);
    // Nothing left due: nothing armed, and the pass runs nothing either.
    expect(await alarmAt(scope)).toBeNull();
    expect((await duePass(tenant, scope)).fired).toBe(0);
    expect(((await stub.invoke('due/fires', { id })) as { fires: number }).fires).toBe(1);
  });

  it('until a pass has left the work to it, the alarm asks the sweeper, since an older pass still runs it', async () => {
    // Armed by its commit alone: no pass has said anything. Off the roster, so the sweeper refuses it.
    // Provisioned by a bundle with no host of its own, which takes nothing at provision.
    delete slot[KEY];
    const w = await binned(false).finally(() => register((e) => purgeDueHost(e.PURGE_DUE_SCOPE)));
    await hold(w.scope);
    expect((await stateOf(w.scope))?.passDefers).toBeUndefined();
    await runInDurableObject(scopeDo(w.scope), (_i, state) => state.storage.setAlarm(Date.now() + 365 * DAY));
    expect(await fireNow(w.scope)).toBe(true);
    expect(await w.exists()).toBe(true);
  });

  it('a scope its lifecycle holds runs nothing from its alarm, which waits the cadence', async () => {
    const w = await binned(false);
    await hold(w.scope);
    await host.runDueSchedules(MODULE, tenant, w.scope, { alarmRunsPurges: true });
    await (scopeDo(w.scope) as unknown as { setLifecycle(next: unknown, t?: TenantId): Promise<unknown> }).setLifecycle(
      { scope: 'suspended', tenant: 'active', at: new Date().toISOString(), revision: { epoch: 1, scope: 1, tenant: 0 } },
      tenant,
    );
    const before = Date.now();
    expect(await fireNow(w.scope)).toBe(true);
    expect(await alarmAt(w.scope)).toBeNull();
    expect((await stateOf(w.scope))?.notBefore).toBeGreaterThanOrEqual(before + 59 * 60_000);
    await (scopeDo(w.scope) as unknown as { setLifecycle(next: unknown, t?: TenantId): Promise<unknown> }).setLifecycle(
      { scope: 'active', tenant: 'active', at: new Date().toISOString(), revision: { epoch: 1, scope: 2, tenant: 0 } },
      tenant,
    );
    expect(await w.exists()).toBe(true);
  });

  it('a bundle that gives the scope no host leaves the run to the sweeper, so nothing is stranded', async () => {
    register(() => {
      throw new Error('no host in this bundle');
    });
    try {
      const w = await binned(true);
      await hold(w.scope);
      await host.runDueSchedules(MODULE, tenant, w.scope, { alarmRunsPurges: true });
      expect(await fireNow(w.scope)).toBe(true);
      expect(await w.exists()).toBe(false);
    } finally {
      register((e) => purgeDueHost(e.PURGE_DUE_SCOPE));
    }
  });
});

/**
 * D-85 (#3752): a run started by `ctx.jobs.start` is driven from its scope's own alarm, never from a
 * pass over scopes (K-69). The commit arms the alarm for it; the alarm runs it through the vertical's
 * own host, which registers the job's handler, and a declared job with no handler fails on its record.
 */
describe('a run started from an operation is driven by its scope’s alarm (D-85)', () => {
  const slot = globalThis as unknown as Record<symbol, unknown>;
  const KEY = Symbol.for(SCOPE_DUE_HOST_KEY);
  beforeAll(() => {
    slot[KEY] = (e: typeof env) => {
      const h = purgeDueHost(e.PURGE_DUE_SCOPE);
      h.registerModule(jobStartMod);
      h.registerJob(moduleId.parse(JOB_START_MODULE_ID), 'js-encode', () => ({ done: true }));
      return h;
    };
  });
  afterAll(() => {
    delete slot[KEY];
  });

  it('a start arms the alarm, which runs the declared run and fails the one nothing handles', async () => {
    const { scope } = await freshScope(false);
    // The pass that says the alarm takes the scope's due work, as a sweeper carrying #3540 does.
    await duePass(tenant, scope);
    await holdDue(tenant, scope);
    expect(await alarmAt(scope)).toBeNull();
    const stub = await host.getScope(owner, tenant, scope);
    const encode = (await stub.invoke('js/start', { job: 'js-encode', payload: { episodeId: 'ep-1' } })) as JobStarted;
    const orphan = (await stub.invoke('js/start', { job: 'js-orphan', payload: {} })) as JobStarted;
    expect(await alarmAt(scope)).not.toBeNull();
    expect(await fireDue(scope)).toBe(true);
    const runs = new Map((await host.jobRuns(tenant, scope)).map((r) => [r.id, r]));
    expect(runs.get(encode.runId)).toMatchObject({ status: 'done', definitionVersion: 2 });
    expect(runs.get(orphan.runId)).toMatchObject({ status: 'failed', lastError: JOB_NOT_PLACED_NOTE });
    // Each end reached the module's consumer from inside the alarm's own drive.
    expect(((await stub.invoke('js/ended', {})) as { status: string }[]).map((r) => r.status)).toEqual(['done', 'failed']);
    // Nothing left due, and nothing for a declared job armed again.
    expect(await alarmAt(scope)).toBeNull();
  });
});
