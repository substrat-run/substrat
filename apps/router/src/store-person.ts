import { createRemoteJWKSet, customFetch, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { StoreActorKeyError, storePersonActor } from '@substrat-run/contracts';

/**
 * K-67: the person a store call is made for, verified here and signed as `person:<kid>:<hmac hex>`.
 *
 * The app's worker presents the person's token with the call (`storeCallRequest.onBehalf`): the
 * access token the issuer gave the app for the person's session there. This module verifies it
 * against the issuer the platform records for that app and tenant, checks that it was issued to the
 * app's own client and has not expired, and answers the pseudonymous actor (`storePersonActor` in
 * contracts). The caller strips the token before the store is called.
 *
 * **Where the issuer comes from.** The router's setting `STORE_PERSON_ISSUERS`, a JSON object from
 * `<tenant id>:<app slug>` to `{ issuer, clientId }`, the same exact-pair form the control plane's
 * snapshot selector uses. It is set nowhere, so the platform records no issuer for any app, and by
 * K-67 a call carrying a token is refused while a call without one is made as `app`, as before. The
 * directory recording an app's sign-in issuer, which K-67 names as the source, is not built: an
 * install's issuer lives in its scope's `substrat:auth` today, which the router cannot read.
 *
 * Never turns a token into `app`: every failure is a refusal (`refused`), or `unavailable` when the
 * issuer could not be reached, which retrying may fix. Nothing here logs a token or a claim.
 */

/** What the platform records for one app's sign-in at one tenant. */
export interface RecordedIssuer {
  readonly issuer: string;
  readonly clientId: string;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type PersonActorOutcome =
  | { readonly ok: true; readonly actor: `person:${string}` }
  | { readonly ok: false; readonly kind: 'refused' | 'unavailable'; readonly message: string };

/** The algorithms an issuer may sign an access token with. Never `none`, never HMAC. */
const ALGORITHMS = ['RS256', 'PS256', 'ES256', 'EdDSA'];
/** How long a discovered key set is kept before the issuer is asked again. */
const KEYS_TTL_MS = 10 * 60_000;
/** One minute of clock skew either way, as the store envelope's own window allows. */
const CLOCK_TOLERANCE_SECONDS = 60;

/**
 * The recorded issuer for `<tenantId>:<app>`, or undefined. A setting that does not parse, or an
 * entry that is not two non-empty strings with an https (or loopback http) issuer, records nothing:
 * the call is then refused if it carries a token, which is the fail-closed reading.
 */
export function recordedIssuerOf(setting: string | undefined, tenantId: string, app: string): RecordedIssuer | undefined {
  if (!setting?.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(setting);
  } catch {
    console.warn('store person: STORE_PERSON_ISSUERS is not JSON, so no app has a recorded issuer');
    return undefined;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const key = `${tenantId}:${app}`;
  if (!Object.hasOwn(parsed, key)) return undefined;
  const entry: unknown = (parsed as Record<string, unknown>)[key];
  if (entry === null || typeof entry !== 'object') return undefined;
  const { issuer, clientId } = entry as { issuer?: unknown; clientId?: unknown };
  if (typeof issuer !== 'string' || typeof clientId !== 'string' || clientId.length === 0 || !allowedIssuer(issuer)) return undefined;
  return { issuer, clientId };
}

function allowedIssuer(issuer: string): boolean {
  try {
    const url = new URL(issuer);
    if (url.search || url.hash || url.username || url.password) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]');
  } catch {
    return false;
  }
}

/** Key sets per fetch and issuer, so a test's fetch never reads production's cache. */
const KEY_SETS = new WeakMap<FetchLike, Map<string, { keys: Promise<JWTVerifyGetKey>; until: number }>>();

function keysFor(issuer: string, fetcher: FetchLike, now: number): Promise<JWTVerifyGetKey> {
  let byIssuer = KEY_SETS.get(fetcher);
  if (!byIssuer) KEY_SETS.set(fetcher, (byIssuer = new Map()));
  const held = byIssuer.get(issuer);
  if (held && held.until > now) return held.keys;
  const keys = (async (): Promise<JWTVerifyGetKey> => {
    const discoveryUrl = `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`;
    const response = await fetcher(discoveryUrl, { redirect: 'manual', headers: { accept: 'application/json' } });
    if (!response.ok) throw new IssuerUnavailable(`discovery answered ${response.status}`);
    const document = (await response.json().catch(() => null)) as { issuer?: unknown; jwks_uri?: unknown } | null;
    // The discovered issuer is the recorded one, and its keys are on its own origin.
    if (document?.issuer !== issuer || typeof document.jwks_uri !== 'string') throw new IssuerUnavailable('discovery does not name this issuer and its keys');
    const jwksUri = new URL(document.jwks_uri);
    if (jwksUri.origin !== new URL(issuer).origin) throw new IssuerUnavailable('the issuer keeps its keys on another origin');
    return createRemoteJWKSet(jwksUri, { [customFetch]: (url: string, init: RequestInit) => fetcher(url, { ...init, redirect: 'manual' }) });
  })();
  byIssuer.set(issuer, { keys, until: now + KEYS_TTL_MS });
  // A failure is not kept: the next call asks again.
  keys.catch(() => {
    if (byIssuer.get(issuer)?.keys === keys) byIssuer.delete(issuer);
  });
  return keys;
}

class IssuerUnavailable extends Error {}

/**
 * Whether the token was issued to the app's own client: every authorized party it names (`azp`,
 * `client_id`) is the client, or, naming none, its one audience is. The rule vertical-auth's bearer
 * door holds an app's own token to.
 */
function issuedToClient(payload: JWTPayload, clientId: string): boolean {
  const parties = [payload['azp'], payload['client_id']].filter((v): v is string => typeof v === 'string');
  if (parties.length > 0) return parties.every((p) => p === clientId);
  const aud = typeof payload.aud === 'string' ? [payload.aud] : Array.isArray(payload.aud) ? payload.aud : [];
  return aud.length === 1 && aud[0] === clientId;
}

/** Errors that say the token is not good, as opposed to the issuer not answering. */
const TOKEN_ERRORS = [
  errors.JWTExpired,
  errors.JWTClaimValidationFailed,
  errors.JWTInvalid,
  errors.JWSInvalid,
  errors.JWSSignatureVerificationFailed,
  errors.JWKSNoMatchingKey,
  errors.JWKSMultipleMatchingKeys,
  errors.JOSEAlgNotAllowed,
  errors.JOSENotSupported,
];

/**
 * Verify `token` against `recorded` and answer its person's actor under `actorKey`. `fetcher` is the
 * runtime's fetch in the worker; a test hands in an issuer of its own.
 */
export async function verifiedPersonActor(
  token: string,
  recorded: RecordedIssuer,
  actorKey: string,
  fetcher: FetchLike,
  now: number = Date.now(),
): Promise<PersonActorOutcome> {
  let payload: JWTPayload;
  try {
    const keys = await keysFor(recorded.issuer, fetcher, now);
    ({ payload } = await jwtVerify(token, keys, {
      issuer: recorded.issuer,
      algorithms: ALGORITHMS,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      currentDate: new Date(now),
      requiredClaims: ['exp', 'sub'],
    }));
  } catch (error) {
    if (TOKEN_ERRORS.some((kind) => error instanceof kind)) {
      return { ok: false, kind: 'refused', message: 'store call refused: the person token did not verify against the issuer this app signs in at' };
    }
    return { ok: false, kind: 'unavailable', message: 'the issuer this app signs in at could not be reached to verify the person' };
  }
  // A delegation (an `act`, or the exchange's assertion) is not the app's own token for the person.
  if (payload['act'] !== undefined || payload['substrat_delegation'] !== undefined || !issuedToClient(payload, recorded.clientId)) {
    return { ok: false, kind: 'refused', message: "store call refused: the person token was not issued to this app's own client" };
  }
  const sub = payload.sub;
  if (typeof sub !== 'string' || sub.length === 0) {
    return { ok: false, kind: 'refused', message: 'store call refused: the person token names no subject' };
  }
  try {
    return { ok: true, actor: await storePersonActor(actorKey, recorded.issuer, sub) };
  } catch (error) {
    if (!(error instanceof StoreActorKeyError)) throw error;
    // Set but unusable. The message names the field, never the key.
    console.warn(`store person: the actor key is set but unusable (${error.message})`);
    return { ok: false, kind: 'unavailable', message: 'this router is not configured to name a person to a scope store' };
  }
}
