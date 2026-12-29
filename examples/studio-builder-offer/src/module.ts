/**
 * The fixture's one module. Every module rule holds: `ctx.sql` only, the permission check first, the clock is
 * `ctx.now()`, inputs parsed by the host against `spec/model.ts`. Each mutation emits.
 *
 * `studio/may-build` is what the platform asks (D-94): it runs as this module's system principal, which holds
 * `studio:answer` because the manifest offers the contract the platform itself calls. A person holds no role with it.
 */
import { listsDeclaredBy, manifestEntities, manifestOperations, moduleManifest, offersDeclaredBy, permissionKey } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, ulid, type ModuleRegistration, type SqlMigration } from '@substrat-run/kernel';
import { builderContracts, builderEntities, builderOperations } from '../spec/model.js';

export const BUILDER_PERM = {
  manage: permissionKey.parse('builders:manage'),
  read: permissionKey.parse('builders:read'),
  shelf: permissionKey.parse('shelf:read'),
  answer: permissionKey.parse('studio:answer'),
};

/** A subject starting with this makes the fixture's answer throw (see `studio/may-build`). */
export const FAILING_SUB_PREFIX = 'fail-';

/** What `shelf/list` answers, everywhere and always. */
const SHELF = [
  { id: 'cup', name: 'Cup', count: 12 },
  { id: 'plate', name: 'Plate', count: 8 },
  { id: 'spoon', name: 'Spoon', count: 30 },
];

/** Append-only and ordered: once a version has shipped, add a new one, never edit it. */
const migrations: SqlMigration[] = [
  {
    version: '0001-init',
    sql: `CREATE TABLE builders (
      id       TEXT PRIMARY KEY,
      issuer   TEXT NOT NULL,
      sub      TEXT NOT NULL,
      added_at TEXT NOT NULL,
      UNIQUE (issuer, sub)
    );`,
  },
];

const manifest = moduleManifest.parse({
  id: '@fixture/studio-builder-offer',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  ...manifestOperations(builderOperations, {
    permissions: {
      'builders:manage': 'Let a login build in the studio for this app’s scopes, or stop it',
      'builders:read': 'See which logins may build',
      'shelf:read': 'See the things on the shelf',
      // The platform's, as this module's system principal: no person's role may carry it.
      'studio:answer': { description: 'Answer the platform when it asks whether a login may build', holder: 'system' },
    },
  }),
  ...manifestEntities(builderEntities, {}),
  lists: listsDeclaredBy(builderOperations, builderEntities),
  ...offersDeclaredBy(builderOperations, builderContracts),
  // The SKU flag that gates loading (D-20): a tenant without this entitlement loads none of these operations.
  entitlementKey: 'studio-builder-offer',
});

const bound = operationsFor(builderOperations)({
  'builders/allow': async (ctx, input) => {
    assertAllowed(await ctx.check(BUILDER_PERM.manage));
    const found = ctx.sql.query<{ id: string; added_at: string }>('SELECT id, added_at FROM builders WHERE issuer = ? AND sub = ?', [input.issuer, input.sub])[0];
    const id = found?.id ?? ulid();
    const addedAt = found?.added_at ?? ctx.now();
    // A repeat changes nothing, and says nothing: the same login is the same row.
    if (!found) {
      ctx.sql.exec('INSERT INTO builders (id, issuer, sub, added_at) VALUES (?, ?, ?, ?)', [id, input.issuer, input.sub, addedAt]);
      ctx.emit({
        type: 'builders.allowed',
        schemaVersion: 1,
        entity: { entityType: 'builder', entityId: id },
        piiClass: 'none',
        payload: { id },
      });
    }
    return { id, issuer: input.issuer, sub: input.sub, added_at: addedAt };
  },

  'builders/remove': async (ctx, input) => {
    assertAllowed(await ctx.check(BUILDER_PERM.manage));
    const found = ctx.sql.query<{ id: string }>('SELECT id FROM builders WHERE issuer = ? AND sub = ?', [input.issuer, input.sub])[0];
    if (found) ctx.sql.exec('DELETE FROM builders WHERE id = ?', [found.id]);
    // Nothing removed, nothing to announce.
    if (found) {
      ctx.emit({
        type: 'builders.removed',
        schemaVersion: 1,
        entity: { entityType: 'builder', entityId: found.id },
        piiClass: 'none',
        payload: { id: found.id },
      });
    }
    return { removed: found !== undefined, id: found?.id ?? '' };
  },

  'builders/read': async (ctx) => {
    assertAllowed(await ctx.check(BUILDER_PERM.read));
    const builders = ctx.sql.query('SELECT id, issuer, sub, added_at FROM builders ORDER BY added_at, id LIMIT 200') as unknown as {
      id: string;
      issuer: string;
      sub: string;
      added_at: string;
    }[];
    return { builders };
  },

  'shelf/list': async (ctx) => {
    assertAllowed(await ctx.check(BUILDER_PERM.shelf));
    return { things: SHELF };
  },

  'studio/may-build': async (ctx, input) => {
    assertAllowed(await ctx.check(BUILDER_PERM.answer));
    // One deterministic failure, so a run can show what the platform does when the app does not answer: a login whose
    // subject starts with `fail-` makes this throw, whatever `builders` holds.
    if (input.sub.startsWith(FAILING_SUB_PREFIX)) throw new Error('this fixture is made to fail for this login');
    // Anything but a row for exactly this login is a no.
    const row = ctx.sql.query<{ id: string }>('SELECT id FROM builders WHERE issuer = ? AND sub = ?', [input.issuer, input.sub])[0];
    return { allowed: row !== undefined };
  },
});

export const builderModule: ModuleRegistration = { manifest, migrations, ...bound };
