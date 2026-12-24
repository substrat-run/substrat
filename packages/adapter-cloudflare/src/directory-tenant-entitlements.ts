/**
 * A tenant's entitlements (`_substrat_entitlements`, control-plane.md §4.3, #33), as SQL over any store
 * that holds the table: the one directory (`ControlPlaneDO`) and, for a tenant whose directory reads are
 * cut over (K-68 step 3e, `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. Both run these
 * functions, so a grant is merged, judged a no-op, restamped and revoked the same way wherever it lands.
 *
 * The PATCH merge (omitted preserves, null clears) lives here, so there is exactly one implementation
 * per adapter; the host audits from the before/after `grantEntitlementIn` returns.
 */

export const ENTITLEMENTS = '_substrat_entitlements';

/** An entitlement grant as stored (#33) — nulls = the pre-widening boolean flag. */
export interface EntitlementRow {
  entitlement_key: string;
  expires_at: string | null;
  quota: number | null;
  plan: string | null;
  granted_at: string | null;
  granted_by: string | null;
}

/** The fields a grant sets: omitted preserves the held value, null clears it. */
export interface EntitlementGrantInput {
  expiresAt?: string | null;
  quota?: number | null;
  plan?: string | null;
  /** #3186: the change's admin-row note; never stored on the grant. */
  note?: string;
}

/** What a grant did: `changed: false` when the merge equals the held row (not audited upstream). */
export interface EntitlementGrantResult {
  changed: boolean;
  before: EntitlementRow | null;
  after: EntitlementRow;
}

/** A store the unit writes: its SQL, and the keys it wrote (the object records them owed). */
export interface EntitlementStore {
  sql: SqlStorage;
  touched?(table: string, key: readonly string[]): void;
}

export function readEntitlementRow(sql: SqlStorage, tenantId: string, key: string): EntitlementRow | null {
  return (
    (sql
      .exec(
        `SELECT entitlement_key, expires_at, quota, plan, granted_at, granted_by
         FROM _substrat_entitlements WHERE tenant_id = ? AND entitlement_key = ?`,
        tenantId,
        key,
      )
      .toArray()[0] as unknown as EntitlementRow | undefined) ?? null
  );
}

export function listEntitlementRows(sql: SqlStorage, tenantId: string): EntitlementRow[] {
  return sql
    .exec(
      `SELECT entitlement_key, expires_at, quota, plan, granted_at, granted_by
       FROM _substrat_entitlements WHERE tenant_id = ? ORDER BY entitlement_key`,
      tenantId,
    )
    .toArray() as unknown as EntitlementRow[];
}

/**
 * Whether the tenant holds the key at `now`. An expired grant fails closed, exactly as if revoked
 * (#33) — evaluated lazily at check time like tuple expiry; the row survives for renewal.
 */
export function holdsEntitlement(sql: SqlStorage, tenantId: string, key: string, now: string): boolean {
  return (
    sql
      .exec(
        `SELECT 1 FROM _substrat_entitlements
         WHERE tenant_id = ? AND entitlement_key = ?
           AND (expires_at IS NULL OR expires_at > ?)`,
        tenantId,
        key,
        now,
      )
      .toArray()[0] !== undefined
  );
}

/** Upsert, in the caller's transaction; returns before/after, `changed: false` on a no-op. */
export function grantEntitlementIn(
  store: EntitlementStore,
  tenantId: string,
  key: string,
  input: EntitlementGrantInput,
  actor: string,
  now: string,
): EntitlementGrantResult {
  const existing = readEntitlementRow(store.sql, tenantId, key);
  const next = {
    expiresAt: input.expiresAt !== undefined ? input.expiresAt : (existing?.expires_at ?? null),
    quota: input.quota !== undefined ? input.quota : (existing?.quota ?? null),
    plan: input.plan !== undefined ? input.plan : (existing?.plan ?? null),
  };
  // #3186: a note is always a change to record (it is the admin row's, never the grant's).
  if (existing && existing.expires_at === next.expiresAt && existing.quota === next.quota && existing.plan === next.plan && input.note === undefined) {
    return { changed: false, before: existing, after: existing };
  }
  // granted_at/granted_by restamp on every effective change: a renewal is a
  // new grant act, and the full history is the admin log.
  store.sql.exec(
    `INSERT INTO _substrat_entitlements
       (tenant_id, entitlement_key, expires_at, quota, plan, granted_at, granted_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, entitlement_key) DO UPDATE SET
       expires_at = excluded.expires_at,
       quota = excluded.quota,
       plan = excluded.plan,
       granted_at = excluded.granted_at,
       granted_by = excluded.granted_by`,
    tenantId,
    key,
    next.expiresAt,
    next.quota,
    next.plan,
    now,
    actor,
  );
  store.touched?.(ENTITLEMENTS, [tenantId, key]);
  return {
    changed: true,
    before: existing,
    after: { entitlement_key: key, expires_at: next.expiresAt, quota: next.quota, plan: next.plan, granted_at: now, granted_by: actor },
  };
}

/** DELETE, in the caller's transaction; returns the removed row, null if none was held. */
export function revokeEntitlementIn(store: EntitlementStore, tenantId: string, key: string): EntitlementRow | null {
  const existing = readEntitlementRow(store.sql, tenantId, key);
  if (!existing) return null;
  store.sql.exec('DELETE FROM _substrat_entitlements WHERE tenant_id = ? AND entitlement_key = ?', tenantId, key);
  store.touched?.(ENTITLEMENTS, [tenantId, key]);
  return existing;
}

/** A grant as its admin row's `before`/`after` spells it. */
export const entitlementAuditOf = (key: string, row: EntitlementRow) => ({
  entitlementKey: key,
  expiresAt: row.expires_at,
  quota: row.quota,
  plan: row.plan,
});
