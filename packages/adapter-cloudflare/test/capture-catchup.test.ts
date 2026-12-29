import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CAPTURE_REFUSALS, errorCodeOf, scopeId, type ScopeDumpPage, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { SCOPE_COPY_LEASE_MS, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * #2450 step 3 on workerd: a copy that needs no quiet moment. Its first page opens a capture that
 * logs every row the source takes afterwards; the pages are staged, then batches of those changes,
 * until the batch read in the same turn as the log ran empty. The copy lands as the source was at
 * that batch, however much it was written to while it was read. Pages are forced small
 * (`maxBytes`), so the writes land between pages that have already read the rows they touch.
 */
const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));

const notes = (n: number): ScopeDumpTable => ({
  name: 'cc_notes',
  ddl: 'CREATE TABLE cc_notes (id TEXT, body TEXT)',
  columns: ['id', 'body'],
  objects: [],
  rows: Array.from({ length: n }, (_, i) => [`n${i}`, `body ${i} `.repeat(10)]),
});
// Read by offset: no rowid names its rows, so a write marks the whole table.
const tags = (n: number): ScopeDumpTable => ({
  name: 'cc_tags',
  ddl: 'CREATE TABLE cc_tags (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID',
  columns: ['k', 'v'],
  objects: [],
  rows: Array.from({ length: n }, (_, i) => [`k${i}`, `v${i}`]),
});
const audit: ScopeDumpTable = { name: 'cc_audit', ddl: 'CREATE TABLE cc_audit (note TEXT)', columns: ['note'], objects: [], rows: [] };

type TestStub = {
  testSql(query: string, ...bindings: unknown[]): Promise<Record<string, unknown>[]>;
  testAgeCaptures(ms: number): Promise<void>;
  testElapseCaptureClock(ms: number): Promise<void>;
  testCursorWrite(table: string, column: string): Promise<void>;
};

describe('a copy catches up on the writes its source took while it was read (#2450)', () => {
  let suiteHost: CloudflareScopeHost;
  let host: CloudflareScopeHost;
  beforeAll(async () => {
    await warmControlPlane(env.PC_CONTROL_PLANE);
    host = suiteHost = new CloudflareScopeHost({ scope: env.PC_V1_SCOPE, controlPlane: env.PC_CONTROL_PLANE, secretBox });
  });

  const stub = (sid: ScopeId) => env.PC_V1_SCOPE.get(env.PC_V1_SCOPE.idFromName(sid)) as unknown as TestStub;
  const sql = (sid: ScopeId, query: string, ...bindings: unknown[]) => stub(sid).testSql(query, ...bindings);
  const seed = async (): Promise<ScopeId> => {
    const sid = scopeId.parse(ulid());
    await host.restoreScopeLocal(sid, [notes(12), tags(6), audit], { sourceScopeId: sid });
    return sid;
  };
  /** The capture's tables and triggers left in `sid`. */
  const captureLeft = async (sid: ScopeId) =>
    (await sql(sid, `SELECT type || ':' || name AS n FROM sqlite_master WHERE name GLOB '_substrat_capture*' ORDER BY n`)).map((r) => r.n);
  /** The vertical's tables as the whole dump reads them, rows sorted (a load renumbers rowids). */
  const vertical = async (sid: ScopeId) =>
    (await host.exportScopeLocal(sid))
      .filter((t) => t.name.startsWith('cc_'))
      .map((t) => ({ name: t.name, rows: t.rows.map((r) => JSON.stringify(r)).sort() }))
      .sort((a, b) => a.name.localeCompare(b.name));

  /**
   * Copy `source` into a fresh scope: every page (a write `betweenPages` after the first), then
   * change batches of at most `maxBytes` (`onPaged` before the first, `betweenBatches` after each
   * but the final one), then the load. Answers the destination and the final batch's revision.
   */
  const copy = async (
    source: ScopeId,
    opts: {
      betweenPages?: () => Promise<unknown>;
      onPaged?: () => Promise<unknown>;
      betweenBatches?: (batch: number) => Promise<unknown>;
      maxBytes?: number;
      /** The host the scopes are reached through, when not the suite's. */
      on?: CloudflareScopeHost;
      /** A capture already opened for this copy: its first page is asked again, which renews it. */
      copyId?: string;
    } = {},
  ) => {
    const host = opts.on ?? suiteHost;
    const copyId = opts.copyId ?? ulid();
    const dest = scopeId.parse(ulid());
    const stageId = ulid();
    let seq = 0;
    let cursor: string | null = null;
    do {
      const page = await host.exportScopePageLocal(source, cursor, { capture: copyId, maxBytes: 600 });
      // The echo a copy reads to know the capture is held, and not a host that ignored it.
      expect(page.captured).toBe(true);
      expect(await host.stageScopePageLocal(dest, stageId, seq++, page.tables)).toEqual({ staged: true });
      if (seq === 1) await opts.betweenPages?.();
      cursor = page.next;
    } while (cursor !== null);
    expect(seq).toBeGreaterThan(2);
    await opts.onPaged?.();
    for (let batch = 0; ; batch++) {
      const changes = await host.exportScopeChangesLocal(source, copyId, batch, { maxBytes: opts.maxBytes ?? 1 << 20 });
      expect(await host.stageScopeChangesLocal(dest, stageId, seq++, changes.tables)).toEqual({ staged: true });
      if (changes.final) {
        await host.restoreStagedScopeLocal(dest, stageId, { sourceScopeId: source });
        return { dest, revision: changes.revision };
      }
      await opts.betweenBatches?.(batch);
    }
  };

  it('writes between the pages land in the copy', async () => {
    const source = await seed();
    const { dest } = await copy(source, {
      betweenPages: async () => {
        await sql(source, 'UPDATE cc_notes SET body = ? WHERE rowid = 12', 'last, read later');
        await sql(source, `INSERT INTO cc_notes (id, body) VALUES ('n-mid', 'mid')`);
      },
    });
    expect(await vertical(dest)).toEqual(await vertical(source));
  });

  // Each lands once every page is read, so only the catch-up can carry it.
  it.each([
    ['an insert below the pages already read', (s: ScopeId) => sql(s, `INSERT INTO cc_notes (rowid, id, body) VALUES (0, 'n-new', 'new')`)],
    ['an update that moves a row to another rowid', (s: ScopeId) => sql(s, 'UPDATE cc_notes SET rowid = 1000 WHERE rowid = 1')],
    ['a delete', (s: ScopeId) => sql(s, 'DELETE FROM cc_notes WHERE rowid = 1')],
    ['a delete and a reinsert under the same rowid', async (s: ScopeId) => {
      await sql(s, 'DELETE FROM cc_notes WHERE rowid = 1');
      await sql(s, `INSERT INTO cc_notes (rowid, id, body) VALUES (1, 'n-reborn', 'reborn')`);
    }],
    ['a write to a table read by offset', (s: ScopeId) => sql(s, `UPDATE cc_tags SET v = 'changed' WHERE k = 'k0'`)],
  ])('%s lands in the copy', async (_, write) => {
    const source = await seed();
    const { dest } = await copy(source, { onPaged: () => write(source) });
    expect(await vertical(dest)).toEqual(await vertical(source));
    expect(await captureLeft(source)).toEqual([]);
  });

  it('a write between two batches is in the final one; one after it is not, and moves the revision past it', async () => {
    const source = await seed();
    const { dest, revision } = await copy(source, {
      // One row a batch, so the log is not empty after the first.
      maxBytes: 1,
      onPaged: async () => {
        await sql(source, 'DELETE FROM cc_notes WHERE rowid = 2');
        await sql(source, 'DELETE FROM cc_notes WHERE rowid = 3');
      },
      betweenBatches: (batch) => (batch === 0 ? sql(source, `INSERT INTO cc_notes (id, body) VALUES ('n-late', 'late')`) : Promise.resolve()),
    });
    expect(await vertical(dest)).toEqual(await vertical(source));
    expect((await host.loadMarkerLocal(source)).revision).toBe(revision);
    await sql(source, `INSERT INTO cc_notes (id, body) VALUES ('n-after', 'after')`);
    expect((await host.loadMarkerLocal(source)).revision).not.toBe(revision);
    expect(JSON.stringify(await vertical(dest))).not.toContain('n-after');
  });

  it('a batch whose answer was lost is served again; one already staged changes nothing', async () => {
    const source = await seed();
    const copyId = ulid();
    const dest = scopeId.parse(ulid());
    const stageId = ulid();
    const page = await host.exportScopePageLocal(source, null, { capture: copyId });
    expect(page.next).toBeNull();
    await host.stageScopePageLocal(dest, stageId, 0, page.tables);
    await sql(source, 'DELETE FROM cc_notes WHERE rowid = 3');
    const lost = await host.exportScopeChangesLocal(source, copyId, 0, { maxBytes: 1 });
    expect(lost.final).toBe(false);
    await sql(source, `UPDATE cc_notes SET body = 'again' WHERE rowid = 4`);
    const again = await host.exportScopeChangesLocal(source, copyId, 0);
    expect(again.final).toBe(true);
    expect(await host.stageScopeChangesLocal(dest, stageId, 1, again.tables)).toEqual({ staged: true });
    expect(await host.stageScopeChangesLocal(dest, stageId, 1, again.tables)).toEqual({ staged: false });
    await host.restoreStagedScopeLocal(dest, stageId, { sourceScopeId: source });
    expect(await vertical(dest)).toEqual(await vertical(source));
  });

  it('a capture moves no write revision, leaves no trace in a dump, and keeps a table\'s own trigger firing', async () => {
    const source = await seed();
    await sql(source, `CREATE TRIGGER cc_audit_notes AFTER INSERT ON cc_notes BEGIN INSERT INTO cc_audit (note) VALUES (NEW.id); END`);
    const before = await host.loadMarkerLocal(source);
    const copyId = ulid();
    await host.exportScopePageLocal(source, null, { capture: copyId });
    expect(await host.loadMarkerLocal(source)).toEqual(before);
    expect((await host.exportScopeLocal(source)).map((t) => t.name).filter((n) => n.startsWith('_substrat_capture'))).toEqual([]);
    await sql(source, `INSERT INTO cc_notes (id, body) VALUES ('n-audited', 'x')`);
    const marker = await host.loadMarkerLocal(source);
    const changes = await host.exportScopeChangesLocal(source, copyId, 0);
    expect(changes.final).toBe(true);
    // The drain moved nothing either, and it carries the table's trigger's own write.
    expect(await host.loadMarkerLocal(source)).toEqual(marker);
    expect(changes.tables.find((t) => t.name === 'cc_audit')?.rows).toEqual([['n-audited']]);
    expect(await captureLeft(source)).toEqual([]);
    expect(await sql(source, `SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'cc_audit_notes'`)).toHaveLength(1);
  });

  it('overlapping captures share the triggers until the last ends, and a stopped copy\'s end takes them', async () => {
    const source = await seed();
    const [a, b] = [ulid(), ulid()];
    await host.exportScopePageLocal(source, null, { capture: a });
    await host.exportScopePageLocal(source, null, { capture: b });
    await sql(source, 'DELETE FROM cc_notes WHERE rowid = 5');
    const first = await host.exportScopeChangesLocal(source, a, 0);
    expect(first.final).toBe(true);
    expect(first.tables.find((t) => t.name === 'cc_notes')?.deleted).toEqual([5]);
    // b is still open, so the triggers stay.
    expect(await captureLeft(source)).toContain('trigger:_substrat_capture_d_cc_notes');
    expect(await host.endScopeCaptureLocal(source, b)).toEqual({ ended: true });
    expect(await captureLeft(source)).toEqual([]);
    const gone = await host.exportScopeChangesLocal(source, b, 1).catch((e: unknown) => e);
    expect(errorCodeOf(gone)).toBe('precondition_failed');
  });

  it('a capture idle for a lease ends before the next write, which logs nothing', async () => {
    const source = await seed();
    const copyId = ulid();
    await host.exportScopePageLocal(source, null, { capture: copyId });
    await stub(source).testAgeCaptures(SCOPE_COPY_LEASE_MS - 60_000);
    await sql(source, `INSERT INTO cc_notes (id, body) VALUES ('n-kept', 'x')`);
    expect(await sql(source, 'SELECT copy_id FROM _substrat_capture')).toEqual([{ copy_id: copyId }]);
    await stub(source).testAgeCaptures(120_000);
    await sql(source, `INSERT INTO cc_notes (id, body) VALUES ('n-unlogged', 'x')`);
    const gone = await host.exportScopeChangesLocal(source, copyId, 0).catch((e: unknown) => e);
    expect(errorCodeOf(gone)).toBe('precondition_failed');
    // The triggers and tables go in a turn of their own.
    await vi.waitFor(async () => expect(await captureLeft(source)).toEqual([]));
  });

  it('an expiry under a module\'s open read cursor neither fails the write nor drops anything under it', async () => {
    const source = await seed();
    await host.exportScopePageLocal(source, null, { capture: ulid() });
    await stub(source).testAgeCaptures(SCOPE_COPY_LEASE_MS + 60_000);
    await stub(source).testCursorWrite('cc_notes', 'body');
    expect(await sql(source, `SELECT COUNT(*) AS n FROM cc_notes WHERE body = 'x'`)).toEqual([{ n: 12 }]);
    await vi.waitFor(async () => expect(await captureLeft(source)).toEqual([]));
  });

  it('a load under an open capture takes it, and writes past its lease still land', async () => {
    const source = await seed();
    await host.exportScopePageLocal(source, null, { capture: ulid() });
    await host.restoreScopeLocal(source, [notes(3), tags(1), audit], { sourceScopeId: source });
    // As the object held the clock before the load, a lease later.
    await stub(source).testElapseCaptureClock(SCOPE_COPY_LEASE_MS + 60_000);
    await sql(source, `INSERT INTO cc_notes (id, body) VALUES ('w1', 'x')`);
    await sql(source, `INSERT INTO cc_notes (id, body) VALUES ('w2', 'x')`);
    expect(await sql(source, `SELECT COUNT(*) AS n FROM cc_notes`)).toEqual([{ n: 5 }]);
    expect(await captureLeft(source)).toEqual([]);
  });

  it('a table dropped and made again with the same schema ends the capture and refuses it', async () => {
    const source = await seed();
    const copyId = ulid();
    await host.exportScopePageLocal(source, null, { capture: copyId });
    await sql(source, 'DROP TABLE cc_notes');
    await sql(source, notes(0).ddl);
    await sql(source, `INSERT INTO cc_notes (id, body) VALUES ('z1', 'other')`);
    const refused = await host.exportScopeChangesLocal(source, copyId, 0).catch((e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('precondition_failed');
    expect(await captureLeft(source)).toEqual([]);
  });

  it.each([
    ['a table', 'CREATE TABLE cc_late (x TEXT)'],
    // #2820: a dumped table's trigger travels in its pages, so one added after them moves the schema too.
    ['a trigger', `CREATE TRIGGER cc_notes_kept BEFORE DELETE ON cc_notes BEGIN SELECT RAISE(ABORT, 'kept'); END`],
    // The scope's views travel in the pages too, under one table: one made after them would be lost without a word.
    ['a view', 'CREATE VIEW cc_notes_all AS SELECT id FROM cc_notes'],
  ])('%s added while the copy reads ends the capture and refuses it', async (_, ddl) => {
    const source = await seed();
    const copyId = ulid();
    await host.exportScopePageLocal(source, null, { capture: copyId });
    await sql(source, ddl);
    const refused = await host.exportScopeChangesLocal(source, copyId, 0).catch((e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('precondition_failed');
    expect(String((refused as Error).message)).toContain('schema changed');
    expect(await captureLeft(source)).toEqual([]);
  });

  it('a table rebuilt under one capture still refuses it after a second capture opens and makes its triggers again', async () => {
    const source = await seed();
    const a = ulid();
    await host.exportScopePageLocal(source, null, { capture: a });
    await sql(source, 'DROP TABLE cc_notes');
    await sql(source, notes(0).ddl);
    await sql(source, `INSERT INTO cc_notes (id, body) VALUES ('z1', 'unlogged')`);
    await host.exportScopePageLocal(source, null, { capture: ulid() });
    const refused = await host.exportScopeChangesLocal(source, a, 0).catch((e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('precondition_failed');
  });

  it('a unique index added under one capture is followed by the next: its REPLACE lands', async () => {
    const source = await seed();
    // A unique key already there, so the first capture opens with BEFORE triggers the index makes stale.
    await sql(source, 'CREATE UNIQUE INDEX cc_notes_body ON cc_notes (body)');
    const a = ulid();
    await host.exportScopePageLocal(source, null, { capture: a });
    await sql(source, 'CREATE UNIQUE INDEX cc_notes_id ON cc_notes (id)');
    const copyId = ulid();
    const dest = scopeId.parse(ulid());
    const stageId = ulid();
    const page = await host.exportScopePageLocal(source, null, { capture: copyId });
    await host.stageScopePageLocal(dest, stageId, 0, page.tables);
    await sql(source, `INSERT OR REPLACE INTO cc_notes (id, body) VALUES ('n3', 'replaced')`);
    const changes = await host.exportScopeChangesLocal(source, copyId, 0);
    expect(changes.final).toBe(true);
    await host.stageScopeChangesLocal(dest, stageId, 1, changes.tables);
    await host.restoreStagedScopeLocal(dest, stageId, { sourceScopeId: source });
    expect(await vertical(dest)).toEqual(await vertical(source));
    // The first capture read the schema before the index: it was ended when the triggers were made again.
    expect(errorCodeOf(await host.exportScopeChangesLocal(source, a, 0).catch((e: unknown) => e))).toBe('precondition_failed');
  });

  // A row a REPLACE resolution deletes fires no delete trigger, so each unique key's BEFORE
  // trigger logs it. Every key shape, against every way a write can meet an existing row on it.
  const KEYS: [string, { ddl: string; index?: string; key: (n: number) => string; rowKey: (n: number) => string | null }][] = [
    ['a text primary key', { ddl: 'CREATE TABLE rk (id TEXT, code TEXT PRIMARY KEY, v TEXT)', key: (n) => `'c${n}'`, rowKey: (n) => `c${n}` }],
    ['a UNIQUE constraint', { ddl: 'CREATE TABLE rk (id TEXT, code TEXT UNIQUE, v TEXT)', key: (n) => `'c${n}'`, rowKey: (n) => `c${n}` }],
    ['a unique index', { ddl: 'CREATE TABLE rk (id TEXT, code TEXT, v TEXT)', index: 'CREATE UNIQUE INDEX rk_code ON rk (code)', key: (n) => `'c${n}'`, rowKey: (n) => `c${n}` }],
    ['a composite key', { ddl: 'CREATE TABLE rk (id TEXT, code TEXT, v TEXT, UNIQUE (id, code))', key: (n) => `'c${n}'`, rowKey: (n) => `c${n}` }],
    // The column compares BINARY and the index NOCASE: only the index's collation finds the conflict.
    ['a NOCASE index, case-only', { ddl: 'CREATE TABLE rk (id TEXT, code TEXT, v TEXT)', index: 'CREATE UNIQUE INDEX rk_code ON rk (code COLLATE NOCASE)', key: (n) => `'C${n}'`, rowKey: (n) => `c${n}` }],
    ['an index on an expression', { ddl: 'CREATE TABLE rk (id TEXT, code TEXT, v TEXT)', index: 'CREATE UNIQUE INDEX rk_code ON rk (lower(code))', key: (n) => `'C${n}'`, rowKey: (n) => `c${n}` }],
    // A column beside an expression, a comma, a bracket and a quote inside it, a sort order, a line comment, and a WHERE.
    ['a partial index on an awkward expression', {
      ddl: 'CREATE TABLE rk (id TEXT, code TEXT, v TEXT)',
      index: `CREATE UNIQUE INDEX "rk (code" ON rk (id DESC, COALESCE("code", 'it''s, (none)') -- the code)\n COLLATE NOCASE DESC) WHERE v <> 'v9' -- live`,
      key: (n) => `'C${n}'`, rowKey: (n) => `c${n}`,
    }],
    ['a NULL key', { ddl: 'CREATE TABLE rk (id TEXT, code TEXT UNIQUE, v TEXT)', key: () => 'NULL', rowKey: () => null }],
  ];
  const WRITES: [string, (k: (n: number) => string) => string][] = [
    ['INSERT OR REPLACE', (k) => `INSERT OR REPLACE INTO rk (id, code, v) VALUES ('a', ${k(1)}, 'replaced')`],
    ['REPLACE INTO', (k) => `REPLACE INTO rk (id, code, v) VALUES ('a', ${k(2)}, 'replaced')`],
    ['UPDATE OR REPLACE onto another key', (k) => `UPDATE OR REPLACE rk SET code = ${k(3)} WHERE v = 'v0'`],
    ['an upsert', (k) => `INSERT INTO rk (id, code, v) VALUES ('a', ${k(1)}, 'up') ON CONFLICT DO UPDATE SET v = excluded.v`],
    ['INSERT OR IGNORE', (k) => `INSERT OR IGNORE INTO rk (id, code, v) VALUES ('a', ${k(1)}, 'ignored')`],
  ];
  it.each(KEYS.flatMap(([keyName, key]) => WRITES.map(([writeName, write]) => [`${writeName} on ${keyName}`, key, write] as const)))(
    '%s lands as the source holds it',
    async (_, key, write) => {
      const source = scopeId.parse(ulid());
      const rk: ScopeDumpTable = {
        name: 'rk', ddl: key.ddl, columns: ['id', 'code', 'v'], objects: [],
        rows: Array.from({ length: 4 }, (__, n) => ['a', key.rowKey(n), `v${n}`]),
      };
      await host.restoreScopeLocal(source, [rk], { sourceScopeId: source });
      if (key.index) await sql(source, key.index);
      const copyId = ulid();
      const dest = scopeId.parse(ulid());
      const stageId = ulid();
      const page = await host.exportScopePageLocal(source, null, { capture: copyId });
      expect(page.next).toBeNull();
      await host.stageScopePageLocal(dest, stageId, 0, page.tables);
      await sql(source, write(key.key));
      const changes = await host.exportScopeChangesLocal(source, copyId, 0);
      expect(changes.final).toBe(true);
      await host.stageScopeChangesLocal(dest, stageId, 1, changes.tables);
      // An index whose name a dump's reader does not take back is one a load cannot put back: the
      // schema guard refuses the copy unless a person says so. The rows are what this test is about.
      const awkward = key.index?.startsWith('CREATE UNIQUE INDEX "') === true;
      await host.restoreStagedScopeLocal(dest, stageId, { sourceScopeId: source, ...(awkward ? { acceptSchemaLoss: { reason: 'the rows, not the index' } } : {}) });
      const rows = async (sid: ScopeId) => (await sql(sid, 'SELECT id, code, v FROM rk ORDER BY v, code')).map((r) => JSON.stringify(r));
      expect(await rows(dest)).toEqual(await rows(source));
    },
  );

  it('an expression over columns named as the capture names its own is read from the app\'s row', async () => {
    const source = scopeId.parse(ulid());
    await host.restoreScopeLocal(source, [audit], { sourceScopeId: source });
    await sql(source, 'CREATE TABLE odd (copy_id TEXT, schema TEXT, rid TEXT, tbl TEXT)');
    await sql(source, `CREATE UNIQUE INDEX odd_key ON odd (COALESCE(copy_id, schema), rid || tbl) WHERE schema = 's'`);
    await sql(source, `INSERT INTO odd VALUES ('a', 's', 'r', 't'), ('b', 's', 'r', 't')`);
    const copyId = ulid();
    await host.exportScopePageLocal(source, null, { capture: copyId });
    await sql(source, `INSERT OR REPLACE INTO odd VALUES ('a', 's', 'r', 't')`);
    const changes = await host.exportScopeChangesLocal(source, copyId, 0);
    expect(changes.tables.filter((t) => t.name === 'odd')).toMatchObject([{ rowids: [3], deleted: [1] }]);
  });

  it('two copies cut one after the other each keep their own rows, and leave nothing', async () => {
    const source = await seed();
    const [a, b] = [ulid(), ulid()];
    const page = async (copyId: string) => host.exportScopePageLocal(source, null, { capture: copyId });
    const hot = (body: string) => sql(source, 'UPDATE cc_notes SET body = ?', body.repeat(200));
    const bodies = (changes: { tables: { name: string; rows: unknown[][] }[] }) =>
      new Set(changes.tables.filter((t) => t.name === 'cc_notes').flatMap((t) => t.rows.map((r) => String(r[1])[0])));
    await page(a);
    await page(b);
    await hot('a');
    // Batch 10 is where a copy still behind is cut; asked again, it serves the same rows.
    const cutA = await host.exportScopeChangesLocal(source, a, 10, { maxBytes: 600 });
    await hot('b');
    const cutB = await host.exportScopeChangesLocal(source, b, 10, { maxBytes: 600 });
    await hot('c');
    expect(await host.exportScopeChangesLocal(source, a, 10, { maxBytes: 600 })).toEqual(cutA);
    expect(cutA.final).toBe(false);
    const restOf = async (copyId: string) => host.exportScopeChangesLocal(source, copyId, 11);
    const [restA, restB] = [await restOf(a), await restOf(b)];
    expect([bodies(cutA), bodies(restA), bodies(cutB), bodies(restB)]).toEqual([new Set('a'), new Set('a'), new Set('b'), new Set('b')]);
    expect([restA.final, restB.final]).toEqual([true, true]);
    expect([restA.revision, restB.revision]).toEqual([cutA.revision, cutB.revision]);
    expect(await captureLeft(source)).toEqual([]);
  });

  // A scope whose module's erasure hook leaves a read open: the erasure still ends the copies.
  it.each([
    ['a scope', 'PC_V1_SCOPE'],
    ['a scope whose erasure hook leaves a read open', 'EC_SCOPE'],
  ] as const)('an erasure ends a cut copy on %s, and the copy started again holds the row as erased', async (_, binding) => {
    const ns = env[binding];
    const on = binding === 'PC_V1_SCOPE' ? host : new CloudflareScopeHost({ scope: ns, controlPlane: env.PC_CONTROL_PLANE, secretBox });
    const at = (sid: ScopeId) => ns.get(ns.idFromName(sid)) as unknown as TestStub & {
      testSubjectEvent(scopeId: string, tenantId: string, subjectId: string): Promise<string>;
    };
    const left = async (sid: ScopeId) =>
      (await at(sid).testSql(`SELECT name FROM sqlite_master WHERE name GLOB '_substrat_capture*'`)).map((r) => r.name);
    const source = scopeId.parse(ulid());
    await on.restoreScopeLocal(source, [notes(12), tags(6), audit], { sourceScopeId: source });
    if (binding === 'EC_SCOPE') {
      // Rows for the hook's read to stop on, in the module's own table (an erasure first, for its migration).
      await on.redactSubjectLocal(source, ulid());
      await at(source).testSql(`INSERT INTO ec_notes (id, body) VALUES ('e1', 'a'), ('e2', 'b'), ('e3', 'c')`);
    }
    const [copyId, subject] = [ulid(), ulid()];
    await on.exportScopePageLocal(source, null, { capture: copyId });
    const eventId = await at(source).testSubjectEvent(source, ulid(), subject);
    await at(source).testSql('UPDATE cc_notes SET body = ?', 'x'.repeat(200));
    expect((await on.exportScopeChangesLocal(source, copyId, 10, { maxBytes: 600 })).final).toBe(false);
    const cuts = async () => (await left(source)).filter((n) => String(n).startsWith('_substrat_capture_cut_'));
    expect(await cuts()).not.toEqual([]);
    const payloadIn = async (sid: ScopeId) =>
      (await on.exportScopeLocal(sid)).find((t) => t.name === '_substrat_outbox')!.rows.find((r) => r.includes(eventId))!
        .map(String).join('|');
    expect(await payloadIn(source)).toContain('private');

    await on.redactSubjectLocal(source, subject);
    // At its commit nothing a cut kept is left; the emptied tables and the triggers go a turn later.
    for (const name of await cuts()) expect(await at(source).testSql(`SELECT 1 FROM "${String(name)}"`)).toEqual([]);
    const gone = await on.exportScopeChangesLocal(source, copyId, 11).catch((e: unknown) => e);
    expect(errorCodeOf(gone)).toBe('precondition_failed');
    expect(String((gone as Error).message)).toContain(CAPTURE_REFUSALS.gone);
    if (binding === 'PC_V1_SCOPE') {
      await vi.waitFor(async () => expect(await left(source)).toEqual([]));
      const { dest } = await copy(source);
      expect(await payloadIn(dest)).not.toContain('private');
      expect(await payloadIn(dest)).toBe(await payloadIn(source));
    } else {
      // The hook's read still open, the later drop waits for the next capture call or wake (as an idle
      // capture's does), which is also what a crash before it leaves: tables that hold nothing.
      for (const table of ['_substrat_capture', '_substrat_capture_changes', '_substrat_capture_cut']) {
        expect(await at(source).testSql(`SELECT 1 FROM ${table}`).catch(() => [])).toEqual([]);
      }
      expect(await left(source)).not.toEqual([]);
      // What is left goes when the object next starts.
      await runInDurableObject(ns.get(ns.idFromName(source)), (_i, state) => state.abort('restart')).catch(() => undefined);
      expect(await left(source)).toEqual([]);
    }
  });

  it('a copy opened after an erasure and before its drop runs to its end, with the triggers it needs', async () => {
    const source = await seed();
    await host.exportScopePageLocal(source, null, { capture: ulid() });
    const copyId = ulid();
    // In one turn of the object, so the erasure's drop, a turn later, has not run when the copy's first
    // page is read; the pages after it are read once it has.
    const { triggers, first } = await runInDurableObject(stub(source) as unknown as DurableObjectStub, async (instance) => {
      const scope = instance as unknown as {
        redactSubject(subjectId: string): Promise<unknown>;
        exportDumpPage(cursor: string | null, opts: { capture: string; maxBytes: number }): Promise<{ value?: ScopeDumpPage }>;
        sql: SqlStorage;
      };
      await scope.redactSubject(ulid());
      const triggers = scope.sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name GLOB '_substrat_capture*'`).toArray().length;
      return { triggers, first: (await scope.exportDumpPage(null, { capture: copyId, maxBytes: 600 })).value! };
    });
    expect(triggers).toBeGreaterThan(0);
    const dest = scopeId.parse(ulid());
    const stageId = ulid();
    let seq = 0;
    expect(await host.stageScopePageLocal(dest, stageId, seq++, first.tables)).toEqual({ staged: true });
    // Below the pages already read, so only the capture's triggers carry it.
    await sql(source, `INSERT INTO cc_notes (rowid, id, body) VALUES (0, 'n-new', 'new')`);
    for (let cursor = first.next; cursor !== null; ) {
      const page = await host.exportScopePageLocal(source, cursor, { capture: copyId, maxBytes: 600 });
      expect(await host.stageScopePageLocal(dest, stageId, seq++, page.tables)).toEqual({ staged: true });
      cursor = page.next;
    }
    for (let batch = 0; ; batch++) {
      const changes = await host.exportScopeChangesLocal(source, copyId, batch);
      expect(await host.stageScopeChangesLocal(dest, stageId, seq++, changes.tables)).toEqual({ staged: true });
      if (changes.final) break;
    }
    await host.restoreStagedScopeLocal(dest, stageId, { sourceScopeId: source });
    expect(await vertical(dest)).toEqual(await vertical(source));
    expect(await captureLeft(source)).toEqual([]);
  });

  it('a table with a generated column is caught up, and cut, as the columns it stores', async () => {
    const source = scopeId.parse(ulid());
    await host.restoreScopeLocal(source, [audit], { sourceScopeId: source });
    await sql(source, 'CREATE TABLE gen (id TEXT PRIMARY KEY, n INTEGER, dbl INTEGER GENERATED ALWAYS AS (n * 2) VIRTUAL, tag TEXT GENERATED ALWAYS AS (id) STORED)');
    await sql(source, `INSERT INTO gen (id, n) VALUES ('a', 1), ('b', 2)`);
    const copyId = ulid();
    const first = await host.exportScopePageLocal(source, null, { capture: copyId });
    expect(first.tables.find((t) => t.name === 'gen')).toMatchObject({ columns: ['id', 'n'], rows: [['a', 1], ['b', 2]] });
    await sql(source, `UPDATE gen SET n = 10 WHERE id = 'a'`);
    // Batch 10 is where a copy still behind is cut: its kept rows are the stored columns too.
    const cut = await host.exportScopeChangesLocal(source, copyId, 10, { maxBytes: 600 });
    expect(cut.tables.find((t) => t.name === 'gen')).toMatchObject({ columns: ['id', 'n'], rows: [['a', 10]] });
  });

  it('a unique key and a partial WHERE that read a generated column still find the row a REPLACE deletes', async () => {
    const source = scopeId.parse(ulid());
    await host.restoreScopeLocal(source, [audit], { sourceScopeId: source });
    await sql(source, 'CREATE TABLE gk (a TEXT, b TEXT, live INTEGER GENERATED ALWAYS AS (b IS NOT NULL) VIRTUAL, k TEXT GENERATED ALWAYS AS (lower(a)) VIRTUAL)');
    await sql(source, 'CREATE UNIQUE INDEX gk_k ON gk (k) WHERE live = 1');
    await sql(source, `INSERT INTO gk (a, b) VALUES ('X', 'one'), ('Y', 'two'), ('Z', NULL)`);
    const copyId = ulid();
    await host.exportScopePageLocal(source, null, { capture: copyId });
    // Replaces row 1 (same lowered key, live), leaves 2 alone; a row outside the index (b NULL) replaces nothing.
    await sql(source, `INSERT OR REPLACE INTO gk (a, b) VALUES ('x', 'again')`);
    await sql(source, `INSERT OR REPLACE INTO gk (a, b) VALUES ('Z', NULL)`);
    const changes = await host.exportScopeChangesLocal(source, copyId, 0);
    expect(changes.tables.filter((t) => t.name === 'gk')).toMatchObject([{ columns: ['a', 'b'], rowids: [4, 5], deleted: [1] }]);
  });

  // `json_extract` throws on text that is no JSON, which the index's WHERE keeps it from ever reading.
  it.each([
    ['the incoming row', 'UNIQUE INDEX docs_id ON docs (json_extract(data, \'$.id\')) WHERE json_valid(data)', [
      `INSERT INTO docs VALUES ('nor this', 'c')`,
      `UPDATE docs SET data = 'nor now' WHERE rowid = 2`,
      // One the index holds still logs the row it replaces.
      `INSERT OR REPLACE INTO docs VALUES ('{"id":3}', 'd')`,
    ], { rowids: [2, 4, 5], deleted: [3] }],
    // The held row is found by the table's other key, so SQLite reads one this index leaves out.
    ['a held row', 'UNIQUE INDEX docs_id ON docs (kind, json_extract(data, \'$.id\')) WHERE json_valid(data)', [
      `INSERT OR REPLACE INTO docs VALUES ('{"id":9}', 'a')`,
    ], { rowids: [4], deleted: [1] }],
  ])('a partial index\'s expression is never run on a row the index leaves out: %s', async (_, index, writes, expected) => {
    const source = scopeId.parse(ulid());
    await host.restoreScopeLocal(source, [audit], { sourceScopeId: source });
    await sql(source, 'CREATE TABLE docs (data TEXT, kind TEXT)');
    await sql(source, 'CREATE UNIQUE INDEX docs_kind ON docs (kind)');
    await sql(source, `CREATE ${index}`);
    await sql(source, `INSERT INTO docs VALUES ('no json', 'a'), ('{"id":2}', 'b'), ('{"id":3}', 'e')`);
    const copyId = ulid();
    await host.exportScopePageLocal(source, null, { capture: copyId });
    for (const write of writes) await sql(source, write);
    const changes = await host.exportScopeChangesLocal(source, copyId, 0);
    expect(changes.tables.filter((t) => t.name === 'docs')).toMatchObject([expected]);
  });

  it('what a cut kept goes when its capture expires, while another copy goes on', async () => {
    const source = await seed();
    const [stopped, live] = [ulid(), ulid()];
    await host.exportScopePageLocal(source, null, { capture: stopped });
    await host.exportScopePageLocal(source, null, { capture: live });
    await sql(source, `UPDATE cc_notes SET body = 'x'`);
    expect((await host.exportScopeChangesLocal(source, stopped, 10, { maxBytes: 1 })).final).toBe(false);
    const cuts = async () => (await captureLeft(source)).filter((n) => String(n).includes(stopped));
    expect(await cuts()).not.toEqual([]);
    await stub(source).testAgeCaptures(SCOPE_COPY_LEASE_MS + 60_000);
    await host.exportScopeChangesLocal(source, live, 0, { maxBytes: 1 });
    await sql(source, `UPDATE cc_notes SET body = 'y'`);
    await vi.waitFor(async () => expect(await cuts()).toEqual([]));
    expect(await sql(source, 'SELECT copy_id FROM _substrat_capture')).toEqual([{ copy_id: live }]);
    expect(await sql(source, 'SELECT copy_id FROM _substrat_capture_cut')).toEqual([]);
  });
});
