import { isPrimaryScope, onRequestLandingFor, ulid, type ConnectionLandingOptionsInput, type ScopeHost } from '@substrat-run/kernel';
import { takeBackUnnamedGrants } from './outside-connectors.js';
import {
  CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY,
  CONNECTOR_OAUTH_REFRESH_KEY,
  CONNECTOR_OAUTH_REFRESH_LEASE_KEY,
  CONNECTOR_OAUTH_REFRESH_LEASE_MS,
  connectorOAuthRefreshLease,
  codeForRefusalStatus,
  instant,
  typedAddressHost,
  typedHostFieldOf,
  verticalConnectorHost,
  VERTICAL_CONNECTOR_HOST_KEY,
  connectionId,
  connectionRelayRequest,
  isVerticalConnectorProvider,
  type ConnectionId,
  type ConnectionProbe,
  type ErrorCode,
  type ConnectionRelayResult,
  type StoredCredentialGeneration,
  type ConnectionReach,
  type PlatformActorId,
  type Scope,
  type ScopeId,
  type TenantId,
  type OutsideConnectorManifest,
  type VerticalConnectorDeclaration,
} from '@substrat-run/contracts';
import { GENERATION_UNREADABLE, confirmCredentialGeneration, isGenerationUnreadable, raiseCredentialGeneration } from './credential-generation.js';

/**
 * The connection relay (connections.md §3.5.2) — the credential half of #574's routed
 * connector dispatch. A hosted CP-less vertical's tenant admin holds a provider credential
 * (a Scrive OAuth1 token, a Fortnox key) and needs to hand it to the platform's connection
 * store from the vertical's OWN admin screen: the vertical permission-checks the act
 * (`ctx.check`) and its harness POSTs the secret to `/internal/connections/upsert`, the
 * same shape as the email relay (#303). This module is that endpoint's logic, kept out of
 * the worker so it can be exercised against a real adapter.
 *
 * Trust posture, identical to the email relay: the shared PLATFORM_SECRET only proves "a
 * platform script is calling" — WHICH vertical is re-derived from the platform's own scope
 * record for the named `(tenantId, scopeId)`, so a caller cannot plant a credential on a
 * foreign vertical, and `grantToConnection`'s own checks pin every grant inside the
 * connection's (tenant, vertical). What the relay adds over a platform-request intent is
 * the posture connections.md §3.4 demands: the plaintext lives for the length of this call
 * and is sealed by the host's `SecretBox` — it never rests in a scope row, an event, an
 * intent payload, or the audit log.
 *
 * Upsert keyed (tenant, vertical, provider, externalAccountRef): no live connection →
 * create under a fresh id; one live → rotate its secret in place, reviving an
 * expired/errored row. Rotation preserves the connection id, so every grant tuple keyed on
 * it survives — which is why rotation is never revoke + create. Grants are re-applied on
 * every upsert (tuples are idempotent), so a re-connect also heals a missing grant.
 */
export class ConnectionRelayError extends Error {
  /**
   * The taxonomy code its status carries (#113), read by `errorCodeOf` and rendered by
   * `toProblem` with the status unchanged; `undefined` for 422 and 501, which the catalog has
   * no code at, and which stay `about:blank`. See `codeForRefusalStatus`.
   */
  readonly code: ErrorCode | undefined;
  constructor(
    message: string,
    /**
     * `503` is the odd one out and deliberately so (#603): 4xx says the request was
     * wrong, and this one was not — the DEPLOYMENT cannot store credentials. Answering
     * 500 (what an unrecognised throw collapses to) sent an operator looking for a bug
     * in the credential or the relay, when the plane knew at boot that it had no key.
     */
    readonly status: 400 | 403 | 404 | 409 | 422 | 429 | 501 | 503,
    /** The provider's own answer, when the refusal came from a pre-flight probe (#605). */
    readonly probe?: ConnectionProbe,
  ) {
    super(message);
    this.name = 'ConnectionRelayError';
    this.code = codeForRefusalStatus(this.status);
  }
}

/** A round minted to renew one connection ended in another account, or that connection is no longer live. */
export class ConnectionNotRenewed extends ConnectionRelayError {
  constructor(provider: string) {
    super(`this '${provider}' sign-in is not for the connection it was started to renew; nothing was stored`, 409);
    this.name = 'ConnectionNotRenewed';
  }
}

/** The address typed for the customer's own server may not be reached (D-98, #4846): what to type instead, with nothing stored or sent. */
export class TypedAddressRefused extends ConnectionRelayError {
  constructor(message: string) {
    super(message, 400);
    this.name = 'TypedAddressRefused';
  }
}

/**
 * What a door a PERSON types into (the dashboard's, the platform's form) hands the relay, so that it may
 * save the address of a customer's own server (D-98, #4846). A door without it, the app's own server's
 * among them, is refused for a connector that declares one.
 */
export interface TypedHostDoor {
  /** The platform's own domains (`typedHostRefusal`). None refuses every address. */
  platformDomains: readonly string[];
  /** Count one attempt of `tenantId` at an address its connection does not hold yet; false once the hour's are spent. */
  attempt(tenantId: TenantId): Promise<boolean>;
}

/** What an app's own server is told when it sends a connection whose customer's address it may not set. */
export const TYPED_HOST_DOOR_REFUSAL =
  "this connector reaches the address its customer types in, so it is connected where a person types that in: in the dashboard, or on the platform's form (a `connect-credential` request), never by the app's own server";

/**
 * Check a candidate credential against the provider BEFORE it is written (#605).
 *
 * The upsert used to mean "store it": the row landed, the console said Connected, and the
 * first evidence that the provider disagreed arrived on the next dispatch — after a
 * signature request had already failed. On a ROTATION it is worse than cosmetic, because
 * writing first replaces a working credential with a broken one.
 *
 * Only a definite refusal (the provider answering 401/403) blocks the write. An
 * unreachable provider does not: rejecting then would make an outage look like every
 * tenant's keys going bad, and would block the rotation someone is attempting *because*
 * things are broken. Unverifiable is stored, and reported as unverified.
 */
export type ConnectionCandidateProbe = (
  provider: string,
  secret: Record<string, string>,
  /** Who the credential is for, as this directory re-derived it: a vertical-defined provider's probe runs in that vertical. */
  context: ConnectionCandidateContext,
) => Promise<ConnectionProbe | undefined>;

/** The connection a candidate credential would become: its tenant, its vertical and the scope that asked. */
export interface ConnectionCandidateContext {
  tenantId: TenantId;
  vertical: string;
  scopeId: ScopeId | null;
}

/**
 * Finish a candidate credential on the platform side, before it is probed and stored (#2100).
 *
 * For a provider where part of the credential is the PLATFORM's to make: Microsoft 365 with a
 * certificate generates the keypair here, so the private key is created where it is sealed and
 * never travels through the caller. `previous` is the live connection's plaintext secret when
 * this upsert rotates one, so a provider can carry what must survive an edit (the keypair whose
 * certificate the tenant already uploaded).
 *
 * `expiresAt`: a date lands on the connection, `null` clears the one it holds (the credential
 * that had it is gone), and absent leaves it as it is.
 */
export type ConnectionCandidatePrepare = (
  candidate: Record<string, string>,
  previous: Record<string, string> | undefined,
) => Promise<{ secret: Record<string, string>; expiresAt?: string | null }>;

/**
 * The provider's {@link ConnectionCandidatePrepare}, or `undefined` when it has none. A lookup
 * rather than a call, so the relay opens the live credential only for a provider that will read
 * it: a provider with no preparation must rotate even when the old secret no longer opens (a
 * sealing key the deployment no longer holds), which is the case a rotation exists to repair.
 */
export type ConnectionCandidatePreparer = (provider: string) => ConnectionCandidatePrepare | undefined;

/**
 * The declaration a vertical-defined provider's connection is held to (vertical-connectors.md
 * §7.2): the one its vertical's SERVING version declares (the version a connection-level call and
 * a candidate probe run), or why there is none. Its `grants` are the connection's standing grants,
 * whatever the caller asks for. Its `fields` say whether the connector needs a credential at all: one
 * whose every field is optional may be connected with an empty secret (#3855).
 */
/**
 * #2614 (outside-connectors.md §3): the release an outside provider's connection is held to, as the
 * control plane admits it: the one `digest` names (the release a connection already runs), or the
 * provider's current release for a new one. `undefined` when `provider` is no outside connector's;
 * `refused` when it is one and has no admitted release to run.
 */
export type OutsideConnectorReleaseOf = (
  provider: string,
  digest?: string,
) => Promise<undefined | { refused: string } | { digest: string; approvalId: string; manifest: Pick<OutsideConnectorManifest, 'grants' | 'credentialFields'> }>;

export type VerticalConnectorDeclarationOf = (
  provider: string,
  context: { tenantId: TenantId; vertical: string },
) => Promise<
  | {
      // #4315: `upload` and `presign` let the credential form ask the upload question when it rotates a bound
      // connection; a source that leaves them out asks nothing, as before.
      declaration: Pick<VerticalConnectorDeclaration, 'grants' | 'fields' | 'oauth' | 'webhook'> & Partial<Pick<VerticalConnectorDeclaration, 'upload' | 'presign'>>;
    }
  | { refused: string }
>;

/**
 * #5269: the two halves of a connection whose connector declares both `oauth` and `webhook`: what the
 * consent round writes (the access token and the `_oauth_*` keys), and the webhook's signing secret, which
 * a person types. Null for any other connector, whose credential is written whole as before.
 */
function splitCredentialOf(declaration: Pick<VerticalConnectorDeclaration, 'oauth' | 'webhook'>): { round: readonly string[]; typed: string } | null {
  if (!declaration.oauth || !declaration.webhook) return null;
  return { round: [declaration.oauth.accessField, CONNECTOR_OAUTH_REFRESH_KEY, CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY], typed: declaration.webhook.secretField };
}

/** The sentence an empty secret is refused with — the one the schema's refinement used to give. */
const EMPTY_SECRET_REFUSAL = 'invalid connection relay request: secret — secret must not be empty';

/**
 * #3211: whether `provider`'s connections are keyed on the account its candidate probe names.
 *
 * For a provider whose credential does not say which account it reaches (a Stripe key does not
 * hold the account id), the caller has no account leg to send, so every paste used to land on the
 * one unkeyed row and rotate it, even with a key for another account: state written under one
 * account was then read with another's key. Keyed on the probe, a key for the same account rotates
 * its connection in place and a key for another account becomes a connection of its own.
 *
 * Only for a provider whose probe always names the account and whose connector opens a connection
 * by it: with two accounts connected, a read that names none throws (`openConnection`).
 */
export type ConnectionAccountFromProbe = (provider: string) => boolean;

/** What a preview or a fork is told when it asks to change a connection (#2005). */
export const PREVIEW_CONNECTIONS_REFUSAL =
  "previews and forks cannot change a tenant's connections: this scope is a preview or a fork";

/**
 * #3530 step 6: what a door answers the scope of a named environment given connections of its own
 * when the call reaches a connection that is not the scope's own: the tenant's (production's), or
 * another scope's. An environment never inherits production's connections (D-83).
 */
export const ENVIRONMENT_OWN_CONNECTIONS_REFUSAL =
  "an environment other than production makes its outside effects through connections of its own only, never the tenant's: " +
  "connect this one as the scope's own";

/**
 * Which connections `scope`'s outside effects may go through (D-83, #3530 step 6). An install is
 * `all` from its own record, with no further read, so an install's door costs what it did. For any
 * other scope the directory decides (`HostAdmin.connectionReach`): `own` for the scope of a named
 * environment given connections of its own, else `none`. Anything the directory answers but `own`
 * for a scope that is not an install reads `none`: the inert side.
 */
export async function connectionReachOfScope(
  host: Pick<ScopeHost, 'admin'>,
  actor: PlatformActorId,
  scope: Pick<Scope, 'tenantId' | 'id' | 'kind' | 'forkedFrom'>,
): Promise<ConnectionReach> {
  if (isPrimaryScope(scope)) return 'all';
  return (await host.admin.connectionReach(actor, scope.tenantId, scope.id)) === 'own' ? 'own' : 'none';
}

/**
 * #2732: what a scope's own connection, its bind and its unbind answer a call whose caller was not
 * established as the scope it names: they must be made from the vertical's worker, on the request
 * it is serving.
 */
export const PROVEN_CALLER_REFUSAL =
  "a scope's own connection is changed only by that scope: make this call from the app's worker, on the request it is serving";

/** What {@link relayConnectionUpsert} takes besides the request. */
export type ConnectionUpsertOptions = {
    probeCandidate?: ConnectionCandidateProbe;
    prepareCandidate?: ConnectionCandidatePreparer;
    /**
     * D-93 Q4: the half of `prepareCandidate` that asks the provider nothing, run in its place for an
     * environment whose connector calls are answered from recordings: what the connector needs before its
     * first call (a certificate's keypair). Absent, such a credential is stored as it was given.
     */
    prepareOffline?: ConnectionCandidatePreparer;
    /**
     * #3211: the providers whose connection is keyed on the account their probe names
     * ({@link ConnectionAccountFromProbe}). Absent, or false for a provider, keeps the account leg
     * the caller sends.
     */
    accountFromProbe?: ConnectionAccountFromProbe;
    /** Required for a dotted provider: a host without it refuses one. */
    declarationOf?: VerticalConnectorDeclarationOf;
    /** #2614: the outside connectors' releases. Absent, a provider is never read as one. */
    outsideRelease?: OutsideConnectorReleaseOf;
    /** D-98 (#4846): given by a door a person types into, and by no other ({@link TypedHostDoor}). */
    typedHosts?: TypedHostDoor;
    /**
     * #5269: this write is the platform's own consent round (`completeConnectorOAuthRound`), given by its
     * store and by no other door. For a connector declaring both `oauth` and `webhook` it decides which half
     * of the credential the write may set; the other half is kept from the connection it renews.
     */
    oauthRound?: true;
    /**
     * #4806: the one connection this write may renew. A credential of another account, or a connection
     * no longer live, stores nothing ({@link ConnectionNotRenewed}): never a second connection. It grants
     * nothing either: the connection keeps the keys it holds, in the scopes it holds them in, whichever of
     * the app's installs the round named and whatever the app declares by now.
     */
    renews?: string;
    /** #5269: the clock the connection's write lease is judged by, in ms. Default `Date.now`. */
    now?: () => number;
    /**
     * #2732: what an `owner: 'scope'` upsert is held to; a host without them refuses one. `proven`
     * is whether the call's caller was established as the scope it names. `scopeOwnable` says a
     * provider's connector opens a scope's own connection. `readLandings` reads a version's
     * declared landings, as the connector pass does.
     */
    scopeOwned?: {
      proven: boolean;
      scopeOwnable: (provider: string) => boolean;
      readLandings: ConnectionLandingOptionsInput['read'];
      /**
       * #3530 step 6: a provider whose connection the scope of a named environment given connections
       * of its own may hold as its own although no scope of an install may: its connector lands
       * through the connection's standing grants on that scope rather than through a binding, so no
       * on-request landing is asked of the running version (Scrive). Absent, none is.
       */
      environmentOwnable?: (provider: string) => boolean;
    };
    /**
     * #3365: told once a credential is stored, created or rotated. A connector's routed deliveries
     * that failed for want of it are pending in the tenant's scopes, and this is the moment to
     * drain them rather than wait for the sweep. Never awaited for the answer, and never a reason
     * to fail the upsert that has already happened.
     *
     * `ownerScopeId` (#3530 step 6): the scope whose own connection was stored, or null for the
     * tenant's. A named environment's scope learns its own connection's key only through a reconcile,
     * which the caller may run for that scope (`reconcileEnvironmentOwnScope`).
     */
    onUpserted?: (connection: { tenantId: TenantId; vertical: string; provider: string; ownerScopeId: ScopeId | null }) => void;
    /**
     * #4315: told, once the credential is stored, which credential generation the write made (null for a new
     * connection, which has none yet) and whether every field the stored credential holds came from this call
     * (`fresh`): false where a half was kept from the connection it renews (#5269) or the platform prepared a
     * field. The credential form uses both to record a person's choice of upload mode for the key they typed.
     * Not part of the relay's answer, so an app's server is never told either.
     */
    onCredential?: (credential: { generation: StoredCredentialGeneration | null; fresh: boolean }) => void;
    /** #4806: the address a connection's provider calls, or null for one that takes no webhook now. Read only when the request asks. */
    webhookAddress?: (id: ConnectionId) => Promise<string | null>;
  };

export async function relayConnectionUpsert(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: ConnectionUpsertOptions = {},
): Promise<ConnectionRelayResult> {
  // #5269: a lease the write took, released whatever becomes of it (only while it is still this write's).
  const releases: (() => Promise<unknown>)[] = [];
  try {
    return await upsertConnection(host, actor, body, options, releases);
  } finally {
    for (const release of releases) await release().catch(() => false);
  }
}

async function upsertConnection(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: ConnectionUpsertOptions,
  releases: (() => Promise<unknown>)[],
): Promise<ConnectionRelayResult> {
  const parsed = connectionRelayRequest.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ConnectionRelayError(
      `invalid connection relay request: ${first ? `${first.path.join('.') || '(root)'} — ${first.message}` : 'malformed body'}`,
      400,
    );
  }
  const input = parsed.data;
  // #3855: an empty secret is a malformed request, except for a vertical-defined provider whose
  // declaration makes every field optional — a connector that needs no credential, connected with
  // its fields left empty. That is judged below, against the declaration; any other provider is
  // refused here, before touching the host, as it always was.
  // #2614: a door that reads outside releases asks the provider's release first, since one that
  // declares no credential field is connected with none. Judged below, after the release answers.
  const emptySecret = Object.keys(input.secret).length === 0;
  if (emptySecret && !isVerticalConnectorProvider(input.provider) && !options.outsideRelease) {
    throw new ConnectionRelayError(EMPTY_SECRET_REFUSAL, 400);
  }

  // Can this deployment keep a credential at all? (#603) Knowable at boot, so it is
  // answered before anything else happens — ahead of the probe in particular, which
  // would otherwise hand the plaintext to the provider over a real outbound call only
  // to fail at the write. The store refuses too (`SecretBoxUnconfiguredError`, fail
  // closed); asking first is what makes the refusal a typed 503 naming the missing key
  // instead of a bare 500 an operator can only diagnose from a worker tail.
  if (!host.admin.canStoreSecrets) {
    throw new ConnectionRelayError(
      'connection storage is not configured on this deployment: no SecretBox ' +
        '(SECRET_BOX_KEY unset on the control plane) — nothing was stored, and the ' +
        'credential was not sent to the provider.',
      503,
    );
  }

  // The vertical comes from THIS directory's record, never from the caller.
  const rec = await host.admin.getScopeRecord(actor, input.tenantId, input.scopeId);
  if (!rec?.vertical) {
    throw new ConnectionRelayError('scope has no app bound', 404);
  }
  // #2005: a connection is the TENANT's, keyed on (tenant, vertical, provider), so a preview
  // or a fork shares it with the install. Refused before the probe and the store, on every
  // path in — this relay, the dashboard's door, and a consent round's callback, which lands
  // here and so is judged against the scope's record at write time, however old the round.
  // #3530 step 6: the scope of a named environment given connections of its own may make or
  // rotate its OWN connection, and never the tenant's, which is production's.
  const reach = await connectionReachOfScope(host, actor, rec);
  if (reach === 'none') {
    throw new ConnectionRelayError(PREVIEW_CONNECTIONS_REFUSAL, 403);
  }
  if (reach === 'own' && input.owner !== 'scope') {
    throw new ConnectionRelayError(ENVIRONMENT_OWN_CONNECTIONS_REFUSAL, 403);
  }
  const vertical = rec.vertical;

  // #2732: a scope's own connection is for a provider its running version lands on request, and one
  // whose connector opens a scope's own connection; refused before the probe and the store.
  const owner = input.owner === 'scope' ? input.scopeId : null;
  if (owner) {
    const held = options.scopeOwned;
    if (!held) throw new ConnectionRelayError("this deployment is not configured for a scope's own connections", 503);
    if (!held.proven) throw new ConnectionRelayError(PROVEN_CALLER_REFUSAL, 403);
    // #3530 step 6: an environment given connections of its own may hold one of a provider that lands
    // through its standing grants (Scrive), which an install's scope may not: the grants below are
    // made on the environment's scope alone.
    const environmentOwned = reach === 'own' && held.environmentOwnable?.(input.provider) === true;
    if (!environmentOwned) {
      if (!held.scopeOwnable(input.provider)) {
        throw new ConnectionRelayError(`'${input.provider}' connections are the tenant's: its connector does not open a scope's own`, 409);
      }
      const declared = await onRequestLandingFor(host.admin, actor, held.readLandings, rec, input.provider);
      if ('refused' in declared) throw new ConnectionRelayError(declared.refused, 409);
    }
  }

  // A vertical-defined provider's standing grants are what its vertical's serving version declares,
  // never what the caller sends (a dashboard door reads the latest push, which may not serve yet).
  // Refused before the probe and the store when that version declares no such connector.
  let grants = input.grants;
  // D-98 (#4846): the host of the address the customer typed in, judged before anything is sent or stored.
  let typedHost: string | undefined;
  let split: ReturnType<typeof splitCredentialOf> = null;
  let oauthDeclared = false;
  if (isVerticalConnectorProvider(input.provider)) {
    if (!options.declarationOf) {
      throw new ConnectionRelayError(`'${input.provider}' is a namespaced provider, and this deployment is not configured to run one`, 503);
    }
    const found = await options.declarationOf(input.provider, { tenantId: input.tenantId, vertical });
    if ('refused' in found) throw new ConnectionRelayError(found.refused, 409);
    if (emptySecret && !found.declaration.fields.every((f) => f.optional)) {
      throw new ConnectionRelayError(`${EMPTY_SECRET_REFUSAL}: '${input.provider}' declares a field that is not optional`, 400);
    }
    grants = found.declaration.grants;
    split = splitCredentialOf(found.declaration);
    oauthDeclared = found.declaration.oauth !== undefined;
    // #5269: a person types only the signing secret; the token comes from the consent round alone.
    if (split && !options.oauthRound) {
      const named = split.round.filter((k) => k in input.secret);
      if (named.length > 0) {
        throw new ConnectionRelayError(
          `'${input.provider}' is connected by its consent round, which alone writes ${named.map((k) => `'${k}'`).join(', ')}: ` +
            `type only '${split.typed}' here`,
          400,
        );
      }
    }
    const addressField = typedHostFieldOf(found.declaration);
    if (addressField) {
      if (!options.typedHosts) throw new ConnectionRelayError(TYPED_HOST_DOOR_REFUSAL, 403);
      const address = typedAddressHost(input.secret[addressField.key] ?? '', options.typedHosts.platformDomains);
      if ('refused' in address) throw new TypedAddressRefused(`${addressField.label}: ${address.refused}`);
      typedHost = address.host;
    }
  }

  // D-93 Q4: an environment whose connector calls are answered from recordings sends nothing to the
  // provider, the check of a new credential included, so the credential is stored unchecked and with no
  // part the provider would have added. No call is ever made with it.
  const recorded = owner !== null && reach === 'own' && (await host.admin.recordedConnector(actor, input.tenantId, owner, input.provider)) !== null;
  const probeOf = (candidate: Record<string, string>) =>
    recorded ? undefined : options.probeCandidate?.(input.provider, candidate, { tenantId: input.tenantId, vertical, scopeId: input.scopeId });
  const refuseRefused = (probe: ConnectionProbe | undefined) => {
    if (probe && !probe.ok && probe.refused) {
      throw new ConnectionRelayError(probe.error ?? `${input.provider} refused these credentials`, 422, probe);
    }
  };

  // #3211: a provider keyed on its probe is asked FIRST, about the credential as the caller sent
  // it, because the account the probe names is which connection this upsert rotates — and so the
  // `previous` a preparation is shown. Such a provider's preparation therefore must not change which
  // account the key reaches (Stripe's only records the account it names). The account is the
  // provider's word, never the caller's: one the caller names must agree with it. A probe that cannot
  // say whose account this is stores nothing, unreachable included (#605's "store it unverified"
  // does not apply): without the account there is no telling a rotation from a new connection.
  const keyed = !recorded && options.accountFromProbe?.(input.provider) === true;
  let probe: ConnectionProbe | undefined;
  let accountRef = input.externalAccountRef;
  if (keyed) {
    probe = await probeOf(input.secret);
    refuseRefused(probe);
    if (!probe?.ok) {
      throw new ConnectionRelayError(
        `${input.provider} could not be asked which account this credential belongs to, so nothing was stored; ` +
          `try again in a moment${probe?.error ? ` (${probe.error})` : ''}`,
        503,
        probe,
      );
    }
    if (probe.accountRef === null) {
      throw new ConnectionRelayError(
        `${input.provider} accepted this credential but did not name its account, so it cannot be told from another ` +
          "account's credential; nothing was stored",
        422,
        probe,
      );
    }
    if (input.externalAccountRef !== undefined && input.externalAccountRef !== probe.accountRef) {
      throw new ConnectionRelayError(
        `this credential belongs to ${input.provider} account ${probe.accountRef}, not ${input.externalAccountRef}; nothing was stored`,
        422,
        probe,
      );
    }
    accountRef = probe.accountRef;
  }

  // `listConnections` already excludes revoked rows; expired/errored rows are still the
  // live row for this key — rotation is what revives them. The account leg matches
  // exactly (absent matches absent): a multi-account provider's second account is a new
  // connection, not a rotation of the first. Read before the preparation because a provider that
  // finishes its own credential (#2100) needs the one this upsert would replace. The owner is
  // part of the key (#2732), so a scope rotates only its own and a tenant upsert only the tenant's.
  const held = await host.admin.listConnections(actor, {
    tenantId: input.tenantId,
    vertical,
    provider: input.provider,
    ownerScopeId: owner,
  });
  let live = held.filter((c) => c.externalAccountRef === (accountRef ?? null));
  // D-93 Q4: the provider is not asked whose account a recorded environment's credential is, so one that
  // names none rotates the connection there is. A second, beside it and naming no account, would leave
  // every read that names none with two.
  if (recorded && accountRef === undefined && live.length === 0 && held.length > 0 && options.accountFromProbe?.(input.provider)) {
    if (held.length > 1) {
      throw new ConnectionRelayError(
        `this environment holds ${held.length} live '${input.provider}' connections, and the provider is not asked which one this credential is for: name externalAccountRef to pick one`,
        409,
      );
    }
    live = held;
    accountRef = held[0]!.externalAccountRef ?? undefined;
  }
  // #3211: a connection made before its provider keyed on the probe holds no account, and is left
  // as it is: the upsert rotates it as it always did, and the provider's preparation, shown it as
  // `previous`, is what refuses a key for another account (Stripe's does). No account's connection
  // is made beside it, because with both live a read that names no account would find two. It
  // stops applying once that connection is disconnected; the next paste makes a keyed one.
  // #5269: whether the row this upsert renews was adopted here, holding no account of its own.
  let adoptedUnkeyed = false;
  if (keyed && live.length === 0) {
    const unkeyed = held.filter((c) => c.externalAccountRef === null);
    if (unkeyed.length > 0) {
      live = unkeyed;
      accountRef = undefined;
      adoptedUnkeyed = true;
    }
  }

  if (options.renews !== undefined && (adoptedUnkeyed || live.length !== 1 || live[0]!.id !== options.renews)) {
    throw new ConnectionNotRenewed(input.provider);
  }

  // #2614 (RFC §3): an outside provider's connection runs one approved release, and its fields and
  // standing grants are that release's manifest's, never the caller's. A rotation is held to the release
  // the connection already runs; a new connection to the provider's current one. Refused before any write.
  let outside: { digest: string; approvalId: string } | undefined;
  // Where releases are not read, a connection that runs one is not written: its fields and grants are the release's.
  if (!isVerticalConnectorProvider(input.provider) && !options.outsideRelease && live.some((c) => c.releaseDigest)) {
    throw new ConnectionRelayError(`'${input.provider}' runs an approved release, and this control plane is not reading releases now; try again when it is`, 503);
  }
  if (!isVerticalConnectorProvider(input.provider) && options.outsideRelease) {
    const heldDigest = live.length === 1 ? (live[0]!.releaseDigest ?? undefined) : undefined;
    const release = await options.outsideRelease(input.provider, heldDigest);
    if (release && 'refused' in release) throw new ConnectionRelayError(release.refused, 409);
    if (release) {
      const declared = new Set(release.manifest.credentialFields.map((f) => f.name));
      const undeclared = Object.keys(input.secret).filter((k) => !declared.has(k));
      if (undeclared.length > 0) {
        throw new ConnectionRelayError(
          `release ${release.digest} of '${input.provider}' declares no credential field ${undeclared.map((k) => `'${k}'`).join(', ')}; it asks for ${[...declared].map((k) => `'${k}'`).join(', ') || 'none'}`,
          400,
        );
      }
      // A manifest's fields carry no optional marker, so each is one the release needs: a credential
      // short of one would be stored and pinned, and every call fail in the relay (no candidate probe
      // asks it at connect).
      const missing = [...declared].filter((k) => !(k in input.secret));
      if (missing.length > 0) {
        throw new ConnectionRelayError(
          `release ${release.digest} of '${input.provider}' needs the credential field ${missing.map((k) => `'${k}'`).join(', ')}`,
          400,
        );
      }
      grants = release.manifest.grants;
      outside = { digest: release.digest, approvalId: release.approvalId };
    }
  }
  // The empty secret deferred above: connected only to a release that asks for no field (one that
  // asks for any was refused for the missing field just now), refused for any other provider as before.
  if (emptySecret && !isVerticalConnectorProvider(input.provider) && !outside) {
    throw new ConnectionRelayError(EMPTY_SECRET_REFUSAL, 400);
  }

  let beforeWrite: (() => Promise<void>) | undefined;
  // #5269: the sealed credential of a connection whose connector declares `oauth` has one writer at a time:
  // a consent round, a typed credential and the token refresh (`refreshConnectorOAuth`) each write it under
  // the connection's refresh lease, a compare-and-set on its connector state. So nothing writes between
  // another writer's read and its write: no half kept is dropped, and no token already replaced is written back.
  // #4315 (K1): every app connector's rotation takes it too, typed keys included, so the raise of the
  // credential generation and the write it is for are one writer's, and no other rotation's lands between.
  if ((oauthDeclared || isVerticalConnectorProvider(input.provider)) && live.length === 1) {
    const now = options.now ?? (() => Date.now());
    const of = { tenantId: input.tenantId };
    const row = live[0]!.id;
    const busy = () => new ConnectionRelayError(`the '${input.provider}' connection is being written by another call; try again in a moment`, 503);
    const held = await host.admin.getConnectorState(row, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, of);
    const lease = connectorOAuthRefreshLease.safeParse(held);
    if (lease.success && lease.data.until > now()) throw busy();
    const holder = globalThis.crypto.randomUUID();
    let mine: { until: number; holder: string } = { until: now() + CONNECTOR_OAUTH_REFRESH_LEASE_MS, holder };
    if (!(await host.admin.swapConnectorState(row, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, held, mine, of))) throw busy();
    releases.push(() => host.admin.swapConnectorState(row, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, mine, null, of));
    // Taken again just before the write: a write that outlived its lease (a slow probe) writes nothing.
    beforeWrite = async () => {
      const next = { until: now() + CONNECTOR_OAUTH_REFRESH_LEASE_MS, holder };
      if (!(await host.admin.swapConnectorState(row, CONNECTOR_OAUTH_REFRESH_LEASE_KEY, mine, next, of))) throw busy();
      mine = next;
    };
  }
  // #5269: a connection whose connector declares both `oauth` and `webhook` is written one half at a time.
  // This write sets its own half and keeps the other from the connection it renews, read from that row
  // alone: never from the input (a provider's answer cannot set the signing secret, nor a person the token),
  // and never from another connection. A first write holds only its own half.
  let joined: Record<string, string> = input.secret;
  if (split) {
    // A typed signing secret names the account it is for, so it lands on that account's connection and
    // never on a row no account owns, which a later round for any account could adopt.
    if (!options.oauthRound && accountRef === undefined) {
      throw new ConnectionRelayError(
        `name the account (externalAccountRef) this '${split.typed}' is for: on '${input.provider}' it is kept beside ` +
          "the token of that account's consent round",
        409,
      );
    }
    // Kept only from a connection of the same account: a row adopted with no account of its own may have
    // been another account's, so a round renewing one keeps nothing of it.
    const previous =
      live.length === 1 && !adoptedUnkeyed
        ? (await host.admin.openConnection(input.tenantId, vertical, input.provider, accountRef, owner ?? undefined))?.secret
        : undefined;
    const pick = (from: Readonly<Record<string, unknown>> | undefined, keys: readonly string[]) =>
      Object.fromEntries(keys.flatMap((k) => (typeof from?.[k] === 'string' ? [[k, from[k] as string]] : [])));
    // The round: its token keys, and the signing secret kept. A person: what they typed (the token keys
    // were refused above), and the token keys kept.
    joined = options.oauthRound
      ? { ...pick(previous, [split.typed]), ...pick(input.secret, split.round) }
      : { ...pick(previous, split.round), ...input.secret };
  }

  // #2100: the platform's half of the credential, made here — before the probe, so what is
  // probed is exactly what is stored.
  let secret = joined;
  let expiresAt: string | null | undefined = input.expiresAt;
  const prepare = (recorded ? options.prepareOffline : options.prepareCandidate)?.(input.provider);
  if (prepare) {
    const previous =
      live.length === 1
        ? (await host.admin.openConnection(input.tenantId, vertical, input.provider, accountRef, owner ?? undefined, recorded ? { recorded: true } : undefined))?.secret
        : undefined;
    const prepared = await prepare(joined, previous);
    secret = prepared.secret;
    // Parsed: a provider's date becomes the same branded instant a caller's would be. `null` is
    // the provider clearing an expiry whose credential it dropped (a certificate → a client secret).
    expiresAt =
      input.expiresAt ??
      (prepared.expiresAt === undefined || prepared.expiresAt === null ? prepared.expiresAt : instant.parse(prepared.expiresAt));
  }

  // D-98: the check below sends a request to the address, so each one this connection does not hold yet
  // is counted first, whatever becomes of it. The address it holds may be saved again freely.
  let heldHost: string | null = null;
  if (typedHost !== undefined) {
    if (live.length === 1) {
      const held = verticalConnectorHost.safeParse(await host.admin.getConnectorState(live[0]!.id, VERTICAL_CONNECTOR_HOST_KEY, { tenantId: input.tenantId }));
      heldHost = held.success ? held.data.host : null;
    }
    if (typedHost !== heldHost && !(await options.typedHosts!.attempt(input.tenantId))) {
      throw new ConnectionRelayError('this team has tried too many new addresses in the last hour; nothing was sent or stored, try again later', 429);
    }
  }

  // Ask the provider before touching the store (#605). Deliberately here, ahead of every
  // write below: a refused rotation must leave the live credential exactly as it was. A keyed
  // provider was asked above, before its account was known.
  if (!keyed) {
    probe = await probeOf(secret);
    refuseRefused(probe);
  }

  let id;
  let created;
  let generation: StoredCredentialGeneration | null = null;
  if (live.length === 0) {
    id = connectionId.parse(ulid());
    await host.admin.createConnection(actor, {
      id,
      tenantId: input.tenantId,
      vertical,
      provider: input.provider,
      label: input.label ?? input.provider,
      externalAccountRef: accountRef,
      scopes: input.scopes,
      // Whatever the caller supplies, else what the provider's own preparation knows (#2100: a
      // generated certificate's end). Undefined reads "not reported" (connections.md §3.6).
      expiresAt: expiresAt ?? undefined,
      secret,
      // §3.5.1 — the authorizing tenant principal, proven by the vertical's own
      // `ctx.check` before the secret ever left the operation.
      createdBy: input.createdBy,
      ...(owner ? { ownerScopeId: owner } : {}),
      ...(typedHost !== undefined ? { typedHost } : {}),
    }).catch(async (err: unknown) => {
      // A first write has no connection to lease. The directory keeps one live connection per account and
      // owner, so of two first writes for one account the second is refused there, and the first one's
      // credential stands whole. Answered as busy, like a held lease: tried again, it renews that connection
      // under its lease and keeps the half the first one wrote. Accounts of their own never meet here.
      // A lookup that fails itself tells nothing, and the create's own failure is the one answered.
      const now = await host.admin
        .listConnections(actor, { tenantId: input.tenantId, vertical, provider: input.provider, ownerScopeId: owner })
        .catch(() => {
          throw err;
        });
      if (now.some((c) => c.externalAccountRef === (accountRef ?? null))) {
        throw new ConnectionRelayError(`the '${input.provider}' connection was connected by another call at the same moment; try again`, 503);
      }
      throw err;
    });
    created = true;
  } else if (live.length === 1) {
    id = live[0]!.id;
    await beforeWrite?.();
    // #4315 (B3): before the new credential, so a choice of upload mode made for the one it replaces reads
    // `read` from here on, even if the write below never lands. A token refresh writes elsewhere and never here.
    if (isVerticalConnectorProvider(input.provider)) {
      generation = await raiseCredentialGeneration(host, id, { tenantId: input.tenantId }).catch((e: unknown) => {
        // A refusal the relay's callers answer as one (the key form shows its page); nothing was written.
        if (isGenerationUnreadable(e)) throw new ConnectionRelayError(GENERATION_UNREADABLE, 409);
        throw e;
      });
      // K1: taken again after the raise, so a lease that lapsed while it ran, and another writer took, refuses
      // this write instead of letting it land after theirs.
      await beforeWrite?.();
    }
    await host.admin.updateConnectionSecret(actor, id, secret, expiresAt, {
      rotatedBy: input.createdBy,
      tenantId: input.tenantId,
      ...(typedHost !== undefined ? { typedHost: { from: heldHost, to: typedHost } } : {}),
    });
    // K1: and checked after the write. A raise that still came between (a write slower than the lease) leaves
    // every choice reading `read`, and this rotation reports no generation to choose with.
    if (generation) generation = await confirmCredentialGeneration(host, id, generation, { tenantId: input.tenantId });
    created = false;
  } else {
    // Several live connections under one key can only mean distinct external accounts
    // created before this caller started naming them — refusing beats rotating one
    // arbitrarily (the same law as `openConnection`'s multi-account throw).
    throw new ConnectionRelayError(
      `tenant holds ${live.length} live '${input.provider}' connections for app '${vertical}' — name externalAccountRef to pick one`,
      409,
    );
  }

  // After the credential, never before it: until both name one host the connection's calls are opened for
  // none (`callThrough`), so a write that fails here leaves an address nothing reaches.
  if (typedHost !== undefined && typedHost !== heldHost) {
    await host.admin.putConnectorState(id, VERTICAL_CONNECTOR_HOST_KEY, verticalConnectorHost.parse({ host: typedHost, typedAt: new Date().toISOString() }), {
      tenantId: input.tenantId,
    });
  }

  const given = options.renews === undefined ? grants : [];
  for (const permission of given) {
    await host.admin.grantToConnection(actor, {
      connectionId: id,
      permission,
      node: { tenantId: input.tenantId, scopeId: input.scopeId },
      grantedBy: actor,
    });
  }

  // #2614: a new outside connection runs the release it was held to above (RFC Q2), chosen once and
  // moved only explicitly. A rotation keeps the one it runs. One that runs none yet takes it now.
  if (outside && (created || live[0]?.releaseDigest == null)) {
    if (!host.admin.selectOutsideConnectorRelease) {
      throw new ConnectionRelayError('this deployment cannot keep a connection on a chosen release', 503);
    }
    // A connection made before its release was attached holds the keys it was given then. Pinned, it holds its release's:
    // the rest are taken back first, so a failure leaves it unpinned and the next try does it all again.
    if (!created) await takeBackUnnamedGrants(host.admin, actor, input.tenantId, id, grants);
    const moved = await host.admin.selectOutsideConnectorRelease(actor, { connectionId: id, from: null, to: outside.digest, approvalId: outside.approvalId });
    if (!moved) throw new ConnectionRelayError(`connection ${id} took another release meanwhile; read it again`, 409);
  }

  // The pre-flight was a real, successful call with this exact credential — moments before
  // the row existed. Recording it as health is what stops a just-verified connection from
  // reading "connected, not used yet", which is the same "a row exists" claim the probe was
  // added to replace. A refusal never reaches here (it threw above), and an unreachable
  // provider records nothing: unverified must not look like failed.
  if (probe?.ok) await host.admin.recordConnectionUse(id, { ok: true }, { tenantId: input.tenantId });

  try {
    options.onUpserted?.({ tenantId: input.tenantId, vertical, provider: input.provider, ownerScopeId: owner });
  } catch {
    // The credential is stored; a drain that could not be asked for is the sweep's.
  }

  // C2: fresh only when every field stored is one this call sent, as it sent it.
  const fresh = Object.entries(secret).every(([key, value]) => input.secret[key] === value);
  try {
    options.onCredential?.({ generation, fresh });
  } catch {
    // Only the caller's own bookkeeping.
  }

  // Read after the store, so it can fail nothing: without it the caller asks again.
  const webhookAddress = input.webhookAddress ? await options.webhookAddress?.(id).catch(() => undefined) : undefined;

  return { connectionId: id, created, granted: given, ...(probe ? { probe } : {}), ...(webhookAddress !== undefined ? { webhookAddress } : {}) };
}
