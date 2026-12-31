/**
 * The fixture behind `processContractSuite` (Track C process v0): a module with two entities and seven
 * PROCESS jobs, started from an operation with `ctx.jobs.start(…, { holdFor })`.
 *
 * - `proc-rename` — holds the document it will rename for a minute; the suite's handler renames it
 *   in one step through `pass.scope()`, which is the starter's door.
 * - `proc-brief` — the same, with a hold of one millisecond, so a test can see a hold lapse without
 *   waiting on anything but its own declaration.
 * - `proc-signed` — drafts the rename as the starter, waits for the `sign` approval (`pdoc:sign`), and
 *   publishes it as the approver. Its job holds `pdoc:write`, so the draft is undone as the app.
 * - `proc-lapsing` — `proc-signed` under its own name, so a test can let its hold lapse after the draft.
 *   The hold is the same minute: the suite moves the clock past it rather than waiting, so the part
 *   before it never races the hold on a slow machine.
 * - `proc-twice` — `proc-lapsing` with a second undoable step after the draft, so a test can see an
 *   undoing stop part-way when the hold lapses.
 * - `proc-once` — drafts, then takes a step that is not safe to repeat; the suite decides whether
 *   that step's outcome is known.
 * - `proc-pair` — holds the document and also the note its payload names (`holds`), and lets through
 *   what the document's lifecycle admits while it waits (`admits`).
 * - `proc-admits` — `proc-signed` that admits what the document's lifecycle admits while it waits, so
 *   a test can change the document under it before the approved step (process v1's resume check); the
 *   suite's handler also edits the note `n1` in an undoable step, an undo addressing another entity,
 *   and the note `n2` in one whose undo (`proc/undo-note`) addresses the note and retitles the document.
 * - `proc-raced` — admits what the document's lifecycle admits while it waits; the suite's step lets
 *   an admitted write commit between its re-check and its own invoke.
 * - `proc-unheld` and `proc-unheld-brief` — `proc-signed` and `proc-rename` for a process started
 *   holding nothing (`proc/start` with `holdless`), with a minute's and a millisecond's deadline.
 * - `proc-unheld-late` — `proc-rename` holding nothing, with a deadline of `PROCESS_LATE_MS`; the
 *   suite's step passes its re-check, then moves the clock past the deadline before it invokes.
 *
 * `proc/start` starts any of them, holding the document `proc/rename-doc` addresses. `proc/rename-doc`
 * is the write a hold refuses, and answers the title it replaced, which is what a draft's
 * compensation restores (`proc/restore-doc`, which refuses `unavailable` while `proc/jam` is on, for
 * every title or only the one it names);
 * `proc/read-doc` the read it never does; `proc/touch-doc` a write that announces nothing, which a
 * hold sees all the same; `proc/touch-undone` the same write inside a `ctx.atomic` that rolls back,
 * which a hold does not count; `proc/edit-note` a write to the second entity, and `proc/undo-note` an
 * undo of one that also retitles the document. `proc/answer` and
 * `proc/resolve` are a person answering a process. Inert for every other suite.
 */
import { z } from 'zod';
import {
  dataSubjectId,
  defineEntities,
  defineOperations,
  manifestEntities,
  manifestOperations,
  moduleManifest,
  operationInputsOf,
  substratError,
  type EntityRef,
  type LifecycleDef,
} from '@substrat-run/contracts';
import { admittedIn, assertAllowed, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const PROCESS_MODULE_ID = '@test/process';
export const PROCESS_WRITE_KEY = 'pdoc:write';
export const PROCESS_START_KEY = 'pdoc:approve';
export const PROCESS_SIGN_KEY = 'pdoc:sign';
/** K-77 as amended 2026-12-11: the app a person's peer call may start a process through. */
export const PROCESS_PEER = 'process-peer';
export const PROCESS_PEER_KEY = 'pdoc:peer';
/**
 * `proc-unheld-late`'s deadline, in milliseconds: a minute, so a drive started at once passes the step's
 * re-check on any machine. The step moves the clock past it rather than waiting it out.
 */
export const PROCESS_LATE_MS = 60_000;
/**
 * Another app of the tenant (the kernel's `process.ts` rule 12): it may start `proc-rename` by a queued
 * call, renaming the document as itself, so it holds the start key and the write key, and the two
 * operations its process runs.
 */
export const QUEUED_PROCESS_PEER = 'acme/process-caller';

const entities = defineEntities({
  pdoc: { table: 'process_docs', fields: z.object({ id: z.string(), title: z.string(), state: z.enum(['open', 'waiting']) }) },
  pnote: { table: 'process_notes', fields: z.object({ id: z.string(), body: z.string() }) },
});

/**
 * While a process waits, the document stands in `waiting`, where a comment is legal — and, for the
 * suite's sake, an edit of a note, so `admits` names an operation that writes the OTHER held entity.
 * The hold on the note must refuse it: what the document's lifecycle admits never frees the note. A
 * retitle that announces nothing is legal too, so the resume check is seen to catch a silent write.
 */
export const pdocLifecycle: LifecycleDef = {
  field: 'state',
  initial: 'open',
  states: {
    open: { allow: ['proc/rename-doc', 'proc/touch-doc', 'proc/touch-undone', 'proc/comment-doc'] },
    waiting: { allow: ['proc/comment-doc', 'proc/edit-note', 'proc/touch-doc', 'proc/touch-undone'] },
  },
};
const PERMISSIONS = [PROCESS_WRITE_KEY, PROCESS_START_KEY, PROCESS_SIGN_KEY] as const;
const doc = { key: PROCESS_WRITE_KEY, entity: 'pdoc', idFrom: 'docId' } as const;
const signDoc = { key: PROCESS_SIGN_KEY, entity: 'pdoc', idFrom: 'docId' } as const;
const resolveDoc = { key: PROCESS_START_KEY, entity: 'pdoc', idFrom: 'docId' } as const;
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
    output: z.object({ docId: z.string(), previous: z.string().nullable() }),
    emits: emits('pdoc.renamed'),
  },
  'proc/touch-doc': {
    summary: 'Retitle a document and announce nothing — the write a hold sees without an event',
    permission: doc,
    input: z.object({ docId: z.string(), title: z.string() }),
    output: docOut,
  },
  'proc/touch-undone': {
    summary: 'Retitle a document inside a sub-transaction that rolls back — a write the operation does not keep',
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
  'proc/undo-note': {
    summary: "Undo a note's edit, and retitle the document it names — an undo whose target is not all it writes",
    permission: note,
    input: z.object({ noteId: z.string(), docId: z.string(), title: z.string() }),
    output: z.object({ noteId: z.string() }),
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
  'proc/note-person': {
    summary: "Note something about a person, classified pseudonymous: an ordinary row an erasure blanks, beside a process's ledger records",
    permission: PROCESS_WRITE_KEY,
    input: z.object({ subject: z.string() }),
    output: z.object({ subject: z.string() }),
  },
  'proc/ledger': {
    summary: "A process run's step ledger, from the spine's own record (§6 row 30: kept once the run ends)",
    permission: PROCESS_WRITE_KEY,
    input: z.object({ runId: z.string() }),
    output: z.object({ steps: z.array(z.object({ step: z.string(), result: z.string().nullable() })) }),
  },
  // Both answers address the held document by id, the natural shape: the hold sees the operation, and
  // must not take the kernel's own ledger rows for a write to the document.
  'proc/answer': {
    summary: "Approve or deny a process's sign-off",
    permission: signDoc,
    input: z.object({ job: z.string(), instance: z.string(), docId: z.string(), approved: z.boolean() }),
    output: z.object({ runId: z.string() }),
  },
  'proc/resolve': {
    summary: 'Say what becomes of a process step that needs action',
    permission: resolveDoc,
    input: z.object({ job: z.string(), instance: z.string(), docId: z.string(), step: z.string(), outcome: z.enum(['retry', 'abandon']) }),
    output: z.object({ runId: z.string() }),
  },
  'proc/start': {
    summary: 'Start a process that renames a document, holding it',
    permission: PROCESS_START_KEY,
    input: z.object({
      job: z.string(),
      instance: z.string(),
      docId: z.string(),
      title: z.string(),
      noteId: z.string().optional(),
      holdless: z.boolean().optional(),
      /** D-90: start once inside a sub-transaction that rolls back, then again. */
      retried: z.boolean().optional(),
      secondInstance: z.string().optional(),
    }),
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
      permissions: {
        [PROCESS_WRITE_KEY]: 'write documents',
        [PROCESS_START_KEY]: 'start a rename process',
        [PROCESS_SIGN_KEY]: 'sign off a rename process',
        [PROCESS_PEER_KEY]: 'the declared peer\'s seat, which its switch moves; no operation checks it',
      },
      consumes: [],
    }),
    ...manifestEntities(entities, {}),
    peers: [
      { vertical: PROCESS_PEER, operations: [], permissions: [PROCESS_PEER_KEY] },
      { vertical: QUEUED_PROCESS_PEER, operations: ['proc/start', 'proc/rename-doc'], permissions: [PROCESS_START_KEY, PROCESS_WRITE_KEY] },
    ],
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
      process: { ...process, approvals: { sign: { permission: P(PROCESS_SIGN_KEY) } } },
      permissions: [P(PROCESS_WRITE_KEY)],
    },
    'proc-twice': {
      version: 1,
      start: { permission: P(PROCESS_START_KEY) },
      payload,
      process: { ...process, approvals: { sign: { permission: P(PROCESS_SIGN_KEY) } } },
      permissions: [P(PROCESS_WRITE_KEY)],
    },
    'proc-once': { version: 1, start: { permission: P(PROCESS_START_KEY) }, payload, process, permissions: [P(PROCESS_WRITE_KEY)] },
    'proc-pair': { version: 1, start: { permission: P(PROCESS_START_KEY) }, payload: pairPayload, process: pair },
    'proc-admits': {
      version: 1,
      start: { permission: P(PROCESS_START_KEY) },
      payload,
      process: { ...process, approvals: { sign: { permission: P(PROCESS_SIGN_KEY) } }, admits: admittedIn(pdocLifecycle, 'waiting') },
      permissions: [P(PROCESS_WRITE_KEY)],
    },
    'proc-raced': {
      version: 1,
      start: { permission: P(PROCESS_START_KEY) },
      payload,
      process: { ...process, admits: admittedIn(pdocLifecycle, 'waiting') },
    },
    'proc-unheld': {
      version: 1,
      start: { permission: P(PROCESS_START_KEY) },
      payload,
      process: { ...process, approvals: { sign: { permission: P(PROCESS_SIGN_KEY) } } },
      permissions: [P(PROCESS_WRITE_KEY)],
    },
    'proc-unheld-brief': { version: 1, start: { permission: P(PROCESS_START_KEY) }, payload, process: { holdMs: 1 } },
    'proc-unheld-late': { version: 1, start: { permission: P(PROCESS_START_KEY) }, payload, process: { holdMs: PROCESS_LATE_MS } },
  },
  migrations: [
    { version: '0001-docs', sql: 'CREATE TABLE process_docs (id TEXT PRIMARY KEY, title TEXT NOT NULL)' },
    { version: '0002-jams', sql: 'CREATE TABLE process_jams (jam TEXT PRIMARY KEY)' },
    {
      version: '0003-notes',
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
      'proc/touch-doc': (async (ctx, i: { docId: string; title: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY), ref(i.docId)));
        ctx.sql.exec('UPDATE process_docs SET title = ? WHERE id = ?', [i.title, i.docId]);
        return { docId: i.docId };
      }) as Handler,
      'proc/touch-undone': (async (ctx, i: { docId: string; title: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY), ref(i.docId)));
        try {
          await ctx.atomic(async () => {
            ctx.sql.exec('UPDATE process_docs SET title = ? WHERE id = ?', [i.title, i.docId]);
            throw new Error('undone');
          });
        } catch {
          // The retitle rolled back with its sub-transaction: the operation keeps no write.
        }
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
      'proc/undo-note': (async (ctx, i: { noteId: string; docId: string; title: string }) => {
        const entity: EntityRef = { entityType: 'pnote', entityId: i.noteId };
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY), entity));
        ctx.emit({ type: 'pnote.edited', schemaVersion: 1, entity, piiClass: 'none', payload: { noteId: i.noteId } });
        ctx.sql.exec('UPDATE process_docs SET title = ? WHERE id = ?', [i.title, i.docId]);
        ctx.emit({ type: 'pdoc.renamed', schemaVersion: 1, entity: ref(i.docId), piiClass: 'none', payload: { docId: i.docId } });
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
      'proc/note-person': (async (ctx, i: { subject: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY)));
        ctx.emit({
          type: 'pperson.noted',
          schemaVersion: 1,
          entity: { entityType: 'pperson', entityId: i.subject },
          piiClass: 'pseudonymous',
          subjectId: dataSubjectId.parse(i.subject),
          payload: { subject: i.subject },
        });
        return { subject: i.subject };
      }) as Handler,
      'proc/ledger': (async (ctx, i: { runId: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_WRITE_KEY)));
        const steps = ctx.sql.query<{ step: string; result: string | null }>(
          'SELECT step, result FROM _substrat_job_steps WHERE run_id = ? ORDER BY step',
          [i.runId],
        );
        return { steps };
      }) as Handler,
      // The verbs' own checks are these operations' checks: the approval's key on the held document,
      // and the start key for the person who started the process.
      'proc/answer': (async (ctx, i: { job: string; instance: string; approved: boolean }) =>
        ctx.jobs.approve(i.job, { instance: i.instance, approval: 'sign', approved: i.approved })) as Handler,
      'proc/resolve': (async (ctx, i: { job: string; instance: string; step: string; outcome: 'retry' | 'abandon' }) =>
        ctx.jobs.resolve(i.job, { instance: i.instance, step: i.step, outcome: i.outcome })) as Handler,
      'proc/start': (async (ctx, i: { job: string; instance: string; docId: string; title: string; noteId?: string; holdless?: boolean; retried?: boolean; secondInstance?: string }) => {
        assertAllowed(await ctx.check(P(PROCESS_START_KEY)));
        const start = (instance = i.instance) =>
          ctx.jobs.start(i.job, {
            instance,
            payload: { docId: i.docId, title: i.title, ...(i.noteId ? { noteId: i.noteId } : {}) },
            ...(i.holdless ? {} : { holdFor: { operation: 'proc/rename-doc', input: { docId: i.docId } } }),
          });
        if (i.retried) {
          try {
            await ctx.atomic(async () => {
              await start();
              throw new Error('the first start rolls back');
            });
          } catch {
            // The run it started went with it.
          }
        }
        if (i.secondInstance) await start(i.secondInstance);
        return start();
      }) as Handler,
    },
    { inputs: operationInputsOf(operations) },
  ),
};
