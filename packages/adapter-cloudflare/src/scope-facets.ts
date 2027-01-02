/**
 * Track B (broker RFC §6, #3466): what the scope supervisor and the scope class in facet mode
 * share, and the two fences between a scope as it runs today and a scope as a facet.
 *
 * Imports nothing from `scope-do.ts`, so the scope class can call the rollback fence without a
 * cycle, and the supervisor can read the same names.
 *
 * **Nothing here moves data.** A facet's SQLite is separate from the storage a scope object holds
 * today (D-70), so an existing scope's rows stay where they are. The fences make that safe in both
 * directions, and the move itself is parked (RFC §6.6, `docs/architecture/scope-facets.md`):
 *
 * - **Forward fence.** A supervisor woken on an object whose own storage holds a scope's data (it ran
 *   as a scope before facets) refuses every call. Facet mode admits new scopes only. Serving such an
 *   object from an empty facet would answer as if the scope had no rows.
 * - **Rollback fence.** A supervisor that serves an object writes `SUPERVISOR_MARKER_TABLE` into the
 *   object's own storage before its first call into the facet. The scope class running as an object
 *   (today's default) refuses to construct on storage carrying that marker. Rolling a script back to
 *   the default class would otherwise answer from the object's empty storage while the scope's rows
 *   sit in the facet, and a provision there would split one scope into two.
 */
import type { ControlPlaneRpcMethod } from './control-plane-object.js';
import type { ScopeAlarmWork, ScopePurgeAnswer } from './scope-sweeper-do.js';
import type { ScopeWorkCount } from './scope-work.js';
import type { WakeAnswer, WakeKick } from './scope-wake.js';
import { tableExists } from './table-exists.js';

/**
 * The table a supervisor keeps in its object's own storage, and the marker the rollback fence reads.
 * Never in a facet's storage, never in the spine a module can see: the supervisor's database is not
 * the scope's.
 */
export const SUPERVISOR_MARKER_TABLE = '_substrat_supervisor';

/**
 * The tables whose rows mean a scope object holds data — the scope class's own `holdsData` set,
 * which `scope-do.ts` reads from here. A table that exists but is empty means an object woke and
 * made its spine, and nothing more: no row to lose.
 */
export const HOLDS_DATA_TABLES = ['_substrat_migrations', '_substrat_tuples', '_substrat_outbox', '_substrat_schedule_state'] as const;

/** What the forward fence answers with. A class, so a caller can tell it from an operation's own error. */
export class ScopeFacetFenced extends Error {
  override readonly name = 'ScopeFacetFenced';
}

/** What the rollback fence throws from the scope class's constructor. */
export class ScopeSupervisedFenced extends Error {
  override readonly name = 'ScopeSupervisedFenced';
}

/** The narrow storage read both fences need: synchronous SQL over the object's own database. */
interface FenceStorage {
  readonly sql: { exec(query: string, ...params: unknown[]): { toArray(): unknown[] } };
}

function hasTable(storage: FenceStorage, name: string): boolean {
  return tableExists(storage.sql, name);
}

/** Does this object's own storage hold a scope's rows (the forward fence's question)? */
export function holdsScopeData(storage: FenceStorage): boolean {
  return HOLDS_DATA_TABLES.some(
    (table) => hasTable(storage, table) && storage.sql.exec(`SELECT 1 FROM ${table} LIMIT 1`).toArray().length > 0,
  );
}

/** Has a supervisor served this object (the rollback fence's question)? */
export function servedBySupervisor(storage: FenceStorage): boolean {
  return hasTable(storage, SUPERVISOR_MARKER_TABLE);
}

/**
 * The rollback fence, run by the scope class as an object before it creates any table of its own.
 * Read-only: one `sqlite_master` lookup per wake, and on an object no supervisor ever served it
 * finds nothing and changes nothing.
 */
export function assertNotSupervised(storage: FenceStorage): void {
  if (servedBySupervisor(storage)) {
    throw new ScopeSupervisedFenced(
      'this scope runs as a facet: its rows are in the facet, not in this object. The scope class ' +
        'will not serve it as an object, which would answer from empty storage. Serve it through ' +
        'the scope supervisor again; moving a scope out of its facet is not built',
    );
  }
}

/**
 * The header a live subscriber names the last event it heard with, so a socket opened again after
 * a reset, a deploy or a dropped connection resumes from there rather than from now. Read by the
 * supervisor only; the scope as an object keeps its own rule (the poll is the floor).
 */
export const LIVE_RESUME_HEADER = 'x-substrat-live-since';

/**
 * What the supervisor tells the facet about each socket it holds: the socket's tag, the
 * subscription the facet admitted, and the last event this socket's walk has passed.
 */
export interface SupervisedLiveSocket {
  readonly sid: string;
  readonly attachment: unknown;
  readonly cursor: string;
}

/** The facet's answer to a catch-up pass: each socket's new cursor, and whether rows remain. */
export interface LiveCatchUp {
  readonly cursors: Record<string, string>;
  readonly behind: boolean;
}

/** A subscription request as the supervisor hands it to the facet: plain values, no `Request` object. */
export interface LiveAdmitRequest {
  readonly url: string;
  readonly headers: [string, string][];
}

/** The facet's answer to an admission: a refusal, or the subscription to hold and where it starts. */
export type LiveAdmission =
  | {
      readonly admitted: false;
      /** The refusal, as plain values: rebuilt into a `Response` by the supervisor. */
      readonly status: number;
      readonly headers: [string, string][];
      readonly body: string;
    }
  | { readonly admitted: true; readonly subscription: Record<string, unknown>; readonly cursor: string };

/** What one forwarded call returns besides its value: a wake the facet asked for, and its tenant. */
export interface SupervisedReply<T = unknown> {
  readonly value: T;
  /** The earliest instant (epoch ms) the facet asked to be woken at during the call, or null. */
  readonly wakeAt: number | null;
  /** The tenant the facet's scope was provisioned for, once it has been. */
  readonly tenant: string | null;
  /** The call named a route a later rollback or move has touched this facet since: nothing ran. */
  readonly moved?: true;
  /**
   * #4361 row 9 (RFC live-client §9): with signals for reads on, which writes the facet has seen, as
   * `<start>:<count>`: an id drawn when the facet started, and every write since. The supervisor holds
   * the signal sockets and runs a pass when this moved. Absent, or a call that failed, and a pass is
   * due: a missing mark means unknown, never unchanged.
   */
  readonly writes?: string;
  /**
   * The facet arms before it writes (`ScopePlatformCall.arm`) in a call sent without the supervisor's pre-arm.
   * Absent from older facet code, which is then sent unarmed only the calls that never write (`SUPERVISED_READS`).
   */
  readonly arms?: true;
  /**
   * The call was sent without the pre-arm, and this facet cannot arm before a write: nothing ran. Arm, and ask
   * again. Older facet code answers it to the first such call after it starts.
   */
  readonly cold?: true;
}

/** A signal socket the supervisor holds, as it hands it to the facet: its tag and the state kept with it. */
export interface SupervisedReadsSocket {
  readonly sid: string;
  /** The socket's attachment (`SocketState` in `read-signals.ts`), as the facet last wrote it. */
  readonly state: unknown;
}

/** What the facet decided for one signal socket: the state to keep, the frames to send, and a close. */
export interface ReadsSocketTurn {
  /** The state to keep with the socket, or null to leave it as it is. */
  readonly state: unknown;
  /** Frames to send, in order (`ScopeSignal`, as JSON). */
  readonly frames: string[];
  /** Close the socket after sending, with this code and reason. */
  readonly close?: { readonly code: number; readonly reason: string };
}

/** The facet's answer to a signal socket's handshake: a refusal, or the state to keep with the new socket. */
export type ReadsAdmission =
  | {
      readonly admitted: false;
      readonly status: number;
      readonly headers: [string, string][];
      readonly body: string;
    }
  | {
      readonly admitted: true;
      readonly state: unknown;
      /** How many signal sockets one person may hold on this scope. */
      readonly perPerson: number;
      /** The wait before a pass (`passEveryMs`, or longer after a costly pass). */
      readonly passMs: number;
    };

/** The facet's answer to one message on a signal socket. */
export interface ReadsMessageAnswer extends ReadsSocketTurn {
  /** A pass is due. */
  readonly pass: boolean;
  readonly passMs: number;
}

/** The facet's answer to a pass over every signal socket the supervisor holds. */
export interface ReadsPassAnswer {
  readonly turns: Record<string, ReadsSocketTurn>;
  /** The facet's write mark when the pass began (`SupervisedReply.writes`). */
  readonly writes: string;
  /** Some watch could not be decided: another pass is due. */
  readonly again: boolean;
  readonly passMs: number;
}

/**
 * The platform's switches a supervised call carries (#3466): what the scope class reads from its env
 * as an object, read here from the supervisor's env and passed with every call, since a facet's env is
 * empty. Each is what the object would read; absent, the path is off, as it is in every environment
 * today.
 */
export interface ScopePlatformSwitches {
  /** `SUBSTRAT_DELIVERY_BROKER` is bound: the scope hands its commits off (K-74). */
  readonly broker: boolean;
  /** `SUBSTRAT_DELIVERY_HANDOFF`. */
  readonly deliveryHandoff?: string;
  /** `SUBSTRAT_PURGE_DUE` (#3540). */
  readonly purgeDue?: string;
  /** `SUBSTRAT_CADENCE_DUE` (K-69, #3540). */
  readonly cadenceDue?: string;
  /**
   * `SUBSTRAT_EXECUTOR_FIRST_DUE` (K-69, K-74). A facet's alarm is its supervisor's, and it makes the
   * facet's retries and first attempts through the sweeper (`ScopePlatformHandle.sweep`'s `work`).
   */
  readonly executorFirstDue?: string;
  /** `SUBSTRAT_PASS_RECORDS` (D-85). */
  readonly passRecords?: string;
  /** `SUBSTRAT_INTENT_CAPS` (B18). */
  readonly intentCaps?: string;
  /** #4361 row 9: `SUBSTRAT_READ_SIGNALS=on`, signals for reads, whose sockets the supervisor holds. */
  readonly readSignals?: boolean;
  /** `SWEEPER` is bound: the due alarm has a sweeper to ask. */
  readonly sweeper: boolean;
  /**
   * K-69: no sweeper is bound and the bundle registers the app's own host, so the scope's alarm has all of
   * its recurring work and the scope visits itself (`scope-self-visit.ts`). It stands for the three due
   * switches above, which say what a sweeper leaves to the alarm.
   */
  readonly selfDue?: boolean;
  /** The scope may ask for its own drains (K-69): the drain door is bound (K-58), or both halves of the older ask are set. */
  readonly wake: boolean;
  /**
   * `CONTROL_PLANE` is bound: a permission check in a scope whose permission source is still the
   * control plane reads the directory, through the supervisor (`ScopePlatformHandle.directory`),
   * as the object reads it over RPC. Absent, the facet reads its local projection, as it always did.
   */
  readonly directory?: boolean;
  /**
   * `SUBSTRAT_SCOPE_WORK` is bound (#3316): the facet counts each invocation's rows as the object
   * does, and hands each count to the supervisor (`ScopePlatformHandle.scopeWork`), which writes the
   * point. Absent, nothing is counted, as for an object with no dataset.
   */
  readonly scopeWork?: boolean;
  /**
   * K-63: the app takes its people from another app, and the supervisor was given the read of the
   * platform's profile copy (`ScopeSupervisorOptions.personProfiles`): `ctx.personProfile` asks for it
   * (`ScopePlatformHandle.personProfile`). Absent, it answers null, as for an object given no reader.
   */
  readonly personProfiles?: boolean;
}

/**
 * What a facet may ask its supervisor for, during a call (#3466, broker RFC §6.2: "only references
 * the supervisor passes with the call"). Every method is pinned by the supervisor to the scope it
 * serves: the tenant it pinned from the platform's own call and the scope its object is named for. A
 * call naming anything else is refused. The platform secret stays in the supervisor, which makes the
 * K-69 kick itself; the facet gets the answer.
 */
export interface ScopePlatformHandle {
  /** K-69: the scope's kick to the control plane (`kickControlPlane`), made by the supervisor. */
  kick(body: WakeKick, timeoutMs?: number): Promise<WakeAnswer | null>;
  /**
   * K-74: one call on this scope's own broker, `(tenant, app, environment)`. The environment is
   * pinned too: only the one the control plane last confirmed in its answer to the supervisor's own
   * kick, whatever the facet passes, and none until a kick has confirmed one (production's from the
   * start only in a standalone script: one that hands off on every commit,
   * `SUBSTRAT_DELIVERY_HANDOFF=always`, with no managed configuration, neither a control-plane origin
   * nor the platform credential).
   */
  broker(environment: string | undefined, method: ScopeBrokerMethod, args: unknown[]): Promise<unknown>;
  /**
   * #3540: the sweeper's run of this scope's due work (`runScopeDue`), or of its purges alone. `work`
   * (K-69, K-74): its executor retries and first attempts, and its freshness checks, which a facet has
   * no host of its own to run; the answer says what the sweeper took (`retriesTaken`, `freshnessTaken`).
   */
  sweep(tenantId: string, scopeId: string, schedules: boolean, work?: ScopeAlarmWork): Promise<ScopePurgeAnswer>;
  /**
   * The scope's own read of the directory a permission check makes (`ControlPlaneReader`): one of
   * `SCOPE_DIRECTORY_METHODS`, whose first argument is the tenant, pinned like every other request,
   * so a facet reads its own tenant's tuples, roles and entitlements and no other's. The answer is
   * the directory's own, unchanged.
   */
  directory(method: ScopeDirectoryMethod, args: unknown[]): Promise<unknown>;
  /**
   * #3316: one invocation's count of rows, as the facet's meter took it. The supervisor writes the
   * point and stamps who ran it from its own pins and env (the tenant it pinned, the app, the scope
   * and object, the release and the deployment kind); the facet names only the origin, the entry,
   * the trigger and the counts, and a count of any other shape is refused.
   */
  scopeWork(count: ScopeWorkCount): Promise<void>;
  /**
   * K-63: the platform's profile copy of one person, as `ctx.personProfile` reads it in the object form.
   * The person is all a facet names: the tenant and the scope are the supervisor's own, and so is where
   * the copy is kept. The answer holds the contract's fields and no other the store may have.
   */
  personProfile(principal: string): Promise<unknown>;
}

/**
 * The directory reads a scope's permission check makes; every one names the tenant first. Each is on
 * the directory's written RPC surface (`CONTROL_PLANE_RPC_METHODS`, #3971), which the line below holds
 * at compile time.
 */
export const SCOPE_DIRECTORY_METHODS = ['tenantTuples', 'getRole', 'listEntitlements'] as const;
export type ScopeDirectoryMethod = (typeof SCOPE_DIRECTORY_METHODS)[number];
void (null as unknown as OnDirectorySurface<Exclude<ScopeDirectoryMethod, ControlPlaneRpcMethod>>);
/** Holds when `T` is `never`: a directory read not on the directory's written surface names itself. */
type OnDirectorySurface<T extends never> = T;

/** The broker methods a scope calls; the broker's staff reads are not among them. */
export const SCOPE_BROKER_METHODS = ['marks', 'handOff', 'eraseSubject'] as const;
export type ScopeBrokerMethod = (typeof SCOPE_BROKER_METHODS)[number];

/** What a supervised call carries besides its arguments: the switches, and the handle when any is on. */
export interface ScopePlatformCall {
  readonly switches: ScopePlatformSwitches;
  readonly handle?: ScopePlatformHandle;
  /**
   * K-69: the supervisor's alarm as it stood before this call's pre-arm (null: none set), so a pass's
   * arm in the facet can tell a lost or late alarm as the object form does. Absent: not judged.
   */
  readonly alarmAt?: number | null;
  /**
   * Given to a call the supervisor sent without arming its alarm first (`supervisedCall`'s `unarmed`): arms it
   * and answers once the alarm is durable. The facet awaits it before the call's first write, so what commits
   * is under an alarm as if the supervisor had armed first, and a call that writes nothing costs no alarm.
   */
  arm?: () => Promise<void>;
}

/** The two calls the facet makes back to the supervisor while it fans out. */
export interface LiveSocketsHandle {
  liveSend(sid: string, frame: string): void;
  liveClose(sid: string, code: number, reason: string): void;
}

/**
 * The scope class's methods a supervisor does not forward as RPC: the ones it answers itself
 * (`fetch`, `alarm`, the socket handlers) and the facet-only entry points it calls by name.
 */
export const SUPERVISOR_OWNED = [
  'constructor',
  'fetch',
  'alarm',
  'webSocketMessage',
  'webSocketClose',
  'webSocketError',
  'supervisedCall',
  'liveAdmit',
  'liveCatchUp',
  'readsAdmit',
  'readsMessage',
  'readsPass',
] as const;

export type SupervisorOwnedMethod = (typeof SUPERVISOR_OWNED)[number];

export const SUPERVISOR_OWNED_METHODS: ReadonlySet<string> = new Set(SUPERVISOR_OWNED);

/**
 * The scope class's RPC surface, which a supervisor forwards and a facet's `supervisedCall` answers:
 * every PUBLIC method of the class but the ones the supervisor answers itself, written out (#3466).
 *
 * Written, never read off the prototype: a method TypeScript marks `private` is still a function on
 * the prototype at run time, so a prototype read forwarded every internal helper of the class (a
 * dump's staging and loading steps, module registration, the import apply) to whoever held the
 * supervisor. The scope class holds this list to its public surface in both directions at compile
 * time (`scopeClass` in `scope-do.ts`): a private name cannot be listed, and a public method added
 * to the class fails the typecheck until it is listed here or named in `SUPERVISOR_OWNED`.
 */
export const SCOPE_RPC_METHODS = [
  'migrate', 'retryMigrations', 'migrationAttemptsOnInstance', 'migrationFailure', 'databaseSize',
  'attachmentBytes', 'appliedMigrations', 'undrainedEventsRead', 'undrainedEvents', 'exportedEventsRead',
  'importStateRead', 'servesTenant', 'seatsTenant', 'databaseSizeIfHeld', 'attachmentBytesIfHeld',
  'facetEventsIfHeld', 'eventEffectsIfHeld', 'invocationEventsIfHeld', 'deadLettersIfHeld',
  'lifecycleFlowIfHeld', 'operationSeriesIfHeld', 'eventCauseIfHeld', 'entityHistoryIfHeld',
  'appliedMigrationsIfHeld', 'migrationBookmarksIfHeld', 'introspectTablesIfHeld', 'introspectTableIfHeld',
  'introspectQueryIfHeld', 'undrainedEventsReadIfHeld', 'redrainCountIfHeld', 'admission', 'importApply',
  'importPushed', 'markEventsDrained', 'pruneDrainedEvents', 'pruneDrainedEventsReporting', 'acknowledgeOutboxPruneReport', 'pruneDrainedEventsCompared', 'takeOutboxPruneHandOff', 'redrainEvents', 'redrainCount', 'facetEvents',
  'entityHistory', 'eventCause', 'eventEffects', 'invocationEvents', 'deadLetters', 'lifecycleFlow',
  'operationSeries', 'migrationBookmarks', 'rewindToBookmark', 'listConnectionGrants', 'writeTuple',
  'writeTupleAndAuditIntent', 'writeRoleTupleUnlessRemoved', 'seatTuple', 'seatTuples', 'seatTuplesFor', 'applyContractBindingsFor', 'grantEntityShape',
  'grantEntityShapeAndAuditIntent', 'grantEntityShapeOnce', 'grantEntityShapeUnheld',
  'topUpEntityGrantShapes', 'hasEffectiveRoleGrantFor', 'revokeTuple', 'revokeTupleAndAuditIntent', 'writeConnectionKey', 'revokeConnectionKey', 'convergeConnectionEntityKeys', 'invoke', 'invokeApprovedProcess', 'invokeReadOnly', 'readTogether',
  'applyDeliveryMode', 'intentDeliveryState', 'eventLakeState', 'attachmentAdd',
  'attachmentAddReply', 'attachmentList', 'attachmentRedeemUploadLinkReply', 'orphanAttachmentsReply',
  'orphanSweepLicenceReply', 'sweepFenceFacts', 'uploadLinkInspectReply', 'downloadLinkResolveReply',
  'storeProofRedeemReply', 'storeProofConfirmReply', 'sourceReadRedeemReply', 'sourceReadSettleReply', 'sourceUploadRedeemReply', 'sourceUploadSettleReply', 'attachmentListReply', 'attachmentAuthorize', 'attachmentAuthorizeReply',
  'systemAttachmentAuthorize', 'systemAttachmentAuthorizeReply', 'attachmentRemove', 'attachmentRemoveReply',
  'systemAttachmentRemove', 'systemAttachmentRemoveReply', 'systemAttachmentAddReply',
  'attachmentCheckWriteReply', 'attachmentSearch', 'attachmentTextSource', 'attachmentTextRecord',
  'attachmentTextBackfillStart', 'attachmentTextBackfillBatch', 'attachmentTextRecheckPage',
  'attachmentTextRequeueUnsupported', 'capabilityAttachmentList', 'capabilityAttachmentOpen',
  'capabilityAttachmentSearch', 'capabilityAttachmentRefuseWrite', 'systemScheduleState', 'systemDoorState',
  'hasSystemGrant', 'writeSystemGrant', 'writeSystemGrantAndAuditIntent', 'switchSystemSchedules',
  'importCursorMove', 'switchPeer', 'peerDoorState', 'peerCovers', 'canAssignFor',
  'assignScopeRoleBoundedFor', 'scopeRoleHoldersFor', 'changeScopeRoleBoundedFor', 'reservedRoleRefusalFor',
  'reservedRoleRefusalHere', 'reservedGrantRefusalFor', 'reservedShapeRefusalFor', 'roleStateHere',
  'reservationHere', 'reservedAmong', 'refuseUnlessServed', 'revokeScopeRolesBoundedFor', 'applyScopeMembershipFor', 'scopeMembershipStateFor', 'systemGrantsStatus', 'rewindProbe',
  'switchHoldToken', 'switchHoldOn', 'switchHoldClaim', 'switchHoldJoin', 'switchHoldYoungestMs',
  'switchHoldArm', 'switchHoldDrop', 'switchHoldsAll', 'switchHoldsRead', 'switchHoldClaims', 'switchHoldRelease',
  'principalHoldings', 'peerGrantsStatus', 'exchangeCapability', 'exchangeBecomeLinkById',
  'mintBecomeCapabilityBoundedFor', 'mintBindLinkBoundedFor', 'unbindEntityHolderBoundedFor',
  'becomeLinkStatesFor', 'revokeBecomeCapabilityFor', 'mintBecomeCapability',
  'mintBecomeCapabilityAndAuditIntent', 'revokeCapabilityAsPlatform', 'listCapabilities', 'runPurgeSweep',
  'dueScheduleGate', 'scheduleLastRun', 'claimScheduleRun', 'releaseScheduleRun', 'freshnessProbe', 'freshnessByAlarm', 'recordScheduleRun', 'jobRunStartOrJoin',
  'jobRunById', 'processRunStatus', 'appProcessRunStatus', 'jobRunInsert', 'jobRunsDue', 'jobRunsDueKeys', 'jobRunList', 'jobRunPatch', 'jobRunClaim',
  'jobRunMiss', 'processStepCheck', 'jobRunBegin', 'jobStepBegin', 'jobStepRow', 'jobStepRecord', 'jobCommitPass',
  'jobPassOpen', 'jobPassList', 'jobLivePasses', 'jobPassSlot', 'jobSlotsRelease', 'jobPassEgress', 'fixScopeTypeReply', 'fixScopeParentReply', 'scopeTypeHere', 'pendingExecutorDeliveries', 'isCopy',
  'isCleanRoomCopy', 'worldBuildOpenedAt', 'openWorldBuild', 'closeWorldBuild', 'lifecycle', 'setLifecycle', 'markCopy', 'noteServed', 'claimWireNonce', 'clearCopyMark',
  'pendingExecutorEvents', 'recordExecutorAttempt', 'claimExecutorAttempt', 'releaseExecutorAttempt', 'executorAttempts', 'pendingPlatformRequests', 'pendingPlatformRequestPage', 'pendingPlatformRequestById',
  'platformRequestHistory', 'settlePlatformRequest', 'settlePlatformRequestWithEvent',
  'routeExecutorEventToPlatform', 'retryPlatformRequest', 'retryExecutorDelivery', 'enqueueSweepRuns',
  'executorDeadLetters', 'executorOwed', 'introspectTables', 'introspectTable', 'introspectTableReply', 'introspectQuery',
  'introspectQueryReply', 'listDenials', 'listRefusals', 'summarizeDenials', 'stageOwedErasures', 'exportDump', 'exportDumpPage',
  'estimateDump', 'exportDumpChanges', 'endDumpCapture', 'exportDumpStamped', 'unreadableIndexesHere', 'importDump',
  'importDumpChecked', 'importDumpJudged', 'importDumpProjected', 'commitStagedDumpJudged', 'stageDumpPage',
  'stageDumpChanges', 'applyLoadedChanges', 'takeLoadedAttachmentText', 'commitStagedDumpChecked', 'loadStagedStep', 'discardStagedDump', 'keptCopy', 'releaseKeptCopy',
  'discardKeptCopy', 'loadMarker', 'wipeCarried', 'destroyStorage', 'redactSubject', 'readSubject', 'readSubjectPlatform',
  'setPermissionSource', 'applyProjectionReply', 'applyJudgedProjectionReply', 'applyProjection',
  'resolveProjectedIdentity', 'moveCheck', 'exportAttachmentTextPage', 'takeAttachmentTextPage', 'exportAttachmentTextPlatform', 'takeAttachmentTextPlatform', 'exportDumpPagePlatform', 'exportDumpChangesPlatform', 'stageDumpPagePlatform', 'stageDumpChangesPlatform', 'commitStagedDumpCheckedPlatform', 'commitStagedDumpJudgedPlatform', 'loadMarkerPlatform', 'moveSealPlatform', 'wipeCarriedPlatform', 'keptCopyPlatform', 'releaseKeptCopyPlatform', 'discardStagedDumpPlatform', 'endDumpCapturePlatform', 'revokeEntityGrantPlatform', 'revokeCapabilityPlatform', 'switchSystemSchedulesPlatform', 'changeScopeRoleBoundedPlatform', 'revokeScopeRolesBoundedPlatform', 'revokeScopeRolePlatform', 'systemGrantsStatusPlatform', 'peerGrantsStatusPlatform', 'markCopyPlatform', 'clearCopyMarkPlatform', 'markEventsDrainedPlatform', 'redrainEventsPlatform', 'retryPlatformRequestPlatform', 'retryExecutorDeliveryPlatform', 'settlePlatformRequestPlatform', 'settlePlatformRequestWithEventPlatform', 'writeConnectionKeyPlatform', 'revokeConnectionKeyPlatform', 'importCursorMovePlatform', 'scopeWorkState', 'takeScopeWorkState', 'scopeClassHere', 'serveCall', 'serveSigned', 'setScopeClassHere', 'beginSupervisedHere', 'requestFacetMove', 'introspectTablesIfHeldPlatform', 'introspectTableIfHeldPlatform', 'introspectQueryIfHeldPlatform', 'entityHistoryIfHeldPlatform', 'appliedMigrationsIfHeldPlatform', 'databaseSizeIfHeldPlatform', 'migrationBookmarksIfHeldPlatform', 'eventEffectsIfHeldPlatform', 'deadLettersIfHeldPlatform', 'undrainedEventsReadIfHeldPlatform', 'invocationEventsIfHeldPlatform', 'eventCauseIfHeldPlatform', 'facetEventsIfHeldPlatform', 'lifecycleFlowIfHeldPlatform', 'operationSeriesIfHeldPlatform',
  'facetMoveState', 'withdrawFacetMove', 'requestFacetRollback', 'withdrawFacetRollback', 'leftCopyRead', 'emptyLeftCopy', 'fenceRollback', 'facetRollbackRequested', 'claimScopeTransition', 'releaseScopeTransition', 'noteFacetCopy', 'wipeFacetCopy',
  'noteObjectCopy', 'noteFacetRollback', 'facetRollbackCopy', 'wipeObjectCopy', 'noteKeptCopy', 'holdCalls', 'releaseCalls',
] as const;

export type ScopeRpcMethod = (typeof SCOPE_RPC_METHODS)[number];

/**
 * #3466: where each listed method takes the tenant the platform's host resolved for the call, by
 * argument position. On a scope with no pin yet, a directory read made inside such a call is answered
 * for that tenant (the supervisor's per-call tenant), as an invocation's is. Every listed method
 * with a `TenantId` parameter is here, except those whose tenant is what they judge
 * (`SCOPE_TENANT_QUESTIONS`). A type check beside the scope class holds the table to the class both
 * ways: each position is a `TenantId`, and no other listed method takes one. A tenant typed as a plain
 * string is outside it, as the four that read or write only the scope's own rows do
 * (`applyProjection`, `hasEffectiveRoleGrantFor`, `topUpEntityGrantShapes`, `resolveProjectedIdentity`).
 */
export const SCOPE_CALL_TENANT_ARG = {
  admission: 0,
  applyContractBindingsFor: 0,
  applyScopeMembershipFor: 0,
  scopeMembershipStateFor: 0,
  applyDeliveryMode: 0,
  assignScopeRoleBoundedFor: 0,
  attachmentAdd: 2,
  attachmentAddReply: 2,
  attachmentAuthorize: 3,
  attachmentAuthorizeReply: 3,
  attachmentCheckWriteReply: 2,
  attachmentList: 2,
  attachmentListReply: 2,
  attachmentRedeemUploadLinkReply: 2,
  attachmentRemove: 2,
  attachmentRemoveReply: 2,
  attachmentSearch: 3,
  becomeLinkStatesFor: 0,
  canAssignFor: 0,
  capabilityAttachmentList: 2,
  capabilityAttachmentOpen: 2,
  capabilityAttachmentRefuseWrite: 1,
  capabilityAttachmentSearch: 3,
  changeScopeRoleBoundedFor: 0,
  changeScopeRoleBoundedPlatform: 0,
  downloadLinkResolveReply: 2,
  dueScheduleGate: 1,
  exchangeBecomeLinkById: 1,
  exchangeCapability: 1,
  exportedEventsRead: 1,
  importApply: 1,
  importPushed: 1,
  invoke: 3,
  invokeApprovedProcess: 3,
  invokeReadOnly: 3,
  mintBecomeCapabilityBoundedFor: 0,
  mintBindLinkBoundedFor: 0,
  orphanAttachmentsReply: 2,
  orphanSweepLicenceReply: 3,
  peerCovers: 0,
  principalHoldings: 1,
  processRunStatus: 1,
  appProcessRunStatus: 2,
  processStepCheck: 1,
  readTogether: 1,
  reservedRoleRefusalFor: 0,
  revokeBecomeCapabilityFor: 0,
  revokeScopeRolesBoundedFor: 0,
  revokeScopeRolesBoundedPlatform: 0,
  roleStateHere: 0,
  runPurgeSweep: 1,
  seatTuplesFor: 0,
  settlePlatformRequestWithEvent: 0,
  settlePlatformRequestWithEventPlatform: 0,
  systemAttachmentAddReply: 2,
  systemAttachmentAuthorize: 2,
  systemAttachmentAuthorizeReply: 2,
  systemAttachmentRemove: 2,
  systemAttachmentRemoveReply: 2,
  unbindEntityHolderBoundedFor: 0,
  uploadLinkInspectReply: 1,
} as const satisfies Partial<Record<ScopeRpcMethod, number>>;

/**
 * The listed methods whose tenant is what they judge, never the call's own tenant: whether this scope
 * serves or seats it, and the tenant a lifecycle was delivered for, held against the scope's receipt.
 */
export const SCOPE_TENANT_QUESTIONS = ['servesTenant', 'seatsTenant', 'setLifecycle'] as const satisfies readonly ScopeRpcMethod[];

/** `SCOPE_RPC_METHODS`, for a lookup. */
export const SCOPE_RPC: ReadonlySet<string> = new Set(SCOPE_RPC_METHODS);

/**
 * What a facet answers for a method it does not have: the supervisor reads it to tell a scope's code that
 * predates a method from any other failure of the call (`scope-supervisor-do.ts`).
 */
export const noForwardedMethod = (method: string): string => `scope facet: no forwarded method '${method}'`;
