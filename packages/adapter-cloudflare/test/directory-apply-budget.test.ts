import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { registryStub, tenantDirectoryStub } from '../src/directory-objects.js';
import type { MirrorBatch, MirrorChange } from '../src/directory-mirror.js';

/**
 * K-68 step A1 (b): the rows one apply READS, held to a budget in workerd. #4927's leak was an apply
 * whose reads grew with a bookkeeping table (2.5 billion rows an hour); the plan test (`directory-query-plans`)
 * finds that by statement, this one by the number Cloudflare bills, the cursor's `rowsRead`. Each object is
 * grown in every table an apply touches, to `GROWN` rows, then one batch is applied: the rows read must
 * stay inside a budget of the batch's size, and must equal what the same batch reads in an object that
 * holds almost nothing, give or take a page. A read that grows with a table fails the second at once, and
 * the first would have too, at any budget under the table's size. It counts with the plans of the workerd it
 * runs in: a statement the SQLite Cloudflare runs plans differently passes here (the tombstone prune did, and
 * read 0.45 million rows an apply in production), so `sql-plan-guard.ts` refuses that shape by its text.
 */
const NOW = '2026-12-21T00:00:00.000Z';
const OLD = '2026-01-01T00:00:00.000Z';
const GROWN = 4_000;
const SMALL = 20;
/** What a batch of `CHANGES` rows may read: a few statements per change, and the bounded pages after it (parked retry 50, tombstone prune 100, releases and crossings 20 each). */
export const APPLY_ROWS_READ_BUDGET = { base: 500, perChange: 30 } as const;
const budgetOf = (changes: number) => APPLY_ROWS_READ_BUDGET.base + APPLY_ROWS_READ_BUDGET.perChange * changes;

const orgRow = (tenantId: string, orgId: string, name: string) => ({ org_id: orgId, tenant_id: tenantId, slug: `o-${orgId.toLowerCase()}`, name, created_at: NOW });
const tenantRow = (id: string) => ({ tenant_id: id, slug: `ab-${id.toLowerCase()}`, name: 'A', status: 'active', created_at: NOW, deleting_at: null, provisioned_by_tenant: null });
const hostRow = (t: string, scope: string, host: string) => ({ hostname: host, tenant_id: t, scope_id: scope, vertical_slug: null, surface: 'app', region: null, status: 'active', created_at: NOW });

/** Grow every bookkeeping table an apply touches, in one SQL batch each (never through the public API). */
function grow(sql: SqlStorage, n: number, owner: string): void {
  const series = (insert: string) => sql.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) ${insert}`, n);
  // Changes no retry can apply (a table not placed here): they stay parked, and are what the retry reads a page of.
  series(`INSERT OR IGNORE INTO directory_mirror_parked (tbl, row_key, version, change, error, parked_at)
          SELECT 'verticals', json_array('v' || i), i, json_object('table', 'verticals', 'key', json_array('v' || i), 'row', json_object('slug', 'v' || i)), 'not placed', '${NOW}' FROM n`);
  // Releases the registry has not answered: `mirrorClaimWork` reads a page of the oldest.
  sql.exec(`CREATE TABLE IF NOT EXISTS directory_mirror_releases (namespace TEXT NOT NULL, claim_key TEXT NOT NULL, claim_id TEXT NOT NULL, tombstone INTEGER NOT NULL, recorded_at TEXT NOT NULL, PRIMARY KEY (namespace, claim_key, claim_id)) WITHOUT ROWID`);
  series(`INSERT OR IGNORE INTO directory_mirror_releases (namespace, claim_key, claim_id, tombstone, recorded_at) SELECT 'slug', 's' || i, 'c' || i, 0, '${NOW}' FROM n`);
  // The version rows of rows the object holds: live ones, and tombstones older than a day, which a batch prunes a page of.
  series(`INSERT OR IGNORE INTO directory_mirror_rows (tbl, row_key, version, deleted, at) SELECT 'orgs', json_array('live' || i), 1, 0, '${NOW}' FROM n`);
  series(`INSERT OR IGNORE INTO directory_mirror_rows (tbl, row_key, version, deleted, at) SELECT 'orgs', json_array('gone' || i), 1, 1, '${OLD}' FROM n`);
  // Settled crossings: the history of every hostname and tenant the object ever claimed.
  series(`INSERT OR IGNORE INTO _substrat_directory_crossings (crossing_id, owner, kind, namespace, claim_key, holder, payload, lease_ms, state, created_at, updated_at)
          SELECT 'x' || i, 'tenant:old', 'k', 'hostname', 'h' || i || '.example', 'old', '{}', 1, 'done', '${OLD}', '${OLD}' FROM n`);
  // The object's OWN settled crossings, a hostname's per bind: a hostname's release looks its crossing up among them.
  series(`INSERT OR IGNORE INTO _substrat_directory_crossings (crossing_id, owner, kind, namespace, claim_key, holder, payload, lease_ms, state, created_at, updated_at)
          SELECT 'own' || i, '${owner}', 'mirror-hostname-bind', 'hostname', 'own' || i || '.example', 'me', '{}', 1, 'done', '${OLD}', '${OLD}' FROM n`);
  // Every tenant the registry holds: a tenant's row is a parent (`provisioned_by_tenant`), so assigning its key checks them all.
  if (owner === 'registry') {
    series(`INSERT OR IGNORE INTO tenants (tenant_id, slug, name, status, created_at) SELECT 'grown' || i, 'grown-' || i, 'G', 'active', '${OLD}' FROM n`);
  }
}

/** The batch every size of object is given: a write per kind of table the apply path treats differently. */
function batch(t: string, version: number): { batch: MirrorBatch; changes: number } {
  const [scope, org1, org2] = [ulid(), ulid(), ulid()];
  const key = (...k: string[]) => JSON.stringify(k);
  const changes: MirrorChange[] = [
    { table: 'tenants', key: key(t), row: tenantRow(t) },
    { table: 'orgs', key: key(org1), row: orgRow(t, org1, 'one') },
    { table: 'orgs', key: key(org2), row: orgRow(t, org2, 'two') },
    { table: 'orgs', key: key(org2), row: null },
    { table: 'scopes', key: key(scope), row: { scope_id: scope, tenant_id: t, status: 'active', created_at: NOW } },
    { table: 'hostnames', key: key(`${scope.toLowerCase()}.budget.test`), row: hostRow(t, scope, `${scope.toLowerCase()}.budget.test`) },
    // A release of a name bound in an earlier batch: the mirror finds its crossing among the object's own (K-68, the second leak).
    { table: 'hostnames', key: key(`gone-${scope.toLowerCase()}.budget.test`), row: null },
  ];
  return { batch: { version, changes }, changes: changes.length };
}

/** Run `fn` in the object and sum the `rowsRead` of every statement it ran, which is what Cloudflare bills. */
function rowsReadBy<T>(sql: SqlStorage, fn: () => T): { value: T; rowsRead: number; worst: { query: string; rowsRead: number }[] } {
  const exec = sql.exec.bind(sql);
  const ran: { query: string; cursor: SqlStorageCursor<Record<string, SqlStorageValue>> }[] = [];
  sql.exec = ((query: string, ...bindings: unknown[]) => {
    const cursor = exec(query, ...bindings);
    ran.push({ query, cursor });
    return cursor;
  }) as typeof sql.exec;
  try {
    const value = fn();
    const per = ran.map(({ query, cursor }) => ({ query: query.replace(/\s+/g, ' ').slice(0, 90), rowsRead: cursor.rowsRead }));
    return { value, rowsRead: per.reduce((sum, r) => sum + r.rowsRead, 0), worst: per.sort((a, b) => b.rowsRead - a.rowsRead).slice(0, 3) };
  } finally {
    sql.exec = exec;
  }
}

/** One batch applied to an object grown to `SMALL` rows in every table, and the same kind of batch after it has grown to `GROWN`. */
async function applied(kind: 'tenant' | 'registry') {
  const t = ulid();
  const stub = kind === 'tenant' ? tenantDirectoryStub(env.TENANT_DIRECTORY, t, 'global') : registryStub(env.DIRECTORY_REGISTRY);
  const owner = kind === 'tenant' ? `tenant:${t}` : 'registry';
  type Instance = { applyMirror(o: string, j: string, b: MirrorBatch): { applied: number; parked: number } };
  return runInDurableObject(stub, (instance, state) => {
    const sql = state.storage.sql;
    const batchOf = (version: number) =>
      kind === 'tenant'
        ? batch(t, version)
        : {
            batch: {
              version,
              changes: [
                { table: 'tenants', key: JSON.stringify([ulid()]), row: tenantRow(ulid()) },
                // An update of a tenant the registry holds: the key is not assigned, so no child row is checked (K-68, the second leak).
                { table: 'tenants', key: JSON.stringify(['grown1']), row: { ...tenantRow('grown1'), slug: 'grown-1', status: `s${version}` } },
              ],
            },
            changes: 2,
          };
    const measure = (version: number) => {
      const { batch: b, changes } = batchOf(version);
      return { ...rowsReadBy(sql, () => (instance as unknown as Instance).applyMirror(owner, 'global', b)), changes };
    };
    // The object's schema is built by its first call; the registry is one object for the whole file, so it is measured first.
    (instance as unknown as Instance).applyMirror(owner, 'global', { version: 1, changes: [] });
    grow(sql, SMALL, owner);
    const small = measure(2);
    grow(sql, GROWN, owner);
    const big = measure(3);
    return { small, big };
  });
}

describe('one apply reads a bounded number of rows, however large the object has grown (K-68 step A1)', () => {
  it.each(['tenant', 'registry'] as const)('a %s object', async (kind) => {
    const { small, big } = await applied(kind);
    console.log(`apply rowsRead ${kind}: small ${small.rowsRead}, grown ${big.rowsRead}; worst ${JSON.stringify(big.worst)}`);
    expect(big.value.applied).toBeGreaterThan(0);
    // The budget, with the statements that spend it named when it is exceeded.
    expect({ kind, rowsRead: big.rowsRead, worst: big.worst }).toEqual({ kind, rowsRead: expect.toSatisfy((n: number) => n <= budgetOf(big.changes)), worst: big.worst });
    // And the shape: growing every table by two orders of magnitude adds no reads beyond the pages it reads.
    expect(big.rowsRead).toBeLessThanOrEqual(small.rowsRead + 250);
  });
});
