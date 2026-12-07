/**
 * The fixture app the platform-reach suite runs as a facet (#3466): the facets module, plus one
 * entity a person bins and the purge horizon deletes, so a commit gives the scope purge work that is
 * due by event and asks a sweeper to run it. Declared the way a vertical declares it, and kept out of
 * contract-tests for the reason `module.ts` gives: this file is bundled into the inert facet code.
 */
import {
  defineEntities,
  defineOperations,
  definePermissions,
  entityStateOutput,
  manifestEntities,
  manifestOperations,
  moduleManifest,
  purgeSchedulesOf,
  type PermissionKey,
  type RoleDefinition,
  z,
} from '@substrat-run/contracts';
import { assertAllowed, operationsFor, type ModuleRegistration } from '@substrat-run/kernel';
import { facetsModule, OWNER_ROLE_KEY, READ, WRITE } from './module.js';

/**
 * The one app this fixture declares as a peer (#1706), so a peer call the signed-peer suite admits at
 * the supervisor (#3466) runs in the facet: it may add a bin and ask whether one exists.
 */
export const PEER_APP = 'peer-caller';

/** The binned bin is due for its purge this many days after it went in. */
export const BIN_PURGE_DAYS = 1;

const binEntities = defineEntities({
  bin: {
    table: 'fixture_bins',
    fields: z.object({ id: z.string() }),
    trash: { permission: 'bins:trash', purgeAfterDays: BIN_PURGE_DAYS },
  },
});

const KEYS = ['bins:read', 'bins:write', 'bins:trash', 'bins:delete'] as const;
const binId = z.object({ binId: z.string() });

const binOperations = defineOperations(binEntities, KEYS)({
  'bins/add': {
    summary: 'Add a bin',
    permission: 'bins:write',
    input: binId,
    output: z.object({ binId: z.string() }),
  },
  'bins/trash': {
    summary: 'Bin a bin',
    derive: 'trash',
    permission: { key: 'bins:trash', entity: 'bin', idFrom: 'binId' },
    input: binId,
    output: entityStateOutput,
    http: { method: 'POST', path: '/bins/{binId}/trash' },
  },
  'bins/delete': {
    summary: 'Delete a bin for good: the purge horizon runs this',
    permission: { key: 'bins:delete', entity: 'bin', idFrom: 'binId' },
    trashed: 'purges',
    input: z.strictObject({ binId: z.string() }),
    output: z.object({ deleted: z.boolean() }),
  },
  'bins/exists': {
    summary: 'Whether a bin row exists at all, binned or not',
    permission: 'bins:read',
    input: binId,
    output: z.object({ exists: z.boolean() }),
  },
});

export const binsModule: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@fixture/bins',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    ...manifestOperations(binOperations, {
      permissions: {
        'bins:read': 'read bins',
        'bins:write': 'add a bin',
        'bins:trash': 'bin a bin or restore it',
        'bins:delete': 'delete a bin for good',
      },
      consumes: [],
    }),
    ...manifestEntities(binEntities, {}),
    schedules: purgeSchedulesOf(binOperations, binEntities),
    peers: [{ vertical: PEER_APP, operations: ['bins/add', 'bins/exists'], permissions: ['bins:read', 'bins:write'] }],
    entitlementKey: 'bins',
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE fixture_bins (id TEXT PRIMARY KEY)' }],
  ...operationsFor(binOperations)({
    'bins/add': async (ctx, input) => {
      assertAllowed(await ctx.check('bins:write' as PermissionKey));
      ctx.sql.exec('INSERT INTO fixture_bins (id) VALUES (?)', [input.binId]);
      return { binId: input.binId };
    },
    'bins/delete': async (ctx, input) => {
      assertAllowed(await ctx.check('bins:delete' as PermissionKey, { entityType: 'bin', entityId: input.binId }));
      const gone = ctx.sql.query('SELECT id FROM fixture_bins WHERE id = ?', [input.binId]).length > 0;
      ctx.sql.exec('DELETE FROM fixture_bins WHERE id = ?', [input.binId]);
      return { deleted: gone };
    },
    'bins/exists': async (ctx, input) => {
      assertAllowed(await ctx.check('bins:read' as PermissionKey));
      return { exists: ctx.sql.query('SELECT id FROM fixture_bins WHERE id = ?', [input.binId]).length > 0 };
    },
  }),
};

export const PLATFORM_MODULES = [facetsModule, binsModule];

export const PLATFORM_ROLES: RoleDefinition[] = [
  { key: OWNER_ROLE_KEY, permissions: [READ, WRITE, ...KEYS.map((k) => k as PermissionKey)], source: 'vertical' },
];

export const platformPermissions = definePermissions({ modules: PLATFORM_MODULES, roles: PLATFORM_ROLES });
