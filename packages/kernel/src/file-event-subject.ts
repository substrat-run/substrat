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
 *    A column that does not hold an id (an address, say) is skipped, and when none holds one the next
 *    rule decides. An id is not told apart from a person's: a column holding an organisation's id is
 *    taken as it is.
 * 2. **For a removal, its upload's event**: the file's `attachment.added` on the same record, sought
 *    in a bounded window of the outbox's entity index (`uploadSubjectOf`). Its subject, else its actor
 *    when a person, else nobody; nobody too when it is not found. So a file on a customer's record
 *    stays the customer's when the record is deleted before the file is. Never the remover, who stands
 *    only in the envelope's actor, and never the payload's `createdBy`, which cannot tell a person from
 *    a connection.
 * 3. **For any other file event, the person its own payload names**: the uploader of an added file
 *    (`attachment.createdBy`), the minter of a minted or redeemed link (`mintedBy`), the revoker of a
 *    revoked one (`revokedBy`). Nothing else is looked up. It counts only when it is the person who
 *    made the call (a principal, staff included), so a connection's or a capability's id is never
 *    taken for a person.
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
  ATTACHMENT_DOWNLOAD_LINK_REVOKED,
  ATTACHMENT_REMOVED,
  ATTACHMENT_UPLOAD_LINK_REVOKED,
  dataSubjectId,
  type CheckSubject,
  type DomainEventInput,
} from '@substrat-run/contracts';
import { erasureColumnOf, erasureTableOf, FILE_EVENT_TYPES, type ModuleErasurePlan } from './module-erasure.js';
import type { ScopedSql } from './scope-host.js';
import { ulidFloor } from './ulid.js';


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

/**
 * How far before a file's `createdAt` the upload's own event is sought, and how many of the record's
 * events the seek reads at most. The two times come from different clocks: `createdAt` is read before
 * the bytes are written, the event's id is minted at the operation that records them (on the hosted
 * adapter in another isolate), floored at the scope's highest id, so it is later by the upload's
 * duration, and the margin takes in a skew between the two clocks. The row cap is what bounds the read.
 */
export const UPLOAD_SEEK_MARGIN_MS = 60_000;
export const UPLOAD_SEEK_ROWS = 256;

/**
 * Whose a removed file's upload was: its `attachment.added` event on the same record, sought in the
 * outbox's entity index from the id floor of the file's `createdAt` less the margin, ascending. At most
 * `UPLOAD_SEEK_ROWS` of the record's events are read, whatever they are, and the type and the file are
 * matched outside the read, so a record with nothing to find still costs the cap (from the record's
 * first event when `createdAt` is not a time). Found: the upload's subject, else its actor when that is
 * a person (an upload from before file events were classified), else nobody (a connection, a capability,
 * the system or another app). Not found: nobody, also when an erasure emptied the upload's payload,
 * which then no longer names the file. The payload's `createdBy` is never read: it can be a
 * connection's or a capability's id, and the payload cannot tell.
 */
function uploadSubjectOf(src: FileEventSubjectSource, event: DomainEventInput): string | null {
  const file = (event.payload as { attachment?: { id?: unknown; createdAt?: unknown } } | null)?.attachment;
  if (typeof file?.id !== 'string') return null;
  const at = typeof file.createdAt === 'string' ? Date.parse(file.createdAt) : NaN;
  const floor = Number.isFinite(at) ? ulidFloor(Math.max(0, at - UPLOAD_SEEK_MARGIN_MS)) : '';
  try {
    const rows = src.sql.query<{ type: string; pii_class: string; subject_id: string | null; actor: string | null; file: string | null }>(
      `SELECT type, pii_class, subject_id, actor, json_extract(payload, '$.attachment.id') AS file
         FROM _substrat_outbox
        WHERE entity_type = ? AND entity_id = ? AND id >= ?
        ORDER BY id LIMIT ?`,
      [event.entity.entityType, event.entity.entityId, floor, UPLOAD_SEEK_ROWS],
    );
    const added = rows.find((r) => r.type === ATTACHMENT_ADDED && r.file === file.id);
    if (!added) return null;
    if (added.pii_class !== 'none') return added.subject_id;
    return personActorOf(added.actor);
  } catch {
    return null;
  }
}

/** The stored actor when it is a person: a principal is its bare id, every other actor an object. */
function personActorOf(stored: string | null): string | null {
  if (stored === null) return null;
  let value: unknown = stored;
  try {
    value = JSON.parse(stored);
  } catch {
    // stored bare rather than as JSON text: read as it is
  }
  return typeof value === 'string' && dataSubjectId.safeParse(value).success ? value : null;
}

/** The person a file event's own payload names: an added file's uploader, or its link's minter or revoker. */
function payloadPersonOf(event: DomainEventInput): string | null {
  const p = event.payload as { attachment?: { createdBy?: unknown }; mintedBy?: unknown; revokedBy?: unknown } | null;
  const named =
    event.type === ATTACHMENT_ADDED
      ? p?.attachment?.createdBy
      : event.type === ATTACHMENT_UPLOAD_LINK_REVOKED || event.type === ATTACHMENT_DOWNLOAD_LINK_REVOKED
        ? p?.revokedBy
        : p?.mintedBy;
  return typeof named === 'string' ? named : null;
}

/**
 * A kernel-written event, classified when it is a file event that names a person (see the file
 * header); every other event, and a file event naming nobody, as it was given. An event already
 * classified is left as it is.
 */
export function fileEventClassified(src: FileEventSubjectSource, event: DomainEventInput, actingPerson: string | null): DomainEventInput {
  if (!FILE_EVENT_TYPES.includes(event.type) || event.piiClass !== 'none') return event;
  let subject = recordSubjectOf(src, event.entity);
  if (subject === null && event.type === ATTACHMENT_REMOVED) subject = uploadSubjectOf(src, event);
  else if (subject === null) {
    const named = payloadPersonOf(event);
    if (named !== null && named === actingPerson) subject = named;
  }
  if (subject === null) return event;
  const parsed = dataSubjectId.safeParse(subject);
  return parsed.success ? { ...event, piiClass: 'direct', subjectId: parsed.data } : event;
}
