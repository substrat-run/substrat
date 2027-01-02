import { definePermissions, permissionKey, type RoleDefinition } from '@substrat-run/contracts';
import { GATE_PERMISSIONS } from '../spec/model.js';
import { gateModule } from './module.js';

export const MODULES = [gateModule];
export const ROLES: RoleDefinition[] = [{ key: 'operator', permissions: [permissionKey.parse('gate:try')], source: 'vertical' }];
export const permissions = definePermissions({ modules: MODULES, roles: ROLES, entityGrants: [], keys: GATE_PERMISSIONS });
