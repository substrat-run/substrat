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
   * newcomer makes room: the oldest not-signed-in connection of the source holding most is closed (a
   * newcomer whose own source holds as much is refused).
   */
  preAuthShare: number;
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
  /**
   * How long a write to the client may make no progress, and the flush limit of a clean end: a client too slow to take what is
   * queued within it is ended, and the end is an abort, so it looks like the cut it is.
   */
  stallMs: number;
  upgradeMs: number;
  pingMs: number;
  /** After a drain, how long the app has to say goodbye. When it runs out with the app not closed, the end is a cut, whatever is queued; an idle client sees one too. */
  drainMs: number;
  /**
   * After the bridge closes its WebSocket, how long the app has to close its end before the bridge ends the connection to it.
   * If the client drops and the app has not read for longer than this, the app can lose the end of the client's upload and
   * sees the connection lost (1006).
   */
  appCloseMs: number;
  /**
   * After a clean end has written its last byte and before it sends its own end, the bridge reads and discards what the client
   * still sends, until the client has sent nothing for an eighth of `lingerMs`, `lingerMs` have passed, or `lingerBytes` have
   * come. A socket closed with received data unread makes the system reset the connection, and the client then loses what it
   * had been sent but not yet read. A client still sending past either bound is closed on, as before.
   */
  lingerMs: number;
  lingerBytes: number;
  /** How long a connection's place is kept while its socket is being closed; then the place is freed. */
  closeMs: number;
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
  bufferBudget: 32 * 1024 * 1024,
  total: 3000, // about 160 KB each, under the unit's 768 MB cap with room (RFC §12, load trial)
  sources: 50_000,
  firewallSources: 500_000,
  idleMs: 31 * 60_000,
  stallMs: 60_000,
  upgradeMs: 10_000,
  pingMs: 5 * 60_000,
  drainMs: 10_000,
  appCloseMs: 3_000,
  closeMs: 3_000,
  lingerMs: 2_000,
  lingerBytes: 1024 * 1024,
};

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
  positive('perPrefix');
  positive('newPerPrefixPerMinute');
  positive('bufferBudget');
  positive('appCloseMs');
  positive('closeMs');
  positive('lingerMs');
  positive('lingerBytes');
  return out;
}
