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
 * A sweep of one connection, in the `sweep-connection` role's shape (#3376): the connection, and
 * every binding the platform sweeps in this call. No scope door: the connector answers what each
 * scope should land ({@link PlanimaConnectionSweep}), and the platform lands it in that scope, as
 * the connection, through the binding's operation.
 *
 * The bindings are Planima's own rows (`listPlanimaBindings`), which carry its options (organization,
 * currency, window) and its cursor beside the operation, so the platform hands them on as it read them.
 */
export interface PlanimaSweepContext extends ConnectionContext {
  readonly bindings: readonly PlanimaBinding[];
}
