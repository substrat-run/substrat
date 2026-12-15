/**
 * The billing app's permission surface, as a build-time fact.
 *
 * Read by the permission checkpoint (`pnpm lint:permissions`) and by `substrat push`, discovered
 * through `package.json` `substrat.permissions`, and handed to the host the entry builds, so the
 * reviewed artifact cannot drift from what runs.
 *
 * One role. `owner` is the platform team's staff, who may read every team's card row for support.
 * `billing:land-card` is in no role: the Stripe connection holds it, through the manifest's landing.
 * No entity-narrowed grants: nothing here is shared per row.
 */
import { definePermissions, type RoleDefinition } from '@substrat-run/contracts';
import { BILLING_PERMISSIONS } from '../spec/model.js';
import { BILLING_PERM } from './manifest.js';
import { billingModule } from './module.js';

export const MODULES = [billingModule];

export const ROLES: RoleDefinition[] = [{ key: 'owner', permissions: [BILLING_PERM.read], source: 'vertical' }];

/** `keys` is the same array `spec/model.ts` hands `defineOperations`; `definePermissions` throws if they part. */
export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: [],
  keys: BILLING_PERMISSIONS,
});
