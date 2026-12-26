/**
 * What the bridge and the app agree on: the signed upgrade, and the frames on the WebSocket.
 * Shared by the bridge (signs) and the trial backend (verifies). Web Crypto only, so the same
 * code runs in workerd and on Cloudflare. docs/rfc/region-tcp-bridge.md §4 and §6.
 */

export const SIGNATURE_VERSION = 'substrat-tcp-bridge/v1';

/** How far the app lets a bridge's clock be from its own, in milliseconds. */
export const MAX_SKEW_MS = 60_000;

/** The largest data frame either side sends. */
export const MAX_FRAME = 64 * 1024;

/** Bytes a side may have sent and not yet been credited for. */
export const WINDOW = 256 * 1024;

/** The ping text frame and the reply the app's Durable Object sets as its auto-response. */
export const PING = '{"t":"ping"}';
export const PONG = '{"t":"pong"}';

/**
 * Control frames. Data is always a binary frame. `auth` goes app to bridge, once a connection has
 * signed in: it carries nothing, and moves the connection out of the share the bridge limits for
 * connections not yet signed in (RFC §7). The app sends it only when the upgrade offered it
 * (`x-bridge-features`), so there is no deploy order; a frame a side does not know is ignored.
 */
export type Control =
  | { t: 'credit'; n: number }
  | { t: 'eof' }
  | { t: 'drain' }
  | { t: 'auth' }
  /** A frame this version does not know: ignored and counted, so a later addition needs no deploy order. */
  | { t: 'unknown' }
  | { t: 'ping' }
  | { t: 'pong' };

/** What the bridge offers the app on every upgrade. */
export const OFFERED_FEATURES = 'auth';

export const HEADER = {
  keyId: 'x-bridge-key-id',
  timestamp: 'x-bridge-timestamp',
  connection: 'x-bridge-connection',
  listener: 'x-bridge-listener',
  client: 'x-bridge-client',
  signature: 'x-bridge-signature',
  /** Comma list of what the app may send beyond the basics. Not signed: it only offers. */
  features: 'x-bridge-features',
} as const;

export interface Claim {
  keyId: string;
  /** Milliseconds since the epoch, as the bridge's clock read it. */
  timestamp: number;
  /** 32 lowercase hex digits, fresh per connection. */
  connection: string;
  listener: string;
  /** The URL the bridge opened, which the app compares with its own. */
  target: string;
  /** `address:port` of the mail client, as the accepted socket reported it. */
  client: string;
}

/** The exact bytes that are signed. Every field is free of newlines, which `parseClaim` checks. */
export function canonical(c: Claim): string {
  return [SIGNATURE_VERSION, c.keyId, String(c.timestamp), c.connection, c.listener, c.target, c.client].join('\n');
}

const enc = new TextEncoder();

function b64url(bytes: ArrayBuffer): string {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function importSigningKey(jwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', jwk, { name: 'Ed25519' }, false, ['sign']);
}

export function importVerifyKey(jwk: JsonWebKey): Promise<CryptoKey> {
  const { kty, crv, x } = jwk;
  return crypto.subtle.importKey('jwk', { kty, crv, x }, { name: 'Ed25519' }, false, ['verify']);
}

/** The headers the bridge adds to its upgrade request. */
export async function signClaim(c: Claim, key: CryptoKey): Promise<Record<string, string>> {
  const sig = await crypto.subtle.sign({ name: 'Ed25519' }, key, enc.encode(canonical(c)));
  return {
    [HEADER.keyId]: c.keyId,
    [HEADER.timestamp]: String(c.timestamp),
    [HEADER.connection]: c.connection,
    [HEADER.listener]: c.listener,
    [HEADER.client]: c.client,
    [HEADER.signature]: b64url(sig),
  };
}

export type Verdict = { ok: true; claim: Claim } | { ok: false; reason: string };

/**
 * The app's check of an upgrade request. `target` is the URL the app expects to be called on,
 * `keys` its list of bridge public keys by id, `now` its clock.
 */
export async function verifyClaim(
  headers: Headers,
  target: string,
  keys: ReadonlyMap<string, CryptoKey>,
  now: number,
): Promise<Verdict> {
  const get = (h: string) => headers.get(h) ?? '';
  const keyId = get(HEADER.keyId);
  // Digits only: the canonical string is rebuilt from the number, so any other spelling of it
  // would verify against a signature over the plain digits.
  const rawTimestamp = get(HEADER.timestamp);
  if (!/^\d{1,16}$/.test(rawTimestamp)) return { ok: false, reason: 'malformed' };
  const timestamp = Number(rawTimestamp);
  const claim: Claim = {
    keyId,
    timestamp,
    connection: get(HEADER.connection),
    listener: get(HEADER.listener),
    target,
    client: get(HEADER.client),
  };
  for (const v of Object.values(claim)) {
    if (typeof v === 'string' && (v === '' || v.includes('\n'))) return { ok: false, reason: 'malformed' };
  }
  if (!/^[0-9a-f]{32}$/.test(claim.connection)) return { ok: false, reason: 'malformed' };
  if (!Number.isSafeInteger(timestamp)) return { ok: false, reason: 'malformed' };
  if (Math.abs(now - timestamp) > MAX_SKEW_MS) return { ok: false, reason: 'stale' };
  const key = keys.get(keyId);
  if (!key) return { ok: false, reason: 'unknown key' };
  let sig: Uint8Array<ArrayBuffer>;
  try {
    sig = unb64url(get(HEADER.signature));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  const good = await crypto.subtle.verify({ name: 'Ed25519' }, key, sig, enc.encode(canonical(claim)));
  return good ? { ok: true, claim } : { ok: false, reason: 'bad signature' };
}

export function parseControl(text: string): Control | null {
  try {
    const v = JSON.parse(text) as { t?: unknown; n?: unknown };
    switch (v.t) {
      case 'credit':
        return typeof v.n === 'number' && Number.isSafeInteger(v.n) && v.n > 0 ? { t: 'credit', n: v.n } : null;
      case 'eof':
      case 'drain':
      case 'auth':
      case 'ping':
      case 'pong':
        return { t: v.t };
      default:
        // Valid JSON naming a frame this version does not know: ignored, not an error.
        return typeof v.t === 'string' ? { t: 'unknown' } : null;
    }
  } catch {
    return null;
  }
}
