/**
 * The trial's settings. The app is off unless every one is present and well formed, so a missing
 * or mangled value is the same as the switch being off: no route, no session. Clearing or changing
 * any one of them ends the trial, and changing the password's hash ends every session signed in
 * with the old one (`accountOf`).
 */
export interface BridgeKey {
  keyId: string;
  jwk: { kty: 'OKP'; crv: 'Ed25519'; x: string };
}

export interface Settings {
  /** The URL the bridge is configured to call, exactly as it signs it. */
  url: string;
  /** Its path: the one route the app answers. */
  path: string;
  keys: BridgeKey[];
  /** The mail account's name, the user name a client types. */
  user: string;
  /** Hex SHA-256 of the app password, lower case. */
  hash: string;
}

export const SETTING = {
  switch: 'IMAP_TRIAL',
  url: 'IMAP_URL',
  keys: 'IMAP_BRIDGE_KEYS',
  user: 'IMAP_ACCOUNT',
  hash: 'IMAP_PASSWORD_SHA256',
} as const;

const USER = /^[A-Za-z0-9._@+-]{1,64}$/;
const HASH = /^[0-9a-fA-F]{64}$/;
const BASE64URL = /^[A-Za-z0-9_-]{43}$/;

let cached: { raw: string; keys: BridgeKey[] | null } | undefined;

function parseKeys(raw: string): BridgeKey[] | null {
  if (cached?.raw === raw) return cached.keys;
  let keys: BridgeKey[] | null = null;
  try {
    const list: unknown = JSON.parse(raw);
    if (Array.isArray(list) && list.length > 0 && list.length <= 10) {
      const ok = list.every((k: unknown) => {
        const e = k as { keyId?: unknown; jwk?: { kty?: unknown; crv?: unknown; x?: unknown } } | null;
        return typeof e?.keyId === 'string' && e.keyId.length > 0 && e.jwk?.kty === 'OKP' && e.jwk.crv === 'Ed25519' && typeof e.jwk.x === 'string' && BASE64URL.test(e.jwk.x);
      });
      if (ok) keys = (list as BridgeKey[]).map((k) => ({ keyId: k.keyId, jwk: { kty: 'OKP', crv: 'Ed25519', x: k.jwk.x } }));
    }
  } catch {
    keys = null;
  }
  cached = { raw, keys };
  return keys;
}

/** The settings, or null when the trial is off: the switch is not `on`, or any value is missing or not what it should be. */
export function readSettings(env: Record<string, unknown>): Settings | null {
  const text = (name: string): string | null => {
    const v = env[name];
    return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
  };
  if (text(SETTING.switch) !== 'on') return null;
  const url = text(SETTING.url);
  const rawKeys = text(SETTING.keys);
  const user = text(SETTING.user);
  const hash = text(SETTING.hash);
  if (!url || !rawKeys || !user || !hash) return null;
  if (!USER.test(user) || !HASH.test(hash)) return null;
  let path: string;
  try {
    const u = new URL(url);
    // The hop from the bridge carries the LOGIN password: https, or http to this machine only (the tests').
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
    if ((u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) || u.search !== '' || u.hash !== '' || u.pathname === '/') return null;
    path = u.pathname;
  } catch {
    return null;
  }
  const keys = parseKeys(rawKeys);
  if (!keys) return null;
  return { url, path, keys, user, hash: hash.toLowerCase() };
}

/**
 * The account a session is signed in as: the user name and the start of the password's hash. A session
 * keeps it, so when the hash is changed the session's account is no longer the current one and the
 * session is closed at its next check. Only that much of the hash is ever kept in a session's state.
 */
export const accountOf = (s: Settings): string => `${s.user}#${s.hash.slice(0, 12)}`;
