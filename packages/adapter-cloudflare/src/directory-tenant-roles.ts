/**
 * A tenant's role definitions (`_substrat_roles`, checker rule 1), as SQL over any store that holds
 * the table: the one directory (`ControlPlaneDO`) and, for a tenant whose directory reads are cut
 * over (K-68 step 3e, `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. Both run these
 * functions, so a definition is judged and a read is answered the same way wherever it lands: the
 * cut-over moves where the rows are read and first written, never what the code does with them.
 */
import { assertRowLimit, reservedRoleDefinitionRefusal, TENANT_SEATED_ROLES_SQL } from '@substrat-run/kernel';
import type { ListPage, RoleDefinition } from '@substrat-run/contracts';

/** A role row as the directory stores it; the coordinator parses it through the `tenantRole` contract. */
export interface RoleRow {
  tenant_id: string;
  role_key: string;
  permissions: string;
  source: string;
  /** Absent on an older control plane's projection wire. */
  holder?: 'person' | 'system' | null;
}

export type RoleFilterRows = { tenantId?: string; source?: string } & ListPage;

/** What a definition is judged against (#2447), as the coordinator read it. */
export interface RoleReservation {
  reserved: readonly string[];
  declared: readonly string[];
}

/** Raw rows of a filter, paged on the composite key `${tenantId}|${roleKey}`. */
export function listRoleRows(sql: SqlStorage, filter: RoleFilterRows): RoleRow[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.tenantId) {
    where.push('tenant_id = ?');
    params.push(filter.tenantId);
  }
  if (filter.source) {
    where.push('source = ?');
    params.push(filter.source);
  }
  const order = (filter.order ?? 'asc') === 'desc' ? 'DESC' : 'ASC';
  if (filter.cursor) {
    // Composite sort key `${tenantId}|${roleKey}` (pagination.ts) — the
    // tenant id is a ULID and never contains '|', so split on the FIRST.
    const split = filter.cursor.indexOf('|');
    const afterTenant = split === -1 ? filter.cursor : filter.cursor.slice(0, split);
    const afterKey = split === -1 ? '' : filter.cursor.slice(split + 1);
    const cmp = order === 'DESC' ? '<' : '>';
    where.push(`(tenant_id ${cmp} ? OR (tenant_id = ? AND role_key ${cmp} ?))`);
    params.push(afterTenant, afterTenant, afterKey);
  }
  let text =
    'SELECT tenant_id, role_key, permissions, source, holder FROM _substrat_roles' +
    (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
    ` ORDER BY tenant_id ${order}, role_key ${order}`;
  if (filter.limit !== undefined) {
    text += ' LIMIT ?';
    params.push(assertRowLimit('limit', filter.limit));
  }
  return sql.exec(text, ...params).toArray() as unknown as RoleRow[];
}

export function readRole(sql: SqlStorage, tenantId: string, key: string): RoleDefinition | undefined {
  const row = sql
    .exec('SELECT role_key, permissions, source, holder FROM _substrat_roles WHERE tenant_id = ? AND role_key = ?', tenantId, key)
    .toArray()[0] as { role_key: string; permissions: string; source: string; holder: 'person' | 'system' | null } | undefined;
  if (!row) return undefined;
  return {
    key: row.role_key,
    permissions: JSON.parse(row.permissions),
    source: row.source,
    holder: row.holder ?? undefined,
  } as RoleDefinition;
}

/**
 * INSERT OR REPLACE, judged first in the caller's transaction (#2447, `reservedRoleDefinitionRefusal`):
 * against `reservation` and the tenant's roles as stored now. Whether the key is seated decides a
 * system-held definition of a key with no system-held definition stored; its tenant-level seats are
 * read here, and `seatedInScopes` carries what the coordinator read off the tenant's scopes. A refusal
 * is answered as data and writes nothing. Answers the role it replaced.
 */
export function defineRoleRow(
  sql: SqlStorage,
  tenantId: string,
  role: RoleDefinition,
  reservation: RoleReservation,
  seatedInScopes: boolean,
  nowIso: string,
): { before: RoleDefinition | null } | { refused: string } {
  const tenantRoles = listRoleRows(sql, { tenantId }).map((r) => ({
    key: r.role_key,
    permissions: JSON.parse(r.permissions) as string[],
    holder: r.holder ?? undefined,
  }));
  const stored = tenantRoles.find((r) => r.key === role.key);
  const seated =
    stored?.holder !== 'system' && role.holder === 'system' &&
    (seatedInScopes || (sql.exec(TENANT_SEATED_ROLES_SQL, tenantId, nowIso).toArray() as { role_key: string }[]).some((r) => r.role_key === role.key));
  const refused = reservedRoleDefinitionRefusal(
    role,
    { reserved: new Set(reservation.reserved), declared: new Set(reservation.declared) },
    tenantRoles,
    seated,
  );
  if (refused) return { refused };
  const before = readRole(sql, tenantId, role.key) ?? null;
  sql.exec(
    `INSERT OR REPLACE INTO _substrat_roles (tenant_id, role_key, permissions, source, holder)
     VALUES (?, ?, ?, ?, ?)`,
    tenantId,
    role.key,
    JSON.stringify(role.permissions),
    String(role.source),
    role.holder ?? 'person',
  );
  return { before };
}
