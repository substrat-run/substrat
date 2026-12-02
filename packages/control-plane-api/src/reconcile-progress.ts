/**
 * K-69 (no scheduled walk over tenants), step 5 of rfc/tenant-scale.md §7.5: how far a promote's
 * provision reconcile has reached a vertical's installs, idle ones included.
 *
 * Read on demand from the directory's scope rows (one `listScopes` for the vertical, one serving
 * read), and counted with the rule both reconciles use (`reconcileProgressOf`), so "complete" here
 * means neither the on-wake handler nor the batched pass has anything left to do. Nothing is woken
 * to count it: an idle scope is counted where its receipt stands. Once the directory is split per
 * tenant (step 3, K-68), the same reading is answered from the per-(vertical, version) projection
 * in the cross-tenant index instead of these rows; its shape does not change.
 */
import { isPrimaryScope, provisionReconcileTarget, reconcileProgressOf, runningVersionOf, type HostAdmin, type ServingPointer } from '@substrat-run/kernel';
import {
  instant,
  reconcileParityReading,
  reconcileProgressReading,
  type AdminLogEntry,
  type PlatformActorId,
  type ReconcileParityQuery,
  type ReconcileParityReading,
  type ReconcileProgressReading,
  type Scope,
} from '@substrat-run/contracts';
import { PLATFORM_SWEEP_ACTOR, RECONCILE_ON_WAKE_ACTOR } from './provision-reconcile-intent.js';

export async function readReconcileProgress(
  admin: Pick<HostAdmin, 'listScopes' | 'verticalServing'>,
  actor: PlatformActorId,
  vertical: string,
  now: () => Date = () => new Date(),
): Promise<ReconcileProgressReading> {
  const asOf = instant.parse(now().toISOString());
  const { scopes, servingVersionId, serving } = await readInstalls(admin, actor, vertical);
  return reconcileProgressReading.parse(reconcileProgressOf(vertical, servingVersionId, scopes, serving, asOf));
}

/** The vertical's active scopes and what it serves: the one read both readings count from. */
async function readInstalls(admin: Pick<HostAdmin, 'listScopes' | 'verticalServing'>, actor: PlatformActorId, vertical: string) {
  const [scopes, state] = await Promise.all([
    admin.listScopes(actor, { vertical, status: 'active' }),
    admin.verticalServing(actor, vertical),
  ]);
  // K-65 (#3539 part 2): an install on an earlier major is reconciled against what its script runs.
  const serving: ServingPointer | null = state
    ? { ref: state.ref, versionId: state.versionId, ...(state.earlier ? { earlier: state.earlier } : {}) }
    : null;
  return { scopes, servingVersionId: state?.versionId ?? null, serving };
}

/** One admin-log page of receipts, and how many pages one parity reading reads at most. */
export const PARITY_RECEIPT_PAGE = 1_000;
export const PARITY_RECEIPT_PAGES = 10;

type Path = 'onWake' | 'pass' | 'other';
const pathOf = (actor: string): Path => (actor === RECONCILE_ON_WAKE_ACTOR ? 'onWake' : actor === PLATFORM_SWEEP_ACTOR ? 'pass' : 'other');

/**
 * K-69 (rfc/tenant-scale.md §7.5, #3540): the parity of the on-wake reconcile with the batched pass,
 * per version, from what is already kept and with nothing woken to read it. The installs and what
 * is pending for each version are the progress count's rule over the same scope rows; who settled
 * them is the admin log's `markScopeProvisioned` rows, filed by actor (`RECONCILE_ON_WAKE_ACTOR`,
 * `PLATFORM_SWEEP_ACTOR`, anyone else) under the version each receipt NAMES. So a receipt for an
 * earlier version is never counted as work done for the one its scope runs now.
 *
 * The receipts are read from the directory, which keeps the admin log whole (its lake projection
 * leaves `after`, and so the version, out: #3481), newest first, at most
 * `PARITY_RECEIPT_PAGE × PARITY_RECEIPT_PAGES` rows; past that the reading says `truncated`.
 */
export async function readReconcileParity(
  admin: Pick<HostAdmin, 'listScopes' | 'verticalServing' | 'auditLog'>,
  actor: PlatformActorId,
  vertical: string,
  query: ReconcileParityQuery,
  opts: { now?: () => Date; page?: number; pages?: number } = {},
): Promise<ReconcileParityReading> {
  const { now = () => new Date(), page: pageSize = PARITY_RECEIPT_PAGE, pages = PARITY_RECEIPT_PAGES } = opts;
  const asOf = instant.parse(now().toISOString());
  const since = instant.parse(query.since);
  const until = query.until === undefined ? null : instant.parse(query.until);
  const { scopes, servingVersionId, serving } = await readInstalls(admin, actor, vertical);
  const progress = reconcileProgressOf(vertical, servingVersionId, scopes, serving, asOf);
  const installs = new Map<string, Scope>(scopes.filter((s) => s.vertical === vertical && s.status === 'active' && isPrimaryScope(s)).map((s) => [s.id, s]));

  // The latest receipt each install has for each version in the window: the first one met, newest first.
  const latest = new Map<string, Map<string, Path>>();
  let read = 0;
  let truncated = false;
  let cursor: string | undefined;
  for (let page = 0; ; page += 1) {
    if (page === pages) {
      truncated = true;
      break;
    }
    const entries: AdminLogEntry[] = await admin.auditLog(actor, {
      action: 'markScopeProvisioned',
      since,
      ...(until !== null ? { until } : {}),
      order: 'desc',
      limit: pageSize,
      ...(cursor !== undefined ? { cursor } : {}),
    });
    read += entries.length;
    for (const e of entries) {
      const versionId = (e.after as { versionId?: unknown } | null)?.versionId;
      if (e.scopeId === null || !installs.has(e.scopeId) || typeof versionId !== 'string') continue;
      const byVersion = latest.get(versionId) ?? new Map<string, Path>();
      if (!byVersion.has(e.scopeId)) byVersion.set(e.scopeId, pathOf(e.actor));
      latest.set(versionId, byVersion);
    }
    if (entries.length < pageSize) break;
    cursor = entries.at(-1)!.id;
  }

  const zero = () => ({ onWake: 0, pass: 0, other: 0 });
  const rows = new Map<string, ReconcileParityReading['versions'][number]>();
  const rowOf = (versionId: string) => {
    let r = rows.get(versionId);
    if (!r) {
      r = { versionId, installs: 0, settled: 0, pending: { total: 0, receipt: 0, followUp: 0 }, receipts: zero(), settledBy: { ...zero(), before: 0 } };
      rows.set(versionId, r);
    }
    return r;
  };
  for (const s of installs.values()) {
    const running = runningVersionOf(s, serving);
    if (running === null) continue;
    const r = rowOf(running);
    r.installs += 1;
    const behind = provisionReconcileTarget(s, serving);
    if (behind === null) {
      r.settled += 1;
      r.settledBy[latest.get(running)?.get(s.id) ?? 'before'] += 1;
    } else {
      r.pending.total += 1;
      r.pending[behind.receiptBehind ? 'receipt' : 'followUp'] += 1;
    }
  }
  for (const [versionId, byScope] of latest) {
    const r = rowOf(versionId);
    for (const path of byScope.values()) r.receipts[path] += 1;
  }
  const versions = [...rows.values()]
    .filter((r) => query.version === undefined || r.versionId === query.version)
    .sort(
      (a, b) =>
        Number(b.versionId === servingVersionId) - Number(a.versionId === servingVersionId) ||
        b.installs - a.installs ||
        b.versionId.localeCompare(a.versionId),
    );
  return reconcileParityReading.parse({
    vertical,
    servingVersionId,
    since,
    until,
    versions,
    unknown: progress.unknown,
    copies: progress.copies,
    receiptsRead: read,
    truncated,
    complete: progress.complete,
    asOf,
  });
}
