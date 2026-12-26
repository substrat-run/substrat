import type { Authenticator, LoginResult } from './store.js';

/**
 * Limits before sign-in: what any app puts round its `Authenticator` so a stranger cannot try
 * passwords as fast as the connections they can open, and the person whose account it is still
 * signs in.
 *
 * Four keys, each a decaying count of DECIDED failures (a password checked and found wrong), each
 * held at a ceiling so it recovers in a bounded time however long it was hammered. A success adds
 * nothing to any of them, and an attempt refused before its password is checked adds nothing either.
 *   - the pair (source, account) refuses (`throttled`) once it holds `pair.refuseAfter` failures,
 *     without the password being checked, until one of them has decayed. Its ceiling is that same
 *     number, so the pair is refused for at most `pair.decayMs` after its last checked failure: a person typing the right password
 *     once a minute after a refusal gets in within `2 × pair.decayMs` (2 minutes by default), and so
 *     does one whose stale client had retried for 30 minutes, counted from when it stops; while it
 *     goes on, it is given one check per `pair.decayMs`, like anyone else. A success clears the pair.
 *   - the source, the network around it, and the account only SLOW: past its `slowAfter`, an attempt
 *     waits before its password is checked, doubling from `slow.firstMs` up to `slow.maxMs`, and is
 *     never refused for it.
 *
 * Attempts in flight. A password being checked has not failed yet, so it is not counted; instead at
 * most `pair.inFlight` attempts on one pair are checked at once, each holding a reservation that
 * expires after `pair.holdMs` (so one left by a crashed process goes away). An attempt over that bound
 * waits, up to `pair.queueMs`, for one to finish, and is refused only if it is still waiting then.
 * So several devices signing in to one account at once all get in, and a parallel burst of wrong
 * passwords on one pair gets at most `pair.refuseAfter - 1 + pair.inFlight` checks.
 *
 * Known pairs. A successful login marks its pair, kept `known.keepMs` from the last success. Only a
 * real login makes that mark. A known pair is judged by its own count alone and is never slowed by
 * its source, its network or its account: an office behind one address keeps working while someone
 * else there floods, and the owner never pays for slowing a stranger caused on the account. A wrong
 * password on it still counts and still refuses.
 *
 * A stranger on the SAME address as the person (an office, a hotel, a carrier's shared address) is
 * the same source, so they reach the same pair: `pair.refuseAfter` wrong passwords refuse it for
 * about `pair.decayMs` after their last one, and keeping it refused costs them one checked password
 * per `pair.decayMs`. From any other address the person is not affected.
 *
 * What one place can make the store hold. A source at its ceiling makes no new rows: the rows it and
 * its pairs and accounts already have are updated, and an attempt on a pair with no row is refused
 * ("try again later"). So one source makes at most `1 + 2 × (source ceiling + attempts it has in
 * flight at once)` rows (81 by default, one attempt at a time) before it is at its ceiling. A /48 is
 * shared by many customers at some providers, so there a pair with no row is only slowed, never
 * refused, and no row is made for it or for a new source in it once the /48 is at its own, higher
 * ceiling: at most `1 + 3 × (network ceiling + attempts in flight)` rows (1,801 one at a time). Under
 * a continuing flood each decay period of the source (or the /48) lets one more attempt make rows,
 * and a refused attempt writes nothing.
 *
 * Refused attempts are not counted, so a client retrying with a stale password adds at most one
 * failure per `pair.decayMs` to its source, which forgets one per `source.decayMs`: it holds its
 * source near `pair.refuseAfter + 1` (6), under the 20 that starts slowing, so its colleagues wait
 * 0 ms.
 *
 * The source is `from.address`, the client's address as the bridge signed it (or the accepted
 * socket's peer): an IPv4 address as it is, an IPv6 address by its /64 (whoever holds a /64 holds all
 * of it), as the bridge's own admission keys it; the network is the /48 around a /64. The account is
 * the user name as typed, trimmed and lower-cased, so an unknown account is counted, slowed and
 * answered exactly as a wrong password is. Keys are stored as SHA-256 digests: the table holds no user
 * name or address.
 *
 * A store that throws, or answers anything but one well-formed row (or null) per change, refuses the
 * attempt as `unavailable`, even after a correct password: the handler answers it with a tagged
 * `NO [UNAVAILABLE]` and closes. Nothing is ever admitted on a store's error.
 */

/**
 * A decaying count kept by the app. Its table is the app's; this package keeps none.
 * `checkAttemptStore` holds an implementation to this contract.
 *
 * What the app must do:
 *   - forget a row no later than its `expiresAt`, WITHOUT waiting for another attempt on that key,
 *     since a stranger's random names are never tried twice: keep `expires_at` beside each row, with
 *     an index on it and a sweep that deletes a bounded number of expired rows each time it runs (an
 *     alarm, a scheduled pass), or use the store's own expiry (a TTL);
 *   - apply each call's changes atomically per key across every connection and node;
 *   - throw rather than guess: an error refuses the attempt (`unavailable`), never admits it.
 */
export interface AttemptStore {
  /**
   * For each change, in order, one row or null, in one step that is atomic per key:
   *   1. Decay: `score -= max(0, now - at) / decayMs`, not below 0. A clock behind `at` never raises it.
   *   2. A key is present while its score is above 0, its `knownUntil` is ahead of `now`, or it has a
   *      hold that has not expired. An absent key with `create: false` stays absent, answers null and
   *      is not written.
   *   3. `reset` sets the score to 0; then `add` is added and the score held between 0 and `ceiling`.
   *   4. `markMs` sets `knownUntil = now + markMs`.
   *   5. `release` drops the hold with that id; `hold` adds one, with `until = now + ttlMs`, only if
   *      fewer than `max` holds have not expired, and answers whether it did.
   *   6. The row is kept with `at = now` and `expiresAt` = the latest of `now + score × decayMs`,
   *      `knownUntil` and its holds' `until`, or forgotten once none is ahead of `now`.
   * A change that adds nothing and sets nothing need not be written: decay is a function of `at`.
   */
  add(changes: readonly AttemptChange[], now: number): Promise<(AttemptRow | null)[]>;
}

export interface AttemptChange {
  key: string;
  /** Failures to add (the limiter sends 0 or 1); the result is held between 0 and `ceiling` whatever is added. */
  add: number;
  decayMs: number;
  ceiling: number;
  /** Whether an absent key is made. */
  create: boolean;
  /** Sets the score to 0 before `add`. */
  reset?: boolean;
  /** Marks the key known for this long from now: only a successful login sets it. */
  markMs?: number;
  /** Takes a reservation, if fewer than `max` are held. */
  hold?: { id: string; ttlMs: number; max: number };
  /** Gives back the reservation with this id. */
  release?: string;
}

export interface AttemptRow {
  score: number;
  /** Marked by a successful login, and the mark has not run out. */
  known: boolean;
  /** Whether the change's `hold` was granted; false when it asked for none. */
  held: boolean;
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
  pair: {
    refuseAfter: number;
    decayMs: number;
    /** Attempts on one pair whose passwords are checked at once. */
    inFlight: number;
    /** How long a reservation lasts if nothing gives it back. */
    holdMs: number;
    /** How long an attempt over `inFlight` waits for a place before it is refused. */
    queueMs: number;
    /** How often a waiting attempt asks again. */
    pollMs: number;
  };
  source: SlowKey;
  network: SlowKey;
  account: SlowKey;
  slow: { firstMs: number; maxMs: number };
  /** How long a successful login keeps its pair known. */
  known: { keepMs: number };
}

/**
 * A person mistyping is refused after five checked tries from one place and may try again a minute
 * later; a source or an account under attack costs each try up to 5 s. A wait for a place (up to
 * 8 s) and the slowing (up to 5 s) together fit in the 15 s a connection has to sign in.
 */
export const DEFAULT_LOGIN_LIMITS: LoginLimits = {
  pair: { refuseAfter: 5, decayMs: 60_000, inFlight: 3, holdMs: 30_000, queueMs: 8_000, pollMs: 100 },
  source: { slowAfter: 20, decayMs: 60_000 },
  // Higher than a source's, since a /48 holds many customers at some providers; decaying faster, so
  // it is back under its threshold about two hours after a flood stops.
  network: { slowAfter: 100, decayMs: 15_000, ceiling: 600 },
  account: { slowAfter: 20, decayMs: 5 * 60_000 },
  slow: { firstMs: 250, maxMs: 5_000 },
  known: { keepMs: 30 * 24 * 60 * 60_000 },
};

/** A slowing key is held at twice its threshold unless it says otherwise; the pair at its own limit. */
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

function randomId(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** How long an attempt waits for a key holding `failures`: nothing up to `slowAfter`, then doubling. */
function waitFor(failures: number, key: SlowKey, slow: LoginLimits['slow']): number {
  const over = failures - key.slowAfter;
  return over <= 0 ? 0 : Math.min(slow.maxMs, slow.firstMs * 2 ** Math.min(over - 1, 30));
}

/** Asks the store and refuses anything but one well-formed row (or null) per change: it throws, and the attempt is `unavailable`. */
async function ask(store: AttemptStore, changes: AttemptChange[], now: number): Promise<(AttemptRow | null)[]> {
  const rows = await store.add(changes, now);
  if (!Array.isArray(rows) || rows.length !== changes.length) throw new Error('the store answered a different number of rows');
  rows.forEach((row, i) => {
    if (row === null) return;
    const c = changes[i]!;
    if (typeof row !== 'object' || !Number.isFinite(row.score) || row.score < 0 || row.score > c.ceiling) throw new Error('the store answered a score outside 0..ceiling');
    if (typeof row.known !== 'boolean' || typeof row.held !== 'boolean' || (row.held && !c.hold)) throw new Error('the store answered a malformed row');
  });
  return rows;
}

/**
 * Wraps `inner` so every attempt is judged before `inner` sees the password, and every failure is
 * counted once it is decided. A store error refuses the attempt as `unavailable`, even when the
 * password was right.
 */
export function limitLogins(inner: Authenticator, o: LoginLimiterOptions): Authenticator {
  const limits = { ...DEFAULT_LOGIN_LIMITS, ...o.limits };
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const ceiling = {
    pair: limits.pair.refuseAfter,
    source: limits.source.ceiling ?? ceilingOf(limits.source.slowAfter),
    network: limits.network.ceiling ?? ceilingOf(limits.network.slowAfter),
    account: limits.account.ceiling ?? ceilingOf(limits.account.slowAfter),
  };
  const decay = { pair: limits.pair.decayMs, source: limits.source.decayMs, network: limits.network.decayMs, account: limits.account.decayMs };
  const refused: LoginResult = { ok: false, reason: 'throttled' };

  async function attempt(user: string, password: string, from: { address: string; connection: string }): Promise<LoginResult> {
    const account = user.trim().toLowerCase();
    const { source, network } = sourceKeys(from.address);
    const [pairKey, sourceKey, accountKey, networkKey] = await Promise.all([
      digest(`pair\n${source}\n${account}`),
      digest(`source\n${source}`),
      digest(`account\n${account}`),
      network === null ? null : digest(`network\n${network}`),
    ]);
    const change = (which: keyof typeof ceiling, key: string, extra: Partial<AttemptChange> = {}): AttemptChange => ({
      key,
      add: 0,
      create: false,
      ceiling: ceiling[which],
      decayMs: decay[which],
      ...extra,
    });
    const id = randomId();
    const hold = { id, ttlMs: limits.pair.holdMs, max: limits.pair.inFlight };

    // The pair first: one already refused is refused here, adds nothing, and writes nothing.
    let [pair = null] = await ask(o.store, [change('pair', pairKey, { hold })], now());
    if (pair && pair.score > limits.pair.refuseAfter - 1) {
      if (pair.held) await ask(o.store, [change('pair', pairKey, { release: id })], now());
      return refused;
    }
    const rows = await ask(
      o.store,
      [change('source', sourceKey), change('account', accountKey), ...(networkKey === null ? [] : [change('network', networkKey)])],
      now(),
    );
    const [src = null, acct = null, net = null] = rows;
    const netFull = (net?.score ?? 0) >= ceiling.network;
    const srcFull = (src?.score ?? 0) >= ceiling.source;
    if (!pair) {
      // A pair with no row: refused at a source at its ceiling, only slowed in a /48 at its ceiling.
      if (srcFull) return refused;
      if (!netFull) [pair = null] = await ask(o.store, [change('pair', pairKey, { create: true, hold })], now());
    }
    // Over the bound of attempts in flight: wait for a place, judging the pair again each time.
    const queueEnds = now() + limits.pair.queueMs;
    while (pair && !pair.held) {
      if (pair.score > limits.pair.refuseAfter - 1 || now() >= queueEnds) return refused;
      await sleep(limits.pair.pollMs);
      [pair = null] = await ask(o.store, [change('pair', pairKey, { create: true, hold })], now());
    }
    if (pair && pair.score > limits.pair.refuseAfter - 1) {
      await ask(o.store, [change('pair', pairKey, { release: id })], now());
      return refused;
    }
    const held = pair !== null;
    const known = pair?.known === true;
    const wait = known
      ? 0
      : Math.max(
          waitFor(acct?.score ?? 0, limits.account, limits.slow),
          waitFor(src?.score ?? 0, limits.source, limits.slow),
          waitFor(net?.score ?? 0, limits.network, limits.slow),
        );
    if (wait > 0) await sleep(wait);
    const r = await inner.login(user, password, from);
    const release = held ? { release: id } : {};
    if (r.ok) {
      await ask(o.store, [change('pair', pairKey, { create: true, reset: true, markMs: limits.known.keepMs, ...release })], now());
      return r;
    }
    if (r.reason !== 'invalid') {
      if (held) await ask(o.store, [change('pair', pairKey, release)], now());
      return r;
    }
    await ask(
      o.store,
      [
        change('pair', pairKey, { add: 1, ...release }),
        change('source', sourceKey, { add: 1, create: !netFull }),
        change('account', accountKey, { add: 1, create: known || !(srcFull || netFull) }),
        ...(networkKey === null ? [] : [change('network', networkKey, { add: 1, create: true })]),
      ],
      now(),
    );
    return { ok: false, reason: 'invalid' };
  }

  return {
    async login(user, password, from): Promise<LoginResult> {
      try {
        return await attempt(user, password, from);
      } catch {
        // A store that throws or breaks its contract refuses: nothing is admitted on an error.
        return { ok: false, reason: 'unavailable' };
      }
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

interface MemoryRow {
  score: number;
  at: number;
  knownUntil: number;
  holds: Map<string, number>;
  expiresAt: number;
}

/**
 * An `AttemptStore` in memory, for tests and a single process: an app keeps its counts where every
 * node sees them. It keeps the contract as an app's table would, `sweep` included: expired rows are
 * forgotten a bounded number at a time, with no attempt needed.
 */
export class MemoryAttemptStore implements AttemptStore {
  private readonly rows = new Map<string, MemoryRow>();
  /** Rows written (made, changed or forgotten) so far, by key. */
  readonly writes = new Map<string, number>();

  async add(changes: readonly AttemptChange[], now: number): Promise<(AttemptRow | null)[]> {
    return changes.map((c) => {
      const was = this.rows.get(c.key);
      const decayed = was ? Math.max(0, was.score - Math.max(0, now - was.at) / c.decayMs) : 0;
      const holds = new Map([...(was?.holds ?? [])].filter(([, until]) => until > now));
      const knownUntil = was && was.knownUntil > now ? was.knownUntil : 0;
      const present = decayed > 0 || knownUntil > 0 || holds.size > 0;
      if (!present && !c.create) {
        if (was) this.rows.delete(c.key);
        return null;
      }
      const score = Math.min(c.ceiling, Math.max(0, (c.reset ? 0 : decayed) + c.add));
      const writes = c.add !== 0 || c.reset === true || c.markMs !== undefined || c.hold !== undefined || c.release !== undefined || !present;
      if (!writes) return { score, known: knownUntil > 0, held: false };
      if (c.release !== undefined) holds.delete(c.release);
      const held = c.hold !== undefined && holds.size < c.hold.max;
      if (held) holds.set(c.hold!.id, now + c.hold!.ttlMs);
      const marked = c.markMs !== undefined ? now + c.markMs : knownUntil;
      const expiresAt = Math.max(now + score * c.decayMs, marked, ...holds.values());
      if (expiresAt > now) this.rows.set(c.key, { score, at: now, knownUntil: marked, holds, expiresAt });
      else this.rows.delete(c.key);
      this.writes.set(c.key, (this.writes.get(c.key) ?? 0) + 1);
      return { score, known: marked > now, held };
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
