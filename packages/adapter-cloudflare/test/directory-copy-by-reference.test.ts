import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import {
  mergeDumpPages,
  type DirectoryCopyByReference,
  type DirectoryDumpPage,
  type ScopeDumpTable,
} from '@substrat-run/contracts';
import { DIRECTORY_LAKE_DATASETS, ulid } from '@substrat-run/kernel';
import { DIRECTORY_COPY_BY_REFERENCE } from '../src/directory-copy-reference.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * #3325: the daily directory copy reads its append-only and log tables by reference, up to the
 * rowid each held at the first page, instead of copying them into a snapshot inside the directory.
 * Every case runs on a directory DO of its own, so no other file's writes are in it.
 */
interface Directory {
  exportDump(): Promise<ScopeDumpTable[]>;
  exportDumpPage(
    cursor: string | null,
    opts?: { maxBytes?: number; byReference?: DirectoryCopyByReference },
  ): Promise<DirectoryDumpPage>;
  importDump(tables: ScopeDumpTable[]): Promise<void>;
  createTenant(id: string, slug: string, name: string, createdAt: string, by: null, audit: unknown): Promise<unknown>;
  listTenants(): Promise<{ id: string }[]>;
  recordAccess(entry: unknown): Promise<void>;
  markAccessLogDrained(upToId: string, drainedAt: string): Promise<number>;
  pruneAccessLog(limit: number): Promise<number>;
  recordCostDay(input: unknown): Promise<{ recorded: number }>;
  recordScopeObject(input: unknown): Promise<void>;
}

declare global {
  interface ImportMeta {
    glob(pattern: string, options: { query: string; import: string; eager: true }): Record<string, string>;
  }
}

const AT = '2026-11-25T00:00:00.000Z';
const PAGE = { maxBytes: 300 };
/** What `seeded` leaves in the cost days: four rows for each of five objects, and the script count. */
const COST_ROWS = 21;
/** The scripts of a day that was only counted, in the catalogue's order, which is not the order of their keys. */
const COUNTED = ['zeta', 'alpha', 'mid'];

function open(): { dir: Directory; stub: DurableObjectStub } {
  const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`copy-by-ref-${ulid()}`));
  return { dir: stub as unknown as Directory, stub };
}

async function addTenant(dir: Directory, n: string): Promise<void> {
  const audit = {
    id: `adm-${n}`, actor: 'act_test', action: 'createTenant', tenantId: `t-${n}`,
    scopeId: null, vertical: null, before: null, after: { slug: `s-${n}` }, at: AT,
  };
  await dir.createTenant(`t-${n}`, `s-${n}`, `Tenant ${n}`, AT, null, audit);
}

const addAccess = (dir: Directory, n: string) =>
  dir.recordAccess({ id: `acc-${n}`, actor: 'act_test', method: 'listTenants', tenantId: null, scopeId: null, params: null, resultCount: 1, at: AT });

const objectId = (n: number) => String(n).padStart(64, '0');

/** One day of the cost rollup, read: four rows for each of `objects` in the script `s-cost`, and the count of `scripts`. */
const costDay = (dir: Directory, day: string, objects: number, catalogOnly = false, scripts = ['s-cost']) =>
  dir.recordCostDay({
    day, attemptedAt: `${day}T23:59:59.000Z`, ...(catalogOnly ? { catalogOnly: true } : {}),
    usage: {
      day, workers: [], doInvocations: [], namespaces: [{ id: 'ns', script: 's-cost', class: 'ScopeDO' }],
      catalogScripts: scripts.map((script) => ({ script })),
      doObjects: Array.from({ length: objects }, (_, i) => ({ namespaceId: 'ns', objectId: objectId(i), rowsRead: 10 + i, rowsWritten: 1 + i, storageWriteUnits: 0.5, duration: 2 })),
    },
  });

/** Six tenants (each with its admin-log row), six access-log rows, six stored migrations and one read cost day. */
async function seeded(): Promise<{ dir: Directory; stub: DurableObjectStub }> {
  const opened = open();
  for (let i = 0; i < 6; i++) {
    await addTenant(opened.dir, String(i));
    await addAccess(opened.dir, String(i));
  }
  await costDay(opened.dir, '2026-11-20', 5);
  // The one append-only table: a version's migrations, written once when it is stored.
  await runInDurableObject(opened.stub, (_i, state) => {
    for (let i = 0; i < 6; i++) {
      state.storage.sql.exec(
        `INSERT INTO vertical_version_migrations (version_id, ordinal, module_id, version, sql) VALUES (?, ?, 'm', ?, 'SELECT 1')`,
        'v-1', i, `000${i}-x`,
      );
    }
  });
  return opened;
}

/** A whole copy: the first page, `between` while it is open, then every page after it. */
async function copy(dir: Directory, mode: DirectoryCopyByReference, between: () => Promise<void>, maxBytes = PAGE.maxBytes) {
  const pages = [await dir.exportDumpPage(null, { maxBytes, byReference: mode })];
  await between();
  while (pages.at(-1)!.next !== null) pages.push(await dir.exportDumpPage(pages.at(-1)!.next, { maxBytes }));
  return pages;
}

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

it('reads the by-reference tables as they stood at the first page, writes no copy of them, and restores into a working directory', async () => {
  const { dir, stub } = await seeded();
  const whole = await dir.exportDump();

  const pages = await copy(dir, 'on', async () => {
    // What the first page wrote: a snapshot of every table except the by-reference ones.
    const snapshot = await runInDurableObject(stub, (_i, state) => ({
      referenced: state.storage.sql
        .exec(`SELECT name FROM _directory_copy_tables WHERE reference IS NOT NULL ORDER BY name`).toArray().map((r) => r.name),
      copied: state.storage.sql.exec(`SELECT count(*) AS n FROM sqlite_master WHERE name GLOB '_directory_copy_rows_*'`).one().n,
      tables: state.storage.sql.exec(`SELECT count(*) AS n FROM _directory_copy_tables`).one().n,
    }));
    expect(snapshot.referenced).toEqual(Object.keys(DIRECTORY_COPY_BY_REFERENCE).sort());
    expect(snapshot.copied).toBe(Number(snapshot.tables) - snapshot.referenced.length);
    // Written after the copy's instant: above every horizon, and in snapshot tables the copy already holds.
    await addTenant(dir, 'late');
    await addAccess(dir, 'late');
  });

  expect(pages.length).toBeGreaterThan(3);
  const merged = mergeDumpPages(pages.map((p) => p.tables));
  expect(merged).toEqual(whole);

  // The restore path the backup's copy takes: the merged pages into a fresh directory.
  const restored = open().dir;
  await restored.importDump(merged);
  expect((await restored.listTenants()).map((t) => t.id).sort()).toEqual(['t-0', 't-1', 't-2', 't-3', 't-4', 't-5']);
  const rows = (tables: ScopeDumpTable[], name: string) => tables.find((t) => t.name === name)!.rows.length;
  const back = await restored.exportDump();
  expect([rows(back, '_substrat_admin_log'), rows(back, '_substrat_access_log')]).toEqual([6, 6]);
  // And it takes writes: a restored directory is a working one, not a read-only image.
  await addTenant(restored, 'after-restore');
  expect(await restored.listTenants()).toHaveLength(7);
});

it('a by-reference copy is byte for byte the dump a snapshot copy gives', async () => {
  const { dir } = await seeded();
  await costDay(dir, '2026-11-21', 0, true, COUNTED);
  const nothing = async () => {};
  const snapshot = await copy(dir, 'off', nothing);
  const byReference = await copy(dir, 'on', nothing);
  const dump = (pages: DirectoryDumpPage[]) => JSON.stringify(mergeDumpPages(pages.map((p) => p.tables)));
  expect(dump(byReference)).toBe(dump(snapshot));
  expect(mergeDumpPages(byReference.map((p) => p.tables)).find((t) => t.name === '_substrat_cost_days')!.rows).toHaveLength(COST_ROWS + COUNTED.length);
});

const costRows = (stub: DurableObjectStub) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec(`SELECT * FROM _substrat_cost_days ORDER BY day, script, object_id, dimension`).toArray());

it('a copy the cost rollup writes under restores into a directory the same rollup brings to the same rows', async () => {
  const { dir, stub } = await seeded();
  // A day whose script count alone was taken: its first read replaces its rows.
  await costDay(dir, '2026-11-21', 0, true, COUNTED);
  const [owner, scopes] = [ulid(), Array.from({ length: 5 }, () => ulid())];
  const readCounted = (d: Directory) => costDay(d, '2026-11-21', 3, false, COUNTED);
  const rollup = async (d: Directory) => {
    // Attributes rows of a day long read, in place, their key among what changes.
    for (const n of [0, 4]) {
      await d.recordScopeObject({ objectId: objectId(n), scopeId: scopes[n]!, tenantId: owner, script: 's-cost', vertical: 'v', kind: 'live', versionId: null, previewTag: null, attemptedAt: AT });
    }
    await costDay(d, '2026-11-22', 2);
    // A failed read of the counted day leaves its rows as they are.
    await d.recordCostDay({ day: '2026-11-21', attemptedAt: AT, error: 'out of reach' });
  };
  let reads = 0;
  let replaced = false;
  const pages = [await dir.exportDumpPage(null, { maxBytes: 300, byReference: 'on' })];
  while (pages.at(-1)!.next !== null) {
    pages.push(await dir.exportDumpPage(pages.at(-1)!.next, { maxBytes: 300 }));
    // Once some of the table's pages are read and some are not.
    if (pages.at(-1)!.tables.at(-1)!.name === '_substrat_cost_days' && ++reads === 2) await rollup(dir);
    // The table is read to its end: replacing the counted day's rows now changes nothing the copy still reads.
    if (!replaced && reads > 0 && pages.at(-1)!.tables.at(-1)!.name !== '_substrat_cost_days') {
      replaced = true;
      await readCounted(dir);
    }
  }
  expect(replaced).toBe(true);
  const merged = mergeDumpPages(pages.map((p) => p.tables));
  const copied = merged.find((t) => t.name === '_substrat_cost_days')!;
  const cell = (row: unknown[], column: string) => row[copied.columns.indexOf(column)];
  // The case it is for: one part of the old day's rows as before the attribution, another as after it.
  expect(new Set(copied.rows.filter((r) => cell(r, 'day') === '2026-11-20').map((r) => cell(r, 'attribution')))).toEqual(new Set(['unknown', 'scope']));
  expect(copied.rows.some((r) => cell(r, 'day') === '2026-11-22')).toBe(false);

  const restored = open();
  await restored.dir.importDump(merged);
  await rollup(restored.dir);
  await readCounted(restored.dir);
  expect(await costRows(restored.stub)).toEqual(await costRows(stub));
});

it.each([
  // The day's rows come back in key order on the row ids of the old ones: `alpha` where `zeta` was. A page before and
  // a page after would carry `zeta` twice and `alpha` never, with as many rows as the table holds.
  ['inside the newest day', 'zeta'],
  ['before the table is reached', null],
] as const)('refuses a copy whose counted cost day is read %s', async (_name, script) => {
  const { dir, stub } = await seeded();
  await costDay(dir, '2026-11-21', 0, true, COUNTED);
  const last = () => runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec(`SELECT rowid AS id, script FROM _substrat_cost_days ORDER BY rowid LIMIT 3 OFFSET ${COST_ROWS}`).toArray());
  const before = await last();
  let page = await dir.exportDumpPage(null, { maxBytes: 1, byReference: 'on' });
  const at = () => page.tables.at(-1);
  while (script && !(at()?.name === '_substrat_cost_days' && at()!.rows.some((r) => r.some((c) => String(c).includes(script))))) {
    page = await dir.exportDumpPage(page.next, { maxBytes: 1 });
  }
  await costDay(dir, '2026-11-21', 0, false, COUNTED);
  const after = await last();
  expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
  expect(after.map((r) => r.script)).not.toEqual(before.map((r) => r.script));
  await runInDurableObject(stub, async (instance) => {
    await expect((instance as unknown as Directory).exportDumpPage(page.next, { maxBytes: 1 })).rejects.toThrow(/_substrat_cost_days had rows replaced while this copy was read/);
  });
});

/** The columns of a stored cost row that say whom it is attributed to, never what it cost. */
const COST_DAY_ATTRIBUTION = ['attribution', 'scope_id', 'tenant_id', 'vertical', 'kind', 'version_id', 'preview_tag'];

it('the cost rollup changes in place only whom a stored row is attributed to', () => {
  const source = Object.values(import.meta.glob('../../kernel/src/cost-rollup.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>)[0]!;
  const sets = [...source.matchAll(/UPDATE\s+_substrat_cost_days\s+SET\s+([\s\S]*?)\s+(?:FROM|WHERE)\b/g)].map((m) => m[1]!);
  expect(sets).toHaveLength(3);
  // Every write of a stored row is one of those three: none other names the table.
  // And one place replaces rows, which marks an open copy (`recordCostDay`).
  expect(source.match(/DELETE\s+FROM\s+_substrat_cost_days/g)).toHaveLength(1);
  expect(source.match(/UPDATE\s+(OR\s+\w+\s+)?_substrat_cost_days|REPLACE\s+INTO\s+_substrat_cost_days/g)).toHaveLength(3);
  const columns = sets.flatMap((set) => [...set.matchAll(/(\w+)\s*=/g)].map((m) => m[1]!));
  expect(columns.filter((c) => !COST_DAY_ATTRIBUTION.includes(c))).toEqual([]);
});

it('refuses a copy whose append-only table lost a row under its horizon while it was read', async () => {
  const { dir, stub } = await seeded();
  // One row a page, so the table is still unread when the row goes.
  await expect(() =>
    copy(
      dir,
      'on',
      () => runInDurableObject(stub, (_i, state) => void state.storage.sql.exec(`DELETE FROM vertical_version_migrations WHERE ordinal = 3`)),
      1,
    ),
  ).rejects.toThrow(/vertical_version_migrations lost 1 row\(s\) while this copy was read/);
});

it('stores a copy whose admin log lost a row to a prune while it was read, without that row, and counts what is left', async () => {
  const { dir, stub } = await seeded();
  const pages = await copy(
    dir,
    'on',
    async () => {
      await runInDurableObject(stub, (_i, state) => void state.storage.sql.exec(`DELETE FROM _substrat_admin_log WHERE id = 'adm-3'`));
      // Above the horizon: not in the copy, so not in the count it is held to.
      await addTenant(dir, 'late');
    },
    1,
  );
  const merged = mergeDumpPages(pages.map((p) => p.tables));
  expect(merged.find((t) => t.name === '_substrat_admin_log')!.rows).toHaveLength(5);
  // Each by-reference table is counted once, when it has been read to its end.
  expect(pages.flatMap((p) => p.referenceRemaining ?? []).sort((a, b) => a.table.localeCompare(b.table))).toEqual([
    { table: '_substrat_access_log', rows: 6 },
    { table: '_substrat_admin_log', rows: 5 },
    { table: '_substrat_cost_days', rows: COST_ROWS },
    { table: '_substrat_ops_failures', rows: 0 },
    { table: '_substrat_sweep_runs', rows: 0 },
    { table: 'vertical_version_migrations', rows: 6 },
  ]);
});

it('verify: copies as before, and reports what a by-reference copy would have held instead', async () => {
  const { dir } = await seeded();
  const whole = await dir.exportDump();
  const pages = await copy(dir, 'verify', async () => {
    // A drain stamps two rows and the prune removes the oldest: both are in R2 by then.
    await dir.markAccessLogDrained('acc-1', AT);
    await dir.pruneAccessLog(1);
    await addTenant(dir, 'late');
  });

  expect(mergeDumpPages(pages.map((p) => p.tables))).toEqual(whole);
  const checks = pages.at(-1)!.referenceCheck!;
  expect(checks.find((c) => c.table === '_substrat_access_log')).toEqual({
    table: '_substrat_access_log', kind: 'log', snapshotRows: 6, missing: 1, changed: 1,
    changedColumns: { drained_at: 1 }, extra: 0, ddlChanged: false,
  });
  expect(checks.find((c) => c.table === '_substrat_admin_log')).toEqual({
    table: '_substrat_admin_log', kind: 'log', snapshotRows: 6, missing: 0, changed: 0,
    changedColumns: {}, extra: 0, ddlChanged: false,
  });
  expect(checks.find((c) => c.table === 'vertical_version_migrations')).toMatchObject({ kind: 'append-only', snapshotRows: 6, missing: 0, changed: 0 });
  expect(pages.slice(0, -1).every((p) => p.referenceCheck === undefined)).toBe(true);
});

/**
 * The claims, held in source: a by-reference read cannot see a row rewritten under its horizon, so no writer may
 * UPDATE, REPLACE or upsert an append-only table; and a `log` table loses or changes a row only in the ways its entry
 * says, so no literal UPDATE, REPLACE, upsert or DELETE of one stands outside the files its `rewrittenBy` names (the
 * admin log has none: its rows leave only through the prune, which names its table at run time). A removed row of an
 * append-only table is caught at run time (above). A statement whose table name is built at run time is out of this
 * scan's sight.
 */
export function rewriteOffences(sources: Record<string, string>, registry: typeof DIRECTORY_COPY_BY_REFERENCE): string[] {
  const offences: string[] = [];
  for (const [file, text] of Object.entries(sources)) {
    if (file.includes('.test.')) continue;
    for (const [table, entry] of Object.entries(registry)) {
      const rewrites = `UPDATE\\s+(OR\\s+\\w+\\s+)?"?${table}\\b|REPLACE\\s+INTO\\s+"?${table}\\b|INTO\\s+"?${table}\\b[^;\`]*?DO\\s+UPDATE`;
      const pattern = entry.kind === 'log' ? `${rewrites}|DELETE\\s+FROM\\s+"?${table}\\b` : rewrites;
      if (entry.kind === 'log' && (entry.rewrittenBy ?? []).some((f) => file.endsWith(`/${f}`))) continue;
      if (new RegExp(pattern, 'i').test(text)) offences.push(`${file}: ${table}`);
    }
  }
  return offences;
}

it('no source rewrites a row of an append-only by-reference table, or of a log table outside the files it names', () => {
  const sources = {
    ...import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true }),
    ...import.meta.glob('../../kernel/src/**/*.ts', { query: '?raw', import: 'default', eager: true }),
  };
  expect(Object.keys(sources).length).toBeGreaterThan(50);
  expect(rewriteOffences(sources, DIRECTORY_COPY_BY_REFERENCE)).toEqual([]);
});

it('the scan sees an update or a delete of the admin log, and a write of an append-only table, in a source it is handed', () => {
  const planted = {
    '../src/a.ts': "this.sql.exec('UPDATE _substrat_admin_log SET after = ? WHERE id = ?')",
    '../src/b.ts': "sql.exec(`DELETE FROM _substrat_admin_log WHERE at < ?`)",
    '../src/c.ts': "sql.exec('INSERT OR REPLACE INTO vertical_version_migrations (version_id) VALUES (?)')",
    '../src/d.ts': "sql.exec('UPDATE _substrat_access_log SET drained_at = ?')",
    '../src/control-plane-do.ts': "sql.exec('UPDATE _substrat_access_log SET drained_at = ?')",
    '../src/e.ts': "sql.exec('SELECT * FROM _substrat_admin_log')",
  };
  expect(rewriteOffences(planted, DIRECTORY_COPY_BY_REFERENCE).sort()).toEqual([
    '../src/a.ts: _substrat_admin_log',
    '../src/b.ts: _substrat_admin_log',
    '../src/c.ts: vertical_version_migrations',
    '../src/d.ts: _substrat_access_log',
  ]);
});

/**
 * BUDGET: the rows the copy's first page writes in the directory, per table, `rowsWritten` of each cursor (index
 * entries included). A by-reference table writes none of its rows into the snapshot: the failure names the table.
 */
/** The rows `run` writes, per table: `rowsWritten` of each cursor, index entries included. */
const rowsWritten = (stub: DurableObjectStub, run: (dir: Directory) => Promise<unknown>): Promise<Record<string, number>> =>
  runInDurableObject(stub, async (instance, state) => {
    const sql = state.storage.sql;
    const exec = sql.exec.bind(sql);
    const opened: { q: string; c: { rowsWritten: number } }[] = [];
    sql.exec = ((q: string, ...b: unknown[]) => {
      const c = exec(q, ...b);
      opened.push({ q, c });
      return c;
    }) as typeof sql.exec;
    try {
      await run(instance as unknown as Directory);
    } finally {
      sql.exec = exec;
    }
    const out: Record<string, number> = {};
    for (const { q, c } of opened) {
      if (!c.rowsWritten) continue;
      const name = /\b(?:INTO|UPDATE)\s+"?([A-Za-z_][A-Za-z0-9_]*)/i.exec(q)?.[1] ?? q.slice(0, 30);
      const key = name.startsWith('_directory_copy_rows_') ? '_directory_copy_rows_*' : name;
      out[key] = (out[key] ?? 0) + c.rowsWritten;
    }
    return out;
  });

it('the first page of a by-reference copy writes the snapshot of the other tables only, and nothing for these', async () => {
  const { stub } = await seeded();
  const per = await rowsWritten(stub, (dir) => dir.exportDumpPage(null, { byReference: 'on', maxBytes: 1 }));
  const said = JSON.stringify(per);
  for (const table of Object.keys(DIRECTORY_COPY_BY_REFERENCE)) {
    expect(per[table], `${table} wrote rows on the first page of a by-reference copy: ${said}`).toBeUndefined();
  }
  expect(per['_directory_copy'], said).toBeLessThanOrEqual(1);
  // One row a table, none a row: 97 tables today, so the budget moves with the schema and never with the data.
  expect(per['_directory_copy_tables'], said).toBeLessThanOrEqual(120);
  expect(per['_directory_copy_rows_*'] ?? 0, said).toBeLessThanOrEqual(12);
});

it('a whole by-reference copy writes as many rows with ten times the cost rows', async () => {
  const whole = async (objects: number) => {
    const { dir, stub } = await seeded();
    await costDay(dir, '2026-11-21', objects);
    const pages: DirectoryDumpPage[] = [];
    const written = await rowsWritten(stub, async (d) => {
      pages.push(await d.exportDumpPage(null, { byReference: 'on', maxBytes: 8_000 }));
      while (pages.at(-1)!.next !== null) pages.push(await d.exportDumpPage(pages.at(-1)!.next, { maxBytes: 8_000 }));
    });
    const rows = pages.flatMap((p) => p.tables).filter((t) => t.name === '_substrat_cost_days').reduce((n, t) => n + t.rows.length, 0);
    return { written, rows };
  };
  const [n, tenN] = [await whole(6), await whole(60)];
  expect([n.rows, tenN.rows]).toEqual([COST_ROWS + 25, COST_ROWS + 241]);
  expect(tenN.written).toEqual(n.written);
});

it('replacing a counted day marks an open copy with one row, once, and writes nothing where none is open', async () => {
  const { dir, stub } = await seeded();
  const count = (d: Directory) => costDay(d, '2026-11-21', 0, true, COUNTED);
  await count(dir);
  const mark = async () => (await rowsWritten(stub, count))['_directory_copy_tables'];
  expect(await mark()).toBeUndefined();
  await dir.exportDumpPage(null, { maxBytes: 1, byReference: 'on' });
  expect([await mark(), await mark()]).toEqual([1, undefined]);
});

/**
 * A table a prune can name is a `log`, never `append-only`: a prune deletes rows under a copy's horizon, and an
 * append-only table that loses one refuses the copy, every night the prune walks. The set of tables a prune can name
 * is DERIVED, not listed: every table the directory lake ships (`DIRECTORY_LAKE_DATASETS`, the tables its window prune
 * takes), plus every table a literal `DELETE FROM` in the kernel's or this adapter's source names. A new prune
 * nobody classified is red here: its table is in that set, and it must be declared `log` (or, for the one deliberate
 * exception below, be named in it with its reason).
 */
const DELETED_WITH_ITS_OWNER: Record<string, string> = {
  vertical_version_migrations: "removed only with its app or when a version is split again; a copy that overlaps it is refused by the row count, never stored short",
};

it('no table a prune can name is declared append-only, unless it is named as deleted with its owner', () => {
  const sources = {
    ...import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true }),
    ...import.meta.glob('../../kernel/src/**/*.ts', { query: '?raw', import: 'default', eager: true }),
  };
  const deleted = new Set<string>(Object.values(DIRECTORY_LAKE_DATASETS).map((d) => d.table));
  for (const [file, text] of Object.entries(sources)) {
    if (file.includes('.test.')) continue;
    for (const m of text.matchAll(/DELETE\s+FROM\s+"?([A-Za-z_][A-Za-z0-9_]*)\b/gi)) deleted.add(m[1]!);
  }
  // The scan reads the source it is given: the dataset tables are in it by construction, and so is the table that started this.
  expect(deleted.has('_substrat_admin_log')).toBe(true);
  expect(deleted.has('vertical_version_migrations')).toBe(true);
  const wrong = Object.entries(DIRECTORY_COPY_BY_REFERENCE)
    .filter(([n, t]) => t.kind === 'append-only' && deleted.has(n) && !(n in DELETED_WITH_ITS_OWNER))
    .map(([n]) => n);
  expect(wrong, 'declared append-only, but a prune or a delete can name them: declare them `log`').toEqual([]);
  // Nothing excepted that no longer needs it.
  for (const n of Object.keys(DELETED_WITH_ITS_OWNER)) expect(DIRECTORY_COPY_BY_REFERENCE[n]?.kind, n).toBe('append-only');
});
