/**
 * edge-answer's provisioning surface: its one module, its one role, and the permission surface
 * `substrat push` reads. The owner seat takes `operator`, so whoever signs in first holds every key
 * a person may hold.
 */
import { definePermissions, type RoleDefinition } from '@substrat-run/contracts';
import { ANSWER_PERMISSIONS } from '../spec/model.js';
import { ANSWER_PERM, answerModule } from './module.js';

export const MODULES = [answerModule];

export const ROLES: RoleDefinition[] = [
  { key: 'operator', permissions: [ANSWER_PERM.give, ANSWER_PERM.read], source: 'vertical' },
];

export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: [],
  keys: ANSWER_PERMISSIONS,
});
