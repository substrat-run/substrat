/**
 * A tenant's hostname bindings (`hostnames`), as the units both stores run: the one directory
 * (`ControlPlaneDO`) and, for a tenant whose directory reads are cut over (K-68 step 3e,
 * `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. The tenth family.
 *
 * A hostname is unique across the fleet, so a binding is two things (rfc/tenant-scale.md §7.3): the
 * **claim** on the name, which the registry holds, and the **binding** (the row: which scope and surface,
 * its issuance state), which the tenant holds. The claim stays where it is: the directory still decides
 * whether a name is free, in the exclusive step that hands the bind to the object, and the object records
 * the crossing that claims it in the registry (or the release that frees it) in the same transaction as
 * the row, as 3b's dual-write already does for a row it applies (`directory-mirror-claims.ts`). That is
 * why every unit here names a key BEFORE it writes it (`store.touched`): the object reads the row as it
 * was, and a claim is made for a row it did not hold, a release for one it removed.
 *
 * Each unit is synchronous and runs in the caller's transaction. A refusal is thrown before the unit
 * writes anything, as the directory always threw it; the object answers it as data (`runHostnameOp`), so
 * its code survives the hop.
 */
import { fromWireFailure, isSubstratError, substratError, toWireFailure, type ListPage, type WireFailure } from '@substrat-run/contracts';
import { heldHostnameSql, heldHostnamesToRelease, keptAddressesIn, keptLimitRelease, ulid, type KeptAddresses, type SwitchSql } from '@substrat-run/kernel';
import type { HostnameRow } from './control-plane-do.js';
import { keysetTail, readScopeRecordIn } from './directory-tenant-scopes.js';

export const HOSTNAMES = 'hostnames';

/** An admin row as a unit hands it on: the directory's `recordAdmin` input, opaque here. */
export interface HostnameAdminEntry {
  id: string;
  [field: string]: unknown;
}

/** A store a unit writes: its SQL, its admin log, and the keys it is about to write. */
export interface HostnameStore {
  sql: SqlStorage;
  admin(entry: HostnameAdminEntry): void;
  /** Called BEFORE the key is written, so the object can read the row as it was (a claim or a release). */
  touched?(table: string, key: readonly string[]): void;
}

/** A binding as `bindHostnameInDirectory` takes it. */
export interface HostnameBind {
  hostname: string;
  tenantId: string;
  scopeId: string;
  surface: string;
  region: string | null;
  canonical: boolean;
  createdAt: string;
}

/** The issuance fields `setHostnameIssuance` records (§4.7). */
export interface HostnameIssuance {
  status: string;
  note: string | null;
  /** Written once, on create; a later poll leaves it out. */
  customHostnameId?: string | null;
  validationRecords: string | null;
}

/** What `deleteHostname` answers: the row it removed. */
export interface RemovedHostname {
  tenant_id: string;
  scope_id: string;
  status: string;
}

/** What `deleteHostname` answers for a held binding, which it left. */
export interface KeptHostname {
  kept: true;
}

const touchedHostname = (store: HostnameStore, hostname: string): void => store.touched?.(HOSTNAMES, [hostname]);

// -- reads ------------------------------------------------------------------

export function readHostnameIn(sql: SqlStorage, hostname: string): HostnameRow | undefined {
  return sql.exec('SELECT * FROM hostnames WHERE hostname = ?', hostname).toArray()[0] as unknown as HostnameRow | undefined;
}

/** `listHostnames`'s filter, as the directory takes it. */
export type HostnameListFilter = {
  tenantId?: string;
  scopeId?: string;
  status?: string;
  verticalSlug?: string;
  /** Held bindings (`heldHostnameSql`) are left out unless asked for. */
  held?: 'include' | 'only';
} & ListPage;

export function listHostnamesIn(sql: SqlStorage, filter: HostnameListFilter): HostnameRow[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.tenantId) { where.push('tenant_id = ?'); params.push(filter.tenantId); }
  if (filter.scopeId) { where.push('scope_id = ?'); params.push(filter.scopeId); }
  if (filter.status) { where.push('status = ?'); params.push(filter.status); }
  if (filter.verticalSlug) { where.push('vertical_slug = ?'); params.push(filter.verticalSlug); }
  if (filter.held !== 'include') where.push(`${filter.held === 'only' ? '' : 'NOT '}${heldHostnameSql('hostnames')}`);
  const tail = keysetTail(where, params, 'hostname', filter);
  let q = 'SELECT * FROM hostnames';
  if (where.length) q += ` WHERE ${where.join(' AND ')}`;
  q += tail;
  return sql.exec(q, ...params).toArray() as unknown as HostnameRow[];
}

// -- writes -----------------------------------------------------------------

/**
 * #2526's bind as one unit, after the caller judged the name free (its holder another scope that has
 * released it, or none): the scope (in the tenant), the demotion of the surface's canonical, the bind,
 * and its admin row, whose vertical is the scope's as read here. An unknown scope is refused `not_found`,
 * writing nothing. INSERT OR REPLACE resets the issuance columns: a (re)bind starts a fresh lifecycle.
 */
export function bindHostnameIn(store: HostnameStore, h: HostnameBind, audit: HostnameAdminEntry | null): void {
  const scope = readScopeRecordIn(store.sql, h.tenantId, h.scopeId);
  if (!scope) throw substratError('not_found', `unknown scope ${h.scopeId} in tenant ${h.tenantId}`);
  if (h.canonical) demoteCanonicalIn(store, h.scopeId, h.surface);
  touchedHostname(store, h.hostname);
  store.sql.exec(
    `INSERT OR REPLACE INTO hostnames
       (hostname, tenant_id, scope_id, vertical_slug, surface, region,
        status, status_note, canonical, created_at, custom_hostname_id, validation_records)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, NULL, NULL)`,
    h.hostname, h.tenantId, h.scopeId, scope.vertical, h.surface, h.region, h.canonical ? 1 : 0, h.createdAt,
  );
  if (audit) store.admin({ ...audit, vertical: scope.vertical });
}

/** Demote the surface's current canonical: exactly one may hold it. */
export function demoteCanonicalIn(store: HostnameStore, scopeId: string, surface: string): void {
  const held = store.sql
    .exec('SELECT hostname FROM hostnames WHERE scope_id = ? AND surface = ? AND canonical != 0', scopeId, surface)
    .toArray() as { hostname: string }[];
  for (const { hostname } of held) touchedHostname(store, hostname);
  store.sql.exec('UPDATE hostnames SET canonical = 0 WHERE scope_id = ? AND surface = ?', scopeId, surface);
}

/**
 * A hostname update with its admin row. Without `audit`, the bare update, answering whether it wrote.
 * With it: the row read (refused `not_found` when the name is not bound), nothing written and nothing
 * recorded when `unchanged` judges it so, else the write and the row, whose target and `before` status
 * are the row as read.
 */
function updateHostnameIn(
  store: HostnameStore,
  hostname: string,
  unchanged: (row: HostnameRow) => boolean,
  write: () => number,
  audit: HostnameAdminEntry | null,
): boolean {
  const row = readHostnameIn(store.sql, hostname);
  if (!audit) {
    if (!row) return false;
    touchedHostname(store, hostname);
    return write() > 0;
  }
  if (!row) throw substratError('not_found', `unknown hostname '${hostname}'`);
  if (unchanged(row)) return false; // idempotent, and a no-op is not audited
  touchedHostname(store, hostname);
  write();
  store.admin({ ...audit, tenantId: row.tenant_id, scopeId: row.scope_id, before: { status: row.status } });
  return true;
}

export function setHostnameStatusIn(store: HostnameStore, hostname: string, status: string, note: string | null, audit: HostnameAdminEntry | null): boolean {
  return updateHostnameIn(
    store, hostname,
    (row) => row.status === status,
    () => store.sql.exec('UPDATE hostnames SET status = ?, status_note = ? WHERE hostname = ?', status, note, hostname).rowsWritten,
    audit,
  );
}

/**
 * An issuance step's result (§4.7). A poll that changes nothing (the same status, the same records, the
 * id already set) is not an event, so with `audit` it writes and records nothing.
 */
export function setHostnameIssuanceIn(store: HostnameStore, hostname: string, fields: HostnameIssuance, audit: HostnameAdminEntry | null): boolean {
  const unchanged = (row: HostnameRow) => row.status === fields.status &&
    (row.validation_records ?? null) === fields.validationRecords &&
    (fields.customHostnameId === undefined || fields.customHostnameId === row.custom_hostname_id);
  return updateHostnameIn(store, hostname, unchanged, () => (fields.customHostnameId !== undefined
    ? store.sql.exec(
      `UPDATE hostnames SET status = ?, status_note = ?, custom_hostname_id = ?, validation_records = ? WHERE hostname = ?`,
      fields.status, fields.note, fields.customHostnameId, fields.validationRecords, hostname,
    )
    : store.sql.exec(
      `UPDATE hostnames SET status = ?, status_note = ?, validation_records = ? WHERE hostname = ?`,
      fields.status, fields.note, fields.validationRecords, hostname,
    )).rowsWritten, audit);
}

/**
 * Remove a binding and answer the row it removed, or null. With `owner`, only while the row still names
 * that tenant and scope (#2285). With `audit`, the admin row, its target and `before` from the row removed;
 * a delete that removed nothing records nothing.
 *
 * A held binding is kept (`{ kept: true }`, nothing written), judged here against the scope as this
 * store holds it, in the unit that would delete. `free` is the deliberate release: with `owner`, it
 * removes the row only while it is held, and answers null otherwise.
 */
export function deleteHostnameIn(
  store: HostnameStore,
  hostname: string,
  owner: { tenantId: string; scopeId: string } | null,
  audit: HostnameAdminEntry | null,
  free = false,
): RemovedHostname | KeptHostname | null {
  if (free && !owner) throw substratError('validation_failed', 'freeing a held hostname needs the holder it was seen with');
  const row = store.sql
    .exec(`SELECT tenant_id, scope_id, status, ${heldHostnameSql('h')} AS held FROM hostnames h WHERE hostname = ?`, hostname)
    .toArray()[0] as { tenant_id: string; scope_id: string; status: string; held: number } | undefined;
  if (!row || (owner && (row.tenant_id !== owner.tenantId || row.scope_id !== owner.scopeId))) return null;
  if (free && !row.held) return null;
  if (row.held && !free) return { kept: true };
  touchedHostname(store, hostname);
  store.sql.exec('DELETE FROM hostnames WHERE hostname = ?', hostname);
  if (audit) store.admin({ ...audit, tenantId: row.tenant_id, scopeId: row.scope_id, before: { hostname, status: row.status } });
  return { tenant_id: row.tenant_id, scope_id: row.scope_id, status: row.status };
}

const kernelSqlOf = (sql: SqlStorage): SwitchSql => ({
  all: (q, ...params) => sql.exec(q, ...params).toArray() as Record<string, unknown>[],
  run: (q, ...params) => void sql.exec(q, ...params),
});

/**
 * #5796: the addresses an archive releases to keep the team within its limit, in the archive's own
 * transaction, after `archived` (every scope it archived, the one asked for first) moved. `audit` carries who
 * and when; each release is its own admin row, under its own id. Answers the names.
 */
export function releaseKeptOverLimitIn(store: HostnameStore, tenantId: string, archived: readonly string[], audit: HostnameAdminEntry): string[] {
  const { rows, limit } = heldHostnamesToRelease(kernelSqlOf(store.sql), tenantId, archived, new Date().toISOString());
  for (const row of rows) {
    touchedHostname(store, row.hostname);
    store.sql.exec('DELETE FROM hostnames WHERE hostname = ?', row.hostname);
    store.admin({
      ...audit, id: ulid(), tenantId, scopeId: row.scope_id, vertical: row.vertical_slug,
      before: { hostname: row.hostname, status: row.status }, after: keptLimitRelease(limit, archived[0]!),
    });
  }
  return rows.map((row) => row.hostname);
}

/** What the tenant keeps, its limit, and what archiving each of `archiving` now would release. */
export const readKeptAddressesIn = (sql: SqlStorage, tenantId: string, archiving: readonly string[]): KeptAddresses =>
  keptAddressesIn(kernelSqlOf(sql), tenantId, archiving, new Date().toISOString());

/** A removed scope's bindings, each released (`deleteScopeIn`, for a tenant whose hostnames are its object's). */
export function deleteScopeHostnamesIn(store: HostnameStore, scopeId: string): void {
  const held = store.sql.exec('SELECT hostname FROM hostnames WHERE scope_id = ?', scopeId).toArray() as { hostname: string }[];
  for (const { hostname } of held) touchedHostname(store, hostname);
  store.sql.exec('DELETE FROM hostnames WHERE scope_id = ?', scopeId);
}

// -- step 3e: the units a cut-over tenant's object runs first -----------------

/**
 * One unit of the tenth family, as the directory hands it to a cut-over tenant's object. Whether the name
 * is free was judged there first, in the same exclusive step.
 */
export type HostnameOp =
  | { kind: 'bind'; bind: HostnameBind; audit: HostnameAdminEntry | null }
  | { kind: 'status'; hostname: string; status: string; note: string | null; audit: HostnameAdminEntry | null }
  | { kind: 'issuance'; hostname: string; fields: HostnameIssuance; audit: HostnameAdminEntry | null }
  | { kind: 'delete'; hostname: string; owner: { tenantId: string; scopeId: string } | null; audit: HostnameAdminEntry | null; free?: boolean };

/** What a hostname unit answers across the hop: its value, or the refusal it threw before writing. */
export type HostnameOpResult = { hostname: { value: unknown } | { refused: WireFailure } };

/** Rebuild a refusal the object answered, with its code. */
export const hostnameRefusalError = (refused: WireFailure): Error => fromWireFailure(refused);

/** Run one op in the caller's transaction. Every unit refuses before it writes, so a refusal commits nothing. */
export function runHostnameOp(store: HostnameStore, tenantId: string, op: HostnameOp): HostnameOpResult {
  try {
    return { hostname: { value: hostnameOpValue(store, tenantId, op) } };
  } catch (err) {
    if (isSubstratError(err)) return { hostname: { refused: toWireFailure(err) } };
    throw err;
  }
}

function hostnameOpValue(store: HostnameStore, tenantId: string, op: HostnameOp): unknown {
  switch (op.kind) {
    case 'bind':
      if (op.bind.tenantId !== tenantId) throw new Error(`a binding of ${op.bind.tenantId} is not ${tenantId}'s`);
      bindHostnameIn(store, op.bind, op.audit);
      return null;
    case 'status':
      return setHostnameStatusIn(store, op.hostname, op.status, op.note, op.audit);
    case 'issuance':
      return setHostnameIssuanceIn(store, op.hostname, op.fields, op.audit);
    case 'delete':
      return deleteHostnameIn(store, op.hostname, op.owner, op.audit, op.free);
    default:
      throw new Error(`unknown hostname op ${(op as { kind: string }).kind}`);
  }
}

/** The family's read, as the directory asks a cut-over tenant's object: its bindings, filtered. */
export type HostnameRead =
  | { kind: 'hostnames'; filter: HostnameListFilter }
  /** K-68 step 3f: the tenant's row of one name, or null: whether it holds the name, and with which scope. */
  | { kind: 'hostname'; hostname: string }
  /** #5796: what the tenant keeps and its limit. */
  | { kind: 'kept'; archiving: readonly string[] };

export function runHostnameRead(sql: SqlStorage, tenantId: string, q: HostnameRead): HostnameRow[] | HostnameRow | KeptAddresses | null {
  switch (q.kind) {
    case 'hostnames':
      return listHostnamesIn(sql, { ...q.filter, tenantId });
    case 'hostname':
      return (sql.exec('SELECT * FROM hostnames WHERE tenant_id = ? AND hostname = ?', tenantId, q.hostname).toArray()[0] as unknown as HostnameRow | undefined) ?? null;
    case 'kept':
      return readKeptAddressesIn(sql, tenantId, q.archiving);
    default:
      throw new Error(`unknown hostname read ${(q as { kind: string }).kind}`);
  }
}
