/**
 * The signed state of a PLATFORM-MINTED provider consent round (connections.md §3.5.3).
 *
 * §3.5.1 settled how an OAuth connection is authorized: the act originates in-scope, a
 * signed state token carries the proof, and the host-side callback effects the write
 * stamped with the principal from that state. The dashboard's connect link is one
 * instance of it. This is the second: a tenant admin working inside a VERTICAL — a
 * bookkeeping bureau connecting a client company, with no dashboard account and no
 * reason to have one — presses Connect on the vertical's own screen, and the vertical's
 * operation is the permission-checked act.
 *
 * **Why an in-session claim carries no link row.** The dashboard's connect link is minted,
 * mailed, and clicked days later by someone else, so it is a row: single-use, revocable, and
 * dead when the minting admin loses access. A vertical-minted round is clicked in-session by
 * the person who just pressed the button, so the row would be state nobody reads. What
 * replaces it is the expiry — minutes, not a week — and the account leg of the connection
 * key: a replayed round re-consents the SAME company, which the store rotates in place
 * rather than duplicating (#1267). The consent code itself is single-use at the provider.
 * A vertical's MAILED link is the other case again, and carries a row: `linkId`, below.
 *
 * **Why here.** Two workers hold the halves — the control plane mints (it owns the
 * directory the vertical is re-derived from), the dashboard verifies (it owns the one
 * `redirect_uri` registered with the provider) — and a MAC that two deployments must agree
 * on is exactly the thing that must not be written twice. The mint lives in this package
 * and the dashboard already depends on it, so one copy here serves both. It needs no
 * kernel guarantee, which is why it left the kernel (#1978).
 *
 * Web Crypto only, so this file is testable in Node and runs unchanged in workerd.
 */

/** Thrown when a claim cannot be minted — never when one fails to verify (that is `null`). */
export class ConnectStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectStateError';
  }
}

/**
 * The purpose label, and the `:v2` is the key-derivation version. Signing key is
 * HKDF(CONNECT_STATE_KEY, info = this). `v1` derived it from a different input key; a `v1`
 * token verifies under nothing now, and the label moved with the input so that it never
 * could again, whatever value a deployment is given.
 */
export const CONNECT_STATE_PURPOSE = 'substrat-platform:connect-state:v2';

/**
 * The binding name the state's key is held under, on the two workers that sign and verify
 * it (the control plane and the dashboard). A pushed vertical is never given it and may not
 * declare it: the uploader refuses to inject it and the §4 sandbox check refuses a declared
 * binding of that name (`wfp.ts`, `deploy.ts`).
 */
export const CONNECT_STATE_KEY_NAME = 'CONNECT_STATE_KEY';

/** The shortest key accepted: 32 characters, as `secrets.mjs generate` writes 64 hex. */
export const CONNECT_STATE_KEY_MIN_LENGTH = 32;

/**
 * What a deployment holds for the state: its dedicated key, and the other secrets it holds,
 * which are read only to refuse a key set to the same value as one of them. Passed as one
 * object so that no caller can hand another secret in where the key belongs: a bare string
 * does not compile.
 */
export interface ConnectStateKeys {
  connectStateKey?: string | undefined;
  /** The platform secret. With `requirePlatformSecret`, its absence refuses the key. */
  platformSecret?: string | undefined;
  /** Every other secret this deployment holds; the key must equal none of them. */
  otherSecrets?: readonly (string | undefined)[];
  /**
   * Set when read from a worker's env: a deployment that cannot compare the key with the
   * platform secret cannot judge it, so it signs and verifies nothing.
   */
  requirePlatformSecret?: boolean;
}

/** The other secret bindings a platform worker may hold, each compared with the key. */
const OTHER_SECRET_BINDINGS = [
  'ROUTER_SECRET',
  'PUSH_TOKEN_SECRET',
  'TENANT_TOKEN_SECRET',
  'SERVICE_TOKEN',
  'CP_SERVICE_TOKEN',
  'SESSION_SECRET',
] as const;

type ConnectStateEnv = { CONNECT_STATE_KEY?: string | undefined; PLATFORM_SECRET?: string | undefined } & {
  [K in (typeof OTHER_SECRET_BINDINGS)[number]]?: string | undefined;
};

/**
 * A worker's env, read as what it holds for the state. The one place the binding names
 * become the keys object, so the control plane and the dashboard cannot read them apart.
 */
export function connectStateKeysOf(env: ConnectStateEnv): ConnectStateKeys {
  return {
    connectStateKey: env.CONNECT_STATE_KEY,
    platformSecret: env.PLATFORM_SECRET,
    otherSecrets: OTHER_SECRET_BINDINGS.map((name) => env[name]),
    requirePlatformSecret: true,
  };
}

/**
 * Why this deployment cannot sign or verify a state, or `null` when it can. Fails closed: an
 * unset key, a short one and one equal to another secret this deployment holds are each
 * refused, never replaced by another secret.
 */
export function connectStateKeyProblem(keys: ConnectStateKeys | undefined): string | null {
  const key = keys?.connectStateKey;
  if (!key) return `${CONNECT_STATE_KEY_NAME} is unset on this deployment`;
  if (key.length < CONNECT_STATE_KEY_MIN_LENGTH) {
    return `${CONNECT_STATE_KEY_NAME} is shorter than ${CONNECT_STATE_KEY_MIN_LENGTH} characters`;
  }
  if (keys?.requirePlatformSecret && !keys.platformSecret) {
    return `${CONNECT_STATE_KEY_NAME} cannot be checked on this deployment: PLATFORM_SECRET is unbound`;
  }
  if ([keys?.platformSecret, ...(keys?.otherSecrets ?? [])].some((other) => other && other === key)) {
    return `${CONNECT_STATE_KEY_NAME} must be a value of its own, not another platform secret's`;
  }
  return null;
}

/**
 * What a platform-minted consent round proves. Every field is decided by the control
 * plane from its own directory — never taken from the caller — except `subjectRef`,
 * which is opaque to the platform by design (see below).
 */
export interface ConnectStateClaim {
  /** The tenant the connection lands under. */
  tenantId: string;
  /**
   * The VERTICAL's scope. The callback upserts against this, and the connection store
   * re-derives the vertical from it a second time — so a claim cannot plant a
   * credential on a vertical other than the one that asked for the round.
   */
  scopeId: string;
  /** The vertical slug, as the directory had it at mint. Carried for the log, not for trust. */
  vertical: string;
  /** Provider slug (`fortnox`). */
  provider: string;
  /**
   * The tenant principal whose in-scope `ctx.check` authorized the round — stamped on
   * the connection as `createdBy`, exactly as §3.5.1 requires. Not a dashboard member.
   */
  principal: string;
  /** Where the browser is sent when the round settles; validated against the scope's own hostnames at mint. */
  returnUrl?: string;
  /**
   * The vertical's OWN name for what is being connected — its client row's id. Opaque to
   * the platform, which never parses, stores, or acts on it; it is echoed back on the
   * return so a bureau holding two hundred outstanding rounds can attribute the one that
   * just landed without waiting to match on an organisation number.
   */
  subjectRef?: string;
  /**
   * Set when the round is a MAILED link (connections.md §3.5.4): the platform-held row in
   * `_substrat_connect_links` that makes it single-use and revocable. The signature alone
   * cannot be withdrawn, and a link lives days — so the callback asks this row, consumes it
   * before storing, and refuses a round whose row is spent or revoked. Absent: an in-session
   * round, which lives minutes and has no row (above). `exp` is then the row's own expiry.
   */
  linkId?: string;
  /**
   * `'scope'` when the round ends in the named scope's OWN connection (#3410), bound to that scope
   * alone; absent for the tenant's, as every round was before. Decided at mint from a proven
   * caller's request, never by the callback: the control plane re-verifies this claim before it
   * stores anything as a scope's own. A mailed link (`linkId`) is always the tenant's.
   */
  owner?: 'scope';
  /**
   * #4806: the one connection this round may end in: it renews that connection, for the account it
   * already holds, and stores nothing otherwise. Set by the dashboard's reconnect of an app-defined
   * connector's lapsed sign-in (`connector-oauth-reconnect.ts`), whose round is the tenant's and never
   * a mailed link's.
   */
  renews?: string;
  /** Epoch ms. */
  exp: number;
}

// Web Crypto and the base64/text globals are present in Node >= 18, Workers and
// browsers alike. Declared locally, as the kernel's `secret-box.ts` does, because this file
// was written under the kernel's lib, which has no Web Crypto types.
interface CryptoKeyLike {
  readonly type: string;
}
declare const crypto: {
  subtle: {
    importKey(
      format: 'raw',
      keyData: Uint8Array,
      algorithm: string,
      extractable: boolean,
      usages: string[],
    ): Promise<CryptoKeyLike>;
    deriveKey(
      algorithm: { name: 'HKDF'; hash: 'SHA-256'; salt: Uint8Array; info: Uint8Array },
      baseKey: CryptoKeyLike,
      derived: { name: 'HMAC'; hash: 'SHA-256'; length: number },
      extractable: boolean,
      usages: string[],
    ): Promise<CryptoKeyLike>;
    sign(algorithm: 'HMAC', key: CryptoKeyLike, data: Uint8Array): Promise<ArrayBuffer>;
    verify(algorithm: 'HMAC', key: CryptoKeyLike, signature: Uint8Array, data: Uint8Array): Promise<boolean>;
  };
};
declare const TextEncoder: new () => { encode(input: string): Uint8Array };
declare const TextDecoder: new () => { decode(input: Uint8Array): string };
declare const btoa: (input: string) => string;
declare const atob: (input: string) => string;

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

const b64url = (bytes: Uint8Array): string => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const b64urlToBytes = (s: string): Uint8Array => {
  const padded = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
};

/** HKDF-SHA-256(ikm = the connect-state key, info = the purpose) → an HMAC-SHA-256 key. */
async function stateKey(secret: string): Promise<CryptoKeyLike> {
  const ikm = await crypto.subtle.importKey('raw', enc(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc('substrat-platform'), info: enc(CONNECT_STATE_PURPOSE) },
    ikm,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  );
}

/**
 * `<base64url(JSON claim)>.<base64url(HMAC)>`.
 *
 * Refuses a deployment whose key is unusable (`connectStateKeyProblem`) rather than signing
 * with anything else: an unset key is a failure, not a bypass.
 */
export async function signConnectState(keys: ConnectStateKeys, claim: ConnectStateClaim): Promise<string> {
  const problem = connectStateKeyProblem(keys);
  if (problem) throw new ConnectStateError(`cannot mint a connect state: ${problem}`);
  const body = b64url(enc(JSON.stringify(claim)));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await stateKey(keys.connectStateKey!), enc(body)));
  return `${body}.${b64url(sig)}`;
}

/**
 * The claim if the signature verifies under this deployment's connect-state key and `exp`
 * is still ahead of `now`; `null` for everything else — a forgery, a token minted under any
 * other key, an expired round, a malformed string. One `null` for every failure on
 * purpose: the caller renders one refusal, and a distinguishable error is an oracle.
 *
 * A deployment whose key is unusable verifies nothing (never throws): it has no rounds to
 * accept, and says so through `connectStateKeyProblem`, which is a fact about the deployment
 * rather than about the token.
 */
export async function verifyConnectState(
  keys: ConnectStateKeys | undefined,
  token: string,
  now: number,
): Promise<ConnectStateClaim | null> {
  if (connectStateKeyProblem(keys) || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify('HMAC', await stateKey(keys!.connectStateKey!), b64urlToBytes(sig), enc(body));
  } catch {
    return null;
  }
  if (!ok) return null;
  try {
    const claim = JSON.parse(new TextDecoder().decode(b64urlToBytes(body))) as ConnectStateClaim;
    if (typeof claim.exp !== 'number' || claim.exp <= now) return null;
    // A verified signature proves the platform minted it; it does not prove the shape,
    // and a claim missing one of these would reach the store as `undefined` — which is
    // how a credential lands under the wrong key rather than not at all.
    for (const field of ['tenantId', 'scopeId', 'vertical', 'provider', 'principal'] as const) {
      if (typeof claim[field] !== 'string' || !claim[field]) return null;
    }
    // A link round with a malformed row reference would read as an in-session round — the
    // one kind the callback spends nothing for — so it is refused, never downgraded.
    if (claim.linkId !== undefined && (typeof claim.linkId !== 'string' || !claim.linkId)) return null;
    // An owner other than the one this claim can carry, or a scope's own round on a mailed link
    // (which is the tenant's by construction), is a claim no mint wrote: refused, never read as the
    // tenant's round it would otherwise look like.
    if (claim.owner !== undefined && (claim.owner !== 'scope' || claim.linkId !== undefined)) return null;
    // A renewal whose target is malformed would read as a round that may make a connection, so it is
    // refused, never downgraded; so is one carrying what no renewal is minted with.
    if (claim.renews !== undefined && (typeof claim.renews !== 'string' || !claim.renews || claim.owner !== undefined || claim.linkId !== undefined)) return null;
    return claim;
  } catch {
    return null;
  }
}
