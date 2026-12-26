/** The bridge's configuration, as the `CONFIG` binding carries it. Free of runtime types, so node-side tools import it too. */

export interface Listener {
  name: string;
  /** The app URL this listener's connections are carried to. Never taken from the client. */
  target: string;
  /**
   * `required` (the default): the app sends `{"t":"auth"}` when a connection signs in, and the share
   * for connections not yet signed in is enforced from the first connection, so a restart under
   * attack cannot fill the node before anyone has signed in. An app that never sends it is held
   * within the share, and the bridge says so once. `none`: the app has no such signal; behaves as
   * before, logged once.
   */
  signInSignal?: 'required' | 'none';
}

export interface Limits {
  /** Connections one source may hold at once. A source is an IPv4 address or an IPv6 /64. */
  perAddress: number;
  /** New connections a source may open a minute, refilled evenly; the burst is `perAddress`. */
  newPerAddressPerMinute: number;
  total: number;
  /**
   * IPv6 only: connections a /48 may hold at once, over all its /64s. A site is given a /48, so
   * the /64 key alone lets one holder open `perAddress` from each of 65,536 of them.
   */
  perPrefix: number;
  /** New connections a /48 may open a minute, over all its /64s; the burst is `perPrefix`. */
  newPerPrefixPerMinute: number;
  /**
   * The share of `total` connections not yet signed in may hold (0.05 to 1), so they can never fill
   * the node for signed-in users, on listeners whose `signInSignal` is `required`. When it is full a
   * newcomer makes room: the oldest not-signed-in connection of the source holding most is closed,
   * unless the newcomer's own source holds most, which is refused.
   */
  preAuthShare: number;
  /**
   * A source group (an IPv4 /24 or an IPv6 /48) is the one a full share turns against only when it
   * holds more than this part of the share (0 to 1), and at least `MIN_GROUP` connections: an office,
   * a campus or a carrier address is one group, and a crowd behind it must not be what is closed
   * first. Otherwise the oldest connection of the whole share is closed.
   */
  preAuthGroupShare: number;
  /**
   * Pressure: the share is more than `pressureAbove` full (a part of its places), with at least
   * `pressureMinGroups` source groups holding connections not yet signed in, until it falls under
   * `pressureBelow` or the groups under the minimum. While it lasts a source's burst of new
   * connections is cut to `pressureBurst`, so sources that never sign in cannot turn the share over
   * faster than a person signs in; its steady rate (`newPerAddressPerMinute`) is unchanged. A calm
   * node, and one office reconnecting alone (one group), keep the full burst.
   */
  pressureBurst: number;
  /** Milliseconds after pressure was last seen before a burst parked during it is returned. */
  pressureGiveBackMs: number;
  pressureAbove: number;
  pressureBelow: number;
  pressureMinGroups: number;
  /**
   * Bytes the node may hold buffered for all connections together, both directions: output the
   * client has not read, and input the app has not credited. Over it, the slowest connection is
   * closed first (RFC §7). It bounds the live buffers, not the process's resident memory: 32 MB is 128 stuck windows.
   */
  bufferBudget: number;
  /** Sources the bridge remembers at once; a new one is refused while full. */
  sources: number;
  /**
   * Sources the node's firewall remembers at once, per address family; a new one is refused while
   * full. Far above `sources`, because a blind ACK from a spoofed address takes an entry for about
   * 2 s: keeping 500,000 full takes some 250,000 distinct forged ACKs a second (about 100 Mbit/s).
   * Kernel memory, by the structures and not yet measured: about 180 bytes an entry, so up to about
   * 90 MB per family, taken only while entries are held (RFC §13).
   */
  firewallSources: number;
  idleMs: number;
  stallMs: number;
  upgradeMs: number;
  pingMs: number;
  /** After a drain, how long the app has to say goodbye before the bridge closes anyway. */
  drainMs: number;
}

export interface BridgeConfig {
  node: string;
  keyId: string;
  /** By local port, as a string. */
  listeners: Record<string, Listener>;
  allowedTargetHosts: string[];
  /** Tests only: lets a target be plain http on a loopback address. */
  allowLoopbackHttp?: boolean;
  limits?: Partial<Limits>;
}

/**
 * The first values (docs/rfc/region-tcp-bridge.md §7). Per source they are generous on purpose:
 * an office behind one address reconnects all at once when a node drains for a release, and a
 * connection costs at most 15 seconds before sign-in (the app's deadline). The per-person bound is the app's.
 */
export const DEFAULT_LIMITS: Limits = {
  perAddress: 200,
  newPerAddressPerMinute: 120,
  perPrefix: 800,
  newPerPrefixPerMinute: 480,
  preAuthShare: 0.25,
  preAuthGroupShare: 0.1,
  pressureGiveBackMs: 30_000, // a parked burst comes back this long after pressure was last seen
  pressureBurst: 30, // a client opens up to ~10 connections for an account: three accounts at once
  pressureAbove: 0.5,
  pressureBelow: 0.35,
  pressureMinGroups: 5,
  bufferBudget: 32 * 1024 * 1024,
  total: 1000, // about 160 KB each, under the unit's 256 MB cap (RFC §12)
  sources: 50_000,
  firewallSources: 500_000,
  idleMs: 31 * 60_000,
  stallMs: 60_000,
  upgradeMs: 10_000,
  pingMs: 5 * 60_000,
  drainMs: 10_000,
};

/** The fewest connections a source group must hold before a full share turns against it. */
export const MIN_GROUP = 10;

/**
 * What is wrong with a configuration, one line each, or nothing. A value outside its range stops the
 * start (`writeBridge`) and, if one reaches the running bridge anyway, makes it refuse every
 * connection: a limit that is mistyped must never turn into no limit.
 */
export function configProblems(cfg: BridgeConfig): string[] {
  const out: string[] = [];
  for (const [port, l] of Object.entries(cfg.listeners ?? {})) {
    const v = (l as { signInSignal?: unknown }).signInSignal;
    if (v !== undefined && v !== 'required' && v !== 'none')
      out.push(`listeners.${port}.signInSignal must be exactly "required" or "none", not ${JSON.stringify(v)}`);
  }
  const lim = (cfg.limits ?? {}) as Record<string, unknown>;
  const fraction = (k: string) => {
    const v = lim[k];
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1))
      out.push(`limits.${k} must be a number above 0 and at most 1, not ${JSON.stringify(v)}`);
  };
  const positive = (k: string) => {
    const v = lim[k];
    if (v !== undefined && !(typeof v === 'number' && Number.isSafeInteger(v) && v >= 1))
      out.push(`limits.${k} must be a whole number of at least 1, not ${JSON.stringify(v)}`);
  };
  fraction('preAuthShare');
  fraction('preAuthGroupShare');
  positive('perPrefix');
  positive('newPerPrefixPerMinute');
  positive('bufferBudget');
  positive('pressureBurst');
  positive('pressureGiveBackMs');
  positive('pressureMinGroups');
  fraction('pressureAbove');
  fraction('pressureBelow');
  const above = lim.pressureAbove ?? DEFAULT_LIMITS.pressureAbove;
  const below = lim.pressureBelow ?? DEFAULT_LIMITS.pressureBelow;
  if (typeof above === 'number' && typeof below === 'number' && below >= above)
    out.push(`limits.pressureBelow (${below}) must be under limits.pressureAbove (${above}): the band is what keeps pressure from flapping`);
  return out;
}
