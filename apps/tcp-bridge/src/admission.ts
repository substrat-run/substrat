/**
 * Who may open a connection, decided before any upgrade or Durable Object is spent on it.
 * docs/rfc/region-tcp-bridge.md §7.
 *
 * A source is an IPv4 address or an IPv6 /64: whoever holds a /64 holds 2^64 addresses, so a
 * limit keyed on the whole address binds nobody. An IPv6 source also counts in its /48, which a
 * site is given whole: 65,536 /64s, so the /64 limits alone bind a holder of a /48 not at all. The tables are bounded by `limits.sources`: a new
 * source is refused while they are full, and a source whose rate bucket has refilled is swept.
 * The rate is a token bucket, two numbers a source (and a /48), as the node's firewall applies it.
 * Connections not yet signed in have a share of the total of their own (`preAuthShare`), so they
 * cannot fill the node for those who are.
 */
import { type Limits } from './config.js';

export type Refusal = 'draining' | 'total' | 'pre-auth' | 'per-address' | 'per-prefix' | 'rate' | 'busy';

/** What `admit` hands back: the keys to release, and the connection's sign-in state. */
export interface Ticket {
  key: string;
  /** The /48 an IPv6 source belongs to; undefined for IPv4. */
  prefix?: string;
  listener: string;
  signedIn: boolean;
  /** Where the source sits, widest first: an IPv4 /24 then the address; an IPv6 /32, /48, then the /64. Room is made from the top down. */
  path: readonly [string, string, string];
  /** Whether this connection counts in the share for those not yet signed in. */
  counted: boolean;
  /** Closed to make room for another; the connection's own timer acts on it. */
  evicted: boolean;
  /** Order of admission, for oldest first. */
  seq: number;
}

/** Where a limit key sits for making room, widest first, three levels (an IPv4 address repeats its last). */
export function pathKey(key: string): readonly [string, string, string] {
  const p = prefixKey(key);
  if (p) return [`${p.split(':').slice(0, 2).join(':')}::/32`, p, key];
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(key);
  return v4 ? [`${v4[1]}.${v4[2]}.${v4[3]}.0/24`, key, key] : [key, key, key];
}

const MINUTE = 60_000;

/** The limit key for an address: IPv4 as it is (an IPv4-mapped IPv6 address folded into it), IPv6 by /64. Its twin is `addressKey` in `apps/control-plane/src/relay-caller.ts`: change both. */
export function addressKey(address: string): string {
  const a = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (mapped) return mapped[1]!;
  if (!a.includes(':')) return a;
  const [head = '', tail] = a.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => (parseInt(g, 16) || 0).toString(16))
    .join(':')}::/64`;
}

/** The /48 of an IPv6 limit key (`a:b:c:d::/64`), or undefined for an IPv4 one. */
export function prefixKey(key: string): string | undefined {
  if (!key.endsWith('::/64')) return undefined;
  return `${key.slice(0, -'::/64'.length).split(':').slice(0, 3).join(':')}::/48`;
}

type Bucket = { tokens: number; at: number };

export class Admission {
  private active = 0;
  private perKey = new Map<string, number>();
  private buckets = new Map<string, Bucket>();
  private perPrefixCount = new Map<string, number>();
  private prefixBuckets = new Map<string, Bucket>();
  /** The places a newcomer not yet signed in can take now without closing anyone: the share's free places, or the total's if fewer. How well the node resists a flood is how many of these there are. */
  get freePlaces(): number {
    return Math.max(0, Math.min(this.preAuthCap - this.share.size, this.limits.total - this.active));
  }

  /** Connections in the share (not yet signed in, on a listener that requires the signal), oldest first. */
  private share = new Set<Ticket>();
  private signalled = new Set<string>();
  private seq = 0;
  private warned = false;
  private pendingWarning = false;
  /** Refused because the share was full and the newcomer's own source held most; and made room for. */
  preAuthRefused = 0;
  preAuthMadeRoom = 0;
  draining = false;

  constructor(private readonly limits: Limits) {}

  /** Sources remembered for the rate limit. */
  get tracked(): number {
    return this.buckets.size;
  }

  /**
   * Admits a connection from `address` on `listener` and counts it at once, or says why not.
   * `needsSignal`: the listener's app sends a sign-in signal, so the connection counts in the share
   * for those not yet signed in. When that share is full a newcomer makes room (below).
   */
  admit(address: string, now: number, listener = '', needsSignal = true): Ticket | Refusal {
    const key = addressKey(address);
    const prefix = prefixKey(key);
    if (this.draining) return 'draining';
    if ((this.perKey.get(key) ?? 0) >= this.limits.perAddress) return 'per-address';
    if (prefix && (this.perPrefixCount.get(prefix) ?? 0) >= this.limits.perPrefix) return 'per-prefix';
    const known = this.buckets.has(key) || this.perKey.has(key);
    if (!known && (this.buckets.size >= this.limits.sources || this.perKey.size >= this.limits.sources)) return 'busy';
    const knownPrefix = !prefix || this.prefixBuckets.has(prefix) || this.perPrefixCount.has(prefix);
    if (!knownPrefix && (this.prefixBuckets.size >= this.limits.sources || this.perPrefixCount.size >= this.limits.sources))
      return 'busy';
    // The rate first: a refusal for it costs nothing and closes no one. Room is made only once the newcomer is certain to be admitted.
    const bucket = this.refill(this.buckets, key, now, this.limits.perAddress, this.limits.newPerAddressPerMinute);
    const pb = prefix
      ? this.refill(this.prefixBuckets, prefix, now, this.limits.perPrefix, this.limits.newPerPrefixPerMinute)
      : undefined;
    if (bucket.tokens < 1 || (pb && pb.tokens < 1)) return 'rate';
    // The share, decided before any count changes.
    const totalFull = this.active >= this.limits.total;
    const shareFull = needsSignal && this.share.size >= this.preAuthCap;
    let victim: Ticket | undefined;
    if (totalFull || shareFull) {
      if (shareFull && this.signalled.size === 0 && !this.warned) this.warned = this.pendingWarning = true;
      // A signed-in connection is never the one closed: only the share's can be.
      // Only a newcomer that is itself in the share may close one of its members: a listener without the
      // signal is outside it, and neither closes nor is closed, so a mix of listeners cannot be played against itself.
      victim = needsSignal ? this.whoMakesRoom(pathKey(key)) : undefined;
      if (!victim) {
        if (this.share.size > 0) this.preAuthRefused++;
        return totalFull ? 'total' : 'pre-auth';
      }
    }
    if (victim) {
      this.leaveShare(victim);
      victim.evicted = true;
      this.preAuthMadeRoom++;
    }
    bucket.tokens--;
    if (pb) pb.tokens--;
    this.perKey.set(key, (this.perKey.get(key) ?? 0) + 1);
    if (prefix) this.perPrefixCount.set(prefix, (this.perPrefixCount.get(prefix) ?? 0) + 1);
    this.active++;
    const t: Ticket = { key, prefix, listener, signedIn: false, path: pathKey(key), counted: needsSignal, evicted: false, seq: this.seq++ };
    if (needsSignal) this.share.add(t);
    return t;
  }

  /**
   * Who is closed to make room, from the connections not yet signed in (never a signed-in one): the
   * oldest of the source holding most right now, chosen top down (an IPv6 /32, then its /48, then the
   * /64; an IPv4 /24, then the address). A tie goes to the oldest. If the newcomer's own source already
   * holds as many as that one, no one is closed and the newcomer is refused: closing its own oldest would
   * only end the connections about to sign in. Nothing is remembered: what a source holds now is all
   * that counts, so a person who retries is a newcomer holding what they hold, and a source that closes
   * and reopens gains nothing.
   */
  // Scans and copies the share: it runs only for a newcomer past the rate check, once per admitted connection, and a refused attempt for the rate never gets here.
  private whoMakesRoom(path: readonly string[]): Ticket | undefined {
    let cand = [...this.share];
    if (cand.length === 0) return undefined;
    let verdict = 0; // below zero: the newcomer's source holds less than the one that pays
    for (let level = 0; level < 3; level++) {
      const held = new Map<string, number>();
      for (const t of cand) held.set(t.path[level]!, (held.get(t.path[level]!) ?? 0) + 1);
      const most = Math.max(...held.values());
      const mine = held.get(path[level]!) ?? 0;
      if (verdict === 0 && mine !== most) verdict = mine < most ? -1 : 1;
      cand = cand.filter((t) => held.get(t.path[level]!) === most);
    }
    return verdict < 0 ? cand[0] : undefined;
  }

  private leaveShare(t: Ticket): void {
    if (!t.counted) return;
    t.counted = false;
    this.share.delete(t);
  }

  /** The app says this connection has signed in. A repeat is ignored. */
  signIn(t: Ticket): boolean {
    if (t.signedIn) return false;
    t.signedIn = true;
    this.signalled.add(t.listener);
    this.leaveShare(t);
    return true;
  }

  /** True once, the first time the share was full while no app has ever sent the signal: the log line to find it by. */
  takeWarning(): boolean {
    const w = this.pendingWarning;
    this.pendingWarning = false;
    return w;
  }

  /** Connections in the share (not yet signed in, on a listener that requires the signal). */
  get notSignedIn(): number {
    return this.share.size;
  }

  /** The most connections the share holds. */
  get preAuthCap(): number {
    return Math.max(1, Math.floor(this.limits.total * this.limits.preAuthShare));
  }

  /** The connection admitted as `t` has ended, whether or not its upgrade succeeded. */
  release(t: Ticket): void {
    this.active--;
    this.decrement(this.perKey, t.key);
    if (t.prefix) this.decrement(this.perPrefixCount, t.prefix);
    this.leaveShare(t);
  }

  private decrement(m: Map<string, number>, k: string): void {
    const left = (m.get(k) ?? 1) - 1;
    if (left > 0) m.set(k, left);
    else m.delete(k);
  }

  /** Forgets sources with nothing open whose bucket has refilled: they have not connected for a while. */
  sweep(now: number): void {
    // A source with connections open keeps its bucket: dropping it would let it re-enter past `sources`.
    for (const k of [...this.buckets.keys()])
      if (!this.perKey.has(k) && this.refill(this.buckets, k, now, this.limits.perAddress, this.limits.newPerAddressPerMinute).tokens >= this.limits.perAddress)
        this.buckets.delete(k);
    for (const k of [...this.prefixBuckets.keys()])
      if (!this.perPrefixCount.has(k) && this.refill(this.prefixBuckets, k, now, this.limits.perPrefix, this.limits.newPerPrefixPerMinute).tokens >= this.limits.perPrefix)
        this.prefixBuckets.delete(k);
  }

  /** Refilled at the rate a minute, up to a burst of as many as the source may hold at once. */
  private refill(table: Map<string, Bucket>, key: string, now: number, burst: number, perMinute: number): Bucket {
    const b = table.get(key) ?? { tokens: burst, at: now };
    b.tokens = Math.min(burst, b.tokens + ((now - b.at) * perMinute) / MINUTE);
    b.at = now;
    table.set(key, b);
    return b;
  }

  get open(): number {
    return this.active;
  }

  get sources(): number {
    return this.perKey.size;
  }
}
