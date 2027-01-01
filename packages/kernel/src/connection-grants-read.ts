/**
 * The connection grants taken back on one scope and not given again: the tombstones naming the scope or its
 * whole tenant, less every (connection, permission) that is live there on any target, since a key is held on
 * one target at a time (#4857). One row per key, its latest removal, in one pass over the records. Both adapters run it over their own directory. Binds tenant, scope, tenant, scope.
 */
export const CONNECTION_GRANTS_TAKEN_BACK_SQL = `
  WITH g AS (
    SELECT connection_id, tenant_id, vertical, permission, scope_id, NULL AS entity, expires_at, granted_by, granted_at, revoked_at
      FROM _substrat_connection_grants WHERE tenant_id = ? AND (scope_id IS NULL OR scope_id = ?)
    UNION ALL
    SELECT connection_id, tenant_id, vertical, permission, scope_id, entity, expires_at, granted_by, granted_at, revoked_at
      FROM _substrat_connection_entity_grants WHERE tenant_id = ? AND scope_id = ?
  )
  SELECT connection_id, tenant_id, vertical, permission, scope_id, entity, expires_at, granted_by, granted_at, MAX(revoked_at) AS revoked_at
    FROM g GROUP BY connection_id, permission HAVING COUNT(revoked_at) = COUNT(*)
   ORDER BY connection_id, permission`;
