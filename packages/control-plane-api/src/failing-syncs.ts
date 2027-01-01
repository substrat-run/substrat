import {
  FAILING_SYNC_AFTER_HOURS,
  failingSync,
  type Connection,
  type FailingSync,
  type FailingSyncReport,
  type PlatformActorId,
  type ScopeId,
  type SweepRunEntry,
  type TenantId,
} from '@substrat-run/contracts';
import { CONNECTOR_SWEEP_STREAK_MAX, SWEEP_RUN_RETENTION_DAYS, type HostAdmin } from '@substrat-run/kernel';

/**
 * Which syncs keep failing, derived from the sweep record (#1232) and nothing else it would have to
 * keep: the next success removes the entry by itself.
 *
 * Not reported: a connection that is revoked, one whose newest run was skipped (paused, held at the
 * allowance, or with nothing to poll), an app that is archived, and a schedule switched off or no
 * longer being looked at.
 *
 * At most `CONNECTOR_SWEEP_STREAK_MAX` connections are judged, the oldest by id; with more, the answer
 * says `truncated`.
 */
export type FailingSyncAdmin = Pick<
  HostAdmin,
  'listSweepRuns' | 'listConnectorSweepStreaks' | 'listConnections' | 'listScopes' | 'listSystemSwitches'
>;

const PAGE = 500;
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

export async function readFailingSyncs(
  admin: FailingSyncAdmin,
  actor: PlatformActorId,
  options: {
    tenantId?: TenantId;
    /** Only this kind, reading nothing for the other. */
    kind?: FailingSync['kind'];
    now?: number;
    /** The connections to judge, where the caller has already listed them (of `tenantId`, when named). */
    connections?: Connection[];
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
    options.kind === 'schedule'
      ? []
      : (options.connections ?? (await admin.listConnections(actor, options.tenantId ? { tenantId: options.tenantId } : {})));
  const live = listed.filter((c) => c.revokedAt === null).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (live.length > CONNECTOR_SWEEP_STREAK_MAX) truncated = true;
  const connections = new Map(live.slice(0, CONNECTOR_SWEEP_STREAK_MAX).map((c) => [c.id as string, c]));
  // Every connection in one read: the runs of failures since each one's newest success.
  const streaks = connections.size
    ? await admin.listConnectorSweepStreaks(actor, {
        connections: [...connections.values()].map((c) => ({ id: c.id, tenantId: c.tenantId })),
        succeededSince: overdueBefore,
      })
    : [];
  for (const run of streaks) {
    const c = connections.get(run.unit)!;
    if (run.since > overdueBefore) continue;
    const served = (await scopesOf(c.tenantId)).filter((s) =>
      c.ownerScopeId ? s.id === c.ownerScopeId : s.vertical === c.vertical,
    );
    if (served.length > 0 && served.every((s) => gone(s.status))) continue;
    entries.push(failingSync.parse({
      kind: 'connector',
      unit: run.unit,
      tenantId: c.tenantId,
      vertical: c.vertical,
      scopeId: c.ownerScopeId ?? null,
      connectionId: c.id,
      provider: c.provider,
      operation: `sweep.connector:${c.provider}`,
      since: run.since,
      attempts: run.failures,
      lastAttemptAt: run.lastAttemptAt,
      lastSuccessAt: run.lastSuccessAt,
      reason: run.reason ?? 'the sweep did not finish',
    }));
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
