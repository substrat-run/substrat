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
import {
  SWITCH_ACTIONS,
  isPrimaryScope,
  contractsToInstalls,
  entitlementsOfTenants,
  provisionReconcileTarget,
  reconcileProgressOf,
  runningVersionOf,
  type HostAdmin,
  type ServingPointer,
} from '@substrat-run/kernel';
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
  type TenantId,
} from '@substrat-run/contracts';
import { PLATFORM_SWEEP_ACTOR, RECONCILE_ON_WAKE_ACTOR } from './provision-reconcile-intent.js';

/** What both readings read of the directory. The two fleet reads are absent from a fake that predates them. */
type InstallsAdmin = Pick<HostAdmin, 'listScopes' | 'verticalServing'> &
  Partial<Pick<HostAdmin, 'contractBindingTargets' | 'fleetEntitlements'>>;

export async function readReconcileProgress(
  admin: InstallsAdmin,
  actor: PlatformActorId,
  vertical: string,
  now: () => Date = () => new Date(),
): Promise<ReconcileProgressReading> {
  const asOf = instant.parse(now().toISOString());
  const { scopes, servingVersionId, serving, contractsTo, entitlementsOf } = await readInstalls(admin, actor, vertical);
  return reconcileProgressReading.parse(
    reconcileProgressOf(vertical, servingVersionId, scopes, serving, contractsTo, entitlementsOf, asOf),
  );
}

/** The vertical's active scopes and what it serves: the one read both readings count from. */
async function readInstalls(admin: InstallsAdmin, actor: PlatformActorId, vertical: string) {
  const [scopes, state, contractsTo, entitlementsOf] = await Promise.all([
    admin.listScopes(actor, { vertical, status: 'active' }),
    admin.verticalServing(actor, vertical),
    contractsToInstalls(admin, actor),
    entitlementsOfTenants(admin, actor),
  ]);
  // K-65 (#3539 part 2): an install on an earlier major is reconciled against what its script runs.
  const serving: ServingPointer | null = state
    ? { ref: state.ref, versionId: state.versionId, ...(state.earlier ? { earlier: state.earlier } : {}) }
    : null;
  return { scopes, servingVersionId: state?.versionId ?? null, serving, contractsTo, entitlementsOf };
}

/** One admin-log page of receipts, and how many pages' worth of rows one parity reading reads at most, across its tenants. */
export const PARITY_RECEIPT_PAGE = 1_000;
export const PARITY_RECEIPT_PAGES = 10;
/**
 * #3540: how many pass receipts one parity reading judges the kind of (`passReceiptKinds`), each one
 * directory read of the row before it. Past it, a receipt is `unjudged`.
 */
export const PARITY_KIND_LOOKUPS = 200;

type Path = 'onWake' | 'pass' | 'other';
const pathOf = (actor: string): Path => (actor === RECONCILE_ON_WAKE_ACTOR ? 'onWake' : actor === PLATFORM_SWEEP_ACTOR ? 'pass' : 'other');

interface ReceiptPaths {
  latest: Path;
  observed: Set<Path>;
  tenantId: TenantId;
  /** The ids of the pass's receipts for this install and version in the window, newest first. */
  pass: string[];
}

/** Why the pass wrote a receipt, judged from the row before it on the install (#3540). */
type PassReceiptKind = 'first' | 'followUp' | 'behind' | 'unjudged';
/** An install with several pass receipts counts under the first of these that any of them is. */
const KIND_ORDER: readonly PassReceiptKind[] = ['behind', 'unjudged', 'followUp', 'first'];

/**
 * The kind of a pass receipt for `versionId`, from the row before it on the same install: the
 * previous receipt (`markScopeProvisioned`, whose `after.versionId` is what the install's receipt
 * named until then) or a kill switch's row. A switch call clears the receipt in the same write as its
 * record (#2045), so an applied one means the receipt named nothing; any other phase may or may not
 * have got that far.
 */
function passReceiptKindOf(prior: AdminLogEntry | undefined, versionId: string): PassReceiptKind {
  if (prior === undefined) return 'first';
  const after = (prior.after ?? null) as { versionId?: unknown; phase?: unknown } | null;
  if (prior.action === 'markScopeProvisioned') {
    const named = after?.versionId;
    if (typeof named !== 'string') return 'first';
    return named === versionId ? 'followUp' : 'behind';
  }
  return after?.phase === 'applied' ? 'first' : 'unjudged';
}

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
 * `PARITY_RECEIPT_PAGE × PARITY_RECEIPT_PAGES` rows in all; past that the reading says `truncated`.
 * While the vertical is installed in no more tenants than `PARITY_RECEIPT_PAGES`, they are read one
 * tenant at a time, so a busy vertical elsewhere spends none of the rows. Installed in more, the log is
 * read whole instead, so the directory calls stay bounded however many tenants install it (each one is
 * a directory read and an access row): another vertical's receipts in the window then spend rows, and
 * a reading they crowd out says `truncated` rather than miscounting.
 */
export async function readReconcileParity(
  admin: InstallsAdmin & Pick<HostAdmin, 'auditLog'>,
  actor: PlatformActorId,
  vertical: string,
  query: ReconcileParityQuery,
  opts: { now?: () => Date; page?: number; pages?: number; lookups?: number } = {},
): Promise<ReconcileParityReading> {
  const { now = () => new Date(), page: pageSize = PARITY_RECEIPT_PAGE, pages = PARITY_RECEIPT_PAGES, lookups = PARITY_KIND_LOOKUPS } = opts;
  const asOf = instant.parse(now().toISOString());
  const since = instant.parse(query.since);
  const until = query.until === undefined ? null : instant.parse(query.until);
  const { scopes, servingVersionId, serving, contractsTo, entitlementsOf } = await readInstalls(admin, actor, vertical);
  const progress = reconcileProgressOf(vertical, servingVersionId, scopes, serving, contractsTo, entitlementsOf, asOf);
  const installs = new Map<string, Scope>(scopes.filter((s) => s.vertical === vertical && s.status === 'active' && isPrimaryScope(s)).map((s) => [s.id, s]));

  // Keep the latest receipt (first met, newest first) and all paths seen for each install and version.
  // The wake can write its receipt after the reserve did, so the latest path alone can hide a race.
  // Read per tenant (`auditLog`'s `tenantId`, served by its own index) while that is a bounded number
  // of calls, since a receipt's row names its tenant and scope but not its vertical: a read over the
  // whole log spends the budget on every other vertical's receipts in the same window. Past that, the
  // whole log (`undefined`), so a widely installed vertical's reading is still at most a few calls.
  // The row budget is one total either way.
  const receiptsByVersion = new Map<string, Map<string, ReceiptPaths>>();
  const installing = [...new Set([...installs.values()].map((s) => s.tenantId))].sort();
  const sources: (TenantId | undefined)[] = installing.length <= pages ? installing : [undefined];
  let budget = pageSize * pages;
  let read = 0;
  let truncated = false;
  const page = (tenantId: TenantId | undefined, limit: number, cursor: string | undefined): Promise<AdminLogEntry[]> =>
    admin.auditLog(actor, {
      ...(tenantId !== undefined ? { tenantId } : {}),
      action: 'markScopeProvisioned',
      since,
      ...(until !== null ? { until } : {}),
      order: 'desc',
      limit,
      ...(cursor !== undefined ? { cursor } : {}),
    });
  for (const tenantId of sources) {
    let cursor: string | undefined;
    for (;;) {
      if (budget === 0) {
        // Spent: one row more says whether this source has a receipt left out; a later tenant is probed the same way.
        truncated = (await page(tenantId, 1, cursor)).length > 0;
        break;
      }
      const limit = Math.min(pageSize, budget);
      const entries = await page(tenantId, limit, cursor);
      read += entries.length;
      budget -= entries.length;
      for (const e of entries) {
        const versionId = (e.after as { versionId?: unknown } | null)?.versionId;
        if (e.scopeId === null || !installs.has(e.scopeId) || typeof versionId !== 'string') continue;
        const byScope = receiptsByVersion.get(versionId) ?? new Map<string, ReceiptPaths>();
        const path = pathOf(e.actor);
        let paths = byScope.get(e.scopeId);
        if (paths) paths.observed.add(path);
        else byScope.set(e.scopeId, (paths = { latest: path, observed: new Set([path]), tenantId: e.tenantId ?? installs.get(e.scopeId)!.tenantId, pass: [] }));
        if (path === 'pass') paths.pass.push(e.id);
        receiptsByVersion.set(versionId, byScope);
      }
      if (entries.length < limit) break;
      cursor = entries.at(-1)!.id;
    }
    if (truncated) break;
  }

  // #3540: each pass receipt's kind, from the one row before it on its install (the previous receipt or
  // a switch's), read newest first strictly before the receipt's own id. Bounded by `lookups`, which a
  // reading of one version (`version`) spends on that version alone: the walk meets versions in no order.
  const switchOrReceipt = ['markScopeProvisioned', ...SWITCH_ACTIONS] as AdminLogEntry['action'][];
  let lookupsLeft = Math.max(0, lookups);
  const kindsByVersion = new Map<string, Record<PassReceiptKind, number>>();
  for (const [versionId, byScope] of receiptsByVersion) {
    if (query.version !== undefined && versionId !== query.version) continue;
    for (const [scope, paths] of byScope) {
      if (paths.pass.length === 0) continue;
      const seen = new Set<PassReceiptKind>();
      for (const id of paths.pass) {
        if (lookupsLeft === 0) {
          seen.add('unjudged');
          continue;
        }
        lookupsLeft -= 1;
        const [prior] = await admin.auditLog(actor, {
          tenantId: paths.tenantId,
          scopeId: scope as Scope['id'],
          action: switchOrReceipt,
          order: 'desc',
          cursor: id,
          limit: 1,
        });
        seen.add(passReceiptKindOf(prior, versionId));
      }
      const kinds = kindsByVersion.get(versionId) ?? { first: 0, followUp: 0, behind: 0, unjudged: 0 };
      kinds[KIND_ORDER.find((k) => seen.has(k))!] += 1;
      kindsByVersion.set(versionId, kinds);
    }
  }

  const zero = () => ({ onWake: 0, pass: 0, other: 0 });
  const rows = new Map<string, ReconcileParityReading['versions'][number] & { observedReceiptPaths: ReturnType<typeof zero> }>();
  const rowOf = (versionId: string) => {
    let r = rows.get(versionId);
    if (!r) {
      r = {
        versionId, installs: 0, settled: 0, pending: { total: 0, receipt: 0, followUp: 0 },
        receipts: zero(), observedReceiptPaths: zero(), settledBy: { ...zero(), before: 0 },
        passReceiptKinds: kindsByVersion.get(versionId) ?? { first: 0, followUp: 0, behind: 0, unjudged: 0 },
      };
      rows.set(versionId, r);
    }
    return r;
  };
  for (const s of installs.values()) {
    const running = runningVersionOf(s, serving);
    if (running === null) continue;
    const r = rowOf(running);
    r.installs += 1;
    const behind = provisionReconcileTarget(
      s,
      serving,
      contractsTo && (contractsTo.get(s.id) ?? []),
      entitlementsOf && (entitlementsOf.get(s.tenantId) ?? []),
    );
    if (behind === null) {
      r.settled += 1;
      r.settledBy[receiptsByVersion.get(running)?.get(s.id)?.latest ?? 'before'] += 1;
    } else {
      r.pending.total += 1;
      r.pending[behind.receiptBehind ? 'receipt' : 'followUp'] += 1;
    }
  }
  for (const [versionId, byScope] of receiptsByVersion) {
    const r = rowOf(versionId);
    for (const receipt of byScope.values()) {
      r.receipts[receipt.latest] += 1;
      for (const path of receipt.observed) r.observedReceiptPaths[path] += 1;
    }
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
