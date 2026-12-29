import { onRequestLandingFor, type ConnectionLandingOptionsInput, type ScopeHost } from '@substrat-run/kernel';
import { connectStateKeyProblem, signConnectState, type ConnectStateKeys } from './connect-state.js';
import {
  codeForRefusalStatus,
  connectUrlRelayRequest,
  instant,
  isVerticalConnectorProvider,
  type ConnectUrlRelayResult,
  type ErrorCode,
  type PlatformActorId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { connectionReachOfScope, ENVIRONMENT_OWN_CONNECTIONS_REFUSAL, PREVIEW_CONNECTIONS_REFUSAL, PROVEN_CALLER_REFUSAL } from './connection-relay.js';

/**
 * The connect-url relay (connections.md §3.5.3) — the OAuth half of §3.5.2's credential
 * relay. This module is `/internal/connections/connect-url`'s logic, kept out of the
 * worker so it can be exercised against a real adapter.
 *
 * A bookkeeping bureau's staff work inside the VERTICAL. They have no dashboard account,
 * they connect a new client company most weeks, and each one is its own Fortnox consent
 * round. The credential relay cannot serve them — there is no credential to paste until
 * the round has already happened — and the dashboard's connect link cannot either,
 * because minting one requires the dashboard session they do not have. So the round has
 * to be startable from where the work is, while everything that touches a credential
 * stays where it already is.
 *
 * What this returns is a URL. Not a token the vertical could spend, not a client id, not
 * a capability: the consent starts and ends on the platform's own origin — the one
 * `redirect_uri` registered with the provider — and the vertical's part is over the
 * moment it redirects its user. The authority behind the round is the `ctx.check` the
 * vertical's operation ran before calling, carried as `principal` in the signed state and
 * stamped on the connection as `createdBy` (§3.5.1).
 */
export class ConnectUrlRelayError extends Error {
  /**
   * The taxonomy code its status carries (#113), read by `errorCodeOf` and rendered by
   * `toProblem` with the status unchanged. Every status this class takes has one. See
   * `codeForRefusalStatus`.
   */
  readonly code: ErrorCode | undefined;
  constructor(
    message: string,
    /** `503` when the DEPLOYMENT cannot run a round at all, the same distinction #603 drew. */
    readonly status: 400 | 403 | 404 | 409 | 503,
  ) {
    super(message);
    this.name = 'ConnectUrlRelayError';
    this.code = codeForRefusalStatus(this.status);
  }
}

/** D-93 Q4: the refusal of a consent round for an environment whose connector calls are answered from recordings. */
const RECORDED_CONSENT_REFUSAL =
  'this environment answers its connector calls from recordings and sends nothing to a provider, so it starts no consent round: ' +
  'give the credential directly (any value serves, since nothing is sent with it), or connect first and choose recorded-connections after';

/** Where a provider's platform-hosted consent round begins. */
export interface ConnectFlowSpec {
  /**
   * Absolute path on {@link ConnectUrlRelayOptions.connectOrigin} that starts the round
   * — e.g. `/api/integrations/fortnox/connect`. It takes the signed state as `?token=`
   * and redirects to the provider.
   */
  readonly startPath: string;
}

export interface ConnectUrlRelayOptions {
  /**
   * The origin hosting the consent round and the provider's registered `redirect_uri`
   * (`https://app.substrat.net`). A deployment fact, not a caller's choice: the whole
   * point is that every vertical's round lands on the ONE callback the provider knows.
   */
  connectOrigin?: string;
  /** The providers this deployment can run a round for. A provider absent here is a 404. */
  flows: Readonly<Record<string, ConnectFlowSpec | undefined>>;
  /** This deployment's connect-state key — the state's signing key (via HKDF). Unusable: 503, nothing signed. */
  connectState?: ConnectStateKeys;
  /**
   * #3410: what a round asked for as the scope's own (`owner: 'scope'`) is held to, the upsert
   * relay's own three (#2732); a host without them refuses one. `proven` is whether the call's
   * caller was established as the scope it names. `scopeOwnable` says a provider's connector opens
   * a scope's own connection. `readLandings` reads a version's declared landings.
   */
  /**
   * #4806: the round of an app-defined provider whose app's serving version declares `oauth`: the
   * platform's own start on the control plane's origin (`startUrl`, absolute), shared by every such
   * provider. Absent (the switch off), such a provider has no round, as before.
   */
  appOAuth?: {
    startUrl: string;
    declares(provider: string, context: { tenantId: TenantId; vertical: string }): Promise<boolean>;
  };
  scopeOwned?: {
    proven: boolean;
    scopeOwnable: (provider: string) => boolean;
    readLandings: ConnectionLandingOptionsInput['read'];
  };
}

/** 15 minutes. The clamp is in the schema; this is the default when none is asked for. */
const DEFAULT_TTL_SECONDS = 900;

/**
 * Is `returnUrl` somewhere this scope actually answers?
 *
 * The check exists because the return lands on the PLATFORM's origin first: an
 * unvalidated `returnUrl` would make `app.substrat.net` — the origin holding the
 * dashboard's session cookie — redirect anywhere a caller named. The hostname map is the
 * right authority for it (K-26): it is what the router resolves against, so "a hostname
 * bound to this scope" and "a hostname this scope can be reached on" are the same
 * sentence.
 *
 * `https` only, and no credentials in the URL. A `pending` binding counts: a domain
 * mid-issuance is still this tenant's, and refusing would make the connect flow depend on
 * certificate timing rather than on ownership.
 */
export async function assertReturnUrlBelongsToScope(
  host: ScopeHost,
  actor: PlatformActorId,
  input: { tenantId: TenantId; scopeId: ScopeId; returnUrl: string },
): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(input.returnUrl);
  } catch {
    throw new ConnectUrlRelayError('returnUrl is not a URL', 400);
  }
  if (parsed.protocol !== 'https:') {
    throw new ConnectUrlRelayError('returnUrl must be https', 400);
  }
  if (parsed.username || parsed.password) {
    throw new ConnectUrlRelayError('returnUrl must not carry credentials', 400);
  }
  const bindings = await host.admin.listHostnames(actor, {
    tenantId: input.tenantId,
    scopeId: input.scopeId,
  });
  const bound = bindings.some((b) => b.hostname.toLowerCase() === parsed.hostname.toLowerCase());
  if (!bound) {
    throw new ConnectUrlRelayError(
      `returnUrl host '${parsed.hostname}' is not a hostname bound to this scope` +
        ' — the consent can only return to a surface this scope answers on',
      400,
    );
  }
}

export async function relayConnectUrl(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: ConnectUrlRelayOptions,
): Promise<ConnectUrlRelayResult> {
  const parsed = connectUrlRelayRequest.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ConnectUrlRelayError(
      `invalid connect-url request: ${first ? `${first.path.join('.') || '(root)'} — ${first.message}` : 'malformed body'}`,
      400,
    );
  }
  const input = parsed.data;
  return mintConnectRound(host, actor, {
    tenantId: input.tenantId,
    scopeId: input.scopeId,
    provider: input.provider,
    principal: input.createdBy,
    ...(input.returnUrl ? { returnUrl: input.returnUrl } : {}),
    ...(input.subjectRef ? { subjectRef: input.subjectRef } : {}),
    owner: input.owner,
    expiresAtMs: Date.now() + (input.ttlSeconds ?? DEFAULT_TTL_SECONDS) * 1000,
  }, options);
}

/** What a round is minted for, however it was asked for: the relay's body, or a written request (#3374). */
export interface ConnectRoundInput {
  tenantId: TenantId;
  scopeId: ScopeId;
  provider: string;
  /** The principal whose in-scope check authorized the round; stamped on the connection as `createdBy`. */
  principal: string;
  returnUrl?: string;
  /** Instead of `returnUrl`: a path on the connect origin itself (the dashboard), for a round started there. */
  returnPath?: string;
  subjectRef?: string;
  owner?: 'tenant' | 'scope';
  /** The one connection the round may renew (`ConnectStateClaim.renews`). Only an app-defined provider's round holds to it. */
  renews?: string;
  /** Epoch ms after which the state verifies no more. */
  expiresAtMs: number;
}

/**
 * Every check a round is held to before its state is signed, and the signing: the one place both
 * doors run, so the relay (kept until K-58 step 7) and the platform's redeem page (#3374) cannot
 * judge a round apart. Throws {@link ConnectUrlRelayError}; signs nothing on any refusal.
 */
export async function mintConnectRound(
  host: ScopeHost,
  actor: PlatformActorId,
  input: ConnectRoundInput,
  options: ConnectUrlRelayOptions,
): Promise<ConnectUrlRelayResult> {
  // Answered before anything else, and before the directory is read: both are knowable at
  // boot, so a deployment that cannot run a round says so as a typed 503 naming what is
  // missing, rather than minting a URL that dead-ends on a consent screen (#603).
  if (!options.connectOrigin) {
    throw new ConnectUrlRelayError(
      'provider consent rounds are not configured on this deployment: no connect origin ' +
        '(PLATFORM_CONNECT_URL unset on the control plane)',
      503,
    );
  }
  const keyProblem = connectStateKeyProblem(options.connectState);
  if (keyProblem) {
    throw new ConnectUrlRelayError(
      `provider consent rounds are not configured on this deployment: ${keyProblem}, so no state can be signed`,
      503,
    );
  }
  const flow: ConnectFlowSpec | undefined =
    options.flows[input.provider] ?? (options.appOAuth && isVerticalConnectorProvider(input.provider) ? { startPath: options.appOAuth.startUrl } : undefined);
  if (!flow) {
    throw new ConnectUrlRelayError(
      `provider '${input.provider}' has no platform-hosted consent round — its credential is ` +
        'pasted through /internal/connections/upsert instead',
      404,
    );
  }

  // Only the platform's own callback reads the claim; another provider's would store without it.
  if (input.renews !== undefined && options.flows[input.provider]) {
    throw new ConnectUrlRelayError(`'${input.provider}' is connected again from its own connect link`, 409);
  }

  // The vertical comes from THIS directory's record, never from the caller — the same law
  // the credential relay states, and the callback applies it a second time to the scope in
  // the signed state, so neither hop trusts the other's word for it.
  const rec = await host.admin.getScopeRecord(actor, input.tenantId, input.scopeId);
  if (!rec?.vertical) {
    throw new ConnectUrlRelayError('scope has no app bound', 404);
  }
  // #4806: an app-defined provider has a round only while the app's serving version declares one.
  if (!options.flows[input.provider] && !(await options.appOAuth!.declares(input.provider, { tenantId: input.tenantId, vertical: rec.vertical }))) {
    throw new ConnectUrlRelayError(`'${input.provider}' declares no OAuth consent round in the app's serving version — its credential is typed into the platform's form instead`, 404);
  }
  // #2005: no URL is minted for a preview or a fork — the round would end in a write to the
  // tenant's connection, which the store refuses for such a scope anyway (connection-relay.ts).
  // #3530 step 6: the scope of a named environment given connections of its own may start a round
  // that ends in its OWN connection, and never one for the tenant's.
  const reach = await connectionReachOfScope(host, actor, rec);
  if (reach === 'none') {
    throw new ConnectUrlRelayError(PREVIEW_CONNECTIONS_REFUSAL, 403);
  }
  if (reach === 'own' && input.owner !== 'scope') {
    throw new ConnectUrlRelayError(ENVIRONMENT_OWN_CONNECTIONS_REFUSAL, 403);
  }

  // D-93 Q4: a consent round is the provider's own page and a code exchange with it, which an
  // environment whose connector calls are answered from recordings makes none of.
  if (reach === 'own' && (await host.admin.recordedConnector(actor, input.tenantId, input.scopeId, input.provider)) !== null) {
    throw new ConnectUrlRelayError(RECORDED_CONSENT_REFUSAL, 409);
  }

  // #3410: a round that ends in the scope's OWN connection is refused here on the upsert relay's
  // grounds, before anything is signed, so the callback never runs a consent it would refuse to
  // store. The callback's store judges all three again, against the record at that moment.
  if (input.owner === 'scope') {
    const held = options.scopeOwned;
    if (!held) throw new ConnectUrlRelayError("this deployment is not configured for a scope's own connections", 503);
    if (!held.proven) throw new ConnectUrlRelayError(PROVEN_CALLER_REFUSAL, 403);
    if (!held.scopeOwnable(input.provider)) {
      throw new ConnectUrlRelayError(`'${input.provider}' connections are the tenant's: its connector does not open a scope's own`, 409);
    }
    const declared = await onRequestLandingFor(host.admin, actor, held.readLandings, rec, input.provider);
    if ('refused' in declared) throw new ConnectUrlRelayError(declared.refused, 409);
  }

  if (input.returnUrl) {
    await assertReturnUrlBelongsToScope(host, actor, {
      tenantId: input.tenantId,
      scopeId: input.scopeId,
      returnUrl: input.returnUrl,
    });
  }

  let returnUrl = input.returnUrl;
  if (input.returnPath !== undefined) {
    // Built here from the platform's own origin, so there is no caller's host to vouch for.
    const origin = new URL(options.connectOrigin).origin;
    const back = URL.canParse(input.returnPath, origin) ? new URL(input.returnPath, origin) : null;
    if (back?.origin !== origin) throw new ConnectUrlRelayError('returnPath is not a path on the dashboard', 400);
    returnUrl = back.href;
  }

  const expiresAtMs = input.expiresAtMs;
  const token = await signConnectState(options.connectState!, {
    tenantId: input.tenantId,
    scopeId: input.scopeId,
    vertical: rec.vertical,
    provider: input.provider,
    principal: input.principal,
    ...(returnUrl ? { returnUrl } : {}),
    ...(input.subjectRef ? { subjectRef: input.subjectRef } : {}),
    ...(input.owner === 'scope' ? { owner: 'scope' as const } : {}),
    ...(input.renews !== undefined ? { renews: input.renews } : {}),
    exp: expiresAtMs,
  });

  const url = new URL(flow.startPath, options.connectOrigin.replace(/\/+$/, '') + '/');
  url.searchParams.set('token', token);
  return {
    url: url.toString(),
    expiresAt: instant.parse(new Date(expiresAtMs).toISOString()),
    vertical: rec.vertical,
  };
}
