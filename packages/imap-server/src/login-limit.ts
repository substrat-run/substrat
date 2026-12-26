import type { Authenticator, LoginResult } from './store.js';

/**
 * Limits before sign-in: what any app puts round its `Authenticator` so a password is judged only
 * after the attempt is counted, and a stranger cannot try passwords as fast as the connections
 * they can open.
 *
 * Four keys, each a decaying count of failed attempts:
 *   - the pair (source, account): past `pair.refuseAfter` the attempt is refused (`throttled`)
 *     without the password being checked. Only this key refuses, and it binds one source to one
 *     account, so a stranger elsewhere cannot lock the real user out.
 *   - the source, the network around it, and the account: each only SLOWS. Past its `slowAfter`,
 *     the attempt waits before the password is checked, doubling from `slow.firstMs` up to
 *     `slow.maxMs`, and is never refused, so the real user gets in at most `slow.maxMs` later.
 *
 * The source is `from.address`, the client's address as the bridge signed it (or the accepted
 * socket's peer): an IPv4 address as it is, an IPv6 address by its /64 (whoever holds a /64 holds
 * all of it), as the bridge's own admission keys it; the network is the /48 around a /64. The
 * account is the user name as typed, trimmed and lower-cased, so an unknown account is counted
 * and answered exactly as a wrong password is. Keys are stored as SHA-256 digests: the table
 * holds no user name or address.
 *
 * Every attempt is added to all four counts BEFORE the password is checked, in one atomic step of
 * the store, and given back on success: a burst of parallel attempts sees the counts its own
 * members raised, rather than all reading the same zero.
 */

/** A decaying count kept by the app. Its table is the app's; this package keeps none. */
export interface AttemptStore {
  /**
   * For each change, in one step that is atomic per key across every connection and node: decay the
   * key's score by `(now - at) / decayMs` (not below 0), add `add` (not below 0), keep it with
   * `at = now`, and return the score after. A score that reaches 0 may be forgotten.
   */
  add(changes: readonly AttemptChange[], now: number): Promise<number[]>;
}

export interface AttemptChange {
  key: string;
  add: number;
  decayMs: number;
}

export interface SlowKey {
  /** Failures the key may hold before an attempt waits. */
  slowAfter: number;
  /** How long one failure takes to be forgotten. */
  decayMs: number;
}

export interface LoginLimits {
  pair: { refuseAfter: number; decayMs: number };
  source: SlowKey;
  network: SlowKey;
  account: SlowKey;
  slow: { firstMs: number; maxMs: number };
}

/**
 * A person mistyping is refused after five tries from one place and may try again a minute later;
 * a source or an account under attack costs each try up to 5 s, which fits three tries in the
 * 15 s a connection has to sign in.
 */
export const DEFAULT_LOGIN_LIMITS: LoginLimits = {
  pair: { refuseAfter: 5, decayMs: 60_000 },
  source: { slowAfter: 20, decayMs: 60_000 },
  network: { slowAfter: 100, decayMs: 60_000 },
  account: { slowAfter: 20, decayMs: 5 * 60_000 },
  slow: { firstMs: 250, maxMs: 5_000 },
};

export interface LoginLimiterOptions {
  store: AttemptStore;
  limits?: Partial<LoginLimits>;
  /** Milliseconds since the epoch. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * The limit keys of an address: the source (IPv4, or IPv6 by /64) and, for IPv6, the /48 around it.
 */
export function sourceKeys(address: string): { source: string; network: string | null } {
  const a = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (mapped) return { source: mapped[1]!, network: null };
  if (!a.includes(':')) return { source: a, network: null };
  const [head = '', tail] = a.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  const prefix = (n: number) =>
    groups
      .slice(0, n)
      .map((g) => (parseInt(g, 16) || 0).toString(16))
      .join(':');
  return { source: `${prefix(4)}::/64`, network: `${prefix(3)}::/48` };
}

const enc = new TextEncoder();
async function digest(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** How long an attempt waits for a key holding `failures` before it: nothing up to `slowAfter`, then doubling. */
function waitFor(failures: number, key: SlowKey, slow: LoginLimits['slow']): number {
  const over = failures - key.slowAfter;
  return over <= 0 ? 0 : Math.min(slow.maxMs, slow.firstMs * 2 ** Math.min(over - 1, 30));
}

/** Wraps `inner` so every attempt is counted and judged before `inner` sees the password. */
export function limitLogins(inner: Authenticator, o: LoginLimiterOptions): Authenticator {
  const limits = { ...DEFAULT_LOGIN_LIMITS, ...o.limits };
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return {
    async login(user, password, from): Promise<LoginResult> {
      const account = user.trim().toLowerCase();
      const { source, network } = sourceKeys(from.address);
      const keys = await Promise.all([
        digest(`pair\n${source}\n${account}`),
        digest(`source\n${source}`),
        digest(`account\n${account}`),
        network === null ? null : digest(`network\n${network}`),
      ]);
      const decay = [limits.pair.decayMs, limits.source.decayMs, limits.account.decayMs, limits.network.decayMs];
      const changes = (add: (i: number) => number): AttemptChange[] =>
        keys.flatMap((key, i) => (key === null ? [] : [{ key, add: add(i), decayMs: decay[i]! }]));
      const [pair = 0, src = 0, acct = 0, net = 0] = await o.store.add(changes(() => 1), now());
      // A refused attempt stays counted, so a client retrying in a loop stays refused until it stops.
      if (pair > limits.pair.refuseAfter) return { ok: false, reason: 'throttled' };
      const wait = Math.max(
        waitFor(src - 1, limits.source, limits.slow),
        waitFor(acct - 1, limits.account, limits.slow),
        network === null ? 0 : waitFor(net - 1, limits.network, limits.slow),
      );
      if (wait > 0) await sleep(wait);
      const r = await inner.login(user, password, from);
      if (r.ok) {
        // The pair and the account start again; the source and its network keep what others did there.
        await o.store.add(changes((i) => (i === 0 || i === 2 ? -Number.MAX_SAFE_INTEGER : -1)), now());
        return r;
      }
      return r.reason === 'throttled' ? r : { ok: false, reason: 'invalid' };
    },
  };
}

/**
 * An `Authenticator` that costs the same for an unknown account as for a wrong password: `verify`
 * runs exactly once either way, against `decoy` when the user is unknown, and the answer is the
 * same `invalid`.
 */
export function passwordAuthenticator<Stored>(o: {
  find(user: string): Promise<{ account: string; stored: Stored } | null>;
  verify(password: string, stored: Stored): Promise<boolean>;
  /** A stored value no password matches, made like a real one, so checking it costs what a real check costs. */
  decoy: Stored;
}): Authenticator {
  return {
    async login(user, password): Promise<LoginResult> {
      const found = await o.find(user);
      const match = await o.verify(password, found ? found.stored : o.decoy);
      return found && match ? { ok: true, account: found.account } : { ok: false, reason: 'invalid' };
    },
  };
}

/** An `AttemptStore` in memory, for tests and a single process: an app keeps its counts where every node sees them. */
export class MemoryAttemptStore implements AttemptStore {
  private readonly scores = new Map<string, { score: number; at: number }>();

  async add(changes: readonly AttemptChange[], now: number): Promise<number[]> {
    return changes.map(({ key, add, decayMs }) => {
      const was = this.scores.get(key);
      const decayed = was ? Math.max(0, was.score - (now - was.at) / decayMs) : 0;
      const score = Math.max(0, decayed + add);
      if (score === 0) this.scores.delete(key);
      else this.scores.set(key, { score, at: now });
      return score;
    });
  }

  get size(): number {
    return this.scores.size;
  }
}
