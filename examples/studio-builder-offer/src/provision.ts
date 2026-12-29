/**
 * The fixture's provisioning surface: its one module, its one role, and the permission surface `substrat push`
 * reads (`substrat.permissions` in package.json). The owner seat takes `admin`. `studio:answer` is held by the
 * module's system principal alone, by the offer.
 */
import { definePermissions, type RoleDefinition } from '@substrat-run/contracts';
import { BUILDER_PERMISSIONS } from '../spec/model.js';
import { BUILDER_PERM, builderModule } from './module.js';

export const MODULES = [builderModule];

export const ROLES: RoleDefinition[] = [{ key: 'admin', permissions: [BUILDER_PERM.manage, BUILDER_PERM.read, BUILDER_PERM.shelf], source: 'vertical' }];

export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: [],
  keys: [...BUILDER_PERMISSIONS],
});
