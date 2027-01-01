/**
 * The fixture's provisioning surface: its one module, its one role, and the permission surface
 * `substrat push` reads (`substrat.permissions` in package.json). The owner seat takes `operator`;
 * the schedule's key is its system principal's alone.
 */
import { definePermissions, type RoleDefinition } from '@substrat-run/contracts';
import { MOVE_PERMISSIONS } from '../spec/model.js';
import { MOVE_PERM, moveModule } from './module.js';

export const MODULES = [moveModule];

export const ROLES: RoleDefinition[] = [{ key: 'operator', permissions: [MOVE_PERM.read, MOVE_PERM.write], source: 'vertical' }];

export const permissions = definePermissions({ modules: MODULES, roles: ROLES, entityGrants: [], keys: MOVE_PERMISSIONS });
