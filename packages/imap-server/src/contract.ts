/**
 * What the handler uses of the inbound-connection contract (`@substrat-run/inbound-connection`, RFC §14),
 * declared structurally so this package depends on no app. `test/contract.test.ts` holds the real types
 * assignable to these, so a change to the contract that breaks the handler fails the build.
 */
export interface ConnectionInfo {
  readonly id: string;
  readonly serverName: string;
  readonly client: { readonly address: string; readonly port: number; readonly vouchedBy: 'bridge-signature' | 'socket' };
  readonly tlsEnded: boolean;
}

export interface Connection<S> extends ConnectionInfo {
  readonly state: S;
  save(state: S): void;
  write(data: Uint8Array | string): Promise<void>;
  close(reason: string): void;
  deadline(ms: number | null): void;
  hold(): void;
  release(): void;
  subscribe(topic: string): Promise<void>;
  unsubscribe(topic: string): Promise<void>;
  /** Tells the host the client has signed in, once; a host that has no use for it leaves it out. */
  signedIn?(): void;
}

export interface Handler<S> {
  initial(info: ConnectionInfo): S;
  open(c: Connection<S>): Promise<void>;
  data(c: Connection<S>, bytes: Uint8Array): Promise<void>;
  end(c: Connection<S>): Promise<void>;
  drain(c: Connection<S>): Promise<void>;
  notify(c: Connection<S>, topic: string, payload: unknown): Promise<void>;
  timeout(c: Connection<S>): Promise<void>;
  /** The connection has ended, for whatever cause; called at most once, after the last event, and not guaranteed. */
  closed?(c: Connection<S>, reason: string): Promise<void>;
}
