import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { registryStub, tenantDirectoryStub } from '../src/directory-objects.js';
import { MIRRORED_TABLES, mirrorOwnerRowsSql, mirrorTargetsSql } from '../src/directory-mirror.js';

/**
 * K-68 (directory split), step 3c: the backfill of the rows the directory held before its dual-write
 * was switched on (`directory-mirror-backfill.ts`). Off by default; `BACKFILL_CONTROL_PLANE` is the one
 * directory with it on, with pages of two rows and three pages a pass. A row "from before the mirror"
 * is written straight into the directory with its outbox rows and the backfill's run removed, which is
 * what a row written before the switch looks like: no object has it, and no fill has read it.
 */
declare const __PROBE_DIRECTORY_MIRROR__: boolean;

const NOW = '2026-11-29T00:00:00.000Z';
type Stub = DurableObjectStub;
const backfillDirectory = () => env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`backfill-${ulid()}`));
const tenantObject = (tenantId: string) => tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
const rowsOf = (stub: Stub, sql: string, ...params: unknown[]) =>
  runInDurableObject(stub, (_i, state) => state.storage.sql.exec(sql, ...params).toArray() as Record<string, unknown>[]);

/** An insert of `table` with every NOT NULL column filled, then `over`. */
function insertOf(sql: SqlStorage, table: string, over: Record<string, unknown>): void {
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
function forgetTheSwitch(sql: SqlStorage): void {
  sql.exec(`DELETE FROM directory_mirror_outbox`);
  sql.exec(`DELETE FROM directory_mirror_fill_run`);
  sql.exec(`DELETE FROM directory_mirror_fill`);
}

interface World {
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
function seed(sql: SqlStorage): World {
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

/** The backfill's status, which a directory with the switch on always has. */
async function filledStatus(directory: ReturnType<typeof backfillDirectory>) {
  const status = await directory.directoryBackfillStatus();
  if (!status.enabled) throw new Error('the backfill is off in BACKFILL_CONTROL_PLANE');
  return status;
}

/** A tenant's rows of `table` on both sides, by the mirror's own placement SQL, in key order. */
async function bothSides(directory: Stub, t: string, table: string) {
  const where = `'tenant:${t}' IN (${mirrorTargetsSql(table, 't').join(', ')})`;
  const fromDirectory = await rowsOf(directory, `SELECT t.* FROM "${table}" t WHERE ${where} ORDER BY t.rowid`);
  const fromObject = await rowsOf(tenantObject(t), `SELECT * FROM "${table}" ORDER BY rowid`);
  return { fromDirectory, fromObject };
}

describe('directory backfill (K-68 step 3c)', () => {
  it('is off unless switched on, even beside the dual-write: no status, no tables', async () => {
    const mirror = env.MIRROR_CONTROL_PLANE.get(env.MIRROR_CONTROL_PLANE.idFromName(`backfill-off-${ulid()}`));
    expect(await mirror.directoryBackfillStatus()).toEqual({ enabled: false });
    expect(await mirror.settleDirectoryBackfill()).toBeNull();
    expect(await rowsOf(mirror, `SELECT name FROM sqlite_master WHERE name GLOB 'directory_mirror_fill*'`)).toEqual([]);
  });

  it('reads an owner’s rows by an indexed filter that selects exactly what the mirror’s placement does', async () => {
    const directory = backfillDirectory();
    await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      const world = seed(sql);
      for (const table of MIRRORED_TABLES) {
        const exact = mirrorTargetsSql(table, 't').join(', ');
        for (const [kind, owner, id] of [['tenant', `tenant:${world.t}`, world.t], ['registry', 'registry', null]] as const) {
          const filter = mirrorOwnerRowsSql(table, 't', kind);
          const all = sql.exec(`SELECT COUNT(*) AS n FROM "${table}" t WHERE ? IN (${exact})`, owner).one() as { n: number };
          if (!filter) {
            // No target of the table names this kind of owner, so it holds none of the table's rows.
            expect({ table, kind, n: all.n }).toEqual({ table, kind, n: 0 });
            continue;
          }
          const params = Array.from({ length: filter.binds }, () => id);
          const narrowed = sql.exec(`SELECT COUNT(*) AS n FROM "${table}" t WHERE (${filter.sql})`, ...params).one() as { n: number };
          const both = sql.exec(`SELECT COUNT(*) AS n FROM "${table}" t WHERE (${filter.sql}) AND ? IN (${exact})`, ...params, owner).one() as { n: number };
          // The filter narrows and never decides: everything the placement names, and (for these rows) nothing more.
          expect({ table, kind, n: both.n }).toEqual({ table, kind, n: all.n });
          expect({ table, kind, n: narrowed.n }).toEqual({ table, kind, n: all.n });
        }
      }
    });
  });

  it('fills every owner from rows written before the mirror, through the apply path, and claims what they hold', async () => {
    const directory = backfillDirectory();
    const world = await runInDurableObject(directory, (_i, state) => seed(state.storage.sql));
    const passes = (await directory.settleDirectoryBackfill())!;
    // Pages of two rows, three a pass: the fill spans pages, tables and passes.
    expect(passes.length).toBeGreaterThan(1);
    const status = await filledStatus(directory);
    expect(status).toMatchObject({ enabled: true, phase: 'done', run: 1, registryFilled: true, failing: 0, filling: 0, tenants: 2, finishedAt: expect.any(String) });
    // The registry and each tenant, filled in this run.
    expect(status.owners.map((o) => [o.owner, o.filledAt !== null])).toEqual(
      [`tenant:${world.other}`, `tenant:${world.t}`, 'registry'].sort().map((o) => [o, true]),
    );

    for (const table of ['tenants', 'scopes', 'hostnames', 'orgs', '_substrat_connections', '_substrat_connector_state', 'scope_lifecycle_receipts', 'lifecycle_revisions', '_substrat_admin_log']) {
      const { fromDirectory, fromObject } = await bothSides(directory, world.t, table);
      expect({ table, rows: fromObject }).toEqual({ table, rows: fromDirectory });
    }
    expect(await rowsOf(tenantObject(world.other), `SELECT org_id FROM orgs`)).toEqual([{ org_id: expect.any(String) }]);
    // The registry's own rows: every tenant's projection, and the platform's log row.
    const registry = registryStub(env.DIRECTORY_REGISTRY);
    expect(await rowsOf(registry, `SELECT tenant_id FROM tenants WHERE tenant_id IN (?, ?) ORDER BY tenant_id`, world.t, world.other)).toHaveLength(2);
    expect(await rowsOf(registry, `SELECT id FROM _substrat_admin_log WHERE id = ?`, world.platformLog)).toEqual([{ id: world.platformLog }]);
    // A backfilled `tenants` or `hostnames` row claims in the registry, as a mirrored one does.
    for (const [namespace, key] of [['tenant-id', world.t], ['tenant-slug', `b-${world.t.toLowerCase()}`], ['hostname', world.hostname]] as const) {
      expect(await registry.readClaim(namespace, key)).toMatchObject({ holder: world.t, state: 'confirmed' });
    }
    expect(await directory.directoryMirrorStatus()).toMatchObject({ queued: 0, claimsDue: 0 });

    // A restore replaces the directory: the next pass starts a new run and fills every owner again.
    await directory.importDump(await directory.exportDump());
    await directory.settleDirectoryBackfill();
    expect(await directory.directoryBackfillStatus()).toMatchObject({ run: 2, phase: 'done', registryFilled: true, filled: 3 });
  });

  it('a row that changes mid-fill is carried by the dual-write, and the fill never brings back an older copy', async () => {
    const directory = backfillDirectory();
    const world = await runInDurableObject(directory, (_i, state) => seed(state.storage.sql));
    const [kept, renamed, gone] = world.orgs as [string, string, string];
    // Fill some of the way, then change rows the fill has or has not reached yet, through the triggers.
    await directory.settleDirectoryBackfill(2);
    await runInDurableObject(directory, (_i, state) => {
      state.storage.sql.exec(`UPDATE orgs SET name = 'Renamed' WHERE org_id = ?`, renamed);
      state.storage.sql.exec(`DELETE FROM orgs WHERE org_id = ?`, gone);
    });
    await directory.settleDirectoryMirror();
    await directory.settleDirectoryBackfill();
    expect(await directory.directoryBackfillStatus()).toMatchObject({ phase: 'done', failing: 0 });
    const names = await rowsOf(tenantObject(world.t), `SELECT org_id, name FROM orgs ORDER BY org_id`);
    expect(names).toEqual([{ org_id: kept, name: 'O' }, { org_id: renamed, name: 'Renamed' }].sort((a, b) => a.org_id.localeCompare(b.org_id)));
  });

  it('an object that refuses its pages holds back no other owner, and is recorded as failing', async () => {
    const directory = backfillDirectory();
    const world = await runInDurableObject(directory, (_i, state) => seed(state.storage.sql));
    // Bound to another jurisdiction, so every page addressed `global` is refused.
    await tenantObject(world.t).recordCrossing(`tenant:${world.t}`, 'eu', {
      crossingId: ulid(), kind: 'test', namespace: 'hostname', key: `${ulid().toLowerCase()}.test`, holder: world.t,
    });
    await directory.settleDirectoryBackfill();
    const status = await filledStatus(directory);
    expect(status).toMatchObject({ phase: 'retry', registryFilled: true, filled: 2, failing: 1 });
    expect(status.failingSample).toEqual([
      expect.objectContaining({ owner: `tenant:${world.t}`, failures: 1, error: expect.stringMatching(/not tenant:/), retryAt: expect.any(String), filledAt: null }),
    ]);
    expect(await rowsOf(tenantObject(world.other), `SELECT tenant_id FROM tenants`)).toEqual([{ tenant_id: world.other }]);
  });

  // Opt-in (`SUBSTRAT_PROBE_DIRECTORY_MIRROR=1`): rows written per row backfilled, in the directory
  // (the page's version and progress) and in the objects (the row, its indexes, its version row).
  it.runIf(__PROBE_DIRECTORY_MIRROR__)('probe: rows written per backfilled row, by table', async () => {
    const N = 40;
    const report: Record<string, unknown> = {};
    const classes: Record<string, (sql: SqlStorage, t: string, scope: string, i: number) => void> = {
      _substrat_admin_log: (sql, t) => insertOf(sql, '_substrat_admin_log', { id: ulid(), tenant_id: t, scope_id: null, at: NOW }),
      _substrat_access_log: (sql, t) => insertOf(sql, '_substrat_access_log', { id: ulid(), tenant_id: t, scope_id: null }),
      _substrat_sweep_runs: (sql, t, scope) => insertOf(sql, '_substrat_sweep_runs', { id: ulid(), tenant_id: t, scope_id: scope }),
      _substrat_ops_failures: (sql, t) => insertOf(sql, '_substrat_ops_failures', { id: ulid(), tenant_id: t, scope_id: null }),
      orgs: (sql, t) => { const o = ulid(); sql.exec(`INSERT INTO orgs (org_id, tenant_id, slug, name, created_at) VALUES (?, ?, ?, 'O', ?)`, o, t, `o-${o.toLowerCase()}`, NOW); },
    };
    for (const [table, write] of Object.entries(classes)) {
      const directory = backfillDirectory();
      await runInDurableObject(directory, (_i, state) => {
        const sql = state.storage.sql;
        const [t, scope] = [ulid(), ulid()];
        insertOf(sql, 'tenants', { tenant_id: t, slug: `p-${t.toLowerCase()}`, status: 'active', created_at: NOW });
        insertOf(sql, 'scopes', { scope_id: scope, tenant_id: t });
        for (let i = 0; i < N; i++) write(sql, t, scope, i);
        forgetTheSwitch(sql);
      });
      const passes = (await directory.settleDirectoryBackfill())!;
      const sum = (k: 'rows' | 'pages' | 'rowsWrittenObjects' | 'rowsWrittenDirectory') => passes.reduce((n, p) => n + p[k], 0);
      report[table] = {
        rowsBackfilled: sum('rows'),
        pages: sum('pages'),
        objectRowsWrittenPerRow: sum('rowsWrittenObjects') / sum('rows'),
        directoryRowsWrittenPerRow: sum('rowsWrittenDirectory') / sum('rows'),
      };
    }
    console.log('directory backfill rows written per row (pages of 2)', JSON.stringify(report, null, 2));
  }, 60_000);
});
