/** The bridge's configuration, as the `CONFIG` binding carries it. Free of runtime types, so node-side tools import it too. */

export interface Listener {
  name: string;
  /** The app URL this listener's connections are carried to. Never taken from the client. */
  target: string;
}

export interface Limits {
  perAddress: number;
  newPerAddressPerMinute: number;
  total: number;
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
