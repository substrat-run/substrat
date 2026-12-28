/**
 * The fixture app the scope supervisor suite runs as a facet (Track B, #3466): one entity a
 * subscriber may watch, one write that commits and emits, one that emits and then throws, one read,
 * and one write that enqueues a platform intent for the drain.
 * Its own module rather than contract-tests' `liveMod`, because this file is bundled into the inert
 * facet code, and contract-tests loads vitest.
 */
import { definePermissions, moduleManifest, type PermissionKey, type RoleDefinition } from '@substrat-run/contracts';
import { assertAllowed, undeclaredOperations, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';

export const READ = 'facets:read' as PermissionKey;
export const WRITE = 'facets:write' as PermissionKey;

const touched = (noteId: string) => ({
  type: 'facets.note-touched',
  schemaVersion: 1,
  entity: { entityType: 'note', entityId: noteId },
  piiClass: 'none' as const,
  payload: {},
});

const touch = (async (ctx, input: { noteId: string }) => {
  assertAllowed(await ctx.check(WRITE));
  ctx.sql.exec(
    'INSERT INTO fixture_notes (id, n) VALUES (?, 1) ON CONFLICT (id) DO UPDATE SET n = n + 1',
    [input.noteId],
  );
  ctx.emit(touched(input.noteId));
  return { noteId: input.noteId };
}) as OperationHandler<never, unknown>;

/** Writes and emits, then throws: the whole operation rolls back, and nothing may be announced. */
const fail = (async (ctx, input: { noteId: string }) => {
  assertAllowed(await ctx.check(WRITE));
  ctx.sql.exec('INSERT INTO fixture_notes (id, n) VALUES (?, 1)', [input.noteId]);
  ctx.emit(touched(input.noteId));
  throw new Error('fixture: this write rolls back');
}) as OperationHandler<never, unknown>;

/** Enqueues one platform intent (platform-intents.md) and answers its id: work for the drain. */
const request = (async (ctx, input: { slug: string }) => {
  assertAllowed(await ctx.check(WRITE));
  return ctx.requestPlatform({ kind: 'provision-sibling', payload: { slug: input.slug } });
}) as OperationHandler<never, unknown>;

const count = (async (ctx) => {
  assertAllowed(await ctx.check(READ));
  return ctx.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM fixture_notes')[0]!.n;
}) as OperationHandler<never, unknown>;

/** Every touch the notes hold: an update no row count sees, so a copy that lost or doubled one shows here. */
const sum = (async (ctx) => {
  assertAllowed(await ctx.check(READ));
  return ctx.sql.query<{ n: number }>('SELECT COALESCE(SUM(n), 0) AS n FROM fixture_notes')[0]!.n;
}) as OperationHandler<never, unknown>;

/**
 * The store's schema as its own SQL reads it, in either form: every table, index, trigger and view but SQLite's, a
 * runtime's and a load's working tables, so a move or a rollback that left one out shows here.
 */
const schema = (async (ctx) => {
  assertAllowed(await ctx.check(READ));
  return ctx.sql
    .query<{ type: string; name: string; tbl_name: string; sql: string | null }>(
      `SELECT type, name, tbl_name, sql FROM sqlite_master
        WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*'
          AND name NOT GLOB '_substrat_stage*' AND name NOT GLOB '_substrat_capture*'
        ORDER BY type, name`,
    )
    .map((r) => `${r.type} ${r.name} on ${r.tbl_name}: ${String(r.sql ?? '').replace(/\s+/g, ' ').trim()}`);
}) as OperationHandler<never, unknown>;

export const facetsModule: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@fixture/facets',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [
      { key: READ, description: 'read a note, and so watch it change' },
      { key: WRITE, description: 'touch a note' },
    ],
    events: { emits: [{ type: 'facets.note-touched', schemaVersion: 1 }], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [{ entityType: 'note', readPermission: READ, writePermission: WRITE }],
    liveTargets: [{ entityType: 'note', readPermission: READ }],
    entitlementKey: 'facets',
  }),
  migrations: [
    { version: '0001-init', sql: 'CREATE TABLE fixture_notes (id TEXT PRIMARY KEY, n INTEGER NOT NULL)' },
    {
      // A table made with each kind of object a module may own in one step, for `move-schema.test.ts`.
      version: '0002-objects',
      sql: `
        CREATE TABLE fixture_items (id TEXT PRIMARY KEY, kind TEXT NOT NULL, code TEXT NOT NULL, size INTEGER NOT NULL);
        CREATE INDEX fixture_items_kind ON fixture_items (kind, size);
        CREATE UNIQUE INDEX fixture_items_code ON fixture_items (code);
        CREATE INDEX fixture_items_big ON fixture_items (size) WHERE size > 10;
        CREATE TRIGGER fixture_items_no_delete BEFORE DELETE ON fixture_items BEGIN SELECT RAISE(ABORT, 'fixture_items keeps its rows'); END;
        CREATE VIEW fixture_big_items AS SELECT id, kind FROM fixture_items WHERE size > 10;`,
    },
  ],
  ...undeclaredOperations('a fixture app that exists to run as a facet, with no declared surface', {
    'facets/touch': touch,
    'facets/fail': fail,
    'facets/count': count,
    'facets/sum': sum,
    'facets/request': request,
    'facets/schema': schema,
  }),
};

export const MODULES = [facetsModule];

export const OWNER_ROLE_KEY = 'owner';
export const ROLES: RoleDefinition[] = [{ key: OWNER_ROLE_KEY, permissions: [READ, WRITE], source: 'vertical' }];

export const permissions = definePermissions({ modules: MODULES, roles: ROLES });

/**
 * Track B (`scope-facet-move.ts`): the same app with a scope type besides home, a `room` a home scope
 * holds as its child, so a move can be shown keeping a scope's type and parent, which no dump carries.
 */
export const typedPermissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  scopeTypes: [
    { name: 'home', modules: [facetsModule.manifest.id], roles: [OWNER_ROLE_KEY], children: ['room'] },
    { name: 'room', modules: [facetsModule.manifest.id], roles: [OWNER_ROLE_KEY], accepts: ['direct'] },
  ],
});
