import { localPeople, type People } from './people.js';
import { DELEGATION_ASSERTION_AUDIENCE, OWN_KEYS, TOKEN_EXCHANGE_GRANT_TYPE, TOKEN_TYPE, type OwnKeys } from '@substrat-run/contracts';
import type { SqlExec } from './introspect.js';
import { grantFor } from './delegations.js';
import { isPlaceholderAddress } from './placeholder-address.js';
import { authMethodOf, registrationOfClient } from './places.js';
import { platformOwnerOf } from './resources.js';

/**
 * RFC 8693 TOKEN EXCHANGE at this issuer (#1824, #3161): one app of a team acting for another
 * app's user, gated by the platform's delegation grant (`delegations.ts`).
 *
 * `@better-auth/oauth-provider` implements `authorization_code`, `client_credentials` and
 * `refresh_token` and nothing else, so this grant is ours. The worker sends a token-endpoint
 * POST whose `grant_type` is token exchange here (`routes.ts`), and every other grant to the
 * plugin untouched.
 *
 * ## Three exchanges, told apart by the subject token and the token asked for
 *
 * A and B are the grant's `mcp` channel, C is its `peer` channel (vocabulary in
 * `@substrat-run/contracts`, `delegations.ts`). Each requires its channel in the grant.
 *
 *   A. **The host asks for an assertion addressed to the actor.** Authenticated as the host's
 *      client, it presents a token this issuer signed FOR it (the user's id_token, or an
 *      access token issued to it) and names the actor's client as `audience`. It gets a
 *      short-lived JWT for the actor: the user as `sub`, the actor's client (and a marker) as
 *      `aud`, and a `substrat_delegation` claim saying which apps, and which host client, it is
 *      between. It names no authorized party, so it is a bearer at no vertical.
 *   B. **The actor trades that assertion for an access token for the host's MCP endpoint.**
 *      Authenticated as the actor's client, it presents the assertion and names one of the
 *      host's MCP resources as `resource` (RFC 8707). It gets an access token for that
 *      resource, with the user as `sub`, the actor as `azp` and in `act`, and a scope no wider
 *      than the grant.
 *   C. **The actor asks, in one step, for an access token for the host itself.** Authenticated
 *      as the actor's client, it presents a token this issuer signed FOR it (the person's
 *      id_token at the actor, or an access token issued to it), names the host's client as
 *      `audience`, and asks for an access token (`requested_token_type`, which is what tells
 *      this from A: A issues a JWT assertion). It gets the person as `sub`, the host's client
 *      as `aud`, the actor as `azp` and in `act`, and a scope no wider than the grant: what
 *      the actor presents on a peer call to the host. The host takes no step per person, so
 *      a grant admits this only when it names `peer`.
 *
 *      **C for the host's MCP endpoint** (#3360, one-model §5.6, behind `MCP_PERSON_EXCHANGE`):
 *      the same one step, naming one of the host's MCP resources as `resource` instead of an
 *      `audience`. The subject token is the PERSON's live bearer at the actor's OWN MCP endpoint
 *      (its `aud` is a resource the platform registered to the actor's app, read from the
 *      delivered registry, never from the request), held by whichever MCP client the person
 *      uses, so its authorized party may be any client. It gets the person as `sub`, the host's
 *      resource as `aud`, the actor as `azp` and in `act`, and the MCP client the person was
 *      using as `substrat_delegation.client`, so the host holds the call to that client's policy
 *      and its history names it. A grant admits this only when it names both `mcp` (the token is
 *      for the host's MCP endpoint) and `peer` (the host takes no step per person). Nothing is
 *      kept: the person's bearer is presented on every exchange. The blast radius, stated:
 *      while this is on, a stolen bearer for the actor's endpoint reaches every app that
 *      delegates to the actor this way, for as long as the stolen bearer lives.
 *
 * None issues a refresh token, and no token outlives `EXCHANGED_TOKEN_TTL_SECONDS`; B's never
 * outlives the assertion it came from, and C's MCP form never outlives the bearer it came from.
 *
 * ## The person's own keys
 *
 * A grant names a list of the host's keys, or `OWN_KEYS` (#3360): whatever the person holds in the
 * host. A token minted from the second carries `substrat_delegation.keys` = `OWN_KEYS` and no
 * `scope`; a requested `scope` still narrows it to that list. It reaches the `mcp` channel only (A,
 * B and C's MCP form): C's peer form refuses it, because the peer door has no per-tool gate to
 * keep the tools that name no single key out of reach.
 *
 * ## What decides, and what does not
 *
 * The grant decides, and it is re-read on EVERY exchange. A's token carries `may_act`, and B's
 * and C's carry `act`, as RFC 8693 describes them, but nothing here reads either to allow anything:
 * they are for the resource server and the audit trail. So revoking a grant refuses the next
 * exchange, including a B presenting an assertion minted while the grant stood. The app a
 * client IS comes from the platform's `place_app` binding (`places.ts`), never from the token
 * or the request, and B re-reads it for both apps: an assertion minted to a client that has
 * since been re-registered to another scope, or bound to a host that has since moved, is dead.
 *
 * No chaining in this version: a subject token that is itself the product of an exchange (it
 * carries `act` or `substrat_delegation`) is refused at A and C, and B takes only an assertion.
 *
 * ## Order, and what a refusal says
 *
 * The client authenticates before any registry is read, so an unauthenticated caller cannot
 * use the difference between refusals to learn which client ids are places, which apps have
 * grants, or which resources exist (the same reasoning as `places-http.ts`). A refusal is an
 * RFC 6749 §5.2 error whose description names nothing the caller did not send.
 *
 * One read comes first: the person exchange's own limit (`personLimit`) is checked before the
 * client authenticates, so a person at their limit is answered without the client check, and the
 * client's own count, which every other person it acts for and its peer calls share, is not spent.
 * It is only CHECKED there: the exchange is counted once the client has authenticated, so a caller
 * that cannot authenticate as the client spends nothing of the person's. The check needs only the
 * subject token's signature and expiry, read against this issuer's keys, and no registry: a caller
 * learns nothing it could not learn from the token it sent. Each refusal
 * also writes one log line — the stage it was reached in, the error code and the authenticated
 * client, and nothing else: no token, no subject, no description.
 *
 * Pure apart from its dependencies — the SQL, the issuer's own signing and verification, the
 * client authentication and the clock — so every refusal is a node test, and the Durable
 * Object binds the real ones.
 */

/** How long an exchanged token lives, in seconds. Short, because the grant is re-read only on the next exchange. */
export const EXCHANGED_TOKEN_TTL_SECONDS = 300;

/** The subject token types A and C accept: a JWT this issuer signed for the requesting client. */
const HOST_SUBJECT_TYPES: ReadonlySet<string> = new Set([TOKEN_TYPE.idToken, TOKEN_TYPE.jwt, TOKEN_TYPE.accessToken]);

/** The person exchange's own limit, as `TokenExchangeDeps.personLimit` describes it. */
export interface PersonLimit {
  over(clientId: string, sub: string): number | null;
  count(clientId: string, sub: string): Promise<void>;
}

export interface TokenExchangeDeps {
  sql: SqlExec;
  /** Where a person's rows are (K-71); the issuer's own SQLite when absent. */
  people?: People;
  /**
   * Whether C's MCP form, the person exchange (#3360), is served: the issuer's
   * `MCP_PERSON_EXCHANGE` setting is `on`. Absent or false refuses it as a form this issuer
   * does not take, exactly as before it existed.
   */
  personExchange?: boolean;
  /**
   * This issuer's own userinfo endpoint, as Better Auth names it (`<its baseURL>/oauth2/userinfo`).
   * Better Auth adds it as a second audience to a token whose scope asks `openid`, so a person's
   * bearer at the actor's MCP endpoint carries it whenever their MCP client asked `openid`. The
   * person exchange sets that one audience aside, and nothing else (#3360).
   */
  userinfoAudience?: string;
  /** This issuer's `iss`, the one its own tokens carry. */
  issuer: string;
  /** Seconds since the epoch, read once per request from the runtime's clock. */
  nowSeconds: number;
  /**
   * The token endpoint's own client authentication (`authenticateClient` in the DO). `count` is
   * `'person'` for a person exchange, held to its person's own limit (`personLimit`): the client's
   * own count then leaves this check out. Anything else counts as every client check does.
   */
  authenticate(clientId: string, clientSecret: string, count?: 'client' | 'person'): Promise<boolean>;
  /**
   * The person exchange's own limit by `clientId` for `sub` (`personExchangeLimit` in
   * `rate-limits.ts`): `over` answers, without counting, the seconds to wait when the pair is at
   * its limit and null when it is not; `count` counts one, and is called only once the client has
   * authenticated. Absent, nothing is limited.
   */
  personLimit?: PersonLimit;
  /**
   * The payload of a JWS signed by one of this issuer's own keys, or null. Signature ONLY:
   * `iss`, `exp` and `nbf` are judged here, against `nowSeconds`, so one clock decides.
   */
  verify(token: string): Promise<Record<string, unknown> | null>;
  /** Sign a payload with this issuer's current key, exactly as given. */
  sign(payload: Record<string, unknown>): Promise<string>;
  /** Where a line about a successful exchange goes. Never part of the response. */
  log?: (line: string) => void;
}

/** What the HTTP layer sends back. */
export interface TokenExchangeAnswer {
  status: 200 | 400 | 401 | 429;
  body: Record<string, unknown>;
  /** Set on a 429: the seconds to wait. */
  retryAfter?: number;
  /** Set on a 401 to a client that tried HTTP Basic (RFC 6749 §5.2). */
  wwwAuthenticate?: string;
}

type Refusal =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unauthorized_client'
  | 'invalid_target'
  | 'invalid_scope';

function refuse(error: Refusal, description: string, basic = false): TokenExchangeAnswer {
  if (error === 'invalid_client') {
    return {
      status: 401,
      body: { error, error_description: description },
      ...(basic ? { wwwAuthenticate: 'Basic realm="token"' } : {}),
    };
  }
  return { status: 400, body: { error, error_description: description } };
}

interface Credentials {
  clientId: string;
  clientSecret: string;
  method: 'client_secret_basic' | 'client_secret_post';
}

/**
 * HTTP Basic client credentials (RFC 6749 §2.3.1): `null` when the header is not Basic,
 * `'malformed'` when it is but does not decode. The halves are form-urlencoded before
 * base64, so `+` is a space and `%xx` an octet.
 */
export function basicCredentialsOf(
  authorization: string | null | undefined,
): { clientId: string; clientSecret: string } | 'malformed' | null {
  const basic = authorization?.match(/^Basic\s+(\S+)\s*$/i)?.[1];
  if (basic === undefined) return null;
  try {
    const decoded = atob(basic);
    const colon = decoded.indexOf(':');
    if (colon < 0) return 'malformed';
    const unform = (s: string) => decodeURIComponent(s.replace(/\+/g, ' '));
    return { clientId: unform(decoded.slice(0, colon)), clientSecret: unform(decoded.slice(colon + 1)) };
  } catch {
    return 'malformed';
  }
}

/**
 * The client's credentials, from exactly one of RFC 6749 §2.3.1's two presentations. Using
 * both is refused, as the RFC asks. Basic's halves are form-urlencoded before base64, so `+`
 * is a space and `%xx` an octet.
 */
function credentialsOf(form: URLSearchParams, authorization: string | null): Credentials | TokenExchangeAnswer {
  const basic = basicCredentialsOf(authorization);
  const postedId = form.get('client_id');
  const postedSecret = form.get('client_secret');
  if (basic !== null) {
    if (postedSecret !== null) return refuse('invalid_request', 'use one client authentication method, not two');
    if (basic === 'malformed') return refuse('invalid_client', 'malformed Basic credentials', true);
    const { clientId, clientSecret } = basic;
    if (postedId !== null && postedId !== clientId) return refuse('invalid_request', 'client_id does not match the credentials');
    return { clientId, clientSecret, method: 'client_secret_basic' };
  }
  if (postedId && postedSecret) return { clientId: postedId, clientSecret: postedSecret, method: 'client_secret_post' };
  return refuse('invalid_client', 'client authentication is required');
}

/** The one audience a token names, or null when it names none or several. */
function soleAudience(aud: unknown): string | null {
  if (typeof aud === 'string') return aud;
  if (Array.isArray(aud) && aud.length === 1 && typeof aud[0] === 'string') return aud[0];
  return null;
}

/** A token's audiences less one, when it names several: a sole audience is left as it is. */
function withoutAudience(aud: unknown, drop: string | undefined): unknown {
  return drop !== undefined && Array.isArray(aud) && aud.length > 1 ? aud.filter((a) => a !== drop) : aud;
}

function audiencesOf(aud: unknown): string[] {
  if (typeof aud === 'string') return [aud];
  if (Array.isArray(aud)) return aud.filter((a): a is string => typeof a === 'string');
  return [];
}

/** The keys a token is minted with: a list, or the person's own (`OWN_KEYS`). */
type Keys = string[] | OwnKeys;

/**
 * `keys` held within `allowed`, where `OWN_KEYS` is every key: a list within a list keeps the
 * first list's order, and `OWN_KEYS` within a list is that list.
 */
function within(keys: Keys, allowed: Keys): Keys {
  if (allowed === OWN_KEYS) return keys;
  if (keys === OWN_KEYS) return allowed;
  return keys.filter((k) => allowed.includes(k));
}

/** Nothing left to act with: an empty list. `OWN_KEYS` is never empty. */
const noKeys = (keys: Keys): boolean => keys !== OWN_KEYS && keys.length === 0;

/** A token's claim for its keys: `scope` for a list, nothing for `OWN_KEYS` (it rides in `substrat_delegation`). */
const scopeClaim = (keys: Keys): { scope?: string } => (keys === OWN_KEYS ? {} : { scope: keys.join(' ') });

/** What `substrat_delegation` adds for its keys: `keys: OWN_KEYS`, or nothing for a list. */
const ownKeysClaim = (keys: Keys): { keys?: OwnKeys } => (keys === OWN_KEYS ? { keys: OWN_KEYS } : {});

/** The keys as a log line names them. */
const keysLine = (keys: Keys): string => (keys === OWN_KEYS ? OWN_KEYS : keys.join(' '));

/** A space-separated `scope`, as a list; absent or blank is null (nothing was asked for). */
function scopeList(scope: unknown): string[] | null {
  if (typeof scope !== 'string') return null;
  const tokens = scope.split(' ').filter((s) => s.length > 0);
  return tokens.length ? [...new Set(tokens)] : null;
}

/**
 * Is `identifier` a platform-registered MCP resource of this app (`resources.ts`)? A point read
 * on the unique `identifier`, so the token endpoint costs the same however many resources the
 * issuer holds.
 */
function isResourceOf(sql: SqlExec, identifier: string, appScopeId: string): boolean {
  const row = sql.exec('SELECT metadata FROM oauth_resource WHERE identifier = ?', identifier).toArray()[0] as
    | { metadata: unknown }
    | undefined;
  return row !== undefined && platformOwnerOf(row.metadata) === appScopeId;
}

/**
 * The app a platform-registered MCP resource belongs to, and its team, or undefined when the
 * resource is not one or its app is not a place here. Both read from what the platform delivered.
 */
function appOfResource(sql: SqlExec, identifier: string): { appScopeId: string; tenantId: string } | undefined {
  const row = sql.exec('SELECT metadata FROM oauth_resource WHERE identifier = ?', identifier).toArray()[0] as
    | { metadata: unknown }
    | undefined;
  const owner = row === undefined ? null : platformOwnerOf(row.metadata);
  if (owner === null) return undefined;
  const app = sql.exec('SELECT tenant_id FROM place_app WHERE app_scope_id = ?', owner).toArray()[0] as
    | { tenant_id: string }
    | undefined;
  return app ? { appScopeId: owner, tenantId: app.tenant_id } : undefined;
}

/**
 * The one client a bearer was issued to: its `azp`, else its `client_id`, and both when both are
 * present and agree. Null when it names none, or two that differ: then nothing says which client
 * holds it.
 */
function soleParty(payload: Record<string, unknown>): string | null {
  const parties = [payload['azp'], payload['client_id']].filter((p) => p !== undefined);
  if (parties.length === 0 || !parties.every((p) => typeof p === 'string' && p.length > 0 && p === parties[0])) return null;
  return parties[0] as string;
}

/**
 * A subject token this issuer signed and that is live now: the signature, `iss`, `exp`, `nbf`
 * and a `sub`. Anything else about it is the caller's to judge.
 */
async function verifiedSubject(deps: TokenExchangeDeps, token: string): Promise<Record<string, unknown> | null> {
  const payload = await deps.verify(token);
  if (!payload) return null;
  if (payload['iss'] !== deps.issuer) return null;
  const exp = payload['exp'];
  if (typeof exp !== 'number' || exp <= deps.nowSeconds) return null;
  const nbf = payload['nbf'];
  if (nbf !== undefined && (typeof nbf !== 'number' || nbf > deps.nowSeconds)) return null;
  const sub = payload['sub'];
  if (typeof sub !== 'string' || sub.length === 0) return null;
  return payload;
}

/**
 * The person's address as this issuer holds it, for exchange C's token: `null` when `sub` names
 * no user here, or a user banned now, `{}` when the user has no real address (a placeholder,
 * which userinfo leaves out too, #2938), and otherwise `email` with `email_verified` as a
 * boolean. `sub` is the user's id: no pairwise secret is configured (`auth.ts`).
 *
 * The ban is judged here because a subject token is a JWT, which no ban can end: a ban deletes
 * what is stored and the plugin's token endpoint refuses the person (`refuseEnded` in `auth.ts`),
 * but a JWT issued just before it verifies until it expires, and would otherwise still act for
 * them. A ban whose `ban_expires` (epoch ms) has passed is no ban, as the `admin` plugin reads it.
 */
async function userAddressOf(deps: TokenExchangeDeps, sub: string): Promise<{ email?: string; email_verified?: boolean } | null> {
  const row = await (deps.people ?? localPeople(deps.sql)).ofUser(sub, 'userAddress', sub);
  if (!row) return null;
  if (row.banned && !(row.ban_expires !== null && row.ban_expires < deps.nowSeconds * 1000)) return null;
  if (isPlaceholderAddress(row.email)) return {};
  return { email: row.email, email_verified: row.email_verified === 1 };
}

/** The substrat_delegation claim of an exchanged token, when it is well-formed. */
interface DelegationClaim {
  stage: string;
  host: string;
  actor: string;
  /** The host's client, on an assertion only: the token has no authorized party to carry it. */
  hostClient: string | null;
  /** The keys the token carries: its `scope` as a list, or `OWN_KEYS`. */
  keys: Keys;
}

/**
 * The claim, when it is well-formed. `keys` is `OWN_KEYS` or absent, and a token naming
 * `OWN_KEYS` carries no `scope`: one carrying both says two things, and is not this issuer's.
 */
function delegationClaimOf(payload: Record<string, unknown>): DelegationClaim | null {
  const d = payload['substrat_delegation'];
  if (!d || typeof d !== 'object') return null;
  const { stage, host, actor, host_client, keys } = d as Record<string, unknown>;
  if (typeof stage !== 'string' || typeof host !== 'string' || typeof actor !== 'string') return null;
  if (keys !== undefined && (keys !== OWN_KEYS || payload['scope'] !== undefined)) return null;
  return {
    stage,
    host,
    actor,
    hostClient: typeof host_client === 'string' ? host_client : null,
    keys: keys === OWN_KEYS ? OWN_KEYS : (scopeList(payload['scope']) ?? []),
  };
}

/** How far a request got, for the refusal line: which exchange, and which client proved itself. */
interface Progress {
  stage: 'assertion' | 'access' | 'peer' | 'person' | null;
  client: string | null;
}

/**
 * Answer one token-exchange request. `form` is the POSTed body, `authorization` the request's
 * `Authorization` header. Writes nothing: an exchange reads the registries and signs.
 */
export async function exchangeToken(
  deps: TokenExchangeDeps,
  form: URLSearchParams,
  authorization: string | null,
): Promise<TokenExchangeAnswer> {
  const progress: Progress = { stage: null, client: null };
  const answer = await decide(deps, form, authorization, progress);
  if (answer.status !== 200) {
    deps.log?.(
      `auth-server: token exchange refused ${JSON.stringify({ stage: progress.stage, error: answer.body['error'], client: progress.client })}`,
    );
  }
  return answer;
}

async function decide(
  deps: TokenExchangeDeps,
  form: URLSearchParams,
  authorization: string | null,
  progress: Progress,
): Promise<TokenExchangeAnswer> {
  if (form.get('grant_type') !== TOKEN_EXCHANGE_GRANT_TYPE) {
    return refuse('invalid_request', 'grant_type must be token exchange');
  }
  const credentials = credentialsOf(form, authorization);
  if ('status' in credentials) return credentials;
  const basic = credentials.method === 'client_secret_basic';

  // The person exchange's own limit is checked first, and counted only once the client has
  // authenticated (see the header): the form C's MCP form takes below, with a subject that is a
  // live token of this issuer and no product of an exchange.
  let early: Record<string, unknown> | null = null;
  if (deps.personExchange === true && form.get('requested_token_type') === TOKEN_TYPE.accessToken && form.has('resource')) {
    const token = form.get('subject_token');
    const verified = token ? await verifiedSubject(deps, token) : null;
    if (verified && verified['substrat_delegation'] === undefined) {
      early = verified;
      progress.stage = 'person';
      const wait = deps.personLimit?.over(credentials.clientId, verified['sub'] as string) ?? null;
      if (wait !== null) {
        return {
          status: 429,
          body: { error: 'slow_down', error_description: 'too many exchanges for this person; try again later' },
          retryAfter: wait,
        };
      }
    }
  }

  // Authentication before any registry is read (see the header).
  if (!(await deps.authenticate(credentials.clientId, credentials.clientSecret, early ? 'person' : 'client'))) {
    return refuse('invalid_client', 'client authentication failed', basic);
  }
  // `authenticate` presents the secret the way the client registered to present it; the
  // plugin's own `/oauth2/token` refuses a client that presents it the other way, and so does
  // this. Read only now, once the client has proved it holds the credentials.
  const registeredMethod = authMethodOf(deps.sql, credentials.clientId);
  if (registeredMethod !== credentials.method) {
    return refuse('invalid_client', `this client authenticates with ${registeredMethod ?? 'another method'}`, basic);
  }
  progress.client = credentials.clientId;
  // Counted now that the client is who it says it is (see the header).
  if (early && deps.personLimit) await deps.personLimit.count(credentials.clientId, early['sub'] as string);
  const client = registrationOfClient(deps.sql, credentials.clientId);
  if (!client) return refuse('unauthorized_client', 'this client is not registered for token exchange');

  const subjectToken = form.get('subject_token');
  const subjectType = form.get('subject_token_type');
  if (!subjectToken || !subjectType) return refuse('invalid_request', 'subject_token and subject_token_type are required');
  // Delegation is the only acting-for this issuer does; an actor token would say something
  // nothing here reads.
  if (form.has('actor_token') || form.has('actor_token_type')) return refuse('invalid_request', 'actor_token is not supported');

  const subject = early ?? (await verifiedSubject(deps, subjectToken));
  if (!subject) return refuse('invalid_grant', 'the subject token is not a live token of this issuer');

  // Which exchange this is: a subject with no delegation claim is a login, traded for an
  // access token for the host (C) or for an assertion (A); one with a delegation claim is the
  // product of an earlier exchange (B, and only if it is an assertion).
  if (subject['substrat_delegation'] === undefined) {
    if (form.get('requested_token_type') === TOKEN_TYPE.accessToken) {
      // C names the host by its client (`audience`, a peer call) or, switched on, by one of its
      // MCP resources (`resource`, the person exchange). Switched off, a resource is refused as
      // it always was.
      if (deps.personExchange === true && form.has('resource')) {
        progress.stage = 'person';
        return personFor(deps, form, credentials.clientId, client, subject, subjectType);
      }
      progress.stage = 'peer';
      return peerFor(deps, form, credentials.clientId, client, subject, subjectType);
    }
    progress.stage = 'assertion';
    return assertionFor(deps, form, credentials.clientId, client, subject, subjectType);
  }
  progress.stage = 'access';
  const delegation = delegationClaimOf(subject);
  if (!delegation) return refuse('invalid_grant', 'the subject token is not an assertion of this issuer');
  return accessFor(deps, form, credentials.clientId, client, subject, subjectType, delegation);
}

/** Exchange A: the host, for an assertion addressed to the actor. */
async function assertionFor(
  deps: TokenExchangeDeps,
  form: URLSearchParams,
  hostClientId: string,
  host: { appScopeId: string; tenantId: string },
  subject: Record<string, unknown>,
  subjectType: string,
): Promise<TokenExchangeAnswer> {
  if (!HOST_SUBJECT_TYPES.has(subjectType)) return refuse('invalid_request', 'unsupported subject_token_type');
  const requestedType = form.get('requested_token_type');
  if (requestedType !== null && requestedType !== TOKEN_TYPE.jwt) {
    return refuse('invalid_request', `this exchange issues ${TOKEN_TYPE.jwt}`);
  }
  if (form.has('resource')) return refuse('invalid_request', 'this exchange takes an audience, not a resource');
  const audiences = form.getAll('audience');
  if (audiences.length !== 1 || !audiences[0]) return refuse('invalid_request', 'exactly one audience is required');
  const actorClientId = audiences[0];

  // No chaining: a token that is itself the product of an exchange is not a login.
  if (subject['act'] !== undefined) return refuse('invalid_grant', 'the subject token is already delegated');

  // Bound to the host: issued to it (an authorized party that is the host, and nobody else),
  // or with no authorized party, an id_token addressed to the host alone or an access token
  // for one of the host's own MCP resources.
  const parties = [subject['azp'], subject['client_id']].filter((p) => p !== undefined);
  const boundToHost =
    parties.length > 0
      ? parties.every((p) => p === hostClientId)
      : soleAudience(subject['aud']) === hostClientId ||
        audiencesOf(subject['aud']).some((a) => isResourceOf(deps.sql, a, host.appScopeId));
  if (!boundToHost) return refuse('invalid_grant', 'the subject token was not issued to this client');
  // A person banned at this issuer is acted for by nobody, as at C.
  if (!(await userAddressOf(deps, subject['sub'] as string))) return refuse('invalid_grant', 'the subject is not a user of this issuer');

  const actor = registrationOfClient(deps.sql, actorClientId);
  if (!actor || actor.tenantId !== host.tenantId) {
    return refuse('invalid_target', `${actorClientId} is not an app this client may delegate to`);
  }
  // A grant without `mcp` is, for this exchange, no grant: `peer` admits C alone.
  const grant = grantFor(deps.sql, host.appScopeId, actor.appScopeId);
  if (!grant || !grant.channels.includes('mcp')) return refuse('invalid_target', `this client does not delegate to ${actorClientId}`);

  const scope = within(scopeList(form.get('scope')) ?? OWN_KEYS, grant.permissions);
  if (noKeys(scope)) return refuse('invalid_scope', 'none of the requested scope is delegated');

  const exp = deps.nowSeconds + EXCHANGED_TOKEN_TTL_SECONDS;
  // The assertion is a bearer at NO vertical — not the host's, not the actor's. A vertical on
  // this issuer admits a bearer through `isOwnToken` (packages/vertical-auth/src/oidc.ts), and
  // these claims fail each of its three rules for every client id and resource:
  //   1. `aud` names no resource: the actor's client id and a URN, never a vertical's MCP URL.
  //   2. There is no authorized party: no `azp` and no `client_id`, so there is no party for
  //      the rule to find equal to anyone. (With the host as `azp`, as a first draft had it,
  //      the host's API took the assertion as the user's own token, unscoped.)
  //   3. `aud` is not single-valued, so it cannot pass as an id_token addressed to one client
  //      (without the marker, the actor's API would take it as its own user's id_token).
  // The host's client travels inside `substrat_delegation` instead, where only B reads it.
  const token = await deps.sign({
    iss: deps.issuer,
    sub: subject['sub'],
    aud: [actorClientId, DELEGATION_ASSERTION_AUDIENCE],
    ...scopeClaim(scope),
    // Informational (RFC 8693 §4.4): the grant is what B checks, never this.
    may_act: { iss: deps.issuer, sub: actorClientId },
    substrat_delegation: {
      stage: 'assertion',
      host: host.appScopeId,
      actor: actor.appScopeId,
      host_client: hostClientId,
      ...ownKeysClaim(scope),
    },
    iat: deps.nowSeconds,
    exp,
    jti: crypto.randomUUID(),
  });
  deps.log?.(
    `auth-server: token exchange ${JSON.stringify({ stage: 'assertion', host: host.appScopeId, actor: actor.appScopeId, scope: keysLine(scope) })}`,
  );
  return {
    status: 200,
    body: {
      access_token: token,
      issued_token_type: TOKEN_TYPE.jwt,
      // RFC 8693 §2.2.1: an assertion is not an access token, and is not usable as one.
      token_type: 'N_A',
      expires_in: exp - deps.nowSeconds,
      ...scopeClaim(scope),
    },
  };
}

/** Exchange B: the actor, for an access token to the host's MCP endpoint. */
async function accessFor(
  deps: TokenExchangeDeps,
  form: URLSearchParams,
  actorClientId: string,
  actorNow: { appScopeId: string; tenantId: string },
  assertion: Record<string, unknown>,
  subjectType: string,
  delegation: DelegationClaim,
): Promise<TokenExchangeAnswer> {
  // Only an assertion is exchanged here: an access token from an earlier B is not a way in
  // again (no chaining), whatever the rest of the request says.
  if (delegation.stage !== 'assertion') return refuse('invalid_grant', 'the subject token is not an assertion');
  // The assertion, and whether it is still true, before the shape of the request (so the host
  // presenting its own assertion back as an A is refused as a grant, not as a form). Every fact
  // is re-read from the platform's bindings rather than trusted from the token: which app this
  // client is NOW, and which app the host's client is NOW.
  const audiences = audiencesOf(assertion['aud']);
  if (!audiences.includes(actorClientId) || !audiences.includes(DELEGATION_ASSERTION_AUDIENCE)) {
    return refuse('invalid_grant', 'the assertion is not addressed to this client');
  }
  if (actorNow.appScopeId !== delegation.actor) return refuse('invalid_grant', 'the assertion is for another app');
  const hostNow = delegation.hostClient ? registrationOfClient(deps.sql, delegation.hostClient) : undefined;
  if (!hostNow || hostNow.appScopeId !== delegation.host) {
    return refuse('invalid_grant', 'the app that issued the assertion is no longer bound to it');
  }
  // And still one team: `syncPlaceRegistrations` lets a later delivery move an app scope to
  // another tenant, and an assertion minted before the move must not outlive it. Stage A
  // required the same tenant; this is that check, re-read.
  if (hostNow.tenantId !== actorNow.tenantId) {
    return refuse('invalid_grant', 'the delegating app and this client are no longer in one team');
  }
  // Revocation: the grant as it stands now, not as it stood when the assertion was minted —
  // its channels included, so a grant re-delivered as `peer` alone stops admitting B.
  const grant = grantFor(deps.sql, delegation.host, delegation.actor);
  if (!grant || !grant.channels.includes('mcp')) {
    return refuse('invalid_grant', 'the delegation behind this assertion has been revoked');
  }
  // And the person: banned since the assertion was minted, they are acted for by nobody, as at A.
  if (!(await userAddressOf(deps, assertion['sub'] as string))) return refuse('invalid_grant', 'the subject is not a user of this issuer');

  if (subjectType !== TOKEN_TYPE.jwt) return refuse('invalid_request', `an assertion is presented as ${TOKEN_TYPE.jwt}`);
  const requestedType = form.get('requested_token_type');
  if (requestedType !== null && requestedType !== TOKEN_TYPE.accessToken) {
    return refuse('invalid_request', `this exchange issues ${TOKEN_TYPE.accessToken}`);
  }
  if (form.has('audience')) return refuse('invalid_request', 'this exchange takes a resource, not an audience');
  const resources = form.getAll('resource');
  if (resources.length === 0 || !resources[0]) return refuse('invalid_request', 'a resource is required');
  if (resources.length > 1) return refuse('invalid_target', 'exactly one resource may be requested');
  const resource = resources[0];

  if (!isResourceOf(deps.sql, resource, delegation.host)) {
    return refuse('invalid_target', `${resource} is not a resource of the delegating app`);
  }

  const scope = within(within(delegation.keys, grant.permissions), scopeList(form.get('scope')) ?? OWN_KEYS);
  if (noKeys(scope)) return refuse('invalid_scope', 'none of the requested scope is delegated');

  const assertionExp = assertion['exp'] as number;
  const exp = Math.min(deps.nowSeconds + EXCHANGED_TOKEN_TTL_SECONDS, assertionExp);
  const token = await deps.sign({
    iss: deps.issuer,
    sub: assertion['sub'],
    aud: resource,
    azp: actorClientId,
    client_id: actorClientId,
    ...scopeClaim(scope),
    act: { iss: deps.issuer, sub: actorClientId },
    substrat_delegation: { stage: 'access', host: delegation.host, actor: delegation.actor, ...ownKeysClaim(scope) },
    iat: deps.nowSeconds,
    exp,
    jti: crypto.randomUUID(),
  });
  deps.log?.(
    `auth-server: token exchange ${JSON.stringify({ stage: 'access', host: delegation.host, actor: delegation.actor, scope: keysLine(scope) })}`,
  );
  return {
    status: 200,
    body: {
      access_token: token,
      issued_token_type: TOKEN_TYPE.accessToken,
      token_type: 'Bearer',
      expires_in: exp - deps.nowSeconds,
      ...scopeClaim(scope),
    },
  };
}

/** Exchange C: the actor, in one step, for an access token to the host itself (#3161). */
async function peerFor(
  deps: TokenExchangeDeps,
  form: URLSearchParams,
  actorClientId: string,
  actor: { appScopeId: string; tenantId: string },
  subject: Record<string, unknown>,
  subjectType: string,
): Promise<TokenExchangeAnswer> {
  if (!HOST_SUBJECT_TYPES.has(subjectType)) return refuse('invalid_request', 'unsupported subject_token_type');
  if (form.has('resource')) return refuse('invalid_request', 'this exchange takes an audience, not a resource');
  const audiences = form.getAll('audience');
  if (audiences.length !== 1 || !audiences[0]) return refuse('invalid_request', 'exactly one audience is required');
  const hostClientId = audiences[0];

  // No chaining: a token that is itself the product of an exchange is not a login.
  if (subject['act'] !== undefined) return refuse('invalid_grant', 'the subject token is already delegated');

  // Issued to the actor, and to nobody else: an authorized party that is the actor (every one
  // present), or none and `aud` the actor's client alone, which is its own id_token. Never a
  // token for an MCP resource, unlike A: the person signed in at the actor, and a token some
  // MCP client holds for the actor's endpoint is that client's. Without this, an app holding
  // ANY live token of a person — one another app was issued — could act for them here.
  const parties = [subject['azp'], subject['client_id']].filter((p) => p !== undefined);
  const issuedToActor = parties.length > 0 ? parties.every((p) => p === actorClientId) : soleAudience(subject['aud']) === actorClientId;
  if (!issuedToActor) return refuse('invalid_grant', 'the subject token was not issued to this client');
  // One text for no user and a banned one, so a refusal says nothing about why.
  const address = await userAddressOf(deps, subject['sub'] as string);
  if (!address) return refuse('invalid_grant', 'the subject is not a user of this issuer');

  const host = registrationOfClient(deps.sql, hostClientId);
  if (!host || host.tenantId !== actor.tenantId || host.appScopeId === actor.appScopeId) {
    return refuse('invalid_target', `${hostClientId} is not an app this client may act for`);
  }
  const grant = grantFor(deps.sql, host.appScopeId, actor.appScopeId);
  if (!grant || !grant.channels.includes('peer')) {
    return refuse('invalid_target', `${hostClientId} does not delegate to this client`);
  }
  // The person's own keys reach the MCP channel only (see the header): a peer call has no
  // per-tool gate to keep the tools that name no single key out of reach.
  if (grant.permissions === OWN_KEYS) {
    return refuse('invalid_target', `${hostClientId} delegates the person's own keys, which a peer call does not carry`);
  }
  const permissions = grant.permissions;

  const requested = scopeList(form.get('scope'));
  const scope = requested ? requested.filter((s) => permissions.includes(s)) : permissions;
  if (scope.length === 0) return refuse('invalid_scope', 'none of the requested scope is delegated');

  const exp = deps.nowSeconds + EXCHANGED_TOKEN_TTL_SECONDS;
  // A bearer at no app by the ordinary rules: it carries `act`, which a vertical's bearer check
  // (packages/vertical-auth/src/oidc.ts) admits only through a channel the host opted into,
  // never as the person's own token. The address travels with its verification so the host can
  // match the person by a verified address as it would at login, and it comes from this
  // issuer's own record, never the subject token: Better Auth puts none on an id_token, and a
  // token's claims are not where this issuer's truth lives.
  const token = await deps.sign({
    iss: deps.issuer,
    sub: subject['sub'],
    aud: hostClientId,
    azp: actorClientId,
    client_id: actorClientId,
    scope: scope.join(' '),
    act: { iss: deps.issuer, sub: actorClientId },
    substrat_delegation: { stage: 'peer', host: host.appScopeId, actor: actor.appScopeId },
    ...address,
    iat: deps.nowSeconds,
    exp,
    jti: crypto.randomUUID(),
  });
  deps.log?.(
    `auth-server: token exchange ${JSON.stringify({ stage: 'peer', host: host.appScopeId, actor: actor.appScopeId, scope: scope.join(' ') })}`,
  );
  return {
    status: 200,
    body: {
      access_token: token,
      issued_token_type: TOKEN_TYPE.accessToken,
      token_type: 'Bearer',
      expires_in: exp - deps.nowSeconds,
      scope: scope.join(' '),
    },
  };
}

/**
 * What the consent screen's read answers (#3360): whether the app a pending consent is for may call
 * other apps of its team as the person. Only for a pending authorize request this issuer signed
 * and that has not expired (`verifyQuery`, the plugin's own check), and only for the one client and
 * the one resource that request names: the caller chooses neither.
 */
export async function consentReach(
  sql: SqlExec,
  oauthQuery: unknown,
  personExchange: boolean,
  verifyQuery: (oauthQuery: string) => Promise<boolean>,
): Promise<boolean> {
  if (!personExchange || typeof oauthQuery !== 'string' || oauthQuery.length === 0) return false;
  const params = new URLSearchParams(oauthQuery);
  const clients = params.getAll('client_id');
  const resources = params.getAll('resource');
  if (clients.length !== 1 || !clients[0] || resources.length !== 1 || !resources[0]) return false;
  if (!(await verifyQuery(oauthQuery))) return false;
  return reachesOtherAppsAsPerson(sql, resources[0], personExchange);
}

/**
 * Whether the app `resource` belongs to may call other apps of its team as a person who connects
 * an MCP client to it (#3360), so the consent screen can say so: the person exchange is on, and
 * some app of the same team delegates to it on both channels the exchange asks for. The facts
 * `personFor` reads, without a subject: a grant that would mint nothing is not mentioned.
 */
export function reachesOtherAppsAsPerson(sql: SqlExec, resource: string, personExchange: boolean): boolean {
  if (!personExchange) return false;
  const actor = appOfResource(sql, resource);
  if (!actor) return false;
  const hosts = sql
    .exec('SELECT host_app_scope_id FROM delegation_grant WHERE actor_app_scope_id = ?', actor.appScopeId)
    .toArray() as { host_app_scope_id: string }[];
  return hosts.some(({ host_app_scope_id: host }) => {
    if (host === actor.appScopeId) return false;
    const team = sql.exec('SELECT tenant_id FROM place_app WHERE app_scope_id = ?', host).toArray()[0] as { tenant_id: string } | undefined;
    const grant = team?.tenant_id === actor.tenantId ? grantFor(sql, host, actor.appScopeId) : undefined;
    return !!grant && grant.channels.includes('mcp') && grant.channels.includes('peer');
  });
}

/** The subject token types C's MCP form accepts: the person's bearer at the actor's endpoint. */
const PERSON_SUBJECT_TYPES: ReadonlySet<string> = new Set([TOKEN_TYPE.accessToken, TOKEN_TYPE.jwt]);

/**
 * Exchange C for the host's MCP endpoint (#3360, one-model §5.6): the actor, in one step, from the
 * person's bearer at its own MCP endpoint, for an access token to the host's. Only with the
 * issuer's `MCP_PERSON_EXCHANGE` on (`TokenExchangeDeps.personExchange`). See the header.
 */
async function personFor(
  deps: TokenExchangeDeps,
  form: URLSearchParams,
  actorClientId: string,
  actor: { appScopeId: string; tenantId: string },
  subject: Record<string, unknown>,
  subjectType: string,
): Promise<TokenExchangeAnswer> {
  if (!PERSON_SUBJECT_TYPES.has(subjectType)) return refuse('invalid_request', 'unsupported subject_token_type');
  if (form.has('audience')) return refuse('invalid_request', 'this exchange takes a resource or an audience, not both');
  const resources = form.getAll('resource');
  if (resources.length !== 1 || !resources[0]) return refuse('invalid_target', 'exactly one resource may be requested');
  const resource = resources[0];

  // No chaining: a token that is itself the product of an exchange is not a person's bearer.
  if (subject['act'] !== undefined) return refuse('invalid_grant', 'the subject token is already delegated');
  // The person's bearer at THIS actor's own MCP endpoint: its one audience is a resource the
  // platform registered to the actor's app. Read from the delivered registry, so neither the
  // request nor the token can name the actor's endpoint for it. A bearer for another app's
  // endpoint, an id_token, or a token issued to the actor's own client is not one.
  // An MCP client that asked `openid` holds a bearer naming this issuer's userinfo endpoint too;
  // the app it was minted for admits it (any audience naming its resource), so it is still the
  // person's bearer there. That audience, and only that one, is set aside before the rule.
  const subjectAud = soleAudience(withoutAudience(subject['aud'], deps.userinfoAudience));
  if (subjectAud === null || !isResourceOf(deps.sql, subjectAud, actor.appScopeId)) {
    return refuse('invalid_grant', "the subject token is not a bearer for this client's MCP endpoint");
  }
  // Any client may hold it: the MCP client the person uses. Which one is carried on, so the host
  // holds the call to that client's policy and its history names it. A bearer naming none, or two
  // that differ, says nothing about who holds it.
  const client = soleParty(subject);
  if (client === null) return refuse('invalid_grant', 'the subject token names no single client');
  // One text for no user and a banned one, as at C.
  if (!(await userAddressOf(deps, subject['sub'] as string))) return refuse('invalid_grant', 'the subject is not a user of this issuer');

  const host = appOfResource(deps.sql, resource);
  if (!host || host.tenantId !== actor.tenantId || host.appScopeId === actor.appScopeId) {
    return refuse('invalid_target', `${resource} is not a resource of an app this client may act for`);
  }
  // Both channels: `mcp`, because the token is for the host's MCP endpoint, and `peer`, because
  // the host takes no step per person. A grant naming either alone never admitted this.
  const grant = grantFor(deps.sql, host.appScopeId, actor.appScopeId);
  if (!grant || !grant.channels.includes('mcp') || !grant.channels.includes('peer')) {
    return refuse('invalid_target', `${resource} does not delegate to this client`);
  }

  const scope = within(scopeList(form.get('scope')) ?? OWN_KEYS, grant.permissions);
  if (noKeys(scope)) return refuse('invalid_scope', 'none of the requested scope is delegated');

  // Never past the bearer it came from: the person's session at the actor bounds every call made from it.
  const exp = Math.min(deps.nowSeconds + EXCHANGED_TOKEN_TTL_SECONDS, subject['exp'] as number);
  // The shape B mints, so the host admits it through the same MCP channel (`delegationOf` in
  // packages/vertical-auth/src/oidc.ts): one resource as `aud`, the actor as `azp` and in `act`.
  // The person's MCP client is NOT the authorized party: the actor holds this token, not it.
  const token = await deps.sign({
    iss: deps.issuer,
    sub: subject['sub'],
    aud: resource,
    azp: actorClientId,
    client_id: actorClientId,
    ...scopeClaim(scope),
    act: { iss: deps.issuer, sub: actorClientId },
    substrat_delegation: { stage: 'person', host: host.appScopeId, actor: actor.appScopeId, client, ...ownKeysClaim(scope) },
    iat: deps.nowSeconds,
    exp,
    jti: crypto.randomUUID(),
  });
  deps.log?.(
    `auth-server: token exchange ${JSON.stringify({ stage: 'person', host: host.appScopeId, actor: actor.appScopeId, client, scope: keysLine(scope) })}`,
  );
  return {
    status: 200,
    body: {
      access_token: token,
      issued_token_type: TOKEN_TYPE.accessToken,
      token_type: 'Bearer',
      expires_in: exp - deps.nowSeconds,
      ...scopeClaim(scope),
    },
  };
}
