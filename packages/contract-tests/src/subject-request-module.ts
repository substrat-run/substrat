/**
 * A module that writes stored requests about a person (`send-email`, `connect-link-send`), for
 * `subjectRequestAccessContractSuite`. Inert for every other suite: nothing else invokes a `sreq/*`
 * operation or grants its entitlement.
 */
import { defineEntities, manifestEntities, moduleManifest } from '@substrat-run/contracts';
import { requestConnectLink, requestEmail, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const sreqMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/subject-requests',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    entitlementKey: 'sreq',
    ...manifestEntities(defineEntities({}), {}),
  }),
  migrations: [],
  ...testOperations({
    'sreq/mail': ((ctx, input: Parameters<typeof requestEmail>[1]) => requestEmail(ctx, input)) as OperationHandler<never, unknown>,
    'sreq/link': ((ctx, input: Parameters<typeof requestConnectLink>[1]) => requestConnectLink(ctx, input)) as OperationHandler<never, unknown>,
  }),
};
