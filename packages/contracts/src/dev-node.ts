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

/**
 * #3466: the var that marks a local run of `substrat serve`, and nothing else sets. Serve sets it only
 * when a project opts its broker into the supervisor (`substrat.entry.broker: "supervised"`), and
 * refuses a project that declares it. It is in the platform's `SUBSTRAT_` namespace, which a pushed
 * bundle may not declare and an env spec may not name, so a hosted script carries it only if platform
 * code put it there, and none does.
 *
 * Its value names the dev node exactly (`LOCAL_SERVE_MARKER`). A scope supervisor reads it as a
 * standalone script's evidence beside the platform credential serve binds for the local internal
 * routes, and only with no control plane configured and the dev node's own tenant and scope pinned
 * (`localServeStandalone` in adapter-cloudflare). It authorises nothing else.
 */
export const LOCAL_SERVE_MARKER_VAR = 'SUBSTRAT_LOCAL_SERVE';
export const LOCAL_SERVE_MARKER = `${DEV_NODE_TENANT_ID}/${DEV_NODE_SCOPE_ID}`;
