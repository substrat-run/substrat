/**
 * K-69 (no scheduled walk over tenants), step 4.2 (rfc/tenant-scale.md §7.4, §8.8, §12; #3376): the
 * connector sweep driven by each connection's own alarm (`ConnectionSweepDO`,
 * `defineConnectionSweepDO` in adapter-cloudflare), and the `*\/15` pass only checking that nothing
 * was left.
 *
 * One switch, `CONNECTOR_SWEEP_OWNER`: `connection` hands every connection's sweep to its own object;
 * `connection:<id>` selects one. Unset (the default) or `pass` keeps the phase, run last (#3324).
 * Unsetting it returns the sweep to the pass. Each object clears on its next wake without sweeping.
 *
 * With the switch on, a connection's object runs the pass's own `runConnectorSweep` for that one
 * connection, so its attempt rows, crash back-off, per-connection budget, landings and the operator's
 * pause (`CONNECTOR_SWEEP_PAUSED`) are unchanged. What changes:
 * - one connection's sweep is its own invocation, so a slow or failing one holds no other behind it;
 * - a connection is swept at its provider's interval (`sweepEveryMinutes`, else 15 minutes) from its
 *   own last sweep, and waited out by its own back-off without waking the pass;
 * - the pass calls each live connection's object once (`ensure`), which arms the alarm if nothing is
 *   armed and never runs the sweep itself. What it found is the `connector-wake-check` log line of
 *   every checked pass: `held` (armed, on time), `started` (nothing was armed: the check armed it),
 *   `overdue` (armed for more than an hour ago: armed for now), `fallback` (the object could not be
 *   reached: the pass swept that connection itself, as before).
 *
 * The pass's walk over connections stays in this phase: replacing it with the safety net's query
 * over a due index is the follow-up, once `started` has been watched at zero.
 *
 * The evidence for that is kept where Workers Logs' week cannot lose it (#3376): where the tenant
 * due index is bound and the switch selects anything, each selected connection's sweep outcome is a
 * receipt in the index's evidence, under the path that ran it (`connector-alarm`, `connector-pass`),
 * and each checked pass's `connector-wake-check` tally is one record (`connector-wake`). All three
 * are read by staff at `GET /tenant-due/evidence`, 90 days back. A `connector-pass` receipt for a
 * selected connection is the pass's fallback. Unset, nothing is recorded.
 *
 * The walk's replacement (#3376), behind a second switch, `CONNECTOR_SWEEP_CHECK`, meaningful only while
 * the first selects connections and the tenant due index is bound. Set, each connection's object notes
 * in the index when its alarm is next due, a connection a tenant just stored is armed at once
 * (`onConnectionUpserted`), and every pass first reads the index's overdue connections and `ensure`s
 * those (`connector-index`, recorded beside the receipts above):
 * - `compare`: the walk still runs on every pass, after the index read, so what it still finds
 *   `started` or `overdue` is what the index did not cover;
 * - `index`: the walk runs only on the pass in the first quarter of each hour, as the fallback.
 * Unset (`walk`), nothing notes, arms at a write or reads the index, and the pass walks as above.
 *
 * A connection's object bounds how long and how often its sweep runs in a UTC day
 * (`connection-sweep-do.ts`). At a limit the object records it (`recordConnectionSweepLimit`): a
 * `connector-limit` row saying when it starts again, which staff read at `GET /sweep-runs`, and a note
 * on the connection that the pass reads before it takes over an object it could not reach. The pass
 * that owns every sweep reads neither. A person's own connection test and a scope's sync call do not
 * go through the object, and are not bounded by it.
 *
 * The connections' objects are bounded together too: the guaranteed time times the connections they
 * sweep, plus one common part, the same in every environment (`CONNECTION_SWEEP_DAILY_LIMITS`). Staff
 * read at `GET /sweep-runs` which connections used the common part (`recordConnectionSweepDraw`, a
 * `connector-limit` row, which alerts nobody), and are told in the failure digest when an environment
 * sweeps more connections than the bound was sized for (`noticeConnectionSweepCount`, an ops
 * failure). Neither refuses a connection.
 */
import { connectionId, tenantId as tenantIdSchema, type Connection, type ConnectionId, type PlatformActorId } from '@substrat-run/contracts';
import { runConnectorSweep, type ConnectorSweepOptions, type ConnectorSweepReport, type ScopeHost, type SweepRunInput } from '@substrat-run/kernel';
import {
  connectionSweepName,
  type ConnectionSweepCheck,
  type ConnectionSweepDo,
  type ConnectionSweepLimit,
  type ConnectionSweepRef,
  type ConnectionSweepRun,
  type TenantDueEvidenceEntry,
  type TenantDueIndexDo,
} from '@substrat-run/adapter-cloudflare';
import { firstPassOfHour } from './scheduled-pass.js';

/**
 * What connection sweeps may use in a UTC day, all in this one place. `runs` and the active times are
 * one connection's own; a connector that declares long passes (`sweepLongPass`) reads for minutes a
 * run by design, and has its own. All connections together use at most `guaranteedMs` each plus
 * `commonMs`: the daily bound was sized for `sizedForConnections` connections in all, both
 * environments together, so one environment passing `noticeAboveConnections` is worth staff's notice.
 */
export const CONNECTION_SWEEP_DAILY_LIMITS = {
  runs: 200,
  activeMs: 80 * 60_000,
  longPassActiveMs: 160 * 60_000,
  guaranteedMs: 20 * 60_000,
  commonMs: 320 * 60_000,
  sizedForConnections: 70,
  noticeAboveConnections: 60,
} as const;

/** Who sweeps: the pass, every connection's object, or one pilot connection's object. */
export type ConnectorSweepOwner = 'pass' | 'connection' | { connectionId: ConnectionId };

/**
 * `CONNECTOR_SWEEP_OWNER` → who sweeps. An alarm needs the objects' namespace. An invalid setting
 * leaves the sweep with the pass.
 */
export function connectorSweepOwnerOf(raw: string | undefined, bound: boolean): ConnectorSweepOwner {
  const word = (raw ?? '').trim();
  if (word === '' || word === 'pass') return 'pass';
  if (word === 'connection') return bound ? 'connection' : 'pass';
  if (word.startsWith('connection:')) {
    const selected = connectionId.safeParse(word.slice('connection:'.length));
    if (selected.success) return bound ? { connectionId: selected.data } : 'pass';
  }
  console.warn('CONNECTOR_SWEEP_OWNER: expected pass, connection or connection:<id>; the pass sweeps');
  return 'pass';
}

export function ownsConnectionSweep(owner: ConnectorSweepOwner, id: string): boolean {
  return owner === 'connection' || (typeof owner === 'object' && owner.connectionId === id);
}

/** How the pass finds the connections whose alarm needs it (`CONNECTOR_SWEEP_CHECK`). */
export type ConnectorSweepCheckMode = 'walk' | 'compare' | 'index';

/** `CONNECTOR_SWEEP_CHECK` → how the pass checks. An invalid setting walks, as unset does. */
export function connectorSweepCheckOf(raw: string | undefined): ConnectorSweepCheckMode {
  const word = (raw ?? '').trim();
  if (word === '' || word === 'walk') return 'walk';
  if (word === 'compare' || word === 'index') return word;
  console.warn('CONNECTOR_SWEEP_CHECK: expected walk, compare or index; the pass walks');
  return 'walk';
}

/**
 * Whether this pass walks every connection. Under `index` only the pass scheduled in the first quarter
 * of an hour does, and any pass whose read of the index failed, since the walk is then its only check;
 * a pass whose time is unknown walks.
 */
export function walksConnectionsThisPass(
  mode: ConnectorSweepCheckMode,
  scheduledTime: number | undefined,
  indexRead?: Pick<ConnectorIndexCheck, 'readFailed'>,
): boolean {
  return mode !== 'index' || Boolean(indexRead?.readFailed) || firstPassOfHour(scheduledTime);
}

/** What the pass's check found across one pass: the `connector-wake-check` log line. */
export interface ConnectorWakeCheck {
  held: number;
  started: number;
  overdue: number;
  fallback: number;
}

/**
 * Where the receipts are kept in the tenant due index's evidence. The sources are apart from the
 * coverage reading's sites and the copy probe's, and no count key is a coverage verdict, so the
 * evidence read's `reserve` sum never includes them.
 */
export const CONNECTOR_RECEIPT_SOURCE = { alarm: 'connector-alarm', pass: 'connector-pass' } as const;
export const CONNECTOR_WAKE_SOURCE = 'connector-wake';
export type ConnectorSweepPath = keyof typeof CONNECTOR_RECEIPT_SOURCE;

/**
 * One sweep outcome of a selected connection, as an evidence record: one count under the outcome, and
 * the connection's tenant named with it. Undefined for a connection the switch does not select (the
 * pass's own sweep, as before), for any other kind of row, and while the pass owns every sweep.
 */
export function connectorSweepReceiptOf(
  owner: ConnectorSweepOwner,
  run: Pick<SweepRunInput, 'kind' | 'connectionId' | 'outcome' | 'tenantId'>,
  path: ConnectorSweepPath,
  at: number,
): TenantDueEvidenceEntry | undefined {
  if (owner === 'pass' || run.kind !== 'connector' || !run.connectionId || !ownsConnectionSweep(owner, run.connectionId)) return undefined;
  return {
    at,
    source: CONNECTOR_RECEIPT_SOURCE[path],
    counts: { [run.outcome]: 1 },
    named: run.tenantId ? [{ tenantId: run.tenantId, verdict: run.outcome, dueAt: null, indexedAt: null }] : [],
  };
}

/** What the pass's read of the index found and did: the `connector-index-check` log line. */
export interface ConnectorIndexCheck {
  /** Connections the index called overdue, each `ensure`d. */
  selected: number;
  held: number;
  started: number;
  overdue: number;
  /** Objects that could not be reached: left to the walk. */
  failed: number;
  /** 1 when the index held more overdue connections than one pass reads. */
  truncated: number;
  /** 1 when the index could not be read: the walk is the pass's only check this time. */
  readFailed: number;
}

export const CONNECTOR_INDEX_SOURCE = 'connector-index';

/** The most pages of overdue connections one pass reads (100 a page). */
export const CONNECTOR_INDEX_PAGES = 5;

/** One pass's read of the index, as an evidence record. No key is a coverage verdict. */
export function connectorIndexEvidenceOf(check: ConnectorIndexCheck, at: number): TenantDueEvidenceEntry {
  return { at, source: CONNECTOR_INDEX_SOURCE, counts: { reads: 1, ...check } };
}

/** One checked pass's `connector-wake-check` tally, as an evidence record. */
export function connectorWakeEvidenceOf(check: ConnectorWakeCheck, at: number): TenantDueEvidenceEntry {
  return { at, source: CONNECTOR_WAKE_SOURCE, counts: { checks: 1, ...check } };
}

/** The address an object is handed: what it needs to read its connection back. */
export const connectionSweepRefOf = (c: Connection): ConnectionSweepRef => ({ id: c.id, tenantId: c.tenantId, vertical: c.vertical, provider: c.provider });

/** How many objects the check asks at once. */
const CHECK_CONCURRENCY = 8;

/** `ensure` each connection's object, a few at a time: what each answered, or `unreachable`. */
async function ensureEach<T>(
  ns: DurableObjectNamespace,
  items: readonly T[],
  refOf: (item: T) => ConnectionSweepRef,
  onFound: (item: T, found: ConnectionSweepCheck | 'unreachable', err?: unknown) => void,
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]!;
      const ref = refOf(item);
      try {
        const stub = ns.get(ns.idFromName(connectionSweepName(ref.id))) as unknown as ConnectionSweepDo;
        onFound(item, await stub.ensure(ref));
      } catch (err) {
        onFound(item, 'unreachable', err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CHECK_CONCURRENCY, items.length) }, worker));
}

/** The connection-state key holding until when a connection is at its daily limit. */
export const CONNECTION_SWEEP_LIMIT_KEY = 'platform:sweep-daily-limit';

/**
 * A connection's object reached a daily limit. The note comes first, since it is what holds the pass
 * off; the row is what staff read at `GET /sweep-runs`. Its kind is `connector-limit` and not
 * `connector`, since no sweep ran: a `connector` row is a sweep's outcome to everything that reads one.
 */
export async function recordConnectionSweepLimit(host: ScopeHost, ref: ConnectionSweepRef, limit: ConnectionSweepLimit): Promise<void> {
  const id = connectionId.parse(ref.id);
  const tenant = tenantIdSchema.parse(ref.tenantId);
  const until = new Date(limit.resumesAt).toISOString();
  await host.admin.putConnectorState(id, CONNECTION_SWEEP_LIMIT_KEY, { until }, { tenantId: tenant });
  await host.admin.recordSweepRun({
    kind: 'connector-limit',
    unit: ref.id,
    outcome: 'skipped',
    tenantId: tenant,
    vertical: ref.vertical,
    operation: `sweep.connector:${ref.provider}`,
    connectionId: ref.id,
    error:
      (limit.commonSpent ? 'stopped: the common part of the daily sweep time is used up' : 'stopped at its daily limit') +
      ` (${limit.runs} runs, ${Math.round(limit.activeMs / 60_000)} minutes active today); ` +
      `scheduled syncs start again at ${until}`,
  });
}

/** A connection went above its guaranteed time today: staff read which ones use the common part. */
export async function recordConnectionSweepDraw(host: ScopeHost, ref: ConnectionSweepRef, activeMs: number): Promise<void> {
  await host.admin.recordSweepRun({
    kind: 'connector-limit',
    unit: ref.id,
    outcome: 'skipped',
    tenantId: tenantIdSchema.parse(ref.tenantId),
    vertical: ref.vertical,
    operation: `sweep.connector:${ref.provider}`,
    connectionId: ref.id,
    error:
      `using the common part of the daily sweep time: ${Math.round(activeMs / 60_000)} minutes active today, ` +
      `${CONNECTION_SWEEP_DAILY_LIMITS.guaranteedMs / 60_000} guaranteed`,
  });
}

/**
 * Tell staff, at most once a day, that this environment's objects sweep more connections than the
 * daily bound was sized for. Never refuses one, and never throws.
 */
export async function noticeConnectionSweepCount(host: ScopeHost, actor: PlatformActorId, swept: number, now: number): Promise<void> {
  const { noticeAboveConnections, sizedForConnections } = CONNECTION_SWEEP_DAILY_LIMITS;
  if (swept <= noticeAboveConnections) return;
  const operation = 'connector.sweep-connections';
  try {
    const since = new Date(now - 24 * 60 * 60_000).toISOString();
    if ((await host.admin.listOpsFailures(actor, { operation, since, limit: 1 })).length > 0) return;
    await host.admin.recordOpsFailure({
      actor,
      operation,
      message:
        `this environment sweeps ${swept} connections on their own schedule, above ${noticeAboveConnections}; ` +
        `the daily bound on sweep time was sized for ${sizedForConnections} connections in all, both environments together`,
    });
  } catch (err) {
    console.error('connector wake check: the connection count notice could not be written', { swept, err });
  }
}

/**
 * Whether a connection's object noted a daily limit that is not over. A note that cannot be read
 * counts as one: the pass tries again in a quarter of an hour.
 */
export async function connectionSweepLimited(host: ScopeHost, c: Connection, now: number): Promise<boolean> {
  try {
    const note = (await host.admin.getConnectorState(c.id, CONNECTION_SWEEP_LIMIT_KEY, { tenantId: c.tenantId })) as { until?: string } | undefined;
    return Date.parse(note?.until ?? '') > now;
  } catch (err) {
    console.warn('connector wake check: the daily limit could not be read; the connection waits a pass', { connectionId: c.id, err });
    return true;
  }
}

/**
 * Make sure each selected live connection's object is armed. The pass sweeps live connections
 * outside the selection and ones whose object could not be reached, except one `limited` says is at
 * its daily limit.
 */
export async function checkConnectionSweeps(
  ns: DurableObjectNamespace,
  connections: readonly Connection[],
  owner: Exclude<ConnectorSweepOwner, 'pass'> = 'connection',
  limited?: (connection: Connection) => Promise<boolean>,
): Promise<{ check: ConnectorWakeCheck; sweepInPass: Connection[] }> {
  const check: ConnectorWakeCheck = { held: 0, started: 0, overdue: 0, fallback: 0 };
  const sweepInPass: Connection[] = [];
  const selected: Connection[] = [];
  const unreachable: Connection[] = [];
  for (const connection of connections) {
    if (connection.revokedAt !== null) continue;
    (ownsConnectionSweep(owner, connection.id) ? selected : sweepInPass).push(connection);
  }
  await ensureEach(ns, selected, connectionSweepRefOf, (c, found, err) => {
    if (found !== 'unreachable') {
      check[found] += 1;
      return;
    }
    console.warn('connector wake check: the connection object could not be reached', { connectionId: c.id, err });
    unreachable.push(c);
  });
  for (let i = 0; i < unreachable.length; i += CHECK_CONCURRENCY) {
    const batch = unreachable.slice(i, i + CHECK_CONCURRENCY);
    const held = await Promise.all(batch.map((c) => limited?.(c)));
    const free = batch.filter((_c, j) => !held[j]);
    check.fallback += free.length;
    sweepInPass.push(...free);
  }
  return { check, sweepInPass };
}

/**
 * The pass's read of the index (#3376): the connections whose alarm was noted due more than an hour
 * ago, at most {@link CONNECTOR_INDEX_PAGES} pages, each `ensure`d. Whatever the selection names is
 * asked, selected by the switch or not: an object the switch no longer selects clears itself, and its
 * row, on the alarm this arms. An object that cannot be reached is counted and left to the walk. A read
 * that fails is counted, never thrown, so the walk after it still runs.
 */
export async function checkOverdueConnectionSweeps(
  index: Pick<TenantDueIndexDo, 'overdueConnections'>,
  ns: DurableObjectNamespace,
  now: number,
): Promise<ConnectorIndexCheck> {
  const check: ConnectorIndexCheck = { selected: 0, held: 0, started: 0, overdue: 0, failed: 0, truncated: 0, readFailed: 0 };
  let after: string | undefined;
  for (let page = 0; page < CONNECTOR_INDEX_PAGES; page += 1) {
    let read: Awaited<ReturnType<typeof index.overdueConnections>>;
    try {
      read = await index.overdueConnections({ now, ...(after !== undefined ? { after } : {}) });
    } catch (err) {
      console.error('connector index check: the index could not be read; the walk checks', err);
      check.readFailed = 1;
      return check;
    }
    check.selected += read.connections.length;
    await ensureEach(ns, read.connections, (c) => ({ id: c.id, tenantId: c.tenantId, vertical: c.vertical, provider: c.provider }), (c, found, err) => {
      if (found !== 'unreachable') {
        check[found] += 1;
        return;
      }
      console.warn('connector index check: the connection object could not be reached; the walk checks it', { connectionId: c.id, err });
      check.failed += 1;
    });
    if (read.next === null) return check;
    after = read.next;
  }
  check.truncated = 1;
  return check;
}

export interface OwnConnectionSweepDeps {
  host: ScopeHost;
  actor: PlatformActorId;
  /** The pass's own connector sweep options (`connectorSweepOptionsFor` in worker.ts). */
  options: ConnectorSweepOptions;
  /** Every ledger write the sweep made, landed before the run ends (`pendingWrites().settle`). */
  settle(): Promise<void>;
  /**
   * #4315 (source-item-presign.md §5.8): abort the connection's expired open uploads, as the
   * connection, after its sweep. Absent, nothing is cleaned up here. A failure is logged and never
   * fails the sweep: each failed abort keeps its record for the next alarm.
   */
  cleanUpUploads?(connection: Connection): Promise<void>;
}

/**
 * One run of one connection's sweep, from its object's alarm: the pass's `runConnectorSweep` over
 * that one connection, read back from the directory so a revoke since the last run is seen. Its
 * reads are one access-log summary row, as the pass's are (K-73).
 */
export async function sweepOwnConnection(deps: OwnConnectionSweepDeps, ref: ConnectionSweepRef): Promise<ConnectionSweepRun> {
  const { host, actor } = deps;
  await host.admin.summarizeAccess?.(actor);
  try {
    const rows = await host.admin.listConnections(actor, {
      tenantId: tenantIdSchema.parse(ref.tenantId),
      vertical: ref.vertical,
      provider: ref.provider,
      includeRevoked: true,
    });
    const connection = rows.find((c) => c.id === ref.id);
    if (!connection || connection.revokedAt !== null) return { gone: true };
    let notBefore: number | undefined;
    let report: ConnectorSweepReport;
    try {
      report = await runConnectorSweep(host, {
        ...deps.options,
        connections: [connection],
        concurrency: 1,
        onNextAttempt: (_id, at) => {
          notBefore = at;
        },
      });
    } finally {
      // The outcome row must land before the run ends: one dropped reads to the next run as a crash.
      await deps.settle();
    }
    if (report.errors.length > 0 || report.connectionsPaused > 0 || report.connectionsBackingOff > 0) {
      console.log('connector-sweep', { connectionId: ref.id, ...report });
    }
    if (deps.cleanUpUploads) {
      try {
        await deps.cleanUpUploads(connection);
      } catch (err) {
        console.error('connection sweep: the expired uploads could not be cleaned up', err instanceof Error ? err.message : String(err));
      }
    }
    const everyMinutes = deps.options.sweepEveryMinutes?.[connection.provider];
    return {
      ...(notBefore !== undefined ? { notBefore } : {}),
      ...(everyMinutes ? { intervalMs: everyMinutes * 60_000 } : {}),
    };
  } finally {
    try {
      await host.admin.flushAccessSummary?.(actor);
    } catch (err) {
      console.error('connection sweep: the access summary could not be written', err instanceof Error ? err.message : String(err));
    }
  }
}
