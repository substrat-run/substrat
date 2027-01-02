/**
 * The fixture's provision module (`substrat.permissions`): an app that takes its people from another, so
 * it keeps none of their names and reads them with `ctx.personProfile`.
 */
import { definePermissions, moduleManifest, principalId, type PermissionKey, type RoleDefinition } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, type ModuleRegistration } from '@substrat-run/kernel';
import { fixtureOperations } from './spec/model.js';

const READ = 'people:read' as PermissionKey;

export const MODULES: ModuleRegistration[] = [
  {
    manifest: moduleManifest.parse({
      id: '@fixture/people',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: READ, description: "read a person's name" }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'people-fixture',
    }),
    migrations: [],
    ...operationsFor(fixtureOperations)({
      'people-fixture/who': async (ctx, input) => {
        assertAllowed(await ctx.check(READ));
        return { profile: await ctx.personProfile(principalId.parse(input.principal)) };
      },
    }),
  },
];

export const OWNER_ROLE_KEY = 'owner';
export const ROLES: RoleDefinition[] = [{ key: OWNER_ROLE_KEY, permissions: [READ], source: 'vertical' }];

/** The master's role keys as this app's own, which a generated entry with `people` imports. */
export const rolesFromMaster = (): string[] => [OWNER_ROLE_KEY];

export const permissions = definePermissions({ modules: MODULES, roles: ROLES });
