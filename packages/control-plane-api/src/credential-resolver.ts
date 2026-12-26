import {
  CREDENTIAL_BINDING_MAX_HOSTS,
  SubstratError,
  connectionId as connectionIdSchema,
  credentialRef,
  credentialResolution,
  credentialResolutionCaller,
  connectorOAuthAccessDue,
  injectionSchemeOf,
  isVerticalConnectorProvider,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  type Connection,
  type CredentialRef,
  type CredentialResolution,
  type CredentialResolutionCaller,
  type ConnectorOAuth,
  type ConnectionId,
  type OpenConnection,
  type OutsideConnectorManifest,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { isPrimaryScope } from '@substrat-run/kernel';
import type { CredentialCandidate } from './credential-candidate.js';
import type { ConnectorOAuthRefresh } from './connector-oauth.js';
import { resolveVerticalConnectorTarget, type VerticalConnectorReads } from './vertical-connectors.js';

/**
 * The resolver behind credential injection (broker RFC §8.2–8.3, Track D, #3476; D-81): the
 * control plane, where a connection's credential is stored sealed, opening it for the fence
 * (`apps/vertical-egress`) to inject into one request. The fence asks with the caller the router set
 * on the dispatch and a reference app code named (`x-substrat-credential`); this answers the value,
 * the field's D-81 binding and how it rides, or a refusal that names no value.
 *
 * **The caller's own connection, and nothing wider.** The tenant, app and scope come from the
 * dispatch, never from the reference. The connector must be one the scope's RUNNING version declares
 * (the same read a connector call is resolved by, so a promote that drops it stops it here at the next
 * call), the field must be a secret field of it that names the hosts it may be sent to, and the
 * connection opened is the live one of that (tenant, app, provider[, account]). How the value rides
 * is the field's own `injectAs`, and a field that declares none is never injected. A scope that is not
 * an install (a preview, a fork, a named environment) is answered only from a connection of its own,
 * as its connector calls are (#3530 step 6), and the tenant's is never opened for it.
 *
 * **A connection-level call names its one connection.** A `probe` or a `sweep-connection` serves no
 * scope, so the router names the connection it dispatched the call for instead, and only that one is
 * opened: the reference must name its provider, and its account if it names any. The connector must be
 * one the app's serving version declares, which is the version such a call runs.
 *
 * **A trial names the credential itself.** A `probe-candidate` is made before any connection holds what a
 * person typed, so the router names it sealed (`openCredentialCandidate`). It answers only for the tenant,
 * app and provider it was sealed for, until its end, and opens no stored connection.
 *
 * **Vertical-defined connectors only.** A first-party connector's credential (a plain slug) is used by
 * the platform's own code and never handed to an app's request: the app declares no binding for it,
 * and injecting it would hand the app the tenant's account at that provider.
 *
 * **It covers a credential sent as it is** (RFC §8.3): an expired one is refused rather than refreshed,
 * since a refresh needs the connector. The exception is a connector the platform connects by OAuth
 * (#4806): its access token is the platform's, so a due one is renewed here first (`refresh`, one at a
 * time per connection) and the renewed value is injected. A due token is never injected. A value that could not ride in a header (a control character,
 * too long) is refused, never trimmed.
 *
 * Bound nowhere yet: the control plane exports it as an entrypoint behind its own switch, and the
 * fence's `CREDENTIALS` binding is set in no environment.
 */

export interface CredentialResolverDeps {
  /** The directory and registry reads a connector call is resolved by. */
  reads: VerticalConnectorReads;
  /** `HostAdmin.openConnection`: the live connection's opened credential, or undefined. Throws when several are live and no account is named. */
  open(tenantId: TenantId, vertical: string, provider: string, account?: string, ownerScopeId?: ScopeId): Promise<OpenConnection | undefined>;
  /** The live connection with this id among the (tenant, vertical, provider)'s, or undefined. Metadata only. */
  connection(
    tenantId: TenantId,
    vertical: string,
    provider: string,
    id: string,
  ): Promise<(Pick<Connection, 'id' | 'externalAccountRef' | 'ownerScopeId'> & { releaseDigest?: string | null }) | undefined>;
  /**
   * #2614 (RFC §4): the manifest of an outside connector's release, read only once the release is
   * admitted on this use (`admitOutsideConnectorRelease`: its bytes, a live approval, no isolation
   * condition unmet). A refusal throws as the admission words it. Absent: this control plane runs no
   * outside connector, and a call naming one is refused.
   */
  outsideRelease?(provider: string, digest: string): Promise<OutsideConnectorManifest>;
  /**
   * #3476: the typed credential a trial's sealed token holds, or null when it does not open, has ended or
   * is not one (`openCredentialCandidate`). Absent: this control plane tries none without handing it over.
   */
  candidate?(token: string): Promise<CredentialCandidate | null>;
  /**
   * #4806: renew a due access token of a connector the platform connects by OAuth
   * (`refreshConnectorOAuth`). Absent: such a token is refused once it is due, as any expired one is.
   */
  refresh?(input: {
    tenantId: TenantId;
    vertical: string;
    provider: string;
    connectionId: ConnectionId;
    oauth: ConnectorOAuth;
    secret: Readonly<Record<string, string>>;
  }): Promise<ConnectorOAuthRefresh>;
  now(): string;
}

/** What a resolution opens: a stored connection, as `openConnection` answers it, or the typed credential a trial carries. */
type OpenedCredential = Pick<OpenConnection, 'secret' | 'expiresAt'> & { id?: OpenConnection['id'] };

/** Which connection a caller may have opened, and the scope (null: none) whose running version must declare its connector. */
interface Opening {
  scopeId: ScopeId | null;
  account: string | undefined;
  owner: ScopeId | undefined;
  /** Set when the caller named one connection: the row opened must be it. */
  only?: string;
  /** Set for a trial: the typed credential itself, so no connection is opened. */
  typed?: OpenedCredential;
}

const refuse = (status: number, reason: string): CredentialResolution => ({ ok: false, status, reason });

/** `openConnection`'s refusal of an unselected read with several live connections, as both hosts word it. */
const isSeveralLive = (e: unknown, provider: string): boolean =>
  e instanceof Error && e.message.includes(`has multiple live '${provider}' connections`);

/** The scope caller's: its install's tenant connection, or an environment's own. */
async function openingForScope(deps: CredentialResolverDeps, tenantId: TenantId, vertical: string, rawScope: string, ref: CredentialRef): Promise<Opening | CredentialResolution> {
  const scope = scopeIdSchema.safeParse(rawScope);
  if (!scope.success) return refuse(400, 'the caller names no valid tenant and scope');
  const record = await deps.reads.scope(tenantId, scope.data);
  if (!record || record.vertical !== vertical) return refuse(403, `scope ${scope.data} is not an install of '${vertical}' in this tenant`);
  // A scope that is not an install calls out only through a connection of its own (#3530 step 6);
  // `resolveVerticalConnectorTarget` refuses it unless it is a named environment given its own.
  return { scopeId: scope.data, account: ref.account, owner: isPrimaryScope(record) ? undefined : scope.data };
}

/** The connection-level caller's: the one connection the call was dispatched for. */
async function openingForConnection(deps: CredentialResolverDeps, tenantId: TenantId, vertical: string, rawId: string, ref: CredentialRef): Promise<Opening | CredentialResolution> {
  const id = connectionIdSchema.safeParse(rawId);
  if (!id.success) return refuse(400, 'the caller names no valid connection');
  const row = await deps.connection(tenantId, vertical, ref.provider, id.data);
  if (!row) return refuse(403, `this call is made for another connection than a live ${ref.provider} one of '${vertical}' in this tenant`);
  if (ref.account !== undefined && ref.account !== row.externalAccountRef) {
    return refuse(403, `this call is made for one ${ref.provider} connection, and the reference names another account`);
  }
  return { scopeId: null, account: row.externalAccountRef ?? undefined, owner: row.ownerScopeId ?? undefined, only: row.id };
}

/** A trial's: the typed credential the dispatch carries, for the tenant, app and provider it was sealed for. */
async function openingForCandidate(deps: CredentialResolverDeps, tenantId: TenantId, vertical: string, token: string, ref: CredentialRef): Promise<Opening | CredentialResolution> {
  const candidate = deps.candidate ? await deps.candidate(token) : null;
  if (!candidate || candidate.tenantId !== tenantId || candidate.vertical !== vertical) {
    return refuse(403, `this call carries no typed credential that can be tried for '${vertical}' in this tenant`);
  }
  if (candidate.provider !== ref.provider) return refuse(403, `this call tries a ${candidate.provider} credential, and the reference names ${ref.provider}`);
  // Whose account it is, is what the trial asks, so a reference cannot know it yet.
  if (ref.account !== undefined) return refuse(403, `this call tries a ${ref.provider} credential that belongs to no account yet, and the reference names one`);
  return { scopeId: null, account: undefined, owner: undefined, typed: { secret: candidate.secret, expiresAt: null } };
}

/** The caller's live stored connection, opened, or why it is not. */
async function openStored(deps: CredentialResolverDeps, tenantId: TenantId, vertical: string, provider: string, { account, owner, only }: Opening): Promise<OpenedCredential | CredentialResolution> {
  let open: OpenConnection | undefined;
  try {
    open = await deps.open(tenantId, vertical, provider, account, owner);
  } catch (e) {
    // The one refusal `openConnection` throws: several live connections and no account named. Any
    // other throw (an unseal, the directory's RPC) is a failure, not an answer, and is rethrown, so
    // the fence answers it as no answer rather than handing the app a permanent refusal. Matched on
    // the message both hosts write, since an error class does not survive the Durable Object hop.
    if (account === undefined && isSeveralLive(e, provider)) {
      return refuse(409, `more than one ${provider} connection is live; name the account in the reference`);
    }
    throw e;
  }
  if (!open) return refuse(404, `no live ${provider} connection${account ? ` for that account` : ''}`);
  if (only !== undefined && open.id !== only) return refuse(409, `the connection this call is made for is no longer the live ${provider} one`);
  if (open.expiresAt !== null && Date.parse(open.expiresAt) <= Date.parse(deps.now())) {
    return refuse(409, `the ${provider} connection's credential has expired; reconnect it`);
  }
  return open;
}

/** Answer one reference for one caller. Never throws for a refusal; a read that fails throws, and the fence answers it as no answer. */
export async function resolveInjectedCredential(given: CredentialResolverDeps, rawCaller: unknown, rawRef: unknown): Promise<CredentialResolution> {
  // A scope caller's record is read once per resolve: the caller's check and the target's are of the
  // same record, read for this fetch. Nothing is kept across resolves.
  const deps: CredentialResolverDeps = { ...given, reads: scopeReadOnce(given.reads) };
  const caller = credentialResolutionCaller.safeParse(rawCaller);
  if (!caller.success) return refuse(400, 'the caller is not one the router sets on a dispatch: { vertical, tenantId } and a scopeId, a connectionId or a sealed candidate');
  const asking: CredentialResolutionCaller = caller.data;
  const tenant = tenantIdSchema.safeParse(asking.tenantId);
  if (!tenant.success) return refuse(400, 'the caller names no valid tenant');
  const ref = credentialRef.safeParse(rawRef);
  if (!ref.success) return refuse(400, 'the reference does not name a credential: { provider, field, account? }');

  const { vertical } = asking;
  const { provider, field } = ref.data;
  const named = `${provider} field '${field}'`;
  // Before the vertical connector's paths: this caller names a connection too.
  if ('outsideConnector' in asking) return resolveForOutsideConnector(deps, tenant.data, asking, ref.data);
  if (!isVerticalConnectorProvider(provider)) {
    return refuse(403, `${provider} is a platform connector: its credential is used by the platform's own code and is never injected into an app's request`);
  }

  const opening =
    'scopeId' in asking
      ? await openingForScope(deps, tenant.data, vertical, asking.scopeId, ref.data)
      : 'connectionId' in asking
        ? await openingForConnection(deps, tenant.data, vertical, asking.connectionId, ref.data)
        : await openingForCandidate(deps, tenant.data, vertical, asking.candidate, ref.data);
  if ('ok' in opening) return opening;
  const { scopeId } = opening;
  const target = await resolveVerticalConnectorTarget(deps.reads, {
    tenantId: tenant.data,
    vertical,
    scopeId,
    provider,
    connectionOwner: scopeId,
  });
  if ('refused' in target) return refuse(403, target.refused);

  const declared = target.declaration.fields.find((f) => f.key === field);
  if (!declared) return refuse(404, `${provider} declares no field '${field}'`);
  if (!declared.secret) return refuse(409, `${named} is not secret, so it is not a credential and is never injected`);
  if (!declared.sentTo) {
    return refuse(409, `${named} names no host it may be sent to (sentTo), so it is never injected; push a version that declares one (D-81)`);
  }
  // How the value rides is the connector's to declare (`injectAs`); app code never chooses it.
  const scheme = injectionSchemeOf(declared);
  if (!scheme) return refuse(409, `${named} declares no way to be injected (injectAs), so it is never injected`);

  let open = opening.typed ?? (await openStored(deps, tenant.data, vertical, provider, opening));
  if ('ok' in open) return open;
  // #4806: the platform's own token, renewed before it is sent; a due one is never injected.
  const oauth = target.declaration.oauth;
  if (oauth && open.id !== undefined && connectorOAuthAccessDue(open.secret, Date.parse(deps.now()))) {
    if (!deps.refresh) return refuse(409, `the ${provider} access token has expired, and this control plane renews none; connect it again`);
    const renewed = await deps.refresh({
      tenantId: tenant.data,
      vertical,
      provider,
      connectionId: open.id,
      oauth,
      secret: open.secret as Readonly<Record<string, string>>,
    });
    if (!renewed.ok) return refuse(renewed.status, renewed.reason);
    // Judged again on a fresh clock: the token request, the write and the lease took time, and a token
    // the provider issued for less than the skew is due the moment it arrives.
    if (connectorOAuthAccessDue(renewed.secret, Date.parse(deps.now()))) {
      return refuse(503, `the renewed ${provider} access token is already due; try again in a moment`);
    }
    open = { ...open, secret: renewed.secret };
  }
  const value = (open.secret as Record<string, unknown>)[field];
  if (typeof value !== 'string' || value.length === 0) return refuse(404, `the ${provider} ${opening.typed ? 'credential being tried' : 'connection'} holds no value for '${field}'`);

  const answer = credentialResolution.safeParse({ ok: true, value, binding: declared.sentTo, scheme });
  // Only the value can fail here: the binding and the scheme were parsed where they were declared.
  if (!answer.success) return refuse(422, `the stored value of ${named} cannot be sent in a header`);
  return answer.data;
}

/**
 * #2614 (RFC §4): the credential a call made from an outside connector's release names, for the one
 * connection the control plane dispatched it for. Answered only while that connection is live, is of
 * the release's provider and still selects that digest, and while the release is admitted; the
 * field's hosts and scheme are the approved manifest's, never anything the call says.
 */
async function resolveForOutsideConnector(
  deps: CredentialResolverDeps,
  tenantId: TenantId,
  asking: Extract<CredentialResolutionCaller, { outsideConnector: unknown }>,
  ref: CredentialRef,
): Promise<CredentialResolution> {
  const { provider, digest } = asking.outsideConnector;
  const named = `${ref.provider} field '${ref.field}'`;
  if (ref.provider !== provider) return refuse(403, `a call from a release of '${provider}' names a credential of '${ref.provider}'`);
  if (!deps.outsideRelease) return refuse(503, 'this control plane runs no outside connector');
  const id = connectionIdSchema.safeParse(asking.connectionId);
  if (!id.success) return refuse(400, 'the caller names no valid connection');
  const row = await deps.connection(tenantId, asking.vertical, provider, id.data);
  if (!row) return refuse(403, `this call is made for another connection than a live ${provider} one of '${asking.vertical}' in this tenant`);
  if (ref.account !== undefined && ref.account !== row.externalAccountRef) {
    return refuse(403, `this call is made for one ${provider} connection, and the reference names another account`);
  }
  if (row.releaseDigest !== digest) return refuse(409, `connection ${row.id} no longer runs release ${digest} of '${provider}'`);
  let manifest: OutsideConnectorManifest;
  try {
    manifest = await deps.outsideRelease(provider, digest);
  } catch (e) {
    // The admission's own refusal is the answer; a read that failed is not, and the fence answers it as none.
    if (e instanceof SubstratError || e instanceof ControlPlaneError) return refuse(e.status, e.message);
    throw e;
  }
  const declared = manifest.credentialFields.find((f) => f.name === ref.field);
  if (!declared) return refuse(404, `release ${digest} of '${provider}' declares no credential field '${ref.field}'`);
  if (!declared.injectAs) return refuse(409, `${named} declares no way to be injected (injectAs), so it is never sent`);
  if (declared.sentTo.length > CREDENTIAL_BINDING_MAX_HOSTS) {
    return refuse(409, `${named} names ${declared.sentTo.length} hosts, more than the ${CREDENTIAL_BINDING_MAX_HOSTS} one credential may be sent to, so it is never injected`);
  }
  const open = await openStored(deps, tenantId, asking.vertical, provider, {
    scopeId: null,
    account: row.externalAccountRef ?? undefined,
    owner: row.ownerScopeId ?? undefined,
    only: row.id,
  });
  if ('ok' in open) return open;
  const value = (open.secret as Record<string, unknown>)[ref.field];
  if (typeof value !== 'string' || value.length === 0) return refuse(404, `the ${provider} connection holds no value for '${ref.field}'`);
  const answer = credentialResolution.safeParse({ ok: true, value, binding: { hosts: declared.sentTo }, scheme: declared.injectAs });
  if (!answer.success) return refuse(422, `the stored value of ${named} cannot be sent in a header`);
  return answer.data;
}

/** `reads` with each scope's record read at most once: for one resolve, so a later fetch reads it again. */
function scopeReadOnce(reads: VerticalConnectorReads): VerticalConnectorReads {
  const read = new Map<string, ReturnType<VerticalConnectorReads['scope']>>();
  return {
    ...reads,
    scope: (tenantId, scopeId) => {
      const key = `${tenantId}/${scopeId}`;
      let record = read.get(key);
      if (!record) {
        record = reads.scope(tenantId, scopeId);
        read.set(key, record);
      }
      return record;
    },
  };
}

/** How many versions {@link versionsKeptIn} keeps; past it, the first kept is let go. */
export const KEPT_VERSIONS_MAX = 256;

/**
 * `reads` with a version's registry row kept in `kept` once it has been read, keyed by app and version id.
 * Only what a target takes from it is kept, `deploymentRef` and `outbound`, and neither changes for an id:
 * a version is published once (its id is the key, never written again) and those columns are never
 * updated. A version's rows go only with its app, which first needs no install, serving pointer or
 * channel left to name it. What does change about a version (its admission, retirement, a pruned
 * bundle) is not read here. A version not found is not kept. Everything else, the scope, the serving
 * pointer, the connection and the credential, is read on every resolve.
 */
export function versionsKeptIn(
  reads: VerticalConnectorReads,
  kept: Map<string, { deploymentRef: string | null; outbound: string[] | null }>,
): VerticalConnectorReads {
  return {
    ...reads,
    version: async (vertical, versionId) => {
      const key = `${vertical}/${versionId}`;
      const hit = kept.get(key);
      if (hit) return { deploymentRef: hit.deploymentRef, outbound: hit.outbound === null ? null : [...hit.outbound] };
      const row = await reads.version(vertical, versionId);
      if (!row) return row;
      if (kept.size >= KEPT_VERSIONS_MAX) kept.delete(kept.keys().next().value!);
      kept.set(key, { deploymentRef: row.deploymentRef, outbound: row.outbound ? [...row.outbound] : null });
      return row;
    },
  };
}
