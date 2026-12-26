/**
 * What exists in edge-answer, declared once: an answer, the command another app may queue
 * (`answer/give`), and the query it may call directly (`answer/peek`). A write across apps is
 * queued (D-90), so the direct call reads.
 *
 * Every answer names the scope that gave it, which is the whole point of the fixture: the caller
 * reads from it which environment of this app its call reached.
 */
import { appContractsOf, defineEntities, defineOperations, emitModel, eventsExportedBy, exportedEventSchemasOf, z } from '@substrat-run/contracts';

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

  /**
   * The direct call's target: which scope would answer this text, without writing anything. A
   * synchronous call into another app reads (D-90), so `edge-ask`'s `POST /api/ask-now` asks this,
   * and its writes go through the queue (`ask/queue` → `answer/give`). No `http`: the peer door is
   * the only way in.
   */
  'answer/peek': {
    summary: 'Which scope answers a text, without keeping an answer',
    permission: 'answer:read',
    query: true,
    input: z.object({ text: z.string().min(1) }),
    output: z.object({ text: z.string(), scope_id: z.string() }),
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

/**
 * What this app offers another (D-89): answering, peeking, and the event each answer leaves. It names
 * no app. An install a tenant binds here for it is admitted to these two operations, and receives
 * `answer.given` as the member `given`; a named environment is bound as its install is, to its pair
 * (D-83), never to production.
 */
export const ANSWERS_CONTRACT = '@edge-answer/answers@1';

export const answerContracts = appContractsOf(answerOperations, {
  offers: {
    [ANSWERS_CONTRACT]: {
      operations: { give: 'answer/give', peek: 'answer/peek' },
      events: { given: 'answer.given' },
    },
  },
});

/** The emitted model `substrat surface` re-emits model.json from (D-76). */
export const answerModel = emitModel(answerEntities, {
  operations: answerOperations,
  exports: exportedEventSchemasOf(answerOperations, answerExports),
  appContracts: answerContracts,
});
