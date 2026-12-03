/**
 * A tiny custom module — the "write your own" half of a vertical.
 *
 * It follows every module rule the platform enforces mechanically: data access is `ctx.sql`
 * only, the permission check is the operation's first line, the clock is `ctx.now()`, inputs are
 * parsed by the HOST against the declaration in `spec/model.ts`, list reads return a PAGE, and
 * every mutation emits a kernel-stamped event. Nothing here imports a database driver, a node
 * built-in, or another module — it is the same shape an engine ships, just smaller.
 *
 * Its manifest is assembled from the declaration, not written: the permission keys, the emitted
 * event and the paged list all come from `notesOperations`, so the two cannot disagree.
 */
import {
  listsDeclaredBy,
  manifestEntities,
  manifestOperations,
  moduleManifest,
  permissionKey,
  type EntityRow,
} from '@substrat-run/contracts';
import {
  assertAllowed,
  operationsFor,
  ulid,
  type ModuleRegistration,
  type SqlMigration,
} from '@substrat-run/kernel';
import { notesEntities, notesOperations } from '../spec/model.js';

export const NOTES_PERM = {
  write: permissionKey.parse('notes:write'),
  read: permissionKey.parse('notes:read'),
};

type NoteRow = EntityRow<typeof notesEntities, 'note'>;

/** Append-only and ordered: once a version has shipped, add a new one, never edit it. */
const migrations: SqlMigration[] = [
  {
    version: '0001-init',
    sql: `CREATE TABLE notes (
      id         TEXT PRIMARY KEY,
      text       TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );`,
  },
];

const manifest = moduleManifest.parse({
  id: '@acme/notes',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  ...manifestOperations(notesOperations, {
    permissions: {
      'notes:write': 'Create notes',
      'notes:read': 'Read notes',
    },
  }),
  ...manifestEntities(notesEntities, {}),
  lists: listsDeclaredBy(notesOperations, notesEntities),
  // The SKU flag that gates loading (D-20): a tenant without this entitlement loads none of
  // these operations.
  entitlementKey: 'notes',
});

/**
 * The handlers, bound to the declaration: a handler whose input or return disagrees with it,
 * or one declared and not written, is a compile error here. `notes/list` is `derive: 'list'`,
 * so the kernel writes it and there is no handler for it.
 */
const bound = operationsFor(notesOperations)({
  'notes/create': async (ctx, input) => {
    assertAllowed(await ctx.check(NOTES_PERM.write));
    const id = ulid();
    // `ctx.now()` is the only clock module code may read, and it is stable for the whole
    // invocation — so the row and the event announcing it cannot disagree about when.
    ctx.sql.exec('INSERT INTO notes (id, text, created_by, created_at) VALUES (?, ?, ?, ?)', [
      id,
      input.text,
      ctx.principal,
      ctx.now(),
    ]);
    const row = ctx.sql.query<NoteRow>('SELECT id, text, created_by, created_at FROM notes WHERE id = ?', [id])[0]!;
    // No origin fields: tenant, scope, actor, id and timestamp are stamped by the kernel, so
    // this event physically cannot be mislabelled.
    ctx.emit({
      type: 'notes.created',
      schemaVersion: 1,
      entity: { entityType: 'note', entityId: row.id },
      piiClass: 'none',
      payload: { id: row.id },
    });
    return row;
  },
});

export const notesModule: ModuleRegistration = { manifest, migrations, ...bound };
