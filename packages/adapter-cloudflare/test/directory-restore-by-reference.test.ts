import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { platformActorId, tenantId, type ScopeDumpTable } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { backupDirectoryIfDue, createR2DirectoryBackupStore } from '@substrat-run/control-plane-api';
import { DIRECTORY_COPY_BY_REFERENCE } from '../src/directory-copy-reference.js';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The restore of a directory copy taken by reference (#3325), through the path `POST /directory/restore`
 * takes: the copy is written by the daily backup into the store, read back a stored page at a time, staged
 * by the host one RPC each (`stageRestorePage`) and committed in one unit (`commitStagedRestoreAndAudit`).
 * The by-reference copy was until now restored only whole (`importDump`, directory-copy-by-reference.test.ts).
 */
interface Directory {
  exportDump(): Promise<ScopeDumpTable[]>;
}

const staff = platformActorId.parse(ulid());
const PAGE_BYTES = 300;

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

const directoryStub = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));

/** An R2 bucket held in memory, with the calls the directory store makes. */
function memoryBucket() {
  const held = new Map<string, { body: string; customMetadata?: Record<string, string> }>();
  return {
    held,
    put: async (key: string, body: string, o?: { customMetadata?: Record<string, string> }) => {
      held.set(key, { body, ...(o?.customMetadata ? { customMetadata: o.customMetadata } : {}) });
    },
    get: async (key: string) => (held.has(key) ? { text: async () => held.get(key)!.body } : null),
    delete: async (keys: string | string[]) => {
      for (const key of [keys].flat()) held.delete(key);
    },
    list: async (o: { prefix?: string; delimiter?: string } = {}) => ({
      objects: [...held.entries()]
        .filter(([k]) => k.startsWith(o.prefix ?? '') && !(o.delimiter && k.slice((o.prefix ?? '').length).includes(o.delimiter)))
        .map(([key, v]) => ({ key, size: v.body.length, ...(v.customMetadata ? { customMetadata: v.customMetadata } : {}) })),
      truncated: false,
    }),
  };
}

const stageTables = () =>
  runInDurableObject(directoryStub(), (_i, state) =>
    state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB '_directory_restore*'`).toArray().map((r) => r.name));

/**
 * One row in every table the copy reads by reference, its NOT NULL columns given a value of their type,
 * so a table added to the registry is held here without a change to this file.
 */
const plantReferenced = (tag: string) =>
  runInDurableObject(directoryStub(), (_i, state) => {
    for (const table of Object.keys(DIRECTORY_COPY_BY_REFERENCE)) {
      const cols = state.storage.sql
        .exec(`SELECT name, type FROM pragma_table_info(?) WHERE "notnull" = 1 AND dflt_value IS NULL`, table)
        .toArray() as { name: string; type: string }[];
      const values = cols.map((c, i) => (/INT/i.test(c.type) ? 1000 + i : `${tag}-${table}-${c.name}`));
      state.storage.sql.exec(
        `INSERT INTO "${table}" (${cols.map((c) => `"${c.name}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
        ...values,
      );
    }
  });

/**
 * A directory with tenants, their admin rows, access rows, a stored version's migrations (the
 * append-only table) and a row planted in every by-reference table, copied by reference into the store
 * in small pages. Between the copy's first page and the rest, a tenant is created and a row planted in
 * every by-reference table again: all after the copy's instant. Answers the directory as it stood at
 * that instant, and the store holding the copy.
 */
async function copiedByReference(host: CloudflareScopeHost, tag: string) {
  for (let i = 0; i < 4; i++) {
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: `${tag}-${i}`, name: `${tag} ${i}` });
    await host.admin.listTenants(staff);
  }
  const insertMigrations = (version: string, n: number) =>
    runInDurableObject(directoryStub(), (_i, state) => {
      for (let i = 0; i < n; i++) {
        state.storage.sql.exec(
          `INSERT INTO vertical_version_migrations (version_id, ordinal, module_id, version, sql) VALUES (?, ?, 'm', ?, 'SELECT 1')`,
          version, i, `000${i}-x`,
        );
      }
    });
  await insertMigrations(`v-${tag}`, 4);
  await plantReferenced(`${tag}-before`);
  const atInstant = await (directoryStub() as unknown as Directory).exportDump();

  const bucket = memoryBucket();
  const store = createR2DirectoryBackupStore(bucket);
  let first = true;
  const admin = {
    ...host.admin,
    exportDirectoryPage: async (...[actor, cursor, opts]: Parameters<NonNullable<typeof host.admin.exportDirectoryPage>>) => {
      const page = await host.admin.exportDirectoryPage!(actor, cursor, { ...opts, maxBytes: PAGE_BYTES });
      if (first) {
        first = false;
        await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: `${tag}-late`, name: 'late' });
        await insertMigrations(`v-${tag}-late`, 2);
        await plantReferenced(`${tag}-late`);
      }
      return page;
    },
  };
  const { taken } = await backupDirectoryIfDue({ admin, store, actor: staff, byReference: 'on', force: true });
  expect(taken).not.toBeNull();
  return { atInstant, store, bucket, capturedAt: taken!.capturedAt };
}

const rowsOf = (tables: ScopeDumpTable[]) => new Map(tables.map((t) => [t.name, t]));

it('restores a by-reference copy page by page from the store, every table as it stood at the copy, and the directory takes writes', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  try {
    const { atInstant, store, bucket, capturedAt } = await copiedByReference(host, 'ref');
    const pageKeys = [...bucket.held.keys()].filter((k) => k.includes(`${capturedAt}/`));
    expect(pageKeys.length, 'the copy must span pages for this case to restore it a page at a time').toBeGreaterThan(3);
    // Written after the copy: the restore takes the directory back to without it.
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: 'ref-after', name: 'after' });

    await host.admin.restoreDirectoryPaged!(staff, { capturedAt, pages: (await store.pages!({ capturedAt }))!, overwrite: true });

    const back = rowsOf(await (directoryStub() as unknown as Directory).exportDump());
    const want = rowsOf(atInstant);
    expect([...back.keys()].sort()).toEqual([...want.keys()].sort());
    for (const [name, table] of want) {
      const got = back.get(name)!;
      expect(got.columns, `${name}: columns`).toEqual(table.columns);
      // The restore writes its own audit row; every other row is the copy's.
      const rows = name === '_substrat_admin_log'
        ? got.rows.filter((r) => r[got.columns.indexOf('action')] !== 'restoreDirectory')
        : got.rows;
      expect(rows, `${name}: rows`).toEqual(table.rows);
    }
    // The tables read by reference are in the copy with their rows, not empty.
    for (const name of Object.keys(DIRECTORY_COPY_BY_REFERENCE)) expect(want.get(name)?.rows.length, name).toBeGreaterThan(0);
    expect(await stageTables()).toEqual([]);
    const [restore] = await host.admin.auditLog(staff, { action: 'restoreDirectory' });
    expect(restore?.after).toMatchObject({ capturedAt, paged: true });
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: 'ref-takes-writes', name: 'w' });
    expect((await host.admin.listTenants(staff)).map((t) => t.slug)).toContain('ref-takes-writes');
  } finally {
    await host.close();
  }
});

it('refuses a by-reference copy with a stored page missing before it commits, and leaves the directory and no stage', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  try {
    const { store, bucket, capturedAt } = await copiedByReference(host, 'gap');
    const pageKeys = [...bucket.held.keys()].filter((k) => k.includes(`${capturedAt}/`)).sort();
    expect(pageKeys.length).toBeGreaterThan(3);
    // The last stored page: every page before it has been staged when the gap is reached.
    const lastSeq = pageKeys.length - 1;
    const missing = pageKeys.find((k) => k.endsWith(`/${lastSeq}.json`)) ?? pageKeys.at(-1)!;
    bucket.held.delete(missing);
    const before = await (directoryStub() as unknown as Directory).exportDump();

    const pages = (await store.pages!({ capturedAt }))!;
    await expect(() => host.admin.restoreDirectoryPaged!(staff, { capturedAt, pages, overwrite: true })).rejects.toThrow(new RegExp(`missing page ${lastSeq}`));

    expect(await (directoryStub() as unknown as Directory).exportDump()).toEqual(before);
    expect(await stageTables()).toEqual([]);
  } finally {
    await host.close();
  }
});
