/**
 * The fixture vertical's permission surface (`substrat.permissions`): its one module, the owner's
 * role, and the keys of the `GRAPH` store, as a vertical declares them (`definePermissions({ stores })`).
 * The owner holds `sp:call`, so may mint for `read`; nobody holds `sp:other`, which `guarded` needs.
 */
import { definePermissions, moduleManifest, type PermissionKey, type RoleDefinition } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, type ModuleRegistration } from '@substrat-run/kernel';
import { fixtureOperations } from './spec/model.js';

const SP_CALL = 'sp:call' as PermissionKey;
const SP_OTHER = 'sp:other' as PermissionKey;

export const fixtureModule: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@fixture/store-call',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [
      { key: SP_CALL, description: 'call the fixture store' },
      { key: SP_OTHER, description: 'call the fixture store operation nobody holds' },
    ],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'fixture',
  }),
  migrations: [],
  ...operationsFor(fixtureOperations)({
    // `ctx.storeProof` checks the key declared for the store operation (`sp:other` for `guarded`).
    'fixture/mint': async (ctx, input) => {
      assertAllowed(await ctx.check(SP_CALL));
      return ctx.storeProof(input.binding, input.operation);
    },
  }),
};

export const MODULES = [fixtureModule];

export const OWNER_ROLE_KEY = 'owner';
export const ROLES: RoleDefinition[] = [{ key: OWNER_ROLE_KEY, permissions: [SP_CALL], source: 'vertical' }];

export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  stores: [{ binding: 'GRAPH', operations: { read: SP_CALL, guarded: SP_OTHER } }],
});
