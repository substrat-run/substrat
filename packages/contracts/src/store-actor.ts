/**
 * The person a store call acts for, and the rule a driver ties a session to it by (K-67, #3567).
 *
 * **The person actor.** A store cannot verify a person's token: a driver has no network (D-70), and
 * a token changes from call to call. So the router verifies the token once and signs a stable,
 * pseudonymous id on the store envelope's version 2 actor line: `person:<kid>:<hmac hex>`, where the
 * hex is HMAC-SHA-256 over the issuer and the `sub`, joined by `\n`, keyed with the platform's actor
 * key, and `<kid>` names that key in K-52's key id form (eleven characters of canonical base64url,
 * 8 bytes). The same person at the same app gets the same actor in every store while the key is the
 * same, and the actor holds no address even where an issuer uses one as a `sub`. The router computes
 * it to sign a call, and the control plane computes it again to find a person's actor when the person
 * is erased, so both call {@link storePersonActor}. A store and a driver never hold the key.
 *
 * **The session rule.** A driver that keeps a session ties it to the actor on first use and refuses
 * a different actor on it ({@link storeSessionActorVerdict}). The actor is what the store entry hands
 * the driver on `SCOPE_STORE_ACTOR_HEADER`, which is always the signed line: a version 1 call carries
 * none, and matches no bound session. The Python twin of the rule is in the Python counter driver
 * (`packages/store-entry-python/src/driver_counter/store.py`); both are held to the same cases.
 *
 * Imports only `./scope-store-envelope.js`, which imports nothing, so a driver can bundle this alone.
 */
import { base64UrlToBytes, bytesToBase64Url, scopeStoreActorAdmits } from './scope-store-envelope.js';

/** The fewest bytes an actor key may have. An HMAC-SHA-256 key shorter than its output weakens it. */
export const STORE_ACTOR_KEY_MIN_BYTES = 32;

/** An actor key that cannot be used. The message never carries the key. */
export class StoreActorKeyError extends Error {
  override readonly name = 'StoreActorKeyError';
}

/** The label the key id is hashed under, so it is never the digest of the bare key. */
const KID_LABEL = 'substrat store actor key\n';

function copyBytes(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function keyBytes(key: string): Uint8Array {
  const bytes = base64UrlToBytes(key.trim());
  if (!bytes) throw new StoreActorKeyError('the store actor key is not base64url');
  if (bytes.length < STORE_ACTOR_KEY_MIN_BYTES) {
    throw new StoreActorKeyError(`the store actor key has ${bytes.length} bytes, fewer than ${STORE_ACTOR_KEY_MIN_BYTES}`);
  }
  return bytes;
}

/**
 * The key id a person actor names: base64url of the first 8 bytes of SHA-256 over a fixed label and
 * the raw key. K-52's form, so it reads like every other key id in a store envelope. Throws
 * {@link StoreActorKeyError} on a key that is not base64url of at least 32 bytes.
 */
export async function storeActorKeyId(key: string): Promise<string> {
  const raw = keyBytes(key);
  const label = new TextEncoder().encode(KID_LABEL);
  const input = new Uint8Array(label.length + raw.length);
  input.set(label);
  input.set(raw, label.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', copyBytes(input)));
  return bytesToBase64Url(digest.slice(0, 8));
}

/**
 * `person:<kid>:<hmac hex>` for the person `sub` at `issuer`, under the actor key `key` (K-67). Call
 * it only with an issuer and a `sub` read from a token that was verified against that issuer: the
 * actor is what a store trusts, and it cannot check it. Throws on an unusable key, an empty issuer or
 * `sub`, or an issuer holding a newline (the separator, so no two pairs join to the same bytes).
 */
export async function storePersonActor(key: string, issuer: string, sub: string): Promise<`person:${string}`> {
  if (issuer.length === 0 || sub.length === 0) throw new Error('a person actor needs an issuer and a sub');
  if (issuer.includes('\n')) throw new Error('an issuer holds no newline');
  const kid = await storeActorKeyId(key);
  const hmacKey = await crypto.subtle.importKey('raw', copyBytes(keyBytes(key)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, copyBytes(new TextEncoder().encode(`${issuer}\n${sub}`))));
  const actor = `person:${kid}:${[...mac].map((b) => b.toString(16).padStart(2, '0')).join('')}` as const;
  // The envelope's own rule, so a value this returns is always one a version 2 caller line carries.
  if (!scopeStoreActorAdmits('caller', actor)) throw new Error('a person actor did not take the envelope form');
  return actor;
}

/** The most actor keys a control plane holds at once: the newest, and the older ones a session may still be bound under. */
export const STORE_ACTOR_KEYS_MAX = 8;

/**
 * The actor keys a control plane holds (K-67), newest first, from a comma-separated setting. The
 * router signs with the newest alone; the control plane keeps every older key until no session bound
 * under it remains, so an erasure still finds the actors made with it. Throws
 * {@link StoreActorKeyError} on an empty list, a key that is not base64url of at least 32 bytes, two
 * keys with one key id, or more than {@link STORE_ACTOR_KEYS_MAX}. The message never carries a key.
 */
export async function storeActorKeysFrom(setting: string): Promise<string[]> {
  const keys = setting
    .split(',')
    .map((key) => key.trim())
    .filter((key) => key.length > 0);
  if (keys.length === 0) throw new StoreActorKeyError('the store actor key list is empty');
  if (keys.length > STORE_ACTOR_KEYS_MAX) throw new StoreActorKeyError(`the store actor key list has more than ${STORE_ACTOR_KEYS_MAX} keys`);
  const kids = await Promise.all(keys.map((key) => storeActorKeyId(key)));
  if (new Set(kids).size !== kids.length) throw new StoreActorKeyError('the store actor key list names one key twice');
  return keys;
}

/**
 * The person `sub` at `issuer` under every key of `keys`, one actor per key, in key order: what an
 * erasure looks for in a store, since a session bound under an older key still carries that key's
 * actor. Throws as {@link storePersonActor} does.
 */
export async function storePersonActors(keys: readonly string[], issuer: string, sub: string): Promise<`person:${string}`[]> {
  return Promise.all(keys.map((key) => storePersonActor(key, issuer, sub)));
}

/**
 * What a driver does with a session for a call's actor (K-67):
 *
 * - `bind`: the session is bound to no actor and the call names one. Bind it to that actor, then serve.
 * - `admit`: the call's actor is the one the session is bound to, or the session is bound to none and
 *   the call names none (a version 1 call on a session no actor owns). Serve.
 * - `refuse`: the session is bound to an actor and the call names another, or none. A version 1 call
 *   carries no actor, so it cannot resume, read or commit a session an actor is bound to.
 *
 * `bound` is what the driver stored for the session, `actor` the value of `SCOPE_STORE_ACTOR_HEADER`
 * on the request the entry built. An empty string counts as none on both sides.
 */
export type StoreSessionVerdict = 'bind' | 'admit' | 'refuse';

export function storeSessionActorVerdict(bound: string | null | undefined, actor: string | null | undefined): StoreSessionVerdict {
  const owner = bound ? bound : undefined;
  const caller = actor ? actor : undefined;
  if (owner === undefined) return caller === undefined ? 'admit' : 'bind';
  return caller === owner ? 'admit' : 'refuse';
}

/**
 * The code a driver may answer a refused session with, at {@link STORE_SESSION_OTHER_ACTOR_STATUS}.
 * A driver's own code, not the platform's (no `substrat.` prefix), so it reaches the app as
 * `storeCode`. Neither counter driver says which actor holds the session, and no driver should.
 */
export const STORE_SESSION_OTHER_ACTOR_CODE = 'session.other_actor';
export const STORE_SESSION_OTHER_ACTOR_STATUS = 403;
