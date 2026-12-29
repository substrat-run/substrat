/**
 * The floor under a facet answering its alarm with a past wake (`scope-supervisor-do.ts`, `#floored`): slowed,
 * 1 s doubling on each past answer to a minute while the object stays in memory, never dropped; an alarm the
 * runtime starts a little before the wake it answers is not slowed; and a later real wake is set as answered.
 *
 * Each run is `alarm()` called as the runtime calls it, with the time it fired for (`runDurableObjectAlarm` passes
 * none, and the floor is judged against that time).
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { PAST_WAKE_FLOOR_MAX_MS, PAST_WAKE_FLOOR_MS } from '../src/scope-supervisor-do.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());

interface Stub {
  probe(): Promise<{ alarms: number }>;
  wakeAnswer(at: number | null, relative?: boolean): Promise<void>;
}

const host = new CloudflareScopeHost({ scope: e.HELD_SCOPE, permissions });
for (const m of MODULES) host.registerModule(m);
const stubOf = (s: ScopeId) => e.HELD_SCOPE.get(e.HELD_SCOPE.idFromName(s)) as DurableObjectStub & Stub;

const alarmOf = (stub: DurableObjectStub) => runInDurableObject(stub, (_i, state) => state.storage.getAlarm());

/** Run the standing alarm as the runtime does: gone first, then `alarm()` with the time it was for. */
const fire = (stub: DurableObjectStub, isRetry = false) =>
  runInDurableObject(stub, async (instance, state) => {
    const at = await state.storage.getAlarm();
    if (at === null) throw new Error('past-wake-floor test: no alarm standing');
    await state.storage.deleteAlarm();
    await (instance as unknown as { alarm(info: AlarmInvocationInfo): Promise<void> }).alarm({ isRetry, retryCount: isRetry ? 1 : 0, scheduledTime: at });
    return at;
  });

/**
 * From here on, until it resets, the object's alarm is held in memory and never fired by the runtime, which
 * would run one set in the past by itself, racing the test; only `fire` runs it.
 */
const heldAlarm = (stub: DurableObjectStub) =>
  runInDurableObject(stub, async (_i, state) => {
    let at: number | null = await state.storage.getAlarm();
    await state.storage.deleteAlarm();
    const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
    // As workerd stores it: a time in the past is now.
    storage['setAlarm'] = async (t: unknown) => {
      at = Math.max(Number(t instanceof Date ? t.getTime() : t), Date.now());
    };
    storage['getAlarm'] = async () => at;
    storage['deleteAlarm'] = async () => {
      at = null;
    };
  });

/** A scope with no alarm standing and nothing wanted, and the facet's alarm runs so far. */
async function quiet(): Promise<{ s: ScopeId; stub: DurableObjectStub & Stub; alarms: number }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'first' });
  const stub = stubOf(s);
  while ((await alarmOf(stub)) !== null) await fire(stub);
  return { s, stub, alarms: (await stub.probe()).alarms };
}


describe('a facet that answers its alarm with a past wake', () => {
  it('is slowed and never dropped: run again no earlier than 1 s after, the step doubling to a minute, every run entering it', async () => {
    const { stub, alarms } = await quiet();
    await heldAlarm(stub);
    await stub.wakeAnswer(Date.now() - 60_000);
    // Found by a call, a past wake is only late: it runs at once.
    expect((await alarmOf(stub))!).toBeLessThanOrEqual(Date.now());

    const warn = vi.spyOn(console, 'warn');
    let running = await fire(stub);
    const steps: number[] = [];
    for (let i = 0; i < 7; i++) {
      steps.push((await alarmOf(stub))! - running);
      running = await fire(stub);
    }
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('past-wake-floor'));
    warn.mockRestore();
    expect(steps).toEqual([1, 2, 4, 8, 16, 32, 60].map((n) => n * PAST_WAKE_FLOOR_MS));
    expect(steps.at(-1)).toBe(PAST_WAKE_FLOOR_MAX_MS);
    expect((await stub.probe()).alarms).toBe(alarms + 8);
    // One line, when the step first passed 8 s, with ids only.
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([{ event: 'scope-supervisor.past-wake-floor', scope: expect.stringMatching(/^[0-9a-f]{64}$/), stepMs: 16_000 }]);
  });

  it('is not slowed when the runtime starts the alarm a little before the wake it answers', async () => {
    const { stub } = await quiet();
    await heldAlarm(stub);
    const wake = Date.now() + 300;
    await stub.wakeAnswer(wake);
    const next = await runInDurableObject(stub, async (instance, state) => {
      await state.storage.deleteAlarm();
      await (instance as unknown as { alarm(info: AlarmInvocationInfo): Promise<void> }).alarm({ isRetry: false, retryCount: 0, scheduledTime: wake });
      return state.storage.getAlarm();
    });
    await stub.wakeAnswer(null);
    expect(next! - wake).toBeLessThan(PAST_WAKE_FLOOR_MS);
  });

  it('is on time with its later real wake, and the step starts over', async () => {
    const { stub } = await quiet();
    await heldAlarm(stub);
    const past = Date.now() - 60_000;
    await stub.wakeAnswer(past);
    await fire(stub);
    await fire(stub);
    // Its answers become real ones, each ahead of the run: the call's brings the alarm in, and the run's is set as answered.
    await stub.wakeAnswer(5_000, true);
    const before = Date.now();
    await fire(stub);
    const after = Date.now();
    const next = (await alarmOf(stub))!;
    expect(next).toBeGreaterThanOrEqual(before + 5_000);
    expect(next).toBeLessThanOrEqual(after + 5_000);
    // The same past answer again is 1 s out after the run.
    await stub.wakeAnswer(past);
    const running = await fire(stub);
    expect((await alarmOf(stub))! - running).toBe(PAST_WAKE_FLOOR_MS);
  });
});
