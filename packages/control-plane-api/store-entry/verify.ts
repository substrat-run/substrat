/**
 * The check every store entry makes on a call before any driver code runs (#2289, #2290). The
 * TypeScript entry imports it, and the Python entry imports the same function bundled as
 * `STORE_VERIFIER_MODULE`, so the two entries share one verifier and no parser of their own.
 *
 * It reads the script name and both audiences' key lists from the env the upload bound, and
 * runs contracts' `verifyScopeStoreCall`: RFC scope-stores §10.3 checks 1–4, in that function's
 * fixed order. The object binding (check 5) needs the object's id, so each entry makes it itself.
 */
import {
  SCOPE_STORE_ACTOR_HEADER,
  SCOPE_STORE_ENVELOPE_WINDOW_SECONDS,
  SCOPE_STORE_ENVELOPE_HEADER,
  SCOPE_STORE_SIGNATURE_HEADER,
  STORE_CALL_MAX_BYTES,
  scopeStoreEnvelopeFresh,
  scopeStorePublicKeysFrom,
  verifyScopeStoreCall,
  type ScopeStoreEnvelope,
} from '@substrat-run/contracts/scope-store-envelope';
import { STORE_CALLER_KEYS_VAR, STORE_ENVELOPE_MIN_VAR, STORE_PLATFORM_KEYS_VAR, STORE_SCRIPT_VAR } from './names.js';

export { storeFenceWipeBody, storeObjectFence } from './fence.js';

/**
 * A call the entry refuses: answer `status` with `message`. The entry's own refusals are plain text,
 * outside the store envelope (#2815): a caller reads them as a bad envelope. The router and the control
 * plane refuse an oversize body before they sign it, so the 413 here is the entry holding its own limit,
 * not the refusal a vertical sees. The fence's 410 and 503 (`fence.ts`) are the exception: they say what
 * the store object is, gone or draining, so they are the store envelope's error, named by `contentType`.
 */
export interface StoreCallRefusal {
  readonly ok: false;
  readonly status: 401 | 410 | 413 | 503;
  readonly message: string;
  readonly contentType?: string;
}

/** What the entry does with a call: hand it on, or answer `status` with `message`. */
export type StoreCallVerdict = { readonly ok: true; readonly envelope: ScopeStoreEnvelope } | StoreCallRefusal;

/** A call whose body is over `STORE_CALL_MAX_BYTES`. */
const tooLarge: StoreCallRefusal = { ok: false, status: 413, message: `payload too large: at most ${STORE_CALL_MAX_BYTES} bytes` };

/** The refusal for a declared `Content-Length` over the limit, or undefined. Reads no body. */
export function storeCallDeclaredRefusal(headers: { get(name: string): string | null }): StoreCallRefusal | undefined {
  const declared = headers.get('content-length');
  // A value that is not a plain count says nothing: the body read decides.
  return declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > STORE_CALL_MAX_BYTES ? tooLarge : undefined;
}

/** The body as bytes, read to at most `STORE_CALL_MAX_BYTES`: a stream that goes past it is cancelled and refused. */
async function boundedBody(body: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null): Promise<Uint8Array | StoreCallRefusal> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    total += value.byteLength;
    if (total > STORE_CALL_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return tooLarge;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** A call the entry admitted: the envelope, and the body as the bytes it was verified from. */
export type VerifiedStoreCall =
  | { readonly ok: true; readonly envelope: ScopeStoreEnvelope; readonly body: ArrayBuffer }
  | StoreCallRefusal;

/**
 * The one read of a store call (#2811). A declared `Content-Length` over `STORE_CALL_MAX_BYTES` is
 * refused before the body is read. Otherwise the body is read once, counting bytes, so a missing or
 * false length is refused at the limit and not after the rest has been read. It is verified as the
 * text those bytes decode to under a strict UTF-8 decode that keeps a BOM (invalid UTF-8 is refused
 * 401 as a digest mismatch), so the digest covers exactly the bytes handed on
 * (`body`, an `ArrayBuffer` of exactly its length), so no entry makes a string for the driver and
 * the Python entry keeps the body in JavaScript.
 */
export async function verifiedStoreCall(
  request: { readonly headers: { get(name: string): string | null }; readonly body: Parameters<typeof boundedBody>[0] },
  env: Record<string, unknown>,
): Promise<VerifiedStoreCall> {
  const declared = storeCallDeclaredRefusal(request.headers);
  if (declared) return declared;
  const bytes = await boundedBody(request.body);
  if (!(bytes instanceof Uint8Array)) return bytes;
  // Strict, and the BOM kept as U+FEFF: the digest is over the text, the driver gets the bytes, so
  // the two must be the same bytes. A lenient decode would verify a BOM-prefixed body, or one with
  // an invalid sequence, under the signature of the canonical body while the driver read other bytes.
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { ok: false, status: 401, message: 'unauthorized: digest' };
  }
  const verdict = await storeCallVerdict(request.headers, text, env);
  return verdict.ok ? { ok: true, envelope: verdict.envelope, body: bytes.buffer as ArrayBuffer } : verdict;
}

/**
 * The headers of the request an entry builds for its driver: the body's content type and, for a
 * version 2 call, the signed actor on `SCOPE_STORE_ACTOR_HEADER` (K-67). Both entries build the
 * driver's request from these alone and copy no header of the caller's, so a driver reads an actor
 * only as a verified envelope put it. A version 1 call has none: a driver that ties a session to an
 * actor treats that as matching no bound session.
 */
export function storeDriverHeaders(envelope: Pick<ScopeStoreEnvelope, 'actor'>): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (envelope.actor !== undefined) headers[SCOPE_STORE_ACTOR_HEADER] = envelope.actor;
  return headers;
}

/** The prefix of every key the entry keeps in an object's KV storage: one per nonce it has spent. */
const STORE_NONCE_KEY_PREFIX = 'substrat.store-nonce/';

/** At most this many expired nonces are forgotten per call, so a call's write stays bounded. */
const STORE_NONCE_PRUNE_BATCH = 64;

/** The slice of a SQLite-backed object's storage the nonce memory uses: its synchronous KV. */
export interface StoreNonceStorage {
  readonly kv: {
    get(key: string): unknown;
    put(key: string, value: unknown): void;
    delete(key: string): boolean;
    list(options: { prefix?: string; end?: string; limit?: number }): Iterable<[string, unknown]>;
  };
}

/** The key a nonce is kept under: its issue time first, zero-padded, so expired keys sort first. */
const nonceKey = (iat: number) => `${STORE_NONCE_KEY_PREFIX}${String(iat).padStart(15, '0')}/`;

/**
 * Spends a verified envelope's nonce in the object it addressed (K-59): true the first time, false
 * for the same envelope again, and false for one no longer fresh at this object's clock. A key is
 * kept while its envelope is fresh. After that the freshness check refuses a replay by itself, so
 * the key is forgotten, a bounded batch per call. Judging freshness again here, at the clock the
 * forgetting uses, is what keeps a key from being forgotten while its envelope is still admitted.
 * Synchronous, so the check and the write are one step that no other call interleaves.
 *
 * It lives in the object's KV storage rather than in a SQL table, so it is none of the tables a driver
 * creates, exports or wipes by name. A wipe that clears the object's whole storage forgets the
 * nonces too, as it forgets everything else.
 */
export function spendStoreNonce(storage: StoreNonceStorage, envelope: Pick<ScopeStoreEnvelope, 'iat' | 'nonce'>, nowSeconds: number): boolean {
  const { kv } = storage;
  const expired = nonceKey(nowSeconds - SCOPE_STORE_ENVELOPE_WINDOW_SECONDS);
  for (const [key] of kv.list({ prefix: STORE_NONCE_KEY_PREFIX, end: expired, limit: STORE_NONCE_PRUNE_BATCH })) kv.delete(key);
  if (!scopeStoreEnvelopeFresh(envelope.iat, nowSeconds)) return false;
  const key = `${nonceKey(envelope.iat)}${envelope.nonce}`;
  if (kv.get(key) !== undefined) return false;
  kv.put(key, 1);
  return true;
}

/** The refusal for an envelope this object has already admitted once. */
export const spentNonce: StoreCallRefusal = { ok: false, status: 401, message: 'unauthorized: nonce' };

/**
 * The verdict on one call. `body` is the request body, read once by the entry, and the same
 * string the driver is handed. A store this upload did not configure refuses everything with
 * 503, so it never reads as the caller's fault. A store uploaded with `STORE_ENVELOPE_MIN_VAR`
 * at `2` refuses a version 1 envelope with 401 `unauthorized: version` (K-67).
 */
export async function storeCallVerdict(
  headers: { get(name: string): string | null },
  body: string,
  env: Record<string, unknown>,
): Promise<StoreCallVerdict> {
  const script = env[STORE_SCRIPT_VAR];
  let keys;
  try {
    if (typeof script !== 'string' || script.length === 0) throw new Error('no script name');
    keys = scopeStorePublicKeysFrom({
      caller: String(env[STORE_CALLER_KEYS_VAR] ?? ''),
      platform: String(env[STORE_PLATFORM_KEYS_VAR] ?? ''),
    });
  } catch {
    return { ok: false, status: 503, message: 'this store script is not configured' };
  }
  const verdict = await verifyScopeStoreCall({
    envelope: headers.get(SCOPE_STORE_ENVELOPE_HEADER),
    signature: headers.get(SCOPE_STORE_SIGNATURE_HEADER),
    body,
    keys,
    script,
    nowSeconds: Math.floor(Date.now() / 1000),
  });
  if (!verdict.ok) return { ok: false, status: 401, message: `unauthorized: ${verdict.refusal}` };
  // K-67: once every signer writes version 2, the upload binds the minimum and a validly signed
  // version 1 envelope is refused here, before any driver code runs. Only exactly `2` is read as
  // a minimum, so an unbound or malformed value keeps admitting both versions.
  if (env[STORE_ENVELOPE_MIN_VAR] === '2' && verdict.envelope.v < 2) return { ok: false, status: 401, message: 'unauthorized: version' };
  return verdict;
}
