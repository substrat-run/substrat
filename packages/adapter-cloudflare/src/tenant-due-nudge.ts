import { TENANT_DUE_INDEX_PAGE, type TenantDueIndexDo } from './tenant-due-index-do.js';
import type { TenantDueRecheck, TenantDueWorkDo } from './tenant-due-work-do.js';

/**
 * K-69's safety net, second half (#3540): act on the tenant due index's selection
 * (`tenant-due-index-do.ts`, `overdue`) by asking each selected tenant's due-work object to re-check
 * itself (`tenant-due-work-do.ts`, `recheck`). Its work is the number of tenants whose alarm failed,
 * never the number of tenants.
 *
 * When it runs and how overdue a row must be before it is kicked are the caller's (`now`,
 * `overdueAfterMs`). The control plane runs it at the head of its `*\/15` pass behind
 * `TENANT_DUE_INDEX_NOTES`, off by default, with the index's hour as the bound.
 *
 * - **Bounded.** One run reads the selection a page at a time, oldest first, and stops at `maxTenants`
 *   (`truncated`); the next run starts from the oldest again.
 * - **Each tenant once per run.** A re-check re-notes the tenant, and a note that moves its row later
 *   while it stays overdue would put it ahead of the cursor; the run counts and skips it (`duplicates`).
 * - **Fresh, never trusted.** The selection is a hint. The object decides from its own rows and alarm
 *   whether anything needs arming, refuses a tenant it does not hold, drops a kind its deployment no
 *   longer owns, and notes what it found, which removes a stale index row.
 * - **One tenant's failure is its own.** A re-check that throws is counted and named; the run goes on.
 *
 * What it cannot see: a tenant whose note never reached the index. By default the object notes AFTER its
 * alarm is armed and logs a note that fails, so such a tenant still runs from its alarm, and is invisible
 * only if that alarm is later lost too. Under `indexOrder: 'note-first'` (K-69's order) an object arms
 * only where a note the index took covers the alarm, so a lost alarm is always in the selection; what is
 * left is an object whose FIRST note failed, which holds rows and neither an alarm nor an index row. In
 * both orders the `*\/15` pass's handoff check covers that: each `ensure` it makes notes the tenant
 * again. So the handoff check is the missed-note fallback and is not retired by this.
 */

export interface TenantDueNudgeOptions {
  /** The index whose selection is read. */
  index: Pick<TenantDueIndexDo, 'overdue'>;
  /** The tenant's due-work object: `ns.get(ns.idFromName(tenantDueWorkName(tenantId)))`. */
  objectOf(tenantId: string): Pick<TenantDueWorkDo, 'recheck'>;
  /** Epoch ms the selection is judged at. */
  now: number;
  /** How overdue a tenant's earliest row must be to be selected; the index's hour by default. An owner choice. */
  overdueAfterMs?: number;
  /** Tenants per index page; capped by the index at {@link TENANT_DUE_INDEX_PAGE}. */
  pageLimit?: number;
  /** The most tenants one run re-checks. Default {@link TENANT_DUE_NUDGE_MAX_TENANTS}. */
  maxTenants?: number;
  /** Re-checks in flight at once. Default 8. */
  concurrency?: number;
  onError?(err: unknown, tenantId: string): void;
}

export interface TenantDueNudgeReport {
  /** Index pages read. */
  pages: number;
  /** Distinct tenants re-checked. */
  selected: number;
  /** Selected again later in the same run, after their own re-check moved their row: skipped. */
  duplicates: number;
  /** True when the run stopped at `maxTenants` with more selected. */
  truncated: boolean;
  armed: number;
  onTime: number;
  cleared: number;
  /** Rows of an unowned kind the re-checks dropped. */
  dropped: number;
  failed: number;
  /** The first few tenants whose re-check failed. */
  failedTenantIds: string[];
}

/** The most tenants one nudge run re-checks by default. */
export const TENANT_DUE_NUDGE_MAX_TENANTS = 500;
const FAILED_IDS_REPORTED = 20;

export async function runTenantDueNudge(options: TenantDueNudgeOptions): Promise<TenantDueNudgeReport> {
  const maxTenants = Math.max(1, options.maxTenants ?? TENANT_DUE_NUDGE_MAX_TENANTS);
  const concurrency = Math.max(1, options.concurrency ?? 8);
  const report: TenantDueNudgeReport = {
    pages: 0, selected: 0, duplicates: 0, truncated: false,
    armed: 0, onTime: 0, cleared: 0, dropped: 0, failed: 0, failedTenantIds: [],
  };
  const seen = new Set<string>();
  const tally = (r: TenantDueRecheck) => {
    report.dropped += r.dropped;
    if (r.outcome === 'armed') report.armed += 1;
    else if (r.outcome === 'on-time') report.onTime += 1;
    else report.cleared += 1;
  };
  const recheck = async (tenantId: string) => {
    try {
      tally(await options.objectOf(tenantId).recheck(tenantId));
    } catch (err) {
      report.failed += 1;
      if (report.failedTenantIds.length < FAILED_IDS_REPORTED) report.failedTenantIds.push(tenantId);
      if (options.onError) options.onError(err, tenantId);
      else console.error('tenant due nudge: a re-check failed; the next run asks again', { tenantId, err });
    }
  };

  let after: string | undefined;
  for (;;) {
    const page = await options.index.overdue({
      now: options.now,
      ...(options.overdueAfterMs !== undefined ? { overdueAfterMs: options.overdueAfterMs } : {}),
      ...(options.pageLimit !== undefined ? { limit: options.pageLimit } : {}),
      ...(after !== undefined ? { after } : {}),
    });
    report.pages += 1;
    const fresh: string[] = [];
    for (const { tenantId } of page.tenants) {
      if (seen.has(tenantId)) {
        report.duplicates += 1;
        continue;
      }
      if (seen.size >= maxTenants) {
        report.truncated = true;
        break;
      }
      seen.add(tenantId);
      fresh.push(tenantId);
    }
    for (let i = 0; i < fresh.length; i += concurrency) await Promise.all(fresh.slice(i, i + concurrency).map(recheck));
    report.selected = seen.size;
    if (report.truncated || page.next === null) return report;
    if (seen.size >= maxTenants) {
      // The budget is spent exactly at a page's end: truncated only if the selection goes on.
      const more = await options.index.overdue({
        now: options.now,
        ...(options.overdueAfterMs !== undefined ? { overdueAfterMs: options.overdueAfterMs } : {}),
        limit: TENANT_DUE_INDEX_PAGE,
        after: page.next,
      });
      report.truncated = more.next !== null || more.tenants.some((t) => !seen.has(t.tenantId));
      return report;
    }
    after = page.next;
  }
}
