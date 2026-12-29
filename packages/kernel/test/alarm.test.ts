import { describe, expect, it } from 'vitest';
import { alarmAfterRunning, runAlarm, setAlarmAfterRunning } from '../src/alarm.js';

const T = 1_798_493_506_241;

describe('alarmAfterRunning: a next alarm is always set later than the one running', () => {
  it('inside a handler, is later than the time it runs for and than now, whatever is asked', () => {
    // The clock standing still at T (a handler started in its own millisecond): without the floor each is T or earlier.
    for (const asked of [T, T - 1, T - 60_000, 0]) expect(alarmAfterRunning(asked, T, T)).toBe(T + 1);
    // Fired early by the object's clock: due T, the clock at T - 1, the work found not yet due re-arms T.
    expect(alarmAfterRunning(T, T, T - 1)).toBe(T + 1);
    // Running time not given: 1 ms after now.
    expect(alarmAfterRunning(T - 5, null, T)).toBe(T + 1);
    // A later time is kept as asked.
    expect(alarmAfterRunning(T + 30_000, T, T)).toBe(T + 30_000);
  });

  it('outside a handler, floors to 1 ms after now by default', () => {
    expect(alarmAfterRunning(T - 5, undefined, T)).toBe(T + 1);
    expect(alarmAfterRunning(T + 5, undefined, T)).toBe(T + 5);
  });

  it('a set knows whether a handler of its storage runs; an exact one is honoured only where none does', async () => {
    const set: number[] = [];
    const storage = { setAlarm: (t: number) => void set.push(t) };
    const due = Date.now() + 60_000;
    // Fired a minute early by this clock, and the handler re-arms the time it finds its work due at.
    await runAlarm(storage, { scheduledTime: due }, () => setAlarmAfterRunning(storage, due));
    // A request interleaving while the alarm runs, asking for that run's time exactly: refused the exact set.
    await runAlarm(storage, { scheduledTime: due }, () => setAlarmAfterRunning(storage, due, { exact: true }));
    const past = Date.now() - 1_000;
    // After the run: exact as asked, and the default floors.
    await setAlarmAfterRunning(storage, past, { exact: true });
    await setAlarmAfterRunning(storage, past);
    expect(set.slice(0, 3)).toEqual([due + 1, due + 1, past]);
    expect(set[3]).toBeGreaterThan(past + 1_000);
  });

  it('a handler that throws leaves no running time behind', async () => {
    const set: number[] = [];
    const storage = { setAlarm: (t: number) => void set.push(t) };
    const due = Date.now() + 60_000;
    await expect(runAlarm(storage, { scheduledTime: due }, async () => { throw new Error('the handler failed'); })).rejects.toThrow('the handler failed');
    // The next set is a request's: asked exactly, and set as asked, not after the failed run's time.
    const past = Date.now() - 1_000;
    await setAlarmAfterRunning(storage, past, { exact: true });
    expect(set).toEqual([past]);
  });
});
