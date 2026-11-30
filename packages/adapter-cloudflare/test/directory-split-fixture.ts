/**
 * K-68 steps 3c and 3d: the directory world `directory-backfill.test.ts` and `directory-verify.test.ts`
 * share. Harness code: rows written straight into a directory, as rows from before its dual-write.
 */
import { ulid } from '@substrat-run/kernel';

export const NOW = '2026-11-29T00:00:00.000Z';

/** An insert of `table` with every NOT NULL column filled, then `over`. */
export function insertOf(sql: SqlStorage, table: string, over: Record<string, unknown>): void {
  const cols = sql.exec(`SELECT name, type, "notnull" AS nn, dflt_value AS d, pk FROM pragma_table_info(?)`, table).toArray() as {
    name: string; type: string; nn: number; d: unknown; pk: number;
  }[];
  const row: Record<string, unknown> = {};
  for (const c of cols) if ((c.nn || c.pk) && c.d === null) row[c.name] = /INT/i.test(c.type) ? 1 : `${c.name}-${ulid()}`;
  Object.assign(row, over);
  const names = Object.keys(row);
  sql.exec(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, ...Object.values(row));
}

/**
 * Make the rows just written look like rows from before the switch: no outbox row (the dual-write
 * never saw them), and no backfill run (the directory's first pass, kicked by its own construction,
 * found it empty and finished).
 */
export function forgetTheSwitch(sql: SqlStorage): void {
  sql.exec(`DELETE FROM directory_mirror_outbox`);
  sql.exec(`DELETE FROM directory_mirror_fill_run`);
  sql.exec(`DELETE FROM directory_mirror_fill`);
  // The comparison's first run found the directory empty too (3d, `directory-verify.test.ts`).
  sql.exec(`DELETE FROM directory_mirror_verify_run`);
  sql.exec(`DELETE FROM directory_mirror_verify`);
}

export interface World {
  t: string;
  other: string;
  scope: string;
  connection: string;
  hostname: string;
  orgs: string[];
  platformLog: string;
}

/**
 * One tenant with rows in every kind of route (its own `tenant_id`, through a scope, through a
 * connection, by lifecycle subject), a second tenant, and a platform row (no tenant: the registry's).
 * Written as rows from before the mirror: the outbox is emptied in the same synchronous block.
 */
export function seed(sql: SqlStorage): World {
  const [t, other, scope, connection] = [ulid(), ulid(), ulid(), `conn-${ulid()}`];
  const hostname = `${ulid().toLowerCase()}.backfill.test`;
  const orgs = [ulid(), ulid(), ulid()];
  const platformLog = ulid();
  for (const id of [t, other]) insertOf(sql, 'tenants', { tenant_id: id, slug: `b-${id.toLowerCase()}`, name: 'B', status: 'active', created_at: NOW });
  insertOf(sql, 'scopes', { scope_id: scope, tenant_id: t });
  sql.exec(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, ?, 'app', 'active', ?)`, hostname, t, scope, NOW);
  for (const org of orgs) sql.exec(`INSERT INTO orgs (org_id, tenant_id, slug, name, created_at) VALUES (?, ?, ?, 'O', ?)`, org, t, `o-${org.toLowerCase()}`, NOW);
  sql.exec(`INSERT INTO orgs (org_id, tenant_id, slug, name, created_at) VALUES (?, ?, ?, 'Theirs', ?)`, ulid(), other, `o-${ulid().toLowerCase()}`, NOW);
  insertOf(sql, '_substrat_connections', { id: connection, tenant_id: t });
  insertOf(sql, '_substrat_connector_state', { connection_id: connection, state_key: 'cursor', value: 'v1', updated_at: NOW });
  insertOf(sql, 'scope_lifecycle_receipts', { scope_id: scope });
  insertOf(sql, 'lifecycle_revisions', { subject: `scope:${scope}` });
  insertOf(sql, 'lifecycle_revisions', { subject: `tenant:${t}` });
  insertOf(sql, '_substrat_admin_log', { id: ulid(), tenant_id: t, scope_id: null, at: NOW });
  insertOf(sql, '_substrat_admin_log', { id: platformLog, tenant_id: null, scope_id: null, at: NOW });
  forgetTheSwitch(sql);
  return { t, other, scope, connection, hostname, orgs, platformLog };
}


