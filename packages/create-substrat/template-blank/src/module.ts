import { listLimitOf, pageOf, z, type HandlerInput, type HandlerOutput } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, ulid, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { blankAppEntities } from './entities.js';
import { blankAppManifest, APP_PERM } from './manifest.js';
import { blankAppMigrations } from './migrations.js';
import { blankAppOperations } from './operations.js';

// ============================================================================
// The app's HANDLERS. Every operation's FIRST line is the permission check. Data access is
// `ctx.sql` only. No `fetch`, no `node:*`, no other module's tables. Time is `ctx.now()`, ids are
// `ulid()`. What each operation IS is declared in `src/operations.ts`; this file holds the bodies.
// ============================================================================

/** The row shape, read off the registry so there is one description of it. */
export type NoteRow = z.infer<typeof blankAppEntities.note.fields>;

/** One handler's signature, derived from its declaration, so a change there lands here as a type error. */
type Op<K extends keyof typeof blankAppOperations> = OperationHandler<
  HandlerInput<(typeof blankAppOperations)[K]>,
  HandlerOutput<(typeof blankAppOperations)[K]>
>;

const addNoteOp: Op<'app/add-note'> = async (ctx, input) => {
  assertAllowed(await ctx.check(APP_PERM.use));
  const id = ulid();
  ctx.sql.exec('INSERT INTO app_notes (id, title, created_at) VALUES (?, ?, ?)', [id, input.title, ctx.now()]);
  return ctx.sql.query<NoteRow>('SELECT id, title, created_at FROM app_notes WHERE id = ?', [id])[0]!;
};

const listNotesOp: Op<'app/list-notes'> = async (ctx, input) => {
  assertAllowed(await ctx.check(APP_PERM.use));
  const limit = listLimitOf(input.limit);
  const rows = input.cursor
    ? ctx.sql.query<NoteRow>('SELECT id, title, created_at FROM app_notes WHERE id > ? ORDER BY id LIMIT ?', [input.cursor, limit])
    : ctx.sql.query<NoteRow>('SELECT id, title, created_at FROM app_notes ORDER BY id LIMIT ?', [limit]);
  return pageOf(rows, limit, (row) => row.id);
};

/** The handlers, bound to `blankAppOperations`: one declared and not implemented, or the reverse, does not compile. */
const bound = operationsFor(blankAppOperations)({
  'app/add-note': addNoteOp,
  'app/list-notes': listNotesOp,
});

export const blankAppModule: ModuleRegistration = {
  manifest: blankAppManifest,
  migrations: blankAppMigrations,
  ...bound,
};
