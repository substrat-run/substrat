/**
 * K-69 (no scheduled walk over tenants): a scope with work for the platform wakes itself, and an
 * idle scope arms nothing. The decision (`scope-wake.ts`) first, on its own clock; then the real
 * object (`WakeScopeDO`, test/worker.ts), whose kicks this suite answers by standing in for `fetch`.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { permissionKey, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import { ulid } from '@substrat-run/kernel';
import {
  SCOPE_WAKE_BACKOFF_MS,
  SCOPE_WAKE_EVENTS_DELAY_MS,
  SCOPE_WAKE_INTENTS_DELAY_MS,
  SCOPE_WAKE_KEY,
  SCOPE_WAKE_LAKE_ASK_EVERY_MS,
  SCOPE_WAKE_LAKE_HOLD_MS,
  SCOPE_WAKE_PASS_HOLD_MS,
  keepRegisteredMeanwhile,
  runWake,
  wakeAfterCommit,
  wakeDueAt,
  type ScopeWakeState,
  type WakeAnswer,
  type WakeKick,
} from '../src/scope-wake.js';
import { DELIVERY_HANDOFF_KEY, DELIVERY_MODE_KEY, type DeliveryModeState, type HandoffState } from '../src/delivery-handoff.js';
import { CloudflareScopeHost } from './test-host.js';
import { WAKE_CONTROL_PLANE_URL } from './worker.js';

const ids = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
const NOW = Date.parse('2026-11-25T10:00:00Z');
const nothing = { newestIntent: null, undrainedEvents: false };

describe('the wake decision (scope-wake.ts)', () => {
  const kicks: WakeKick[] = [];
  const answering = (answer: WakeAnswer | null) => async (body: WakeKick) => {
    kicks.push(body);
    return answer;
  };
  beforeEach(() => {
    kicks.length = 0;
  });

  it("asks for the lake of a broker-owned scope only once its oldest event is past the broker's hold, and looks at that instant", async () => {
    const armed = wakeAfterCommit(null, ids, { newestIntent: null, undrainedEvents: true }, NOW)!;
    const look = NOW + SCOPE_WAKE_EVENTS_DELAY_MS;
    const born = NOW - 1_000;
    const work = (now: number) => ({ newestIntent: null, pendingIntents: false, undrainedEvents: true, lake: { oldest: 'E1', youngUntil: born + SCOPE_WAKE_LAKE_HOLD_MS } });
    // Young at the first look: no ask, no retry spent, the look moves to the instant it is old enough.
    const waited = await runWake(armed, look, () => work(look), answering({ events: 'scope' }));
    expect(kicks).toHaveLength(0);
    expect(wakeDueAt(waited)).toBe(born + SCOPE_WAKE_LAKE_HOLD_MS);
    expect(waited!.retries.events).toBeUndefined();
    // At that instant it asks.
    const at = born + SCOPE_WAKE_LAKE_HOLD_MS;
    await runWake(waited!, at, () => work(at), answering({ events: 'scope' }));
    expect(kicks).toHaveLength(1);
    expect(kicks[0]).toMatchObject({ events: true });
  });

  it('K-74: a lake the broker owns is asked for at most once in 65 minutes while the oldest event is young or is the one the last ask left, and always then', async () => {
    const armed = wakeAfterCommit(null, ids, { newestIntent: null, undrainedEvents: true }, NOW)!;
    const work = (young: number, oldest: string) => () => ({ newestIntent: null, pendingIntents: false, undrainedEvents: true, lake: { oldest, youngUntil: young } });
    // Old, nothing asked yet: asks, and the answer is remembered with the oldest event it left.
    let st = (await runWake({ ...armed, due: { events: NOW } }, NOW, work(NOW - 1, 'E1'), answering({ events: 'scope' })))!;
    expect(kicks).toHaveLength(1);
    expect(st.lakeAsked).toEqual({ at: NOW, oldest: 'E1' });
    // The same event still the oldest a minute later: no ask until the hour is out.
    st = (await runWake({ ...st, due: { events: NOW + 60_000 } }, NOW + 60_000, work(NOW - 1, 'E1'), answering({ events: 'scope' })))!;
    expect(kicks).toHaveLength(1);
    expect(wakeDueAt(st)).toBe(NOW + 3_900_000);
    // At the hour it asks again (it hears any switch within it).
    await runWake({ ...st, due: { events: NOW + 3_900_000 } }, NOW + 3_900_000, work(NOW - 1, 'E1'), answering({ events: 'scope' }));
    expect(kicks).toHaveLength(2);
    // A young event only, inside the hour of the last answer: no ask; past the hour, it asks even though young.
    const young = await runWake({ ...st, due: { events: NOW + 120_000 } }, NOW + 120_000, work(NOW + 10 * 60_000, 'E2'), answering({ events: 'scope' }));
    expect(kicks).toHaveLength(2);
    expect(wakeDueAt(young)).toBe(NOW + 10 * 60_000);
    await runWake({ ...st, due: { events: NOW + 4_000_000 } }, NOW + 4_000_000, work(NOW + 4_000_000 + 60_000, 'E3'), answering({ events: 'scope' }));
    expect(kicks).toHaveLength(3);
  });

  it('K-74: with uneven commits a scope of a lake its broker owns still asks about as often as it did, since an empty look keeps the clock', async () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const gap = () => -Math.log(1 - rand()) * 2 * 60_000;
    const DAYS = 3, END = DAYS * 86_400_000;
    let now = 0, events: { id: string; at: number }[] = [{ id: 'E0', at: 0 }], seq = 0, asks = 0, longest = 0, last = 0;
    let next = gap();
    let st: ScopeWakeState | null = wakeAfterCommit(null, ids, { newestIntent: null, undrainedEvents: true }, 0);
    const work = () => {
      events = events.filter((e) => now - e.at < 60_000);
      const o = events[0];
      return { newestIntent: null, pendingIntents: false, undrainedEvents: !!o, lakeOwned: true, ...(o ? { lake: { oldest: o.id, youngUntil: o.at + SCOPE_WAKE_LAKE_HOLD_MS } } : {}) };
    };
    while (true) {
      const at = Math.min(st ? wakeDueAt(st) ?? Infinity : Infinity, next);
      if (at >= END) break;
      now = at;
      if (at === next) {
        events.push({ id: `E${++seq}`, at: now });
        next += gap();
        st = wakeAfterCommit(st, ids, { newestIntent: null, undrainedEvents: true }, now) ?? st;
        continue;
      }
      const w = work();
      st = await runWake(st!, now, () => w, async () => { asks++; longest = Math.max(longest, now - last); last = now; return { events: 'scope' }; });
      st ??= null;
    }
    // About one ask in 65 minutes while commits keep coming, as before; never days of silence.
    expect(asks / DAYS).toBeGreaterThan(15);
    expect(asks / DAYS).toBeLessThan(23);
    expect(longest).toBeLessThan(4 * 3_600_000);
  });

  it('arms nothing for a commit that left no work', () => {
    expect(wakeAfterCommit(null, ids, nothing, NOW)).toBeNull();
    expect(wakeDueAt(null)).toBeNull();
  });

  it('asks for an intent drain within seconds, and only once per new intent', () => {
    const armed = wakeAfterCommit(null, ids, { newestIntent: 'A', undrainedEvents: false }, NOW)!;
    expect(wakeDueAt(armed)).toBe(NOW + SCOPE_WAKE_INTENTS_DELAY_MS);
    // Already armed: a second commit changes nothing.
    expect(wakeAfterCommit(armed, ids, { newestIntent: 'A', undrainedEvents: false }, NOW + 1)).toBeNull();
    // Looked at (`intentsMark`): a commit with no newer intent asks nothing, though `A` is still pending.
    expect(wakeAfterCommit({ ...armed, due: {}, intentsMark: 'A' }, ids, { newestIntent: 'A', undrainedEvents: false }, NOW)).toBeNull();
    expect(wakeAfterCommit({ ...armed, due: {}, intentsMark: 'A' }, ids, { newestIntent: 'B', undrainedEvents: false }, NOW)).not.toBeNull();
  });

  it('coalesces the lake drain over its window and keeps the earliest due', () => {
    const armed = wakeAfterCommit(null, ids, { newestIntent: null, undrainedEvents: true }, NOW)!;
    expect(wakeDueAt(armed)).toBe(NOW + SCOPE_WAKE_EVENTS_DELAY_MS);
    expect(wakeAfterCommit(armed, ids, { newestIntent: null, undrainedEvents: true }, NOW + 60_000)).toBeNull();
    const both = wakeAfterCommit(armed, ids, { newestIntent: 'A', undrainedEvents: true }, NOW + 60_000)!;
    expect(wakeDueAt(both)).toBe(NOW + 60_000 + SCOPE_WAKE_INTENTS_DELAY_MS);
  });

  it('while the control plane owns the phase, looks again on the back-off until the work is gone', async () => {
    let state: ScopeWakeState | null = wakeAfterCommit(null, ids, { newestIntent: 'A', undrainedEvents: false }, NOW);
    const at: number[] = [];
    let now = NOW;
    for (let i = 0; i < SCOPE_WAKE_BACKOFF_MS.length + 1; i++) {
      now = wakeDueAt(state)!;
      state = await runWake(state!, now, () => ({ newestIntent: 'A', pendingIntents: true, undrainedEvents: false }), answering({ platformRequests: 'scope' }));
      at.push(wakeDueAt(state)! - now);
    }
    expect(at).toEqual([...SCOPE_WAKE_BACKOFF_MS, SCOPE_WAKE_BACKOFF_MS.at(-1)]);
    expect(kicks.every((k) => k.platformRequests && !k.events && k.source === 'scope')).toBe(true);
    // The drain took it: the next look asks nothing, and nothing stays armed.
    state = await runWake(state!, wakeDueAt(state)!, () => ({ newestIntent: 'A', pendingIntents: false, undrainedEvents: false }), answering({}));
    expect(kicks).toHaveLength(SCOPE_WAKE_BACKOFF_MS.length + 1);
    expect(wakeDueAt(state)).toBeNull();
    expect(state?.intentsMark).toBe('A');
  });

  it('leaves a phase the pass still owns to the pass, and holds the lake off for an hour', async () => {
    const armed = wakeAfterCommit(null, ids, { newestIntent: 'A', undrainedEvents: true }, NOW)!;
    const then = NOW + SCOPE_WAKE_EVENTS_DELAY_MS;
    // A control plane that predates the answer says nothing, which reads as the pass owning both.
    const state = await runWake(armed, then, () => ({ newestIntent: 'A', pendingIntents: true, undrainedEvents: true }), answering({}));
    expect(kicks).toEqual([{ ...ids, platformRequests: true, events: true, source: 'scope', brokerEnvironments: true }]);
    expect(wakeDueAt(state)).toBeNull();
    expect(state!.eventsHeldUntil).toBe(then + SCOPE_WAKE_PASS_HOLD_MS);
    expect(wakeAfterCommit(state, ids, { newestIntent: 'A', undrainedEvents: true }, then + 1)).toBeNull();
    expect(wakeAfterCommit(state, ids, { newestIntent: 'A', undrainedEvents: true }, then + SCOPE_WAKE_PASS_HOLD_MS + 1)).not.toBeNull();
  });

  it('keeps a phase a commit stored while the alarm’s kick was out', () => {
    const read = { ...ids, due: { events: NOW }, retries: {} };
    // The alarm's look found the lake drained and kept nothing; meanwhile a commit armed an intent.
    const fresh = { ...read, due: { events: NOW, intents: NOW + 2_000 }, intentsMark: 'B' };
    expect(keepRegisteredMeanwhile(read, null, fresh)).toEqual({ ...ids, due: { intents: NOW + 2_000 }, retries: {}, intentsMark: 'B' });
    // Nothing stored meanwhile: the alarm's own answer stands.
    const next = { ...read, due: { events: NOW + 60_000 }, retries: { events: 1 } };
    expect(keepRegisteredMeanwhile(read, next, read)).toBe(next);
  });

  it('a look already due is the alarm\'s: a commit before a late alarm leaves it where it was', () => {
    const late = { ...ids, due: { events: NOW - 1_000, intents: NOW - 1_000 }, retries: {}, intentsMark: 'A' };
    expect(wakeAfterCommit(late, ids, { newestIntent: 'A', undrainedEvents: true }, NOW)).toBeNull();
  });

  it('asks again on the back-off when a kick does not land', async () => {
    const armed = wakeAfterCommit(null, ids, { newestIntent: null, undrainedEvents: true }, NOW)!;
    const then = NOW + SCOPE_WAKE_EVENTS_DELAY_MS;
    const state = await runWake(armed, then, () => ({ newestIntent: null, pendingIntents: false, undrainedEvents: true }), async () => {
      throw new Error('connection refused');
    });
    expect(wakeDueAt(state)).toBe(then + SCOPE_WAKE_BACKOFF_MS[0]!);
    expect(state!.eventsHeldUntil).toBeUndefined();
  });
});

describe('a real scope object wakes itself (WakeScopeDO)', () => {
  const t = tenantId.parse(ulid());
  const owner = principalId.parse(ulid());
  const USE = permissionKey.parse('perm:use');
  const host = new CloudflareScopeHost({ scope: env.WAKE_SCOPE });
  const kicks: { secret: string | null; body: WakeKick }[] = [];
  let answer: WakeAnswer = { platformRequests: 'scope', events: 'scope' };
  let refuseBrokerAsk = false;
  let duringKick: ((from: ScopeId) => Promise<void>) | null = null;
  /** Do `act` once while a kick of `s` itself is out, as a commit that arrives meanwhile does. Another scope's kick leaves it waiting, as in `kicksOf`. */
  const whileKicking = (s: ScopeId, act: () => Promise<unknown>) => {
    duringKick = async (from) => {
      if (from !== s) return;
      duringKick = null;
      await act();
    };
  };
  /** One scope's own kicks: on a slow machine an earlier test's scope may wake by its real alarm meanwhile. */
  const kicksOf = (s: ScopeId) => kicks.map((k) => k.body).filter((b) => b.scopeId === s);
  const realFetch = globalThis.fetch;
  const stubOf = (s: ScopeId) => env.WAKE_SCOPE.get(env.WAKE_SCOPE.idFromName(s));
  const wakeOf = (s: ScopeId) =>
    runInDurableObject(stubOf(s), async (_i, state) => ({
      wake: (await state.storage.get<ScopeWakeState>(SCOPE_WAKE_KEY)) ?? null,
      alarm: await state.storage.getAlarm(),
    }));
  /** Bring the named phases' due times to now, as the clock would, and run the alarm the wake armed. */
  const fireWake = async (s: ScopeId, phases: readonly ('intents' | 'events')[] = ['intents', 'events']) => {
    await runInDurableObject(stubOf(s), async (_i, state) => {
      const w = (await state.storage.get<ScopeWakeState>(SCOPE_WAKE_KEY))!;
      const due = { ...w.due };
      for (const p of phases) if (due[p] !== undefined) due[p] = Date.now() - 1;
      await state.storage.put(SCOPE_WAKE_KEY, { ...w, due });
    });
    // The alarm the wake armed, run now rather than at its time.
    expect(await runDurableObjectAlarm(stubOf(s))).toBe(true);
  };
  const provision = (s: ScopeId) =>
    host.provisionScopeLocal({
      tenantId: t,
      scopeId: s,
      owner,
      roles: [{ key: 'office-admin', permissions: [USE], source: 'vertical' }],
      ownerRoleKey: 'office-admin',
    });

  beforeAll(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== WAKE_CONTROL_PLANE_URL) return realFetch(input, init);
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body)) as WakeKick;
      kicks.push({ secret: headers.get(PLATFORM_SECRET_HEADER), body });
      if (duringKick) await duringKick(scopeId.parse(body.scopeId));
      if (refuseBrokerAsk && body.broker) throw new Error('connection refused');
      return Response.json({ drained: 0, done: 0, failed: 0, pending: 0, drain: 'deferred', wake: answer });
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });
  beforeEach(() => {
    kicks.length = 0;
    refuseBrokerAsk = false;
    duringKick = null;
    answer = { platformRequests: 'scope', events: 'scope' };
  });

  it('an intent arms the alarm within seconds, and the alarm asks for this scope with the platform secret', async () => {
    const s = scopeId.parse(ulid());
    await provision(s);
    const before = Date.now();
    await (await host.getScope(owner, t, s)).invoke('platform/request', { kind: 'test.wake', payload: {} });
    const armed = await wakeOf(s);
    expect(armed.wake!.due.intents).toBeGreaterThanOrEqual(before + SCOPE_WAKE_INTENTS_DELAY_MS);
    expect(armed.alarm).toBeLessThanOrEqual(armed.wake!.due.intents!);

    await fireWake(s, ['intents']);
    expect(kicks.filter((k) => k.body.scopeId === s)).toEqual([
      { secret: 'wake-test-secret', body: { tenantId: t, scopeId: s, platformRequests: true, events: false, source: 'scope', brokerEnvironments: true } },
    ]);
    // The intent is still pending (nobody drained it): looked at again on the back-off.
    const after = await wakeOf(s);
    expect(after.wake!.retries).toEqual({ intents: 1 });
    expect(after.alarm).not.toBeNull();
  });

  it('an idle scope keeps nothing armed and is never asked about', async () => {
    const s = scopeId.parse(ulid());
    await provision(s);
    const stub = await host.getScope(owner, t, s);
    // Its provisioning events shipped by somebody else, as the pass or another kick would have.
    await runInDurableObject(stubOf(s), (_i, state) => {
      state.storage.sql.exec('UPDATE _substrat_outbox SET drained_at = ? WHERE drained_at IS NULL', new Date().toISOString());
    });
    if ((await wakeOf(s)).wake) await fireWake(s);
    expect(await wakeOf(s)).toEqual({ wake: null, alarm: null });
    expect(kicksOf(s)).toEqual([]);
    // A read commits nothing a platform drain wants: still nothing armed.
    await stub.invoke('platform/read-requests');
    expect(await wakeOf(s)).toEqual({ wake: null, alarm: null });
  });

  it('A5: keeps the live mode the answer carries, seeded at what the scope held; reads shadow as off, and drops live when the answer says off', async () => {
    const s = scopeId.parse(ulid());
    await provision(s);
    const modeOf = () => runInDurableObject(stubOf(s), async (_i, state) => (await state.storage.get<DeliveryModeState>(DELIVERY_MODE_KEY)) ?? null);
    const marksOf = () => runInDurableObject(stubOf(s), async (_i, state) => (await state.storage.get<HandoffState>(DELIVERY_HANDOFF_KEY))?.marks ?? null);
    const intent = await (await host.getScope(owner, t, s)).invoke<string>('platform/request', { kind: 'test.wake', payload: {} });
    // K-74: a control plane from before may still say shadow, whose recorder is gone: off.
    answer = { platformRequests: 'scope', events: 'scope', broker: 'shadow' as never };
    await fireWake(s, ['intents']);
    expect(await modeOf()).toBeNull();
    answer = { platformRequests: 'scope', events: 'scope', broker: 'live' };
    await fireWake(s, ['intents']);
    // What the scope held before the mode went on is the drain's: the handoff starts after it.
    expect(await modeOf()).toMatchObject({ mode: 'live' });
    expect(await marksOf()).toMatchObject({ intent });
    await (await host.getScope(owner, t, s)).invoke('platform/request', { kind: 'test.wake', payload: {} });
    answer = { platformRequests: 'scope', events: 'scope', broker: 'off' };
    await fireWake(s, ['intents']);
    expect(await modeOf()).toBeNull();
  });

  it.each(['off', 'shadow' as never] as const)('K-74: a scope told it is live (from %s) asks once for the intents it told no broker of, so they are not held', async (before) => {
    const s = scopeId.parse(ulid());
    await provision(s);
    const stub = await host.getScope(owner, t, s);
    await stub.invoke('platform/request', { kind: 'test.wake', payload: {} });
    answer = { platformRequests: 'scope', events: 'scope', broker: before };
    await fireWake(s, ['intents']);
    answer = { platformRequests: 'scope', events: 'scope', broker: 'live' };
    await fireWake(s, ['intents']);
    const own = { tenantId: t, scopeId: s, platformRequests: true, events: false, source: 'scope', brokerEnvironments: true };
    // The kick that hears it is live, then the ask for what is pending; later ones are ordinary again.
    expect(kicksOf(s)).toEqual([own, own, { ...own, broker: true }]);
    await fireWake(s, ['intents']);
    expect(kicksOf(s).slice(3)).toEqual([own]);
  });

  it('K-74: an ask that does not land leaves the wake armed on its back-off', async () => {
    const s = scopeId.parse(ulid());
    await provision(s);
    await (await host.getScope(owner, t, s)).invoke('platform/request', { kind: 'test.wake', payload: {} });
    answer = { platformRequests: 'scope', events: 'scope', broker: 'live' };
    refuseBrokerAsk = true;
    const before = Date.now();
    await fireWake(s, ['intents']);
    expect(kicksOf(s).map((k) => k.broker)).toEqual([undefined, true]);
    const after = await wakeOf(s);
    expect(after.wake!.retries).toEqual({ intents: 1 });
    expect(after.wake!.due.intents).toBeGreaterThanOrEqual(before + SCOPE_WAKE_BACKOFF_MS[0]!);
    expect(after.alarm).not.toBeNull();
  });

  it('K-74: a scope told it is live with nothing pending asks for nothing more', async () => {
    const s = scopeId.parse(ulid());
    await provision(s);
    await (await host.getScope(owner, t, s)).invoke('test/emit-event', { subject: ulid() });
    answer = { platformRequests: 'scope', events: 'scope', broker: 'live' };
    await fireWake(s);
    expect(kicksOf(s).map((k) => k.broker)).toEqual([undefined]);
  });

  it('K-69: a wake whose step after the kick throws still stores its next look and arms it', async () => {
    const s = scopeId.parse(ulid());
    await provision(s);
    await (await host.getScope(owner, t, s)).invoke('platform/request', { kind: 'test.wake', payload: {} });
    answer = { platformRequests: 'scope', events: 'scope', broker: 'live' };
    // The step that applies the delivery mode the answer carries throws, as it does for a scope that cannot load.
    await runInDurableObject(stubOf(s), (instance) => {
      (instance as unknown as { applyDeliveryMode: () => Promise<boolean> }).applyDeliveryMode = async () => {
        throw new Error('the delivery mode could not be applied');
      };
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = Date.now();
    await fireWake(s, ['intents']);
    const failure = errors.mock.calls.find((c) => String(c[0]).includes('scope wake failed'));
    errors.mockRestore();
    const after = await wakeOf(s);
    // The look after the failed one is stored on the back-off and armed: the work is not left to the pass.
    expect(after.wake!.retries).toEqual({ intents: 1 });
    expect(after.wake!.due.intents).toBeGreaterThanOrEqual(before + SCOPE_WAKE_BACKOFF_MS[0]!);
    expect(after.alarm).not.toBeNull();
    // The line names the scope, what was due and the step that failed.
    expect(failure?.[1]).toMatchObject({ tenantId: t, scopeId: s, step: 'delivery-mode' });
    expect(failure?.[1]).toHaveProperty('due');
  });

  it.each([
    ['intents', 'gone'],
    ['events', 'gone'],
    ['intents', 'standing 40 s past'],
  ] as const)('K-69: a %s look stored in the past with no alarm behind it that will fire (%s) is run by the next call: it arms the alarm and the scope asks', async (phase, alarm) => {
    const s = scopeId.parse(ulid());
    await provision(s);
    const stub = await host.getScope(owner, t, s);
    // What a failed wake left: the look due an hour ago, and the alarm that was to run it gone, or left standing past
    // where the runtime will not fire it (read as such until the object sets one).
    const stuck = { tenantId: t, scopeId: s, due: { [phase]: Date.now() - 3_600_000 }, retries: {} } satisfies ScopeWakeState;
    let undo = () => {};
    await runInDurableObject(stubOf(s), async (_i, state) => {
      await state.storage.put(SCOPE_WAKE_KEY, stuck);
      await state.storage.deleteAlarm();
      if (alarm === 'gone') return;
      const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
      const realGet = storage['getAlarm']!.bind(state.storage);
      const realSet = storage['setAlarm']!.bind(state.storage);
      let set = false;
      storage['getAlarm'] = (...a: unknown[]) => (set ? realGet(...a) : Promise.resolve(Date.now() - 40_000));
      storage['setAlarm'] = (...a: unknown[]) => {
        set = true;
        return realSet(...a);
      };
      undo = () => {
        delete storage['getAlarm'];
        delete storage['setAlarm'];
      };
    });
    try {
      if (phase === 'intents') await stub.invoke('platform/request', { kind: 'test.wake', payload: {} });
      else await stub.invoke('test/emit-event', { subject: ulid() });
      // The next call arms the alarm for the look that is due, and the alarm asks: no look is stored, nothing waits for the pass.
      await vi.waitFor(() => expect(kicksOf(s)).toHaveLength(1), { timeout: 5_000 });
    } finally {
      undo();
    }
  });

  it('K-69: a commit while the alarm\'s own kick is out stores no second look for what the kick asked', async () => {
    answer = { platformRequests: 'pass', events: 'pass' };
    const s = scopeId.parse(ulid());
    await provision(s);
    const stub = await host.getScope(owner, t, s);
    await stub.invoke('test/emit-event', { subject: ulid() });
    whileKicking(s, async () => (await host.getScope(owner, t, s)).invoke('test/emit-event', { subject: ulid() }));
    await fireWake(s, ['events']);
    expect(duringKick).toBeNull();
    // The answer gave the events to the pass, which holds them off the wake for an hour: no look at +5 min,
    // and so no second kick on every busy cycle.
    const after = await wakeOf(s);
    expect(after.wake!.due.events).toBeUndefined();
    expect(kicksOf(s)).toHaveLength(1);
  });

  it.each(['intents', 'events'] as const)("K-69: %s committed while the alarm's kick for the other kind is out get a look of their own", async (made) => {
    const s = scopeId.parse(ulid());
    await provision(s);
    // A stub of its own each time: one opened here cannot be called from the alarm's own fetch.
    const leave = async (kind: 'intents' | 'events') => {
      const stub = await host.getScope(owner, t, s);
      return kind === 'intents' ? stub.invoke('platform/request', { kind: 'test.wake', payload: {} }) : stub.invoke('test/emit-event', { subject: ulid() });
    };
    await leave('intents');
    await leave('events');
    // Both looks are due, and a drain from elsewhere took one kind already: the kick asks for the other alone.
    await runInDurableObject(stubOf(s), (_i, state) => {
      if (made === 'intents') state.storage.sql.exec(`UPDATE _substrat_platform_requests SET status = 'done'`);
      else state.storage.sql.exec('UPDATE _substrat_outbox SET drained_at = ?', new Date().toISOString());
    });
    let committed = false;
    whileKicking(s, async () => {
      await leave(made);
      committed = true;
    });
    const before = Date.now();
    await fireWake(s);
    expect(committed).toBe(true);
    expect(kicksOf(s)).toEqual([expect.objectContaining({ platformRequests: made === 'events', events: made === 'intents' })]);
    const { wake, alarm } = await wakeOf(s);
    const delay = made === 'intents' ? SCOPE_WAKE_INTENTS_DELAY_MS : SCOPE_WAKE_EVENTS_DELAY_MS;
    expect(wake!.due[made]).toBeGreaterThanOrEqual(before + delay);
    expect(wake!.due[made]).toBeLessThanOrEqual(Date.now() + delay);
    expect(alarm).toBe(wakeDueAt(wake));
  });

  it.each(['intents', 'events'] as const)('K-69: %s whose commit outlived its look across a restart get one from the next alarm', async (lost) => {
    const s = scopeId.parse(ulid());
    await provision(s);
    const stub = await host.getScope(owner, t, s);
    await stub.invoke('platform/request', { kind: 'test.wake', payload: {} });
    await stub.invoke('test/emit-event', { subject: ulid() });
    const other = lost === 'intents' ? 'events' : 'intents';
    // What a restart between the commit and its look leaves: the work is there and the record does not know of it.
    await runInDurableObject(stubOf(s), async (_i, state) => {
      const w = state.storage.kv.get<ScopeWakeState>(SCOPE_WAKE_KEY)!;
      state.storage.kv.put(SCOPE_WAKE_KEY, { ...w, due: { [other]: w.due[other] } });
      await state.storage.sync();
    });
    await runInDurableObject(stubOf(s), (_i, state) => state.abort('restart')).catch(() => undefined);
    const before = Date.now();
    await fireWake(s);
    expect(kicksOf(s)).toEqual([expect.objectContaining({ platformRequests: other === 'intents', events: other === 'events' })]);
    const { wake, alarm } = await wakeOf(s);
    const delay = lost === 'intents' ? SCOPE_WAKE_INTENTS_DELAY_MS : SCOPE_WAKE_EVENTS_DELAY_MS;
    expect(wake!.due[lost]).toBeGreaterThanOrEqual(before + delay);
    expect(wake!.due[lost]).toBeLessThanOrEqual(Date.now() + delay);
    expect(alarm).toBe(wakeDueAt(wake));
  });

  it('K-69: shipped events a redrain reopens set the lake look, and a redrain that reopens none sets nothing', async () => {
    const s = scopeId.parse(ulid());
    await provision(s);
    await (await host.getScope(owner, t, s)).invoke('test/emit-event', { subject: ulid() });
    // Shipped and looked at: the scope is idle, with nothing armed.
    await runInDurableObject(stubOf(s), async (_i, state) => {
      state.storage.sql.exec('UPDATE _substrat_outbox SET drained_at = ?', new Date().toISOString());
      await state.storage.delete(SCOPE_WAKE_KEY);
      await state.storage.deleteAlarm();
    });
    expect(await host.redrainEventsLocal(s, '2000-01-01T00:00:00.000Z')).toBe(0);
    expect(await wakeOf(s)).toEqual({ wake: null, alarm: null });
    const before = Date.now();
    expect(await host.redrainEventsLocal(s, new Date(before + 60_000).toISOString())).toBeGreaterThan(0);
    const { wake, alarm } = await wakeOf(s);
    expect(wake?.due.events).toBeGreaterThanOrEqual(before + SCOPE_WAKE_EVENTS_DELAY_MS);
    expect(alarm).toBe(wake!.due.events);
  });

  /** Every intent settled and every event shipped, as a drain from elsewhere leaves them. */
  const drained = (s: ScopeId) =>
    runInDurableObject(stubOf(s), (_i, state) => {
      state.storage.sql.exec(`UPDATE _substrat_platform_requests SET status = 'done'`);
      state.storage.sql.exec('UPDATE _substrat_outbox SET drained_at = ?', new Date().toISOString());
    });
  /**
   * A scope that asked for its work and has no look left, and a dump of it from while the work waited. Its
   * events have shipped; its intent still waits, for the pass: one that had run would stay run in a restore.
   */
  const askedAndIdle = async (kind: 'intents' | 'events') => {
    const s = scopeId.parse(ulid());
    await provision(s);
    await drained(s);
    const stub = await host.getScope(owner, t, s);
    if (kind === 'intents') await stub.invoke('platform/request', { kind: 'test.wake', payload: {} });
    else await stub.invoke('test/emit-event', { subject: ulid() });
    const dump = await host.exportScopeLocal(s);
    if (kind === 'intents') answer = { platformRequests: 'pass', events: 'pass' };
    await fireWake(s);
    expect(kicksOf(s)).toHaveLength(1);
    if (kind === 'events') {
      await drained(s);
      await fireWake(s);
    }
    expect(wakeDueAt((await wakeOf(s)).wake)).toBeNull();
    return { s, dump };
  };

  it.each(['intents', 'events'] as const)('K-69: %s a restore in place brings back get a look, though the scope asked for them before', async (kind) => {
    const { s, dump } = await askedAndIdle(kind);
    const before = Date.now();
    await host.restoreScopeLocal(s, dump, { tenantId: t, sourceScopeId: s });
    const { wake, alarm } = await wakeOf(s);
    expect(wake?.due[kind]).toBeGreaterThanOrEqual(before + (kind === 'intents' ? SCOPE_WAKE_INTENTS_DELAY_MS : SCOPE_WAKE_EVENTS_DELAY_MS));
    expect(alarm).toBe(wakeDueAt(wake));
  });

  it('an intent that ran before a restore in place stays run, and gets no look: the dump staged, as a hosted restore stages it', async () => {
    const s = scopeId.parse(ulid());
    await provision(s);
    await drained(s);
    await (await host.getScope(owner, t, s)).invoke('platform/request', { kind: 'test.wake', payload: {} });
    const dump = await host.exportScopeLocal(s);
    await drained(s);
    await fireWake(s);
    const stage = ulid();
    await host.stageScopePageLocal(s, stage, 0, dump);
    await host.restoreStagedScopeLocal(s, stage, { tenantId: t, sourceScopeId: s });
    expect(await host.listPlatformRequests(t, s)).toEqual([]);
    expect((await wakeOf(s)).wake?.due.intents).toBeUndefined();
  });

  it("K-69: an intent brought back by a restore that lands while the scope's drain call is out gets a look soon, not the call's back-off", async () => {
    const { s, dump } = await askedAndIdle('intents');
    await (await host.getScope(owner, t, s)).invoke('platform/request', { kind: 'test.wake', payload: {} });
    let restored = false;
    whileKicking(s, async () => {
      await host.restoreScopeLocal(s, dump, { tenantId: t, sourceScopeId: s });
      restored = true;
    });
    answer = { platformRequests: 'pass', events: 'pass' };
    await fireWake(s, ['intents']);
    expect(restored).toBe(true);
    expect((await wakeOf(s)).wake?.due.intents).toBeLessThanOrEqual(Date.now() + SCOPE_WAKE_INTENTS_DELAY_MS);
  });

  it('K-69: a carry onto this script sets no look before the platform serves the scope here, and then sets it, for an intent this store holds as run too', async () => {
    const { s, dump } = await askedAndIdle('intents');
    // What the store holds is from before the scope was carried away, so it keeps no outcome.
    await drained(s);
    await host.restoreScopeLocal(s, dump, { tenantId: t, sourceScopeId: s, loadStamp: ulid() });
    expect(await host.listPlatformRequests(t, s)).toHaveLength(1);
    expect(wakeDueAt((await wakeOf(s)).wake)).toBeNull();
    expect(await host.noteServedLocal(t, s)).toMatchObject({ noted: true });
    expect((await wakeOf(s)).wake?.due.intents).toEqual(expect.any(Number));
  });

  it.each(['the alarm', 'the commit'] as const)('K-69: a commit noted beside an alarm with nothing to ask keeps its look, %s first', async (first) => {
    const s = scopeId.parse(ulid());
    await provision(s);
    await (await host.getScope(owner, t, s)).invoke('platform/request', { kind: 'test.wake', payload: {} });
    await runInDurableObject(stubOf(s), async (instance, state) => {
      const scope = instance as unknown as { noteScopeWake(t: string, s: string): Promise<void>; runScopeWake(): Promise<void> };
      // The events look is due and its events are gone, and the intent is one no look was stored for.
      state.storage.sql.exec('UPDATE _substrat_outbox SET drained_at = ?', new Date().toISOString());
      await state.storage.put(SCOPE_WAKE_KEY, { tenantId: t, scopeId: s, due: { events: Date.now() - 1 }, retries: {} } satisfies ScopeWakeState);
      const both = [() => scope.runScopeWake(), () => scope.noteScopeWake(t, s)];
      await Promise.all((first === 'the alarm' ? both : both.reverse()).map((run) => run()));
    });
    expect(kicksOf(s)).toEqual([]);
    expect((await wakeOf(s)).wake?.due).toEqual({ intents: expect.any(Number) });
  });

  it.each(['wakeWork'] as const)('K-69: a wake that throws before it stores its next look (%s) arms a recovery for the look it held', async (method) => {
    const s = scopeId.parse(ulid());
    await provision(s);
    await (await host.getScope(owner, t, s)).invoke('platform/request', { kind: 'test.wake', payload: {} });
    await runInDurableObject(stubOf(s), (instance) => {
      (instance as unknown as Record<string, () => never>)[method] = () => {
        throw new Error(`${method} could not run`);
      };
    });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = Date.now();
    await fireWake(s, ['intents']);
    const failure = errors.mock.calls.find((c) => String(c[0]).includes('scope wake failed'));
    errors.mockRestore();
    expect(failure?.[1]).toMatchObject({ scopeId: s, step: 'kick' });
    // The look it held is still stored, in the past; the alarm that carried it is spent. A recovery is armed.
    const after = await wakeOf(s);
    expect(after.alarm).toBeGreaterThanOrEqual(before + 14 * 60_000);
  });

  it('K-69: a healthy wake writes the wake key once and nothing else, and a run with nothing due writes nothing', async () => {
    const s = scopeId.parse(ulid());
    await provision(s);
    await (await host.getScope(owner, t, s)).invoke('platform/request', { kind: 'test.wake', payload: {} });
    await runInDurableObject(stubOf(s), async (_i, state) => {
      const w = (await state.storage.get<ScopeWakeState>(SCOPE_WAKE_KEY))!;
      await state.storage.put(SCOPE_WAKE_KEY, { ...w, due: { ...w.due, intents: Date.now() - 1 } });
    });
    const writes: string[] = [];
    const run = () => runInDurableObject(stubOf(s), async (instance, state) => {
      type Methods = Record<string, (...a: unknown[]) => unknown>;
      const counted = [
        [state.storage as unknown as Methods, ['put', 'delete', 'setAlarm', 'deleteAlarm']],
        [state.storage.kv as unknown as Methods, ['put', 'delete']],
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
      try {
        await (instance as unknown as { alarm(): Promise<void> }).alarm();
      } finally {
        for (const [on, names] of counted) for (const name of names) delete on[name];
      }
    });
    await run();
    // MEASURED on origin/main before the change, and the same after: one put of the wake key; the alarm was
    // already armed at or before the next look, so no setAlarm.
    expect(writes).toEqual(['put scope-wake']);
    // The alarm again before that look is due, as due work of another kind runs it: the record stands as it was.
    await run();
    expect(writes).toEqual(['put scope-wake']);
  });

  it.each([
    ['an empty wake: events due, none undrained, no lake ask kept', 'empty', 0],
    ['a wake with only intents due', 'intents', 0],
    ['a wake with events due and one undrained', 'event', 1],
  ] as const)('K-74: the delivery mode is read only where it can change the wake: %s', async (_name, kind, reads) => {
    const s = scopeId.parse(ulid());
    await provision(s);
    const stub = await host.getScope(owner, t, s);
    if (kind === 'intents') await stub.invoke('platform/request', { kind: 'test.wake', payload: {} });
    else await stub.invoke('test/emit-event', { subject: ulid() });
    await runInDurableObject(stubOf(s), async (_i, state) => {
      // Empty: whatever the scope emitted is shipped already, so a due events look finds nothing.
      if (kind === 'empty') state.storage.sql.exec(`UPDATE _substrat_outbox SET drained_at = ? WHERE drained_at IS NULL`, new Date().toISOString());
      const w = (await state.storage.get<ScopeWakeState>(SCOPE_WAKE_KEY)) ?? { tenantId: t, scopeId: s, due: {}, retries: {} };
      const now = Date.now() - 1;
      const due = kind === 'intents' ? { intents: now } : { events: now };
      await state.storage.put(SCOPE_WAKE_KEY, { ...w, due, retries: {} });
    });
    const keys: unknown[] = [];
    await runInDurableObject(stubOf(s), async (instance, state) => {
      const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
      const real = storage['get']!.bind(storage);
      storage['get'] = (...a: unknown[]) => {
        keys.push(a[0]);
        return real(...a);
      };
      try {
        await (instance as unknown as { alarm(): Promise<void> }).alarm();
      } finally {
        delete storage['get'];
      }
    });
    expect(keys.filter((k) => k === DELIVERY_MODE_KEY)).toHaveLength(reads);
  });

  it("K-74: a scope whose lake its broker owns asks for it only once its oldest event is past the hold", async () => {
    answer = { platformRequests: 'pass', events: 'scope', broker: 'live', brokerLake: true };
    const s = scopeId.parse(ulid());
    await provision(s);
    const stub = await host.getScope(owner, t, s);
    await stub.invoke('test/emit-event', { subject: ulid() });
    // The first look does not know yet that the lake is the broker's: it asks, and learns it from the answer.
    await fireWake(s);
    expect(kicksOf(s)).toHaveLength(1);
    expect(await runInDurableObject(stubOf(s), async (_i, state) => (await state.storage.get<DeliveryModeState>(DELIVERY_MODE_KEY))?.lake)).toBe(true);
    // The event is still young: the next look asks no one and moves to the instant it is old enough.
    await fireWake(s);
    expect(kicksOf(s)).toHaveLength(1);
    const held = await wakeOf(s);
    expect(held.wake!.due.events).toBeGreaterThan(Date.now() + SCOPE_WAKE_LAKE_HOLD_MS - 60_000);
  });

  it('K-74: a scope that only ever has young events still hears a switch within the hour and five minutes, by asking then', async () => {
    answer = { platformRequests: 'pass', events: 'scope', broker: 'live', brokerLake: true };
    const s = scopeId.parse(ulid());
    await provision(s);
    const stub = await host.getScope(owner, t, s);
    await stub.invoke('test/emit-event', { subject: ulid() });
    await fireWake(s);
    const relayOf = () => runInDurableObject(stubOf(s), async (_i, state) => (await state.storage.get<DeliveryModeState>(DELIVERY_MODE_KEY))?.relay);
    expect(await relayOf()).toBeUndefined();
    // The relay is switched on at the control plane. Inside the window a young-only look asks no one...
    answer = { platformRequests: 'pass', events: 'scope', broker: 'live', brokerLake: true, brokerRelay: true };
    await stub.invoke('test/emit-event', { subject: ulid() });
    await fireWake(s);
    expect(kicksOf(s)).toHaveLength(1);
    // ...and once the last answer is older than the window, it asks although the event is young, and hears it.
    await runInDurableObject(stubOf(s), async (_i, state) => {
      const w = (await state.storage.get<ScopeWakeState>(SCOPE_WAKE_KEY))!;
      await state.storage.put(SCOPE_WAKE_KEY, { ...w, lakeAsked: { at: Date.now() - SCOPE_WAKE_LAKE_ASK_EVERY_MS - 1_000, oldest: w.lakeAsked?.oldest ?? null } });
    });
    await fireWake(s);
    expect(kicksOf(s)).toHaveLength(2);
    expect(await relayOf()).toBe(true);
  });

  it('a control plane whose pass owns both phases gets the one kick and no retries', async () => {
    answer = { platformRequests: 'pass', events: 'pass' };
    const s = scopeId.parse(ulid());
    await provision(s);
    const stub = await host.getScope(owner, t, s);
    await stub.invoke('test/emit-event', { subject: ulid() });
    await stub.invoke('platform/request', { kind: 'test.wake', payload: {} });
    await fireWake(s);
    expect(kicksOf(s)).toEqual([{ tenantId: t, scopeId: s, platformRequests: true, events: true, source: 'scope', brokerEnvironments: true }]);
    const after = await wakeOf(s);
    expect(after.wake!.due).toEqual({});
    expect(after.wake!.eventsHeldUntil).toBeGreaterThan(Date.now());
  });
});
