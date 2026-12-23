// `node:sqlite` runs the census's lake SQL for real, as `directory-lake-reads.test.ts` does: the
// `row_key IN (…)` and the LIMIT under test are SQL, not a mock's.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { DelegatedReadRecord, PlatformActorId } from '@substrat-run/contracts';
import type { DirectoryLakeCensusPage, HostAdmin } from '@substrat-run/kernel';
import { censusDirectoryLake } from '../src/directory-lake-census.js';
import { lakeKeyLiteral } from '../src/directory-lake-reads.js';

const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const actor = '01JSTAFF000000000000000001' as PlatformActorId;
const OLD = '2026-09-01T00:00:00.000Z';
const verdict = { dataset: 'access_log', cut: '', capturing: true, backfilledAt: OLD, queuedBeforeCut: false, refused: null } as const;

/** The lake's directory table, holding `keys` of `dataset`, each `versions` times. */
function lakeOf(dataset: string, keys: string[], versions = 1, others: [string, string][] = [], rowOf: (key: string) => string = () => '{}') {
  const db = new DatabaseSync(':memory:');
  db.exec(`ATTACH ':memory:' AS kernel; CREATE TABLE kernel.directory (dataset TEXT, row_key TEXT, row TEXT)`);
  const insert = db.prepare('INSERT INTO kernel.directory VALUES (?, ?, ?)');
  for (const k of keys) for (let v = 0; v < versions; v++) insert.run(dataset, k, rowOf(k));
  for (const [d, k] of others) insert.run(d, k, '{}');
  return { query: async (sql: string) => db.prepare(sql).all() as Record<string, unknown>[] };
}

function adminOf(rows: DirectoryLakeCensusPage['rows']) {
  const reads: DelegatedReadRecord[] = [];
  const asked: unknown[][] = [];
  const admin = {
    directoryLakeCensus: async (...args: unknown[]): Promise<DirectoryLakeCensusPage> => {
      asked.push(args.slice(1));
      return { dataset: 'access_log', verdict: { ...verdict, cut: args[2] as string }, rows, next: rows.length ? 7 : null, done: true };
    },
    recordDelegatedRead: async (_a: PlatformActorId, r: DelegatedReadRecord) => void reads.push(r),
    // A stand-in for the directory's key: key `k` "opens" a cell to its ciphertext, any other key to nothing.
    openAdminArchive: async (_a: PlatformActorId, items: { keyId: string; ciphertext: string }[]) =>
      items.map((i) => (i.keyId === 'k' ? i.ciphertext : null)),
  } as unknown as HostAdmin;
  return { admin, reads, asked };
}

const KEYS = ['01JACCESS00000000000000001', '01JACCESS00000000000000002', '01JACCESS00000000000000003'];

describe('the directory lake census (K-70, #3481)', () => {
  it('names each key before the cut the lake does not hold, at the window start by default, and records the lake read', async () => {
    const { admin, reads, asked } = adminOf(KEYS.map((rowKey) => ({ rowKey, at: OLD })));
    // Two versions of a key the lake holds, and the missing key held only under another data set.
    const lake = lakeOf('access_log', [KEYS[0]!, KEYS[2]!], 2, [['admin_log', KEYS[1]!]]);
    const result = await censusDirectoryLake({ admin, actor, lake, nowMs: NOW }, { dataset: 'access_log', after: 0, limit: 200 });
    const cut = '2026-11-04T12:00:00.000Z';
    expect(asked).toEqual([['access_log', cut, 0, 200]]);
    expect(result).toMatchObject({ dataset: 'access_log', checked: 3, missing: [{ rowKey: KEYS[1], at: OLD }], next: 7, done: true });
    expect(result.verdict.cut).toBe(cut);
    expect(reads).toEqual([{ method: 'lakeDirectory', tenantId: null, scopeId: null, params: { dataset: 'access_log', until: cut, after: 0, limit: 200 }, resultCount: 2 }]);

    // A data set pruned to a window of its own (the admin log's, K-70) is counted at that window.
    await censusDirectoryLake({ admin, actor, lake, nowMs: NOW, windows: { admin_log: 90 } }, { dataset: 'admin_log', after: 0, limit: 10 });
    expect(asked[1]).toEqual(['admin_log', '2026-09-10T12:00:00.000Z', 0, 10, { whole: true }]);
  });

  it('proves the admin log to the row: each held row\'s sealed copy must open to the directory\'s own row', async () => {
    const [a, b, c, d] = ['01JADMIN000000000000000001', '01JADMIN000000000000000002', '01JADMIN000000000000000003', '01JADMIN000000000000000004'];
    const whole = (id: string) => JSON.stringify({ id, action: 'linkIdentity', after: `{"externalId":"sub-of-${id}"}` });
    const { admin } = adminOf([a, b, c, d].map((rowKey, i) => ({ seq: i + 1, rowKey, at: OLD, tenantId: 'T1', whole: whole(rowKey) })));
    const sealed = (plain: string) => ({ version: 1, owner: 'tenant:T1', keyId: 'k', ciphertext: plain });
    const lake = lakeOf('admin_log', [a!, b!, c!], 1, [], (key) => JSON.stringify({
      id: key,
      // a: sealed whole; b: its projection only; c: a sealed copy of another row.
      ...(key === a ? { _archive: sealed(whole(a)) } : key === c ? { _archive: sealed(whole(a!)) } : {}),
    }));
    const result = await censusDirectoryLake({ admin, actor, lake, nowMs: NOW }, { dataset: 'admin_log', after: 0, limit: 10 });
    expect(result).toMatchObject({
      checked: 4,
      missing: [{ rowKey: d, at: OLD }],
      unarchived: [{ rowKey: b, at: OLD, reason: 'no-archive' }, { rowKey: c, at: OLD, reason: 'differs' }],
    });
    // A host that cannot open the archive cannot prove the admin log, so its census refuses.
    const { openAdminArchive: _gone, ...closed } = admin as unknown as Record<string, unknown>;
    await expect(censusDirectoryLake({ admin: closed as unknown as HostAdmin, actor, lake, nowMs: NOW }, { dataset: 'admin_log', after: 0, limit: 10 }))
      .rejects.toMatchObject({ reason: 'unsupported' });
  });

  it('asks for a key of several columns as the lake holds it, and names the one it does not hold', async () => {
    // As `json_array` writes a cost day's key: day, script, scope, object class, object, dimension.
    const costs = ['rows_written', 'worker_cpu_us'].map((d) => JSON.stringify(['2026-09-01', 'todo@acme', '', '', '', d]));
    const { admin } = adminOf(costs.map((rowKey) => ({ rowKey, at: '2026-09-01' })));
    const result = await censusDirectoryLake({ admin, actor, lake: lakeOf('cost_days', [costs[0]!]), nowMs: NOW }, { dataset: 'cost_days', after: 0, limit: 10 });
    expect(result).toMatchObject({ checked: 2, missing: [{ rowKey: costs[1], at: '2026-09-01' }], done: true });
  });

  it.each([
    ['a quote in a part', `["2026-09-01","a' OR '1'='1"]`],
    ['a part that is not text', '["2026-09-01",1]'],
    ['fewer parts than the key has', '["2026-09-01"]'],
    ['text beside the array', '["2026-09-01", "t1"]'],
    ['no array', '2026-09-01'],
  ])('refuses a key of two columns holding %s', (_why, key) => {
    expect(lakeKeyLiteral(key, 2)).toBeNull();
  });

  it('refuses a page whose answer may have cut a key off', async () => {
    const { admin } = adminOf(KEYS.slice(0, 1).map((rowKey) => ({ rowKey, at: OLD })));
    await expect(censusDirectoryLake({ admin, actor, lake: lakeOf('access_log', KEYS.slice(0, 1), 9), nowMs: NOW }, { dataset: 'access_log', after: 0, limit: 10 }))
      .rejects.toMatchObject({ reason: 'answer-full' });
  });
});
