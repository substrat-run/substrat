/**
 * K-69: a copy a move left behind that the tenant's alarm cannot wipe or settle, told to staff.
 *
 * The alarm's `copies` row tries every copy, and a run where one of them failed throws, so the object counts
 * it and backs off: 1, 2, 4, 8 minutes, then every 15. From the third run in a row that threw, each copy that
 * failed in it is one operation-failure row a UTC day. After that the ledger is read again every fourth run
 * (about once an hour at 15 minutes a run), not every run: for one failing copy that is some 24 small reads a
 * day, for twelve some 340, and none while nothing fails. A run that settles every copy ends the count.
 *
 * The count is the tenant's row's, not a copy's, and the row says so: it names how many runs of the tenant's
 * clean-up failed in a row, not how often this copy did, and a run that threw for another reason counts too.
 * A copy that starts to fail while another of the same tenant has failed for a while is told at the next run
 * that reads the ledger, so within the hour.
 *
 * One run tells of at most ten scopes, and only scopes not told today take a place, so with more failing the
 * rest are told at the next run that reads the ledger.
 *
 * A pending copy (a move that died before its bind) is judged by its age instead. A run that fails on one has
 * claimed it for a lease, so the run after it finds nothing it may claim, and that answer ends the count: it
 * would go 1, 0, 1, 0 and never reach three. So a failed pending copy whose move began more than three leases
 * ago is told whatever the count says. Such a run comes about once a lease, so its read is at most one small read
 * a lease (some 48 a day) for that tenant.
 *
 * The row has no tenant, so only staff read it (#2540), and the pass's failure digest mails it. It names the
 * scope and the move by id and says nothing of what the deployment answered: that is in the alarm's log line.
 */
import type { PlatformActorId, ScopeId } from '@substrat-run/contracts';
import { SCOPE_COPY_LEASE_MS, ulidTime, type HostAdmin } from '@substrat-run/kernel';

export const COPY_FAILURE_OPERATION = 'sweep.scope-copies';
/** Runs in a row that threw before staff are told. */
export const COPY_FAILURE_TRIES = 3;
/** After the first telling, the ledger is read again every this many runs: about an hour of runs 15 minutes apart. */
export const COPY_FAILURE_RETELL_RUNS = 4;
/** The scopes one run writes a row for. Scopes told today take no place, so the rest are told at the next run that reads. */
export const COPY_FAILURE_MAX_TOLD = 10;

/** A failed pending copy whose move began this long ago is told, whatever the count: three leases. */
export const COPY_FAILURE_PENDING_AGE_MS = 3 * SCOPE_COPY_LEASE_MS;

/** A failed copy, as the run saw it: `pending` when its move never bound. */
export interface FailedCopy {
  scopeId: ScopeId;
  moveId: string;
  pending: boolean;
}

/** When the move of a pending copy began, read off its id, or null for an id that is not a ulid. */
function moveBeganAt(moveId: string): number | null {
  try {
    return ulidTime(moveId);
  } catch {
    return null;
  }
}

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
  failure: { failed: readonly FailedCopy[]; tries: number },
  now = Date.now(),
): Promise<void> {
  const { tries } = failure;
  const byCount = copyFailureTellsAt(tries);
  const since = `${new Date(now).toISOString().slice(0, 10)}T00:00:00.000Z`;
  const seen = new Set<string>();
  let written = 0;
  for (const { scopeId, moveId, pending } of failure.failed) {
    const began = pending ? moveBeganAt(moveId) : null;
    const stale = began !== null && now - began >= COPY_FAILURE_PENDING_AGE_MS;
    if (!byCount && !stale) continue;
    // One row a day for a scope: two moves' copies of it failing are one thing for staff to look at.
    if (seen.has(scopeId)) continue;
    seen.add(scopeId);
    if (written >= COPY_FAILURE_MAX_TOLD) break;
    try {
      const told = await admin.listOpsFailures(actor, { operation: COPY_FAILURE_OPERATION, scopeId, since, limit: 1 });
      // A scope told today takes no place among the ten, or the same ten would hide the rest for good.
      if (told.length > 0) continue;
      written++;
      // The digest prints neither the scope nor the move, so the message names them.
      await admin.recordOpsFailure({
        actor,
        operation: COPY_FAILURE_OPERATION,
        tenantId: null,
        scopeId,
        code: null,
        message: stale
          ? `scope ${scopeId}, move ${moveId}: the move began at ${new Date(began!).toISOString()} and never bound, and the copy it left could not be settled since; the log has the words`
          : `scope ${scopeId}, move ${moveId}: the copy this move left behind could not be wiped or settled, and the tenant's copy clean-up has failed ${tries} runs in a row; the log has the words`,
      });
    } catch (e) {
      console.error('scope-copy cleanup: the failure could not be recorded', { scopeId, moveId, error: e instanceof Error ? e.message : String(e) });
    }
  }
}
