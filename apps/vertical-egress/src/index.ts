/**
 * The egress worker's deployment entry.
 *
 * The split is the router's (`apps/router/src/index.ts`): `fetch` is the outbound worker
 * (`worker.ts`, which imports nothing from the workers runtime so its tests run in plain node),
 * `PassPublicReads` is the named entrypoint only a script carrying the pass box is bound to (D-86), and
 * `ModelGate` the one a store script's models binding names (D-101), with its budget object `ModelBudget`.
 * A named entrypoint must be exported from the script's main module, which is why this file exists
 * rather than the class living beside the fetch handler.
 */
export { default, PublicReadBudget } from './worker.js';
export { PassPublicReads } from './pass-public-reads-entry.js';
export { ModelGate } from './model-gate-entry.js';
export { ModelBudget } from './model-budget.js';
export type { Env, OutboundPolicy } from './worker.js';
