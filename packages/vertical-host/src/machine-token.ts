import { MACHINE_CLIENT_CONFIG_KEY, machineClientDelivery } from '@substrat-run/contracts';

/**
 * An app's MACHINE client, used (#3134, part 3).
 *
 * The platform registers one machine client per app at the app's own team auth-server and delivers
 * its credentials to the app as `substrat:machine` (part 2), into the same per-scope config store as
 * `substrat:auth`. This is the app's end: read that entry, and get a `client_credentials` token for
 * one of the issuer's machine APIs — SCIM at `{issuer}/scim/v2`, the Management API at
 * `{issuer}/api/v2/` ({@link machineAudiences}).
 *
 * ## Where the secret may go
 *
 * To the token endpoint of the issuer the entry RECORDS, and nowhere else:
 *
 *   - the issuer is `https` (or `http` on a loopback name, for the local stand-in), with no user,
 *     query or fragment;
 *   - an audience on any other origin is refused before anything is sent;
 *   - the token endpoint is read from the issuer's own discovery document, which must name the same
 *     issuer, and is refused unless it is on the issuer's origin;
 *   - no redirect is followed, from discovery or from the token endpoint, so a `3xx` cannot carry the
 *     credentials to another host.
 *
 * Nothing here writes a log line, and no error quotes the entry, a response body, a transport error
 * or a token: an issuer's refusal is named by its status and its OAuth `error` code alone. The
 * object answered carries the issuer, the client id and the scopes; the secret stays in a closure.
 *
 * ## How long a token is kept
 *
 * Until {@link MACHINE_TOKEN_REFRESH_MARGIN_MS} before it expires, per client and audience, in a
 * {@link MachineTokenCache} (by default one per isolate). A token whose answer states no expiry, or
 * one shorter than the margin, is not kept. A delivery with a new secret (a rotation) never gets a
 * token the old secret was given. Concurrent callers share one request.
 *
 * ## Local development
 *
 * {@link machineIssuerStandIn} is an issuer in a function: it answers discovery and the token
 * endpoint for one client it delivers, so an app's own code path runs unchanged with no hosted
 * issuer. Pass its `config` and `fetch` where the hosted app passes its delivered config and the
 * runtime's fetch.
 */

/** How long before its expiry a token stops being answered from the cache. */
export const MACHINE_TOKEN_REFRESH_MARGIN_MS = 60_000;

/** A `fetch` as the runtime's own is typed. The default calls the global in place. */
export type MachineFetch = (input: string, init: RequestInit) => Promise<Response>;

const runtimeFetch: MachineFetch = (input, init) => globalThis.fetch(input, init);

/**
 * A refusal, with the status an app's route would answer: `503` no usable machine client was
 * delivered, `400` the app asked for an audience the issuer does not serve, `502` the issuer did
 * not give a token.
 */
export class MachineTokenError extends Error {
  constructor(
    readonly status: 400 | 502 | 503,
    message: string,
  ) {
    super(message);
    this.name = 'MachineTokenError';
  }
}

/** The audiences of the issuer's machine APIs, as the issuer registers them. */
export function machineAudiences(issuer: string): { scim: string; management: string } {
  const base = issuer.replace(/\/+$/, '');
  return { scim: `${base}/scim/v2`, management: `${base}/api/v2/` };
}

/** Tokens kept per client and audience, and the requests in flight. One per isolate by default. */
export class MachineTokenCache {
  readonly #kept = new Map<string, { secret: string; token: string; usableUntil: number }>();
  readonly #inFlight = new Map<string, { secret: string; token: Promise<string> }>();

  /** @internal */
  get(key: string, secret: string, now: number): string | undefined {
    const kept = this.#kept.get(key);
    if (kept && kept.secret === secret && now < kept.usableUntil) return kept.token;
    if (kept) this.#kept.delete(key);
    return undefined;
  }

  /** @internal */
  keep(key: string, secret: string, token: string, usableUntil: number): void {
    this.#kept.set(key, { secret, token, usableUntil });
  }

  /** @internal */
  once(key: string, secret: string, ask: () => Promise<string>): Promise<string> {
    const flying = this.#inFlight.get(key);
    if (flying && flying.secret === secret) return flying.token;
    const token = ask().finally(() => {
      if (this.#inFlight.get(key)?.token === token) this.#inFlight.delete(key);
    });
    this.#inFlight.set(key, { secret, token });
    return token;
  }
}

const isolateCache = new MachineTokenCache();

export interface MachineTokens {
  /** The issuer the client is registered at, as delivered. */
  readonly issuer: string;
  readonly clientId: string;
  /** The scopes the client held at delivery. The issuer re-checks them on every request. */
  readonly scopes: readonly string[];
  /** A bearer token for `audience`, which must be on the issuer's origin ({@link machineAudiences}). */
  token(audience: string): Promise<string>;
}

export interface MachineTokensOptions {
  /** The scope's delivered config map — `instanceAuthFor(...).config` — holding `substrat:machine`. */
  config: Readonly<Record<string, string>>;
  /** The fetch to reach the issuer with: the runtime's, or {@link machineIssuerStandIn}'s. */
  fetch?: MachineFetch;
  /** Milliseconds since the epoch; injected by a test. */
  now?: () => number;
  cache?: MachineTokenCache;
}

const LOOPBACK = (host: string) => host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]';

/** The delivered issuer as a URL the secret may be sent to, or null. */
function issuerUrlOf(issuer: string): URL | null {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    return null;
  }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK(url.hostname));
  if (!secure || url.username || url.password || url.search || url.hash) return null;
  return url;
}

/** The OAuth `error` code of a refusal, when it is one; never any other text of the body. */
async function oauthErrorOf(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body.error === 'string' && /^[a-z_]{1,64}$/.test(body.error) ? body.error : null;
  } catch {
    return null;
  }
}

/**
 * The app's machine client, from its delivered config. Throws {@link MachineTokenError} (503) when
 * no usable `substrat:machine` entry was delivered: none, cleared, unparseable, or naming an issuer
 * the secret may not be sent to.
 */
export function machineTokens(opts: MachineTokensOptions): MachineTokens {
  const none = (why: string) =>
    new MachineTokenError(503, `this app has no usable machine client (${why}): the platform delivers one as ${MACHINE_CLIENT_CONFIG_KEY} when the app declares substrat.issuerScopes`);
  const raw = opts.config[MACHINE_CLIENT_CONFIG_KEY];
  if (!raw) throw none('nothing was delivered');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw none('the delivered entry does not parse');
  }
  const entry = machineClientDelivery.safeParse(parsed);
  if (!entry.success) throw none('the delivered entry is not a machine client');
  const { clientId, clientSecret, scopes } = entry.data;
  const issuerUrl = issuerUrlOf(entry.data.issuer);
  if (!issuerUrl) throw none('the delivered issuer is not an https address the secret may be sent to');
  const issuer = entry.data.issuer.replace(/\/+$/, '');
  const fetch = opts.fetch ?? runtimeFetch;
  const now = opts.now ?? Date.now;
  const cache = opts.cache ?? isolateCache;
  const refused = (why: string) => new MachineTokenError(502, `the issuer ${issuer} gave the machine client no token (${why})`);

  const ask = async (audience: string): Promise<string> => {
    const reach = (url: string, init: RequestInit) => fetch(url, { ...init, redirect: 'manual' }).catch(() => {
      throw refused('it could not be reached');
    });
    const found = await reach(`${issuer}/.well-known/openid-configuration`, { method: 'GET', headers: { accept: 'application/json' } });
    if (found.status !== 200) throw refused(`its discovery document answered ${found.status}`);
    let doc: { issuer?: unknown; token_endpoint?: unknown };
    try {
      doc = (await found.json()) as typeof doc;
    } catch {
      throw refused('its discovery document is no JSON');
    }
    if (typeof doc.issuer !== 'string' || doc.issuer.replace(/\/+$/, '') !== issuer) throw refused('its discovery document names another issuer');
    let endpoint: URL;
    try {
      endpoint = new URL(String(doc.token_endpoint));
    } catch {
      throw refused('its discovery document names no token endpoint');
    }
    if (endpoint.origin !== issuerUrl.origin) throw refused('its token endpoint is on another origin, and the secret is sent to the issuer alone');

    const asked = await reach(endpoint.href, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        authorization: `Basic ${btoa(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`)}`,
      },
      body: new URLSearchParams({ grant_type: 'client_credentials', resource: audience }).toString(),
    });
    if (asked.status !== 200) {
      const code = asked.status >= 300 && asked.status < 400 ? null : await oauthErrorOf(asked);
      throw refused(`it answered ${asked.status}${code ? `, ${code}` : ''}`);
    }
    let body: { access_token?: unknown; token_type?: unknown; expires_in?: unknown };
    try {
      body = (await asked.json()) as typeof body;
    } catch {
      throw refused('it answered no token');
    }
    if (typeof body.access_token !== 'string' || !body.access_token || typeof body.token_type !== 'string' || body.token_type.toLowerCase() !== 'bearer') {
      throw refused('it answered no token');
    }
    const lifeMs = typeof body.expires_in === 'number' && Number.isFinite(body.expires_in) ? body.expires_in * 1000 : 0;
    if (lifeMs > MACHINE_TOKEN_REFRESH_MARGIN_MS) {
      cache.keep(keyOf(audience), clientSecret, body.access_token, now() + lifeMs - MACHINE_TOKEN_REFRESH_MARGIN_MS);
    }
    return body.access_token;
  };
  const keyOf = (audience: string) => `${issuer}\n${clientId}\n${audience}`;

  return {
    issuer,
    clientId,
    scopes,
    async token(audience: string): Promise<string> {
      let target: URL;
      try {
        target = new URL(audience);
      } catch {
        throw new MachineTokenError(400, 'a machine token is asked for an audience that is an address of the issuer, such as its SCIM base');
      }
      if (target.origin !== issuerUrl.origin) {
        throw new MachineTokenError(400, `a machine token is only for an audience of the issuer ${issuer}, never another origin`);
      }
      const kept = cache.get(keyOf(audience), clientSecret, now());
      if (kept) return kept;
      return cache.once(keyOf(audience), clientSecret, () => ask(audience));
    },
  };
}

/** One token the stand-in issued. */
export interface StandInToken {
  token: string;
  audience: string;
  scopes: string[];
}

/**
 * A local stand-in for the team auth-server's token endpoint (#3134, part 3): one machine client,
 * the delivered entry that names it, and a fetch that answers discovery and `client_credentials`
 * for it, as the hosted issuer does, refusing a wrong secret (`401 invalid_client`) and an audience
 * that is not on its origin (`400 invalid_target`). It serves no API of its own: an app's test
 * stubs the SCIM or Management call it makes with the token. Not for production: its secret is a
 * constant.
 */
export function machineIssuerStandIn(opts: { scopes: readonly string[]; issuer?: string; clientId?: string; expiresIn?: number }): {
  config: Record<string, string>;
  fetch: MachineFetch;
  issued(): StandInToken[];
} {
  const issuer = (opts.issuer ?? 'http://issuer.localhost').replace(/\/+$/, '');
  const origin = new URL(issuer).origin;
  const clientId = opts.clientId ?? 'local-machine-client';
  const clientSecret = 'local-machine-secret';
  const tokenEndpoint = `${issuer}/api/auth/oauth2/token`;
  const issued: StandInToken[] = [];
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch: MachineFetch = async (input, init) => {
    if (input === `${issuer}/.well-known/openid-configuration`) return answer({ issuer, token_endpoint: tokenEndpoint });
    if (input !== tokenEndpoint || init.method !== 'POST') return answer({ error: 'not_found' }, 404);
    const auth = new Headers(init.headers).get('authorization') ?? '';
    if (auth !== `Basic ${btoa(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`)}`) return answer({ error: 'invalid_client' }, 401);
    const form = new URLSearchParams(typeof init.body === 'string' ? init.body : '');
    if (form.get('grant_type') !== 'client_credentials') return answer({ error: 'unsupported_grant_type' }, 400);
    const audience = form.get('resource') ?? '';
    let target: URL | null = null;
    try {
      target = new URL(audience);
    } catch {
      target = null;
    }
    if (!target || target.origin !== origin) return answer({ error: 'invalid_target' }, 400);
    const token = `stand-in.${issued.length + 1}.${crypto.randomUUID()}`;
    issued.push({ token, audience, scopes: [...opts.scopes] });
    return answer({ access_token: token, token_type: 'Bearer', expires_in: opts.expiresIn ?? 300, scope: opts.scopes.join(' ') });
  };
  return {
    config: { [MACHINE_CLIENT_CONFIG_KEY]: JSON.stringify({ issuer, clientId, clientSecret, scopes: [...opts.scopes] }) },
    fetch,
    issued: () => issued.map((t) => ({ ...t, scopes: [...t.scopes] })),
  };
}
