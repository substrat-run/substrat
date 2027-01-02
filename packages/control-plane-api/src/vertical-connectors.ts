import {
  CONNECTOR_DISPATCH_KIND_PREFIX,
  VERTICAL_CONNECTOR_BINDING_PREFIX,
  connectionProbe,
  connectorBindResult,
  callConnectionFor,
  credentialForCode,
  injectsAnyField,
  connectorCallConnection,
  connectorCallResponse,
  connectorStateFullLine,
  isConnectionLevelConnectorRole,
  connectorStateOverOf,
  connectorStateUsageOf,
  connectorStateUsageRow,
  CONNECTOR_STATE_NOTICE_PERCENT,
  CONNECTOR_STATE_USAGE_KEY,
  type ConnectorStateUsageRow,
  CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS,
  connectorCallState,
  connectorConnectionSweepResult,
  connectorDispatchPayload,
  connectorSweepResult,
  errorCodeOf,
  scopeId as scopeIdSchema,
  typedAddressHost,
  typedHostFieldOf,
  VERTICAL_CONNECTOR_HOST_KEY,
  verticalConnectorBinding,
  verticalConnectorBindingKey,
  verticalConnectorHost,
  verticalConnectorStateKey,
  verticalConnectorStatePrefix,
  type Connection,
  type ConnectionReach,
  type ConnectionId,
  z,
  type ConnectionProbe,
  type ConnectorCallConnection,
  type ConnectorHostRelease,
  type ConnectorCallRequest,
  type ConnectorCallFailure,
  type ConnectorCallResponse,
  type ConnectorCallState,
  type ConnectorWebhookDelivery,
  type ManifestConnectors,
  type PlatformActorId,
  type ConnectorPersonWait,
  type Scope,
  type ScopeId,
  type TenantId,
  type VerticalConnectorBinding,
  type VerticalConnectorDeclaration,
  sourcePresignAnswer,
  sourcePresignSampleAnswer,
  sourceProcessAnswer,
  type SourcePresignAnswer,
  type SourcePresignDeclaration,
  type SourcePresignRequest,
  type SourceProcessAnswer,
  type SourceProcessDeclaration,
  type SourceProcessRequest,
  sourceBindingModeKey,
  SOURCE_CREDENTIAL_GENERATION_KEY,
  sourceBindingLabelKey,
  storedSourceBindingLabel,
  sourceBindingModeOf,
  fileSourceRoot,
  type FileSourceChange,
  type SourceBindingMode,
  type SourceUploadAnswer,
  type SourceUploadCall,
  type SourceUploadDeclaration,
} from '@substrat-run/contracts';
import { isPrimaryScope, lifecycleRefusal, runningVersionOf, ulid, type ConnectionBinder, type ConnectorSweeper, type ScopeHost, type SecretBox, type ServingPointer } from '@substrat-run/kernel';
import { sessionKeyFor } from './connector-session-key.js';
import type { ConnectionScopeBinding } from '@substrat-run/control-plane-client';
import type { ConnectionInspector } from './api.js';
import { unboundSecretFields } from './credential-binding-reads.js';
import type { PlatformRequestHandler } from './platform-drain.js';
import { attributeFailure, ConnectorCallFailed, terminalFailureNote } from './failure-attribution.js';
import { failureFacts, type FailureFacts } from './failure-facts.js';
import { isTerminalDispatchFailure } from './provider-error.js';
import type { ScopeSync } from './connection-binding-relay.js';
import { checkSourceReadHeaders, sourceHeaderCheckFact, type SourceHeaderCheckDeps } from './source-read-headers.js';
import { endSourceUploads, type SourceUploadEndDeps } from './source-upload-relay.js';
import { adoptSourceUploadPending } from './source-upload-pending.js';
import type { SourceBindingModeOptions } from './source-binding-mode.js';
import { recordSourceUploadFailure } from './source-upload-failure.js';
import { platformS3UploadCalls } from './source-upload-s3.js';

/**
 * The platform side of a vertical-defined connector (docs/architecture/vertical-connectors.md §6):
 * the sweeper, binder, inspector and dispatch handler the control plane falls back to for a
 * `<namespace>.<name>` provider. Each keeps what the platform keeps for a first-party connector —
 * the sealed credential, the bindings, the connector state, the connection's health — and runs the
 * provider code by calling into the vertical's own deployment, one connection's worth per call.
 *
 * The transport is injected (`call`): the hosted control plane reaches the router's
 * `ConnectorCalls` entrypoint, which dispatches with the target version's `outbound` policy.
 */

/** Which deployment a call goes to, and the policy the router dispatches it under. */
export interface VerticalConnectorTarget {
  deploymentRef: string;
  slug: string;
  tenantId: string;
  scopeId: string | null;
  hosts: string[];
  /** D-98 (#4846): the host of the address this connection's customer typed in, which this one call may reach beside `hosts`. */
  connectionHost?: string;
  /** A typed credential's trial alone: that credential, sealed (`connectorCallTarget.candidate`). */
  candidate?: string;
  /** D-91: this release runs on the platform's host (`connectorCallTarget.hostRelease`); the transport writes it. */
  hostRelease?: ConnectorHostRelease;
}

export interface VerticalConnectorDeps {
  host: ScopeHost;
  /**
   * #4315 (source-item-presign.md §5.8): settle an upload session in the scope's deployment. Given where
   * uploads are on (`SOURCE_ITEM_UPLOAD`), an unbind first aborts the open uploads the platform started
   * through the binding (`endSourceUploads`), while the binding is still there to call through. Absent,
   * an unbind only unbinds.
   */
  settleSourceUpload?: SourceUploadEndDeps['settle'];
  /** The actor the dispatch handler reads its connection row as. */
  actor: PlatformActorId;
  /** The declaration and the deployment that runs it: the scope's own running version when scopeId is given, else the vertical's serving version. */
  resolve(input: {
    tenantId: TenantId;
    vertical: string;
    scopeId: ScopeId | null;
    provider: string;
    /**
     * #3530 step 6: the scope that owns the connection the call is made through, null for the
     * tenant's. A scoped call into a scope that is not an install is resolved only when this names
     * that scope and the scope is a named environment given connections of its own; absent reads as
     * no such proof, so the call is refused.
     */
    connectionOwner?: string | null;
  }): Promise<{ declaration: VerticalConnectorDeclaration; target: VerticalConnectorTarget } | { refused: string; held?: true }>;
  call(target: VerticalConnectorTarget, request: ConnectorCallRequest): Promise<{ status: number; body: unknown }>;
  now(): string;
  /** How long a call made under a scope's state lease may run, from the lease's taking (its `until`, less the lease's length), before its answer is dropped. Defaults to {@link LEASE_CALL_MS}. */
  leaseCallMs?: number;
  /**
   * #3377: settle a routed event by the HTTP status the vertical's failed answer carries, as a
   * first-party dispatch is settled (#618: a non-retryable 4xx is final). Off (unset), a failure that
   * is not a refusal is retried, as it always was. What the vertical says beyond the status is its
   * own claim and is not taken at its word ({@link verticalFailureOf}). Set from
   * `VERTICAL_CONNECTOR_FAILURE_FACTS`, which no environment sets yet.
   */
  failureFacts?: boolean;
  /**
   * D-98 (#4846): the platform's own domains, given where a call carries the host its connection's
   * customer typed in ({@link callThrough}). Absent or empty, no call does, and such a connector reaches
   * what its version declares: an address is judged against these domains, and with none every one is refused.
   */
  typedHosts?: readonly string[];
  /**
   * #3476: seal a typed credential for the one call that tries it (`sealCredentialCandidate`), for a
   * connector with a field its code is not handed. Absent where this control plane resolves no injected
   * credential: such a trial then says so and calls nothing, so the tenant's credential is never blamed
   * for the platform's missing half.
   */
  sealCandidate?(candidate: { tenantId: TenantId; vertical: string; provider: string; secret: Record<string, string> }): Promise<string>;
  /**
   * What a connection's session key is kept sealed with (`connector-session-key.ts`). Absent, a call of a
   * connector that declares `sessionKey` is not made.
   */
  sessionKeyBox?: SecretBox;
  /**
   * #4315 §4.9: run the header check of a connector that declares `presign` when a folder is bound and
   * when the connection is tested, and record it on the connection. Absent, neither runs, and a read
   * runs it when one is due ({@link sourceReadHeadersAdmit}). `host` is this deps' own.
   *
   * Its `fetch` and `platformDomains` are also how the calls of an upload the platform signs (#4315 §17)
   * leave (`sendToTypedHost`, the one path the platform reaches a typed host by): absent, no upload is
   * served either.
   */
  sourceHeaderCheck?: Omit<SourceHeaderCheckDeps, 'host'>;
  /**
   * The same sender, for the upload relay alone: present wherever uploads are on, with the header check
   * off. It runs no check at a bind or a test. The uploads' own gate is `SOURCE_ITEM_UPLOAD`.
   */
  typedHostSender?: Omit<SourceHeaderCheckDeps, 'host'>;
  /**
   * #4315 (A2): the mode door's options, given where uploads are on. With them, the scope's first bind of a
   * connector that declares uploads consumes the choice its credential form recorded before the folder was bound
   * (`adoptSourceUploadPending`). A function, so the door's own deps can be built from these.
   */
  sourceModes?: () => SourceBindingModeOptions | undefined;
}

/**
 * #4315 §4.9: run and record the header check for `connection` through its binding to `scopeId`, where
 * the deps carry one and the connector signs. Never throws, and never fails what called it: a bind or a
 * test whose check could not run is still a bind or a test; the connection then has no pass, and a read
 * runs the check when it is due.
 */
async function headerCheckThrough(deps: VerticalConnectorDeps, connection: Connection, scopeId: ScopeId) {
  if (!deps.sourceHeaderCheck) return null;
  try {
    const prepared = await verticalConnectorPresigner(deps)(connection, scopeId);
    if (!prepared.ok) return null;
    return await checkSourceReadHeaders({ ...deps.sourceHeaderCheck, host: deps.host }, connection, prepared);
  } catch {
    return null;
  }
}

/** The directory and registry reads {@link resolveVerticalConnectorTarget} decides from. */
export interface VerticalConnectorReads {
  scope(tenantId: TenantId, scopeId: ScopeId): Promise<Pick<Scope, 'status' | 'vertical' | 'kind' | 'forkedFrom' | 'verticalVersionId' | 'servingRef'> | null | undefined>;
  /** What the vertical's stable serving script runs, or null before its first in-place serve. */
  serving(vertical: string): Promise<ServingPointer | null>;
  /** The version the vertical's `prod` channel points at, or null. */
  prodVersionId(vertical: string): Promise<string | null>;
  version(vertical: string, versionId: string): Promise<{ deploymentRef: string | null; outbound?: string[] | null } | null | undefined>;
  /** The connectors the version's STORED manifest declares (`connectorsOfManifestJson`). */
  connectors(vertical: string, versionId: string): Promise<ManifestConnectors>;
  /** #3530 step 6: which connections the scope's effects may go through (`HostAdmin.connectionReach`). */
  reach(tenantId: TenantId, scopeId: ScopeId): Promise<ConnectionReach>;
}

/** {@link VerticalConnectorReads} over a host's directory and registry, read as `actor`. */
export function verticalConnectorReadsOf(
  host: Pick<ScopeHost, 'admin'> & { versionConnectors(vertical: string, versionId: string): Promise<ManifestConnectors> },
  actor: PlatformActorId,
): VerticalConnectorReads {
  return {
    scope: (tenantId, scopeId) => host.admin.getScopeRecord(actor, tenantId, scopeId),
    serving: async (vertical) => {
      const serving = await host.admin.verticalServing(actor, vertical);
      // K-65 (#3539 part 2): with the earlier majors, so a scope on one runs its major's version.
      return serving ? { ref: serving.ref, versionId: serving.versionId, ...(serving.earlier ? { earlier: serving.earlier } : {}) } : null;
    },
    prodVersionId: async (vertical) => (await host.admin.listChannels(actor, vertical)).find((c) => c.channel === 'prod')?.versionId ?? null,
    version: (vertical, versionId) => host.admin.getVersion(actor, versionId, vertical),
    connectors: (vertical, versionId) => host.versionConnectors(vertical, versionId),
    reach: (tenantId, scopeId) => host.admin.connectionReach(actor, tenantId, scopeId),
  };
}

/**
 * Which declaration a call runs and where it goes (§6.3, §6.4) — `VerticalConnectorDeps.resolve`.
 * A scoped call runs the scope's RUNNING version (`runningVersionOf`) in the deployment that holds
 * its data: its serving script, else that version's own. A connection-level call runs the
 * vertical's serving version, else its prod channel's. The declaration is read off that version's
 * stored manifest on every call, so a promote that drops a connector stops it at the next one; the
 * hosts are that version's declared `outbound`.
 */
export async function resolveVerticalConnectorTarget(
  reads: VerticalConnectorReads,
  { tenantId, vertical, scopeId, provider, connectionOwner }: Parameters<VerticalConnectorDeps['resolve']>[0],
): ReturnType<VerticalConnectorDeps['resolve']> {
  let versionId: string | null;
  let deploymentRef: string | null = null;
  if (scopeId) {
    const scope = await reads.scope(tenantId, scopeId);
    if (!scope || scope.vertical !== vertical) return { refused: `scope ${scopeId} is not an install of '${vertical}' in tenant ${tenantId}` };
    // A scope runs its work only while it is active, as every other door holds it (`assertLive`), in
    // the same words. `held` tells a caller that waits for the scope from one that was misconfigured.
    const held = lifecycleRefusal({ scope: scope.status, tenant: 'active' }, { tenantId, scopeId });
    if (held !== null) return { refused: held, held: true };
    // #3530 step 6: a scope that is not an install calls out only through a connection of its own,
    // and only while it is a named environment given connections of its own. The tenant's
    // connections are production's, and an environment never inherits them.
    if (!isPrimaryScope(scope)) {
      if (connectionOwner !== scopeId || (await reads.reach(tenantId, scopeId)) !== 'own') {
        return { refused: `scope ${scopeId} is a preview or a fork, and those cause no outbound effects but through connections of their own` };
      }
    }
    // The serving pointer matters only to a scope on the serving script (`runningVersionOf`).
    const serving = scope.servingRef ? await reads.serving(vertical) : null;
    versionId = runningVersionOf(scope, serving);
    deploymentRef = scope.servingRef ?? null;
  } else {
    const serving = await reads.serving(vertical);
    if (serving) {
      versionId = serving.versionId;
      deploymentRef = serving.ref;
    } else {
      versionId = await reads.prodVersionId(vertical);
    }
  }
  if (!versionId) return { refused: `no version of '${vertical}' runs${scopeId ? ` for scope ${scopeId}` : ''}` };
  const version = await reads.version(vertical, versionId);
  if (!version) return { refused: `version ${versionId} of '${vertical}' is not in the registry` };
  deploymentRef ??= version.deploymentRef;
  if (!deploymentRef) return { refused: `version ${versionId} of '${vertical}' has no deployment` };
  const fact = await reads.connectors(vertical, versionId);
  if (fact.kind === 'unreadable') return { refused: `the connectors version ${versionId} of '${vertical}' declares cannot be read: ${fact.reason}` };
  const declaration = fact.kind === 'connectors' ? fact.rows.find((d) => d.provider === provider) : undefined;
  if (!declaration) return { refused: `version ${versionId} of '${vertical}' does not declare the connector '${provider}'` };
  return { declaration, target: { deploymentRef, slug: vertical, tenantId, scopeId, hosts: version.outbound ?? [] } };
}

/** The host typed into the field `declaration` says holds one, or null when there is none a call may reach. */
function typedHostIn(deps: Pick<VerticalConnectorDeps, 'typedHosts'>, declaration: VerticalConnectorDeclaration, secret: Readonly<Record<string, string>>): string | null {
  const field = deps.typedHosts && typedHostFieldOf(declaration);
  if (!field) return null;
  const address = typedAddressHost(secret[field.key] ?? '', deps.typedHosts!);
  return 'host' in address ? address.host : null;
}

/**
 * Where one call goes and the connection it carries, both from ONE opening of the credential, so the host
 * a call may reach is always the address in the very credential it carries (D-98, #4846). The host is
 * given only while it is the one a person typed in on a platform surface (`VERTICAL_CONNECTOR_HOST_KEY`,
 * which dies with the connection): an address saved any other way, one changed since the credential was
 * opened and a disconnected connection's all open nothing, and the call reaches what the version declares.
 */
async function callThrough(
  deps: VerticalConnectorDeps,
  resolved: { declaration: VerticalConnectorDeclaration; target: VerticalConnectorTarget },
  opened: ConnectorCallConnection,
  row: ConnectionRow,
): Promise<{ target: VerticalConnectorTarget; connection: ConnectorCallConnection }> {
  const connection = callConnectionFor(resolved.declaration, opened);
  if (resolved.declaration.sessionKey) connection.sessionKey = await sessionKeyFor(deps, opened, () => openFor(deps, row));
  // A connection answered from a recording reaches no host (D-93 Q4).
  const host = opened.recorded ? null : typedHostIn(deps, resolved.declaration, opened.secret);
  if (host === null) return { target: resolved.target, connection };
  const typed = verticalConnectorHost.safeParse(await deps.host.admin.getConnectorState(opened.id, VERTICAL_CONNECTOR_HOST_KEY, { tenantId: opened.tenantId }));
  return { target: typed.success && typed.data.host === host ? { ...resolved.target, connectionHost: host } : resolved.target, connection };
}

type ConnectionRow = Pick<Connection, 'id' | 'tenantId' | 'vertical' | 'provider' | 'externalAccountRef' | 'ownerScopeId'>;
/** A failed call carries the vertical's answer (`answer`) when it produced one; a call that never answered carries none. */
type CallOutcome = { ok: true; result: unknown } | { ok: false; refused: boolean; error: string; answer?: ConnectorCallFailure };

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const USE_ERROR_MAX = 600;

/**
 * The live credential for `row`, as a call carries it. Refused when the live connection for its
 * (tenant, vertical, provider, account, owner) is not `row` itself: the credential that is sent and
 * the connection the call's uses and state are recorded against must be the same row.
 */
async function openFor(deps: Pick<VerticalConnectorDeps, 'host'>, row: ConnectionRow): Promise<ConnectorCallConnection> {
  const open = await deps.host.admin.openConnection(
    row.tenantId,
    row.vertical,
    row.provider,
    row.externalAccountRef ?? undefined,
    row.ownerScopeId ?? undefined,
    { recorded: true },
  );
  if (!open) throw new Error(`no live '${row.provider}' connection for tenant ${row.tenantId} / app '${row.vertical}'`);
  if (open.id !== row.id) {
    throw new Error(
      `connection ${row.id} is not the live '${row.provider}' connection for tenant ${row.tenantId} / app ` +
        `'${row.vertical}' (that is ${open.id}): the credential sent and the connection recorded must be the same`,
    );
  }
  for (const [key, value] of Object.entries(open.secret as Record<string, unknown>)) {
    if (typeof value !== 'string') {
      throw new Error(`the stored credential of connection ${row.id} holds a non-string value under '${key}'; a namespaced connector is handed strings only`);
    }
  }
  return connectorCallConnection.parse({
    id: open.id,
    tenantId: row.tenantId,
    vertical: row.vertical,
    provider: row.provider,
    externalAccountRef: row.externalAccountRef,
    expiresAt: open.expiresAt,
    secret: open.secret,
    // D-93 Q4: the app's host answers the connector from it, and `answerOf` admits the call no egress host.
    ...(open.recorded ? { recorded: open.recorded } : {}),
  });
}

/** A connection as its row names it: the id, and the tenant every directory call on it carries (K-68). */
type OwnedConnection = Pick<Connection, 'id' | 'tenantId'>;

/** The connector's state for one call — the connection's, or one scope's — without its storage prefix. */
export async function stateOf(host: ScopeHost, connection: OwnedConnection, scopeId: string | null): Promise<ConnectorCallState> {
  const prefix = verticalConnectorStatePrefix(scopeId);
  const rows = await host.admin.listConnectorState(connection.id, prefix, { tenantId: connection.tenantId });
  const parsed = connectorCallState.safeParse(
    rows.filter((r) => r.value !== null).map((r) => ({ key: r.key.slice(prefix.length), value: r.value })),
  );
  if (!parsed.success) {
    const over = connectorStateOverOf(rows.filter((r) => r.value !== null).map((r) => ({ key: r.key.slice(prefix.length), value: r.value })));
    if (over) {
      // Stored over a limit, so no call can carry it: said on the connection, where the tenant reads it.
      const line = connectorStateFullLine(over, scopeId === null ? 'connection' : 'app');
      await recordStateFull(host, connection, line);
      throw new StateFull(line);
    }
    throw new Error(
      `the connector state of ${scopeId === null ? 'the connection' : `scope ${scopeId}`} does not fit one call: ${parsed.error.issues[0]?.message ?? 'invalid'}`,
    );
  }
  return parsed.data;
}

/** Stored state over a limit, whose line {@link stateOf} has already recorded on the connection. */
export class StateFull extends Error {}

/**
 * A state limit's line, recorded as a failed use of the connection (§6.2), so its last error, which the
 * Integrations page shows, says which limit and where. Recorded after the call's own uses: a use that
 * worked clears the last error.
 */
export async function recordStateFull(host: ScopeHost, connection: OwnedConnection, line: string): Promise<void> {
  await host.admin.recordConnectionUse(connection.id, { ok: false, error: line.slice(0, USE_ERROR_MAX) }, { tenantId: connection.tenantId });
}

/**
 * Make one call and apply its answer (§6.2, §6.3). A succeeded call's state writes land, then its
 * recorded uses; a failed one's uses only, so a cursor never moves past work that did not land. A
 * call that never produced an answer (a transport throw, a non-200, a body that is not a response)
 * records one failed use and is reported retryable. A call under a scope's state lease passes it
 * (`held`): an answer after its deadline is never applied, and its state is written fenced on the
 * lease, so none of it lands once the lease is no longer this call's.
 */
async function applyConnectorCall(
  deps: VerticalConnectorDeps,
  connection: OwnedConnection,
  scopeId: string | null,
  target: VerticalConnectorTarget,
  request: ConnectorCallRequest,
  held?: HeldLease,
): Promise<CallOutcome> {
  const answered = await answerOf(deps, connection, target, request, held);
  if (!answered.ok) return answered;
  const { response, recordUses } = answered;
  // The cap holds the TOTAL a later call carries, not only this call's writes: state that grew
  // past it would refuse every later call, and the connector could never run to delete keys.
  const after = response.state.length > 0 ? await stateAfter(deps.host, connection, scopeId, response.state) : null;
  const over = after?.over ?? null;
  if (over) {
    await recordUses();
    await recordStateFull(deps.host, connection, over);
    return { ok: false, refused: false, error: over };
  }
  const writes = response.state.map((w) => ({ key: verticalConnectorStateKey(scopeId, w.key), value: w.value === undefined ? null : w.value }));
  if (held !== undefined && scopeId !== null) {
    // Fenced on the lease, in one host transaction: a call that took the lease over swapped its
    // row, so these writes land whole before that, or not at all (#3158).
    const fence = { key: `${SWEEP_LEASE_PREFIX}${scopeId}`, expected: held.mine };
    if (writes.length > 0 && !(await deps.host.admin.putConnectorStateFenced(connection.id, fence, writes, { tenantId: connection.tenantId }))) {
      await recordUses();
      return { ok: false, refused: false, error: "the scope's state lease was lost before the answer's state was written; nothing was written" };
    }
  } else {
    for (const w of writes) await deps.host.admin.putConnectorState(connection.id, w.key, w.value, { tenantId: connection.tenantId });
  }
  if (after) await noteStateUsage(deps.host, connection, scopeId, after.usage);
  await recordUses();
  return { ok: true, result: response.result };
}

/** A call that answered `ok: true`, with its uses not yet recorded; or why it did not. */
type Answered =
  | { ok: true; response: Extract<ConnectorCallResponse, { ok: true }>; recordUses(): Promise<void> }
  /** `status`: the HTTP status of a call that gave no usable answer. */
  | { ok: false; refused: boolean; error: string; answer?: ConnectorCallFailure; status?: number };

/**
 * Make one call and read its answer (§6.3): the half of {@link applyConnectorCall} that every role
 * shares. A call that never produced an answer records one failed use; a failed answer records its
 * own uses. A succeeded one is handed back with its uses unrecorded, so they are recorded after
 * whatever the caller applies, as they always were.
 */
async function answerOf(
  deps: VerticalConnectorDeps,
  connection: OwnedConnection,
  target: VerticalConnectorTarget,
  request: ConnectorCallRequest,
  held?: HeldLease,
): Promise<Answered> {
  const unanswered = async (error: string, status?: number): Promise<Answered> => {
    await deps.host.admin.recordConnectionUse(connection.id, { ok: false, error: error.slice(0, USE_ERROR_MAX) }, { tenantId: connection.tenantId });
    return { ok: false, refused: false, error, ...(status === undefined ? {} : { status }) };
  };
  let answer: { status: number; body: unknown };
  // D-93 Q4: a connection answered from a recording reaches no host, whatever the app's version does with the call.
  const at = 'connection' in request && request.connection.recorded ? { ...target, hosts: [] } : target;
  try {
    answer = await (held === undefined ? deps.call(at, request) : answeredBy(deps, () => deps.call(at, request), held.callBy));
  } catch (e) {
    return unanswered(`the call into the app's connector did not complete: ${message(e)}`);
  }
  if (answer.status !== 200) return unanswered(`the app's connector answered HTTP ${answer.status}`, answer.status);
  const parsed = connectorCallResponse.safeParse(answer.body);
  if (!parsed.success) {
    // An answer over a state limit reads as no answer at all; it says which limit, not that it is unreadable.
    const over = stateOverInAnswer(answer.body);
    if (over) return unanswered(connectorStateFullLine(over, isConnectionLevelConnectorRole(request.role) ? 'connection' : 'app', 'sent'));
    return unanswered("the app's connector answered something that is not a connector-call response");
  }
  const response = parsed.data;
  // The uses happened whatever becomes of the state, so every outcome records them.
  const recordUses = async () => {
    for (const use of response.uses) await deps.host.admin.recordConnectionUse(connection.id, use, { tenantId: connection.tenantId });
  };
  if (!response.ok) {
    await recordUses();
    return { ok: false, refused: response.refused, error: response.error, answer: response };
  }
  return { ok: true, response, recordUses };
}

/**
 * Why `writes` may not land on the stored state of `scopeId` (null for the connection's own), or
 * null when the merged state (stored, then the writes, a `null` deleting) fits one call's cap.
 */
export async function stateCapAfter(
  host: ScopeHost,
  connection: OwnedConnection,
  scopeId: string | null,
  writes: readonly { key: string; value: unknown }[],
): Promise<string | null> {
  return (await stateAfter(host, connection, scopeId, writes)).over;
}

/** What `writes` would leave of the stored state of `scopeId`: the limit's line if over one, and how full it is. */
export async function stateAfter(
  host: ScopeHost,
  connection: OwnedConnection,
  scopeId: string | null,
  writes: readonly { key: string; value: unknown }[],
): Promise<StateAfter> {
  const prefix = verticalConnectorStatePrefix(scopeId);
  const stored = (await host.admin.listConnectorState(connection.id, prefix, { tenantId: connection.tenantId }))
    .filter((r) => r.value !== null)
    .map((r) => ({ key: r.key.slice(prefix.length), value: r.value as unknown }));
  return stateOver(stored, writes, scopeId === null ? 'connection' : 'app');
}

interface StateAfter {
  /** The line of the limit it would break, or null when it fits. */
  over: string | null;
  usage: ReturnType<typeof connectorStateUsageOf>;
}

/** {@link stateAfter} over state already in hand. */
function stateOver(
  stored: readonly { key: string; value: unknown }[],
  writes: readonly { key: string; value: unknown }[],
  owner: 'connection' | 'app',
): StateAfter {
  const merged = new Map<string, unknown>();
  for (const r of stored) merged.set(r.key, r.value);
  for (const w of writes) {
    if (w.value === null || w.value === undefined) merged.delete(w.key);
    else merged.set(w.key, w.value);
  }
  const entries = [...merged].map(([key, value]) => ({ key, value }));
  const over = connectorStateOverOf(entries);
  return { over: over ? connectorStateFullLine(over, owner) : null, usage: connectorStateUsageOf(entries) };
}

/**
 * Keep the connection's notice row ({@link CONNECTOR_STATE_USAGE_KEY}) in step with the state just
 * written: an entry for it at or over {@link CONNECTOR_STATE_NOTICE_PERCENT}, none below. The row is
 * read, and written only when its entry is new, moved or gone, so a healthy connection costs one read
 * and no write. By compare-and-set, so a sweep and a dispatch noting two states at once both stay.
 * A notice that cannot be written is logged and the call it follows stands.
 */
export async function noteStateUsage(host: ScopeHost, connection: OwnedConnection, scopeId: string | null, usage: StateAfter['usage']): Promise<void> {
  const owner = scopeId ?? '-';
  const of = { tenantId: connection.tenantId };
  try {
    for (let round = 0; round < 3; round += 1) {
      const stored = await host.admin.getConnectorState(connection.id, CONNECTOR_STATE_USAGE_KEY, of);
      const read = connectorStateUsageRow.safeParse(stored ?? {});
      const row: ConnectorStateUsageRow = read.success ? read.data : {};
      const had = row[owner];
      let next: ConnectorStateUsageRow | null;
      if (usage.percent >= CONNECTOR_STATE_NOTICE_PERCENT) {
        if (had && had.limit === usage.limit && had.percent === usage.percent) return;
        next = { ...row, [owner]: { limit: usage.limit, percent: usage.percent } };
      } else {
        if (!had) return;
        const { [owner]: _gone, ...rest } = row;
        next = Object.keys(rest).length > 0 ? rest : null;
      }
      if (await host.admin.swapConnectorState(connection.id, CONNECTOR_STATE_USAGE_KEY, stored, next, of)) return;
    }
  } catch (e) {
    console.warn(JSON.stringify({ event: 'connector-state-usage.not-noted', connectionId: connection.id, error: message(e) }));
  }
}

/**
 * The state limit a connector's answer breaks, read from the body before it is parsed: its own `state`
 * writes, and a whole-connection result's per-scope writes (the connection's state). Null when neither is
 * over, or the body is not shaped enough to tell.
 */
function stateOverInAnswer(body: unknown): ReturnType<typeof connectorStateOverOf> {
  const entries = (v: unknown) =>
    Array.isArray(v) ? v.filter((e): e is { key: string; value: unknown } => typeof e === 'object' && e !== null && typeof (e as { key?: unknown }).key === 'string') : [];
  if (typeof body !== 'object' || body === null) return null;
  const b = body as { state?: unknown; result?: { scopes?: unknown } | null };
  const own = connectorStateOverOf(entries(b.state));
  if (own) return own;
  const scopes = Array.isArray(b.result?.scopes) ? (b.result.scopes as unknown[]) : [];
  for (const scope of scopes) {
    const over = typeof scope === 'object' && scope !== null ? connectorStateOverOf(entries((scope as { state?: unknown }).state)) : null;
    if (over) return over;
  }
  return null;
}

/** The bindings the platform holds for a connection, tombstones and unreadable rows left out. */
export async function storedBindings(host: ScopeHost, connection: OwnedConnection): Promise<VerticalConnectorBinding[]> {
  const rows = await host.admin.listConnectorState(connection.id, VERTICAL_CONNECTOR_BINDING_PREFIX, { tenantId: connection.tenantId });
  return rows.flatMap((r) => {
    if (r.value === null) return [];
    const b = verticalConnectorBinding.safeParse(r.value);
    return b.success ? [b.data] : [];
  });
}

/** One binding a sweep failed, as `ConnectorSweepAnswer.failed` carries it. */
type BindingFailure = { scopeId: string; error: string; whole?: true; waitsForPerson?: ConnectorPersonWait };

/** What sweeping one stored binding came to: skipped (its connector sweeps nothing), busy, failed, or ran. */
type BindingSweep = { skipped: true } | { busy: true } | { held: string } | { failed: string; whole?: true; waitsForPerson?: ConnectorPersonWait } | { landed: number; more: boolean; every: SweepInterval };

/** The minutes a binding's version asks to be swept at, or null: it names none, or it has more to read now. */
type SweepInterval = number | null;

/**
 * The lease every call that writes a scope's connector state holds while it reads that state, calls,
 * and writes the answer's state back: a sweep (a pass's or an on-request poll's), a dispatch, and a
 * bind. The cap check and the writes are separate host calls, so two unserialised calls could each
 * pass the check and together leave the state over the cap, which refuses every later call for the
 * scope. A busy sweep skips the binding, a busy dispatch defers (no attempt is counted), and a busy
 * bind is refused for its caller to retry. Outside both `vc:binding:` and `vc:state:`, so neither
 * the binding listing nor the connector's state ever carries it; the key keeps its `vc:sweep:` name,
 * since rows written under it exist. Fifteen minutes, a scheduled invocation's ceiling: a holder that
 * died blocks the scope's connector calls for at most one pass.
 */
export const SWEEP_LEASE_PREFIX = 'vc:sweep:';
const SWEEP_LEASE_MS = 15 * 60_000;
const sweepLease = z.object({ holder: z.string(), until: z.string() });
/** A scope's state lease as its holder keeps it: who holds it, and until when. */
export type StateLease = z.infer<typeof sweepLease>;
/** What taking and giving back a state lease reads: the directory, and the clock. Shared with the outside connectors' calls. */
export type LeaseDeps = Pick<VerticalConnectorDeps, 'host' | 'now'>;

/**
 * How long the call made under a state lease may run, from the lease's taking. The answer must
 * arrive while the lease is still this call's: the writes are fenced on the lease, so an answer
 * that outlived it is lost work rather than a hazard. A minute inside the lease leaves the cap check
 * and the writes room to finish before a taker can claim it.
 */
const LEASE_CALL_MS = SWEEP_LEASE_MS - 60_000;

/** A taken state lease, and the time (on `deps.now()`'s clock) its call must be answered by. */
type HeldLease = { mine: z.infer<typeof sweepLease>; callBy: number };

/**
 * `mine` as held: the deadline is read off the lease's own `until`, so time spent taking it (the
 * compare-and-set) and preparing the call comes out of the call's budget, never past the lease.
 */
const heldLease = (deps: VerticalConnectorDeps, mine: z.infer<typeof sweepLease>): HeldLease => ({
  mine,
  callBy: Date.parse(mine.until) - SWEEP_LEASE_MS + (deps.leaseCallMs ?? LEASE_CALL_MS),
});

const LATE = 'no answer while the scope state lease was held; a later answer is dropped';

/**
 * `call`'s answer, or a rejection once `by` passes. Not started at all when `by` has passed already,
 * and an answer that settles after `by` is refused even if it won the race against the timer.
 */
async function answeredBy<T>(deps: VerticalConnectorDeps, call: () => Promise<T>, by: number): Promise<T> {
  const left = by - Date.parse(deps.now());
  if (left <= 0) throw new Error(LATE);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(LATE)), left);
  });
  try {
    const answer = await Promise.race([call(), late]);
    if (Date.parse(deps.now()) >= by) throw new Error(LATE);
    return answer;
  } finally {
    clearTimeout(timer);
  }
}

/** Take the scope's state lease, or `null` when another call holds a live one. */
export async function claimStateLease(deps: LeaseDeps, connection: OwnedConnection, scopeId: string): Promise<StateLease | null> {
  const key = `${SWEEP_LEASE_PREFIX}${scopeId}`;
  const held = await deps.host.admin.getConnectorState(connection.id, key, { tenantId: connection.tenantId });
  const now = Date.parse(deps.now());
  const lease = sweepLease.safeParse(held);
  if (lease.success && Date.parse(lease.data.until) > now) return null;
  const mine = { holder: ulid(), until: new Date(now + SWEEP_LEASE_MS).toISOString() };
  // A compare-and-set on what was read: of two sweeps that both found it free, one wins.
  return (await deps.host.admin.swapConnectorState(connection.id, key, held, mine, { tenantId: connection.tenantId })) ? mine : null;
}

/** Give the lease back, only if it is still this call's; a failed release just runs out. */
export async function releaseStateLease(deps: LeaseDeps, connection: OwnedConnection, scopeId: string, mine: StateLease): Promise<void> {
  await deps.host.admin.swapConnectorState(connection.id, `${SWEEP_LEASE_PREFIX}${scopeId}`, mine, null, { tenantId: connection.tenantId }).catch(() => false);
}

/**
 * Sweep ONE stored binding of a vertical-defined connection: one call to the bound scope's own
 * deployment, carrying that scope's state (§6.1). The body of a pass's per-connection sweep, and
 * of an on-request poll of one scope (`verticalConnectorScopeSync`), so both run the same call.
 */
async function sweepBinding(
  deps: VerticalConnectorDeps,
  connection: Connection,
  opened: () => Promise<Awaited<ReturnType<typeof openFor>>>,
  scopeId: string,
  value: unknown,
): Promise<BindingSweep> {
  const binding = verticalConnectorBinding.safeParse(value);
  if (!binding.success || binding.data.scopeId !== scopeId) return { failed: 'its stored binding does not read as one', whole: true };
  // The app lands in its own deployment as its sweep runs, out of the platform's sight: once the call
  // is made, a failure does not say that nothing was landed, unless the app's own answer does.
  let called = false;
  const failure = (failed: string): BindingSweep => ({ failed, ...(called ? {} : { whole: true as const }) });
  try {
    const resolved = await deps.resolve({ tenantId: connection.tenantId, vertical: connection.vertical, scopeId: binding.data.scopeId, provider: connection.provider, connectionOwner: connection.ownerScopeId });
    if ('refused' in resolved) return resolved.held ? { held: resolved.refused } : failure(resolved.refused);
    // A connector with no sweep polls nothing; its binding is the dispatch's, not a poll's.
    if (!resolved.declaration.sweeps) return { skipped: true };
    const lease = await claimStateLease(deps, connection, scopeId);
    if (!lease) return { busy: true };
    const held = heldLease(deps, lease);
    try {
      const state = await stateOf(deps.host, connection, scopeId);
      const through = await callThrough(deps, resolved, await opened(), connection);
      called = true;
      const outcome = await applyConnectorCall(deps, connection, scopeId, through.target, {
        role: 'sweep',
        provider: connection.provider,
        connection: through.connection,
        binding: binding.data,
        state,
      }, held);
      if (!outcome.ok) {
        const { nothingLanded, waitsForPerson } = outcome.answer ?? {};
        return { ...(nothingLanded ? { failed: outcome.error, whole: true } : failure(outcome.error)), ...(waitsForPerson ? { waitsForPerson } : {}) };
      }
      const result = connectorSweepResult.safeParse(outcome.result);
      return result.success
        ? { ...result.data, every: result.data.more ? null : (resolved.declaration.sweepEveryMinutes ?? null) }
        : failure('the connector answered a sweep result that does not read as one');
    } finally {
      await releaseStateLease(deps, connection, scopeId, lease);
    }
  } catch (e) {
    return failure(message(e));
  }
}

/** The connection opened once, on first use, however many bindings a sweep goes on to call. */
function openedOnce(deps: VerticalConnectorDeps, connection: Connection): () => Promise<Awaited<ReturnType<typeof openFor>>> {
  let opened: ReturnType<typeof openFor> | undefined;
  return () => (opened ??= openFor(deps, connection));
}

/**
 * The poll floor for one vertical-defined connection: one call for all its bindings where its serving
 * version declares `sweepsConnection` (#3376, {@link sweepWholeConnection}), else one call per bound
 * scope, to that scope's own deployment, carrying that scope's state (§6.1). Built per connection, since the pass hands a
 * sweeper only an id. Answers `{ found, failed, landed }`, and `sweepEveryMinutes` where every binding's
 * version declares an interval (the shortest), which the pass reads (`connectorSweepAnswerOf`).
 */
export function verticalConnectorSweeper(deps: VerticalConnectorDeps, connection: Connection): ConnectorSweeper {
  return async (_host, connectionId, opts) => {
    if (connectionId !== connection.id) throw new Error(`this sweeper was built for connection ${connection.id}, not ${connectionId}`);
    const rows = (await deps.host.admin.listConnectorState(connection.id, VERTICAL_CONNECTOR_BINDING_PREFIX, { tenantId: connection.tenantId })).filter(
      (r) => r.value !== null && !opts.inactiveScopes?.has(r.key.slice(VERTICAL_CONNECTOR_BINDING_PREFIX.length)),
    );
    if (rows.length === 0) return { found: 0, failed: [], landed: 0 };
    // Opened before any call, as it always was: a credential that will not open fails the
    // connection's pass, not each of its bindings.
    const open = await openFor(deps, connection);
    const opened = async () => open;
    const whole = await sweepWholeConnection(deps, connection, open, rows);
    const failed = whole?.failed ?? [];
    let found = whole?.found ?? 0;
    let landed = whole?.landed ?? 0;
    const every: SweepInterval[] = whole?.every ?? [];
    for (const row of whole?.rest ?? rows) {
      const scopeId = row.key.slice(VERTICAL_CONNECTOR_BINDING_PREFIX.length);
      const swept = await sweepBinding(deps, connection, opened, scopeId, row.value);
      // A scope that is not active is left as it is, and swept once it is: a pass says nothing of it.
      if ('skipped' in swept || 'held' in swept) continue;
      found += 1;
      // Another sweep of this binding is running (an on-request poll): it does this pass's work.
      if ('busy' in swept) {
        every.push(null);
        continue;
      }
      if ('failed' in swept) failed.push({ scopeId, error: swept.failed, ...(swept.whole ? { whole: true as const } : {}), ...(swept.waitsForPerson ? { waitsForPerson: swept.waitsForPerson } : {}) });
      else {
        landed += swept.landed;
        every.push(swept.every);
      }
    }
    const named = every.filter((m) => m !== null);
    return { found, failed, landed, ...(named.length > 0 && named.length === every.length ? { sweepEveryMinutes: Math.min(...named) } : {}) };
  };
}

/** The lease key suffix a whole-connection sweep holds: the connection's own state, `vc:state:-:`. */
const CONNECTION_LEASE = '-';

/**
 * #3376: sweep a whole vertical-defined connection in ONE call, so a provider is read once per tick
 * however many scopes the connection is bound to, and land the answer in each bound scope.
 *
 * - The call goes where a connection-level call goes (the vertical's serving version), and only when
 *   that version declares `sweepsConnection`; `null` otherwise (and for a connection a named
 *   environment owns, or one with too many bindings for a call), and the caller sweeps per binding.
 * - Each binding is judged as a per-binding sweep judges it, against its own scope's running version
 *   (a preview, a fork, a version without the connector: failed; a connector that sweeps nothing
 *   there: left out), and only the ones that pass are carried.
 * - A scope whose data is not on the serving script runs other code than the one called (an install on
 *   an earlier major, K-65): its binding is in `rest`, for the caller to sweep through the scope's own
 *   deployment. The serving version's answer is not its landing operation's input, and its credential
 *   is not the serving version's to hold.
 * - What the connector answers for a scope is landed by the platform, in that scope's own deployment,
 *   as the connection principal, through the binding's operation (`getConnectorScope`), in order. A
 *   scope the call did not carry is refused, and so is the rest of a scope's inputs once one fails.
 * - The answer's own state writes land with the call; a scope's writes only once all of its inputs
 *   landed. Both are the connection's state, written fenced on the connection's lease, which a second
 *   whole-connection sweep of the same connection stands back for.
 */
async function sweepWholeConnection(
  deps: VerticalConnectorDeps,
  connection: Connection,
  open: ConnectorCallConnection,
  rows: readonly { key: string; value: unknown }[],
): Promise<{ found: number; failed: BindingFailure[]; landed: number; every?: SweepInterval[]; rest: typeof rows } | null> {
  // A named environment's own connection serves that one scope, whose running version is not the serving
  // one: its credential goes to the scope's own deployment, by the per-binding call (#3530 step 6).
  if (connection.ownerScopeId !== null || rows.length > CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS) return null;
  const level = await deps.resolve({ tenantId: connection.tenantId, vertical: connection.vertical, scopeId: null, provider: connection.provider });
  if ('refused' in level || level.declaration.sweepsConnection !== true) return null;

  const failed: BindingFailure[] = [];
  const carried: VerticalConnectorBinding[] = [];
  const rest: { key: string; value: unknown }[] = [];
  let found = 0;
  let landed = 0;
  for (const row of rows) {
    const scopeId = row.key.slice(VERTICAL_CONNECTOR_BINDING_PREFIX.length);
    const binding = verticalConnectorBinding.safeParse(row.value);
    if (!binding.success || binding.data.scopeId !== scopeId) {
      found += 1;
      failed.push({ scopeId, error: 'its stored binding does not read as one', whole: true });
      continue;
    }
    try {
      const resolved = await deps.resolve({ tenantId: connection.tenantId, vertical: connection.vertical, scopeId: binding.data.scopeId, provider: connection.provider, connectionOwner: connection.ownerScopeId });
      if ('refused' in resolved) {
        if (resolved.held) continue;
        found += 1;
        failed.push({ scopeId, error: resolved.refused, whole: true });
        continue;
      }
      // A connector with no sweep in this scope's version polls nothing here; the binding is the dispatch's.
      if (!resolved.declaration.sweeps) continue;
      if (resolved.target.deploymentRef !== level.target.deploymentRef) {
        rest.push(row);
        continue;
      }
    } catch (e) {
      found += 1;
      failed.push({ scopeId, error: message(e), whole: true });
      continue;
    }
    found += 1;
    carried.push(binding.data);
  }
  if (carried.length === 0) return { found, failed, landed, rest };

  const lease = await claimStateLease(deps, connection, CONNECTION_LEASE);
  // Another sweep of this connection is running: it does this tick's work.
  if (!lease) return { found, failed, landed, every: [null], rest };
  const held = heldLease(deps, lease);
  const failAll = (error: string, waitsForPerson?: ConnectorPersonWait) => {
    for (const b of carried) failed.push({ scopeId: b.scopeId, error, whole: true, ...(waitsForPerson ? { waitsForPerson } : {}) });
  };
  try {
    const state = await stateOf(deps.host, connection, null);
    const through = await callThrough(deps, level, open, connection);
    const answered = await answerOf(deps, connection, through.target, {
      role: 'sweep-connection',
      provider: connection.provider,
      connection: through.connection,
      bindings: carried,
      state,
    }, held);
    if (!answered.ok) {
      failAll(answered.error, answered.answer?.waitsForPerson);
      return { found, failed, landed, rest };
    }
    const result = connectorConnectionSweepResult.safeParse(answered.response.result);
    if (!result.success) {
      await answered.recordUses();
      const over = stateOverInAnswer({ result: answered.response.result });
      const line = over ? connectorStateFullLine(over, 'connection', 'sent') : null;
      if (line) await recordStateFull(deps.host, connection, line);
      failAll(line ?? 'the connector answered a sweep-connection result that does not read as one');
      return { found, failed, landed, rest };
    }
    const byScope = new Map(carried.map((b) => [b.scopeId, b]));
    // Judged before anything lands, on every write the answer carries, as if each scope landed: a
    // refused state after the landings would leave the cursor where it was, and the next tick would
    // land the same inputs again. The check after the landings stays, for a scope whose landing
    // failed and whose deletes are then left out.
    const everyWrite = [
      ...answered.response.state,
      ...result.data.scopes.filter((a) => byScope.has(a.scopeId)).flatMap((a) => a.state),
    ].map((w) => ({ key: w.key, value: w.value ?? null }));
    const full = everyWrite.length > 0 ? stateOver(state, everyWrite, 'connection').over : null;
    if (full) {
      await answered.recordUses();
      await recordStateFull(deps.host, connection, full);
      failAll(full);
      return { found, failed, landed, rest };
    }
    const writes = new Map<string, unknown>();
    for (const w of answered.response.state) writes.set(w.key, w.value ?? null);
    for (const answer of result.data.scopes) {
      const binding = byScope.get(answer.scopeId);
      if (!binding) {
        failed.push({ scopeId: answer.scopeId, error: 'the connector answered for a scope this call did not carry; none of it was landed' });
        continue;
      }
      const before = landed;
      try {
        if (answer.land.length > 0) {
          const scope = await deps.host.getConnectorScope(connection.id, binding.scopeId, { tenantId: connection.tenantId });
          for (const input of answer.land) {
            await scope.invoke(binding.operation, input);
            landed += 1;
          }
        }
        for (const w of answer.state) writes.set(w.key, w.value ?? null);
      } catch (e) {
        failed.push({ scopeId: answer.scopeId, error: `landing through ${binding.operation} failed: ${message(e)}`, ...(landed === before ? { whole: true as const } : {}) });
      }
    }
    let fullAfter: string | null = null;
    if (writes.size > 0) {
      const batch = [...writes].map(([key, value]) => ({ key, value }));
      // The stored state, read again: a call outside this lease (a probe, Test connection) may have
      // written the connection's state while this one was out, and the copy in hand would not see it.
      const after = await stateAfter(deps.host, connection, null, batch);
      const over = after.over;
      const fence = { key: `${SWEEP_LEASE_PREFIX}${CONNECTION_LEASE}`, expected: held.mine };
      const error = over
        ?? ((await deps.host.admin.putConnectorStateFenced(connection.id, fence, batch.map((w) => ({ key: verticalConnectorStateKey(null, w.key), value: w.value })), { tenantId: connection.tenantId }))
          ? null
          : "the connection's state lease was lost before the answer's state was written; nothing was written");
      // What landed stays landed; its cursor did not move, so the next tick lands it again.
      if (error) failed.push({ scopeId: '*', error });
      else await noteStateUsage(deps.host, connection, null, after.usage);
      fullAfter = over;
    }
    await answered.recordUses();
    // After the call's own uses, which would clear it: the tenant reads which limit stopped the connection.
    if (fullAfter) await recordStateFull(deps.host, connection, fullAfter);
    return { found, failed, landed, every: [result.data.more ? null : (level.declaration.sweepEveryMinutes ?? null)], rest };
  } catch (e) {
    failAll(message(e));
    return { found, failed, landed, rest };
  } finally {
    await releaseStateLease(deps, connection, CONNECTION_LEASE, lease);
  }
}

/** What running one verified webhook delivery came to (#4806): the inputs landed, and what failed, by scope (`*` for the call). */
export interface WebhookRunReport {
  landed: number;
  failed: { scopeId: string; error: string }[];
  /** Scopes the delivery was not carried for because they are not active: left to their sweep once they are. */
  held?: string[];
}

/** What a delivery's run came to, for the rows staff read: each failure by scope (`*` for the call) and its facts, and where it worked. */
export interface WebhookNoted {
  failures: (FailureFacts & { scopeId: string })[];
  /** `*` when the app answered the call; a scope when something landed in it. */
  worked: string[];
}

/** A throw's facts, with the taxonomy code it carries however it crossed the hop. */
export function webhookFactsOf(err: unknown): FailureFacts {
  const facts = failureFacts(err);
  return { ...facts, code: errorCodeOf(err) ?? facts.code };
}

/** #4806: the live credential of a vertical-defined connection, opened as a call carries it. The ingress reads the signing secret from it. */
export async function openVerticalConnection(deps: Pick<VerticalConnectorDeps, 'host'>, row: Connection): Promise<ConnectorCallConnection> {
  return openFor(deps, row);
}

/**
 * #4806: hand one verified webhook delivery to the app and land what it answers. Run after the provider
 * was answered, so nothing here decides what the provider was told.
 *
 * The call goes where a connection-level call goes (the serving version), carrying every binding whose
 * scope runs on the serving script, judged as a whole connection's sweep judges them; a scope on other
 * code (an install on an earlier major) is left to its sweep, which is the floor for anything a delivery
 * misses. The connection's state is carried read only: deliveries run side by side under no lease, so an
 * answer that writes state, or holds, swaps or lands by a reconcile's rules, lands nothing. What it answers
 * per scope is landed by the platform, in that scope's own deployment, as the connection, through the
 * binding's operation, in order; a scope the call did not carry is refused.
 */
export async function runVerticalConnectorWebhook(
  deps: VerticalConnectorDeps,
  connection: Connection,
  delivery: ConnectorWebhookDelivery,
  noted: WebhookNoted = { failures: [], worked: [] },
): Promise<WebhookRunReport> {
  const failed: WebhookRunReport['failed'] = [];
  const held: string[] = [];
  const reported = (): WebhookRunReport => ({ landed, failed, ...(held.length > 0 ? { held } : {}) });
  // `facts` is a throw's or an answer's own, or the platform's one word for a reason of its own.
  const fail = (scopeId: string, error: string, facts: FailureFacts | string, notedAs = scopeId) => {
    failed.push({ scopeId, error });
    noted.failures.push({ scopeId: notedAs, ...(typeof facts === 'string' ? { status: null, type: facts, code: null } : facts) });
  };
  const failCall = (error: string, facts: FailureFacts | string): WebhookRunReport => {
    fail('*', error, facts);
    return reported();
  };
  let landed = 0;
  const level = await deps.resolve({ tenantId: connection.tenantId, vertical: connection.vertical, scopeId: null, provider: connection.provider });
  if ('refused' in level) return failCall(level.refused, 'app_not_resolved');
  if (!level.declaration.webhook) return failCall(`the serving version declares no webhook for '${connection.provider}'`, 'no_webhook_declared');
  const rows = (await deps.host.admin.listConnectorState(connection.id, VERTICAL_CONNECTOR_BINDING_PREFIX, { tenantId: connection.tenantId })).filter((r) => r.value !== null);
  if (rows.length > CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS) {
    return failCall(`the connection has more than ${CONNECTOR_CONNECTION_SWEEP_MAX_BINDINGS} bindings, which one webhook call does not carry; its sweep lands them`, 'too_many_bindings');
  }
  const carried: VerticalConnectorBinding[] = [];
  for (const row of rows) {
    const scopeId = row.key.slice(VERTICAL_CONNECTOR_BINDING_PREFIX.length);
    const binding = verticalConnectorBinding.safeParse(row.value);
    if (!binding.success || binding.data.scopeId !== scopeId) {
      fail(scopeId, 'its stored binding does not read as one', 'binding_unreadable');
      continue;
    }
    try {
      const resolved = await deps.resolve({ tenantId: connection.tenantId, vertical: connection.vertical, scopeId: binding.data.scopeId, provider: connection.provider, connectionOwner: connection.ownerScopeId });
      if ('refused' in resolved) {
        // Not carried while the scope is not active: the provider's cursor stays, and its sweep reads it.
        if (resolved.held) held.push(scopeId);
        else fail(scopeId, resolved.refused, 'app_not_resolved');
        continue;
      }
      // Another script runs other code, whose landing input this answer is not: the scope's sweep reads it.
      if (resolved.target.deploymentRef !== level.target.deploymentRef) continue;
    } catch (e) {
      fail(scopeId, message(e), webhookFactsOf(e));
      continue;
    }
    carried.push(binding.data);
  }
  if (carried.length === 0) return reported();
  try {
    const open = await openFor(deps, connection);
    const through = await callThrough(deps, level, open, connection);
    const answered = await answerOf(deps, connection, through.target, {
      role: 'webhook',
      provider: connection.provider,
      connection: through.connection,
      bindings: carried,
      state: await stateOf(deps.host, connection, null),
      delivery,
    });
    if (!answered.ok) {
      const { answer } = answered;
      return failCall(answered.error, {
        status: (answer ? answer.status : answered.status) ?? null,
        type: answer ? (answer.refused ? 'app_refused' : 'app_failed') : 'app_unanswered',
        code: answer?.code ?? null,
      });
    }
    const result = connectorConnectionSweepResult.safeParse(answered.response.result);
    const { state, swaps, land, holds } = answered.response;
    const writes = state.length > 0 || (swaps?.length ?? 0) > 0 || (land?.length ?? 0) > 0 || (holds?.length ?? 0) > 0 || (result.success && result.data.scopes.some((s) => s.state.length > 0));
    if (!result.success || writes) {
      await answered.recordUses();
      const error = !result.success
        ? 'the connector answered a webhook result that does not read as one'
        : 'a webhook answer writes no state and lands only per scope: deliveries run side by side under no lease, so the cursor stays the sweep\'s; nothing was landed';
      return failCall(error, result.success ? 'app_wrote_state' : 'app_answer_unreadable');
    }
    noted.worked.push('*');
    const byScope = new Map(carried.map((b) => [b.scopeId, b]));
    for (const scoped of result.data.scopes) {
      const binding = byScope.get(scoped.scopeId);
      if (!binding) {
        // Filed as the call's: the scope is the app's word, and may not be this tenant's.
        fail(scoped.scopeId, 'the connector answered for a scope this call did not carry; none of it was landed', 'scope_not_carried', '*');
        continue;
      }
      try {
        if (scoped.land.length > 0) {
          // The scope may have moved to another version while the connector answered: that version's
          // operation is not the one this answer was made for, so its sweep reads it instead.
          const now = await deps.resolve({ tenantId: connection.tenantId, vertical: connection.vertical, scopeId: binding.scopeId, provider: connection.provider, connectionOwner: connection.ownerScopeId });
          if ('refused' in now && now.held) {
            held.push(scoped.scopeId);
            continue;
          }
          if ('refused' in now || now.target.deploymentRef !== level.target.deploymentRef) {
            fail(scoped.scopeId, 'the scope moved to another version while the connector answered; nothing was landed, and its sweep reads it', 'version_moved');
            continue;
          }
          const scope = await deps.host.getConnectorScope(connection.id, binding.scopeId, { tenantId: connection.tenantId });
          for (const input of scoped.land) {
            await scope.invoke(binding.operation, input);
            landed += 1;
          }
          noted.worked.push(scoped.scopeId);
        }
      } catch (e) {
        fail(scoped.scopeId, `landing through ${binding.operation} failed: ${message(e)}`, webhookFactsOf(e));
      }
    }
    await answered.recordUses();
    return reported();
  } catch (e) {
    return failCall(message(e), webhookFactsOf(e));
  }
}

/**
 * Poll ONE scope's binding of a vertical-defined connection now (#2672's on-request poll), the
 * call a pass makes for that binding and nothing else. `not-bound` when the platform holds no
 * binding of the connection for the scope, or its connector sweeps nothing; `in-progress` when a
 * pass, another poll or a dispatch holds the scope's state lease, so nothing ran.
 */
export function verticalConnectorScopeSync(deps: VerticalConnectorDeps): ScopeSync {
  return async (_host, connection, scopeId) => {
    const stored = await deps.host.admin.getConnectorState(connection.id, verticalConnectorBindingKey(scopeId), { tenantId: connection.tenantId });
    if (stored === undefined || stored === null) return { outcome: 'not-bound', pending: false, errors: [] };
    const swept = await sweepBinding(deps, connection, openedOnce(deps, connection), scopeId, stored);
    if ('skipped' in swept) return { outcome: 'not-bound', pending: false, errors: [] };
    if ('busy' in swept) return { outcome: 'in-progress', pending: false, errors: [] };
    if ('held' in swept) return { outcome: 'failed', pending: false, errors: [swept.held] };
    if ('failed' in swept) return { outcome: 'failed', pending: false, errors: [swept.failed], ...(swept.waitsForPerson ? { waitsForPerson: swept.waitsForPerson } : {}) };
    return { outcome: swept.landed > 0 ? 'landed' : 'unchanged', pending: swept.more, errors: [] };
  };
}

/** A binding target as both doors hand it: the five fixed fields, and the rest are options. */
type BindTarget = { tenantId: string; scopeId: string; vertical: string; operation: string; permission: string } & Record<string, unknown>;

/**
 * Write `connection`'s binding to one scope (§6.1). Refused unless the scope's enforced tuples give
 * the connection the binding's key; the connector's `bind` hook, when it declares one, normalises
 * the options first, and a connector without one takes none.
 */
async function bindScope(deps: VerticalConnectorDeps, host: ScopeHost, connection: Connection, target: BindTarget): Promise<VerticalConnectorBinding> {
  const { tenantId, scopeId: rawScope, vertical, operation, permission, ...raw } = target;
  if (tenantId !== connection.tenantId || vertical !== connection.vertical) {
    throw new Error(`connection ${connection.id} belongs to tenant ${connection.tenantId} / app '${connection.vertical}', not to the scope's`);
  }
  const scopeId = scopeIdSchema.parse(rawScope);
  const grants = await host.connectionGrantsInScope(connection.tenantId, scopeId);
  // #4857: held on the whole scope; a key on one entity of it is not.
  if (!grants.some((g) => g.connectionId === connection.id && g.permission === permission && !g.entity)) {
    throw new Error(
      `connection ${connection.id} does not hold '${permission}' on scope ${scopeId} — what it read could not land. ` +
        'Grant it first (grantToConnection), then bind.',
    );
  }
  const resolved = await deps.resolve({ tenantId: connection.tenantId, vertical: connection.vertical, scopeId, provider: connection.provider, connectionOwner: connection.ownerScopeId });
  if ('refused' in resolved) throw new Error(resolved.refused);
  let options: Record<string, unknown> = raw;
  // #4315: the connector's own words for where the binding points, if its `bind` gave them.
  let label: string | undefined;
  if (!resolved.declaration.binds && Object.keys(raw).length > 0) {
    throw new Error(`'${connection.provider}' takes no binding options (its connector declares no bind); got ${Object.keys(raw).join(', ')}`);
  }
  // #4315 (A2): a choice made on the credential form before this folder was bound is consumed here, so the lease
  // covers whether the scope was bound before, the connector's answer, the binding's write and the consumption.
  const modes = resolved.declaration.upload ? deps.sourceModes?.() : undefined;
  const leased = resolved.declaration.binds || modes !== undefined;
  const lease = leased ? await claimStateLease(deps, connection, scopeId) : null;
  if (leased && !lease) throw new Error(`another call of connection ${connection.id} is writing scope ${scopeId}'s connector state; bind again shortly`);
  let binding: VerticalConnectorBinding;
  try {
    const before = await host.admin.getConnectorState(connection.id, verticalConnectorBindingKey(scopeId), { tenantId: connection.tenantId });
    if (resolved.declaration.binds) {
      const through = await callThrough(deps, resolved, await openFor(deps, connection), connection);
      const outcome: CallOutcome = await applyConnectorCall(deps, connection, scopeId, through.target, {
        role: 'bind',
        provider: connection.provider,
        connection: through.connection,
        scopeId,
        options: raw,
      }, heldLease(deps, lease!));
      if (!outcome.ok) throw new Error(`the ${connection.provider} connector ${outcome.refused ? 'refused' : 'could not complete'} the binding: ${outcome.error}`);
      const result = connectorBindResult.safeParse(outcome.result);
      if (!result.success) throw new Error(`the ${connection.provider} connector answered a binding that does not read as one`);
      options = result.data.options;
      label = result.data.label;
    }
    binding = verticalConnectorBinding.parse({ scopeId, operation, permission, options, declared: raw, boundAt: deps.now() });
    await host.admin.putConnectorState(connection.id, verticalConnectorBindingKey(scopeId), binding, { tenantId: connection.tenantId });
    // Beside the binding, keyed to its `boundAt`; a bind without a text clears the one before.
    await host.admin.putConnectorState(
      connection.id,
      sourceBindingLabelKey(scopeId),
      label ? storedSourceBindingLabel.parse({ label, boundAt: binding.boundAt }) : null,
      { tenantId: connection.tenantId },
    );
    if (modes) {
      const adoption = await adoptSourceUploadPending(deps.host, deps.actor, modes, { connection, scopeId, binding, wasBound: before !== undefined && before !== null });
      if (adoption !== 'none' && adoption !== 'adopted') console.warn(JSON.stringify({ event: 'source-upload-pending.read', connectionId: connection.id, why: adoption }));
    }
  } finally {
    if (lease) await releaseStateLease(deps, connection, scopeId, lease);
  }
  // #4315 §4.9: a connector that signs read links has its server's headers checked on the folder just bound.
  if (resolved.declaration.presign) await headerCheckThrough(deps, connection, scopeId);
  return binding;
}

/**
 * #4315: what the platform needs before it asks a vertical-defined connector to sign one read link: the
 * scope's binding (its stored options carry the root), the declared `presign`, and the host the
 * connection's customer typed in (D-98), which the link is judged against. Read without calling the
 * connector, so every local check runs before the provider is asked.
 */
export type SourcePresignPrepared =
  | {
      ok: true;
      binding: VerticalConnectorBinding;
      presign: SourcePresignDeclaration;
      typedHost: string;
      sign(request: SourcePresignRequest): Promise<SourcePresignSigned>;
      /** One file under the binding's root for the header check (§4.9), from the connector's `presign-sample` role. */
      sample(): Promise<{ ok: true; itemId: string | null } | { ok: false }>;
    }
  | { ok: false; why: 'disconnected' | 'unsupported' };

/** What the connector's signing came to: its answer, or that the call did not complete. Never the connector's own text. */
export type SourcePresignSigned = { ok: true; answer: SourcePresignAnswer } | { ok: false };

/**
 * #4315: prepare and make the `presign` call for `connection` in `scopeId` (§4.4): the scope's running
 * version's declaration, the stored binding, and one call carrying no connector state. The call's uses
 * are recorded as every call's are; the connector's error text is not kept (§4.8).
 */
export function verticalConnectorPresigner(deps: VerticalConnectorDeps) {
  return async (connection: Connection, scopeId: ScopeId): Promise<SourcePresignPrepared> => {
    const stored = verticalConnectorBinding.safeParse(
      await deps.host.admin.getConnectorState(connection.id, verticalConnectorBindingKey(scopeId), { tenantId: connection.tenantId }),
    );
    if (!stored.success || stored.data.scopeId !== scopeId) return { ok: false, why: 'disconnected' };
    const resolved = await deps.resolve({
      tenantId: connection.tenantId,
      vertical: connection.vertical,
      scopeId,
      provider: connection.provider,
      connectionOwner: connection.ownerScopeId,
    });
    if ('refused' in resolved) return { ok: false, why: 'disconnected' };
    const presign = resolved.declaration.presign;
    if (!presign) return { ok: false, why: 'unsupported' };
    const through = await callThrough(deps, resolved, await openFor(deps, connection), connection);
    // A link is judged against the address the customer typed in; a connection without one gets none.
    if (through.target.connectionHost === undefined) return { ok: false, why: 'unsupported' };
    const binding = stored.data;
    return {
      ok: true,
      binding,
      presign,
      typedHost: through.target.connectionHost,
      sign: async (request) => {
        const answered = await answerOf(deps, connection, through.target, {
          role: 'presign',
          provider: connection.provider,
          connection: through.connection,
          scopeId,
          binding,
          request,
          state: [],
        });
        if (!answered.ok) return { ok: false };
        await answered.recordUses();
        const answer = sourcePresignAnswer.safeParse(answered.response.result);
        return answer.success ? { ok: true, answer: answer.data } : { ok: false };
      },
      sample: async () => {
        const answered = await answerOf(deps, connection, through.target, {
          role: 'presign-sample',
          provider: connection.provider,
          connection: through.connection,
          scopeId,
          binding,
          state: [],
        });
        if (!answered.ok) return { ok: false };
        await answered.recordUses();
        const answer = sourcePresignSampleAnswer.safeParse(answered.response.result);
        return answer.success ? { ok: true, itemId: answer.data.itemId } : { ok: false };
      },
    };
  };
}

/** #4315 §4.11: the stored binding and the declared tasks of a connection's `process` role in one scope, and the call; or why not. */
export type SourceProcessPrepared =
  | {
      ok: true;
      binding: VerticalConnectorBinding;
      process: SourceProcessDeclaration;
      /** One call: the connector's answer, or that the call did not complete. Never the connector's own text. */
      run(request: SourceProcessRequest): Promise<{ ok: true; answer: SourceProcessAnswer } | { ok: false }>;
    }
  | { ok: false; why: 'disconnected' | 'unsupported' };

/**
 * #4315 §4.11: prepare the `process` call for `connection` in `scopeId`: the scope's running version's
 * declaration, the stored binding, and one call carrying no connector state, through the same exit a
 * sweep takes, so D-98 admits the typed host for it. Its uses are recorded as every call's are.
 */
export function verticalConnectorProcessor(deps: VerticalConnectorDeps) {
  return async (connection: Connection, scopeId: ScopeId): Promise<SourceProcessPrepared> => {
    const stored = verticalConnectorBinding.safeParse(
      await deps.host.admin.getConnectorState(connection.id, verticalConnectorBindingKey(scopeId), { tenantId: connection.tenantId }),
    );
    if (!stored.success || stored.data.scopeId !== scopeId) return { ok: false, why: 'disconnected' };
    const resolved = await deps.resolve({
      tenantId: connection.tenantId,
      vertical: connection.vertical,
      scopeId,
      provider: connection.provider,
      connectionOwner: connection.ownerScopeId,
    });
    if ('refused' in resolved) return { ok: false, why: 'disconnected' };
    const process = resolved.declaration.process;
    if (!process) return { ok: false, why: 'unsupported' };
    const through = await callThrough(deps, resolved, await openFor(deps, connection), connection);
    const binding = stored.data;
    return {
      ok: true,
      binding,
      process,
      run: async (request) => {
        const answered = await answerOf(deps, connection, through.target, {
          role: 'process',
          provider: connection.provider,
          connection: through.connection,
          scopeId,
          binding,
          request,
          state: [],
        });
        if (!answered.ok) return { ok: false };
        await answered.recordUses();
        const answer = sourceProcessAnswer.safeParse(answered.response.result);
        return answer.success ? { ok: true, answer: answer.data } : { ok: false };
      },
    };
  };
}

/**
 * #4315: what the platform needs before it makes an upload step for a vertical-defined connector
 * (§5.1): the scope's binding and the mode its tenant chose for it (§5.3), the declared `presign` and
 * `upload`, the connection's typed host, one call per step, and the landing through the binding's own
 * operation, as the connection (§5.9). Read without calling the connector, so every local check runs
 * before the provider is asked.
 */
export type SourceUploadPrepared =
  | {
      ok: true;
      binding: VerticalConnectorBinding;
      mode: SourceBindingMode;
      presign: SourcePresignDeclaration;
      upload: SourceUploadDeclaration;
      typedHost: string;
      call<Op extends SourceUploadCall['op']>(request: Extract<SourceUploadCall, { op: Op }>): Promise<{ ok: true; answer: SourceUploadAnswer<Op> } | { ok: false }>;
      land(change: FileSourceChange): Promise<void>;
    }
  | { ok: false; why: 'disconnected' | 'unsupported' };

/**
 * #4315: prepare the upload steps for `connection` in `scopeId`. Each call carries no connector state,
 * and its uses are recorded as every call's are; the connector's error text is not kept (§4.8).
 */
export function verticalConnectorUploader(deps: VerticalConnectorDeps) {
  return async (connection: Connection, scopeId: ScopeId): Promise<SourceUploadPrepared> => {
    const at = { tenantId: connection.tenantId };
    const stored = verticalConnectorBinding.safeParse(await deps.host.admin.getConnectorState(connection.id, verticalConnectorBindingKey(scopeId), at));
    if (!stored.success || stored.data.scopeId !== scopeId) return { ok: false, why: 'disconnected' };
    const resolved = await deps.resolve({
      tenantId: connection.tenantId,
      vertical: connection.vertical,
      scopeId,
      provider: connection.provider,
      connectionOwner: connection.ownerScopeId,
    });
    if ('refused' in resolved) return { ok: false, why: 'disconnected' };
    const { presign, upload } = resolved.declaration;
    // §11 Q2, §17: the platform signs every upload. A version whose connector would sign them itself, or a
    // control plane that does not reach typed hosts itself, serves none.
    const sender = deps.typedHostSender ?? deps.sourceHeaderCheck;
    if (!presign?.signing || !upload || !sender) return { ok: false, why: 'unsupported' };
    const opened = await openFor(deps, connection);
    const through = await callThrough(deps, resolved, opened, connection);
    const typedHost = through.target.connectionHost;
    if (typedHost === undefined) return { ok: false, why: 'unsupported' };
    const binding = stored.data;
    const root = fileSourceRoot.safeParse(binding.options.fileSourceRoot);
    if (!root.success) return { ok: false, why: 'unsupported' };
    // #4315: the choice holds for this binding and this credential; a rotation since it was made reads `read`.
    const mode = sourceBindingModeOf(
      binding,
      await deps.host.admin.getConnectorState(connection.id, sourceBindingModeKey(scopeId), at),
      await deps.host.admin.getConnectorState(connection.id, SOURCE_CREDENTIAL_GENERATION_KEY, at),
    );
    // The key from the connection's own opened credential, never from a request, and never handed to code.
    const secret = opened.secret as Readonly<Record<string, string>>;
    const { signing } = presign;
    const sessionToken = signing.sessionToken !== undefined ? secret[signing.sessionToken] : undefined;
    const target = {
      typedHost,
      urlStyle: presign.urlStyle,
      bucket: root.data.bucket,
      prefix: root.data.prefix,
      region: secret[signing.region] ?? '',
      credentials: {
        accessKeyId: secret[signing.accessKeyId] ?? '',
        secretAccessKey: secret[signing.secretAccessKey] ?? '',
        ...(sessionToken ? { sessionToken } : {}),
      },
    };
    const calls = platformS3UploadCalls(target, {
      fetch: sender.fetch,
      platformDomains: sender.platformDomains,
      now: () => Date.parse(deps.now()),
      onUse: (use) => {
        // The health line takes the class and nothing more; the step and the status are kept apart, where a success does not clear them.
        void deps.host.admin.recordConnectionUse(connection.id, use.ok ? use : { ok: false, error: use.error }, at).catch(() => {});
        void recordSourceUploadFailure(deps.host.admin, connection, use, deps.now()).catch(() => {});
      },
    });
    return {
      ok: true,
      binding,
      mode,
      presign,
      upload,
      typedHost,
      call: (request) => calls.call(request),
      land: async (change) => {
        const scope = await deps.host.getConnectorScope(connection.id, scopeId, at);
        await scope.invoke(binding.operation, change);
      },
    };
  };
}

const LISTED_FIXED = new Set(['scopeId', 'operation', 'permission']);

/**
 * The binder the landing pass binds a vertical-defined connection with (#2316). It lists each
 * binding's DECLARED options, so the pass compares a declaration with what was declared, never with
 * what the connector's `bind` hook normalised it to.
 */
export function verticalConnectorBinder(deps: VerticalConnectorDeps): ConnectionBinder {
  return {
    list: async (host, connection) =>
      (await storedBindings(host, connection)).map((b) => ({ ...b.declared, scopeId: b.scopeId, operation: b.operation, permission: b.permission })),
    // Answered as the inspector's `bindScope` answers it: the options the connector stored, flat.
    bind: async (host, connection, target) => scopeBindingOf(connection, await bindScope(deps, host, connection, target)),
    // Validated at bind, by the connector. A current binding's options survive unless overridden.
    options: (raw, current) => ({
      ...(current ? Object.fromEntries(Object.entries(current).filter(([k]) => !LISTED_FIXED.has(k))) : {}),
      ...(raw ?? {}),
    }),
    unbind: unbindVerticalBinding(deps),
  };
}

/** #2732: drop a binding. A null under the key reads as unbound to every reader of it. */
function unbindVerticalBinding(deps: VerticalConnectorDeps) {
  return async (host: ScopeHost, connection: OwnedConnection, scopeId: string): Promise<void> => {
    // #4315 (§5.8): first the open uploads started through this binding, which an abort is made through.
    if (deps.settleSourceUpload) {
      await endSourceUploads(
        { host, actor: deps.actor, uploader: verticalConnectorUploader({ ...deps, host }), settle: deps.settleSourceUpload, now: () => Date.parse(deps.now()) },
        { tenantId: connection.tenantId, connectionId: connection.id, scopeId: scopeId as ScopeId },
      );
    }
    await host.admin.putConnectorState(connection.id, verticalConnectorBindingKey(scopeId), null, { tenantId: connection.tenantId });
    // Nothing calls an unbound scope again, so no call would take its notice away.
    await noteStateUsage(host, connection, scopeId, { limit: 'keys', percent: 0 });
  };
}

const probeFailure = (error: string, refused = false): ConnectionProbe => ({
  ok: false,
  refused,
  accountRef: null,
  accountLabel: null,
  facts: [],
  error: error.slice(0, USE_ERROR_MAX),
});

/** A probe call's outcome as the probe routes read it. */
function probeOf(outcome: CallOutcome): ConnectionProbe {
  if (!outcome.ok) return probeFailure(outcome.error, outcome.refused);
  const probe = connectionProbe.safeParse(outcome.result);
  return probe.success ? probe.data : probeFailure('the connector answered a probe that does not read as one');
}

export function scopeBindingOf(connection: Connection, b: VerticalConnectorBinding): ConnectionScopeBinding {
  return {
    ...b.options,
    operation: b.operation,
    permission: b.permission,
    tenantId: connection.tenantId,
    scopeId: b.scopeId,
    vertical: connection.vertical,
    boundAt: b.boundAt,
  };
}

/**
 * What the inspection routes and the relay's connect-time gate ask of a vertical-defined provider,
 * for one (tenant, vertical). `activity`, `credential` and `certificate` are absent, so those
 * routes keep answering 501 / 404 for such a connection.
 */
export function verticalConnectorInspector(
  deps: VerticalConnectorDeps,
  provider: string,
  context: { tenantId: TenantId; vertical: string; scopeId: ScopeId | null },
): Required<Pick<ConnectionInspector, 'probe' | 'probeCandidate' | 'bindScope' | 'bindings' | 'unbindScope' | 'credentialHosts'>> {
  return {
    // D-81 (#3640): the running version's declaration, as every call is held to it. Always enforced:
    // the `fetch` the vertical's connector is handed refuses. A field the version binds to no host
    // (pushed before the binding) is named, and is not watched.
    credentialHosts: async (_host, connection) => {
      const resolved = await deps.resolve({ tenantId: connection.tenantId, vertical: connection.vertical, scopeId: null, provider: connection.provider });
      if ('refused' in resolved) throw new Error(resolved.refused);
      const fields = resolved.declaration.fields ?? [];
      return {
        enforced: true,
        fields: fields.flatMap((f) => (f.secret && f.sentTo ? [{ field: f.key, ...f.sentTo }] : [])),
        unbound: unboundSecretFields(resolved.declaration),
      };
    },
    // A probe that cannot run is an answer the verify route shows, never a 500.
    probe: async (host, connection) => {
      try {
        const resolved = await deps.resolve({ tenantId: connection.tenantId, vertical: connection.vertical, scopeId: null, provider: connection.provider });
        if ('refused' in resolved) return probeFailure(resolved.refused);
        const through = await callThrough(deps, resolved, await openFor(deps, connection), connection);
        const state = await stateOf(host, connection, null);
        const probed = probeOf(
          await applyConnectorCall(deps, connection, null, through.target, { role: 'probe', provider: connection.provider, connection: through.connection, state }),
        );
        // #4315 §4.9: a connection that works and signs read links is tested for its headers too, on
        // its first bound folder, and the person testing it is told the outcome.
        if (!probed.ok || !resolved.declaration.presign) return probed;
        const first = (await storedBindings(host, connection))[0];
        const check = first ? await headerCheckThrough(deps, connection, first.scopeId as ScopeId) : null;
        return check && probed.facts.length < 16 ? { ...probed, facts: [...probed.facts, sourceHeaderCheckFact(check)] } : probed;
      } catch (e) {
        return probeFailure(`the probe could not run: ${message(e)}`);
      }
    },
    // To the vertical's serving deployment (§6.3), so not the asking scope's. No connection exists
    // yet, so nothing is recorded and no state is applied.
    probeCandidate: async (secret) => {
      const resolved = await deps.resolve({ tenantId: context.tenantId, vertical: context.vertical, scopeId: null, provider });
      if ('refused' in resolved) return probeFailure(resolved.refused);
      // The trial is the one call with no connection yet: the relay judged and counted the address first.
      const typed = typedHostIn(deps, resolved.declaration, secret);
      let target = typed === null ? resolved.target : { ...resolved.target, connectionHost: typed };
      if (injectsAnyField(resolved.declaration)) {
        if (!deps.sealCandidate) {
          return probeFailure(`${provider} is tried without handing the credential to the app, which this environment cannot do yet; the credential was not checked`);
        }
        try {
          target = { ...target, candidate: await deps.sealCandidate({ tenantId: context.tenantId, vertical: context.vertical, provider, secret }) };
        } catch (e) {
          return probeFailure(`the probe could not run: ${message(e)}`);
        }
      }
      let answer: { status: number; body: unknown };
      try {
        answer = await deps.call(target, { role: 'probe-candidate', provider, secret: credentialForCode(resolved.declaration, secret) });
      } catch (e) {
        return probeFailure(`the call into the app's connector did not complete: ${message(e)}`);
      }
      if (answer.status !== 200) return probeFailure(`the app's connector answered HTTP ${answer.status}`);
      const parsed = connectorCallResponse.safeParse(answer.body);
      if (!parsed.success) return probeFailure("the app's connector answered something that is not a connector-call response");
      const r = parsed.data;
      return probeOf(r.ok ? { ok: true, result: r.result } : { ok: false, refused: r.refused, error: r.error });
    },
    bindScope: async (host, connection, target) => scopeBindingOf(connection, await bindScope(deps, host, connection, target as unknown as BindTarget)),
    bindings: async (host, connection) => (await storedBindings(host, connection)).map((b) => scopeBindingOf(connection, b)),
    unbindScope: unbindVerticalBinding(deps),
  };
}

/**
 * #4854: the connection a routed event names, as the first-party keyed connectors' requests name
 * theirs: a `connectionId` string at the top of its payload. Absent, or not a string, names none, and
 * the event goes through the one connection its scope has bound, as before.
 */
function namedConnection(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const named = (payload as { connectionId?: unknown }).connectionId;
  return typeof named === 'string' ? named : undefined;
}

/**
 * The `connector:<namespace>.<name>` handler: one routed event, dispatched into the drained scope's
 * own deployment with that scope's binding (or none) and state. Expressed as
 * `connectorDispatchHandler` expresses its outcomes: a refusal settles `failed`, anything retryable
 * throws (the drain settles it `pending`), and a delivered event is `done`.
 */
export function verticalConnectorDispatchHandler(deps: VerticalConnectorDeps): PlatformRequestHandler {
  return async (ctx, request) => {
    const provider = request.kind.slice(CONNECTOR_DISPATCH_KIND_PREFIX.length);
    const payload = connectorDispatchPayload.parse(request.payload);
    if (payload.event.tenantId !== ctx.tenantId || payload.event.scopeId !== ctx.scopeId) {
      return {
        status: 'failed',
        error:
          `routed event ${payload.event.id} is stamped (${payload.event.tenantId}, ${payload.event.scopeId}), ` +
          `which is not the drained scope (${ctx.tenantId}, ${ctx.scopeId})`,
      };
    }
    // #2732, #4854: the connection is chosen by the EVENT'S scope, among its own connections BOUND
    // there, so an own connection not (or no longer) bound never shadows anything: after an account
    // change the old one stays live and unbound beside the new. Another scope's own is never listed.
    const boundOn = async (c: Connection) =>
      (await deps.host.admin.getConnectorState(c.id, verticalConnectorBindingKey(ctx.scopeId), { tenantId: c.tenantId })) != null;
    // One read for the scope's own and the tenant's, split here: the owner is checked on every row, so a
    // directory that predates `ownerScopeOrTenant` and lists more still hands on only these two.
    const usable = await deps.host.admin.listConnections(deps.actor, { tenantId: ctx.tenantId, vertical: ctx.vertical, provider, ownerScopeOrTenant: ctx.scopeId });
    const own = usable.filter((c) => c.ownerScopeId === ctx.scopeId);
    const tenantOwned = usable.filter((c) => c.ownerScopeId === null);
    const boundOwn: Connection[] = [];
    for (const c of own) if (await boundOn(c)) boundOwn.push(c);
    // #3530 step 6: a scope that is not an install (the drain admits only an environment given
    // connections of its own) never falls back to the tenant's connection, which is production's.
    const ownOnly = ctx.connections !== undefined && ctx.connections !== 'all';
    let row: Connection;
    const named = namedConnection(payload.event.payload);
    if (named !== undefined) {
      // #4854: the event names its connection. Only one bound to its scope is admitted, its own or
      // (for an install) the tenant's; an unknown, revoked, unbound or another scope's connection is
      // refused in the same words, so the answer tells nothing about a connection the scope cannot use.
      let chosen = boundOwn.find((c) => c.id === named);
      if (!chosen && !ownOnly) {
        const tenants = tenantOwned.find((c) => c.id === named);
        if (tenants && (await boundOn(tenants))) chosen = tenants;
      }
      if (!chosen) {
        return {
          status: 'failed',
          error: `event ${payload.event.id} names connection ${named}, which is not a '${provider}' connection bound to scope ${ctx.scopeId}`,
        };
      }
      row = chosen;
    } else if (boundOwn.length === 1) {
      row = boundOwn[0]!;
    } else {
      // Several of its own bound and none named: chosen exactly as before #4854 (the scope's own are
      // passed over), because installs live today route such events and must keep being delivered.
      // The warning tells the owner which app should start naming its connection.
      if (boundOwn.length > 1) {
        console.warn(
          `connector:${provider}: app '${ctx.vertical}' has ${boundOwn.length} of its own '${provider}' connections bound to scope ${ctx.scopeId}, ` +
            `and event ${payload.event.id} names none of them; it is dispatched as before. A top-level connectionId in the event's payload chooses one.`,
        );
      }
      // With no own connection bound, an environment's event is settled refused, never sent through another.
      if (ownOnly) {
        return {
          status: 'failed',
          error: `no connection of this environment's own is bound to scope ${ctx.scopeId} for '${provider}', and an environment never uses the tenant's`,
        };
      }
      const rows = tenantOwned;
      if (rows.length !== 1) {
        throw new Error(
          rows.length === 0
            ? `no live '${provider}' connection for tenant ${ctx.tenantId} / app '${ctx.vertical}'`
            : `tenant ${ctx.tenantId} holds ${rows.length} live '${provider}' connections for app '${ctx.vertical}'; a routed event names none of them`,
        );
      }
      row = rows[0]!;
    }
    const resolved = await deps.resolve({ tenantId: ctx.tenantId, vertical: ctx.vertical, scopeId: ctx.scopeId, provider, connectionOwner: row.ownerScopeId });
    if ('refused' in resolved) throw new Error(resolved.refused);
    const through = await callThrough(deps, resolved, await openFor(deps, row), row);
    const stored = await deps.host.admin.getConnectorState(row.id, verticalConnectorBindingKey(ctx.scopeId), { tenantId: row.tenantId });
    let binding: VerticalConnectorBinding | null = null;
    if (stored !== undefined && stored !== null) {
      const parsed = verticalConnectorBinding.safeParse(stored);
      if (!parsed.success) throw new Error(`the stored binding of connection ${row.id} to scope ${ctx.scopeId} does not read as one`);
      binding = parsed.data;
    }
    // A sweep or another dispatch writing this scope's state: not tried this pass, and no attempt
    // is counted, so a held lease never wears down the event's retries.
    const lease = await claimStateLease(deps, row, ctx.scopeId);
    if (!lease) return { status: 'deferred' };
    const held = heldLease(deps, lease);
    let outcome: CallOutcome;
    try {
      const state = await stateOf(deps.host, row, ctx.scopeId);
      outcome = await applyConnectorCall(deps, row, ctx.scopeId, through.target, {
        role: 'dispatch',
        provider,
        connection: through.connection,
        scopeId: ctx.scopeId,
        binding,
        event: payload.event,
        state,
      }, held);
    } finally {
      await releaseStateLease(deps, row, ctx.scopeId, lease);
    }
    if (outcome.ok) {
      return {
        status: 'done',
        result: { eventId: payload.event.id, ...(ctx.deliveryPath === undefined ? {} : { deliveryPath: ctx.deliveryPath }) },
      };
    }
    if (outcome.refused) return { status: 'failed', error: `the ${provider} connector refused event ${payload.event.id}: ${outcome.error}` };
    // #3377, behind the switch: a status the vertical's answer carries decides terminality as a
    // first-party dispatch's does (#618), and the attribution never takes the vertical's word for
    // who refused. Off, or a call that produced no answer: retried, as it always was.
    if (deps.failureFacts && outcome.answer) {
      const failed = new ConnectorCallFailed(verticalFailureOf(outcome.answer));
      if (isTerminalDispatchFailure(failed)) {
        const failure = attributeFailure(failed);
        return { status: 'failed', error: `the ${provider} connector failed event ${payload.event.id}: ${failed.message} — ${terminalFailureNote(failure, provider)}`, failure };
      }
      throw failed;
    }
    throw new Error(outcome.error);
  };
}

/**
 * A vertical's failed answer, as far as the platform takes it at its word (#3377). Its `status`
 * decides whether the delivery is over, which only ever concerns the vertical's own delivery. WHO
 * refused is a different claim: an operator reads "refused by this platform before anything was
 * sent" as the platform's own word, and a vertical's answer must not be able to put it there. So a
 * carried `origin: 'platform'` reads as `unknown`, and the taxonomy `code` and `permission` that only
 * a platform refusal carries are dropped. A `provider` or `unknown` origin is kept: it blames no one
 * the platform answers for.
 */
export function verticalFailureOf(answer: ConnectorCallFailure): ConnectorCallFailure {
  const { code: _code, permission: _permission, origin, ...rest } = answer;
  return { ...rest, ...(origin === undefined ? {} : { origin: origin === 'platform' ? 'unknown' : origin }) };
}
