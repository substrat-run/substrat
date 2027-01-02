import { manifestEntities, manifestOperations, moduleManifest, permissionKey } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, ulid, type ModuleRegistration } from '@substrat-run/kernel';
import { gateEntities, gateOperations } from '../spec/model.js';
import { attempt } from './try.js';

const manifest = moduleManifest.parse({
  id: '@fixture/gate',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  ...manifestOperations(gateOperations, { permissions: { 'gate:try': 'Try the network', 'gate:land': 'Keep what a connector got' } }),
  ...manifestEntities(gateEntities, { attachmentTargets: [{ entityType: 'note', readPermission: 'gate:land' }] }),
  entitlementKey: 'gate',
});

export const gateModule: ModuleRegistration = {
  manifest,
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE gate_notes (id TEXT PRIMARY KEY, line TEXT NOT NULL);' }],
  ...operationsFor(gateOperations)({
    // What the module rules forbid and a lint refuses, done here on purpose: the wall has to hold without them.
    'gate/try': async (ctx, { tries }) => {
      assertAllowed(await ctx.check(permissionKey.parse('gate:try')));
      const got: string[] = [];
      for (const { url, init } of tries) got.push(await attempt(url, init));
      return { got };
    },
    'gate/land': async (ctx, { line }) => {
      assertAllowed(await ctx.check(permissionKey.parse('gate:land')));
      const row = { id: ulid(), line };
      ctx.sql.exec('INSERT INTO gate_notes (id, line) VALUES (?, ?)', [row.id, line]);
      ctx.emit({ type: 'gate.landed', schemaVersion: 1, entity: { entityType: 'note', entityId: row.id }, piiClass: 'none', payload: row });
      return row;
    },
    'gate/landed': async (ctx) => {
      assertAllowed(await ctx.check(permissionKey.parse('gate:try')));
      return { lines: ctx.sql.query<{ line: string }>('SELECT line FROM gate_notes ORDER BY id').map((r) => r.line) };
    },
  }),
};
