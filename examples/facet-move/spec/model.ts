/**
 * What exists in the facet-move fixture, declared once: the smallest app that holds one of each thing a
 * move of a scope's data could lose. Rows (`note`), a file on a row (`src/routes.ts`), a counter a
 * schedule keeps (`beat`), and one read that says what the scope holds, so two readings can be compared.
 */
import { defineEntities, defineOperations, emitModel, z } from '@substrat-run/contracts';

export const moveEntities = defineEntities({
  note: {
    table: 'moves_notes',
    fields: z.object({ id: z.string(), text: z.string(), created_at: z.string() }),
  },
  /** One row, which the schedule counts in. */
  beat: {
    table: 'moves_beats',
    fields: z.object({ id: z.string(), count: z.number().int(), last_at: z.string() }),
  },
});

export const MOVE_PERMISSIONS = ['moves:read', 'moves:write', 'moves:beat'] as const;

/** What the scope holds. Two readings with the same `notes` and `fingerprint` hold the same notes, to the byte. */
export const moveState = z.object({
  /** The fixture's version whose code answered. */
  release: z.string(),
  notes: z.number().int(),
  /** SHA-256 over every note's id, text and time, by id. */
  fingerprint: z.string(),
  beats: z.number().int(),
  lastBeatAt: z.string().nullable(),
  /** Whether the second migration has run here: the notes' table has its `stamp` column. */
  stamped: z.boolean(),
});

/** One child asked for. `scopeId` is null until the platform has made it. */
export const moveChild = z.object({ slug: z.string(), status: z.string(), scopeId: z.string().nullable(), error: z.string().nullable() });

export const moveOperations = defineOperations(moveEntities, MOVE_PERMISSIONS)({
  'moves/add-note': {
    summary: 'Write one note',
    permission: 'moves:write',
    input: z.object({ text: z.string().min(1).max(2000) }),
    output: moveEntities.note.fields,
    http: { method: 'POST', path: '/notes' },
    emits: { entity: 'note', entityIdFrom: 'id', type: 'moves.note-added', schemaVersion: 1, piiClass: 'none', payload: ['id'] },
  },

  'moves/state': {
    summary: 'What this scope holds, for comparing two readings',
    permission: 'moves:read',
    input: z.object({}),
    output: moveState,
    http: { method: 'GET', path: '/state' },
  },

  'moves/add-child': {
    summary: 'Ask the platform for a child scope, which holds the same things and is reached through this one',
    permission: 'moves:write',
    input: z.object({ slug: z.string().min(1).max(40) }),
    output: z.object({ requestId: z.string() }),
    http: { method: 'POST', path: '/children' },
  },

  'moves/children': {
    summary: 'The child scopes asked for, and what became of each request',
    permission: 'moves:read',
    input: z.object({}),
    output: z.object({ children: z.array(moveChild) }),
    http: { method: 'GET', path: '/children' },
  },

  'moves/beat': {
    summary: 'The schedule: count one run',
    permission: 'moves:beat',
    input: z.object({}),
    output: moveEntities.beat.fields,
    emits: { entity: 'beat', entityIdFrom: 'id', type: 'moves.beat', schemaVersion: 1, piiClass: 'none', payload: ['id', 'count'] },
  },
});

/** The emitted model `substrat surface` re-emits model.json from (D-76). */
export const moveModel = emitModel(moveEntities, { operations: moveOperations });
