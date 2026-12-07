/**
 * D-85: the pass record's statements, run against SQLite as both adapters run them. What a reader
 * sees of a pass — open, closed with its outcome, or lost at its last stamp — is decided here.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  JOB_PASS_CLOSE_SQL,
  JOB_PASS_LIST_SQL,
  JOB_PASS_OPEN_SQL,
  JOB_PASS_STAMP_SQL,
  JOB_RUN_DDL,
  jobPassOf,
  jobPassPageArgs,
  type JobPassRow,
} from '../src/job-run.js';

const T0 = '2026-12-07T10:00:00.000Z';
const T1 = '2026-12-07T10:01:00.000Z';
const T2 = '2026-12-07T10:02:30.000Z';

function scope(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(JOB_RUN_DDL);
  db.prepare(
    `INSERT INTO _substrat_job_runs (id, module_id, job, instance, payload, status, started_at, updated_at, lease_owner, lease_began_at)
     VALUES ('run-1', 'media', 'encode', 'ep-1', '{}', 'running', ?, ?, 'lease-a', ?)`,
  ).run(T0, T0, T0);
  return db;
}
const open = (db: DatabaseSync, owner: string) =>
  Number(db.prepare(JOB_PASS_OPEN_SQL).run('pass-1', 'node24-ffmpeg', 'standard-2', T0, T0, 'run-1', owner).changes);
const list = (db: DatabaseSync) => (db.prepare(JOB_PASS_LIST_SQL).all(...jobPassPageArgs({})) as unknown as JobPassRow[]).map(jobPassOf);

describe('the pass record (D-85)', () => {
  it('opens only under the lease that holds the run, and reads open until it closes with its outcome', () => {
    const db = scope();
    expect(open(db, 'lease-b')).toBe(0);
    expect(open(db, 'lease-a')).toBe(1);
    db.prepare(JOB_PASS_STAMP_SQL).run(T1, 'run-1', 'lease-a');
    expect(list(db)).toEqual([
      expect.objectContaining({ runId: 'run-1', job: 'encode', instanceType: 'standard-2', stampedAt: T1, endedAt: null, outcome: null, durationMs: 60_000 }),
    ]);

    // Another lease's close is not this pass's end.
    db.prepare(JOB_PASS_CLOSE_SQL).run(T2, T2, 'failed', 'run-1', 'lease-b');
    expect(list(db)[0]).toMatchObject({ outcome: null });
    db.prepare(JOB_PASS_CLOSE_SQL).run(T2, T2, 'committed', 'run-1', 'lease-a');
    // A closed record is never written again, whatever its lease does next.
    db.prepare(JOB_PASS_STAMP_SQL).run('2026-12-07T11:00:00.000Z', 'run-1', 'lease-a');
    expect(list(db)).toEqual([expect.objectContaining({ endedAt: T2, outcome: 'committed', durationMs: 150_000 })]);
  });

  it.each([
    ['a takeover claimed its run', `UPDATE _substrat_job_runs SET lease_owner = 'lease-b' WHERE id = 'run-1'`],
    ['an erasure settled its run under it', `UPDATE _substrat_job_runs SET status = 'failed' WHERE id = 'run-1'`],
  ])('reads a vanished pass as lost at its last stamp once %s', (_, settle) => {
    const db = scope();
    open(db, 'lease-a');
    db.prepare(JOB_PASS_STAMP_SQL).run(T1, 'run-1', 'lease-a');
    db.exec(settle);
    expect(list(db)).toEqual([expect.objectContaining({ endedAt: T1, outcome: 'lost', durationMs: 60_000 })]);
  });
});
