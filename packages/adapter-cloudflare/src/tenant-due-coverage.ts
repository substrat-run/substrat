import { TENANT_DUE_INDEX_PAGE, type TenantDueIndexDo, type TenantDueIndexRow } from './tenant-due-index-do.js';
import type { TenantDueCheck } from './tenant-due-work-do.js';

/**
 * K-69's safety net (#3540): whether the tenant due index would have found what the `*\/15` pass's
 * handoff check rescues. The check is the fallback K-69 means to retire, and it can go only on
 * evidence that the index (and the nudge that reads it) covers what the check covers today.
 *
 * The check rescues a tenant when its due-work object held rows and no alarm stood for them (a lost
 * alarm), or held a row more than its overdue bound past due (an alarm that keeps failing): `ensure`
 * arms it in both cases and says so (`unarmed`, `overdue`). The nudge would have found that tenant
 * only if the index held, before the handoff, an earliest row at or before the earliest the object
 * held as the check left it (`heldDueAt`): the selection names it within the overdue bound of that
 * time. That is the earliest after the check, not before it: a handoff lowers an unattempted row to an
 * earlier deadline the directory gives it when the directory write's own handoff never landed, and the
 * tenant is due by that deadline, which the index never held. So:
 * - `covered`: the index held such a row;
 * - `late`: the index held a later earliest, so a note on an earlier row was lost, or a lowered
 *   deadline never reached the object, and the selection would name the tenant only past its bound;
 * - `missed`: the index held nothing for the tenant, or a cleared row;
 * - `unread`: the index could not be read, so nothing is claimed either way.
 *
 * The index must be read BEFORE the handoff: by default (`indexOrder: 'arm-first'`) every `ensure`
 * notes the object's rows as it leaves, so a read after it sees what the check just put right.
 *
 * Work the check STARTS (`started`: rows the object did not hold) is counted apart (`unheld`): no
 * index can cover it, since the index only reflects what objects hold. It is the event path's miss,
 * or a heal the pass still owns by design (a restore's first delivery), and the reader decides which
 * by the site. Read only: nothing here arms, wakes or runs anything.
 */

/** The most tenants a report names (`named`); the counts are always whole. */
export const TENANT_DUE_COVERAGE_NAMED = 20;

export type TenantDueCoverageVerdict = 'quiet' | 'covered' | 'late' | 'missed' | 'unread';

/**
 * One tenant's verdict from what its object's check found and what the index held before it:
 * the row, `null` when the index has no row for the tenant, `undefined` when it could not be read.
 */
export function judgeTenantDueCoverage(
  check: Pick<TenantDueCheck, 'heldDueAt' | 'unarmed' | 'overdue'>,
  indexed: TenantDueIndexRow | null | undefined,
): TenantDueCoverageVerdict {
  if (check.heldDueAt === null || (!check.unarmed && check.overdue === 0)) return 'quiet';
  if (indexed === undefined) return 'unread';
  if (indexed === null || indexed.earliestAt === null) return 'missed';
  return indexed.earliestAt <= check.heldDueAt ? 'covered' : 'late';
}

/**
 * The index's rows for these tenants, read {@link TENANT_DUE_INDEX_PAGE} at a time: `null` for a
 * tenant it holds nothing for. A page whose read fails leaves its tenants out (unread) and goes to
 * `onError`; it is never thrown, so the handoff it precedes always runs.
 */
export async function readTenantDueIndexRows(
  index: Pick<TenantDueIndexDo, 'rows'>,
  tenantIds: readonly string[],
  onError?: (err: unknown) => void,
): Promise<Map<string, TenantDueIndexRow | null>> {
  const read = new Map<string, TenantDueIndexRow | null>();
  for (let i = 0; i < tenantIds.length; i += TENANT_DUE_INDEX_PAGE) {
    const page = tenantIds.slice(i, i + TENANT_DUE_INDEX_PAGE);
    try {
      const rows = await index.rows(page);
      for (const id of page) read.set(id, null);
      for (const row of rows) read.set(row.tenantId, row);
    } catch (err) {
      onError?.(err);
    }
  }
  return read;
}

export interface TenantDueCoverageNamed {
  tenantId: string;
  verdict: 'late' | 'missed' | 'unread';
  /** The earliest row the object held, as the check left it (`heldDueAt`): what the index was judged against. */
  dueAt: number;
  /** The earliest the index held; null for a cleared row; `absent` for none; `unread` when it could not be read. */
  indexedAt: number | null | 'absent' | 'unread';
}

export interface TenantDueCoverageReport {
  /** Tenants whose check answered. */
  tenants: number;
  /** Of those, the ones the check rescued: a lost alarm or an overdue row. */
  rescued: number;
  covered: number;
  late: number;
  missed: number;
  unread: number;
  /** Tenants the check started rows for that their object did not hold: out of any index's reach. */
  unheld: number;
  /** The rescued tenants the index did not cover, up to {@link TENANT_DUE_COVERAGE_NAMED}. */
  named: TenantDueCoverageNamed[];
  /**
   * The tenants counted in `unheld`, ids only, up to {@link TENANT_DUE_COVERAGE_NAMED}. Present only where the
   * tally was asked to name them (`nameUnheld`): the site whose rows the directory's own write arms.
   */
  unheldNamed?: string[];
}

/** A tally over one handoff: `add` each tenant's check with what the index held before it. */
export function tenantDueCoverage(options: { nameUnheld?: boolean } = {}): {
  add(tenantId: string, check: TenantDueCheck, indexed: TenantDueIndexRow | null | undefined): TenantDueCoverageVerdict;
  report(): TenantDueCoverageReport;
} {
  const report: TenantDueCoverageReport = { tenants: 0, rescued: 0, covered: 0, late: 0, missed: 0, unread: 0, unheld: 0, named: [] };
  if (options.nameUnheld) report.unheldNamed = [];
  return {
    add(tenantId, check, indexed) {
      report.tenants += 1;
      if (check.started > 0) {
        report.unheld += 1;
        if (report.unheldNamed && report.unheldNamed.length < TENANT_DUE_COVERAGE_NAMED) report.unheldNamed.push(tenantId);
      }
      const verdict = judgeTenantDueCoverage(check, indexed);
      if (verdict === 'quiet') return verdict;
      report.rescued += 1;
      report[verdict] += 1;
      if (verdict !== 'covered' && report.named.length < TENANT_DUE_COVERAGE_NAMED) {
        report.named.push({
          tenantId,
          verdict,
          dueAt: check.heldDueAt!,
          indexedAt: indexed === undefined ? 'unread' : indexed === null ? 'absent' : indexed.earliestAt,
        });
      }
      return verdict;
    },
    report: () => ({ ...report, named: [...report.named], ...(report.unheldNamed ? { unheldNamed: [...report.unheldNamed] } : {}) }),
  };
}
