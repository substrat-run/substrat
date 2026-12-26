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
import type { Limits } from './config.js';

export type Refusal = 'draining' | 'total' | 'pre-auth' | 'per-address' | 'per-prefix' | 'rate' | 'busy';

/** What `admit` hands back: the keys to release, and the connection's sign-in state. */
export interface Ticket {
  key: string;
  /** The /48 an IPv6 source belongs to; undefined for IPv4. */
  prefix?: string;
  listener: string;
  signedIn: boolean;
}

const MINUTE = 60_000;

/** The limit key for an address: IPv4 as it is (an IPv4-mapped IPv6 address folded into it), IPv6 by /64. */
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
  /** Connections not yet signed in, by listener; and the listeners whose app has sent a sign-in signal. */
  private unsigned = new Map<string, number>();
  private signalled = new Set<string>();
  draining = false;

  constructor(private readonly limits: Limits) {}

  /** Sources remembered for the rate limit. */
  get tracked(): number {
    return this.buckets.size;
  }

  /** Admits a connection from `address` on `listener` and counts it at once, or says why not. */
  admit(address: string, now: number, listener = ''): Ticket | Refusal {
    const key = addressKey(address);
    const prefix = prefixKey(key);
    if (this.draining) return 'draining';
    if (this.active >= this.limits.total) return 'total';
    if (this.signalled.has(listener) && this.unsignedOnSignalled() >= this.preAuthCap) return 'pre-auth';
    if ((this.perKey.get(key) ?? 0) >= this.limits.perAddress) return 'per-address';
    if (prefix && (this.perPrefixCount.get(prefix) ?? 0) >= this.limits.perPrefix) return 'per-prefix';
    const known = this.buckets.has(key) || this.perKey.has(key);
    if (!known && (this.buckets.size >= this.limits.sources || this.perKey.size >= this.limits.sources)) return 'busy';
    const knownPrefix = !prefix || this.prefixBuckets.has(prefix) || this.perPrefixCount.has(prefix);
    if (!knownPrefix && (this.prefixBuckets.size >= this.limits.sources || this.perPrefixCount.size >= this.limits.sources))
      return 'busy';
    const bucket = this.refill(this.buckets, key, now, this.limits.perAddress, this.limits.newPerAddressPerMinute);
    const pb = prefix
      ? this.refill(this.prefixBuckets, prefix, now, this.limits.perPrefix, this.limits.newPerPrefixPerMinute)
      : undefined;
    if (bucket.tokens < 1 || (pb && pb.tokens < 1)) return 'rate';
    bucket.tokens--;
    if (pb) pb.tokens--;
    this.perKey.set(key, (this.perKey.get(key) ?? 0) + 1);
    if (prefix) this.perPrefixCount.set(prefix, (this.perPrefixCount.get(prefix) ?? 0) + 1);
    this.unsigned.set(listener, (this.unsigned.get(listener) ?? 0) + 1);
    this.active++;
    return { key, prefix, listener, signedIn: false };
  }

  /**
   * The app says this connection has signed in. Returns true the first time a listener's app says
   * so, which is when the share starts to be enforced there; a repeat for a connection is ignored.
   */
  signIn(t: Ticket): boolean {
    if (t.signedIn) return false;
    t.signedIn = true;
    this.decrement(this.unsigned, t.listener);
    const first = !this.signalled.has(t.listener);
    this.signalled.add(t.listener);
    return first;
  }

  /** Connections not yet signed in, over every listener. */
  get notSignedIn(): number {
    let n = 0;
    for (const v of this.unsigned.values()) n += v;
    return n;
  }

  /** The most not-signed-in connections the node holds on listeners whose app sends the signal. */
  get preAuthCap(): number {
    return Math.max(1, Math.floor(this.limits.total * this.limits.preAuthShare));
  }

  private unsignedOnSignalled(): number {
    let n = 0;
    for (const l of this.signalled) n += this.unsigned.get(l) ?? 0;
    return n;
  }

  private decrement(m: Map<string, number>, k: string): void {
    const left = (m.get(k) ?? 1) - 1;
    if (left > 0) m.set(k, left);
    else m.delete(k);
  }

  /** The connection admitted as `t` has ended, whether or not its upgrade succeeded. */
  release(t: Ticket): void {
    this.active--;
    this.decrement(this.perKey, t.key);
    if (t.prefix) this.decrement(this.perPrefixCount, t.prefix);
    if (!t.signedIn) this.decrement(this.unsigned, t.listener);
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
