/**
 * The platform's `/internal/*` surface, authored ONCE.
 *
 * Every sandbox-clean vertical (Meridian, Manyfold, ticket0, and every pushed install) has to
 * answer the same control-plane contract: provision a scope, reconcile a locked-out one,
 * introspect its tables, run the read-only SQL console, drain platform-requests, snapshot
 * / delete / export / restore / bookmark / rewind its storage, upsert its per-instance
 * config. Before this package each vertical HAND-COPIED those ~14 routes plus a Hono
 * `onError` into its own `worker.ts`, and the copies drifted: route sets disagreed
 * (12 / 13 / 14) and two of four workers shipped WITHOUT the error handler — so a thrown
 * `/internal/restore` surfaced as the Workers runtime's bare `Internal Server Error`
 * instead of a readable `{ error }` the control plane could relay (issue #510).
 *
 * `mountPlatformSurface` mounts the whole contract — and the error envelope — in one call.
 * The generic routes are pure host delegations owned entirely here; the three flavored
 * ones (provision / reconcile / configure) keep their gate, parse, and response envelope
 * here and take only a vertical-supplied hook. A vertical that forgets to mount it has no
 * `/internal/provision` and fails to provision loudly (first deploy, scenario test) — so
 * the surface is self-enforcing, not convention.
 *
 * The scope host is taken STRUCTURALLY (`VerticalScopeHost`), so this package depends on
 * neither `adapter-cloudflare` nor any concrete host — no dependency cycle, and a future
 * adapter satisfies the same interface.
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { classifyError, messageOf, problemOf, refuse, refuseStatus, scopeMovedProblem, withRequestIdMember, type ErrorClassification } from './errors.js';
import { externalInput, externalJson } from './wire.js';
import { invocationStampOf, requestIdOf, writePlatformCallLine } from './invocation-log.js';
import {
  type CarriedAway,
  type RoleState,
  type KeptCopy,
  type LoadMarker,
  MOVE_SEAL_MAX_MS,
  type MoveSealAnswer,
  type MoveSealCall,
  ATTACHMENT_TEXT_TAKE_MAX_ROWS,
  type AttachmentTextCarryPage,
  type AttachmentTextCarryRow,
  type CopyRestoreFence,
  type InvokeOptions,
  type EmittedReport,
  type AppliedMigration,
  type SwitchedOff,
  type UndrainedEvents,
  undrainedReadOf,
  UNDRAINED_MAX_OFFSET,
  pruneInputOf,
  type ScopeRoleHolder,
  type SubjectRedactionCounts,
  type OrphanSweepReport,
  type OrphanSweepRequest,
  type ByteBody,
  type SizedByteStream,
  isSizedByteStream,
  knownLengthInit,
  type ScopeStub,
  type PersonScopeOptions,
  brokerName,
  loadedFromScopeNote,
  OWED_ERASURE_STAGE_MAX,
  type StoredMailMode,
} from '@substrat-run/kernel';
import type { DelegatedRefusal } from '@substrat-run/vertical-auth/people';
import { assertPlatformCall, PlatformCallError } from '@substrat-run/contracts/wire-auth';
import {
  wirePersonActor,
  wireStateOf,
  wireVerifiedCallerOf,
  WIRE_PLATFORM_CALL_ONLY_PATHS,
  WIRE_PLATFORM_CALL_ONLY_PREFIXES,
  WIRE_PLATFORM_KEYS_VAR,
  WIRE_ROUTER_KEYS_VAR,
  WIRE_STATE_VAR,
  type WireVerifiedCaller,
} from '@substrat-run/contracts/wire-signing';
import { platformSweeperOf, registerScopeSweepHost } from './scope-sweep-host.js';
import { isVerticalConnectors, mountConnectorCalls, type VerticalConnectors } from './connectors.js';
import {
  z,
  PROBLEM_CONTENT_TYPE,
  scopeLineage,
  type ScopeLineage,
  scopeId as scopeIdOf,
  scopeDumpSample,
  tenantId as tenantIdOf,
  STAFF_READ_PATH,
  STAFF_READS_LIST_PATH,
  hiddenQueryRefusal,
  scopeQueryParams,
  type ScopeQueryParams,
  principalId as principalIdOf,
  connectionId as connectionIdOf,
  permissionKey as permissionKeyOf,
  moduleId as moduleIdOf,
  switchedOffInUnit,
  visibility,
  instant,
  entitlementGrant,
  projectedConnectionGrant,
  contractBindingTo,
  contractBindingsApplied,
  projectedConnectionKey,
  projectedIdentityLink,
  ownerSeat,
  ownerClaimLink,
  coverage,
  coverageRefusal,
  type Coverage,
  memberInviteLink,
  memberRemoval,
  scopeMembers,
  type MemberInviteLink,
  platformActorId,
  type PlatformActorId,
  ownerTransferPair,
  distinctOwnerTransfer,
  ownerTransferRecord,
  ownerTransferAbandon,
  platformRequestFilter,
  denialFilter,
  capabilityFilterQuery,
  BECOME_LINK_STATES_MAX_IDS,
  capabilityId,
  becomeLinkState,
  type BoundedBecomeMint,
  type BoundedBecomeRevoke,
  type BecomeLinkState,
  type CapabilityId,
  type PrincipalBecomeCapabilityInput,
  type CapabilityFilter,
  type CapabilityPage,
  type CapabilityRecord,
  capabilityRevokeAnswer,
  capabilityRevokeRequest,
  entityGrantRevokeAnswer,
  entityGrantRevokeRequest,
  roleSeatTakeBack,
  roleSeatTakeBackInput,
  roleSeats,
  type RoleSeatHolder,
  type EntityGrantRevokeRequest,
  type DenialFilter,
  type DenialSummary,
  type PermissionDenial,
  platformRequestId,
  platformRequestStatus,
  platformRequestFailure,
  platformOutcomeEvent,
  readScopeTableInput,
  entityHistoryInput,
  eventFacetInput,
  eventCauseInput,
  eventEffectsInput,
  invocationEventsInput,
  deadLettersInput,
  lifecycleFlowInput,
  operationSeriesShape,
  operationSeriesWindow,
  type EntityHistoryInput,
  type EventFacetInput,
  type EventCauseInput,
  type EventEffectsInput,
  type EffectsTree,
  type InvocationEventsInput,
  type InvocationEvents,
  type DeadLettersInput,
  type DeadLetter,
  type LifecycleFlowInput,
  type LifecycleFlowResult,
  type OperationSeriesInput,
  type OperationSeriesResult,
  type CauseChain,
  type EventFacetResult,
  type HistoryEntry,
  type Page,
  queryScopeInput,
  scopeDumpObject,
  errorCodeOf,
  PARENT_REQUEST_ID_HEADER,
  PEER_CALL_HOLD_HEADER,
  PEER_CALL_QUEUED,
  PEER_CALL_QUEUED_HEADER,
  type ProcessRunStatus,
  PEER_CALL_HOLD_QUERY,
  peerCommandRefusedMessage,
  PEER_CALL_ONE_OWNER,
  PEER_CALL_PLACED_HEADER,
  PEER_CALL_PLACED_QUEUE,
  PEER_CALL_OWNER_HEADER,
  TRACEPARENT_HEADER,
  type ScopeId,
  type TenantId,
  type PrincipalId,
  type ConnectionId,
  type PermissionKey,
  entityRef,
  type EntityRef,
  type Visibility,
  type RoleDefinition,
  type ScopeDumpTable,
  type ModuleObjectsRecord,
  type ScopeDumpChange,
  type ScopeDumpChanges,
  type ScopeDumpPage,
  type ScopeDumpPageTable,
  type ScopeDumpSample,
  type ScopeCopyEstimate,
  type ScopeTable,
  type ScopeQueryResult,
  type EntitlementGrant,
  type ProjectedConnectionGrant,
  type ProjectedConnectionKey,
  type ProjectedIdentityLink,
  type OwnerClaimLink,
  type OwnerTransferRecord,
  type OwnerTransferResult,
  type PlatformRequestEntry,
  type PlatformRequestPage,
  type PlatformRequestFilter,
  type PlatformRequestId,
  type PlatformRequestStatus,
  type PlatformRequestFailure,
  type PlatformOutcomeEvent,
  type ModuleId,
  type SystemSwitchOutcome,
  scopeLifecycle,
  type LifecycleDelivery,
  type ScopeLifecycle,
  type PeerGrantsEntry,
  type SystemScheduleEntry,
  verticalCaller,
  verticalSlug as verticalSlugOf,
  PEER_CLIENT_OPERATION,
  peerClientAnswer,
  peerOnBehalf,
  substratError,
  type PeerClientAnswer,
  type PeerSwitchOutcome,
  type VerticalCaller,
  exportReadInput,
  importBatch,
  importCursorMoveAt,
  type ImportCursorMoveAt,
  type ImportCursorMoved,
  type ExportReadInput,
  type ExportedBatch,
  type ImportBatch,
  type ImportResult,
  type ImportState,
  CONNECTOR_ATTACHMENT_META_HEADER,
  CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES,
  CONNECTOR_ATTACHMENT_META_MAX_BYTES,
  CONNECTOR_ATTACHMENT_MULTIPART_ENVELOPE_BYTES,
  CONNECTOR_ATTACHMENT_RECORD_HEADER,
  CONNECTOR_ATTACHMENT_STREAM_MAX_BYTES,
  connectorAttachmentBodyRefusal,
  connectorAttachmentBufferedRefusal,
  connectorAttachmentMetaBytes,
  connectorAttachmentMetaRefusal,
  connectorAttachmentSizeRefusal,
  LOAD_STAMP_HEADER,
  RUNNING_VERSION_HEADER,
  WRITE_REVISION_HEADER,
  entityGrantShape,
  ATTACHMENT_FIELD_MAX,
  attachmentRecord,
  attachmentUploadFields,
  type AttachmentRecord,
  type EntityGrantShape,
  PERSONAS_PATH,
  SEED_WORLD_PATH,
  personasBody,
  seedWorldBody,
  seededPersonas,
  type SeedWorldBody,
  SERVICE_ACCOUNTS_PATH,
  SERVICE_ACCOUNTS_CARRY_PATH,
  serviceAccountsBody,
  serviceAccountsAnswer,
  carryServiceAccountsBody,
  carriedServiceAccounts,
  type ServiceAccounts,
  type CarryServiceAccountsBody,
  type CarriedServiceAccounts,
  type SeededPersona,
  type SubjectReadPage,
  type SubjectReadRequest,
  BROKER_RELAY_PATH,
  DOOR_HANDS_SIGNED_KEY,
  SUPERVISOR_SIGNED_PEER_VAR,
  SUPERVISOR_SIGNED_PLATFORM_VAR,
  SUPERVISOR_SIGNED_RELAY_VAR,
  facetMoveRequested,
  facetMoveState,
  facetMoveWithdrawn,
  switchHolds,
  type SwitchHolds,
  facetRolledBack,
  type FacetMoveRequested,
  type FacetMoveStateWire,
  type FacetMoveWithdrawn,
  facetRollbackRequested,
  facetRollbackWithdrawn,
  type FacetRollbackRequested,
  type FacetRollbackWithdrawn,
  signedPlatformProofOf,
  signedRelayProofOf,
  supervisorSignedRelayOn,
  type SignedPlatformProof,
  type SignedRelayProof,
  PLATFORM_BROKER_BINDING,
  BROKER_DEAD_LETTERS_PATH,
  BROKER_DEAD_LETTER_RESEND_PATH,
  BROKER_DEAD_LETTER_DISCARD_PATH,
  BROKER_QUEUE_PATH,
  BROKER_RECEIVER_RESUME_PATH,
  BROKER_SEND_NOW_PATH,
  brokerResumeRequest,
  brokerSendNowRequest,
  brokerDeadLetterActionRequest,
  brokerDeadLettersRequest,
  brokerQueueRequest,
  queueOnTheWire,
  queueView,
  environmentName,
  deadLetterView,
  relayAnswer,
  relayEnvelope,
  SCOPE_DUE_HOST_KEY,
  type RelayAnswer,
  type RelayEnvelope,
  personErasure,
  personErasureRequest,
  personLogins,
  personLoginsRequest,
  PERSON_LOGINS_MAX,
  type PersonErasure,
  STORE_PROOF_CONFIRM_PATH,
  storeProofConfirmBody,
  SOURCE_READ_REDEEM_PATH,
  SOURCE_READ_SETTLE_PATH,
  sourceReadRedeemBody,
  sourceReadSettleBody,
  type SourceReadRedeemBody,
  type SourceReadRedeemed,
  type SourceReadSettleBody,
  SOURCE_UPLOAD_REDEEM_PATH,
  SOURCE_UPLOAD_SETTLE_PATH,
  sourceUploadRedeemBody,
  sourceUploadSettleBody,
  type SourceUploadRedeemBody,
  type SourceUploadRedeemed,
  type SourceUploadSettleBody,
  PLATFORM_CALLED_CONTRACTS,
  SCOPE_DUMP_PAGE_MAX_BYTES,
  jsonTables,
  scopeDumpRows,
  scopeMovingOf,
  pluginSetting,
  scopePlugin,
  type ScopePlugin,
  pluginsInstalledIn,
} from '@substrat-run/contracts';
import { pluginHere, pluginRecord, type PluginScopeVerbs } from './plugin-inside.js';

/** What a load in this deployment answers (`restoreScopeLocal`, `restoreStagedScopeLocal`). */
export interface LocalLoadResult {
  tables: number;
  switchedOff?: SwitchedOff[];
  rolesProjected?: true;
  moduleObjects?: ModuleObjectsRecord;
  /** What the load let through under `acceptSchemaLoss`, and why. A host built before it never says. */
  schemaRecord?: { reason?: string; unknown: readonly string[]; skipped: readonly string[]; unknownViews: readonly string[]; lacking: readonly string[] };
  /** How many subjects the platform sent as owed: present whenever it sent the field, so the platform
   *  can tell a deployment that took them from one built before it could. */
  erasuresOwed?: number;
  /** How many of them the load had brought anything back of, erased again before the scope served. */
  erasuresReapplied?: number;
  /** Erasing them again failed: the scope answers no call until it is done. */
  erasureIncomplete?: true;
  /** Why erasing them again failed, as the error's code or class, never its message. */
  erasureFailure?: string;
}

/**
 * The slice of the scope host the platform surface delegates to. Structural on purpose:
 * this package names behaviour, never the concrete `CloudflareScopeHost`. Every method
 * here is one the sandbox-clean host already exports (the `…Local` CP-less halves plus
 * the introspection + platform-request reads).
 */
export interface VerticalScopeHost {
  /**
   * #3466, Track B row 25: this host as it serves one door call of the control plane's, handing a
   * scope's supervisor the control plane's proof of it. Where it is absent, the door's calls carry none.
   */
  withPlatformProof?(proof: SignedPlatformProof | null): VerticalScopeHost;
  /** D-84: this host for the scopes of one plugin it holds, `<app>@<major>`. Absent: a host built before plugins ran inside an app. */
  forPlugin?(plugin: string): VerticalScopeHost & PluginScopeVerbs;
  /** Delivered connector grants, read where the target scope is served. */
  connectionGrantsInScope?(tenantId: TenantId, scopeId: ScopeId): Promise<ProjectedConnectionGrant[]>;

  /** Redact the scope-side data in this deployment before the coordinator destroys the key. */
  redactSubjectLocal?(scopeId: ScopeId, subjectId: string): Promise<SubjectRedactionCounts>;
  /** One page of what a scope in this deployment holds about one data subject (D-74). Writes nothing. */
  readSubjectLocal?(scopeId: ScopeId, subjectId: string, page?: SubjectReadRequest): Promise<SubjectReadPage>;
  /**
   * #3466: hand a relayed message, as the door received it, to the supervisor of the scope the router
   * resolved, which verifies the router's signature itself before its broker takes it. Only the
   * relay door calls it, and only while `SUBSTRAT_SUPERVISOR_SIGNED_RELAY` is `on`.
   */
  relaySignedLocal?(scopeId: ScopeId, proof: SignedRelayProof): Promise<RelayAnswer>;
  provisionScopeLocal(input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    owner: PrincipalId;
    roles: RoleDefinition[];
    ownerRoleKey: string;
    entitlements?: EntitlementGrant[];
    identityLinks?: ProjectedIdentityLink[];
    connectionGrants?: ProjectedConnectionGrant[];
    connectionEntityGrants?: ProjectedConnectionGrant[];
    connectionKeys?: ProjectedConnectionKey[];
    /**
     * #1742: the modules the platform's record holds switched OFF on this scope, switched off
     * again inside the provision's own unit, after the seat. A host built before it ignores the
     * field and answers `void`, and the platform's re-assert after the call covers it.
     */
    switchedOff?: ModuleId[];
    /** #1823: of `switchedOff`, the modules held only by a tenant-level grant, which this
     *  deployment has no directory to read — held for the in-unit OFF all the same. */
    tenantHeld?: ModuleId[];
    /** #2029: the peers the platform's record holds OFF here, switched off in the same unit; and
     *  (#2030) of those, the ones held only by a tenant-level grant. A host built before them
     *  ignores both, and the platform's re-assert after the call covers them. */
    switchedOffPeers?: string[];
    tenantHeldPeers?: string[];
    /** #2045: each recorded-off subject's fence, by tuple subject. A host built before it ignores it. */
    switchFences?: Record<string, string>;
    /** #2071: the declared entity-grant shapes, each holder topped up to the shape as it is now,
     *  and (#2082) a key a shape declares `retired` taken back from each holder. A host built
     *  before it ignores the field, and the next host that reads it catches up. */
    entityGrants?: readonly EntityGrantShape[];
    /** #2993 part 3: the scope's declared type, fixed at its first provision; absent keeps the one held. */
    scopeType?: string;
    /** #2995: the scope's parent, when the platform provisions it as a child; fixed once, absent keeps the one held. */
    parentScopeId?: ScopeId;
    /** App contracts step 5b: the directory's live contract bindings to this scope. The host writes
     *  their bound markers, tombstones every other, and seats each bound contract's offered keys.
     *  Absent leaves the markers as they are. A host built before it ignores the field and answers none. */
    contractBindings?: readonly z.infer<typeof contractBindingTo>[];
    /** The caller's word that the scope exists: the host refuses (`conflict`) where it holds nothing of it,
     *  rather than provision it empty. A host built before it ignores the field and provisions. */
    existing?: boolean;
  }): Promise<void | {
    /** #2993 part 3: the type the scope holds, when the call named one or it is not `home` (#4137, what a
     *  reconcile tells the `onProvision` hook). A host built before it answers none. */
    scopeType?: string;
    /** #2995: the parent the scope holds, whether or not the call named it (#4137). A host built before it answers none. */
    parentScopeId?: string;
    switchedOff?: SwitchedOff[];
    /** #2185: with `entityGrants`, how many shapes' retirements the reconcile left open (0: all
     *  finished). The hosted host (`adapter-cloudflare`) counts them; one built before it answers none,
     *  and the platform counts them not finished. */
    retirementsLeftOpen?: number;
    /** #2184: with `entityGrants`, every type the scope has ever bound (`shape-bound`). One built
     *  before it answers none, and the platform judges the scope as possibly having bound every
     *  table-held bootstrap shape of its version. */
    boundShapeTypes?: string[];
    /** #2430: delivered connection grants not seated because they name a key reserved to a system
     *  principal here, reported rather than failing the provision. A host built before it seats them. */
    skippedConnectionGrants?: { connectionId: string; permission: string }[];
    /** App contracts step 5b: with `contractBindings`, the markers written new and tombstoned. */
    contractBindings?: { bound: number; unbound: number };
  }>;
  /**
   * #2263: the ownerless reconcile — seat what this deployment's code declares (schedule grants,
   * peer keys, the delivered connection grants) and re-apply the recorded-off positions in the
   * same unit, and nothing else: no owner seat, no projection but a refresh of the entitlements
   * of a scope that already enforces them (#3721), no entity-grant shapes. Only a scope
   * already provisioned for `tenantId`. Optional: a host built before it leaves `/internal/reconcile`
   * answering 501 for a vertical that keeps no owner of record, as it always did.
   */
  /**
   * D-83: the host applies a `peerCap` handed to `seatScopeLocal` and keeps it in the scope, bounding
   * every later check. Without it `/internal/environment-seat` refuses before anything is seated.
   */
  readonly appliesPeerCap?: true;
  seatScopeLocal?(input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    connectionGrants?: ProjectedConnectionGrant[];
    connectionEntityGrants?: ProjectedConnectionGrant[];
    switchedOff?: ModuleId[];
    tenantHeld?: ModuleId[];
    switchedOffPeers?: string[];
    tenantHeldPeers?: string[];
    switchFences?: Record<string, string>;
    /** #3721: the tenant's entitlements, refreshed only where the scope already enforces them.
     *  A host built before it ignores the field and leaves them as they were. */
    entitlements?: EntitlementGrant[];
    /** App contracts step 5b: as on `provisionScopeLocal`. */
    contractBindings?: readonly z.infer<typeof contractBindingTo>[];
    /** D-83: a named environment's sealing keys, in place of what the scope holds. Passed for an
     *  environment alone; a host built before it ignores the field and answers no `sealingKeys`. */
    connectionKeys?: ProjectedConnectionKey[];
    /** D-83: a named environment's peer seat, bounded by what its install holds (kernel `PeerSeatCap`).
     *  Passed for an environment alone; a host built before it seats every declared peer and answers
     *  no `peerCapped`. */
    peerCap?: Readonly<Record<string, readonly string[]>>;
  }): Promise<void | {
    switchedOff?: SwitchedOff[];
    skippedConnectionGrants?: { connectionId: string; permission: string }[];
    contractBindings?: { bound: number; unbound: number };
    /** D-83: how many of `connectionKeys` the scope now holds. */
    sealingKeys?: number;
    /** D-83: the peer seat was bounded by `peerCap`. */
    peerCapped?: true;
  }>;
  /** `opts.switchedOff` (#1742): as on `provisionScopeLocal`, applied in the restore's own event.
   *  `opts.sourceScopeId` (#1869): the scope the dump was captured from, whose grants move, and
   *  `opts.exact`: the platform exported the dump itself, so the re-point never falls back. */
  restoreScopeLocal(
    scopeId: ScopeId,
    tables: ScopeDumpTable[],
    /** #1722: `opts.loadStamp`, the stamp a carry leaves on the copy it lands, and `opts.expect`,
     *  the marker the carry read: the load is refused if the store moved since. A host built
     *  before them has no `loadMarkerLocal` either, so the platform never sends `expect` there.
     *  #2005: `opts.markCopy`, the directory's classification when the scope is not primary.
     *  #2016: `opts.tenantId`, the tenant restored for, recorded as the scope's own; a scope
     *  provisioned for another tenant refuses the load. A host built before it ignores it. */
    opts?: {
      switchedOff?: ModuleId[];
      /** #1823: as on `provisionScopeLocal`. */
      tenantHeld?: ModuleId[];
      /** #2029: as on `provisionScopeLocal`. */
      switchedOffPeers?: string[];
      tenantHeldPeers?: string[];
      switchFences?: Record<string, string>;
      sourceScopeId?: ScopeId;
      exact?: boolean;
      loadStamp?: string;
      /** The move the load is for: the store stays shut until it is opened by that name (`MoveAwaits`). */
      awaits?: string;
      expect?: LoadMarker;
      markCopy?: ScopeLineage;
      /** #5260: the platform carries the attachment text after the load (`takeAttachmentTextLocal`). */
      carriesAttachmentText?: boolean;
      /** A person's way past the schema guard (`loadSchemaLoss`), for a governed restore. A host built before it ignores it. */
      acceptSchemaLoss?: { reason: string };
      tenantId?: TenantId;
      /** #1722: the copy move's lease (`CopyRestoreFence`); a load after `notAfter` is refused
       *  in the load's own transaction. A host built before it ignores it. */
      fence?: CopyRestoreFence;
      /** #2531: the vertical's role definitions, the restore's role repair, judged on the seats the
       *  load writes and projected in the load's own transaction. A host that did so answers
       *  `rolesProjected: true`; one built before it ignores the field and answers without it, and
       *  the route then repairs with `projectRolesLocal`, as before. */
      roles?: RoleDefinition[];
      /** The subjects erased in this scope or the dump's source, by the platform's directory: owed
       *  before the load and erased again before the scope serves. A host built before it ignores it,
       *  and answers no `erasuresOwed`. */
      owedErasures?: readonly string[];
      /** More of them than one call carries, staged first (`stageOwedErasuresLocal`) under this id. */
      owedStage?: string;
    },
  ): Promise<LocalLoadResult>;
  /** #2005: mark one scope a copy in its own storage, given the directory's classification of it,
   *  which must be non-primary — the repair of a copy that predates the marker. */
  markCopyLocal(scopeId: ScopeId, lineage: ScopeLineage): Promise<{ marked: boolean }>;
  /**
   * One page of the subjects a coming restore of this scope owes, staged under `stageId` for the
   * restore to name (`owedStage`), for a list longer than one call carries. Optional: a host built
   * before it has none, and its route answers 501.
   */
  stageOwedErasuresLocal?(scopeId: ScopeId, stageId: string, subjects: readonly string[]): Promise<{ staged: number }>;
  /**
   * K-69: the platform's word that this deployment serves one scope for `tenantId`, held by the scope
   * itself, so its own alarm can tell without a sweeper's roster. Called where the scope is noted on
   * that roster (provision, seat, reconcile), and never after a load. Optional: a host built before it
   * has none, and its scopes keep asking the sweeper. `keptCopy`: the scope's store here is marked a kept
   * copy (#1722), which a reconcile answers, so the platform can settle the mark against the route.
   */
  noteServedLocal?(tenantId: TenantId, scopeId: ScopeId): Promise<{ noted: boolean; keptCopy?: true }>;
  /** #2005: remove a mistaken copy marker, given the directory's classification, which must be
   *  primary. */
  clearCopyMarkLocal(scopeId: ScopeId, lineage: ScopeLineage, expect?: LoadMarker): Promise<{ cleared: boolean }>;
  /** #3108: whether one scope is a clean-room copy, the guard a seeded preview's persona link is
   *  behind. Optional: a host built before it answers `/internal/seed-world` 501. */
  isCleanRoomCopyLocal?(scopeId: ScopeId): Promise<boolean>;
  /** #4322: whether one scope is a copy, the guard carried service accounts are behind. Optional: a
   *  host built before it answers `/internal/service-accounts/carry` 501. */
  isCopyLocal?(scopeId: ScopeId): Promise<boolean>;
  /** #1722: what a carry's restore into this store expects to find unchanged. Optional, like
   *  `wipeCarriedLocal`; the route answers 501 without it, and the platform then cannot fence. */
  loadMarkerLocal?(scopeId: ScopeId): Promise<LoadMarker>;
  /** Hold the scope's store still while a move changes its route, or let it go. Optional: the route answers 501 without it. */
  moveSealLocal?(scopeId: ScopeId, call: MoveSealCall): Promise<MoveSealAnswer>;
  /**
   * #1722: wipe the copy a carry left in this deployment, only if nothing was loaded into the
   * scope since the stamp the carry read. Optional, like `redrainCountLocal`: a host built
   * before it satisfies this interface without it, and the route answers 501, which the
   * platform reads as "this script cannot fence the wipe" and falls back to an unconditional one.
   */
  wipeCarriedLocal?(
    scopeId: ScopeId,
    expectLoadStamp: string | null,
    carriedAway: CarriedAway,
    opts?: { expectRevision?: string | null; expectAwaits?: string; notAfter?: string; protectIfChanged?: boolean; markCopy?: ScopeLineage },
  ): Promise<boolean>;
  /** #1722: clear the marker of a kept copy that is the live store after all, at the revision read.
   *  #2005: `markCopy`, the directory's classification when the scope is not primary. */
  releaseKeptCopyLocal?(
    scopeId: ScopeId,
    revision: string | null,
    markCopy?: ScopeLineage,
    /** #1722 (Codex #2008 r13): the load stamp read with `revision`. */
    loadStamp?: string | null,
    /** The mark read, compared in place of `revision`: a live store takes the app's writes. */
    mark?: KeptCopy,
  ): Promise<{ released: true } | { refused: 'changed' | 'not-kept' }>;
  projectRolesLocal(tenantId: TenantId, scopeId: ScopeId, roles: RoleDefinition[]): Promise<void>;
  /**
   * #2447: why the vertical's role set may not be defined on `scopeId`, or null — the question
   * `projectRolesLocal` asks, asked by a restore BEFORE it imports the dump, so a refused set leaves
   * the scope as it was rather than restored without its role repair. Optional: a host without it is
   * held by the load's own judgement (#2531, `restoreScopeLocal`'s `roles`), or by
   * `projectRolesLocal`'s refusal after the import on a host from before that.
   */
  roleSetRefusalLocal?(
    scopeId: ScopeId,
    roles: RoleDefinition[],
    /** The dump about to be imported, when the caller has it: the set is judged against its roles and seats. */
    dump?: { tenantId: TenantId; tables: { name: string; columns: string[]; rows: unknown[][] }[] },
  ): Promise<string | null>;
  /**
   * #2446: the roles `scopeId` stores for `tenantId` and the role keys anyone but a system principal
   * holds a live seat in there (`RoleState`), what `projectRolesLocal` judges a role set against.
   * Optional: a host without it answers the route 501, which a promote counts as a deployment built
   * before the read and moves unjudged, as it does one without the route.
   */
  roleStateLocal?(tenantId: TenantId, scopeId: ScopeId): Promise<RoleState>;
  /**
   * B5 (owner decision 2026-12-08): whether a store call's proof is one the scope's door spent for that
   * binding and operation, inside its minute, confirmed once; throws the door's `store_proof_refused`
   * otherwise. The router asks it before it signs a store call.
   * Optional: a host without it answers the route 501, which that router counts as a scope it cannot
   * ask, and refuses the call.
   */
  storeProofConfirmLocal?(scopeId: ScopeId, input: { proof: string; binding: string; operation: string }): Promise<void>;
  /**
   * #4315: spend a source read proof once, the minter's key checked again; throws `forbidden` with
   * `source_read_refused` otherwise. The platform redeems it before it asks the connector to sign.
   * Optional: a host without it answers the route 501, and the platform refuses the read.
   */
  sourceReadRedeemLocal?(scopeId: ScopeId, input: SourceReadRedeemBody): Promise<SourceReadRedeemed>;
  /** #4315: settle a redeemed read's audit row once; false when there was nothing to settle. */
  sourceReadSettleLocal?(scopeId: ScopeId, input: Omit<SourceReadSettleBody, 'scopeId'>): Promise<boolean>;
  /**
   * #4315: spend an upload step's proof once, the minter's key checked again; throws `forbidden` with
   * `source_upload_refused`, or `not_found` with `source_upload_expired`, otherwise. Optional: a host
   * without it answers the route 501, and the platform refuses the upload.
   */
  sourceUploadRedeemLocal?(scopeId: ScopeId, input: SourceUploadRedeemBody): Promise<SourceUploadRedeemed>;
  /** #4315: move an upload session on (`started`, `activity`, `ended`), each once; false when there was nothing to move. */
  sourceUploadSettleLocal?(scopeId: ScopeId, input: Omit<SourceUploadSettleBody, 'scopeId'>): Promise<boolean>;
  exportScopeLocal(scopeId: ScopeId): Promise<ScopeDumpTable[]>;
  /** #2450: one page of the stamped export, for a scope too large to cross in one call. Optional,
   *  like `exportScopeStampedLocal`: the route answers 501 without it, and the platform then
   *  carries the scope whole. */
  exportScopePageLocal?(scopeId: ScopeId, cursor: string | null, opts?: { stamp?: boolean; capture?: string; sample?: ScopeDumpSample }): Promise<ScopeDumpPage>;
  /** #2450: one batch of what the scope took since a capture's first page. Optional: the route
   *  answers 501 without it, and the platform then copies only at a quiet moment. */
  exportScopeChangesLocal?(scopeId: ScopeId, copyId: string, seq: number, opts?: { sample?: ScopeDumpSample }): Promise<ScopeDumpChanges>;
  /** #3232: how many rows a copy would move, whole or under a sample. Optional: the route answers
   *  501 without it, and the platform then copies without an estimate. */
  estimateScopeCopyLocal?(scopeId: ScopeId, opts?: { sample?: { rows: number } }): Promise<ScopeCopyEstimate>;
  /** #2450: end a capture, if it is still open. */
  endScopeCaptureLocal?(scopeId: ScopeId, copyId: string): Promise<{ ended: boolean }>;
  /** #2450: stage one page of a dump into this scope; page 0 starts (and replaces) a stage. */
  stageScopePageLocal?(scopeId: ScopeId, stageId: string, seq: number, tables: ScopeDumpPageTable[]): Promise<{ staged: boolean }>;
  /** #2450: apply one batch of a capture's changes to the stage, after its pages. */
  stageScopeChangesLocal?(scopeId: ScopeId, stageId: string, seq: number, tables: ScopeDumpChange[]): Promise<{ staged: boolean }>;
  /** #2450: `restoreScopeLocal` from the dump staged under `stageId`, with the same options. */
  restoreStagedScopeLocal?(
    scopeId: ScopeId,
    stageId: string,
    opts?: Parameters<VerticalScopeHost['restoreScopeLocal']>[2],
  ): Promise<LocalLoadResult>;
  /** #5260: one page of the scope's attachment text, for a carry onto another script. Optional:
   *  the route answers 501 without it, and the load queues extraction as it always did. */
  exportAttachmentTextPageLocal?(scopeId: ScopeId, after: string | null, opts?: { maxBytes?: number }): Promise<AttachmentTextCarryPage>;
  /** #5260: take one page of a carried scope's attachment text; `last` queues what no row stood for. */
  takeAttachmentTextLocal?(
    scopeId: ScopeId,
    rows: readonly AttachmentTextCarryRow[],
    opts: { first: boolean; last: boolean; expect?: LoadMarker },
  ): Promise<{ refused: 'changed' } | { taken: number; queued?: number; marker: LoadMarker }>;
  /** #2450: drop the stage, if it is still `stageId`'s. */
  discardStagedScopeLocal?(scopeId: ScopeId, stageId: string): Promise<{ discarded: boolean }>;
  /** #1722: the export and the store's load stamp, read together. Optional: a host built before
   *  it answers the export alone, and the platform then has no stamp to fence a wipe on. */
  exportScopeStampedLocal?(scopeId: ScopeId): Promise<{ tables: ScopeDumpTable[]; loadStamp: string | null; revision: string | null }>;
  /** #1722: the kept-copy marker of this scope here, or null. Optional, like `wipeCarriedLocal`:
   *  a host built before it has no kept copies, since only the fenced wipe makes one. */
  keptCopyLocal?(scopeId: ScopeId): Promise<KeptCopy | null>;
  /** #1722: the staff discard of a kept copy, at the write revision the operator acted on. */
  discardKeptCopyLocal?(
    scopeId: ScopeId,
    revision: string | null,
    carriedAway: CarriedAway,
    markCopy?: ScopeLineage,
    /** #1722 (Codex #2008 r13): the load stamp read with `revision`. */
    loadStamp?: string | null,
  ): Promise<{ discarded: true } | { refused: 'changed' | 'not-kept' }>;
  /** #2016: `tenantId`, the tenant the platform snapshots for: the source must not be another
   *  tenant's, and the copy records it as its own. A host built before it ignores it. */
  snapshotScopeLocal(source: ScopeId, dest: ScopeId, tenantId?: TenantId): Promise<{ tables: number }>;
  deleteScopeLocal(scopeId: ScopeId, tenantId?: TenantId): Promise<void>;
  migrationBookmarksLocal(
    scopeId: ScopeId,
  ): Promise<{ bookmark: string; takenAt: string; pending: string[] }[]>;
  appliedMigrationsLocal(
    scopeId: ScopeId,
  ): Promise<AppliedMigration[]>;
  /**
   * The Tier-2 drain's far end (#1334): the oldest not-yet-drained events of a scope
   * this deployment holds, and the stamp once the platform's sink confirmed them.
   * Two verbs on purpose — the platform reads, ships, and only then stamps — and the
   * instant is the platform's, carried through, so its admin receipt and the rows agree.
   * The read's optional `skipped` says what it stepped over because it would not decode
   * (#1636).
   */
  undrainedEventsLocal(scopeId: ScopeId, limit: number, offset?: number): Promise<UndrainedEvents>;
  markEventsDrainedLocal(scopeId: ScopeId, eventIds: readonly string[], drainedAt: string): Promise<number>;
  /** Reopen rows stamped before an instant so they ship again (#1334) — the stamp's inverse. */
  redrainEventsLocal(scopeId: ScopeId, drainedBefore: string): Promise<number>;
  /**
   * How many rows that reopen would touch, reopening none (#1545) — the read-only half a
   * dry run asks for. OPTIONAL, because a host older than #1545 does not have it and this
   * interface is what such a host already satisfies; the route answers 501 rather than
   * calling something that is not there. That refusal is the point: the alternative is a
   * count that quietly performs the reopen it was meant to preview.
   */
  redrainCountLocal?(scopeId: ScopeId, drainedBefore: string): Promise<number>;
  /**
   * The retention prune on this deployment's own scope (#1334). Optional for `redrainCountLocal`'s
   * reason: a host built before it answers 501 here, and the platform skips the scope.
   */
  pruneDrainedEventsLocal?(scopeId: ScopeId, drainedBefore: string, limit: number, due?: boolean): Promise<number>;
  /** #3540 (c): the same prune, also answering what the scope's own alarm deleted since a visit last answered it. */
  pruneDrainedEventsReportingLocal?(
    scopeId: ScopeId,
    drainedBefore: string,
    limit: number,
    due?: boolean,
    /** What the visit does with stored mail (`clearSettledMail`), answered as `settledMail`; a host older than it answers none. */
    storedMail?: StoredMailMode,
  ): Promise<{ pruned: number; alarmPruned?: unknown; settledMail?: unknown }>;
  /** (c): the pass recorded what the scope's alarm deleted, up to `upTo` rows in all; only that part is removed. */
  acknowledgeOutboxPruneReportLocal?(scopeId: ScopeId, upTo: number): Promise<void>;
  /** #3540: the same prune, with the scope's own alarm prune judged beside it (`alarmCompare`). */
  pruneDrainedEventsComparedLocal?(
    scopeId: ScopeId,
    drainedBefore: string,
    limit: number,
    due?: boolean,
    storedMail?: StoredMailMode,
  ): Promise<{ pruned: number; alarm: unknown; settledMail?: unknown }>;
  /** #3540 (c): the same prune handed to the scope's own alarm (`handOff`), or done here where the scope refuses it. */
  takeOutboxPruneHandOffLocal?(
    scopeId: ScopeId,
    handOff: { versionId: string; leaseMs: number; retentionDays?: number },
    drainedBefore: string,
    limit: number,
    due?: boolean,
    storedMail?: StoredMailMode,
  ): Promise<{ pruned: number; handedOver: boolean; reason?: string; alarmPruned?: unknown; settledMail?: unknown }>;
  /**
   * The scope database's size in bytes (#1524), for an on-demand storage reading. OPTIONAL
   * for the reason `redrainCountLocal` is: a host built before it satisfies this interface
   * without it, and the route answers 501 rather than 0, which a sum would add.
   */
  databaseSizeLocal?(scopeId: ScopeId): Promise<number>;
  /**
   * What the scope's attachment rows sum to, in bytes (#2501), for the storage gauge. OPTIONAL for
   * the reason `databaseSizeLocal` is: a host built before it satisfies this interface without it,
   * and the route answers 501 rather than 0, which a sum would add.
   */
  attachmentSizeLocal?(scopeId: ScopeId): Promise<number>;
  /**
   * The Durable Object id this deployment derives for a scope (#3316), so the platform can map
   * Cloudflare's billed analytics to it. OPTIONAL for the reason `databaseSizeLocal` is: a host
   * built before it satisfies this interface without it, and the route answers 501.
   */
  scopeObjectIdLocal?(scopeId: ScopeId): string | Promise<string>;
  /**
   * The id of the scope's object in the supervisor's class (#3466), where this deployment runs both
   * scope classes, or null where it runs one. A scope served from either is billed for both.
   */
  supervisedScopeObjectIdLocal?(scopeId: ScopeId): string | null;
  /**
   * Track B, a move of an existing scope into a facet (scope-facets.md §6, broker RFC §6.6): register a
   * move the scope's own wake runs, read where it stands, withdraw it before it runs, and roll a moved
   * scope back. OPTIONAL for the reason `databaseSizeLocal` is: a host built before them satisfies this
   * interface without them, and each route answers 501.
   */
  requestFacetMoveLocal?(scopeId: ScopeId): Promise<FacetMoveRequested>;
  facetMoveStateLocal?(scopeId: ScopeId, opts?: { wakeRoute?: boolean }): Promise<FacetMoveStateWire>;
  withdrawFacetMoveLocal?(scopeId: ScopeId): Promise<FacetMoveWithdrawn>;
  /** Every rewind hold of this deployment (#1819), which the platform reads before the class behind `SCOPE` changes. OPTIONAL as those are. */
  switchHoldsLocal?(): Promise<SwitchHolds>;
  rollbackScopeFromFacetLocal?(scopeId: ScopeId, opts?: { tenantId?: TenantId }): Promise<{ class: 'object'; attempt: number; pages: number; batches: number }>;
  /** The same rollback registered for the scope's own wakes to run, for a scope too large for one call, and withdrawn. */
  requestFacetRollbackLocal?(scopeId: ScopeId): Promise<FacetRollbackRequested>;
  withdrawFacetRollbackLocal?(scopeId: ScopeId): Promise<FacetRollbackWithdrawn>;
  /**
   * One orphan-attachment pass over a scope this deployment holds (#2314). OPTIONAL for the reason
   * `databaseSizeLocal` is: a host built before it satisfies this interface without it, and the
   * route answers 501, which the platform counts as a deployment to redeploy, not as a clean pass.
   */
  sweepOrphanAttachments?(tenantId: TenantId, scopeId: ScopeId, request?: OrphanSweepRequest): Promise<OrphanSweepReport>;
  /**
   * Each scope store's size in this deployment (#2207). OPTIONAL for the same reason
   * as `databaseSizeLocal`: a host built before it satisfies this interface without
   * it, and the route answers 501 rather than an empty list, which would look like
   * a scope that has no stores.
   */
  scopeStoreSizesLocal?(
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<{ binding: string; bytes: number }[]>;
  /**
   * Erase one subject from each scope store in this deployment (#2068). OPTIONAL for
   * the same reason as the size read: a host built before it 501s, and the control
   * plane treats that as "redeploy", not as "there were no stores".
   */
  scopeStoreEraseLocal?(
    tenantId: TenantId,
    scopeId: ScopeId,
    subjectId: string,
  ): Promise<{ binding: string; erased: number }[]>;
  /** The scope stores to put in a backup (#2211). 501 when the host predates it. */
  scopeStoreExportLocal?(
    tenantId: TenantId,
    scopeId: ScopeId,
  ): Promise<{ binding: string; driver: string; tables: ScopeDumpTable[] }[]>;
  /** Replace each named scope store from a dump (#2211). Refuses a binding that is not declared. */
  scopeStoreImportLocal?(
    tenantId: TenantId,
    scopeId: ScopeId,
    stores: { binding: string; driver?: string; tables: ScopeDumpTable[] }[],
  ): Promise<void>;
  entityHistoryLocal(scopeId: ScopeId, input: EntityHistoryInput): Promise<Page<HistoryEntry>>;
  facetEventsLocal(scopeId: ScopeId, input: EventFacetInput): Promise<EventFacetResult>;
  eventCauseLocal(scopeId: ScopeId, input: EventCauseInput): Promise<CauseChain>;
  eventEffectsLocal(scopeId: ScopeId, input: EventEffectsInput): Promise<EffectsTree>;
  invocationEventsLocal(scopeId: ScopeId, input: InvocationEventsInput): Promise<InvocationEvents>;
  deadLettersLocal(scopeId: ScopeId, input: DeadLettersInput): Promise<Page<DeadLetter>>;
  lifecycleFlowLocal(scopeId: ScopeId, input: LifecycleFlowInput): Promise<LifecycleFlowResult>;
  operationSeriesLocal(scopeId: ScopeId, input: OperationSeriesInput): Promise<OperationSeriesResult>;
  rewindScopeLocal(
    scopeId: ScopeId,
    bookmark: string,
    /** `tenantId` (#2314): whose attachment bucket gets the orphan sweep's fence; the scope's
     *  own provision receipt names it when this does not. */
    opts?: { force?: boolean; tenantId?: TenantId },
  ): Promise<{ rewindingTo: string }>;
  introspectScopeTables(scopeId: ScopeId): Promise<ScopeTable[]>;
  introspectScopeTable(
    scopeId: ScopeId,
    input: z.infer<typeof readScopeTableInput>,
  ): Promise<unknown>;
  /** #2563: a table of a store the deployment may no longer hold; the carry's tombstone read, by name. */
  readTombstoneTable(scopeId: ScopeId, input: z.infer<typeof readScopeTableInput>): Promise<unknown>;
  introspectScopeQuery(scopeId: ScopeId, input: { sql: string; params?: ScopeQueryParams }): Promise<ScopeQueryResult>;
  listDenialsLocal(scopeId: ScopeId, filter?: DenialFilter): Promise<PermissionDenial[]>;
  summarizeDenialsLocal(scopeId: ScopeId, filter?: DenialFilter): Promise<DenialSummary>;
  /** The operator's capability read (#1686): records, never a secret or a hash. */
  /** `tenantId`, when the platform names it: the scope is held to it, as on the revoke below. */
  listCapabilitiesLocal(scopeId: ScopeId, filter?: CapabilityFilter, tenantId?: TenantId): Promise<CapabilityPage>;
  /**
   * The far end of the operator's revoke (#1686): the record as it stood before, or null. `tenantId`,
   * when the platform names it, is the tenant the scope must be held for: a host refuses a scope it
   * does not hold for that tenant, with nothing revoked, and never as a 404.
   */
  revokeCapabilityLocal(
    scopeId: ScopeId,
    capabilityId: CapabilityId,
    actor: PlatformActorId,
    tenantId?: TenantId,
  ): Promise<CapabilityRecord | null>;
  /**
   * The far end of staff's revoke of a per-entity grant (#4586): whether a live grant was tombstoned.
   * Optional: a host without it answers the route 404, which the control plane reads as an app that
   * needs a new push.
   */
  revokeEntityGrantLocal?(revoke: EntityGrantRevokeRequest): Promise<{ changed: boolean }>;
  listPlatformRequests(tenantId: TenantId, scopeId: ScopeId): Promise<PlatformRequestEntry[]>;
  /** #4183: one bounded page of the same read; what the control plane's drain asks for. */
  listPlatformRequestPage(tenantId: TenantId, scopeId: ScopeId, after: string | null): Promise<PlatformRequestPage>;
  /** One pending intent by id, or null: what the control plane's connect doors read. */
  getPendingPlatformRequest(tenantId: TenantId, scopeId: ScopeId, id: string): Promise<PlatformRequestEntry | null>;
  listPlatformRequestHistory(
    tenantId: TenantId,
    scopeId: ScopeId,
    filter?: PlatformRequestFilter,
  ): Promise<PlatformRequestEntry[]>;
  settlePlatformRequest(
    tenantId: TenantId,
    scopeId: ScopeId,
    id: PlatformRequestId,
    outcome: {
      status: PlatformRequestStatus;
      result?: unknown;
      lastError?: string | null;
      failure?: PlatformRequestFailure | null;
      /** #2102: the outcome event written with the settle. */
      event?: PlatformOutcomeEvent | null;
    },
  ): Promise<void>;
  /**
   * #3365: route the scope's due deliveries into the room a drain has just made. Optional, so a
   * host built before it still mounts; the route answers 501 and the drain carries on without it.
   */
  routeDueDeliveries?(tenantId: TenantId, scopeId: ScopeId): Promise<{ routed: number; awaitingRoom: number }>;
  /** #3365: re-drive a `failed` connector intent. Optional, as above. */
  retryPlatformRequestLocal?(tenantId: TenantId, scopeId: ScopeId, id: PlatformRequestId): Promise<boolean>;
  /** #3365: re-drive a dead-lettered executor delivery. Optional, as above. */
  retryExecutorDeliveryLocal?(tenantId: TenantId, scopeId: ScopeId, eventId: string, executorId: string): Promise<boolean>;
  // The connector write-back's far end (#574): the shared control plane runs the
  // connector pass for this CP-less deployment and reaches back through these. The
  // permission check happens HERE, in the scope's own DO, against the delivered
  // `connection:<id>` tuple — the platform cannot skip it.
  connectorInvokeLocal(
    connectionId: ConnectionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    operation: string,
    input?: unknown,
  ): Promise<unknown>;
  connectorAttachmentUploadLocal(
    connectionId: ConnectionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    upload: {
      entity: EntityRef;
      filename: string;
      contentType: string;
      visibility: Visibility;
      /** A sized stream from `/internal/connector-attachment-stream` (#2498). */
      body: ByteBody;
    },
  ): Promise<unknown>;
  /** The outbound read (#711) — the vertical's own document, handed back by id.
   *  `eventId` (#726) names the delivery asking; resolved HERE against this
   *  deployment's own outbox, it admits the attachments of that event's entity and
   *  nothing else, which is what lets the read need no standing grant. */
  connectorAttachmentOpenLocal(
    connectionId: ConnectionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    attachmentId: string,
    eventId?: string,
  ): Promise<{ record: unknown; body: Uint8Array; contentType: string } | null>;
  /**
   * `connectorAttachmentOpenLocal`, with the bytes as a stream held to the record as it is read
   * (#2514). OPTIONAL, so a host built before it satisfies this interface: the route then answers
   * from the buffered read, on the same path and in the same shape.
   */
  connectorAttachmentOpenStreamLocal?(
    connectionId: ConnectionId,
    tenantId: TenantId,
    scopeId: ScopeId,
    attachmentId: string,
    eventId?: string,
  ): Promise<{ record: unknown; body: SizedByteStream; contentType: string } | null>;
  connectorGrantLocal(
    connectionId: ConnectionId,
    scopeId: ScopeId,
    permission: PermissionKey,
    expiresAt?: string,
    /** The tenant the platform grants for, when it names one: a host refuses a scope it does not hold
     *  for that tenant before it writes anything, and never as a 404. */
    tenantId?: TenantId,
    /** #4857: the key on this one entity of the scope, taken off any other target it held there. */
    entity?: EntityRef,
  ): Promise<void>;
  /**
   * The far end of `revokeFromConnection` (#2732): tombstone the scope's `connection:<id>` grant
   * tuple, `true` when one was live. Optional so a host built before it still satisfies this
   * interface; `/internal/connector-revoke` then answers 501.
   */
  connectorRevokeLocal?(connectionId: ConnectionId, scopeId: ScopeId, permission: PermissionKey, tenantId?: TenantId): Promise<boolean>;
  /**
   * The far end of the streamed upload's guard (RFC wire-signing §3.6, Q5): take an attachment the
   * connection landed back out, record and bytes, under the same gate a removal takes (the target's
   * write key, or its `removePermission`), checked against the connection's delivered tuple. The
   * removed record, or null for an id this scope does not know. Optional so a host built before it
   * still satisfies this interface; `/internal/connector-attachment-discard` then answers 501.
   */
  connectorAttachmentRemoveLocal?(connectionId: ConnectionId, tenantId: TenantId, scopeId: ScopeId, attachmentId: string): Promise<unknown | null>;
  /**
   * The far end of the schedule kill switch (#1666): move one module's switch in the
   * scope's own storage. OPTIONAL for the reason `redrainCountLocal` is — a host built
   * before it satisfies this interface without it — and the route answers 501, which the
   * control plane reports as "redeploy", never as a switch that moved.
   */
  /**
   * #2045 (Codex r3): this host's switch movers honour the switch call's fence, and answer every
   * fenced move with `fenced: true`. What `/internal/switch-fence` reports, which the platform
   * asks before any switch call records or moves anything. Absent on a host built before it.
   */
  readonly switchFenced?: true;
  systemSwitchLocal?(
    scopeId: ScopeId,
    moduleId: ModuleId,
    to: 'on' | 'off',
    /** #2045: `fence`, the switch call's fence — see `/internal/system-switch`'s body. `tenantId`: the
     *  tenant the platform switches for, which the scope is held to before anything moves. */
    opts?: { tenantHeld?: boolean; fence?: string; tenantId?: TenantId },
  ): Promise<SystemSwitchOutcome>;
  /**
   * The far end of the lifecycle delivery (#1713): store the scope's lifecycle as the directory
   * holds it, unless the scope already holds a newer one. Optional for the reason
   * `systemSwitchLocal` is, and the route answers 501, which the platform records as a delivery
   * that did not land, so its heal sweep keeps asking.
   */
  setLifecycleLocal?(
    scopeId: ScopeId,
    lifecycle: ScopeLifecycle,
    /** #2016: the tenant the directory delivers for; a scope of another tenant refuses it, and a
     *  scope provisioned before its tenant receipt existed records it. Ignored by an older host. */
    tenantId?: TenantId,
  ): Promise<LifecycleDelivery>;
  /**
   * The far end of the schedule kill switch's status read (#1674): every module this
   * scope holds or has held system authority for, and where each stands. Optional for the
   * same reason `systemSwitchLocal` is: a host built before it satisfies this interface
   * without it, and the route answers 501, which the control plane reports as "redeploy",
   * never a wrong `on`.
   */
  systemGrantsStatusLocal?(scopeId: ScopeId): Promise<SystemScheduleEntry[]>;
  /**
   * The far end of the PEER kill switch's status read (#1706): every peer this scope holds
   * or has held grants for, and where each stands. Optional for the same reason the two
   * above are — a host built before it satisfies this interface without it, and the route
   * answers 501, which the control plane reports as "redeploy", never a wrong `on`.
   */
  peerGrantsStatusLocal?(scopeId: ScopeId): Promise<PeerGrantsEntry[]>;
  /**
   * The far end of a PEER call (#1706): invoke one operation in this deployment as another
   * vertical of the same tenant, which the platform identified and resolved this scope for.
   * Admission (declared, switched on, allowlisted) and every check run in the scope's own
   * storage. OPTIONAL like the switch above — a host built before it answers 501.
   */
  verticalInvokeLocal?(
    caller: VerticalCaller,
    tenantId: TenantId,
    scopeId: ScopeId,
    operation: string,
    input?: unknown,
    options?: InvokeOptions,
    /**
     * #3466: the envelope of the call, its sender's (the router, or the control plane on a queued one), handed on unread while
     * `SUBSTRAT_SUPERVISOR_SIGNED_PEER` is on, for a supervised scope's supervisor to verify.
     */
    signedPeer?: SignedRelayProof,
  ): Promise<unknown>;
  /**
   * D-90, a proposed K-77 amendment (K-77 step 3): a process run the calling app started here by a
   * queued call, as that app reads it from the instance that started it, or null for any other run.
   * What the door answers the platform with, so it can follow the run to its end. OPTIONAL: a host
   * built before it answers 501, and a host that cannot read the run never let the app start one.
   */
  verticalRunStatusLocal?(caller: VerticalCaller, tenantId: TenantId, scopeId: ScopeId, runId: string): Promise<ProcessRunStatus | null>;
  /**
   * D-90: whether this deployment declares `operation` a query, or undefined for one it does not
   * bind. OPTIONAL: a host built before it cannot say, and its calls are answered as they were.
   */
  servesQuery?(operation: string): boolean | undefined;
  /**
   * D-94: the far end of a contract the PLATFORM calls (`PLATFORM_CALLED_CONTRACTS`, today
   * `@substrat/studio.builder@1`): one operation, run as the system principal of the module that
   * offers the contract, with the keys that offer seated. OPTIONAL like the rest: a host built
   * before it answers 501, which the control plane reports as "redeploy".
   */
  answerPlatformContractLocal?(
    tenantId: TenantId,
    scopeId: ScopeId,
    contract: string,
    operation: string,
    input?: unknown,
    options?: InvokeOptions,
  ): Promise<unknown>;
  /**
   * A person's stub (#3161): what a peer call made FOR a person runs through, once
   * `PlatformSurfaceDeps.delegatedPeer` admitted them, with the token's scope as the ceiling.
   */
  getScope?(principal: PrincipalId, tenantId: TenantId, scopeId: ScopeId, options?: PersonScopeOptions): Promise<ScopeStub>;
  /** The far end of the peer kill switch (#1706). Optional, 501 when absent, like the rest. */
  peerSwitchLocal?(
    scopeId: ScopeId,
    vertical: string,
    to: 'on' | 'off',
    /** #2030: the platform holds a live tenant-level grant for the peer — see the route's body. */
    opts?: { tenantHeld?: boolean; fence?: string },
  ): Promise<PeerSwitchOutcome>;
  /**
   * The cross-vertical far ends (#1705 PR 2): the producer's release after a watermark, the
   * consumer's imports and watermarks, and a batch applied to the consumer. Each proves the
   * scope is one this deployment serves before it answers. OPTIONAL like the switches: a host
   * built before them answers 501 here, which the platform reports as "redeploy the vertical",
   * never as an empty export list or a watermark of "never read".
   */
  exportedEventsLocal?(tenantId: TenantId, scopeId: ScopeId, input: ExportReadInput): Promise<ExportedBatch>;
  importStateLocal?(tenantId: TenantId, scopeId: ScopeId): Promise<ImportState>;
  importEventsLocal?(tenantId: TenantId, scopeId: ScopeId, batch: ImportBatch): Promise<ImportResult>;
  /**
   * The replay lever's far end (#1705 PR 3): move the consumer's watermark on one edge, under the
   * platform's `replayId`. Optional for the same reason: a host built before it answers 501,
   * and nothing moved.
   */
  importCursorLocal?(tenantId: TenantId, scopeId: ScopeId, at: ImportCursorMoveAt): Promise<ImportCursorMoved>;
  /**
   * The seat half of an owner hand-over (#1665): grant a role at scope level, and take one back
   * (a tombstone; `true` when a live grant was revoked). The sandbox-clean host has both for its
   * invite flow. OPTIONAL like the switches: a host without them answers 501 at
   * `/internal/owner-transfer` before the record moves, so no hand-over is ever half-started.
   */
  assignScopeRole?(scopeId: ScopeId, principal: PrincipalId, roleKey: string, door?: 'person' | 'platform'): Promise<void>;
  /**
   * #2447: why `roleKey` may not be seated at scope level through `door`, or null — asked by the
   * hand-over before the record moves, so a refused seat leaves nothing half-done. Optional: a host
   * without it predates the person's door, so the hand-over answers 501 before the record moves
   * rather than seat through a door that ignores `'person'` (#2531).
   */
  scopeRoleRefusal?(scopeId: ScopeId, roleKey: string, door: 'person' | 'platform'): Promise<string | null>;
  revokeScopeRole?(scopeId: ScopeId, principal: PrincipalId, roleKey: string): Promise<boolean>;
  /** `revokeScopeRole`, as the platform's own take-back of a seat asks for it. Optional: a host without it answers 501 there. */
  revokeScopeRolePlatform?(scopeId: ScopeId, principal: PrincipalId, roleKey: string): Promise<boolean>;
  /**
   * #3962: the role the owner of `scopeId` is seated in: its scope type's declared `ownerRole`, or
   * `fallback` (`ownerRoleKey`). The hand-over seats and revokes this one, the role provisioning
   * seated. Optional: a host without it predates owner roles per type, and seats `ownerRoleKey`.
   */
  ownerRoleOf?(scopeId: ScopeId, fallback: string): Promise<string>;
  /**
   * #2993: whether `roleKey` exists on `scopeId`'s type — true on a host that declares no types. A
   * vertical's service accounts are seated only in the roles it has. Optional: a host without it seats
   * every service role, as it did before scope types.
   */
  scopeTypeHasRole?(scopeId: ScopeId, roleKey: string): Promise<boolean>;
  /** Does `principal` hold a role the scope can expand? The hand-over's check on `to` (#1665). */
  hasScopeRoleLocal?(tenantId: TenantId, scopeId: ScopeId, principal: PrincipalId): Promise<boolean>;
  /**
   * The member verbs (#1150) — the kernel's bounded scope-role verbs, which `/internal/members*`
   * is built on. OPTIONAL like the hand-over's: a host without them answers 501 there.
   */
  assignScopeRoleBounded?(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, assignee: PrincipalId, roleKey: string,
  ): Promise<Coverage>;
  listScopeRoleHolders?(tenantId: TenantId, scopeId: ScopeId, principal?: PrincipalId): Promise<ScopeRoleHolder[]>;
  changeScopeRoleBounded?(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId, from: string, to: string,
  ): Promise<Coverage>;
  /** `changeScopeRoleBounded`, as the platform's own member role move asks for it. Optional: a host without it answers 501 there. */
  changeScopeRoleBoundedPlatform?(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId, from: string, to: string,
  ): Promise<Coverage>;
  /** `revokeScopeRolesBounded`, as the platform's own member removal asks for it. Optional: a host without it answers 501 there. */
  revokeScopeRolesBoundedPlatform?(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId,
  ): Promise<{ coverage: Coverage; revoked: string[] }>;
  revokeScopeRolesBounded?(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, principal: PrincipalId,
  ): Promise<{ coverage: Coverage; revoked: string[] }>;
  /**
   * A member invite's link (#1686): a principal's bounded `become` mint, and its revoke. The
   * member routes need both, so a host without them answers 501 there, as for the verbs above.
   */
  mintBecomeCapabilityBounded?(
    tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, input: PrincipalBecomeCapabilityInput,
  ): Promise<BoundedBecomeMint>;
  revokeBecomeCapability?(tenantId: TenantId, scopeId: ScopeId, capabilityId: CapabilityId, by: PrincipalId): Promise<BoundedBecomeRevoke>;
  /** Where each named link stands (#1686), so the member roster never lists a dead link as open. */
  becomeLinkStates?(tenantId: TenantId, scopeId: ScopeId, ids: readonly CapabilityId[]): Promise<BecomeLinkState[]>;
}

/**
 * The slice of a vertical's identity directory the member routes touch (#1150) — vertical-auth's
 * `IdentityStub` satisfies it. Structural, so this package does not depend on vertical-auth.
 */
export interface MemberDirectory {
  listMemberBindings(scopeId: string): Promise<{ principal: string; logins: number; email: string | null }[]>;
  listInvites(scopeId: string): Promise<{ principal: string; roleKey: string; email: string | null; createdAt: number; capabilityId?: string | null }[]>;
  getInvite(scopeId: string, principal: string): Promise<{ roleKey: string } | null>;
  createInvite(
    scopeId: string, principal: string, roleKey: string, email: string | null, tokenHash: string, capabilityId: string,
  ): Promise<void>;
  /** The `become` capability an open invite's link is (#1686), or null. */
  inviteLink(scopeId: string, principal: string): Promise<string | null>;
  /** Withdraw an open invite. */
  revokeInvite(scopeId: string, principal: string): Promise<unknown>;
  unbindPrincipal(scopeId: string, principal: string): Promise<string[]>;
}

/**
 * What a vertical opts into to let the platform manage its members (#1150) — vertical-auth's
 * `membersHook` builds it. `roles` are the roles a person may be invited at or moved to: the
 * declared, human-assignable set (the same list the vertical's own invite routes take), so a
 * service principal's role is never offered and a principal holding a role outside it is not
 * the dashboard's to change or remove. `mint` is vertical-auth's `mintMemberInvite`, the one
 * copy of what an invite is, which the vertical's own `POST /api/invites` runs too.
 */
export interface MembersHook<Env> {
  roles: readonly string[];
  directory: (env: Env, ref: { tenantId: TenantId; scopeId: ScopeId }) => MemberDirectory;
  mint: (
    steps: {
      grant: (assignee: PrincipalId) => Promise<Coverage>;
      mint: (input: PrincipalBecomeCapabilityInput) => Promise<BoundedBecomeMint>;
      record: (principal: PrincipalId, tokenHash: string, capabilityId: CapabilityId) => Promise<void>;
      revokeCapability: (capabilityId: CapabilityId) => Promise<unknown>;
      rollback: (principal: PrincipalId) => Promise<unknown>;
    },
    input: { roleKey: string; email: string | null; origin: string },
  ) => Promise<{ ok: true; invite: MemberInviteLink } | { ok: false; coverage: Coverage }>;
}

/**
 * The denial-log filter, off the query string (#867). Both denial routes take the same
 * one, and it is PARSED here rather than forwarded: what arrives is text, and what it
 * narrows is a SQL read of the scope's own log.
 */
const denialQuery = (c: { req: { query: (k: string) => string | undefined } }): DenialFilter =>
  denialFilter.parse({
    actor: c.req.query('actor'),
    permission: c.req.query('permission'),
    operation: c.req.query('operation'),
    since: c.req.query('since'),
    until: c.req.query('until'),
    limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
    groupBy: c.req.query('groupBy'),
  });

/** The most contract bindings one delivery carries: one per install that may call this scope. */
const PEER_BINDINGS_WIRE_MAX = 1000;

/** `/internal/provision` body. `slug`/`name` ride along so `onProvision` can register a site (M2). */
const provisionBody = z.object({
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  owner: principalIdOf,
  /** #2773: the scope that asked for this one (`provision-sibling`), whose login `owner` already is. */
  parentScopeId: scopeIdOf.optional(),
  /** #3202: the address a manager provisioned this tenant for, whose verified sign-in is the owner. */
  ownerEmail: z.string().email().optional(),
  slug: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  entitlements: z.array(entitlementGrant).optional(),
  identityLinks: z.array(projectedIdentityLink).optional(),
  connectionGrants: z.array(projectedConnectionGrant).optional(),
  // #4857: narrowed to one entity each, apart so a host built before it ignores them (never seats them scope-wide).
  connectionEntityGrants: z.array(projectedConnectionGrant).optional(),
  connectionKeys: z.array(projectedConnectionKey).optional(),
  switchedOff: z.array(moduleIdOf).optional(),
  tenantHeld: z.array(moduleIdOf).optional(),
  /** #2029: the recorded-off peers, and (#2030) those held only by a tenant-level grant. */
  switchedOffPeers: z.array(verticalSlugOf).optional(),
  tenantHeldPeers: z.array(verticalSlugOf).optional(),
  /** #2045: each recorded-off subject's fence, by tuple subject. */
  switchFences: z.record(z.string().min(1), z.string().min(1)).optional(),
  /** #2993 part 3: the scope's declared type, sent only when it is not `home`; answered back once fixed. */
  scopeType: z.string().min(1).optional(),
  /**
   * #2995 (K-64): the scope this one is a CHILD of, sent by `provision-child` only; answered back once
   * fixed in the scope's own storage. Not `parentScopeId`, which a sibling's provision sends too and
   * which names the scope that asked, not a link.
   */
  childOf: scopeIdOf.optional(),
  /**
   * App contracts step 5b: the directory's live contract bindings to this scope. Absent leaves its
   * bound markers as they are; an empty list tombstones every one.
   */
  contractBindings: z.array(contractBindingTo).max(PEER_BINDINGS_WIRE_MAX).optional(),
  /** D-84: the plugins the directory records on this scope, sent only when it records one. */
  plugins: z.array(scopePlugin).optional(),
  /** The caller's word that the scope exists already: answered 409 where this deployment holds nothing of it. */
  existing: z.literal(true).optional(),
});
/** The parsed provision body handed to `onProvision`. */
export type ProvisionBody = z.infer<typeof provisionBody>;

/**
 * What an `onProvision` hook reports back to the provision route. `ownerAddressReserved` is the
 * hook's word that the owner seat is reserved for the body's `ownerEmail` (#3202) — what
 * vertical-auth's `setPendingOwner` answers. A provision that named an address is refused without
 * it, because a hook that drops the address opens a first-sign-in window any login could take.
 */
export interface ProvisionHookAnswer {
  ownerAddressReserved?: boolean;
}

/** `/internal/reconcile` carries no owner — the vertical re-sources it via `resolveOwner` (#332). */
const reconcileBody = z.object({
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  entitlements: z.array(entitlementGrant).optional(),
  identityLinks: z.array(projectedIdentityLink).optional(),
  connectionGrants: z.array(projectedConnectionGrant).optional(),
  // #4857: narrowed to one entity each, apart so a host built before it ignores them (never seats them scope-wide).
  connectionEntityGrants: z.array(projectedConnectionGrant).optional(),
  connectionKeys: z.array(projectedConnectionKey).optional(),
  /**
   * #1742: the modules the platform's record holds switched OFF on this scope. Module ids
   * only: the scope they apply to is `scopeId`, the one this request provisions, and no
   * field can name another. The host switches them off in the seat's own unit.
   */
  switchedOff: z.array(moduleIdOf).optional(),
  tenantHeld: z.array(moduleIdOf).optional(),
  /** #2029: the recorded-off peers, and (#2030) those held only by a tenant-level grant. */
  switchedOffPeers: z.array(verticalSlugOf).optional(),
  tenantHeldPeers: z.array(verticalSlugOf).optional(),
  /** #2045: each recorded-off subject's fence, by tuple subject. */
  switchFences: z.record(z.string().min(1), z.string().min(1)).optional(),
  /**
   * #2071: the declared entity-grant shapes of the version this reconcile reaches, as the
   * platform reads them from that version's REVIEWED registry. The only source the reconcile
   * tops holders up from — a vertical names no shapes of its own here, so a shape its code
   * declares `bootstrap` while the reviewed registry does not is never acted on. Absent ⇒ no
   * reconcile of shapes.
   */
  entityGrants: z.array(entityGrantShape).optional(),
  /**
   * App contracts step 5b: the directory's live contract bindings to this scope. Absent leaves its
   * bound markers as they are; an empty list tombstones every one.
   */
  contractBindings: z.array(contractBindingTo).max(PEER_BINDINGS_WIRE_MAX).optional(),
  /** D-84: the plugins the directory records on this scope, sent only when it records one. */
  plugins: z.array(scopePlugin).optional(),
  /**
   * #2263: the caller accepts the OWNERLESS reconcile when the vertical keeps no owner of record
   * (no `resolveOwner` at all): the declared tuples seated, the recorded-off positions
   * re-applied, the entitlements refreshed where the scope already enforces them (#3721), and
   * nothing else (`seatScopeLocal`). Answered with `owner: null` and no
   * retirement or bound-shape report, which the platform's receipt reads as not finished. A caller
   * that needs the projection itself (an entitlements delivery) omits it and keeps the 501. A
   * vertical that keeps an owner of record and finds none for the scope answers 409 either way,
   * unless the scope is an environment's (`environment`).
   */
  ownerless: z.literal('seat').optional(),
  /** As on provision: 409 rather than an empty scope where this deployment holds nothing of it. */
  existing: z.literal(true).optional(),
  /**
   * D-83: the platform read this scope as a named environment's, given connections of its own. Beside
   * production, such a scope runs on a script whose owner record nobody wrote, so with `ownerless` a
   * record that is missing is no refusal here: the scope is seated ownerless, with its own connection's
   * sealing keys, and no owner is invented. Never sent for an install, whose missing record stays a 409.
   */
  environment: z.literal(true).optional(),
});

/**
 * D-83: `/internal/environment-seat`'s body: the ownerless seat of a named environment's scope, with the
 * most its declared peers may hold, by peer app (kernel `peerSeatCapOf` over the install's status). A
 * peer it does not name holds nothing. Its own route, so a deployment built before the cap answers 404
 * and seats nothing, where `/internal/reconcile` would strip the cap and seat every declared peer.
 */
const environmentSeatBody = reconcileBody
  .omit({ ownerless: true, environment: true, entityGrants: true, identityLinks: true })
  .extend({
    peerCap: z.record(z.string().min(1).max(200), z.array(z.string().min(1).max(200)).max(256)),
  });

/**
 * The in-unit outcomes, parsed on the way OUT. By the time this runs, the provision, reconcile
 * or restore has already committed, so a report that does not parse is left out instead of
 * failing an operation that succeeded. The platform reads it only to audit, and its own
 * re-assert after the call still switches the modules, exactly as for a host that sends none.
 */
const switchedOffAnswer = (switched: SwitchedOff[] | undefined) => {
  const parsed = switched ? z.array(switchedOffInUnit).safeParse(switched) : undefined;
  return parsed?.success ? { switchedOff: parsed.data } : {};
};

/** #2820: what the load did with the dump's own indexes and triggers, when the host said. */
const moduleObjectsAnswer = (record: ModuleObjectsRecord | undefined) => (record ? { moduleObjects: record } : {});

/** What a load erased again (`LocalLoadResult`), in its answer: `erasuresOwed` whenever the platform sent any. */
const erasuresAnswer = (result: Pick<LocalLoadResult, 'erasuresOwed' | 'erasuresReapplied' | 'erasureIncomplete' | 'erasureFailure'>) => ({
  ...(result.erasuresOwed !== undefined ? { erasuresOwed: result.erasuresOwed } : {}),
  ...(result.erasuresReapplied !== undefined ? { erasuresReapplied: result.erasuresReapplied } : {}),
  ...(result.erasureIncomplete ? { erasureIncomplete: true as const } : {}),
  // The class or code only: the platform puts it on the ops row, and no message ever leaves the scope.
  ...(result.erasureIncomplete && result.erasureFailure ? { erasureFailure: result.erasureFailure } : {}),
});

/**
 * #2185: the reconcile's retirement report, parsed on the way OUT like `switchedOffAnswer`: a count
 * that does not parse is left out, and the platform then counts the retirements not finished.
 */
const retirementsAnswer = (leftOpen: number | undefined) => {
  const parsed = leftOpen === undefined ? undefined : z.number().int().nonnegative().safeParse(leftOpen);
  return parsed?.success ? { retirementsLeftOpen: parsed.data } : {};
};

/**
 * #2184: the types the scope has ever bound, parsed on the way OUT like `retirementsAnswer`: a list
 * that does not parse is left out, and the platform then reads the scope's bound types as unknown.
 */
const boundShapesAnswer = (types: string[] | undefined) => {
  const parsed = types === undefined ? undefined : z.array(z.string().min(1)).safeParse(types);
  return parsed?.success ? { boundShapeTypes: parsed.data } : {};
};

/**
 * #2430: the delivered connection grants a provision or reconcile skipped because they name a key
 * reserved to a system principal, parsed on the way OUT like the others and left out when empty, so
 * the platform reads the report where it reads the rest of the answer.
 */
/** App contracts step 5b: how many bound markers the host wrote and tombstoned, when it said. */
const contractBindingsAnswer = (applied: { bound: number; unbound: number } | undefined) => {
  const parsed = applied ? contractBindingsApplied.safeParse(applied) : undefined;
  return parsed?.success ? { contractBindings: parsed.data } : {};
};

const skippedConnectionGrantsAnswer = (skipped: { connectionId: string; permission: string }[] | undefined) => {
  const parsed = skipped?.length ? z.array(z.object({ connectionId: z.string().min(1), permission: z.string().min(1) })).safeParse(skipped) : undefined;
  return parsed?.success ? { skippedConnectionGrants: parsed.data } : {};
};

/** A kept copy's mark, as `/internal/kept-copy` answers it. */
const keptMark = z.object({
  carriedTo: z.string(),
  keptAt: z.string(),
  revision: z.string().nullable(),
  leftAgain: z.object({ to: z.string(), at: z.string() }).optional(),
  clearedOnly: z.object({ revision: z.string().nullable() }).optional(),
}) satisfies z.ZodType<KeptCopy>;

const discardKeptBody = z.object({
  scopeId: scopeIdOf,
  /** The kept copy's write revision as the operator read it; the discard is refused if it moved. */
  revision: z.string().min(1).nullable(),
  /** Where the scope runs now, and when, for the tombstone the discard leaves. */
  carriedTo: z.string().min(1),
  at: z.string().min(1),
  /** #2005: the directory's classification, sent when the scope is not primary. */
  markCopy: scopeLineage.optional(),
  /** #1722 (Codex #2008 r13): the load stamp read with `revision`; absent from an older platform. */
  loadStamp: z.string().min(1).nullable().optional(),
});

const storeMark = z.string().min(1).nullable();
const moveSealMs = z.number().int().positive().max(MOVE_SEAL_MAX_MS);
const moveSealBody = z.discriminatedUnion('act', [
  z.object({ scopeId: scopeIdOf, act: z.literal('seal'), moveId: z.string().min(1), ms: moveSealMs, expect: z.object({ loadStamp: storeMark, revision: storeMark }) }),
  z.object({ scopeId: scopeIdOf, act: z.literal('hold'), moveId: z.string().min(1), ms: moveSealMs, expect: z.object({ loadStamp: storeMark }) }),
  z.object({ scopeId: scopeIdOf, act: z.enum(['release', 'leave']), moveId: z.string().min(1) }),
  z.object({ scopeId: scopeIdOf, act: z.literal('open'), moveId: z.string().min(1).nullable() }),
]);

const wipeCarriedBody = z.object({
  scopeId: scopeIdOf,
  /** The stamp the carry read from its export; null for a store no load has stamped. */
  expectLoadStamp: z.string().min(1).nullable(),
  /** The write revision the carry read with it; null for a store never written. A platform that
   *  predates the field sends none, and the wipe is fenced on the stamp alone. */
  expectRevision: z.string().min(1).nullable().optional(),
  /** The scope does not route here: a copy changed in any way since the export is kept. */
  protectIfChanged: z.boolean().optional(),
  /** The move whose load is to go: only while the store still awaits it (`MoveAwaits`). */
  expectAwaits: z.string().min(1).optional(),
  /** The store refuses a wipe that reaches it later than this, and writes nothing. */
  notAfter: z.string().datetime().optional(),
  /** The script the data went to, and when, for the tombstone. */
  carriedTo: z.string().min(1),
  at: z.string().min(1),
  /** #2005 (Codex #2008 r10): the directory's classification, sent when the scope is not primary,
   *  so a copy made before the marker is marked by the wipe, whether it tombstones or keeps it. */
  markCopy: scopeLineage.optional(),
});

const restoreFields = z.object({
  /** #2016: the tenant the platform restores for, recorded as the scope's receipt in the load's own
   *  transaction. Required (#2035): a load that names none could land a store with no tenant record
   *  and no role rows (a dump from a world that keeps its roles elsewhere), which a CP-less door can
   *  hold no pair against. Refused before the store is touched, so the refusal writes nothing. */
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  /** #1742: as on the reconcile — applied to `scopeId`, in the restore's own event. */
  switchedOff: z.array(moduleIdOf).optional(),
  tenantHeld: z.array(moduleIdOf).optional(),
  /** #2029: the recorded-off peers, and (#2030) those held only by a tenant-level grant. */
  switchedOffPeers: z.array(verticalSlugOf).optional(),
  tenantHeldPeers: z.array(verticalSlugOf).optional(),
  /** #2045: each recorded-off subject's fence, by tuple subject. */
  switchFences: z.record(z.string().min(1), z.string().min(1)).optional(),
  /** #1869: the scope the dump was captured from. Only its node grants are re-pointed at
   *  `scopeId`; a platform that predates the field sends none, and the host falls back. */
  sourceScopeId: scopeIdOf.optional(),
  /** #1869: the platform exported these tables itself, so `sourceScopeId` is a fact and the
   *  re-point never falls back. Absent for a dump a caller supplied. */
  exact: z.boolean().optional(),
  /** #1722: the stamp a carry leaves on the copy it lands, so a later wipe of it can be fenced. */
  loadStamp: z.string().min(1).optional(),
  /** The move the load is for: the store stays shut until it is opened by that name (`MoveAwaits`). */
  awaits: z.string().min(1).optional(),
  /** #1722: the marker the carry read from this store; the load is refused if the store moved since. */
  expect: z.object({ loadStamp: z.string().min(1).nullable(), revision: z.string().min(1).nullable(), awaits: z.string().min(1).nullable().optional() }).optional(),
  /** #2005: the platform directory's classification of this scope, sent when it is not primary,
   *  so the restore marks it a copy in its own storage (and refuses if it classifies a primary).
   *  Absent from a platform that predates it: nothing is marked. */
  markCopy: scopeLineage.optional(),
  /** #1722: the copy move's lease. The store refuses the load, in its own transaction, once
   *  `notAfter` has passed. Absent from a platform that predates it, or outside a copy move. */
  fence: z.object({
    moveId: z.string().min(1),
    notAfter: z.string().datetime(),
    erasureEpoch: z.number().int().nonnegative(),
  }).strict().optional(),
  /** #5260: the platform carries this scope's attachment text after the load (`/internal/attachment-text`),
   *  so the load queues no extraction for the attachments it brings back. Absent from a platform that
   *  predates it, and from a load that carries nothing. */
  carriesAttachmentText: z.boolean().optional(),
  /** A person's way past the schema guard (`loadSchemaLoss`), sent only for a governed restore that asked. */
  acceptSchemaLoss: z.object({ reason: z.string().trim().min(1).max(500) }).strict().optional(),
  /** The subjects the platform's directory has erased in this scope or in the dump's source. This
   *  deployment holds no tombstones of its own, so they come with the load: owed before it, and
   *  erased again before the scope serves. Absent from a platform that predates it. */
  owedErasures: z.array(z.string().min(1).max(64)).max(OWED_ERASURE_STAGE_MAX).optional(),
  /** A stage of more owed subjects than one call carries (`/internal/owe-erasures`). */
  owedStage: z.string().length(26).optional(),
});

/** #5260: one carried attachment text row, as `/internal/attachment-text` serves and takes it. */
const attachmentTextRow = z.object({
  attachmentId: z.string().min(1),
  status: z.enum(['pending', 'indexed', 'empty', 'unsupported', 'failed']),
  extractor: z.string().nullable(),
  body: z.string().nullable(),
  bodyBytes: z.number().int().nonnegative().nullable(),
  truncated: z.boolean(),
  detail: z.string().nullable(),
  updatedAt: z.string().min(1),
  sha256: z.string().nullable().optional(),
});

/** #5260: the most a take's body may be, in characters: a page is at most 4 MiB of text, and JSON can spell a byte in six. */
const ATTACHMENT_TEXT_TAKE_MAX_BODY = 32 * 1024 * 1024;

/** #5260: a page of carried attachment text to take, with the fence the previous take answered. */
const attachmentTextTakeBody = z.object({
  scopeId: scopeIdOf,
  // A page the export serves is never longer (`ATTACHMENT_TEXT_TAKE_MAX_ROWS`).
  rows: z.array(attachmentTextRow).max(ATTACHMENT_TEXT_TAKE_MAX_ROWS),
  first: z.boolean(),
  last: z.boolean(),
  expect: z.object({ loadStamp: z.string().min(1).nullable(), revision: z.string().min(1).nullable() }).optional(),
});

const dumpTable = z.object({
  name: z.string(),
  ddl: z.string(),
  columns: z.array(z.string()),
  rows: scopeDumpRows,
  /** #2820: the table's own indexes and triggers; absent from a dump that predates them. */
  objects: z.array(scopeDumpObject).optional(),
  /** The kinds of object the dump looked for; absent from a dump written before it carried views. */
  objectKinds: z.array(z.string()).optional(),
});
const dumpTables = z.array(dumpTable);
/** #2450: a table's fragment in a page, with each row's source rowid on a page read under a capture. */
const pageTable = dumpTable.extend({ rowids: z.array(z.number().int()).optional() });

// #1869: `exact` vouches for a named source. Without one the host would silently fall back.
const namesSource = (b: { exact?: boolean; sourceScopeId?: string }) => !b.exact || b.sourceScopeId !== undefined;
const namesSourceRefusal = { message: '`exact` needs `sourceScopeId`, the scope the dump came from', path: ['exact'] };

const restoreBody = restoreFields.extend({ tables: dumpTables }).refine(namesSource, namesSourceRefusal);

/** #2450: `restoreBody` for a dump staged here page by page, named by its stage instead of carried. */
const owedErasuresBody = z.object({
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  stageId: z.string().length(26),
  subjects: z.array(z.string().min(1).max(64)).min(1).max(OWED_ERASURE_STAGE_MAX),
});
const restoreStagedBody = restoreFields.extend({ stageId: z.string().min(1) }).refine(namesSource, namesSourceRefusal);

/** #2450: one page of a dump to stage, numbered from 0. */
const stagePageBody = z.object({
  scopeId: scopeIdOf,
  stageId: z.string().min(1),
  seq: z.number().int().nonnegative(),
  tables: z.array(pageTable),
});

/** #2450: one batch of a capture's changes to apply to a stage, numbered after its pages. */
const stageChangesBody = z.object({
  scopeId: scopeIdOf,
  stageId: z.string().min(1),
  seq: z.number().int().positive(),
  tables: z.array(pageTable.extend({ deleted: z.array(z.number().int()) })),
});

/** D-84: a plugin's own scope, and the home scope of this app it is for. */
const pluginScopeRef = z.object({ scopeId: scopeIdOf, plugin: z.string().min(1) });
const pluginOfHomeBody = pluginScopeRef.extend({ tenantId: tenantIdOf, home: scopeIdOf }).strict();
const pluginSubjectBody = pluginOfHomeBody.extend({ subjectId: z.string().min(1) }).strict();
const pluginSubjectReadBody = pluginSubjectBody
  .extend({ cursor: z.string().min(1).optional(), limit: z.number().int().positive().optional() })
  .strict();
const pluginProvisionBody = pluginOfHomeBody
  .extend({
    /** This app, as the plugin's scope is to know its caller. */
    app: verticalSlugOf,
    /** The contracts of the plugin's this app uses as the person. */
    contracts: z.array(z.string().min(1)).min(1),
    /** This app's operation that says who a login is. */
    resolve: z.string().min(1),
    /** The plugin's version the install was reviewed at: refused where the script carries another. */
    version: z.string().min(1).optional(),
    /** The caller's word that the scope exists already, as on `/internal/provision`. */
    existing: z.literal(true).optional(),
  })
  .strict();
const pluginRestoreBody = pluginOfHomeBody
  .extend({
    tables: dumpTables,
    /** The scope of the plugin's the copy was taken of. */
    sourceScopeId: scopeIdOf.optional(),
    /** The marker the removal before it answered: the load is refused if the store was loaded or written since. */
    expect: z.object({ loadStamp: z.string().min(1).nullable(), revision: z.string().min(1).nullable() }).strict().optional(),
  })
  .strict();

const configureBody = z.object({
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  entries: z.array(z.object({ key: z.string().min(1), value: z.string() })).min(1),
});
/** The parsed configure body handed to `onConfigure`. */
export type ConfigureBody = z.infer<typeof configureBody>;

/**
 * A setting the platform removes is one it delivers: an app setting's own name, never a `substrat:`
 * entry, which has its own delivery and is replaced rather than removed.
 */
const removableSettingKey = z.string().max(128).regex(/^[A-Z][A-Z0-9_]*$/);

/**
 * What `/internal/configure` accepts: settings to store, settings to remove, or both, never one key in
 * both. A platform that predates removal sends no `remove`, so its body is `configureBody` as before.
 */
const configureRequest = z.object({
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  entries: z.array(z.object({ key: z.string().min(1), value: z.string() })).default([]),
  remove: z.array(removableSettingKey).max(100).optional(),
}).refine((b) => b.entries.length > 0 || (b.remove?.length ?? 0) > 0, { message: 'configure names a setting to store or to remove', path: ['entries'] })
  .refine((b) => !b.remove?.some((key) => b.entries.some((e) => e.key === key)), { message: 'a setting is stored or removed, not both', path: ['remove'] });

/** The settings `onUnconfigure` removes from one scope's config. */
export interface UnconfigureBody {
  tenantId: TenantId;
  scopeId: ScopeId;
  keys: string[];
}

const readPreviewConfigBody = z.object({
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  keys: z.array(z.string().min(1)).min(1),
});
export type ReadPreviewConfigBody = z.infer<typeof readPreviewConfigBody>;

/** `/internal/owner-claim` body (#925). `origin` is the instance's public origin, supplied by the
 *  platform (it owns the hostname directory; a dispatched `/internal` call carries no usable host). */
const ownerClaimBody = z.object({
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  origin: z.string().url(),
  /** The platform actor that asked (#1686) — optional, so a control plane from before it still mints. */
  actor: platformActorId.optional(),
});

/**
 * The member routes' bodies (#1150). `caller` is the person the platform is acting for — the
 * principal every write is bounded by. It is the platform's to name: these routes are behind
 * the platform gate, and the control plane takes it from the token it minted, never a body.
 */
const memberCaller = { tenantId: tenantIdOf, scopeId: scopeIdOf, caller: principalIdOf };
const memberInviteBody = z.object({
  ...memberCaller,
  origin: z.string().url(),
  roleKey: z.string().min(1),
  email: z.string().email().nullable(),
}).strict();
const memberRoleBody = z.object({ ...memberCaller, principal: principalIdOf, from: z.string().min(1), to: z.string().min(1) }).strict();
const memberRemoveBody = z.object({ ...memberCaller, principal: principalIdOf }).strict();

/** `/internal/role-seats/take-back` body (#3721): the scope, and the one seat staff named. No caller: staff act from outside the scope. */
const roleSeatTakeBackBody = roleSeatTakeBackInput.extend({ tenantId: tenantIdOf, scopeId: scopeIdOf }).strict();

/** `/internal/owner-transfer` body (#1665): the address plus `ownerTransferInput`'s two principals. */
const ownerTransferBody = ownerTransferPair
  .extend({ tenantId: tenantIdOf, scopeId: scopeIdOf })
  .strict()
  .refine(...distinctOwnerTransfer);

/** Why the directory refused a hand-over, as the platform reads it: every refusal wrote nothing. */
const ownerTransferRefusal: Record<Extract<OwnerTransferRecord, { outcome: 'refused' }>['reason'], string> = {
  unknown: 'has no owner of record here — nothing to hand over',
  'same-principal': 'cannot be handed to the principal that already owns it',
  unclaimed: 'has an unclaimed owner seat — claim it first, then hand it over',
  'not-owner': 'is not owned by `from` — the owner of record is someone else',
  'not-member': 'has no member `to` — no login in it is bound to `to`, and the new owner must be someone who can sign in',
  'no-role': 'has `to` as a login holding no role here — grant `to` a role first, then hand over',
  'in-flight': 'has another hand-over in flight — resend that one to finish it, or abandon it',
  wedged:
    'has this hand-over open, and it can no longer finish: `to` has since lost its login or its role here — abandon it, then hand over again',
};

/** #3365: a scope, and nothing else — the refill's body. */
const scopeBody = z.object({ tenantId: tenantIdOf, scopeId: scopeIdOf });
const retryIntentBody = z.object({ tenantId: tenantIdOf, scopeId: scopeIdOf, id: platformRequestId });
const retryDeliveryBody = z.object({
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  eventId: z.string().min(1).max(64),
  executorId: z.string().min(1).max(200),
});

const settleBody = z.object({
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  id: platformRequestId,
  status: platformRequestStatus,
  result: z.unknown().optional(),
  lastError: z.string().nullable().optional(),
  // #841. Optional so a control plane too old to attribute still settles — the column
  // then stays NULL, which reads as "nobody classified this" rather than a guess.
  failure: platformRequestFailure.nullable().optional(),
  // #2102: the outcome event the settle writes into the scope. Optional for the same reason.
  event: platformOutcomeEvent.nullable().optional(),
});

/** `/internal/mark-drained` body (#1334) — the stamp half of the Tier-2 drain. */
const markDrainedBody = z.object({
  scopeId: scopeIdOf,
  eventIds: z.array(z.string().min(1)).max(1000),
  drainedAt: instant,
});

/**
 * `/internal/redrain-events` body (#1334) — reopen stamped rows so the drain ships them
 * again. `drainedBefore` required, as on the platform verb: it is what keeps rows that
 * already reached a rebuilt table from being reopened and landing there twice.
 *
 * `/internal/redrain-count` (#1545) takes the same body: the count rehearses exactly the
 * window the reopen would touch, so anything it asked differently would be a rehearsal of
 * a different run. The two are separate PATHS for the reason written at the route.
 */
const redrainEventsBody = z.object({ scopeId: scopeIdOf, drainedBefore: instant });

/** `/internal/connector-invoke` body (#574) — one operation, invoked as the connection. */
const connectorInvokeBody = z.object({
  connectionId: connectionIdOf,
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  operation: z.string().min(1),
  input: z.unknown().optional(),
});

/** The `meta` field of a `/internal/connector-attachment` multipart body (#574). */
const connectorAttachmentMeta = z.object({
  connectionId: connectionIdOf,
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  // The bounds every door applies (`attachmentUploadFields`), so a refusal comes here as a 400
  // naming the field rather than from the host's own judge (#2519).
  entity: attachmentUploadFields.shape.entity,
  filename: attachmentUploadFields.shape.filename,
  contentType: attachmentUploadFields.shape.contentType,
  visibility,
});

/** The `/internal/connector-attachment-stream` metadata header (#2498): `meta`, plus the body's declared size. */
const connectorAttachmentStreamMeta = connectorAttachmentMeta.extend({
  size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});

/**
 * Read a multipart body into a `FormData`, holding what is buffered to `limit` bytes (#2538).
 * The count is of bytes as they arrive, so a body with no `Content-Length` (chunked) or one that
 * understates it stops at the bound all the same: the read is cancelled and `null` comes back,
 * never a partial form. A request with no body is parsed as it always was.
 */
async function readFormWithin(req: Request, limit: number): Promise<FormData | null> {
  if (req.body === null) return req.formData();
  let seen = 0;
  let over = false;
  const counted = req.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > limit) {
          over = true;
          controller.error(new Error('multipart body over its bound'));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
  try {
    return await new Response(counted, { headers: { 'content-type': req.headers.get('content-type') ?? '' } }).formData();
  } catch (e) {
    if (over) return null;
    throw e;
  }
}

/**
 * `JSON.stringify` whose output is printable ASCII, so it can ride a header whatever the
 * strings in it hold (#2519). JSON already escapes a control character or a lone surrogate;
 * what is left outside 0x20–0x7e (a non-ASCII character, DEL) becomes a `\uXXXX` escape, which
 * `JSON.parse` reads back to the same value. The result is still plain JSON, so a reader that
 * predates this parses it unchanged.
 */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[^\x20-\x7e]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * The most bytes the record header of a read-back may carry before its strings are cut (#2519). A
 * record made under `ATTACHMENT_FIELD_MAX` is under 8.2 KiB however it is escaped, so only a row
 * stored before those bounds can reach it, and a server's header limit starts at 16 KiB.
 */
const CONNECTOR_ATTACHMENT_RECORD_MAX_BYTES = 10 * 1024;

/** `text` cut to at most `max` UTF-16 units on a code-point boundary, the cut marked with `…`. */
function cutTo(text: string, max: number): string {
  if (text.length <= max) return text;
  let kept = '';
  for (const point of text) {
    if (kept.length + point.length > max - 1) break;
    kept += point;
  }
  return `${kept}\u2026`;
}

/**
 * The record as the read-back header carries it: {@link asciiJson}, and, when a row stored before
 * the upload bounds makes that too large, every string the header holds brought to its bound. A
 * header past the server's limit would make that file unreadable. A cut name or id ends in `…` so
 * it does not read as the stored one; a content type, which a cut would change the meaning of, is
 * replaced by `application/octet-stream`. The bytes, size, sha256, visibility and dates are exact,
 * and a record within the bounds is never touched.
 */
function recordHeader(record: AttachmentRecord): string {
  const whole = asciiJson(record);
  if (whole.length <= CONNECTOR_ATTACHMENT_RECORD_MAX_BYTES) return whole;
  const max = ATTACHMENT_FIELD_MAX;
  return asciiJson({
    ...record,
    entity: {
      entityType: cutTo(record.entity.entityType, max.entityType),
      entityId: cutTo(record.entity.entityId, max.entityId),
    },
    filename: cutTo(record.filename, max.filename),
    contentType: record.contentType.length <= max.contentType ? record.contentType : 'application/octet-stream',
    createdBy: cutTo(record.createdBy, max.createdBy),
  });
}

/**
 * A content type a response header accepts, else `application/octet-stream` (#2519). Both upload
 * routes store any non-empty string, and a header refuses anything outside printable ASCII or
 * with edge whitespace, and a stored row can hold one of any length, so over the upload bound it
 * falls back too. The record header carries the stored type (itself cut to the bound, see
 * {@link recordHeader}).
 */
function headerSafeContentType(contentType: string): string {
  // Bounded like the upload: a row stored before the bound can hold a type of any length.
  if (contentType.length > ATTACHMENT_FIELD_MAX.contentType) return 'application/octet-stream';
  return /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(contentType) ? contentType : 'application/octet-stream';
}

/** `/internal/system-switch` body (#1666) — the far end of `revokeFromSystem` / `restoreToSystem`. */
const systemSwitchBody = z.object({
  scopeId: scopeIdOf,
  moduleId: moduleIdOf,
  to: z.enum(['on', 'off']),
  // #1823: the platform read a live TENANT-level grant for the module, which this deployment
  // has no directory to read. Optional: a platform built before it sends none, and a module
  // whose only authority is a tenant grant then answers `held: false`, as it always did.
  tenantHeld: z.boolean().optional(),
  // #2045: the switch call's fence — the scope refuses a move older than the one it applied.
  // Optional: a platform built before it sends none, and the move applies as it always did.
  fence: z.string().min(1).optional(),
  // The tenant the platform switches for: the host holds the scope to it before anything moves (a
  // 409, nothing switched). Optional and additive, as on `connectorGrantBody`.
  tenantId: tenantIdOf.optional(),
});

/** `/internal/lifecycle` body (#1713) — the scope's lifecycle as the platform read it. */
const lifecycleBody = z.object({
  scopeId: scopeIdOf,
  lifecycle: scopeLifecycle,
  /** #2016: the tenant the directory holds the scope under; absent from an older platform. */
  tenantId: tenantIdOf.optional(),
});

/**
 * `/internal/vertical-invoke` body (#1706) — one operation, invoked as a PEER vertical.
 *
 * STRICT, and that is part of the contract rather than tidiness: the caller is `caller` and
 * nothing else. The body names no principal, session or capability, and one that tries is
 * refused. The only way a peer call runs as a person is `onBehalf` (#3161): a delegated token
 * the caller obtained at the issuer, which THIS app verifies itself (`delegatedPeer`) — its
 * audience must be this app and its actor an app this one takes such calls from. Nothing in the
 * body is believed for identity; a token that does not verify runs nothing.
 */
const verticalInvokeBody = z
  .object({
    // `asks` is not read from here: a caller's own `asks` is dropped, and the body's below is the one.
    caller: verticalCaller.omit({ asks: true }).extend({
      // D-96: the broker's write facts are covered by the body signature. Older doors strip this nested field.
      personWrite: z.object({ oneOwner: z.literal(true).optional(), boundHost: z.literal(true).optional() }).strict().optional(),
    }),
    /**
     * D-96 (#3436): the router reached this install only as the one whose call the caller is serving,
     * so the caller asks the person contract's questions and nothing else. A field of the strict body
     * rather than of `caller`, so a door from before it refuses the call whole instead of judging it
     * by `peers`.
     */
    asks: z.literal('person').optional(),
    tenantId: tenantIdOf,
    scopeId: scopeIdOf,
    operation: z.string().min(1),
    input: z.unknown().optional(),
    idempotencyKey: z.string().min(1).optional(),
    onBehalf: peerOnBehalf.optional(),
  })
  .strict();

/**
 * `/internal/vertical-run-status` body (D-90, K-77 step 3): the platform following a process the
 * calling app started by a queued call. STRICT, as the invoke body is: the caller is the platform's
 * word, and the run answers that app alone (`processRunStatusFor`).
 */
const verticalRunStatusBody = z
  .object({
    caller: verticalCaller.omit({ asks: true }),
    tenantId: tenantIdOf,
    scopeId: scopeIdOf,
    runId: z.string().min(1).max(64),
  })
  .strict();

/**
 * `/internal/platform-contract` body (D-94) — one operation of a contract the platform itself calls,
 * named by the member the control plane resolved from this deployment's model. STRICT, as the peer
 * body is: it names no principal, and the answer runs as the offering module's system principal.
 */
const platformContractBody = z
  .object({
    tenantId: tenantIdOf,
    scopeId: scopeIdOf,
    contract: z.string().min(1),
    member: z.string().min(1),
    operation: z.string().min(1),
    input: z.unknown().optional(),
  })
  .strict();

/** `/internal/peer-switch` body (#1706) — the far end of `revokeFromPeer` / `restoreToPeer`. */
const peerSwitchBody = z.object({
  scopeId: scopeIdOf,
  vertical: verticalSlugOf,
  to: z.enum(['on', 'off']),
  /**
   * #2030: the platform's directory holds a live TENANT-level `vertical:` grant for the peer.
   * This deployment has no directory to read it from, and a peer whose only authority on the
   * scope is that grant must still be switchable here. A platform built before it sends none.
   */
  tenantHeld: z.boolean().optional(),
  /** #2045: the switch call's fence. A platform built before it sends none. */
  fence: z.string().min(1).optional(),
});

/**
 * `/internal/exported-events` body (#1705 PR 2): the producer scope the platform resolved, and
 * the read it asks for. `input.consumer` is the platform's word for who receives, taken from its
 * directory. The producer then answers from its OWN exports and the consumer's grants here.
 */
const exportedEventsBody = z.object({ tenantId: tenantIdOf, scopeId: scopeIdOf, input: exportReadInput });

/** `/internal/import-events` body (#1705 PR 2): the consumer scope, and the batch to apply. */
const importEventsBody = z.object({ tenantId: tenantIdOf, scopeId: scopeIdOf, batch: importBatch });

/** `/internal/import-cursor` body (#1705 PR 3): the consumer scope, and the move the platform resolved. */
const importCursorBody = z.object({ tenantId: tenantIdOf, scopeId: scopeIdOf, at: importCursorMoveAt });

/** `/internal/connector-grant` body (#574) — the delivery half of `grantToConnection`. */
const connectorGrantBody = z.object({
  connectionId: connectionIdOf,
  scopeId: scopeIdOf,
  permission: permissionKeyOf,
  expiresAt: instant.optional(),
  // The tenant the platform grants for: the host holds the scope to it before it writes (a 409,
  // nothing granted). Optional: a control plane built before it sends none and is answered as
  // before. Additive both ways, since this object is not strict: a deployment built before it
  // drops the field.
  tenantId: tenantIdOf.optional(),
});

/**
 * `/internal/connector-entity-grant` body (#4857): `connectorGrantBody` on ONE entity of the scope.
 * A route of its own and a strict body, so a deployment built before it answers 404 and seats
 * nothing, where `/internal/connector-grant` would drop the entity and seat the key scope-wide.
 */
const connectorEntityGrantBody = connectorGrantBody.extend({ entity: entityRef }).strict();

/** `/internal/connector-revoke` body (#2732) — the delivery half of `revokeFromConnection`. */
const connectorRevokeBody = connectorGrantBody.omit({ expiresAt: true });

/** `/internal/connector-attachment-discard`: the attachment a streamed upload landed, named as the connection that landed it. */
const connectorAttachmentDiscardBody = z.object({
  connectionId: connectionIdOf,
  tenantId: tenantIdOf,
  scopeId: scopeIdOf,
  attachmentId: z.string().min(1).max(255),
});

/**
 * K-74: this deployment's delivery broker for one tenant, as the platform's doors reach it: the
 * relay's door (#3469), and the dead letter's (#3474: read, resend, discard, which
 * adapter-cloudflare's `DeliveryBrokerDeadLetterRpc` answers). A broker built before #3474 has no
 * dead-letter methods, and those doors answer 501.
 */
export interface DeploymentBroker {
  acceptRelayed(envelope: RelayEnvelope): Promise<RelayAnswer>;
  deadLetters?(opts: { receiver?: string; limit?: number; content?: boolean }): Promise<
    {
      messageId: string; receiver: string; kind: 'event' | 'intent'; type: string; tenantId: string; scopeId: string; committedAt: string;
      key: string | null; attempts: number; lastError: string | null; lastStatus: number | null;
      deadAt: number; expiresAt: number; resends: number; body?: string;
      /** #3474: brokers from the trace step on carry these. */
      traceId?: string | null; invocationId?: string | null;
    }[]
  >;
  resend?(messageId: string, receiver?: string): Promise<number>;
  discard?(messageId: string, receiver?: string): Promise<number>;
  /** #3877: what the broker still owes each receiver. A broker built before it has none, and the door answers 501. */
  deliveryQueue?(opts: { receiver?: string; limit?: number; content?: boolean }): Promise<Parameters<typeof queueOnTheWire>[0]>;
  /** #3877: end a receiver's pause now (its first send is still the probe). True when there was one. */
  resumeReceiver?(receiver: string): Promise<boolean>;
  /** #3877: a waiting delivery due now, its lane not jumped. Returns the deliveries moved. */
  sendNow?(messageId: string, receiver?: string): Promise<number>;
}

export interface PlatformSurfaceDeps<Env> {
  /**
   * The secret that gates every `/internal` call, read off the worker env. Unset ⇒ every
   * call 403s — `assertPlatformCall` fails closed (an open provisioning endpoint lets a
   * stranger mint tenants inside the vertical).
   */
  platformSecret: (env: Env) => string | undefined;
  /** The scope host for THIS deployment — the data DOs live here (K-31). */
  hostFor: (env: Env) => VerticalScopeHost;
  /** The vertical's own role definitions — re-projected after BOTH provision and restore. */
  roles: RoleDefinition[];
  /**
   * The role the installing owner is granted, at scope level (`hr-admin`, `admin`, …). A scope type
   * that declares its own `ownerRole` (#3962) seats that one instead, at provisioning and hand-over.
   */
  ownerRoleKey: string;

  /**
   * Vertical-specific provision side effect — the pending-owner TOFU claim, and for a
   * multi-site vertical the site-registry write. Runs after the scope's own state is set
   * up. Optional: a vertical with no owner-of-record store omits it.
   *
   * A reconcile runs it too, without `slug` and `name`. For a scope of another type than `home` it names the
   * `scopeType`, and for a child its parent (`childOf`, and `parentScopeId` as at its provision), so a
   * hook that treats them apart does the same both times (#4137). A sibling's `parentScopeId` is the
   * scope that asked, which nothing keeps, so a reconcile of a sibling names none.
   *
   * A body naming `ownerEmail` (#3202) must be answered `{ ownerAddressReserved: true }`, or the
   * route refuses the provision (501): pass the address to vertical-auth's `setPendingOwner` and
   * return what it answers. A vertical without the hook cannot reserve one, and is refused alike.
   */
  onProvision?: (env: Env, body: ProvisionBody) => Promise<void | ProvisionHookAnswer>;
  /**
   * Re-source a reconcile's owner from the vertical's durable owner-of-record (#332).
   * Return `null` when there is no record (⇒ 409). Omit entirely and
   * `/internal/reconcile` answers 501 — the vertical keeps no owner-of-record — unless the caller
   * sends `ownerless: 'seat'` (the platform's sweep and `substrat scope provision`), which then
   * gets the ownerless reconcile (#2263): the declared tuples seated, and nothing else.
   */
  resolveOwner?: (
    env: Env,
    ref: { tenantId: TenantId; scopeId: ScopeId },
  ) => Promise<PrincipalId | null>;
  /**
   * Persist per-instance config (the dashboard's Env tab). Omit ⇒ `/internal/configure`
   * answers 501 — the vertical stores no per-scope config.
   */
  onConfigure?: (env: Env, body: ConfigureBody) => Promise<void>;
  /**
   * Remove settings the platform delivered (the dashboard's Env tab removing a value), so the scope
   * reads each as unset. Omit ⇒ a removal is not applied and the answer names nothing removed, which
   * the platform reports as the app still holding the value. Only app setting names reach it, never a
   * `substrat:` entry. Answers the keys it removed when that is fewer than it was handed.
   */
  onUnconfigure?: (env: Env, body: UnconfigureBody) => Promise<void | string[]>;
  /**
   * D-84: the settings of a home scope that say which plugins run inside it (`pluginSetting`), read and written
   * by the platform's plugin routes. Supplied by a door that answers a plugin's contracts from them (the
   * generated entry's). Omit ⇒ `/internal/plugins/provision`, `remove` and `delete-scope` answer 501.
   */
  pluginSettings?: {
    read(env: Env, home: { tenantId: TenantId; scopeId: ScopeId }): Promise<Record<string, string>>;
    write(env: Env, home: { tenantId: TenantId; scopeId: ScopeId }, key: string, value: string): Promise<void>;
  };
  /** Read requested per-scope settings for a preview fork; the platform asks only for declared, non-secret opt-ins. */
  onReadPreviewConfig?: (env: Env, body: ReadPreviewConfigBody) => Promise<Record<string, string>>;
  /**
   * The scope's owner seat as the platform may see it (#925) — claimed, unclaimed (and whether
   * a plain first sign-in still claims it), or unknown. Omit ⇒ `/internal/owner-seat` answers
   * 501: the vertical keeps no owner seat (it binds logins some other way).
   */
  ownerSeat?: (env: Env, ref: { tenantId: TenantId; scopeId: ScopeId }) => Promise<z.input<typeof ownerSeat>>;
  /**
   * Mint a short-lived claim link for an UNCLAIMED owner seat (#925) — what the dashboard
   * hands the installer once the first-sign-in window has closed (or instead of relying on
   * it). Return `null` when the seat is already claimed (⇒ 409). The link is answered to the
   * platform and never persisted by it; the vertical stores only the secret's hash. Omit ⇒
   * `/internal/owner-claim` answers 501. vertical-auth's `mintOwnerClaimLink` is the reference:
   * since #1686 the link is a `become` capability, and `input.actor` is the platform actor that
   * asked — recorded as its minter — when the control plane names one.
   */
  mintOwnerClaim?: (
    env: Env,
    ref: { tenantId: TenantId; scopeId: ScopeId },
    input: { origin: string; actor?: PlatformActorId },
  ) => Promise<OwnerClaimLink | null>;
  /**
   * Move the scope's owner of record from `from` to `to` (#1665). vertical-auth's IdentityDO
   * `transferOwner` is the reference, and the route below says what runs around it. Omit ⇒
   * `/internal/owner-transfer` answers 501, like the other owner-seat verbs.
   */
  transferOwner?: (
    env: Env,
    ref: { tenantId: TenantId; scopeId: ScopeId },
    /** `toHoldsRole`: the host's read of whether `to` holds a role the scope can expand. */
    input: { from: PrincipalId; to: PrincipalId; toHoldsRole: boolean },
  ) => Promise<z.input<typeof ownerTransferRecord>>;
  /**
   * Close the hand-over `from → to` once `/internal/owner-transfer` has seated and revoked around
   * it (#1665), so a repeat reads `done` and moves nothing. IdentityDO `completeOwnerTransfer`
   * is the reference. Required with `transferOwner`: the route answers 501 without both.
   */
  completeOwnerTransfer?: (
    env: Env,
    ref: { tenantId: TenantId; scopeId: ScopeId },
    input: { from: PrincipalId; to: PrincipalId },
  ) => Promise<boolean>;
  /**
   * Abandon the OPEN, WEDGED hand-over `from → to` without finishing it (#1665): no seat, no
   * revoke, the record left on `to`. `not-open` and `healthy` (it can still finish) are 409s that
   * wrote nothing. IdentityDO `abandonOwnerTransfer` is the reference. Omit ⇒ an abandon 501s.
   */
  abandonOwnerTransfer?: (
    env: Env,
    ref: { tenantId: TenantId; scopeId: ScopeId },
    input: { from: PrincipalId; to: PrincipalId; toHoldsRole: boolean },
  ) => Promise<z.input<typeof ownerTransferAbandon>>;
  /**
   * Let the platform manage this vertical's members (#1150) — the dashboard's Members section.
   * Omit ⇒ every `/internal/members*` route answers 501: the vertical declares no member roles.
   */
  members?: MembersHook<Env>;
  /**
   * K-63 (#3624): remove a person the master erased — their login and seat rows, the roles seated
   * for them and their logins' bindings — from one scope of this dependent, at
   * `/internal/people/erase`. `workerDoor({ people })` supplies it. Omit ⇒ that route answers 501:
   * the vertical owns its people, and the platform asks it nothing.
   */
  erasePerson?: (env: Env, ref: { tenantId: TenantId; scopeId: ScopeId }, principal: PrincipalId) => Promise<PersonErasure>;
  /**
   * K-67: the logins (`sub`s) the app's identity directory binds to a person in one scope, at most
   * `limit`, read and never removed, at `/internal/people/logins`. An erasure turns each into the
   * store actor the router signed for it. `workerDoor` supplies it. Omit ⇒ that route answers 501,
   * and an erasure that needs it names the person's sign-ins itself.
   */
  loginsOf?: (env: Env, ref: { tenantId: TenantId; scopeId: ScopeId }, principal: PrincipalId, limit: number) => Promise<string[]>;
  /**
   * Vertical-specific delete-scope side effect — e.g. drop the scope from a deployment
   * sweep roster (#461) so its alarm never wakes a reaped scope. Runs after the host has
   * wiped the scope's storage. The tenant is supplied by current control planes;
   * older callers omit it, so hooks that need it should handle that case. Optional.
   */
  onDeleteScope?: (env: Env, scopeId: ScopeId, tenantId?: TenantId) => Promise<void>;
  /**
   * The vertical's own connectors (`defineConnectors`, `@substrat-run/vertical-host/connectors`),
   * served at `/internal/connector-call`. Omit ⇒ that route answers 501.
   */
  connectors?: VerticalConnectors;

  /**
   * K-74 (#3469): this deployment's delivery broker for a tenant, which takes what another app's
   * broker relays here through the router (`/internal/broker-relay`). Omitted, or answering null,
   * the doors reach the platform's broker the upload supplies (`SUBSTRAT_DELIVERY_BROKER`). With
   * neither, the relay door answers 404, which the router reads as `no-broker`: the sender settles
   * it and the existing path still carries the message. No vertical passes one yet.
   *
   * #3639 (D-83): `environment` names a named environment's broker, for the dead-letter doors and for
   * a relay between two environments' brokers (#3530), which the router carries only while switched
   * to; absent is production's.
   */
  deliveryBroker?: (env: Env, tenantId: string, environment?: string) => DeploymentBroker | null;

  /**
   * The vertical's sample world (#3108), for a seeded preview: `/internal/seed-world` seats it and
   * `/internal/personas` lists who it offers. `workerDoor`'s `platform` supplies it when the worker
   * names its `world`. Omit ⇒ both routes answer 501.
   */
  seedWorld?: SeedWorldHook<Env>;

  /**
   * #4737: the reads this app serves to staff, by name (`staffReadName`). The control plane asks
   * for one at `GET /internal/staff-read/<name>` for one scope, as a staff member, and records the
   * read in the access log under them; `GET /internal/staff-reads` lists the names. Nothing else
   * under `/internal/*` is reachable that way, so a read an app does not name here is not a staff
   * read, whatever route it also serves. Omit ⇒ the app serves none.
   */
  staffReads?: Readonly<Record<string, StaffRead>>;

  /**
   * The app's service accounts, for a preview of it (#4322): `/internal/service-accounts` reads the
   * ones recorded for a scope and `/internal/service-accounts/carry` records them in a copy.
   * `workerDoor`'s `platform` supplies it when the worker names its `services`. Omit ⇒ the app has none.
   */
  serviceAccounts?: ServiceAccountsHook<Env>;

  /**
   * This app's OIDC client id, the answer to the built-in `PEER_CLIENT_OPERATION` (#3161), which
   * a caller names as `audience` when it asks the issuer for a token to call this app as a
   * person. `workerDoor`'s `platform` supplies it. Omit ⇒ `{ clientId: null }`: this app signs
   * nobody in at an issuer.
   */
  peerClient?: (env: Env, node: { tenantId: TenantId; scopeId: ScopeId }) => Promise<PeerClientAnswer>;
  /**
   * Who a peer call carrying `onBehalf` is made for (#3161): the token verified by this app, and
   * the person it names admitted as their own sign-in would be, or found bound here by an app that
   * owns its people (D-96). `workerDoor`'s `platform` supplies it when the worker names `people` or
   * `delegations`. Omit ⇒ every such call is refused (403): this app takes no calls for a person.
   * The caller is the platform's, never the body's, and so is `facts`.
   */
  delegatedPeer?: (
    env: Env,
    node: { tenantId: TenantId; scopeId: ScopeId },
    caller: VerticalCaller,
    token: string,
    facts?: DelegatedPeerFacts,
  ) => Promise<DelegatedPeerAnswer>;

  /**
   * Extra error mapping, tried BEFORE the default envelope. Return a `{status, message}`
   * to override, or `undefined` to fall through to the default. Use it for a vertical's
   * own domain errors; the platform routes here never need it.
   */
  mapError?: (err: unknown) => { status: number; message: string } | undefined;
}

/**
 * What the router says about a call for a person beside it, read off its request (D-96). `oneOwner`:
 * the registry says one owner holds the calling app and this one, so an
 * call may write. `boundHost`: this install's people binding names the caller, so its call as
 * the declared people master may write. Without either fact, the call reads.
 */
export interface DelegatedPeerFacts {
  oneOwner?: true;
  boundHost?: true;
}

/**
 * `PlatformSurfaceDeps.delegatedPeer`'s answer: the person, the keys the token delegates (a
 * ceiling over what they hold, never a grant), and the app acting for them — or why not.
 * `readOnly` holds the call to reads (D-96). `not-delegated`: no delegation of an app that owns its
 * people names the caller on the `peer` channel. `caller-conflict`: the platform cannot tell which
 * instance of the caller to ask for its client.
 */
export type DelegatedPeerAnswer =
  /** `roles` (D-96): this app's roles the person holds for this one call, as the calling install answered. Seated nowhere. */
  /** `bound` (D-89, row 14): keys delegated through a contract, which the scope host counts only for an install bound for it. */
  | { admitted: true; principal: PrincipalId; scope: string[]; actor: string; readOnly?: true; roles?: string[]; bound?: { contract: string; keys: string[] }[] }
  | { admitted: false; reason: DelegatedRefusal | 'not-delegated' | 'caller-conflict' };

/** What a refused call for a person is told, whatever the reason: the reason is the operator's. */
const ON_BEHALF_REFUSED = 'this call for a person was refused';

/**
 * What a call for a person is told when this app cannot tell which instance of its master to ask
 * (#3436): a configuration gap a tenant admin settles by binding one, which a retry never fixes.
 */
const ON_BEHALF_MASTER_CONFLICT =
  'this call for a person cannot be answered: the tenant runs more than one instance of the app this one takes its people from, ' +
  'and this app is not bound to one that is live; a tenant admin binds the instance on this app\'s page';

/** What a peer call is told when its body does not match the caller its envelope signed (K-66). */
const SIGNED_CALLER_REFUSED = 'this call does not match the caller its envelope names';

/**
 * Why a peer invocation's body disagrees with what its verified version 2 envelope signs (K-66), or
 * null when it agrees. The caller app and scope the router wrote from the dispatch must be the body's
 * `caller`, and the actor must bind exactly what the body carries: `app` with no `onBehalf`, the
 * SHA-256 of the very token it carries, or, on a call signed for the platform, no caller and no
 * `onBehalf`. A different token under a signed person line is refused here, before it is verified.
 * Only ever asked with a verified envelope's lines; a call that carries none is judged as before.
 */
async function signedCallerMismatch(
  signed: WireVerifiedCaller,
  body: { readonly caller: VerticalCaller; readonly onBehalf?: { readonly token: string } },
): Promise<string | null> {
  if (signed.callerApp === null) return signed.actor === 'platform' && body.onBehalf === undefined ? null : 'actor';
  if (body.caller.vertical !== signed.callerApp || body.caller.scope !== signed.callerScope) return 'caller';
  const bound = body.onBehalf === undefined ? 'app' : await wirePersonActor(body.onBehalf.token);
  return signed.actor === bound ? null : 'actor';
}

/**
 * #4737: one read an app serves to staff. It is handed the scope the control plane checked, the query
 * staff gave (never `tenantId` or `scopeId`, which are the platform's), and `sql`, the scope's
 * read-only console (`introspectScopeQuery`): one statement, refused if it writes, alters the schema
 * or changes the session, with the adapter's own read-only backstop behind it, and refused, as the
 * console refuses it, if it reads what the console hides (`hiddenQueryRefusal`: the journal's
 * `payload` and `result`, a copy's working tables). It is handed no `env` and no host, so nothing the
 * platform hands it can write. A value from `query` goes in `params`, bound to the statement's `?`
 * placeholders, never written into the statement. The answer is JSON; the control plane withholds one
 * over 1 MiB, or one that carries the platform's credential.
 */
export type StaffRead = (read: {
  tenantId: TenantId;
  scopeId: ScopeId;
  query: Record<string, string>;
  sql: (statement: string, params?: ScopeQueryParams) => Promise<ScopeQueryResult>;
}) => Promise<unknown>;

/** A deployment's sample world, as `/internal/seed-world` and `/internal/personas` serve it (#3108). */
export interface SeedWorldHook<Env> {
  /** The personas a seeded preview offers: the home cast, never an outsider. */
  personas: readonly SeededPersona[];
  /** Seat them in the body's scope, and build the world's records when `build` says so. */
  seat(env: Env, body: SeedWorldBody): Promise<void>;
}

/** An app's service accounts, as a preview of it is given them (#4322). */
export interface ServiceAccountsHook<Env> {
  /** The accounts recorded for the scope, and nothing else its directory holds. */
  read(env: Env, node: { tenantId: TenantId; scopeId: ScopeId }): Promise<ServiceAccounts>;
  /** Record a source's accounts in the body's scope, which the route has found to be a copy. */
  carry(env: Env, body: CarryServiceAccountsBody): Promise<CarriedServiceAccounts>;
}

/**
 * Mount the platform's `/internal/*` contract and the guaranteed error envelope onto a
 * vertical's Hono app. Call it once; it registers the platform-secret gate (one
 * middleware, not a per-route try/catch), every `/internal` route, and `app.onError`.
 *
 * Hono keeps the LAST-registered `onError`, so mounting the surface installs the envelope
 * — there is no "mounted the routes but forgot the handler" state. A vertical keeps its
 * own user-facing surface (`/api/auth`, `/me`, `/op`, …) on the same `app`.
 */
export function mountPlatformSurface<Env extends object>(
  app: Hono<{ Bindings: Env }>,
  deps: PlatformSurfaceDeps<Env>,
): void {
  // #1902: the host the platform's sweeper runs passes through, when the upload supplied one
  // (`scope-sweep-host.ts`). Registered on every mount, since nothing at mount time can tell
  // a hosted script from a local one, and a registration nobody reads costs nothing.
  registerScopeSweepHost(deps.hostFor as (env: never) => unknown);
  // #3540: and for the vertical's own scope object, whose due alarm runs its work due by event
  // through this host rather than asking the sweeper to (`SCOPE_DUE_HOST_KEY` says why a key of its own).
  (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(SCOPE_DUE_HOST_KEY)] = deps.hostFor;
  // #3466: what the uploader reads from the bundle's text before it switches the signed calls on.
  (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(DOOR_HANDS_SIGNED_KEY)] = true;
  if (deps.connectors !== undefined && !isVerticalConnectors(deps.connectors)) {
    throw new Error('mountPlatformSurface: connectors must be the value defineConnectors returns');
  }

  // ── ONE gate for the entire surface (replaces the per-route copy-pasted try/catch) ──
  // The status `onError` below answers a throw with — and the peer route's line with it (#2192).
  const decideStatus = (err: unknown): ErrorClassification => {
    const mapped = deps.mapError?.(err);
    return mapped
      ? { status: mapped.status as ContentfulStatusCode, message: mapped.message }
      : (classifyError(err) ?? { status: 400 as ContentfulStatusCode, message: messageOf(err) });
  };
  app.use('/internal/*', async (c, next) => {
    try {
      assertPlatformCall(c.req.raw.headers, { expectedSecret: deps.platformSecret(c.env) });
    } catch (e) {
      if (e instanceof PlatformCallError) throw new HTTPException(403, { message: e.message });
      throw e;
    }
    await next();
  });

  // ── Generic host-delegating routes: zero vertical-specific behaviour, cannot drift ──

  /**
   * The routes the platform calls that make several scope calls, run the app's own function or reach no scope
   * method. A per-call proof cannot hold them, so the check is the route's own: with the signed platform switch
   * on, they ask for the platform's verified caller, which the entry records from the envelope it verified
   * (method, path, body, audience, tenant and scope, with a nonce spent for a call that changes state, issuer
   * and actor both `platform`). Off, which is the default, every one is admitted as before.
   */
  let unverifiable = false;
  const platformCallOnly = async (c: Context<{ Bindings: Env }>, next: () => Promise<void>): Promise<void> => {
    if (platformSwitchOn(c.env)) {
      const caller = wireVerifiedCallerOf(c.req.raw);
      if (caller?.iss !== 'platform' || caller.actor !== 'platform') {
        // A deployment that verifies no platform envelope at all can never admit these: say so, once, in its
        // log, rather than leaving each route to fail on its own.
        const e = c.env as Record<string, unknown>;
        const verifies = wireStateOf({ routerKeys: e[WIRE_ROUTER_KEYS_VAR], platformKeys: e[WIRE_PLATFORM_KEYS_VAR], state: e[WIRE_STATE_VAR] }) !== 'legacy-only';
        if (!verifies && !unverifiable) {
          unverifiable = true;
          console.warn(JSON.stringify({ host: 'platform-call-unverifiable', detail: 'the signed platform switch is on and this deployment verifies no control plane envelope (no platform keys, or wire state legacy-only): the routes that need a signed call refuse every call' }));
        }
        throw substratError(
          'forbidden',
          verifies ? 'this route answers only a call the control plane signed' : 'this route answers only a call the control plane signed, and this deployment verifies none (no platform keys)',
        );
      }
    }
    await next();
  };
  for (const path of [...WIRE_PLATFORM_CALL_ONLY_PATHS, ...WIRE_PLATFORM_CALL_ONLY_PREFIXES.map((prefix) => `${prefix}*`)]) {
    app.use(path, platformCallOnly);
  }

  // The full dump behind a governed `scope pull` (preview-and-snapshots.md §8): the one
  // /internal verb that deliberately moves scope bytes out; the control plane is the gate.
  // #1722: `stamp=1` is a carry's export. The store's load stamp then rides a header, read with
  // the dump in one DO call (and minted when the store has none, which is a write: only a carry
  // asks for it), so the body stays the bare table list every platform reads.
  /**
   * #3466, Track B row 25: the host a door route the control plane calls serves it with. While
   * `SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM` is on, it hands the scope's supervisor what the door
   * received (the control plane's envelope and signature, the request line and the exact body) on
   * the calls the supervisor holds to it, which then verifies them itself: the script's isolate runs
   * the app's code, so what the platform entry verified here is not believed there. Off, or on a host
   * that takes no proof, it is the route's host as before. The body is read once, as text, and the
   * route's own read of it is answered from Hono's cache.
   */
  const platformSwitchOn = (env: Env): boolean => supervisorSignedRelayOn((env as Record<string, unknown> | undefined)?.[SUPERVISOR_SIGNED_PLATFORM_VAR]);

  async function signedHostFor(c: Context<{ Bindings: Env }>): Promise<VerticalScopeHost> {
    const host = deps.hostFor(c.env);
    if (!host.withPlatformProof || !platformSwitchOn(c.env)) {
      return host;
    }
    const body = c.req.method === 'GET' || c.req.method === 'HEAD' ? '' : await c.req.text();
    const proof = signedPlatformProofOf(c.req.raw, body);
    // A call with no envelope is still held: the supervisor refuses it, and a delete asks before it wipes.
    return host.withPlatformProof(proof);
  }

  app.get('/internal/export', async (c) => {
    const scopeId = scopeIdOf.parse(c.req.query('scopeId'));
    const host = await signedHostFor(c);
    if (c.req.query('stamp') !== '1' || !host.exportScopeStampedLocal) {
      return c.json(jsonTables(await host.exportScopeLocal(scopeId)));
    }
    const { tables, loadStamp, revision } = await host.exportScopeStampedLocal(scopeId);
    if (loadStamp) c.header(LOAD_STAMP_HEADER, loadStamp);
    if (revision) c.header(WRITE_REVISION_HEADER, revision);
    return c.json(jsonTables(tables));
  });

  // The write half (§8): load a dump into one scope, replacing its data — the governed
  // restore/backout, and the data hop of adopt-serving (#286). After the import the
  // vertical's OWN role definitions are re-projected: a dump from a CP-full world carries
  // tuples but no role definitions, so without the repair every check denies while /me
  // still names the role. Roles are code-defined, so re-projecting is always safe.
  // One page of the subjects a coming restore owes, for a list longer than one restore body carries:
  // staged under `stageId`, owed only once the restore naming it (`owedStage`) starts loading.
  app.post('/internal/owe-erasures', async (c) => {
    const host = await signedHostFor(c);
    const body = owedErasuresBody.parse(await c.req.json());
    if (!host.stageOwedErasuresLocal) throw new HTTPException(501, { message: 'this deployment cannot stage owed erasures' });
    return c.json(await host.stageOwedErasuresLocal(body.scopeId, body.stageId, body.subjects));
  });

  app.post('/internal/restore', async (c) => {
    const host = await signedHostFor(c);
    const body = restoreBody.parse(await c.req.json());
    // #2447: the role set the repair below defines, judged before the dump is imported, against the
    // dump's own roles and seats, which are what the scope will store.
    const roleRefusal = (await host.roleSetRefusalLocal?.(body.scopeId, deps.roles, { tenantId: body.tenantId, tables: body.tables })) ?? null;
    // #3721: judged against the dump's seats, so a dump captured from another scope (a preview's fork)
    // names that scope as the one holding them.
    if (roleRefusal) {
      throw new HTTPException(409, {
        message: `scope ${body.scopeId}: the app's roles cannot be defined here: ${roleRefusal}.${loadedFromScopeNote(body.scopeId, body.sourceScopeId)} Nothing was restored.`,
      });
    }
    const result = await host.restoreScopeLocal(body.scopeId, body.tables, {
      switchedOff: body.switchedOff,
      tenantHeld: body.tenantHeld,
      switchedOffPeers: body.switchedOffPeers,
      tenantHeldPeers: body.tenantHeldPeers,
      switchFences: body.switchFences,
      sourceScopeId: body.sourceScopeId,
      exact: body.exact,
      loadStamp: body.loadStamp,
      ...(body.awaits ? { awaits: body.awaits } : {}),
      expect: body.expect,
      markCopy: body.markCopy,
      tenantId: body.tenantId,
      fence: body.fence,
      ...(body.carriesAttachmentText ? { carriesAttachmentText: true } : {}),
      ...(body.owedErasures ? { owedErasures: body.owedErasures } : {}),
      ...(body.owedStage ? { owedStage: body.owedStage } : {}),
      ...(body.acceptSchemaLoss ? { acceptSchemaLoss: body.acceptSchemaLoss } : {}),
      // #2531: the repair rides the load, judged on the seats it writes, in its transaction.
      roles: deps.roles,
    });
    await repairRolesUnlessProjected(host, body.tenantId, body.scopeId, result);
    return c.json({
      tables: result.tables,
      ...switchedOffAnswer(result.switchedOff),
      ...moduleObjectsAnswer(result.moduleObjects),
      ...(result.schemaRecord ? { schemaRecord: result.schemaRecord } : {}),
      ...erasuresAnswer(result),
    });
  });

  /**
   * #2531: the restore's role repair, when the load did not say it ran it in its own transaction (a
   * host built before that, or a retry answered as already applied): `projectRolesLocal`, which a
   * host with the in-unit judgement also judges in its projection's unit.
   */
  async function repairRolesUnlessProjected(
    host: VerticalScopeHost,
    tenantId: TenantId,
    scopeId: ScopeId,
    result: { rolesProjected?: true },
  ): Promise<void> {
    if (result.rolesProjected === true) return;
    await host.projectRolesLocal(tenantId, scopeId, deps.roles);
  }

  // #2450: the same move in pages, for a scope too large to cross in one call. A page of the export,
  // a page staged into the destination, and the restore from the stage, which runs exactly what
  // `/internal/restore` runs. A host built before them answers 501, and the platform carries the
  // scope whole.
  app.get('/internal/export-page', async (c) => {
    const scopeId = scopeIdOf.parse(c.req.query('scopeId'));
    const host = await signedHostFor(c);
    if (!host.exportScopePageLocal) return refuseStatus(c, 501, 'this deployment exports a scope only whole (#2450) — redeploy it');
    const cursor = c.req.query('cursor');
    // `stamp=1` is a carry's export, as on `/internal/export`: its first page mints the load stamp.
    // `capture=<copy id>`: the pages of a copy that catches up on the writes taken meanwhile.
    const capture = c.req.query('capture');
    // #3232 `sample=<json>`: a sampled copy, its plan (`{ rows }` on the first page, the floors after).
    const sample = sampleQuery(c.req.query('sample'));
    const page = await host.exportScopePageLocal(scopeId, cursor ? cursor : null, {
      stamp: c.req.query('stamp') === '1',
      ...(capture ? { capture } : {}),
      ...(sample ? { sample } : {}),
    });
    return c.json({ ...page, tables: jsonTables(page.tables) });
  });

  // #3232: how many rows a copy of the scope would move, read before a fork starts, so a fork too
  // costly to copy is refused before it writes anything. `sample=<rows>` counts that sample instead.
  // #4737: the reads the app declares it serves to staff. Only a declared name, as the record's
  // own key, is answered; an inherited one (`constructor`) is not a declaration.
  app.get(STAFF_READS_LIST_PATH, (c) => c.json({ reads: Object.keys(deps.staffReads ?? {}) }));
  app.get(`${STAFF_READ_PATH}:name`, async (c) => {
    const name = c.req.param('name');
    const reads = deps.staffReads ?? {};
    const read = Object.hasOwn(reads, name) ? reads[name] : undefined;
    if (!read) return refuse(c, 'not_found', `this app serves no staff read named ${name}`);
    const { tenantId, scopeId, ...query } = c.req.query();
    const node = z.object({ tenantId: tenantIdOf, scopeId: scopeIdOf }).safeParse({ tenantId, scopeId });
    if (!node.success) return refuse(c, 'validation_failed', 'a staff read names its tenantId and scopeId');
    const host = await signedHostFor(c);
    const sql = async (statement: string, params?: ScopeQueryParams) => {
      const hidden = hiddenQueryRefusal(statement);
      if (hidden) throw substratError('validation_failed', hidden);
      return host.introspectScopeQuery(node.data.scopeId, {
        sql: statement,
        ...(params === undefined ? {} : { params: scopeQueryParams.parse(params) }),
      });
    };
    return c.json((await read({ ...node.data, query, sql })) ?? null);
  });

  app.get('/internal/copy-estimate', async (c) => {
    const scopeId = scopeIdOf.parse(c.req.query('scopeId'));
    const host = deps.hostFor(c.env);
    if (!host.estimateScopeCopyLocal) return refuseStatus(c, 501, 'this deployment cannot estimate a copy (#3232) — redeploy it');
    const rows = c.req.query('sample');
    const sample = rows === undefined ? undefined : { rows: scopeDumpSample.shape.rows.parse(Number(rows)) };
    return c.json(await host.estimateScopeCopyLocal(scopeId, sample ? { sample } : {}));
  });

  // #2450: a copy that needs no quiet moment. The capture its first page opened logs every row the
  // scope takes meanwhile; these batches carry them to the stage until none are left. A host built
  // before them answers 501, and the platform copies at a quiet moment instead.
  app.post('/internal/export-changes', async (c) => {
    const host = await signedHostFor(c);
    if (!host.exportScopeChangesLocal) return refuseStatus(c, 501, 'this deployment cannot catch a copy up (#2450) — redeploy it');
    const body = z
      .object({ scopeId: scopeIdOf, copyId: z.string().min(1), seq: z.number().int().nonnegative(), sample: scopeDumpSample.optional() })
      .parse(await c.req.json());
    const changes = await host.exportScopeChangesLocal(body.scopeId, body.copyId, body.seq, body.sample ? { sample: body.sample } : {});
    return c.json({ ...changes, tables: jsonTables(changes.tables) });
  });

  app.post('/internal/capture/end', async (c) => {
    const host = await signedHostFor(c);
    if (!host.endScopeCaptureLocal) return refuseStatus(c, 501, 'this deployment captures nothing (#2450) — redeploy it');
    const body = z.object({ scopeId: scopeIdOf, copyId: z.string().min(1) }).parse(await c.req.json());
    return c.json(await host.endScopeCaptureLocal(body.scopeId, body.copyId));
  });

  app.post('/internal/stage', async (c) => {
    const host = await signedHostFor(c);
    if (!host.stageScopePageLocal) return refuseStatus(c, 501, 'this deployment restores a scope only whole (#2450) — redeploy it');
    const body = stagePageBody.parse(await c.req.json());
    return c.json(await host.stageScopePageLocal(body.scopeId, body.stageId, body.seq, body.tables));
  });

  app.post('/internal/stage-changes', async (c) => {
    const host = await signedHostFor(c);
    if (!host.stageScopeChangesLocal) return refuseStatus(c, 501, 'this deployment cannot catch a copy up (#2450) — redeploy it');
    const body = stageChangesBody.parse(await c.req.json());
    return c.json(await host.stageScopeChangesLocal(body.scopeId, body.stageId, body.seq, body.tables));
  });

  app.post('/internal/restore-staged', async (c) => {
    const host = await signedHostFor(c);
    if (!host.restoreStagedScopeLocal) return refuseStatus(c, 501, 'this deployment restores a scope only whole (#2450) — redeploy it');
    const body = restoreStagedBody.parse(await c.req.json());
    // #2447: the role set the repair below defines, judged before the dump is imported. The staged
    // pages are already in the scope, not in hand, so the set is judged alone here. #2531: the load
    // judges it again in its own transaction, on the seats the staged rows bring, and projects it.
    const roleRefusal = (await host.roleSetRefusalLocal?.(body.scopeId, deps.roles)) ?? null;
    if (roleRefusal) throw new HTTPException(409, { message: `scope ${body.scopeId}: the app's roles cannot be defined here: ${roleRefusal}. Nothing was restored.` });
    const result = await host.restoreStagedScopeLocal(body.scopeId, body.stageId, {
      switchedOff: body.switchedOff,
      tenantHeld: body.tenantHeld,
      switchedOffPeers: body.switchedOffPeers,
      tenantHeldPeers: body.tenantHeldPeers,
      switchFences: body.switchFences,
      sourceScopeId: body.sourceScopeId,
      exact: body.exact,
      loadStamp: body.loadStamp,
      ...(body.awaits ? { awaits: body.awaits } : {}),
      expect: body.expect,
      markCopy: body.markCopy,
      tenantId: body.tenantId,
      fence: body.fence,
      ...(body.carriesAttachmentText ? { carriesAttachmentText: true } : {}),
      ...(body.owedErasures ? { owedErasures: body.owedErasures } : {}),
      ...(body.owedStage ? { owedStage: body.owedStage } : {}),
      ...(body.acceptSchemaLoss ? { acceptSchemaLoss: body.acceptSchemaLoss } : {}),
      roles: deps.roles,
    });
    await repairRolesUnlessProjected(host, body.tenantId, body.scopeId, result);
    return c.json({
      tables: result.tables,
      ...switchedOffAnswer(result.switchedOff),
      ...moduleObjectsAnswer(result.moduleObjects),
      ...(result.schemaRecord ? { schemaRecord: result.schemaRecord } : {}),
      ...erasuresAnswer(result),
    });
  });

  // #5260: the attachment text no dump carries, for a carry onto another script. The read serves a
  // page of the source's text rows, each naming the digest of the bytes it came from; the take, on
  // the destination after its load, keeps a row only for an attachment of the same digest and, on the
  // last page, queues extraction for every attachment left without one. A host built before them
  // answers 501, and the platform lets the load queue extraction as it always did.
  // Held by the supervisor like the other transfer routes that move a scope's data: with the signed relay
  // on, the control plane's proof of the call goes with it (`signedHostFor`).
  app.get('/internal/attachment-text', async (c) => {
    const host = await signedHostFor(c);
    if (!host.exportAttachmentTextPageLocal) return refuseStatus(c, 501, 'this deployment does not export attachment text (#5260) — redeploy it');
    const scopeId = scopeIdOf.parse(c.req.query('scopeId'));
    const after = c.req.query('after');
    const maxBytes = c.req.query('maxBytes');
    return c.json(
      await host.exportAttachmentTextPageLocal(scopeId, after ? after : null, maxBytes ? { maxBytes: z.coerce.number().int().positive().max(SCOPE_DUMP_PAGE_MAX_BYTES).parse(maxBytes) } : {}),
    );
  });

  app.post('/internal/attachment-text', async (c) => {
    const tooLarge = () => refuseStatus(c, 413, 'a page of attachment text is larger than a page can be (#5260)');
    // The length the caller says first, so a body that is too large is not read at all.
    const declared = Number(c.req.header('content-length'));
    if (Number.isFinite(declared) && declared > ATTACHMENT_TEXT_TAKE_MAX_BODY) return tooLarge();
    const host = await signedHostFor(c);
    if (!host.takeAttachmentTextLocal) return refuseStatus(c, 501, 'this deployment does not take attachment text (#5260) — redeploy it');
    const text = await c.req.text();
    if (text.length > ATTACHMENT_TEXT_TAKE_MAX_BODY) return tooLarge();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      // The parser's own message quotes the start of the body: answer a fixed one.
      return refuseStatus(c, 400, 'a page of attachment text is not JSON (#5260)');
    }
    const body = attachmentTextTakeBody.parse(json);
    return c.json(await host.takeAttachmentTextLocal(body.scopeId, body.rows, { first: body.first, last: body.last, ...(body.expect ? { expect: body.expect } : {}) }));
  });

  app.post('/internal/stage/discard', async (c) => {
    const host = await signedHostFor(c);
    if (!host.discardStagedScopeLocal) return refuseStatus(c, 501, 'this deployment stages nothing (#2450) — redeploy it');
    const body = z.object({ scopeId: scopeIdOf, stageId: z.string().min(1) }).parse(await c.req.json());
    return c.json(await host.discardStagedScopeLocal(body.scopeId, body.stageId));
  });

  // #1722: what a carry's restore into this scope expects to find unchanged (the load stamp and
  // the store's write revision). Read before the carry checks the binding again; the restore
  // then sends it back as `expect`, so a store the winning carry loaded, or that took a write
  // since it went live, is never overwritten. Metadata only: no scope bytes cross.
  app.get('/internal/load-marker', async (c) => {
    const host = await signedHostFor(c);
    if (!host.loadMarkerLocal) {
      return refuseStatus(c, 501, 'this deployment cannot fence a carry\'s restore (#1722) — redeploy it');
    }
    return c.json(await host.loadMarkerLocal(scopeIdOf.parse(c.req.query('scopeId'))));
  });

  // A move's two stores held still while its route changes: the source takes no write, the target no other load, until
  // the time asked for has passed or the move says how it ended (`MoveSealCall`, judged in the store).
  app.post('/internal/move-seal', async (c) => {
    const { scopeId, ...call } = moveSealBody.parse(await c.req.json());
    const host = await signedHostFor(c);
    if (!host.moveSealLocal) return refuseStatus(c, 501, 'this deployment cannot hold a scope still for a move — redeploy it');
    return c.json(await host.moveSealLocal(scopeId, call));
  });

  // #1722 (Codex #2008 r7): a kept copy, one the carry's wipe refused because it took a write the
  // carry never copied. The read says whether this scope's store here is one; the discard is the
  // staff resolution that wipes it, fenced on the revision the operator read. Both behind the
  // same platform gate; the control plane's staff-only route is the only caller.
  app.get('/internal/kept-copy', async (c) => {
    const host = await signedHostFor(c);
    if (!host.keptCopyLocal) return refuseStatus(c, 501, 'this deployment keeps no copies (#1722) — redeploy it');
    return c.json({ kept: await host.keptCopyLocal(scopeIdOf.parse(c.req.query('scopeId'))) });
  });

  app.post('/internal/kept-copy/release', async (c) => {
    const body = z
      .object({
        scopeId: scopeIdOf,
        revision: z.string().min(1).nullable(),
        markCopy: scopeLineage.optional(),
        // #1722 (Codex #2008 r13): the load stamp read with `revision`; absent from an older platform.
        loadStamp: z.string().min(1).nullable().optional(),
        // The mark as `/internal/kept-copy` answered it, compared in place of `revision`; absent from staff's release.
        mark: keptMark.optional(),
      })
      .parse(await c.req.json());
    const host = await signedHostFor(c);
    if (!host.releaseKeptCopyLocal) return refuseStatus(c, 501, 'this deployment keeps no copies (#1722) — redeploy it');
    const { scopeId, revision, markCopy, loadStamp, mark } = body;
    return c.json(await (mark
      ? host.releaseKeptCopyLocal(scopeId, revision, markCopy, loadStamp, mark)
      : host.releaseKeptCopyLocal(scopeId, revision, markCopy, ...(loadStamp !== undefined ? [loadStamp] : []))));
  });

  app.post('/internal/kept-copy/discard', async (c) => {
    const body = discardKeptBody.parse(await c.req.json());
    const host = await signedHostFor(c);
    if (!host.discardKeptCopyLocal) return refuseStatus(c, 501, 'this deployment keeps no copies (#1722) — redeploy it');
    return c.json(
      await host.discardKeptCopyLocal(
        body.scopeId,
        body.revision,
        { to: body.carriedTo, at: body.at },
        body.markCopy,
        ...(body.loadStamp !== undefined ? [body.loadStamp] : []),
      ),
    );
  });

  // #1722: wipe the copy a carry left here, after the scope's route moved to another script.
  // Conditional on the load stamp the carry read, compared inside the wipe's own transaction,
  // so a rollback that restored into this scope since is never destroyed. `wiped: false` is
  // that refusal. Non-terminal: the store keeps a `carried_away` tombstone and takes a later
  // restore like any scope, which `/internal/delete-scope` (a reap) would not.
  app.post('/internal/wipe-carried', async (c) => {
    const body = wipeCarriedBody.parse(await c.req.json());
    const host = await signedHostFor(c);
    if (!host.wipeCarriedLocal) {
      return refuseStatus(c, 501, 'this deployment cannot fence a carried copy\'s wipe (#1722) — redeploy it');
    }
    return c.json({
      wiped: await host.wipeCarriedLocal(
        body.scopeId,
        body.expectLoadStamp,
        { to: body.carriedTo, at: body.at },
        {
          ...(body.expectRevision !== undefined ? { expectRevision: body.expectRevision } : {}),
          ...(body.protectIfChanged !== undefined ? { protectIfChanged: body.protectIfChanged } : {}),
          ...(body.expectAwaits !== undefined ? { expectAwaits: body.expectAwaits } : {}),
          ...(body.notAfter !== undefined ? { notAfter: body.notAfter } : {}),
          ...(body.markCopy ? { markCopy: body.markCopy } : {}),
        },
      ),
    });
  });

  // #2005: mark one scope a copy in its own storage, for a copy made before every copy carried
  // the marker. The platform decides which (its directory says the scope is not primary) and
  // audits; this end only stamps, idempotently, and says whether it did.
  app.post('/internal/mark-copy', async (c) => {
    const body = z.object({ scopeId: scopeIdOf, lineage: scopeLineage }).parse(await c.req.json());
    return c.json(await (await signedHostFor(c)).markCopyLocal(body.scopeId, body.lineage));
  });

  // #3108: a seeded preview's sample world. Both routes are refused for any scope that is not a
  // clean-room preview, read from the scope's own storage rather than taken from the request: a
  // persona link is a sign-in nobody was invited by, so on a production scope, or a fork of one,
  // it would be a way in. The platform asks only for a preview it created empty; this is the end
  // that holds even if it asked wrongly.
  const seededScope = async (c: Context<{ Bindings: Env }>, scope: ScopeId): Promise<SeedWorldHook<Env> | Response> => {
    const world = deps.seedWorld;
    if (!world) return refuseStatus(c, 501, 'this deployment declares no sample world — name a `world` in its workerDoor');
    const host = deps.hostFor(c.env);
    if (!host.isCleanRoomCopyLocal) return refuseStatus(c, 501, 'this deployment cannot tell a clean-room preview apart — redeploy it');
    if (!(await host.isCleanRoomCopyLocal(scope))) {
      return refuseStatus(c, 409, `scope ${scope} is not a clean-room preview, and a sample world is seated only in one`);
    }
    return world;
  };
  app.post(SEED_WORLD_PATH, async (c) => {
    const body = seedWorldBody.parse(await c.req.json());
    const world = await seededScope(c, body.scopeId);
    if (world instanceof Response) return world;
    await world.seat(c.env, body);
    return c.json(seededPersonas.parse({ personas: world.personas }));
  });
  app.post(PERSONAS_PATH, async (c) => {
    const body = personasBody.parse(await c.req.json());
    const world = await seededScope(c, body.scopeId);
    if (world instanceof Response) return world;
    return c.json(seededPersonas.parse({ personas: world.personas }));
  });

  // #4322: a preview acts as the service accounts its source recorded. Recording is refused for any
  // scope whose own storage does not call it a copy: on an install it would name who acts there.
  app.post(SERVICE_ACCOUNTS_PATH, async (c) => {
    const body = serviceAccountsBody.parse(await c.req.json());
    return c.json(serviceAccountsAnswer.parse({ accounts: (await deps.serviceAccounts?.read(c.env, body)) ?? {} }));
  });
  app.post(SERVICE_ACCOUNTS_CARRY_PATH, async (c) => {
    const body = carryServiceAccountsBody.parse(await c.req.json());
    if (!deps.serviceAccounts) return c.json({ missing: [] });
    const host = deps.hostFor(c.env);
    if (!host.isCopyLocal) return refuseStatus(c, 501, 'this deployment cannot tell a copy apart — redeploy it');
    if (!(await host.isCopyLocal(body.scopeId))) {
      return refuseStatus(c, 409, `scope ${body.scopeId} is not a copy, and service accounts are carried only into one`);
    }
    return c.json(carriedServiceAccounts.parse(await deps.serviceAccounts.carry(c.env, body)));
  });

  // #2005: staff's correction of a MISTAKEN mark, for a scope the directory says IS primary. The
  // host refuses a scope classified a copy, and keeps a load's copied-events mark (#2009).
  app.post('/internal/clear-copy-mark', async (c) => {
    const body = z
      .object({
        scopeId: scopeIdOf,
        lineage: scopeLineage,
        // #1722 (Codex #2008 r12–r13): the platform's reconcile of a carry's destination clears
        // only the store that carry loaded (its stamp) as it read it (the revision); a 412 when
        // either moved. Staff's correction sends none.
        expect: z
          .object({ loadStamp: z.string().min(1).nullable(), revision: z.string().min(1).nullable() })
          .strict()
          .optional(),
      })
      .parse(await c.req.json());
    return c.json(
      await (await signedHostFor(c)).clearCopyMarkLocal(body.scopeId, body.lineage, ...(body.expect ? [body.expect] : [])),
    );
  });

  // #1239: facets over this scope's own outbox — narrow, group, count. Counts and
  // grouped VALUES cross here, which is less than the history route below sends,
  // but a payload field's values are still the tenant's own data on the tenant's
  // own dashboard, through the platform's tenant-scoped read.
  // #1237: the causal walk for a scope THIS vertical holds. Same shape as the two
  // reads below it — the control plane cannot reach a dispatch vertical's DO, so the
  // vertical answers for its own spine.
  // #1237 forward: what one event set off, for a scope THIS vertical holds.
  app.get('/internal/effects', async (c) =>
    c.json(
      await (await signedHostFor(c)).eventEffectsLocal(
        scopeIdOf.parse(c.req.query('scopeId')),
        eventEffectsInput.parse({
          eventId: c.req.query('eventId'),
          maxNodes: c.req.query('maxNodes') ? Number(c.req.query('maxNodes')) : undefined,
        }),
      ),
    ),
  );

  // #1237: everything one call emitted, for a scope THIS vertical holds — the siblings
  // neither walk reaches. Payloads cross, so the id and the cap are parsed at this door.
  app.get('/internal/invocation', async (c) =>
    c.json(
      await (await signedHostFor(c)).invocationEventsLocal(
        scopeIdOf.parse(c.req.query('scopeId')),
        invocationEventsInput.parse({
          invocationId: c.req.query('invocationId'),
          limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
        }),
      ),
    ),
  );

  // #1525: every delivery in a scope THIS vertical holds that gave up — the list the
  // walks reach only one event at a time. Paged, so the cap and cursor are parsed here.
  app.get('/internal/dead-letters', async (c) =>
    c.json(
      await (await signedHostFor(c)).deadLettersLocal(
        scopeIdOf.parse(c.req.query('scopeId')),
        deadLettersInput.parse({
          limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
          cursor: c.req.query('cursor') ?? undefined,
        }),
      ),
    ),
  );

  app.get('/internal/cause', async (c) =>
    c.json(
      await (await signedHostFor(c)).eventCauseLocal(
        scopeIdOf.parse(c.req.query('scopeId')),
        eventCauseInput.parse({
          eventId: c.req.query('eventId'),
          maxDepth: c.req.query('maxDepth') ? Number(c.req.query('maxDepth')) : undefined,
        }),
      ),
    ),
  );

  app.get('/internal/facets', async (c) =>
    c.json(
      await (await signedHostFor(c)).facetEventsLocal(
        scopeIdOf.parse(c.req.query('scopeId')),
        eventFacetInput.parse({
          groupBy:
            c.req.query('field') !== undefined
              ? { kind: 'payload', field: c.req.query('field') }
              : { kind: c.req.query('groupBy') },
          type: c.req.query('type') ?? undefined,
          since: c.req.query('since') ?? undefined,
          until: c.req.query('until') ?? undefined,
          limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
        }),
      ),
    ),
  );

  // #1235: one record's event history — payloads, the K-34 chain, impersonation, the
  // PII class. Scope bytes DO cross here, exactly as the table reads do, and for the
  // same reason: it is the tenant's own data, answered to the tenant's own dashboard
  // through the platform's tenant-scoped read.
  app.get('/internal/history', async (c) =>
    c.json(
      await (await signedHostFor(c)).entityHistoryLocal(
        scopeIdOf.parse(c.req.query('scopeId')),
        entityHistoryInput.parse({
          entityType: c.req.query('entityType'),
          entityId: c.req.query('entityId'),
          limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
          cursor: c.req.query('cursor') ?? undefined,
        }),
      ),
    ),
  );

  // #1334: the Tier-2 drain, delegated. The shared control plane's own scope namespace
  // is a module-less placeholder, so the outbox it drains has to be read where it
  // lives — here — and stamped here once the sink confirmed durability. Scope bytes DO
  // cross (event payloads), for the reason `/internal/history` gives: it is the tenant's
  // own data, on its way to the lake the platform keeps for that tenant, and the
  // platform's `readUndrainedEvents` / `markEventsDrained` are the audited door.
  //
  // `withSkipped=1` (#1636) asks for `{ events, skipped? }` instead of the bare array, so the
  // rows the read stepped over reach the sweep's report — a property on an array does not
  // survive `c.json`. Opt-in by the CALLER, so a platform that predates it still gets the
  // array it parses, and a platform that asks a vertical predating it gets the array too
  // and reads it as "nothing said".
  //
  // `offset` (#4479) starts the read further in, for a drain stepping past a batch the lake refused;
  // the answer echoes it, which is how the platform tells this deployment from one that predates it.
  app.get('/internal/undrained-events', async (c) => {
    const events = await (await signedHostFor(c))
      .undrainedEventsLocal(
        scopeIdOf.parse(c.req.query('scopeId')),
        z.coerce.number().int().min(1).max(1000).default(200).parse(c.req.query('limit') ?? undefined),
        z.coerce.number().int().min(0).max(UNDRAINED_MAX_OFFSET).default(0).parse(c.req.query('offset') ?? undefined),
      );
    if (c.req.query('withSkipped') !== '1') return c.json(events);
    return c.json(undrainedReadOf(events));
  });
  app.post('/internal/mark-drained', async (c) => {
    const body = markDrainedBody.parse(await c.req.json());
    const drained = await (await signedHostFor(c)).markEventsDrainedLocal(body.scopeId, body.eventIds, body.drainedAt);
    return c.json({ drained });
  });
  // The retention prune (#1334). No audit here, as with the stamp: the platform's
  // `pruneDrainedEvents` is the door and writes the receipt.
  app.post('/internal/prune-drained', async (c) => {
    const raw = (await c.req.json()) as { scopeId?: unknown };
    const scope = scopeIdOf.parse(raw.scopeId);
    // The kernel's own parse, horizon rule included: a future instant would prune inside the window.
    const body = pruneInputOf(raw, new Date().toISOString());
    const host = deps.hostFor(c.env);
    if (!host.pruneDrainedEventsLocal) {
      return refuseStatus(c, 501, 'this deployment cannot prune its outbox (#1334) — redeploy it');
    }
    // #3540: a pass that compares asks for the scope's alarm prune beside its own (`alarmCompare`). The
    // kernel's parse drops the field, so it is read here; a deployment older than it prunes plainly.
    // (c): a pass that hands the prune over (`handOff`); a deployment older than it prunes plainly, and the
    // answer without `handedOver` tells the pass it did.
    const handOff = (raw as { handOff?: unknown }).handOff;
    if (handOff !== undefined && host.takeOutboxPruneHandOffLocal) {
      const parsed = z.object({ versionId: z.string().min(1).max(64), leaseMs: z.number().int().positive().max(7 * 86_400_000), retentionDays: z.number().int().min(1).max(3650).optional() }).strict().safeParse(handOff);
      if (!parsed.success) return refuseStatus(c, 400, 'handOff: expected { versionId, leaseMs }');
      return c.json(await host.takeOutboxPruneHandOffLocal(scope, parsed.data, body.drainedBefore, body.limit, body.due, body.storedMail));
    }
    if ((raw as { alarmCompare?: unknown }).alarmCompare === true && host.pruneDrainedEventsComparedLocal) {
      const { pruned, alarm, settledMail } = await host.pruneDrainedEventsComparedLocal(scope, body.drainedBefore, body.limit, body.due, body.storedMail);
      return c.json({ pruned, alarm, ...(settledMail === undefined ? {} : { settledMail }) });
    }
    // (c): a visit that forgets the alarm prune's state answers what that alarm deleted, so the pass can record it.
    if (host.pruneDrainedEventsReportingLocal) return c.json(await host.pruneDrainedEventsReportingLocal(scope, body.drainedBefore, body.limit, body.due, body.storedMail));
    return c.json({ pruned: await host.pruneDrainedEventsLocal(scope, body.drainedBefore, body.limit, body.due) });
  });
  // (c): the pass's acknowledgement of what a scope's alarm deleted, sent after it wrote its row. Its own path, so a
  // deployment older than it answers 404 rather than reading the body as a prune: the report then waits.
  app.post('/internal/prune-report-ack', async (c) => {
    const body = z.object({ scopeId: scopeIdOf, upTo: z.number().int().min(1) }).parse(await c.req.json());
    const host = await signedHostFor(c);
    if (!host.acknowledgeOutboxPruneReportLocal) return refuseStatus(c, 501, 'this deployment cannot acknowledge a prune report — redeploy it');
    await host.acknowledgeOutboxPruneReportLocal(body.scopeId, body.upTo);
    return c.json({ acknowledged: true });
  });
  // The stamp's inverse. No audit here, as with the stamp: the platform's `redrainEvents`
  // is the door and writes the receipt, whichever deployment held the rows.
  app.post('/internal/redrain-events', async (c) => {
    const raw: unknown = await c.req.json();
    // `countOnly` is REFUSED here, not stripped (#1545), mirroring the control-plane door.
    // Zod drops unknown keys by default, so a caller that asked this route for a count would
    // silently get the reopen — the one failure the separate count route exists to prevent,
    // and the fact that only the platform's own client calls this route is a reason to keep
    // the refusal cheap, not a reason to trust the caller. NOT `.strict()` on the body: that
    // would also refuse every future additive field, which is how this surface is meant to
    // grow.
    if (typeof raw === 'object' && raw !== null && 'countOnly' in raw) {
      return refuse(c, 'validation_failed', 'countOnly is not honoured here — POST to /internal/redrain-count instead');
    }
    const body = redrainEventsBody.parse(raw);
    const redrained = await (await signedHostFor(c)).redrainEventsLocal(body.scopeId, body.drainedBefore);
    return c.json({ redrained });
  });
  // The read-only half (#1545): how many rows the reopen above would touch. Its OWN path,
  // not a flag on that one, because the two answer with the same shape and the caller is a
  // control plane that may be newer than this deployment. A `countOnly` field would be
  // stripped by a deployment built before #1545 — which would then reopen the window and
  // answer with a number indistinguishable from the count that was asked for, during a dry
  // run. A path that deployment does not serve is refused instead, which is the honest
  // answer and leaves the rows alone.
  app.post('/internal/redrain-count', async (c) => {
    const body = redrainEventsBody.parse(await c.req.json());
    const host = deps.hostFor(c.env);
    // Same reasoning one layer in: a vertical whose adapter predates #1545 satisfies this
    // interface without the method, and 501 is the answer that cannot be mistaken for 0.
    if (!host.redrainCountLocal) {
      return refuseStatus(c, 501, 'this deployment cannot count a redrain window (#1545) — redeploy it');
    }
    return c.json({ redrainable: await host.redrainCountLocal(body.scopeId, body.drainedBefore) });
  });

  // #1236: when one scope's migrations actually ran — the schema-change annotation
  // release health reads. Metadata only; no scope bytes cross the boundary.
  app.get('/internal/migrations', async (c) =>
    c.json(await (await signedHostFor(c)).appliedMigrationsLocal(scopeIdOf.parse(c.req.query('scopeId')))),
  );

  // B5 (owner decision 2026-12-08): the router's ask whether a store call's proof was spent by this
  // scope's door, before it signs the call to the store. Behind the platform secret, as every route
  // here; the router signs it as its own call. A refused proof is the host's 403.
  app.post(STORE_PROOF_CONFIRM_PATH, async (c) => {
    const host = deps.hostFor(c.env);
    if (!host.storeProofConfirmLocal) {
      return refuseStatus(c, 501, 'this deployment cannot confirm a store proof (B5): its scope host predates storeProofConfirmLocal — upgrade the adapter beside vertical-host and redeploy it');
    }
    const body = storeProofConfirmBody.parse(await c.req.json());
    await host.storeProofConfirmLocal(body.scopeId, { proof: body.proof, binding: body.binding, operation: body.operation });
    return c.json({ confirmed: true });
  });

  // #4315: the platform redeems a person's read proof in the scope that minted it, then settles the
  // read's audit row with what became of it. Behind the platform secret, as every route here. A
  // refused proof is the host's 403, one refusal whatever was wrong with it.
  app.post(SOURCE_READ_REDEEM_PATH, async (c) => {
    const host = deps.hostFor(c.env);
    if (!host.sourceReadRedeemLocal) {
      return refuseStatus(c, 501, 'this deployment cannot redeem a source read (#4315): its scope host predates sourceReadRedeemLocal — upgrade the adapter beside vertical-host and redeploy it');
    }
    const body = sourceReadRedeemBody.parse(await c.req.json());
    return c.json(await host.sourceReadRedeemLocal(body.scopeId, body));
  });
  app.post(SOURCE_READ_SETTLE_PATH, async (c) => {
    const host = deps.hostFor(c.env);
    if (!host.sourceReadSettleLocal) {
      return refuseStatus(c, 501, 'this deployment cannot settle a source read (#4315): its scope host predates sourceReadSettleLocal — upgrade the adapter beside vertical-host and redeploy it');
    }
    const { scopeId, ...settle } = sourceReadSettleBody.parse(await c.req.json());
    return c.json({ settled: await host.sourceReadSettleLocal(scopeId, settle) });
  });
  // #4315: the same for an upload: each step's proof redeemed in the scope that minted it, and the
  // session (its one audit row) moved on with what the platform did.
  app.post(SOURCE_UPLOAD_REDEEM_PATH, async (c) => {
    const host = deps.hostFor(c.env);
    if (!host.sourceUploadRedeemLocal) {
      return refuseStatus(c, 501, 'this deployment cannot redeem a source upload (#4315): its scope host predates sourceUploadRedeemLocal — upgrade the adapter beside vertical-host and redeploy it');
    }
    const body = sourceUploadRedeemBody.parse(await c.req.json());
    return c.json(await host.sourceUploadRedeemLocal(body.scopeId, body));
  });
  app.post(SOURCE_UPLOAD_SETTLE_PATH, async (c) => {
    const host = deps.hostFor(c.env);
    if (!host.sourceUploadSettleLocal) {
      return refuseStatus(c, 501, 'this deployment cannot settle a source upload (#4315): its scope host predates sourceUploadSettleLocal — upgrade the adapter beside vertical-host and redeploy it');
    }
    const { scopeId, ...settle } = sourceUploadSettleBody.parse(await c.req.json());
    return c.json({ settled: await host.sourceUploadSettleLocal(scopeId, settle) });
  });

  // #2446: the roles this scope stores for the tenant and the role keys seated there — what this
  // deployment's reconcile judges a role set against. A promote reads it to judge the incoming
  // version's set before it moves the scope. Read-only; it names role keys, never a principal.
  app.get('/internal/role-state', async (c) => {
    const host = deps.hostFor(c.env);
    if (!host.roleStateLocal) return refuseStatus(c, 501, 'this deployment cannot report its role state (#2446): its scope host predates roleStateLocal — upgrade the adapter beside vertical-host');
    return c.json(await host.roleStateLocal(tenantIdOf.parse(c.req.query('tenantId')), scopeIdOf.parse(c.req.query('scopeId'))));
  });

  // #1524: one scope's database size, for the console's on-demand storage reading.
  // Metadata only, and no scope bytes cross. The read wakes the scope's DO, which is why
  // the platform asks only when a person opens the card and pages what it asks for.
  app.get('/internal/database-size', async (c) => {
    const scope = scopeIdOf.parse(c.req.query('scopeId'));
    const host = await signedHostFor(c);
    if (!host.databaseSizeLocal) {
      return refuseStatus(c, 501, 'this deployment cannot read a database size (#1524). Redeploy it');
    }
    return c.json({ bytes: await host.databaseSizeLocal(scope) });
  });

  // #3316: the Durable Object id this deployment derives for one scope, so the platform maps
  // Cloudflare's billed analytics (rows written, duration) to it. An id, nothing of the scope: the
  // derivation wakes no object. Behind the one gate above, as every route here is.
  app.get('/internal/scope-object-id', async (c) => {
    const scope = scopeIdOf.parse(c.req.query('scopeId'));
    const host = deps.hostFor(c.env);
    if (!host.scopeObjectIdLocal) {
      return refuseStatus(c, 501, "this deployment cannot name a scope's object (#3316). Redeploy it");
    }
    const supervisedObjectId = host.supervisedScopeObjectIdLocal?.(scope) ?? null;
    return c.json({ objectId: await host.scopeObjectIdLocal(scope), ...(supervisedObjectId !== null ? { supervisedObjectId } : {}) });
  });

  // Track B (scope-facets.md §6, broker RFC §6.6): a move of one existing scope into a facet, as the
  // platform runs it on a deployed app. A registration is run by the scope's own wake (K-69), where the
  // uploader set the move switch beside the supervisor class; a withdrawal stops one before its seal; a
  // rollback runs here and now, or, registered for the scope's own wakes, over as many as it needs. The
  // registered one has paths of its own, never a flag on `/internal/facet-rollback`: a deployment built
  // before it would ignore the flag and roll the scope back in the call. Each answers the scope's own word, parsed by the shared vocabulary.
  // Behind the one gate above, as every route here is.
  const facetMoveHost = <K extends 'requestFacetMoveLocal' | 'facetMoveStateLocal' | 'withdrawFacetMoveLocal' | 'rollbackScopeFromFacetLocal' | 'requestFacetRollbackLocal' | 'withdrawFacetRollbackLocal'>(
    env: Env,
    method: K,
  ): NonNullable<VerticalScopeHost[K]> | null => {
    const host = deps.hostFor(env);
    const fn = host[method];
    return fn ? (fn.bind(host) as NonNullable<VerticalScopeHost[K]>) : null;
  };
  const noFacetMoves = "this deployment cannot move a scope into a facet (scope-facets.md §6). Redeploy it";
  // The scope's own answer, held to the shared shape. Another shape is this deployment's fault, a 500,
  // never a 400 the platform would read as its own request refused.
  const facetMoveAnswer = <T,>(schema: z.ZodType<T>, value: unknown): T => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw substratError('internal', 'the scope answered a move into a facet with an unexpected shape');
    return parsed.data;
  };
  app.get('/internal/facet-move', async (c) => {
    const scope = scopeIdOf.parse(c.req.query('scopeId'));
    const read = facetMoveHost(c.env, 'facetMoveStateLocal');
    if (!read) return refuseStatus(c, 501, noFacetMoves);
    // The staff read: with the route's last move by the scope's own wake, which no admin log entry records.
    return c.json(facetMoveAnswer(facetMoveState, await read(scope, { wakeRoute: true })));
  });
  // The rewind holds (#1819), which live in the class behind `SCOPE`: 501 where a host cannot read them, and
  // a failed read is an error, so neither is ever taken for no hold.
  app.get('/internal/switch-holds', async (c) => {
    const host = deps.hostFor(c.env);
    if (!host.switchHoldsLocal) return refuseStatus(c, 501, 'this deployment cannot read its rewind holds (scope-facets.md §7). Redeploy it');
    const read = switchHolds.safeParse(await host.switchHoldsLocal());
    if (!read.success) throw substratError('internal', 'the deployment answered its rewind holds with an unexpected shape');
    return c.json(read.data);
  });
  app.post('/internal/facet-move', async (c) => {
    const body = z.object({ scopeId: scopeIdOf }).parse(await c.req.json());
    const request = facetMoveHost(c.env, 'requestFacetMoveLocal');
    if (!request) return refuseStatus(c, 501, noFacetMoves);
    return c.json(facetMoveAnswer(facetMoveRequested, await request(body.scopeId)));
  });
  app.post('/internal/facet-move/withdraw', async (c) => {
    const body = z.object({ scopeId: scopeIdOf }).parse(await c.req.json());
    const withdraw = facetMoveHost(c.env, 'withdrawFacetMoveLocal');
    if (!withdraw) return refuseStatus(c, 501, noFacetMoves);
    return c.json(facetMoveAnswer(facetMoveWithdrawn, await withdraw(body.scopeId)));
  });
  app.post('/internal/facet-rollback', async (c) => {
    const body = z.object({ scopeId: scopeIdOf, tenantId: tenantIdOf }).parse(await c.req.json());
    const rollback = facetMoveHost(c.env, 'rollbackScopeFromFacetLocal');
    if (!rollback) return refuseStatus(c, 501, noFacetMoves);
    const out = await rollback(body.scopeId, { tenantId: body.tenantId });
    return c.json(facetMoveAnswer(facetRolledBack, { class: out.class, attempt: out.attempt, pages: out.pages, batches: out.batches }));
  });
  app.post('/internal/facet-rollback/request', async (c) => {
    const body = z.object({ scopeId: scopeIdOf }).parse(await c.req.json());
    const request = facetMoveHost(c.env, 'requestFacetRollbackLocal');
    if (!request) return refuseStatus(c, 501, noFacetMoves);
    return c.json(facetMoveAnswer(facetRollbackRequested, await request(body.scopeId)));
  });
  app.post('/internal/facet-rollback/withdraw', async (c) => {
    const body = z.object({ scopeId: scopeIdOf }).parse(await c.req.json());
    const withdraw = facetMoveHost(c.env, 'withdrawFacetRollbackLocal');
    if (!withdraw) return refuseStatus(c, 501, noFacetMoves);
    return c.json(facetMoveAnswer(facetRollbackWithdrawn, await withdraw(body.scopeId)));
  });

  // #2501: what one scope's attachment rows sum to, for the storage gauge. Metadata only, like the
  // database size: one number crosses, no attachment does. Behind the one gate above, as every
  // route here is.
  app.get('/internal/attachment-size', async (c) => {
    const scope = scopeIdOf.parse(c.req.query('scopeId'));
    const host = deps.hostFor(c.env);
    if (!host.attachmentSizeLocal) {
      return refuseStatus(c, 501, 'this deployment cannot read attachment bytes (#2501). Redeploy it');
    }
    return c.json({ bytes: await host.attachmentSizeLocal(scope) });
  });

  // #2314: one orphan-attachment pass over a scope this deployment holds. The platform calls it
  // only for the deployment that SERVES the scope, after reading the directory and the copy ledger
  // itself, which a script holding the scope cannot do: `copiesSettled` is that word, and the body
  // must carry it. `dryRun` is required, so a destructive pass is always asked for in so many words.
  // No instant is taken from the body (a `now` is stripped by the parse): the host judges the age
  // floor and the restore fence against its own clock. Metadata only crosses back: counts and keys.
  // A destructive pass also needs the scope's own dry-run licence (#2350), whoever calls: without one
  // the host refuses with `orphan_sweep_unlicensed`, and the platform's phase dry-runs the scope.
  app.post('/internal/attachment-sweep', async (c) => {
    const body = z
      .object({
        tenantId: tenantIdOf,
        scopeId: scopeIdOf,
        dryRun: z.boolean(),
        limit: z.number().int().min(0).max(1000).optional(),
        copiesSettled: z.literal(true),
        // The version the platform routed this pass to; the host refuses it in a script deployed as another.
        expectedVersionId: z.string().min(1),
      })
      .parse(await c.req.json());
    const host = deps.hostFor(c.env);
    if (!host.sweepOrphanAttachments) {
      return refuseStatus(c, 501, 'this deployment cannot sweep orphan attachments (#2314). Redeploy it');
    }
    const report = await host.sweepOrphanAttachments(body.tenantId, body.scopeId, {
      dryRun: body.dryRun,
      copiesSettled: true,
      expectedVersionId: body.expectedVersionId,
      ...(body.limit !== undefined ? { limit: body.limit } : {}),
    });
    // A destructive pass leaves its own line in this deployment's log, whoever asked for it: the
    // scope, the counts and the keys deleted (as many as the pass's limit, never more). The platform
    // also writes an admin-log row, and this line is what remains on this side when it does not.
    if (!body.dryRun) {
      console.log(JSON.stringify({
        host: 'orphan-attachment-sweep',
        tenantId: body.tenantId,
        scopeId: body.scopeId,
        listed: report.listed,
        candidates: report.candidates,
        orphans: report.orphans,
        deleted: report.deleted,
        ...(report.fencedUntil !== undefined ? { fencedUntil: report.fencedUntil } : {}),
        // #2350: the pass could not bring the scope's dry-run licence up to date; the deletes stand.
        ...(report.consumeFailed ? { consumeFailed: true } : {}),
        keys: report.keys,
      }));
    }
    return c.json(report);
  });

  // Scope stores are not reached through this script (#2207). The control plane
  // signs the envelope and calls the store script in the dispatch namespace.

  // #286: the PITR bookmarks one scope recorded before its migration passes — the rewind
  // points a backout offers. Metadata only; no scope bytes cross the boundary.
  app.get('/internal/bookmarks', async (c) =>
    c.json(await (await signedHostFor(c)).migrationBookmarksLocal(scopeIdOf.parse(c.req.query('scopeId')))),
  );

  // #286's backout: rewind one scope's ENTIRE storage — schema and data — to a
  // pre-migration bookmark. The DO enforces the freshness window (24h without force) and
  // restarts itself to complete the restore; the control plane is the gate and the auditor.
  app.post('/internal/rewind', async (c) => {
    // Before the body is parsed: the proof holds its exact text, which a parse would not give back.
    const host = await signedHostFor(c);
    const body = z
      // #2314: `tenantId` names the bucket the orphan sweep's fence goes in, for a scope from
      // before provision receipts. A control plane that predates it sends none.
      .object({ scopeId: scopeIdOf, bookmark: z.string().min(1), force: z.boolean().optional(), tenantId: tenantIdOf.optional() })
      .parse(await c.req.json());
    return c.json(
      await host.rewindScopeLocal(body.scopeId, body.bookmark, {
        force: body.force,
        ...(body.tenantId ? { tenantId: body.tenantId } : {}),
      }),
    );
  });

  // Scope-storage lifecycle (preview-and-snapshots.md §9): copy a scope into a sibling DO /
  // wipe a reaped fork — both inside this deployment; no bytes cross the boundary.
  app.post('/internal/snapshot', async (c) => {
    const body = z
      // #2035: the tenant is required, as on the restore: the copy records it, and a source foreign
      // to it is refused before anything is copied.
      .object({ sourceScopeId: scopeIdOf, newScopeId: scopeIdOf, tenantId: tenantIdOf })
      .parse(await c.req.json());
    return c.json(await deps.hostFor(c.env).snapshotScopeLocal(body.sourceScopeId, body.newScopeId, body.tenantId), 201);
  });

  app.post('/internal/delete-scope', async (c) => {
    const host = await signedHostFor(c);
    const body = z.object({ scopeId: scopeIdOf, tenantId: tenantIdOf.optional() }).parse(await c.req.json());
    await host.deleteScopeLocal(body.scopeId, body.tenantId);
    // #1902: a reaped scope's alarm must never wake it again.
    await platformSweeperOf(c.env)?.forgetScope(body.scopeId);
    await deps.onDeleteScope?.(c.env, body.scopeId, body.tenantId);
    return c.json({ deleted: body.scopeId });
  });

  // K-63 (#3624): the master erased a person, and this app takes its people from it. The door removes
  // their rows in one scope and answers what it removed, for the erasure's receipt. Safe to repeat.
  app.post('/internal/people/erase', async (c) => {
    const body = personErasureRequest.parse(await c.req.json());
    if (!deps.erasePerson) return refuseStatus(c, 501, 'this app takes no people from another app');
    const removed = await deps.erasePerson(c.env, { tenantId: body.tenantId, scopeId: body.scopeId }, principalIdOf.parse(body.principal));
    return c.json(personErasure.parse(removed));
  });

  // K-67: the logins a person signs in with in one scope, for an erasure to find the store actor the
  // router signed for each. Read, never removed. More than an erasure can name is refused, never cut
  // short: a list missing one would leave that login's sessions in a store.
  app.post('/internal/people/logins', async (c) => {
    const body = personLoginsRequest.parse(await c.req.json());
    if (!deps.loginsOf) return refuseStatus(c, 501, 'this app keeps no identity directory the platform can read');
    const subs = await deps.loginsOf(c.env, { tenantId: body.tenantId, scopeId: body.scopeId }, principalIdOf.parse(body.principal), PERSON_LOGINS_MAX + 1);
    if (subs.length > PERSON_LOGINS_MAX) {
      return refuseStatus(c, 409, `the person signs in with more than ${PERSON_LOGINS_MAX} logins in this scope, more than one erasure finds`);
    }
    return c.json(personLogins.parse({ subs }));
  });

  app.post('/internal/redact-subject', async (c) => {
    const host = await signedHostFor(c);
    const body = z.object({ scopeId: scopeIdOf, subjectId: z.string().min(1) }).strict().parse(await c.req.json());
    if (!host.redactSubjectLocal) return refuseStatus(c, 501, 'subject redaction is unavailable in this deployment');
    return c.json(await host.redactSubjectLocal(body.scopeId, body.subjectId));
  });

  // Subject access (D-74): one page of what a scope here holds about one person. Scope bytes cross the
  // boundary, as in /internal/export: the control plane's route in front of it is the gate, and it
  // is what audits the request.
  app.post('/internal/read-subject', async (c) => {
    const body = z
      .object({
        scopeId: scopeIdOf,
        subjectId: z.string().min(1),
        cursor: z.string().min(1).optional(),
        limit: z.number().int().positive().optional(),
      })
      .strict()
      .parse(await c.req.json());
    const host = await signedHostFor(c);
    if (!host.readSubjectLocal) return refuseStatus(c, 501, 'subject access is unavailable in this deployment');
    return c.json(
      await host.readSubjectLocal(body.scopeId, body.subjectId, {
        ...(body.cursor ? { cursor: body.cursor } : {}),
        ...(body.limit ? { limit: body.limit } : {}),
      }),
    );
  });

  // Read-only introspection of a scope's OWN database (kernel-design §5.4) — what the
  // console/dashboard "Data" view reads. The scope's data DO lives HERE (K-31), so the
  // control plane delegates; the scope id is trusted from the gated call.
  app.get('/internal/tables', async (c) =>
    c.json(await (await signedHostFor(c)).introspectScopeTables(scopeIdOf.parse(c.req.query('scopeId')))),
  );

  app.get('/internal/tables/:table', async (c) => {
    const scope = scopeIdOf.parse(c.req.query('scopeId'));
    const input = readScopeTableInput.parse({
      table: c.req.param('table'),
      limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
      offset: c.req.query('offset') ? Number(c.req.query('offset')) : undefined,
    });
    // #2563: the Data view sends `held=1` and is refused for a scope this deployment does not hold.
    // Without it the read is the carry's, of a wiped copy's tombstone, which is not held by design.
    // Strict: only the literal '1' guards, so a control plane that predates the flag keeps working
    // against this vertical, and the default flips once none can call. The SQL console below has no
    // tombstone reader and is guarded outright.
    const host = await signedHostFor(c);
    return c.json(
      c.req.query('held') === '1' ? await host.introspectScopeTable(scope, input) : await host.readTombstoneTable(scope, input),
    );
  });

  // The SQL console (#219): one read-only statement, enforced in the DO (textual gate + a
  // transaction that always rolls back). The gate's refusal is the CALLER's mistake — 400,
  // relayed verbatim by the platform — not this worker's fault.
  // #1744: one entity's declared lifecycle, replayed over a scope THIS vertical holds —
  // the process map's data. POST, because the declaration travels in the body.
  app.post('/internal/lifecycle-flow', async (c) => {
    const { scopeId, ...input } = lifecycleFlowInput.extend({ scopeId: scopeIdOf }).parse(await c.req.json());
    return c.json(await (await signedHostFor(c)).lifecycleFlowLocal(scopeId, input));
  });

  // #1750: business volumes per bucket over a scope THIS vertical holds — Pulse's
  // business rows. POST, like the process map's read, because the pairs travel in the body.
  app.post('/internal/operation-series', async (c) => {
    const { scopeId, ...input } = operationSeriesShape.extend({ scopeId: scopeIdOf }).superRefine(operationSeriesWindow).parse(await c.req.json());
    return c.json(await (await signedHostFor(c)).operationSeriesLocal(scopeId, input));
  });

  app.post('/internal/query', async (c) => {
    const body = queryScopeInput.extend({ scopeId: scopeIdOf }).parse(await c.req.json());
    try {
      return c.json(await (await signedHostFor(c)).introspectScopeQuery(body.scopeId, { sql: body.sql }));
    } catch (e) {
      // The read-only gate's refusal is the caller's mistake (`validation_failed`, #113) —
      // read by its code, so its sentence is free to change.
      if (e instanceof Error && errorCodeOf(e) === 'validation_failed') {
        throw new HTTPException(400, { message: e.message });
      }
      throw e;
    }
  });

  // The K-35 denial log (#867). The rows live in THIS deployment — a denial is written
  // in the scope's own DO, where the refused operation ran — so the control plane has
  // to ask for them, exactly as it does for the tables and the intent journal. The K-3
  // check and the K-24 access-log entry are made on the platform side before this is
  // reached; the gate here is the platform secret, like the rest of the surface.
  app.get('/internal/denials', async (c) => {
    const s = scopeIdOf.parse(c.req.query('scopeId'));
    return c.json(await deps.hostFor(c.env).listDenialsLocal(s, denialQuery(c)));
  });

  // The bucketed view (K-35's rate-buckets). Its own route rather than a flag on the
  // one above: it returns a different shape, and it is the read a console opens first.
  app.get('/internal/denials/summary', async (c) => {
    const s = scopeIdOf.parse(c.req.query('scopeId'));
    return c.json(await deps.hostFor(c.env).summarizeDenialsLocal(s, denialQuery(c)));
  });

  // The operator's capability read (#1686). The directory rows are in THIS deployment's scope
  // DO (a capability is minted inside the scope's operation), so the control plane asks, as it
  // does for the denial log. Records only: the query behind it selects no hash, and the record
  // schema has no field to carry one. Platform-secret gated like the rest of the surface; the
  // K-3 check and the K-24 entry are the platform's, made before this is reached.
  app.get('/internal/capabilities', async (c) => {
    const s = scopeIdOf.parse(c.req.query('scopeId'));
    // `tenantId`: the tenant the platform reads for, which the host holds the scope to (a 409). A
    // deployment built before it ignores the parameter, since the filter's object is not strict.
    const { scopeId: _scope, tenantId: tenant, ...rest } = c.req.query();
    return c.json(
      await deps
        .hostFor(c.env)
        .listCapabilitiesLocal(s, capabilityFilterQuery.parse(rest), tenant === undefined ? undefined : tenantIdOf.parse(tenant)),
    );
  });

  // The operator's capability revoke (#1686), the write beside that read: the platform's lever
  // for a leaked link, for a scope whose directory is in THIS deployment. The control plane made
  // the tenant check before calling and writes the admin row after; the record names the
  // platform actor as its revoker. A capability the scope does not hold is `{ before: null }`,
  // never a 404, which is how a deployment built before this route answers.
  // The tenant the platform revokes for rides the query (`?tenantId=`), not the body: the body is
  // strict, so a deployment built before it would refuse a body carrying it, while it ignores the
  // query. With it, the host holds the scope to that tenant (a 409, nothing revoked, for a scope it
  // does not hold for it); without it, from a control plane built before, it is answered as before.
  app.post('/internal/capabilities/revoke', async (c) => {
    const body = capabilityRevokeRequest.parse(await c.req.json());
    const tenant = c.req.query('tenantId');
    const before = await (await signedHostFor(c))
      .revokeCapabilityLocal(body.scopeId, body.capabilityId, body.actor, tenant === undefined ? undefined : tenantIdOf.parse(tenant));
    return c.json(capabilityRevokeAnswer.parse({ before }));
  });

  // Staff's revoke of one per-entity grant (#4586), for a scope whose tuples are in THIS
  // deployment: the shared control plane's copy of the scope is a placeholder. The control plane
  // made the K-3 check before calling and writes the admin rows around it, and the host holds the
  // scope to the body's tenant too (a 409, nothing revoked, never a 404). A grant never made, or
  // already revoked, is `{ changed: false }`, never a 404, which is how a deployment built before
  // this route (or on a host without the verb) answers.
  app.post('/internal/entity-grants/revoke', async (c) => {
    const host = await signedHostFor(c);
    if (!host.revokeEntityGrantLocal) return c.notFound();
    const body = entityGrantRevokeRequest.parse(await c.req.json());
    return c.json(entityGrantRevokeAnswer.parse(await host.revokeEntityGrantLocal(body)));
  });

  // #3721: staff's read of who holds which scope role here, and the take-back of ONE named seat,
  // for a scope whose tuples are in THIS deployment. The take-back is how a seat made before role
  // holders were recorded (#2480) is cleared before a release declares that role holder: 'system';
  // a host principal the app's own provision hook seats is seated again by that hook. Not bounded by
  // a person (staff act from outside the scope, and a role of reserved keys is in no person's bound):
  // the control plane decides who may ask, checks the scope is the tenant's (K-3) and audits the
  // take-back around this call. Never the owner of record's seat in the owner's role, nor their last
  // seat: the owner hand-over (`/internal/owner-transfer`) is how an owner leaves. A seat in a role
  // stored holder: 'system' only with `systemHeld`. An app with no owner of record has no owner rule,
  // as on the member routes. The read and the tombstone are two steps, not one scope task, so two
  // take-backs at once could both pass the last-seat check; staff-only and rare, so it is said here
  // rather than closed. One seat per call; there is no bulk form.
  const seatHost = (
    env: Env,
    verbs: readonly ('listScopeRoleHolders' | 'roleStateLocal' | 'revokeScopeRole')[],
    host: VerticalScopeHost = deps.hostFor(env),
  ) => {
    if (verbs.some((v) => typeof host[v] !== 'function')) {
      throw new HTTPException(501, { message: "this deployment's scope host predates the seat take-back (#3721): push the app again, then retry" });
    }
    return host as VerticalScopeHost & Required<Pick<VerticalScopeHost, 'listScopeRoleHolders' | 'roleStateLocal' | 'revokeScopeRole'>>;
  };
  const ownerOf = async (env: Env, ref: { tenantId: TenantId; scopeId: ScopeId }) =>
    deps.resolveOwner ? await deps.resolveOwner(env, ref) : null;

  app.get('/internal/role-seats', async (c) => {
    const ref = { tenantId: tenantIdOf.parse(c.req.query('tenantId')), scopeId: scopeIdOf.parse(c.req.query('scopeId')) };
    const host = seatHost(c.env, ['listScopeRoleHolders', 'roleStateLocal']);
    const [holders, state, owner] = await Promise.all([
      host.listScopeRoleHolders(ref.tenantId, ref.scopeId),
      host.roleStateLocal(ref.tenantId, ref.scopeId),
      ownerOf(c.env, ref),
    ]);
    const stored = new Map(state.roles.map((r) => [r.key, r]));
    const holderOf = (key: string): RoleSeatHolder => {
      const role = stored.get(key);
      return !role ? 'none' : role.holder ?? 'unrecorded';
    };
    const seats = holders.map((h) => ({ principal: h.principal, roleKey: h.roleKey, holder: holderOf(h.roleKey), owner: h.principal === owner }));
    return c.json(roleSeats.parse({ seats }));
  });

  app.post('/internal/role-seats/take-back', async (c) => {
    const body = roleSeatTakeBackBody.parse(await c.req.json());
    const host = seatHost(c.env, ['listScopeRoleHolders', 'roleStateLocal', 'revokeScopeRole'], await signedHostFor(c));
    // Off, a host from before the twin serves the take-back by its plain method, as it did.
    const takeSeat = typeof host.revokeScopeRolePlatform === 'function' ? host.revokeScopeRolePlatform : platformSwitchOn(c.env) ? undefined : host.revokeScopeRole;
    if (!takeSeat) throw new HTTPException(501, { message: "this deployment's scope host predates the seat take-back (#3721): push the app again, then retry" });
    const [held, state, owner] = await Promise.all([
      host.listScopeRoleHolders(body.tenantId, body.scopeId, body.principal).then((hs) => hs.map((h) => h.roleKey)),
      host.roleStateLocal(body.tenantId, body.scopeId),
      ownerOf(c.env, body),
    ]);
    if (!held.includes(body.roleKey)) {
      // 409, never 404: a 404 is how a deployment from before this route answers, which the control
      // plane reads as an app to push again.
      throw new HTTPException(409, { message: `${body.principal} holds no seat in role '${body.roleKey}' in scope ${body.scopeId}: nothing was taken back` });
    }
    const remaining = held.filter((r) => r !== body.roleKey);
    if (owner === body.principal) {
      // The owner of record's seat in the owner's role is never taken here, whatever else they hold:
      // the scope would keep an owner of record without the owner's role, and the lockout repair
      // re-seats it only when nobody holds an effective grant. The owner hand-over moves it. The
      // owner's role is a person's (#2447), so the case this route exists for never needs it.
      const ownerRole = host.ownerRoleOf ? await host.ownerRoleOf(body.scopeId, deps.ownerRoleKey) : deps.ownerRoleKey;
      if (body.roleKey === ownerRole) {
        throw new HTTPException(409, {
          message: `${body.principal} is the owner of record — hand the owner seat over first, then take back their seat in '${body.roleKey}'. Nothing was taken back`,
        });
      }
      if (remaining.length === 0) {
        throw new HTTPException(409, {
          message:
            `${body.principal} is the owner of record of scope ${body.scopeId}, and '${body.roleKey}' is their last seat there: ` +
            'hand the owner seat over first (owner-transfer), then take it back. Nothing was taken back',
        });
      }
    }
    // A seat in a role already stored system-held is the app's own automation working, and the K-55
    // refusal this route clears is never about such a role. Taken only on the caller's explicit word;
    // the way to stop an app's scheduled work is the schedule switch (#1666), which a reconcile keeps.
    if (state.roles.find((r) => r.key === body.roleKey)?.holder === 'system' && body.systemHeld !== true) {
      throw new HTTPException(409, {
        message:
          `role '${body.roleKey}' is stored holder: 'system': this seat is the app's own automation, and its provision hook seats it ` +
          'again at the next reconcile. To stop scheduled work, use the schedule switch; to take the seat anyway, say systemHeld ' +
          '(substrat scope unseat --system-held). Nothing was taken back',
      });
    }
    await takeSeat.call(host, body.scopeId, body.principal, body.roleKey);
    return c.json(roleSeatTakeBack.parse({ principal: body.principal, roleKey: body.roleKey, remaining }));
  });

  // Platform-intent drain surface (platform-intents.md): the control plane PULLS this
  // scope's pending intents — its DO lives HERE, not the platform's — executes each with
  // its own authority, and journals the outcome back. Platform-secret gated.
  app.get('/internal/platform-requests', async (c) => {
    const t = tenantIdOf.parse(c.req.query('tenantId'));
    const s = scopeIdOf.parse(c.req.query('scopeId'));
    // #4183: a drain that pages asks for one page (`page=1`, then `after` the page's `next`) and is
    // answered `{ requests, next, pending }`. Without `page` the whole list, as a deployment from
    // before pages answers it, so a control plane from before still drains this one.
    if (c.req.query('page') !== undefined) {
      const after = c.req.query('after');
      return c.json(await deps.hostFor(c.env).listPlatformRequestPage(t, s, after === undefined || after === '' ? null : after));
    }
    // A caller after one request (`id`) is answered the list with that request alone, or empty: the
    // same shape as the whole list, so a control plane that asks this of a deployment from before,
    // which ignores `id`, still finds it in the whole list it is answered.
    const id = c.req.query('id');
    if (id !== undefined) {
      const one = await deps.hostFor(c.env).getPendingPlatformRequest(t, s, id);
      return c.json(one ? [one] : []);
    }
    return c.json(await deps.hostFor(c.env).listPlatformRequests(t, s));
  });

  // The intent JOURNAL (#618), not the drain queue: every intent this scope enqueued in
  // whatever state it settled, newest first. The drain never needs it — the control plane's
  // console does, because a `failed` connector intent's `last_error` is the whole diagnosis
  // ("HTTP 409 … requires valid personal number field") and it lives here, in the scope's own
  // deployment, where nothing but the read-only SQL console could reach it. Same
  // platform-secret gate as the pending read it sits beside.
  app.get('/internal/platform-requests/history', async (c) => {
    const t = tenantIdOf.parse(c.req.query('tenantId'));
    const s = scopeIdOf.parse(c.req.query('scopeId'));
    const filter = platformRequestFilter.parse({
      kind: c.req.query('kind'),
      status: c.req.query('status'),
      limit: c.req.query('limit') ? Number(c.req.query('limit')) : undefined,
      before: c.req.query('before') || undefined,
    });
    return c.json(await deps.hostFor(c.env).listPlatformRequestHistory(t, s, filter));
  });

  // The connector write-back seam (#574): the shared control plane runs the connector
  // pass (poll sweep, and later webhook ingress + dispatch) for this CP-less deployment,
  // because the connection directory and its sealed secrets live platform-side and a
  // pushed script must never hold them. What comes BACK over these three verbs carries
  // no credential — an operation invocation, provider bytes, a grant tuple — and each is
  // authorized in the scope's own DO against its `connection:<id>` grants, exactly like
  // any other caller. Platform-secret gated with the rest of the surface.
  app.post('/internal/connector-invoke', async (c) => {
    const body = connectorInvokeBody.parse(await c.req.json());
    let result: unknown;
    try {
      result = await deps
        .hostFor(c.env)
        .connectorInvokeLocal(body.connectionId, body.tenantId, body.scopeId, body.operation, externalInput(body.input));
    } catch (e) {
      // The scope's copy is no longer the one served, and nothing ran: said with the word the router reads.
      const moved = scopeMovedProblem(c, e, body.scopeId);
      if (moved) return moved;
      throw e;
    }
    // Enveloped: an operation may legitimately return undefined, which bare JSON can't say.
    // #2073: through the egress every transport shares (`wire.ts`).
    return externalJson(c, { result: result ?? null });
  });

  // The bytes leg (#574): multipart, because provider artifacts (a sealed signed PDF)
  // cannot ride a JSON invoke. `meta` is a JSON string field, `body` the raw blob.
  app.post('/internal/connector-attachment', async (c) => {
    // This route buffers the body (and before the write gate, since the gate needs the parsed
    // `meta`), so it is held to the BUFFERED bound, not the stream route's, before and while it is
    // read (#2538). A `Content-Length` over the bound plus the multipart envelope is refused unread;
    // a body without one, or that understates it, is cut off at the same count; and the file part is
    // judged on its own size once parsed. The first two name the request body, the last the file.
    const ceiling = CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES + CONNECTOR_ATTACHMENT_MULTIPART_ENVELOPE_BYTES;
    const declaredLength = c.req.header('content-length');
    const length = declaredLength === undefined ? Number.NaN : Number(declaredLength);
    if (Number.isFinite(length) && length > ceiling) {
      return refuseStatus(c, 413, connectorAttachmentBodyRefusal(length));
    }
    const form = await readFormWithin(c.req.raw, ceiling);
    if (form === null) {
      return refuseStatus(c, 413, connectorAttachmentBodyRefusal());
    }
    const metaRaw = form.get('meta');
    if (typeof metaRaw !== 'string') {
      throw new HTTPException(400, { message: 'connector-attachment needs a `meta` JSON field' });
    }
    const metaBytes = connectorAttachmentMetaBytes(metaRaw);
    if (metaBytes > CONNECTOR_ATTACHMENT_META_MAX_BYTES) {
      return refuse(c, 'validation_failed', connectorAttachmentMetaRefusal(metaBytes));
    }
    const meta = connectorAttachmentMeta.parse(JSON.parse(metaRaw));
    const blob = form.get('body');
    if (blob === null || typeof blob === 'string') {
      throw new HTTPException(400, { message: 'connector-attachment needs a `body` file field' });
    }
    if (blob.size > CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES) {
      return refuseStatus(c, 413, connectorAttachmentBufferedRefusal(blob.size));
    }
    const record = await deps.hostFor(c.env).connectorAttachmentUploadLocal(
      meta.connectionId,
      meta.tenantId,
      meta.scopeId,
      {
        entity: meta.entity,
        filename: meta.filename,
        contentType: meta.contentType,
        visibility: meta.visibility,
        body: new Uint8Array(await blob.arrayBuffer()),
      },
    );
    return c.json(record as Record<string, unknown>, 201);
  });

  // The bytes leg, streamed (#2498): the request body is the file, handed to the upload as a
  // sized stream so it reaches the bucket as it arrives and is never held here. The metadata
  // rides a header, the multipart `meta` plus the `size` the body declares; a body that carries
  // a different number of bytes lands nothing. Same gate and same far-end check as the route above.
  app.post('/internal/connector-attachment-stream', async (c) => {
    const raw = c.req.header(CONNECTOR_ATTACHMENT_META_HEADER);
    if (raw === undefined) {
      throw new HTTPException(400, { message: `connector-attachment-stream needs a ${CONNECTOR_ATTACHMENT_META_HEADER} header` });
    }
    const { size: _declared, ...described } = z.record(z.string(), z.unknown()).parse(JSON.parse(decodeURIComponent(raw)));
    // Counted without `size`, as the multipart route's `meta` is, so one name passes or fails alike.
    const metaBytes = connectorAttachmentMetaBytes(JSON.stringify(described));
    if (metaBytes > CONNECTOR_ATTACHMENT_META_MAX_BYTES) {
      return refuse(c, 'validation_failed', connectorAttachmentMetaRefusal(metaBytes));
    }
    const meta = connectorAttachmentStreamMeta.parse({ ...described, size: _declared });
    // The declared size is judged before the body is touched (#2516). The bytes are held to it as
    // they flow (`witnessedStream` errors on one more than declared), so this is the bound on all of them.
    if (meta.size > CONNECTOR_ATTACHMENT_STREAM_MAX_BYTES) {
      return refuseStatus(c, 413, connectorAttachmentSizeRefusal(meta.size));
    }
    const stream = c.req.raw.body;
    if (stream === null && meta.size > 0) {
      throw new HTTPException(400, { message: `connector-attachment-stream declared ${meta.size} bytes and sent no body` });
    }
    const record = await deps.hostFor(c.env).connectorAttachmentUploadLocal(
      meta.connectionId,
      meta.tenantId,
      meta.scopeId,
      {
        entity: meta.entity,
        filename: meta.filename,
        contentType: meta.contentType,
        visibility: meta.visibility,
        body: stream === null ? new Uint8Array(0) : { stream, length: meta.size },
      },
    );
    return c.json(record as Record<string, unknown>, 201);
  });

  // The streamed upload's guard (RFC wire-signing §3.6, Q5): the envelope on the stream route binds its
  // size and metadata but not its bytes, so the platform hashes what it sent and compares it with the
  // record the route answered. On a mismatch it asks this route to take that attachment back out, as
  // the same connection, through the gate a removal takes. A deployment built before this answers a
  // route miss, and the platform can then only alert.
  app.post('/internal/connector-attachment-discard', async (c) => {
    const body = connectorAttachmentDiscardBody.parse(await c.req.json());
    const host = deps.hostFor(c.env);
    if (!host.connectorAttachmentRemoveLocal) {
      return refuseStatus(c, 501, 'this deployment cannot discard a connector attachment — redeploy it');
    }
    const removed = await host.connectorAttachmentRemoveLocal(body.connectionId, body.tenantId, body.scopeId, body.attachmentId);
    return c.json({ removed: removed !== null });
  });

  // The bytes leg, OUTBOUND (#711): the platform runs this vertical's signing
  // connector and has to send the document the vertical rendered — but the metadata
  // row is in this deployment's ScopeDO and the object in this deployment's R2, so
  // the platform can only ask. Answered with the raw bytes and the record in a
  // header, rather than base64 in JSON, so a multi-megabyte contract costs no
  // re-encoding on either side.
  //
  // `404` means "this scope does not know that id" — a distinct answer from a
  // refusal, which comes back as the permission check's own error: a `permission_denied`
  // whose code survives the ScopeDO hop (#113), so it answers 403. Read-gated at the
  // far end like any other caller: the target's `readPermission`, checked against
  // this connection's delivered tuple.
  //
  // Streamed (#2514) where the host can: the body is read from the blob store as the platform reads
  // the response, never held here, and sent at the record's size, so a body cut short is an error at
  // the reader rather than a shorter file. The sha256 is checked as the bytes pass, and a mismatch
  // errors the body before its last chunk. The path and the shape are the buffered ones, so a reader
  // of either kind reads either answer. The request is a GET with no body, so the wire signer binds it
  // whole and the response, as every response, is unbound: nothing here is left unsigned.
  app.get('/internal/connector-attachment/:attachmentId', async (c) => {
    const connection = connectionIdOf.parse(c.req.query('connectionId'));
    const t = tenantIdOf.parse(c.req.query('tenantId'));
    const s = scopeIdOf.parse(c.req.query('scopeId'));
    const host = deps.hostFor(c.env);
    const args = [connection, t, s, c.req.param('attachmentId'), c.req.query('eventId')] as const;
    const opened = host.connectorAttachmentOpenStreamLocal
      ? await host.connectorAttachmentOpenStreamLocal(...args)
      : await host.connectorAttachmentOpenLocal(...args);
    if (!opened) return refuse(c, 'not_found', 'no such attachment');
    // Both values are caller-supplied strings (#2519): a filename or content type outside
    // Latin-1 would make `Headers` throw and leave a stored file unreadable. The record stays
    // plain JSON, which every reader already parses; the type the client reads is the record's.
    // A stored row that does not parse is the deployment's fault, not the caller's: 500, not the
    // 400 a parse failure on the request would be.
    const record = attachmentRecord.safeParse(opened.record);
    if (!record.success) {
      if (isSizedByteStream(opened.body)) await opened.body.stream.getReader().cancel().catch(() => {});
      throw new HTTPException(500, { message: 'connector-attachment: the stored attachment record is malformed' });
    }
    const headers = {
      'content-type': headerSafeContentType(opened.contentType),
      [CONNECTOR_ATTACHMENT_RECORD_HEADER]: recordHeader(record.data),
    };
    if (!isSizedByteStream(opened.body)) return c.body(opened.body as unknown as ArrayBuffer, 200, headers);
    const sent = knownLengthInit({ headers, body: opened.body });
    return c.body(sent.body as unknown as ReadableStream, 200, sent.headers);
  });

  // Grant delivery (#574): the scope-level `connection:<id>` tuple the two verbs above
  // are checked against. Idempotent (INSERT OR REPLACE). Revoking a whole connection needs
  // no mirror: every delegated call re-passes the platform's live-connection gate first.
  // Taking one key back on one scope from a connection that stays live does (#2732):
  // `/internal/connector-revoke` below.
  app.post('/internal/connector-grants', async (c) => {
    const body = z.object({ tenantId: tenantIdOf, scopeId: scopeIdOf }).strict().parse(await c.req.json());
    const host = deps.hostFor(c.env);
    if (!host.connectionGrantsInScope) return refuseStatus(c, 501, 'this deployment cannot read connector grants — redeploy it');
    return c.json(z.array(projectedConnectionGrant).parse(await host.connectionGrantsInScope(body.tenantId, body.scopeId)));
  });

  // A vertical-defined connector (vertical-connectors.md §6.3): the platform's call carries the
  // connection, its opened credential and its state; the answer carries the state writes.
  // The connection-level roles (the probes, and a whole connection's sweep, #3376) take their own
  // path (no scope, no nonce); each path serves only its own roles. `mountConnectorCalls` is the
  // same two routes a local run serves (`localConnectorCalls`).
  mountConnectorCalls(app, { connectors: deps.connectors, hostFor: deps.hostFor });

  app.post('/internal/connector-grant', async (c) => {
    const body = connectorGrantBody.parse(await c.req.json());
    await (await signedHostFor(c))
      .connectorGrantLocal(body.connectionId, body.scopeId, body.permission, body.expiresAt, body.tenantId);
    return c.json({ granted: body.permission, scopeId: body.scopeId });
  });

  // #4857: the key on one entity of the scope. The host takes it off any other target it held there.
  app.post('/internal/connector-entity-grant', async (c) => {
    const body = connectorEntityGrantBody.parse(await c.req.json());
    await (await signedHostFor(c))
      .connectorGrantLocal(body.connectionId, body.scopeId, body.permission, body.expiresAt, body.tenantId, body.entity);
    return c.json({ granted: body.permission, scopeId: body.scopeId, entity: body.entity });
  });

  // #2732: one key taken back from a live connection on one scope, the platform's
  // `revokeFromConnection` for a scope served HERE. Idempotent: `revoked: false` when nothing was
  // live. A deployment built before this route answers 404, which the platform reads as "cannot
  // revoke here yet" and changes nothing.
  app.post('/internal/connector-revoke', async (c) => {
    const body = connectorRevokeBody.parse(await c.req.json());
    const host = await signedHostFor(c);
    if (!host.connectorRevokeLocal) return refuseStatus(c, 501, 'this deployment cannot revoke a connector grant — redeploy it');
    const revoked = await host.connectorRevokeLocal(body.connectionId, body.scopeId, body.permission, body.tenantId);
    return c.json({ revoked, scopeId: body.scopeId });
  });

  // The schedule kill switch (#1666): the shared control plane's `revokeFromSystem` /
  // `restoreToSystem` for a scope served HERE, whose `system:<module>` grants live in this
  // deployment's scope DO and nowhere the platform can reach. The platform writes the audit
  // row once this answers; nothing is recorded here. `held: false` is a 200 with that
  // answer, never a 404 — a 404 from this path means the route does not exist, which is
  // what a deployment built before it answers, and the platform reads it as exactly that.
  app.post('/internal/system-switch', async (c) => {
    const body = systemSwitchBody.parse(await c.req.json());
    const host = await signedHostFor(c);
    if (!host.systemSwitchLocal) {
      return refuseStatus(c, 501, 'this deployment cannot switch schedules (#1666) — redeploy it');
    }
    return c.json(
      await host.systemSwitchLocal(body.scopeId, body.moduleId, body.to, {
        tenantHeld: body.tenantHeld,
        fence: body.fence,
        ...(body.tenantId !== undefined ? { tenantId: body.tenantId } : {}),
      }),
    );
  });

  // The switch fence's preflight (#2045, Codex r3): asked by the platform BEFORE a switch call
  // records or moves anything on a scope served here, so a deployment that cannot honour the fence
  // is refused up front rather than compensated after its move. A deployment built before this
  // route answers 404, and a host that predates the fence 501: both read as "redeploy". Behind the
  // platform-secret gate above, like every `/internal` verb.
  app.get('/internal/switch-fence', (c) => {
    if (deps.hostFor(c.env).switchFenced !== true) {
      return refuseStatus(c, 501, 'this deployment cannot fence a kill switch (#2045) — redeploy it');
    }
    return c.json({ fenced: true });
  });

  // The lifecycle delivery (#1713): the platform's directory holds a scope's lifecycle, and a
  // deployment serving it has no directory, so the platform pushes it here on every transition
  // and its heal sweep re-pushes until this answers. A newer stored lifecycle wins over a late
  // push (`applied: false`, still a 200). 501 is a deployment built before the route.
  app.post('/internal/lifecycle', async (c) => {
    const body = lifecycleBody.parse(await c.req.json());
    const host = await signedHostFor(c);
    if (!host.setLifecycleLocal) {
      return refuseStatus(c, 501, 'this deployment cannot hold a scope by its lifecycle (#1713) — redeploy it');
    }
    return c.json(await host.setLifecycleLocal(body.scopeId, body.lifecycle, body.tenantId));
  });

  // The status read (#1674): the far end of `HostAdmin.systemGrantsStatus` for a scope
  // served HERE. Bare positions only — no admin-log join, since this deployment holds no
  // admin log; the platform joins its own onto this by moduleId once it returns. Same
  // "route exists, host method doesn't" 501 as the switch above, and the same reason for
  // it: a deployment built before this shipped satisfies `VerticalScopeHost` without it.
  app.get('/internal/system-grants', async (c) => {
    const scopeId = scopeIdOf.parse(c.req.query('scopeId'));
    const host = await signedHostFor(c);
    if (!host.systemGrantsStatusLocal) {
      return refuseStatus(c, 501, 'this deployment cannot read schedule switches (#1674) — redeploy it');
    }
    return c.json(await host.systemGrantsStatusLocal(scopeId));
  });

  // The peer kill switch's status read for a scope served HERE (#1706). The same shape as
  // the route above and for the same reasons: bare positions, no admin-log join (this
  // deployment holds no admin log), and a 501 naming the redeploy when the host predates it.
  app.get('/internal/peer-grants', async (c) => {
    const scopeId = scopeIdOf.parse(c.req.query('scopeId'));
    const host = await signedHostFor(c);
    if (!host.peerGrantsStatusLocal) {
      return refuseStatus(c, 501, 'this deployment cannot read peer switches (#1706) — redeploy it');
    }
    return c.json(await host.peerGrantsStatusLocal(scopeId));
  });

  // The deployment's broker for a tenant: the one `deliveryBroker` names, else the one the upload
  // supplies as `SUBSTRAT_DELIVERY_BROKER` (A5, #3471), reached as the comparison door reaches it.
  // #3639 (D-83): of the environment named, production's when none is.
  const brokerFor = (env: Env, tenantId: string, environment?: string): DeploymentBroker | null => {
    const given = environment === undefined ? deps.deliveryBroker?.(env, tenantId) : deps.deliveryBroker?.(env, tenantId, environment);
    if (given) return given;
    const e = env as Record<string, unknown>;
    const ns = e[PLATFORM_BROKER_BINDING] as { idFromName(n: string): unknown; get(id: unknown): unknown } | undefined;
    if (!ns || typeof ns.idFromName !== 'function') return null;
    const appName = typeof e.SUBSTRAT_VERTICAL === 'string' ? e.SUBSTRAT_VERTICAL : 'vertical';
    return ns.get(ns.idFromName(brokerName(tenantId, appName, environment))) as DeploymentBroker;
  };

  // The peer door's far end (#1706). The platform — the router, at the hop a calling
  // deployment cannot forge — identified the caller and resolved THIS scope as the instance
  // of this vertical in the caller's tenant; it reaches here behind the platform secret like
  // every `/internal` verb, and a public request cannot (the router strips the header). The
  // body names the caller and no principal (strict). Admission and every check then run in the
  // scope's own storage, on every call. Enveloped for connector-invoke's reason: an operation
  // may legitimately return undefined.
  //
  // #3161: two things before that. `PEER_CLIENT_OPERATION` is the platform's own question and is
  // answered here, before any module is looked up. And a body carrying `onBehalf` runs as the
  // person its token names, only once `delegatedPeer` verified it and admitted them, with the
  // token's scope as the kernel's ceiling, and only while the calling vertical passes the scope's
  // peer admission (declared, switched on); it never falls back to running as the peer.
  // K-74 (#3469): a message another app's broker relayed here, through the router. The router wrote
  // the caller from its dispatch and resolved this instance; a version 2 envelope the entry verified
  // must name the same app and scope, or nothing is taken (K-66). With no broker, 404: `no-broker`.
  app.post(BROKER_RELAY_PATH, async (c) => {
    // #3466 (broker RFC §6.2): with the switch on, the scope's supervisor is what checks the envelope.
    // The door believes nothing here: it reads the target scope off the body only to address that
    // supervisor, and hands it the two wire headers and the exact body, which it verifies itself
    // against the instance it serves. A call carrying no envelope is refused here with a 503: the
    // router is not signing for this deployment yet (a rollout out of order), so the sending broker
    // keeps the message and retries rather than settling it.
    if (supervisorSignedRelayOn((c.env as Record<string, unknown> | undefined)?.[SUPERVISOR_SIGNED_RELAY_VAR])) {
      const text = await c.req.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      const addressed = relayEnvelope.parse(json);
      const proof = signedRelayProofOf(c.req.raw.headers, text);
      if (!proof) {
        console.warn(JSON.stringify({ host: 'broker-relay-unsigned-refused', tenantId: addressed.tenantId, caller: addressed.caller.app }));
        return refuseStatus(c, 503, 'a relay to a supervised scope is signed by the router, and this one is not (#3466); retry once the router signs it');
      }
      const host = deps.hostFor(c.env);
      if (!host.relaySignedLocal) {
        return refuseStatus(c, 501, 'this deployment cannot hand a relay to a scope supervisor (#3466) — redeploy it');
      }
      // A final refusal comes back as an answer (`refused/forbidden`), never as a throw. A throw is
      // a relay the supervisor did not settle: the switch off there, no tenant pinned yet, no version
      // 2 signature, a full nonce store, no keys, or its broker not answering. Across the Durable
      // Object hop only its message survives, so it is classified here: a 503, which the sending
      // broker retries, never the 400 an unclassified throw would get.
      let answer: unknown;
      try {
        answer = await host.relaySignedLocal(addressed.target.scopeId, proof);
      } catch (err) {
        console.warn(JSON.stringify({ host: 'broker-relay-supervisor-unsettled', tenantId: addressed.tenantId, error: messageOf(err) }));
        return refuseStatus(c, 503, 'the scope supervisor did not take this relay yet (#3466); retry');
      }
      return externalJson(c, relayAnswer.parse(answer));
    }
    const envelope = relayEnvelope.parse(await c.req.json());
    const signed = wireVerifiedCallerOf(c.req.raw);
    if (signed && (signed.callerApp !== envelope.caller.app || signed.callerScope !== envelope.caller.scopeId || signed.actor !== 'app')) {
      console.warn(JSON.stringify({ host: 'broker-relay-signed-caller-refused', tenantId: envelope.tenantId, caller: envelope.caller.app }));
      throw substratError('forbidden', SIGNED_CALLER_REFUSED);
    }
    // D-83 (#3530): a relay between two environments' brokers names the receiving environment, whose
    // broker takes it; none names production's, as before.
    const environment = envelope.target.environment;
    const broker = brokerFor(c.env, envelope.tenantId, environment);
    if (!broker) return refuseStatus(c, 404, 'this deployment runs no delivery broker (K-74)');
    return externalJson(c, relayAnswer.parse(await broker.acceptRelayed(envelope)));
  });

  // K-74 (#3474): the broker's dead letter, read and moved by the platform. The control plane decides
  // whether a read carries content (the tenant's own read does, a staff read never does) and says so
  // in `content`; without it, the message's body and the receiver's error text are left behind here,
  // so they never leave this script. 404 with no broker, as the relay door; 501 for one built before.
  // The broker is the deployment's own (`deliveryBroker`) or the platform's the upload supplies.
  app.post(BROKER_DEAD_LETTERS_PATH, async (c) => {
    const body = brokerDeadLettersRequest.parse(await c.req.json());
    const broker = brokerFor(c.env, body.tenantId, body.environment);
    if (!broker) return refuseStatus(c, 404, 'this deployment runs no delivery broker (K-74)');
    if (!broker.deadLetters) return refuseStatus(c, 501, 'this deployment\'s broker cannot list its dead letter (#3474) — redeploy it');
    const rows = await broker.deadLetters({
      ...(body.receiver ? { receiver: body.receiver } : {}),
      ...(body.limit ? { limit: body.limit } : {}),
      content: body.content,
    });
    const entries = rows
      // One broker per (tenant, app, environment): every row is this tenant's, and one that is not is never shown.
      .filter((r) => r.tenantId === body.tenantId)
      .map((r) => ({
        messageId: r.messageId,
        receiver: r.receiver,
        kind: r.kind,
        type: r.type,
        scopeId: r.scopeId,
        committedAt: r.committedAt,
        key: r.key,
        attempts: r.attempts,
        lastStatus: r.lastStatus,
        deadAt: new Date(r.deadAt).toISOString(),
        expiresAt: new Date(r.expiresAt).toISOString(),
        resends: r.resends,
        traceId: r.traceId ?? null,
        invocationId: r.invocationId ?? null,
        ...(body.content ? { lastError: r.lastError, ...(r.body === undefined ? {} : { body: r.body }) } : {}),
      }));
    return externalJson(c, deadLetterView({ entries }, body.content));
  });

  // #3877: the broker's queue, read by the platform: each receiver's share and pause, and the oldest
  // pending deliveries with why each waits. Content as the dead letter's door: only when the control
  // plane says so, and otherwise left behind here. 404 with no broker; 501 for one built before.
  app.post(BROKER_QUEUE_PATH, async (c) => {
    const body = brokerQueueRequest.parse(await c.req.json());
    const broker = brokerFor(c.env, body.tenantId, body.environment);
    if (!broker) return refuseStatus(c, 404, 'this deployment runs no delivery broker (K-74)');
    if (!broker.deliveryQueue) return refuseStatus(c, 501, "this deployment's broker cannot list its queue (#3877) — redeploy it");
    const read = await broker.deliveryQueue({
      ...(body.receiver ? { receiver: body.receiver } : {}),
      ...(body.limit ? { limit: body.limit } : {}),
      content: body.content,
    });
    return externalJson(c, queueView(queueOnTheWire(read, body.tenantId, body.content), body.content));
  });

  // #3877: the queue's two moves, behind the platform secret as every door here. The control plane
  // writes the admin-log row around them. 404 with no broker; 501 for one built before them.
  app.post(BROKER_RECEIVER_RESUME_PATH, async (c) => {
    const body = brokerResumeRequest.parse(await c.req.json());
    const broker = brokerFor(c.env, body.tenantId, body.environment);
    if (!broker) return refuseStatus(c, 404, 'this deployment runs no delivery broker (K-74)');
    if (!broker.resumeReceiver) return refuseStatus(c, 501, "this deployment's broker cannot resume a receiver (#3877) — redeploy it. Nothing was moved.");
    return externalJson(c, { moved: (await broker.resumeReceiver(body.receiver)) ? 1 : 0 });
  });
  app.post(BROKER_SEND_NOW_PATH, async (c) => {
    const body = brokerSendNowRequest.parse(await c.req.json());
    const broker = brokerFor(c.env, body.tenantId, body.environment);
    if (!broker) return refuseStatus(c, 404, 'this deployment runs no delivery broker (K-74)');
    if (!broker.sendNow) return refuseStatus(c, 501, "this deployment's broker cannot send a message now (#3877) — redeploy it. Nothing was moved.");
    return externalJson(c, { moved: await broker.sendNow(body.messageId, body.receiver) });
  });

  app.post(BROKER_DEAD_LETTER_RESEND_PATH, async (c) => brokerDeadLetterMove(c, 'resend'));
  app.post(BROKER_DEAD_LETTER_DISCARD_PATH, async (c) => brokerDeadLetterMove(c, 'discard'));

  async function brokerDeadLetterMove(c: Context<{ Bindings: Env }>, verb: 'resend' | 'discard'): Promise<Response> {
    const body = brokerDeadLetterActionRequest.parse(await c.req.json());
    const broker = brokerFor(c.env, body.tenantId, body.environment);
    if (!broker) return refuseStatus(c, 404, 'this deployment runs no delivery broker (K-74)');
    if (!broker[verb]) return refuseStatus(c, 501, `this deployment's broker cannot ${verb} a dead letter (#3474) — redeploy it. Nothing was moved.`);
    // Called on the broker itself: a hosted one is an RPC stub, where `.call` on a method names a remote method `call`.
    return externalJson(c, { moved: await broker[verb](body.messageId, body.receiver) });
  }

  // D-94: the platform asks this app a question of a contract only the platform calls. The gate
  // above admitted the platform secret; the contract must be one the platform calls, and the host
  // runs the operation as the module that offers it. The answer is the operation's output, parsed by
  // the caller against the contract, never believed here.
  app.post('/internal/platform-contract', async (c) => {
    const body = platformContractBody.parse(await c.req.json());
    if (!PLATFORM_CALLED_CONTRACTS.includes(body.contract)) {
      return refuseStatus(c, 403, `${body.contract} is not a contract the platform calls`);
    }
    const host = deps.hostFor(c.env);
    if (!host.answerPlatformContractLocal) {
      return refuseStatus(c, 501, 'this deployment cannot answer a platform contract (D-94) — redeploy it');
    }
    const invocationId = requestIdOf(c);
    const result = await host.answerPlatformContractLocal(
      body.tenantId,
      body.scopeId,
      body.contract,
      body.operation,
      externalInput(body.input),
      invocationId !== undefined ? { invocationId } : {},
    );
    return externalJson(c, { result: result ?? null });
  });

  app.post('/internal/vertical-invoke', async (c) => {
    // #3466 (broker RFC §6.2): with the switch on, the door also hands the sender's two wire headers
    // and the exact body on, for a supervised scope's supervisor to verify itself before the call
    // reaches its facet. The door refuses nothing on it: a scope served as an object ignores it, and
    // a supervisor refuses a call that carries none. Off, the body is read exactly as before.
    let signedPeer: SignedRelayProof | undefined;
    let raw: unknown;
    if (supervisorSignedRelayOn((c.env as Record<string, unknown> | undefined)?.[SUPERVISOR_SIGNED_PEER_VAR])) {
      const text = await c.req.text();
      try {
        raw = JSON.parse(text);
      } catch {
        raw = undefined;
      }
      signedPeer = signedRelayProofOf(c.req.raw.headers, text) ?? undefined;
    } else {
      raw = await c.req.json();
    }
    const body = verticalInvokeBody.parse(raw);
    const host = deps.hostFor(c.env);
    const node = { tenantId: body.tenantId, scopeId: body.scopeId };
    // K-66: a version 2 envelope the platform entry verified signs who called and for whom. The body
    // must say the same, or nothing runs. A call with no such envelope (the legacy credential
    // alone, no entry) is judged exactly as before: nothing here reads a header instead.
    const signed = wireVerifiedCallerOf(c.req.raw);
    const mismatch = signed ? await signedCallerMismatch(signed, body) : null;
    if (mismatch !== null) {
      console.warn(JSON.stringify({ host: 'peer-signed-caller-refused', ...node, caller: body.caller.vertical, mismatch }));
      throw substratError('forbidden', SIGNED_CALLER_REFUSED);
    }
    // D-96 (#3436): a person question is the dependent's own, asked as itself. A call for a person
    // reaches this install only through a binding, so the two together are never admitted, not even
    // to the client this app signs in with.
    if (body.asks === 'person' && body.onBehalf !== undefined) {
      throw substratError('forbidden', 'a question about a person is asked as the app, never for a person (D-96)');
    }
    const { personWrite, ...identity } = body.caller;
    const caller: VerticalCaller = body.asks === 'person' ? { ...identity, asks: 'person' } : identity;
    if (body.operation === PEER_CLIENT_OPERATION) {
      const answer = deps.peerClient ? peerClientAnswer.parse(await deps.peerClient(c.env, node)) : { clientId: null };
      return externalJson(c, { result: answer });
    }
    const onBehalf = body.onBehalf;
    if (onBehalf === undefined && !host.verticalInvokeLocal) {
      return refuseStatus(c, 501, 'this deployment cannot take peer calls (#1706) — redeploy it');
    }
    // D-90: a synchronous call made as the calling app reads. Judged inside the `try` below, so the
    // refusal is on the call's line under its operation.
    const heldToQueries = onBehalf === undefined && c.req.header(PEER_CALL_HOLD_HEADER) === PEER_CALL_HOLD_QUERY;
    // D-90, a proposed K-77 amendment: a call the platform delivers from the caller's queue, on which
    // the calling app may start a process here. Never for a person, and never a person question.
    const queued = onBehalf === undefined && body.asks === undefined && c.req.header(PEER_CALL_QUEUED_HEADER) === PEER_CALL_QUEUED;
    // For the line alone: a call the platform placed from a queue, which the router's queued call
    // carries as well, and which survives a signed call's entry. It admits nothing.
    const placedFromQueue = queued || c.req.header(PEER_CALL_PLACED_HEADER) === PEER_CALL_PLACED_QUEUE;
    const processes: { job: string; runId: string }[] = [];
    // #2192: the call runs under this request's own id, so its events are stamped, and is
    // written as one line naming the calling request. The tenant is the body's, which the gate
    // above admitted behind the platform secret; the parent is the caller's claim, passed on by
    // the router and dropped unless it is one ULID.
    const invocationId = requestIdOf(c);
    const started = Date.now();
    let emitted: EmittedReport | undefined;
    let logLines: number | undefined;
    let status = 200;
    let problemCode: string | null = null;
    let principalKind: string = onBehalf === undefined ? 'vertical' : 'principal';
    let committed = false;
    try {
      const options: InvokeOptions = {
        ...(body.idempotencyKey !== undefined ? { idempotencyKey: body.idempotencyKey } : {}),
        ...(invocationId !== undefined ? { invocationId } : {}),
        ...(queued ? { queued: true as const, onProcessStarted: (run: { job: string; runId: string }) => processes.push(run) } : {}),
        onEmitted: (report) => (emitted = report),
        onLogLines: (count) => (logLines = count),
      };
      let result: unknown;
      if (heldToQueries && host.servesQuery?.(body.operation) === false) {
        throw substratError('forbidden', peerCommandRefusedMessage(body.operation));
      }
      if (onBehalf === undefined) {
        result = await host.verticalInvokeLocal!(caller, body.tenantId, body.scopeId, body.operation, externalInput(body.input), options, signedPeer);
        committed = true;
        // K-77 step 3: the call started a process here, so the answer names the run as the calling
        // app reads it. A run still going is this app answering accepted; the platform follows it.
        const run = processes[0];
        if (processes.some((other) => other.runId !== run?.runId)) {
          throw substratError('conflict', 'a queued peer call reported more than one process');
        }
        if (run !== undefined) {
          if (!host.verticalRunStatusLocal) {
            throw substratError('unavailable', 'this deployment started a process it cannot report on — redeploy it');
          }
          const runStatus = await host.verticalRunStatusLocal(caller, body.tenantId, body.scopeId, run.runId);
          if (runStatus === null) throw substratError('unavailable', `the process run ${run.runId} this call started cannot be read`);
          return externalJson(c, { result: result ?? null, process: runStatus });
        }
      } else {
        if (!deps.delegatedPeer) throw substratError('forbidden', 'this app does not take calls for a person');
        // The header preserves calls from older routers on the legacy credential.
        const oneOwner = personWrite?.oneOwner === true || c.req.header(PEER_CALL_OWNER_HEADER) === PEER_CALL_ONE_OWNER;
        const admitted = await deps.delegatedPeer(c.env, node, caller, onBehalf.token, {
          ...(oneOwner ? { oneOwner: true } : {}),
          ...(personWrite?.boundHost === true ? { boundHost: true } : {}),
        });
        if (!admitted.admitted) {
          // The reason is for the operator, on this line; the caller learns only that it was refused.
          console.warn(JSON.stringify({ host: 'peer-on-behalf-refused', ...node, caller: body.caller.vertical, reason: admitted.reason }));
          throw admitted.reason === 'unavailable'
            ? substratError('unavailable', 'this call for a person cannot be answered now; retry')
            : admitted.reason === 'master-conflict'
              ? substratError('conflict', ON_BEHALF_MASTER_CONFLICT)
              : substratError('forbidden', ON_BEHALF_REFUSED);
        }
        if (!host.getScope) throw substratError('unavailable', 'this deployment cannot run a call for a person (#3161) — redeploy it');
        // `via`: the calling vertical must also pass this scope's peer admission (declared in
        // `peers`, switched on), so the operator's peer switch stops calls made for people too.
        const stub = await host.getScope(admitted.principal, body.tenantId, body.scopeId, {
          delegation: {
            actor: admitted.actor,
            scope: admitted.scope,
            via: caller,
            ...(admitted.readOnly ? { readOnly: true as const } : {}),
            ...(admitted.roles !== undefined && admitted.roles.length > 0 ? { roles: admitted.roles } : {}),
            ...(admitted.bound !== undefined && admitted.bound.length > 0 ? { bound: admitted.bound } : {}),
          },
        });
        // A host older than the field would run the call with no such hold (D-96).
        if (admitted.readOnly && stub.readOnly !== true) {
          throw substratError('unavailable', 'this deployment cannot hold a call for a person to reads (D-96) — redeploy it');
        }
        principalKind = stub.subjectKind ?? principalKind;
        result = await stub.invoke(body.operation, externalInput(body.input), options);
        committed = true;
      }
      // #2073: through the egress every transport shares (`wire.ts`).
      return externalJson(c, { result: result ?? null });
    } catch (e) {
      // What the envelope below renders, through the same `problemOf`, so the line names the
      // status and code the caller got — a scope-gate refusal is the neutral 404 on both.
      const answered = problemOf(decideStatus(e), e);
      status = answered.status;
      problemCode = answered.body.code ?? null;
      // The target's copy is no longer the one served, and nothing ran: said with the word the router reads.
      // Only before the call ran: after it (the run's status read), the router must not send it again.
      const moved = committed ? null : scopeMovedProblem(c, e, body.scopeId);
      if (moved) return moved;
      throw e;
    } finally {
      if (invocationId !== undefined) {
        writePlatformCallLine({
          tenantId: body.tenantId,
          scopeId: body.scopeId,
          vertical: c.req.header('x-substrat-vertical') ?? null,
          method: c.req.method,
          url: c.req.url,
          env: c.env,
          invocationId,
          parentInvocationId: c.req.header(PARENT_REQUEST_ID_HEADER),
          // Where the parent's line is: the caller's scope, which the router named in the body.
          parentScopeId: body.caller.scope,
          // #3368: the trace this call runs under: the caller's, as the router continued it, or
          // the one the stamp started when it carried none that parses.
          traceparent: invocationStampOf(c.req.raw)?.traceparent ?? c.req.header(TRACEPARENT_HEADER),
          status,
          problemCode,
          principalKind,
          operation: body.operation,
          emitted,
          logLines,
          // D-90: which app made a call as itself, and whether this app reads it as a query, so a
          // read names the calls the query-only switch would refuse before it is on. A queued call
          // may write, so it is marked as one instead, and the read counts it apart.
          ...(onBehalf === undefined
            ? { peerCaller: body.caller.vertical, ...(placedFromQueue ? { peerQueued: true } : { peerQuery: host.servesQuery?.(body.operation) }) }
            : {}),
          started,
        });
      }
    }
  });

  // D-90, K-77 step 3 (a proposed amendment): the platform following a process the calling app
  // started here by a queued call. The run answers that app alone, from the instance that started
  // it; to anyone else, and for any other run, it is `null`, so the answer tells a stranger nothing.
  app.post('/internal/vertical-run-status', async (c) => {
    const body = verticalRunStatusBody.parse(await c.req.json());
    const signed = wireVerifiedCallerOf(c.req.raw);
    const mismatch = signed ? await signedCallerMismatch(signed, body) : null;
    if (mismatch !== null) {
      console.warn(JSON.stringify({ host: 'peer-signed-caller-refused', tenantId: body.tenantId, scopeId: body.scopeId, caller: body.caller.vertical, mismatch }));
      throw substratError('forbidden', SIGNED_CALLER_REFUSED);
    }
    const host = deps.hostFor(c.env);
    if (!host.verticalRunStatusLocal) return refuseStatus(c, 501, 'this deployment cannot report on a process (K-77) — redeploy it');
    const run = await host.verticalRunStatusLocal(body.caller, body.tenantId, body.scopeId, body.runId);
    return externalJson(c, { run });
  });

  // The peer kill switch's far end (#1706), for a scope served HERE — the mirror of
  // `/internal/system-switch`: the platform writes the audit rows around this call, and a 404
  // from this path means a deployment built before it, which the platform reads as exactly that.
  app.post('/internal/peer-switch', async (c) => {
    const body = peerSwitchBody.parse(await c.req.json());
    const host = deps.hostFor(c.env);
    if (!host.peerSwitchLocal) {
      return refuseStatus(c, 501, 'this deployment cannot switch peers (#1706) — redeploy it');
    }
    return c.json(
      await host.peerSwitchLocal(body.scopeId, body.vertical, body.to, { tenantHeld: body.tenantHeld, fence: body.fence }),
    );
  });

  // The cross-vertical far ends (#1705 PR 2). The shared control plane runs the phase for every
  // hosted edge, and the two scopes of an edge live in two vertical deployments it can reach
  // only through here. Behind the platform secret like every `/internal` verb. The body only
  // NAMES the scope the platform resolved. The host proves it serves that scope for that tenant,
  // then this deployment's own code decides what leaves (its exports, the consumer's grants
  // here) and what runs (its imports, the producer's admission at its door). A host built before
  // these answers 501, never an empty list: "nothing to export" and "cannot answer" must not
  // look alike to the platform.
  app.post('/internal/exported-events', async (c) => {
    const body = exportedEventsBody.parse(await c.req.json());
    const host = deps.hostFor(c.env);
    if (!host.exportedEventsLocal) {
      return refuseStatus(c, 501, 'this deployment cannot export events to other apps (#1705) — redeploy it');
    }
    return externalJson(c, await host.exportedEventsLocal(body.tenantId, body.scopeId, body.input));
  });
  app.get('/internal/import-state', async (c) => {
    const tenantId = tenantIdOf.parse(c.req.query('tenantId'));
    const scopeId = scopeIdOf.parse(c.req.query('scopeId'));
    const host = deps.hostFor(c.env);
    if (!host.importStateLocal) {
      return refuseStatus(c, 501, 'this deployment cannot import events from other apps (#1705) — redeploy it');
    }
    return c.json(await host.importStateLocal(tenantId, scopeId));
  });
  app.post('/internal/import-events', async (c) => {
    const body = importEventsBody.parse(await c.req.json());
    const host = deps.hostFor(c.env);
    if (!host.importEventsLocal) {
      return refuseStatus(c, 501, 'this deployment cannot import events from other apps (#1705) — redeploy it');
    }
    return c.json(await host.importEventsLocal(body.tenantId, body.scopeId, body.batch));
  });
  app.post('/internal/import-cursor', async (c) => {
    const body = importCursorBody.parse(await c.req.json());
    const host = await signedHostFor(c);
    if (!host.importCursorLocal) {
      return refuseStatus(c, 501, 'this deployment cannot move an import watermark (#1705) — redeploy it. Nothing was moved.');
    }
    return c.json(await host.importCursorLocal(body.tenantId, body.scopeId, body.at));
  });

  // #3365: the drain's refill. Between rounds the control plane asks the scope to route the
  // deliveries a full room left due, into the room the round's settles made — so a backlog larger
  // than the room drains in one drain, not one 15-minute pass per room's worth.
  app.post('/internal/platform-requests/route-due', async (c) => {
    const body = scopeBody.parse(await c.req.json());
    const host = deps.hostFor(c.env);
    if (!host.routeDueDeliveries) {
      return refuseStatus(c, 501, 'this deployment cannot route due deliveries on request (#3365) — redeploy it. Nothing was routed.');
    }
    return c.json(await host.routeDueDeliveries(body.tenantId, body.scopeId));
  });

  // #3365: re-drive what gave up. A `failed` connector intent goes back to pending with a fresh
  // attempt ceiling; a dead-lettered executor delivery is due again with fresh attempts. Each
  // answers whether a row moved: one that is not (or no longer) dead moves nothing.
  app.post('/internal/platform-requests/retry', async (c) => {
    const body = retryIntentBody.parse(await c.req.json());
    const host = await signedHostFor(c);
    if (!host.retryPlatformRequestLocal) {
      return refuseStatus(c, 501, 'this deployment cannot re-drive an intent (#3365) — redeploy it. Nothing was moved.');
    }
    return c.json({ moved: await host.retryPlatformRequestLocal(body.tenantId, body.scopeId, body.id) });
  });

  app.post('/internal/executor-deliveries/retry', async (c) => {
    const body = retryDeliveryBody.parse(await c.req.json());
    const host = await signedHostFor(c);
    if (!host.retryExecutorDeliveryLocal) {
      return refuseStatus(c, 501, 'this deployment cannot re-drive a delivery (#3365) — redeploy it. Nothing was moved.');
    }
    return c.json({ moved: await host.retryExecutorDeliveryLocal(body.tenantId, body.scopeId, body.eventId, body.executorId) });
  });

  app.post('/internal/platform-requests/settle', async (c) => {
    const body = settleBody.parse(await c.req.json());
    await (await signedHostFor(c)).settlePlatformRequest(body.tenantId, body.scopeId, body.id, {
      status: body.status,
      result: body.result,
      lastError: body.lastError ?? null,
      failure: body.failure ?? null,
      event: body.event ?? null,
    });
    return c.json({ ok: true });
  });

  // ── D-84: a plugin inside this app, each of its scopes an object of its own in this script ──

  const pluginView = (host: VerticalScopeHost, plugin: string) => {
    if (!host.forPlugin) throw new HTTPException(501, { message: "this deployment's host runs no plugin inside it" });
    return host.forPlugin(plugin);
  };
  const pluginSettings = () => {
    if (!deps.pluginSettings) throw new HTTPException(501, { message: 'this app keeps no record of a plugin inside it' });
    return deps.pluginSettings;
  };

  // Whose a plugin's scope is, its own object says, from its birth and with no code of the plugin's. A caller that
  // names another home or tenant would otherwise read THAT home's record, which says nothing of this plugin.
  const refuseAnothersPlugin = async (view: Pick<PluginScopeVerbs, 'pluginStateLocal'>, at: { tenantId: string; scopeId: ScopeId; home: string; plugin: string }) => {
    const born = await view.pluginStateLocal(at.scopeId);
    if (born.plugin !== at.plugin || born.tenantId !== at.tenantId || born.home !== at.home) {
      throw substratError('conflict', `this scope is not '${at.plugin}' inside that home scope of that tenant: nothing was changed`);
    }
  };

  // Into the app: the plugin's scope, bound to the home scope it is for, and then the home's record of it, from
  // which the door answers the contracts. Safe to repeat, and what an update, a restore or a new script of the
  // app's needs. Nobody is seated: the scope's owner is a principal no login has (the scope's own id), and a
  // person holds what the host says of them on each call.
  const seatPlugin = async (env: Env, on: VerticalScopeHost, body: z.infer<typeof pluginProvisionBody>): Promise<string> => {
    const { tenantId, scopeId, home, plugin, app: host, contracts, resolve } = body;
    const view = pluginView(on, plugin);
    const settings = pluginSettings();
    const at = { tenantId, scopeId: home };
    const carried = pluginHere(plugin);
    if (body.version !== undefined && body.version !== carried.version) {
      throw substratError('conflict', `this app's script carries '${plugin}' at ${carried.version}, not ${body.version}: nothing was installed`);
    }
    const record = pluginRecord(carried, await settings.read(env, at), { plugin, scopeId, app: host, contracts, resolve });
    await view.provisionScopeLocal({
      tenantId,
      scopeId,
      owner: principalIdOf.parse(scopeId),
      roles: carried.roles,
      ownerRoleKey: Object.values(carried.hostRoles)[0]![0]!,
      parentScopeId: home,
      contractBindings: [{ callerScopeId: home, vertical: host, contracts, person: contracts }],
      ...(body.existing ? { existing: true } : {}),
    });
    await settings.write(env, at, pluginSetting(plugin), record);
    return carried.version;
  };
  app.post('/internal/plugins/provision', async (c) => {
    const body = pluginProvisionBody.parse(await c.req.json());
    const version = await seatPlugin(c.env, await signedHostFor(c), body);
    return c.json({ tenantId: body.tenantId, scopeId: body.scopeId, home: body.home, plugin: body.plugin, version }, 201);
  });

  /**
   * The plugins the directory records on a home scope, put back as it says with every provision and reconcile of it:
   * a restore brings the home's own record back as it was then, and a new version of a plugin brings its roles. One
   * that is out stays out, and one whose install has not finished is left to that install. What a plugin refuses is logged and is
   * no failure of its app's.
   */
  const reseatPlugins = async (env: Env, home: { tenantId: TenantId; scopeId: ScopeId }, plugins: readonly ScopePlugin[] | undefined): Promise<void> => {
    for (const { state, ...held } of plugins ?? []) {
      try {
        if (state === 'installed') {
          await seatPlugin(env, deps.hostFor(env), { ...held, tenantId: home.tenantId, home: home.scopeId, existing: true });
        } else if (state === 'removed' && pluginsInstalledIn(await pluginSettings().read(env, home)).some((p) => p.plugin === held.plugin)) {
          await pluginSettings().write(env, home, pluginSetting(held.plugin), '');
        }
      } catch (e) {
        console.warn(`the plugin '${held.plugin}' was not put back in scope ${home.scopeId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };

  app.get('/internal/plugins/state', async (c) => {
    const { scopeId, plugin } = pluginScopeRef.parse(c.req.query());
    return c.json(await pluginView(await signedHostFor(c), plugin).pluginStateLocal(scopeId));
  });

  app.post('/internal/plugins/export', async (c) => {
    const at = pluginOfHomeBody.parse(await c.req.json());
    const view = pluginView(await signedHostFor(c), at.plugin);
    await refuseAnothersPlugin(view, at);
    const { version } = pluginHere(at.plugin);
    return c.json({ version, tables: jsonTables(await view.exportScopeLocal(at.scopeId)) });
  });

  // The plugin's own copy, loaded back. The load drops the binding to the home scope, which is the directory's to
  // say: every call is refused until the plugin is provisioned again.
  app.post('/internal/plugins/restore', async (c) => {
    const body = pluginRestoreBody.parse(await c.req.json());
    const view = pluginView(await signedHostFor(c), body.plugin);
    await refuseAnothersPlugin(view, body);
    const { tables } = await view.restoreScopeLocal(body.scopeId, body.tables, {
      tenantId: body.tenantId, roles: pluginHere(body.plugin).roles, ...(body.sourceScopeId ? { sourceScopeId: body.sourceScopeId, exact: true } : {}),
      ...(body.expect ? { expect: body.expect } : {}),
    });
    return c.json({ tables });
  });

  // Out of the app: the home's record first, so no new call starts, then the binding. The data stays. A plugin
  // this script no longer carries has no code to take its binding away with, and answers nobody either way.
  // `marker`: the store as it is shut, for a load after it (`expect`).
  app.post('/internal/plugins/remove', async (c) => {
    const { tenantId, scopeId, home, plugin } = pluginOfHomeBody.parse(await c.req.json());
    const view = pluginView(await signedHostFor(c), plugin);
    await refuseAnothersPlugin(view, { tenantId, scopeId, home, plugin });
    const settings = pluginSettings();
    const at = { tenantId, scopeId: home };
    const held = pluginsInstalledIn(await settings.read(c.env, at)).some((p) => p.plugin === plugin && p.scopeId === scopeId);
    if (held) await settings.write(c.env, at, pluginSetting(plugin), '');
    const state = await view.pluginStateLocal(scopeId);
    const unbound = state.carried === 'yes' && !state.deleted;
    if (unbound) await view.applyContractBindingsLocal(tenantId, scopeId, []);
    const marker = unbound ? await view.loadMarkerLocal?.(scopeId) : undefined;
    return c.json({ removed: held, unbound, ...(marker ? { marker: { loadStamp: marker.loadStamp, revision: marker.revision } } : {}) });
  });

  // What the plugin's scope holds of one person, erased or read. It runs the plugin's code, which its own modules'
  // erasures are in, so a script that no longer carries the plugin refuses: never an answer that it holds nothing.
  app.post('/internal/plugins/redact-subject', async (c) => {
    const { subjectId, ...at } = pluginSubjectBody.parse(await c.req.json());
    const view = pluginView(await signedHostFor(c), at.plugin);
    await refuseAnothersPlugin(view, at);
    if (!view.redactSubjectLocal) return refuseStatus(c, 501, 'subject redaction is unavailable in this deployment');
    return c.json(await view.redactSubjectLocal(at.scopeId, subjectId));
  });
  app.post('/internal/plugins/read-subject', async (c) => {
    const { subjectId, cursor, limit, ...at } = pluginSubjectReadBody.parse(await c.req.json());
    const view = pluginView(await signedHostFor(c), at.plugin);
    await refuseAnothersPlugin(view, at);
    if (!view.readSubjectLocal) return refuseStatus(c, 501, 'subject access is unavailable in this deployment');
    return c.json(await view.readSubjectLocal(at.scopeId, subjectId, { ...(cursor ? { cursor } : {}), ...(limit ? { limit } : {}) }));
  });

  // The plugin's data, gone for good: only once it is out of the home scope. No code of the plugin's runs.
  app.post('/internal/plugins/delete-scope', async (c) => {
    const { tenantId, scopeId, home, plugin } = pluginOfHomeBody.parse(await c.req.json());
    const view = pluginView(await signedHostFor(c), plugin);
    await refuseAnothersPlugin(view, { tenantId, scopeId, home, plugin });
    if (pluginsInstalledIn(await pluginSettings().read(c.env, { tenantId, scopeId: home })).some((p) => p.scopeId === scopeId)) {
      throw substratError('conflict', `'${plugin}' still runs inside this app: remove it first`);
    }
    await view.deleteScopeLocal(scopeId, tenantId);
    return c.json({ deleted: scopeId });
  });

  // ── Flavored routes: platform owns the gate + parse + envelope, vertical owns the hook ──

  // Provision ONE scope on the platform's instruction (K-31), CP-less: migrate the module
  // tables, project the role defs, grant the owner their role at scope level. The shared
  // control plane already owns the directory row + entitlements. Idempotent.
  app.post('/internal/provision', async (c) => {
    const body = provisionBody.parse(await c.req.json());
    // #3202: with no hook, nothing here can reserve the seat for an address, so refuse before any write.
    if (body.ownerEmail !== undefined && !deps.onProvision) {
      throw new HTTPException(501, { message: 'this app keeps no owner seat to reserve for an address' });
    }
    // The owner the seat (and its lockout repair) is for: the vertical's owner of record once it
    // has one (#1665). The platform re-sends the principal it minted at install on every re-run,
    // and after a hand-over that is the PREVIOUS owner. `body.owner` stays the first install's
    // owner, and what `onProvision` records a seat for, which it keeps first-write-wins.
    const recorded = deps.resolveOwner
      ? await deps.resolveOwner(c.env, { tenantId: body.tenantId, scopeId: body.scopeId })
      : null;
    const owner = recorded ?? body.owner;
    const provisioned = await deps.hostFor(c.env).provisionScopeLocal({
      tenantId: body.tenantId,
      scopeId: body.scopeId,
      owner,
      roles: deps.roles,
      ownerRoleKey: deps.ownerRoleKey,
      entitlements: body.entitlements,
      identityLinks: body.identityLinks,
      connectionGrants: body.connectionGrants,
      connectionEntityGrants: body.connectionEntityGrants,
      connectionKeys: body.connectionKeys,
      switchedOff: body.switchedOff,
      tenantHeld: body.tenantHeld,
      switchedOffPeers: body.switchedOffPeers,
      tenantHeldPeers: body.tenantHeldPeers,
      switchFences: body.switchFences,
      ...(body.scopeType === undefined ? {} : { scopeType: body.scopeType }),
      ...(body.childOf === undefined ? {} : { parentScopeId: body.childOf }),
      ...(body.contractBindings === undefined ? {} : { contractBindings: body.contractBindings }),
      ...(body.existing ? { existing: true } : {}),
    });
    const hooked = await deps.onProvision?.(c.env, body);
    // #3202: a manager provisioned this tenant for one person's address, and only the hook can say
    // the seat was reserved for it. Refused without that word, so the platform fails the request
    // instead of calling a tenant the requester's while a first-sign-in window is open on it.
    const ownerAddressReserved = body.ownerEmail !== undefined && hooked?.ownerAddressReserved === true;
    if (body.ownerEmail !== undefined && !ownerAddressReserved) {
      throw new HTTPException(501, {
        message: `this app did not reserve scope ${body.scopeId}'s owner seat for the requested address — its onProvision hook must pass ownerEmail on`,
      });
    }
    await reseatPlugins(c.env, body, body.plugins);
    // #1902: onto the platform-supplied sweeper's roster, so the scope's schedules run. Last, so
    // only a scope whose provision got this far — the vertical's hook included — is swept; the
    // platform retries a failed provision, and the note is idempotent like the rest of it.
    await platformSweeperOf(c.env)?.noteScope(body.tenantId, body.scopeId);
    // K-69: and the same word held by the scope, which its own alarm's roster gate reads.
    await deps.hostFor(c.env).noteServedLocal?.(body.tenantId, body.scopeId);
    return c.json(
      {
        tenantId: body.tenantId,
        scopeId: body.scopeId,
        owner,
        ...(ownerAddressReserved ? { ownerAddressReserved: true } : {}),
        // #2993 part 3: the type the scope holds, answered when the platform named one, so a platform
        // can tell this provision fixed it from one by a host that ignored the field.
        ...(body.scopeType !== undefined && provisioned?.scopeType ? { scopeType: provisioned.scopeType } : {}),
        // #2995: and the parent it holds, for the same reason: a host that ignored the field fixed no link.
        ...(body.childOf !== undefined && provisioned?.parentScopeId ? { childOf: provisioned.parentScopeId } : {}),
        ...switchedOffAnswer(provisioned?.switchedOff),
        ...skippedConnectionGrantsAnswer(provisioned?.skippedConnectionGrants),
        ...contractBindingsAnswer(provisioned?.contractBindings),
      },
      201,
    );
  });

  // Repair a scope stuck at the #332 lockout (roles projected, no principal holding one —
  // e.g. a promote recreated the scope DO storage, #321). The builder can't reach the
  // secret-gated /internal/provision, so the control plane calls this on their behalf
  // after checking ownership. It re-sources the owner from the vertical's durable
  // owner-of-record and re-runs the idempotent provision. No owner in the body.
  // The kernel half SEATS its tuples (#1659): what is missing comes back, what an operator
  // revoked stays revoked — except the owner's seat on a scope no one else can act in.
  // D-83: seat a named environment's scope. Ownerless, whatever the app keeps (its script never ran the
  // install that writes an owner record), and its peers no further than `peerCap`, which the host stores
  // in the scope so it bounds every later check and the next seat replaces it. A host that cannot apply
  // the cap is refused before anything is seated; a deployment built before this route answers 404, so the
  // platform never has an older one seat every declared peer through `/internal/reconcile`.
  app.post('/internal/environment-seat', async (c) => {
    const body = environmentSeatBody.parse(await c.req.json());
    const host = deps.hostFor(c.env);
    if (!host.seatScopeLocal || host.appliesPeerCap !== true) {
      throw new HTTPException(501, { message: 'this host cannot bound an environment\'s peers: update @substrat-run/adapter-cloudflare and push again' });
    }
    const seated = await host.seatScopeLocal({
      tenantId: body.tenantId,
      scopeId: body.scopeId,
      connectionGrants: body.connectionGrants,
      connectionEntityGrants: body.connectionEntityGrants,
      switchedOff: body.switchedOff,
      tenantHeld: body.tenantHeld,
      switchedOffPeers: body.switchedOffPeers,
      tenantHeldPeers: body.tenantHeldPeers,
      switchFences: body.switchFences,
      ...(body.entitlements ? { entitlements: body.entitlements } : {}),
      ...(body.contractBindings === undefined ? {} : { contractBindings: body.contractBindings }),
      ...(body.connectionKeys ? { connectionKeys: body.connectionKeys } : {}),
      peerCap: body.peerCap,
    });
    if (!seated?.peerCapped) throw new HTTPException(500, { message: 'the host seated the environment without applying its peer cap' });
    await platformSweeperOf(c.env)?.noteScope(body.tenantId, body.scopeId);
    // K-69: and the same word held by the scope, which its own alarm's roster gate reads.
    await deps.hostFor(c.env).noteServedLocal?.(body.tenantId, body.scopeId);
    return c.json({
      tenantId: body.tenantId,
      scopeId: body.scopeId,
      owner: null,
      peerCapped: true,
      ...switchedOffAnswer(seated.switchedOff),
      ...skippedConnectionGrantsAnswer(seated.skippedConnectionGrants),
      ...contractBindingsAnswer(seated.contractBindings),
      ...(seated.sealingKeys === undefined ? {} : { sealingKeys: seated.sealingKeys }),
    });
  });

  // #4137: every answer of the reconcile, a refusal included, names the version this deployment runs,
  // so the platform ends an ask on a refusal only when the code that refused is the code it is due.
  app.use('/internal/reconcile', async (c, next) => {
    await next();
    const running = (c.env as { SUBSTRAT_VERSION_ID?: unknown } | undefined)?.SUBSTRAT_VERSION_ID;
    if (typeof running === 'string' && running !== '') c.res.headers.set(RUNNING_VERSION_HEADER, running);
  });
  app.post('/internal/reconcile', async (c) => {
    const body = reconcileBody.parse(await c.req.json());
    const owner = deps.resolveOwner ? await deps.resolveOwner(c.env, { tenantId: body.tenantId, scopeId: body.scopeId }) : null;
    if (!owner) {
      // #2263: a vertical that keeps NO owner of record can never have a full reconcile, so a caller
      // that accepts it gets the ownerless one — what this version declares, seated — rather than
      // nothing at all, which left every scope provisioned before a declaration without it for
      // good. `owner: null` says no owner was re-sourced, so no lockout was repaired.
      //
      // A vertical that keeps one and found none for an INSTALL (an unclaimed seat, say) stays the 409
      // below: it is owed the FULL reconcile once the record exists, and a seat answered as a success
      // would let the platform record the version as reconciled. D-83: a named environment's scope is
      // not owed one. Its script never ran the install that writes the record, so it is seated too.
      const host = deps.hostFor(c.env);
      if (body.ownerless === 'seat' && (!deps.resolveOwner || body.environment) && host.seatScopeLocal) {
        const seated = await host.seatScopeLocal({
          tenantId: body.tenantId,
          scopeId: body.scopeId,
          connectionGrants: body.connectionGrants,
          connectionEntityGrants: body.connectionEntityGrants,
          switchedOff: body.switchedOff,
          tenantHeld: body.tenantHeld,
          switchedOffPeers: body.switchedOffPeers,
          tenantHeldPeers: body.tenantHeldPeers,
          switchFences: body.switchFences,
          // #3721: a key granted after provision reaches the scope here, or nowhere.
          ...(body.entitlements ? { entitlements: body.entitlements } : {}),
          ...(body.contractBindings === undefined ? {} : { contractBindings: body.contractBindings }),
          // D-83: what the environment's own connection seals with. An install's keys stay as they are.
          ...(body.environment && body.connectionKeys ? { connectionKeys: body.connectionKeys } : {}),
        });
        await reseatPlugins(c.env, body, body.plugins);
        await platformSweeperOf(c.env)?.noteScope(body.tenantId, body.scopeId);
        // K-69: and the same word held by the scope, which its own alarm's roster gate reads.
        const noted = await deps.hostFor(c.env).noteServedLocal?.(body.tenantId, body.scopeId);
        return c.json({
          tenantId: body.tenantId,
          scopeId: body.scopeId,
          owner: null,
          ...switchedOffAnswer(seated?.switchedOff),
          ...skippedConnectionGrantsAnswer(seated?.skippedConnectionGrants),
          ...contractBindingsAnswer(seated?.contractBindings),
          ...(seated?.sealingKeys === undefined ? {} : { sealingKeys: seated.sealingKeys }),
          ...(noted?.keptCopy ? { keptCopy: true } : {}),
        });
      }
      if (!deps.resolveOwner) throw new HTTPException(501, { message: 'this app keeps no owner-of-record to reconcile from' });
      throw new HTTPException(409, {
        message:
          `no owner of record for scope ${body.scopeId} — cannot reconcile. Finish the install if it never completed. ` +
          "If the scope is in use, do not run the install again: read its owner seat and restore its sign-in records " +
          'where the app is served.',
      });
    }
    const reconciled = await deps.hostFor(c.env).provisionScopeLocal({
      tenantId: body.tenantId,
      scopeId: body.scopeId,
      owner,
      roles: deps.roles,
      ownerRoleKey: deps.ownerRoleKey,
      entitlements: body.entitlements,
      identityLinks: body.identityLinks,
      connectionGrants: body.connectionGrants,
      connectionEntityGrants: body.connectionEntityGrants,
      connectionKeys: body.connectionKeys,
      // #1742: back off inside the seat's unit — see `provisionScopeLocal`.
      switchedOff: body.switchedOff,
      tenantHeld: body.tenantHeld,
      switchedOffPeers: body.switchedOffPeers,
      tenantHeldPeers: body.tenantHeldPeers,
      switchFences: body.switchFences,
      // #2071: from the platform's body — the reviewed registry — never from this vertical's code.
      entityGrants: body.entityGrants,
      ...(body.contractBindings === undefined ? {} : { contractBindings: body.contractBindings }),
      ...(body.existing ? { existing: true } : {}),
    });
    /**
     * The VERTICAL's half of a provision runs here too — and it did not, which made this
     * route a repair that could not repair.
     *
     * "Re-runs the idempotent provision" was only ever true of the kernel half: roles
     * projected, owner seated. Everything a vertical does for itself at provision — the
     * service principals ticket0 mints, the site another registers — was skipped, so a
     * scope could be reconciled as often as you liked and still be missing whatever its
     * own hook creates. That is worst exactly where it matters most: an install that
     * predates a new service principal has no other way to receive one, since
     * `/internal/provision` is called at install and never again.
     *
     * `onProvision` is required to be idempotent (this route and the drain's retry both
     * re-run it), so calling it here asks nothing new of a vertical. `slug` and `name`
     * are absent — the platform does not carry them on a reconcile, and both are
     * optional for exactly this kind of caller.
     *
     * #4137: the scope's type and parent are carried, as the scope itself holds them, in the fields
     * its provision named them in. A hook that seats by them would otherwise read every child as the
     * install's home scope, seat the wrong type's roles, and be refused on every reconcile.
     *
     * The platform's sweeper is noted here for the same reason (#1902): a scope provisioned
     * before its vertical's upload carried a sweeper joins the roster on its next reconcile.
     */
    await reseatPlugins(c.env, body, body.plugins);
    const parent = reconciled?.parentScopeId === undefined ? undefined : scopeIdOf.parse(reconciled.parentScopeId);
    await deps.onProvision?.(c.env, {
      tenantId: body.tenantId,
      scopeId: body.scopeId,
      owner,
      ...(reconciled?.scopeType === undefined ? {} : { scopeType: reconciled.scopeType }),
      ...(parent === undefined ? {} : { parentScopeId: parent, childOf: parent }),
      ...(body.entitlements ? { entitlements: body.entitlements } : {}),
      ...(body.identityLinks ? { identityLinks: body.identityLinks } : {}),
      ...(body.connectionGrants ? { connectionGrants: body.connectionGrants } : {}),
      ...(body.connectionEntityGrants ? { connectionEntityGrants: body.connectionEntityGrants } : {}),
      ...(body.connectionKeys ? { connectionKeys: body.connectionKeys } : {}),
    });
    await platformSweeperOf(c.env)?.noteScope(body.tenantId, body.scopeId);
    // K-69: and the same word held by the scope, which its own alarm's roster gate reads.
    const noted = await deps.hostFor(c.env).noteServedLocal?.(body.tenantId, body.scopeId);
    return c.json({
      tenantId: body.tenantId,
      scopeId: body.scopeId,
      owner,
      ...switchedOffAnswer(reconciled?.switchedOff),
      // #2185: what the platform records beside its receipt — whether the retirements finished.
      ...retirementsAnswer(reconciled?.retirementsLeftOpen),
      // #2184: and which binding shapes the scope has ever bound, for the binding-shape gate.
      ...boundShapesAnswer(reconciled?.boundShapeTypes),
      // #2430: and any delivered connection grant it did not seat, naming a reserved key.
      ...skippedConnectionGrantsAnswer(reconciled?.skippedConnectionGrants),
      ...contractBindingsAnswer(reconciled?.contractBindings),
      ...(noted?.keptCopy ? { keptCopy: true } : {}),
    });
  });

  // Upsert per-instance config on the platform's instruction (vertical-auth-detach.md
  // §2.2) — the delivery half of the dashboard's Env tab, and how a scope's `substrat:auth`
  // issuer choice arrives. Idempotent upserts; keyed by scope.
  app.post('/internal/configure', async (c) => {
    if (!deps.onConfigure) {
      throw new HTTPException(501, { message: 'this app stores no per-instance config' });
    }
    const { remove, ...body } = configureRequest.parse(await c.req.json());
    if (body.entries.length > 0) await deps.onConfigure(c.env, body);
    // A removal is named in the answer only once it is applied: the platform reports nothing removed
    // that the app has not confirmed, and an app without the hook confirms nothing.
    let removed: string[] | undefined;
    if (remove?.length && deps.onUnconfigure) {
      const said = await deps.onUnconfigure(c.env, { tenantId: body.tenantId, scopeId: body.scopeId, keys: remove });
      removed = Array.isArray(said) ? remove.filter((key) => said.includes(key)) : remove;
    }
    return c.json({ scopeId: body.scopeId, entries: body.entries.length, ...(removed ? { removed } : {}) });
  });

  app.post('/internal/preview-config', async (c) => {
    if (!deps.onReadPreviewConfig) {
      throw new HTTPException(501, { message: 'this app cannot read settings for a preview' });
    }
    const body = readPreviewConfigBody.parse(await c.req.json());
    const values = await deps.onReadPreviewConfig(c.env, body);
    const entries = body.keys.flatMap((key) =>
      Object.hasOwn(values, key) && typeof values[key] === 'string' ? [{ key, value: values[key] }] : [],
    );
    return c.json({ entries });
  });

  // The owner seat (#925), read and claimed on the platform's instruction. Both answer 501
  // without a hook, so a control plane can tell "this vertical binds logins some other way"
  // from a failure. The claim link is the ONE `/internal` answer that carries a credential,
  // and it is allowed to precisely because nothing persists it: the vertical holds a hash,
  // the platform relays it once, the dashboard shows it. Parsed on the way OUT as well as in
  // — a hook returning the wrong shape is a 400 here, never a half-rendered seat upstream.
  app.get('/internal/owner-seat', async (c) => {
    if (!deps.ownerSeat) {
      throw new HTTPException(501, { message: 'this app keeps no owner seat' });
    }
    const ref = {
      tenantId: tenantIdOf.parse(c.req.query('tenantId')),
      scopeId: scopeIdOf.parse(c.req.query('scopeId')),
    };
    return c.json(ownerSeat.parse(await deps.ownerSeat(c.env, ref)));
  });

  app.post('/internal/owner-claim', async (c) => {
    if (!deps.mintOwnerClaim) {
      throw new HTTPException(501, { message: 'this app keeps no owner seat' });
    }
    const body = ownerClaimBody.parse(await c.req.json());
    const link = await deps.mintOwnerClaim(
      c.env,
      { tenantId: body.tenantId, scopeId: body.scopeId },
      { origin: body.origin, ...(body.actor ? { actor: body.actor } : {}) },
    );
    if (!link) {
      throw new HTTPException(409, {
        message: `the owner seat of scope ${body.scopeId} is already claimed — nothing to mint a claim link for`,
      });
    }
    return c.json(ownerClaimLink.parse(link), 201);
  });

  // The owner HAND-OVER (#1665), on the platform's instruction, which audits it. Four writes in
  // two Durable Objects, with no transaction spanning them, so the ORDER is the contract:
  //
  //   1. the record: the identity directory moves `owner_of_record` from→to and opens the
  //      hand-over. Every refusal is decided here or in the role read just before it, before
  //      anything is written;
  //   2. the seat: `to` is granted the owner role at scope level;
  //   3. the revoke: `from`'s owner role is tombstoned;
  //   4. the close: the directory marks this hand-over done.
  //
  // `to` is seated before `from` is revoked, so the scope never has zero live owner seats. The
  // record moves FIRST so that a failure part-way never leaves an extra seat that nothing
  // recorded. Stopped after 1: the record names `to` while `from` still holds the seat, and a
  // lockout repair in that window re-seats `to`, the owner the caller asked for. Stopped after
  // 2 or 3: both may be seated, the record names `to`. Re-sending the same hand-over reads
  // `already` at step 1 and runs 2–4 again, which are idempotent; after step 4 it reads `done`
  // and writes NOTHING, so a stale retry cannot re-seat or revoke over what the scope decided
  // since. There is always exactly one owner of record. A hand-over that can no longer finish
  // (`to` removed after step 1: its resend is `wedged`, every other one `in-flight`) is closed by
  // `abandon: true`, which seats and revokes nothing.
  //
  // `from` loses the owner ROLE at scope level only: its login stays bound and any other grant
  // it holds stays, so a former owner who should keep working is re-invited or re-granted.
  /** The scope-host verbs the hand-over calls, required: each is optional on a host, and a 501 says which is missing. */
  type HandOverVerbs = Required<Pick<VerticalScopeHost, 'assignScopeRole' | 'revokeScopeRole' | 'hasScopeRoleLocal' | 'scopeRoleRefusal'>>;
  app.post('/internal/owner-transfer', async (c) => {
    const body = ownerTransferBody.parse(await c.req.json());
    const ref = { tenantId: body.tenantId, scopeId: body.scopeId };
    const pair = { from: body.from, to: body.to };
    // Staff's way out of a hand-over that can no longer finish: close the open pair as
    // abandoned. No seat, no revoke; the record stays on `to`, and a new hand-over starts there.
    if (body.abandon) {
      const roles = deps.hostFor(c.env);
      if (!deps.abandonOwnerTransfer || !roles.hasScopeRoleLocal) {
        throw new HTTPException(501, { message: 'this app cannot abandon a hand-over' });
      }
      const toHoldsRole = await roles.hasScopeRoleLocal(body.tenantId, body.scopeId, body.to);
      const closed = ownerTransferAbandon.parse(await deps.abandonOwnerTransfer(c.env, ref, { ...pair, toHoldsRole }));
      if (closed === 'not-open') {
        throw new HTTPException(409, {
          message: `scope ${body.scopeId} has no open hand-over ${body.from} → ${body.to} to abandon`,
        });
      }
      if (closed === 'healthy') {
        throw new HTTPException(409, {
          message: `scope ${body.scopeId}: the hand-over ${body.from} → ${body.to} can still finish — resend it instead`,
        });
      }
      const abandoned: OwnerTransferResult = {
        scopeId: body.scopeId,
        from: body.from,
        owner: body.to,
        outcome: 'abandoned',
        fromRevoked: false,
      };
      return c.json(abandoned);
    }
    if (!deps.transferOwner || !deps.completeOwnerTransfer) {
      throw new HTTPException(501, { message: 'this app keeps no owner seat' });
    }
    const served = deps.hostFor(c.env);
    if (!served.assignScopeRole || !served.revokeScopeRole || !served.hasScopeRoleLocal) {
      return refuseStatus(c, 501, 'this deployment cannot seat a new owner (#1665) — redeploy it. Nothing was moved.');
    }
    // #2531: a scope host without `scopeRoleRefusal` predates the person's door (#2447, the same
    // release), so it would ignore the `'person'` below and seat through the platform's door. Fail
    // closed rather than seat unjudged: the pair is upgraded together.
    if (!served.scopeRoleRefusal) {
      return refuseStatus(
        c,
        501,
        "this deployment's scope host cannot judge the owner seat as a person's (#2447) — upgrade the adapter beside " +
          '@substrat-run/vertical-host and redeploy. Nothing was moved.',
      );
    }
    const host = served as VerticalScopeHost & HandOverVerbs;
    // A bound login is not enough: `to` must still hold a role here. A member removed by
    // revoking their role keeps the binding, and handing them the scope would seat someone
    // the scope already let go. Read before step 1 and decided by the directory, which judges
    // an open hand-over first so a refusal names the real state; a refusal writes nothing.
    // #2447: the successor is a person, so the owner role is seated through the person's door — asked
    // before the record moves, so a refusal (a role carrying a key reserved to a system principal)
    // writes nothing and the owner of record stays who it was. A 409, the status the platform audits
    // as "refused, nothing written". When the record already names `to` (a finished hand-over's
    // repeat, or a resend of an open one), the record's own answer decides first, below.
    // #3962: the role this scope's type seats its owner in, which is what provisioning seated.
    const ownerRoleKey = host.ownerRoleOf ? await host.ownerRoleOf(body.scopeId, deps.ownerRoleKey) : deps.ownerRoleKey;
    const seatRefusal = await host.scopeRoleRefusal(body.scopeId, ownerRoleKey, 'person');
    const recorded = seatRefusal && deps.resolveOwner ? await deps.resolveOwner(c.env, ref) : null;
    if (seatRefusal && recorded !== body.to) {
      throw new HTTPException(409, { message: `scope ${body.scopeId}: the owner role cannot be handed to a person: ${seatRefusal}. Nothing was moved.` });
    }
    const toHoldsRole = await host.hasScopeRoleLocal(body.tenantId, body.scopeId, body.to);
    const record = ownerTransferRecord.parse(await deps.transferOwner(c.env, ref, { ...pair, toHoldsRole }));
    if (record.outcome === 'refused') {
      const open = record.inFlight ? ` (${record.inFlight.from} → ${record.inFlight.to})` : '';
      throw new HTTPException(409, { message: `scope ${body.scopeId} ${ownerTransferRefusal[record.reason]}${open}` });
    }
    if (record.owner !== body.to) {
      // A hook answering success for a principal nobody asked for: stop before any seat moves.
      throw new HTTPException(500, { message: 'the owner-transfer hook answered a different owner than `to`' });
    }
    const answer = { scopeId: body.scopeId, from: body.from, owner: body.to, outcome: record.outcome };
    if (record.outcome === 'done') return c.json({ ...answer, fromRevoked: false } satisfies OwnerTransferResult);
    if (seatRefusal) {
      // The record names `to` already and the seat is refused, so nothing more is written. An open
      // hand-over's resend is a refusal (409); a record this call moved (a race with the read above)
      // is not "nothing written", so it is a 500, which the platform audits as `failed`.
      const message =
        `scope ${body.scopeId}: the owner record names ${body.to}, but the owner role cannot be seated in a person: ` +
        `${seatRefusal}. Nothing was seated or revoked. The hand-over stays open and finishes on a resend once the owner ` +
        `role can be seated in a person again (a release whose owner role carries no key reserved to a system principal). ` +
        `It cannot be abandoned while ${body.to} still holds a role here; take that role back first to abandon it.`;
      throw new HTTPException(record.outcome === 'already' ? 409 : 500, { message });
    }
    await host.assignScopeRole(body.scopeId, body.to, ownerRoleKey, 'person');
    // #3962: a scope provisioned before its type named an owner role seated its owner in the app's
    // one owner role, and a reconcile only adds the type's beside it. So the hand-over takes back
    // both: the outgoing owner keeps neither. A revoke of a seat `from` does not hold is a no-op.
    const revokedTypeRole = await host.revokeScopeRole(body.scopeId, body.from, ownerRoleKey);
    const revokedAppRole =
      ownerRoleKey !== deps.ownerRoleKey ? await host.revokeScopeRole(body.scopeId, body.from, deps.ownerRoleKey) : false;
    const fromRevoked = revokedTypeRole || revokedAppRole;
    if (!(await deps.completeOwnerTransfer(c.env, ref, pair))) {
      // Seated and revoked, but the hand-over was no longer the open one to close: it was
      // abandoned (or closed) while this ran. Not a success to report quietly, and not a 409
      // either — a 409 here means "nothing was written", and a seat and a revoke were. A 500,
      // which the platform audits as `failed`.
      const message =
        `scope ${body.scopeId}: seated ${body.to} and revoked ${body.from}'s owner seat, but the hand-over ` +
        `${body.from} → ${body.to} was no longer open to close — it was abandoned or closed meanwhile; check the owner seats`;
      console.error(`owner-transfer: ${message}`);
      throw new HTTPException(500, { message });
    }
    return c.json({ ...answer, fromRevoked } satisfies OwnerTransferResult);
  });

  // ── An installed vertical's MEMBERS (#1150), managed from the dashboard on the platform's
  //    instruction. One scope per call, addressed by the platform after its own (tenant, scope)
  //    check — never a walk across scopes (#1581). Every write is bounded (§5.1, K-21) by the
  //    `caller` the platform names, at this scope's node, by the kernel's verbs that check and
  //    write in one scope task. Being a tenant or dashboard admin confers nothing here: a caller
  //    holding no role in this scope can read the roster and change nothing.
  //
  //    The owner of record is refused a removal or a role change (409): moving the owner is the
  //    hand-over (`/internal/owner-transfer`, #1665), which seats the successor first. A
  //    principal holding a role outside the vertical's declared member roles (a service
  //    account, say) is refused too — it is not a person the dashboard manages. ──

  /** The member verbs every member route calls, required. */
  type MemberVerbs = Required<Pick<
    VerticalScopeHost,
    | 'assignScopeRoleBounded' | 'listScopeRoleHolders' | 'changeScopeRoleBounded' | 'revokeScopeRolesBounded' | 'revokeScopeRole'
    | 'mintBecomeCapabilityBounded' | 'revokeBecomeCapability' | 'becomeLinkStates'
  >>;

  /** The hook, the host's member verbs and the vertical's directory every member route needs, or a 501. */
  const memberSurface = (env: Env, ref: { tenantId: TenantId; scopeId: ScopeId }, host: VerticalScopeHost = deps.hostFor(env)) => {
    const members = deps.members;
    if (!members) throw new HTTPException(501, { message: 'this app declares no member roles' });
    const verbs: (keyof MemberVerbs)[] = [
      'assignScopeRoleBounded', 'listScopeRoleHolders', 'changeScopeRoleBounded', 'revokeScopeRolesBounded', 'revokeScopeRole',
      'mintBecomeCapabilityBounded', 'revokeBecomeCapability', 'becomeLinkStates',
    ];
    if (verbs.some((v) => typeof host[v] !== 'function')) {
      throw new HTTPException(501, { message: 'this deployment’s scope host predates member management — update @substrat-run/adapter-cloudflare' });
    }
    return {
      members,
      host: host as VerticalScopeHost & MemberVerbs,
      directory: members.directory(env, ref),
      /** The owner of record, whom a removal or a role move refuses. */
      owner: async () => (deps.resolveOwner ? await deps.resolveOwner(env, ref) : null),
    };
  };

  /** The 403 a refused bound answers — `coverageRefusal`, the wording `mountInviteRoutes` uses. */
  const assertCovered = (bound: unknown, roleKey: string, act: string): void => {
    const parsed = coverage.safeParse(bound);
    if (!parsed.success) throw new HTTPException(500, { message: 'the assignment bound did not answer with a coverage — refusing' });
    if (!parsed.data.covered) throw new HTTPException(403, { message: coverageRefusal(parsed.data.missing, roleKey, act) });
  };

  /**
   * The roles `principal` holds here, after refusing the owner of record and a principal holding
   * a role the dashboard does not manage.
   */
  const manageableRoles = async (
    surface: ReturnType<typeof memberSurface>,
    body: { tenantId: TenantId; scopeId: ScopeId; principal: PrincipalId },
  ): Promise<string[]> => {
    const [held, owner] = await Promise.all([
      surface.host.listScopeRoleHolders(body.tenantId, body.scopeId, body.principal).then((hs) => hs.map((h) => h.roleKey)),
      surface.owner(),
    ]);
    if (owner === body.principal) {
      throw new HTTPException(409, {
        message: `${body.principal} is the owner of record — hand the owner seat over first, then change or remove them`,
      });
    }
    const foreign = held.filter((r) => !surface.members.roles.includes(r));
    if (foreign.length > 0) {
      throw new HTTPException(409, {
        message: `${body.principal} holds ${foreign.join(', ')}, which this app does not let the dashboard manage`,
      });
    }
    return held;
  };

  app.get('/internal/members', async (c) => {
    const ref = {
      tenantId: tenantIdOf.parse(c.req.query('tenantId')),
      scopeId: scopeIdOf.parse(c.req.query('scopeId')),
    };
    const surface = memberSurface(c.env, ref);
    const [holders, bindings, invites, owner] = await Promise.all([
      surface.host.listScopeRoleHolders(ref.tenantId, ref.scopeId),
      surface.directory.listMemberBindings(ref.scopeId),
      surface.directory.listInvites(ref.scopeId),
      surface.owner(),
    ]);
    const known = new Map(bindings.map((b) => [b.principal, b]));
    const pending = new Set(invites.map((i) => i.principal));
    const roles = new Map<string, string[]>();
    for (const h of holders) roles.set(h.principal, [...(roles.get(h.principal) ?? []), h.roleKey]);
    // A principal whose only presence is an open invite is listed under `invites`, not twice.
    const members = [...roles]
      .filter(([principal]) => !(pending.has(principal) && (known.get(principal)?.logins ?? 0) === 0))
      .map(([principal, held]) => ({
        principal,
        roles: held,
        logins: known.get(principal)?.logins ?? 0,
        email: known.get(principal)?.email ?? null,
        owner: principal === owner,
      }));
    // An invite's `roleKey` is the role it was minted at; `roles` is what its principal holds now,
    // read from the scope — the one every bound is asked about.
    // #1686: where each invite's link stands, read from the scope in one call — never "open" for
    // a link the kernel revoked (its principal's holdings changed) or that expired.
    const ids = invites.flatMap((i) => (i.capabilityId ? [capabilityId.parse(i.capabilityId)] : []));
    // In pages of the read's cap, which refuses rather than truncates.
    const states: BecomeLinkState[] = [];
    for (let at = 0; at < ids.length; at += BECOME_LINK_STATES_MAX_IDS) {
      const page = ids.slice(at, at + BECOME_LINK_STATES_MAX_IDS);
      const answer = (await surface.host.becomeLinkStates(ref.tenantId, ref.scopeId, page)).map((s) => becomeLinkState.parse(s));
      if (answer.length !== page.length) break;
      states.push(...answer);
    }
    // One answer per id asked, as vertical-auth's `withLinkStates` holds it: a short answer would
    // list some invite with no state, which is not the same as a legacy invite's `null`.
    if (states.length !== ids.length) {
      throw new HTTPException(500, { message: 'the scope answered a link state per id it was not asked for — refusing' });
    }
    const linkOf = new Map(ids.map((id, n) => [id as string, states[n]!]));
    const open = invites.map(({ capabilityId: link, ...i }) => ({
      ...i,
      roles: roles.get(i.principal) ?? [],
      link: link ? (linkOf.get(link) ?? null) : null,
    }));
    return c.json(scopeMembers.parse({ roles: [...surface.members.roles], members, invites: open }));
  });

  app.post('/internal/members/invite', async (c) => {
    const body = memberInviteBody.parse(await c.req.json());
    const surface = memberSurface(c.env, body);
    if (!surface.members.roles.includes(body.roleKey)) {
      throw new HTTPException(400, { message: `'${body.roleKey}' is not a role this app lets a person be invited at` });
    }
    const minted = await surface.members.mint(
      {
        grant: (assignee) =>
          surface.host.assignScopeRoleBounded(body.tenantId, body.scopeId, body.caller, assignee, body.roleKey),
        mint: (link) => surface.host.mintBecomeCapabilityBounded(body.tenantId, body.scopeId, body.caller, link),
        record: (principal, tokenHash, link) =>
          surface.directory.createInvite(body.scopeId, principal, body.roleKey, body.email, tokenHash, link),
        revokeCapability: (link) => surface.host.revokeBecomeCapability(body.tenantId, body.scopeId, link, body.caller),
        rollback: (principal) => surface.host.revokeScopeRole(body.scopeId, principal, body.roleKey),
      },
      { roleKey: body.roleKey, email: body.email, origin: body.origin },
    );
    if (!minted.ok) throw new HTTPException(403, { message: coverageRefusal(minted.coverage.missing, body.roleKey, 'invite at') });
    return c.json(memberInviteLink.parse(minted.invite), 201);
  });

  app.post('/internal/members/role', async (c) => {
    const body = memberRoleBody.parse(await c.req.json());
    const host = await signedHostFor(c);
    const surface = memberSurface(c.env, body, host);
    // Off, a host from before the twin (an older adapter beside this host) serves the move by its plain method, as it did.
    const change = typeof host.changeScopeRoleBoundedPlatform === 'function' ? host.changeScopeRoleBoundedPlatform : platformSwitchOn(c.env) ? undefined : host.changeScopeRoleBounded;
    if (!change) {
      throw new HTTPException(501, { message: 'this deployment’s scope host predates the platform’s member role move — update @substrat-run/adapter-cloudflare' });
    }
    if (!surface.members.roles.includes(body.to)) {
      throw new HTTPException(400, { message: `'${body.to}' is not a role this app lets the dashboard assign` });
    }
    const [, invite] = await Promise.all([
      manageableRoles(surface, body),
      surface.directory.getInvite(body.scopeId, body.principal),
    ]);
    // A pending invitee's role is changed by inviting again, not by moving it: the invite row
    // records the role it was minted at, the link and its email were sent for that, and the two
    // stores have no transaction to keep a move in step with the row. A UX guard ONLY — nothing
    // is bounded by the row's role (every withdrawal is bounded by the roles the principal holds,
    // in the scope task that takes them), so a move that slips in before the row exists is safe.
    if (invite) {
      throw new HTTPException(409, {
        message: `${body.principal} has an open invite at '${invite.roleKey}' — withdraw it and invite them again at the new role`,
      });
    }
    // One scope task: both bounds, then the tombstone and the grant together, or nothing.
    const bound = await change.call(host, body.tenantId, body.scopeId, body.caller, body.principal, body.from, body.to);
    assertCovered(bound, `${body.from}' to '${body.to}`, 'move a member from');
    return c.json({ principal: body.principal, from: body.from, to: body.to });
  });

  // Removal, in an order that an accept cannot get between (an accept only binds, in the
  //    identity directory — see vertical-auth's accept route for that invariant):
  //   1. every scope role taken in ONE scope task, bounded there by the roles the principal holds
  //      — not an invite row's `roleKey`, which records what was minted and may be stale (Codex
  //      #2057 r2). A refusal writes nothing, the open invite included;
  //   2. the open invite withdrawn — from here an accept of its link finds nothing;
  //   3. every login bound to the principal unbound — undoing an accept that landed before 2;
  //   4. a re-read: nothing may still be bound or open, or the removal reports a failure.
  // A failure after 1 leaves a narrowing behind, and the same call completes it.
  app.post('/internal/members/remove', async (c) => {
    const body = memberRemoveBody.parse(await c.req.json());
    const host = await signedHostFor(c);
    const surface = memberSurface(c.env, body, host);
    const removeRoles = typeof host.revokeScopeRolesBoundedPlatform === 'function' ? host.revokeScopeRolesBoundedPlatform : platformSwitchOn(c.env) ? undefined : host.revokeScopeRolesBounded;
    if (!removeRoles) {
      throw new HTTPException(501, { message: 'this deployment’s scope host predates the platform’s member removal — update @substrat-run/adapter-cloudflare' });
    }
    const [held, invite] = await Promise.all([
      manageableRoles(surface, body),
      surface.directory.getInvite(body.scopeId, body.principal),
    ]);
    // Not a member: no scope role and no open invite. Removal is bounded by the roles it takes,
    // so with none it would be bounded by nothing — and still unbind every login, letting a
    // caller who holds nothing here sign out someone held only by entity grants.
    if (held.length === 0 && !invite) {
      throw new HTTPException(404, { message: `${body.principal} holds no role in this scope and has no open invite` });
    }
    const taken = await removeRoles.call(host, body.tenantId, body.scopeId, body.caller, body.principal);
    assertCovered(taken.coverage, body.principal, 'remove the member');
    if (invite) {
      // The link first, named by the row, then the row (#1686) — vertical-auth's
      // `withdrawMemberInvite` order: a failed revoke leaves the row for the retry to find.
      const link = await surface.directory.inviteLink(body.scopeId, body.principal);
      if (link) {
        const revoke = await surface.host.revokeBecomeCapability(body.tenantId, body.scopeId, capabilityId.parse(link), body.caller);
        if (!revoke.ok) assertCovered(revoke.coverage, body.principal, 'withdraw the link of');
      }
      await surface.directory.revokeInvite(body.scopeId, body.principal);
    }
    const unbound = await surface.directory.unbindPrincipal(body.scopeId, body.principal);
    const [bindings, open] = await Promise.all([
      surface.directory.listMemberBindings(body.scopeId),
      surface.directory.getInvite(body.scopeId, body.principal),
    ]);
    if ((bindings.find((b) => b.principal === body.principal)?.logins ?? 0) > 0 || open) {
      throw new HTTPException(500, {
        message: `removing ${body.principal}: a login or an open invite is still there after the removal — retry it`,
      });
    }
    return c.json(memberRemoval.parse({ revoked: taken.revoked, unbound: unbound.length, inviteWithdrawn: invite !== null }));
  });

  // ── The guaranteed error envelope — the whole point (#510). Without this, Hono answers
  //    an uncaught throw with the runtime's bare "Internal Server Error" and the control
  //    plane relays that with no diagnosis. Here every failure becomes { error: <message> },
  //    which vertical-client.refusal() passes through intact. Registered LAST so it wins. ──
  app.onError((thrown, c) => {
    const err = scopeMovingOf(thrown) ?? thrown;
    // The shared vocabulary (`./errors.ts`) decides the status. It also answers "no
    // opinion", which THIS surface turns into the caller's 400 — the control plane
    // relays the status verbatim and retries 5xx, so an unrecognised throw must not
    // claim to be the platform's fault. `mountOperations` answers no-opinion differently.
    // A vertical's own `mapError` outranks it and is rendered the same way, so its
    // answer is a problem document too rather than the last `{ error }` on the surface.
    const seen = decideStatus(err);
    // An infrastructure fault is the PLATFORM failing, not the request (#559). Defaulting
    // it to 400 taught every layer above to treat a Cloudflare outage as the caller's
    // fault — the control plane relays the status verbatim, and its retry convention
    // (install path) deliberately retries 5xx while surfacing 4xx immediately, so the
    // misclassification also disarmed any retry. 502 is the honest answer. Log it
    // structured so the vertical's observability keeps stage + reference queryable.
    if (seen.platformFault) {
      console.error('vertical-host.platform-fault', {
        method: c.req.method,
        path: c.req.path,
        detail: seen.message,
        stack: err instanceof Error ? err.stack : undefined,
      });
    }
    // The returned status, not `seen`'s: a scope-gate refusal answers the neutral 404 whatever a
    // mapper decided (#113).
    const { status, body } = problemOf(seen, err, c.req.path);
    return c.body(JSON.stringify(withRequestIdMember(body, c)), status, {
      'content-type': PROBLEM_CONTENT_TYPE,
    });
  });
}

export * from './operations-routes.js';
// #3134 part 3: the app's machine client (`substrat:machine`), and a local stand-in for its issuer.
export * from './machine-token.js';
// 25d A (scope-facets.md §9): the declared operations as data, for an entry that runs none of the app's code.
export {
  isOperationSurface,
  operationSurfaceOf,
  readOperationSurface,
  OPERATION_SURFACE_KIND,
  OPERATION_SURFACE_VERSION,
  type OperationSurface,
  type OperationSurfaceOptions,
  type OperationSurfaceRoute,
} from './operation-surface.js';
// 25d A (scope-facets.md §9): the door module's options as data, its hooks marked for the routes facet.
export {
  doorDeclarationOf,
  readDoorDeclaration,
  DOOR_DECLARATION_KIND,
  DOOR_DECLARATION_VERSION,
  ROUTES_FACET_HOOK,
  type DoorDeclaration,
} from './door-declaration.js';
// 25d A (scope-facets.md §9): the world module as data, its `build` run in the routes facet.
export {
  worldDeclarationOf,
  readWorldDeclaration,
  WORLD_DECLARATION_KIND,
  WORLD_DECLARATION_VERSION,
  type DeclaredWorld,
  type WorldDeclaration,
} from './world-declaration.js';
export { READS_VERSION, type MountReadsOptions, type ReadsAnswer } from './reads-route.js';
// #3691: the event contract the reference offers beside the HTTP one.
export { eventContractOf, type EventContractModule } from './api-docs.js';
// K-58 step 6 (#3374): the platform's page for a consent round the operation asked for by writing.
export { connectRequestUrl } from '@substrat-run/contracts';
// #3374 (b), #3476: and the platform's form for a pasted credential, the write-only door.
export { connectCredentialUrl } from '@substrat-run/contracts';
export { mailInAddress, MailInAddressError } from './mail-in.js';
export type { MailInAddressRequest } from './mail-in.js';
export { listConnectLinks, ConnectLinkRequestError } from './connect-link.js';
export type { ConnectLinkListRequest } from './connect-link.js';
export { listBindings, listOwnConnections, syncConnections, requestCheckout, bindConnectionOnEntity, presignSourceItem, processSourceItem, uploadSourceItem, ConnectionRequestError } from './connections.js';
export type { UploadSourceItemRequest } from './connections.js';
export type { ConnectionReadAccess, ListBindingsRequest, ListOwnConnectionsRequest, SyncConnectionsRequest, CheckoutRequest, EntityBindRequest, PresignSourceItemRequest, ProcessSourceItemRequest } from './connections.js';
export * from './source-open.js';
export * from './source-upload-mount.js';
export * from './mcp.js';
// #3705: the code-mode endpoint's `search` — its limits, its match shape and the index interface.
export * from './mcp-search.js';
// #3360 decision 3: the master's `apps_search` and `apps_call`, over the internal MCP line.
export * from './mcp-apps.js';
export { externalInput, externalJson, externalResult } from './wire.js';
export * from './public-surface.js';
// #1672: the link-share exchange — a capability's secret traded for an HttpOnly session.
export * from './capability-exchange.js';
// #3139: one answer to a request for a stored file — streamed, ranged, hardened.
export { attachmentDisposition, hardenFileResponse, parseByteRange, serveAttachment } from './attachment-serve.js';
export * from './upload-link.js';
// #3139: reading a file through a download link, the read-side counterpart.
export * from './download-link.js';
// #1706: calling another vertical of the same tenant, from harness code.
export * from './peer-client.js';
// #1859: the live-read route — the Origin gate and the pure host's 501, once.
export * from './live.js';
// #1978: the request log and the router assertion every deployed vertical mounts, moved
// here from the kernel. The platform-call check is contracts' (`./wire-auth`, #1998),
// re-exported here for the verticals that check it, beside the kick flags they raise.
export * from './invocation-log.js';
export * from './routed-node.js';
export { readRoutedGeo } from './routed-geo.js';
export * from './rate-limit.js';
export { assertPlatformCall, PlatformCallError } from '@substrat-run/contracts/wire-auth';
export * from './kick-flags.js';
// Not `registeredScopeSweepHost`: the read half is the platform's, bundled straight from the file
// into its own sweeper module (`tools/platform-entry-emit.mts`). Exported from here, a vertical
// that only READ the slot would carry the registry key the control plane takes as proof of a
// registration, and be supplied a sweeper with no host to run (#1646).
export {
  SCOPE_SWEEP_HOST_KEY,
  PLATFORM_SWEEPER_VAR,
  registerScopeSweepHost,
  platformSweeperOf,
  type ScopeSweepHostFactory,
} from './scope-sweep-host.js';
export {
  classifyError,
  isPlatformFault,
  messageOf,
  problemFor,
  problemOf,
  problemResponse,
  refuse,
  refuseStatus,
} from './errors.js';
export type { ClassifiedProblem, ErrorClassification } from './errors.js';

/**
 * #3232: the `sample` query of `/internal/export-page`, a JSON plan (`{ rows }`, or `{ rows, floors }`
 * once the first page planned it). Absent is a whole copy; anything that is not a plan is a 400.
 */
function sampleQuery(raw: string | undefined): ScopeDumpSample | undefined {
  if (raw === undefined || raw === '') return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HTTPException(400, { message: 'sample: not a JSON sample plan' });
  }
  const plan = scopeDumpSample.safeParse(parsed);
  if (!plan.success) throw new HTTPException(400, { message: `sample: ${plan.error.issues[0]?.message ?? 'not a sample plan'}` });
  return plan.data;
}
