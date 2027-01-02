/**
 * Subject access (GDPR Art. 15, D-74): one page of what a scope holds about one data subject.
 *
 * **It reads exactly what erasure writes, through the same plan.** The declared entities come from
 * the `ModuleErasurePlan`s erasure runs, and each one's rows are matched by `subjectMatchOf`, the
 * predicate `eraseSubjectFromModules` blanks and deletes by. A subject column a model adds reaches
 * both, and the parity contract test (`subjectAccessContractSuite`) holds the two to the same
 * counts.
 *
 * **The event read is wider than erasure's**: every outbox row with the subject's id, `piiClass:
 * 'none'` included, and an erased event as its envelope with `erased: true` (`readSubjectEvents`).
 *
 * **It writes nothing and runs no module code.** A `custom` entity is reached by erasure only
 * through the module's `onSubjectErased` hook, which can write; access does not call it, so those
 * entities are named in `hookEntities` instead, unreached for access until a read-only twin exists
 * (P3 of the RFC).
 *
 * Paging: each source is walked in turn, events first and then each declared entity in
 * registration order, until the page's budget of events plus rows is spent. The cursor names the
 * source and where in it to resume. The pages of one request are separate reads (a separate RPC on
 * a Durable Object), so the scope can change between them, and both sources resume by key: events
 * after the last outbox id, an entity's rows after the last primary key in key order (#3303). A row
 * written or deleted between two pages then repeats or skips no other row. A manifest derived
 * before the erasure declaration carried the key has none to seek on; its rows are paged by offset
 * in scan order, and each listing says which (`paging`), so the package can state it.
 */
import {
  ATTACHMENT_ADDED,
  ATTACHMENT_DOWNLOAD_LINK_REVOKED,
  ATTACHMENT_REMOVED,
  ATTACHMENT_UPLOAD_LINK_REDEEMED,
  ATTACHMENT_UPLOAD_LINK_REVOKED,
  JOB_RUN_ENDED,
  JOB_RUN_ENTITY_TYPE,
  SUBJECT_READ_PAGE_DEFAULT,
  SUBJECT_READ_PAGE_MAX,
  SUBJECT_SCAN_ROWS_DEFAULT,
  substratError,
  type SubjectEvent,
  type SubjectFileEvent,
  type SubjectScan,
  type SubjectReadPage,
  type SubjectReadRequest,
  type SubjectRecords,
  type SubjectRun,
  type SubjectStoredRequest,
  type SubjectRunHeld,
  type UnreachedEntity,
} from '@substrat-run/contracts';
import { base64UrlToBytes, bytesToBase64Url } from '@substrat-run/contracts/scope-store-envelope';
import { erasureColumnOf, erasureTableOf, FILE_EVENT_TYPES, keptOf, subjectMatchOf, undeclaredOf, undeclaredTablesOf, type ModuleErasurePlan } from './module-erasure.js';
import { isAppStarter } from './process.js';
import type { ScopedSql } from './scope-host.js';
import { isRedactedPayloadText } from './subject-redaction.js';
import { readRequests, requestsCursor, REQUESTS_CURSOR } from './subject-requests.js';
import { readSubjectEvents, SUBJECT_EVENT_COLUMNS, subjectEventOfRow, type SubjectEventRow } from './timeline.js';

/** Where an entity's rows resume: after a primary key, or after `offset` rows in scan order. */
type RowPosition = { key: readonly KeyValue[] } | { offset: number };
type KeyValue = string | number;

/**
 * Where a page resumes: in the events after an id; in the `entity`th declared entity at `at` (its start
 * when absent); in the file events of the `entity`th entity's records, after record `key` or, with
 * `after`, inside that record after the outbox id `after` (`RECORD_START` before its first); or in the
 * scope's file events of the `type`th type after the event at `at` (occurred_at, rowid; for one package only).
 */
type SubjectCursor =
  | { source: 'events'; after?: string }
  | { source: 'records'; entity: number; at?: RowPosition }
  | { source: 'record-files'; entity: number; key?: KeyValue[]; after?: string }
  | { source: 'named-files'; type: number; at?: [string, number] }
  | { source: 'runs'; after: number }
  | { source: 'requests'; after: string };

/** The `after` of a record whose file events are not read yet: below every outbox id. */
const RECORD_START = '0';

// Web-standard globals the kernel's lib does not declare (as in `sweep-budget.ts`).
declare const TextDecoder: new () => { decode(input: Uint8Array): string };
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

const EVENTS_CURSOR = /^e:(.+)$/;
const OFFSET_CURSOR = /^r:(\d{1,6}):(\d{1,9})$/;
const KEY_CURSOR = /^r:(\d{1,6}):k:([A-Za-z0-9_-]{1,4096})$/;
const RECORD_FILES_CURSOR = /^a:(\d{1,6})(?::k:([A-Za-z0-9_-]{1,4096})(?::e:([0-9A-Z]{1,26}))?)?$/;
const NAMED_FILES_CURSOR = /^b:(\d{1,2})(?::([A-Za-z0-9_-]{1,1024}))?$/;
const RUNS_CURSOR = /^c:(\d{1,16})$/;

const notACursor = () =>
  substratError('validation_failed', 'readSubject: not a cursor this read issued', { reason: 'subject_cursor' });

function parseKey(encoded: string): KeyValue[] {
  const bytes = base64UrlToBytes(encoded);
  let key: unknown;
  try {
    key = bytes && JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw notACursor();
  }
  if (!Array.isArray(key) || key.length === 0 || !key.every((v) => typeof v === 'string' || Number.isFinite(v))) {
    throw notACursor();
  }
  return key as KeyValue[];
}

function parseCursor(cursor: string | undefined): SubjectCursor {
  if (cursor === undefined) return { source: 'events' };
  const events = EVENTS_CURSOR.exec(cursor);
  if (events) return { source: 'events', after: events[1]! };
  const offset = OFFSET_CURSOR.exec(cursor);
  if (offset) {
    // Offset 0 is the entity's start, whichever way the entity is then paged.
    const n = Number(offset[2]);
    return { source: 'records', entity: Number(offset[1]), ...(n > 0 ? { at: { offset: n } } : {}) };
  }
  const keyed = KEY_CURSOR.exec(cursor);
  if (keyed) return { source: 'records', entity: Number(keyed[1]), at: { key: parseKey(keyed[2]!) } };
  const files = RECORD_FILES_CURSOR.exec(cursor);
  if (files) {
    return {
      source: 'record-files',
      entity: Number(files[1]),
      ...(files[2] ? { key: parseKey(files[2]) } : {}),
      ...(files[3] ? { after: files[3] } : {}),
    };
  }
  const named = NAMED_FILES_CURSOR.exec(cursor);
  if (named) {
    const type = Number(named[1]);
    if (type > FILE_EVENT_TYPES.length) throw notACursor();
    if (!named[2]) return { source: 'named-files', type };
    const at = parseKey(named[2]);
    if (at.length !== 2 || typeof at[0] !== 'string' || !Number.isSafeInteger(at[1])) throw notACursor();
    return { source: 'named-files', type, at: at as [string, number] };
  }
  const runs = RUNS_CURSOR.exec(cursor);
  if (runs) {
    const after = Number(runs[1]);
    if (!Number.isSafeInteger(after)) throw notACursor();
    return { source: 'runs', after };
  }
  const requests = REQUESTS_CURSOR.exec(cursor);
  if (requests) return { source: 'requests', after: requests[1] ?? '' };
  throw notACursor();
}

const encodeKey = (key: readonly KeyValue[]): string => bytesToBase64Url(new TextEncoder().encode(JSON.stringify(key)));

const recordFilesCursor = (entity: number, key?: readonly KeyValue[], after?: string): string =>
  key === undefined ? `a:${entity}` : `a:${entity}:k:${encodeKey(key)}${after === undefined ? '' : `:e:${after}`}`;

const namedFilesCursor = (type: number, at?: readonly [string, number]): string =>
  at === undefined ? `b:${type}` : `b:${type}:${encodeKey(at)}`;

/** After the run at `rowid` (0: before the first). A rowid is renumbered by a restore: for one package only. */
const runsCursor = (after: number): string => `c:${after}`;

const recordsCursor = (entity: number, at: RowPosition): string =>
  'offset' in at
    ? `r:${entity}:${at.offset}`
    : `r:${entity}:k:${bytesToBase64Url(new TextEncoder().encode(JSON.stringify(at.key)))}`;

/**
 * The key a cursor carries: the last row's primary key values. Only text and finite numbers round
 * trip through the cursor's JSON exactly; any other key value (a blob, a NULL) is refused here rather
 * than resumed from a different place.
 */
function keyOf(entityType: string, row: Record<string, unknown>, primaryKey: readonly string[]): KeyValue[] {
  return primaryKey.map((column) => {
    const v = row[column];
    if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) return v;
    throw substratError('internal', `readSubject: ${entityType}.${column} holds a primary key value a cursor cannot carry`);
  });
}

/** The declared entities access reads, in the order a cursor numbers them. */
function readableEntities(plans: readonly ModuleErasurePlan[]) {
  return plans.flatMap((plan) =>
    plan.declaration.entities
      .filter((e) => e.mode === 'blank' || e.mode === 'delete')
      .map((entity) => ({ moduleId: plan.moduleId, entity })),
  );
}

/** What a page says about the entities it cannot read: the same on every page. */
function unreachedOf(plans: readonly ModuleErasurePlan[]): Pick<SubjectReadPage, 'unreachedEntities' | 'hookEntities' | 'undeclared' | 'undeclaredTables' | 'kept'> {
  const unreachedEntities: UnreachedEntity[] = [];
  const hookEntities: UnreachedEntity[] = [];
  for (const plan of plans) {
    for (const entity of plan.declaration.entities) {
      if (entity.mode === 'unreached') unreachedEntities.push({ module: plan.moduleId, entityType: entity.entityType });
      if (entity.mode === 'custom') hookEntities.push({ module: plan.moduleId, entityType: entity.entityType });
    }
  }
  const undeclared = undeclaredOf(plans);
  const readable = new Set(readableEntities(plans).map((e) => JSON.stringify([e.moduleId, e.entity.entityType])));
  const kept = keptOf(plans).map((e) => ({ ...e, read: readable.has(JSON.stringify([e.module, e.entityType])) }));
  return { unreachedEntities, hookEntities, ...(undeclared.length > 0 ? { undeclared } : {}), undeclaredTables: undeclaredTablesOf(plans), ...(kept.length > 0 ? { kept } : {}) };
}

/** The entity a file event's record is an instance of, when it is declared with a single-column key. */
function keyedEntityOf(entities: ReturnType<typeof readableEntities>, entityType: string) {
  return entities.find(({ entity }) => entity.entityType === entityType && entity.primaryKey?.length === 1)?.entity;
}

/**
 * (a) The file events on the subject's own records that are not keyed to them. The subject's rows are
 * walked in key order, one at a time, and each record's events in id order on the outbox's entity index;
 * the type and the subject are matched outside each read, so the records and events read, whatever they
 * hold, are what the walk counts against `scanRows`. An entity with no single-column key is not walked:
 * its rows cannot be matched to an event's entity id. Where the subject has a row of one, the scan names
 * its type (`unkeyed`), so the package says its file events were not read.
 */
function readRecordFiles(
  sql: Pick<ScopedSql, 'query'>,
  entities: ReturnType<typeof readableEntities>,
  subjectId: string,
  from: Extract<SubjectCursor, { source: 'record-files' }>,
  budget: number,
  scanRows: number,
): { entries: SubjectFileEvent[]; scan: SubjectScan; next: string | null } {
  const entries: SubjectFileEvent[] = [];
  let rowsRead = 0;
  let { entity: index, key, after } = from;
  let reached: string | undefined;
  // The subject's record types passed over on this page: no single-column key, so not walked.
  const unkeyed: string[] = [];
  const passed = () => (unkeyed.length ? { unkeyed } : {});
  const stop = () => ({
    entries,
    scan: { source: 'record-files' as const, rowsRead, done: false, ...(reached ? { reached } : {}), ...passed() },
    next: recordFilesCursor(index, key, after),
  });
  if (after !== undefined && key === undefined) throw notACursor();
  while (index < entities.length) {
    const { entity } = entities[index]!;
    const primaryKey = entity.primaryKey;
    if (primaryKey?.length !== 1) {
      if (key !== undefined) throw notACursor();
      // Said, never silent: the subject's records of this type have file events nobody read.
      const { where, params } = subjectMatchOf(entity, subjectId);
      if (sql.query(`SELECT 1 FROM main.${erasureTableOf(entity)} WHERE ${where} LIMIT 1`, params).length > 0) {
        unkeyed.push(entity.entityType);
      }
      index += 1;
      continue;
    }
    reached = entity.entityType;
    if (key !== undefined && key.length !== 1) throw notACursor();
    if (key !== undefined && after !== undefined) {
      // The record in hand: its events after `after`, at most what the walk may still read.
      const id = String(key[0]);
      for (;;) {
        if (budget === 0 || rowsRead >= scanRows) return stop();
        const room = scanRows - rowsRead;
        const rows: (SubjectEventRow & { subject_id: string | null })[] = sql.query(
          `SELECT ${SUBJECT_EVENT_COLUMNS} FROM _substrat_outbox
            WHERE entity_type = ? AND entity_id = ? AND id > ? ORDER BY id LIMIT ?`,
          [entity.entityType, id, after as string, room],
        );
        rowsRead += rows.length;
        for (const row of rows) {
          after = row.id;
          if (!FILE_EVENT_TYPES.includes(row.type) || row.subject_id === subjectId) continue;
          // Classified to another person the record names: the record is about both, and the file
          // name can be theirs, so it is marked for the controller as a named entry's is.
          const event = subjectEventOfRow(row);
          const named =
            row.subject_id !== null &&
            event.payload !== null &&
            typeof event.payload === 'object' &&
            fileFactsOf(row.type, event.payload as Record<string, unknown>).filename !== undefined;
          entries.push({ ...event, via: 'record', ...(named ? { review: 'file-name' as const } : {}) });
          budget -= 1;
          if (budget === 0 && row !== rows[rows.length - 1]) return stop();
        }
        if (rows.length < room) break;
      }
      after = undefined;
    }
    if (budget === 0 || rowsRead >= scanRows) return stop();
    const column = erasureColumnOf(primaryKey[0]!);
    const { where, params } = subjectMatchOf(entity, subjectId);
    const [row] = sql.query<Record<string, unknown>>(
      `SELECT ${column} AS k FROM main.${erasureTableOf(entity)} WHERE ${where}${key === undefined ? '' : ` AND ${column} > ?`} ORDER BY ${column} LIMIT 1`,
      [...params, ...(key ?? [])],
    );
    if (!row) {
      index += 1;
      key = undefined;
      continue;
    }
    rowsRead += 1;
    key = keyOf(entity.entityType, { k: row['k'] }, ['k']);
    after = RECORD_START;
  }
  return { entries, scan: { source: 'record-files', rowsRead, done: true, ...passed() }, next: null };
}

/** The subject's part in a file event, read off its payload: uploader, minter or revoker. */
function roleOf(type: string, payload: Record<string, unknown>, subjectId: string): 'uploader' | 'minter' | 'revoker' | null {
  if (type === ATTACHMENT_ADDED || type === ATTACHMENT_REMOVED) {
    const file = payload['attachment'] as { createdBy?: unknown } | undefined;
    return file?.createdBy === subjectId ? 'uploader' : null;
  }
  if (type === ATTACHMENT_UPLOAD_LINK_REVOKED || type === ATTACHMENT_DOWNLOAD_LINK_REVOKED) {
    return payload['revokedBy'] === subjectId ? 'revoker' : null;
  }
  return payload['mintedBy'] === subjectId ? 'minter' : null;
}

/** The file's own facts in a file event's payload, never the record it is on. */
function fileFactsOf(type: string, payload: Record<string, unknown>) {
  const pick = (from: Record<string, unknown> | undefined) => {
    const out: { attachmentId?: string; filename?: string; contentType?: string; size?: number; sha256?: string } = {};
    if (!from) return out;
    if (typeof from['id'] === 'string') out.attachmentId = from['id'];
    if (typeof from['attachmentId'] === 'string') out.attachmentId = from['attachmentId'];
    if (typeof from['filename'] === 'string') out.filename = from['filename'];
    if (typeof from['contentType'] === 'string') out.contentType = from['contentType'];
    if (typeof from['size'] === 'number') out.size = from['size'];
    if (typeof from['sha256'] === 'string') out.sha256 = from['sha256'];
    return out;
  };
  return type === ATTACHMENT_ADDED || type === ATTACHMENT_REMOVED
    ? pick(payload['attachment'] as Record<string, unknown> | undefined)
    : type === ATTACHMENT_UPLOAD_LINK_REDEEMED
      ? pick(payload)
      : pick({ attachmentId: payload['attachmentId'], filename: payload['filename'] });
}

/**
 * (b) The file events that name the subject as uploader, minter or revoker and are not keyed to them,
 * on a record not matched to them (one that is, (a) lists): a record whose row is gone, or whose entity
 * has no single-column key, cannot be matched, so it is listed here. An event whose payload an erasure
 * emptied no longer names anybody and is not found, also when it was
 * keyed to another person. No index finds them: the id is in the payload. So the scope's file events
 * are walked type by type on `_substrat_outbox_type_at (type, occurred_at)`, oldest first, at most
 * `scanRows` rows a page whatever they hold, and matched outside the read. That index is what keeps
 * this walk a seek: dropping it turns every page into a scan of the outbox.
 *
 * The walk resumes after `(occurred_at, rowid)`, which the index carries, so a page is one seek and
 * no sort, however many events share one time (one invocation writes them all at its `ctx.now()`).
 * A rowid is renumbered by a restore, so the cursor is for one package only: it is not kept, and a
 * scope replaced while a package is read gives a mixed package whatever key the walk resumes by.
 */
function readNamedFiles(
  sql: Pick<ScopedSql, 'query'>,
  entities: ReturnType<typeof readableEntities>,
  subjectId: string,
  from: Extract<SubjectCursor, { source: 'named-files' }>,
  budget: number,
  scanRows: number,
): { entries: SubjectFileEvent[]; scan: SubjectScan; next: string | null } {
  const entries: SubjectFileEvent[] = [];
  let rowsRead = 0;
  let { type: index, at } = from;
  const scanned = (done: boolean): SubjectScan => ({
    source: 'named-files',
    rowsRead,
    done,
    ...(!done && index < FILE_EVENT_TYPES.length ? { reached: FILE_EVENT_TYPES[index]! } : {}),
    ...(!done && at ? { reachedAt: at[0] } : {}),
  });
  const theirs = (entityType: string, entityId: string): boolean => {
    const entity = keyedEntityOf(entities, entityType);
    if (!entity) return false;
    const { where, params } = subjectMatchOf(entity, subjectId);
    return sql.query(
      `SELECT 1 FROM main.${erasureTableOf(entity)} WHERE ${erasureColumnOf(entity.primaryKey![0]!)} = ? AND ${where} LIMIT 1`,
      [entityId, ...params],
    ).length > 0;
  };
  const held = (attachmentId: string) =>
    sql.query('SELECT 1 FROM _substrat_attachments WHERE id = ? LIMIT 1', [attachmentId]).length > 0;
  while (index < FILE_EVENT_TYPES.length) {
    if (budget === 0 || rowsRead >= scanRows) return { entries, scan: scanned(false), next: namedFilesCursor(index, at) };
    const type = FILE_EVENT_TYPES[index]!;
    const room = scanRows - rowsRead;
    const rows = sql.query<{ rid: number; id: string; occurred_at: string; entity_type: string; entity_id: string; pii_class: string; subject_id: string | null; payload: string | null }>(
      `SELECT rowid AS rid, id, occurred_at, entity_type, entity_id, pii_class, subject_id, payload FROM _substrat_outbox
        WHERE type = ?${at ? ' AND (occurred_at, rowid) > (?, ?)' : ''}
        ORDER BY occurred_at, rowid LIMIT ?`,
      at ? [type, at[0], at[1], room] : [type, room],
    );
    rowsRead += rows.length;
    for (const row of rows) {
      at = [row.occurred_at, row.rid];
      if (row.subject_id === subjectId || row.payload === null) continue;
      let payload: unknown;
      try {
        payload = JSON.parse(row.payload);
      } catch {
        continue;
      }
      if (payload === null || typeof payload !== 'object') continue;
      const role = roleOf(type, payload as Record<string, unknown>, subjectId);
      if (role === null || theirs(row.entity_type, row.entity_id)) continue;
      const file = fileFactsOf(type, payload as Record<string, unknown>);
      if (file.attachmentId !== undefined && !held(file.attachmentId)) delete file.attachmentId;
      entries.push({
        via: 'named',
        id: row.id,
        type,
        occurredAt: row.occurred_at,
        entityType: row.entity_type,
        onAnotherRecord: true,
        role,
        file,
        piiClass: row.pii_class as SubjectFileEvent['piiClass'],
        ...(file.filename ? { review: 'file-name' as const } : {}),
      });
      budget -= 1;
      if (budget === 0 && row !== rows[rows.length - 1]) return { entries, scan: scanned(false), next: namedFilesCursor(index, at) };
    }
    if (rows.length < room) {
      index += 1;
      at = undefined;
    }
  }
  return { entries, scan: scanned(true), next: null };
}

/**
 * (c) The job and process runs the subject is in: those whose declared subject is them
 * (`_substrat_job_runs.subject_id`, which erasure redacts by), and those they started
 * (`started_by`, which erasure clears). No index finds either: the table is indexed for the drive,
 * not by person. So the scope's runs are walked by rowid, at most `scanRows` a page, reading only the
 * id, subject and starter of each, and a run that matches is then read by its rowid. A declared
 * subject wins: a run they are both subject and starter of is listed once, as `subject`. An app as
 * starter (`isAppStarter`) is not a person. The cursor is the last rowid read: a restore renumbers
 * rowids, so it is for one package only.
 */
function readRuns(
  sql: Pick<ScopedSql, 'query'>,
  subjectId: string,
  from: Extract<SubjectCursor, { source: 'runs' }>,
  budget: number,
  scanRows: number,
): { entries: SubjectRun[]; scan: SubjectScan; next: string | null } {
  const entries: SubjectRun[] = [];
  let rowsRead = 0;
  let after = from.after;
  let reachedAt: string | undefined;
  const stop = (): { entries: SubjectRun[]; scan: SubjectScan; next: string | null } => ({
    entries,
    scan: { source: 'runs', rowsRead, done: false, ...(reachedAt ? { reachedAt } : {}) },
    next: runsCursor(after),
  });
  for (;;) {
    if (budget === 0 || rowsRead >= scanRows) return stop();
    const room = scanRows - rowsRead;
    const rows = sql.query<{ rid: number; subject_id: string | null; started_by: string | null; started_at: string }>(
      'SELECT rowid AS rid, subject_id, started_by, started_at FROM _substrat_job_runs WHERE rowid > ? ORDER BY rowid LIMIT ?',
      [after, room],
    );
    rowsRead += rows.length;
    for (const row of rows) {
      after = row.rid;
      reachedAt = row.started_at;
      if (row.subject_id === subjectId) entries.push(runOf(sql, subjectId, row.rid));
      else if (row.started_by === subjectId && !isAppStarter(row.started_by)) entries.push(startedRunOf(sql, row.rid));
      else continue;
      budget -= 1;
      if (budget === 0 && row !== rows[rows.length - 1]) return stop();
    }
    if (rows.length < room) return { entries, scan: { source: 'runs', rowsRead, done: true }, next: null };
  }
}

/**
 * A run whose declared subject is the subject, read by its rowid, with its end event when no other
 * source lists it. It shows the app's own text as stored (the instance, a result, an error, the same
 * in that end event), so it is marked for review whenever it shows any; what the row holds and the
 * entry does not show (the start input, the steps, a running run's progress) is named, not shown.
 */
function runOf(sql: Pick<ScopedSql, 'query'>, subjectId: string, rid: number): SubjectRun {
  const [run] = sql.query<{
    id: string; module_id: string; job: string; instance: string; status: string; payload: string;
    cursor: string | null; last_error: string | null; started_at: string; ended_at: string | null;
  }>(
    'SELECT id, module_id, job, instance, status, payload, cursor, last_error, started_at, ended_at FROM _substrat_job_runs WHERE rowid = ?',
    [rid],
  );
  const erased = isRedactedPayloadText(run!.payload, subjectId);
  let result: unknown;
  if (!erased && run!.status === 'done' && run!.cursor !== null) {
    try {
      result = JSON.parse(run!.cursor);
    } catch {
      result = run!.cursor;
    }
  }
  const lastError = erased ? null : run!.last_error;
  // An erasure empties all three, so an erased run holds none of them.
  const notShown: SubjectRunHeld[] = [];
  if (!erased) {
    notShown.push('start-input');
    const [step] = sql.query<{ held: number }>(
      'SELECT 1 AS held FROM _substrat_job_steps WHERE run_id = ? AND (result IS NOT NULL OR last_error IS NOT NULL) LIMIT 1',
      [run!.id],
    );
    if (step) notShown.push('steps');
    if (run!.status !== 'done' && run!.cursor !== null) notShown.push('progress');
  }
  // `+type`: the type is a filter, never the index. On `_substrat_outbox_type_id` this would walk every
  // run's end in the scope; on the entity index it reads this run's few events.
  const [ended] = sql.query<SubjectEventRow & { subject_id: string | null }>(
    `SELECT ${SUBJECT_EVENT_COLUMNS} FROM _substrat_outbox
      WHERE entity_type = ? AND entity_id = ? AND id > ? AND +type = ? ORDER BY id LIMIT 1`,
    [JOB_RUN_ENTITY_TYPE, run!.id, RECORD_START, JOB_RUN_ENDED],
  );
  // The instance is always shown, and it is the app's own text.
  return {
    via: 'subject',
    id: run!.id,
    module: run!.module_id,
    job: run!.job,
    instance: run!.instance,
    status: run!.status,
    startedAt: run!.started_at,
    endedAt: run!.ended_at,
    ...(result !== undefined ? { result } : {}),
    lastError,
    erased,
    review: 'run-output',
    ...(notShown.length ? { notShown } : {}),
    ...(ended && ended.subject_id !== subjectId ? { ended: subjectEventOfRow(ended) } : {}),
  };
}

/** A run the subject started and is not the declared subject of: what ran, when, and nothing of its text. */
function startedRunOf(sql: Pick<ScopedSql, 'query'>, rid: number): SubjectRun {
  const [run] = sql.query<{ id: string; module_id: string; job: string; status: string; started_at: string; ended_at: string | null }>(
    'SELECT id, module_id, job, status, started_at, ended_at FROM _substrat_job_runs WHERE rowid = ?',
    [rid],
  );
  return {
    via: 'started',
    id: run!.id,
    module: run!.module_id,
    job: run!.job,
    status: run!.status,
    startedAt: run!.started_at,
    endedAt: run!.ended_at,
  };
}

/**
 * One page of what this scope holds about `subjectId`. `sql` is the kernel's own handle on the
 * scope, never module code's; the caller runs this inside one read so the page is consistent, and
 * applies the scope's pending migrations first so every declared table exists.
 */
export function readSubjectPage(input: {
  readonly sql: Pick<ScopedSql, 'query'>;
  readonly plans: readonly ModuleErasurePlan[];
  readonly subjectId: string;
  readonly page?: SubjectReadRequest;
  /** The rows each bounded walk reads at most on this page (`SUBJECT_SCAN_ROWS_DEFAULT`). */
  readonly scanRows?: number;
}): SubjectReadPage {
  const { sql, plans, subjectId } = input;
  const scanRows = Math.max(1, Math.floor(input.scanRows ?? SUBJECT_SCAN_ROWS_DEFAULT) || 1);
  const limit = Math.min(Math.max(Math.floor(input.page?.limit ?? SUBJECT_READ_PAGE_DEFAULT) || 1, 1), SUBJECT_READ_PAGE_MAX);
  let cursor = parseCursor(input.page?.cursor);
  const entities = readableEntities(plans);
  const events: SubjectEvent[] = [];
  const records: SubjectRecords[] = [];
  let budget = limit;
  let nextCursor: string | null = null;

  if (cursor.source === 'events') {
    const read = readSubjectEvents({ sql }, subjectId, cursor.after, budget);
    events.push(...read.slice(0, budget));
    if (read.length > budget) {
      nextCursor = `e:${events[events.length - 1]!.id}`;
      budget = 0;
    } else {
      budget -= read.length;
      cursor = { source: 'records', entity: 0 };
    }
  }

  if (cursor.source === 'records' && nextCursor === null) {
    let index = cursor.entity;
    let at = cursor.at;
    while (index < entities.length) {
      if (budget === 0) {
        nextCursor = recordsCursor(index, at ?? { offset: 0 });
        break;
      }
      const { moduleId, entity } = entities[index]!;
      const primaryKey = entity.primaryKey;
      // An offset cursor stays an offset walk to the entity's end, even where the key is now
      // declared: it counts rows in scan order, which a key seek cannot resume.
      const byKey = primaryKey !== undefined && !(at && 'offset' in at);
      const { where, params } = subjectMatchOf(entity, subjectId);
      // `main.`: a TEMP object named like the declared table would otherwise answer in its place.
      const from = `SELECT * FROM main.${erasureTableOf(entity)} WHERE ${where}`;
      let rows: Record<string, unknown>[];
      if (byKey) {
        const columns = primaryKey.map(erasureColumnOf);
        const after = at && 'key' in at ? at.key : undefined;
        if (after && after.length !== columns.length) throw notACursor();
        // A row value compares column by column in key order, each under its column's collation,
        // which is the order ORDER BY walks: SQLite 3.15+, which both adapters run.
        const seek = !after
          ? ''
          : columns.length === 1
            ? ` AND ${columns[0]} > ?`
            : ` AND (${columns.join(', ')}) > (${columns.map(() => '?').join(', ')})`;
        rows = sql.query<Record<string, unknown>>(`${from}${seek} ORDER BY ${columns.join(', ')} LIMIT ?`, [
          ...params,
          ...(after ?? []),
          budget + 1,
        ]);
      } else {
        // A key cursor for an entity with no key to seek on resumes nowhere it means.
        if (at && 'key' in at) throw notACursor();
        const offset = at && 'offset' in at ? at.offset : 0;
        rows = sql.query<Record<string, unknown>>(`${from} LIMIT ? OFFSET ?`, [...params, budget + 1, offset]);
      }
      const taken = rows.slice(0, budget);
      // An entity is listed on the page that reads its first rows, a zero included, so a reader
      // can tell "looked at and held nothing" from "not looked at". Later pages add only rows.
      if (at === undefined || taken.length > 0) {
        records.push({
          module: moduleId,
          entityType: entity.entityType,
          mode: entity.mode as 'blank' | 'delete',
          subjects: [...(entity.subjects ?? [])],
          erasable: entity.fields.map((f) => f.name),
          rows: taken,
          paging: byKey ? 'key' : 'offset',
        });
      }
      budget -= taken.length;
      if (rows.length > taken.length) {
        nextCursor = recordsCursor(
          index,
          byKey
            ? { key: keyOf(entity.entityType, taken[taken.length - 1]!, primaryKey) }
            : { offset: (at && 'offset' in at ? at.offset : 0) + taken.length },
        );
        break;
      }
      index += 1;
      at = undefined;
    }
    if (nextCursor === null) cursor = { source: 'record-files', entity: 0 };
  }

  const fileEvents: SubjectFileEvent[] = [];
  const scans: SubjectScan[] = [];
  if (cursor.source === 'record-files' && nextCursor === null) {
    if (budget === 0) nextCursor = recordFilesCursor(cursor.entity, cursor.key, cursor.after);
    else {
      const read = readRecordFiles(sql, entities, subjectId, cursor, budget, scanRows);
      fileEvents.push(...read.entries);
      scans.push(read.scan);
      budget -= read.entries.length;
      if (read.next !== null) nextCursor = read.next;
      else cursor = { source: 'named-files', type: 0 };
    }
  }
  if (cursor.source === 'named-files' && nextCursor === null) {
    if (budget === 0) nextCursor = namedFilesCursor(cursor.type, cursor.at);
    else {
      const read = readNamedFiles(sql, entities, subjectId, cursor, budget, scanRows);
      fileEvents.push(...read.entries);
      scans.push(read.scan);
      budget -= read.entries.length;
      if (read.next !== null) nextCursor = read.next;
      else cursor = { source: 'runs', after: 0 };
    }
  }
  const runs: SubjectRun[] = [];
  if (cursor.source === 'runs' && nextCursor === null) {
    if (budget === 0) nextCursor = runsCursor(cursor.after);
    else {
      const read = readRuns(sql, subjectId, cursor, budget, scanRows);
      runs.push(...read.entries);
      scans.push(read.scan);
      budget -= read.entries.length;
      if (read.next !== null) nextCursor = read.next;
      else cursor = { source: 'requests', after: '' };
    }
  }
  const requests: SubjectStoredRequest[] = [];
  if (cursor.source === 'requests' && nextCursor === null) {
    if (budget === 0) nextCursor = requestsCursor(cursor.after);
    else {
      const read = readRequests(sql, subjectId, cursor.after, budget, scanRows);
      requests.push(...read.entries);
      scans.push(read.scan);
      if (read.next !== null) nextCursor = read.next;
    }
  }

  return {
    events,
    records,
    ...unreachedOf(plans),
    ...(fileEvents.length > 0 || scans.length > 0 ? { fileEvents } : {}),
    ...(scans.some((x) => x.source === 'runs') ? { runs } : {}),
    ...(scans.some((x) => x.source === 'requests') ? { requests } : {}),
    ...(scans.length > 0 ? { scans } : {}),
    nextCursor,
  };
}
