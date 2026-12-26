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
import { MIN_GROUP, type Limits } from './config.js';

export type Refusal = 'draining' | 'total' | 'pre-auth' | 'per-address' | 'per-prefix' | 'rate' | 'busy';

/** What `admit` hands back: the keys to release, and the connection's sign-in state. */
export interface Ticket {
  key: string;
  /** The /48 an IPv6 source belongs to; undefined for IPv4. */
  prefix?: string;
  listener: string;
  signedIn: boolean;
  /** The source group (an IPv4 /24 or an IPv6 /48) that a share made room against, for the share's own accounting. */
  group: string;
  /** Whether this connection counts in the share for those not yet signed in. */
  counted: boolean;
  /** Closed to make room for another; the connection's own timer acts on it. */
  evicted: boolean;
  /** Order of admission, for oldest first. */
  seq: number;
}

/** The group a source belongs to for the pre-sign-in share: an IPv4 /24, or the IPv6 /48. */
export function groupKey(key: string): string {
  const p = prefixKey(key);
  if (p) return p;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(key);
  return v4 ? `${v4[1]}.${v4[2]}.${v4[3]}.0/24` : key;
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

/** A group of up to this many connections is a few people behind one address, not a source holding a crowd's part of the share. */
const FEW = 5;

type Bucket = { tokens: number; at: number; parked?: number };

export class Admission {
  private active = 0;
  private perKey = new Map<string, number>();
  private buckets = new Map<string, Bucket>();
  private perPrefixCount = new Map<string, number>();
  private prefixBuckets = new Map<string, Bucket>();
  /** Connections in the share (not yet signed in, on a listener that requires the signal), by source group, oldest first. */
  private groups = new Map<string, Set<Ticket>>();
  private inShare = 0;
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
    const group = groupKey(key);
    if (this.draining) return 'draining';
    if ((this.perKey.get(key) ?? 0) >= this.limits.perAddress) return 'per-address';
    if (prefix && (this.perPrefixCount.get(prefix) ?? 0) >= this.limits.perPrefix) return 'per-prefix';
    const known = this.buckets.has(key) || this.perKey.has(key);
    if (!known && (this.buckets.size >= this.limits.sources || this.perKey.size >= this.limits.sources)) return 'busy';
    const knownPrefix = !prefix || this.prefixBuckets.has(prefix) || this.perPrefixCount.has(prefix);
    if (!knownPrefix && (this.prefixBuckets.size >= this.limits.sources || this.perPrefixCount.size >= this.limits.sources))
      return 'busy';
    // The share, decided before any count changes: a refusal here costs nothing, and room is made
    // only once the newcomer is certain to be admitted.
    const totalFull = this.active >= this.limits.total;
    const shareFull = needsSignal && this.inShare >= this.preAuthCap;
    let victim: Ticket | undefined;
    if (totalFull || shareFull) {
      if (shareFull && this.signalled.size === 0 && !this.warned) this.warned = this.pendingWarning = true;
      // A signed-in connection is never the one closed: only the share's can be.
      // Only a newcomer that is itself in the share may close one of its members: a listener without the
      // signal is outside it, and neither closes nor is closed, so a mix of listeners cannot be played against itself.
      victim = needsSignal ? this.whoMakesRoom(group) : undefined;
      if (!victim) {
        if (this.inShare > 0) this.preAuthRefused++;
        return totalFull ? 'total' : 'pre-auth';
      }
    }
    const bucket = this.refill(this.buckets, key, now, this.limits.perAddress, this.limits.newPerAddressPerMinute);
    const pressed = this.underPressure();
    if (pressed) this.lastPressureAt = now;
    // A burst parked during a flood is returned once the pressure has been over for a while, not at the first calm
    // moment: a source cycling its connections would otherwise be given its full burst back each time the flood dips.
    else if (bucket.parked && now - this.lastPressureAt >= this.limits.pressureGiveBackMs) {
      bucket.tokens = Math.min(this.limits.perAddress, bucket.tokens + bucket.parked);
      bucket.parked = 0;
    }
    // Under pressure a source's burst is cut: its steady rate is not, so a person is never starved by it.
    if (pressed && bucket.tokens > this.limits.pressureBurst) {
      // Parked, not lost: a source that was seen during a flood gets its burst back when the pressure ends, so a past flood never throttles the next drain.
      bucket.parked = (bucket.parked ?? 0) + (bucket.tokens - this.limits.pressureBurst);
      bucket.tokens = this.limits.pressureBurst;
    }
    const pb = prefix
      ? this.refill(this.prefixBuckets, prefix, now, this.limits.perPrefix, this.limits.newPerPrefixPerMinute)
      : undefined;
    if (bucket.tokens < 1 || (pb && pb.tokens < 1)) return 'rate';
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
    const t: Ticket = { key, prefix, listener, signedIn: false, group, counted: needsSignal, evicted: false, seq: this.seq++ };
    if (needsSignal) {
      let set = this.groups.get(group);
      if (!set) this.groups.set(group, (set = new Set()));
      set.add(t);
      this.inShare++;
    }
    return t;
  }

  /**
   * Who is closed to make room, from the connections not yet signed in (never a signed-in one).
   * If one source group (an IPv4 /24 or an IPv6 /48) holds more than a crowd's part of the share, it
   * is that group's oldest, and a newcomer from the group holding most is refused instead. If no
   * group is that big, the oldest of the whole share: a few people behind one address are no more
   * likely to be closed than one person alone.
   */
  private whoMakesRoom(own: string): Ticket | undefined {
    if (this.inShare === 0) return undefined;
    const crowd = Math.max(MIN_GROUP, Math.ceil(this.preAuthCap * this.limits.preAuthGroupShare));
    let biggest: Set<Ticket> | undefined;
    let first: Ticket | undefined;
    for (const set of this.groups.values()) {
      const o = this.oldest(set);
      if (!first || o.seq < first.seq) first = o;
      if (!biggest || set.size > biggest.size || (set.size === biggest.size && this.oldest(set).seq < this.oldest(biggest).seq)) biggest = set;
    }
    if (!biggest || !first) return undefined;
    // A newcomer from a crowd is refused instead of closing another's connection.
    if (biggest.size > crowd && (this.groups.get(own)?.size ?? 0) >= biggest.size) return undefined;
    // The biggest group pays first, so a person with one or a few connections is not closed by sources that hold dozens each,
    // however many of them there are. Among groups no bigger than a household the oldest of the share goes: nobody is favoured.
    return biggest.size > FEW ? this.oldest(biggest) : first;
  }

  private oldest(set: Set<Ticket>): Ticket {
    return set.values().next().value as Ticket;
  }

  private leaveShare(t: Ticket): void {
    if (!t.counted) return;
    t.counted = false;
    const set = this.groups.get(t.group);
    if (set?.delete(t) && set.size === 0) this.groups.delete(t.group);
    this.inShare--;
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

  private pressure = false;
  private lastPressureAt = -Infinity;
  private change: 'entered' | 'left' | undefined;
  /** Times pressure was entered since the node started. */
  pressureEntered = 0;

  /**
   * Whether the share is under pressure: more than `pressureAbove` full with at least
   * `pressureMinGroups` source groups holding connections not yet signed in, until it falls under
   * `pressureBelow` or the groups under the minimum. A band, so it does not flap.
   */
  underPressure(): boolean {
    // A node whose total is nearly full is as pressed as one whose share is: room is made at the total too.
    const f = Math.max(this.inShare / this.preAuthCap, this.active / this.limits.total);
    const spread = this.groups.size >= this.limits.pressureMinGroups;
    const was = this.pressure;
    if (f > this.limits.pressureAbove && spread) this.pressure = true;
    else if (f < this.limits.pressureBelow || !spread) this.pressure = false;
    if (this.pressure !== was) {
      this.change = this.pressure ? 'entered' : 'left';
      if (this.pressure) this.pressureEntered++;
      
    }
    return this.pressure;
  }

  /** The last change of pressure since asked, once: for one log line on entering and on leaving. */
  takePressureChange(): 'entered' | 'left' | undefined {
    const c = this.change;
    this.change = undefined;
    return c;
  }

  /** Connections in the share (not yet signed in, on a listener that requires the signal). */
  get notSignedIn(): number {
    return this.inShare;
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
      if (!this.perKey.has(k)) {
        const b = this.refill(this.buckets, k, now, this.limits.perAddress, this.limits.newPerAddressPerMinute);
        if (b.tokens + (b.parked ?? 0) >= this.limits.perAddress) this.buckets.delete(k);
      }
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
