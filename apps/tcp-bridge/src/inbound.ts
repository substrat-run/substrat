/**
 * The inbound-connection contract: what protocol code (IMAP now, SMTP later) is written against,
 * whichever way a TCP connection reached Cloudflare. docs/rfc/region-tcp-bridge.md §14.
 *
 * Two hosts implement it:
 *   - `host-websocket.ts`: inside a Durable Object, over the region bridge's signed WebSocket.
 *     The object may hibernate between events.
 *   - `host-socket.ts`: inside a Worker's `connect()` handler, as Cloudflare Spectrum calls it
 *     and as workerd calls it. Nothing sleeps.
 *
 * The contract is push-shaped (the host calls the handler on each event) because only that
 * shape survives a sleep: a handler that pulled with `read()` would be holding a promise across
 * the hibernation that ends it.
 *
 * The rule a handler keeps: **anything not saved with `save()` may be gone at the next event
 * once `release()` has been called.** Between `hold()` and `release()` the host keeps the
 * handler object in memory, so partial lines, literals and queued output may live in fields.
 * A host that never sleeps keeps it in memory always, and `hold`/`release` cost nothing; so
 * the contract never requires a sleep, it only allows one.
 */

export interface InboundInfo {
  /** 32 lowercase hex digits, unique per connection; the same in both hosts' logs. */
  readonly id: string;
  /**
   * The server name this connection is for. Neither host sees TLS's SNI today, so both take it
   * from configuration for the listener (the bridge's port, or the Spectrum application).
   */
  readonly serverName: string;
  /** The client, and what vouches for the address. */
  readonly client: {
    readonly address: string;
    readonly port: number;
    /** `bridge-signature`: signed by a region node. `socket`: the accepted socket's peer. */
    readonly vouchedBy: 'bridge-signature' | 'socket';
  };
  /**
   * True when TLS was ended before the bytes reach the handler (the bridge, workerd's implicit
   * TLS, or Spectrum's edge TLS). False is whatever the client sent, ciphertext included: no host
   * can upgrade an inbound stream today, so a handler for a TLS port refuses it.
   */
  readonly tlsEnded: boolean;
}

export interface Inbound<S> extends InboundInfo {
  /** The state saved last, as of this event. A host that slept reads it back from storage. */
  readonly state: S;
  /** Saves state that must survive a sleep. Serialised as JSON; at most 8 KiB. */
  save(state: S): void;

  /** Queues bytes to the client. Resolves when the host's back-pressure window has room again. */
  write(data: Uint8Array | string): Promise<void>;
  /** Closes the connection once bytes already written are on their way. `reason` is logged, never sent. */
  close(reason: string): void;

  /**
   * Calls the handler's `timeout` once, `ms` from now, unless set again first or cleared with
   * `null`. One per connection, kept by the host, so it holds across a sleep: this is how a
   * handler bounds time before sign-in, or a literal that stops arriving.
   */
  deadline(ms: number | null): void;

  /** Keeps the handler object in memory until `release()`. Use while holding unsaved bytes. */
  hold(): void;
  release(): void;

  /**
   * The client has signed in. Tells the host, which tells the bridge, so a connection that never
   * signs in counts against the share the node keeps for those (`preAuthShare`, RFC §7). Optional,
   * and a no-op where there is no bridge to tell, or the bridge did not offer the signal
   * (`x-bridge-features`). Call it once, right after a sign-in succeeds and before its OK is written.
   */
  signedIn?(): void;

  /** Delivers what the app publishes to `topic` to the handler's `notify`. */
  subscribe(topic: string): Promise<void>;
  unsubscribe(topic: string): Promise<void>;
}

/** What protocol code implements. A new handler object is made per connection, and again after a sleep. */
export interface InboundHandler<S> {
  /** The state of a connection before anything happened. */
  initial(info: InboundInfo): S;
  /** The connection is open: write a greeting here. */
  open(c: Inbound<S>): Promise<void>;
  /** Bytes from the client, split anywhere. The next call waits for this one. */
  data(c: Inbound<S>, bytes: Uint8Array): Promise<void>;
  /** The client half-closed its side. */
  end(c: Inbound<S>): Promise<void>;
  /** The host is going away (a release, a restart): say goodbye in the protocol's words and close. */
  drain(c: Inbound<S>): Promise<void>;
  /** Something the app published to a topic this connection subscribed to. */
  notify(c: Inbound<S>, topic: string, payload: unknown): Promise<void>;
  /** The deadline set with `deadline()` has passed. */
  timeout(c: Inbound<S>): Promise<void>;
  /**
   * The connection has ended, for whatever cause: `reason` is `peer` (the client or the bridge
   * closed, an idle limit, a reset, a bridge restart), `error`, or what `close()` was given. Optional.
   * A host calls it **at most once** per connection, after the last event, and writes made in it go
   * nowhere. It is not a guarantee: if the object holding the connection is lost (the host dies, a
   * node is cut off) no host is left to call it. So anything a handler counts from it, such as a
   * session per account, is a claim that needs an expiry of its own, renewed while the connection is
   * alive, and must not wait for this call alone to be released.
   */
  closed?(c: Inbound<S>, reason: string): Promise<void>;
}

export type HandlerFactory<S> = () => InboundHandler<S>;

/** The largest saved state, in bytes of JSON; under a hibernatable WebSocket's 16 KiB attachment. */
export const MAX_STATE = 8 * 1024;

/** Throws when `state` is over MAX_STATE, counted in UTF-8 bytes as storage counts them. */
export function checkStateSize(state: unknown): void {
  if (new TextEncoder().encode(JSON.stringify(state)).byteLength > MAX_STATE) throw new Error('state too large');
}
