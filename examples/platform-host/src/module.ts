/**
 * The fixture's one module. Every module rule holds: `ctx.sql` only, the permission check first, the
 * clock is `ctx.now()`, inputs parsed by the host against `spec/model.ts`, and the one mutation emits.
 * It runs in the scope's facet; the script holds only its declaration, as data.
 */
import { listsDeclaredBy, manifestEntities, manifestOperations, moduleManifest, permissionKey } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, ulid, type ModuleRegistration, type SqlMigration } from '@substrat-run/kernel';
import { fixtureEntities, fixtureOperations } from '../spec/model.js';

export const FIXTURE_PERM = { write: permissionKey.parse('fixture:write') };

/** Append-only and ordered: once a version has shipped, add a new one, never edit it. */
const migrations: SqlMigration[] = [
  {
    version: '0001-init',
    sql: `CREATE TABLE fixture_notes (
      id         TEXT PRIMARY KEY,
      text       TEXT NOT NULL,
      created_at TEXT NOT NULL
    );`,
  },
];

const manifest = moduleManifest.parse({
  id: '@fixture/platform-host',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  ...manifestOperations(fixtureOperations, {
    permissions: { 'fixture:write': 'Add and read notes' },
  }),
  ...manifestEntities(fixtureEntities, {}),
  lists: listsDeclaredBy(fixtureOperations, fixtureEntities),
  entitlementKey: 'platform-host',
});

const bound = operationsFor(fixtureOperations)({
  'fixture/add-note': async (ctx, input) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.write));
    const id = ulid();
    const now = ctx.now();
    ctx.sql.exec('INSERT INTO fixture_notes (id, text, created_at) VALUES (?, ?, ?)', [id, input.text, now]);
    ctx.emit({ type: 'fixture.note-added', schemaVersion: 1, entity: { entityType: 'note', entityId: id }, piiClass: 'none', payload: { id } });
    return { id, text: input.text, created_at: now };
  },

  'fixture/list-notes': async (ctx) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.write));
    const notes = ctx.sql.query<{ id: string; text: string; created_at: string }>(
      'SELECT id, text, created_at FROM fixture_notes ORDER BY id DESC LIMIT 50',
    );
    return { notes };
  },

  'fixture/whoami': async (ctx) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.write));
    return { principal: ctx.principal };
  },
});

export const fixtureModule: ModuleRegistration = { manifest, migrations, ...bound };
