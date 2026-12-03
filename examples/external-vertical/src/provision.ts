/**
 * This vertical's provisioning surface: the modules it composes, its roles, and the permission
 * surface built from both. Node-free, because the generated worker entry bundles it, and
 * `substrat push` reads the permission registry from it (`substrat.permissions` in package.json).
 */
import { definePermissions, type RoleDefinition } from '@substrat-run/contracts';
import { PERM as WO, workorderModule } from '@substrat-run/engine-workorder';
import { NOTES_PERMISSIONS } from '../spec/model.js';
import { NOTES_PERM, notesModule } from './notes.js';

/**
 * The scope's modules, in registration order: a published engine and your own module. Adding
 * another engine is one import plus one entry here, and its keys in `NOTES_PERMISSIONS`.
 */
export const MODULES = [workorderModule, notesModule];

/** The one role: a member writes and reads notes and reads work orders. */
export const ROLES: RoleDefinition[] = [
  { key: 'member', permissions: [NOTES_PERM.write, NOTES_PERM.read, WO.read], source: 'vertical' },
];

export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: [],
  keys: NOTES_PERMISSIONS,
});
