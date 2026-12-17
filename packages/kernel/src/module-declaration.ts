/**
 * A module as data (Track B, 25d alternative A: docs/architecture/scope-facets.md §9).
 *
 * The script of an app whose scopes run as facets registers every module with its host and runs none
 * of their handlers: a supervised scope's facet does. What the host reads at registration is the
 * manifest, the migrations, which operations, consumers, imports and predicates there are, the jobs'
 * declarations and the facts derived from the operations' declaration. This file is that, as one
 * JSON value (`moduleDeclarationOf`), the parse it is read back with (`moduleDeclaration`), and the
 * registration a host takes without the module's code (`declaredModuleRegistration`). Every handler,
 * input, predicate and hook in that registration refuses with a message naming the facet, so a host
 * that ran one fails rather than acting without the code.
 *
 * Nothing reads a declaration yet: the next step is the release carrying one (§9).
 */
import { moduleManifest, permissionKey, z, type ModuleManifest, type OperationCheck } from '@substrat-run/contracts';
import { registerTrashTargets } from './entity-trash.js';
import type { JobDeclaration, JobDeclarations } from './job-start.js';
import { moduleErasurePlan } from './module-erasure.js';
import { boundOperationFactsOf, declaredOperations, type BoundOperationFacts } from './module-operations.js';
import type { ModuleRegistration, SqlMigration } from './scope-host.js';

/** The format of a {@link ModuleDeclaration}: bumped when a reader of an older one would misread it. */
export const MODULE_DECLARATION_FORMAT = 1;

/** A job's declaration without its payload schema, which only the code that starts a run parses with. */
export type JobFacts = Omit<JobDeclaration, 'payload'>;

/** A module as the host that does not run it registers it. JSON throughout. */
export interface ModuleDeclaration {
  readonly format: typeof MODULE_DECLARATION_FORMAT;
  /** As `moduleManifest` parses it. */
  readonly manifest: ModuleManifest;
  readonly migrations: readonly SqlMigration[];
  readonly operations: BoundOperationFacts | null;
  /** The event types it consumes in the scope (`consumers`' keys). */
  readonly consumers: readonly string[];
  /** Producer slug (or contract) → the event types it registers an import handler for. */
  readonly imports: Readonly<Record<string, readonly string[]>>;
  /** The producer slugs it registers a `withheld` handler for (K-75). */
  readonly withheld: readonly string[];
  /** The guard predicates it contributes (names are global across a host's modules). */
  readonly predicates: readonly string[];
  /** Whether it has its own step in a subject erasure (`onSubjectErased`, #2068). */
  readonly erasesSubjects: boolean;
  /** Its jobs (D-85), each without the payload schema; `null` where it declares none. */
  readonly jobs: Readonly<Record<string, JobFacts>> | null;
}

/**
 * `registration` as a {@link ModuleDeclaration}. Refuses what a host would refuse only with the code in
 * hand: an `operations` the binder did not make, a misdeclared erasure, and a purge operation whose
 * input is not the one strict field (#119). The rest is refused where the declaration is registered.
 */
export function moduleDeclarationOf(registration: ModuleRegistration): ModuleDeclaration {
  const manifest = moduleManifest.parse(registration.manifest);
  const operations = boundOperationFactsOf(manifest.id, registration.operations);
  moduleErasurePlan(registration);
  registerTrashTargets(
    manifest.id,
    new Set(Object.keys(registration.operations?.handlers ?? {})),
    registration.operations?.inputs,
    manifest.entityStates,
    manifest.schedules,
  );
  const declaration: ModuleDeclaration = {
    format: MODULE_DECLARATION_FORMAT,
    manifest,
    migrations: registration.migrations ?? [],
    operations,
    consumers: Object.keys(registration.consumers ?? {}),
    imports: Object.fromEntries(Object.entries(registration.imports ?? {}).map(([from, byType]) => [from, Object.keys(byType)])),
    withheld: Object.keys(registration.withheld ?? {}),
    predicates: Object.keys(registration.predicates ?? {}),
    erasesSubjects: registration.onSubjectErased !== undefined,
    jobs: registration.jobs === undefined
      ? null
      : Object.fromEntries(Object.entries(registration.jobs).map(([name, { payload: _payload, ...job }]) => [name, job])),
  };
  // As the release will carry it: a value that does not survive JSON is not a declaration.
  return JSON.parse(JSON.stringify(declaration)) as ModuleDeclaration;
}

const names = z.array(z.string());
const isObject = (v: unknown): v is object => typeof v === 'object' && v !== null && !Array.isArray(v);

const operationFacts = z.strictObject({
  names,
  withInput: names.nullable(),
  surface: z
    .strictObject({
      operations: names,
      targets: z.record(
        z.string(),
        z.strictObject({ entity: z.string(), idFrom: z.string(), key: z.string(), trashed: z.enum(['admits', 'purges']).optional() }),
      ),
    })
    .nullable(),
  concurrency: z.record(z.string(), z.strictObject({ entity: z.string(), idFrom: z.string() })).nullable(),
  idempotencyOptOuts: names.nullable(),
  impersonationRefused: names.nullable(),
  queries: names.nullable(),
  checks: z.record(z.string(), z.custom<OperationCheck>(isObject)).nullable(),
  checkHeld: names,
  waits: z.record(z.string(), z.string()).nullable(),
});

const declaredJob = z.strictObject({
  version: z.number().int().positive(),
  start: z.strictObject({ permission: permissionKey }),
  permissions: z.array(permissionKey).optional(),
  // Its shape is the host's to judge, at registration (`declaredJobsOf`).
  process: z.custom<NonNullable<JobDeclaration['process']>>(isObject).optional(),
});

/** The parse a {@link ModuleDeclaration} read from a release goes through. */
export const moduleDeclaration = z.strictObject({
  format: z.literal(MODULE_DECLARATION_FORMAT),
  manifest: moduleManifest,
  migrations: z.array(
    z.strictObject({
      version: z.string(),
      sql: z.string(),
      moves: z.record(z.string(), z.string()).optional(),
      discards: z.record(z.string(), z.string()).optional(),
    }),
  ),
  operations: operationFacts.nullable(),
  consumers: names,
  imports: z.record(z.string(), names),
  withheld: names,
  predicates: names,
  erasesSubjects: z.boolean(),
  jobs: z.record(z.string(), declaredJob).nullable(),
});

/**
 * The registration a host takes for a module it holds as `declaration` and does not run. Parsed
 * first. Registered, it reads as the module's own registration does to every check a host makes; each
 * piece of code in it refuses, naming the facet.
 */
export function declaredModuleRegistration(declaration: unknown): ModuleRegistration {
  const d = moduleDeclaration.parse(declaration);
  const id = d.manifest.id;
  const refusal = (what: string) => `${id}: ${what} runs in the scope's facet, and this host holds the module's declaration, not its code`;
  const refuse = (what: string) => () => {
    throw new Error(refusal(what));
  };
  const jobs: JobDeclarations | undefined = d.jobs === null
    ? undefined
    : Object.fromEntries(
      Object.entries(d.jobs).map(([name, job]) => [name, { ...job, payload: z.unknown().superRefine(refuse(`job '${name}'`)) }]),
    );
  return {
    manifest: d.manifest,
    migrations: d.migrations,
    ...(d.operations === null ? {} : { operations: declaredOperations(d.operations, (name) => refusal(`'${name}'`)) }),
    ...(d.consumers.length === 0 ? {} : { consumers: Object.fromEntries(d.consumers.map((type) => [type, refuse(`the consumer of '${type}'`)])) }),
    ...(Object.keys(d.imports).length === 0
      ? {}
      : {
        imports: Object.fromEntries(
          Object.entries(d.imports).map(([from, types]) => [
            from,
            Object.fromEntries(types.map((type) => [type, refuse(`the import of '${type}' from '${from}'`)])),
          ]),
        ),
      }),
    ...(d.withheld.length === 0 ? {} : { withheld: Object.fromEntries(d.withheld.map((from) => [from, refuse(`the withheld handler for '${from}'`)])) }),
    ...(d.predicates.length === 0 ? {} : { predicates: Object.fromEntries(d.predicates.map((name) => [name, refuse(`the predicate '${name}'`)])) }),
    ...(d.erasesSubjects ? { onSubjectErased: refuse('its step in a subject erasure') } : {}),
    ...(jobs === undefined ? {} : { jobs }),
  };
}
