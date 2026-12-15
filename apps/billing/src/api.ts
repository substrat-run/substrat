/**
 * The billing app's OpenAPI document — derived, not authored.
 *
 * Served at `/api/openapi.json` by the generated entry, and written to the checked-in `openapi.json`
 * that `pnpm lint:api --check` holds against drift.
 */
import { apiCatalogFrom, buildOpenApiDocument } from '@substrat-run/contracts';
import { billingOperations } from '../spec/model.js';
import { billingManifest } from './manifest.js';

// `billing/land-card` declares no `http`: the Stripe connection reaches it through its binding, and
// no route here answers it. Left in, the document would describe a path nothing serves.
const { 'billing/land-card': _land, ...served } = billingOperations;

export const API = apiCatalogFrom(served, {
  'billing/list-cards': { tag: 'Cards', description: "Every team's card on file, for the platform team's support." },
});

export const API_DOCUMENT = buildOpenApiDocument(
  {
    title: 'Billing',
    version: billingManifest.version,
    description: "The platform's billing app: each team's card on file, and the standing it reports to the control plane.",
  },
  API,
);
