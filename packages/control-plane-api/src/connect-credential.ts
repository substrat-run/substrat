import { isPrimaryScope, type ScopeHost } from '@substrat-run/kernel';
import {
  CONNECT_CREDENTIAL_DEFAULT_TTL_SECONDS,
  CONNECT_CREDENTIAL_KIND,
  CONNECTION_CREDENTIAL_REFUSED,
  CONNECTION_CREDENTIAL_STORED,
  PLATFORM_REQUEST_ENTITY_TYPE,
  codeForRefusalStatus,
  connectCredentialRequest,
  isUndecodablePlatformRequest,
  isVerticalConnectorProvider,
  platformRequestId,
  principalId,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  instant,
  SOURCE_UPLOAD_PENDING_MS,
  bindOptionsLines,
  sourceBindingLabelKey,
  sourceBindingMode,
  sourceBindingRootText,
  verticalConnectorBinding,
  verticalConnectorBindingKey,
  z,
  type Connection,
  type ConnectionId,
  type ConnectCredentialField,
  type ConnectCredentialOutcomeEvent,
  type ConnectCredentialRefusal,
  type ConnectCredentialRequest,
  type ConnectionRelayResult,
  type PlatformActorId,
  type PlatformRequest,
  type PlatformRequestFailure,
  type PrincipalId,
  type Scope,
  type ScopeId,
  type SourceBindingMode,
  type StoredCredentialGeneration,
  type TenantId,
} from '@substrat-run/contracts';
import type { ConnectRequestClient } from './connect-request.js';
import { assertReturnUrlBelongsToScope, ConnectUrlRelayError } from './connect-url.js';
import { ConnectionRelayError, TypedAddressRefused, type VerticalConnectorDeclarationOf } from './connection-relay.js';
import type { PlatformRequestHandler } from './platform-drain.js';
import { readSourceBindingMode, setSourceBindingMode, type SourceBindingModeOptions } from './source-binding-mode.js';
import { sharedWithScope } from './connection-shares.js';
import { withdrawSourceUploadPending, writeSourceUploadPending, type SourceUploadWithdrawal } from './source-upload-pending.js';
import { sourceConnectionLive } from './source-connection-live.js';

/**
 * The platform's form for a pasted connection credential a vertical asked for by WRITING (K-58 step
 * 6, #3374 decision (b); broker RFC §8, the write-only door, #3476; connections.md §3.5.2).
 *
 * The vertical's operation writes a `connect-credential` intent after its own permission check, and
 * its harness sends the browser to the platform's page for it. The page reads the intent out of the
 * scope that wrote it, holds it to the checks below, and renders the form. The person types the key
 * into the PLATFORM's page; its submission is probed and sealed by the upsert relay's own core, and
 * the outcome goes back into the scope as an event. The vertical calls nothing, and its operations and
 * its scope never hold the value. A namespaced provider's candidate probe is the app's own connector
 * code (`probeCandidate`), which is handed the value to check it, as on the relay, except a field its
 * version declares `injectAs` for (sealed for that one call and injected at the exit,
 * `credential-candidate.ts`); that is the only place app code meets it.
 *
 * ## Trust model
 *
 * - **Who can ask.** Only an operation inside the scope: the row is written by the kernel, in the
 *   operation's transaction, after its own check. Its requester is the kernel's stamp, which the
 *   connection records as `createdBy`; a requester who is not a person, or a person under
 *   impersonation (K-42), gets no form.
 * - **Who can submit.** Whoever holds the page's URL and the browser that opened it: the control
 *   plane's page pairs the form with a cookie it set (`connect-credential-page.ts`), and refuses a
 *   submission from another origin. The URL names the tenant, the scope and the request id, and the
 *   id is found only in the scope that wrote it.
 * - **For how long.** The request's `ttlSeconds` (at most 30 minutes) counts from the operation.
 * - **What is stored.** Only the fields the form asked for: a namespaced provider's serving
 *   declaration's, or the request's for a provider the platform runs, which must be one with no
 *   consent round. The store is the upsert relay's core: the same preview refusal, scope-own rules,
 *   account keying and probe-before-store (#605), with the scope proven because the request was read
 *   out of its own journal.
 * - **The value.** Never written to the intent row, its result, the outcome event, an error or a
 *   log line. A refusal names the provider's sentence only on the row, never the value.
 */

/** What the page shows: the form, a refusal (with a validated return, or a page of its own), or a stored credential. */
export type ConnectCredentialAnswer =
  | {
      kind: 'form';
      provider: string;
      label: string;
      fields: ConnectCredentialField[];
      error?: 'missing' | 'address';
      upload?: ConnectCredentialUploadQuestion;
      /** #4315 (A2): the question for a folder the app has not bound yet, asked about the options the app sent. */
      firstUpload?: ConnectCredentialFirstUploadQuestion;
      /** #4315 (N1): the folder was just set to read only from this form; the request is still open. */
      notice?: 'read-only';
    }
  /**
   * `upload`: the folder's mode after this key, when the form asked (#4315). `uploadNotSet`: read-write was
   * chosen and allowed, and setting it failed after the key was stored, so the folder stays read.
   */
  | {
      kind: 'stored';
      location: string | null;
      upload?: SourceBindingMode;
      uploadNotSet?: true;
      /**
       * #4315 (A2): read-write was chosen for a folder not bound yet; it opens only if the app binds exactly the options
       * shown before this instant. The page offers to take it back.
       */
      uploadPending?: { adoptBefore: string };
      /** #4315 (A2): what the page's "Do not allow uploads" came to (`SourceUploadWithdrawal`). */
      withdrawn?: SourceUploadWithdrawal;
    }
  | {
      kind: 'refused';
      refusal: ConnectCredentialRefusal;
      status: 400 | 403 | 404 | 409 | 410 | 422 | 503;
      location: string | null;
    };

/**
 * #4315: the upload question the form asks when the key it takes rotates a connection already bound in this
 * scope, for a connector that declares uploads. The key is the proof: whoever types it in this submit may let
 * the app upload (B4), and a key stored without that answer leaves the folder read (B3). Read is checked by
 * default; the request can neither set nor preselect it (its schema has no such field). `current` is the
 * folder's mode before this form. `mayAllowUploads` is false where this submit would not store every field of
 * the credential (a connector whose consent round writes the token, C2): such a form can only keep it read.
 */
export interface ConnectCredentialUploadQuestion {
  folder: string | null;
  /**
   * The binding the question is about (its `boundAt`), posted back with the answer: a yes counts only if the folder
   * is still bound that way at the submit, so a folder bound again between the form and its submit stays read.
   */
  boundAt: string | null;
  current: SourceBindingMode;
  conditionalCreate: boolean;
  mayAllowUploads: boolean;
}

/**
 * #4315 (A2): the question a form asks when the connection it stores has no binding in this scope yet and the
 * request names the options the app will bind it with. `lines` are those options, every one shown whole as the
 * app's words for the folder (`bindOptionsLines`); a request whose options cannot be shown so was refused when it
 * was written. The choice waits `minutes` for the scope's first bind, and opens uploads only if that bind stores
 * exactly these options.
 */
export interface ConnectCredentialFirstUploadQuestion {
  lines: string[];
  conditionalCreate: boolean;
  mayAllowUploads: boolean;
  minutes: number;
}

/**
 * #4315 (A2): the form field the first-connection question posts. Its own, so a yes given to that question is never
 * read as an answer to the rotation question, nor the other way round, when the folder was bound or unbound between
 * the form and its submit: each question's answer counts only for the question shown.
 */
export const CONNECT_CREDENTIAL_FIRST_UPLOAD_FIELD = '_upload_first';

/** The form field the upload question's binding is posted back in ({@link ConnectCredentialUploadQuestion.boundAt}). */
export const CONNECT_CREDENTIAL_BOUND_FIELD = '_bound';
/** The form field the upload question posts; never a key a credential field may take (those start with a letter). */
export const CONNECT_CREDENTIAL_UPLOAD_FIELD = '_upload';
/** The form field of the button that sets the folder to read only without a key (#4315, N1). */
export const CONNECT_CREDENTIAL_ACTION_FIELD = '_action';
/** What a credential store answers the form beside the relay's result: see `ConnectionUpsertOptions.onCredential`. */
export type ConnectCredentialStored = ConnectionRelayResult & { credential?: { generation: StoredCredentialGeneration | null; fresh: boolean } };

export interface ConnectCredentialDeps {
  host: ScopeHost;
  actor: PlatformActorId;
  /**
   * Whether a named environment given connections of its own (`reach` `own`) may take a pasted
   * credential: the control plane's `ENVIRONMENT_OWN_CONNECT_CREDENTIAL`, the switch the drain reads
   * through `ownConnectionKind`. Unset, every scope but an install is refused, as the drain holds it inert.
   */
  ownReach?: boolean;
  /** The scope's deployment, as the drain reaches it. `undefined`: unreachable. */
  clientFor: (rec: Scope) => Promise<ConnectRequestClient | undefined>;
  /**
   * Whether the platform takes a pasted credential for a provider it runs: a registered connector
   * with no consent round. A provider with a round is asked for with `connect-provider` instead.
   */
  pasteable: (provider: string) => boolean;
  /** A namespaced provider's serving declaration, as the upsert relay reads it. Absent: none is served. */
  declarationOf?: VerticalConnectorDeclarationOf;
  /**
   * The upsert relay's core (`relayConnectionUpsert`) with the relay route's options and the caller
   * proven. Probes, then seals; throws `ConnectionRelayError` on a refusal.
   */
  upsert: (body: {
    tenantId: TenantId;
    scopeId: ScopeId;
    provider: string;
    secret: Record<string, string>;
    createdBy: PrincipalId;
    owner: 'tenant' | 'scope';
    grants: string[];
    label?: string;
    externalAccountRef?: string;
  }) => Promise<ConnectCredentialStored>;
  now?: () => number;
  /**
   * #4315: the mode door's options, passed only where uploads are on. With them, a form that rotates a
   * connection bound in this scope, for a connector declaring `upload` and `presign.signing`, asks whether the
   * app may upload to its folder.
   */
  sourceModes?: SourceBindingModeOptions;
}

type Ids = { tenantId: string; scopeId: string; requestId: string };

const refusedBy = (status: number): PlatformRequestFailure => ({
  origin: 'platform',
  code: codeForRefusalStatus(status) ?? 'precondition_failed',
  permission: null,
});

/** The instant a request stops being usable, or `null` for a row whose time does not parse. */
export function connectCredentialExpiry(request: Pick<PlatformRequest, 'requestedAt'>, payload: ConnectCredentialRequest): number | null {
  const at = Date.parse(request.requestedAt);
  if (Number.isNaN(at)) return null;
  return at + (payload.ttlSeconds ?? CONNECT_CREDENTIAL_DEFAULT_TTL_SECONDS) * 1000;
}

function returnWith(returnUrl: string, refusal: ConnectCredentialRefusal | null, subjectRef: string | undefined): string {
  const url = new URL(returnUrl);
  if (refusal) url.searchParams.set('error', refusal);
  if (subjectRef) url.searchParams.set('subjectRef', subjectRef);
  return url.toString();
}

function refusalEvent(request: PlatformRequest, provider: string, status: number): ConnectCredentialOutcomeEvent {
  return {
    type: CONNECTION_CREDENTIAL_REFUSED,
    entity: { entityType: PLATFORM_REQUEST_ENTITY_TYPE, entityId: request.id },
    payload: {
      request: request.id,
      provider,
      connectionId: null,
      created: null,
      code: refusedBy(status).code,
      status,
    },
  };
}

/** A request found, held to every check, with what the form asks for. */
interface Located {
  tenantId: TenantId;
  scopeId: ScopeId;
  client: ConnectRequestClient;
  request: PlatformRequest;
  payload: ConnectCredentialRequest;
  person: PrincipalId;
  returnTo: string | null;
  fields: ConnectCredentialField[];
  label: string;
  /** The rotated connection and how its folder stands, when the form asks the upload question. */
  upload: (ConnectCredentialUploadQuestion & { connectionId: string }) | null;
  /** #4315 (A2): the question for a folder not bound yet, asked only when `upload` is not. */
  firstUpload: ConnectCredentialFirstUploadQuestion | null;
}

async function locate(deps: ConnectCredentialDeps, ids: Ids): Promise<Located | ConnectCredentialAnswer> {
  const now = deps.now ?? Date.now;
  const unknown: ConnectCredentialAnswer = { kind: 'refused', refusal: 'connect_unknown', status: 404, location: null };
  const unavailable: ConnectCredentialAnswer = { kind: 'refused', refusal: 'connect_unavailable', status: 503, location: null };
  const t = tenantIdSchema.safeParse(ids.tenantId);
  const s = scopeIdSchema.safeParse(ids.scopeId);
  const r = platformRequestId.safeParse(ids.requestId);
  if (!t.success || !s.success || !r.success) return unknown;
  const tenantId: TenantId = t.data;
  const scopeId: ScopeId = s.data;

  const rec = await deps.host.admin.getScopeRecord(deps.actor, tenantId, scopeId);
  if (!rec || rec.tenantId !== tenantId || !rec.vertical) return unknown;
  // #2005: a scope that is not an install takes a credential only where the drain would let it ask
  // (a named environment with connections of its own, behind its switch), whatever the drain has
  // reached yet. Spends nothing: settling it inert is the drain's, so the two cannot disagree.
  if (!isPrimaryScope(rec)) {
    const reach = deps.ownReach ? await deps.host.admin.connectionReach(deps.actor, tenantId, scopeId).catch(() => 'none' as const) : 'none';
    if (reach !== 'own') return { kind: 'refused', refusal: 'connect_refused', status: 403, location: null };
  }
  const client = await deps.clientFor(rec);
  if (!client) return unavailable;

  // The one request, never the scope's backlog: a broker-live scope's journal is not bounded.
  let pending;
  try {
    pending = await client.getPendingPlatformRequest(tenantId, scopeId, r.data);
  } catch {
    return unavailable;
  }
  const request =
    pending && !isUndecodablePlatformRequest(pending) && pending.id === r.data && pending.kind === CONNECT_CREDENTIAL_KIND && pending.decodeError === undefined
      ? pending
      : undefined;
  if (!request) return unknown;

  // Every refusal past this point spends the request, with its event: what it asked for will not change.
  const refuse = async (
    refusal: ConnectCredentialRefusal,
    status: 400 | 403 | 404 | 409 | 410,
    error: string,
    provider: string,
    returnTo: string | null,
    subjectRef?: string,
  ): Promise<ConnectCredentialAnswer> => {
    try {
      await client.settlePlatformRequest(tenantId, scopeId, request.id, {
        status: 'failed',
        lastError: error,
        failure: refusedBy(status),
        event: refusalEvent(request, provider, status),
      });
    } catch {
      return unavailable;
    }
    return { kind: 'refused', refusal, status, location: returnTo ? returnWith(returnTo, refusal, subjectRef) : null };
  };

  const parsed = connectCredentialRequest.safeParse(request.payload);
  if (!parsed.success) {
    // No provider an event could name: the row is settled without one.
    try {
      await client.settlePlatformRequest(tenantId, scopeId, request.id, {
        status: 'failed',
        lastError: 'the connect-credential request does not parse',
        failure: refusedBy(400),
      });
    } catch {
      return unavailable;
    }
    return { kind: 'refused', refusal: 'connect_refused', status: 400, location: null };
  }
  const payload = parsed.data;
  const { provider, subjectRef } = payload;

  let returnTo: string | null = null;
  if (payload.returnUrl) {
    try {
      await assertReturnUrlBelongsToScope(deps.host, deps.actor, { tenantId, scopeId, returnUrl: payload.returnUrl });
      returnTo = payload.returnUrl;
    } catch (e) {
      if (!(e instanceof ConnectUrlRelayError)) throw e;
      return refuse('connect_refused', 400, e.message, provider, null);
    }
  }

  const person = principalId.safeParse(request.requestedBy);
  if (!person.success || request.impersonation !== null) {
    return refuse('connect_refused', 403, 'a credential is pasted by a person acting as themselves', provider, returnTo, subjectRef);
  }

  const expiresAtMs = connectCredentialExpiry(request, payload);
  if (expiresAtMs === null || expiresAtMs <= now()) {
    // Its settle was lost after the value was stored: the drain settles it `done`, with its event.
    if (await storedOutcomeOf(deps, { tenantId, vertical: rec.vertical, provider, requestId: request.id })) {
      return { kind: 'stored', location: returnTo ? returnWith(returnTo, null, subjectRef) : null };
    }
    return refuse('connect_expired', 410, 'the credential request expired before the form was sent', provider, returnTo, subjectRef);
  }

  let fields: ConnectCredentialField[];
  const label = payload.label ?? provider;
  let uploads = false;
  let conditionalCreate = false;
  let typedHolds = true;
  if (isVerticalConnectorProvider(provider)) {
    if (!deps.declarationOf) {
      return refuse('connect_refused', 409, `'${provider}' is a namespaced provider, and this deployment does not run one`, provider, returnTo, subjectRef);
    }
    const found = await deps.declarationOf(provider, { tenantId, vertical: rec.vertical });
    if ('refused' in found) return refuse('connect_refused', 409, found.refused, provider, returnTo, subjectRef);
    // #5269: a connector connected by its consent round that also takes a webhook asks a person for its
    // signing secret alone: the round writes the token (the relay refuses one typed here), and keeps only
    // the signing secret when it renews the connection.
    const { oauth, webhook } = found.declaration;
    uploads = Boolean(found.declaration.upload && found.declaration.presign?.signing);
    conditionalCreate = found.declaration.upload?.conditionalCreate ?? false;
    // C2: a connector connected by a consent round keeps its token from the round, never from this form.
    typedHolds = !oauth;
    const typed = oauth && webhook ? found.declaration.fields.filter((f) => f.key === webhook.secretField) : found.declaration.fields;
    // Only the form's half of a declared field: where it may be sent is the declaration's business.
    fields = typed.map((f) => ({
      key: f.key,
      label: f.label,
      secret: f.secret,
      ...(f.placeholder ? { placeholder: f.placeholder } : {}),
      ...(f.optional ? { optional: true as const } : {}),
    }));
    if (fields.length === 0) {
      return refuse('connect_refused', 409, `'${provider}' declares no field to paste`, provider, returnTo, subjectRef);
    }
  } else {
    if (!deps.pasteable(provider)) {
      return refuse(
        'connect_refused',
        409,
        `'${provider}' is not a provider the platform takes a pasted credential for (one with a consent round is asked for with connect-provider)`,
        provider,
        returnTo,
        subjectRef,
      );
    }
    // The schema requires them for a provider the platform runs.
    fields = payload.fields ?? [];
  }

  // F4: never for a copy of the data (a preview or a fork); the impersonated were refused above.
  const upload =
    uploads && deps.sourceModes && isPrimaryScope(rec)
      ? await rotatedUploadQuestion(deps, deps.sourceModes, { tenantId, scopeId, vertical: rec.vertical, provider, payload, mayAllowUploads: typedHolds })
      : null;
  const firstUpload =
    uploads && deps.sourceModes && isPrimaryScope(rec) && !upload && payload.bindOptions
      ? await firstUploadQuestion(deps, { tenantId, scopeId, vertical: rec.vertical, provider, payload, conditionalCreate, mayAllowUploads: typedHolds })
      : null;
  return { tenantId, scopeId, client, request, payload, person: person.data, returnTo, fields, label, upload, firstUpload };
}

/**
 * The upload question for a form that will rotate a connection already bound in this scope, or `null`.
 * The connection the store rotates is the one keyed as the request keys it: the app, the provider, the owner
 * (this scope's own, or the tenant's) and the account when the request names one. With none named the probe
 * may name it, so the answer is applied only if the store reports it rotated this very connection. F5: asked
 * only in the space the connection belongs to: the scope's own connection, or a tenant connection not shared
 * into this scope from another (D-99); a shared one is answered in its own space, and its rotation there sets
 * this scope's folder back to read. A connection that cannot upload asks nothing.
 */
async function rotatedUploadQuestion(
  deps: ConnectCredentialDeps,
  modes: SourceBindingModeOptions,
  of: { tenantId: TenantId; scopeId: ScopeId; vertical: string; provider: string; payload: ConnectCredentialRequest; mayAllowUploads: boolean },
): Promise<Located['upload']> {
  const owner = of.payload.owner === 'scope' ? of.scopeId : null;
  const rows = (await deps.host.admin.listConnections(deps.actor, { tenantId: of.tenantId, vertical: of.vertical, provider: of.provider, ownerScopeId: owner })).filter(
    // A connection whose last use failed (`error`) is still the one a rotation writes, and the one most often rotated.
    (c) => sourceConnectionLive(c) && (of.payload.externalAccountRef === undefined || c.externalAccountRef === of.payload.externalAccountRef),
  );
  if (rows.length !== 1) return null;
  const connection = rows[0]!;
  if (connection.ownerScopeId === null && (await sharedWithScope(deps.host, connection, of.scopeId))) return null;
  try {
    const view = await readSourceBindingMode(deps.host, deps.actor, { tenantId: of.tenantId, scopeId: of.scopeId, connectionId: connection.id }, modes);
    const binding = verticalConnectorBinding.safeParse(await deps.host.admin.getConnectorState(connection.id, verticalConnectorBindingKey(of.scopeId), { tenantId: of.tenantId }));
    const folder = binding.success
      ? sourceBindingRootText(binding.data, await deps.host.admin.getConnectorState(connection.id, sourceBindingLabelKey(of.scopeId), { tenantId: of.tenantId }))
      : null;
    return {
      connectionId: connection.id,
      folder,
      boundAt: binding.success ? binding.data.boundAt : null,
      current: view.mode,
      conditionalCreate: view.conditionalCreate,
      mayAllowUploads: of.mayAllowUploads,
    };
  } catch {
    // Not bound here, or it cannot upload: the form asks nothing, as before.
    return null;
  }
}

/**
 * #4315 (A2): the question for a form whose connection has no binding in this scope yet, or `null`. Asked when the
 * request names the options the app will bind with, the connection keyed as the request keys it is absent or not
 * bound here, and it is not a tenant connection shared into this scope from another (F5). Decided again at the
 * submit, on the connection the store wrote ({@link unboundHere}).
 */
async function firstUploadQuestion(
  deps: ConnectCredentialDeps,
  of: {
    tenantId: TenantId;
    scopeId: ScopeId;
    vertical: string;
    provider: string;
    payload: ConnectCredentialRequest;
    conditionalCreate: boolean;
    mayAllowUploads: boolean;
  },
): Promise<ConnectCredentialFirstUploadQuestion | null> {
  const lines = bindOptionsLines(of.payload.bindOptions);
  if (!lines) return null;
  const owner = of.payload.owner === 'scope' ? of.scopeId : null;
  const rows = (await deps.host.admin.listConnections(deps.actor, { tenantId: of.tenantId, vertical: of.vertical, provider: of.provider, ownerScopeId: owner })).filter(
    (c) => of.payload.externalAccountRef === undefined || c.externalAccountRef === of.payload.externalAccountRef,
  );
  if (rows.length > 1) return null;
  if (rows.length === 1 && !(await unboundHere(deps, rows[0]!, of.scopeId))) return null;
  return { lines, conditionalCreate: of.conditionalCreate, mayAllowUploads: of.mayAllowUploads, minutes: SOURCE_UPLOAD_PENDING_MS / 60_000 };
}

/** Whether `connection` has no binding in `scopeId` and is the scope's to answer for: not a tenant one shared in (F5). */
async function unboundHere(deps: Pick<ConnectCredentialDeps, 'host'>, connection: Connection, scopeId: ScopeId): Promise<boolean> {
  if (connection.ownerScopeId === null && (await sharedWithScope(deps.host, connection, scopeId))) return false;
  const binding = await deps.host.admin.getConnectorState(connection.id, verticalConnectorBindingKey(scopeId), { tenantId: connection.tenantId });
  return binding === undefined || binding === null;
}

const isAnswer = (v: Located | ConnectCredentialAnswer): v is ConnectCredentialAnswer => 'kind' in v;

/**
 * The page's GET: the form for a pending request, or why there is none. A form spends nothing, so a
 * reload renders it again until it is sent or the request expires.
 */
export async function openConnectCredentialForm(deps: ConnectCredentialDeps, ids: Ids): Promise<ConnectCredentialAnswer> {
  const found = await locate(deps, ids);
  if (isAnswer(found)) return found;
  return { kind: 'form', provider: found.payload.provider, label: found.label, fields: found.fields, ...uploadOf(found) };
}

/** #4315 (A2): the form field value of the stored page's "Do not allow uploads". */
export const CONNECT_CREDENTIAL_WITHDRAW_UPLOAD = 'withdraw-upload';

const uploadOf = (found: Located): { upload?: ConnectCredentialUploadQuestion; firstUpload?: ConnectCredentialFirstUploadQuestion } => {
  if (found.firstUpload) return { firstUpload: found.firstUpload };
  if (!found.upload) return {};
  const { connectionId: _id, ...question } = found.upload;
  return { upload: question };
};

/**
 * The page's POST: the values typed into the form, probed and sealed, and the request settled with
 * its event. `values` is the submitted form; only the fields the form asked for are read from it.
 *
 * A double submission stores twice, the second a rotation of the first with the same value; one
 * settle lands, because the settle is a compare-and-set on `pending`.
 */
export async function submitConnectCredentialForm(
  deps: ConnectCredentialDeps,
  ids: Ids,
  values: ReadonlyMap<string, string>,
): Promise<ConnectCredentialAnswer> {
  // #4315 (A2): the stored page's "Do not allow uploads". The request is spent by then, so it is not located; the
  // page's pairing names it, and taking a choice back only ever narrows.
  if (values.get(CONNECT_CREDENTIAL_ACTION_FIELD) === CONNECT_CREDENTIAL_WITHDRAW_UPLOAD) return withdrawUpload(deps, ids);
  const found = await locate(deps, ids);
  if (isAnswer(found)) return found;
  const { tenantId, scopeId, client, request, payload, person, returnTo, fields } = found;

  // N1: set the folder to read only, with no key. Only narrows, so anyone the app sends may press it (the
  // app's server too); it spends nothing, and the form is shown again to say so.
  if (values.get(CONNECT_CREDENTIAL_ACTION_FIELD) === 'read-only' && found.upload && deps.sourceModes) {
    await setSourceBindingMode(deps.host, deps.actor, { tenantId, scopeId, connectionId: found.upload.connectionId, mode: 'read', changedBy: person }, deps.sourceModes);
    const again = await locate(deps, ids);
    if (isAnswer(again)) return again;
    return { kind: 'form', provider: payload.provider, label: again.label, fields: again.fields, ...uploadOf(again), notice: 'read-only' };
  }

  const secret: Record<string, string> = {};
  for (const field of fields) {
    const value = (values.get(field.key) ?? '').trim();
    if (value === '') {
      // Nothing is spent: the form is shown again, empty, with a line saying what is missing.
      if (!field.optional) return { kind: 'form', provider: payload.provider, label: found.label, fields, error: 'missing', ...uploadOf(found) };
      continue;
    }
    secret[field.key] = value;
  }

  let stored: ConnectCredentialStored;
  try {
    stored = await deps.upsert({
      tenantId,
      scopeId,
      provider: payload.provider,
      secret,
      createdBy: person,
      owner: payload.owner ?? 'tenant',
      grants: payload.grants ?? [],
      ...(payload.label ? { label: payload.label } : {}),
      ...(payload.externalAccountRef ? { externalAccountRef: payload.externalAccountRef } : {}),
    });
  } catch (e) {
    if (!(e instanceof ConnectionRelayError)) throw e;
    // D-98: an address that may not be reached is a thing to type again, like a missing field. Nothing is spent.
    if (e instanceof TypedAddressRefused) return { kind: 'form', provider: payload.provider, label: found.label, fields, error: 'address', ...uploadOf(found) };
    // The deployment cannot store now, or the provider could not be asked: nothing is spent.
    if (e.status === 503 || e.status === 429) {
      return {
        kind: 'refused',
        refusal: 'connect_unavailable',
        status: 503,
        location: returnTo ? returnWith(returnTo, 'connect_unavailable', payload.subjectRef) : null,
      };
    }
    const refusal: ConnectCredentialRefusal = e.status === 422 ? 'connect_credential_refused' : 'connect_refused';
    try {
      await client.settlePlatformRequest(tenantId, scopeId, request.id, {
        status: 'failed',
        // The platform's own sentence, never the relay's: a probe's answer can quote what it was sent,
        // and the row is in the scope's journal, its history and every export. The status and the
        // code on `failure` and the event are what diagnose it.
        lastError: storeRefusalSentence(e.status),
        failure: refusedBy(e.status),
        event: refusalEvent(request, payload.provider, e.status),
      });
    } catch {
      // The store refused, so nothing changed; the request expires on its own if this settle was lost.
    }
    const status = e.status === 422 ? 422 : e.status === 501 ? 409 : (e.status as 400 | 403 | 404 | 409);
    return { kind: 'refused', refusal, status, location: returnTo ? returnWith(returnTo, refusal, payload.subjectRef) : null };
  }

  const result: StoredOutcome = { connectionId: stored.connectionId, created: stored.created, storedAt: new Date((deps.now ?? Date.now)()).toISOString() };
  const event = storedEvent(request, payload.provider, result);
  // The event-bearing settle, retried while it fails transiently: the kernel writes the event only on
  // the settle that moves the row out of `pending`, so a retry never writes it twice. Only a `400`, an
  // app whose platform surface predates the event and refuses to parse it, settles the row without it,
  // so the outcome is still on the intent. One that never lands leaves the request pending with the outcome
  // noted on the connection, where the drain finds it and settles the request `done` (`storedOutcomeOf`).
  let settled = false;
  for (let attempt = 1; attempt <= SETTLE_ATTEMPTS; attempt++) {
    try {
      await client.settlePlatformRequest(tenantId, scopeId, request.id, { status: 'done', result, event });
      settled = true;
      break;
    } catch (e) {
      if ((e as { status?: unknown } | null)?.status === 400) {
        await client.settlePlatformRequest(tenantId, scopeId, request.id, { status: 'done', result }).then(() => (settled = true), () => undefined);
        break;
      }
    }
  }
  if (!settled) {
    await deps.host.admin
      .putConnectorState(stored.connectionId, storedOutcomeKey(request.id), { created: result.created, storedAt: result.storedAt }, { tenantId })
      .catch(() => undefined);
  }
  // #4315: the rotation raised the connection's credential generation before the key was written, so every
  // folder of the connection now reads `read` (B3; a shared one's in other spaces too). The folder bound here
  // becomes read-write only when the person who typed this key chose it, every field stored came from this
  // submit (C2), and the store rotated the very connection the question was about. The write is fenced on
  // the generation this store wrote, so a later rotation wins over it (C1). Through the one mode door, so it
  // is audited as the dashboard's change is. After the request is settled, so the key is spent before or
  // with the mode it opens (F7). If it fails, the folder stays read and the page says uploads were not allowed.
  let upload: SourceBindingMode | undefined;
  let uploadNotSet = false;
  if (found.upload && deps.sourceModes && stored.connectionId === found.upload.connectionId && !stored.created) {
    upload = 'read';
    const chosen = sourceBindingMode.safeParse(values.get(CONNECT_CREDENTIAL_UPLOAD_FIELD));
    const credential = stored.credential;
    // The answer is for the binding the form showed: one made again since (another `boundAt`) stays read.
    const sameBinding = found.upload.boundAt !== null && values.get(CONNECT_CREDENTIAL_BOUND_FIELD) === found.upload.boundAt;
    if (chosen.success && chosen.data === 'read-write' && sameBinding && found.upload.mayAllowUploads && credential?.fresh && credential.generation) {
      try {
        await setSourceBindingMode(
          deps.host,
          deps.actor,
          // For the binding the form showed: one made again while the key was stored (the probe is the app's code) is refused.
          { tenantId, scopeId, connectionId: stored.connectionId, mode: 'read-write', changedBy: person, credential: credential.generation, boundAt: found.upload.boundAt! },
          deps.sourceModes,
        );
        upload = 'read-write';
      } catch (e) {
        uploadNotSet = true;
        console.error(JSON.stringify({ event: 'connect-credential.upload-mode-not-set', connectionId: stored.connectionId, code: (e as { code?: unknown } | null)?.code ?? null }));
      }
    }
  }

  // #4315 (A2): a folder not bound yet. Decided again here, on the connection the store wrote (A2-3): it must have
  // no binding in this scope, and not be a tenant connection shared into it. Every submit replaces the choice the
  // connection held for this scope; read-write is recorded only on the same terms as above (B4, C2), carrying the
  // generation this store left (none for a connection it created; a rotation that lost its generation records
  // nothing), and waits 10 minutes for the scope's first bind.
  let uploadPending: { adoptBefore: string } | undefined;
  if (found.firstUpload && deps.sourceModes && payload.bindOptions) {
    const connection = (await deps.host.admin.listConnections(deps.actor, { tenantId })).find((c) => c.id === stored.connectionId);
    if (connection && (await unboundHere(deps, connection, scopeId))) {
      upload = 'read';
      const of = { tenantId, connectionId: stored.connectionId, scopeId };
      const chosen = sourceBindingMode.safeParse(values.get(CONNECT_CREDENTIAL_FIRST_UPLOAD_FIELD));
      const credential = stored.credential;
      const generationHolds = credential !== undefined && (stored.created ? credential.generation === null : credential.generation !== null);
      try {
        if (chosen.success && chosen.data === 'read-write' && found.firstUpload.mayAllowUploads && credential?.fresh && generationHolds) {
          const at = (deps.now ?? Date.now)();
          const adoptBefore = new Date(at + SOURCE_UPLOAD_PENDING_MS).toISOString();
          await writeSourceUploadPending(deps.host, of, {
            requestId: request.id,
            mode: 'read-write',
            chosenBy: person,
            chosenAt: new Date(at).toISOString(),
            adoptBefore,
            bindOptions: payload.bindOptions,
            credential: credential.generation,
          });
          uploadPending = { adoptBefore };
        } else {
          await writeSourceUploadPending(deps.host, of, null);
        }
      } catch (e) {
        uploadPending = undefined;
        if (chosen.success && chosen.data === 'read-write') uploadNotSet = true;
        console.error(JSON.stringify({ event: 'connect-credential.upload-pending-not-set', connectionId: stored.connectionId, code: (e as { code?: unknown } | null)?.code ?? null }));
      }
    }
  }

  return {
    kind: 'stored',
    location: returnTo ? returnWith(returnTo, null, payload.subjectRef) : null,
    ...(upload ? { upload } : {}),
    ...(uploadNotSet ? { uploadNotSet: true as const } : {}),
    ...(uploadPending ? { uploadPending } : {}),
  };
}

/** #4315 (A2): take back the choice the request `ids.requestId` left waiting for this scope's first bind. */
async function withdrawUpload(deps: ConnectCredentialDeps, ids: Ids): Promise<ConnectCredentialAnswer> {
  const t = tenantIdSchema.safeParse(ids.tenantId);
  const s = scopeIdSchema.safeParse(ids.scopeId);
  const r = platformRequestId.safeParse(ids.requestId);
  if (!t.success || !s.success || !r.success) return { kind: 'refused', refusal: 'connect_unknown', status: 404, location: null };
  const rec = await deps.host.admin.getScopeRecord(deps.actor, t.data, s.data);
  if (!rec || rec.tenantId !== t.data || !rec.vertical) return { kind: 'refused', refusal: 'connect_unknown', status: 404, location: null };
  if (!deps.sourceModes) return { kind: 'stored', location: null, withdrawn: 'nothing' };
  const withdrawn = await withdrawSourceUploadPending(deps.host, deps.actor, deps.sourceModes, { tenantId: t.data, vertical: rec.vertical, scopeId: s.data, requestId: r.data });
  // Only what is known: read after a choice cleared or a folder set back; otherwise no claim about the folder's mode.
  return { kind: 'stored', location: null, ...(withdrawn === 'cleared' || withdrawn === 'stopped' || withdrawn === 'read' ? { upload: 'read' as const } : {}), withdrawn };
}

/** What a stored credential's request ends with. */
type StoredOutcome = { connectionId: ConnectionId; created: boolean; storedAt: string };

function storedEvent(request: Pick<PlatformRequest, 'id'>, provider: string, outcome: StoredOutcome): ConnectCredentialOutcomeEvent {
  return {
    type: CONNECTION_CREDENTIAL_STORED,
    entity: { entityType: PLATFORM_REQUEST_ENTITY_TYPE, entityId: request.id },
    payload: { request: request.id, provider, connectionId: outcome.connectionId, created: outcome.created, code: null, status: null },
  };
}

const storedOutcomeKey = (requestId: string) => `connect-credential:stored:${requestId}`;
const storedOutcomeNote = z.object({ created: z.boolean(), storedAt: instant });

/**
 * The outcome of a request whose credential was stored and whose settle never landed, read off the
 * connection it was noted on; `null` when none was. Asked only of a request about to be refused, so a
 * stored credential is never reported as a refused one.
 */
async function storedOutcomeOf(
  { host, actor }: Pick<ConnectCredentialDeps, 'host' | 'actor'>,
  of: { tenantId: TenantId; vertical: string; provider: string; requestId: string },
): Promise<StoredOutcome | null> {
  const rows = await host.admin.listConnections(actor, { tenantId: of.tenantId, vertical: of.vertical, provider: of.provider });
  for (const row of rows) {
    const note = storedOutcomeNote.safeParse(await host.admin.getConnectorState(row.id, storedOutcomeKey(of.requestId), { tenantId: of.tenantId }));
    if (note.success) return { connectionId: row.id, ...note.data };
  }
  return null;
}

/** How many times the form tries the settle that carries a stored credential's event. */
const SETTLE_ATTEMPTS = 3;

/**
 * What a refused store leaves on the intent row: a fixed sentence per status, so nothing a provider
 * answered (which may quote the value) reaches the scope.
 */
export function storeRefusalSentence(status: number): string {
  return status === 422
    ? 'not stored: the check of the credential typed into the form failed'
    : `not stored: the platform refused to store the credential typed into the form (${status})`;
}

/**
 * The drain's handler for `connect-credential`. A request is used by the platform's form, never by
 * the drain, so a fresh one is left alone (`deferred`) and one past its expiry is settled `failed` as
 * `expected`, with its event. One whose credential was stored, though its settle was lost, is settled
 * `done` instead.
 */
export function connectCredentialDrainHandler(
  opts: Pick<ConnectCredentialDeps, 'host' | 'actor'> & { now?: () => number },
): PlatformRequestHandler {
  const now = opts.now ?? Date.now;
  return async (ctx, request) => {
    const parsed = connectCredentialRequest.safeParse(request.payload);
    if (!parsed.success) {
      return { status: 'failed', error: 'the connect-credential request does not parse', failure: refusedBy(400) };
    }
    const { provider } = parsed.data;
    const expiresAtMs = connectCredentialExpiry(request, parsed.data);
    const expired = expiresAtMs === null || expiresAtMs <= now();
    if (!expired) return { status: 'deferred' };
    const stored = await storedOutcomeOf(opts, { tenantId: ctx.tenantId, vertical: ctx.vertical, provider, requestId: request.id });
    if (stored) return { status: 'done', result: stored, event: storedEvent(request, provider, stored) };
    return {
      status: 'failed',
      error: 'the credential request expired before the form was sent',
      failure: refusedBy(410),
      event: refusalEvent(request, provider, 410),
      expected: true,
    };
  };
}
