// `node:sqlite`, as directory-lake.test.ts: the kernel declares no better-sqlite3.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { platformActorId } from '@substrat-run/contracts';
import { ADMIN_LOG_INDEXES_SQL } from '../src/admin-log-ddl.js';
import { ADMIN_ARCHIVE_KEYS_DDL, adminArchiveKeyRecords, type DirectoryLakeArchiveCell } from '../src/directory-lake-archive.js';
import {
  DIRECTORY_LAKE_DDL,
  ackDirectoryOutbox,
  advanceDirectoryLakeArchiveBackfill,
  advanceDirectoryLakeBackfill,
  directoryLakePruneVerdict,
  pruneDirectoryLakeWindow,
  readDirectoryLakeBackfill,
  readDirectoryLakeCensus,
  readDirectoryOutbox,
  setDirectoryLakeCapture,
  sweepDirectoryLake,
  type DirectoryLakeRow,
  type DirectoryLakeSweepReport,
} from '../src/directory-lake.js';
import type { HostAdmin } from '../src/scope-host.js';
import { webCryptoSecretBox } from '../src/secret-box.js';
import { createSubjectKeys } from '../src/subject-keys.js';
import type { RedactionSql } from '../src/subject-redaction.js';

/**
 * K-70: with `archiveAdminLog`, each admin row reaches the lake twice over: its projection, readable,
 * and its whole source row, sealed under its owner's archive key, which only the directory holds.
 */
const NOW = '2026-12-17T10:00:00.000Z';
const actor = platformActorId.parse('01JCSYSTEM0000000000000000');
const report = (): DirectoryLakeSweepReport => ({ capture: null, shipped: 0, acked: 0, ref: null });

function directory() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE _substrat_admin_log (id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, tenant_id TEXT,
      scope_id TEXT, vertical TEXT, before TEXT, after TEXT, caused_by TEXT, on_behalf_of TEXT, at TEXT NOT NULL);
    ${DIRECTORY_LAKE_DDL}
    ${ADMIN_ARCHIVE_KEYS_DDL}
    ${ADMIN_LOG_INDEXES_SQL}
  `);
  const sql: RedactionSql = (q, params) => {
    const stmt = db.prepare(q);
    return stmt.columns().length > 0 ? stmt.all(...(params as (string | number | null)[])) : (stmt.run(...(params as (string | number | null)[])), []);
  };
  // A link carries an identity provider's subject id, which the projection drops (#3481).
  const link = (id: string, tenant: string | null) =>
    sql(`INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, after, at) VALUES (?, 'staff', 'linkIdentity', ?, ?, ?)`, [
      id, tenant, JSON.stringify({ provider: 'issuer', externalId: `sub-of-${id}`, principal: 'P1' }), NOW,
    ]);
  const box = webCryptoSecretBox('wrap-1', crypto.getRandomValues(new Uint8Array(32)));
  const keys = () => createSubjectKeys(box, adminArchiveKeyRecords(sql));
  const admin = {
    setDirectoryLakeCapture: async (_a, ds, options) => setDirectoryLakeCapture(sql, ds, NOW, options),
    directoryOutbox: async (_a, limit, options) => readDirectoryOutbox(sql, limit, options),
    ackDirectoryOutbox: async (_a, upTo, _ref, keep) => ackDirectoryOutbox(sql, upTo, keep),
    sealAdminArchive: async (_a, items) => keys().sealMany(items.map((i) => ({ subjectId: i.owner, plaintext: i.plaintext }))),
    shredAdminArchive: async (_a, owner) => adminArchiveKeyRecords(sql).tombstone(owner, NOW),
    pruneDirectoryLakeWindow: async (_a, ds, before, limit, options) => pruneDirectoryLakeWindow(sql, ds, before, limit, options),
    directoryLakeCensus: async (_a, ds, before, after, limit, options) => readDirectoryLakeCensus(sql, ds, before, after, limit, options),
    openAdminArchive: async (_a, items) =>
      keys().openMany(items.map((i) => ({ subjectId: i.owner, sealed: { keyId: i.keyId, ciphertext: i.ciphertext } }))),
  } as Partial<HostAdmin> as HostAdmin;
  /** What the sink shipped, as the lake holds it: every version of each key's `row`. */
  const lake = new Map<string, string[]>();
  const lookup = async (keys: readonly string[]) => new Map(keys.filter((k) => lake.has(k)).map((k) => [k, lake.get(k)!]));
  /** Open a shipped row's sealed whole copy with the directory's key, or null where none opens it. */
  const open = async (row: DirectoryLakeRow): Promise<string | null> => {
    const cell = JSON.parse(row.row)._archive as DirectoryLakeArchiveCell;
    if (!('ciphertext' in cell)) return null;
    const [plain] = await keys().openMany([{ subjectId: cell.owner, sealed: { keyId: cell.keyId, ciphertext: cell.ciphertext } }]);
    return plain ?? null;
  };
  return { sql, link, admin, open, lake, lookup };
}

async function pass(d: ReturnType<typeof directory>, archiveAdminLog = true) {
  const shipped: DirectoryLakeRow[] = [];
  const out = report();
  const ship = async (rows: DirectoryLakeRow[]) => {
    shipped.push(...rows);
    for (const r of rows) d.lake.set(r.rowKey, [...(d.lake.get(r.rowKey) ?? []), r.row]);
    return { ref: 'r' };
  };
  await sweepDirectoryLake(d.admin, actor, { sink: { ship }, capture: ['admin_log'], archiveAdminLog }, out);
  return { shipped, out };
}

describe('the admin log\'s whole archive in the lake (K-70)', () => {
  it('ships each admin row as its projection and its whole row sealed under its owner\'s key, which opens it back', async () => {
    const d = directory();
    await pass(d);
    d.link('A1', 'T1');
    d.link('A2', null);
    const { shipped, out } = await pass(d);

    expect(out.archive).toEqual({ archived: 2, shredded: 0 });
    expect(shipped.map((r) => JSON.parse(r.row)._archive.owner)).toEqual(['tenant:T1', 'platform']);
    for (const r of shipped) {
      expect(r).not.toHaveProperty('whole');
      // The readable part is the projection, and the sealed part does not carry the subject id in the clear.
      expect(JSON.parse(JSON.parse(r.row).after)).toEqual({ provider: 'issuer', principal: 'P1' });
      expect(r.row).not.toContain(`sub-of-${r.rowKey}`);
    }
    // The key opens the whole row, free text and all: the archive is the record, not a projection of it.
    const whole = JSON.parse((await d.open(shipped[0]!))!);
    expect(JSON.parse(whole.after)).toEqual({ provider: 'issuer', externalId: 'sub-of-A1', principal: 'P1' });
    expect(whole).toMatchObject({ id: 'A1', action: 'linkIdentity', tenant_id: 'T1' });

    // Off, an admin row is its projection alone, as before.
    d.link('A3', 'T1');
    expect(JSON.parse((await pass(d, false)).shipped[0]!.row)).not.toHaveProperty('_archive');
  });

  it('a shredded owner\'s rows already in the lake no longer open, and its later rows ship with no key minted again', async () => {
    const d = directory();
    await pass(d);
    d.link('A1', 'T1');
    d.link('A2', 'T2');
    const before = (await pass(d)).shipped;

    expect(await d.admin.shredAdminArchive!(actor, 'tenant:T1')).toEqual({ existed: true });
    expect(await d.open(before[0]!)).toBeNull();
    expect(await d.open(before[1]!)).not.toBeNull();

    d.link('A3', 'T1');
    const { shipped, out } = await pass(d);
    expect(out.archive).toEqual({ archived: 0, shredded: 1 });
    expect(JSON.parse(shipped[0]!.row)._archive).toEqual({ version: 1, owner: 'tenant:T1', shredded: true });
    expect(d.sql(`SELECT owner, wrapped_dek, shredded_at FROM _substrat_admin_archive_keys WHERE owner = 'tenant:T1'`, [])).toEqual([
      { owner: 'tenant:T1', wrapped_dek: null, shredded_at: NOW },
    ]);
  });

  it('a batch it cannot seal, or that came without its whole rows, ships nothing and stays queued', async () => {
    const breaks: ((d: ReturnType<typeof directory>) => Partial<HostAdmin>)[] = [
      () => ({ sealAdminArchive: async () => Promise.reject(new Error('no wrapping key')) }),
      // A directory still on the code before the archive: it ignores the option.
      (d) => ({ directoryOutbox: async (_a, limit) => readDirectoryOutbox(d.sql, limit) }),
    ];
    for (const broken of breaks) {
      const d = directory();
      await pass(d);
      d.link('A1', 'T1');
      const admin = { ...d.admin, ...broken(d) } as HostAdmin;
      const shipped: DirectoryLakeRow[] = [];
      await expect(sweepDirectoryLake(admin, actor, {
        sink: { ship: async (rows) => (shipped.push(...rows), { ref: 'r' }) }, capture: ['admin_log'], archiveAdminLog: true,
      }, report())).rejects.toThrow(/no wrapping key|without its whole copy/);
      expect(shipped).toEqual([]);
      expect(readDirectoryOutbox(d.sql, 10).map((r) => r.rowKey)).toEqual(['A1']);
    }
  });

  it('records where the archive began, walks the rows before it whole, and holds the admin log\'s prune until that walk ends', () => {
    const d = directory();
    const LATER = '2026-12-18T00:00:00.000Z';
    const CUT = '2026-12-19T00:00:00.000Z';
    d.link('A1', 'T1');
    d.link('A2', null);
    // Captured and backfilled as projections: the prune's other guards hold, so only the archive refuses.
    setDirectoryLakeCapture(d.sql, ['admin_log'], NOW);
    advanceDirectoryLakeBackfill(d.sql, 'admin_log', { after: 0, next: 2, done: true }, NOW);
    expect(directoryLakePruneVerdict(d.sql, 'admin_log', CUT)).toMatchObject({ archivedAt: null, refused: 'not-archived' });
    expect(pruneDirectoryLakeWindow(d.sql, 'admin_log', CUT, 10)).toEqual({ pruned: 0, refused: 'not-archived' });
    expect(() => readDirectoryLakeBackfill(d.sql, 'admin_log', 0, 10, { archive: true })).toThrow(/archive is off/);

    d.link('A3', 'T1');
    const on = setDirectoryLakeCapture(d.sql, ['admin_log'], LATER, { archive: true });
    expect(on.archive).toBe('enabled');
    expect(on.current[0]!.archive).toEqual({ since: LATER, backfillUntil: 3, backfillAfter: 0, backfilledAt: null });
    // A reconcile that does not say keeps the record; only the archive's own switch or the capture's moves it.
    expect(setDirectoryLakeCapture(d.sql, ['admin_log'], CUT).archive).toBeUndefined();

    d.link('A4', 'T1');
    const page = readDirectoryLakeBackfill(d.sql, 'admin_log', 0, 10, { archive: true });
    // Up to where the archive began (A4 drains sealed), each row whole for the seal.
    expect(page.rows.map((r) => r.rowKey)).toEqual(['A1', 'A2', 'A3']);
    expect(JSON.parse(page.rows[0]!.whole!).after).toContain('sub-of-A1');
    expect(page).toMatchObject({ next: 3, done: true, archive: { since: LATER, until: 3 } });
    const walk = page.archive!;
    expect(() => advanceDirectoryLakeArchiveBackfill(d.sql, { after: 1, next: 3, done: true, archive: walk }, LATER)).toThrow(/resumes after rowid 0, not 1/);
    expect(advanceDirectoryLakeArchiveBackfill(d.sql, { after: 0, next: 3, done: true, archive: walk }, LATER).state.backfilledAt).toBe(LATER);
    // Its own mark: the capture's is where it was.
    expect(setDirectoryLakeCapture(d.sql, ['admin_log'], CUT).current[0]).toMatchObject({ backfillAfter: 2, archive: { backfillAfter: 3 } });

    expect(directoryLakePruneVerdict(d.sql, 'admin_log', CUT).refused).toBe('queued-before-window');
    ackDirectoryOutbox(d.sql, 100);
    expect(directoryLakePruneVerdict(d.sql, 'admin_log', CUT)).toMatchObject({ archivedAt: LATER, refused: null });

    // Off, or the admin log's capture off, and the record is gone with its walk: on again starts over.
    expect(setDirectoryLakeCapture(d.sql, [], CUT, { archive: true }).archive).toBe('disabled');
    expect(directoryLakePruneVerdict(d.sql, 'admin_log', CUT).refused).toBe('not-capturing');
    expect(setDirectoryLakeCapture(d.sql, ['admin_log'], CUT, { archive: true }).current[0]!.archive)
      .toEqual({ since: CUT, backfillUntil: 4, backfillAfter: 0, backfilledAt: null });
    // A page read against the record before, shipped while the archive went off and on: it starts at
    // rowid 0 like the new walk, ends at 3, and says done. It must not finish a walk that runs to 4.
    expect(() => advanceDirectoryLakeArchiveBackfill(d.sql, { after: 0, next: 3, done: true, archive: walk }, CUT)).toThrow(/read the page again/);
    expect(directoryLakePruneVerdict(d.sql, 'admin_log', CUT).archivedAt).toBeNull();
    const fresh = readDirectoryLakeBackfill(d.sql, 'admin_log', 0, 10, { archive: true });
    expect(fresh).toMatchObject({ next: 4, done: true, archive: { since: CUT, until: 4 } });
    expect(setDirectoryLakeCapture(d.sql, ['admin_log'], CUT, { archive: false }).archive).toBe('disabled');
    expect(() => advanceDirectoryLakeArchiveBackfill(d.sql, { after: 0, next: 4, done: true, archive: fresh.archive! }, CUT)).toThrow(/archive is off/);
  });

  it('prunes the admin log only to its own window, only once its archive is whole, and only rows proven in the lake', async () => {
    const d = directory();
    await pass(d);
    d.link('A1', 'T1');
    await pass(d);
    advanceDirectoryLakeBackfill(d.sql, 'admin_log', { after: 0, next: 0, done: true }, NOW);
    const nowMs = Date.parse(NOW) + 50 * 86_400_000;
    const prune = async (windows?: { admin_log: number }, lake = true) => {
      const out = report();
      await sweepDirectoryLake(d.admin, actor, {
        sink: { ship: async () => ({ ref: 'r' }) }, capture: ['admin_log'], archiveAdminLog: true, prune: ['admin_log'], nowMs,
        ...(windows ? { windows } : {}), ...(lake ? { adminArchiveLake: d.lookup } : {}),
      }, out);
      return out.pruned;
    };
    // 50 days on, the default window would take A1; the admin log has none until one is chosen.
    expect(await prune()).toEqual({ admin_log: 'no-window' });
    expect(await prune({ admin_log: 40 })).toEqual({ admin_log: 'not-archived' });
    advanceDirectoryLakeArchiveBackfill(d.sql, { after: 0, next: 0, done: true, archive: readDirectoryLakeBackfill(d.sql, 'admin_log', 0, 10, { archive: true }).archive! }, NOW);
    expect(await prune({ admin_log: 60 })).toEqual({ admin_log: 0 });
    // With nothing to read the lake through, nothing is verified, so nothing goes.
    expect(await prune({ admin_log: 40 }, false)).toEqual({ admin_log: 'not-verified' });
    expect(pruneDirectoryLakeWindow(d.sql, 'admin_log', new Date(nowMs).toISOString(), 10)).toEqual({ pruned: 0, refused: 'not-verified' });
    expect(await prune({ admin_log: 40 })).toEqual({ admin_log: 1 });
    expect(d.sql(`SELECT id FROM _substrat_admin_log`, [])).toEqual([]);
  });

  it('keeps every admin row whose sealed copy the lake lacks, cannot open or does not match, and prunes the rest', async () => {
    const d = directory();
    await pass(d);
    for (const [id, tenant] of [['B1', 'T1'], ['B2', 'T1'], ['B3', 'T1'], ['B4', 'T2'], ['B5', 'T1']] as const) d.link(id, tenant);
    await pass(d);
    advanceDirectoryLakeBackfill(d.sql, 'admin_log', { after: 0, next: 5, done: true }, NOW);
    advanceDirectoryLakeArchiveBackfill(d.sql, { after: 0, next: 0, done: true, archive: readDirectoryLakeBackfill(d.sql, 'admin_log', 0, 10, { archive: true }).archive! }, NOW);
    const cellOf = (key: string) => JSON.parse(d.lake.get(key)![0]!)._archive;
    // B1: the lake committed its projection and not its sealed version.
    d.lake.set('B1', d.lake.get('B1')!.map((t) => { const r = JSON.parse(t); delete r._archive; return JSON.stringify(r); }));
    // B2: no version at all.
    d.lake.delete('B2');
    // B3: a sealed cell that opens, but to another row (B5's, under the same owner).
    d.lake.set('B3', [JSON.stringify({ ...JSON.parse(d.lake.get('B3')![0]!), _archive: cellOf('B5') })]);
    // B4: its owner's key is shredded since it shipped.
    await d.admin.shredAdminArchive!(actor, 'tenant:T2');

    const out = report();
    await sweepDirectoryLake(d.admin, actor, {
      sink: { ship: async () => ({ ref: 'r' }) }, capture: ['admin_log'], archiveAdminLog: true, prune: ['admin_log'],
      nowMs: Date.parse(NOW) + 50 * 86_400_000, windows: { admin_log: 40 }, adminArchiveLake: d.lookup,
    }, out);

    expect(out.pruned).toEqual({ admin_log: 1 });
    expect(out.archiveVerify).toEqual({ verified: 1, unverified: { 'no-archive': 1, missing: 1, differs: 1, unopenable: 1 } });
    expect(d.sql(`SELECT id FROM _substrat_admin_log ORDER BY id`, [])).toEqual([{ id: 'B1' }, { id: 'B2' }, { id: 'B3' }, { id: 'B4' }]);
    // A rowid named as verified that is not older than the cut is kept all the same.
    expect(pruneDirectoryLakeWindow(d.sql, 'admin_log', '2026-01-01T00:00:00.000Z', 10, { verified: [1, 2, 3, 4] })).toEqual({ pruned: 0, refused: null });
  });

  it('keeps the rows of an auth server rewind that is not ended past the window, and prunes an ended or refused one as any other', async () => {
    const d = directory();
    await pass(d);
    const row = (id: string, action: string, after: object) =>
      d.sql(`INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at) VALUES (?, 'staff', ?, 'T1', 'S1', ?, ?)`, [id, action, JSON.stringify(after), NOW]);
    d.link('L1', 'T1');
    // R1 went back and is open, R2 went back and was ended, R3 was refused, R4 was asked and never settled.
    row('R1a', 'rewindIssuer', { change: 'rewind', operationId: 'R1', phase: 'intent' });
    row('R1b', 'rewindIssuer', { change: 'rewind', operationId: 'R1', phase: 'applied' });
    row('R2a', 'rewindIssuer', { change: 'rewind', operationId: 'R2', phase: 'intent' });
    row('R2b', 'rewindIssuer', { change: 'rewind', operationId: 'R2', phase: 'applied' });
    row('E2a', 'endIssuerRewind', { change: 'end', operationId: 'E2', phase: 'intent' });
    row('E2b', 'endIssuerRewind', { change: 'end', operationId: 'E2', phase: 'applied', rewindIds: ['R2'] });
    row('R3a', 'rewindIssuer', { change: 'rewind', operationId: 'R3', phase: 'intent' });
    row('R3b', 'rewindIssuer', { change: 'rewind', operationId: 'R3', phase: 'refused' });
    row('R4a', 'rewindIssuer', { change: 'rewind', operationId: 'R4', phase: 'intent' });
    await pass(d);
    advanceDirectoryLakeBackfill(d.sql, 'admin_log', { after: 0, next: 10, done: true }, NOW);
    advanceDirectoryLakeArchiveBackfill(d.sql, { after: 0, next: 0, done: true, archive: readDirectoryLakeBackfill(d.sql, 'admin_log', 0, 20, { archive: true }).archive! }, NOW);
    const prune = () => {
      const ids = (d.sql(`SELECT rowid AS r FROM _substrat_admin_log`, []) as { r: number }[]).map((x) => x.r);
      return pruneDirectoryLakeWindow(d.sql, 'admin_log', '2027-03-01T00:00:00.000Z', 100, { verified: ids }).pruned;
    };
    const left = () => (d.sql(`SELECT id FROM _substrat_admin_log ORDER BY id`, []) as { id: string }[]).map((x) => x.id);

    // The first pass takes what has no rewind in it, the ended rewind's intent, and the refused one's.
    expect(prune()).toBe(4);
    expect(left()).toEqual(['E2b', 'R1a', 'R1b', 'R2b', 'R3b', 'R4a']);
    // The second takes what only the first held: an outcome without its intent, and an end without its intents.
    expect(prune()).toBe(3);
    expect(left()).toEqual(['R1a', 'R1b', 'R4a']);
    // The open and the unsettled one stay however many passes go by.
    expect(prune()).toBe(0);
    // Ended later, the open one goes as any other.
    row('E1b', 'endIssuerRewind', { change: 'end', operationId: 'E1', phase: 'applied', rewindIds: ['R1'] });
    await pass(d);
    expect(prune()).toBe(1);
    expect(prune()).toBe(2);
    expect(left()).toEqual(['R4a']);
  });

  it('does not offer a kept open rewind at the head of every pass: the walk goes past it and wraps once', async () => {
    const d = directory();
    await pass(d);
    const row = (id: string, after: object) =>
      d.sql(`INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at) VALUES (?, 'staff', 'rewindIssuer', 'T1', 'S1', ?, ?)`, [id, JSON.stringify(after), NOW]);
    row('D1', { change: 'rewind', operationId: 'RO', phase: 'intent' });
    row('D2', { change: 'rewind', operationId: 'RO', phase: 'applied' });
    for (const id of ['D3', 'D4', 'D5', 'D6']) d.link(id, 'T1');
    await pass(d);
    advanceDirectoryLakeBackfill(d.sql, 'admin_log', { after: 0, next: 6, done: true }, NOW);
    advanceDirectoryLakeArchiveBackfill(d.sql, { after: 0, next: 0, done: true, archive: readDirectoryLakeBackfill(d.sql, 'admin_log', 0, 10, { archive: true }).archive! }, NOW);
    const prunePass = async () => {
      const out = report();
      await sweepDirectoryLake(d.admin, actor, {
        sink: { ship: async () => ({ ref: 'r' }) }, capture: ['admin_log'], archiveAdminLog: true, prune: ['admin_log'],
        nowMs: Date.parse(NOW) + 50 * 86_400_000, windows: { admin_log: 40 }, adminArchiveLake: d.lookup, batch: 2, batchesPerPass: 1,
      }, out);
      return out.pruned!['admin_log'];
    };
    // Pass one reads the kept pair and prunes nothing; the next passes read the rows after it, not the pair again.
    expect([await prunePass(), await prunePass(), await prunePass()]).toEqual([0, 2, 2]);
    expect(d.sql(`SELECT id FROM _substrat_admin_log ORDER BY id`, [])).toEqual([{ id: 'D1' }, { id: 'D2' }]);
  });

  it('resumes its walk where the last pass stopped, so unprovable rows ahead of a provable one cannot take every pass', async () => {
    const d = directory();
    await pass(d);
    // Ten rows that never prove out (the lake lost them), then one that does.
    for (let n = 1; n <= 10; n++) d.link(`C${String(n).padStart(2, '0')}`, 'T1');
    d.link('C11', 'T1');
    await pass(d);
    for (let n = 1; n <= 10; n++) d.lake.delete(`C${String(n).padStart(2, '0')}`);
    advanceDirectoryLakeBackfill(d.sql, 'admin_log', { after: 0, next: 0, done: true }, NOW);
    advanceDirectoryLakeArchiveBackfill(d.sql, { after: 0, next: 0, done: true, archive: readDirectoryLakeBackfill(d.sql, 'admin_log', 0, 10, { archive: true }).archive! }, NOW);

    // A pass reads two pages of two rows: four rows, fewer than the ten ahead of C11.
    const prunePass = async () => {
      const out = report();
      await sweepDirectoryLake(d.admin, actor, {
        sink: { ship: async () => ({ ref: 'r' }) }, capture: ['admin_log'], archiveAdminLog: true, prune: ['admin_log'],
        nowMs: Date.parse(NOW) + 50 * 86_400_000, windows: { admin_log: 40 }, adminArchiveLake: d.lookup, batch: 2, batchesPerPass: 2,
      }, out);
      return out.pruned!['admin_log'];
    };
    const results = [await prunePass(), await prunePass(), await prunePass()];
    expect(results).toEqual([0, 0, 1]);
    expect(d.sql(`SELECT COUNT(*) AS n FROM _substrat_admin_log WHERE id = 'C11'`, [])).toEqual([{ n: 0 }]);
    // The walk reached the end and wrapped: the next pass starts at the first row again.
    expect(d.sql(`SELECT after FROM _substrat_directory_prune_cursor`, [])).toEqual([{ after: 0 }]);
    expect(readDirectoryLakeCensus(d.sql, 'admin_log', new Date(Date.parse(NOW) + 50 * 86_400_000).toISOString(), 0, 2, { resume: true }))
      .toMatchObject({ from: 0, rows: [{ rowKey: 'C01' }, { rowKey: 'C02' }] });
  });
});
