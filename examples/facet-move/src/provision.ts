/**
 * The fixture's provisioning surface: its one module, its one role, and the permission surface
 * `substrat push` reads (`substrat.permissions` in package.json). The owner seat takes `operator`;
 * the schedule's key is its system principal's alone.
 */
import { definePermissions, HOME_SCOPE_TYPE, type RoleDefinition } from '@substrat-run/contracts';
import { MOVE_PERMISSIONS } from '../spec/model.js';
import { CHILD_TYPE, MOVE_PERM, moveModule } from './module.js';

export const MODULES = [moveModule];

export const ROLES: RoleDefinition[] = [{ key: 'operator', permissions: [MOVE_PERM.read, MOVE_PERM.write], source: 'vertical' }];

/** An install is a `home` scope. It may hold `desk` children, which run the same module on data of their own. */
const held = { modules: MODULES.map((m) => m.manifest.id), roles: ROLES.map((r) => r.key) };
const scopeTypes = [
  { name: HOME_SCOPE_TYPE, ...held, children: [CHILD_TYPE] },
  { name: CHILD_TYPE, ...held },
];

export const permissions = definePermissions({ modules: MODULES, roles: ROLES, entityGrants: [], keys: MOVE_PERMISSIONS, scopeTypes });
