/**
 * Opening a file kept at the customer's own storage (#4315, `docs/rfc/source-item-presign.md` §4.12).
 *
 *   GET <path with :entityId>            e.g. /api/documents/:entityId/open
 *   GET <path with :entityId>?disposition=inline
 *
 * The route is named by the APP's entity, never the provider's item id. It runs the app's minting
 * operation as the signed-in person (which checks the declared key on that entity and mints a read
 * proof, `ctx.sourceItems.mintRead`), hands the proof to the platform (`presignSourceItem`), which
 * redeems it, asks the connector to sign and judges the link, and answers `302 Location: <link>` with
 * `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. The link is never put in a page.
 *
 * Refused before anything is minted, so no audit row is written and no cap is spent:
 * - a bearer token (`Authorization`): the route takes a browser session only, never a token an agent
 *   or a script holds (403, `source_link_delegation`);
 * - a cross-site request: `Sec-Fetch-Site` must be `same-origin` or `none` (a typed or bookmarked
 *   address), or any page the person visits could load the route as an `<img>` and write audit rows
 *   in their name (403, `source_open_cross_site`). A browser that sends no `Sec-Fetch-Site` must
 *   present a one-use token the app's page embeds (`?t=`, {@link mintSourceOpenToken}), bound to the
 *   session and the entity, good for a minute, spent once.
 *
 * A person who may not read the entity gets 404, as for a missing one.
 */
import type { Context, Env, Hono } from 'hono';
import {
  PROBLEM_CONTENT_TYPE,
  SOURCE_READ_REASON,
  substratError,
  errorCodeOf,
  isSubstratError,
  type ScopeId,
  type SourceItemPresignRequest,
  type SourceItemPresignResult,
  type SourceReadProof,
  type TenantId,
} from '@substrat-run/contracts';
import { presignSourceItem, ConnectionRequestError, type ConnectionReadAccess } from './connections.js';
import { problemFor, withRequestIdMember } from './errors.js';
import { reaching } from './platform-reach.js';

type Awaitable<T> = T | Promise<T>;

/** The signed-in person the route acts for: their scope door and the session the request carries. */
export interface SourceOpenPerson {
  tenantId: TenantId;
  scopeId: ScopeId;
  /** An identifier of the browser session (not its secret is fine): a one-use token is bound to it. */
  sessionId: string;
  invoke<O>(operation: string, input: unknown): Promise<O>;
}

/** Where a one-use token's nonce is spent: true the first time a nonce is claimed, false after. */
export interface SpentTokens {
  /** Claim `nonce` until `until` (epoch ms), after which the token has expired anyway. */
  claim(nonce: string, until: number): Promise<boolean>;
}

export interface SourceItemOpenOptions<E extends Env = Env> {
  /** The route's path. Must name `:entityId`, the app's entity, never the item. */
  path: string;
  /** The signed-in person from the browser session, or null (401). Never from a bearer token. */
  person: (c: Context<E>) => Awaitable<SourceOpenPerson | null>;
  /** The app's operation that checks the key and mints: handed `{ entityId, inline }`, answers the proof. */
  operation: string;
  /** How the worker reaches the platform (`CONTROL_PLANE_URL`). Not needed with `relay`. */
  access?: (c: Context<E>) => ConnectionReadAccess;
  /**
   * Where the link is signed, for routes that run in their facet, which have no network: the door's
   * `door.platform.presignSourceItem`. The platform holds the tenant and scope, so the request names neither.
   * Left out, it is asked from the worker with `access`, as always.
   */
  relay?: (c: Context<E>, request: Omit<SourceItemPresignRequest, 'tenantId' | 'scopeId'>) => Promise<SourceItemPresignResult>;
  /** The fallback for a browser that sends no `Sec-Fetch-Site`. Absent: such a request is refused. */
  oneUseTokens?: { key: string; spent: SpentTokens };
  /** Test seam for the clock (epoch ms). */
  now?: () => number;
}

/** How long a one-use token is good for, by default and at most. */
export const SOURCE_OPEN_TOKEN_TTL_SECONDS = 60;
export const SOURCE_OPEN_TOKEN_MAX_TTL_SECONDS = 300;
const TOKEN_PREFIX = 'sbot_';

const b64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (text: string): Uint8Array<ArrayBuffer> | null => {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  } catch {
    return null;
  }
};
const hmacKey = (key: string, usage: 'sign' | 'verify') =>
  crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
const sessionDigest = async (sessionId: string): Promise<string> =>
  b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sessionId)))).slice(0, 32);

interface TokenPayload {
  /** The session's digest: the token is good for this session only. */
  s: string;
  /** The app's entity id: the token opens this entity only. */
  e: string;
  /** Expiry, epoch seconds. */
  x: number;
  /** The nonce spent on use. */
  n: string;
}

/**
 * A one-use token for the open route, for the app's page to embed in its link (`?t=`) where a browser
 * sends no `Sec-Fetch-Site`. Bound to the session and the entity, good for `ttlSeconds` (60 by
 * default, 300 at most), spent on its first use. `key` is a secret the worker holds, never sent.
 */
export async function mintSourceOpenToken(input: {
  key: string;
  sessionId: string;
  entityId: string;
  ttlSeconds?: number;
  now?: number;
}): Promise<string> {
  const ttl = Math.min(Math.max(1, Math.floor(input.ttlSeconds ?? SOURCE_OPEN_TOKEN_TTL_SECONDS)), SOURCE_OPEN_TOKEN_MAX_TTL_SECONDS);
  const payload: TokenPayload = {
    s: await sessionDigest(input.sessionId),
    e: input.entityId,
    x: Math.floor((input.now ?? Date.now()) / 1000) + ttl,
    n: b64url(crypto.getRandomValues(new Uint8Array(16))),
  };
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(input.key, 'sign'), new TextEncoder().encode(body)));
  return `${TOKEN_PREFIX}${body}.${b64url(mac)}`;
}

/** Whether `token` is a live token for this session and entity, spending it if so. Every failure is false. */
export async function takeSourceOpenToken(
  token: string,
  expect: { key: string; spent: SpentTokens; sessionId: string; entityId: string; now?: number },
): Promise<boolean> {
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 2048) return false;
  const [body, macText, extra] = token.slice(TOKEN_PREFIX.length).split('.');
  if (body === undefined || macText === undefined || extra !== undefined) return false;
  const mac = unb64url(macText);
  if (!mac || mac.length !== 32) return false;
  const verified = await crypto.subtle.verify('HMAC', await hmacKey(expect.key, 'verify'), mac, new TextEncoder().encode(body));
  if (!verified) return false;
  const raw = unb64url(body);
  if (!raw) return false;
  let payload: TokenPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(raw)) as TokenPayload;
  } catch {
    return false;
  }
  const nowSeconds = Math.floor((expect.now ?? Date.now()) / 1000);
  if (typeof payload.x !== 'number' || payload.x <= nowSeconds || payload.x - nowSeconds > SOURCE_OPEN_TOKEN_MAX_TTL_SECONDS) return false;
  if (payload.e !== expect.entityId || payload.s !== (await sessionDigest(expect.sessionId))) return false;
  if (typeof payload.n !== 'string' || payload.n.length < 16) return false;
  return expect.spent.claim(payload.n, payload.x * 1000);
}

const ENTITY_ID_MAX = 256;
const ADMITTED_FETCH_SITES = new Set(['same-origin', 'none']);

/** The path a problem names: the route with its entity id left out. */
const instanceOf = (c: Context): string => c.req.path.replace(/\/[^/]+(\/[^/]*)?$/, '/…$1');

/** Mount the open route (§4.12). */
export function mountSourceItemOpen<E extends Env>(app: Hono<E>, options: SourceItemOpenOptions<E>): void {
  if (!options.path.includes(':entityId')) {
    throw new Error(`mountSourceItemOpen: the path '${options.path}' names no :entityId — the route is named by the app's entity`);
  }
  if (options.relay === undefined && options.access === undefined) {
    throw new Error('mountSourceItemOpen: name `relay` (routes that run in their facet, door.platform.presignSourceItem) or `access` (a worker, CONTROL_PLANE_URL) — the route has no way to reach the platform');
  }
  app.get(options.path, async (c) => {
    try {
      // A browser session only: a bearer token is what an agent or a script holds (§4.2).
      if (c.req.header('authorization') !== undefined) {
        throw substratError('forbidden', 'Opening a file takes a browser session, not a token.', { reason: SOURCE_READ_REASON.linkDelegation });
      }
      const entityId = c.req.param('entityId' as never) as unknown as string | undefined;
      if (!entityId || entityId.length > ENTITY_ID_MAX) throw substratError('not_found', 'No such file.');
      const site = c.req.header('sec-fetch-site');
      if (site !== undefined && !ADMITTED_FETCH_SITES.has(site)) {
        throw substratError('forbidden', 'A file is opened from this app, not from another site.', { reason: SOURCE_READ_REASON.openCrossSite });
      }
      const person = await options.person(c);
      if (!person) throw substratError('unauthenticated', 'Sign in to open this file.');
      if (site === undefined) {
        // No `Sec-Fetch-Site`: only a one-use token the app's own page embedded admits the request.
        const token = c.req.query('t');
        const tokens = options.oneUseTokens;
        const taken =
          token !== undefined &&
          tokens !== undefined &&
          (await takeSourceOpenToken(token, { ...tokens, sessionId: person.sessionId, entityId, now: options.now?.() }));
        if (!taken) {
          throw substratError('forbidden', 'A file is opened from this app, not from another site.', { reason: SOURCE_READ_REASON.openCrossSite });
        }
      }
      const inline = c.req.query('disposition') === 'inline';
      let proof: SourceReadProof;
      try {
        proof = await person.invoke<SourceReadProof>(options.operation, { entityId, inline });
      } catch (err) {
        // A person who may not read the entity is told what a missing one is told.
        const code = errorCodeOf(err);
        if (code === 'permission_denied' || code === 'not_found') throw substratError('not_found', 'No such file.');
        throw err;
      }
      const asked = { proof: proof.proof, connectionId: proof.connectionId, itemId: proof.itemId };
      const link = await reaching(async () => {
        if (options.relay === undefined) {
          const access = options.access?.(c) ?? ({ controlPlaneUrl: undefined } as unknown as ConnectionReadAccess);
          return presignSourceItem({ ...access, tenantId: person.tenantId, scopeId: person.scopeId, ...asked });
        }
        try {
          return await options.relay(c, asked);
        } catch (err) {
          // A refusal that crossed the door's handle, as the direct call raises it, so one rule answers both.
          if (!isSubstratError(err)) throw err;
          const { reason } = err.extensions as { reason?: unknown };
          throw new ConnectionRequestError('the platform refused the link', err.status, err.code, typeof reason === 'string' ? reason : undefined);
        }
      });
      return c.body(null, 302, { location: link.url, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    } catch (err) {
      // The platform's refusal is answered by its code alone, naming no link and no item.
      const answered = err instanceof ConnectionRequestError ? substratError(err.problemCode ?? 'unavailable', 'The file could not be opened.', err.problemReason === undefined ? undefined : { reason: err.problemReason }) : err;
      const { status, body } = problemFor(answered, instanceOf(c));
      return c.body(JSON.stringify(withRequestIdMember(body, c)), status, { 'content-type': PROBLEM_CONTENT_TYPE, 'cache-control': 'no-store' });
    }
  });
}
