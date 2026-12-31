/**
 * Track B (scope-facets.md §6): a move whose paused copy gets no further is noticed by the scope's own wake
 * (`FACET_MOVE_STALL_MS`, `progressAt`), counted as a failed try, and stopped after a second in a row, said
 * once (`facet-move-stopped`); and a registered move no alarm covers is armed by the next call (`migrate`).
 */
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  copyAndSeal,
  FACET_MOVE_KEY,
  FACET_MOVE_STALL_MS,
  FacetMovePaused,
  type FacetMoveCopyProgress,
  type FacetMoveRegistration,
} from '../src/scope-facet-move.js';
import { e, routed, eventually, count, side, existingScope } from './move-fixture.js';

const stub = (s: string) => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const STALLED = FACET_MOVE_STALL_MS + 60_000;

/** A copy paused at its first page boundary, as a wake whose budget ran out leaves it. */
async function pausedCopy(t: string, s: string): Promise<FacetMoveCopyProgress> {
  const paused = await copyAndSeal({
    scopeId: s as never, tenantId: t as never, from: side(e.OBJECT_SCOPE, s as never), to: side(e.SCOPE, s as never), toClass: 'supervised', maxBytes: 512, keepCopying: () => false,
  }).catch((err: unknown) => err);
  expect(paused).toBeInstanceOf(FacetMovePaused);
  return (paused as FacetMovePaused).progress;
}

/** Plant the registration and run the scope's wake on it. */
async function wakeOver(s: string, registration: FacetMoveRegistration): Promise<void> {
  await runInDurableObject(stub(s), (_i, state) => Promise.all([state.storage.put(FACET_MOVE_KEY, registration), state.storage.setAlarm(Date.now() + 3_600_000)]));
  // Set an hour out so it does not run by itself: this runs it now, and returns once it has.
  expect(await runDurableObjectAlarm(stub(s))).toBe(true);
}
const registrationOf = (s: string) => runInDurableObject(stub(s), (_i, state) => state.storage.kv.get<FacetMoveRegistration>(FACET_MOVE_KEY) ?? null);
const stopLines = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter((c) => String(c[0]).includes('"facet-move-stopped"')).length;

afterEach(() => vi.restoreAllMocks());

describe('a move whose paused copy gets no further', () => {
  it('counts a stall as a failed try, the source whole, and stops at a second stall in a row, said once', async () => {
    const spy = vi.spyOn(console, 'error');
    const { t, s } = await existingScope();
    const requestedAt = new Date().toISOString();
    await wakeOver(s, { scopeId: s, requestedAt, attempts: 0, copy: await pausedCopy(t, s), progressAt: ago(STALLED) });
    await eventually(async () => expect((await registrationOf(s))?.attempts).toBe(1));
    const first = (await registrationOf(s))!;
    expect(first).toMatchObject({ attempts: 1, lastError: expect.stringMatching(/^the paused copy got no further for \d+ min/) });
    // The copy is ended and the clock with it: the back-off that follows holds no copy, so it is never a stall.
    expect([first.copy, first.progressAt, first.stopped]).toEqual([undefined, undefined, undefined]);
    expect([await routed.scopeClassLocal(s), await count(routed, t as never, s as never), stopLines(spy)]).toEqual(['object', 2, 0]);

    // The try from the start pauses and gets stuck again: the move stops by itself.
    await wakeOver(s, { ...first, copy: await pausedCopy(t, s), progressAt: ago(STALLED), lastTriedAt: ago(60 * 60_000) });
    await eventually(async () => expect((await registrationOf(s))?.stopped).toBeDefined());
    expect((await registrationOf(s))!).toMatchObject({
      attempts: 2,
      stopped: { reason: 'tries', detail: expect.stringContaining('in two tries in a row') },
    });
    expect([await routed.scopeClassLocal(s), await count(routed, t as never, s as never), stopLines(spy)]).toEqual(['object', 2, 1]);
    // A wake after the stop tries nothing and says nothing again.
    await runInDurableObject(stub(s), (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
    expect(await runDurableObjectAlarm(stub(s))).toBe(true);
    expect([(await registrationOf(s))?.attempts, stopLines(spy)]).toEqual([2, 1]);
  });

  it.each([
    ['a record from before the clock, its copy paused', true, {}],
    ['a back-off long past, no copy held', false, { attempts: 1, lastError: 'an earlier try failed', lastTriedAt: ago(STALLED), progressAt: ago(STALLED) }],
  ] as const)('is not a stall: %s', async (_case, paused, extra) => {
    const { t, s } = await existingScope();
    const copy = paused ? { copy: await pausedCopy(t, s) } : {};
    const before = 'attempts' in extra ? extra.attempts : 0;
    await wakeOver(s, { scopeId: s, requestedAt: new Date().toISOString(), attempts: before, ...copy, ...extra });
    // The wake goes on with the copy (a record's clock starts here) and the move lands, with no try counted
    // on the way: a stall would have failed one, and the backoff's retry would land it all the same.
    const after = await registrationOf(s);
    // Landed in that wake (no record left), or still going with no try counted.
    expect(after === null ? [before, null] : [after.attempts, after.copy ? null : after.lastError]).toEqual([before, null]);
    await eventually(async () => expect(await routed.scopeClassLocal(s)).toBe('supervised'));
    expect(await count(routed, t as never, s as never)).toBe(2);
  });
});

describe('a registered move no alarm covers', () => {
  it('is armed by the next call into the object, and a stopped one is not', async () => {
    const { t, s } = await existingScope();
    const migrate = () => (stub(s) as unknown as { migrate(): Promise<unknown> }).migrate();
    const plant = (record: FacetMoveRegistration) =>
      runInDurableObject(stub(s), (_i, state) => Promise.all([state.storage.put(FACET_MOVE_KEY, record), state.storage.deleteAlarm()]));
    const registered: FacetMoveRegistration = { scopeId: s, requestedAt: new Date().toISOString(), attempts: 0 };
    await plant({ ...registered, stopped: { at: new Date().toISOString(), reason: 'tries', detail: 'stopped', rows: 2, bytes: 1 } });
    await migrate();
    expect(await runInDurableObject(stub(s), (_i, state) => state.storage.getAlarm())).toBeNull();
    // Set for now, the alarm the call arms runs by itself, and the move lands.
    await plant(registered);
    await migrate();
    await eventually(async () => expect(await routed.scopeClassLocal(s)).toBe('supervised'));
    expect(await count(routed, t as never, s as never)).toBe(2);
  });

  it('is not armed while the move switch is off (the kill switch), and is armed by the first call once it is on', async () => {
    const { s } = await existingScope();
    // In its back-off: a call that armed it leaves an alarm set seconds out, which nothing runs in between.
    const record: FacetMoveRegistration = { scopeId: s, requestedAt: new Date().toISOString(), attempts: 1, lastError: 'an earlier try failed', lastTriedAt: new Date().toISOString() };
    await runInDurableObject(stub(s), (_i, state) => Promise.all([state.storage.put(FACET_MOVE_KEY, record), state.storage.deleteAlarm()]));
    const migrate = () => (stub(s) as unknown as { migrate(): Promise<unknown> }).migrate();
    const alarm = () => runInDurableObject(stub(s), (_i, state) => state.storage.getAlarm());
    // The switch, as the deployed object reads it: off, then on again, on this same instance.
    let on: unknown;
    const switchTo = (value: 'on' | 'off') =>
      runInDurableObject(stub(s), (instance) => {
        const held = instance as unknown as { env: Record<string, unknown> };
        on ??= held.env;
        held.env = value === 'on' ? (on as Record<string, unknown>) : new Proxy(on as object, { get: (t, k) => (k === 'SUBSTRAT_SCOPE_FACET_MOVE' ? 'off' : Reflect.get(t, k)) }) as Record<string, unknown>;
      });
    await switchTo('off');
    await migrate();
    expect(await alarm()).toBeNull();
    await switchTo('on');
    await migrate();
    expect(await alarm()).toBeGreaterThan(Date.now());
    expect((await registrationOf(s))?.attempts).toBe(1);
  });
});
