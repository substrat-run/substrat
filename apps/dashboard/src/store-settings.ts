/**
 * How the dashboard answers a store's settings refusal (D-100).
 *
 * The three settings routes forward to the control plane, which answers a store's refusal as a
 * problem document: the driver's own sentence as its `detail`, the store's `storeCode` beside it,
 * and a conflict's `revision`, the one stored now. A page needs all three, to show the sentence as
 * the driver wrote it, to tell a conflict from a refused document, and to offer to reload. The
 * worker's general rule keeps only a plane refusal's status and sentence, so these routes relay
 * the refusal through this error instead.
 */
import { ControlPlaneError, storeSettingsExtensionsOf } from './authority.js';

/** A plane refusal of a settings call, kept whole: its status, its sentence and what the store added. */
export class StoreSettingsRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The store's own `storeCode`, and a conflict's `revision` (`null` when the store holds none). */
    readonly extensions: { readonly storeCode?: string; readonly revision?: string | null },
  ) {
    super(message);
    this.name = 'StoreSettingsRefused';
  }
}

/**
 * The refusal a failed settings call is answered with: the plane's 4xx kept whole. Anything else
 * (an unreachable plane, a 5xx, an error of this side) is returned as it came, for the worker's own
 * rule to answer.
 */
export function relayedStoreSettingsFailure(error: unknown): unknown {
  if (!(error instanceof ControlPlaneError) || error.malformed || error.status < 400 || error.status > 499) return error;
  return new StoreSettingsRefused(error.status, error.message, storeSettingsExtensionsOf(error.body));
}
