import { R2_ANALYTICS_DAYS, SOURCE_CREDENTIAL_GENERATION_KEY, connectionPersonWaitLine, connectionPersonWaitOf, connectorPersonWait, drainedEvent, errorCodeOf, schedulePulseDue, instant, scopeId as scopeIdSchema, scopeStatus, substratError } from '@substrat-run/contracts';
import { sweepDirectoryLake, type DirectoryLakeSweepOptions, type DirectoryLakeSweepReport } from './directory-lake.js';
import type {
  ConnectorPersonWait,
  AccessLogEntry,
  Connection,
  ConnectionId,
  ErrorCode,
  MigrationProgress,
  MigrationStraggler,
  PlatformActorId,
  Scope,
  StaleScopeFindingKind,
  ScopeId,
  ScopeStatus,
  TenantId,
  DrainedEvent,
  LakeSealedPayload,
  VerticalResolution,
} from '@substrat-run/contracts';
import type {
  EdgeHealth,
  EdgeHealthReport,
  ExportReadInput,
  ExportedBatch,
  ImportBatch,
  ImportResult,
  ImportState,
  ManifestImports,
  WantedEvent,
} from '@substrat-run/contracts';
import type { ConnectionOfTenant, ExecutorDrainReport, HostAdmin, OpsFailureInput, ReconcileOutcome, ScopeFilter, ScopeHost, InvokeOptions, SweepRunInput } from './scope-host.js';
import { SHIPPED_ACCESS_IDS_MAX } from './scope-host.js';
import { withheldOpsFailure, withheldStaffFailure } from './ops-failure-reference.js';
import { ulid } from './ulid.js';
import { closeSweepMarker, openSweepMarker, readSweepMarker, setSweepFailing, settleCrashes, type SweepCloseNote, type SweepFailing, type SweepMarker, type SweepMarkerRead } from './connector-sweep-marker.js';
import {
  OWNED_REAP_HORIZON_MS,
  isRetentionReapDue,
  isSnapshotReapDue,
  isTenantReapDue,
  reapTenantThroughScopes,
  retentionReapDueAt,
  snapshotReapDueAt,
  tenantReapDueAt,
  type OwnedReap,
  type OwnedReapsOptions,
} from './owned-reaps.js';
import type { FindingPruneReport } from './findings.js';
import { STORAGE_GAUGE_PRUNE_BATCH, STORED_SCOPE_STATUSES, holdsStore, ScopeVisitFailed, scopeVisitFailureOf, type ScopeStorageReadingInput, type ScopeVisitFailure } from './storage-gauge.js';
import { BILLING_ROLLUP_RETENTION_MONTHS, billingRollupHorizon, utcDayOf } from './billing-retention.js';
import { METER_DAYS_PRUNE_BATCH, METER_SNAPSHOT_TIMEOUT_MS } from './meter-days.js';
import { STALE_SCOPES_TIMEOUT_MS, assertIdleDays, type StaleScopeThresholds } from './stale-scopes.js';
import {
  REQUEST_ROLLUP_DAYS_PER_PASS,
  REQUEST_ROLLUP_LOOKBACK_DAYS,
  REQUEST_ROLLUP_MAX_LOOKBACK_DAYS,
  REQUEST_ROLLUP_PRUNE_BATCH,
  REQUEST_ROLLUP_READ_TIMEOUT_MS,
  REQUEST_ROLLUP_RETRY_MS,
  REQUEST_ROLLUP_SETTLE_MS,
  isRequestRollupSaturated,
  requestRollupDueDays,
  type RequestDayCount,
} from './request-rollup.js';
import {
  COST_ROLLUP_DAYS_PER_PASS,
  COST_ROLLUP_LOOKBACK_DAYS,
  COST_ROLLUP_MAX_LOOKBACK_DAYS,
  COST_ROLLUP_PRUNE_BATCH,
  COST_ROLLUP_READ_TIMEOUT_MS,
  COST_ROLLUP_RETRY_MS,
  COST_ROLLUP_SETTLE_MS,
  SCOPE_OBJECT_RETRY_MS,
  SCOPE_OBJECTS_PER_PASS,
  type ScopeObjectTarget,
} from './cost-rollup.js';
import type { CloudflareUsageDay } from '@substrat-run/contracts';
import { backoffAt, fetchLikeOf, type FetchLike } from './connector-transport.js';
import { budgetedFetch, budgetSpentIn, CONNECTOR_SWEEP_MAX_BYTES, CONNECTOR_SWEEP_MAX_MS } from './sweep-budget.js';
import type { StoredMailMode } from './email-intent.js';
import { assertRowLimit, TELEMETRY_PRUNE_BATCH, type TelemetryPruneReport } from './retention.js';
import { MIGRATION_FLAG_THRESHOLD, migrationFleet, migrationProgress, scopeMigrationState } from './migration-progress.js';
import { UNDRAINED_SCAN_FACTOR, UNDRAINED_SKIPPED_IDS, type UndrainedSkipped } from './outbox-event.js';
import { OUTBOX_PRUNE_BATCH, OUTBOX_RETENTION_DAYS, outboxPruneDue } from './outbox-prune.js';
import { contractsToInstalls, resolveVerticalInstanceFrom, type PeerTenant } from './peer.js';
import type { ScheduleSweepReport } from './schedule-state.js';
import { INERT_SCOPE_REASON, isPrimaryScope, servingPointersFor } from './scope-identity.js';
import { entitlementsOfTenants, provisionReconcileTarget } from './provision-reconcile.js';
import { mapBounded, message } from './map-bounded.js';
import { backgroundPauseReader } from './background-pause.js';
import { runningImportsOf } from './export-break.js';
import { ORPHAN_SWEEP_DRY_RUN_WINDOW_MS, type OrphanSweepReport } from './attachment-sweep.js';
import { LandingPass, binderOf, type ConnectionLandingOptionsInput } from './connection-landings.js';
import { SecretBoxUnconfiguredError } from './secret-box.js';

/** What an entry of `PlatformSweepReport.errors` says beside its text. */
type FailureFacts = Pick<PlatformSweepReport['errors'][number], 'status' | 'code' | 'own'>;

/** What a thrown failure says of itself beside its text. */
function factsOf(err: unknown): FailureFacts {
  const status = (err as { status?: unknown } | null | undefined)?.status;
  // A code that is not the platform's is said to be there, and not repeated.
  const code = errorCodeOf(err) ?? (typeof (err as { code?: unknown } | null | undefined)?.code === 'string' ? 'unknown' : undefined);
  return {
    ...(typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {}),
    ...(code ? { code } : {}),
  };
}

/** A failed unit's reason: its text, and its status and code beside it. */
const thrown = (err: unknown) => ({ error: message(err), ...factsOf(err) });

// #2314: the one record of deleted keys when the admin log could not take it.
declare const console: { error(message: string): void };

// setTimeout/clearTimeout are web-standard (Node, Workers, browsers) but the
// kernel pulls in no platform lib typings; declared locally, returning an opaque
// handle, the same move `api.ts` makes for `AbortSignal`.
declare const setTimeout: (cb: () => void, ms: number) => unknown;
declare const clearTimeout: (handle: unknown) => void;

/**
 * A connector's reconcile sweep — the unit `runPlatformSweep` calls per live
 * connection of a given provider (`sweepScriveReconciliations` is one).
 *
 * INJECTED, never imported: the driver — and the deployment that runs it —
 * depends on no specific connector. A connector contributes `{ [provider]: its
 * sweeper }` to the registry, and a provider with no entry is simply skipped.
 */
export interface ConnectorSweeper {
  /**
   * `of`: the connection's tenant, off the row the pass read (K-68), for the sweeper's own calls on it.
   * `inactiveScopes` (#4141): scopes of that tenant that are not active, so nothing can land there. A
   * sweeper reads nothing from its provider for them and reports nothing about them; what it holds for
   * them stays, and is swept again once the scope is active.
   */
  (
    host: ScopeHost,
    connectionId: ConnectionId,
    opts: { fetch: FetchLike; of?: ConnectionOfTenant; inactiveScopes?: ReadonlySet<string> },
  ): Promise<unknown>;
}

/**
 * The part of a BINDING sweeper's answer the pass reads (#2316) — what the poll connectors' own
 * results (`FortnoxSweepResult`, `PlanimaSweepResult`, `Microsoft365SweepResult`) carry: how many
 * bindings it found, and which scopes failed.
 *
 * Read only for a provider that binds (one with a binder in `connectionLandings`): a dispatch
 * connector's answer can have the same two names and mean something else — Scrive's `found` counts
 * outstanding dispatches, and none outstanding is not "nothing polls this connection". Any other
 * sweeper is recorded `ok` once it resolves, as every sweeper was before.
 */
export interface ConnectorSweepAnswer {
  found: number;
  /**
   * `error` is staff's (it may carry the provider's answer); `said`, when the connector gives one, is
   * what the connection's tenant may read about why, built from the connector's own words (#3103).
   *
   * `whole` says the whole binding failed: nothing of it was landed. Only a sweep whose every binding
   * says so (or is unsupported) is waited out; an entry that does not say it never slows a connection,
   * since one failure may stand for one record of a binding whose others landed. It is the sweeper's
   * word as far as it saw: what committed through the pass's own door ({@link countedDoor}) overrides it.
   *
   * `waitsForPerson` says the binding can only go on once a person has done something at the provider.
   */
  failed: readonly { scopeId: string; error: string; said?: string; whole?: true; waitsForPerson?: ConnectorPersonWait }[];
  unsupported?: readonly { scopeId: string; reason: string }[];
  /**
   * What a reader of an `ok` row should know although everything worked, in the connector's own words,
   * since the connection's tenant reads it: a standing condition at the provider, say. Written as that
   * row's detail; a sweep that did not end `ok` leaves it out.
   */
  notes?: readonly { scopeId: string; said: string }[];
  /**
   * How often the connection asks to be swept, as the app's own connector declares it: the shortest over
   * its bindings. Absent where one of them declares none, or has more to read now.
   */
  sweepEveryMinutes?: number;
}

/**
 * The host one sweep is handed: the same host, telling `committed` of each invoke that succeeds through
 * a connector's scope. Counted here, where every in-process sweep lands, so a connection that lands
 * something is never waited out, whatever its sweeper answers or throws. A read through the door counts
 * too: it errs towards sweeping.
 */
function countedDoor(host: ScopeHost, committed: () => void): ScopeHost {
  const getConnectorScope: ScopeHost['getConnectorScope'] = async (...at) => {
    const scope = await host.getConnectorScope(...at);
    const invoke = async <O, I>(operation: string, input?: I, options?: InvokeOptions): Promise<O> => {
      const answer = await scope.invoke<O, I>(operation, input, options);
      committed();
      return answer;
    };
    return { ...scope, invoke };
  };
  return new Proxy(host, {
    get(target, property) {
      if (property === 'getConnectorScope') return getConnectorScope;
      const value: unknown = Reflect.get(target, property, target);
      // Bound to the host itself, whose private fields a proxy does not carry.
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const waitsForPersonOf = (value: unknown): { waitsForPerson?: ConnectorPersonWait } => {
  const waitsForPerson = connectorPersonWait.safeParse(value).data;
  return waitsForPerson ? { waitsForPerson } : {};
};

/** {@link ConnectorSweepAnswer} out of whatever a sweeper resolved with, or null when it says neither. */
export function connectorSweepAnswerOf(result: unknown): ConnectorSweepAnswer | null {
  if (typeof result !== 'object' || result === null) return null;
  const { found, failed, unsupported, notes, sweepEveryMinutes } = result as { found?: unknown; failed?: unknown; unsupported?: unknown; notes?: unknown; sweepEveryMinutes?: unknown };
  if (typeof found !== 'number' || !Array.isArray(failed)) return null;
  return {
    found,
    unsupported: Array.isArray(unsupported)
      ? unsupported.filter((u): u is { scopeId: unknown; reason: unknown } => typeof u === 'object' && u !== null)
          .map((u) => ({ scopeId: String(u.scopeId), reason: String(u.reason) }))
      : [],
    failed: failed
      .filter((f): f is { scopeId: unknown; error: unknown; said?: unknown; whole?: unknown; waitsForPerson?: unknown } => typeof f === 'object' && f !== null)
      .map((f) => ({
        scopeId: String(f.scopeId),
        error: String(f.error),
        ...(typeof f.said === 'string' && f.said !== '' ? { said: f.said.slice(0, SAID_LIMIT) } : {}),
        ...(f.whole === true ? { whole: true as const } : {}),
        ...waitsForPersonOf(f.waitsForPerson),
      })),
    ...(Array.isArray(notes)
      ? {
          notes: notes
            .filter((n): n is { scopeId: unknown; said: string } => typeof n === 'object' && n !== null && typeof n.said === 'string' && n.said !== '')
            .map((n) => ({ scopeId: String(n.scopeId), said: n.said.slice(0, SAID_LIMIT) })),
        }
      : {}),
    ...(typeof sweepEveryMinutes === 'number' ? { sweepEveryMinutes } : {}),
  };
}

/**
 * How much a sweep landed, where its sweeper says: a whole `landed` number on its answer (an app's
 * connector, a keyed connector). Null for a sweeper that says nothing, whose row is then always written.
 */
export function sweepLandedOf(result: unknown): number | null {
  const landed = typeof result === 'object' && result !== null ? (result as { landed?: unknown }).landed : undefined;
  return typeof landed === 'number' && Number.isInteger(landed) && landed >= 0 ? landed : null;
}

/** The most of one binding's `said` a sweep row carries: a line, never a payload. */
const SAID_LIMIT = 200;

/** `: why; why` for the failed bindings whose connector said why (#3103), or nothing. */
const saidOf = (failed: readonly { said?: string }[]): string => {
  const said = [...new Set(failed.flatMap((f) => (f.said ? [f.said] : [])))];
  return said.length > 0 ? `: ${said.join('; ')}` : '';
};

/** #3235: one failure of a connection's sweep, with the scope it belongs to when it names one. */
interface SweepFailure {
  scopeId?: string;
  /** Staff's: the failure's own text. */
  error: string;
  /** What the connection's tenant may read about why, when the connector built one (#3103). */
  said?: string;
  /** A declared landing the platform could not grant or bind, rather than a poll that failed. */
  landing?: boolean;
}

/** #3324: a connection's share of the pass ran out. Not a failure of what it was landing, so never said as one. */
const spentSentence = (spent: 'time' | 'size'): string => `this connection's ${spent} limit for one pass ran out`;

/** What became of the bindings a poll did not finish: those that failed, then those the pass's share ran out on. */
function pollSaid(failed: readonly { error: string; said?: string }[], found: number): string[] {
  const spent = failed.map((f) => budgetSpentIn(f.error)).find((s) => s !== null);
  const refused = failed.filter((f) => budgetSpentIn(f.error) === null);
  const of = counted(found, 'binding');
  return [
    ...(refused.length > 0 ? [`${refused.length} of ${of} did not land${saidOf(refused)}`] : []),
    ...(spent ? [`${spentSentence(spent)} before ${failed.length - refused.length} of ${of} finished; what was landed is kept`] : []),
  ];
}

/** #3235: what a failed binding's tenant row says, in the platform's words. */
function tenantSentence(provider: string, f: SweepFailure): string {
  if (f.landing) return `the ${provider} connection's declared landing could not be granted or bound for this app`;
  const said = f.said ? `: ${f.said.slice(0, SAID_LIMIT)}` : '';
  const spent = budgetSpentIn(f.error);
  if (spent) return `${spentSentence(spent)} before the ${provider} sweep finished in this app; what it landed is kept`;
  return `the ${provider} sweep did not land in this app${said}`;
}

/** `n noun`, with the noun's plural when `n` is not one. */
const counted = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** The text of the one sweep row a connection gets when no scope it lands in is active (#4141). */
export const CONNECTOR_SWEEP_SCOPES_INACTIVE =
  'nothing was polled: every app this connection lands in is archived or otherwise not active; it is polled again once one is active';

/** Every scope status in which nothing can land. */
const NOT_ACTIVE_STATUSES: ScopeStatus[] = scopeStatus.options.filter((status) => status !== 'active');

/** The text a connection's sweep row carries when a poll found no binding to sweep. */
export const NO_BINDING = 'connection has no binding: nothing was polled for any scope';

/**
 * Where drained access-log rows go — Tier 2 (K-24), the durable place a row lives
 * once it has left the directory.
 *
 * INJECTED for the same reason `ConnectorSweeper` is: the kernel names the seam and
 * knows nothing about the target. The control plane binds an R2 implementation
 * (`createR2AccessLogSink`); a self-host may bind a file, an object store, or nothing
 * at all — and nothing at all is a supported answer, it just means the log is never
 * pruned.
 *
 * `ship` MUST be durable before it resolves. Everything downstream — the `drainedAt`
 * stamp, and the prune the stamp licenses — treats a resolved `ship` as proof the
 * evidence survives outside the directory. A sink that buffers and returns early turns
 * a retention policy back into data loss.
 */
export interface AccessLogSink {
  /**
   * Ship one batch and return an opaque reference to where it landed (an object key,
   * a URL — the sweep only records it). The reference is what makes the admin-log row
   * actionable: "these rows left, and here is where they are".
   */
  ship(entries: AccessLogEntry[]): Promise<{ ref: string }>;
}

/**
 * Where a scope's drained domain events go — Tier 2 proper (#1334, master-plan
 * §5.3: "domain events → Pipelines → Iceberg on R2, queried via R2 SQL").
 *
 * The `AccessLogSink` twin, and injected for the same reason: the kernel names the
 * seam and knows nothing about the target. The control plane binds an R2
 * implementation; a self-host may bind a file, an object store, or nothing at all
 * — and nothing at all is supported, it just means the outbox is never drained.
 *
 * `ship` MUST be durable before it resolves, and the stakes are higher here than
 * for the access log: a resolved `ship` is what licenses stamping `drainedAt`, and
 * the whole promise of Tier 2 is EXACT history. A sink that buffers and returns
 * early turns "the lake has everything" into a claim nobody can check.
 *
 * Unlike the access log, a drained event is NOT pruned from the scope afterwards.
 * Pruning the outbox is its own decision — consumers, replay and `readHistory` all
 * read it — so this seam only ever ships and stamps. What the stamp buys today is
 * knowing what has left; what it licenses later is a retention policy that does
 * not exist yet.
 */
export interface EventSink {
  /**
   * Ship one scope's batch and return an opaque reference to where it landed. The
   * scope is passed alongside because a lake partitions by it — the sink decides
   * how, the kernel only reports the reference back.
   *
   * `refused` are the ids of the events the target cannot hold. The sink left them out and shipped
   * the rest; they are not stamped, so they stay in the outbox, and are counted as skipped.
   */
  ship(scope: { tenantId: TenantId; scopeId: ScopeId }, events: DrainedEvent[]): Promise<{ ref: string; refused?: string[] }>;
}

/** How many access rows one access-log batch ships, and prunes, by default. */
const ACCESS_LOG_BATCH = 500;

/**
 * How many full access-log batches one pass may drain, by default (#3326). One batch a pass
 * was outrun: the control plane's own sweep writes about 720 access rows a pass, so a drain of
 * 500 fell further behind every tick (eight days behind and 944 K rows deep by 2026-11-18). Eight
 * outruns that inflow several times over and still bounds the pass.
 */
const ACCESS_LOG_BATCHES_PER_PASS = 8;

/** How many events one pass drains PER SCOPE by default. */
const EVENT_DRAIN_BATCH = 200;

export interface PlatformSweepOptions {
  /**
   * The durable sweep record (#1232): called once per unit outcome — each
   * connection polled/skipped/failed (a cadence wait writes nothing), each schedule run — with the signals stamp
   * the frame can honestly carry. UNSET ⇒ the pass records nothing, exactly as
   * before the seam existed. It hands back its write, which is awaited where order matters: a
   * connector sweep's row goes before its attempt marker closes, and a recorder that returned before
   * its row landed would let the close come first and a failure that ends the pass vanish. So the
   * type refuses a recorder that returns nothing. Its rejection is ignored: a recorder that throws
   * must never sink the pass (the ops-failure recorder's shape, worker.ts).
   */
  recordSweepRun?: (entry: SweepRunInput) => PromiseLike<unknown>;
  /**
   * #3324: the `connector-attempt` row written BEFORE each connection's sweeper runs, and awaited,
   * so a pass that dies inside a sweep (an isolate reset leaves no log and no outcome) leaves it
   * behind. A connection whose newest attempt has no `connector` row after it is waited out with
   * {@link connectorCrashBackoff} instead of being swept again on the next pass. A rejected write
   * holds that connection's sweep back a pass. UNSET ⇒ no attempt is noted and none is waited out,
   * as before.
   */
  recordSweepAttempt?: (entry: SweepRunInput) => Promise<unknown>;
  /**
   * #3324: false leaves the connector sweep out of this pass, for a caller that runs it with
   * `runConnectorSweep` after everything else. Default true.
   */
  sweepConnectors?: boolean;
  /**
   * #3324: connection ids an operator has paused. Each is skipped and recorded `skipped` with
   * {@link CONNECTOR_SWEEP_PAUSED} on every pass, and no landing, attempt or poll is made for it.
   */
  pausedConnections?: ReadonlySet<string>;
  /** #3324: the wait after sweeps the pass died in. Defaults {@link CONNECTOR_CRASH_BACKOFF}. */
  connectorCrashBackoff?: { baseDelayMs?: number; maxDelayMs?: number };
  /**
   * #3324: each connection's share of one pass — response bytes read and wall time — enforced on
   * the `fetch` its sweeper is handed (`budgetedFetch`). Defaults `CONNECTOR_SWEEP_MAX_BYTES` and
   * `CONNECTOR_SWEEP_MAX_MS`.
   */
  connectorBudget?: { maxBytes?: number; maxMs?: number };
  /** #3324: the connector sweep's clock (budgets, crash backoff), in epoch ms. Default `Date.now`. */
  clock?: () => number;
  /** The platform actor the enumeration reads run as (`listScopes`/`listConnections`). */
  actor: PlatformActorId;
  /**
   * #1343 phase 2: verticals whose scopes no script this pass reaches serves — the platform
   * dashboard's, whose scope objects live in the dashboard's own namespace. Every fleet-wide
   * phase reads the directory through one reader, and that reader steps over a scope of these
   * verticals, so no phase wakes, drains, migrates or meters an object under that id in the
   * wrong namespace. A backstop: the shared directory is to hold no such row at all. Default none.
   */
  servedElsewhere?: readonly string[];
  /** Sanctioned egress handed to each connector sweeper. */
  fetch: FetchLike;
  /** provider slug → its reconcile sweeper. A connection whose provider is absent is skipped. */
  sweepers: Record<string, ConnectorSweeper>;
  /** Provider poll interval in minutes. Absent providers poll on every pass. */
  sweepEveryMinutes?: Record<string, number>;
  /**
   * Providers whose failing sweeps are run again at their usual cadence however often they fail: no
   * wait is recorded for them, and none is held. Any other provider's sweep that provably achieved
   * nothing is waited out in growing steps. A sweep that took its pass down is waited out for every
   * provider, these included.
   */
  sweepNeverWaitedOut?: ReadonlySet<string>;
  /**
   * The sweeper for a connection `sweepers` has no entry for (a vertical-defined provider, whose
   * sweeper is built per connection). Asked only when the record has none; absent, such a
   * connection is skipped, as before.
   */
  sweeperFor?: (connection: Connection) => ConnectorSweeper | undefined;
  /**
   * #2316: grant and bind each live connection from the landings its vertical's running version
   * declares, before it is swept. UNSET skips the step, and a connection is swept on whatever
   * bindings it already has, as before.
   */
  connectionLandings?: ConnectionLandingOptionsInput;
  /**
   * #2316: staff's ledger row for a connection sweep that failed. The connection's sweep row is read
   * by its tenant, so it says only what became of the sweep, with counts, under the platform's
   * reference; the failure's own text (a provider's answer, a landing refusal) is filed here under
   * the same reference with no tenant (`withheldStaffFailure`). Fire-and-forget, as `recordSweepRun`.
   * UNSET ⇒ the text stays in the report's `errors`, as before.
   */
  recordFailure?: (entry: Omit<OpsFailureInput, 'actor'>) => void;
  /** Max scope drains / connection sweeps in flight at once. Default 8. */
  concurrency?: number;
  /**
   * Also drain each active scope's due executor deliveries — the retry driver
   * (connections.md §2.1), which has been landed and equally lacks a caller.
   * Default `true`; set `false` to sweep only connectors.
   */
  drainRetries?: boolean;
  /**
   * Also drain each active scope's pending PLATFORM INTENTS (platform-intents.md) — the requests a
   * vertical enqueued via `ctx.requestPlatform`. Injected like `reapScopeFn`: the kernel cannot
   * reach a vertical's scope DO (it lives in the vertical's own deployment), so the control plane
   * supplies a fn that pulls + executes each intent over the vertical's `/internal` surface. UNSET
   * (the default) skips the phase; returns per-scope counts, summed into `platformRequestTotals`.
   */
  drainPlatformRequestsFn?: (
    tenantId: TenantId,
    scopeId: ScopeId,
    /**
     * #2431: always passed by the sweep. `skip` is the intents an earlier drain of this scope
     * tried in the same pass; a fn leaves them alone — each run is an attempt toward the
     * intent's ceiling — and drains only the rest. Absent on the pass's first drain of a scope.
     */
    opts?: { skip?: readonly string[] },
  ) => Promise<{
    drained: number;
    done: number;
    failed: number;
    pending: number;
    /**
     * #2431: the ids this drain tried, which a second drain in the same pass is told to skip —
     * `[]` when it tried none. Required, so a fn that leaves it out does not compile, rather than
     * having its intents silently tried twice.
     */
    attempted: string[];
    /** No deployment could be reached for this scope, so nothing was drained or counted (#1840). */
    unreachable?: boolean;
    /** Pending intents nothing could run or settle — their stored id is not an id (#1637). */
    unsettleable?: { count: number; ids: (string | null)[] };
  }>;
  /**
   * K-69 (#3540), the intent drain's net: a scope the platform-intent phase leaves to the net, decided
   * from the listed scope before anything is read or called for it. True: the phase does not drain it
   * this pass, and counts it in `platformRequestNetLeft`. Unset (the default): every active scope is
   * drained, as before.
   *
   * The daily canary: a scope the filter would leave that is due for the storage gauge (never tried, or
   * last tried `maxAgeMs` ago) is drained as before instead, at most the gauge's `batch` of them a pass,
   * stalest first, so the gauge reads it as a reached scope and the drain finds what the net missed in it.
   * That is one drain per left scope per `maxAgeMs`, riding the wake the gauge makes anyway. It reads the
   * gauge's attempts once, before this phase, and the gauge reuses that read. Where it cannot (no gauge,
   * a `batch` of 0, or the read failed), the filter is not applied this pass: every scope is drained, and
   * the reason is `platformRequestNetFellBack`.
   */
  platformRequestsLeftToNet?: (scope: Scope) => boolean;
  /**
   * K-69 (#3540): when the canary may take each left scope, of those `platformRequestsLeftToNet` leaves.
   * `window`: this pass falls in the scope's one window of the day, judged due an hour early
   * ({@link NET_CANARY_EARLY_MS}), so one read in its window yesterday is due in any pass of it today, whatever
   * minute the earlier read fell in. The control plane names a scope's own outbox prune hour where the lake's
   * net visits only then, so the canary's drain and the gauge's reading ride that one wake. `any`: any pass,
   * at `maxAgeMs`, as without the option. `false`: not this pass. Unset: every left scope is `any`.
   */
  platformRequestsCanaryWhen?: (scope: Scope) => 'window' | 'any' | false;
  /**
   * Re-run one scope's provision in the vertical's own deployment (#1172).
   *
   * Injected like `drainPlatformRequestsFn` and for the same reason: the kernel cannot
   * reach a vertical (its scope DO lives in the vertical's deployment), so the control
   * plane supplies the fn that goes over `/internal/reconcile`. UNSET skips the phase.
   *
   * What makes the phase necessary: a vertical's `onProvision` runs ONCE per scope, at
   * install. Anything the vertical mints for itself there — a service principal, a site
   * registration — therefore never reaches an install that predates it. The new code
   * deploys, and the thing it depends on was never created. Comparing the version whose
   * code RUNS on the scope (`runningVersionOf`, #1653) against the one its provision last
   * ran against is how the platform sees that, and this fn is how it fixes it.
   *
   * `expected` is the version the phase will record on success — the one running on the
   * scope. A fn whose deployment for the scope runs a DIFFERENT version (its resolver fell
   * back from the serving script to the bound version's, say) must throw rather than
   * resolve: the receipt would otherwise name a hook that never ran, and the scope would
   * read as repaired while the code it runs was never provisioned for. A throw leaves it
   * unmarked and counted `failed`, which is where it belongs.
   *
   * Resolves `'unsupported'` when the vertical answered that it implements no reconcile
   * (a 501 from `/internal/reconcile`). That is neither a success nor a failure: no
   * receipt is written, since nothing ran, and it is counted apart from `failed` so a
   * vertical that simply lacks the route does not drown the refusals somebody must read.
   *
   * #2185: resolves a {@link ReconcileOutcome} when it can say what the reconcile finished, and
   * the receipt records it. `void` records the receipt with its retirements not finished, so the
   * scope stays behind and is reconciled again next pass.
   */
  reconcileScopeFn?: (tenantId: TenantId, scopeId: ScopeId, expected: string) => Promise<void | 'unsupported' | ReconcileOutcome>;
  /**
   * The most scopes the #1172 phase reconciles in ONE pass (#1653). Default
   * {@link PROVISION_RECONCILE_BATCH}.
   *
   * A promote of a LISTED vertical puts every install of it behind at once — each one is
   * another tenant's scope, and a popular vertical has thousands. Reconciling them all in
   * one tick is how a cron becomes an incident, so the phase takes at most this many and
   * the rest wait for the next pass (`deferred`). `0` reconciles nothing: the phase still
   * counts who is behind, which makes it the pause switch.
   */
  provisionReconcileBatch?: number;
  /**
   * #3540 (K-69): ONE vertical whose installs this phase leaves to the on-wake reconcile, by slug.
   * Unset (the default) leaves every vertical in the phase.
   *
   * Only installs behind on a receipt that names a version are left: a scope that runs a version
   * its receipt does not name asks for it on its next wake (`reconcileOnWake`). Two classes the
   * wake never asks for stay in the phase whatever this says: an install with no receipt yet
   * (the wake records a first provision and asks nothing) and one behind on its follow-up only
   * (the wake asks once per version). Every other vertical is untouched. The installs left are
   * still counted `behind` and reported as `leftToWake`, so the progress count and the pass's tail
   * line keep saying where they stand; unsetting it puts them back in the next pass's window.
   */
  provisionReconcileWakeOnly?: string;
  /**
   * K-69: who reconciles the installs this phase selects, when the pass does not. Handed the window the
   * phase would have reconciled, it makes each install due on its tenant's alarm, whose run judges the
   * install again. Answers how many it could not hand over; a throw is all of them. Those, and one that
   * is still open, are behind on the next pass too and are handed over again, so this is how installs
   * behind from before the owner took over reach it. Unset, the pass reconciles the window itself.
   */
  provisionReconcileOwner?: { handOver(installs: readonly { tenantId: TenantId; scopeId: ScopeId }[]): Promise<number> };
  /**
   * Where the #1172 window starts, as a number in [0, 1) — `Math.random` unless given.
   *
   * The behind scopes are ordered by id and the pass takes a contiguous window of
   * `provisionReconcileBatch` from a random starting point, wrapping. A FIXED start would
   * let installs that fail on every pass hold the same slots forever and starve every
   * healthy one behind them; a random start gives each behind scope a chance of
   * batch/behind per pass however many of the others keep failing. Injectable so that
   * property is tested rather than hoped for.
   */
  provisionReconcileRng?: () => number;
  /**
   * Also reap expired snapshots (preview-and-snapshots.md §3/§9): any FORK
   * (`forkedFrom` set) whose `expiresAt` has passed is hard-deleted via
   * `deleteSnapshot`. Default `true` — an expiry is only ever present because the
   * snapshot's creator asked for one, so sweeping it is honoring that request, and
   * `deleteSnapshot` refuses non-forks regardless. Set `false` to skip the phase.
   */
  gcSnapshots?: boolean;
  /**
   * How the GC phase deletes one expired fork. Defaults to `host.deleteSnapshot` —
   * right whenever the host and the scope's storage share a deployment (self-host,
   * a vertical's own sweep). The CONTROL-PLANE cron overrides it with the
   * orchestrated delete (§9): wipe the fork's storage in the vertical deployment
   * that actually holds it, then the in-process delete for directory row + audit.
   */
  deleteSnapshotFn?: (tenantId: TenantId, scopeId: ScopeId) => Promise<void>;
  /**
   * Also reap long-archived scopes (control-plane.md §4.4): any scope in `archived`
   * whose `archivedAt` is older than this many days has its DO storage wiped and moves
   * to `reaped` (Cloudflare never GCs a Durable Object, so nothing else frees it). The
   * directory row survives as a tombstone. UNSET (the default) skips the phase entirely
   * — auto-reap is opt-in, and irreversible, so a deployment must name a retention
   * window before the sweep will ever delete an app's data. A scope with a null
   * `archivedAt` (archived before this column shipped) is never auto-reaped — it has no
   * knowable age — and must be reaped by hand.
   */
  reapArchivedAfterDays?: number;
  /**
   * How the reap phase reaps one archived scope. Defaults to `host.admin.reapScope` —
   * right when host and storage share a deployment (self-host, a vertical's own sweep).
   * The CONTROL-PLANE cron overrides it with the orchestrated reap (§4.4): wipe the
   * scope's storage in the vertical deployment that actually holds it (its DO is
   * CP-less), then the in-process reap for the directory transition + audit.
   */
  reapScopeFn?: (tenantId: TenantId, scopeId: ScopeId) => Promise<void>;
  /**
   * How the tenant reap's default reaps one scope of a tenant it is tearing down. Defaults to
   * `reapScopeFn`. The control-plane cron sets it so that the scope's fence holds the tenant to
   * `deleting` (D-71): an un-delete between the archive and the fence stops the reap there.
   */
  reapTenantScopeFn?: (tenantId: TenantId, scopeId: ScopeId) => Promise<void>;
  /**
   * K-69 (#3650): the reaps run from their owner's alarm, not this pass. Set, the three reap phases
   * above (snapshots, archive retention, tenant grace) reap nothing: each reap due within
   * `horizonMs` is handed to `ensure`, which arms the owner. The phases' own switches still decide
   * whether a reap is due at all (`gcSnapshots`, `reapArchivedAfterDays`, `reapDeletingAfterDays`).
   */
  ownedReaps?: OwnedReapsOptions;
  /**
   * Also drain the staff access log to Tier 2 and prune what it drained (K-24,
   * control-plane.md §4.4). UNSET (the default) skips the phase entirely, exactly like
   * `reapArchivedAfterDays`: a deployment that has named no durable target must not have
   * its evidence deleted on a schedule, and "no sink configured" is a supported posture
   * (the log then grows unbounded — stated, not silent).
   *
   * Bounded per pass by `accessLogBatch` × `accessLogBatchesPerPass`, not run to
   * exhaustion: a sweep tick has a budget, and an unbounded first pass over a year of rows
   * is how a cron becomes an incident. The window closes over several ticks instead of one,
   * but the bound must outrun what a pass writes, or it never closes (#3326).
   */
  accessLogSink?: AccessLogSink;
  /**
   * K-70: ship the directory's own logs and meters to the lake through its outbox
   * (`directory-lake.ts`). UNSET skips the phase; capture is reconciled to `capture` every pass,
   * so an empty list switches it off while what is already queued still drains.
   */
  directoryLake?: DirectoryLakeSweepOptions;
  /**
   * Where each scope's domain events are shipped (#1334). UNSET ⇒ no scope is
   * drained, exactly as before the seam existed — the same "absent is a supported
   * answer" shape `accessLogSink` and `recordSweepRun` already have.
   *
   * #3464 (K-37 limit 6): each drained event's payload is sealed under its subject's own key before
   * it reaches the sink, always, so a later erasure reaches the lake copy. Only events the kernel
   * classified (`piiClass` other than `none`) with a payload are sealed; the envelope stays in the
   * clear. A tombstoned subject's payload ships as `null` and no key is minted for them. A seal
   * that fails throws before the ship, so nothing unsealed leaves and nothing is stamped: a host
   * with a sink needs a `secretBox`, or a scope whose batch carries personal data waits
   * (`LAKE_SEAL_KEY_MISSING`). One `sealSubjectPayloads` call per scope batch.
   */
  eventSink?: EventSink;
  /** Events drained per scope per pass. Default 200. */
  eventDrainBatch?: number;
  /**
   * K-69 (no scheduled walk over tenants), step 4: the scopes ship their own events, each from its
   * alarm (`scope-wake.ts` in adapter-cloudflare), and this phase only CHECKS that nothing was left.
   * A scope whose oldest unshipped event is younger than `graceMs` is left to its own wake and
   * counted `held`; one older than that is shipped here as before and counted `rescued`, because its
   * wake did not come (a vertical on an older adapter, a lost alarm). UNSET: the phase ships every
   * scope, as it always has. Pruning is unchanged either way.
   */
  eventDrainCheck?: { graceMs: number };
  /**
   * A6 (#3472, K-74): a scope whose lake shipment is not the pass's. Asked once per active scope
   * before its events are read; `true` means the scope's shipment was handed to its owner (the
   * per-scope runner its delivery broker asks, which ships one batch at a time), so this phase ships
   * nothing for it and counts it `delegated`. Its pruning still runs here. A throw is that scope's
   * `event-drain` error and ships nothing for it either. UNSET: the phase ships every scope.
   * `at.due` is whether the scope's prune is due this pass, judged once by the phase's own instant
   * and handed to its prune as well, so the two never read the hour apart (#3540).
   */
  eventDrainDelegate?: (scope: Scope, at: { due: boolean }) => Promise<boolean>;
  /**
   * #4364: who ships the rest of a scope whose batch came back full. The pass ships one batch per
   * scope and never loops, so without this a scope that writes faster than one batch a pass falls
   * behind for good. UNSET: the rest waits for the next pass, as it always has.
   *
   * - `handOver` is called once the pass has shipped AND stamped a full batch, so nothing of it is
   *   still in flight when the other runner reads.
   * - `resume` is asked when the pass read events of a scope, before it ships them: `true` means the
   *   other runner has the scope, or had it a moment ago, so this read may hold events it is
   *   shipping. The pass then ships nothing for the scope, and the other runner was asked to finish.
   *   It costs nothing for a scope with no events. A throw is that scope's `event-drain` error, and
   *   ships nothing for it: a late event is recoverable, a second copy in the lake is not.
   */
  eventDrainBacklog?: {
    handOver: (scope: Scope) => Promise<void>;
    resume: (scope: Scope) => Promise<boolean>;
  };
  /**
   * Days a drained outbox row is kept before the drain phase prunes it (#1334). Default
   * `OUTBOX_RETENTION_DAYS` (90). Only with `eventSink`: a scope that never drains is never pruned.
   */
  outboxRetentionDays?: number;
  /**
   * What the pass does with mail settled before every settle cleared it, in the visit it makes in each scope's
   * prune hour and, once a day, in the platform's failure records. Absent: neither counted nor cleared. Mail
   * settled since is cleared on that same visit whatever this says.
   */
  storedMail?: StoredMailMode;
  /**
   * Deliver cross-vertical events (#1705). For every active primary scope whose running code
   * imports from another vertical, resolve that vertical's instance in the SAME tenant, read
   * its outbox after the watermark the consumer holds, and hand the batch to the consumer.
   *
   * UNSET skips the phase, and opting in is deliberate. On the shared control plane this host's
   * own namespace is the module-less placeholder, so the default reach would construct an empty
   * DO per active scope per tick and report a fleet with no edges. The control plane opts in
   * with a reach over `/internal`. A self-host, whose host IS the deployment, opts in with `{}`.
   */
  crossVertical?: CrossVerticalOptions;
  /** Rows shipped (and pruned) per access-log batch. Default 500. */
  accessLogBatch?: number;
  /**
   * Full access-log batches one pass may drain before it stops (#3326). The drain keeps going
   * while a batch comes back full, so a backlog closes over a few passes instead of growing.
   * Default 8.
   */
  accessLogBatchesPerPass?: number;
  /** Rows of each telemetry table pruned per pass (#1632). Default `TELEMETRY_PRUNE_BATCH`. */
  telemetryBatch?: number;
  /**
   * Sample scope database sizes into the stored storage gauge (#1524). UNSET (the default)
   * skips the phase, as does a host without `recordScopeStorage`/`listScopeStorageAttempts`.
   * Injected for the reason `drainPlatformRequestsFn` is: on the hosted plane a scope's DO
   * lives in its vertical's deployment, and only the control plane can reach it there.
   */
  storageGauge?: StorageGaugeSweepOptions;
  /**
   * Roll up each closed UTC day of the router's request datapoints into the directory (#2501).
   * UNSET (the default) skips the phase, as does a host without `recordRequestDay` and
   * `listRequestRollupDays`. Injected because the datapoints live in Analytics Engine, which only
   * the hosted control plane can query. See {@link RequestRollupSweepOptions}.
   */
  requestRollup?: RequestRollupSweepOptions;
  /**
   * Record each scope's Durable Object id in the directory (#3316), so a Cloudflare analytics row
   * names its scope. UNSET skips the phase, as does a host without `listScopeObjectsDue` and
   * `recordScopeObject`. Injected because only the control plane can reach the script that holds a
   * scope's data. See {@link ScopeObjectsSweepOptions}.
   */
  scopeObjects?: ScopeObjectsSweepOptions;
  /**
   * Roll up each closed UTC day of Cloudflare's billed Workers and Durable Objects analytics into
   * the directory (#3316), attributed through it. UNSET skips the phase, as does a host without
   * `recordCostDay` and `listCostRollupDays`. See {@link CostRollupSweepOptions}.
   */
  cloudflareCosts?: CostRollupSweepOptions;
  /**
   * Keep each UTC day's meters 1 and 2, one row per tenant, taken by the day's first pass (#2501).
   * UNSET (the default) skips the phase, as does a host without `recordMeterDay` and
   * `listMeterDayTakes`: the rows are kept for the billing horizon, so a deployment opts in. See
   * {@link MeterSnapshotSweepOptions}.
   */
  meterSnapshot?: MeterSnapshotSweepOptions;
  /**
   * The daily stale-scopes report (#3313): once per UTC day, the scopes nothing will clean up.
   * UNSET (the default) skips the phase, as does a host without `recordStaleScopes` and
   * `listStaleScopeTakes`. It reads the directory in one transaction and moves no scope.
   */
  staleScopes?: StaleScopeSweepOptions;
  /**
   * Collect attachment bytes no row names (#2314), a bounded window of scopes per pass. UNSET (the
   * default) skips the phase: the sweep deletes tenant bytes, so a deployment opts in, and opts in
   * to a dry run first. See {@link OrphanAttachmentSweepOptions}.
   */
  orphanAttachments?: OrphanAttachmentSweepOptions;
  /**
   * Also reap tenants past their grace window (control-plane.md §4.8): any tenant in
   * `deleting` whose `deletingAt` is older than this many days has every scope reaped
   * and its PII/config directory rows cleared, moving it to `reaped` (a tombstone).
   * UNSET (the default) skips the phase entirely — like `reapArchivedAfterDays`, the
   * reap is irreversible, so a deployment must name a retention window before the sweep
   * will ever destroy a tenant's data. A tenant with a null `deletingAt` (flipped before
   * the column shipped) is never auto-reaped and must be reaped by hand.
   */
  reapDeletingAfterDays?: number;
  /**
   * How the reap phase reaps one due tenant. The default composes the existing
   * `reapScopeFn` seam: for each of the tenant's non-reaped scopes it archives (if
   * needed) then reaps via `reapScopeFn`, and finally clears the directory via
   * `host.admin.reapTenant`. Because it rides `reapScopeFn`, the CONTROL-PLANE cron
   * gets the orchestrated per-scope reap (wipe each DO in its vertical deployment) for
   * free just by setting `reapScopeFn` — it need not override this. Supplied only to
   * fully replace the tenant-reap behavior.
   */
  reapTenantFn?: (tenantId: TenantId) => Promise<void>;
  /**
   * Also reconcile migrations (kernel-design §5.3, #49): walk the directory for
   * live scopes behind this host's frontier or failed, wake each with
   * `migrateScope`, back off between retries of a failing scope, and report
   * "release N: X/Y migrated, P pending, F failed". Default `true`; the phase
   * also quietly skips itself on a host that predates `migrateScope`.
   */
  reconcileMigrations?: boolean;
  /**
   * Also run each vertical's DUE recurring schedules (#383): for every module that
   * declares `schedules`, enumerate its live scopes and invoke each due operation
   * under a system actor via `runDueSchedules`. Default `true`; the phase
   * feature-detects `host.registeredSchedules` and quietly yields `schedules: null`
   * on a fake or pre-#383 host, and does nothing when no module declares any.
   * With `drainPlatformRequestsFn` set, a scope whose schedules enqueued platform requests
   * is drained once more right after them (#2431).
   */
  runSchedules?: boolean;
  /**
   * Backoff between retries of a FAILED scope, keyed off the directory's
   * consecutive-attempt count: `baseDelayMs * 2^(attempts-1)`, capped at
   * `maxDelayMs`, jittered ±20% (the same curve executor retries use). There is
   * no max-attempts: a broken migration heals only by a patched forward release,
   * so the sweep retries at the capped cadence until one arrives — flagging past
   * `migrationFlagThreshold` is the human signal, not a stop. Defaults: 60s
   * base, 1h cap. Never-attempted stragglers are always due — waking them IS the
   * sweep's job.
   */
  migrationBackoff?: { baseDelayMs?: number; maxDelayMs?: number };
  /** Consecutive failures before a scope is flagged/paged. Default 3. */
  migrationFlagThreshold?: number;
  /**
   * The paging seam (§5.3 "pages past a threshold"): called once per pass with
   * the failed scopes at/over the threshold, only when there are any. The
   * deployment wires it to whatever alerting it has; the same list always rides
   * `report.migrations.stragglers` (`flagged: true`), so ignoring the callback
   * loses nothing but immediacy. A throwing pager is caught — it must never
   * sink the pass it is reporting on.
   */
  onMigrationsFlagged?: (flagged: MigrationStraggler[]) => void;
}

/**
 * What the migration-reconciliation phase did in one pass: the fleet progress
 * AFTER the pass (the §5.3 "release N: X/Y migrated…" numbers, shared shape
 * with the ops-console view), plus the pass's own work.
 */
export interface MigrationSweepReport extends MigrationProgress {
  /** `migrateScope` calls made this pass (stragglers that were due). */
  attempted: number;
  /** Stragglers this pass brought to the frontier. */
  repaired: number;
  /** Failed scopes skipped this pass — their backoff window has not elapsed. */
  deferred: number;
  /** Attempts where this host had nothing pending — the scope's modules run in another deployment. */
  noops: number;
}

/** What the #1172 phase did — see `reconcileScopeFn`. */
export interface ProvisionReconcileReport {
  /**
   * Scopes whose running version differed from the one their provision last ran against
   * this pass. Always `reconciled + failed + unsupported + deferred`, plus `handedOver` and
   * `leftToWake` where those are set.
   */
  behind: number;
  /** Of those, the ones whose reconcile succeeded and were marked. */
  reconciled: number;
  /** Of those, the ones whose reconcile threw. They stay behind and retry next pass. */
  failed: number;
  /**
   * Of those, the ones whose vertical implements no reconcile (a 501). Unmarked like a
   * failure, so they are asked again next pass; counted apart so they cannot pass for one.
   * `scopeIds` is capped at {@link PROVISION_RECONCILE_REPORTED_IDS}; `count` is exact.
   */
  unsupported: { count: number; scopeIds: string[] };
  /** Of those, the ones past this pass's `provisionReconcileBatch`. Next pass's work. */
  deferred: number;
  /** K-69: of those, the ones handed to `provisionReconcileOwner` instead of reconciled here. Present only when set. */
  handedOver?: number;
  /**
   * #3540: of those, the ones `provisionReconcileWakeOnly` left to the on-wake reconcile. Not in
   * `deferred`, since no later pass takes them while it names their vertical. Present only when set.
   */
  leftToWake?: number;
}

/** The #1172 phase's per-pass bound when `provisionReconcileBatch` is unset (#1653). */
export const PROVISION_RECONCILE_BATCH = 50;

/** How many `unsupported` scope ids one report carries — the count stays exact. */
export const PROVISION_RECONCILE_REPORTED_IDS = 50;

/**
 * #2185: the slots of a #1172 window owed to installs behind on their retirements alone: a quarter,
 * at least one. A window of one slot cannot be split, so it goes to them on a quarter of the passes.
 */
function retirementShareOf(batch: number, rng: () => number): number {
  if (batch >= 2) return Math.max(1, Math.floor(batch / 4));
  return batch === 1 && rng() < 0.25 ? 1 : 0;
}

/**
 * This pass's share of the behind scopes: at most `batch`, as a contiguous window over
 * the id order, starting at `rng()` of the way round and wrapping. Deterministic for a
 * given `rng`, which is what makes the fairness claim testable.
 */
function reconcileWindow<T extends { id: string }>(behind: readonly T[], batch: number, rng: () => number): T[] {
  if (behind.length <= batch) return [...behind];
  if (batch <= 0) return [];
  const ordered = [...behind].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const start = Math.min(ordered.length - 1, Math.max(0, Math.floor(rng() * ordered.length)));
  return Array.from({ length: batch }, (_, i) => ordered[(start + i) % ordered.length]!);
}

export interface PlatformSweepReport {
  /** Active scopes `drainDue` ran on. */
  scopesDrained: number;
  /** Drain outcomes summed across scopes. */
  drainTotals: ExecutorDrainReport;
  /** Connections a sweeper ran for. */
  connectionsSwept: number;
  /** Connections skipped — revoked, paused, backing off, without a sweeper, or not yet due. */
  connectionsSkipped: number;
  /** #3324: of those, the ones an operator paused. */
  connectionsPaused: number;
  /** #3324: of those, the ones waited out: after sweeps the pass died in, or sweeps that achieved nothing. */
  connectionsBackingOff: number;
  /**
   * #2316: what the landing step granted and bound from declarations, summed over connections, or
   * null when no `connectionLandings` was supplied. `failed` counts (connection, scope) pairs.
   */
  connectionLandings: { granted: number; bound: number; failed: number } | null;
  /** Expired forks reaped by `deleteSnapshot` this pass. */
  snapshotsReaped: number;
  /** Long-archived primary scopes reaped by `reapScope` this pass (§4.4). */
  archivedScopesReaped: number;
  /** Tenants past their grace window reaped this pass (§4.8). */
  tenantsReaped: number;
  /**
   * K-69 (#3650): reaps due within the horizon that this pass handed to their owner
   * (`ownedReaps`) instead of running; null when the pass runs its reaps itself.
   */
  reapsHandedOver: number | null;
  /** Platform-intent drain outcomes summed across scopes (platform-intents.md). */
  platformRequestTotals: PlatformRequestDrainTotals;
  /**
   * Scopes whose drain threw `ScopeNotHeld` (#4140): a standing condition, so not in `errors`, and
   * nothing of theirs is in `platformRequestTotals`. Each is still asked on every pass.
   */
  platformRequestNotHeld?: { tenantId: TenantId; scopeId: ScopeId }[];
  /**
   * K-69 (#3540): active scopes the platform-intent phase left to the net (`platformRequestsLeftToNet`),
   * neither read nor called. Absent when no filter was given.
   */
  platformRequestNetLeft?: number;
  /**
   * K-69 (#3540): scopes left to the net whose schedules enqueued platform requests this pass, and which
   * the schedule phase therefore drained once itself. Absent when none.
   */
  platformRequestNetDrainedAfterSchedules?: number;
  /** K-69 (#3540): scopes the filter would have left, drained this pass as the daily canary. Absent when no filter applied. */
  platformRequestNetCanary?: number;
  /**
   * K-69 (#3540): window scopes (`platformRequestsCanaryWhen`) due in their window this pass and not taken, the
   * batch being full. Each waits for its window tomorrow, so a count that stays above 0 is a window over capacity.
   * Absent when none.
   */
  platformRequestNetCanaryWindowLeft?: number;
  /**
   * K-69 (#3540): canary scopes whose drain reached no deployment, threw or was not held. The storage gauge records a
   * declined attempt for each, so none is the stalest again on the next pass. Absent when none.
   */
  platformRequestNetCanaryUnreached?: number;
  /**
   * K-69 (#3540): why the filter was not applied this pass, so every scope was drained: `no-canary`, no gauge
   * to time the canary (none configured, or a `batch` of 0); `attempts-unread`, the gauge's attempts read failed.
   */
  platformRequestNetFellBack?: 'no-canary' | 'attempts-unread';
  /**
   * WHERE `platformRequestTotals.unsettleable` stands (#1637): one entry per scope whose queue
   * holds a row nothing can settle — ABSENT when no scope's does. Like `eventDrain.skipped`, a
   * standing condition, so it is reported on every pass and never an `errors` entry.
   */
  platformRequestUnsettleable?: PlatformRequestUnsettleable[];
  /**
   * Scopes whose provision was re-run because the version running on them had moved past
   * the one it last ran against (#1172, #1653), or null when no `reconcileScopeFn` was
   * supplied.
   *
   * Null and `{ reconciled: 0 }` are different facts, as everywhere else in this report:
   * the first is "nobody looked".
   */
  provisionReconcile: ProvisionReconcileReport | null;
  /**
   * The migration-reconciliation phase's report (§5.3, #49), or null when there
   * are no figures: the phase was disabled, the host predates `migrateScope`, or
   * the host's frontier is 0 (the phase still retries recorded failures then).
   * Note null vs a report saying "everything migrated" are different facts — the
   * first says nothing about the fleet, and must not be read as the second.
   */
  migrations: MigrationSweepReport | null;
  /**
   * The recurring-schedule phase's report (#383), or null when the phase was
   * disabled or the host predates `registeredSchedules`. Null vs a report of zeros
   * are different facts — null is "nobody ran schedules", zeros is "ran, nothing
   * due" — the same distinction `migrations` draws.
   */
  schedules: ScheduleSweepReport | null;
  /**
   * The access-log drain's report (K-24), or null when no sink was configured. Null vs
   * zeros is the same distinction `migrations` draws: null is "this deployment ships
   * nothing and its log grows by design", zeros is "shipped, nothing was waiting".
   */
  accessLog: AccessLogSweepReport | null;
  /** The directory outbox's drain (K-70). Null when the phase is not configured. */
  directoryLake?: DirectoryLakeSweepReport | null;
  /** What the event drain shipped this pass (#1334). Null when no sink is bound. */
  eventDrain: EventDrainReport | null;
  /** Every cross-vertical edge this pass looked at (#1705). Null when the phase is off. */
  crossVertical?: CrossVerticalReport | null;
  /**
   * What the telemetry-retention phase deleted (#1632), or null when the host predates
   * `pruneTelemetry`. Null and zeros are different facts, as everywhere in this report.
   */
  telemetry?: TelemetryPruneReport | null;
  /**
   * What the findings retention phase did (#1748), or null when the host predates
   * `pruneFindings`.
   */
  findings?: FindingPruneReport | null;
  /** What the storage-gauge phase sampled and pruned (#1524). Null when the phase is off. */
  storage?: StorageGaugeSweepReport | null;
  /** What the orphan-attachment phase did (#2314). Null when the phase is off. */
  orphanAttachments?: OrphanAttachmentSweepReport | null;
  /** What the request-rollup phase read and pruned (#2501). Null when the phase is off. */
  requestRollup?: RequestRollupSweepReport | null;
  /** What the scope-object phase recorded (#3316). Null when the phase is off. */
  scopeObjects?: ScopeObjectsSweepReport | null;
  /** What the Cloudflare cost rollup read and pruned (#3316). Null when the phase is off. */
  cloudflareCosts?: CostRollupSweepReport | null;
  /** What the meter-snapshot phase took and pruned (#2501). Null when the phase is off. */
  meterSnapshot?: MeterSnapshotSweepReport | null;
  /** What the stale-scopes report phase did (#3313). Null when the phase is off. */
  staleScopes?: StaleScopeSweepReport | null;
  /** Per-unit failures; the pass records and steps over each rather than aborting. */
  errors: {
    kind:
      | 'drain'
      | 'sweep'
      | 'gc'
      | 'reap'
      | 'reap-tenant'
      // K-69 (#3650): the reaps' owner could not be armed. Nothing was reaped in its place.
      | 'reap-owner'
      | 'migrate'
      | 'platform-request'
      | 'provision-reconcile'
      | 'schedule'
      | 'freshness'
      | 'access-log'
      // #1632: the telemetry-retention prune failed; the rows stay for the next pass.
      | 'telemetry'
      // #1748: the findings retention pass failed; nothing it would have resolved is lost.
      | 'findings'
      // #1334: one scope's event drain failed — its events stay undrained.
      | 'event-drain'
      // #1705: one cross-vertical edge failed in transport. Its watermark did not move, so
      // the next pass reads the same events again. A PAUSED or unresolved edge is not an
      // error: it is a standing condition, reported on the edge and in the sweep-run rows,
      // and the failure digest must not re-send it every tick.
      | 'vertical-events'
      // #1524: one scope's size read failed. Its last stored reading stands.
      | 'storage'
      // #2314: one scope's orphan-attachment pass failed. Nothing it had not condemned is deleted,
      // and a condemned object is finished by a later pass.
      | 'attachment-sweep'
      // #2501: one day's request rollup failed. Nothing of the day is written, and the day is
      // tried again once `RequestRollupSweepOptions.retryMs` has passed.
      | 'request-rollup'
      // #3316: one day's Cloudflare cost rollup failed, as a request-rollup day does.
      | 'cost-rollup'
      // #3316: the scope-object phase could not read its due list from the directory.
      | 'scope-objects'
      // #2501: the day's meter snapshot failed. Nothing of it is written, and the next pass of the
      // same day tries again.
      | 'meter-snapshot'
      // #3313: the day's stale-scopes report failed. Nothing of it is written, and the next pass of
      // the same day tries again.
      | 'stale-scopes'
      // K-70: the directory outbox's drain failed; what it had not confirmed stays queued.
      | 'directory-lake'
      // A directory row that does not read as a scope: every phase of the pass stepped over it.
      // Named once per pass by its id and the fields that failed (`scopeReaderFor`).
      | 'scope-row';
    id: string;
    /** The reason, for the pass's log. It can quote what an app or a provider answered. */
    error: string;
    /** The status and the code the failure carried, where it carried one. `unknown`: a code that is not the platform's. */
    status?: number;
    code?: ErrorCode | 'unknown';
    /** The app, module or operation past the `:` of `id`, where the directory or a declaration says it. The failure mail repeats it. */
    name?: string;
    /** Set where `error` is written here in full, of ids and counts: the only text the failure mail repeats. */
    own?: true;
  }[];
}

/**
 * How the storage-gauge phase samples (#1524). Every number here is a bound on DO requests.
 *
 * It samples every scope that holds a store (`STORED_SCOPE_STATUSES`), from two sources:
 * - an ACTIVE scope only when an earlier phase of the same pass already reached it: the
 *   platform-intent drain when `drainPlatformRequestsFn` is set (on the hosted plane it is the
 *   phase that wakes the vertical's DO), the executor drain otherwise. An active scope nothing
 *   reached is not read, so the gauge adds no wake to the serving fleet: a read is one more
 *   request to a DO that is already awake.
 * - a NON-SERVING scope (suspended, archiving, archived) always. Nothing else wakes it, and it
 *   still holds its storage until reap, so it belongs on the bill. This is the one wake the
 *   gauge adds: at most once a day per such scope, inside the same batch.
 * A provisioning scope has no store yet and is never read, and neither is one archived
 * straight from provisioning (`holdsStore`).
 */
export interface StorageGaugeSweepOptions {
  /**
   * One scope's database size, in bytes. A throw counts that scope `failed`: its last sample
   * stands, the failure is recorded as its attempt, and it is tried again once `maxAgeMs` has
   * passed rather than on every pass. `null` says this scope has no database this reader can
   * measure (on the hosted plane, a scope bound to no vertical, which the drain counted without
   * waking anything): it is `skipped`, never an error, and asked again a day later.
   */
  read: (scope: Scope) => Promise<number | null>;
  /** The most scopes read in one pass, stalest first. Default `STORAGE_SAMPLE_BATCH`. `0` pauses sampling. */
  batch?: number;
  /** A scope is due once its latest attempt is at least this old. Default one day. */
  maxAgeMs?: number;
  /** Samples past retention deleted per pass. Default `STORAGE_GAUGE_PRUNE_BATCH`. */
  pruneBatch?: number;
  /**
   * Scope stores read in the same pass as the database, and only for a scope that pass
   * already decided was due (#2212). Absent means this deployment does not sample stores.
   * `null` declines, the way `read` does. A throw records the database sample and
   * leaves that day's store rows as they are: the attempt carries the error. A deployment
   * that cannot read stores (`StorageReadUnsupported`) is neither: its attempt carries no
   * error, so the gauge does not count the scope as failing, and it stays out of the digest.
   * A read past `storeReadTimeoutMs` is an ordinary failure.
   */
  readStores?: (scope: Scope) => Promise<{ binding: string; bytes: number }[] | null>;
  /**
   * The scope's attachment bytes (#2501), read in the same pass as the database and only for a
   * scope that pass already decided was due: what its attachment rows sum to. Absent means this
   * deployment does not sample attachments. `null` declines. A throw records the database sample,
   * leaves the day's attachment sample as it is, and the attempt carries the error. A deployment
   * that cannot read them (`StorageReadUnsupported`) is not a failure and not a size of 0, exactly
   * as for stores. A read past `storeReadTimeoutMs` is an ordinary failure.
   */
  readAttachments?: (scope: Scope) => Promise<number | null>;
  /**
   * How long each read beside the database may take, in ms: the stores' (#2212) and the
   * attachments' (#2501). Past it the read counts as failed and the database sample is kept: one
   * hung read must not hold the pass past its invocation limit and lose every sample the batch
   * read. Default `STORE_READ_TIMEOUT_MS`.
   */
  storeReadTimeoutMs?: number;
  /** The instant the pass judges age against. Default the wall clock. */
  now?: () => string;
  /**
   * K-69 (#3540): who takes the readings, in place of the pass. Set, the phase still selects the
   * scopes due exactly as it would read them (reached this pass or resting, stalest first, at most
   * `batch`) and hands them to the owner instead of reading them, so each is read by its tenant's
   * alarm moments after the drain woke it ({@link takeScopeStorageReading}). The pass records no
   * attempt for them, so a scope whose handoff or reading was lost is due again on the next pass that
   * reaches it, which is the check. The prune stays the pass's. Unset, the pass reads, as before.
   */
  owner?: StorageGaugeOwner;
}

/** K-69 (#3540): who reads the scopes the storage-gauge phase selects, when the pass does not. */
export interface StorageGaugeOwner {
  /**
   * Make each scope's reading due on its owner, now, and answer the tenants whose owner could not be
   * reached (logged by the owner). Their scopes count as not handed over, record nothing, and are due
   * again on the next pass; for the rest of this pass the phase skips those tenants and fills their
   * slots with other tenants' scopes, so one tenant whose owner keeps failing cannot hold the batch.
   * A throw reads as every tenant in `scopes` failing.
   */
  handOver(scopes: readonly Scope[]): Promise<{ failedTenants: readonly string[] }>;
}

/**
 * K-69 (#3540): how many times one pass hands the gauge's scopes over, each round skipping the tenants
 * whose owner failed in an earlier one and refilling their slots. Bounds the calls a fleet of failing
 * owners costs a pass.
 */
export const STORAGE_GAUGE_HANDOFF_ROUNDS = 4;

/**
 * What a storage reader throws when the scope's deployment cannot read a size at all (#1524):
 * a vertical built before `/internal/database-size`. That is a standing condition until the
 * vertical is redeployed, like a paused cross-vertical edge, so the phase records it as the
 * scope's attempt error (the meter still counts the scope `failing`, with this reason) and
 * keeps it OUT of `report.errors`, which the failure digest mails every pass. Recognised by its
 * `unsupported` flag rather than `instanceof`, so a copy of the kernel bundled elsewhere still
 * matches.
 */
export class StorageReadUnsupported extends Error {
  readonly unsupported = true as const;
}

/**
 * What a delegated event read throws when the scope's deployment says it does not hold the scope
 * (#2544), and what the platform-intent drain throws for the same standing condition (#4140).
 * Standing, like `StorageReadUnsupported`: the event drain counts it in `EventDrainReport.notHeld`,
 * the intent drain in `platformRequestNotHeld`, and both keep it out of `report.errors`. Recognised by its flag, not `instanceof`, for the same reason.
 */
export class ScopeNotHeld extends Error {
  readonly notHeld = true as const;
}

const isNotHeld = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { notHeld?: unknown }).notHeld === true;

const isUnsupported = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { unsupported?: unknown }).unsupported === true;

/** `work`, or a rejection once `ms` have passed. The work is not cancelled; the pass stops waiting. */
async function withinDeadline<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ScopeVisitFailed('timed-out', `${what} took longer than ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** The storage-gauge phase's per-pass bound when `batch` is unset. */
export const STORAGE_SAMPLE_BATCH = 100;
/** How old a reading may get before the phase reads the scope again, by default. */
export const STORAGE_SAMPLE_MAX_AGE_MS = 86_400_000;

/** How long one scope's store read may take before it counts as failed, by default (#2212). */
export const STORE_READ_TIMEOUT_MS = 15_000;

/** What the storage-gauge phase did in one pass (#1524). */
export interface StorageGaugeSweepReport {
  /** Active scopes an earlier phase reached this pass: the only active ones the phase may read. */
  reached: number;
  /** Non-serving scopes that hold a store (suspended, archiving, archived): read without a drain. */
  resting: number;
  /** Reached scopes never tried, or last tried at least `maxAgeMs` ago. */
  due: number;
  /** Due scopes left for a later pass because the batch was full. */
  deferred: number;
  /**
   * Scopes tried, by how their attempt was recorded: without an error, with one, or declined
   * (`null`). `read + failed + skipped` is the scopes tried. A store read that fails counts in
   * `failed` even though the scope's database sample is recorded with it (#2212).
   */
  read: number;
  failed: number;
  skipped: number;
  /**
   * Reads the deployment cannot make (`StorageReadUnsupported`): a standing condition, kept out
   * of `errors`. A database read that is unsupported is also in `failed`. A store read (#2212) or
   * an attachment read (#2501) that is unsupported is not a failure and not a size of 0: its scope
   * counts in `read` unless another of its reads failed, and an unsupported read adds no error to
   * its attempt, so the gauge does not show the scope as failing. Counted per read.
   */
  unsupported: number;
  /** Sample rows the directory wrote (a reading for a scope reaped meanwhile writes none). */
  recorded: number;
  /** Samples past retention deleted. */
  pruned: number;
  /**
   * K-69 (#3540): due scopes handed to the {@link StorageGaugeOwner} instead of read. Absent without
   * an owner; 0 when the handoff threw.
   */
  handedOver?: number;
}

/**
 * One scope's reading as the storage-gauge phase takes it (#1524): the attempt to record, how it
 * counts, and the error that reaches the digest (absent for a read the deployment cannot make,
 * `StorageReadUnsupported`, which is a standing condition).
 */
export interface ScopeStorageReadOutcome {
  attempt: ScopeStorageReadingInput;
  outcome: 'read' | 'failed' | 'skipped';
  /** Reads the deployment cannot make, counted per read. */
  unsupported: number;
  error?: string;
  /** On a failure: the status and the code it carried. */
  failure?: FailureFacts;
}

/**
 * How the request-rollup phase reads (#2501). Every number here is a bound on Analytics Engine
 * queries: one per day read.
 *
 * A day is due once it ended at least `settleMs` ago, lies within `lookbackDays`, has no
 * successful read, and was never tried or last tried at least `retryMs` ago. The oldest due day
 * goes first, since it is the next one Analytics Engine ages out. A read that succeeds replaces
 * the day's rows; one that fails writes nothing of the day, records the error as its attempt, and
 * ends the pass's reads, so a standing failure costs one query a pass, not a batch.
 */
export interface RequestRollupSweepOptions {
  /**
   * One UTC day's request counts per (tenant, vertical, scope), every count an estimate. A throw
   * fails the day: nothing of it is written, and a read that could only answer part of the day
   * (a saturated query) must throw rather than return the part.
   */
  read: (day: string) => Promise<readonly RequestDayCount[]>;
  /** The most days read in one pass. Default `REQUEST_ROLLUP_DAYS_PER_PASS`. `0` pauses reading; the prune still runs. */
  batch?: number;
  /** How many days back a day may be read: 1 to `REQUEST_ROLLUP_MAX_LOOKBACK_DAYS`. Default `REQUEST_ROLLUP_LOOKBACK_DAYS`. */
  lookbackDays?: number;
  /** How long after its end a day may be read, at least 0. Default `REQUEST_ROLLUP_SETTLE_MS`. */
  settleMs?: number;
  /** How long a failed day waits before it is tried again, at least 0. Default `REQUEST_ROLLUP_RETRY_MS`. */
  retryMs?: number;
  /**
   * How long one day's read may take, in ms. Past it the day counts as failed, like any other
   * failed read, and is retried later: a stalled Analytics Engine answer must not hold the pass
   * past its invocation limit. Default `REQUEST_ROLLUP_READ_TIMEOUT_MS`.
   */
  readTimeoutMs?: number;
  /** How many months of day rows are kept; null keeps them all. Default `BILLING_ROLLUP_RETENTION_MONTHS`. */
  retentionMonths?: number | null;
  /** Day rows past retention deleted per pass. Default `REQUEST_ROLLUP_PRUNE_BATCH`. */
  pruneBatch?: number;
  /** The instant the pass judges days against. Default the wall clock. */
  now?: () => string;
}

/**
 * A run of identical failures of a billing phase (#2501): the error, when the run began, and how
 * many attempts it holds. A run reaches the failure digest once, when it begins; this is how a
 * standing failure stays visible after that.
 */
export interface FailingRun {
  error: string;
  since: string;
  failures: number;
}

/** What the request-rollup phase did in one pass (#2501). */
export interface RequestRollupSweepReport {
  /** Days due this pass. */
  due: number;
  /** Due days left for a later pass because the batch was full. */
  deferred: number;
  /** Days read and recorded, and days whose read or record failed. A failure ends the pass's reads, so `failed` is 0 or 1. */
  read: number;
  failed: number;
  /**
   * Failures that repeated the previous attempt's error: a standing failure, in `errors` only on
   * the pass its streak began. Cleared by the next read that succeeds.
   */
  repeated: number;
  /**
   * The run of identical failures that stands at the end of this pass: its error, when the run
   * began, and how many attempts it holds. On a pass that retried the failing day, that attempt is
   * counted in. On a pass that read nothing (the day waits `retryMs`, so most passes do), it is the
   * run as the ledger's newest attempt left it, with no new attempt counted and no new digest entry.
   * Null once a read succeeds, and when no attempt has failed. So a standing failure stays visible
   * on every pass it lasts, after its one digest.
   */
  streak: FailingRun | null;
  /** Days found saturated (`RequestRollupSaturated`): recorded as such, not read again, and not a reason to stop. */
  saturated: number;
  /** Which days those were. */
  saturatedDays: string[];
  /** Rows the read days wrote. */
  recorded: number;
  /** Day rows past retention deleted. */
  pruned: number;
}

/**
 * How the scope-object phase reads (#3316). Each read asks the script that holds a scope's data
 * for `SCOPE.idFromName(scopeId)`, which wakes no object, so a batch is cheap; it is bounded so a
 * fleet's first pass spreads over several.
 */
export interface ScopeObjectsSweepOptions {
  /**
   * The object id the target's data script derives for it: 64 lowercase hex characters. An app that
   * runs both scope classes (#3466) has an object of each, and answers both. A throw
   * (a deployment built before the route, an unreachable script) is the target's failed attempt.
   */
  read: (target: ScopeObjectTarget) => Promise<string | readonly string[]>;
  /** The most scopes asked per pass. Default `SCOPE_OBJECTS_PER_PASS`. */
  batch?: number;
  /** How long a failed scope waits before it is asked again. Default `SCOPE_OBJECT_RETRY_MS`. */
  retryMs?: number;
}

/** What the scope-object phase did in one pass (#3316). */
export interface ScopeObjectsSweepReport {
  /** Scopes asked this pass. */
  asked: number;
  /** Object ids recorded. */
  recorded: number;
  /** Scopes whose read failed; each waits `retryMs`. Not in `errors`: a deployment built before the route is a standing state. */
  failed: number;
  /** The first few failures' messages, for the pass's log line. */
  failures: string[];
}

/**
 * How the Cloudflare cost rollup reads (#3316), with the request rollup's rules (#2501): a day is
 * due once it ended `settleMs` ago, lies within `lookbackDays`, has no successful read, and was never
 * tried or last tried `retryMs` ago; oldest first; a failure writes nothing of the day and ends the
 * pass's reads. Each read is several GraphQL queries and the namespace list.
 */
export interface CostRollupSweepOptions {
  /** One UTC day of raw usage. A throw fails the day; a read that could only answer part of it must throw. */
  read: (day: string) => Promise<CloudflareUsageDay>;
  /**
   * `read` answers the catalog's script count alone, with no analytics to ask. Each day is then
   * counted once and left unread, so a later pass that can read the analytics still takes it.
   */
  catalogOnly?: boolean;
  /**
   * The catalog's script count of a day alone, asked when `read` fails: the count needs no analytics,
   * and what only the directory's present state names cannot be counted once the day is old.
   */
  count?: (day: string) => Promise<CloudflareUsageDay>;
  /** The most days read in one pass. Default `COST_ROLLUP_DAYS_PER_PASS`. `0` pauses reading; the prune still runs. */
  batch?: number;
  /** 1 to `COST_ROLLUP_MAX_LOOKBACK_DAYS`. Default `COST_ROLLUP_LOOKBACK_DAYS`. */
  lookbackDays?: number;
  /** Default `COST_ROLLUP_SETTLE_MS`. */
  settleMs?: number;
  /** Default `COST_ROLLUP_RETRY_MS`. */
  retryMs?: number;
  /** Default `COST_ROLLUP_READ_TIMEOUT_MS`. */
  readTimeoutMs?: number;
  /** How many months of rows are kept; null keeps them all. Default `BILLING_ROLLUP_RETENTION_MONTHS`. */
  retentionMonths?: number | null;
  /** Default `COST_ROLLUP_PRUNE_BATCH`. */
  pruneBatch?: number;
  /** The instant the pass judges days against. Default the wall clock. */
  now?: () => string;
  /**
   * Called once for each day the pass records, after its rows are written: D-88's serving ceiling
   * reads the teams with usage on it (#3186). A throw is reported as the day's error and changes
   * nothing the pass recorded; the next day is still read.
   */
  onRecorded?: (day: string) => Promise<void>;
  /**
   * #3316: R2 alone for a day. After the days due are read, each read day inside
   * `R2_ANALYTICS_DAYS` that holds no R2 reading (`listCostR2Due`: read before R2 was, or whose R2
   * read failed) has R2 read and added, up to `batch` days, oldest first. A failure ends that part of
   * the pass and leaves the day due, so the next pass asks again; the day's other rows are untouched.
   */
  readR2?: (day: string) => Promise<NonNullable<CloudflareUsageDay['r2']>>;
}

/** What the R2 re-read did in one pass (#3316); `failure` names the day and the error that ended it. */
export interface CostR2SweepReport {
  due: number;
  read: number;
  failed: number;
  failure: string | null;
}

/** What the cost rollup did in one pass (#3316): the request rollup's report, without saturation, and the R2 re-read's. */
export type CostRollupSweepReport = Omit<RequestRollupSweepReport, 'saturated' | 'saturatedDays'> & { r2?: CostR2SweepReport };

/**
 * How the meter-snapshot phase takes a day (#2501). It reads only the directory, in one
 * transaction (`HostAdmin.recordMeterDay`), so opting in with `{}` is enough.
 *
 * A pass takes the snapshot of the UTC day it runs in, unless the day already has one, so the
 * first pass of the day is the one whose reading stands. An attempt that fails writes nothing of
 * the day, records the failure, and the next pass of the same day tries again: there is no outside
 * budget to spare, and the earlier in the day the snapshot is, the closer it is to the day's start.
 * A day no pass managed to take keeps its failed record and no rows; a later day cannot take it.
 * A later pass of a day already taken asks only for rows still outstanding: those of tenants whose
 * readings another store takes (the hosted directory's cut-over tenants, K-68 step 3e).
 */
export interface MeterSnapshotSweepOptions {
  /**
   * How long the snapshot may take, in ms. Past it the attempt counts as failed. It decides what the
   * pass reports, not when the directory finishes: on the hosted directory the failure record waits
   * behind the snapshot's transaction in the same Durable Object, so the pass is held until that
   * ends. A snapshot that commits late still stands, is reported as failed once, and the next pass
   * finds the day taken. Default `METER_SNAPSHOT_TIMEOUT_MS`.
   */
  timeoutMs?: number;
  /** How many months of snapshot rows are kept; null keeps them all. Default `BILLING_ROLLUP_RETENTION_MONTHS`. */
  retentionMonths?: number | null;
  /** Snapshot rows past retention deleted per pass. Default `METER_DAYS_PRUNE_BATCH`. */
  pruneBatch?: number;
  /** The instant the pass snapshots at. Default the wall clock. */
  now?: () => string;
}

/**
 * How the stale-scopes report phase runs (#3313). Like the meter snapshot, it reads only the
 * directory in one transaction (`HostAdmin.recordStaleScopes`), so opting in with `{}` is enough.
 * The first pass of each UTC day takes the day's report; a failed attempt is recorded and the next
 * pass of the day tries again.
 */
export interface StaleScopeSweepOptions extends StaleScopeThresholds {
  /** How long the report may take, in ms. Default `STALE_SCOPES_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** The instant the pass reports at. Default the wall clock. */
  now?: () => string;
}

/** What the stale-scopes report phase did in one pass (#3313). */
export interface StaleScopeSweepReport {
  /** The UTC day this pass reports, or null when the pass's instant was not one. */
  day: string | null;
  /** Whether this pass took the day's report. False on every later pass of the day. */
  taken: boolean;
  /** The day's findings by kind, when this pass took it. */
  findings: Record<StaleScopeFindingKind, number> | null;
  opened: number;
  resolved: number;
  idleJudged: boolean;
  failed: number;
  repeated: number;
  streak: FailingRun | null;
}

/** What the meter-snapshot phase did in one pass (#2501). */
export interface MeterSnapshotSweepReport {
  /** The UTC day this pass snapshots, or null when the pass's instant was not one. */
  day: string | null;
  /** Whether this pass took the day's snapshot. False on every later pass of the day. */
  taken: boolean;
  /** The tenant rows this pass wrote: its snapshot's, or those still outstanding on a day already taken. */
  tenants: number;
  /** Whether this pass's attempt failed (0 or 1), and whether that failure repeated the attempt before it. */
  failed: number;
  repeated: number;
  /**
   * The run of identical failures that stands at the end of this pass: its error, when it began,
   * and how many attempts it holds. Every pass of a day not yet taken makes an attempt, so a
   * standing failure is on the report of every pass it lasts, though it reaches the digest only on
   * the pass its run began. Null once a snapshot is taken, and when no attempt has failed.
   */
  streak: FailingRun | null;
  /** Snapshot rows past retention deleted. */
  pruned: number;
}

/**
 * One scope's orphan-attachment pass as the platform's reach answers it (#2314):
 * - `swept`: the deployment that serves the scope ran the pass, and this is its report;
 * - `refused`: the scope is not one the pass may judge now (a copy, not active, an unsettled copy
 *   in another script, no deployment serves it). A standing condition, counted, never an error;
 * - `unsupported`: the deployment serving the scope was built before the pass existed. Standing
 *   until it is redeployed, counted, never an error.
 * - `unlicensed`: a destructive pass the scope refused because its own storage holds no dry run in
 *   force (#2350): a restore or a carry dropped it, it aged out, or the deployment never recorded
 *   one. The phase runs the dry run in the same visit.
 * A throw is a failure, and lands in `errors`.
 */
export type OrphanAttachmentOutcome =
  | { swept: OrphanSweepReport }
  | { refused: string; reason?: OrphanRefusalReason }
  | { unsupported: string }
  | { unlicensed: string };

/**
 * Why a scope's orphan-attachment visit was refused, as one of a fixed list. The words beside it can name
 * a script or be the deployment's own, so a log line takes only this. `copy-moving` ends when the move
 * settles; `copy-held` is a copy no move settles (kept, retained, stranded), so it stands until staff act.
 */
export type OrphanRefusalReason =
  | 'scope-not-on-record'
  | 'scope-not-active'
  | 'scope-is-a-copy'
  | 'no-app'
  | 'tenant-not-active'
  | 'copy-moving'
  | 'copy-held'
  | 'no-deployment'
  | 'no-version'
  | 'deployment-unreachable'
  | 'deployment-conflict'
  | 'deployment-not-found';

/**
 * How the orphan-attachment phase runs (#2314).
 *
 * It visits each active primary scope at most once in `everyMs`, a day by default, whatever the fleet's
 * size. Time is cut into slots of one pass each (`passEveryMs`), and a round of slots is one longer than
 * `everyMs` needs. A scope's slot in the round follows from its id, so nothing is stored about the last
 * visit, two visits are never less than `everyMs` apart, and each round's visit falls one slot later in
 * the day than the last, so a time of day whose pass never gets here costs a scope one visit, not all.
 *
 * A pass takes the scopes of its slot, at most `batch` of them. A slot holding more takes the next
 * `batch` in id order each round, wrapping, so a fleet past `batch` scopes a slot gets round in more
 * rounds, never with more visits a pass. At the defaults some 2,000 scopes fit one round; 5,000
 * scopes take two or three.
 *
 * `mode: 'delete'` is not enough on its own to delete a scope's bytes. A scope is swept for real
 * only when the admin log holds a DRY-RUN row for it (`sweepOrphanAttachments`, `dryRun: true`)
 * from within `dryRunWindowMs`, and such a row is written only by a dry run that found orphans.
 * Any other scope gets a dry run instead, which writes that row when it finds anything. So every
 * delete follows a recorded report of what the scope's orphans were, in that window.
 *
 * The scope's own storage holds the same rule (#2350), so it holds whoever asks for a pass: a
 * deployment that has it refuses a destructive pass without a dry-run licence of its own, and
 * deletes only ids that dry run listed. Such a refusal (`unlicensed`) gets a dry run in the same
 * visit, counted as `awaitingDryRun`. The admin-log row stays the operator's record, and the
 * licence for a deployment pushed before the scope held one.
 */
export interface OrphanAttachmentSweepOptions {
  /** `'dry-run'` reports and changes nothing; `'delete'` condemns and deletes, per the rule above. */
  mode: 'dry-run' | 'delete';
  /** One scope's pass, reached wherever the scope is served. */
  sweepScopeFn: (tenantId: TenantId, scopeId: ScopeId, opts: { dryRun: boolean }) => Promise<OrphanAttachmentOutcome>;
  /** The most scopes one pass visits. Default {@link ORPHAN_ATTACHMENT_SWEEP_BATCH}. `0` pauses the phase. */
  batch?: number;
  /**
   * The least time between two visits of one scope. Default {@link ORPHAN_ATTACHMENT_SWEEP_EVERY_MS}.
   * `0` visits on every pass, up to `batch`.
   */
  everyMs?: number;
  /**
   * How far apart the host's passes are. Default {@link ORPHAN_ATTACHMENT_PASS_EVERY_MS}, the hosted
   * cron's. A host whose passes come closer together says so, or one slot meets several passes.
   */
  passEveryMs?: number;
  /** How recent a scope's dry-run row must be for a delete. Default {@link ORPHAN_SWEEP_DRY_RUN_WINDOW_MS}. */
  dryRunWindowMs?: number;
  /**
   * The instant the pass's slot and the dry-run window are judged against. Default the wall clock. A
   * host whose pass can start late gives the time it was due, so no two passes share a slot.
   */
  now?: () => string;
  /**
   * K-69 (#3540): who visits the scopes, in place of the pass. Set, the phase still takes its window
   * exactly as it would visit it and hands those scopes to the owner instead, so each is swept by its
   * tenant's alarm ({@link visitOrphanAttachmentScope}, the visit the pass makes). Nothing is recorded
   * for a scope handed over: its slot comes round again, which is the check. Unset, the pass visits, as
   * before.
   */
  owner?: OrphanAttachmentOwner;
}

/** K-69 (#3540): who sweeps the scopes the orphan-attachment phase takes, when the pass does not. */
export interface OrphanAttachmentOwner {
  /**
   * Make each scope's visit due on its owner, now, and answer the tenants whose owner could not be
   * reached (logged by the owner). Their scopes count as not handed over: each is an
   * `attachment-sweep` error of this pass, and its slot comes round again. A throw reads as
   * every tenant in `scopes` failing.
   */
  handOver(scopes: readonly Scope[]): Promise<{ failedTenants: readonly string[] }>;
}

/** The orphan-attachment phase's per-pass bound when `batch` is unset (#2314). */
export const ORPHAN_ATTACHMENT_SWEEP_BATCH = 25;

/** The least time between two visits of one scope when `everyMs` is unset: a day. */
export const ORPHAN_ATTACHMENT_SWEEP_EVERY_MS = 86_400_000;

/** How far apart passes are taken to be when `passEveryMs` is unset: the hosted cron's quarter hour. */
export const ORPHAN_ATTACHMENT_PASS_EVERY_MS = 15 * 60_000;

/**
 * How recent a scope's dry-run row must be before a pass deletes its bytes, by default (#2314). The
 * scope's own licence (#2350) is in force for the same window.
 */
export { ORPHAN_SWEEP_DRY_RUN_WINDOW_MS };

/** How many scope ids each standing-condition count of the report carries; the count stays exact. */
const ORPHAN_ATTACHMENT_REPORTED_IDS = 50;

/** What the orphan-attachment phase did in one pass (#2314). */
export interface OrphanAttachmentSweepReport {
  mode: 'dry-run' | 'delete';
  /** Active primary scopes the phase could visit. Always `visited + deferred`. */
  eligible: number;
  /** Of those, the ones in this pass's window. */
  visited: number;
  /** Of those, the ones left to another pass: not their slot, or past this pass's `batch`. */
  deferred: number;
  /** Passes run, by kind: a dry run, and a real one. */
  dryRuns: number;
  deletes: number;
  /**
   * Delete-mode scopes given a dry run because the log held no recent dry-run row for them, or
   * because the scope's own storage held no dry-run licence (#2350).
   */
  awaitingDryRun: number;
  /** Passes whose deployment holds no attachment store for the tenant (`bucket: 'none'`). */
  noStore: { count: number; scopeIds: string[] };
  /** Passes the restore fence held. */
  fenced: number;
  /**
   * Destructive passes that deleted objects but could not take them out of the scope's dry-run
   * licence (#2350). The deletes stand and the admin-log row names them; never an error.
   */
  consumeFailed: number;
  /** Orphans found, and objects deleted, summed over the passes. */
  orphans: number;
  deleted: number;
  /** Scopes the pass may not judge now. Standing, never an error. */
  refused: { count: number; scopeIds: string[] };
  /** Scopes whose deployment predates the pass. Standing, never an error. */
  unsupported: { count: number; scopeIds: string[] };
  /** K-69 (#3540): of `visited`, the scopes handed to their {@link OrphanAttachmentOwner}. Absent without one. */
  handedOver?: number;
}

/** One pass of the access-log drain (K-24, control-plane.md §4.4). */
/** What one pass drained, across every scope it reached. */
export interface EventDrainReport {
  /** Scopes that had at least one undrained event and were shipped. */
  scopes: number;
  /** Events handed to the sink and confirmed durable. */
  shipped: number;
  /**
   * Scopes whose batch filled the budget — more remains, and the next tick takes
   * it. Reported rather than looped, so one busy scope cannot starve the pass.
   */
  incomplete: number;
  /**
   * Undrained rows a scope's read stepped over because they would not decode (#1636), plus
   * any event this sweep refused itself because the published `drainedEvent` schema did not
   * accept it (#1641 — what an older vertical, which does not validate, can still send),
   * one entry per scope that had any — ABSENT when no scope did.
   *
   * These rows are never shipped and never stamped: the lake is append-only, so a row
   * built from stand-ins could not be taken back, and the stamp is the only record of
   * what left. So they are missing from the lake for as long as they stay undecodable,
   * and every pass reads them again and reports them again. The event is still in
   * Tier 1, where `readHistory` returns it with a `decodeError`.
   *
   * Not an `errors` entry: nothing about this pass failed, and the failure digest mails
   * every error — a standing condition would be re-sent on every tick.
   */
  skipped?: EventDrainSkipped[];
  /**
   * Active scopes whose deployment answered that it does not hold them (#2544): nothing to read, and
   * nothing a retry changes. ABSENT when none did. A standing condition, so not an `errors` entry
   * (the digest would mail it on every tick); said in the log line on every pass it lasts.
   * `expiringFork` marks a fork that carries an expiry, as the pass listed it: its condition ends there.
   */
  notHeld?: { tenantId: TenantId; scopeId: ScopeId; expiringFork?: true }[];
  /** Outbox rows the pass pruned once retention ran out (#1334). ABSENT when none were. */
  pruned?: number;
  /**
   * K-69: what the phase found in check mode (`eventDrainCheck`). `held`: scopes whose unshipped
   * events were all younger than the grace, left to their own wake (`heldEvents` of them, at most a
   * batch per scope). `rescued`: scopes with an older one, shipped here because their wake did not
   * come. ABSENT outside check mode.
   */
  check?: { held: number; heldEvents: number; rescued: number };
  /**
   * A6 (#3472): scopes whose shipment this phase handed to their owner (`eventDrainDelegate`) and
   * shipped nothing for. ABSENT when none were.
   */
  delegated?: number;
  /**
   * #4364: scopes whose events another runner is still shipping (`eventDrainBacklog`), so the pass
   * shipped nothing for them. ABSENT when none.
   */
  backlogRunning?: number;
  /**
   * #4364: how far behind the worst scope with more waiting is (`incomplete` or `backlogRunning`):
   * its events up to about this instant have shipped, and later ones are still waiting. Read off the batch in hand, so it costs no read. ABSENT when
   * no scope has more waiting.
   */
  behindSince?: string;
  /**
   * Scopes whose deployment cannot prune yet: it predates the verb (#1334), so their drained rows
   * stay until it is redeployed. ABSENT when none. Not an error: nothing failed, and nothing is lost.
   */
  pruneUnsupported?: number;
}

/** The hour's first pass, of the four that run in it. */
const isFirstPassOfHour = (nowMs: number): boolean => new Date(nowMs).getUTCMinutes() < 15;

/** The day's one pass that looks at the text of old mail failures (`clearMailFailureText`, which says when this goes). */
const isMailFailurePass = (nowMs: number): boolean => new Date(nowMs).getUTCHours() === 3 && isFirstPassOfHour(nowMs);

/** One scope's share of `EventDrainReport.skipped`. */
export interface EventDrainSkipped {
  tenantId: TenantId;
  scopeId: ScopeId;
  /** Exact. */
  count: number;
  /** The first of them, oldest first; capped (`UNDRAINED_SKIPPED_IDS`), so `count` may be larger. */
  eventIds: string[];
}

/** What the phase tells `CrossVerticalReach.candidates` (#1705 PR 2). */
export interface CandidatesHint {
  /** Only this producer's edges run on this pass (the router kick). */
  from?: string;
  /**
   * Report a unit the narrowing could not judge, and the scopes it kept as candidates for it.
   * Such a scope answering that it imports nothing is an answer, not a disagreement.
   */
  doubt?(unit: string, reason: string, scopeIds: readonly ScopeId[]): void;
  /**
   * Report scopes the narrowing KNOWS import (their running code declares it). A candidate
   * reported here that answers "imports nothing" disagrees with the registry, and is a failed
   * edge. A candidate not reported (a superset `candidates`, which the contract allows, or a
   * doubtful one) answering "nothing" has simply answered.
   */
  known?(scopeIds: readonly ScopeId[]): void;
}

/** How the cross-vertical phase reaches the two scopes of an edge (#1705). */
export interface CrossVerticalReach {
  /**
   * The listed scopes whose RUNNING code may import anything, found WITHOUT opening one.
   *
   * This is what keeps the phase off the fleet. It runs on a cron over every active scope,
   * and each per-scope call is a Durable Object wake (plus an `/internal` hop on the hosted
   * path). Asking every scope "do you import?" would be O(fleet) calls per tick even with no
   * edge anywhere. The answer is a code fact: a module declares `consumes: [{ from }]`, and a
   * push carries it in the version's permission registry (`imports`). So it is read where the
   * code is described, never from the scope. A scope this drops is never called.
   *
   * Optional. Absent, the default applies: this host's own registered modules
   * (`ScopeHost.registeredImports`). A host that imports nothing gets no candidates; one that
   * does gets every listed scope, which is right where one host is the deployment for all of
   * them (a self-host). The control plane passes the registry's answer per scope.
   *
   * `hint.from` is set when only one producer's edges are being run (the router kick,
   * `runCrossVerticalFrom`): a scope whose code imports nothing from that vertical may then be
   * dropped too. Ignoring the hint is correct, only dearer: an edge from another producer is
   * never run on such a pass anyway. `hint.doubt` is how a narrowing reports a unit it could not
   * judge and so kept (a version whose manifest the registry cannot read). The phase records a
   * failed `vertical-events` sweep-run row for it.
   */
  candidates?(scopes: readonly Scope[], hint?: CandidatesHint): Promise<readonly Scope[]> | readonly Scope[];
  /** The consumer's running imports and its watermark per producer. */
  importState(tenantId: TenantId, scopeId: ScopeId): Promise<ImportState>;
  /** The producer's release after a watermark, decided by the producer's own code. */
  readExports(tenantId: TenantId, scopeId: ScopeId, input: ExportReadInput): Promise<ExportedBatch>;
  /** Hand a batch to the consumer, which applies it under its watermark's compare-and-set. */
  deliver(tenantId: TenantId, scopeId: ScopeId, batch: ImportBatch): Promise<ImportResult>;
}

export interface CrossVerticalOptions {
  /**
   * How the two sides are reached. Defaults to this host's own verbs: `admin.importState`,
   * `admin.readExportedEvents` and `deliverToPeer`. That is right when one host serves both
   * scopes. Overridden where they live in different deployments: the control plane reaches
   * each over `/internal`, and a two-deployment dev setup routes by scope.
   */
  reach?: CrossVerticalReach;
  /** Events one edge moves per pass, at most. Default 200. */
  budget?: number;
  /**
   * Consumer scopes one pass visits, at most. Default {@link CROSS_VERTICAL_CONSUMERS_PER_PASS}.
   * The rest are `deferred` to the next pass, not dropped: their watermarks hold, and their
   * producers' outboxes keep the backlog. The window starts at a random point and wraps, the
   * provision reconcile's rule (#1653), so consumers that fail on every pass cannot hold the
   * same slots forever. `0` visits none, which makes it the pause switch.
   */
  maxConsumers?: number;
  /** Where the window starts, in [0, 1). `Math.random` unless given, and injectable to test fairness. */
  rng?: () => number;
}

/**
 * How many consumer scopes one pass of the cross-vertical phase visits, by default (#1705).
 *
 * Per visited consumer a pass costs one `importState` call, then per source it imports from,
 * one `readExportedEvents` on the producer and, only when something is new, one `deliverToPeer`.
 * Each call is one Durable Object round trip, plus an `/internal` hop when hosted. So a pass
 * is bounded by `maxConsumers × (1 + 2 × sources)` scope calls, and with no candidates it
 * makes none.
 */
export const CROSS_VERTICAL_CONSUMERS_PER_PASS = 100;

/**
 * One edge's pass (#1705).
 *
 * - `delivered`: a batch was applied (its events delivered, dead-lettered or withheld).
 * - `idle`: nothing new since the watermark.
 * - `paused`: one side refused the other. The producer's principal check or the consumer's
 *   door answered no, so nothing moved and the backlog waits in the producer's outbox.
 * - `unresolved`: the platform could not name both ends. The producer is not installed in
 *   the tenant, the consumer is not its app's home scope there, or an app has several installs there and its home scope is not active.
 * - `stale`: the consumer's watermark moved under this pass, and the batch was refused.
 * - `failed`: a transport or host error. Also in `errors`.
 */
export interface CrossVerticalEdge {
  tenantId: TenantId;
  consumer: { scopeId: ScopeId; vertical: string };
  producer: { vertical: string; scopeId: ScopeId | null };
  state: 'delivered' | 'idle' | 'paused' | 'unresolved' | 'stale' | 'failed';
  delivered: number;
  deadLettered: number;
  withheld: number;
  duplicates: number;
  /** The sentence a person reads. Set on every state but `delivered` and `idle`. */
  reason?: string;
  /** On a `failed` edge: the status and the code the failure carried, or that `reason` is written here. */
  failure?: FailureFacts;
  /** Types the consumer imports that the producer does not export (reported, not paused). */
  unexported?: WantedEvent[];
  /** The producer had more than one batch waiting. The next pass takes the rest. */
  more?: boolean;
}

export interface CrossVerticalReport {
  edges: CrossVerticalEdge[];
  delivered: number;
  withheld: number;
  paused: number;
  unresolved: number;
  /** Scopes whose running code may import, per `candidates`: the only ones any pass calls. */
  candidates: number;
  /** Candidates past this pass's `maxConsumers`, left for the next pass. */
  deferred: number;
}

export interface AccessLogSweepReport {
  /** Rows handed to the sink and confirmed durable. */
  shipped: number;
  /** Rows released as shipped, which leave the directory in the same write. Below `shipped` only on a re-run. */
  marked: number;
  /** Shipped rows deleted from the directory this pass: `marked`, plus rows an earlier release stamped. */
  pruned: number;
  /** Where the batch landed, as the sink reported it. Null when nothing shipped. */
  ref: string | null;
}

/** One scope's share of `PlatformSweepReport.platformRequestUnsettleable` (#1637). */
export interface PlatformRequestUnsettleable {
  tenantId: TenantId;
  scopeId: ScopeId;
  /** Exact. */
  count: number;
  /** The stored ids, as text (`null` for SQL NULL); capped by the drain, so `count` may be larger. */
  ids: (string | null)[];
}

/**
 * Platform-intent drain counts, summed across scopes in one pass. A scope the pass drains twice,
 * once more after its schedules enqueued requests (#2431), adds what each drain did, while
 * `pending` and `unsettleable` are its later drain's: they describe the queue the pass leaves. A
 * later drain that reached no deployment, or threw, leaves the earlier one's figures standing,
 * and is counted in `unreachable`, or recorded in `errors`, as a first drain would be.
 */
export interface PlatformRequestDrainTotals {
  /** Active scopes that had at least one intent drained. */
  scopes: number;
  /** Intents seen across all scopes. One a scope's first drain left pending is seen again by its second. */
  drained: number;
  /** Executed successfully. */
  done: number;
  /** Terminally failed (unknown kind, or a handler that gave up). */
  failed: number;
  /** Left pending for a later drain (transient failure). */
  pending: number;
  /**
   * Active scopes the phase stepped over because their migration failed this pass (#1840).
   * Their queues are not in the counts above.
   */
  skipped: number;
  /**
   * Active scopes whose drain reported it could reach no deployment for them (#1840) — the
   * drain fn returned `unreachable: true`. Their queues are not in the counts above either. A
   * scope whose second drain (#2431) reached none counts here too: its figures above are its
   * first drain's, without what its schedules enqueued after it.
   */
  unreachable: number;
  /**
   * Pending intents a drain could neither run nor settle, because the stored id of a row whose
   * identity did not decode is not an id (#1637). They stay pending, so every pass counts them
   * again until the row is repaired. Not in `drained`.
   */
  unsettleable: number;
}

/** What `drainPlatformRequestsFn` reports for one scope. */
export type PlatformRequestDrain = Awaited<ReturnType<NonNullable<PlatformSweepOptions['drainPlatformRequestsFn']>>>;

/**
 * Fold one scope's platform-intent drain into the pass's totals — the one place a drain's answer
 * is read, unreachable included.
 *
 * `earlier` is the same scope's drain from earlier in the pass, when the schedule phase drains it
 * again (#2431). That second drain skipped every intent the first one tried, so its counts are
 * new intents only and add to the first's; only `unsettleable`, which every listing reports
 * whole, gives way to the later answer. A second drain that reached no deployment changes no
 * count — the first drain reached the scope and is already counted — and lands in `errors`,
 * since what the schedules just enqueued is then missing from the totals.
 */
function tallyPlatformDrain(report: PlatformSweepReport, s: Scope, r: PlatformRequestDrain, earlier?: PlatformRequestDrain): void {
  const totals = report.platformRequestTotals;
  if (r.unreachable && earlier) {
    report.errors.push({
      kind: 'platform-request',
      id: s.id,
      error: 'the second drain of this pass reached no deployment; what the schedules enqueued waits for the next pass',
      own: true,
    });
    return;
  }
  if (r.unreachable) totals.unreachable += 1;
  if (r.drained > 0 && !earlier?.drained) totals.scopes += 1;
  totals.drained += r.drained;
  totals.done += r.done;
  totals.failed += r.failed;
  totals.pending += r.pending;
  totals.unsettleable += (r.unsettleable?.count ?? 0) - (earlier?.unsettleable?.count ?? 0);
  if (!earlier) {
    if (r.unsettleable) {
      (report.platformRequestUnsettleable ??= []).push({ tenantId: s.tenantId, scopeId: s.id, ...r.unsettleable });
    }
    return;
  }
  const listed = (report.platformRequestUnsettleable ?? []).filter((u) => u.scopeId !== s.id);
  if (r.unsettleable) listed.push({ tenantId: s.tenantId, scopeId: s.id, ...r.unsettleable });
  if (listed.length > 0) report.platformRequestUnsettleable = listed;
  else delete report.platformRequestUnsettleable;
}

/**
 * One pass of the platform's scheduled work: drain every active scope's due
 * executor deliveries, then reconcile every live connection against its provider.
 *
 * This is the SCHEDULER'S UNIT OF WORK — a Cloudflare cron, a Durable Object
 * alarm, or a node timer calls it; it holds no timer itself (see
 * `startPlatformSweeper`, and docs/architecture/scheduler.md). Both halves are code
 * that landed but had no caller: `drainDue` (the retry driver) and the
 * connectors' reconcile sweeps.
 *
 * Robust because a scheduled pass must be: bounded concurrency, so one slow
 * provider cannot delay the fleet, and a failure on any one scope or connection
 * is recorded in the report and stepped over — never allowed to sink the pass.
 *
 * Provider-agnostic: connections are discovered via `listConnections` and
 * dispatched to `sweepers[provider]`, so this imports no connector. A connection
 * whose provider has no sweeper, or that is revoked, is skipped (and counted),
 * not an error.
 */
/**
 * The batch options that reach a SQL `LIMIT` unnormalized (#1632), checked before any phase runs
 * — so a misconfigured pass is refused whole, rather than one phase deleting without a bound.
 * `eventDrainBatch` and the cross-vertical budget are not here: their phases normalize an
 * invalid value to the default by design, and say why where they do it.
 */
function assertSweepBatches(options: PlatformSweepOptions): void {
  if (options.telemetryBatch !== undefined) assertRowLimit('telemetryBatch', options.telemetryBatch);
  if (options.accessLogBatch !== undefined) assertRowLimit('accessLogBatch', options.accessLogBatch);
  if (options.accessLogBatchesPerPass !== undefined) assertRowLimit('accessLogBatchesPerPass', options.accessLogBatchesPerPass);
  const gauge = options.storageGauge;
  if (gauge?.pruneBatch !== undefined) assertRowLimit('storageGauge.pruneBatch', gauge.pruneBatch);
  // `0` is a pause, so the sample batch is a non-negative integer rather than a row limit.
  if (gauge?.batch !== undefined && !(Number.isInteger(gauge.batch) && gauge.batch >= 0)) {
    throw substratError('validation_failed', `storageGauge.batch must be a non-negative integer, got ${String(gauge.batch)}`);
  }
  const rollup = options.requestRollup;
  if (rollup?.pruneBatch !== undefined) assertRowLimit('requestRollup.pruneBatch', rollup.pruneBatch);
  if (rollup?.batch !== undefined && !(Number.isInteger(rollup.batch) && rollup.batch >= 0)) {
    throw substratError('validation_failed', `requestRollup.batch must be a non-negative integer, got ${String(rollup.batch)}`);
  }
  if (rollup?.retentionMonths !== undefined) assertBillingRetention('requestRollup.retentionMonths', rollup.retentionMonths);
  // Each of these corrupts the kept history silently rather than failing: a lookback past what
  // Analytics Engine keeps records aged-out days as days without traffic, and a negative settle
  // reads the open day and freezes it. So they are refused here, before anything is read.
  const lookback = rollup?.lookbackDays;
  if (lookback !== undefined && !(Number.isInteger(lookback) && lookback >= 1 && lookback <= REQUEST_ROLLUP_MAX_LOOKBACK_DAYS)) {
    throw substratError(
      'validation_failed',
      `requestRollup.lookbackDays must be a whole number of days from 1 to ${REQUEST_ROLLUP_MAX_LOOKBACK_DAYS}, got ${String(lookback)}`,
    );
  }
  for (const name of ['settleMs', 'retryMs'] as const) {
    const ms = rollup?.[name];
    if (ms !== undefined && !(Number.isFinite(ms) && ms >= 0)) {
      throw substratError('validation_failed', `requestRollup.${name} must be a non-negative number of ms, got ${String(ms)}`);
    }
  }
  if (rollup?.readTimeoutMs !== undefined) assertPositiveMs('requestRollup.readTimeoutMs', rollup.readTimeoutMs);
  const costs = options.cloudflareCosts;
  if (costs?.pruneBatch !== undefined) assertRowLimit('cloudflareCosts.pruneBatch', costs.pruneBatch);
  if (costs?.batch !== undefined && !(Number.isInteger(costs.batch) && costs.batch >= 0)) {
    throw substratError('validation_failed', `cloudflareCosts.batch must be a non-negative integer, got ${String(costs.batch)}`);
  }
  if (costs?.retentionMonths !== undefined) assertBillingRetention('cloudflareCosts.retentionMonths', costs.retentionMonths);
  const costLookback = costs?.lookbackDays;
  if (costLookback !== undefined && !(Number.isInteger(costLookback) && costLookback >= 1 && costLookback <= COST_ROLLUP_MAX_LOOKBACK_DAYS)) {
    throw substratError(
      'validation_failed',
      `cloudflareCosts.lookbackDays must be a whole number of days from 1 to ${COST_ROLLUP_MAX_LOOKBACK_DAYS}, got ${String(costLookback)}`,
    );
  }
  for (const name of ['settleMs', 'retryMs'] as const) {
    const ms = costs?.[name];
    if (ms !== undefined && !(Number.isFinite(ms) && ms >= 0)) {
      throw substratError('validation_failed', `cloudflareCosts.${name} must be a non-negative number of ms, got ${String(ms)}`);
    }
  }
  if (costs?.readTimeoutMs !== undefined) assertPositiveMs('cloudflareCosts.readTimeoutMs', costs.readTimeoutMs);
  const objectsBatch = options.scopeObjects?.batch;
  if (objectsBatch !== undefined) assertRowLimit('scopeObjects.batch', objectsBatch);
  const snapshot = options.meterSnapshot;
  if (snapshot?.pruneBatch !== undefined) assertRowLimit('meterSnapshot.pruneBatch', snapshot.pruneBatch);
  if (snapshot?.retentionMonths !== undefined) assertBillingRetention('meterSnapshot.retentionMonths', snapshot.retentionMonths);
  if (snapshot?.timeoutMs !== undefined) assertPositiveMs('meterSnapshot.timeoutMs', snapshot.timeoutMs);
  const stale = options.staleScopes;
  if (stale?.timeoutMs !== undefined) assertPositiveMs('staleScopes.timeoutMs', stale.timeoutMs);
  if (stale?.idleAfterDays !== undefined) assertIdleDays('staleScopes.idleAfterDays', stale.idleAfterDays);
  const orphans = options.orphanAttachments;
  if (orphans?.batch !== undefined && !(Number.isInteger(orphans.batch) && orphans.batch >= 0)) {
    throw substratError('validation_failed', `orphanAttachments.batch must be a non-negative integer, got ${String(orphans.batch)}`);
  }
  if (orphans?.everyMs !== undefined && !(Number.isFinite(orphans.everyMs) && orphans.everyMs >= 0)) {
    throw substratError('validation_failed', `orphanAttachments.everyMs must be a non-negative number of ms, got ${String(orphans.everyMs)}`);
  }
  if (orphans?.passEveryMs !== undefined) assertPositiveMs('orphanAttachments.passEveryMs', orphans.passEveryMs);
  if (orphans && orphans.mode !== 'dry-run' && orphans.mode !== 'delete') {
    throw substratError('validation_failed', `orphanAttachments.mode must be 'dry-run' or 'delete', got ${String(orphans.mode)}`);
  }
}

/** A billing retention option, refused unless `billingRollupHorizon` takes it. */
function assertBillingRetention(name: string, months: number | null): void {
  try {
    billingRollupHorizon(0, months);
  } catch (err) {
    throw substratError('validation_failed', `${name}: ${message(err)}`);
  }
}

/** A deadline option, refused unless it is a positive, finite number of ms. */
function assertPositiveMs(name: string, ms: number): void {
  if (!(Number.isFinite(ms) && ms > 0)) {
    throw substratError('validation_failed', `${name} must be a positive number of ms, got ${String(ms)}`);
  }
}

/**
 * How many unreadable directory rows one pass names before it only says there are more: the
 * sweep's `errors`, and the hostname reconcile's `unreadableScopes`, so each pass's report stays
 * bounded however many rows a directory holds.
 */
export const UNREADABLE_SCOPE_ROWS_NAMED = 20;

/** How a pass reads the directory's scopes: `listScopes`'s rows, minus any it cannot read. */
type ScopeReader = (filter?: ScopeFilter) => Promise<Scope[]>;

/**
 * The scope read every fleet-wide phase of one pass shares. One row that does not parse used to
 * throw out of `listScopes` for the whole list, and since no phase reads the directory inside a
 * try, out of the pass: every phase after it went unrun until the row was fixed by hand. Read
 * through `listScopesReadable`, the row is stepped over, and named in `errors` ONCE per pass
 * however many phases met it, by its id and the fields that failed, never their values. At most
 * `UNREADABLE_SCOPE_ROWS_NAMED` are named, then one line says there are more. A host that
 * predates `listScopesReadable` is read through `listScopes`, strict as before.
 */
function scopeReaderFor(admin: HostAdmin, actor: PlatformActorId, report: Pick<PlatformSweepReport, 'errors'>): ScopeReader {
  const readable = admin.listScopesReadable?.bind(admin);
  if (!readable) return (filter) => admin.listScopes(actor, filter);
  const named = new Set<string>();
  let capped = false;
  return async (filter) => {
    const { scopes, unreadable } = await readable(actor, filter);
    for (const row of unreadable) {
      if (capped) break;
      if (named.has(row.scopeId)) continue;
      if (named.size < UNREADABLE_SCOPE_ROWS_NAMED) {
        named.add(row.scopeId);
        report.errors.push({
          kind: 'scope-row',
          id: row.scopeId,
          error: `the directory row of tenant ${row.tenantId} does not read as a scope (${row.fields.join(', ')}); stepped over this pass`,
          own: true,
        });
      } else {
        capped = true;
        report.errors.push({
          kind: 'scope-row',
          id: '*',
          error: `more than ${UNREADABLE_SCOPE_ROWS_NAMED} directory rows do not read as a scope; only the first ${UNREADABLE_SCOPE_ROWS_NAMED} are named this pass`,
          own: true,
        });
      }
    }
    return scopes;
  };
}

/** `read`, minus every scope of a vertical in `servedElsewhere` (#1343 phase 2). */
function servedHereOnly(read: ScopeReader, servedElsewhere: readonly string[] | undefined): ScopeReader {
  if (!servedElsewhere?.length) return read;
  const elsewhere = new Set(servedElsewhere);
  return async (filter) => (await read(filter)).filter((s) => s.vertical == null || !elsewhere.has(s.vertical));
}

export async function runPlatformSweep(
  host: ScopeHost,
  options: PlatformSweepOptions,
): Promise<PlatformSweepReport> {
  // K-73 (amends K-24; #3326): the pass's own reads are bookkeeping, recorded as one summary row
  // for the pass rather than one row each. Nested inside a caller's summary (the hosted scheduled
  // handler opens one around its whole pass), this only adds a level; the row is the caller's.
  await host.admin.summarizeAccess?.(options.actor);
  try {
    return await runPlatformSweepPass(host, options);
  } finally {
    await host.admin.flushAccessSummary?.(options.actor).catch((err: unknown) => {
      console.error(`platform sweep: the access summary could not be written: ${err instanceof Error ? err.message : String(err)}`);
    });
  }
}

async function runPlatformSweepPass(
  host: ScopeHost,
  options: PlatformSweepOptions,
): Promise<PlatformSweepReport> {
  assertSweepBatches(options);
  assertConnectorSweepOptions(options);
  const concurrency = options.concurrency ?? 8;
  const report: PlatformSweepReport = {
    scopesDrained: 0,
    drainTotals: { attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 },
    connectionsSwept: 0,
    connectionLandings: options.connectionLandings ? { granted: 0, bound: 0, failed: 0 } : null,
    connectionsSkipped: 0,
    connectionsPaused: 0,
    connectionsBackingOff: 0,
    snapshotsReaped: 0,
    archivedScopesReaped: 0,
    tenantsReaped: 0,
    reapsHandedOver: null,
    platformRequestTotals: { scopes: 0, drained: 0, done: 0, failed: 0, pending: 0, skipped: 0, unreachable: 0, unsettleable: 0 },
    provisionReconcile: null,
    migrations: null,
    schedules: null,
    accessLog: null,
    eventDrain: null,
    crossVertical: null,
    telemetry: null,
    findings: null,
    storage: null,
    orphanAttachments: null,
    requestRollup: null,
    scopeObjects: null,
    cloudflareCosts: null,
    meterSnapshot: null,
    staleScopes: null,
    errors: [],
  };
  // Every fleet-wide read of the directory below goes through this, so one unreadable row is
  // stepped over by each phase and named once, and a scope served elsewhere (#1343) is never
  // met. The tenant reap does not: see there.
  const listScopes = servedHereOnly(scopeReaderFor(host.admin, options.actor, report), options.servedElsewhere);

  // -- migration reconciliation (kernel-design §5.3, #49) ---------------------
  // FIRST, deliberately: `drainDue` wakes scopes (and wake migrates lazily), so
  // running this phase after it would mean every failed scope gets its attempt
  // counted twice per pass — once here, once as a drain error. Feature-detected
  // so a fake or pre-#49 host degrades to `migrations: null`, never a crash.
  //
  // The scopes this phase leaves in a FAILED state are skipped by the drain
  // phase below: they fail closed, so draining them would only re-throw the
  // same migration error as noise and advance the attempt counter a second time.
  const failedThisPass = new Set<string>();
  if (
    options.reconcileMigrations !== false &&
    typeof host.migrateScope === 'function' &&
    typeof host.migrationFrontier === 'function'
  ) {
    const frontier = host.migrationFrontier();
    const flagThreshold = options.migrationFlagThreshold ?? MIGRATION_FLAG_THRESHOLD;
    const retry = {
      maxAttempts: Number.MAX_SAFE_INTEGER, // no give-up: recovery is a patched forward release
      baseDelayMs: options.migrationBackoff?.baseDelayMs ?? 60_000,
      maxDelayMs: options.migrationBackoff?.maxDelayMs ?? 3_600_000,
    };
    const now = new Date().toISOString();
    // `provisioning` included: a scope stuck there because its migration failed
    // is precisely a straggler (the pure adapter's getScope makes the same call).
    const listed = await listScopes({ status: ['active', 'provisioning'] });
    const fleet = migrationFleet(listed);

    // Due = behind and never-failed (wake it — that IS the sweep's job), or
    // failed with its backoff window elapsed. A failed scope inside its window
    // is deferred, not forgotten: it stays in the report as `failed`.
    const due: Scope[] = [];
    let deferred = 0;
    for (const s of fleet) {
      const state = scopeMigrationState(s, frontier);
      if (state === 'migrated') continue;
      const failure = s.migrationFailure;
      if (
        failure &&
        backoffAt(failure.attempts, retry, new Date(failure.lastAttemptAt)) > now
      ) {
        deferred += 1;
        continue;
      }
      due.push(s);
    }

    // Attempt each due straggler, then report progress over a SHADOW fleet that
    // reflects this pass's outcomes — computed by the same `migrationProgress`
    // the ops view uses, so the two shapes cannot drift. The shadow is the
    // pass's honest summary; the next pass re-reads the directory for truth.
    const after = new Map<string, Scope>(fleet.map((s) => [s.id, s]));
    let attempted = 0;
    let repaired = 0;
    let noops = 0;
    await mapBounded(due, concurrency, async (s) => {
      attempted += 1;
      try {
        const outcome = await host.migrateScope(s.tenantId, s.id);
        if (outcome.status === 'migrated') {
          repaired += 1;
          after.set(s.id, { ...s, schemaVersion: outcome.schemaVersion, migrationFailure: null });
        } else if (outcome.status === 'failed') {
          after.set(s.id, {
            ...s,
            migrationFailure: {
              version: outcome.failure.version,
              error: outcome.failure.error,
              attempts: (s.migrationFailure?.attempts ?? 0) + 1,
              lastAttemptAt: instant.parse(now),
            },
          });
        } else {
          // noop: this host had nothing pending for the scope — its modules run
          // in another deployment. State untouched, classification unchanged.
          noops += 1;
        }
      } catch (err) {
        // A throw is transport/gating trouble (DO unreachable, K-3 mismatch),
        // not a migration verdict — recorded and stepped over like every unit.
        report.errors.push({ kind: 'migrate', id: s.id, ...thrown(err) });
      }
    });

    const progress = migrationProgress(frontier, [...after.values()], { flagThreshold });
    // A frontier of 0 (the hosted control plane, which runs no modules) reads every scope with no
    // recorded failure as migrated, so there are no figures to report. Recorded failures are still
    // retried above: a host whose modules declare only derived migrations has a frontier of 0 too.
    if (frontier.total > 0) report.migrations = { ...progress, attempted, repaired, deferred, noops };
    // From the shadow fleet, not `progress.stragglers` — that list is capped.
    for (const s of after.values()) {
      if (scopeMigrationState(s, frontier) === 'failed') failedThisPass.add(s.id);
    }
    const flagged = progress.stragglers.filter((f) => f.flagged);
    if (flagged.length > 0 && options.onMigrationsFlagged) {
      try {
        options.onMigrationsFlagged(flagged);
      } catch (err) {
        report.errors.push({ kind: 'migrate', id: 'onMigrationsFlagged', ...thrown(err) });
      }
    }
  }

  // #1524: the scopes this pass woke, which are the only ones the storage-gauge phase may
  // read. On the hosted plane the executor drain runs on the control plane's own host, whose
  // namespace is a placeholder, so the platform-intent drain is what reaches the vertical's DO
  // and is the phase that counts whenever it is configured.
  const reachedThisPass = new Map<string, Scope>();
  // The scopes the intent phase left to the net: the gauge reads them when due, since no drain wakes them.
  const leftThisPass = new Map<string, Scope>();
  const viaPlatformDrain = Boolean(options.drainPlatformRequestsFn);

  if (options.drainRetries !== false) {
    const scopes = await listScopes({ status: 'active' });
    await mapBounded(scopes, concurrency, async (s) => {
      if (failedThisPass.has(s.id)) return; // fails closed — draining is only noise
      try {
        const r = await host.drainDue(s.tenantId, s.id);
        if (!viaPlatformDrain) reachedThisPass.set(s.id, s);
        report.scopesDrained += 1;
        report.drainTotals.attempted += r.attempted;
        report.drainTotals.delivered += r.delivered;
        report.drainTotals.retrying += r.retrying;
        report.drainTotals.deadLettered += r.deadLettered;
      } catch (err) {
        report.errors.push({ kind: 'drain', id: s.id, ...thrown(err) });
      }
    });
  }

  // Platform-intent drain (platform-intents.md): pull + execute each active scope's pending
  // intents. Injected because the kernel can't reach a vertical's DO (§ the control plane supplies
  // a fn that goes over the vertical's /internal surface). Skips scopes whose migration failed this
  // pass — draining a fail-closed scope is only noise, exactly like the executor drain above.
  // #2431: each scope this phase reached, with what its drain said, for the schedule phase's
  // second drain of a scope whose schedules enqueued requests.
  const drainedThisPass = new Map<string, PlatformRequestDrain>();
  const drain = options.drainPlatformRequestsFn;
  let gaugeTried: ReadonlyMap<string, string> | undefined;
  // The canary's scopes (see `netCanaryOf`): the gauge reads each its drain reached and records a declined attempt for the rest.
  const canaryScopes = new Map<string, Scope>();
  /** Why a scope's drain did not reach it, for that declined attempt. */
  const unreachedFor = new Map<string, ScopeVisitFailure>();
  if (drain) {
    const scopes = await listScopes({ status: 'active' });
    let leftToNet = options.platformRequestsLeftToNet;
    if (leftToNet) {
      const canary = await netCanaryOf(host.admin, options, scopes.filter((s) => !failedThisPass.has(s.id) && leftToNet!(s)));
      if ('fellBack' in canary) {
        report.platformRequestNetFellBack = canary.fellBack;
        leftToNet = undefined;
      } else {
        gaugeTried = canary.tried;
        report.platformRequestNetLeft = 0;
        report.platformRequestNetCanary = canary.due.size;
        if (canary.windowLeft > 0) report.platformRequestNetCanaryWindowLeft = canary.windowLeft;
        for (const s of scopes) if (canary.due.has(s.id)) canaryScopes.set(s.id, s);
        const filter = leftToNet;
        leftToNet = (s) => filter(s) && !canary.due.has(s.id);
      }
    }
    await mapBounded(scopes, concurrency, async (s) => {
      if (failedThisPass.has(s.id)) {
        report.platformRequestTotals.skipped += 1;
        return;
      }
      if (leftToNet?.(s)) {
        report.platformRequestNetLeft! += 1;
        leftThisPass.set(s.id, s);
        return;
      }
      try {
        const r = await drain(s.tenantId, s.id, {});
        if (!r.unreachable) {
          reachedThisPass.set(s.id, s);
          drainedThisPass.set(s.id, r);
        } else unreachedFor.set(s.id, 'no-deployment');
        tallyPlatformDrain(report, s, r);
      } catch (err) {
        unreachedFor.set(s.id, scopeVisitFailureOf(err));
        if (isNotHeld(err)) {
          (report.platformRequestNotHeld ??= []).push({ tenantId: s.tenantId, scopeId: s.id });
          return;
        }
        report.errors.push({ kind: 'platform-request', id: s.id, ...thrown(err) });
      }
    });
  }

  // -- the stored storage gauge (#1524) ----------------------------------------
  // Straight after the drains, while the DOs they woke are still awake. Only reached scopes
  // are read (see `StorageGaugeSweepOptions`), stalest first, at most `batch` of them.
  if (
    options.storageGauge &&
    typeof host.admin.recordScopeStorage === 'function' &&
    typeof host.admin.listScopeStorageAttempts === 'function'
  ) {
    // A canary scope its drain did not reach (no deployment, a drain that threw, or one not held) would never get an
    // attempt, and would be the stalest again on every pass, holding a slot from the rest. The gauge records a declined
    // attempt for it (no size, no error, as for a scope it cannot measure), so it waits its day like any other. The
    // gauge never reads an unreached active scope, so no reading is lost.
    const unreached = [...canaryScopes.values()].filter((s) => !reachedThisPass.has(s.id)).map((scope) => ({ scope, code: unreachedFor.get(scope.id) }));
    if (unreached.length > 0) report.platformRequestNetCanaryUnreached = unreached.length;
    report.storage = await sweepStorageGauge(
      host.admin, options, options.storageGauge, reachedThisPass, report, listScopes, gaugeTried, unreached, new Set(canaryScopes.keys()),
    );
  }

  // -- provision reconcile (#1172, #1653) -------------------------------------
  // A vertical's `onProvision` runs once per scope, at install. So a scope serving code
  // whose provision hook never ran against it is missing whatever that hook creates —
  // and no other path will ever deliver it. This phase is what makes a push repair its
  // own installs: running version != provisioned version ⇒ reconcile once, then record it.
  //
  // RUNNING, not bound (#1653): a listed vertical's promote re-serves every install in
  // place and moves none of their pointers, so comparing against the pointer never saw
  // those installs at all. See `runningVersionOf`.
  //
  // AFTER the migration phase and skipping what failed there, like every phase that
  // touches a vertical: a fail-closed scope would only re-throw its migration error.
  if (options.reconcileScopeFn) {
    const reconcile = options.reconcileScopeFn;
    const provisionReconcile: ProvisionReconcileReport = {
      behind: 0,
      reconciled: 0,
      failed: 0,
      unsupported: { count: 0, scopeIds: [] },
      deferred: 0,
    };
    const scopes = (await listScopes({ status: 'active' })).filter(
      (s) => isPrimaryScope(s) && !failedThisPass.has(s.id),
    );
    const serving = await servingPointersFor(host.admin, options.actor, scopes);
    const contractsTo = await contractsToInstalls(host.admin, options.actor);
    const entitlementsOf = await entitlementsOfTenants(host.admin, options.actor);
    const behind: { id: ScopeId; tenantId: TenantId; target: string; receiptBehind: boolean; routedBy: { ref: string | null } }[] = [];
    const wakeOnly = options.provisionReconcileWakeOnly;
    let leftToWake = 0;
    for (const s of scopes) {
      // The one rule (`provisionReconcileTarget`), shared with the on-wake reconcile (K-69) and
      // the progress count: no running version ⇒ nothing to target; a null receipt is "unknown",
      // never "up to date"; and a receipt whose retirements (#2185) or bound shapes (#2184) were
      // not reported for the version it runs is behind too, as is one whose contract bindings moved.
      const due = provisionReconcileTarget(
        s,
        s.vertical ? serving.get(s.vertical) : null,
        contractsTo && (contractsTo.get(s.id) ?? []),
        entitlementsOf && (entitlementsOf.get(s.tenantId) ?? []),
      );
      if (!due) continue;
      // #3540: an install of the one vertical left to the wake, behind on a receipt that names a
      // version, is the wake's: counted here, never reconciled here.
      if (wakeOnly !== undefined && s.vertical === wakeOnly && due.receiptBehind && s.provisionedVersionId !== null) {
        leftToWake += 1;
        continue;
      }
      behind.push({ id: s.id, tenantId: s.tenantId, ...due, routedBy: { ref: s.servingRef ?? null } });
    }
    provisionReconcile.behind = behind.length + leftToWake;
    if (wakeOnly !== undefined) provisionReconcile.leftToWake = leftToWake;
    const batch = options.provisionReconcileBatch ?? PROVISION_RECONCILE_BATCH;
    // #2185: two classes share the window, and neither may starve the other. Installs whose receipt
    // is behind what they run take most of it; installs behind on their retirements alone are owed a
    // quarter (`retirementShareOf`). Either class can hold installs that never leave it: a reconcile
    // that answers 'unsupported' or keeps throwing writes no receipt, and a vertical built on packages
    // that cannot report never finishes a retirement. A fixed share bounds what those cost the other
    // class, and a slot one class does not need goes to the other. Within a class the window starts
    // at random, so no install in it is skipped for good either.
    const rng = options.provisionReconcileRng ?? Math.random;
    const receiptBehind = behind.filter((b) => b.receiptBehind);
    const retirementsOnly = behind.filter((b) => !b.receiptBehind);
    const owed = Math.min(retirementsOnly.length, retirementShareOf(batch, rng));
    const first = reconcileWindow(receiptBehind, batch - owed, rng);
    const window = [...first, ...reconcileWindow(retirementsOnly, batch - first.length, rng)];
    provisionReconcile.deferred = behind.length - window.length;
    const owner = options.provisionReconcileOwner;
    if (owner) {
      let refused = 0;
      try {
        if (window.length > 0) refused = await owner.handOver(window.map((s) => ({ tenantId: s.tenantId, scopeId: s.id })));
        if (refused > 0) report.errors.push({ kind: 'provision-reconcile', id: 'handoff', error: `${refused} of ${window.length} installs could not be handed over`, own: true });
      } catch (err) {
        refused = window.length;
        report.errors.push({ kind: 'provision-reconcile', id: 'handoff', ...thrown(err) });
      }
      provisionReconcile.handedOver = window.length - refused;
      provisionReconcile.failed = refused;
    }
    await mapBounded(owner ? [] : window, concurrency, async (s) => {
      try {
        const outcome = await reconcile(s.tenantId, s.id, s.target);
        if (outcome === 'unsupported') {
          // Nothing ran, so there is nothing true to record: left unmarked, like a
          // failure, and asked again next pass. Not an error — the vertical answered
          // exactly, and it is not the kind of refusal a person has to act on per pass.
          provisionReconcile.unsupported.count += 1;
          if (provisionReconcile.unsupported.scopeIds.length < PROVISION_RECONCILE_REPORTED_IDS) {
            provisionReconcile.unsupported.scopeIds.push(s.id);
          }
          return;
        }
        // Marked with the version we RECONCILED against, read before the call — not
        // whatever the scope runs now. A promote that lands mid-pass must not have its
        // new version marked by a reconcile that ran against the old one. The serving
        // pointer is written only after its upload succeeds, so the version read here is
        // one the script was already running when the pass read it.
        await host.admin.markScopeProvisioned(options.actor, s.tenantId, s.id, s.target, { ...(typeof outcome === 'object' ? outcome : {}), routedBy: s.routedBy });
        provisionReconcile.reconciled += 1;
      } catch (err) {
        // Left unmarked on purpose: it stays behind and is retried next pass, which is
        // the whole difference between a backstop and a one-shot. One scope's failure
        // is its own: the rest of the window carries on.
        provisionReconcile.failed += 1;
        report.errors.push({ kind: 'provision-reconcile', id: s.id, ...thrown(err) });
      }
    });
    report.provisionReconcile = provisionReconcile;
  }

  // -- recurring schedules (#383) ---------------------------------------------
  // For each module that declares `schedules`, enumerate its live scopes and run
  // whatever is due on each, under a system actor. Feature-detected so a fake or
  // pre-#383 host degrades to `schedules: null`, never a crash — the same move the
  // migration phase makes. A scope whose migration failed this pass is skipped: it
  // fails closed, so its operations would only re-throw the migration error as noise.
  if (options.runSchedules !== false && typeof host.registeredSchedules === 'function') {
    const registrations = host.registeredSchedules().filter((r) => r.schedules.length > 0);
    if (registrations.length > 0) {
      const schedules: ScheduleSweepReport = { scopes: 0, fired: 0, skipped: 0, failed: 0 };
      // Primaries only (`isPrimaryScope`, #2005) — a fork, a snapshot or a preview of either
      // kind is a copy or a throwaway; firing its schedules would run real recurring side
      // effects off it. Lineage alone (`forkedFrom === null`) let a clean-room preview through.
      const scopes = (await listScopes({ status: 'active' })).filter(isPrimaryScope);
      // D-88: a scope of a tenant whose background work is paused runs nothing this pass. Its
      // schedules are not marked, so what is due stays due and runs once the pause ends.
      const paused = backgroundPauseReader(host.admin, options.actor, 'schedules');
      await mapBounded(scopes, concurrency, async (s) => {
        if (failedThisPass.has(s.id)) return;
        if (await paused(s.tenantId)) {
          schedules.paused = (schedules.paused ?? 0) + 1;
          return;
        }
        let touched = false;
        let platformRequests = 0;
        // #2517: the requests this scope's purge runs enqueued so far in the tick, across modules —
        // nothing drains between them, so a later purge head the cap refuses waits for the next tick.
        let purgeRequests = 0;
        let pulseOp: string | null = null;
        let recordedRun = false;
        for (const reg of registrations) {
          try {
            const r = await host.runDueSchedules(reg.moduleId, s.tenantId, s.id, { earlierPurgeRequests: purgeRequests });
            if (r.fired > 0 || r.failed > 0) touched = true;
            schedules.fired += r.fired;
            schedules.skipped += r.skipped;
            schedules.failed += r.failed;
            if (r.deferred) schedules.deferred = (schedules.deferred ?? 0) + r.deferred;
            platformRequests += r.platformRequests ?? 0;
            purgeRequests += r.purgeRequests ?? 0;
            for (const e of r.errors) {
              // A failed purge adds its entity's id after a space.
              report.errors.push({ kind: 'schedule', id: `${s.id}:${e.operation}`, name: e.operation.split(' ')[0]!, error: e.error });
            }
            // #1232: the durable per-schedule record. A schedule that was not due has no row (a row
            // written costs 1000 times a row read, and said only "not yet"); a `skipped` run that was
            // decided — switched off, held by the lifecycle, deferred — does, with its reason. A host
            // that still reports every not-due schedule is answered with the one pulse per scope
            // (`schedulePulseDue`) that tells a reader the pass reached it.
            for (const run of r.runs ?? []) {
              let error: string | undefined;
              if (run.outcome === 'failed') error = r.errors.find((e) => e.operation === run.operation)?.error ?? undefined;
              if (run.outcome === 'skipped') {
                // Each run by its own reason; from a host that gives none, by the report's flags.
                const reason = run.reason ?? (r.switchedOff ? 'switched-off' : r.lifecycleHeld ? 'lifecycle' : r.deferred ? 'deferred' : undefined);
                if (reason === 'switched-off') error = 'switched off or held on this scope';
                else if (reason === 'lifecycle') error = "held by the scope's lifecycle";
                else if (reason === 'deferred') error = 'deferred: the platform-request queue is full';
                else {
                  // A host that still reports a not-due schedule: that is the pulse's to answer.
                  pulseOp ??= run.operation;
                  continue;
                }
              }
              recordedRun = true;
              options.recordSweepRun?.({
                kind: 'schedule',
                unit: `${s.id}:${run.operation}`,
                outcome: run.outcome,
                tenantId: s.tenantId,
                scopeId: s.id,
                vertical: s.vertical,
                version: s.verticalVersionId,
                operation: run.operation,
                ...(error !== undefined ? { error } : run.outcome === 'failed' ? { error: null } : {}),
              });
            }
            // A current host reports no not-due run at all, only that some schedule was skipped.
            if (pulseOp === null && r.skipped > (r.runs ?? []).filter((x) => x.outcome === 'skipped').length) {
              pulseOp = reg.schedules[0]!.operation;
            }
          } catch (err) {
            // A throw here is transport/gating trouble (DO unreachable, K-3
            // mismatch), not a schedule verdict — recorded and stepped over.
            report.errors.push({ kind: 'schedule', id: `${s.id}:${reg.moduleId}`, name: reg.moduleId, ...thrown(err) });
          }
        }
        // The one signal that this pass reached a scope whose schedules were all not due: a dashboard
        // reads the newest row of any outcome as the sweeper's liveness (`schedulePulseDue`).
        if (pulseOp !== null && !recordedRun && schedulePulseDue(Date.now())) {
          options.recordSweepRun?.({
            kind: 'schedule',
            unit: `${s.id}:${pulseOp}`,
            outcome: 'skipped',
            tenantId: s.tenantId,
            scopeId: s.id,
            vertical: s.vertical,
            version: s.verticalVersionId,
            operation: pulseOp,
          });
        }
        if (touched) schedules.scopes += 1;
        if (platformRequests === 0) return;
        schedules.platformRequests = (schedules.platformRequests ?? 0) + platformRequests;
        // #2431: the schedules enqueued platform requests, so drain the scope again now rather
        // than leave them a sweep interval. After the schedules, not instead of the drain above:
        // that one gives them the scope's whole headroom under the pending cap. Once, firing
        // nothing, so it cannot loop, and only on a scope the drain phase reached; any other waits
        // for the next pass. It skips every intent the first drain tried, so no intent spends two
        // attempts toward its ceiling in one pass and none is counted twice. What it reports, an
        // unreachable answer included, is read by `tallyPlatformDrain`; a throw lands in `errors`.
        // K-69 (#3540): a scope the intent phase left to the net was not drained, so this is its first drain of
        // the pass, counted as one: what its schedules just enqueued does not wait for its own wake.
        const earlier = drainedThisPass.get(s.id);
        const left = !earlier && leftThisPass.has(s.id);
        if (!earlier && !left) return;
        try {
          if (left) {
            const first = await drain!(s.tenantId, s.id, {});
            report.platformRequestNetDrainedAfterSchedules = (report.platformRequestNetDrainedAfterSchedules ?? 0) + 1;
            tallyPlatformDrain(report, s, first);
            return;
          }
          const again = await drain!(s.tenantId, s.id, { skip: earlier!.attempted });
          tallyPlatformDrain(report, s, again, earlier);
        } catch (err) {
          // A left scope's first drain answers a deployment that does not hold it as the intent phase's would: a standing
          // condition named in `platformRequestNotHeld`, never an error.
          if (left && isNotHeld(err)) {
            (report.platformRequestNotHeld ??= []).push({ tenantId: s.tenantId, scopeId: s.id });
            return;
          }
          report.errors.push({ kind: 'platform-request', id: s.id, ...thrown(err) });
        }
      });
      report.schedules = schedules;
    }
  }

  // -- freshness expectations (#1232) -----------------------------------------
  // For each module that declares `freshness`, judge each expectation against the
  // scope's own outbox and record what the evaluator decided to report (it gates
  // on verdict change + the hourly heartbeat, so this phase only forwards).
  // Feature-detected like schedules; NOT gated on the system grant — a read of
  // the scope's own outbox needs none, and the grant tuple only exists for
  // modules with permissioned schedules anyway.
  if (
    options.runSchedules !== false &&
    typeof host.registeredFreshness === 'function' &&
    typeof host.checkFreshness === 'function'
  ) {
    const freshRegs = host.registeredFreshness().filter((r) => r.freshness.length > 0);
    if (freshRegs.length > 0) {
      // The same primaries the schedule phase fires on (#2005).
      const scopes = (await listScopes({ status: 'active' })).filter(isPrimaryScope);
      await mapBounded(scopes, concurrency, async (s) => {
        if (failedThisPass.has(s.id)) return;
        // ONCE per scope, not once per module: the evaluator aggregates every
        // registered module's expectations (two modules declaring one type share
        // one gating-state key and one dedupe unit — per-module evaluation would
        // have them fighting over both). The moduleId is the entry ticket.
        try {
          const r = await host.checkFreshness!(freshRegs[0]!.moduleId, s.tenantId, s.id);
          for (const check of r.checks) {
            options.recordSweepRun?.({
              kind: 'freshness',
              unit: `${s.id}:${check.eventType}`,
              outcome: check.outcome,
              tenantId: s.tenantId,
              scopeId: s.id,
              vertical: s.vertical,
              version: s.verticalVersionId,
              eventType: check.eventType,
              observedAt: check.observedAt,
            });
          }
        } catch (err) {
          report.errors.push({ kind: 'freshness', id: s.id, ...thrown(err) });
        }
      });
    }
  }

  // -- orphan attachment bytes (#2314) ------------------------------------------
  // After the migration phase and skipping what failed there, like every phase that reaches a
  // vertical. Opt-in, and its own window per pass: it lists a bucket prefix and wakes a scope.
  if (options.orphanAttachments) {
    const scopes = (await listScopes({ status: 'active' })).filter(
      (s) => isPrimaryScope(s) && !failedThisPass.has(s.id),
    );
    report.orphanAttachments = await sweepOrphanAttachmentWindow(host, options, options.orphanAttachments, scopes, report);
  }

  // K-69 (#3650): the reaps' owner. With `ownedReaps`, the three phases below reap nothing: each
  // collects what is due within the horizon and hands it over, so the owner's alarm runs it.
  const owned = options.ownedReaps;
  const horizonMs = owned?.horizonMs ?? OWNED_REAP_HORIZON_MS;
  const handOver: OwnedReap[] = [];

  if (options.gcSnapshots !== false) {
    // Reap expired previews (§3/§9). Two shapes qualify, both throwaway-by-construction:
    // a FORK (`forkedFrom` set — a snapshot of another scope) and a clean-room PREVIEW
    // (`kind === 'preview'` with no source — a source-less environment, #509 ask (b)).
    // Enumerate every scope regardless of status — a preview is `active` in the directory —
    // and compare ISO instants lexically, the same move the tuple checker's `live()` makes.
    // The listing is a candidate set, not a verdict: each predicate is judged again before
    // the delete. `deleteSnapshot` refuses a row that is not a fork or a preview, so a
    // mislabeled row fails closed there. The expiry is judged again by the reap claim
    // (`beginScopeScriptReap` with `expiredBy`, #3314), in the same directory write that takes
    // the claim and before anything is wiped: a fork pinned or renewed after this listing is
    // refused, and once claimed, a pin is refused instead. A `deleteSnapshotFn` takes the same
    // claim (the control plane's `reapExpiredSnapshot` does).
    const now = new Date().toISOString();
    const scopes = await listScopes();
    if (owned) {
      const by = new Date(Date.now() + horizonMs).toISOString();
      for (const s of scopes) {
        if (s.status === 'reaped') continue;
        const dueAt = snapshotReapDueAt(s);
        if (dueAt !== null && dueAt <= by) handOver.push({ kind: 'snapshot', tenantId: s.tenantId, scopeId: s.id, dueAt });
      }
    } else {
      const expired = scopes.filter((s) => isSnapshotReapDue(s, now));
      const reap =
        options.deleteSnapshotFn ??
        (async (tenantId: TenantId, scopeId: ScopeId) => {
          await host.admin.beginScopeScriptReap(options.actor, tenantId, scopeId, { expiredBy: now });
          await host.deleteSnapshot(options.actor, tenantId, scopeId);
        });
      await mapBounded(expired, concurrency, async (s) => {
        try {
          await reap(s.tenantId, s.id);
          report.snapshotsReaped += 1;
        } catch (err) {
          report.errors.push({ kind: 'gc', id: s.id, ...thrown(err) });
        }
      });
    }
  }

  // -- reap long-archived scopes (control-plane.md §4.4) ----------------------
  // Free the storage of scopes archived longer than the retention window — Cloudflare
  // never garbage-collects a Durable Object, so an archived app's bytes persist forever
  // otherwise. Opt-in: skipped unless a retention window is configured, because the reap
  // is irreversible. A null `archivedAt` (archived before the column shipped) has no
  // knowable age and is left for a manual reap. `reapScope` re-checks the `archived`
  // status below the seam, so a row that changed underneath fails closed there.
  if (options.reapArchivedAfterDays !== undefined && options.reapArchivedAfterDays >= 0) {
    const days = options.reapArchivedAfterDays;
    const archived = await listScopes({ status: ['archived'] });
    if (owned) {
      const by = new Date(Date.now() + horizonMs).toISOString();
      for (const s of archived) {
        const dueAt = retentionReapDueAt(s, days);
        if (dueAt !== null && dueAt <= by) handOver.push({ kind: 'retention', tenantId: s.tenantId, scopeId: s.id, dueAt });
      }
    } else {
      const nowMs = Date.now();
      const due = archived.filter((s) => isRetentionReapDue(s, days, nowMs));
      const reap =
        options.reapScopeFn ??
        // Retention reap is a deliberate policy on already-archived scopes: force past the
        // bound-hostname guard (which exists to stop the INTERACTIVE per-scope mistake).
        ((tenantId: TenantId, scopeId: ScopeId) =>
          host.admin.reapScope(options.actor, tenantId, scopeId, { force: true }));
      await mapBounded(due, concurrency, async (s) => {
        try {
          await reap(s.tenantId, s.id);
          report.archivedScopesReaped += 1;
        } catch (err) {
          report.errors.push({ kind: 'reap', id: s.id, ...thrown(err) });
        }
      });
    }
  }

  // -- reap tenants past their grace window (control-plane.md §4.8) ------------
  // A tenant flipped to `deleting` sits in a reversible grace window; once it is older
  // than the retention window, reclaim it. Runs AFTER the scope reap above so a tenant's
  // scopes are gone before the tenant row becomes a tombstone. Opt-in and irreversible,
  // exactly like the scope reap. The default `reapTenantFn` composes the same
  // `reapScopeFn` seam used above (archive-if-needed → reap each scope), then clears the
  // directory via `reapTenant` — so the control-plane cron's orchestrated per-scope reap
  // applies here for free. `reapTenant` re-checks the `deleting` status below the seam,
  // so a row that changed underneath fails closed there.
  if (options.reapDeletingAfterDays !== undefined && options.reapDeletingAfterDays >= 0) {
    const days = options.reapDeletingAfterDays;
    const tenants = await host.admin.listTenants(options.actor);
    if (owned) {
      const by = new Date(Date.now() + horizonMs).toISOString();
      for (const t of tenants) {
        const dueAt = tenantReapDueAt(t, days);
        if (dueAt !== null && dueAt <= by) handOver.push({ kind: 'tenant', tenantId: t.id, dueAt });
      }
    } else {
      const nowMs = Date.now();
      const due = tenants.filter((t) => isTenantReapDue(t, days, nowMs));
      const reapOneScope =
        options.reapTenantScopeFn ??
        options.reapScopeFn ??
        // Tenant teardown releases every name by design: force past the bound-hostname guard.
        ((tenantId: TenantId, scopeId: ScopeId) =>
          host.admin.reapScope(options.actor, tenantId, scopeId, { force: true }));
      const reapTenant =
        options.reapTenantFn ??
        // Co-located default: every scope through the scope seam, then the tenant's directory rows.
        ((tenantId: TenantId) => reapTenantThroughScopes(host.admin, options.actor, tenantId, reapOneScope));
      await mapBounded(due, concurrency, async (t) => {
        try {
          await reapTenant(t.id);
          report.tenantsReaped += 1;
        } catch (err) {
          report.errors.push({ kind: 'reap-tenant', id: t.id, ...thrown(err) });
        }
      });
    }
  }

  if (owned) {
    report.reapsHandedOver = handOver.length;
    if (handOver.length > 0) {
      try {
        await owned.ensure(handOver);
      } catch (err) {
        // Nothing is reaped in its place: a reap is irreversible, and the owner may be mid-run.
        // The next pass hands the same reaps over again.
        report.errors.push({ kind: 'reap-owner', id: '*', ...thrown(err) });
      }
    }
  }

  // -- connector sweeps (#574, #3324) ------------------------------------------
  // Skipped when the caller runs them itself, after everything else (`sweepConnectors: false`
  // and `runConnectorSweep`): a connection's sweep reads a third party's data through this
  // isolate, and a sweep that exhausts it takes every phase still to run with it.
  if (options.sweepConnectors !== false) await sweepConnections(host, options, report, listScopes, concurrency);

  // -- cross-vertical event delivery (#1705) ------------------------------------
  // After the provision reconcile, so a peer grant a new version declares is seated before
  // the edge that needs it is read. Before the Tier-2 drain, which only ships each scope's
  // own outbox. An import is never re-emitted into the consumer's outbox, so the two phases
  // never ship the same event twice.
  if (options.crossVertical) {
    report.crossVertical = await sweepCrossVertical(host, options, options.crossVertical, failedThisPass, report, listScopes);
  }

  // -- drain each scope's domain events to Tier 2 (#1334, master-plan §5.3) ---
  // Before the access-log drain below, which is deliberately last: this phase
  // reads the directory (and so writes access rows), and the log drain ships a
  // pass's own evidence rather than leaving it for the next tick.
  if (options.eventSink) {
    report.eventDrain = { scopes: 0, shipped: 0, incomplete: 0 };
    const sink = options.eventSink;
    // Normalized, not trusted: a fractional or NaN budget reaches the adapters'
    // SQL `LIMIT` and SQLite rejects it — which the per-scope catch below would
    // then report as an event-drain error on every scope, every tick, while
    // draining nothing. Normalizing keeps a misconfiguration from looking like a
    // fleet-wide fault.
    const configured = options.eventDrainBatch ?? EVENT_DRAIN_BATCH;
    const budget =
      Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : EVENT_DRAIN_BATCH;
    // Retention (#1334): a row drained before this instant, and needed by nothing here, may go.
    // Pruned after the drain on every pass, whatever it shipped, because retention runs on time.
    // Normalized like the batch: a NaN, zero or negative window must neither sink the phase nor
    // prune inside the retention the deployment meant to keep.
    const days = options.outboxRetentionDays ?? OUTBOX_RETENTION_DAYS;
    const retentionDays = Number.isFinite(days) && days >= 1 ? Math.floor(days) : OUTBOX_RETENTION_DAYS;
    const sweptAt = Date.now();
    const drainedBefore = new Date(sweptAt - retentionDays * 86_400_000).toISOString();
    const drainable = await listScopes({ status: 'active' });
    // K-69: in check mode, an event younger than this is its scope's own wake's to ship.
    const check = options.eventDrainCheck;
    if (check) report.eventDrain.check = { held: 0, heldEvents: 0, rescued: 0 };
    const holdFrom = check ? new Date(sweptAt - Math.max(0, check.graceMs)).toISOString() : undefined;
    await mapBounded(drainable, concurrency, async (s) => {
      try {
        // A new lap starts in the scope's hour, judged once by `sweptAt`; one a cap stopped continues every pass.
        const due = outboxPruneDue(s.id, sweptAt);
        // A6: a scope whose lake its broker owns is shipped by its own runner, never beside it here.
        const delegated = options.eventDrainDelegate ? await options.eventDrainDelegate(s, { due }) : false;
        if (delegated) report.eventDrain!.delegated = (report.eventDrain!.delegated ?? 0) + 1;
        const backlog = options.eventDrainBacklog;
        const { shipped, skipped, held, left } = delegated
          ? { shipped: 0, skipped: undefined, held: undefined, left: undefined }
          : await drainScopeEvents(host, options, sink, {
              tenantId: s.tenantId,
              scopeId: s.id,
              budget,
              ...(holdFrom ? { holdFrom } : {}),
              ...(backlog ? { ownedElsewhere: () => backlog.resume(s) } : {}),
            });
        if (left) {
          const { behindSince } = report.eventDrain!;
          if (behindSince === undefined || left.behindSince < behindSince) report.eventDrain!.behindSince = left.behindSince;
          if (left.elsewhere) report.eventDrain!.backlogRunning = (report.eventDrain!.backlogRunning ?? 0) + 1;
        }
        if (held) {
          report.eventDrain!.check!.held += 1;
          report.eventDrain!.check!.heldEvents += held;
        } else if (check && shipped > 0) report.eventDrain!.check!.rescued += 1;
        if (skipped) {
          (report.eventDrain!.skipped ??= []).push({ tenantId: s.tenantId, scopeId: s.id, ...skipped });
        }
        if (shipped > 0) {
          report.eventDrain!.scopes += 1;
          report.eventDrain!.shipped += shipped;
          // A full batch means the scope has more waiting. Reported and handed over (#4364), never
          // looped: one busy scope must not starve every other scope in the pass. Read off `left`, not
          // off `shipped`: a full batch with an event the sink refused ships fewer than the budget.
          if (left && !left.elsewhere) {
            report.eventDrain!.incomplete += 1;
            await backlog?.handOver(s);
          }
        }
        if (host.admin.pruneDrainedEvents) {
          const pruned = await host.admin.pruneDrainedEvents(options.actor, s.tenantId, s.id, {
            drainedBefore,
            limit: OUTBOX_PRUNE_BATCH,
            due,
            // What `drainedBefore` was cut with, for a scope handed its prune: its alarm deletes by the same retention.
            retentionDays,
            // Counting reads the same mails each time, so the hour's first pass asks and the others do not. Clearing moves on.
            ...(due && options.storedMail && (options.storedMail === 'clear' || isFirstPassOfHour(sweptAt)) ? { storedMail: options.storedMail } : {}),
          });
          if (pruned === null) report.eventDrain!.pruneUnsupported = (report.eventDrain!.pruneUnsupported ?? 0) + 1;
          else if (pruned > 0) report.eventDrain!.pruned = (report.eventDrain!.pruned ?? 0) + pruned;
        }
      } catch (err) {
        if (isNotHeld(err)) {
          const expiringFork = s.forkedFrom != null && s.expiresAt != null;
          (report.eventDrain!.notHeld ??= []).push({ tenantId: s.tenantId, scopeId: s.id, ...(expiringFork ? { expiringFork } : {}) });
          return;
        }
        // One scope's failure never sinks the sweep, and never stamps: a throw
        // anywhere in read→ship→mark leaves its events exactly where they were,
        // to be taken again next tick.
        report.errors.push({ kind: 'event-drain', id: s.id, ...thrown(err) });
      }
    });
  }

  // -- telemetry retention (#1632) -------------------------------------------
  // Ops failures, issues and sweep runs prune on write, which bounds them only while
  // something is written. This bounds them in time — a batch per table per pass, so a
  // backlog drains over ticks. Feature-detected, like every phase.
  if (typeof host.admin.pruneTelemetry === 'function') {
    try {
      report.telemetry = await host.admin.pruneTelemetry(
        options.actor,
        options.telemetryBatch ?? TELEMETRY_PRUNE_BATCH,
        // On one pass a day: it reads the failure records by age, which no other pass has to.
        isMailFailurePass(Date.now()) ? options.storedMail : undefined,
      );
    } catch (err) {
      report.errors.push({ kind: 'telemetry', id: 'telemetry', ...thrown(err) });
    }
  }

  // -- findings retention (#1748) --------------------------------------------
  // Its own phase, not telemetry's: it resolves quiet open findings as stale and audits each,
  // which is a lifecycle change rather than a prune. Same batch, feature-detected.
  if (typeof host.admin.pruneFindings === 'function') {
    try {
      report.findings = await host.admin.pruneFindings(options.actor, options.telemetryBatch ?? TELEMETRY_PRUNE_BATCH);
    } catch (err) {
      report.errors.push({ kind: 'findings', id: 'findings', ...thrown(err) });
    }
  }

  // -- the daily meter snapshot (#2501) -----------------------------------------
  // After all the scheduled work, so the day's reading is the directory as this pass leaves it,
  // reaps included, and just before the request rollup: the snapshot is one directory transaction,
  // and a slow Analytics Engine answer must not push its reading later in the day. Its one read of
  // the day records is shipped by the access-log drain below, in the same pass.
  if (
    options.meterSnapshot &&
    typeof host.admin.recordMeterDay === 'function' &&
    typeof host.admin.listMeterDayTakes === 'function'
  ) {
    report.meterSnapshot = await sweepMeterSnapshot(host.admin, options.actor, options.meterSnapshot, report);
  }

  // -- the daily stale-scopes report (#3313) -----------------------------------
  // Beside the meter snapshot and for its reason: one directory transaction, after the GC and the
  // reaps, so a scope this pass reaped is not reported. It reads the request rollup's stored days,
  // not Analytics Engine, so it waits on nothing outside.
  if (
    options.staleScopes &&
    typeof host.admin.recordStaleScopes === 'function' &&
    typeof host.admin.listStaleScopeTakes === 'function'
  ) {
    report.staleScopes = await sweepStaleScopes(host.admin, options.actor, options.staleScopes, report);
  }

  // -- the daily request rollup (#2501) ----------------------------------------
  // After all the scheduled work, deliberately: it waits on Analytics Engine, an outside service,
  // and nothing in the pass depends on it, so a slow answer must not hold back the work that has
  // to happen every pass. Each read is bounded (`RequestRollupSweepOptions.readTimeoutMs`), so the
  // most it can delay is the access-log drain below, which then ships this phase's own reads too.
  if (
    options.requestRollup &&
    typeof host.admin.recordRequestDay === 'function' &&
    typeof host.admin.listRequestRollupDays === 'function'
  ) {
    report.requestRollup = await sweepRequestRollup(host.admin, options.actor, options.requestRollup, report);
  }

  // -- scope object ids, then the daily Cloudflare cost rollup (#3316) ------------
  // After the request rollup, for its reason: both wait on outside services and nothing in the
  // pass depends on them. Object ids first, so a scope provisioned since the last pass is already
  // mapped when a day that holds it is attributed.
  if (
    options.scopeObjects &&
    typeof host.admin.listScopeObjectsDue === 'function' &&
    typeof host.admin.recordScopeObject === 'function'
  ) {
    report.scopeObjects = await sweepScopeObjects(host.admin, options.actor, options.scopeObjects, report);
  }
  if (
    options.cloudflareCosts &&
    typeof host.admin.recordCostDay === 'function' &&
    typeof host.admin.listCostRollupDays === 'function'
  ) {
    report.cloudflareCosts = await sweepCostRollup(host.admin, options.actor, options.cloudflareCosts, report);
  }

  // -- drain the staff access log to Tier 2, then prune it (K-24, §4.4) --------
  // LAST, deliberately: every phase above reads the directory through the audited
  // seam, so each one writes access rows. Running the drain last means a pass ships
  // its own evidence rather than leaving it for the next tick.
  if (options.accessLogSink) {
    report.accessLog = { shipped: 0, marked: 0, pruned: 0, ref: null };
    try {
      await sweepAccessLog(host, options, options.accessLogSink, report.accessLog);
    } catch (err) {
      // One bad pass never sinks the sweep, and never prunes: a throw anywhere in
      // ship→stamp→prune leaves the rows exactly where they were.
      report.errors.push({ kind: 'access-log', id: 'access-log', ...thrown(err) });
    }
  }

  // -- ship the directory's logs and meters to the lake (K-70) -----------------
  // After the access-log drain, so the admin rows it wrote are already queued.
  if (options.directoryLake) {
    report.directoryLake = { capture: null, shipped: 0, acked: 0, ref: null };
    try {
      await sweepDirectoryLake(host.admin, options.actor, options.directoryLake, report.directoryLake);
    } catch (err) {
      report.errors.push({ kind: 'directory-lake', id: 'directory-lake', ...thrown(err) });
    }
  }

  return report;
}

/**
 * One pass over every cross-vertical edge (#1705). Bounded like the event drain: one batch per
 * edge per pass, reported rather than looped, so one busy producer cannot starve the rest.
 */
async function sweepCrossVertical(
  host: ScopeHost,
  options: Pick<PlatformSweepOptions, 'actor' | 'recordSweepRun' | 'concurrency'>,
  cv: CrossVerticalOptions,
  failedThisPass: ReadonlySet<string>,
  report: Pick<PlatformSweepReport, 'errors'>,
  listScopes: ScopeReader,
  /** Run only this producer's outgoing edges (the router kick). Absent: every edge. */
  only?: { tenantId: TenantId; scopeId: ScopeId },
): Promise<CrossVerticalReport> {
  const out: CrossVerticalReport = {
    edges: [],
    delivered: 0,
    withheld: 0,
    paused: 0,
    unresolved: 0,
    candidates: 0,
    deferred: 0,
  };
  const reach: CrossVerticalReach = cv.reach ?? {
    importState: (t, s) => host.admin.importState(options.actor, t, s),
    readExports: (t, s, input) => host.admin.readExportedEvents(options.actor, t, s, input),
    deliver: (t, s, batch) => host.deliverToPeer(t, s, batch),
  };
  // The default narrowing: this host's own code. A host that predates `registeredImports`
  // imports nothing it could name, and is treated as importing nothing.
  const candidatesOf: NonNullable<CrossVerticalReach['candidates']> =
    reach.candidates?.bind(reach) ??
    ((scopes) => ((host.registeredImports?.() ?? []).length > 0 ? scopes : []));
  // Normalized for the eventDrainBatch reason: a fractional or NaN budget would reach a SQL
  // LIMIT, and every edge would fail every tick as though the fleet were broken.
  const configured = cv.budget ?? EVENT_DRAIN_BATCH;
  const budget = Number.isFinite(configured) && configured >= 1 ? Math.min(Math.floor(configured), 1000) : EVENT_DRAIN_BATCH;
  // Primary scopes only, on both ends (`isPrimaryScope`: no fork, no clean-room preview). A
  // fork is a copy of somebody's data. Delivering into it would feed a copy as though it were
  // the install, and reading from it would publish a copy's history to another vertical. A
  // preview is not the install either.
  //
  // A producer-scoped run reads only that tenant's scopes: both ends of an edge are in one
  // tenant, so nothing outside it can be a consumer of this producer or change how it resolves.
  const { scopes, judged } = edgeScopes(await listScopes({ status: [...EDGE_SCOPE_STATUSES], ...(only ? { tenantId: only.tenantId } : {}) }));
  // The kick names a scope, and the edges run are the ones whose producer RESOLVES to it. A
  // fork, a preview, a second install or a scope of another tenant is not a producer, so a
  // kick naming one runs nothing (the sweep would resolve the same way).
  let from: string | null = null;
  if (only) {
    const named = scopes.find((s) => s.id === only.scopeId && s.tenantId === only.tenantId);
    const resolved = named ? resolveVerticalInstanceFrom(judged, exactIn(named.tenantId), named.vertical) : null;
    if (!named || resolved?.outcome !== 'resolved' || resolved.instance.scopeId !== named.id) return out;
    from = named.vertical;
  }

  const record = (edge: CrossVerticalEdge): void => {
    out.edges.push(edge);
    out.delivered += edge.delivered;
    out.withheld += edge.withheld;
    if (edge.state === 'paused') out.paused += 1;
    if (edge.state === 'unresolved') out.unresolved += 1;
    if (edge.state === 'failed') {
      report.errors.push({
        kind: 'vertical-events',
        id: `${edge.consumer.scopeId}:${edge.producer.vertical}`,
        // A producer with a scope is an installed app; without one the name is only what the consumer asked for.
        ...(edge.producer.scopeId === null ? {} : { name: edge.producer.vertical }),
        error: edge.reason ?? 'failed',
        ...edge.failure,
      });
    }
    // Idle writes no row: one green row per edge per tick would bury the ones that matter.
    if (edge.state === 'idle') return;
    // A kick pass (`only`) can run every few seconds for a busy producer. It writes a row only
    // for an edge that moved or paused. A standing failure (an old consumer, an unresolved
    // producer) is the scheduled sweep's to record, once per tick, rather than once per kick:
    // otherwise one broken consumer beside a busy producer files thousands of identical rows.
    if (only && edge.state !== 'delivered' && edge.state !== 'paused') return;
    options.recordSweepRun?.({
      kind: 'vertical-events',
      unit: `${edge.consumer.scopeId}:${edge.producer.vertical}`,
      outcome: edge.state === 'delivered' ? 'ok' : edge.state === 'failed' ? 'failed' : 'skipped',
      tenantId: edge.tenantId,
      scopeId: edge.consumer.scopeId,
      vertical: edge.consumer.vertical,
      operation: `sweep.vertical-events:${edge.producer.vertical}`,
      error:
        edge.state === 'delivered'
          ? edge.withheld + edge.deadLettered > 0
            ? `${edge.delivered} delivered, ${edge.deadLettered} dead-lettered, ${edge.withheld} withheld by the producer`
            : null
          : (edge.reason ?? null),
    });
  };

  // Narrowed BEFORE any scope is called, then capped. The resolution below still needs every
  // primary scope (a producer is any of them), and that is the one directory read above.
  // Contained: the narrowing may read the version registry (the control plane's reach), and a
  // failed read must cost this phase one pass, not sink the phases after it. No scope is called,
  // every watermark holds, and the next pass asks again.
  // Scopes kept only because the narrowing could not judge them: their "imports nothing" is an answer.
  const doubtful = new Set<string>();
  // Scopes the narrowing KNOWS import: their "imports nothing" contradicts the registry.
  const knownImporters = new Set<string>();
  let candidates: readonly Scope[];
  try {
    candidates = await candidatesOf(scopes, {
      ...(from !== null ? { from } : {}),
      known: (scopeIds) => {
        for (const id of scopeIds) knownImporters.add(id);
      },
      doubt: (unit, reason, scopeIds) => {
        for (const id of scopeIds) doubtful.add(id);
        // A kick pass leaves doubt to the sweep: see the filter below and `record`.
        if (only) return;
        options.recordSweepRun?.({
          kind: 'vertical-events',
          unit: `version:${unit}`,
          outcome: 'failed',
          operation: 'sweep.vertical-events:narrowing',
          error:
            `the version registry cannot say whether ${unit} imports anything (${reason}); ` +
            `its scopes are asked directly this pass`,
        });
      },
    });
  } catch (err) {
    report.errors.push({ kind: 'vertical-events', id: 'candidates', ...thrown(err) });
    return out;
  }
  // A kick pass calls only the consumers the registry KNOWS import from this producer. A scope
  // kept as doubt is asked by the scheduled sweep, once per tick. Asking it on every kick would
  // cost a call, and a row, per flagged response.
  if (only) candidates = candidates.filter((c) => !doubtful.has(c.id));
  out.candidates = candidates.length;
  const configuredCap = cv.maxConsumers ?? CROSS_VERTICAL_CONSUMERS_PER_PASS;
  const cap = Number.isFinite(configuredCap) && configuredCap >= 0 ? Math.floor(configuredCap) : CROSS_VERTICAL_CONSUMERS_PER_PASS;
  const visiting = reconcileWindow(candidates, cap, cv.rng ?? Math.random);
  out.deferred = candidates.length - visiting.length;

  await mapBounded(visiting, options.concurrency ?? 8, async (consumer) => {
    if (failedThisPass.has(consumer.id)) return;
    // The consumer side, failing before any producer is named: an edge to `*`, so it lands in
    // the sweep-run rows under `<scope>:*` beside the per-producer edges, not only in `errors`.
    const consumerFailed = (reason: string, failure: FailureFacts): void =>
      record({
        tenantId: consumer.tenantId,
        consumer: { scopeId: consumer.id, vertical: consumer.vertical ?? '' },
        producer: { vertical: '*', scopeId: null },
        state: 'failed',
        delivered: 0,
        deadLettered: 0,
        withheld: 0,
        duplicates: 0,
        reason,
        failure,
      });
    let state: ImportState;
    try {
      state = await reach.importState(consumer.tenantId, consumer.id);
    } catch (err) {
      consumerFailed(`could not read the consumer's imports: ${message(err)}`, factsOf(err));
      return;
    }
    // A scope the narrowing KNOWS imports (`hint.known`) whose deployment answers that it imports
    // NOTHING: the two disagree, and the scope is not running the code the registry describes (a
    // push that did not reach it, or a reconcile still owed). Said, not skipped: skipping would
    // make every edge into this scope disappear without a trace. Any other candidate (a superset
    // narrowing, which the contract allows, or a doubtful scope) answering "nothing" has answered.
    if (state.consumes.length === 0 && knownImporters.has(consumer.id)) {
      consumerFailed(
        "the version registry says this scope's code imports events, but its deployment answers that it " +
          'imports nothing — it is not running the version the registry names; redeploy or reconcile it',
        { own: true },
      );
      return;
    }
    const bySource = wantsBySource(state.consumes, (f) => from === null || f === from);
    // Sequential per consumer: its edges share the consumer's serialization queue anyway,
    // and one consumer with many sources must not hold more than one slot of the pass.
    for (const [from, wants] of [...bySource.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      record(await sweepEdge(reach, judged, consumer, from, wants, state, budget));
    }
  });
  return out;
}

/**
 * Run ONE producer's outgoing edges now (#1705 PR 2): the half of the router kick that makes a
 * cross-vertical event arrive in seconds rather than at the next sweep.
 *
 * The same phase, under the same rules, narrowed. It reads the producer's tenant only, runs only
 * edges whose producer RESOLVES to `producer` (so a fork, a preview or a second install runs
 * nothing), asks `candidates` with `{ from }` so a consumer that imports nothing from this
 * vertical is never called, and keeps the per-pass consumer cap. What it moves is exactly what
 * the next sweep would have moved: the watermark's compare-and-set makes the two safe to overlap,
 * and an edge a kick has taken reads as `idle` to the sweep that follows.
 */
export async function runCrossVerticalFrom(
  host: ScopeHost,
  options: Pick<PlatformSweepOptions, 'actor' | 'recordSweepRun' | 'concurrency'> & {
    crossVertical: CrossVerticalOptions;
  },
  producer: { tenantId: TenantId; scopeId: ScopeId },
): Promise<{ crossVertical: CrossVerticalReport; errors: PlatformSweepReport['errors'] }> {
  const report: Pick<PlatformSweepReport, 'errors'> = { errors: [] };
  const listScopes = scopeReaderFor(host.admin, options.actor, report);
  const crossVertical = await sweepCrossVertical(host, options, options.crossVertical, new Set(), report, listScopes, producer);
  return { crossVertical, errors: report.errors };
}

/**
 * The control plane's `CrossVerticalReach.candidates` (#1705 PR 2): narrow the listed scopes to
 * those whose RUNNING version may import, read from the version registry and never from a scope.
 *
 * Per pass: one `listVerticals` (the serving pointers, only when some scope is on a serving
 * script), and one `readImports` per DISTINCT running version, at most `concurrency` in flight.
 * The control plane's reader is an unaudited directory read behind a cache keyed (slug,
 * version), since a pushed version's manifest never changes. So after the first pass it costs
 * no read at all.
 *
 * Only a version that says it imports nothing is dropped (`none`: no manifest, no registry, no
 * `imports` key). A version the registry cannot answer for (`unreadable`: a manifest that does
 * not parse, a malformed row, a version the registry does not know, a failed read) keeps its
 * scopes as candidates, and the scope's own `importState` decides. Excluding a consumer wrongly
 * loses its edge with no trace. Including one wrongly costs one call. Each such version is
 * reported once per pass through `hint.doubt`, and a failure on one version never stops the
 * others.
 */
export function registryImportCandidates(input: {
  admin: Pick<HostAdmin, 'listVerticals'>;
  actor: PlatformActorId;
  readImports: (verticalSlug: string, versionId: string) => Promise<ManifestImports>;
  /** Registry reads in flight at once. Default 8, the phase's own concurrency. */
  concurrency?: number;
}): NonNullable<CrossVerticalReach['candidates']> {
  return async (scopes, hint) => {
    const running = await runningImportsOf(input.admin, input.actor, scopes, input.readImports, input.concurrency ?? 8);
    const doubted = new Map<string, { reason: string; scopeIds: ScopeId[] }>();
    const known: ScopeId[] = [];
    const out: Scope[] = [];
    for (const { scope, key, fact: read } of running) {
      const fact: ManifestImports = read ?? {
        kind: 'unreadable',
        reason: 'the scope names no version the registry could be asked about',
      };
      if (fact.kind === 'none') continue;
      if (fact.kind === 'imports') {
        const from = hint?.from;
        if (from !== undefined ? fact.rows.some((r) => r.from === from) : fact.rows.length > 0) {
          out.push(scope);
          known.push(scope.id);
        }
        continue;
      }
      out.push(scope);
      const d = doubted.get(key) ?? { reason: fact.reason, scopeIds: [] };
      d.scopeIds.push(scope.id);
      doubted.set(key, d);
    }
    for (const [key, d] of doubted) hint?.doubt?.(key, d.reason, d.scopeIds);
    if (known.length > 0) hint?.known?.(known);
    return out;
  };
}

/** A tenant read with names matched exactly — the edges' rule (see `edgeEnds`). */
const exactIn = (id: TenantId): PeerTenant => ({ id, slug: null });

/**
 * The scope statuses an edge's ends are judged over: every live one (all but `archived` and `reaped`,
 * as `isHomeScopeCandidate` reads it). A suspended home scope is what makes several others
 * `ambiguous`: left out of the list, the next install would take its events (K-64, #3625). A peer call's directory read holds them too.
 */
const EDGE_SCOPE_STATUSES: readonly ScopeStatus[] = scopeStatus.options.filter((s) => s !== 'archived' && s !== 'reaped');

/**
 * The listed scopes an edge reads: `judged`, the primary ones its ends resolve over, and `scopes`, the
 * active ones among them, which alone are asked, read from or delivered to.
 */
function edgeScopes(listed: readonly Scope[]): Record<'scopes' | 'judged', (Scope & { vertical: string })[]> {
  const judged = listed.filter((s): s is Scope & { vertical: string } => isPrimaryScope(s) && s.vertical !== null);
  return { judged, scopes: judged.filter((s) => s.status === 'active') };
}

/**
 * The two ends of the edge from `from` into `consumer`, by #1706's one rule
 * (`resolveVerticalInstanceFrom`: same tenant, active, primary, and of several the app's home scope,
 * as a peer call's target is, K-64). Several without an active home scope are `ambiguous`,
 * refused rather than guessed. The producer is who is read. The consumer is who the producer's grant
 * names: a grant naming a slug means that app's home scope. Shared by the sweep and the health read,
 * so the view cannot disagree with the next pass about where an edge points, or why it points
 * nowhere.
 *
 * Names match EXACTLY here (`exactIn`), unlike a peer call's target (#2252), and deliberately:
 * the tenant-pinned spelling is not read as the bare one for an edge's producer or consumer.
 * Whether it should be is its own decision, since it moves which edges deliver.
 */
function edgeEnds(
  scopes: readonly Scope[],
  consumer: Scope,
  from: string,
): { source: { vertical: string; scopeId: ScopeId } } | { reason: string } {
  const vertical = consumer.vertical!;
  if (from === vertical) return { reason: `'${vertical}' imports from itself — an import names ANOTHER app` };
  const self = resolveVerticalInstanceFrom(scopes, exactIn(consumer.tenantId), vertical);
  if (self.outcome === 'resolved' && self.instance.scopeId !== consumer.id) {
    return { reason: `events from '${from}' reach this tenant's home scope of '${vertical}', not this install` };
  }
  if (self.outcome !== 'resolved') {
    return { reason: `'${vertical}' has several installs and no active home scope in this tenant — delivery waits until it has one` };
  }
  const producer = resolveVerticalInstanceFrom(scopes, exactIn(consumer.tenantId), from);
  if (producer.outcome !== 'resolved') {
    return {
      reason:
        producer.outcome === 'not-installed'
          ? `'${from}' is not installed in this tenant`
          : `'${from}' has several installs and no active home scope in this tenant — delivery waits until it has one`,
    };
  }
  return { source: { vertical: from, scopeId: producer.instance.scopeId } };
}

/** A consumer's declared imports, grouped by the vertical they come from. */
function wantsBySource(consumes: ImportState['consumes'], only: (from: string) => boolean = () => true): Map<string, WantedEvent[]> {
  const bySource = new Map<string, WantedEvent[]>();
  for (const c of consumes) {
    if (!only(c.from)) continue;
    const list = bySource.get(c.from) ?? [];
    list.push({ type: c.type, schemaVersion: c.schemaVersion });
    bySource.set(c.from, list);
  }
  return bySource;
}

async function sweepEdge(
  reach: CrossVerticalReach,
  scopes: readonly Scope[],
  consumer: Scope,
  from: string,
  wants: WantedEvent[],
  state: ImportState,
  budget: number,
): Promise<CrossVerticalEdge> {
  const vertical = consumer.vertical!;
  const edge = (
    rest: Partial<CrossVerticalEdge> & Pick<CrossVerticalEdge, 'state'>,
  ): CrossVerticalEdge => ({
    tenantId: consumer.tenantId,
    consumer: { scopeId: consumer.id, vertical },
    producer: { vertical: from, scopeId: null },
    delivered: 0,
    deadLettered: 0,
    withheld: 0,
    duplicates: 0,
    ...rest,
  });
  const ends = edgeEnds(scopes, consumer, from);
  if ('reason' in ends) return edge({ state: 'unresolved', reason: ends.reason });
  const { source } = ends;
  const at = { producer: source };
  const after = state.cursors.find((c) => c.source === source.scopeId)?.cursor ?? null;
  try {
    const batch = await reach.readExports(consumer.tenantId, source.scopeId, {
      consumer: vertical as ExportReadInput['consumer'],
      after,
      wants,
      limit: budget,
    });
    const unexported = batch.unexported.length ? { unexported: batch.unexported } : {};
    if (batch.paused) {
      return edge({
        ...at,
        ...unexported,
        state: 'paused',
        reason:
          `paused: producer '${from}' does not grant vertical:${vertical} ${batch.paused.missing.join(', ')} — ` +
          `nothing was read; the backlog waits in its outbox`,
      });
    }
    if (batch.next === null || (batch.events.length === 0 && batch.withheld.length === 0)) {
      return edge({ ...at, ...unexported, state: 'idle' });
    }
    const result = await reach.deliver(consumer.tenantId, consumer.id, {
      source,
      after,
      next: batch.next,
      events: batch.events,
      withheld: batch.withheld,
    });
    if (result.paused) {
      return edge({
        ...at,
        ...unexported,
        state: 'paused',
        reason: `paused: consumer '${vertical}' refused '${from}' — ${result.paused.reason}; the backlog waits in the producer's outbox`,
      });
    }
    if (result.stale) {
      return edge({ ...at, state: 'stale', reason: 'the consumer\'s watermark moved under this pass; the next pass reads from where it is' });
    }
    return edge({
      ...at,
      ...unexported,
      state: 'delivered',
      delivered: result.delivered,
      deadLettered: result.deadLettered,
      withheld: result.withheld,
      duplicates: result.duplicates,
      ...(batch.more ? { more: true } : {}),
    });
  } catch (err) {
    return edge({ ...at, state: 'failed', reason: message(err), failure: factsOf(err) });
  }
}

// -- edge health (#1705 PR 3) ---------------------------------------------------------------


/** Where a consumer's door stands for each peer, as `admin.peerGrantsStatus` answers it. */
type DoorRead = (
  tenantId: TenantId,
  scopeId: ScopeId,
) => Promise<readonly { vertical: string; calls: string; switchedOff?: { reason: string } | null }[]>;

/**
 * Where every cross-vertical edge of one tenant stands, read LIVE (#1705 PR 3): the view behind
 * the console's and the dashboard's edge health.
 *
 * It is the sweep's own walk with the delivery taken out. It uses the same reach, the same
 * narrowing (`candidates`, which keeps it off scopes that import nothing), and the same resolution
 * of both ends (`edgeEnds`). So it cannot disagree with the next pass about which edges exist or
 * where they point. Per edge it makes one probe read of the producer after the watermark,
 * `limit: 1`, which tells behind from caught up and dates the oldest waiting event. That read is the
 * producer's own `readExportedEvents`, gated and audited as on a pass, and nothing it returns is
 * delivered or kept. The consumer's door is read from its peer switch (`peerGrantsStatus`), because
 * a consumer refusing the producer is visible only at delivery otherwise. The tenant's recent
 * `vertical-events` sweep-run rows add the last pass that delivered and the last that did not.
 *
 * `focus` narrows it to one scope's edges, the ones into it and out of it: a per-app view asks
 * nothing about the rest of the tenant. Out of it means consumers the narrowing names for the
 * focus's vertical (`hint.from`), so the registry, not a scope, decides who is asked.
 *
 * Cost per view: one directory read, the narrowing, then per importing scope one `importState`
 * and one door read, per edge one probe read and one or two sweep-run reads. It is bounded by the
 * tenant, never the fleet.
 *
 * Who the reads are audited as: the directory, door and history reads as `actor`, the viewer the
 * caller names. The reach's reads (`importState`, the probe) are audited as whatever actor the
 * reach was built with. On the control plane that is the sweep's own actor, since it is the
 * sweep's reach, so those rows read as the platform's, not the viewer's.
 *
 * `unavailable` is its own state: a side that could not be asked gets no health, and no
 * surface may show it as healthy.
 */
export async function crossVerticalHealth(
  host: ScopeHost,
  options: {
    actor: PlatformActorId;
    tenantId: TenantId;
    crossVertical?: CrossVerticalOptions;
    /** Only this scope's edges: into it, and out of it. */
    focus?: ScopeId;
    /**
     * Where the consumer's door stands for each peer. Default: `admin.peerGrantsStatus`, which on
     * the shared control plane reaches the consumer's deployment through its peer-switch
     * delegation and adds who switched a peer off, and why. A host that serves the scope itself
     * without that delegation may pass its own far end (`peerGrantsStatusLocal`) instead.
     */
    door?: DoorRead;
    /** Epoch ms. Injectable so a test pins the lag. */
    now?: () => number;
    concurrency?: number;
  },
): Promise<EdgeHealthReport> {
  const { actor, tenantId } = options;
  const now = options.now ?? Date.now;
  const concurrency = options.concurrency ?? 8;
  const report: EdgeHealthReport = {
    tenantId,
    checkedAt: new Date(now()).toISOString() as EdgeHealthReport['checkedAt'],
    edges: [],
    unavailable: null,
    history: { available: true, reason: null },
  };
  const cv = options.crossVertical ?? {};
  // No reach, on a host whose apps live in their own deployments (the shared control plane without
  // DISPATCH): this host's own verbs cannot see a single hosted scope, and its registered modules
  // import nothing, so the default would report "no edges". That is an answer it cannot give.
  if (!cv.reach && host.servesScopesElsewhere?.()) {
    report.unavailable =
      "edge health cannot reach the deployments that serve this tenant's apps: no cross-app reach is " +
      'configured on this control plane (DISPATCH / WIRE_PLATFORM_KEY)';
    return report;
  }
  const reach: CrossVerticalReach = cv.reach ?? {
    importState: (t, s) => host.admin.importState(actor, t, s),
    readExports: (t, s, input) => host.admin.readExportedEvents(actor, t, s, input),
    deliver: () => Promise.reject(new Error('edge health never delivers')),
  };
  const candidatesOf: NonNullable<CrossVerticalReach['candidates']> =
    reach.candidates?.bind(reach) ??
    ((scopes) => ((host.registeredImports?.() ?? []).length > 0 ? scopes : []));
  const doorOf: DoorRead =
    options.door ?? ((t, s) => host.admin.peerGrantsStatus(actor, { tenantId: t, scopeId: s }));
  const knownImporters = new Set<string>();
  const known = (ids: readonly ScopeId[]) => {
    for (const id of ids) knownImporters.add(id);
  };

  const listed = await (async () => {
      const { scopes, judged } = edgeScopes(await host.admin.listScopes(actor, { status: [...EDGE_SCOPE_STATUSES], tenantId }));
      if (options.focus === undefined) return { judged, candidates: await candidatesOf(scopes, { known }) };
      const focus = scopes.find((s) => s.id === options.focus);
      if (!focus) return { judged, candidates: [] as readonly Scope[] };
      const [into, outOf] = await Promise.all([
        candidatesOf([focus], { known }),
        candidatesOf(scopes, { from: focus.vertical, known }),
      ]);
      return { judged, focus, candidates: [...into, ...outOf.filter((c) => c.id !== focus.id)] };
    })().then(
      (v) => ({ ok: true as const, ...v }),
      (err: unknown) => ({ ok: false as const, error: message(err) }),
    );
  if (!listed.ok) {
    report.unavailable = `could not list this tenant's apps that import events: ${listed.error}`;
    return report;
  }
  const { judged, candidates } = listed;
  const focusScope = 'focus' in listed ? listed.focus : undefined;
  const focusVertical = focusScope?.vertical;

  // Which sweep-run unit each edge's history is filed under: `<consumer>:<producer vertical>`,
  // or `<consumer>:*` for a consumer that could not be asked (whatever the view tags it with).
  const unitOf = new Map<EdgeHealth, string>();

  await mapBounded(candidates, concurrency, async (consumer) => {
    const vertical = consumer.vertical ?? '';
    const edge = (from: string, rest: Partial<EdgeHealth> & Pick<EdgeHealth, 'state'>): EdgeHealth => ({
      tenantId,
      consumer: { scopeId: consumer.id, vertical },
      producer: { vertical: from, scopeId: null },
      reason: null,
      watermark: null,
      oldestPending: null,
      lagMs: null,
      unexported: [],
      lastDelivered: null,
      lastProblem: null,
      ...rest,
    });
    const filed = (e: EdgeHealth, unitFrom: string): EdgeHealth => {
      unitOf.set(e, `${consumer.id}:${unitFrom}`);
      return e;
    };
    // Into the focus, every source. Into anyone else, only the focus's own vertical.
    const wanted = (from: string) => focusVertical === undefined || consumer.id === options.focus || from === focusVertical;
    // The consumer's imports and its door, together: the door read is wasted only on a consumer
    // that turns out to import nothing, which the narrowing has already made rare.
    const [stateRead, doorRead] = await Promise.all([
      reach.importState(tenantId, consumer.id).then(
        (state) => ({ ok: true as const, state }),
        (err: unknown) => ({ ok: false as const, error: message(err) }),
      ),
      doorOf(tenantId, consumer.id).then(
        (entries) => ({ ok: true as const, entries }),
        (err: unknown) => ({ ok: false as const, error: message(err) }),
      ),
    ]);
    // A consumer that could not be asked names no producer ('*'). Seen from a focused PRODUCER,
    // though, it is one of that producer's consumers (the narrowing named it for the focus's
    // vertical), so it is tagged with the focus: a view of the producer must show the failure
    // rather than filter out an edge whose other end is unknown.
    const unasked = (reason: string): EdgeHealth =>
      filed(
        focusScope && consumer.id !== focusScope.id
          ? edge(focusScope.vertical, { state: 'unavailable', reason, producer: { vertical: focusScope.vertical, scopeId: focusScope.id } })
          : edge('*', { state: 'unavailable', reason }),
        '*',
      );
    if (!stateRead.ok) {
      report.edges.push(unasked(`could not ask this app what it imports: ${stateRead.error}`));
      return;
    }
    const state = stateRead.state;
    if (state.consumes.length === 0) {
      if (knownImporters.has(consumer.id)) {
        report.edges.push(
          unasked(
            "the version registry says this app's code imports events, but its deployment answers that it " +
              'imports nothing — it is not running the version the registry names; redeploy or reconcile it',
          ),
        );
      }
      return;
    }
    // Unreadable is not "open": the edge keeps its probe's state, and the reason says so.
    const door = doorRead.ok
      ? new Map(doorRead.entries.map((e) => [e.vertical, { calls: e.calls, reason: e.switchedOff?.reason ?? null }]))
      : null;
    const sources = [...wantsBySource(state.consumes, wanted)];
    await mapBounded(sources, concurrency, async ([from, wants]) => {
      report.edges.push(filed(await edgeHealthOf(from, wants), from));
    });

    async function edgeHealthOf(from: string, wants: WantedEvent[]): Promise<EdgeHealth> {
      const ends = edgeEnds(judged, consumer, from);
      if ('reason' in ends) return edge(from, { state: 'unresolved', reason: ends.reason });
      const { source } = ends;
      const cursor = state.cursors.find((c) => c.source === source.scopeId) ?? null;
      const at = {
        producer: source,
        watermark: cursor?.cursor ? { cursor: cursor.cursor, updatedAt: cursor.updatedAt } : null,
      };
      let probe: ExportedBatch;
      try {
        probe = await reach.readExports(tenantId, source.scopeId, {
          consumer: vertical as ExportReadInput['consumer'],
          after: cursor?.cursor ?? null,
          wants,
          limit: 1,
        });
      } catch (err) {
        return edge(from, { ...at, state: 'unavailable', reason: `could not ask '${from}' what is waiting: ${message(err)}` });
      }
      const unexported = probe.unexported;
      if (probe.paused) {
        return edge(from, {
          ...at,
          unexported,
          state: 'paused',
          reason: `'${from}' does not grant vertical:${vertical} ${probe.paused.missing.join(', ')} — nothing moves; the backlog waits in its outbox`,
        });
      }
      const first = [...probe.events, ...probe.withheld].sort((a, b) => (a.id < b.id ? -1 : 1))[0];
      const oldestPending = first ? { id: first.id, occurredAt: first.occurredAt } : null;
      const occurred = first ? Date.parse(first.occurredAt) : NaN;
      const lagMs = first && Number.isFinite(occurred) ? Math.max(0, Math.floor(now() - occurred)) : null;
      const pending = { ...at, unexported, oldestPending, lagMs };
      const gate = door?.get(from);
      if (gate && gate.calls !== 'on') {
        return edge(from, {
          ...pending,
          state: 'paused',
          reason:
            gate.calls === 'off'
              ? `this app has '${from}' switched off${gate.reason ? ` (${gate.reason})` : ''} — nothing is delivered; the backlog waits in the producer's outbox`
              : `this app holds no grant for '${from}' — its door refuses the delivery; the backlog waits in the producer's outbox`,
        });
      }
      // Caught up means nothing is waiting, which an unread door cannot change, so its reason is
      // null as the contract says. Behind with an unread door says so: whether the next pass
      // delivers depends on it.
      if (!first) return edge(from, { ...pending, state: 'caught-up', reason: null });
      const doorNote = doorRead.ok ? '' : ` (whether this app admits '${from}' could not be read: ${doorRead.error})`;
      return edge(from, {
        ...pending,
        state: 'behind',
        reason: `events are waiting past the watermark; the next pass takes them${doorNote}`,
      });
    }
  });
  // The history, read per edge: the last pass that delivered, and the last that did not when it is
  // newer. Per edge rather than one window over the tenant, so a noisy edge's rows cannot push a
  // quiet edge's last delivery out of the read. One read when the newest row is a delivery, two
  // otherwise. A failed read costs the history, never the live state.
  await mapBounded(report.edges, concurrency, async (e) => {
    const unit = unitOf.get(e);
    if (unit === undefined) return;
    try {
      const runs = (filter: { outcome?: 'ok' }) =>
        host.admin.listSweepRuns(actor, { kind: 'vertical-events', tenantId, unit, limit: 1, ...filter });
      const [latest] = await runs({});
      if (!latest) return;
      if (latest.outcome === 'ok') {
        e.lastDelivered = { at: latest.at };
        return;
      }
      const [ok] = await runs({ outcome: 'ok' });
      e.lastDelivered = ok ? { at: ok.at } : null;
      e.lastProblem = { at: latest.at, outcome: latest.outcome as 'failed' | 'skipped', error: latest.error ?? null };
    } catch (err) {
      report.history = { available: false, reason: `the sweep history could not be read: ${message(err)}` };
    }
  });
  report.edges.sort(
    (a, b) =>
      a.consumer.vertical.localeCompare(b.consumer.vertical) ||
      a.consumer.scopeId.localeCompare(b.consumer.scopeId) ||
      a.producer.vertical.localeCompare(b.producer.vertical),
  );
  return report;
}

/**
 * One read→ship→stamp cycle over ONE scope's outbox (#1334). Returns how many
 * events shipped, so the caller can tell a full batch (more waiting) from a
 * partial one (caught up).
 *
 * The order is the safety property, exactly as it is for the access log, and the
 * reason the two verbs are separate:
 *
 *   1. read the oldest undrained events (bounded — a tick has a budget);
 *   2. ship them, and let the sink confirm durability before returning;
 *   3. only then stamp `drainedAt`.
 *
 * Reversing 2 and 3 would let one failed upload mark events as shipped that never
 * left — and unlike the access log, nothing downstream would ever notice, because
 * the stamp is the only record of what the lake is supposed to hold. A repeat is
 * the acceptable failure here; a silent hole is not.
 *
 * Nothing is pruned here. The stamp is what licenses the prune the phase runs after this
 * (`pruneDrainedEvents`, #1334), once `outboxRetentionDays` have passed and nothing local
 * still needs the row.
 *
 * What the read stepped over (#1636) comes back beside the count, for the report —
 * and ONLY for the report: those rows were never in `events`, so nothing here can
 * ship or stamp them. A host too old to say leaves it undefined.
 *
 * **And every event is parsed here, by the published `drainedEvent`, before the sink sees
 * it** (#1641). This is the last point before an append-only lake, and it is the control
 * plane's: a hosted scope's events arrive over HTTP from the vertical's own deployment,
 * decoded by whatever adapter version that vertical was pushed with. A vertical older
 * than #1636 decodes the envelope and copies its lifted columns unvalidated, so without
 * this parse a corrupt one would still ship — the invariant would hold only for verticals
 * new enough to hold it themselves. An event that fails is treated exactly as the read's
 * own skips are: not shipped, not stamped, and folded into `skipped`.
 *
 * **A full batch with nothing in it the lake took is stepped past** (#4479). Those events stay
 * undrained, so they would be every later batch too and the scope would stand still. The drain reads
 * the batch behind them, by offset, up to `UNDRAINED_SCAN_FACTOR` reads, and `skipped` counts what all
 * of them left out. A scope refused that deep ships nothing and says how much it is holding.
 */
/**
 * The three directory calls one event drain makes. A `ScopeHost` is one; so is a script-side lake
 * writer's (K-74), which reads and ships its own scope and seals and stamps through the platform.
 */
export type EventDrainHost = { admin: Pick<HostAdmin, 'readUndrainedEvents' | 'markEventsDrained' | 'sealSubjectPayloads'> };

export async function drainScopeEvents(
  host: EventDrainHost,
  options: Pick<PlatformSweepOptions, 'actor'>,
  sink: EventSink,
  /**
   * `holdFrom` (K-69 check mode) holds the batch if every event is that young. `brokerHoldFrom`
   * (K-74 backstop) holds each young event for its broker, including beside older events.
   * `brokerOverdueBefore` (G, #3473) counts the held events older than it (`overdue`): those the
   * backstop's own hold would have shipped, which a retired scope leaves to its broker instead.
   */
  input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    budget: number;
    holdFrom?: string;
    brokerHoldFrom?: string;
    brokerOverdueBefore?: string;
    /** #4364: asked after the read and before the ship, only when there is something to ship. `true` ships nothing. */
    ownedElsewhere?: () => Promise<boolean>;
  },
): Promise<{
  shipped: number;
  /** Events the scope really stamped. ABSENT when nothing shipped. Fewer than `shipped`: some were stamped already. */
  stamped?: number;
  skipped?: UndrainedSkipped;
  held?: number;
  overdue?: number;
  /** #4364: the scope has more waiting, since about this instant; `elsewhere`, another runner ships it. */
  left?: { behindSince: string; elsewhere?: true };
}> {
  // #4479: a full batch the lake refused whole, schema or sink, would be the next pass's batch too, and
  // the events behind it would never ship. So the drain reads the batch behind it, up to the read's own
  // depth, and counts what it stepped over in all of them. Only past refusals: a held event stops it,
  // since the events behind it are younger still, and so does a host that did not take the offset.
  let offset = 0;
  let before: UndrainedSkipped | undefined;
  for (let step = 1; ; step += 1) {
    const read = await host.admin.readUndrainedEvents(
      options.actor,
      input.tenantId,
      input.scopeId,
      input.budget,
      ...(offset > 0 ? [{ offset }] : []),
    );
    if (offset > 0 && read.offset !== offset) return { shipped: 0, ...(before ? { skipped: before } : {}) };
    const looked = read.length + (read.skipped?.count ?? 0);
    const behind = step < UNDRAINED_SCAN_FACTOR && (read.length === input.budget || looked >= input.budget * UNDRAINED_SCAN_FACTOR);
    // A plain array to the sink, of the published schema's own output: nothing typed as a
    // DrainedEvent reaches the lake unless the schema accepted it here.
    const events: DrainedEvent[] = [];
    const refused: string[] = [];
    for (const event of read) {
      const parsed = drainedEvent.safeParse(event);
      if (parsed.success) events.push(parsed.data);
      else refused.push(String((event as { id?: unknown } | null)?.id));
    }
    let skipped = skippedSum(before, skippedOf(read.skipped, refused));
    if (events.length === 0) {
      if (behind) {
        offset += looked;
        before = skipped;
        continue;
      }
      return { shipped: 0, skipped };
    }
    // IDs keep rising when the wall clock steps back, so even the first event may be held while an
    // older one later in the batch can ship. Only the events we send may be stamped.
    const { holdFrom, brokerHoldFrom } = input;
    if (holdFrom !== undefined && events.every((event) => event.occurredAt >= holdFrom)) return { shipped: 0, skipped, held: events.length };
    const due = brokerHoldFrom === undefined ? events : events.filter((event) => event.occurredAt < brokerHoldFrom);
    const held = events.length - due.length;
    const overdueBefore = input.brokerOverdueBefore;
    const overdue = brokerHoldFrom === undefined || overdueBefore === undefined
      ? 0
      : events.filter((event) => event.occurredAt >= brokerHoldFrom && event.occurredAt < overdueBefore).length;
    const late = overdue > 0 ? { overdue } : {};
    if (due.length === 0) return { shipped: 0, skipped, held, ...late };
    if (input.ownedElsewhere && (await input.ownedElsewhere())) {
      return { shipped: 0, skipped, left: { behindSince: due[0]!.occurredAt, elsewhere: true } };
    }
    // #3464: sealed here, after the parse and the hold and before the ship, so every path that ships
    // through this function (the pass, a scope's kicked drain, a redrain's re-ship) seals alike.
    const shipping = await sealLakePayloads(host, options.actor, input, due);
    const answer = await sink.ship({ tenantId: input.tenantId, scopeId: input.scopeId }, shipping);
    const unfit = new Set(answer.refused);
    const landed = unfit.size === 0 ? due : due.filter((e) => !unfit.has(e.id));
    if (unfit.size > 0) skipped = skippedSum(before, skippedOf(read.skipped, [...refused, ...unfit]));
    // Nothing landed: the batch is all events the lake cannot hold, and there is nothing to stamp.
    if (landed.length === 0) {
      if (held === 0 && behind) {
        offset += looked;
        before = skipped;
        continue;
      }
      return { shipped: 0, skipped, ...(held > 0 ? { held } : {}), ...late };
    }
    const stamped = await host.admin.markEventsDrained(
      options.actor,
      input.tenantId,
      input.scopeId,
      landed.map((e) => e.id),
    );
    return {
      shipped: landed.length,
      stamped,
      skipped,
      ...(held > 0 ? { held } : {}),
      ...late,
      ...(due.length === input.budget ? { left: { behindSince: due[due.length - 1]!.occurredAt } } : {}),
    };
  }
}

/**
 * What the event drain says when the host holds no wrapping key to seal with: what to do, and
 * that nothing is lost while it waits (only a row the lake has taken is ever pruned, `outbox-prune.ts`).
 */
export const LAKE_SEAL_KEY_MISSING =
  'event drain: the lake seals personal data and this host holds no wrapping key, so this scope ships nothing. ' +
  'Give the host its wrapping key. Until then its events wait in the outbox, ' +
  'unshipped and unstamped, and none is lost.';

/**
 * #3464: the batch with every classified payload sealed under its subject's key, in one
 * `sealSubjectPayloads` call (the directory holds the keys; a shred tombstones them). Returns new
 * events; the input is not changed. An event with no personal data, or no payload (a redacted
 * one), passes as it is. A refusal, the subject being tombstoned, ships `null`: the same absence a
 * live redaction leaves, and no key is minted. Anything thrown propagates, so the caller ships
 * nothing. The schema already refuses a classified event with no subject; one that got past it is
 * shipped with no payload rather than in the clear.
 */
async function sealLakePayloads(
  host: EventDrainHost,
  actor: PlatformActorId,
  scope: { tenantId: TenantId; scopeId: ScopeId },
  events: readonly DrainedEvent[],
): Promise<DrainedEvent[]> {
  const targets: { index: number; subjectId: string; plaintext: string }[] = [];
  const out = events.map((e) => ({ ...e }));
  events.forEach((e, index) => {
    if (e.piiClass === 'none' || e.payload === undefined || e.payload === null) return;
    if (!e.subjectId) {
      out[index]!.payload = null;
      return;
    }
    targets.push({ index, subjectId: e.subjectId, plaintext: JSON.stringify(e.payload) });
  });
  if (targets.length === 0) return out;
  const sealed = await host.admin
    .sealSubjectPayloads(actor, scope.tenantId, scope.scopeId, targets.map(({ subjectId, plaintext }) => ({ subjectId, plaintext })))
    .catch((err: unknown) => {
      // A host with no wrapping key: say what to do, not the credential store's words.
      if ((err as { name?: unknown } | null)?.name !== 'SecretBoxUnconfiguredError') throw err;
      throw new SecretBoxUnconfiguredError(LAKE_SEAL_KEY_MISSING);
    });
  if (sealed.length !== targets.length) {
    throw new Error(`event drain: the sealer answered ${sealed.length} of ${targets.length} payloads; nothing shipped`);
  }
  targets.forEach((t, i) => {
    const cell = sealed[i];
    out[t.index]!.payload = cell ? ({ __sealed: { keyId: cell.keyId, ciphertext: cell.ciphertext } } satisfies LakeSealedPayload) : null;
  });
  return out;
}

/**
 * The read's own skip, plus the events this side refused (#1641): one count, exact, and the
 * ids capped as the read caps them. Undefined when there was neither — a clean pass reports
 * nothing rather than a zero.
 */
function skippedOf(read: UndrainedSkipped | undefined, refused: string[]): UndrainedSkipped | undefined {
  const count = (read?.count ?? 0) + refused.length;
  if (count === 0) return undefined;
  return { count, eventIds: [...(read?.eventIds ?? []), ...refused].slice(0, UNDRAINED_SKIPPED_IDS) };
}

/** #4479: two batches' skips as one, the count exact and the ids capped as one read caps them. */
function skippedSum(a: UndrainedSkipped | undefined, b: UndrainedSkipped | undefined): UndrainedSkipped | undefined {
  if (!a || !b) return a ?? b;
  return { count: a.count + b.count, eventIds: [...a.eventIds, ...b.eventIds].slice(0, UNDRAINED_SKIPPED_IDS) };
}

/**
 * One ship→delete cycle over the access log. Split out because the ORDER is the
 * whole safety property and deserves to be readable in one screen:
 *
 *   1. read the oldest undrained rows (bounded — a tick has a budget);
 *   2. ship them, and let the sink confirm durability before returning;
 *   3. only then delete what was shipped, by its ids (`deleteShippedAccessLog`: the stamp
 *      and the prune of those rows as one write, with both admin entries);
 *   4. prune rows stamped `drainedAt` by an earlier release.
 *
 * Reversing 2 and 3 would let one failed upload delete evidence permanently. A tick that
 * dies between 2 and 3 leaves the rows undrained, and the next one ships them again. Step 4
 * prunes independently of what this pass shipped — rows stamped by a tick of the earlier
 * release whose prune was interrupted are exactly as eligible, so the cycle self-heals.
 *
 * The log never reaches empty, and should not: the read in step 1 is itself a staff
 * read and records one row (K-24 — reading the record of who looked is a read). That
 * row drains on the next tick. A permanently-one-row-behind log is the honest shape of
 * an audit trail that audits its own draining.
 */
async function sweepAccessLog(
  host: ScopeHost,
  options: PlatformSweepOptions,
  sink: AccessLogSink,
  out: AccessLogSweepReport,
): Promise<void> {
  const batch = options.accessLogBatch ?? ACCESS_LOG_BATCH;
  const batches = options.accessLogBatchesPerPass ?? ACCESS_LOG_BATCHES_PER_PASS;
  // #3326: batch after batch while each comes back full, up to `batches`. Each one is a whole
  // ship→stamp→prune cycle, so a throw in the third leaves the first two shipped and pruned,
  // and the report counts what really happened.
  for (let i = 0; i < batches; i++) {
    const pending = await host.admin.accessLog(options.actor, {
      drained: false,
      order: 'asc', // oldest first — the window closes from the back
      limit: batch,
    });
    if (pending.length > 0) {
      const { ref } = await sink.ship(pending);
      out.shipped += pending.length;
      out.ref = ref;
      // The stamp and the prune of what was just shipped, as one delete of exactly those rows: the
      // rows are written once as they leave, not stamped and then deleted. By their ids: a row is
      // removed only once its own shipment is confirmed. The admin log keeps both entries. A batch
      // set above what one call takes goes in slices, or the same rows would ship every pass.
      const ids = pending.map((r) => r.id);
      const drainedAt = instant.parse(new Date().toISOString());
      // The drain's entry names the object the sink confirmed and the rows put in it. Only when the sink
      // named something: a receipt never decides whether the drain runs.
      const shipment = typeof ref === 'string' && ref.length > 0 ? { ref, rows: pending.length } : undefined;
      for (let at = 0; at < ids.length; at += SHIPPED_ACCESS_IDS_MAX) {
        const left = await host.admin.deleteShippedAccessLog(options.actor, ids.slice(at, at + SHIPPED_ACCESS_IDS_MAX), drainedAt, shipment);
        out.marked += left;
        out.pruned += left;
      }
    }
    // Rows an earlier release stamped and did not prune: as eligible as ever.
    out.pruned += await host.admin.pruneAccessLog(options.actor, batch);
    if (pending.length < batch) return;
  }
}

/** A running sweeper; `stop()` prevents the next pass and cancels the pending timer. */
export interface PlatformSweeperHandle {
  stop(): void;
}

export interface StartPlatformSweeperOptions extends PlatformSweepOptions {
  /**
   * Milliseconds between the END of one pass and the START of the next — a gap,
   * not a fixed rate. Rescheduling only after a pass settles means two passes can
   * never overlap, even when a pass runs longer than the interval.
   */
  intervalMs: number;
  /** Observe each pass — for logging or a health metric. Never throws into the loop. */
  onPass?: (outcome: PlatformSweepReport | { error: string }) => void;
  /** Injected for tests; default to the runtime's timer. */
  setTimer?: (cb: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Drive `runPlatformSweep` on a self-rescheduling timer — the node/long-lived
 * runtime's trigger. (A Cloudflare deployment uses `scheduled()`/an alarm instead
 * and calls `runPlatformSweep` directly; both share the one unit of work.)
 *
 * Non-overlapping by construction: the next pass is scheduled only once the
 * current one settles, so a slow pass delays the next rather than stacking on it.
 */
export function startPlatformSweeper(
  host: ScopeHost,
  options: StartPlatformSweeperOptions,
): PlatformSweeperHandle {
  // At start, not on the first tick: a sweeper configured with a bad batch would otherwise
  // report the same refusal every interval and never run a pass.
  assertSweepBatches(options);
  const setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = options.clearTimer ?? ((h) => clearTimeout(h));
  let stopped = false;
  let handle: unknown;

  const tick = async (): Promise<void> => {
    if (stopped) return;
    try {
      options.onPass?.(await runPlatformSweep(host, options));
    } catch (err) {
      options.onPass?.({ error: message(err) });
    }
    if (!stopped) handle = setTimer(() => void tick(), options.intervalMs);
  };

  handle = setTimer(() => void tick(), options.intervalMs);
  return {
    stop() {
      stopped = true;
      if (handle !== undefined) clearTimer(handle);
    },
  };
}

const cmp = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);

/**
 * One pass of the storage-gauge phase (#1524): try the due share of the active scopes this
 * pass already reached and of the non-serving scopes that hold a store, record every attempt
 * in one directory call, then prune past retention. A failed read is an error entry; its
 * scope keeps its last sample and waits a day like any other.
 */

/**
 * K-69 (#3540): how much earlier than the gauge's `maxAgeMs` a canary scope named by
 * `platformRequestsCanaryWhen` is due: one hour, the width of the window it is named in.
 */
export const NET_CANARY_EARLY_MS = 3_600_000;

/** When the storage gauge last tried each scope: the one read a pass makes of its attempts. */
async function storageAttemptsOf(admin: HostAdmin, actor: PlatformActorId): Promise<ReadonlyMap<string, string>> {
  return new Map((await admin.listScopeStorageAttempts!(actor)).map((a) => [a.scopeId as string, a.attemptedAt]));
}

/** The gauge's due scopes among `candidates`: never tried first (by id), then the longest since their last attempt. */
function gaugeDue(candidates: readonly Scope[], tried: ReadonlyMap<string, string>, staleBefore: string, judgedDue?: ReadonlySet<string>): Scope[] {
  return candidates
    .filter((s) => {
      const at = tried.get(s.id);
      return at === undefined || at <= staleBefore || judgedDue?.has(s.id) === true;
    })
    .sort((a, b) => cmp(tried.get(a.id) ?? '', tried.get(b.id) ?? '') || cmp(a.id, b.id));
}

/**
 * K-69 (#3540): the intent drain net's daily canary (`platformRequestsLeftToNet`). Of the scopes the filter
 * would leave, those due for the storage gauge, at most its `batch`, stalest first, as the gauge orders them;
 * and the attempts read it judged them by, for the gauge to reuse. A reason instead where it cannot judge.
 */
async function netCanaryOf(
  admin: HostAdmin,
  options: PlatformSweepOptions,
  left: readonly Scope[],
): Promise<{ due: ReadonlySet<string>; tried: ReadonlyMap<string, string>; windowLeft: number } | { fellBack: 'no-canary' | 'attempts-unread' }> {
  const gauge = options.storageGauge;
  const batch = gauge?.batch ?? STORAGE_SAMPLE_BATCH;
  if (!gauge || typeof admin.listScopeStorageAttempts !== 'function' || typeof admin.recordScopeStorage !== 'function' ||
    !Number.isInteger(batch) || batch <= 0) {
    return { fellBack: 'no-canary' };
  }
  let tried: ReadonlyMap<string, string>;
  try {
    tried = await storageAttemptsOf(admin, options.actor);
  } catch {
    return { fellBack: 'attempts-unread' };
  }
  const nowAt = Date.parse((gauge.now ?? (() => new Date().toISOString()))());
  const when = options.platformRequestsCanaryWhen ?? (() => 'any' as const);
  const maxAgeMs = gauge.maxAgeMs ?? STORAGE_SAMPLE_MAX_AGE_MS;
  const staleBefore = new Date(nowAt - maxAgeMs).toISOString();
  const windowStaleBefore = new Date(nowAt - Math.max(0, maxAgeMs - NET_CANARY_EARLY_MS)).toISOString();
  // A window scope due an hour early is judged due; the rest at `maxAgeMs`, in one order, stalest first.
  const inWindow = new Set<string>();
  const pool: Scope[] = [];
  for (const s of left) {
    const at = when(s);
    if (at === false) continue;
    pool.push(s);
    if (at === 'window') {
      const tried_ = tried.get(s.id);
      if (tried_ !== undefined && tried_ <= windowStaleBefore) inWindow.add(s.id);
    }
  }
  const due = new Set(gaugeDue(pool, tried, staleBefore, inWindow).slice(0, batch).map((s) => s.id as string));
  // A window scope is due in a window only if never read or read a day ago; one never read sorts first anyway.
  let windowLeft = 0;
  for (const s of pool) if (when(s) === 'window' && !due.has(s.id) && (inWindow.has(s.id) || !tried.has(s.id))) windowLeft += 1;
  return { due, tried, windowLeft };
}

async function sweepStorageGauge(
  admin: HostAdmin,
  options: PlatformSweepOptions,
  gauge: StorageGaugeSweepOptions,
  reachedThisPass: ReadonlyMap<string, Scope>,
  report: PlatformSweepReport,
  listScopes: ScopeReader,
  /** The attempts the intent drain's canary already read this pass (`netCanaryOf`), so they are read once. */
  triedRead?: ReadonlyMap<string, string>,
  /** The canary's scopes its drain did not reach: each gets a declined attempt, so it waits its day. */
  canaryUnreached: readonly { scope: Scope; code?: ScopeVisitFailure }[] = [],
  /** The canary's scopes, judged due by it (an hour early where `platformRequestsCanaryWhen` named them). */
  canaryDue?: ReadonlySet<string>,
): Promise<StorageGaugeSweepReport> {
  const out: StorageGaugeSweepReport = {
    reached: reachedThisPass.size,
    resting: 0,
    due: 0,
    deferred: 0,
    read: 0,
    failed: 0,
    skipped: 0,
    unsupported: 0,
    recorded: 0,
    pruned: 0,
  };
  const batch = gauge.batch ?? STORAGE_SAMPLE_BATCH;
  const maxAgeMs = gauge.maxAgeMs ?? STORAGE_SAMPLE_MAX_AGE_MS;
  const now = gauge.now ?? (() => new Date().toISOString());
  try {
    if (batch > 0) {
      // Not one archived before it ever held data (`holdsStore`): reading it would create the
      // spine it never had, and bill it.
      const resting = (
        await listScopes({ status: STORED_SCOPE_STATUSES.filter((s) => s !== 'active') })
      ).filter(holdsStore);
      out.resting = resting.length;
      const candidates = [...reachedThisPass.values(), ...resting.filter((s) => !reachedThisPass.has(s.id))];
      const tried = triedRead ?? (await storageAttemptsOf(admin, options.actor));
      const due = gaugeDue(candidates, tried, new Date(Date.parse(now()) - maxAgeMs).toISOString(), canaryDue);
      const take = due.slice(0, batch);
      out.due = due.length;
      out.deferred = due.length - take.length;
      // The canary's unreached scopes: a declined attempt each (no size, no error), in the gauge's own write.
      const declinedAt = now();
      const declined: ScopeStorageReadingInput[] = canaryUnreached.map(({ scope: s, code }) => ({
        tenantId: s.tenantId, scopeId: s.id, bytes: null, readAt: declinedAt, ...(code ? { code } : {}),
      }));
      out.skipped += declined.length;
      if (gauge.owner) {
        // K-69 (#3540): the tenant's alarm reads them; no attempt is recorded here (see `owner`). A
        // tenant whose owner fails is skipped for the rest of the pass and its slots refilled from the
        // scopes due after the batch, stalest first, so it cannot keep every other tenant out.
        let handed = 0;
        const failing = new Set<string>();
        let rest: readonly Scope[] = due;
        for (let round = 0; round < STORAGE_GAUGE_HANDOFF_ROUNDS && handed < batch; round += 1) {
          const chunk = rest.filter((s) => !failing.has(s.tenantId)).slice(0, batch - handed);
          if (chunk.length === 0) break;
          const inChunk = new Set(chunk.map((s) => s.id as string));
          rest = rest.filter((s) => !inChunk.has(s.id));
          let failed: ReadonlySet<string>;
          try {
            failed = new Set((await gauge.owner.handOver(chunk)).failedTenants);
          } catch {
            // The owner logged it; nothing was recorded, so the next pass hands them over again.
            failed = new Set(chunk.map((s) => s.tenantId as string));
          }
          for (const t of failed) failing.add(t);
          handed += chunk.filter((s) => !failed.has(s.tenantId)).length;
        }
        out.handedOver = handed;
        if (declined.length > 0) await admin.recordScopeStorage!(options.actor, declined);
      } else {
        const attempts: ScopeStorageReadingInput[] = [...declined];
        await mapBounded(take, options.concurrency ?? 8, async (s) => {
          const r = await readScopeStorage(gauge, s, now());
          attempts.push(r.attempt);
          out[r.outcome] += 1;
          out.unsupported += r.unsupported;
          if (r.error !== undefined) report.errors.push({ kind: 'storage', id: s.id, error: r.error, ...r.failure });
        });
        if (attempts.length > 0) out.recorded = (await admin.recordScopeStorage!(options.actor, attempts)).recorded;
      }
    }
    if (typeof admin.pruneScopeStorage === 'function') {
      out.pruned = await admin.pruneScopeStorage(options.actor, gauge.pruneBatch ?? STORAGE_GAUGE_PRUNE_BATCH);
    }
  } catch (err) {
    // A directory read or write failed: this pass's attempts are lost, never half-kept, and
    // the next pass finds the same scopes due.
    report.errors.push({ kind: 'storage', id: 'directory', ...thrown(err) });
  }
  return out;
}

/**
 * One scope's storage reading (#1524): the database size, and beside it the scope's stores (#2212)
 * and attachment bytes (#2501), each within `storeReadTimeoutMs`. Never throws: every failure is the
 * attempt's error. The storage-gauge phase takes it for each scope it reads, and so does a tenant's
 * alarm for each scope the phase handed it (K-69, #3540), so the two cannot read differently.
 */
export async function readScopeStorage(
  gauge: Pick<StorageGaugeSweepOptions, 'read' | 'readStores' | 'readAttachments' | 'storeReadTimeoutMs'>,
  s: Scope,
  readAt: string,
): Promise<ScopeStorageReadOutcome> {
  const attempt = { tenantId: s.tenantId, scopeId: s.id, readAt };
  let unsupported = 0;
  try {
    const bytes = await gauge.read(s);
    if (bytes === null) {
      // Declined, not failed — but still an attempt, so it waits a day like any other
      // rather than taking a slot ahead of every readable scope on every pass.
      return { attempt: { ...attempt, bytes: null }, outcome: 'skipped', unsupported };
    }
    if (!Number.isInteger(bytes) || bytes < 0) throw new Error(`not a size: ${String(bytes)}`);
    // The store read and the attachment read are each their own: a failure of one must not
    // throw away the database size just read, nor the other's reading, nor replace what the
    // day already holds of it. A read the deployment cannot make is not a failure and not a
    // size of 0: what it would measure is left as it is. Neither waits for the other, so a
    // slow scope holds its slot for one deadline, not two.
    const beside: Pick<ScopeStorageReadingInput, 'stores' | 'attachments'> = {};
    const timeoutMs = gauge.storeReadTimeoutMs ?? STORE_READ_TIMEOUT_MS;
    /** One read beside the database: its failure, or nothing. */
    const readBeside = async <T>(
      read: ((scope: Scope) => Promise<T | null>) | undefined,
      label: string,
      keep: (value: T) => void,
    ): Promise<{ error: string; code: ScopeVisitFailure; facts: FailureFacts } | undefined> => {
      if (!read) return undefined;
      try {
        const value = await withinDeadline(read.call(gauge, s), timeoutMs, `${label} of ${s.id}`);
        if (value !== null) keep(value);
      } catch (err) {
        if (!isUnsupported(err)) return { error: message(err), code: scopeVisitFailureOf(err), facts: factsOf(err) };
        unsupported += 1;
      }
      return undefined;
    };
    // Listed in a fixed order, so a scope failing both always reports them the same way.
    const failures = (
      await Promise.all([
        readBeside(gauge.readStores, 'scope store read', (stores) => {
          beside.stores = stores;
        }),
        readBeside(gauge.readAttachments, 'attachment read', (attachments) => {
          if (!Number.isInteger(attachments) || attachments < 0) throw new Error(`not a size: ${String(attachments)}`);
          beside.attachments = attachments;
        }),
      ])
    ).filter((failure) => failure !== undefined);
    if (failures.length > 0) {
      const error = failures.map((f) => f.error).join('; ');
      return { attempt: { ...attempt, bytes, ...beside, error, code: failures[0]!.code }, outcome: 'failed', unsupported, error, failure: failures[0]!.facts };
    }
    return { attempt: { ...attempt, bytes, ...beside }, outcome: 'read', unsupported };
  } catch (err) {
    const error = message(err);
    const code = scopeVisitFailureOf(err);
    if (isUnsupported(err)) return { attempt: { ...attempt, bytes: null, error, code }, outcome: 'failed', unsupported: unsupported + 1 };
    return { attempt: { ...attempt, bytes: null, error, code }, outcome: 'failed', unsupported, error, failure: factsOf(err) };
  }
}

/**
 * K-69 (#3540): one scope's storage reading taken and recorded by its tenant's alarm, for a scope the
 * storage-gauge phase handed its {@link StorageGaugeOwner}. Read as the phase reads ({@link
 * readScopeStorage}) and recorded in one directory call, as the phase records its batch. A reading
 * that fails is recorded as its attempt and waits a day, as in the pass; only a directory write that
 * fails throws, so the owner keeps the row and retries it. `scope` is the directory's record as the
 * alarm reads it now: one that no longer holds a store (reaped since, `holdsStore`) is not read, and
 * the answer is null.
 */
export async function takeScopeStorageReading(
  admin: Pick<HostAdmin, 'recordScopeStorage'>,
  actor: PlatformActorId,
  gauge: Pick<StorageGaugeSweepOptions, 'read' | 'readStores' | 'readAttachments' | 'storeReadTimeoutMs' | 'now'>,
  scope: Scope,
): Promise<(ScopeStorageReadOutcome & { recorded: number }) | null> {
  if (typeof admin.recordScopeStorage !== 'function') throw new Error('this host keeps no storage gauge');
  if (!holdsStore(scope)) return null;
  const r = await readScopeStorage(gauge, scope, (gauge.now ?? (() => new Date().toISOString()))());
  const { recorded } = await admin.recordScopeStorage(actor, [r.attempt]);
  return { ...r, recorded };
}

/** The newest attempt on record, as the run it leaves: `error` is null when it succeeded or none was made. */
interface PreviousAttempt {
  error: string | null;
  since: string | null;
  failures: number;
}

const NO_ATTEMPT: PreviousAttempt = { error: null, since: null, failures: 0 };

/** The newest of a ledger's attempts (#2501), and the run of identical failures it belongs to when it failed. */
function previousAttempt(
  attempts: readonly { attemptedAt: string; error: string | null; failingSince: string | null; failingCount: number | null }[],
): PreviousAttempt {
  let newest: (typeof attempts)[number] | undefined;
  for (const a of attempts) if (newest === undefined || a.attemptedAt > newest.attemptedAt) newest = a;
  return newest ? { error: newest.error, since: newest.failingSince ?? newest.attemptedAt, failures: newest.failingCount ?? 1 } : NO_ATTEMPT;
}

/**
 * A failure's run (#2501): the previous attempt's run carried on when this failure repeats its error,
 * a new run begun `at` otherwise. A repeated failure is a standing one, which reached the failure
 * digest when its run began; the run keeps its start and length on the ledger and in the report,
 * where the pass's log line shows them.
 */
function extendRun(previous: PreviousAttempt, error: string, at: string): { run: FailingRun; repeated: boolean } {
  const repeated = error === previous.error;
  return {
    repeated,
    run: { error, since: repeated && previous.since ? previous.since : at, failures: repeated ? previous.failures + 1 : 1 },
  };
}

/**
 * One pass of the request-rollup phase (#2501): read the oldest due days one at a time, record
 * each day's counts or its failure, then prune past retention. A failed day writes nothing of the
 * day, waits `retryMs` like any other attempt, and ends the pass's reads: the days after it stay
 * due. A failure that repeats the previous attempt's is a standing one (a credential, a dataset
 * name, an outage), reported when its streak began and not again until a read succeeds.
 */
async function sweepRequestRollup(
  admin: HostAdmin,
  actor: PlatformActorId,
  rollup: RequestRollupSweepOptions,
  report: PlatformSweepReport,
): Promise<RequestRollupSweepReport> {
  const out: RequestRollupSweepReport = {
    due: 0,
    deferred: 0,
    read: 0,
    failed: 0,
    repeated: 0,
    streak: null,
    saturated: 0,
    saturatedDays: [],
    recorded: 0,
    pruned: 0,
  };
  const batch = rollup.batch ?? REQUEST_ROLLUP_DAYS_PER_PASS;
  const months = rollup.retentionMonths === undefined ? BILLING_ROLLUP_RETENTION_MONTHS : rollup.retentionMonths;
  const now = rollup.now ?? (() => new Date().toISOString());
  try {
    const nowMs = Date.parse(now());
    if (batch > 0) {
      const reads = await admin.listRequestRollupDays!(actor);
      // A saturated day is a state of that day, not a failure of the read, so it belongs to no run.
      let previous = previousAttempt(reads.filter((r) => !r.saturated));
      const due = requestRollupDueDays({
        nowMs,
        reads,
        lookbackDays: rollup.lookbackDays ?? REQUEST_ROLLUP_LOOKBACK_DAYS,
        settleMs: rollup.settleMs ?? REQUEST_ROLLUP_SETTLE_MS,
        retryMs: rollup.retryMs ?? REQUEST_ROLLUP_RETRY_MS,
        horizon: billingRollupHorizon(nowMs, months),
      });
      const take = due.slice(0, batch);
      out.due = due.length;
      out.deferred = due.length - take.length;
      // One day at a time: each is one Analytics Engine query, and the account's query budget
      // is shared with every observability read.
      const saturated: string[] = [];
      for (const day of take) {
        try {
          const counts = await withinDeadline(
            rollup.read(day),
            rollup.readTimeoutMs ?? REQUEST_ROLLUP_READ_TIMEOUT_MS,
            'the request rollup read',
          );
          out.recorded += (await admin.recordRequestDay!(actor, { day, attemptedAt: now(), counts })).recorded;
          out.read += 1;
          // A read that succeeds ends any run, so a failure later in this pass starts a new one.
          previous = NO_ATTEMPT;
        } catch (err) {
          const error = message(err);
          const attemptedAt = now();
          if (isRequestRollupSaturated(err)) {
            // A standing state of this day, not a failed read: kept visible on the day's record,
            // never read again, and no reason to stop, so the days after it are still rolled up.
            out.saturated += 1;
            saturated.push(day);
            await admin.recordRequestDay!(actor, { day, attemptedAt, error, saturated: true }).catch(() => undefined);
            continue;
          }
          out.failed += 1;
          const { run, repeated } = extendRun(previous, error, attemptedAt);
          out.streak = run;
          if (repeated) out.repeated += 1;
          else report.errors.push({ kind: 'request-rollup', id: day, ...thrown(err) });
          // The failure is the day's attempt, so the day waits `retryMs` rather than taking a slot
          // on every pass. If even this write fails, the day is simply due again next pass.
          await admin
            .recordRequestDay!(actor, { day, attemptedAt, error, failingSince: run.since, failingCount: run.failures })
            .catch(() => undefined);
          // The next day would most likely fail the same way, and each read is a fleet-wide query
          // against the account's shared budget: one failure ends the pass's reads.
          break;
        }
      }
      // No read failed this pass and none succeeded (a success resets `previous`): a run the ledger
      // holds still stands, though this pass had nothing due to retry. It is reported as it is,
      // with no attempt added and nothing pushed to the digest, which mailed it when it began.
      if (out.streak === null && previous.error !== null && previous.since !== null) {
        out.streak = { error: previous.error, since: previous.since, failures: previous.failures };
      }
      // Each saturated day reaches the digest once, on the pass that found it: it is not read again.
      out.saturatedDays = saturated;
      if (saturated.length > 0) {
        report.errors.push({
          kind: 'request-rollup',
          id: 'saturated',
          error: `${saturated.length} day(s) hold more groups than one read answers and are kept unread: ${saturated.join(', ')}`,
          own: true,
        });
      }
    }
    if (typeof admin.pruneRequestDays === 'function') {
      out.pruned = await admin.pruneRequestDays(actor, rollup.pruneBatch ?? REQUEST_ROLLUP_PRUNE_BATCH, months);
    }
  } catch (err) {
    // A directory read or the prune failed: whatever days were recorded stay recorded, and the
    // next pass finds the rest due.
    report.errors.push({ kind: 'request-rollup', id: 'directory', ...thrown(err) });
  }
  return out;
}

/**
 * One pass of the scope-object phase (#3316): ask each due scope's data script for its object id,
 * one at a time, and record the answer or the failure. Only a failure to read the due list itself
 * reaches `errors`; a scope that cannot answer waits `retryMs` and shows in the report.
 */
async function sweepScopeObjects(
  admin: HostAdmin,
  actor: PlatformActorId,
  options: ScopeObjectsSweepOptions,
  report: PlatformSweepReport,
): Promise<ScopeObjectsSweepReport> {
  const out: ScopeObjectsSweepReport = { asked: 0, recorded: 0, failed: 0, failures: [] };
  try {
    const due = await admin.listScopeObjectsDue!(actor, {
      limit: options.batch ?? SCOPE_OBJECTS_PER_PASS,
      retryMs: options.retryMs ?? SCOPE_OBJECT_RETRY_MS,
    });
    for (const target of due) {
      out.asked += 1;
      const attemptedAt = new Date().toISOString();
      try {
        for (const objectId of [await options.read(target)].flat()) {
          await admin.recordScopeObject!(actor, { ...target, attemptedAt, objectId });
          out.recorded += 1;
        }
      } catch (err) {
        out.failed += 1;
        const error = message(err);
        if (out.failures.length < 3) out.failures.push(`${target.scopeId}: ${error}`);
        await admin.recordScopeObject!(actor, { ...target, attemptedAt, error }).catch(() => undefined);
      }
    }
  } catch (err) {
    report.errors.push({ kind: 'scope-objects', id: 'directory', ...thrown(err) });
  }
  return out;
}

/**
 * One pass of the Cloudflare cost rollup (#3316): the request rollup's loop (`sweepRequestRollup`)
 * over Cloudflare's analytics, read one day at a time, oldest first. A standing failure is reported
 * when its run begins and kept on the ledger after that.
 */
async function sweepCostRollup(
  admin: HostAdmin,
  actor: PlatformActorId,
  rollup: CostRollupSweepOptions,
  report: PlatformSweepReport,
): Promise<CostRollupSweepReport> {
  const out: CostRollupSweepReport = { due: 0, deferred: 0, read: 0, failed: 0, repeated: 0, streak: null, recorded: 0, pruned: 0 };
  const batch = rollup.batch ?? COST_ROLLUP_DAYS_PER_PASS;
  const months = rollup.retentionMonths === undefined ? BILLING_ROLLUP_RETENTION_MONTHS : rollup.retentionMonths;
  const now = rollup.now ?? (() => new Date().toISOString());
  try {
    const nowMs = Date.parse(now());
    if (batch > 0) {
      const reads = await admin.listCostRollupDays!(actor);
      let previous = previousAttempt(reads);
      // Counted already, from the catalog alone: without analytics there is nothing more to ask it.
      const counted = new Set(rollup.catalogOnly ? reads.filter((r) => r.readAt === null && r.error === null).map((r) => r.day) : []);
      const due = requestRollupDueDays({
        nowMs,
        reads,
        lookbackDays: rollup.lookbackDays ?? COST_ROLLUP_LOOKBACK_DAYS,
        settleMs: rollup.settleMs ?? COST_ROLLUP_SETTLE_MS,
        retryMs: rollup.retryMs ?? COST_ROLLUP_RETRY_MS,
        horizon: billingRollupHorizon(nowMs, months),
      }).filter((day) => !counted.has(day));
      const take = due.slice(0, batch);
      out.due = due.length;
      out.deferred = due.length - take.length;
      for (const day of take) {
        try {
          const usage = await withinDeadline(rollup.read(day), rollup.readTimeoutMs ?? COST_ROLLUP_READ_TIMEOUT_MS, 'the cost rollup read');
          out.recorded += (await admin.recordCostDay!(actor, { day, attemptedAt: now(), usage, ...(rollup.catalogOnly ? { catalogOnly: true } : {}) })).recorded;
          out.read += 1;
          previous = NO_ATTEMPT;
          if (rollup.onRecorded) {
            await rollup.onRecorded(day).catch((err: unknown) => {
              report.errors.push({ kind: 'cost-rollup', id: `${day}:after`, ...thrown(err) });
            });
          }
        } catch (err) {
          const error = message(err);
          const attemptedAt = now();
          out.failed += 1;
          const { run, repeated } = extendRun(previous, error, attemptedAt);
          out.streak = run;
          if (repeated) out.repeated += 1;
          else report.errors.push({ kind: 'cost-rollup', id: day, ...thrown(err) });
          // This day, and the two newest due, which the directory's present state still speaks for.
          // Never an earlier one: a day this pass has read would lose its analytics. Each is stamped
          // with the failure's instant, so the failed day, first in day order, stays the last attempt.
          if (rollup.count) {
            for (const counting of new Set([day, ...due.slice(-2).filter((d) => d > day)])) {
              if (reads.some((r) => r.day === counting && r.rows !== null)) continue;
              try {
                const usage = await withinDeadline(rollup.count(counting), rollup.readTimeoutMs ?? COST_ROLLUP_READ_TIMEOUT_MS, 'the catalog script count');
                out.recorded += (await admin.recordCostDay!(actor, { day: counting, attemptedAt, usage, catalogOnly: true })).recorded;
              } catch {
                // The day's failure is recorded below, and the count is asked for again with it.
              }
            }
          }
          await admin
            .recordCostDay!(actor, { day, attemptedAt, error, failingSince: run.since, failingCount: run.failures })
            .catch(() => undefined);
          break;
        }
      }
      if (out.streak === null && previous.error !== null && previous.since !== null) {
        out.streak = { error: previous.error, since: previous.since, failures: previous.failures };
      }
      if (rollup.readR2 && typeof admin.listCostR2Due === 'function' && typeof admin.recordCostR2 === 'function') {
        out.r2 = await sweepCostR2(admin, actor, rollup, rollup.readR2, nowMs, batch);
      }
    }
    if (typeof admin.pruneCostDays === 'function') {
      out.pruned = await admin.pruneCostDays(actor, rollup.pruneBatch ?? COST_ROLLUP_PRUNE_BATCH, months);
    }
  } catch (err) {
    report.errors.push({ kind: 'cost-rollup', id: 'directory', ...thrown(err) });
  }
  return out;
}

const DAY_MS = 86_400_000;

/** #3316: R2 alone for the read days inside R2's window that hold none, oldest first, up to `batch`. */
async function sweepCostR2(
  admin: HostAdmin,
  actor: PlatformActorId,
  rollup: CostRollupSweepOptions,
  readR2: NonNullable<CostRollupSweepOptions['readR2']>,
  nowMs: number,
  batch: number,
): Promise<CostR2SweepReport> {
  const out: CostR2SweepReport = { due: 0, read: 0, failed: 0, failure: null };
  const since = new Date(nowMs - R2_ANALYTICS_DAYS * DAY_MS).toISOString().slice(0, 10);
  const until = new Date(nowMs - DAY_MS).toISOString().slice(0, 10);
  const due = await admin.listCostR2Due!(actor, { since, until });
  out.due = due.length;
  for (const day of due.slice(0, batch)) {
    try {
      const r2 = await withinDeadline(readR2(day), rollup.readTimeoutMs ?? COST_ROLLUP_READ_TIMEOUT_MS, 'the R2 read');
      const result = await admin.recordCostR2!(actor, { day, r2 });
      if ('recorded' in result) out.read += 1;
    } catch (err) {
      out.failed += 1;
      out.failure = `${day}: ${message(err)}`;
      break;
    }
  }
  return out;
}

/**
 * One pass of the meter-snapshot phase (#2501): take the snapshot of the UTC day the pass runs in,
 * or the rows still outstanding when the day already has one, then prune past retention. A failed attempt writes nothing of the
 * day and is recorded, and the next pass of the day tries again. A failure that repeats the attempt
 * before it, across days too, is a standing one: reported when its run began, and not again until
 * a snapshot is taken.
 */
async function sweepMeterSnapshot(
  admin: HostAdmin,
  actor: PlatformActorId,
  snapshot: MeterSnapshotSweepOptions,
  report: PlatformSweepReport,
): Promise<MeterSnapshotSweepReport> {
  const out: MeterSnapshotSweepReport = { day: null, taken: false, tenants: 0, failed: 0, repeated: 0, streak: null, pruned: 0 };
  const months = snapshot.retentionMonths === undefined ? BILLING_ROLLUP_RETENTION_MONTHS : snapshot.retentionMonths;
  const now = snapshot.now ?? (() => new Date().toISOString());
  try {
    const at = new Date(now()).toISOString();
    const day = at.slice(0, 10);
    out.day = day;
    // The attempt before this pass is today's, or yesterday's when today has none: one a day at the
    // least while the phase runs, so two days hold it.
    const takes = await admin.listMeterDayTakes!(actor, { since: utcDayOf(Date.parse(at) - DAY_MS), until: day });
    // The directory checks again inside its own transaction, which is what settles two passes racing
    // for the same day.
    if (takes.some((t) => t.day === day && t.takenAt !== null)) {
      // The day stands, but a hosted directory may still be owed rows by tenants whose readings are
      // their own objects' (K-68 step 3e): one that did not answer the pass that took the day, or was
      // past its page. Any other host writes nothing here. A failure is logged and never reported or
      // recorded, since the snapshot stands; the next pass of the day asks again.
      try {
        const late = await withinDeadline(
          admin.recordMeterDay!(actor, { at }),
          snapshot.timeoutMs ?? METER_SNAPSHOT_TIMEOUT_MS,
          'the meter snapshot’s outstanding rows',
        );
        out.tenants = late.tenants;
      } catch (err) {
        console.error(`platform sweep: the outstanding meter rows of ${day} could not be asked for: ${message(err)}`);
      }
    } else {
      try {
        const taken = await withinDeadline(
          admin.recordMeterDay!(actor, { at }),
          snapshot.timeoutMs ?? METER_SNAPSHOT_TIMEOUT_MS,
          'the meter snapshot',
        );
        out.taken = taken.taken;
        out.tenants = taken.tenants;
      } catch (err) {
        const error = message(err);
        out.failed = 1;
        const { run, repeated } = extendRun(previousAttempt(takes), error, at);
        out.streak = run;
        if (repeated) out.repeated = 1;
        else report.errors.push({ kind: 'meter-snapshot', id: day, ...thrown(err) });
        // The attempt's own instant, so its record lands on its day even when the deadline ran past
        // midnight. If even this write fails, the next pass simply tries again.
        await admin
          .recordMeterDay!(actor, { at, error, failingSince: run.since, failingCount: run.failures })
          .catch(() => undefined);
      }
    }
    if (typeof admin.pruneMeterDays === 'function') {
      out.pruned = await admin.pruneMeterDays(actor, snapshot.pruneBatch ?? METER_DAYS_PRUNE_BATCH, months);
    }
  } catch (err) {
    // A directory read or the prune failed: a snapshot already taken stays taken, and the next pass
    // tries the day again if it was not.
    report.errors.push({ kind: 'meter-snapshot', id: 'directory', ...thrown(err) });
  }
  return out;
}

/**
 * One pass of the stale-scopes phase (#3313): take the report of the UTC day the pass runs in,
 * unless the day already has one, with the meter snapshot's rules for a failed attempt.
 */
async function sweepStaleScopes(
  admin: HostAdmin,
  actor: PlatformActorId,
  options: StaleScopeSweepOptions,
  report: PlatformSweepReport,
): Promise<StaleScopeSweepReport> {
  const out: StaleScopeSweepReport = {
    day: null,
    taken: false,
    findings: null,
    opened: 0,
    resolved: 0,
    idleJudged: false,
    failed: 0,
    repeated: 0,
    streak: null,
  };
  const now = options.now ?? (() => new Date().toISOString());
  try {
    const at = new Date(now()).toISOString();
    const day = at.slice(0, 10);
    out.day = day;
    const takes = await admin.listStaleScopeTakes!(actor, { since: utcDayOf(Date.parse(at) - DAY_MS), until: day });
    if (!takes.some((t) => t.day === day && t.takenAt !== null)) {
      const { timeoutMs, now: _now, ...thresholds } = options;
      try {
        const taken = await withinDeadline(
          admin.recordStaleScopes!(actor, { at, ...thresholds }),
          timeoutMs ?? STALE_SCOPES_TIMEOUT_MS,
          'the stale-scopes report',
        );
        out.taken = taken.taken;
        if (taken.taken) out.findings = taken.findings;
        out.opened = taken.opened;
        out.resolved = taken.resolved;
        out.idleJudged = taken.idleJudged;
      } catch (err) {
        const error = message(err);
        out.failed = 1;
        const { run, repeated } = extendRun(previousAttempt(takes), error, at);
        out.streak = run;
        if (repeated) out.repeated = 1;
        else report.errors.push({ kind: 'stale-scopes', id: day, ...thrown(err) });
        await admin
          .recordStaleScopes!(actor, { at, error, failingSince: run.since, failingCount: run.failures })
          .catch(() => undefined);
      }
    }
  } catch (err) {
    report.errors.push({ kind: 'stale-scopes', id: 'directory', ...thrown(err) });
  }
  return out;
}

const pushCapped = (bucket: { count: number; scopeIds: string[] }, id: string): void => {
  bucket.count += 1;
  if (bucket.scopeIds.length < ORPHAN_ATTACHMENT_REPORTED_IDS) bucket.scopeIds.push(id);
};

/**
 * Whether the admin log holds a dry-run row for the scope from within the window: the licence for
 * a destructive pass (`OrphanAttachmentSweepOptions`). A delete row in the same window is not one.
 *
 * One read per visited scope, in delete mode only, and on a host that records directory reads it is
 * one more access-log row each (K-24): at the default batch and a 15-minute cron, 2,400 a day. The
 * control plane's reach already reads the scope, its tenant, and its serving pointer or its bound
 * version per visit, which is three such rows, so this adds a quarter. It stays an audited
 * read on purpose: a quiet read of the admin log would be the one platform read K-24 does not see.
 * One read per pass for the whole window is not cheaper, since a row carries up to the pass's limit
 * of keys and the window holds a week of them.
 */
async function hasRecentDryRun(
  host: ScopeHost,
  actor: PlatformActorId,
  scope: Pick<Scope, 'id' | 'tenantId'>,
  since: string,
): Promise<boolean> {
  const rows = await host.admin.auditLog(actor, {
    tenantId: scope.tenantId,
    scopeId: scope.id,
    action: 'sweepOrphanAttachments',
    since,
    order: 'desc',
    limit: 100,
  });
  return rows.some((r) => (r.after as { dryRun?: unknown } | null)?.dryRun === true);
}

/** An orphan-attachment report with nothing counted yet (#2314), for a window or one scope's visit. */
export function emptyOrphanAttachmentReport(mode: 'dry-run' | 'delete'): OrphanAttachmentSweepReport {
  return {
    mode,
    eligible: 0,
    visited: 0,
    deferred: 0,
    dryRuns: 0,
    deletes: 0,
    awaitingDryRun: 0,
    noStore: { count: 0, scopeIds: [] },
    fenced: 0,
    consumeFailed: 0,
    orphans: 0,
    deleted: 0,
    refused: { count: 0, scopeIds: [] },
    unsupported: { count: 0, scopeIds: [] },
  };
}

/**
 * One scope's orphan-attachment visit (#2314): a dry run unless delete mode finds the admin log's
 * licence, the dry run at once when the scope's own licence is missing (#2350), and the admin-log row
 * when the pass found or deleted anything. Counted into `out`; a failure throws. The pass makes it for
 * each scope in its window, and a tenant's alarm for each scope the pass handed it (K-69, #3540), so
 * both hold every rule the same way. Answers what the visit came to: the last outcome, when it asked twice.
 */
export async function visitOrphanAttachmentScope(
  host: ScopeHost,
  actor: PlatformActorId,
  phase: Pick<OrphanAttachmentSweepOptions, 'mode' | 'sweepScopeFn' | 'dryRunWindowMs' | 'now'>,
  s: Pick<Scope, 'id' | 'tenantId'>,
  out: OrphanAttachmentSweepReport,
): Promise<OrphanAttachmentOutcome> {
  const nowMs = Date.parse(phase.now?.() ?? new Date().toISOString());
  const since = new Date(nowMs - (phase.dryRunWindowMs ?? ORPHAN_SWEEP_DRY_RUN_WINDOW_MS)).toISOString();
  let dryRun = true;
  if (phase.mode === 'delete') {
    dryRun = !(await hasRecentDryRun(host, actor, s, since));
    if (dryRun) out.awaitingDryRun += 1;
  }
  let outcome = await phase.sweepScopeFn(s.tenantId, s.id, { dryRun });
  // The scope's own licence is missing or spent (#2350): its next pass is the dry run, now.
  if ('unlicensed' in outcome && !dryRun) {
    out.awaitingDryRun += 1;
    outcome = await phase.sweepScopeFn(s.tenantId, s.id, { dryRun: true });
  }
  if ('refused' in outcome || 'unlicensed' in outcome) {
    pushCapped(out.refused, s.id);
    return outcome;
  }
  if ('unsupported' in outcome) {
    pushCapped(out.unsupported, s.id);
    return outcome;
  }
  const r = outcome.swept;
  // The deployment's word on what it did, never the mode asked for: a deployment that ignored
  // the flag is reported as what it was.
  if (r.dryRun) out.dryRuns += 1;
  else out.deletes += 1;
  if (r.bucket === 'none') pushCapped(out.noStore, s.id);
  if (r.fencedUntil !== undefined) out.fenced += 1;
  if (r.consumeFailed) out.consumeFailed += 1;
  out.orphans += r.orphans;
  out.deleted += r.deleted;
  if (r.orphans > 0 || r.deleted > 0) {
    const entry = {
      tenantId: s.tenantId,
      scopeId: s.id,
      dryRun: r.dryRun,
      listed: r.listed,
      candidates: r.candidates,
      orphans: r.orphans,
      deleted: r.deleted,
      keys: r.keys,
      ...(r.fencedUntil !== undefined ? { fencedUntil: r.fencedUntil } : {}),
    };
    try {
      await host.admin.recordOrphanSweep(actor, entry);
    } catch (err) {
      // The bytes are already gone when a real pass deleted any: this line is then the only
      // record of which ones, so it carries the whole entry, keys and all, before the error.
      if (r.deleted > 0) {
        console.error(`orphan-attachment sweep: deleted ${r.deleted} object(s) but the admin-log row was not written: ${JSON.stringify(entry)}`);
      }
      throw new Error(
        `the admin-log row was not written (${message(err)})` +
          (r.deleted > 0 ? `; ${r.deleted} object(s) were deleted, and the log line names them` : ''),
      );
    }
  }
  return outcome;
}

/**
 * The scopes one pass visits: those whose slot in the round this is, at most `batch`
 * ({@link OrphanAttachmentSweepOptions} says the rule). Every visit of a scope is a whole number of
 * rounds from its last, whatever joined or left the fleet between.
 */
function orphanAttachmentWindow(scopes: readonly Scope[], batch: number, phase: OrphanAttachmentSweepOptions): Scope[] {
  if (batch <= 0) return [];
  const passEveryMs = phase.passEveryMs ?? ORPHAN_ATTACHMENT_PASS_EVERY_MS;
  // One slot more than the interval holds: two passes in one slot of successive rounds may fall at its two ends.
  const slots = Math.ceil((phase.everyMs ?? ORPHAN_ATTACHMENT_SWEEP_EVERY_MS) / passEveryMs) + 1;
  const pass = Math.floor(Date.parse(phase.now?.() ?? new Date().toISOString()) / passEveryMs);
  const mine = scopes.filter((s) => orphanAttachmentSlot(s.id, slots) === pass % slots).sort((a, b) => cmp(a.id, b.id));
  if (mine.length <= batch) return mine;
  const start = (Math.floor(pass / slots) * batch) % mine.length;
  return Array.from({ length: batch }, (_, i) => mine[(start + i) % mine.length]!);
}

/** A scope's slot in a round, spread by its id (FNV-1a, 32 bits); not a secret. */
function orphanAttachmentSlot(scopeId: string, slots: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < scopeId.length; i += 1) h = Math.imul(h ^ scopeId.charCodeAt(i), 0x01000193);
  return (h >>> 0) % slots;
}

/** The orphan-attachment phase (#2314): one window of scopes, each swept where it is served, or handed to its owner. */
async function sweepOrphanAttachmentWindow(
  host: ScopeHost,
  options: PlatformSweepOptions,
  phase: OrphanAttachmentSweepOptions,
  scopes: readonly Scope[],
  report: PlatformSweepReport,
): Promise<OrphanAttachmentSweepReport> {
  const batch = phase.batch ?? ORPHAN_ATTACHMENT_SWEEP_BATCH;
  const out = emptyOrphanAttachmentReport(phase.mode);
  out.eligible = scopes.length;
  const window = orphanAttachmentWindow(scopes, batch, phase);
  out.visited = window.length;
  out.deferred = scopes.length - window.length;
  if (phase.owner) {
    // K-69: the window's scopes go to their tenants' alarms, which make the visit below.
    let failed: ReadonlySet<string>;
    let cause = '';
    let facts: FailureFacts = { own: true };
    try {
      failed = new Set((await phase.owner.handOver(window)).failedTenants);
    } catch (err) {
      failed = new Set(window.map((s) => s.tenantId));
      cause = ` (${message(err)})`;
      facts = factsOf(err);
    }
    out.handedOver = 0;
    for (const s of window) {
      if (failed.has(s.tenantId)) report.errors.push({ kind: 'attachment-sweep', id: s.id, error: `its tenant's alarm could not be armed${cause}; its next slot hands it over again`, ...facts });
      else out.handedOver += 1;
    }
    return out;
  }
  await mapBounded(window, options.concurrency ?? 8, async (s) => {
    try {
      await visitOrphanAttachmentScope(host, options.actor, phase, s, out);
    } catch (err) {
      report.errors.push({ kind: 'attachment-sweep', id: s.id, ...thrown(err) });
    }
  });
  return out;
}

/** The `error` of a paused connection's `skipped` row (#3324). */
export const CONNECTOR_SWEEP_PAUSED = 'paused by an operator: this connection is not swept until the pause is lifted';

/** The `error` of a `skipped` row for a connection whose tenant's background work is paused (D-88). */
export const CONNECTOR_SWEEP_ALLOWANCE_PAUSED =
  "paused: the team's month reached its free allowance with no card on file; swept again once a card is added or the month turns";

/**
 * How long a connection whose sweep the pass died in is waited out (#3324): `baseDelayMs` after the
 * first, doubling with each attempt in a row that did not finish, never more than `maxDelayMs`.
 * 30 minutes, then an hour, two, …, a day. Jittered by `backoffAt`.
 */
export const CONNECTOR_CRASH_BACKOFF = { baseDelayMs: 30 * 60_000, maxDelayMs: 24 * 3_600_000 } as const;

/**
 * The longest a connection whose sweeps achieve nothing is waited out. The first such sweep is retried
 * at the usual cadence; each one after it doubles the wait from the provider's interval, up to this.
 * Under a day, so the connection's failed row is renewed inside what judges a sync as failing.
 */
const CONNECTOR_FAILURE_MAX_MS = 6 * 3_600_000;

/**
 * The longest for a provider that takes payments (one connection per install, `exclusive`): its pass is
 * how a payment is found where no webhook comes, so a wait after an outage stays short.
 */
const CONNECTOR_PAYMENT_FAILURE_MAX_MS = 3_600_000;

/**
 * How long a connection that waits for a person is left before the platform looks again by itself. What a
 * person does here ends the wait at once; this is for what they do at the provider and nobody tells us.
 * A provider with an `exclusive` binder is looked at hourly instead ({@link CONNECTOR_PAYMENT_FAILURE_MAX_MS}). An app's own
 * connector never has one, so its guide can say once a day.
 */
const CONNECTOR_PERSON_WAIT_MS = 24 * 3_600_000;

/** The interval a provider with none of its own is taken to be swept at, for the failure back-off. */
const CONNECTOR_FAILURE_BASE_MS = 15 * 60_000;
/** Passes do not start to the second: a sweep due within this is due now, not a whole pass later. */
const CONNECTOR_INTERVAL_SLACK_MS = 60_000;

/**
 * How long an open attempt marker stands for a sweep still running, in shares of the connection's time
 * budget (`connectorBudget.maxMs`): the budget bounds its fetches, the margin the work between them.
 */
const SWEEP_MARKER_SPAN_FACTOR = 2;

/**
 * The text on the `connector-attempt` row written for a sweep that died. An attempt row noted before every
 * sweep (an older control plane's) carries none, which is how a reader tells the two apart.
 */
const SWEEP_DID_NOT_FINISH = 'the pass running this sweep ended before it finished';

/** The `connector-attempt` row of a connection's sweep (#3324): staff's alone, so it carries no tenant. */
const attemptOf = (c: Pick<Connection, 'id' | 'vertical' | 'provider'>): SweepRunInput => ({
  kind: 'connector-attempt',
  unit: c.id,
  outcome: 'started',
  tenantId: null,
  vertical: c.vertical,
  operation: `sweep.connector:${c.provider}`,
  connectionId: c.id,
});

/** Attempts read back to count a run of unfinished ones; past this many the delay is at its cap anyway. */
const CRASH_STREAK_WINDOW = 8;

interface CrashedAttempts {
  /** Attempts in a row, newest first, with no outcome after them. */
  streak: number;
  /** When the newest of them started. */
  lastAt: string;
}

/**
 * The connection's attempts newer than its newest `connector` row: each is a sweep that started and
 * recorded no outcome, so the pass running it ended inside it. Null when the newest attempt has an
 * outcome after it (or there is none).
 */
async function crashedAttemptsOf(host: ScopeHost, actor: PlatformActorId, unit: string): Promise<CrashedAttempts | null> {
  const [attempts, outcomes] = await Promise.all([
    host.admin.listSweepRuns(actor, { kind: 'connector-attempt', unit, limit: CRASH_STREAK_WINDOW }),
    host.admin.listSweepRuns(actor, { kind: 'connector', unit, limit: 1 }),
  ]);
  const last = outcomes[0];
  let streak = 0;
  for (const a of attempts) {
    if (last !== undefined && (a.at < last.at || (a.at === last.at && a.id < last.id))) break;
    streak += 1;
  }
  return streak === 0 ? null : { streak, lastAt: attempts[0]!.at };
}

/** What a connector sweep did: `runPlatformSweep`'s connector fields, on their own. */
export type ConnectorSweepReport = Pick<
  PlatformSweepReport,
  'connectionsSwept' | 'connectionsSkipped' | 'connectionsPaused' | 'connectionsBackingOff' | 'connectionLandings' | 'errors'
>;

/**
 * The part of {@link PlatformSweepOptions} a connector sweep reads, and two fields only a caller of
 * `runConnectorSweep` sets (K-69, step 4.2: a connection swept by its own alarm, #3376).
 */
export type ConnectorSweepOptions = ConnectorSweepTarget & Pick<
  PlatformSweepOptions,
  | 'actor'
  | 'fetch'
  | 'sweepers'
  | 'sweepEveryMinutes'
  | 'sweepNeverWaitedOut'
  | 'sweeperFor'
  | 'connectionLandings'
  | 'recordSweepRun'
  | 'recordSweepAttempt'
  | 'recordFailure'
  | 'concurrency'
  | 'pausedConnections'
  | 'connectorCrashBackoff'
  | 'connectorBudget'
  | 'clock'
>;

/** K-69, step 4.2: what a caller sweeping some connections, not every one, hands the sweep. */
export interface ConnectorSweepTarget {
  /**
   * Sweep exactly these connections instead of listing every one: a connection's own object sweeps
   * its one, and the pass in check mode sweeps the ones whose object it could not reach. Unset, the
   * sweep lists every live connection, as before.
   */
  connections?: readonly Connection[];
  /**
   * The earliest time, in epoch ms, the sweep's own rules say a connection is worth trying again:
   * the end of a crash back-off or of a provider's poll interval, for a connection the sweep waited
   * out rather than swept. Not called for a connection it swept. A connection's own alarm re-arms
   * for it, so it does not wake to be waited out again.
   */
  onNextAttempt?: (connectionId: ConnectionId, atMs: number) => void;
}

/**
 * The connector sweep alone (#3324), for a caller that runs it after every other phase of its pass
 * (`runPlatformSweep` with `sweepConnectors: false`). A connection's sweep reads a third party's
 * data through the calling isolate; run last, one that exhausts it ends a pass with nothing left
 * to lose but the connections still in flight.
 */
export async function runConnectorSweep(host: ScopeHost, options: ConnectorSweepOptions): Promise<ConnectorSweepReport> {
  assertConnectorSweepOptions(options);
  const report: ConnectorSweepReport = {
    connectionsSwept: 0,
    connectionsSkipped: 0,
    connectionsPaused: 0,
    connectionsBackingOff: 0,
    connectionLandings: options.connectionLandings ? { granted: 0, bound: 0, failed: 0 } : null,
    errors: [],
  };
  await sweepConnections(host, options, report, scopeReaderFor(host.admin, options.actor, report), options.concurrency ?? 8);
  return report;
}

/** The budget and backoff options, refused when they could not bound anything. */
function assertConnectorSweepOptions(options: ConnectorSweepOptions): void {
  const budget = options.connectorBudget;
  if (budget?.maxBytes !== undefined && !(Number.isInteger(budget.maxBytes) && budget.maxBytes > 0)) {
    throw substratError('validation_failed', `connectorBudget.maxBytes must be a positive whole number of bytes, got ${String(budget.maxBytes)}`);
  }
  if (budget?.maxMs !== undefined) assertPositiveMs('connectorBudget.maxMs', budget.maxMs);
  for (const name of ['baseDelayMs', 'maxDelayMs'] as const) {
    const ms = options.connectorCrashBackoff?.[name];
    if (ms !== undefined) assertPositiveMs(`connectorCrashBackoff.${name}`, ms);
  }
}

async function sweepConnections(
  host: ScopeHost,
  options: ConnectorSweepOptions,
  report: ConnectorSweepReport,
  listScopes: ScopeReader,
  concurrency: number,
): Promise<void> {
  const clock = options.clock ?? Date.now;
  const budget = {
    maxBytes: options.connectorBudget?.maxBytes ?? CONNECTOR_SWEEP_MAX_BYTES,
    maxMs: options.connectorBudget?.maxMs ?? CONNECTOR_SWEEP_MAX_MS,
  };
  const crashBackoff = {
    maxAttempts: Number.MAX_SAFE_INTEGER,
    baseDelayMs: options.connectorCrashBackoff?.baseDelayMs ?? CONNECTOR_CRASH_BACKOFF.baseDelayMs,
    maxDelayMs: options.connectorCrashBackoff?.maxDelayMs ?? CONNECTOR_CRASH_BACKOFF.maxDelayMs,
  };
  const connections = options.connections ?? (await host.admin.listConnections(options.actor, {}));
  const paused = backgroundPauseReader(host.admin, options.actor, 'connector-sweep', () => new Date(clock()));
  const landings = options.connectionLandings ? new LandingPass(host, options.actor, options.connectionLandings, concurrency, listScopes) : null;
  // A team that is not active (suspended, deleting, reaped) has none of its connections swept: its status
  // read once a pass, and nothing written, so a suspended team's connections are swept again once it is
  // active. A status this cannot read skips the team's connections for the pass, said in the report.
  // Unaudited (`tenantStatusOf`), so a sweep run in an object of its own, outside a pass's summary, writes no access row.
  const statusOf = host.admin.tenantStatusOf?.bind(host.admin);
  const tenantStatusOf = new Map<TenantId, Promise<string | null>>();
  const tenantNotActive = (tenantId: TenantId): Promise<string | null> => {
    if (!statusOf) return Promise.resolve(null);
    let found = tenantStatusOf.get(tenantId);
    if (!found) {
      found = statusOf(options.actor, tenantId).then(
        (status) => (status !== null && status !== 'active' ? status : null),
        (err: unknown) => {
          report.errors.push({ kind: 'sweep', id: tenantId, error: `tenant status unreadable: ${message(err)}`, ...factsOf(err) });
          return 'unreadable';
        },
      );
      tenantStatusOf.set(tenantId, found);
    }
    return found;
  };
  // #4141: each tenant's scopes nothing can land in, read once a pass.
  const inactiveByTenant = new Map<TenantId, Promise<ReadonlySet<string>>>();
  const inactiveScopesOf = (tenantId: TenantId): Promise<ReadonlySet<string>> => {
    let found = inactiveByTenant.get(tenantId);
    if (!found) {
      found = listScopes({ tenantId, status: NOT_ACTIVE_STATUSES }).then((scopes) => new Set<string>(scopes.map((s) => s.id)));
      inactiveByTenant.set(tenantId, found);
    }
    return found;
  };
  await mapBounded(connections, concurrency, async (c) => {
    // #1232: the connection's durable sweep record. A connection row carries no
    // scope (a connection spans scopes by construction) and no version.
    // Awaitable where the recorder hands back its write (a failed sweep's row goes before its close), and
    // never a rejection: a recorder that fails must not sink the pass.
    const record = (outcome: 'ok' | 'failed' | 'skipped' | 'unsupported', extra?: Partial<SweepRunInput>) =>
      Promise.resolve(options.recordSweepRun?.({
        kind: 'connector',
        unit: c.id,
        outcome,
        tenantId: c.tenantId,
        vertical: c.vertical,
        operation: `sweep.connector:${c.provider}`,
        connectionId: c.id,
        ...extra,
      })).catch(() => undefined);
    if (c.revokedAt !== null) {
      // Terminal — nothing to reconcile through it, and deliberately unrecorded:
      // a revoked connection is not "waiting to be swept", and a skipped row per
      // pass forever would be noise every strip has to filter back out.
      report.connectionsSkipped += 1;
      return;
    }
    // Unrecorded, as a revoke is: the team's state is its own row's, and a skipped row a pass would only repeat it.
    if ((await tenantNotActive(c.tenantId)) !== null) {
      report.connectionsSkipped += 1;
      return;
    }
    // #3324: an operator's pause. Recorded, unlike a revoke: the connection is live and nothing
    // polls it, which is what a reader of its row should see, pass after pass, until it is lifted.
    if (options.pausedConnections?.has(c.id)) {
      report.connectionsPaused += 1;
      report.connectionsSkipped += 1;
      record('skipped', { error: CONNECTOR_SWEEP_PAUSED });
      return;
    }
    // D-88: the tenant's background work is paused at its allowance. Recorded, as an operator's pause
    // is, and nothing noted as an attempt: the connection is swept on the first pass after the pause
    // ends, a card lifting it included, so no next attempt is promised for the pause's end.
    if (await paused(c.tenantId)) {
      report.connectionsSkipped += 1;
      record('skipped', { error: CONNECTOR_SWEEP_ALLOWANCE_PAUSED });
      return;
    }
    // #3530 step 6: a scope's own connection is swept only while that scope may make effects through
    // it: an install, or the scope of a named environment given connections of its own. A choice
    // taken back, a name taken off or a preview archived leaves the connection bound and unswept, so
    // an environment without connections of its own is inert again. Recorded, as a pause is: the
    // connection is live and nothing polls it.
    // A connection that names no owner (null, or a record from before owners) is the tenant's.
    if (c.ownerScopeId) {
      let reach: string;
      try {
        reach = await host.admin.connectionReach(options.actor, c.tenantId, c.ownerScopeId);
      } catch (err) {
        report.errors.push({ kind: 'sweep', id: c.id, error: `cannot read whether the scope owning the connection may make effects: ${message(err)}`, ...factsOf(err) });
        report.connectionsSkipped += 1;
        return;
      }
      if (reach === 'none') {
        report.connectionsSkipped += 1;
        record('skipped', { error: INERT_SCOPE_REASON });
        return;
      }
    }
    const sweeper = options.sweepers[c.provider] ?? options.sweeperFor?.(c);
    if (!sweeper) {
      report.connectionsSkipped += 1;
      // Recorded, unlike the revoked case: "bound but no sweeper registered" is a
      // live connection nothing will ever poll — exactly the declared-vs-observed
      // finding the signals views exist to surface.
      record('skipped');
      return;
    }
    // #3324: a sweep the pass died in is waited out, exponentially and capped, rather than run again on
    // the next pass: run on every pass, it was every pass that died. Told from the connection's attempt
    // marker (connector-sweep-marker.ts), which writes the attempt row of each sweep that died; a
    // connection with no marker yet (attempt rows from before it) is told from those rows, as before.
    let openAttempt = false;
    let marker: SweepMarkerRead = { raw: undefined, marker: null };
    if (options.recordSweepAttempt) {
      const writeAttempt = options.recordSweepAttempt;
      let crashed: CrashedAttempts | null;
      try {
        marker = await readSweepMarker(host, c);
        if (marker.marker) {
          const settled = await settleCrashes(
            host,
            c,
            marker,
            clock(),
            async () => (await host.admin.listSweepRuns(options.actor, { kind: 'connector', unit: c.id, limit: 1 }))[0]?.at ?? null,
            (attempt) => writeAttempt({ ...attemptOf(c), at: attempt.startedAt, requestId: attempt.holder, error: SWEEP_DID_NOT_FINISH }),
          );
          marker = settled.read;
          crashed = settled.streak > 0 ? { streak: settled.streak, lastAt: settled.crashedAt! } : null;
        } else {
          crashed = await crashedAttemptsOf(host, options.actor, c.id);
        }
      } catch (err) {
        // Without the record, a sweep that kills its pass would be run again on every one.
        report.errors.push({ kind: 'sweep', id: c.id, error: `cannot read the connection's sweep attempts: ${message(err)}`, ...factsOf(err) });
        report.connectionsSkipped += 1;
        return;
      }
      if (crashed) {
        openAttempt = true;
        const retryAt = Date.parse(backoffAt(crashed.streak, crashBackoff, new Date(crashed.lastAt)));
        const said = `the last ${counted(crashed.streak, 'sweep')} of connection ${c.id} did not finish: the pass running ${crashed.streak === 1 ? 'it' : 'them'} ended first`;
        if (clock() < retryAt) {
          options.onNextAttempt?.(c.id, retryAt);
          report.connectionsBackingOff += 1;
          report.connectionsSkipped += 1;
          report.errors.push({ kind: 'sweep', id: c.id, error: `${said}; next attempt after ${new Date(retryAt).toISOString()}`, own: true });
          return;
        }
        // Filed once per retry, so the failure digest names a connection whose sweeps keep dying.
        options.recordFailure?.(
          withheldStaffFailure({ operation: `sweep.connector:${c.provider}`, stage: 'sweep', vertical: c.vertical }, `${said}; trying again`, ulid(), `connection ${c.id} of tenant ${c.tenantId}: `),
        );
      }
    }
    // A sweep that provably achieved nothing is run again at the usual cadence once; after that it is
    // waited out in growing steps, until the wait ends, something it ran against changes, or a poll of
    // the connection succeeds some other way. Nothing is written while it waits, so the failed row stays the
    // newest one and no failure is filed for a sweep that did not run. No `onNextAttempt`: the
    // connection's own alarm keeps its cadence, so a changed release or binding is seen at the next wake.
    // Null when it cannot be read: a wait is never held over what cannot be compared.
    const stateNow = async (): Promise<string | null> => {
      try {
        // The generation is raised by every rotation a person or an app makes, never by a token refresh.
        const generation = await host.admin.getConnectorState(c.id, SOURCE_CREDENTIAL_GENERATION_KEY, { tenantId: c.tenantId });
        return JSON.stringify([generation ?? null, landings ? await landings.stateOf(c) : '']);
      } catch {
        return null;
      }
    };
    const waits = !options.sweepNeverWaitedOut?.has(c.provider);
    let failing = waits ? marker.marker?.failing : undefined;
    const personWait = connectionPersonWaitOf(c);
    // Read before the sweep, so what changes while it runs ends the wait at the next pass. Only for a
    // connection already failing: a first failure is not waited out, so it costs a healthy one nothing.
    // And for one whose connector asked for an interval, which holds only while the same is true.
    const every = options.sweepEveryMinutes?.[c.provider] ? undefined : marker.marker?.every;
    const before = failing || every ? await stateNow() : undefined;
    if (failing) {
      const [newestOk] = await host.admin
        .listSweepRuns(options.actor, { kind: 'connector', unit: c.id, outcome: 'ok', limit: 1 })
        .catch(() => []);
      // A wait for a person is told on the connection's own line: once that is cleared (a use that worked), it is over.
      const told = failing.person === undefined || personWait !== null;
      if (failing.against !== before || !told || (newestOk !== undefined && newestOk.at > failing.at)) {
        failing = undefined;
      } else if (clock() < Date.parse(failing.notBefore)) {
        report.connectionsBackingOff += 1;
        report.connectionsSkipped += 1;
        return;
      }
    }
    const nextFailing = async (person?: ConnectorPersonWait): Promise<SweepFailing | undefined> => {
      if (!waits) return undefined;
      // Failing and waiting for a person are two runs: one does not lengthen the other.
      const count = (failing && (failing.person === undefined) === (person === undefined) ? failing.count : 0) + 1;
      const at = clock();
      const interval = (options.sweepEveryMinutes?.[c.provider] ?? 0) * 60_000 || CONNECTOR_FAILURE_BASE_MS;
      const exclusive = options.connectionLandings && binderOf(options.connectionLandings, c)?.exclusive;
      const longest = exclusive ? CONNECTOR_PAYMENT_FAILURE_MAX_MS : CONNECTOR_FAILURE_MAX_MS;
      const held = person ? (exclusive ? longest : CONNECTOR_PERSON_WAIT_MS) : Math.min(interval * 2 ** (count - 1), longest);
      const wait = count < 2 ? 0 : held;
      return { count, at: new Date(at).toISOString(), notBefore: new Date(at + wait).toISOString(), against: before ?? (await stateNow()) ?? '', ...(person ? { person } : {}) };
    };
    // Said on the sweep row from the second in a row, so a reader of it knows why the next is not sooner.
    const waitSaid = (next: SweepFailing | undefined): string[] =>
      next && next.count > 1 ? [`${next.count} sweeps in a row have landed nothing, so the next is not before ${next.notBefore}`] : [];
    const started = Date.now();
    // #2316: what the running versions declare, granted and bound before the poll reads bindings.
    // Never sinks the sweep: its failures join the poll's on the connection's row.
    const landed = landings ? await landings.apply(c).catch((err) => ({ granted: [], bound: [], failed: [{ scopeId: '*', error: message(err) }] })) : null;
    if (landed && report.connectionLandings) {
      report.connectionLandings.granted += landed.granted.length;
      report.connectionLandings.bound += landed.bound.length;
      report.connectionLandings.failed += landed.failed.length;
    }
    const landingFailed = landed?.failed ?? [];
    // A scope newly granted or bound, with nothing failed for it: the step got somewhere.
    const progressed = [...(landed?.granted ?? []), ...(landed?.bound ?? [])].some((id) => !landingFailed.some((f) => f.scopeId === id));
    // #2316: the row is the connection's tenant's to read, so it says what became of the sweep, in
    // the platform's words with counts, under one reference; the text (a provider's answer, a landing
    // refusal) is staff's row under the same reference, or the report's when nothing files one.
    //
    // #3235: a failure that names the scope it belongs to is filed as a PAIR under that reference: a
    // row for the connection's tenant, carrying the scope, so that app's Failures view and fleet
    // health count it, saying in the platform's words what became of that binding (with the
    // connector's `said` when it gave one); and staff's row with the failure's own text. Only a
    // failure with no scope (a sweep that threw, a landing pass that could not start) stays staff's
    // alone, as before.
    const fail = (said: string[], failures: readonly SweepFailure[], neutralDetail?: string) => {
      const reference = ulid();
      if (options.recordFailure) {
        const operation = `sweep.connector:${c.provider}`;
        const opening = `connection ${c.id} of tenant ${c.tenantId}: `;
        const unscoped: string[] = [];
        // One pair per scope: a scope can fail twice in one pass (a declared landing, then its
        // poll), and two pairs sharing the reference, the operation and the scope could not be told
        // apart by a reader that pairs them.
        const byScope = new Map<ScopeId, SweepFailure[]>();
        for (const f of failures) {
          const scope = f.scopeId === undefined ? undefined : scopeIdSchema.safeParse(f.scopeId);
          if (!scope?.success) {
            unscoped.push(f.scopeId === undefined ? f.error : `scope ${f.scopeId}: ${f.error}`);
            continue;
          }
          byScope.set(scope.data, [...(byScope.get(scope.data) ?? []), f]);
        }
        for (const [scope, fs] of byScope) {
          options.recordFailure(
            withheldOpsFailure(
              { operation, stage: 'sweep', tenantId: c.tenantId, scopeId: scope, vertical: c.vertical },
              fs.map((f) => f.error).join('; '),
              (ref) => `${[...new Set(fs.map((f) => tenantSentence(c.provider, f)))].join('; ')} (reference ${ref})`,
              reference,
              `${opening}scope ${scope}: `,
            ),
          );
        }
        if (unscoped.length > 0) {
          options.recordFailure(withheldStaffFailure({ operation, stage: 'sweep', vertical: c.vertical }, unscoped.join('; '), reference, opening));
        }
      } else {
        for (const f of failures) report.errors.push({ kind: 'sweep', id: c.id, error: f.scopeId === undefined ? f.error : `scope ${f.scopeId}: ${f.error}` });
      }
      const failureText = `${said.join('; ')} (reference ${reference})`;
      return record('failed', { error: neutralDetail ? `Unsupported bindings: ${neutralDetail}\n${failureText}` : failureText, elapsedMs: Date.now() - started });
    };
    const landingSaid = landingFailed.length > 0 ? [`${counted(landingFailed.length, 'declared landing')} could not be granted or bound`] : [];
    const landingFailures: SweepFailure[] = landingFailed.map((f) => ({ ...f, landing: true }));
    // A landing that failed where nothing is polled. It counts only against a connection already
    // achieving nothing: one whose polls work is never slowed for a landing beside them.
    const failWithoutPoll = async (): Promise<void> => {
      const next = failing && !progressed ? await nextFailing() : undefined;
      await fail([...landingSaid, ...waitSaid(next)], landingFailures);
      if (marker.marker?.failing) await setSweepFailing(host, c, next ?? null).catch(() => undefined);
    };
    // #4141: nothing can land in a scope that is not active, so nothing is read for it. Judged on every
    // pass from the directory alone, so a restored scope is polled again with no other step, and after
    // the landings, which may just have bound an active one. A scope this cannot read is left to the
    // sweeper, which fails it as before.
    let inactive: ReadonlySet<string> = new Set();
    try {
      inactive = await inactiveScopesOf(c.tenantId);
      if (inactive.size > 0) {
        const binder = options.connectionLandings ? binderOf(options.connectionLandings, c) : undefined;
        const bound = [...(c.ownerScopeId ? [c.ownerScopeId] : []), ...(binder ? (await binder.list(host, c)).map((b) => b.scopeId) : [])];
        if (bound.length > 0 && bound.every((id) => inactive.has(id))) {
          if (landingFailed.length > 0) {
            // Nothing can be polled for it, so this counts from the first.
            const next = options.recordSweepAttempt && !progressed ? await nextFailing() : undefined;
            await fail([...landingSaid, ...waitSaid(next)], landingFailures);
            if (next) await setSweepFailing(host, c, next).catch(() => undefined);
          } else {
            // Said once: a standing condition is one row, not one a pass. Any other outcome since
            // (a restored scope, then archived again) says it afresh. So does an attempt left with no
            // outcome: this row closes it, and it would be filed as retried on every pass otherwise.
            const [latest] = await host.admin.listSweepRuns(options.actor, { kind: 'connector', unit: c.id, limit: 1 });
            if (openAttempt || latest?.outcome !== 'skipped' || latest.error !== CONNECTOR_SWEEP_SCOPES_INACTIVE) {
              record('skipped', { error: CONNECTOR_SWEEP_SCOPES_INACTIVE });
            }
          }
          report.connectionsSkipped += 1;
          return;
        }
      }
    } catch (err) {
      report.errors.push({ kind: 'sweep', id: c.id, error: `cannot read which of the connection's scopes are active: ${message(err)}`, ...factsOf(err) });
    }
    // The interval the app's own connector declares. Held only after a sweep that went well, and only while
    // the credential, the bindings, the grants and the versions are what that sweep ran against. No
    // `onNextAttempt`, as for a wait above: the connection's own alarm keeps its cadence and sees a change.
    if (every?.against !== undefined && every.against === before && !openAttempt && !failing && !progressed && landingFailed.length === 0) {
      const last = Date.parse(marker.marker?.lastPolledAt ?? '');
      if (clock() - last < every.minutes * 60_000 - CONNECTOR_INTERVAL_SLACK_MS) {
        report.connectionsSkipped += 1;
        return;
      }
    }
    const everyMinutes = options.sweepEveryMinutes?.[c.provider];
    // The last sweep that polled, from the marker's close where it says (an OK row may be held back for
    // an hour, so the newest row is no clock for a fifteen-minute interval); from the rows before it.
    const polledAt = marker.marker?.lastPolledAt;
    if (everyMinutes && polledAt) {
      const now = Date.now();
      const lastAttempt = Math.min(Date.parse(polledAt), now);
      if (now - lastAttempt < everyMinutes * 60_000) {
        options.onNextAttempt?.(c.id, lastAttempt + everyMinutes * 60_000);
        if (landingFailed.length > 0) await failWithoutPoll();
        report.connectionsSkipped += 1;
        return;
      }
    } else if (everyMinutes) {
      try {
        const [ok, failed, unsupported] = await Promise.all([
          host.admin.listSweepRuns(options.actor, { kind: 'connector', unit: c.id, outcome: 'ok', limit: 1 }),
          host.admin.listSweepRuns(options.actor, { kind: 'connector', unit: c.id, outcome: 'failed', limit: 1 }),
          host.admin.listSweepRuns(options.actor, { kind: 'connector', unit: c.id, outcome: 'unsupported', limit: 1 }),
        ]);
        // Ignore skipped rows and future-dated receipts: neither proves a poll inside this interval.
        const now = Date.now();
        const lastAttempt = Math.max(0, ...[ok[0], failed[0], unsupported[0]].filter((row) => row !== undefined).map((row) => Date.parse(row.at)).filter((at) => at <= now));
        if (now - lastAttempt < everyMinutes * 60_000) {
          options.onNextAttempt?.(c.id, lastAttempt + everyMinutes * 60_000);
          if (landingFailed.length > 0) await failWithoutPoll();
          report.connectionsSkipped += 1;
          return;
        }
      } catch (err) {
        // Without the ledger's clock, do not risk spending the provider's daily allowance.
        if (landingFailed.length > 0) fail(landingSaid, landingFailures);
        report.errors.push({ kind: 'sweep', id: c.id, error: `cannot read connector cadence: ${message(err)}`, ...factsOf(err) });
        report.connectionsSkipped += 1;
        return;
      }
    }
    // #3324: the attempt, noted before the work and awaited, so a pass that dies inside the sweep
    // leaves it behind. A note that cannot be written holds the sweep back a pass: without it, a
    // sweep that kills its pass would be run again on every one. Noted as the open marker, which
    // never stops a sweep: another owner's attempt still open is kept beside this one.
    let mine: SweepMarker | null = null;
    if (options.recordSweepAttempt) {
      try {
        const writeAttempt = options.recordSweepAttempt;
        mine = await openSweepMarker(host, c, marker, clock(), SWEEP_MARKER_SPAN_FACTOR * budget.maxMs, (attempt) =>
          writeAttempt({ ...attemptOf(c), at: attempt.startedAt, requestId: attempt.holder }),
        );
      } catch (err) {
        if (landingFailed.length > 0) await fail(landingSaid, landingFailures);
        report.errors.push({ kind: 'sweep', id: c.id, error: `cannot note the sweep's attempt, so it waits for the next pass: ${message(err)}`, ...factsOf(err) });
        report.connectionsSkipped += 1;
        return;
      }
    }
    // Every sweep records its row first and closes after it, so a pass that ends between the two leaves
    // an outcome newer than the attempt: finished, and the row kept. An OK the adapter holds back
    // (`mayRepeat`, `SWEEP_REPEAT`) leaves no newer row, so a pass ending between that and the close
    // reads as a died sweep: in doubt, a crash is told, never hidden. Nothing is written after a close.
    const closeAttempt = async (note: SweepCloseNote) => {
      if (mine) await closeSweepMarker(host, c, mine, new Date(clock()).toISOString(), note);
    };
    let result: unknown;
    let committed = false;
    const door = countedDoor(host, () => (committed = true));
    try {
      // #2498: a sized stream body the connector sends reaches the injected fetch converted.
      // #3324: and the connection reads no more than its share of the pass (`budgetedFetch`).
      result = await sweeper(door, c.id, {
        fetch: budgetedFetch(fetchLikeOf(options.fetch), { ...budget, clock }),
        of: { tenantId: c.tenantId },
        ...(inactive.size > 0 ? { inactiveScopes: inactive } : {}),
      });
    } catch (err) {
      // The landing step's failures, if any, belong on the same row as the poll's throw.
      const spent = budgetSpentIn(message(err));
      // A sweep the connection's share ran out on keeps what it landed, so it is not waited out.
      const next = spent || progressed || committed ? undefined : await nextFailing();
      await fail(
        [...landingSaid, spent ? `${spentSentence(spent)} before the sweep finished; what was landed is kept` : 'the sweep did not complete', ...waitSaid(next)],
        [...landingFailures, { error: message(err) }],
      );
      await closeAttempt({ outcome: 'failed', ...(next ? { failing: next } : {}) });
      return;
    }
    const answer = options.connectionLandings && binderOf(options.connectionLandings, c) ? connectorSweepAnswerOf(result) : null;
    const landedCount = sweepLandedOf(result);
    // Skipped only when the row below is `unsupported`: a failed landing makes it `failed`, and swept.
    if (answer && answer.found > 0 && answer.unsupported?.length === answer.found && answer.failed.length === 0 && landingFailed.length === 0) {
      report.connectionsSkipped += 1;
    } else {
      report.connectionsSwept += 1;
    }
    // #2316: a resolved sweep is not a landed one. A binding the connector could not land, or a
    // landing the platform could not seat, fails the row; a poll that found nothing to poll is
    // `skipped`, which a console reads as "nothing polls this connection". A mixed connection
    // records the result of its polled bindings and keeps unsupported bindings in the detail.
    const pollFailed = answer?.failed ?? [];
    const unsupported = answer?.unsupported ?? [];
    const unsupportedDetail = unsupported.map((u) => `scope ${u.scopeId}: ${u.reason}`).join('; ');
    // Every binding polled says it waits for a person: not a failure to file, so nothing is. Said once on a
    // `skipped` row, as a standing condition is, and on the connection's line, which its own page reads.
    // One that waits beside others that do not is recorded as any failed binding.
    // What landed before the answer does not matter here, as it does for a failure: it is kept, the cursor did not
    // move, and sweeping again sooner would only meet the same wait.
    const waitingScopes = new Set(pollFailed.filter((f) => f.waitsForPerson).map((f) => f.scopeId));
    const person = waits && landingFailed.length === 0 && waitingScopes.size > 0 && answer!.found === waitingScopes.size + unsupported.length
      && pollFailed.every((f) => f.waitsForPerson) ? pollFailed[0]!.waitsForPerson : undefined;
    if (person) {
      const line = connectionPersonWaitLine(person, personWait?.since ?? new Date(clock()).toISOString());
      await host.admin.recordConnectionUse(c.id, { ok: false, error: line }, { tenantId: c.tenantId }).catch(() => undefined);
      const [latest] = await host.admin.listSweepRuns(options.actor, { kind: 'connector', unit: c.id, limit: 1 }).catch(() => []);
      if (openAttempt || latest?.outcome !== 'skipped' || latest.error !== line) await record('skipped', { error: line, elapsedMs: Date.now() - started });
      const next = await nextFailing(person);
      await closeAttempt({ outcome: 'failed', landed: landedCount, ...(next ? { failing: next } : {}) });
      return;
    }
    if (landingFailed.length > 0 || pollFailed.length > 0) {
      // Waited out only on proof that nothing was achieved: nothing committed through the door, and every
      // binding says it failed whole, or has nothing to poll. Scopes are counted, not entries, since one
      // binding may fail record by record.
      // A sweeper that says nothing about its bindings is taken to have achieved something.
      const failedWhole = new Set(pollFailed.filter((f) => f.whole).map((f) => f.scopeId));
      const achieved =
        committed ||
        progressed ||
        (landedCount ?? 0) > 0 ||
        answer === null ||
        answer.found > failedWhole.size + unsupported.length ||
        pollFailed.some((f) => budgetSpentIn(f.error) !== null);
      const next = achieved ? undefined : await nextFailing();
      await fail(
        [...landingSaid, ...pollSaid(pollFailed, answer?.found ?? 0), ...waitSaid(next)],
        [...landingFailures, ...pollFailed],
        unsupportedDetail || undefined,
      );
      await closeAttempt({ outcome: 'failed', landed: landedCount, ...(next ? { failing: next } : {}) });
      return;
    }
    if (answer && answer.found === 0) {
      await record('skipped', { error: NO_BINDING, elapsedMs: Date.now() - started });
      await closeAttempt({ outcome: 'skipped' });
    } else if (unsupported.length > 0 && answer?.found === unsupported.length) {
      await record('unsupported', { error: unsupportedDetail, elapsedMs: Date.now() - started });
      await closeAttempt({ outcome: 'unsupported' });
    } else {
      // An OK that changes nothing a reader needs may stand on the newest identical row for a while
      // (`mayRepeat`): nothing landed by the sweeper's own count (one that says none always writes),
      // nothing granted or bound, and not the first sweep after one that died, whose row is what ends
      // that run of crashes for the readers of attempt rows. The adapter judges the rest.
      const mayRepeat = !openAttempt && landedCount === 0 && (landed === null || landed.granted.length + landed.bound.length === 0);
      // One sentence once, however many scopes say it: the scopes of a connection share its account.
      const detail = [...(unsupportedDetail ? [unsupportedDetail] : []), ...new Set((answer?.notes ?? []).map((n) => n.said))].join('; ');
      const row = { ...(detail ? { error: detail } : {}), elapsedMs: Date.now() - started, ...(mayRepeat ? { mayRepeat } : {}) };
      await record('ok', row);
      // It works again, whether or not this sweep had to call the provider to know.
      if (personWait) await host.admin.recordConnectionUse(c.id, { ok: true }, { tenantId: c.tenantId }).catch(() => undefined);
      const minutes = answer?.sweepEveryMinutes;
      await closeAttempt({ outcome: 'ok', landed: landedCount, every: minutes ? { minutes, ...(before ? { against: before } : {}) } : null });
    }
  });

}
