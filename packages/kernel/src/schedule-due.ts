/**
 * A schedule made due by an event (#3540, K-69's second step).
 *
 * A schedule declared `due: 'event'` is not due again every `everyMinutes`. The work it acts on
 * says when it is due: the operation that creates that work writes the instant, in its own
 * transaction (`ctx.scheduleDue`), and every run of the schedule's operation clears it first, in
 * the run's transaction, and writes the next one for the work it leaves. So a scope with nothing
 * due has nothing to wake for, and its alarm is armed for the earliest due schedule.
 *
 * The state is one column of the schedule's own `_substrat_schedule_state` row, `due_at`:
 *
 * - **NULL**: the schedule has not run once under this form. Its cadence decides, as for any
 *   schedule. That is the reading of every row written before the column, so work a scope holds
 *   from before the switch, or from before its engine declared the form, is found by one run on
 *   the cadence, which then writes what it left. A write while NULL does nothing for the same
 *   reason: a date known for only SOME of the work is not a date the cadence may give way to.
 * - **`'none'`** (`SCHEDULE_DUE_NONE`): it has, and nothing it acts on is due.
 * - **an ISO instant**: when it is next due. A write only ever moves it earlier, so two
 *   operations naming two dates leave the earlier, and a date already due is never pushed back.
 *
 * `'none'` sorts after every ISO instant this platform writes (a digit sorts before a letter), so
 * "earlier" is one comparison on the column and the write is one `UPDATE`.
 *
 * Who runs a due schedule is the adapter's to decide (`ScheduleTick.dueAlarm`): a Durable Object
 * scope arms its one alarm for it, and the pure host's pass runs it when it is due by the host's
 * clock. Neither changes who it runs as: a schedule runs as `system:<module>`, and `ctx.check` is
 * still the only gate.
 */
import { substratError, type ScheduleSpec } from '@substrat-run/contracts';
import type { ScopedSql } from './scope-host.js';

/** `due_at` once the schedule has run under the form and nothing it acts on is due. */
export const SCHEDULE_DUE_NONE = 'none';

/** What the due-date reads need of one schedule declared `due: 'event'`. */
export interface DueSchedule {
  readonly operation: string;
  /** The cadence a failed run waits before it is due again, as a cadence schedule would. */
  readonly everyMinutes: number;
}

/**
 * The schedules of a manifest that are due by event, keyed by operation. A purge schedule is left
 * out whatever it declares: its due date is its trashed rows (`purgeDueAt`).
 */
export function dueByEventSchedulesOf(schedules: readonly ScheduleSpec[] | undefined): Map<string, DueSchedule> {
  const out = new Map<string, DueSchedule>();
  for (const schedule of schedules ?? []) {
    if (schedule.due !== 'event' || schedule.purge) continue;
    out.set(schedule.operation, { operation: schedule.operation, everyMinutes: schedule.cadence.everyMinutes });
  }
  return out;
}

/**
 * `ctx.scheduleDue(operation, at)`: the schedule named is due no later than `at`. Written through
 * the spine seam, in the calling operation's transaction, so it rolls back with the work it
 * describes.
 *
 * `operation` must be a schedule declared `due: 'event'` by a module the host registers, which is
 * refused otherwise: a name that runs nothing would be a date nothing ever reads. It need not be
 * the caller's own module's. An engine's in-scope function runs under the vertical's context, and
 * making a schedule due grants nothing: the schedule runs as its own module's system principal,
 * with its own declared input, and does what it would have done on its cadence.
 *
 * A no-op while the schedule has not run under the form (`due_at` NULL), since its cadence still
 * decides there, and when the row already holds an earlier date.
 */
export function noteScheduleDue(
  sql: ScopedSql,
  schedules: ReadonlyMap<string, DueSchedule>,
  operation: string,
  at: string,
): void {
  if (!schedules.has(operation)) {
    throw substratError(
      'validation_failed',
      `ctx.scheduleDue: '${operation}' is not a schedule declared \`due: 'event'\` by a module this host registers`,
      { reason: 'schedule_not_due_by_event' },
    );
  }
  const ms = typeof at === 'string' ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(ms)) {
    throw substratError('validation_failed', `ctx.scheduleDue: '${String(at)}' is not an instant`, {
      reason: 'schedule_due_not_an_instant',
    });
  }
  // One spelling, so the column compares as instants: `2026-03-02T00:00:00Z` and
  // `2026-03-02T00:00:00.000Z` are the same instant and must not order by their punctuation.
  const iso = new Date(ms).toISOString();
  sql.exec(
    `UPDATE _substrat_schedule_state SET due_at = ?
      WHERE kind = 'schedule' AND schedule_op = ? AND due_at IS NOT NULL AND due_at > ?`,
    [iso, operation, iso],
  );
}

/**
 * The start of a run of a due-by-event schedule's operation: its date is cleared, in the run's own
 * transaction, before the handler, which writes the next one for the work it leaves. A run that
 * throws rolls this back, so the date it was due by is still there for the next try. This is also
 * what moves a schedule onto the form (NULL → `'none'`), which is why it is a run that does it and
 * never a write: only a run has looked at all of the work.
 *
 * Every run clears it, whoever invoked the operation: whatever ran it ran over the work. A row that
 * already holds nothing due is left alone, so a run that finds nothing writes nothing here.
 */
export function consumeScheduleDue(sql: ScopedSql, operation: string): void {
  sql.exec(
    `INSERT INTO _substrat_schedule_state (kind, schedule_op, due_at) VALUES ('schedule', ?, ?)
     ON CONFLICT(kind, schedule_op) DO UPDATE SET due_at = excluded.due_at WHERE due_at IS NOT excluded.due_at`,
    [operation, SCHEDULE_DUE_NONE],
  );
}

/** One due-by-event schedule's row, read for the decision who runs it and when. */
export interface ScheduleDueRow {
  /** Whether it has run under the form (`due_at` not NULL): only then may anything but its cadence decide. */
  readonly established: boolean;
  /**
   * When it is next due in epoch milliseconds, or null when nothing is due (or it is not
   * established). A run that failed waits its cadence from that run, never earlier, as under the
   * pass, so a schedule that keeps failing is tried once per cadence and never spins an alarm.
   */
  readonly dueAt: number | null;
  readonly lastRunAt: string | null;
}

/** Read `schedule`'s due state (`ScheduleDueRow`). */
export function readScheduleDue(sql: ScopedSql, schedule: DueSchedule): ScheduleDueRow {
  const [row] = sql.query<{ due_at: string | null; last_run_at: string | null; last_status: string | null }>(
    `SELECT due_at, last_run_at, last_status FROM _substrat_schedule_state WHERE kind = 'schedule' AND schedule_op = ?`,
    [schedule.operation],
  );
  const lastRunAt = row?.last_run_at ?? null;
  if (!row || row.due_at === null) return { established: false, dueAt: null, lastRunAt };
  if (row.due_at === SCHEDULE_DUE_NONE) return { established: true, dueAt: null, lastRunAt };
  let due = Date.parse(row.due_at);
  if (!Number.isFinite(due)) return { established: true, dueAt: null, lastRunAt };
  if (row.last_status === 'failed' && lastRunAt) due = Math.max(due, Date.parse(lastRunAt) + schedule.everyMinutes * 60_000);
  return { established: true, dueAt: due, lastRunAt };
}

/**
 * K-69 (#3540): the plain-text binding that puts a pushed vertical's ordinary schedules on its scopes'
 * own alarms too, and its one value. A schedule with a fixed cadence has no event to write its date:
 * its next time is its last run plus its cadence, which its `_substrat_schedule_state` row already
 * holds, so nothing more is stored. A `due: 'event'` schedule that has not run under that form yet is
 * timed the same way. Needs `PURGE_DUE_BINDING` as well, which is what puts any due work on the alarm.
 * Named here because the uploader (control-plane-api) binds it and the scope host
 * (adapter-cloudflare) reads it, and neither may import the other.
 */
export const CADENCE_DUE_BINDING = 'SUBSTRAT_CADENCE_DUE';
export const CADENCE_DUE_BY_ALARM = 'alarm';

/**
 * K-69, K-74: the plain-text binding that puts a pushed vertical's executor first attempts on its scopes'
 * own alarms, a grace after their event, where an operation's own tail did not make them, and its one
 * value. It acts only where the alarm takes the retries already, which a due switch bound beside it gives.
 * Unbound again, the next pass takes back the first attempts the alarm held. Named here for the same
 * reason as `CADENCE_DUE_BINDING`; the scope host keeps its own copy, which a test holds to this one.
 */
export const EXECUTOR_FIRST_DUE_BINDING = 'SUBSTRAT_EXECUTOR_FIRST_DUE';
export const EXECUTOR_FIRST_DUE_BY_ALARM = 'alarm';

/**
 * K-69: the plain-text binding that makes a pushed vertical's sweeper the net under its scopes' alarms,
 * and its values: `compare` visits every scope and counts what leaving the proven ones would have
 * missed, `on` leaves a proven scope between net visits, and `retired` is no sweeper at all: each scope
 * visits itself and the sweeper's alarm stands down, where the script's own packages can. A build from
 * before `retired` reads it as unbound. A scope is proven only where its alarm makes
 * its executor first attempts (`EXECUTOR_FIRST_DUE_BINDING`), or where its script registers no executor,
 * so it has none to make. Unbound,
 * the next pass visits every scope. The sweeper keeps its own copy, which a test holds to this one.
 */
export const SWEEP_NET_BINDING = 'SUBSTRAT_SWEEP_NET';
export const SWEEP_NET_MODES = ['compare', 'on', 'retired'] as const;
export type SweepNetMode = (typeof SWEEP_NET_MODES)[number];

/**
 * When a schedule timed by its cadence is next due, in epoch milliseconds: `now` if it has never run,
 * otherwise its last run, failed or not, plus the cadence.
 */
export function cadenceDueAt(sql: ScopedSql, schedule: DueSchedule, now: number): number {
  const { lastRunAt } = readScheduleDue(sql, schedule);
  const last = lastRunAt === null ? Number.NaN : Date.parse(lastRunAt);
  return Number.isFinite(last) ? last + schedule.everyMinutes * 60_000 : now;
}

/**
 * How early an alarm may run a schedule timed by its cadence, in milliseconds. A scope's schedules are
 * recorded a moment apart, so their next times are too; without this, each would wake the scope on its
 * own where one pass ran them together. A minute, or a quarter of a shorter cadence.
 */
export function cadenceSlackMs(everyMinutes: number): number {
  return Math.min(60_000, everyMinutes * 15_000);
}

/**
 * The earliest instant any of `schedules` is due, in epoch milliseconds, or null when none is
 * (nothing due, or none established). What a scope arms its one alarm for, beside its purges.
 */
export function scheduleDueAt(sql: ScopedSql, schedules: Iterable<DueSchedule>): number | null {
  let earliest: number | null = null;
  for (const schedule of schedules) {
    const { dueAt } = readScheduleDue(sql, schedule);
    if (dueAt !== null && (earliest === null || dueAt < earliest)) earliest = dueAt;
  }
  return earliest;
}
