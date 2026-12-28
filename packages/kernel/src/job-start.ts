/**
 * A job a module declares, and the verb that starts it from an operation (D-85, #3752).
 *
 * #1577's job runs had one door in: `host.startJobRun`, host code, with no actor and no transaction
 * of the caller's. That suits the kernel's own attachment text run and nothing an app does, because
 * the work an app asks for (an import, an encode) is asked for by a person, in an operation, and must
 * exist exactly when the data that asked for it commits. So a module now DECLARES its jobs, with the
 * key that starts each and the schema of its payload, and an operation starts or joins a run with
 * `ctx.jobs.start` inside its own transaction:
 *
 * - **checked** against the job's declared key, as the caller, so the run counts as one of the
 *   operation's checks and a caller without the key is refused before anything is written;
 * - **parsed** by the declared payload schema, then held to the queue-safety rule `startJobRun`
 *   applies;
 * - **coalesced** with a live run of the same `(module, job, instance)`, in one statement, the way the
 *   attachment upload starts its text run: a second start joins the run in flight;
 * - **written through the spine seam**, so the row commits or rolls back with the operation, and
 *   held to the minted-secret tripwire first, as every other spine write is.
 *
 * A job is startable only in a scope whose type runs its module: the host hands the verb the jobs
 * of that scope's modules, so another type's job is not a job there (`job_not_declared`).
 *
 * The run records the job's **definition version** (D-85): a release that changes the payload, cursor
 * or result shape bumps it, and a run belongs to the version it started in.
 *
 * Who drives the run is the host's, unchanged: a pass under a lease, by `runDueJobs`. On a Durable
 * Object scope the run's due time is part of what the scope's own alarm arms for (`jobRunDueAt`), so
 * a declared job's run is driven from the scope's wake (K-69), not from a pass over scopes.
 *
 * Where a pass runs is not declared here. Today it is a handler the host registers
 * (`registerJob`, host code); the container placement of D-85 comes later.
 */
import {
  dataSubjectId,
  domainEvent,
  eventId,
  JOB_RUN_ENDED,
  JOB_RUN_ENTITY_TYPE,
  JOB_STEP_RECORDED,
  jobRunEndedPayload,
  jobStepRecordedPayload,
  principalId,
  substratError,
  type Actor,
  type CheckSubject,
  type Decision,
  type EntityRef,
  type Instant,
  type OperationTarget,
  type ModuleId,
  type PermissionKey,
  type ProcessRunStatus,
  type ScopeId,
  type TenantId,
  type z,
} from '@substrat-run/contracts';
import { assertNoSecret } from './capability.js';
import { parseScopeDelegation, type ScopeDelegation } from './delegation-ceiling.js';
import { operationDeclarationOf } from './module-operations.js';
import {
  approvalOf,
  assertProcessDeclaration,
  ENTITY_HELD,
  holdEntityOf,
  holdingRunOf,
  isAppStarter,
  PROCESS_LEDGER_PREFIX,
  PROCESS_STEP_ABANDONED,
  PROCESS_STEP_STARTED,
  processApprovalStep,
  processApprovalTarget,
  processCompensatedStep,
  processDeadlineOf,
  processStarterOf,
  totalChanges,
  type HoldTerms,
  type ProcessAnswerTally,
  type ProcessDeclaration,
} from './process.js';
import type { OutcomeEventStamp } from './email-intent.js';
import { assertQueueSafe, type JobRunRow } from './job-run.js';
import { KERNEL_ACTOR, kernelOutboxInsertSql } from './kernel-outbox.js';
import { assertAllowed, PermissionDenied } from './permission-checker.js';
import type { ScopedSql } from './scope-host.js';

/** One job, as a module declares it in `ModuleRegistration.jobs`. */
export interface JobDeclaration {
  /**
   * The definition version (D-85): a positive integer, bumped when the payload, cursor or result
   * changes shape. Every run records the version it started in.
   */
  readonly version: number;
  /** What it takes to start a run: a key the module's manifest declares, checked as the caller. */
  readonly start: { readonly permission: PermissionKey };
  /** The payload a run is started with: ids and configuration, parsed before anything is written. */
  readonly payload: z.ZodType;
  /**
   * #3752: the keys a pass of this job holds, as the module's system principal `system:<module>`, on
   * every scope the module runs on. A container pass opens and puts files with them (the target's read
   * and write keys), and nothing else. Seated at provisioning beside the module's schedule keys, listed
   * in `PERMISSIONS.md` beside them, and switched off with them (#1666). Each is a key the manifest
   * declares.
   */
  readonly permissions?: readonly PermissionKey[];
  /**
   * Track C process v0 (`process.ts`): this job is a PROCESS. A run records the person who started
   * it, may hold the entity its operation addresses (`JobStartInput.holdFor`) for `holdMs`, and each
   * pass acts as that person — `pass.scope()` is their door, and the start key is checked for them
   * again before every step — instead of as `system:<module>`.
   */
  readonly process?: ProcessDeclaration;
  /**
   * #3822: the job a run of this one is continued by. When a run ends `done`, a run of `then` starts in
   * the same scope and instance, with this run's result as its payload, in the transaction that wrote
   * the end (`startThenRun`): a crash loses neither, and an end written once starts it once. A live run
   * of `then` for the instance is joined, as `ctx.jobs.start` joins one. A result its payload refuses
   * fails that run on its record, announced like any end. A job of the same module that is not a
   * process, and no chain may come back round.
   */
  readonly then?: string;
}

/** A module's jobs, keyed by name. A name is unique across every module a host registers. */
export type JobDeclarations = Readonly<Record<string, JobDeclaration>>;

/** A declared job, with the module that declared it: the first third of its coalescing key. */
export interface DeclaredJob {
  readonly moduleId: ModuleId;
  readonly name: string;
  readonly declaration: JobDeclaration;
}

/** What `ctx.jobs.start` is handed besides the job's name. */
export interface JobStartInput {
  /** What is being walked: a source id, an episode id. Default `'default'`, one run per scope. */
  instance?: string;
  payload?: unknown;
  /**
   * A process job only: the operation the process will run and its input. The run holds the entity
   * that operation addresses (its declared `permission: { entity, idFrom }`; nothing, for one that
   * addresses no entity by id) for the declared `holdMs`, and the caller must pass that operation's key on that entity to take the hold. A start
   * that joins a live run takes no second hold. The declaration's `holds` are taken whether or not this is given.
   */
  holdFor?: { readonly operation: string; readonly input: unknown };
}

/** What `ctx.jobs.start` answers. */
export interface JobStarted {
  /** The live run: the one this call started, or the one it joined. */
  runId: string;
  /** True when a run for the same `(module, job, instance)` was already live and this call joined it. */
  joined: boolean;
  /** The definition version the live run belongs to, which a joined run may have started under. */
  version: number;
}

/** What `ctx.jobs.approve` is handed besides the job's name. */
export interface JobApproveInput {
  /** The process's instance. Default `'default'`. */
  instance?: string;
  /** The approval, as the process declares it. */
  approval: string;
  /** True approves; false denies, which fails the process (and compensates what it did). */
  approved: boolean;
}

/** What `ctx.jobs.resolve` is handed besides the job's name. */
export interface JobResolveInput {
  /** The process's instance. Default `'default'`. */
  instance?: string;
  /** The step that needs action: the name the run's `last_error` gives. */
  step: string;
  /** `retry` runs the step again; `abandon` fails the process, compensating what came before it. */
  outcome: 'retry' | 'abandon';
}

/** `ctx.jobs`. */
export interface JobVerbs {
  /**
   * Start a run of a declared job, or join the live one for the same instance, inside this
   * operation's transaction: it commits with the operation or not at all.
   */
  start(job: string, input?: JobStartInput): Promise<JobStarted>;
  /**
   * Answer one of a live process's declared approvals, as the caller: checked with the approval's
   * key on the entity the run holds, never by the person who started it, once. The answer commits
   * with the operation, and the run is due at once.
   */
  approve(job: string, input: JobApproveInput): Promise<{ runId: string }>;
  /**
   * Say what becomes of a process step that needs action (`PROCESS_NEEDS_ACTION_NOTE`): only the
   * person who started the process, while they hold its start key. The run is due at once.
   */
  resolve(job: string, input: JobResolveInput): Promise<{ runId: string }>;
}

const JOB_NAME = /^[a-z][a-z0-9-]{0,63}$/;
const MAX_INSTANCE_LENGTH = 200;

/**
 * Every job the registered modules declare, keyed by name — what a host keeps beside its operations.
 * Throws on what would make a start ambiguous or unanswerable: a name two modules declare, a name
 * that is not a slug, a version that is not a positive integer, and a start key the declaring module's
 * manifest does not declare (a key nobody declared is a key no role holds and no diff shows).
 */
export function declaredJobsOf(
  modules: Iterable<{ manifest: { id: string; permissions: readonly { key: string }[] }; jobs?: JobDeclarations }>,
): Map<string, DeclaredJob> {
  const out = new Map<string, DeclaredJob>();
  for (const mod of modules) {
    const moduleId = mod.manifest.id as ModuleId;
    const keys = new Set(mod.manifest.permissions.map((p) => p.key));
    for (const [name, declaration] of Object.entries(mod.jobs ?? {})) {
      const where = `module '${moduleId}' declares job '${name}'`;
      if (!JOB_NAME.test(name)) throw new Error(`${where}: a job name is a lowercase slug (${JOB_NAME.source})`);
      const prior = out.get(name);
      if (prior) throw new Error(`${where}, which module '${prior.moduleId}' already declares: a job name is unique on a host`);
      if (!Number.isInteger(declaration.version) || declaration.version < 1) {
        throw new Error(`${where} with version ${String(declaration.version)}: a definition version is a positive integer`);
      }
      if (!keys.has(declaration.start.permission)) {
        throw new Error(`${where} started by '${declaration.start.permission}', which its manifest does not declare`);
      }
      for (const key of declaration.permissions ?? []) {
        if (!keys.has(key)) throw new Error(`${where} holding '${key}', which its manifest does not declare`);
      }
      for (const [approval, { permission }] of Object.entries(declaration.process?.approvals ?? {})) {
        if (!keys.has(permission)) throw new Error(`${where} approved ('${approval}') by '${permission}', which its manifest does not declare`);
      }
      for (const hold of declaration.process?.holds ?? []) {
        if (!keys.has(hold.permission)) throw new Error(`${where} holding its ${hold.entity} by '${hold.permission}', which its manifest does not declare`);
      }
      if (declaration.process) assertProcessDeclaration(where, declaration.process);
      out.set(name, { moduleId, name, declaration });
    }
  }
  assertThenChains(out);
  return out;
}

/** #3822: each `then` names a job of its own module, neither is a process, and no chain comes back round. */
function assertThenChains(jobs: ReadonlyMap<string, DeclaredJob>): void {
  for (const declared of jobs.values()) {
    const then = declared.declaration.then;
    if (then === undefined) continue;
    const where = `module '${declared.moduleId}' declares job '${declared.name}'`;
    const next = jobs.get(then);
    if (!next || next.moduleId !== declared.moduleId) throw new Error(`${where} with then '${then}', which it does not declare`);
    if (declared.declaration.process || next.declaration.process) {
      throw new Error(`${where} with then '${then}': a process runs as the person who started it, so it neither continues nor is continued by a job`);
    }
    const seen = new Set([declared.name]);
    for (let at: DeclaredJob | undefined = next; at; at = at.declaration.then === undefined ? undefined : jobs.get(at.declaration.then)) {
      if (seen.has(at.name)) throw new Error(`${where} with then '${then}', a chain that comes back to '${at.name}'`);
      seen.add(at.name);
    }
  }
}

/** #3822: the reason a `then` run that could not start is failed with. */
export const JOB_THEN_PAYLOAD_INVALID = 'job_then_payload_invalid';

/**
 * #3822: what `startThenRun` did. `joined`: a run of the next job was already live for the instance,
 * so this result was not its payload and is dropped; the live run keeps the payload it started with.
 * `failed`: the result was not a payload of the next job, so its run was written failed, for the
 * adapter to announce as any end.
 */
export type ThenOutcome =
  | { readonly kind: 'none' }
  | { readonly kind: 'started'; readonly runId: string }
  | { readonly kind: 'joined'; readonly runId: string; readonly job: string; readonly instance: string }
  | { readonly kind: 'failed'; readonly run: JobRunRow };

const NO_THEN: ThenOutcome = { kind: 'none' };

/**
 * #3822: start the declared `then` of a run that just ended `done`, inside the transaction that wrote
 * the end. An adapter calls it where it calls `jobRunEndedOutbox`, with the row as the end left it, so
 * it runs exactly once per end (every end is a compare-and-set on `status = 'running'`). The next run
 * has the same module and instance, the result (`cursor`) as its payload parsed by its own schema, the
 * next job's definition version and the ended run's trace, and acts as `system:<module>` as any
 * non-process run does.
 *
 * A live run of the next job for the instance is joined, as `ctx.jobs.start` joins one: nothing is
 * written, and the dropped result is said so in the outcome and in a warning, since the live run goes
 * on with the payload it started with. A result the next job's payload refuses — its parse fails,
 * or the schema itself throws (a throwing transform, or an async refine a synchronous parse cannot
 * run), or it is not queue-safe — writes that run failed on its record. Never throws for the payload:
 * the run before it already ended, and a throw would undo that end and run its pass again.
 */
export function startThenRun(
  sql: ScopedSql,
  ended: JobRunRow,
  jobs: ReadonlyMap<string, DeclaredJob>,
  mintId: () => string,
  now: string,
): ThenOutcome {
  if (ended.status !== 'done') return NO_THEN;
  const declared = jobs.get(ended.job);
  if (!declared || declared.moduleId !== ended.module_id || declared.declaration.then === undefined) return NO_THEN;
  const next = jobs.get(declared.declaration.then);
  if (!next || next.moduleId !== ended.module_id) return NO_THEN;
  let payload: unknown = null;
  let why: string | null = null;
  try {
    const parsed = next.declaration.payload.safeParse(ended.cursor === null ? null : resultOf(ended.cursor));
    if (parsed.success) {
      payload = parsed.data ?? null;
      assertQueueSafe(payload, 'payload');
    } else {
      why = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ');
    }
  } catch (e) {
    why = `the payload schema threw: ${e instanceof Error ? e.message : String(e)}`;
  }
  const id = mintId();
  const base = [id, ended.module_id, next.name, ended.instance] as const;
  if (why !== null) {
    const note = `${JOB_THEN_PAYLOAD_INVALID}: the result of '${ended.job}' run ${ended.id} is not a '${next.name}' payload — ${why}`;
    sql.exec(
      `INSERT INTO _substrat_job_runs
         (id, module_id, job, instance, payload, subject_id, status, cursor, counters, attempts,
          last_error, started_at, updated_at, next_attempt_at, ended_at, definition_version, trace_id)
       VALUES (?, ?, ?, ?, 'null', NULL, 'failed', NULL, '{}', 0, ?, ?, ?, NULL, ?, ?, ?)`,
      [...base, note, now, now, now, next.declaration.version, ended.trace_id ?? null],
    );
    const run = sql.query<JobRunRow>('SELECT * FROM _substrat_job_runs WHERE id = ?', [id])[0];
    return run ? { kind: 'failed', run } : NO_THEN;
  }
  // The coalescing statement `ctx.jobs.start` writes: one live run per (module, job, instance).
  const { changes } = sql.exec(
    `INSERT INTO _substrat_job_runs
       (id, module_id, job, instance, payload, subject_id, status, cursor, counters, attempts,
        last_error, started_at, updated_at, next_attempt_at, ended_at, definition_version, trace_id)
     SELECT ?, ?, ?, ?, ?, NULL, 'running', NULL, '{}', 0, NULL, ?, ?, NULL, NULL, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM _substrat_job_runs WHERE module_id = ? AND job = ? AND instance = ? AND status = 'running'
      )`,
    [...base, JSON.stringify(payload), now, now, next.declaration.version, ended.trace_id ?? null, ended.module_id, next.name, ended.instance],
  );
  if (changes > 0) return { kind: 'started', runId: id };
  const [live] = sql.query<{ id: string }>(
    `SELECT id FROM _substrat_job_runs WHERE module_id = ? AND job = ? AND instance = ? AND status = 'running' ORDER BY id DESC LIMIT 1`,
    [ended.module_id, next.name, ended.instance],
  );
  const joined = { kind: 'joined', runId: live?.id ?? '', job: next.name, instance: ended.instance } as const;
  console.warn(
    JSON.stringify({
      event: JOB_THEN_JOINED,
      message: `the result of '${ended.job}' run ${ended.id} was not passed on: a '${next.name}' run for instance '${ended.instance}' was already live, and keeps its own payload`,
      module: ended.module_id,
      endedRun: ended.id,
      liveRun: joined.runId,
    }),
  );
  return joined;
}

/** #3822: the warning a `then` start that joined a live run writes. */
declare const console: { warn(message: string): void };
export const JOB_THEN_JOINED = 'job_then_joined';

/**
 * D-90: every operation of a module that declares `waits` names a process job the same module
 * declares. Thrown at registration, beside `declaredJobsOf`: a wait on a job nobody starts as a
 * process would answer every call at once, and look like a wait that worked.
 */
export function assertWaitsNameProcesses(
  moduleId: string,
  /** The registration's `operations`: a bound value carries its declaration (`operationDeclarationOf`). */
  operations: unknown,
  jobs: JobDeclarations | undefined,
): void {
  for (const [name, op] of Object.entries(operationDeclarationOf(operations) ?? {})) {
    const job = (op as { waits?: { job?: unknown } }).waits?.job;
    if (job === undefined) continue;
    if (typeof job !== 'string' || !jobs?.[job]?.process) {
      throw new Error(
        `module '${moduleId}' declares that '${name}' waits for job '${String(job)}', which it does not declare as a process ` +
          '(a job with `process`): a route waits only for a process the same module starts',
      );
    }
  }
}

/** What `processRunStatusFor` reads, from one scope's spine. */
export interface ProcessRunStatusDeps {
  sql: ScopedSql;
  /** The declared jobs (`declaredJobsOf`). */
  jobs: ReadonlyMap<string, DeclaredJob>;
  /**
   * Who is asking: a person following a process, or (rule 12 of `process.ts`) the app that started
   * one by a queued call, reading its own run through its peer door.
   */
  subject: CheckSubject;
  /** The asker's check, for the job's start key on the entity the run holds. */
  check: (permission: PermissionKey, entity: EntityRef) => Promise<Decision>;
}

/** The longest run id a status read looks up; a ulid is 26 characters. */
const MAX_RUN_ID_LENGTH = 64;

/**
 * A process run's status, for the person following it (D-90, the status address of an operation
 * declared to wait): the person who started it, or one who holds the job's start key on the entity
 * the run holds (K-77 Q4). `null` for every other asker, as for a run that does not exist, a run of a
 * job that is not a declared process, and an asker who is not a person, so the answer never tells a
 * stranger that a run is there.
 *
 * A run another app started by a queued call (`process.ts` rule 12) answers that app alone, from the
 * instance that started it, and never a person: not even one holding the start key on the held
 * entity, since the status address is a person's and the run is not one person's to follow.
 */
export async function processRunStatusFor(deps: ProcessRunStatusDeps, runId: string): Promise<ProcessRunStatus | null> {
  const asker = processStarterOf(deps.subject);
  if (asker === null) return null;
  if (typeof runId !== 'string' || runId.length === 0 || runId.length > MAX_RUN_ID_LENGTH) return null;
  const [run] = deps.sql.query<{
    id: string;
    module_id: string;
    job: string;
    status: string;
    started_by: string | null;
    hold_entity_type: string | null;
    hold_entity_id: string | null;
    started_at: string;
    ended_at: string | null;
  }>(
    `SELECT id, module_id, job, status, started_by, hold_entity_type, hold_entity_id, started_at, ended_at
       FROM _substrat_job_runs WHERE id = ?`,
    [runId],
  );
  if (!run) return null;
  const declared = deps.jobs.get(run.job);
  if (!declared?.declaration.process || declared.moduleId !== run.module_id) return null;
  if (run.started_by === null || run.started_by !== asker) {
    // Rule 12: an app reads only the run it started; a run an app started is not a person's to read.
    if (deps.subject.kind !== 'principal' || (run.started_by !== null && isAppStarter(run.started_by))) return null;
    if (run.hold_entity_type === null || run.hold_entity_id === null) return null;
    const decision = await deps.check(declared.declaration.start.permission, {
      entityType: run.hold_entity_type,
      entityId: run.hold_entity_id,
    } as EntityRef);
    if (!decision.allowed) return null;
  }
  const status = run.status === 'done' || run.status === 'failed' ? run.status : 'running';
  return { id: run.id, job: run.job, status, startedAt: run.started_at, endedAt: run.ended_at };
}

/**
 * #3752: the keys a module's declared jobs hold as its system principal, deduplicated. Each host seats
 * them where it seats the module's schedule keys, with the same statement, so a revoked one stays
 * revoked and a module switched off gets none.
 */
export function jobSystemKeysOf(jobs: JobDeclarations | undefined): string[] {
  const keys = new Set<string>();
  for (const declaration of Object.values(jobs ?? {})) for (const key of declaration.permissions ?? []) keys.add(key);
  return [...keys].sort();
}

/**
 * #3823 item 3: the job keys a scope's drive seats before it runs any pass, for every module the
 * scope runs: `system:<module>` holding each key its declared jobs name (`jobSystemKeysOf`), on the
 * scope. A provision seats these too, but an install that gains a job, or a job a key, on a promote
 * holds none of them until its reconcile lands (the pure host has no reconcile but a re-provision).
 * A pass run in that window had its writes refused and was retried, so its work ran again. The
 * drive's seat closes the window with the provision's own statement (`seatScopeTuple`): a missing
 * key is created, a revoked one stays revoked, and a module switched off on the scope gets none. It
 * seats only what the running code declares, which is what the reconcile would seat.
 */
export function jobKeySeats(
  modules: readonly { readonly id: string; readonly jobKeys: readonly string[] }[],
  scopeId: string,
): { subject: string; relation: string; object: string; expires_at: null }[] {
  return modules.flatMap((m) =>
    m.jobKeys.map((key) => ({ subject: `system:${m.id}`, relation: `granted:${key}`, object: `scope:${scopeId}`, expires_at: null })),
  );
}

/**
 * K-77 as amended 2026-12-11 (D-90 step 3): the delegation a process runs under when a peer call
 * carrying the person started it. Kept on the run (`started_under`) and handed back to the starter's
 * door at every step, so each step decides as that call did: the person's own holdings under the
 * delegated ceiling, the calling app admitted at the peer door (declared, switched on) each time.
 * The roles a call carried for the person (D-96) are not kept: they hold for that one call only, so
 * a step holds what the person holds here.
 */
export interface ProcessDelegation {
  readonly actor: string;
  readonly scope: readonly string[];
  readonly via: { readonly vertical: string; readonly scope: string; readonly tenantSlug?: string };
}

/**
 * The delegation a process may start under, from the call's: a peer call (`via`) carrying the person,
 * which may write. Undefined for any other delegation (an MCP client's, one held to reads, a call
 * asking who a person is), none of which may start a process (`process_start_not_own`).
 */
export function processDelegationOf(delegation: ScopeDelegation | undefined): ProcessDelegation | undefined {
  const via = delegation?.via;
  if (!delegation || !via || via.asks !== undefined || delegation.readOnly || delegation.ownKeys) return undefined;
  return {
    actor: delegation.actor,
    scope: [...new Set(delegation.scope)].sort(),
    via: { vertical: via.vertical, scope: via.scope, ...(via.tenantSlug !== undefined ? { tenantSlug: via.tenantSlug } : {}) },
  };
}

/**
 * A keyed replay skips the handler and the live-run join check. Its subject already covers the
 * person, actor and ceiling, but two installs can share all three. Check the recorded runs before
 * returning any result or announcing a run, without changing ordinary calls' replay keys.
 */
export function assertProcessReplay(sql: ScopedSql, runs: readonly { runId: string }[], delegation?: ScopeDelegation): void {
  if (!delegation || !runs.length) return;
  const under = processDelegationOf(delegation);
  const expected = under && JSON.stringify(under);
  for (const { runId } of runs) {
    const [run] = sql.query<{ started_under: string | null }>(
      'SELECT started_under FROM _substrat_job_runs WHERE id = ?', [runId],
    );
    if (!expected || run?.started_under !== expected) {
      throw substratError('conflict', 'the original process start did not run under this delegation', {
        reason: 'process_started_by_another',
      });
    }
  }
}

/**
 * The delegation a process run's starter door re-applies (`started_under`), or undefined for a run its
 * starter started directly. A value that does not parse as one throws, so the step is refused rather
 * than run as the person with no ceiling.
 */
export function startedUnderOf(text: string | null | undefined): ScopeDelegation | undefined {
  if (text === null || text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw substratError('forbidden', 'process: the delegation this run started under does not read', { reason: 'process_delegation_unreadable' });
  }
  const parsed = parseScopeDelegation(value);
  if (!parsed?.via) {
    throw substratError('forbidden', 'process: the delegation this run started under names no calling app', { reason: 'process_delegation_unreadable' });
  }
  return parsed;
}

export interface JobVerbDeps {
  /** RAW spine access inside the operation's own transaction. */
  sql: ScopedSql;
  /** The declared jobs (`declaredJobsOf`). */
  jobs: ReadonlyMap<string, DeclaredJob>;
  /** The operation's OWN check, so the start is one of its authorizations. */
  check: (permission: PermissionKey, entity?: EntityRef) => Promise<Decision>;
  /** Process v0: the entity an operation of this host addresses by id, for a process's hold. */
  targetOf?: (operation: string) => OperationTarget | undefined;
  now: Instant;
  mintId: () => string;
  assertWrites: (verb: string) => void;
  /** Who is calling. A consumer's system actor's checks allow everything, so it may not start a run. */
  subject: CheckSubject;
  /**
   * D-90, `process.ts` rule 12 (a proposed K-77 amendment): the call is a queued `peer-invoke` the
   * platform delivered, as its door says (`InvokeOptions.queued`). Only then may another app, the
   * `vertical` subject, start a process. Absent, it may not.
   */
  queued?: boolean;
  /**
   * Process v0: the call is not the person's own — made under an impersonation session (K-42) or a
   * delegation (#3161). A process acts as its starter for as long as its hold lasts, through their
   * plain door, so neither the session's stamp and end nor the delegation's ceiling would follow it
   * into its steps. Such a call may not start a process (`process_start_not_own`).
   */
  onBehalf?: 'impersonation' | 'delegation';
  /**
   * K-77 as amended 2026-12-11: with `onBehalf: 'delegation'`, the delegation when it is a peer call
   * carrying the person (`processDelegationOf`). Such a call MAY start a process; the run keeps it
   * (`started_under`) and its every step re-applies it. Absent, a delegated call starts none.
   */
  startedUnder?: ProcessDelegation;
  /**
   * The caller's standing authority, without the roles a call carries for itself alone (D-96).
   * Present when the call carries roles. A process started under a peer call re-checks the person
   * at every step without them, so its start key must be held standing, as a capability's must.
   */
  standing?: (permission: PermissionKey, entity?: EntityRef) => Promise<Decision>;
  /**
   * The secrets this operation has minted (#1672): a run's record is persisted and read back by a
   * pass, so it may not carry one, the same tripwire `ctx.emit` and `ctx.sql` apply.
   */
  minted: readonly string[];
  /**
   * Where `approve` and `resolve` count the rows they write — the run's ledger and wake — so the
   * operation's `watchHeldTarget` does not take them for a write to the held entity.
   */
  answers?: ProcessAnswerTally;
  /**
   * §6 row 30: the W3C trace id of the call, recorded on a run it starts, so the events the run's end
   * writes carry it and a trace read of this call follows it into the run. Absent or null = none.
   */
  traceId?: string | null;
  /**
   * D-90 (`waits`): told of the process run each start started or joined, inside the transaction. A
   * host reports what it heard to the caller (`InvokeOptions.onProcessStarted`) only once the call
   * commits, so a route declared to wait learns the run without the handler handing it out.
   */
  onProcessStarted?: (started: { job: string; runId: string }) => void;
}

const VERB = 'ctx.jobs.start';

/** A live process run, as the answering verbs read it. */
interface LiveProcessRun {
  id: string;
  started_by: string | null;
  hold_entity_type: string | null;
  hold_entity_id: string | null;
}

/**
 * The live run of process `job` an answer is for: declared a process, answered by a person in their
 * own call, running, and not in a pass's hands (`process_busy`, see `process.ts`).
 */
function liveProcessRun(deps: JobVerbDeps, verb: string, job: string, instance: unknown): { declared: DeclaredJob; run: LiveProcessRun } {
  deps.assertWrites(verb);
  const declared = deps.jobs.get(job);
  if (!declared?.declaration.process) {
    throw substratError('validation_failed', `${verb}: '${job}' is not a process a module this host registers declares`, {
      reason: 'job_not_a_process',
    });
  }
  if (deps.subject.kind !== 'principal') {
    throw substratError('forbidden', `${verb}: only a person answers a process`, { reason: 'process_answer_not_principal' });
  }
  if (deps.onBehalf) {
    throw substratError('forbidden', `${verb}: a call made on someone's behalf does not answer a process for them`, {
      reason: 'process_answer_not_own',
    });
  }
  const key = instance ?? 'default';
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_INSTANCE_LENGTH) {
    throw substratError('validation_failed', `${verb}: instance is a non-empty string of at most ${MAX_INSTANCE_LENGTH} characters`, {
      reason: 'job_instance_invalid',
    });
  }
  const [run] = deps.sql.query<LiveProcessRun & { lease_owner: string | null; next_attempt_at: string | null }>(
    `SELECT id, started_by, hold_entity_type, hold_entity_id, lease_owner, next_attempt_at FROM _substrat_job_runs
      WHERE module_id = ? AND job = ? AND instance = ? AND status = 'running'
      ORDER BY id DESC LIMIT 1`,
    [declared.moduleId, job, key],
  );
  if (!run) throw substratError('not_found', `${verb}: no '${job}' process is running for this instance`, { reason: 'process_not_running' });
  // While a pass holds the live lease, its claim may already have read the ledger: an answer now
  // could be buried by the park that pass is about to write. Refused, to be tried again.
  if (run.lease_owner !== null && run.next_attempt_at !== null && run.next_attempt_at > deps.now) {
    throw substratError('conflict', `${verb}: the '${job}' process is taking a step; try again in a moment`, { reason: 'process_busy' });
  }
  return { declared, run };
}

/** Run `write`, counting the rows it changes as the kernel's answer to a process (`deps.answers`). */
function answering(deps: JobVerbDeps, write: () => void): void {
  const before = totalChanges(deps.sql);
  write();
  if (deps.answers) deps.answers.rows += totalChanges(deps.sql) - before;
}

/** Make a parked run due at once: an answer it waited for has landed. */
function wake(deps: JobVerbDeps, runId: string): void {
  deps.sql.exec(`UPDATE _substrat_job_runs SET next_attempt_at = NULL, updated_at = ? WHERE id = ? AND status = 'running'`, [deps.now, runId]);
}

export function createJobVerbs(deps: JobVerbDeps): JobVerbs {
  return {
    async approve(job, input) {
      const verb = 'ctx.jobs.approve';
      const { declared, run } = liveProcessRun(deps, verb, job, input?.instance);
      const name = input?.approval;
      const approval = typeof name === 'string' ? declared.declaration.process!.approvals?.[name] : undefined;
      if (!approval) {
        throw substratError('validation_failed', `${verb}: '${job}' declares no approval '${String(name)}'`, {
          reason: 'process_approval_not_declared',
        });
      }
      if (typeof input.approved !== 'boolean') {
        throw substratError('validation_failed', `${verb}: approved is true or false`, { reason: 'process_approval_invalid' });
      }
      const by = String(deps.subject.id);
      if (run.started_by === by) {
        throw substratError('forbidden', `${verb}: the person who started a process does not approve it`, { reason: 'process_self_approval' });
      }
      assertAllowed(await deps.check(approval.permission, processApprovalTarget(run)));
      const step = processApprovalStep(name as string);
      const answered = deps.sql.query(`SELECT 1 FROM _substrat_job_steps WHERE run_id = ? AND step = ? AND result IS NOT NULL`, [run.id, step]);
      if (answered.length > 0) {
        throw substratError('conflict', `${verb}: '${String(name)}' was already answered`, { reason: 'process_approval_answered' });
      }
      answering(deps, () => {
        deps.sql.exec(
          `INSERT INTO _substrat_job_steps (run_id, step, result, attempts, last_error, recorded_at) VALUES (?, ?, ?, 0, NULL, ?)
           ON CONFLICT (run_id, step) DO UPDATE SET result = excluded.result, recorded_at = excluded.recorded_at`,
          [run.id, step, JSON.stringify({ by, approved: input.approved, at: deps.now }), deps.now],
        );
        wake(deps, run.id);
      });
      return { runId: run.id };
    },

    async resolve(job, input) {
      const verb = 'ctx.jobs.resolve';
      const { declared, run } = liveProcessRun(deps, verb, job, input?.instance);
      if (run.started_by !== String(deps.subject.id)) {
        throw substratError('forbidden', `${verb}: only the person who started a process says what becomes of its step`, {
          reason: 'process_resolve_not_starter',
        });
      }
      assertAllowed(await deps.check(declared.declaration.start.permission));
      const step = input?.step;
      const outcome = input?.outcome;
      if (typeof step !== 'string' || (outcome !== 'retry' && outcome !== 'abandon')) {
        throw substratError('validation_failed', `${verb}: a step name, and an outcome of 'retry' or 'abandon'`, { reason: 'process_resolve_invalid' });
      }
      const waiting = deps.sql.query(
        `SELECT 1 FROM _substrat_job_steps WHERE run_id = ? AND step = ? AND result IS NULL AND last_error = ?`,
        [run.id, step, PROCESS_STEP_STARTED],
      );
      if (waiting.length === 0) {
        throw substratError('conflict', `${verb}: step '${step}' of this process does not need action`, { reason: 'process_step_not_waiting' });
      }
      answering(deps, () => {
        if (outcome === 'retry') {
          deps.sql.exec(`DELETE FROM _substrat_job_steps WHERE run_id = ? AND step = ?`, [run.id, step]);
        } else {
          deps.sql.exec(`UPDATE _substrat_job_steps SET last_error = ?, recorded_at = ? WHERE run_id = ? AND step = ?`, [
            PROCESS_STEP_ABANDONED, deps.now, run.id, step,
          ]);
        }
        deps.sql.exec(`UPDATE _substrat_job_runs SET last_error = NULL WHERE id = ?`, [run.id]);
        wake(deps, run.id);
      });
      return { runId: run.id };
    },

    async start(job, input = {}) {
      deps.assertWrites(VERB);
      const declared = deps.jobs.get(job);
      if (!declared) {
        throw substratError('validation_failed', `${VERB}: '${job}' is not a job a module this host registers declares`, {
          reason: 'job_not_declared',
        });
      }
      if (deps.subject.kind === 'vertical') {
        // Rule 12 of `process.ts`: another app starts a process, by a queued call, and nothing else.
        // Its checks are its own grants (`vertical:<slug>`), so the declared key means what it says.
        if (deps.subject.asks !== undefined) {
          throw substratError('forbidden', `${VERB}: an app asking who a person is starts nothing`, { reason: 'job_start_asks_person' });
        }
        if (!declared.declaration.process) {
          throw substratError('forbidden', `${VERB}: another app may start a process, and '${job}' is a job that is not one`, {
            reason: 'job_start_not_principal',
          });
        }
        if (deps.queued !== true) {
          throw substratError(
            'forbidden',
            `${VERB}: another app starts a process only by a queued call (ctx.requestPlatform with a 'peer-invoke' intent); ` +
              'a synchronous call does not',
            { reason: 'process_start_not_queued' },
          );
        }
      } else if (deps.subject.kind !== 'principal') {
        throw substratError(
          'forbidden',
          `${VERB}: only an operation's caller may start a run — a ${deps.subject.kind} actor's checks allow everything, ` +
            'so the declared key would be vacuous',
          { reason: 'job_start_not_principal' },
        );
      }
      const instance = input.instance ?? 'default';
      if (typeof instance !== 'string' || instance.length === 0 || instance.length > MAX_INSTANCE_LENGTH) {
        throw substratError('validation_failed', `${VERB}: instance is a non-empty string of at most ${MAX_INSTANCE_LENGTH} characters`, {
          reason: 'job_instance_invalid',
        });
      }
      assertAllowed(await deps.check(declared.declaration.start.permission));
      const parsed = declared.declaration.payload.safeParse(input.payload);
      if (!parsed.success) {
        throw substratError('validation_failed', `${VERB}: '${job}' payload — ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`, {
          reason: 'job_payload_invalid',
        });
      }
      const payload = parsed.data ?? null;
      assertQueueSafe(payload, 'payload');
      assertNoSecret(`${VERB}: '${job}'`, { instance, payload }, deps.minted);
      const runId = deps.mintId();
      const { moduleId } = declared;
      const { version, process } = declared.declaration;
      // K-77 as amended 2026-12-11: a peer call carrying the person may start one, kept to its terms.
      const under = process && deps.onBehalf === 'delegation' ? deps.startedUnder : undefined;
      if (process && deps.onBehalf && under === undefined) {
        throw substratError(
          'forbidden',
          `${VERB}: '${job}' is a process, which runs as the person who starts it; a call made under ${deps.onBehalf === 'impersonation' ? 'an impersonation session' : 'a delegation that is not a peer call carrying them'} is not theirs to start one with`,
          { reason: 'process_start_not_own' },
        );
      }
      if (under && deps.standing && !(await deps.standing(declared.declaration.start.permission)).allowed) {
        throw new PermissionDenied(
          `${VERB}: '${job}' is a process that runs as the person at every step, without the roles this call ` +
            `carries; they hold '${declared.declaration.start.permission}' only through those roles (D-96)`,
        );
      }
      const startedBy = process ? processStarterOf(deps.subject) : null;
      const startedUnder = under ? JSON.stringify(under) : null;
      const hold = process ? await takeHold(deps, job, process, input.holdFor, payload, moduleId, instance) : null;
      // Process v1 (rule 11): a process that holds nothing is bounded by a deadline instead, written
      // into its terms as it starts, so the run keeps the terms it started under.
      const terms: HoldTerms | null =
        hold?.terms ?? (process && hold === null
          ? { also: [], admits: [], deadline: processDeadlineOf(deps.now, process) }
          : null);
      if (!process && input.holdFor !== undefined) {
        throw substratError('validation_failed', `${VERB}: '${job}' is not a process, so it holds nothing`, { reason: 'job_not_a_process' });
      }
      // One statement, so a concurrent start cannot insert a second live run: the coalescing rule
      // `startJobRun` keeps, as the attachment text run writes it (`attachment-text.ts`).
      deps.sql.exec(
        `INSERT INTO _substrat_job_runs
           (id, module_id, job, instance, payload, subject_id, status, cursor, counters, attempts,
            last_error, started_at, updated_at, next_attempt_at, ended_at, definition_version,
            started_by, hold_entity_type, hold_entity_id, hold_until, hold_terms, trace_id, started_under)
         SELECT ?, ?, ?, ?, ?, NULL, 'running', NULL, '{}', 0, NULL, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE NOT EXISTS (
            SELECT 1 FROM _substrat_job_runs
             WHERE module_id = ? AND job = ? AND instance = ? AND status = 'running'
          )`,
        [
          runId, moduleId, job, instance, JSON.stringify(payload), deps.now, deps.now, version,
          startedBy, hold?.entity?.entityType ?? null, hold?.entity?.entityId ?? null, hold?.until ?? null,
          terms ? JSON.stringify(terms) : null, deps.traceId ?? null, startedUnder,
          moduleId, job, instance,
        ],
      );
      const [live] = deps.sql.query<{ id: string; definition_version: number | null; started_by: string | null; started_under: string | null }>(
        `SELECT id, definition_version, started_by, started_under FROM _substrat_job_runs
          WHERE module_id = ? AND job = ? AND instance = ? AND status = 'running'
          ORDER BY id DESC LIMIT 1`,
        [moduleId, job, instance],
      );
      if (!live) throw new Error(`${VERB}: no live run for '${job}' after the start`);
      // A process acts as the person who started it, so another person cannot join it: their start
      // would otherwise run as someone else. Nor can the same person under other terms: a run started
      // through an app keeps that app's ceiling, and one started directly keeps none. Thrown inside the
      // operation, so nothing it wrote stays.
      if (process && live.id !== runId && (live.started_by !== startedBy || (live.started_under ?? null) !== startedUnder)) {
        throw substratError('conflict', `${VERB}: a '${job}' process for this instance was started by someone else and is still running`, {
          reason: 'process_started_by_another',
        });
      }
      if (process) deps.onProcessStarted?.({ job, runId: live.id });
      // A run started by host code before this field existed has none; it reads as the oldest.
      return { runId: live.id, joined: live.id !== runId, version: live.definition_version ?? 1 };
    },
  };
}

/**
 * The hold a start takes: the entity `holdFor`'s operation addresses, checked as the caller with that
 * operation's key on it, and every entity the declaration's `holds` names, read off the parsed payload
 * and checked with its own key. Refused while another live process holds any of them. A start that
 * will join the instance's live run takes none (the live run's hold stands).
 */
async function takeHold(
  deps: JobVerbDeps,
  job: string,
  process: ProcessDeclaration,
  holdFor: JobStartInput['holdFor'],
  payload: unknown,
  moduleId: ModuleId,
  instance: string,
): Promise<{ entity: EntityRef | null; until: string; terms: HoldTerms | null } | null> {
  const joins = deps.sql.query(
    `SELECT 1 FROM _substrat_job_runs WHERE module_id = ? AND job = ? AND instance = ? AND status = 'running'`,
    [moduleId, job, instance],
  ).length > 0;
  if (joins) return null;
  let addressed: { entity: EntityRef; key: string } | null = null;
  if (holdFor !== undefined) {
    if (typeof holdFor?.operation !== 'string') {
      throw substratError('validation_failed', `${VERB}: holdFor names the operation the process will run`, { reason: 'process_hold_unaddressed' });
    }
    addressed = holdEntityOf(deps.targetOf?.(holdFor.operation), holdFor.operation, holdFor.input);
  }
  const wanted = addressed ? [addressed] : [];
  for (const hold of process.holds ?? []) {
    const extra = holdEntityOf({ entity: hold.entity, idFrom: hold.idFrom, key: hold.permission }, job, payload);
    if (extra && !wanted.some((w) => w.entity.entityType === extra.entity.entityType && w.entity.entityId === extra.entity.entityId)) {
      wanted.push(extra);
    }
  }
  if (wanted.length === 0) return null;
  for (const { entity, key } of wanted) {
    assertAllowed(await deps.check(key as PermissionKey, entity));
    const holder = holdingRunOf(deps.sql, entity, deps.now);
    if (holder !== null) {
      throw substratError('conflict', `${VERB}: ${entity.entityType}:${entity.entityId} is already held by a process in progress (run ${holder})`, {
        reason: ENTITY_HELD,
      });
    }
  }
  const also = (addressed ? wanted.slice(1) : wanted).map((w) => w.entity);
  const admits = [...(process.admits ?? [])];
  return {
    entity: addressed?.entity ?? null,
    until: new Date(Date.parse(deps.now) + process.holdMs).toISOString(),
    terms: also.length > 0 || admits.length > 0 ? { also, admits } : null,
  };
}

/**
 * When the scope's earliest declared run is due, in epoch milliseconds, or null when none is: what a
 * Durable Object scope arms its one alarm for beside its due schedules (K-69). A run held by a pass is
 * due at its lease's expiry, which is when a takeover may claim it; one waiting out a backoff, at the
 * backoff's end. Only declared jobs count: a run of a job no registered module declares is host
 * code's, driven by whoever registered it.
 */
export function jobRunDueAt(sql: ScopedSql, jobs: ReadonlyMap<string, DeclaredJob>): number | null {
  if (jobs.size === 0) return null;
  const rows = sql.query<{ module_id: string; job: string; due: string }>(
    `SELECT module_id, job, MIN(COALESCE(next_attempt_at, started_at)) AS due
       FROM _substrat_job_runs WHERE status = 'running' GROUP BY module_id, job`,
  );
  let earliest: number | null = null;
  for (const row of rows) {
    const declared = jobs.get(row.job);
    if (!declared || declared.moduleId !== row.module_id) continue;
    const due = Date.parse(row.due);
    if (Number.isFinite(due) && (earliest === null || due < earliest)) earliest = due;
  }
  return earliest;
}

/** The scope a job store writes for: what a `job.run-ended` event is stamped with. */
export interface JobRunScope {
  readonly tenantId: TenantId;
  readonly scopeId: ScopeId;
}

/**
 * Whose a run's end is: the run's declared subject, else the person who started it (a process records
 * its starter; an app starter is not a person). Its error text and result can be about that person, so
 * a subject erasure blanks this copy as it does the run's row, and the lake seals it. A run naming
 * nobody, as a job an operation starts does, stays `none`.
 */
function runEndedClass(run: JobRunRow): { piiClass: 'direct'; subjectId: string } | { piiClass: 'none' } {
  const starter = run.started_by != null && !isAppStarter(run.started_by) ? run.started_by : null;
  const subject = dataSubjectId.safeParse(run.subject_id ?? starter);
  return subject.success ? { piiClass: 'direct', subjectId: subject.data } : { piiClass: 'none' };
}

/**
 * The outbox write that announces a declared run's end (D-85, `job.run-ended`), or null when there is
 * none to write: the run is still `running`, or it is not a declared job's (no definition version —
 * the kernel's own text run, a host's `startJobRun`).
 *
 * An adapter calls it with the row as its terminal write left it, INSIDE that write's transaction,
 * and only when that write is the one that ended the run. Every write that ends a run is a
 * compare-and-set on `status = 'running'` (`JOB_RUN_PATCH_SQL`, `JOB_RUN_MISS_SETTLE_SQL`), so a run
 * ends once, and is announced once, with its outcome or not at all.
 */
export function jobRunEndedOutbox(
  run: JobRunRow,
  stamp: OutcomeEventStamp,
): { sql: string; params: (string | number | null)[] } | null {
  if ((run.status !== 'done' && run.status !== 'failed') || run.definition_version == null) return null;
  const endedAt = run.ended_at ?? stamp.now;
  const payload = jobRunEndedPayload.parse({
    runId: run.id,
    module: run.module_id,
    job: run.job,
    instance: run.instance,
    status: run.status,
    definitionVersion: run.definition_version,
    counters: countersOf(run.counters),
    lastError: run.status === 'failed' ? run.last_error : null,
    startedAt: run.started_at,
    endedAt,
    ...(run.status === 'done' && run.cursor !== null ? { result: resultOf(run.cursor) } : {}),
  });
  const event = domainEvent.parse({
    id: eventId.parse(stamp.mintEventId(Date.parse(stamp.now))),
    type: JOB_RUN_ENDED,
    schemaVersion: 1,
    occurredAt: endedAt,
    tenantId: stamp.tenantId,
    scopeId: stamp.scopeId,
    actor: KERNEL_ACTOR,
    entity: { entityType: JOB_RUN_ENTITY_TYPE, entityId: run.id },
    ...runEndedClass(run),
    payload,
  });
  return kernelOutboxInsertSql(event, stamp.version, run.trace_id ?? null);
}

/**
 * §6 row 30: the most `job.step-recorded` events one run's end writes. The outbox has no per-transaction
 * cap of its own (the platform-request caps, `MAX_PENDING_PLATFORM_REQUESTS` and
 * `MAX_PENDING_CONNECTOR_DISPATCHES`, 32 each, bound intents, not events), and a process's ledger grows
 * with every step it takes across its parked passes, so the bound is set here, at the same order: the
 * end of a run writes at most this many records, then one `omitted` record counting the rest, then
 * `job.run-ended`. The records that name a person (approvals, compensations) are written first.
 */
export const JOB_STEP_RECORDS_MAX = 32;

/** The ledger rows that name a person, and are kept once a process ends: `:approval:<name>`, `:compensated:<step>`. */
const NAMES_A_PERSON = `(substr(step, 1, 10) = ':approval:' OR substr(step, 1, 13) = ':compensated:')`;

/**
 * A step row that records an act: it finished (a memo) or says why not (an error, or the kernel's
 * `:started` / `:abandoned` marks). A row with neither is a placeholder for a step that never ran — a
 * door deferral before the call (`runJobPass`) takes its started mark back that way — and is no act.
 */
const RAN = `(result IS NOT NULL OR last_error IS NOT NULL)`;

/**
 * §6 row 30: a process run's step ledger, read for its end — the rows that record an act (every step
 * that ran, and the rows that name a person; never the kernel's bookkeeping or a step that never ran), those naming a person first, then
 * oldest first, at most `JOB_STEP_RECORDS_MAX`, each with how many there are in all. A step's memo is
 * never read: `result` is returned only for a row that names a person, and `completed` says whether a
 * step finished. Both adapters read it in the transaction that ends the run, before `jobRunLedgerOutbox`.
 *
 * Params: run_id, limit.
 */
export const JOB_LEDGER_READ_SQL = `SELECT step, CASE WHEN ${NAMES_A_PERSON} THEN result END AS result,
     (result IS NOT NULL) AS completed, attempts, last_error, recorded_at, COUNT(*) OVER () AS total
   FROM _substrat_job_steps
  WHERE run_id = ? AND ((substr(step, 1, 1) != ':' AND ${RAN}) OR ${NAMES_A_PERSON})
  ORDER BY ${NAMES_A_PERSON} DESC, recorded_at, step
  LIMIT ?`;

/** One ledger row, as `JOB_LEDGER_READ_SQL` returns it. */
export interface JobLedgerRow {
  readonly step: string;
  /** The row's JSON for a row that names a person; null for a step (its memo is not read). */
  readonly result: string | null;
  /** 1 when the step finished (its memo is written), else 0. */
  readonly completed: number;
  readonly attempts: number;
  readonly last_error: string | null;
  readonly recorded_at: string;
  /** How many rows record an act, in all: more than were read means some are left out. */
  readonly total: number;
}

/**
 * §6 row 30: the statement a COMMITTED pass drops its run's step ledger with. A job's ledger stays per
 * pass, as `job-run.ts` argues. A process commits only when it ends `done` (`process.ts`), and keeps the
 * rows that name a person — who answered each approval, whom each compensation acted for — for as long
 * as the run's record is kept, as a failed run keeps its whole ledger; its memos and the kernel's
 * bookkeeping (which holds the app's compensation inputs) go as they always did. An adapter runs it
 * after the run's end is announced, so the announcement reads the steps it drops.
 *
 * Params: run_id, run_id.
 */
export const JOB_STEPS_DROP_SQL = `DELETE FROM _substrat_job_steps WHERE run_id = ?
   AND NOT (${NAMES_A_PERSON}
            AND EXISTS (SELECT 1 FROM _substrat_job_runs WHERE id = ? AND started_by IS NOT NULL AND status != 'running'))`;

/** What one ledger row says about who acted, or null for a row that records no act (or no longer can). */
interface LedgerRecord {
  readonly actor: Actor;
  readonly subject: string;
  readonly fields: Record<string, unknown>;
}

/** The `step` of the record that counts what a run's end left out (`JOB_STEP_RECORDS_MAX`). */
export const JOB_STEP_RECORDS_OMITTED = ':omitted';

const APPROVAL_PREFIX = processApprovalStep('');
const COMPENSATED_PREFIX = processCompensatedStep('');

const isPrincipal = (v: unknown): v is string => typeof v === 'string' && principalId.safeParse(v).success;

function ledgerRecordOf(row: JobLedgerRow, moduleId: string, starter: string): LedgerRecord | null {
  if (row.step.startsWith(APPROVAL_PREFIX)) {
    const answer = approvalOf(row.result);
    if (!answer || !isPrincipal(answer.by)) return null;
    return {
      actor: answer.by as Actor,
      subject: answer.by,
      fields: { kind: 'approval', approval: row.step.slice(APPROVAL_PREFIX.length), by: answer.by, approved: answer.approved },
    };
  }
  if (row.step.startsWith(COMPENSATED_PREFIX)) {
    type Compensated = { operation?: unknown; as?: unknown; onBehalfOf?: unknown } | null;
    let done: Compensated = null;
    try {
      done = row.result === null ? null : (JSON.parse(row.result) as Compensated);
    } catch {
      return null; // a tombstone: an erasure reached it
    }
    if (typeof done?.operation !== 'string' || typeof done.as !== 'string' || !isPrincipal(done.onBehalfOf)) return null;
    return {
      actor: { system: moduleId } as Actor,
      subject: done.onBehalfOf,
      fields: { kind: 'compensation', of: row.step.slice(COMPENSATED_PREFIX.length), operation: done.operation, as: done.as, onBehalfOf: done.onBehalfOf },
    };
  }
  // The kernel's own bookkeeping (`:compensations`, `:compensating`) records no act, and neither does a
  // step that never ran (a placeholder a deferral left: no memo, no error). The read leaves both out.
  if (row.step.startsWith(PROCESS_LEDGER_PREFIX)) return null;
  if (!row.completed && row.last_error === null) return null;
  const outcome =
    row.completed ? 'completed'
    : row.last_error === PROCESS_STEP_ABANDONED ? 'abandoned'
    : row.last_error === PROCESS_STEP_STARTED ? 'unknown'
    : 'failed';
  // The kernel's record: whether the step ran through the starter's door or an approver's, its own
  // writes already name their actor.
  return { actor: KERNEL_ACTOR, subject: starter, fields: { kind: 'step', startedBy: starter, outcome, attempts: row.attempts } };
}

/**
 * §6 row 30: the outbox writes that carry a process run's step ledger out of its scope, one
 * `job.step-recorded` per row that records an act, in the ledger's order; none for a run that is not
 * an ended process (no starter — never one, or erased — or not declared).
 *
 * An adapter calls it where it calls `jobRunEndedOutbox`, with the ledger `JOB_LEDGER_READ_SQL` read
 * in the same transaction, and writes these first. Each event is about the run (`job-run`, its id),
 * acted by the approver (an approval), the module's system principal (a compensation) or the kernel
 * (a step), classified `pseudonymous` with the person it names as its subject — so
 * the outbox's erasure blanks it and the lake seals it — and carries the trace of the call that
 * started the run. A row that does not read (a tombstone, a principal that does not parse) is left
 * out rather than failing the write that ends the run. At most `JOB_STEP_RECORDS_MAX` records, then one
 * `omitted` record (`JOB_STEP_RECORDS_OMITTED`, classified `none`: it names nobody) counting the rest.
 */
export function jobRunLedgerOutbox(
  run: JobRunRow,
  ledger: readonly JobLedgerRow[],
  stamp: OutcomeEventStamp,
): { sql: string; params: (string | number | null)[] }[] {
  if ((run.status !== 'done' && run.status !== 'failed') || run.definition_version == null) return [];
  const starter = run.started_by;
  if (!isPrincipal(starter)) return [];
  const endedAt = run.ended_at ?? stamp.now;
  const out: { sql: string; params: (string | number | null)[] }[] = [];
  const base = { runId: run.id, module: run.module_id, job: run.job, instance: run.instance };
  const write = (actor: Actor, piiClass: 'none' | 'pseudonymous', subject: string | undefined, payload: unknown): void => {
    const event = domainEvent.safeParse({
      id: eventId.parse(stamp.mintEventId(Date.parse(stamp.now))),
      type: JOB_STEP_RECORDED,
      schemaVersion: 1,
      occurredAt: endedAt,
      tenantId: stamp.tenantId,
      scopeId: stamp.scopeId,
      actor,
      entity: { entityType: JOB_RUN_ENTITY_TYPE, entityId: run.id },
      piiClass,
      ...(subject !== undefined ? { subjectId: subject } : {}),
      payload,
    });
    if (event.success) out.push(kernelOutboxInsertSql(event.data, stamp.version, run.trace_id ?? null));
  };
  const read = ledger.slice(0, JOB_STEP_RECORDS_MAX);
  for (const row of read) {
    const record = ledgerRecordOf(row, run.module_id, starter);
    if (!record) continue;
    const payload = jobStepRecordedPayload.safeParse({ ...base, step: row.step, recordedAt: row.recorded_at, ...record.fields });
    if (payload.success) write(record.actor, 'pseudonymous', record.subject, payload.data);
  }
  // The rest, counted rather than written: the bound is per run's end, whatever the ledger's length.
  const omitted = Math.max(0, ...ledger.map((r) => Number(r.total))) - read.length;
  if (omitted > 0) {
    const payload = jobStepRecordedPayload.safeParse({ ...base, step: JOB_STEP_RECORDS_OMITTED, recordedAt: endedAt, kind: 'omitted', count: omitted });
    if (payload.success) write(KERNEL_ACTOR, 'none', undefined, payload.data);
  }
  return out;
}

/** A done run's last cursor, decoded; a cursor that does not decode is carried as its text. */
function resultOf(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/** A run's counters as its record holds them: JSON numbers, or none when the column does not read. */
function countersOf(raw: string): Record<string, number> {
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, number] => typeof e[1] === 'number'));
  } catch {
    return {};
  }
}

