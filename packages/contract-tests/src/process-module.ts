/**
 * The fixture behind `processContractSuite` (Track C process v0): a module with one entity and two
 * PROCESS jobs, started from an operation with `ctx.jobs.start(…, { holdFor })`.
 *
 * - `proc-rename` — holds the document it will rename for a minute; the suite's handler renames it
 *   in one step through `pass.scope()`, which is the starter's door.
 * - `proc-brief` — the same, with a hold of one millisecond, so a test can see a hold lapse without
 *   waiting on anything but its own declaration.
 * - `proc-signed` — drafts the rename as the starter, waits for the `sign` approval (`pdoc:sign`), and
 *   publishes it as the approver. Its job holds `pdoc:write`, so the draft is undone as the app.
 * - `proc-lapsing` — `proc-signed` with a one-second hold, so a test can let it lapse after the draft.
 * - `proc-twice` — `proc-lapsing` with a second undoable step after the draft, so a test can see an
 *   undoing stop part-way when the hold lapses.
 * - `proc-once` — drafts, then takes a step that is not safe to repeat; the suite decides whether
 *   that step's outcome is known.
 *
 * `proc/start` starts any of them, holding the document `proc/rename-doc` addresses. `proc/rename-doc`
 * is the write a hold refuses, and answers the title it replaced, which is what a draft's
 * compensation restores (`proc/restore-doc`, which refuses `unavailable` while `proc/jam` is on, for
 * every title or only the one it names);
 * `proc/read-doc` the read it never does. `proc/answer` and `proc/resolve` are a person answering a
 * process. Inert for every other suite.
 */
import { z } from 'zod';
import {
  defineEntities,
  defineOperations,
  manifestEntities,
  manifestOperations,
  moduleManifest,
  operationInputsOf,
  substratError,
  type EntityRef,
} from '@substrat-run/contracts';
import { assertAllowed, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const PROCESS_MODULE_ID = '@test/process';
export const PROCESS_WRITE_KEY = 'pdoc:write';
export const PROCESS_START_KEY = 'pdoc:approve';
export const PROCESS_SIGN_KEY = 'pdoc:sign';

const entities = defineEntities({
  pdoc: { table: 'process_docs', fields: z.object({ id: z.string(), title: z.string() }) },
});
const PERMISSIONS = [PROCESS_WRITE_KEY, PROCESS_START_KEY, PROCESS_SIGN_KEY] as const;
const doc = { key: PROCESS_WRITE_KEY, entity: 'pdoc', idFrom: 'docId' } as const;
const docOut = z.object({ docId: z.string() });
const emits = (type: string) => ({ entity: 'pdoc', entityIdFrom: 'docId', type, schemaVersion: 1, piiClass: 'none' }) as const;

const operations = defineOperations(entities, PERMISSIONS)({
  'proc/add-doc': {
    summary: 'Add a document',
    permission: PROCESS_WRITE_KEY,
    input: z.object({ docId: z.string(), title: z.string() }),
    output: docOut,
    emits: emits('pdoc.added'),
  },
  'proc/rename-doc': {
    summary: 'Rename a document — the write a hold refuses',
    permission: doc,
    input: z.object({ docId: z.string(), title: z.string() }),
    output: z.object({ docId: z.string(), previous: z.string().nullable() }),
    emits: emits('pdoc.renamed'),
  },
  'proc/restore-doc': {
    summary: "Put a document's title back — a draft's compensation, refused while jammed",
    permission: doc,
    input: z.object({ docId: z.string(), title: z.string() }),
    output: z.object({ docId: z.string(), previous: z.string().nullable() }),
    emits: emits('pdoc.renamed'),
  },
  'proc/jam': {
    summary: 'Make restoring a document fail (to one title, or any), or let it succeed again',
    permission: PROCESS_WRITE_KEY,
    input: z.object({ on: z.boolean(), title: z.string().optional() }),
    output: docOut,
    emits: emits('pdoc.jammed'),
  },
  'proc/read-doc': {
    summary: 'Read a document — never refused by a hold',
    permission: doc,
    input: z.object({ docId: z.string() }),
    output: z.object({ title: z.string().nullable() }),
  },
  'proc/renamed-by': {
    summary: "Who renamed a document, from the spine's own record",
    permission: PROCESS_WRITE_KEY,
    input: z.object({ docId: z.string() }),
    output: z.object({ actors: z.array(z.unknown()) }),
  },
  'proc/answer': {
    summary: "Approve or deny a process's sign-off",
    permission: PROCESS_SIGN_KEY,
    input: z.object({ job: z.string(), instance: z.string(), approved: z.boolean() }),
    output: z.object({ runId: z.string() }),
  },
  'proc/resolve': {
    summary: 'Say what becomes of a process step that needs action',
    permission: PROCESS_START_KEY,
    input: z.object({ job: z.string(), instance: z.string(), step: z.string(), outcome: z.enum(['retry', 'abandon']) }),
    output: z.object({ runId: z.string() }),
  },
  'proc/start': {
    summary: 'Start a process that renames a document, holding it',
    permission: PROCESS_START_KEY,
    input: z.object({ job: z.string(), instance: z.string(), docId: z.string(), title: z.string() }),
    output: z.object({ runId: z.string(), joined: z.boolean(), version: z.number() }),
  },
});

type Handler = OperationHandler<never, unknown>;
const P = (key: (typeof PERMISSIONS)[number]) => key as Parameters<Parameters<Handler>[0]['check']>[0];
const ref = (id: string): EntityRef => ({ entityType: 'pdoc', entityId: id });
const process = { holdMs: 60_000 };
const payload = z.object({ docId: z.string(), title: z.string() });

export const processMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: PROCESS_MODULE_ID,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    ...manifestOperations(operations, {
      permissions: {
        [PROCESS_WRITE_KEY]: 'write documents',
        [PROCESS_START_KEY]: 'start a rename process',
        [PROCESS_SIGN_KEY]: 'sign off a rename process',
      },
      consumes: [],
    }),
    ...manifestEntities(entities, {}),
    entitlementKey: 'process',
  }),
  jobs: {
    'proc-rename': { version: 1, start: { permission: P(PROCESS_START_KEY) }, payload, process },
    'proc-brief': { version: 1, start: { permission: P(PROCESS_START_KEY) }, payload, process: { holdMs: 1 } },
    'proc-signed': {
      version: 1,
      start: { permission: P(PROCESS_START_KEY) },
      payload,
      process: { ...process, approvals: { sign: { permission: P(PROCESS_SIGN_KEY) } } },
      permissions: [P(PROCESS_WRITE_KEY)],
    },
    'proc-lapsing': {
      version: 1,
      start: { permission: P(PROCESS_START_KEY) },
      payload,
      process: { holdMs: 1_000, approvals: { sign: { permission: P(PROCESS_SIGN_KEY) } } },
      permissions: [P(PROCESS_WRITE_KEY)],
    },
    'proc-twice': {
      version: 1,
      start: { permission: P(PROCESS_START_KEY) },
      payload,
      process: { holdMs: 1_000, approvals: { sign: { permission: P(PROCESS_SIGN_KEY) } } },
      permissions: [P(PROCESS_WRITE_KEY)],
    },
    'proc-once': { version: 1, start: { permission: P(PROCESS_START_KEY) }, payload, process, permissions: [P(PROCESS_WRITE_KEY)] },
  },
  migrations: [
    { version: '0001-docs', sql: 'CREATE TABLE process_docs (id TEXT PRIMARY KEY, title TEXT NOT NULL)' },
    { version: '0002-jams', sql: 'CREATE TABLE process_jams (jam TEXT PRIMARY KEY)' },
  ],
  ...testOperations(
    {
      'proc/add-doc': (async (ctx, i: { docId: string; title: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY)));
        ctx.sql.exec('INSERT INTO process_docs (id, title) VALUES (?, ?)', [i.docId, i.title]);
        ctx.emit({ type: 'pdoc.added', schemaVersion: 1, entity: ref(i.docId), piiClass: 'none', payload: { docId: i.docId } });
        return { docId: i.docId };
      }) as Handler,
      'proc/rename-doc': (async (ctx, i: { docId: string; title: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY), ref(i.docId)));
        const [row] = ctx.sql.query<{ title: string }>('SELECT title FROM process_docs WHERE id = ?', [i.docId]);
        ctx.sql.exec('UPDATE process_docs SET title = ? WHERE id = ?', [i.title, i.docId]);
        ctx.emit({ type: 'pdoc.renamed', schemaVersion: 1, entity: ref(i.docId), piiClass: 'none', payload: { docId: i.docId } });
        return { docId: i.docId, previous: row?.title ?? null };
      }) as Handler,
      'proc/restore-doc': (async (ctx, i: { docId: string; title: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY), ref(i.docId)));
        if (ctx.sql.query("SELECT 1 FROM process_jams WHERE jam IN ('restore', ?)", [i.title]).length > 0) {
          throw substratError('unavailable', 'restoring is jammed');
        }
        const [row] = ctx.sql.query<{ title: string }>('SELECT title FROM process_docs WHERE id = ?', [i.docId]);
        ctx.sql.exec('UPDATE process_docs SET title = ? WHERE id = ?', [i.title, i.docId]);
        ctx.emit({ type: 'pdoc.renamed', schemaVersion: 1, entity: ref(i.docId), piiClass: 'none', payload: { docId: i.docId } });
        return { docId: i.docId, previous: row?.title ?? null };
      }) as Handler,
      'proc/jam': (async (ctx, i: { on: boolean; title?: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY)));
        if (i.on) ctx.sql.exec('INSERT OR IGNORE INTO process_jams (jam) VALUES (?)', [i.title ?? 'restore']);
        else ctx.sql.exec('DELETE FROM process_jams', []);
        ctx.emit({ type: 'pdoc.jammed', schemaVersion: 1, entity: ref('jam'), piiClass: 'none', payload: { docId: 'jam' } });
        return { docId: 'jam' };
      }) as Handler,
      'proc/read-doc': (async (ctx, i: { docId: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY), ref(i.docId)));
        const [row] = ctx.sql.query<{ title: string }>('SELECT title FROM process_docs WHERE id = ?', [i.docId]);
        return { title: row?.title ?? null };
      }) as Handler,
      'proc/renamed-by': (async (ctx, i: { docId: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY)));
        const actors = ctx.sql
          .query<{ actor: string }>(
            `SELECT actor FROM _substrat_outbox WHERE type = 'pdoc.renamed' AND entity_id = ? ORDER BY id`,
            [i.docId],
          )
          .map((r) => JSON.parse(r.actor) as unknown);
        return { actors };
      }) as Handler,
      // The verbs' own checks are these operations' checks: the approval's key on the held document,
      // and the start key for the person who started the process.
      'proc/answer': (async (ctx, i: { job: string; instance: string; approved: boolean }) =>
        ctx.jobs.approve(i.job, { instance: i.instance, approval: 'sign', approved: i.approved })) as Handler,
      'proc/resolve': (async (ctx, i: { job: string; instance: string; step: string; outcome: 'retry' | 'abandon' }) =>
        ctx.jobs.resolve(i.job, { instance: i.instance, step: i.step, outcome: i.outcome })) as Handler,
      'proc/start': (async (ctx, i: { job: string; instance: string; docId: string; title: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_START_KEY)));
        return ctx.jobs.start(i.job, {
          instance: i.instance,
          payload: { docId: i.docId, title: i.title },
          holdFor: { operation: 'proc/rename-doc', input: { docId: i.docId } },
        });
      }) as Handler,
    },
    { inputs: operationInputsOf(operations) },
  ),
};
