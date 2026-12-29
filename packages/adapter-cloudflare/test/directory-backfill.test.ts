import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { registryStub, tenantDirectoryStub } from '../src/directory-objects.js';
import { MIRRORED_TABLES, mirrorKeyColumns, mirrorOwnerRowsSql, mirrorTargetsSql } from '../src/directory-mirror.js';
import { installBackfillStore, ownerFilledByBackfill, readOwnerRows } from '../src/directory-mirror-backfill.js';
import { compareMirrorRange } from '../src/directory-mirror-verify.js';
import { forgetTheSwitch, insertOf, NOW, seed } from './directory-split-fixture.js';

/**
 * K-68 (directory split), step 3c: the backfill of the rows the directory held before its dual-write
 * was switched on (`directory-mirror-backfill.ts`). Off by default; `BACKFILL_CONTROL_PLANE` is the one
 * directory with it on, with pages of two rows and three pages a pass. A row "from before the mirror"
 * is written straight into the directory with its outbox rows and the backfill's run removed, which is
 * what a row written before the switch looks like: no object has it, and no fill has read it.
 */
declare const __PROBE_DIRECTORY_MIRROR__: boolean;

type Stub = DurableObjectStub;
const backfillDirectory = () => env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`backfill-${ulid()}`));
const tenantObject = (tenantId: string) => tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
const rowsOf = (stub: Stub, sql: string, ...params: unknown[]) =>
  runInDurableObject(stub, (_i, state) => state.storage.sql.exec(sql, ...params).toArray() as Record<string, unknown>[]);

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

  it('a cursor saved by rowid before the grants took a declared key reads the table again from its start, on both sides', async () => {
    const GRANTS = '_substrat_connection_grants';
    const directory = backfillDirectory();
    const { t, keys } = await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      const world = seed(sql);
      insertOf(sql, GRANTS, { connection_id: world.connection, tenant_id: world.t, permission: 'tickets:read', scope_id: null });
      // The fill stopped inside the table on the previous build, its cursor the row's rowid.
      const page = readOwnerRows(sql, (table) => mirrorKeyColumns(sql, table), [GRANTS], `tenant:${world.t}`, { ord: 0, after: '[1]' }, {
        rows: 10, bytes: Number.MAX_SAFE_INTEGER, spanTables: false,
      });
      return { t: world.t, keys: page.changes.map((c) => c.key) };
    });
    expect(keys).toHaveLength(1);
    expect(JSON.parse(keys[0]!)).toHaveLength(3);
    // The object's half of a comparison handed the same saved cursor answers rather than refusing it.
    const compared = await runInDurableObject(tenantObject(t), (_i, state) =>
      compareMirrorRange(state.storage.sql, { table: GRANTS, after: '[1]', upTo: null, rows: [] }),
    );
    expect(compared.missing).toEqual([]);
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

    for (const table of ['tenants', 'scopes', 'hostnames', 'orgs', '_substrat_connections', '_substrat_connector_state', 'scope_lifecycle_receipts', 'lifecycle_revisions']) {
      const { fromDirectory, fromObject } = await bothSides(directory, world.t, table);
      expect({ table, rows: fromObject }).toEqual({ table, rows: fromDirectory });
    }
    expect(await rowsOf(tenantObject(world.other), `SELECT org_id FROM orgs`)).toEqual([{ org_id: expect.any(String) }]);
    // The registry's own rows: every tenant's projection. The logs are not mirrored (RETIRED_MIRROR_ROUTES):
    // no fill sends one, to the registry or to a tenant, and the directory keeps them whole.
    const registry = registryStub(env.DIRECTORY_REGISTRY);
    expect(await rowsOf(registry, `SELECT tenant_id FROM tenants WHERE tenant_id IN (?, ?) ORDER BY tenant_id`, world.t, world.other)).toHaveLength(2);
    expect(await rowsOf(registry, `SELECT id FROM _substrat_admin_log WHERE id = ?`, world.platformLog)).toEqual([]);
    expect(await rowsOf(tenantObject(world.t), `SELECT id FROM _substrat_admin_log`)).toEqual([]);
    expect(await rowsOf(directory, `SELECT id FROM _substrat_admin_log WHERE id = ?`, world.platformLog)).toEqual([{ id: world.platformLog }]);
    // A backfilled `tenants` or `hostnames` row claims in the registry, as a mirrored one does.
    for (const [namespace, key] of [['tenant-id', world.t], ['tenant-slug', `b-${world.t.toLowerCase()}`], ['hostname', world.hostname]] as const) {
      expect(await registry.readClaim(namespace, key)).toMatchObject({ holder: world.t, state: 'confirmed' });
    }
    expect(await directory.directoryMirrorStatus()).toMatchObject({ queued: 0, claimsDue: 0 });

    // A restore replaces the directory: the next pass starts a new run and fills every owner again.
    const epochsBefore = await rowsOf(directory, `SELECT scope_id, COALESCE(erasure_epoch, 0) AS e FROM scopes WHERE tenant_id = ? ORDER BY scope_id`, world.t);
    await directory.importDump(await directory.exportDump());
    await directory.settleDirectoryBackfill();
    expect(await directory.directoryBackfillStatus()).toMatchObject({ run: 2, phase: 'done', registryFilled: true, filled: 3 });
    // #37: the restore raised every scope's erasure epoch, outside the triggers; this refill is what carries
    // the raised epochs to the tenant's object, so its copy of the fence never trails the directory's.
    expect(epochsBefore.length).toBeGreaterThan(0);
    const epochs = await rowsOf(tenantObject(world.t), `SELECT scope_id, COALESCE(erasure_epoch, 0) AS e FROM scopes ORDER BY scope_id`);
    expect(epochs).toEqual(epochsBefore.map((r) => ({ ...r, e: Number(r.e) + 1 })));
    const { fromDirectory, fromObject } = await bothSides(directory, world.t, 'scopes');
    expect(fromObject).toEqual(fromDirectory);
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

  it('a table added to the mirror is the only one filled again, for every owner; removed and added again, it is filled again', async () => {
    const directory = backfillDirectory();
    const TENANTS = 12;
    const world = await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      const world = seed(sql);
      // More tenants, each with rows in a table the first fill copies and in the one added later.
      for (let i = 0; i < TENANTS - 2; i++) {
        const t = ulid();
        insertOf(sql, 'tenants', { tenant_id: t, slug: `m-${t.toLowerCase()}`, status: 'active', created_at: NOW });
        insertOf(sql, '_substrat_admin_log', { id: ulid(), tenant_id: t, scope_id: null, at: NOW });
        sql.exec(`INSERT INTO orgs (org_id, tenant_id, slug, name, created_at) VALUES (?, ?, ?, 'O', ?)`, ulid(), t, `o-${ulid().toLowerCase()}`, NOW);
      }
      forgetTheSwitch(sql);
      // `orgs` is not mirrored yet: the switch did not name it when the first fill ran.
      sql.exec(`DELETE FROM directory_mirror_tables WHERE tbl = 'orgs'`);
      return world;
    });
    await directory.settleDirectoryBackfill();
    // `rows` is what the run sent, summed over its owners, whether this call or the directory's alarm drove it.
    const firstFill = await filledStatus(directory);
    expect(firstFill).toMatchObject({ run: 1, phase: 'done', filled: TENANTS + 1, failing: 0 });
    const orgRows = Number((await rowsOf(directory, `SELECT COUNT(*) AS n FROM orgs`))[0]!.n);

    // The switch now names `orgs`, as `install` records it: a row with a later `since`. No owner counts
    // as filled until its `orgs` rows are in its object.
    const addOrgs = () => runInDurableObject(directory, (instance, state) => {
      state.storage.sql.exec(`INSERT INTO directory_mirror_tables (tbl, since) VALUES ('orgs', ?)`, new Date(Date.now() + 1).toISOString());
      return (instance as unknown as { directoryBackfill: { filled(owner: string): boolean | null } }).directoryBackfill.filled(`tenant:${world.t}`);
    });
    expect(await addOrgs()).toBe(false);
    await directory.settleDirectoryBackfill();
    const added = await filledStatus(directory);
    expect(added).toMatchObject({ run: 2, phase: 'done', filled: TENANTS + 1, failing: 0 });
    expect(await runInDurableObject(directory, (_i, state) => ownerFilledByBackfill(state.storage.sql, `tenant:${world.t}`))).toBe(true);
    const { fromDirectory, fromObject } = await bothSides(directory, world.t, 'orgs');
    expect(fromObject).toEqual(fromDirectory);
    console.log(JSON.stringify({ directoryBackfillAddedTable: { owners: TENANTS + 1, orgRows, rowsSentFirstFill: firstFill.rows, rowsSentAddedTable: added.rows } }));
    // Only the added table's rows were sent: every other table kept its fill.
    expect(added.rows).toBe(orgRows);

    // Removed from the switch, then named again: a new `since`, so it is filled again, and only it.
    await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`DELETE FROM directory_mirror_tables WHERE tbl = 'orgs'`));
    await directory.settleDirectoryBackfill();
    expect(await filledStatus(directory)).toMatchObject({ run: 3, phase: 'done', rows: 0 });
    expect(await addOrgs()).toBe(false);
    await directory.settleDirectoryBackfill();
    expect(await filledStatus(directory)).toMatchObject({ run: 4, phase: 'done', filled: TENANTS + 1, failing: 0, rows: orgRows });
  });

  it('a fill interrupted by another added table resumes: what an owner finished is not sent again', async () => {
    const directory = backfillDirectory();
    const world = await runInDurableObject(directory, (_i, state) => {
      const world = seed(state.storage.sql);
      state.storage.sql.exec(`DELETE FROM directory_mirror_tables WHERE tbl IN ('orgs', 'hostnames')`);
      return world;
    });
    await directory.settleDirectoryBackfill();
    const count = async (sql: string) => Number((await rowsOf(directory, sql))[0]!.n);
    const [orgRows, hostRows, everyRow] = [
      await count(`SELECT COUNT(*) AS n FROM orgs`),
      await count(`SELECT COUNT(*) AS n FROM hostnames`),
      (await filledStatus(directory)).rows,
    ];
    const add = (table: string) => runInDurableObject(directory, (_i, state) => {
      state.storage.sql.exec(`INSERT INTO directory_mirror_tables (tbl, since) VALUES (?, ?)`, table, new Date(Date.now() + 1).toISOString());
    });
    // One pass (three pages of two rows), then the second table: the run moves with part of the owners
    // holding their `orgs` (how many depends on the directory's alarm, which drives the fill too).
    await add('orgs');
    await directory.settleDirectoryBackfill(1);
    await add('hostnames');
    await directory.settleDirectoryBackfill();
    const last = await filledStatus(directory);
    expect(last).toMatchObject({ run: 3, phase: 'done', filled: 3, failing: 0 });
    // The last run sends each owner what it lacks: never the tables filled before, never an `orgs` row an
    // owner already finished.
    expect(last.rows).toBeGreaterThanOrEqual(hostRows);
    expect(last.rows).toBeLessThanOrEqual(orgRows + hostRows);
    expect(everyRow).toBeGreaterThan(orgRows + hostRows);
    for (const table of ['orgs', 'hostnames']) {
      const { fromDirectory, fromObject } = await bothSides(directory, world.t, table);
      expect({ table, rows: fromObject }).toEqual({ table, rows: fromDirectory });
    }
  });

  it('a directory whose fill was recorded before tables were tracked one by one takes its filled owners over, and trusts no other', async () => {
    const directory = backfillDirectory();
    const world = await runInDurableObject(directory, (_i, state) => {
      const world = seed(state.storage.sql);
      state.storage.sql.exec(`DELETE FROM directory_mirror_tables WHERE tbl = 'orgs'`);
      return world;
    });
    await directory.settleDirectoryBackfill();
    const objectTenants = async (t: string) => Number((await rowsOf(tenantObject(t), `SELECT COUNT(*) AS n FROM tenants`))[0]!.n);
    // The store as the previous build left it: no per-table record, and one tenant whose fill had not
    // finished (its object emptied of what the run had sent it).
    await runInDurableObject(tenantObject(world.other), (_i, state) => state.storage.sql.exec(`DELETE FROM tenants`));
    expect(await objectTenants(world.other)).toBe(0);
    const expected = await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(`ALTER TABLE directory_mirror_fill DROP COLUMN tables_filled`);
      sql.exec(`UPDATE directory_mirror_fill SET filled_at = NULL, ord = 0, after = NULL WHERE owner = ?`, `tenant:${world.other}`);
      installBackfillStore(sql);
      sql.exec(`INSERT INTO directory_mirror_tables (tbl, since) VALUES ('orgs', ?)`, new Date(Date.now() + 1).toISOString());
      // What the next run owes: the filled tenant's `orgs`, and every row of the one the old run had not filled.
      const rowsOf = (owner: string, tables: readonly string[]) => tables.reduce((n, table) => {
        const where = `'${owner}' IN (${mirrorTargetsSql(table, 't').join(', ')})`;
        return n + Number((sql.exec(`SELECT COUNT(*) AS n FROM "${table}" t WHERE ${where}`).one() as { n: number }).n);
      }, 0);
      const tables = (sql.exec(`SELECT tbl FROM directory_mirror_tables`).toArray() as { tbl: string }[]).map((r) => r.tbl);
      return rowsOf(`tenant:${world.t}`, ['orgs']) + rowsOf(`tenant:${world.other}`, tables);
    });
    await directory.settleDirectoryBackfill();
    expect(await filledStatus(directory)).toMatchObject({ run: 2, phase: 'done', filled: 3, failing: 0, rows: expected });
    expect(await objectTenants(world.other)).toBe(1);
  });

  describe('the fills an owner holds survive only the resets this build makes', () => {
    type Backfill = { fillAgain(owner: string): readonly string[]; filled(owner: string): boolean | null };
    const backfillOf = (instance: unknown) => (instance as { directoryBackfill: Backfill & { target(): { tables: string[]; signature: string } } }).directoryBackfill;
    const objectRows = async (t: string, table: string) => Number((await rowsOf(tenantObject(t), `SELECT COUNT(*) AS n FROM "${table}"`))[0]!.n);

    /**
     * The previous build's two resets of an owner, which rewrite `started_at` and never touch the column it
     * does not know: its `fillAgain`, and its new-run upsert in `nextOwner` (with the run moved by its
     * `ensureRun`, to the signature this build would start too). `at` is the owner's cursor into that
     * build's whole table list; `filled` is that build having finished the owner.
     */
    const asPreviousBuild = (directory: Stub, owner: string, how: { newRun: boolean; at?: string; filled?: boolean }) =>
      runInDurableObject(directory, async (instance, state) => {
        const sql = state.storage.sql;
        await new Promise((r) => setTimeout(r, 2)); // a later `started_at` than the one this build stamped
        const now = new Date().toISOString();
        let run = (sql.exec(`SELECT run FROM directory_mirror_fill_run`).one() as { run: number }).run;
        let ord = 0;
        if (how.newRun) {
          const { tables, signature } = backfillOf(instance).target();
          run += 1;
          sql.exec(`UPDATE directory_mirror_fill_run SET run = ?, signature = ?, tables = ?, phase = 'walk', current = ?, after_tenant = NULL, started_at = ?, finished_at = NULL`,
            run, signature, JSON.stringify(tables), how.filled ? null : owner, now);
          const own = tables.filter((t) => mirrorOwnerRowsSql(t, 't', 'tenant') !== null);
          if (how.at) ord = own.indexOf(how.at);
          if (how.filled) ord = own.length;
        } else {
          sql.exec(`UPDATE directory_mirror_fill_run SET phase = 'retry', finished_at = NULL`);
        }
        sql.exec(
          `UPDATE directory_mirror_fill SET run = ?, ord = ?, after = NULL, rows = 0, pages = 0, parked = 0, failures = 0, error = NULL, retry_at = NULL,
             started_at = ?, filled_at = ? WHERE owner = ?`,
          run, ord, now, how.filled ? now : null, owner,
        );
      });

    it('A: an owner filled again by this build is sent every table again', async () => {
      const directory = backfillDirectory();
      const world = await runInDurableObject(directory, (_i, state) => seed(state.storage.sql));
      await directory.settleDirectoryBackfill();
      await runInDurableObject(tenantObject(world.t), (_i, state) => state.storage.sql.exec(`DELETE FROM tenants`));
      await runInDurableObject(directory, (instance) => { backfillOf(instance).fillAgain(`tenant:${world.t}`); });
      await directory.settleDirectoryBackfill();
      expect(await objectRows(world.t, 'tenants')).toBe(1);
    });

    it('B: an owner the previous build filled again after a rollback is sent every table again', async () => {
      const directory = backfillDirectory();
      const world = await runInDurableObject(directory, (_i, state) => seed(state.storage.sql));
      await directory.settleDirectoryBackfill();
      await runInDurableObject(tenantObject(world.t), (_i, state) => state.storage.sql.exec(`DELETE FROM tenants`));
      await asPreviousBuild(directory, `tenant:${world.t}`, { newRun: false });
      await directory.settleDirectoryBackfill();
      expect(await objectRows(world.t, 'tenants')).toBe(1);
      expect(await filledStatus(directory)).toMatchObject({ phase: 'done', filled: 3 });
    });

    it('C: an owner the previous build left part-way through a new run resumes on its whole table list', async () => {
      const directory = backfillDirectory();
      const world = await runInDurableObject(directory, (_i, state) => {
        const world = seed(state.storage.sql);
        state.storage.sql.exec(`DELETE FROM directory_mirror_tables WHERE tbl = 'orgs'`);
        return world;
      });
      await directory.settleDirectoryBackfill();
      await runInDurableObject(directory, (_i, state) => {
        state.storage.sql.exec(`INSERT INTO directory_mirror_tables (tbl, since) VALUES ('orgs', ?)`, new Date(Date.now() + 1).toISOString());
      });
      await asPreviousBuild(directory, `tenant:${world.t}`, { newRun: true, at: 'orgs' });
      await directory.settleDirectoryBackfill();
      const { fromDirectory, fromObject } = await bothSides(directory, world.t, 'orgs');
      expect(fromObject).toEqual(fromDirectory);
      expect(await filledStatus(directory)).toMatchObject({ phase: 'done', filled: 3, failing: 0 });
    });

    it('an owner the previous build finished in the run is filled, and the run ends', async () => {
      const directory = backfillDirectory();
      const world = await runInDurableObject(directory, (_i, state) => {
        const world = seed(state.storage.sql);
        state.storage.sql.exec(`DELETE FROM directory_mirror_tables WHERE tbl = 'orgs'`);
        return world;
      });
      await directory.settleDirectoryBackfill();
      await runInDurableObject(directory, (_i, state) => {
        state.storage.sql.exec(`INSERT INTO directory_mirror_tables (tbl, since) VALUES ('orgs', ?)`, new Date(Date.now() + 1).toISOString());
      });
      await asPreviousBuild(directory, `tenant:${world.t}`, { newRun: true, filled: true });
      expect(await runInDurableObject(directory, (instance) => backfillOf(instance).filled(`tenant:${world.t}`))).toBe(true);
      await directory.settleDirectoryBackfill();
      expect(await filledStatus(directory)).toMatchObject({ phase: 'done', filled: 3, failing: 0 });
    });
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
