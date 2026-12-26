import type { Authenticator, LoginResult } from './store.js';

/**
 * Limits before sign-in: what any app puts round its `Authenticator` so a password is judged only
 * after the attempt is counted, and a stranger cannot try passwords as fast as the connections
 * they can open.
 *
 * Four keys, each a decaying count of failed attempts, each held at a ceiling so it recovers in a
 * bounded time however long it was hammered:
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
 * Every attempt is counted BEFORE the password is checked, in atomic steps of the store, and given
 * back on success: a burst of parallel attempts sees the counts its own members raised, rather than
 * all reading the same zero.
 *
 * Known pairs. A successful login marks its pair, kept `known.keepMs` from the last success. Only a
 * real login makes such a row, so a stranger cannot; a marked pair is judged by its own count alone,
 * never slowed by its source or network, so an office behind one address keeps working while
 * someone else there floods. A wrong password on it still counts and still refuses past the limit.
 *
 * What one place can make the store hold. The pair is judged first, and a pair already refused adds
 * nothing to its source or network: one client looping on an old password cannot saturate its
 * office; that takes many accounts failing. A source at its ceiling makes no new rows: its own row
 * and the rows its pairs and accounts already have are updated, and an attempt on a pair with no row
 * is refused (`throttled`, "try again later") rather than counted in a new one. So one source makes
 * at most `1 + 2 × (source ceiling − 1)` rows (79 by default) before it is at its ceiling. A /48 is
 * shared by many customers at some providers, so there a pair with no row is only slowed, never
 * refused, and no row is made for it or for a new source in it once the /48 is at its own, higher
 * ceiling: at most `1 + 3 × (network ceiling − 1)` rows (1,798 by default). Under a continuing
 * flood each decay period of the source (or the /48) lets one more attempt make rows. The cost of
 * the refusal falls on people who share the address of whoever filled it, have no recent success
 * there and no row of their own; from anywhere else they are not affected.
 */

/**
 * A decaying count kept by the app. Its table is the app's; this package keeps none.
 *
 * What the app must do: forget a row no later than its `expiresAt`, the moment its score decays to
 * 0, WITHOUT waiting for another attempt on that key, since a stranger's random names are never
 * tried twice. Keep `expires_at` beside each row, with an index on it and a sweep that deletes a
 * bounded number of expired rows each time it runs (an alarm, a scheduled pass), or use the store's
 * own expiry (a TTL). The rows alive are then bounded by the attempt rate, not by time.
 */
export interface AttemptStore {
  /**
   * For each change, in one step that is atomic per key across every connection and node: decay the
   * key's score by `(now - at) / decayMs` (not below 0). A key is present while its score is above 0
   * or its `knownUntil` is ahead of `now`; otherwise it counts as absent.
   * An absent key with `create: false` is left absent and answers null, and nothing is written.
   * Otherwise add `add`, hold the score between 0 and `ceiling`, set `knownUntil = now + markMs` when
   * `markMs` is given, keep it with `at = now` and `expiresAt = max(now + score × decayMs, knownUntil)`,
   * or forget it once neither holds it, and answer the score and whether it is known.
   */
  add(changes: readonly AttemptChange[], now: number): Promise<(AttemptRow | null)[]>;
}

export interface AttemptRow {
  score: number;
  /** Marked by a successful login, and the mark has not run out. */
  known: boolean;
}

export interface AttemptChange {
  key: string;
  add: number;
  decayMs: number;
  ceiling: number;
  /** Whether an absent key is made. */
  create: boolean;
  /** Marks the key known for this long from now: only a successful login sets it. */
  markMs?: number;
}

export interface SlowKey {
  /** Failures the key may hold before an attempt waits. */
  slowAfter: number;
  /** How long one failure takes to be forgotten. */
  decayMs: number;
  /** The most the key holds. Default: twice `slowAfter`. */
  ceiling?: number;
}

export interface LoginLimits {
  pair: { refuseAfter: number; decayMs: number };
  source: SlowKey;
  network: SlowKey;
  account: SlowKey;
  slow: { firstMs: number; maxMs: number };
  /** How long a successful login keeps its pair known. */
  known: { keepMs: number };
}

/**
 * A person mistyping is refused after five tries from one place and may try again a minute later;
 * a source or an account under attack costs each try up to 5 s, which fits three tries in the
 * 15 s a connection has to sign in.
 */
export const DEFAULT_LOGIN_LIMITS: LoginLimits = {
  pair: { refuseAfter: 5, decayMs: 60_000 },
  source: { slowAfter: 20, decayMs: 60_000 },
  // Higher than a source's, since a /48 holds many customers at some providers; decaying faster, so
  // it is back under its threshold about two hours after a flood stops.
  network: { slowAfter: 100, decayMs: 15_000, ceiling: 600 },
  account: { slowAfter: 20, decayMs: 5 * 60_000 },
  slow: { firstMs: 250, maxMs: 5_000 },
  known: { keepMs: 30 * 24 * 60 * 60_000 },
};

/** A key is held at twice its threshold unless it says otherwise, so it is back under the threshold that many decay periods after the last attempt. */
export const ceilingOf = (threshold: number): number => 2 * threshold;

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
  const ceiling = {
    pair: ceilingOf(limits.pair.refuseAfter),
    source: limits.source.ceiling ?? ceilingOf(limits.source.slowAfter),
    network: limits.network.ceiling ?? ceilingOf(limits.network.slowAfter),
    account: limits.account.ceiling ?? ceilingOf(limits.account.slowAfter),
  };
  return {
    async login(user, password, from): Promise<LoginResult> {
      const account = user.trim().toLowerCase();
      const { source, network } = sourceKeys(from.address);
      const [pairKey, sourceKey, accountKey, networkKey] = await Promise.all([
        digest(`pair\n${source}\n${account}`),
        digest(`source\n${source}`),
        digest(`account\n${account}`),
        network === null ? null : digest(`network\n${network}`),
      ]);
      const change = (which: 'pair' | 'source' | 'network' | 'account', key: string, add: number, create: boolean, markMs?: number): AttemptChange => ({
        key,
        add,
        create,
        ceiling: ceiling[which],
        decayMs: limits[which].decayMs,
        ...(markMs === undefined ? {} : { markMs }),
      });
      const one = async (c: AttemptChange) => (await o.store.add([c], now()))[0] ?? null;
      const refused: LoginResult = { ok: false, reason: 'throttled' };

      // The pair first: one already refused stays counted on itself, and adds nothing to its source or network.
      let pair = await one(change('pair', pairKey, 1, false));
      if (pair && pair.score > limits.pair.refuseAfter) return refused;
      const net = networkKey === null ? null : await one(change('network', networkKey, 1, true));
      const netFull = net !== null && net.score >= ceiling.network;
      // At its ceiling a /48 makes no row for a new source in it.
      const src = await one(change('source', sourceKey, 1, !netFull));
      const srcFull = src !== null && src.score >= ceiling.source;
      const known = pair?.known === true;
      if (pair === null) {
        // A pair with no row: refused at a source at its ceiling, only slowed in a /48 at its ceiling.
        if (srcFull) return refused;
        if (!netFull) {
          pair = await one(change('pair', pairKey, 1, true));
          if (pair && pair.score > limits.pair.refuseAfter) return refused;
        }
      }
      const acct = await one(change('account', accountKey, 1, known || !(srcFull || netFull)));
      const wait = Math.max(
        waitFor((acct?.score ?? 0) - 1, limits.account, limits.slow),
        known ? 0 : waitFor((src?.score ?? 0) - 1, limits.source, limits.slow),
        known || net === null ? 0 : waitFor(net.score - 1, limits.network, limits.slow),
      );
      if (wait > 0) await sleep(wait);
      const r = await inner.login(user, password, from);
      if (r.ok) {
        // The pair is marked known and its count starts again, as does the account's; the source and
        // its network keep what others did there.
        const all = -Number.MAX_SAFE_INTEGER;
        await o.store.add(
          [
            change('pair', pairKey, all, true, limits.known.keepMs),
            change('account', accountKey, all, false),
            change('source', sourceKey, -1, false),
            ...(networkKey === null ? [] : [change('network', networkKey, -1, false)]),
          ],
          now(),
        );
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

/**
 * An `AttemptStore` in memory, for tests and a single process: an app keeps its counts where every
 * node sees them. It keeps the store's rule as an app's table would: `sweep` forgets expired rows,
 * a bounded number at a time, with no attempt needed.
 */
export class MemoryAttemptStore implements AttemptStore {
  private readonly rows = new Map<string, { score: number; at: number; knownUntil: number; expiresAt: number }>();
  /** Rows written (made, changed or forgotten) so far, by key. */
  readonly writes = new Map<string, number>();

  async add(changes: readonly AttemptChange[], now: number): Promise<(AttemptRow | null)[]> {
    return changes.map(({ key, add, decayMs, ceiling, create, markMs }) => {
      const was = this.rows.get(key);
      const live = was !== undefined && was.expiresAt > now;
      const decayed = live ? Math.max(0, was.score - (now - was.at) / decayMs) : 0;
      const knownUntil = markMs !== undefined ? now + markMs : live ? was.knownUntil : 0;
      if (!create && decayed === 0 && !(live && was.knownUntil > now)) {
        if (was) this.rows.delete(key);
        return null;
      }
      const score = Math.min(ceiling, Math.max(0, decayed + add));
      const expiresAt = Math.max(now + score * decayMs, knownUntil);
      if (expiresAt <= now) this.rows.delete(key);
      else this.rows.set(key, { score, at: now, knownUntil, expiresAt });
      this.writes.set(key, (this.writes.get(key) ?? 0) + 1);
      return { score, known: knownUntil > now };
    });
  }

  /** Forgets up to `max` rows whose time has passed; answers how many. */
  sweep(now: number, max = 1000): number {
    let n = 0;
    for (const [key, row] of this.rows) {
      if (n >= max) break;
      if (row.expiresAt <= now) {
        this.rows.delete(key);
        n++;
      }
    }
    return n;
  }

  get size(): number {
    return this.rows.size;
  }
}
