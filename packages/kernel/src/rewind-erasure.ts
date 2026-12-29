/**
 * A rewind across a subject erasure is refused (#37). A point-in-time rewind returns a scope's whole storage
 * to a bookmark and runs no erasure again. Until a rewind
 * runs the recorded erasures again (as a restore does), it is refused when an erasure reached the scope at,
 * after, or shortly before the bookmark's recorded time (`REWIND_ERASURE_MARGIN_MS`: clocks differ, and an
 * erasure may have been running then), and whenever one is owed there, unless all it still waits for is the
 * mark in the sign-in records (`owedForTheMarkAlone`; they are no part of a scope's storage, so a rewind
 * brings none back). `force` does not reach past it. A
 * bookmark whose time is not known (a raw one, which only `force` admits) is refused if the scope has ever
 * had an erasure. Where the erasures cannot be read, the rewind is refused: let through blind, it is the
 * one outcome this exists to stop.
 *
 * Two places judge, so that a rewind is judged whichever way it is asked. The control plane's `rewindScope` reads the
 * admin log (every erasure's row, never swept, so erasures from before the scope kept its own mark), the
 * scope's tombstones in the directory, and both owed ledgers (`rewindErasureRefusal`). A tombstone the log
 * holds no erasure row for (a directory restored from a copy taken before the erasure keeps the tombstone
 * and loses the row) has no known time, so it refuses. The scope object judges its own mark and owed flag
 * (`rewindCrossesErasure`) on every call that reaches it, from any caller.
 */
import { errorCodeOf, substratError, type PlatformActorId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from './scope-host.js';
import { owedForTheMarkAlone } from './owed-erasure.js';

/** How long before a bookmark's recorded time an erasure still refuses a rewind to it. */
export const REWIND_ERASURE_MARGIN_MS = 10 * 60_000;

/**
 * The sentence a rewind refused across an erasure answers, naming both ways out. `copy`: the safety copy taken
 * before the promote, when the caller looked; `null` when it looked and none is held; omitted when it could not.
 */
export function rewindErasureRefusalText(copy?: { capturedAt: string } | null): string {
  const lead =
    'a subject erasure reached this scope at, after or shortly before the point this rewind returns to, or one is owed here, ' +
    'and a rewind does not run erasures again, so it is refused whatever force says; ';
  if (copy === null) {
    return (
      lead +
      'no copy from before the promote is held (it may have been skipped, or have expired), so fix the migration and promote a new version'
    );
  }
  const which = copy ? `the copy taken at ${copy.capturedAt}` : 'the copy taken before the promote';
  return lead + `restore ${which} instead, which runs every recorded erasure again, or fix the migration and promote a new version`;
}

/**
 * Whether a rewind to a bookmark taken at `takenAt` (null: not known) crosses an erasure the scope itself
 * recorded at `erasedAt` (its latest; null: none recorded), or one it owes.
 */
export function rewindCrossesErasure(input: {
  erasedAt: string | null;
  owes: boolean;
  takenAt: string | null;
  marginMs?: number;
}): boolean {
  if (input.owes) return true;
  if (input.erasedAt === null) return false;
  if (input.takenAt === null) return true;
  const taken = Date.parse(input.takenAt);
  const erased = Date.parse(input.erasedAt);
  // A time that does not parse is not known: judged as no time at all.
  if (Number.isNaN(taken) || Number.isNaN(erased)) return true;
  return erased >= taken - (input.marginMs ?? REWIND_ERASURE_MARGIN_MS);
}

/**
 * The refusal for a rewind of `scopeId` to a bookmark taken at `takenAt` (null: not known), or null when it may
 * run. Reads the admin log for the scope's erasures since then (its own `shredSubject` rows, and an erasure at
 * it as a dependent app, K-63, which the log keeps on the tenant with the scope among the outcomes), the
 * scope's tombstones, and both owed ledgers. A tombstone counts at the time of its erasure's row in the log;
 * one with no row there is not known, and refuses. An admin without the owed ledger cannot say nothing is
 * owed, so it refuses too.
 */
export async function rewindErasureRefusal(input: {
  admin: Pick<HostAdmin, 'auditLog' | 'owedErasures' | 'listShreddedSubjects'>;
  actor: PlatformActorId;
  tenantId: TenantId;
  scopeId: ScopeId;
  takenAt: string | null;
  copy?: { capturedAt: string } | null;
  marginMs?: number;
}): Promise<Error | null> {
  const { admin, actor, tenantId, scopeId } = input;
  const taken = input.takenAt === null ? Number.NaN : Date.parse(input.takenAt);
  const since = Number.isNaN(taken)
    ? undefined
    : new Date(taken - (input.marginMs ?? REWIND_ERASURE_MARGIN_MS)).toISOString();
  const bound = since === undefined ? {} : { since };
  const refused = () => substratError('conflict', rewindErasureRefusalText(input.copy));
  try {
    if (!admin.owedErasures) throw new Error('this host keeps no owed-erasure ledger');
    const shreds = await admin.auditLog(actor, { tenantId, scopeId, action: 'shredSubject', ...bound, limit: 1 });
    if (shreds.length > 0) return refused();
    const dependents = await admin.auditLog(actor, { tenantId, action: 'eraseAtDependents', ...bound });
    const reached = dependents.some((row) => {
      const outcomes = (row.after as { dependents?: readonly { scopeId?: unknown }[] } | null)?.dependents;
      return (outcomes ?? []).some((o) => o.scopeId === scopeId);
    });
    if (reached) return refused();
    const owed = await admin.owedErasures(actor, tenantId);
    if (owed.erasures.some((r) => r.scopeId === scopeId && !owedForTheMarkAlone(r.reason)) || owed.dependents.some((r) => r.scopeId === scopeId)) {
      return refused();
    }
    // The scope's tombstones. Every erasure the log keeps here is before `since` (any since was refused above),
    // so a tombstone whose erasure the log names passes; one it names nowhere has no known time.
    const tombstoned = new Set<string>();
    for (let cursor: string | undefined; ; ) {
      const page = await admin.listShreddedSubjects(actor, tenantId, scopeId, cursor);
      for (const s of page.subjects) tombstoned.add(s);
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    if (tombstoned.size > 0) {
      const subjectOf = (row: { after: unknown }) => (row.after as { subjectId?: unknown } | null)?.subjectId;
      const known = new Set<unknown>((await admin.auditLog(actor, { tenantId, scopeId, action: 'shredSubject' })).map(subjectOf));
      for (const row of await admin.auditLog(actor, { tenantId, action: 'eraseAtDependents' })) {
        const outcomes = (row.after as { dependents?: readonly { scopeId?: unknown }[] } | null)?.dependents;
        if ((outcomes ?? []).some((o) => o.scopeId === scopeId)) known.add(subjectOf(row));
      }
      if ([...tombstoned].some((s) => !known.has(s))) return refused();
    }
    return null;
  } catch (err) {
    return substratError(
      'unavailable',
      `this scope's erasures could not be read, so the rewind is refused rather than run blind; try again later ` +
        `(${errorCodeOf(err) ?? (err instanceof Error ? err.name : 'error')})`,
    );
  }
}
