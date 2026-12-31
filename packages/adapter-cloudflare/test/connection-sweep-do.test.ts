/**
 * K-69, step 4.2 (#3376): a connection's sweep, driven by that connection's own alarm
 * (`src/connection-sweep-do.ts`). The object decides only when; `test/worker.ts`'s run records that it
 * ran and answers what the test wrote for it.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import {
  CONNECTION_SWEEP_COMMON_MS,
  CONNECTION_SWEEP_COMMON_NAME,
  CONNECTION_SWEEP_DAILY_ACTIVE_MS,
  CONNECTION_SWEEP_GUARANTEED_MS,
  CONNECTION_SWEEP_DAILY_RUNS,
  CONNECTION_SWEEP_RUN_CHARGE_MS,
  connectionSweepName,
  spreadOf,
  type ConnectionSweepDay,
  type ConnectionSweepDo,
  type ConnectionSweepRef,
} from '../src/connection-sweep-do.js';
import { TENANT_DUE_INDEX_NAME, type TenantDueIndexDo } from '../src/tenant-due-index-do.js';

const log = () => env.KICK_LOG.get(env.KICK_LOG.idFromName('log')) as unknown as { record(l: string): Promise<void>; lines(): Promise<string[]> };
const runsOf = async (id: string) => (await log().lines()).filter((l) => l === `run:${id}`).length;
const objectOf = (ns: DurableObjectNamespace, id: string) => ns.get(ns.idFromName(connectionSweepName(id)));
const ensure = (stub: DurableObjectStub, ref: ConnectionSweepRef) => (stub as unknown as ConnectionSweepDo).ensure(ref);
const refOf = (id: string): ConnectionSweepRef => ({ id, tenantId: ulid(), vertical: 'crm', provider: 'acme' });
const storageOf = (stub: DurableObjectStub) =>
  runInDurableObject(stub, async (_i, state) => ({ keys: [...(await state.storage.list()).keys()], alarm: await state.storage.getAlarm() }));
const MIN = 60_000;
/** When the shared test index (#3376) holds the connection next due, or null when it holds it cleared or not at all. */
const notedAt = async (id: string) => {
  const index = env.TENANT_DUE_INDEX_TEST.get(env.TENANT_DUE_INDEX_TEST.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo;
  // Every page: the index is shared by every case in this file.
  let after: string | undefined;
  for (;;) {
    const page = await index.overdueConnections({ now: Date.now() + 1_000 * 24 * 60 * MIN, overdueAfterMs: 0, ...(after ? { after } : {}) });
    const found = page.connections.find((c) => c.id === id);
    if (found) return found.nextAt;
    if (page.next === null) return null;
    after = page.next;
  }
};

describe("a connection's own sweep object (K-69, step 4.2)", () => {
  it('the check arms the first run without running it, the alarm runs it and re-arms, and a gone connection clears it', async () => {
    const id = ulid();
    const stub = objectOf(env.CONNECTION_SWEEP_TEST, id);
    const before = Date.now();
    expect(await ensure(stub, refOf(id))).toBe('started');
    // Armed for the first delay (a minute here), and nothing ran inside the check.
    const first = (await storageOf(stub)).alarm!;
    expect(first - before).toBeGreaterThanOrEqual(MIN - 1_000);
    expect(await runsOf(id)).toBe(0);
    // Each arm is noted in the index it was given (#3376), and so is the clear below.
    expect(await notedAt(id)).toBe(first);
    expect(await ensure(stub, refOf(id))).toBe('held');

    // A plain run re-arms at the interval (ten minutes here) from its end.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const ended = Date.now();
    expect(await runsOf(id)).toBe(1);
    const next = (await storageOf(stub)).alarm!;
    expect(next - ended).toBeGreaterThanOrEqual(10 * MIN - 5_000);
    expect(next - ended).toBeLessThanOrEqual(10 * MIN);
    expect(await notedAt(id)).toBe(next);

    // A run the sweep waited out arms at the time it said; one that throws, at the interval.
    const notBefore = Date.now() + 90 * MIN;
    await log().record(`answer:${id}=notBefore:${notBefore}`);
    await runDurableObjectAlarm(stub);
    expect((await storageOf(stub)).alarm).toBe(notBefore);
    await log().record(`answer:${id}=throw`);
    await runDurableObjectAlarm(stub);
    expect((await storageOf(stub)).alarm! - Date.now()).toBeGreaterThan(9 * MIN);
    expect(await runsOf(id)).toBe(3);

    // Revoked or gone: nothing is kept at rest (D-79).
    await log().record(`answer:${id}=gone`);
    await runDurableObjectAlarm(stub);
    expect(await storageOf(stub)).toEqual({ keys: [], alarm: null });
    expect(await notedAt(id)).toBeNull();
  });

  it('an object whose deployment handed the sweep back clears on its alarm without running', async () => {
    const id = ulid();
    const stub = objectOf(env.CONNECTION_SWEEP_UNOWNED, id);
    expect(await ensure(stub, refOf(id))).toBe('started');
    await runDurableObjectAlarm(stub);
    expect(await runsOf(id)).toBe(0);
    expect(await storageOf(stub)).toEqual({ keys: [], alarm: null });
  });

  it('the ownership check uses the stored connection ID on the alarm path', async () => {
    const id = '01K00000000000000000000001';
    const stub = objectOf(env.CONNECTION_SWEEP_UNOWNED, id);
    await ensure(stub, refOf(id));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await runsOf(id)).toBe(1);
    expect((await storageOf(stub)).alarm).not.toBeNull();
  });

  it('refuses a check for another connection than the one it sweeps', async () => {
    const id = ulid();
    const stub = objectOf(env.CONNECTION_SWEEP_TEST, id);
    await ensure(stub, refOf(id));
    await expect(() => ensure(stub, refOf(ulid()))).rejects.toThrow(/sweeps connection/);
  });

  it('spreads first runs over the window by id, the same way every time', () => {
    const spread = 5 * MIN;
    const ids = Array.from({ length: 50 }, () => ulid());
    const at = ids.map((i) => spreadOf(i, spread));
    expect(at.every((ms) => ms >= 0 && ms < spread)).toBe(true);
    expect(new Set(at).size).toBeGreaterThan(40);
    expect(ids.map((i) => spreadOf(i, spread))).toEqual(at);
  });
});

describe("a connection's daily limits", () => {
  const DAY_MS = 24 * 60 * MIN;
  const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  /** 00:00 UTC after now, and the first delay: where a connection at its limit is armed. */
  const tomorrow = () => Date.parse(dayOf(Date.now())) + DAY_MS + MIN;
  const usedOf = (stub: DurableObjectStub) => runInDurableObject(stub, async (_i, state) => state.storage.get<ConnectionSweepDay>('day'));
  const plant = (stub: DurableObjectStub, used: Partial<ConnectionSweepDay>, daysAgo = 0) =>
    runInDurableObject(stub, async (_i, state) => state.storage.put('day', { day: dayOf(Date.now() - daysAgo * DAY_MS), runs: 0, activeMs: 0, ...used }));
  const toldOf = async (id: string) => (await log().lines()).filter((l) => l.startsWith(`limit:${id}=`));
  const limited = () => {
    const id = ulid();
    return { id, ref: refOf(id), stub: objectOf(env.CONNECTION_SWEEP_LIMITED, id) };
  };

  it('starts at 200 runs, 80 minutes active, and a charge of the longest run an alarm has', () => {
    expect([CONNECTION_SWEEP_DAILY_RUNS, CONNECTION_SWEEP_DAILY_ACTIVE_MS, CONNECTION_SWEEP_RUN_CHARGE_MS]).toEqual([200, 80 * MIN, 15 * MIN]);
  });

  it('stops after the last run of the day, says so once, and starts again the next day', async () => {
    const { id, ref, stub } = limited();
    await ensure(stub, ref);
    await runDurableObjectAlarm(stub);
    expect((await storageOf(stub)).alarm).toBeLessThan(Date.now() + 11 * MIN);
    await runDurableObjectAlarm(stub);
    const resumes = tomorrow();
    expect((await storageOf(stub)).alarm).toBe(resumes);
    expect(await notedAt(id)).toBe(resumes);
    // Corrected to what the two runs really took, not their two charges.
    expect((await usedOf(stub))!.activeMs).toBeLessThan(MIN);

    await runDurableObjectAlarm(stub);
    expect(await runsOf(id)).toBe(2);
    expect((await storageOf(stub)).alarm).toBe(resumes);
    expect(await toldOf(id)).toEqual([`limit:${id}=${resumes}`]);

    await plant(stub, { runs: 2, told: true }, 1);
    await runDurableObjectAlarm(stub);
    expect(await runsOf(id)).toBe(3);
    expect(await usedOf(stub)).toMatchObject({ day: dayOf(Date.now()), runs: 1 });
  });

  it('stops at the active time, however few runs', async () => {
    const { id, ref, stub } = limited();
    await ensure(stub, ref);
    await plant(stub, { activeMs: 10 * MIN - 1 });
    await log().record(`answer:${id}=hold`);
    const running = runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await runsOf(id)).toBe(1));
    await new Promise((r) => setTimeout(r, 5));
    await log().record(`release:${id}`);
    await running;
    expect((await storageOf(stub)).alarm).toBe(tomorrow());
    expect(await toldOf(id)).toHaveLength(1);
  });

  it('charges a run before it starts, so one that dies half-way still counts', async () => {
    const { id, ref, stub } = limited();
    await ensure(stub, ref);
    await log().record(`answer:${id}=hold`);
    const running = runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await runsOf(id)).toBe(1));
    // What a dead isolate would leave behind: the run and its whole charge.
    expect(await usedOf(stub)).toMatchObject({ runs: 1, activeMs: 4 * MIN });
    await log().record(`release:${id}`);
    await running;
    expect((await usedOf(stub))!.activeMs).toBeLessThan(MIN);
  });

  it('a check during a run does not take its charge for use of the day', async () => {
    const { id, ref, stub } = limited();
    await ensure(stub, ref);
    // Seven minutes used of ten; the run's charge of four reads as past it.
    await plant(stub, { activeMs: 7 * MIN });
    await log().record(`answer:${id}=hold`);
    const running = runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await runsOf(id)).toBe(1));
    await ensure(stub, ref);
    expect(await toldOf(id)).toEqual([]);
    expect((await storageOf(stub)).alarm).toBeLessThan(Date.now() + 11 * MIN);
    await log().record(`release:${id}`);
    await running;
  });

  it('a check that a run ends under leaves the run\'s real length in the day', async () => {
    const { id, ref, stub } = limited();
    await ensure(stub, ref);
    await plant(stub, { activeMs: 7 * MIN });
    await log().record(`answer:${id}=hold`);
    const running = runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await runsOf(id)).toBe(1));
    // The check has read the day and waits on its index note while the run ends.
    await log().record(`notehold:${id}`);
    const checking = ensure(stub, ref);
    await new Promise((r) => setTimeout(r, 50));
    await log().record(`release:${id}`);
    await vi.waitFor(async () => expect((await usedOf(stub))!.activeMs).toBeLessThan(8 * MIN));
    await log().record(`noterelease:${id}`);
    await Promise.all([checking, running]);
    expect((await usedOf(stub))!.activeMs).toBeLessThan(8 * MIN);
    expect(await toldOf(id)).toEqual([]);
  });

  it('a record answered after the day moved on leaves the new day as it is', async () => {
    const { id, ref, stub } = limited();
    await ensure(stub, ref);
    await plant(stub, { runs: 2 });
    await log().record(`limithold:${id}`);
    const holding = runDurableObjectAlarm(stub);
    await vi.waitFor(async () => expect(await toldOf(id)).toHaveLength(1));
    await plant(stub, { runs: 1 }, -1);
    await log().record(`limitrelease:${id}`);
    await holding;
    expect(await usedOf(stub)).toEqual({ day: dayOf(Date.now() + DAY_MS), runs: 1, activeMs: 0 });
  });

  it('a run that crosses 00:00 at its limit is armed ahead, not at the midnight just passed', async () => {
    const midnight = Date.parse(dayOf(Date.now())) + DAY_MS;
    vi.useFakeTimers({ toFake: ['Date'], now: midnight - MIN });
    try {
      const { id, ref, stub } = limited();
      await ensure(stub, ref);
      await plant(stub, { activeMs: 10 * MIN - 1 });
      await log().record(`answer:${id}=hold`);
      const running = runDurableObjectAlarm(stub);
      await vi.waitFor(async () => expect(await runsOf(id)).toBe(1));
      vi.setSystemTime(midnight + 5 * MIN);
      await log().record(`release:${id}`);
      await running;
      expect((await storageOf(stub)).alarm).toBeGreaterThan(midnight + 5 * MIN);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['no alarm', null, 'started'],
    ['an overdue alarm', MIN, 'overdue'],
  ])('a check of a connection at its limit with %s arms it for the next day, never for now', async (_name, offset, found) => {
    const { id, ref, stub } = limited();
    await ensure(stub, ref);
    await plant(stub, { runs: 2 });
    const answered = await runInDurableObject(stub, async (instance, state) => {
      if (offset === null) await state.storage.deleteAlarm();
      else await state.storage.setAlarm(Date.now() + offset);
      return (instance as unknown as ConnectionSweepDo).ensure(ref);
    });
    expect(answered).toBe(found);
    expect((await storageOf(stub)).alarm).toBe(tomorrow());
    // The limit was never recorded (the run that reached it died): the check records it.
    expect(await toldOf(id)).toHaveLength(1);
    expect(await runsOf(id)).toBe(0);
  });

  it('a record that could not be written is written at the next check, and the limit stands meanwhile', async () => {
    const { id, ref, stub } = limited();
    await log().record(`limitfails:${id}`);
    await ensure(stub, ref);
    await plant(stub, { runs: 2 });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runDurableObjectAlarm(stub);
    error.mockRestore();
    expect((await storageOf(stub)).alarm).toBe(tomorrow());
    expect(await toldOf(id)).toEqual([]);
    await ensure(stub, ref);
    expect(await toldOf(id)).toHaveLength(1);
    expect(await runsOf(id)).toBe(0);
  });
});

describe('the daily time all connections share', () => {
  const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const yesterday = () => dayOf(Date.now() - 24 * 60 * MIN);
  const count = () => env.CONNECTION_SWEEP_SHARED.get(env.CONNECTION_SWEEP_SHARED.idFromName(CONNECTION_SWEEP_COMMON_NAME));
  const setCount = (usedMs: number, open: { at: number; ms: number }[] = [], day = dayOf(Date.now())) =>
    runInDurableObject(count(), async (_i, state) => state.storage.put('common', { day, usedMs, open }));
  const counted = () =>
    runInDurableObject(count(), async (_i, state) => state.storage.get<{ day: string; usedMs: number; open: { at: number; ms: number }[] }>('common'));
  const linesOf = async (id: string) => (await log().lines()).filter((l) => l === `drew:${id}` || l.startsWith(`limit:${id}=`));
  /** A connection that has used `activeMs` of `day`, armed. */
  const used = async (activeMs: number, day = dayOf(Date.now())) => {
    const id = ulid();
    const stub = objectOf(env.CONNECTION_SWEEP_SHARED, id);
    await ensure(stub, refOf(id));
    await runInDurableObject(stub, async (_i, state) => state.storage.put('day', { day, runs: 0, activeMs }));
    return { id, stub };
  };
  const alarmIn = async (stub: DurableObjectStub) => (await storageOf(stub)).alarm! - Date.now();

  it('guarantees 20 minutes and shares 320 above them', () => {
    expect([CONNECTION_SWEEP_GUARANTEED_MS, CONNECTION_SWEEP_COMMON_MS]).toEqual([20 * MIN, 320 * MIN]);
  });

  it('runs a connection inside its guaranteed time with the common part used up, and holds one above it to the next day', async () => {
    await setCount(5 * MIN);
    const small = await used(0);
    await runDurableObjectAlarm(small.stub);
    expect(await runsOf(small.id)).toBe(1);
    // Its reservation went back: it never went above its own three minutes.
    expect((await counted())!.usedMs).toBe(5 * MIN);
    expect(await linesOf(small.id)).toEqual([]);

    const runaway = await used(3 * MIN + 1);
    await runDurableObjectAlarm(runaway.stub);
    expect(await runsOf(runaway.id)).toBe(0);
    expect((await storageOf(runaway.stub)).alarm).toBe(Date.parse(dayOf(Date.now())) + 24 * 60 * MIN + MIN);
    // Staff read that it uses the common part, and that the common part stopped it, once each.
    await runDurableObjectAlarm(runaway.stub);
    expect(await linesOf(runaway.id)).toEqual([`drew:${runaway.id}`, `limit:${runaway.id}=common`]);
  });

  it('reserves a run before it starts, settles it after, and only waits an interval while runs hold the rest', async () => {
    await setCount(0);
    const running = await used(3 * MIN);
    await log().record(`answer:${running.id}=hold`);
    const run = runDurableObjectAlarm(running.stub);
    await vi.waitFor(async () => expect(await runsOf(running.id)).toBe(1));
    // What a dead isolate would leave behind.
    expect(await counted()).toMatchObject({ usedMs: 4 * MIN, open: [{ ms: 4 * MIN }] });
    await log().record(`release:${running.id}`);
    await run;
    expect((await counted())!.open).toEqual([]);
    expect((await counted())!.usedMs).toBeLessThan(MIN);

    await setCount(5 * MIN, [{ at: Date.now(), ms: MIN }]);
    const waiting = await used(3 * MIN);
    await runDurableObjectAlarm(waiting.stub);
    expect(await runsOf(waiting.id)).toBe(0);
    expect(await alarmIn(waiting.stub)).toBeLessThanOrEqual(10 * MIN);
    expect((await linesOf(waiting.id)).filter((l) => l.startsWith('limit:'))).toEqual([]);
  });

  it('takes a reservation older than the longest run as used, not as a run still open', async () => {
    // Four minutes is this class's longest run.
    await setCount(5 * MIN, [{ at: Date.now() - 5 * MIN, ms: MIN }]);
    const above = await used(3 * MIN);
    await runDurableObjectAlarm(above.stub);
    expect(await runsOf(above.id)).toBe(0);
    expect((await linesOf(above.id)).filter((l) => l.startsWith('limit:'))).toEqual([`limit:${above.id}=common`]);
  });

  it('counts a run inside its guaranteed time even with the common part used up', async () => {
    await setCount(5 * MIN);
    const inside = await used(0);
    await log().record(`answer:${inside.id}=hold`);
    const run = runDurableObjectAlarm(inside.stub);
    await vi.waitFor(async () => expect(await runsOf(inside.id)).toBe(1));
    // The minute its charge of four reaches past the three guaranteed.
    expect((await counted())!.usedMs).toBe(6 * MIN);
    await log().record(`release:${inside.id}`);
    await run;
    expect((await counted())!.usedMs).toBe(5 * MIN);
  });

  it('neither resets nor changes the count for a day already over, and never counts below zero', async () => {
    const pool = count() as unknown as ConnectionSweepDo;
    await setCount(2 * MIN);
    const today = await counted();
    expect(await pool.takeCommon(yesterday(), Date.now(), MIN, false)).toBe('busy');
    expect(await pool.takeCommon(yesterday(), Date.now(), MIN, true)).toBe('taken');
    await pool.settleCommon(yesterday(), Date.now(), MIN, 0);
    expect(await counted()).toEqual(today);
    await pool.settleCommon(dayOf(Date.now()), Date.now(), 10 * MIN, 0);
    expect((await counted())!.usedMs).toBe(0);
  });

  it('starts the common part and each guaranteed time over with the UTC day', async () => {
    await setCount(5 * MIN, [], yesterday());
    const above = await used(3 * MIN);
    await runDurableObjectAlarm(above.stub);
    expect(await runsOf(above.id)).toBe(1);
    const held = await used(30 * MIN, yesterday());
    await runDurableObjectAlarm(held.stub);
    expect(await runsOf(held.id)).toBe(1);
  });

  it('a use of the common part answered after the day moved on leaves the new day as it is', async () => {
    await setCount(5 * MIN);
    const above = await used(3 * MIN + 1);
    await log().record(`drawhold:${above.id}`);
    const running = runDurableObjectAlarm(above.stub);
    await vi.waitFor(async () => expect(await linesOf(above.id)).toHaveLength(1));
    const next = { day: dayOf(Date.now() + 24 * 60 * MIN), runs: 1, activeMs: 0 };
    await runInDurableObject(above.stub, async (_i, state) => state.storage.put('day', next));
    await log().record(`drawrelease:${above.id}`);
    await running;
    expect(await runInDurableObject(above.stub, async (_i, state) => state.storage.get('day'))).toEqual(next);
  });

  it('with the count unreadable, runs inside the guaranteed time and waits above it', async () => {
    await log().record('commondown');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const inside = await used(0);
      await runDurableObjectAlarm(inside.stub);
      expect(await runsOf(inside.id)).toBe(1);
      const above = await used(3 * MIN);
      await runDurableObjectAlarm(above.stub);
      expect(await runsOf(above.id)).toBe(0);
      expect(await alarmIn(above.stub)).toBeLessThanOrEqual(10 * MIN);
    } finally {
      error.mockRestore();
      await log().record('commonup');
    }
  });
});
