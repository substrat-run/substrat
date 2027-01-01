/**
 * A next alarm is always set later than the one running.
 *
 * A set goes to at least now. A set made while the storage's alarm handler runs (`runAlarm`) also goes to
 * at least 1 ms after the time that handler runs for, which the runtime passes it as
 * `AlarmInvocationInfo.scheduledTime`, so a handler that starts before its time by the object's clock
 * still sets a later one. That time is kept in memory for the length of the handler, and once it ends as
 * the last time run: a set made after, at or before that time, goes to 1 ms after it, since the runtime
 * may not yet have ended the run that time is. Only while that time lies at most `LAST_RUN_AHEAD_MS`
 * ahead of the clock: one further ahead is no run the runtime started, and due work does not wait for it.
 *
 * A handler run through `runAlarm` that succeeds ends by reading the alarm: one standing at or before the
 * time it ran for is the time of this run, set again while the runtime had already started it, and is set
 * once more for 1 ms after that time (or now, when later), so it fires. Whoever set it, the check is the
 * same. A handler that throws is left to the runtime's own retry, and a handler called without its
 * argument (an older runtime, a facet, a test calling it directly) has no time to judge against.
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
 * the runtime will not fire and sets it again for now. The runtime's last waits before retrying a failed
 * handler are longer; an arm made in one sets the alarm for now, which runs the handler at once and
 * starts its retries over.
 */
export const STANDING_ALARM_STALE_MS = 30_000;

/**
 * No alarm stands that will fire: none is set, or the one set stands more than `STANDING_ALARM_STALE_MS`
 * past. For a reader that asks whether its object is armed at all.
 */
export function noAlarmStanding(current: number | null, now: number = Date.now()): boolean {
  return current === null || current < now - STANDING_ALARM_STALE_MS;
}

/** The scheduled time each storage's running handler runs for, or `null` where it was not given. */
const RUNNING: WeakMap<object, number | null> = ((globalThis as Record<symbol, unknown>)[Symbol.for('substrat.alarm.running')] ??= new WeakMap()) as WeakMap<object, number | null>;

/**
 * The time to set: at least `now`, and inside a handler at least 1 ms after the time it runs for
 * (`running`; `null` when not given, `undefined` outside a handler).
 */
export function alarmAfterRunning(at: number, running: number | null | undefined, now: number = Date.now()): number {
  return Math.max(at, now, typeof running === 'number' ? running + 1 : -Infinity);
}

/**
 * How far ahead of the clock the last time run may lie and still floor a set. The runtime starts a run at its
 * time, so one further ahead is a clock set back or a run made by hand, and due work must not wait for it.
 */
export const LAST_RUN_AHEAD_MS = 1_000;

/** The scheduled time of each storage's last handler run through `runAlarm` that was given one. */
const LAST_RUN: WeakMap<object, number> = ((globalThis as Record<symbol, unknown>)[Symbol.for('substrat.alarm.last-run')] ??= new WeakMap()) as WeakMap<object, number>;

/**
 * Run an alarm handler's body with its scheduled time known to `setAlarmAfterRunning` on the same
 * storage, then, when the body succeeded, set again an alarm left standing at or before that time
 * (see above). `info` is the handler's own argument.
 */
export async function runAlarm<T>(storage: AlarmStore & object, info: { scheduledTime?: number } | undefined, body: () => Promise<T>): Promise<T> {
  const running = typeof info?.scheduledTime === 'number' ? info.scheduledTime : null;
  RUNNING.set(storage, running);
  let result: T;
  try {
    result = await body();
  } finally {
    RUNNING.delete(storage);
  }
  if (running !== null) {
    LAST_RUN.set(storage, running);
    const standing = await storage.getAlarm();
    if (standing !== null && standing <= running) await storage.setAlarm(Math.max(Date.now(), running + 1));
  }
  return result;
}

/**
 * Set the alarm through the rule above; an object that uses it sets every alarm through this. A time at
 * or before the last time run goes to 1 ms after it, when that lies at most `LAST_RUN_AHEAD_MS` ahead.
 */
export async function setAlarmAfterRunning(storage: AlarmSetter & object, at: number): Promise<void> {
  const last = LAST_RUN.get(storage);
  const now = Date.now();
  const t = alarmAfterRunning(at, RUNNING.get(storage), now);
  await storage.setAlarm(last !== undefined && t <= last && last - now <= LAST_RUN_AHEAD_MS ? last + 1 : t);
}

/** What `armAlarmNoLaterThan` found standing, and the time it asked for (`null` when it set nothing). */
export interface AlarmArm {
  current: number | null;
  set: number | null;
}

/**
 * Make an alarm stand for `at` or earlier, keeping a standing one that already does.
 *
 * A time already due is set for now (`alarmAfterRunning`); a standing alarm no later than 1 ms after now
 * covers it as well as one no later than `at`, at most 1 ms later.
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
  // A time asked for that is already due is set for now: a standing one no later than 1 ms after now fires as soon, or 1 ms later.
  const by = Math.max(at, now + 1);
  let want: number | null = null;
  if (RUNNING.has(storage)) {
    const running = RUNNING.get(storage);
    const covers = current !== null && current <= by && (typeof running !== 'number' || current > running);
    if (!covers) want = at;
  } else if (current !== null && noAlarmStanding(current, now)) {
    want = now;
  } else if (current === null || current > by) {
    want = at;
  }
  if (want !== null) await setAlarmAfterRunning(storage, want);
  return { current, set: want };
}
