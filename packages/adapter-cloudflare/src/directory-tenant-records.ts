/**
 * The ledgers a tenant's directory keeps that nothing else in it is joined to, as the units both stores
 * run: the one directory (`ControlPlaneDO`) and, for a tenant whose directory reads are cut over (K-68
 * step 3e, `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. The twelfth family:
 * - the stores minted for the tenant (`tenant_stores` #301, `blob_stores` #473): first writer wins;
 * - the key of each erasable subject (`_substrat_subject_keys`, #37): minted once, and once shredded a
 *   tombstone no later mint replaces;
 * - support sessions (`_substrat_impersonations`, K-42), which end once.
 *
 * Each unit is synchronous and runs in the caller's transaction, so a mint and a shred of one subject
 * meet in one store, whichever it is. Whether the tenant may be given a store (its status) is judged by
 * the directory, which still holds the tenant's row.
 */
import { IMPERSONATION_COLUMNS, impersonationByIdQuery, impersonationListQuery, type ImpersonationRow } from '@substrat-run/kernel';

export const IMPERSONATIONS = '_substrat_impersonations';
export const SUBJECT_KEYS = '_substrat_subject_keys';
/** The two store ledgers, one shape: which table holds a store of which kind. */
export type StoreTable = 'tenant_stores' | 'blob_stores';

/** Subject keys one statement reads: under the bound parameters a Durable Object's SQLite takes (K-49). */
const SUBJECT_KEY_READ_CHUNK = 90;

/** An admin row as a unit hands it on: the directory's `recordAdmin` input, opaque here. */
export interface RecordAdminEntry {
  id: string;
  [field: string]: unknown;
}

/** A store a unit writes: its SQL, its admin log, and the keys it wrote. */
export interface RecordStore {
  sql: SqlStorage;
  admin(entry: RecordAdminEntry): void;
  touched?(table: string, key: readonly string[]): void;
}

// -- the stores minted for the tenant -----------------------------------------

export interface StoreKey {
  tenantId: string;
  vertical: string;
  binding: string;
}
export interface StoreInsert extends StoreKey {
  kind: string;
  ref: string;
  createdAt: string;
}
export interface StoreRow {
  tenant_id: string;
  vertical: string;
  binding: string;
  kind: string;
  ref: string;
  created_at: string;
}
export type StoreListFilter = { tenantId?: string; vertical?: string };

export function readStoreIn(sql: SqlStorage, table: StoreTable, key: StoreKey): { kind: string; ref: string } | undefined {
  return sql
    .exec(`SELECT kind, ref FROM ${table} WHERE tenant_id = ? AND vertical = ? AND binding = ?`, key.tenantId, key.vertical, key.binding)
    .toArray()[0] as { kind: string; ref: string } | undefined;
}

export function listStoresIn(sql: SqlStorage, table: StoreTable, filter: StoreListFilter): StoreRow[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filter.tenantId) {
    where.push('tenant_id = ?');
    params.push(filter.tenantId);
  }
  if (filter.vertical) {
    where.push('vertical = ?');
    params.push(filter.vertical);
  }
  return sql
    .exec(`SELECT * FROM ${table}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY tenant_id, vertical, binding`, ...params)
    .toArray() as unknown as StoreRow[];
}

/** Each table's insert, written out, so `lint:attachment-writers` reads every row target of this file. */
const PUT_STORE: Record<StoreTable, string> = {
  tenant_stores: 'INSERT OR IGNORE INTO tenant_stores (tenant_id, vertical, binding, kind, ref, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  blob_stores: 'INSERT OR IGNORE INTO blob_stores (tenant_id, vertical, binding, kind, ref, created_at) VALUES (?, ?, ?, ?, ?, ?)',
};

/**
 * Record a minted store — FIRST WRITER WINS: `INSERT OR IGNORE`, then read back, so two concurrent
 * provisions converge on one canonical row and the loser can tear its orphan mint down. Audited only when
 * it is the writer.
 */
export function putStoreIn(store: RecordStore, table: StoreTable, row: StoreInsert, audit: RecordAdminEntry | null): { kind: string; ref: string } {
  const inserted = store.sql.exec(
    PUT_STORE[table],
    row.tenantId, row.vertical, row.binding, row.kind, row.ref, row.createdAt,
  ).rowsWritten > 0;
  const stored = readStoreIn(store.sql, table, row);
  if (!stored) throw new Error(`${table} write did not land for tenant ${row.tenantId}`);
  if (inserted) {
    store.touched?.(table, [row.tenantId, row.vertical, row.binding]);
    if (audit) store.admin(audit);
  }
  return stored;
}

// -- the key of each erasable subject -------------------------------------------

export interface SubjectKeyRow {
  subjectId: string;
  keyId: string | null;
  wrappedDek: string | null;
  shreddedAt: string | null;
}
export interface SubjectKeyInsert {
  scopeId: string;
  subjectId: string;
  tenantId: string;
  keyId: string;
  wrappedDek: string;
  createdAt: string;
}
export interface SubjectShred {
  scopeId: string;
  subjectId: string;
  tenantId: string;
  at: string;
}

/** The rows of these subjects, those that have one. */
export function readSubjectKeysIn(sql: SqlStorage, scopeId: string, subjectIds: readonly string[]): SubjectKeyRow[] {
  const out: SubjectKeyRow[] = [];
  for (let i = 0; i < subjectIds.length; i += SUBJECT_KEY_READ_CHUNK) {
    const chunk = subjectIds.slice(i, i + SUBJECT_KEY_READ_CHUNK);
    const rows = sql
      .exec(
        `SELECT subject_id, key_id, wrapped_dek, shredded_at FROM _substrat_subject_keys
          WHERE scope_id = ? AND subject_id IN (${chunk.map(() => '?').join(', ')})`,
        scopeId,
        ...chunk,
      )
      .toArray() as unknown as { subject_id: string; key_id: string | null; wrapped_dek: string | null; shredded_at: string | null }[];
    for (const row of rows) out.push({ subjectId: row.subject_id, keyId: row.key_id, wrappedDek: row.wrapped_dek, shreddedAt: row.shredded_at });
  }
  return out;
}

/** A page (and one more, which says there is a next) of the scope's shredded subjects, after `cursor`. */
export function listShreddedSubjectsIn(sql: SqlStorage, scopeId: string, tenantId: string, cursor: string | null): string[] {
  return (sql
    .exec(
      `SELECT subject_id FROM _substrat_subject_keys
        WHERE scope_id = ? AND tenant_id = ? AND shredded_at IS NOT NULL AND subject_id > ?
        ORDER BY subject_id LIMIT 101`,
      scopeId,
      tenantId,
      cursor ?? '',
    )
    .toArray() as unknown as { subject_id: string }[]).map((row) => row.subject_id);
}

/**
 * `OR IGNORE`, not `OR REPLACE`: two exports of the same subject can race to mint, and the loser must not
 * overwrite the winner — a replaced key orphans everything the first one already sealed.
 */
export function insertSubjectKeyIn(store: RecordStore, k: SubjectKeyInsert): void {
  const written = store.sql.exec(
    `INSERT OR IGNORE INTO _substrat_subject_keys
       (scope_id, subject_id, tenant_id, key_id, wrapped_dek, created_at, shredded_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    k.scopeId, k.subjectId, k.tenantId, k.keyId, k.wrappedDek, k.createdAt,
  ).rowsWritten;
  if (written > 0) store.touched?.(SUBJECT_KEYS, [k.scopeId, k.subjectId]);
}

/**
 * Clear the key, keep the row, stamp the time. Upserted rather than updated so that shredding a subject
 * who was never exported still leaves the tombstone — otherwise a LATER export mints them a fresh key and
 * the erasure quietly undoes itself. Answers whether a working key was there.
 */
export function tombstoneSubjectKeyIn(store: RecordStore, s: SubjectShred): { existed: boolean } {
  const [existing] = readSubjectKeysIn(store.sql, s.scopeId, [s.subjectId]);
  store.sql.exec(
    `INSERT INTO _substrat_subject_keys
       (scope_id, subject_id, tenant_id, key_id, wrapped_dek, created_at, shredded_at)
     VALUES (?, ?, ?, NULL, NULL, ?, ?)
     ON CONFLICT (scope_id, subject_id)
       DO UPDATE SET key_id = NULL, wrapped_dek = NULL, shredded_at = ?`,
    s.scopeId, s.subjectId, s.tenantId, s.at, s.at, s.at,
  );
  store.touched?.(SUBJECT_KEYS, [s.scopeId, s.subjectId]);
  return { existed: existing?.wrappedDek != null };
}

// -- support sessions -----------------------------------------------------------

/** The columns a session is inserted with, in `IMPERSONATION_COLUMNS`'s order (`impersonationRowValues`). */
export type ImpersonationValues = (string | null)[];
const COLUMN = (name: string): number => IMPERSONATION_COLUMNS.split(',').findIndex((c) => c.trim() === name);

/** The tenant a session's row is for. */
export const impersonationTenantOf = (values: ImpersonationValues): string => String(values[COLUMN('tenant_id')]);

export function writeImpersonationIn(store: RecordStore, values: ImpersonationValues, audit: RecordAdminEntry | null): void {
  const written = store.sql.exec(
    `INSERT INTO _substrat_impersonations (${IMPERSONATION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ...values,
  ).rowsWritten > 0;
  if (!written) return;
  store.touched?.(IMPERSONATIONS, [String(values[COLUMN('id')])]);
  if (audit) store.admin(audit);
}

/** Close a session. Idempotent: a row already ended keeps its first `ended_at`, and is not audited again. */
export function endImpersonationIn(store: RecordStore, id: string, endedAt: string, audit: RecordAdminEntry | null): void {
  const written = store.sql.exec('UPDATE _substrat_impersonations SET ended_at = ? WHERE id = ? AND ended_at IS NULL', endedAt, id).rowsWritten > 0;
  if (!written) return;
  store.touched?.(IMPERSONATIONS, [id]);
  if (audit) store.admin(audit);
}

/** One session by id. With `tenantId`, another tenant's answers as one that does not exist. */
export function readImpersonationIn(sql: SqlStorage, id: string, tenantId?: string): ImpersonationRow | undefined {
  const q = impersonationByIdQuery(id);
  const row = sql.exec(q.sql, ...q.params).toArray()[0] as ImpersonationRow | undefined;
  return tenantId !== undefined && row?.tenant_id !== tenantId ? undefined : row;
}

export function listImpersonationsIn(sql: SqlStorage, filter: unknown, now: string): ImpersonationRow[] {
  const q = impersonationListQuery(filter as never, now as never);
  return sql.exec(q.sql, ...q.params).toArray() as unknown as ImpersonationRow[];
}

// -- step 3e: the units a cut-over tenant's object runs first -----------------

/** One unit of the twelfth family, as the directory hands it to a cut-over tenant's object. */
export type RecordOp =
  | { kind: 'store'; table: StoreTable; row: StoreInsert; audit: RecordAdminEntry | null }
  | { kind: 'subjectKey'; key: SubjectKeyInsert }
  | { kind: 'shredSubject'; shred: SubjectShred }
  | { kind: 'impersonate'; values: ImpersonationValues; audit: RecordAdminEntry | null }
  | { kind: 'endImpersonation'; id: string; endedAt: string; audit: RecordAdminEntry | null };

export type RecordOpResult = { record: { kind: string; ref: string } | { existed: boolean } | null };

const sameTenant = (tenantId: string, named: string): void => {
  if (named !== tenantId) throw new Error(`a record of ${named} is not ${tenantId}'s`);
};

/** Run one op in the caller's transaction. */
export function runRecordOp(store: RecordStore, tenantId: string, op: RecordOp): RecordOpResult {
  switch (op.kind) {
    case 'store':
      sameTenant(tenantId, op.row.tenantId);
      return { record: putStoreIn(store, op.table, op.row, op.audit) };
    case 'subjectKey':
      sameTenant(tenantId, op.key.tenantId);
      insertSubjectKeyIn(store, op.key);
      return { record: null };
    case 'shredSubject':
      sameTenant(tenantId, op.shred.tenantId);
      return { record: tombstoneSubjectKeyIn(store, op.shred) };
    case 'impersonate':
      sameTenant(tenantId, impersonationTenantOf(op.values));
      writeImpersonationIn(store, op.values, op.audit);
      return { record: null };
    case 'endImpersonation':
      endImpersonationIn(store, op.id, op.endedAt, op.audit);
      return { record: null };
    default:
      throw new Error(`unknown record op ${(op as { kind: string }).kind}`);
  }
}

/** The family's reads, as the directory asks a cut-over tenant's object. */
export type RecordRead =
  | { kind: 'store'; table: StoreTable; key: StoreKey }
  | { kind: 'stores'; table: StoreTable; vertical: string | null }
  | { kind: 'subjectKeys'; scopeId: string; subjectIds: string[] }
  | { kind: 'shredded'; scopeId: string; cursor: string | null }
  | { kind: 'impersonation'; id: string }
  | { kind: 'impersonations'; filter: unknown; now: string };

export type RecordReadResult = { kind: string; ref: string } | StoreRow[] | SubjectKeyRow[] | string[] | ImpersonationRow | ImpersonationRow[] | null;

export function runRecordRead(sql: SqlStorage, tenantId: string, q: RecordRead): RecordReadResult {
  switch (q.kind) {
    // An absent row is answered null: `undefined` is not a value every hop keeps.
    case 'store':
      sameTenant(tenantId, q.key.tenantId);
      return readStoreIn(sql, q.table, q.key) ?? null;
    case 'stores':
      return listStoresIn(sql, q.table, { tenantId, ...(q.vertical === null ? {} : { vertical: q.vertical }) });
    case 'subjectKeys':
      return readSubjectKeysIn(sql, q.scopeId, q.subjectIds);
    case 'shredded':
      return listShreddedSubjectsIn(sql, q.scopeId, tenantId, q.cursor);
    case 'impersonation':
      return readImpersonationIn(sql, q.id, tenantId) ?? null;
    case 'impersonations':
      return listImpersonationsIn(sql, { ...(q.filter as object), tenantId }, q.now);
    default:
      throw new Error(`unknown record read ${(q as { kind: string }).kind}`);
  }
}
