/**
 * Whose personal data a kernel-written file event is, and so how it is classified.
 *
 * The events the kernel writes about a file (`attachment.added`, `attachment.removed`, an upload
 * link minted, redeemed or revoked, a download link minted or revoked) name the file and the record
 * it is on. They are written with a data subject when one can be named, so a subject erasure blanks
 * them and the lake seals them, as it does any classified event; with none they stay `none`.
 *
 * The subject, in order:
 *
 * 1. **The record's own declared subject**: the first non-null of the `subjects` columns its entity
 *    declares for erasure, in declaration order, read from the row the event's entity names, in the
 *    transaction that writes the event. A file about a person's record is theirs, whoever uploaded it.
 * 2. For `attachment.removed`, when the record names none (or is gone): **the subject its
 *    `attachment.added` event was written with**, so a file's removal is classified as its upload was.
 * 3. **The person who acted**, when the call was made by a person (a principal, staff included): the
 *    uploader, the remover, or the link's minter or revoker.
 * 4. Otherwise `none`: a connection, a module acting as the system or for a consumer, a capability or
 *    another app.
 *
 * Each event is classified at its own moment: a removal after its record is deleted finds no record
 * subject and goes on to rule 2. A record whose subject read fails (its table not migrated yet) names
 * nobody; the read never fails the write the event belongs to.
 *
 * One subject per event (kernel-design §13.1, limit 1): a record whose entity declares several subject
 * columns gives the first that holds a value, and the event is classified to that person only.
 */
import {
  ATTACHMENT_ADDED,
  ATTACHMENT_DOWNLOAD_LINK_MINTED,
  ATTACHMENT_DOWNLOAD_LINK_REVOKED,
  ATTACHMENT_REMOVED,
  ATTACHMENT_UPLOAD_LINK_MINTED,
  ATTACHMENT_UPLOAD_LINK_REDEEMED,
  ATTACHMENT_UPLOAD_LINK_REVOKED,
  dataSubjectId,
  type CheckSubject,
  type DomainEventInput,
} from '@substrat-run/contracts';
import { erasureColumnOf, erasureTableOf, type ModuleErasurePlan } from './module-erasure.js';
import type { ScopedSql } from './scope-host.js';

/** The kernel-written event types about a file, which `fileEventClassified` classifies. */
export const FILE_EVENT_TYPES: readonly string[] = [
  ATTACHMENT_ADDED,
  ATTACHMENT_REMOVED,
  ATTACHMENT_UPLOAD_LINK_MINTED,
  ATTACHMENT_UPLOAD_LINK_REDEEMED,
  ATTACHMENT_UPLOAD_LINK_REVOKED,
  ATTACHMENT_DOWNLOAD_LINK_MINTED,
  ATTACHMENT_DOWNLOAD_LINK_REVOKED,
];

/** What the classification reads: the scope's own tables, and the erasure plans the host registered. */
export interface FileEventSubjectSource {
  readonly sql: Pick<ScopedSql, 'query'>;
  /** Read only for a file event, so every other kernel event costs nothing. */
  readonly plans: () => readonly ModuleErasurePlan[];
}

/** The person who acted, when it was a person: a principal. Any other caller names nobody. */
export function actingPersonOf(subject: CheckSubject | undefined): string | null {
  return subject?.kind === 'principal' ? subject.id : null;
}

/** The record's own declared subject: the first non-null subject column of its row, or null. */
export function recordSubjectOf(src: FileEventSubjectSource, entity: { entityType: string; entityId: string }): string | null {
  for (const plan of src.plans()) {
    for (const declared of plan.declaration.entities) {
      if (declared.entityType !== entity.entityType) continue;
      if (declared.mode !== 'blank' && declared.mode !== 'delete') continue;
      const subjects = declared.subjects ?? [];
      const key = declared.primaryKey;
      if (subjects.length === 0 || key?.length !== 1) continue;
      const columns = subjects.map(erasureColumnOf);
      let row: Record<string, unknown> | undefined;
      try {
        [row] = src.sql.query<Record<string, unknown>>(
          `SELECT ${columns.join(', ')} FROM main.${erasureTableOf(declared)} WHERE ${erasureColumnOf(key[0]!)} = ? LIMIT 1`,
          [entity.entityId],
        );
      } catch {
        continue;
      }
      if (!row) continue;
      for (const column of subjects) {
        const value = row[column];
        if (typeof value === 'string' && dataSubjectId.safeParse(value).success) return value;
      }
    }
  }
  return null;
}

/** The subject the `attachment.added` event of one attachment was written with, or null. */
function addedSubjectOf(src: FileEventSubjectSource, entity: { entityType: string; entityId: string }, attachmentId: string): string | null {
  // The record's own events, on the outbox's entity index; the file's upload among them.
  const [row] = src.sql.query<{ subject_id: string | null }>(
    `SELECT subject_id FROM _substrat_outbox
      WHERE entity_type = ? AND entity_id = ? AND type = ? AND subject_id IS NOT NULL
        AND json_extract(payload, '$.attachment.id') = ?
      ORDER BY id DESC LIMIT 1`,
    [entity.entityType, entity.entityId, ATTACHMENT_ADDED, attachmentId],
  );
  return row?.subject_id ?? null;
}

const attachmentIdOf = (payload: unknown): string | null => {
  const attachment = (payload as { attachment?: { id?: unknown } } | null)?.attachment;
  return typeof attachment?.id === 'string' ? attachment.id : null;
};

/**
 * A kernel-written event, classified when it is a file event that names a person (see the file
 * header); every other event, and a file event naming nobody, as it was given. An event already
 * classified is left as it is.
 */
export function fileEventClassified(src: FileEventSubjectSource, event: DomainEventInput, actingPerson: string | null): DomainEventInput {
  if (!FILE_EVENT_TYPES.includes(event.type) || event.piiClass !== 'none') return event;
  let subject = recordSubjectOf(src, event.entity);
  if (subject === null && event.type === ATTACHMENT_REMOVED) {
    const id = attachmentIdOf(event.payload);
    if (id !== null) subject = addedSubjectOf(src, event.entity, id);
  }
  if (subject === null) subject = actingPerson;
  if (subject === null) return event;
  const parsed = dataSubjectId.safeParse(subject);
  return parsed.success ? { ...event, piiClass: 'direct', subjectId: parsed.data } : event;
}
