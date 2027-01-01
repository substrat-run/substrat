/**
 * The fixture's one module. Every module rule holds: `ctx.sql` only, the permission check first, the
 * clock is `ctx.now()`, inputs parsed by the host against `spec/model.ts`, and each mutation emits.
 */
import {
  listsDeclaredBy,
  manifestEntities,
  manifestOperations,
  moduleManifest,
  permissionKey,
  PROVISION_CHILD_KIND,
  provisionChildPayload,
} from '@substrat-run/contracts';
import { assertAllowed, operationsFor, ulid, type ModuleRegistration, type SqlMigration } from '@substrat-run/kernel';
import { moveEntities, moveOperations } from '../spec/model.js';
import { RELEASE, type Release } from './release.js';

export const MOVE_PERM = {
  read: permissionKey.parse('moves:read'),
  write: permissionKey.parse('moves:write'),
  beat: permissionKey.parse('moves:beat'),
};

/** The type of a child scope (`src/provision.ts`): the same module, reached through its parent's door only. */
export const CHILD_TYPE = 'desk';

const FIRST: SqlMigration = {
  version: '0001-init',
  sql: `CREATE TABLE moves_notes (
      id         TEXT PRIMARY KEY,
      text       TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE moves_beats (
      id      TEXT PRIMARY KEY,
      count   INTEGER NOT NULL,
      last_at TEXT NOT NULL
    );`,
};

/** Runs on rows that are there: it adds a column and fills it, so a scope it did not reach can be told. */
const SECOND: SqlMigration = {
  version: '0002-stamp',
  sql: `ALTER TABLE moves_notes ADD COLUMN stamp TEXT;
    UPDATE moves_notes SET stamp = created_at;`,
};

/** Append-only and ordered, across versions: `b2` adds the second, and `c`, made from `b2`, keeps it. */
export const migrationsOf = (release: Release): SqlMigration[] => (release === 'a' || release === 'b' ? [FIRST] : [FIRST, SECOND]);

const manifest = moduleManifest.parse({
  id: '@fixture/facet-move',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  ...manifestOperations(moveOperations, {
    permissions: {
      'moves:read': 'Read what the scope holds, and open the files on its notes',
      'moves:write': 'Write notes and put files on them',
      'moves:beat': { description: 'Count a run of the schedule. For the schedule’s system principal only', holder: 'system' },
    },
  }),
  ...manifestEntities(moveEntities, {}),
  lists: listsDeclaredBy(moveOperations, moveEntities),
  attachmentTargets: [{ entityType: 'note', readPermission: MOVE_PERM.read, writePermission: MOVE_PERM.write }],
  // Time is its one trigger, so each side of a move has to keep running it.
  schedules: [{ operation: 'moves/beat', cadence: { everyMinutes: 2 }, input: {}, permissions: [MOVE_PERM.beat] }],
  // The SKU flag that gates loading (D-20): a tenant without it loads none of these operations.
  entitlementKey: 'facet-move',
});

const bound = operationsFor(moveOperations)({
  'moves/add-note': async (ctx, input) => {
    assertAllowed(await ctx.check(MOVE_PERM.write));
    const note = { id: ulid(), text: input.text, created_at: ctx.now() };
    ctx.sql.exec('INSERT INTO moves_notes (id, text, created_at) VALUES (?, ?, ?)', [note.id, note.text, note.created_at]);
    ctx.emit({ type: 'moves.note-added', schemaVersion: 1, entity: { entityType: 'note', entityId: note.id }, piiClass: 'none', payload: { id: note.id } });
    return note;
  },

  'moves/state': async (ctx) => {
    assertAllowed(await ctx.check(MOVE_PERM.read));
    const notes = ctx.sql.query<{ id: string; text: string; created_at: string }>('SELECT id, text, created_at FROM moves_notes ORDER BY id');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(notes.map((n) => [n.id, n.text, n.created_at]))));
    const beat = ctx.sql.query<{ count: number; last_at: string }>(`SELECT count, last_at FROM moves_beats WHERE id = 'beat'`)[0];
    return {
      release: RELEASE,
      notes: notes.length,
      fingerprint: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join(''),
      beats: beat?.count ?? 0,
      lastBeatAt: beat?.last_at ?? null,
      stamped: ctx.sql.query(`SELECT name FROM pragma_table_info('moves_notes') WHERE name = 'stamp'`).length === 1,
    };
  },

  // Only the platform makes a scope, so this asks, and `moves/children` reads the answer.
  'moves/add-child': async (ctx, input) => {
    assertAllowed(await ctx.check(MOVE_PERM.write));
    const payload = provisionChildPayload.parse({ scopeType: CHILD_TYPE, slug: input.slug, name: `Desk ${input.slug}`, owner: ctx.principal });
    return { requestId: ctx.requestPlatform({ kind: PROVISION_CHILD_KIND, payload }) };
  },

  'moves/children': async (ctx) => {
    assertAllowed(await ctx.check(MOVE_PERM.read));
    return {
      children: ctx.platformRequests({ kind: PROVISION_CHILD_KIND }).flatMap((r) =>
        'undecodable' in r
          ? []
          : [
              {
                slug: provisionChildPayload.parse(r.payload).slug,
                status: r.status,
                scopeId: (r.result as { scopeId?: string } | null)?.scopeId ?? null,
                error: r.lastError ?? null,
              },
            ],
      ),
    };
  },

  'moves/beat': async (ctx) => {
    assertAllowed(await ctx.check(MOVE_PERM.beat));
    const now = ctx.now();
    ctx.sql.exec(`INSERT INTO moves_beats (id, count, last_at) VALUES ('beat', 1, ?) ON CONFLICT (id) DO UPDATE SET count = count + 1, last_at = excluded.last_at`, [now]);
    const count = ctx.sql.query<{ count: number }>(`SELECT count FROM moves_beats WHERE id = 'beat'`)[0]!.count;
    ctx.emit({ type: 'moves.beat', schemaVersion: 1, entity: { entityType: 'beat', entityId: 'beat' }, piiClass: 'none', payload: { id: 'beat', count } });
    return { id: 'beat', count, last_at: now };
  },
});

export const moveModule: ModuleRegistration = { manifest, migrations: migrationsOf(RELEASE), ...bound };
