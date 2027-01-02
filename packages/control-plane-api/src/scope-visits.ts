/**
 * K-69 (#3540): `GET /scope-visits`, the staff read of the active scopes the scheduled pass has not reached for
 * more than {@link SCOPE_VISIT_LATE_HOURS} hours.
 *
 * Every active scope is to be reached once a day whatever the nets are set to: the pass drains it, or its daily
 * canary does where `INTENT_DRAIN_NET=on` leaves it out, and the storage gauge then reads its size on that wake.
 * So the gauge's newest reading is when the scope last answered, and it is kept already: this read stores
 * nothing and wakes nothing. Where `LAKE_PASS_NET=on` is set too, the canary has one hour of the day, so a scope
 * that misses it waits for the next day's, about 48 hours since its last visit; it is listed here from the 30th.
 *
 * Only a reading counts. An attempt that got none (the drain reached no deployment, the read failed) is named
 * with what it was, never taken for a visit.
 */
import type { PlatformActorId, Scope } from '@substrat-run/contracts';
import type { HostAdmin, ScopeStorageAttempt, ScopeVisitFailure } from '@substrat-run/kernel';

/** A scope is late once its last visit is older than this: a day, its one hour, and a few hours for a pass behind. */
export const SCOPE_VISIT_LATE_HOURS = 30;
/** The most scopes one answer names, longest since a visit first. `late` counts every one. */
export const SCOPE_VISITS_NAMED = 200;

/**
 * Why a scope is late. `not-tried`: nothing tried it in that time, which is a canary that missed its hour.
 * `no-answer`: tried, and no deployment answered, or its size is not one the gauge can read. `failed`: tried, and the
 * read failed; standing for an app from before the size could be read.
 */
export type ScopeVisitLateWhy = 'not-tried' | 'no-answer' | 'failed';

export interface ScopeVisitsReading {
  readAt: string;
  lateAfterHours: number;
  /** The active scopes of an app judged: those the directory has held for longer than `lateAfterHours`. */
  scopes: number;
  late: number;
  why: Record<ScopeVisitLateWhy, number>;
  named: {
    tenantId: string;
    scopeId: string;
    vertical: string;
    why: ScopeVisitLateWhy;
    /** Why its newest attempt got no reading, as a code; null where it got one, where there was none, or none was kept. */
    code: ScopeVisitFailure | null;
    /** Its newest reading; null where it was never read. */
    lastVisitAt: string | null;
    /** Its newest attempt, whatever it got; null where there was none. */
    lastTriedAt: string | null;
  }[];
  namedTruncated: boolean;
}

/** The reading as of `nowMs`, or null where the host keeps no storage gauge. */
export async function readScopeVisits(
  admin: Pick<HostAdmin, 'listScopes' | 'listScopeStorage' | 'listScopeStorageAttempts'>,
  actor: PlatformActorId,
  nowMs: number,
): Promise<ScopeVisitsReading | null> {
  if (!admin.listScopeStorage || !admin.listScopeStorageAttempts) return null;
  const [scopes, samples, attempts] = await Promise.all([
    admin.listScopes(actor, { status: 'active' }),
    admin.listScopeStorage(actor, { latest: true }),
    admin.listScopeStorageAttempts(actor),
  ]);
  const visited = new Map<string, string>(samples.map((s) => [s.scopeId, s.readAt]));
  const tried = new Map<string, ScopeStorageAttempt>(attempts.map((a) => [a.scopeId, a]));
  const lateBefore = nowMs - SCOPE_VISIT_LATE_HOURS * 3_600_000;
  const isLate = (at: string | undefined) => at === undefined || Date.parse(at) < lateBefore;
  // A scope of no app has no deployment to visit, and one made since has had no day to be visited in.
  const judged = scopes.filter((s): s is Scope & { vertical: string } => s.vertical !== null && isLate(s.createdAt));
  const why: Record<ScopeVisitLateWhy, number> = { 'not-tried': 0, 'no-answer': 0, failed: 0 };
  const late = judged
    .filter((s) => isLate(visited.get(s.id)))
    .map((s) => {
      const attempt = tried.get(s.id);
      const reason: ScopeVisitLateWhy = isLate(attempt?.attemptedAt) ? 'not-tried' : attempt!.error === null ? 'no-answer' : 'failed';
      why[reason] += 1;
      return { tenantId: s.tenantId, scopeId: s.id, vertical: s.vertical, why: reason, code: attempt?.code ?? null, lastVisitAt: visited.get(s.id) ?? null, lastTriedAt: attempt?.attemptedAt ?? null };
    })
    .sort((a, b) => Date.parse(a.lastVisitAt ?? '1970-01-01') - Date.parse(b.lastVisitAt ?? '1970-01-01') || (a.scopeId < b.scopeId ? -1 : 1));
  return {
    readAt: new Date(nowMs).toISOString(),
    lateAfterHours: SCOPE_VISIT_LATE_HOURS,
    scopes: judged.length,
    late: late.length,
    why,
    named: late.slice(0, SCOPE_VISITS_NAMED),
    namedTruncated: late.length > SCOPE_VISITS_NAMED,
  };
}
