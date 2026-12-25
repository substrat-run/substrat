/**
 * The egress worker's deployment entry.
 *
 * The split is the router's (`apps/router/src/index.ts`): `fetch` is the outbound worker
 * (`worker.ts`, which imports nothing from the workers runtime so its tests run in plain node), and
 * `PassPublicReads` is the named entrypoint only a script carrying the pass box is bound to (D-86),
 * and `EgressGate` the one a pushed script is bound to as its egress gate (D-91), and
 * `PlatformConnectionCalls` the one the control plane sends its own calls to a connection's storage
 * through (#4315).
 * A named entrypoint must be exported from the script's main module, which is why this file exists
 * rather than the class living beside the fetch handler.
 */
export { default, PublicReadBudget } from './worker.js';
export { PassPublicReads } from './pass-public-reads-entry.js';
export { EgressGate } from './egress-gate-entry.js';
export { PlatformConnectionCalls } from './platform-connection-calls-entry.js';
export type { Env, OutboundPolicy } from './worker.js';
