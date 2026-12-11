import type { EntityRef } from '@substrat-run/contracts';

const OF_ENTITY = '_substrat_outbox WHERE entity_type = k.t AND entity_id = k.e';
const NEWEST_NUMBERED = `${OF_ENTITY} AND entity_seq IS NOT NULL ORDER BY id DESC LIMIT 1`;
/**
 * An event's place in its entity's own stream (K-75 Q2): the count of that entity's events up to and
 * including this one, stamped on the outbox row at emit. A consumer sent every event about the entity
 * reads a jump in it as a loss, which an event id cannot say. One sent only some types sees jumps that
 * are not: what an entity contract delivers has to settle that. On the envelope, never in the payload, so an
 * erasure keeps it.
 *
 * Read off the entity's newest row rather than counted, because the prune (#1334) removes old rows and
 * never an entity's newest one: the number goes on from where it stood, whatever is left behind it. The
 * count is for an entity whose newest row has no number: one last written before the column, or by a
 * build from before it that a rollback put back. It adds the rows since the newest numbered one, and
 * only those: the rows before that one are in its number already. So the next event never reads as the
 * entity's first, and a rollback leaves no jump.
 *
 * An expression inside the INSERT, so the read and the write are one statement: no other writer, and
 * no second event of the same operation, comes between them. Its place in the column list is
 * `entity_seq`'s, and `entitySeqParams` fill it.
 */
export const ENTITY_SEQ_SQL = `(SELECT COALESCE(
      (SELECT entity_seq + 1 FROM ${OF_ENTITY} ORDER BY id DESC LIMIT 1),
      (SELECT COUNT(*) + 1 + COALESCE((SELECT entity_seq FROM ${NEWEST_NUMBERED}), 0)
         FROM ${OF_ENTITY} AND id > COALESCE((SELECT id FROM ${NEWEST_NUMBERED}), '')))
      FROM (SELECT ? AS t, ? AS e) k)`;

/** What `ENTITY_SEQ_SQL` binds, in order. */
export const entitySeqParams = (entity: EntityRef): [string, string] => [entity.entityType, entity.entityId];
