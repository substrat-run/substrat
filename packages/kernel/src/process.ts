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
 *    the hold. A lapsed hold fails rather than continues because v0 has no version check on resume
 *    (§5.5): a process must not act on an entity others were free to change while it waited.
 *
 * What v0 does NOT do, stated so an absence reads as intent (target §6 rows): the operation that
 * starts a process answers as it did (no 200/202 with a status address); a lifecycle's waiting
 * state does not admit any writes through the hold; there is no compensation; and the kernel still
 * serialises per operation (K-6), so a step is one ordinary invoke.
 */
import { substratError, type EntityRef, type OperationTarget } from '@substrat-run/contracts';
import type { ScopedSql } from './scope-host.js';

/** What a process declares, beside the job's `version`, `start` and `payload`. */
export interface ProcessDeclaration {
  /**
   * How long a hold taken at start lasts, in milliseconds: at most `PROCESS_HOLD_MAX_MS`. Past it
   * the entity is writable again, and the process fails at its next step.
   */
  readonly holdMs: number;
}

/** The longest hold a process may declare: a week, the longest an approval is asked to wait. */
export const PROCESS_HOLD_MAX_MS = 7 * 24 * 60 * 60_000;

/** The refusal's reason, on the `conflict` an event about a held entity meets. */
export const ENTITY_HELD = 'entity_held';

/** The run's `last_error` when the starter no longer passes the job's start key. */
export const PROCESS_STARTER_REFUSED_NOTE = 'the person who started this process no longer holds its start key';

/** The run's `last_error` when its hold expired before the process finished. */
export const PROCESS_HOLD_EXPIRED_NOTE = 'the hold on the entity this process addresses expired before it finished';

/** The run's `last_error` when a process run carries no starter (erased, or written by hand). */
export const PROCESS_NO_STARTER_NOTE = 'this process run records no starter, so no step can run as anyone';

/**
 * What a process step's invoke carries into the scope: the run, and the lease the pass holds on it.
 * Host code only — never an `InvokeOptions` field — and honoured only while that lease is still the
 * run's (`processPassHolds`), so a value copied out of a pass is worth nothing after it.
 */
export interface ProcessPass {
  readonly runId: string;
  readonly owner: string;
}

/** Throws unless `declaration` is a process declaration a host may register. */
export function assertProcessDeclaration(where: string, declaration: ProcessDeclaration): void {
  const { holdMs } = declaration;
  if (!Number.isInteger(holdMs) || holdMs < 1 || holdMs > PROCESS_HOLD_MAX_MS) {
    throw new Error(`${where}: a process's holdMs is a positive integer of at most ${PROCESS_HOLD_MAX_MS}`);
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

/**
 * The live run holding `entity` at `now`, or null. Seeks the running runs only, through the due
 * index's leading `status`, so it costs what is in flight, not what the scope ever ran.
 */
export function holdingRunOf(sql: ScopedSql, entity: EntityRef, now: string, exceptRunId?: string): string | null {
  const [row] = sql.query<{ id: string }>(
    `SELECT id FROM _substrat_job_runs
      WHERE status = 'running' AND hold_entity_type = ? AND hold_entity_id = ? AND hold_until > ?
        AND id IS NOT ?
      LIMIT 1`,
    [entity.entityType, entity.entityId, now, exceptRunId ?? null],
  );
  return row?.id ?? null;
}

/**
 * Refuse an event about an entity a process holds, unless it comes from that process's own step
 * (`pass`, verified against the run's live lease). Called by both adapters before an event is
 * written; the throw rolls the operation back.
 */
export function refuseHeldEntity(sql: ScopedSql, entity: EntityRef, now: string, pass?: ProcessPass): void {
  const own = processPassHolds(sql, pass) ? pass!.runId : undefined;
  const holder = holdingRunOf(sql, entity, now, own);
  if (holder !== null) {
    throw substratError('conflict', `${entity.entityType}:${entity.entityId} is held by a process in progress (run ${holder}); try again when it ends`, {
      reason: ENTITY_HELD,
    });
  }
}

/**
 * Why a process run's next step may not run, or null when it may. `startKeyHeld` is the host's
 * ordinary check of the job's start key for the starter, in the scope; it is not asked when the
 * row already decides.
 */
export async function processStepRefusal(
  run: { readonly started_by?: string | null; readonly hold_until?: string | null },
  now: string,
  startKeyHeld: (principal: string) => Promise<boolean>,
): Promise<string | null> {
  if (!run.started_by) return PROCESS_NO_STARTER_NOTE;
  if (run.hold_until && run.hold_until <= now) return PROCESS_HOLD_EXPIRED_NOTE;
  return (await startKeyHeld(run.started_by)) ? null : PROCESS_STARTER_REFUSED_NOTE;
}
