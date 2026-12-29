import { errorCodeOf, type DirectoryCopyByReference, type DirectoryCopyReferenceCheck, type PlatformActorId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/**
 * A fault in the daily directory copy's by-reference read (#3389's switch, #3325) as an ops-failure row, which
 * the staff failure digest mails and the console lists. Until now it reached a log line, so nobody could rely on
 * the verify step that tells whether the switch may be turned on.
 *
 * One row per copy and cause, never one per table (the tables are listed in the row's text) and never one per
 * retry: a copy that cannot be taken is tried every few hours, and each try meets the row already filed for the
 * day's copy. The row has NO tenant (what it says is the platform's to act on). It names no row's content, only
 * tables and counts. A day's copy that goes whole files nothing; a later day's row supersedes an earlier one by
 * being newer, and the ledger's own retention removes the old.
 *
 * Only a copy asked to read by reference files here (`off` files nothing: the generic `directory.backup` row
 * still reports a copy that failed). It never throws; the sweep is not sunk by its reporter.
 */
export const DIRECTORY_COPY_REFERENCE_OPERATION = 'directory.backup.reference';

/**
 * `differs`: a `verify` copy found an append-only table changing under it. `refused`: a table read by reference
 * lost rows it may not lose, had rows replaced or was altered while the copy was read, or the copy lacks rows a table still held, so the
 * copy was not stored. `read-failed`: any other failure.
 */
export type DirectoryCopyFaultCause = 'differs' | 'refused' | 'read-failed';

const TEXT_CHARS = 1500;

/** The cause of a copy that threw while reading by reference. */
export function directoryCopyFaultCauseOf(err: unknown): DirectoryCopyFaultCause {
  const message = err instanceof Error ? err.message : String(err);
  return errorCodeOf(err) === 'conflict' && /(lost|lacks) \d+ row|was altered while|had rows replaced while|was not counted when/.test(message) ? 'refused' : 'read-failed';
}

/** The tables a `verify` copy found differing, with counts, as one sentence. */
export function differingTablesOf(faults: readonly DirectoryCopyReferenceCheck[]): string {
  return faults
    .map((f) => (f.ddlChanged ? `${f.table} (rebuilt)` : `${f.table} (${f.missing} missing, ${f.changed} changed, ${f.extra} extra)`))
    .join(', ');
}

/**
 * What every fault says about the switch. Turning it `off` is not the safe way back: the next copy would then
 * snapshot every table in one transaction, which is not shown to be safe for a large directory.
 */
const KEEP_THE_MODE =
  'Leave DIRECTORY_BACKUP_BY_REFERENCE as it is and report it: the copies already stored are kept. Turning it off ' +
  'makes the next copy a snapshot of every table in one transaction, which is not shown to be safe for a large directory.';

/**
 * The row's text: the head, the cause with its detail, then the advice. Only the detail is shortened to fit
 * `TEXT_CHARS`, so a long error never cuts the advice off.
 */
function textOf(cause: DirectoryCopyFaultCause, day: string, detail: string): string {
  const head = `directory copy of ${day} (by reference):`;
  const parts = ((d: string): [string, string] => {
    switch (cause) {
      case 'differs':
        return [`${head} a by-reference read would have differed from the snapshot in append-only tables: ${d}.`,
          `This copy was taken whole, from the snapshot. Do not turn the switch on until a person has explained it. ${KEEP_THE_MODE}`];
      case 'refused':
        return [`${head} a table read by reference did not match the copy when it had been read, so the copy was not stored: ${d}.`,
          'The next try, within hours, takes a new copy. If this repeats on the next day, something is pruning or ' +
            `rebuilding the table nightly, or the read skips rows: find it. ${KEEP_THE_MODE}`];
      case 'read-failed':
        return [`${head} the copy could not be read: ${d}.`,
          `It is tried again within hours. ${KEEP_THE_MODE}`];
    }
  });
  const room = Math.max(0, TEXT_CHARS - parts('').join(' ').length);
  const clipped = detail.length > room ? `${detail.slice(0, Math.max(0, room - 1))}…` : detail;
  return parts(clipped).join(' ');
}

/** Files the row for `day`'s copy and `cause` unless it is already filed. Resolves true when it filed one. */
export async function fileDirectoryCopyFault(input: {
  admin: Pick<HostAdmin, 'listOpsFailures' | 'recordOpsFailure'>;
  actor: PlatformActorId;
  mode: DirectoryCopyByReference;
  /** The day (UTC, `YYYY-MM-DD`) the copy was due: every try of one copy shares it. */
  day: string;
  cause: DirectoryCopyFaultCause;
  detail: string;
}): Promise<boolean> {
  if (input.mode === 'off') return false;
  try {
    const message = textOf(input.cause, input.day, input.detail);
    const prefix = `directory copy of ${input.day} (by reference):`;
    const filed = await input.admin.listOpsFailures(input.actor, {
      operation: DIRECTORY_COPY_REFERENCE_OPERATION,
      since: `${input.day}T00:00:00.000Z`,
      limit: 20,
    });
    if (filed.some((f) => f.stage === input.cause && f.message.startsWith(prefix))) return false;
    await input.admin.recordOpsFailure({
      actor: input.actor,
      operation: DIRECTORY_COPY_REFERENCE_OPERATION,
      stage: input.cause,
      tenantId: null,
      code: input.cause === 'refused' ? 'conflict' : null,
      message,
    });
    return true;
  } catch (err) {
    console.error('directory-backup: recording the by-reference fault failed', err instanceof Error ? err.message : String(err));
    return false;
  }
}
