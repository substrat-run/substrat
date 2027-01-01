/**
 * K-69: each step of a scope's one alarm arms its own recovery when it throws. The steps catch their own
 * errors so a thrown alarm does not skip the others; before this, the catch logged and armed nothing, and
 * the scope waited for the control plane's pass. Each test forces one step to throw on a real scope object
 * and checks that the next look is armed, on the step's own back-off, with a log naming the scope.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { principalId, permissionKey, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { DELIVERY_HANDOFF_KEY, type HandoffState } from '../src/delivery-handoff.js';
import { OUTBOX_PRUNE_ALARM_KEY } from '../src/outbox-prune-alarm.js';
import { PURGE_ALARM_KEY, type PurgeAlarmState } from '../src/scope-do.js';
import { SCOPE_WAKE_KEY } from '../src/scope-wake.js';
import { CloudflareScopeHost } from './test-host.js';
import { purgeDueHost } from './worker.js';

const DAY = 86_400_000;
const owner = principalId.parse(ulid());
const USE = permissionKey.parse('perm:use');
const roles = [{ key: 'office-admin', permissions: [USE], source: 'vertical' as const }];
const wakeHost = new CloudflareScopeHost({ scope: env.WAKE_SCOPE });
const dueHost = purgeDueHost(env.PURGE_DUE_SCOPE);

const provision = async (host: CloudflareScopeHost, ns: DurableObjectNamespace) => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles, ownerRoleKey: 'office-admin' });
  return { t, s, stub: ns.get(ns.idFromName(s)) };
};
/** Replace a method of the live object with one that throws, as the step does for a scope it cannot serve. */
const failing = (stub: DurableObjectStub, method: string) =>
  runInDurableObject(stub, (instance) => {
    (instance as unknown as Record<string, unknown>)[method] = async () => {
      throw new Error(`${method} could not run`);
    };
  });
/** Arm far ahead, so the test alone decides when the alarm runs, and run it now. */
const runAlarm = (stub: DurableObjectStub, setup: (state: DurableObjectState) => Promise<void>) =>
  runInDurableObject(stub, async (_i, state) => {
    await setup(state);
    await state.storage.setAlarm(Date.now() + 30 * DAY);
  }).then(() => runDurableObjectAlarm(stub));
const alarmOf = (stub: DurableObjectStub) => runInDurableObject(stub, (_i, state) => state.storage.getAlarm());

const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => errors.mockClear());
const logged = (text: string) => errors.mock.calls.find((c) => String(c[0]).includes(text));

describe('a step of the alarm that throws arms its own recovery', () => {
  it('A2: the due alarm, after its record is read and before it is kept', async () => {
    const { t, s, stub } = await provision(dueHost, env.PURGE_DUE_SCOPE);
    await failing(stub, 'ensureMigrations');
    const before = Date.now();
    expect(await runAlarm(stub, (state) => state.storage.put(PURGE_ALARM_KEY, { tenantId: t, scopeId: s } satisfies PurgeAlarmState))).toBe(true);
    expect(logged('due alarm failed')?.[1]).toMatchObject({ tenantId: t, scopeId: s });
    expect(await alarmOf(stub)).toBeGreaterThan(before);
  });

  it('A3: the handoff retry, when the handoff itself throws, stores the next step of its back-off and arms it', async () => {
    const { t, s, stub } = await provision(wakeHost, env.WAKE_SCOPE);
    await failing(stub, 'handOffCommitted');
    const before = Date.now();
    await runAlarm(stub, (state) => state.storage.put(DELIVERY_HANDOFF_KEY, { tenantId: t, scopeId: s, retries: 2, due: Date.now() - 1 } satisfies HandoffState));
    const kept = await runInDurableObject(stub, (_i, state) => state.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY));
    expect(kept).toMatchObject({ retries: 3 });
    expect(kept!.due).toBeGreaterThan(before);
    expect(await alarmOf(stub)).toBe(kept!.due);
    expect(logged('delivery handoff retry failed')?.[1]).toMatchObject({ tenantId: t, scopeId: s });
  });

  it('A3: a handoff that was acknowledged before it threw keeps the mark it advanced', async () => {
    const { t, s, stub } = await provision(wakeHost, env.WAKE_SCOPE);
    await runInDurableObject(stub, (instance, state) => {
      (instance as unknown as Record<string, unknown>)['handOffCommitted'] = async () => {
        // The round the broker acknowledged: its mark is stored (`keepHandoff`), and then something throws.
        await state.storage.put(DELIVERY_HANDOFF_KEY, { tenantId: t, scopeId: s, marks: { intent: 'B' }, retries: 2, due: Date.now() - 1 } satisfies HandoffState);
        throw new Error('the broker answered after the round was kept');
      };
    });
    await runAlarm(stub, (state) => state.storage.put(DELIVERY_HANDOFF_KEY, { tenantId: t, scopeId: s, marks: { intent: 'A' }, retries: 2, due: Date.now() - 1 } satisfies HandoffState));
    const kept = await runInDurableObject(stub, (_i, state) => state.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY));
    expect(kept?.marks).toEqual({ intent: 'B' });
    expect(kept?.retries).toBe(3);
  });

  it('a retried alarm arms the next look before its steps, so a run the runtime keeps ending is never dropped; a first run writes nothing', async () => {
    const { stub } = await provision(wakeHost, env.WAKE_SCOPE);
    const before = Date.now();
    const first = await runInDurableObject(stub, async (instance, state) => {
      await state.storage.deleteAlarm();
      await (instance as unknown as { alarm(info: { isRetry: boolean }): Promise<void> }).alarm({ isRetry: false });
      return state.storage.getAlarm();
    });
    expect(first).toBeNull();
    const retried = await runInDurableObject(stub, async (instance, state) => {
      await (instance as unknown as { alarm(info: { isRetry: boolean }): Promise<void> }).alarm({ isRetry: true });
      return state.storage.getAlarm();
    });
    expect(retried).toBeGreaterThanOrEqual(before + 14 * 60_000);
  });

  it('A4: the alarm prune, when it cannot judge, is asked again within the day', async () => {
    const { s, stub } = await provision(wakeHost, env.WAKE_SCOPE);
    await failing(stub, 'alarmPruneSubscribers');
    const before = Date.now();
    await runAlarm(stub, (state) => state.storage.put(OUTBOX_PRUNE_ALARM_KEY, { armedFor: Date.now() - 1, ranAt: Date.now() - DAY }));
    const at = await alarmOf(stub);
    expect(at).toBeGreaterThan(before);
    expect(at).toBeLessThan(before + DAY);
    expect(logged('the alarm prune could not judge')?.[1]).toMatchObject({ scopeId: s });
  });

  it('A5: arming the live expiry that throws skips none of the other steps, and is armed again', async () => {
    const { t, s, stub } = await provision(wakeHost, env.WAKE_SCOPE);
    await failing(stub, 'armLiveExpiry');
    let handoffs = 0;
    await runInDurableObject(stub, (instance) => {
      (instance as unknown as Record<string, unknown>)['handOffCommitted'] = async () => {
        handoffs += 1;
      };
    });
    const before = Date.now();
    expect(await runAlarm(stub, (state) => state.storage.put(DELIVERY_HANDOFF_KEY, { tenantId: t, scopeId: s, due: Date.now() - 1 } satisfies HandoffState))).toBe(true);
    expect(handoffs).toBe(1);
    expect(await alarmOf(stub)).toBeGreaterThan(before);
    expect(logged('live expiry could not be armed')?.[1]).toMatchObject({ scopeId: s });
  });
});

type Methods = Record<string, (...a: unknown[]) => unknown>;
/** Notes every write made through `storage`, its synchronous half included, in `writes`; answers how to stop. */
const countWrites = (storage: DurableObjectStorage, writes: string[]): (() => void) => {
  const counted = [
    [storage as unknown as Methods, ['put', 'delete', 'setAlarm', 'deleteAlarm']],
    [storage.kv as unknown as Methods, ['put', 'delete']],
  ] as const;
  for (const [on, names] of counted) {
    for (const name of names) {
      const real = on[name]!.bind(on);
      on[name] = (...a: unknown[]) => {
        writes.push(name === 'put' || name === 'delete' ? `${name} ${typeof a[0] === 'string' ? a[0] : 'many'}` : name);
        return real(...a);
      };
    }
  }
  return () => {
    for (const [on, names] of counted) for (const name of names) delete on[name];
  };
};

const RECOVERY_MS = 15 * 60_000;
/**
 * Run the alarm once with its armed time spent, as the runtime leaves it, and with the first read of one step's
 * record throwing. Counts every storage write the run makes, and answers the alarm it leaves.
 */
const alarmWithReadThrowing = (stub: DurableObjectStub, key: string | null) =>
  runInDurableObject(stub, async (instance, state) => {
    await state.storage.deleteAlarm();
    const storage = state.storage as unknown as Methods;
    const kv = state.storage.kv as unknown as Methods;
    const writes: string[] = [];
    const realGet = storage['get']!.bind(storage);
    storage['get'] = (k: unknown, ...rest: unknown[]) =>
      k === key ? Promise.reject(new Error(`${key} could not be read`)) : realGet(k, ...rest);
    const realKvGet = kv['get']!.bind(kv);
    kv['get'] = (k: unknown) => {
      if (k === key) throw new Error(`${key} could not be read`);
      return realKvGet(k);
    };
    const undo = countWrites(state.storage, writes);
    try {
      await (instance as unknown as { alarm(): Promise<void> }).alarm();
    } finally {
      undo();
      delete storage['get'];
      delete kv['get'];
    }
    return { writes, alarm: await state.storage.getAlarm() };
  });

describe('a step whose first read throws arms the recovery look (K-69)', () => {
  // Before this, each step armed only for a record it had read, so a read that threw left the scope with no alarm:
  // whether its wake, handoff or due record held a look was unknown, and the alarm that ran was that look.
  it.each([
    ['the wake', SCOPE_WAKE_KEY, 'scope wake failed'],
    ['the handoff retry', DELIVERY_HANDOFF_KEY, 'delivery handoff retry failed'],
    ['the due alarm', PURGE_ALARM_KEY, 'due alarm failed'],
  ])('%s', async (_step, key, line) => {
    const { stub } = await provision(wakeHost, env.WAKE_SCOPE);
    const before = Date.now();
    const { writes, alarm } = await alarmWithReadThrowing(stub, key);
    expect(logged(line)).toBeDefined();
    // The recovery look alone, and nothing stored: a record it could not read is not rewritten.
    expect(writes).toEqual(['setAlarm']);
    expect(alarm).toBeGreaterThanOrEqual(before + RECOVERY_MS);
    expect(alarm).toBeLessThanOrEqual(Date.now() + RECOVERY_MS);
  });

  it('BUDGET: an idle scope, whose reads find nothing, writes nothing and arms nothing', async () => {
    const { stub } = await provision(wakeHost, env.WAKE_SCOPE);
    // MEASURED on origin/main before this change, and the same after: no storage write, no alarm.
    expect(await alarmWithReadThrowing(stub, null)).toEqual({ writes: [], alarm: null });
  });
});

describe('a healthy alarm', () => {
  it('writes nothing and arms nothing beyond what it was armed for', async () => {
    const { t, s, stub } = await provision(wakeHost, env.WAKE_SCOPE);
    const writes: string[] = [];
    await runInDurableObject(stub, async (instance, state) => {
      // The three records a healthy run of the steps reads: a handoff not yet due, a prune not yet due.
      await state.storage.put(DELIVERY_HANDOFF_KEY, { tenantId: t, scopeId: s, due: Date.now() + DAY } satisfies HandoffState);
      await state.storage.put(OUTBOX_PRUNE_ALARM_KEY, { armedFor: Date.now() + 2 * DAY, ranAt: Date.now() });
      await state.storage.setAlarm(Date.now() + 30 * DAY);
      const undo = countWrites(state.storage, writes);
      try {
        await (instance as unknown as { alarm(): Promise<void> }).alarm();
      } finally {
        undo();
      }
    });
    // MEASURED on origin/main before these changes, and the same after: the handoff's own time re-armed.
    expect(writes).toEqual(['setAlarm']);
  });
});
void (null as unknown as [ScopeId, TenantId]);
