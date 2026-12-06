/**
 * The fixture behind `processContractSuite` (Track C process v0): a module with two entities and three
 * PROCESS jobs, started from an operation with `ctx.jobs.start(…, { holdFor })`.
 *
 * - `proc-rename` — holds the document it will rename for a minute; the suite's handler renames it
 *   in one step through `pass.scope()`, which is the starter's door.
 * - `proc-brief` — the same, with a hold of one millisecond, so a test can see a hold lapse without
 *   waiting on anything but its own declaration.
 *
 * - `proc-pair` — the same, and it also holds the note its payload names (`holds`), and lets through
 *   what the document's lifecycle admits while it waits (`admits`: `proc/comment-doc`).
 *
 * `proc/start` starts any of them, holding the document `proc/rename-doc` addresses. `proc/rename-doc`
 * is the write a hold refuses; `proc/read-doc` the read it never does; `proc/touch-doc` a write that
 * announces nothing, which a hold sees all the same; `proc/edit-note` a write to the second entity.
 * Inert for every other suite.
 */
import { z } from 'zod';
import { defineEntities, defineOperations, manifestEntities, manifestOperations, moduleManifest, operationInputsOf, type EntityRef, type LifecycleDef } from '@substrat-run/contracts';
import { admittedIn, assertAllowed, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const PROCESS_MODULE_ID = '@test/process';
export const PROCESS_WRITE_KEY = 'pdoc:write';
export const PROCESS_START_KEY = 'pdoc:approve';

const entities = defineEntities({
  pdoc: { table: 'process_docs', fields: z.object({ id: z.string(), title: z.string(), state: z.enum(['open', 'waiting']) }) },
  pnote: { table: 'process_notes', fields: z.object({ id: z.string(), body: z.string() }) },
});

/**
 * While a process waits, the document stands in `waiting`, where a comment is legal — and, for the
 * suite's sake, an edit of a note, so `admits` names an operation that writes the OTHER held entity.
 * The hold on the note must refuse it: what the document's lifecycle admits never frees the note.
 */
export const pdocLifecycle: LifecycleDef = {
  field: 'state',
  initial: 'open',
  states: {
    open: { allow: ['proc/rename-doc', 'proc/touch-doc', 'proc/comment-doc'] },
    waiting: { allow: ['proc/comment-doc', 'proc/edit-note'] },
  },
};
const PERMISSIONS = [PROCESS_WRITE_KEY, PROCESS_START_KEY] as const;
const doc = { key: PROCESS_WRITE_KEY, entity: 'pdoc', idFrom: 'docId' } as const;
const docOut = z.object({ docId: z.string() });
const emits = (type: string) => ({ entity: 'pdoc', entityIdFrom: 'docId', type, schemaVersion: 1, piiClass: 'none' }) as const;
const note = { key: PROCESS_WRITE_KEY, entity: 'pnote', idFrom: 'noteId' } as const;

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
    output: docOut,
    emits: emits('pdoc.renamed'),
  },
  'proc/touch-doc': {
    summary: 'Retitle a document and announce nothing — the write a hold sees without an event',
    permission: doc,
    input: z.object({ docId: z.string(), title: z.string() }),
    output: docOut,
  },
  'proc/comment-doc': {
    summary: 'Comment on a document — what its lifecycle admits while a process waits',
    permission: doc,
    input: z.object({ docId: z.string() }),
    output: docOut,
    emits: emits('pdoc.commented'),
  },
  'proc/edit-note': {
    summary: 'Edit a note — the second entity a process may hold',
    permission: note,
    input: z.object({ noteId: z.string() }),
    output: z.object({ noteId: z.string() }),
    emits: { entity: 'pnote', entityIdFrom: 'noteId', type: 'pnote.edited', schemaVersion: 1, piiClass: 'none' },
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
  'proc/start': {
    summary: 'Start a process that renames a document, holding it',
    permission: PROCESS_START_KEY,
    input: z.object({ job: z.string(), instance: z.string(), docId: z.string(), title: z.string(), noteId: z.string().optional() }),
    output: z.object({ runId: z.string(), joined: z.boolean(), version: z.number() }),
  },
});

type Handler = OperationHandler<never, unknown>;
const P = (key: (typeof PERMISSIONS)[number]) => key as Parameters<Parameters<Handler>[0]['check']>[0];
const ref = (id: string): EntityRef => ({ entityType: 'pdoc', entityId: id });
const process = { holdMs: 60_000 };
const payload = z.object({ docId: z.string(), title: z.string() });
const pairPayload = payload.extend({ noteId: z.string() });
const pair = {
  holdMs: 60_000,
  holds: [{ entity: 'pnote', idFrom: 'noteId', permission: PROCESS_WRITE_KEY }],
  admits: admittedIn(pdocLifecycle, 'waiting'),
};

export const processMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: PROCESS_MODULE_ID,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    ...manifestOperations(operations, {
      permissions: { [PROCESS_WRITE_KEY]: 'write documents', [PROCESS_START_KEY]: 'start a rename process' },
      consumes: [],
    }),
    ...manifestEntities(entities, {}),
    entitlementKey: 'process',
  }),
  jobs: {
    'proc-rename': { version: 1, start: { permission: P(PROCESS_START_KEY) }, payload, process },
    'proc-brief': { version: 1, start: { permission: P(PROCESS_START_KEY) }, payload, process: { holdMs: 1 } },
    'proc-pair': { version: 1, start: { permission: P(PROCESS_START_KEY) }, payload: pairPayload, process: pair },
  },
  migrations: [
    { version: '0001-docs', sql: 'CREATE TABLE process_docs (id TEXT PRIMARY KEY, title TEXT NOT NULL)' },
    {
      version: '0002-notes',
      sql: `ALTER TABLE process_docs ADD COLUMN state TEXT NOT NULL DEFAULT 'open';
            CREATE TABLE process_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)`,
    },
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
        ctx.sql.exec('UPDATE process_docs SET title = ? WHERE id = ?', [i.title, i.docId]);
        ctx.emit({ type: 'pdoc.renamed', schemaVersion: 1, entity: ref(i.docId), piiClass: 'none', payload: { docId: i.docId } });
        return { docId: i.docId };
      }) as Handler,
      'proc/touch-doc': (async (ctx, i: { docId: string; title: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY), ref(i.docId)));
        ctx.sql.exec('UPDATE process_docs SET title = ? WHERE id = ?', [i.title, i.docId]);
        return { docId: i.docId };
      }) as Handler,
      'proc/comment-doc': (async (ctx, i: { docId: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY), ref(i.docId)));
        ctx.emit({ type: 'pdoc.commented', schemaVersion: 1, entity: ref(i.docId), piiClass: 'none', payload: { docId: i.docId } });
        return { docId: i.docId };
      }) as Handler,
      'proc/edit-note': (async (ctx, i: { noteId: string }) => {
        const entity: EntityRef = { entityType: 'pnote', entityId: i.noteId };
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY), entity));
        ctx.emit({ type: 'pnote.edited', schemaVersion: 1, entity, piiClass: 'none', payload: { noteId: i.noteId } });
        return { noteId: i.noteId };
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
      'proc/start': (async (ctx, i: { job: string; instance: string; docId: string; title: string; noteId?: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_START_KEY)));
        return ctx.jobs.start(i.job, {
          instance: i.instance,
          payload: { docId: i.docId, title: i.title, ...(i.noteId ? { noteId: i.noteId } : {}) },
          holdFor: { operation: 'proc/rename-doc', input: { docId: i.docId } },
        });
      }) as Handler,
    },
    { inputs: operationInputsOf(operations) },
  ),
};
