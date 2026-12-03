/**
 * What exists in this vertical, declared once.
 *
 * One entity of its own (a note) and two operations on it, plus the one operation of the
 * composed engine the page reads. The generated worker entry (`src/worker.generated.ts`) mounts
 * every operation here at the `http` it declares, under `/api`, so there is no hand-written route
 * table to drift from this file. `src/notes.ts` binds the handlers to the same declaration.
 */
import { defineEngineRoutes, defineEntities, defineOperations, z } from '@substrat-run/contracts';
import { workorderOperations } from '@substrat-run/engine-workorder';

export const notesEntities = defineEntities({
  /** A note. `created_by` is the principal who wrote it. */
  note: {
    table: 'notes',
    fields: z.object({
      id: z.string(),
      text: z.string(),
      created_by: z.string(),
      created_at: z.string(),
    }),
  },
});

/**
 * The permission keys an operation here may name: this module's own two, and the composed
 * engine's. `src/provision.ts` hands `definePermissions` the same array, which throws at load if
 * it and the registered modules disagree.
 */
export const NOTES_PERMISSIONS = [
  'notes:write',
  'notes:read',
  // @substrat-run/engine-workorder
  'workorder:create',
  'workorder:read',
  'workorder:assign',
  'workorder:report',
  'workorder:complete',
  'workorder:close',
] as const;

export const notesOperations = defineOperations(notesEntities, NOTES_PERMISSIONS)({
  'notes/create': {
    summary: 'Write a note',
    permission: 'notes:write',
    input: z.object({ text: z.string().min(1) }),
    output: notesEntities.note.fields,
    http: { method: 'POST', path: '/notes' },
    emits: {
      entity: 'note',
      entityIdFrom: 'id',
      type: 'notes.created',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id'],
    },
  },

  'notes/list': {
    summary: 'The notes, newest first',
    // Kernel-composed: the check, the keyset walk and the index behind it come from `paged.over`.
    // The page body is the entries and the next page is a `Link: <…>; rel="next"` header.
    derive: 'list',
    permission: 'notes:read',
    output: notesEntities.note.fields,
    // Keyset over the ULID id, which is creation order, walked newest-first.
    paged: { over: { entity: 'note', sortable: ['id'] }, order: 'desc' },
    http: { method: 'GET', path: '/notes' },
  },
});

/** The composed engine's list, at the path the page and the README read it from. */
export const workorderRoutes = defineEngineRoutes(workorderOperations)({
  'workorder/list': { method: 'GET', path: '/workorders' },
});
