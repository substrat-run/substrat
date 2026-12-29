import { dataSubjectId, errorCodeOf, substratError, type DataSubjectId, type ModuleId, type SubstratError } from '@substrat-run/contracts';
import { backoffAt, resolveRetryPolicy, type ExecutorRetryPolicy } from './connector-transport.js';
import {
  PROCESS_APPROVAL_DENIED_NOTE,
  PROCESS_APPROVER_REFUSED,
  PROCESS_APPROVER_REFUSED_NOTE,
  PROCESS_COMPENSATING_STEP,
  PROCESS_COMPENSATIONS_STEP,
  PROCESS_COMPENSATION_FAILED_NOTE,
  PROCESS_UNDO_NOT_APPLIED_NOTE,
  PROCESS_ENTITY_CHANGED,
  PROCESS_ENTITY_CHANGED_NOTE,
  PROCESS_DEADLINE_NOTE,
  PROCESS_DEADLINE_PASSED,
  PROCESS_LEDGER_PREFIX,
  PROCESS_NEEDS_ACTION_NOTE,
  PROCESS_NOT_COMPENSATED_NOTE,
  PROCESS_STEP_ABANDONED,
  PROCESS_STEP_ABANDONED_NOTE,
  PROCESS_STEP_STARTED,
  PROCESS_UNFINISHED_NOTE,
  PROCESS_WAIT_RECHECK_MS,
  approvalOf,
  holdTermsOf,
  processApprovalStep,
  processCompensatedStep,
  processCompensationSkippedStep,
  processDueBy,
  type ProcessApproval,
  type ProcessPassHooks,
  type ProcessStepOptions,
} from './process.js';
import { assertRowLimit } from './retention.js';
import type { InvokeOptions, ScopeAttachments, ScopeStub } from './scope-host.js';
import { ulid } from './ulid.js';

/**
 * The fourth driver (#1577): long, resumable, coalesced work.
 *
 * Three drivers already move work off a request, and each is correct for what it
 * is. `registerExecutor` + `drainDue` retries ONE delivery, whole. A declared
 * schedule + `runDueSchedules` fires ONE operation inside a cadence window, which
 * must then finish. `runPlatformSweep` does a pass of per-unit maintenance and
 * reports it. None of them covers the shape this file names:
 *
 *   Walk 100 000 objects in an external system. It takes an hour. It must survive a
 *   worker eviction, a deploy and a transient upstream failure by CONTINUING WHERE IT
 *   STOPPED. Only one walk per source may run at a time, and asking for a second while
 *   one is in flight must join the first. When it ends the outcome has to be legible.
 *
 * ## The model, in four words: run, pass, step, cursor
 *
 * A **run** is the durable record — one `_substrat_job_runs` row, in the scope, with
 * its status, its resume cursor, a counter bag, its start/end and its last error. It
 * is what an operator reads afterwards, and it is the thing coalescing joins.
 *
 * A **pass** is one invocation of the job's handler. A pass does a BOUNDED chunk of
 * the walk and hands a cursor forward; the next pass resumes from it. That is the
 * whole of resume at the outer level, and it is why a 100 000-object walk is not a
 * single hour-long call anybody has to keep alive.
 *
 * A **step** is a named unit inside a pass. Its result is committed as it completes,
 * so a step that already succeeded is NOT re-run — not on a retry of the step after
 * it, and not after the process was killed mid-pass. That is resume at the inner
 * level, and it is what "no step before it repeated" means.
 *
 * A **cursor** is whatever the handler says the next pass should resume from — an id,
 * a page token, an offset. Opaque to the driver, stored as JSON, held to the payload
 * rule below because it has to survive the same trip.
 *
 * **The step ledger is per PASS, and that is deliberate.** When a pass commits, its
 * step rows are dropped: the next pass is new work, named by the new cursor, and a
 * ledger that accumulated across an hour-long walk would be the unbounded table this
 * design exists to avoid. The cursor carries progress BETWEEN passes; the ledger
 * carries it WITHIN one. A process run is the exception (§6 row 30): it never commits
 * part-way, and its ledger is the record of who acted in it. When it ends `done` it keeps the rows
 * that name a person (approvals, compensations), and its end writes its acts to the outbox as
 * `job.step-recorded`, a bounded number of them (`job-start.ts`).
 *
 * ## The determinism rule, and the half of it that is mechanical
 *
 * Step names must be a pure function of the payload and prior results. If a name
 * varies between passes — a timestamp in it, a random suffix — the memo never hits,
 * every resume replays work that already happened, and resume is a lie told in a
 * green test. That rule cannot be fully checked from here; what CAN be checked is
 * the sharpest way to break it, and is: two `step()` calls under ONE name in ONE
 * pass are refused (`JOB_STEP_REUSED`), because the second would read the first's
 * memo and silently skip its own work.
 *
 * ## Coalescing is the DRIVER's, never a unique index
 *
 * One run in flight per `(module, job, instance)`. `startJobRun` looks for a live row
 * and RETURNS it rather than inserting a second. It is not a `UNIQUE` constraint, and
 * that is the point: a run whose process was killed is still `running`, and it must be
 * restartable — a uniqueness constraint would be "one row ever", which would refuse
 * the re-import that has to happen next year as loudly as it refuses the duplicate.
 * `_substrat_sweep_runs` is a RECEIPT and carries such a constraint; a cursor is not a
 * receipt, and the two must not be re-merged (#1571, #1572).
 *
 * ## One pass per run at a time — a lease (#2034)
 *
 * Coalescing stops duplicate RUNS. What stops two drives overlapping on one scope from
 * running the same run's handler together is the CLAIM: before a pass is invoked, one
 * compare-and-set (`JOB_RUN_CLAIM_SQL`) checks that the run is still `running` and due
 * and, in the same statement, writes a lease — a `lease_owner` minted for that one pass,
 * and `next_attempt_at` pushed out to the lease's expiry. Both adapters serialize a
 * scope's writes (the DO's input gate, the pure host's turn queue), so exactly one
 * claim can win; the loser's statement finds the run no longer due and changes nothing.
 * The lease's expiry IS `next_attempt_at`, deliberately: a leased run is simply not
 * due, so the due read, its index and its `JOB_RUN_DUE_AT` order need nothing new.
 *
 * **One clock: the store's** (#2042 r4). Every lease time — the claim's due test and
 * expiry, the BEGIN test, each renewal — is computed by the STORE as its statement runs
 * (the DO's clock, the pure host's injected one), never by the drive. The drive only
 * measures how long it has itself been waiting, on its own monotonic clock, from just
 * before it sent the claim: the time left on its lease is `leaseMs` minus that, which
 * counts the whole round trip and so can only err short. A skew between the drive's
 * clock and the store's cannot move a lease either way.
 *
 * ## The commitment point: BEGIN
 *
 * A claim does not yet run anything. The drive first checks its lease still has more
 * than `JOB_LEASE_ENTRY_MARGIN` of it left, then BEGINS the pass with a second
 * compare-and-set (`JOB_RUN_BEGIN_SQL`): it holds only while the claim still owns the
 * lease with more than the margin left by the store's clock, and it stamps
 * `lease_began_at`. **The drive invokes the handler if and only if BEGIN wrote — and it
 * does not second-guess BEGIN's reply.** BEGIN is the commitment: from that write on,
 * the pass counts as having begun, whether or not its handler gets far.
 *
 * Why no check after BEGIN, and why no further write could replace one: whatever the
 * drive does after an acknowledged write, the acknowledgement can arrive late. A check
 * on BEGIN's reply that declined to invoke would leave a durable stamp for a pass that
 * never ran — and a takeover would charge it, failing a `maxAttempts: 1` run with no
 * invocation at all. Recording "the handler really started" in another write only moves
 * the same race onto THAT write's reply. Some last write has to be the point the drive
 * acts on unconditionally; it is BEGIN.
 *
 * **What that leaves, by construction, is at-least-once:** if BEGIN's reply takes longer
 * than the lease it left — more than the margin, a quarter of the lease, minutes at the
 * default — the lease can expire before the handler starts, another drive can take the
 * run over, and both run until the stale pass reaches a step boundary or its outcome,
 * where it learns and stops. The same holds for a pass that spends longer than the lease
 * between two steps. Like a step body (see `JobPassContext.step`), that stretch is
 * at-least-once, and the job's `leaseMs` is what keeps it from happening.
 *
 * Everything the pass writes after BEGIN — a step's ledger row, the outcome patch, the
 * commit — is conditional on still holding the lease, so a holder that lost it changes
 * nothing. Each step boundary RENEWS the lease (by the store's clock), so a pass longer
 * than one lease is not taken over while it is still making progress.
 *
 * **A lease that expires without a patch is recovered.** The run is due again at the
 * expiry, and the next claim takes it over. A takeover charges an attempt if and only if
 * the lease had BEGUN (`lease_began_at`): that pass started and never reported — a crash
 * between BEGIN and the handler included, which nothing can tell from a crash inside it —
 * so `attempts` stays honest and a pass that keeps dying exhausts the job's policy and
 * ends `failed` rather than looping forever. A claim that never began ran nothing, and
 * costs nothing. The expiry has to outlast the longest stretch a pass spends between two
 * steps, which is the job's own number: `registerJob`'s `leaseMs`, default `JOB_LEASE_MS`.
 *
 * ## Admission misses
 *
 * A claim that does not BEGIN — its reply came back with too little of the lease left, or
 * BEGIN refused — is an ADMISSION MISS. No handler ran, so no attempt is charged; but the
 * run counts CONSECUTIVE misses (`admission_misses`, cleared only by BEGIN), and ONE
 * conditional store transaction (`JOB_RUN_MISS_SQL`) releases the lease, adds the miss to
 * the count it finds, and sets the run's backoff (`admissionBackoffMs`) or, at
 * `JOB_ADMISSION_MISS_MAX`, fails it with `JOB_LEASE_TOO_SHORT_NOTE`. The drive reports
 * and logs a warning naming the job, its `leaseMs` and the delay it saw. No outcome patch
 * ever writes the count, so no write built from an older snapshot can overwrite it.
 *
 * ## What this is NOT
 *
 * Not a workflow engine: no branching, no fan-out, no BPMN, no timers between steps.
 * A linear, resumable, coalesced sequence of steps with a cursor — the smallest thing
 * that makes an hour-long import survivable. A use case that needs branching is a
 * different issue and probably a different answer.
 */

/**
 * The run table and its step ledger, as both adapters build them.
 *
 * Shared rather than spelled twice for the reason `IDEMPOTENCY_DDL` and
 * `SCHEDULE_STATE_DDL` are: `lint:spine-ddl` compares what each adapter's
 * `KERNEL_DDL` executes, and one definition is what keeps the self-hosted store
 * and the hosted store the same shape rather than merely the same intention.
 * Spine — kernel-written, `_substrat_*`, never a module migration.
 */
export const JOB_RUN_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_job_runs (
    id TEXT PRIMARY KEY,
    -- The coalescing key: one LIVE run per (module_id, job, instance). Not a UNIQUE
    -- index, deliberately -- see this file's header. instance names WHAT is being
    -- walked (a source id, a mapping version); a job with one walk per scope uses
    -- the 'default' the input schema fills in.
    module_id TEXT NOT NULL,
    job TEXT NOT NULL,
    instance TEXT NOT NULL,
    -- What start() was handed, as JSON. Held to the queue-safety rule
    -- (assertQueueSafe): ids and configuration, never bytes, class instances or
    -- functions, because this value has to survive a queue message unchanged.
    payload TEXT NOT NULL,
    -- Declared subject for erasing external output without guessing from its text.
    subject_id TEXT,
    -- 'running' | 'done' | 'failed'. A killed run stays 'running' and is picked up
    -- again by the next drive -- which is exactly what makes it restartable.
    status TEXT NOT NULL,
    -- What the last COMMITTED pass handed forward, as JSON. NULL = no pass has
    -- committed yet, which is a fact ('start from the beginning'), not missing data.
    cursor TEXT,
    -- The run's counter bag (JSON object of numbers), merged on each commit. An
    -- uncommitted pass's counts are discarded with the rest of the pass.
    counters TEXT NOT NULL DEFAULT '{}',
    -- CONSECUTIVE failed passes. Reset to 0 whenever a pass commits, so this reads
    -- as "how stuck is it now", not "how much work has it done".
    attempts INTEGER NOT NULL DEFAULT 0,
    -- The error the last failed pass left. Retained after the run goes 'failed' --
    -- the record is the evidence, so it must still say why.
    last_error TEXT,
    started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    -- When the next pass may run, on the executor's own backoff curve. NULL = now
    -- (or terminal), which is why the due read tests IS NULL as well as <= now. While
    -- a pass holds the run (lease_owner set) it is the lease's expiry (#2034).
    next_attempt_at TEXT,
    -- When the run reached 'done' or 'failed'. NULL while it is still running.
    ended_at TEXT,
    -- #2034: the pass holding the run, minted per claim; NULL = nobody. Every write a
    -- pass makes is conditional on it, and the pass's outcome clears it.
    lease_owner TEXT,
    -- #2034 (#2042 r2, r4): when the holder BEGAN its pass (JOB_RUN_BEGIN_SQL), the point
    -- after which its handler runs; NULL = it has not, and a claim that never began is
    -- taken over without costing an attempt.
    lease_began_at TEXT,
    -- #2042 r3: CONSECUTIVE claims that did not begin their pass (their answer came back
    -- with too little of the lease left). NULL = none; cleared by BEGIN, written only by
    -- JOB_RUN_MISS_SQL. Not attempts: no handler ran. At JOB_ADMISSION_MISS_MAX the run
    -- fails, its lease too short for where it runs.
    admission_misses INTEGER,
    -- #3823: when a pass of this run first had to wait for a slot of its job: it is then in that job's queue
    -- (JOB_RUN_AHEAD_SQL), parked an hour at a time (JOB_RUN_PARK_MS). Cleared when a pass is admitted.
    -- NULL = not waiting. Not an attempt.
    queued_at TEXT,
    -- D-85: the definition version of the declared job this run started under. NULL = a run of a
    -- job no module declares (host code, the kernel's own), or one started before the column.
    definition_version INTEGER,
    -- Track C process v0 (process.ts): the principal who started a process run; NULL = not a
    -- process (a job's pass acts as system:<module>, as before).
    started_by TEXT,
    -- process.ts: the entity a process holds and until when. All three NULL = it holds nothing.
    -- Read only while status = 'running', so a run that ended holds nothing whatever they say.
    hold_entity_type TEXT,
    hold_entity_id TEXT,
    hold_until TEXT,
    -- process.ts: what a hold covers beyond its first entity, as JSON {also: [EntityRef], admits:
    -- [operation]}: the declaration's holds and the writes its lifecycle admits while it waits.
    -- NULL = the first entity only, admitting nothing.
    hold_terms TEXT,
    -- §6 row 30: the W3C trace id of the call that started the run (ctx.jobs.start). Stamped on the
    -- events the run's end writes (job.run-ended, job.step-recorded), so a trace read follows the
    -- call into the steps it set off. NULL = started outside a call, or before the column.
    trace_id TEXT,
    -- K-77 as amended 2026-12-11: the delegation a process started by a peer call carrying the person
    -- runs under, as JSON {actor, scope, via}; every step's starter door re-applies it. NULL = the
    -- starter started it directly, or not a process.
    started_under TEXT
  );
  -- The drive's read: WHERE status = 'running' AND (next_attempt_at IS NULL OR <= ?)
  -- ORDER BY id. Leading with status makes the live runs a seekable range over a
  -- table that RETAINS every finished run, so the cost tracks how much is in flight
  -- rather than how much the scope has ever imported.
  CREATE INDEX IF NOT EXISTS _substrat_job_runs_due ON _substrat_job_runs (status, next_attempt_at, id);
  -- #1834: the drive's ORDER -- by when each run became due (JOB_RUN_DUE_AT), then id -- so a run
  -- that waited (a deferral, a backoff) queues behind work that was due before it, instead of
  -- heading every drive by its age. The expression is spelled exactly as the query spells it.
  CREATE INDEX IF NOT EXISTS _substrat_job_runs_due_at ON _substrat_job_runs (status, COALESCE(next_attempt_at, started_at), id);
  -- Coalescing's read, and the operator read's filter.
  CREATE INDEX IF NOT EXISTS _substrat_job_runs_key ON _substrat_job_runs (module_id, job, instance, id);
  -- The step ledger of the pass currently in flight. Rows are written as each step
  -- COMPLETES and dropped when the pass COMMITS, so this holds one pass's worth of
  -- steps and never grows with the length of the walk.
  --
  -- A FAILED run keeps its last pass's rows, deliberately: they are the difference
  -- between "it got nowhere" and "it got three quarters of the way and then the
  -- provider went down", which the run row's single last_error cannot say. Still
  -- bounded -- one pass's worth per failed run -- because a restart is a NEW run
  -- with a new id and therefore its own ledger. A process run that ends done keeps the rows that
  -- name a person, approvals and compensations (§6 row 30), and the outbox carries its acts out.
  CREATE TABLE IF NOT EXISTS _substrat_job_steps (
    run_id TEXT NOT NULL,
    step TEXT NOT NULL,
    -- The step's return value as JSON. NOT NULL is what MEANS completed: a step that
    -- threw leaves the row with a NULL result and a raised attempts count, so the
    -- next pass runs it again rather than reading a success that never happened. A
    -- step returning nothing stores the JSON text 'null', which is not SQL NULL.
    result TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (run_id, step)
  );
  -- D-85: the pass record, one row per container pass (rfc/container-passes.md §3.9). Opened under the
  -- pass's lease before its container starts (JOB_PASS_OPEN_SQL), stamped at every renewal
  -- (JOB_PASS_STAMP_SQL) and closed with the pass's outcome (JOB_PASS_CLOSE_SQL), each in the
  -- transaction of the run write it rides on. Written only while the scope's PASS_RECORDS_BINDING is
  -- on. A row left open by a pass that vanished reads as 'lost' at its last stamp once its run no
  -- longer holds its lease (JOB_PASS_LIST_SQL). Ids and declarations only, never a payload: it carries
  -- nothing a subject erasure would have to find.
  CREATE TABLE IF NOT EXISTS _substrat_job_passes (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    module_id TEXT NOT NULL,
    job TEXT NOT NULL,
    -- The lease the pass ran under: every write after the open is conditional on it.
    lease_owner TEXT NOT NULL,
    -- The placement the pass ran in: a curated runtime and a Cloudflare instance type.
    runtime TEXT NOT NULL,
    instance_type TEXT NOT NULL,
    started_at TEXT NOT NULL,
    -- The last moment the pass was known to run: its open, then each renewal, then its end.
    stamped_at TEXT NOT NULL,
    -- NULL while the pass is open.
    ended_at TEXT,
    -- 'committed' | 'failed' | 'lost'; NULL while open. 'lost' is stored by the claim that takes a
    -- vanished pass's run over (JOB_PASS_LOSE_SQL); a record a run's other ends left open is read as it.
    outcome TEXT
  );
  CREATE INDEX IF NOT EXISTS _substrat_job_passes_run ON _substrat_job_passes (run_id, lease_owner);
  -- D-85: a pass's egress, one row per host it read from through the one exit (rfc/container-passes.md
  -- §3.9), reported by the pass box while the pass's record is open (JOB_PASS_EGRESS_SQL). At most
  -- JOB_PASS_EGRESS_MAX_HOSTS hosts per pass; reads of any further host add to the row under '*'.
  -- Carried on the pass's job.pass-ended event. Public host names and counts only.
  CREATE TABLE IF NOT EXISTS _substrat_job_pass_egress (
    pass_id TEXT NOT NULL,
    host TEXT NOT NULL,
    requests INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    PRIMARY KEY (pass_id, host)
  );
`;

/**
 * The write every pass outcome lands through, on both adapters — a compare-and-set on
 * `status = 'running'` (#1632) and on the pass's lease (#2034), which it releases.
 *
 * A pass runs for as long as its handler takes, outside any lock, so a subject erasure
 * can settle the run `failed` and tombstone its payload, cursor and step memos while the
 * pass is still working. Patching by `id` alone let that stale pass write its cursor —
 * which may carry the person — and `running` straight back over the redaction. Nothing
 * legitimate is refused: `runJobPass` only ever drives a run it read as `running`, and
 * nothing else in the kernel moves a run out of that state except the pass itself and
 * the erasure. Same shape, same reason, as `settlePlatformRequest`'s CAS on `pending`.
 *
 * The lease half: a pass whose lease another drive took over after it expired is no
 * longer the run's, and its outcome — written over the new holder's work — is refused.
 * `IS ?`, not `= ?`, so a caller passing NULL (a coordinator from before leases) still
 * patches the unleased rows it drives.
 *
 * It never writes `admission_misses` (#2042 r4): only BEGIN clears it and only
 * `JOB_RUN_MISS_SQL` adds to it.
 *
 * Params: status, cursor, counters, attempts, last_error, updated_at, next_attempt_at,
 * ended_at, id, lease_owner.
 */
export const JOB_RUN_PATCH_SQL = `UPDATE _substrat_job_runs
     SET status = ?, cursor = ?, counters = ?, attempts = ?, last_error = ?,
         updated_at = ?, next_attempt_at = ?, ended_at = ?,
         lease_owner = NULL, lease_began_at = NULL
   WHERE id = ? AND status = 'running' AND lease_owner IS ?`;

/**
 * #2034: the claim — the ONE statement that decides which drive runs a due run's pass.
 *
 * Succeeds (one row changed) only where the run is still `running` and due, so of two
 * drives that both picked it, one wins and the other changes nothing. The winner's
 * lease is written in the same statement: `lease_owner`, and `next_attempt_at` pushed
 * out to the lease's expiry, which is what takes the run out of the due read. Both the
 * due test and the expiry are the STORE's time as it runs (#2042 r4): the adapter binds
 * its own clock's now, never the drive's.
 *
 * A run due while it still carries a BEGUN lease (`lease_began_at`) is a pass that
 * started and never reported, and taking it over counts that pass as failed: `attempts`
 * + 1 and the note as `last_error`. A lease whose claim never began ran nothing and is
 * taken over for free. SQLite evaluates every `SET` against the row as it was, so the
 * `CASE`s read the previous lease.
 *
 * Returns the claimed row, as the claim left it (`RETURNING *`); no row = the claim lost.
 *
 * Params: lease_owner, next_attempt_at (store now + leaseMs), updated_at (store now),
 * last_error (the takeover note), id, store now.
 */
export const JOB_RUN_CLAIM_SQL = `UPDATE _substrat_job_runs
     SET lease_owner = ?, next_attempt_at = ?, updated_at = ?, lease_began_at = NULL,
         attempts = attempts + CASE WHEN lease_began_at IS NULL THEN 0 ELSE 1 END,
         last_error = CASE WHEN lease_began_at IS NULL THEN last_error ELSE ? END
   WHERE id = ? AND status = 'running' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
   RETURNING *`;

/**
 * #2034 (#2042 r4): BEGIN a claimed pass — the commitment point (see the file header). A
 * compare-and-set in the store's clock: it stamps `lease_began_at` and clears
 * `admission_misses` only while `lease_owner` is still this claim's and the lease runs
 * past the store's now plus the margin. The drive invokes the handler if and only if this
 * wrote, and does not second-guess its reply.
 *
 * Params: lease_began_at (store now), id, lease_owner, store now + margin.
 */
export const JOB_RUN_BEGIN_SQL = `UPDATE _substrat_job_runs SET lease_began_at = ?, admission_misses = NULL
   WHERE id = ? AND status = 'running' AND lease_owner IS ? AND next_attempt_at > ?`;

/**
 * #2042 r3, r4: an ADMISSION MISS, first statement — release a claim that did not begin and add
 * one to the count it finds (`COALESCE(admission_misses, 0) + 1`), never writing a count read
 * earlier. Only while `owner` still holds the run and has not begun. Returns the new count.
 * Both adapters run it and `JOB_RUN_MISS_SETTLE_SQL` in ONE transaction.
 *
 * Params: updated_at (store now), id, lease_owner.
 */
export const JOB_RUN_MISS_SQL = `UPDATE _substrat_job_runs
     SET admission_misses = COALESCE(admission_misses, 0) + 1, updated_at = ?,
         lease_owner = NULL, lease_began_at = NULL
   WHERE id = ? AND status = 'running' AND lease_owner IS ? AND lease_began_at IS NULL
   RETURNING admission_misses`;

/**
 * #2042 r3, r4: an ADMISSION MISS, second statement, in the same transaction — the backoff or the
 * failure that the NEW count calls for (`admissionMissOutcome`). Conditional on that count still
 * being on the row, unleased.
 *
 * Params: status, next_attempt_at, ended_at, last_error (NULL keeps it), id, admission_misses.
 */
export const JOB_RUN_MISS_SETTLE_SQL = `UPDATE _substrat_job_runs
     SET status = ?, next_attempt_at = ?, ended_at = ?, last_error = COALESCE(?, last_error)
   WHERE id = ? AND status = 'running' AND lease_owner IS NULL AND admission_misses = ?`;

/**
 * #2042 r3: what a run's `misses`-th consecutive admission miss does to it, at the store's `now`:
 * a backoff (`admissionBackoffMs`), or at `JOB_ADMISSION_MISS_MAX` a failure carrying `note`.
 * The params of `JOB_RUN_MISS_SETTLE_SQL` before its id; shared so the adapters cannot differ.
 */
export function admissionMissOutcome(
  misses: number,
  now: string,
  note: string,
): { status: 'running' | 'failed'; nextAttemptAt: string | null; endedAt: string | null; lastError: string | null } {
  return misses >= JOB_ADMISSION_MISS_MAX
    ? { status: 'failed', nextAttemptAt: null, endedAt: now, lastError: `${JOB_LEASE_TOO_SHORT_NOTE}: ${note}` }
    : { status: 'running', nextAttemptAt: new Date(Date.parse(now) + admissionBackoffMs(misses)).toISOString(), endedAt: null, lastError: null };
}

/**
 * #2034: renew a pass's lease at a step boundary — only while the pass still holds it, to the
 * store's now plus the lease (#2042 r4: the store's clock, as everywhere a lease is timed).
 * One row changed = still held, and the lease now runs to the new expiry; none = the
 * pass lost the run (taken over, or settled by an erasure) and must stop.
 *
 * Params: next_attempt_at (the new expiry), id, lease_owner.
 */
export const JOB_RUN_RENEW_SQL = `UPDATE _substrat_job_runs SET next_attempt_at = ?
   WHERE id = ? AND status = 'running' AND lease_owner IS ?`;

/**
 * #3823: how many of one job's runs, other than `id`, hold a BEGUN lease that runs past the store's
 * now: the passes of that job running at this moment, a detached container pass among them for as
 * long as it renews. A pass counts itself out and every other begun one in, so of two drives that
 * begin passes together, neither can miss the other: the second to count sees the first, whose BEGIN
 * came before either count. A pass whose container died stops counting when its lease ends, so a
 * slot is never held by nothing. Reads the due index's range of live runs, not the finished ones.
 *
 * Params: store now, module_id, job, id.
 */
export const JOB_RUN_LIVE_PASSES_SQL = `SELECT COUNT(*) AS n FROM _substrat_job_runs
   WHERE status = 'running' AND next_attempt_at > ? AND module_id = ? AND job = ? AND id <> ?
     AND lease_began_at IS NOT NULL`;

/**
 * #3823: how long a run whose pass waits for a slot is parked: its `next_attempt_at` is this far out. What
 * makes it due sooner is a pass of its job ending (`releaseFreeSlots`). What makes it due at the latest is
 * this hour, so a run is never left for good: code that does not know the queue (a rolled-back app), a job
 * a promote removed or took its container from, and a host with no launcher all meet it as any run that
 * comes due, and a placed job's queue is looked at once an hour per waiter however its slots were lost.
 */
export const JOB_RUN_PARK_MS = 3_600_000;

/** What a run asking for a slot is told. `ahead` counts the runs of its job that asked first and still wait their turn. */
export interface PassSlot {
  readonly admitted: boolean;
  readonly live: number;
  readonly ahead: number;
}

/** The reads and writes `takePassSlot` and `releaseFreeSlots` need, over either adapter's SQL. `run` answers the rows it wrote. */
export interface PassSlotSql {
  first<T>(sql: string, ...params: unknown[]): T | undefined;
  run(sql: string, ...params: unknown[]): number;
}

/**
 * #3823: the runs of a job asked before this one that have no pass yet and will take a slot ahead of it:
 * due and unclaimed, or waiting in the queue (`queued_at`). A run that has ended, one a claim holds, and
 * one in a retry's backoff are none of these. Every run of one job is placed, declared and switched on or off
 * alike, so no run is ahead that a later one could start without. Params: module_id, job, id, now.
 */
export const JOB_RUN_AHEAD_SQL = `SELECT COUNT(*) AS n FROM _substrat_job_runs
   WHERE status = 'running' AND lease_owner IS NULL AND module_id = ? AND job = ? AND id < ?
     AND (queued_at IS NOT NULL OR next_attempt_at IS NULL OR next_attempt_at <= ?)`;

/**
 * #3823: a run's pass asks for a slot of its job: admitted when the passes running and the runs asked
 * before it, still to start, are fewer than `max`. Asked order is the run's id, which both adapters mint in
 * order. A refused run takes its place in the queue (`queued_at`, once), and an admitted one leaves it.
 */
export function takePassSlot(db: PassSlotSql, now: string, moduleId: string, job: string, runId: string, max: number): PassSlot {
  const live = db.first<{ n: number }>(JOB_RUN_LIVE_PASSES_SQL, now, moduleId, job, runId)?.n ?? 0;
  const ahead = live >= max ? 0 : (db.first<{ n: number }>(JOB_RUN_AHEAD_SQL, moduleId, job, runId, now)?.n ?? 0);
  const admitted = live < max && live + ahead < max;
  if (admitted) db.run('UPDATE _substrat_job_runs SET queued_at = NULL WHERE id = ? AND queued_at IS NOT NULL', runId);
  else db.run('UPDATE _substrat_job_runs SET queued_at = ? WHERE id = ? AND queued_at IS NULL', now, runId);
  return { admitted, live, ahead };
}

/** #3823: the runs of a job due now with no pass yet, asked before `id`. Params: module_id, job, now, id. */
export const JOB_RUN_DUE_BEFORE_SQL = `SELECT COUNT(*) AS n FROM _substrat_job_runs
   WHERE status = 'running' AND lease_owner IS NULL AND module_id = ? AND job = ?
     AND (next_attempt_at IS NULL OR next_attempt_at <= ?) AND id < ?`;

/**
 * #3823: the waiting run of a job, not yet due, asked next after `id`. Params: module_id, job, now, id.
 */
export const JOB_RUN_NEXT_PARKED_SQL = `SELECT id FROM _substrat_job_runs
   WHERE status = 'running' AND queued_at IS NOT NULL AND lease_owner IS NULL AND module_id = ? AND job = ?
     AND next_attempt_at > ? AND id > ?
   ORDER BY id LIMIT 1`;

/**
 * #3823: make due, oldest first, the waiting runs the job's free slots fit: a run is released while the
 * passes running and the runs asked before it that are due and still to start leave it a slot. Each
 * released run counts for the next, so two ends that meet cannot start more than the cap, and a cap a
 * promote lowered lets the passes running finish (no run is released until fewer than the new cap run).
 * Younger runs due before it take no slot ahead of it: a run's pass is admitted only behind every older
 * one (`takePassSlot`). Returns how many it made due.
 *
 * Due as of when the run was started, not now: the drive takes due runs in the order they became due
 * (`JOB_RUN_DUE_AT`), so a released run comes before every run asked after it.
 */
export function releaseFreeSlots(db: PassSlotSql, now: string, moduleId: string, job: string, max: number): number {
  const live = db.first<{ n: number }>(JOB_RUN_LIVE_PASSES_SQL, now, moduleId, job, '')?.n ?? 0;
  let released = 0;
  let after = '';
  for (let i = 0; i < max; i += 1) {
    const next = db.first<{ id: string }>(JOB_RUN_NEXT_PARKED_SQL, moduleId, job, now, after);
    if (!next) break;
    const older = db.first<{ n: number }>(JOB_RUN_DUE_BEFORE_SQL, moduleId, job, now, next.id)?.n ?? 0;
    if (live + older >= max) break;
    released += db.run('UPDATE _substrat_job_runs SET next_attempt_at = started_at WHERE id = ?', next.id);
    after = next.id;
  }
  return released;
}

/**
 * Record one step attempt — only while its run is still `running` (#1632) and the pass
 * still holds its lease (#2034). Both adapters run it after `JOB_RUN_RENEW_SQL`, in one
 * transaction, and only when the renewal held.
 *
 * The step half of `JOB_RUN_PATCH_SQL`'s CAS: a stale pass's step, finishing after an
 * erasure settled the run, would otherwise write a fresh result carrying the person
 * into the ledger the erasure just emptied. `INSERT … SELECT … WHERE` rather than
 * `VALUES` so the guard and the write are one statement; the `WHERE` also resolves
 * SQLite's parse ambiguity between a SELECT's trailing clause and `ON CONFLICT`.
 *
 * Params: run_id, step, result, attempts, last_error, recorded_at, run_id, lease_owner.
 */
export const JOB_STEP_RECORD_SQL = `INSERT INTO _substrat_job_steps (run_id, step, result, attempts, last_error, recorded_at)
     SELECT ?, ?, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM _substrat_job_runs WHERE id = ? AND status = 'running' AND lease_owner IS ?)
   ON CONFLICT (run_id, step) DO UPDATE SET result = excluded.result,
                                            attempts = excluded.attempts,
                                            last_error = excluded.last_error,
                                            recorded_at = excluded.recorded_at`;

// -- D-85: the pass record --------------------------------------------------------------------------

/**
 * D-85: the env binding a scope object reads its pass-record switch from, and its one value that
 * turns it on. The uploader binds it from the control plane's `VERTICAL_PASS_RECORDS`; the pure host
 * takes `SqliteScopeHostOptions.passRecords`. Off (the default), no pass record is written.
 */
export const PASS_RECORDS_BINDING = 'SUBSTRAT_PASS_RECORDS';
export const PASS_RECORDS_ON = 'on';

/**
 * D-85: open a container pass's record, under its lease, before its container starts. One row written
 * = the pass still holds its run; none = it lost it, and its container must not start.
 *
 * Params: id, runtime, instance_type, started_at, stamped_at (the store's now, both), run id, lease_owner.
 */
export const JOB_PASS_OPEN_SQL = `INSERT INTO _substrat_job_passes
     (id, run_id, module_id, job, lease_owner, runtime, instance_type, started_at, stamped_at)
   SELECT ?, id, module_id, job, lease_owner, ?, ?, ?, ?
     FROM _substrat_job_runs WHERE id = ? AND status = 'running' AND lease_owner = ?`;

/**
 * D-85: stamp an open pass record at a lease renewal. Both adapters run it after a
 * `JOB_RUN_RENEW_SQL` that held, in its transaction; with no open record it changes nothing.
 *
 * Params: stamped_at, run_id, lease_owner.
 */
export const JOB_PASS_STAMP_SQL = `UPDATE _substrat_job_passes SET stamped_at = ?
   WHERE run_id = ? AND lease_owner = ? AND ended_at IS NULL`;

/**
 * D-85: close an open pass record with its outcome. Both adapters run it after a
 * `JOB_RUN_PATCH_SQL` that applied, in its transaction: `committed` from a commit, `failed` from any
 * other patch. With no open record it changes nothing.
 *
 * Params: at (stamped_at), at (ended_at), outcome, run_id, lease_owner.
 */
export const JOB_PASS_CLOSE_SQL = `UPDATE _substrat_job_passes SET stamped_at = ?, ended_at = ?, outcome = ?
   WHERE run_id = ? AND lease_owner = ? AND ended_at IS NULL`;

/**
 * D-85: a page of pass records in id order (the order they opened), after `after`.
 *
 * A record still open whose run no longer holds its lease reads as `lost`, ended at its last stamp:
 * the pass vanished (a takeover claimed the run), or the run was settled under it (an erasure, a
 * scope copy). So the vanished pass is counted up to the last moment it was known to run, whatever
 * ended its run, and no write in any of those paths has to know about passes.
 *
 * Params: after (`''` = from the start), limit.
 */
export const JOB_PASS_LIST_SQL = `SELECT p.id, p.run_id, p.module_id, p.job, p.runtime, p.instance_type, p.started_at,
       p.stamped_at,
       CASE WHEN p.ended_at IS NOT NULL THEN p.ended_at
            WHEN r.status = 'running' AND r.lease_owner = p.lease_owner THEN NULL
            ELSE p.stamped_at END AS ended_at,
       CASE WHEN p.ended_at IS NOT NULL THEN p.outcome
            WHEN r.status = 'running' AND r.lease_owner = p.lease_owner THEN NULL
            ELSE 'lost' END AS outcome
     FROM _substrat_job_passes p LEFT JOIN _substrat_job_runs r ON r.id = p.run_id
    WHERE p.id > ? ORDER BY p.id LIMIT ?`;

/**
 * D-85: the open record of `owner`'s pass on a run, which a close is about to end. Read before
 * `JOB_PASS_CLOSE_SQL` in the same transaction, so the close's `job.pass-ended` names it.
 *
 * Params: run_id, lease_owner.
 */
export const JOB_PASS_OPEN_OF_SQL = `SELECT id FROM _substrat_job_passes WHERE run_id = ? AND lease_owner = ? AND ended_at IS NULL`;

/**
 * D-85: the open records of a run's passes under any lease but `owner`'s: passes whose container
 * vanished. Read by the claim that took the run over, in its transaction, after it wrote.
 *
 * Params: run_id, the claiming lease_owner.
 */
export const JOB_PASS_VANISHED_SQL = `SELECT id FROM _substrat_job_passes WHERE run_id = ? AND lease_owner <> ? AND ended_at IS NULL`;

/**
 * D-85: every open pass record whose run no longer holds its lease: a run an erasure or a scope copy
 * settled under the pass, a run gone, or a takeover no claim has closed for. The open records
 * `JOB_PASS_LIST_SQL` reads as `lost`. Read by an erasure after it settles runs, in its transaction,
 * and by a copy's load after it settles the copied ones.
 */
export const JOB_PASS_SETTLED_SQL = `SELECT p.id FROM _substrat_job_passes p LEFT JOIN _substrat_job_runs r ON r.id = p.run_id
    WHERE p.ended_at IS NULL AND COALESCE(r.status = 'running' AND r.lease_owner = p.lease_owner, 0) = 0
    ORDER BY p.id`;

/**
 * D-85: close a vanished pass's record as `lost`, at its last stamp: the last moment it was known to
 * run. The same answer `JOB_PASS_LIST_SQL` reads for it, written so the close can be announced.
 *
 * Params: id.
 */
export const JOB_PASS_LOSE_SQL = `UPDATE _substrat_job_passes SET ended_at = stamped_at, outcome = 'lost' WHERE id = ? AND ended_at IS NULL`;

/** D-85: a closed pass record with what its run adds, for its `job.pass-ended` event. Params: id. */
export const JOB_PASS_ENDED_ROW_SQL = `SELECT p.id, p.run_id, p.module_id, p.job, p.runtime, p.instance_type, p.started_at,
       p.ended_at, p.outcome, r.instance, r.definition_version
     FROM _substrat_job_passes p LEFT JOIN _substrat_job_runs r ON r.id = p.run_id
    WHERE p.id = ? AND p.ended_at IS NOT NULL`;

/** D-85: a pass's egress per host, the largest first. Params: pass_id, limit. */
export const JOB_PASS_EGRESS_OF_SQL = `SELECT host, requests, bytes FROM _substrat_job_pass_egress
    WHERE pass_id = ? ORDER BY bytes DESC, host LIMIT ?`;

/**
 * D-85: add requests (one, or none for bytes of a request already counted) and bytes to the egress of
 * `owner`'s OPEN pass on a run, under the host's
 * own row while the pass has fewer than `JOB_PASS_EGRESS_MAX_HOSTS` named hosts (or already has this
 * one), else under '*'. A pass whose record is closed, or never opened (the switch off), takes nothing,
 * and so does one whose run no longer holds its lease (a takeover, or an erasure that settled the run
 * under it): `JOB_PASS_LIST_SQL` already reads that pass as lost, so a late report must not add to it.
 *
 * Params: host, max hosts, host, requests, bytes, run_id, lease_owner.
 */
export const JOB_PASS_EGRESS_SQL = `INSERT INTO _substrat_job_pass_egress (pass_id, host, requests, bytes)
   SELECT p.id,
          CASE WHEN EXISTS (SELECT 1 FROM _substrat_job_pass_egress e WHERE e.pass_id = p.id AND e.host = ?)
                 OR (SELECT COUNT(*) FROM _substrat_job_pass_egress e WHERE e.pass_id = p.id AND e.host <> '*') < ?
               THEN ? ELSE '*' END,
          ?, ?
     FROM _substrat_job_passes p
     JOIN _substrat_job_runs r ON r.id = p.run_id AND r.status = 'running' AND r.lease_owner = p.lease_owner
    WHERE p.run_id = ? AND p.lease_owner = ? AND p.ended_at IS NULL
   ON CONFLICT (pass_id, host) DO UPDATE SET requests = requests + excluded.requests, bytes = bytes + excluded.bytes`;

/** How a pass ended. `lost` = it vanished, and is counted to its last stamp. */
export type JobPassEnd = 'committed' | 'failed' | 'lost';

/** One pass record, as `JOB_PASS_LIST_SQL` reads it. */
export interface JobPassRow {
  id: string;
  run_id: string;
  module_id: string;
  job: string;
  runtime: string;
  instance_type: string;
  started_at: string;
  stamped_at: string;
  ended_at: string | null;
  outcome: JobPassEnd | null;
}

/**
 * What a host opens a pass record with: the pass's lease and its placement. Its start is the store's
 * now as the statement runs, as every lease time is (#2042 r4).
 */
export interface JobPassOpen {
  id: string;
  runId: string;
  owner: string;
  runtime: string;
  instanceType: string;
}

/** A page of pass records: after a record id, up to a limit. */
export interface JobPassPage {
  /** The last id the previous page returned. Absent: from the first record. */
  after?: string;
  /** Default 50, at most 500. */
  limit?: number;
}

/** One container pass, as the operator and the usage read see it. */
export interface JobPass {
  id: string;
  runId: string;
  moduleId: ModuleId;
  job: string;
  runtime: string;
  instanceType: string;
  startedAt: string;
  /** The last moment the pass was known to run. */
  stampedAt: string;
  /** Null while the pass is open. */
  endedAt: string | null;
  /** Null while the pass is open. */
  outcome: JobPassEnd | null;
  /** From its start to its end, or to its last stamp while it is open. */
  durationMs: number;
}

/** A pass record row as the read returns it. */
export function jobPassOf(row: JobPassRow): JobPass {
  const until = row.ended_at ?? row.stamped_at;
  return {
    id: row.id,
    runId: row.run_id,
    moduleId: row.module_id as ModuleId,
    job: row.job,
    runtime: row.runtime,
    instanceType: row.instance_type,
    startedAt: row.started_at,
    stampedAt: row.stamped_at,
    endedAt: row.ended_at,
    outcome: row.outcome,
    durationMs: Math.max(0, Date.parse(until) - Date.parse(row.started_at)),
  };
}

/** The row budget of one pass-record read, normalised as `jobRunListLimit` is. */
export function jobPassPageArgs(page: JobPassPage): [string, number] {
  const asked = page.limit;
  const limit = typeof asked === 'number' && Number.isSafeInteger(asked) && asked > 0 ? Math.min(asked, 500) : 50;
  return [page.after ?? '', limit];
}

/** Where a run is. A killed run is `running` — that is what makes it resumable. */
export type JobRunStatus = 'running' | 'done' | 'failed';

/** The coalescing key: one LIVE run per triple. */
export interface JobRunKey {
  moduleId: ModuleId;
  /** The job's name, as `registerJob` declared it. */
  job: string;
  /** What is being walked — a source id, a mapping version. `'default'` when there is one. */
  instance: string;
}

/** The durable run record, as an operator reads it. */
export interface JobRun extends JobRunKey {
  id: string;
  status: JobRunStatus;
  /** What `startJobRun` was handed. */
  payload: unknown;
  /** Declared data subject; null on unclassified or legacy runs. */
  subject: DataSubjectId | null;
  /** What the last COMMITTED pass handed forward; null before the first commit. */
  cursor: unknown;
  counters: Record<string, number>;
  /** Consecutive failed passes; 0 after any commit. */
  attempts: number;
  lastError: string | null;
  startedAt: string;
  updatedAt: string;
  /** While `leaseOwner` is set, when that lease expires and the run is due again. */
  nextAttemptAt: string | null;
  endedAt: string | null;
  /** #2034: the pass holding the run right now, or null. Opaque; minted per claim. */
  leaseOwner: string | null;
  /**
   * #2042 r3: consecutive claims that did not begin their pass in time — 0 once one does. Not
   * attempts: no handler ran. A run that keeps missing fails with `JOB_LEASE_TOO_SHORT_NOTE`.
   */
  admissionMisses: number;
  /**
   * D-85: the definition version of the declared job this run belongs to, or null for a run of a job
   * no module declares (host code, the kernel's own) and for one started before the field.
   */
  definitionVersion: number | null;
  /** Process v0 (`process.ts`): the principal who started a process run, or null for any other run. */
  startedBy: string | null;
  /** Process v0: the entity the run holds and until when, or null. Only a `running` run's hold is live. */
  hold: { entity: { entityType: string; entityId: string }; until: string } | null;
  /** The entities the run holds beyond `hold`'s (its declaration's `holds`), live while the run is. */
  heldAlso: readonly { entityType: string; entityId: string }[];
  /**
   * Why this row could not be read whole, or null — which is the ordinary case and
   * what every run written by this driver carries.
   *
   * Present because the read and the DRIVER want opposite things from a malformed
   * row, and both are right. A pass cannot run on a payload it cannot decode, so the
   * driver fails the run and records why. The READ exists so an operator can see
   * exactly that — and a read that threw on the one row being investigated would
   * take every other run on the scope with it, since this returns a list. So the
   * decode here is tolerant and SAYS SO: the undecodable columns come back empty
   * (`null` / `{}`) with the parse error named here, rather than a silent `null`
   * that reads as "no cursor".
   *
   * Reachable without any forge: `importDump` replays a dump's rows verbatim, so a
   * dump from another world or edited by hand is enough.
   */
  decodeError: string | null;
}

/** What `startJobRun` is handed. */
export interface StartJobRunInput {
  moduleId: ModuleId;
  job: string;
  /** Defaults to `'default'` — a job with one walk per scope needs no instance. */
  instance?: string;
  /** Ids and configuration. Refused at this boundary if it is anything else. */
  payload?: unknown;
  /** Subject whose data this run handles. Erasure redacts the entire run and its steps. */
  subject?: DataSubjectId;
}

/** The operator read's filter. Every field narrows; none is required. */
export interface JobRunFilter {
  moduleId?: ModuleId;
  job?: string;
  instance?: string;
  status?: JobRunStatus;
  /** Default `JOB_RUN_LIST_LIMIT`. */
  limit?: number;
}

/** Rows one `jobRuns` read returns by default. */
const JOB_RUN_LIST_LIMIT = 50;

/** The most rows one `jobRuns` read will ever return, whatever the caller asks for. */
const JOB_RUN_LIST_MAX = 500;

/**
 * The row budget for one operator read, normalised before it reaches SQL.
 *
 * `JobRunFilter.limit` comes from a caller and was bound straight to `LIMIT`, where
 * SQLite reads a NEGATIVE value as unbounded, refuses a fractional one outright, and
 * honours an oversized one. Since finished runs are retained, "unbounded" means the
 * scope's entire history in one response — a read whose cost grows with retention,
 * reachable by passing `-1`. Clamped here rather than in each adapter so the pure and
 * the hosted read cannot answer the same filter differently.
 */
export function jobRunListLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return JOB_RUN_LIST_LIMIT;
  return Math.min(JOB_RUN_LIST_MAX, Math.max(1, Math.floor(limit)));
}

/**
 * #2034: how long a pass's lease lasts by default — from its claim, and again from each
 * step boundary, which renews it. A job whose pass can spend longer than this between
 * two steps registers its own `leaseMs`; otherwise its run is taken over while still
 * working. Fifteen minutes is the longest a hosted alarm or cron invocation runs, so a
 * hosted pass that has gone longer without a step has been stopped anyway.
 */
export const JOB_LEASE_MS = 15 * 60_000;

/** #2034: the shortest `leaseMs` a job may register — below it, the BEGIN margin is noise. */
export const JOB_LEASE_MIN_MS = 100;

/**
 * #2034: the share of its lease a claim must still have left to BEGIN its pass — by the drive's own
 * count when the claim's reply arrives, and by the store's clock as BEGIN runs. Time spent between
 * the claim's write and its reply — a slow round trip, a paused isolate — is time another drive can
 * spend taking the run over once the lease has expired. It is also the bound on the at-least-once
 * window: a double run needs BEGIN's reply to take longer than this share of the lease.
 */
export const JOB_LEASE_ENTRY_MARGIN = 0.25;

/**
 * #2042 r3: consecutive admission misses after which a run fails rather than being claimed again.
 * A claim that does not begin in time costs no attempt, so without a bound a run whose lease is too
 * short for where it runs would be claimed, missed and released forever, with nothing reporting it.
 */
export const JOB_ADMISSION_MISS_MAX = 10;

/** #2042 r3: the wait after a first admission miss; it doubles per miss, up to `JOB_ADMISSION_BACKOFF_MAX_MS`. */
export const JOB_ADMISSION_BACKOFF_BASE_MS = 1_000;

/** #2042 r3: the longest wait between two admission attempts. */
export const JOB_ADMISSION_BACKOFF_MAX_MS = 5 * 60_000;

/** #2042 r3: how long a run waits after its `misses`-th consecutive admission miss. */
export function admissionBackoffMs(misses: number): number {
  return Math.min(JOB_ADMISSION_BACKOFF_MAX_MS, JOB_ADMISSION_BACKOFF_BASE_MS * 2 ** Math.max(0, misses - 1));
}

/** #2042 r3: the start of `last_error` on a run failed for missing its admission `JOB_ADMISSION_MISS_MAX` times. */
export const JOB_LEASE_TOO_SHORT_NOTE = 'lease too short for this environment';

/**
 * D-85: why a run of a declared job failed without a pass: the host driving it registers no handler
 * for the job its module declares, so nothing here can run it.
 */
export const JOB_NOT_PLACED_NOTE = 'no handler is registered for this declared job on the host that drives it';

/** #2034: `last_error` of a run whose expired lease a later claim took over. */
export const JOB_LEASE_EXPIRED_NOTE =
  'interrupted: the pass holding this run stopped reporting, and its lease expired';

/** #2034: a job's `leaseMs`, refused at registration unless it is an integer of at least `JOB_LEASE_MIN_MS`. */
export function assertLeaseMs(leaseMs: number | undefined): void {
  if (leaseMs === undefined) return;
  if (!Number.isSafeInteger(leaseMs) || leaseMs < JOB_LEASE_MIN_MS) {
    throw substratError(
      'validation_failed',
      `leaseMs must be an integer of at least ${JOB_LEASE_MIN_MS} milliseconds, got ${String(leaseMs)}`,
      { errors: [{ path: 'leaseMs', message: `must be an integer of at least ${JOB_LEASE_MIN_MS}` }] },
    );
  }
}

/** Runs one `runDueJobs` call picks up by default. */
const JOB_DRIVE_LIMIT = 50;

/**
 * Rows one `runDueJobs` call will READ while looking for runnable ones.
 *
 * The drive skips runs whose job this host does not register, so "read `limit` rows"
 * and "find `limit` runs to drive" are different numbers, and a scope can hold an
 * arbitrary number of the unrunnable kind. This caps the difference: past it the call
 * drives what it found and returns, rather than scanning a scope's whole history on a
 * maintenance tick.
 */
const JOB_DRIVE_SCAN_MAX = 500;

/** What a handler says at the end of a pass. */
export interface JobPassResult {
  /**
   * What the NEXT pass resumes from. Omitted keeps the cursor the last pass
   * committed — which is how a pass that only did steps, and moved nothing on,
   * says so. Held to the same queue-safety rule as the payload.
   */
  cursor?: unknown;
  /** True when the walk is finished: the run goes `done` and is never driven again. */
  done?: boolean;
  /**
   * D-85: the pass was handed to code outside this process with `pass.detach()`, and goes on there
   * under the same lease. Nothing is committed: the detached pass commits, or fails, through the
   * door functions below (`detachedPassCommit`, `detachedPassFail`), and a pass that stops reporting
   * loses its lease and is taken over like any other (#2034).
   */
  detached?: true;
}

/**
 * D-85: what `pass.detach()` hands the code a pass goes on in: the run's lease, and the run as the
 * claim left it, which is what a failure writes back. Host code holds it, never the pass's own code:
 * the owner token is the lease, and whoever holds it may write the run's outcome.
 */
export interface DetachedPassTicket {
  /** #3823: the job's cap, when its passes take slots: the pass's end frees its slot in the write that ends it. */
  readonly slots?: number;
  readonly runId: string;
  readonly moduleId: ModuleId;
  readonly job: string;
  readonly instance: string;
  /** The lease this pass's claim wrote. Every door write is conditional on it. */
  readonly owner: string;
  /** How long each renewal extends the lease. A detached pass renews it at least every third of this. */
  readonly leaseMs: number;
  /** The job's own retry policy, resolved: what a failure is judged against. */
  readonly retry: Required<ExecutorRetryPolicy>;
  /** The payload, decoded. */
  readonly payload: unknown;
  /** What the last committed pass handed forward, decoded; `null` on the first pass. */
  readonly cursor: unknown;
  /** The counters as of the last commit. */
  readonly counters: Readonly<Record<string, number>>;
  /** The run as the claim left it, which a failed pass writes back (`settle`). */
  readonly committed: { readonly cursor: string | null; readonly counters: string; readonly attempts: number; readonly lastError: string | null };
  /** D-85: the definition version the run belongs to, or null for a run no declaration started. */
  readonly definitionVersion: number | null;
}

/** What one pass of a job is given. */
export interface JobPassContext {
  /** This run's id and coalescing key. */
  readonly run: JobRunKey & { id: string };
  /** What `startJobRun` was handed, decoded. */
  readonly payload: unknown;
  /** What the last committed pass handed forward; `null` on the first pass. */
  readonly cursor: unknown;
  /** The counter bag as of the last commit. `count()` adds to the pass's copy. */
  readonly counters: Readonly<Record<string, number>>;
  /**
   * Run one NAMED step, at most once per run-pass.
   *
   * A step whose result is already committed returns it WITHOUT running `fn` —
   * that is the memo, and it is what survives both a retry of a later step and a
   * process kill mid-pass. A step that throws records its attempt and fails the
   * pass; the next pass replays the handler, skips every committed step above,
   * and runs this one again until its own `retry` is exhausted.
   *
   * `name` must be a pure function of the payload and prior results. Two calls
   * under one name in one pass are refused rather than silently memo-aliased.
   *
   * **AT-LEAST-ONCE. `fn` must be idempotent, and this is not a formality.** The
   * ledger row is written AFTER `fn` resolves, which is the only ordering that is
   * safe — claiming the step first would make it at-most-once and lose the effect on
   * any crash in between. The cost is the opposite window: a stop after `fn`'s effect
   * lands and before `recordStep` commits leaves no memo, so the next pass runs that
   * effect a second time. It is the same trade, made the same way and for the same
   * reason, as `recordExecutorDelivery` in the executor journal — whose docblock says
   * it plainly — and like an executor handler, a step body absorbs the residue.
   *
   * `value` is round-tripped through its stored JSON before being returned, so what a
   * handler sees is identical whether the step just ran or was replayed from the memo.
   */
  step<T>(name: string, fn: () => T | Promise<T>, retry?: ExecutorRetryPolicy, options?: ProcessStepOptions<T>): Promise<T>;
  /**
   * A process only (`process.ts`): the answer to one of the job's declared approvals. Unanswered, the
   * pass parks until it is; denied, the process fails. Approved, it names the approver and opens
   * their door, which is where the approved step's writes go.
   */
  approval(name: string): Promise<ProcessApproval>;
  /** Add to a counter. Committed with the pass; discarded if the pass fails. */
  count(name: string, by?: number): void;
  /**
   * The scope, through the SYSTEM door — the same `getSystemScope` a declared
   * schedule invokes through, so a job's writes are attributed `{ system: moduleId }`
   * and gated by an ordinary `ctx.check` against `system:<moduleId>` grants. Opened
   * on first call, then reused for the rest of the pass.
   */
  scope(): Promise<ScopeStub>;
  /**
   * Process v0: the scope through the run module's SYSTEM door, for the module's own bookkeeping
   * about a process (claiming what it will do, recording how it ended), as `system:<module>` on
   * the starter's behalf. On a run that is not a process it is the same door as `scope()`. Never
   * exempt from the run's hold, and not where a process's domain writes go: those are `scope()`'s.
   */
  systemScope(): Promise<ScopeStub>;
  /**
   * #3443: this run's scope's files, as the run's module — the surface `getSystemAttachments`
   * returns, each verb checked as `system:<moduleId>` (the target's read key for `open`; its
   * write key or `removePermission` for `remove`, whose `attachment.removed` names the module).
   * Opened through the same door as `scope()`, so a door's "not now" defers the pass here too.
   * Opened on first call, then reused for the rest of the pass.
   *
   * `remove` is idempotent (a second remove of a gone id is `null`), which is what a step body
   * needs. Never return an opened body from a `step`: a step's result is stored as JSON.
   */
  attachments(): Promise<SystemAttachments>;
  /**
   * D-85: hand this pass to code outside this process — a container — under the lease it holds. The
   * handler then returns `{ detached: true }` once the outside code has been started, and the pass
   * is not committed here: it goes on there, renewing the lease, and ends through the door functions
   * (`detachedPassCommit`, `detachedPassFail`). Called before any `step`, at most once per pass; a
   * step after it is refused, since the pass is no longer this process's.
   */
  detach(): DetachedPassTicket;
}

/**
 * #3434 / #3443: a module's system surface over a scope's files — `getSystemAttachments`, `pass.attachments()`.
 * #3752 adds `openStream` and `upload`, for a container pass: a module's own file is authored by the
 * module (`createdBy` is its actor), and its write is the target's write key as `system:<module>`.
 */
export type SystemAttachments = Pick<ScopeAttachments, 'open' | 'openStream' | 'remove' | 'upload'>;

/**
 * A job's body: one pass, given where the last one stopped.
 *
 * HOST code, never module code — a walk of an external system holds credentials and
 * makes network calls, which is exactly what module code may not do. It reaches the
 * scope the way a schedule does, through `pass.scope()`.
 */
export type JobHandler = (pass: JobPassContext) => JobPassResult | void | Promise<JobPassResult | void>;

/** A job as `registerJob` recorded it: its handler, its default step policy and its lease (#2034). */
export interface JobRegistration {
  readonly handler: JobHandler;
  readonly retry?: ExecutorRetryPolicy;
  /** Default `JOB_LEASE_MS`. */
  readonly leaseMs?: number;
  /**
   * #3823: asked after the pass began and before its handler runs: why it must wait, or null. A
   * reason defers the pass as a door's "not now" does (#1834): no attempt, no error on the record,
   * due again after `JOB_DEFER_MS`. The kernel's container registration sets it to take a slot
   * (`containerPassRegistration`); a handler cannot defer itself.
   */
  readonly admit?: () => Promise<string | null>;
  /**
   * #3823: the job's cap, when its passes take slots. A pass refused by `admit` is then parked, not
   * due again after a minute, and a write that ends a pass frees its slot (`JobRunPatch.releaseSlots`).
   */
  readonly slots?: number;
  /** #3823: whether the store behind `slots` frees what it parks. Absent: it does. False parks nothing: the run waits its minute. */
  readonly parks?: () => boolean;
}

/** What `runDueJobs` did in one call. */
export interface JobDriveReport {
  /** Runs this call picked up — due, and `running`. */
  attempted: number;
  /** Passes that COMMITTED with the run still going. With `maxPasses > 1`, more than one per run. */
  advanced: number;
  /** Runs that reported `done` this call. */
  completed: number;
  /** Passes that failed with retries left — the run stays `running`, due after its backoff. */
  retrying: number;
  /** Runs whose step exhausted its retries this call. Terminal: `failed`, with the error on the record. */
  failed: number;
  /**
   * #2034: passes whose outcome was refused because the run was no longer theirs — their
   * lease expired and another drive took the run over, or it was settled meanwhile (an
   * erasure) — and claims whose answer came back with too little of the lease left to start
   * a pass safely (`JOB_LEASE_ENTRY_MARGIN`), which ran nothing. Nothing the pass produced was
   * written; whoever holds the run reports it.
   */
  superseded: number;
  /**
   * Runs whose pass the host's system door told to wait (#1834): no attempt was counted and no error
   * recorded, as a switched-off schedule is `skipped` without its cadence moving. The run is due
   * again after `JOB_DEFER_MS`, so a run that keeps waiting never takes the turn of one behind it.
   */
  deferred: number;
  /**
   * D-85: passes handed to code outside this process (`pass.detach()`), each still holding its lease.
   * Their outcome is written later, by the detached pass itself; absent on a report from a drive that
   * predates the count.
   */
  detached?: number;
  /**
   * Process (`process.ts`): passes that parked their run to wait for a person — an approval not yet
   * given, or a step that needs action. No attempt was counted; the run stays `running` and holds what
   * it holds. A needs-action note is also in `warnings`. Absent on a report from a drive that predates it.
   */
  waiting?: number;
  /** Per-run failures, the same shape `ScheduleRunReport.errors` has: what failed and why. */
  errors: { runId: string; error: string }[];
  /**
   * #2042 r3: what the drive saw but did not count as a failure — a claim that did not begin its
   * pass in time, with the job's lease and the delay observed. Also logged as a structured line.
   */
  warnings: { runId: string; warning: string }[];
}

/** The `_substrat_job_runs` row, as both adapters' SQL returns it. */
export interface JobRunRow {
  readonly id: string;
  readonly module_id: string;
  readonly job: string;
  readonly instance: string;
  readonly payload: string;
  /** Optional only for an older scope DO answering before the subject migration. */
  readonly subject_id?: string | null;
  readonly status: string;
  readonly cursor: string | null;
  readonly counters: string;
  readonly attempts: number;
  readonly last_error: string | null;
  readonly started_at: string;
  readonly updated_at: string;
  readonly next_attempt_at: string | null;
  readonly ended_at: string | null;
  /** #2034. Optional only for an older scope DO answering before the lease column. */
  readonly lease_owner?: string | null;
  /** #2034 (#2042 r2, r4): when the holder BEGAN its pass. Optional for the same reason. */
  readonly lease_began_at?: string | null;
  /** #2042 r3: consecutive claims that did not begin. Optional for the same reason. */
  readonly admission_misses?: number | null;
  /** #3823: when the run first waited for a slot of its job; NULL = not waiting. Optional for the same reason. */
  readonly queued_at?: string | null;
  /** D-85: the declared job's definition version. Optional for the same reason. */
  readonly definition_version?: number | null;
  /** Process v0: who started a process run. Optional for the same reason. */
  readonly started_by?: string | null;
  /** Process v0: the entity a process holds, and until when. Optional for the same reason. */
  readonly hold_entity_type?: string | null;
  readonly hold_entity_id?: string | null;
  readonly hold_until?: string | null;
  /** What the hold covers beyond its first entity (`process.ts`'s `HoldTerms`). Optional for the same reason. */
  readonly hold_terms?: string | null;
  /** §6 row 30: the trace of the call that started the run. Optional for the same reason. */
  readonly trace_id?: string | null;
  /** K-77 as amended 2026-12-11: the delegation a process runs under (`ProcessDelegation` JSON). Optional for the same reason. */
  readonly started_under?: string | null;
}

/**
 * #2034: a won claim — the run as the claim left it, and whether it took over an expired lease
 * whose pass had BEGUN (which the claim charged as a failed attempt).
 */
export interface JobRunClaim {
  readonly run: JobRunRow;
  readonly takeover: boolean;
}

/** #1834: what a drive's snapshot holds of one due run — enough to pick it, never to act on it. */
export interface JobDueKey {
  readonly id: string;
  readonly module_id: string;
  readonly job: string;
}

/** The `_substrat_job_steps` row, as both adapters' SQL returns it. */
export interface JobStepRow {
  readonly step: string;
  readonly result: string | null;
  readonly attempts: number;
  readonly last_error: string | null;
}

/** Everything a pass writes onto the run row, in one statement — never a partial update. */
export interface JobRunPatch {
  readonly status: JobRunStatus;
  readonly cursor: string | null;
  readonly counters: string;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly updatedAt: string;
  readonly nextAttemptAt: string | null;
  readonly endedAt: string | null;
  /**
   * #3823: the job's cap, on a write that frees a container pass's slot. The adapter then runs
   * `releaseFreeSlots` for the run's job in the same transaction as the write.
   */
  readonly releaseSlots?: number;
  /**
   * #3823: the pass this ends FAILED, so a run that waited for a slot is no longer waiting: the write
   * clears its `queued_at`, and the run in backoff neither counts as ahead of the queue nor is made due
   * before its backoff is out. A deferral leaves it set, since the run still waits.
   */
  readonly leavesQueue?: boolean;
}

/**
 * The storage the driver runs against — the ONE thing each adapter supplies.
 *
 * D-14's two drivers are two implementations of this and nothing else: the pure
 * adapter's is direct SQL on the scope db, the hosted adapter's is RPC to the scope
 * DO. Every decision — what coalescing means, when a step is skipped, when a run
 * fails — lives in the functions below, so the two drivers cannot disagree about
 * any of it. What they may legitimately differ on is only how a row is read.
 *
 * **Each step commits on its own round trip**, and that is not an accident of the
 * port's shape. Batching a pass's steps into one write at the end would lose exactly
 * the work a mid-pass kill is supposed to keep.
 */
export interface JobRunStore {
  /**
   * The coalescing decision itself, as ONE operation: return the live (`running`)
   * run for `row`'s key if there is one, otherwise insert `row` and return it.
   *
   * **Atomic, and it has to be.** Split into a lookup and an insert — which is how
   * this was first written — two concurrent starts both see no live row and both
   * insert, and the schema deliberately carries no constraint that could reject the
   * second. The result is two runs walking one source: exactly what "a start against
   * a live key joins it" promises not to happen, defeated by the promise's own
   * mechanism. Nothing underneath made it safe: no unique index (by design), no
   * transaction, and neither the pure host's actor queue nor a single DO RPC wrapped
   * the pair.
   *
   * It is the port's job rather than the kernel's because atomicity is the one thing
   * only the adapter can supply — a transaction on the pure side, a single RPC on the
   * DO side, where the input gate makes one round trip indivisible.
   */
  startOrJoin(key: JobRunKey, row: JobRunRow): Promise<JobRunRow>;
  /**
   * #1834: ONE snapshot of the keys of up to `max` `running` runs whose `next_attempt_at` has passed
   * (or is NULL), in the order they became due (`JOB_RUN_DUE_AT`, then id), read in ONE query.
   *
   * Keys, not rows: the driver CLAIMS each one (`claim`) just before it runs it, so what it acts on
   * is the row as the claim left it, never the snapshot. And one read, not pages: a cursor across
   * separate reads met rows that a concurrent drive moved in between, and a drive then saw a run
   * twice, or never.
   */
  dueKeys(now: string, max: number): Promise<JobDueKey[]>;
  /**
   * #2034: claim run `id` for one pass — `JOB_RUN_CLAIM_SQL`, which returns the row as it left it —
   * or null when the run is no longer `running` and due (another drive holds it, or it moved).
   *
   * The due test and the expiry (`leaseMs` on) are the STORE's now as the statement runs (#2042
   * r4), never a time the drive computed. ONE operation, for the reason `startOrJoin` is one:
   * `takeover` is whether the row carried a BEGUN lease before the claim, which only a read in
   * the same transaction can say.
   */
  claim(id: string, owner: string, leaseMs: number): Promise<JobRunClaim | null>;
  /**
   * #2034 (#2042 r4): BEGIN `owner`'s claimed pass (`JOB_RUN_BEGIN_SQL`) — the commitment point.
   * True only while it still holds the lease and the lease runs more than `marginMs` past the
   * store's now as the statement runs. The drive invokes its handler if and only if this is true.
   */
  begin(id: string, owner: string, marginMs: number): Promise<boolean>;
  /**
   * #2042 r3, r4: an admission miss — `JOB_RUN_MISS_SQL` then `JOB_RUN_MISS_SETTLE_SQL` with
   * `admissionMissOutcome`, in ONE transaction, at the store's now. Null = `owner` no longer held
   * the run (or had begun): nothing was written. Otherwise the new consecutive count, and
   * whether it failed the run.
   */
  miss(id: string, owner: string, note: string): Promise<{ misses: number; failed: boolean } | null>;
  list(filter: JobRunFilter): Promise<JobRunRow[]>;
  /** A pass outcome, only while `owner` holds the run (`JOB_RUN_PATCH_SQL`). False = refused. */
  patch(id: string, patch: JobRunPatch, owner: string): Promise<boolean>;
  /**
   * A COMMITTED pass: write the run's new state and drop its step ledger together,
   * indivisibly.
   *
   * Two statements, one operation, for the reason `startOrJoin` is one: a stop
   * between them leaves the advanced cursor beside the finished pass's memo rows,
   * and the next pass — which is entitled to reuse a step name, since the
   * determinism rule binds names to the payload and prior results, NOT to the
   * cursor — reads that stale memo and skips work it never did. The first cut of
   * this file ordered the two calls carefully and explained in a comment why the
   * gap was harmless. The comment was wrong; only atomicity makes it true.
   *
   * Only while `owner` holds the run, and the ledger is dropped only when the patch applied: a
   * stale holder's commit would otherwise empty the ledger of the pass that took the run over.
   * False = refused, and nothing was written.
   */
  commitPass(id: string, patch: JobRunPatch, owner: string): Promise<boolean>;
  /**
   * #2034: a step boundary — renew `owner`'s lease to the store's now plus `leaseMs`
   * (`JOB_RUN_RENEW_SQL`) and read the step's ledger row, in one operation. `held: false` = the
   * pass lost the run; `row` is then null and the pass must stop.
   */
  beginStep(runId: string, name: string, owner: string, leaseMs: number): Promise<{ held: boolean; row: JobStepRow | null }>;
  /**
   * Record one step attempt, renewing `owner`'s lease to the store's now plus `leaseMs` in the
   * same transaction — both only while `owner` holds the run. False = the pass lost it, and
   * nothing was written.
   */
  recordStep(
    runId: string,
    name: string,
    result: string | null,
    attempts: number,
    lastError: string | null,
    at: string,
    owner: string,
    leaseMs: number,
  ): Promise<boolean>;
  /**
   * D-85: open a container pass's record (`JOB_PASS_OPEN_SQL`), under its lease, before its container
   * starts. True = start it: the record opened, or this store writes none (its switch is off). False
   * = the pass no longer holds its run, and its container must not start. Absent: no record.
   *
   * The record's stamp and close are not methods: `beginStep`, `recordStep`, `commitPass` and `patch`
   * write them in their own transactions (`JOB_PASS_STAMP_SQL`, `JOB_PASS_CLOSE_SQL`).
   */
  openPass?(open: JobPassOpen): Promise<boolean>;
  /**
   * #3823: how many of `moduleId`'s `job` runs other than `exceptRunId` are running a pass now, by the
   * store's clock (`JOB_RUN_LIVE_PASSES_SQL`). Absent: nothing is counted, and no pass waits for a slot.
   */
  livePasses?(moduleId: string, job: string, exceptRunId: string): Promise<number>;
  /**
   * #3823: take a slot of the job for run `runId` (`takePassSlot`), by the store's clock. Absent:
   * `livePasses` alone, and no order. Null: the object behind the store does not know the question (an older
   * one), so the caller asks `livePasses` and parks nothing.
   */
  passSlot?(moduleId: string, job: string, runId: string, max: number): Promise<PassSlot | null>;
  /**
   * #3823: make the waiting runs of the job that fit its free slots due now (`releaseFreeSlots`), and let
   * the host's drive know. The scope's one look before a drive: it is what finds a slot whose end nothing
   * reported (a container that died, its lease run out). Answers how many. Absent: none wait.
   */
  releaseSlots?(moduleId: string, job: string, max: number): Promise<number>;
  /** D-85: a page of the scope's pass records (`JOB_PASS_LIST_SQL`). Absent: none. */
  listPasses?(page: JobPassPage): Promise<JobPassRow[]>;
  /**
   * D-85: add egress to `owner`'s open pass record on a run (`JOB_PASS_EGRESS_SQL`): `requests` (1 by
   * default; 0 for bytes of a request already counted) and `bytes`. True = counted; false = no open
   * record under that lease (the switch is off, or the pass ended or lost its run). Absent: egress is
   * not recorded.
   */
  recordPassEgress?(runId: string, owner: string, host: string, bytes: number, requests?: number): Promise<boolean>;
}

/** `conflict` reason: two `step()` calls under one name in one pass. */
const JOB_STEP_REUSED = 'job_step_reused';

/** D-85: `conflict` reason: a second `detach()`, a detach after a step, or a step after a detach. */
export const JOB_PASS_DETACHED = 'job_pass_detached';

/**
 * #1834: the reason a host's system door gives a refusal that means "not now", never "no": the
 * module is held off on this scope until its switch is applied again, or the scope kept restarting
 * under the door. It is for a caller READING the refusal. It decides nothing: anyone can throw an
 * error with this reason, so the job driver never defers on it (`deferral` below is how a host
 * says which refusals are its own).
 */
export const SYSTEM_DOOR_WAIT = 'system_door_wait';

/**
 * #1834: when a run became due — its `next_attempt_at`, or when it started if it has none — and the
 * key the drive orders by. Ordering by id instead let an older run that keeps waiting (a deferral, a
 * backoff) head every drive the moment it was due again, and take the turn of a run that had been
 * due for longer. Spelled exactly as the `_substrat_job_runs_due_at` index spells it.
 */
export const JOB_RUN_DUE_AT = 'COALESCE(next_attempt_at, started_at)';

/**
 * #1834: a pass that a host's door told to wait, carrying the pass it belongs to. Kernel-private,
 * and checked against the CURRENT pass, so a handler that catches one and throws it again on a
 * later pass is an ordinary failure there, not a wait.
 */
class PassDeferred extends Error {
  constructor(
    readonly pass: object,
    readonly cause: unknown,
    /** #3823: the wait is for a slot of the job, so the run is parked until one is free. */
    readonly forSlot = false,
  ) {
    super(message(cause));
  }
}

/**
 * #1834: how long a deferred run waits before it is due again. Not an attempt: nothing counts and
 * there is no backoff. It only stops a waiting run from heading the due order on every drive, where
 * it would take the turn of a run behind it that could make progress.
 */
export const JOB_DEFER_MS = 60_000;

/** Runtime globals the kernel's lib does not declare: declared here, as `secret-box.ts` declares `crypto`. */
declare const console: { log(message: string): void };
declare const performance: { now(): number };

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** What a value is, for the refusal message: `a Uint8Array`, `a function`, `a Date`. */
function describe(value: unknown): string {
  const t = typeof value;
  if (t === 'function') return 'a function';
  if (t === 'symbol') return 'a symbol';
  if (t === 'bigint') return 'a bigint';
  if (t === 'undefined') return 'undefined';
  if (t === 'number') return `${String(value)}`;
  const name = (value as { constructor?: { name?: string } })?.constructor?.name;
  return name ? `a ${name}` : 'a non-plain object';
}

/**
 * Refuse anything that cannot survive a queue message, naming the path.
 *
 * What may be handed to a run, and handed forward by one, is **ids and
 * configuration**: JSON's own values, nothing else. Bytes, class instances and
 * functions are refused — and so, less obviously, are `undefined` in a nested
 * position, a non-finite number and a cycle, because JSON turns each of those into
 * something else without saying so. A payload silently reshaped on its way to
 * storage is the failure this rule exists to prevent: the run resumes against a
 * value that is not the one it was started with, and nothing anywhere reports it.
 *
 * `validation_failed` with the offending path in `errors`, exactly as an operation's
 * own input failure arrives, so a transport renders it with no special case.
 *
 * Held against the payload at `start` and against the cursor at every commit —
 * the two values that cross the boundary and land on the record. NOT held against a
 * step's result, deliberately: that value is the handler's own, round-tripped to
 * itself on resume, and the common shape of a step done for its effect is to return
 * nothing at all — which this would refuse.
 */
export function assertQueueSafe(value: unknown, root: string): void {
  const open = new Set<object>();
  const reject = (path: string, what: string): never => {
    throw substratError(
      'validation_failed',
      `${root} is not queue-safe: ${path} is ${what} — a run carries ids and configuration, ` +
        'never bytes, class instances or functions',
      { errors: [{ path, message: `${what} cannot survive a queue message unchanged` }] },
    );
  };
  const walk = (v: unknown, path: string): void => {
    if (v === null) return;
    const t = typeof v;
    if (t === 'string' || t === 'boolean') return;
    if (t === 'number') {
      if (Number.isFinite(v)) return;
      reject(path, `${describe(v)}, which JSON stores as null`);
    }
    if (t !== 'object') reject(path, describe(v));
    const obj = v as object;
    if (open.has(obj)) reject(path, 'a cycle back to a value already on this path');
    open.add(obj);
    if (Array.isArray(obj)) {
      // BY INDEX, not `forEach`, and a HOLE is refused. `forEach` skips a sparse
      // slot entirely, so `new Array(3)` walked cleanly and then stored as
      // `[null,null,null]` — a value that passed the queue-safety check and changed
      // on its way to storage, which is the one thing this function exists to stop.
      for (let i = 0; i < obj.length; i += 1) {
        if (!(i in obj)) reject(`${path}.${i}`, 'a hole in a sparse array, which JSON stores as null');
        walk(obj[i], `${path}.${i}`);
      }
    } else {
      const proto = Object.getPrototypeOf(obj) as unknown;
      if (proto !== Object.prototype && proto !== null) reject(path, describe(obj));
      for (const [k, item] of Object.entries(obj)) walk(item, `${path}.${k}`);
    }
    open.delete(obj);
  };
  walk(value, root);
}

/**
 * A row, decoded into the record an operator reads — TOLERANTLY, and saying so.
 *
 * The status, the attempts, the timestamps and the `last_error` are columns and
 * always readable; only `payload`, `cursor` and `counters` are JSON, and a row whose
 * JSON will not parse still has to be visible. It comes back with those three empty
 * and `decodeError` naming the parse failure — never a bare `null` cursor, which a
 * reader would take for "no pass has committed yet".
 *
 * This is deliberately NOT what the driver does with the same row: a pass cannot run
 * on a payload it cannot decode, so `runJobPass` treats the parse failure as a failed
 * pass and lets the run retry and then fail with the reason on its record. Strict
 * where work happens, tolerant where evidence is read.
 */
export function jobRunOf(row: JobRunRow): JobRun {
  let decodeError: string | null = null;
  const parse = <T>(text: string | null, fallback: T): T => {
    if (text === null) return fallback;
    try {
      return JSON.parse(text) as T;
    } catch (err) {
      decodeError ??= message(err);
      return fallback;
    }
  };
  // Every field is decoded before the error is read, so `decodeError` reports the
  // FIRST failure of the row rather than whichever one happened to short-circuit.
  const payload = parse<unknown>(row.payload, null);
  const cursor = parse<unknown>(row.cursor, null);
  const counters = parse<Record<string, number>>(row.counters, {});
  return {
    id: row.id,
    moduleId: row.module_id as ModuleId,
    job: row.job,
    instance: row.instance,
    status: row.status as JobRunStatus,
    payload,
    subject: (row.subject_id ?? null) as DataSubjectId | null,
    cursor,
    counters,
    attempts: row.attempts,
    lastError: row.last_error,
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    nextAttemptAt: row.next_attempt_at,
    endedAt: row.ended_at,
    leaseOwner: row.lease_owner ?? null,
    admissionMisses: row.admission_misses ?? 0,
    definitionVersion: row.definition_version ?? null,
    startedBy: row.started_by ?? null,
    hold:
      row.hold_entity_type && row.hold_entity_id && row.hold_until
        ? { entity: { entityType: row.hold_entity_type, entityId: row.hold_entity_id }, until: row.hold_until }
        : null,
    heldAlso: holdTermsOf(row.hold_terms).also,
    decodeError,
  };
}

/**
 * Start a run, or JOIN the one already in flight (#1577's first acceptance).
 *
 * The payload is refused here, before a row exists, so a run is never recorded
 * carrying a value it cannot resume from.
 *
 * The join returns the LIVE run unchanged — its cursor, its counters, its start
 * time. A second caller therefore learns the id of the walk that is already
 * happening and can watch it, which is what "joins the first" has to mean for the
 * caller to be able to do anything with the answer.
 *
 * **The lookup and the insert are ONE store operation** (`startOrJoin`), not two.
 * As two, concurrent starts both find no live run and both insert — and there is no
 * unique index to catch the second, deliberately, because a crashed run must stay
 * restartable. The coalescing guarantee would then be false exactly when it is load
 * bearing: two callers asking at once, which is the case it exists for.
 */
export async function startJobRun(
  store: JobRunStore,
  input: StartJobRunInput,
  mintId: () => string,
  now: () => string,
): Promise<JobRunRow> {
  const subject = input.subject === undefined ? null : dataSubjectId.parse(input.subject);
  const payload = input.payload ?? null;
  assertQueueSafe(payload, 'payload');
  const key: JobRunKey = {
    moduleId: input.moduleId,
    job: input.job,
    instance: input.instance ?? 'default',
  };
  const at = now();
  const row: JobRunRow = {
    id: mintId(),
    module_id: key.moduleId,
    job: key.job,
    instance: key.instance,
    payload: JSON.stringify(payload),
    subject_id: subject,
    status: 'running',
    cursor: null,
    counters: '{}',
    attempts: 0,
    last_error: null,
    started_at: at,
    updated_at: at,
    next_attempt_at: null,
    ended_at: null,
    lease_owner: null,
  };
  // The row is built unconditionally — an id is minted and a start time stamped even
  // when this call turns out to be a join. That is the price of doing the decision in
  // one store operation, and it is cheap: a ULID nobody kept costs nothing, whereas a
  // "look first so we do not waste an id" round trip is the race this exists to close.
  const started = await store.startOrJoin(key, row);
  if ((started.subject_id ?? null) !== subject) {
    throw substratError('conflict', 'the live job run declares a different subject; use a separate instance', {
      reason: 'job_subject_mismatch',
    });
  }
  return started;
}

/** A step that threw, carrying what the driver needs to decide the run's fate. */
class JobStepFailure extends Error {
  constructor(
    readonly step: string,
    readonly stepAttempts: number,
    readonly policy: Required<ExecutorRetryPolicy>,
    readonly cause: string,
  ) {
    super(`step '${step}' failed: ${cause}`);
    this.name = 'JobStepFailure';
  }
}

/**
 * #2034: the pass no longer holds its run's lease, found at a step boundary. Kernel-private and
 * tied to its pass, like `PassDeferred`, so a handler that catches it cannot turn it into anything
 * that writes: the pass stops, and the outcome is `superseded`.
 */
/** Process v0: the starter or the hold refused the next step; the run ends `failed` with the note. */
class ProcessStepRefused extends Error {}

/** One attempt: a refused process step fails its run on the spot. */
const PROCESS_REFUSAL_POLICY: Required<ExecutorRetryPolicy> = { ...resolveRetryPolicy(undefined), maxAttempts: 1 };

function stepRefusalFor(
  of: ((run: JobRunRow) => (() => Promise<string | null>) | undefined) | undefined,
  run: JobRunRow,
): { stepRefusal?: () => Promise<string | null> } {
  const stepRefusal = of?.(run);
  return stepRefusal ? { stepRefusal } : {};
}

function processHooksFor(
  of: ((run: JobRunRow) => ProcessPassHooks | undefined) | undefined,
  run: JobRunRow,
): { process?: ProcessPassHooks } {
  const hooks = of?.(run);
  return hooks ? { process: hooks } : {};
}

/**
 * Process: the pass parks its run — an approval not yet given (`note` null), or a step that needs
 * action (`note` the needs-action note). Tied to its pass like `PassDeferred`.
 */
class ProcessWaiting extends Error {
  constructor(readonly pass: object, readonly note: string | null) {
    super(note ?? 'this process waits for an approval');
  }
}

/** The error codes after which a step may or may not have taken effect; any other code says it did not. */
const UNKNOWN_OUTCOME_CODES: ReadonlySet<string | undefined> = new Set(['internal', 'unavailable', undefined]);
const stepOutcomeUnknown = (err: unknown): boolean => UNKNOWN_OUTCOME_CODES.has(errorCodeOf(err));

const needsActionNote = (step: string, known: string): string => `${PROCESS_NEEDS_ACTION_NOTE}: step '${step}' ${known}`;

/** A process's compensations as the ledger lists them (`PROCESS_COMPENSATIONS_STEP`); none when unreadable. */
function compensationsOf(raw: string | null): { step: string; operation: string; input: unknown }[] {
  if (raw === null) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(
      (c): c is { step: string; operation: string; input: unknown } =>
        typeof c === 'object' && c !== null && typeof (c as { step?: unknown }).step === 'string' &&
        typeof (c as { operation?: unknown }).operation === 'string',
    );
  } catch {
    return [];
  }
}

/** Why a process marked compensating is failing, or null when it is not marked. */
function compensatingReason(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as { reason?: unknown };
    if (typeof v.reason === 'string') return v.reason;
  } catch {
    // Unreadable: still compensating, for a reason no longer on the record.
  }
  return PROCESS_COMPENSATION_FAILED_NOTE;
}

class LeaseLost extends Error {
  constructor(readonly pass: object) {
    super('this pass no longer holds the run: its lease was taken over or the run was settled');
  }
}

/** The ISO instant `ms` after `at` — a lease's expiry, a deferral's end. */
const plusMs = (at: string, ms: number): string => new Date(Date.parse(at) + ms).toISOString();

/**
 * Write a pass's outcome onto its run, keeping what the last commit wrote (cursor, counters) and
 * stamping `ended_at` when the outcome is terminal. False = refused: `owner` no longer holds the run.
 */
function settle(
  store: JobRunStore,
  run: Pick<JobRunRow, 'id' | 'cursor' | 'counters'>,
  owner: string,
  at: string,
  outcome: Pick<JobRunPatch, 'status' | 'attempts' | 'lastError' | 'nextAttemptAt'>,
  slots?: number,
  leavesQueue = false,
): Promise<boolean> {
  return store.patch(
    run.id,
    {
      ...outcome,
      cursor: run.cursor,
      counters: run.counters,
      updatedAt: at,
      endedAt: outcome.status === 'running' ? null : at,
      ...(slots !== undefined ? { releaseSlots: slots } : {}),
      ...(leavesQueue ? { leavesQueue: true } : {}),
    },
    owner,
  );
}

/** What one pass did, as the drive loop reads it. */
export interface JobPassOutcome {
  status: 'advanced' | 'completed' | 'retrying' | 'failed' | 'deferred' | 'superseded' | 'detached' | 'waiting';
  /**
   * The error left on the record. Present exactly on `retrying` and `failed`, and on `deferred`,
   * where it is the door's refusal and NOT on the record: a deferred pass records no error. On
   * `waiting`, the needs-action note when that is what the run waits for.
   */
  error?: string;
}

/**
 * Run ONE pass of one run, and write what happened.
 *
 * The whole of the contract is here, which is why both adapters call it rather than
 * porting it:
 *
 * - A committed pass writes the new cursor and counters, clears `attempts` and
 *   `last_error`, and DROPS the step ledger — a new pass is new work. A process's
 *   commit, which only ever ends it `done`, keeps the rows that name a person
 *   (`JOB_STEPS_DROP_SQL`, §6 row 30).
 * - A failed pass writes NOTHING the handler produced: the cursor and counters stay
 *   where the last commit left them, so a partially-walked chunk is never mistaken
 *   for a committed one. The step ledger SURVIVES, which is what stops the next pass
 *   repeating the steps that did succeed.
 * - A step at its `maxAttempts` fails the RUN: status `failed`, the step's error on
 *   the record, `ended_at` stamped. It is reported, never thrown — a driver that
 *   let one run's failure escape would take down every run behind it, which is the
 *   failure `runDueSchedules` already refuses for schedules.
 */
export async function runJobPass(options: {
  store: JobRunStore;
  /** The run as this pass's claim left it. */
  run: JobRunRow;
  /** #2034: the lease this pass's claim wrote. Every write below is conditional on it. */
  owner: string;
  /** #2034: how long each renewal at a step boundary extends the lease. Default `JOB_LEASE_MS`. */
  leaseMs?: number;
  handler: JobHandler;
  /** The job's own retry policy — a step may narrow it, none may widen past its own. */
  retry?: ExecutorRetryPolicy;
  now: () => string;
  /**
   * Opens the system door for this run's module. Called at most once per pass, with this pass's
   * token: a fresh object per pass, which the host ties its door's refusals to.
   */
  openScope: (pass: object) => Promise<ScopeStub>;
  /**
   * Process v0: opens the run module's system door, for `pass.systemScope()` on a process run.
   * Absent: `systemScope()` is `scope()`, which for a run that is not a process is that door.
   */
  openSystemScope?: (pass: object) => Promise<ScopeStub>;
  /**
   * #3443: opens the run's module's file surface, for the same pass token `openScope` is handed.
   * Called at most once per pass. Absent: `pass.attachments()` refuses, naming the host's gap.
   */
  openAttachments?: (pass: object) => Promise<SystemAttachments>;
  /**
   * #1834: did the host's own system door, on THIS pass (`pass`, the token `openScope` was handed),
   * throw this value to say "not now"? The HOST answers, by the identity of what its door threw for
   * this pass, never by an error's shape: a step or an operation can throw any public shape, and a
   * pass that could defer itself would wait forever without spending a retry. The host consumes
   * the mark as it answers yes. Absent: nothing defers.
   */
  deferral?: (err: unknown, pass: object) => boolean;
  /** #3823: the registration's `admit`, asked just before the handler. */
  admit?: () => Promise<string | null>;
  /**
   * #3823: the job's cap, when its passes take slots (`JobRegistration.slots`). A pass that waits for
   * one is parked (`JOB_RUN_PARK_MS`) and every write that ends a pass frees its slot in its own transaction.
   */
  slots?: number;
  /** #3823: `JobRegistration.parks`. */
  parks?: () => boolean;
  /**
   * Process v0 (`process.ts`): why the process may not take its next step, or null. Asked before
   * the handler runs and before every step that has not already committed; an answer fails the run
   * at once, with no retry, which ends its hold. Absent for a run that is not a process.
   */
  stepRefusal?: () => Promise<string | null>;
  /**
   * Process (`process.ts`): the run's declared approvals, the approver's door and the compensation
   * door. Absent for a run that is not a process, which then may use neither `approval` nor a step's
   * process options.
   */
  process?: ProcessPassHooks;
}): Promise<JobPassOutcome> {
  const { store, run, owner, handler, now, openScope, slots } = options;
  const leaseMs = options.leaseMs ?? JOB_LEASE_MS;
  // This pass's token, and nothing else's: the door's refusals are tied to it.
  const passToken = {};
  /** #2034: a write refused because the lease is gone stops the pass where it stands. */
  const held = (applied: boolean): void => {
    if (!applied) throw new LeaseLost(passToken);
  };
  /** Asked once per refusal, since the host consumes its mark; the answer then travels as `PassDeferred`. */
  const deferral = (err: unknown): PassDeferred | null => {
    if (err instanceof PassDeferred) return err.pass === passToken ? err : null;
    return options.deferral?.(err, passToken) === true ? new PassDeferred(passToken, err) : null;
  };
  const jobPolicy = resolveRetryPolicy(options.retry);
  const usedThisPass = new Set<string>();
  let scope: Promise<ScopeStub> | null = null;
  let systemScope: Promise<ScopeStub> | null = null;
  let files: Promise<SystemAttachments> | null = null;
  /** D-85: set once `pass.detach()` has handed the pass on; the pass then writes nothing here. */
  let detached: DetachedPassTicket | null = null;
  const proc = options.process;
  /**
   * Process: why this pass stops — a park or a refusal — the first time it is said. Read after the
   * handler, whatever it did with the throw, so a handler that catches one cannot step past it. A
   * holder rather than a `let`: it is set inside the pass's closures.
   */
  const halt: { by: ProcessWaiting | ProcessStepRefused | null } = { by: null };
  const stop = <E extends ProcessWaiting | ProcessStepRefused>(e: E): E => {
    halt.by ??= e;
    return e;
  };
  /**
   * Once the pass has stopped, a door is an INERT stub whose every call rejects with why: opening one
   * still succeeds, and nothing acts. What to compensate never depends on how far the handler gets:
   * it is the ledger's list (`PROCESS_COMPENSATIONS_STEP`).
   */
  const inert = <T extends object>(): T =>
    new Proxy({} as T, { get: (_target, prop) => (prop === 'then' ? undefined : () => Promise.reject(halt.by)) });
  const opened = <T extends object>(open: () => Promise<T>): Promise<T> => (halt.by ? Promise.resolve(inert<T>()) : open());
  /**
   * D-92: every call a pass makes into the scope carries the trace of the call that started the run,
   * so what a step writes is found by it. The pass runs later, under another request's trace or none.
   * A trace the handler names itself stands. A run nothing traced calls as before.
   */
  const traced = (stub: ScopeStub): ScopeStub => {
    const traceId = run.trace_id;
    if (!traceId) return stub;
    return {
      tenantId: stub.tenantId,
      scopeId: stub.scopeId,
      subjectKind: stub.subjectKind,
      heldPermissions: stub.heldPermissions?.bind(stub),
      invoke: (operation, input, options) => stub.invoke(operation, input, { ...options, traceId: options?.traceId ?? traceId }),
    };
  };
  // A handler may already hold a door when the pass stops. Re-check at each call through it.
  const guardedScope = async (opening: Promise<ScopeStub>, approval?: string): Promise<ScopeStub> => {
    const stub = traced(await opening);
    if (!proc) return stub;
    return {
      tenantId: stub.tenantId,
      scopeId: stub.scopeId,
      subjectKind: stub.subjectKind,
      heldPermissions: stub.heldPermissions?.bind(stub),
      invoke: async <O, I>(operation: string, input?: I, options?: InvokeOptions): Promise<O> => {
        if (halt.by) throw halt.by;
        try {
          return await stub.invoke<O, I>(operation, input, options);
        } catch (err) {
          if (approval !== undefined && errorCodeOf(err) === 'forbidden' && (err as SubstratError).extensions?.reason === PROCESS_APPROVER_REFUSED) {
            throw stop(new ProcessStepRefused(`${PROCESS_APPROVER_REFUSED_NOTE}: '${approval}'`));
          }
          // Process v1 (rule 10): the scope found the entity changed under the hold inside this
          // invoke's transaction, so nothing ran. The process takes its failure path.
          if (errorCodeOf(err) === 'conflict' && (err as SubstratError).extensions?.reason === PROCESS_ENTITY_CHANGED) {
            const said = message(err);
            throw stop(new ProcessStepRefused(said.startsWith(PROCESS_ENTITY_CHANGED_NOTE) ? said : PROCESS_ENTITY_CHANGED_NOTE));
          }
          // Process v1 (rule 11): the step's invoke found the deadline of a process that holds nothing
          // passed, in its own transaction, so nothing ran. The process takes its failure path.
          if (errorCodeOf(err) === 'conflict' && (err as SubstratError).extensions?.reason === PROCESS_DEADLINE_PASSED) {
            throw stop(new ProcessStepRefused(PROCESS_DEADLINE_NOTE));
          }
          throw err;
        }
      },
    };
  };
  const openStarter = () => (scope ??= guardedScope(openScope(passToken)));
  const approverDoors = new Map<string, Promise<ScopeStub>>();
  /** Process: the starter and the hold, re-checked before a step acts. */
  const refuseStep = async (): Promise<void> => {
    const note = options.stepRefusal ? await options.stepRefusal() : null;
    if (note !== null) throw stop(new ProcessStepRefused(note));
  };
  /** Process: park the run until an answer lands, or its next re-check — never past its hold or deadline. */
  const park = async (waiting: ProcessWaiting): Promise<JobPassOutcome> => {
    const at = now();
    const recheck = plusMs(at, PROCESS_WAIT_RECHECK_MS);
    // Process v1 (rule 11): a run that holds nothing is due again by its recorded deadline at the latest.
    const holdUntil = processDueBy(run);
    const patched = await settle(store, run, owner, at, {
      status: 'running',
      attempts: run.attempts,
      lastError: waiting.note ?? run.last_error,
      nextAttemptAt: holdUntil !== null && holdUntil < recheck ? holdUntil : recheck,
    });
    if (!patched) return { status: 'superseded' };
    return waiting.note === null ? { status: 'waiting' } : { status: 'waiting', error: waiting.note };
  };
  /**
   * Process: undo what the completed steps did, last first, as `system:<module>` on the starter's
   * behalf, before the run is failed. Null when there was nothing to undo, or it is all undone; an
   * outcome when it could not be, which keeps the run `running` on the backoff so cleanup is retried.
   */
  const compensate = async (reason: string): Promise<JobPassOutcome | null> => {
    if (!proc) return null;
    try {
      // What to undo is the ledger's list, written as each step completed — never what this pass's
      // handler happened to reach.
      const listed = await store.beginStep(run.id, PROCESS_COMPENSATIONS_STEP, owner, leaseMs);
      held(listed.held);
      const compensations = compensationsOf(listed.row?.result ?? null);
      if (compensations.length === 0) return null;
      // A lapsed hold: others were free to change the entity since, and a compensation writes from
      // what the process last saw. Nothing more is undone; the run fails naming, for a person, the
      // steps left and apart from them those an earlier pass already undid (still under the hold), so
      // nobody undoes one of those a second time by hand.
      const holdUntil = run.hold_until ?? null;
      if (holdUntil !== null && holdUntil <= now()) {
        const left: string[] = [];
        const undone: string[] = [];
        for (const c of compensations) {
          const done = await store.beginStep(run.id, processCompensatedStep(c.step), owner, leaseMs);
          held(done.held);
          (done.row?.result != null ? undone : left).push(`'${c.step}'`);
        }
        const steps = `not undone: ${left.join(', ')}${undone.length > 0 ? `; already undone: ${undone.join(', ')}` : ''}`;
        return await failOutcome(store, run, owner, `${reason}; ${PROCESS_NOT_COMPENSATED_NOTE} (${steps})`, PROCESS_REFUSAL_POLICY, undefined, now, slots);
      }
      // Marked before anything is undone: every later pass then only finishes this, and fails with
      // `reason`, even when what stopped the process has cleared in between.
      held(await store.recordStep(run.id, PROCESS_COMPENSATING_STEP, JSON.stringify({ reason }), 1, null, now(), owner, leaseMs));
      const door = traced(await proc.openCompensation(passToken));
      /** Process v1 (rule 10): undos not applied, for a person — `step: operation on entity, changed by`. */
      const notApplied: string[] = [];
      const entity = run.hold_entity_type && run.hold_entity_id ? `${run.hold_entity_type}:${run.hold_entity_id}` : null;
      for (const c of [...compensations].reverse()) {
        // One already done is on the record, and is not run again however long the cleanup took.
        const done = await store.beginStep(run.id, processCompensatedStep(c.step), owner, leaseMs);
        held(done.held);
        if (done.row?.result != null) continue;
        try {
          await door.invoke(c.operation, c.input, { idempotencyKey: `${run.id}:compensate:${c.step}` });
        } catch (err) {
          // Process v1 (rule 10): a write the hold admitted changed the entity this undo writes, read
          // in its own transaction, so it did not run: applying it could replace that write. It is
          // recorded for a person, and the rest of the undoing goes on.
          if (errorCodeOf(err) === 'conflict' && (err as SubstratError).extensions?.reason === PROCESS_ENTITY_CHANGED) {
            const changedBy = /'([^']*)'$/.exec(message(err))?.[1] ?? null;
            const pending = JSON.stringify({ needsAction: true, operation: c.operation, input: c.input, entity, changedBy });
            held(await store.recordStep(run.id, processCompensationSkippedStep(c.step), pending, 1, null, now(), owner, leaseMs));
            notApplied.push(`step '${c.step}': ${c.operation} on ${entity ?? 'an entity it names'}, changed by '${changedBy ?? 'an admitted write'}'`);
            continue;
          }
          throw err;
        }
        const record = JSON.stringify({ operation: c.operation, as: `system:${run.module_id}`, onBehalfOf: run.started_by ?? null });
        held(await store.recordStep(run.id, processCompensatedStep(c.step), record, 1, null, now(), owner, leaseMs));
      }
      if (notApplied.length > 0) {
        const note = `${reason}; ${PROCESS_NEEDS_ACTION_NOTE}: ${PROCESS_UNDO_NOT_APPLIED_NOTE} (${notApplied.join('; ')})`;
        return await failOutcome(store, run, owner, note, PROCESS_REFUSAL_POLICY, undefined, now, slots);
      }
      return null;
    } catch (err) {
      if (err instanceof LeaseLost && err.pass === passToken) return { status: 'superseded' };
      const attempts = run.attempts + 1;
      const at = now();
      const error = `${PROCESS_COMPENSATION_FAILED_NOTE}: ${message(err)}`;
      const patched = await settle(store, run, owner, at, {
        status: 'running',
        attempts,
        lastError: error,
        nextAttemptAt: backoffAt(attempts, jobPolicy, new Date(at)),
      });
      return patched ? { status: 'retrying', error } : { status: 'superseded' };
    }
  };

  try {
    // DECODING THE ROW IS PART OF THE PASS, not a precondition of it.
    //
    // These three `JSON.parse`es sat above the `try` in the first cut of this file,
    // which made a single malformed row the one failure this driver could not
    // contain: the throw left `runJobPass`, left `runDueJobRuns` — which does not
    // wrap the call either — and came out of `runDueJobs` at whoever was holding the
    // tick, taking every due run BEHIND it with it. That is the exact outcome the
    // per-run isolation exists to refuse, arrived at through the driver itself.
    //
    // It is reachable without any forge: `importDump` replays a dump's rows verbatim
    // (preview-and-snapshots.md §3), so a restore from a foreign or hand-edited dump
    // is enough. Inside the try it is an ordinary failed pass — recorded on the run,
    // retried, then terminal with the parse error as its `last_error`, and the runs
    // beside it untouched.
    // The pass's own copy: the catch below writes `run.counters` back — the string
    // the last COMMIT wrote — so a failed pass's counts go with the rest of it.
    const counters = { ...(JSON.parse(run.counters) as Record<string, number>) };
    const pass: JobPassContext = {
      run: {
        id: run.id,
        moduleId: run.module_id as ModuleId,
        job: run.job,
        instance: run.instance,
      },
      payload: JSON.parse(run.payload) as unknown,
      cursor: run.cursor === null ? null : (JSON.parse(run.cursor) as unknown),
      counters,
      count: (name, by = 1) => {
        counters[name] = (counters[name] ?? 0) + by;
      },
      scope: () => opened(openStarter),
      systemScope: () =>
        opened(() =>
          options.openSystemScope ? (systemScope ??= guardedScope(options.openSystemScope(passToken))) : openStarter(),
        ),
      attachments: () =>
        opened(() => (files ??= options.openAttachments
          ? options.openAttachments(passToken)
          : Promise.reject(
              substratError(
                'unavailable',
                'this host gives a job pass no attachment surface: it runs the job driver without openAttachments',
              ),
            ))),
      approval: async (name) => {
        if (!proc) {
          throw substratError('validation_failed', `pass.approval('${name}'): only a process waits for an approval`, { reason: 'job_not_a_process' });
        }
        if (!proc.approvals.has(name)) {
          throw substratError('validation_failed', `pass.approval('${name}'): the job declares no such approval`, {
            reason: 'process_approval_not_declared',
          });
        }
        const begun = await store.beginStep(run.id, processApprovalStep(name), owner, leaseMs);
        held(begun.held);
        const answer = approvalOf(begun.row?.result ?? null);
        if (!answer) throw stop(new ProcessWaiting(passToken, null));
        if (!answer.approved) throw stop(new ProcessStepRefused(`${PROCESS_APPROVAL_DENIED_NOTE}: '${name}'`));
        const { by } = answer;
        return {
          by,
          scope: () =>
            opened(() => {
              let door = approverDoors.get(name);
              if (!door) {
                door = guardedScope(proc.openAs(by, passToken, name), name);
                approverDoors.set(name, door);
              }
              return door;
            }),
        };
      },
      detach: () => {
        if (detached) throw substratError('conflict', 'this pass was already detached', { reason: JOB_PASS_DETACHED });
        if (proc) {
          throw substratError('conflict', 'a process pass is not detached: its approvals, memos and compensations are this ledger\'s', {
            reason: JOB_PASS_DETACHED,
          });
        }
        if (usedThisPass.size > 0) {
          throw substratError('conflict', 'a pass that ran a step here cannot be detached: its steps are this process\'s', {
            reason: JOB_PASS_DETACHED,
          });
        }
        detached = {
          runId: run.id,
          moduleId: run.module_id as ModuleId,
          job: run.job,
          instance: run.instance,
          owner,
          leaseMs,
          retry: jobPolicy,
          payload: pass.payload,
          cursor: pass.cursor,
          counters: { ...counters },
          committed: { cursor: run.cursor, counters: run.counters, attempts: run.attempts, lastError: run.last_error },
          definitionVersion: run.definition_version ?? null,
          ...(slots !== undefined ? { slots } : {}),
        };
        return detached;
      },
      step: async <T>(name: string, fn: () => T | Promise<T>, retry?: ExecutorRetryPolicy, stepOptions?: ProcessStepOptions<T>): Promise<T> => {
        if (detached) {
          throw substratError('conflict', `step '${name}' after detach: the pass goes on outside this process`, {
            reason: JOB_PASS_DETACHED,
          });
        }
        if (stepOptions !== undefined && !proc) {
          throw substratError('validation_failed', `step '${name}': compensate and repeatSafe are a process's`, { reason: 'job_not_a_process' });
        }
        if (proc && name.startsWith(PROCESS_LEDGER_PREFIX)) {
          throw substratError('validation_failed', `step '${name}': a process step's name does not start with '${PROCESS_LEDGER_PREFIX}'`, {
            reason: 'process_step_name_reserved',
          });
        }
        if (usedThisPass.has(name)) {
          // The determinism rule's mechanical half. The second call would read the
          // first's memo and skip its own work — silently, and only in production,
          // because the first pass of a fresh run runs both bodies before either is
          // committed. Refused where it is unambiguous rather than left to a comment.
          throw substratError(
            'conflict',
            `step '${name}' was already run in this pass — a step name identifies one unit of ` +
              'work, so a second call under it would return the first one\'s result instead of ' +
              'doing anything',
            { reason: JOB_STEP_REUSED },
          );
        }
        usedThisPass.add(name);
        const policy = resolveRetryPolicy(retry ?? options.retry);
        // #2034: a step boundary renews the lease, and a pass that lost it runs no further step.
        const begun = await store.beginStep(run.id, name, owner, leaseMs);
        held(begun.held);
        const prior = begun.row;
        // A NON-NULL result is what means completed: a step that threw left its row
        // with a null result and a raised count, and must run again.
        if (prior && prior.result !== null) return JSON.parse(prior.result) as T;
        // Process: a stopped pass acts no further; a remembered step still answers from its memo.
        if (halt.by) throw halt.by;
        if (proc && prior?.last_error === PROCESS_STEP_STARTED) {
          throw stop(new ProcessWaiting(passToken, needsActionNote(name, 'was started and it is not known whether it took effect')));
        }
        if (proc && prior?.last_error === PROCESS_STEP_ABANDONED) {
          throw stop(new ProcessStepRefused(`${PROCESS_STEP_ABANDONED_NOTE}: '${name}'`));
        }
        const attempts = (prior?.attempts ?? 0) + 1;
        // A step whose RECORDED attempts already reached the policy is spent, and
        // calling `fn` again would be one more real request to somebody else's API
        // for a run that is going to fail anyway. Reachable: a stop after
        // `recordStep` wrote the final failed attempt but before the run patch below
        // marked the run terminal leaves exactly this row, and the next drive would
        // otherwise spend one extra attempt discovering what the row already says.
        if (prior && prior.attempts >= policy.maxAttempts) {
          throw new JobStepFailure(name, prior.attempts, policy, prior.last_error ?? 'exhausted');
        }
        // Process v0: every step that is about to act re-checks the starter and the hold first.
        await refuseStep();
        // Process: a step not safe to repeat is marked started first, so a pass that ends without
        // knowing its outcome leaves the mark for the next one to find, and waits for a person.
        const once = proc !== undefined && stepOptions?.repeatSafe === false;
        if (once) held(await store.recordStep(run.id, name, null, attempts, PROCESS_STEP_STARTED, now(), owner, leaseMs));
        let value: T;
        try {
          value = await fn();
        } catch (err) {
          if (halt.by) throw halt.by;
          // #1834: the door's "not now" is not this step's failure, so it is not one of its attempts.
          const wait = deferral(err);
          if (wait) {
            // The door refused before the call ran, so the step was not started after all.
            if (once) held(await store.recordStep(run.id, name, null, attempts - 1, prior?.last_error ?? null, now(), owner, leaseMs));
            throw wait;
          }
          const cause = message(err);
          if (once && stepOutcomeUnknown(err)) {
            throw stop(new ProcessWaiting(passToken, needsActionNote(name, `failed with an error that does not say whether it took effect: ${cause}`)));
          }
          const at = now();
          held(await store.recordStep(run.id, name, null, attempts, cause, at, owner, leaseMs));
          throw new JobStepFailure(name, attempts, policy, cause);
        }
        // `undefined` becomes the JSON text 'null', not SQL NULL: a step done purely
        // for its effect must still read as completed on the next pass.
        const stored = JSON.stringify(value) ?? 'null';
        // Process: the step's compensation joins the ledger's list BEFORE its result is recorded, so
        // a completed step is never without one; computed from the stored form, as a replay sees it.
        if (stepOptions?.compensate) {
          const { operation, input } = stepOptions.compensate(JSON.parse(stored) as T);
          assertQueueSafe(input, 'compensation input');
          const listed = await store.beginStep(run.id, PROCESS_COMPENSATIONS_STEP, owner, leaseMs);
          held(listed.held);
          const list = [...compensationsOf(listed.row?.result ?? null).filter((c) => c.step !== name), { step: name, operation, input }];
          held(await store.recordStep(run.id, PROCESS_COMPENSATIONS_STEP, JSON.stringify(list), 1, null, now(), owner, leaseMs));
        }
        const at = now();
        held(await store.recordStep(run.id, name, stored, attempts, null, at, owner, leaseMs));
        // A callback that caught a halt may already have committed work. Keep its compensation.
        if (halt.by) throw halt.by;
        // RETURNED THROUGH THE STORED FORM, not as the raw value. The resume path
        // returns `JSON.parse(row.result)`, so returning `value` here would hand the
        // handler a `Date` on the first pass and the string `"2026-01-01T…"` on the
        // replay — the same code taking a different branch depending on whether it
        // was interrupted, which is the determinism failure this driver is most
        // exposed to and the one least likely to be noticed in a test that never
        // resumes. Both paths now return the same shape.
        return JSON.parse(stored) as T;
      },
    };

    // Process v0: refused before the handler, a process still goes through it — never acting, since
    // every door is inert and every new step throws the refusal — and then undoes what the ledger lists.
    if (proc) {
      // A process already compensating only finishes that, for the reason it was failing.
      const marked = await store.beginStep(run.id, PROCESS_COMPENSATING_STEP, owner, leaseMs);
      held(marked.held);
      const reason = compensatingReason(marked.row?.result ?? null);
      if (reason !== null) stop(new ProcessStepRefused(reason));
    }
    const before = !halt.by && options.stepRefusal ? await options.stepRefusal() : null;
    if (before !== null) {
      if (!proc) throw new ProcessStepRefused(before);
      stop(new ProcessStepRefused(before));
    }
    // #3823: no slot for this pass now. The kernel's own wait, tied to this pass, so it defers.
    const wait = !halt.by && options.admit ? await options.admit() : null;
    if (wait !== null) throw new PassDeferred(passToken, new Error(wait), true);
    const result = (await handler(pass)) ?? {};
    if (halt.by) throw halt.by;
    if (proc && result.done !== true) throw stop(new ProcessStepRefused(PROCESS_UNFINISHED_NOTE));
    if (result.detached === true || detached) {
      // D-85: a detach the handler did not report, or a report with no detach, is a handler bug, and
      // it fails the pass rather than leaving the lease to a pass nobody is running.
      if (result.detached !== true || !detached) {
        throw new Error(
          result.detached === true
            ? 'the handler returned { detached: true } without calling pass.detach()'
            : 'the handler called pass.detach() and then returned an outcome: a detached pass commits through its door',
        );
      }
      return { status: 'detached' };
    }
    return await commitOutcome(store, run.id, run.cursor, owner, result, counters, now, slots);
  } catch (err) {
    // #2034: this pass lost the run at a step boundary. Nothing to write: any write would be refused.
    if (err instanceof LeaseLost && err.pass === passToken) return { status: 'superseded' };
    // Process: a park, or a refusal — whatever the handler threw or returned after it was said.
    const stoppedBy = halt.by;
    if (stoppedBy instanceof ProcessWaiting) return park(stoppedBy);
    if (stoppedBy) return (await compensate(stoppedBy.message)) ?? failOutcome(store, run, owner, stoppedBy.message, PROCESS_REFUSAL_POLICY, undefined, now, slots);
    // #1834: the host's system door said wait, so the call did not run. The run keeps what the last
    // commit wrote (its attempts and its last error included); only when it is next due moves.
    if (deferral(err)) {
      const at = now();
      const patched = await settle(store, run, owner, at, {
        status: 'running',
        attempts: run.attempts,
        lastError: run.last_error,
        // A pass waiting for a slot is parked an hour (`JOB_RUN_PARK_MS`), not walked each minute; any other "not now" waits its minute.
        nextAttemptAt:
          slots !== undefined && err instanceof PassDeferred && err.forSlot && (options.parks?.() ?? true) ? plusMs(at, JOB_RUN_PARK_MS) : plusMs(at, JOB_DEFER_MS),
      }, slots);
      return patched ? { status: 'deferred', error: message(err) } : { status: 'superseded' };
    }
    // Process v0: a refused step is not a transient failure, and is not retried.
    if (err instanceof ProcessStepRefused) return failOutcome(store, run, owner, err.message, PROCESS_REFUSAL_POLICY, undefined, now, slots);
    const stepFailure = err instanceof JobStepFailure ? err : null;
    const policy = stepFailure?.policy ?? jobPolicy;
    // Process: a failure that ends the run undoes what came before it first.
    if ((stepFailure?.stepAttempts ?? run.attempts + 1) >= policy.maxAttempts) {
      const undoing = await compensate(message(err));
      if (undoing) return undoing;
    }
    return failOutcome(store, run, owner, message(err), policy, stepFailure?.stepAttempts, now, slots);
  }
}

/**
 * A COMMITTED pass, in-process or detached: the run's new cursor and counters, attempts and error
 * cleared, the lease released and the step ledger dropped — `store.commitPass`, one operation.
 *
 * It was two calls, ordered patch-then-clear, with a comment explaining that a stop in between was
 * harmless because the next pass's step names "derive from the new cursor" and would miss the stale
 * rows. THAT WAS FALSE. The determinism rule binds a step name to the payload and prior results, not
 * to the cursor, so a handler naming its steps `fetch-page` / `write-batch` — legal, and the obvious
 * way to write one — hits the finished pass's memo on the next pass and skips work it never did.
 */
async function commitOutcome(
  store: JobRunStore,
  runId: string,
  committedCursor: string | null,
  owner: string,
  result: JobPassResult,
  counters: Record<string, number>,
  now: () => string,
  slots?: number,
): Promise<JobPassOutcome> {
  const keepsCursor = !('cursor' in result);
  // NOT `result.cursor ?? null`. An explicitly supplied `cursor: undefined` is a supplied cursor —
  // `'cursor' in result` is true — and coalescing it to null before the check meant it validated
  // cleanly and RESET the walk to the beginning. `assertQueueSafe` refuses `undefined`.
  if (!keepsCursor) assertQueueSafe(result.cursor, 'cursor');
  const at = now();
  const done = result.done === true;
  const committed = await store.commitPass(
    runId,
    {
      status: done ? 'done' : 'running',
      cursor: keepsCursor ? committedCursor : JSON.stringify(result.cursor),
      counters: JSON.stringify(counters),
      attempts: 0,
      lastError: null,
      updatedAt: at,
      // Cleared, never left at the lease's expiry: the lease ends with the pass (#2034).
      nextAttemptAt: null,
      endedAt: done ? at : null,
      ...(slots !== undefined ? { releaseSlots: slots } : {}),
    },
    owner,
  );
  if (!committed) return { status: 'superseded' };
  return { status: done ? 'completed' : 'advanced' };
}

/**
 * A FAILED pass, in-process or detached: nothing the pass produced is written, the run's attempts go
 * up, and it is retried after the backoff or, exhausted, ends `failed` with the error on its record.
 *
 * The RUN's attempts counts consecutive failed passes — what an operator reads as "how stuck is it".
 * A failed step's own count, when there is one, is what decides exhaustion and backoff, because a
 * step's policy is a fact about that step.
 */
async function failOutcome(
  store: JobRunStore,
  run: Pick<JobRunRow, 'id' | 'cursor' | 'counters' | 'attempts'>,
  owner: string,
  error: string,
  policy: Required<ExecutorRetryPolicy>,
  stepAttempts: number | undefined,
  now: () => string,
  slots?: number,
): Promise<JobPassOutcome> {
  const attempts = run.attempts + 1;
  const against = stepAttempts ?? attempts;
  const exhausted = against >= policy.maxAttempts;
  const at = now();
  const patched = await settle(store, run, owner, at, {
    status: exhausted ? 'failed' : 'running',
    attempts,
    lastError: error,
    // The backoff, never the lease's expiry the claim wrote: the lease ends with the pass (#2034).
    nextAttemptAt: exhausted ? null : backoffAt(against, policy, new Date(at)),
  }, slots, true);
  if (!patched) return { status: 'superseded' };
  return { status: exhausted ? 'failed' : 'retrying', error };
}

// -- a detached pass's door (D-85) ------------------------------------------------------------------
//
// What a pass handed on with `pass.detach()` calls, through whatever door its host serves (a
// container's, `container-pass.ts`), to go on under the lease the drive's claim wrote. Each is one
// store operation, conditional on the ticket's owner, so a pass that lost its run writes nothing, and
// each applies the SAME rule `runJobPass` applies in-process: the commit, the failure, the step memo.

/** The step name a lease renewal reads: no step a pass names can be it (`assertDetachedStepName`). */
const RENEW_STEP = '\u0000renew';

function assertDetachedStepName(name: string): void {
  if (typeof name !== 'string' || name.length === 0 || name.length > 200 || name.startsWith('\u0000')) {
    throw substratError('validation_failed', 'a step name is a string of 1 to 200 characters', { reason: 'job_step_name_invalid' });
  }
}

/** Renew the lease. False = the pass no longer holds the run, and must stop. */
export async function detachedPassRenew(store: JobRunStore, ticket: DetachedPassTicket): Promise<boolean> {
  return (await store.beginStep(ticket.runId, RENEW_STEP, ticket.owner, ticket.leaseMs)).held;
}

/** What `detachedPassStepBegin` answers. */
export type DetachedStepBegun =
  | { readonly held: false }
  /** Committed by an earlier pass of this run: its stored result, which the pass returns without running the step. */
  | { readonly held: true; readonly memo: string }
  /** Run it: this is its `attempt`th attempt. */
  | { readonly held: true; readonly attempt: number }
  /** Its recorded attempts already reached its policy: the pass fails with this error, without running it. */
  | { readonly held: true; readonly exhausted: string; readonly attempts: number };

/**
 * A step boundary: renew the lease and read the step's ledger, as `pass.step` does in-process. A step
 * may narrow the job's policy and never widen it, so `maxAttempts` is held to the ticket's.
 */
export async function detachedPassStepBegin(
  store: JobRunStore,
  ticket: DetachedPassTicket,
  name: string,
  maxAttempts?: number,
): Promise<DetachedStepBegun> {
  assertDetachedStepName(name);
  const begun = await store.beginStep(ticket.runId, name, ticket.owner, ticket.leaseMs);
  if (!begun.held) return { held: false };
  const prior = begun.row;
  if (prior && prior.result !== null) return { held: true, memo: prior.result };
  const max = stepMaxAttempts(ticket, maxAttempts);
  if (prior && prior.attempts >= max) return { held: true, exhausted: prior.last_error ?? 'exhausted', attempts: prior.attempts };
  return { held: true, attempt: (prior?.attempts ?? 0) + 1 };
}

/**
 * Record one step attempt: its result (JSON text, `'null'` for a step done for its effect) or its
 * error. False = the pass lost the run, and nothing was written.
 */
export async function detachedPassStepRecord(
  store: JobRunStore,
  ticket: DetachedPassTicket,
  name: string,
  attempt: number,
  outcome: { readonly result: string } | { readonly error: string },
  now: () => string,
): Promise<boolean> {
  assertDetachedStepName(name);
  if (!Number.isSafeInteger(attempt) || attempt < 1) {
    throw substratError('validation_failed', 'a step attempt is a positive integer', { reason: 'job_step_attempt_invalid' });
  }
  if ('result' in outcome) JSON.parse(outcome.result); // refused unless it is JSON text
  const result = 'result' in outcome ? outcome.result : null;
  const error = 'error' in outcome ? outcome.error.slice(0, JOB_DETACHED_ERROR_MAX) : null;
  return store.recordStep(ticket.runId, name, result, attempt, error, now(), ticket.owner, ticket.leaseMs);
}

/** The detached pass is finished: commit it, exactly as an in-process pass commits (`commitOutcome`). */
export async function detachedPassCommit(
  store: JobRunStore,
  ticket: DetachedPassTicket,
  result: Pick<JobPassResult, 'cursor' | 'done'>,
  counters: Readonly<Record<string, unknown>>,
  now: () => string,
): Promise<JobPassOutcome> {
  return commitOutcome(store, ticket.runId, ticket.committed.cursor, ticket.owner, result, countersOfPass(counters), now, ticket.slots);
}

/**
 * The detached pass failed: written as an in-process pass's failure is (`failOutcome`). `step` names
 * the step that failed and the attempt it reached, which then decides exhaustion against that step's
 * policy, as `pass.step`'s failure does.
 */
export async function detachedPassFail(
  store: JobRunStore,
  ticket: DetachedPassTicket,
  error: string,
  now: () => string,
  step?: { readonly attempts: number; readonly maxAttempts?: number },
): Promise<JobPassOutcome> {
  const policy = step ? { ...ticket.retry, maxAttempts: stepMaxAttempts(ticket, step.maxAttempts) } : ticket.retry;
  const run = { id: ticket.runId, cursor: ticket.committed.cursor, counters: ticket.committed.counters, attempts: ticket.committed.attempts };
  return failOutcome(store, run, ticket.owner, String(error).slice(0, JOB_DETACHED_ERROR_MAX), policy, step?.attempts, now, ticket.slots);
}

/** The longest error a detached pass may leave on its record, so a pass cannot fill the row. */
export const JOB_DETACHED_ERROR_MAX = 2_000;

function stepMaxAttempts(ticket: DetachedPassTicket, asked: number | undefined): number {
  if (asked === undefined) return ticket.retry.maxAttempts;
  if (!Number.isSafeInteger(asked) || asked < 1) {
    throw substratError('validation_failed', 'maxAttempts is a positive integer', { reason: 'job_step_policy_invalid' });
  }
  return Math.min(asked, ticket.retry.maxAttempts);
}

/** A detached pass's counters, held to what an in-process pass can count: finite numbers by name. */
function countersOfPass(raw: Readonly<Record<string, unknown>>): Record<string, number> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw substratError('validation_failed', 'counters is an object of numbers', { reason: 'job_counters_invalid' });
  }
  const out: Record<string, number> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== 'number' || !Number.isFinite(value) || name.length === 0 || name.length > 100) {
      throw substratError('validation_failed', `counter '${name}' is not a finite number`, { reason: 'job_counters_invalid' });
    }
    out[name] = value;
  }
  if (Object.keys(out).length > 100) {
    throw substratError('validation_failed', 'a run keeps at most 100 counters', { reason: 'job_counters_invalid' });
  }
  return out;
}

/**
 * Advance every due run on one scope — the driver both adapters expose as
 * `runDueJobs`.
 *
 * Bounded on both axes, because a maintenance tick has a budget: `limit` runs per
 * call, `maxPasses` passes per run. A run that still has work left after its budget
 * is simply left `running` and due, and the next call takes it — the same "reported
 * rather than looped" shape the event drain's `incomplete` has. Default `maxPasses`
 * is 1, so a caller gets one predictable unit of work unless it asks for more.
 *
 * **`limit` counts RUNNABLE runs, not rows read**, and that distinction is a fix
 * rather than a nicety. Runs whose job this host does not register are skipped, and
 * when the budget was applied to the query instead, a scope holding `limit` such rows
 * at the head of the due order returned the same unrunnable batch on every call —
 * nothing newer was ever reached, and the report said `attempted: 0` forever with no
 * indication why. So the read looks past them, bounded by `JOB_DRIVE_SCAN_MAX` rows
 * examined so one scope full of orphans cannot turn a tick into a table scan.
 *
 * **Selection is ONE snapshot per drive** (#1834). The drive reads the keys of up to
 * `JOB_DRIVE_SCAN_MAX` due runs in a single query, picks up to `limit` runnable ones
 * (each id once), and CLAIMS each one just before it runs it (#2034), skipping one the
 * claim finds no longer `running` or no longer due. A cursor across several reads met rows
 * that another writer had moved in between, and ran one twice or skipped it. A run that
 * moves, or becomes due, after the snapshot is the NEXT drive's business, never this one's.
 *
 * The claim is a reservation, not a read: of two drives overlapping on one scope that both
 * picked a run, exactly one wins it, and only the winner invokes the handler (see the
 * file header). A second pass in the same drive (`maxPasses`) claims again, with a fresh
 * owner, so it holds a lease of its own rather than one the first pass released.
 *
 * The starvation was spotted while re-reading this file, judged unlikely and left
 * alone — and then found independently by a reviewer. The judgement may even have
 * been right; recording it only in the author's head was not, because a decision
 * nobody can see is indistinguishable from an oversight. Hence the fix and hence
 * this paragraph.
 */
export async function runDueJobRuns(options: {
  store: JobRunStore;
  /** job name → its handler and policy, as `registerJob` recorded them. */
  handlerFor: (run: Pick<JobRunRow, 'id' | 'module_id' | 'job'>) => JobRegistration | undefined;
  /**
   * D-85: whether a module this host registers declares the run's job. Such a run with no handler is
   * this deployment's and cannot be run by it, so it is FAILED with `JOB_NOT_PLACED_NOTE` rather
   * than stepped over: a run always ends on its record, and a scope does not wake for it forever.
   */
  declared?: (run: Pick<JobRunRow, 'module_id' | 'job'>) => boolean;
  now: () => string;
  openScope: (run: JobRunRow, pass: object) => Promise<ScopeStub>;
  /** Process v0: the run module's system door, for `pass.systemScope()` on a process run. */
  openSystemScope?: (run: JobRunRow, pass: object) => Promise<ScopeStub>;
  /** #3443: the run's module's file surface, for one pass (`runJobPass`). */
  openAttachments?: (run: JobRunRow, pass: object) => Promise<SystemAttachments>;
  /** #1834: the host's own system-door refusals on one pass, by identity (`runJobPass`). */
  deferral?: (err: unknown, pass: object) => boolean;
  /**
   * Process v0: the step re-check for one process run, as the claim left it (`runJobPass`'s
   * `stepRefusal`); undefined for a run that is not a process.
   */
  stepRefusal?: (run: JobRunRow) => (() => Promise<string | null>) | undefined;
  /** Process: the approvals and doors of one process run, as the claim left it; undefined otherwise. */
  process?: (run: JobRunRow) => ProcessPassHooks | undefined;
  maxPasses?: number;
  limit?: number;
  /**
   * #2042 r4: this drive's own monotonic clock, in milliseconds — what it measures its wait for the
   * store against. Never compared with the store's clock. Default `performance.now()`.
   */
  monotonic?: () => number;
}): Promise<JobDriveReport> {
  const { openAttachments } = options;
  const report: JobDriveReport = {
    attempted: 0,
    advanced: 0,
    completed: 0,
    retrying: 0,
    failed: 0,
    superseded: 0,
    deferred: 0,
    errors: [],
    warnings: [],
  };
  const maxPasses = Math.max(1, options.maxPasses ?? 1);
  // Bound for the store's `LIMIT` (#1632): refused, not normalized, when it is not a positive integer.
  const want = options.limit === undefined ? JOB_DRIVE_LIMIT : assertRowLimit('limit', options.limit);

  // ONE snapshot of the due keys, then up to `want` RUNNABLE ones from it, each id once. A
  // run whose job this host does not register — another deployment's, or one whose
  // registration was removed — is stepped over and NOT failed: failing it would destroy
  // a resumable run because the wrong process happened to look at it.
  const picked: JobDueKey[] = [];
  const unplaced: JobDueKey[] = [];
  const seen = new Set<string>();
  for (const key of await options.store.dueKeys(options.now(), JOB_DRIVE_SCAN_MAX)) {
    if (picked.length + unplaced.length >= want) break;
    if (seen.has(key.id)) continue;
    seen.add(key.id);
    if (options.handlerFor(key)) picked.push(key);
    else if (options.declared?.(key)) unplaced.push(key);
  }

  /** Tally one pass's outcome; a deferral's error is the door's, and never on the record. */
  const count = (runId: string, outcome: JobPassOutcome): void => {
    if (outcome.status === 'detached') report.detached = (report.detached ?? 0) + 1;
    else if (outcome.status === 'waiting') {
      report.waiting = (report.waiting ?? 0) + 1;
      // A run waiting for a person is not a failure; one that needs action is worth a look.
      if (outcome.error !== undefined) report.warnings.push({ runId, warning: outcome.error });
      return;
    } else report[outcome.status] += 1;
    if (outcome.error !== undefined && outcome.status !== 'deferred') report.errors.push({ runId, error: outcome.error });
  };
  const monotonic = options.monotonic ?? (() => performance.now());
  /**
   * #2034: take run `id` for one pass, or null — under an owner minted for this pass alone (#2042
   * r1). Claim it; a takeover of a BEGUN lease the job's policy has no attempt left for fails it
   * here without invoking; otherwise BEGIN, the commitment point (see the file header). A claim
   * whose reply left less than the margin of the lease by this drive's own monotonic count (from
   * just before it was sent, so the whole round trip is counted), or whose BEGIN the store
   * refused, is an admission miss: it releases the run through the store's miss transaction and
   * runs nothing.
   */
  const acquire = async (id: string, registered: JobRegistration) => {
    const leaseMs = registered.leaseMs ?? JOB_LEASE_MS;
    const owner = ulid();
    const sent = monotonic();
    const won = await options.store.claim(id, owner, leaseMs);
    if (!won) return null;
    // An expired lease taken over is a pass that began and never reported, so it was an attempt (the
    // claim counted it). Judged against the job's policy like any failure no step owns: a pass that
    // keeps dying ends the run here, rather than being retried at every expiry forever.
    if (won.takeover && won.run.attempts >= resolveRetryPolicy(registered.retry).maxAttempts) {
      report.attempted += 1;
      const settled = await settle(options.store, won.run, owner, options.now(), {
        status: 'failed',
        attempts: won.run.attempts,
        lastError: JOB_LEASE_EXPIRED_NOTE,
        nextAttemptAt: null,
      }, registered.slots);
      count(id, settled ? { status: 'failed', error: JOB_LEASE_EXPIRED_NOTE } : { status: 'superseded' });
      return null;
    }
    const margin = leaseMs * JOB_LEASE_ENTRY_MARGIN;
    if (leaseMs - (monotonic() - sent) > margin && (await options.store.begin(id, owner, margin))) {
      // BEGIN wrote: the pass is committed, and runs — its reply is not second-guessed.
      return { ...won, owner, leaseMs };
    }
    // An admission miss (#2042 r3, r4): no handler ran, so no attempt is charged; the store counts
    // the miss and sets the backoff, or past JOB_ADMISSION_MISS_MAX fails the run.
    const observed = Math.round(monotonic() - sent);
    const describe = (misses: number) =>
      `job ${won.run.module_id}/${won.run.job}: claim not begun in time — leaseMs ${leaseMs}, margin ` +
      `${margin} ms, claim and begin took ${observed} ms (admission miss ${misses} of ${JOB_ADMISSION_MISS_MAX})`;
    // The note a failure records names the miss it is: the count the store is about to reach.
    const missed = await options.store.miss(id, owner, describe((won.run.admission_misses ?? 0) + 1));
    if (!missed) {
      report.superseded += 1; // it lost the run meanwhile: the holder now owns it, and its count
      return null;
    }
    const warning = describe(missed.misses);
    report.warnings.push({ runId: id, warning });
    console.log(JSON.stringify({
      substrat: 'job-admission-miss',
      runId: id,
      job: `${won.run.module_id}/${won.run.job}`,
      leaseMs,
      marginMs: margin,
      observedMs: observed,
      misses: missed.misses,
      max: JOB_ADMISSION_MISS_MAX,
    }));
    if (missed.failed) {
      report.failed += 1;
      report.errors.push({ runId: id, error: `${JOB_LEASE_TOO_SHORT_NOTE}: ${warning}` });
    } else {
      report.superseded += 1;
    }
    return null;
  };

  // D-85: a declared job with nothing to run it, failed under a lease of its own so a drive holding it
  // is never overwritten. Its attempts are left as they were: no pass ran.
  for (const key of unplaced) {
    const owner = ulid();
    const won = await options.store.claim(key.id, owner, JOB_LEASE_MS);
    if (!won) continue;
    report.attempted += 1;
    const settled = await settle(options.store, won.run, owner, options.now(), {
      status: 'failed',
      attempts: won.run.attempts,
      lastError: JOB_NOT_PLACED_NOTE,
      nextAttemptAt: null,
    });
    count(key.id, settled ? { status: 'failed', error: JOB_NOT_PLACED_NOTE } : { status: 'superseded' });
  }

  for (const key of picked) {
    const registered = options.handlerFor(key)!;
    // The run is this drive's only if it is still running and due NOW by the store's clock, and its
    // pass begins; then no other drive's until the lease ends. One that was finished, moved, or
    // claimed by another drive since the snapshot is skipped; it is the next drive's.
    let claimed = await acquire(key.id, registered);
    if (!claimed) continue;
    report.attempted += 1;
    for (let pass = 0; pass < maxPasses; pass += 1) {
      const run = claimed.run;
      const outcome = await runJobPass({
        store: options.store,
        run,
        owner: claimed.owner,
        leaseMs: claimed.leaseMs,
        handler: registered.handler,
        retry: registered.retry,
        now: options.now,
        openScope: (pass) => options.openScope(run, pass),
        ...(options.openSystemScope ? { openSystemScope: (pass: object) => options.openSystemScope!(run, pass) } : {}),
        ...stepRefusalFor(options.stepRefusal, run),
        ...processHooksFor(options.process, run),
        ...(openAttachments ? { openAttachments: (pass: object) => openAttachments(run, pass) } : {}),
        deferral: options.deferral,
        ...(registered.admit ? { admit: registered.admit } : {}),
        ...(registered.slots !== undefined ? { slots: registered.slots } : {}),
        ...(registered.parks ? { parks: registered.parks } : {}),
      });
      count(run.id, outcome);
      if (outcome.status !== 'advanced') break;
      // A second pass in this call resumes from what the first one COMMITTED, as its own claim
      // reads it back: the cursor is the handler's value and the store is the only thing that
      // knows it survived the write. Another drive may have claimed it in between; then it is theirs.
      if (pass + 1 >= maxPasses) break;
      const next = await acquire(run.id, registered);
      if (!next) break;
      claimed = next;
    }
  }
  return report;
}
