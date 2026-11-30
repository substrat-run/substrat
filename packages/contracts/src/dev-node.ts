/**
 * The address a generated worker entry gives an un-routed local request (#3378, #3525).
 *
 * Hosted, the router asserts which (tenant, scope) a request is for. A local run has no router,
 * so under `ALLOW_DEV_NODE` the entry answers every request from this one fixed node, and
 * `substrat serve` provisions, seeds and signs in that same node. One copy, because the two
 * must agree: the emitter writes these into every generated entry, and the CLI provisions them.
 *
 * An address, never an identity: nothing here says who is signed in.
 */
export const DEV_NODE_TENANT_ID = '01JZ00000000000000000DEV01';
export const DEV_NODE_SCOPE_ID = '01JZ00000000000000000DEV02';
