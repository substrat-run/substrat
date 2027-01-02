/**
 * Executable contract-test artifacts as STATIC importable values (not inline
 * `beforeAll` closures). The Cloudflare adapter bundles these into its ScopeDO
 * at code time — a Durable Object cannot receive handler closures over RPC — so
 * both the pure-SQLite suite (which registers them on the facade that also
 * executes them) and the CF suite (whose DO executes them, facade only
 * validates) draw from this one source. The assertions live in the suites; the
 * artifacts live here.
 */
import {
  dataSubjectId,
  moduleManifest,
  operationInputsOf,
  operationConcurrencyOf,
  operationIdempotencyOptOutsOf,
  operationImpersonationRefusalsOf,
  IDEMPOTENCY_RESULT_LIMIT,
  permissionKey,
  pageVisible,
  principalId,
  assertTransition,
  nameRefusedRecord,
  type LifecycleDef,
  z,
  type EntityRef,
  type ListPage,
  type PermissionKey,
  type PrincipalId,
  KERNEL_AUTHORED_EVENT_TYPES,
  substratError,
  EMAIL_SENT,
  SEND_EMAIL_KIND,
  type SendEmailRequest,
} from '@substrat-run/contracts';
import { membershipFixtureMod } from './membership-module.js';
import { reservedRoleMod } from './reserved-role-module.js';
import { rebuildMod, stateMod } from './entity-state-module.js';
import { trashFloorMod, trashMod } from './entity-trash-module.js';
import { purgeRequestMod } from './schedule-purge-request-module.js';
import { purgeTwoMod } from './schedule-purge-two-module.js';
import { derivedMod } from './derived-module.js';
import { checkTallyMod, undeclaredTallyMod } from './check-tally-module.js';
import { fenceMod } from './fence-module.js';
import { readTogetherMod } from './read-together-module.js';
import { delegationCeilingMod } from './delegation-ceiling-module.js';
import { stampsMod } from './stamps-module.js';
import { jobStartMod } from './job-start-module.js';
import { platformContractMod } from './platform-contract-module.js';
import { processMod } from './process-module.js';
import { containerPassMod } from './container-pass-module.js';
import { sreqMod } from './subject-request-module.js';
import { erasureMod, erasureOtherMod } from './erasure-module.js';
import { bindMod } from './bind-module.js';
import { uploadLinkMod } from './upload-link-module.js';
import { storeProofMod } from './store-proof-module.js';
import { sourceReadMod } from './source-read-module.js';
import { sourceUploadMod } from './source-upload-module.js';
import { retentionMod, retentionPurgeMod } from './system-remove-module.js';
import { manyMigrationsMod } from './many-migrations.js';
import { commentedDdlMod } from './migration-comments.js';
import { moduleObjectsMod } from './module-objects.js';
import { schemaCarryMod } from './schema-carry.js';
import { generatedColumnsMod } from './generated-columns.js';
import { dumpValuesMod } from './dump-values.js';
import { fenceDeclaredMod, fenceReusedRightMod, fenceReusedWrongMod, fenceUndeclaredMod, fenceWideMod } from './migration-fence.js';
import {
  assertAllowed,
  readAttachmentText,
  readHistory,
  readTimeline,
  readScopeTimeline,
  readScopeHistory,
  type ScopeWalkPage,
  ulid,
  type ConsumerHandler,
  type ModuleRegistration,
  type OperationContext,
  type OperationHandler,
  type SearchWhere,
} from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

/**
 * #1744: the machine `test/move` walks, in the form `model.json` emits — what the suite
 * hands `lifecycleFlow`. #1745: also the one `test/refuse` asserts against, where
 * `test/move` is illegal from `done`.
 */
export const TEST_LIFECYCLE = {
  field: 'state',
  initial: 'draft',
  states: {
    draft: { on: { 'test/move': 'live' } },
    live: { on: { 'test/move': 'done' } },
    done: { terminal: true },
  },
} as const;
const REFUSE_LIFECYCLE = TEST_LIFECYCLE as unknown as LifecycleDef;

/**
 * #1745: `_substrat_refusals` as #1928 shipped it — `from_state NOT NULL`, no `guard` or
 * `reason` — so each adapter can wake over a store that predates guard refusals and show
 * `REFUSALS_REBUILD` keeps every row and the index. Frozen: it is what deployed scopes hold.
 */
export const PRE_GUARD_REFUSALS_DDL = `
  CREATE TABLE _substrat_refusals (
    id TEXT PRIMARY KEY,
    -- 'transition' today; a guard refusal (K-38) is the next kind, recorded the same way.
    kind TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    scope_id TEXT,
    entity_type TEXT,
    entity_id TEXT,
    from_state TEXT NOT NULL,
    attempted_state TEXT,
    operation TEXT NOT NULL,
    invoked_operation TEXT,
    actor TEXT NOT NULL,
    impersonation TEXT,
    invocation_id TEXT,
    at TEXT NOT NULL,
    drained_at TEXT
  );
  CREATE INDEX _substrat_refusals_entity_at ON _substrat_refusals (entity_type, at);
`;

// -- manifests ---------------------------------------------------------------

export const testModManifest = moduleManifest.parse({
  id: '@test/mod',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'testmod:use', description: 'test permission' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entityRelations: [
    { entityType: 'item', parentType: 'box' },
    // #1864: a self-referential tree, so a move can aim beneath itself.
    { entityType: 'folder', parentType: 'folder' },
  ],
  entitlementKey: 'testmod',
});

// #383: a module that declares RECURRING work. `sched/tick` is scheduled (its
// permission `sched:tick` is projected to the system principal at provisioning);
// `sched:admin` is declared but NOT scheduled, so the system principal never holds
// it — the lever that proves `ctx.check` is the real gate, not a bypass.
export const scheduleModManifest = moduleManifest.parse({
  id: '@test/sched',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'sched:tick', description: 'run the scheduled tick' },
    { key: 'sched:admin', description: 'a permission the schedule does NOT grant' },
  ],
  events: { emits: [{ type: 'sched.ticked', schemaVersion: 1 }], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'sched',
  schedules: [
    { operation: 'sched/tick', cadence: { everyMinutes: 60 }, permissions: ['sched:tick'] },
    // #1288's regression fixture, and it is not a silly name: `scheduleSpec.operation`
    // is `z.string().min(1)`, so this IS a legal schedule, and its key is byte-for-byte
    // the key the freshness expectation below writes under. Until `kind` joined the
    // primary key of `_substrat_schedule_state` the two shared one row — each pass
    // overwrote the other's verdict, and each read back the other's time. Declared here
    // rather than in a module of its own so BOTH adapters' schedule suites carry it.
    {
      operation: 'freshness:sched.ticked',
      cadence: { everyMinutes: 60 },
      permissions: ['sched:tick'],
    },
  ],
  // #1232: a freshness expectation on the module's own emitted type — declared TWICE
  // with different windows, deliberately: the evaluator must collapse duplicates to
  // the tightest window (one row per (scope, eventType), or the drain dedupe eats one).
  freshness: [
    { eventType: 'sched.ticked', within: { hours: 24 } },
    { eventType: 'sched.ticked', within: { hours: 1 } },
  ],
});

/**
 * #1232 regression fixture: a SECOND module expecting the same event type as
 * scheduleMod, with a WIDER window. The evaluator must aggregate across modules
 * to the tightest window and evaluate once per scope — per-module evaluation
 * would fight over the shared gating-state key and dedupe unit.
 */
export const freshnessModManifest = moduleManifest.parse({
  id: '@test/freshwatch',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [],
  events: { emits: [], consumes: [{ type: 'sched.ticked', schemaVersion: 1 }] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'freshwatch',
  freshness: [{ eventType: 'sched.ticked', within: { hours: 48 } }],
});

/**
 * #3488: a sender that declares an ordering key. `test.order-placed` is keyed on its payload's
 * `orderId`, so a receiver whose subscription asks for order takes one order's messages one at a
 * time. No permission: the broker suite drives it as a person holding nothing, as it does the bare
 * `test/emit-event`.
 */
export const orderedSenderManifest = moduleManifest.parse({
  id: '@test/ordered-sender',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [],
  events: {
    emits: [{ type: 'test.order-placed', schemaVersion: 1, delivery: { key: { field: 'orderId' } } }],
    consumes: [],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'ordered-sender',
});

export const orderedSenderMod: ModuleRegistration = {
  manifest: orderedSenderManifest,
  migrations: [],
  ...testOperations({
    'ordered/place': ((ctx, input: { orderId: string }) => {
      ctx.emit({
        type: 'test.order-placed',
        schemaVersion: 1,
        entity: { entityType: 'test-order', entityId: input.orderId },
        piiClass: 'none',
        payload: { orderId: input.orderId },
      });
    }) as OperationHandler<never, unknown>,
  }),
};

export const freshnessMod: ModuleRegistration = {
  manifest: freshnessModManifest,
  migrations: [],
  ...testOperations({}),
};

/**
 * #1577: the module a resumable RUN acts through.
 *
 * The job's handler is NOT here — a job is host code (`registerJob`), so the suite
 * hands the host a closure, which is precisely what an operation or consumer
 * cannot be on the Cloudflare adapter. What has to be here is the operation the
 * job's steps invoke, because the ScopeDO closes over a code-time module set and
 * the step's write has to be a real write, through a real `ctx.check`, inside the
 * scope — otherwise "no step before it repeated" is asserted against a counter in
 * the test process and proves nothing about what survived a pass boundary.
 *
 * `jobs:write` is declared but NOT projected by any schedule: the module declares
 * no schedules, so the suite grants it to `system:@test/jobs` explicitly with
 * `grantToSystem`. That IS the shape a deployment uses — a job's authority is a
 * grant a human can read in the permission diff and revoke per scope, same as a
 * schedule's, and nothing about a job invents a second way in.
 */
export const jobsModManifest = moduleManifest.parse({
  id: '@test/jobs',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'jobs:write', description: 'record one walked item' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'jobs',
});

export const jobsMod: ModuleRegistration = {
  manifest: jobsModManifest,
  migrations: [
    { version: '0001-init', sql: 'CREATE TABLE job_items (item TEXT NOT NULL)' },
  ],
  ...testOperations({
    // Deliberately NOT idempotent and NOT unique-keyed: a repeated step shows up as
    // a DUPLICATE ROW rather than being silently absorbed, which is the only way the
    // resume assertion can fail loudly when the memo stops working.
    'jobs/record': (async (ctx, input: { item: string }) => {
      assertAllowed(await ctx.check('jobs:write' as PermissionKey));
      ctx.sql.exec('INSERT INTO job_items (item) VALUES (?)', [input.item]);
    }) as OperationHandler<never, unknown>,
    'jobs/items': ((ctx) =>
      ctx.sql
        .query<{ item: string }>('SELECT item FROM job_items ORDER BY rowid')
        .map((r) => r.item)) as OperationHandler<never, unknown>,
  }),
};

export const flowModManifest = moduleManifest.parse({
  id: '@test/flow',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'flow:use', description: 'flow permission' }],
  events: {
    emits: [
      { type: 'flow.step1', schemaVersion: 1 },
      { type: 'flow.step2', schemaVersion: 1 },
    ],
    consumes: [
      { type: 'flow.step1', schemaVersion: 1 },
      { type: 'flow.step2', schemaVersion: 1 },
    ],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'flow',
});

// #770: the sub-transaction module. `atomic:extra` exists to be checked ONLY inside
// a rolled-back region — the lever that proves the K-34 `passed` accumulator is
// restored, because that accumulator lives in JavaScript and the storage rollback
// cannot reach it. Its absence from a LATER event's `authorization` is the assertion.
export const atomicModManifest = moduleManifest.parse({
  id: '@test/atomic',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'atomic:use', description: 'the caller-level permission' },
    { key: 'atomic:extra', description: 'checked only inside a sub-transaction' },
  ],
  events: {
    emits: [
      { type: 'atomic.acted', schemaVersion: 1 },
      { type: 'atomic.inner', schemaVersion: 1 },
    ],
    consumes: [],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entityRelations: [{ entityType: 'item', parentType: 'box' }],
  entitlementKey: 'atomic',
});

export const lateModManifest = moduleManifest.parse({
  id: '@test/late',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'late:use', description: 'late module permission' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'late',
});

// Entitlement gate (§4.3): a module whose SKU flag the tenant does not hold does
// not load — its operations do not resolve. Isolated on its own tenant so
// granting/revoking here cannot disturb the other suites' fixtures.
export const billedModManifest = moduleManifest.parse({
  id: '@test/billed',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'billed:use', description: 'billed module permission' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'billed',
});

// Manifest-declared operation guards (K-17). Two modules, on purpose: one
// GUARDED module whose manifest declares the gate, one GATE module that
// contributes the named predicate. The guarded module registers FIRST — the
// contract says predicates resolve at invoke, not at registration, because
// registration order is caller-controlled.
export const guardedModManifest = moduleManifest.parse({
  id: '@test/guarded',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'guarded:use', description: 'guarded permission' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'guarded',
  guards: [
    { before: 'guarded/act', predicate: 'gate/flag-set', config: { flag: 'go' } },
    // A guard whose predicate NO module contributes: the operation must fail
    // closed, never run unguarded.
    { before: 'guarded/orphan', predicate: 'gate/does-not-exist', config: {} },
    // #1745: a guard that REFUSES — the platform's conflict, naming its record — so the
    // kernel records it after the rollback, beside refused transitions.
    { before: 'guarded/open', predicate: 'gate/must-be-open', config: {} },
  ],
});

// Operation withdrawal (K-17). Order-independence is the contract, so the suite
// withdraws one operation BEFORE its module registers and one AFTER.
export const withdrawEarlyManifest = moduleManifest.parse({
  id: '@test/withdraw-early',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'wearly:use', description: 'early withdrawer' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'withdraw-early',
  withdraws: ['victim/a'], // @test/victim has not registered yet
});

export const victimModManifest = moduleManifest.parse({
  id: '@test/victim',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'victim:use', description: 'victim permission' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'victim',
});

export const withdrawLateManifest = moduleManifest.parse({
  id: '@test/withdraw-late',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'wlate:use', description: 'late withdrawer' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'withdraw-late',
  withdraws: ['victim/b'], // @test/victim already registered
});

export const gateModManifest = moduleManifest.parse({
  id: '@test/gate',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'gate:use', description: 'gate permission' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'gate',
});

/**
 * K-42 (#868): a CONSUMER of `perm.acted`, whose whole job is to answer the
 * question a raw outbox read cannot — does the two-actor stamp survive the trip
 * from the stored row back into a `DomainEvent`? An adapter that writes the column
 * and drops it on the way out passes every assertion that reads SQL directly, and
 * still hands its consumers an event with no administrative actor on it.
 *
 * Only the impersonation suite reads `imp_echo`, so it is inert everywhere else.
 */
export const impersonationEchoManifest = moduleManifest.parse({
  id: '@imp/echo',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [],
  events: {
    emits: [],
    consumes: [{ type: 'perm.acted', schemaVersion: 1 }],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'imp-echo',
});

export const permModManifest = moduleManifest.parse({
  id: '@perm/mod',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'perm:use', description: 'use the thing' },
    { key: 'perm:read', description: 'read the thing' },
    // #1655: exactly PERMISSION_KEY_MAX_LENGTH (41) bytes, the longest key a manifest
    // accepts — so both adapters run a real check of it, and the Durable-Object one
    // builds `granted:<key>%` at the 50-byte LIKE limit it enforces and node does not.
    { key: 'perm:long-key-at-the-like-pattern-limit01', description: 'the longest key' },
  ],
  events: {
    // #473: the attachment surface emits these on upload/remove; declaring them keeps the
    // module's emitted-event set honest (an attachment target implies these events).
    emits: [
      { type: 'attachment.added', schemaVersion: 1 },
      { type: 'attachment.removed', schemaVersion: 1 },
      { type: 'perm.check-requested', schemaVersion: 1 },
    ],
    // #1642: a consumer runs under a SYSTEM actor, whose check allows without asking
    // the checker — the one path a malformed key could slip through unrefused.
    consumes: [{ type: 'perm.check-requested', schemaVersion: 1 }],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  // #473: an attachment target on `item`, gated read=perm:read / write=perm:use — reusing
  // the permission model the suite already sets up, so both adapters exercise attachments.
  attachmentTargets: [{ entityType: 'item', readPermission: 'perm:read', writePermission: 'perm:use' }],
  // #1856: camelCase entity types, the way a module names them, so the walk is proven
  // over the spelling `ctx.link` writes — a camelCase child under a lower-case parent,
  // and a camelCase child under a camelCase parent.
  entityRelations: [
    { entityType: 'item', parentType: 'box' },
    { entityType: 'aiTurn', parentType: 'box' },
    { entityType: 'aiTurn', parentType: 'chatThread' },
    // #1856: a type that only CONTAINS a kernel namespace is an ordinary entity type.
    { entityType: 'scopeItem', parentType: 'box' },
    // #1864: a folder tree an item can move into, deep enough to cross the walk's depth.
    { entityType: 'item', parentType: 'folder' },
    { entityType: 'folder', parentType: 'folder' },
  ],
  entitlementKey: 'perm',
});

// -- bare operations (registered via defineOperation, no manifest) -----------

interface OutboxRow {
  id: string;
  type: string;
  occurred_at: string;
  tenant_id: string;
  scope_id: string;
  pii_class: string;
  subject_id: string | null;
}

interface PlatformRequestRow {
  id: string;
  kind: string;
  payload: string;
  requested_by: string;
  status: string;
  attempts: number;
  requested_at: string;
}

// Shared across test/stash + test/read-stash. Module scope so the value survives
// between invokes on the same DO instance (and, on the pure adapter, across the
// suite process). Only these two operations touch it.
const stash: { value?: { items: string[] } } = {};

export const contractTestBareOps: Record<string, OperationHandler<never, unknown>> = {
  'test/init-counter': ((ctx) => {
    ctx.sql.exec('CREATE TABLE IF NOT EXISTS counter (n INTEGER NOT NULL)');
    ctx.sql.exec('DELETE FROM counter');
    ctx.sql.exec('INSERT INTO counter (n) VALUES (0)');
  }) as OperationHandler<never, unknown>,
  // Read → await → write. Under interleaving this loses updates; under strict
  // serialization it cannot.
  'test/slow-increment': (async (ctx) => {
    const [row] = ctx.sql.query<{ n: number }>('SELECT n FROM counter');
    await new Promise((r) => setTimeout(r, 5));
    ctx.sql.exec('UPDATE counter SET n = ?', [row!.n + 1]);
  }) as OperationHandler<never, unknown>,
  'test/read-counter': ((ctx) => {
    const [row] = ctx.sql.query<{ n: number }>('SELECT n FROM counter');
    return row!.n;
  }) as OperationHandler<never, unknown>,
  'test/stash': ((_ctx, input: { items: string[] }) => {
    stash.value = input;
  }) as OperationHandler<never, unknown>,
  'test/read-stash': (() => stash.value!) as OperationHandler<never, unknown>,
  // `secret` exists for the erasure suite (#37): a payload whose CONTENT differs per
  // subject is what lets a test tell "this subject's payload survived" from "some payload
  // survived" — the distinction an erasure either honours or quietly fails.
  'test/emit-event': ((ctx, input: { subject?: string; secret?: string } | undefined) => {
    ctx.emit({
      type: 'test.happened',
      schemaVersion: 1,
      entity: { entityType: 'test-thing', entityId: 'x1' },
      piiClass: input?.subject ? 'pseudonymous' : 'none',
      ...(input?.subject ? { subjectId: dataSubjectId.parse(input.subject) } : {}),
      payload: { hello: 'world', ...(input?.secret ? { secret: input.secret } : {}) },
    });
  }) as OperationHandler<never, unknown>,
  /**
   * The two ways a payload facet can lie, in one operation (#1239 review).
   *
   * `code` is emitted as a JSON NUMBER and as a JSON STRING for the same rendered
   * value, because SQLite keeps `json_extract`'s storage classes apart and a facet
   * that groups the raw result then stringifies would return TWO buckets both
   * labelled `"1"` with the count split between them.
   *
   * And the third carries `payload: undefined` — which typechecks, since the field is
   * `unknown`, and which `emit` stores as the same SQL NULL a shred writes. A facet that
   * reads `payload IS NULL` as "erased" reports a redaction that never happened.
   */
  'test/emit-facet-edge': ((ctx, input: { code?: number | string; omit?: boolean }) => {
    ctx.emit({
      type: 'test.facet-edge',
      schemaVersion: 1,
      entity: { entityType: 'test-thing', entityId: 'facet' },
      piiClass: 'none',
      payload: input.omit ? undefined : { code: input.code },
    });
  }) as OperationHandler<never, unknown>,
  /**
   * One event of a chosen PII class carrying an `email` (#1762), so the suite can put
   * the same payload field under every class and assert a payload facet groups only
   * the `'none'` ones. A classified event needs a data subject, so one is minted.
   */
  'test/emit-classified': ((ctx, input: { pii: 'none' | 'pseudonymous' | 'direct'; email: string; subject?: string }) => {
    ctx.emit({
      type: 'test.classified',
      schemaVersion: 1,
      entity: { entityType: 'test-thing', entityId: 'classified' },
      piiClass: input.pii,
      ...(input.pii === 'none' ? {} : { subjectId: dataSubjectId.parse(input.subject ?? ulid()) }),
      payload: { email: input.email },
    });
  }) as OperationHandler<never, unknown>,
  'test/emit-unclassified-pii': ((ctx) => {
    // piiClass 'direct' without subjectId — must be rejected at emit (§6.1)
    ctx.emit({
      type: 'test.bad',
      schemaVersion: 1,
      entity: { entityType: 'test-thing', entityId: 'x2' },
      piiClass: 'direct',
      payload: {},
    });
  }) as OperationHandler<never, unknown>,
  /**
   * The clock seam (#812). Reads `ctx.now()` twice around an `emit`, so the suite
   * can assert the two things module code is entitled to rely on: the value does
   * not move within one operation, and the event envelope agrees with it.
   */
  'test/now': ((ctx) => {
    const first = ctx.now();
    ctx.emit({
      type: 'test.happened',
      schemaVersion: 1,
      entity: { entityType: 'test-thing', entityId: 'clock' },
      piiClass: 'none',
      payload: {},
    });
    return { first, second: ctx.now() };
  }) as OperationHandler<never, unknown>,
  'test/read-outbox': ((ctx) =>
    ctx.sql.query<OutboxRow>('SELECT * FROM _substrat_outbox ORDER BY id')) as OperationHandler<
    never,
    unknown
  >,
  // -- #1744: a lifecycle move, on an entity type no other case writes ---------
  // The replay reads every event of one type, so its own type keeps the wiring
  // assertion independent of whatever else the suite has emitted by then.
  'test/move': ((ctx, input: { entityId: string; state?: string }) => {
    ctx.emit({
      type: 'test.moved',
      schemaVersion: 1,
      entity: { entityType: 'test-lifecycle', entityId: input.entityId },
      piiClass: 'none',
      payload: input.state === undefined ? { id: input.entityId } : { id: input.entityId, state: input.state },
    });
  }) as OperationHandler<never, unknown>,
  // -- #1745: a move the lifecycle refuses, from a real operation --------------
  // Thrown by the platform's own `assertTransition`, so the refusal the kernel records
  // is the one every engine and vertical raises — not a stand-in shaped like it.
  'test/refuse': ((_ctx, input: { entityId: string; from: string }) => {
    assertTransition(REFUSE_LIFECYCLE, `thing ${input.entityId}`, input.from, 'test/move', {
      entityType: 'test-lifecycle',
      entityId: input.entityId,
    });
  }) as OperationHandler<never, unknown>,
  // -- #901: an entity's version is the last event's ULID ---------------------
  // The read under test. Takes the ref rather than fixing one, so the suite can
  // ask about an entity nothing has ever emitted about and get the absence.
  'test/version-of': ((ctx, input: { entityType: string; entityId: string }) =>
    ctx.versionOf({ entityType: input.entityType, entityId: input.entityId })) as OperationHandler<
    never,
    unknown
  >,
  // Emit about a NAMED entity. `test/emit-event` is fixed to `x1`, and the suite
  // needs two entities moving independently to prove the version is per-entity
  // and not just "the newest event in the scope".
  // `entityType` is optional and defaults to the one every per-entity case uses; the
  // scope-wide walk (#1582) needs a second type to prove its filter narrows.
  'test/emit-about': ((ctx, input: { entityId: string; subject?: string; entityType?: string }) => {
    ctx.emit({
      type: 'test.happened',
      schemaVersion: 1,
      entity: { entityType: input.entityType ?? 'test-thing', entityId: input.entityId },
      piiClass: input.subject ? 'pseudonymous' : 'none',
      ...(input.subject ? { subjectId: dataSubjectId.parse(input.subject) } : {}),
      payload: { about: input.entityId },
    });
  }) as OperationHandler<never, unknown>,
  // Emit, then read the version back INSIDE the same operation — the
  // read-after-write half, and the reason `emit` writing the outbox row inline
  // rather than buffering to commit is load-bearing rather than incidental.
  'test/emit-then-version': ((ctx, input: { entityId: string }) => {
    const before = ctx.versionOf({ entityType: 'test-thing', entityId: input.entityId });
    ctx.emit({
      type: 'test.happened',
      schemaVersion: 1,
      entity: { entityType: 'test-thing', entityId: input.entityId },
      piiClass: 'none',
      payload: {},
    });
    return { before, after: ctx.versionOf({ entityType: 'test-thing', entityId: input.entityId }) };
  }) as OperationHandler<never, unknown>,
  // A mutation that emits NOTHING. The version must not move — this is the
  // documented hole, pinned deliberately so it is a known property rather than a
  // surprise. The fix is a compile-checked `concurrency` against `emits` (#129),
  // not a change here.
  // -- #800: the supported read of an entity's history ------------------------
  // Emit N events about one entity in ONE invocation. `ctx.now()` is stable for
  // the whole operation (#812), so every row lands with the IDENTICAL
  // `occurred_at` — which is what makes a timestamp cursor lose rows, and what
  // the suite needs to be able to construct on purpose rather than hope for.
  'test/emit-burst': ((ctx, input: { entityId: string; count: number }) => {
    for (let n = 0; n < input.count; n++) {
      ctx.emit({
        type: 'test.happened',
        schemaVersion: 1,
        entity: { entityType: 'test-thing', entityId: input.entityId },
        piiClass: 'none',
        payload: { n },
      });
    }
    return ctx.now();
  }) as OperationHandler<never, unknown>,
  // The reads under test. They take the whole page shape so the suite can drive
  // limit, cursor and order without a variant operation per case.
  'test/timeline': ((ctx, input: { entityType: string; entityId: string } & ListPage) =>
    readTimeline(
      ctx,
      { entityType: input.entityType, entityId: input.entityId },
      input,
    )) as OperationHandler<never, unknown>,
  'test/history': ((ctx, input: { entityType: string; entityId: string } & ListPage) =>
    readHistory(
      ctx,
      { entityType: input.entityType, entityId: input.entityId },
      input,
    )) as OperationHandler<never, unknown>,
  // #1582: the scope-wide walks. The whole `ScopeWalkPage` passes through, so the
  // suite drives the watermark, the order and the entity-type filter directly.
  'test/scope-timeline': ((ctx, input: ScopeWalkPage) =>
    readScopeTimeline(ctx, input)) as OperationHandler<never, unknown>,
  'test/scope-history': ((ctx, input: ScopeWalkPage) =>
    readScopeHistory(ctx, input)) as OperationHandler<never, unknown>,
  // An event carrying PII, so the suite can shred it and assert the history
  // degrades to a null payload instead of vanishing or throwing.
  //
  // It CHECKS before it emits, unlike `test/emit-about`, and that is the point
  // rather than politeness: `authorization` is stamped from the checks the
  // operation passed (K-34), so an operation that checks nothing writes a null
  // there — indistinguishable from a row predating the column. A history read
  // has to be driven against an event that actually recorded its authority.
  'test/emit-about-with-payload': (async (
    ctx,
    input: { entityId: string; subject: string; said: string },
  ) => {
    assertAllowed(await ctx.check(permissionKey.parse('testmod:use')));
    ctx.emit({
      type: 'test.happened',
      schemaVersion: 1,
      entity: { entityType: 'test-thing', entityId: input.entityId },
      piiClass: 'direct',
      subjectId: dataSubjectId.parse(input.subject),
      payload: { said: input.said },
    });
  }) as OperationHandler<never, unknown>,
  'test/mutate-silently': ((ctx) => {
    ctx.sql.exec('CREATE TABLE IF NOT EXISTS quiet (n INTEGER NOT NULL)');
    ctx.sql.exec('INSERT INTO quiet (n) VALUES (1)');
  }) as OperationHandler<never, unknown>,
  // platform-intents.md: enqueue a platform intent and return its id.
  'platform/request': ((ctx, input: { kind: string; payload?: unknown }) =>
    ctx.requestPlatform({ kind: input.kind, payload: input.payload })) as OperationHandler<never, unknown>,
  // Enqueue then throw — the request write must roll back with the operation (atomic with the txn).
  'platform/request-then-throw': ((ctx, input: { kind: string }) => {
    ctx.requestPlatform({ kind: input.kind, payload: { rolled: 'back' } });
    throw new Error('boom after requestPlatform');
  }) as OperationHandler<never, unknown>,
  // #2102: the outcome events a settle wrote, as the spine holds them.
  'platform/outcome-events': ((ctx) =>
    ctx.sql.query<{ type: string; actor: string; entity_type: string; entity_id: string; payload: string }>(
      "SELECT type, actor, entity_type, entity_id, payload FROM _substrat_outbox WHERE type LIKE 'email.%' ORDER BY id",
    )) as OperationHandler<never, unknown>,
  'platform/read-requests': ((ctx) =>
    ctx.sql.query<PlatformRequestRow>(
      'SELECT * FROM _substrat_platform_requests ORDER BY id',
    )) as OperationHandler<never, unknown>,
  // #618: the SUPPORTED read of the same rows — what a vertical uses to tell a user its
  // signing request never left, instead of the hand-written SELECT above.
  'platform/intents': ((ctx, input: { kind?: string; status?: string; limit?: number } | undefined) =>
    ctx.platformRequests(input as never)) as OperationHandler<never, unknown>,
  'test/write-marker': ((ctx, input: { v: string }) => {
    ctx.sql.exec('CREATE TABLE IF NOT EXISTS marker (v TEXT NOT NULL)');
    ctx.sql.exec('INSERT INTO marker (v) VALUES (?)', [input.v]);
  }) as OperationHandler<never, unknown>,
  'test/read-markers': ((ctx) => {
    ctx.sql.exec('CREATE TABLE IF NOT EXISTS marker (v TEXT NOT NULL)');
    return ctx.sql.query<{ v: string }>('SELECT v FROM marker').map((r) => r.v);
  }) as OperationHandler<never, unknown>,
  'test/atomic-init': ((ctx) => {
    ctx.sql.exec('CREATE TABLE IF NOT EXISTS atomic_t (n INTEGER NOT NULL)');
  }) as OperationHandler<never, unknown>,
  'test/atomic-fail': ((ctx) => {
    ctx.sql.exec('INSERT INTO atomic_t (n) VALUES (1)');
    ctx.emit({
      type: 'test.atomic',
      schemaVersion: 1,
      entity: { entityType: 'test-thing', entityId: 'x9' },
      piiClass: 'none',
      payload: {},
    });
    throw new Error('boom');
  }) as OperationHandler<never, unknown>,
  'test/atomic-read': ((ctx) => ({
    rows: ctx.sql.query<{ n: number }>('SELECT n FROM atomic_t').length,
    events: ctx.sql.query('SELECT id FROM _substrat_outbox WHERE type = ?', ['test.atomic']).length,
  })) as OperationHandler<never, unknown>,
};

// -- module operation handlers -----------------------------------------------

const addItem: OperationHandler<{ id: string; box: string }, void> = (ctx, input) => {
  ctx.sql.exec('INSERT INTO testmod_items (id, box) VALUES (?, ?)', [input.id, input.box]);
  ctx.link({ entityType: 'item', entityId: input.id }, { entityType: 'box', entityId: input.box });
};

/**
 * Link an item to a box it may already be in — the idempotency case. Not a move: that is
 * `testmod/move` (#1864).
 */
const linkItemAgain: OperationHandler<{ id: string; box: string }, void> = (ctx, input) => {
  ctx.link({ entityType: 'item', entityId: input.id }, { entityType: 'box', entityId: input.box });
};

const linkUndeclared: OperationHandler<undefined, void> = (ctx) => {
  ctx.link({ entityType: 'box', entityId: 'b1' }, { entityType: 'item', entityId: 'i1' });
};

// -- #1864: ctx.relink's fixtures ---------------------------------------------
// Tuples, outbox and atomicity only; whether access follows the move needs the tuple
// checker, so that half is proven in the permission suite over permMod.

type Move = { child: EntityRef; from: EntityRef; to: EntityRef };

/** The move lands, then the operation fails: nothing of it may survive. */
const moveThenThrow: OperationHandler<Move, void> = (ctx, input) => {
  ctx.relink(input.child, input.from, input.to);
  throw new Error('boom after relink');
};

/** The move lands inside a sub-transaction that throws and is caught (#770). */
const moveInCaughtAtomic: OperationHandler<Move, { caught: string }> = async (ctx, input) => {
  try {
    await ctx.atomic(() => {
      ctx.relink(input.child, input.from, input.to);
      throw new Error('inner boom');
    });
  } catch (err) {
    return { caught: (err as Error).message };
  }
  return { caught: '' };
};

/** Emit an event of whatever type the caller names — the forge a reserved type must refuse. */
const emitType: OperationHandler<{ type: string }, void> = (ctx, input) => {
  ctx.emit({
    type: input.type,
    schemaVersion: 1,
    entity: { entityType: 'item', entityId: 'forged' },
    piiClass: 'none',
    payload: {},
  });
};

/**
 * The attack the reserved set must survive: module code runs beside contracts in one worker,
 * so it can reach the export, cast it, and try to empty it before forging.
 */
const forgeAfterMutating: OperationHandler<{ type: string }, void> = (ctx, input) => {
  const exported = KERNEL_AUTHORED_EVENT_TYPES as unknown as Record<string, unknown> & string[];
  for (const attempt of [
    () => exported.splice(0),
    () => (exported.length = 0),
    () => (exported as unknown as { delete?: (t: string) => void }).delete?.(input.type),
    () => (exported as unknown as { clear?: () => void }).clear?.(),
  ]) {
    try {
      attempt();
    } catch {
      // frozen: refused outright
    }
  }
  return emitType(ctx, input);
};

/** Every parent edge of one child, tombstones included, oldest object first. */
const readEdges: OperationHandler<{ subject: string }, { object: string; revoked: boolean }[]> = (
  ctx,
  input,
) =>
  ctx.sql
    .query<{ object: string; revoked_at: string | null }>(
      `SELECT object, revoked_at FROM _substrat_tuples
       WHERE subject = ? AND relation = 'parent' ORDER BY object`,
      [input.subject],
    )
    .map((r) => ({ object: r.object, revoked: r.revoked_at !== null }));

/** One entity's kernel edge events — `entity.relinked` unless `type` names another. */
const readRelinked: OperationHandler<{ entityId: string; type?: string }, unknown[]> = (ctx, input) =>
  ctx.sql
    .query<{ entity_type: string; payload: string; actor: string; operation: string | null }>(
      `SELECT entity_type, payload, actor, operation FROM _substrat_outbox
       WHERE type = ? AND entity_id = ? ORDER BY id`,
      [input.type ?? 'entity.relinked', input.entityId],
    )
    .map((r) => ({ ...r, payload: JSON.parse(r.payload) }));

/**
 * Run whatever SQL the caller hands over, through the connection module code holds (#1741).
 * The SQL-limits suite drives the same statement through both adapters with these and
 * compares the refusal — so the statement is the input, and the module judges nothing.
 */
const sqlQuery: OperationHandler<{ sql: string; params?: never[] }, unknown[]> = (ctx, input) =>
  ctx.sql.query(input.sql, input.params ?? []);
const sqlExec: OperationHandler<{ sql: string; params?: never[] }, number> = (ctx, input) =>
  ctx.sql.exec(input.sql, input.params ?? []).changes;

const readJournal: OperationHandler<undefined, { module_id: string; version: string }[]> = (ctx) =>
  ctx.sql.query('SELECT module_id, version FROM _substrat_migrations ORDER BY module_id');

const readTuples: OperationHandler<
  undefined,
  { subject: string; relation: string; object: string }[]
> = (ctx) => ctx.sql.query('SELECT subject, relation, object FROM _substrat_tuples ORDER BY subject');

/**
 * The forges (#954). Each one is a statement a module could reach the spine with
 * before `ctx.sql` was guarded — a granted tuple, a rewritten event, a dropped
 * migration journal — plus the two evasions a naive scanner hands through: a
 * quoted identifier, and a write dressed as a read with `RETURNING`.
 *
 * `forgeAfterWrite` is the one that proves the refusal is not merely a no-op: the
 * operation writes a legitimate row first, so if the throw did not take the whole
 * transaction with it, the item would survive.
 */
const forgeTuple: OperationHandler<undefined, void> = (ctx) => {
  ctx.sql.exec('INSERT INTO _substrat_tuples (subject, relation, object) VALUES (?, ?, ?)', [
    'principal:forged',
    'granted:testmod:use',
    'scope:forged',
  ]);
};

const forgeOutbox: OperationHandler<undefined, void> = (ctx) => {
  ctx.sql.exec("UPDATE _substrat_outbox SET payload = '{\"forged\":true}'");
};

const forgeDropJournal: OperationHandler<undefined, void> = (ctx) => {
  ctx.sql.exec('DROP TABLE IF EXISTS _substrat_migrations');
};

const forgeQuoted: OperationHandler<undefined, void> = (ctx) => {
  ctx.sql.exec('DELETE FROM "_substrat_tuples"');
};

/**
 * The second table a statement reaches past the one it names first: a trigger ON the
 * outbox makes every LATER kernel write fail with SQLITE_CONSTRAINT. Denial of the
 * spine rather than forgery of it, and just as much a reach past `ctx.sql`.
 */
const forgeTrigger: OperationHandler<undefined, void> = (ctx) => {
  ctx.sql.exec(
    "CREATE TRIGGER block_outbox BEFORE INSERT ON _substrat_outbox " +
      "BEGIN SELECT RAISE(ABORT, 'blocked'); END",
  );
};

const forgeReturning: OperationHandler<undefined, unknown[]> = (ctx) =>
  ctx.sql.query('INSERT INTO _substrat_tuples (subject, relation, object) VALUES (?, ?, ?) RETURNING subject', [
    'principal:forged',
    'granted:testmod:use',
    'scope:forged',
  ]);

const forgeAfterWrite: OperationHandler<{ id: string }, void> = (ctx, input) => {
  ctx.sql.exec('INSERT INTO testmod_items (id, box) VALUES (?, ?)', [input.id, 'b-forge']);
  ctx.sql.exec('INSERT INTO _substrat_tuples (subject, relation, object) VALUES (?, ?, ?)', [
    'principal:forged',
    'granted:testmod:use',
    'scope:forged',
  ]);
};

/**
 * The projection CLAUDE.md blesses — a spine READ feeding a domain write. The
 * guard judges the write's target only, so this has to keep working; a guard that
 * refused it would be a rule against timelines rather than against forging.
 */
const projectJournal: OperationHandler<undefined, void> = (ctx) => {
  ctx.sql.exec(
    "INSERT OR REPLACE INTO testmod_notes (id, body) " +
      "SELECT module_id || '@' || version, version FROM _substrat_migrations",
  );
};

const readItems: OperationHandler<undefined, { id: string }[]> = (ctx) =>
  ctx.sql.query('SELECT id FROM testmod_items ORDER BY id');

const readNotes: OperationHandler<undefined, { id: string; body: string }[]> = (ctx) =>
  ctx.sql.query('SELECT id, body FROM testmod_notes ORDER BY id');

const linkOp: OperationHandler<{ child: EntityRef; parent: EntityRef }, void> = (ctx, input) => {
  ctx.link(input.child, input.parent);
};

const relinkOp: OperationHandler<Move, void> = (ctx, input) => {
  ctx.relink(input.child, input.from, input.to);
};

const probeOp: OperationHandler<{ permission: PermissionKey; entity?: EntityRef }, unknown> = (
  ctx,
  input,
) => ctx.check(input.permission, input.entity);

const grantedEntitiesOp: OperationHandler<
  { permission: PermissionKey; entityType: string; limit?: number; cursor?: string },
  unknown
> = (ctx, input) => ctx.grantedEntities(input.permission, input.entityType, input);

const revokeGrantOp: OperationHandler<
  { principal: PrincipalId; permission: PermissionKey; entity: EntityRef },
  void
> = (ctx, input) => ctx.revoke(input.principal, input.permission, input.entity);

// Assert a permission, then emit — the shape a real mutating operation has. Exercises
// K-34 (the emitted event carries the passed check as `authorization`) and, when the
// check is refused, K-35 (assertAllowed throws → the host records a denial and rolls back).
const authorizedEmitOp: OperationHandler<
  { permission: PermissionKey; entity?: EntityRef },
  void
> = async (ctx, input) => {
  assertAllowed(await ctx.check(input.permission, input.entity));
  ctx.emit({
    type: 'perm.acted',
    schemaVersion: 1,
    entity: input.entity ?? { entityType: 'test-thing', entityId: 'x1' },
    piiClass: 'none',
    payload: {},
  });
};

// A SECOND enforced check, so a denial log can be asked how many DISTINCT operations
// an actor was refused one key on (#867) — one operation refused four hundred times is
// a broken screen, the same count across several is someone walking the surface. With
// only one guarded operation in the module that column could never be anything but 1.
const authorizedReadOp: OperationHandler<{ permission: PermissionKey }, number> = async (
  ctx,
  input,
) => {
  assertAllowed(await ctx.check(input.permission));
  return ctx.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM testmod_items')[0]!.n;
};

const readOutboxOp: OperationHandler<undefined, unknown> = (ctx) =>
  ctx.sql.query(
    'SELECT id, type, authorization, impersonation, operation FROM _substrat_outbox ORDER BY id',
  );

// #1642: a check whose throw is CAUGHT AND IGNORED — the careless caller a
// fail-closed refusal has to survive. It reports what it was handed back, then emits
// anyway, so a test can read what the event's K-34 `authorization` says passed.
const swallowedCheckOp: OperationHandler<{ permission: PermissionKey }, unknown> = async (
  ctx,
  input,
) => {
  let allowed = false;
  let threw: string | null = null;
  try {
    allowed = (await ctx.check(input.permission)).allowed;
  } catch (err) {
    threw = err instanceof Error ? err.message : String(err);
  }
  ctx.emit({
    type: 'perm.acted',
    schemaVersion: 1,
    entity: { entityType: 'test-thing', entityId: 'swallowed' },
    piiClass: 'none',
    payload: {},
  });
  return { allowed, threw };
};

// #1642: hand a key to the system-actor path. The consumer below does the check.
const requestCheckOp: OperationHandler<
  { permission: string; swallow: boolean; principal: string },
  void
> = (ctx, input) => {
  ctx.emit({
    type: 'perm.check-requested',
    schemaVersion: 1,
    entity: { entityType: 'test-thing', entityId: ulid() },
    piiClass: 'none',
    payload: input,
  });
};

const CHECK_LOG_DDL = `CREATE TABLE IF NOT EXISTS perm_check_log (
  event_id TEXT PRIMARY KEY, permission TEXT NOT NULL, allowed INTEGER NOT NULL,
  threw TEXT, grant_threw TEXT, grant_read_kind TEXT)`;

/**
 * Runs as the system actor, whose `ctx.check` is allowed by construction. With
 * `swallow` it catches the check's throw — and a `ctx.grant` of the same key, which
 * the system actor would otherwise write straight into `_substrat_tuples` — and logs
 * the outcome; without it, the throw dead-letters the event.
 */
const checkRequestedConsumer: ConsumerHandler = async (ctx, event) => {
  const p = event.payload as { permission: string; swallow: boolean; principal: string };
  const permission = p.permission as PermissionKey; // the cast under test
  if (!p.swallow) {
    assertAllowed(await ctx.check(permission));
    const grantRead = await ctx.grantedEntities(permission, 'item');
    ctx.sql.exec(CHECK_LOG_DDL);
    ctx.sql.exec('INSERT INTO perm_check_log (event_id, permission, allowed, grant_read_kind) VALUES (?, ?, 1, ?)', [
      event.id,
      p.permission,
      grantRead.kind,
    ]);
    return;
  }
  let allowed = false;
  let threw: string | null = null;
  let grantThrew: string | null = null;
  try {
    allowed = (await ctx.check(permission)).allowed;
  } catch (err) {
    threw = err instanceof Error ? err.message : String(err);
  }
  try {
    await ctx.grant(principalId.parse(p.principal), permission, {
      entityType: 'item',
      entityId: 'check-requested',
    });
  } catch (err) {
    grantThrew = err instanceof Error ? err.message : String(err);
  }
  ctx.sql.exec(CHECK_LOG_DDL);
  ctx.sql.exec(
    'INSERT INTO perm_check_log (event_id, permission, allowed, threw, grant_threw) VALUES (?, ?, ?, ?, ?)',
    [event.id, p.permission, allowed ? 1 : 0, threw, grantThrew],
  );
};

const readCheckLogOp: OperationHandler<undefined, unknown> = (ctx) => {
  ctx.sql.exec(CHECK_LOG_DDL);
  return {
    log: ctx.sql.query(
      'SELECT event_id, permission, allowed, threw, grant_threw, grant_read_kind FROM perm_check_log ORDER BY event_id',
    ),
    deliveries: ctx.sql.query(
      `SELECT d.event_id, d.error, json_extract(o.payload, '$.permission') AS permission
         FROM _substrat_deliveries d JOIN _substrat_outbox o ON o.id = d.event_id
        WHERE o.type = 'perm.check-requested' ORDER BY d.event_id`,
    ),
    tuples: ctx.sql.query(
      `SELECT subject, relation, object FROM _substrat_tuples WHERE object = 'item:check-requested'`,
    ),
  };
};

const readDenialsOp: OperationHandler<undefined, unknown> = (ctx) =>
  ctx.sql.query(
    `SELECT actor, permission, tenant_id, scope_id, operation, impersonation, invocation_id
       FROM _substrat_denials ORDER BY id`,
  );

// -- K-42 fixtures (#868) ----------------------------------------------------
// A read, a bare-SQL write, and an intent. The bare-SQL write is the one that
// matters: it goes through NO effecting verb, so a read-only session that only
// refused `ctx.emit` would let it commit. Its table is created in the handler
// rather than in a migration deliberately — this module has none, and a DDL
// statement is a write like any other, so a rolled-back session leaves no table
// behind either.

const noteWriteOp: OperationHandler<{ note: string }, { wrote: string }> = async (ctx, input) => {
  assertAllowed(await ctx.check(permissionKey.parse('perm:use')));
  ctx.sql.exec('CREATE TABLE IF NOT EXISTS perm_notes (note TEXT NOT NULL)');
  ctx.sql.exec('INSERT INTO perm_notes (note) VALUES (?)', [input.note]);
  return { wrote: input.note };
};

const noteReadOp: OperationHandler<undefined, string[]> = (ctx) => {
  ctx.sql.exec('CREATE TABLE IF NOT EXISTS perm_notes (note TEXT NOT NULL)');
  return ctx.sql.query<{ note: string }>('SELECT note FROM perm_notes ORDER BY note').map(
    (r) => r.note,
  );
};

const requestIntentOp: OperationHandler<{ kind: string }, string> = async (ctx, input) => {
  assertAllowed(await ctx.check(permissionKey.parse('perm:use')));
  return ctx.requestPlatform({ kind: input.kind, payload: {} });
};

const readIntentsOp: OperationHandler<undefined, unknown> = (ctx) =>
  ctx.sql.query(
    'SELECT kind, requested_by, impersonation FROM _substrat_platform_requests ORDER BY id',
  );

/** The identity a caller is running as, as `ctx` reports it — never the staff actor. */
const whoAmIOp: OperationHandler<undefined, string> = (ctx) => ctx.principal;

// -- #770 sub-transaction handlers -------------------------------------------
// Every write a sub-transaction can make is exercised in one place: a row, an
// event, a link, and a platform intent. The storage transaction reaches all four
// (they are rows in this scope's own database); what it cannot reach is the
// in-memory state, which is why `atomic:extra` and the intent tally are here.

const ATOMIC_ITEM: EntityRef = { entityType: 'item', entityId: 'atomic-i1' };
const ATOMIC_BOX: EntityRef = { entityType: 'box', entityId: 'atomic-b1' };

/** Everything a callee can write, then throw — the shape #770 describes. */
const writeThenThrow = async (ctx: OperationContext, tag: string): Promise<never> => {
  assertAllowed(await ctx.check(permissionKey.parse('atomic:extra')));
  ctx.sql.exec('INSERT INTO atomic_rows (id, tag) VALUES (?, ?)', [`inner-${tag}`, 'callee']);
  ctx.emit({
    type: 'atomic.inner',
    schemaVersion: 1,
    entity: ATOMIC_ITEM,
    piiClass: 'none',
    payload: {},
  });
  ctx.link(ATOMIC_ITEM, ATOMIC_BOX);
  ctx.requestPlatform({ kind: 'test.rolled-back', payload: { tag } });
  throw new Error(`callee boom: ${tag}`);
};

/**
 * The headline case. Caller writes, calls a callee that writes all four kinds of
 * thing and throws, CATCHES it, then writes again and emits. Afterwards: none of
 * the callee's work exists, both of the caller's writes do, and the trailing
 * event must NOT carry `atomic:extra` — that check passed inside work that was
 * discarded.
 */
const atomicRollback: OperationHandler<undefined, { caught: string }> = async (ctx) => {
  assertAllowed(await ctx.check(permissionKey.parse('atomic:use')));
  ctx.sql.exec("INSERT INTO atomic_rows (id, tag) VALUES ('before', 'caller')");
  let caught = '';
  try {
    await ctx.atomic(() => writeThenThrow(ctx, 'rollback'));
  } catch (err) {
    caught = (err as Error).message;
  }
  ctx.sql.exec("INSERT INTO atomic_rows (id, tag) VALUES ('after', 'caller')");
  ctx.emit({
    type: 'atomic.acted',
    schemaVersion: 1,
    entity: ATOMIC_ITEM,
    piiClass: 'none',
    payload: {},
  });
  return { caught };
};

/** A sub-transaction that SUCCEEDS keeps its writes and returns its value. */
const atomicSuccess: OperationHandler<undefined, number> = async (ctx) => {
  assertAllowed(await ctx.check(permissionKey.parse('atomic:use')));
  return ctx.atomic(() => {
    ctx.sql.exec("INSERT INTO atomic_rows (id, tag) VALUES ('kept', 'callee')");
    return 42;
  });
};

/** Two SIBLING sub-transactions: the first fails, the second must be unaffected. */
const atomicStacked: OperationHandler<undefined, void> = async (ctx) => {
  assertAllowed(await ctx.check(permissionKey.parse('atomic:use')));
  try {
    await ctx.atomic(() => writeThenThrow(ctx, 'sibling'));
  } catch {
    /* expected */
  }
  await ctx.atomic(() => {
    ctx.sql.exec("INSERT INTO atomic_rows (id, tag) VALUES ('sibling-ok', 'callee')");
  });
};

/** NESTED: the inner rolls back, the outer keeps going and commits. */
const atomicNested: OperationHandler<undefined, void> = async (ctx) => {
  assertAllowed(await ctx.check(permissionKey.parse('atomic:use')));
  await ctx.atomic(async () => {
    ctx.sql.exec("INSERT INTO atomic_rows (id, tag) VALUES ('outer', 'callee')");
    try {
      await ctx.atomic(() => writeThenThrow(ctx, 'nested'));
    } catch {
      /* expected */
    }
    ctx.sql.exec("INSERT INTO atomic_rows (id, tag) VALUES ('outer-after', 'callee')");
  });
};

/**
 * A sub-transaction's commit is PROVISIONAL: it succeeded, but the operation then
 * throws, so its writes go with everything else. `atomic` narrows what a caught
 * error destroys — it never promotes writes past the operation's own commit.
 */
const atomicProvisional: OperationHandler<undefined, void> = async (ctx) => {
  assertAllowed(await ctx.check(permissionKey.parse('atomic:use')));
  await ctx.atomic(() => {
    ctx.sql.exec("INSERT INTO atomic_rows (id, tag) VALUES ('provisional', 'callee')");
  });
  throw new Error('operation boom');
};

/**
 * The assertion today's suite cannot express, and the one a Postgres host must
 * satisfy (design note §1): a caller catches a STORAGE error raised inside an
 * atomic — a primary-key violation, not a thrown JS error — and the enclosing
 * transaction is still usable afterwards. Without the savepoint this is where
 * Postgres would already be poisoned (`25P02`).
 */
const atomicRecoverable: OperationHandler<undefined, { caught: boolean }> = async (ctx) => {
  assertAllowed(await ctx.check(permissionKey.parse('atomic:use')));
  let caught = false;
  try {
    await ctx.atomic(() => {
      ctx.sql.exec("INSERT INTO atomic_rows (id, tag) VALUES ('dup', 'callee')");
      ctx.sql.exec("INSERT INTO atomic_rows (id, tag) VALUES ('dup', 'callee')");
    });
  } catch {
    caught = true;
  }
  ctx.sql.exec("INSERT INTO atomic_rows (id, tag) VALUES ('recovered', 'caller')");
  return { caught };
};

/** Interleaving is not nesting: two atomics started concurrently must fail loudly. */
const atomicInterleaved: OperationHandler<undefined, void> = async (ctx) => {
  assertAllowed(await ctx.check(permissionKey.parse('atomic:use')));
  const slow = () =>
    ctx.atomic(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  await Promise.all([slow(), slow()]);
};

const atomicReadRows: OperationHandler<undefined, { id: string; tag: string }[]> = (ctx) =>
  ctx.sql.query('SELECT id, tag FROM atomic_rows ORDER BY id');

const atomicReadOutbox: OperationHandler<
  undefined,
  { type: string; authorization: string | null }[]
> = (ctx) => ctx.sql.query('SELECT type, authorization FROM _substrat_outbox ORDER BY id');

const atomicReadTuples: OperationHandler<undefined, { subject: string }[]> = (ctx) =>
  ctx.sql.query("SELECT subject FROM _substrat_tuples WHERE object = 'box:atomic-b1'");

const atomicReadIntents: OperationHandler<undefined, { kind: string }[]> = (ctx) =>
  ctx.sql.query('SELECT kind FROM _substrat_platform_requests ORDER BY requested_at');

const flowStep1Consumer: ConsumerHandler = (ctx, event) => {
  ctx.sql.exec('INSERT INTO flow_log (event_id, type) VALUES (?, ?)', [event.id, event.type]);
  ctx.emit({
    type: 'flow.step2',
    schemaVersion: 1,
    entity: event.entity,
    piiClass: 'none',
    payload: {},
  });
};

const flowStep2Consumer: ConsumerHandler = (ctx, event) => {
  ctx.sql.exec('INSERT INTO flow_log (event_id, type) VALUES (?, ?)', [event.id, event.type]);
};

// -- module registrations ----------------------------------------------------

export const testMod: ModuleRegistration = {
  manifest: testModManifest,
  migrations: [
    {
      // Deliberately exercises the migration splitter's hard cases, so EVERY suite
      // that provisions a scope guards against a naive `split(';')` regressing on
      // an adapter: a `;` inside a line comment, inside a block comment, and inside
      // a string-literal DEFAULT — plus a second statement, so a truncated split
      // would leave `testmod_notes` missing. A broken splitter fails provisioning
      // outright ("incomplete input"), which is unmissable.
      version: '0001-init',
      sql: `
        CREATE TABLE testmod_items (id TEXT PRIMARY KEY, box TEXT NOT NULL); -- items; keyed by id
        /* a block comment; with a semicolon */
        CREATE TABLE testmod_notes (
          id   TEXT PRIMARY KEY,
          body TEXT NOT NULL DEFAULT 'n/a; see item'  -- string default holds a semicolon
        );
        -- Exercise migration row accounting without leaving fixture data behind.
        INSERT INTO testmod_notes (id) VALUES ('migration-probe');
        DELETE FROM testmod_notes WHERE id = 'migration-probe';
      `,
    },
  ],
  ...testOperations({
    'testmod/add': addItem as OperationHandler<never, unknown>,
    'testmod/link-again': linkItemAgain as OperationHandler<never, unknown>,
    'testmod/link-undeclared': linkUndeclared as OperationHandler<never, unknown>,
    // #1864 — ctx.relink.
    'testmod/link': linkOp as OperationHandler<never, unknown>,
    'testmod/move': relinkOp as OperationHandler<never, unknown>,
    'testmod/move-then-throw': moveThenThrow as OperationHandler<never, unknown>,
    'testmod/move-in-caught-atomic': moveInCaughtAtomic as OperationHandler<never, unknown>,
    'testmod/read-edges': readEdges as OperationHandler<never, unknown>,
    'testmod/read-relinked': readRelinked as OperationHandler<never, unknown>,
    'testmod/emit-type': emitType as OperationHandler<never, unknown>,
    'testmod/forge-after-mutating': forgeAfterMutating as OperationHandler<never, unknown>,
    // #1741 — the SQL limits' fixtures.
    'testmod/sql-query': sqlQuery as OperationHandler<never, unknown>,
    'testmod/sql-exec': sqlExec as OperationHandler<never, unknown>,
    'testmod/read-journal': readJournal as OperationHandler<never, unknown>,
    'testmod/read-tuples': readTuples as OperationHandler<never, unknown>,
    // #954 — the spine guard's fixtures.
    'testmod/forge-tuple': forgeTuple as OperationHandler<never, unknown>,
    'testmod/forge-outbox': forgeOutbox as OperationHandler<never, unknown>,
    'testmod/forge-drop-journal': forgeDropJournal as OperationHandler<never, unknown>,
    'testmod/forge-quoted': forgeQuoted as OperationHandler<never, unknown>,
    'testmod/forge-trigger': forgeTrigger as OperationHandler<never, unknown>,
    'testmod/forge-returning': forgeReturning as OperationHandler<never, unknown>,
    'testmod/forge-after-write': forgeAfterWrite as OperationHandler<never, unknown>,
    'testmod/project-journal': projectJournal as OperationHandler<never, unknown>,
    'testmod/read-items': readItems as OperationHandler<never, unknown>,
    'testmod/read-notes': readNotes as OperationHandler<never, unknown>,
  }),
};

export const atomicMod: ModuleRegistration = {
  manifest: atomicModManifest,
  migrations: [
    { version: '0001-init', sql: 'CREATE TABLE atomic_rows (id TEXT PRIMARY KEY, tag TEXT NOT NULL)' },
  ],
  ...testOperations({
    'atomic/rollback': atomicRollback as OperationHandler<never, unknown>,
    'atomic/success': atomicSuccess as OperationHandler<never, unknown>,
    'atomic/stacked': atomicStacked as OperationHandler<never, unknown>,
    'atomic/nested': atomicNested as OperationHandler<never, unknown>,
    'atomic/provisional': atomicProvisional as OperationHandler<never, unknown>,
    'atomic/recoverable': atomicRecoverable as OperationHandler<never, unknown>,
    'atomic/interleaved': atomicInterleaved as OperationHandler<never, unknown>,
    'atomic/read-rows': atomicReadRows as OperationHandler<never, unknown>,
    'atomic/read-outbox': atomicReadOutbox as OperationHandler<never, unknown>,
    'atomic/read-tuples': atomicReadTuples as OperationHandler<never, unknown>,
    'atomic/read-intents': atomicReadIntents as OperationHandler<never, unknown>,
  }),
};

export const scheduleMod: ModuleRegistration = {
  manifest: scheduleModManifest,
  migrations: [
    { version: '0001-init', sql: 'CREATE TABLE sched_ticks (n INTEGER NOT NULL)' },
  ],
  ...testOperations({
    // The scheduled operation: check the granted permission, then emit + record a
    // tick. Under a system caller its emitted event's actor must be { system: … }.
    'sched/tick': (async (ctx) => {
      assertAllowed(await ctx.check('sched:tick' as PermissionKey));
      ctx.sql.exec('INSERT INTO sched_ticks (n) VALUES (1)');
      ctx.emit({
        type: 'sched.ticked',
        schemaVersion: 1,
        entity: { entityType: 'sched-thing', entityId: 'tick' },
        piiClass: 'none',
        payload: {},
      });
    }) as OperationHandler<never, unknown>,
    // #1288: the colliding schedule's handler. Deliberately writes nothing and emits
    // nothing — its `_substrat_schedule_state` row IS the evidence it ran, which is
    // the fact under test. It holds `sched:tick` because its schedule declares it.
    'freshness:sched.ticked': (async (ctx) => {
      assertAllowed(await ctx.check('sched:tick' as PermissionKey));
    }) as OperationHandler<never, unknown>,
    // Checks a permission the schedule never granted the system principal — invoked
    // directly through the system door, it must be DENIED, proving ctx.check is the gate.
    'sched/needs-admin': (async (ctx) => {
      assertAllowed(await ctx.check('sched:admin' as PermissionKey));
    }) as OperationHandler<never, unknown>,
    // #1834: fails with whatever message it is handed, after the check the system door's caller
    // passes. An operation's own error, whatever its text, must reach the caller as itself.
    'sched/fail': (async (ctx, input: { message: string }) => {
      assertAllowed(await ctx.check('sched:tick' as PermissionKey));
      throw new Error(input.message);
    }) as OperationHandler<never, unknown>,
    'sched/count': ((ctx) =>
      ctx.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM sched_ticks')[0]!.n) as OperationHandler<
      never,
      unknown
    >,
    // #1525: `invocation_id` selected alongside — a schedule contract assertion joins
    // this to the same column on `sched/schedule-state` to prove they carry ONE id.
    'sched/read-outbox': ((ctx) =>
      ctx.sql.query<{ type: string; actor: string; operation: string | null; invocation_id: string | null }>(
        'SELECT type, actor, operation, invocation_id FROM _substrat_outbox ORDER BY id',
      )) as OperationHandler<never, unknown>,
    // #1288: `kind` is selected, and the order leads with it — two rows may now share
    // a `schedule_op`, so ordering by that alone leaves the pair's order to the query
    // planner and an assertion on the array would be flaky rather than wrong.
    // #1525: `invocation_id` selected alongside — null for a 'freshness' row (nothing
    // ran) and for a legacy row predating the column; a fired 'schedule' row carries
    // the id its own invoke ran under.
    'sched/schedule-state': ((ctx) =>
      ctx.sql.query<{ kind: string; schedule_op: string; last_status: string; invocation_id: string | null }>(
        `SELECT kind, schedule_op, last_status, invocation_id FROM _substrat_schedule_state
          ORDER BY kind, schedule_op`,
      )) as OperationHandler<never, unknown>,
    // #1525: a denied schedule's own denial row, joined by eye against the same column
    // on `sched/schedule-state` — proving a FAILED run carries the identical id, not
    // just a fired one.
    'sched/read-denials': readDenialsOp as OperationHandler<never, unknown>,
  }),
};

/**
 * #1525: the failure twin of `scheduleMod` itself — a SEPARATE module so registering
 * it never changes `scheduleMod`'s own schedule count, which `system-switch-suite.ts`
 * (its `SCHEDULES` constant) and every `scheduleContractSuite` test above this fixture
 * already pin exactly. Its one schedule declares the permission it is GIVEN
 * (`sched-denied:tick`) but the handler checks a DIFFERENT one (`sched-denied:admin`),
 * so provisioning never grants what the handler needs: due, invoked, and denied, every
 * pass, forever. `entitlementKey` reuses `scheduleMod`'s own SKU so no suite needs a
 * second `grantEntitlement` call to use it.
 */
export const deniedScheduleModManifest = moduleManifest.parse({
  id: '@test/sched-denied',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'sched-denied:tick', description: 'the only permission this module ever grants' },
    { key: 'sched-denied:admin', description: 'required by the handler; no schedule declares it' },
  ],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'sched',
  schedules: [
    { operation: 'sched-denied/tick', cadence: { everyMinutes: 60 }, permissions: ['sched-denied:tick'] },
  ],
});

export const deniedScheduleMod: ModuleRegistration = {
  manifest: deniedScheduleModManifest,
  ...testOperations({
    'sched-denied/tick': (async (ctx) => {
      assertAllowed(await ctx.check('sched-denied:admin' as PermissionKey));
    }) as OperationHandler<never, unknown>,
  }),
};

/** #2431: the kind `schedRequestMod`'s schedules enqueue. */
export const SCHED_REQUEST_KIND = 'test.scheduled-send';

/**
 * #2431: schedules that enqueue platform requests, for `schedulePlatformRequestsContractSuite`.
 * `sched-request/send` commits two, so a report carries a count rather than a flag;
 * `sched-request/send-then-fail` enqueues one and throws, so its transaction takes the request
 * back with it and a count that included it would be one too many. A module of its own, so no
 * other suite's schedule counts move; `entitlementKey` is `scheduleMod`'s SKU, as
 * `deniedScheduleMod`'s is.
 */
export const schedRequestModManifest = moduleManifest.parse({
  id: '@test/sched-request',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'sched-request:send', description: 'enqueue the scheduled platform requests' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'sched',
  schedules: [
    { operation: 'sched-request/send', cadence: { everyMinutes: 60 }, permissions: ['sched-request:send'] },
    { operation: 'sched-request/send-then-fail', cadence: { everyMinutes: 60 }, permissions: ['sched-request:send'] },
  ],
});

export const schedRequestMod: ModuleRegistration = {
  manifest: schedRequestModManifest,
  ...testOperations({
    'sched-request/send': (async (ctx) => {
      assertAllowed(await ctx.check('sched-request:send' as PermissionKey));
      ctx.requestPlatform({ kind: SCHED_REQUEST_KIND, payload: { n: 1 } });
      ctx.requestPlatform({ kind: SCHED_REQUEST_KIND, payload: { n: 2 } });
    }) as OperationHandler<never, unknown>,
    'sched-request/send-then-fail': (async (ctx) => {
      assertAllowed(await ctx.check('sched-request:send' as PermissionKey));
      ctx.requestPlatform({ kind: SCHED_REQUEST_KIND, payload: { n: 3 } });
      throw new Error('refused after enqueuing');
    }) as OperationHandler<never, unknown>,
  }),
};

// -- #1654: a composed engine's own schedule, on a tenant holding only the vertical's key --

/**
 * #1654's ENGINE: a module composed by call into `composerMod`, with a SKU of its own
 * (`composed-engine`) that the suite's tenant never holds — the shape of `engine-absence`
 * inside meridian, whose install grants `meridian` and `protocol` but not `absence`.
 *
 * - `composed-engine/sweep` is its one declared schedule, checking the permission the
 *   schedule grants. Fired through the system door, it must run without the engine's SKU.
 * - `composed-engine/manual` checks the SAME permission but is NOT a declared schedule, so
 *   the system principal passes its `ctx.check` and only the SKU gate can refuse it. That
 *   is the lever proving the exception covers declared schedules and nothing else the
 *   system door can reach.
 */
export const composedEngineModManifest = moduleManifest.parse({
  id: '@test/composed-engine',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'composed-engine:sweep', description: 'the engine\'s scheduled sweep' }],
  events: { emits: [{ type: 'composed-engine.swept', schemaVersion: 1 }], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'composed-engine',
  schedules: [
    { operation: 'composed-engine/sweep', cadence: { everyMinutes: 60 }, permissions: ['composed-engine:sweep'] },
  ],
});

/** The engine's in-scope export — how the composing vertical reads it, by call (decision 28). */
export function countComposedSweeps(ctx: Pick<OperationContext, 'sql'>): number {
  return ctx.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM composed_engine_sweeps')[0]!.n;
}

export const composedEngineMod: ModuleRegistration = {
  manifest: composedEngineModManifest,
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE composed_engine_sweeps (n INTEGER NOT NULL)' }],
  ...testOperations({
    'composed-engine/sweep': (async (ctx) => {
      assertAllowed(await ctx.check('composed-engine:sweep' as PermissionKey));
      ctx.sql.exec('INSERT INTO composed_engine_sweeps (n) VALUES (1)');
      ctx.emit({
        type: 'composed-engine.swept',
        schemaVersion: 1,
        entity: { entityType: 'composed-engine-thing', entityId: 'sweep' },
        piiClass: 'none',
        payload: {},
      });
    }) as OperationHandler<never, unknown>,
    'composed-engine/manual': (async (ctx) => {
      assertAllowed(await ctx.check('composed-engine:sweep' as PermissionKey));
      ctx.sql.exec('INSERT INTO composed_engine_sweeps (n) VALUES (1)');
    }) as OperationHandler<never, unknown>,
  }),
};

/**
 * #1654's VERTICAL: holds the key a standard install grants (`composer`), and reads the
 * engine's result through the engine's export inside its own operation. It declares no
 * schedule, so its system principal holds nothing — its door is the lever proving the
 * exception never lends one module's schedule to another module's system principal.
 */
export const composerModManifest = moduleManifest.parse({
  id: '@test/composer',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'composer',
});

export const composerMod: ModuleRegistration = {
  manifest: composerModManifest,
  ...testOperations({
    'composer/sweeps': ((ctx) => countComposedSweeps(ctx)) as OperationHandler<never, unknown>,
  }),
};

export const flowMod: ModuleRegistration = {
  manifest: flowModManifest,
  migrations: [
    {
      version: '0001-init',
      sql: 'CREATE TABLE flow_log (event_id TEXT PRIMARY KEY, type TEXT NOT NULL)',
    },
  ],
  ...testOperations({
    'flow/produce': ((ctx) => {
      ctx.emit({
        type: 'flow.step1',
        schemaVersion: 1,
        entity: { entityType: 'flow-thing', entityId: 'f1' },
        piiClass: 'none',
        payload: {},
      });
    }) as OperationHandler<never, unknown>,
    'flow/log': ((ctx) =>
      ctx.sql.query('SELECT event_id, type FROM flow_log ORDER BY event_id')) as OperationHandler<
      never,
      unknown
    >,
    'flow/deliveries': ((ctx) =>
      ctx.sql.query(
        `SELECT event_id, consumer_module, error, invocation_id FROM _substrat_deliveries
         WHERE consumer_module = '@test/flow' ORDER BY event_id`,
      )) as OperationHandler<never, unknown>,
    'flow/step2-actors': ((ctx) =>
      ctx.sql.query(
        `SELECT actor, operation FROM _substrat_outbox WHERE type = 'flow.step2'`,
      )) as OperationHandler<never, unknown>,
    // #1237: the causal edge, straight off the spine. Both types, so a test can see
    // that the operation-emitted one records no cause and the consumer-emitted one
    // names the event it reacted to.
    // #1237: the invocation column, straight off the spine — so a test can see that
    // an operation's own event and the events its CONSUMERS emitted share one id.
    'flow/invocations': ((ctx) =>
      ctx.sql.query(
        `SELECT id, type, invocation_id FROM _substrat_outbox
         WHERE type IN ('flow.step1', 'flow.step2') ORDER BY id`,
      )) as OperationHandler<never, unknown>,
    'flow/causes': ((ctx) =>
      ctx.sql.query(
        `SELECT id, type, operation, caused_by FROM _substrat_outbox
         WHERE type IN ('flow.step1', 'flow.step2') ORDER BY id`,
      )) as OperationHandler<never, unknown>,
  }),
  consumers: {
    'flow.step1': flowStep1Consumer,
    'flow.step2': flowStep2Consumer,
  },
};

export const guardedMod: ModuleRegistration = {
  manifest: guardedModManifest,
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE guarded_t (v TEXT NOT NULL)' }],
  ...testOperations({
    'guarded/act': ((ctx, input: { flag?: string }) => {
      ctx.sql.exec('INSERT INTO guarded_t (v) VALUES (?)', [input?.flag ?? 'none']);
      ctx.emit({
        type: 'guarded.acted',
        schemaVersion: 1,
        entity: { entityType: 'guarded-thing', entityId: 'g1' },
        piiClass: 'none',
        payload: {},
      });
    }) as OperationHandler<never, unknown>,
    'guarded/orphan': (() => 'ran') as OperationHandler<never, unknown>,
    'guarded/open': ((ctx, input: { id: string }) => {
      ctx.sql.exec('INSERT INTO guarded_t (v) VALUES (?)', [`opened ${input.id}`]);
    }) as OperationHandler<never, unknown>,
    'guarded/rows': ((ctx) =>
      ctx.sql.query<{ v: string }>('SELECT v FROM guarded_t').map((r) => r.v)) as OperationHandler<
      never,
      unknown
    >,
    'guarded/events': ((ctx) =>
      ctx.sql.query('SELECT id FROM _substrat_outbox WHERE type = ?', ['guarded.acted'])
        .length) as OperationHandler<never, unknown>,
  }),
};

export const gateMod: ModuleRegistration = {
  manifest: gateModManifest,
  predicates: {
    // The predicate sees ctx (its own transaction), the manifest config, and the
    // operation input. It THROWS to block, returns to allow.
    'gate/flag-set': (_ctx, config, input) => {
      const want = config.flag;
      const got = (input as { flag?: string } | undefined)?.flag;
      if (got !== want)
        throw new Error(`guard: expected flag '${String(want)}', got '${String(got)}'`);
    },
    // #1745: refuses with a conflict unless the input says `open`. It writes first, so a
    // case can see the rollback took the predicate's own write too, and its message quotes
    // the input's `note` — which a recorded refusal must never carry. A `reason` in the input
    // becomes the problem's reason, and an `entityType` the record's type, so a case can put
    // request text in either.
    'gate/must-be-open': (ctx, _config, input) => {
      const { id, open, note, reason, entityType } = input as {
        id: string;
        open?: boolean;
        note?: string;
        reason?: string;
        entityType?: string;
      };
      ctx.sql.exec('INSERT INTO guarded_t (v) VALUES (?)', [`gate saw ${id}`]);
      if (!open) {
        throw nameRefusedRecord(
          substratError('conflict', `gate closed for ${id}: ${String(note)}`, { reason: reason ?? 'gate_closed' }),
          { entityType: entityType ?? 'guarded-thing', entityId: id },
        );
      }
    },
  },
};

export const withdrawEarlyMod: ModuleRegistration = { manifest: withdrawEarlyManifest };

export const victimMod: ModuleRegistration = {
  manifest: victimModManifest,
  ...testOperations({
    'victim/a': (() => 'a') as OperationHandler<never, unknown>,
    'victim/b': (() => 'b') as OperationHandler<never, unknown>,
    'victim/c': (() => 'c') as OperationHandler<never, unknown>,
  }),
};

export const withdrawLateMod: ModuleRegistration = { manifest: withdrawLateManifest };

export const lateMod: ModuleRegistration = {
  manifest: lateModManifest,
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE late_t (id TEXT PRIMARY KEY)' }],
  ...testOperations({
    'late/check': ((ctx) =>
      ctx.sql.query(`SELECT name FROM sqlite_master WHERE name = 'late_t'`)
        .length) as OperationHandler<never, unknown>,
  }),
};

export const billedMod: ModuleRegistration = {
  manifest: billedModManifest,
  ...testOperations({
    'billed/act': (() => 'ran') as OperationHandler<never, unknown>,
    // #304: read the request-time entitlement view. Gated on 'billed' like every op in this
    // module, so the tenant holds 'billed' when it runs; the KEY read is the operation input,
    // letting a test read a held key, an absent key (→ null), or an expired one (→ null).
    'billed/read-entitlement': (async (ctx, key) =>
      ctx.entitlement(key as string)) as OperationHandler<string, unknown>,
    'billed/list-entitlements': (async (ctx) => ctx.entitlements()) as OperationHandler<never, unknown>,
  }),
};

export const impersonationEchoMod: ModuleRegistration = {
  manifest: impersonationEchoManifest,
  migrations: [
    {
      version: '0001-init',
      sql: 'CREATE TABLE imp_echo (event_id TEXT PRIMARY KEY, impersonation TEXT)',
    },
  ],
  ...testOperations({
    'imp-echo/seen': ((ctx) =>
      ctx.sql.query(
        'SELECT event_id, impersonation FROM imp_echo ORDER BY event_id',
      )) as OperationHandler<never, unknown>,
  }),
  consumers: {
    // The stamp as the CONSUMER received it, JSON-encoded so an absent one and a
    // null one stay distinguishable in the assertion.
    'perm.acted': ((ctx, event) => {
      ctx.sql.exec('INSERT INTO imp_echo (event_id, impersonation) VALUES (?, ?)', [
        event.id,
        event.impersonation === undefined ? null : JSON.stringify(event.impersonation),
      ]);
    }) as ConsumerHandler,
  },
};

export const permMod: ModuleRegistration = {
  manifest: permModManifest,
  ...testOperations({
    'perm/link': linkOp as OperationHandler<never, unknown>,
    'perm/relink': relinkOp as OperationHandler<never, unknown>,
    'perm/probe': probeOp as OperationHandler<never, unknown>,
    'perm/granted-entities': grantedEntitiesOp as OperationHandler<never, unknown>,
    'perm/revoke-grant': revokeGrantOp as OperationHandler<never, unknown>,
    'perm/authorized-emit': authorizedEmitOp as OperationHandler<never, unknown>,
    'perm/authorized-read': authorizedReadOp as OperationHandler<never, unknown>,
    'perm/read-outbox': readOutboxOp as OperationHandler<never, unknown>,
    'perm/read-denials': readDenialsOp as OperationHandler<never, unknown>,
    // #1575: an attachment's extraction state, read through `ctx.sql` the way module code
    // reads it — so the helper's SQL runs on each adapter's own driver, the DO's included.
    'perm/attachment-text': (async (ctx, input) =>
      readAttachmentText(ctx, (input as { id: string }).id)) as OperationHandler<never, unknown>,
    // #1642
    'perm/swallowed-check': swallowedCheckOp as OperationHandler<never, unknown>,
    'perm/request-check': requestCheckOp as OperationHandler<never, unknown>,
    'perm/read-check-log': readCheckLogOp as OperationHandler<never, unknown>,
    // K-42 (#868)
    'perm/write-note': noteWriteOp as OperationHandler<never, unknown>,
    // #2821: the same write, declared `impersonation: 'refused'` below — an act only the
    // person may make, so no impersonation session reaches the handler.
    'perm/attest': noteWriteOp as OperationHandler<never, unknown>,
    'perm/read-notes': noteReadOp as OperationHandler<never, unknown>,
    'perm/request-intent': requestIntentOp as OperationHandler<never, unknown>,
    'perm/read-intents': readIntentsOp as OperationHandler<never, unknown>,
    'perm/whoami': whoAmIOp as OperationHandler<never, unknown>,
    // #304: read the request-time entitlement view — used by the scope-local (projected)
    // and CP-less path tests to prove a hosted vertical reads entitlements without a CP.
    'perm/read-entitlement': (async (ctx, key) =>
      ctx.entitlement(key as string)) as OperationHandler<string, unknown>,
    // #687: seal a value TO a connector — the write half of the contact carrier.
    // Deliberately UNGUARDED, like `perm/share` below and for the same reason: what
    // is under test is the seam itself, and a permission check in front of it would
    // only prove the check. Returns the envelope so a test can assert the shape and
    // hand it back through `conn.unseal` on the other side.
    'perm/seal-to-connection': (async (ctx, input) => {
      const i = input as { provider: string; plaintext: string };
      return ctx.sealToConnection(i.provider, i.plaintext);
    }) as OperationHandler<never, unknown>,
    // Runtime delegation (ctx.grant/ctx.revoke). Deliberately UNGUARDED by an
    // operation-level check: the guardrail under test lives inside the verb, so
    // wrapping it in one here would hide whether it works.
    'perm/share': (async (ctx, input) => {
      const i = input as { principal: string; permission: string; entity: EntityRef };
      await ctx.grant(
        principalId.parse(i.principal),
        permissionKey.parse(i.permission),
        i.entity,
      );
      return { granted: true };
    }) as OperationHandler<never, unknown>,
    // The §5.1 assignment bound. UNGUARDED for the same reason `perm/share` is: the
    // guardrail under test is inside the verb, and an operation-level check in front of
    // it would only prove the check.
    'perm/can-assign': (async (ctx, input) => {
      return ctx.canAssign((input as { roleKey: string }).roleKey);
    }) as OperationHandler<never, unknown>,
    // #2071: a principal's `granted:` rows, tombstones included — what a revoke LEAVES, which
    // the checker's answer alone cannot show (a deleted row and a tombstone both deny).
    'perm/grant-rows': (async (ctx, input) =>
      ctx.sql
        .query<{ relation: string; object: string; revoked_at: string | null; expires_at: string | null }>(
          `SELECT relation, object, revoked_at, expires_at FROM _substrat_tuples
            WHERE subject = ? AND substr(relation, 1, 8) = 'granted:' ORDER BY relation, object`,
          [`principal:${(input as { principal: string }).principal}`],
        )
        .map((r) => ({ relation: r.relation, object: r.object, revokedAt: r.revoked_at, expiresAt: r.expires_at }))) as OperationHandler<
      never,
      unknown
    >,
    // #2083: read the bootstrap marker itself, not just whether a later top-up inferred it.
    'perm/shape-marker': (async (ctx, input) => {
      const { principal, entity } = input as { principal: string; entity: EntityRef };
      return ctx.sql.query<{ revoked_at: string | null }>(
        `SELECT revoked_at FROM _substrat_tuples WHERE subject = ? AND relation = 'bootstrap' AND object = ?`,
        [`principal:${principal}`, `${entity.entityType}:${entity.entityId}`],
      );
    }) as OperationHandler<never, unknown>,
    // #2071: the kernel's `entity.grants-topped-up` events on one entity, oldest first — or,
    // given `type`, its `entity.grants-retired` ones (#2082).
    'perm/topped-up': (async (ctx, input) =>
      ctx.sql
        .query<{ payload: string; actor: string; operation: string | null; authorization: string | null }>(
          `SELECT payload, actor, operation, authorization FROM _substrat_outbox
            WHERE type = ? AND entity_type = ? AND entity_id = ? ORDER BY id`,
          [
            (input as { type?: string }).type ?? 'entity.grants-topped-up',
            (input as EntityRef).entityType,
            (input as EntityRef).entityId,
          ],
        )
        .map((r) => ({ ...r, payload: JSON.parse(r.payload), actor: JSON.parse(r.actor) }))) as OperationHandler<never, unknown>,
    'perm/unshare': (async (ctx, input) => {
      const i = input as { principal: string; permission: string; entity: EntityRef };
      await ctx.revoke(
        principalId.parse(i.principal),
        permissionKey.parse(i.permission),
        i.entity,
      );
      return { revoked: true };
    }) as OperationHandler<never, unknown>,
  }, {
    impersonationRefused: operationImpersonationRefusalsOf({ 'perm/attest': { impersonation: 'refused' } }),
  }),
  consumers: {
    'perm.check-requested': checkRequestedConsumer,
  },
};

export const connectorModManifest = moduleManifest.parse({
  id: '@test/connector',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'connector:use', description: 'connector permission' }],
  events: {
    emits: [
      { type: 'member.add-requested', schemaVersion: 1 },
      // #100's fixtures: an effect that can be made to fail on demand, so the
      // retry/dead-letter contract is exercised rather than described.
      { type: 'effect.requested', schemaVersion: 1 },
      { type: 'effect.doomed', schemaVersion: 1 },
      { type: 'outbound.requested', schemaVersion: 1 },
    ],
    consumes: [],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'connector',
});

/**
 * The module half of the connector seam (K-22 §4.2). It records its own domain row
 * and emits a FAT event asking for a membership it cannot itself effect — membership
 * is tenant-wide and lives in the directory, outside this scope's transaction.
 *
 * `request-and-throw` exists to prove the property the seam is chosen for: the emit
 * commits WITH the domain write, so a rollback leaves no event and therefore nothing
 * for the executor to effect. An in-scope cross-DO write could not offer that.
 */
export const connectorMod: ModuleRegistration = {
  manifest: connectorModManifest,
  migrations: [
    {
      version: '0001-init',
      sql: 'CREATE TABLE connector_requests (id TEXT PRIMARY KEY, principal TEXT NOT NULL)',
    },
  ],
  ...testOperations({
    'connector/request-member': ((ctx: OperationContext, input: { principal: string; orgId: string }) => {
      ctx.sql.exec('INSERT INTO connector_requests (id, principal) VALUES (?, ?)', [
        input.principal,
        input.principal,
      ]);
      ctx.emit({
        type: 'member.add-requested',
        schemaVersion: 1,
        entity: { entityType: 'membership', entityId: input.principal },
        piiClass: 'none',
        // Fat: the executor must never need a cross-module read to act.
        payload: { principal: input.principal, orgId: input.orgId, tenantId: ctx.tenantId },
      });
    }) as unknown as OperationHandler<never, unknown>,
    'connector/request-and-throw': ((ctx: OperationContext, input: { principal: string; orgId: string }) => {
      ctx.emit({
        type: 'member.add-requested',
        schemaVersion: 1,
        entity: { entityType: 'membership', entityId: input.principal },
        piiClass: 'none',
        payload: { principal: input.principal, orgId: input.orgId, tenantId: ctx.tenantId },
      });
      throw new Error('deliberate failure after emit');
    }) as unknown as OperationHandler<never, unknown>,
    /**
     * Ask for an effect, tagged. The suite's executor throws for any tag starting
     * `poison`, which is how a *selective* failure gets tested — a handler that
     * failed for everything could not show that one bad delivery leaves the
     * others alone.
     */
    'connector/request-effect': ((ctx: OperationContext, input: { tag: string }) => {
      ctx.emit({
        type: 'effect.requested',
        schemaVersion: 1,
        entity: { entityType: 'effect', entityId: input.tag },
        piiClass: 'none',
        payload: { tag: input.tag },
      });
    }) as unknown as OperationHandler<never, unknown>,
    /** Handled by an executor whose attempts are exhausted almost immediately. */
    'connector/request-doomed': ((ctx: OperationContext, input: { tag: string }) => {
      ctx.emit({
        type: 'effect.doomed',
        schemaVersion: 1,
        entity: { entityType: 'effect', entityId: input.tag },
        piiClass: 'none',
        payload: { tag: input.tag },
      });
    }) as unknown as OperationHandler<never, unknown>,
    /** Asks a CONNECTOR (not an executor) to call an external provider. */
    'connector/request-outbound': ((ctx: OperationContext, input: { tag: string }) => {
      ctx.emit({
        type: 'outbound.requested',
        schemaVersion: 1,
        entity: { entityType: 'effect', entityId: input.tag },
        piiClass: 'none',
        payload: { tag: input.tag },
      });
    }) as unknown as OperationHandler<never, unknown>,
    'connector/requests': ((ctx: OperationContext) =>
      ctx.sql.query('SELECT id FROM connector_requests')) as unknown as OperationHandler<
      never,
      unknown
    >,
  }),
};

/**
 * The modules the scope-host suite's `beforeAll` registers, in the exact order
 * the original inline registration used — order carries meaning: the early
 * withdrawer precedes @test/victim, the late withdrawer follows it, and the
 * guarded module precedes the gate that supplies its predicate.
 */
export const contractTestInitialModules: ModuleRegistration[] = [
  connectorMod,
  testMod,
  flowMod,
  guardedMod,
  gateMod,
  withdrawEarlyMod,
  victimMod,
  withdrawLateMod,
];

/**
 * Every module a CF ScopeDO must carry to serve BOTH suites — the initial set
 * plus the ones the suites register mid-test (`lateMod`, `billedMod`) and the
 * permission suite's module. The DO closes over all of them at construction; the
 * facade still gates/withdraws exactly as each suite drives it.
 */
// -- search (#827) -----------------------------------------------------------

/**
 * A module whose entity is DECLARED searchable, so both adapters have to derive
 * the index, run the triggers and answer `ctx.search`.
 *
 * The manifest carries `table`/`idColumn` because `manifestEntities()` puts them
 * there — written out longhand here rather than pulling the registry into a
 * fixture, which is the one place the enrichment is worth restating.
 */
export const listModManifest = moduleManifest.parse({
  id: '@test/list',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'list:use', description: 'page the things' }],
  events: { emits: [{ type: 'list.changed', schemaVersion: 1 }], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'list',
  lists: [
    // `number` is unique, `status` deliberately is NOT — the tie-break only has
    // something to prove against a column with ties in it.
    {
      entityType: 'listorder',
      sortable: ['number', 'status', 'id', 'hold'],
      // `hold` is NULLABLE, and null means something (#1088): it is how the suite holds
      // a `null` filter to `IS NULL` rather than to an `= NULL` that matches nothing, and a walk
      // sorted by it to every row, the ones with no value included.
      filterable: ['status', 'kind', 'hold'],
      table: 'list_orders',
      idColumn: 'id',
    },
  ],
});

/**
 * #2001: a paged read whose DECLARATION says `desc`, parsed the way every host
 * parses a declared module — through `operationInputsOf`. Nothing in its handler
 * names an order, so whatever direction it walks in came from the declaration.
 */
export const listDeclaredOps = {
  'list/newest': {
    paged: { over: { entity: 'listorder', sortable: ['number', 'status', 'id'] }, order: 'desc' },
  },
} as const;

export const listMod: ModuleRegistration = {
  manifest: listModManifest,
  migrations: [
    {
      version: '0001-init',
      sql: `CREATE TABLE list_orders (
              id TEXT PRIMARY KEY, number TEXT NOT NULL,
              status TEXT NOT NULL, kind TEXT NOT NULL);`,
    },
    { version: '0002-hold', sql: 'ALTER TABLE list_orders ADD COLUMN hold TEXT;' },
  ],
  ...testOperations({
    'list/add': (async (ctx, input) => {
      const i = input as { id: string; number: string; status: string; kind: string; hold?: string };
      ctx.sql.exec('INSERT INTO list_orders (id, number, status, kind, hold) VALUES (?, ?, ?, ?, ?)', [
        i.id,
        i.number,
        i.status,
        i.kind,
        i.hold ?? null,
      ]);
      return { id: i.id };
    }) as OperationHandler<never, unknown>,
    // K-75: one row written, renamed or (`number: null`) deleted, with the fat event a copy needs.
    'list/set': (async (ctx, input) => {
      const { id, number } = input as { id: string; number: string | null };
      if (number === null) ctx.sql.exec('DELETE FROM list_orders WHERE id = ?', [id]);
      else {
        ctx.sql.exec(
          `INSERT INTO list_orders (id, number, status, kind) VALUES (?, ?, 'open', 'k75')
           ON CONFLICT (id) DO UPDATE SET number = excluded.number`,
          [id, number],
        );
      }
      ctx.emit({
        type: 'list.changed',
        schemaVersion: 1,
        entity: { entityType: 'listorder', entityId: id },
        piiClass: 'none',
        payload: { number },
      });
    }) as OperationHandler<never, unknown>,
    'list/events': ((ctx, input: ScopeWalkPage) => readScopeHistory(ctx, input)) as OperationHandler<never, unknown>,
    'list/add-hidden-batch': (async (ctx, input) => {
      const { first, count } = input as { first: number; count: number };
      // One bounded SQL statement makes a >2,000-row workerd test affordable.
      ctx.sql.exec(
        `WITH RECURSIVE n(x) AS (
           SELECT ? UNION ALL SELECT x + 1 FROM n WHERE x + 1 < ?
         ) INSERT INTO list_orders (id, number, status, kind, hold)
           SELECT printf('h%06d', x), printf('%06d', x), 'open', 'k2074', NULL FROM n`,
        [first, first + count],
      );
    }) as OperationHandler<never, unknown>,
    'list/page-visible': (async (ctx, input) => {
      const query = input as { limit?: number; cursor?: string; sort?: string; filters?: Record<string, unknown> };
      return pageVisible(
        (params) => ctx.page<Record<string, unknown>>('listorder', { ...query, ...params }),
        query,
        (row) => String(row['id']).startsWith('v'),
        { continuation: ctx.pageContinuation('listorder:visible', query) },
      );
    }) as OperationHandler<never, unknown>,
    'list/continuation-cap': (async (ctx) => {
      const codec = ctx.pageContinuation('listorder:cap-probe', { filters: { kind: 'cap-probe' } });
      let first: string | null = null;
      let last: string | null = null;
      for (let i = 0; i < 257; i++) {
        last = await codec.seal(`hidden ${i}`, true);
        if (i === 0) first = last;
      }
      let oldestRejected = false;
      try { await codec.open(first!); } catch { oldestRejected = true; }
      return { oldestRejected, lastPosition: await codec.open(last!) };
    }) as OperationHandler<never, unknown>,
    // The read under test, passed straight through: the suite asserts on the
    // entries, the cursor and the total, which is where a naive keyset is wrong.
    'list/page': (async (ctx, input) => {
      const i = input as {
        limit: number;
        sort?: string;
        order?: 'asc' | 'desc';
        cursor?: string;
        filters?: Record<string, unknown>;
        total?: boolean;
        position?: boolean;
      };
      return ctx.page<Record<string, unknown>>('listorder', i);
    }) as OperationHandler<never, unknown>,
    // The declared-`desc` read: the parsed input goes straight through.
    'list/newest': (async (ctx, input) =>
      ctx.page<Record<string, unknown>>('listorder', input as { limit?: number })) as OperationHandler<
      never,
      unknown
    >,
    // Takes the entity type from the caller, so the suite can ask for one no
    // module declared and see `NotListable` rather than a guess.
    'list/page-of': (async (ctx, input) => {
      const i = input as { entityType: string; limit: number };
      return ctx.page<Record<string, unknown>>(i.entityType, { limit: i.limit });
    }) as OperationHandler<never, unknown>,
    // Write then page back INSIDE one operation — a page is a plain read of the
    // content table, so it must see the row the same transaction just wrote.
    'list/add-then-page': (async (ctx, input) => {
      const i = input as { id: string; number: string; status: string; kind: string };
      ctx.sql.exec('INSERT INTO list_orders (id, number, status, kind) VALUES (?, ?, ?, ?)', [
        i.id,
        i.number,
        i.status,
        i.kind,
      ]);
      return ctx.page<Record<string, unknown>>('listorder', { limit: 50 });
    }) as OperationHandler<never, unknown>,
  }, { inputs: operationInputsOf(listDeclaredOps) }),
};

export const searchModManifest = moduleManifest.parse({
  id: '@test/search',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'search:use', description: 'search the things' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'search',
  searchables: [
    { entityType: 'searchcustomer', fields: ['name', 'number'], table: 'search_customers', idColumn: 'id' },
    // The same rows, matched inside the word — so the suite can hold the two
    // tokenizers to their documented difference rather than assuming it.
    { entityType: 'searchnote', fields: ['body'], table: 'search_notes', idColumn: 'id', tokenizer: 'substring' },
  ],
});

export const searchMod: ModuleRegistration = {
  manifest: searchModManifest,
  migrations: [
    {
      version: '0001-init',
      sql: `CREATE TABLE search_customers (id TEXT PRIMARY KEY, number TEXT NOT NULL, name TEXT NOT NULL);
            CREATE TABLE search_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL);`,
    },
  ],
  ...testOperations({
    'search/add': (async (ctx, input) => {
      const i = input as { id: string; number: string; name: string };
      ctx.sql.exec('INSERT INTO search_customers (id, number, name) VALUES (?, ?, ?)', [
        i.id,
        i.number,
        i.name,
      ]);
      return { id: i.id };
    }) as OperationHandler<never, unknown>,
    'search/rename': (async (ctx, input) => {
      const i = input as { id: string; name: string };
      ctx.sql.exec('UPDATE search_customers SET name = ? WHERE id = ?', [i.name, i.id]);
      return { id: i.id };
    }) as OperationHandler<never, unknown>,
    'search/remove': (async (ctx, input) => {
      ctx.sql.exec('DELETE FROM search_customers WHERE id = ?', [(input as { id: string }).id]);
      return { removed: true };
    }) as OperationHandler<never, unknown>,
    'search/add-note': (async (ctx, input) => {
      const i = input as { id: string; body: string };
      ctx.sql.exec('INSERT INTO search_notes (id, body) VALUES (?, ?)', [i.id, i.body]);
      return { id: i.id };
    }) as OperationHandler<never, unknown>,
    // The read under test. Returns hits verbatim — the suite asserts on ids and
    // on the ORDER, which is the half a naive implementation gets wrong.
    'search/find': (async (ctx, input) => {
      const i = input as { entityType: string; term: string; limit?: number; where?: SearchWhere };
      return ctx.search(i.entityType, i.term, {
        ...(i.limit === undefined ? {} : { limit: i.limit }),
        ...(i.where === undefined ? {} : { where: i.where }),
      });
    }) as OperationHandler<never, unknown>,
    // Write and read back INSIDE one operation: the read-after-write guarantee
    // that picking triggers over event-sourced indexing exists to buy.
    'search/add-then-find': (async (ctx, input) => {
      const i = input as { id: string; number: string; name: string; term: string };
      ctx.sql.exec('INSERT INTO search_customers (id, number, name) VALUES (?, ?, ?)', [
        i.id,
        i.number,
        i.name,
      ]);
      return ctx.search('searchcustomer', i.term);
    }) as OperationHandler<never, unknown>,
  }),
};

// -- #893: the declared input the HOST parses ---------------------------------

export const parseModManifest = moduleManifest.parse({
  id: '@test/parse',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'parse:use', description: 'the parse fixture permission' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'parse',
});

const PARSE_USE = permissionKey.parse('parse:use');

/**
 * Every handler here ECHOES what it was handed, and asserts nothing itself.
 *
 * That is deliberate: the contract under test is what the host does to an
 * invocation's input *before* module code runs, so the fixture's job is to make
 * that observable rather than to judge it. A handler that validated would prove
 * only that it agrees with itself — the same note `entityCheckConformanceSuite`
 * makes about minting grants through the vertical's own sharing operation.
 */
const echo: OperationHandler<unknown, unknown> = async (ctx, input) => {
  assertAllowed(await ctx.check(PARSE_USE));
  return { received: input ?? null };
};

/**
 * The declaration the fixture's schemas are derived from.
 *
 * A literal rather than a `defineOperations` call: `operationInputsOf` reads
 * `input`, `inputOptional` and `paged` and nothing else, and contracts' own
 * tests are where the declaration DSL is exercised. What this suite is for is
 * the HOST end — that the schema reaches the door and is applied there.
 */
const parseDeclaration = {
  // A required field, an optional one, and a default — the default is the case a
  // handler cannot fake: it must arrive SET without the caller sending it.
  'parse/echo': {
    input: z.object({
      name: z.string().min(1),
      tag: z.string().optional(),
      size: z.number().int().default(7),
    }),
  },
  // Declared `paged`: the platform's page trio must survive a strict parse, or a
  // paged read is handed an unpaged request (#811).
  'parse/paged': {
    input: z.object({ q: z.string().optional() }),
    paged: {},
  },
  // Declares nothing. The handler takes `undefined`, and the host must not
  // invent a `{}` for it.
  'parse/bare': {},
};

export const parseMod: ModuleRegistration = {
  manifest: parseModManifest,
  ...testOperations({
    'parse/echo': echo as OperationHandler<never, unknown>,
    'parse/paged': echo as OperationHandler<never, unknown>,
    'parse/bare': echo as OperationHandler<never, unknown>,
  }, { inputs: operationInputsOf(parseDeclaration) }),
};

// -- #129: the precondition the HOST compares ---------------------------------

export const concurrencyModManifest = moduleManifest.parse({
  id: '@test/concurrency',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'conc:use', description: 'the concurrency fixture permission' },
    { key: 'conc:never', description: 'granted to nobody — the ordering probe' },
  ],
  events: { emits: [{ type: 'conc.changed', schemaVersion: 1 }], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'conc',
});

const CONC_USE = permissionKey.parse('conc:use');

/**
 * A guarded write: it announces what it did, so the version it is guarded on
 * moves. This is the shape `assertConcurrencyMovesVersion` requires, and the one
 * the suite drives both halves of — the refusal and the fresh tag.
 */
const concUpdate: OperationHandler<{ thingId: string; label?: string }, unknown> = async (ctx, input) => {
  assertAllowed(await ctx.check(CONC_USE));
  ctx.sql.exec('CREATE TABLE IF NOT EXISTS conc_things (id TEXT PRIMARY KEY, label TEXT)');
  ctx.sql.exec(
    'INSERT INTO conc_things (id, label) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET label = excluded.label',
    [input.thingId, input.label ?? null],
  );
  ctx.emit({
    type: 'conc.changed',
    schemaVersion: 1,
    entity: { entityType: 'conc-thing', entityId: input.thingId },
    piiClass: 'none',
    payload: { label: input.label ?? null },
  });
  return { id: input.thingId, label: input.label ?? null };
};

/**
 * A guarded READ. No `emits`, and that is legal here: on a read the declaration
 * means "answer with the current tag", which is how a caller comes to hold one at
 * all. Nothing is serialised and nothing can be refused.
 */
const concRead: OperationHandler<{ thingId: string }, unknown> = async (ctx, input) => {
  assertAllowed(await ctx.check(CONC_USE));
  return { id: input.thingId };
};

/**
 * Guarded, and announces NOTHING — the inversion `assertConcurrencyMovesVersion`
 * refuses at declaration time.
 *
 * Declared here anyway, because the compile-time check and the host are separate
 * guarantees and this suite tests the host. What it pins is that the host does
 * not invent a version for a write that emitted none: the tag does not move, two
 * callers holding the same one both pass, and the lost update happens. That is
 * the behaviour the model-layer refusal exists to make undeclarable, and pinning
 * it is what stops someone "fixing" it here — where the fix would be to fabricate
 * a version the spine never recorded.
 */
const concSilent: OperationHandler<{ thingId: string; label?: string }, unknown> = async (ctx, input) => {
  assertAllowed(await ctx.check(CONC_USE));
  ctx.sql.exec('CREATE TABLE IF NOT EXISTS conc_things (id TEXT PRIMARY KEY, label TEXT)');
  ctx.sql.exec(
    'INSERT INTO conc_things (id, label) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET label = excluded.label',
    [input.thingId, input.label ?? null],
  );
  return { id: input.thingId };
};

/**
 * Guarded, and refuses EVERY caller. The precondition must never answer ahead of
 * it — see the suite case, and the ordering note in both adapters.
 */
const concForbidden: OperationHandler<{ thingId: string }, unknown> = async (ctx, input) => {
  assertAllowed(await ctx.check(permissionKey.parse('conc:never')));
  return { id: input.thingId };
};

/** Declares no `concurrency` at all — an `If-Match` here must be refused, not ignored. */
const concUnguarded: OperationHandler<{ thingId: string }, unknown> = async (ctx, input) => {
  assertAllowed(await ctx.check(CONC_USE));
  return { id: input.thingId };
};

const concurrencyDeclaration = {
  'conc/update': {
    input: z.object({ thingId: z.string(), label: z.string().optional() }),
    concurrency: { over: 'conc-thing', idFrom: 'thingId' },
  },
  'conc/read': {
    input: z.object({ thingId: z.string() }),
    concurrency: { over: 'conc-thing', idFrom: 'thingId' },
  },
  'conc/silent': {
    input: z.object({ thingId: z.string(), label: z.string().optional() }),
    concurrency: { over: 'conc-thing', idFrom: 'thingId' },
  },
  // Guarded over a field the caller may omit — the case `concurrencyRef` refuses
  // rather than skips, since a precondition with no row reads as one that passed.
  'conc/keyless': {
    input: z.object({ thingId: z.string().optional() }),
    concurrency: { over: 'conc-thing', idFrom: 'thingId' },
  },
  'conc/forbidden': {
    input: z.object({ thingId: z.string() }),
    concurrency: { over: 'conc-thing', idFrom: 'thingId' },
  },
  'conc/unguarded': { input: z.object({ thingId: z.string() }) },
};

export const concurrencyMod: ModuleRegistration = {
  manifest: concurrencyModManifest,
  ...testOperations({
    'conc/update': concUpdate as OperationHandler<never, unknown>,
    'conc/read': concRead as OperationHandler<never, unknown>,
    'conc/silent': concSilent as OperationHandler<never, unknown>,
    'conc/keyless': concRead as OperationHandler<never, unknown>,
    'conc/forbidden': concForbidden as OperationHandler<never, unknown>,
    'conc/unguarded': concUnguarded as OperationHandler<never, unknown>,
  }, {
    inputs: operationInputsOf(concurrencyDeclaration),
    concurrency: operationConcurrencyOf(concurrencyDeclaration),
  }),
};

// -- #116: request idempotency ------------------------------------------------

export const idempotencyModManifest = moduleManifest.parse({
  id: '@test/idempotency',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'idem:use', description: 'the idempotency fixture permission' }],
  events: { emits: [{ type: 'idem.created', schemaVersion: 1 }], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'idem',
});

const IDEM_USE = permissionKey.parse('idem:use');

/**
 * The fixture that makes a duplicate VISIBLE.
 *
 * Every call appends a row, so "was this replayed?" is not answered by trusting
 * a flag the host set — it is answered by counting what the handler did. A suite
 * that asserted only on the returned value would pass just as happily against a
 * host that re-ran the operation and happened to produce the same answer, which
 * is precisely the bug (a second work order looks a lot like the first).
 */
const idemCreate: OperationHandler<{ thingId: string; label?: string }, unknown> = async (
  ctx,
  input,
) => {
  assertAllowed(await ctx.check(IDEM_USE));
  ctx.sql.exec('CREATE TABLE IF NOT EXISTS idem_runs (run TEXT PRIMARY KEY, thing TEXT)');
  const run = ulid();
  ctx.sql.exec('INSERT INTO idem_runs (run, thing) VALUES (?, ?)', [run, input.thingId]);
  ctx.emit({
    type: 'idem.created',
    schemaVersion: 1,
    entity: { entityType: 'idem-thing', entityId: input.thingId },
    piiClass: 'none',
    payload: { label: input.label ?? null },
  });
  return { id: input.thingId, run, label: input.label ?? null };
};

/** Counts what actually ran — the suite's ground truth. */
const idemRuns: OperationHandler<Record<string, never>, unknown> = async (ctx) => {
  assertAllowed(await ctx.check(IDEM_USE));
  ctx.sql.exec('CREATE TABLE IF NOT EXISTS idem_runs (run TEXT PRIMARY KEY, thing TEXT)');
  const rows = ctx.sql.query('SELECT run FROM idem_runs') as { run: string }[];
  return { count: rows.length };
};

/**
 * Fails after writing, every time.
 *
 * The write matters: it proves the recording rolls back with the work rather
 * than merely never being reached. A retry must execute, because nothing
 * happened the first time.
 */
const idemFails: OperationHandler<{ thingId: string }, unknown> = async (ctx, input) => {
  assertAllowed(await ctx.check(IDEM_USE));
  ctx.sql.exec('CREATE TABLE IF NOT EXISTS idem_runs (run TEXT PRIMARY KEY, thing TEXT)');
  ctx.sql.exec('INSERT INTO idem_runs (run, thing) VALUES (?, ?)', [ulid(), input.thingId]);
  throw new Error('idem/fails always fails');
};

/** Returns more than `IDEMPOTENCY_RESULT_LIMIT` — the recording that cannot be kept. */
const idemBig: OperationHandler<{ thingId: string }, unknown> = async (ctx, input) => {
  assertAllowed(await ctx.check(IDEM_USE));
  ctx.sql.exec('CREATE TABLE IF NOT EXISTS idem_runs (run TEXT PRIMARY KEY, thing TEXT)');
  ctx.sql.exec('INSERT INTO idem_runs (run, thing) VALUES (?, ?)', [ulid(), input.thingId]);
  return { id: input.thingId, blob: 'x'.repeat(IDEMPOTENCY_RESULT_LIMIT + 1) };
};

/**
 * Declares `idempotency: false` — its response is a credential in the story this
 * fixture tells, and must not be recorded. A key here is REFUSED.
 */
const idemSecret: OperationHandler<{ thingId: string }, unknown> = async (ctx, input) => {
  assertAllowed(await ctx.check(IDEM_USE));
  ctx.sql.exec('CREATE TABLE IF NOT EXISTS idem_runs (run TEXT PRIMARY KEY, thing TEXT)');
  ctx.sql.exec('INSERT INTO idem_runs (run, thing) VALUES (?, ?)', [ulid(), input.thingId]);
  return { id: input.thingId, secret: 'never-recorded' };
};

const idempotencyDeclaration = {
  'idem/create': {
    input: z.object({ thingId: z.string(), label: z.string().optional() }),
  },
  // Guarded AND idempotent — the two seams on one operation, which is the case
  // that proves a replay hands back the original's tag rather than no tag.
  'idem/create-guarded': {
    input: z.object({ thingId: z.string(), label: z.string().optional() }),
    concurrency: { over: 'idem-thing', idFrom: 'thingId' },
  },
  'idem/runs': { input: z.object({}) },
  'idem/fails': { input: z.object({ thingId: z.string() }) },
  'idem/big': { input: z.object({ thingId: z.string() }) },
  'idem/secret': { input: z.object({ thingId: z.string() }), idempotency: false as const },
};

export const idempotencyMod: ModuleRegistration = {
  manifest: idempotencyModManifest,
  ...testOperations({
    'idem/create': idemCreate as OperationHandler<never, unknown>,
    'idem/create-guarded': idemCreate as OperationHandler<never, unknown>,
    'idem/runs': idemRuns as OperationHandler<never, unknown>,
    'idem/fails': idemFails as OperationHandler<never, unknown>,
    'idem/big': idemBig as OperationHandler<never, unknown>,
    'idem/secret': idemSecret as OperationHandler<never, unknown>,
  }, {
    inputs: operationInputsOf(idempotencyDeclaration),
    concurrency: operationConcurrencyOf(idempotencyDeclaration),
    idempotencyOptOuts: operationIdempotencyOptOutsOf(idempotencyDeclaration),
  }),
};

// -- capabilities (#1672) ------------------------------------------------------

/**
 * The fixture for the capability suite: a folder tree (`doc` → `folder`, `folder` →
 * `folder`), three keys, and operations shaped the way a document vertical's would be —
 * a read and a write that check ONE entity, so what a capability can reach is decided by
 * the checker's walk and nothing else.
 *
 * The minting operations are deliberately UNGUARDED, like `perm/share`: the guardrails
 * under test live inside `ctx.capabilities`, and an operation-level check in front of
 * them would only prove the check.
 */
export const capModManifest = moduleManifest.parse({
  id: '@cap/mod',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'cap:read', description: 'read a folder or a document' },
    { key: 'cap:write', description: 'comment on a document' },
    { key: 'cap:admin', description: 'arrange the folder tree' },
  ],
  events: {
    emits: [
      { type: 'cap.commented', schemaVersion: 1 },
      { type: 'cap.mint-requested', schemaVersion: 1 },
      // #1686: implied by the attachment targets below, declared for permMod's reason.
      { type: 'attachment.added', schemaVersion: 1 },
      { type: 'attachment.removed', schemaVersion: 1 },
    ],
    consumes: [{ type: 'cap.mint-requested', schemaVersion: 1 }],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  // #1686: files in the folder tree, for `capabilityAttachmentContractSuite`. A document's
  // file is read with the key that reads the document and written with the one that
  // comments on it — so a capability CAN carry the write key, and the surface's refusal of
  // a write is seen to be structural rather than the key's.
  attachmentTargets: [
    { entityType: 'doc', readPermission: 'cap:read', writePermission: 'cap:write' },
    { entityType: 'folder', readPermission: 'cap:read', writePermission: 'cap:admin' },
  ],
  entityRelations: [
    { entityType: 'doc', parentType: 'folder' },
    { entityType: 'folder', parentType: 'folder' },
  ],
  entitlementKey: 'cap',
});

const CAP_READ = permissionKey.parse('cap:read');
const CAP_WRITE = permissionKey.parse('cap:write');

type CapShareInput = Parameters<OperationContext['capabilities']['mint']>[0];

/** Every channel through which a module could persist its own minted secret by accident. */
export const CAP_LEAK_CHANNELS = ['emit', 'key', 'entity', 'kind', 'intent', 'sql', 'bytes'] as const;
type CapLeakChannel = (typeof CAP_LEAK_CHANNELS)[number];

export const capMod: ModuleRegistration = {
  manifest: capModManifest,
  migrations: [
    { version: '0001-init', sql: 'CREATE TABLE cap_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)' },
  ],
  ...testOperations({
    'cap/link': linkOp as OperationHandler<never, unknown>,
    'cap/share': ((ctx, input) => ctx.capabilities.mint(input as CapShareInput)) as OperationHandler<
      never,
      unknown
    >,
    // The link a vertical would hand back — the secret spliced into a URL fragment, so the
    // idempotency redaction has to find it INSIDE a string, not only as a whole value.
    'cap/share-link': (async (ctx, input) => {
      const minted = await ctx.capabilities.mint(input as CapShareInput);
      return { id: minted.id, link: `https://docs.example/#share=${minted.secret}` };
    }) as OperationHandler<never, unknown>,
    // A module that mints and then writes something through ONE persisting channel. With
    // `leak: true` what it writes is the secret — each channel an accident could take, and
    // each must be refused, the refusal rolling the mint back with it. With `leak: false` it
    // writes a harmless value through the very same channel: the clean twin, which must go
    // through, so a guard that refused the channel outright would fail it.
    'cap/share-and-leak': (async (ctx, input) => {
      const i = input as CapShareInput & { via: CapLeakChannel; leak?: boolean };
      const { via, leak = true, ...spec } = i;
      const minted = await ctx.capabilities.mint(spec);
      const value = leak ? minted.secret : `harmless-${minted.id}`;
      const note = (payload: unknown, entity: EntityRef = spec.entity) =>
        ctx.emit({ type: 'cap.commented', schemaVersion: 1, entity, piiClass: 'none', payload });
      switch (via) {
        case 'emit': // a payload value, spliced into a string
          note({ note: `share it: ${value}` });
          break;
        case 'key': // an object KEY — JSON persists property names too
          note({ links: { [value]: true } });
          break;
        case 'entity': // the event's entity id — persisted in its own outbox column
          note({ note: 'filed under the link' }, { entityType: 'doc', entityId: value });
          break;
        case 'kind': // a platform intent's kind — persisted as surely as its payload
          ctx.requestPlatform({ kind: value, payload: {} });
          break;
        case 'intent': // a platform intent's payload
          ctx.requestPlatform({ kind: 'cap-note', payload: { body: value } });
          break;
        case 'sql': // a text SQL parameter
          ctx.sql.exec('INSERT INTO cap_notes (id, body) VALUES (?, ?)', [ulid(), value]);
          break;
        case 'bytes': // a BYTE SQL parameter — stored as a BLOB, still the plaintext
          ctx.sql.exec('INSERT INTO cap_notes (id, body) VALUES (?, ?)', [
            ulid(),
            new TextEncoder().encode(value),
          ]);
          break;
      }
      return { id: minted.id };
    }) as OperationHandler<never, unknown>,
    'cap/unshare': (async (ctx, input) => {
      await ctx.capabilities.revoke((input as { id: string }).id as never);
      return { revoked: true };
    }) as OperationHandler<never, unknown>,
    'cap/list': ((ctx, input) =>
      ctx.capabilities.list(input as Parameters<OperationContext['capabilities']['list']>[0])) as OperationHandler<
      never,
      unknown
    >,
    // A read of ONE entity — the proof comes back so a test can see what authorized it.
    'cap/read': (async (ctx, input) => {
      const entity = (input as { entity: EntityRef }).entity;
      const decision = await ctx.check(CAP_READ, entity);
      assertAllowed(decision);
      return { read: entity, proof: decision.proof };
    }) as OperationHandler<never, unknown>,
    // Collision fixtures: these are ordinary module operation names, independently of
    // the attachment reader verbs that share their spelling.
    'attachments.list': (async (ctx, input) => {
      const entity = (input as { entity: EntityRef }).entity;
      assertAllowed(await ctx.check(CAP_READ, entity));
      return { read: entity };
    }) as OperationHandler<never, unknown>,
    'attachments.read': (async (ctx, input) => {
      const entity = (input as { entity: EntityRef }).entity;
      assertAllowed(await ctx.check(CAP_READ, entity));
      return { read: entity };
    }) as OperationHandler<never, unknown>,
    'cap/granted-entities': ((ctx) => ctx.grantedEntities(CAP_READ, 'doc')) as OperationHandler<never, unknown>,
    // A node-level read: a capability holds no node-level authority, so this refuses it.
    'cap/read-all': (async (ctx) => {
      assertAllowed(await ctx.check(CAP_READ));
      return { all: true };
    }) as OperationHandler<never, unknown>,
    // A write of ONE entity, which emits — K-34 authorization and the actor land on it.
    'cap/comment': (async (ctx, input) => {
      const i = input as { doc: EntityRef; body: string };
      assertAllowed(await ctx.check(CAP_WRITE, i.doc));
      ctx.emit({
        type: 'cap.commented',
        schemaVersion: 1,
        entity: i.doc,
        piiClass: 'none',
        payload: { body: i.body },
      });
      return { commented: true };
    }) as OperationHandler<never, unknown>,
    'cap/whoami': whoAmIOp as OperationHandler<never, unknown>,
    // Asks the CONSUMER below to mint. A consumer runs under an override actor whose
    // checks allow unconditionally, so "the minter holds every key" would be vacuous
    // there — the mint must be refused outright, whatever the check would have said.
    'cap/request-mint': (async (ctx, input) => {
      ctx.emit({
        type: 'cap.mint-requested',
        schemaVersion: 1,
        entity: (input as { entity: EntityRef }).entity,
        piiClass: 'none',
        payload: { entity: (input as { entity: EntityRef }).entity },
      });
      return { requested: true };
    }) as OperationHandler<never, unknown>,
    'cap/notes': ((ctx) =>
      ctx.sql.query('SELECT id, body FROM cap_notes ORDER BY id')) as OperationHandler<never, unknown>,
    'cap/outbox': ((ctx) =>
      ctx.sql.query(
        'SELECT id, type, occurred_at, actor, authorization, operation, entity_type, entity_id, payload FROM _substrat_outbox ORDER BY id',
      )) as OperationHandler<never, unknown>,
    'cap/denials': readDenialsOp as OperationHandler<never, unknown>,
    // The session table's size — what the bounded prune is measured by.
    'cap/session-count': ((ctx) =>
      ctx.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM _substrat_capability_sessions')[0]?.n ??
      0) as OperationHandler<never, unknown>,
    // Every table in this scope, every row, as text — what "the secret appears in no stored
    // row" is checked against. Read through module-facing `ctx.sql` on purpose: this is
    // what a vertical (or a dump of the scope) can see.
    'cap/dump': ((ctx) => {
      const tables = ctx.sql.query<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' " +
          "AND substr(name, 1, 4) <> '_cf_' AND substr(name, 1, 7) <> 'sqlite_'",
      );
      const out: Record<string, string> = {};
      for (const { name } of tables) {
        out[name] = JSON.stringify(ctx.sql.query(`SELECT * FROM "${name}"`));
      }
      return out;
    }) as OperationHandler<never, unknown>,
  }),
  consumers: {
    // Records what the mint answered rather than letting the delivery fail, so the test
    // reads an outcome instead of inferring one from a dead letter.
    'cap.mint-requested': (async (ctx, event) => {
      const entity = (event.payload as { entity: EntityRef }).entity;
      let outcome: string;
      try {
        const minted = await ctx.capabilities.mint({ entity, permissions: [CAP_READ] });
        outcome = `minted ${minted.id}`;
      } catch (err) {
        outcome = `refused ${(err as { code?: string }).code ?? (err as Error).message}`;
      }
      ctx.sql.exec('INSERT INTO cap_notes (id, body) VALUES (?, ?)', [event.id, outcome]);
    }) as ConsumerHandler,
  },
};

// -- peers (#1706) -----------------------------------------------------------

/**
 * The TARGET of a peer call: a vertical that declares two other verticals of the same tenant as
 * peers — one that may call four of its operations holding `peer:read` + `peer:write`, and one
 * RECEIVE-ONLY peer (`operations: []`) that holds `peer:read` and may call nothing. `peer:admin`
 * is declared and granted to no peer, so an allowlisted operation that checks it is a K-35
 * denial against `{ vertical, scope }`, not a door refusal. `peer/off-list` is registered and on
 * no allowlist. Inert for every other suite: nothing else reads `peer_notes` or names a `peer/*`
 * operation — though every scope provisioned with it registered holds the peers' seats.
 */
export const PEER_CALLER = 'acme/board-room';
export const PEER_LISTENER = 'acme/listener';
/** #2252: a peer declared by its BARE slug, which a caller pushed pinned to its tenant
 *  (`<tenantSlug>/board-room`) meets at the door only with the platform's slug for that tenant. */
export const PEER_BARE = 'board-room';
/** App contracts step 5: the contract `peerMod` offers to an install bound for it. */
export const PEER_OFFERED_CONTRACT = '@acme/peer.board@1';

export const peerModManifest = moduleManifest.parse({
  id: '@test/peer',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'peer:read', description: 'read the notes' },
    { key: 'peer:write', description: 'write a note' },
    { key: 'peer:admin', description: 'a key no peer is declared to hold' },
  ],
  events: { emits: [{ type: 'peer.noted', schemaVersion: 1 }], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'peer',
  peers: [
    {
      vertical: PEER_CALLER,
      operations: ['peer/note', 'peer/list', 'peer/admin', 'peer/share'],
      permissions: ['peer:read', 'peer:write'],
    },
    { vertical: PEER_LISTENER, operations: [], permissions: ['peer:read'] },
    { vertical: PEER_BARE, operations: ['peer/list'], permissions: ['peer:read'] },
  ],
  // App contracts step 5: what an install bound here for the contract may call, holding `peer:read`.
  // No caller holds a bound marker until a binding is delivered, so every peer suite is unchanged.
  // D-89 (row 14 step 3-3): `reached` is a person's data, withheld from a use that takes none.
  offers: [{
    contract: PEER_OFFERED_CONTRACT,
    operations: ['peer/list', 'peer/off-list'],
    permissions: ['peer:read'],
    personal: [{ operation: 'peer/off-list', fields: ['reached'] }],
  }],
});

const PEER_READ = permissionKey.parse('peer:read');
const PEER_WRITE = permissionKey.parse('peer:write');
const PEER_ADMIN = permissionKey.parse('peer:admin');

export const peerMod: ModuleRegistration = {
  manifest: peerModManifest,
  migrations: [
    { version: '0001-init', sql: 'CREATE TABLE peer_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)' },
  ],
  ...testOperations({
    'peer/note': (async (ctx, input) => {
      assertAllowed(await ctx.check(PEER_WRITE));
      const { id, body } = input as { id: string; body: string };
      ctx.sql.exec('INSERT INTO peer_notes (id, body) VALUES (?, ?)', [id, body]);
      ctx.emit({
        type: 'peer.noted',
        schemaVersion: 1,
        entity: { entityType: 'peer-note', entityId: id },
        piiClass: 'none',
        payload: { id, body },
      });
      return { id };
    }) as OperationHandler<never, unknown>,
    'peer/list': (async (ctx) => {
      assertAllowed(await ctx.check(PEER_READ));
      return ctx.sql.query<{ id: string; body: string }>('SELECT id, body FROM peer_notes ORDER BY id');
    }) as OperationHandler<never, unknown>,
    // Allowlisted for the caller, and checking a key the caller was never declared to hold.
    'peer/admin': (async (ctx) => {
      assertAllowed(await ctx.check(PEER_ADMIN));
      return { admin: true };
    }) as OperationHandler<never, unknown>,
    // A capability on a note — the one module verb that needs a PERSON to be the minter.
    'peer/share': (async (ctx, input) => {
      const { id } = input as { id: string };
      return ctx.capabilities.mint({ entity: { entityType: 'peer-note', entityId: id }, permissions: [PEER_READ] });
    }) as OperationHandler<never, unknown>,
    // Registered, checking a key the caller holds — and on no peer's allowlist.
    'peer/off-list': (async (ctx) => {
      assertAllowed(await ctx.check(PEER_READ));
      return { reached: true };
    }) as OperationHandler<never, unknown>,
    // Spine reads for the suite's assertions (module code may READ `_substrat_*`).
    'peer/outbox': ((ctx) =>
      ctx.sql.query(
        "SELECT actor, authorization, operation, entity_id FROM _substrat_outbox WHERE type = 'peer.noted' ORDER BY id",
      )) as OperationHandler<never, unknown>,
    'peer/denials': readDenialsOp as OperationHandler<never, unknown>,
    'peer/tuples': ((ctx) =>
      ctx.sql.query(
        "SELECT subject, relation, object, revoked_at FROM _substrat_tuples WHERE substr(subject, 1, 9) = 'vertical:' ORDER BY subject, relation",
      )) as OperationHandler<never, unknown>,
  }),
};

/**
 * #2263: `peerMod` as a later version would ship it — `PEER_CALLER` narrowed to `peer:read`, or
 * dropped altogether — so a suite can run the narrower code over storage the wider one seated.
 */
const peerModWith = (peers: NonNullable<typeof peerModManifest.peers>): ModuleRegistration => ({
  ...peerMod,
  manifest: { ...peerModManifest, peers },
});
export const peerModNarrowed: ModuleRegistration = peerModWith(
  peerModManifest.peers!.map((p) => (p.vertical === PEER_CALLER ? { ...p, permissions: [PEER_READ] } : p)),
);
export const peerModWithoutCaller: ModuleRegistration = peerModWith(
  peerModManifest.peers!.filter((p) => p.vertical !== PEER_CALLER),
);

// -- #1746: what an invocation emitted ----------------------------------------

export const emittedModManifest = moduleManifest.parse({
  id: '@test/emitted',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'emitted:use', description: 'the emitted-report fixture permission' }],
  events: {
    emits: [
      { type: 'emitted.touched', schemaVersion: 1 },
      { type: 'emitted.echoed', schemaVersion: 1 },
    ],
    consumes: [{ type: 'emitted.touched', schemaVersion: 1 }],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'emitted',
});

/**
 * One `emitted.touched` per id, in order — the rows `onEmitted` should name — and one `ctx.log`
 * line per id, the lines `onLogLines` should count (#2762).
 */
const touchAll = (ctx: OperationContext, ids: readonly string[]): void => {
  for (const id of ids) {
    ctx.log.info('touching {id}', { id });
    ctx.emit({
      type: 'emitted.touched',
      schemaVersion: 1,
      entity: { entityType: 'emitted-thing', entityId: id },
      piiClass: 'none',
      payload: {},
    });
  }
};

/** #2762: a two-step lifecycle the `emitted/move` fixture moves its records through. */
const emittedLifecycle: LifecycleDef = {
  field: 'state',
  initial: 'new',
  states: { new: { on: { 'emitted/move': 'open' } }, open: { terminal: true } },
};
const thing = (id: string) => ({ entityType: 'emitted-thing', entityId: id });

/**
 * The module the #1746 suite drives. Its consumer answers every `emitted.touched` with an
 * `emitted.echoed` in the same invocation, which is what lets the suite show the report
 * names the operation's own events and none of its consumers'.
 */
export const emittedMod: ModuleRegistration = {
  manifest: emittedModManifest,
  ...testOperations({
    'emitted/touch': ((ctx, input: { ids: string[] }) => {
      touchAll(ctx, input.ids);
      return { touched: input.ids.length };
    }) as OperationHandler<never, unknown>,
    'emitted/read': (() => ({ ok: true })) as OperationHandler<never, unknown>,
    'emitted/fail': ((ctx, input: { ids: string[] }) => {
      touchAll(ctx, input.ids);
      throw new Error('emitted/fail: refused after emitting');
    }) as OperationHandler<never, unknown>,
    // A sub-transaction that rolled back takes its emit with it; the outer one commits.
    'emitted/partial': (async (ctx, input: { kept: string; dropped: string }) => {
      touchAll(ctx, [input.kept]);
      try {
        await ctx.atomic(() => {
          touchAll(ctx, [input.dropped]);
          throw new Error('rolled back');
        });
      } catch {
        // The point of the fixture: the dropped emit is gone, the kept one stays.
      }
      return { ok: true };
    }) as OperationHandler<never, unknown>,
    // #2762: a record created (noted by hand, as a create has no edge), one moved through
    // `assertTransition` with the context, and one moved inside a sub-transaction that rolls back.
    'emitted/move': (async (ctx, input: { created: string; moved: string; dropped: string }) => {
      ctx.noteTransition({ ...thing(input.created), from: null, to: 'new' });
      assertTransition(emittedLifecycle, 'thing', 'new', 'emitted/move', thing(input.moved), ctx);
      await ctx
        .atomic(() => {
          assertTransition(emittedLifecycle, 'thing', 'new', 'emitted/move', thing(input.dropped), ctx);
          throw new Error('rolled back');
        })
        .catch(() => undefined);
      return { ok: true };
    }) as OperationHandler<never, unknown>,
  }),
  consumers: {
    'emitted.touched': ((ctx, event) => {
      ctx.log.info('echoing {id}', { id: event.entity.entityId });
      ctx.emit({
        type: 'emitted.echoed',
        schemaVersion: 1,
        entity: event.entity,
        piiClass: 'none',
        payload: {},
      });
    }) as ConsumerHandler,
  },
};

// -- #1746/#1747: ctx.log ------------------------------------------------------

export const loggedModManifest = moduleManifest.parse({
  id: '@test/logged',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'logged:use', description: 'the ctx.log fixture permission' }],
  events: {
    emits: [{ type: 'logged.acted', schemaVersion: 1 }],
    consumes: [{ type: 'logged.acted', schemaVersion: 1 }],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'logged',
});

export const addressModManifest = moduleManifest.parse({
  id: '@test/address',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'address:use', description: 'the ctx.verifiedEmail fixture permission' }],
  events: {
    emits: [{ type: 'address.acted', schemaVersion: 1 }],
    consumes: [{ type: 'address.acted', schemaVersion: 1 }],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'address',
});

/**
 * The module the `ctx.verifiedEmail` suite drives (K-61). `address/who` answers what the
 * operation sees, and `address/act` emits so the suite can read what its consumer saw.
 */
export const addressMod: ModuleRegistration = {
  manifest: addressModManifest,
  migrations: [
    { version: '0001-init', sql: 'CREATE TABLE address_seen (seen TEXT)' },
  ],
  ...testOperations({
    'address/who': ((ctx) => ({ verifiedEmail: ctx.verifiedEmail })) as OperationHandler<never, unknown>,
    'address/act': ((ctx) => {
      ctx.emit({
        type: 'address.acted',
        schemaVersion: 1,
        entity: { entityType: 'address-thing', entityId: 'one' },
        piiClass: 'none',
        payload: {},
      });
    }) as OperationHandler<never, unknown>,
    'address/consumer-saw': ((ctx) =>
      ctx.sql.query<{ seen: string | null }>('SELECT seen FROM address_seen').map((r) => r.seen)) as OperationHandler<never, unknown>,
    // K-63: the platform's profile copy of a person, as module code reads it (`personProfileContractSuite`).
    'address/profile': ((ctx, input: { principal: PrincipalId }) => ctx.personProfile(input.principal)) as OperationHandler<never, unknown>,
  }),
  consumers: {
    'address.acted': ((ctx) => {
      ctx.sql.exec('INSERT INTO address_seen (seen) VALUES (?)', [ctx.verifiedEmail]);
    }) as ConsumerHandler,
  },
};

/**
 * The module the `ctx.log` suite drives. `logged/act` logs, emits, and its consumer logs
 * again in the same invocation; `logged/fail` logs and then throws, so the suite can show
 * the line survives the rollback. Both report `ctx.requestId`, the operation in its result and
 * the consumer as a log field (#2192).
 */
export const loggedMod: ModuleRegistration = {
  manifest: loggedModManifest,
  ...testOperations({
    'logged/act': ((ctx, input: { ticketId: string }) => {
      // `tenantId` and `operation` in the fields are the caller's own values: they stay
      // fields and never replace what the host stamps.
      ctx.log.info('reply to {ticketId} sent', { ticketId: input.ticketId, tenantId: 'forged', operation: 'forged' });
      ctx.emit({
        type: 'logged.acted',
        schemaVersion: 1,
        entity: { entityType: 'logged-thing', entityId: input.ticketId },
        piiClass: 'none',
        payload: {},
      });
      // #2192: what module code reads as its request's id — the suite holds it to the stamp.
      return { ok: true, requestId: ctx.requestId };
    }) as OperationHandler<never, unknown>,
    'logged/fail': ((ctx, input: { ticketId: string }) => {
      ctx.log.error('could not reach {ticketId}', { ticketId: input.ticketId });
      throw new Error('logged/fail: refused after logging');
    }) as OperationHandler<never, unknown>,
  }),
  consumers: {
    'logged.acted': ((ctx, event) => {
      ctx.log.warn('saw {type}', { type: event.type, requestId: ctx.requestId });
    }) as ConsumerHandler,
  },
};

// -- #1901: async work's invocation lines -------------------------------------

export const asyncLogModManifest = moduleManifest.parse({
  id: '@test/asynclog',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'asynclog:tick', description: 'run the async-log fixture schedules' }],
  events: {
    emits: [{ type: 'asynclog.acted', schemaVersion: 1 }],
    consumes: [{ type: 'asynclog.acted', schemaVersion: 1 }],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'asynclog',
  schedules: [
    { operation: 'asynclog/tick', cadence: { everyMinutes: 60 }, permissions: ['asynclog:tick'] },
    { operation: 'asynclog/tick-fails', cadence: { everyMinutes: 60 }, permissions: ['asynclog:tick'] },
  ],
});

/** The text a refusing handler throws with — which no invocation line may carry (#1901). */
export const ASYNC_LOG_SECRET_TEXT = 'payload-quoted-in-an-error';
/** An entity id that is personal data — which no invocation line may carry either (#1901). */
export const ASYNC_LOG_SECRET_ENTITY = 'alice@example.com';

/**
 * The module the async-log suite drives (#1901). `asynclog/act` emits one event per tag; the
 * consumer logs and, for a tag the call marked `fail`, refuses with a coded error whose text
 * quotes the event, so the suite can show the line keeps the code and drops the text. The two
 * schedules log, and the second then refuses.
 */
export const asyncLogMod: ModuleRegistration = {
  manifest: asyncLogModManifest,
  ...testOperations({
    'asynclog/act': ((ctx, input: { tags: string[]; fail?: boolean }) => {
      for (const tag of input.tags) {
        ctx.emit({
          type: 'asynclog.acted',
          schemaVersion: 1,
          entity: { entityType: 'asynclog-thing', entityId: tag },
          piiClass: 'none',
          payload: { tag, fail: input.fail === true },
        });
      }
      return { ok: true };
    }) as OperationHandler<never, unknown>,
    'asynclog/tick': (async (ctx) => {
      assertAllowed(await ctx.check('asynclog:tick' as PermissionKey));
      ctx.log.info('ticked');
      // About an entity whose id is an email address: the run's line may count the event,
      // and must not name the entity.
      ctx.emit({
        type: 'asynclog.acted',
        schemaVersion: 1,
        entity: { entityType: 'asynclog-thing', entityId: ASYNC_LOG_SECRET_ENTITY },
        piiClass: 'none',
        payload: { tag: 'tick', fail: false },
      });
    }) as OperationHandler<never, unknown>,
    'asynclog/tick-fails': (async (ctx) => {
      assertAllowed(await ctx.check('asynclog:tick' as PermissionKey));
      ctx.log.info('ticking, about to refuse');
      throw substratError('conflict', `tick refused: ${ASYNC_LOG_SECRET_TEXT}`);
    }) as OperationHandler<never, unknown>,
  }),
  consumers: {
    'asynclog.acted': ((ctx, event) => {
      const { tag, fail } = event.payload as { tag: string; fail: boolean };
      // #2192: the consumer's `ctx.requestId`, held by the suite to the delivery's own id.
      ctx.log.info('consumed {tag}', { tag, requestId: ctx.requestId });
      if (fail) throw substratError('precondition_failed', `refused ${tag}: ${ASYNC_LOG_SECRET_TEXT}`);
    }) as ConsumerHandler,
  },
};

/** A module that waits for its mail's outcome. Inert for every other suite: only `restoredIntentsContractSuite` invokes it. */
export const mailWaitMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/mail-wait', version: '1.0.0', kernelContract: '^0.0.1', permissions: [],
    events: { emits: [], consumes: [{ type: EMAIL_SENT, schemaVersion: 1 }] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' }, attachmentTargets: [], entitlementKey: 'mail-wait',
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE mail_wait (request TEXT PRIMARY KEY, sent INTEGER NOT NULL DEFAULT 0)' }],
  ...testOperations({
    'mail-wait/send': ((ctx, mail: SendEmailRequest) => {
      const request = ctx.requestPlatform({ kind: SEND_EMAIL_KIND, payload: mail });
      ctx.sql.exec('INSERT INTO mail_wait (request) VALUES (?)', [request]);
      return request;
    }) as OperationHandler<never, unknown>,
    'mail-wait/sent': ((ctx) => ctx.sql.query('SELECT request, sent FROM mail_wait')) as OperationHandler<never, unknown>,
  }),
  consumers: {
    [EMAIL_SENT]: ((ctx, event) => {
      ctx.sql.exec('UPDATE mail_wait SET sent = sent + 1 WHERE request = ?', [(event.payload as { request: string }).request]);
    }) as ConsumerHandler,
  },
};

export const contractTestModules: ModuleRegistration[] = [
  ...contractTestInitialModules,
  mailWaitMod,
  lateMod,
  billedMod,
  permMod,
  // K-42 (#868): the consumer that proves the two-actor stamp survives the outbox
  // read. It consumes `perm.acted` and writes one row per delivery; nothing else
  // in the kit reads `imp_echo`, so it is inert for every other suite.
  impersonationEchoMod,
  // #1184: the invite events the membership executor consumes. Inert for every other suite —
  // only `membershipExecutorContractSuite` grants its entitlement or mounts the executor.
  membershipFixtureMod,
  // Upload links: the fixture's attachment targets. Inert for every other suite — only
  // `uploadLinkContractSuite` grants its entitlement or invokes a `upl/*` operation.
  uploadLinkMod,
  // #2996: the store-proof fixture. Inert for every other suite — only the store suites invoke an
  // `sp/*` operation, and its keys are held by no role another suite defines.
  storeProofMod,
  // #4315: the source-read fixture. Inert for every other suite — only `sourceReadContractSuite`
  // grants its entitlement or invokes an `sr/*` operation, and its key is held by no other role.
  sourceReadMod,
  // #4315: the source-upload fixture. Inert for every other suite — only `sourceUploadContractSuite`
  // grants its entitlement or invokes an `su/*` operation, and its key is held by no other role.
  sourceUploadMod,
  // #3434: a target with a `removePermission`, for `systemAttachmentRemoveContractSuite`. Inert
  // for every other suite — only that suite grants its entitlement.
  retentionMod,
  // #3434 review: a remove key that is purge-only, which a system remove must not be admitted by.
  // Inert for the same reason.
  retentionPurgeMod,
  scheduleMod,
  // #1525: the failed-schedule fixture. A Durable Object bakes its operations in at
  // define time (this array), so registering it on a coordinator mid-test is not
  // enough for the CLOUDFLARE adapter to know the operation exists — it has to be
  // here too, or `stub.invoke('sched-denied/tick', …)` throws `not_found` before
  // `ctx.check` ever runs, which still counts as a failed schedule but records no
  // denial. Inert for every other suite — nothing else invokes `sched-denied/tick`.
  deniedScheduleMod,
  // #2431: schedules that enqueue platform requests, here for the same reason. Inert for every
  // other suite — its schedules run only on a host that registers it.
  schedRequestMod,
  // #2440: a purge horizon whose purge enqueues a platform request. Inert for the same reason.
  purgeRequestMod,
  // #2506: two purge horizons in one module. Inert for the same reason.
  purgeTwoMod,
  // #1654: the composed engine and the vertical composing it. Inert for every other suite —
  // only `scheduleEntitlementContractSuite` registers them on a host, so no other scope is
  // seated their system grant or reads their table.
  composedEngineMod,
  composerMod,
  // #1577: the operation a resumable run's steps write through. Inert for every
  // other suite — nothing else reads `job_items`.
  jobsMod,
  // D-85: the module that declares jobs and starts them with `ctx.jobs.start`. Inert for every other
  // suite — nothing else invokes a `js/*` operation or starts its jobs.
  jobStartMod,
  // D-94: the module offering a contract the platform calls. Inert for every other suite — nothing
  // else invokes a `pc/*` operation or grants its entitlement.
  platformContractMod,
  // Track C process v0: two process jobs and the document they hold. Inert for every other suite —
  // nothing else invokes a `proc/*` operation, starts its jobs or grants its entitlement.
  processMod,
  // D-85 (#3752): a job placed in a container, for `containerPassContractSuite`. Inert for every other
  // suite — nothing else invokes a `cp/*` operation, starts its job or grants its entitlement.
  containerPassMod,
  // Subject access, source (d): writes stored requests about a person. Inert for every other suite —
  // nothing else invokes a `sreq/*` operation or grants its entitlement.
  sreqMod,
  atomicMod,
  searchMod,
  listMod,
  // #119: the archive/trash suite's module. Inert for every other suite — nothing else reads
  // its tables or invokes a `state/*` operation.
  stateMod,
  trashMod,
  trashFloorMod,
  // #1773: the derived-handler suite's module. Inert for every other suite — nothing else reads
  // its tables or invokes a `derived/*` operation.
  derivedMod,
  // #2166: the updated-stamps suite's module. Inert for every other suite — nothing else reads
  // its tables or invokes a `stamps/*` operation.
  stampsMod,
  // #2430: the reserved-role suite's module. Its `rsv:run` is reserved to a system principal on
  // every scope in the kit, which refuses nothing elsewhere: no other suite defines a role with it.
  reservedRoleMod,
  // #2068: the subject-erasure suite's modules. Every scope in the kit carries them, so every
  // `shredSubject` in every suite runs their declared erasure and their hook — which reaches
  // only `er_*` tables nothing else writes, and misbehaves only for a subject the erasure suite
  // arms in `er_bombs`. That is deliberate: every other suite's erasure then also proves the
  // module half is harmless where it holds nothing.
  erasureMod,
  erasureOtherMod,
  // #1686: the binding-invite suite's record type. Every scope carries it, so every erasure in
  // every suite also runs its capture and release — over no recorded binding unless the binding
  // suite reconciled one onto that scope, and a hook that touches only `bind_*` tables.
  bindMod,
  // #2068 r5: a module whose migrations comment their DDL and then drop the last column. Every
  // scope in the kit migrates it, so a regression fails loudly everywhere.
  commentedDdlMod,
  // #2820: a module's own index and triggers across a restore. Inert for every other suite — only
  // `moduleObjectsContractSuite` grants its entitlement.
  moduleObjectsMod,
  // `schemaCarryContractSuite` grants its entitlement.
  schemaCarryMod,
  // A table with generated columns across a restore. Inert for every other suite — only
  // `generatedColumnsContractSuite` grants its entitlement or reads `gen_items`.
  generatedColumnsMod,
  // Each kind of value SQLite stores, across a copy. Inert for every other suite: only
  // `dumpValuesContractSuite` grants its entitlement or reads `val_items`.
  dumpValuesMod,
  // #2553: a module with more migrations than the applied-migrations read once capped at. Every
  // scope in the kit carries it, so the #1236 case reads back over 100 rows on every adapter.
  manyMigrationsMod,
  // #115: the data-loss fence suite's modules. Every scope in the kit migrates them, and on every
  // scope but the fence suite's their table is empty when its drop arrives, so the drop is free —
  // which also proves the fence lets an empty table go, everywhere.
  fenceUndeclaredMod,
  fenceDeclaredMod,
  fenceWideMod,
  fenceReusedRightMod,
  fenceReusedWrongMod,
  // #2090: the authored-rebuild suite's module. Inert for every other suite — its rebuilds run
  // before the derived state migrations on a fresh scope, and nothing else reads `rb_*`. AFTER the
  // erasure modules: a dump wipe drops tables and not views, so a wiped scope still holds `er_view`
  // until `erasureMod` re-creates `er_loose`, and SQLite refuses any `ALTER TABLE … RENAME` while
  // a view names a missing table.
  rebuildMod,
  parseMod,
  concurrencyMod,
  idempotencyMod,
  // #1672: the capability suite's folder tree. Inert for every other suite — nothing else
  // reads `cap_notes` or invokes a `cap/*` operation.
  capMod,
  // #1706: the peer suite's target. Inert for every other suite beyond the peers' seats.
  peerMod,
  // #1746: the emitted-report suite's module. Its consumer reacts only to its own
  // `emitted.touched`, so it is inert for every other suite.
  emittedMod,
  // #1746/#1747: the ctx.log suite's module. Its consumer reacts only to its own
  // `logged.acted`, so it is inert for every other suite.
  loggedMod,
  addressMod,
  // #1901: the async-log suite's module. Its consumer reacts only to its own
  // `asynclog.acted`, and its schedules run only on a host that registers it.
  asyncLogMod,
  // #2387: the check-tally suite's modules. Inert for every other suite — nothing else reads
  // `tally_rows` or invokes a `tally/*` operation.
  checkTallyMod,
  // K-85 (#4855): a second key on part of a scope.
  fenceMod,
  readTogetherMod,
  undeclaredTallyMod,
  // #3161: the delegated-call ceiling suite's module. Inert for every other suite — nothing else
  // reads `ceiling_rows` or invokes a `ceiling/*` operation.
  delegationCeilingMod,
];

// -- live reads (#938) -------------------------------------------------------

/**
 * A module for the live-read fan-out, with two entity types that differ in exactly
 * one respect: `note` is declared watchable and `ledger` is not.
 *
 * Deliberately NOT in `contractTestModules`. Every scope in the kit shares one module
 * set, and a module declaring `liveTargets` there would give every other suite's scope
 * a fan-out to run on every invoke — changing what those suites exercise in order to
 * test this one. Adapters that can host live reads mount it on a scope host of its own.
 *
 * The undeclared `ledger` is the fixture for the fail-closed half of the rule, and it
 * is the half worth having a fixture for: "an entity type nobody declared reaches
 * nobody" is a sentence that is trivially true of an implementation that also announces
 * nothing at all, so the suite proves it against a `note` that DOES arrive.
 */
export const liveModManifest = moduleManifest.parse({
  id: '@test/live',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'live:read', description: 'read a note — and therefore watch it change' },
    { key: 'live:write', description: 'touch a note' },
  ],
  events: {
    emits: [
      { type: 'live.note-touched', schemaVersion: 1 },
      { type: 'live.ledger-touched', schemaVersion: 1 },
      // Declared for the reason permMod declares them: an attachment target implies
      // these, and the module's emitted-event set should say so rather than have the
      // kernel emit a type the manifest never mentions.
      { type: 'attachment.added', schemaVersion: 1 },
      { type: 'attachment.removed', schemaVersion: 1 },
    ],
    consumes: [],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  // `note` is attachable as well as watchable, and that overlap is the fixture for a
  // second committing path: `attachmentAdd`/`attachmentRemove` emit about the entity
  // too, so a watcher of `note` must hear those exactly as it hears an operation's
  // own event. Without this the attachment path would have had no live-read test at
  // all, which is how it came to be the one door the fan-out was not wired into.
  attachmentTargets: [
    { entityType: 'note', readPermission: 'live:read', writePermission: 'live:write' },
  ],
  // The declaration under test. `note` is watchable, gated by the key that reads it;
  // `ledger` is absent, and its absence is the assertion.
  liveTargets: [{ entityType: 'note', readPermission: 'live:read' }],
  // #1853: a note can sit in a folder — sometimes in two — and move between them, which
  // is what a feed narrowed `within` a folder walks.
  // #938: a folder sits in a cabinet, so a `checkedWithin(folder)` subscriber's grant on
  // the cabinet reaches its root, and moving the folder takes the root out of that reach.
  entityRelations: [
    { entityType: 'note', parentType: 'folder' },
    { entityType: 'folder', parentType: 'cabinet' },
  ],
  entitlementKey: 'live',
});

/** Touch a note — one write, one event about ONE entity, which is what a subscriber hears. */
const liveTouchOp: OperationHandler<{ noteId: string }, { noteId: string }> = async (ctx, input) => {
  assertAllowed(await ctx.check(permissionKey.parse('live:write')));
  ctx.emit({
    type: 'live.note-touched',
    schemaVersion: 1,
    entity: { entityType: 'note', entityId: input.noteId },
    piiClass: 'none',
    payload: {},
  });
  return { noteId: input.noteId };
};

/** The same write against the entity type nobody declared watchable. */
const liveTouchLedgerOp: OperationHandler<{ ledgerId: string }, { ledgerId: string }> = async (
  ctx,
  input,
) => {
  assertAllowed(await ctx.check(permissionKey.parse('live:write')));
  ctx.emit({
    type: 'live.ledger-touched',
    schemaVersion: 1,
    entity: { entityType: 'ledger', entityId: input.ledgerId },
    piiClass: 'none',
    payload: {},
  });
  return { ledgerId: input.ledgerId };
};

/**
 * Withdraw a read grant on one note, the way an app un-shares a record.
 *
 * Deliberately UNGUARDED by an operation-level check, exactly as `perm/share` is and
 * for the same reason: the guardrail under test lives inside the verb — `ctx.revoke`
 * re-checks the caller's own decision on that entity — so wrapping it in a second
 * check here would only prove the wrapper.
 *
 * It exists so the suite can take authority away MID-SOCKET. There is no `HostAdmin`
 * verb that withdraws an entity-narrowed grant, and that is the right shape: narrowing
 * and un-narrowing are things an app does on a person's behalf, not things a platform
 * actor reaches in.
 */
const liveUnshareOp: OperationHandler<
  { principal: string; noteId: string; entityType?: 'note' | 'cabinet' },
  void
> = async (ctx, input) => {
  await ctx.revoke(principalId.parse(input.principal), permissionKey.parse('live:read'), {
    entityType: input.entityType ?? 'note',
    entityId: input.noteId,
  });
};

/** File a note under a folder (#1853) — a second call files it under a second one too. */
const liveFileOp: OperationHandler<{ noteId: string; folderId: string }, void> = async (ctx, input) => {
  assertAllowed(await ctx.check(permissionKey.parse('live:write')));
  ctx.link({ entityType: 'note', entityId: input.noteId }, { entityType: 'folder', entityId: input.folderId });
};

/** Move a note from one folder to another, the way ticket0's merge moves a message (#1853, #1864). */
const liveMoveOp: OperationHandler<{ noteId: string; from: string; to: string }, void> = async (ctx, input) => {
  assertAllowed(await ctx.check(permissionKey.parse('live:write')));
  ctx.relink(
    { entityType: 'note', entityId: input.noteId },
    { entityType: 'folder', entityId: input.from },
    { entityType: 'folder', entityId: input.to },
  );
};

/** Touch several notes in one operation (#938): one pass, several rows. */
const liveTouchEachOp: OperationHandler<{ noteIds: string[] }, void> = async (ctx, input) => {
  assertAllowed(await ctx.check(permissionKey.parse('live:write')));
  for (const noteId of input.noteIds) {
    ctx.emit({
      type: 'live.note-touched',
      schemaVersion: 1,
      entity: { entityType: 'note', entityId: noteId },
      piiClass: 'none',
      payload: {},
    });
  }
};

/** Put a folder in a cabinet (#938). */
const liveShelveOp: OperationHandler<{ folderId: string; cabinetId: string }, void> = async (ctx, input) => {
  assertAllowed(await ctx.check(permissionKey.parse('live:write')));
  ctx.link({ entityType: 'folder', entityId: input.folderId }, { entityType: 'cabinet', entityId: input.cabinetId });
};

/** Move a folder to another cabinet (#938): a `checkedWithin(folder)` root moving out of a grant's reach. */
const liveReshelveOp: OperationHandler<{ folderId: string; from: string; to: string }, void> = async (ctx, input) => {
  assertAllowed(await ctx.check(permissionKey.parse('live:write')));
  ctx.relink(
    { entityType: 'folder', entityId: input.folderId },
    { entityType: 'cabinet', entityId: input.from },
    { entityType: 'cabinet', entityId: input.to },
  );
};

/** Mark a folder as needing `live:write` as well (K-85, #4855): a reader holding `live:read` alone is fenced. */
const liveMarkOp: OperationHandler<{ folderId: string }, void> = async (ctx, input) => {
  await ctx.requireKey({ entityType: 'folder', entityId: input.folderId }, permissionKey.parse('live:write'));
};

export const liveMod: ModuleRegistration = {
  manifest: liveModManifest,
  migrations: [],
  ...testOperations({
    'live/touch': liveTouchOp as OperationHandler<never, unknown>,
    'live/touch-ledger': liveTouchLedgerOp as OperationHandler<never, unknown>,
    'live/unshare': liveUnshareOp as OperationHandler<never, unknown>,
    'live/file': liveFileOp as OperationHandler<never, unknown>,
    'live/move': liveMoveOp as OperationHandler<never, unknown>,
    'live/touch-each': liveTouchEachOp as OperationHandler<never, unknown>,
    'live/shelve': liveShelveOp as OperationHandler<never, unknown>,
    'live/reshelve': liveReshelveOp as OperationHandler<never, unknown>,
    'live/mark': liveMarkOp as OperationHandler<never, unknown>,
  }),
};

export const brokenModManifest = moduleManifest.parse({
  id: '@test/broken',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'broken:use', description: 'broken module permission' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'broken',
});

/**
 * A module whose migration cannot apply (§5.3 "failure is per-scope and fails
 * closed"). Deliberately NOT in `contractTestModules` — every scope shares a
 * module set, so a broken migration there would fail every scope in every suite.
 * Adapters host it on a SEPARATE scope-host/DO to exercise the failure path.
 *
 * The second migration is the one that throws, so a partial apply is observable:
 * `0001-ok` lands and is journaled, `0002-broken` rolls back. That is what makes
 * the projected `schemaVersion` on the failure path meaningful rather than 0.
 */
export const brokenMod: ModuleRegistration = {
  manifest: brokenModManifest,
  migrations: [
    { version: '0001-ok', sql: 'CREATE TABLE broken_ok (id TEXT PRIMARY KEY)' },
    { version: '0002-broken', sql: 'CREATE TABLE broken_t (' },
  ],
  ...testOperations({
    'broken/act': (() => 'ran') as OperationHandler<never, unknown>,
  }),
};

/**
 * #1898: a module whose migration declares a foreign key to a spine table, and its twin whose
 * foreign key names its own table. The first must be refused wherever a migration is applied
 * (the migration runs on the kernel's own handle, not `ctx.sql`); the second must apply. Like
 * `brokenMod`, neither is in `contractTestModules`, so an adapter hosts each on a scope host of
 * its own. Each migration's first statement is harmless, so a refusal that let part of it run
 * would leave `lists` behind.
 */
const foreignKeyModManifest = (id: string) =>
  moduleManifest.parse({
    id,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'notes:use', description: 'use notes' }],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'notes',
  });

export const spineParentMod: ModuleRegistration = {
  manifest: foreignKeyModManifest('@test/spine-parent'),
  migrations: [
    {
      version: '0001-init',
      // Quoted, in another case, behind a comment: the grammar SQLite reads, not a regex's.
      sql: 'CREATE TABLE lists (id TEXT PRIMARY KEY);\nCREATE TABLE notes (t TEXT REFERENCES/**/"_Substrat_Tuples"(subject));',
    },
  ],
  ...testOperations({}),
};

/**
 * #2066: migrations that reach for the migration journal — one drops its digest fence, one writes
 * the journal itself. Each would make the digest check say whatever it wrote, so both must be
 * refused before any of their SQL runs, on every adapter. Hosted apart, like `brokenMod`, and each
 * migration's first statement is harmless so a refusal that let part of it run leaves `jt` behind.
 */
export const journalFenceDropMod: ModuleRegistration = {
  manifest: foreignKeyModManifest('@test/journal-fence-drop'),
  migrations: [
    { version: '0001-init', sql: 'CREATE TABLE jt (id TEXT PRIMARY KEY);\nDROP TRIGGER "_Substrat_Migrations_Digest_Required";' },
  ],
  ...testOperations({}),
};

export const journalWriteMod: ModuleRegistration = {
  manifest: foreignKeyModManifest('@test/journal-write'),
  migrations: [
    { version: '0001-init', sql: "CREATE TABLE jt (id TEXT PRIMARY KEY);\nDELETE FROM main._substrat_migrations WHERE module_id = 'x';" },
  ],
  ...testOperations({}),
};

/**
 * #2066 r3: authored migrations that reach for the rest of the spine — one shadows
 * `_substrat_tuples` with a same-named TEMP table (every unqualified kernel read would then see
 * the empty one), one drops the outbox. Refused before any of their SQL runs, like the two above.
 */
export const spineShadowMod: ModuleRegistration = {
  manifest: foreignKeyModManifest('@test/spine-shadow'),
  migrations: [
    { version: '0001-init', sql: 'CREATE TABLE jt (id TEXT PRIMARY KEY);\nCREATE TEMP TABLE "_Substrat_Tuples" (subject TEXT);' },
  ],
  ...testOperations({}),
};

export const spineDropMod: ModuleRegistration = {
  manifest: foreignKeyModManifest('@test/spine-drop'),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE jt (id TEXT PRIMARY KEY);\nDROP TABLE main._substrat_outbox;' }],
  ...testOperations({}),
};

export const ownParentMod: ModuleRegistration = {
  manifest: foreignKeyModManifest('@test/own-parent'),
  migrations: [
    { version: '0001-init', sql: 'CREATE TABLE lists (id TEXT PRIMARY KEY);\nCREATE TABLE notes (t TEXT REFERENCES lists(id));' },
  ],
  ...testOperations({}),
};
