/**
 * What exists in edge-answer, declared once: an answer, and the one operation another app may call.
 *
 * Every answer names the scope that gave it, which is the whole point of the fixture: the caller
 * reads from it which environment of this app its call reached.
 */
import { defineEntities, defineOperations, emitModel, eventsExportedBy, exportedEventSchemasOf, z } from '@substrat-run/contracts';

export const answerEntities = defineEntities({
  /** One answer this scope gave. */
  answer: {
    table: 'edge_answers',
    fields: z.object({
      id: z.string(),
      text: z.string(),
      /** The scope that answered: this one. */
      scope_id: z.string(),
      created_at: z.string(),
    }),
  },
});

export const ANSWER_PERMISSIONS = ['answer:give', 'answer:read'] as const;

export const answerOperations = defineOperations(answerEntities, ANSWER_PERMISSIONS)({
  'answer/give': {
    summary: 'Answer one text, naming the scope that answered',
    permission: 'answer:give',
    input: z.object({ text: z.string().min(1) }),
    output: answerEntities.answer.fields,
    http: { method: 'POST', path: '/answers' },
    emits: {
      entity: 'answer',
      entityIdFrom: 'id',
      type: 'answer.given',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id', 'scope_id'],
    },
  },

  'answer/recent': {
    summary: 'The latest answers this scope gave, newest first',
    permission: 'answer:read',
    input: z.object({}),
    output: z.object({ answers: z.array(answerEntities.answer.fields) }),
    http: { method: 'GET', path: '/answers' },
  },
});

/** The event that leaves, and the key a receiving app holds here to read it. */
export const answerExports = eventsExportedBy(answerOperations, { 'answer.given': 'answer:read' });

/** The emitted model `substrat surface` re-emits model.json from (D-76). */
export const answerModel = emitModel(answerEntities, {
  operations: answerOperations,
  exports: exportedEventSchemasOf(answerOperations, answerExports),
});
