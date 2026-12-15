/**
 * #2993: two modules and a surface declaring two scope types over them, for `scopeTypesContractSuite`.
 *
 * `home` runs `@test/scope-type-clinic`, and holds `record` and `ledger` scopes as children; `record`
 * runs `@test/scope-type-record`. Each module has one table and one operation that writes to it, so a
 * scope of the wrong type answers for the operation by having no table to write.
 *
 * #2995: `record` is reached through its parent only, as a person or as the app itself (K-64,
 * `accepts: ['parent', 'app']`), `ledger` runs the same module and is reached directly only, and the record module has one operation that checks a key, so a child's
 * own check can be seen refusing a person who holds that key at the parent only.
 *
 * #2995: the `NOTES` store's operations are keyed by that same key, and the record module mints a
 * proof for it (`scope-type/mint`), so a child's store is reached through its parent's door with a
 * proof the child's own check produced. A host does not judge which type holds which store (push
 * does, against `runtimeNeeds`), so the types here name none.
 *
 * Exported as a surface, not built inside the suite, because a Durable Object's module set and
 * permissions are fixed at code time: its harness defines the class over these same values.
 */
import { moduleManifest, permissionKey, z } from '@substrat-run/contracts';
import {
  assertAllowed,
  type DeclaredPermissions,
  type JobDeclarations,
  type ModuleRegistration,
  type OperationContext,
  type OperationHandler,
} from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const SCOPE_TYPE_CLINIC_MODULE_ID = '@test/scope-type-clinic';
export const SCOPE_TYPE_RECORD_MODULE_ID = '@test/scope-type-record';

type Write = (ctx: OperationContext, input: { id: string }) => { id: string };

/** `write` names its table literally: the attachment-writer lint refuses an INSERT whose table is computed. */
const moduleOf = (
  id: string,
  entitlementKey: string,
  table: string,
  operations: Record<string, Write | ((ctx: OperationContext, input: { id: string }) => Promise<{ id: string }>)>,
  permissions: { key: string; description: string }[] = [],
  jobs?: JobDeclarations,
): ModuleRegistration => ({
  ...(jobs ? { jobs } : {}),
  manifest: moduleManifest.parse({
    id,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions,
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey,
  }),
  migrations: [{ version: '0001-create', sql: `CREATE TABLE ${table} (id TEXT PRIMARY KEY);` }],
  ...testOperations(Object.fromEntries(Object.entries(operations).map(([k, h]) => [k, h as unknown as OperationHandler<never, unknown>]))),
});

export const scopeTypeClinicMod = moduleOf(SCOPE_TYPE_CLINIC_MODULE_ID, 'scope-type-clinic', 'st_booking', {
  'scope-type/book': (ctx, input) => {
    ctx.sql.exec('INSERT INTO st_booking (id) VALUES (?)', [input.id]);
    return { id: input.id };
  },
  // D-85: starts a job by name, so a home scope can ask for the record module's job.
  'scope-type/start-job': (async (ctx: OperationContext, input: { job: string }) =>
    ctx.jobs.start(input.job, { payload: {} })) as unknown as Write,
});

/** D-85: a job the record module declares, which only a scope of a type running that module may start. */
export const SCOPE_TYPE_RECORD_JOB = 'st-record-sync';

/** #2995: the key `scope-type/read-note` checks, declared by the record module. */
export const SCOPE_TYPE_READ_NOTE = permissionKey.parse('scope-type:read-note');

export const scopeTypeRecordMod = moduleOf(
  SCOPE_TYPE_RECORD_MODULE_ID,
  'scope-type-record',
  'st_note',
  {
    'scope-type/note': (ctx, input) => {
      ctx.sql.exec('INSERT INTO st_note (id) VALUES (?)', [input.id]);
      return { id: input.id };
    },
    'scope-type/read-note': async (ctx, input) => {
      assertAllowed(await ctx.check(SCOPE_TYPE_READ_NOTE));
      return { id: input.id };
    },
    // Unguarded, like `sp/mint`: the check under test is the one inside `ctx.storeProof`.
    'scope-type/mint': ((ctx: OperationContext, input: { binding: string; operation: string }) =>
      ctx.storeProof(input.binding, input.operation)) as unknown as Write,
  },
  [{ key: SCOPE_TYPE_READ_NOTE, description: 'read a note on a record' }],
  { [SCOPE_TYPE_RECORD_JOB]: { version: 1, start: { permission: SCOPE_TYPE_READ_NOTE }, payload: z.object({}) } },
);

/** The two modules, in the order a host registers them. */
export const SCOPE_TYPE_MODULES: readonly ModuleRegistration[] = [scopeTypeClinicMod, scopeTypeRecordMod];

/** #2993 part 3: a role each type holds, which a scope of the other type refuses to seat. */
export const SCOPE_TYPE_CLINIC_ROLE = 'scope-type-staff';
export const SCOPE_TYPE_RECORD_ROLE = 'scope-type-clinician';

/** #2995: the store the child suite calls, its operations each keyed {@link SCOPE_TYPE_READ_NOTE}. */
export const SCOPE_TYPE_STORE = 'NOTES';

/** The surface a host is given: the two modules, and the types over them, each with its role. */
export const SCOPE_TYPE_PERMISSIONS: DeclaredPermissions = {
  modules: SCOPE_TYPE_MODULES,
  scopeTypes: [
    { name: 'home', modules: [SCOPE_TYPE_CLINIC_MODULE_ID], roles: [SCOPE_TYPE_CLINIC_ROLE], children: ['record', 'ledger'] },
    { name: 'record', modules: [SCOPE_TYPE_RECORD_MODULE_ID], roles: [SCOPE_TYPE_RECORD_ROLE], accepts: ['parent', 'app'] },
    { name: 'ledger', modules: [SCOPE_TYPE_RECORD_MODULE_ID], accepts: ['direct'] },
  ],
  stores: [{ binding: SCOPE_TYPE_STORE, operations: { increment: SCOPE_TYPE_READ_NOTE, read: SCOPE_TYPE_READ_NOTE } }],
};
