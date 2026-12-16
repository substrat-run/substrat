/**
 * Process v0 (Track C, target §6): a write that waits is a job run that knows who started it,
 * holds the entity it addresses, and runs each step as that person, re-checked.
 *
 * Built on #1577's journal and nothing beside it (container-passes.md §3.12). A **process** is a
 * declared job whose declaration carries `process` (`JobDeclaration.process`). Everything a run
 * already has — the lease, the step ledger, coalescing, attempts, the terminal record, the
 * run-ended event, the definition version — is shared. What a process adds is three columns of
 * the same row and the rules that read them:
 *
 * 1. **Who started it** (`started_by`). `ctx.jobs.start` on a process job records the calling
 *    principal; only a principal may start a run at all, so it is always a person. Never a token:
 *    authority is re-derived from the scope's own grants at every step.
 * 2. **A hold** (`hold_entity_type`, `hold_entity_id`, `hold_until`). Derived, never named by the
 *    author: the start hands the operation the process will run and its input
 *    (`JobStartInput.holdFor`), and the entity is that operation's declared target
 *    (`permission: { entity, idFrom }`, broker RFC §5.5). An operation that addresses no entity by
 *    id holds nothing. The caller must pass that operation's key
 *    on that entity to take it, so a hold is never a way to freeze what the caller could not write.
 *    While the run is `running` and the hold has not expired, an event about the held entity from
 *    anything but this run's own step is refused (`entity_held`) and its transaction rolls back —
 *    checked where every write announces itself (`ctx.emit`, and the kernel's archive/trash moves),
 *    on both adapters. Reads emit nothing, so reads never hold and are never refused. The hold ends
 *    with the run (any status but `running`) or at its expiry, whichever is first.
 * 3. **Steps as the starter, re-checked.** A process run's `pass.scope()` is the STARTER's door,
 *    not `system:<module>`: every operation a step invokes runs its own `ctx.check` as that person.
 *    The module's own bookkeeping about the process (claiming it, recording its outcome) goes through
 *    `pass.systemScope()`, as `system:<module>` on the person's behalf (broker RFC §5.7), and is never
 *    exempt from the hold.
 *    And before every step, the job's start key is checked again for them, and the hold's expiry
 *    read: a revoked key, or a lapsed hold, fails the run there and then (no retry), which releases
 *    the hold. A lapsed hold fails rather than continues: once it lapsed anyone could write the
 *    entity, and nothing recorded what they did, so a process must not act on it (§5.5).
 *
 * 4. **A step another person approves** (broker RFC §5.7). A process declares named `approvals`,
 *    each with the key that may answer it. A person holding that key on the held entity answers with
 *    `ctx.jobs.approve` from an operation of their own; the starter may not answer their own. The
 *    handler asks `pass.approval(name)`: unanswered, the pass PARKS (the run stays `running`, no
 *    attempt is spent, the hold stands, and it is re-checked at most every `PROCESS_WAIT_RECHECK_MS`
 *    or as soon as the answer lands); denied, the process fails; approved, the answer names the
 *    approver and opens THEIR door (`approval.scope()`), so the approved step runs as them, with
 *    their own checks, and is the second writer the hold lets through. The scope re-checks the
 *    approval key on the held entity inside each invoke through that door, before it can act.
 * 5. **Compensations, as the app on the person's behalf** (§5.6, §5.7). A step may declare how to
 *    undo it (`pass.step(name, fn, retry, { compensate })`): an operation and its input, from the
 *    step's result. When the process fails for good — a refusal, a denial, a step out of retries —
 *    the kernel runs the compensations of the steps that completed — listed on the ledger as each
 *    completed, so the handler need not reach them again — in reverse, skipping any already done,
 *    through the module's
 *    SYSTEM door (`system:<module>`, so a person's revoked role never stops the cleanup), marked with
 *    the pass so it may write the held entity, each keyed to the run so a replay is answered from
 *    the record. Each one done is written to the run's step ledger with the starter it acted for;
 *    the approval is written there with its approver. A compensation that fails keeps the run
 *    `running` and is tried again on the backoff, and the run is marked compensating first
 *    (`PROCESS_COMPENSATING_STEP`), so every later pass only finishes the undoing and fails with
 *    the original reason: cleanup is never dropped, and a process half undone never goes on. A
 *    process whose hold has lapsed undoes nothing more (`PROCESS_NOT_COMPENSATED_NOTE`, naming the
 *    steps not undone and, apart from them, any an earlier pass undid under the hold): a compensation writes from what the process last saw, and others were free to change
 *    the entity since, so undoing could replace their change — the rule a lapsed hold follows for
 *    every step. Erasing the approver or
 *    the starter tombstones those rows and stops a live run there (`redactSubjectJobRuns`), as
 *    erasure stops any run holding the person's data: it compensates nothing.
 * 6. **Needs action** (§5.6). A step declared `repeatSafe: false` is marked started before it runs.
 *    If a pass ends without knowing whether it took effect — the process stopped mid-step, or the
 *    step threw with no error code that says it did not run — the run PARKS with
 *    `PROCESS_NEEDS_ACTION_NOTE` on its record and does not repeat the step. The starter answers
 *    with `ctx.jobs.resolve`: `retry` runs the step again, `abandon` fails the process (and
 *    compensates what came before it).
 *
 * A process pass ends `done`, waiting, or failed: it never commits a cursor part-way, because a
 * commit would drop the step ledger the approvals and the memos live in. The commit that ends it
 * `done` keeps the rows that name a person, approvals and compensations (§6 row 30), and the run's end
 * writes its acts to the outbox as `job.step-recorded` (`jobRunLedgerOutbox`, at most
 * `JOB_STEP_RECORDS_MAX`), with the trace of the call that started it, so they are read where the
 * outbox goes and not only in the scope.
 *
 * Approve and resolve are refused (`process_busy`) while a pass holds the run's live lease: an
 * answer either lands before the pass that will read it is claimed, or after the pass that did not
 * see it has parked and released the run — never in between, where the park would bury it.
 *
 * The hold is complete (broker RFC §5.5) in three more rules:
 *
 * 7. **Beyond the addressed entity** (`ProcessDeclaration.holds`): each entry names an entity, the
 *    payload field carrying its id, and the key the caller must pass on it. A run holds every one of
 *    them beside the addressed entity, on the same terms and until the same expiry. The extra
 *    entities live in the run's `hold_terms` column (JSON), beside the three columns of the first.
 * 8. **What the lifecycle admits while it waits** (`ProcessDeclaration.admits`): the operations the
 *    hold on the ADDRESSED entity lets through, derived from that entity's declared lifecycle with
 *    `admittedIn(…, waitingState)`. It never lifts the hold on an entity held through `holds`. An admitted operation still runs its own check and its own `assertTransition`,
 *    so the lifecycle, not the hold, judges what it may do in the waiting state. Snapshotted on the
 *    run when it starts, so a run keeps the terms it started under.
 * 9. **A write that announces nothing is still seen** (`watchHeldTarget`). An operation that
 *    addresses a held entity by its declared target, and changes any row while it runs, is refused
 *    like an event would be, even when it emitted nothing. A row it changed inside a `ctx.atomic` that
 *    rolled back is not counted (`survivingChanges`): the operation does not keep it. A read changes
 *    no row and passes, and the rows the kernel writes answering a process (`approve`, `resolve`) are
 *    not counted. What is
 *    still not seen: a write through an operation that addresses no held entity, and announces
 *    nothing — the kernel knows no table for an entity, only the target an operation declares.
 *
 * Process v1 adds two rules, behind a host switch that is off by default (`PROCESS_RESUME_BINDING`
 * on a Durable Object scope, `SqliteScopeHostOptions.processResume` on the pure host). Off, neither
 * is written nor read, and a process behaves as v0 above:
 *
 * 10. **The version is checked on resume** (broker RFC §5.5). The hold refuses every writer of the
 *     addressed entity but the process's own steps and what its lifecycle admits while it waits. An
 *     admitted write moves the entity's version all the same, so the run records it, in the write's
 *     own transaction (`hold_terms.changed`: the operation and when): an event about the addressed
 *     entity from an admitted operation, or an admitted operation addressing it that changes rows
 *     beyond the kernel's answers to a process. Before its next step the process reads the mark and
 *     takes its failure path (`PROCESS_ENTITY_CHANGED_NOTE`): it fails without a retry, rather than
 *     write over a change it never saw. A change that commits between that re-check and the step's
 *     invoke is caught in the invoke's own transaction before the operation runs
 *     (`assertProcessUnchanged`). Its compensations still run, each read against the mark in its own
 *     transaction: one that addresses the changed entity (or declares no target) writes from what the
 *     process last saw and could replace the admitted write, so it is not applied. It is recorded on
 *     the step ledger as needing action, with the entity and the write that changed it, and the run's
 *     outcome says so (`PROCESS_UNDO_NOT_APPLIED_NOTE`); one that addresses another entity runs. The kernel cannot tell a write
 *     that moved the entity from one that only added to it (a comment), so every admitted write
 *     counts, as every event moves the If-Match version (`entity-version.ts`): conservative, never
 *     the other way.
 * 11. **A process that holds nothing has a deadline** (`processDeadlineOf`): it started plus its
 *     declared `holdMs`, the span a hold would have had, written into the run's `hold_terms` when it
 *     starts. Past it the process fails at its next step (`PROCESS_DEADLINE_NOTE`) and undoes its
 *     steps, and a parked one is due again by then at the latest (`processDueBy`). Before, such a
 *     process waited for an answer with no bound but its start key.
 *
 * And one more, a proposed amendment to K-77 (D-90's queued write, K-77 step 3):
 *
 * 12. **Another app may start one, by a queued call** (`processStarterOf`). A `peer-invoke` intent the
 *     platform delivers runs here as the calling app (`vertical:<slug>`, no person). Such a call may
 *     start a process; a synchronous call from another app may not, nor a person question
 *     (`asks: 'person'`). The run records the app and its calling instance as its starter
 *     (`vertical:<slug>@<scope>`), never a token, and each step runs through that app's PEER door,
 *     re-checked like a person's: the job's start key for `vertical:<slug>` before every step, and the
 *     peer's admission (declared, switched on, the operation allowed) on every invoke. Revoking the
 *     app's grant, or switching it off, stops the process at its next step, as a revoked person does.
 *     The person's status address never answers for such a run; the app reads it through its own
 *     door (`processRunStatusFor` with the app as subject), which is how the platform follows it.
 *
 * What it does NOT do, stated so an absence reads as intent (target §6 rows): the operation that
 * starts a process answers as it did (no 200/202 with a status address, which waits on a Track C
 * record); there is no generated skeleton (§5.8); and the kernel still serialises per operation
 * (K-6), so a step is one ordinary invoke.
 */
import {
  substratError,
  type CheckSubject,
  type EntityRef,
  type LifecycleDef,
  type OperationTarget,
  type PermissionKey,
  type PrincipalId,
  type ScopeId,
  type VerticalSlug,
} from '@substrat-run/contracts';
import type { ScopedSql, ScopeStub } from './scope-host.js';

/** Rule 12: how `started_by` names an app that started a process, beside a person's bare id. */
const APP_STARTER_PREFIX = 'vertical:';

/**
 * Rule 12: what a process run records as its starter (`started_by`): a person's id, or the calling
 * app and its instance as `vertical:<slug>@<scope>`. Neither a slug nor a scope id holds `:` or `@`,
 * and a person's id is a ULID, so the two never read as each other. Null for any other subject,
 * which starts no process.
 */
export function processStarterOf(subject: CheckSubject): string | null {
  if (subject.kind === 'principal') return String(subject.id);
  if (subject.kind === 'vertical' && subject.asks === undefined) return `${APP_STARTER_PREFIX}${subject.id}@${subject.scope}`;
  return null;
}

/** Rule 12: whether a run's recorded starter is an app, not a person. */
export function isAppStarter(startedBy: string): boolean {
  return startedBy.startsWith(APP_STARTER_PREFIX);
}

/**
 * Rule 12: the subject a recorded starter acts as, at every step and in the start key's re-check: a
 * person's principal, or the app's peer subject with the calling instance it started from.
 */
export function processStarterSubject(startedBy: string): CheckSubject {
  if (!isAppStarter(startedBy)) return { kind: 'principal', id: startedBy as PrincipalId };
  const app = startedBy.slice(APP_STARTER_PREFIX.length);
  const at = app.lastIndexOf('@');
  return { kind: 'vertical', id: app.slice(0, at) as VerticalSlug, scope: app.slice(at + 1) as ScopeId };
}

/** What a process declares, beside the job's `version`, `start` and `payload`. */
export interface ProcessDeclaration {
  /**
   * How long a hold taken at start lasts, in milliseconds: at most `PROCESS_HOLD_MAX_MS`. Past it
   * the entity is writable again, and the process fails at its next step. For a process that holds
   * nothing it is the deadline instead, from when the run started, under the resume switch (rule 11).
   */
  readonly holdMs: number;
  /**
   * Entities the run holds beyond the one its operation addresses (broker RFC §5.5's `holds: [...]`).
   * Each is read off the run's parsed payload (`idFrom`), and taken only by a caller who passes
   * `permission` on it. Held on the same terms and until the same expiry as the addressed entity.
   */
  readonly holds?: readonly ProcessHold[];
  /**
   * The operations the hold on the addressed entity lets through while the run waits: the writes that
   * entity's lifecycle admits in its waiting state (`admittedIn(lifecycle, state)`). An entity held
   * through `holds` admits nothing. Each still runs its own check and its own
   * transition assertion; every other writer is refused.
   */
  readonly admits?: readonly string[];
  /**
   * The steps another person approves, by name (a lowercase slug): each with the key that may answer
   * it, checked as the approver on the entity the run holds (scope-wide when it holds none). A key
   * the module's manifest declares.
   */
  readonly approvals?: Readonly<Record<string, { readonly permission: PermissionKey }>>;
}

/** One entity a process holds beside the one its operation addresses. */
export interface ProcessHold {
  /** The entity type, as events and `EntityRef`s name it. */
  readonly entity: string;
  /** The payload field carrying its id. */
  readonly idFrom: string;
  /** The key the caller must pass on that entity to take the hold. */
  readonly permission: string;
}

/**
 * The operations `lifecycle` admits in `state`: the ones that move the entity out of it (`on`) and the
 * ones legal in it that move nothing (`allow`). What a process waiting with the entity in `state`
 * declares as its `admits`, so the lifecycle decides what passes the hold.
 */
export function admittedIn(lifecycle: LifecycleDef, state: string): string[] {
  const def = lifecycle.states[state];
  if (!def) throw new Error(`admittedIn: '${state}' is not a state of the lifecycle over '${lifecycle.field}'`);
  return [...new Set([...Object.keys(def.on ?? {}), ...(def.allow ?? [])])].sort();
}

/** What a run holds beyond its first entity, as the `hold_terms` column carries it (JSON). */
export interface HoldTerms {
  readonly also: readonly EntityRef[];
  readonly admits: readonly string[];
  /**
   * Rule 10: the first write the hold let through on the addressed entity while the run was live, and
   * when. Written only under the resume switch; absent, nothing changed the entity under the process.
   */
  readonly changed?: HoldChange;
  /**
   * Rule 11: when a run that holds nothing must have finished. Written at start under the resume
   * switch, so a run keeps the terms it started under; absent, the run has no deadline.
   */
  readonly deadline?: string;
}

/** A write an admitted operation made to a held entity (rule 10). */
export interface HoldChange {
  readonly operation: string;
  readonly at: string;
}

/** `hold_terms` read back; a column that does not decode holds nothing more and admits nothing. */
export function holdTermsOf(raw: string | null | undefined): HoldTerms {
  if (!raw) return { also: [], admits: [] };
  try {
    const parsed = JSON.parse(raw) as Partial<HoldTerms>;
    const changed = parsed.changed;
    return {
      also: Array.isArray(parsed.also) ? parsed.also : [],
      admits: Array.isArray(parsed.admits) ? parsed.admits.filter((a): a is string => typeof a === 'string') : [],
      ...(changed && typeof changed.operation === 'string' && typeof changed.at === 'string'
        ? { changed: { operation: changed.operation, at: changed.at } }
        : {}),
      ...(typeof parsed.deadline === 'string' ? { deadline: parsed.deadline } : {}),
    };
  } catch {
    return { also: [], admits: [] };
  }
}

/** An answered approval, as `pass.approval(name)` hands it to the step that needs it. */
export interface ProcessApproval {
  /** Who approved: the principal the approved step runs as. */
  readonly by: string;
  /** The approver's door for this pass: their checks, and the hold's exemption. */
  scope(): Promise<ScopeStub>;
}

/** What a process step may declare beside its name, body and retry policy. */
export interface ProcessStepOptions<T> {
  /**
   * How to undo the step once it completed, should the process fail for good: an operation of this
   * host and its input, from the step's result. Run as `system:<module>`, so the job's declared
   * `permissions` hold its key.
   */
  compensate?: (result: T) => { readonly operation: string; readonly input: unknown };
  /**
   * False when running the step twice is not safe. A pass that ends without knowing whether it took
   * effect then parks the run for a person (`PROCESS_NEEDS_ACTION_NOTE`) instead of repeating it.
   * Default true.
   */
  repeatSafe?: boolean;
}

/** What a host hands the job driver for one process run (`runDueJobRuns`'s `process`). */
export interface ProcessPassHooks {
  /** The approvals the run's job declares, by name. */
  readonly approvals: ReadonlySet<string>;
  /** `principal`'s door for this pass and named approval, checked on every invoke. */
  openAs(principal: string, pass: object, approval?: string): Promise<ScopeStub>;
  /** The run module's system door, marked with this pass: where compensations run. */
  openCompensation(pass: object): Promise<ScopeStub>;
  /**
   * Process v1: whether the scope runs under the resume switch (`PROCESS_RESUME_BINDING`), as the
   * scope itself reads it. Asked only when a run parks with a recorded deadline and no hold, so a
   * deadline written while the switch was on is not what a parked run waits for once it is off.
   * Absent: off.
   */
  resume?(): Promise<boolean>;
}

/** The longest hold a process may declare: 14 days, as long as a dead letter is kept (K-77 Q3, K-74). */
export const PROCESS_HOLD_MAX_MS = 14 * 24 * 60 * 60_000;

/** The refusal's reason, on the `conflict` an event about a held entity meets. */
export const ENTITY_HELD = 'entity_held';

/** The run's `last_error` when the starter no longer passes the job's start key. */
export const PROCESS_STARTER_REFUSED_NOTE = 'the person who started this process no longer holds its start key';

/** The run's `last_error` when its hold expired before the process finished. */
export const PROCESS_HOLD_EXPIRED_NOTE = 'the hold on the entity this process addresses expired before it finished';

/** The run's `last_error` when a process run carries no starter (erased, or written by hand). */
export const PROCESS_NO_STARTER_NOTE = 'this process run records no starter, so no step can run as anyone';

/** The run's `last_error` when a person denied one of its approvals. */
export const PROCESS_APPROVAL_DENIED_NOTE = 'an approval this process waited for was denied';

/**
 * The run's `last_error` while it waits for a person to say what became of a step that is not safe
 * to repeat (`ctx.jobs.resolve`). Followed by `: step '<name>'` and what the pass knew.
 */
export const PROCESS_NEEDS_ACTION_NOTE = 'needs action';

/** The run's `last_error` when its starter abandoned a step that needed action. */
export const PROCESS_STEP_ABANDONED_NOTE = 'a step whose outcome was not known was abandoned by the person who started this process';

/** The run's `last_error` when a process pass returned without finishing: a process does not commit part-way. */
export const PROCESS_UNFINISHED_NOTE = 'a process pass ended without finishing or waiting; a process does not commit part-way';

/**
 * Added to the run's `last_error` when it failed with its hold already lapsed, followed by the steps
 * left as they are (`not undone: …`) and any an earlier pass undid while it still held the entity
 * (`already undone: …`), so a person never undoes one of those twice. A compensation writes from what the process last saw; once the hold lapsed,
 * others were free to change the entity, and undoing would replace their change. A person judges.
 */
export const PROCESS_NOT_COMPENSATED_NOTE = 'undoing stopped, because the hold had lapsed and others were free to change the entity since';

/** The run's `last_error` while a compensation could not run; followed by its error. Retried on the backoff. */
export const PROCESS_COMPENSATION_FAILED_NOTE = 'a compensation failed and will be tried again';

/**
 * Process v1 (rules 10 and 11): the env binding a Durable Object scope reads its resume switch from,
 * and the one value that turns it on. The uploader binds it from the control plane's
 * `VERTICAL_PROCESS_RESUME`; the pure host takes `SqliteScopeHostOptions.processResume`. Off (the
 * default), no change is recorded or read and a process that holds nothing has no deadline.
 */
export const PROCESS_RESUME_BINDING = 'SUBSTRAT_PROCESS_RESUME';
export const PROCESS_RESUME_ON = 'on';

/**
 * The run's `last_error` when a write the hold admitted changed the addressed entity since the
 * process last acted on it (rule 10). Followed by `: '<operation>'`, the write that changed it.
 */
export const PROCESS_ENTITY_CHANGED_NOTE = 'the entity this process holds was changed by a write its hold admitted, so it does not go on over that change';

/** The run's `last_error` when a process that holds nothing passed its deadline (rule 11). */
export const PROCESS_DEADLINE_NOTE = 'this process holds nothing, and its deadline passed before it finished';

/** The refusal's reason when a process invoke finds its entity changed under the hold (rule 10). */
export const PROCESS_ENTITY_CHANGED = 'process_entity_changed';

/**
 * The refusal's reason when a forward step of a process that holds nothing is invoked past its
 * deadline (rule 11), read in the invoke's own transaction: the driver fails the run with
 * `PROCESS_DEADLINE_NOTE` and undoes its steps. A compensation is never refused by it.
 */
export const PROCESS_DEADLINE_PASSED = 'process_deadline_passed';

/**
 * Rule 10: an undo that was not applied, because a write the hold admitted changed the entity it
 * writes, and applying it could replace that write. In the run's `last_error` after
 * `PROCESS_NEEDS_ACTION_NOTE`, followed by each such step, its operation, the entity and the write
 * that changed it; and on the step ledger as `processCompensationSkippedStep(step)`. A person judges.
 */
export const PROCESS_UNDO_NOT_APPLIED_NOTE = 'an undo was not applied, because a write the hold admitted changed the entity it writes';

/** The step ledger row an undo not applied under rule 10 is recorded in, for a person to act on. */
export const processCompensationSkippedStep = (step: string): string => `:undo-not-applied:${step}`;

/** The longest a parked process waits before its next re-check (start key, hold), when nothing wakes it. */
export const PROCESS_WAIT_RECHECK_MS = 60 * 60_000;

/**
 * The prefix of the step ledger rows the kernel writes for a process. A process step's own name may
 * not start with it (`process_step_name_reserved`), so no step reads or overwrites one.
 */
export const PROCESS_LEDGER_PREFIX = ':';

/** The step ledger row an approval's answer is written to. */
export const processApprovalStep = (name: string): string => `:approval:${name}`;

/** An approval's answer as `ctx.jobs.approve` wrote it, or null when none can be read. */
export function approvalOf(raw: string | null): { by: string; approved: boolean } | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as { by?: unknown; approved?: unknown };
    if (typeof v.by === 'string' && typeof v.approved === 'boolean') return { by: v.by, approved: v.approved };
  } catch {
    // An erased answer: the erasure also fails the run.
  }
  return null;
}

export const PROCESS_APPROVER_REFUSED = 'process_approver_refused';
export const PROCESS_APPROVER_REFUSED_NOTE = 'the approver no longer holds the process approval key';

/** The step ledger row a compensation that ran is recorded in. */
export const processCompensatedStep = (step: string): string => `:compensated:${step}`;

/**
 * The step ledger row that lists a process's compensations, in the order their steps completed:
 * `[{ step, operation, input }]`. Written as each compensatable step completes, BEFORE its result,
 * so what to undo never depends on the handler reaching the step again; dropped when the run ends
 * `done`, and never written to the outbox: it holds the app's inputs.
 */
export const PROCESS_COMPENSATIONS_STEP = ':compensations';

/**
 * The step ledger row a process writes before its first compensation, holding why it is failing.
 * While it stands, every pass only finishes the compensations and fails the run with that reason,
 * whatever it finds then: a process half undone never goes on.
 */
export const PROCESS_COMPENSATING_STEP = ':compensating';

/** A step's ledger `last_error` while it is running and not safe to repeat. */
export const PROCESS_STEP_STARTED = ':started';

/** A step's ledger `last_error` once its starter abandoned it (`ctx.jobs.resolve`). */
export const PROCESS_STEP_ABANDONED = ':abandoned';

const APPROVAL_NAME = /^[a-z][a-z0-9-]{0,63}$/;

/**
 * What a process step's invoke carries into the scope: the run, and the lease the pass holds on it.
 * Host code only — never an `InvokeOptions` field — and honoured only while that lease is still the
 * run's (`processPassHolds`), so a value copied out of a pass is worth nothing after it.
 */
export interface ProcessPass {
  readonly runId: string;
  readonly owner: string;
  /** Present only on the door opened by a named approval. */
  readonly approval?: string;
  /**
   * Present only on the door compensations run through. Once a write the hold admitted changed the
   * entity, a compensation addressing that entity is refused (rule 10); one addressing another runs.
   */
  readonly compensation?: true;
}

/** Throws unless `declaration` is a process declaration a host may register. */
export function assertProcessDeclaration(where: string, declaration: ProcessDeclaration): void {
  const { holdMs } = declaration;
  if (!Number.isInteger(holdMs) || holdMs < 1 || holdMs > PROCESS_HOLD_MAX_MS) {
    throw new Error(`${where}: a process's holdMs is a positive integer of at most ${PROCESS_HOLD_MAX_MS}`);
  }
  for (const hold of declaration.holds ?? []) {
    if (![hold?.entity, hold?.idFrom, hold?.permission].every((v) => typeof v === 'string' && v.length > 0)) {
      throw new Error(`${where}: each of a process's holds names an entity, the payload field carrying its id, and a permission`);
    }
  }
  for (const operation of declaration.admits ?? []) {
    if (typeof operation !== 'string' || operation.length === 0) throw new Error(`${where}: a process admits operations by name`);
  }
  for (const [name, approval] of Object.entries(declaration.approvals ?? {})) {
    if (!APPROVAL_NAME.test(name)) throw new Error(`${where}: approval '${name}' is not a lowercase slug (${APPROVAL_NAME.source})`);
    if (typeof approval?.permission !== 'string') throw new Error(`${where}: approval '${name}' names the key that answers it`);
  }
}

/**
 * The entity `operation` addresses with `input`, from its declared target — what a process holds.
 * Null when the operation addresses no entity by id (a create, a node-wide write): there is nothing
 * to hold, which the RFC's derived hold means (§5.5). Refused when it does and the input names none.
 */
export function holdEntityOf(
  target: OperationTarget | undefined,
  operation: string,
  input: unknown,
): { entity: EntityRef; key: string } | null {
  if (!target) return null;
  const id = (input as Record<string, unknown> | null | undefined)?.[target.idFrom];
  if (typeof id !== 'string' || id.length === 0) {
    throw substratError('validation_failed', `'${operation}' addresses its ${target.entity} by '${target.idFrom}', which the input does not carry`, {
      reason: 'process_hold_unaddressed',
    });
  }
  return { entity: { entityType: target.entity, entityId: id }, key: target.key };
}

/** True while `pass` still holds its run's lease and the run is running: the only exemption from a hold. */
export function processPassHolds(sql: ScopedSql, pass: ProcessPass | undefined): boolean {
  if (!pass) return false;
  return (
    sql.query(`SELECT 1 FROM _substrat_job_runs WHERE id = ? AND status = 'running' AND lease_owner = ?`, [pass.runId, pass.owner])
      .length > 0
  );
}

/** The target that `ctx.jobs.approve` checked, also used when the approved step invokes. */
export function processApprovalTarget(run: { hold_entity_type: string | null; hold_entity_id: string | null }): EntityRef | undefined {
  if (run.hold_entity_type !== null && run.hold_entity_id !== null) {
    return { entityType: run.hold_entity_type, entityId: run.hold_entity_id };
  }
}

/** Inside the scope's queued invoke, bind the approving person to the live answer and re-check its key. */
export async function assertProcessApproval(
  sql: ScopedSql,
  pass: ProcessPass,
  principal: string | undefined,
  declarationOf: (job: string, moduleId: string) => ProcessDeclaration | undefined,
  check: (permission: PermissionKey, entity?: EntityRef) => Promise<{ allowed: boolean }>,
): Promise<void> {
  if (pass.approval === undefined) return;
  const [run] = sql.query<{ job: string; module_id: string; hold_entity_type: string | null; hold_entity_id: string | null; result: string | null }>(
    `SELECT r.job, r.module_id, r.hold_entity_type, r.hold_entity_id, s.result
     FROM _substrat_job_runs r JOIN _substrat_job_steps s ON s.run_id = r.id AND s.step = ?
     WHERE r.id = ? AND r.status = 'running' AND r.lease_owner = ?`,
    [processApprovalStep(pass.approval), pass.runId, pass.owner],
  );
  const answer = approvalOf(run?.result ?? null);
  const approvals = run && declarationOf(run.job, run.module_id)?.approvals;
  const permission = approvals && Object.hasOwn(approvals, pass.approval) ? approvals[pass.approval]?.permission : undefined;
  if (!run || !answer?.approved || answer.by !== principal || !permission || !(await check(permission, processApprovalTarget(run))).allowed) {
    throw substratError('forbidden', `${PROCESS_APPROVER_REFUSED_NOTE}: '${pass.approval}'`, { reason: PROCESS_APPROVER_REFUSED });
  }
}

/**
 * The live run holding `entity` at `now`, or null — as the addressed entity or one of its `holds`.
 * Seeks the running runs only, through the due index's leading `status`, so it costs what is in
 * flight, not what the scope ever ran. A run whose `admits` names `operation` does not hold its
 * ADDRESSED entity against it: that write is one the entity's lifecycle admits while the process
 * waits. `admits` is derived from that one entity's lifecycle, so it never lifts the hold on an
 * entity the run holds through `holds`.
 */
export function holdingRunOf(sql: ScopedSql, entity: EntityRef, now: string, exceptRunId?: string, operation?: string): string | null {
  const rows = sql.query<{ id: string; hold_terms: string | null; addressed: number | null }>(
    `SELECT id, hold_terms, (hold_entity_type = ? AND hold_entity_id = ?) AS addressed FROM _substrat_job_runs AS r
      WHERE status = 'running' AND hold_until > ? AND id IS NOT ?
        AND ((hold_entity_type = ? AND hold_entity_id = ?)
          OR EXISTS (SELECT 1 FROM json_each(r.hold_terms, '$.also') AS j
                      WHERE json_extract(j.value, '$.entityType') = ? AND json_extract(j.value, '$.entityId') = ?))`,
    [entity.entityType, entity.entityId, now, exceptRunId ?? null, entity.entityType, entity.entityId, entity.entityType, entity.entityId],
  );
  const holder = rows.find(
    (row) => operation === undefined || !row.addressed || !holdTermsOf(row.hold_terms).admits.includes(operation),
  );
  return holder?.id ?? null;
}

/** Rule 10's refusal: the driver reads its reason, and the operation that changed the entity off its message's end. */
function entityChangedConflict(changed: HoldChange): Error {
  return substratError('conflict', `${PROCESS_ENTITY_CHANGED_NOTE}: '${changed.operation}'`, { reason: PROCESS_ENTITY_CHANGED });
}

function heldConflict(entity: EntityRef, holder: string): Error {
  return substratError('conflict', `${entity.entityType}:${entity.entityId} is held by a process in progress (run ${holder}); try again when it ends`, {
    reason: ENTITY_HELD,
  });
}

/**
 * Rule 10: the live runs whose hold on their ADDRESSED entity lets `operation` through — the runs a
 * write by it changes the entity under. Never `exceptRunId`, the writer's own process.
 */
function admittingRunsOf(
  sql: ScopedSql,
  entity: EntityRef,
  now: string,
  exceptRunId: string | undefined,
  operation: string,
): { id: string; hold_terms: string | null }[] {
  return sql
    .query<{ id: string; hold_terms: string | null }>(
      `SELECT id, hold_terms FROM _substrat_job_runs
        WHERE status = 'running' AND hold_until > ? AND id IS NOT ? AND hold_entity_type = ? AND hold_entity_id = ?`,
      [now, exceptRunId ?? null, entity.entityType, entity.entityId],
    )
    .filter((row) => holdTermsOf(row.hold_terms).admits.includes(operation));
}

/**
 * Rule 10: record on each run that `operation` changed the entity it holds, in the write's own
 * transaction, so the mark rolls back with a write that does. The first change is kept.
 */
function noteHoldChange(sql: ScopedSql, runs: readonly { id: string; hold_terms: string | null }[], operation: string, now: string): void {
  for (const run of runs) {
    if (holdTermsOf(run.hold_terms).changed) continue;
    let raw: Record<string, unknown> = {};
    try {
      const parsed: unknown = run.hold_terms ? JSON.parse(run.hold_terms) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
    } catch {
      // A column that does not decode holds nothing more and admits nothing: no run reaches here with one.
    }
    const changed: HoldChange = { operation, at: now };
    sql.exec(`UPDATE _substrat_job_runs SET hold_terms = ? WHERE id = ?`, [JSON.stringify({ ...raw, changed }), run.id]);
  }
}

/**
 * Refuse an event about an entity a process holds, unless it comes from that process's own step
 * (`pass`, verified against the run's live lease) or from an operation the holding run admits.
 * Called by both adapters before an event is written; the throw rolls the operation back. Under the
 * resume switch (`resume`), an admitted operation's event is recorded on the run it passed (rule 10).
 */
export function refuseHeldEntity(
  sql: ScopedSql,
  entity: EntityRef,
  now: string,
  pass?: ProcessPass,
  operation?: string,
  resume?: boolean,
): void {
  const own = processPassHolds(sql, pass) ? pass!.runId : undefined;
  // Rule 10: a process's own call is exempt from its hold, but not once a write the hold admitted changed
  // the entity. An undo declared against another entity is let through by its target (`assertProcessUnchanged`)
  // and may still reach this one; its event is read here, so it rolls back and is left for a person.
  if (own !== undefined && resume === true) {
    const [run] = sql.query<{ hold_terms: string | null }>(
      `SELECT hold_terms FROM _substrat_job_runs WHERE id = ? AND hold_entity_type = ? AND hold_entity_id = ?`,
      [own, entity.entityType, entity.entityId],
    );
    const changed = holdTermsOf(run?.hold_terms).changed;
    if (changed) throw entityChangedConflict(changed);
  }
  const holder = holdingRunOf(sql, entity, now, own, operation);
  if (holder !== null) throw heldConflict(entity, holder);
  if (resume === true && operation !== undefined) noteHoldChange(sql, admittingRunsOf(sql, entity, now, own, operation), operation, now);
}

/** What `watchHeldTarget` hands back: asked after the handler, before the commit. */
export interface HeldTargetWatch {
  assertUnchanged(): void;
}

/**
 * Rows the kernel wrote on an operation's behalf answering a process (`ctx.jobs.approve`,
 * `ctx.jobs.resolve`): the run's own ledger and wake, never the held entity. One per invocation,
 * shared by the operation's job verbs and its `watchHeldTarget`, which does not count them.
 */
export interface ProcessAnswerTally {
  rows: number;
  /**
   * Rows changed inside a `ctx.atomic` that rolled back: `total_changes()` counts a row when its
   * statement completes, and a rollback does not take it back. `createAtomic` adds them here as it
   * rolls back (and restores `rows` to what it was), so `survivingChanges` counts only what the
   * operation still holds. Absent: none.
   */
  discarded?: number;
}

/** The connection's changed-row count, which `watchHeldTarget` and the answer tally both read. */
export function totalChanges(sql: ScopedSql): number {
  return Number(sql.query<{ n: number }>('SELECT total_changes() AS n')[0]?.n ?? 0);
}

/**
 * The connection's changed rows, less those a rolled-back `ctx.atomic` discarded during this
 * invocation (`tally.discarded`): what a held entity's watch compares, so a write the operation
 * undid itself neither refuses it (rule 9) nor marks the run changed (rule 10).
 */
export function survivingChanges(sql: ScopedSql, tally?: ProcessAnswerTally): number {
  return totalChanges(sql) - (tally?.discarded ?? 0);
}

/**
 * Rule 6: an operation addressing a held entity (its declared `target`, read off its parsed input) is
 * watched while it runs, so a write that changes rows without emitting is refused like one that
 * announces itself. Null — nothing to watch — when the operation addresses nothing, the entity is
 * not held, the call is the holding process's own step, or the holding run admits the operation.
 * The watch counts the connection's changed rows, so a write anywhere during the operation counts:
 * an operation that addresses a held entity is taken to write it if it writes at all — except the
 * rows the kernel wrote answering a process (`answers`): an approver's or a starter's answer comes
 * naturally from an operation on the held entity, and the run's ledger is not the entity.
 */
export function watchHeldTarget(
  sql: ScopedSql,
  target: OperationTarget | undefined,
  operation: string,
  input: unknown,
  now: string,
  pass?: ProcessPass,
  answers?: ProcessAnswerTally,
  resume?: boolean,
): HeldTargetWatch | null {
  if (!target) return null;
  const id = (input as Record<string, unknown> | null | undefined)?.[target.idFrom];
  if (typeof id !== 'string' || id.length === 0) return null;
  const entity: EntityRef = { entityType: target.entity, entityId: id };
  const own = processPassHolds(sql, pass) ? pass!.runId : undefined;
  const holder = holdingRunOf(sql, entity, now, own, operation);
  // Rule 10, under the resume switch: an admitted operation is watched too, and a write it makes is
  // recorded on the runs it passed rather than refused, even when it announced nothing.
  const admitting = holder === null && resume === true ? admittingRunsOf(sql, entity, now, own, operation) : [];
  if (holder === null && admitting.length === 0) return null;
  const before = survivingChanges(sql, answers);
  const answeredBefore = answers?.rows ?? 0;
  return {
    assertUnchanged() {
      const answered = (answers?.rows ?? 0) - answeredBefore;
      if (survivingChanges(sql, answers) - before === answered) return;
      if (holder !== null) throw heldConflict(entity, holder);
      noteHoldChange(sql, admitting, operation, now);
    },
  };
}

/**
 * Rule 10, inside the scope's transaction: refuse a process's invoke once a write its hold admitted
 * has changed the entity. The re-check before each step reads the mark ahead of the step's invoke, and
 * an admitted write queued between the two would commit unseen; read here, in the invoke's own
 * transaction, it cannot. A forward step is refused whatever it addresses: the process takes its
 * failure path. A compensation is refused only when it addresses the changed entity, or declares no
 * target by which the kernel could tell (`operation`'s `target`, read off its parsed `input`): it
 * writes from what the process last saw and could replace the newer write, so the driver records it
 * as an undo not applied (`PROCESS_UNDO_NOT_APPLIED_NOTE`). One addressing another entity runs, and
 * is refused the same way if it announces a write to the changed entity (`refuseHeldEntity`); a write
 * to it that announces nothing is past what the kernel can see from a declared target.
 *
 * Rule 11, in the same read: a forward step of a process that holds nothing is refused once its
 * deadline has passed at `now`, the invocation's own instant (`PROCESS_DEADLINE_PASSED`). The re-check
 * before each step reads its clock before the starter's check waits in the scope's queue, and the
 * invoke queues again after it, so a step that check let through could still start past the deadline.
 * A compensation is not refused by it: past the deadline the process fails and undoes its steps.
 * Called under the resume switch.
 */
export function assertProcessUnchanged(sql: ScopedSql, pass: ProcessPass, now: string, target?: OperationTarget, input?: unknown): void {
  const [run] = sql.query<{ hold_terms: string | null; hold_entity_type: string | null; hold_entity_id: string | null; hold_until: string | null }>(
    `SELECT hold_terms, hold_entity_type, hold_entity_id, hold_until FROM _substrat_job_runs WHERE id = ? AND status = 'running' AND lease_owner = ?`,
    [pass.runId, pass.owner],
  );
  if (!run) return;
  const terms = holdTermsOf(run.hold_terms);
  const changed = terms.changed;
  if (changed) {
    const id = pass.compensation && target ? (input as Record<string, unknown> | null | undefined)?.[target.idFrom] : undefined;
    const addressesChanged = target?.entity === run.hold_entity_type && id === run.hold_entity_id;
    if (!(pass.compensation && target && typeof id === 'string' && !addressesChanged)) throw entityChangedConflict(changed);
  }
  if (!pass.compensation && !run.hold_until && terms.deadline !== undefined && terms.deadline <= now) {
    throw substratError('conflict', PROCESS_DEADLINE_NOTE, { reason: PROCESS_DEADLINE_PASSED });
  }
}

/**
 * Rule 11: the deadline of a process that holds nothing — it started plus the declared `holdMs`, the
 * span a hold would have had. What a start under the resume switch writes into the run's
 * `hold_terms`; a process that holds something is bounded by its hold's expiry instead.
 */
export function processDeadlineOf(startedAt: string, declaration: Pick<ProcessDeclaration, 'holdMs'>): string {
  return new Date(Date.parse(startedAt) + declaration.holdMs).toISOString();
}

/**
 * When a parked process run is due again at the latest: its hold's expiry, or, for a run that holds
 * nothing, the deadline its start recorded (rule 11) while the scope runs under the resume switch
 * (`resume`, as the scope reads it). With the switch off the step re-check ignores a deadline, so a
 * parked run waiting for one already past would be due again at once, every drive: it waits for its
 * next re-check instead. Null when it has neither.
 */
export function processDueBy(run: { readonly hold_until?: string | null; readonly hold_terms?: string | null }, resume: boolean): string | null {
  return run.hold_until ?? (resume ? holdTermsOf(run.hold_terms).deadline : undefined) ?? null;
}

/**
 * Why a process run's next step may not run, or null when it may. `startKeyHeld` is the host's
 * ordinary check of the job's start key for the starter, in the scope; it is not asked when the
 * row already decides. Under the resume switch (`resume`), a change its hold admitted and a passed
 * deadline refuse it too, both read off `hold_terms`, which the host reads fresh in the scope's own
 * turn: other operations write the change while the pass runs.
 */
export async function processStepRefusal(
  run: { readonly started_by?: string | null; readonly hold_until?: string | null; readonly hold_terms?: string | null },
  now: string,
  /** The start key checked for the run's starter, as `processStarterSubject` reads it. */
  startKeyHeld: (starter: CheckSubject) => Promise<boolean>,
  resume?: boolean,
): Promise<string | null> {
  if (!run.started_by) return PROCESS_NO_STARTER_NOTE;
  if (run.hold_until && run.hold_until <= now) return PROCESS_HOLD_EXPIRED_NOTE;
  if (resume === true) {
    const terms = holdTermsOf(run.hold_terms);
    if (terms.changed) return `${PROCESS_ENTITY_CHANGED_NOTE}: '${terms.changed.operation}'`;
    if (!run.hold_until && terms.deadline !== undefined && terms.deadline <= now) return PROCESS_DEADLINE_NOTE;
  }
  return (await startKeyHeld(processStarterSubject(run.started_by))) ? null : PROCESS_STARTER_REFUSED_NOTE;
}
