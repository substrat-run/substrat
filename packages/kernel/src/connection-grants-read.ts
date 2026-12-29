/**
 * The connection grants taken back on one scope and not given again: the tombstones naming the scope or its
 * whole tenant, less every (connection, permission) that is live there on any target, since a key is held on
 * one target at a time (#4857). Both adapters run it over their own directory. Binds tenant, scope, tenant, scope.
 */
export const CONNECTION_GRANTS_TAKEN_BACK_SQL = `
  WITH g AS (
    SELECT connection_id, tenant_id, vertical, permission, scope_id, NULL AS entity, expires_at, granted_by, granted_at, revoked_at
      FROM _substrat_connection_grants WHERE tenant_id = ? AND (scope_id IS NULL OR scope_id = ?)
    UNION ALL
    SELECT connection_id, tenant_id, vertical, permission, scope_id, entity, expires_at, granted_by, granted_at, revoked_at
      FROM _substrat_connection_entity_grants WHERE tenant_id = ? AND scope_id = ?
  )
  SELECT * FROM g
   WHERE revoked_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM g AS live WHERE live.connection_id = g.connection_id AND live.permission = g.permission AND live.revoked_at IS NULL)
   ORDER BY connection_id, permission`;
