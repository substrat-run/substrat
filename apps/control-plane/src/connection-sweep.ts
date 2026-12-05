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
 */
import { connectionId, tenantId as tenantIdSchema, type Connection, type ConnectionId, type PlatformActorId } from '@substrat-run/contracts';
import { runConnectorSweep, type ConnectorSweepOptions, type ConnectorSweepReport, type ScopeHost, type SweepRunInput } from '@substrat-run/kernel';
import {
  connectionSweepName,
  type ConnectionSweepCheck,
  type ConnectionSweepDo,
  type ConnectionSweepRef,
  type ConnectionSweepRun,
  type TenantDueEvidenceEntry,
} from '@substrat-run/adapter-cloudflare';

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

/** One checked pass's `connector-wake-check` tally, as an evidence record. */
export function connectorWakeEvidenceOf(check: ConnectorWakeCheck, at: number): TenantDueEvidenceEntry {
  return { at, source: CONNECTOR_WAKE_SOURCE, counts: { checks: 1, ...check } };
}

/** The address an object is handed: what it needs to read its connection back. */
export const connectionSweepRefOf = (c: Connection): ConnectionSweepRef => ({ id: c.id, tenantId: c.tenantId, vertical: c.vertical, provider: c.provider });

/** How many objects the check asks at once. */
const CHECK_CONCURRENCY = 8;

/**
 * Make sure each selected live connection's object is armed. The pass sweeps live connections
 * outside the selection and ones whose object could not be reached.
 */
export async function checkConnectionSweeps(
  ns: DurableObjectNamespace,
  connections: readonly Connection[],
  owner: Exclude<ConnectorSweepOwner, 'pass'> = 'connection',
): Promise<{ check: ConnectorWakeCheck; sweepInPass: Connection[] }> {
  const check: ConnectorWakeCheck = { held: 0, started: 0, overdue: 0, fallback: 0 };
  const sweepInPass: Connection[] = [];
  const selected: Connection[] = [];
  for (const connection of connections) {
    if (connection.revokedAt !== null) continue;
    (ownsConnectionSweep(owner, connection.id) ? selected : sweepInPass).push(connection);
  }
  let next = 0;
  const worker = async () => {
    while (next < selected.length) {
      const c = selected[next++]!;
      let found: ConnectionSweepCheck;
      try {
        const stub = ns.get(ns.idFromName(connectionSweepName(c.id))) as unknown as ConnectionSweepDo;
        found = await stub.ensure(connectionSweepRefOf(c));
      } catch (err) {
        console.warn('connector wake check: the connection object could not be reached; the pass sweeps it', { connectionId: c.id, err });
        check.fallback += 1;
        sweepInPass.push(c);
        continue;
      }
      check[found] += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(CHECK_CONCURRENCY, selected.length) }, worker));
  return { check, sweepInPass };
}

export interface OwnConnectionSweepDeps {
  host: ScopeHost;
  actor: PlatformActorId;
  /** The pass's own connector sweep options (`connectorSweepOptionsFor` in worker.ts). */
  options: ConnectorSweepOptions;
  /** Every ledger write the sweep made, landed before the run ends (`pendingWrites().settle`). */
  settle(): Promise<void>;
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
