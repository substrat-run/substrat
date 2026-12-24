/**
 * K-69: the roster gate on the scope's own path. The sweeper's roster is what keeps a copy, a scope this
 * deployment no longer serves, or one it never provisioned from running recurring work; the scope's
 * own alarm ran its work once a pass or a provision had handed it over, and asked the roster nothing.
 * With `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm` (`FirstDueScopeDO`, test/worker.ts) the scope holds the
 * roster's word itself: the platform notes it on provision, seat and reconcile, beside the sweeper's
 * `noteScope`, and its alarm acts only on that note, never on a copy, a carried-away store or a reaped
 * one. Where it cannot tell, it acts on nothing, and the pass keeps the work.
 *
 * Every silent case here ends with no sweeper asked: the gate drops the alarm's record before the
 * alarm reaches its host or its sweeper, so the scope is silent by itself.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { permissionKey, principalId, scopeId, SCOPE_DUE_HOST_KEY, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { scheduleMod } from '@substrat-run/contract-tests';
import { PURGE_ALARM_KEY, type PurgeAlarmState } from '../src/scope-do.js';
import { SCOPE_SWEEPER_NAME } from '../src/scope-sweeper-do.js';
import { cadenceDueHost } from './worker.js';
import { warmDurableObject } from './do-warmup.js';

const SCHED = scheduleMod.manifest.id;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const host = cadenceDueHost(env.FIRST_DUE_SCOPE);
const scopeDo = (s: ScopeId) => env.FIRST_DUE_SCOPE.get(env.FIRST_DUE_SCOPE.idFromName(s));
const sql = (s: ScopeId, q: string, ...params: unknown[]) =>
  runInDurableObject(scopeDo(s), (_i, state) => state.storage.sql.exec(q, ...params).toArray());
const record = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.get<PurgeAlarmState>(PURGE_ALARM_KEY));
const alarmAt = (s: ScopeId) => runInDurableObject(scopeDo(s), (_i, state) => state.storage.getAlarm());
const ticks = async (s: ScopeId) => Number((await sql(s, 'SELECT COUNT(*) AS n FROM sched_ticks'))[0]!['n']);
const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());
const slot = globalThis as unknown as Record<symbol, unknown>;
const KEY = Symbol.for(SCOPE_DUE_HOST_KEY);

const provision = async () => {
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({
    tenantId: tenant,
    scopeId: s,
    owner,
    roles: [{ key: 'boss', permissions: ['due:write', 'due:read'].map((k) => permissionKey.parse(k)), source: 'vertical' }],
    ownerRoleKey: 'boss',
  });
  return s;
};
/** A noted scope whose alarm has run its schedules once, then held off so workerd fires nothing by itself. */
const served = async () => {
  const s = await provision();
  expect(await host.noteServedLocal(tenant, s)).toEqual({ noted: true });
  await vi.waitFor(async () => expect(await ticks(s)).toBe(1), { timeout: 5_000, interval: 50 });
  // The tick is counted inside the run, which then writes its record (with `notBefore`) and re-arms. Held off
  // only once that is over, or its tail lands after the hold and beside the alarm a test fires itself.
  await vi.waitFor(async () => expect(((await record(s)) as PurgeAlarmState | undefined)?.notBefore).toBeDefined(), { timeout: 5_000, interval: 50 });
  await vi.waitFor(async () => expect(await alarmAt(s)).not.toBeNull(), { timeout: 5_000, interval: 50 });
  await runInDurableObject(scopeDo(s), (_i, state) => state.storage.deleteAlarm());
  await sql(s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule'`, new Date(Date.now() - 2 * HOUR).toISOString());
  return s;
};
/**
 * What a pass from before the gate left on a scope: its work handed to the alarm (`passDefers`), and
 * the alarm set. Fired, the alarm either runs the schedules (ticks) or is silent.
 */
const handedOverAndFired = async (s: ScopeId): Promise<void> => {
  await runInDurableObject(scopeDo(s), async (_i, state) => {
    await state.storage.put(PURGE_ALARM_KEY, { tenantId: tenant, scopeId: s, schedules: true, passDefers: true } satisfies PurgeAlarmState);
    await state.storage.setAlarm(Date.now() + 365 * DAY);
  });
  await runDurableObjectAlarm(scopeDo(s));
};
/** Silent by itself: nothing ran, the record is gone (the pass has the work, or nothing does), nothing armed. */
const silent = async (s: ScopeId, ran: number) => {
  expect(await ticks(s)).toBe(ran);
  expect(await record(s)).toBeUndefined();
  expect(await alarmAt(s)).toBeNull();
};

beforeAll(async () => {
  await warmDurableObject(() =>
    runInDurableObject(env.CADENCE_DUE_SWEEPER.get(env.CADENCE_DUE_SWEEPER.idFromName(SCOPE_SWEEPER_NAME)), (_i, state) => state.storage.getAlarm()),
  );
  // The vertical's own host, as `mountPlatformSurface` registers it (FirstDueScopeDO hands its own
  // namespace on as `CADENCE_DUE_SCOPE`).
  slot[KEY] = (e: typeof env) => cadenceDueHost(e.CADENCE_DUE_SCOPE);
});
afterAll(() => {
  delete slot[KEY];
});

describe('the roster gate on the scope’s own path (K-69)', () => {
  it('a noted scope arms its alarm and runs its schedules with no pass', async () => {
    const s = await provision();
    // Provisioned and not yet noted: the scope cannot tell it is served here, and arms nothing.
    expect(await alarmAt(s)).toBeNull();
    expect(await host.noteServedLocal(tenant, s)).toEqual({ noted: true });
    expect(await record(s)).toMatchObject({ schedules: true, passDefers: true });
    await vi.waitFor(async () => expect(await ticks(s)).toBe(1), { timeout: 5_000, interval: 50 });
  });

  it('a scope the platform never noted acts on nothing by itself, and the pass keeps its work', async () => {
    const s = await provision();
    await handedOverAndFired(s);
    await silent(s, 0);
    // Not stranded: asked to take the work, the scope says no, and the pass runs it itself.
    expect(await host.runDueSchedules(SCHED, tenant, s, { alarmRunsPurges: true, alarmRunsDue: true, alarmRunsCadence: true })).toMatchObject({ fired: 2 });
    expect(await ticks(s)).toBe(1);
  });

  it('a restored copy carries no note, marked or not, and stays silent', async () => {
    const source = await served();
    const dump = await host.exportScopeLocal(source);
    const unmarked = scopeId.parse(ulid());
    await host.restoreScopeLocal(unmarked, dump, { sourceScopeId: source, tenantId: tenant });
    await handedOverAndFired(unmarked);
    await silent(unmarked, 1);
    const preview = scopeId.parse(ulid());
    await host.restoreScopeLocal(preview, dump, { sourceScopeId: source, tenantId: tenant, markCopy: { kind: 'preview', forkedFrom: source } });
    await handedOverAndFired(preview);
    await silent(preview, 1);
  });

  it('a noted scope later marked a copy is silent', async () => {
    const s = await served();
    await (scopeDo(s) as unknown as { markCopy(): Promise<boolean> }).markCopy();
    await handedOverAndFired(s);
    await silent(s, 1);
  });

  it('a noted scope whose route a carry moved away is silent', async () => {
    const s = await served();
    await sql(s, `INSERT INTO _substrat_meta (key, value) VALUES ('carried_away', ?)`, JSON.stringify({ to: 'acme-next', at: new Date().toISOString() }));
    await handedOverAndFired(s);
    await silent(s, 1);
  });

  it('a route a carry moves away while the alarm\'s run is in flight is not re-armed after it', async () => {
    const s = await served();
    // The vertical's host, as the alarm builds it for this one run: the carry lands while the run is inside.
    slot[KEY] = (e: typeof env) => {
      const real = cadenceDueHost(e.CADENCE_DUE_SCOPE);
      return new Proxy(real, {
        get: (target, prop) =>
          prop === 'runDueSchedules'
            ? async (...args: Parameters<typeof real.runDueSchedules>) => {
                // What a carry does to the object: the tombstone, and the flag its write door reads.
                await runInDurableObject(scopeDo(s), (i, state) => {
                  state.storage.sql.exec(`INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES ('carried_away', ?)`, JSON.stringify({ to: 'acme-next', at: new Date().toISOString() }));
                  (i as unknown as { carriedAwayCopy: boolean }).carriedAwayCopy = true;
                });
                return target.runDueSchedules(...args);
              }
            : Reflect.get(target, prop, target),
      });
    };
    try {
      await handedOverAndFired(s);
    } finally {
      slot[KEY] = (e: typeof env) => cadenceDueHost(e.CADENCE_DUE_SCOPE);
    }
    // The run held at the door, and the scope is no longer this deployment's to wake: no record, no alarm.
    await silent(s, 1);
  });

  it('a noted scope held by its lifecycle runs nothing', async () => {
    const s = await served();
    await (scopeDo(s) as unknown as { setLifecycle(next: unknown, t: typeof tenant): Promise<unknown> }).setLifecycle(
      { scope: 'suspended', tenant: 'active', at: new Date().toISOString(), revision: { epoch: 1, scope: 1, tenant: 0 } },
      tenant,
    );
    await handedOverAndFired(s);
    expect(await ticks(s)).toBe(1);
  });

  it('a deleted scope is silent, and a note that arrives after the delete is refused', async () => {
    const s = await served();
    await host.deleteScopeLocal(s, tenant);
    expect(await host.noteServedLocal(tenant, s)).toEqual({ noted: false });
    await runInDurableObject(scopeDo(s), async (_i, state) => {
      await state.storage.put(PURGE_ALARM_KEY, { tenantId: tenant, scopeId: s, schedules: true, passDefers: true } satisfies PurgeAlarmState);
      await state.storage.setAlarm(Date.now() + 365 * DAY);
    });
    await runDurableObjectAlarm(scopeDo(s));
    expect(await record(s)).toBeUndefined();
    expect(await alarmAt(s)).toBeNull();
  });

  it('a note for another tenant is refused', async () => {
    const s = await provision();
    expect(await host.noteServedLocal(tenantId.parse(ulid()), s)).toEqual({ noted: false });
    await handedOverAndFired(s);
    await silent(s, 0);
  });
});
