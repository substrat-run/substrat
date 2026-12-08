/**
 * D-85, K-70: a container pass's way from the scope to the usage ledger.
 *
 * A pass record (`_substrat_job_passes`) closes in the transaction of the run write that ends the
 * pass, and is announced there by one kernel-authored outbox event, `job.pass-ended`, which the
 * scope's sealed outbox stream carries to the lake. The scope keeps a bounded recent window; the
 * lake keeps the history a bill is read from. The event carries the pass's egress per host, which
 * the pass box reported into `_substrat_job_pass_egress` while the record was open.
 *
 * Every helper here takes a synchronous `JobPassSql` so both adapters run it inside the
 * transaction they already hold: better-sqlite3's on the pure host, `transactionSync` in the
 * Durable Object. A `stamp` of null closes the record and announces nothing — what an adapter
 * passes while its `PASS_RECORDS_BINDING` is off.
 */
import {
  JOB_PASS_EGRESS_MAX_HOSTS,
  JOB_PASS_ENDED,
  JOB_PASS_ENTITY_TYPE,
  domainEvent,
  eventId,
  jobPassEndedPayload,
  type JobPassEndedOutcome,
} from '@substrat-run/contracts';
import type { OutcomeEventStamp } from './email-intent.js';
import {
  JOB_PASS_CLOSE_SQL,
  JOB_PASS_EGRESS_OF_SQL,
  JOB_PASS_EGRESS_SQL,
  JOB_PASS_ENDED_ROW_SQL,
  JOB_PASS_LOSE_SQL,
  JOB_PASS_OPEN_OF_SQL,
  JOB_PASS_SETTLED_SQL,
  JOB_PASS_VANISHED_SQL,
} from './job-run.js';
import { KERNEL_ACTOR, kernelOutboxInsertSql } from './kernel-outbox.js';

type Param = string | number | null;

/** The synchronous statements a job store's transaction runs: rows read, rows changed. */
export interface JobPassSql {
  all(sql: string, params: readonly Param[]): Record<string, unknown>[];
  run(sql: string, params: readonly Param[]): number;
}

/** What a `job.pass-ended` event is stamped with: the outcome stamp, plus the app the deployment serves. */
export interface JobPassEndedStamp extends OutcomeEventStamp {
  /** The app's slug as its deployment names itself; null where the host does not know it. */
  app: string | null;
}

interface EndedRow {
  id: string;
  run_id: string;
  module_id: string;
  job: string;
  runtime: string;
  instance_type: string;
  started_at: string;
  ended_at: string;
  outcome: JobPassEndedOutcome;
  instance: string | null;
  definition_version: number | null;
}

/**
 * The outbox write announcing one closed pass record, or null when it is not closed (or not there).
 * Called in the transaction that closed it, after the close.
 */
export function jobPassEndedOutbox(
  db: JobPassSql,
  passId: string,
  stamp: JobPassEndedStamp,
): { sql: string; params: (string | number | null)[] } | null {
  const row = db.all(JOB_PASS_ENDED_ROW_SQL, [passId])[0] as EndedRow | undefined;
  if (!row) return null;
  const egress = db
    .all(JOB_PASS_EGRESS_OF_SQL, [passId, JOB_PASS_EGRESS_MAX_HOSTS + 1])
    .map((e) => ({ host: String(e.host), requests: Number(e.requests), bytes: Number(e.bytes) }));
  const started = Date.parse(row.started_at);
  const ended = Date.parse(row.ended_at);
  const payload = jobPassEndedPayload.parse({
    passId: row.id,
    runId: row.run_id,
    module: row.module_id,
    job: row.job,
    instance: row.instance,
    definitionVersion: row.definition_version,
    app: stamp.app,
    version: stamp.version,
    runtime: row.runtime,
    instanceType: row.instance_type,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    durationMs: Number.isFinite(started) && Number.isFinite(ended) ? Math.max(0, ended - started) : 0,
    outcome: row.outcome,
    egress,
  });
  const event = domainEvent.parse({
    id: eventId.parse(stamp.mintEventId(Date.parse(stamp.now))),
    type: JOB_PASS_ENDED,
    schemaVersion: 1,
    occurredAt: row.ended_at,
    tenantId: stamp.tenantId,
    scopeId: stamp.scopeId,
    actor: KERNEL_ACTOR,
    entity: { entityType: JOB_PASS_ENTITY_TYPE, entityId: row.id },
    piiClass: 'none',
    payload,
  });
  return kernelOutboxInsertSql(event, stamp.version);
}

function announce(db: JobPassSql, passId: string, stamp: JobPassEndedStamp): void {
  const write = jobPassEndedOutbox(db, passId, stamp);
  if (write) db.run(write.sql, write.params);
}

/**
 * Close `owner`'s open pass record on a run with its outcome (`JOB_PASS_CLOSE_SQL`) and, with a
 * stamp, announce it. Run after a `JOB_RUN_PATCH_SQL` that applied, in its transaction. Returns the
 * number of records closed (0 or 1: a lease opens at most one).
 */
export function closeJobPass(
  db: JobPassSql,
  close: { runId: string; owner: string; outcome: 'committed' | 'failed'; at: string },
  stamp: JobPassEndedStamp | null,
): number {
  const open = stamp ? db.all(JOB_PASS_OPEN_OF_SQL, [close.runId, close.owner]) : [];
  const closed = db.run(JOB_PASS_CLOSE_SQL, [close.at, close.at, close.outcome, close.runId, close.owner]);
  if (stamp) for (const r of open) announce(db, String(r.id), stamp);
  return closed;
}

/**
 * Close, as `lost` at their last stamp, the open pass records of a run that `owner` has just
 * claimed under a new lease: passes whose container vanished (`JOB_PASS_VANISHED_SQL`,
 * `JOB_PASS_LOSE_SQL`), each announced. Run after the claim's write, in its transaction, and only
 * while the switch is on. Returns the number closed.
 */
export function loseVanishedJobPasses(db: JobPassSql, runId: string, owner: string, stamp: JobPassEndedStamp): number {
  let lost = 0;
  for (const r of db.all(JOB_PASS_VANISHED_SQL, [runId, owner])) {
    const id = String(r.id);
    if (db.run(JOB_PASS_LOSE_SQL, [id]) === 0) continue;
    lost++;
    announce(db, id, stamp);
  }
  return lost;
}

/**
 * Close, as `lost` at their last stamp, every open pass record whose run no longer holds its lease
 * (`JOB_PASS_SETTLED_SQL`), and with a stamp announce each. Run in the transaction of the write that
 * settled the runs, after it:
 *
 * - **A subject erasure** settles a running run its person reached (`redactSubjectJobRuns`), so the
 *   pass working on it ends there. It is announced like a takeover's loss: the pass ran in this scope,
 *   and nothing else will say it ended.
 * - **A copy's load** settles every copied running run (`settleCopiedWork`). Each open record it
 *   carried is the SOURCE's pass, which the source closes and announces itself, so the copy closes it
 *   with no stamp: an announcement from the copy would count that pass twice. The copy's events mark
 *   (`_substrat_copy_origin`) keeps the source's own `job.pass-ended` rows from shipping a second time
 *   for the same reason.
 *
 * Returns the number closed.
 */
export function loseSettledJobPasses(db: JobPassSql, stamp: JobPassEndedStamp | null): number {
  let lost = 0;
  for (const r of db.all(JOB_PASS_SETTLED_SQL, [])) {
    const id = String(r.id);
    if (db.run(JOB_PASS_LOSE_SQL, [id]) === 0) continue;
    lost++;
    if (stamp) announce(db, id, stamp);
  }
  return lost;
}

/** The longest host name a pass's egress keeps (RFC 1035's 253, with room); longer is cut. */
const HOST_MAX = 255;

/**
 * Add egress to `owner`'s open pass record on a run (`JOB_PASS_EGRESS_SQL`): `requests` (one by
 * default; zero for bytes of a request already counted, as the pass box records a body while it is
 * delivered) and `bytes`. The host is lower-cased and cut to a host name's length; counts are whole
 * and never negative. True = counted; false = no open record under that lease, or its run no longer
 * holds it.
 */
export function recordJobPassEgress(
  db: JobPassSql,
  runId: string,
  owner: string,
  host: string,
  bytes: number,
  requests = 1,
): boolean {
  const whole = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
  const name = host.trim().toLowerCase().slice(0, HOST_MAX) || '*';
  return db.run(JOB_PASS_EGRESS_SQL, [name, JOB_PASS_EGRESS_MAX_HOSTS, name, whole(requests), whole(bytes), runId, owner]) > 0;
}
