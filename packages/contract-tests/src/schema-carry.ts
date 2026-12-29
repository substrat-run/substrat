/**
 * A module whose first migration makes a table together with every kind of schema object a module may
 * own: a plain index, a unique one, a partial one and a guard trigger; its second, a table and three views,
 * over one table, over two, and over the other views. Every path that writes a
 * scope's database other than its migrations (a restore, a fork from a dump, a paged snapshot) keeps the
 * migration journaled, so the migration never runs again: whatever the path leaves out stays out.
 * `schemaCarryContractSuite` compares the schema before and after each path.
 */
import { moduleManifest } from '@substrat-run/contracts';
import type { ModuleRegistration, OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const schemaCarryMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/schema-carry',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'schema-carry',
  }),
  migrations: [
    {
      version: '0001-create',
      sql: `
        CREATE TABLE sc_items (id TEXT PRIMARY KEY, kind TEXT NOT NULL, code TEXT NOT NULL, size INTEGER NOT NULL);
        CREATE INDEX sc_items_kind ON sc_items (kind, size);
        CREATE UNIQUE INDEX sc_items_code ON sc_items (code);
        CREATE INDEX sc_items_big ON sc_items (size) WHERE size > 10;
        CREATE TRIGGER sc_items_no_delete BEFORE DELETE ON sc_items BEGIN SELECT RAISE(ABORT, 'sc_items keeps its rows'); END;`,
    },
    {
      version: '0002-views',
      sql: `
        CREATE TABLE sc_kinds (kind TEXT PRIMARY KEY, label TEXT NOT NULL);
        CREATE VIEW sc_big AS SELECT id, size FROM sc_items WHERE size > 10;
        CREATE VIEW sc_labelled AS SELECT i.id, k.label FROM sc_items i JOIN sc_kinds k ON k.kind = i.kind;
        CREATE VIEW sc_big_labelled AS SELECT b.id, l.label FROM sc_big b JOIN sc_labelled l ON l.id = b.id;`,
    },
  ],
  ...testOperations({
    'sc/insert': ((ctx, input: { id: string; kind: string; code: string; size: number }) => {
      ctx.sql.exec('INSERT INTO sc_items (id, kind, code, size) VALUES (?, ?, ?, ?)', [input.id, input.kind, input.code, input.size]);
    }) as OperationHandler<never, unknown>,
  }),
};

/**
 * A later module of the same app, made known to a host only after a scope was restored: its migration runs on the
 * restored scope, as the app's next migrations do after a restore, and must leave the restored objects where they are.
 */
export const schemaCarryLaterMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/schema-carry-later',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'schema-carry',
  }),
  migrations: [
    {
      version: '0001-create',
      sql: `
        CREATE TABLE sc_later (id TEXT PRIMARY KEY, item TEXT NOT NULL);
        CREATE INDEX sc_later_item ON sc_later (item);`,
    },
  ],
  ...testOperations({
    'sc-later/insert': ((ctx, input: { id: string; item: string }) => {
      ctx.sql.exec('INSERT INTO sc_later (id, item) VALUES (?, ?)', [input.id, input.item]);
    }) as OperationHandler<never, unknown>,
  }),
};
