import type { EntityRef } from '@substrat-run/contracts';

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
 * build from before it that a rollback put back. Its numbering starts past the rows it still has, so
 * the next event never reads as the entity's first.
 *
 * An expression inside the INSERT, so the read and the write are one statement: no other writer, and
 * no second event of the same operation, comes between them. Its place in the column list is
 * `entity_seq`'s, and `entitySeqParams` fill it.
 */
export const ENTITY_SEQ_SQL = `(SELECT COALESCE(
      (SELECT entity_seq + 1 FROM _substrat_outbox WHERE entity_type = ? AND entity_id = ? ORDER BY id DESC LIMIT 1),
      (SELECT COALESCE(MAX(entity_seq), 0) + COUNT(*) - COUNT(entity_seq) + 1
         FROM _substrat_outbox WHERE entity_type = ? AND entity_id = ?)))`;

/** What `ENTITY_SEQ_SQL` binds, in order. */
export const entitySeqParams = (entity: EntityRef): [string, string, string, string] => [
  entity.entityType,
  entity.entityId,
  entity.entityType,
  entity.entityId,
];
