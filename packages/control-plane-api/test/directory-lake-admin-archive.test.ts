// `node:sqlite` runs the read's lake SQL for real, as `directory-lake-census.test.ts` does.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { DelegatedReadRecord, PlatformActorId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { readAdminArchive } from '../src/directory-lake-admin-archive.js';

const actor = '01JSTAFF000000000000000001' as PlatformActorId;
const ID = '01JADMIN000000000000000001';
const TENANT = '01JTENANT0000000000000000A';

/** The directory's stored admin row (snake_case, JSON columns as text): whole, or as its projection. */
const stored = (after: string, over: Record<string, unknown> = {}) => JSON.stringify({
  id: ID, actor, action: 'linkIdentity', tenant_id: TENANT, scope_id: null, vertical: null,
  before: null, after, caused_by: null, on_behalf_of: null, at: '2026-08-01T00:00:00.000Z', ...over,
});
const WHOLE = stored('{"externalId":"sub-1","reason":"typed text"}');
const PROJECTED = JSON.parse(stored('{}')) as Record<string, unknown>;
const sealed = (plain: string, over: Record<string, unknown> = {}) => ({ version: 1, owner: `tenant:${TENANT}`, keyId: 'k', ciphertext: plain, ...over });

/** The lake's directory table, holding `versions` of the admin row: [captured_at, seq, _archive or none]. */
function lakeOf(versions: [string, number | string | null, unknown?][]) {
  const db = new DatabaseSync(':memory:');
  db.exec(`ATTACH ':memory:' AS kernel; CREATE TABLE kernel.directory (dataset TEXT, row_key TEXT, captured_at TEXT, seq INTEGER, row TEXT)`);
  const insert = db.prepare('INSERT INTO kernel.directory VALUES (?, ?, ?, ?, ?)');
  insert.run('access_log', ID, '2026-12-01T00:00:00.000Z', 99, '{}');
  for (const [at, seq, cell] of versions) insert.run('admin_log', ID, at, seq, JSON.stringify({ ...PROJECTED, ...(cell ? { _archive: cell } : {}) }));
  return { query: async (sql: string) => db.prepare(sql).all() as Record<string, unknown>[] };
}

function adminOf() {
  const reads: DelegatedReadRecord[] = [];
  const opened: unknown[] = [];
  const admin = {
    recordDelegatedRead: async (_a: PlatformActorId, r: DelegatedReadRecord) => void reads.push(r),
    // A stand-in for the directory's key: key `k` "opens" a cell to its ciphertext, any other key to nothing.
    openAdminArchive: async (_a: PlatformActorId, items: { keyId: string; ciphertext: string }[]) => {
      opened.push(...items);
      return items.map((i) => (i.keyId === 'k' ? i.ciphertext : null));
    },
  } as unknown as HostAdmin;
  return { admin, reads, opened };
}

describe('the admin log\'s whole archive, one row (K-70)', () => {
  it('opens the newest version\'s sealed copy whole, beside its projection, and records the lake read', async () => {
    const { admin, reads, opened } = adminOf();
    // An older version sealed to other text, then the newest (a later capture), sealed whole.
    const lake = lakeOf([['2026-08-01T00:00:01.000Z', 5, sealed(stored('{"old":true}'))], ['2026-08-02T00:00:00.000Z', 1, sealed(WHOLE)]]);
    const result = await readAdminArchive({ admin, actor, lake }, ID);
    expect(result).toMatchObject({
      id: ID, status: 'opened', capturedAt: '2026-08-02T00:00:00.000Z',
      projection: { id: ID, tenantId: TENANT, after: {} },
      entry: { id: ID, tenantId: TENANT, after: { externalId: 'sub-1', reason: 'typed text' } },
    });
    expect(opened).toHaveLength(1);
    expect(reads).toEqual([{ method: 'lakeDirectory', tenantId: null, scopeId: null, params: { dataset: 'admin_log', id: ID }, resultCount: 1 }]);
  });

  it.each([
    ['newer than', '2026-08-02T00:00:00.000Z', 'opened'],
    ['older than', '2026-07-31T00:00:00.000Z', 'no-archive'],
  ])('ranks a backfilled version (no seq) by its time, %s a captured one, in either order the engine answers', async (_why, backfilledAt, status) => {
    // The backfill ships its versions with no seq (`backfillDirectoryLake`): sealed here, and the captured one not.
    const backfilled: [string, null, unknown] = [backfilledAt, null, sealed(WHOLE)];
    const captured: [string, number] = ['2026-08-01T00:00:00.000Z', 7];
    for (const versions of [[backfilled, captured], [captured, backfilled]]) {
      const { admin } = adminOf();
      expect(await readAdminArchive({ admin, actor, lake: lakeOf(versions) }, ID)).toMatchObject({ status });
    }
  });

  it.each([
    ['no version in the lake', [], 'missing'],
    // An older sealed copy never answers for a newer version that carries none.
    ['a newest version with no seal, behind a sealed older one', [['2026-08-01T00:00:00.000Z', 1, sealed(WHOLE)], ['2026-08-01T00:00:00.000Z', 2]], 'no-archive'],
    ['a cell sealed under another owner', [['2026-08-01T00:00:00.000Z', 1, sealed(WHOLE, { owner: 'platform' })]], 'no-archive'],
    ['a cell shredded before it shipped', [['2026-08-01T00:00:00.000Z', 1, { version: 1, owner: `tenant:${TENANT}`, shredded: true }]], 'shredded'],
    ['a cell the directory\'s keys do not open', [['2026-08-01T00:00:00.000Z', 1, sealed(WHOLE, { keyId: 'gone' })]], 'unopenable'],
    ['a cell that opens to another row', [['2026-08-01T00:00:00.000Z', 1, sealed(stored('{}', { id: '01JADMIN000000000000000002' }))]], 'differs'],
  ] as [string, [string, number, unknown?][], string][])('answers the projection alone for %s', async (_why, versions, status) => {
    const { admin } = adminOf();
    const result = await readAdminArchive({ admin, actor, lake: lakeOf(versions) }, ID);
    expect(result).toMatchObject({ status, entry: null });
    expect(result.projection === null).toBe(status === 'missing');
  });

  it('refuses what it cannot answer rather than guess', async () => {
    const { admin } = adminOf();
    const many = Array.from({ length: 9 }, (_, i): [string, number, unknown] => ['2026-08-01T00:00:00.000Z', i, sealed(WHOLE)]);
    await expect(readAdminArchive({ admin, actor, lake: lakeOf(many) }, ID)).rejects.toMatchObject({ reason: 'answer-full' });
    // A version whose time does not parse would leave the engine's first row as the newest, which here is
    // an older sealed copy; refused rather than opened.
    const unordered = lakeOf([['2026-08-01T00:00:00.000Z', 1, sealed(stored('{"old":true}'))], ['not a time', 2]]);
    await expect(readAdminArchive({ admin, actor, lake: unordered }, ID)).rejects.toMatchObject({ reason: 'unordered' });
    const badSeq = lakeOf([['2026-08-01T00:00:00.000Z', 1, sealed(stored('{"old":true}'))], ['2026-08-01T00:00:00.000Z', 'x']]);
    await expect(readAdminArchive({ admin, actor, lake: badSeq }, ID)).rejects.toMatchObject({ reason: 'unordered' });
    await expect(readAdminArchive({ admin, actor, lake: lakeOf([]) }, "x' OR '1'='1")).rejects.toMatchObject({ reason: 'key-outside-alphabet' });
    await expect(readAdminArchive({ admin, actor, lake: undefined }, ID)).rejects.toMatchObject({ reason: 'no-lake' });
    const { openAdminArchive: _gone, ...closed } = admin as unknown as Record<string, unknown>;
    await expect(readAdminArchive({ admin: closed as unknown as HostAdmin, actor, lake: lakeOf([]) }, ID)).rejects.toMatchObject({ reason: 'unsupported' });
  });
});
