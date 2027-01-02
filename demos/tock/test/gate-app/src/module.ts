import { manifestEntities, manifestOperations, moduleManifest, permissionKey } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, type ModuleRegistration } from '@substrat-run/kernel';
import { gateEntities, gateOperations } from '../spec/model.js';
import { attempt } from './try.js';

const manifest = moduleManifest.parse({
  id: '@fixture/gate',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  ...manifestOperations(gateOperations, { permissions: { 'gate:try': 'Try the network' } }),
  ...manifestEntities(gateEntities, {}),
  entitlementKey: 'gate',
});

export const gateModule: ModuleRegistration = {
  manifest,
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE gate_notes (id TEXT PRIMARY KEY);' }],
  ...operationsFor(gateOperations)({
    // What the module rules forbid and a lint refuses, done here on purpose: the wall has to hold without them.
    'gate/try': async (ctx, { tries }) => {
      assertAllowed(await ctx.check(permissionKey.parse('gate:try')));
      const got: string[] = [];
      for (const { url, init } of tries) got.push(await attempt(url, init));
      return { got };
    },
  }),
};
