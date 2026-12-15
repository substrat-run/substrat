/**
 * D-85: the pass record's statements, run against SQLite as both adapters run them. What a reader
 * sees of a pass — open, closed with its outcome, or lost at its last stamp — is decided here, and
 * (K-70) what its `job.pass-ended` event carries to the lake.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { JOB_PASS_EGRESS_MAX_HOSTS, JOB_PASS_EGRESS_OTHER_HOST, JOB_PASS_ENDED, jobPassEndedPayload } from '@substrat-run/contracts';
import { closeJobPass, loseSettledJobPasses, loseVanishedJobPasses, recordJobPassEgress, type JobPassEndedStamp, type JobPassSql } from '../src/job-pass-ledger.js';
import { settleCopiedWork } from '../src/scope-copy.js';
import { ulid } from '../src/ulid.js';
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

describe('a pass record on its way to the usage ledger (D-85, K-70)', () => {
  const OUTBOX = `CREATE TABLE _substrat_outbox (id TEXT PRIMARY KEY, type TEXT, schema_version INTEGER, occurred_at TEXT,
    tenant_id TEXT, scope_id TEXT, actor TEXT, entity_type TEXT, entity_id TEXT, pii_class TEXT, subject_id TEXT,
    authorization TEXT, impersonation TEXT, operation TEXT, version TEXT, caused_by TEXT, invocation_id TEXT, entity_seq INTEGER, payload TEXT)`;
  const ledger = () => {
    const db = scope();
    db.exec(OUTBOX);
    db.exec(`UPDATE _substrat_job_runs SET definition_version = 3 WHERE id = 'run-1'`);
    const sql: JobPassSql = {
      all: (q, p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, p) => Number(db.prepare(q).run(...p).changes),
    };
    const announced = () =>
      (db.prepare('SELECT type, entity_id, pii_class, version, payload FROM _substrat_outbox').all() as Record<string, string>[]).map((r) => ({
        ...r,
        payload: jobPassEndedPayload.parse(JSON.parse(r.payload!)),
      }));
    return { db, sql, announced };
  };
  const stamp: JobPassEndedStamp = {
    tenantId: ulid() as JobPassEndedStamp['tenantId'],
    scopeId: ulid() as JobPassEndedStamp['scopeId'],
    now: T2,
    mintEventId: () => ulid(),
    version: 'v-7',
    app: 'media',
  };

  it('announces a close once, in its transaction, with its egress per host: the busiest first, past the cap under one row', () => {
    const { db, sql, announced } = ledger();
    open(db, 'lease-a');
    expect(recordJobPassEgress(sql, 'run-1', 'lease-b', 'a.example', 9)).toBe(false); // not this lease's record
    expect(recordJobPassEgress(sql, 'run-1', 'lease-a', 'A.example', 100)).toBe(true);
    recordJobPassEgress(sql, 'run-1', 'lease-a', 'a.example', 30);
    recordJobPassEgress(sql, 'run-1', 'lease-a', 'a.example', 20, 0); // bytes of a request already counted
    for (let i = 1; i < JOB_PASS_EGRESS_MAX_HOSTS; i++) recordJobPassEgress(sql, 'run-1', 'lease-a', `h${i}.example`, 1);
    recordJobPassEgress(sql, 'run-1', 'lease-a', 'late.example', 7);
    recordJobPassEgress(sql, 'run-1', 'lease-a', 'later.example', 8);

    expect(closeJobPass(sql, { runId: 'run-1', owner: 'lease-a', outcome: 'committed', at: T2 }, stamp)).toBe(1);
    expect(recordJobPassEgress(sql, 'run-1', 'lease-a', 'a.example', 1)).toBe(false); // closed: counts nothing
    expect(closeJobPass(sql, { runId: 'run-1', owner: 'lease-a', outcome: 'failed', at: T2 }, stamp)).toBe(0);

    const [ended, ...more] = announced();
    expect(more).toEqual([]);
    expect(ended).toMatchObject({ type: JOB_PASS_ENDED, entity_id: 'pass-1', pii_class: 'none', version: 'v-7' });
    expect(ended!.payload).toMatchObject({
      passId: 'pass-1', runId: 'run-1', module: 'media', job: 'encode', instance: 'ep-1', definitionVersion: 3,
      app: 'media', version: 'v-7', runtime: 'node24-ffmpeg', instanceType: 'standard-2',
      startedAt: T0, endedAt: T2, durationMs: 150_000, outcome: 'committed',
    });
    const egress = ended!.payload.egress;
    expect(egress.slice(0, 2)).toEqual([
      { host: 'a.example', requests: 2, bytes: 150 },
      { host: JOB_PASS_EGRESS_OTHER_HOST, requests: 2, bytes: 15 },
    ]);
    expect(egress).toHaveLength(JOB_PASS_EGRESS_MAX_HOSTS + 1);
  });

  it('closes a vanished pass as lost at its last stamp in the claim that took its run, announced once', () => {
    const { db, sql, announced } = ledger();
    open(db, 'lease-a');
    db.prepare(JOB_PASS_STAMP_SQL).run(T1, 'run-1', 'lease-a');
    db.exec(`UPDATE _substrat_job_runs SET lease_owner = 'lease-b' WHERE id = 'run-1'`);
    expect(loseVanishedJobPasses(sql, 'run-1', 'lease-b', stamp)).toBe(1);
    expect(loseVanishedJobPasses(sql, 'run-1', 'lease-b', stamp)).toBe(0);
    expect(list(db)).toEqual([expect.objectContaining({ endedAt: T1, outcome: 'lost', durationMs: 60_000 })]);
    expect(announced().map((e) => [e.payload.outcome, e.payload.endedAt, e.payload.egress])).toEqual([['lost', T1, []]]);
  });

  it.each([
    ['a takeover claimed its run', `UPDATE _substrat_job_runs SET lease_owner = 'lease-b' WHERE id = 'run-1'`],
    ['an erasure settled its run under it', `UPDATE _substrat_job_runs SET status = 'failed' WHERE id = 'run-1'`],
  ])('counts no egress on a pass read as lost once %s, though its record is still open', (_, settle) => {
    const { db, sql } = ledger();
    open(db, 'lease-a');
    db.exec(settle);
    expect(recordJobPassEgress(sql, 'run-1', 'lease-a', 'a.example', 5)).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM _substrat_job_pass_egress').get()).toEqual({ n: 0 });
  });

  it('closes the pass of a run an erasure settled as lost at its last stamp, announced once, and leaves a held pass open', () => {
    const { db, sql, announced } = ledger();
    open(db, 'lease-a');
    db.prepare(JOB_PASS_STAMP_SQL).run(T1, 'run-1', 'lease-a');
    db.exec(`INSERT INTO _substrat_job_runs (id, module_id, job, instance, payload, status, started_at, updated_at, lease_owner, lease_began_at)
             VALUES ('run-2', 'media', 'encode', 'ep-2', '{}', 'running', '${T0}', '${T0}', 'lease-c', '${T0}')`);
    db.prepare(JOB_PASS_OPEN_SQL).run('pass-2', 'node24', 'lite', T0, T0, 'run-2', 'lease-c');
    db.exec(`UPDATE _substrat_job_runs SET status = 'failed' WHERE id = 'run-1'`); // what redactSubjectJobRuns writes

    expect(loseSettledJobPasses(sql, stamp)).toBe(1);
    expect(loseSettledJobPasses(sql, stamp)).toBe(0);
    expect(list(db).map((p) => [p.id, p.outcome, p.endedAt])).toEqual([['pass-1', 'lost', T1], ['pass-2', null, null]]);
    expect(announced().map((e) => [e.payload.passId, e.payload.outcome, e.payload.endedAt])).toEqual([['pass-1', 'lost', T1]]);
  });

  it("closes a copy's carried open pass as lost, announcing nothing, so no later erasure there announces it", () => {
    const { db, sql, announced } = ledger();
    db.exec(`CREATE TABLE _substrat_platform_requests (id TEXT PRIMARY KEY, kind TEXT, status TEXT, last_error TEXT, last_failure TEXT, settled_at TEXT, payload TEXT);
             CREATE TABLE _substrat_deliveries (id TEXT PRIMARY KEY, next_attempt_at TEXT, error TEXT, delivered_at TEXT);
             CREATE TABLE _substrat_copy_origin (id INTEGER PRIMARY KEY, source_scope_id TEXT, events_through TEXT, copied_at TEXT, is_copy INTEGER)`);
    open(db, 'lease-a');
    db.prepare(JOB_PASS_STAMP_SQL).run(T1, 'run-1', 'lease-a');
    settleCopiedWork(
      { all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[], run: (q, ...p) => void db.prepare(q).run(...p) },
      'scope-copy',
      'scope-source',
      T2,
    );
    expect(list(db)).toEqual([expect.objectContaining({ endedAt: T1, outcome: 'lost' })]);
    expect(loseSettledJobPasses(sql, stamp)).toBe(0);
    expect(announced()).toEqual([]);
  });

  it('with no stamp (the switch off), a close writes its record and announces nothing', () => {
    const { db, sql, announced } = ledger();
    open(db, 'lease-a');
    expect(closeJobPass(sql, { runId: 'run-1', owner: 'lease-a', outcome: 'failed', at: T2 }, null)).toBe(1);
    expect(list(db)[0]).toMatchObject({ outcome: 'failed' });
    expect(announced()).toEqual([]);
  });
});
