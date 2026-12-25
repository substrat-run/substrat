import { z } from 'zod';
import { verticalSlug } from './ids.js';

/**
 * The consent round and the token refresh the platform runs for an app-defined connector (#4806, the
 * OAuth half; D-91: "a scheme that needs the key itself … an OAuth refresh … is implemented by the
 * platform, which then injects its result"). The vocabulary the declaration, the control plane's round
 * and its refresh share.
 *
 * What holds, and where it is held:
 *
 * - **The round runs on the platform's origin**, with one exact `redirect_uri` for every app-defined
 *   provider ({@link CONNECTOR_OAUTH_CALLBACK_PATH} on the control plane's public origin). The app never
 *   sees the code, the client secret or a token.
 * - **PKCE (S256) always**, and the round's state is the platform's signed connect state, which names the
 *   person whose in-scope check started it and the scope it is for. The verifier rides in a cookie named
 *   for that state, so the callback completes only in the browser that started the round.
 * - **The token hosts are declared and approved.** The connector declares its authorize and token URLs;
 *   the platform holds the app's OAuth client (`connectorOAuthClient`), and that registration names the
 *   two hosts it is approved for. A round or a refresh is made only while the declaration and the
 *   approval name the same hosts.
 * - **A token never reaches the app's code or a log.** The access token is a declared secret field that
 *   the platform injects (`injectAs`), and the connector must hold no credential at all
 *   (`credential: 'injected'`). The refresh token and the access token's expiry are stored under keys a
 *   field can never take ({@link CONNECTOR_OAUTH_REFRESH_KEY}: a field key starts with a letter), so they
 *   are never injected and never handed to a hook (`credentialForCode` leaves out an undeclared key).
 * - **One refresh at a time** per connection, under a lease in the platform's own connector state.
 */

/** Where every app-defined provider's consent round starts, on the control plane's public origin. */
export const CONNECTOR_OAUTH_START_PATH = '/connect-oauth/start';
/** The one `redirect_uri` an app registers for its OAuth client, on the control plane's public origin. */
export const CONNECTOR_OAUTH_CALLBACK_PATH = '/connect-oauth/callback';

/** The stored refresh token. Never a field key (those start with a letter), so never injected or handed over. */
export const CONNECTOR_OAUTH_REFRESH_KEY = '_oauth_refresh';
/** When the stored access token stops working, ISO 8601. Sealed with the token, so the two never part. */
export const CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY = '_oauth_access_expires_at';
/** The platform's lease on a connection's refresh, in its own connector state (never carried in a call). */
export const CONNECTOR_OAUTH_REFRESH_LEASE_KEY = 'vc:oauth:refresh';
/** How long a refresh lease holds before another caller may take it over. */
export const CONNECTOR_OAUTH_REFRESH_LEASE_MS = 30_000;
/**
 * How long a token request (a code exchange or a refresh) may take, its answer read included: well inside
 * the lease, so a caller gives up before another may take the lease over. A refresh also re-takes the lease
 * before it writes, so one that outlived it writes nothing.
 */
export const CONNECTOR_OAUTH_TOKEN_DEADLINE_MS = 10_000;
/** An access token this close to its expiry is refreshed before it is injected. */
export const CONNECTOR_OAUTH_REFRESH_SKEW_MS = 60_000;

/**
 * An OAuth error code that says the grant itself is gone, so the connection needs a new round. Any other
 * error (the client misconfigured, the provider busy) leaves the connection as it is: lapsing every
 * person's connection because the app's client secret was rotated would be worse than a failed call.
 */
export const CONNECTOR_OAUTH_LAPSED_ERRORS: ReadonlySet<string> = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'bad_refresh_token',
  'token_revoked',
  'token_expired',
  'refresh_token_expired',
]);

/** The authorize request's own parameters, which a declaration's extra parameters may not set. */
const RESERVED_AUTHORIZE_PARAMS: ReadonlySet<string> = new Set([
  'client_id',
  'client_secret',
  'redirect_uri',
  'response_type',
  'state',
  'code_challenge',
  'code_challenge_method',
  'scope',
]);

/** An endpoint the platform sends a person or a token request to: https, a host, no credentials, no fragment, no query. */
export const connectorOAuthEndpoint = z
  .string()
  .max(400)
  .superRefine((raw, ctx) => {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'an OAuth endpoint is an absolute URL' });
      return;
    }
    if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: 'an OAuth endpoint is https' });
    if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'an OAuth endpoint carries no credentials' });
    if (url.hash || url.search) ctx.addIssue({ code: 'custom', message: 'an OAuth endpoint carries no query or fragment; name extra parameters in authorizeParams' });
    if (url.port !== '') ctx.addIssue({ code: 'custom', message: 'an OAuth endpoint names no port' });
    if (!url.hostname.includes('.')) ctx.addIssue({ code: 'custom', message: 'an OAuth endpoint names a public host' });
  });

const scopeToken = z.string().min(1).max(200).regex(/^[\x21-\x7e]+$/, 'a scope is printable ASCII without spaces');
const paramName = z.string().min(1).max(40).regex(/^[a-z][a-z0-9_]*$/, 'a parameter name is lowercase letters, digits and underscores');

/**
 * The `oauth` block of an app-defined connector's declaration: the platform runs its consent round and
 * refreshes its token. Requires `credential: 'injected'`, and `accessField` names the secret field the
 * access token is injected as (checked on the declaration, `verticalConnectorDeclaration`).
 *
 * - `scopes` go in the `scope` parameter, joined by `scopeDelimiter` (a space by default; some providers
 *   use a comma). `scopeParam` names another parameter for them (Slack's user scopes are `user_scope`).
 * - `tokenPath` names where the token object sits in the token answer, when not at the top (Slack's user
 *   token is under `authed_user`). The top level is read when the path holds no token.
 * - `clientAuth`: the client authenticates in the form body (default) or with HTTP Basic.
 */
export const connectorOAuth = z
  .object({
    authorizeUrl: connectorOAuthEndpoint,
    tokenUrl: connectorOAuthEndpoint,
    scopes: z.array(scopeToken).max(32),
    scopeDelimiter: z.enum([' ', ',']).optional(),
    scopeParam: paramName.optional(),
    authorizeParams: z
      .record(paramName, z.string().max(200))
      .optional()
      .refine((p) => p === undefined || Object.keys(p).length <= 8, 'at most 8 extra authorize parameters')
      .refine((p) => p === undefined || Object.keys(p).every((k) => !RESERVED_AUTHORIZE_PARAMS.has(k)), 'an extra authorize parameter may not set one the platform sets'),
    tokenPath: z.array(paramName).min(1).max(3).optional(),
    accessField: z.string().max(64).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, 'a field key is an identifier'),
    clientAuth: z.enum(['body', 'basic']).optional(),
  })
  .strict()
  .superRefine((o, ctx) => {
    if (o.scopeParam !== undefined && RESERVED_AUTHORIZE_PARAMS.has(o.scopeParam) && o.scopeParam !== 'scope') {
      ctx.addIssue({ code: 'custom', path: ['scopeParam'], message: 'the scopes may not take a parameter the platform sets' });
    }
  });
export type ConnectorOAuth = z.infer<typeof connectorOAuth>;

/** The authorize and token hosts a declaration names: what an approval must name too. */
export function connectorOAuthHosts(oauth: Pick<ConnectorOAuth, 'authorizeUrl' | 'tokenUrl'>): { authorizeHost: string; tokenHost: string } {
  return { authorizeHost: new URL(oauth.authorizeUrl).hostname, tokenHost: new URL(oauth.tokenUrl).hostname };
}

/**
 * An app's OAuth client, as the platform holds it for one (app, provider): the pair the provider issued,
 * and the two hosts the platform approved it for. Held by the platform, never by the app.
 */
export const connectorOAuthClient = z
  .object({
    clientId: z.string().min(1).max(400),
    clientSecret: z.string().min(1).max(4000),
    authorizeHost: z.string().min(1).max(253),
    tokenHost: z.string().min(1).max(253),
  })
  .strict();
export type ConnectorOAuthClient = z.infer<typeof connectorOAuthClient>;

/** The registry, keyed `<app slug>/<provider>`. */
// The app half is a registry id, so it may carry its team's prefix (`team/docs`): split at the last `/`.
const clientKeyProvider = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/;
export const connectorOAuthClients = z.record(
  z.string().refine((key) => {
    const at = key.lastIndexOf('/');
    return at > 0 && verticalSlug.safeParse(key.slice(0, at)).success && clientKeyProvider.test(key.slice(at + 1));
  }, 'a key is <app slug>/<namespace>.<name>'),
  connectorOAuthClient,
);
export type ConnectorOAuthClients = z.infer<typeof connectorOAuthClients>;

export const connectorOAuthClientKey = (vertical: string, provider: string): string => `${vertical}/${provider}`;

/** Why an approval does not cover a declaration, or `null` when it does. Never names the client. */
export function connectorOAuthApprovalProblem(oauth: Pick<ConnectorOAuth, 'authorizeUrl' | 'tokenUrl'>, client: Pick<ConnectorOAuthClient, 'authorizeHost' | 'tokenHost'>): string | null {
  const { authorizeHost, tokenHost } = connectorOAuthHosts(oauth);
  if (authorizeHost !== client.authorizeHost.toLowerCase()) return `the connector's consent page is on ${authorizeHost}, and its OAuth client is approved for ${client.authorizeHost}`;
  if (tokenHost !== client.tokenHost.toLowerCase()) return `the connector's token endpoint is on ${tokenHost}, and its OAuth client is approved for ${client.tokenHost}`;
  return null;
}

const base64url = (bytes: Uint8Array): string => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** A PKCE code verifier: 32 random bytes, base64url (43 characters, RFC 7636 §4.1). */
export function pkceVerifier(): string {
  return base64url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

/** The S256 challenge of a verifier (RFC 7636 §4.2). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

/** The name of the cookie a round's verifier rides in: one per state, so two rounds in one browser do not meet. */
export async function connectorOAuthCookieName(state: string): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(state)));
  return `__Host-substrat-oa-${base64url(digest).replace(/[^A-Za-z0-9]/g, '').slice(0, 24)}`;
}

/** The provider's consent page for one round: the declaration's endpoint and scopes, the platform's own parameters. */
export function connectorOAuthAuthorizeUrl(
  oauth: ConnectorOAuth,
  round: { clientId: string; redirectUri: string; state: string; challenge: string },
): string {
  const url = new URL(oauth.authorizeUrl);
  for (const [k, v] of Object.entries(oauth.authorizeParams ?? {})) url.searchParams.set(k, v);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', round.clientId);
  url.searchParams.set('redirect_uri', round.redirectUri);
  if (oauth.scopes.length > 0) url.searchParams.set(oauth.scopeParam ?? 'scope', oauth.scopes.join(oauth.scopeDelimiter ?? ' '));
  url.searchParams.set('state', round.state);
  url.searchParams.set('code_challenge', round.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

/** A token request: the declared endpoint, the client authenticated as the declaration says, JSON asked for. */
export function connectorOAuthTokenRequest(
  oauth: ConnectorOAuth,
  client: Pick<ConnectorOAuthClient, 'clientId' | 'clientSecret'>,
  grant: { grant_type: 'authorization_code'; code: string; redirect_uri: string; code_verifier: string } | { grant_type: 'refresh_token'; refresh_token: string },
): Request {
  const body = new URLSearchParams(grant);
  const headers = new Headers({ accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' });
  if (oauth.clientAuth === 'basic') {
    headers.set('authorization', `Basic ${btoa(`${encodeURIComponent(client.clientId)}:${encodeURIComponent(client.clientSecret)}`)}`);
  } else {
    body.set('client_id', client.clientId);
    body.set('client_secret', client.clientSecret);
  }
  // A token endpoint that redirects is not followed: the request carries the client secret.
  return new Request(oauth.tokenUrl, { method: 'POST', headers, body, redirect: 'manual' });
}

/** What a token answer said: the credential to store, or the provider's error code. Never carries a value in an error. */
export type ConnectorOAuthTokenAnswer =
  | { ok: true; accessToken: string; refreshToken: string | null; accessExpiresAt: string | null; refreshExpiresAt: string | null; scopes: string[] | null }
  | { ok: false; error: string; lapsed: boolean };

const seconds = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(z.number().int().positive().max(10 * 365 * 86_400));
const tokenObject = z
  .object({
    access_token: z.string().min(1).max(8000),
    refresh_token: z.string().min(1).max(8000).optional(),
    expires_in: seconds.optional(),
    refresh_token_expires_in: seconds.optional(),
    scope: z.string().max(4000).optional(),
  })
  .passthrough();

/**
 * Read a token endpoint's answer. JSON, or a form-encoded body for a provider that ignores `Accept`.
 * An `error` field is an error whatever the status (some providers answer 200 with one); it lapses the
 * grant only when its code says the grant is gone ({@link CONNECTOR_OAUTH_LAPSED_ERRORS}).
 */
export async function readConnectorOAuthTokenAnswer(oauth: Pick<ConnectorOAuth, 'tokenPath'>, response: Response, nowMs: number): Promise<ConnectorOAuthTokenAnswer> {
  const text = await response.text();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = Object.fromEntries(new URLSearchParams(text));
  }
  const top = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  if (typeof top.error === 'string' && top.error.length > 0) {
    // Judged as the provider wrote it: only an exact code lapses the grant. The cleaned copy is for the log.
    const error = top.error.slice(0, 80).replace(/[^a-z0-9_.-]/gi, '') || 'unnamed_error';
    return { ok: false, error, lapsed: CONNECTOR_OAUTH_LAPSED_ERRORS.has(top.error) };
  }
  if (!response.ok) return { ok: false, error: `http_${response.status}`, lapsed: false };
  let nested: unknown = top;
  for (const key of oauth.tokenPath ?? []) nested = typeof nested === 'object' && nested !== null ? (nested as Record<string, unknown>)[key] : undefined;
  const parsed = tokenObject.safeParse(nested);
  const token = parsed.success ? parsed.data : tokenObject.safeParse(top).data;
  if (!token) return { ok: false, error: 'no_access_token', lapsed: false };
  const at = (s: number | undefined) => (s === undefined ? null : new Date(nowMs + s * 1000).toISOString());
  return {
    ok: true,
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? null,
    accessExpiresAt: at(token.expires_in),
    refreshExpiresAt: at(token.refresh_token_expires_in),
    scopes: token.scope ? token.scope.split(/[\s,]+/).filter(Boolean) : null,
  };
}

/**
 * The sealed credential a token answer stores: the access token under the declared field, the refresh
 * token and the access expiry under the platform's own keys. `previousRefresh` is kept when a refresh
 * answer issues no new one (a provider that does not rotate).
 */
export function connectorOAuthSecretOf(
  oauth: Pick<ConnectorOAuth, 'accessField'>,
  answer: Extract<ConnectorOAuthTokenAnswer, { ok: true }>,
  previousRefresh?: string,
): Record<string, string> {
  const refresh = answer.refreshToken ?? previousRefresh;
  return {
    [oauth.accessField]: answer.accessToken,
    ...(refresh ? { [CONNECTOR_OAUTH_REFRESH_KEY]: refresh } : {}),
    ...(answer.accessExpiresAt ? { [CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY]: answer.accessExpiresAt } : {}),
  };
}

/** Whether a stored credential's access token is due for a refresh at `nowMs`. One with no expiry never is. */
export function connectorOAuthAccessDue(secret: Readonly<Record<string, unknown>>, nowMs: number): boolean {
  const at = secret[CONNECTOR_OAUTH_ACCESS_EXPIRES_KEY];
  if (typeof at !== 'string') return false;
  const ms = Date.parse(at);
  return Number.isNaN(ms) || ms - CONNECTOR_OAUTH_REFRESH_SKEW_MS <= nowMs;
}

/** The refresh lease as the platform stores it. */
export const connectorOAuthRefreshLease = z.object({ until: z.number().int(), holder: z.string().min(1).max(64) }).strict();
export type ConnectorOAuthRefreshLease = z.infer<typeof connectorOAuthRefreshLease>;
