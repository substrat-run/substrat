/**
 * The fixture behind `entityRequirementContractSuite` (K-85, #4855): a folder tree of files, one
 * read key and one second key a folder can be marked as needing, and one operation per path a
 * read can take — a check, a page, a search, the granted-entities enumeration, a grant, and the
 * attachment surface on the files.
 *
 * Bound with `testOperations`, so the suite drives each read exactly as it is written here, with
 * nothing in front of it: the property under test is what the kernel does, not what a vertical's
 * declaration adds.
 */
import {
  moduleManifest,
  permissionKey,
  type EntityRef,
  type PermissionKey,
  type PrincipalId,
} from '@substrat-run/contracts';
import { assertAllowed, readScopeHistory, type ModuleRegistration, type OperationContext, type OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const FENCE_MODULE_ID = '@test/fence';
export const FENCE_READ = permissionKey.parse('fence:read');
export const FENCE_SECRET = permissionKey.parse('fence:secret');

export const fenceModManifest = moduleManifest.parse({
  id: FENCE_MODULE_ID,
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'fence:read', description: 'read the folders and their files' },
    { key: 'fence:secret', description: 'the second key a marked folder needs' },
  ],
  events: {
    emits: [
      { type: 'attachment.added', schemaVersion: 1 },
      { type: 'attachment.removed', schemaVersion: 1 },
    ],
    consumes: [],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [{ entityType: 'ffile', readPermission: 'fence:read', writePermission: 'fence:read' }],
  entityRelations: [
    { entityType: 'ffile', parentType: 'ffolder' },
    { entityType: 'ffolder', parentType: 'ffolder' },
  ],
  lists: [{ entityType: 'ffile', sortable: ['id'], filterable: [], table: 'fence_files', idColumn: 'id' }],
  searchables: [{ entityType: 'ffile', fields: ['name'], table: 'fence_files', idColumn: 'id' }],
  entitlementKey: 'fence',
});

type Move = { child: EntityRef; from: EntityRef; to: EntityRef };
type Mark = { entity: EntityRef; permission: PermissionKey };

const pageOf = (ctx: OperationContext) =>
  ctx.page<{ id: string }>('ffile', { limit: 100, total: true });

export const fenceMod: ModuleRegistration = {
  manifest: fenceModManifest,
  migrations: [
    { version: '0001-init', sql: 'CREATE TABLE fence_files (id TEXT PRIMARY KEY, name TEXT NOT NULL)' },
  ],
  ...testOperations({
    'fence/add': ((ctx, input) => {
      const { id, name } = input as { id: string; name: string };
      ctx.sql.exec('INSERT INTO fence_files (id, name) VALUES (?, ?)', [id, name]);
    }) as OperationHandler<never, unknown>,
    'fence/link': ((ctx, input) => {
      const { child, parent } = input as { child: EntityRef; parent: EntityRef };
      ctx.link(child, parent);
    }) as OperationHandler<never, unknown>,
    // Checks the destination only, a common shape for "move to folder": the kernel, not this
    // operation, is what keeps a fenced caller from moving something off a marked part (K-85).
    'fence/relink': (async (ctx, input) => {
      const { child, from, to } = input as Move;
      assertAllowed(await ctx.check(FENCE_READ, to));
      ctx.relink(child, from, to);
    }) as OperationHandler<never, unknown>,
    'fence/mark': (async (ctx, input) => {
      const { entity, permission } = input as Mark;
      await ctx.requireKey(entity, permission);
    }) as OperationHandler<never, unknown>,
    'fence/release': (async (ctx, input) => {
      const { entity, permission } = input as Mark;
      await ctx.releaseKey(entity, permission);
    }) as OperationHandler<never, unknown>,
    'fence/probe': ((ctx, input) => {
      const { permission, entity } = input as { permission: PermissionKey; entity?: EntityRef };
      return ctx.check(permission, entity);
    }) as OperationHandler<never, unknown>,
    // The list a vertical writes: the node-level check, then the kernel's page.
    'fence/page': (async (ctx) => {
      assertAllowed(await ctx.check(FENCE_READ));
      return pageOf(ctx);
    }) as OperationHandler<never, unknown>,
    // A page read before anything was asked: the fence is not judged yet, so it closes.
    'fence/page-unasked': ((ctx) => pageOf(ctx)) as OperationHandler<never, unknown>,
    'fence/search': (async (ctx, input) => {
      assertAllowed(await ctx.check(FENCE_READ));
      return ctx.search('ffile', (input as { term: string }).term, { limit: 50 }).map((h) => h.id).sort();
    }) as OperationHandler<never, unknown>,
    // A scope-wide walk, after the scope-wide check its contract asks for.
    'fence/events': (async (ctx) => {
      assertAllowed(await ctx.check(FENCE_READ));
      return readScopeHistory(ctx, { limit: 100 }).entries.map((e) => `${e.type} ${e.entity.entityId}`).sort();
    }) as OperationHandler<never, unknown>,
    'fence/granted': ((ctx) => ctx.grantedEntities(FENCE_READ, 'ffile')) as OperationHandler<never, unknown>,
    'fence/grant': (async (ctx, input) => {
      const { principal, permission, entity } = input as { principal: PrincipalId } & Mark;
      await ctx.grant(principal, permission, entity);
    }) as OperationHandler<never, unknown>,
    'fence/revoke': (async (ctx, input) => {
      const { principal, permission, entity } = input as { principal: PrincipalId } & Mark;
      await ctx.revoke(principal, permission, entity);
    }) as OperationHandler<never, unknown>,
  }),
};
