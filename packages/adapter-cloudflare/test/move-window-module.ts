/**
 * An app of one table and one attachment target, for moving a scope between two scripts (`move-window-fixture.ts`):
 * a person saves a note and reads the notes, and files hang on a note.
 */
import { moduleManifest, permissionKey } from '@substrat-run/contracts';
import { assertAllowed, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { testOperations } from '@substrat-run/contract-tests';

export const NOTE_READ = permissionKey.parse('mwnote:read');
export const NOTE_WRITE = permissionKey.parse('mwnote:write');

/** The app whose queued call saves a note too. */
export const NOTE_PEER = 'mwcaller';

export const moveWindowMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/move-window',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [
      { key: 'mwnote:read', description: 'read notes' },
      { key: 'mwnote:write', description: 'write notes' },
    ],
    events: { emits: [{ type: 'mwnote.saved', schemaVersion: 1 }], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [{ entityType: 'mwnote', readPermission: 'mwnote:read', writePermission: 'mwnote:write' }],
    peers: [{ vertical: NOTE_PEER, operations: ['mwnote/save'], permissions: ['mwnote:write'] }],
    entitlementKey: 'mwnote',
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE mw_notes (body TEXT PRIMARY KEY)' }],
  ...testOperations({
    'mwnote/save': (async (ctx, input) => {
      assertAllowed(await ctx.check(NOTE_WRITE));
      const { body } = input as { body: string };
      ctx.sql.exec('INSERT INTO mw_notes (body) VALUES (?)', [body]);
      ctx.emit({
        type: 'mwnote.saved', schemaVersion: 1, entity: { entityType: 'mwnote', entityId: body }, piiClass: 'none', payload: { body },
      });
    }) as OperationHandler<never, unknown>,
    // Asks the platform for a scope under this one.
    'mwnote/ask': (async (ctx, input) => {
      assertAllowed(await ctx.check(NOTE_WRITE));
      return ctx.requestPlatform({ kind: 'provision-child', payload: { scopeType: 'folder', slug: 'folder', name: 'Folder', ...(input as { owner: string }) } });
    }) as OperationHandler<never, unknown>,
    'mwnote/list': (async (ctx) => {
      assertAllowed(await ctx.check(NOTE_READ));
      return ctx.sql.query<{ body: string }>('SELECT body FROM mw_notes ORDER BY rowid').map((r) => r.body);
    }) as OperationHandler<never, unknown>,
  }),
};
