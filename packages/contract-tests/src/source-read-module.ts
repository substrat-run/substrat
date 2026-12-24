/**
 * The fixture behind presigned source reads (#4315): a module that declares which key reads the
 * `acme.files` connector's items (`sourceReads`), and operations that mint a read proof.
 *
 * `sr/mint` is deliberately UNGUARDED, like `sp/mint`: the check under test is the one inside
 * `ctx.sourceItems.mintRead`, and an operation-level check in front of it would only prove that check.
 * `sr/mint-then-fail` mints and then throws, so its transaction rolls back with the proof in it.
 * `sr/rows` reads the spine, which module code may: the audit rows, every column.
 */
import { moduleManifest, permissionKey, type SourceReadProof } from '@substrat-run/contracts';
import type { ModuleRegistration, OperationHandler, SourceReadMintInput } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const SR_READ = permissionKey.parse('sr:read');
export const SR_PROVIDER = 'acme.files';

export const sourceReadModManifest = moduleManifest.parse({
  id: '@test/sr',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'sr:read', description: 'read a file at its source' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  sourceReads: [{ provider: SR_PROVIDER, permission: 'sr:read', entityType: 'file' }],
  entitlementKey: 'sr',
});

type Handler = OperationHandler<never, unknown>;

export const sourceReadMod: ModuleRegistration = {
  manifest: sourceReadModManifest,
  migrations: [],
  ...testOperations({
    'sr/mint': ((ctx, input) => ctx.sourceItems.mintRead(input as SourceReadMintInput)) as Handler,
    'sr/mint-then-fail': (async (ctx, input) => {
      await ctx.sourceItems.mintRead(input as SourceReadMintInput);
      throw new Error('the operation failed after it minted');
    }) as Handler,
    'sr/rows': ((ctx) => ctx.sql.query('SELECT * FROM _substrat_source_reads ORDER BY minted_at, id')) as Handler,
  }),
};

export type { SourceReadProof };
