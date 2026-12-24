/**
 * What exists in edge-ask, declared once: a question queued for edge-answer, and the events that
 * came back from it.
 *
 * The direct call is not an operation, because module code has no network: it is a route
 * (`src/routes.ts`) that asks `ask/authorize` first. It reads (`answer/peek`); the write in
 * edge-answer is queued (`ask/queue`), as every write across apps is (D-90).
 */
import { appContractsOf, commandAnswer, defineEntities, defineOperations, emitModel, z } from '@substrat-run/contracts';

export const askEntities = defineEntities({
  /** A question queued for edge-answer: its id is the platform request's. */
  question: {
    table: 'edge_questions',
    fields: z.object({ id: z.string(), text: z.string(), created_at: z.string() }),
  },
  /** An `answer.given` that reached this scope. */
  received: {
    table: 'edge_received',
    fields: z.object({
      /** The producer's answer id. */
      id: z.string(),
      /** The scope the payload says answered. */
      answered_by: z.string(),
      received_at: z.string(),
    }),
  },
});

export const ASK_PERMISSIONS = ['ask:ask', 'ask:receive'] as const;

export const askOperations = defineOperations(askEntities, ASK_PERMISSIONS)({
  'ask/queue': {
    summary: 'Queue one question for edge-answer, delivered after this commits',
    permission: 'ask:ask',
    input: z.object({ text: z.string().min(1) }),
    output: askEntities.question.fields,
    http: { method: 'POST', path: '/questions' },
    emits: {
      entity: 'question',
      entityIdFrom: 'id',
      type: 'ask.queued',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id'],
    },
  },

  'ask/state': {
    summary: 'What became of every queued question, and every event received',
    permission: 'ask:ask',
    input: z.object({}),
    output: z.object({
      /** The scope this was read in, to compare with the scope that answered. */
      scope_id: z.string(),
      questions: z.array(z.object({ id: z.string(), text: z.string(), answer: commandAnswer.nullable() })),
      received: z.array(askEntities.received.fields),
    }),
    http: { method: 'GET', path: '/state' },
  },

  'ask/authorize': {
    summary: 'The check the direct-call route makes before it calls edge-answer',
    permission: 'ask:ask',
    input: z.object({}),
    output: z.object({ scope_id: z.string() }),
  },
});

/**
 * edge-answer's contract (D-89), as this app uses it: the shapes are written here, not imported, since
 * this app reads them by its own parse. The install a tenant binds for it is the one this app's calls
 * and its `given` events come from; a named environment is bound as its install is, to its pair (D-83).
 */
export const ANSWERS_CONTRACT = '@edge-answer/answers@1';

export const askContracts = appContractsOf(askOperations, {
  uses: {
    [ANSWERS_CONTRACT]: {
      operations: {
        give: {
          input: z.object({ text: z.string() }),
          output: z.object({ id: z.string(), text: z.string(), scope_id: z.string(), created_at: z.string() }),
        },
        peek: { input: z.object({ text: z.string() }), output: z.object({ text: z.string(), scope_id: z.string() }) },
      },
      events: { given: { payload: z.object({ id: z.string(), scope_id: z.string() }) } },
    },
  },
});

/** The emitted model `substrat surface` re-emits model.json from (D-76). */
export const askModel = emitModel(askEntities, { operations: askOperations, appContracts: askContracts });
