import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { errorCodeOf, type ScheduleSpec } from '@substrat-run/contracts';
import {
  SCHEDULE_STATE_DDL,
  consumeScheduleDue,
  dueByEventSchedulesOf,
  noteScheduleDue,
  readScheduleDue,
  scheduleDueAt,
} from '../src/index.js';

const sqlOf = (db: DatabaseSync) => ({
  query: <T>(q: string, p: readonly unknown[] = []) => db.prepare(q).all(...(p as never[])) as T[],
  exec: (q: string, p: readonly unknown[] = []) => ({ changes: Number(db.prepare(q).run(...(p as never[])).changes) }),
});

const SPECS: ScheduleSpec[] = [
  { operation: 'm/expire', cadence: { everyMinutes: 60 }, permissions: [], due: 'event' },
  { operation: 'm/report', cadence: { everyMinutes: 60 }, permissions: [] },
  { operation: 'm/purge', cadence: { everyMinutes: 60 }, permissions: [], due: 'event', purge: { entityType: 'box' } },
];

describe('a schedule due by an event (#3540)', () => {
  it('is due only once a run has moved it onto the form, then only ever earlier, until the next run clears it', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(SCHEDULE_STATE_DDL);
    const sql = sqlOf(db);
    const due = dueByEventSchedulesOf(SPECS);
    // A cadence schedule and a purge schedule are not due by event, whatever the purge declares.
    expect([...due.keys()]).toEqual(['m/expire']);
    const expire = due.get('m/expire')!;
    const row = () => readScheduleDue(sql, expire);

    // Before any run, a write does nothing: the cadence decides, and its first run finds the work.
    noteScheduleDue(sql, due, 'm/expire', '2026-03-02T00:00:00.000Z');
    expect(row()).toEqual({ established: false, dueAt: null, lastRunAt: null });
    expect(scheduleDueAt(sql, due.values())).toBeNull();

    // A run moves it onto the form with nothing due; the run's own write then names the next date.
    consumeScheduleDue(sql, 'm/expire');
    expect(row()).toEqual({ established: true, dueAt: null, lastRunAt: null });
    noteScheduleDue(sql, due, 'm/expire', '2026-03-05T00:00:00Z');
    expect(row().dueAt).toBe(Date.parse('2026-03-05T00:00:00.000Z'));
    // Later never wins; earlier does, whatever its spelling.
    noteScheduleDue(sql, due, 'm/expire', '2026-03-09T00:00:00.000Z');
    noteScheduleDue(sql, due, 'm/expire', '2026-03-03T12:00:00+00:00');
    expect(scheduleDueAt(sql, due.values())).toBe(Date.parse('2026-03-03T12:00:00.000Z'));

    // A failed run waits its cadence from that run, never earlier than the date itself.
    db.prepare("UPDATE _substrat_schedule_state SET last_run_at = ?, last_status = 'failed'").run('2026-03-03T12:30:00.000Z');
    expect(row().dueAt).toBe(Date.parse('2026-03-03T13:30:00.000Z'));

    // The next run clears it; nothing due is null, not a date.
    consumeScheduleDue(sql, 'm/expire');
    expect(row().dueAt).toBeNull();
    expect(row().established).toBe(true);

    // A row that already holds nothing due is not written again.
    const written = () => Number((db.prepare('SELECT total_changes() AS n').get() as { n: number }).n);
    const before = written();
    consumeScheduleDue(sql, 'm/expire');
    expect(written()).toBe(before);
  });

  it('refuses a name that is not a due-by-event schedule, and a value that is not an instant', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(SCHEDULE_STATE_DDL);
    const due = dueByEventSchedulesOf(SPECS);
    const code = (fn: () => void) => {
      try {
        fn();
      } catch (err) {
        return errorCodeOf(err);
      }
      return null;
    };
    expect(code(() => noteScheduleDue(sqlOf(db), due, 'm/report', '2026-03-02T00:00:00.000Z'))).toBe('validation_failed');
    expect(code(() => noteScheduleDue(sqlOf(db), due, 'm/expire', 'tomorrow'))).toBe('validation_failed');
  });
});
