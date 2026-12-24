/**
 * A tenant's identity links (`_substrat_identities`, K-22/K-23: an external subject bound to a principal
 * in the tenant), as SQL over any store that holds the table: the one directory (`ControlPlaneDO`) and,
 * for a tenant whose directory reads are cut over (K-68 step 3e, `directory-cutover.ts`), the tenant's
 * own `TenantDirectoryDO`. Both run these functions, so a link is judged a no-op or a conflict, and an
 * unlink removes the same rows, wherever it lands.
 *
 * The cross-tenant reads ("which tenants does this login belong to": `identityTenants`,
 * `identityMemberships`) are not here. They read every tenant's links at once, which no tenant's object
 * holds, so they stay on the directory, whose copy of a cut-over tenant's links is the fallback.
 */
import { substratError } from '@substrat-run/contracts';

export const IDENTITIES = '_substrat_identities';

/** One identity link as `dumpTenantIdentities` reads it (identity-link projection, #406). */
export interface IdentityRow {
  provider: string;
  external_id: string;
  principal_id: string;
  scope_id: string | null;
}

/** A store the unit writes: its SQL, and the keys it wrote (the object records them owed). */
export interface IdentityStore {
  sql: SqlStorage;
  touched?(table: string, key: readonly string[]): void;
}

export function resolveIdentityIn(
  sql: SqlStorage,
  tenantId: string,
  provider: string,
  externalId: string,
): { principal: string; scopeId: string | null } | undefined {
  const row = sql
    .exec(
      `SELECT principal_id, scope_id FROM _substrat_identities
       WHERE tenant_id = ? AND provider = ? AND external_id = ?`,
      tenantId,
      provider,
      externalId,
    )
    .toArray()[0] as unknown as { principal_id: string; scope_id: string | null } | undefined;
  if (!row) return undefined;
  return { principal: row.principal_id, scopeId: row.scope_id };
}

export function dumpIdentityRows(sql: SqlStorage, tenantId: string): IdentityRow[] {
  return sql
    .exec(`SELECT provider, external_id, principal_id, scope_id FROM _substrat_identities WHERE tenant_id = ?`, tenantId)
    .toArray() as unknown as IdentityRow[];
}

/**
 * Bind `provider:externalId` to `principal` in the tenant, in the caller's transaction. False when the
 * same binding is already held (a no-op, not audited upstream); a conflict when another principal holds it.
 */
export function linkIdentityIn(
  store: IdentityStore,
  provider: string,
  externalId: string,
  principal: string,
  tenantId: string,
  scopeId: string | null,
  createdAt: string,
): boolean {
  const existing = store.sql
    .exec(
      `SELECT principal_id FROM _substrat_identities
       WHERE tenant_id = ? AND provider = ? AND external_id = ?`,
      tenantId,
      provider,
      externalId,
    )
    .toArray()[0] as unknown as { principal_id: string } | undefined;
  if (existing) {
    if (existing.principal_id === principal) return false;
    throw substratError('conflict', `identity ${provider}:${externalId} in tenant ${tenantId} is already bound to ${existing.principal_id}`);
  }
  store.sql.exec(
    `INSERT INTO _substrat_identities
       (provider, external_id, principal_id, tenant_id, scope_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    provider,
    externalId,
    principal,
    tenantId,
    scopeId,
    createdAt,
  );
  store.touched?.(IDENTITIES, [tenantId, provider, externalId]);
  return true;
}

/**
 * Name `scopeId` on one link that names no scope yet, in the caller's transaction: one statement, so the
 * link is never absent while it moves. Only the link `provider:externalId` held for `principal` with no
 * scope is changed; false when there is none (another principal holds it, it names a scope already, or
 * it is gone), so a link naming another scope is never moved and a repeat is a no-op.
 */
export function scopeIdentityLinkIn(
  store: IdentityStore,
  tenantId: string,
  provider: string,
  externalId: string,
  principal: string,
  scopeId: string,
): boolean {
  const changed = store.sql.exec(
    `UPDATE _substrat_identities SET scope_id = ?
     WHERE tenant_id = ? AND provider = ? AND external_id = ? AND principal_id = ? AND scope_id IS NULL`,
    scopeId,
    tenantId,
    provider,
    externalId,
    principal,
  ).rowsWritten;
  if (changed === 0) return false;
  store.touched?.(IDENTITIES, [tenantId, provider, externalId]);
  return true;
}

/**
 * Remove every link of `principal` in the tenant, in the caller's transaction. Whether a row was
 * deleted, so a no-op stays silent. A principal may hold several links (one per provider and subject),
 * and each removed key is recorded on its own: the object owes the directory every one of them.
 */
export function unlinkIdentityIn(store: IdentityStore, tenantId: string, principal: string): boolean {
  const held = store.sql
    .exec(`SELECT provider, external_id FROM _substrat_identities WHERE tenant_id = ? AND principal_id = ?`, tenantId, principal)
    .toArray() as unknown as { provider: string; external_id: string }[];
  if (held.length === 0) return false;
  store.sql.exec(`DELETE FROM _substrat_identities WHERE tenant_id = ? AND principal_id = ?`, tenantId, principal);
  for (const r of held) store.touched?.(IDENTITIES, [tenantId, r.provider, r.external_id]);
  return true;
}
