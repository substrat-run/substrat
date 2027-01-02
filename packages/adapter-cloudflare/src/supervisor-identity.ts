/**
 * Track B (broker RFC §6.2, #3466): the signed identity a supervisor checks before it takes a relayed
 * message. The supervisor "receives every call, checks the envelope": this is that check, for the
 * one path that carries a signed caller into it, a message another app's broker relays here through
 * the router (K-74, `BROKER_RELAY_PATH`).
 *
 * **The supervisor verifies, it does not take the script's word.** The platform entry has already
 * verified the router's envelope in the script's isolate, but that isolate still runs the app's own
 * code (§6.4 is not met yet), so anything it hands the supervisor as "verified" is the app's word.
 * The door hands over what it received instead (`SignedRelayProof`: the two wire headers and the
 * exact body), and the supervisor runs K-58's verifier itself, with the router's public keys and the
 * deployment's audience from its own env.
 *
 * **What is admitted** is exactly one instance: an envelope (K-66: it binds the caller,
 * and the relay rests on no unverified caller, #3491's decision of 2026-11-30) that the
 * router signed for this deployment, naming the tenant, app and scope this supervisor serves, with
 * the relay body's tenant, target and caller equal to the signed lines (K-66: the router writes the
 * caller from its dispatch). A supervisor takes production's relays alone: one serving a named
 * environment refuses every relay, and so does every supervisor a relay naming an environment (D-83,
 * #3530: between two environments' brokers, which the router carries only while switched to) whose
 * broker it does not address yet.
 *
 * **Nothing is spent on a refusal.** Every check that can refuse is made on the decoded lines before
 * the verifier runs, and the verifier spends the nonce last, in the supervisor's own store, after the
 * signature has authenticated those same lines. A replay of an admitted proof is refused there.
 *
 * Off by default: a supervisor takes a relay only while `SUBSTRAT_SUPERVISOR_SIGNED_RELAY` is `on`
 * (`supervisorSignedRelayOn`, in contracts with the proof's shape, which the door shares).
 *
 * **The peer call is the second path** (`admitSignedPeer`): one app's call to an operation of
 * another's in the same tenant, which the router signs for the target scope with the caller it took
 * from its dispatch (`/internal/vertical-invoke`, K-66's `peer` row). The same lines are held the same
 * way, and the call the script then hands the supervisor must be the signed one: its tenant, scope,
 * caller and idempotency key. The operation and input that reach the facet are the signed body's.
 * Off unless `SUBSTRAT_SUPERVISOR_SIGNED_PEER` is `on`. A call made for a person (`onBehalf`) is not
 * admitted on this path.
 *
 * **The control plane's own peer call** comes the same way: the one it delivers from a calling app's
 * queue (`verticalInvoke`), signed on the platform's key. Its envelope names no app and no caller. The
 * audience, this deployment's own name, binds it to the app, and the caller is the signed body's, which
 * the control plane took from the scope it drained the call from. It is admitted at one target alone,
 * `QUEUED_PEER_CALL_TARGET`, and only as a queued call, which the router's never is: a queued call may
 * start a process here, so neither signer's call passes for the other's.
 */
import {
  BROKER_RELAY_PATH,
  QUEUED_PEER_CALL_TARGET,
  relayEnvelope,
  scopeId as scopeIdOf,
  type RelayEnvelope,
  type SignedPlatformProof,
  type SignedRelayProof,
  type VerticalCaller,
  entityObjectRef,
  jsonTables,
  scopeLifecycle,
  importCursorMoveAt,
  readScopeTableInput,
  entityHistoryInput,
  eventEffectsInput,
  invocationEventsInput,
  eventCauseInput,
  eventFacetInput,
  lifecycleFlowInput,
  operationSeriesShape,
  operationSeriesWindow,
  deadLettersInput,
} from '@substrat-run/contracts';
import { recordedOffFromWire, samePeerVertical, undrainedOffsetOf, type SwitchCarryWire } from '@substrat-run/kernel';
import { signedTablesOf } from './signed-dump.js';
import {
  decodeWireEnvelope,
  verifyWireEnvelope,
  wireReplayOf,
  wireVerificationKeys,
  WIRE_ENVELOPE_HEADER,
  WIRE_SIGNATURE_HEADER,
  type WireClaims,
  type WireIssuer,
  type WireNonceCache,
  type WireRefusalReason,
  type WireVerificationKeys,
} from '@substrat-run/contracts/wire-signing';

/** The one instance a supervisor serves. Every field must match the signed call exactly. */
export interface SupervisorServes {
  readonly tenantId: string;
  readonly app: string;
  readonly scopeId: string;
  /** The named environment it serves, or null for production's install. */
  readonly environment: string | null;
}

/** Why a relay was refused at the supervisor. For the log line only; the sender sees one refusal. */
export type SupervisorRelayRefusal =
  /** No envelope, no signature, or no body: nothing is verified. */
  | 'missing'
  /** The verifier refused it: the signature, the audience, the window, the target, the body or a replay (`wire` says which). */
  | 'unverified'
  | 'tenant'
  | 'app'
  | 'scope'
  | 'environment'
  /** The body is not one relay envelope, or names a target or tenant the signed lines do not. */
  | 'body'
  /** The body's caller is not the signed caller, or the signed actor is not the app itself. */
  | 'caller'
  /** A control plane's call only: signed by an issuer other than the platform. */
  | 'issuer'
  /** A peer call only: the call the script made is not the one the router signed. */
  | 'call';

export type SupervisorRelayVerdict =
  | { readonly ok: true; readonly envelope: RelayEnvelope }
  | { readonly ok: false; readonly reason: SupervisorRelayRefusal; readonly wire?: WireRefusalReason };

/** A fault of the deployment's own (no keys, no audience): thrown, never a refusal of the caller. */
export class SupervisorIdentityFault extends Error {
  override readonly name = 'SupervisorIdentityFault';
}

/** One isolate's router key set, built once per configured list. */
let routerKeys: { readonly text: string; readonly keys: Promise<WireVerificationKeys> } | undefined;

/**
 * The router's public keys, from the supervisor's own env (`SUBSTRAT_WIRE_ROUTER_KEYS`), built by the
 * verifier's own loader. An unset or blank list is a deployment fault: the switch was turned on where
 * no upload gave the keys to verify with.
 */
export function supervisorRouterKeys(text: unknown): Promise<WireVerificationKeys> {
  if (typeof text !== 'string' || text.trim() === '') {
    return Promise.reject(new SupervisorIdentityFault('scope supervisor: no router keys are configured, so no relay can be verified'));
  }
  if (routerKeys?.text !== text) routerKeys = { text, keys: wireVerificationKeys({ router: text }) };
  return routerKeys.keys;
}

/** What every signed path shares: the proof, how to verify it, and the one instance it must name. */
interface SignedInput {
  readonly proof: unknown;
  readonly keys: WireVerificationKeys;
  readonly audience: unknown;
  readonly serves: SupervisorServes;
  readonly nonces: WireNonceCache;
  readonly nowSeconds: number;
  readonly clockSeconds: () => number;
}

type Judged<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: SupervisorRelayRefusal; readonly wire?: WireRefusalReason };

/** One signed path: who signs it, for which request target, and the name a deployment fault gives it. */
interface SignedPath {
  readonly what: string;
  readonly iss: WireIssuer;
  readonly target: string;
}

/**
 * The checks every signed path makes, in one order: the proof's presence, the decoded lines, then
 * the path's own (`judgeBody`, on the parsed body), and the verifier last, which spends the nonce.
 */
async function admitSigned<T>(input: SignedInput, path: SignedPath, judgeBody: (lines: WireClaims, body: unknown) => Judged<T>): Promise<Judged<T>> {
  const { serves } = input;
  if (typeof input.audience !== 'string' || input.audience === '') {
    throw new SupervisorIdentityFault(`scope supervisor: no wire audience is configured, so no ${path.what} can be verified`);
  }
  const refuse = (reason: SupervisorRelayRefusal, wire?: WireRefusalReason): Judged<T> =>
    wire === undefined ? { ok: false, reason } : { ok: false, reason, wire };
  const proof = input.proof as Partial<SignedRelayProof> | null | undefined;
  // Empty counts as absent, as `signedRelayProofOf` reads a header: no envelope or no signature is a
  // call nothing verified, never one the verifier refused.
  if (!proof?.envelope || !proof.signature || typeof proof.envelope !== 'string' || typeof proof.signature !== 'string' || typeof proof.body !== 'string') {
    return refuse('missing');
  }
  // The lines, decoded but not yet believed. Refusing on them is safe, and spends nothing; admitting
  // waits for the verifier below, which authenticates these same bytes.
  const decoded = decodeWireEnvelope(proof.envelope);
  if (!decoded) return refuse('unverified', 'malformed');
  const lines = decoded.claims;
  if (serves.environment !== null) return refuse('environment');
  if (lines.tenantId !== serves.tenantId) return refuse('tenant');
  // The platform's call names no app: the audience, this deployment's own name, binds it to one.
  if (path.iss === 'router' && lines.vertical !== serves.app) return refuse('app');
  if (lines.scopeId !== serves.scopeId) return refuse('scope');
  if (path.iss === 'router' ? lines.actor !== 'app' || lines.callerApp === null || lines.callerScope === null : lines.actor !== 'platform') {
    return refuse('caller');
  }
  let body: unknown;
  try {
    body = JSON.parse(proof.body);
  } catch {
    return refuse('body');
  }
  const judged = judgeBody(lines, body);
  if (!judged.ok) return judged;
  let wire: WireRefusalReason | undefined;
  const verdict = await verifyWireEnvelope({
    headers: { get: (name) => (name === WIRE_ENVELOPE_HEADER ? proof.envelope! : name === WIRE_SIGNATURE_HEADER ? proof.signature! : null) },
    keys: input.keys,
    expected: {
      iss: path.iss,
      kind: 'call',
      aud: input.audience,
      method: 'POST',
      target: path.target,
      body: proof.body,
      tenantId: serves.tenantId,
      scopeId: serves.scopeId,
      replay: input.nonces,
    },
    nowSeconds: input.nowSeconds,
    clockSeconds: input.clockSeconds,
    onRefusal: (reason) => {
      wire = reason;
    },
  });
  if (!verdict.ok) return refuse('unverified', wire);
  return judged;
}

const verdictOf = <T, K extends string>(judged: Judged<T>, key: K) =>
  judged.ok ? ({ ok: true, [key]: judged.value } as { readonly ok: true } & Record<K, T>) : judged;

/**
 * Admit one relayed message at the supervisor, or refuse it. See the module header for what is
 * admitted. `nonces` is the supervisor's own store; `nowSeconds` is when the call arrived, and
 * `clockSeconds` reads the same clock again at the claim.
 */
export async function admitSignedRelay(input: SignedInput): Promise<SupervisorRelayVerdict> {
  const judged = await admitSigned(input, { what: 'relay', iss: 'router', target: BROKER_RELAY_PATH }, (lines, body): Judged<RelayEnvelope> => {
    const parsed = relayEnvelope.safeParse(body);
    if (!parsed.success) return { ok: false, reason: 'body' };
    const envelope = parsed.data;
    if (envelope.target.environment !== undefined) return { ok: false, reason: 'environment' };
    if (envelope.tenantId !== lines.tenantId || envelope.target.app !== lines.vertical || envelope.target.scopeId !== lines.scopeId) {
      return { ok: false, reason: 'body' };
    }
    if (
      envelope.caller.app !== lines.callerApp ||
      envelope.caller.scopeId !== lines.callerScope ||
      envelope.message.scopeId !== envelope.caller.scopeId
    ) {
      return { ok: false, reason: 'caller' };
    }
    return { ok: true, value: envelope };
  });
  return verdictOf(judged, 'envelope');
}

/** The peer door's path, which the router signs a peer call for (`PEER_INVOCATION_PATH` in wire-signing). */
export const SIGNED_PEER_PATH = '/internal/vertical-invoke';

/** What the script asked the supervisor to run, as its forwarded `invoke` names it. */
export interface PeerCallAsked {
  readonly tenantId: unknown;
  readonly scopeId: unknown;
  /** The caller as the host passed it on, which may be the declared spelling of the signed one (#2252). */
  readonly caller: unknown;
  readonly operation: unknown;
  readonly idempotencyKey: unknown;
  /** Whether the script made it as a call from a queue (`InvokeOptions.queued`), on which the caller may start a process. */
  readonly queued: unknown;
}

/** The signed call, as the facet then runs it: the operation and the input are the body's. */
export interface SignedPeerCall {
  readonly operation: string;
  readonly input: unknown;
  readonly caller: VerticalCaller;
}

export type SupervisorPeerVerdict =
  | { readonly ok: true; readonly call: SignedPeerCall }
  | { readonly ok: false; readonly reason: SupervisorRelayRefusal; readonly wire?: WireRefusalReason };

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Admit one peer call at the supervisor, or refuse it. See the module header. The signed body is
 * `/internal/vertical-invoke`'s, whoever signed it: `{ caller: { vertical, scope, tenantSlug? },
 * tenantId, scopeId, operation, input?, idempotencyKey?, onBehalf?, asks? }`.
 *
 * Which signer the envelope names is read before it is verified, only to choose what to hold it to: the
 * verifier then asks for that signer's key, so an envelope that names the wrong one is refused.
 */
export async function admitSignedPeer(
  input: SignedInput & {
    readonly asked: PeerCallAsked;
    /** The control plane's keys, loaded only for a call that names it: `keys` are the router's. */
    readonly platformKeys: () => Promise<WireVerificationKeys>;
  },
): Promise<SupervisorPeerVerdict> {
  const { asked } = input;
  const envelope = (input.proof as Partial<SignedRelayProof> | null | undefined)?.envelope;
  const queued = typeof envelope === 'string' && decodeWireEnvelope(envelope)?.claims.iss === 'platform';
  const judged = await admitSigned(
    queued ? { ...input, keys: await input.platformKeys() } : input,
    queued ? { what: 'queued peer call', iss: 'platform', target: QUEUED_PEER_CALL_TARGET } : { what: 'peer call', iss: 'router', target: SIGNED_PEER_PATH },
    (lines, body): Judged<SignedPeerCall> => {
      const caller = isRecord(body) ? body.caller : undefined;
      if (
        !isRecord(body) ||
        !isRecord(caller) ||
        typeof caller.vertical !== 'string' ||
        typeof caller.scope !== 'string' ||
        (caller.tenantSlug !== undefined && typeof caller.tenantSlug !== 'string') ||
        typeof body.operation !== 'string' ||
        body.operation === '' ||
        (body.idempotencyKey !== undefined && typeof body.idempotencyKey !== 'string')
      ) {
        return { ok: false, reason: 'body' };
      }
      if (body.tenantId !== lines.tenantId || body.scopeId !== lines.scopeId) return { ok: false, reason: 'body' };
      // A call for a person carries a person's actor, never `app`; refused above, and here by its body.
      if (body.onBehalf !== undefined) return { ok: false, reason: 'caller' };
      // The platform's lines name no caller, so its body's stands, held by the digest the verifier checks.
      // It never asks a person question (D-96), which only the router may say.
      if (queued ? body.asks !== undefined : caller.vertical !== lines.callerApp || caller.scope !== lines.callerScope) {
        return { ok: false, reason: 'caller' };
      }
      // The call the script made must be the signed one. The host may pass the caller on as this
      // app's `peers` declare it (`peerCallerAt`), which is one of the signed caller's spellings.
      const tenantSlug = typeof caller.tenantSlug === 'string' ? caller.tenantSlug : null;
      const forwarded = isRecord(asked.caller) ? asked.caller : {};
      const sameCaller =
        typeof forwarded.vertical === 'string' &&
        (forwarded.vertical === caller.vertical || samePeerVertical(caller.vertical, forwarded.vertical, tenantSlug)) &&
        forwarded.scope === caller.scope &&
        forwarded.asks === body.asks;
      if (
        !sameCaller ||
        asked.tenantId !== body.tenantId ||
        asked.scopeId !== body.scopeId ||
        asked.operation !== body.operation ||
        asked.idempotencyKey !== body.idempotencyKey ||
        (asked.queued === true) !== queued
      ) {
        return { ok: false, reason: 'call' };
      }
      const callerScope = scopeIdOf.safeParse(caller.scope);
      if (!callerScope.success) return { ok: false, reason: 'body' };
      return {
        ok: true,
        value: { operation: body.operation, input: withoutRowCursors(body.input), caller: { vertical: forwarded.vertical as string, scope: callerScope.data } },
      };
    },
  );
  return verdictOf(judged, 'call');
}

/** The input as the peer door hands it on (`externalInput`): never the one parameter only an internal walk sets. */
function withoutRowCursors(input: unknown): unknown {
  if (!isRecord(input) || !('rowCursors' in input)) return input;
  const { rowCursors: _internal, ...rest } = input;
  return rest;
}

// -- the control plane's calls (#3466, Track B row 25) ------------------------------------------------

/**
 * The door routes whose scope methods a supervisor holds to the control plane's own signature, and
 * which methods each may reach. A held method is one the control plane alone asks for, through these
 * routes: a call to it made any other way (the app's own code in the script's isolate, which holds the
 * scope namespace) is refused once `SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM` is on. The first group is the
 * calls that move a scope's whole data out, replace it, rewind it, redact a person in it or destroy it,
 * and the transfer routes that carry a scope in pages. Each held route has a method of its own name
 * (`…Platform`), which does what its plain twin does.
 * Every other method is forwarded as before, so the reads stay as they are until they join a group.
 *
 * **A route or method added here once a release carries `SUPERVISOR_VERIFIES_SIGNED_KEY` and
 * `DOOR_HANDS_SIGNED_KEY` needs a new value of both keys.** An app updates this package and vertical-host
 * apart: with the old values the upload would read a new supervisor behind an older door as able, and
 * that supervisor would refuse the added call, which the door hands on without its proof.
 * **A new field on a route already here does the same harm:** an older door leaves it out, and the call is refused as
 * not the signed one. So send it only where the call means nothing without it, as a load's `awaits`.
 */
export const PLATFORM_SIGNED_SCOPE_CALLS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  '/internal/export': ['exportDump', 'exportDumpStamped'],
  '/internal/restore': ['importDumpChecked', 'importDumpJudged'],
  '/internal/rewind': ['rewindToBookmark'],
  '/internal/redact-subject': ['redactSubject'],
  // A page of the subjects a coming restore owes, staged ahead of it (`owedStage`).
  '/internal/owe-erasures': ['stageOwedErasures'],
  '/internal/delete-scope': ['destroyStorage'],
  // #5260: the attachment text of a scope carried onto another script, read and taken.
  '/internal/attachment-text': ['exportAttachmentTextPlatform', 'takeAttachmentTextPlatform'],
  // The older transfer routes, held the same way: a page read, a page staged and the restore from the stage.
  '/internal/export-page': ['exportDumpPagePlatform'],
  '/internal/export-changes': ['exportDumpChangesPlatform'],
  '/internal/stage': ['stageDumpPagePlatform'],
  '/internal/stage-changes': ['stageDumpChangesPlatform'],
  '/internal/restore-staged': ['commitStagedDumpCheckedPlatform', 'commitStagedDumpJudgedPlatform'],
  '/internal/load-marker': ['loadMarkerPlatform'],
  '/internal/move-seal': ['moveSealPlatform'],
  // What a carry leaves behind, and the copies a rollback or a staff resolution lets go of.
  '/internal/wipe-carried': ['wipeCarriedPlatform'],
  '/internal/kept-copy': ['keptCopyPlatform'],
  '/internal/kept-copy/release': ['releaseKeptCopyPlatform'],
  '/internal/kept-copy/discard': ['discardKeptCopy'],
  '/internal/stage/discard': ['discardStagedDumpPlatform'],
  '/internal/capture/end': ['endDumpCapturePlatform'],
  // The platform's own policy writes on a scope: a lifecycle delivered, one entity grant and one capability revoked.
  '/internal/lifecycle': ['setLifecycle'],
  '/internal/entity-grants/revoke': ['revokeEntityGrantPlatform'],
  '/internal/capabilities/revoke': ['revokeCapabilityPlatform'],
  '/internal/read-subject': ['readSubjectPlatform'],
  '/internal/tables': ['introspectTablesIfHeldPlatform'],
  '/internal/tables/:table': ['introspectTableIfHeldPlatform'],
  '/internal/query': ['introspectQueryIfHeldPlatform'],
  // A staff read the app declares: its own read-only statements, each asked of this scope under the one call.
  '/internal/staff-read/:name': ['introspectQueryIfHeldPlatform'],
  '/internal/history': ['entityHistoryIfHeldPlatform'],
  '/internal/migrations': ['appliedMigrationsIfHeldPlatform'],
  '/internal/database-size': ['databaseSizeIfHeldPlatform'],
  '/internal/invocation': ['invocationEventsIfHeldPlatform'],
  '/internal/cause': ['eventCauseIfHeldPlatform'],
  '/internal/facets': ['facetEventsIfHeldPlatform'],
  '/internal/lifecycle-flow': ['lifecycleFlowIfHeldPlatform'],
  '/internal/operation-series': ['operationSeriesIfHeldPlatform'],
  '/internal/bookmarks': ['migrationBookmarksIfHeldPlatform'],
  '/internal/effects': ['eventEffectsIfHeldPlatform'],
  '/internal/dead-letters': ['deadLettersIfHeldPlatform'],
  '/internal/undrained-events': ['undrainedEventsReadIfHeldPlatform'],
  '/internal/members/role': ['changeScopeRoleBoundedPlatform'],
  '/internal/members/remove': ['revokeScopeRolesBoundedPlatform'],
  '/internal/role-seats/take-back': ['revokeScopeRolePlatform'],
  '/internal/system-switch': ['switchSystemSchedulesPlatform'],
  '/internal/system-grants': ['systemGrantsStatusPlatform'],
  '/internal/peer-grants': ['peerGrantsStatusPlatform'],
  '/internal/mark-copy': ['markCopyPlatform'],
  '/internal/clear-copy-mark': ['clearCopyMarkPlatform'],
  '/internal/mark-drained': ['markEventsDrainedPlatform'],
  '/internal/prune-report-ack': ['acknowledgeOutboxPruneReport'],
  '/internal/redrain-events': ['redrainEventsPlatform'],
  '/internal/platform-requests/retry': ['retryPlatformRequestPlatform'],
  '/internal/executor-deliveries/retry': ['retryExecutorDeliveryPlatform'],
  '/internal/platform-requests/settle': ['settlePlatformRequestPlatform', 'settlePlatformRequestWithEventPlatform'],
  '/internal/connector-grant': ['writeConnectionKeyPlatform'],
  '/internal/connector-entity-grant': ['writeConnectionKeyPlatform'],
  '/internal/connector-revoke': ['revokeConnectionKeyPlatform'],
  '/internal/import-cursor': ['importCursorMovePlatform'],
  // D-84: the same calls on a plugin's own scope. Routes of their own: a door built before them answers 404, where
  // the app's own route would take a plugin's scope for one of the app's.
  '/internal/plugins/export': ['exportDump'],
  '/internal/plugins/restore': ['importDumpChecked', 'importDumpJudged'],
  '/internal/plugins/delete-scope': ['destroyStorage'],
  '/internal/plugins/redact-subject': ['redactSubject'],
  '/internal/plugins/read-subject': ['readSubjectPlatform'],
});

/**
 * A method answered to its platform name alone once the relay is on: the plain name is refused to every
 * caller, so no call reaches the method by it. Nothing but the door's own host method calls the plain
 * name of these, and it calls the platform's.
 */
export const PLATFORM_ONLY_NAMES: Readonly<Record<string, string>> = Object.freeze({
  commitStagedDumpJudged: 'commitStagedDumpJudgedPlatform',
});

/**
 * The methods a host serving a call of the control plane's makes by another name: a read the platform's
 * door makes asks for its `…Platform` twin, so the supervisor can hold it. Reads the app's own code makes
 * keep their plain names.
 */
export const PLATFORM_READ_TWINS: Readonly<Record<string, string>> = Object.freeze({
  readSubject: 'readSubjectPlatform',
  introspectTablesIfHeld: 'introspectTablesIfHeldPlatform',
  introspectTableIfHeld: 'introspectTableIfHeldPlatform',
  introspectQueryIfHeld: 'introspectQueryIfHeldPlatform',
  entityHistoryIfHeld: 'entityHistoryIfHeldPlatform',
  appliedMigrationsIfHeld: 'appliedMigrationsIfHeldPlatform',
  databaseSizeIfHeld: 'databaseSizeIfHeldPlatform',
  invocationEventsIfHeld: 'invocationEventsIfHeldPlatform',
  eventCauseIfHeld: 'eventCauseIfHeldPlatform',
  facetEventsIfHeld: 'facetEventsIfHeldPlatform',
  lifecycleFlowIfHeld: 'lifecycleFlowIfHeldPlatform',
  operationSeriesIfHeld: 'operationSeriesIfHeldPlatform',
  migrationBookmarksIfHeld: 'migrationBookmarksIfHeldPlatform',
  eventEffectsIfHeld: 'eventEffectsIfHeldPlatform',
  deadLettersIfHeld: 'deadLettersIfHeldPlatform',
  undrainedEventsReadIfHeld: 'undrainedEventsReadIfHeldPlatform',
});

/** The twins' own names: the methods whose replay keeps no nonce. */
const READ_TWIN_METHODS: ReadonlySet<string> = new Set(Object.values(PLATFORM_READ_TWINS));

/** Every method `PLATFORM_SIGNED_SCOPE_CALLS` names: the ones a supervisor holds to a signature. */
export const PLATFORM_HELD_SCOPE_METHODS: ReadonlySet<string> = new Set(Object.values(PLATFORM_SIGNED_SCOPE_CALLS).flat());

/** One isolate's platform key set, built once per configured list. */
let platformKeys: { readonly text: string; readonly keys: Promise<WireVerificationKeys> } | undefined;

/**
 * The control plane's public keys, from the supervisor's own env (`SUBSTRAT_WIRE_PLATFORM_KEYS`). An
 * unset or blank list is a deployment fault, as the router's is.
 */
export function supervisorPlatformKeys(text: unknown): Promise<WireVerificationKeys> {
  if (typeof text !== 'string' || text.trim() === '') {
    return Promise.reject(new SupervisorIdentityFault("scope supervisor: no platform keys are configured, so no control plane's call can be verified"));
  }
  if (platformKeys?.text !== text) platformKeys = { text, keys: wireVerificationKeys({ platform: text }) };
  return platformKeys.keys;
}

/**
 * What the supervisor serves, for a call of the control plane's: its tenant may not be pinned yet. A
 * platform call's envelope names no app; the audience, this deployment's own name, binds it to one.
 */
export interface PlatformCallServes {
  /** The pinned tenant, or null before any platform call pinned one (a fresh scope's restore). */
  readonly tenantId: string | null;
  readonly scopeId: string;
}

export type SupervisorPlatformVerdict =
  | {
      readonly ok: true;
      readonly tenantId: string;
      /** The arguments to run the method with: a restore's dump is the signed body's, read once here. */
      readonly args: readonly unknown[];
    }
  | {
      readonly ok: false;
      /** `route`: the signed target does not reach the method; `call`: the arguments are not the signed body's; `clock`: they are, but a time the host stamped is further from the supervisor's clock than the margin. */
      readonly reason: SupervisorRelayRefusal | 'route' | 'call' | 'clock';
      readonly wire?: WireRefusalReason;
    };

/** One value as JSON with every object's keys in order, so two spellings of one value compare equal. */
function canonical(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, (v as Record<string, unknown>)[k]]))
      : v,
  );
}
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/** A kept copy's mark as the release route hands it on: the fields it knows, so one a later platform adds refuses nothing. */
const keptMarkAsParsed = (mark: unknown): unknown => {
  if (!isRecord(mark)) return mark;
  const { carriedTo, keptAt, revision, leftAgain, clearedOnly } = mark;
  return {
    carriedTo, keptAt, revision,
    ...(isRecord(leftAgain) ? { leftAgain: { to: leftAgain.to, at: leftAgain.at } } : {}),
    ...(isRecord(clearedOnly) ? { clearedOnly: { revision: clearedOnly.revision } } : {}),
  };
};

/**
 * How far a time the host stamped itself may sit from the supervisor's clock. The host reads its
 * clock moments before the call (after its own checks and a migration pass), and both run in one
 * deployment, so a legitimate gap is seconds. A stamp far ahead could push a cursor or an expiry
 * out of reach, and far behind could reopen what was closed, so five minutes is wide for the
 * first and nowhere near what moves either.
 */
export const HOST_STAMP_MARGIN_MS = 5 * 60 * 1000;

/** A time the host stamped, as an ISO instant or epoch milliseconds, within the margin of `nowMs`. */
function stampedNear(stamp: unknown, nowMs: number, skew?: ClockSkew): boolean {
  const at = typeof stamp === 'number' ? stamp : typeof stamp === 'string' ? Date.parse(stamp) : Number.NaN;
  const near = Number.isFinite(at) && Math.abs(at - nowMs) <= HOST_STAMP_MARGIN_MS;
  // Given a `skew`, the time is only noted and the rest of the call is still judged: a call whose
  // arguments are wrong in another way is the call's refusal, not the clock's.
  if (!near && skew) {
    skew.refused = true;
    return true;
  }
  return near;
}

/** Set when a host-stamped time was out of the margin, so a refusal for it says clock and not argument. */
export interface ClockSkew {
  refused: boolean;
}

/** The writer the host stamps on a platform write: these keys, and the attribution the host itself may add, and no others. */
function exactKeys(value: unknown, keys: readonly string[]): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const have = Object.keys(value);
  return keys.every((k) => have.includes(k)) && have.every((k) => keys.includes(k));
}

/** A staged fragment as the door hands it on: its schema keeps these fields of each table, and no others. */
const FRAGMENT_KEYS = ['name', 'ddl', 'columns', 'rows', 'objects', 'objectKinds', 'rowids', 'deleted'] as const;
function doorFragment(table: unknown): unknown {
  if (table === null || typeof table !== 'object') return table;
  const t = table as Record<string, unknown>;
  return Object.fromEntries(FRAGMENT_KEYS.filter((k) => t[k] !== undefined).map((k) => [k, t[k]]));
}

/**
 * Staged fragments as the signed body writes them, their cells tagged: `canonical` tells no two buffers
 * apart, takes an infinite number for null and throws on a bigint. Undefined, which equals no signed list,
 * where one does not hold rows of cells.
 */
function fragmentsAsSigned(tables: unknown): unknown {
  const holdsRows = (t: unknown): t is { rows: unknown[][] } => {
    const rows = (t as { rows?: unknown } | null | undefined)?.rows;
    return Array.isArray(rows) && rows.every((row) => Array.isArray(row));
  };
  return Array.isArray(tables) && tables.every(holdsRows) ? jsonTables(tables) : undefined;
}

/** The load options the restore door builds from its body (`loadLocal`), and no others. */
const DOOR_LOAD_KEYS = new Set(['switchOff', 'sourceScopeId', 'exact', 'loadStamp', 'awaits', 'markCopy', 'provisionedFor', 'expect', 'fence', 'carriesAttachmentText', 'owedErasures', 'owedStage', 'acceptSchemaLoss']);

/**
 * The owed erasures a restore's body asks for, as the host hands them on (`owedLoadOptions`): the stage
 * the body names, else its list when it has one, else none. A list longer than one call is staged by the
 * platform before the restore, so the body names its stage; one the host would stage itself under an id
 * of its own matches no body, and is refused.
 */
function signedOwed(body: Record<string, unknown>): { owedErasures?: unknown; owedStage?: unknown } {
  if (typeof body.owedStage === 'string') return { owedStage: body.owedStage };
  return Array.isArray(body.owedErasures) && body.owedErasures.length > 0 ? { owedErasures: body.owedErasures } : {};
}

/**
 * A restore's arguments against its signed body: the scope and the load options the door derives, and
 * the dump left out (`null`), since the body is its one copy. Answers the arguments with the body's
 * dump in its place, or null to refuse; a call that carries a dump of its own is refused.
 */
function sameLoad(args: readonly unknown[], body: Record<string, unknown>, scopeId: string, judged: boolean, nowMs: number, skew?: ClockSkew): readonly unknown[] | null {
  if (args.length !== (judged ? 4 : 3) || args[0] !== null || args[1] !== scopeId) return null;
  const tables = signedTablesOf(body);
  if (!tables) return null;
  return sameLoadOptions(args, body, judged, nowMs, skew) ? [tables, ...args.slice(1)] : null;
}

/** A load staged page by page: the stage named in the body in the dump's place, and the same options. */
function sameStagedLoad(args: readonly unknown[], body: Record<string, unknown>, scopeId: string, judged: boolean, nowMs: number, skew?: ClockSkew): readonly unknown[] | null {
  if (args.length !== (judged ? 4 : 3) || typeof body.stageId !== 'string' || args[0] !== body.stageId || args[1] !== scopeId) return null;
  return sameLoadOptions(args, body, judged, nowMs, skew) ? args : null;
}

/** The load options (and, judged, the role repair's tenant) a restore's body asks for. */
function sameLoadOptions(args: readonly unknown[], body: Record<string, unknown>, judged: boolean, nowMs: number, skew?: ClockSkew): boolean {
  const load = args[2];
  if (load === null || typeof load !== 'object' || !Object.keys(load).every((k) => DOOR_LOAD_KEYS.has(k))) return false;
  const { switchOff, ...rest } = load as Record<string, unknown>;
  const { at: switchedAt, ...carried } = (switchOff ?? {}) as Record<string, unknown>;
  // The time the host took the carried switch-off at is its own stamp, held to the supervisor's clock.
  if (switchOff !== undefined && !stampedNear(switchedAt, nowMs, skew)) return false;
  const expected = recordedOffFromWire(body as SwitchCarryWire);
  if (switchOff === undefined ? expected !== undefined : !same(carried, expected)) return false;
  if (
    !same(rest, {
      sourceScopeId: body.sourceScopeId,
      exact: body.exact,
      loadStamp: body.loadStamp,
      // The move the store is shut for, until it is opened by that name.
      ...(body.awaits !== undefined ? { awaits: body.awaits } : {}),
      markCopy: body.markCopy !== undefined,
      provisionedFor: body.tenantId,
      expect: body.expect,
      fence: body.fence,
      // #5260: present only when the door was told the text follows the load.
      ...(body.carriesAttachmentText === true ? { carriesAttachmentText: true } : {}),
      // The subjects the directory has erased, owed by the load: the signed list or stage, and no other.
      ...signedOwed(body),
      // A person's reason to load past a schema loss, word for word as the control plane signed it.
      ...(body.acceptSchemaLoss !== undefined ? { acceptSchemaLoss: body.acceptSchemaLoss } : {}),
    })
  ) {
    return false;
  }
  // The role repair is the app's own roles (its code), judged by the scope; only its tenant is the call's.
  if (judged && (args[3] as { tenantId?: unknown } | null)?.tenantId !== body.tenantId) return false;
  return true;
}

/**
 * Whether the arguments the script passed are the ones the signed body asks for: the proof is the
 * control plane's word on its body, and the app's code in the same isolate could otherwise spend it
 * first on arguments of its own (another subject, bookmark or dump).
 */
export function signedArguments(
  method: string,
  args: readonly unknown[],
  body: Record<string, unknown>,
  scopeId: string,
  /** The signed target's query: a GET's arguments are in it, since its body is empty. */
  query: URLSearchParams,
  /** The signed target's path: a connection key's two routes tell the grant from the entity grant by it. */
  path: string,
  /** The supervisor's clock, in epoch milliseconds, for a time the host stamped itself. */
  nowMs: number,
  /** Told when the only refusal was a host-stamped time out of the margin. */
  skew?: ClockSkew,
): readonly unknown[] | null {
  const held = (ok: boolean) => (ok ? args : null);
  switch (method) {
    case 'exportDump':
    case 'exportDumpStamped':
    case 'destroyStorage':
      return held(args.length === 0);
    case 'redactSubject':
      return held(args.length === 1 && typeof body.subjectId === 'string' && args[0] === body.subjectId);
    case 'stageOwedErasures':
      return held(
        args.length === 2 &&
        typeof body.stageId === 'string' && args[0] === body.stageId &&
        Array.isArray(body.subjects) && same(args[1], body.subjects),
      );
    case 'rewindToBookmark': {
      const opts = args[1] as { force?: unknown } | undefined;
      return held(
        args.length <= 2 &&
        typeof body.bookmark === 'string' &&
        args[0] === body.bookmark &&
        (opts === undefined || (typeof opts === 'object' && opts !== null && Object.keys(opts).every((k) => k === 'force'))) &&
        (opts?.force ?? false) === (body.force ?? false),
      );
    }
    // #5260: the page the door was signed for, read after an attachment id, and the rows it was signed to take.
    case 'exportAttachmentTextPlatform': {
      const opts = args[1] as { maxBytes?: unknown } | undefined;
      const asked = query.get('maxBytes');
      return held(
        args.length <= 2 &&
        (args[0] ?? null) === (query.get('after') || null) &&
        (opts === undefined ||
          (typeof opts === 'object' && opts !== null && Object.keys(opts).every((k) => k === 'maxBytes') &&
            (opts.maxBytes === undefined ? asked === null : String(opts.maxBytes) === asked))),
      );
    }
    case 'takeAttachmentTextPlatform': {
      const opts = args[1] as Record<string, unknown> | undefined;
      return held(
        args.length === 2 &&
        same(args[0], body.rows) &&
        opts !== undefined && opts !== null && typeof opts === 'object' &&
        Object.keys(opts).every((k) => k === 'first' || k === 'last' || k === 'expect') &&
        opts.first === body.first &&
        opts.last === body.last &&
        same(opts.expect, body.expect),
      );
    }
    // The older transfer routes: a page read, a page staged, a batch of changes staged and the restore from the stage.
    case 'exportDumpPagePlatform': {
      const opts = args[1] as { stamp?: unknown; maxBytes?: unknown; capture?: unknown; sample?: unknown } | undefined;
      if (query.get('scopeId') !== scopeId || args.length !== 2 || opts === undefined || opts === null || typeof opts !== 'object') return null;
      if (!Object.keys(opts).every((k) => k === 'stamp' || k === 'capture' || k === 'sample')) return null;
      const sample = query.get('sample');
      let sampled: unknown;
      try {
        sampled = sample ? JSON.parse(sample) : undefined;
      } catch {
        return null;
      }
      return held(
        (args[0] ?? null) === (query.get('cursor') || null) &&
        opts.stamp === (query.get('stamp') === '1') &&
        (opts.capture ?? null) === (query.get('capture') || null) &&
        same(opts.sample ?? null, sampled ?? null),
      );
    }
    case 'exportDumpChangesPlatform': {
      const opts = args[2] as { sample?: unknown } | undefined;
      return held(
        args.length === 3 &&
        typeof body.copyId === 'string' && args[0] === body.copyId &&
        typeof body.seq === 'number' && args[1] === body.seq &&
        opts !== undefined && opts !== null && typeof opts === 'object' &&
        Object.keys(opts).every((k) => k === 'sample') &&
        same(opts.sample ?? null, body.sample ?? null),
      );
    }
    case 'stageDumpPagePlatform':
    case 'stageDumpChangesPlatform':
      return held(
        args.length === 3 &&
        typeof body.stageId === 'string' && args[0] === body.stageId &&
        typeof body.seq === 'number' && args[1] === body.seq &&
        Array.isArray(body.tables) && same(fragmentsAsSigned(args[2]), body.tables.map(doorFragment)),
      );
    case 'commitStagedDumpCheckedPlatform':
      return sameStagedLoad(args, body, scopeId, false, nowMs, skew);
    case 'commitStagedDumpJudgedPlatform':
      return sameStagedLoad(args, body, scopeId, true, nowMs, skew);
    case 'wipeCarriedPlatform': {
      const opts = args[3] as Record<string, unknown> | undefined;
      const asked = Object.fromEntries(
        Object.entries({ expectRevision: body.expectRevision, expectAwaits: body.expectAwaits, notAfter: body.notAfter, protectIfChanged: body.protectIfChanged }).filter(([, v]) => v !== undefined),
      );
      if (opts === undefined || opts === null || typeof opts !== 'object') return null;
      const { markCopy, ...rest } = opts;
      return held(
        args.length === 4 &&
        args[0] === scopeId &&
        same(args[1], body.expectLoadStamp) &&
        same(args[2], { to: body.carriedTo, at: body.at }) &&
        same(rest, asked) &&
        markCopy === (body.markCopy !== undefined),
      );
    }
    case 'keptCopyPlatform':
      return held(args.length === 0 && query.get('scopeId') === scopeId);
    case 'releaseKeptCopyPlatform':
      return held(
        args.length === (body.mark !== undefined ? 4 : body.loadStamp !== undefined ? 3 : 2) &&
        same(args[0], body.revision) &&
        args[1] === (body.markCopy !== undefined) &&
        (args.length === 2 || same(args[2], body.loadStamp)) &&
        (body.mark === undefined || same(args[3], keptMarkAsParsed(body.mark))),
      );
    case 'discardKeptCopy':
      return held(
        args.length === (body.loadStamp !== undefined ? 5 : 4) &&
        args[0] === scopeId &&
        same(args[1], body.revision) &&
        same(args[2], { to: body.carriedTo, at: body.at }) &&
        args[3] === (body.markCopy !== undefined) &&
        (body.loadStamp === undefined || same(args[4], body.loadStamp)),
      );
    case 'setLifecycle': {
      // The host passes the lifecycle as the schema parses it, so the body's is judged parsed the same way.
      const asked = scopeLifecycle.safeParse(body.lifecycle);
      return held(args.length === 2 && asked.success && same(args[0], asked.data) && (args[1] ?? null) === (body.tenantId ?? null));
    }
    case 'switchSystemSchedulesPlatform':
      return held(
        args.length === 6 &&
        args[0] === body.moduleId &&
        args[1] === scopeId &&
        args[2] === body.to &&
        stampedNear(args[3], nowMs, skew) &&
        args[4] === (body.tenantHeld ?? false) &&
        (args[5] ?? null) === (body.fence ?? null),
      );
    case 'systemGrantsStatusPlatform':
    case 'peerGrantsStatusPlatform':
      return held(args.length === 0 && query.get('scopeId') === scopeId);
    case 'revokeCapabilityPlatform':
      return held(args.length === 2 && args[0] === body.capabilityId && args[1] === body.actor);
    case 'revokeEntityGrantPlatform': {
      const writer = args[4] as { tenantId?: unknown; door?: unknown; actor?: unknown } | undefined;
      let object: string;
      try {
        object = entityObjectRef(body.entity as never, 'revokeEntityGrant');
      } catch {
        return null;
      }
      return held(
        args.length === 5 &&
        args[0] === `principal:${String(body.principalId)}` &&
        args[1] === `granted:${String(body.permission)}` &&
        args[2] === object &&
        stampedNear(args[3], nowMs, skew) &&
        exactKeys(writer, ['tenantId', 'door', 'actor']) &&
        writer !== undefined && writer !== null && typeof writer === 'object' &&
        writer.tenantId === body.tenantId &&
        writer.door === 'revokeEntityGrant' &&
        writer.actor === body.actor,
      );
    }
    case 'changeScopeRoleBoundedPlatform': {
      const writer = args[6] as { door?: unknown; actor?: unknown } | undefined;
      return held(
        args.length === 7 &&
        args[0] === body.tenantId &&
        args[1] === body.scopeId &&
        args[2] === body.caller &&
        args[3] === body.principal &&
        args[4] === body.from &&
        args[5] === body.to &&
        exactKeys(writer, ['door', 'actor']) &&
        writer !== undefined && writer !== null && typeof writer === 'object' &&
        writer.door === 'changeScopeRoleBounded' &&
        writer.actor === body.caller,
      );
    }
    case 'migrationBookmarksIfHeldPlatform':
      return held(args.length === 0 && query.get('scopeId') === scopeId);
    case 'eventEffectsIfHeldPlatform': {
      const asked = eventEffectsInput.safeParse({
        eventId: query.get('eventId') ?? undefined,
        maxNodes: query.get('maxNodes') ? Number(query.get('maxNodes')) : undefined,
      });
      return held(args.length === 1 && asked.success && query.get('scopeId') === scopeId && same(args[0], asked.data));
    }
    case 'deadLettersIfHeldPlatform': {
      const asked = deadLettersInput.safeParse({
        limit: query.get('limit') ? Number(query.get('limit')) : undefined,
        cursor: query.get('cursor') ?? undefined,
      });
      return held(args.length === 1 && asked.success && query.get('scopeId') === scopeId && same(args[0], asked.data));
    }
    case 'undrainedEventsReadIfHeldPlatform': {
      const limit = Number(query.get('limit') ?? 200);
      const offset = Number(query.get('offset') ?? 0);
      return held(
        args.length === 2 && query.get('scopeId') === scopeId && Number.isInteger(limit) && Number.isInteger(offset) &&
        args[0] === Math.min(Math.max(limit, 1), 1000) && args[1] === undrainedOffsetOf(offset),
      );
    }
    case 'invocationEventsIfHeldPlatform': {
      const asked = invocationEventsInput.safeParse({
        invocationId: query.get('invocationId') ?? undefined,
        limit: query.get('limit') ? Number(query.get('limit')) : undefined,
      });
      return held(args.length === 1 && asked.success && query.get('scopeId') === scopeId && same(args[0], asked.data));
    }
    case 'eventCauseIfHeldPlatform': {
      const asked = eventCauseInput.safeParse({
        eventId: query.get('eventId') ?? undefined,
        maxDepth: query.get('maxDepth') ? Number(query.get('maxDepth')) : undefined,
      });
      return held(args.length === 1 && asked.success && query.get('scopeId') === scopeId && same(args[0], asked.data));
    }
    case 'facetEventsIfHeldPlatform': {
      const field = query.get('field');
      const asked = eventFacetInput.safeParse({
        groupBy: field !== null ? { kind: 'payload', field } : { kind: query.get('groupBy') ?? undefined },
        type: query.get('type') ?? undefined,
        since: query.get('since') ?? undefined,
        until: query.get('until') ?? undefined,
        limit: query.get('limit') ? Number(query.get('limit')) : undefined,
      });
      return held(args.length === 1 && asked.success && query.get('scopeId') === scopeId && same(args[0], asked.data));
    }
    case 'lifecycleFlowIfHeldPlatform': {
      const { scopeId: _s, ...rest } = body;
      const asked = lifecycleFlowInput.safeParse(rest);
      return held(args.length === 1 && asked.success && same(args[0], asked.data));
    }
    case 'operationSeriesIfHeldPlatform': {
      const { scopeId: _s, ...rest } = body;
      const asked = operationSeriesShape.superRefine(operationSeriesWindow).safeParse(rest);
      return held(args.length === 1 && asked.success && same(args[0], asked.data));
    }
    case 'introspectTablesIfHeldPlatform':
    case 'appliedMigrationsIfHeldPlatform':
    case 'databaseSizeIfHeldPlatform':
      return held(args.length === 0 && query.get('scopeId') === scopeId);
    case 'introspectTableIfHeldPlatform': {
      const asked = readScopeTableInput.safeParse({
        table: decodeURIComponent(path.slice('/internal/tables/'.length)),
        limit: query.get('limit') ? Number(query.get('limit')) : undefined,
        offset: query.get('offset') ? Number(query.get('offset')) : undefined,
      });
      return held(
        args.length === 3 && asked.success && query.get('scopeId') === scopeId && query.get('held') === '1' &&
        args[0] === asked.data.table && args[1] === asked.data.limit && args[2] === asked.data.offset,
      );
    }
    case 'introspectQueryIfHeldPlatform':
      // A staff read is the app's own code asking its read-only statements of this scope, so the call signs the
      // route, the scope and the tenant, not a statement: each is one string, with bound values only when there are some.
      if (path.startsWith('/internal/staff-read/')) {
        return held(typeof args[0] === 'string' && (args.length === 1 || (args.length === 2 && Array.isArray(args[1]))));
      }
      return held(args.length === 1 && typeof body.sql === 'string' && args[0] === body.sql);
    case 'entityHistoryIfHeldPlatform': {
      const asked = entityHistoryInput.safeParse({
        entityType: query.get('entityType') ?? undefined,
        entityId: query.get('entityId') ?? undefined,
        limit: query.get('limit') ? Number(query.get('limit')) : undefined,
        cursor: query.get('cursor') ?? undefined,
      });
      return held(args.length === 1 && asked.success && query.get('scopeId') === scopeId && same(args[0], asked.data));
    }
    case 'revokeScopeRolesBoundedPlatform': {
      const writer = args[4] as { door?: unknown; actor?: unknown } | undefined;
      return held(
        args.length === 5 &&
        args[0] === body.tenantId &&
        args[1] === body.scopeId &&
        args[2] === body.caller &&
        args[3] === body.principal &&
        exactKeys(writer, ['door', 'actor']) &&
        writer !== undefined && writer !== null && typeof writer === 'object' &&
        writer.door === 'revokeScopeRolesBounded' &&
        writer.actor === body.caller,
      );
    }
    case 'revokeScopeRolePlatform': {
      const writer = args[4] as { door?: unknown; actor?: unknown } | undefined;
      return held(
        args.length === 5 &&
        args[0] === `principal:${String(body.principal)}` &&
        args[1] === `role:${String(body.roleKey)}` &&
        args[2] === `scope:${scopeId}` &&
        body.scopeId === scopeId &&
        stampedNear(args[3], nowMs, skew) &&
        exactKeys(writer, ['door', 'actor']) &&
        writer !== undefined && writer !== null && typeof writer === 'object' &&
        writer.door === 'revokeScopeRole' &&
        writer.actor === 'unattributed',
      );
    }
    case 'readSubjectPlatform':
      return held(
        args.length === 2 &&
          typeof body.subjectId === 'string' &&
          args[0] === body.subjectId &&
          same(args[1], { ...(body.cursor ? { cursor: body.cursor } : {}), ...(body.limit ? { limit: body.limit } : {}) }),
      );
    case 'markCopyPlatform':
      return held(args.length === 0);
    case 'clearCopyMarkPlatform':
      return held(body.expect === undefined || body.expect === null ? args.length === 0 : args.length === 1 && same(args[0], body.expect));
    case 'markEventsDrainedPlatform':
      return held(args.length === 2 && Array.isArray(body.eventIds) && same(args[0], body.eventIds) && args[1] === body.drainedAt);
    case 'acknowledgeOutboxPruneReport':
      return held(args.length === 1 && typeof body.upTo === 'number' && args[0] === body.upTo);
    case 'redrainEventsPlatform':
      return held(args.length === 1 && typeof body.drainedBefore === 'string' && args[0] === body.drainedBefore);
    case 'retryPlatformRequestPlatform':
      return held(args.length === 1 && typeof body.id === 'string' && args[0] === body.id);
    case 'retryExecutorDeliveryPlatform':
      return held(args.length === 2 && typeof body.eventId === 'string' && args[0] === body.eventId && args[1] === `executor:${String(body.executorId)}`);
    // The body decides which of the two settles runs: one with an event goes by the verb that writes it, any other by the plain one.
    case 'settlePlatformRequestPlatform':
      return held(
        !body.event &&
        args.length === 5 &&
        args[0] === body.id &&
        args[1] === body.status &&
        args[2] === (body.result === undefined ? null : JSON.stringify(body.result)) &&
        args[3] === (body.lastError ?? null) &&
        args[4] === (body.failure == null ? null : JSON.stringify(body.failure)),
      );
    case 'settlePlatformRequestWithEventPlatform': {
      const outcome = args[3] as Record<string, unknown> | null | undefined;
      return held(
        !!body.event &&
        args.length === 4 &&
        args[0] === body.tenantId &&
        args[1] === scopeId &&
        args[2] === body.id &&
        outcome !== null && outcome !== undefined && typeof outcome === 'object' &&
        Object.keys(outcome).every((k) => k === 'status' || k === 'result' || k === 'lastError' || k === 'failure' || k === 'event') &&
        outcome.status === body.status &&
        same(outcome.result ?? null, body.result ?? null) &&
        (outcome.lastError ?? null) === (body.lastError ?? null) &&
        same(outcome.failure ?? null, body.failure ?? null) &&
        same(outcome.event, body.event),
      );
    }
    case 'writeConnectionKeyPlatform': {
      // The key is the body's, on the scope (`connector-grant`) or the one entity it names (`connector-entity-grant`).
      let object: string;
      if (path === '/internal/connector-entity-grant') {
        try {
          object = entityObjectRef(body.entity as never, 'connectorGrantLocal');
        } catch {
          return null;
        }
      } else if (body.entity !== undefined) {
        return null;
      } else {
        object = `scope:${scopeId}`;
      }
      return held(
        args.length === 4 &&
        args[0] === `connection:${String(body.connectionId)}` &&
        args[1] === `granted:${String(body.permission)}` &&
        args[2] === object &&
        args[3] === (body.expiresAt ?? null),
      );
    }
    case 'revokeConnectionKeyPlatform':
      return held(
        args.length === 3 &&
        args[0] === `connection:${String(body.connectionId)}` &&
        args[1] === `granted:${String(body.permission)}` &&
        stampedNear(args[2], nowMs),
      );
    case 'importCursorMovePlatform': {
      const asked = importCursorMoveAt.safeParse(body.at);
      const move = args[0] as Record<string, unknown> | null | undefined;
      if (!asked.success || args.length !== 1 || move === null || move === undefined || typeof move !== 'object') return null;
      const { now, ...rest } = move;
      return held(same(rest, asked.data) && stampedNear(now, nowMs));
    }
    case 'discardStagedDumpPlatform':
      return held(args.length === 1 && typeof body.stageId === 'string' && args[0] === body.stageId);
    case 'endDumpCapturePlatform':
      return held(args.length === 1 && typeof body.copyId === 'string' && args[0] === body.copyId);
    case 'loadMarkerPlatform':
      return held(args.length === 0 && query.get('scopeId') === scopeId);
    case 'moveSealPlatform': {
      const { scopeId: _named, ...call } = body;
      return held(args.length === 1 && same(args[0], call));
    }
    case 'importDumpChecked':
      return sameLoad(args, body, scopeId, false, nowMs, skew);
    case 'importDumpJudged':
      return sameLoad(args, body, scopeId, true, nowMs, skew);
    default:
      return null;
  }
}

/**
 * Admit one held method's call at the supervisor, or refuse it: a version 2 `call` the control plane
 * signed (issuer `platform`, actor `platform`) for this deployment (the audience, which names the app),
 * naming the tenant this supervisor has pinned (any tenant before a pin, which the signed one then is)
 * and its own scope,
 * through a door route that may reach `method` (`PLATFORM_SIGNED_SCOPE_CALLS`), with the request line
 * and body the signature binds. The verifier spends the nonce last, in the supervisor's own store.
 */
export async function admitSignedPlatform(input: {
  readonly proof: unknown;
  readonly method: string;
  /** The arguments the method is to run with, held to the signed body. */
  readonly args: readonly unknown[];
  readonly keys: WireVerificationKeys;
  readonly audience: unknown;
  readonly serves: PlatformCallServes;
  readonly nonces: WireNonceCache;
  readonly nowSeconds: number;
  readonly clockSeconds: () => number;
}): Promise<SupervisorPlatformVerdict> {
  const { serves } = input;
  if (typeof input.audience !== 'string' || input.audience === '') {
    throw new SupervisorIdentityFault("scope supervisor: no wire audience is configured, so no control plane's call can be verified");
  }
  const refuse = (reason: SupervisorRelayRefusal | 'route' | 'call' | 'clock', wire?: WireRefusalReason): SupervisorPlatformVerdict =>
    wire === undefined ? { ok: false, reason } : { ok: false, reason, wire };
  const proof = input.proof as Partial<SignedPlatformProof> | null | undefined;
  if (
    !proof?.envelope ||
    !proof.signature ||
    typeof proof.envelope !== 'string' ||
    typeof proof.signature !== 'string' ||
    typeof proof.body !== 'string' ||
    typeof proof.method !== 'string' ||
    typeof proof.target !== 'string'
  ) {
    return refuse('missing');
  }
  const decoded = decodeWireEnvelope(proof.envelope);
  if (!decoded) return refuse('unverified', 'malformed');
  const lines = decoded.claims;
  if (lines.iss !== 'platform' || lines.kind !== 'call' || lines.actor !== 'platform') return refuse('issuer');
  if (lines.tenantId === null || (serves.tenantId !== null && lines.tenantId !== serves.tenantId)) return refuse('tenant');
  if (lines.scopeId !== serves.scopeId) return refuse('scope');
  // The route the door received the call on, and whether it may reach this method. The path is read
  // off the signed target, which the verifier below holds to the envelope's digest.
  let path: string;
  let query: URLSearchParams;
  try {
    const target = new URL(proof.target, 'https://door.invalid');
    path = target.pathname;
    query = target.searchParams;
  } catch {
    return refuse('route');
  }
  const route = path.startsWith('/internal/tables/')
    ? '/internal/tables/:table'
    : path.startsWith('/internal/staff-read/')
      ? '/internal/staff-read/:name'
      : path;
  const reaches = Object.hasOwn(PLATFORM_SIGNED_SCOPE_CALLS, route) ? PLATFORM_SIGNED_SCOPE_CALLS[route]! : [];
  if (!reaches.includes(input.method)) return refuse('route');
  // The arguments, against the body the verifier below holds to the envelope's digest. A body that is
  // not a JSON object binds none (a GET's is empty).
  let body: Record<string, unknown> = {};
  if (proof.body !== '') {
    try {
      const parsed: unknown = JSON.parse(proof.body);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return refuse('call');
      body = parsed as Record<string, unknown>;
    } catch {
      return refuse('call');
    }
  }
  if (body.tenantId !== undefined && body.tenantId !== lines.tenantId) return refuse('call');
  if (body.scopeId !== undefined && body.scopeId !== serves.scopeId) return refuse('call');
  // A call whose signed target names another scope is not this scope's, whatever the method then compares.
  if (query.has('scopeId') && query.get('scopeId') !== serves.scopeId) return refuse('call');
  // A GET carries its scope in its target (its body is empty), so one that names none is not this scope's call.
  if (proof.method === 'GET' && !query.has('scopeId')) return refuse('call');
  const skew: ClockSkew = { refused: false };
  const args = signedArguments(input.method, input.args, body, serves.scopeId, query, path, input.nowSeconds * 1000, skew);
  if (args === null) return refuse('call');
  if (skew.refused) return refuse('clock');
  let wire: WireRefusalReason | undefined;
  const verdict = await verifyWireEnvelope({
    headers: { get: (name) => (name === WIRE_ENVELOPE_HEADER ? proof.envelope! : name === WIRE_SIGNATURE_HEADER ? proof.signature! : null) },
    keys: input.keys,
    expected: {
      iss: 'platform',
      kind: 'call',
      aud: input.audience,
      method: proof.method,
      target: proof.target,
      body: proof.body,
      tenantId: lines.tenantId,
      scopeId: serves.scopeId,
      // A read the platform's door makes by its `…Platform` twin (`PLATFORM_READ_TWINS`) keeps no nonce here: it changes
      // nothing, and a replay inside its window returns what the scope's own code reads anyway. Every other call spends
      // one, a GET included: a method that stamps or opens something answers a GET, and a new one is held to a nonce
      // until it is named as a twin.
      replay: wireReplayOf(proof.method, path) === 'none' && READ_TWIN_METHODS.has(input.method) ? 'none' : input.nonces,
    },
    nowSeconds: input.nowSeconds,
    clockSeconds: input.clockSeconds,
    onRefusal: (reason) => {
      wire = reason;
    },
  });
  if (!verdict.ok) return refuse('unverified', wire);
  return { ok: true, tenantId: lines.tenantId, args };
}
