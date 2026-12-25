/**
 * Who may open a connection, decided before any upgrade or Durable Object is spent on it.
 * docs/rfc/region-tcp-bridge.md §7.
 *
 * A source is an IPv4 address or an IPv6 /64: whoever holds a /64 holds 2^64 addresses, so a
 * limit keyed on the whole address binds nobody. The tables are bounded: a new source is refused
 * while they are full, and sources that have not connected for a minute are swept.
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
  private recent = new Map<string, number[]>();
  draining = false;

  /** `maxKeys` bounds both tables: at about 100 bytes a key, 50,000 is a few MB. */
  constructor(private readonly limits: Limits, private readonly maxKeys = 50_000) {}

  /** Sources remembered for the rate limit. */
  get tracked(): number {
    return this.recent.size;
  }

  /** Admits a connection from `address` and counts it at once, or says why not. */
  admit(address: string, now: number): { key: string } | Refusal {
    const key = addressKey(address);
    if (this.draining) return 'draining';
    if (this.active >= this.limits.total) return 'total';
    if ((this.perKey.get(key) ?? 0) >= this.limits.perAddress) return 'per-address';
    const known = this.recent.has(key) || this.perKey.has(key);
    if (!known && (this.recent.size >= this.maxKeys || this.perKey.size >= this.maxKeys)) return 'busy';
    const times = (this.recent.get(key) ?? []).filter((t) => now - t < MINUTE);
    if (times.length >= this.limits.newPerAddressPerMinute) {
      this.recent.set(key, times);
      return 'rate';
    }
    times.push(now);
    this.recent.set(key, times);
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

  /** Forgets sources that have not connected within the last minute. */
  sweep(now: number): void {
    for (const [k, ts] of this.recent) if (!ts.some((t) => now - t < MINUTE)) this.recent.delete(k);
  }

  get open(): number {
    return this.active;
  }

  get sources(): number {
    return this.perKey.size;
  }
}
