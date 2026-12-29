import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alarmAfterRunning, armAlarmNoLaterThan, runAlarm, setAlarmAfterRunning, STANDING_ALARM_STALE_MS } from '../src/alarm.js';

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

  it('outside a handler, floors to now, and past a due time this storage set already', () => {
    expect(alarmAfterRunning(T - 5, undefined, T)).toBe(T);
    expect(alarmAfterRunning(T + 5, undefined, T)).toBe(T + 5);
    // A due time set before, in this instant or the clock standing still: 1 ms after it; a later time is kept.
    expect(alarmAfterRunning(T - 5, undefined, T, T)).toBe(T + 1);
    expect(alarmAfterRunning(T, undefined, T, T + 1)).toBe(T + 2);
    expect(alarmAfterRunning(T + 60_000, undefined, T, T)).toBe(T + 60_000);
    // One set in an instant before is no reason to move this one.
    expect(alarmAfterRunning(T - 5, undefined, T, T - 1)).toBe(T);
  });

  it('a second set of a due time in the same instant goes after the first, however often, and a new instant is set as asked', async () => {
    const set: number[] = [];
    const storage = { setAlarm: (t: number) => void set.push(t) };
    vi.useFakeTimers({ now: T });
    try {
      // The clock standing still: three sets of a due time in one instant.
      for (let i = 0; i < 3; i += 1) await setAlarmAfterRunning(storage, T - 1);
      // A second later, the first set of that instant is as asked; an hour out is kept.
      vi.setSystemTime(T + 1_000);
      await setAlarmAfterRunning(storage, T);
      await setAlarmAfterRunning(storage, T + 3_600_000);
    } finally {
      vi.useRealTimers();
    }
    expect(set).toEqual([T, T + 1, T + 2, T + 1_000, T + 3_600_000]);
  });

  it('a set knows whether a handler of its storage runs, and a time already due goes to now', async () => {
    const set: number[] = [];
    const storage = { setAlarm: (t: number) => void set.push(t) };
    const due = Date.now() + 60_000;
    // Fired a minute early by this clock, and the handler re-arms the time it finds its work due at.
    await runAlarm(storage, { scheduledTime: due }, () => setAlarmAfterRunning(storage, due));
    const past = Date.now() - 1_000;
    await setAlarmAfterRunning(storage, past);
    expect(set[0]).toBe(due + 1);
    expect(set[1]).toBeGreaterThanOrEqual(past + 1_000);
  });

  it('a handler that throws leaves no running time behind', async () => {
    const set: number[] = [];
    const storage = { setAlarm: (t: number) => void set.push(t) };
    const due = Date.now() + 60_000;
    await expect(runAlarm(storage, { scheduledTime: due }, async () => { throw new Error('the handler failed'); })).rejects.toThrow('the handler failed');
    // The next set is a request's: now, not after the failed run's time.
    const before = Date.now();
    await setAlarmAfterRunning(storage, before - 1_000);
    expect(set[0]).toBeGreaterThanOrEqual(before);
    expect(set[0]).toBeLessThan(due);
  });
});

describe('armAlarmNoLaterThan: an alarm standing for the time asked, or set', () => {
  beforeEach(() => void vi.useFakeTimers({ now: T }));
  afterEach(() => void vi.useRealTimers());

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
