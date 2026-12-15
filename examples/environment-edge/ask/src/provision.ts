/**
 * edge-ask's provisioning surface: its one module, its one role, and the permission surface
 * `substrat push` reads. The owner seat takes `operator`, so whoever signs in first holds every key
 * a person may hold.
 */
import { definePermissions, type RoleDefinition } from '@substrat-run/contracts';
import { ASK_PERMISSIONS } from '../spec/model.js';
import { ASK_PERM, askModule } from './module.js';

export const MODULES = [askModule];

export const ROLES: RoleDefinition[] = [
  { key: 'operator', permissions: [ASK_PERM.ask, ASK_PERM.receive], source: 'vertical' },
];

export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: [],
  keys: ASK_PERMISSIONS,
});
