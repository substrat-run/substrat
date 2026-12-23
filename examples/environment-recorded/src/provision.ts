/**
 * The fixture's provisioning surface: its one module, its one role, and the permission surface
 * `substrat push` reads (`substrat.permissions` in package.json). The owner seat takes `operator`,
 * so whoever signs in first holds the keys a person presses the buttons with. `commerce:record` is
 * the connection's, never a person's: the platform grants it to the connection that is bound.
 */
import { definePermissions, type RoleDefinition } from '@substrat-run/contracts';
import { FIXTURE_PERMISSIONS } from '../spec/model.js';
import { FIXTURE_PERM, fixtureModule } from './module.js';

export const MODULES = [fixtureModule];

export const ROLES: RoleDefinition[] = [
  { key: 'operator', permissions: [FIXTURE_PERM.complete, FIXTURE_PERM.connect], source: 'vertical' },
];

export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: [],
  keys: FIXTURE_PERMISSIONS,
});
