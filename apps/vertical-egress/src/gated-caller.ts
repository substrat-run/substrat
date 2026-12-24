/**
 * The names the trusted gate path reads (D-91). They live outside the worker entry because workerd
 * reads every export of an entry module as an entrypoint, and a string is not one.
 */
import { EGRESS_CALLER_HEADER } from '@substrat-run/contracts/egress-gate';

/**
 * The caller a platform exit names on a call through the gate (contracts' `EGRESS_CALLER_HEADER`, written by
 * adapter-cloudflare's `SubstratFacetEgress` and the routes module's `SubstratRoutesEgress`): the tenant
 * and the scope, as JSON. Read only on the trusted path ({@link GATED_FENCE_VAR} on, and the upload's
 * `isolated` mark on a host build this fence trusts), and even then only as which scope: the directory
 * confirms the rest. Removed from every call before anything is sent, read or not.
 */
export const GATED_CALLER_HEADER = EGRESS_CALLER_HEADER;

/** The fence's switch for the trusted gate path. Anything but `on` keeps every gated call refused. */
export const GATED_FENCE_VAR = 'GATED_FENCE';
