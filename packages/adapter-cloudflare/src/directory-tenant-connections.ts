/**
 * A tenant's connections (connections.md): the record (`_substrat_connections`), its sealed credential
 * (`_substrat_connection_secrets`), its sealing keys (`_substrat_connection_keys`) and the connector's
 * own state (`_substrat_connector_state`), as the units both stores run: the one directory
 * (`ControlPlaneDO`) and, for a tenant whose directory reads are cut over (K-68 step 3e,
 * `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. Each unit is synchronous and runs in
 * the caller's transaction, so a connection is judged, sealed and spent the same way wherever it lands,
 * and names every key it wrote (the object records them owed).
 *
 * The credential arrives sealed (the coordinator's SecretBox seals it before it reaches either store),
 * and the object already held a copy of every sealed row through 3b's dual-write: moving where it is
 * first written moves no secret anywhere it was not.
 *
 * **A connection's grants** (`_substrat_connection_grants`, the eighth family) are here too. That table
 * declares no primary key, so the dual-write keyed its rows by `rowid`, which each store assigns on its
 * own: a row first written in a tenant's object would have taken a rowid the directory may already have
 * given another tenant's row. They are keyed instead by what the row holds, (connection, permission,
 * target), the target `''` for a tenant-wide grant (`MIRROR_DECLARED_KEYS`): the key the table's unique
 * index already enforces in both stores, so both derive the same key from the same row. A tenant flipped
 * before this family keeps its grants in the directory: a revocation's cascade to them, and a
 * tenant-level grant's record, ride the object's write there (`CarriedWrite`).
 */
import { MAIL_IN_PROVIDER } from '@substrat-run/contracts';
import { CONNECTION_GRANTS_TAKEN_BACK_SQL, CONNECTION_USE_WINDOW } from '@substrat-run/kernel';
import type { ConnectionDoRow, ConnectionGrantDoRow } from './control-plane-do.js';

export const CONNECTIONS = '_substrat_connections';
export const CONNECTION_SECRETS = '_substrat_connection_secrets';
export const CONNECTION_KEYS = '_substrat_connection_keys';
export const CONNECTOR_STATE = '_substrat_connector_state';
export const CONNECTION_GRANTS = '_substrat_connection_grants';
/**
 * #4857: a connection's key held on one entity of a scope. Kept in the same store as `CONNECTION_GRANTS`
 * (routed by the grants' own cut-over), and keyed by its primary key, (connection, permission, scope).
 */
export const CONNECTION_ENTITY_GRANTS = '_substrat_connection_entity_grants';

/** A grant record's key, as the dual-write keys it (`MIRROR_DECLARED_KEYS`): the target `''` tenant-wide. */
export const connectionGrantKeyOf = (connectionId: string, permission: string, scopeId: string | null): string[] => [connectionId, permission, scopeId ?? ''];

/** A connection grant's record (#592), as `grantToConnection` writes it. */
export interface ConnectionGrantRecord {
  connectionId: string;
  tenantId: string;
  vertical: string;
  permission: string;
  scopeId: string | null;
  /** #4857: the one entity of `scopeId` the key is held on, as `<entityType>:<entityId>`; absent, the whole target. */
  entity?: string | null;
  expiresAt: string | null;
  grantedBy: string;
  grantedAt: string;
}

/** A store a unit writes: its SQL, and the keys it wrote (the object records them owed). */
export interface ConnectionStore {
  sql: SqlStorage;
  touched?(table: string, key: readonly string[]): void;
}

export interface ConnectionInsert {
  id: string;
  tenantId: string;
  vertical: string;
  provider: string;
  label: string;
  externalAccountRef: string | null;
  scopes: string;
  expiresAt: string | null;
  createdBy: string;
  createdAt: string;
  keyId: string;
  ciphertext: string;
  ownerScopeId: string | null;
}

export interface ConnectionKeyInsert {
  connectionId: string;
  keyId: string;
  publicKey: string;
  wrappedKeyId: string;
  wrappedPrivate: string;
  createdAt: string;
}

export interface ConnectionKeyRow {
  key_id: string;
  public_key: string;
  wrapped_key_id: string;
  wrapped_private: string;
  retired_at: string | null;
}

export interface ConnectionFilter {
  connectionId?: string;
  tenantId?: string;
  vertical?: string;
  provider?: string;
  externalAccountRef?: string;
  /** A scope id: that scope's own connections; `null`: the tenant-owned ones (#2732). */
  ownerScopeId?: string | null;
  /** That scope's own connections and the tenant-owned ones, in one read (`connectionFilter`). */
  ownerScopeOrTenant?: string;
  includeRevoked?: boolean;
}

export interface ConnectionIdentity {
  tenantId: string;
  vertical: string;
  provider: string;
}

export type LiveConnectionRow = ConnectionDoRow & { key_id: string; ciphertext: string };

// -- reads ------------------------------------------------------------------

export function readConnectionIn(sql: SqlStorage, id: string): ConnectionDoRow | undefined {
  return sql.exec(`SELECT * FROM _substrat_connections WHERE id = ?`, id).toArray()[0] as unknown as ConnectionDoRow | undefined;
}

/** The tenant of a minted mail tag in this store, a revoked address's included (its tag is never reused). */
export function mailAddressTenantIn(sql: SqlStorage, tag: string): string | null {
  const row = sql.exec(`SELECT tenant_id FROM _substrat_connections WHERE provider = ? AND external_account_ref = ? LIMIT 1`, MAIL_IN_PROVIDER, tag).toArray()[0] as { tenant_id: string } | undefined;
  return row?.tenant_id ?? null;
}

/** This connection's key rows — every one, current and retired (#687). */
export function readConnectionKeysIn(sql: SqlStorage, connectionId: string): ConnectionKeyRow[] {
  return sql
    .exec(`SELECT key_id, public_key, wrapped_key_id, wrapped_private, retired_at FROM _substrat_connection_keys WHERE connection_id = ?`, connectionId)
    .toArray() as unknown as ConnectionKeyRow[];
}

export function listConnectionsIn(sql: SqlStorage, filter: ConnectionFilter): ConnectionDoRow[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filter.tenantId) (where.push('tenant_id = ?'), params.push(filter.tenantId));
  if (filter.connectionId !== undefined) (where.push('id = ?'), params.push(filter.connectionId));
  if (filter.vertical) (where.push('vertical = ?'), params.push(filter.vertical));
  if (filter.provider) (where.push('provider = ?'), params.push(filter.provider));
  if (filter.externalAccountRef) (where.push('external_account_ref = ?'), params.push(filter.externalAccountRef));
  if (filter.ownerScopeId === null) where.push('owner_scope_id IS NULL');
  else if (filter.ownerScopeId) (where.push('owner_scope_id = ?'), params.push(filter.ownerScopeId));
  if (filter.ownerScopeOrTenant) (where.push('(owner_scope_id = ? OR owner_scope_id IS NULL)'), params.push(filter.ownerScopeOrTenant));
  if (!filter.includeRevoked) where.push('revoked_at IS NULL');
  return sql
    .exec(`SELECT * FROM _substrat_connections ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY tenant_id, vertical, provider`, ...params)
    .toArray() as unknown as ConnectionDoRow[];
}

/** The live connection for a triple (narrowed to one account when given), plus its sealed blob — the connector read. */
export function readLiveConnectionIn(
  sql: SqlStorage,
  tenantId: string,
  vertical: string,
  provider: string,
  externalAccountRef?: string,
  ownerScopeId?: string,
): LiveConnectionRow | undefined {
  // #2732: a scope's own connection only when its owner is named (scope-host.ts).
  const rows = sql
    .exec(
      `SELECT c.*, s.key_id, s.ciphertext
       FROM _substrat_connections c
       JOIN _substrat_connection_secrets s ON s.connection_id = c.id
       WHERE c.tenant_id = ? AND c.vertical = ? AND c.provider = ? AND c.revoked_at IS NULL
       ${externalAccountRef === undefined ? '' : 'AND c.external_account_ref = ?'}
       AND ${ownerScopeId === undefined ? 'c.owner_scope_id IS NULL' : 'c.owner_scope_id = ?'}
       LIMIT 2`,
      tenantId,
      vertical,
      provider,
      ...(externalAccountRef === undefined ? [] : [externalAccountRef]),
      ...(ownerScopeId === undefined ? [] : [ownerScopeId]),
    )
    .toArray() as unknown as LiveConnectionRow[];
  // Several live accounts and no selector: failing beats acting against an
  // arbitrary one of the tenant's provider accounts (scope-host.ts).
  if (rows.length > 1) {
    throw new Error(
      `tenant ${tenantId} has multiple live '${provider}' connections for app ` +
        `'${vertical}' — pass externalAccountRef to select one`,
    );
  }
  return rows[0];
}

export function getConnectorStateIn(sql: SqlStorage, id: string, key: string): string | undefined {
  const row = sql
    .exec(`SELECT value FROM _substrat_connector_state WHERE connection_id = ? AND state_key = ?`, id, key)
    .toArray()[0] as unknown as { value: string } | undefined;
  return row?.value;
}

export function listConnectorStateIn(sql: SqlStorage, id: string, prefix?: string): { key: string; value: string }[] {
  const rows = sql
    .exec(`SELECT state_key, value FROM _substrat_connector_state WHERE connection_id = ? ORDER BY state_key`, id)
    .toArray() as unknown as { state_key: string; value: string }[];
  // Prefix filter in JS on the coordinator side — the per-connection key space
  // is small, and it avoids LIKE/GLOB escaping on caller-supplied prefixes.
  return rows.filter((r) => !prefix || r.state_key.startsWith(prefix)).map((r) => ({ key: r.state_key, value: r.value }));
}

// -- writes -----------------------------------------------------------------

/**
 * The record and its sealed credential, or why not: live-uniqueness is per ACCOUNT and OWNER (COALESCEd
 * like the index): a provider without account refs stays a singleton; a multi-namespace provider may
 * hold one live connection per external account; a scope's own connection (#2732) is keyed apart from
 * the tenant's. A refusal writes nothing.
 */
export function insertConnectionIn(store: ConnectionStore, row: ConnectionInsert): { refused?: string } {
  const live = store.sql
    .exec(
      `SELECT id FROM _substrat_connections
       WHERE tenant_id = ? AND vertical = ? AND provider = ?
         AND COALESCE(external_account_ref, '') = COALESCE(?, '')
         AND COALESCE(owner_scope_id, '') = COALESCE(?, '') AND revoked_at IS NULL`,
      row.tenantId,
      row.vertical,
      row.provider,
      row.externalAccountRef,
      row.ownerScopeId,
    )
    .toArray()[0] as unknown as { id: string } | undefined;
  if (live) {
    const account = row.externalAccountRef ? ` under account '${row.externalAccountRef}'` : '';
    const owner = row.ownerScopeId ? ` owned by scope ${row.ownerScopeId}` : '';
    return {
      refused:
        `tenant ${row.tenantId} already has a live '${row.provider}' connection ` +
        `for app '${row.vertical}'${account}${owner} — revoke it before connecting another`,
    };
  }
  store.sql.exec(
    `INSERT INTO _substrat_connections
       (id, tenant_id, vertical, provider, label, status, external_account_ref,
        scopes, expires_at, last_ok_at, last_error, last_error_at,
        created_by, created_at, revoked_at, owner_scope_id)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, NULL, NULL, NULL, ?, ?, NULL, ?)`,
    row.id,
    row.tenantId,
    row.vertical,
    row.provider,
    row.label,
    row.externalAccountRef,
    row.scopes,
    row.expiresAt,
    row.createdBy,
    row.createdAt,
    row.ownerScopeId,
  );
  store.sql.exec(
    `INSERT INTO _substrat_connection_secrets (connection_id, key_id, ciphertext, updated_at) VALUES (?, ?, ?, ?)`,
    row.id,
    row.keyId,
    row.ciphertext,
    row.createdAt,
  );
  store.touched?.(CONNECTIONS, [row.id]);
  store.touched?.(CONNECTION_SECRETS, [row.id]);
  return {};
}

/** A re-sealed credential: the secret replaced, and the record back to `active` with the new expiry. */
export function updateConnectionSecretIn(store: ConnectionStore, id: string, keyId: string, ciphertext: string, expiresAt: string | null, at: string): void {
  const secret = store.sql.exec(
    `UPDATE _substrat_connection_secrets SET key_id = ?, ciphertext = ?, updated_at = ? WHERE connection_id = ?`,
    keyId,
    ciphertext,
    at,
    id,
  ).rowsWritten;
  const record = store.sql.exec(
    `UPDATE _substrat_connections SET status = 'active', expires_at = ?, last_error = NULL, last_error_at = NULL WHERE id = ?`,
    expiresAt,
    id,
  ).rowsWritten;
  if (secret > 0) store.touched?.(CONNECTION_SECRETS, [id]);
  if (record > 0) store.touched?.(CONNECTIONS, [id]);
}

/** Move a live connection to a release if it still holds `from` (null: none chosen). Answers whether it moved. */
export function selectConnectorReleaseIn(store: ConnectionStore, id: string, from: string | null, to: string): boolean {
  const moved = store.sql.exec(
    `UPDATE _substrat_connections SET release_digest = ? WHERE id = ? AND revoked_at IS NULL AND release_digest IS ?`,
    to,
    id,
    from,
  ).rowsWritten > 0;
  if (moved) store.touched?.(CONNECTIONS, [id]);
  return moved;
}

/**
 * Tombstone the connection and DELETE the sealed blob and the connector's state. The row is evidence
 * that a grant existed (K-21); the usable credential would only be a liability. Answers false when
 * already revoked; throws when there is no such connection. With `grants`, its grants tombstone too
 * (#592) — in the directory, which holds them; an object leaves them to the directory
 * (`CarriedWrite`'s `connectionRevoked`).
 */
export function revokeConnectionIn(store: ConnectionStore, id: string, at: string, grants: boolean): boolean {
  const row = readConnectionIn(store.sql, id);
  if (!row) throw new Error(`connection not found: ${id}`);
  if (row.revoked_at) return false;
  store.sql.exec(`UPDATE _substrat_connections SET status = 'revoked', revoked_at = ? WHERE id = ?`, at, id);
  store.touched?.(CONNECTIONS, [id]);
  if (store.sql.exec(`DELETE FROM _substrat_connection_secrets WHERE connection_id = ?`, id).rowsWritten > 0) store.touched?.(CONNECTION_SECRETS, [id]);
  // Connector state dies with the connection — its private bookkeeping.
  const state = store.sql.exec(`DELETE FROM _substrat_connector_state WHERE connection_id = ? RETURNING state_key`, id).toArray() as { state_key: string }[];
  for (const s of state) store.touched?.(CONNECTOR_STATE, [id, s.state_key]);
  // #592: its grants tombstone (K-21 — evidence, not roster). Absent from the
  // next gather, so no later provision/reconcile delivers them again.
  if (grants) tombstoneConnectionGrantsIn(store, id, at);
  return true;
}

/** #592: a revoked connection's live grant records tombstone at its revoke time, in both tables (#4857). Idempotent. */
export function tombstoneConnectionGrantsIn(store: ConnectionStore, id: string, at: string): void {
  const rows = store.sql
    .exec(`UPDATE _substrat_connection_grants SET revoked_at = ? WHERE connection_id = ? AND revoked_at IS NULL RETURNING permission, scope_id`, at, id)
    .toArray() as { permission: string; scope_id: string | null }[];
  for (const r of rows) store.touched?.(CONNECTION_GRANTS, connectionGrantKeyOf(id, r.permission, r.scope_id));
  const narrowed = store.sql
    .exec(`UPDATE _substrat_connection_entity_grants SET revoked_at = ? WHERE connection_id = ? AND revoked_at IS NULL RETURNING permission, scope_id`, at, id)
    .toArray() as { permission: string; scope_id: string }[];
  for (const r of narrowed) store.touched?.(CONNECTION_ENTITY_GRANTS, [id, r.permission, r.scope_id]);
}

/**
 * Record a connection grant (#592), upserting in place on re-grant (the unique (connection, permission,
 * target) index, which is also the row's key). This row is what provision/reconcile gather FROM; the
 * tuple stays the only thing the permission checker reads.
 *
 * #4857: a grant on one entity (`entity`, as `<entityType>:<entityId>`) is recorded in
 * `_substrat_connection_entity_grants` instead, which code from before the entity existed never reads, so
 * a control plane rolled back cannot deliver it as a scope-wide grant. The key is live on one target, so
 * the record is live in one table: the other table's row for the same (connection, permission, scope) is
 * tombstoned first.
 */
export function recordConnectionGrantIn(store: ConnectionStore, row: ConnectionGrantRecord): void {
  if (row.scopeId) {
    const other = row.entity ? CONNECTION_GRANTS : CONNECTION_ENTITY_GRANTS;
    const moved =
      store.sql.exec(
        `UPDATE ${other} SET revoked_at = ?
         WHERE connection_id = ? AND permission = ? AND scope_id = ? AND revoked_at IS NULL`,
        row.grantedAt,
        row.connectionId,
        row.permission,
        row.scopeId,
      ).rowsWritten > 0;
    if (moved) {
      store.touched?.(other, other === CONNECTION_GRANTS
        ? connectionGrantKeyOf(row.connectionId, row.permission, row.scopeId)
        : [row.connectionId, row.permission, row.scopeId]);
    }
  }
  if (row.entity) {
    if (!row.scopeId) throw new Error('a connection grant on an entity names a scope: entity grants are scope-local');
    store.sql.exec(
      `INSERT OR REPLACE INTO _substrat_connection_entity_grants
         (connection_id, tenant_id, vertical, permission, scope_id, entity, expires_at,
          granted_by, granted_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      row.connectionId,
      row.tenantId,
      row.vertical,
      row.permission,
      row.scopeId,
      row.entity,
      row.expiresAt,
      row.grantedBy,
      row.grantedAt,
    );
    store.touched?.(CONNECTION_ENTITY_GRANTS, [row.connectionId, row.permission, row.scopeId]);
    return;
  }
  store.sql.exec(
    `INSERT OR REPLACE INTO _substrat_connection_grants
       (connection_id, tenant_id, vertical, permission, scope_id, expires_at,
        granted_by, granted_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    row.connectionId,
    row.tenantId,
    row.vertical,
    row.permission,
    row.scopeId,
    row.expiresAt,
    row.grantedBy,
    row.grantedAt,
  );
  store.touched?.(CONNECTION_GRANTS, connectionGrantKeyOf(row.connectionId, row.permission, row.scopeId));
}

/**
 * #2526: a scope-level grant's record tombstoned, after the scope's tuple was delivered gone. Answers
 * whether the record moved. #4857: in whichever table holds it, the scope or one entity of it.
 */
export function revokeConnectionGrantIn(
  store: ConnectionStore,
  row: { connectionId: string; tenantId: string; permission: string; scopeId: string; revokedAt: string },
): boolean {
  let changed = false;
  for (const table of [CONNECTION_GRANTS, CONNECTION_ENTITY_GRANTS]) {
    const moved =
      store.sql.exec(
        `UPDATE ${table} SET revoked_at = ?
         WHERE connection_id = ? AND tenant_id = ? AND permission = ? AND scope_id = ? AND revoked_at IS NULL`,
        row.revokedAt,
        row.connectionId,
        row.tenantId,
        row.permission,
        row.scopeId,
      ).rowsWritten > 0;
    if (!moved) continue;
    changed = true;
    store.touched?.(table, table === CONNECTION_GRANTS
      ? connectionGrantKeyOf(row.connectionId, row.permission, row.scopeId)
      : [row.connectionId, row.permission, row.scopeId]);
  }
  return changed;
}

/**
 * The tenant's LIVE connection grants (#592) — the provision/reconcile gather read. #4857: the keys held
 * on one entity, from their own table, beside the scope-wide and tenant-wide ones. With `takenBackOn`, the
 * grants taken back on that scope and not given again (`CONNECTION_GRANTS_TAKEN_BACK_SQL`).
 */
export function listConnectionGrantsIn(sql: SqlStorage, tenantId: string, takenBackOn?: string): ConnectionGrantDoRow[] {
  if (takenBackOn !== undefined) {
    return sql.exec(CONNECTION_GRANTS_TAKEN_BACK_SQL, tenantId, takenBackOn, tenantId, takenBackOn).toArray() as unknown as ConnectionGrantDoRow[];
  }
  return sql
    .exec(
      `SELECT connection_id, tenant_id, vertical, permission, scope_id, NULL AS entity,
              expires_at, granted_by, granted_at, revoked_at
         FROM _substrat_connection_grants
        WHERE tenant_id = ? AND revoked_at IS NULL
       UNION ALL
       SELECT connection_id, tenant_id, vertical, permission, scope_id, entity,
              expires_at, granted_by, granted_at, revoked_at
         FROM _substrat_connection_entity_grants
        WHERE tenant_id = ? AND revoked_at IS NULL
       ORDER BY connection_id, permission`,
      tenantId,
      tenantId,
    )
    .toArray() as unknown as ConnectionGrantDoRow[];
}

/**
 * The connection a grant names, judged: live, and in the grant's tenant. Answers why not, or the
 * connection. The same words wherever it is judged, so a refusal reads alike in either store.
 */
export function judgeGrantConnection(row: { connectionId: string; tenantId: string }, conn: ConnectionDoRow | undefined): { refused: string } | { conn: ConnectionDoRow } {
  if (!conn) return { refused: `connection not found: ${row.connectionId}` };
  if (conn.revoked_at) return { refused: `connection ${row.connectionId} is revoked — grant nothing to it` };
  if (conn.tenant_id !== row.tenantId) {
    return { refused: `connection ${row.connectionId} belongs to tenant ${conn.tenant_id} and cannot be granted anything in ${row.tenantId}` };
  }
  return { conn };
}

/** A scope node's grant: the scope runs the connection's vertical, or why not. */
export function scopeVerticalRefusal(connectionId: string, conn: ConnectionDoRow, scopeId: string, scopeVertical: string | null): string | null {
  if (scopeVertical === conn.vertical) return null;
  return `connection ${connectionId} is for app '${conn.vertical}' and scope ${scopeId} runs '${scopeVertical ?? 'none'}'`;
}

/**
 * Insert a minted keypair, returning the CURRENT key after the write (#687). Two provisions of the
 * same tenant can mint at once, and the loser must adopt the winner's key: `OR IGNORE` against the
 * partial-unique index makes losing silent, and the re-read makes it correct.
 */
export function insertConnectionKeyIn(store: ConnectionStore, row: ConnectionKeyInsert): { key_id: string; public_key: string } | undefined {
  const inserted = store.sql.exec(
    `INSERT OR IGNORE INTO _substrat_connection_keys
       (connection_id, key_id, public_key, wrapped_key_id, wrapped_private, created_at, retired_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL)`,
    row.connectionId,
    row.keyId,
    row.publicKey,
    row.wrappedKeyId,
    row.wrappedPrivate,
    row.createdAt,
  ).rowsWritten;
  if (inserted > 0) store.touched?.(CONNECTION_KEYS, [row.connectionId, row.keyId]);
  return store.sql
    .exec(`SELECT key_id, public_key FROM _substrat_connection_keys WHERE connection_id = ? AND retired_at IS NULL`, row.connectionId)
    .toArray()[0] as unknown as { key_id: string; public_key: string } | undefined;
}

/**
 * Settle the health line, and answer with the row's identity (#1691), read from the ROW rather than
 * from anything the caller handed in. `null` when no row has that id. Written on change (the kernel's
 * `CONNECTION_USE_WINDOW`): a use the line already says, stamped within the window, writes nothing.
 */
export function recordConnectionUseIn(store: ConnectionStore, id: string, error: string | null, at: string): ConnectionIdentity | null {
  const restampBefore = CONNECTION_USE_WINDOW.restampBefore(at);
  const message = error?.slice(0, 2000) ?? null;
  const written =
    message === null
      ? store.sql.exec(
          `UPDATE _substrat_connections
           SET last_ok_at = ?, last_error = NULL, last_error_at = NULL,
               status = CASE WHEN status = 'error' THEN 'active' ELSE status END
           WHERE id = ? AND ${CONNECTION_USE_WINDOW.okChanges}`,
          at,
          id,
          restampBefore,
        ).rowsWritten
      : store.sql.exec(
          `UPDATE _substrat_connections
           SET last_error = ?, last_error_at = ?,
               status = CASE WHEN status = 'revoked' THEN status ELSE 'error' END
           WHERE id = ? AND ${CONNECTION_USE_WINDOW.errorChanges}`,
          message,
          at,
          id,
          message,
          restampBefore,
        ).rowsWritten;
  if (written > 0) store.touched?.(CONNECTIONS, [id]);
  const row = store.sql.exec(`SELECT tenant_id, vertical, provider FROM _substrat_connections WHERE id = ?`, id).toArray()[0] as
    | { tenant_id: string; vertical: string; provider: string }
    | undefined;
  return row ? { tenantId: row.tenant_id, vertical: row.vertical, provider: row.provider } : null;
}

/**
 * #4828: a revoked connection's state takes no more writes. The revoke deleted it, and a sweep that
 * read the connection before the revoke would otherwise land state for a connection nobody can use
 * (a fence on a lease row the revoke deleted reads as free). Refused rather than dropped, so the sweep
 * ends saying why. A connection this store has no row for is left as before.
 */
function refuseRevokedConnectorState(store: ConnectionStore, id: string): void {
  const row = store.sql.exec(`SELECT revoked_at FROM _substrat_connections WHERE id = ?`, id).toArray()[0] as { revoked_at: string | null } | undefined;
  if (row?.revoked_at) throw new Error(`connection ${id} is revoked: its connector state takes no more writes`);
}

export function putConnectorStateIn(store: ConnectionStore, id: string, key: string, value: string, at: string): void {
  refuseRevokedConnectorState(store, id);
  const written = store.sql.exec(
    `INSERT INTO _substrat_connector_state (connection_id, state_key, value, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (connection_id, state_key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
     WHERE _substrat_connector_state.value IS NOT excluded.value`,
    id,
    key,
    value,
    at,
  ).rowsWritten;
  // Written on change: the same value again writes nothing. `updated_at` is read by nobody (the
  // sweep lease keeps its own deadline in its value), so it is no heartbeat this skips.
  if (written > 0) store.touched?.(CONNECTOR_STATE, [id, key]);
}

/** Compare-and-set, atomic because the unit runs with no other call between its read and its write. `expected` null: only if absent. */
export function swapConnectorStateIn(store: ConnectionStore, id: string, key: string, expected: string | null, value: string, at: string): boolean {
  refuseRevokedConnectorState(store, id);
  const cursor =
    expected === null
      ? store.sql.exec(
          `INSERT INTO _substrat_connector_state (connection_id, state_key, value, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (connection_id, state_key) DO NOTHING`,
          id,
          key,
          value,
          at,
        )
      : store.sql.exec(
          `UPDATE _substrat_connector_state SET value = ?, updated_at = ? WHERE connection_id = ? AND state_key = ? AND value = ?`,
          value,
          at,
          id,
          key,
          expected,
        );
  const swapped = cursor.rowsWritten > 0;
  if (swapped) store.touched?.(CONNECTOR_STATE, [id, key]);
  return swapped;
}

/** Put every one of `writes` only if `fenceKey` still holds `expected` (null: only if absent). In the caller's transaction. */
export function putConnectorStateFencedIn(
  store: ConnectionStore,
  id: string,
  fenceKey: string,
  expected: string | null,
  writes: readonly { key: string; value: string }[],
  at: string,
): boolean {
  refuseRevokedConnectorState(store, id);
  const held = getConnectorStateIn(store.sql, id, fenceKey);
  if (expected === null ? held !== undefined : held !== expected) return false;
  for (const w of writes) putConnectorStateIn(store, id, w.key, w.value, at);
  return true;
}

// -- step 3e: the units and reads a cut-over tenant's object runs ----------------

/** An admin row as the host minted it: opaque here, written by whichever store the unit ran in. */
export interface ConnectionAdminEntry {
  id: string;
  [field: string]: unknown;
}

/**
 * One unit of the seventh family, as the directory hands it to a cut-over tenant's object. Every one
 * names its connection; the object refuses one whose connection is another tenant's.
 */
export type ConnectionOp =
  | { kind: 'insertConnection'; row: ConnectionInsert; audit: ConnectionAdminEntry | null }
  | { kind: 'updateConnectionSecret'; id: string; keyId: string; ciphertext: string; expiresAt: string | null; at: string; audit: ConnectionAdminEntry | null }
  | { kind: 'selectConnectorRelease'; id: string; from: string | null; to: string; audit: ConnectionAdminEntry }
  | { kind: 'revokeConnection'; id: string; at: string; audit: ConnectionAdminEntry | null }
  | { kind: 'insertConnectionKey'; row: ConnectionKeyInsert }
  | { kind: 'recordConnectionUse'; id: string; error: string | null; at: string }
  | { kind: 'putConnectorState'; id: string; key: string; value: string; at: string }
  | { kind: 'swapConnectorState'; id: string; key: string; expected: string | null; value: string; at: string }
  | { kind: 'putConnectorStateFenced'; id: string; fenceKey: string; expected: string | null; writes: { key: string; value: string }[]; at: string }
  // The eighth family: a connection's grants, for a tenant whose flip froze them in. A revocation
  // tombstones them with it, in one unit; a kind of its own, so an object that predates the family
  // writes nothing (it answers no `connection`) rather than leave the grants live.
  | { kind: 'revokeConnectionWithGrants'; id: string; at: string; audit: ConnectionAdminEntry | null }
  /**
   * `grantToConnection`'s record, judged against the connection held here. A scope node carries the
   * vertical of the scope as the directory read it (`scopeVertical`, null when it runs none): scopes are
   * still the directory's. A tenant node writes its tenant tuple here too.
   */
  | {
      kind: 'grantConnection';
      row: Omit<ConnectionGrantRecord, 'vertical'>;
      scopeVertical: string | null;
      audit: ConnectionAdminEntry;
    }
  | {
      kind: 'revokeConnectionGrant';
      row: { connectionId: string; tenantId: string; permission: string; scopeId: string; revokedAt: string; tupleChanged: boolean };
      audit: ConnectionAdminEntry;
    };


/**
 * What each answers, under one key so the directory can tell an object that ran it from one that
 * predates the family: an insert or a revocation its refusal as data (so the directory rethrows it as
 * it would have), a revocation whether it changed, a key the current one, a use the row's identity,
 * a compare-and-set whether it swapped.
 */
export type ConnectionOpResult = {
  connection:
    | { inserted: true }
    | { refused: string }
    | { missing: string }
    | { changed: boolean }
    | { key: { key_id: string; public_key: string } | null }
    | { identity: ConnectionIdentity | null }
    | { swapped: boolean }
    | { granted: { vertical: string } };
};

/** A connection this object holds names its tenant: one of another tenant's is not this object's to run. */
function sameTenant(sql: SqlStorage, tenantId: string, id: string): void {
  const held = sql.exec(`SELECT tenant_id FROM _substrat_connections WHERE id = ?`, id).toArray()[0] as { tenant_id: string } | undefined;
  if (held && held.tenant_id !== tenantId) throw new Error(`connection ${id} of ${held.tenant_id} is not ${tenantId}'s`);
}

/** An admin row completed with the connection's vertical and provider, as the directory writes a grant's. */
const grantAudit = (audit: ConnectionAdminEntry, conn: ConnectionDoRow): ConnectionAdminEntry => ({
  ...audit,
  vertical: conn.vertical,
  after: { ...((audit['after'] ?? {}) as Record<string, unknown>), provider: conn.provider },
});

/**
 * Run one unit in the caller's transaction, its admin row handed to `admin` when it changed something.
 * `tenantTuple` writes a tenant-level tuple, which a tenant node's grant writes beside its record.
 */
export function runConnectionOp(
  store: ConnectionStore,
  admin: (entry: ConnectionAdminEntry) => void,
  tenantId: string,
  op: ConnectionOp,
  tenantTuple?: (subject: string, relation: string, object: string, expiresAt: string | null) => void,
): ConnectionOpResult {
  switch (op.kind) {
    case 'insertConnection': {
      if (op.row.tenantId !== tenantId) throw new Error(`a connection of ${op.row.tenantId} is not ${tenantId}'s`);
      sameTenant(store.sql, tenantId, op.row.id);
      const out = insertConnectionIn(store, op.row);
      if (out.refused !== undefined) return { connection: { refused: out.refused } };
      if (op.audit) admin(op.audit);
      return { connection: { inserted: true } };
    }
    case 'updateConnectionSecret':
      sameTenant(store.sql, tenantId, op.id);
      updateConnectionSecretIn(store, op.id, op.keyId, op.ciphertext, op.expiresAt, op.at);
      // As the directory: a re-seal is audited whether or not a row moved.
      if (op.audit) admin(op.audit);
      return { connection: { changed: true } };
    case 'selectConnectorRelease': {
      sameTenant(store.sql, tenantId, op.id);
      const changed = selectConnectorReleaseIn(store, op.id, op.from, op.to);
      if (changed) admin(op.audit);
      return { connection: { changed } };
    }
    case 'revokeConnection': {
      sameTenant(store.sql, tenantId, op.id);
      // An absent connection is answered as data, before any write, so the directory rethrows it as it
      // would have. Anything the revocation itself throws propagates, and its transaction rolls back.
      if (!readConnectionIn(store.sql, op.id)) return { connection: { missing: `connection not found: ${op.id}` } };
      const changed = revokeConnectionIn(store, op.id, op.at, false);
      if (changed && op.audit) admin(op.audit);
      return { connection: { changed } };
    }
    case 'revokeConnectionWithGrants': {
      sameTenant(store.sql, tenantId, op.id);
      if (!readConnectionIn(store.sql, op.id)) return { connection: { missing: `connection not found: ${op.id}` } };
      const changed = revokeConnectionIn(store, op.id, op.at, true);
      if (changed && op.audit) admin(op.audit);
      return { connection: { changed } };
    }
    case 'grantConnection': {
      if (op.row.tenantId !== tenantId) throw new Error(`a grant of ${op.row.tenantId} is not ${tenantId}'s`);
      const judged = judgeGrantConnection(op.row, readConnectionIn(store.sql, op.row.connectionId));
      if ('refused' in judged) return { connection: { refused: judged.refused } };
      const { conn } = judged;
      if (op.row.scopeId) {
        const refused = scopeVerticalRefusal(op.row.connectionId, conn, op.row.scopeId, op.scopeVertical);
        if (refused) return { connection: { refused } };
      } else if (!tenantTuple) {
        throw new Error('a tenant-level connection grant writes a tenant tuple, which this store was not handed');
      }
      recordConnectionGrantIn(store, { ...op.row, vertical: conn.vertical });
      if (!op.row.scopeId) tenantTuple!(`connection:${op.row.connectionId}`, `granted:${op.row.permission}`, `tenant:${tenantId}`, op.row.expiresAt);
      admin(grantAudit(op.audit, conn));
      return { connection: { granted: { vertical: conn.vertical } } };
    }
    case 'revokeConnectionGrant': {
      if (op.row.tenantId !== tenantId) throw new Error(`a grant of ${op.row.tenantId} is not ${tenantId}'s`);
      sameTenant(store.sql, tenantId, op.row.connectionId);
      const conn = readConnectionIn(store.sql, op.row.connectionId);
      if (!conn) return { connection: { missing: `connection not found: ${op.row.connectionId}` } };
      const changed = revokeConnectionGrantIn(store, op.row);
      if (changed || op.row.tupleChanged) admin(grantAudit(op.audit, conn));
      return { connection: { changed } };
    }
    case 'insertConnectionKey':
      sameTenant(store.sql, tenantId, op.row.connectionId);
      return { connection: { key: insertConnectionKeyIn(store, op.row) ?? null } };
    case 'recordConnectionUse':
      sameTenant(store.sql, tenantId, op.id);
      return { connection: { identity: recordConnectionUseIn(store, op.id, op.error, op.at) } };
    case 'putConnectorState':
      sameTenant(store.sql, tenantId, op.id);
      putConnectorStateIn(store, op.id, op.key, op.value, op.at);
      return { connection: { swapped: true } };
    case 'swapConnectorState':
      sameTenant(store.sql, tenantId, op.id);
      return { connection: { swapped: swapConnectorStateIn(store, op.id, op.key, op.expected, op.value, op.at) } };
    case 'putConnectorStateFenced':
      sameTenant(store.sql, tenantId, op.id);
      return { connection: { swapped: putConnectorStateFencedIn(store, op.id, op.fenceKey, op.expected, op.writes, op.at) } };
  }
}

/** The family's reads, answered from a cut-over tenant's object. Absent is `null`: `undefined` is not a value every hop keeps. */
export type ConnectionRead =
  | { kind: 'connection'; id: string }
  | { kind: 'connectionKeys'; id: string }
  | { kind: 'connections'; filter: ConnectionFilter }
  | { kind: 'liveConnection'; vertical: string; provider: string; externalAccountRef?: string; ownerScopeId?: string }
  | { kind: 'connectorState'; id: string; key: string }
  | { kind: 'connectorStates'; id: string; prefix?: string }
  | { kind: 'connectionGrants'; takenBackOn?: string };


export function runConnectionRead(
  sql: SqlStorage,
  tenantId: string,
  q: ConnectionRead,
): ConnectionDoRow | ConnectionDoRow[] | ConnectionKeyRow[] | LiveConnectionRow | ConnectionGrantDoRow[] | string | { key: string; value: string }[] | null {
  switch (q.kind) {
    case 'connection': {
      const row = readConnectionIn(sql, q.id);
      return row && row.tenant_id === tenantId ? row : null;
    }
    case 'connectionKeys':
      sameTenant(sql, tenantId, q.id);
      return readConnectionKeysIn(sql, q.id);
    case 'connections':
      if (q.filter.tenantId !== tenantId) throw new Error(`a connection list must name ${tenantId}`);
      return listConnectionsIn(sql, q.filter);
    case 'liveConnection':
      return readLiveConnectionIn(sql, tenantId, q.vertical, q.provider, q.externalAccountRef, q.ownerScopeId) ?? null;
    case 'connectorState':
      sameTenant(sql, tenantId, q.id);
      return getConnectorStateIn(sql, q.id, q.key) ?? null;
    case 'connectorStates':
      sameTenant(sql, tenantId, q.id);
      return listConnectorStateIn(sql, q.id, q.prefix);
    case 'connectionGrants':
      return listConnectionGrantsIn(sql, tenantId, q.takenBackOn);
  }
}
