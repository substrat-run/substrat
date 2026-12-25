/**
 * Who may open a connection, decided before any upgrade or Durable Object is spent on it.
 * docs/rfc/region-tcp-bridge.md §7.
 *
 * A source is an IPv4 address or an IPv6 /64: whoever holds a /64 holds 2^64 addresses, so a
 * limit keyed on the whole address binds nobody. The tables are bounded by `limits.sources`: a new
 * source is refused while they are full, and a source whose rate bucket has refilled is swept.
 * The rate is a token bucket, two numbers a source, as the node's firewall applies it.
 */
import type { Limits } from './config.js';

export type Refusal = 'draining' | 'total' | 'per-address' | 'rate' | 'busy';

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

export class Admission {
  private active = 0;
  private perKey = new Map<string, number>();
  private buckets = new Map<string, { tokens: number; at: number }>();
  draining = false;

  constructor(private readonly limits: Limits) {}

  /** Sources remembered for the rate limit. */
  get tracked(): number {
    return this.buckets.size;
  }

  /** Admits a connection from `address` and counts it at once, or says why not. */
  admit(address: string, now: number): { key: string } | Refusal {
    const key = addressKey(address);
    if (this.draining) return 'draining';
    if (this.active >= this.limits.total) return 'total';
    if ((this.perKey.get(key) ?? 0) >= this.limits.perAddress) return 'per-address';
    const known = this.buckets.has(key) || this.perKey.has(key);
    if (!known && (this.buckets.size >= this.limits.sources || this.perKey.size >= this.limits.sources)) return 'busy';
    const bucket = this.refill(key, now);
    if (bucket.tokens < 1) return 'rate';
    bucket.tokens--;
    this.perKey.set(key, (this.perKey.get(key) ?? 0) + 1);
    this.active++;
    return { key };
  }

  /** The connection admitted under `key` has ended, whether or not its upgrade succeeded. */
  release(key: string): void {
    this.active--;
    const left = (this.perKey.get(key) ?? 1) - 1;
    if (left > 0) this.perKey.set(key, left);
    else this.perKey.delete(key);
  }

  /** Forgets sources with nothing open whose bucket has refilled: they have not connected for a while. */
  sweep(now: number): void {
    // A source with connections open keeps its bucket: dropping it would let it re-enter past `sources`.
    for (const k of [...this.buckets.keys()])
      if (!this.perKey.has(k) && this.refill(k, now).tokens >= this.limits.perAddress) this.buckets.delete(k);
  }

  private refill(key: string, now: number): { tokens: number; at: number } {
    // Refilled at the rate a minute, up to a burst of as many as a source may hold at once.
    const burst = this.limits.perAddress;
    const b = this.buckets.get(key) ?? { tokens: burst, at: now };
    b.tokens = Math.min(burst, b.tokens + ((now - b.at) * this.limits.newPerAddressPerMinute) / MINUTE);
    b.at = now;
    this.buckets.set(key, b);
    return b;
  }

  get open(): number {
    return this.active;
  }

  get sources(): number {
    return this.perKey.size;
  }
}
