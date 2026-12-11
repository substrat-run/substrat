/**
 * What a tenant's scopes take up: each scope's stored sizes a day (`_substrat_scope_storage`, the stores'
 * and the attachments' beside it), the last attempt to read them, and the Durable Object ids its data is
 * in (`_substrat_scope_objects`, with the failed reads). As the units both stores run: the one directory
 * (`ControlPlaneDO`) and, for a tenant whose directory reads are cut over (K-68 step 3e,
 * `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. The seventeenth family.
 *
 * Every read joins the tenant's scopes, which are the object's before this family is (the ninth). The
 * statements are the kernel's; `touchedBy` names the rows, a scope's day at a time. The daily meter
 * snapshot is not here: the directory takes it over the whole fleet at once, and it moves with the last
 * step, when a tenant's object takes its own on its first wake of a day (rfc §8.1).
 */
import {
  forgetScopeStorage,
  listScopeAttachmentStorageRows,
  listScopeStorageAttemptRows,
  listScopeStorageRows,
  listScopeStoreStorageRows,
  pruneScopeStorageRows,
  readBoundedTenantStorageGauge,
  recordScopeObjectIdRow,
  recordScopeStorageRows,
  retireScopeStorage,
  storageRetentionHorizon,
  type ScopeObjectReadInput,
  type ScopeStorageFilter,
  type ScopeStorageReadingInput,
} from '@substrat-run/kernel';
import type { ScopeStorageSample, TenantId } from '@substrat-run/contracts';
import { touchedBy, type RowsOf, type TouchStore } from './directory-touched-rows.js';
import { doRedactionSql } from './sql.js';

export const SCOPE_STORAGE = '_substrat_scope_storage';
const ATTEMPTS = '_substrat_scope_storage_attempts';
export const SCOPE_OBJECTS = '_substrat_scope_objects';
const OBJECT_READS = '_substrat_scope_object_reads';
/** The tables with a row a day, and so a retention. */
export const STORAGE_DAYS = [SCOPE_STORAGE, '_substrat_scope_store_storage', '_substrat_scope_attachment_storage'] as const;

const ofScope = (table: string, scopeId: string): RowsOf => ({ table, where: 'scope_id = ?', params: [scopeId] });

/** Record a tenant's readings, each on its scope as this store holds it. Answers how many days were written. */
export function recordStorageIn(store: TouchStore, tenantId: string, readings: readonly ScopeStorageReadingInput[]): number {
  let recorded = 0;
  for (const reading of readings) {
    if (reading.tenantId !== tenantId) throw new Error(`a storage reading of ${reading.tenantId} is not ${tenantId}'s`);
    const day = new Date(reading.readAt).toISOString().slice(0, 10);
    recorded += touchedBy(
      store,
      [ofScope(ATTEMPTS, reading.scopeId), ...STORAGE_DAYS.map((table) => ({ table, where: 'scope_id = ? AND day = ?', params: [reading.scopeId, day] }))],
      () => recordScopeStorageRows(doRedactionSql(store.sql), [reading]),
    );
  }
  return recorded;
}

/** The tenant's days past retention, at most `limit`. */
export function pruneStorageIn(store: TouchStore, tenantId: string, limit: number): number {
  const params = [tenantId, storageRetentionHorizon(Date.now())];
  return touchedBy(store, STORAGE_DAYS.map((table) => ({ table, where: 'tenant_id = ? AND day < ?', params })), () =>
    pruneScopeStorageRows(doRedactionSql(store.sql), Date.now(), limit));
}

/** #2515: a reaped scope is measured no more; the days it was are kept for the invoice. */
export function retireScopeStorageIn(store: TouchStore, scopeId: string): void {
  touchedBy(store, [ofScope(ATTEMPTS, scopeId)], () => retireScopeStorage(doRedactionSql(store.sql), scopeId));
}

/** A removed fork's: every row of it, and the failed reads of its object id (#4128). Run before its scope's row goes. */
export function forgetScopeStorageIn(store: TouchStore, scopeId: string): void {
  touchedBy(store, [ATTEMPTS, ...STORAGE_DAYS, OBJECT_READS].map((table) => ofScope(table, scopeId)), () => {
    forgetScopeStorage(doRedactionSql(store.sql), scopeId);
    store.sql.exec('DELETE FROM _substrat_scope_object_reads WHERE scope_id = ?', scopeId);
  });
}

/** One scope's object id, or why it could not be read. The cost days it attributes are the directory's. */
export function recordObjectIdIn(store: TouchStore, input: ScopeObjectReadInput): void {
  const object: RowsOf[] = 'objectId' in input ? [{ table: SCOPE_OBJECTS, where: 'object_id = ?', params: [input.objectId] }] : [];
  touchedBy(store, [...object, ofScope(OBJECT_READS, input.scopeId)], () => recordScopeObjectIdRow(doRedactionSql(store.sql), input));
}

/** What a meter reading folds of one tenant's storage (`MeterRows`). */
/** Named through the kernel's readers, so the published types reference the kernel rather than its schema library. */
export interface StorageMeterRows {
  storage: ReturnType<typeof listScopeStorageRows>;
  storageAttempts: ReturnType<typeof listScopeStorageAttemptRows>;
  storeStorage: ReturnType<typeof listScopeStoreStorageRows>;
  attachmentStorage: ReturnType<typeof listScopeAttachmentStorageRows>;
}

export function storageMeterRowsIn(sql: SqlStorage, tenantId: string | undefined): StorageMeterRows {
  const read = doRedactionSql(sql);
  const tenant = tenantId as TenantId | undefined;
  return {
    storage: listScopeStorageRows(read, { tenantId: tenant, latest: true }),
    storageAttempts: listScopeStorageAttemptRows(read, tenant),
    storeStorage: listScopeStoreStorageRows(read, tenant),
    attachmentStorage: listScopeAttachmentStorageRows(read, tenant),
  };
}

// -- step 3e: the units a cut-over tenant's object runs first -----------------

/** One unit of the seventeenth family, as the directory hands it to a cut-over tenant's object. */
export type StorageOp =
  | { kind: 'readings'; readings: ScopeStorageReadingInput[] }
  | { kind: 'prune'; limit: number }
  | { kind: 'objectId'; input: ScopeObjectReadInput };

export type StorageOpResult = { stored: number };

/** Run one op in the caller's transaction. */
export function runStorageOp(store: TouchStore, tenantId: string, op: StorageOp): StorageOpResult {
  switch (op.kind) {
    case 'readings':
      return { stored: recordStorageIn(store, tenantId, op.readings) };
    case 'prune':
      return { stored: pruneStorageIn(store, tenantId, op.limit) };
    case 'objectId':
      if (op.input.tenantId !== tenantId) throw new Error(`an object id of ${op.input.tenantId} is not ${tenantId}'s`);
      recordObjectIdIn(store, op.input);
      return { stored: 1 };
    default:
      throw new Error(`unknown storage op ${(op as { kind: string }).kind}`);
  }
}

/** The family's reads of one tenant, as the directory asks its object. Each limit is judged before it is asked. */
export type StorageRead =
  | { kind: 'meter' }
  | { kind: 'gauge'; limit: number }
  | { kind: 'samples'; filter: ScopeStorageFilter };

export type TenantStorageGauge = ReturnType<typeof readBoundedTenantStorageGauge>;
export type StorageReadResult = StorageMeterRows | TenantStorageGauge | ScopeStorageSample[];

export function runStorageRead(sql: SqlStorage, tenantId: string, q: StorageRead): StorageReadResult {
  switch (q.kind) {
    case 'meter':
      return storageMeterRowsIn(sql, tenantId);
    case 'gauge':
      return readBoundedTenantStorageGauge(doRedactionSql(sql), tenantId as TenantId, q.limit);
    case 'samples':
      return listScopeStorageRows(doRedactionSql(sql), { ...q.filter, tenantId: tenantId as TenantId });
    default:
      throw new Error(`unknown storage read ${(q as { kind: string }).kind}`);
  }
}
