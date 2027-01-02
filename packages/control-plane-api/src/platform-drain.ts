import {
  INERT_SCOPE_REASON,
  isConnectorRefusal,
  isPrimaryScope,
  lifecycleRefusal,
  PAYER_ANCESTORS_MAX,
  platformIntentFailureMessage,
  PROCESS_HOLD_MAX_MS,
  provisioningChain,
  resolveScopeRecord,
  samePeerVertical,
  SIBLING_OF_HOME_REASON,
  ulid,
  withheldOpsFailure,
  withheldStaffFailure,
  type ConnectorHandler,
  type OpsFailureFilter,
  type OpsFailureInput,
  type PlatformRequestSettle,
  type ProvisionScopeInput,
  type ScopeHost,
  MAIL_FAILURE_WITHHELD,
} from '@substrat-run/kernel';
import { isTerminalDispatchFailure, providerErrorStatus } from './provider-error.js';
import {
  principalId as principalIdSchema,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  provisionSiblingPayload,
  provisionChildPayload,
  provisionedScopeIdOf,
  childSiblingRefusal,
  archiveScopePayload,
  callsDeclares,
  peerInvokePayload,
  PEER_INVOKE_KIND,
  peerProcessFollow,
  type ProcessRunStatus,
  type PeerInvokePayload,
  PEER_CALL_DONE,
  PEER_CALL_REFUSED,
  PLATFORM_REQUEST_ENTITY_TYPE,
  type PeerCallOutcomeEvent,
  undeclaredCallMessage,
  type PeerCaller,
  type PeerCallRequest,
  provisionTenantPayload,
  setEntitlementsPayload,
  connectorDispatchPayload,
  CONNECTOR_DISPATCH_KIND_PREFIX,
  MAX_PENDING_PLATFORM_REQUESTS,
  modelUsageLine,
  type ModelUsageLine,
  MODEL_USAGE_KIND,
  DELIVER_LOGOUT_KIND,
  CONNECT_LINK_SEND_KIND,
  SEND_EMAIL_KIND,
  SWEEP_RUNS_KIND,
  isUndecodablePlatformRequest,
  platformRequestId,
  createTenantInput,
  errorCode,
  errorCodeOf,
  type ErrorCode,
  type OpsFailureEntry,
  type z,
  type PlatformActorId,
  type PlatformRequest,
  type PlatformRequestEntry,
  type PlatformRequestPage,
  type PlatformRequestFailure,
  type PlatformOutcomeEvent,
  type ConnectionReach,
  type ProvisionReconcileResult,
  type Scope,
  type ScopeId,
  type ScopeLifecycle,
  type TenantId,
  sweepRunsPayload,
  neutralUpstreamMarkers,
  withoutUpstreamReference,
  grantableEntitlements,
  NOT_BILLABLE_ENTITLEMENT,
  bareSlug,
  PLACES_CONFIG_PREFIX,
  SHARED_ISSUER_CONFIG_KEY,
  placeRegistration,
  CLIENT_REDIRECTS_CONFIG_PREFIX,
  MAX_CLIENT_REDIRECT_HOSTNAMES,
  clientRedirects,
  schedulePulseDue,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { withoutRecipient } from './email-intent.js';
import { attributeFailure, terminalFailureNote } from './failure-attribution.js';
import { routeOfScope } from './scope-copy-cleanup.js';
import { hasBeenOn } from './scope-move-seal.js';
import { connectionEntityGrantsForScope, connectionGrantsForScope, type VerticalClient } from './vertical-client.js';
import { bindingsIntoFamily, installBoundRefusal, retireBlockersOf } from './install-preflight.js';
import { reconcileThenReassert } from './reconcile.js';
import { establishedInstall, type ProvisionAsker } from './established-install.js';
import { changeClients, deliverSettings, followBinding, whileNotMoving, type ScopeMark } from './sign-in-record.js';
import { staffOnlyConfigKeyOf } from './issuer-config.js';
import { peopleMasterUnboundFor, peopleMasterUnboundMessage } from './people-master-refusal.js';
import { runningVersionOf } from './platform-scope-stores.js';
import { CarriedStateBusy } from './carried-connector-state.js';
import { modelBackstopAt, modelBackstopRequestId } from './model-reconcile.js';
import { activateSeated, activationOf } from './activate-install.js';
import { pairOfScope } from './child-scopes.js';
import { mapError } from './errors.js';
import { appNamesIn, registeredSlugOf, servingIfAny } from './scope-deployment.js';
import type { AskEarlierMajors } from './earlier-major.js';
import { DataNotWhereServed } from './scope-move-seal.js';
import { collectBlobStoreHandles, collectTenantStoreHandles } from './tenant-stores.js';
import type { PatchScriptBindingsFn } from './wfp.js';
import type { ClientScope } from './platform-wire.js';
import { SCOPE_ID_USED_REASON, scopeIdUsedBefore, scopeIdUsedRefusal, type ScopeBackupStore } from './backups.js';

/**
 * The platform-intent drain engine (Phase B2 of docs/architecture/platform-intents.md). A vertical
 * enqueues typed intents in its own scope DO (`ctx.requestPlatform`, Phase A); because those rows
 * live in the vertical's deployment (K-31), the platform PULLS them over the vertical's `/internal`
 * surface (`VerticalClient`, Phase B1's read/settle exposed there) and executes each with its own
 * `HostAdmin` authority. Identity is inherent: the caller already holds `(tenant, scope, vertical)`
 * for the scope being drained — nothing is asserted by the vertical.
 */

/** The scope an intent was drained from — the platform's authoritative context, from its directory. */
export interface PlatformRequestContext {
  tenantId: TenantId;
  scopeId: ScopeId;
  vertical: string;
  /**
   * The version-registry id bound to the scope at drain time (the signals `version`
   * stamp, #1231) — an approximation of the version that enqueued the intent, which
   * is why it is optional rather than required: a caller that cannot say should say
   * nothing, not guess.
   */
  versionId?: string | null;
  /**
   * #3530 step 6: which connections the scope's effects may go through, as the drain decided it and
   * hands it to a handler: `own` for the scope of a named environment given connections of its own,
   * whose handler must use the scope's own connection and never the tenant's. Absent reads as an
   * install's, which is what every caller before it was; a handler's own fence (`resolve`) still
   * refuses a non-install a connection it does not own.
   */
  connections?: ConnectionReach;
  /**
   * Who delivered the intent while the app runs broker-live, recorded on its settled receipt: the
   * control plane's trigger for this drain (`broker-kick`, `drain`), or `broker` when the broker's peer
   * receiver delivered one queued peer call itself (D-90 §5, `brokerPeerDelivery`).
   */
  deliveryPath?: DeliveryPath;
  /**
   * #3186: the scope's intents this drain listed before this one and has not settled `done` or
   * `failed`, oldest first: one whose handler threw or deferred this pass, one held for the scope's
   * own wake, one skipped as tried earlier in the pass. A kind whose later intent replaces an earlier
   * one (a team's payment standing) defers while an earlier one of its own is here, so a retry of the
   * earlier never lands after the later. Order is the scope's own, so it holds within one scope only.
   * Absent when the caller is not a drain.
   */
  unsettledBefore?: readonly PlatformRequest[];
}

/**
 * What the DRAIN needs beyond what a handler is handed (#2005): the scope's kind and lineage,
 * from its directory record, so the drain itself asks `isPrimaryScope` — the door decides,
 * not each caller. Not on `PlatformRequestContext`, because no handler is the place that
 * decides it: a non-primary scope's intents never reach one.
 */
export interface PlatformDrainContext extends PlatformRequestContext {
  scope: Pick<Scope, 'kind' | 'forkedFrom'>;
  /**
   * The scope's and its tenant's status, from the directory (#1713). A scope that is not active,
   * or whose tenant is not, has its intents DEFERRED: listed, so the backlog still counts them,
   * and never dispatched or settled, so no attempt is burned and the first drain after it is live
   * again runs them. Required for the reason `scope` is: a caller that forgot would drain a held
   * scope's intents with platform authority.
   */
  lifecycle: Pick<ScopeLifecycle, 'scope' | 'tenant'>;
  /**
   * K-73: the same, read only when the drain needs it. Given, the drain asks it once, when its first page
   * lists an intent or counts one pending, judges that answer in place of `lifecycle` and hands it to every
   * handler; a drain that meets no intent never asks it, and is not held. Until it answers, `lifecycle` is
   * the caller's value, which holds (`drainContextOf` gives a tenant `reaped`), so a reader that never asks
   * still holds. A failed ask fails the drain, as a failed read before it did.
   */
  lifecycleOf?: () => Promise<Pick<ScopeLifecycle, 'scope' | 'tenant'>>;
  /**
   * #3530 step 6: the directory's `HostAdmin.connectionReach` for a scope that is not an install. Only
   * `own` changes anything: such a scope's intents of a kind `PlatformDrainOptions.ownConnectionKind`
   * names are dispatched, every other kind stays inert. Ignored for an install, which is `all` by its
   * record; absent for any other scope reads as `none`.
   */
  reach?: ConnectionReach;
  /**
   * #3695: the delivery mode the directory gives this scope (`deliveryOfScope`), told to the
   * deployment on the pending read, for one that learns it there rather than on a scope wake: the
   * auth-server's intent journal, which has no scope wake to be told on. A kernel scope ignores it.
   * Absent, the read names none, and the deployment keeps whatever it was last told.
   */
  broker?: { mode: 'off' | 'live'; environment?: string };
}

/**
 * Intent kinds that RECORD something that already happened, rather than ask the platform to
 * cause something (#2005). They land for a non-primary scope too, because refusing them does
 * not make a preview inert — it only makes what the preview did invisible:
 *
 * - `model-usage`: the model call already ran in the preview's own worker. Dropping the line
 *   would make a preview's model use free and unmetered, not absent.
 * - `sweep-runs`: the outcomes of a pass that already ran — telemetry, with no effect.
 */
const RECORD_KINDS: ReadonlySet<string> = new Set([MODEL_USAGE_KIND, SWEEP_RUNS_KIND]);

/** What a handler reports for one intent; `result` is persisted (COALESCE'd) for two-phase idempotency. */
export interface PlatformRequestOutcome {
  /**
   * `deferred` (#2102): the handler did not try this pass — the intent is waiting out a
   * provider's `Retry-After`, or a throttle another intent of the same pass met. Nothing is
   * settled, so no attempt is counted: an attempt is something the provider saw.
   */
  status: 'done' | 'failed' | 'pending' | 'deferred';
  /** On `deferred`: only this pass's own bound was in the way, so the report says `more`. */
  more?: true;
  result?: unknown;
  error?: string;
  /**
   * #2102: the event the settle writes into the scope, saying what became of the intent. Only
   * on a terminal outcome — the scope refuses one on `pending`.
   */
  event?: PlatformOutcomeEvent;
  /**
   * D-90: on a `pending` outcome, the event to write if the drain's attempt ceiling ends the intent on
   * this pass. The drain decides that, after the handler has answered.
   */
  gaveUpEvent?: PlatformOutcomeEvent;
  /** A successful delivery that must persist its follow record even on the last attempt. */
  acceptedProcess?: true;
  /**
   * WHO refused (#841) — journaled beside `error` so a reader never has to infer it from the
   * message. A handler that does not attribute leaves this undefined and the column stays
   * NULL, which reads as "nobody classified this" rather than a guess nobody made.
   */
  failure?: PlatformRequestFailure;
  /**
   * #2556: `error` came from beyond the drained scope's own deployment or tenant (another
   * vertical's deployment, a tenant the scope does not belong to), so it is not the scope's to
   * read. This is the sentence the settle journals in its place: what failed, and at which stage.
   * The drain adds the platform's reference, and `error` goes to staff's row under that reference.
   * The journaled attribution keeps its origin and code, not a permission key read from the text.
   */
  withheld?: string;
  /**
   * #3374: a `failed` outcome that is the intent's own expected end, not a fault: a consent request
   * nobody redeemed before it expired. Journaled like any failure, and files no ops-failure row.
   */
  expected?: true;
}

/** Executes one intent kind with platform authority. Registered per `kind` (mirrors connector sweepers). */
export type PlatformRequestHandler = (
  ctx: PlatformRequestContext,
  request: PlatformRequest,
) => Promise<PlatformRequestOutcome>;

export interface PlatformDrainReport {
  drained: number;
  done: number;
  failed: number;
  pending: number;
  /**
   * #1713: the scope's lifecycle held this drain — every listed intent is counted in `pending`,
   * none was dispatched or settled. Absent otherwise.
   */
  held?: true;
  /**
   * #1637: pending rows whose identity did not decode AND whose stored id is not an id — so
   * nothing can address them: the settle route parses the id as a ULID, and that stays strict.
   * Never executed and never settled; they stay pending (holding a backpressure slot) until an
   * operator repairs the row, and every pass counts them again. Not in `drained` or `pending`. Absent when
   * there were none.
   */
  unsettleable?: {
    /** Exact. */
    count: number;
    /** The stored ids, as text (`null` for SQL NULL), the first {@link UNSETTLEABLE_IDS} of them. */
    ids: (string | null)[];
  };
  /**
   * #3365: the drain stopped at its deadline or its last round with intents it had not reached,
   * or with new ones arriving, or a handler deferred one for want of time in this pass alone. A caller
   * that can come back (`PlatformDrainKickDO`) drains again soon. Absent otherwise.
   */
  more?: true;
  /**
   * A logout was settled, or not started for want of time. An issuer holds few in its journal and puts the
   * next ones there when it is read again, so a caller that listed once asks for another drain. Absent
   * when each one listed is waiting out an app that is down.
   */
  logoutsFollow?: true;
  /**
   * K-69 check mode (`PlatformDrainOptions.holdFrom`): pending intents requested at or after the
   * hold, left to their scope's own wake and counted in `pending`, not run. Absent when none were.
   */
  leftToScope?: number;
  /** Young live intents left for the broker, independent of the scope's wake. */
  leftToBroker?: number;
  /**
   * D-90 (§5), with `PlatformDrainOptions.brokerPeerHold`: young queued peer calls a drain with no hold of
   * its own left to the broker's peer receiver, which owns their delivery and their retries. Counted in
   * `pending` and `leftToBroker` as well, each call once whichever round first held it. Absent when none were.
   */
  peerLeftToBroker?: number;
  /**
   * D-90 (§5), with `brokerPeerHold.seed`: the young peer calls the scope's going-live pass ran rather than
   * left to the broker, so a return can follow one it started. Absent when none were.
   */
  peerSeeded?: string[];
  /**
   * G (#3473), with `PlatformDrainOptions.brokerOverdueBefore`: of `leftToBroker`, the intents older
   * than it, which the drain would have run before it was retired. Absent when none were.
   */
  brokerOverdue?: number;
  /**
   * #3461, with `PlatformDrainOptions.scopeWokeAt`: intents run because the scope's own wake had not
   * asked for a drain since they were requested (an older adapter that never wakes itself, or a
   * kick that was lost). Young or old, they are the pass's, as before check mode. Absent when none.
   */
  unwoken?: number;
  /**
   * #3540, with `PlatformDrainOptions.unwokenPast`: of `unwoken`, those requested before it, and when the
   * oldest was. Absent when none were.
   */
  unwokenPast?: { count: number; oldestAt: string };
  /**
   * #3461: intents older than the hold that the scope's own wake had been told of, and that were
   * still pending: the wake missed them, so the pass ran them. What check mode is watching for.
   */
  overdue?: number;
  /**
   * #3461: young intents the hold would have left to the scope, run instead because the scope
   * already holds {@link PLATFORM_REQUEST_HOLD_CEILING} pending or more. Absent when none were.
   */
  crowded?: number;
  /**
   * D-88 (`PlatformDrainOptions.backgroundPause`): intents of a kind the allowance pause holds, left
   * pending unsettled because the tenant's background work was paused when the drain reached them.
   * Counted in `pending` too. Absent when none were.
   */
  paused?: number;
  /** With `paused`: when the pause that held them lapses. */
  pausedUntil?: string;
  /**
   * With `PlatformDrainOptions.staleAfter`: each kind whose oldest request still pending after this
   * drain, among the rows it read, is older than that kind's threshold. Absent when none is, which is
   * every healthy drain. Says the kind, when the oldest was requested and how many of the kind wait,
   * never what any request carries. Nothing here was settled or dropped for being old.
   */
  stale?: StaleIntentKind[];
  /**
   * #3540, with `PlatformDrainOptions.reportOldest`: when the oldest intent this drain listed was requested, before it ran any. Read off the rows
   * listed anyway; a row whose content did not decode is left out, since its stored time is not trusted.
   * Absent when it listed none.
   */
  oldestListedAt?: string;
  /**
   * #3540, with `PlatformDrainOptions.reportOldest`: when the oldest intent still pending after this drain was requested, among the rows it listed
   * (pages are read oldest first, so a row on a page it did not read is newer). Absent when none of them is.
   */
  oldestPendingAt?: string;
}

/** One kind of {@link PlatformDrainReport.stale}. */
export interface StaleIntentKind {
  kind: string;
  /** When the oldest request of the kind still pending was requested. */
  oldestAt: string;
  /** How many requests of the kind the drain read and left pending; more may lie on pages it did not read. */
  waiting: number;
}

/**
 * D-88 (owner, 2026-12-21): the platform requests the allowance pause holds, which are the app's own
 * background work that costs money or reaches outside the platform: its mail (`send-email`), its
 * connector calls (`connector:<provider>`, a first-party, outside or vertical-defined provider's), and
 * its queued calls into another app (`peer-invoke`). Every other kind runs as it did: metering
 * (`model-usage`), the billing app's word on a card (`set-payment-standing`), a sign-out
 * (`deliver-logout`), the platform's own passes and reports (`provision-reconcile`, `sweep-runs`), and
 * the kinds D-88 says nothing about, which are the owner's to decide.
 */
export function allowancePauseHolds(kind: string): boolean {
  return kind === SEND_EMAIL_KIND || kind === PEER_INVOKE_KIND || kind.startsWith(CONNECTOR_DISPATCH_KIND_PREFIX);
}

/** What {@link drainScopePlatformRequests} asks about the tenant's allowance pause (D-88). */
export interface DrainBackgroundPause {
  /**
   * When the drained scope's tenant's pause lapses if its background work is paused, else null. Asked
   * before each intent of a kind {@link allowancePauseHolds} names; {@link drainAllowancePause} reads
   * the directory on the first ask only and keeps that answer for the whole drain. A read that fails
   * must answer null.
   */
  pausedUntil: () => Promise<string | null>;
}

/**
 * The allowance pause one drain of one scope reads (D-88), or undefined when there is nothing to read:
 * the control plane's `BILLING_ALLOWANCE_PAUSE` and `BILLING_SERVING_CEILING` switches are both off
 * (`on: false`), so neither a pause nor a hold can have been written (#4280); the host cannot say whose background work is paused; or the scope's app is one the pause
 * never reaches (`exempt`: the sign-in issuer, whose mail is how a person signs in to read, and the
 * billing app, through which a card lifts the pause).
 *
 * The tenant's OWN row is read once per drain, when the drain first reaches an intent of a kind the
 * pause holds, and that answer, paused or not, stands for the rest of the drain: one directory read per
 * drain, and none for a drain that meets no such intent. So a pause written after the drain asked holds
 * from the next drain on, and one lifted after it asked releases from the next drain on; neither runs an
 * intent twice. A read that fails, or a pause that has lapsed, answers not paused: the pause fails open,
 * as every reader of it does.
 */
export function drainAllowancePause(
  admin: Partial<Pick<ScopeHost['admin'], 'backgroundPauseOf' | 'backgroundHoldOf'>>,
  actor: PlatformActorId,
  tenantId: TenantId,
  vertical: string,
  opts: { on: boolean; now?: () => Date; exempt?: (vertical: string) => boolean },
): DrainBackgroundPause | undefined {
  // #4280: a team held at the serving ceiling waits too, in the same one read (`backgroundHoldOf`).
  const read = (admin.backgroundHoldOf ?? admin.backgroundPauseOf)?.bind(admin);
  if (!opts.on || !read || opts.exempt?.(vertical)) return undefined;
  const now = opts.now ?? (() => new Date());
  let answer: Promise<string | null> | undefined;
  return {
    pausedUntil: () =>
      (answer ??= read(actor, tenantId).then(
        (until) => {
          if (until === null || until <= now().toISOString()) return null;
          console.log(JSON.stringify({ event: 'background-pause.skipped', tenantId, pausedUntil: until, work: 'platform-requests' }));
          return until;
        },
        (err: unknown) => {
          console.warn(JSON.stringify({ event: 'background-pause.read-failed', tenantId, work: 'platform-requests', error: err instanceof Error ? err.message : String(err) }));
          return null;
        },
      )),
  };
}

/**
 * #3461: a hold never applies in a scope that already holds this many pending intents (half of
 * `MAX_PENDING_PLATFORM_REQUESTS`). `ctx.requestPlatform` refuses at the cap, so a hold that let a
 * scope fill up would turn a delivery that waits longer into an operation that fails. Counted over
 * every pending row the scope lists, routed connector deliveries included, which over-counts the
 * module room they do not share: the safe side, since it only drains more.
 */
export const PLATFORM_REQUEST_HOLD_CEILING = MAX_PENDING_PLATFORM_REQUESTS / 2;

/** How many stored ids an `unsettleable` report names; `count` stays exact. */
export const UNSETTLEABLE_IDS = 10;

/** #4183: the pages one drain round reads at most, whatever cursor the deployment hands back. */
export const PLATFORM_DRAIN_MAX_PAGES = 64;

/** Who refused an intent the drain would not run because its row did not decode. */
const UNDECODED_REFUSAL: PlatformRequestFailure = { origin: 'platform', code: 'validation_failed', permission: null };

/** The settled error for such an intent, naming the columns — never their stored content. */
const undecodedRefusal = (decodeError: string): string =>
  `not executed: the intent row could not be decoded (${decodeError})`;

/**
 * How many drain passes a pending intent may burn before the platform stops retrying and
 * settles it `failed` (#570). Every pass through the ceiling means a HANDLER judged the
 * failure transient — but an intent that has been "transient" this many times is
 * structurally stuck (a wrong dispatch target, a refusal upstream of the platform), and
 * before this ceiling its only trace was an `attempts` column nobody reads. At the
 * ~15-min sweep cadence 100 attempts ≈ a day — generous for any genuinely transient
 * fault, short enough that the proposer learns the truth while it still matters.
 */
export const MAX_PLATFORM_REQUEST_ATTEMPTS = 100;

export interface PlatformDrainOptions {
  /**
   * #3530 step 6: the intent kinds whose handler makes its effect through a scope's OWN connection and
   * no other, so a named environment given connections of its own may raise them. Every other kind a
   * scope that is not an install raises is settled inert, as before. Absent, none: a caller that does
   * not say keeps every such scope inert.
   */
  ownConnectionKind?: (kind: string) => boolean;
  /**
   * #3530 step 5: the intent kinds whose handler decides for itself, for any scope that is not an
   * install, whether it may run there, whatever that scope's connections: today the queued leg of a
   * peer call (`peer-invoke`), which a named environment's scope may make to the same environment of
   * the target app and to nothing else (`peerInvokeHandler`'s `placeEnvironmentCall`). Every other
   * kind such a scope raises is settled inert, as before. Absent, none.
   */
  environmentKind?: (kind: string) => boolean;
  /**
   * Land a durable ops-failure row (#559) when the drain gives up on an intent at the
   * attempt ceiling. Fire-and-forget at the call site: a recorder that throws must never
   * mask the settle it is recording. The drain adds the `actor` upstream.
   */
  recordFailure?: (entry: Omit<OpsFailureInput, 'actor'>) => void;
  /**
   * #2556: the failure ledger, read once by the reference the intent's previous settle journaled, to
   * confirm staff's row for the same withheld sentence stands (`WITHHELD_REFILE_MS`), so that
   * reference is journaled again and no second row is filed. Without it, every such pass files its
   * own row.
   */
  listFailures?: (filter: OpsFailureFilter) => Promise<OpsFailureEntry[]>;
  /** The clock `listFailures`' window is read against; injectable for a test. */
  now?: () => Date;
  /** Test override of {@link MAX_PLATFORM_REQUEST_ATTEMPTS}. */
  maxAttempts?: number;
  /**
   * #2431: intents an earlier drain of this scope already tried in the same sweep pass. Left
   * alone here, so a second drain runs only what was enqueued since — every run is one
   * attempt toward the ceiling, and a pass must not spend two on one intent.
   */
  skip?: ReadonlySet<string>;
  /** #2431: filled with the id of each intent this drain dispatches, for a later drain's `skip`. */
  attempted?: string[];
  /**
   * #3365: how many times the drain lists the scope's intents. After each round that settled
   * something, the scope routes the deliveries a full room left due (`routeDueDeliveries`), and the
   * next round runs what is new — never an intent this drain already tried. Default 1: one listing,
   * as the drain always was. Out of rounds with work still arriving, the report says `more`.
   */
  rounds?: number;
  /** #3365: epoch ms (on {@link now}'s clock) after which no further intent is started; `more` then. */
  deadline?: number;
  /**
   * #4183: the most pages one round reads (default {@link PLATFORM_DRAIN_MAX_PAGES}). The cursor comes
   * from the vertical's deployment, so the walk bounds itself: at the cap the drain stops with `more`.
   */
  maxPages?: number;
  /**
   * K-69 (no scheduled walk over tenants), step 4 check mode: an intent requested at or after this
   * instant is its scope's own wake's to drain (`scope-wake.ts` in adapter-cloudflare), so the pass
   * leaves it pending and counts it `leftToScope`. An older one is run as always: its wake did not
   * come. Unset: every pending intent is run.
   */
  holdFrom?: string;
  /** A non-broker drain leaves live intents at or after this instant for the broker. */
  brokerHoldFrom?: string;
  /**
   * D-90 (§5): the scope's queued peer calls are the broker's own to deliver (`DELIVERY_BROKER_PEER`), and
   * this drain holds nothing for the broker otherwise (the broker's kick, the drain object's return for
   * what one left pending). A `peer-invoke` intent requested at or after `from` is left to the broker's
   * peer receiver, which owns its delivery and its retries, and counted `peerLeftToBroker`. Except the
   * calls in `returned`: the live receiver's ask named them, which is the recorded way back (the peer
   * receiver handed the call back, or it was handed off before the scope was told `peer`). An older call
   * is run, as the hold every other drain keeps (`brokerHoldFrom`) runs it: the backstop. Yields at
   * {@link PLATFORM_REQUEST_HOLD_CEILING}, as that hold does. `seed`: the scope's own pass as it goes live,
   * whose calls no broker owes yet. It holds none, and reports the ones it ran (`peerSeeded`).
   */
  brokerPeerHold?: { from: string; returned?: ReadonlySet<string>; seed?: true };
  /**
   * G (#3473): with `brokerHoldFrom`, an intent left for the broker that was requested before this
   * instant is counted `brokerOverdue`: what a drain holding only young intents would have run.
   */
  brokerOverdueBefore?: string;
  /** Issuer mail needs an acknowledged live fence from the serving journal, even while configured. */
  issuerMailBroker?: boolean;
  /**
   * #3461: when this scope's own wake last asked the control plane to drain its intents (an ISO
   * instant), or null when it never has. With `holdFrom`, an intent is held only if it was
   * requested at or before that ask: the drain the wake asked for runs every pending intent, so the
   * wake has seen it and keeps asking while it stays. One that is newer, or in a scope whose wake
   * never asked (an adapter that does not wake itself), is run here and counted `unwoken`. Asked at
   * most once per drain, and only when the listing has an intent to classify. Absent, `holdFrom`
   * holds every young intent, as it did before. Whichever way, a scope at
   * {@link PLATFORM_REQUEST_HOLD_CEILING} is never held.
   */
  scopeWokeAt?: () => Promise<string | null>;
  /** #3540: count the `unwoken` intents requested before this ISO instant apart (`unwokenPast`). */
  unwokenPast?: string;
  /**
   * The handler for a kind `handlers` has no entry for (a vertical-defined provider's
   * `connector:<namespace>.<name>`). Asked only when the record has none; absent, or answering
   * nothing, the intent settles `failed` as an unknown kind, as before.
   */
  handlerFor?: (kind: string) => PlatformRequestHandler | undefined;
  /**
   * D-88 (owner, 2026-12-21): the scope's tenant's allowance pause ({@link drainAllowancePause}). While
   * it lasts, an intent of a kind {@link allowancePauseHolds} names is left pending, NOT settled: a
   * settle counts an attempt, and the ceiling would give up on an intent nobody tried. It is counted
   * `paused` and runs, once, on the first drain after the pause ends. Unset (the default), nothing is
   * held and nothing is asked: today's drain.
   */
  backgroundPause?: DrainBackgroundPause;
  /**
   * How long a request of a kind may wait, from when it was requested, before the report names its
   * kind in `stale`. Asked only for a kind with a request still pending after the drain. Unset, nothing
   * is judged and `stale` is never set.
   */
  staleAfter?: (kind: string) => number;
  /**
   * #3540: set `oldestListedAt` and `oldestPendingAt` on the report, read off the rows listed anyway. Unset,
   * neither is set and the report is what it was.
   */
  reportOldest?: boolean;
}

/**
 * The ops-failure row of an intent the drain gave up on or settled `failed` (#570, #618). #2554:
 * an intent's error is whatever its handler met, a provider's answer or another vertical's
 * deployment among them, so the scope's tenant's row says only what became of the intent, under
 * the platform's reference, and the error is staff's row under the same one (`withheldOpsFailure`).
 */
function intentFailure(
  ctx: PlatformRequestContext,
  kind: string,
  stage: 'attempt-ceiling' | 'terminal',
  outcome: PlatformRequestOutcome,
  raw: string,
  answered: (reference: string) => string,
  reference?: string,
): Omit<OpsFailureInput, 'actor'> {
  return withheldOpsFailure(
    {
      operation: `intent.${kind}`,
      stage,
      tenantId: ctx.tenantId,
      scopeId: ctx.scopeId,
      vertical: ctx.vertical,
      version: ctx.versionId ?? null,
      // The attribution the settle journals (#841) rides onto the fleet row too (#1233).
      origin: outcome.failure?.origin ?? null,
      code: outcome.failure?.code ?? null,
    },
    raw,
    answered,
    reference,
  );
}

/**
 * An intent's error as the failure record keeps it. A mail's stays on the request alone, which clears it after
 * `MAIL_PERSON_DAYS`; the record is kept far longer, so it says where to read it.
 */
const filedError = (kind: string, error: string | null | undefined): string =>
  kind === SEND_EMAIL_KIND || kind === CONNECT_LINK_SEND_KIND ? MAIL_FAILURE_WITHHELD : (error ?? 'unknown');

/** The stage of staff's row for a withheld failure on a pass that left the intent pending (#2556). */
const WITHHELD_TRANSIENT_STAGE = 'transient';

/**
 * How long staff's row for a withheld transient failure stands for the same intent (#2556). Every
 * pass of a stuck intent journals the same reference meanwhile, and files nothing: the staff digest
 * mails every row since its watermark, so a row per pass would repeat one stuck intent every quarter
 * hour. A condition that lasts is filed again after this, under a new reference.
 */
export const WITHHELD_REFILE_MS = 24 * 60 * 60_000;

/** The stage of staff's note that a withheld transient reference could not be looked up (#2556). */
const WITHHELD_LOOKUP_STAGE = 'transient-lookup';

/** How a journaled withheld sentence ends: the platform's reference staff's row is filed under. */
const JOURNALED_REFERENCE = /^(.*) \(reference ([0-9A-HJKMNP-TV-Z]{26})\)$/s;

/**
 * How staff's row for a withheld transient failure opens: the intent, and the sentence its scope was
 * told. A sentence may quote the payload (a peer call's operation, a tenant slug), so the opening is
 * stored after any upstream marker, which is read from the raw text alone, and neutralised as the
 * row stores it (`withUpstreamReference`), which is also the form the next pass compares.
 */
const withheldTransientOpening = (id: string, withheld: string): string =>
  neutralUpstreamMarkers(platformIntentFailureMessage(id, `pending (${withheld}): `));

/**
 * The reference a withheld failure on a pass that left the intent pending is journaled under
 * (#2556), keyed on the intent AND the sentence: a handler that gets one step further on a later
 * pass is a different failure, with its own row. The previous settle journaled `<sentence>
 * (reference R)` in the intent's `lastError`; when that sentence is this pass's, R is reused with
 * nothing filed, once one ledger read by R confirms staff's row for this intent and sentence stands
 * in the drained scope within `WITHHELD_REFILE_MS`. Otherwise a new reference is minted and staff's
 * row filed under it, with no tenant, in the drained scope, so a subject erasure of the intent
 * reaches it; the row opens with the sentence (`withheldTransientOpening`), which is what the next
 * pass matches, never the raw text, whose upstream handles vary per call. A ledger that cannot be
 * read files anew, since a second row is the safer error than a reference nothing resolves, and
 * leaves staff a note saying the earlier reference went unconfirmed.
 */
async function withheldTransientReference(
  ctx: PlatformRequestContext,
  kind: string,
  id: string,
  previousError: string | null,
  withheld: string,
  outcome: PlatformRequestOutcome,
  opts: PlatformDrainOptions | undefined,
): Promise<string> {
  const operation = `intent.${kind}`;
  const opening = withheldTransientOpening(id, withheld);
  const entry = {
    operation,
    scopeId: ctx.scopeId,
    vertical: ctx.vertical,
    version: ctx.versionId ?? null,
    origin: outcome.failure?.origin ?? null,
    code: outcome.failure?.code ?? null,
  };
  const journaled = JOURNALED_REFERENCE.exec(previousError ?? '');
  const previous = journaled?.[1] === withheld ? journaled[2]! : null;
  if (previous !== null && opts?.listFailures) {
    const since = new Date((opts.now?.() ?? new Date()).getTime() - WITHHELD_REFILE_MS).toISOString();
    try {
      const rows = await opts.listFailures({ scopeId: ctx.scopeId, operation, reference: previous, since, limit: 10 });
      const filed = rows.some(
        (r) => r.tenantId === null && r.stage === WITHHELD_TRANSIENT_STAGE && withoutUpstreamReference(r.message).startsWith(opening),
      );
      if (filed) return previous;
    } catch (e) {
      // Filed anew below; the note is staff's, and names only the reference and the ledger's own error.
      opts.recordFailure?.(
        withheldStaffFailure(
          { ...entry, stage: WITHHELD_LOOKUP_STAGE },
          platformIntentFailureMessage(
            id,
            `pending: reference ${previous} could not be confirmed in the failure ledger, so this pass files anew: ${e instanceof Error ? e.message : String(e)}`,
          ),
          ulid(),
        ),
      );
    }
  }
  const reference = ulid();
  opts?.recordFailure?.(
    withheldStaffFailure(
      { ...entry, stage: WITHHELD_TRANSIENT_STAGE },
      filedError(kind, outcome.error),
      reference,
      opening,
    ),
  );
  return reference;
}

/** What a withheld failure's settle journals: its origin and code, never a permission read from the text. */
function withheldAttribution(failure: PlatformRequestFailure | undefined): PlatformRequestFailure | null {
  return failure ? { ...failure, permission: null } : null;
}

/**
 * D-90 (§5): what the platform does with ONE intent, and what it would journal: the gates every
 * intent passes (an undecodable row, an inert copy, a missing handler, a paused team), the handler,
 * then the attempt ceiling and the withheld-error references. The drain runs it for each pending row
 * and settles the answer; the broker's own delivery of a queued peer call (`brokerPeerDelivery`)
 * runs the same step for its one intent and settles the answer in the scope itself. One step, so the
 * two paths journal the same outcome for the same answer.
 */
export type IntentStep =
  /** D-88: the team's background work is paused; nothing ran and nothing is settled. */
  | { step: 'paused'; pausedUntil: string }
  /** The handler did not try this pass; nothing is settled. */
  | { step: 'deferred'; kind: string; more?: true }
  /** What to settle, its outcome event included. */
  | { step: 'settle'; kind: string; settle: PlatformRequestSettle; acceptedProcess?: true };

/** Where the step runs, as the drain decided it for the scope. */
export interface IntentStepWhere {
  /** The scope is an install (`isPrimaryScope`). */
  primary: boolean;
  reach: ConnectionReach;
  /** #3186: the scope's intents before this one, not settled this pass. */
  unsettledBefore: readonly PlatformRequest[];
  /** #3695: the issuer mail the broker owns, after this id. */
  issuerMailAfter?: string | undefined;
}

export async function runIntentStep(
  ctx: PlatformDrainContext,
  request: PlatformRequestEntry,
  where: IntentStepWhere,
  handlers: Record<string, PlatformRequestHandler>,
  opts?: PlatformDrainOptions,
): Promise<IntentStep> {
  // A row whose identity did not decode has no kind to dispatch on; its id parses (above).
  const { id, kind, attempts } = isUndecodablePlatformRequest(request)
    ? { id: platformRequestId.parse(request.id), kind: 'undecodable', attempts: 0 }
    : request;
  const handler = handlers[kind] ?? opts?.handlerFor?.(kind);
  let outcome: PlatformRequestOutcome;
  let inert = false;
  let pausedUntil: string | null = null;
  if (isUndecodablePlatformRequest(request)) {
    // #1637: its identity did not decode, so it carries no content at all — refused as below.
    outcome = { status: 'failed', error: undecodedRefusal(request.decodeError), failure: UNDECODED_REFUSAL };
  } else if (request.decodeError !== undefined) {
    // #1588: the read is tolerant so one malformed row cannot hide the queue; the WORK stays
    // strict. A row that did not decode carries an empty stand-in wherever it failed — a
    // `null` payload, a `null` two-phase result a retry would re-mint without — and nothing
    // here may act on that with platform authority. Refused before any handler is looked at,
    // and terminal: nothing rewrites the stored columns, so the next pass would read the same.
    outcome = { status: 'failed', error: undecodedRefusal(request.decodeError), failure: UNDECODED_REFUSAL };
  } else if (
    !where.primary &&
    !RECORD_KINDS.has(kind) &&
    !(where.reach === 'own' && opts?.ownConnectionKind?.(kind) === true) &&
    opts?.environmentKind?.(kind) !== true
  ) {
    // #2005: an intent a non-primary scope raised for itself is settled, never executed —
    // `failed`, not left pending: nothing will ever run it. Before any handler is looked up,
    // so no kind's handler is the place that has to remember.
    inert = true;
    outcome = {
      status: 'failed',
      error: INERT_SCOPE_REASON,
      failure: { origin: 'platform', code: 'precondition_failed', permission: null },
    };
  } else if (!handler) {
    outcome = { status: 'failed', error: `no handler for platform-request kind '${kind}'` };
  } else if (opts?.backgroundPause && allowancePauseHolds(kind) && (pausedUntil = await opts.backgroundPause.pausedUntil()) !== null) {
    return { step: 'paused', pausedUntil };
  } else {
    try {
      // A broker kick shares the issuer's runner with ordinary drain. Older or unacknowledged
      // rows can be sent in that pass too, but are never credited to the broker.
      const ordinaryIssuerMail = opts?.issuerMailBroker && ctx.deliveryPath === 'broker-kick' && !issuerMailOwned(request, where.issuerMailAfter);
      outcome = await handler(
        { ...ctx, ...(ordinaryIssuerMail ? { deliveryPath: 'drain' as const } : {}), unsettledBefore: where.unsettledBefore },
        request,
      );
    } catch (e) {
      // A thrown handler is a transient failure — keep the intent drainable for the next pass.
      // Attributed anyway: a pending row is what an operator watching a stuck delivery reads,
      // and the ceiling below carries whatever the last pass decided into the give-up.
      outcome = {
        status: 'pending',
        error: e instanceof Error ? e.message : String(e),
        failure: attributeFailure(e),
      };
    }
  }
  if (outcome.status === 'deferred') return { step: 'deferred', kind, ...(outcome.more ? { more: true } : {}) };
  // Before the error is journaled or filed, so no copy of it names who a mail was to.
  if (outcome.error && !isUndecodablePlatformRequest(request)) {
    outcome = { ...outcome, error: withoutRecipient(kind, request.payload, outcome.error) };
  }
  // The attempt ceiling (#570): `attempts` counts SETTLED passes, so this pass is
  // attempts + 1. At the ceiling a still-pending outcome settles `failed` carrying its
  // last error — the truth the proposer's read actually surfaces — and the give-up
  // lands an ops-failure row (#559) so a six-day retry loop is an operator's headline,
  // not a spine-table archaeology find.
  const maxAttempts = opts?.maxAttempts ?? MAX_PLATFORM_REQUEST_ATTEMPTS;
  // #2556: a withheld error is journaled as its sentence under the platform's reference, the
  // reference staff's row is filed under (terminal and give-up: the pair below; a pass that
  // leaves the intent pending: `withheldTransientReference`).
  const withheld = outcome.withheld;
  let journaled = outcome.error ?? null;
  if (outcome.status === 'pending' && !outcome.acceptedProcess && attempts + 1 >= maxAttempts) {
    const gaveUp = `gave up after ${attempts + 1} drain attempts`;
    outcome = {
      status: 'failed',
      result: outcome.result,
      error: `${gaveUp} — last error: ${outcome.error ?? 'unknown'}`,
      // The give-up inherits the last pass's attribution rather than inventing one: what
      // refused a hundred times is what refused on the last attempt.
      failure: outcome.failure,
      ...(withheld === undefined ? {} : { withheld }),
      ...(outcome.gaveUpEvent ? { event: outcome.gaveUpEvent } : {}),
    };
    const reference = ulid();
    journaled = withheld === undefined ? outcome.error! : `${gaveUp} — last error: ${withheld} (reference ${reference})`;
    opts?.recordFailure?.(
      intentFailure(
        ctx,
        kind,
        'attempt-ceiling',
        outcome,
        platformIntentFailureMessage(id, filedError(kind, outcome.error)),
        (r) => platformIntentFailureMessage(id, `${gaveUp} (reference ${r})`),
        reference,
      ),
    );
  } else if (outcome.status === 'failed' && !inert && outcome.expected !== true) {
    const reference = ulid();
    if (withheld !== undefined) journaled = `${withheld} (reference ${reference})`;
    // An inert settle (#2005) is expected, not an operator's headline; the settle below
    // still journals its reason and attribution.
    //
    // #618: a TERMINAL settle is the ceiling's own argument arriving early — the intent is
    // over, nobody is coming back to it, and until now its only trace was a `last_error`
    // column in the vertical's own DO. An unknown kind, a refused payload, a provider's 4xx:
    // each is an operator's headline for the same reason a give-up is.
    opts?.recordFailure?.(
      intentFailure(
        ctx,
        kind,
        'terminal',
        outcome,
        platformIntentFailureMessage(id, `failed: ${filedError(kind, outcome.error)}`),
        (r) => platformIntentFailureMessage(id, `failed (reference ${r})`),
        reference,
      ),
    );
  } else if (outcome.status === 'pending' && withheld !== undefined) {
    const previousError = isUndecodablePlatformRequest(request) ? null : request.lastError;
    journaled = `${withheld} (reference ${await withheldTransientReference(ctx, kind, id, previousError, withheld, outcome, opts)})`;
  }
  // No special case for a refused row: every row that reaches here has an id the settle
  // route accepts (#1637 left the rest out above), so its settle is refused for the same
  // reasons any settle is — transiently — and propagates the same way, surfacing the outage.
  // Never `deferred` here (it returned above); said again because the ceiling's reassignments widen
  // what the compiler can see.
  const status = outcome.status === 'deferred' ? 'pending' : outcome.status;
  const acceptedProcess = outcome.status === 'pending' && outcome.acceptedProcess === true;
  const settle: PlatformRequestSettle = {
    status,
    result: outcome.result,
    lastError: journaled,
    failure: withheld === undefined ? (outcome.failure ?? null) : withheldAttribution(outcome.failure),
    ...(outcome.event ? { event: outcome.event } : {}),
  };
  return { step: 'settle', kind, settle, ...(acceptedProcess ? { acceptedProcess: true as const } : {}) };
}

/**
 * The refill is never a reason to fail a pass, but a refusal of it is not silent either: the client already
 * answers `null` for a deployment that predates the route (404, 501), so what reaches here is any other
 * failure, written once with the scope it was for.
 */
export function routeDueFailed(scope: { tenantId: string; scopeId: string }, err: unknown): null {
  console.warn(
    JSON.stringify({
      event: 'route-due.failed',
      tenantId: scope.tenantId,
      scopeId: scope.scopeId,
      ...(err instanceof ControlPlaneError ? { status: err.status } : {}),
      error: err instanceof Error ? err.message : String(err),
    }),
  );
  return null;
}

/**
 * Drain one scope's pending platform intents: list them from the vertical, dispatch each to the
 * handler for its `kind`, and settle the outcome back in the vertical. An unknown kind settles
 * `failed` (never silently dropped); a thrown handler settles `pending` (retried on the next drain);
 * a row that did not decode (`decodeError`, #1588) settles `failed` without reaching any handler.
 * So does a row whose identity did not decode (#1637) — when its stored id is still an id; when it
 * is not, nothing can settle it, and it is reported `unsettleable` instead.
 * The `VerticalClient` transport is narrowed so tests can pass a fake.
 */
export async function drainScopePlatformRequests(
  client: Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'> &
    Partial<Pick<VerticalClient, 'routeDueDeliveries' | 'listPlatformRequestPage'>>,
  ctx: PlatformDrainContext,
  handlers: Record<string, PlatformRequestHandler>,
  opts?: PlatformDrainOptions,
): Promise<PlatformDrainReport> {
  const rounds = Math.max(1, opts?.rounds ?? 1);
  const clock = () => (opts?.now?.() ?? new Date()).getTime();
  // #3365: every intent this drain has dispatched, across its rounds — each is tried at most once
  // per drain, so a failing one cannot be retried in a loop by the re-list.
  const tried = new Set<string>(opts?.skip ?? []);
  // D-90 (§5): a held peer call is counted once, in whichever round first lists it.
  const peerCounted = new Set<string>();
  const primary = isPrimaryScope(ctx.scope);
  // #3530 step 6: an install reaches every connection; any other scope its own alone when the
  // directory says it is an environment given connections of its own, else none.
  const reach: ConnectionReach = primary ? 'all' : ctx.reach === 'own' ? 'own' : 'none';
  let handlerCtx: PlatformDrainContext = { ...ctx, connections: reach };
  let report: PlatformDrainReport | undefined;
  // #3461: the scope's own wake's last ask, read once per drain and only when an intent needs it.
  let woke: Promise<string | null> | undefined;
  const scopeWokeAt = opts?.scopeWokeAt;
  const wokeAt = scopeWokeAt ? () => (woke ??= scopeWokeAt().catch(() => null)) : undefined;
  let issuerMailAfter: string | undefined;
  // #3186: every decoded intent this drain has listed, in the order the scope requested them (a
  // re-list keeps a row where it was first seen; a row first seen later is newer), and those it
  // settled terminally. What lies between them is a handler's `unsettledBefore`.
  const listedInOrder = new Map<string, PlatformRequest>();
  const settledHere = new Set<string>();
  const unsettledBefore = (id: string): PlatformRequest[] => {
    const before: PlatformRequest[] = [];
    for (const [seen, entry] of listedInOrder) {
      if (seen === id) break;
      if (!settledHere.has(seen)) before.push(entry);
    }
    return before;
  };
  // What is still pending after the drain, per kind, past the kind's threshold. Read off the rows already
  // listed, so it costs no call; a row whose content did not decode is left out, since its stored time is
  // not trusted and the drain refuses it anyway.
  // #3540: the oldest listed and the oldest still pending, read off the same rows, for the due index.
  const withOldest = (out: PlatformDrainReport): PlatformDrainReport => {
    if (opts?.reportOldest !== true) return out;
    let listed: string | undefined;
    let pending: string | undefined;
    for (const [id, e] of listedInOrder) {
      if (e.decodeError !== undefined) continue;
      if (listed === undefined || e.requestedAt < listed) listed = e.requestedAt;
      if (!settledHere.has(id) && (pending === undefined || e.requestedAt < pending)) pending = e.requestedAt;
    }
    if (listed !== undefined) out.oldestListedAt = listed;
    if (pending !== undefined) out.oldestPendingAt = pending;
    return out;
  };
  const withStale = (out: PlatformDrainReport): PlatformDrainReport => {
    withOldest(out);
    const staleAfter = opts?.staleAfter;
    if (!staleAfter) return out;
    const byKind = new Map<string, StaleIntentKind>();
    for (const [id, e] of listedInOrder) {
      if (settledHere.has(id) || e.decodeError !== undefined) continue;
      const seen = byKind.get(e.kind);
      if (seen) {
        seen.waiting++;
        if (e.requestedAt < seen.oldestAt) seen.oldestAt = e.requestedAt;
      } else byKind.set(e.kind, { kind: e.kind, oldestAt: e.requestedAt, waiting: 1 });
    }
    const now = clock();
    const stale = [...byKind.values()].filter((k) => now - Date.parse(k.oldestAt) > staleAfter(k.kind));
    if (stale.length > 0) out.stale = stale;
    return out;
  };
  // The work for one intent: dispatch it, and settle what its handler decided.
  const drainOne = async (request: PlatformRequestEntry, report: PlatformDrainReport): Promise<void> => {
    const id = isUndecodablePlatformRequest(request) ? platformRequestId.parse(request.id) : request.id;
    opts?.attempted?.push(id);
    const step = await runIntentStep(handlerCtx, request, { primary, reach, unsettledBefore: unsettledBefore(id), issuerMailAfter }, handlers, opts);
    if (step.step === 'paused') {
      // D-88: the team's background work is paused at its allowance. Left as it is, unclaimed and
      // unsettled, so no attempt is spent and nothing is sent; the first drain after the pause runs it.
      report.pending++;
      report.paused = (report.paused ?? 0) + 1;
      report.pausedUntil = step.pausedUntil;
      return;
    }
    if (step.step === 'deferred') {
      report.pending++;
      if (step.more) {
        report.more = true;
        if (step.kind === DELIVER_LOGOUT_KIND) report.logoutsFollow = true;
      }
      return;
    }
    const { settle, kind } = step;
    const status = settle.status;
    const { event, ...plain } = settle;
    await client.settlePlatformRequest(ctx.tenantId, ctx.scopeId, id, event ? settle : plain).catch((e: unknown) => {
      // A deployment built before this event type refuses the whole settle (400). Settled without it, the
      // outcome is still on the row; left as it is, the work would run again on every pass.
      if (!event || (e as { status?: unknown } | null)?.status !== 400) throw e;
      return client.settlePlatformRequest(ctx.tenantId, ctx.scopeId, id, plain);
    });
    if (status !== 'pending') {
      settledHere.add(id);
      if (kind === DELIVER_LOGOUT_KIND) report.logoutsFollow = true;
    }
    report[status]++;
  };
  // #4183: the pending read, one bounded page at a time, so no call carries more than a page. A
  // client without pages (a fake) and the issuer's mail read (its own journal, which bounds itself and
  // is told the mode on this read) are read whole, as one page.
  const readPage = async (after: string | null): Promise<PlatformRequestPage> => {
    if (opts?.issuerMailBroker) {
      const requests = await client.listPlatformRequests(ctx.tenantId, ctx.scopeId, ctx.broker, (a) => { issuerMailAfter = a; });
      return { requests, next: null, pending: requests.length };
    }
    if (client.listPlatformRequestPage) {
      return client.listPlatformRequestPage(ctx.tenantId, ctx.scopeId, after, ...(ctx.broker ? [ctx.broker] : []));
    }
    const requests = await client.listPlatformRequests(ctx.tenantId, ctx.scopeId, ...(ctx.broker ? [ctx.broker] : []));
    return { requests, next: null, pending: requests.length };
  };
  for (let round = 0; round < rounds; round++) {
    issuerMailAfter = undefined;
    const settledBefore = report ? report.done + report.failed : 0;
    let ran = false;
    // #1637: the round's unsettleable rows, over every page it read.
    let unsettleableCount = 0;
    const unsettleableIds: (string | null)[] = [];
    let after: string | null = null;
    let pagesRead = 0;
    do {
      // #4183: a deadline stops before a later page is read, as it does before an intent; so does the
      // page cap, since the cursor is the deployment's and nothing else bounds the walk.
      if (after !== null && report !== undefined
        && ((opts?.deadline !== undefined && clock() >= opts.deadline) || pagesRead >= (opts?.maxPages ?? PLATFORM_DRAIN_MAX_PAGES))) {
        report.more = true;
        return withStale(report);
      }
      const page = await readPage(after);
      pagesRead++;
      const listed = page.requests;
      for (const e of listed) if (!isUndecodablePlatformRequest(e) && !listedInOrder.has(e.id)) listedInOrder.set(e.id, e);
      // #1637: a row whose identity did not decode can be refused only if its stored id is still an
      // id — the settle route parses it as a ULID. Decided on the id ITSELF, never on a settle's
      // caught error, which would also swallow a transient outage. The rest are reported, not run.
      const unsettleable = listed.filter((e) => isUndecodablePlatformRequest(e) && !platformRequestId.safeParse(e.id).success);
      const untried = listed.filter((e) => !unsettleable.includes(e) && !(e.id !== null && tried.has(e.id)));
      unsettleableCount += unsettleable.length;
      for (const e of unsettleable) if (unsettleableIds.length < UNSETTLEABLE_IDS) unsettleableIds.push(e.id);
      const reported = unsettleableCount ? { unsettleable: { count: unsettleableCount, ids: [...unsettleableIds] } } : {};
      if (report === undefined) {
        // #1713: a held scope's intents wait. Not settled `pending` either, since a settle counts an
        // attempt and the ceiling would give up on an intent nobody tried. Rows on later pages are
        // counted from the page's total rather than read. K-73: a lifecycle read on demand is read here,
        // only for a page with something on it; with nothing listed or pending there is nothing to hold.
        const empty = listed.length === 0 && page.pending === 0;
        if (ctx.lifecycleOf && !empty) handlerCtx = { ...handlerCtx, lifecycle: await ctx.lifecycleOf() };
        if (!(ctx.lifecycleOf && empty) && lifecycleRefusal(handlerCtx.lifecycle) !== null) {
          return withOldest({
            drained: 0, done: 0, failed: 0, pending: untried.length + Math.max(0, page.pending - listed.length), held: true, ...reported,
          });
        }
        report = { drained: 0, done: 0, failed: 0, pending: 0, ...reported };
      } else {
        // The newest listing's count: an unsettleable row stays until an operator repairs it.
        delete report.unsettleable;
        Object.assign(report, reported);
      }
      // K-69: what the scope's own wake will drain. A row that did not decode is never held: it is
      // refused below, and its `requestedAt` cannot be trusted to say how old it is. Every round
      // holds; only the first round is counted, since a later one lists the same rows again.
      const brokerHold = opts?.issuerMailBroker && issuerMailAfter === undefined ? undefined : opts?.brokerHoldFrom;
      const hold = opts?.holdFrom !== undefined || brokerHold !== undefined
        ? await holdOf(page.pending, untried, opts?.holdFrom, brokerHold, wokeAt, issuerMailAfter, opts?.brokerOverdueBefore, opts?.unwokenPast)
        : null;
      const heldDue = hold ? untried.filter((e) => !hold.held.has(e)) : untried;
      // D-90 (§5): a young queued peer call the broker owns is its peer receiver's, retries included.
      const peerHold = opts?.brokerPeerHold;
      const owned = peerHold && page.pending < PLATFORM_REQUEST_HOLD_CEILING
        ? new Set(heldDue.filter((e) => brokerOwnsPeerCall(e, peerHold)))
        : null;
      const peerHeld = peerHold?.seed ? null : owned;
      if (peerHold?.seed && owned?.size) {
        report.peerSeeded = [...new Set([...(report.peerSeeded ?? []), ...[...owned].map((e) => e.id!)])];
      }
      const due = peerHeld?.size ? heldDue.filter((e) => !peerHeld.has(e)) : heldDue;
      const newlyHeld = peerHeld ? [...peerHeld].filter((e) => !peerCounted.has(e.id!)) : [];
      if (newlyHeld.length > 0) {
        for (const e of newlyHeld) peerCounted.add(e.id!);
        report.pending += newlyHeld.length;
        report.leftToBroker = (report.leftToBroker ?? 0) + newlyHeld.length;
        report.peerLeftToBroker = (report.peerLeftToBroker ?? 0) + newlyHeld.length;
      }
      // A logout calls an app, which can be slow or dead; mail and everything else listed goes first.
      const pending = [...due.filter((e) => e.kind !== DELIVER_LOGOUT_KIND), ...due.filter((e) => e.kind === DELIVER_LOGOUT_KIND)];
      if (round === 0 && hold) {
        report.pending += hold.held.size;
        if (hold.leftToScope > 0) report.leftToScope = (report.leftToScope ?? 0) + hold.leftToScope;
        if (hold.leftToBroker > 0) report.leftToBroker = (report.leftToBroker ?? 0) + hold.leftToBroker;
        if (hold.brokerOverdue > 0) report.brokerOverdue = (report.brokerOverdue ?? 0) + hold.brokerOverdue;
        if (hold.unwoken) report.unwoken = (report.unwoken ?? 0) + hold.unwoken;
        if (hold.unwokenPast.length > 0) {
          const oldestAt = hold.unwokenPast.reduce((a, b) => (b < a ? b : a));
          const before = report.unwokenPast;
          report.unwokenPast = { count: (before?.count ?? 0) + hold.unwokenPast.length, oldestAt: before && before.oldestAt < oldestAt ? before.oldestAt : oldestAt };
        }
        if (hold.overdue) report.overdue = (report.overdue ?? 0) + hold.overdue;
        if (hold.crowded) report.crowded = (report.crowded ?? 0) + hold.crowded;
      }
      for (const request of pending) {
        // #3365: a deadline stops between intents, never inside one; what is left is `more`.
        if (opts?.deadline !== undefined && clock() >= opts.deadline) {
          report.more = true;
          // They are last, so any that were listed are among what is left.
          if (pending.at(-1)!.kind === DELIVER_LOGOUT_KIND) report.logoutsFollow = true;
          return withStale(report);
        }
        if (request.id !== null) tried.add(request.id);
        report.drained++;
        ran = true;
        await drainOne(request, report);
      }
      // #4183: a page that does not advance (its cursor is the one it was read after, or it is empty
      // with a cursor) ends the walk: a deployment answering the same page again would loop forever.
      after = page.next !== null && page.next !== after && listed.length > 0 ? page.next : null;
    } while (after !== null);
    if (!ran) break;
    if (round === rounds - 1) {
      // Out of rounds with work still arriving: what the re-list would find is the next drain's.
      if (rounds > 1) report!.more = true;
      break;
    }
    // #3365: the refill. Settles made room in the scope's journal; the deliveries a full room left
    // due are routed into it now, and the next round's listing finds them. Only when room was made,
    // and never a reason to fail the drain: a deployment that predates it answers null, and the
    // next pass routes them.
    if (report!.done + report!.failed > settledBefore && client.routeDueDeliveries) {
      await client.routeDueDeliveries(ctx.tenantId, ctx.scopeId).catch((err: unknown) => routeDueFailed(ctx, err));
    }
  }
  return withStale(report!);
}

/**
 * Leave young intents to the broker while live and apply K-69's check to the rest. The scope's
 * wake receipt tells the sweep what the scope can handle. The broker owns its hold even if that
 * receipt is missing. Both holds yield when the queue is near the cap.
 */
async function holdOf(
  /** #4183: every row the scope holds pending, on every page, whatever this drain has tried or will. */
  pendingCount: number,
  untried: readonly PlatformRequestEntry[],
  holdFrom: string | undefined,
  brokerHoldFrom: string | undefined,
  scopeWokeAt: PlatformDrainOptions['scopeWokeAt'],
  issuerMailAfter?: string,
  brokerOverdueBefore?: string,
  unwokenPast?: string,
) {
  const decoded = untried.filter((e): e is PlatformRequest => !isUndecodablePlatformRequest(e) && e.decodeError === undefined);
  const out = { held: new Set<PlatformRequestEntry>(), leftToScope: 0, leftToBroker: 0, brokerOverdue: 0, unwoken: 0, unwokenPast: [] as string[], overdue: 0, crowded: 0 };
  if (decoded.length === 0) return out;
  // A reader that fails counts as "never asked" for K-69 only.
  const heldByBroker = (e: PlatformRequest) =>
    brokerHoldFrom !== undefined && e.requestedAt >= brokerHoldFrom &&
    (issuerMailAfter === undefined || issuerMailOwned(e, issuerMailAfter));
  const needsScopeWake = holdFrom !== undefined && decoded.some((e) => !heldByBroker(e));
  const wokeAt = scopeWokeAt && needsScopeWake ? await scopeWokeAt().catch(() => null) : undefined;
  // Every pending row counts toward the cap, whatever this drain has tried or will.
  const crowded = pendingCount >= PLATFORM_REQUEST_HOLD_CEILING;
  for (const e of decoded) {
    if (heldByBroker(e)) {
      if (crowded) out.crowded++;
      else {
        out.held.add(e);
        out.leftToBroker++;
        if (brokerOverdueBefore !== undefined && e.requestedAt < brokerOverdueBefore) out.brokerOverdue++;
      }
    } else if (holdFrom !== undefined) {
      if (wokeAt !== undefined && (wokeAt === null || e.requestedAt > wokeAt)) {
        out.unwoken++;
        if (unwokenPast !== undefined && e.requestedAt < unwokenPast) out.unwokenPast.push(e.requestedAt);
      }
      else if (e.requestedAt < holdFrom) out.overdue++;
      else if (crowded) out.crowded++;
      else {
        out.held.add(e);
        out.leftToScope++;
      }
    }
  }
  // Without a reader nothing says the scope wakes itself, so an old intent is just old.
  if (wokeAt === undefined) out.overdue = 0;
  return out;
}

/** D-90 (§5): a decoded, young `peer-invoke` intent the live receiver did not name: the broker's peer receiver's. */
function brokerOwnsPeerCall(e: PlatformRequestEntry, hold: { from: string; returned?: ReadonlySet<string> }): boolean {
  if (isUndecodablePlatformRequest(e) || e.decodeError !== undefined || e.kind !== PEER_INVOKE_KIND) return false;
  return e.requestedAt >= hold.from && !hold.returned?.has(e.id);
}

function issuerMailOwned(intent: PlatformRequest, after: string | undefined): boolean {
  return after !== undefined && intent.kind === SEND_EMAIL_KIND && intent.id > after;
}

/** Why a scope is not set up where its app is served: an earlier move took its data there. No retry changes that; staff do. */
const needsItsData = (scopeId: ScopeId): string =>
  `an earlier move of scope ${scopeId} took its data to the script its app is served from, or from there, so it is not set up there without it. ` +
  'Nothing was changed. Ask platform staff to move it there with its data, and then ask again';

/**
 * Align a still-provisioning scope with its vertical's serving script (#570). A scope
 * born without `servingRef` while its vertical serves in place (#286) — a directory
 * predating the insert-time inherit, or early passes that named a not-yet-matching slug —
 * makes provisioning dispatch to the pinned VERSION's script, while the tenant-store
 * binding patch targets the SERVING script (tenant-stores.ts): two halves of the same
 * handler aimed at two different scripts, so a store-backed vertical refuses every retry
 * and the intent can never converge. Stamping the serving pointer before resolving the
 * client makes provisioning, the binding patch, and the router agree on one script.
 *
 * Deliberately bounded to `status === 'provisioning'`: such a scope has never activated,
 * so its DO holds only re-derivable provisioning state (role/entitlement projections) and
 * there is no data to hop — unlike `adopt-serving`, which exists for scopes with data. One that a move was to take there
 * with its data has some: it stays as it is, and its setting up ends with what this answers then, `needsItsData`.
 *
 * The script only: the version it serves is recorded with the activation (`activateSeated`), once the app is seated.
 *
 * `ask`: whether an earlier major's script may have its rows, asked before the script is recorded; it throws the refusal.
 * `ranIn`, where the caller names it, is the script its app is about to be seated in: no other is recorded.
 *
 * A failed read of the pointer is thrown: the scope would come up in its version's script instead. The
 * request stays pending, and the next pass asks again.
 */
export async function adoptServingForProvisioning<S extends Scope | undefined>(
  host: Pick<ScopeHost, 'admin'>,
  actor: PlatformActorId,
  scope: S,
  { ask, ranIn }: { ask?: AskEarlierMajors | null; ranIn?: { ref: string | undefined } } = {},
): Promise<S | string> {
  if (!scope?.vertical || scope.servingRef || scope.status !== 'provisioning') return scope;
  const serving = await servingIfAny(host.admin, actor, scope.vertical);
  if (!serving) {
    // Named without the team's prefix (#417), it is seated in the same script all the same, and that is not recorded here.
    const slug = ask ? await registeredSlugOf(appNamesIn(host.admin), actor, scope.tenantId, scope.vertical) : scope.vertical;
    const registered = slug === scope.vertical ? null : await servingIfAny(host.admin, actor, slug);
    if (registered) await ask?.(scope, slug, registered, registered.ref);
    return scope;
  }
  const toServing = !ranIn || ranIn.ref === serving.ref;
  if (toServing && (await routeOfScope({ admin: host.admin, actor }, scope)) !== serving.ref && (await hasBeenOn(host.admin, actor, scope, serving.ref))) return needsItsData(scope.id);
  await ask?.(scope, scope.vertical, serving, serving.ref);
  if (!toServing) return scope;
  await host.admin.setScopeServingRef(actor, scope.tenantId, scope.id, serving.ref);
  return { ...scope, servingRef: serving.ref };
}

/** A refused placing of a child, as what asks for another pass: the request keeps the scope it made. */
function placedAgain(cause: unknown): never {
  const { status } = mapError(cause);
  throw new ControlPlaneError(status < 500 ? status : 503, cause instanceof Error ? cause.message : String(cause), undefined, { cause });
}

/**
 * K-64: a still-provisioning child onto its parent's script, and with its activation onto its version, so the two are one
 * deployment from the child's first request: host code reaches a child only in its own deployment,
 * and a child elsewhere reads as unknown. A parent served per version (`servingRef` null, a preview
 * on its version's script) leaves its child served per version too, on the same version. That version is
 * recorded here, before the child is seated: it is all that names the script the child is seated in. Bounded to
 * `provisioning` for `adoptServingForProvisioning`'s reason: there is no data yet, so nothing moves.
 * A child in use on another script than its parent is thrown as a refusal a later pass may find gone, so its
 * request stays pending and says why: the parent was moved after the child was made.
 */
async function placeBesideParent(
  host: ScopeHost,
  actor: PlatformActorId,
  scope: Scope | undefined,
  parent: Scope,
): Promise<Scope | undefined | string> {
  if (!scope) return scope;
  const ref = parent.servingRef ?? null;
  const [from, to] = await Promise.all([scope, parent].map((s) => routeOfScope({ admin: host.admin, actor }, s)));
  if (scope.status !== 'provisioning') {
    if (to && from !== to) {
      throw new ControlPlaneError(409, `scope ${scope.id} was made for this request and runs on another script than its parent ${parent.id}. The request is done once both run on one script`);
    }
    return scope;
  }
  if (to && from !== to && (await hasBeenOn(host.admin, actor, scope, to))) return needsItsData(scope.id);
  // Each write names both as they were read: a parent moved since, or a child another pass placed, refuses it, and the
  // request stays pending for the next pass to read them again.
  const named = { own: pairOfScope(scope), parent: pairOfScope(parent) };
  if ((scope.servingRef ?? null) !== ref) await host.admin.setScopeServingRef(actor, scope.tenantId, scope.id, ref, { family: named }).catch(placedAgain);
  const version = ref === null ? parent.verticalVersionId : null;
  if (version && scope.verticalVersionId !== version) {
    await host.admin.bindScopeVersion(actor, scope.tenantId, scope.id, version, { family: { ...named, own: { ...named.own, servingRef: ref } } }).catch(placedAgain);
  }
  return { ...scope, servingRef: ref, verticalVersionId: version ?? scope.verticalVersionId };
}

export interface ProvisionSiblingDeps {
  host: ScopeHost;
  actor: PlatformActorId;
  /** Resolve the `VerticalClient` that serves a scope (its serving script / bound version). */
  resolveVerticalForScope: (scope: ClientScope & {
    vertical: string | null;
    verticalVersionId: string | null;
    servingRef?: string | null;
  }) => Promise<VerticalClient | undefined>;
  /**
   * Attach per-tenant store D1 bindings on the dispatch script (#301) — threaded through
   * to `collectTenantStoreHandles` so a sibling provision heals a missing attach exactly
   * as a first install would. A sibling shares its tenant's stores (they are per TENANT,
   * not per scope), so this usually resolves existing handles and no-ops the patch.
   */
  patchScriptBindings?: PatchScriptBindingsFn;
  /** The held scope copies, read so that a scope id is used once. */
  scopeBackups?: Pick<ScopeBackupStore, 'holds'>;
  /** Whether an earlier major's script may have the rows of a scope with no script on record (`earlierMajorsQuestion`). Null asks nothing, and a caller says so. */
  askEarlierMajors: AskEarlierMajors | null;
}

/** A child runs in its parent's script, so no other is asked for its rows. */
export type ProvisionChildDeps = Omit<ProvisionSiblingDeps, 'askEarlierMajors'>;

export interface ProvisionSiblingInput {
  tenantId: TenantId;
  parentScopeId: ScopeId;
  scopeId: ScopeId;
  slug: string;
  name: string;
  owner: string;
  /** Who asked: a route's credential, or a platform pass. Decides what a scope already in use gets. */
  asker: ProvisionAsker;
}

export type ProvisionSiblingResult =
  /** `note`: set when the scope was left as it was, and says why. */
  | { ok: true; scopeId: ScopeId; note?: string }
  | {
      ok: false;
      status: number;
      error: string;
      /** A refusal made before anything was written (#2995: the host's own, of a parent link). Settles the intent `failed`. */
      refusal?: PlatformRequestFailure;
      /** The problem `reason` of a refusal that names its own. */
      reason?: typeof SCOPE_ID_USED_REASON;
    };

/** How a create under a used scope id is classified: settled, since no retry changes it. */
const SCOPE_ID_USED_FAILURE = { origin: 'platform', code: 'conflict', permission: null } as const;

/** #2995: a child's input: the sibling's, plus the type the parent's type declares as a child. */
export interface ProvisionChildInput extends ProvisionSiblingInput {
  scopeType: string;
}

/**
 * Provision a SIBLING scope of `parentScopeId` — the single home for the sequence M1's
 * `POST /tenants/:tenantId/scopes` route runs and the drain's `provision-sibling` handler runs.
 * Inherit the parent's vertical + jurisdiction (directory row FIRST, K-31 two-phase), materialize
 * the instance in the vertical's deployment, activate. `provisionInstance` throws
 * `ControlPlaneError` on a vertical-side refusal (the caller decides retry vs surface); a
 * missing parent or unbound deployment returns `{ ok: false }`.
 */
export async function provisionSiblingScope(
  deps: ProvisionSiblingDeps,
  input: ProvisionSiblingInput,
): Promise<ProvisionSiblingResult> {
  return provisionScopeBeside(deps, input);
}

/**
 * Provision a CHILD of `parentScopeId` (#2995, K-64): the sibling's sequence, with the parent link
 * and the child's type handed to the host, which refuses a link the parent's type does not declare,
 * a parent of another tenant, a parent not active, a copy and a child of a child before it writes
 * anything. That refusal is returned as `refusal`, so the drain settles it at once. The vertical's
 * provision callback carries the parent and the child's type.
 */
export async function provisionChildScope(deps: ProvisionChildDeps, input: ProvisionChildInput): Promise<ProvisionSiblingResult> {
  return provisionScopeBeside({ ...deps, askEarlierMajors: null }, input, { scopeType: input.scopeType });
}

async function provisionScopeBeside(
  deps: ProvisionSiblingDeps,
  input: ProvisionSiblingInput,
  child?: { scopeType: string },
): Promise<ProvisionSiblingResult> {
  const { host, actor } = deps;
  const admin = host.admin;
  const parent = await admin.getScopeRecord(actor, input.tenantId, input.parentScopeId);
  if (!parent || !parent.vertical) {
    return { ok: false, status: 404, error: `unknown scope for tenant: (${input.tenantId}, ${input.parentScopeId})` };
  }
  // #2995: a child's siblings are its parent's to provision, through provision-child. A sibling of a
  // child would be a scope of a child type with no link: reached as no child is, and outliving the parent.
  if (!child && parent.parentScopeId) {
    return {
      ok: false,
      status: 409,
      error: childSiblingRefusal(input.parentScopeId, parent.parentScopeId),
    };
  }
  // #2993 part 3: a sibling is a scope of its parent's type. Named only when that is not 'home', so
  // a sibling of an untyped scope is provisioned exactly as before. #2995: a child is of its own type.
  const siblingType = child ? { scopeType: child.scopeType } : parent.scopeType === undefined ? {} : { scopeType: parent.scopeType };
  const named = {
    tenantId: input.tenantId,
    scopeId: input.scopeId,
    slug: input.slug,
    vertical: parent.vertical,
    ...siblingType,
    ...(child ? { parentScopeId: input.parentScopeId } : {}),
  };
  // A scope is never made beside or under itself.
  if (input.scopeId === input.parentScopeId || (await scopeIdUsedBefore(admin, deps.scopeBackups, actor, named))) {
    return {
      ok: false,
      status: 409,
      error: scopeIdUsedRefusal(input.scopeId),
      refusal: SCOPE_ID_USED_FAILURE,
      reason: SCOPE_ID_USED_REASON,
    };
  }
  // A request run again may find that the scope it made was suspended or archived since: it is not set up again. Only a
  // scope that was active is ever suspended, so there the request had done all it asks.
  const standing = input.asker.kind === 'pass' ? (await admin.getScopeRecord(actor, input.tenantId, input.scopeId))?.status : undefined;
  if (standing === 'archived' || standing === 'reaped') {
    return { ok: false, status: 409, error: `scope ${input.scopeId} was made for this request and is archived`, refusal: SCOPE_ID_USED_FAILURE };
  }
  if (standing === 'suspended') return { ok: true, scopeId: input.scopeId, note: 'the scope was made before and is suspended, so it was not provisioned again' };
  try {
    await host.provisionScope(actor, {
      tenantId: input.tenantId,
      scopeId: input.scopeId,
      slug: input.slug,
      name: input.name,
      vertical: parent.vertical,
      verticalSource: 'copy',
      jurisdiction: parent.jurisdiction ?? undefined,
      ...siblingType,
      // #2993 (K-64): a sibling, which the host refuses beside the home scope of an app that declares
      // scope types (a new scope there is a child, through provision-child).
      ...(child ? { parentScopeId: input.parentScopeId } : { sibling: true }),
    } as Parameters<ScopeHost['provisionScope']>[1]);
  } catch (e) {
    // The host judges a link before it writes, so its refusal is the request's answer: terminal, once
    // the directory confirms nothing was written. #2993: so is its refusal of a sibling beside a typed
    // app's home scope, which no retry changes (`conflict`, nothing written). Any other throw, a throw
    // after the row exists, and any other throw for a sibling, are classified as they always were.
    const code = errorCodeOf(e);
    const refused = child
      ? code === 'validation_failed' || code === 'not_found' || code === 'conflict' || code === 'unavailable'
      : code === 'conflict' && (e as { extensions?: { reason?: unknown } }).extensions?.reason === SIBLING_OF_HOME_REASON;
    if (refused && !(await admin.getScopeRecord(actor, input.tenantId, input.scopeId))) {
      // A sibling's refusal is a fact about the directory (the app's home scope), answered as the 409 it is.
      return { ok: false, status: child ? 422 : 409, error: e instanceof Error ? e.message : String(e), refusal: attributeFailure(e) };
    }
    throw e;
  }
  const born = await admin.getScopeRecord(actor, input.tenantId, input.scopeId);
  // K-64: read after the child's row is there, which keeps the parent from moving, and on every pass anew. This one
  // reading serves the child's placing, its seat and its activation.
  const beside = child ? await admin.getScopeRecord(actor, input.tenantId, input.parentScopeId) : undefined;
  if (child && !beside) throw new ControlPlaneError(503, `the parent ${input.parentScopeId} of scope ${input.scopeId} could not be read. The request is run again`);
  const created = beside
    ? await placeBesideParent(host, actor, born, beside)
    : await adoptServingForProvisioning(host, actor, born, { ask: deps.askEarlierMajors });
  if (typeof created === 'string') return { ok: false, status: 409, error: created };
  const seatedIn = beside && created ? { ...created, verticalVersionId: beside.verticalVersionId ?? created.verticalVersionId } : created;
  const vertical = seatedIn ? await deps.resolveVerticalForScope(seatedIn) : undefined;
  if (!vertical) {
    return { ok: false, status: 501, error: `no deployment is bound for app '${parent.vertical}'` };
  }
  const activation = await activationOf(admin, actor, created!, beside);
  const entitlements = await admin.listEntitlements(actor, input.tenantId);
  // #301: a sibling's provision callback carries the tenant's store handles like a first
  // install's does — the stores are per (tenant, vertical), so this re-resolves what the
  // first install minted rather than minting anything new.
  const tenantStores = await collectTenantStoreHandles({
    host,
    actor,
    slug: parent.vertical,
    tenantId: input.tenantId,
    patchBindings: deps.patchScriptBindings,
  });
  // #473: mint + attach the tenant's blob stores on the sibling-provision path too, so a
  // reconcile heals a missing attachment-bucket binding exactly as it heals a store one.
  await collectBlobStoreHandles({
    host,
    actor,
    slug: parent.vertical,
    tenantId: input.tenantId,
    patchBindings: deps.patchScriptBindings,
  });
  // A re-drain reuses the sibling's id, so it can meet a scope already in use.
  const established = await establishedInstall(
    vertical,
    { tenantId: input.tenantId, scopeId: input.scopeId, status: created?.status, app: created?.vertical, intended: parent.vertical, createdAt: created?.createdAt },
    input.asker,
    { admin, actor },
  );
  if (!established.go) {
    if ('note' in established) return { ok: true, scopeId: input.scopeId, note: established.note };
    return { ok: false, status: 409, error: established.refused };
  }
  // #1674: a re-drain reuses the sibling's id, so this can re-seat a wiped, switched-off scope.
  await reconcileThenReassert(admin, actor, created!, vertical, 'provision', (carry, opts) =>
    vertical.provisionInstance({
      tenantId: input.tenantId,
      scopeId: input.scopeId,
      owner: principalIdSchema.parse(input.owner),
      parentScopeId: input.parentScopeId,
      ...(child ? { childOf: input.parentScopeId } : {}),
      slug: input.slug,
      name: input.name,
      ...siblingType,
      entitlements,
      ...(tenantStores.length ? { tenantStores } : {}),
      ...carry,
    }, opts),
  );
  const came = await activateSeated(admin, actor, input.tenantId, input.scopeId, activation, beside);
  return {
    ok: true, scopeId: input.scopeId,
    ...(beside && came?.family === 'not_judged' ? { note: 'the scope is active, and the directory did not say that it looked at where its parent runs: look at both' } : {}),
  };
}

const ULID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * The id of the scope a `provision-sibling` or `provision-child` request makes: the same one however often
 * the request is run, whether or not an earlier run was recorded. So a request run again finds the scope it
 * made. Taken from the request and the scope that asked, since a fork carries its source's requests and makes
 * scopes of its own. The time in it is the request's, so ids still sort by when a scope was asked for.
 */
async function requestedScopeId(ctx: { tenantId: TenantId; scopeId: ScopeId }, request: PlatformRequest): Promise<ScopeId> {
  const named = new TextEncoder().encode(`requested-scope:${ctx.tenantId}:${ctx.scopeId}:${request.id}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', named));
  return scopeIdSchema.parse(request.id.slice(0, 10) + Array.from(digest.subarray(0, 16), (b) => ULID_ALPHABET[b & 31]).join(''));
}

/**
 * The `provision-sibling` platform-request handler — reuses `provisionSiblingScope` with the drained
 * scope as the parent. Two-phase idempotency: the sibling's id follows from the request
 * (`requestedScopeId`), or is the one an earlier pass recorded in its `result`, so a retry targets the
 * same sibling and provisioning is a no-op (K-31). A `ControlPlaneError` from the vertical is transient (`pending`, retried); a structural
 * failure (missing parent, unbound deployment) is terminal (`failed`).
 */
export function provisionSiblingHandler(deps: ProvisionSiblingDeps): PlatformRequestHandler {
  return async (ctx, request) => {
    const parsed = provisionSiblingPayload.safeParse(request.payload);
    if (!parsed.success) return malformedPayload('provision-sibling', parsed.error);
    const payload = parsed.data;
    const prior = request.result;
    const derived = await requestedScopeId(ctx, request);
    // The sibling's own input, checked before `provisionSiblingScope` writes its row, by the rules
    // that write applies: one it would refuse settles here and leaves no row behind.
    const checked = checkedBeforeWrites(() => {
      const scopeId = provisionedScopeIdOf(prior, () => derived);
      resolveScopeRecord({ tenantId: ctx.tenantId, scopeId, slug: payload.slug, name: payload.name });
      return scopeId;
    });
    if (!checked.ok) return checked.refusal;
    const scopeId = checked.value;
    try {
      const r = await provisionSiblingScope(deps, {
        tenantId: ctx.tenantId,
        parentScopeId: ctx.scopeId,
        scopeId,
        slug: payload.slug,
        name: payload.name,
        owner: payload.owner,
        asker: { kind: 'pass' },
      });
      return r.ok
        ? { status: 'done', result: { scopeId, ...(r.note ? { note: r.note } : {}), ...deliveryPathOf(ctx) } }
        : { status: 'failed', result: { scopeId }, error: r.error, ...(r.refusal ? { failure: r.refusal } : {}) };
    } catch (e) {
      // After the writes have begun, a throw is classified as it always was: a vertical's refusal
      // is transient, and anything else leaves the request pending. A refusal settled terminal here
      // could leave a half-provisioned sibling that no later pass finishes.
      // Rows in an earlier major's script stay there until staff look: no retry changes that.
      if (e instanceof DataNotWhereServed && e.status === 409) return { status: 'failed', result: { scopeId }, error: e.message, failure: attributeFailure(e) };
      if (e instanceof ControlPlaneError) return { status: 'pending', result: { scopeId }, error: e.message };
      throw e;
    }
  };
}

/**
 * The `provision-child` platform-request handler (#2995): provisions a child of the drained scope,
 * which is the parent, of the type the payload names. The parent and the tenant come from the scope
 * the intent was drained from and never from the payload, so a vertical provisions children under its
 * own scope only. Idempotent as `provision-sibling` is: the child's id follows from the request. The host's refusal of the link settles `failed` at once; a vertical's
 * refusal stays `pending`, as a sibling's does.
 */
export function provisionChildHandler(deps: ProvisionChildDeps): PlatformRequestHandler {
  return async (ctx, request) => {
    const parsed = provisionChildPayload.safeParse(request.payload);
    if (!parsed.success) return malformedPayload('provision-child', parsed.error);
    const payload = parsed.data;
    const prior = request.result;
    const derived = await requestedScopeId(ctx, request);
    const checked = checkedBeforeWrites(() => {
      const scopeId = provisionedScopeIdOf(prior, () => derived);
      resolveScopeRecord({ tenantId: ctx.tenantId, scopeId, slug: payload.slug, name: payload.name });
      return scopeId;
    });
    if (!checked.ok) return checked.refusal;
    const scopeId = checked.value;
    // #3625 (K-64): `parent: 'home'` names the app's home scope in the tenant, read off the directory.
    // Asked by a parentless scope of the app only: a child's siblings are its parent's to provision.
    let parentScopeId: ScopeId = ctx.scopeId;
    if (payload.parent === 'home') {
      const drained = await deps.host.admin.getScopeRecord(deps.actor, ctx.tenantId, ctx.scopeId);
      if (!drained?.vertical) return { status: 'failed', result: { scopeId }, error: `unknown scope for tenant: (${ctx.tenantId}, ${ctx.scopeId})` };
      if (drained.parentScopeId) {
        return {
          status: 'failed',
          result: { scopeId },
          error: childSiblingRefusal(ctx.scopeId, drained.parentScopeId),
        };
      }
      const home = await deps.host.admin.homeScopeOf(deps.actor, ctx.tenantId, drained.vertical);
      if (!home) {
        return { status: 'failed', result: { scopeId }, error: `tenant ${ctx.tenantId} has no home scope of '${drained.vertical}' to provision a child under` };
      }
      parentScopeId = home;
    }
    try {
      const r = await provisionChildScope(deps, {
        tenantId: ctx.tenantId,
        parentScopeId,
        scopeId,
        slug: payload.slug,
        name: payload.name,
        owner: payload.owner,
        scopeType: payload.scopeType,
        asker: { kind: 'pass' },
      });
      if (r.ok) return { status: 'done', result: { scopeId, ...(r.note ? { note: r.note } : {}), ...deliveryPathOf(ctx) } };
      return { status: 'failed', result: { scopeId }, error: r.error, ...(r.refusal ? { failure: r.refusal } : {}) };
    } catch (e) {
      if (e instanceof ControlPlaneError) return { status: 'pending', result: { scopeId }, error: e.message };
      throw e;
    }
  };
}

/**
 * #3473: the drain's own trigger, for a settled receipt while the app runs broker-live, spread into
 * a `done` result. Never the payload's. Nothing outside broker-live, or when the drain cannot say.
 */
/**
 * Who delivered an intent, as its receipt records it: a drain the broker asked for (`broker-kick`), any
 * other drain (`drain`), or the broker's own delivery of a queued peer call (`broker`, D-90 §5).
 */
export type DeliveryPath = NonNullable<ProvisionReconcileResult['deliveryPath']> | 'broker';

export const deliveryPathOf = (ctx: PlatformRequestContext): { deliveryPath?: NonNullable<PlatformRequestContext['deliveryPath']> } =>
  ctx.deliveryPath === undefined ? {} : { deliveryPath: ctx.deliveryPath };

/** The attribution of a request refused for its own input: ours, and the input's to fix. */
const INPUT_REFUSED = { origin: 'platform', code: 'validation_failed', permission: null } as const;

/**
 * #2556: a throw whose text is not the drained scope's to read (`PlatformRequestOutcome.withheld`),
 * kept pending as the drain's own catch would keep it, attributed as that catch would, and
 * journaled as `sentence`.
 */
function withheldThrow(e: unknown, sentence: string, result?: unknown): PlatformRequestOutcome {
  return {
    status: 'pending',
    ...(result === undefined ? {} : { result }),
    error: e instanceof Error ? e.message : String(e),
    failure: attributeFailure(e),
    withheld: sentence,
  };
}

/** A payload that does not parse, settled `failed` at once: it never will parse. */
function malformedPayload(kind: string, error: z.ZodError): PlatformRequestOutcome {
  const fields = error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
  return { status: 'failed', error: `${kind} payload is malformed: ${fields}`, failure: INPUT_REFUSED };
}

/**
 * A request's input, checked before its handler writes anything: `check` parses and resolves, and
 * performs no I/O. A `validation_failed` from it (a parse failure reads as one) refuses the input
 * itself, which is refused the same way on every pass, so it settles `failed` at once rather than
 * spending attempts. This is the ONLY place such a refusal is terminal: once a handler has begun
 * writing, a throw keeps its old classification, so a parse failing on a stored row mid-provision
 * leaves the request pending to be finished, not a half-written tenant or scope settled for good.
 * Anything else `check` throws is rethrown.
 */
function checkedBeforeWrites<T>(check: () => T): { ok: true; value: T } | { ok: false; refusal: PlatformRequestOutcome } {
  try {
    return { ok: true, value: check() };
  } catch (e) {
    if (errorCodeOf(e) !== 'validation_failed') throw e;
    return {
      ok: false,
      refusal: { status: 'failed', error: e instanceof Error ? e.message : String(e), failure: INPUT_REFUSED },
    };
  }
}

export interface ArchiveScopeDeps {
  host: ScopeHost;
  actor: PlatformActorId;
}

/**
 * The `archive-scope` platform-request handler — archives a sibling scope named in the intent.
 * The scope being drained proves the tenant; the target must be under that same tenant and run the
 * same vertical (checked against the directory), so a vertical can only ever archive its own
 * tenant's scopes. One another install is bound to by a contract is refused, as the archive route
 * refuses it (app-contracts §6). Idempotent: an already-archived/reaped/absent target is a no-op success, so a
 * retry never wedges.
 */
export function archiveScopeHandler(deps: ArchiveScopeDeps): PlatformRequestHandler {
  return async (ctx, request) => {
    const payload = archiveScopePayload.parse(request.payload);
    const admin = deps.host.admin;
    const target = await admin.getScopeRecord(deps.actor, ctx.tenantId, payload.scopeId);
    if (!target || target.status === 'archived' || target.status === 'reaped') {
      return { status: 'done', result: { archived: payload.scopeId, ...deliveryPathOf(ctx) } };
    }
    if (target.vertical !== ctx.vertical) {
      return { status: 'failed', error: `scope ${payload.scopeId} runs '${target.vertical ?? 'none'}', not '${ctx.vertical}'` };
    }
    // Read before the guard judges, so a bind made after it is refused by the archive itself (#4401).
    const judgedBindings = await bindingsIntoFamily({ admin, actor: deps.actor }, target);
    const bound = installBoundRefusal(await retireBlockersOf({ admin, actor: deps.actor }, target));
    if (bound) return { status: 'failed', error: bound };
    await admin.archiveScope(deps.actor, ctx.tenantId, payload.scopeId, { judgedBindings });
    return { status: 'done', result: { archived: payload.scopeId, ...deliveryPathOf(ctx) } };
  };
}

/** Deps for the PEER-INVOKE handler (#1706). */
export interface PeerInvokeDeps {
  host: ScopeHost;
  actor: PlatformActorId;
  /** Resolve the `VerticalClient` that serves a scope — the same resolver the others take. */
  resolveVerticalForScope: (scope: ClientScope & {
    vertical: string | null;
    verticalVersionId: string | null;
    servingRef?: string | null;
  }) => Promise<VerticalClient | undefined>;
  /**
   * #3530 step 5 (D-83's second position): place a named environment's queued call to the same
   * environment of the target app, through the router's peer transport (`PeerCalls.invoke`), the
   * one dispatcher that marks the target non-primary so its own effects stay inert. The control
   * plane's own dispatch cannot. The caller is the drained scope and nothing else. Absent, a call
   * from any scope that is not an install is refused, as it always was.
   */
  placeEnvironmentCall?: (caller: PeerCaller, request: PeerCallRequest) => Promise<EnvironmentPeerCallOutcome>;
  /** The clock a followed process's age is read against (K-77 step 3); injectable for a test. */
  now?: () => Date;
}

/**
 * K-77 step 3 (a proposed amendment): how long the drain follows a process a queued call started in
 * its target before it stops. The longest a process may hold (`PROCESS_HOLD_MAX_MS`, 14 days) and a
 * day besides: past its hold a process fails at its next step, so a run still `running` after that is
 * one nobody is driving, and the intent would otherwise hold one of its scope's pending slots forever.
 */
export const PEER_PROCESS_FOLLOW_MAX_MS = PROCESS_HOLD_MAX_MS + 24 * 60 * 60_000;

/** What the target's process came to, as the caller's answer settles it (K-77 step 3). */
function settleFollowedProcess(
  payload: PeerInvokePayload,
  follow: { invoked: string; result: unknown; process: { runId: string; scopeId: ScopeId } },
  run: ProcessRunStatus | null,
  deliveryPath: PlatformRequestContext['deliveryPath'],
  now: Date,
): PlatformRequestOutcome {
  const call = `the call to '${payload.vertical}' (operation '${payload.operation}')`;
  if (run === null) {
    return peerRefused('not_found', `${call} started process run ${follow.process.runId}, which its deployment no longer reports as this app's`);
  }
  if (run.status === 'running') {
    if (now.getTime() - Date.parse(run.startedAt) > PEER_PROCESS_FOLLOW_MAX_MS) {
      return peerRefused('precondition_failed', `${call} started process run ${run.id}, which has not ended within the longest a process may hold`);
    }
    // The target answered accepted, and still does: nothing was attempted, so no attempt is counted.
    return { status: 'deferred' };
  }
  if (run.status === 'failed') return peerRefused('conflict', `${call} started the process '${run.job}' (run ${run.id}), which failed`);
  return {
    status: 'done',
    result: { invoked: follow.invoked, result: follow.result ?? null, process: run, ...(deliveryPath === undefined ? {} : { deliveryPath }) },
  };
}

/** What the router's peer transport answers (`PeerCallOutcome` in apps/router), as this handler reads it. */
export type EnvironmentPeerCallOutcome =
  | { ok: true; result: unknown }
  | { ok: false; status: number; code: string; message: string };

/** #3530 step 5: why a call from a scope that is not an install, and is no named environment's with a pair, was not placed. */
export const ENVIRONMENT_PEER_UNPAIRED = (target: string): string =>
  `no environment of this name of '${target}' answers in this tenant: a named environment's call is answered by the same ` +
  "environment of the app it calls, never by production's install (add one with `substrat environment add`)";

/**
 * A queued peer call the platform will not deliver, or the target refused (one-model §5.11's
 * `refused`). The taxonomy code is journaled in the attribution column, so the caller's
 * `peerInvokeAnswerOf` hands a screen a code to branch on rather than a sentence to read.
 */
function peerRefused(code: ErrorCode | null, error: string): PlatformRequestOutcome {
  return { status: 'failed', error, failure: { origin: 'platform', code, permission: null } };
}

/** A code another party answered with, kept only when it is one of the taxonomy's. */
function taxonomyCodeOf(code: unknown): ErrorCode | null {
  const parsed = errorCode.safeParse(code);
  return parsed.success ? parsed.data : null;
}

/**
 * Did the target's door refuse the call itself? A final 4xx (`isTerminalDispatchFailure`), less
 * the answers about the platform's own credential at the door, which a later pass may present
 * correctly and the caller's call had no part in: a 401, and a 403 that names no taxonomy code.
 * The `/internal/*` gate answers a missing or stale platform credential with exactly that bare 403
 * (`mountPlatformSurface` in vertical-host), while the refusals the door decides about the call
 * (peer admission, a signed caller refused) carry `forbidden` or `permission_denied`.
 */
function isDoorRefusal(e: unknown): boolean {
  if (!isTerminalDispatchFailure(e)) return false;
  const status = providerErrorStatus(e);
  if (status === 401) return false;
  return status !== 403 || taxonomyCodeOf((e as { problemCode?: unknown }).problemCode) !== null;
}

/** The door's refusal, attributed as `attributeFailure` does, with the code its problem document declared. */
function doorRefusalAttribution(e: unknown): PlatformRequestFailure {
  const failure = attributeFailure(e);
  return { ...failure, code: failure.code ?? taxonomyCodeOf((e as { problemCode?: unknown }).problemCode) };
}

/**
 * The ASYNCHRONOUS leg of a peer call (#1706): module code asked the platform to invoke an
 * operation on another vertical of the same tenant, and this delivers it.
 *
 * **The caller is the scope this intent was drained from**, and nothing else. `ctx.tenantId`,
 * `ctx.vertical` and `ctx.scopeId` are the platform's own facts about where the row was found
 * — the payload names only the target and the operation, and could not name a caller if it
 * tried (`peerInvokePayload` has no field for one). That is the same guarantee the synchronous
 * leg gets from the dispatch parameters, arrived at a different way.
 *
 * The gates, in order, each settling `failed` with a reason a builder can act on:
 *
 * 1. **The caller declared this target** (`substrat.calls`, read from the version bound at
 *    drain time). The rule holds on BOTH legs — a declaration enforced on one and not the
 *    other is the gap someone finds later. A version pushed before the declaration existed
 *    carries null and is unenforced, exactly as a pre-#303 `outbound` is.
 * 2. **The target resolves** to one primary, active instance in the CALLER's tenant, by the
 *    kernel's one rule. Never another tenant's, never a preview, never a guess.
 * 3. **The target's deployment answers.** Its door then decides what the peer may do. A door
 *    that refuses the call settles it `failed` at once (`isDoorRefusal`); an answer about the
 *    platform's own credential at the door stays transient.
 *
 * Every refusal journals a taxonomy code beside its sentence (`peerRefused`), so the caller reads
 * its call as one of three answers (`peerInvokeAnswerOf`, one-model §5.11): accepted while it is
 * queued, done with the target's result, or refused with a code.
 *
 * At-least-once, with the intent id as the idempotency key: a redelivery after a crash reaches
 * the same recorded response rather than running the operation twice.
 *
 * However it ends, the settle writes `peer-call.done` or `peer-call.refused` into the calling scope (D-90).
 */
export function peerInvokeHandler(deps: PeerInvokeDeps): PlatformRequestHandler {
  const deliver = peerInvokeDelivery(deps);
  return async (ctx, request) => {
    const payload = peerInvokePayload.parse(request.payload);
    const ended = (type: PeerCallOutcomeEvent['type'], code: ErrorCode | null, gaveUp = false): PeerCallOutcomeEvent => ({
      type,
      entity: { entityType: PLATFORM_REQUEST_ENTITY_TYPE, entityId: request.id },
      payload: { request: request.id, vertical: payload.vertical, operation: payload.operation, attempts: request.attempts + 1, code, gaveUp },
    });
    let outcome: PlatformRequestOutcome;
    try {
      outcome = await deliver(ctx, request, payload);
    } catch (e) {
      // What the drain makes of a throw, said here so that a give-up on it is announced too.
      outcome = { status: 'pending', error: e instanceof Error ? e.message : String(e), failure: attributeFailure(e) };
    }
    const code = outcome.failure?.code ?? null;
    if (outcome.status === 'done') return { ...outcome, event: ended(PEER_CALL_DONE, null) };
    if (outcome.status === 'failed') return { ...outcome, event: ended(PEER_CALL_REFUSED, code) };
    return { ...outcome, gaveUpEvent: ended(PEER_CALL_REFUSED, code, true) };
  };
}

function peerInvokeDelivery(
  deps: PeerInvokeDeps,
): (ctx: PlatformRequestContext, request: PlatformRequest, payload: PeerInvokePayload) => Promise<PlatformRequestOutcome> {
  return async (ctx, request, payload) => {
    const admin = deps.host.admin;
    if (payload.vertical === ctx.vertical) {
      return peerRefused('validation_failed', `'${ctx.vertical}' cannot peer-call itself`);
    }
    // K-77 step 3: an earlier pass delivered the call and it started a process in the target. The
    // call is not made again (its recorded answer outlives no process); the run is followed where it
    // runs, as the app that started it, until it ends.
    const follow = peerProcessFollow.safeParse(request.result);
    if (follow.success) {
      const { runId, scopeId } = follow.data.process;
      let tenant: Awaited<ReturnType<typeof admin.getTenant>>;
      let target: Scope | undefined;
      try {
        [tenant, target] = await Promise.all([admin.getTenant(deps.actor, ctx.tenantId), admin.getScopeRecord(deps.actor, ctx.tenantId, scopeId)]);
      } catch (error) {
        return { status: 'pending', error: `could not read where the process this call started runs: ${String(error)}` };
      }
      const client = target && tenant ? await deps.resolveVerticalForScope(target) : undefined;
      if (!client || !tenant) {
        return peerRefused('not_found', `the instance of '${payload.vertical}' running the process this call started is gone`);
      }
      let run: ProcessRunStatus | null;
      try {
        run = await client.verticalRunStatus({
          caller: { vertical: ctx.vertical, scope: ctx.scopeId, tenantSlug: tenant.slug },
          tenantId: ctx.tenantId,
          scopeId,
          runId,
        });
      } catch (e) {
        return withheldThrow(e, `the process the call to '${payload.vertical}' started could not be read at its deployment`);
      }
      return settleFollowedProcess(payload, follow.data, run, ctx.deliveryPath, deps.now?.() ?? new Date());
    }
    // Revalidate on every delivery, including direct kicks and intents queued before suspension.
    let caller: Scope | undefined;
    let tenant: Awaited<ReturnType<typeof admin.getTenant>>;
    try {
      [caller, tenant] = await Promise.all([
        admin.getScopeRecord(deps.actor, ctx.tenantId, ctx.scopeId),
        admin.getTenant(deps.actor, ctx.tenantId),
      ]);
    } catch (error) {
      return { status: 'pending', error: `could not verify peer caller lifecycle: ${String(error)}` };
    }
    // `isPrimaryScope` here is a backstop: the drain settles a non-primary caller's intents
    // inert before any handler runs (#2005), unless its caller lets `peer-invoke` through for a
    // named environment (#3530 step 5), and then only with `placeEnvironmentCall` wired.
    const environmentCall = caller !== undefined && !isPrimaryScope(caller) ? deps.placeEnvironmentCall : undefined;
    if (!caller || caller.tenantId !== ctx.tenantId || caller.vertical !== ctx.vertical ||
        caller.status !== 'active' || (!isPrimaryScope(caller) && !environmentCall) || tenant?.status !== 'active') {
      return peerRefused('precondition_failed', 'peer caller must be a primary, active scope in an active tenant');
    }
    let declared: readonly string[] | null = null;
    // 1. The caller's own declaration, from the version bound to the scope at drain time.
    if (ctx.versionId) {
      // A declaration that cannot be READ is not an absent declaration (#1719 review). The
      // `null` that means "pushed before `calls` existed" is unenforced by design, so
      // swallowing a lookup failure into `null` would turn a storage blip into "every target
      // is declared" — the gate off, silently, on exactly the path it guards. A throw is
      // transient, so the intent stays `pending` and the drain retries it (and settles it
      // `failed` at the attempt ceiling); a version the directory does not have is not
      // transient and fails now. Only a version that was READ may be unenforced.
      let version: Awaited<ReturnType<typeof admin.getVersion>>;
      try {
        version = await admin.getVersion(deps.actor, ctx.versionId);
      } catch (e) {
        return {
          status: 'pending',
          error:
            `could not read version ${ctx.versionId} to check whether '${ctx.vertical}' declares ` +
            `'${payload.vertical}': ${e instanceof Error ? e.message : String(e)}`,
        };
      }
      if (!version) {
        return peerRefused(
          'precondition_failed',
          `version ${ctx.versionId} is not in the directory, so what '${ctx.vertical}' declares ` +
            `cannot be established — the call is refused rather than allowed unchecked`,
        );
      }
      if (!callsDeclares(version.calls ?? null, payload.vertical)) {
        return peerRefused('permission_denied', undeclaredCallMessage(ctx.vertical, payload.vertical));
      }
      declared = version.calls ?? null;
    }
    // 2. The target instance, in the caller's tenant only.
    // A queued call resolves at execution, under the binding currently in force.
    const resolution = await admin.resolvePeerInstance(ctx.tenantId, ctx.scopeId, payload.vertical);
    if (resolution.outcome === 'bound-unavailable') {
      return peerRefused('precondition_failed', `the bound instance of '${payload.vertical}' is unavailable; rebind or clear this app's peer binding`);
    }
    // 3, for a named environment (#3530 step 5): the router places the call, resolving the pair again
    // by the same rule and dispatching it non-primary on its environment's own script. The intent id
    // is the idempotency key, as below, so a redelivery reaches the target's recorded answer.
    const placeThroughRouter = async (place: NonNullable<typeof environmentCall>): ReturnType<PlatformRequestHandler> => {
      let outcome: EnvironmentPeerCallOutcome;
      try {
        outcome = await place(
          { vertical: ctx.vertical, tenantId: ctx.tenantId, scopeId: ctx.scopeId, calls: declared === null ? null : [...declared], depth: 0 },
          {
            vertical: payload.vertical,
            operation: payload.operation,
            ...(payload.input === undefined ? {} : { input: payload.input }),
            idempotencyKey: request.id,
          },
        );
      } catch (e) {
        return withheldThrow(e, `the call to '${payload.vertical}' (operation '${payload.operation}') did not reach the router`);
      }
      if (!outcome.ok) {
        // A 5xx (the router's `unavailable`: a deploy propagating, a router not configured; or the
        // target's own failure) is tried again, as production's thrown call is. Every other answer is
        // final: a refusal by the router's resolver or by the target's door. The target's text is its
        // deployment's, possibly another builder's code (#2556), so only the code and status are journaled.
        const sentence = `the call to '${payload.vertical}' (operation '${payload.operation}') was answered ${outcome.status} ${outcome.code}`;
        if (outcome.status >= 500 || outcome.code === 'unavailable') return { status: 'pending', error: sentence };
        return peerRefused(taxonomyCodeOf(outcome.code), sentence);
      }
      return {
        status: 'done',
        result: {
          invoked: payload.operation,
          result: outcome.result ?? null,
          environment: true,
          ...(ctx.deliveryPath === undefined ? {} : { deliveryPath: ctx.deliveryPath }),
        },
      };
    };
    // D-83 (#3530): a named environment with no pair, given a recording of the target app's answers, is
    // handed to the router like a paired one: the router alone answers from a recording, behind its own
    // switch, and refuses as not found when it is off or the recording holds no such call. Every other
    // caller with no pair, a preview no environment names among them, is refused here as before.
    if (resolution.outcome === 'not-installed' && environmentCall) {
      let recorded: boolean;
      try {
        recorded = (await admin.listEnvironments(deps.actor, ctx.tenantId, ctx.vertical)).some((e) =>
          !e.production && e.scopeIds.includes(ctx.scopeId) &&
          (e.peerRecordings ?? []).some((name) => samePeerVertical(name, payload.vertical, tenant?.slug ?? null)));
      } catch (e) {
        return { status: 'pending', error: `could not read whether this environment holds a recording of '${payload.vertical}': ${String(e)}` };
      }
      if (recorded) return placeThroughRouter(environmentCall);
    }
    if (resolution.outcome === 'not-installed') {
      return peerRefused(
        'not_found',
        environmentCall ? ENVIRONMENT_PEER_UNPAIRED(payload.vertical) : `app '${payload.vertical}' is not installed in this tenant`,
      );
    }
    if (resolution.outcome === 'ambiguous') {
      return peerRefused(
        'conflict',
        `this tenant runs ${resolution.count} instances of '${payload.vertical}' — a call cannot ` +
          'pick one; bind the instance first',
      );
    }
    // A pinned caller resolves its own bare slug to itself (#2252): the same refusal as above.
    if (resolution.instance.scopeId === ctx.scopeId) {
      return peerRefused('validation_failed', `'${ctx.vertical}' cannot peer-call itself`);
    }
    if (environmentCall) return placeThroughRouter(environmentCall);
    // 3. The target's own deployment.
    const target = await admin.getScopeRecord(deps.actor, ctx.tenantId, resolution.instance.scopeId);
    // K-63: the people-master refusal the router applies to a call it places, for a call queued here: a
    // queued call from an install to its people master is placed only once the tenant bound it as one.
    if (target && caller) {
      let unbound: Awaited<ReturnType<typeof peopleMasterUnboundFor>>;
      try {
        const versionId = ctx.versionId ?? (await runningVersionOf(admin, deps.actor, caller)).versionId;
        unbound = await peopleMasterUnboundFor(admin, deps.actor, {
          tenant: { id: ctx.tenantId, slug: tenant.slug },
          caller,
          versionId: versionId ?? null,
          vertical: payload.vertical,
          target,
        });
      } catch (error) {
        return { status: 'pending', error: `could not read whether '${payload.vertical}' is this app's people master: ${String(error)}` };
      }
      if (unbound) return peerRefused('precondition_failed', peopleMasterUnboundMessage(ctx.vertical, payload.vertical));
    }
    const client = target ? await deps.resolveVerticalForScope(target) : undefined;
    if (!client) {
      return peerRefused('not_found', `no deployment serves '${payload.vertical}' in this tenant`);
    }
    let result: unknown;
    let started: ProcessRunStatus | undefined;
    try {
      result = await client.verticalInvoke({
        // `tenantSlug`: the directory's, for the tenant this intent was drained in (#2252), so a
        // pinned caller meets a bare `peers` entry at the door (`peerCallerAt`).
        caller: { vertical: ctx.vertical, scope: ctx.scopeId, tenantSlug: tenant.slug },
        tenantId: ctx.tenantId,
        scopeId: resolution.instance.scopeId,
        operation: payload.operation,
        ...(payload.input === undefined ? {} : { input: payload.input }),
        // The intent id: a redelivery reaches the recorded response instead of running twice.
        idempotencyKey: request.id,
        // K-77 step 3: the call started a process there, which the target answers as the app reads it.
        onProcess: (run) => {
          started = run;
        },
      });
    } catch (e) {
      // #2556: the target's answer is its deployment's text, possibly another builder's code, so
      // the caller's journal says only which call did not complete.
      const call = `the call to '${payload.vertical}' (operation '${payload.operation}')`;
      // The door refused the call itself (one-model §5.11's `refused`): the same call is refused the
      // same way on every pass, so it settles now, as the environment leg's refusal does, rather
      // than reading as accepted for a hundred passes. A 401, or a 403 naming no code, answers the
      // platform's own credential at the door, not the caller's call, so it stays transient.
      if (isDoorRefusal(e)) {
        return { status: 'failed', error: e instanceof Error ? e.message : String(e), failure: doorRefusalAttribution(e), withheld: `${call} was refused at its deployment` };
      }
      return withheldThrow(e, `${call} did not complete at its deployment`);
    }
    if (started !== undefined) {
      const follow = { invoked: payload.operation, result: result ?? null, process: { runId: started.id, scopeId: resolution.instance.scopeId } };
      // Still running: the target answered accepted. The intent stays pending with the run journaled,
      // so every later pass follows it (above) instead of calling again.
      if (started.status === 'running') return { status: 'pending', result: follow, acceptedProcess: true };
      return settleFollowedProcess(payload, follow, started, ctx.deliveryPath, deps.now?.() ?? new Date());
    }
    // #3473: the drain's own trigger while the app runs broker-live, as a sweep-runs landing records it.
    return {
      status: 'done',
      result: {
        invoked: payload.operation,
        result: result ?? null,
        ...(ctx.deliveryPath === undefined ? {} : { deliveryPath: ctx.deliveryPath }),
      },
    };
  };
}

/**
 * Deps for the MANAGED-TENANT handlers (#412) — `provision-tenant` / `set-entitlements`,
 * the capability that makes a vertical a manager (a console whose job is to add tenants).
 * Unlike `provision-sibling`, the target tenant is NOT proven by the drained scope (it may
 * not exist yet), so admissibility is bounded on the manager instead:
 *
 *  1. the `tenantProvisioner` registry flag — the staff-granted provisioner capability
 *     (#444), flipped by `setVerticalTenantProvisioner` and read here at drain time.
 *     An ungranted vertical settles `failed` — the refusal distinguishes *undeclared*
 *     (the manifest never asked, #455) from *declared-but-ungranted* (awaiting the staff
 *     grant), so a vertical author gets a self-serve diagnosis instead of a dead end.
 *  2. SKU bound — every entitlement key a payload names must be in the manager's
 *     registry-declared `entitlements` (its manifest's, carried on push), read at drain time.
 *  3. target bound (#412 invariant 4) — when the manager DECLARES `provisions`, a
 *     `provision-tenant` payload's vertical must be among the declared targets. Phased:
 *     a granted manager with no declaration keeps its unbounded #444 behavior until its
 *     next push declares (then the bound engages, reviewably).
 *  4. ownership (#412 invariant 2, #2564) — the payload's tenant must be one the manager's
 *     tenant provisioned (`provisionedByTenant`), so a manager acts only on what it made.
 *     A tenant created any other way, or before the stamp existed, is refused.
 */
export interface ManagedTenantDeps {
  host: ScopeHost;
  actor: PlatformActorId;
  /** Resolve the `VerticalClient` serving a scope — same ladder as `ProvisionSiblingDeps`. */
  resolveVerticalForScope: (scope: ClientScope & {
    vertical: string | null;
    verticalVersionId: string | null;
    servingRef?: string | null;
  }) => Promise<VerticalClient | undefined>;
  /** Attach per-tenant store D1 bindings (#301); a NEW tenant's first install mints here. */
  patchScriptBindings?: PatchScriptBindingsFn;
  /**
   * The base domain a managed tenant's default hostname is minted under (#3202): the first of
   * the platform's `PLATFORM_BASE_DOMAINS`, as a dashboard install's is. Absent (a self-host, a
   * test), `provision-tenant` binds no hostname, as before.
   */
  hostnameDomain?: string;
  /** The held scope copies, which `provision-tenant` reads so that a scope id is used once. */
  scopeBackups?: Pick<ScopeBackupStore, 'holds'>;
  /** Whether an earlier major's script may have the rows of a scope with no script on record (`earlierMajorsQuestion`). Null asks nothing, and a caller says so. */
  askEarlierMajors: AskEarlierMajors | null;
}

/** The delivered-config key a vertical reads its sign-in from (`@substrat-run/vertical-auth`'s `AUTH_CONFIG_KEY`). */
const AUTH_CONFIG_KEY = 'substrat:auth';

/** What binding a default hostname and registering a sign-in need of the platform. */
export type InstallSignInDeps = Pick<ManagedTenantDeps, 'actor' | 'hostnameDomain'> & {
  host: Pick<ScopeHost, 'admin'>;
  /** `MOVE_WAIT_MS` unless given (`whileNotMoving`). */
  moveWaitMs?: number;
};

/** A managed tenant's sign-in issuer (#3202, D-72), resolved and checked before any write. */
export interface ManagedSignIn {
  /** The issuer as the new scope's `substrat:auth` names it: `https://<its hostname>`. */
  issuer: string;
  /** The auth-server instance behind it — always the manager's own tenant. */
  tenantId: TenantId;
  scopeId: ScopeId;
  client: VerticalClient;
  /** Its deployment as a delivery to it finds it under a mark (`followBinding`). */
  clientAt: (mark: ScopeMark | null) => Promise<VerticalClient>;
}

/** The refusal for an issuer that is not one of the manager's own team auth-servers. Names nothing it found. */
const NOT_A_TEAM_ISSUER: { refusal: PlatformRequestOutcome } = {
  refusal: {
    status: 'failed',
    error: "instance.signIn.issuer is not an active team auth-server of this app's tenant",
    failure: { origin: 'platform', code: 'permission_denied', permission: null },
  },
};

/**
 * Resolve `instance.signIn` (#3202, D-72) before anything is written: the platform can register a
 * client at all, the payload does not also deliver a sign-in of its own, the tenant's name can
 * stand as a place's name, and the issuer is one of the MANAGER's own team auth-servers — an
 * active hostname of an active scope in the drained scope's tenant, running a vertical that
 * provides `oidc-issuer`. The tenant comes from the directory, never from the payload, so a
 * manager cannot have the platform register a client or a place at another team's issuer. A
 * refusal here settles `failed`, and nothing was written: no tenant, no client, no place.
 */
async function resolveManagedSignIn(
  deps: ManagedTenantDeps,
  ctx: PlatformRequestContext,
  payload: z.infer<typeof provisionTenantPayload>,
  requested: { issuer: string },
): Promise<ManagedSignIn | { refusal: PlatformRequestOutcome }> {
  const refuse = (error: string): { refusal: PlatformRequestOutcome } => ({ refusal: { status: 'failed', error, failure: INPUT_REFUSED } });
  // The client is registered for the tenant's own address, so a platform that binds none (a
  // self-host, a test) cannot honour a sign-in.
  if (!deps.hostnameDomain) {
    return {
      refusal: {
        status: 'failed',
        error: 'this platform does not register sign-in clients for managed tenants, so instance.signIn cannot be honoured; deliver substrat:auth in config instead',
      },
    };
  }
  if (payload.config && (AUTH_CONFIG_KEY in payload.config || SHARED_ISSUER_CONFIG_KEY in payload.config)) {
    return refuse(`instance.signIn and a '${AUTH_CONFIG_KEY}' entry in config both name a sign-in; send one`);
  }
  if (!placeRegistration.shape.name.safeParse(payload.tenant.name).success) {
    return refuse("tenant.name cannot name a place (one line of plain text, at most 120 characters), so instance.signIn cannot register one");
  }
  let url: URL;
  try {
    url = new URL(requested.issuer);
  } catch {
    return refuse('instance.signIn.issuer is not a URL');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    return refuse('instance.signIn.issuer must be an https origin with no path, port, query or credentials: https://<the auth-server\'s hostname>');
  }
  const target = await deps.host.admin.resolveHostname(url.hostname);
  if (!target || target.tenantId !== ctx.tenantId || !target.verticalSlug) return NOT_A_TEAM_ISSUER;
  const issuerVertical = (await deps.host.admin.listVerticals(deps.actor)).find((v) => v.slug === target.verticalSlug);
  if (!issuerVertical?.provides?.includes('oidc-issuer')) return NOT_A_TEAM_ISSUER;
  const record = await deps.host.admin.getScopeRecord(deps.actor, target.tenantId, target.scopeId);
  const client = record ? await deps.resolveVerticalForScope(record) : undefined;
  if (!record || !client) return NOT_A_TEAM_ISSUER;
  const clientAt = followBinding({ admin: deps.host.admin, actor: deps.actor }, record, client, deps.resolveVerticalForScope);
  return { issuer: `https://${url.hostname}`, tenantId: target.tenantId, scopeId: target.scopeId, client, clientAt };
}

/**
 * Enforce the manager bound: provisioner capability + declared-SKU universe. Returns the
 * declared SKU list on admission (the reconcile in `set-entitlements` needs it — it bounds
 * the revoke side too), or the `failed` outcome to settle.
 */
async function admitManager(
  deps: ManagedTenantDeps,
  ctx: PlatformRequestContext,
  requestedKeys: string[],
  targetVertical?: string,
): Promise<{ declared: string[]; revocable: string[] } | { refusal: PlatformRequestOutcome }> {
  const verticals = await deps.host.admin.listVerticals(deps.actor);
  const registered = verticals.find((v) => v.slug === ctx.vertical);
  if (!registered?.tenantProvisioner) {
    // Undeclared vs declared-but-ungranted (#455): the former is a manifest fix the
    // vertical author makes alone; the latter is a request already on the console's
    // review surface, waiting for the staff grant.
    const error = registered?.provisions?.length
      ? `app '${ctx.vertical}' declares provisions [${registered.provisions.join(', ')}] but the tenant-provisioner capability has not been granted — staff approves the request in the console (setVerticalTenantProvisioner)`
      : `app '${ctx.vertical}' does not hold the tenant-provisioner capability and its manifest declares no \`provisions\` — declare the target apps it provisions (package.json \`substrat.provisions\`) and push, then staff grants the capability in the console`;
    return { refusal: { status: 'failed', error } };
  }
  // Target bound (#412 invariant 4): only when the manager declares — an undeclared
  // grant keeps the pre-#455 unbounded behavior until the next push declares.
  if (targetVertical !== undefined && registered.provisions?.length && !registered.provisions.includes(targetVertical)) {
    return {
      refusal: {
        status: 'failed',
        error: `app '${ctx.vertical}' declares provisions [${registered.provisions.join(', ')}], which does not include the payload's app '${targetVertical}'`,
      },
    };
  }
  // #2388: only keys the manager may declare, so a row pushed before the rule grants nothing foreign.
  const declared = grantableEntitlements(
    ctx.vertical,
    registered.entitlements ?? [],
    verticals.map((v) => bareSlug(v.slug)),
  );
  for (const key of requestedKeys) {
    if (!declared.includes(key)) {
      return {
        refusal: {
          status: 'failed',
          error: `entitlement '${key}' is not among the SKUs '${ctx.vertical}' declares`,
        },
      };
    }
  }
  // A revoke widens nothing, so a key declared before the rule can still be taken back, except staff's
  // mark that a team is not billable, which only staff end (D-88 amendment, proposed).
  return { declared, revocable: (registered.entitlements ?? []).filter((key) => key !== NOT_BILLABLE_ENTITLEMENT) };
}

/**
 * The manager's ownership bound (#2564): the refusal when `tenantId` is not a tenant the drained
 * scope's tenant provisioned, or `undefined` when it is. The sentence names no tenant. For
 * `set-entitlements` it is the same for a foreign tenant and a missing one; `provision-tenant` runs
 * this after its create, so a free id is created and an existing tenant it does not own is refused.
 */
async function refuseUnmanagedTenant(
  deps: ManagedTenantDeps,
  ctx: PlatformRequestContext,
  tenantId: TenantId,
): Promise<PlatformRequestOutcome | undefined> {
  const tenant = await deps.host.admin.getTenant(deps.actor, tenantId);
  if (tenant?.provisionedByTenant === ctx.tenantId) return undefined;
  return {
    status: 'failed',
    error: "the payload's tenant was not provisioned by this app's tenant",
    failure: { origin: 'platform', code: 'permission_denied', permission: null },
  };
}

/**
 * The `provision-tenant` platform-request handler (#412): create a NEW customer tenant, its
 * first scope running the PAYLOAD's vertical (never inherited — the manager and the managed
 * product are different verticals), grant its entitlements, then the same materialization a
 * first install runs: resolve the serving deployment, mint/collect the tenant's stores
 * (#301), `provisionInstance` (which projects the entitlements, #310), deliver `config`,
 * activate. Every id is proposed in the payload (idempotent join keys), so an at-least-once
 * drain converges without minting anything on retry: `createTenant`/`provisionScope`/
 * `provisionInstance` are all idempotent no-ops the second time. A `ControlPlaneError` from
 * the vertical is transient (`pending`); a structural refusal (capability, SKU bound, slug
 * taken by a different tenant, unbound deployment) is terminal (`failed`).
 */
export function provisionTenantHandler(deps: ManagedTenantDeps): PlatformRequestHandler {
  return async (ctx, request) => {
    // Terminal, like the other refusals here: a payload that does not parse never will, and a
    // throw would leave it pending and retried every pass until the attempt ceiling.
    const parsed = provisionTenantPayload.safeParse(request.payload);
    if (!parsed.success) return malformedPayload('provision-tenant', parsed.error);
    const payload = parsed.data;
    const admitted = await admitManager(
      deps,
      ctx,
      payload.entitlements.map((e) => e.key),
      payload.instance.vertical,
    );
    if ('refusal' in admitted) return admitted.refusal;
    // The whole input, checked BEFORE anything is written, by the same rules the writes below
    // apply: an input they would refuse settles here and creates nothing, rather than leaving a
    // tenant and its entitlements behind a scope that is never provisioned. After the capability
    // check above, so a manager that may not provision at all is told that (#455), not what is
    // wrong with a payload it could not have sent anyway.
    const checked = checkedBeforeWrites(() => {
      const tenantId = tenantIdSchema.parse(payload.tenant.id);
      const scopeId = scopeIdSchema.parse(payload.instance.scopeId);
      createTenantInput.parse({ id: tenantId, slug: payload.tenant.slug, name: payload.tenant.name, provisionedByTenant: ctx.tenantId });
      const scopeInput: ProvisionScopeInput = {
        tenantId,
        scopeId,
        slug: payload.instance.slug,
        name: payload.instance.name,
        vertical: payload.instance.vertical,
        // #3625 (K-64): an install, refused while the tenant already has the app's home scope.
        install: true,
      };
      resolveScopeRecord(scopeInput);
      return { tenantId, scopeId, scopeInput };
    });
    if (!checked.ok) return checked.refusal;
    const { tenantId, scopeId, scopeInput } = checked.value;
    // K-71: a managed tenant's config is a tenant's, and a staff-only key is no tenant's to send.
    const staffOnly = staffOnlyConfigKeyOf(Object.keys(payload.config ?? {}));
    if (staffOnly) return { status: 'failed', error: `'${staffOnly}' is set by staff only`, failure: INPUT_REFUSED };
    // D-80: a managed tenant may provision tenants of its own, and the root of the chain pays for
    // all of them. `payerOf` and `payerSql` reach the root through `PAYER_ANCESTORS_MAX` ancestors,
    // so a provisioner that already has that many is refused rather than starting a chain they
    // would stop short of. Terminal: the chain does not get shorter.
    const chain = await provisioningChain(deps.host.admin, deps.actor, ctx.tenantId);
    if (chain && chain.length - 1 >= PAYER_ANCESTORS_MAX) {
      return {
        status: 'failed',
        error: `this tenant sits ${chain.length - 1} provisioning levels below the tenant that pays for it, and a tenant it provisioned would sit ${chain.length}; at most ${PAYER_ANCESTORS_MAX} are allowed`,
      };
    }
    let signIn: ManagedSignIn | undefined;
    if (payload.instance.signIn) {
      const resolved = await resolveManagedSignIn(deps, ctx, payload, payload.instance.signIn);
      if ('refusal' in resolved) return resolved.refusal;
      signIn = resolved;
    }
    const { host, actor } = deps;
    const admin = host.admin;
    try {
      await admin.createTenant(actor, {
        id: tenantId,
        slug: payload.tenant.slug,
        name: payload.tenant.name,
        // Provenance (#412): stamp the MANAGER's tenant (the authoritative context the
        // host derived from the provisioning scope's directory row — the vertical never
        // asserts it), so the fleet can tell an app-provisioned tenant from a direct one.
        provisionedByTenant: ctx.tenantId,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // Both adapters fail closed on a slug owned by a DIFFERENT tenant id with this
      // phrasing — a retry can never converge, so settle terminal instead of pending.
      // The text names only the payload's own slug (#2556), so it is journaled as it is.
      if (message.includes('slugs are unique')) return { status: 'failed', error: message };
      throw e;
    }
    // After the create, which is a no-op on an existing id: the read sees whichever create won,
    // so a retry of the manager's own tenant passes and anyone else's stops before any write.
    const unmanaged = await refuseUnmanagedTenant(deps, ctx, tenantId);
    if (unmanaged) return unmanaged;
    // #2556: from here every write and call concerns the tenant being provisioned and the
    // payload vertical's deployment, neither of them the manager's, so a throw's text is withheld
    // from the manager's journal: it learns the step, and staff read the text under the reference.
    let step = 'checking its scope id';
    let hostname: string | null = null;
    let note: string | undefined;
    try {
      // A scope id is used once, and this one is the payload's.
      if (await scopeIdUsedBefore(admin, deps.scopeBackups, actor, { tenantId, scopeId, slug: payload.instance.slug, vertical: payload.instance.vertical })) {
        return { status: 'failed', result: { tenantId, scopeId }, error: scopeIdUsedRefusal(scopeId), failure: SCOPE_ID_USED_FAILURE };
      }
      step = 'granting its entitlements';
      // Granted BEFORE provisionInstance so the #310 projection carries them on day one.
      for (const grant of payload.entitlements) {
        await admin.grantEntitlement(actor, tenantId, grant.key, { plan: grant.plan });
      }
      // Past the first write, so a throw keeps its old classification (pending, retried): the
      // tenant exists, and a later pass is what finishes it.
      step = 'provisioning its scope';
      // #3625 (K-64): the tenant already has the app installed, so no retry converges: settled here, in
      // the manager's own words. The directory refuses it again in its write's unit.
      const home = await admin.homeScopeOf(actor, tenantId, payload.instance.vertical);
      if (home !== null && home !== scopeId) {
        return {
          status: 'failed',
          result: { tenantId, scopeId },
          error: `tenant '${payload.tenant.slug}' already has '${payload.instance.vertical}' installed: an app has one home scope per tenant and environment`,
        };
      }
      await host.provisionScope(actor, scopeInput);
      const created = await adoptServingForProvisioning(
        host,
        actor,
        await admin.getScopeRecord(actor, tenantId, scopeId),
        { ask: deps.askEarlierMajors },
      );
      if (typeof created === 'string') return { status: 'failed', result: { tenantId, scopeId }, error: created };
      const vertical = created ? await deps.resolveVerticalForScope(created) : undefined;
      if (!vertical) {
        return {
          status: 'failed',
          result: { tenantId, scopeId },
          error: `no deployment is bound for app '${payload.instance.vertical}'`,
        };
      }
      const activation = await activationOf(admin, actor, created!);
      // A repeated request finds an instance that may have been moved since: a delivery follows it.
      const verticalAt = followBinding({ admin, actor }, created!, vertical, deps.resolveVerticalForScope);
      step = 'collecting its stores';
      const entitlements = await admin.listEntitlements(actor, tenantId);
      // #301: a NEW tenant's first install is exactly the minting path — the stores are
      // per (tenant, target vertical), keyed by the PAYLOAD's vertical, not the manager's.
      const tenantStores = await collectTenantStoreHandles({
        host,
        actor,
        slug: payload.instance.vertical,
        tenantId,
        patchBindings: deps.patchScriptBindings,
      });
      // #473: same blob-store minting on the manager-driven provision-tenant path.
      await collectBlobStoreHandles({
        host,
        actor,
        slug: payload.instance.vertical,
        tenantId,
        patchBindings: deps.patchScriptBindings,
      });
      // A re-drain reuses the proposed ids, so it can meet a scope already in use.
      step = 'reading its owner seat';
      const established = await establishedInstall(
        vertical,
        { tenantId, scopeId, status: created?.status, app: created?.vertical, intended: payload.instance.vertical, createdAt: created?.createdAt },
        { kind: 'pass' },
        { admin, actor },
      );
      if (!established.go && 'refused' in established) return { status: 'failed', result: { tenantId, scopeId }, error: established.refused };
      // A scope left as it was was provisioned and configured before it was activated; what follows the
      // activation may still be owed.
      if (established.go) {
        // A refusal from the vertical is transient (`pending`), as is anything else thrown here.
        step = `provisioning its '${payload.instance.vertical}' instance`;
        // #1674: a re-drain reuses the proposed ids, so this can re-seat a wiped, switched-off scope.
        const ownerEmail = payload.instance.ownerEmail;
        let provisioned;
        try {
          provisioned = await reconcileThenReassert(admin, actor, created!, vertical, 'provision', (carry, opts) =>
            vertical.provisionInstance({
              tenantId,
              scopeId,
              owner: principalIdSchema.parse(payload.instance.owner),
              ...(ownerEmail ? { ownerEmail } : {}),
              slug: payload.instance.slug,
              name: payload.instance.name,
              entitlements,
              ...(tenantStores.length ? { tenantStores } : {}),
              ...carry,
            }, opts),
          );
        } catch (e) {
          // #3202: 501 is a deployment saying it cannot reserve the seat for an address. No retry
          // changes that, so it settles terminal, and the scope is never activated.
          if (ownerEmail && e instanceof ControlPlaneError && e.status === 501) {
            return { status: 'failed', result: { tenantId, scopeId }, error: ownerSeatNotReserved(payload.instance.vertical) };
          }
          throw e;
        }
        // #3202: the requester was promised a tenant nobody else can take. A deployment that predates
        // the field strips it and opens a first-sign-in window instead, answering 201 all the same, so
        // only its explicit word counts: without it the request fails and the scope stays inactive.
        if (ownerEmail && provisioned.ownerAddressReserved !== true) {
          return { status: 'failed', result: { tenantId, scopeId }, error: ownerSeatNotReserved(payload.instance.vertical) };
        }
        if (payload.config && Object.keys(payload.config).length) {
          step = `configuring its '${payload.instance.vertical}' instance`;
          try {
            const entries = Object.entries(payload.config).map(([key, value]) => ({ key, value }));
            await deliverSettings({ admin: deps.host.admin, actor: deps.actor }, tenantId, scopeId, entries,
              async (deadlineMs, mark) => (await verticalAt(mark)).configureInstance({ tenantId, scopeId, entries }, { deadlineMs: deadlineMs() }));
          } catch (e) {
            // 501 = the vertical has no live-config support — authored but not delivered,
            // the same tolerance the settings route extends. Anything else is transient.
            if (!(e instanceof ControlPlaneError && e.status === 501)) throw e;
          }
        }
      } else {
        note = established.note;
      }
      step = 'activating its scope';
      await activateSeated(admin, actor, tenantId, scopeId, activation);
      step = 'binding its hostname';
      hostname = await bindManagedTenantHostname(deps, {
        tenantId,
        scopeId,
        tenantSlug: payload.tenant.slug,
        vertical: payload.instance.vertical,
      });
      if (signIn) {
        if (!hostname) {
          return {
            status: 'failed',
            result: { tenantId, scopeId, hostname },
            error: 'no address could be bound for the tenant, so no sign-in client was registered for it',
          };
        }
        step = 'registering its sign-in client';
        const registered = await registerManagedSignIn(deps, signIn, {
          tenantId,
          scopeId,
          hostname,
          name: payload.tenant.name,
          verticalAt,
        });
        if (registered === 'unconfigurable') {
          return {
            status: 'failed',
            result: { tenantId, scopeId, hostname },
            error: `the '${payload.instance.vertical}' deployment takes no delivered configuration, so it cannot be given a sign-in client`,
          };
        }
        return {
          status: 'done',
          result: {
            tenantId,
            scopeId,
            hostname,
            signIn: { issuer: signIn.issuer, clientId: registered.clientId },
            ...(note ? { note } : {}),
            ...deliveryPathOf(ctx),
          },
        };
      }
    } catch (e) {
      const kept = withheldThrow(e, `provisioning tenant '${payload.tenant.slug}' did not complete while ${step}`, { tenantId, scopeId });
      // As for a sibling: settled, and staff read why in its row.
      return e instanceof DataNotWhereServed && e.status === 409 ? { ...kept, status: 'failed' } : kept;
    }
    return { status: 'done', result: { tenantId, scopeId, hostname, ...(note ? { note } : {}), ...deliveryPathOf(ctx) } };
  };
}

/**
 * Give a managed tenant its sign-in and its place (#3202, D-72), the platform's two writes the
 * dashboard makes for an app it installs (#1670): ensure the tenant's OIDC client at the
 * manager's team auth-server, deliver it as the scope's `substrat:auth` (beside the shared-issuer
 * marker every team auth-server's client carries, #1683), then tell the issuer, in ONE delivery,
 * the client's hostnames (`substrat:redirects:<app scope>`, #2904) and the scope's place under
 * the tenant's own key (`substrat:places:<tenant id>` = exactly this app). The redirects delivery
 * is what turns RP-initiated logout on for the client, which open DCR cannot, so a person can
 * sign out of a managed tenant and switch accounts; the dashboard cannot send it, since it pairs
 * an app with an issuer of its own tenant only. That delivery goes LAST, and the issuer applies
 * it in one transaction, so a pass that stops anywhere before it leaves no place behind.
 *
 * The client comes from the issuer's keyed ensure (`/internal/managed-client`, #3261), keyed by
 * the tenant's scope, which a retry repeats: a pass that registered the client and stopped is
 * retried onto the SAME client, with a new secret delivered in its turn, so a retried provision
 * ends with one client at the issuer, not one per attempt. The same key is what the tenant's end
 * removes it by (`managed-sign-in.ts`). An issuer deployed before the verb answers 501, which
 * throws here and leaves the request pending until the auth server is redeployed.
 *
 * Who appears under the place is not this function's to say: the vertical reports the subjects
 * bound in its scope, as this client, and the issuer keeps one only if it has itself issued to
 * this client for it. So an invited member is listed after their first sign-in, and nobody else.
 *
 * `beside` is for an app a tenant adds to others (a plugin the studio installs, D-94): its place is
 * listed by the ensure, in the issuer's own transaction, and the tenant's set is not delivered, since
 * it would drop the apps already listed and this function does not hold them.
 */
export async function registerManagedSignIn(
  deps: InstallSignInDeps,
  signIn: ManagedSignIn,
  app: { tenantId: TenantId; scopeId: ScopeId; hostname: string; name: string; verticalAt: (mark: ScopeMark | null) => Promise<VerticalClient>; beside?: boolean },
): Promise<{ clientId: string } | 'unconfigurable'> {
  const delivery = { admin: deps.host.admin, actor: deps.actor, moveWaitMs: deps.moveWaitMs };
  // The app is marked before its issuer is asked, and the issuer before the client is ensured: a repeated ensure ends
  // the secret the app holds, so while either is being moved this is refused with the app's sign-in still good.
  const client = await whileNotMoving(delivery, app.tenantId, app.scopeId, async (under) => {
    const ensured = await changeClients(delivery, signIn.tenantId, signIn.scopeId, signIn.clientAt, (issuer) =>
      issuer.ensureManagedClient({
        tenantId: signIn.tenantId,
        scopeId: signIn.scopeId,
        appTenantId: app.tenantId,
        appScopeId: app.scopeId,
        hostname: app.hostname,
        clientName: app.name,
        ...(app.beside ? { place: app.name } : {}),
      }));
    const delivered = [
      { key: AUTH_CONFIG_KEY, value: JSON.stringify({ mode: 'oidc', issuer: signIn.issuer, clientId: ensured.clientId, clientSecret: ensured.clientSecret }) },
      { key: SHARED_ISSUER_CONFIG_KEY, value: 'true' },
    ];
    try {
      await deliverSettings({ ...delivery, under }, app.tenantId, app.scopeId, delivered, async (deadlineMs, mark) =>
        (await app.verticalAt(mark)).configureInstance({ tenantId: app.tenantId, scopeId: app.scopeId, entries: delivered }, { deadlineMs: deadlineMs() }));
    } catch (e) {
      // 501 = a deployment with no live configuration: no retry gives it a sign-in, and the request
      // settles failed. The client just ensured would then be listed by nothing and removed by
      // nothing short of a reap, so it goes now; if that fails too, the tenant's reap removes it.
      if (e instanceof ControlPlaneError && e.status === 501) {
        await changeClients(delivery, signIn.tenantId, signIn.scopeId, signIn.clientAt, (issuer) =>
          issuer.removeManagedClient({ tenantId: signIn.tenantId, scopeId: signIn.scopeId, appTenantId: app.tenantId, appScopeId: app.scopeId }))
          .catch(() => undefined);
        return 'unconfigurable' as const;
      }
      throw e;
    }
    return ensured;
  });
  if (client === 'unconfigurable') return client;
  const place = placeRegistration.parse({ appScopeId: app.scopeId, clientId: client.clientId, hostname: app.hostname, name: app.name });
  await whileNotMoving(delivery, signIn.tenantId, signIn.scopeId, async (under) => {
    // Every hostname the scope actively answers on, as the dashboard's redirects pass sends them.
    const bound = await deps.host.admin.listHostnames(deps.actor, { scopeId: app.scopeId, status: 'active' });
    // The primary first, so the cap the issuer accepts never drops the one the client was registered for.
    const others = [...new Set(bound.map((h) => h.hostname.toLowerCase()))].filter((h) => h !== app.hostname).sort();
    const hostnames = [app.hostname, ...others].slice(0, MAX_CLIENT_REDIRECT_HOSTNAMES);
    const redirects = clientRedirects.parse({ clientId: client.clientId, hostnames });
    const entries = [
      { key: `${CLIENT_REDIRECTS_CONFIG_PREFIX}${app.scopeId}`, value: JSON.stringify(redirects) },
      ...(app.beside ? [] : [{ key: `${PLACES_CONFIG_PREFIX}${app.tenantId}`, value: JSON.stringify([place]) }]),
    ];
    await deliverSettings({ ...delivery, under }, signIn.tenantId, signIn.scopeId, entries, async (deadlineMs, mark) =>
      (await signIn.clientAt(mark)).configureInstance({ tenantId: signIn.tenantId, scopeId: signIn.scopeId, entries }, { deadlineMs: deadlineMs() }));
  });
  return { clientId: client.clientId };
}

/** The refusal a manager reads when the target vertical cannot reserve the owner seat (#3202). */
const ownerSeatNotReserved = (vertical: string): string =>
  `the '${vertical}' deployment did not reserve the owner seat for instance.ownerEmail — ` +
  'it predates the field or its provision hook drops it, so the tenant was not activated';

/**
 * Bind a managed tenant's default hostname (#3202): `<tenant>-<vertical>.global.<domain>`, the
 * shape a dashboard install's `<app>-<team>` takes, canonical and active on the vertical's primary
 * surface, with every other declared surface at `<label>-<surface>` beside it. A name another
 * scope holds is passed over for the same name tailed with the scope's id; a label too long for
 * DNS is never tried. A retry finds the name an earlier pass bound and keeps it, so the drain's
 * at-least-once delivery binds one name. Null when no domain is configured or every candidate is
 * taken, which leaves the tenant without an address rather than failing a provision that
 * otherwise completed. Any other refusal throws, and the request is retried. A plugin the studio
 * installs is given its address here too (D-94).
 */
export async function bindManagedTenantHostname(
  deps: InstallSignInDeps,
  input: { tenantId: TenantId; scopeId: ScopeId; tenantSlug: string; vertical: string },
): Promise<string | null> {
  const { host, actor, hostnameDomain } = deps;
  if (!hostnameDomain) return null;
  const suffix = `global.${hostnameDomain}`;
  const declared = (await host.admin.listVerticals(actor)).find((v) => v.slug === input.vertical)?.surfaces ?? [];
  // The dashboard's rule: `app` keeps the clean name, else the first declared surface, else `app`.
  const primary = declared.find((s) => s.name === 'app')?.name ?? declared[0]?.name ?? 'app';
  const bound = await host.admin.listHostnames(actor, { scopeId: input.scopeId });
  const bind = async (hostname: string, surface: string) => {
    await host.admin.bindHostname(actor, { hostname, tenantId: input.tenantId, scopeId: input.scopeId, surface, region: null, canonical: true });
    await host.admin.setHostnameStatus(actor, hostname, 'active');
  };
  // A name an earlier pass bound is kept, and its activation finished: that pass may have stopped
  // between the bind and the status flip, and a pending name does not route. Only names under the
  // platform suffix are flipped; a custom domain on a surface has its own issuance path.
  const finish = async (h: (typeof bound)[number]) => {
    if (h.status !== 'active') await host.admin.setHostnameStatus(actor, h.hostname, 'active');
  };
  const ours = bound.filter((h) => h.canonical && h.hostname.endsWith(`.${suffix}`));
  const kept = ours.find((h) => h.surface === primary);
  let label: string | null = kept?.hostname.split('.')[0] ?? null;
  if (kept) await finish(kept);
  if (label === null) {
    const base = `${input.tenantSlug}-${bareSlug(input.vertical)}`;
    for (const candidate of [base, `${base}-${input.scopeId.slice(-6).toLowerCase()}`]) {
      if (candidate.length > 63) continue;
      try {
        await bind(`${candidate}.${suffix}`, primary);
      } catch (e) {
        if (errorCodeOf(e) === 'conflict') continue;
        throw e;
      }
      label = candidate;
      break;
    }
  }
  if (label === null) return null;
  for (const s of declared) {
    if (s.name === primary) continue;
    const earlier = ours.find((h) => h.surface === s.name);
    if (earlier) {
      await finish(earlier).catch(() => {});
      continue;
    }
    if (bound.some((h) => h.surface === s.name)) continue;
    // Best-effort, as at a dashboard install: a taken secondary name never costs the tenant its address.
    await bind(`${label}-${s.name}.${suffix}`, s.name).catch(() => {});
  }
  return `${label}.${suffix}`;
}

/**
 * The `set-entitlements` platform-request handler (#412): reconcile a managed tenant's
 * grants to the payload's TARGET set, bounded both ways by the manager's declared SKU
 * universe — grant what the target names, revoke any declared key absent from it — then
 * re-project into the tenant's auth scope via the vertical's idempotent reconcile
 * (entitlements re-gathered authoritative + identity links, exactly as the repair route,
 * #310/#406; the vertical-side projection is a full replace, so a downgrade revokes
 * cleanly). Keys OUTSIDE the declared universe are never touched, so a platform-granted
 * entitlement (e.g. the tenant's own product SKU) survives any manager reconcile.
 */
export interface ConnectorDispatchDeps {
  host: ScopeHost;
  /**
   * The provider's handler — the SAME closure a self-host registers in-process
   * (e.g. `scriveConnector({...})`). The connector does not fork for hosting; only
   * the host running it changes.
   */
  connector: ConnectorHandler;
  /**
   * #3530 step 6: the provider's dispatch held to the drained scope's OWN connection, run for the scope
   * of a named environment given connections of its own (`connections: 'own'`). Absent, such a scope's
   * routed event of this provider is refused and never handed to `connector`, which opens the tenant's
   * connection, production's. An install is handed `connector` alone, as before.
   */
  ownConnector?: ConnectorHandler;
  /** Per-request egress timeout for this provider. Default 30s, the registration default. */
  timeoutMs?: number;
}

/** #3530 step 6: why a first-party connector's routed event from an environment was not sent. */
export const ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL =
  "this provider's dispatch opens the tenant's connection, which is production's, and an environment never uses the tenant's";

/**
 * The `connector:<provider>` platform-request handler (#574 phase 3) — the outbound half
 * of the platform-run connector pass. A CP-less vertical's host routed one connector
 * delivery here as an intent; this executes it with platform authority: open the tenant's
 * connection from THIS directory, egress to the provider, mint the webhook token, write
 * the dispatch ledger — all inside the connector's own closure via `host.dispatchConnector`
 * — and the drain settles the intent from the outcome. Registered once per provider the
 * platform operates, exactly as its sweepers are.
 *
 * A thrown handler (provider unreachable, no live connection yet) settles `pending` and
 * retries on later drains up to the attempt ceiling; the connector's dispatch ledger makes
 * those retries idempotent. An event whose kernel-stamped tenant/scope disagree with the
 * drained scope's is terminal: intents ride the scope's own spine table, so the drained
 * scope is the proven origin and a mismatched payload can only be a forgery or a bug.
 */
export function connectorDispatchHandler(deps: ConnectorDispatchDeps): PlatformRequestHandler {
  return async (ctx, request) => {
    const payload = connectorDispatchPayload.parse(request.payload);
    if (payload.event.tenantId !== ctx.tenantId || payload.event.scopeId !== ctx.scopeId) {
      return {
        status: 'failed',
        error:
          `routed event ${payload.event.id} is stamped (${payload.event.tenantId}, ${payload.event.scopeId}), ` +
          `which is not the drained scope (${ctx.tenantId}, ${ctx.scopeId})`,
      };
    }
    // #3530 step 6: an install (and a caller that does not say) dispatches as it always did. Any other
    // scope the drain let through is an environment given connections of its own, and is handed the
    // dispatch held to those; a scope reaching none is refused here too, should a caller hand it one.
    const reach = ctx.connections ?? 'all';
    const own = reach === 'own';
    const handler = reach === 'all' ? deps.connector : own ? deps.ownConnector : undefined;
    if (!handler) {
      return {
        status: 'failed',
        error: own ? ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL : INERT_SCOPE_REASON,
        failure: { origin: 'platform', code: 'precondition_failed', permission: null },
      };
    }
    try {
      await deps.host.dispatchConnector(
        ctx.tenantId,
        ctx.scopeId,
        handler,
        payload.event,
        deps.timeoutMs === undefined ? undefined : { timeoutMs: deps.timeoutMs },
      );
    } catch (e) {
      // #3377: another call holds the state this delivery's connector call carries (a reconcile of the same
      // signing instance, say). Nothing was read, sent or written, so it is no attempt: deferred, it runs on
      // a later pass once the lease clears, and never spends the attempt that would settle it failed.
      if (e instanceof CarriedStateBusy) return { status: 'deferred' };
      // An environment's refusal (a connection not its own) is final: no later pass makes the tenant's
      // its own. Production's keeps the path below unchanged.
      if (own && isConnectorRefusal(e)) {
        return {
          status: 'failed',
          error: e.message ?? 'refused',
          failure: { origin: 'platform', code: 'precondition_failed', permission: null },
        };
      }
      // #618: a non-retryable 4xx will be refused identically on attempt 101, so it settles
      // terminal here rather than falling to the drain's blanket catch and retrying for a
      // fortnight. Terminality is asked of the STATUS alone (`isTerminalDispatchFailure`) —
      // our own refusal is as final as the provider's, and that part was never wrong.
      //
      // #841: WHO refused is a different question, and conflating the two is what put
      // "the provider will refuse identically" under a `permission denied: protocol:read`
      // that the provider never saw. The attribution is journaled as a value, and the
      // sentence beside it is written in the voice of whoever actually refused.
      if (isTerminalDispatchFailure(e)) {
        const failure = attributeFailure(e);
        // `connector:scrive` → `scrive`; the intent kind is the only provider name in scope here.
        const provider = request.kind.startsWith(CONNECTOR_DISPATCH_KIND_PREFIX)
          ? request.kind.slice(CONNECTOR_DISPATCH_KIND_PREFIX.length)
          : 'the provider';
        return {
          status: 'failed',
          error: `${e instanceof Error ? e.message : String(e)} — ${terminalFailureNote(failure, provider)}`,
          failure,
        };
      }
      throw e; // transient (5xx, timeout, rate limit, no live connection yet) — drain retries
    }
    return {
      status: 'done',
      result: { eventId: payload.event.id, ...(ctx.deliveryPath === undefined ? {} : { deliveryPath: ctx.deliveryPath }) },
    };
  };
}

export function setEntitlementsHandler(deps: ManagedTenantDeps): PlatformRequestHandler {
  return async (ctx, request) => {
    const payload = setEntitlementsPayload.parse(request.payload);
    const admitted = await admitManager(deps, ctx, payload.entitlements.map((e) => e.key));
    if ('refusal' in admitted) return admitted.refusal;
    const { actor } = deps;
    const admin = deps.host.admin;
    const tenantId = tenantIdSchema.parse(payload.tenantId);
    const scopeId = scopeIdSchema.parse(payload.authScopeId);
    const unmanaged = await refuseUnmanagedTenant(deps, ctx, tenantId);
    if (unmanaged) return unmanaged;
    const scope = await admin.getScopeRecord(actor, tenantId, scopeId);
    if (!scope) {
      return { status: 'failed', error: `unknown scope for tenant: (${tenantId}, ${scopeId})` };
    }
    // #2556: the writes and the reconcile concern the managed tenant and its scope's deployment,
    // neither of them the manager's, so a throw's text is withheld from the manager's journal.
    let step = 'reconciling its entitlements';
    try {
      const target = new Map(payload.entitlements.map((e) => [e.key, e.plan]));
      for (const key of admitted.revocable) {
        if (target.has(key)) {
          await admin.grantEntitlement(actor, tenantId, key, { plan: target.get(key) });
        } else {
          await admin.revokeEntitlement(actor, tenantId, key);
        }
      }
      const vertical = await deps.resolveVerticalForScope(scope);
      if (!vertical) {
        // Named by the payload's own ids, not by what the managed tenant's scope runs (#2556).
        return { status: 'failed', error: `no deployment is bound for scope ${scopeId} of tenant ${tenantId}` };
      }
      step = 'gathering what its instance is reconciled with';
      const entitlements = await admin.listEntitlements(actor, tenantId);
      const identityLinks = (await admin.listIdentityLinks(actor, tenantId)).map(
        ({ tenantId: _tenantId, ...link }) => link,
      );
      // #592: every reconcile re-delivers the tenant's live connection grants, whoever
      // triggered it — this drain-side reconcile must not silently wipe or omit them.
      const grantRecords = await admin.listConnectionGrants(actor, tenantId);
      const connectionGrants = connectionGrantsForScope(grantRecords, scope.vertical, scopeId);
      const connectionEntityGrants = connectionEntityGrantsForScope(grantRecords, scope.vertical, scopeId); // #4857
      // #687: sealing keys ride every reconcile too, for the same reason grants do — a
      // drain-side reconcile must not leave a scope unable to seal to a connector it could
      // seal to a moment ago.
      const connectionKeys = scope.vertical
        ? await admin.connectionSealingKeys(tenantId, scope.vertical, scopeId)
        : [];
      // A refusal from the vertical is transient (`pending`), as is anything else thrown here.
      step = 'reconciling its instance';
      await reconcileThenReassert(admin, actor, scope, vertical, 'reconcile', (carry) =>
        vertical.reconcileInstance({
          tenantId,
          scopeId,
          entitlements,
          identityLinks,
          connectionGrants,
          connectionEntityGrants,
          connectionKeys,
          ...carry,
        }),
      );
    } catch (e) {
      return withheldThrow(e, `setting the entitlements of tenant ${tenantId} did not complete while ${step}`);
    }
    return { status: 'done', result: { tenantId, plan: payload.plan, ...deliveryPathOf(ctx) } };
  };
}

/**
 * `model-usage` (#1054): a vertical's model host produced one `ModelUsageLine` and raised
 * it as an intent; this records it in the platform's ledger (meter 3). Two refusals are
 * terminal rather than retried: a payload that is not a line, and a line whose
 * attribution names a tenant or scope other than the one being drained — the platform
 * knows (tenant, scope, vertical) inherently from the DO it read, and a vertical does not
 * get to bill another. The vertical is stamped rather than compared: a host labels a line
 * with its package name, the directory knows the scope by its slug, and the two never
 * match, so the comparison refused every hosted line. Idempotent on the intent id, so a
 * replay settles `done` with `recorded: false` instead of writing twice.
 */
/**
 * #1232: land a CP-less pass's batched schedule outcomes in `_substrat_sweep_runs`.
 * The payload carries NO tenant/scope/vertical — identity is proven by the scope the
 * intent physically lives in (the model-usage rule), so nothing in it can mislabel
 * its origin. `kind`/`unit` are derived here, never trusted. The write is idempotent
 * on (request.id, kind, unit), so a replayed drain — a settle lost in transport, a
 * partial batch re-run — writes nothing twice. `kind` is in that key because the two
 * unit namespaces below meet (#1572): a schedule named like an event type its scope
 * expects freshness on derives the same unit, in the same batch.
 */
export function sweepRunsHandler(deps: { host: ScopeHost }): PlatformRequestHandler {
  return async (ctx, request) => {
    const parsed = sweepRunsPayload.safeParse(request.payload);
    if (!parsed.success) {
      return { status: 'failed', error: `sweep-runs payload is malformed: ${parsed.error.message}` };
    }
    // A scope on an older package reports every schedule that was not due as `skipped`, with no reason,
    // every pass. That says nothing (the row only proves the sweeper reached the scope), so it is
    // dropped here unless it is the pulse a current scope sends (`schedulePulseDue`). A `skipped`
    // schedule row with a reason (switched off, held, deferred) and every freshness row stay.
    let pulsed = false;
    const entries = parsed.data.entries.filter((e) => {
      if (e.kind !== 'schedule' || e.outcome !== 'skipped' || e.error) return true;
      if (pulsed || !schedulePulseDue(Date.parse(e.at))) return false;
      pulsed = true;
      return true;
    });
    for (const entry of entries) {
      // The identity field follows the kind (payload superRefine guarantees it):
      // a schedule entry names its operation, a freshness entry its event type —
      // and unit derives here, never trusted from the wire.
      const unit =
        entry.kind === 'freshness'
          ? `${ctx.scopeId}:${entry.eventType}`
          : `${ctx.scopeId}:${entry.operation}`;
      await deps.host.admin.recordSweepRun({
        kind: entry.kind,
        unit,
        outcome: entry.outcome,
        tenantId: ctx.tenantId,
        scopeId: ctx.scopeId,
        vertical: ctx.vertical,
        // The pass's own version identity when the sweeper knew it; the scope's
        // bound-at-drain version otherwise — the documented approximation.
        version: parsed.data.version ?? ctx.versionId ?? null,
        // Normalized per kind as the belt under the payload's parse-time braces:
        // the read contract documents these columns null outside their kind.
        operation: entry.kind === 'schedule' ? (entry.operation ?? null) : null,
        eventType: entry.kind === 'freshness' ? (entry.eventType ?? null) : null,
        observedAt: entry.kind === 'freshness' ? (entry.observedAt ?? null) : null,
        error: entry.error ?? null,
        elapsedMs: entry.elapsedMs ?? null,
        at: entry.at,
        requestId: request.id,
      });
    }
    // A script's whole liveness pulse rides in one report (`pulses`): held per scope, never as rows. The
    // host judges which of them are this script's own; a host that cannot hold them leaves them unrecorded.
    let held = 0;
    const pulses = parsed.data.pulses;
    if (pulses && pulses.length > 0 && deps.host.admin.recordSweepPulses) {
      const at = parsed.data.entries.reduce((a, e) => (e.at > a ? e.at : a), '');
      held = (await deps.host.admin.recordSweepPulses({ carrierScopeId: ctx.scopeId, vertical: ctx.vertical ?? null, version: parsed.data.version ?? ctx.versionId ?? null, at, requestedAt: request.requestedAt, pulses })).held;
    }
    // #3473: the drain's own trigger while the app runs broker-live, as a connector delivery records it.
    return {
      status: 'done',
      result: { recorded: entries.length, ...(pulses ? { pulsed: held } : {}), ...(ctx.deliveryPath === undefined ? {} : { deliveryPath: ctx.deliveryPath }) },
    };
  };
}

/**
 * #3322: whether the gateway backstop already counted the scope-day this line's call falls on. A call
 * that started before midnight and finished after it may sit on either day in the gateway's count, so
 * both are asked. Each backstop line sits at its day's last millisecond (`modelBackstopAt`), so the
 * read is of that one instant, never of a day's lines.
 */
async function backstopCounted(host: ScopeHost, actor: PlatformActorId, line: ModelUsageLine): Promise<boolean> {
  const finished = Date.parse(line.at);
  const days = new Set([new Date(finished - line.elapsedMs).toISOString().slice(0, 10), line.at.slice(0, 10)]);
  for (const day of days) {
    const since = modelBackstopAt(day);
    const until = new Date(Date.parse(since) + 1).toISOString();
    const entries = await host.admin.listModelUsage(actor, {
      tenantId: line.attribution.tenant,
      scopeId: line.attribution.scope,
      since,
      until,
      limit: 50,
    });
    // Any model, not the line's own: one model may reach the ledger and the gateway under two spellings.
    const scopeDay = modelBackstopRequestId(day, line.attribution.tenant, line.attribution.scope, '');
    if (entries.some((e) => e.requestId.startsWith(scopeDay))) return true;
  }
  return false;
}

export function modelUsageHandler(deps: {
  host: ScopeHost;
  /** D-88's serving ceiling (#3186): run for the line's tenant once the line is recorded. Must not throw. */
  afterUsage?: (tenantId: TenantId) => Promise<void>;
  /**
   * #3322: the gateway backstop is on (`MODEL_USAGE_BACKSTOP=on`), so a scope-day the reconciliation
   * pass already counted from AI Gateway is not counted again by a line that drains after it. The
   * actor is whom the ledger read runs as. Absent: every line is recorded, as before.
   */
  backstop?: { actor: PlatformActorId };
}): PlatformRequestHandler {
  return async (ctx, request) => {
    const parsed = modelUsageLine.safeParse(request.payload);
    if (!parsed.success) {
      return { status: 'failed', error: `model-usage payload is not a usage line: ${parsed.error.message}` };
    }
    const { attribution } = parsed.data;
    if (attribution.tenant !== ctx.tenantId || attribution.scope !== ctx.scopeId) {
      return {
        status: 'failed',
        error:
          `usage line is attributed to (${attribution.tenant}, ${attribution.scope}), ` +
          `which is not the drained scope (${ctx.tenantId}, ${ctx.scopeId})`,
      };
    }
    const line = { ...parsed.data, attribution: { ...attribution, vertical: ctx.vertical } };
    if (deps.backstop && (await backstopCounted(deps.host, deps.backstop.actor, line))) {
      return {
        status: 'done',
        result: {
          recorded: false,
          backstopped: true,
          model: line.model,
          listUsd: line.listUsd,
          ...(ctx.deliveryPath === undefined ? {} : { deliveryPath: ctx.deliveryPath }),
        },
      };
    }
    const { recorded } = await deps.host.admin.recordModelUsage({ requestId: request.id, line });
    if (recorded && deps.afterUsage) await deps.afterUsage(attribution.tenant);
    // #3473: the drain's own trigger while the app runs broker-live, as a sweep-runs landing records it.
    return {
      status: 'done',
      result: {
        recorded,
        model: line.model,
        listUsd: line.listUsd,
        ...(ctx.deliveryPath === undefined ? {} : { deliveryPath: ctx.deliveryPath }),
      },
    };
  };
}
