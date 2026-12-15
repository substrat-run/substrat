/**
 * The fixture behind `platformContractSuite` (D-94): a module offering the studio's contract, which
 * the platform calls, with `pc/may-build`, and an app contract with `pc/notes`. Inert for every other
 * suite: nothing else invokes a `pc/*` operation or grants its entitlement.
 */
import { moduleManifest, STUDIO_BUILDER_CONTRACT, type PermissionKey } from '@substrat-run/contracts';
import { assertAllowed, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const PLATFORM_CONTRACT_MODULE_ID = '@test/platform-contract';
const MAY_BUILD_KEY = 'pc:may-build' as PermissionKey;
const NOTES_KEY = 'pc:notes' as PermissionKey;
export const PLATFORM_CONTRACT_APP_CONTRACT = '@acme/platform-contract.notes@1';

export const platformContractMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: PLATFORM_CONTRACT_MODULE_ID,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [
      { key: MAY_BUILD_KEY, description: 'say whether a person may build for this scope' },
      { key: NOTES_KEY, description: 'read the board notes' },
    ],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'platform-contract',
    offers: [
      { contract: STUDIO_BUILDER_CONTRACT, operations: ['pc/may-build'], permissions: [MAY_BUILD_KEY] },
      { contract: PLATFORM_CONTRACT_APP_CONTRACT, operations: ['pc/notes'], permissions: [NOTES_KEY] },
    ],
  }),
  migrations: [],
  ...testOperations({
    'pc/may-build': (async (ctx, input: { sub: string }) => {
      assertAllowed(await ctx.check(MAY_BUILD_KEY));
      return { allowed: input.sub === 'builder' };
    }) as OperationHandler<never, unknown>,
    'pc/notes': (async (ctx) => {
      assertAllowed(await ctx.check(NOTES_KEY));
      return [];
    }) as OperationHandler<never, unknown>,
  }),
};
