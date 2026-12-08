/**
 * SPIKE (target §3, entity contracts; one-model §5.7). Not for merge: the README under
 * spikes/entity-contracts cites the commit that holds this.
 *
 * A producer whose entity, `ec-thing`, has a lifecycle (created, renamed, deleted, merged away,
 * absorbed), a paged start-up list, and two candidate sequence numbers per entity:
 *
 * - `seq`, stamped by the module in its own row and in every event's payload;
 * - `derivedSeq`, read off the spine: the count of the entity's outbox rows up to the event. The
 *   platform could stamp this without the module doing anything.
 *
 * and the version the platform already has, `ctx.versionOf` (the entity's newest outbox id).
 */
import { dataSubjectId, moduleManifest } from '@substrat-run/contracts';
import { readScopeHistory, type ModuleRegistration, type OperationContext, type OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const EC_ENTITY = 'ec-thing';

export const ecModManifest = moduleManifest.parse({
  id: '@test/entity-contract',
  version: '1.0.0',
  kernelContract: '^0.0.1',
  permissions: [],
  events: {
    emits: [
      { type: 'ec.created', schemaVersion: 1 },
      { type: 'ec.renamed', schemaVersion: 1 },
      { type: 'ec.deleted', schemaVersion: 1 },
      { type: 'ec.merged', schemaVersion: 1 },
      { type: 'ec.absorbed', schemaVersion: 1 },
    ],
    consumes: [],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
  attachmentTargets: [],
  entitlementKey: 'entity-contract',
});

type Ctx = OperationContext;

const emitAbout = (ctx: Ctx, type: string, id: string, payload: Record<string, unknown>, subject?: string) =>
  ctx.emit({
    type,
    schemaVersion: 1,
    entity: { entityType: EC_ENTITY, entityId: id },
    piiClass: subject ? 'pseudonymous' : 'none',
    ...(subject ? { subjectId: dataSubjectId.parse(subject) } : {}),
    payload,
  });

const seqOf = (ctx: Ctx, id: string): number => {
  const row = ctx.sql.query<{ seq: number }>('SELECT seq FROM ec_things WHERE id = ?', [id])[0];
  if (!row) throw new Error(`no ec-thing ${id}`);
  return Number(row.seq);
};

/** The count of the entity's outbox rows up to and including `upTo` (or all of them). */
const derivedSeqOf = (ctx: Ctx, id: string, upTo?: string): number =>
  Number(
    ctx.sql.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM _substrat_outbox WHERE entity_type = ? AND entity_id = ?${upTo ? ' AND id <= ?' : ''}`,
      upTo ? [EC_ENTITY, id, upTo] : [EC_ENTITY, id],
    )[0]!.n,
  );

const position = (ctx: Ctx): string | null =>
  ctx.sql.query<{ id: string | null }>('SELECT MAX(id) AS id FROM _substrat_outbox')[0]?.id ?? null;

export const ecMod: ModuleRegistration = {
  manifest: ecModManifest,
  migrations: [
    {
      version: '0001-init',
      sql: 'CREATE TABLE ec_things (id TEXT PRIMARY KEY, name TEXT NOT NULL, seq INTEGER NOT NULL);',
    },
  ],
  ...testOperations({
    'ec/create': ((ctx, input: { id: string; name: string; subject?: string }) => {
      ctx.sql.exec('INSERT INTO ec_things (id, name, seq) VALUES (?, ?, 1)', [input.id, input.name]);
      emitAbout(ctx, 'ec.created', input.id, { id: input.id, name: input.name, seq: 1 }, input.subject);
    }) as OperationHandler<never, unknown>,
    'ec/rename': ((ctx, input: { id: string; name: string; subject?: string }) => {
      const seq = seqOf(ctx, input.id) + 1;
      ctx.sql.exec('UPDATE ec_things SET name = ?, seq = ? WHERE id = ?', [input.name, seq, input.id]);
      emitAbout(ctx, 'ec.renamed', input.id, { id: input.id, name: input.name, seq }, input.subject);
    }) as OperationHandler<never, unknown>,
    'ec/delete': ((ctx, input: { id: string }) => {
      const seq = seqOf(ctx, input.id) + 1;
      ctx.sql.exec('DELETE FROM ec_things WHERE id = ?', [input.id]);
      emitAbout(ctx, 'ec.deleted', input.id, { id: input.id, seq });
    }) as OperationHandler<never, unknown>,
    // A merge touches two entities, so it is one event on each: each entity's stream stays dense.
    'ec/merge': ((ctx, input: { from: string; into: string }) => {
      const fromSeq = seqOf(ctx, input.from) + 1;
      const intoSeq = seqOf(ctx, input.into) + 1;
      const name = ctx.sql.query<{ name: string }>('SELECT name FROM ec_things WHERE id = ?', [input.into])[0]!.name;
      ctx.sql.exec('DELETE FROM ec_things WHERE id = ?', [input.from]);
      ctx.sql.exec('UPDATE ec_things SET seq = ? WHERE id = ?', [intoSeq, input.into]);
      emitAbout(ctx, 'ec.merged', input.from, { id: input.from, seq: fromSeq, into: input.into });
      emitAbout(ctx, 'ec.absorbed', input.into, { id: input.into, name, seq: intoSeq, from: input.from });
    }) as OperationHandler<never, unknown>,
    // The start-up list: a keyset page over the primary key. The first page also says where the
    // stream stood when it was read (`position`), which is what a consumer resumes from.
    'ec/list': ((ctx, input: { limit: number; cursor?: string }) => {
      const rows = ctx.sql.query<{ id: string; name: string; seq: number }>(
        `SELECT id, name, seq FROM ec_things ${input.cursor ? 'WHERE id > ?' : ''} ORDER BY id LIMIT ?`,
        input.cursor ? [input.cursor, input.limit + 1] : [input.limit + 1],
      );
      const page = rows.slice(0, input.limit);
      return {
        entries: page.map((r) => ({
          id: r.id,
          name: r.name,
          seq: Number(r.seq),
          derivedSeq: derivedSeqOf(ctx, r.id),
          version: ctx.versionOf({ entityType: EC_ENTITY, entityId: r.id }),
        })),
        nextCursor: rows.length > input.limit ? page[page.length - 1]!.id : null,
        position: position(ctx),
      };
    }) as OperationHandler<never, unknown>,
    'ec/position': ((ctx) => position(ctx)) as OperationHandler<never, unknown>,
    // The stream: the platform's own scope walk, with each entry's derived sequence beside it.
    'ec/since': ((ctx, input: { cursor?: string; limit: number }) => {
      const page = readScopeHistory(ctx, {
        entityType: EC_ENTITY,
        limit: input.limit,
        ...(input.cursor ? { cursor: input.cursor } : {}),
      });
      return {
        entries: page.entries.map((e) => ({
          id: e.id,
          type: e.type,
          entityId: e.entity.entityId,
          payload: e.payload,
          derivedSeq: derivedSeqOf(ctx, e.entity.entityId, e.id),
        })),
        nextCursor: page.nextCursor,
      };
    }) as OperationHandler<never, unknown>,
  }),
};
