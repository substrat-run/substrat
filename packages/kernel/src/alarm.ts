/**
 * A next alarm is always set later than the one running, and never twice for the same due instant.
 *
 * A set goes to at least now. A set made while the storage's alarm handler runs (`runAlarm`) also goes to
 * at least 1 ms after the time that handler runs for, which the runtime passes it as
 * `AlarmInvocationInfo.scheduledTime`, so a handler that starts before its time by the object's clock
 * still sets a later one. A due time this storage has already set (one set for now, or for the instant
 * after) is not set again: a second set of it goes 1 ms after it, so it is never the time of a run the
 * runtime may already have started, whether the clock moved between the two or stood still. Both are kept
 * in memory only (per storage): nothing is read or written for them. A handler called without its argument
 * (an older runtime, or a test calling it directly) has only the rule for due times set before.
 *
 * `armAlarmNoLaterThan` is the one way to ask for an alarm by a time when one may already stand: it
 * reads the standing alarm and sets only where that does not cover the time asked for.
 */

/** What a set needs: a Durable Object's storage, or anything shaped like it. */
export interface AlarmSetter {
  setAlarm(scheduledTime: number): Promise<void> | void;
}

/** What `armAlarmNoLaterThan` needs: a storage that also reads its alarm. */
export interface AlarmStore extends AlarmSetter {
  getAlarm(): Promise<number | null> | number | null;
}

/**
 * How far past an alarm stands, with no handler of its storage running, before an arm takes it for one
 * the runtime will not fire and sets it again for now. Above the runtime's own retry of a failed handler.
 */
export const STANDING_ALARM_STALE_MS = 30_000;

/** The scheduled time each storage's running handler runs for, or `null` where it was not given. */
const RUNNING: WeakMap<object, number | null> = ((globalThis as Record<symbol, unknown>)[Symbol.for('substrat.alarm.running')] ??= new WeakMap()) as WeakMap<object, number | null>;

/**
 * The time to set: at least `now`, inside a handler at least 1 ms after the time it runs for (`running`;
 * `null` when not given, `undefined` outside a handler), and 1 ms after `dueBefore`, the latest due time
 * this storage set, where it would be no later than that.
 */
export function alarmAfterRunning(at: number, running: number | null | undefined, now: number = Date.now(), dueBefore?: number): number {
  const t = Math.max(at, now, typeof running === 'number' ? running + 1 : -Infinity);
  return dueBefore !== undefined && t <= dueBefore ? dueBefore + 1 : t;
}

/** The latest due time each storage set (for now or the instant after, or moved past one set before). */
const DUE_SET: WeakMap<object, number> = ((globalThis as Record<symbol, unknown>)[Symbol.for('substrat.alarm.due-set')] ??= new WeakMap()) as WeakMap<object, number>;

/**
 * Run an alarm handler's body with its scheduled time known to `setAlarmAfterRunning` on the same
 * storage. `info` is the handler's own argument.
 */
export async function runAlarm<T>(storage: object, info: { scheduledTime?: number } | undefined, body: () => Promise<T>): Promise<T> {
  RUNNING.set(storage, typeof info?.scheduledTime === 'number' ? info.scheduledTime : null);
  try {
    return await body();
  } finally {
    RUNNING.delete(storage);
  }
}

/** Set the alarm through the rule above; an object that uses it sets every alarm through this. */
export async function setAlarmAfterRunning(storage: AlarmSetter & object, at: number): Promise<void> {
  const now = Date.now();
  const dueBefore = DUE_SET.get(storage);
  const t = alarmAfterRunning(at, RUNNING.get(storage), now, dueBefore);
  if (t <= now + 1 || (dueBefore !== undefined && t === dueBefore + 1)) DUE_SET.set(storage, t);
  await storage.setAlarm(t);
}

/** What `armAlarmNoLaterThan` found standing, and the time it asked for (`null` when it set nothing). */
export interface AlarmArm {
  current: number | null;
  set: number | null;
}

/**
 * Make an alarm stand for `at` or earlier, keeping a standing one that already does.
 *
 * A time already due is set for now, or just after (`alarmAfterRunning`), so a standing alarm no later
 * than 1 ms after now covers it as well as one no later than `at`.
 *
 * While a handler of this storage runs, the standing alarm covers `at` only if it is no later than that
 * and later than the time that handler runs for: a time at or before it is the running one, which the
 * runtime drops when the handler ends. Where that time is not known, any standing time no later than
 * `at` covers it.
 *
 * With no handler running, an alarm standing more than `STANDING_ALARM_STALE_MS` in the past is one the
 * runtime will not fire, and is set again for now rather than for `at`: the work it stood for may be due
 * before `at`, and the run finds out what is. Otherwise the alarm is set when none stands or the one
 * standing is later than `at`.
 *
 * `current` is the standing alarm when the caller has just read it.
 */
export async function armAlarmNoLaterThan(storage: AlarmStore & object, at: number, options?: { now?: number; current?: number | null }): Promise<AlarmArm> {
  const now = options?.now ?? Date.now();
  const current = options && 'current' in options ? (options.current ?? null) : await storage.getAlarm();
  // A time asked for that is already due is set for now or just after: a standing one no later than 1 ms after now fires as soon.
  const by = Math.max(at, now + 1);
  let want: number | null = null;
  if (RUNNING.has(storage)) {
    const running = RUNNING.get(storage);
    const covers = current !== null && current <= by && (typeof running !== 'number' || current > running);
    if (!covers) want = at;
  } else if (current !== null && current < now - STANDING_ALARM_STALE_MS) {
    want = now;
  } else if (current === null || current > by) {
    want = at;
  }
  if (want !== null) await setAlarmAfterRunning(storage, want);
  return { current, set: want };
}
