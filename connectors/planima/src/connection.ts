import type { ConnectionContext } from '@substrat-run/kernel';
import type { PlanimaBinding } from './index.js';

/**
 * What the Planima connector is handed: one connection's worth of the platform per call, and
 * nothing that reaches past it (#3377). No `ScopeHost`, no `HostAdmin`, no tenant to choose. The
 * platform builds these; the connector only names their shape, from kernel types that exist at its
 * peer floor.
 */

/** The binding verbs: this connection's state, and whether it holds a key in one of its scopes. */
export interface PlanimaBindingDoor {
  readonly state: ConnectionContext['state'];
  /**
   * Whether THIS connection holds `permission` on the scope, read off the tuples the landing invoke
   * is gated on (`connectionGrantsInScope`), not off a directory row that may not have reached it.
   */
  holds(target: { tenantId: string; scopeId: string; permission: string }): Promise<boolean>;
}

/**
 * A sweep of one connection, in the `sweep-connection` role's shape (#3376): the connection, its
 * credential and its recorded egress, and every binding the call carries. No state and no scope
 * door: the connector answers what each scope should land ({@link PlanimaConnectionSweep}), and the
 * platform lands it in that scope, as the connection, through the binding's operation.
 *
 * The bindings are Planima's own records, which carry its options (organization, currency, window)
 * and its cursor beside the operation. Over the contract (#3377) they are rebuilt from the call:
 * the binding it carries, and the cursor in the state it carries (`planimaBindingFromCall`).
 */
export interface PlanimaSweepContext extends Pick<ConnectionContext, 'connection' | 'secret' | 'fetch'> {
  readonly bindings: readonly PlanimaBinding[];
  /** Per scope, the row that says how far a read of a plan too large for one pass has come. */
  readonly walks?: ReadonlyMap<string, unknown>;
}

/**
 * One binding as the platform carries it into a `sweep-connection` call (#3377), read off the
 * connection's state by the connector (`planimaConnectionBindings`), so the platform never learns
 * Planima's keys: the contract's binding, where the connection lives (the platform opens it there,
 * and refuses any other), and the state entries the call carries for it (the binding's own row,
 * whose cursor the answer rewrites once every page of the scope landed, and the progress of a plan too
 * large for one pass).
 */
export interface PlanimaCallBinding {
  readonly binding: {
    scopeId: string;
    operation: string;
    permission: string;
    options: Record<string, unknown>;
    declared: Record<string, unknown>;
    boundAt: string;
  };
  readonly at: { tenantId: string; vertical: string };
  readonly state: readonly { key: string; value: unknown }[];
}
