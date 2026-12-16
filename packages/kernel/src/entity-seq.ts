import type { EntityRef } from '@substrat-run/contracts';
import type { TimelineReader } from './timeline.js';

const OF_ENTITY = '_substrat_outbox WHERE entity_type = k.t AND entity_id = k.e';
const NEWEST_NUMBERED = `${OF_ENTITY} AND entity_seq IS NOT NULL ORDER BY id DESC LIMIT 1`;
/**
 * An event's place in its entity's own stream (K-75 Q2): the count of that entity's events up to and
 * including this one, stamped on the outbox row at emit. A consumer sent every event about the entity
 * reads a jump in it as a loss, which an event id cannot say. One sent only some types sees jumps that
 * are not: what an entity contract delivers has to settle that. On the envelope, never in the payload, so an
 * erasure keeps it.
 *
 * Read off the entity's newest row rather than counted, because the prune (#1334) removes old rows. It
 * keeps the newest numbered one and every row after it, so the number goes on from where it stood. The
 * count is for an entity whose newest row has no number: one last written before the column, or by a
 * build from before it that a rollback put back. It adds the rows since the newest numbered one, and
 * only those: the rows before that one are in its number already. So the next event never reads as the
 * entity's first, and a rollback leaves no jump.
 *
 * An expression inside the INSERT, so the read and the write are one statement: no other writer, and
 * no second event of the same operation, comes between them. Its place in the column list is
 * `entity_seq`'s, and `entitySeqParams` fill it.
 */
export const ENTITY_SEQ_SQL = `(SELECT ${nextOfK()}
      FROM (SELECT ? AS t, ? AS e) k)`;

/** The number the next event about `k.t`/`k.e` takes: the rule above, as one expression over `k`. */
function nextOfK(): string {
  return `COALESCE(
      (SELECT entity_seq + 1 FROM ${OF_ENTITY} ORDER BY id DESC LIMIT 1),
      (SELECT COUNT(*) + 1 + COALESCE((SELECT entity_seq FROM ${NEWEST_NUMBERED}), 0)
         FROM ${OF_ENTITY} AND id > COALESCE((SELECT id FROM ${NEWEST_NUMBERED}), '')))`;
}

/** What `ENTITY_SEQ_SQL` binds, in order. */
export const entitySeqParams = (entity: EntityRef): [string, string] => [entity.entityType, entity.entityId];

/** Each id's newest number, by the insert's own rule less one. Binds the type, then the ids as one JSON array. */
const NEWEST_SQL = `SELECT k.e AS id, ${nextOfK()} - 1 AS newest
      FROM (SELECT ? AS t, CAST(value AS TEXT) AS e FROM json_each(?)) k`;

/**
 * The rows of a page another app starts a copy from, as numbers (K-75, #4511): each row's entity's
 * newest number in its own stream, `0` for one no event has named, in the order of `ids`. The page's
 * `rowSequences`. `ctx.page(…, { position: true })` answers it already; a handler that composes its
 * own positioned page calls this over the rows it read, in the same step it read them in.
 *
 * Read by the insert's own rule, so a row whose newest event predates the numbers, or whose older
 * events a prune removed, answers the number its next event will follow on from. The ids travel as
 * one JSON array, so a page of any size is one statement with two bound values. Checks no permission:
 * the caller has read the rows already.
 */
export function rowSequencesOf(
  ctx: TimelineReader,
  entityType: string,
  ids: readonly string[],
): number[] {
  if (ids.length === 0) return [];
  const newest = new Map(
    ctx.sql.query<{ id: string; newest: number }>(NEWEST_SQL, [entityType, JSON.stringify(ids)]).map((r) => [r.id, r.newest]),
  );
  return ids.map((id) => newest.get(id) ?? 0);
}
