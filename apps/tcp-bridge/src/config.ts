/** The bridge's configuration, as the `CONFIG` binding carries it. Free of runtime types, so node-side tools import it too. */

export interface Listener {
  name: string;
  /** The app URL this listener's connections are carried to. Never taken from the client. */
  target: string;
}

export interface Limits {
  /** Connections one source may hold at once. A source is an IPv4 address or an IPv6 /64. */
  perAddress: number;
  /** New connections a source may open a minute, refilled evenly; the burst is `perAddress`. */
  newPerAddressPerMinute: number;
  total: number;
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
 * connection costs at most a minute before sign-in. The per-person bound is the app's.
 */
export const DEFAULT_LIMITS: Limits = {
  perAddress: 200,
  newPerAddressPerMinute: 120,
  total: 3000, // about 160 KB each, under the unit's 768 MB cap with room (RFC §12, load trial)
  sources: 50_000,
  firewallSources: 500_000,
  idleMs: 31 * 60_000,
  stallMs: 60_000,
  upgradeMs: 10_000,
  pingMs: 5 * 60_000,
  drainMs: 10_000,
};
