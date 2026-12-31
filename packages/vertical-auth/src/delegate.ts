/**
 * The MASTER's half of a delegated peer call (#3161): a token that lets one of its plugins take a
 * call as the person signed in here, obtained at the team issuer by RFC 8693 token exchange on
 * the `peer` channel (`delegations.ts` in contracts).
 *
 * Two requests to the issuer's token endpoint, both authenticated as this app's own client the
 * way its sign-in authenticates (`client_secret_post` unless told otherwise, as
 * `@substrat-run/oidc-rp`'s code exchange does):
 *
 *  1. **Refresh.** The exchange takes a LIVE token of the person, and the one from sign-in is long
 *     expired by the time a call is made, so the session's refresh token (kept server-side under
 *     its `sid`, `./session-refresh`) buys a fresh `id_token`. A rotated refresh token that comes
 *     back replaces the stored one.
 *  2. **Exchange.** The `id_token` is traded for an access token whose `aud` is the plugin's client
 *     id and whose `scope` is at most what the platform granted this app there.
 *
 * Both answers are kept in the isolate until 30 s before they expire, so a call in that window
 * costs no issuer request (and writes no token rows there), and a second audience or scope costs
 * one exchange and no refresh. The cost: a token the issuer revokes stays usable from here for
 * what is left of its lifetime, at most 5 minutes for a delegated token — the bound the plugin
 * already accepts by not asking the issuer about each one. A kept `id_token` is still judged by
 * the issuer at every exchange; only a revoked REFRESH token goes unnoticed until the next refresh.
 * Nothing kept outlives the session's row: a hit reads it, so a logout (or a `reauth` in another
 * isolate) ends every use of the tokens kept for that session.
 *
 * The first half alone is {@link sessionToken} (K-67): the session's own live `id_token`, for a call
 * this app makes for the person under its own client, a store call through the router among them.
 *
 * Nothing here logs, and no error carries a token: a failure says which step and the OAuth error
 * code, never what was sent.
 *
 * workerd-safe: Web APIs, `jose`'s decoder, and oidc-rp's discovery subpath.
 */
import { decodeJwt } from 'jose';
import { TOKEN_EXCHANGE_GRANT_TYPE, TOKEN_TYPE } from '@substrat-run/contracts';
import type { ConnectorRequestInit, FetchLike } from '@substrat-run/kernel';
import { discoverIssuer } from '@substrat-run/oidc-rp/discovery';
import { DELEGATED_TOKEN_MAX_LIFETIME_SECONDS } from './oidc.js';
import type { RefreshEntry, RefreshStore } from './session-refresh.js';

export interface DelegatedTokenDeps {
  /** The issuer this app signs people in at — the team auth-server. */
  issuer: string;
  /** This app's own OIDC client: the actor the token names. */
  clientId: string;
  clientSecret: string;
  /** How the client authenticates at the token endpoint, as registered. Defaults to `client_secret_post`. */
  tokenEndpointAuth?: 'client_secret_basic' | 'client_secret_post';
  store: RefreshStore;
  /** `globalFetch` from `@substrat-run/kernel` in a worker. Called as a plain function. */
  fetch: FetchLike;
  now?: () => Date;
}

export interface DelegatedTokenRequest {
  /** The session's id: `AuthSubject.sid` of the person this app is acting for. */
  sid: string;
  /** The plugin's OIDC client id (its answer to `PEER_CLIENT_OPERATION`). */
  audience: string;
  /** The plugin's permission keys to ask for. Absent asks for everything granted. */
  scope?: readonly string[];
}

export interface DelegatedToken {
  /** The access token, for `peerCallRequest.onBehalf.token`. */
  token: string;
  /** What the issuer granted: the keys the plugin will cap the call to. */
  scope: string[];
  /** ISO 8601. */
  expiresAt: string;
}

/**
 * Why no token was obtained, in three kinds a caller acts on differently:
 *
 *  - **`reauth`**: the session keeps no usable refresh token (none was kept, or the issuer refused
 *    it as expired or revoked, and the stored row is gone). The person must sign in again.
 *  - **`refused`**: the issuer answered with an OAuth error other than that — at the `exchange`,
 *    typically `unauthorized_client` or `invalid_target` when the platform grants this app no
 *    `peer` delegation to that plugin, or `invalid_scope`. `code` is the issuer's error code.
 *  - **`unavailable`**: the issuer could not be reached, failed, or answered something that is
 *    not the protocol. Retrying later may work.
 */
export class DelegatedTokenError extends Error {
  constructor(
    readonly kind: 'reauth' | 'refused' | 'unavailable',
    readonly step: 'refresh' | 'exchange',
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = 'DelegatedTokenError';
  }
}

/**
 * Refreshes in flight, per issuer, client and session. Two calls for one session at once share
 * one refresh: the issuer rotates the token, and the second request presenting the one just
 * spent is a REUSE, which an issuer following RFC 9700 §4.14 (Better Auth does) answers by
 * revoking every refresh token of that person at this client. This holds within an isolate only.
 */
const refreshing = new Map<string, Promise<FreshIdToken>>();

/** A kept token is handed out until this long before it expires, so a call made with it lands in time. */
const EXPIRY_MARGIN_MS = 30_000;

interface SessionTokens {
  idToken: { token: string; until: number } | null;
  /** Keyed by audience and the sorted scope asked for. */
  delegated: Map<string, { token: DelegatedToken; until: number }>;
}

/** Tokens obtained, per issuer, client and session, within an isolate. Cleared, never grown, past a bound. */
const kept = new Map<string, SessionTokens>();
const MAX_SESSIONS = 1_000;
const MAX_DELEGATED_PER_SESSION = 32;

function keepFor(key: string): SessionTokens {
  let session = kept.get(key);
  if (!session) {
    if (kept.size >= MAX_SESSIONS) kept.clear();
    session = { idToken: null, delegated: new Map() };
    kept.set(key, session);
  }
  return session;
}

const clockOf = (deps: Pick<DelegatedTokenDeps, 'now'>) => () => (deps.now ?? (() => new Date()))().getTime();
const sessionKey = (deps: Pick<DelegatedTokenDeps, 'issuer' | 'clientId'>, sid: string) => JSON.stringify([deps.issuer, deps.clientId, sid]);

/** The session's row, where it holds a token (`RefreshEntry.refreshToken`). */
const heldBy = async (deps: Pick<DelegatedTokenDeps, 'store'>, sid: string): Promise<RefreshEntry | null> => {
  const row = await deps.store.get(sid);
  return row?.refreshToken ? row : null;
};

/** What is kept for the session, unless a logout, or a reauth in another isolate, took its token: then nothing is used after. */
async function keptSession(deps: DelegatedTokenDeps, key: string, sid: string): Promise<SessionTokens | undefined> {
  const session = kept.get(key);
  if (session && !(await heldBy(deps, sid))) {
    kept.delete(key);
    return undefined;
  }
  return session;
}

async function tokenEndpointOf(issuer: string): Promise<string> {
  let tokenEndpoint: string;
  try {
    tokenEndpoint = (await discoverIssuer(issuer)).token_endpoint;
  } catch {
    throw new DelegatedTokenError('unavailable', 'refresh', null, 'delegated token: the issuer could not be discovered');
  }
  if (typeof tokenEndpoint !== 'string') {
    throw new DelegatedTokenError('unavailable', 'refresh', null, 'delegated token: the issuer names no token endpoint');
  }
  return tokenEndpoint;
}

/** A fresh `id_token` by the session's refresh token, sharing a refresh in flight, and kept until 30 s before it expires. */
async function refreshedIdToken(deps: DelegatedTokenDeps, tokenEndpoint: string, key: string, sid: string): Promise<FreshIdToken> {
  let pending = refreshing.get(key);
  if (!pending) {
    pending = freshIdToken(deps, tokenEndpoint, sid).finally(() => refreshing.delete(key));
    refreshing.set(key, pending);
  }
  let fresh: FreshIdToken;
  try {
    fresh = await pending;
  } catch (err) {
    if (err instanceof DelegatedTokenError && err.kind === 'reauth') kept.delete(key);
    throw err;
  }
  if (fresh.expiresAt !== null) keepFor(key).idToken = { token: fresh.token, until: fresh.expiresAt - EXPIRY_MARGIN_MS };
  return fresh;
}

/** A delegated access token for `request.audience`, as the person whose session is `request.sid`. */
export async function delegatedToken(deps: DelegatedTokenDeps, request: DelegatedTokenRequest): Promise<DelegatedToken> {
  const clock = clockOf(deps);
  const key = sessionKey(deps, request.sid);
  const target = JSON.stringify([request.audience, [...new Set(request.scope ?? [])].sort()]);

  const session = await keptSession(deps, key, request.sid);
  const hit = session?.delegated.get(target);
  if (hit && clock() < hit.until) return { ...hit.token, scope: [...hit.token.scope] };

  const tokenEndpoint = await tokenEndpointOf(deps.issuer);
  const keptIdToken = session?.idToken;
  const idToken = keptIdToken && clock() < keptIdToken.until ? keptIdToken.token : (await refreshedIdToken(deps, tokenEndpoint, key, request.sid)).token;

  const answer = await post(deps, tokenEndpoint, 'exchange', {
    grant_type: TOKEN_EXCHANGE_GRANT_TYPE,
    subject_token: idToken,
    subject_token_type: TOKEN_TYPE.idToken,
    requested_token_type: TOKEN_TYPE.accessToken,
    audience: request.audience,
    ...(request.scope && request.scope.length > 0 ? { scope: request.scope.join(' ') } : {}),
  });
  if (!answer.ok) {
    // RFC 8693 §2.2.2: the subject token itself was refused, so the kept one is no good either.
    if (answer.code === 'invalid_grant') {
      const current = kept.get(key);
      if (current) current.idToken = null;
    }
    throw new DelegatedTokenError('refused', 'exchange', answer.code, `delegated token: the exchange was refused (${answer.code})`);
  }
  const body = answer.body;
  const token = body['access_token'];
  const issuedType = body['issued_token_type'];
  const tokenType = body['token_type'];
  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    issuedType !== TOKEN_TYPE.accessToken ||
    typeof tokenType !== 'string' ||
    tokenType.toLowerCase() !== 'bearer'
  ) {
    throw new DelegatedTokenError('unavailable', 'exchange', null, 'delegated token: the exchange answered without a bearer access token');
  }
  // RFC 8693 §2.2.1: `scope` may be left out when it is what was asked for.
  const granted = typeof body['scope'] === 'string' ? body['scope'] : (request.scope ?? []).join(' ');
  // Never later than the verifier's own bound: a longer claim would only mislead the caller.
  const expiresIn = typeof body['expires_in'] === 'number' && body['expires_in'] > 0 ? body['expires_in'] : DELEGATED_TOKEN_MAX_LIFETIME_SECONDS;
  const expiresAt = clock() + Math.min(expiresIn, DELEGATED_TOKEN_MAX_LIFETIME_SECONDS) * 1000;
  const result: DelegatedToken = {
    token,
    scope: [...new Set(granted.split(' ').filter((s) => s.length > 0))],
    expiresAt: new Date(expiresAt).toISOString(),
  };
  const delegated = keepFor(key).delegated;
  if (delegated.size >= MAX_DELEGATED_PER_SESSION) delegated.clear();
  delegated.set(target, { token: result, until: expiresAt - EXPIRY_MARGIN_MS });
  return { ...result, scope: [...result.scope] };
}

/** What {@link personToken} needs: this app's own client at the team issuer, and no session store. */
export type PersonTokenDeps = Omit<DelegatedTokenDeps, 'store'>;

export interface PersonTokenRequest {
  /**
   * The person's bearer at THIS app's MCP endpoint, as the request carried it (the compact JWT,
   * without `Bearer `). The issuer holds it to a resource registered to this app, to one client and
   * to no `act`, so a bearer for another endpoint, or one that is already delegated, is refused.
   */
  bearer: string;
  /** The target app's MCP resource, from this app's own register of what the person reaches. */
  resource: string;
  /** The target's permission keys to ask for. Absent asks for everything granted. */
  scope?: readonly string[];
}

/**
 * A token to call another app's MCP endpoint as the person (#3360, exchange C's MCP form): this
 * app, authenticated as its own client, trades the person's live bearer at its own MCP endpoint
 * for an access token whose `aud` is the target's resource, `sub` the person and `act` this app.
 * The issuer answers only with its person exchange switched on and a grant from the target naming
 * both `mcp` and `peer`.
 *
 * Nothing is kept: each call costs one exchange, and the token is the caller's to use for that
 * call and drop. It lives at most 5 minutes and never past the bearer it came from. Fails as
 * {@link delegatedToken} does, always at the `exchange` step; no error carries a token.
 */
export async function personToken(deps: PersonTokenDeps, request: PersonTokenRequest): Promise<DelegatedToken> {
  const clock = clockOf(deps);
  const tokenEndpoint = await tokenEndpointOf(deps.issuer);
  const answer = await post(deps, tokenEndpoint, 'exchange', {
    grant_type: TOKEN_EXCHANGE_GRANT_TYPE,
    subject_token: request.bearer,
    subject_token_type: TOKEN_TYPE.accessToken,
    requested_token_type: TOKEN_TYPE.accessToken,
    resource: request.resource,
    ...(request.scope && request.scope.length > 0 ? { scope: request.scope.join(' ') } : {}),
  });
  if (!answer.ok) throw new DelegatedTokenError('refused', 'exchange', answer.code, `person token: the exchange was refused (${answer.code})`);
  const body = answer.body;
  const token = body['access_token'];
  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    body['issued_token_type'] !== TOKEN_TYPE.accessToken ||
    typeof body['token_type'] !== 'string' ||
    body['token_type'].toLowerCase() !== 'bearer'
  ) {
    throw new DelegatedTokenError('unavailable', 'exchange', null, 'person token: the exchange answered without a bearer access token');
  }
  const granted = typeof body['scope'] === 'string' ? body['scope'] : (request.scope ?? []).join(' ');
  const expiresIn = typeof body['expires_in'] === 'number' && body['expires_in'] > 0 ? body['expires_in'] : DELEGATED_TOKEN_MAX_LIFETIME_SECONDS;
  return {
    token,
    scope: [...new Set(granted.split(' ').filter((k) => k.length > 0))],
    expiresAt: new Date(clock() + Math.min(expiresIn, DELEGATED_TOKEN_MAX_LIFETIME_SECONDS) * 1000).toISOString(),
  };
}

/** How many person tokens a {@link personTokenCache} holds unless told otherwise. */
export const PERSON_TOKEN_CACHE_SIZE = 1000;

/** The longest a {@link personTokenCache} reuses one token, in seconds, whatever its lifetime. */
export const PERSON_TOKEN_REUSE_SECONDS = 60;

/**
 * {@link personToken}, reusing a token for the same bearer, app and scope for at most
 * {@link PERSON_TOKEN_REUSE_SECONDS}, and never past shortly before it expires (#3360). A master's
 * MCP endpoint asks for one per app a person reaches on every request; with this, a person
 * searching their apps again within the minute costs the issuer nothing.
 *
 * The bound is what a change at the issuer waits for: without the cache every request exchanges
 * anew, so a person banned or a grant removed is refused at the next request; with it, a token
 * already held may go on being used for up to {@link PERSON_TOKEN_REUSE_SECONDS} after that.
 *
 * In this isolate's memory only, and never logged or written anywhere: keyed by a SHA-256 digest of
 * the bearer (the bearer itself is not held), holding at most `maxEntries` tokens and dropping the
 * one used longest ago. A refusal is not kept. Calls for the same key made together share one
 * exchange. One cache per app's own client: its deps are not part of the key.
 */
export function personTokenCache(options: { maxEntries?: number } = {}): (deps: PersonTokenDeps, request: PersonTokenRequest) => Promise<DelegatedToken> {
  const max = Math.max(1, options.maxEntries ?? PERSON_TOKEN_CACHE_SIZE);
  const kept = new Map<string, { token: DelegatedToken; until: number }>();
  const pending = new Map<string, Promise<DelegatedToken>>();
  return async (deps, request) => {
    const clock = clockOf(deps);
    const key = await personTokenKey(request);
    const hit = kept.get(key);
    if (hit) {
      kept.delete(key);
      if (clock() < hit.until) {
        kept.set(key, hit);
        return { ...hit.token, scope: [...hit.token.scope] };
      }
    }
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;
    const asked = personToken(deps, request)
      .then((token) => {
        const until = Math.min(Date.parse(token.expiresAt) - EXPIRY_MARGIN_MS, clock() + PERSON_TOKEN_REUSE_SECONDS * 1000);
        if (until > clock()) {
          kept.set(key, { token, until });
          for (const oldest of kept.keys()) {
            if (kept.size <= max) break;
            kept.delete(oldest);
          }
        }
        return token;
      })
      .finally(() => pending.delete(key));
    pending.set(key, asked);
    return asked;
  };
}

/** The cache key: a digest of the bearer, the resource and the scope asked for, never the bearer itself. */
async function personTokenKey(request: PersonTokenRequest): Promise<string> {
  const scope = [...new Set(request.scope ?? [])].sort().join(' ');
  const bytes = new TextEncoder().encode(`${request.bearer}\n${request.resource}\n${scope}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The signed-in person's own live token at this app, for {@link sessionToken}. */
export interface SessionToken {
  /** The session's `id_token`: issued by the app's issuer to the app's own client, for the person, with no `act`. */
  token: string;
  /** ISO 8601: its `exp`. */
  expiresAt: string;
}

/**
 * The person's own live token for the session `sid` (K-67): the `id_token` this app's client holds
 * for them, kept or bought fresh with the session's refresh token, exactly as the first half of
 * {@link delegatedToken} buys it, sharing its cache and its one refresh in flight. Nothing is
 * exchanged: the token names this app's own client, so a verifier that holds a call to the app's own
 * token (the router's person check, vertical-auth's bearer rule) admits it, and one that wants a
 * delegation does not. Fails as `delegatedToken` does, always at the `refresh` step; an `id_token`
 * that states no expiry is `unavailable`, since nothing would bound its use.
 */
export async function sessionToken(deps: DelegatedTokenDeps, request: { sid: string }): Promise<SessionToken> {
  const clock = clockOf(deps);
  const key = sessionKey(deps, request.sid);
  const keptIdToken = (await keptSession(deps, key, request.sid))?.idToken;
  if (keptIdToken && clock() < keptIdToken.until) {
    return { token: keptIdToken.token, expiresAt: new Date(keptIdToken.until + EXPIRY_MARGIN_MS).toISOString() };
  }
  // A session that keeps no refresh token signs in again, whether or not the issuer answers now.
  if (!(await heldBy(deps, request.sid))) {
    throw new DelegatedTokenError('reauth', 'refresh', null, 'session token: this session keeps no refresh token');
  }
  const fresh = await refreshedIdToken(deps, await tokenEndpointOf(deps.issuer), key, request.sid);
  if (fresh.expiresAt === null) {
    throw new DelegatedTokenError('unavailable', 'refresh', null, 'session token: the refreshed id_token states no expiry');
  }
  return { token: fresh.token, expiresAt: new Date(fresh.expiresAt).toISOString() };
}

interface FreshIdToken {
  token: string;
  /** Epoch ms of its `exp`; `null` when it states none, and then it is not kept. */
  expiresAt: number | null;
}

/**
 * A fresh `id_token` of the session's person, from its refresh token. A refusal of the refresh
 * token itself (`invalid_grant`: expired, revoked, already spent) empties the row and is
 * `reauth` — unless the row changed meanwhile, which is another refresh having rotated it, and
 * that newer token is tried once first.
 */
async function freshIdToken(deps: DelegatedTokenDeps, tokenEndpoint: string, sid: string): Promise<FreshIdToken> {
  for (let attempt = 0; ; attempt++) {
    const held = await heldBy(deps, sid);
    if (!held) throw new DelegatedTokenError('reauth', 'refresh', null, 'delegated token: this session keeps no refresh token');
    const answer = await post(deps, tokenEndpoint, 'refresh', { grant_type: 'refresh_token', refresh_token: held.refreshToken });
    if (!answer.ok) {
      if (answer.code !== 'invalid_grant') {
        throw new DelegatedTokenError('refused', 'refresh', answer.code, `delegated token: the refresh was refused (${answer.code})`);
      }
      const now = await heldBy(deps, sid);
      if (attempt === 0 && now && now.refreshToken !== held.refreshToken) continue;
      // Emptied, not deleted: refused may mean that another isolate just spent it, and what it was renewed to is stored
      // over this row, or not at all.
      if (now) await deps.store.put(sid, { sub: held.sub, refreshToken: '' }, { renews: true, over: held.refreshToken });
      throw new DelegatedTokenError('reauth', 'refresh', answer.code, 'delegated token: the refresh token was refused');
    }

    const idToken = answer.body['id_token'];
    if (typeof idToken !== 'string' || idToken.length === 0) {
      throw new DelegatedTokenError('unavailable', 'refresh', null, 'delegated token: the refresh answered without an id_token');
    }
    const rotated = answer.body['refresh_token'];
    if (typeof rotated === 'string' && rotated.length > 0 && rotated !== held.refreshToken) {
      try {
        await deps.store.put(sid, { sub: held.sub, refreshToken: rotated }, { renews: true });
      } catch {
        // The row still holds the token just spent, and presenting that again is a reuse, which
        // revokes every refresh token the person has. Forget it, so the next call is a clean
        // reauth; the id_token is live and the person's, so this call still goes ahead with it.
        try {
          await deps.store.delete(sid);
        } catch {
          throw new DelegatedTokenError('unavailable', 'refresh', null, 'delegated token: the rotated refresh token could not be kept');
        }
      }
    }
    // Read, not verified: it came straight from the token endpoint over TLS (OIDC Core §3.1.3.7),
    // and the issuer verifies it again as the subject token. This only catches a row that names
    // someone other than the person the token is for, which must never be acted for.
    let sub: unknown;
    let exp: unknown;
    try {
      ({ sub, exp } = decodeJwt(idToken));
    } catch {
      throw new DelegatedTokenError('unavailable', 'refresh', null, 'delegated token: the refresh answered an unreadable id_token');
    }
    if (sub !== held.sub) {
      await deps.store.delete(sid);
      throw new DelegatedTokenError('reauth', 'refresh', null, "delegated token: the refreshed token is not the session's person");
    }
    return { token: idToken, expiresAt: typeof exp === 'number' ? exp * 1000 : null };
  }
}

type Answer = { ok: true; body: Record<string, unknown> } | { ok: false; code: string };

/**
 * POST a form to the token endpoint as this client. A 4xx with an OAuth error body is the
 * issuer's refusal; anything else that is not a 2xx JSON object is `unavailable`.
 */
async function post(
  deps: Pick<DelegatedTokenDeps, 'clientId' | 'clientSecret' | 'tokenEndpointAuth' | 'fetch'>,
  tokenEndpoint: string,
  step: 'refresh' | 'exchange',
  form: Record<string, string>,
): Promise<Answer> {
  const basic = deps.tokenEndpointAuth === 'client_secret_basic';
  // `redirect` is not on `FetchLike`'s init, so it rides a variable; the runtime's fetch reads it.
  // Manual, as the sign-in's code exchange does: a redirect would re-send the secret elsewhere.
  const init: ConnectorRequestInit & { redirect: 'manual' } = {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
      // RFC 6749 §2.3.1: the id and the secret are form-urlencoded FIRST, then joined and base64'd.
      ...(basic ? { authorization: `Basic ${btoa(`${encodeURIComponent(deps.clientId)}:${encodeURIComponent(deps.clientSecret)}`)}` } : {}),
    },
    body: new URLSearchParams({
      ...form,
      client_id: deps.clientId,
      // Never both: an issuer may refuse a request that presents the secret twice.
      ...(basic ? {} : { client_secret: deps.clientSecret }),
    }).toString(),
  };
  const send = deps.fetch;
  let res: Awaited<ReturnType<FetchLike>>;
  let body: unknown;
  try {
    res = await send(tokenEndpoint, init);
    body = await res.json().catch(() => null);
  } catch {
    throw new DelegatedTokenError('unavailable', step, null, `delegated token: the issuer could not be reached (${step})`);
  }
  const object = body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  if (res.ok && object) return { ok: true, body: object };
  if (res.status >= 400 && res.status < 500 && object && typeof object['error'] === 'string') return { ok: false, code: object['error'] };
  throw new DelegatedTokenError('unavailable', step, null, `delegated token: the issuer answered ${res.status} (${step})`);
}
