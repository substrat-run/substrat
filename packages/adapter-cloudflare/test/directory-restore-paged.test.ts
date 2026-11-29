import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { platformActorId, tenantId, type ScopeDumpTable } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * #3494: a directory restore of a copy larger than one RPC (32 MiB) or an isolate. The host stages
 * the copy's pages one RPC each, and the directory loads them from its stage in one transaction.
 * The first two cases go through the host, as `POST /directory/restore` does; the third holds the
 * directory object's stage to its rules.
 */
interface Directory {
  exportDump(): Promise<ScopeDumpTable[]>;
  importDump(tables: ScopeDumpTable[]): Promise<void>;
  stageRestorePage(stageId: string, seq: number, tables: ScopeDumpTable[]): Promise<{ staged: boolean }>;
  commitStagedRestore(stageId: string, audit?: unknown, opts?: { overwrite?: boolean }): Promise<{ tables: number; rows: number }>;
  discardStagedRestore(stageId: string): Promise<{ discarded: boolean }>;
  createTenant(id: string, slug: string, name: string, createdAt: string, by: null, audit: unknown): Promise<unknown>;
  listTenants(): Promise<{ id: string }[]>;
}

const AT = '2026-11-28T00:00:00.000Z';
const staff = platformActorId.parse(ulid());

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

/** The stage tables a directory object holds now. */
const stageTables = (stub: DurableObjectStub) =>
  runInDurableObject(stub, (_i, state) =>
    (state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB '_directory_restore*'`).toArray() as { name: string }[])
      .map((r) => r.name));

async function* pagesOf(...pages: ScopeDumpTable[][]): AsyncGenerator<ScopeDumpTable[]> {
  yield* pages;
}

// Budget exception: the copy has to be over 32 MiB to show the cap, so this test writes ~40 MB into
// the directory twice (the stage, then the load). Measured at ~1.2 s locally; timeout 30 s.
it('restores a copy over 32 MiB a page per RPC, where the whole dump is refused at the RPC', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  try {
    const newTenant = () => tenantId.parse(ulid());
    const a = newTenant();
    const b = newTenant();
    const later = newTenant();
    const c = newTenant();
    for (const [id, n] of [[a, 'a'], [b, 'b']] as const) await host.admin.createTenant(staff, { id, slug: `big-${n}`, name: n });
    const copy = await host.admin.exportDirectory(staff);
    // Thirty-six admin rows of 1 MiB each: an admin log is a table every copy carries.
    const admin = copy.tables.find((t) => t.name === '_substrat_admin_log')!;
    const idAt = admin.columns.indexOf('id');
    const afterAt = admin.columns.indexOf('after');
    // `after` is read as JSON in the directory, so the padding is a JSON value.
    const big = JSON.stringify({ padding: 'x'.repeat(1024 * 1024) });
    const bigRows = Array.from({ length: 36 }, (_, i) => {
      const row = [...admin.rows[0]!];
      row[idAt] = `adm-big-${String(i).padStart(2, '0')}`;
      row[afterAt] = big;
      return row;
    });
    const tables = copy.tables.map((t) => (t === admin ? { ...t, rows: [...t.rows, ...bigRows] } : t));
    // After the export, so the restore is seen to take the directory back to the copy.
    await host.admin.createTenant(staff, { id: later, slug: 'big-later', name: 'later' });

    await expect(() => host.admin.restoreDirectory(staff, { capturedAt: AT, tables })).rejects.toThrow(/32\s*MiB/);
    // As a copy written before pages existed arrives: the whole directory as one page.
    await host.admin.restoreDirectoryPaged!(staff, { capturedAt: AT, pages: pagesOf(tables), overwrite: true });

    expect((await host.admin.listTenants(staff)).map((t) => t.id).sort()).toEqual([a, b].sort());
    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    const loaded = await runInDurableObject(stub, (_i, state) =>
      state.storage.sql.exec(`SELECT COUNT(*) AS n, SUM(LENGTH(after)) AS bytes FROM _substrat_admin_log WHERE id GLOB 'adm-big-*'`).one());
    expect(loaded).toEqual({ n: 36, bytes: 36 * big.length });
    expect(await stageTables(stub)).toEqual([]);
    const [restore] = await host.admin.auditLog(staff, { action: 'restoreDirectory' });
    expect(restore?.after).toMatchObject({ capturedAt: AT, paged: true, stagedPages: expect.any(Number) });
    expect((restore?.after as { stagedPages: number }).stagedPages).toBeGreaterThan(4);
    // The restored directory takes a write.
    await host.admin.createTenant(staff, { id: c, slug: 'big-c', name: 'c' });
    expect((await host.admin.listTenants(staff)).map((t) => t.id)).toContain(c);
  } finally {
    await host.close();
  }
}, 30_000);

it('a paged restore that fails part-way, or has no consent over tenants, leaves the directory as it was and no stage behind', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  try {
    await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: 'cut-keep', name: 'keep' });
    const before = (await host.admin.listTenants(staff)).map((t) => t.id).sort();
    // Pages of a small directory of its own: this case reads nothing another left in the host's.
    const source = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`restore-cut-${ulid()}`)) as unknown as Directory;
    const tables = await source.exportDump();
    async function* cutOff(): AsyncGenerator<ScopeDumpTable[]> {
      yield tables.slice(0, 3);
      throw new Error('directory backup is missing page 1');
    }
    await expect(() => host.admin.restoreDirectoryPaged!(staff, { capturedAt: AT, pages: cutOff(), overwrite: true })).rejects.toThrow(/missing page 1/);
    expect((await host.admin.listTenants(staff)).map((t) => t.id).sort()).toEqual(before);
    expect(await stageTables(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')))).toEqual([]);
    // Every page read, but no consent, over a directory that holds tenants: refused when it would
    // replace them, nothing changed, and no stage left.
    await expect(() => host.admin.restoreDirectoryPaged!(staff, { capturedAt: AT, pages: pagesOf(tables) })).rejects.toThrow(/not empty/);
    expect((await host.admin.listTenants(staff)).map((t) => t.id).sort()).toEqual(before);
    expect(await stageTables(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')))).toEqual([]);
  } finally {
    await host.close();
  }
});

it('the stage takes pages in order, refuses a changed table, a foreign restore and its own tables in a dump, and a refused commit (no consent, or a bad table) changes nothing', async () => {
  const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`restore-paged-${ulid()}`));
  const dir = stub as unknown as Directory;
  await dir.createTenant('t-keep', 'keep', 'Keep', AT, null, {
    id: 'adm-keep', actor: 'act_test', action: 'createTenant', tenantId: 't-keep', scopeId: null, vertical: null, before: null, after: null, at: AT,
  });
  const dump = await dir.exportDump();
  const [first, second] = dump.filter((t) => t.rows.length > 0);
  const stageId = ulid();

  expect(await dir.stageRestorePage(stageId, 0, [first!])).toEqual({ staged: true });
  expect(await dir.stageRestorePage(stageId, 0, [first!])).toEqual({ staged: false });
  await expect(() => dir.stageRestorePage(stageId, 2, [second!])).rejects.toThrow(/restore page 2 arrived before page 1/);
  await expect(() => dir.stageRestorePage(stageId, 1, [{ ...first!, ddl: first!.ddl.replace(/\)\s*$/, ', extra TEXT)') }])).rejects.toThrow(
    /changed between the copy's pages/,
  );
  await expect(() => dir.stageRestorePage(ulid(), 0, [first!])).rejects.toThrow(/another directory restore is being staged/);
  await expect(() =>
    dir.importDump([{ name: '_directory_restore_tables', ddl: 'CREATE TABLE _directory_restore_tables (a TEXT)', columns: ['a'], rows: [] }]),
  ).rejects.toThrow(/a table no directory dump carries/);
  expect((await dir.exportDump()).map((t) => t.name).filter((n) => n.startsWith('_directory_restore'))).toEqual([]);

  // A table this directory does not build is staged, then refused at the commit, before any drop.
  await dir.stageRestorePage(stageId, 1, [{ name: 'not_built_here', ddl: 'CREATE TABLE not_built_here (a TEXT)', columns: ['a'], rows: [['v']] }]);
  // No consent over a directory holding a tenant: refused before the load reads anything.
  await expect(() => dir.commitStagedRestore(stageId)).rejects.toThrow(/not empty/);
  await expect(() => dir.commitStagedRestore(stageId, undefined, { overwrite: true })).rejects.toThrow(/not_built_here/);
  expect((await dir.listTenants()).map((t) => t.id)).toEqual(['t-keep']);
  expect((await stageTables(stub)).length).toBeGreaterThan(0);

  // An abandoned stage (no page for 15 minutes) is replaced by the next restore's first page.
  await runInDurableObject(stub, (_i, state) => {
    state.storage.sql.exec(`UPDATE _directory_restore SET touched_at = ?`, new Date(Date.now() - 16 * 60_000).toISOString());
  });
  const next = ulid();
  expect(await dir.stageRestorePage(next, 0, [first!])).toEqual({ staged: true });
  await expect(() => dir.commitStagedRestore(stageId)).rejects.toThrow(/no longer staged here/);
  expect(await dir.discardStagedRestore(stageId)).toEqual({ discarded: false });
  expect(await dir.discardStagedRestore(next)).toEqual({ discarded: true });
  expect(await stageTables(stub)).toEqual([]);
});
