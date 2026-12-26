import type { Authenticator, LoginResult } from './store.js';

/**
 * Limits before sign-in: what any app puts round its `Authenticator` so a stranger cannot try
 * passwords as fast as the connections they can open, and the person whose account it is still
 * signs in.
 *
 * Four keys, each a decaying count of DECIDED failures (a password checked and found wrong), each
 * held at a ceiling so it recovers in a bounded time however long it was hammered; the pair also
 * counts checks that did not decide (see "What is counted"), with a second count of those beside it. A success adds
 * nothing and takes nothing away, and an attempt refused before its password is checked adds nothing.
 *   - the pair (source, account) refuses (`throttled`) once it holds `pair.refuseAfter` failures,
 *     without the password being checked, until one of them has decayed. Its ceiling is that same
 *     number, so the pair is refused for at most `pair.decayMs` after its last checked failure, and
 *     then it has room for one: one checked guess per `pair.decayMs` (about 60 an hour, plus the
 *     first five, by default) for one account from one source, however many connections try. A
 *     person typing the right password once a minute after a refusal gets in within
 *     `2 × pair.decayMs` (2 minutes by default), and so does one whose stale client had retried for
 *     30 minutes, counted from when it stops.
 *   - the source, the network around it, and the account only SLOW: past its `slowAfter`, an attempt
 *     waits before its password is checked, doubling from `slow.firstMs` up to `slow.maxMs`.
 *
 * A key holds `n` failures while its decayed score is above `n - 1`, so each counted failure keeps it
 * at that step for one decay period; every limit here (the pair's, a place's ceiling, the slowing) is
 * judged that way.
 *
 * Attempts in flight. A password being checked has not failed yet, so it is not counted; instead at
 * most `pair.inFlight` attempts on one pair are checked at once, each holding a reservation that is
 * given back when the attempt ends, however it ends, and otherwise expires after `pair.holdMs` (so one
 * left by a lost process goes away, before a waiting attempt gives up), and those in flight
 * count against the failures the pair still has room for, so no more passwords are checked at once
 * than could all be wrong without passing the limit. The store grants a place only on that
 * condition (`hold.atMost`), so a refused attempt and a poll that gets no place write nothing. The
 * slowing is waited before a place is taken, so a place covers only the check, which may run at most
 * `pair.checkMs`. An attempt without a place waits, up to `pair.queueMs`, for one to finish, and is
 * refused (`paused`) only if it is still waiting then. So several
 * devices signing in to one account at once all get in, and a parallel burst of wrong passwords gets
 * no more checks than the limit.
 *
 * What is counted: every password that reaches the check and does not sign in. A wrong password and
 * an unknown account count on all four keys. A check that does not decide (it throws or outlasts
 * `pair.checkMs`, both answered `unavailable`, or answers another refusal, passed on) counts on the
 * pair alone: it spends the pair's room, so a check a stranger can make fail is no way to try
 * passwords for free, and it slows nothing else, so an outage of the check leaves no one slowed after
 * it. A pair full partly because of such checks is answered `unavailable`, never `throttled`. A
 * success and an attempt refused before its check count nothing.
 *
 * Known pairs. A successful login marks its pair, kept `known.keepMs` from the last success. Only a
 * real login makes that mark. A known pair is judged by its own count alone and is never slowed by
 * its source, its network or its account, so a person signing in from a place they used before
 * waits 0 s however many networks are guessing at their account, and an office behind one address
 * keeps working while someone else there floods. A wrong password on it still counts and refuses.
 *
 * A place at its ceiling: a source (an address, or a /64) at its ceiling, or a /48 at its own,
 * admits only its known pairs. Any other attempt there is refused (`paused`) before its
 * password is checked and makes no row; each failure counted there raises the score it is judged by,
 * so such a place gets one checked guess per decay period of that score, about 60 an hour in total
 * for its unknown pairs. A person new to that place waits until it is quiet; known ones do not.
 *
 * What one place can make the store hold: one source at most `1 + 2 × (source ceiling + attempts in
 * flight at once)` rows (81 by default, one attempt at a time), a /48 at most `1 + 3 × (network
 * ceiling + attempts in flight)` (601), and a refused attempt writes nothing.
 *
 * Refused attempts are not counted, so a client retrying with a stale password adds at most one
 * failure per `pair.decayMs` to its source, which forgets one per `source.decayMs`: it holds its
 * source near `pair.refuseAfter + 1` (6), under the 20 that starts slowing, so its colleagues wait
 * 0 ms.
 *
 * What these limits leave:
 *   - many separate networks together can still try a weak password, each at the rates above, so an
 *     app should give mail clients a password it generates for the purpose rather than the person's
 *     ordinary one;
 *   - a lost process keeps its place for up to `pair.holdMs`, during which the pair has one place
 *     fewer; an attempt waiting for it is delayed, not refused, since `pair.holdMs` is under
 *     `pair.queueMs`;
 *   - someone on the same address as the person (an office, a hotel, a carrier's shared address) is
 *     the same source and reaches the same pair: by guessing at the account they keep it refused at
 *     that address, for about `pair.decayMs` after each guess, at the cost of one checked guess per
 *     `pair.decayMs`. From any other address the person is not affected.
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
 *
 * An attempt waiting for a place asks again every `pair.pollMs` (about 10 reads a second by default,
 * for up to `pair.queueMs`) and writes nothing: worth knowing for a store billed by the request.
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
   *      fewer than `max` holds have not expired and the score plus those holds is at most `atMost`,
   *      and answers whether it did and how many unexpired holds the key has after the change. A hold
   *      not granted, in a change that does nothing else, writes nothing and makes no row.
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
  /**
   * Takes a reservation, only if fewer than `max` are held AND the score plus the holds already held
   * is at most `atMost`: the room left before the limit. A hold not granted writes nothing.
   */
  hold?: { id: string; ttlMs: number; max: number; atMost: number };
  /** Gives back the reservation with this id. */
  release?: string;
}

export interface AttemptRow {
  score: number;
  /** Marked by a successful login, and the mark has not run out. */
  known: boolean;
  /** Whether the change's `hold` was granted; false when it asked for none. */
  held: boolean;
  /** Holds on the key that have not expired, after the change. */
  holds: number;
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
    /**
     * The longest a password check may run: one still running then is answered `unavailable` and
     * counted on the pair. An app sets it above its own slowest password hash, with room for load, so
     * a right password is never cut off.
     */
    checkMs: number;
    /**
     * How long a reservation lasts if nothing gives it back (a lost process): longer than `checkMs` by
     * the store's round trip, and shorter than `queueMs`, so a lost reservation delays and does not refuse.
     */
    holdMs: number;
    /** How long an attempt over `inFlight` waits for a place before it is refused (`paused`). */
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
 * later; a source or an account under attack costs each try up to 5 s. The slowing (up to 5 s), a
 * wait for a place (up to 6 s) and the check (up to 3 s) together fit in the 15 s a connection has to
 * sign in.
 */
export const DEFAULT_LOGIN_LIMITS: LoginLimits = {
  pair: { refuseAfter: 5, decayMs: 60_000, inFlight: 3, checkMs: 3_000, holdMs: 4_000, queueMs: 6_000, pollMs: 100 },
  source: { slowAfter: 20, decayMs: 60_000 },
  network: { slowAfter: 100, decayMs: 60_000 },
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

/** `promise`, or 'undecided' once `ms` have passed without it settling. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | 'undecided'> {
  let timer: unknown;
  const late = new Promise<'undecided'>((resolve) => {
    timer = setTimeout(() => resolve('undecided'), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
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
    if (!Number.isInteger(row.holds) || row.holds < (row.held ? 1 : 0) || (c.hold !== undefined && row.holds > c.hold.max)) throw new Error('the store answered a malformed count of holds');
    if (row.held && row.score + row.holds - 1 > c.hold!.atMost) throw new Error('the store granted a hold past the room left');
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
    undecided: limits.pair.refuseAfter,
    source: limits.source.ceiling ?? ceilingOf(limits.source.slowAfter),
    network: limits.network.ceiling ?? ceilingOf(limits.network.slowAfter),
    account: limits.account.ceiling ?? ceilingOf(limits.account.slowAfter),
  };
  const decay = { pair: limits.pair.decayMs, undecided: limits.pair.decayMs, source: limits.source.decayMs, network: limits.network.decayMs, account: limits.account.decayMs };
  const refused: LoginResult = { ok: false, reason: 'throttled' };
  const unavailable: LoginResult = { ok: false, reason: 'unavailable' };
  const paused: LoginResult = { ok: false, reason: 'paused' };
  // A key holds `n` failures while its decayed score is above `n - 1`: each counted failure keeps the
  // key at that step for one decay period, which is what every limit below is judged by.
  const holding = (row: AttemptRow | null): number => Math.ceil(row?.score ?? 0);

  async function attempt(user: string, password: string, from: { address: string; connection: string }): Promise<LoginResult> {
    const account = user.trim().toLowerCase();
    const { source, network } = sourceKeys(from.address);
    const [pairKey, undecidedKey, sourceKey, accountKey, networkKey] = await Promise.all([
      digest(`pair\n${source}\n${account}`),
      digest(`undecided\n${source}\n${account}`),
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
    // The store grants a place only while the failures and the attempts already in flight leave room
    // for this one to be wrong too, so refusing and waiting both write nothing.
    const hold = { id, ttlMs: limits.pair.holdMs, max: limits.pair.inFlight, atMost: limits.pair.refuseAfter - 1 };

    const tooMany = (row: AttemptRow | null) => holding(row) >= limits.pair.refuseAfter;
    // A full pair is answered `throttled` only when its DECIDED failures alone fill it. The pair's
    // count cannot tell them from checks that threw or ran out of time, so those are counted a second
    // time on their own key, and the difference is what was decided: a pair full partly because of
    // them is answered `unavailable`, so a right password checked too slowly is not told it guessed
    // too often.
    const refusal = (pair: AttemptRow | null, undecided: AttemptRow | null): LoginResult =>
      Math.ceil((pair?.score ?? 0) - (undecided?.score ?? 0)) >= limits.pair.refuseAfter ? refused : unavailable;

    // The pair first: one already refused is refused here, adds nothing, and writes nothing.
    let [pair = null, undecided = null] = await ask(o.store, [change('pair', pairKey), change('undecided', undecidedKey)], now());
    if (tooMany(pair)) return refusal(pair, undecided);
    const known = pair?.known === true;
    const [src = null, acct = null, net = null] = await ask(
      o.store,
      [change('source', sourceKey), change('account', accountKey), ...(networkKey === null ? [] : [change('network', networkKey)])],
      now(),
    );
    const netFull = holding(net) >= ceiling.network;
    const srcFull = holding(src) >= ceiling.source;
    // A source, or a /48, at its ceiling admits only its known pairs. Any other pair, with a row or
    // without, is refused ("paused") and makes no row: each failure there keeps the count it is
    // judged by at its ceiling for one decay period, so it takes one checked guess per decay period,
    // and a row made before the ceiling buys nothing more.
    if ((srcFull || netFull) && !known) return paused;
    // The slowing comes before a place is taken, so a place covers only the password check.
    const wait = known
      ? 0
      : Math.max(waitFor(holding(acct), limits.account, limits.slow), waitFor(holding(src), limits.source, limits.slow), waitFor(holding(net), limits.network, limits.slow));
    if (wait > 0) await sleep(wait);
    // A place among the attempts in flight. Those already in flight count against the failures the
    // pair has room for, so no more passwords are checked at once than could still be wrong without
    // refusing it; an attempt without room waits for one to finish rather than being refused.
    const queueEnds = now() + limits.pair.queueMs;
    for (;;) {
      [pair = null] = await ask(o.store, [change('pair', pairKey, { create: true, hold })], now());
      if (pair?.held) break;
      if (tooMany(pair)) {
        [undecided = null] = await ask(o.store, [change('undecided', undecidedKey)], now());
        return refusal(pair, undecided);
      }
      if (now() >= queueEnds) return paused;
      await sleep(limits.pair.pollMs);
    }
    let released = false;
    try {
      let r: LoginResult | 'undecided';
      try {
        r = await within(inner.login(user, password, from), limits.pair.checkMs);
      } catch {
        r = 'undecided';
      }
      if (r !== 'undecided' && r.ok) {
        // A success gives back only its own reservation: the failures the pair holds stay and decay,
        // so a sign-in hands no one on the same address fresh tries.
        await ask(o.store, [change('pair', pairKey, { create: true, markMs: limits.known.keepMs, release: id })], now());
        released = true;
        return r;
      }
      if (r !== 'undecided' && r.reason === 'invalid') {
        // A wrong password (or an unknown account) counts on every key.
        await ask(
          o.store,
          [
            change('pair', pairKey, { add: 1, release: id }),
            change('source', sourceKey, { add: 1, create: !netFull }),
            change('account', accountKey, { add: 1, create: true }),
            ...(networkKey === null ? [] : [change('network', networkKey, { add: 1, create: true })]),
          ],
          now(),
        );
        released = true;
        return r;
      }
      // A check that did not decide (it threw, outlasted `checkMs`, or answered another refusal) spends
      // the pair's room as a wrong password does, so it is no way to try passwords for free. It counts
      // on the pair alone: it tells a stranger nothing about the password, so it slows no account,
      // address or network, and an outage of the check leaves nobody slowed after it.
      await ask(o.store, [change('pair', pairKey, { add: 1, release: id }), change('undecided', undecidedKey, { add: 1, create: true })], now());
      released = true;
      return r === 'undecided' ? unavailable : r;
    } finally {
      // Whatever ended the attempt, its place is given back now rather than when it expires.
      if (!released) await o.store.add([change('pair', pairKey, { release: id })], now()).catch(() => {});
    }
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
      if (c.release !== undefined) holds.delete(c.release);
      const held = c.hold !== undefined && holds.size < c.hold.max && score + holds.size <= c.hold.atMost;
      const writes = c.add !== 0 || c.reset === true || c.markMs !== undefined || c.release !== undefined || held || (!present && c.hold === undefined);
      if (!writes) return present ? { score, known: knownUntil > 0, held: false, holds: holds.size } : null;
      if (held) holds.set(c.hold!.id, now + c.hold!.ttlMs);
      const marked = c.markMs !== undefined ? now + c.markMs : knownUntil;
      const expiresAt = Math.max(now + score * c.decayMs, marked, ...holds.values());
      if (expiresAt > now) this.rows.set(c.key, { score, at: now, knownUntil: marked, holds, expiresAt });
      else this.rows.delete(c.key);
      this.writes.set(c.key, (this.writes.get(c.key) ?? 0) + 1);
      return { score, known: marked > now, held, holds: holds.size };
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
