import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alarmAfterRunning, armAlarmNoLaterThan, LAST_RUN_AHEAD_MS, runAlarm, setAlarmAfterRunning, STANDING_ALARM_STALE_MS } from '../src/alarm.js';

const T = 1_798_493_506_241;

describe('alarmAfterRunning: a next alarm is always set later than the one running', () => {
  it('inside a handler, is later than the time it runs for and than now, whatever is asked', () => {
    // The clock standing still at T (a handler started in its own millisecond): without the floor each is T or earlier.
    for (const asked of [T, T - 1, T - 60_000, 0]) expect(alarmAfterRunning(asked, T, T)).toBe(T + 1);
    // Fired early by the object's clock: due T, the clock at T - 1, the work found not yet due re-arms T.
    expect(alarmAfterRunning(T, T, T - 1)).toBe(T + 1);
    // Running time not given: now.
    expect(alarmAfterRunning(T - 5, null, T)).toBe(T);
    // A later time is kept as asked.
    expect(alarmAfterRunning(T + 30_000, T, T)).toBe(T + 30_000);
  });

  it('outside a handler, floors to now', () => {
    expect(alarmAfterRunning(T - 5, undefined, T)).toBe(T);
    expect(alarmAfterRunning(T + 5, undefined, T)).toBe(T + 5);
  });

  it('a set knows whether a handler of its storage runs, and a time already due goes to now', async () => {
    const set: number[] = [];
    const storage = { getAlarm: () => set.at(-1) ?? null, setAlarm: (t: number) => void set.push(t) };
    const due = Date.now() + 60_000;
    // Fired a minute early by this clock, and the handler re-arms the time it finds its work due at.
    await runAlarm(storage, { scheduledTime: due }, () => setAlarmAfterRunning(storage, due));
    const past = Date.now() - 1_000;
    await setAlarmAfterRunning(storage, past);
    expect(set[0]).toBe(due + 1);
    // After it, work due now is not held to a run time a minute ahead of the clock: no run the runtime started.
    expect(set[1]).toBeGreaterThanOrEqual(past + 1_000);
    expect(set[1]).toBeLessThan(due);
  });

  it('a handler that throws leaves no running time behind', async () => {
    const set: number[] = [];
    const storage = { getAlarm: () => set.at(-1) ?? null, setAlarm: (t: number) => void set.push(t) };
    const due = Date.now() + 60_000;
    await expect(runAlarm(storage, { scheduledTime: due }, async () => { throw new Error('the handler failed'); })).rejects.toThrow('the handler failed');
    // The next set is a request's: now, not after the failed run's time.
    const before = Date.now();
    await setAlarmAfterRunning(storage, before - 1_000);
    expect(set[0]).toBeGreaterThanOrEqual(before);
    expect(set[0]).toBeLessThan(due);
  });
});

/** A storage holding one alarm, and every time set on it. */
const store = (alarm: number | null) => {
  const set: number[] = [];
  const storage = {
    alarm,
    getAlarm: () => storage.alarm,
    setAlarm: (t: number) => {
      storage.alarm = t;
      set.push(t);
    },
  };
  return { storage, set };
};

describe('runAlarm: a run that succeeds leaves no alarm standing at or before its own time', () => {
  beforeEach(() => void vi.useFakeTimers({ now: T }));
  afterEach(() => void vi.useRealTimers());

  it('sets one standing at or before the time it ran for again, for after it, and leaves a later one or none', async () => {
    // Set again while the runtime had started this run (its own time), or one older still: either would never fire.
    for (const standing of [T, T - 10_000]) {
      const s = store(standing);
      await runAlarm(s.storage, { scheduledTime: T }, async () => undefined);
      expect(s.set).toEqual([T + 1]);
    }
    // Ran late by the clock: now, which is after the time it ran for.
    const late = store(T - 5_000);
    await runAlarm(late.storage, { scheduledTime: T - 5_000 }, async () => undefined);
    expect(late.set).toEqual([T]);
    for (const standing of [T + 1, T + 60_000, null]) {
      const s = store(standing);
      await runAlarm(s.storage, { scheduledTime: T }, async () => undefined);
      expect(s.set).toEqual([]);
    }
  });

  it('after a run for T, a set at or before T goes to T + 1 and a later one is kept; a run that throws or is given no time leaves no floor', async () => {
    // The run arms nothing, and the clock is still at T when the next set is asked for.
    const s = store(null);
    await runAlarm(s.storage, { scheduledTime: T }, async () => undefined);
    for (const at of [T, T - 10_000]) await setAlarmAfterRunning(s.storage, at);
    await setAlarmAfterRunning(s.storage, T + 5);
    expect(s.set).toEqual([T + 1, T + 1, T + 5]);
    // The one way to ask by a time, with nothing standing: the same floor.
    const armed = store(null);
    await runAlarm(armed.storage, { scheduledTime: T }, async () => undefined);
    expect(await armAlarmNoLaterThan(armed.storage, T)).toEqual({ current: null, set: T });
    expect(armed.set).toEqual([T + 1]);
    for (const info of [undefined, { scheduledTime: T }]) {
      const none = store(null);
      await runAlarm(none.storage, info, async () => {
        if (info) throw new Error('the handler failed');
      }).catch(() => undefined);
      await setAlarmAfterRunning(none.storage, T);
      expect(none.set).toEqual([T]);
    }
  });

  it('the floor holds for a last run at most LAST_RUN_AHEAD_MS ahead of the clock, and not 1 ms further', async () => {
    for (const [ahead, floors] of [[LAST_RUN_AHEAD_MS, true], [LAST_RUN_AHEAD_MS + 1, false]] as const) {
      const s = store(null);
      await runAlarm(s.storage, { scheduledTime: T + ahead }, async () => undefined);
      await setAlarmAfterRunning(s.storage, T);
      expect(s.set).toEqual([floors ? T + ahead + 1 : T]);
    }
  });

  it('a run that throws sets nothing at its end, so the runtime retries it, and a run given no time judges nothing', async () => {
    const threw = store(T);
    await expect(runAlarm(threw.storage, { scheduledTime: T }, async () => { throw new Error('the handler failed'); })).rejects.toThrow('the handler failed');
    expect(threw.set).toEqual([]);
    const untimed = store(T - 1);
    await runAlarm(untimed.storage, undefined, async () => undefined);
    expect(untimed.set).toEqual([]);
  });
});

describe('armAlarmNoLaterThan: an alarm standing for the time asked, or set', () => {
  beforeEach(() => void vi.useFakeTimers({ now: T }));
  afterEach(() => void vi.useRealTimers());

  it('inside a run, the running time does not cover, a later one no later than asked does, and a set of this run is kept', async () => {
    const now = Date.now();
    const at = now + 3_000;
    // The runtime shows the time this run is for: it is dropped when the run ends.
    const running = store(now - 60);
    await runAlarm(running.storage, { scheduledTime: now - 60 }, () => armAlarmNoLaterThan(running.storage, at, { now }));
    expect(running.set).toEqual([at]);
    // A time later than the run's and no later than asked is a next alarm: kept.
    const covered = store(now - 59);
    await runAlarm(covered.storage, { scheduledTime: now - 60 }, () => armAlarmNoLaterThan(covered.storage, at, { now }));
    expect(covered.set).toEqual([]);
    // A set made in this run (for now) is not overwritten by a later time asked in the same run.
    const own = store(null);
    await runAlarm(own.storage, { scheduledTime: now - 60 }, async () => {
      await armAlarmNoLaterThan(own.storage, now - 100, { now });
      await armAlarmNoLaterThan(own.storage, at, { now });
    });
    expect(own.set).toEqual([now]);
  });

  it('inside a run that started early by the object\'s clock, a time at or before it still sets a later one', async () => {
    const now = Date.now();
    const due = now + 500;
    const early = store(due);
    await runAlarm(early.storage, { scheduledTime: due }, () => armAlarmNoLaterThan(early.storage, due, { now }));
    expect(early.set).toEqual([due + 1]);
  });

  it('with no run, a standing time well past is set again for now, a recent one is kept, and none or a later one is set to the time asked', async () => {
    const now = Date.now();
    const at = now + 60_000;
    const stale = store(now - STANDING_ALARM_STALE_MS - 1);
    expect(await armAlarmNoLaterThan(stale.storage, at, { now })).toEqual({ current: now - STANDING_ALARM_STALE_MS - 1, set: now });
    expect(stale.set).toEqual([now]);
    // Under the limit it may be a run the runtime is retrying, or about to fire: kept.
    const recent = store(now - STANDING_ALARM_STALE_MS);
    await armAlarmNoLaterThan(recent.storage, at, { now });
    expect(recent.set).toEqual([]);
    const none = store(null);
    const later = store(at + 1);
    const healthy = store(at - 1);
    await armAlarmNoLaterThan(none.storage, at, { now });
    await armAlarmNoLaterThan(later.storage, at, { now });
    await armAlarmNoLaterThan(healthy.storage, at, { now });
    expect([none.set, later.set, healthy.set]).toEqual([[at], [at], []]);
  });
});
