/**
 * The names the trusted gate path reads (D-91). They live outside the worker entry because workerd
 * reads every export of an entry module as an entrypoint, and a string is not one.
 */

/**
 * The caller a platform exit names on a call through the gate: the tenant, the scope and whether the
 * scope is the install, as JSON. Read only on the trusted path ({@link GATED_FENCE_VAR} on and the
 * upload's `isolated` mark), and removed from every call before anything is sent, read or not.
 */
export const GATED_CALLER_HEADER = 'x-substrat-egress-caller';

/** The fence's switch for the trusted gate path. Anything but `on` keeps every gated call refused. */
export const GATED_FENCE_VAR = 'GATED_FENCE';
