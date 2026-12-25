import { recordAuthCheck, type AuthCheck } from '@substrat-run/contracts/auth-diagnostics';
import type { DelegationChannel } from '@substrat-run/contracts';
import { refusedAt, verificationReason } from './auth-diagnostics.js';
import { jwtVerify, createRemoteJWKSet, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { discoverIssuer, isAllowedEndpoint, issuerRefusal } from '@substrat-run/oidc-rp/discovery';
import { recordPresentedMcpBearer, recordPresentedPersonToken, type AuthProvider, type AuthSubject, type ResolveOptions } from './provider.js';
import { mcpDiscovery } from './mcp-discovery.js';

/**
 * Standard OIDC as an `AuthProvider` — token-based, so it covers Supabase (now an OIDC
 * issuer), Auth0, Keycloak, Zitadel, … all the same way. Login happens at the
 * issuer (the SPA redirects / uses the issuer's client and gets a token); the app just
 * VERIFIES the presented JWT against the issuer's JWKS and reads the subject. There are no
 * server-side auth endpoints to run, so `handle` is informational.
 *
 * workerd-safe: `jose`, Web Crypto, the shared discovery path, and
 * `@substrat-run/oidc-rp/discovery` (no login flow and no `hono`).
 */
export interface OidcConfig {
  /**
   * The issuer URL (`iss`). Must be `https` (loopback `http` for a dev issuer); its
   * `/.well-known/openid-configuration` gives the JWKS, and must name this issuer.
   */
  issuer: string;
  /** Expected audience (`aud`), if the issuer sets one for this app. */
  audience?: string;
  /**
   * Set ONLY when the issuer is shared with other clients (a team auth-server, #1683): the
   * relying-party client this app is there. A bearer must then be this app's own token,
   * not merely one the issuer signed — see `isOwnToken`. Absent, any `aud` passes, as it
   * always has, because an issuer the operator configured by hand is theirs and its knob
   * is `audience`. Ignored when `audience` is set: an explicit audience keeps winning.
   */
  clientId?: string;
  /**
   * With `clientId`: this app's MCP resource identifier on an origin — `mcpResourceOf` from
   * `@substrat-run/contracts`, handed in rather than imported so this subpath keeps its
   * small dependency set (jose + oidc-rp's discovery). An access token whose `aud` names it is
   * this app's own too.
   */
  resourceOf?: (origin: string) => string;
  /**
   * With `clientId`: this app's API resource identifier on an origin (#4395) — `apiResourceOf`
   * from `@substrat-run/contracts`, handed in for the same reason as `resourceOf`. An access token
   * whose `aud` names it was minted for this app's API, to an outside app the tenant listed at the
   * issuer, and is this app's own on every route; one naming ANOTHER app's API resource is refused
   * here, whoever it was issued to. Absent, the API is no resource of its own here, as before.
   */
  apiResourceOf?: (origin: string) => string;
  /**
   * Accept DELEGATED tokens (#1824, RFC 8693 `act`) from these actors only, on the channels it
   * names. Absent, every token carrying `act` is refused, whatever else it says: a host that
   * has not opted in must never take another app's call for the user's own. The `mcp` channel
   * needs `resourceOf` (a shared issuer) and admits a delegated token only through the MCP
   * endpoint's channel (`ResolveOptions.delegated`) — see `delegationOf`. The `peer` channel
   * needs `clientId` and admits one only through `resolveOnBehalf` — see `peerDelegationOf`.
   */
  delegation?: DelegationOption;
  /**
   * K-67 (#4144): this app's own client at the issuer, for `presentedPersonToken` alone. A bearer
   * issued to it, by the router's rule, is recorded against the subject it resolves to, so the door
   * can make a store call as that person. It changes nothing about what is admitted: that is still
   * `audience` and `clientId`. Absent, nothing is recorded.
   */
  ownClient?: string;
  /** Override the JWKS URI (skip discovery) — e.g. a self-hosted issuer. */
  jwksUri?: string;
  /** Inject the key resolver directly — tests / a static JWKS. Defaults to the issuer's remote JWKS. */
  keys?: JWTVerifyGetKey;
}

/** Which apps this one lets act for its users (#1824). */
export interface DelegationOption {
  /**
   * The actors' client ids at the issuer — the `sub` of a delegated token's `act`, and its
   * authorized party. An empty list admits nobody.
   */
  actors: readonly string[];
  /**
   * The longest lifetime (`exp − iat`, in seconds) a delegated token may have. It can only
   * be LOWERED: anything above `DELEGATED_TOKEN_MAX_LIFETIME_SECONDS` counts as that, and a
   * value that is not a positive number admits no token at all.
   */
  maxLifetimeSeconds?: number;
  /**
   * Which exchanges a delegated token may come from (`delegations.ts` in contracts). Absent is
   * `['mcp']`, the one channel there was before #3161, so an option written before it keeps
   * its meaning; `peer` is admitted only when named. An empty list admits nothing.
   */
  channels?: readonly DelegationChannel[];
}

/**
 * The channels an option admits — contracts' `channelsOf`, restated rather than imported so this
 * subpath keeps its small dependency set: absent is `mcp` alone, never `peer`.
 */
const channelsOfOption = (delegation: DelegationOption): readonly DelegationChannel[] => delegation.channels ?? ['mcp'];

/**
 * The longest a delegated token may live, in seconds: the lifetime the team auth-server's
 * exchange mints (`EXCHANGED_TOKEN_TTL_SECONDS` in `demos/auth-server/src/token-exchange.ts`
 * — keep the two equal). A delegated token is re-minted, never refreshed, so a longer one is
 * not one this platform issued.
 */
export const DELEGATED_TOKEN_MAX_LIFETIME_SECONDS = 300;

/** How far ahead of this clock a delegated token's `iat` may be, in seconds. */
export const DELEGATED_TOKEN_CLOCK_SKEW_SECONDS = 30;

function bearerFrom(headers: Headers): string | null {
  const auth = headers.get('authorization');
  if (auth?.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim() || null;
  return null;
}

/**
 * The MCP resource identifiers this request's own origin answers to — the `aud` an access
 * token minted for this app's MCP endpoint carries (#1619). Built with the caller's
 * `resourceOf` — `mcpResourceOf`, the one spelling the endpoint, the dashboard and the
 * issuer all share.
 *
 * The request URL is the answer when the caller hands it over. Every caller written
 * before #1683 passes headers alone, so the `Host` header stands in, under both schemes
 * because it carries none. That is sound only because this list can do nothing but admit
 * a token that would otherwise be REFUSED — today's behaviour admitted every token, so no
 * value of `Host` makes this check weaker than what it replaces. And the router
 * dispatches by hostname, so a request naming another vertical's host does not reach
 * this one. The strings are only ever compared for equality with a signed `aud`, so a
 * `Host` that is not a bare authority builds one that matches nothing.
 */
function ownResources(headers: Headers, url: string | undefined, resourceOf: (origin: string) => string): string[] {
  if (url) {
    try {
      return [resourceOf(new URL(url).origin)];
    } catch {
      return [];
    }
  }
  const host = headers.get('host')?.toLowerCase();
  if (!host) return [];
  return [resourceOf(`https://${host}`), resourceOf(`http://${host}`)];
}

/**
 * Whether a verified token was minted FOR this app, rather than only BY its issuer
 * (#1683). Every client of a team auth-server shares one issuer and one JWKS, so signature
 * and `iss` say nothing about which app a token is for: without this, any client's
 * `id_token` — including one an anonymous dynamic registration obtained — and another
 * vertical's MCP access token resolved to the user they name on every route.
 *
 * Admitted, in order:
 *
 *  1. **`aud` names this app's own MCP resource, or its own API resource (#4395).** An access
 *     token for this app's endpoint, or for its API, minted to an outside app the tenant listed
 *     at the issuer. Its `azp` is that client's id, never ours, so this has to come first.
 *  2. **An authorized party that is us** — unless `aud` names ANOTHER app's MCP or API resource.
 *     When `azp` or `client_id` is present, every one present must equal our client id —
 *     and then the token was issued to our client, whatever its `aud`. When one is present
 *     and is someone else, that is the answer: refused, even with our id in `aud` (OIDC
 *     Core §3.1.3.7, item 5). The exception (#1824): a token for another app's MCP endpoint
 *     is that endpoint's, even when our client is the one it was issued to — as the MCP
 *     client, or as the actor of a delegation — so it is refused here, where it would
 *     otherwise stand for the user at our own API with no limit on what it may do.
 *  3. **No authorized party, and `aud` is exactly our client id.** Our own `id_token`:
 *     Better Auth, like most issuers, puts no `azp` on one. A multi-valued `aud` with no
 *     `azp` is refused — OIDC Core asks for `azp` exactly then, and without it nothing
 *     says which of the audiences the token was handed to.
 *
 * Everything else is refused, a token with neither `aud` nor an authorized party included.
 * A token carrying `act` never reaches this: it is a delegation, judged by `delegationOf`.
 */
function isOwnToken(
  payload: JWTPayload,
  clientId: string,
  resources: readonly string[],
  resourceSpellings: ReadonlyArray<(origin: string) => string>,
): boolean {
  const aud = typeof payload.aud === 'string' ? [payload.aud] : Array.isArray(payload.aud) ? payload.aud : [];
  if (resources.some((r) => aud.includes(r))) return true;
  if (resourceSpellings.some((spelling) => aud.some((a) => isMcpResource(a, spelling)))) return false;
  const parties = [payload['azp'], payload['client_id']].filter((v): v is string => typeof v === 'string');
  if (parties.length > 0) return parties.every((p) => p === clientId);
  return aud.length === 1 && aud[0] === clientId;
}

/**
 * Whether `value` is a resource identifier of SOME origin in `resourceOf`'s spelling — the MCP
 * endpoint's or the API's (#4395), which is every `aud` the issuer mints for a resource the
 * platform registered. A client id or a userinfo URL is not one.
 *
 * Compared loosely, because this only ever REFUSES (rule 2's exception): the origin as `URL`
 * normalises it (host case, default port), the path percent-decoded, lower-cased, with
 * repeated and trailing slashes dropped. A resource an operator registered by hand at
 * another path is not recognised, since nothing here knows its spelling.
 */
function isMcpResource(value: string, resourceOf: (origin: string) => string): boolean {
  try {
    const url = new URL(value);
    return comparablePath(url.pathname) === comparablePath(new URL(resourceOf(url.origin)).pathname);
  } catch {
    return false;
  }
}

/** A URL path as `isMcpResource` compares it. */
function comparablePath(pathname: string): string {
  let path = pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // A malformed escape is compared as written.
  }
  return path.toLowerCase().replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/';
}

/**
 * The delegation a token carrying `act` stands for at this app's MCP endpoint, or null when it
 * is not one this app takes (#1824). The shape is what the team auth-server's second exchange
 * mints (`demos/auth-server/src/token-exchange.ts`): the user as `sub`, the actor's client as
 * `act.sub` and as the authorized party, one MCP resource as `aud`, and the delegated
 * permission keys as `scope`.
 *
 * Every condition is required, and each refuses on its own:
 *
 *  - **The host opted in** (`cfg.delegation`) **for the `mcp` channel, and names this actor.**
 *    Without the option nothing with `act` is admitted, so a host that has not upgraded is never
 *    exposed. An option naming only `peer` admits nothing here.
 *  - **One actor, of this issuer, issued the token** — see `actorOf`.
 *  - **Through the MCP endpoint's own channel.** The caller passed `options.delegated` — the
 *    resource `mcpChannelOf(c)` reports, which only the MCP mount's own handler can see —
 *    `aud` is exactly one value equal to it, and that resource is on the request's own
 *    origin. Unlike a user's MCP token (`isOwnToken` rule 1, which any route admits), a
 *    delegated token stands for the user only where a ceiling is applied to it, so a caller
 *    that passes no channel — every REST route, a stray handler, an older vertical-host that
 *    has none — never admits one. The resource is the channel's, not a spelling assumed
 *    here, so an endpoint mounted at another base path is judged by its own. A `peer` token's
 *    `aud` is a client id, never a resource, so it is never admitted here either.
 *  - **A scope, and a short life** — see `boundedScopeOf`.
 */
function delegationOf(
  payload: JWTPayload,
  delegation: DelegationOption,
  channel: ResolveOptions['delegated'],
  url: string | undefined,
  nowSeconds: number,
): NonNullable<AuthSubject['delegation']> | null {
  if (!channelsOfOption(delegation).includes('mcp')) return null;
  const actor = actorOf(payload, delegation);
  if (actor === null) return null;

  const aud = singleAudience(payload);
  const resource = channel?.resource;
  if (!aud || typeof resource !== 'string' || aud !== resource || !url) return null;
  try {
    if (new URL(resource).origin !== new URL(url).origin) return null;
  } catch {
    return null;
  }

  const keys = boundedScopeOf(payload, delegation, nowSeconds, 'own-keys-admitted');
  if (keys === null) return null;
  const client = carriedClientOf(payload);
  if (client === false) return null;
  return {
    actor,
    ...keys,
    ...(client === undefined ? {} : { client }),
  };
}

/**
 * The MCP client the person was using at the actor, as the issuer carried it on a token from the
 * person exchange (#3360): `substrat_delegation.client`. Undefined when the token carries none (an
 * exchange of the host's own step, B), `false` when it carries one that is not a non-empty string,
 * which no exchange here mints. Signed by the issuer, so it identifies; it never admits.
 */
function carriedClientOf(payload: JWTPayload): string | undefined | false {
  const claim = payload['substrat_delegation'];
  if (claim === null || typeof claim !== 'object' || Array.isArray(claim)) return undefined;
  const client = (claim as Record<string, unknown>)['client'];
  if (client === undefined) return undefined;
  return typeof client === 'string' && client.length > 0 ? client : false;
}

/**
 * The delegation a PEER call's token stands for (#3161), or why it is refused. The shape is what
 * the issuer's one-step exchange on the `peer` channel mints: the person as `sub`, the calling
 * app's client as `act.sub` and as the authorized party, THIS app's client id as `aud`, and the
 * delegated permission keys as `scope`.
 *
 *  - **The host opted in for the `peer` channel and names this actor** (`actorOf` for the rest of
 *    the actor rules). A token carrying no `act` — an ordinary sign-in token — is refused here.
 *  - **Minted for this app.** `aud` is exactly one value, and it is `clientId`. Signature and
 *    `iss` say only that the team's issuer signed it; every app on that issuer shares both, so
 *    without this a token the same actor obtained for ANOTHER app would be replayed here.
 *  - **A scope, and a short life** — see `boundedScopeOf`, the same bound as the MCP channel.
 */
function peerDelegationOf(
  payload: JWTPayload,
  delegation: DelegationOption,
  clientId: string,
  nowSeconds: number,
): { actor: string; scope: string[] } | AuthCheck['reason'] {
  if (!channelsOfOption(delegation).includes('peer')) return 'delegation-refused';
  const actor = actorOf(payload, delegation);
  if (actor === null) return 'delegation-refused';
  if (singleAudience(payload) !== clientId) return 'token-not-for-app';
  // A key list only: the person's own keys reach an MCP endpoint, never the peer door (#3360).
  const keys = boundedScopeOf(payload, delegation, nowSeconds, 'list-only');
  return keys === null ? 'delegation-refused' : { actor, scope: keys.scope };
}

/**
 * The one actor a delegated token names, when the host lists it and the token was issued to it —
 * the rules both channels share:
 *
 *  - **One actor, of this issuer.** `act` is an object whose `iss` is the token's own and whose
 *    `sub` is a string the option lists, with no nested `act`: a chain of actors is not something
 *    any exchange here mints, and nothing reads past the first.
 *  - **Issued to that actor.** Every present `azp` / `client_id` equals `act.sub`, and at least
 *    one is present.
 */
function actorOf(payload: JWTPayload, delegation: DelegationOption): string | null {
  const act = payload['act'];
  if (act === null || typeof act !== 'object' || Array.isArray(act)) return null;
  const { iss, sub: actor, act: prior } = act as Record<string, unknown>;
  if (prior !== undefined || iss !== payload.iss) return null;
  if (typeof actor !== 'string' || !delegation.actors.includes(actor)) return null;

  const parties = [payload['azp'], payload['client_id']].filter((p) => p !== undefined);
  if (parties.length === 0 || !parties.every((p) => p === actor)) return null;
  return actor;
}

/**
 * K-67 (#4144): whether a verified bearer is one the router takes as the person for a store call
 * (`verifiedPersonActor` in apps/router): it has an `exp`, it is no delegation (no `act`, no exchange
 * assertion), and it was issued to `clientId`: every authorized party (`azp`, `client_id`) is the
 * client, or, naming none, its one audience is. Kept to the router's rule, so the door never presents
 * a token the router refuses only because the two read it differently.
 */
function isPersonTokenFor(payload: JWTPayload, clientId: string): boolean {
  if (typeof payload.exp !== 'number' || payload['act'] !== undefined || payload['substrat_delegation'] !== undefined) return false;
  const parties = [payload['azp'], payload['client_id']].filter((v): v is string => typeof v === 'string');
  if (parties.length > 0) return parties.every((p) => p === clientId);
  const aud = typeof payload.aud === 'string' ? [payload.aud] : Array.isArray(payload.aud) ? payload.aud : [];
  return aud.length === 1 && aud[0] === clientId;
}

/** `aud` when it is exactly one value, else null. */
function singleAudience(payload: JWTPayload): string | null {
  return typeof payload.aud === 'string' ? payload.aud : Array.isArray(payload.aud) && payload.aud.length === 1 ? payload.aud[0]! : null;
}

/**
 * A delegated token's scope, when it has one and a short life — null otherwise. `scope` is a
 * non-empty space-separated list (the grammar the exchange writes, RFC 6749 §3.3), or, where the
 * channel admits it, the person's own keys (#3360): `substrat_delegation.keys` = `'own'` and no
 * `scope` claim at all, answered as `{ scope: [], ownKeys: true }`. A token carrying both, or a
 * `keys` value that is anything else, is refused. `iat` and
 * `exp` are both present, `exp − iat` is at most the bound (`maxLifetimeSeconds`, never above
 * the exchange's own lifetime), and `iat` is not later than `DELEGATED_TOKEN_CLOCK_SKEW_SECONDS`
 * ahead of this clock — so no delegated token stays usable past a few minutes from now.
 * `jwtVerify` has already refused a token whose `exp` has passed.
 */
function boundedScopeOf(
  payload: JWTPayload,
  delegation: DelegationOption,
  nowSeconds: number,
  form: 'own-keys-admitted' | 'list-only',
): { scope: string[]; ownKeys?: true } | null {
  const { exp, iat } = payload;
  if (typeof exp !== 'number' || typeof iat !== 'number') return null;
  const asked = delegation.maxLifetimeSeconds;
  const bound = asked === undefined ? DELEGATED_TOKEN_MAX_LIFETIME_SECONDS : Math.min(asked, DELEGATED_TOKEN_MAX_LIFETIME_SECONDS);
  // Written as "not within", so a bound that is not a number (NaN) admits nothing.
  if (!(bound > 0 && exp - iat <= bound)) return null;
  if (!(iat <= nowSeconds + DELEGATED_TOKEN_CLOCK_SKEW_SECONDS)) return null;
  const claim = payload['substrat_delegation'];
  const keys = claim !== null && typeof claim === 'object' && !Array.isArray(claim) ? (claim as Record<string, unknown>)['keys'] : undefined;
  if (keys !== undefined) {
    // `'own'` is `OWN_KEYS` in contracts, restated so this subpath keeps its small dependency set.
    if (keys !== 'own' || payload['scope'] !== undefined || form !== 'own-keys-admitted') return null;
    return { scope: [], ownKeys: true };
  }
  const scope = typeof payload['scope'] === 'string' ? [...new Set(payload['scope'].split(' ').filter((s) => s.length > 0))] : [];
  return scope.length === 0 ? null : { scope };
}

/**
 * The MCP client a verified, admitted bearer was issued to (#3705, RFC §6), or undefined when it
 * is not an access token for an MCP endpoint of this app. It is one when its `aud` names an MCP
 * resource of the request's own origin: `ownResources` (when the issuer is the team's, which knows
 * the platform's spelling) or the channel the MCP mount serves the request through, which names the
 * endpoint's own resource, `/api/mcp/code` included, and is held to the request's origin as
 * `delegationOf` holds it.
 *
 * The client is the authorized party: `azp`, else `client_id`. When both are present and differ,
 * nothing says which client holds the token, so there is none. Read only after the token was
 * admitted, so it can never admit one; it only names who a policy is looked up for.
 */
function mcpClientOf(
  payload: JWTPayload,
  headers: Headers,
  url: string | undefined,
  channel: ResolveOptions['delegated'],
  resourceOf: ((origin: string) => string) | undefined,
): string | undefined {
  const resources = new Set(resourceOf ? ownResources(headers, url, resourceOf) : []);
  const resource = channel?.resource;
  if (typeof resource === 'string' && url) {
    try {
      if (new URL(resource).origin === new URL(url).origin) resources.add(resource);
    } catch {
      // A channel or URL that does not parse names no resource here.
    }
  }
  const aud = typeof payload.aud === 'string' ? [payload.aud] : Array.isArray(payload.aud) ? payload.aud : [];
  if (!aud.some((a) => resources.has(a))) return undefined;
  const azp = typeof payload['azp'] === 'string' ? payload['azp'] : undefined;
  const clientId = typeof payload['client_id'] === 'string' ? payload['client_id'] : undefined;
  if (azp !== undefined && clientId !== undefined && azp !== clientId) return undefined;
  return azp ?? clientId;
}

/**
 * A delivered `audience` holds every bearer to it, a delegated one included: `jwtVerify`
 * refuses a token whose `aud` does not name it before `delegationOf` runs, and a delegated
 * token's one `aud` must be the channel's resource. So at an MCP endpoint whose resource is
 * not the audience, the opt-in is off. That fails closed, and would be silent without this
 * line. Once per isolate for each issuer and audience; it names the field, never the value,
 * like the actor resolver's warning, since the value is delivered configuration.
 */
const audienceWarned = new Set<string>();
function warnAudienceRefusesDelegation(issuer: string, audience: string): void {
  const key = JSON.stringify([issuer, audience]);
  if (audienceWarned.has(key)) return;
  audienceWarned.add(key);
  console.warn("vertical-auth: the delivered audience is not this MCP endpoint's resource, so no delegated bearer is admitted here", {
    field: 'audience',
  });
}

export function oidcAuthProvider(cfg: OidcConfig): AuthProvider & Required<Pick<AuthProvider, 'resolveOnBehalf'>> {
  let keysPromise: Promise<JWTVerifyGetKey> | undefined;
  const getKeys = async (): Promise<JWTVerifyGetKey> => {
    if (cfg.keys) return cfg.keys;
    if (!keysPromise) {
      // The login path's discovery, not a second one: bound to this issuer, https, no redirect
      // off its origin (`discoverIssuer`). A failure is evicted here too, so an issuer that was
      // down or answered wrongly once is asked again rather than refused for the isolate's life.
      const pending: Promise<JWTVerifyGetKey> = (async () => {
        const jwksUri = cfg.jwksUri ?? (await discoverIssuer(cfg.issuer)).jwks_uri;
        // An override skips discovery, not the transport rule: the keys are fetched from it.
        // Nor the issuer rule: with no discovery, nothing else has looked at `cfg.issuer`.
        if (cfg.jwksUri) {
          const refused = issuerRefusal(cfg.issuer);
          if (refused) throw new Error(refused);
          if (!isAllowedEndpoint(cfg.issuer, cfg.jwksUri)) throw new Error('jwksUri is not https');
        }
        return createRemoteJWKSet(new URL(jwksUri));
      })();
      pending.catch(() => {
        if (keysPromise === pending) keysPromise = undefined;
      });
      keysPromise = pending;
    }
    return keysPromise;
  };

  /**
   * `onBehalf` is the peer door (`resolveOnBehalf`): the same verification, and then ONLY a
   * `peer`-channel delegation is admitted, in place of every rule the bearer door applies.
   */
  async function verify(
    token: string,
    headers: Headers,
    url: string | undefined,
    options: ResolveOptions | undefined,
    onBehalf = false,
  ): Promise<AuthSubject | null> {
    const channel = options?.delegated?.resource;
    if (
      cfg.delegation &&
      channelsOfOption(cfg.delegation).includes('mcp') &&
      cfg.resourceOf &&
      cfg.audience &&
      typeof channel === 'string' &&
      channel !== cfg.audience
    ) {
      warnAudienceRefusesDelegation(cfg.issuer, cfg.audience);
    }
    // The peer door records under its own stage, so its refusals never read as the bearer door's.
    const stage = onBehalf ? 'peer' : 'bearer';
    let discovering = true;
    let resolvingKey = false;
    try {
      const keys = await getKeys();
      discovering = false;
      const { payload } = await jwtVerify(token, async (header, token) => {
        resolvingKey = true;
        const key = await keys(header, token);
        resolvingKey = false;
        return key;
      }, {
        issuer: cfg.issuer,
        ...(cfg.audience ? { audience: cfg.audience } : {}),
      });
      if (!payload.sub) return refusedAt(stage, 'subject-missing');
      // Host code, so the real clock is right here (jose reads the same one for `exp`).
      const now = Math.floor(Date.now() / 1000);
      let delegation: AuthSubject['delegation'];
      if (onBehalf) {
        // The peer door takes a `peer` delegation for this app and nothing else, so none of the
        // bearer rules below applies to it.
        const admitted =
          cfg.delegation && cfg.clientId ? peerDelegationOf(payload, cfg.delegation, cfg.clientId, now) : 'delegation-refused';
        if (typeof admitted === 'string') return refusedAt(stage, admitted);
        delegation = admitted;
      } else if (payload['substrat_delegation'] !== undefined && payload['act'] === undefined) {
        // A delegation ASSERTION — the first step of the exchange, which a `substrat_delegation`
        // claim with no `act` marks — is a bearer at no app, on every configuration: it is a
        // credential for the exchange, and only the exchange takes it. `may_act` alone decides
        // nothing here: RFC 8693 §4.4 lets any issuer put it on an ordinary subject token.
        return refusedAt(stage, 'assertion-not-access-token');
      } else if (payload['act'] !== undefined) {
        // A token carrying `act` is a delegation, on every configuration: admitted only through
        // the opt-in, and never by the rules below, which would take it as the user's own.
        const admitted =
          cfg.delegation && cfg.resourceOf ? delegationOf(payload, cfg.delegation, options?.delegated, url, now) : null;
        if (!admitted) return refusedAt(stage, 'delegation-refused');
        delegation = admitted;
      } else if (!cfg.audience && cfg.clientId) {
        const resources = [
          ...(cfg.resourceOf ? ownResources(headers, url, cfg.resourceOf) : []),
          ...(cfg.apiResourceOf ? ownResources(headers, url, cfg.apiResourceOf) : []),
        ];
        const ofSomeApp = [cfg.resourceOf, cfg.apiResourceOf].filter((f): f is (origin: string) => string => f !== undefined);
        if (!isOwnToken(payload, cfg.clientId, resources, ofSomeApp)) return refusedAt(stage, 'token-not-for-app');
      }
      // #3705: who holds the token, for an MCP endpoint's client policy. A delegation's client is its
      // actor (`actorOf` required every authorized party to be it), unless the issuer carried the
      // MCP client the person was using at the actor (#3360); a peer call is no MCP client.
      const client = onBehalf
        ? undefined
        : delegation
          ? (delegation.client ?? delegation.actor)
          : mcpClientOf(payload, headers, url, options?.delegated, cfg.resourceOf);
      const meta = payload as Record<string, unknown>;
      // `email_verified`, read exactly as `@substrat-run/oidc-rp` reads it on the
      // browser-login path: a boolean when the issuer asserts one, and the `"true"` /
      // `"false"` strings some issuers in the Auth0 lineage emit instead — anything else,
      // the claim's absence included, stays `undefined` rather than becoming a guess.
      // Written out here rather than imported so this subpath keeps a small dependency
      // set (jose + oidc-rp's discovery, no login flow) and a bearer-only consumer needs no hono.
      const verified = meta['email_verified'];
      const subject: AuthSubject = {
        sub: String(payload.sub),
        email: typeof meta['email'] === 'string' ? (meta['email'] as string) : null,
        emailVerified:
          typeof verified === 'boolean'
            ? verified
            : verified === 'true'
              ? true
              : verified === 'false'
                ? false
                : undefined,
        name:
          typeof meta['name'] === 'string'
            ? (meta['name'] as string)
            : typeof (meta['user_metadata'] as { name?: unknown })?.name === 'string'
              ? ((meta['user_metadata'] as { name: string }).name)
              : null,
        ...(typeof payload.exp === 'number' ? { expiresAt: new Date(payload.exp * 1000).toISOString() } : {}),
        ...(delegation ? { delegation } : {}),
        ...(client === undefined ? {} : { client }),
      };
      // #4532: the person's own bearer at this app's MCP endpoint, from whichever MCP client holds it
      // (`client`, read off an MCP resource of this origin), for the MCP chain's master to exchange.
      if (!onBehalf && !delegation && client !== undefined) {
        recordPresentedMcpBearer(subject, { token, issuer: cfg.issuer });
      }
      // K-67: the bearer a person's store call may present, when the router would take it as theirs.
      if (!onBehalf && !delegation && cfg.ownClient && isPersonTokenFor(payload, cfg.ownClient)) {
        recordPresentedPersonToken(subject, { token, issuer: cfg.issuer, clientId: cfg.ownClient });
      }
      recordAuthCheck({ stage, outcome: 'accepted', reason: 'verified' });
      return subject;
    } catch (error) {
      // Never copy an exception message, payload or claim value into diagnostics.
      // Key resolution runs inside jose, so track that boundary independently of its errors.
      const reason = discovering ? 'discovery-failed'
        : verificationReason(error) ?? (resolvingKey ? 'key-resolution-failed' : 'verification-failed');
      return refusedAt(stage, reason, ['discovery-failed', 'key-resolution-failed', 'verification-failed'].includes(reason) ? 'error' : 'refused');
    }
  }

  return {
    async handle(request) {
      const discovery = mcpDiscovery(request, cfg.issuer);
      if (discovery) return discovery;
      return Response.json({
        provider: 'oidc',
        issuer: cfg.issuer,
        note: 'authenticate at the issuer, then present the token as `Authorization: Bearer`',
      });
    },
    async resolve(headers, url, options) {
      const token = bearerFrom(headers);
      if (token) return verify(token, headers, url, options);
      recordAuthCheck({ stage: 'bearer', outcome: 'absent', reason: 'credential-missing' });
      return null;
    },
    resolveOnBehalf(token) {
      return verify(token, new Headers(), undefined, undefined, true);
    },
  };
}
