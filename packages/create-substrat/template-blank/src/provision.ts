import { definePermissions, type RoleDefinition } from '@substrat-run/contracts';
import { blankAppModule } from './module.js';
import { APP_PERM } from './manifest.js';
import { APP_PERMISSIONS } from './operations.js';

// ============================================================================
// The app's PROVISIONING surface — modules, roles and grant shapes, with NO node imports, so
// the Cloudflare worker (src/worker.generated.ts) can bundle it and `substrat push` can read the
// permission registry from it (package.json `substrat.permissions`).
// ============================================================================

/** The modules this app runs, in registration order — registered by both hosts and read by the permission checkpoint. */
export const MODULES = [blankAppModule];

/** Entitlements are default-deny: one key per module this app runs, and the app's own is its slug. */
export const ENTITLEMENT_KEYS = ['blankapp'];

/** The app's role table — identical in every tenant, so a plain constant the permission snapshot can render. */
export const ROLES: RoleDefinition[] = [{ key: 'owner', permissions: [APP_PERM.use], source: 'vertical' }];

/** Which role the installing owner holds — what /internal/provision assigns. */
export const OWNER_ROLE_KEY = 'owner';

/**
 * The single typed source for the app's permission surface, read by the permission checkpoint
 * and `substrat push`. `keys` is the array `src/operations.ts` hands `defineOperations`, so
 * `definePermissions` throws at module load if it and `MODULES` disagree in either direction.
 */
export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: [],
  keys: APP_PERMISSIONS,
});
