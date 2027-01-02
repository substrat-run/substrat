import {
  ISSUER_DELIVERY_MODE_PATH,
  issuerDeliveryModeState,
  type IssuerDeliveryModeState,
  ISSUER_MAIL_BROKER_AFTER_HEADER,
  ISSUER_MAIL_BROKER_START,
  BROKER_DEAD_LETTERS_PATH,
  BROKER_QUEUE_PATH,
  BROKER_RECEIVER_RESUME_PATH,
  BROKER_SEND_NOW_PATH,
  brokerQueueMoveAnswer,
  type BrokerQueueMoveAnswer,
  type BrokerQueueQuery,
  type BrokerResumeTarget,
  type BrokerSendNowTarget,
  BROKER_DEAD_LETTER_DISCARD_PATH,
  BROKER_DEAD_LETTER_RESEND_PATH,
  brokerDeadLetterActionAnswer,
  type BrokerDeadLetterActionAnswer,
  type BrokerDeadLetterTarget,
  type BrokerDeadLettersQuery,
  personErasure,
  type PersonErasure,
  type PersonErasureRequest,
  personLogins,
  type PersonLoginsRequest,
  platformRequestId,
  SOURCE_READ_REDEEM_PATH,
  SOURCE_READ_SETTLE_PATH,
  SOURCE_UPLOAD_REDEEM_PATH,
  SOURCE_UPLOAD_SETTLE_PATH,
  sourceUploadRedeemed,
  type SourceUploadRedeemBody,
  type SourceUploadRedeemed,
  type SourceUploadSettleBody,
  sourceReadRedeemed,
  type SourceReadRedeemBody,
  type SourceReadRedeemed,
  type SourceReadSettleBody,
  type PluginInstalled,
} from '@substrat-run/contracts';
import { SCOPE_QUERY_ROW_MAX, dumpObjectsOf, namesSpineTable, type DumpObjectRow } from '@substrat-run/contracts';
import { PEER_CALL_PLACED_HEADER, PEER_CALL_PLACED_QUEUE, PEER_CALL_QUEUED, PEER_CALL_QUEUED_HEADER, QUEUED_PEER_CALL_TARGET, processRunStatus, queuedPeerAnswer, type ProcessRunStatus, contractBindingsApplied, PERSONAS_PATH, SERVICE_ACCOUNTS_PATH, SERVICE_ACCOUNTS_CARRY_PATH, serviceAccountsAnswer, carriedServiceAccounts, type ServiceAccounts, type ServiceAccountsBody, type CarryServiceAccountsBody, type CarriedServiceAccounts, provisionAnswerShortfall, SEED_WORLD_PATH, seededPersonas, subjectReadPage, z, facetMoveRequested, facetMoveState, facetMoveWithdrawn, facetRolledBack, type FacetMoveRequested, type FacetMoveStateWire, type FacetMoveWithdrawn, type FacetRollbackRequested, type FacetRollbackWithdrawn, facetRollbackRequested, facetRollbackWithdrawn, type FacetRolledBack, type PersonasBody, type SeedWorldBody, type SeededPersona, type SubjectReadPage, type SubjectReadRequest, switchHolds, type SwitchHolds } from '@substrat-run/contracts';
import type {
  EntityGrantShape,
  AttachmentRecord,
  ScopeLineage,
  ConnectionId,
  DrainedEvent,
  EntityRef,
  EntitlementGrant,
  ModuleId,
  PermissionKey,
  PlatformActorId,
  PlatformRequestEntry,
  PlatformRequestPage,
  PlatformRequestFilter,
  PlatformRequestId,
  PlatformRequestStatus,
  PlatformRequestFailure,
  PlatformOutcomeEvent,
  MintedPreviewClient,
  PreviewClientCheck,
  PreviewClientClaim,
  PreviewClientMint,
  PreviewClientRetire,
  ManagedClientEnsure,
  ManagedClientPause,
  ManagedClientRemove,
  RemovedStudioClient,
  StudioClientEnsure,
  StudioClientRemove,
  EnsuredManagedClient,
  PausedManagedClient,
  RemovedManagedClient,
  PrincipalId,
  RetiredPreviewClients,
  PeerGrantsEntry,
  PeerSwitchOutcome,
  SystemSwitchOutcome,
  SystemScheduleEntry,
  ConnectionGrantRecord,
  ProjectedConnectionGrant,
  ProjectedConnectionKey,
  ProjectedIdentityLink,
  OwnerSeat,
  OwnerClaimLink,
  OwnerTransferResult,
  QueryScopeInput,
  ReadScopeTableInput,
  EntityHistoryInput,
  EventFacetInput,
  EventCauseInput,
  EventEffectsInput,
  EffectsTree,
  InvocationEventsInput,
  InvocationEvents,
  DeadLettersInput,
  DeadLetter,
  LifecycleFlowInput,
  LifecycleFlowResult,
  OperationSeriesInput,
  OperationSeriesResult,
  CauseChain,
  EventFacetResult,
  HistoryEntry,
  Page,
  ScopeDumpTable,
  Scope,
  ScopeId,
  ScopeQueryResult,
  DenialFilter,
  DenialSummary,
  PermissionDenial,
  ScopeTable,
  ScopeTablePage,
  ScopeDumpChange,
  ScopeDumpChanges,
  ScopeDumpPage,
  ScopeDumpPageTable,
  TenantId,
  TenantStoreHandle,
  Visibility,
} from '@substrat-run/contracts';
import {
  CAPTURE_REFUSALS,
  PREVIEW_CLIENT_PATH,
  MANAGED_CLIENT_PATH,
  ensuredManagedClient,
  pausedManagedClient,
  removedManagedClient,
  STUDIO_CLIENT_PATH,
  removedStudioClient,
  ISSUER_REWIND_PATH,
  issuerPoint,
  issuerRewindEnded,
  issuerRewindSettled,
  issuerRewindStarted,
  issuerRewindState,
  type IssuerPoint,
  type IssuerPointTake,
  type IssuerRewindAddress,
  type IssuerRewindCheck,
  type IssuerRewindEnd,
  type IssuerRewindEnded,
  type IssuerRewindSettle,
  type IssuerRewindSettled,
  type IssuerRewindStart,
  type IssuerRewindStarted,
  type IssuerRewindState,
  MACHINE_CLIENT_PATH,
  ensuredMachineClient,
  pausedMachineClient,
  removedMachineClient,
  type MachineClientEnsure,
  type EnsuredMachineClient,
  type MachineClientPause,
  type PausedMachineClient,
  type MachineClientRemove,
  type RemovedMachineClient,
  attachmentRecord,
  projectedConnectionGrant,
  denialFilterParams,
  capabilityFilterParams,
  capabilityPage,
  capabilityRevokeAnswer,
  capabilityRevokeRequest,
  entityGrantRevokeAnswer,
  roleSeatTakeBack,
  roleSeatTakeBackInput,
  roleSeats,
  type RoleSeatTakeBack,
  type RoleSeats,
  entityGrantRevokeRequest,
  type EntityGrantRevokeRequest,
  type CapabilityFilter,
  type CapabilityPage,
  type CapabilityRecord,
  type CapabilityRevokeRequest,
  mintedPreviewClient,
  ownerSeat,
  ownerClaimLink,
  memberInviteLink,
  memberRemoval,
  scopeMembers,
  type MemberInviteLink,
  type MemberRemoval,
  type ScopeMembers,
  ownerTransferResult,
  previewClientClaim,
  retiredPreviewClients,
  peerGrantsEntry,
  peerSwitchOutcome,
  systemSwitchOutcome,
  lifecycleDelivery,
  type LifecycleDelivery,
  type ScopeLifecycle,
  systemScheduleEntry,
  switchedOffInUnit,
  type SwitchedOffInUnit,
  exportedBatch,
  importResult,
  importCursorMoved,
  type ImportCursorMoveAt,
  type ImportCursorMoved,
  importState,
  type ExportReadInput,
  type ExportedBatch,
  type ImportBatch,
  type ImportResult,
  type ImportState,
  type VerticalCaller,
  substratError,
  CONNECTOR_ATTACHMENT_META_HEADER,
  CONNECTOR_ATTACHMENT_META_MAX_BYTES,
  CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES,
  CONNECTOR_ATTACHMENT_STREAM_MAX_BYTES,
  connectorAttachmentMetaBytes,
  connectorAttachmentMetaRefusal,
  connectorAttachmentBufferedRefusal,
  connectorAttachmentSizeRefusal,
  CONNECTOR_ATTACHMENT_RECORD_HEADER,
  LOAD_STAMP_HEADER,
  PLATFORM_SECRET_HEADER,
  STAFF_READ_ANSWER_MAX_BYTES,
  STAFF_READ_DEADLINE_MS,
  STAFF_READ_PATH,
  STAFF_READ_RESERVED_QUERY,
  staffReadName,
  WRITE_REVISION_HEADER,
  mergeDumpPages,
  scopeDumpChanges,
  moduleObjectsRecord,
  MODULE_OBJECTS_NOT_CARRIED,
  type ModuleObjectsRecord,
  holdsTags,
  jsonTables,
  scopeDumpPage,
  strayCell,
  strayCellMessage,
  tablesFromJson,
  scopeCopyEstimate,
  type ScopeCopyEstimate,
  type ScopeDumpSample,
} from '@substrat-run/contracts';
import type { OutboxAlarmPruned, OutboxPruneAlarmAnswer, OutboxPruneHandOffAnswer, SettledMailAnswer, StoredMailMode } from '@substrat-run/kernel';
import type { AttachmentTextCarryPage, AttachmentTextCarryRow, ContractBindingTo, CopyRestoreFence, DeadlineOptions, FetchLike, IncrementalSha256, KeptCopy, LoadMarker, MoveSealAnswer, MoveSealCall, OpenedAttachment, OpenedAttachmentStream, OrphanSweepReport, RoleState, SubjectRedactionCounts, UndrainedEvents, UndrainedRead } from '@substrat-run/kernel';
import { settledMailAnswer, outboxAlarmPruned, outboxPruneAlarmAnswer, outboxPruneHandOffAnswer, OWED_ERASURE_STAGE_MAX, STREAM_IDLE_TIMEOUT_MS, STREAM_MAX_DURATION_MS, attachmentSha256, deadlineFetch, isSizedByteStream, knownLengthInit, runtimeSha256, scopeNotHeldRefusal, seatedContractsOf, ulid, unknownScopeRefusal, undrainedEventsOf, verifiedStream, type ByteBody, type SizedByteStream } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';

/** A deployment's record of a load's schema (`loadSchemaRecord` in the kernel): what a person accepted, and what the scope held that the dump did not. */
const schemaRecordWire = z.object({ reason: z.string().optional(), unknown: z.array(z.string()), skipped: z.array(z.string()), unknownViews: z.array(z.string()).default([]), lacking: z.array(z.string()) });
export type SchemaRecordWire = z.infer<typeof schemaRecordWire>;
const schemaRecordOf = (raw: unknown): { schemaRecord?: SchemaRecordWire } => {
  const parsed = schemaRecordWire.safeParse(raw);
  return parsed.success ? { schemaRecord: parsed.data } : {};
};
import { enforcesOf, removedOf, type ConfigureAnswer } from './configure-answer.js';
import { SIGN_IN_RECORDS_PATH, signInRecordsAnswer, type SignInRecordsAnswer, type SignInRecordsCalls, type SignInRecordsOp } from './sign-in-records.js';

/**
 * A 404 the vertical's router answered because it has no such route: a non-empty body that is
 * not JSON (Hono's miss is plain text). vertical-host's `classifyError` and a vertical's own
 * `mapError` also answer 404, for a scope or row it could not find, and those come as the JSON
 * envelope. A 404 whose body is empty or could not be read proves nothing, so it is not a miss.
 */
export function isRouteMiss(err: ControlPlaneError): boolean {
  if (err.status !== 404 || !err.body?.trim()) return false;
  try {
    JSON.parse(err.body);
    return false;
  } catch {
    return true;
  }
}

/**
 * The 409 a deployment answers a size read for a scope it does not hold (#2541): never provisioned
 * there, reaped, or carried away. Told by its sentence (`scopeNotHeldRefusal`) as well as its status,
 * since a 409 on the same route could be any other conflict. Whether that is benign is
 * `notHeldIsBenign`'s question, asked of the directory.
 */
export function isScopeNotHeld(err: unknown, scopeId: ScopeId): boolean {
  return err instanceof ControlPlaneError && err.status === 409 && err.message.includes(scopeNotHeldRefusal(scopeId));
}

/**
 * The 404 a deployment answers a door for a pair it will not hold (`unknownScopeRefusal`): for a
 * scope the directory names, its store records no tenant, or another one. Told by its sentence, so
 * a route the deployment does not have (also 404) is not read as one.
 */
export function isScopeUnknown(err: unknown, tenantId: TenantId, scopeId: ScopeId): boolean {
  return err instanceof ControlPlaneError && err.status === 404 && err.message.includes(unknownScopeRefusal(tenantId, scopeId));
}

/**
 * Whether a deployment's "not held" answer is expected, judged against the directory's record read
 * NOW (#2541): the scope was reaped (or archived) since it was listed, or the directory has no such
 * scope. Every other status (`provisioning`, `active`, `suspended`, `archiving`) holds a store, so
 * "not held" there is a real fault and the caller keeps it an error. ONE rule for the storage
 * gauge (skip) and the on-demand console page (read 0).
 *
 * `record` is not caught: a directory read that FAILS rejects here, so the failure is reported
 * instead of being taken for a gone scope.
 */
export async function notHeldIsBenign(record: () => Promise<Pick<Scope, 'status'> | undefined>): Promise<boolean> {
  const found = await record();
  return found === undefined || found.status === 'reaped' || found.status === 'archived';
}

/**
 * The record an attachment read's response carries in its header (#711), parsed, not cast: it holds
 * the sha256 the bytes are checked against, and a shape this side invented would witness nothing.
 */
function attachmentRecordOf(res: Response): AttachmentRecord {
  const raw = res.headers.get(CONNECTOR_ATTACHMENT_RECORD_HEADER);
  if (!raw) {
    throw new Error(
      `connector-attachment-open: the app answered ${res.status} with no ` +
        `${CONNECTOR_ATTACHMENT_RECORD_HEADER} header — the bytes cannot be trusted without ` +
        `the record that witnesses them (#711)`,
    );
  }
  return attachmentRecord.parse(JSON.parse(raw));
}

/** The most of a refusal's own sentence an error carries: what a failure row keeps. The body rides beside it whole. */
const REFUSAL_TEXT_MAX = 2000;

/** How a refusal of an attachment read ends: what the caller holds of the file when it is thrown (#2514). */
const NOTHING_READ = 'Nothing was read.';
/**
 * A streamed read's refusal can land after most of the file has been handed on: every chunk but the
 * held-back last one. So it says what those bytes are, and what to do with them, never "nothing".
 */
export const STREAMED_ATTACHMENT_UNVERIFIED =
  'The bytes delivered before this error are a prefix of an unverified file: discard them, and undo anything written from them.';

/** An attachment read whose bytes are not the ones its record names (#2514): the deployment's fault. */
function attachmentIntegrity(record: AttachmentRecord, why: string, cause?: unknown, tail = NOTHING_READ): ControlPlaneError {
  return new ControlPlaneError(
    502,
    `connector-attachment-open: attachment ${record.id} failed its integrity check: ${why} (#2514). ${tail}`,
    undefined,
    { code: 'internal', ...(cause !== undefined ? { cause } : {}) },
  );
}

/**
 * A streamed upload the deployment stored under a sha256 other than the bytes sent hash to (RFC
 * wire-signing §3.6, Q5): the stream's envelope binds its size and metadata but not its bytes, so this
 * is the check that does. `discarded` says whether the attachment was taken back out; when it was not
 * (a deployment built before the discard route, or a discard that failed), it is still stored and a
 * person removes it. The caller files it as an operational failure as well as failing the delivery.
 */
export class StreamedUploadMismatch extends ControlPlaneError {
  constructor(
    readonly attachmentId: string,
    readonly discarded: boolean,
    message: string,
    cause?: unknown,
  ) {
    super(502, message, undefined, { code: 'internal', ...(cause !== undefined ? { cause } : {}) });
    this.name = 'StreamedUploadMismatch';
  }
}

/**
 * The source of a streamed upload, read only as the request reads it and fed to `digest` on the way, so
 * the bytes sent are hashed without being held or read ahead (RFC wire-signing §3.6, Q5).
 */
function hashedAsSent(source: SizedByteStream['stream'], digest: IncrementalSha256): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        if (!value) return;
        await digest.update(value);
        controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
}

/** A `deadlineFetch` bound ran out (#2514): the deployment was slow, which is retryable, never an integrity fault. */
const isTimeout = (err: unknown): boolean => (err as { name?: unknown } | null)?.name === 'TimeoutError';

/** The deployment too slow to answer an attachment read (#2514): a 504, `unavailable`, retryable. */
function attachmentTimeout(what: string, err: unknown, tail: string): ControlPlaneError {
  const message = err instanceof Error ? err.message : String(err);
  return new ControlPlaneError(
    504,
    `connector-attachment-open: ${what} timed out: ${message} (#2514). ${tail}`,
    undefined,
    { code: 'unavailable', cause: err },
  );
}

/**
 * What a streamed attachment read's error becomes (#2514). A bound running out is a 504; anything
 * else, a body that broke off or bytes that did not match, is the integrity refusal the buffered read
 * gives. Both end in {@link STREAMED_ATTACHMENT_UNVERIFIED}: by the time they land, the caller may hold
 * all but the last chunk.
 */
function streamRefusal(record: AttachmentRecord, err: unknown): ControlPlaneError {
  if (err instanceof ControlPlaneError) return err;
  if (isTimeout(err)) return attachmentTimeout(`reading attachment ${record.id}`, err, STREAMED_ATTACHMENT_UNVERIFIED);
  return attachmentIntegrity(record, err instanceof Error ? err.message : String(err), err, STREAMED_ATTACHMENT_UNVERIFIED);
}

/** The longest any one bound of a streamed attachment read may be set to (#2514): an hour. */
const ATTACHMENT_STREAM_BOUND_MAX_MS = 60 * 60_000;

/**
 * `VerticalClientOptions.attachmentStream`'s bounds, with the defaults filled in and each held to a
 * whole number of milliseconds in (0, an hour] (#2514). Zero, a negative, NaN or Infinity would end
 * every read at once or never, so it is refused in words instead.
 */
function attachmentStreamBounds(
  given: VerticalClientOptions['attachmentStream'],
): { timeoutMs: number; idleMs: number; maxStreamMs: number; timers?: DeadlineOptions['timers'] } {
  const bounds = {
    timeoutMs: given?.timeoutMs ?? STREAM_IDLE_TIMEOUT_MS,
    idleMs: given?.idleMs ?? STREAM_IDLE_TIMEOUT_MS,
    maxStreamMs: given?.maxStreamMs ?? STREAM_MAX_DURATION_MS,
  };
  for (const [name, ms] of Object.entries(bounds)) {
    if (!Number.isSafeInteger(ms) || ms <= 0 || ms > ATTACHMENT_STREAM_BOUND_MAX_MS) {
      throw new ControlPlaneError(
        500,
        `VerticalClientOptions.attachmentStream.${name} must be a whole number of milliseconds from 1 to ` +
          `${ATTACHMENT_STREAM_BOUND_MAX_MS}, not ${ms}`,
      );
    }
  }
  return { ...bounds, ...(given?.timers ? { timers: given.timers } : {}) };
}

/**
 * `source`, passed through chunk by chunk with its errors made `classify(err)`. Pull-driven with no
 * queue of its own, as every relay on this path is, so it holds at most the chunk in flight.
 */
function classifiedStream(source: ReadableStream<Uint8Array>, classify: (err: unknown) => Error): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (err) {
          controller.error(classify(err));
        }
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
}

/** The orphan-attachment report as it crosses the wire (#2314): `OrphanSweepReport`, checked. */
const orphanSweepReportWire = z.object({
  listed: z.number().int().nonnegative(),
  candidates: z.number().int().nonnegative(),
  orphans: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
  keys: z.array(z.string()),
  fencedUntil: z.string().optional(),
  dryRun: z.boolean(),
  bucket: z.literal('none').optional(),
  consumeFailed: z.literal(true).optional(),
});

/** #2446: a scope's role state as it crosses the wire (`RoleState`), checked. */
const roleShapeWire = z.object({ key: z.string().min(1), permissions: z.array(z.string()), holder: z.enum(['person', 'system']).optional() });
const roleStateWire = z.object({
  roles: z.array(roleShapeWire),
  seated: z.array(z.string()),
  /** #2531: the tombstones of the roles a projection dropped. Absent from a deployment that predates them. */
  dropped: z.array(roleShapeWire).optional(),
});

/** `routeAnswer`'s word for a deployment that predates the route it was asked (#1722, #2010). */
const PREDATES = Symbol('predates');

/**
 * What `routeAnswer` needs from a verb: whether the far end's own 501 is its fallback for a
 * route it does not have, and the sentence a lost answer ends with — what it leaves unknown.
 */
type RouteRule = { legacy501: boolean; lost: string };

/** What a scaffolded worker's catch-all answers, 200, for a path it does not route (the template's `app.all('*')`). */
// outward-words-allow: the value a scaffolded worker sends, matched as it is sent
const scaffoldPointer = z.object({ service: z.literal('substrat vertical') });

/** #1722's kept-copy and fenced-wipe verbs: a host without the method answers a 501. */
const FENCED: RouteRule = { legacy501: true, lost: 'it may or may not have acted' };

/**
 * What a 200 whose body is not JSON says, when it is an HTML page (#2010, Codex #2014 r1). An old
 * deployment's SPA fallback answers its own app's `index.html` for a path it does not route, and a
 * proxy or error page in between answers HTML too. Nothing the platform controls marks the first
 * (the page is the vertical's, served by the asset layer before any platform code runs, and the
 * deployments in question predate any marker that could be added now), so the two cannot be told
 * apart, and an HTML page is never read as "predates the route".
 */
function htmlNote(res: Response): string {
  return (res.headers.get('content-type') ?? '').toLowerCase().includes('text/html')
    ? " (an HTML page: an old deployment's app shell cannot be told from an error page in between)"
    : '';
}

/**
 * The query string for both internal denial reads. The filter's own fields come from
 * the ONE encoder in contracts (#971) — this branch answers the same two routes as
 * `ControlPlaneClient`, for a HOSTED scope, so a filter field it dropped would be a
 * silently wider read on exactly the scopes that are not co-located. `scopeId` is the
 * one thing added here: the internal route is not scope-addressed in its path.
 */
function denialParams(scopeId: ScopeId, filter?: DenialFilter): URLSearchParams {
  const q = denialFilterParams(filter);
  q.set('scopeId', scopeId);
  return q;
}

/**
 * The platform's client for calling a VERTICAL (K-31).
 *
 * The mirror of `ControlPlaneClient`, pointing the other way, and the direction
 * matters: that one is a vertical talking up to the platform, this is the platform
 * telling a vertical to do something. K-31 makes this the authoritative direction,
 * because only the vertical can create a usable scope DO — the DO class bundles the
 * modules and lives in the vertical's own deployment.
 *
 * Deliberately tiny. The platform asks a vertical to do three kinds of thing: create an
 * instance (K-31); — read-only — introspect a scope's own database (§5.4), because the
 * scope's data DO lives in the vertical's deployment, not the platform's; and manage
 * scope-STORAGE lifecycle — snapshot a scope into a sibling, wipe a reaped fork
 * (preview-and-snapshots.md §9, the ratified trust line: infrastructure verbs over the
 * DO's storage, extending the authority provisionInstance already asserts). Every other
 * verb — anything that reads or writes DOMAIN data — would be authority the platform
 * holds over someone else's code. Note the lifecycle verbs move no data across the
 * boundary: a snapshot copies between two DOs inside the vertical's own deployment and
 * returns only a table count.
 */

/**
 * How long an AUDITED vertical call may run (#2064): the owner hand-over and the member changes,
 * and (#2089) the kill switches' delegated calls — a switch makes at most three (the fence
 * preflight, the move and one retry), and a member, seat or owner removal at most `REMOVAL_SENDS_MAX`
 * and one read, well inside the settle's hour. An `intent` row is written
 * before the call and its outcome after. The scheduled settle calls an intent with no outcome
 * `unknown` once its grace window has passed.
 * This bound is what keeps a live call from being settled: `settleUnrecordedOutcomes` refuses a
 * grace window that does not exceed it. A call past it is answered 504 and audited `failed`,
 * which means what `failed` always means: it may have stopped part-way.
 */
export const AUDITED_CALL_DEADLINE_MS = 60_000;

/**
 * How long a rollback of a scope out of its facet may run (#3466, scope-facets.md §6). Its copy runs
 * inline in the request and is as large as the scope's move in was, which a wake may have run for
 * minutes, so `AUDITED_CALL_DEADLINE_MS` would cut every large rollback off part-way and leave the
 * transition claimed until its lease lapsed. Sized to that lease (adapter-cloudflare's
 * `SCOPE_TRANSITION_LEASE_MS`, 15 minutes), past which the scope's claim is no longer this call's.
 */
export const FACET_ROLLBACK_DEADLINE_MS = 15 * 60_000;

/**
 * How long one call of a paged copy may run (#2450): a page read, a page staged, a stage dropped.
 * A page is at most `SCOPE_DUMP_PAGE_MAX_BYTES`, seconds of work, so a call past this has stalled.
 * Answered 504, it ends the job step it held up as a transient fault: a cancel or forget, which
 * waits for the step in flight, then waits this long at most past the step's own budget.
 */
export const PAGE_CALL_DEADLINE_MS = 60_000;

/** #5260: what `/internal/attachment-text` answers: a page of the source's text rows. */
const attachmentTextPage = z.object({
  rows: z.array(z.object({
    attachmentId: z.string().min(1),
    status: z.enum(['pending', 'indexed', 'empty', 'unsupported', 'failed']),
    extractor: z.string().nullable(),
    body: z.string().nullable(),
    bodyBytes: z.number().int().nonnegative().nullable(),
    truncated: z.boolean(),
    detail: z.string().nullable(),
    updatedAt: z.string().min(1),
    sha256: z.string().nullable().optional(),
  })),
  next: z.string().nullable(),
});
const loadMarkerWire = z.object({ loadStamp: z.string().nullable(), revision: z.string().nullable() });
/** #5260: what the take answers: the page taken and the store's marker after it, or a refusal. */
const attachmentTextTaken = z.union([
  z.object({ refused: z.literal('changed') }),
  z.object({ taken: z.number().int().nonnegative(), queued: z.number().int().nonnegative().optional(), marker: loadMarkerWire }),
]);

/** How long a store is given to answer a call that ends its hold (`moveSeal`). */
const MOVE_SEAL_CALL_DEADLINE_MS = 5_000;

/**
 * Run the WHOLE exchange `run` under one deadline (#2064): the request, its status, and the
 * body, whether that body is the answer or a refusal. A vertical that answers its headers in
 * time and then stalls the body is held to the same bound as one that never answers. On expiry,
 * the signal handed to `run` is aborted. A `fetch` given that signal aborts the request AND its
 * response body stream, so the call stops rather than idling on. The caller is answered `504`
 * whether or not `run` ever settles.
 */
async function withDeadline<T>(verb: string, ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ControlPlaneError(504, `the app did not answer ${verb} within ${ms / 1000} s; it may have stopped part-way`));
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** {@link withDeadline} where the caller has one. */
const withinDeadline = <T>(verb: string, ms: number | undefined, run: (signal?: AbortSignal) => Promise<T>): Promise<T> =>
  ms === undefined ? run() : withDeadline(verb, ms, run);

/** #4737: a response body read as text, refused (502) the moment it passes `maxBytes`. */
async function boundedText(res: Response, maxBytes: number, verb: string): Promise<string> {
  const tooLarge = () => new ControlPlaneError(502, `the app's answer to ${verb} is larger than ${maxBytes} bytes, so it was withheld`);
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

export interface VerticalClientOptions {
  /**
   * How to reach the vertical. A Worker service binding's `fetch` when deployed —
   * the vertical has no public route (K-26/K-27), so this is the only ingress — or
   * plain `fetch` against a URL locally.
   */
  fetch: typeof fetch;
  /** Base URL. With a service binding the host is ignored, but `Request` needs one. */
  baseUrl?: string;
  /** Shared secret the vertical verifies with `assertPlatformCall`. */
  platformSecret: string;
  /**
   * #5537: the dispatch namespace's name for the script this client calls, where the host knows it. A reap that
   * resolved its deployment by the scope's app records storage it could not wipe under it.
   */
  scriptRef?: string;
  /**
   * A streamed attachment read's bounds and digest (`connectorOpenAttachmentStream`, #2514). The
   * bounds are `deadlineFetch`'s: `timeoutMs` up to the response headers (default
   * `STREAM_IDLE_TIMEOUT_MS`), then the body's idle window and absolute cap. `sha256` is the running
   * digest the bytes are checked with; the runtime's own (workerd's `crypto.DigestStream`) by default,
   * and needed only where the runtime has none (Node).
   */
  attachmentStream?: DeadlineOptions & { timeoutMs?: number; sha256?: () => IncrementalSha256 };
  /**
   * Where the client's own wire line goes: a streamed upload whose stored bytes do not hash to the
   * bytes sent writes one `wire-sign` line, `outcome: 'mismatch'` (RFC wire-signing §3.6, Q5).
   * `console.log` unless a test injects one.
   */
  log?: (line: string) => void;
}

/** Only on a platform-authenticated call made for the installer. Never an editable setting. */
export interface InstallerSetup {
  /** Original creator when the dashboard confirmed ownership after their departure. */
  predecessor?: PrincipalId;
  scopeId: ScopeId;
  principal: PrincipalId;
  expiresAt: number;
}

/** D-84: one plugin of one home scope, as the app that holds it is asked about it. */
export interface PluginAt {
  tenantId: TenantId;
  home: ScopeId;
  plugin: string;
  scopeId: ScopeId;
}
/** What the plugin's own object says of its scope: `plugin` null where it was never made, `carried` whether the app's script has its code. */
const pluginHeld = z.object({ plugin: z.string().nullable(), carried: z.string().nullable(), deleted: z.boolean() });
export type PluginHeld = z.infer<typeof pluginHeld>;
/** A plugin's store as its removal left it: a load that names it is refused once the store was loaded or written since. */
const pluginMarker = z.object({ loadStamp: z.string().nullable(), revision: z.string().nullable() });
export type PluginMarker = z.infer<typeof pluginMarker>;

export interface ProvisionInstanceInput {
  installerSetup?: InstallerSetup;
  tenantId: TenantId;
  scopeId: ScopeId;
  /** The first admin — whoever asked for the instance. */
  owner: PrincipalId;
  /**
   * The running scope a sibling was asked for from (#2773). `owner` is that scope's principal, so
   * the vertical binds the seat to the login the parent already binds to it, rather than opening
   * a first-sign-in window any login could take. Absent on a first install. A vertical that
   * predates the field ignores it (its body parse strips unknown keys).
   */
  parentScopeId?: ScopeId;
  /**
   * #2993 part 3: the scope's declared type, as the directory records it. Sent only for a scope
   * that is not `home`, so a first install and every untyped scope send exactly what they did. A
   * vertical must answer it back (`scopeType` in its ack): one that predates the field strips it and
   * would provision `home`, so its ack without the echo is refused rather than taken as done.
   */
  scopeType?: string;
  /**
   * #2995 (K-64): the scope this one is a CHILD of, sent by `provision-child` alone (a sibling's
   * `parentScopeId` names the scope that asked, never a link). The vertical fixes it in the scope's
   * own storage, where its doors read it, and must answer it back (`childOf` in its ack): one that
   * predates the field strips it and would hold no link, so its ack without the echo is refused.
   */
  childOf?: ScopeId;
  /**
   * The address a manager provisioned this tenant for (#3202, `provision-tenant`'s
   * `instance.ownerEmail`): the vertical reserves the owner seat for a sign-in whose issuer
   * verified it, with no first-sign-in window. A vertical that honours it answers
   * `ownerAddressReserved: true`; one that predates the field strips it and opens the window, so a
   * caller that sends it must refuse an answer without that word (`provisionTenantHandler` does).
   */
  ownerEmail?: string;
  slug: string;
  name: string;
  /**
   * Per-instance config delivered WITH provisioning, so a new app arrives configured
   * atomically — no window where the instance is live but unconfigured (an issuer with
   * no admin, an app with no auth). Same entries `configureInstance` upserts later; a
   * vertical that predates the field ignores it (its body parse strips unknown keys).
   */
  config?: Record<string, string>;
  /**
   * The tenant's entitlements, delivered WITH provisioning (#310) so a CP-less vertical
   * PROJECTS them into the new scope and reads/enforces `plan`/`quota`/`expiry` at request
   * time (#304) — it may not read the shared control plane (the `CONTROL_PLANE` binding is
   * forbidden, #302). The platform is authoritative: it gathers these itself rather than
   * trusting a caller. A vertical that predates the field ignores it (its body parse strips
   * unknown keys); until it lands, the scope trusts upstream and only expiry (carried on the
   * row) enforces locally.
   */
  entitlements?: EntitlementGrant[];
  /**
   * The tenant's identity links, delivered WITH provisioning (#406) on the same trust line
   * as entitlements: the platform gathers them itself (`admin.listIdentityLinks`, never the
   * caller's body) and the CP-less vertical PROJECTS them, so its auth adapter resolves
   * `(provider, externalId) → principal` from local storage instead of a map compiled into
   * the bundle — which made offboarding a deploy and let a version rollback resurrect a
   * removed login. A vertical that predates the field ignores it (its body parse strips
   * unknown keys).
   */
  identityLinks?: ProjectedIdentityLink[];
  /**
   * The tenant's connection grants for THIS scope (#592), on the same trust line as
   * entitlements and identity links: the platform gathers them itself from the directory
   * (`admin.listConnectionGrants`, never the caller's body), materializes tenant-wide rows
   * per scope, and the CP-less vertical projects them as the `connection:<id>` tuples its
   * connector return path (`connectorInvokeLocal`) is permission-checked against. Without
   * this, a grant is a one-shot hand-write per scope: every install provisioned after
   * `grantToConnection` silently ships without the return path. A vertical that predates
   * the field ignores it (its body parse strips unknown keys).
   */
  connectionGrants?: ProjectedConnectionGrant[];
  /** #4857: narrowed to one entity each — a deployment built before it ignores them. */
  connectionEntityGrants?: ProjectedConnectionGrant[];
  /**
   * Live connections' PUBLIC sealing keys for this scope's vertical (#687), on the same
   * trust line as everything above it: the platform gathers them itself
   * (`admin.connectionSealingKeys`, never the caller's body) and the CP-less vertical
   * projects them, so module code can seal a value TO a connector — the only channel a
   * scope has for handing a connector something the spine must not hold in the clear.
   *
   * **Public halves only, structurally.** The private half stays sealed in the directory;
   * projecting a secret key into a scope is the failure kernel-design §13.1 names, and it
   * is what makes this carrier possible rather than what would break it — a public key
   * lets the scope WRITE to a connector, never read.
   *
   * Delivery ORDER is load-bearing (signature-contact-carrier.md §7 point 2): the key must
   * reach the scope before the engine tries to seal to it. A vertical that predates the
   * field ignores it (its body parse strips unknown keys), and until it lands
   * `sealToConnection` refuses loudly rather than emitting a request that reaches nobody.
   */
  connectionKeys?: ProjectedConnectionKey[];
  /**
   * Per-tenant relational stores the platform MINTED for this tenant (#301), handed over
   * WITH provisioning so the vertical opens each (`host.openTenantStore(handle)`) and runs
   * its OWN store migrations against it before the callback returns — the same fail-closed,
   * idempotent, retryable K-31 ready-gate that guards scope migrations now also guards the
   * store, so there is no ready-but-empty-DB race. `ref` is opaque; the vertical never
   * parses it. A vertical that predates the field ignores it (its body parse strips unknown
   * keys). One handle per declared `tenantStoreNeed.binding`.
   */
  tenantStores?: TenantStoreHandle[];
  /**
   * The modules the platform's record holds switched OFF on this scope (#1742), gathered by
   * `reconcileThenReassert` from the directory, never the caller's body. The deployment
   * switches them off again in the provision's own unit, after the seat, on THIS scope only.
   * A vertical that predates the field ignores it, and the re-assert after the call covers it.
   */
  switchedOff?: ModuleId[];
  /** Of `switchedOff`, the modules held on this scope only by a tenant-level grant (#1823). */
  tenantHeld?: ModuleId[];
  /** #2029: the peers the record holds OFF here, switched off in the same unit; a vertical that
   *  predates the field ignores it. And of those, the ones held only by a tenant grant (#2030). */
  switchedOffPeers?: string[];
  tenantHeldPeers?: string[];
  /** #2045: each recorded-off subject's fence, by tuple subject. A vertical that predates it ignores it. */
  switchFences?: Record<string, string>;
  /**
   * App contracts step 5b: the directory's live contract bindings to this scope, an empty list
   * included, gathered by the platform (`switchCarryFor`), never the caller's body. The deployment
   * converges the scope's bound markers on it and seats each bound contract's offered keys. A
   * deployment that predates the field strips it and answers no `contractBindings`.
   */
  contractBindings?: ContractBindingTo[];
}

export interface ConfigureInstanceInput {
  installerSetup?: InstallerSetup;
  /** The scope's tenant — CP-less verticals shard identity/config storage per tenant
   *  (e.g. Meridian's IdentityDO is addressed by tenant id), so the address rides along. */
  tenantId: TenantId;
  scopeId: ScopeId;
  /** Upserts, key by key — never a full replace, so partial writes compose. */
  entries: Array<{ key: string; value: string }>;
  /**
   * Settings to remove, so the instance reads each as unset. An instance that predates removals
   * ignores the field, so only the keys its answer names `removed` were removed.
   */
  remove?: string[];
}

export interface ReadPreviewConfigInput {
  tenantId: TenantId;
  scopeId: ScopeId;
  keys: string[];
}

export interface ProvisionedInstance {
  tenantId: TenantId;
  scopeId: ScopeId;
  owner: PrincipalId;
  /**
   * NON-SECRET first-run facts the vertical reported alongside the ack (#426): a minted
   * client id, migrations applied, endpoint paths — anything the installer needs to SEE
   * once the instance exists. Collected from the provision response's extra top-level
   * primitive fields (and an explicit `result` object, which wins on a shared key), so a
   * vertical opts in by simply returning more than the ack. Persisted by installers and
   * shown to the operator — which is why secrets don't belong here: credentials flow IN
   * via `config` (the installer chose them), never back OUT in a response that outlives
   * one HTTP exchange. Keys that look like secrets are dropped as a backstop.
   */
  result?: Record<string, string>;
  /** What the deployment switched off inside the provision's unit (#1742), when asked to. */
  switchedOff?: SwitchedOffInUnit[];
  /**
   * The deployment's word that the owner seat is reserved for the input's `ownerEmail` (#3202).
   * Absent from a deployment that dropped the address, which then opened a first-sign-in window.
   */
  ownerAddressReserved?: true;
  /** App contracts step 5b: with `contractBindings`, the bound markers the deployment wrote new and
   *  tombstoned. Absent from a deployment that predates the field: its markers did not move. */
  contractBindings?: { bound: number; unbound: number };
  /** The contract bindings this call delivered (`seatedContractsOf`), for the receipt. Absent when none. */
  seatedContracts?: string[];
}

/** The ack fields every provision response carries — everything else is `result` material. */
const PROVISION_ACK_FIELDS = new Set(['tenantId', 'scopeId', 'owner', 'result', 'switchedOff', 'ownerAddressReserved', 'contractBindings']);

/**
 * A deployment's report of what it switched off in the unit (#1742). Read only to audit
 * what the platform's own re-assert will then find already done, so a report that does not
 * parse is dropped rather than failing a provision that succeeded. The re-assert still runs.
 */
function switchedOffFrom(raw: unknown): { switchedOff?: SwitchedOffInUnit[] } {
  if (raw === undefined) return {};
  const parsed = switchedOffInUnit.array().safeParse(raw);
  return parsed.success ? { switchedOff: parsed.data } : {};
}

/** App contracts step 5b: what the deployment did with the delivered contract bindings, when it said. */
function contractBindingsFrom(raw: unknown): { contractBindings?: { bound: number; unbound: number } } {
  if (raw === undefined) return {};
  const parsed = contractBindingsApplied.safeParse(raw);
  return parsed.success ? { contractBindings: parsed.data } : {};
}

/** The contract bindings a provision or reconcile carried, as its receipt records them. */
function deliveredContracts(sent: readonly ContractBindingTo[] | undefined): { seatedContracts?: string[] } {
  return sent?.length ? { seatedContracts: seatedContractsOf(sent) } : {};
}

/** #2185: the reconcile's count of retirements left open, kept only when it is one (a whole number, 0 or more). */
function retirementsLeftOpenFrom(raw: unknown): { retirementsLeftOpen?: number } {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? { retirementsLeftOpen: raw } : {};
}

/** #2184: the types the scope has ever bound, kept only when every entry is a non-empty string. */
function boundShapeTypesFrom(raw: unknown): { boundShapeTypes?: string[] } {
  return Array.isArray(raw) && raw.every((t) => typeof t === 'string' && t.length > 0) ? { boundShapeTypes: raw as string[] } : {};
}

/** The backstop: a vertical that still returns credential-shaped keys has them dropped, not persisted. */
const SECRETLIKE_KEY = /password|secret|token|private/i;

/**
 * The non-secret result map from a vertical's provision response: explicit `result`
 * entries plus extra top-level primitives, secret-looking keys excluded, values
 * stringified. Undefined when the vertical returned only the bare ack.
 */
function provisionResultFrom(body: Record<string, unknown>): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  const collect = (entries: Record<string, unknown>, skipAck: boolean): void => {
    for (const [key, value] of Object.entries(entries)) {
      if (skipAck && PROVISION_ACK_FIELDS.has(key)) continue;
      if (SECRETLIKE_KEY.test(key)) continue;
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        out[key] = String(value);
      }
    }
  };
  collect(body, true);
  const explicit = body['result'];
  if (explicit && typeof explicit === 'object' && !Array.isArray(explicit)) {
    collect(explicit as Record<string, unknown>, false);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export interface ReconcileInstanceInput {
  /** The scope's tenant — a CP-less vertical shards its identity/owner store per tenant
   *  (Meridian's IdentityDO is addressed by tenant id), and re-sourcing the owner needs it. */
  tenantId: TenantId;
  scopeId: ScopeId;
  /** The tenant's entitlements, gathered by the platform and re-projected on reconcile, exactly
   *  as at provision (#310). Deliberately NO owner: the platform never persisted one — the
   *  vertical re-sources it from its own durable owner-of-record. */
  entitlements?: EntitlementGrant[];
  /** The tenant's identity links, gathered by the platform and re-projected on reconcile,
   *  exactly as at provision (#406) — the repair channel for a dropped delivery, and the
   *  re-delivery a link/unlink AFTER provision rides. */
  identityLinks?: ProjectedIdentityLink[];
  /** The tenant's connection grants for this scope, gathered and re-delivered exactly as at
   *  provision (#592) — the back-fill for a scope provisioned before `grantToConnection`
   *  ran, and the channel a grant AFTER provision rides. A revoked connection's grants are
   *  absent from the gather, so they stop being delivered. */
  connectionGrants?: ProjectedConnectionGrant[];
  /** #4857: narrowed to one entity each — a deployment built before it ignores them. */
  connectionEntityGrants?: ProjectedConnectionGrant[];
  /** Live connections' public sealing keys, gathered and re-delivered exactly as at provision
   *  (#687) — the back-fill for a scope provisioned before the connection existed, and the
   *  channel a connection made AFTER provision rides. A revoked connection's key is absent
   *  from the gather, so the scope stops being able to seal to it. */
  connectionKeys?: ProjectedConnectionKey[];
  /** Per-tenant relational stores, minted (or re-resolved) on the reconcile itself (#825) and
   *  handed over exactly as at provision: a tenant that predates its vertical's `tenantStores`
   *  declaration is given its store HERE, and has therefore never migrated it — so the handle
   *  must ride the reconcile into the same fail-closed K-31 ready-gate. A vertical that
   *  predates the field ignores it (its body parse strips unknown keys). */
  tenantStores?: TenantStoreHandle[];
  /** The recorded-off modules, switched off in the reconcile's own unit (#1742) — as at provision. */
  switchedOff?: ModuleId[];
  /**
   * #2263: accept the OWNERLESS reconcile from a vertical that keeps no owner of record (no
   * `resolveOwner` at all; one that keeps a record and finds none still answers 409) — the
   * tuples its running version declares (schedule grants, peer keys, these connection grants)
   * seated and the recorded-off positions re-applied, and nothing else: no projection of the
   * entitlements, links or keys above, no entity-grant shapes, no owner. Answered `owner: null`
   * with no retirement or bound-shape report. Omit it when the projection is the point (an
   * entitlements delivery): such a vertical then refuses (501) as it always did. A vertical
   * built before the field ignores it and refuses too.
   */
  ownerless?: 'seat';
  /**
   * D-83: the scope is a named environment's (`reconcileEnvironmentScope`). Beside `ownerless`, a
   * vertical that keeps an owner of record and finds none for it seats it ownerless too, and either
   * seat projects `connectionKeys`, answering `sealingKeys`. Never set for an install. A vertical
   * built before the field strips it: 409 with a record kept, no keys without.
   */
  environment?: true;
  /** Of `switchedOff`, the modules held only by a tenant-level grant (#1823) — as at provision. */
  tenantHeld?: ModuleId[];
  /** #2029: the recorded-off peers, and those held only by a tenant grant — as at provision. */
  switchedOffPeers?: string[];
  tenantHeldPeers?: string[];
  /** #2045: each recorded-off subject's fence, by tuple subject. A vertical that predates it ignores it. */
  switchFences?: Record<string, string>;
  /**
   * #2071: the declared entity-grant shapes of the version this reconcile reaches, read from
   * that version's REVIEWED registry — the object the permission digest covers — so what a
   * reconcile tops up is exactly what a promote acknowledged. Absent when the platform cannot
   * name the version, and then nothing is reconciled. A vertical that predates it ignores it.
   */
  entityGrants?: EntityGrantShape[];
  /**
   * App contracts step 5b: the directory's live contract bindings to this scope, an empty list
   * included, gathered by the platform (`switchCarryFor`), never the caller's body. The deployment
   * converges the scope's bound markers on it and seats each bound contract's offered keys. A
   * deployment that predates the field strips it and answers no `contractBindings`.
   */
  contractBindings?: ContractBindingTo[];
}

/**
 * Materialize a tenant's directory-side connection grants for ONE scope (#592) — the
 * gather half every delivery site shares. Keeps only grants whose connection belongs to
 * the scope's vertical (a connection is keyed (tenant, vertical, provider) and must not
 * reach another vertical's scopes), then tenant-wide rows (`scopeId: null`) materialize
 * for any scope while scope-targeted rows survive only for their own — which is what
 * lets a re-provision re-deliver a hand-granted scope AND a fresh install receive the
 * tenant-wide grants it was provisioned after.
 */
export function connectionGrantsForScope(
  grants: ConnectionGrantRecord[],
  vertical: string | null | undefined,
  scopeId: ScopeId,
): ProjectedConnectionGrant[] {
  if (!vertical) return [];
  return grants
    // #4857: a grant narrowed to one entity never rides here — see `connectionEntityGrantsForScope`.
    .filter((g) => !g.entity && g.vertical === vertical && (g.scopeId === null || g.scopeId === scopeId))
    .map((g) => ({
      connectionId: g.connectionId,
      permission: g.permission,
      ...(g.expiresAt ? { expiresAt: g.expiresAt } : {}),
    }));
}

/**
 * #4857: the tenant's connection grants narrowed to one entity of THIS scope, delivered as
 * `connectionEntityGrants`, apart from {@link connectionGrantsForScope}'s. A deployment built before
 * the field ignores it and seats nothing, where it would read an entity in `connectionGrants` as
 * absent and seat the key on the whole scope. Always scope-targeted: an entity grant names a scope.
 */
export function connectionEntityGrantsForScope(
  grants: ConnectionGrantRecord[],
  vertical: string | null | undefined,
  scopeId: ScopeId,
): ProjectedConnectionGrant[] {
  if (!vertical) return [];
  return grants
    .filter((g) => g.entity && g.vertical === vertical && g.scopeId === scopeId)
    .map((g) => ({
      connectionId: g.connectionId,
      permission: g.permission,
      entity: g.entity!,
      ...(g.expiresAt ? { expiresAt: g.expiresAt } : {}),
    }));
}

/** What `/internal/environment-seat` answers a deployment whose packages predate it, or cannot apply the cap. */
export const ENVIRONMENT_SEAT_PREDATES =
  "the app's packages predate an environment's bounded peer seat: update them and push the environment again";

/**
 * D-83: the seat of a named environment's scope — the reconcile's projection with no owner, no entity
 * grants and no identity links, and `peerCap`: the most each declared peer is seated with, the keys
 * the app's install holds for it (kernel `peerSeatCapOf`). A peer the cap leaves out holds nothing.
 */
export type SeatEnvironmentInput = Omit<ReconcileInstanceInput, 'ownerless' | 'environment' | 'entityGrants' | 'identityLinks'> & {
  peerCap: Record<string, string[]>;
};

export interface ReconciledInstance {
  tenantId: TenantId;
  scopeId: ScopeId;
  /** The owner the vertical re-granted, echoed back so the caller can report who was restored.
   *  `null` (#2263) when the vertical keeps no owner of record and the caller sent `ownerless`:
   *  the ownerless reconcile ran, no owner was re-seated, and no lockout was repaired. */
  owner: PrincipalId | null;
  /** What the deployment switched off inside the reconcile's unit (#1742), when asked to. */
  switchedOff?: SwitchedOffInUnit[];
  /**
   * #2185: with `entityGrants`, how many shapes' retirements the reconcile left open; 0 when every
   * one finished. Absent from a deployment whose `adapter-cloudflare` (which counts) or `vertical-host`
   * (which answers) predates the report, and from an answer that
   * does not parse: both count as not finished (`reconcileOutcomeOf`).
   */
  retirementsLeftOpen?: number;
  /**
   * #2184: with `entityGrants`, every entity type the scope has ever bound through a link
   * (`shape-bound`). Absent from a deployment built on packages that predate it, and from an
   * answer that does not parse: both read as unknown (`reconcileOutcomeOf`).
   */
  boundShapeTypes?: string[];
  /**
   * D-83: with `environment` and an ownerless seat, how many of `connectionKeys` the scope now holds.
   * Absent from a full reconcile, which projects them, and from a deployment that predates the field.
   */
  sealingKeys?: number;
  /** App contracts step 5b: with `contractBindings`, the bound markers the deployment wrote new and
   *  tombstoned. Absent from a deployment that predates the field: its markers did not move. */
  contractBindings?: { bound: number; unbound: number };
  /** The contract bindings this call delivered (`seatedContractsOf`), for the receipt. Absent when none. */
  seatedContracts?: string[];
  /** #1722: the scope's store in this deployment is marked a kept copy (`releaseReconciledCopy`). */
  keptCopy?: true;
}

/** What a prune visit answered about the scope's settled mail; nothing from a deployment older than it. */
function settledMailOf(answer: { settledMail?: unknown }): { settledMail?: SettledMailAnswer } {
  const parsed = settledMailAnswer.safeParse(answer.settledMail);
  return parsed.success ? { settledMail: parsed.data } : {};
}

/** What a write into a store is fenced on, of its marker. What else a marker says is not sent: the store holds a signed call to the fields it knows. */
const fenceOf = ({ loadStamp, revision }: LoadMarker) => ({ loadStamp, revision });

export class VerticalClient {
  constructor(private readonly options: VerticalClientOptions) {}

  /** The script this client calls (`VerticalClientOptions.scriptRef`), or undefined where the host did not say. */
  get scriptRef(): string | undefined {
    return this.options.scriptRef;
  }

  /**
   * Ask the vertical to create one instance.
   *
   * Idempotent at the far end, so a retry after a partial failure converges rather
   * than duplicating — which K-31 makes load-bearing, because this is the second
   * phase of a two-phase creation and the reconciliation sweep re-runs exactly it.
   */
  async provisionInstance(input: ProvisionInstanceInput, options: { deadlineMs?: number } = {}): Promise<ProvisionedInstance> {
    const { deadlineMs } = options;
    if (deadlineMs === undefined) return this.provision(input);
    return withDeadline('provisioning', deadlineMs, (signal) => this.provision(input, signal));
  }

  private async provision(input: ProvisionInstanceInput, signal?: AbortSignal): Promise<ProvisionedInstance> {
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const res = await this.reach('provisioning', () =>
      this.options.fetch(`${base}/internal/provision`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [PLATFORM_SECRET_HEADER]: this.options.platformSecret,
        },
        body: JSON.stringify(input),
        ...(signal ? { signal } : {}),
      }),
    );

    // Surfaced rather than swallowed: a 403 here means the secrets do not match,
    // which is a deployment error someone must see, not a transient failure to retry.
    if (!res.ok) throw await this.refusal('provisioning', res);
    // The SUCCESS body matters too (#426): a vertical may report first-run facts with
    // its ack. Carry them as `result` so callers can persist them — before this, the
    // body's only reader was `await res.json()` and everything beyond the ack died
    // with the response.
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    // #2993 part 3, #2995: a typed scope's provision is done only when the vertical fixed that type, and
    // a child's only when it fixed the parent: its doors judge the child by it.
    const shortfall = provisionAnswerShortfall(input, body);
    if (shortfall) throw new ControlPlaneError(502, shortfall);
    const ack = { tenantId: input.tenantId, scopeId: input.scopeId, owner: input.owner };
    const result = provisionResultFrom(body);
    return {
      ...ack,
      ...(result ? { result } : {}),
      ...switchedOffFrom(body['switchedOff']),
      ...(body['ownerAddressReserved'] === true ? { ownerAddressReserved: true as const } : {}),
      ...contractBindingsFrom(body['contractBindings']),
      ...deliveredContracts(input.contractBindings),
    };
  }

  /**
   * Deliver per-instance CONFIG to the scope's own storage (vertical-auth-detach.md
   * §2.2) — the write half of the dashboard's Env tab, and the same trust line as
   * provisionInstance: the platform names a scope inside the vertical's deployment and
   * hands it settings; the vertical owns what they mean. Idempotent upserts, so the
   * reconciliation sweep can re-run it. A vertical that has no live-config support
   * answers 501, which the caller may treat as "authored but not delivered".
   *
   * `deadlineMs` bounds the whole exchange and aborts it on expiry (504): a held sign-in delivery
   * (K-67, `deliverSignIn`) passes one, so it ends inside its hold.
   *
   * Answers what the instance says it enforces (`enforces`, #4395): a caller delivers what is safe
   * only where it is enforced (an app's API resource, at a team auth-server) only when the instance
   * names it. An instance that names nothing, as every older release does, answers `[]`.
   */
  async configureInstance(input: ConfigureInstanceInput, options: { deadlineMs?: number } = {}): Promise<ConfigureAnswer> {
    const removing = input.remove !== undefined;
    let ack: { administratorReady?: boolean; enforces?: unknown; removed?: unknown } | undefined;
    try {
      ack = await this.postInternal<typeof ack>('/internal/configure', input, 'configure', options.deadlineMs);
    } catch (e) {
      // An instance that predates removals refuses a body with no setting to store: it removed nothing.
      if (removing && input.entries.length === 0 && e instanceof ControlPlaneError && e.status === 400) return { enforces: [], removed: [] };
      throw e;
    }
    if (input.installerSetup && ack?.administratorReady !== true) {
      throw new ControlPlaneError(409, 'The issuer did not confirm administrator setup. Check the installed version and save again.');
    }
    return { enforces: enforcesOf(ack?.enforces), ...(removing ? { removed: removedOf(ack?.removed, input.remove!) } : {}) };
  }

  /** Read only the parent settings the new version explicitly opted into carrying. */
  async readPreviewConfig(input: ReadPreviewConfigInput): Promise<Array<{ key: string; value: string }>> {
    const response = await this.postInternal<unknown>('/internal/preview-config', input, 'preview-config');
    return z.object({ entries: z.array(z.object({ key: z.string(), value: z.string() })) }).parse(response).entries;
  }

  /** The service accounts a scope's deployment records for it (#4322); null when it cannot say. */
  async serviceAccounts(input: ServiceAccountsBody): Promise<ServiceAccounts | null> {
    return (await this.serviceAccountsAnswer(SERVICE_ACCOUNTS_PATH, input, serviceAccountsAnswer))?.accounts ?? null;
  }

  /**
   * Record a source's service accounts in a copy of it (#4322). Answers the service roles the copy has
   * no account for, or null from a deployment that predates the route.
   */
  async carryServiceAccounts(input: CarryServiceAccountsBody): Promise<CarriedServiceAccounts | null> {
    return this.serviceAccountsAnswer(SERVICE_ACCOUNTS_CARRY_PATH, input, carriedServiceAccounts);
  }

  /**
   * Both service-account verbs' answer. Every preview of every app asks them, so an older deployment
   * must never fail one: a 404 or 501, and also any 200 that is not this answer (an app's own
   * catch-all, its HTML shell), reads as null. Both verbs are safe to repeat, so nothing is lost by it.
   */
  private async serviceAccountsAnswer<T>(
    path: string,
    body: ServiceAccountsBody | CarryServiceAccountsBody,
    schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
  ): Promise<T | null> {
    let answer: unknown;
    try {
      answer = await this.routeAnswer('service-accounts', { legacy501: true, lost: 'it is safe to repeat' }, () => this.postRaw(path, body));
    } catch (e) {
      if (e instanceof ControlPlaneError && e.malformed) return null;
      throw e;
    }
    const parsed = schema.safeParse(answer);
    return parsed.success ? parsed.data : null;
  }

  /**
   * Seat the vertical's sample world in a clean-room preview (#3108), and build its records when
   * `build` says the scope is new. Answers the personas it offers. The deployment refuses a scope
   * that is not a clean-room preview (409), and one that declares no world answers 501.
   */
  async seedWorld(input: SeedWorldBody): Promise<SeededPersona[]> {
    return this.seededAnswer('seed-world', SEED_WORLD_PATH, input);
  }

  /** The personas a seeded preview offers, for the persona issuer's picker (#3108). Read-only. */
  async personas(input: PersonasBody): Promise<SeededPersona[]> {
    return this.seededAnswer('personas', PERSONAS_PATH, input);
  }

  /**
   * The two seeded-preview verbs' answer. A deployment that predates them is a 501, as one with no
   * world is, so preview create reports the version `unseeded` instead of failing: a 404, or the
   * pointer a scaffolded worker's `app.all('*')` answers 200 for any path it does not route. That
   * pointer is no persona list, and parsing it as one read as the caller's 400 (#3108). Any other
   * shape is still the 502 it is.
   */
  private async seededAnswer(verb: string, path: string, body: SeedWorldBody | PersonasBody): Promise<SeededPersona[]> {
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const rule = { legacy501: false, lost: 'it may or may not have acted' };
    const answer = await this.routeAnswer(verb, rule, () =>
      this.options.fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
        body: JSON.stringify(body),
      }),
    );
    if (answer === PREDATES || scaffoldPointer.safeParse(answer).success) {
      throw new ControlPlaneError(
        501,
        `the deployment serving scope ${body.scopeId} predates seeded previews (#3108) — push it with ` +
          '@substrat-run/vertical-host 0.194 or later',
      );
    }
    const parsed = seededPersonas.safeParse(answer);
    if (!parsed.success) throw new ControlPlaneError(502, `app answered ${verb} with an unexpected shape for scope ${body.scopeId}.`);
    return parsed.data.personas;
  }

  /**
   * Re-provision an EXISTING instance to repair the #332 lockout: a scope left with role
   * definitions projected but no principal holding a role — `permission_source = 'local'`, zero
   * tuples — enforces nothing but denials, and the builder cannot reach the platform-secret-gated
   * `/internal/provision` to fix it. This is the builder-triggerable repair the control plane makes
   * on their behalf (after checking ownership): it carries NO owner — the platform never persisted
   * one — so the vertical re-sources the owner from its own durable owner-of-record and re-runs the
   * idempotent provision. Entitlements are re-gathered and re-delivered exactly as at provision.
   */
  async reconcileInstance(input: ReconcileInstanceInput): Promise<ReconciledInstance> {
    const { switchedOff, retirementsLeftOpen, boundShapeTypes, contractBindings, ...ack } = await this.postInternal<
      Omit<ReconciledInstance, 'switchedOff' | 'retirementsLeftOpen' | 'boundShapeTypes' | 'contractBindings'> & {
        switchedOff?: unknown;
        retirementsLeftOpen?: unknown;
        boundShapeTypes?: unknown;
        contractBindings?: unknown;
      }
    >('/internal/reconcile', input, 'reconcile');
    return {
      ...ack,
      ...switchedOffFrom(switchedOff),
      ...retirementsLeftOpenFrom(retirementsLeftOpen),
      ...boundShapeTypesFrom(boundShapeTypes),
      ...contractBindingsFrom(contractBindings),
      ...deliveredContracts(input.contractBindings),
    };
  }

  /**
   * D-83: seat a named environment's scope, ownerless, with its declared peers capped at `peerCap`
   * (`/internal/environment-seat`). A deployment whose packages predate the cap has no such route,
   * and one whose host cannot apply it answers 501 before seating anything: both are refused here as
   * a 409 naming the update, so an environment is never seated with its peers uncapped.
   */
  async seatEnvironment(input: SeatEnvironmentInput): Promise<ReconciledInstance & { peerCapped: true }> {
    let answer: Omit<ReconciledInstance, 'switchedOff' | 'contractBindings'> & { switchedOff?: unknown; contractBindings?: unknown; peerCapped?: unknown };
    try {
      answer = await this.postInternal('/internal/environment-seat', input, 'environment-seat');
    } catch (err) {
      if (err instanceof ControlPlaneError && (err.status === 501 || isRouteMiss(err))) {
        throw new ControlPlaneError(409, ENVIRONMENT_SEAT_PREDATES, undefined, { body: err.body, statusText: err.statusText });
      }
      throw err;
    }
    const { switchedOff, contractBindings, peerCapped, ...ack } = answer;
    if (peerCapped !== true) throw new ControlPlaneError(502, 'the app seated an environment without saying it capped its peers');
    return {
      ...ack,
      ...switchedOffFrom(switchedOff),
      ...contractBindingsFrom(contractBindings),
      ...deliveredContracts(input.contractBindings),
      peerCapped: true,
    };
  }

  /**
   * Read the scope's OWN database tables (kernel-design §5.4 admin-query RPC).
   *
   * The platform asks the vertical because the scope's data DO lives in the vertical's
   * deployment (K-31), not the control plane's own (empty-module) scope host. Read-only
   * and table-shaped — the platform never sends SQL, only a scope id (and, below, a
   * table name the vertical validates against its live schema).
   */
  async listScopeTables(scopeId: ScopeId, opts: { deadlineMs?: number } = {}): Promise<ScopeTable[]> {
    return this.getInternal<ScopeTable[]>(`/internal/tables?scopeId=${encodeURIComponent(scopeId)}`, opts.deadlineMs);
  }

  /**
   * A bounded page of one of the scope's tables, for the Data view (#2563). Sends `held=1`: a
   * deployment that does not hold the scope refuses it (409, `scopeNotHeldRefusal`) instead of
   * answering an empty store. A vertical deployed before the flag ignores it and answers as it
   * always did.
   */
  async readScopeTable(scopeId: ScopeId, input: ReadScopeTableInput, opts: { deadlineMs?: number } = {}): Promise<ScopeTablePage> {
    return this.tablePage(scopeId, input, true, opts.deadlineMs);
  }

  /**
   * A table of a store the deployment may no longer hold, for the carry and its cleanup, which ask
   * a wiped copy whether it carries the `carried_away` tombstone (#2563). Sends no `held` flag, so
   * a wiped copy answers. Nothing that shows a person data calls this: `readScopeTable` does.
   */
  async readTombstoneTable(scopeId: ScopeId, input: ReadScopeTableInput, opts: { deadlineMs?: number } = {}): Promise<ScopeTablePage> {
    return this.tablePage(scopeId, input, false, opts.deadlineMs);
  }

  private async tablePage(scopeId: ScopeId, input: ReadScopeTableInput, held: boolean, deadlineMs?: number): Promise<ScopeTablePage> {
    const q = new URLSearchParams({
      scopeId,
      limit: String(input.limit),
      offset: String(input.offset),
      ...(held ? { held: '1' } : {}),
    });
    return this.getInternal<ScopeTablePage>(
      `/internal/tables/${encodeURIComponent(input.table)}?${q}`,
      deadlineMs,
    );
  }

  /**
   * One read-only SQL statement against the scope's DB — the console (#219). The
   * vertical enforces read-only-ness in its own deployment (the kernel gate + the
   * DO's rolled-back transaction); a vertical that cannot answer safely (e.g. one
   * that redacts secret columns on table reads) refuses with its own status, which
   * the ControlPlaneError relays verbatim.
   */
  async queryScope(scopeId: ScopeId, input: QueryScopeInput, opts: { deadlineMs?: number } = {}): Promise<ScopeQueryResult> {
    return this.postInternal<ScopeQueryResult>('/internal/query', { scopeId, sql: input.sql }, 'query', opts.deadlineMs);
  }

  /**
   * The scope's K-35 denial log (#867) — pulled for the same reason the tables are: a
   * denial is written in the scope's own DO, which lives in the vertical's deployment
   * (K-31), not the control plane's. The K-3 cross-check and the K-24 access-log entry
   * are made on the platform side before this call; what crosses is a scope id and a
   * filter, never SQL.
   */
  async listDenials(scopeId: ScopeId, filter?: DenialFilter): Promise<PermissionDenial[]> {
    return this.getInternal<PermissionDenial[]>(`/internal/denials?${denialParams(scopeId, filter)}`);
  }

  /** The bucketed view of the same log (K-35's rate-buckets), with the window's facts. */
  async summarizeDenials(scopeId: ScopeId, filter?: DenialFilter): Promise<DenialSummary> {
    return this.getInternal<DenialSummary>(
      `/internal/denials/summary?${denialParams(scopeId, filter)}`,
    );
  }

  /** The scope's capability directory (#1686), pulled from the vertical that holds it and parsed on arrival, so a hash-bearing answer cannot pass through. */
  async listCapabilities(
    scopeId: ScopeId,
    filter?: CapabilityFilter,
    /** The tenant the scope is read for, which the deployment holds the scope to (a 409). A deployment
     *  built before it ignores the parameter and answers as before. */
    tenantId?: TenantId,
  ): Promise<CapabilityPage> {
    const q = capabilityFilterParams(filter);
    q.set('scopeId', scopeId);
    if (tenantId !== undefined) q.set('tenantId', tenantId);
    return capabilityPage.parse(await this.getInternal<unknown>(`/internal/capabilities?${q}`));
  }

  /**
   * Revoke one capability in the deployment serving the scope (#1686) — the far end of
   * `HostAdmin.revokeCapability` for a hosted scope, whose capability directory lives there.
   * The record as it stood before, or `null` when the scope holds no such capability (the route
   * answers that as `{ before: null }`, never a 404).
   *
   * The skew rule is `systemSwitch`'s: a **404** is the deployment's own proof that it predates
   * the route, and only that becomes the 501 "redeploy" — nothing was revoked. Everything else
   * (unreachable, a refusal, an unreadable or wrong-shaped 200) is a failure that may have landed,
   * so it says to read the directory before retrying. A revoke is idempotent, so a retry is safe.
   */
  async revokeCapability(
    input: CapabilityRevokeRequest,
    /** The tenant the scope is revoked for, which the deployment holds the scope to. It rides the query:
     *  the body is strict, and a deployment built before this ignores the query and revokes as before. */
    tenantId?: TenantId,
  ): Promise<CapabilityRecord | null> {
    const verb = 'capability-revoke';
    const lost = `the capability ${input.capabilityId} may or may not be revoked. Read the scope's capabilities before retrying.`;
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const rule = {
      legacy501: false,
      lost,
      predates:
        `the deployment serving scope ${input.scopeId} predates the capability revoke (#1686) — ` +
        `redeploy the app, then retry. Nothing was revoked.`,
      shape: `app answered ${verb} with an unexpected shape — ${lost}`,
    };
    // Parsed before anything is sent: a malformed request is the caller's error, never a far-end one.
    const body = JSON.stringify(capabilityRevokeRequest.parse(input));
    // Audited intent-then-outcome like a switch call (#2089), so held to the deadline the settle waits out.
    const answer = await withDeadline(verb, AUDITED_CALL_DEADLINE_MS, (signal) =>
      this.parsedAnswer(verb, rule, capabilityRevokeAnswer, () =>
        this.options.fetch(`${base}/internal/capabilities/revoke${tenantId === undefined ? '' : `?${new URLSearchParams({ tenantId })}`}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
          body,
          signal,
        }),
      ),
    );
    return answer.before;
  }

  /**
   * Staff's revoke of one per-entity grant (#4586), in the deployment serving the scope: whether a
   * live grant was tombstoned. The capability revoke's skew rule: a **404** is the deployment's own
   * proof that it predates the route, and only that becomes the 501 asking for a new push, with
   * nothing revoked. Anything else (unreachable, a refusal, an unreadable or wrong-shaped 200) may
   * have landed, so it says to check before retrying. A revoke is idempotent, so a retry is safe.
   */
  async revokeEntityGrant(input: EntityGrantRevokeRequest): Promise<{ changed: boolean }> {
    const verb = 'entity-grant-revoke';
    const lost =
      `the grant of '${input.permission}' on ${input.entity.entityType}:${input.entity.entityId} may or may not be revoked. ` +
      'Retry: a revoke is idempotent.';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const rule = {
      legacy501: false,
      lost,
      predates:
        `the app serving scope ${input.scopeId} predates the staff revoke of a per-entity grant (#4586) — ` +
        'push the app again, then retry. Nothing was revoked.',
      shape: `app answered ${verb} with an unexpected shape — ${lost}`,
    };
    // Parsed before anything is sent: a malformed request is the caller's error, never a far-end one.
    const body = JSON.stringify(entityGrantRevokeRequest.parse(input));
    // Audited intent-then-outcome, so held to the deadline the settle waits out.
    return withDeadline(verb, AUDITED_CALL_DEADLINE_MS, (signal) =>
      this.parsedAnswer(verb, rule, entityGrantRevokeAnswer, () =>
        this.options.fetch(`${base}/internal/entity-grants/revoke`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
          body,
          signal,
        }),
      ),
    );
  }

  /**
   * #3721: who holds which scope role in the scope this deployment serves — vertical-host's
   * `/internal/role-seats` — with what each role's stored definition says of its holder. A
   * deployment from before the route answers 404, read as an app to push again (501).
   */
  async listRoleSeats(tenantId: TenantId, scopeId: ScopeId): Promise<RoleSeats> {
    const verb = 'role-seats';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const q = new URLSearchParams({ tenantId, scopeId });
    const rule = {
      legacy501: false,
      lost: 'nothing was changed; retry the read.',
      predates: `the app serving scope ${scopeId} predates the seat read (#3721) — push the app again, then retry.`,
      shape: `app answered ${verb} with an unexpected shape`,
    };
    return this.parsedAnswer(verb, rule, roleSeats, () =>
      this.options.fetch(`${base}/internal/role-seats?${q}`, { headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret } }),
    );
  }

  /**
   * #3721: take back ONE named scope seat in the deployment that holds the scope —
   * `/internal/role-seats/take-back`. Its refusals (the seat is not held, or it is the owner of
   * record's last) are relayed as the app's 409. An app from before the route answers 404, read
   * as one to push again (501), nothing taken. Audited around the call by the caller.
   */
  async takeBackRoleSeat(input: { tenantId: TenantId; scopeId: ScopeId; principal: PrincipalId; roleKey: string; systemHeld?: true }): Promise<RoleSeatTakeBack> {
    const verb = 'role-seat-take-back';
    const lost = `the seat of ${input.principal} in role '${input.roleKey}' may or may not be taken back. Read the seats, then retry if it is still held.`;
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const rule = {
      legacy501: false,
      lost,
      predates:
        `the app serving scope ${input.scopeId} predates the seat take-back (#3721) — push the app again, then retry. ` +
        'Nothing was taken back.',
      shape: `app answered ${verb} with an unexpected shape — ${lost}`,
    };
    const seat = roleSeatTakeBackInput.parse({ principal: input.principal, roleKey: input.roleKey, ...(input.systemHeld ? { systemHeld: true } : {}) });
    const body = JSON.stringify({ tenantId: input.tenantId, scopeId: input.scopeId, ...seat });
    return withDeadline(verb, AUDITED_CALL_DEADLINE_MS, (signal) =>
      this.parsedAnswer(verb, rule, roleSeatTakeBack, () =>
        this.options.fetch(`${base}/internal/role-seats/take-back`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
          body,
          signal,
        }),
      ),
    );
  }

  /**
   * The scope's OWNER SEAT (#925) — claimed, unclaimed (with whether a plain first sign-in
   * still claims it), or unknown. Pulled for the same reason the denials are: the seat lives
   * in the vertical's own identity directory, in its deployment, not the platform's. Parsed
   * on arrival: a vertical answering a stale shape is a diagnosis here, not a screen upstream.
   */
  async ownerSeat(tenantId: TenantId, scopeId: ScopeId): Promise<OwnerSeat> {
    const q = new URLSearchParams({ tenantId, scopeId });
    return ownerSeat.parse(await this.getInternal<unknown>(`/internal/owner-seat?${q}`));
  }

  /**
   * Mint a short-lived claim link for an unclaimed owner seat (#925). `origin` is the
   * instance's public origin — the platform owns the hostname directory, so it names the host
   * the link must open on. The answer carries the token in its URL and is relayed once, never
   * stored: `provisionResultFrom` drops secret-shaped keys from an ack that installers
   * persist, and this is the deliberate opposite — a credential that lives one exchange.
   */
  async mintOwnerClaim(input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    origin: string;
    /** Who asked (#1686) — the vertical records it as the claim link's minter. */
    actor?: PlatformActorId;
  }): Promise<OwnerClaimLink> {
    return ownerClaimLink.parse(await this.postInternal<unknown>('/internal/owner-claim', input, 'owner-claim', AUDITED_CALL_DEADLINE_MS));
  }

  /**
   * The scope's MEMBERS (#1150) — vertical-host's `/internal/members`: who holds which scope role,
   * the logins bound to each, the open invites, and the roles the vertical lets a person hold.
   * Parsed on arrival, like the owner seat.
   */
  async listMembers(tenantId: TenantId, scopeId: ScopeId): Promise<ScopeMembers> {
    const q = new URLSearchParams({ tenantId, scopeId });
    return scopeMembers.parse(await this.getInternal<unknown>(`/internal/members?${q}`));
  }

  /**
   * Invite a member (#1150), bounded in the vertical by `caller`'s own authority. The answer
   * carries the accept link's token and is relayed once, never stored — `mintOwnerClaim`'s rule.
   */
  async inviteMember(input: {
    tenantId: TenantId; scopeId: ScopeId; caller: PrincipalId; origin: string; roleKey: string; email: string | null;
  }): Promise<MemberInviteLink> {
    return memberInviteLink.parse(await this.postInternal<unknown>('/internal/members/invite', input, 'members-invite', AUDITED_CALL_DEADLINE_MS));
  }

  /** Move a member from one role to another in one scope task, bounded by `caller` (#1150). */
  async changeMemberRole(input: {
    tenantId: TenantId; scopeId: ScopeId; caller: PrincipalId; principal: PrincipalId; from: string; to: string;
  }): Promise<void> {
    await this.postInternal<unknown>('/internal/members/role', input, 'members-role', AUDITED_CALL_DEADLINE_MS);
  }

  /** Remove a member — every scope role, every login, an open invite — bounded by `caller` (#1150). */
  async removeMember(input: {
    tenantId: TenantId; scopeId: ScopeId; caller: PrincipalId; principal: PrincipalId;
  }): Promise<MemberRemoval> {
    return memberRemoval.parse(await this.postInternal<unknown>('/internal/members/remove', input, 'members-remove', AUDITED_CALL_DEADLINE_MS));
  }

  /**
   * Hand the scope's owner seat from `from` to `to` (#1665) — vertical-host's
   * `/internal/owner-transfer`. A 409 wrote nothing; any other failure is completed by the same
   * call again. Parsed on arrival.
   */
  async transferOwner(input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    from: PrincipalId;
    to: PrincipalId;
    abandon?: true;
  }): Promise<OwnerTransferResult> {
    return ownerTransferResult.parse(await this.postInternal<unknown>('/internal/owner-transfer', input, 'owner-transfer', AUDITED_CALL_DEADLINE_MS));
  }

  /**
   * The scope's PENDING platform intents (platform-intents.md) — the platform pulls these because
   * the intent rows live in the vertical's own scope DO, in the vertical's deployment (K-31), not
   * the control plane's. The platform executes each with its own authority, then `settlePlatformRequest`
   * journals the outcome back in the vertical.
   *
   * #3695: `broker` is the scope's delivery mode, told to a deployment that learns it on this read
   * (the auth-server's journal, which has no scope wake). A kernel scope ignores the parameters.
   */
  async listPlatformRequests(
    tenantId: TenantId,
    scopeId: ScopeId,
    broker?: { mode: 'off' | 'live'; environment?: string },
    issuerMailBrokerAfter?: (after: string | undefined) => void,
  ): Promise<PlatformRequestEntry[]> {
    const q = new URLSearchParams({
      tenantId,
      scopeId,
      ...(broker ? { broker: broker.mode } : {}),
      ...(broker?.environment ? { brokerEnvironment: broker.environment } : {}),
      ...(issuerMailBrokerAfter ? { issuerMailBroker: 'true' } : {}),
    });
    const path = `/internal/platform-requests?${q}`;
    if (!issuerMailBrokerAfter) return this.getInternal<PlatformRequestEntry[]>(path);
    const response = await this.getInternalResponse(path);
    const after = response.headers.get(ISSUER_MAIL_BROKER_AFTER_HEADER);
    issuerMailBrokerAfter(after === ISSUER_MAIL_BROKER_START ? '' : platformRequestId.safeParse(after).data);
    return this.parseInternal<PlatformRequestEntry[]>('introspection', path, response);
  }

  /**
   * K-74 (#3695): the delivery mode an issuer holds, read without telling it anything — the pending
   * read above is what tells it. Null from an issuer from before this read (404), which a caller
   * treats as unacknowledged. A body that does not parse throws, as any unreadable answer does.
   */
  async issuerDeliveryMode(tenantId: TenantId, scopeId: ScopeId): Promise<IssuerDeliveryModeState | null> {
    try {
      const raw = await this.getInternal<unknown>(`${ISSUER_DELIVERY_MODE_PATH}?${new URLSearchParams({ tenantId, scopeId })}`);
      return issuerDeliveryModeState.parse(raw);
    } catch (err) {
      // An issuer from before this read: its catch-all answers an `/internal/*` path it does not serve
      // 501, or an older router 404. Either is unacknowledged; any other failure stays an error.
      if (err instanceof ControlPlaneError && (err.status === 404 || err.status === 501)) return null;
      throw err;
    }
  }

  /**
   * One pending intent by id, or null when none is pending under it: what a door after one request
   * reads (the connect pages), so it never carries the scope's whole backlog. The deployment answers
   * the whole list's shape with that request alone; one from before ignores `id` and answers the
   * whole list, which is searched here instead.
   */
  async getPendingPlatformRequest(tenantId: TenantId, scopeId: ScopeId, id: string): Promise<PlatformRequestEntry | null> {
    const q = new URLSearchParams({ tenantId, scopeId, id });
    const answer = await this.getInternal<PlatformRequestEntry[]>(`/internal/platform-requests?${q}`);
    if (!Array.isArray(answer)) throw new Error('the pending intent read did not answer a list');
    return answer.find((e) => (e as { id?: unknown }).id === id) ?? null;
  }

  /**
   * #4183: one bounded page of the pending read, oldest first, after `after` (the `next` of the page
   * before, or null). A deployment from before pages ignores the ask and answers its whole list as
   * a bare array, which is read as one page with no `next`, so the drain still drains it. `broker`
   * rides the read as on {@link listPlatformRequests}.
   */
  async listPlatformRequestPage(
    tenantId: TenantId,
    scopeId: ScopeId,
    after: string | null,
    broker?: { mode: 'off' | 'live'; environment?: string },
  ): Promise<PlatformRequestPage> {
    const q = new URLSearchParams({
      tenantId,
      scopeId,
      page: '1',
      ...(after === null ? {} : { after }),
      ...(broker ? { broker: broker.mode } : {}),
      ...(broker?.environment ? { brokerEnvironment: broker.environment } : {}),
    });
    const answer = await this.getInternal<PlatformRequestEntry[] | PlatformRequestPage>(`/internal/platform-requests?${q}`);
    if (Array.isArray(answer)) return { requests: answer, next: null, pending: answer.length };
    if (!Array.isArray(answer?.requests) || !(answer.next === null || typeof answer.next === 'string') ||
        typeof answer.pending !== 'number') {
      throw new Error('the pending intents page did not have the shape of one');
    }
    return { requests: answer.requests, next: answer.next, pending: answer.pending };
  }

  /**
   * The scope's intent JOURNAL (#618) — every intent whatever became of it, newest first. Same
   * pull, different question: the read above feeds the drain and so returns only `pending`,
   * while a console asking "why did my connector fail?" needs the SETTLED rows, whose
   * `last_error` holds the provider's full answer.
   */
  async listPlatformRequestHistory(
    tenantId: TenantId,
    scopeId: ScopeId,
    filter?: PlatformRequestFilter,
  ): Promise<PlatformRequestEntry[]> {
    const q = new URLSearchParams({ tenantId, scopeId });
    if (filter?.kind) q.set('kind', filter.kind);
    if (filter?.status) q.set('status', filter.status);
    if (filter?.limit) q.set('limit', String(filter.limit));
    if (filter?.before) q.set('before', filter.before);
    return this.getInternal<PlatformRequestEntry[]>(`/internal/platform-requests/history?${q}`);
  }

  /**
   * Invoke ONE operation in the vertical's deployment as a CONNECTION (#574) — the
   * write-back leg of the platform-run connector pass. The platform already passed the
   * directory gates (live connection, tenant/vertical match); the permission check runs
   * at the far end, in the scope's own DO, against its delivered `connection:<id>`
   * grant. Carries no credential — an operation name and its input, nothing more.
   */
  async connectorInvoke(input: {
    connectionId: ConnectionId;
    tenantId: TenantId;
    scopeId: ScopeId;
    operation: string;
    input?: unknown;
  }): Promise<unknown> {
    const body = await this.postInternal<{ result: unknown }>(
      '/internal/connector-invoke',
      input,
      'connector-invoke',
    );
    return body.result;
  }

  /**
   * Land provider bytes in the vertical's deployment as a CONNECTION (#574) — the bytes
   * leg (a sealed signed PDF cannot ride the JSON invoke). Multipart: `meta` carries the
   * JSON envelope, `body` the blob; fetch stamps the boundary content-type itself.
   *
   * A streamed body (#2498) goes to `/internal/connector-attachment-stream` instead, so it is
   * never held here. A buffer keeps the multipart route, which every deployment has.
   */
  async connectorUploadAttachment(input: {
    connectionId: ConnectionId;
    tenantId: TenantId;
    scopeId: ScopeId;
    entity: EntityRef;
    filename: string;
    contentType: string;
    visibility: Visibility;
    body: ByteBody;
  }): Promise<AttachmentRecord> {
    const { body, ...meta } = input;
    if (isSizedByteStream(body)) return this.connectorStreamAttachment(meta, body);
    const metaJson = JSON.stringify(meta);
    // The buffer is already held, so its length is known and the route's buffered bound is judged
    // here, before it is copied into a form (#2538). This covers the typed inputs only: the route
    // judges the bytes that arrive, so a caller that does not go through this client meets it there.
    this.assertWithinAttachmentBounds('connector-attachment', connectorAttachmentMetaBytes(metaJson), {
      length: body.byteLength,
      held: 'buffered',
    });
    const form = new FormData();
    form.append('meta', metaJson);
    form.append('body', new Blob([body as BlobPart], { type: input.contentType }), input.filename);
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const res = await this.reach('connector-attachment', () =>
      this.options.fetch(`${base}/internal/connector-attachment`, {
        method: 'POST',
        // No content-type here: fetch sets multipart/form-data with its boundary.
        headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
        body: form,
      }),
    );
    if (!res.ok) throw await this.refusal('connector-attachment', res);
    return this.parseInternal<AttachmentRecord>('connector-attachment', '/internal/connector-attachment', res);
  }

  /**
   * Hold an upload to the bounds the far end holds it to (#2516), so it is refused here, with
   * nothing sent, in the words the route would use. `body` is its length and how it is held: a
   * buffered one is judged against the buffered bound, a streamed one against the stream bound.
   */
  private assertWithinAttachmentBounds(
    verb: string,
    metaBytes: number,
    body?: { length: number; held: 'buffered' | 'streamed' },
  ): void {
    if (metaBytes > CONNECTOR_ATTACHMENT_META_MAX_BYTES) {
      throw new ControlPlaneError(400, `${verb}: ${connectorAttachmentMetaRefusal(metaBytes)}. Nothing was sent.`);
    }
    if (body?.held === 'buffered' && body.length > CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES) {
      throw new ControlPlaneError(413, `${verb}: ${connectorAttachmentBufferedRefusal(body.length)}. Nothing was sent.`);
    }
    if (body?.held === 'streamed' && body.length > CONNECTOR_ATTACHMENT_STREAM_MAX_BYTES) {
      throw new ControlPlaneError(413, `${verb}: ${connectorAttachmentSizeRefusal(body.length)}. Nothing was sent.`);
    }
  }

  /**
   * The bytes leg for a streamed body (#2498): the request body IS the file, sent at its
   * declared length as it is read, and the metadata rides `CONNECTOR_ATTACHMENT_META_HEADER`.
   * Its own route rather than a second shape on the multipart one, so a deployment that
   * predates it answers a route miss, and that becomes a 501 saying to re-push it, rather than
   * an error from a parser that was handed a file.
   */
  private async connectorStreamAttachment(
    meta: Omit<Parameters<VerticalClient['connectorUploadAttachment']>[0], 'body'>,
    sized: SizedByteStream,
  ): Promise<AttachmentRecord> {
    const verb = 'connector-attachment-stream';
    const path = '/internal/connector-attachment-stream';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    // The metadata is the only header a caller's strings reach. Its characters are always safe:
    // JSON escapes a control character or a lone surrogate, and URI encoding everything else.
    // Its SIZE is not, since it grows with the filename, so it is held to a named bound here and
    // refused before a byte is sent rather than answered with a server's bare 431. (The multipart
    // route is held to the same bound, #2516.) The file's own type rides inside it (the route
    // reads `contentType` from there), so the request's own
    // `content-type` is the plain octet-stream it is.
    // Counted without `size`, as the multipart route's `meta` is, so one name passes or fails alike.
    this.assertWithinAttachmentBounds(verb, connectorAttachmentMetaBytes(JSON.stringify(meta)), {
      length: sized.length,
      held: 'streamed',
    });
    // The envelope binds this upload's size and metadata, never its bytes (RFC wire-signing §3.6, Q5),
    // so the bytes are hashed as they are sent and held to the record the deployment answers with. A
    // runtime with no running sha256 (Node; the control plane runs on workerd, which has one) sends
    // them unhashed, as before the guard.
    const digest = (this.options.attachmentStream?.sha256 ?? runtimeSha256())?.();
    const body: SizedByteStream = digest ? { stream: hashedAsSent(sized.stream, digest), length: sized.length } : sized;
    const encodedMeta = encodeURIComponent(JSON.stringify({ ...meta, size: body.length }));
    const init = knownLengthInit({
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        [PLATFORM_SECRET_HEADER]: this.options.platformSecret,
        [CONNECTOR_ATTACHMENT_META_HEADER]: encodedMeta,
      },
      body,
    });
    const res = await this.reach(verb, () => this.options.fetch(`${base}${path}`, init as unknown as RequestInit));
    if (!res.ok) {
      const refused = await this.refusal(verb, res);
      if (isRouteMiss(refused)) {
        throw new ControlPlaneError(
          501,
          `the deployment serving scope ${meta.scopeId} predates streamed connector uploads (#2498) — ` +
            `re-push the deployment, then retry. Nothing was stored.`,
        );
      }
      throw refused;
    }
    const record = await this.parseInternal<AttachmentRecord>(verb, path, res);
    if (digest) {
      const sent = await digest.hex();
      if (sent !== record.sha256) throw await this.discardMismatchedUpload(meta, record, sent);
    }
    return record;
  }

  /**
   * The streamed upload's guard, on a mismatch (RFC wire-signing §3.6, Q5): take the attachment back
   * out, write the `wire-sign` `mismatch` line, and answer the {@link StreamedUploadMismatch} to throw.
   * A deployment built before the discard route answers a route miss (or a host before it, a 501), so
   * the attachment stays stored and the error says to re-push the deployment and remove it.
   */
  private async discardMismatchedUpload(
    meta: Pick<Parameters<VerticalClient['connectorUploadAttachment']>[0], 'connectionId' | 'tenantId' | 'scopeId'>,
    record: AttachmentRecord,
    sent: string,
  ): Promise<StreamedUploadMismatch> {
    let discarded = false;
    let outcome: string;
    let cause: unknown;
    try {
      await this.postInternal<{ removed: boolean }>(
        '/internal/connector-attachment-discard',
        { connectionId: meta.connectionId, tenantId: meta.tenantId, scopeId: meta.scopeId, attachmentId: record.id },
        'connector-attachment-discard',
      );
      discarded = true;
      outcome = 'It was discarded.';
    } catch (err) {
      cause = err;
      const old = err instanceof ControlPlaneError && (isRouteMiss(err) || err.status === 501);
      outcome = old
        ? `The deployment serving scope ${meta.scopeId} cannot discard it, so it is still stored: re-push the deployment, then remove attachment ${record.id}.`
        : `Discarding it failed (${err instanceof Error ? err.message : String(err)}), so it may still be stored: remove attachment ${record.id}.`;
    }
    const log = this.options.log ?? ((line: string) => console.log(line));
    try {
      log(JSON.stringify({ substrat: 'wire-sign', issuer: 'platform', outcome: 'mismatch', reason: 'stream-sha256', discarded }));
    } catch {
      // A counter is never what fails the delivery.
    }
    return new StreamedUploadMismatch(
      record.id,
      discarded,
      `connector-attachment-stream: attachment ${record.id} failed its integrity check: the deployment stored ${record.size} bytes ` +
        `under sha256 ${record.sha256}, and the bytes sent hash to ${sent} (RFC wire-signing §3.6). ${outcome}`,
      cause,
    );
  }

  /**
   * Fetch ONE attachment's bytes back OUT of the vertical's deployment as a CONNECTION
   * (#711) — the outbound leg. The platform runs the vertical's signing connector and
   * must send the document the VERTICAL rendered; it holds the credential, the vertical
   * holds the bytes.
   *
   * Raw bytes in the body, the record in a header — a contract is megabytes and base64
   * in a JSON envelope would inflate and re-encode it for nothing. `404` is "this scope
   * does not know that id", answered as `null` so a caller falls back to rendering its
   * own document rather than failing a dispatch; a refusal is still a throw.
   */
  async connectorOpenAttachment(input: {
    connectionId: ConnectionId;
    tenantId: TenantId;
    scopeId: ScopeId;
    attachmentId: string;
    /**
     * The delivery this read is for (#726 remedy B). Sent as a NAME, not a claim: the
     * deployment resolves it against its own outbox and admits only the attachments of
     * the entity that row names, so the platform cannot widen its own reach by asking.
     */
    eventId?: string;
  }): Promise<OpenedAttachment | null> {
    const res = await this.reach('connector-attachment-open', () =>
      this.options.fetch(this.attachmentReadUrl(input), {
        headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
      }),
    );
    if (res.status === 404) return null;
    if (!res.ok) throw await this.refusal('connector-attachment-open', res);
    const record = attachmentRecordOf(res);
    // Held to that record here too (#2514). A deployment that streams the read sends its 200 before
    // the digest is known and cuts the body when the bytes do not match, so a broken body is the
    // integrity refusal, not a network fault, and is classified as one. The length and the digest are
    // checked again on the whole body, so no transport's handling of a short body is the only guard.
    let body: Uint8Array;
    try {
      body = new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      throw attachmentIntegrity(record, `its body broke off before the ${record.size} bytes its record names arrived`, e);
    }
    if (body.byteLength !== record.size) {
      throw attachmentIntegrity(record, `the deployment sent ${body.byteLength} bytes; its record names ${record.size}`);
    }
    if ((await attachmentSha256(body)) !== record.sha256) {
      throw attachmentIntegrity(record, 'the bytes do not match the recorded sha256');
    }
    return {
      record,
      body,
      // The record's, not the response's: the response header carries a type only when the
      // stored one is header-safe (#2519), and the record is the exact stored value.
      contentType: record.contentType,
    };
  }

  /**
   * `connectorOpenAttachment`, with the bytes as a stream read off the response as the caller reads
   * it, never held here (#2514). The same route, the same `null` for an unknown id, the same refusals
   * before the first byte. A deployment that predates streamed reads answers the same route in full;
   * the bytes are still handed on as they arrive.
   *
   * - **Integrity.** The stream is held to the record in the response header: its `size`, and its
   *   sha256, checked as the bytes pass, with the chunk that completes the file held back until the
   *   digest matches. A body that breaks off (how a streaming deployment refuses bytes that do not
   *   match), runs short or long, or does not match, errors the stream with a `ControlPlaneError` 502,
   *   code `internal`, as the buffered read refuses it. A consumer that has received all `size` bytes
   *   has received the bytes the record names.
   * - **Time.** `deadlineFetch`'s bounds, as on a connection's own `fetch`. The call's `timeoutMs`
   *   runs from the request until the caller's FIRST read of the stream, so read promptly once it is
   *   open: work awaited in between spends it. From that read, the body errors when the deployment
   *   sends no byte for `STREAM_IDLE_TIMEOUT_MS`, or after `STREAM_MAX_DURATION_MS` in all. Each of
   *   these, a deployment too slow to answer at all included, is a `ControlPlaneError` 504, code
   *   `unavailable`, and the call is released. The bounds are `VerticalClientOptions.attachmentStream`,
   *   each a whole number of milliseconds up to an hour.
   * - **What an error means.** One thrown before the stream is handed back means nothing was read.
   *   One the stream errors with ends in {@link STREAMED_ATTACHMENT_UNVERIFIED}: the caller may hold
   *   all but the last chunk by then, and must discard it.
   * - **Cancel.** Cancelling the stream cancels the response body, which the deployment reads as its
   *   reader going away.
   */
  async connectorOpenAttachmentStream(
    input: Parameters<VerticalClient['connectorOpenAttachment']>[0],
  ): Promise<OpenedAttachmentStream | null> {
    const verb = 'connector-attachment-open';
    const bounds = attachmentStreamBounds(this.options.attachmentStream);
    // Asked for here, so a runtime that cannot check the bytes sends nothing; made only once there is a
    // body to check, so a refusal or an unknown id leaves no digest open.
    const makeDigest = this.options.attachmentStream?.sha256 ?? runtimeSha256();
    if (!makeDigest) {
      throw new ControlPlaneError(
        500,
        `${verb}: this runtime has no running sha256 to check a streamed attachment with; ` +
          `pass VerticalClientOptions.attachmentStream.sha256`,
      );
    }
    const timed = deadlineFetch(this.options.fetch as unknown as FetchLike, bounds.timeoutMs, bounds);
    const res = (await this.reach(verb, async () => {
      try {
        return (await timed(this.attachmentReadUrl(input), {
          headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
        })) as unknown as Response;
      } catch (err) {
        // The same slowness as a stall in the body, so the same answer, not `reach`'s "unreachable".
        if (isTimeout(err)) {
          throw attachmentTimeout(`attachment ${input.attachmentId}: the deployment's answer`, err, NOTHING_READ);
        }
        throw err;
      }
    })) as Response;
    if (res.status === 404) {
      await res.text().catch(() => {});
      return null;
    }
    if (!res.ok) throw await this.refusal(verb, res);
    let record: AttachmentRecord;
    try {
      record = attachmentRecordOf(res);
    } catch (err) {
      await res.text().catch(() => {});
      throw err;
    }
    const source = res.body ?? new Response(new Uint8Array(0)).body!;
    let verified: SizedByteStream;
    try {
      verified = verifiedStream({ stream: source, length: record.size }, record, makeDigest());
    } catch (err) {
      await source.cancel().catch(() => {});
      throw attachmentIntegrity(record, (err as Error).message, err);
    }
    return {
      record,
      body: {
        stream: classifiedStream(verified.stream as ReadableStream<Uint8Array>, (err) => streamRefusal(record, err)),
        length: record.size,
      },
      contentType: record.contentType,
    };
  }

  /** Where one attachment is read from (#711): the id in the path, the rest in the query. */
  private attachmentReadUrl(input: Parameters<VerticalClient['connectorOpenAttachment']>[0]): string {
    const q = new URLSearchParams({
      connectionId: input.connectionId,
      tenantId: input.tenantId,
      scopeId: input.scopeId,
      ...(input.eventId ? { eventId: input.eventId } : {}),
    });
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    return `${base}/internal/connector-attachment/${encodeURIComponent(input.attachmentId)}?${q}`;
  }

  /**
   * Deliver a connection's scope-level grant tuple into the vertical's deployment
   * (#574) — the delivery half of `grantToConnection` for a scope served there.
   * Idempotent at the far end.
   */
  async connectorGrants(input: { tenantId: TenantId; scopeId: ScopeId }): Promise<ProjectedConnectionGrant[]> {
    const value = await this.postInternal<unknown>('/internal/connector-grants', input, 'connector-grants');
    // Parse at the boundary: an old deployment must fail, never look like an empty grant set.
    const parsed = z.array(projectedConnectionGrant).safeParse(value);
    if (!parsed.success) throw new ControlPlaneError(502, 'app answered connector-grants with an unexpected shape');
    return parsed.data;
  }

  async connectorGrant(input: {
    connectionId: ConnectionId;
    scopeId: ScopeId;
    permission: PermissionKey;
    expiresAt?: string;
    /** The tenant the scope is granted for, which the deployment holds the scope to before it writes
     *  (a 409, nothing granted). A deployment built before it drops the field and grants as before. */
    tenantId?: TenantId;
  }): Promise<void> {
    await this.postInternal<unknown>('/internal/connector-grant', input, 'connector-grant');
  }

  /**
   * #4857: `connectorGrant` on ONE entity of the scope, on a route of its own. A deployment built
   * before it answers 404 and seats nothing, where `/internal/connector-grant` would drop the entity
   * and seat the key scope-wide, so a narrowed grant is never sent there.
   */
  async connectorEntityGrant(input: {
    connectionId: ConnectionId;
    scopeId: ScopeId;
    permission: PermissionKey;
    entity: EntityRef;
    expiresAt?: string;
    tenantId?: TenantId;
  }): Promise<void> {
    await this.postInternal<unknown>('/internal/connector-entity-grant', input, 'connector-entity-grant');
  }

  /**
   * Tombstone that tuple in the vertical's deployment (#2732), `connectorGrant`'s mirror: `true`
   * when one was live. A deployment built before the route refuses with 404 (or 501, a host that
   * cannot), which the caller reads as "cannot revoke here yet".
   */
  async connectorRevoke(input: {
    connectionId: ConnectionId;
    scopeId: ScopeId;
    permission: PermissionKey;
    /** As on `connectorGrant`: held to by the deployment, dropped by one built before it. */
    tenantId?: TenantId;
  }): Promise<boolean> {
    const value = await this.postInternal<unknown>('/internal/connector-revoke', input, 'connector-revoke');
    const parsed = z.object({ revoked: z.boolean() }).safeParse(value);
    if (!parsed.success) throw new ControlPlaneError(502, 'app answered connector-revoke with an unexpected shape');
    return parsed.data.revoked;
  }

  /**
   * Deliver one scope's lifecycle to the deployment serving it (#1713). Throws on anything but
   * a parsed answer, a deployment built before the route (404/501) included, so the caller
   * records no receipt and the heal sweep asks again.
   */
  async setLifecycle(input: {
    scopeId: ScopeId;
    lifecycle: ScopeLifecycle;
    /** #2016: the tenant the directory holds the scope under; the deployment refuses a scope
     *  provisioned for another, and records it on a scope that predates its tenant receipt. */
    tenantId?: TenantId;
  }): Promise<LifecycleDelivery> {
    const verb = 'lifecycle';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const res = await this.reach(verb, () =>
      this.options.fetch(`${base}/internal/lifecycle`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
        body: JSON.stringify(input),
      }),
    );
    if (res.status === 404) {
      throw new ControlPlaneError(
        501,
        `the deployment serving scope ${input.scopeId} predates the lifecycle delivery (#1713) — redeploy the app`,
      );
    }
    if (!res.ok) throw await this.refusal(verb, res);
    const parsed = lifecycleDelivery.safeParse(await res.json().catch(() => null));
    if (!parsed.success) {
      throw new ControlPlaneError(502, `app answered ${verb} for scope ${input.scopeId} with an unexpected shape`);
    }
    return parsed.data;
  }

  /**
   * Move one module's schedule kill switch in the deployment serving the scope (#1666) —
   * the far end of `revokeFromSystem` / `restoreToSystem` for a hosted scope, whose
   * `system:<module>` grants live there and nowhere the platform can reach.
   *
   * ONE shape is normalized to "redeploy the vertical", and only because it is the
   * deployment's own proof that it cannot have acted: a script built before the route
   * answers a **404** (the path does not exist — the route itself answers a module it holds
   * nothing for with a 200 `held: false`, never a 404). "Nothing was switched" is true of exactly
   * that. An HTML 200 is NOT that proof (`routeAnswer`): an old deployment's app shell cannot be
   * told from an error page after a switch that moved.
   *
   * Everything else surfaces as the failure it is, and never claims that: a transport
   * failure (`reach` → 502 "unreachable"), a genuine 5xx from the far end, a 200 whose body
   * is truncated or fails to read (#2010), and a 200 JSON of the wrong shape. The request may
   * have landed and the switch may have moved before the answer was lost, so the only honest
   * instruction is to confirm the position first.
   */
  async systemSwitch(input: {
    scopeId: ScopeId;
    moduleId: ModuleId;
    to: 'on' | 'off';
    /** #1823: the platform holds a live tenant-level grant for the module — see the route's body. */
    tenantHeld?: boolean;
    /** #2045: the switch call's fence — see the route's body. */
    fence?: string;
    /** The tenant the scope is switched for, which the deployment holds the scope to before anything
     *  moves (a 409, nothing switched). A deployment built before it drops the field. */
    tenantId?: TenantId;
  }): Promise<SystemSwitchOutcome> {
    const verb = 'system-switch';
    const lost =
      `the switch on scope ${input.scopeId} may or may not have moved. ` +
      `Confirm its position (read the scope's schedule status) before retrying.`;
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const rule = {
      legacy501: false,
      lost,
      predates:
        `the deployment serving scope ${input.scopeId} predates the schedule switch (#1666) — ` +
        `redeploy the app, then retry. Nothing was switched.`,
      shape: `app answered ${verb} with an unexpected shape — ${lost}`,
    };
    // #2089: a switch call is audited intent-then-outcome, and the settle waits out this deadline.
    return withDeadline(verb, AUDITED_CALL_DEADLINE_MS, (signal) =>
      this.parsedAnswer(verb, rule, systemSwitchOutcome, () =>
        this.options.fetch(`${base}/internal/system-switch`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
          body: JSON.stringify(input),
          signal,
        }),
      ),
    );
  }

  /**
   * The switch fence's preflight (#2045, Codex r3): does the deployment serving this scope honour
   * a switch call's fence? Asked before any switch call records or moves anything there.
   *
   * `false` only on the deployment's own proof that it cannot: a **404** (built before the route)
   * or its **501** (a host that predates the fence). Everything else — a transport failure, a
   * refusal, an unreadable or wrong-shaped 200 — throws, so a probe that could not be answered
   * never reads as either verdict, and the switch call fails before it has written anything.
   */
  async switchFence(input: { scopeId: ScopeId }): Promise<boolean> {
    const verb = 'switch-fence';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const rule = {
      legacy501: true,
      lost: `whether the deployment serving scope ${input.scopeId} honours the switch fence could not be read. Nothing was switched; retry.`,
    };
    // #2089: asked inside a switch call's audited span, so held to the same deadline.
    const answer = await withDeadline(verb, AUDITED_CALL_DEADLINE_MS, (signal) =>
      this.routeAnswer(verb, rule, () =>
        this.options.fetch(`${base}/internal/switch-fence?scopeId=${encodeURIComponent(input.scopeId)}`, {
          method: 'GET',
          headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
          signal,
        }),
      ),
    );
    if (answer === PREDATES) return false;
    if ((answer as { fenced?: unknown } | null)?.fenced === true) return true;
    throw new ControlPlaneError(502, `app answered ${verb} with an unexpected shape — ${rule.lost}`);
  }

  /**
   * The read half of the schedule kill switch's status (#1674): every module the
   * deployment serving this scope holds or has held system authority for, and where each
   * stands. Mirrors `systemSwitch`'s seam and its skew rule exactly (`routeAnswer`): a 404
   * is the deployment's own proof it predates this read, and becomes a 501 that says so. A
   * truncated, unreadable or HTML 200 (#2010) and a 200 of the wrong-shaped JSON are NOT that
   * proof — they are a failed read, a 502, rather than a guess at
   * "redeploy". The far end's own 501 (the route exists, the method doesn't) passes through
   * `refusal` verbatim, unchanged either way.
   */
  async systemGrantsStatus(input: { scopeId: ScopeId }): Promise<SystemScheduleEntry[]> {
    const verb = 'system-grants';
    const lost = `the status of scope ${input.scopeId} could not be read. Nothing was changed; retry the read.`;
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const rule = {
      legacy501: false,
      lost,
      predates:
        `the deployment serving scope ${input.scopeId} predates the schedule switch's status read (#1674) — ` +
        `redeploy the app, then retry.`,
      shape: `app answered ${verb} with an unexpected shape for scope ${input.scopeId}.`,
    };
    return this.parsedAnswer(verb, rule, systemScheduleEntry.array(), () =>
      this.options.fetch(`${base}/internal/system-grants?scopeId=${encodeURIComponent(input.scopeId)}`, {
        method: 'GET',
        headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
      }),
    );
  }

  /**
   * #2446: the roles the deployment serving `scopeId` stores for `tenantId` there, and the role keys
   * seated there (`/internal/role-state`): what its reconcile judges a role set against. `'predates'`
   * on a 404, the deployment's own proof it has no such route, and on its 501, which a vertical-host
   * carrying the route answers when its scope host predates `roleStateLocal`. Either is a deployment
   * built before the read, which a promote counts rather than refuses on, since the promote that
   * upgrades it is judged by it. Every other failure throws, as does a wrong-shaped answer.
   */
  async roleState(input: { tenantId: TenantId; scopeId: ScopeId }): Promise<RoleState | 'predates'> {
    const verb = 'role-state';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const q = new URLSearchParams({ tenantId: input.tenantId, scopeId: input.scopeId });
    const answer = await this.routeAnswer(verb, { legacy501: true, lost: 'nothing was changed; the read is safe to repeat.' }, () =>
      this.options.fetch(`${base}/internal/role-state?${q}`, {
        method: 'GET',
        headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
      }),
    );
    if (answer === PREDATES) return 'predates';
    const parsed = roleStateWire.safeParse(answer);
    if (!parsed.success) throw new ControlPlaneError(502, `app answered ${verb} with an unexpected shape for scope ${input.scopeId}.`);
    return parsed.data;
  }

  /**
   * The read half of the peer kill switch's status (#1706): every peer the deployment
   * serving this scope holds or has held grants for, and where each stands. Mirrors
   * `peerSwitch`'s seam and `systemGrantsStatus`'s skew rule exactly — a 404 is the
   * deployment's own proof it predates this read and becomes a 501 that says to redeploy; a
   * truncated, unreadable, HTML or wrong-shaped 200 is not that proof and surfaces as the 502
   * it is.
   */
  async peerGrantsStatus(input: { scopeId: ScopeId }): Promise<PeerGrantsEntry[]> {
    const verb = 'peer-grants';
    const lost = `the peer status of scope ${input.scopeId} could not be read. Nothing was changed; retry the read.`;
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const rule = {
      legacy501: false,
      lost,
      predates:
        `the deployment serving scope ${input.scopeId} predates the peer switch's status read (#1706) — ` +
        `redeploy the app, then retry.`,
      shape: `app answered ${verb} with an unexpected shape for scope ${input.scopeId}.`,
    };
    return this.parsedAnswer(verb, rule, peerGrantsEntry.array(), () =>
      this.options.fetch(`${base}/internal/peer-grants?scopeId=${encodeURIComponent(input.scopeId)}`, {
        method: 'GET',
        headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
      }),
    );
  }

  /**
   * Move one PEER's kill switch in the deployment serving the scope (#1706) — the far end
   * of `revokeFromPeer` / `restoreToPeer` for a hosted scope, whose `vertical:<slug>` grants
   * live there and nowhere the shared control plane can reach.
   *
   * The seam, the skew rule and the honesty rule are `systemSwitch`'s, for the same reasons:
   * a **404** (no such route) is the deployment's own proof that it
   * predates this route and therefore cannot have switched anything — the route itself
   * answers a peer the scope holds nothing for with a 200 `held: false`, never a 404.
   * Everything else, a truncated or unreadable 200 included (#2010), surfaces as the failure
   * it is, because the request may have landed and the switch may have moved before the
   * answer was lost.
   */
  async peerSwitch(input: {
    scopeId: ScopeId;
    vertical: string;
    to: 'on' | 'off';
    /** #2030: the platform holds a live tenant-level grant for the peer — see the route's body. */
    tenantHeld?: boolean;
    /** #2045: the switch call's fence — see the route's body. */
    fence?: string;
  }): Promise<PeerSwitchOutcome> {
    const verb = 'peer-switch';
    const lost =
      `the switch for peer '${input.vertical}' on scope ${input.scopeId} may or may not have moved. ` +
      `Confirm its position (read the scope's peer status) before retrying.`;
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const rule = {
      legacy501: false,
      lost,
      predates:
        `the deployment serving scope ${input.scopeId} predates the peer kill switch (#1706) — ` +
        `redeploy the app, then retry. Nothing was switched.`,
      shape: `app answered ${verb} with an unexpected shape — ${lost}`,
    };
    // #2089: a switch call is audited intent-then-outcome, and the settle waits out this deadline.
    return withDeadline(verb, AUDITED_CALL_DEADLINE_MS, (signal) =>
      this.parsedAnswer(verb, rule, peerSwitchOutcome, () =>
        this.options.fetch(`${base}/internal/peer-switch`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
          body: JSON.stringify(input),
          signal,
        }),
      ),
    );
  }

  /**
   * A preview's own client at a team auth-server (#1704, `@substrat-run/contracts`'
   * `preview-client.ts`): does the parent sign in at THIS issuer, mint the preview a client
   * here, delete the preview's clients. Addressed to the ISSUER's deployment (this client),
   * never the preview's.
   *
   * The skew rule is `routeAnswer`'s with `legacy501`: a deployment built before these
   * routes answers its `/internal/*` fallback — a JSON **501** on the auth-server — or a
   * **404**. Both are the deployment's own proof it cannot have acted,
   * and become a 501 that says to redeploy the auth server. The caller must never read that
   * as "the parent does not sign in here". A truncated or unreadable 200 (#2010) and a 200 of
   * the wrong shape are not that proof and surface as a 502: a mint or a retire may have run.
   * A refusal (403 another tenant's issuer, 409 a parent it does not claim) passes through
   * verbatim.
   *
   * The mint's answer carries a client SECRET. It is returned to the caller and nothing here
   * keeps, logs or quotes it: no error message on this path includes a response body that
   * could hold one.
   */
  async checkPreviewClient(input: PreviewClientCheck): Promise<PreviewClientClaim> {
    return this.previewClientCall('POST', `${PREVIEW_CLIENT_PATH}/check`, input, previewClientClaim, 'preview-client check', input.scopeId);
  }

  async mintPreviewClient(input: PreviewClientMint): Promise<MintedPreviewClient> {
    return this.previewClientCall('POST', PREVIEW_CLIENT_PATH, input, mintedPreviewClient, 'preview-client mint', input.scopeId);
  }

  async retirePreviewClients(input: PreviewClientRetire): Promise<RetiredPreviewClients> {
    return this.previewClientCall('DELETE', PREVIEW_CLIENT_PATH, input, retiredPreviewClients, 'preview-client retire', input.scopeId);
  }

  /**
   * A MANAGED tenant's sign-in client at its manager's team auth-server (#3202, D-72, #3261,
   * `@substrat-run/contracts`' `managed-client.ts`): ensure it (every answer carries a secret), or
   * remove it with the tenant's place and redirect record there. Addressed to the ISSUER's
   * deployment, under the same skew rule as the preview-client verbs: a deployment built before
   * them is a 501 saying to redeploy the auth server, never "nothing to remove".
   */
  async ensureManagedClient(input: ManagedClientEnsure): Promise<EnsuredManagedClient> {
    return this.previewClientCall('POST', MANAGED_CLIENT_PATH, input, ensuredManagedClient, 'managed-client ensure', input.scopeId, 'managed clients (#3261)');
  }

  /** Pause the client while its app is archived, or resume it (D-94). */
  async pauseManagedClient(input: ManagedClientPause): Promise<PausedManagedClient> {
    return this.previewClientCall('PATCH', MANAGED_CLIENT_PATH, input, pausedManagedClient, 'managed-client pause', input.scopeId, 'paused clients (D-94)');
  }

  async removeManagedClient(input: ManagedClientRemove): Promise<RemovedManagedClient> {
    return this.previewClientCall('DELETE', MANAGED_CLIENT_PATH, input, removedManagedClient, 'managed-client remove', input.scopeId, 'managed clients (#3261)');
  }

  /**
   * The STUDIO'S sign-in client for one tenant at the issuer its people sign in at (D-94,
   * `@substrat-run/contracts`' `managed-client.ts`): ensure it (every answer carries a secret), or
   * remove it. Addressed to the issuer's deployment under the same skew rule as the managed client's
   * verbs: a deployment built before them is a 501 saying to redeploy the auth server.
   */
  async ensureStudioClient(input: StudioClientEnsure): Promise<EnsuredManagedClient> {
    return this.previewClientCall('POST', STUDIO_CLIENT_PATH, input, ensuredManagedClient, 'studio-client ensure', input.scopeId, 'studio clients (D-94)');
  }

  async removeStudioClient(input: StudioClientRemove): Promise<RemovedStudioClient> {
    return this.previewClientCall('DELETE', STUDIO_CLIENT_PATH, input, removedStudioClient, 'studio-client remove', input.scopeId, 'studio clients (D-94)');
  }

  /**
   * An APP's machine client at the team auth-server it signs in at (#3134, `@substrat-run/contracts`'
   * `machine-client.ts`): ensure it, or remove it. Addressed to the issuer's deployment under the same
   * skew rule as the verbs above: a deployment built before them is a 501 saying to redeploy the auth
   * server. An ensure's answer may carry the client's SECRET; it is returned to the caller and nothing
   * here keeps, logs or quotes it.
   */
  async ensureMachineClient(input: MachineClientEnsure): Promise<EnsuredMachineClient> {
    return this.previewClientCall('POST', MACHINE_CLIENT_PATH, input, ensuredMachineClient, 'machine-client ensure', input.scopeId, 'machine clients (#3134)');
  }

  /** Pause the app's machine client while the app is suspended, or resume it (#3134). */
  async pauseMachineClient(input: MachineClientPause): Promise<PausedMachineClient> {
    return this.previewClientCall('PATCH', MACHINE_CLIENT_PATH, input, pausedMachineClient, 'machine-client pause', input.scopeId, 'paused machine clients (#3134)');
  }

  async removeMachineClient(input: MachineClientRemove): Promise<RemovedMachineClient> {
    return this.previewClientCall('DELETE', MACHINE_CLIENT_PATH, input, removedMachineClient, 'machine-client remove', input.scopeId, 'machine clients (#3134)');
  }

  /**
   * Taking an ISSUER back to an earlier point of its own data (contracts' `issuer-rewind.ts`), under the
   * skew rule of the verbs above. Only the staff routes in `api.ts` call these; `issuer-rewind.ts` is the order.
   */
  async issuerRewindState(at: IssuerRewindAddress): Promise<IssuerRewindState> {
    return this.issuerRewindCall('GET', '', at, issuerRewindState, 'read');
  }
  async checkIssuerRewind(input: IssuerRewindCheck): Promise<IssuerPoint> {
    return this.issuerRewindCall('POST', '/check', input, issuerPoint, 'check');
  }
  async takeIssuerPoint(input: IssuerPointTake): Promise<IssuerPoint> {
    return this.issuerRewindCall('POST', '/point', input, issuerPoint, 'point');
  }
  async startIssuerRewind(input: IssuerRewindStart): Promise<IssuerRewindStarted> {
    return this.issuerRewindCall('POST', '/start', input, issuerRewindStarted, 'start');
  }
  async settleIssuerRewind(input: IssuerRewindSettle): Promise<IssuerRewindSettled> {
    return this.issuerRewindCall('POST', '/settle', input, issuerRewindSettled, 'settle');
  }
  async endIssuerRewind(input: IssuerRewindEnd): Promise<IssuerRewindEnded> {
    return this.issuerRewindCall('POST', '/end-everything', input, issuerRewindEnded, 'end');
  }

  private async issuerRewindCall<T>(
    method: 'GET' | 'POST',
    path: string,
    { tenantId, scopeId, ...rest }: IssuerRewindAddress & Record<string, unknown>,
    schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
    verb: string,
  ): Promise<T> {
    const query = method === 'GET' ? `?${new URLSearchParams({ tenantId, scopeId })}` : '';
    return this.previewClientCall(
      method, `${ISSUER_REWIND_PATH}${path}${query}`, method === 'GET' ? undefined : { tenantId, scopeId, ...rest },
      schema, `issuer-rewind ${verb}`, scopeId, 'going back to an earlier point',
    );
  }

  private async previewClientCall<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body: unknown,
    schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
    verb: string,
    issuerScopeId: ScopeId,
    feature = 'preview clients (#1704)',
  ): Promise<T> {
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const rule = {
      legacy501: true,
      lost: `the auth server serving scope ${issuerScopeId} may or may not have acted on it.`,
      predates:
        `the auth server serving scope ${issuerScopeId} predates ${feature} — redeploy it, ` +
        `then re-run. Nothing was changed there.`,
      shape: `auth server answered ${verb} with an unexpected shape for scope ${issuerScopeId}.`,
    };
    return withDeadline(verb, AUDITED_CALL_DEADLINE_MS, (signal) =>
      this.parsedAnswer(verb, rule, schema, () =>
        this.options.fetch(`${base}${path}`, {
          method,
          headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
          body: JSON.stringify(body),
          signal,
        }),
      ),
    );
  }

  /** Journal a platform-request outcome back in the vertical after the platform ran it. */
  async settlePlatformRequest(
    tenantId: TenantId,
    scopeId: ScopeId,
    id: PlatformRequestId,
    outcome: {
      status: PlatformRequestStatus;
      result?: unknown;
      lastError?: string | null;
      failure?: PlatformRequestFailure | null;
      /**
       * #2102: written into the scope with the settle. A vertical-host too old to know the field
       * drops it and settles the row anyway — the outcome stays readable on the intent.
       */
      event?: PlatformOutcomeEvent | null;
    },
  ): Promise<void> {
    await this.postInternal<unknown>(
      '/internal/platform-requests/settle',
      { tenantId, scopeId, id, ...outcome },
      'settle-platform-request',
    );
  }

  /**
   * #3365: ask the scope to route the deliveries a full room left due, into the room the drain's
   * settles just made. `null` from a deployment that predates the route (a 404 from its catch-all,
   * a 501 from a host without the method): the drain carries on, and the next pass routes them.
   */
  async routeDueDeliveries(tenantId: TenantId, scopeId: ScopeId): Promise<{ routed: number; awaitingRoom: number } | null> {
    try {
      return await this.postInternal<{ routed: number; awaitingRoom: number }>(
        '/internal/platform-requests/route-due',
        { tenantId, scopeId },
        'route-due-deliveries',
      );
    } catch (err) {
      if (err instanceof ControlPlaneError && (err.status === 404 || err.status === 501)) return null;
      throw err;
    }
  }

  /** #3365: re-drive a `failed` connector intent. `moved` is false when it was not (or no longer) failed. */
  async retryPlatformRequest(tenantId: TenantId, scopeId: ScopeId, id: PlatformRequestId): Promise<{ moved: boolean }> {
    return this.postInternal<{ moved: boolean }>('/internal/platform-requests/retry', { tenantId, scopeId, id }, 'retry-platform-request');
  }

  /**
   * #3474: the app's delivery-broker dead letter for one tenant, raw: the caller passes the answer
   * through `deadLetterView`, which is where the content rule is applied. `content` is the control
   * plane's decision. Null when the deployment runs no broker (404). #3639: `environment` names a
   * named environment's broker, and only then does the request carry it, so production's read is
   * what it was and a deployment from before refuses a named one rather than answering production's.
   */
  async brokerDeadLetters(tenantId: TenantId, query: BrokerDeadLettersQuery, content: boolean, environment?: string): Promise<unknown | null> {
    try {
      return await this.postInternal<unknown>(
        BROKER_DEAD_LETTERS_PATH,
        { tenantId, ...(environment ? { environment } : {}), ...query, content },
        'broker-dead-letters',
      );
    } catch (err) {
      if (err instanceof ControlPlaneError && err.status === 404) return null;
      throw err;
    }
  }

  /**
   * #3877: the app's delivery-broker queue for one tenant, raw: the caller passes it through
   * `queueView`, where the content rule is applied. Null when the deployment runs no broker (404).
   * `environment` as `brokerDeadLetters`'.
   */
  async brokerQueue(tenantId: TenantId, query: BrokerQueueQuery, content: boolean, environment?: string): Promise<unknown | null> {
    try {
      return await this.postInternal<unknown>(
        BROKER_QUEUE_PATH,
        { tenantId, ...(environment ? { environment } : {}), ...query, content },
        'broker-queue',
      );
    } catch (err) {
      if (err instanceof ControlPlaneError && err.status === 404) return null;
      throw err;
    }
  }

  /**
   * #3877: one move on the broker's queue: a receiver's pause ended now, or a waiting message made due
   * now. Null when the deployment runs no broker (404). `environment` as `brokerDeadLetters`'.
   */
  async moveBrokerQueue(
    tenantId: TenantId,
    move: { verb: 'resume'; target: BrokerResumeTarget } | { verb: 'send-now'; target: BrokerSendNowTarget },
    environment?: string,
  ): Promise<BrokerQueueMoveAnswer | null> {
    const path = move.verb === 'resume' ? BROKER_RECEIVER_RESUME_PATH : BROKER_SEND_NOW_PATH;
    try {
      return brokerQueueMoveAnswer.parse(
        await this.postInternal<unknown>(path, { tenantId, ...(environment ? { environment } : {}), ...move.target }, `broker-queue-${move.verb}`),
      );
    } catch (err) {
      if (err instanceof ControlPlaneError && err.status === 404) return null;
      throw err;
    }
  }

  /** #3474: resend or discard one broker dead letter. Null when the deployment runs no broker (404). #3639: `environment` as `brokerDeadLetters`'. */
  async moveBrokerDeadLetter(
    tenantId: TenantId,
    verb: 'resend' | 'discard',
    target: BrokerDeadLetterTarget,
    environment?: string,
  ): Promise<BrokerDeadLetterActionAnswer | null> {
    const path = verb === 'resend' ? BROKER_DEAD_LETTER_RESEND_PATH : BROKER_DEAD_LETTER_DISCARD_PATH;
    try {
      return brokerDeadLetterActionAnswer.parse(
        await this.postInternal<unknown>(path, { tenantId, ...(environment ? { environment } : {}), ...target }, `broker-dead-letter-${verb}`),
      );
    } catch (err) {
      if (err instanceof ControlPlaneError && err.status === 404) return null;
      throw err;
    }
  }

  /** #3365: re-drive a dead-lettered executor delivery. `moved` is false when it was not (or no longer) dead. */
  async retryExecutorDelivery(tenantId: TenantId, scopeId: ScopeId, eventId: string, executorId: string): Promise<{ moved: boolean }> {
    return this.postInternal<{ moved: boolean }>(
      '/internal/executor-deliveries/retry',
      { tenantId, scopeId, eventId, executorId },
      'retry-executor-delivery',
    );
  }

  /**
   * Copy one scope's data into a fresh sibling scope DO, inside the vertical's own
   * deployment (§9's data half). The platform names source and destination; the bytes
   * never cross the boundary — the response is a table count, not a dump. The
   * directory half (provenance row, activation, version bind) is the caller's job.
   */
  async snapshotScope(input: {
    sourceScopeId: ScopeId;
    newScopeId: ScopeId;
    /** #2016: the tenant snapshotted for — the source must be its, and the copy records it.
     *  Required (#2035): a load that names no tenant could leave a copy with no tenant record. */
    tenantId: TenantId;
  }): Promise<{ tables: number; skippedObjects?: string[] }> {
    // `skippedObjects`: a copy goes ahead past a trigger that writes, and the app names each it left out.
    return this.postInternal<{ tables: number; skippedObjects?: string[] }>('/internal/snapshot', input, 'snapshot');
  }

  /**
   * Wipe a reaped fork's storage (§9's reap half). The platform calls this before
   * deleting the directory row — same storage-before-row ordering as the in-process
   * deleteSnapshot, so a crash between the two converges on retry. The fork-only
   * refusal lives with the directory record, on the platform's side.
   */
  async deleteScope(input: { tenantId: TenantId; scopeId: ScopeId }, opts: { deadlineMs?: number } = {}): Promise<void> {
    await this.postInternal<unknown>('/internal/delete-scope', input, 'delete-scope', opts.deadlineMs);
  }

  /** D-84: the calls for a plugin inside this app. Each is safe to repeat, and given up after `AUDITED_CALL_DEADLINE_MS`. */
  async provisionPlugin(at: PluginAt, installed: PluginInstalled, opts: { version?: string; existing?: true }): Promise<void> {
    await this.postInternal<unknown>('/internal/plugins/provision', { ...installed, ...at, ...opts }, 'plugins/provision', AUDITED_CALL_DEADLINE_MS);
  }
  async pluginState(at: PluginAt): Promise<PluginHeld> {
    return pluginHeld.parse(await this.getInternal<unknown>(`/internal/plugins/state?scopeId=${encodeURIComponent(at.scopeId)}&plugin=${encodeURIComponent(at.plugin)}`, AUDITED_CALL_DEADLINE_MS));
  }
  async removePlugin(at: PluginAt): Promise<{ marker?: PluginMarker }> {
    const answer = await this.postInternal<{ marker?: unknown }>('/internal/plugins/remove', at, 'plugins/remove', AUDITED_CALL_DEADLINE_MS);
    return answer.marker === undefined ? {} : { marker: pluginMarker.parse(answer.marker) };
  }
  /** Its data, whole, and the version of the plugin that read it. An app from before copies of a plugin refuses by name. */
  async exportPlugin(at: PluginAt): Promise<{ version: string; tables: ScopeDumpTable[] }> {
    const answer = await this.postInternal<{ version: string; tables: ScopeDumpTable[] }>('/internal/plugins/export', at, 'plugins/export', AUDITED_CALL_DEADLINE_MS).catch((e: unknown) => {
      if (e instanceof ControlPlaneError && (isRouteMiss(e) || e.status === 405)) throw new ControlPlaneError(409, 'the release of the app that runs is from before copies of a plugin: release it again with current @substrat-run packages');
      throw e;
    });
    return { version: z.string().min(1).parse(answer.version), tables: carriedWhole(answer.tables) };
  }
  /** Replace its data with a copy's, where its store is still as `expect` says. It answers nobody until it is provisioned again. */
  async restorePlugin(at: PluginAt, tables: ScopeDumpTable[], sourceScopeId: string, expect: PluginMarker): Promise<void> {
    await this.postInternal<unknown>('/internal/plugins/restore', { ...at, sourceScopeId, expect, tables: jsonTables(tables) }, 'plugins/restore', AUDITED_CALL_DEADLINE_MS);
  }
  async deletePluginScope(at: PluginAt): Promise<void> {
    await this.postInternal<unknown>('/internal/plugins/delete-scope', at, 'plugins/delete-scope', AUDITED_CALL_DEADLINE_MS);
  }

  /**
   * K-63 (#3624): ask this dependent's door to remove a person its master erased, in one scope:
   * their login and seat rows, the roles seated for them and their logins' bindings. Parsed, not
   * trusted: an answer that is not the door's is the dependent not reached. A deployment pushed
   * before the route existed answers 404, which is not reached either.
   */
  async erasePerson(input: PersonErasureRequest): Promise<PersonErasure> {
    // Bounded: a door that never answers is not reached (504), and stays owed, rather than stalling
    // every dependent after it and the scheduled pass.
    return personErasure.parse(await this.postInternal<unknown>('/internal/people/erase', input, 'people-erase', AUDITED_CALL_DEADLINE_MS));
  }

  /**
   * K-67: the logins (`sub`s) this deployment's identity directory binds to a person in one scope,
   * which an erasure turns into the store actors the router signed for them. Parsed, not trusted. A
   * deployment pushed before the route existed answers 404, said as what it is and what fixes it.
   */
  async personLogins(input: PersonLoginsRequest): Promise<string[]> {
    const answer = await this.postInternal<unknown>('/internal/people/logins', input, 'people-logins', AUDITED_CALL_DEADLINE_MS).catch((err: unknown) => {
      if (err instanceof ControlPlaneError && err.status === 404) {
        throw new ControlPlaneError(501, `scope ${input.scopeId}'s deployment predates reading a person's logins — push the app again and retry`);
      }
      throw err;
    });
    return personLogins.parse(answer).subs;
  }

  /**
   * D-94: ask this deployment to answer a PLATFORM contract it offers (`@substrat/…`), in one scope.
   * The door runs the operation the module's offer names for `member`, as that module's system
   * principal, which holds the operation's keys because the offer seated them at provision. The
   * platform is the caller, so nothing is bound. A deployment pushed before the door answers 404,
   * said as what it is and what fixes it.
   */
  async answerPlatformContract(input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    contract: string;
    member: string;
    operation: string;
    input: unknown;
  }): Promise<unknown> {
    const answer = await this.postInternal<{ result: unknown }>(
      '/internal/platform-contract',
      input,
      'platform-contract',
      AUDITED_CALL_DEADLINE_MS,
    ).catch((err: unknown) => {
      if (err instanceof ControlPlaneError && err.status === 404) {
        throw new ControlPlaneError(501, `scope ${input.scopeId}'s deployment predates answering a platform contract — push the app again and retry`);
      }
      throw err;
    });
    return answer.result;
  }

  /** Scope-side erasure in this exact script; no key is destroyed by this verb. `inside`: in a plugin's scope, not the app's. */
  async redactSubject(scopeId: ScopeId, subjectId: string, { inside, deadlineMs }: { deadlineMs?: number; inside?: PluginAt } = {}): Promise<SubjectRedactionCounts> {
    const answer = inside
      ? await this.postInternal<SubjectRedactionCounts>('/internal/plugins/redact-subject', { ...inside, subjectId }, 'plugins/redact-subject', deadlineMs)
      : await this.postInternal<SubjectRedactionCounts>('/internal/redact-subject', { scopeId, subjectId }, 'redact-subject', deadlineMs);
    if (!answer || typeof answer.events !== 'number' || typeof answer.intents !== 'number' ||
        typeof answer.jobRuns !== 'number' || !Array.isArray(answer.intentIds) ||
        typeof answer.idempotencyResults !== 'number' || !answer.vertical) {
      throw new ControlPlaneError(502, `script answered redact-subject incompletely for scope ${scopeId}`);
    }
    return answer;
  }

  /**
   * One page of what a scope in this script holds about one data subject (D-74). Scope bytes cross
   * the boundary, as `exportScope`'s do; the control-plane route in front of it is the gate and the
   * audit. Parsed, not trusted: a deployment's answer is held to the page's shape. `inside`: of a plugin's scope.
   */
  async readSubject(scopeId: ScopeId, subjectId: string, page?: SubjectReadRequest, inside?: PluginAt): Promise<SubjectReadPage> {
    const answer = await this.postInternal<unknown>(
      inside ? '/internal/plugins/read-subject' : '/internal/read-subject',
      { ...(inside ?? { scopeId }), subjectId, ...(page?.cursor ? { cursor: page.cursor } : {}), ...(page?.limit ? { limit: page.limit } : {}) },
      'read-subject',
    ).catch((err: unknown) => {
      // A deployment pushed before the read existed has no route for it, which is not "nobody
      // by that id": say what it is, and what fixes it.
      if (err instanceof ControlPlaneError && err.status === 404) {
        throw new ControlPlaneError(501, `scope ${scopeId}'s deployment predates subject access — push the app again and retry`);
      }
      throw err;
    });
    const parsed = subjectReadPage.safeParse(answer);
    if (!parsed.success) throw new ControlPlaneError(502, `script answered read-subject in an unexpected shape for scope ${scopeId}`);
    return parsed.data;
  }

  /**
   * The scope's full dump — the ONE verb here that deliberately moves scope bytes
   * across the boundary, for the governed `scope pull` (§8). The control-plane route
   * in front of it is the gate: staff-only, audited, masked by default, jurisdiction-
   * checked. Everything else on this surface stays byte-free by design.
   */
  async exportScope(scopeId: ScopeId): Promise<ScopeDumpTable[]> {
    return exportWithObjects(
      this,
      scopeId,
      async () => carriedWhole(await this.getInternal<ScopeDumpTable[]>(`/internal/export?scopeId=${encodeURIComponent(scopeId)}`)),
      (tables) => tables,
      (_, tables) => tables,
    );
  }


  /**
   * `exportScope` with the store's load stamp (#1722), read by the vertical in the same call as
   * the dump and handed over in a header: what a carry's fenced wipe of the copy it leaves
   * expects. Null from a deployment that predates the stamp, which cannot fence a wipe either.
   * A store nothing has stamped is stamped by this read.
   */
  async exportScopeStamped(
    scopeId: ScopeId,
  ): Promise<{ tables: ScopeDumpTable[]; loadStamp: string | null; revision: string | null }> {
    const path = `/internal/export?scopeId=${encodeURIComponent(scopeId)}&stamp=1`;
    const once = async () => {
      const res = await this.getInternalResponse(path);
      const loadStamp = res.headers.get(LOAD_STAMP_HEADER) || null;
      const revision = res.headers.get(WRITE_REVISION_HEADER) || null;
      return { tables: carriedWhole(await this.parseInternal<ScopeDumpTable[]>('introspection', path, res)), loadStamp, revision };
    };
    return exportWithObjects(this, scopeId, once, (r) => r.tables, (r, tables) => ({ ...r, tables }));
  }

  /**
   * The write half of `exportScope` — load a dump into one existing scope in this
   * deployment (drop-then-replay), for the governed restore/backout. The control-plane
   * route in front is the gate and the auditor, exactly as with the export.
   *
   * `tenantId` rides along so the vertical can RE-PROJECT its own role definitions
   * after the import (projectRolesLocal): a dump from a CP-full world carries tuples
   * but no role definitions, and without the repair every check denies while /me
   * still names the role. A vertical that predates the field ignores it.
   */
  async restoreScope(
    tenantId: TenantId,
    scopeId: ScopeId,
    /** The dump, or (#2450) the stage it was loaded into here a page at a time (`transferScope`). */
    tables: ScopeDumpTable[] | StagedDump,
    /** #1742: the recorded-off modules, switched off on THIS scope in the restore's own event.
     *  #1869: `sourceScopeId`, the scope the tables were captured from, so the vertical re-points
     *  exactly that scope's grants, and `exact` when the platform exported them itself. A
     *  vertical that predates the fields ignores them. #1722: `loadStamp`, the stamp a carry
     *  leaves on the copy it lands, which a later fenced wipe of that copy expects, and `expect`,
     *  the marker the carry read here (`loadMarker`): the load is refused if the store moved since.
     *  #2005: `markCopy` — the directory's classification of this scope, sent when it is not
     *  primary, so the vertical marks it a copy in its own storage (and refuses a primary one).
     *  A vertical that predates the field ignores it. */
    opts?: {
      switchedOff?: ModuleId[];
      tenantHeld?: ModuleId[];
      /** #2029: the recorded-off peers, and those held only by a tenant grant (#2030). */
      switchedOffPeers?: string[];
      tenantHeldPeers?: string[];
      switchFences?: Record<string, string>;
      sourceScopeId?: ScopeId;
      exact?: boolean;
      loadStamp?: string;
      /** The move the load is for: the store takes no call until it is opened by that name (`MoveAwaits`). */
      awaits?: string;
      expect?: LoadMarker;
      markCopy?: ScopeLineage;
      /** #1722: the copy move's lease, carried to the store; a load after `notAfter` is refused. */
      fence?: CopyRestoreFence;
      /** #5260: the platform carries the scope's attachment text after the load (`takeAttachmentText`),
       *  so the load queues no extraction for its attachments. A deployment built before it ignores it. */
      carriesAttachmentText?: boolean;
      /** The subjects the directory has erased in this scope or the dump's source. The deployment owes
       *  them before the load and erases each again before the scope serves; it answers `erasuresOwed`.
       *  A deployment built before it ignores the field and answers none. */
      owedErasures?: readonly string[];
      /** A person's way past the deployment's schema guard (`loadSchemaLoss`). A deployment built before it ignores it. */
      acceptSchemaLoss?: { reason: string };
    },
  ): Promise<{
    tables: number;
    switchedOff?: SwitchedOffInUnit[];
    moduleObjects: ModuleObjectsRecord;
    /** What the deployment's load let through under `acceptSchemaLoss`, and why. */
    schemaRecord?: SchemaRecordWire;
    /** Present when the deployment took `owedErasures`: how many it was sent. */
    erasuresOwed?: number;
    /** How many of them the load had brought anything back of, erased again before the scope served. */
    erasuresReapplied?: number;
    /** Erasing them again failed: the scope answers no call until it is done. */
    erasureIncomplete?: true;
    /** Why, as the error's code or class: for the ops row, never shown to a caller. */
    erasureFailure?: string;
  }> {
    // `exact` vouches for a named source; the vertical refuses it without one, so say so here.
    if (opts?.exact && !opts.sourceScopeId) {
      throw substratError('validation_failed', 'restore: `exact` needs `sourceScopeId`, the scope the dump came from');
    }
    const staged = !Array.isArray(tables);
    const sent = staged ? [] : loadable(tables);
    // A list longer than one restore body carries goes ahead in pages, staged under one id the restore
    // names. A deployment that cannot stage takes none of it, and answers no `erasuresOwed`: the
    // platform then erases each subject after the load (`finishOwedOnOlderDeployment`).
    const owed = await this.owedErasureFields(tenantId, scopeId, opts?.owedErasures);
    const answer = await sendLoad(sent, () => this.postInternal<{
      tables: number;
      switchedOff?: unknown;
      moduleObjects?: unknown;
      schemaRecord?: unknown;
      erasuresOwed?: unknown;
      erasuresReapplied?: unknown;
      erasureIncomplete?: unknown;
      erasureFailure?: unknown;
    }>(
      staged ? '/internal/restore-staged' : '/internal/restore',
      {
        tenantId,
        scopeId,
        ...(staged ? { stageId: tables.stageId } : { tables: sent }),
        ...(opts?.switchedOff ? { switchedOff: opts.switchedOff } : {}),
        ...(opts?.tenantHeld ? { tenantHeld: opts.tenantHeld } : {}),
        ...(opts?.switchedOffPeers ? { switchedOffPeers: opts.switchedOffPeers } : {}),
        ...(opts?.tenantHeldPeers ? { tenantHeldPeers: opts.tenantHeldPeers } : {}),
        ...(opts?.switchFences ? { switchFences: opts.switchFences } : {}),
        ...(opts?.sourceScopeId ? { sourceScopeId: opts.sourceScopeId } : {}),
        ...(opts?.exact ? { exact: true } : {}),
        ...(opts?.loadStamp ? { loadStamp: opts.loadStamp } : {}),
        ...(opts?.awaits ? { awaits: opts.awaits } : {}),
        ...(opts?.expect ? { expect: { ...fenceOf(opts.expect), ...(opts.expect.awaits !== undefined ? { awaits: opts.expect.awaits } : {}) } } : {}),
        ...(opts?.markCopy ? { markCopy: opts.markCopy } : {}),
        ...(opts?.fence ? { fence: opts.fence } : {}),
        ...(opts?.carriesAttachmentText ? { carriesAttachmentText: true } : {}),
        ...(opts?.acceptSchemaLoss ? { acceptSchemaLoss: opts.acceptSchemaLoss } : {}),
        ...owed,
      },
      'restore',
    ));
    const { tables: count, switchedOff, moduleObjects } = answer;
    // #2820: a deployment that does not say put none back (one from before objects were carried).
    const objects = moduleObjectsRecord.safeParse(moduleObjects);
    const count0 = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
    return {
      tables: count,
      ...switchedOffFrom(switchedOff),
      moduleObjects: objects.success ? objects.data : MODULE_OBJECTS_NOT_CARRIED,
      ...schemaRecordOf(answer.schemaRecord),
      ...(count0(answer.erasuresOwed) ? { erasuresOwed: answer.erasuresOwed } : {}),
      ...(count0(answer.erasuresReapplied) ? { erasuresReapplied: answer.erasuresReapplied } : {}),
      ...(answer.erasureIncomplete === true ? { erasureIncomplete: true as const } : {}),
      ...(answer.erasureIncomplete === true && typeof answer.erasureFailure === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(answer.erasureFailure)
        ? { erasureFailure: answer.erasureFailure }
        : {}),
    };
  }

  /**
   * The restore body's owed-erasure fields for `subjects`: the list itself when it fits one body
   * (`OWED_ERASURE_STAGE_MAX`), else the id of a stage its pages were sent to first
   * (`/internal/owe-erasures`). None when there are none, or when the deployment predates staging.
   */
  private async owedErasureFields(
    tenantId: TenantId,
    scopeId: ScopeId,
    subjects: readonly string[] | undefined,
  ): Promise<{ owedErasures?: readonly string[]; owedStage?: string }> {
    if (!subjects || subjects.length === 0) return {};
    if (subjects.length <= OWED_ERASURE_STAGE_MAX) return { owedErasures: subjects };
    const stageId = ulid();
    for (let i = 0; i < subjects.length; i += OWED_ERASURE_STAGE_MAX) {
      const page = subjects.slice(i, i + OWED_ERASURE_STAGE_MAX);
      const answer = await this.routeAnswer('owe-erasures', FENCED, () =>
        this.postRaw('/internal/owe-erasures', { tenantId, scopeId, stageId, subjects: page }));
      if (answer === PREDATES) return {};
    }
    return { owedStage: stageId };
  }

  /**
   * One page of the export (#2450): `exportScopeStamped` a page at a time with `stamp`, and
   * `exportScope` without. `'predates'` from a deployment built before the paged verbs (a 404, or
   * its own 501), which exports whole.
   */
  async exportScopePage(
    scopeId: ScopeId,
    cursor: string | null,
    /**
     * `capture`: a copy's id, for a copy that catches up on writes (`exportScopeChanges`).
     * `sample` (#3232): a sampled copy's plan, `{ rows }` on its first page and the floors that page
     * answered after. A deployment that predates samples answers a page without `sample`.
     */
    opts: { stamp?: boolean; capture?: string; sample?: ScopeDumpSample } = {},
  ): Promise<ScopeDumpPage | 'predates'> {
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const query =
      `scopeId=${encodeURIComponent(scopeId)}${opts.stamp ? '&stamp=1' : ''}` +
      (opts.capture === undefined ? '' : `&capture=${encodeURIComponent(opts.capture)}`) +
      (opts.sample === undefined ? '' : `&sample=${encodeURIComponent(JSON.stringify(opts.sample))}`) +
      (cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`);
    const answer = await withDeadline('export-page', PAGE_CALL_DEADLINE_MS, (signal) =>
      this.routeAnswer('export-page', FENCED, () =>
        this.options.fetch(`${base}/internal/export-page?${query}`, {
          headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
          signal,
        }),
      ));
    if (answer === PREDATES) return 'predates';
    const page = scopeDumpPage.safeParse(answer);
    if (!page.success) throw new ControlPlaneError(502, 'export-page: the app answered something that is not a dump page');
    // A page from an app between the paged export (#2450) and carried objects (#2820): every
    // fragment gets them, and a stage refuses a page whose objects differ from an earlier one's.
    return { ...page.data, tables: await withDumpObjects(this, scopeId, carriedWhole(page.data.tables)) };
  }

  /**
   * Stage one page of a dump into `scopeId` here (#2450), for a `restoreScope` of the stage.
   * `'predates'` from a deployment that restores only whole. A page already staged answers
   * `staged: false`, so a retry is harmless.
   */
  async stageScopePage(
    scopeId: ScopeId,
    stageId: string,
    seq: number,
    tables: ScopeDumpPageTable[],
  ): Promise<{ staged: boolean } | 'predates'> {
    const sent = loadable(tables);
    const answer = await sendLoad(sent, () => withDeadline('stage', PAGE_CALL_DEADLINE_MS, (signal) =>
      this.routeAnswer('stage', FENCED, () => this.postRaw('/internal/stage', { scopeId, stageId, seq, tables: sent }, signal))));
    if (answer === PREDATES) return 'predates';
    return { staged: (answer as { staged?: unknown } | null)?.staged === true };
  }

  /**
   * One page of the attachment text `scopeId` holds (#5260), after `after` (an attachment id), each row
   * naming the digest of the bytes it was read from. No dump carries it. `'predates'` from a
   * deployment that cannot serve it: the load then queues extraction as it always did.
   */
  async exportAttachmentTextPage(scopeId: ScopeId, after: string | null): Promise<AttachmentTextCarryPage | 'predates'> {
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const query = `scopeId=${encodeURIComponent(scopeId)}${after === null ? '' : `&after=${encodeURIComponent(after)}`}`;
    const answer = await withDeadline('attachment-text', PAGE_CALL_DEADLINE_MS, (signal) =>
      this.routeAnswer('attachment-text', FENCED, () =>
        this.options.fetch(`${base}/internal/attachment-text?${query}`, {
          headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
          signal,
        }),
      ));
    if (answer === PREDATES) return 'predates';
    const page = attachmentTextPage.safeParse(answer);
    if (!page.success) throw new ControlPlaneError(502, 'attachment-text: the app answered something that is not a page of attachment text');
    return page.data;
  }

  /**
   * Take one page of the attachment text of a scope just loaded here (#5260). `first` replaces what the
   * store held; `last` queues extraction for every attachment still without a row, which includes each
   * one whose bytes are not the ones the text was read from. `expect` fences it on the marker the
   * previous call answered. `'predates'` from a deployment that cannot take it (it queued extraction
   * itself in its load, as it always did); `'changed'` when the store moved since `expect`.
   */
  async takeAttachmentText(
    scopeId: ScopeId,
    rows: readonly AttachmentTextCarryRow[],
    opts: { first: boolean; last: boolean; expect?: LoadMarker },
  ): Promise<{ taken: number; queued: number; marker: LoadMarker } | 'changed' | 'predates'> {
    const answer = await withDeadline('attachment-text', PAGE_CALL_DEADLINE_MS, (signal) =>
      this.routeAnswer('attachment-text', FENCED, () =>
        this.postRaw('/internal/attachment-text', { scopeId, rows, first: opts.first, last: opts.last, ...(opts.expect ? { expect: fenceOf(opts.expect) } : {}) }, signal)));
    if (answer === PREDATES) return 'predates';
    const taken = attachmentTextTaken.safeParse(answer);
    if (!taken.success) throw new ControlPlaneError(502, 'attachment-text: the app answered something that is not a take');
    return 'refused' in taken.data ? 'changed' : { taken: taken.data.taken, queued: taken.data.queued ?? 0, marker: taken.data.marker };
  }

  /** Drop a stage a carry gave up on (#2450). Best effort: the next stage replaces it anyway. */
  async discardStagedScope(scopeId: ScopeId, stageId: string): Promise<void> {
    await withDeadline('stage-discard', PAGE_CALL_DEADLINE_MS, (signal) =>
      this.routeAnswer('stage-discard', FENCED, () => this.postRaw('/internal/stage/discard', { scopeId, stageId }, signal)));
  }

  /**
   * One batch of what `scopeId` took since the capture `copyId`'s first page (#2450). Batch `seq`
   * acknowledges those before it, and the same `seq` asked again is served afresh, so a lost
   * answer is retried safely. `'predates'` from a deployment that cannot catch a copy up.
   */
  async exportScopeChanges(
    scopeId: ScopeId,
    copyId: string,
    seq: number,
    /** #3232: a sampled copy's plan, as its first page answered it. */
    opts: { sample?: ScopeDumpSample } = {},
  ): Promise<ScopeDumpChanges | 'predates'> {
    const body = { scopeId, copyId, seq, ...(opts.sample ? { sample: opts.sample } : {}) };
    const answer = await withDeadline('export-changes', PAGE_CALL_DEADLINE_MS, (signal) =>
      this.routeAnswer('export-changes', FENCED, () => this.postRaw('/internal/export-changes', body, signal)));
    if (answer === PREDATES) return 'predates';
    const changes = scopeDumpChanges.safeParse(answer);
    if (!changes.success) throw new ControlPlaneError(502, 'export-changes: the app answered something that is not a change batch');
    carriedWhole(changes.data.tables);
    return changes.data;
  }

  /**
   * How many rows a copy of `scopeId` would move (#3232), whole or under a sample of `sample` rows
   * per table, read before a fork starts. `'predates'` from a deployment built before the estimate.
   */
  async estimateScopeCopy(scopeId: ScopeId, opts: { sample?: number } = {}): Promise<ScopeCopyEstimate | 'predates'> {
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const query = `scopeId=${encodeURIComponent(scopeId)}${opts.sample === undefined ? '' : `&sample=${opts.sample}`}`;
    const answer = await withDeadline('copy-estimate', PAGE_CALL_DEADLINE_MS, (signal) =>
      this.routeAnswer('copy-estimate', FENCED, () =>
        this.options.fetch(`${base}/internal/copy-estimate?${query}`, {
          headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
          signal,
        }),
      ));
    if (answer === PREDATES || scaffoldPointer.safeParse(answer).success) return 'predates';
    const estimate = scopeCopyEstimate.safeParse(answer);
    if (!estimate.success) throw new ControlPlaneError(502, 'copy-estimate: the app answered something that is not an estimate');
    return estimate.data;
  }

  /** End the capture `copyId` of `scopeId` (#2450): a copy that stopped. Best effort, as a discard is. */
  async endScopeCapture(scopeId: ScopeId, copyId: string): Promise<void> {
    await withDeadline('capture-end', PAGE_CALL_DEADLINE_MS, (signal) =>
      this.routeAnswer('capture-end', FENCED, () => this.postRaw('/internal/capture/end', { scopeId, copyId }, signal)));
  }

  /**
   * Apply one batch of a capture's changes to the stage `stageId` here (#2450), numbered after its
   * pages. `'predates'` from a deployment that cannot catch a copy up; a batch already applied
   * answers `staged: false`.
   */
  async stageScopeChanges(
    scopeId: ScopeId,
    stageId: string,
    seq: number,
    tables: ScopeDumpChange[],
  ): Promise<{ staged: boolean } | 'predates'> {
    const sent = loadable(tables);
    const answer = await sendLoad(sent, () => withDeadline('stage-changes', PAGE_CALL_DEADLINE_MS, (signal) =>
      this.routeAnswer('stage-changes', FENCED, () => this.postRaw('/internal/stage-changes', { scopeId, stageId, seq, tables: sent }, signal))));
    if (answer === PREDATES) return 'predates';
    return { staged: (answer as { staged?: unknown } | null)?.staged === true };
  }

  /** A platform-authenticated JSON POST, its response unread, for `routeAnswer`. */
  private postRaw(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    return this.options.fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  }

  /**
   * Wipe the copy a carry left in this deployment (#1722), only if nothing was loaded into the
   * scope since `expectLoadStamp` (null: a store no load has stamped). `wiped: false` is the
   * vertical's refusal: something was restored there since, and it stays.
   *
   * `'unfenced'` is a deployment that cannot compare the stamp, and the caller then leaves the
   * copy `retained` rather than wipe it unconditionally (#3230): a 404 (built before the route), a
   * 501 (a host without the method) are the deployment's own proof that it wiped nothing (`routeAnswer`).
   * Everything else, a truncated or malformed JSON answer and any HTML page included, surfaces as
   * the failure it is: the wipe may or may not have run.
   */
  async wipeCarriedCopy(input: {
    scopeId: ScopeId;
    expectLoadStamp: string | null;
    /** The write revision read with the stamp; a write since refuses the wipe too. */
    expectRevision?: string | null;
    /** The caller read that the scope does not route here: a copy changed since is kept. */
    protectIfChanged?: boolean;
    /** The move whose load is to go: only while the store still awaits it, so never one that was served. */
    expectAwaits?: string;
    /** ISO: a wipe that reaches the store later than this is refused, with nothing written. Only for a store that says since when it is shut: an older one does not know it. */
    notAfter?: string;
    carriedTo: string;
    at: string;
    /** #2005: the directory's classification, sent when the scope is not primary, so a copy
     *  made before the marker leaves the wipe marked, tombstoned or kept. */
    markCopy?: ScopeLineage;
  }, opts: { deadlineMs?: number } = {}): Promise<{ wiped: boolean } | 'unfenced'> {
    const verb = 'wipe-carried';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const answer = await withinDeadline(verb, opts.deadlineMs, (signal) => this.routeAnswer(verb, FENCED, () =>
      this.options.fetch(`${base}/internal/wipe-carried`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
        body: JSON.stringify(input),
        ...(signal ? { signal } : {}),
      }),
    ));
    if (answer === PREDATES) return 'unfenced';
    const wiped = (answer as { wiped?: unknown } | null)?.wiped;
    if (typeof wiped !== 'boolean') {
      throw new ControlPlaneError(
        502,
        `app answered ${verb} with an unexpected shape — the copy of scope ${input.scopeId} may or may not be wiped`,
      );
    }
    return { wiped };
  }

  /**
   * One call on the scope's sign-in records in this script (`sign-in-records.ts`). Both ids are in the body,
   * so the call is signed for this scope: the script answers no other.
   */
  async signInRecords<O extends SignInRecordsOp>(
    op: O, tenantId: TenantId, scopeId: ScopeId, input: SignInRecordsCalls[O], opts: { deadlineMs?: number } = {},
  ): Promise<SignInRecordsAnswer<O>> {
    const verb = `sign-in-records ${op}`;
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    return withDeadline(verb, opts.deadlineMs ?? AUDITED_CALL_DEADLINE_MS, async (signal) =>
      signInRecordsAnswer(op, await this.reach(verb, () =>
        this.options.fetch(`${base}${SIGN_IN_RECORDS_PATH}${op}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
          body: JSON.stringify({ tenantId, scopeId, ...input }),
          signal,
        }))));
  }

  /**
   * What a carry's restore into this scope expects to find unchanged (#1722): the load stamp and
   * the store's write revision. `'unfenced'` on `wipeCarriedCopy`'s terms: only the
   * deployment's own answer that it predates the route; everything else is a failure.
   */
  async loadMarker(scopeId: ScopeId, opts: { deadlineMs?: number } = {}): Promise<LoadMarker | 'unfenced'> {
    const verb = 'load-marker';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const answer = await withinDeadline(verb, opts.deadlineMs, (signal) => this.routeAnswer(verb, FENCED, () =>
      this.options.fetch(`${base}/internal/load-marker?scopeId=${encodeURIComponent(scopeId)}`, {
        headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
        ...(signal ? { signal } : {}),
      }),
    ));
    if (answer === PREDATES) return 'unfenced';
    const { loadStamp, revision, awaits, shutSince } = (answer ?? {}) as { loadStamp?: unknown; revision?: unknown; awaits?: unknown; shutSince?: unknown };
    const field = (v: unknown) => v === null || (typeof v === 'string' && v.length > 0);
    if (!field(loadStamp) || !field(revision)) {
      throw new ControlPlaneError(502, `app answered ${verb} for scope ${scopeId} with an unexpected shape`);
    }
    return {
      loadStamp: loadStamp as string | null, revision: revision as string | null, ...(field(awaits) ? { awaits: awaits as string | null } : {}),
      ...(shutSince === null || typeof shutSince === 'number' ? { shutSince } : {}),
    };
  }

  /**
   * Hold this deployment's store of a scope still while a move changes its route, or let it go (`MoveSealCall`).
   * `'unfenced'` on `wipeCarriedCopy`'s terms: the deployment predates the route, and holds nothing still.
   */
  async moveSeal(scopeId: ScopeId, call: MoveSealCall): Promise<MoveSealAnswer | 'unfenced'> {
    const verb = 'move-seal';
    const sent = call.act === 'seal' ? { ...call, expect: fenceOf(call.expect) }
      : call.act === 'hold' ? { ...call, expect: { loadStamp: call.expect.loadStamp } } : call;
    const ask = (signal?: AbortSignal) =>
      this.routeAnswer(verb, FENCED, () => this.postRaw('/internal/move-seal', { scopeId, ...sent }, signal));
    // What lets a store go follows a route that is already decided, so it never holds up the answer to the move for long.
    const answer = call.act === 'seal' || call.act === 'hold' ? await ask() : await withDeadline(verb, MOVE_SEAL_CALL_DEADLINE_MS, ask);
    if (answer === PREDATES) return 'unfenced';
    const { done, refused, left } = (answer ?? {}) as { done?: unknown; refused?: unknown; left?: unknown };
    if (done === true) return { done };
    if (refused === 'changed' || refused === 'busy') return { refused, ...(typeof left === 'string' ? { left } : {}) };
    throw new ControlPlaneError(502, `app answered ${verb} for scope ${scopeId} with an unexpected shape`);
  }

  /**
   * The kept copy of a scope in this deployment (#1722), or null. A deployment built before the
   * fenced wipe cannot have made one, so its "predates" answer reads as null too.
   */
  async keptCopy(scopeId: ScopeId): Promise<KeptCopy | null> {
    const verb = 'kept-copy';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const answer = await this.routeAnswer(verb, FENCED, () =>
      this.options.fetch(`${base}/internal/kept-copy?scopeId=${encodeURIComponent(scopeId)}`, {
        headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
      }),
    );
    if (answer === PREDATES) return null;
    const kept = (answer as { kept?: unknown } | null)?.kept;
    if (kept === null) return null;
    const k = kept as Partial<KeptCopy> | undefined;
    if (!k || typeof k.carriedTo !== 'string' || typeof k.keptAt !== 'string' || !(k.revision === null || typeof k.revision === 'string')) {
      throw new ControlPlaneError(502, `app answered ${verb} for scope ${scopeId} with an unexpected shape`);
    }
    return {
      carriedTo: k.carriedTo,
      keptAt: k.keptAt,
      revision: k.revision,
      ...(k.leftAgain && typeof k.leftAgain.to === 'string' && typeof k.leftAgain.at === 'string'
        ? { leftAgain: { to: k.leftAgain.to, at: k.leftAgain.at } }
        : {}),
      ...(k.clearedOnly && (k.clearedOnly.revision === null || typeof k.clearedOnly.revision === 'string')
        ? { clearedOnly: { revision: k.clearedOnly.revision } }
        : {}),
    };
  }

  /** Release the marker of a kept copy that is the live store after all (#1722), at the revision read, or at `mark`. */
  async releaseKeptCopy(input: {
    scopeId: ScopeId;
    revision: string | null;
    /** #2005: the directory's classification, sent when the scope is not primary. */
    markCopy?: ScopeLineage;
    /** #1722 (Codex #2008 r13): the load stamp read with `revision`. */
    loadStamp?: string | null;
    /** The mark `keptCopy` answered, compared in place of `revision`. A deployment that predates it reads `revision`. */
    mark?: KeptCopy;
  }): Promise<{ released: true } | { refused: 'changed' | 'not-kept' }> {
    const verb = 'kept-copy-release';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const answer = await this.routeAnswer(verb, FENCED, () =>
      this.options.fetch(`${base}/internal/kept-copy/release`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
        body: JSON.stringify(input),
      }),
    );
    if (answer === PREDATES) {
      throw new ControlPlaneError(501, `the deployment holding scope ${input.scopeId} keeps no copies (#1722)`);
    }
    const a = answer as { released?: unknown; refused?: unknown } | null;
    if (a?.released === true) return { released: true };
    if (a?.refused === 'changed' || a?.refused === 'not-kept') return { refused: a.refused };
    throw new ControlPlaneError(502, `app answered ${verb} with an unexpected shape — the marker may or may not be cleared`);
  }

  /** Discard the kept copy of a scope in this deployment (#1722), at the revision the operator read. */
  async discardKeptCopy(input: {
    scopeId: ScopeId;
    revision: string | null;
    carriedTo: string;
    at: string;
    /** #2005: the directory's classification, sent when the scope is not primary. */
    markCopy?: ScopeLineage;
    /** #1722 (Codex #2008 r13): the load stamp read with `revision`. */
    loadStamp?: string | null;
  }, opts: { deadlineMs?: number } = {}): Promise<{ discarded: true } | { refused: 'changed' | 'not-kept' }> {
    const verb = 'kept-copy-discard';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const answer = await withinDeadline(verb, opts.deadlineMs, (signal) => this.routeAnswer(verb, FENCED, () =>
      this.options.fetch(`${base}/internal/kept-copy/discard`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
        body: JSON.stringify(input),
        ...(signal ? { signal } : {}),
      }),
    ));
    if (answer === PREDATES) {
      throw new ControlPlaneError(501, `the deployment holding scope ${input.scopeId} keeps no copies (#1722)`);
    }
    const a = answer as { discarded?: unknown; refused?: unknown } | null;
    if (a?.discarded === true) return { discarded: true };
    if (a?.refused === 'changed' || a?.refused === 'not-kept') return { refused: a.refused };
    throw new ControlPlaneError(502, `app answered ${verb} with an unexpected shape — the copy may or may not be discarded`);
  }

  /**
   * The ONE skew rule for a route a deployment may predate (#1722, #2010): `PREDATES` only for a
   * status that says the route is not there — a 404, and a 501 where `rule.legacy501` says the far
   * end's own fallback answers one. No body is that proof. Everything else is a failure, never
   * `PREDATES`, because the request may have landed: a transport failure, a refusal, a body that
   * fails to read, and a body that is not valid JSON — a truncated `{"held":` from a deployment
   * that DID act, or an HTML page (`htmlNote`), which an old deployment's app shell and an error
   * page after a switch that moved both are. Those last ones are a 502 that ends with
   * `rule.lost`, the verb's own sentence for what a lost answer leaves unknown.
   */
  private async routeAnswer(verb: string, rule: RouteRule, request: () => Promise<Response>): Promise<unknown> {
    const res = await this.reach(verb, request);
    if (res.status === 404 || (rule.legacy501 && res.status === 501)) return PREDATES;
    if (!res.ok) throw await this.refusal(verb, res);
    return this.readAnswer(verb, res, rule.lost);
  }

  /**
   * `routeAnswer` for a verb whose "predates" is always a 501 and whose answer has a schema:
   * the parsed answer, or the 501 `rule.predates`, or the 502 `rule.shape` for a wrong shape.
   */
  private async parsedAnswer<T>(
    verb: string,
    rule: RouteRule & { predates: string; shape: string },
    schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
    request: () => Promise<Response>,
  ): Promise<T> {
    const answer = await this.routeAnswer(verb, rule, request);
    if (answer === PREDATES) throw new ControlPlaneError(501, rule.predates);
    const parsed = schema.safeParse(answer);
    if (!parsed.success) throw new ControlPlaneError(502, rule.shape);
    return parsed.data;
  }

  /**
   * A 200's body, read under #2010's rule: the JSON it carries. A body that fails to read, or is
   * not JSON (an HTML page included, `htmlNote`), is a 502 that names `subject` and ends with
   * `lost`, because the deployment that answered may have acted.
   */
  private async readAnswer(subject: string, res: Response, lost: string): Promise<unknown> {
    let text: string;
    try {
      text = await res.text();
    } catch (e) {
      throw new ControlPlaneError(
        502,
        `reading the app's answer to ${subject} failed (${e instanceof Error ? e.message : String(e)}) — ${lost}`,
      );
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      const message = `app answered ${subject} with a body that is not JSON${htmlNote(res)} — ${lost}`;
      throw new ControlPlaneError(502, message, undefined, { malformed: true });
    }
  }

  /** Mark one scope a copy in the vertical's own storage (#2005), given the directory's
   *  classification of it; whether this call stamped it. */
  async markCopy(scopeId: ScopeId, lineage: ScopeLineage): Promise<{ marked: boolean }> {
    return this.postInternal<{ marked: boolean }>('/internal/mark-copy', { scopeId, lineage }, 'mark-copy');
  }

  /** Remove a mistaken copy marker (#2005), given the directory's classification; whether it did. */
  async clearCopyMark(
    scopeId: ScopeId,
    lineage: ScopeLineage,
    /** #1722 (Codex #2008 r12–r13): clear only the store with this load stamp and revision; 412
     *  otherwise. */
    opts: { expect?: LoadMarker } = {},
  ): Promise<{ cleared: boolean }> {
    return this.postInternal<{ cleared: boolean }>(
      '/internal/clear-copy-mark',
      { scopeId, lineage, ...(opts.expect ? { expect: fenceOf(opts.expect) } : {}) },
      'clear-copy-mark',
    );
  }

  /** Facets over one scope's outbox (#1239) — through the vertical that holds the data. */
  async facetEvents(scopeId: ScopeId, input: EventFacetInput): Promise<EventFacetResult> {
    const q = new URLSearchParams({ scopeId });
    if (input.groupBy.kind === 'payload') q.set('field', input.groupBy.field);
    else q.set('groupBy', input.groupBy.kind);
    if (input.type !== undefined) q.set('type', input.type);
    if (input.since !== undefined) q.set('since', input.since);
    if (input.until !== undefined) q.set('until', input.until);
    if (input.limit !== undefined) q.set('limit', String(input.limit));
    return this.getInternal<EventFacetResult>(`/internal/facets?${q.toString()}`);
  }

  /** One event's causal chain (#1237) — the walk, through the vertical that holds the data. */
  async eventCause(scopeId: ScopeId, input: EventCauseInput): Promise<CauseChain> {
    const q = new URLSearchParams({ scopeId, eventId: input.eventId });
    if (input.maxDepth !== undefined) q.set('maxDepth', String(input.maxDepth));
    return this.getInternal<CauseChain>(`/internal/cause?${q.toString()}`);
  }

  /** What one event set off (#1237) — through the vertical that holds the data. */
  async eventEffects(scopeId: ScopeId, input: EventEffectsInput): Promise<EffectsTree> {
    const q = new URLSearchParams({ scopeId, eventId: input.eventId });
    if (input.maxNodes !== undefined) q.set('maxNodes', String(input.maxNodes));
    return this.getInternal<EffectsTree>(`/internal/effects?${q.toString()}`);
  }

  /** Everything one call emitted (#1237) — through the vertical that holds the data. */
  async invocationEvents(scopeId: ScopeId, input: InvocationEventsInput): Promise<InvocationEvents> {
    const q = new URLSearchParams({ scopeId, invocationId: input.invocationId });
    if (input.limit !== undefined) q.set('limit', String(input.limit));
    return this.getInternal<InvocationEvents>(`/internal/invocation?${q.toString()}`);
  }

  /** Every delivery that gave up (#1525) — through the vertical that holds the data. */
  async deadLetters(scopeId: ScopeId, input: DeadLettersInput): Promise<Page<DeadLetter>> {
    const q = new URLSearchParams({ scopeId });
    if (input.limit !== undefined) q.set('limit', String(input.limit));
    if (input.cursor !== undefined) q.set('cursor', input.cursor);
    return this.getInternal<Page<DeadLetter>>(`/internal/dead-letters?${q.toString()}`);
  }

  /** One entity's lifecycle replayed (#1744) — through the vertical that holds the outbox. */
  async lifecycleFlow(scopeId: ScopeId, input: LifecycleFlowInput): Promise<LifecycleFlowResult> {
    return this.postInternal<LifecycleFlowResult>('/internal/lifecycle-flow', { scopeId, ...input }, 'lifecycle-flow');
  }

  /** Business volumes per bucket (#1750) — through the vertical that holds the outbox. */
  async operationSeries(scopeId: ScopeId, input: OperationSeriesInput): Promise<OperationSeriesResult> {
    return this.postInternal<OperationSeriesResult>('/internal/operation-series', { scopeId, ...input }, 'operation-series');
  }

  /** One record's event history (#1235) — `readHistory`'s answer, through the vertical that holds the data. */
  async entityHistory(scopeId: ScopeId, input: EntityHistoryInput): Promise<Page<HistoryEntry>> {
    const q = new URLSearchParams({
      scopeId,
      entityType: input.entityType,
      entityId: input.entityId,
    });
    if (input.limit !== undefined) q.set('limit', String(input.limit));
    if (input.cursor !== undefined) q.set('cursor', input.cursor);
    return this.getInternal<Page<HistoryEntry>>(`/internal/history?${q.toString()}`);
  }

  /**
   * The Tier-2 drain's read (#1334): the oldest not-yet-drained events of a scope this
   * deployment serves. Scope bytes cross, on their way to the lake; the control plane's
   * `readUndrainedEvents` is the audited door this stands behind.
   *
   * Asks for what the read stepped over too (#1636, `withSkipped=1`), and takes either
   * answer: a vertical deployed before that parameter ignores it and sends the bare array,
   * which reads as a read that said nothing about skips — never as one that skipped none.
   * The same holds for `offset` (#4479): a vertical that predates it reads from the start and
   * echoes nothing, and the drain stops stepping rather than count the first rows twice.
   */
  async undrainedEvents(scopeId: ScopeId, limit: number, offset?: number): Promise<UndrainedEvents> {
    const answer = await this.getInternal<DrainedEvent[] | UndrainedRead>(
      `/internal/undrained-events?scopeId=${encodeURIComponent(scopeId)}` +
        `&limit=${encodeURIComponent(String(limit))}&withSkipped=1` +
        (offset ? `&offset=${encodeURIComponent(String(offset))}` : ''),
    );
    return Array.isArray(answer) ? answer : undrainedEventsOf(answer);
  }

  /**
   * The Tier-2 drain's stamp (#1334), after the sink confirmed the batch. Answers how
   * many rows changed, which is what lets a retried pass record no egress it did not
   * perform.
   */
  async markEventsDrained(scopeId: ScopeId, eventIds: readonly string[], drainedAt: string): Promise<number> {
    const answer = await this.postInternal<{ drained: number }>(
      '/internal/mark-drained',
      { scopeId, eventIds, drainedAt },
      'mark-drained',
    );
    return answer.drained;
  }

  /**
   * The retention prune (#1334), in the deployment holding the scope. Answers how many rows
   * went, or `null` when that deployment predates the route (404) or its adapter predates the
   * verb (501): it pruned nothing, and the pass skips it until it is redeployed.
   */
  async pruneDrainedEvents(scopeId: ScopeId, drainedBefore: string, limit: number, due?: boolean): Promise<number | null> {
    try {
      const answer = await this.postInternal<{ pruned: number }>(
        '/internal/prune-drained',
        { scopeId, drainedBefore, limit, ...(due === undefined ? {} : { due }) },
        'prune-drained',
      );
      return answer.pruned;
    } catch (err) {
      if (err instanceof ControlPlaneError && (err.status === 404 || err.status === 501)) return null;
      throw err;
    }
  }

  /**
   * #3540 (c): `pruneDrainedEvents`, answering also what the scope's own alarm deleted since a visit last answered it
   * (`alarmPruned`), which the pass records. A deployment older than the field answers none; one whose field does not
   * parse answers none too (its count is then lost, and the rows are in the lake).
   */
  async pruneDrainedEventsReporting(
    scopeId: ScopeId,
    drainedBefore: string,
    limit: number,
    due?: boolean,
    storedMail?: StoredMailMode,
  ): Promise<{ pruned: number; alarmPruned?: OutboxAlarmPruned; settledMail?: SettledMailAnswer } | null> {
    try {
      const answer = await this.postInternal<{ pruned: number; alarmPruned?: unknown; settledMail?: unknown }>(
        '/internal/prune-drained',
        { scopeId, drainedBefore, limit, ...(due === undefined ? {} : { due }), ...(storedMail === undefined ? {} : { storedMail }) },
        'prune-drained',
      );
      const reported = answer.alarmPruned === undefined ? undefined : outboxAlarmPruned.safeParse(answer.alarmPruned);
      return { pruned: answer.pruned, ...(reported?.success ? { alarmPruned: reported.data } : {}), ...settledMailOf(answer) };
    } catch (err) {
      if (err instanceof ControlPlaneError && (err.status === 404 || err.status === 501)) return null;
      throw err;
    }
  }

  /**
   * (c): tells the scope its alarm's deletes up to `upTo` rows in all are recorded, so it may forget them. `false`: the
   * deployment cannot take it (404, 501), and keeps the report to answer again.
   */
  async acknowledgeOutboxPruneReport(scopeId: ScopeId, upTo: number): Promise<boolean> {
    try {
      await this.postInternal<{ acknowledged: boolean }>('/internal/prune-report-ack', { scopeId, upTo }, 'prune-report-ack');
      return true;
    } catch (err) {
      if (err instanceof ControlPlaneError && (err.status === 404 || err.status === 501)) return false;
      throw err;
    }
  }

  /**
   * #3540: `pruneDrainedEvents`, with the scope's alarm prune set beside it (`alarmCompare`). The prune is
   * the same call: a deployment older than the field strips it at its body parse and prunes as before,
   * answering no `alarm`, which reads as `undefined` here; one whose answer does not parse is `unreadable`.
   * The compare visit itself deletes nothing of the alarm's; it answers what the alarm deleted earlier (`alarm.alarmPruned`).
   */
  async pruneDrainedEventsCompared(
    scopeId: ScopeId,
    drainedBefore: string,
    limit: number,
    due?: boolean,
    storedMail?: StoredMailMode,
  ): Promise<{ pruned: number; alarm?: OutboxPruneAlarmAnswer | 'unreadable'; settledMail?: SettledMailAnswer } | null> {
    try {
      const answer = await this.postInternal<{ pruned: number; alarm?: unknown; settledMail?: unknown }>(
        '/internal/prune-drained',
        { scopeId, drainedBefore, limit, ...(due === undefined ? {} : { due }), ...(storedMail === undefined ? {} : { storedMail }), alarmCompare: true },
        'prune-drained',
      );
      if (answer.alarm === undefined) return { pruned: answer.pruned, ...settledMailOf(answer) };
      const alarm = outboxPruneAlarmAnswer.safeParse(answer.alarm);
      return { pruned: answer.pruned, alarm: alarm.success ? alarm.data : 'unreadable', ...settledMailOf(answer) };
    } catch (err) {
      if (err instanceof ControlPlaneError && (err.status === 404 || err.status === 501)) return null;
      throw err;
    }
  }

  /**
   * #3540 (c): the pass hands the scope its outbox prune (`LAKE_PASS_NET=on`), with the retention it cut its own
   * with (`retentionDays`; without it the scope refuses). `handedOver` true: the scope took it, deleted at most
   * the day's batch where its alarm had not deleted this hour, and its alarm prunes. False: it refused (`reason`) and pruned as the plain call
   * does. A deployment older than the field strips it and prunes plainly: no `handedOver`, read as refused.
   */
  async takeOutboxPruneHandOff(
    scopeId: ScopeId,
    handOff: { versionId: string; leaseMs: number; retentionDays?: number },
    drainedBefore: string,
    limit: number,
    due?: boolean,
    storedMail?: StoredMailMode,
  ): Promise<(OutboxPruneHandOffAnswer & { settledMail?: SettledMailAnswer }) | null> {
    try {
      const answer = await this.postInternal<{ pruned: number; handedOver?: unknown; settledMail?: unknown }>(
        '/internal/prune-drained',
        { scopeId, drainedBefore, limit, ...(due === undefined ? {} : { due }), ...(storedMail === undefined ? {} : { storedMail }), handOff },
        'prune-drained',
      );
      // A deployment older than the hand-over strips it and prunes plainly: no `handedOver`, so refused.
      if (answer.handedOver === undefined) return { pruned: answer.pruned, handedOver: false, reason: 'this deployment cannot take it', ...settledMailOf(answer) };
      const parsed = outboxPruneHandOffAnswer.safeParse(answer);
      // Pruned or not, an answer that does not parse is never read as taken.
      return { ...(parsed.success ? parsed.data : { pruned: answer.pruned, handedOver: false as const, reason: 'its answer does not parse' }), ...settledMailOf(answer) };
    } catch (err) {
      if (err instanceof ControlPlaneError && (err.status === 404 || err.status === 501)) return null;
      throw err;
    }
  }

  /**
   * Reopen rows stamped before `drainedBefore` so the drain ships them again (#1334).
   * Answers how many changed, which is what the platform's receipt is written from.
   *
   * `countOnly` (#1545) asks the same window for a number and changes nothing — and it
   * takes a DIFFERENT path rather than riding as a field on this one. The deployment on
   * the far end is the tenant's, deployed on its own clock, so it is routinely older than
   * this client: an unknown field is stripped by the Zod boundary there, and the reopen
   * would run and answer with a number that looks exactly like the count. A path that
   * deployment does not serve answers 404, which throws here, before anything moves.
   */
  async redrainEvents(scopeId: ScopeId, drainedBefore: string, countOnly?: boolean): Promise<number> {
    if (countOnly) {
      const counted = await this.postInternal<{ redrainable?: unknown }>(
        '/internal/redrain-count',
        { scopeId, drainedBefore },
        'redrain-count',
      );
      // A 200 that does not carry the number is a wire-format disagreement, not a zero.
      // Reading it as one would report "nothing to reopen" for a scope nobody counted.
      if (typeof counted.redrainable !== 'number') {
        throw new ControlPlaneError(502, `app answered redrain-count without a count for scope ${scopeId}`);
      }
      return counted.redrainable;
    }
    const answer = await this.postInternal<{ redrained: number }>(
      '/internal/redrain-events',
      { scopeId, drainedBefore },
      'redrain-events',
    );
    return answer.redrained;
  }

  /**
   * When one scope's migrations actually ran (#1236) — the schema-change
   * annotation release health reads. Metadata only; no scope bytes cross.
   */
  async appliedMigrations(
    scopeId: ScopeId,
    /** Bounds the whole exchange, for a caller that has a page waiting on the answer. */
    opts: { deadlineMs?: number } = {},
  ): Promise<{
    moduleId: string;
    version: string;
    appliedAt: string | null;
    durationMs: number | null;
    rowsChanged: number | null;
  }[]> {
    type Row = {
      moduleId: string;
      version: string;
      appliedAt: string | null;
      durationMs?: number | null;
      rowsChanged?: number | null;
    };
    const path = `/internal/migrations?scopeId=${encodeURIComponent(scopeId)}`;
    const rows = opts.deadlineMs === undefined
      ? await this.getInternal<Row[]>(path)
      : await this.getInternalWithin<Row[]>(path, 'migrations', opts.deadlineMs);
    const isRow = (row: unknown) =>
      typeof (row as Row | null)?.moduleId === 'string' && typeof (row as Row).version === 'string';
    if (!Array.isArray(rows) || !rows.every(isRow)) {
      throw new ControlPlaneError(502, `app answered migrations without a journal for scope ${scopeId}`, undefined, {
        malformed: true,
      });
    }
    // A deployed vertical may predate the metrics fields. Its older endpoint is
    // still readable, and absence means unrecorded rather than zero.
    return rows.map((row) => ({ ...row, durationMs: row.durationMs ?? null, rowsChanged: row.rowsChanged ?? null }));
  }

  /**
   * #4315: redeem a person's source read proof in the scope that minted it. `null` when the scope
   * refused it (403: unknown, spent, expired, altered, or its minter lost the key); any other failure
   * throws, so a deployment that cannot answer is never read as a refused proof's 404.
   */
  async sourceReadRedeem(body: SourceReadRedeemBody): Promise<SourceReadRedeemed | null> {
    const verb = 'source-read-redeem';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const res = await this.reach(verb, () =>
      this.options.fetch(`${base}${SOURCE_READ_REDEEM_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
        body: JSON.stringify(body),
      }),
    );
    if (res.status === 403) return null;
    if (!res.ok) throw await this.refusal(verb, res);
    return sourceReadRedeemed.parse(await res.json());
  }

  /** #4315: settle a redeemed read's audit row with what became of it. */
  async sourceReadSettle(body: SourceReadSettleBody): Promise<void> {
    await this.postInternal<unknown>(SOURCE_READ_SETTLE_PATH, body, 'source-read-settle');
  }

  /**
   * #4315: redeem an upload step's proof in the scope that minted it. `null` when the scope refused it
   * (403, one refusal whatever was wrong: unknown, spent, expired, altered, another session's, or its
   * minter lost the key); any other failure throws, so a deployment that cannot answer is never read
   * as a refused proof.
   */
  async sourceUploadRedeem(body: SourceUploadRedeemBody): Promise<SourceUploadRedeemed | null> {
    const verb = 'source-upload-redeem';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const res = await this.reach(verb, () =>
      this.options.fetch(`${base}${SOURCE_UPLOAD_REDEEM_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
        body: JSON.stringify(body),
      }),
    );
    if (res.status === 403) return null;
    if (!res.ok) throw await this.refusal(verb, res);
    return sourceUploadRedeemed.parse(await res.json());
  }

  /** #4315: move an upload session on with what the platform did. */
  async sourceUploadSettle(body: SourceUploadSettleBody): Promise<void> {
    await this.postInternal<unknown>(SOURCE_UPLOAD_SETTLE_PATH, body, 'source-upload-settle');
  }

  /**
   * One scope's database size in bytes (#1524), for the on-demand storage reading.
   * Metadata only. A 200 without a number is a wire disagreement and throws, because a
   * missing size read as 0 would sit inside a sum and look like a real, small scope.
   */
  async databaseSize(scopeId: ScopeId): Promise<number> {
    return this.internalSize('database-size', scopeId);
  }

  /**
   * What one scope's attachment rows sum to, in bytes (#2501), for the storage gauge. A deployment
   * built before the route answers 501, or 404 with no route at all; both throw here, and the
   * caller decides that is a deployment to redeploy, never a size of 0.
   */
  async attachmentSize(scopeId: ScopeId): Promise<number> {
    return this.internalSize('attachment-size', scopeId);
  }

  /**
   * #4737: one read the app declares it serves to staff, for one scope. A GET of the one route that
   * takes a name (`STAFF_READ_PATH`), so no other `/internal/*` route is reached, carrying the
   * platform's credential and nothing of the caller's. The request and its whole answer are bounded
   * (`deadlineMs`, 504 past it), and so is the answer's size (`maxBytes`, 502 over it). An answer that
   * holds the platform's credential is withheld (502): the app's code wrote it, and staff are never
   * handed a secret. A refusal says the status and never the app's body, for the same reason.
   */
  async staffRead(
    input: { tenantId: TenantId; scopeId: ScopeId; name: string; query: Readonly<Record<string, string>> },
    opts: { deadlineMs?: number; maxBytes?: number } = {},
  ): Promise<unknown> {
    const name = staffReadName.parse(input.name);
    const maxBytes = opts.maxBytes ?? STAFF_READ_ANSWER_MAX_BYTES;
    const q = new URLSearchParams({ tenantId: input.tenantId, scopeId: input.scopeId });
    for (const [k, v] of Object.entries(input.query)) {
      if ((STAFF_READ_RESERVED_QUERY as readonly string[]).includes(k)) throw new ControlPlaneError(400, `a staff read's query cannot set ${k}`);
      q.append(k, v);
    }
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const verb = `staff read ${name}`;
    return withDeadline(verb, opts.deadlineMs ?? STAFF_READ_DEADLINE_MS, async (signal) => {
      const res = await this.reach(verb, () =>
        this.options.fetch(`${base}${STAFF_READ_PATH}${name}?${q}`, {
          method: 'GET',
          headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
          signal,
        }),
      );
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        if (res.status === 404) throw new ControlPlaneError(404, `the app serves no staff read named ${name}`);
        if (res.status === 501) throw new ControlPlaneError(501, `the app's deployment predates staff reads (#4737) — redeploy it`);
        throw new ControlPlaneError(502, `the app refused ${verb} (${res.status})`);
      }
      const text = await boundedText(res, maxBytes, verb);
      const secret = this.options.platformSecret;
      if (secret && (text.includes(secret) || text.includes(JSON.stringify(secret).slice(1, -1)))) {
        throw new ControlPlaneError(502, `the app's answer to ${verb} carried the platform's credential, so it was withheld`);
      }
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new ControlPlaneError(502, `the app answered ${verb} with something that is not JSON`);
      }
    });
  }

  /**
   * The Durable Object ids this deployment derives for a scope (#3316), for the directory's
   * scope-object ledger: one, or two in an app that runs both scope classes (#3466). A deployment built before the route answers 501 or 404, which throws; a
   * 200 without a 64-hex id is a wire disagreement and throws too, so no wrong id is recorded.
   */
  async scopeObjectIds(scopeId: ScopeId): Promise<string[]> {
    const answer = await this.getInternal<{ objectId?: unknown; supervisedObjectId?: unknown }>(`/internal/scope-object-id?scopeId=${encodeURIComponent(scopeId)}`);
    const ids = [answer.objectId, ...(answer.supervisedObjectId === undefined ? [] : [answer.supervisedObjectId])];
    if (!ids.every((id): id is string => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id))) {
      throw new ControlPlaneError(502, `app answered scope-object-id without an object id for scope ${scopeId}`);
    }
    return ids;
  }

  /**
   * Track B (scope-facets.md §6): where one scope's move into a facet stands, read from the scope's own
   * object. A deployment built before the route answers 501 or 404, which throws; an answer of another
   * shape is a wire disagreement and throws too, so no wrong state is counted. Each of the calls
   * below is bounded (a 504 past it), so one stalled deployment does not hold a staff wave or a
   * progress page for ever: the state read, the requests and the withdrawals by `AUDITED_CALL_DEADLINE_MS`,
   * the rollback in the call, which copies, by `FACET_ROLLBACK_DEADLINE_MS`. A write that times out may still have
   * changed the scope.
   */
  async facetMoveState(scopeId: ScopeId): Promise<FacetMoveStateWire> {
    return this.facetMoveAnswer(
      'facet-move state',
      facetMoveState,
      await this.getInternalWithin<unknown>(`/internal/facet-move?scopeId=${encodeURIComponent(scopeId)}`, 'facet-move state', AUDITED_CALL_DEADLINE_MS),
    );
  }

  /** Every rewind hold the deployment keeps (#1819). Throws where it cannot say, so a caller never reads that as none. */
  async switchHolds(): Promise<SwitchHolds> {
    return this.facetMoveAnswer('switch holds', switchHolds, await this.getInternalWithin<unknown>('/internal/switch-holds', 'switch holds', AUDITED_CALL_DEADLINE_MS));
  }

  /** Register a move of one scope into a facet, run by the scope's own wake (K-69). Idempotent. */
  async requestFacetMove(scopeId: ScopeId): Promise<FacetMoveRequested> {
    return this.facetMoveAnswer(
      'facet-move',
      facetMoveRequested,
      await this.postInternal<unknown>('/internal/facet-move', { scopeId }, 'facet-move', AUDITED_CALL_DEADLINE_MS),
    );
  }

  /** Withdraw a move registered on one scope, under way included, before its seal. Idempotent. */
  async withdrawFacetMove(scopeId: ScopeId): Promise<FacetMoveWithdrawn> {
    return this.facetMoveAnswer(
      'facet-move withdraw',
      facetMoveWithdrawn,
      await this.postInternal<unknown>('/internal/facet-move/withdraw', { scopeId }, 'facet-move withdraw', AUDITED_CALL_DEADLINE_MS),
    );
  }

  /**
   * Roll one moved scope back into its own object, here and now: the copy, the check, the facet's copy
   * tombstoned and the route moved back. Bounded by `deadlineMs` (`FACET_ROLLBACK_DEADLINE_MS` unless
   * named); a call that times out may have rolled the scope back, which the state read says.
   */
  async rollbackScopeFromFacet(tenantId: TenantId, scopeId: ScopeId, deadlineMs: number = FACET_ROLLBACK_DEADLINE_MS): Promise<FacetRolledBack> {
    return this.facetMoveAnswer(
      'facet rollback',
      facetRolledBack,
      await this.postInternal<unknown>('/internal/facet-rollback', { tenantId, scopeId }, 'facet rollback', deadlineMs),
    );
  }

  /**
   * Register a rollback the moved scope's own wakes run, for one too large for the call above. Idempotent. On a
   * path of its own, so a deployment built before it answers 404 and is never taken to have registered one.
   */
  async requestFacetRollback(scopeId: ScopeId): Promise<FacetRollbackRequested> {
    return this.facetMoveAnswer(
      'facet rollback request',
      facetRollbackRequested,
      await this.postInternal<unknown>('/internal/facet-rollback/request', { scopeId }, 'facet rollback request', AUDITED_CALL_DEADLINE_MS),
    );
  }

  /** Withdraw a rollback by the scope's own wakes, under way included, before the facet's seal. Idempotent. */
  async withdrawFacetRollback(scopeId: ScopeId): Promise<FacetRollbackWithdrawn> {
    return this.facetMoveAnswer(
      'facet rollback withdraw',
      facetRollbackWithdrawn,
      await this.postInternal<unknown>('/internal/facet-rollback/withdraw', { scopeId }, 'facet rollback withdraw', AUDITED_CALL_DEADLINE_MS),
    );
  }

  private facetMoveAnswer<T>(verb: string, schema: z.ZodType<T>, answer: unknown): T {
    const parsed = schema.safeParse(answer);
    if (!parsed.success) throw new ControlPlaneError(502, `app answered ${verb} with an unexpected shape`);
    return parsed.data;
  }

  /** One `/internal/<route>?scopeId=` size read; a 200 without a non-negative integer throws. */
  private async internalSize(route: 'database-size' | 'attachment-size', scopeId: ScopeId): Promise<number> {
    const answer = await this.getInternal<{ bytes?: unknown }>(`/internal/${route}?scopeId=${encodeURIComponent(scopeId)}`);
    if (typeof answer.bytes !== 'number' || !Number.isInteger(answer.bytes) || answer.bytes < 0) {
      throw new ControlPlaneError(502, `app answered ${route} without a size for scope ${scopeId}`);
    }
    return answer.bytes;
  }

  /**
   * One orphan-attachment pass over a scope this deployment serves (#2314). The caller is the
   * platform's sweep, and only after it read the directory and the whole copy ledger itself and
   * found nothing unsettled: `copiesSettled: true` is that word, never a person's. The deployment
   * judges age and the restore fence by its own clock. A 200 whose report does not parse is a wire
   * disagreement and throws, so a garbled answer is never counted as a clean pass.
   */
  async sweepOrphanAttachments(input: {
    tenantId: TenantId;
    scopeId: ScopeId;
    dryRun: boolean;
    copiesSettled: true;
    /** The version the scope runs, by the directory: the deployment refuses the pass if it is not it. */
    expectedVersionId: string;
    limit?: number;
  }): Promise<OrphanSweepReport> {
    const answer = await this.postInternal<unknown>('/internal/attachment-sweep', input, 'attachment-sweep');
    const parsed = orphanSweepReportWire.safeParse(answer);
    if (!parsed.success) {
      throw new ControlPlaneError(502, `app answered attachment-sweep without a report for scope ${input.scopeId}`);
    }
    const { fencedUntil, bucket, consumeFailed, ...rest } = parsed.data;
    return {
      ...rest,
      ...(fencedUntil !== undefined ? { fencedUntil } : {}),
      ...(bucket !== undefined ? { bucket } : {}),
      ...(consumeFailed ? { consumeFailed } : {}),
    };
  }

  /**
   * The PITR bookmarks one scope recorded before its migration passes (#286) —
   * the rewind points the deployments UI offers for a backout. Metadata only;
   * no scope bytes cross the boundary.
   */
  async migrationBookmarks(
    scopeId: ScopeId,
  ): Promise<{ bookmark: string; takenAt: string; pending: string[] }[]> {
    return this.getInternal<{ bookmark: string; takenAt: string; pending: string[] }[]>(
      `/internal/bookmarks?scopeId=${encodeURIComponent(scopeId)}`,
    );
  }

  /**
   * Rewind one scope to a pre-migration bookmark (#286's backout): schema AND data,
   * discarding every write since the bookmark. The scope DO enforces the freshness
   * window (24h without `force`) and restarts itself to complete the restore; the
   * control-plane route in front is the gate and the auditor.
   */
  async rewindScope(
    scopeId: ScopeId,
    bookmark: string,
    /** `tenantId` (#2314): the vertical fences the orphan sweep in that tenant's bucket first. */
    opts?: { force?: boolean; tenantId?: TenantId },
  ): Promise<{ rewindingTo: string }> {
    return this.postInternal<{ rewindingTo: string }>(
      '/internal/rewind',
      { scopeId, bookmark, force: opts?.force ?? false, ...(opts?.tenantId ? { tenantId: opts.tenantId } : {}) },
      'rewind',
    );
  }

  /**
   * A dispatch/transport REJECTION (the fetch itself threw — a cold-starting script, a
   * DO reset, a missing dispatch entry) is not a vertical's answer, but before #391 it
   * propagated raw and the API boundary collapsed it to the generic 500 "internal
   * error". Wrap it as a 502 carrying the runtime's own message, so the operator reads
   * "unreachable during configure: <why>" — and callers can treat 502 as the transient
   * it usually is (the dashboard's provision step 3 retries exactly this).
   */
  private async reach(verb: string, request: () => Promise<Response>): Promise<Response> {
    try {
      return await request();
    } catch (e) {
      // Already classified by the call itself (a streamed read's timeout, #2514): kept as it is.
      if (e instanceof ControlPlaneError) throw e;
      const detail = e instanceof Error ? e.message : String(e);
      throw new ControlPlaneError(502, `app unreachable during ${verb}: ${detail}`);
    }
  }

  /**
   * The vertical's refusal, VERBATIM. A non-2xx body is the diagnosis — the vertical
   * says exactly what is wrong ("no tenant store attached for <t> — provision first") —
   * so it must survive to the operator whatever its shape: our own verticals answer
   * `{error}`, but a foreign one (or a runtime error page) answers plain text, which the
   * old `res.json().catch(() => null)` silently dropped, leaving only "503 Service
   * Unavailable" (#424 case 1). Read the body once as text: a JSON `{error}` passes
   * through bare, up to `REFUSAL_TEXT_MAX` (the vertical authored a complete message — the existing contract);
   * any other non-empty body rides prefixed with the verb; only an EMPTY body falls
   * back to the status line.
   */
  private async refusal(verb: string, res: Response): Promise<ControlPlaneError> {
    // `undefined` when the body could not be read, which is not the same fact as an empty one.
    const text = await res.text().catch(() => undefined);
    // The raw body rides along (#1524), so a caller can tell the vertical's own JSON error
    // envelope from a router's plain-text miss even where the two share a status.
    // #4137: and its headers, so a caller can read which version refused (`RUNNING_VERSION_HEADER`).
    const raw = { body: text, statusText: res.statusText, headers: res.headers };
    try {
      // The problem's `detail`; an app answering its own `{ error }` envelope is read too.
      const parsed = JSON.parse(text ?? '') as { detail?: unknown; error?: unknown };
      const said = [parsed?.detail, parsed?.error].find((v): v is string => typeof v === 'string' && v !== '');
      if (said !== undefined) return new ControlPlaneError(res.status, said.slice(0, REFUSAL_TEXT_MAX), undefined, raw);
    } catch {
      // not JSON — fall through to the raw text
    }
    const detail = (text ?? '').trim().slice(0, 500);
    return new ControlPlaneError(
      res.status,
      detail !== ''
        ? `app refused ${verb} (${res.status}): ${detail}`
        : `app refused ${verb}: ${res.status} ${res.statusText}`,
      undefined,
      raw,
    );
  }

  /**
   * A 200 that is not JSON is a 502 that names the verb, instead of an unhandled SyntaxError →
   * 500 (#389: a pre-#236 script has no `/internal/export`, and its SPA fallback answered the app
   * shell). That shell cannot be told from an error page in between (`htmlNote`), and a truncated
   * answer from a deployment that has the route may follow a write that ran (#2010), so the
   * message says the call may or may not have acted, and names redeploying only as the remedy
   * for the case it cannot prove.
   */
  private async parseInternal<T>(verb: string, path: string, res: Response): Promise<T> {
    return (await this.readAnswer(
      `${verb} (${path})`,
      res,
      'it may or may not have acted. If this deployment answers its app for /internal/*, it predates ' +
        'this surface: redeploy the app, or ask platform staff.',
    )) as T;
  }

  /** A platform-authenticated POST to the vertical's `/internal/*` surface. */
  /**
   * Invoke ONE operation on this deployment as a PEER vertical (#1706) — the far end of an
   * asynchronous peer call, whose caller the platform took from the scope it drained the
   * intent from. The door at the other end admits it (declared peer, switch on, operation
   * allowlisted) and every check inside runs as `{ vertical, scope }`.
   *
   * Said to be queued (`PEER_CALL_QUEUED_HEADER`), since it is: on such a call the calling app may
   * start a process in the target (K-77 step 3, a proposed amendment), and the door then names the
   * run beside the result, which `onProcess` is told. A door from before it ignores the header. The
   * mark is in the URL's query too (`PEER_CALL_QUEUED_QUERY`), which the call's envelope signs, so on a
   * call the envelope alone admits the platform entry hands the header on as proven (#4732).
   */
  async verticalInvoke(input: {
    caller: VerticalCaller;
    tenantId: TenantId;
    scopeId: ScopeId;
    operation: string;
    input?: unknown;
    idempotencyKey?: string;
    /** K-77 step 3: the process run the call started in the target, as the calling app reads it. */
    onProcess?: (run: ProcessRunStatus) => void;
  }): Promise<unknown> {
    const answer = await this.postInternal<unknown>(
      QUEUED_PEER_CALL_TARGET,
      {
        caller: input.caller,
        tenantId: input.tenantId,
        scopeId: input.scopeId,
        operation: input.operation,
        ...(input.input === undefined ? {} : { input: input.input }),
        ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }),
      },
      'peer call',
      undefined,
      // The second is for the target's line, and the one of the two the platform entry hands on
      // beside a signed call's envelope (`PEER_CALL_PLACED_HEADER`).
      { [PEER_CALL_QUEUED_HEADER]: PEER_CALL_QUEUED, [PEER_CALL_PLACED_HEADER]: PEER_CALL_PLACED_QUEUE },
    );
    const parsed = queuedPeerAnswer.safeParse(answer);
    // The run is a promise the target made about what it is still doing: one that does not parse is
    // never read as "no process", which would settle the call done while the target is still at it.
    if (!parsed.success) throw new Error('the peer call was answered in a shape this platform does not read');
    if (parsed.data.process !== undefined) input.onProcess?.(parsed.data.process);
    return parsed.data.result;
  }

  /**
   * K-77 step 3 (a proposed amendment): follow a process run the calling app started in this
   * deployment by a queued call (`verticalInvoke`'s `onProcess`). `null` when the deployment does not
   * know the run as that app's: never read as "ended".
   */
  async verticalRunStatus(input: { caller: VerticalCaller; tenantId: TenantId; scopeId: ScopeId; runId: string }): Promise<ProcessRunStatus | null> {
    const answer = await this.postInternal<unknown>(
      '/internal/vertical-run-status',
      { caller: input.caller, tenantId: input.tenantId, scopeId: input.scopeId, runId: input.runId },
      'peer call',
    );
    const parsed = z.object({ run: processRunStatus.nullable() }).safeParse(answer);
    if (!parsed.success) throw new Error('the process status was answered in a shape this platform does not read');
    return parsed.data.run;
  }

  /**
   * The producer half of a cross-vertical edge (#1705 PR 2): what the deployment serving
   * `scopeId` releases to `input.consumer` after its watermark, decided by its own exports.
   *
   * The skew rule is `systemSwitch`'s, and here it is the whole point: an EMPTY batch is a
   * real answer (nothing new), so a deployment that cannot answer must never produce one. A
   * 404 (the route does not exist) is that deployment's own proof (`routeAnswer`), and becomes a
   * 501 saying to redeploy.
   * The far end's own 501 (the route exists, the host method does not) passes through
   * verbatim. A truncated or unreadable 200 (#2010) and a JSON 200 of the wrong shape are a
   * 502, never a guess.
   */
  async exportedEvents(input: { tenantId: TenantId; scopeId: ScopeId; input: ExportReadInput }): Promise<ExportedBatch> {
    return this.crossVerticalCall('exported-events', '/internal/exported-events', input.scopeId, exportedBatch, input);
  }

  /**
   * The consumer half's first read (#1705 PR 2): the imports the deployment serving `scopeId`
   * runs, and its watermark per producer. Same skew rule: a deployment that predates the route
   * is told to redeploy, and never reads as "imports nothing" or "has read nothing", either of
   * which a pass would act on.
   */
  async importState(input: { tenantId: TenantId; scopeId: ScopeId }): Promise<ImportState> {
    const q = new URLSearchParams({ tenantId: input.tenantId, scopeId: input.scopeId });
    return this.crossVerticalCall('import-state', `/internal/import-state?${q}`, input.scopeId, importState);
  }

  /**
   * Hand a batch to the deployment serving the consumer scope (#1705 PR 2), which applies it
   * under its watermark's compare-and-set. A lost answer is safe to repeat: a batch applied
   * twice meets its own journal rows and runs nothing twice, and a stale one is refused.
   */
  async importEvents(input: { tenantId: TenantId; scopeId: ScopeId; batch: ImportBatch }): Promise<ImportResult> {
    return this.crossVerticalCall('import-events', '/internal/import-events', input.scopeId, importResult, input);
  }

  /**
   * The replay lever's far end (#1705 PR 3): move the watermark of the consumer scope this
   * deployment serves. The same skew rule, plus the write's one difference: a JSON 200 of the
   * wrong shape, or one truncated or unreadable (#2010), may follow a move that happened, so the
   * 502 says to read the edge before pulling the lever again. A 404 proves the route is absent, so nothing moved.
   */
  async importCursorMove(input: { tenantId: TenantId; scopeId: ScopeId; at: ImportCursorMoveAt }): Promise<ImportCursorMoved> {
    return this.crossVerticalCall('import-cursor', '/internal/import-cursor', input.scopeId, importCursorMoved, input, {
      write: true,
    });
  }

  /**
   * The three cross-vertical verbs' one transport and skew rule (see `exportedEvents`): a POST
   * of `body` when there is one, a GET otherwise.
   */
  private async crossVerticalCall<T>(
    verb: string,
    path: string,
    scopeId: ScopeId,
    schema: { safeParse(v: unknown): { success: true; data: T } | { success: false } },
    body?: unknown,
    opts: { write?: boolean } = {},
  ): Promise<T> {
    const lost = opts.write
      ? 'the write may have taken effect: read the edge before retrying.'
      : 'it may or may not have acted; repeating it is safe.';
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const secret = { [PLATFORM_SECRET_HEADER]: this.options.platformSecret };
    const rule = {
      legacy501: false,
      lost,
      predates:
        `the deployment serving scope ${scopeId} predates cross-app events (#1705) — redeploy the app. ` +
        `Nothing was read or delivered; the edge's watermark holds.`,
      shape: `app answered ${verb} with an unexpected shape for scope ${scopeId}` + (opts.write ? ` — ${lost}` : '.'),
    };
    return this.parsedAnswer(verb, rule, schema, () =>
      this.options.fetch(
        `${base}${path}`,
        body === undefined
          ? { method: 'GET', headers: secret }
          : { method: 'POST', headers: { ...secret, 'content-type': 'application/json' }, body: JSON.stringify(body) },
      ),
    );
  }

  /** `deadlineMs` bounds the call (#2064): past it the request is aborted and answered 504. */
  private async postInternal<T>(path: string, body: unknown, verb: string, deadlineMs?: number, headers?: Record<string, string>): Promise<T> {
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    // The request and the reading of its answer are ONE exchange, so a deadline bounds both.
    const exchange = async (signal?: AbortSignal): Promise<T> => {
      const res = await this.reach(verb, () =>
        this.options.fetch(`${base}${path}`, {
          method: 'POST',
          headers: {
            ...headers,
            'content-type': 'application/json',
            [PLATFORM_SECRET_HEADER]: this.options.platformSecret,
          },
          body: JSON.stringify(body),
          ...(signal ? { signal } : {}),
        }),
      );
      if (!res.ok) throw await this.refusal(verb, res);
      return this.parseInternal<T>(verb, path, res);
    };
    return deadlineMs === undefined ? exchange() : withDeadline(verb, deadlineMs, exchange);
  }

  /** A platform-authenticated GET to the vertical's `/internal/*` surface. */
  private async getInternal<T>(path: string, deadlineMs?: number): Promise<T> {
    if (deadlineMs !== undefined) return this.getInternalWithin<T>(path, 'introspection', deadlineMs);
    return this.parseInternal<T>('introspection', path, await this.getInternalResponse(path));
  }

  /** `getInternal`, with the request and the reading of its answer bounded as one exchange. */
  private async getInternalWithin<T>(path: string, verb: string, deadlineMs: number): Promise<T> {
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    return withDeadline(verb, deadlineMs, async (signal) => {
      const res = await this.reach(verb, () =>
        this.options.fetch(`${base}${path}`, { headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret }, signal }),
      );
      if (!res.ok) throw await this.refusal(verb, res);
      return this.parseInternal<T>(verb, path, res);
    });
  }

  /** `getInternal`'s request, answering the response itself, for a caller that reads a header too. */
  private async getInternalResponse(path: string): Promise<Response> {
    const base = this.options.baseUrl ?? 'https://vertical.invalid';
    const res = await this.reach('introspection', () =>
      this.options.fetch(`${base}${path}`, {
        headers: { [PLATFORM_SECRET_HEADER]: this.options.platformSecret },
      }),
    );
    if (!res.ok) throw await this.refusal('introspection', res);
    return res;
  }
}

/** #2450: a dump loaded into a destination's stage a page at a time, named instead of carried. */
export type StagedDump = { readonly stageId: string };

/** What `transferScope` moved, and what the export read: as `exportScopeStamped` answers it. */
export interface TransferredScope {
  /** The whole dump, or the stage it is waiting in at the destination (`restoreScope` takes both). */
  dump: ScopeDumpTable[] | StagedDump;
  loadStamp: string | null;
  revision: string | null;
  /** The dump's `_substrat_meta` rows, for `dumpMetaValue`: the one table read beside the move. */
  meta: ScopeDumpTable[];
}

/** How many times a copy is restarted because the source took a write while it was read (#2450). */
export const TRANSFER_ATTEMPTS = 3;

/**
 * The largest scope a copy into a Durable Object starts on (#2450), in bytes as the source's
 * `databaseSize` reads it (#1524). A staged load keeps its pages at the destination until the
 * commit that loads them drops them, so while it commits the destination holds the data about
 * twice, plus the indexes the load rebuilds, under a Durable Object's 10 GB of storage. A larger
 * scope would copy every page and then fail at that commit, so it is refused before the first.
 */
export const COPY_MAX_BYTES = 4 * 1024 ** 3;

/**
 * How many change batches of a moving source one attempt's catch-up reads before it gives up (#2450): a
 * source that writes faster than the copy drains its log never reaches a final batch, and the copy then
 * starts again like one torn at a quiet moment, and is refused once the attempts are spent.
 *
 * A batch that answers the revision the one before it did is not counted. Nothing was logged between
 * them, so what is left is finite: the rest of a cut, or of a log at rest, however many batches it is.
 */
export const CATCH_UP_BATCHES = 50;

/**
 * A paged copy in flight (#2450): everything needed to resume it from another request or from a
 * background job, and nothing that is the scope's data. JSON, so a job can store it.
 *
 * `cursor` is the source's next page, `null` once every page is staged. `seq` is the last page (or
 * change batch) the destination staged under `stageId`. `revision` is the source's write revision
 * as the first page read it.
 *
 * Without `capture` the copy is one copy only while every later page reads that same revision (a
 * quiet moment). With it, the first page opened a capture at the source under the stage's id, every
 * write since is logged there, and once the pages are staged the copy catches up on them in change
 * batches (`batch`, the next to ask for) until a final one: the copy is then true at the moment
 * that batch names, whatever the pages read.
 */
export interface TransferState {
  from: ScopeId;
  into: ScopeId;
  stamp: boolean;
  stageId: string;
  seq: number;
  cursor: string | null;
  revision: string | null;
  loadStamp: string | null;
  attempt: number;
  pages: number;
  rows: number;
  /** The `_substrat_meta` rows read so far, for `dumpMetaValue` once the copy is done. */
  meta: ScopeDumpPageTable[];
  /** Absent from a copy read at a quiet moment, and from a record stored before captures. */
  capture?: true;
  /** Why the copy is read at a quiet moment, for the refusal to say; absent from a captured one. */
  quiet?: QuietReason;
  batch?: number;
  /** How many change batches found the source written since the one before (`CATCH_UP_BATCHES`). */
  moving?: number;
  /** The revision the last change batch answered. */
  batchRevision?: string | null;
  /**
   * #3232: a sampled copy's plan, as its first page answered it (the floors included). Every later
   * page and change batch is read under it. Absent from a whole copy.
   */
  sample?: ScopeDumpSample;
}

/**
 * Why a copy has no capture: the source refused one over a unique index on an expression, the source
 * was built before captures (`predates`), or the destination was built before it could stage one's changes.
 */
export type QuietReason = 'expressionIndex' | 'predates' | 'destination';

/**
 * The attachment text of a scope carried onto another script (#5260). No dump carries it, so a load
 * queues extraction for every attachment it brings back: the text reads `pending`, out of the search
 * index, until a job driver has re-read every attachment's bytes. The source holds that text already.
 *
 * `begin` runs before the load: it reads the source's first page (after the copy's final batch, so a
 * text write after it moves the source's revision, which the wipe of the source is fenced on) and
 * answers it, or `null` when the text is not carried: a source built before it, or one that cannot be
 * read now. The caller then loads as it always did and the load queues extraction. Unsure is extracted
 * again, never trusted.
 *
 * `finish` runs after a load that said `carriesAttachmentText`. It takes the pages onto the
 * destination, which keeps a row only for an attachment holding the digest the row names, and on the
 * last page queues extraction for every attachment left without one. A source page that fails
 * midway ends the carry early the same way, so what was not carried is read again. A destination built
 * before the take already queued its own, and nothing is left to do. A destination the store moved under
 * is refused (409): nothing is bound after it, and the carry is tried again.
 */
export type TextCarryEnds = {
  source: Pick<VerticalClient, 'exportAttachmentTextPage'>;
  dest: Pick<VerticalClient, 'takeAttachmentText' | 'loadMarker'>;
};

export async function beginTextCarry(
  source: TextCarryEnds['source'],
  scopeId: ScopeId,
  retry: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
): Promise<AttachmentTextCarryPage | null> {
  if (typeof source.exportAttachmentTextPage !== 'function') return null;
  try {
    const first = await retry(() => source.exportAttachmentTextPage(scopeId, null));
    return first === 'predates' ? null : first;
  } catch {
    return null;
  }
}

export async function finishTextCarry(
  ends: TextCarryEnds,
  scopeId: ScopeId,
  first: AttachmentTextCarryPage,
  retry: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
): Promise<{ pages: number; rows: number; queued: number } | 'predates'> {
  const { source, dest } = ends;
  // The store as the load left it: each take answers the marker the next one is fenced on.
  const loaded = await retry(() => dest.loadMarker(scopeId));
  let expect: LoadMarker | undefined = loaded === 'unfenced' ? undefined : loaded;
  let page: AttachmentTextCarryPage = first;
  let pages = 0;
  let rows = 0;
  for (;;) {
    const last = page.next === null;
    const taken = await dest.takeAttachmentText(scopeId, page.rows, { first: pages === 0, last, ...(expect ? { expect } : {}) });
    if (taken === 'predates') return 'predates';
    if (taken === 'changed') {
      throw new ControlPlaneError(
        409,
        `scope ${scopeId}'s store was loaded or written while its attachment text was carried into it, so nothing ` +
          'was bound (#5260). Retry.',
      );
    }
    pages++;
    rows += taken.taken;
    expect = taken.marker;
    if (last) return { pages, rows, queued: taken.queued };
    const after: string = page.next!;
    let more: AttachmentTextCarryPage | 'predates' | 'failed';
    try {
      more = await retry(() => source.exportAttachmentTextPage(scopeId, after));
    } catch {
      more = 'failed';
    }
    if (more === 'predates' || more === 'failed') {
      // The source went away part way: end the carry with what it brought, and read the rest again.
      const ended = await dest.takeAttachmentText(scopeId, [], { first: false, last: true, expect });
      if (ended === 'predates') return 'predates';
      if (ended === 'changed') {
        throw new ControlPlaneError(409, `scope ${scopeId}'s store moved while its attachment text was carried into it (#5260). Retry.`);
      }
      return { pages, rows, queued: ended.queued };
    }
    page = more;
  }
}

/** A copy finished (`done`), or one still to move (`state`). */
export type TransferProgress = { done: TransferredScope } | { state: TransferState };

/** The two ends a copy reads and writes, as `transferScope` and the job use them. */
export type TransferEnds = {
  /** Without the capture verbs (a client assembled from part of one), a copy reads at a quiet moment. */
  source: Pick<VerticalClient, 'exportScope' | 'exportScopeStamped' | 'exportScopePage'> &
    Partial<Pick<VerticalClient, 'exportScopeChanges' | 'endScopeCapture' | 'databaseSize'>>;
  dest: Pick<VerticalClient, 'stageScopePage' | 'discardStagedScope'> & Partial<Pick<VerticalClient, 'stageScopeChanges'>>;
};

export interface TransferOptions {
  retry?: <T>(run: () => Promise<T>) => Promise<T>;
  attempts?: number;
  /** Default `CATCH_UP_BATCHES`. */
  catchUpBatches?: number;
  /** A carry's export: the source mints its load stamp (`exportScopeStamped`). A fork's is not. */
  stamp?: boolean;
  /**
   * Stage even a scope that fits one page (#2450). A copy that a job finishes in another isolate
   * must leave its data at the destination, never in this one's memory.
   */
  alwaysStage?: boolean;
  /**
   * Refuse (413) a source whose database is larger, before its first page is read (#2450), with
   * the size in the refusal. For a copy that lands in a Durable Object (`COPY_MAX_BYTES`); a
   * backup's does not, and a repair of a landed bind must not be refused, so neither passes it.
   * A source that cannot say (no `databaseSize`, a deployment that predates it, or one that holds
   * nothing for the scope) is copied as before.
   */
  maxBytes?: number;
  /**
   * #3232: copy a sample instead of the whole scope: the newest `sample` rows of each table, among
   * those whose parents it keeps, and the spine that follows them (`scopeDumpSample`). A source that
   * cannot read one is refused (409) before anything is staged: a copier that asked for a sample
   * never quietly copies the whole scope instead.
   */
  sample?: number;
}

/** #3232: a source asked for a sample that answered a page without one: it predates samples. */
const sampleRefused = (from: ScopeId): ControlPlaneError =>
  new ControlPlaneError(
    409,
    `scope ${from} is served by a deployment that cannot copy a sample (#3232): redeploy it on a current ` +
      '@substrat-run/adapter-cloudflare, or copy it whole. Nothing was copied.',
  );

/** `bytes` for a person: GiB or MiB with one decimal. */
const sizeLabel = (bytes: number): string =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;

/**
 * The size gate in front of a copy (#2450): refuse a source over `maxBytes`, naming its size,
 * instead of letting the copy fail part-way. Unknown is not refused: a deployment built before the
 * size read answers 404 or 501, and one that holds nothing for the scope has nothing to copy.
 */
export async function assertCopyFits(
  source: TransferEnds['source'],
  from: ScopeId,
  maxBytes: number,
  retry: <T>(run: () => Promise<T>) => Promise<T> = (run) => run(),
): Promise<void> {
  if (typeof source.databaseSize !== 'function') return;
  let bytes: number;
  try {
    bytes = await retry(() => source.databaseSize!(from));
  } catch (e) {
    if (e instanceof ControlPlaneError && (e.status === 404 || e.status === 501)) return;
    if (isScopeNotHeld(e, from)) return;
    throw e;
  }
  if (bytes <= maxBytes) return;
  throw new ControlPlaneError(
    413,
    `scope ${from} holds ${sizeLabel(bytes)} (${bytes} bytes), over the ${sizeLabel(maxBytes)} (${maxBytes} bytes) a copy ` +
      'can move: the destination holds the copy twice while it loads it. Nothing was copied (#2450).',
  );
}

/**
 * Move a scope's data out of `source` and into `dest`'s stage, a page at a time (#2450), so no
 * single call carries the whole scope: a Durable Object RPC message holds 32 MiB, and an isolate
 * 128 MB. Nothing here holds more than one page, and the destination commits from its stage in
 * `restoreScope`, in the one transaction a whole restore runs.
 *
 * A scope that fits in one page, or a source that predates the paged verbs, moves whole, exactly as
 * before. A destination that predates them gets the pages merged into one dump, which is the old
 * ceiling, and only there.
 *
 * Each page is read in one turn of the source, so it is consistent on its own. A carry's later
 * fences assume a copy that was true at one moment, and there are two ways to get one. A source
 * that can capture (#2450 step 3) logs every write from its first page on, and once the pages are
 * staged the copy catches up on them in change batches until a final batch, read in the same turn
 * as the log ran empty, names that moment. A source that cannot (an older deployment, or a table
 * with a unique expression index, which no row trigger can key) is copied at a quiet moment: the
 * pages are one read only while its write revision stays where the first page read it.
 *
 * Either way a copy that does not come true starts again, up to `TRANSFER_ATTEMPTS` times, and is
 * then refused (409) with nothing moved: a quiet-moment copy the source wrote under, or a catch-up
 * whose capture was lost (it expired, a migration moved the schema, a load replaced the store) or
 * that did not reach a final batch in `CATCH_UP_BATCHES`.
 *
 * `beginTransfer` and `transferStep` are the same copy in resumable steps, for one that outlasts a
 * request; this runs them to the end.
 */
export async function transferScope(
  source: TransferEnds['source'],
  dest: TransferEnds['dest'],
  /** The scope read at `source`, and (a fork, #2450) the scope `dest` stages into, when another. */
  scope: { from: ScopeId; to?: ScopeId },
  opts: TransferOptions = {},
): Promise<TransferredScope> {
  let progress = await beginTransfer({ source, dest }, scope, opts);
  while ('state' in progress) {
    const { state } = progress;
    try {
      progress = await transferStep({ source, dest }, state, opts);
    } catch (e) {
      // Nobody resumes a copy run in one request, so its stage and capture go with it. (A job's
      // survive a fault, for the next step to resume.)
      await abandonCopy({ source, dest }, state);
      throw e;
    }
  }
  return progress.done;
}

/**
 * Start a copy (#2450): read the source's first page and stage it. Finished at once when the scope
 * fits that page (unless `alwaysStage`), when the source predates the paged verbs, or when the
 * destination does (its pages are then merged here, as the whole dump it takes).
 *
 * The first page asks the source to capture under the stage's id. A source that refuses (412: a
 * table it cannot capture) is read again without one, and one that answers a plain page (it does
 * not echo `captured`) has its capture ended: either way the copy is read at a quiet moment. A copy
 * that catches up and fits its first page catches up here, so it is still finished at once.
 */
export async function beginTransfer(
  ends: TransferEnds,
  scope: { from: ScopeId; to?: ScopeId },
  opts: TransferOptions & {
    attempt?: number;
    /** False: read at a quiet moment, asking for no capture (a copy that met an end unable to catch up). */
    capture?: boolean;
    /** With `capture: false`, why: the attempt before this one found it out. */
    quiet?: QuietReason;
  } = {},
): Promise<TransferProgress> {
  const { source, dest } = ends;
  const retry = opts.retry ?? (<T>(run: () => Promise<T>) => run());
  const stamp = opts.stamp ?? true;
  const from = scope.from;
  const into = scope.to ?? scope.from;
  // Before anything is read or staged, and once: a restart is the same copy of the same scope.
  if (opts.maxBytes !== undefined && (opts.attempt ?? 1) === 1) await assertCopyFits(source, from, opts.maxBytes, retry);
  // The stage's id names the capture too, so whoever discards a stage ends the capture beside it.
  const stageId = ulid();
  const ask = opts.capture !== false && typeof source.exportScopeChanges === 'function';
  /** The source refused to open the capture, so it holds none. */
  let refused = false;
  // A client without the paged verbs (one a caller assembled from part of this one) is read as a
  // deployment that predates them.
  const asked = opts.sample === undefined ? {} : { sample: { rows: opts.sample } };
  const first = typeof source.exportScopePage !== 'function'
    ? ('predates' as const)
    : ask
      ? await retry(() => source.exportScopePage(from, null, { stamp, capture: stageId, ...asked })).catch(async (e: unknown) => {
        if (!captureRefusal(e, 'expressionIndex')) {
          // The capture opens with this page, so one refused as it is read here, or whose answer was lost, may
          // have left it open: the source would log each of its writes to it until it expires.
          await endCapture(ends, from, stageId);
          throw e;
        }
        refused = true;
        return retry(() => source.exportScopePage(from, null, { stamp, ...asked }));
      })
      : await retry(() => source.exportScopePage(from, null, { stamp, ...asked }));
  if (opts.sample !== undefined && (first === 'predates' || !first.sample)) {
    if (first !== 'predates' && ask && !refused) await endCapture(ends, from, stageId);
    throw sampleRefused(from);
  }
  /** The plan every later read of this copy is made under (#3232). */
  const plan = first === 'predates' || !first.sample ? {} : { sample: first.sample };
  if (first === 'predates') {
    if (!stamp) {
      const tables = await retry(() => source.exportScope(from));
      return { done: { dump: tables, loadStamp: null, revision: null, meta: doneMeta(metaOf([tables])) } };
    }
    const whole = await retry(() => source.exportScopeStamped(from));
    return { done: { dump: whole.tables, loadStamp: whole.loadStamp, revision: whole.revision, meta: doneMeta(metaOf([whole.tables])) } };
  }
  const captured = ask && first.captured === true;
  // A host that took the capture but predates the echo (#2761) still opened one: end it.
  if (ask && !captured && !refused) await endCapture(ends, from, stageId);
  if (first.next === null && !opts.alwaysStage) {
    // One page is one read whatever the source takes next, so its capture is not needed.
    if (captured) await endCapture(ends, from, stageId);
    return { done: { dump: first.tables, loadStamp: first.loadStamp, revision: first.revision, meta: doneMeta(metaOf([first.tables])) } };
  }
  let opened: { staged: boolean } | 'predates';
  try {
    opened = typeof dest.stageScopePage === 'function'
      ? await retry(() => dest.stageScopePage(into, stageId, 0, first.tables))
      : ('predates' as const);
  } catch (e) {
    if (captured) await endCapture(ends, from, stageId);
    throw e;
  }
  const state: TransferState = {
    from, into, stamp, stageId, seq: 0, cursor: first.next,
    revision: first.revision, loadStamp: first.loadStamp,
    attempt: opts.attempt ?? 1, pages: 1, rows: rowsIn(first.tables), meta: metaOf([first.tables]),
    ...(captured && opened !== 'predates'
      ? { capture: true as const, batch: 0 }
      : { quiet: refused ? 'expressionIndex' : captured ? 'destination' : (opts.quiet ?? 'predates') }),
    ...plan,
  };
  if (opened !== 'predates') {
    if (state.cursor !== null) return { state };
    if (!state.capture) return { done: doneOf(state) };
    // Caught up here, within a step's budget: a source still writing is left for the next step.
    const until = Date.now() + BEGIN_CATCH_UP_MS;
    try {
      return await transferStep(ends, state, { ...opts, until: () => Date.now() >= until });
    } catch (e) {
      // Nothing names this copy yet, so nothing else would discard its stage or end its capture.
      await abandonCopy(ends, state);
      throw e;
    }
  }
  // A destination that cannot stage takes the dump whole, so the pages are held here instead, read
  // at a quiet moment: it cannot take a change batch either.
  if (captured) await endCapture(ends, from, stageId);
  const held: ScopeDumpTable[][] = [first.tables];
  for (let cursor = first.next; cursor !== null;) {
    const at: string = cursor;
    const page = await retry(() => source.exportScopePage(from, at, { stamp, ...plan }));
    if (page === 'predates') throw stoppedPaging(from);
    if (page.revision !== first.revision) return restart(ends, state, { ...opts, capture: false }, false, 'written');
    held.push(page.tables);
    cursor = page.next;
  }
  return { done: { dump: mergeDumpPages(held), loadStamp: first.loadStamp, revision: first.revision, meta: doneMeta(metaOf(held)) } };
}

/**
 * Move the next pages of a copy (#2450), until it is staged whole or `until` says to stop (a job's
 * time budget); always at least one page. A source written since the first page starts the copy
 * again under a new stage, the old one discarded.
 *
 * `stopped` (a job being cancelled or forgotten): the copy starts nothing new. A torn copy then
 * discards its stage and answers where it was, opening no other: whoever stopped it settles it.
 *
 * Once a captured copy's pages are staged, the step catches up: each change batch the source
 * serves is staged after the last page, until a final one. A batch is staged at the first number
 * the stage has not taken (`staged: false` means it has), so a step resumed from a record older
 * than the stage (a step that faulted after staging) applies the batch served now after the one
 * staged then, and the newer rows win.
 */
export async function transferStep(
  ends: TransferEnds,
  state: TransferState,
  opts: TransferOptions & { until?: () => boolean; stopped?: () => boolean } = {},
): Promise<TransferProgress> {
  const { source, dest } = ends;
  const retry = opts.retry ?? (<T>(run: () => Promise<T>) => run());
  let next: TransferState = state;
  while (next.cursor !== null) {
    const at: string = next.cursor;
    const capture = next.capture ? { capture: next.stageId } : {};
    const sampled = next.sample ? { sample: next.sample } : {};
    const page = await retry(() => source.exportScopePage(next.from, at, { stamp: next.stamp, ...capture, ...sampled })).catch((e: unknown) => {
      // A capture that is gone (ended, expired, its schema moved) cannot vouch for the pages.
      if (next.capture && captureRefusal(e, 'gone', 'schemaMoved')) return 'lost' as const;
      throw e;
    });
    if (page === 'lost') return restart(ends, next, opts, true, 'lost');
    if (page === 'predates') throw stoppedPaging(next.from);
    if (!next.capture && page.revision !== next.revision) return restart(ends, next, opts, true, 'written');
    const seq = next.seq + 1;
    const staged = await retry(() => dest.stageScopePage(next.into, next.stageId, seq, page.tables));
    if (staged === 'predates') {
      throw new ControlPlaneError(502, `the destination of scope ${next.into} stopped staging part way; nothing was moved`);
    }
    next = {
      ...next,
      seq,
      cursor: page.next,
      pages: next.pages + 1,
      rows: next.rows + rowsIn(page.tables),
      meta: metaOf([next.meta, page.tables]),
    };
    if (next.cursor !== null && opts.until?.()) return { state: next };
  }
  while (next.capture) {
    const batch = next.batch ?? 0;
    // Stopped: no batch more, the first one included. A budget spent still lets one batch through.
    if (opts.stopped?.()) return { state: next };
    if ((next.moving ?? 0) >= (opts.catchUpBatches ?? CATCH_UP_BATCHES)) return restart(ends, next, opts, true, 'behind');
    if (batch > 0 && opts.until?.()) return { state: next };
    const at = next;
    const changes = typeof source.exportScopeChanges !== 'function'
      ? ('predates' as const)
      : await retry(() => source.exportScopeChanges!(at.from, at.stageId, batch, at.sample ? { sample: at.sample } : {})).catch((e: unknown) => {
        // Gone, or its schema moved: a final answer that was lost, asked again, is gone too.
        if (captureRefusal(e, 'gone', 'schemaMoved')) return 'lost' as const;
        throw e;
      });
    if (changes === 'lost') return restart(ends, next, opts, true, 'lost');
    // An end that cannot catch up: the copy is one read only if the source took no write since.
    if (changes === 'predates') return restart(ends, { ...next, quiet: 'predates' }, { ...opts, capture: false }, true, 'written');
    let seq = next.seq + 1;
    if (changes.tables.length > 0) {
      for (;;) {
        const staged = typeof dest.stageScopeChanges !== 'function'
          ? ('predates' as const)
          : await retry(() => dest.stageScopeChanges!(at.into, at.stageId, seq, changes.tables));
        if (staged === 'predates') return restart(ends, { ...next, quiet: 'destination' }, { ...opts, capture: false }, true, 'written');
        if (staged.staged) break;
        seq++;
      }
    } else {
      seq = next.seq;
    }
    next = {
      ...next,
      seq,
      batch: batch + 1,
      moving: (next.moving ?? 0) + (changes.revision !== null && changes.revision === next.batchRevision ? 0 : 1),
      batchRevision: changes.revision,
      rows: next.rows + rowsIn(changes.tables),
      meta: foldMeta(next.meta, changes.tables),
    };
    if (changes.final) {
      // The source ended the capture with this batch: the copy is true at the moment it names.
      const { capture: _, batch: __, moving: ___, batchRevision: ____, ...caught } = next;
      return { done: doneOf({ ...caught, revision: changes.revision }) };
    }
  }
  return { done: doneOf(next) };
}

/**
 * Why a copy's last attempt did not come true, and what to do about it, for the person whose release or
 * fork it refused. `written`: it was read at a quiet moment there never was. `behind`: the changes never
 * ran out. `lost`: the capture ended under it.
 */
type TornReason = 'written' | 'behind' | 'lost';

/**
 * A rebuild that changes no migration is released without a copy (K-79), so it is always the way out
 * for an app whose running code cannot be copied while it is used.
 */
const REBUILD_FIRST =
  'Rebuild the app on the current @substrat-run/adapter-cloudflare with no change to its database, release that, and then ' +
  'try this again; or try again when nothing writes to it.';

const tornSentence = (state: TransferState, why: TornReason): string => {
  if (why === 'lost') {
    return 'its schema changed, or the log of its writes ended, while it was copied. Try again when no migration or restore is running.';
  }
  if (why === 'behind') return `it changed more between two reads than one read carries, every time. ${REBUILD_FIRST}`;
  if (state.quiet === 'destination') {
    return (
      'the version that receives the copy was built before it could take one from an app that writes. Rebuild that one on the ' +
      'current @substrat-run/adapter-cloudflare, or try again when nothing writes to this scope.'
    );
  }
  return state.quiet === 'expressionIndex'
    ? `one of its tables has a unique index on an expression, which the version it runs cannot follow while the app writes. ${REBUILD_FIRST}`
    : `the version it runs was built before an app could be copied while it writes. ${REBUILD_FIRST}`;
};

/** A copy no attempt of which was true at one moment (#2450): 409. `why` says what to do about it. */
export class CopyNeverStill extends ControlPlaneError {
  constructor(from: ScopeId, attempts: number, readonly why: string) {
    super(
      409,
      `scope ${from} took writes while each of ${attempts} attempts was copying it, so no copy was true at ` +
        `one moment and nothing was moved (#2450): ${why}`,
    );
  }
}

/** A torn copy: discard its stage and begin again, or refuse once the attempts are spent. */
async function restart(
  ends: TransferEnds,
  state: TransferState,
  opts: TransferOptions & { stopped?: () => boolean; capture?: boolean },
  staged: boolean,
  why: TornReason,
): Promise<TransferProgress> {
  // Best effort: a stage nothing commits is replaced by the next one, and goes with a wipe. (An
  // unstaged copy holds no capture: it was ended when the destination turned out unable to stage.)
  if (staged) await abandonCopy(ends, state);
  // Stopped: a new stage would outlast whoever stopped this copy, so none is opened.
  if (opts.stopped?.()) return { state };
  const attempts = opts.attempts ?? TRANSFER_ATTEMPTS;
  if (state.attempt >= attempts) {
    throw new CopyNeverStill(state.from, attempts, tornSentence(state, why));
  }
  // A sampled copy starts again as one, planned afresh: the plan it had read a moment that is gone.
  const sample = state.sample?.rows ?? opts.sample;
  return beginTransfer(ends, { from: state.from, to: state.into }, {
    ...opts, stamp: state.stamp, attempt: state.attempt + 1,
    ...(opts.capture === false && state.quiet ? { quiet: state.quiet } : {}),
    ...(sample === undefined ? {} : { sample }),
  });
}

/**
 * End the capture `copyId` at the source (#2450), best effort: one left open expires on its own once
 * nobody reads it. Every copy that stops (failed, cancelled, superseded or restarted) calls it.
 */
export async function endCapture(
  ends: { source: Partial<Pick<VerticalClient, 'endScopeCapture'>> },
  from: ScopeId,
  copyId: string,
): Promise<void> {
  await ends.source.endScopeCapture?.(from, copyId).catch(() => undefined);
}

/**
 * Give a copy up (#2450), best effort: discard its stage at the destination and end its capture at
 * the source, the two halves every copy that stops leaves behind. An end left out is skipped (one
 * that could not be resolved); its half then waits for a wipe, or expires.
 */
export async function abandonCopy(
  ends: { source?: Partial<Pick<VerticalClient, 'endScopeCapture'>>; dest?: Pick<VerticalClient, 'discardStagedScope'> },
  state: Pick<TransferState, 'from' | 'into' | 'stageId' | 'capture'>,
): Promise<void> {
  await ends.dest?.discardStagedScope(state.into, state.stageId).catch(() => undefined);
  if (state.capture && ends.source) await endCapture({ source: ends.source }, state.from, state.stageId);
}

/** How long a copy's first request catches up before it leaves the rest to a step, ms. */
const BEGIN_CATCH_UP_MS = 20_000;

/**
 * A copy refused because the version of the app at one end was built before a copy could carry a value the
 * scope holds. Nothing was copied, and the scope is as it was where it runs. `why` says it of an install, for
 * the promote's adoption, which names the install it skipped (`adoptAndRebindOwnedScopes`).
 */
export class CopyNotCarried extends ControlPlaneError {
  constructor(message: string, readonly why: string, options?: { cause?: unknown }) {
    super(409, message, undefined, options);
  }
}

/**
 * `tables` as a deployment answered them, their cells read back, refused if one did not cross whole:
 * a deployment built before a dump's bytes were tagged answers each as an object that says nothing.
 */
function carriedWhole(answered: ScopeDumpTable[]): ScopeDumpTable[] {
  // Anything but a list is left to the reader that expects one.
  if (!Array.isArray(answered)) return answered;
  const tables = tablesFromJson(answered);
  const cell = strayCell(tables);
  if (cell) {
    const held = `table "${cell.table}", column "${cell.column}" holds bytes`;
    throw new CopyNotCarried(
      `${held}, and the version of the app that runs was built before a copy could carry them: push the app again, built with a current kernel, and serve that version first`,
      `its ${held}, and the version of the app it runs was built before a copy could carry them`,
    );
  }
  return tables;
}

/** `tables` as a load sends them, refused if one holds a value no column can: a deployment built before the rule would store it as text. */
function loadable<T extends ScopeDumpTable>(tables: readonly T[]): T[] {
  const cell = strayCell(tables);
  if (cell) throw new ControlPlaneError(409, strayCellMessage(cell));
  return jsonTables(tables);
}

/**
 * A deployment from before the tags, read by the one answer it gives them: its schema expects a list where a
 * table's `rows` are, and refuses the body for that field. It names the field in the `errors` of a problem
 * document, or (older still) in the parser's own issues, as the text of `error`. Any other 400 is a refusal
 * of the load itself, and is relayed as it is.
 */
function refusesTagsAsRows(e: ControlPlaneError): boolean {
  const paths = (issues: unknown): string[] =>
    Array.isArray(issues) ? issues.map((issue: { path?: unknown } | null) => (Array.isArray(issue?.path) ? issue.path.join('.') : String(issue?.path))) : [];
  const read = (text: unknown): unknown => {
    try {
      return typeof text === 'string' ? (JSON.parse(text) as unknown) : undefined;
    } catch {
      return undefined;
    }
  };
  const body = read(e.body) as { errors?: unknown; error?: unknown } | null | undefined;
  return e.status === 400 && [...paths(body?.errors), ...paths(read(body?.error))].some((path) => /^tables\.\d+\.rows$/.test(path));
}

/** Send a load, and say a deployment's refusal of its tags for what it is. It is refused before anything is changed. */
async function sendLoad<T>(tables: readonly { rows: unknown }[], send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (e) {
    if (!(e instanceof ControlPlaneError) || !holdsTags(tables) || !refusesTagsAsRows(e)) throw e;
    const held = 'holds bytes, an infinite number or an integer a number cannot say';
    throw new CopyNotCarried(
      `the data ${held}, and the version of the app it would be loaded into was built before a load could take them, so nothing was loaded: push the app again, built with a current kernel, first`,
      `it ${held}, and the new version of the app was built before a load could take them, so a later release built with a current kernel can move it`,
      { cause: e },
    );
  }
}

/** Whether `e` is the source's capture refusing for one of `kinds` (`CAPTURE_REFUSALS`), not another 412. */
const captureRefusal = (e: unknown, ...kinds: (keyof typeof CAPTURE_REFUSALS)[]): boolean =>
  e instanceof ControlPlaneError && e.status === 412 && kinds.some((k) => e.message.includes(CAPTURE_REFUSALS[k]));

const doneOf = (state: TransferState): TransferredScope =>
  ({ dump: { stageId: state.stageId }, loadStamp: state.loadStamp, revision: state.revision, meta: doneMeta(state.meta) });

const rowsIn = (tables: readonly ScopeDumpTable[]): number => tables.reduce((n, t) => n + t.rows.length, 0);

const stoppedPaging = (scopeId: ScopeId) =>
  new ControlPlaneError(502, `the source of scope ${scopeId} stopped answering dump pages part way; nothing was moved`);

const META = '_substrat_meta';

/**
 * The `_substrat_meta` fragments of some dump pages, merged, each row still named by its rowid
 * when every fragment carried them (a captured copy's), so a change batch can fold into it.
 */
const metaOf = (pages: readonly (readonly ScopeDumpPageTable[])[]): ScopeDumpPageTable[] => {
  let held: ScopeDumpPageTable | undefined;
  for (const t of pages.flat()) {
    if (t.name !== META) continue;
    if (!held) {
      held = { ...t, rows: [...t.rows], ...(t.rowids ? { rowids: [...t.rowids] } : {}) };
      continue;
    }
    held.rows.push(...t.rows);
    if (held.rowids && t.rowids) held.rowids.push(...t.rowids);
    else delete held.rowids;
  }
  return held ? [held] : [];
};

/** `meta` with a change batch's `_substrat_meta` change applied: by rowid, or whole when it came whole. */
const foldMeta = (meta: ScopeDumpPageTable[], tables: readonly ScopeDumpChange[]): ScopeDumpPageTable[] => {
  const change = tables.find((t) => t.name === META);
  if (!change) return meta;
  const { deleted, ...table } = change;
  if (!change.rowids) return [table];
  const held = meta[0];
  const rows = new Map<number, unknown[]>(held?.rowids ? held.rowids.map((id, i) => [id, held.rows[i]!]) : []);
  for (const id of deleted) rows.delete(id);
  change.rowids.forEach((id, i) => rows.set(id, change.rows[i]!));
  return [{ ...(held ?? table), rows: [...rows.values()], rowids: [...rows.keys()] }];
};

/** What a finished copy reports of `_substrat_meta`: its rows, the rowids left behind. */
const doneMeta = (meta: readonly ScopeDumpPageTable[]): ScopeDumpTable[] => meta.map(({ rowids: _, ...t }) => t);

/** A module table whose objects, or whose views, the dump does not name: what an app from before #2820, or before views were carried, exports. */
const lacksObjects = (tables: readonly ScopeDumpTable[]): boolean =>
  tables.some((t) => !namesSpineTable(t.name) && (t.objects === undefined || t.objectKinds?.includes('view') !== true));

/** The statuses by which an app says it cannot answer the read-only query at all. Anything else is a failure, thrown and retried. */
const CANNOT_SAY = new Set([400, 404, 501]);

/** How often a whole export is read again when the scope's schema changed while it ran. */
const OBJECT_READ_ATTEMPTS = 3;

/**
 * The scope's indexes and triggers, read through the read-only query (#517), paged by rowid so an
 * object dropped between two pages moves no other one past the cursor. `'cannot-say'` when the app
 * refuses the query; any other failure throws.
 */
async function readDumpObjects(client: Pick<VerticalClient, 'queryScope'>, scopeId: ScopeId): Promise<DumpObjectRow[] | 'cannot-say'> {
  const rows: DumpObjectRow[] = [];
  for (let after = 0; ; ) {
    let page: ScopeQueryResult;
    try {
      page = await client.queryScope(scopeId, {
        sql: `SELECT rowid AS r, type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table', 'index', 'trigger', 'view') AND sql IS NOT NULL AND rowid > ${after} ORDER BY rowid LIMIT ${SCOPE_QUERY_ROW_MAX}`,
      }, { deadlineMs: PAGE_CALL_DEADLINE_MS });
    } catch (err) {
      if (rows.length === 0 && after === 0 && err instanceof ControlPlaneError && CANNOT_SAY.has(err.status)) return 'cannot-say';
      throw err;
    }
    const at = (c: string) => page.columns.indexOf(c);
    for (const r of page.rows) {
      const [rowid, type, name, tbl, sql] = [r[at('r')], r[at('type')], r[at('name')], r[at('tbl_name')], r[at('sql')]];
      if (typeof rowid !== 'number') throw new ControlPlaneError(502, `query: the app answered the object read for scope ${scopeId} without rowids`);
      after = rowid;
      if ([type, name, tbl, sql].every((v) => typeof v === 'string')) {
        rows.push({ type: type as string, name: name as string, tbl_name: tbl as string, sql: sql as string });
      }
    }
    if (page.rows.length < SCOPE_QUERY_ROW_MAX) return rows;
  }
}

const sameObjects = (a: readonly DumpObjectRow[], b: readonly DumpObjectRow[]): boolean =>
  JSON.stringify([...a].sort((x, y) => x.name.localeCompare(y.name))) === JSON.stringify([...b].sort((x, y) => x.name.localeCompare(y.name)));

/**
 * `carried`: a whole export names its tables, so the views go under the first it carries. A page passes none: each
 * page holds other tables, and the views must be filed under the same one on every page, or a stage refuses them.
 */
const fillObjects = <T extends ScopeDumpTable>(tables: T[], rows: readonly DumpObjectRow[], carried?: readonly string[]): T[] => {
  const objectsOf = dumpObjectsOf(rows, carried);
  return tables.map((t) => {
    if (namesSpineTable(t.name)) return t;
    const read = objectsOf(t.name);
    if (t.objects === undefined) return { ...t, ...read };
    // Indexes and triggers the app's export named; the views it did not look for, from the read.
    if (t.objectKinds?.includes('view') !== true) {
      return { ...t, objects: [...t.objects, ...(read.objects ?? []).filter((o) => o.type === 'view')], objectKinds: read.objectKinds };
    }
    return t;
  });
};

/**
 * What a scope holds in the deployment serving it, for the record of a restore into it. Undefined where it
 * cannot be read: a scope that answers no query is one a person may be restoring, so it stops nothing.
 */
export async function servingObjectsOf(client: Pick<VerticalClient, 'queryScope'>, scopeId: ScopeId): Promise<DumpObjectRow[] | undefined> {
  const rows = await readDumpObjects(client, scopeId).catch(() => 'cannot-say' as const);
  return rows === 'cannot-say' ? undefined : rows;
}

/**
 * A page from an app whose own export predates carried objects (#2820) names no module table's
 * indexes or triggers. Such an app still answers the read-only query, so the platform reads them
 * from the scope and files them under their tables. A stage compares every page it takes, so one
 * read per page is enough. An app that refuses the query leaves the page as it was, and the load
 * judges it.
 */
async function withDumpObjects<T extends ScopeDumpTable>(client: Pick<VerticalClient, 'queryScope'>, scopeId: ScopeId, tables: T[]): Promise<T[]> {
  if (!lacksObjects(tables)) return tables;
  const rows = await readDumpObjects(client, scopeId);
  return rows === 'cannot-say' ? tables : fillObjects(tables, rows);
}

/**
 * A whole export from such an app: the objects are read before and after the export, and the
 * export taken again when they differ, since a migration between the two reads would otherwise
 * hand over an index without the journal row that made it.
 */
async function exportWithObjects<R>(
  client: Pick<VerticalClient, 'queryScope'>,
  scopeId: ScopeId,
  exportOnce: () => Promise<R>,
  tables: (r: R) => ScopeDumpTable[],
  withTables: (r: R, tables: ScopeDumpTable[]) => R,
): Promise<R> {
  let answer = await exportOnce();
  for (let attempt = 0; attempt < OBJECT_READ_ATTEMPTS; attempt++) {
    if (!lacksObjects(tables(answer))) return answer;
    const before = await readDumpObjects(client, scopeId);
    if (before === 'cannot-say') return answer;
    answer = await exportOnce();
    if (!lacksObjects(tables(answer))) return answer;
    const after = await readDumpObjects(client, scopeId);
    if (after !== 'cannot-say' && sameObjects(before, after)) return withTables(answer, fillObjects(tables(answer), after, tables(answer).map((t) => t.name)));
  }
  throw new ControlPlaneError(503, `export: scope ${scopeId}'s indexes, triggers and views changed during each of ${OBJECT_READ_ATTEMPTS} exports; try again`);
}
