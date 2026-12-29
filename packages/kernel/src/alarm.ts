/**
 * A next alarm is always set later than the one running.
 *
 * Every set goes to at least 1 ms after now. A set made while the storage's alarm handler runs
 * (`runAlarm`) also goes to at least 1 ms after the time that handler runs for, which the runtime
 * passes it as `AlarmInvocationInfo.scheduledTime`, so a handler that starts before its time by the
 * object's clock still sets a later one. That time is kept in memory for the length of the handler
 * only: nothing is read or written for it. A handler called without that argument (an older runtime,
 * or a test calling it directly) has only the floor after now.
 *
 * `exact` sets the time as asked, and is honoured only where no handler of the same storage runs. It
 * exists for a request that arms a time already due and wants it to fire at once: the scope's own
 * request path asks for it, judged also from its own count of runs in progress; so does the scope
 * supervisor's settle, which sets that same alarm for a scope served as a facet, and a kick coalescer's
 * kick, which sets the end of a window already over.
 */

/** What a set needs: a Durable Object's storage, or anything shaped like it. */
export interface AlarmSetter {
  setAlarm(scheduledTime: number): Promise<void> | void;
}

/** The scheduled time each storage's running handler runs for, or `null` where it was not given. */
const RUNNING: WeakMap<object, number | null> = ((globalThis as Record<symbol, unknown>)[Symbol.for('substrat.alarm.running')] ??= new WeakMap()) as WeakMap<object, number | null>;

/**
 * The time to set: at least 1 ms after `now`, and inside a handler at least 1 ms after the time it
 * runs for (`running`; `null` when not given, `undefined` outside a handler).
 */
export function alarmAfterRunning(at: number, running: number | null | undefined, now: number = Date.now()): number {
  return Math.max(at, now + 1, typeof running === 'number' ? running + 1 : -Infinity);
}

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

/**
 * Set the alarm through the rule above; an object that uses it sets every alarm through this. `exact`
 * sets `at` as asked, but only where no handler of this storage is running (see above).
 */
export async function setAlarmAfterRunning(storage: AlarmSetter & object, at: number, options?: { exact?: boolean }): Promise<void> {
  const exact = options?.exact === true && !RUNNING.has(storage);
  await storage.setAlarm(exact ? at : alarmAfterRunning(at, RUNNING.get(storage)));
}
