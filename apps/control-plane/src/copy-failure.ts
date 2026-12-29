/**
 * K-69: a copy a move left behind that the tenant's alarm cannot wipe or settle, told to staff.
 *
 * The alarm's `copies` row tries every copy, and a run where one of them failed throws, so the object counts
 * it and backs off: 1, 2, 4, 8 minutes, then every 15. Without a row the failure is a log line, and the copy
 * looks like one that is only waiting. From the third run in a row that threw, each copy that failed in it is
 * one operation-failure row a UTC day. After that the ledger is read again only about once a day (every 96th
 * run, a day of runs 15 minutes apart), so a copy that keeps failing does not read the ledger every 15 minutes.
 * A run that settles every copy ends the count.
 *
 * The count is the tenant's row's, not a copy's: a copy that starts to fail while another of the same tenant has
 * failed for a while is told at the next run that reads the ledger, so up to a day (96 runs) after it began.
 * Reading every run instead would read the ledger every 15 minutes for as long as one copy keeps failing.
 *
 * The row has no tenant, so only staff read it (#2540), and the pass's failure digest mails it. It names the
 * scope and the move by id and says nothing of what the deployment answered: that is in the alarm's log line.
 */
import type { PlatformActorId, ScopeId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

export const COPY_FAILURE_OPERATION = 'sweep.scope-copies';
/** Runs in a row that threw before staff are told. */
export const COPY_FAILURE_TRIES = 3;
/** After the first telling, the ledger is read again every this many runs: a day of runs 15 minutes apart. */
export const COPY_FAILURE_RETELL_RUNS = 96;
/** The copies one run tells of: a tenant with more failing at once is told of these, and of the rest the next day. */
export const COPY_FAILURE_MAX_TOLD = 10;

/** Whether the run that is this many in a row to throw reads the ledger at all. */
export function copyFailureTellsAt(tries: number): boolean {
  return tries === COPY_FAILURE_TRIES || (tries > COPY_FAILURE_TRIES && (tries - COPY_FAILURE_TRIES) % COPY_FAILURE_RETELL_RUNS === 0);
}

/**
 * Never throws: a failure that cannot be recorded is a log line, and the copy is tried again either way.
 * Once a day holds because one tenant's copies are run by its own alarm alone, one row after another.
 */
export async function tellCopyFailures(
  admin: Pick<HostAdmin, 'listOpsFailures' | 'recordOpsFailure'>,
  actor: PlatformActorId,
  failure: { failed: readonly { scopeId: ScopeId; moveId: string }[]; tries: number },
): Promise<void> {
  const { tries } = failure;
  if (!copyFailureTellsAt(tries)) return;
  const since = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
  const scopes = new Set<string>();
  for (const { scopeId, moveId } of failure.failed) {
    // One row a day for a scope: two moves' copies of it failing are one thing for staff to look at.
    if (scopes.has(scopeId)) continue;
    if (scopes.size >= COPY_FAILURE_MAX_TOLD) break;
    scopes.add(scopeId);
    try {
      const told = await admin.listOpsFailures(actor, { operation: COPY_FAILURE_OPERATION, scopeId, since, limit: 1 });
      if (told.length > 0) continue;
      // The digest prints neither the scope nor the move, so the message names them.
      await admin.recordOpsFailure({
        actor,
        operation: COPY_FAILURE_OPERATION,
        tenantId: null,
        scopeId,
        code: null,
        message: `scope ${scopeId}, move ${moveId}, ${tries} runs in a row: the copy this move left behind could not be wiped or settled; the log has the words`,
      });
    } catch (e) {
      console.error('scope-copy cleanup: the failure could not be recorded', { scopeId, moveId, error: e instanceof Error ? e.message : String(e) });
    }
  }
}
