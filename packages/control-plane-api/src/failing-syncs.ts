import {
  FAILING_SYNC_AFTER_HOURS,
  type ConnectionId,
  type FailingSync,
  type FailingSyncReport,
  type PlatformActorId,
  type ScopeId,
  type SweepRunEntry,
  type TenantId,
} from '@substrat-run/contracts';
import { SWEEP_RUN_RETENTION_DAYS, type HostAdmin } from '@substrat-run/kernel';

/**
 * Which syncs keep failing, derived from the sweep record (#1232) and nothing else it would have to
 * keep: the next success removes the entry by itself.
 *
 * Not reported: a connection that is revoked, one whose newest run was skipped (paused, held at the
 * allowance, or with nothing to poll), an app that is archived, and a schedule switched off or no
 * longer being looked at.
 */
export type FailingSyncAdmin = Pick<HostAdmin, 'listSweepRuns' | 'listConnections' | 'listScopes' | 'listSystemSwitches'>;

const PAGE = 500;
/** Pages read back for one sync's failures. Fourteen days of quarter-hourly attempts are under three. */
const UNIT_PAGES = 8;
/** Pages read back to find which schedules failed at all, across every tenant asked about. */
const DISCOVERY_PAGES = 20;

type Query = Parameters<HostAdmin['listSweepRuns']>[1];

/** Newest first, until the record ends or the page cap is reached. */
async function walk(admin: FailingSyncAdmin, actor: PlatformActorId, query: NonNullable<Query>, pages: number, limit = PAGE) {
  const rows: SweepRunEntry[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < pages; page++) {
    const batch = await admin.listSweepRuns(actor, { ...query, limit, ...(cursor ? { cursor } : {}) });
    rows.push(...batch);
    if (batch.length < limit) return { rows, truncated: false };
    cursor = batch[batch.length - 1]!.id;
  }
  return { rows, truncated: true };
}

const newerThan = (a: SweepRunEntry, b: SweepRunEntry) => a.at > b.at || (a.at === b.at && a.id > b.id);

/**
 * The connector rows of the last day, newest first, read for every connection together: which
 * succeeded, and each one's newest row. It stops once a page names no new connection, so what is
 * missing here is only read on its own, never taken as failing.
 */
async function recentSweeps(
  admin: FailingSyncAdmin,
  actor: PlatformActorId,
  connections: { id: string }[],
  window: { since: string; tenantId?: TenantId },
) {
  const succeeded = new Set<string>();
  const newest = new Map<string, SweepRunEntry>();
  let cursor: string | undefined;
  for (let page = 0; page < DISCOVERY_PAGES && succeeded.size < connections.length; page++) {
    const batch = await admin.listSweepRuns(actor, { kind: 'connector', ...window, limit: PAGE, ...(cursor ? { cursor } : {}) });
    const seen = newest.size + succeeded.size;
    for (const r of batch) {
      if (!newest.has(r.unit)) newest.set(r.unit, r);
      if (r.outcome === 'ok') succeeded.add(r.unit);
    }
    if (batch.length < PAGE || newest.size + succeeded.size === seen) break;
    cursor = batch[batch.length - 1]!.id;
  }
  return { succeeded, newest };
}

/**
 * The sweeps that failed since the last success, newest first: each `failed` row, and each sweep the pass
 * died in (#3324). That is an attempt row written for one (it carries the reason), or, among the attempt
 * rows an older control plane noted before every sweep, one no outcome followed before the next one.
 */
function failuresSince(ok: SweepRunEntry | undefined, outcomes: SweepRunEntry[], attempts: SweepRunEntry[]) {
  const after = (rows: SweepRunEntry[]) => rows.filter((r) => !ok || newerThan(r, ok));
  const inOrder = [...after(outcomes), ...after(attempts)].sort((a, b) => (newerThan(a, b) ? -1 : 1));
  return inOrder.filter((r, i) =>
    r.kind === 'connector-attempt' ? r.error !== null || i === 0 || inOrder[i - 1]!.kind === 'connector-attempt' : r.outcome === 'failed',
  );
}

export async function readFailingSyncs(
  admin: FailingSyncAdmin,
  actor: PlatformActorId,
  options: {
    tenantId?: TenantId;
    /** Only this kind, reading nothing for the other. */
    kind?: FailingSync['kind'];
    now?: number;
    /** How far the failed schedule runs of every tenant are read back. */
    discovery?: { pages: number; pageSize: number };
  } = {},
): Promise<FailingSyncReport> {
  const now = options.now ?? Date.now();
  const discovery = options.discovery ?? { pages: DISCOVERY_PAGES, pageSize: PAGE };
  const overdueBefore = new Date(now - FAILING_SYNC_AFTER_HOURS * 3_600_000).toISOString();
  const windowStart = new Date(now - SWEEP_RUN_RETENTION_DAYS * 86_400_000).toISOString();
  let truncated = false;
  const entries: FailingSync[] = [];

  const scopesByTenant = new Map<TenantId, ReturnType<FailingSyncAdmin['listScopes']>>();
  const scopesOf = (tenantId: TenantId) => {
    let read = scopesByTenant.get(tenantId);
    if (!read) scopesByTenant.set(tenantId, (read = admin.listScopes(actor, { tenantId })));
    return read;
  };
  const gone = (status: string) => status === 'archiving' || status === 'archived' || status === 'reaped';

  const listed =
    options.kind === 'schedule' ? [] : await admin.listConnections(actor, options.tenantId ? { tenantId: options.tenantId } : {});
  const connections = listed.filter((c) => c.revokedAt === null);
  const recent = await recentSweeps(admin, actor, connections, {
    since: overdueBefore,
    ...(options.tenantId ? { tenantId: options.tenantId } : {}),
  });
  // Read one by one only from here: a connection that succeeded within the day cannot be listed.
  for (const c of connections) {
    if (recent.succeeded.has(c.id)) continue;
    const unit = c.id;
    const of = { kind: 'connector', unit, tenantId: c.tenantId } as const;
    const newest = recent.newest.get(unit) ?? (await admin.listSweepRuns(actor, { ...of, limit: 1 }))[0];
    // An attempt row is written with no tenant.
    const attempted = { kind: 'connector-attempt', unit } as const;
    if (newest && newest.outcome !== 'ok' && newest.outcome !== 'failed') {
      const [last] = await admin.listSweepRuns(actor, { ...attempted, limit: 1 });
      // Nothing has been started since the skip: it is not being attempted.
      if (!last || !newerThan(last, newest)) continue;
    }
    const [ok] = await admin.listSweepRuns(actor, { ...of, outcome: 'ok', limit: 1 });
    const from = ok ? { since: ok.at } : {};
    const outcomes = await walk(admin, actor, { ...of, ...from }, UNIT_PAGES);
    const attempts = await walk(admin, actor, { ...attempted, ...from }, UNIT_PAGES);
    const failures = failuresSince(ok, outcomes.rows, attempts.rows);
    const first = failures[failures.length - 1];
    if (!first || first.at > overdueBefore) continue;
    const served = (await scopesOf(c.tenantId)).filter((s) =>
      c.ownerScopeId ? s.id === c.ownerScopeId : s.vertical === c.vertical,
    );
    if (served.length > 0 && served.every((s) => gone(s.status))) continue;
    truncated ||= outcomes.truncated || attempts.truncated;
    entries.push({
      kind: 'connector',
      unit,
      tenantId: c.tenantId,
      vertical: c.vertical,
      scopeId: c.ownerScopeId ?? null,
      connectionId: c.id as ConnectionId,
      provider: c.provider,
      operation: `sweep.connector:${c.provider}`,
      since: first.at,
      attempts: failures.length,
      lastAttemptAt: failures[0]!.at,
      lastSuccessAt: ok?.at ?? null,
      reason: failures.find((r) => r.outcome === 'failed')?.error ?? 'the sweep did not finish',
    });
  }

  const scheduled =
    options.kind === 'connector'
      ? { rows: [], truncated: false }
      : await walk(
          admin,
          actor,
          { kind: 'schedule', outcome: 'failed', since: windowStart, ...(options.tenantId ? { tenantId: options.tenantId } : {}) },
          discovery.pages,
          discovery.pageSize,
        );
  truncated ||= scheduled.truncated;
  const byUnit = new Map<string, SweepRunEntry[]>();
  for (const r of scheduled.rows) byUnit.set(r.unit, [...(byUnit.get(r.unit) ?? []), r]);
  for (const [unit, rows] of byUnit) {
    const latest = rows[0]!;
    if (!latest.tenantId || !latest.scopeId) continue;
    const of = { kind: 'schedule', unit, tenantId: latest.tenantId } as const;
    const [ok] = await admin.listSweepRuns(actor, { ...of, outcome: 'ok', limit: 1 });
    const after = (read: SweepRunEntry[]) => (ok ? read.filter((r) => newerThan(r, ok)) : read);
    let failures = after(rows);
    let first = failures[failures.length - 1];
    // A cut discovery holds only the newest failures of all schedules together, so its oldest row
    // says nothing about when this one began: ask for this one's own.
    if (scheduled.truncated) {
      const own = { ...of, outcome: 'failed', since: ok?.at ?? windowStart } as const;
      const newestOwn = await admin.listSweepRuns(actor, { ...own, limit: discovery.pageSize });
      failures = after(newestOwn);
      first = after(await admin.listSweepRuns(actor, { ...own, order: 'asc', limit: 1 }))[0] ?? failures[failures.length - 1];
    }
    if (!first || first.at > overdueBefore) continue;
    // A skip is written on every pass that finds the schedule not due, so a day of silence means
    // nothing runs it any more: a version dropped it, or the pass no longer reaches its scope.
    const [newest] = await admin.listSweepRuns(actor, { ...of, limit: 1 });
    if (!newest || newest.at < overdueBefore) continue;
    const scope = (await scopesOf(latest.tenantId)).find((s) => s.id === latest.scopeId);
    if (!scope || gone(scope.status)) continue;
    // The switch record names a module, a run only its operation: a scope with something switched
    // off and no attempt since is not being attempted.
    const off = await admin.listSystemSwitches(actor, { tenantId: latest.tenantId, scopeId: latest.scopeId, position: 'off' });
    if (off.some((s) => s.at >= failures[0]!.at)) continue;
    entries.push({
      kind: 'schedule',
      unit,
      tenantId: latest.tenantId,
      vertical: latest.vertical,
      scopeId: latest.scopeId as ScopeId,
      connectionId: null,
      provider: null,
      operation: latest.operation,
      since: first.at,
      attempts: failures.length,
      lastAttemptAt: failures[0]!.at,
      lastSuccessAt: ok?.at ?? null,
      reason: failures[0]!.error,
    });
  }

  entries.sort((a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : a.unit.localeCompare(b.unit)));
  return { entries, truncated };
}
