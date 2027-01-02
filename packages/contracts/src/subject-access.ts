/**
 * Subject access (GDPR Art. 15, D-74, `docs/rfc/subject-access.md`): what one scope holds about one
 * data subject, read through the same reach erasure writes through.
 *
 * This file is the read's page, the shape that crosses a Durable Object's RPC and a vertical's
 * `/internal` hop. The package a controller downloads is assembled from pages by the control
 * plane, which is also where masking and the audit happen.
 */
import { z } from 'zod';
import { piiClass, scopeHistoryEntry } from './events.js';
import { keptEntity, subjectErasureMode, undeclaredTables, unreachedEntity } from './subject-erasure.js';

/**
 * One event keyed to the subject, decoded as `readScopeHistory` decodes it, and whether an erasure
 * already took its payload.
 *
 * Wider than erasure on purpose: every outbox row with the subject's id, `piiClass: 'none'`
 * included, because access answers *whether* data about the person is processed at all. An
 * erased event keeps its envelope, which is what the person is owed: the fact that something
 * happened, without what was said.
 */
export const subjectEvent = scopeHistoryEntry.extend({
  /** The stored payload is NULL: an erasure took it (K-37). A payload that only failed to decode is not erased. */
  erased: z.boolean(),
});
export type SubjectEvent = z.infer<typeof subjectEvent>;

/** One declared entity's rows that are the subject's: whole rows, matched by the predicate erasure uses. */
export const subjectRecords = z.object({
  module: z.string().min(1),
  entityType: z.string().min(1),
  mode: subjectErasureMode.extract(['blank', 'delete']),
  /** The entity's subject columns, so a reader can tell the subject's id from another person's. */
  subjects: z.array(z.string().min(1)).min(1),
  /** The entity's erasable fields: the data categories this entity holds about a person. */
  erasable: z.array(z.string().min(1)),
  rows: z.array(z.record(z.string(), z.unknown())),
  /**
   * How the entity's rows are paged (#3303). `key`: by primary key, so a row written or deleted
   * between two pages repeats or skips no other row. `offset`: the manifest carries no key, and a
   * write between pages can shift the page boundary. Absent from a page an older kernel produced,
   * which paged every entity by offset.
   */
  paging: z.enum(['key', 'offset']).optional(),
});
export type SubjectRecords = z.infer<typeof subjectRecords>;

/**
 * A file event on one of the subject's own records that is not keyed to them: one written before file
 * events were classified (`piiClass: 'none'`), or one classified to another person a record names
 * first. Read whole, as an event keyed to the subject is: the record is theirs.
 */
export const subjectRecordFileEvent = subjectEvent.extend({
  via: z.literal('record'),
  /**
   * `file-name`: the event is classified to another person the record names, so the record is about
   * both, and its file name can be that person's data. The controller judges it before the package
   * reaches the subject (Art. 15(4)). Absent on an event no classification reached.
   */
  review: z.literal('file-name').optional(),
});

/**
 * A file event that names the subject (as the file's uploader, or a link's minter or revoker) on a
 * record not matched to them, and is not keyed to them. A record is not matched when it is another
 * person's, when its row is gone, or when its entity has no single-column key to match it by; in each
 * case it is treated as another person's (`onAnotherRecord`). Only the subject's own act and the file's own
 * facts: the event, its time, the subject's part in it, the file, and the record's TYPE. Never the
 * other record's id, its row, its other files or who else acted on it.
 */
export const subjectNamedFileEvent = z.object({
  via: z.literal('named'),
  id: z.string().min(1),
  type: z.string().min(1),
  occurredAt: z.string().min(1),
  /** The record's type only: its id is the other person's record, and is not shown. */
  entityType: z.string().min(1),
  onAnotherRecord: z.literal(true),
  /** What the subject did. */
  role: z.enum(['uploader', 'minter', 'revoker']),
  /** The file's own facts as the event recorded them; `attachmentId` only while the file is still held. */
  file: z.object({
    attachmentId: z.string().min(1).optional(),
    filename: z.string().optional(),
    contentType: z.string().optional(),
    size: z.number().optional(),
    sha256: z.string().optional(),
  }),
  piiClass,
  /**
   * `file-name`: the file name is data the subject gave, and it can also name the person whose record
   * it is on. The controller judges it before the package reaches the subject (Art. 15(4)).
   */
  review: z.literal('file-name').optional(),
});

export const subjectFileEvent = z.discriminatedUnion('via', [subjectRecordFileEvent, subjectNamedFileEvent]);
export type SubjectFileEvent = z.infer<typeof subjectFileEvent>;

/**
 * What a run holds and its entry does not show, named without content: `start-input` (what the run
 * was started with), `steps` (what its completed steps returned, or why one failed), `progress` (the
 * cursor of a run that is not done). Each is named only when the row holds it; erasure empties all
 * three.
 */
export const subjectRunHeld = z.enum(['start-input', 'steps', 'progress']);
export type SubjectRunHeld = z.infer<typeof subjectRunHeld>;

/** The fields a run shows in both kinds of entry. */
const subjectRunFacts = {
  id: z.string().min(1),
  /** The module that declared the job and the job's name: together, what the run was. */
  module: z.string().min(1),
  job: z.string().min(1),
  status: z.string().min(1),
  startedAt: z.string().min(1),
  endedAt: z.string().min(1).nullable(),
};

/**
 * A job or process run the subject is in, by `via`:
 *
 * - `subject`: the run's declared subject is them. It shows the app's own text as stored (`instance`,
 *   `result`, `lastError`, and the same in `ended`), which is free data the platform cannot read, so
 *   the entry is marked `review: 'run-output'`, and the package's handling note says what to remove.
 * - `started`: they started the run, which is about someone or something else. It says only what
 *   ran, when, and that they started it; none of the run's own text. A run they are both subject and
 *   starter of is listed once, as `subject`. An app as starter is not a person.
 */
export const subjectRun = z.discriminatedUnion('via', [
  z.object({
    via: z.literal('subject'),
    ...subjectRunFacts,
    /** The app's own key for what the run walks, as stored: free text, under the review mark. */
    instance: z.string().min(1),
    /** A `done` run's result as stored: the cursor its last pass committed. Absent otherwise. */
    result: z.unknown().optional(),
    /** Why the last pass failed, as stored: free text, under the review mark. */
    lastError: z.string().nullable(),
    /** An erasure of the subject emptied the run's payload, result and error: what is left is the row. */
    erased: z.boolean(),
    /**
     * `run-output`: the entry shows the app's own text (the instance, a result, an error, or an end
     * event carrying them), which can name another person. The controller judges it before the
     * package reaches the subject (Art. 15(4)).
     */
    review: z.literal('run-output').optional(),
    /** What the row holds and the entry does not show. Absent: nothing. */
    notShown: z.array(subjectRunHeld).optional(),
    /**
     * The run's `job.run-ended` event, when it is not keyed to the subject (written before runs were
     * classified, or keyed to another person): one keyed to the subject is in `events`, once. It is
     * listed even when the run's row is erased: an erasure empties the end events keyed to the subject, and
     * this one is not.
     */
    ended: subjectEvent.optional(),
  }),
  z.object({ via: z.literal('started'), ...subjectRunFacts }),
]);
export type SubjectRun = z.infer<typeof subjectRun>;

/**
 * A stored request about the subject (`_substrat_platform_requests`): a `send-email` or
 * `connect-link-send` intent whose payload's `subjectId` is theirs. A stored request with no
 * `subjectId` names nobody and cannot be found.
 *
 * The package never carries anything that signs someone in or acts for them, and what is decided is
 * read off what the row STORES, never its state:
 *
 * - `shown`: the message as stored, with every web address replaced by `[link withheld]`.
 * - `withheld`: the sender marked the mail as carrying a link or code that signs in or acts for
 *   someone (`clearOnSettle` or `expiresAt`) and the row still holds it, pending, settled or failed.
 * - `cleared`: the message was cleared when the request settled; the row keeps the envelope.
 * - `erased`: an erasure of the subject replaced the request with its tombstone.
 * - `html-only`: the row holds an HTML message and no text, which is not shown here.
 * - `unreadable`: held, but not in a shape this read can open; nothing of it is shown.
 */
/**
 * What a stored request holds and its entry does not show, named without content: `html` (the HTML
 * part of a mail), `attachments` (the files a mail sends, by id), `about` (the record a mail is about),
 * and for a connect link `return-address` (where the provider sends the person back) and `subject-ref`
 * (the app's own reference for the connection). Each is named only when the row holds it.
 */
export const subjectRequestHeld = z.enum(['html', 'attachments', 'about', 'return-address', 'subject-ref']);
export type SubjectRequestHeld = z.infer<typeof subjectRequestHeld>;

export const subjectStoredRequest = z.object({
  id: z.string().min(1),
  kind: z.enum(['send-email', 'connect-link-send']),
  status: z.string().min(1),
  attempts: z.number().int().nonnegative(),
  requestedAt: z.string().min(1),
  settledAt: z.string().min(1).nullable(),
  content: z.enum(['shown', 'withheld', 'cleared', 'erased', 'html-only', 'unreadable']),
  /**
   * The address the mail was for. `subjectId` says who the mail is about, not that the address is
   * theirs, so the entry's `review` covers it as it covers the message.
   */
  to: z.string().optional(),
  from: z.string().optional(),
  /** The sender's display name, its web addresses withheld. */
  fromName: z.string().optional(),
  /** The subject line and the message, their web addresses withheld; only when `content` is `shown`. */
  subject: z.string().optional(),
  text: z.string().optional(),
  /** Why the last attempt failed, as stored, its web addresses withheld. */
  lastError: z.string().nullable(),
  /** `connect-link-send`: the link the mail carried is never stored, so it is not in the package. */
  linkNotStored: z.literal(true).optional(),
  /** What the row holds and the entry does not show. Absent: nothing, or a row this read cannot open. */
  notShown: z.array(subjectRequestHeld).optional(),
  /**
   * `message`: the entry shows the app's own text (an address, a display name, the message or an
   * error), which can name or reach another person, or carry a code no address marks. The controller
   * judges the whole entry first. Absent on an entry that shows no free text.
   */
  review: z.literal('message').optional(),
});
export type SubjectStoredRequest = z.infer<typeof subjectStoredRequest>;

/**
 * How far one of the read's bounded walks got on this page. Each walk reads at most a host's number of
 * rows a page (`SUBJECT_SCAN_ROWS_DEFAULT`), whatever they hold, so a page with few or no entries is
 * not the end: only `done` is. The limit is per walk: a page on which one walk ends and the next
 * starts can read up to twice it, less one.
 *
 * `rowsRead` counts the outbox rows read, and each of the subject's records found as one row. It
 * does not count the rows passed over to find the subject's next record: where the subject column has
 * no index, that seek reads every row between two of theirs, as the records source does.
 *
 * - `record-files`: the subject's records, each asked for its file events. `reached` is the record
 *   type the walk was in when the page ended. `unkeyed` names the record types of which the subject
 *   has rows and whose file events the walk did not read: they have no single-column key to match an
 *   event's record id by. The records source lists their rows all the same.
 * - `named-files`: every file event in the scope, oldest first per type, matched against the subject.
 *   `reached` is the event type, and `reachedAt` the time of the last event read.
 * - `runs`: every job and process run in the scope, in the order they were written, matched against
 *   the subject's id as their declared subject. `reachedAt` is the start time of the last run read.
 * - `requests`: every stored request in the scope, by id, of which the mail kinds are matched against
 *   the subject's id. Every row read counts, whatever its kind. `reachedAt` is the request time of the
 *   last row read.
 */
export const subjectScan = z.object({
  source: z.enum(['record-files', 'named-files', 'runs', 'requests']),
  rowsRead: z.number().int().nonnegative(),
  done: z.boolean(),
  reached: z.string().min(1).optional(),
  reachedAt: z.string().min(1).optional(),
  unkeyed: z.array(z.string().min(1)).optional(),
});
export type SubjectScan = z.infer<typeof subjectScan>;

/**
 * The rows one bounded walk reads at most on a page, unless the host is given another number. Measured
 * in workerd: a page of 2000 file events takes a few milliseconds, so the cost of a walk is its pages
 * (each a round trip and an access-log row), not its reads.
 */
export const SUBJECT_SCAN_ROWS_DEFAULT = 2000;

/** An entity a module says it keeps people in, and whether this read looks for the person there: `read` false is not in the copy. */
export const accessKept = keptEntity.extend({ read: z.boolean() });
export type AccessKept = z.infer<typeof accessKept>;

/**
 * One page of `readSubject`. Each source is walked in turn, the events first, then each declared
 * entity, then the file events on the person's records and the file events naming them, then the
 * runs they are in, then the stored requests about them, until the
 * page's budget is spent; `nextCursor` resumes where it stopped and is null once every source is
 * exhausted. Opaque to the caller, and a cursor an earlier version issued still resumes.
 *
 * `unreachedEntities` is the list a shred receipt names (an entity with erasable fields and no
 * subject link). `hookEntities` are the entities erasure reaches only through a module's
 * `onSubjectErased` hook, which access has no read-only twin for yet: unreached for access, and
 * named so the package says so. Both are the same on every page.
 */
export const subjectReadPage = z.object({
  events: z.array(subjectEvent),
  records: z.array(subjectRecords),
  unreachedEntities: z.array(unreachedEntity),
  hookEntities: z.array(unreachedEntity),
  /** The modules that keep tables and declare no erasure, by id: no row of theirs was looked at. Absent: none, or an older kernel's page. */
  undeclared: z.array(z.string().min(1)).optional(),
  /** The tables a module declares nothing about, by module, and whether one place read did not say (`undeclaredTablesPartly`): no row was looked at. Absent: an older kernel's page. */
  undeclaredTables: undeclaredTables.optional(),
  undeclaredTablesPartly: z.literal(true).optional(),
  /** What a module says it keeps of a person after an erasure, each with its reason. Absent: none, or not said. */
  kept: z.array(accessKept).optional(),
  /**
   * File events that are the subject's and not keyed to them: on their records (`via: 'record'`), or
   * naming them on a record not matched to them (`via: 'named'`). Read after the records. Absent from a
   * page an older kernel produced, which did not read them.
   */
  fileEvents: z.array(subjectFileEvent).optional(),
  /** The runs the subject is in: as declared subject or as starter. Read after the file events. Absent from a page an older kernel produced. */
  runs: z.array(subjectRun).optional(),
  /** The stored requests about the subject. Read after the runs. Absent from a page an older kernel produced. */
  requests: z.array(subjectStoredRequest).optional(),
  /** How far each bounded walk this page touched got. Absent when it touched none. */
  scans: z.array(subjectScan).optional(),
  nextCursor: z.string().min(1).nullable(),
});
export type SubjectReadPage = z.infer<typeof subjectReadPage>;

/** What a page carries to the package: its events, rows, file events, runs and stored requests. The access log counts these. */
export function subjectReadPageCount(page: SubjectReadPage): number {
  return (
    page.events.length +
    page.records.reduce((n, r) => n + r.rows.length, 0) +
    (page.fileEvents?.length ?? 0) +
    (page.runs?.length ?? 0) +
    (page.requests?.length ?? 0)
  );
}

/**
 * What the file walks did not search: where a bounded walk stopped when a request's limit on walk pages
 * was reached (the walk, and the record type or the event type and time it had reached; what lies past
 * it), or, with `unkeyed`, a record type of the subject's whose file events were not read because it
 * has no single-column key.
 */
export const subjectNotSearched = subjectScan
  .pick({ source: true, reached: true, reachedAt: true })
  .extend({ unkeyed: z.literal(true).optional() });
export type SubjectNotSearched = z.infer<typeof subjectNotSearched>;

/** What a caller may ask of one page: where to resume, and how many items at most. */
export interface SubjectReadRequest {
  readonly cursor?: string;
  readonly limit?: number;
}

/** The default and the ceiling of a `readSubject` page, in events plus rows. */
export const SUBJECT_READ_PAGE_DEFAULT = 200;
export const SUBJECT_READ_PAGE_MAX = 1000;

/**
 * What a controller sends to ask for one subject's package (D-74): a reference for the request
 * and their word that they checked who asked (Art. 12(6) leaves that check to them).
 *
 * The reference lands in the admin log, which is never swept, so it is held to a short line: a
 * ticket number or a date, never the person's name (the form says so).
 */
export const subjectAccessBody = z
  .object({
    reference: z.string().trim().min(1).max(80).regex(/^[^\r\n]*$/, 'one line'),
    requesterVerified: z.literal(true),
  })
  .strict();
export type SubjectAccessBody = z.infer<typeof subjectAccessBody>;

/** One entity's line on an access receipt: how many of the subject's rows the package carries. */
export const accessedEntityCount = z.object({
  module: z.string().min(1),
  entityType: z.string().min(1),
  rows: z.number().int().nonnegative(),
});

/**
 * What a subject access request did (D-74), kept as the admin log's `after`: counts, the request's
 * reference and the identity confirmation, never content. An admin log that kept a copy of what a
 * person was sent would be a second copy of that person. It is what lets a controller prove they
 * answered, when, and (through the row's `onBehalfOf`) who on their team did it.
 */
export const subjectAccessReceipt = z.object({
  subjectId: z.string().min(1),
  generatedAt: z.string().min(1),
  reference: z.string().min(1),
  requesterVerified: z.literal(true),
  jurisdiction: z.string().min(1),
  /** The scope is pinned tighter than `global`, and this route hands its data out anyway (D-74). */
  residencyExempt: z.boolean(),
  events: z.number().int().nonnegative(),
  erasedEvents: z.number().int().nonnegative(),
  /** The file events the package carries that are the subject's and not keyed to them. Absent from a receipt written before they were read. */
  fileEvents: z.number().int().nonnegative().optional(),
  /** The runs the package carries that the subject is in, either way. Absent from a receipt written before they were read. */
  runs: z.number().int().nonnegative().optional(),
  /** The stored requests about the subject the package carries. Absent from a receipt written before they were read. */
  requests: z.number().int().nonnegative().optional(),
  records: z.array(accessedEntityCount),
  /** The scope stores read. Empty: a scope with a store is refused until a driver can answer. */
  stores: z.array(z.object({ binding: z.string().min(1), rows: z.number().int().nonnegative() })),
  unreachedEntities: z.array(unreachedEntity),
  hookEntities: z.array(unreachedEntity),
  /** The modules that do not declare which of their records are a person's, so none of theirs is in the package. Absent: none, or not said yet. */
  undeclared: z.array(z.string().min(1)).optional(),
  /** The tables a module declares nothing about, by module, and whether one place read did not say (`undeclaredTablesPartly`): no row was looked at. Absent: no place read said. */
  undeclaredTables: undeclaredTables.optional(),
  undeclaredTablesPartly: z.literal(true).optional(),
  /** What a module says it keeps of a person after an erasure, each with its reason. Absent: none, or not said. */
  kept: z.array(accessKept).optional(),
  /** Where the bounded walks stopped, when the request's limit on walk pages was reached. Absent: they ran to the end. */
  notSearched: z.array(subjectNotSearched).optional(),
  recipients: z.literal('not-available'),
});
export type SubjectAccessReceipt = z.infer<typeof subjectAccessReceipt>;
