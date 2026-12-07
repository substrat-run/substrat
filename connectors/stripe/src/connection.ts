import type { ConnectionContext } from '@substrat-run/kernel';

/**
 * What the Stripe connector is handed: one connection's worth of the platform per call, and nothing
 * that reaches past it (#3377). No `ScopeHost`, no `HostAdmin`, no tenant to choose. The platform
 * builds these from its host (`@substrat-run/control-plane-api`'s first-party connection doors); the
 * connector only names their shape, from kernel types that exist at its peer floor.
 *
 * Stripe's ledger (the reference claims, the checkout rows, the webhook row) is written by compare
 * and swap: a reference claimed by one request and published only while the claim still stands is
 * what keeps two payable sessions from being opened for one order. So its state carries `swap`
 * beside the kernel's three verbs, and every call that touches the ledger runs in the control
 * plane's process, against the live state. The sweep's `reconcile` alone may instead be carried its
 * rows (#3377), and answers its write as a compare-and-swap the platform applies (`stripeCallState`).
 */

/** This connection's own state, with a compare-and-swap write. */
export type StripeState = ConnectionContext['state'] & {
  /**
   * Write `value` (`null` deletes) only while the row still holds `expected` (`undefined` for no
   * row, `null` for a tombstone). Answers whether it wrote.
   */
  swap(key: string, expected: unknown, value: unknown): Promise<boolean>;
};

/** A door into one scope of this connection's tenant and vertical, as the connection: its grants decide. */
export interface StripeScopeDoor {
  invoke(operation: string, input?: unknown): Promise<unknown>;
}

/** An opened Stripe connection: its credential, a recorded `fetch`, its state, and doors into its scopes. */
export interface StripeConnection extends ConnectionContext {
  readonly state: StripeState;
  /**
   * A scope of this connection's tenant and vertical, as the connection. The platform binds it to
   * this connection, so a scope it may not reach is refused there, whatever id a row names.
   */
  scope(scopeId: string): Promise<StripeScopeDoor>;
}

/**
 * A connection the caller already knows the row of (a checkout, opened for the row the relay chose).
 * Its state reads without opening anything, so a scope that is not bound is refused before the
 * credential is opened or Stripe is called.
 */
export interface StripeConnectionDoor {
  readonly connectionId: string;
  readonly state: StripeState;
  open(): Promise<StripeConnection>;
}

/**
 * A call that starts from a bare connection id (the sweep, the webhook): its state, and an opener
 * that takes where the connection's own rows say it lives and on which Stripe account. The platform
 * opens the connection there only if it IS `connectionId`: a connection revoked and replaced under
 * the same key is another connection, and this door refuses it.
 */
export interface StripeReturnDoor {
  readonly connectionId: string;
  readonly state: StripeState;
  open(at: { tenantId: string; vertical: string; externalAccountRef?: string | null }): Promise<StripeConnection>;
}

/**
 * The sweep's door (#3377): the return door, opened once by the pass (to register the webhook, on the
 * account its rows name), and `reconcile`, by which each checkout row the pass reads is one call of the
 * contract's `reconcile` role, made by the platform over the connection the pass opened: the row's
 * checkout as the call's record and the scope it names as the call's one scope, with the live state and
 * a door into that scope alone beside it. What the call threw reaches the sweep as thrown.
 */
export interface StripeSweepDoor extends StripeReturnDoor {
  reconcile(target: { record: string; scopeId: string }): Promise<unknown>;
}
