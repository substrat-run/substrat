/**
 * Track B (`scope-facet-move.ts`, scope-facets.md §6): a move pins the supervisor's tenant, so a scope
 * that is idle when it moves runs its due work with nobody calling it. Until the tenant is pinned the
 * supervisor refuses the facet's calls to the sweeper, and only an invocation pinned it, so such a scope
 * ran no purge and no schedule until something called it. The move pins from its own record: the tenant
 * it read from the source's receipt, which its load held the copy to, on the load's final step, before
 * the route points at the facet. A scope moved before that is pinned by the sweeper's next pass, which
 * names the tenant its roster holds for each schedule it reads (`dueScheduleGate`) and leaves the work to
 * the scope's alarm, which can then ask the sweeper again.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { DUE_MODULE_ID } from '../../contract-tests/dist/schedule-due-module.js';
import { PURGE_ALARM_KEY, type PurgeAlarmState } from '../src/scope-do.js';
import { copyAndSeal, type FacetMoveSide } from '../src/scope-facet-move.js';
import { SCOPE_SWEEPER_NAME, type ScopeSweeperDo } from '../src/scope-sweeper-do.js';
import { PIN_OWNER_ROLE, PIN_ROLES } from './fixture/pin-module.js';
import { pinHost, type PinEnv } from './fixture/worker.js';

const e = env as unknown as PinEnv;
const owner = principalId.parse(ulid());
/** The app that runs both classes: every call goes where the record says. */
const routed = pinHost(e.PIN_OBJECT_SCOPE, e.PIN_SCOPE);
const sweeper = () => e.PIN_SWEEPER.get(e.PIN_SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as unknown as ScopeSweeperDo;
const supervisor = (s: ScopeId) => e.PIN_SCOPE.get(e.PIN_SCOPE.idFromName(s));
const objectDo = (s: ScopeId) => e.PIN_OBJECT_SCOPE.get(e.PIN_OBJECT_SCOPE.idFromName(s));
const objectSql = (s: ScopeId, q: string, ...params: unknown[]) =>
  runInDurableObject(objectDo(s), (_i, state) => state.storage.sql.exec(q, ...params).toArray());
const facetSql = (s: ScopeId, q: string, ...params: unknown[]) =>
  (supervisor(s) as unknown as { fixtureSql(q: string, p: unknown[]): Promise<Record<string, unknown>[]> }).fixtureSql(q, params);
const pinned = (s: ScopeId) =>
  runInDurableObject(supervisor(s), (_i, state) =>
    (state.storage.sql.exec(`SELECT value FROM _substrat_supervisor WHERE key = 'tenant'`).toArray()[0]?.['value'] as string | undefined) ?? null,
  );
/** What a quiet scope runs by itself: whether its binned bin is gone, and how often its reminder fired. */
const done = async (s: ScopeId) => ({
  bins: Number((await facetSql(s, 'SELECT COUNT(*) AS n FROM fixture_bins'))[0]!['n']),
  fires: Number((await facetSql(s, `SELECT fires FROM due_reminders WHERE id = 'r'`))[0]!['fires']),
});
/** What an alarm or a move's wake does shortly: on a busy machine, later than `waitFor`'s own second. */
const eventually = (seen: () => unknown) => vi.waitFor(seen, { timeout: 10_000, interval: 50 });

/**
 * An object-form scope as it runs today, its alarm holding a purge and a `due: 'event'` schedule, both
 * due, and then left alone: its alarm unset, so nothing runs them before the move. On the sweeper's roster.
 */
async function quietScope(): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PIN_ROLES, ownerRoleKey: PIN_OWNER_ROLE });
  await sweeper().noteScope(t, s);
  // Held while it is set up, so the object form's alarm runs nothing of it.
  const hold = (notBefore: number | undefined) =>
    runInDurableObject(objectDo(s), async (_i, state) => {
      const { notBefore: _n, ...held } = (await state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY)) ?? ({ tenantId: t, scopeId: s } as PurgeAlarmState);
      await state.storage.put(PURGE_ALARM_KEY, { ...held, tenantId: t, scopeId: s, ...(notBefore !== undefined ? { notBefore } : {}) } satisfies PurgeAlarmState);
      await state.storage.deleteAlarm();
    });
  await hold(Date.now() + 86_400_000);
  // A pass hands the scope's `due: 'event'` schedule to its alarm.
  await routed.runDueSchedules(DUE_MODULE_ID as never, t, s, { alarmRunsPurges: true, alarmRunsDue: true });
  const scope = await routed.getScope(owner, t, s);
  await scope.invoke('bins/add', { binId: 'b' });
  await scope.invoke('bins/trash', { binId: 'b' });
  await scope.invoke('due/add', { id: 'r', at: new Date(Date.now() - 1_000).toISOString() });
  // The bin past its horizon, as the clock would put it.
  await objectSql(s, `INSERT INTO _substrat_state_moves (entity_type, entity_id) VALUES ('bin', 'b')`);
  await objectSql(s, 'UPDATE fixture_bins SET _substrat_trashed_at = ? WHERE id = ?', new Date(Date.now() - 3 * 86_400_000).toISOString(), 'b');
  await objectSql(s, `DELETE FROM _substrat_state_moves WHERE entity_type = 'bin' AND entity_id = 'b'`);
  await hold(undefined);
  expect(await runInDurableObject(objectDo(s), (_i, state) => state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY))).toMatchObject({ schedules: true });
  return { t, s };
}

/**
 * Count the supervisor's own writes from here on, per table: each statement's rows (index entries
 * included) under its table (the pin's own row as `_substrat_supervisor (tenant)`), each key a `put` or
 * `delete` touches under `kv`, each alarm set or deleted under `alarm`. Installed once on the object's own
 * storage, so the writes later calls make are counted; each call starts the count again, for that storage
 * alone: an earlier test's object, still counting, adds nothing to it. An object that reset has a storage
 * of its own, and gets the counting again.
 */
const TALLY = Symbol.for('substrat.test.pin-tally');
const COUNTED = Symbol.for('substrat.test.pin-tally-installed');
const tallied = (s: ScopeId) =>
  runInDurableObject(supervisor(s), (_i, state) => {
    const g = globalThis as Record<symbol, unknown>;
    g[TALLY] = { storage: state.storage, tally: {} };
    const installed = (g[COUNTED] ??= new WeakSet<object>()) as WeakSet<object>;
    if (installed.has(state.storage)) return;
    installed.add(state.storage);
    const mine = state.storage;
    const add = (table: string, n: number) => {
      const current = g[TALLY] as { storage: object; tally: Record<string, number> };
      if (n > 0 && current.storage === mine) current.tally[table] = (current.tally[table] ?? 0) + n;
    };
    const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
    const sqlApi = state.storage.sql as unknown as { exec: (q: string, ...b: unknown[]) => { rowsWritten: number } };
    const exec = sqlApi.exec.bind(sqlApi);
    sqlApi.exec = (q, ...b) => {
      const cursor = exec(q, ...b);
      const table = /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM|REPLACE\s+INTO)\s+(\w+)/i.exec(q)?.[1];
      // The pin's own row apart from the supervisor's other keys (its wake bookkeeping among them).
      const key = table === '_substrat_supervisor' && b[0] === 'tenant' ? `${table} (tenant)` : table;
      if (key) queueMicrotask(() => add(key, cursor.rowsWritten));
      return cursor;
    };
    for (const method of ['put', 'delete', 'setAlarm', 'deleteAlarm'] as const) {
      const original = storage[method]!.bind(state.storage);
      storage[method] = (key: unknown, ...rest: unknown[]) => {
        const alarm = method === 'setAlarm' || method === 'deleteAlarm';
        add(alarm ? 'alarm' : 'kv', alarm || typeof key === 'string' ? 1 : Array.isArray(key) ? key.length : Object.keys(key as object).length);
        return original(key, ...rest);
      };
    }
  });
const tallyOf = () => ({ ...(globalThis as Record<symbol, { tally: Record<string, number> }>)[TALLY]!.tally });

/**
 * Run the supervisor's wakes due within a minute to their end, so none lands inside a count: the count is of
 * what the call under test writes, not of a wake that happens to fall in it.
 */
async function wakesRun(s: ScopeId): Promise<void> {
  for (let i = 0; i < 50; i++) {
    const at = await runInDurableObject(supervisor(s), (_i, state) => state.storage.getAlarm());
    if (at === null || at > Date.now() + 60_000) return;
    if (!(await runDurableObjectAlarm(supervisor(s)))) await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('the supervisor keeps waking within the minute');
}

/**
 * The object form's class as a host reaches it, each `get` a stub of its own, with `around` given the first
 * call of each method it names: the real stub and the call to make on it (as move-reset.test.ts does).
 */
function objectFormWith(around: Record<string, (stub: DurableObjectStub, call: () => Promise<unknown>) => Promise<unknown>>) {
  return {
    idFromName: (name: string) => e.PIN_OBJECT_SCOPE.idFromName(name),
    get: (id: DurableObjectId) => {
      const stub = e.PIN_OBJECT_SCOPE.get(id);
      const methods = stub as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
      return new Proxy(methods, {
        get: (target, name) => {
          if (typeof name !== 'string' || name === 'then') return undefined;
          return (...args: unknown[]) => {
            const call = () => target[name]!(...args);
            const wrap = around[name];
            if (!wrap) return call();
            delete around[name];
            return wrap(stub, call);
          };
        },
      });
    },
  } as unknown as DurableObjectNamespace;
}

describe('a move pins the supervisor\'s tenant (Track B, scope-facets.md §6)', () => {
  it('an idle scope moved with a purge and a schedule due runs both, with nobody calling it', async () => {
    const { t, s } = await quietScope();
    await routed.moveScopeIntoFacetLocal(s);
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
    expect(await pinned(s)).toBe(t);
    // Nothing calls the scope: the move's own wake runs its alarm, which asks the sweeper.
    await eventually(async () => expect(await done(s)).toEqual({ bins: 0, fires: 1 }));
  });

  it('a rollback and a second move leave the pin as it was', async () => {
    const { t, s } = await quietScope();
    await routed.moveScopeIntoFacetLocal(s);
    await routed.rollbackScopeFromFacetLocal(s);
    expect(await routed.scopeClassLocal(s)).toBe('object');
    expect(await pinned(s)).toBe(t);
    await routed.moveScopeIntoFacetLocal(s);
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
    expect(await pinned(s)).toBe(t);
  });

  it('a move whose objects reset after its done step, before the route moved, keeps the pin, and its retry writes none', async () => {
    const { t, s } = await quietScope();
    // After the load's final step the move seals the source (`wipeCarried`) and then moves the route: both
    // objects reset before the seal, which never arrives, so the source still serves.
    const resetBeforeRoute = async (stub: DurableObjectStub) => {
      expect(await pinned(s)).toBe(t);
      await runInDurableObject(supervisor(s), (_i, state) => state.abort('reset after the done step')).catch(() => undefined);
      await runInDurableObject(stub, (_i, state) => state.abort('reset before the seal')).catch(() => undefined);
      throw new Error('reset before the seal');
    };
    await expect(pinHost(objectFormWith({ wipeCarried: resetBeforeRoute }), e.PIN_SCOPE).moveScopeIntoFacetLocal(s)).rejects.toThrow();
    expect(await routed.scopeClassLocal(s)).toBe('object');
    expect(await pinned(s)).toBe(t);
    // The retry moves the scope and leaves the pin as it stood: no row of it written again.
    await tallied(s);
    await routed.moveScopeIntoFacetLocal(s);
    expect(await routed.scopeClassLocal(s)).toBe('supervised');
    expect(await pinned(s)).toBe(t);
    expect(tallyOf()['_substrat_supervisor (tenant)'] ?? 0).toBe(0);
    await eventually(async () => expect(await done(s)).toEqual({ bins: 0, fires: 1 }));
  });

  it('a scope moved before a move pinned its tenant is pinned by the sweeper\'s next pass, and its alarm then runs its due work', async () => {
    const { t, s } = await quietScope();
    await routed.moveScopeIntoFacetLocal(s);
    // The move's own wake runs what is due first, so the reminder below is the only work left.
    await eventually(async () => expect(await done(s)).toEqual({ bins: 0, fires: 1 }));
    // The moved-out object form's alarm is silenced: it asks the same sweeper, which would pin the tenant
    // the same way the pass does, and this test is about the pass.
    await runInDurableObject(objectDo(s), (_i, state) => state.storage.deleteAlarm());
    // As a move before this one left it: no tenant pinned, and its alarm's sweeper calls refused.
    await runInDurableObject(supervisor(s), async (_i, state) => {
      state.storage.sql.exec(`DELETE FROM _substrat_supervisor WHERE key = 'tenant'`);
      await state.storage.deleteAlarm();
    });
    await runInDurableObject(supervisor(s), (_i, state) => state.abort('pin test: forget the cached pin')).catch(() => undefined);
    // The reminder due again, and its schedule with it, as an operation's `scheduleDue` would make it.
    const at = new Date(Date.now() - 1_000).toISOString();
    await facetSql(s, `UPDATE due_reminders SET fired_at = NULL, fires = 0, at = ?`, at);
    await facetSql(s, `UPDATE _substrat_schedule_state SET due_at = ? WHERE schedule_op = 'due/fire'`, at);
    await runInDurableObject(supervisor(s), (_i, state) => state.storage.setAlarm(Date.now() + 86_400_000));
    await runDurableObjectAlarm(supervisor(s));
    expect(await pinned(s)).toBeNull();
    expect((await done(s)).fires).toBe(0);
    // The sweeper's pass names the tenant its roster holds; the facet's receipt agrees, so it pins.
    // The budget: the pin is one row of `_substrat_supervisor` (2 with its index entry), written by the first
    // pass and never again. A pass forwards only reads (`SUPERVISED_READS`), which reach the warm facet unarmed.
    // The first pass leaves a wake shortly after it; that wake is run out before the second count, so it is
    // never counted as the second pass's. It leaves the alarm an hour out, and the second pass writes it once
    // to bring it back.
    await tallied(s);
    const outcome = await sweeper().sweepNow();
    const first = tallyOf();
    expect('error' in outcome ? outcome.error : null).toBeNull();
    expect(await pinned(s)).toBe(t);
    await wakesRun(s);
    await tallied(s);
    await sweeper().sweepNow();
    const second = tallyOf();
    // As text, so a failure names each table.
    expect(JSON.stringify({ first, second })).toBe(JSON.stringify({ first: { '_substrat_supervisor (tenant)': 2 }, second: { alarm: 1 } }));
    // The refused run left the alarm to ask again after the cadence (an hour): that hour passes, as the
    // clock would, and the alarm now reaches the sweeper.
    const probe = supervisor(s) as unknown as { fixtureGet(k: string): Promise<unknown>; fixturePut(k: string, v: unknown): Promise<void> };
    const { notBefore: _n, untilPass: _u, ...waited } = (await probe.fixtureGet(PURGE_ALARM_KEY)) as PurgeAlarmState;
    await probe.fixturePut(PURGE_ALARM_KEY, waited satisfies PurgeAlarmState);
    await runInDurableObject(supervisor(s), (_i, state) => state.storage.setAlarm(Date.now() + 86_400_000));
    await runDurableObjectAlarm(supervisor(s));
    await eventually(async () => expect((await done(s)).fires).toBe(1));
  });

  it('a load step that is not the last pins nothing', async () => {
    const { t, s } = await quietScope();
    // The destination watched step by step: the pin as each step that is not the last leaves it.
    const to = supervisor(s) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const notLast: (string | null)[] = [];
    const watched = new Proxy(to, {
      get: (target, name) => {
        if (typeof name !== 'string' || name === 'then') return undefined;
        if (name !== 'loadStagedStep') return (...a: unknown[]) => target[name]!(...a);
        return async (...a: unknown[]) => {
          const answer = (await target[name]!(...a)) as { done?: true };
          if (answer.done !== true) notLast.push(await pinned(s));
          return answer;
        };
      },
    }) as unknown as FacetMoveSide;
    const from = objectDo(s) as unknown as FacetMoveSide;
    await copyAndSeal({ scopeId: s, tenantId: t, from, to: watched, toClass: 'supervised', loadPieceRows: 1 });
    expect(notLast.length).toBeGreaterThan(1);
    expect(notLast.every((p) => p === null)).toBe(true);
    // The last step, done and admitted, pins.
    expect(await pinned(s)).toBe(t);
  });
});
