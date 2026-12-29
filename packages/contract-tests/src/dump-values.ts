/**
 * Two tables holding each kind of value SQLite stores, and a read of them that tells every one apart:
 * the storage class, the length and the exact content. What a copy of a scope must bring back, whatever
 * way it took, but for one thing: no small integer stands in the untyped columns, since a copy brings one
 * back as a real (`dump-cells.ts` in contracts). `dumpValuesContractSuite` drives it through a host's own copies, and the hosted adapter's
 * `dump-values.test.ts` through the platform's client and a deployment's routes. Inert for every other
 * suite: no other reads `val_items`.
 */
import { moduleManifest } from '@substrat-run/contracts';
import type { ModuleRegistration, OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const DUMP_VALUES_SCHEMA = [
  'CREATE TABLE val_items (id INTEGER PRIMARY KEY, free, body BLOB, n INTEGER, r REAL, t TEXT)',
  // Read by offset, and keyed by bytes.
  'CREATE TABLE val_keyed (k BLOB PRIMARY KEY, v) WITHOUT ROWID',
];

export const DUMP_VALUES_ROWS = [
  `INSERT INTO val_items VALUES
    (1, x'00ff07', x'00ff07', 9007199254740991, 9e999, '{"$bytes":"AP8H"}'),
    (2, x'', x'', -9007199254740991, -9e999, ''),
    (3, NULL, NULL, NULL, NULL, NULL),
    (4, 9e999, 'text in a blob column', 0, 1e300, 'åäö😀' || char(0) || 'x'),
    (5, 1.5, zeroblob(70000), 7, -0.1, '{}'),
    (6, 'X''00''', x'7b7d', 1, 5, '1'),
    (7, 9007199254740995, 9007199254740993, 9007199254740993, 9007199254740993, '9007199254740993'),
    (8, 5.0, 5.5, 9223372036854775807, 0, '5'),
    (9, -9223372036854775807 - 1, 5.0, -9223372036854775807 - 1, 1, '')`,
  `INSERT INTO val_keyed VALUES (x'01', x'02'), (x'', 'an empty key'), ('text', NULL), (9007199254740993, 9007199254740993), (6.5, 6.0)`,
];

const exact = (c: string) => `typeof(${c}) || ':' || coalesce(length(${c}), '') || ':' || CASE typeof(${c}) WHEN 'text' THEN hex(${c}) ELSE quote(${c}) END AS ${c}`;
export const DUMP_VALUES_READS = [
  `SELECT ${['id', 'free', 'body', 'n', 'r', 't'].map(exact).join(', ')} FROM val_items ORDER BY val_items.id`,
  `SELECT ${['k', 'v'].map(exact).join(', ')} FROM val_keyed ORDER BY val_keyed.k`,
];

export const dumpValuesMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/dump-values',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'dump-values',
  }),
  migrations: [{ version: '0001-create', sql: `${DUMP_VALUES_SCHEMA.join(';\n')};` }],
  ...testOperations({
    'val/fill': ((ctx) => {
      for (const statement of DUMP_VALUES_ROWS) ctx.sql.exec(statement);
    }) as OperationHandler<never, unknown>,
    'val/read': ((ctx) => DUMP_VALUES_READS.map((read) => ctx.sql.query(read))) as OperationHandler<never, unknown>,
  }),
};
