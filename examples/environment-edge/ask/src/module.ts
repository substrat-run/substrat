/**
 * The asking end. `ask/queue` writes a `peer-invoke` intent in this transaction, which the platform
 * delivers to edge-answer afterwards. The use handler records each `given` that arrives through
 * `@edge-answer/answers@1` (D-89): this app names edge-answer only in its one dependency, and takes the
 * event from whichever install the tenant bound for the contract. In a named environment (D-83) both
 * reach that environment's pair or nothing, never an install.
 */
import { eventsEmittedBy, isPlatformRequest, listsDeclaredBy, manifestEntities, manifestOperations, moduleManifest, PEER_INVOKE_KIND, peerInvokeAnswerOf, permissionKey, substratError, usesDeclaredBy, z } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, type ModuleRegistration, type SqlMigration } from '@substrat-run/kernel';
import { ANSWERS_CONTRACT, askContracts, askEntities, askOperations } from '../spec/model.js';

export const ASK_PERM = {
  ask: permissionKey.parse('ask:ask'),
  receive: permissionKey.parse('ask:receive'),
};

/** The one text `ask/queue` fails on after it has queued, so a rollback can be read on TEST. */
const ROLLBACK_TEXT = 'rollback';

/** Append-only and ordered: once a version has shipped, add a new one, never edit it. */
const migrations: SqlMigration[] = [
  {
    version: '0001-init',
    sql: `CREATE TABLE edge_questions (
      id         TEXT PRIMARY KEY,
      text       TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE edge_received (
      id          TEXT PRIMARY KEY,
      answered_by TEXT NOT NULL,
      received_at TEXT NOT NULL
    );`,
  },
];

const manifest = moduleManifest.parse({
  id: '@fixture/edge-ask',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  ...manifestOperations(askOperations, {
    permissions: {
      'ask:ask': 'Ask edge-answer, and read what came back',
      'ask:receive': 'Record a given event from the app bound for @edge-answer/answers@1',
    },
  }),
  // D-89: the event is taken through the use, by contract and member, not imported by naming its sender.
  events: { emits: eventsEmittedBy(askOperations), consumes: [], uses: [{ use: ANSWERS_CONTRACT, event: 'given' }] },
  ...manifestEntities(askEntities, {}),
  lists: listsDeclaredBy(askOperations, askEntities),
  // D-89 Q3: whom the use acts as (this app) and that it takes no personal data, for PERMISSIONS.md.
  ...usesDeclaredBy(askContracts),
  entitlementKey: 'edge-ask',
});

/** This app's own reading of the event, never the producer's types. */
const answerGiven = z.object({ id: z.string(), scope_id: z.string() });

const bound = operationsFor(askOperations)({
  'ask/queue': async (ctx, input) => {
    assertAllowed(await ctx.check(ASK_PERM.ask));
    const id = ctx.requestPlatform({
      kind: PEER_INVOKE_KIND,
      payload: { vertical: 'edge-answer', operation: 'answer/give', input: { text: input.text } },
    });
    const now = ctx.now();
    ctx.sql.exec('INSERT INTO edge_questions (id, text, created_at) VALUES (?, ?, ?)', [id, input.text, now]);
    ctx.emit({ type: 'ask.queued', schemaVersion: 1, entity: { entityType: 'question', entityId: id }, piiClass: 'none', payload: { id } });
    // The proof of a rollback (D-90): the text `rollback` fails after the request and the question were written,
    // so the transaction ends and neither exists afterwards: no intent in the journal, no question here.
    if (input.text === ROLLBACK_TEXT) throw substratError('conflict', 'edge-ask ends this transaction after queueing', { reason: 'fixture_rollback' });
    return { id, text: input.text, created_at: now };
  },

  'ask/state': async (ctx) => {
    assertAllowed(await ctx.check(ASK_PERM.ask));
    const requests = new Map(ctx.platformRequests({ kind: PEER_INVOKE_KIND, limit: 50 }).filter(isPlatformRequest).map((r) => [String(r.id), r]));
    const questions = ctx.sql.query<{ id: string; text: string }>('SELECT id, text FROM edge_questions ORDER BY id DESC LIMIT 50');
    return {
      scope_id: ctx.scopeId,
      questions: questions.map((q) => {
        const request = requests.get(q.id);
        return { ...q, answer: request ? peerInvokeAnswerOf(request) : null };
      }),
      received: ctx.sql.query<{ id: string; answered_by: string; received_at: string }>(
        'SELECT id, answered_by, received_at FROM edge_received ORDER BY id DESC LIMIT 50',
      ),
    };
  },

  'ask/authorize': async (ctx) => {
    assertAllowed(await ctx.check(ASK_PERM.ask));
    return { scope_id: ctx.scopeId };
  },
});

export const askModule: ModuleRegistration = {
  manifest,
  migrations,
  ...bound,
  imports: {
    // A use's handler sits under the contract's name and the member's, and runs as this app.
    [ANSWERS_CONTRACT]: {
      given: async (ctx, event) => {
        assertAllowed(await ctx.check(ASK_PERM.receive));
        const answer = answerGiven.parse(event.payload);
        ctx.sql.exec('INSERT INTO edge_received (id, answered_by, received_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING', [answer.id, answer.scope_id, ctx.now()]);
      },
    },
  },
};
