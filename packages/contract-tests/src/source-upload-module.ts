/**
 * The fixture behind presigned uploads (#4315): a module that declares which key uploads to the
 * `acme.files` connector's storage (`sourceWrites`), and operations that mint an upload's proofs.
 *
 * `su/mint` and `su/continue` are deliberately UNGUARDED, like `sr/mint`: the check under test is the
 * one inside `ctx.sourceItems`, and an operation-level check in front of it would only prove that
 * check. `su/mint-then-fail` mints and then throws, so its transaction rolls back with the session in
 * it. `su/rows` and `su/proofs` read the spine, which module code may.
 *
 * The declaration admits the `text/*` family, so an active member of it (`text/html`) is refused, and
 * names `image/svg+xml` exactly, so that one active type is admitted. Its ceiling is the platform's
 * 50 GiB, so two files of it fill one person's 100 GiB of open uploads.
 */
import { SOURCE_UPLOAD_MAX_BYTES, moduleManifest, permissionKey, type SourceUploadContinueStep } from '@substrat-run/contracts';
import type { ModuleRegistration, OperationHandler, SourceUploadMintInput } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const SU_UPLOAD = permissionKey.parse('su:upload');
export const SU_PROVIDER = 'acme.files';

export const sourceUploadModManifest = moduleManifest.parse({
  id: '@test/su',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'su:upload', description: 'upload a file to its source' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  sourceWrites: [
    { provider: SU_PROVIDER, permission: 'su:upload', entityType: 'folder', maxBytes: SOURCE_UPLOAD_MAX_BYTES, contentTypes: ['video/*', 'text/*', 'image/svg+xml'] },
  ],
  entitlementKey: 'su',
});

type Handler = OperationHandler<never, unknown>;

export const sourceUploadMod: ModuleRegistration = {
  manifest: sourceUploadModManifest,
  migrations: [],
  ...testOperations({
    'su/mint': ((ctx, input) => ctx.sourceItems.mintUpload(input as SourceUploadMintInput)) as Handler,
    'su/continue': ((ctx, input) => {
      const { sessionId, step } = input as { sessionId: string; step: SourceUploadContinueStep };
      return ctx.sourceItems.continueUpload(sessionId, step);
    }) as Handler,
    'su/mint-then-fail': (async (ctx, input) => {
      await ctx.sourceItems.mintUpload(input as SourceUploadMintInput);
      throw new Error('the operation failed after it minted');
    }) as Handler,
    'su/rows': ((ctx) => ctx.sql.query('SELECT * FROM _substrat_source_uploads ORDER BY started_at, id')) as Handler,
    'su/proofs': ((ctx) => ctx.sql.query('SELECT * FROM _substrat_source_upload_proofs ORDER BY minted_at, id')) as Handler,
  }),
};
