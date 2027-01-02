/**
 * Track B (broker RFC §6, #3466): the scope supervisor — the one class a script executes for its
 * scopes when scopes run as facets. Platform code only. Switched: nothing on `main` exports it as a
 * deployed script's scope class, so every scope still runs `defineScopeDO` as its own object.
 *
 * One object per scope, as today, in two layers (`docs/architecture/scope-facets.md`):
 *
 * - **This supervisor** receives every call, holds the alarm and the live-read sockets, and keeps a
 *   table of its own, `_substrat_supervisor` (`SUPERVISOR_MARKER_TABLE`), in the object's storage.
 *   Its SQL names that table literally, so `lint:attachment-writers` can see no write here reaches
 *   attachment rows.
 * - **The facet** holds the kernel, the app's modules and the scope's data. Its code arrives inert
 *   (`ScopeSupervisorOptions.code`, the `defineScopeFacet` class bundled as text), is loaded through
 *   the Worker Loader with `globalOutbound: null` and an empty env, and runs as the facet `scope`
 *   with a SQLite database of its own the supervisor never reads.
 *
 * **The isolate id** is `(release, tenant, app)` (RFC §6.3), and the scope's object too while the
 * egress gate is on (`#isolateId`): two tenants never share one. A scope
 * is not provisioned for a tenant until its first provision has run in the facet, so until the
 * facet reports its tenant the id names this object instead (`unbound-<object id>`), which shares
 * an isolate with nobody. The first idle moment after the tenant is known, the facet is restarted
 * under the tenant's id; its storage stays, as the spikes showed it does across a restart.
 *
 * **The alarm** (`spikes/scope-facet-wakeups`): a facet cannot set one, and the supervisor's lives
 * in another database than the facet's rows, so no single commit holds both. What holds instead:
 * before any call into the facet that may commit, the supervisor arms its alarm no later than
 * `prearmMs` from now and waits for `storage.sync()`, so a row the facet commits can never be left
 * without a wake, whatever resets after it. An alarm already due by then is left as it is, so the
 * calls behind the first in that window write none. After a call the alarm only comes earlier, to
 * what the facet asked for; it is moved later or cleared only by the alarm's own run, once the work
 * due has run. A call that commits nothing (`SUPERVISED_READS`) arms nothing, and one that seldom
 * commits (`SUPERVISED_ARMING`) is sent unarmed and has the facet ask for the alarm before its first
 * write, so the order is the same and a visit that finds nothing leaves no wake. A call that throws leaves a wake `prearmMs` out. The alarm handler's first run arms nothing, because the
 * runtime runs a run that does not finish again; a retry arms first, so a run that resets again
 * and again is never left to the runtime's cap on retries. One alarm, shared: earliest due wins,
 * and nobody moves it later but the alarm's own run.
 *
 * **The sockets** (`spikes/scope-facet-wakeups` §3): accepted here, hibernatable, each carrying its
 * subscription and a cursor — the last outbox event its walk has passed. After every call and on
 * every alarm the facet decides what each socket is owed since its cursor and the supervisor sends
 * it. A socket survives a facet restart (a rollout), and a revived supervisor rebuilds its roster
 * from `getWebSockets()`. A reset closes every socket (1006); the client opens a new one naming the
 * last event it heard (`LIVE_RESUME_HEADER`), and the walk resumes from there. A committed change
 * is never skipped for a socket; it may be pushed twice.
 */
import { DurableObject, RpcTarget } from 'cloudflare:workers';
import {
  DEV_NODE_SCOPE_ID,
  DEV_NODE_TENANT_ID,
  environmentName,
  LOCAL_SERVE_MARKER,
  personProfile,
  PLATFORM_SCOPE_FACET_KEY,
  PRODUCTION_ENVIRONMENT,
  relayAnswer,
  substratError,
  SUPERVISOR_ADMITS_QUEUED_PEER_KEY,
  SUPERVISOR_VERIFIES_SIGNED_KEY,
  supervisorSignedRelayOn,
  toWireFailure,
  type PrincipalId,
  type RelayAnswer,
  type ScopeId,
  type SignedRelayProof,
  type TenantId,
} from '@substrat-run/contracts';
import { decodeWireEnvelope, type WireNonceCache } from '@substrat-run/contracts/wire-signing';
import { brokerName, WIRE_NONCE_DDL, type BrokerErasure, type PersonProfileReader, type WireNonceMemo } from '@substrat-run/kernel';
import { READ_SIGNAL_CLOSE, READ_SIGNAL_LIMITS, READ_SIGNALS_ON } from '@substrat-run/kernel';
import { READS_TAG } from './read-signals.js';
import {
  isUpgradeRequest,
  readSubscription,
  LIVE_CLOSE,
  LIVE_SOCKETS_PER_PRINCIPAL,
  LIVE_SUBSCRIBE_PATH,
  LIVE_TENANT_HEADER,
  READS_SOCKET_PATH,
  type LiveSubscription,
} from './live-reads.js';
import { defineScopeFacet, type ScopePersonProfiles } from './scope-do.js';
import {
  holdsScopeData,
  SCOPE_RPC_METHODS,
  servedBySupervisor,
  ScopeFacetFenced,
  LIVE_RESUME_HEADER,
  SCOPE_BROKER_METHODS,
  SCOPE_CALL_TENANT_ARG,
  SCOPE_DIRECTORY_METHODS,
  type ScopeBrokerMethod,
  type ScopeDirectoryMethod,
  type ScopePlatformCall,
  type ScopePlatformHandle,
  type ScopePlatformSwitches,
  type LiveAdmission,
  type LiveAdmitRequest,
  type LiveCatchUp,
  type LiveSocketsHandle,
  type ReadsAdmission,
  type ReadsMessageAnswer,
  type ReadsPassAnswer,
  type ReadsSocketTurn,
  type SupervisedLiveSocket,
  type SupervisedReadsSocket,
  type SupervisedReply,
  noForwardedMethod,
} from './scope-facets.js';
import type { ServedCall } from './scope-facet-move.js';
import { kickPlatformDrain, runScopeDueWork, SCOPE_SWEEPER_NAME, type ScopeAlarmWork, type ScopePurgeAnswer } from './scope-sweeper-do.js';
import { declareSelfVisits, registeredDueHost, runScopeSelfVisit, selfDueOf } from './scope-self-visit.js';
import { scopePromptOf, type ScopePromptEnv } from './scope-prompt.js';
import { kickControlPlane, type WakeAnswer, type WakeKick } from './scope-wake.js';
import { scopeWorkCountOf, scopeWorkDataPoint, scopeWorkRecordOf, type ScopeWorkCount } from './scope-work.js';
import type { AnalyticsEngineDatasetLike } from './connector-calls.js';
import { FACET_EGRESS_ENTRYPOINT, FACET_EGRESS_GATE, type FacetEgressProps } from './facet-egress.js';
import {
  admitSignedPeer,
  admitSignedRelay,
  PLATFORM_HELD_SCOPE_METHODS,
  PLATFORM_ONLY_NAMES,
  PLATFORM_READ_TWINS,
  supervisorPlatformKeys,
  supervisorRouterKeys,
} from './supervisor-identity.js';
import { argsWithSignedTables } from './signed-dump.js';
import { signedPlatformArgs, wireNoncesOf } from './supervisor-signed.js';
import { isSystemDoorMoved } from './system-door.js';
import { CallDoor, HOLD_END_SLACK_MS } from './call-door.js';
import { armAlarmNoLaterThan, runAlarm, setAlarmAfterRunning } from '@substrat-run/kernel/alarm';

/** Listed methods the doors never serve: the doors themselves, and the hold on them, which is this object's own. */
const NOT_SERVED_HERE: ReadonlySet<string> = new Set(['serveCall', 'serveSigned', 'holdCalls', 'releaseCalls']);

/** What the inert scope bundle is: modules as text, and the export `defineScopeFacet` produced. */
export interface ScopeFacetCode {
  /** The module the bundle's facet class is exported from. */
  readonly mainModule: string;
  /** Every module of the bundle, as source text. */
  readonly modules: Readonly<Record<string, string>>;
  /** The export naming the `defineScopeFacet` class. Default `ScopeFacet`. */
  readonly className?: string;
  readonly compatibilityDate: string;
  readonly compatibilityFlags?: readonly string[];
}

/** The bindings a supervisor reads. The facet gets none of them. */
export interface ScopeSupervisorEnv {
  /** The Worker Loader the facet's code is loaded through (`worker_loaders` in the upload). */
  SCOPE_LOADER: WorkerLoader;
  /** The release this script serves (#1242): the first part of the isolate id. */
  SUBSTRAT_VERSION_ID?: string;
  /** The app's slug: the last part of the isolate id. */
  SUBSTRAT_VERTICAL?: string;
  /**
   * The facet bundle as text, for a supervisor that reads its code from the env
   * (`scopeFacetCodeFrom`, what a generated entry passes): how `substrat serve` hands it over. A
   * deployed script carries it as a Text module instead, which the platform entry publishes under
   * `PLATFORM_SCOPE_FACET_KEY`. Never imported by the script.
   */
  SCOPE_FACET?: string;
  /**
   * #3466: the platform's switches and bindings the scope class reads as an object. The supervisor
   * reads them and passes the facet the switches and a handle pinned to this scope with each call
   * (`ScopePlatformCall`); the bindings and the secret never reach the facet. Each is set or bound
   * exactly where it would be for the scope class as an object, and absent, its path is off.
   */
  SUBSTRAT_DELIVERY_BROKER?: DurableObjectNamespace;
  SUBSTRAT_DELIVERY_HANDOFF?: string;
  SUBSTRAT_PURGE_DUE?: string;
  SUBSTRAT_CADENCE_DUE?: string;
  /** K-69, K-74: forwarded to the facet, whose first attempts the supervisor's alarm then makes through the sweeper. */
  SUBSTRAT_EXECUTOR_FIRST_DUE?: string;
  SUBSTRAT_PASS_RECORDS?: string;
  SUBSTRAT_INTENT_CAPS?: string;
  SWEEPER?: DurableObjectNamespace;
  SUBSTRAT_SCOPE_PROMPTS?: ScopePromptEnv['SUBSTRAT_SCOPE_PROMPTS'];
  CONTROL_PLANE_URL?: string;
  PLATFORM_SECRET?: string;
  /**
   * The directory a permission check reads while the scope's permission source is still the control
   * plane (`ScopeDoEnv.CONTROL_PLANE`). The facet reads it through the supervisor, pinned to this
   * scope's tenant (owner decision 2026-12-08, #3466); never handed on.
   */
  CONTROL_PLANE?: DurableObjectNamespace;
  /**
   * #3316: the dataset each invocation's rows are counted into (`ScopeDoEnv.SUBSTRAT_SCOPE_WORK`),
   * and the deployment kind each point names. The facet counts and the supervisor writes, stamping
   * who ran it itself (owner decision 2026-12-08, #3466); never handed on.
   */
  SUBSTRAT_SCOPE_WORK?: AnalyticsEngineDatasetLike;
  SUBSTRAT_SCRIPT_KIND?: string;
  /**
   * #4361 row 9: `on` turns signals for reads on (`ScopeDoEnv.SUBSTRAT_READ_SIGNALS`), bound on
   * an app's script by default. The supervisor holds the signal sockets and the facet, told by each call, runs the reads.
   */
  SUBSTRAT_READ_SIGNALS?: string;
  /**
   * #3476, owner decision 2026-12-08: `gate` loads the facet with its `globalOutbound` pointed at this
   * script's `SubstratFacetEgress` entrypoint (`facet-egress.ts`), which names the pinned tenant as a
   * claim and hands every call to the platform's gate (`SUBSTRAT_EGRESS_GATE`, bound at upload with the
   * app, version and declared hosts as its props). Anything else, or no gate bound, and the facet has
   * no network, as before. Off in every environment.
   */
  SUBSTRAT_FACET_EGRESS?: string;
  SUBSTRAT_EGRESS_GATE?: Fetcher;
  /**
   * #3466: the mark of a local run of `substrat serve` with a supervised broker (contracts'
   * `LOCAL_SERVE_MARKER_VAR`), read only by `localServeStandalone`. No upload sets it.
   */
  SUBSTRAT_LOCAL_SERVE?: string;
  /**
   * #3466: `on` takes a relayed message at this supervisor (`relaySigned`), verified here against the
   * router's keys and this deployment's audience, the two wire settings an upload gives the script
   * (`SUBSTRAT_WIRE_ROUTER_KEYS`, `SUBSTRAT_WIRE_AUDIENCE`). Anything else, and every relay is refused.
   */
  SUBSTRAT_SUPERVISOR_SIGNED_RELAY?: string;
  /**
   * #3466: `on` admits a peer call into the facet only once this supervisor has verified its envelope:
   * the router's, with the same two wire settings, or, for a call the control plane delivers from a
   * queue, the control plane's (`SUBSTRAT_WIRE_PLATFORM_KEYS`) (`admitSignedPeer`). Anything else, and
   * a peer call is forwarded as it was before the switch existed.
   */
  SUBSTRAT_SUPERVISOR_SIGNED_PEER?: string;
  /**
   * #3466, Track B row 25: `on` holds the control plane's own calls to its signature: a method
   * `PLATFORM_HELD_SCOPE_METHODS` names reaches the facet only through `serveSigned`, with the control
   * plane's envelope of the door call it came through, verified here against the platform's keys
   * (`SUBSTRAT_WIRE_PLATFORM_KEYS`) and this deployment's audience (`admitSignedPlatform`). Anything
   * else, and every call is forwarded as it was before the switch existed.
   */
  SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM?: string;
  SUBSTRAT_WIRE_ROUTER_KEYS?: string;
  SUBSTRAT_WIRE_PLATFORM_KEYS?: string;
  SUBSTRAT_WIRE_AUDIENCE?: string;
}

export interface ScopeSupervisorOptions<E = ScopeSupervisorEnv> {
  /** The facet's code, or how to read it from the env (a Text module, a var). */
  readonly code: ScopeFacetCode | ((env: ScopeSupervisorEnv) => ScopeFacetCode);
  /** The app's slug when the env names none. */
  readonly app: string;
  /**
   * How far ahead the alarm is armed before each call into the facet: the longest a committed row
   * can wait for its wake when the object resets between the commit and the supervisor reading the
   * facet's own wake back. Default `DEFAULT_PREARM_MS`.
   */
  readonly prearmMs?: number;
  /** Limits the Worker Loader applies to the facet's isolate (`cpuMs` bounds one call's CPU). */
  readonly limits?: { readonly cpuMs?: number; readonly subRequests?: number };
  /**
   * Methods beyond the scope class's own surface to forward: for a bundle whose facet class adds
   * one (a test fixture's probe). Never read from the bundle. A name the platform's scope class
   * itself defines (a private helper, a door the supervisor owns) is refused when the class is
   * defined: this widens the surface by what a bundle adds, never into the scope class (#3466).
   */
  readonly forward?: readonly string[];
  /**
   * K-63: where `ctx.personProfile` reads the platform's profile copy of a person, handed this object's
   * env: the same reader `defineScopeDO` takes, for an app that takes its people from another. The facet
   * has no env to read it with, so the supervisor makes the read, for its own tenant and scope
   * (`ScopePlatformHandle.personProfile`). Absent, every read answers null.
   */
  readonly personProfiles?: ScopePersonProfiles<E>;
}

/** The module a generated entry's facet bundle is loaded as (`scopeFacetCodeFrom`). */
export const SCOPE_FACET_MODULE = 'scope-facet.js';

/**
 * The date a generated entry's facet runs at: the one the Track B spikes and the scope-facets suite
 * ran facets and the Worker Loader on. Platform code's choice, never the app's.
 */
export const SCOPE_FACET_COMPATIBILITY_DATE = '2026-07-01';

/**
 * The facet's code as a generated entry supplies it (#3466), built from the provision module's
 * scope class (`renderScopeFacet` in `@substrat-run/model-emit`). Two places, in this order:
 *
 * - `SCOPE_FACET` in the env, the var a local run binds (`substrat serve`);
 * - the text the platform entry publishes under `Symbol.for(PLATFORM_SCOPE_FACET_KEY)` in a deployed
 *   script, imported from the Text module `substrat push` writes into the bundle. A deployed var
 *   holds 5 KB, and a facet carries the kernel, so the upload cannot use the first.
 *
 * Neither is a supervised script shipped without its scope code, which fails the call that needed
 * it, loudly, rather than serving an empty scope.
 */
export function scopeFacetCodeFrom(env: ScopeSupervisorEnv): ScopeFacetCode {
  const fromEnv = env.SCOPE_FACET;
  const published = (globalThis as Record<symbol, unknown>)[Symbol.for(PLATFORM_SCOPE_FACET_KEY)];
  const text = typeof fromEnv === 'string' && fromEnv.length > 0 ? fromEnv : published;
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error(
      'scope bundle: neither SCOPE_FACET nor the platform entry holds a facet bundle; a supervised entry is served with its scope code as text (docs/architecture/scope-facets.md §7)',
    );
  }
  return {
    mainModule: SCOPE_FACET_MODULE,
    modules: { [SCOPE_FACET_MODULE]: text },
    compatibilityDate: SCOPE_FACET_COMPATIBILITY_DATE,
    compatibilityFlags: ['nodejs_compat'],
  };
}

/** See `ScopeSupervisorOptions.prearmMs`. */
export const DEFAULT_PREARM_MS = 30_000;

/**
 * The floor under a facet that answers its alarm with a wake at or before the time that alarm ran for: the
 * next run is no earlier than that time plus the step, which starts here, doubles on each past answer after
 * it, up to `PAST_WAKE_FLOOR_MAX_MS`, and starts over at the first answer later than the run. The step is kept
 * in memory only: an object evicted between runs starts again here. A wake that is only late, found by a call,
 * still runs at once: the floor is judged only on an alarm's own answer.
 */
export const PAST_WAKE_FLOOR_MS = 1_000;
/**
 * While a facet keeps answering a past wake, a real one behind it may run up to this late: a reply carries only
 * its earliest wake, and `KEY_WANT_AT` one time, so a floored time stands for both: late, and still run. Only the
 * alarm's own loop is slowed: a call answering a past wake still has the alarm run at once.
 */
export const PAST_WAKE_FLOOR_MAX_MS = 60_000;
/** One log line when the step first passes this, with ids only. */
export const PAST_WAKE_FLOOR_LOG_MS = 8_000;

/** The time an alarm run serves what is due by: the time it was for, or now when later or not given. */
const dueBy = (info?: AlarmInvocationInfo): number => Math.max(Date.now(), typeof info?.scheduledTime === 'number' ? info.scheduledTime : 0);

/**
 * The scope's calls that commit nothing: each body only reads, with no table made on first use and
 * no key written. They are sent without the pre-arm, since there is no commit for it to protect, also to a
 * facet that has just started: what a start writes before it can answer needs no wake, being the spine's
 * tables and columns made if missing (`KERNEL_DDL`, the spine's column additions) and a capture no move
 * holds dropped. Schema only, never a row of due work. Any method not listed here or in
 * `SUPERVISED_ARMING` counts as committing.
 * `scope-facets/alarm-writes.test.ts` holds every name here to leaving the facet's storage unchanged.
 */
export const SUPERVISED_READS: ReadonlySet<string> = new Set([
  'admission',
  'executorAttempts',
  'freshnessProbe',
  'jobRunsDueKeys',
  'lifecycle',
  'migrationFailure',
  'peerDoorState',
  'pendingPlatformRequestPage',
  'refuseUnlessServed',
  'scheduleLastRun',
  'scopeTypeHere',
  'systemDoorState',
  'undrainedEventsReadIfHeld',
]);

/**
 * The scope's calls that mostly write nothing and ask for the alarm themselves when they do: what the
 * visits of an idle scope, its sweeper's and the platform's, make besides reads. Sent without the
 * pre-arm but with `arm`, which the facet awaits before the call's first write (`armFirst`): the order
 * is still alarm, then commit, and a visit that finds nothing to do writes no alarm and leaves no wake.
 * A name belongs here only once every write it can reach asks first;
 * `scope-facets/unarmed-calls.test.ts` has a case for each such write, and takes a new one with a new name.
 */
export const SUPERVISED_ARMING: ReadonlySet<string> = new Set(['dueScheduleGate', 'migrate', 'pruneDrainedEventsReporting']);

/** How many catch-up passes one trigger runs before it leaves the rest to an alarm armed now. */
const LIVE_CATCHUP_PASSES = 8;

/**
 * Facet calls for signals that may throw in a row before the sockets are closed with `poll`: room for a
 * facet restart, and a page reopening after a message closed with `again`. A page that was told `poll`
 * opens no socket until the tab is looked at again.
 */
export const READS_FAILED_POLL = 3;

/** The facet's name inside this object. One facet: the scope. */
const FACET = 'scope';

/** The generated module the supervisor puts in front of the bundle, so the env stays empty. */
const FACET_ENTRY_MODULE = 'substrat-scope-facet.js';

/** The marker table's keys. */
const KEY_SERVED_SINCE = 'served_since';
const KEY_TENANT = 'tenant';
/**
 * The environment whose broker this scope hands off to, as the control plane last answered the
 * supervisor's own kick (#3466): a named environment, or `prod` (`PRODUCTION_ENVIRONMENT`, which no
 * environment may be named) once a kick has confirmed production. No row is no confirmation, never
 * production's. Never written from a facet's word.
 */
const KEY_BROKER_ENVIRONMENT = 'broker_environment';
/**
 * Evidence that no broker holds this scope's messages from before its environment was confirmed
 * (#3466): written once, with the marker's first row, by a supervisor that refuses every handoff
 * until a kick confirms. A marker an earlier supervisor wrote has none, since that one handed off
 * unchecked. Cleared for good, never written again, when the supervisor forwards a call that brings
 * in other data (`BROKER_GUARD_CLEARED_BY`), since that data's earlier deliveries are not this
 * guard's to vouch for.
 */
const KEY_BROKER_GUARD = 'broker_guard';

/**
 * The forwarded scope methods that bring in other data or older state, and so clear
 * `KEY_BROKER_GUARD`: a snapshot load (every RPC alias of it), a paged stage and its commit, a
 * load in pieces and a round of changes applied to it, a carry's wipe, a copy's mark set or cleared, a kept copy kept or let go, and a point-in-time rewind.
 * `takeAttachmentTextPlatform` is deliberately not listed: it brings in derived search text for
 * attachments of the same bytes, no rows and no deliveries, so there is nothing for the guard to vouch for.
 * A method a deployment adds through `options.forward` clears it too, whatever its name: the
 * platform cannot read what app code an added method runs, and it may wrap a data load. Exported
 * for the suite, which holds every forwarded scope method of this shape to being listed here or
 * among the reads.
 */
export const BROKER_GUARD_CLEARED_BY: ReadonlySet<string> = new Set([
  'importDump',
  'importDumpChecked',
  'importDumpJudged',
  'importDumpProjected',
  'stageDumpPage',
  'stageDumpChanges',
  'commitStagedDumpJudged',
  'commitStagedDumpChecked',
  // The same calls under the names the older transfer routes use (held by the supervisor like the other transfer routes).
  'stageDumpPagePlatform',
  'stageDumpChangesPlatform',
  'commitStagedDumpJudgedPlatform',
  'commitStagedDumpCheckedPlatform',
  'discardStagedDumpPlatform',
  'wipeCarriedPlatform',
  'releaseKeptCopyPlatform',
  'loadStagedStep',
  'applyLoadedChanges',
  'takeLoadedAttachmentText',
  'discardStagedDump',
  'wipeCarried',
  'markCopy',
  'clearCopyMark',
  'markCopyPlatform',
  'clearCopyMarkPlatform',
  'releaseKeptCopy',
  'discardKeptCopy',
  'rewindToBookmark',
]);

/** An environment as a broker's name takes it: production is named by none, however it is spelled. */
const namedEnvironment = (environment: string | undefined): string | undefined =>
  environment === undefined || environment === PRODUCTION_ENVIRONMENT ? undefined : environmentName.parse(environment);

/**
 * Where the platform names the tenant in a call it forwards: `invoke(operation, input, principal,
 * tenantId, …)`. The host resolved that tenant, and the scope pair-checks it against its receipt.
 * The isolate id's tenant is pinned only from here, and only when the facet's receipt agrees: a
 * facet is the app's code, so its reply alone never picks an isolate (#3784 review). Until both
 * agree, the scope keeps an isolate of its own object.
 */
const PLATFORM_TENANT_ARG: Readonly<Record<string, number>> = {
  invoke: 3,
  invokeApprovedProcess: 3,
  invokeReadOnly: 3,
  // A provision's projection, which writes the receipt, and a later one: a new scope is pinned before its
  // first invocation, so a call to the internet made inside that one already names its tenant at the
  // egress gate. One refused leaves no receipt, or another tenant's, and pins nothing.
  applyJudgedProjectionReply: 1,
  applyProjectionReply: 0,
  // The sweeper's pass, which names the tenant its roster holds for the scope (platform-fed, from the
  // provision), and which leaves due work to the scope's alarm without invoking anything: a scope moved
  // into a facet before a move pinned its tenant is pinned by its next pass, so its alarm can ask the
  // sweeper again.
  dueScheduleGate: 1,
  // K-69: the platform's word that this deployment serves the scope for the tenant, after a provision, a seat
  // or a reconcile. Where no sweeper passes, it is what a scope only its alarm runs is pinned by.
  noteServed: 0,
};

/**
 * The tenant a forwarded call lets the supervisor pin, with the facet's receipt agreeing (`#pinTenant`):
 * the one the platform names (`PLATFORM_TENANT_ARG`), or a move's. A move's final load step
 * (`loadStagedStep`) is forwarded like `invoke`, by code in the script's own isolate, and names the
 * tenant the move read from the source's own receipt (`provisionedFor`), which the load has held the copy
 * to. It pins only once that step is done and admitted, and only when the facet's receipt agrees, before
 * the move points the route at the facet, so no facet serves without a pinned tenant.
 */
function pinnableTenantOf(method: string, args: unknown[], reply: SupervisedReply | undefined): string | undefined {
  if (Object.hasOwn(PLATFORM_TENANT_ARG, method)) {
    const named = args[PLATFORM_TENANT_ARG[method]!];
    return typeof named === 'string' ? named : undefined;
  }
  if (method === 'loadStagedStep') {
    const answer = reply?.value as { refused?: unknown; done?: unknown } | undefined;
    const opts = args[2] as { provisionedFor?: unknown } | undefined;
    if (answer?.refused === false && answer.done === true && typeof opts?.provisionedFor === 'string') return opts.provisionedFor;
  }
  return undefined;
}

/**
 * The tenant the platform's own call in flight names, for a directory read made before the tenant is
 * pinned: the tenant a listed method takes for its call (`SCOPE_CALL_TENANT_ARG`, an invocation's
 * among them), or the tenant a live admission's request carries (`LIVE_TENANT_HEADER`, set by the
 * host). Only a directory read takes it: a
 * directory-sourced scope's first invocation must read the directory to run at all, and so to pin.
 */
function callTenantOf(method: string, args: unknown[]): string | null {
  // Every listed method that takes the call's tenant, at its position (`SCOPE_CALL_TENANT_ARG`).
  // Pinning reads only `pinnableTenantOf`.
  if (Object.hasOwn(SCOPE_CALL_TENANT_ARG, method)) {
    const named = args[SCOPE_CALL_TENANT_ARG[method as keyof typeof SCOPE_CALL_TENANT_ARG]];
    return typeof named === 'string' ? named : null;
  }
  if (method === 'liveAdmit' || method === 'readsAdmit') {
    const headers = (args[0] as Partial<LiveAdmitRequest> | undefined)?.headers;
    const found = Array.isArray(headers) ? headers.find((h) => Array.isArray(h) && String(h[0]).toLowerCase() === LIVE_TENANT_HEADER) : undefined;
    return typeof found?.[1] === 'string' ? found[1] : null;
  }
  return null;
}

/**
 * Where a forwarded `invoke` names what a peer call's check reads (`ScopeDO.invoke`'s positions):
 * the operation and input the facet runs, the tenant and scope, the call's options (its idempotency
 * key), the calling app (`verticalCaller`), and the door's proof (`signedPeer`), which the facet is
 * never handed.
 */
/** A digest of a signed proof (its envelope and signature), the one thing `#moved` keeps of it. */
async function proofDigest(envelope: string, signature: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${envelope}\n${signature}`)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The tenant a socket's admission named (`callTenantOf`), which the supervisor writes into the
 * socket's attachment itself, after the facet's subscription, so no facet can set it. A catch-up pass
 * names it for its directory reads while nothing is pinned.
 */
const ADMITTED_TENANT = 'admittedTenant';

const INVOKE_ARG = { operation: 0, input: 1, tenantId: 3, scopeId: 4, invokeOptions: 9, verticalCaller: 12, signedPeer: 16 } as const;
const KEY_WANT_AT = 'want_at';

/** An event id as the outbox mints it (a ULID): what a resume header may name. */
const EVENT_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * The module the facet is loaded through: the bundle's class, constructed with the release and the
 * app as constants compiled into code. The Worker Loader's env stays `{}`, so no binding and no
 * secret reaches the facet, and a per-scope value never rides the loader's cache by id (the env
 * trap in `spikes/scope-no-network`). Exported for the test that reads it.
 */
export function facetEntrySource(mainModule: string, className: string, constants: Record<string, string>): string {
  return [
    `import * as bundle from ${JSON.stringify(`./${mainModule}`)};`,
    `const constants = Object.freeze(${JSON.stringify(constants)});`,
    `const Facet = bundle[${JSON.stringify(className)}];`,
    `if (typeof Facet !== 'function') throw new Error(${JSON.stringify(`scope bundle: no export '${className}'`)});`,
    `export class ScopeFacet extends Facet {`,
    `  constructor(ctx, env) { super(ctx, { ...constants }); }`,
    `}`,
  ].join('\n');
}

/** The stub the supervisor holds for its facet: the doors `defineScopeFacet` adds. */
interface FacetStub {
  supervisedCall(method: string, args: unknown[], platform?: ScopePlatformCall, routedUnder?: number, upTo?: number, unarmed?: boolean): Promise<SupervisedReply>;
  liveCatchUp(sockets: SupervisedLiveSocket[], handle: LiveSocketsHandle, platform?: ScopePlatformCall): Promise<LiveCatchUp>;
  readsMessage(held: SupervisedReadsSocket, message: string, platform?: ScopePlatformCall): Promise<ReadsMessageAnswer>;
  readsPass(held: SupervisedReadsSocket[], since: number | null, platform?: ScopePlatformCall): Promise<ReadsPassAnswer>;
  fetch(request: Request): Promise<Response>;
}

/** The facet sends and closes through this, on the supervisor's own sockets, by tag. */
class LiveSockets extends RpcTarget implements LiveSocketsHandle {
  readonly #ctx: DurableObjectState;
  constructor(ctx: DurableObjectState) {
    super();
    this.#ctx = ctx;
  }
  liveSend(sid: string, frame: string): void {
    for (const ws of this.#ctx.getWebSockets(sid)) {
      try {
        ws.send(frame);
      } catch {
        // Gone between the decision and the send: the runtime delivers its close.
      }
    }
  }
  liveClose(sid: string, code: number, reason: string): void {
    for (const ws of this.#ctx.getWebSockets(sid)) {
      try {
        ws.close(code, reason);
      } catch {
        // Already closed.
      }
    }
  }
}

/** Who the supervisor serves, read at each request the facet makes, never at the handle's making. */
interface PlatformPins {
  /** The tenant pinned from the platform's own call (`#pinTenant`), or null until it is. */
  tenant(): string | null;
  /**
   * The tenant the platform's own call in flight names (`callTenantOf`), or null. Read by a directory
   * read alone, and only while nothing is pinned: a pin always wins.
   */
  readonly callTenant: string | null;
  /** The scope the object is named for (`idFromName(scopeId)`), or null for an unnamed object. */
  readonly scopeId: string | null;
  /** The supervisor's own object id: the one Cloudflare bills this scope's rows under. */
  readonly objectId: string;
  readonly app: string;
  readonly env: ScopeSupervisorEnv;
  /** K-63: the script's reader of the profile copy, over this object's env; absent, the app has none. */
  readonly personProfiles?: PersonProfileReader;
  /**
   * The environment confirmed for this scope's broker (undefined inside for production's), or null
   * while nothing trusted has confirmed one. `standalone` marks production's taken without a record,
   * by a standalone script (below), which a later upload's config can take away.
   */
  brokerEnvironment(): { readonly environment: string | undefined; readonly standalone?: true } | null;
  /** Whether `KEY_BROKER_GUARD` still stands: no broker can hold this scope's messages from before. */
  brokerGuarded(): boolean;
  /** Remove `KEY_BROKER_GUARD` for good: a broker is about to hold this scope's messages. */
  clearBrokerGuard(): void;
  /** Record what a kick's answer named, undefined for production's (`KEY_BROKER_ENVIRONMENT`). */
  recordBrokerEnvironment(environment: string | undefined): void;
}

/**
 * #3466: what a facet may ask its supervisor for during one call (`ScopePlatformHandle`). Built per
 * call and passed with it, so the facet holds it only while that call is inside. Each request is
 * pinned: the tenant must be the one this supervisor pinned from the platform's own call, the scope
 * the one its object is named for, and a broker call reaches only that tenant's broker for this app.
 * The secret the K-69 kick carries is read here and never handed on.
 */
class ScopePlatform extends RpcTarget implements ScopePlatformHandle {
  readonly #pins: PlatformPins;
  constructor(pins: PlatformPins) {
    super();
    this.#pins = pins;
  }

  /** The pinned tenant, after checking `tenantId` (and `scopeId`, when given) name this scope. */
  #pinned(what: string, tenantId: unknown, scopeId?: unknown): string {
    const tenant = this.#pins.tenant();
    if (tenant === null) throw new Error(`scope supervisor: ${what} refused: no tenant is pinned for this scope yet`);
    if (tenantId !== tenant) throw new Error(`scope supervisor: ${what} refused: it names another tenant than this scope's`);
    if (scopeId !== undefined && (this.#pins.scopeId === null || scopeId !== this.#pins.scopeId)) {
      throw new Error(`scope supervisor: ${what} refused: it names another scope than this one`);
    }
    return tenant;
  }

  async kick(body: WakeKick, timeoutMs?: number): Promise<WakeAnswer | null> {
    this.#pinned('a drain kick', body?.tenantId, body?.scopeId);
    const ask = scopePromptOf(this.#pins.env);
    if (!ask) throw new Error('scope supervisor: a drain kick refused: no control plane is bound');
    const answer = await kickControlPlane(ask, body, typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : undefined);
    // The environment pin (#3466): the scope's broker environment comes from the control plane's own
    // answer to this kick, which the supervisor made, never from the facet. A mode that hands off
    // confirms it (absent is production's, recorded as such); an answer turning the mode off, or
    // naming none, confirms nothing and keeps the last one, as the scope's last handoff outlives its
    // mode (`handoffEnvironment`).
    if (answer?.broker === 'live') {
      this.#pins.recordBrokerEnvironment(namedEnvironment(answer.brokerEnvironment));
    }
    return answer;
  }

  async broker(environment: string | undefined, method: ScopeBrokerMethod, args: unknown[]): Promise<unknown> {
    const ns = this.#pins.env.SUBSTRAT_DELIVERY_BROKER;
    if (!ns) throw new Error('scope supervisor: a broker call refused: no broker is bound');
    if (!(SCOPE_BROKER_METHODS as readonly string[]).includes(method)) {
      throw new Error(`scope supervisor: a broker call refused: '${String(method)}' is not a scope's`);
    }
    const list = Array.isArray(args) ? args : [];
    // Every tenant and scope the call names is this scope's: the marks it asks for, each message it
    // hands off, the window start a scope from before K-74 may still name, the subject it erases.
    let tenant: string;
    if (method === 'marks') {
      tenant = this.#pinned('a broker call', list[0], list[1]);
    } else if (method === 'eraseSubject') {
      const target = list[0] as { tenantId?: unknown; scopeId?: unknown } | undefined;
      tenant = this.#pinned('a broker call', target?.tenantId, target?.scopeId);
    } else {
      const messages = Array.isArray(list[0]) ? (list[0] as { tenantId?: unknown; scopeId?: unknown }[]) : [];
      const start = (list[1] as { start?: { tenantId?: unknown; scopeId?: unknown } } | undefined)?.start;
      tenant = this.#pinned('a broker call', this.#pins.tenant());
      for (const m of messages) this.#pinned('a broker call', m?.tenantId, m?.scopeId);
      if (start !== undefined) this.#pinned('a broker call', start.tenantId, start.scopeId);
    }
    // The environment pin (#3466): only the broker of the environment a trusted kick confirmed for
    // this scope. Until one has, every broker call is refused, production's included: a named
    // environment's scope that has not heard from the control plane yet must not reach production's
    // broker. A facet naming any other environment is refused here, before any broker is reached.
    const pinned = this.#pins.brokerEnvironment();
    if (pinned === null) {
      // A person's erasure is answered, empty, reaching no broker, only for a scope this guard has
      // covered since its first call (`KEY_BROKER_GUARD`): every handoff refused since, so no broker in
      // any environment holds its messages. An upgraded scope, or one that took in other data, may have
      // messages in a broker this supervisor cannot name, so its erasure is refused like any other
      // call, and the control plane stops it before the key. The guard is read only here, with no
      // pin recorded and past the rollback fence: a recorded pin, and the fence, always win.
      if (method === 'eraseSubject' && this.#pins.brokerGuarded()) return { messages: 0 } satisfies BrokerErasure;
      throw new Error('scope supervisor: a broker call refused for now: no trusted kick has confirmed this scope\'s environment yet');
    }
    const named = namedEnvironment(environment);
    if (named !== pinned.environment) {
      throw new Error('scope supervisor: a broker call refused: it names another environment than the one the control plane gave this scope');
    }
    // A standalone script reaches production's broker with no pin recorded. Should a later upload
    // give it a managed configuration, nothing would be recorded and the guard would still stand, so
    // its erasure would answer empty while that broker holds its messages: the guard goes first,
    // synchronously, before the broker is reached, so a call that then fails has removed it too.
    if (pinned.standalone === true) this.#pins.clearBrokerGuard();
    const stub = ns.get(ns.idFromName(brokerName(tenant, this.#pins.app, named))) as unknown as Record<
      ScopeBrokerMethod,
      (...a: unknown[]) => Promise<unknown>
    >;
    return stub[method](...list);
  }

  async sweep(tenantId: string, scopeId: string, schedules: boolean, work?: ScopeAlarmWork): Promise<ScopePurgeAnswer> {
    const tenant = this.#pinned('a sweeper call', tenantId, scopeId);
    const ns = this.#pins.env.SWEEPER;
    if (!ns || selfDueOf(this.#pins.env)) return this.#sweepItself(tenant as TenantId, scopeId as ScopeId, schedules === true, work);
    const stub = ns.get(ns.idFromName(SCOPE_SWEEPER_NAME)) as unknown as {
      runScopePurges(tenantId: string, scopeId: string, work?: ScopeAlarmWork): Promise<ScopePurgeAnswer>;
      runScopeDue(tenantId: string, scopeId: string, work?: ScopeAlarmWork): Promise<ScopePurgeAnswer>;
    };
    // K-69, K-74: only the two flags, whatever the facet sent, so nothing else reaches the sweeper.
    const asked: ScopeAlarmWork = { ...(work?.retries === true ? { retries: true } : {}), ...(work?.freshness === true ? { freshness: true } : {}) };
    return schedules === true ? stub.runScopeDue(tenant, scopeId, asked) : stub.runScopePurges(tenant, scopeId, asked);
  }

  /**
   * K-69: no sweeper is bound, or it is retired, so the supervisor runs the scope's due work itself, with the app's own host
   * (`scope-self-visit.ts`), as an object scope's alarm does: the facet has no host, and this object does.
   */
  async #sweepItself(tenant: TenantId, scopeId: ScopeId, schedules: boolean, work?: ScopeAlarmWork): Promise<ScopePurgeAnswer> {
    const { env } = this.#pins;
    const hostFor = registeredDueHost();
    if (!hostFor) throw new Error('scope supervisor: due work refused: no sweeper is bound and the bundle registers no host');
    const kick = () => void kickPlatformDrain(env, tenant, scopeId).catch(() => {});
    if (work?.visit === true) {
      const visit = await runScopeSelfVisit(hostFor(env), tenant, scopeId, kick);
      return 'held' in visit ? { held: 'the scope\'s lifecycle holds its work' } : { ran: 0, failed: 0, skipped: 0 };
    }
    return runScopeDueWork(hostFor(env), tenant, scopeId, schedules, {
      versionId: env.SUBSTRAT_VERSION_ID ?? null,
      cadence: true,
      ...(work?.retries === true ? { retries: true } : {}),
      ...(work?.freshness === true ? { freshness: true } : {}),
      kickPlatformDrain: kick,
    });
  }

  /**
   * The scope's own read of the directory, as the object makes it over RPC (`controlPlaneReader`):
   * only a read a permission check makes, and only of this scope's pinned tenant. The binding stays
   * here; the facet gets the directory's answer.
   */
  async directory(method: ScopeDirectoryMethod, args: unknown[]): Promise<unknown> {
    if (!(SCOPE_DIRECTORY_METHODS as readonly string[]).includes(method)) {
      throw new Error(`scope supervisor: a directory read refused: '${String(method)}' is not a scope's`);
    }
    const ns = this.#pins.env.CONTROL_PLANE;
    if (!ns) throw new Error('scope supervisor: a directory read refused: no directory is bound');
    const list = Array.isArray(args) ? args : [];
    // The pinned tenant, or, until one is, the tenant the platform's own call in flight names: what
    // the object's check would read for that call. A facet can name no other.
    const tenant = this.#pins.tenant() ?? this.#pins.callTenant;
    if (tenant === null) throw new Error('scope supervisor: a directory read refused: no tenant is pinned for this scope yet');
    if (list[0] !== tenant) throw new Error('scope supervisor: a directory read refused: it names another tenant than this scope\'s');
    const stub = ns.get(ns.idFromName('control-plane')) as unknown as Record<
      ScopeDirectoryMethod,
      (...a: unknown[]) => Promise<unknown>
    >;
    return stub[method](tenant, ...list.slice(1));
  }

  /**
   * #3316: write one of the facet's counts as the object would have written it, with who ran it
   * stamped here: the tenant pinned (absent until one is), this app, the scope and object this
   * supervisor is, the release and deployment kind its env names. The facet's word is taken for the
   * counts alone, as an object's own meter is.
   */
  async scopeWork(count: ScopeWorkCount): Promise<void> {
    const dataset = this.#pins.env.SUBSTRAT_SCOPE_WORK;
    if (!dataset) throw new Error('scope supervisor: a scope-work count refused: no dataset is bound');
    const checked = scopeWorkCountOf(count);
    if (!checked) throw new Error('scope supervisor: a scope-work count refused: it is not a count the meter writes');
    const env = this.#pins.env;
    dataset.writeDataPoint(
      scopeWorkDataPoint(
        scopeWorkRecordOf(checked, {
          tenant: this.#pins.tenant(),
          vertical: this.#pins.app,
          scopeId: this.#pins.scopeId,
          objectId: this.#pins.objectId,
          versionId: env.SUBSTRAT_VERSION_ID ?? null,
          kind: env.SUBSTRAT_SCRIPT_KIND ?? null,
        }),
      ),
    );
  }

  /**
   * K-63: the profile copy of one person in this scope, through the reader the script was given. The
   * facet names the person alone: the tenant is the pinned one, or, until one is, the one the platform's
   * own call in flight names, as for a directory read; the scope is the one this object is named for.
   */
  async personProfile(principal: string): Promise<unknown> {
    const read = this.#pins.personProfiles;
    if (!read) throw new Error('scope supervisor: a profile read refused: this app takes its people from no other app');
    if (typeof principal !== 'string') throw new Error('scope supervisor: a profile read refused: it names no person');
    const tenant = this.#pins.tenant() ?? this.#pins.callTenant;
    if (tenant === null) throw new Error('scope supervisor: a profile read refused: no tenant is pinned for this scope yet');
    const scope = this.#pins.scopeId;
    if (scope === null) throw new Error('scope supervisor: a profile read refused: this object is named for no scope');
    return profileFields(await read({ tenantId: tenant as TenantId, scopeId: scope as ScopeId, principal: principal as PrincipalId }));
  }
}

/**
 * A store's answer to a profile read, cut to the fields the contract has, so nothing else it holds
 * reaches a facet. It is not parsed here: the facet's `readPersonProfile` does that, so an answer off the
 * contract is refused where, and as, the object form refuses it.
 */
function profileFields(answer: unknown): unknown {
  if (typeof answer !== 'object' || answer === null) return answer;
  return Object.fromEntries(Object.entries(answer).filter(([field]) => Object.hasOwn(personProfile.shape, field)));
}

/** The switches a supervised call carries, read from the supervisor's env (`ScopePlatformSwitches`). */
/**
 * #3466: whether a supervisor that holds the platform credential is still a standalone script's,
 * because it is a local run of `substrat serve`. Serve binds the credential for its local internal
 * routes, so the credential alone says nothing, and a credential with no other evidence is a managed
 * configuration, incomplete, which waits for a trusted kick. The evidence is all of: handing off on
 * every commit, no control plane configured, serve's marker naming the dev node exactly, and this
 * scope pinned to the dev node's tenant and named for its scope. The marker is in the platform's
 * namespace, which no upload carries, and serve sets it only for a project that opts its broker in.
 */
export function localServeStandalone(env: ScopeSupervisorEnv, pinnedTenant: string | null, scopeName: string | null | undefined): boolean {
  return (
    env.SUBSTRAT_DELIVERY_HANDOFF === 'always' &&
    !env.CONTROL_PLANE_URL &&
    env.SUBSTRAT_LOCAL_SERVE === LOCAL_SERVE_MARKER &&
    pinnedTenant === DEV_NODE_TENANT_ID &&
    scopeName === DEV_NODE_SCOPE_ID
  );
}

export function platformSwitchesOf(env: ScopeSupervisorEnv): ScopePlatformSwitches {
  return {
    broker: env.SUBSTRAT_DELIVERY_BROKER !== undefined,
    ...(env.SUBSTRAT_DELIVERY_HANDOFF !== undefined ? { deliveryHandoff: env.SUBSTRAT_DELIVERY_HANDOFF } : {}),
    ...(env.SUBSTRAT_PURGE_DUE !== undefined ? { purgeDue: env.SUBSTRAT_PURGE_DUE } : {}),
    ...(env.SUBSTRAT_CADENCE_DUE !== undefined ? { cadenceDue: env.SUBSTRAT_CADENCE_DUE } : {}),
    ...(env.SUBSTRAT_EXECUTOR_FIRST_DUE !== undefined ? { executorFirstDue: env.SUBSTRAT_EXECUTOR_FIRST_DUE } : {}),
    ...(env.SUBSTRAT_PASS_RECORDS !== undefined ? { passRecords: env.SUBSTRAT_PASS_RECORDS } : {}),
    ...(env.SUBSTRAT_INTENT_CAPS !== undefined ? { intentCaps: env.SUBSTRAT_INTENT_CAPS } : {}),
    sweeper: env.SWEEPER !== undefined,
    ...(selfDueOf(env) ? { selfDue: true } : {}),
    wake: scopePromptOf(env) !== null,
    ...(env.CONTROL_PLANE !== undefined ? { directory: true } : {}),
    ...(env.SUBSTRAT_SCOPE_WORK !== undefined ? { scopeWork: true } : {}),
    ...(env.SUBSTRAT_READ_SIGNALS === READ_SIGNALS_ON ? { readSignals: true } : {}),
  };
}

/** What a settled call says of a scope that is not there (`#setAlarm`): none found, and the alarm the call wrote, or deleted by it. */
interface GoneScope {
  readonly noScope?: boolean;
  readonly armedAt?: number | null;
  readonly deleted?: boolean;
}

/** A held socket, read back from its attachment. */
interface HeldSocket {
  readonly ws: WebSocket;
  readonly sid: string;
  readonly cursor: string;
  readonly attachment: Record<string, unknown>;
  readonly subscription: LiveSubscription;
}

const FORWARD: unique symbol = Symbol('scope supervisor forward');

/**
 * #3466: refuse a custom forward that names a member of the platform's own scope class. Listed RPC
 * methods are forwarded already; anything else there is a private helper or a door the supervisor
 * answers itself, and neither is a call to forward. Read off the class the facet runs
 * (`defineScopeFacet`), with no module: never off the object form `defineScopeDO` serves, which may
 * hold only the listed surface and would let a private helper through.
 */
function refusePlatformForwards(names: readonly string[]): void {
  if (names.length === 0) return;
  const platform = defineScopeFacet([], {}).prototype as object;
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(platform, name) || name in Object.prototype) {
      throw new Error(
        `scope supervisor: '${name}' is the scope class's own member, and only a method a facet bundle adds may be forwarded`,
      );
    }
  }
}

export function defineScopeSupervisorDO<E = ScopeSupervisorEnv>(
  options: ScopeSupervisorOptions<E>,
): new (ctx: DurableObjectState, env: ScopeSupervisorEnv) => DurableObject<ScopeSupervisorEnv> {
  const prearmMs = options.prearmMs ?? DEFAULT_PREARM_MS;
  if (!(prearmMs > 0)) throw new Error('scope supervisor: prearmMs must be positive');
  // K-69: tells the script's sweeper that its scopes can do without it.
  declareSelfVisits();
  // What the uploader reads from the bundle's text before it switches the signed calls on (#3466).
  // Here and not at module top level, so a bundle that defines no supervisor carries no key.
  (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(SUPERVISOR_VERIFIES_SIGNED_KEY)] = true;
  (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(SUPERVISOR_ADMITS_QUEUED_PEER_KEY)] = true;
  // The scope's RPC surface, written out (`SCOPE_RPC_METHODS`), whatever any bundle adds: never read
  // off a prototype, where a private helper is a function too (#3466). No app code is read to decide
  // what is forwarded.
  refusePlatformForwards(options.forward ?? []);
  const scopeOwn: ReadonlySet<string> = new Set<string>(SCOPE_RPC_METHODS);
  const forwarded = new Set<string>([...scopeOwn, ...(options.forward ?? [])]);
  /**
   * Whether a call clears `KEY_BROKER_GUARD`: a listed load, or a method a deployment added through
   * `options.forward` (one naming the scope class's own member is refused above).
   */
  const clearsBrokerGuard = (method: string): boolean =>
    BROKER_GUARD_CLEARED_BY.has(method) || (method !== 'liveAdmit' && method !== 'readsAdmit' && !scopeOwn.has(method));

  class ScopeSupervisor extends DurableObject<ScopeSupervisorEnv> {
    /** Calls into the facet that have armed and not yet settled: the pre-arm is theirs while > 0. */
    #inflight = 0;
    /**
     * #3466: signed peer calls the facet answered as moved (`systemDoorMoved`: the scope restarted
     * after the door's gate read it; or `SupervisedReply.moved`: a later move overtook the call on its
     * way from the object form's record; nothing ran either way), by a digest of their proof, until the
     * proof expires (epoch ms). Their nonce stays spent, so the second send of the same proof is
     * still refused, but as `unavailable` (make the call again) rather than as a replay. Nothing is
     * admitted on it. In memory: a reset forgets it, and the re-sent call is refused as a replay.
     */
    readonly #moved = new Map<string, number>();
    /**
     * Every call inside the facet right now, whoever made it: forwarded calls, the alarm, catch-up
     * passes and plain fetches. Separate from `#inflight`, which only the calls that pre-arm count,
     * because a restart must wait for all of them (#3784 review).
     */
    #inFacet = 0;
    /** The door the route's calls come through, and a rollback's hold on it (`holdCalls`). Memory only. */
    readonly #door = new CallDoor();
    /** Why this object refuses every call (the forward fence), or null. */
    readonly #fenced: string | null;
    /** The isolate id the running facet was started under, or null before the first start. */
    #loaded: string | null = null;
    /**
     * Whether the running facet has said it arms before it writes (`SupervisedReply.arms`). Cleared by every
     * load and restart: older facet code is sent `SUPERVISED_ARMING` armed. Memory only.
     */
    #arms = false;
    /** The pre-arm this object last wrote, and the alarm it found then (`#alarmBefore`). */
    #prearmed: { readonly at: number; found: number | null } | null = null;
    /** The step of the floor under a facet answering its alarm with a past wake (`PAST_WAKE_FLOOR_MS`), or null. */
    #floorStep: number | null = null;
    /** One catch-up pass at a time, in order. */
    #live: Promise<void> = Promise.resolve();
    /** #4361 row 9: messages on signal sockets and passes over them, one at a time, in order. */
    #readsChain: Promise<void> = Promise.resolve();
    /** The queued signal pass, or null. */
    #readsTimer: ReturnType<typeof setTimeout> | null = null;
    /** The facet's write mark the last pass began at (`SupervisedReply.writes`). In memory: a reset forgets it. */
    #readsPassed: string | null = null;
    /** When the first write no pass has looked at was seen, in ms. */
    #readsSince: number | null = null;
    /** The wait before a pass, as the facet last said (it lengthens after a costly pass). */
    #readsPassMs: number = READ_SIGNAL_LIMITS.passEveryMs;
    /**
     * Facet calls for signals that threw in a row, a pass or a message. A good one clears it; a close does
     * not, so a socket reopened on a facet still throwing is closed on its first failure.
     */
    #readsFailed = 0;
    readonly #sockets: LiveSockets;

    constructor(ctx: DurableObjectState, env: ScopeSupervisorEnv) {
      super(ctx, env);
      ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
      this.#sockets = new LiveSockets(ctx);
      const storage = ctx.storage;
      // The forward fence: an object that held a scope's rows before it was supervised stays as it
      // is. Facet mode is for new scopes; moving one is parked (RFC §6.6). Nothing is written.
      if (!servedBySupervisor(storage) && holdsScopeData(storage)) {
        this.#fenced =
          'ScopeFacetFenced: this scope holds data in its own object storage (it ran before scopes ' +
          'became facets). The scope supervisor serves new scopes only, and moving a scope into a ' +
          'facet is not built: serve this script with the scope class as an object';
        return;
      }
      this.#fenced = null;
      // The rollback fence's marker, before any call can reach the facet (`assertNotSupervised`).
      storage.sql.exec(`CREATE TABLE IF NOT EXISTS _substrat_supervisor (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
      const first = storage.sql.exec(`SELECT 1 FROM _substrat_supervisor WHERE key = ?`, KEY_SERVED_SINCE).toArray().length === 0;
      storage.sql.exec(
        `INSERT OR IGNORE INTO _substrat_supervisor (key, value) VALUES (?, ?)`,
        KEY_SERVED_SINCE,
        new Date().toISOString(),
      );
      // #3466: only with the marker's first row, so a marker an earlier supervisor wrote stays without it.
      if (first) storage.sql.exec(`INSERT OR IGNORE INTO _substrat_supervisor (key, value) VALUES (?, '1')`, KEY_BROKER_GUARD);
    }

    // -- the supervisor's own table ---------------------------------------------------------

    /**
     * The pinned tenant, once read: the pin is written once and never cleared, so after the first
     * non-null read every later one (the isolate id, each handle, each scope-work point) is served
     * here instead of costing a billed row read. Null is not cached, so a scope not pinned yet reads
     * the marker until `#pinTenant` writes it.
     */
    #pinned: string | null = null;

    #tenant(): string | null {
      if (this.#pinned === null) this.#pinned = this.#read(KEY_TENANT);
      return this.#pinned;
    }

    #read(key: string): string | null {
      const row = this.ctx.storage.sql
        .exec(`SELECT value FROM _substrat_supervisor WHERE key = ?`, key)
        .toArray()[0] as { value: string } | undefined;
      return row?.value ?? null;
    }

    #write(key: string, value: string | null): void {
      if (value === null) this.ctx.storage.sql.exec(`DELETE FROM _substrat_supervisor WHERE key = ?`, key);
      // An update in place writes one row; a replace would write the key's index again as well.
      else this.ctx.storage.sql.exec(`INSERT INTO _substrat_supervisor (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, key, value);
    }

    /**
     * The stored wake the alarm now running serves, until the run stores the next one over it, or removes it.
     * Memory only: after a reset the stored one is due again, which the runtime's retry of the run serves.
     */
    #served: number | null = null;
    /**
     * A wake the facet asked for and this object has not stored, since the alarm is set to it, which is durable
     * itself. Stored once the alarm is set to another time (`#storeNoted`, `#preArm`). Memory only: a reset
     * leaves the alarm. The store keeps the exact time over a reset, not the wake itself: an alarm stands
     * either way, and the facet works out its next wake again when that one runs.
     */
    #noted: number | null = null;

    #storedWant(): number | null {
      const v = this.#read(KEY_WANT_AT);
      return v === null || Number(v) === this.#served ? null : Number(v);
    }

    /** The earliest wake the facet asked for that has not come due. Across resets: the stored one, or the alarm. */
    #wantAt(): number | null {
      const stored = this.#storedWant();
      return stored === null || (this.#noted !== null && this.#noted < stored) ? this.#noted : stored;
    }

    /** Store `at` as the facet's wake, in place of what is stored and noted. */
    #writeWant(at: number | null): void {
      this.#served = null;
      this.#noted = null;
      this.#write(KEY_WANT_AT, at === null ? null : String(at));
    }

    /** Remove the stored wake the alarm now running has served, keeping what was noted since. */
    #dropServed(): void {
      this.#served = null;
      this.#write(KEY_WANT_AT, null);
    }

    /** Store the wake noted, unless the alarm is set to it. */
    #storeNoted(alarm: number | null): void {
      if (this.#noted !== null && this.#noted !== alarm) this.#writeWant(this.#noted);
    }

    /** The facet's wake, deferred to `at` (a hold's end): nothing it wants runs before. */
    #deferUntil(at: number): void {
      const want = this.#wantAt();
      this.#writeWant(Math.max(want ?? at, at));
    }

    #want(at: number): void {
      const current = this.#wantAt();
      if (current === null || at < current) this.#noted = at;
    }

    // -- the facet --------------------------------------------------------------------------

    #refuseIfFenced(): void {
      if (this.#fenced !== null) throw new ScopeFacetFenced(this.#fenced);
    }

    #release(): string {
      return this.env.SUBSTRAT_VERSION_ID ?? 'unversioned';
    }

    #app(): string {
      return this.env.SUBSTRAT_VERTICAL ?? options.app;
    }

    /**
     * `(release, tenant, app)`, or this object alone until the facet has reported its tenant. With the
     * gate on, `(release, tenant, app, this object)` (D-91): an isolate has one exit and the exit names
     * one scope (`#facetOutbound`), so a preview, a fork or a child of the same tenant on the same
     * release never calls out as the install. The routes facet does the same (`suppliedRoutes`).
     */
    #isolateId(): string {
      const tenant = this.#tenant();
      const id = `${this.#release()}:${tenant ?? `unbound-${this.ctx.id.toString()}`}:${this.#app()}`;
      return this.#gated() ? `${id}:${this.ctx.id.toString()}` : id;
    }

    /** Whether this deployment points its facets at the platform's egress gate, and binds it. */
    #gated(): boolean {
      return this.env.SUBSTRAT_FACET_EGRESS === FACET_EGRESS_GATE && !!this.env.SUBSTRAT_EGRESS_GATE;
    }

    /**
     * #3466: what one call carries besides its arguments: the switches, and a handle pinned to this
     * scope when any of them reaches out. Made per call (broker RFC §6.2).
     */
    #platformCall(callTenant: string | null = null, alarmAt?: number | null): ScopePlatformCall {
      const read = options.personProfiles;
      const switches: ScopePlatformSwitches = { ...platformSwitchesOf(this.env), ...(read ? { personProfiles: true } : {}) };
      // K-69: the alarm before the pre-arm, only where this call was pre-armed (`#preArm`).
      const before = alarmAt === undefined ? {} : { alarmAt };
      if (!switches.broker && !switches.sweeper && switches.selfDue !== true && !switches.wake && switches.directory !== true && switches.scopeWork !== true && !read) {
        return { switches, ...before };
      }
      return {
        switches,
        ...before,
        handle: new ScopePlatform({
          tenant: () => this.#tenant(),
          callTenant,
          scopeId: this.ctx.id.name ?? null,
          objectId: this.ctx.id.toString(),
          app: this.#app(),
          env: this.env,
          ...(read ? { personProfiles: (at) => read(this.env as unknown as E, at) } : {}),
          brokerEnvironment: () => {
            const recorded = this.#read(KEY_BROKER_ENVIRONMENT);
            if (recorded !== null) return { environment: recorded === PRODUCTION_ENVIRONMENT ? undefined : recorded };
            // No kick has confirmed one. Only a standalone script is production's without one: it hands
            // off on every commit (`SUBSTRAT_DELIVERY_HANDOFF=always`) and has no control plane to ask,
            // neither its origin nor the platform credential, all in the supervisor's own env, which an
            // upload sets and the facet cannot. Any part of a managed config, even an incomplete one,
            // waits for a trusted kick, except the credential a local serve binds beside its own
            // marker (`localServeStandalone`).
            const env = this.env;
            const standalone =
              env.SUBSTRAT_DELIVERY_HANDOFF === 'always' &&
              !env.CONTROL_PLANE_URL &&
              (!env.PLATFORM_SECRET || localServeStandalone(env, this.#tenant(), this.ctx.id.name));
            return standalone ? { environment: undefined, standalone: true } : null;
          },
          brokerGuarded: () => this.#read(KEY_BROKER_GUARD) !== null,
          clearBrokerGuard: () => this.#write(KEY_BROKER_GUARD, null),
          recordBrokerEnvironment: (environment) => this.#write(KEY_BROKER_ENVIRONMENT, environment ?? PRODUCTION_ENVIRONMENT),
        }),
      };
    }

    /**
     * Run one call inside the facet. Every call goes through here, so a restart sees every call
     * already inside, and never aborts one.
     */
    async #inside<T>(call: (facet: FacetStub) => Promise<T>): Promise<T> {
      const facet = this.#facet();
      this.#inFacet += 1;
      try {
        return await call(facet);
      } finally {
        this.#inFacet -= 1;
      }
    }

    #facet(): FacetStub {
      const id = this.#isolateId();
      // A new id (a tenant now known, a release this instance had not loaded) restarts the facet,
      // but only when no call is inside it: aborting would fail calls already running. Otherwise
      // the running facet serves this call too, and a later call restarts it.
      if (this.#loaded !== null && this.#loaded !== id && this.#inFacet === 0) {
        this.ctx.facets.abort(FACET, new Error(`scope supervisor: restarting the facet under ${id}`));
        this.#loaded = null;
        this.#arms = false;
      }
      const stub = this.ctx.facets.get(FACET, () => {
        const worker = this.env.SCOPE_LOADER.get(id, () => this.#code());
        this.#loaded = id;
        this.#arms = false;
        return { class: worker.getDurableObjectClass('ScopeFacet') };
      });
      return stub as unknown as FacetStub;
    }

    #code(): WorkerLoaderWorkerCode {
      const code = typeof options.code === 'function' ? options.code(this.env) : options.code;
      const constants: Record<string, string> = { SUBSTRAT_VERTICAL: this.#app() };
      if (this.env.SUBSTRAT_VERSION_ID !== undefined) constants.SUBSTRAT_VERSION_ID = this.env.SUBSTRAT_VERSION_ID;
      if (FACET_ENTRY_MODULE in code.modules) throw new Error(`scope bundle: '${FACET_ENTRY_MODULE}' is the supervisor's`);
      return {
        compatibilityDate: code.compatibilityDate,
        ...(code.compatibilityFlags ? { compatibilityFlags: [...code.compatibilityFlags] } : {}),
        mainModule: FACET_ENTRY_MODULE,
        modules: {
          ...code.modules,
          [FACET_ENTRY_MODULE]: facetEntrySource(code.mainModule, code.className ?? 'ScopeFacet', constants),
        },
        env: {},
        globalOutbound: this.#facetOutbound(),
        ...(options.limits ? { limits: { ...options.limits } } : {}),
      };
    }

    /**
     * The facet's network: none, unless the switch says `gate` and the platform's gate is bound, when
     * it is this script's own exit to the gate with the pinned tenant and this scope in its props. Read at the
     * facet's load; the isolate id names the tenant once it is pinned, so a pin reloads the facet and
     * its exit names it, and this object, so no other scope's facet calls out through this exit. An
     * exit the script does not export leaves the facet with no network.
     */
    #facetOutbound(): Fetcher | null {
      if (!this.#gated()) return null;
      const exits = (this.ctx as unknown as { exports?: Record<string, ((options: { props: FacetEgressProps }) => Fetcher) | undefined> })
        .exports;
      // Only the platform's name (#3476): the supervisor is built in the app's own entry, so an option naming
      // another export would let that entry hand its facet an exit that skips the gate. The platform entry
      // exports this name over any the app's entry exports.
      const exit = exits?.[FACET_EGRESS_ENTRYPOINT];
      if (typeof exit !== 'function') {
        console.error(`substrat: scope supervisor: the egress gate is switched on and this script exports no '${FACET_EGRESS_ENTRYPOINT}'; the facet has no network`);
        return null;
      }
      // D-91: the scope too, the one this object is named for, so the exit can name the caller to the
      // fence. The fence takes only which scope from it, and asks the directory the rest.
      return exit({ props: { tenant: this.#tenant(), scope: this.ctx.id.name ?? null } });
    }

    // -- the alarm --------------------------------------------------------------------------

    /**
     * Arm no later than `prearmMs` from now, and wait until the alarm is durable. An alarm already due
     * by then covers the call as well, and is left as it is: no write, but the wait all the same.
     * Answers the alarm as it stood before any pre-arm (`before`, K-69: what a pass's arm in the facet
     * is judged against, `ScopePlatformCall.alarmAt`), and the alarm it wrote (`wrote`, null when it
     * found one standing): the one the call may take back.
     */
    async #preArm(): Promise<{ readonly before: number | null; readonly wrote: number | null }> {
      const at = Date.now() + prearmMs;
      const current = await this.ctx.storage.getAlarm();
      const before = this.#alarmBefore(current);
      let wrote: number | null = null;
      if ((await armAlarmNoLaterThan(this.ctx.storage, at, { current })).set === at) {
        // The alarm it moved ahead of was the facet's wake, so its exact time is stored now (`#noted`); a session's end is read off its socket.
        const want = this.#wantAt();
        const covered = current !== null && current > at && current !== this.#sessionEnd() && (want === null || want >= current);
        if (covered && current !== this.#storedWant()) this.#writeWant(current);
        this.#prearmed = { at, found: before };
        wrote = at;
      }
      // Always: the alarm found may be one this object set and has not made durable yet (a settle's, or
      // another call's pre-arm still in flight), and a reset before it lands would leave the facet's
      // commit without a wake. Waiting writes nothing.
      await this.ctx.storage.sync();
      return { before, wrote };
    }

    /**
     * The alarm `current` stands for, with this object's own pre-arm taken out: a pre-arm that stays
     * covers the calls behind it, and would otherwise read to the next call's judgment as the wake a
     * lost alarm never had (K-69, the net's overdue signal). Held in memory only, so a reset loses it
     * and the pre-arm reads as an alarm again: that can hide a lost alarm until the next visit, never
     * report one that is not lost.
     */
    #alarmBefore(current: number | null): number | null {
      const prearmed = this.#prearmed;
      if (prearmed === null) return current;
      if (current !== prearmed.at) {
        this.#prearmed = null;
        return current;
      }
      return prearmed.found;
    }

    /**
     * Move the alarm to what is wanted: the facet's earliest wake and the earliest session end among
     * the sockets. Only `alarm()` moves it later or clears it, once its run has done the work due
     * (`full`); anywhere else it only comes earlier, so a pre-arm stays until the wake it set has run,
     * and the calls behind it in that window write no alarm. While a call is in flight even the
     * alarm's own settle only brings it earlier.
     */
    async #settleAlarm(full = false, gone: GoneScope = {}): Promise<void> {
      await this.#setAlarm(full, gone);
      if (this.#noted !== null) this.#storeNoted(await this.ctx.storage.getAlarm());
    }

    /** The earliest session end among the sockets, or null. */
    #sessionEnd(): number | null {
      let earliest: number | null = null;
      for (const held of this.#held()) {
        const ends = held.subscription.expiresAt === undefined ? null : Date.parse(held.subscription.expiresAt);
        if (ends !== null && (earliest === null || ends < earliest)) earliest = ends;
      }
      return earliest;
    }

    async #setAlarm(full: boolean, gone: GoneScope): Promise<void> {
      let target = this.#wantAt();
      const ends = this.#sessionEnd();
      if (ends !== null && (target === null || ends < target)) target = ends;
      const current = await this.ctx.storage.getAlarm();
      // A scope that is not there is never woken, by two rules, each only with nothing else in the
      // facet and nothing else wanted. A call that finds no scope (the facet answers no tenant: never
      // provisioned, or reaped) committed nothing a wake is owed for, and takes back the alarm it wrote
      // itself, never one it found standing. A completed deletion (`destroyStorage` returned) leaves
      // nothing to wake, and drops whatever alarm stands. A failed call is neither (`#note` wants a
      // wake for it), and an object that resets before this runs keeps the alarm, as before.
      const takesBack = gone.noScope === true && gone.armedAt != null && current === gone.armedAt;
      if (!full && current !== null && (takesBack || gone.deleted === true) && this.#inflight === 0 && this.#inFacet === 0 && target === null) {
        await this.ctx.storage.deleteAlarm();
        this.#prearmed = null;
        return;
      }
      if (!full || this.#inflight > 0) {
        // A call in flight is covered only by the alarm that stood when it began. Should that one have run
        // meanwhile (its first run arms nothing), no alarm stands for the call until its own settle, and a
        // reset before that would leave what it committed unwoken: armed `prearmMs` out, as a pre-arm.
        if (current === null && this.#inflight > 0) {
          const at = Date.now() + prearmMs;
          if (target === null || at < target) {
            await setAlarmAfterRunning(this.ctx.storage, at);
            this.#prearmed = { at, found: target };
            return;
          }
        }
        // The facet's wake as its scope would set it: a request's due one fires at once; one set while this
        // object's alarm runs, interleaved or inside it, is set after the time that run is for.
        const armed = target === null ? false : (await armAlarmNoLaterThan(this.ctx.storage, target, { current })).set !== null;
        if (target !== null && !armed && this.#prearmed !== null && current === this.#prearmed.at) {
          // A wake the pre-arm already covers is one the alarm stands for, as it would without the pre-arm.
          const found = this.#prearmed.found;
          if (found === null || target < found) this.#prearmed.found = target;
        }
        return;
      }
      // The full settle sets the alarm to what is wanted: no pre-arm stands for anything after it.
      this.#prearmed = null;
      if (target === null) {
        if (current !== null) await this.ctx.storage.deleteAlarm();
      } else if (target <= Date.now()) {
        // Due: set for now, so a standing time no later than 1 ms after now is what is wanted.
        await armAlarmNoLaterThan(this.ctx.storage, target, { current });
      } else if (current !== target) {
        await setAlarmAfterRunning(this.ctx.storage, target);
      }
    }

    /**
     * The facet's answer to an alarm that ran for `running`, with a wake at or before that time moved to
     * the floor (`PAST_WAKE_FLOOR_MS`), so a facet answering past wakes is slowed, never dropped.
     */
    #floored(reply: SupervisedReply | undefined, running: number | undefined): SupervisedReply | undefined {
      if (reply === undefined || typeof running !== 'number') return reply;
      // Past is at or before both the time of the run and now: a run the runtime started early is answered its own wake.
      if (reply.wakeAt === null || reply.wakeAt > Math.min(running, Date.now())) {
        this.#floorStep = null;
        return reply;
      }
      const before = this.#floorStep;
      const step = before === null ? PAST_WAKE_FLOOR_MS : Math.min(before * 2, PAST_WAKE_FLOOR_MAX_MS);
      this.#floorStep = step;
      if (step > PAST_WAKE_FLOOR_LOG_MS && (before === null || before <= PAST_WAKE_FLOOR_LOG_MS)) {
        console.warn(JSON.stringify({ event: 'scope-supervisor.past-wake-floor', scope: this.ctx.id.toString(), stepMs: step }));
      }
      return { ...reply, wakeAt: running + step };
    }

    /** What a settled call tells the supervisor: its tenant, its wake, or that it failed. */
    #note(reply: SupervisedReply | undefined, platformTenant?: string): void {
      if (reply === undefined) {
        // Failed: whatever it committed before it threw is woken for within `prearmMs`, and the
        // facet's alarm users re-arm from the store when it fires.
        this.#want(Date.now() + prearmMs);
        return;
      }
      this.#pinTenant(reply.tenant, platformTenant);
      if (reply.wakeAt !== null) this.#want(reply.wakeAt);
    }

    /**
     * Record the tenant half of the isolate id once, from the platform's own argument, when the
     * facet's receipt names the same tenant. Anything else pins nothing: a reply naming another
     * tenant, a call that names none, a tenant already pinned. Failing closed leaves the isolate
     * per object (`unbound-<id>`), which shares with no other scope at all.
     */
    #pinTenant(reported: string | null, platformTenant: string | undefined): void {
      const pinned = this.#tenant();
      if (pinned !== null) {
        if (reported !== null && reported !== pinned) {
          console.error(`substrat: scope facet reported tenant '${reported}', pinned '${pinned}'; kept`);
        }
        return;
      }
      if (platformTenant === undefined || reported === null) return;
      if (reported !== platformTenant) {
        console.error(`substrat: scope facet reported tenant '${reported}' for a call naming '${platformTenant}'; not pinned`);
        return;
      }
      this.#write(KEY_TENANT, platformTenant);
      this.#pinned = platformTenant;
    }

    /** One call into the facet, under the pre-arm. */
    async [FORWARD](method: string, args: unknown[]): Promise<unknown> {
      return (await this.#forward(method, args)).value;
    }

    /**
     * One call, run only while the route the caller remembers still stands (`servingScopeStub`): a
     * facet sealed or loaded by a later rollback or move than the one that moved the route
     * (`routedUnder`) answers that the scope moved, and nothing ran. Without a remembered route, under
     * the object form's word that the facet serves (`upTo`, `ServedCall`): a facet loaded under a token
     * issued after that word answers that the scope moved.
     */
    async serveCall(method: string, args: unknown[], routedUnder: number | undefined, upTo?: number): Promise<ServedCall> {
      if (!scopeOwn.has(method) || NOT_SERVED_HERE.has(method)) {
        throw new Error(`scope supervisor: no method '${String(method)}' to serve`);
      }
      return this.#door.through(async () => {
        const answer = await this.#forward(method, args, routedUnder, undefined, upTo);
        return answer.moved ? { moved: true } : { served: answer.value };
      });
    }

    /**
     * #3466, Track B row 25: `serveCall` with the control plane's proof of the door call it came
     * through (`SignedPlatformProof`), for a method this supervisor holds to it
     * (`PLATFORM_HELD_SCOPE_METHODS`, while `SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM` is on). `routedUnder`
     * is null where the caller holds no route token (an app that runs this class alone), and `upTo` is
     * the object form's word, as in `serveCall`. A proof is spent before the facet answers, a moved
     * answer included. The proof is never handed to the facet. Any other method ignores it.
     */
    async serveSigned(method: string, args: unknown[], routedUnder: number | null, proof: unknown, upTo?: number): Promise<ServedCall> {
      if (!scopeOwn.has(method) || NOT_SERVED_HERE.has(method)) {
        throw new Error(`scope supervisor: no method '${String(method)}' to serve`);
      }
      return this.#door.through(async () => {
        const answer = await this.#forward(method, args, routedUnder ?? undefined, proof, upTo);
        return answer.moved ? { moved: true } : { served: answer.value };
      });
    }

    /**
     * Track B, a rollback of a busy scope (`FACET_MOVE_CALL_HOLD_MS`): the facet is then the move's source,
     * so the calls the route sends it (`serveCall`, `serveSigned`, which reach it here) are held at this
     * door, as a move into the facet holds them at the object form's: the same hold (`CallDoor`), the
     * same bound. Here, never in the facet, which never sees the route's calls before this door does.
     * The move's own calls are made by name, past the door, so a hold never waits on itself.
     */
    async holdCalls(holdId: string, ms: number): Promise<{ held: boolean }> {
      return this.#door.hold(holdId, ms);
    }

    /** End the hold `holdId` began (`holdCalls`), letting the calls it held run. */
    async releaseCalls(holdId: string): Promise<{ released: boolean }> {
      return this.#door.release(holdId);
    }

    async #forward(method: string, args: unknown[], routedUnder?: number, platformProof?: unknown, upTo?: number): Promise<Pick<SupervisedReply, 'value' | 'moved'>> {
      this.#refuseIfFenced();
      if (method !== 'liveAdmit' && method !== 'readsAdmit' && !forwarded.has(method)) throw new Error(`scope supervisor: '${method}' is not forwarded`);
      // A method the platform holds under a name of its own is not served by its plain name while the relay is on.
      if (Object.hasOwn(PLATFORM_ONLY_NAMES, method) && supervisorSignedRelayOn(this.env.SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM)) {
        throw substratError('forbidden', `scope supervisor: '${method}' is answered only through the control plane's signed call (${PLATFORM_ONLY_NAMES[method]})`);
      }
      // A read the platform holds is answered to its platform name alone while the relay is on: the plain
      // name of it is not served, from any caller, so no call reaches it by that name instead.
      if (Object.hasOwn(PLATFORM_READ_TWINS, method) && supervisorSignedRelayOn(this.env.SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM)) {
        throw substratError('forbidden', `scope supervisor: '${method}' is answered only through the control plane's signed call (${PLATFORM_READ_TWINS[method]})`);
      }
      if (PLATFORM_HELD_SCOPE_METHODS.has(method)) {
        // A held restore's dump travels once, in the proof's body (`SIGNED_DUMP_METHODS`): read back after
        // the proof is verified, or, with the switch off, as the arguments were trusted before.
        args = supervisorSignedRelayOn(this.env.SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM)
          ? [...(await this.#signedPlatform(method, args, platformProof))]
          : argsWithSignedTables(method, args, platformProof);
      }
      // #3466: synchronously, before the first await, so a call that fails part-way, or one that
      // runs beside another, has cleared it too. Nothing writes it again after this.
      if (clearsBrokerGuard(method)) this.#write(KEY_BROKER_GUARD, null);
      let admitted: { readonly digest: string; readonly expiresAt: number } | undefined;
      if (method === 'invoke') {
        const checked = await this.#signedPeer(args);
        if ('refused' in checked) return { value: checked.refused };
        args = checked.args;
        admitted = checked.admitted;
      }
      // A read commits nothing, and some calls arm before they write (`SUPERVISED_ARMING`): those are sent
      // unarmed, and anything else is armed first. A facet that cannot arm runs nothing and says so (`cold`):
      // then the call is armed and sent again.
      let armed = !(SUPERVISED_READS.has(method) || (SUPERVISED_ARMING.has(method) && this.#arms));
      if (armed) this.#inflight += 1;
      let reply: SupervisedReply | undefined;
      // The alarm this call's own pre-arm wrote, if any: the one it may take back.
      let armedAt: number | null = null;
      let over = false;
      try {
        let alarmBefore: number | null;
        if (armed) ({ before: alarmBefore, wrote: armedAt } = await this.#preArm());
        else alarmBefore = this.#alarmBefore(await this.ctx.storage.getAlarm());
        const platform = this.#platformCall(callTenantOf(method, args), alarmBefore);
        // From here the call counts as one that may commit, as if it had been armed from the start. Refused once
        // the call is over (a facet that went away mid-call): nothing would count it out again.
        const arm = async () => {
          if (over) throw new Error('scope supervisor: this call is over; it arms nothing');
          if (!armed) {
            armed = true;
            this.#inflight += 1;
          }
          armedAt = (await this.#preArm()).wrote ?? armedAt;
        };
        try {
          reply = armed
            ? await this.#inside((facet) => facet.supervisedCall(method, args, platform, routedUnder, upTo))
            : await this.#inside((facet) => facet.supervisedCall(method, args, { ...platform, arm }, routedUnder, upTo, true));
          if (reply.cold === true) {
            await arm();
            reply = await this.#inside((facet) => facet.supervisedCall(method, args, platform, routedUnder, upTo));
          }
        } catch (err) {
          // A held method this scope's code does not have yet: its code predates the held transfer
          // routes. Refused for now and retryable, and never sent again under the plain method's name. The
          // whole message must be the facet's own for this very method: a held method runs no app code that
          // could throw it, and a longer message that merely contains it is another failure.
          if (PLATFORM_HELD_SCOPE_METHODS.has(method) && err instanceof Error && err.message === noForwardedMethod(method)) {
            throw substratError('unavailable', `scope supervisor: '${method}' is not served by this scope's code yet, which predates it; redeploy the app, then make the call again`);
          }
          throw err;
        }
        if (admitted !== undefined && (reply.moved === true || isSystemDoorMoved(reply.value))) this.#movedPeer(admitted.digest, admitted.expiresAt);
        // The facet is a tombstone now (a rollback, or a carry): nothing is pushed from here again.
        if ((method === 'wipeCarried' || method === 'wipeCarriedPlatform') && reply.value === true) this.#closeMoved();
        this.#arms = reply.arms === true;
        return reply;
      } finally {
        over = true;
        if (armed) this.#inflight -= 1;
        try {
          this.#note(reply, pinnableTenantOf(method, args, reply));
          // A call that armed nothing and asked for no wake leaves the alarm as it is: nothing to settle.
          if (armed || reply === undefined || reply.wakeAt !== null) {
            await this.#settleAlarm(false, {
              noScope: reply !== undefined && reply.tenant === null,
              armedAt,
              deleted: method === 'destroyStorage' && reply !== undefined,
            });
          }
        } catch (err) {
          // The pre-arm stands, so a failure here costs an early alarm, never a lost one.
          console.error('substrat: scope supervisor could not settle its alarm', err);
          this.#storeNoted(null);
        }
        this.#readsNote(reply);
        await this.#catchUp();
      }
    }

    /** The handler's sets know the time it runs for (`runAlarm`): a next alarm is always later than it. */
    async alarm(info?: AlarmInvocationInfo): Promise<void> {
      await runAlarm(this.ctx.storage, info, () => this.#alarm(info));
    }

    async #alarm(info?: AlarmInvocationInfo): Promise<void> {
      if (this.#fenced !== null) return;
      this.#inflight += 1;
      // Whatever stood, pre-arm or not, has fired: the run settles the alarm anew.
      this.#prearmed = null;
      let reply: SupervisedReply | undefined;
      let deferred = false;
      try {
        // The runtime runs an alarm again when its run does not finish, so a first run arms nothing:
        // if this object resets inside it, the runtime's retry is the wake. A retry arms first, as
        // every run did before, so a scope that resets in its alarm again and again is never left
        // to the runtime's cap on retries: the alarm it sets is a new one, whose own retries start over.
        if (info?.isRetry === true) await this.#preArm();
        // What is due by the time this run is for is this run's, even when the runtime starts it a little early.
        const due = dueBy(info);
        const stored = this.#storedWant();
        if (stored !== null && stored <= due) this.#served = stored;
        if (this.#noted !== null && this.#noted <= due) this.#noted = null;
        this.#closeEnded();
        // Track B, decision (a): while a rollback holds this scope's calls (`holdCalls`), the facet's alarm is not
        // forwarded, so it runs nothing and writes nothing: what it wanted waits for the hold's end at the latest,
        // which the hold's bound caps (`FACET_MOVE_CALL_HOLD_MAX_MS`). One already forwarded when a hold begins
        // counts as a call inside. This object's own rows (the pre-arm, the wake) are not the scope's store.
        // alarm-info-allow: the facet never sets an alarm; this object sets it, inside its own runAlarm(info).
        const ran = await this.#door.unlessHeld(() => this.#inside((facet) => facet.supervisedCall('alarm', [], this.#platformCall())));
        if ('heldUntil' in ran) {
          deferred = true;
          this.#deferUntil(ran.heldUntil + HOLD_END_SLACK_MS);
        } else {
          reply = ran.value;
          this.#arms = reply.arms === true;
        }
      } catch (err) {
        // A failure it caught is asked for again `prearmMs` out (`#note`), as before.
        console.error('substrat: scope facet alarm failed; armed again', err);
      } finally {
        this.#inflight -= 1;
        // K-69: the error of a settle that did not finish, rethrown below. The alarm that ran is spent, so a settle that
        // threw may have left none standing; failing the run makes the runtime run it again, and that retry pre-arms first
        // (`isRetry`), so the scope is never left without one. What the facet wanted is in `KEY_WANT_AT`, kept for it.
        let unsettled: { readonly err: unknown } | null = null;
        try {
          // A deferred alarm did not fail: what it wanted is kept for the hold's end, which the full settle arms.
          if (!deferred) this.#note(this.#floored(reply, info?.scheduledTime));
          if (this.#served !== null) this.#dropServed();
          await this.#settleAlarm(true);
        } catch (err) {
          console.error('substrat: scope supervisor could not settle its alarm; the runtime runs the alarm again', err);
          unsettled = { err };
          this.#storeNoted(null);
        }
        try {
          this.#readsNote(reply);
          await this.#catchUp();
        } catch (err) {
          // Its own failure fails the run, as before; behind an unsettled alarm it is logged, so the settle's error is the one thrown.
          if (unsettled === null) throw err;
          console.error('substrat: scope supervisor could not finish its alarm after an unsettled alarm', err);
        }
        if (unsettled !== null) throw unsettled.err;
      }
    }

    // -- a peer call, signed ----------------------------------------------------------------

    /**
     * #3466 (broker RFC §6.2): with `SUBSTRAT_SUPERVISOR_SIGNED_PEER` on, a forwarded `invoke` that
     * names a calling app reaches the facet only once this supervisor has verified, itself, the
     * envelope the peer door handed on (`admitSignedPeer`), the router's or, for a call from a queue,
     * the control plane's: its pinned tenant, its app, its
     * own scope, the signed caller, and the call the script made equal to the signed one. The facet
     * then runs the signed body's operation and input, and never sees the proof. Any other call, and
     * every call with the switch off, passes as before.
     *
     * The envelope names no environment, and a supervisor knows none of its own, so a named
     * environment's peer call to its pair (D-83) is judged by the same pins as production's: it is
     * admitted only at the scope it was signed for.
     *
     * A proof is admitted once. When the facet answers its call as moved, nothing ran and the door
     * gates again with the same proof, which this refuses as `unavailable` rather than as a replay
     * (`#moved`), so the caller makes a new call instead of reading tampering.
     *
     * A refusal comes back as the invoke's failure envelope, so its code survives the hop: a call
     * signed for another instance, or not as the script made it, is `forbidden`; one with no
     * signature, and a scope whose tenant no platform call has pinned, are `unavailable` for now: a
     * rollout out of order, which nothing about the call could correct. So is one whose signature is no
     * longer current: nothing ran, and a new signature settles it, where `forbidden` would have the
     * control plane give up a queued call for good.
     */
    async #signedPeer(
      args: unknown[],
    ): Promise<{ readonly args: unknown[]; readonly admitted?: { readonly digest: string; readonly expiresAt: number } } | { readonly refused: unknown }> {
      if (!supervisorSignedRelayOn(this.env.SUBSTRAT_SUPERVISOR_SIGNED_PEER) || args[INVOKE_ARG.verticalCaller] == null) {
        return { args };
      }
      const failure = (code: 'forbidden' | 'unavailable', message: string) => ({
        refused: { result: null, platformRequests: 0, failure: toWireFailure(substratError(code, message)) },
      });
      const tenantId = this.#tenant();
      const scopeId = this.ctx.id.name;
      if (tenantId === null || !scopeId) {
        return failure('unavailable', 'scope supervisor: a peer call refused for now: no tenant is pinned for this scope yet');
      }
      const options = (args[INVOKE_ARG.invokeOptions] ?? {}) as { readonly idempotencyKey?: unknown; readonly queued?: unknown };
      const now = () => Math.floor(Date.now() / 1000);
      const proof = args[INVOKE_ARG.signedPeer] as Partial<SignedRelayProof> | null | undefined;
      const digest = typeof proof?.envelope === 'string' && typeof proof.signature === 'string' ? await proofDigest(proof.envelope, proof.signature) : null;
      const verdict = await admitSignedPeer({
        proof: args[INVOKE_ARG.signedPeer],
        keys: await supervisorRouterKeys(this.env.SUBSTRAT_WIRE_ROUTER_KEYS),
        platformKeys: () => supervisorPlatformKeys(this.env.SUBSTRAT_WIRE_PLATFORM_KEYS),
        audience: this.env.SUBSTRAT_WIRE_AUDIENCE,
        // No environment: the envelope names none, and this supervisor knows none of its own (above).
        serves: { tenantId, app: this.#app(), scopeId, environment: null },
        nonces: this.#nonces(),
        nowSeconds: now(),
        clockSeconds: now,
        asked: {
          tenantId: args[INVOKE_ARG.tenantId],
          scopeId: args[INVOKE_ARG.scopeId],
          caller: args[INVOKE_ARG.verticalCaller],
          operation: args[INVOKE_ARG.operation],
          idempotencyKey: options.idempotencyKey,
          queued: options.queued,
        },
      });
      if (!verdict.ok) {
        if (verdict.reason === 'unverified' && verdict.wire === 'replay' && digest !== null && this.#movedOnce(digest)) {
          return failure('unavailable', 'scope supervisor: a peer call refused for now: the scope restarted or moved after its door read it, and nothing ran; make the call again');
        }
        if (verdict.reason === 'missing') {
          return failure('unavailable', 'scope supervisor: a peer call refused for now: it carries no signature; its sender does not sign for this deployment yet');
        }
        console.warn(JSON.stringify({ supervisor: 'signed-peer-refused', reason: verdict.reason, wire: verdict.wire ?? null, scopeId }));
        if (verdict.wire === 'expired') {
          return failure('unavailable', 'scope supervisor: a peer call refused for now: its signature is no longer current, and nothing ran; make the call again');
        }
        return failure('forbidden', 'scope supervisor: a peer call refused: it was not signed for this scope');
      }
      const next = args.slice(0, INVOKE_ARG.signedPeer);
      next[INVOKE_ARG.operation] = verdict.call.operation;
      next[INVOKE_ARG.input] = verdict.call.input;
      const expiresAt = proof?.envelope ? (decodeWireEnvelope(proof.envelope)?.claims.exp ?? 0) * 1000 : 0;
      return digest === null ? { args: next } : { args: next, admitted: { digest, expiresAt } };
    }

    /** A signed peer call the facet answered as moved: remembered until its proof expires (`#moved`). */
    #movedPeer(digest: string, expiresAt: number): void {
      const now = Date.now();
      for (const [key, until] of this.#moved) if (until <= now) this.#moved.delete(key);
      // Bounded: a moved answer is rare, and the oldest is the one least likely to come back.
      if (this.#moved.size >= 64) this.#moved.delete(this.#moved.keys().next().value!);
      if (expiresAt > now) this.#moved.set(digest, expiresAt);
    }

    /** Whether this proof's call was answered as moved and has not expired: taken once, synchronously. */
    #movedOnce(digest: string): boolean {
      const until = this.#moved.get(digest);
      this.#moved.delete(digest);
      return until !== undefined && until > Date.now();
    }

    // -- the control plane's call, signed -----------------------------------------------------

    /**
     * #3466, Track B row 25: a held method runs only once this supervisor has verified, itself, the
     * control plane's envelope of the door call it came through (`admitSignedPlatform`): this
     * deployment's audience, its pinned tenant (any before a pin), its own scope, and a door route
     * that may reach the method.
     * The script's isolate still runs the app's own code (broker RFC §6.4), which holds the scope
     * namespace, so a call that carries no such proof is the app's, never the platform's.
     *
     * Refused, it throws, before anything is spent on what it can see first: only an error's message
     * crosses the hop, so the door answers 503 and the control plane sees its call fail. A call with
     * no signature says the control plane does not sign for this deployment yet, and is refused for
     * now; a version 1 envelope (`malformed`), or one signed for another instance, route or method, or
     * run with arguments other than its signed body's, is refused finally. A proof is admitted once:
     * its nonce is spent here.
     */
    async #signedPlatform(method: string, args: readonly unknown[], proof: unknown): Promise<readonly unknown[]> {
      return signedPlatformArgs({ env: this.env, scopeId: this.ctx.id.name, tenantId: this.#tenant(), nonces: this.#nonces(), method, args, proof });
    }

    // -- a relayed message, signed -----------------------------------------------------------

    /**
     * #3466 (broker RFC §6.2): take one message another app's broker relayed here through the router
     * (K-74), but only once this supervisor has verified, itself, that the router signed it for
     * exactly the instance it serves: its pinned tenant, its app, its own scope, production
     * (`admitSignedRelay`). Admitted, the message goes to the broker bound as
     * `SUBSTRAT_DELIVERY_BROKER` for this (tenant, app): the platform-supplied one, never a
     * deployment's own `deliveryBroker`. The facet is not called. Off unless
     * `SUBSTRAT_SUPERVISOR_SIGNED_RELAY` is `on`.
     *
     * Two answers. A signed envelope that names another instance is refused, finally (`forbidden`).
     * A relay that carries no signature says the router is not signing for this deployment yet: a rollout out of order, not a forgery the sender could
     * correct. That throws, so the sending broker keeps the message and retries (in time it reaches
     * the dead letter, where someone sees it), rather than dropping it as settled. A scope whose
     * tenant no platform call has pinned yet throws for the same reason.
     */
    async relaySigned(proof: unknown): Promise<RelayAnswer> {
      this.#refuseIfFenced();
      if (!supervisorSignedRelayOn(this.env.SUBSTRAT_SUPERVISOR_SIGNED_RELAY)) {
        throw new Error('scope supervisor: a signed relay refused: this deployment does not take relays at the supervisor');
      }
      const tenantId = this.#tenant();
      const scopeId = this.ctx.id.name;
      if (tenantId === null || !scopeId) {
        throw new Error('scope supervisor: a signed relay refused for now: no tenant is pinned for this scope yet');
      }
      const now = () => Math.floor(Date.now() / 1000);
      const verdict = await admitSignedRelay({
        proof,
        keys: await supervisorRouterKeys(this.env.SUBSTRAT_WIRE_ROUTER_KEYS),
        audience: this.env.SUBSTRAT_WIRE_AUDIENCE,
        // Production's: this supervisor takes production's relays alone, and refuses one naming an environment.
        serves: { tenantId, app: this.#app(), scopeId, environment: null },
        nonces: this.#nonces(),
        nowSeconds: now(),
        clockSeconds: now,
      });
      if (!verdict.ok) {
        if (verdict.reason === 'missing') {
          throw new Error('scope supervisor: a relay refused for now: it carries no router signature; the router does not sign for this deployment yet');
        }
        console.warn(JSON.stringify({ supervisor: 'signed-relay-refused', reason: verdict.reason, wire: verdict.wire ?? null, scopeId }));
        return { outcome: 'refused', reason: 'forbidden', message: 'the relay was not signed for this scope' };
      }
      const ns = this.env.SUBSTRAT_DELIVERY_BROKER;
      if (!ns) return { outcome: 'no-broker' };
      // An accepted relay is held by this scope's broker and names its people, so an unconfirmed
      // erasure must no longer answer empty (`KEY_BROKER_GUARD`): removed for good, before the broker
      // is reached, so a relay that then fails has removed it too.
      this.#write(KEY_BROKER_GUARD, null);
      const broker = ns.get(ns.idFromName(brokerName(tenantId, this.#app()))) as unknown as {
        acceptRelayed(envelope: unknown): Promise<unknown>;
      };
      return relayAnswer.parse(await broker.acceptRelayed(verdict.envelope));
    }

    /** What this object, the store's only writer, remembers about its nonce store between claims (#5385). */
    #nonceMemo: WireNonceMemo = {};

    /**
     * This supervisor's own nonce store: the kernel's, in the object's storage beside the marker
     * table, never in the facet's. A relay's nonce is spent once here, whatever the entry spent.
     */
    #nonces(): WireNonceCache {
      return wireNoncesOf(this.ctx.storage, this.#nonceMemo);
    }

    // -- live reads -------------------------------------------------------------------------

    /** Every socket with a usable attachment, as the roster a revived supervisor rebuilds. */
    #held(): HeldSocket[] {
      const held: HeldSocket[] = [];
      for (const ws of this.ctx.getWebSockets()) {
        if (this.ctx.getTags(ws).includes(READS_TAG)) continue;
        let attachment: unknown;
        try {
          attachment = ws.deserializeAttachment();
        } catch {
          continue;
        }
        const subscription = readSubscription(attachment);
        const a = attachment as { sid?: unknown; cursor?: unknown } | null;
        if (!subscription || typeof a?.sid !== 'string' || typeof a.cursor !== 'string') continue;
        held.push({ ws, sid: a.sid, cursor: a.cursor, attachment: attachment as Record<string, unknown>, subscription });
      }
      return held;
    }

    /** Close every socket whose session has ended; return the rest. */
    #closeEnded(now = new Date().toISOString()): HeldSocket[] {
      const live: HeldSocket[] = [];
      for (const held of this.#held()) {
        if (held.subscription.expiresAt !== undefined && held.subscription.expiresAt <= now) {
          try {
            held.ws.close(LIVE_CLOSE.revoked, 'the session that opened this subscription has ended');
          } catch {
            // Already gone.
          }
          continue;
        }
        live.push(held);
      }
      return live;
    }

    /** Close every socket of a scope that is no longer served here, so each client reconnects through the route. */
    #closeMoved(): void {
      for (const ws of this.ctx.getWebSockets()) {
        try {
          if (this.ctx.getTags(ws).includes(READS_TAG)) ws.close(READ_SIGNAL_CLOSE.again, 'the scope moved; open another');
          else ws.close(1012, 'the scope moved; reconnect');
        } catch {
          // Already closing.
        }
      }
    }

    /** Run catch-up passes after a call, one chain at a time. Never throws: a push is a hint. */
    #catchUp(): Promise<void> {
      if (this.#fenced !== null || this.ctx.getWebSockets().length === 0) return this.#live;
      this.#live = this.#live.then(
        () => this.#catchUpPasses(),
        () => this.#catchUpPasses(),
      ).catch((err) => {
        console.error('substrat: scope supervisor live catch-up failed', err);
      });
      return this.#live;
    }

    async #catchUpPasses(): Promise<void> {
      for (let pass = 0; pass < LIVE_CATCHUP_PASSES; pass++) {
        const held = this.#closeEnded();
        if (held.length === 0) return;
        // The tenant the sockets' admissions named, when they all name the same one.
        const admitted = new Set(held.map((h) => h.attachment[ADMITTED_TENANT]));
        const [only] = admitted;
        const callTenant = admitted.size === 1 && typeof only === 'string' ? only : null;
        const answer = await this.#inside((facet) =>
          facet.liveCatchUp(
            held.map((h) => ({ sid: h.sid, attachment: h.attachment, cursor: h.cursor })),
            this.#sockets,
            // The pass decides each socket by the same checks a call makes, so it reads what a call reads.
            this.#platformCall(callTenant),
          ),
        );
        for (const h of held) {
          const next = answer.cursors[h.sid];
          if (next === undefined || next <= h.cursor) continue;
          try {
            h.ws.serializeAttachment({ ...h.attachment, cursor: next });
          } catch {
            // Closed meanwhile.
          }
        }
        if (!answer.behind) return;
      }
      // Still behind: the rest is an alarm away, not a longer hold on this object.
      this.#want(Date.now());
      await this.#settleAlarm();
    }

    async #subscribe(request: Request): Promise<Response> {
      const asked: LiveAdmitRequest = { url: request.url, headers: [...request.headers] };
      const admission = (await this[FORWARD]('liveAdmit', [asked])) as LiveAdmission;
      if (!admission.admitted) {
        return new Response(admission.body, { status: admission.status, headers: admission.headers });
      }
      const principal = admission.subscription.principal;
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      // The object's cap (#938), counted over the sockets still live.
      if (this.#closeEnded().filter((h) => h.subscription.principal === principal).length >= LIVE_SOCKETS_PER_PRINCIPAL) {
        server.accept();
        server.close(LIVE_CLOSE.tooMany, 'too many live subscriptions for this principal; poll instead');
        return new Response(null, { status: 101, webSocket: client });
      }
      // A resume names the last event the client heard: the walk starts there, never later than
      // the mark the facet admitted at. Anything else in the header is ignored, not trusted.
      const resume = request.headers.get(LIVE_RESUME_HEADER);
      const cursor = resume !== null && EVENT_ID.test(resume) && resume < admission.cursor ? resume : admission.cursor;
      const sid = crypto.randomUUID();
      this.ctx.acceptWebSocket(server, [sid]);
      // Written after the facet's subscription, so a key of the same name there is overwritten.
      server.serializeAttachment({ ...admission.subscription, sid, cursor, [ADMITTED_TENANT]: callTenantOf('liveAdmit', [asked]) });
      if (typeof admission.subscription.expiresAt === 'string') await this.#settleAlarm();
      if (cursor < admission.cursor) void this.#catchUp();
      return new Response(null, { status: 101, webSocket: client });
    }

    // -- signals for reads (#4361 row 9, RFC live-client §9) ----------------------------------

    /** Whether signals for reads are on: `SUBSTRAT_READ_SIGNALS=on`, bound on an app's script by default. */
    #readsOn(): boolean {
      return this.env.SUBSTRAT_READ_SIGNALS === READ_SIGNALS_ON;
    }

    #readsSockets(): WebSocket[] {
      return this.ctx.getWebSockets(READS_TAG);
    }

    /** A signal socket's own tag, beside `READS_TAG`. */
    #readsSid(ws: WebSocket): string | null {
      return this.ctx.getTags(ws).find((tag) => tag !== READS_TAG) ?? null;
    }

    #readsAttachment(ws: WebSocket): Record<string, unknown> | null {
      try {
        const attachment = ws.deserializeAttachment() as unknown;
        return attachment !== null && typeof attachment === 'object' ? (attachment as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }

    /** Run `fn` after every signal message and pass before it. Never throws. */
    #readsWork(fn: () => Promise<void>): Promise<void> {
      this.#readsChain = this.#readsChain.then(fn, fn).catch((err) => {
        console.error('substrat: scope supervisor read signals failed', err);
      });
      return this.#readsChain;
    }

    /**
     * After a call: a pass is due when the facet's write mark moved since the last pass began, or the
     * call carried none (it failed, or the switch was off for it). Unknown is never unchanged (RFC §9).
     */
    #readsNote(reply: SupervisedReply | undefined): void {
      if (!this.#readsOn() || this.#readsSockets().length === 0) return;
      if (reply?.writes !== undefined && reply.writes === this.#readsPassed) return;
      this.#readsSince ??= Date.now();
      this.#readsSchedule();
    }

    /** Queue one pass, unless one is queued. Calls before it share it. */
    #readsSchedule(): void {
      if (this.#readsTimer !== null) return;
      this.#readsTimer = setTimeout(() => {
        this.#readsTimer = null;
        void this.#readsWork(() => this.#readsPass());
      }, this.#readsPassMs);
    }

    /** Close every signal socket. */
    #readsClose(code: number, reason: string): void {
      for (const ws of this.#readsSockets()) {
        try {
          ws.close(code, reason);
        } catch {
          // Already gone.
        }
      }
    }

    /** Send what the facet decided for one socket, keep its state, and close it if it said so. */
    #readsApply(ws: WebSocket, turn: ReadsSocketTurn, tenant: unknown): void {
      try {
        for (const frame of turn.frames) ws.send(frame);
        // The tenant its admission named, written here again, so no facet can set it.
        if (turn.state !== null && typeof turn.state === 'object') ws.serializeAttachment({ ...turn.state, [ADMITTED_TENANT]: tenant });
      } catch {
        // The socket went away; the runtime delivers its close.
      }
      if (turn.close) {
        try {
          ws.close(turn.close.code, turn.close.reason);
        } catch {
          // Already gone.
        }
      }
    }

    /** Open a signal socket: the facet admits it (`readsAdmit`), and this object holds it. */
    async #acceptReads(request: Request): Promise<Response> {
      const asked: LiveAdmitRequest = { url: request.url, headers: [...request.headers] };
      const admission = (await this[FORWARD]('readsAdmit', [asked])) as ReadsAdmission;
      if (!admission.admitted) {
        return new Response(admission.body, { status: admission.status, headers: admission.headers });
      }
      this.#readsPassMs = admission.passMs;
      const principal = (admission.state as { principal?: unknown } | null)?.principal;
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      const held = this.#readsSockets().filter((ws) => this.#readsAttachment(ws)?.principal === principal).length;
      if (held >= admission.perPerson) {
        server.accept();
        server.close(READ_SIGNAL_CLOSE.tooMany, 'too many signal sockets for this person on this scope; poll instead');
        return new Response(null, { status: 101, webSocket: client });
      }
      // Hibernatable, as the object's: a scope with a page open sleeps between commits, its socket included.
      this.ctx.acceptWebSocket(server, [READS_TAG, crypto.randomUUID()]);
      server.serializeAttachment({ ...(admission.state as object), [ADMITTED_TENANT]: callTenantOf('readsAdmit', [asked]) });
      return new Response(null, { status: 101, webSocket: client });
    }

    /** One page message, decided in the facet (`readsMessage`). */
    async #readsMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
      if (typeof message !== 'string') {
        ws.close(1009, 'a signal message is JSON text of at most 32 kB');
        return;
      }
      const sid = this.#readsSid(ws);
      const attachment = this.#readsAttachment(ws);
      if (sid === null || attachment === null) {
        ws.close(READ_SIGNAL_CLOSE.again, 'this socket holds no state; open another');
        return;
      }
      if (this.#fenced !== null) {
        ws.close(READ_SIGNAL_CLOSE.poll, 'this scope is not served here; poll instead');
        return;
      }
      const tenant = attachment[ADMITTED_TENANT];
      let answer: ReadsMessageAnswer;
      try {
        answer = await this.#inside((facet) =>
          facet.readsMessage({ sid, state: attachment }, message, this.#platformCall(typeof tenant === 'string' ? tenant : null)),
        );
      } catch (err) {
        console.error('substrat: scope supervisor could not decide a signal message', err);
        // `again` reopens at once, and a page whose facet keeps throwing would reopen for ever.
        if (++this.#readsFailed >= READS_FAILED_POLL) ws.close(READ_SIGNAL_CLOSE.poll, 'this scope could not check its reads; poll instead');
        else ws.close(READ_SIGNAL_CLOSE.again, 'this socket could not be served; open another');
        return;
      }
      this.#readsFailed = 0;
      this.#readsPassMs = answer.passMs;
      this.#readsApply(ws, answer, tenant);
      if (answer.pass) this.#readsSchedule();
    }

    /** One pass over every signal socket, decided in the facet (`readsPass`). */
    async #readsPass(): Promise<void> {
      const since = this.#readsSince;
      this.#readsSince = null;
      const sockets = this.#readsSockets();
      if (sockets.length === 0) return;
      // Refused here, so refused for good: its sockets poll, and are not opened again (RFC §9).
      if (this.#fenced !== null) return this.#readsClose(READ_SIGNAL_CLOSE.poll, 'this scope is not served here; poll instead');
      const held: SupervisedReadsSocket[] = [];
      const bySid = new Map<string, { ws: WebSocket; tenant: unknown }>();
      for (const ws of sockets) {
        const sid = this.#readsSid(ws);
        const attachment = this.#readsAttachment(ws);
        if (sid === null || attachment === null) {
          try {
            ws.close(READ_SIGNAL_CLOSE.again, 'this socket holds no state; open another');
          } catch {
            // Already gone.
          }
          continue;
        }
        held.push({ sid, state: attachment });
        bySid.set(sid, { ws, tenant: attachment[ADMITTED_TENANT] });
      }
      if (held.length === 0) return;
      // The tenant the sockets' admissions named, when they all name the same one, as a catch-up pass.
      const admitted = new Set([...bySid.values()].map((h) => h.tenant));
      const [only] = admitted;
      const callTenant = admitted.size === 1 && typeof only === 'string' ? only : null;
      let answer: ReadsPassAnswer;
      try {
        answer = await this.#inside((facet) => facet.readsPass(held, since, this.#platformCall(callTenant)));
      } catch (err) {
        // Nothing was decided: the writes it would have looked at wait for the next pass.
        console.error('substrat: scope supervisor read signals pass failed', err);
        // A facet that keeps throwing would hold the object awake on the timer for as long as a page is open,
        // since only a pass that ran closes a socket at the end of its life: its pages poll instead.
        if (++this.#readsFailed >= READS_FAILED_POLL) return this.#readsClose(READ_SIGNAL_CLOSE.poll, 'this scope could not check its reads; poll instead');
        this.#readsSince ??= since ?? Date.now();
        this.#readsSchedule();
        return;
      }
      this.#readsFailed = 0;
      this.#readsPassed = answer.writes;
      this.#readsPassMs = answer.passMs;
      for (const [sid, turn] of Object.entries(answer.turns)) {
        const h = bySid.get(sid);
        if (h) this.#readsApply(h.ws, turn, h.tenant);
      }
      if (answer.again) this.#readsSchedule();
    }

    async fetch(request: Request): Promise<Response> {
      this.#refuseIfFenced();
      const url = new URL(request.url);
      if (url.pathname === READS_SOCKET_PATH && this.#readsOn()) return this.#acceptReads(request);
      if (url.pathname === LIVE_SUBSCRIBE_PATH && isUpgradeRequest(request)) return this.#subscribe(request);
      // The facet's answer to anything else (no such surface, not an upgrade). Nothing there writes.
      return this.#inside((facet) => facet.fetch(request));
    }

    async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
      // The scope class's protocol: `ping`/`pong` only, answered by the auto-response normally.
      if (message === 'ping') {
        ws.send('pong');
        return;
      }
      // #4361 row 9: a signal socket speaks `watch`, `unwatch` and `have`, decided in the facet.
      if (this.ctx.getTags(ws).includes(READS_TAG)) await this.#readsWork(() => this.#readsMessage(ws, message));
    }

    webSocketClose(ws: WebSocket, code: number): void {
      try {
        ws.close(code === 1006 ? 1000 : code, 'scope closing the subscription');
      } catch {
        // Already gone.
      }
    }

    webSocketError(_ws: WebSocket, error: unknown): void {
      console.error('substrat: live-read socket error', error);
    }
  }

  // The scope's RPC surface, each method a call into the facet under the pre-arm.
  for (const name of forwarded) {
    if (Object.prototype.hasOwnProperty.call(ScopeSupervisor.prototype, name)) continue;
    Object.defineProperty(ScopeSupervisor.prototype, name, {
      value: function (this: ScopeSupervisor, ...args: unknown[]) {
        return this[FORWARD](name, args);
      },
      writable: true,
      configurable: true,
    });
  }
  return ScopeSupervisor;
}
