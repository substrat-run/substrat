/**
 * The answering end. `edge-ask` is admitted as a peer for two operations: `answer/give`, which it
 * queues, and `answer/peek`, a query it calls directly (D-90). It holds the key that releases
 * `answer.given` to it. Nothing here knows of environments: which scope answers is the
 * platform's decision (D-83), and the fixture only reports it.
 */
import { eventsEmittedBy, listsDeclaredBy, manifestEntities, manifestOperations, moduleManifest, peersDeclaredBy, permissionKey, substratError } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, ulid, type ModuleRegistration, type SqlMigration } from '@substrat-run/kernel';
import { answerEntities, answerExports, answerOperations } from '../spec/model.js';

export const ANSWER_PERM = {
  give: permissionKey.parse('answer:give'),
  read: permissionKey.parse('answer:read'),
};

/** The one text `answer/give` refuses, so a queued command can end `refused` on TEST. */
const REFUSED_TEXT = 'refuse';

/** Append-only and ordered: once a version has shipped, add a new one, never edit it. */
const migrations: SqlMigration[] = [
  {
    version: '0001-init',
    sql: `CREATE TABLE edge_answers (
      id         TEXT PRIMARY KEY,
      text       TEXT NOT NULL,
      scope_id   TEXT NOT NULL,
      created_at TEXT NOT NULL
    );`,
  },
];

const manifest = moduleManifest.parse({
  id: '@fixture/edge-answer',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  ...manifestOperations(answerOperations, {
    permissions: {
      'answer:give': 'Answer a text',
      'answer:read': 'Read the answers given here, and receive the event each one leaves',
    },
  }),
  events: { emits: eventsEmittedBy(answerOperations), consumes: [], exports: answerExports },
  ...manifestEntities(answerEntities, {}),
  lists: listsDeclaredBy(answerOperations, answerEntities),
  ...peersDeclaredBy(answerOperations, { 'edge-ask': { operations: ['answer/give', 'answer/peek'], permissions: ['answer:give', 'answer:read'] } }),
  entitlementKey: 'edge-answer',
});

type Answer = { id: string; text: string; scope_id: string; created_at: string };

const bound = operationsFor(answerOperations)({
  'answer/give': async (ctx, input) => {
    assertAllowed(await ctx.check(ANSWER_PERM.give));
    // The proof of a refused command (D-90): the text `refuse` is answered with a refusal, and nothing is written.
    if (input.text === REFUSED_TEXT) throw substratError('conflict', 'edge-answer refuses this text', { reason: 'fixture_refusal' });
    const answer: Answer = { id: ulid(), text: input.text, scope_id: ctx.scopeId, created_at: ctx.now() };
    ctx.sql.exec('INSERT INTO edge_answers (id, text, scope_id, created_at) VALUES (?, ?, ?, ?)', [answer.id, answer.text, answer.scope_id, answer.created_at]);
    ctx.emit({
      type: 'answer.given',
      schemaVersion: 1,
      entity: { entityType: 'answer', entityId: answer.id },
      piiClass: 'none',
      payload: { id: answer.id, scope_id: answer.scope_id },
    });
    return answer;
  },

  'answer/peek': async (ctx, input) => {
    assertAllowed(await ctx.check(ANSWER_PERM.read));
    return { text: input.text, scope_id: ctx.scopeId };
  },

  'answer/recent': async (ctx) => {
    assertAllowed(await ctx.check(ANSWER_PERM.read));
    return { answers: ctx.sql.query<Answer>('SELECT id, text, scope_id, created_at FROM edge_answers ORDER BY id DESC LIMIT 50') };
  },
});

export const answerModule: ModuleRegistration = { manifest, migrations, ...bound };
