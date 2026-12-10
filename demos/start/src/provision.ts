import { definePermissions, type EntityGrantShape, type PermissionKey, type RoleDefinition } from '@substrat-run/contracts';
import { startModule } from './module.js';
import { START_PERM } from './manifest.js';
import { START_PERMISSIONS } from './operations.js';

// The config surface `substrat push` uploads; empty today.
export { START_ENV as envSpec } from './manifest.js';

// ============================================================================
// Start's PROVISIONING surface: modules, roles, service accounts and grant
// shapes, with no node imports. What `substrat push` and the permission
// checkpoint (PERMISSIONS.md) read.
// ============================================================================

/** One module. Start composes no engine (see `src/entities.ts`, `tur`). */
export const MODULES = [startModule];

export const ENTITLEMENT_KEYS = ['start'];

/**
 * The roles. Named for who holds them, in ASCII (a role key is an identifier).
 *
 * - `start-personal`: Substrat's staff, and the installing owner. Counters only: never a
 *   conversation, never a draft.
 * - `besokare`: the shared anonymous visitor, a service account. Its keys are useless without a
 *   dialog key, which every one of its operations also checks.
 * - `lanklasare`: the share link, a service account. Reads one draft by its share key.
 * - `assistent`: the assistant, a service account and a SYSTEM-held role: `dialog:assistera` is
 *   declared `holder: 'system'`, so no person's role may carry it and the permission lint
 *   refuses one that tries.
 * - `utkastagare`: a person signed in through the dashboard's login, given at open sign-up. Can
 *   claim a draft they hold the dialog key to; what they then read is the `utkast` shape below.
 */
export const ROLES: RoleDefinition[] = [
  { key: 'start-personal', permissions: [START_PERM.raknare], source: 'vertical' },
  {
    key: 'besokare',
    permissions: [START_PERM.starta, START_PERM.svara, START_PERM.glomma, START_PERM.redigera, START_PERM.dela],
    source: 'vertical',
  },
  { key: 'lanklasare', permissions: [START_PERM.lasDelat], source: 'vertical' },
  { key: 'assistent', permissions: [START_PERM.assistera], source: 'vertical', holder: 'system' },
  { key: 'utkastagare', permissions: [START_PERM.taOver], source: 'vertical' },
];

/** The installing owner's role: Substrat's own staff, who see the counters. */
export const OWNER_ROLE_KEY = 'start-personal';

/** The role open sign-up gives a person the dashboard's login admits. */
export const SIGN_UP_ROLE = 'utkastagare';

/**
 * The service accounts the door mints at provision, one principal each, holding the role its
 * name says. Every unauthenticated request acts as one of them (`src/entry-routes.ts`).
 */
export const SERVICE_ROLES = ['besokare', 'lanklasare', 'assistent'] as const;
export type ServiceRole = (typeof SERVICE_ROLES)[number];

/** What a person holds on a draft they claimed. */
export const UTKAST_SHAPE: PermissionKey[] = [START_PERM.las, START_PERM.andra];

/**
 * The one entity grant shape. A person who claims a draft is given it on that draft
 * (`grantDeclaredShape` in the claim route). Bootstrap with a table holder: the row names who
 * claimed it (`overtagen_av`), so the reconcile finds every holder and tops them up when the
 * shape grows.
 */
export const ENTITY_GRANTS: EntityGrantShape[] = [
  {
    entityType: 'utkast',
    permissions: UTKAST_SHAPE,
    bootstrap: true,
    holder: { table: 'start_utkast', idColumn: 'id', principalColumn: 'overtagen_av' },
  },
];

export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: ENTITY_GRANTS,
  keys: START_PERMISSIONS,
});
