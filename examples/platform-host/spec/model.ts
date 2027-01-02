/**
 * What exists in the platform-host fixture, declared once.
 *
 * One entity (a note) and three operations: add a note, list them, and the check the fixture's own
 * route (`src/routes.ts`) makes before it answers. The platform's host mounts each at the `http` it
 * declares, under `/api`, from the app's declarations as data.
 */
import { defineEntities, defineOperations, emitModel, z } from '@substrat-run/contracts';

export const fixtureEntities = defineEntities({
  note: {
    table: 'fixture_notes',
    fields: z.object({
      id: z.string(),
      text: z.string(),
      created_at: z.string(),
    }),
  },
});

export const FIXTURE_PERMISSIONS = ['fixture:write'] as const;

export const fixtureOperations = defineOperations(fixtureEntities, FIXTURE_PERMISSIONS)({
  'fixture/add-note': {
    summary: 'Add one note',
    permission: 'fixture:write',
    input: z.object({ text: z.string().min(1).max(200) }),
    output: fixtureEntities.note.fields,
    http: { method: 'POST', path: '/notes' },
    emits: {
      entity: 'note',
      entityIdFrom: 'id',
      type: 'fixture.note-added',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id'],
    },
  },

  'fixture/list-notes': {
    summary: "This scope's notes, newest first",
    permission: 'fixture:write',
    input: z.object({}),
    output: z.object({ notes: z.array(fixtureEntities.note.fields) }),
    http: { method: 'GET', path: '/notes' },
  },

  'fixture/whoami': {
    summary: 'The check the fixture route makes before it answers: who is calling',
    permission: 'fixture:write',
    input: z.object({}),
    output: z.object({ principal: z.string() }),
  },
});

/** The emitted model `substrat surface` re-emits model.json from (D-76). */
export const fixtureModel = emitModel(fixtureEntities, { operations: fixtureOperations });
