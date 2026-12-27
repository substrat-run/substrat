/**
 * The fixture's provisioning surface: the protocol engine, its one module, its one role, and the
 * permission surface `substrat push` reads (`substrat.permissions` in package.json). The owner seat takes
 * `operator`, so whoever signs in first holds the keys a person presses the buttons with. The signature
 * itself is recorded by the connection, with the grants the platform gives it, never by a person.
 */
import { definePermissions, type RoleDefinition } from '@substrat-run/contracts';
import { PROTOCOL_PERM, protocolModule } from '@substrat-run/engine-protocol';
import { FIXTURE_PERMISSIONS } from '../spec/model.js';
import { FIXTURE_PERM, fixtureModule } from './module.js';

export const MODULES = [protocolModule, fixtureModule];

export const ROLES: RoleDefinition[] = [
  { key: 'operator', permissions: [FIXTURE_PERM.ask, FIXTURE_PERM.read], source: 'vertical' },
];

export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: [],
  // The engine's keys are declared by its module, so they are listed here with the fixture's own.
  keys: [...FIXTURE_PERMISSIONS, ...Object.values(PROTOCOL_PERM)],
});
