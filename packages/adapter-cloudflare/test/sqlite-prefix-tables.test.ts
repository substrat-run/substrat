import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { scopeId, type ScopeDumpTable } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { ControlPlaneDO } from '../src/control-plane-do.js';
import { assertNoRuntimeStorage } from '../src/sql.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * #1881 on workerd, where hosted exports run: `NOT LIKE 'sqlite_%'` read `_` as a wildcard, so a
 * vertical table named `sqlitedata` fell out of the ScopeDO's export and its restore's drop
 * sweep, and out of the directory's. Twin: `sqlite_sequence` stays out. Asserts only on tables
 * this file planted.
 */
const table = (name: string, rows: unknown[][]): ScopeDumpTable => ({
  name,
  ddl: `CREATE TABLE ${name} (id INTEGER PRIMARY KEY, v TEXT)`,
  columns: ['id', 'v'],
  rows,
});
const SQLITEDATA = table('sqlitedata', [[1, 'a'], [2, 'b']]);
const SQLITEX = table('sqliteX', [[1, 'x']]);
const AUTO: ScopeDumpTable = {
  name: 'sqlitecounter',
  ddl: 'CREATE TABLE sqlitecounter (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)',
  columns: ['id', 'v'],
  rows: [[1, 'a']],
};
const mine = (tables: ScopeDumpTable[]) => tables.filter((t) => ['sqlitedata', 'sqliteX'].includes(t.name));

/** The directory DO's own instance, reached the way directory-rebuild.test.ts does. */
const inCp = <T>(stub: DurableObjectStub<undefined>, fn: (i: ControlPlaneDO) => T | Promise<T>) =>
  runInDurableObject(stub, (i) => fn(i as unknown as ControlPlaneDO));

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

describe('tables named like the sqlite_ prefix, on the ScopeDO (#1881)', () => {
  const host = new CloudflareScopeHost({
    scope: env.SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });

  it('round-trips export → restore → export byte for byte, and a restore without them drops them', async () => {
    const s = scopeId.parse(ulid());
    await host.restoreScopeLocal(s, [SQLITEDATA, SQLITEX]);
    const first = await host.exportScopeLocal(s);
    expect(mine(first).map((t) => t.name).sort()).toEqual(['sqliteX', 'sqlitedata']);
    await host.restoreScopeLocal(s, first);
    const second = await host.exportScopeLocal(s);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(mine(second).find((t) => t.name === 'sqlitedata')?.rows).toEqual(SQLITEDATA.rows);
    // The drop sweep: a dump without them replaces, rather than keeps, the old copies.
    // A load that drops tables the scope holds is refused unless a person accepts it (`loadSchemaLoss`); here it is the point.
    await host.restoreScopeLocal(s, [table('sqlitekeep', [[1, 'k']])], { acceptSchemaLoss: { reason: 'the test drops them' } });
    const after = await host.exportScopeLocal(s);
    expect(mine(after)).toEqual([]);
    expect(after.map((t) => t.name)).toContain('sqlitekeep');
  });

  it('twin: sqlite_sequence is still left out of the dump', async () => {
    const s = scopeId.parse(ulid());
    await host.restoreScopeLocal(s, [AUTO]);
    const names = (await host.exportScopeLocal(s)).map((t) => t.name);
    expect(names).toContain('sqlitecounter');
    expect(names).not.toContain('sqlite_sequence');
  });
});

describe('tables named like the sqlite_ prefix, in the directory DO (#1881)', () => {
  it('exportDump keeps sqlitedata, importDump replaces it, sqlite_sequence stays out', async () => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`prefix-${ulid()}`));
    const base = await inCp(stub, (i) => i.exportDump());
    // Planted in storage: since #1912 a directory restore refuses a table the directory does not
    // build (below), so no restore can put one there.
    await runInDurableObject(stub, (_, state) => {
      for (const t of [SQLITEDATA, AUTO]) {
        state.storage.sql.exec(t.ddl);
        for (const r of t.rows) state.storage.sql.exec(`INSERT INTO ${t.name} (${t.columns.join(', ')}) VALUES (?, ?)`, ...r);
      }
    });
    const withIt = await inCp(stub, (i) => i.exportDump());
    expect(mine(withIt).map((t) => t.name)).toEqual(['sqlitedata']);
    expect(withIt.map((t) => t.name)).toContain('sqlitecounter');
    expect(withIt.map((t) => t.name)).not.toContain('sqlite_sequence');
    await inCp(stub, (i) => i.importDump(base));
    const gone = await inCp(stub, (i) => i.exportDump());
    expect(mine(gone)).toEqual([]);
    expect(gone.map((t) => t.name)).not.toContain('sqlitecounter');
  });

  it('a dump carrying sqlitedata is refused by name, not passed over as an internal table (#1912)', async () => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`prefix-${ulid()}`));
    const base = await inCp(stub, (i) => i.exportDump());
    await expect(inCp(stub, (i) => i.importDump([...base, SQLITEDATA]))).rejects.toThrow(/does not build: sqlitedata\b/);
    expect(await inCp(stub, (i) => i.exportDump())).toEqual(base);
  });
});

describe('the directory inventory counts every table it holds (#1343)', () => {
  it('counts a table nobody wrote down, rows and tenants by status, and leaves SQLite and _cf_ tables out', async () => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`inventory-${ulid()}`));
    const id = ulid();
    await inCp(stub, (i) => i.createTenant(id, `inv-${id.toLowerCase()}`, 'Inventory', new Date().toISOString()));
    // An alarm makes workerd write `_cf_METADATA`; the planted tables are the #1881 shapes.
    await runInDurableObject(stub, async (_, state) => {
      for (const t of [SQLITEDATA, AUTO]) {
        state.storage.sql.exec(t.ddl);
        for (const r of t.rows) state.storage.sql.exec(`INSERT INTO ${t.name} (${t.columns.join(', ')}) VALUES (?, ?)`, ...r);
      }
      await state.storage.setAlarm(Date.now() + 3_600_000);
    });
    const inv = await inCp(stub, (i) => i.directoryInventory());
    const rows = Object.fromEntries(inv.tables.map((t) => [t.table, t.rows]));
    expect(rows).toMatchObject({ tenants: 1, sqlitedata: 2, sqlitecounter: 1, _substrat_identities: 0 });
    expect(inv.tables.map((t) => t.table).filter((n) => n.startsWith('sqlite_') || n.startsWith('_cf_'))).toEqual([]);
    expect(inv.tenantsByStatus).toEqual({ active: 1 });
  });
});

/**
 * #3499: celld keeps `_litestream_seq` and `_litestream_lock` in every Durable Object, listed in
 * `sqlite_master` and refused to any read or drop. workerd has no such tables, so they are planted
 * and each instance's `sql` is made to refuse them as celld does: a walk that reaches one throws.
 */
describe("a runtime's own tables are left alone by every DO walk (#3499)", () => {
  /** The slice of the ScopeDO's RPC surface the scope case calls directly. */
  interface ScopeWalks {
    introspectTables(): { name: string }[];
    introspectTable(table: string, limit: number, offset: number): Promise<unknown>;
    exportDump(): Promise<ScopeDumpTable[]>;
    importDump(tables: ScopeDumpTable[]): Promise<unknown>;
  }
  const PLANTED = ['_litestream_seq', '_litestream_lock'];
  const celld = <T>(instance: object, state: DurableObjectState, fn: () => Promise<T>): Promise<T> => {
    const real = state.storage.sql;
    for (const name of PLANTED) {
      real.exec(`CREATE TABLE ${name} (id INTEGER)`);
      real.exec(`INSERT INTO ${name} VALUES (1)`);
    }
    const held = instance as { sql: SqlStorage };
    held.sql = {
      exec: (query: string, ...params: unknown[]) => {
        if (/_litestream_/i.test(query)) throw new Error('not authorized');
        return real.exec(query, ...params);
      },
    } as unknown as SqlStorage;
    return fn().finally(() => {
      held.sql = real;
    });
  };
  const kept = (state: DurableObjectState) =>
    PLANTED.map((name) => state.storage.sql.exec(`SELECT COUNT(*) AS n FROM ${name}`).one().n);
  const claimed = table('_litestream_seq', [[2, 'from a dump']]);

  it('on a scope: not listed, read, dumped, loaded or dropped', async () => {
    const id = scopeId.parse(ulid());
    const stub = env.SCOPE.get(env.SCOPE.idFromName(id));
    await runInDurableObject(stub, async (instance, state) => {
      const scope = instance as unknown as ScopeWalks;
      await celld(scope, state, async () => {
        await scope.importDump([SQLITEDATA]);
        expect(scope.introspectTables().map((t) => t.name).filter((n) => PLANTED.includes(n))).toEqual([]);
        await expect(scope.introspectTable('_litestream_seq', 1, 0)).rejects.toThrow(/unknown table/);
        const dump = await scope.exportDump();
        expect(dump.map((t) => t.name).filter((n) => PLANTED.includes(n))).toEqual([]);
        // A dump naming one (an export from before this rule) loads without it.
        await scope.importDump([...dump, claimed]);
      });
      expect(kept(state)).toEqual([1, 1]);
    });
    expect(() => assertNoRuntimeStorage('SELECT * FROM _litestream_seq')).toThrow(/runtime's internal storage/);
  });

  it('on the directory: not counted, dumped or dropped, and a dump naming one is refused', async () => {
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`runtime-${ulid()}`));
    await inCp(stub, (i) => i.exportDump());
    await runInDurableObject(stub, async (instance, state) => {
      const directory = instance as unknown as ControlPlaneDO;
      await celld(directory, state, async () => {
        const dump = await directory.exportDump();
        expect(dump.map((t) => t.name).filter((n) => PLANTED.includes(n))).toEqual([]);
        const counted = directory.directoryInventory().tables.map((t) => t.table);
        expect(counted.filter((n) => PLANTED.includes(n))).toEqual([]);
        await directory.importDump(dump);
        await expect(directory.importDump([...dump, claimed])).rejects.toThrow(/does not build: _litestream_seq\b/);
      });
      expect(kept(state)).toEqual([1, 1]);
    });
  });
});
