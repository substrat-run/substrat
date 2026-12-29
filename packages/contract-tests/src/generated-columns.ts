/**
 * A module whose table holds generated columns, one VIRTUAL and one STORED, with an index over the
 * virtual one and a CHECK that reads it: what a dump leaves out and a restore computes again.
 * `generatedColumnsContractSuite` drives it. Inert for every other suite: nothing else reads `gen_items`.
 */
import { moduleManifest } from '@substrat-run/contracts';
import type { ModuleRegistration, OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const generatedColumnsMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/generated-columns',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'generated-columns',
  }),
  migrations: [
    {
      version: '0001-create',
      sql: `
        CREATE TABLE gen_items (
          id TEXT PRIMARY KEY,
          qty INTEGER NOT NULL,
          price INTEGER NOT NULL,
          total INTEGER GENERATED ALWAYS AS (qty * price) VIRTUAL,
          label TEXT GENERATED ALWAYS AS (upper(id)) STORED,
          CHECK (total >= 0)
        );
        CREATE INDEX gen_items_total ON gen_items (total);`,
    },
  ],
  ...testOperations({
    'gen/put': ((ctx, input: { id: string; qty: number; price: number }) => {
      ctx.sql.exec('INSERT INTO gen_items (id, qty, price) VALUES (?, ?, ?)', [input.id, input.qty, input.price]);
    }) as OperationHandler<never, unknown>,
    'gen/read': ((ctx) => ctx.sql.query('SELECT id, qty, price, total, label FROM gen_items ORDER BY id')) as OperationHandler<never, unknown>,
    'gen/by-total': ((ctx, input: { total: number }) =>
      ctx.sql.query('SELECT id FROM gen_items WHERE total = ? ORDER BY id', [input.total])) as OperationHandler<never, unknown>,
  }),
};
