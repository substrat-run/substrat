import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { dataSubjectId, platformActorId, scopeId, tenantId, type ScopeId, type SubjectShredReceipt, type SubjectShredStatus } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { unreachedStoresOf } from '../src/unreached-stores.js';

/**
 * #37: an app may keep a database or a file bucket per tenant, which no subject erasure reaches. The receipt names
 * each one, the status is never `done` while one is there, and an erasure owed at a removed install stays owed.
 */
describe("an erasure names the tenant's stores it does not reach (#37)", () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const other = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  /** `todo` keeps a database and a bucket, `notes` takes its people from `todo` and keeps a database, `tock` keeps none. */
  let todo: ScopeId;
  let notes: ScopeId;
  let tock: ScopeId;

  const path = (s: ScopeId, subject: string) => `/tenants/${t}/scopes/${s}/subjects/${subject}/shred`;
  const shred = (s: ScopeId, subject: string) => app.request(path(s, subject), { method: 'POST', headers: auth });
  const status = async (s: ScopeId, subject: string) => (await (await app.request(path(s, subject), { headers: auth })).json()) as SubjectShredStatus;

  const deployment = {
    signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
    erasePerson: async () => ({ logins: 1, seats: 1 }),
    redactSubject: async () => ({ events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [], vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } }),
  } as unknown as VerticalClient;

  const install = async (slug: string, people?: { master: string }): Promise<ScopeId> => {
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-serving`,
      manifestJson: JSON.stringify({ version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', digests: { manifest: 'm', permission: 'p', migration: 'g' }, ...(people ? { calls: [people.master], people } : {}) }),
    });
    await host.admin.admitVersion(staff, id);
    await host.admin.setVerticalServing(staff, slug, { ref: `${slug}-serving`, versionId: id, doClasses: ['ScopeDO'], migrationTag: 'v1' }, null);
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    await host.admin.bindScopeVersion(staff, t, s, id);
    await host.admin.activateScope(staff, t, s);
    return s;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-unreached-stores-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(5)) });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: other, slug: 'other', name: 'Other' });
    todo = await install('todo');
    notes = await install('notes', { master: 'todo' });
    tock = await install('tock');
    await host.provisionBlobStore(staff, { tenantId: t, vertical: 'todo', binding: 'ATTACHMENTS' });
    await host.provisionTenantStore(staff, { tenantId: t, vertical: 'notes', binding: 'NOTES_DB' });
    // Another tenant's store of the same app is nobody's business here.
    await host.provisionTenantStore(staff, { tenantId: other, vertical: 'todo', binding: 'OTHER_DB' });
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), resolveVerticalRef: async () => deployment });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("names the app's and its plugin's, by app, binding and kind, and is not done while they are there", async () => {
    const subject = dataSubjectId.parse(ulid());
    const handle = await host.provisionTenantStore(staff, { tenantId: t, vertical: 'todo', binding: 'PEOPLE_DB' });
    const db = host.openTenantStore(handle);
    await db.exec('CREATE TABLE people (id TEXT, address TEXT)');
    await db.exec('INSERT INTO people VALUES (?, ?)', [subject, 'ada@example.test']);
    const reason = expect.stringContaining('the person may still be in it');
    const notesDb = { vertical: 'notes', binding: 'NOTES_DB', kind: 'relational', reason };
    const files = { vertical: 'todo', binding: 'ATTACHMENTS', kind: 'blob', reason: expect.stringContaining('an erasure deletes no file') };
    const peopleDb = { vertical: 'todo', binding: 'PEOPLE_DB', kind: 'relational', reason };

    const res = await shred(todo, subject);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(((await res.json()) as SubjectShredReceipt).unreachedStores).toEqual([notesDb, files, peopleDb]);
    expect(await db.query('SELECT id FROM people')).toEqual([{ id: subject }]);

    const read = await status(todo, subject);
    expect(read).toMatchObject({ state: 'done-here', receipt: { unreachedStores: [notesDb, files, peopleDb] } });
    // The attachments bucket is named, and keeps nothing open.
    expect((read as { stillOwed: unknown }).stillOwed).toEqual({ forks: [], dependents: [], unreachedStores: [notesDb, peopleDb] });
    expect(read).not.toHaveProperty('finishedEverywhereAt');
    expect((read as { note: string }).note).toMatch(/does not reach NOTES_DB of notes, PEOPLE_DB of todo, .* Files are kept in ATTACHMENTS of todo: an erasure deletes no file\.$/);
  });

  it('is done as before for an app with none, for one read of each ledger', async () => {
    const subject = dataSubjectId.parse(ulid());
    const reads = [vi.spyOn(host.admin, 'listTenantStores'), vi.spyOn(host.admin, 'listBlobStores')];
    try {
      const res = await shred(tock, subject);
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await res.json()).not.toHaveProperty('unreachedStores');
      expect(reads.map((r) => r.mock.calls.length)).toEqual([1, 1]);
      expect(await status(tock, subject)).toMatchObject({ state: 'done', finishedEverywhereAt: expect.any(String) });
      expect(reads.map((r) => r.mock.calls.length)).toEqual([2, 2]);
    } finally {
      for (const r of reads) r.mockRestore();
    }
  });

  it('is done, with its files named, for an app whose only store is its attachments bucket', async () => {
    await host.provisionBlobStore(staff, { tenantId: t, vertical: 'tock', binding: 'ATTACHMENTS' });
    const subject = dataSubjectId.parse(ulid());
    expect((await shred(tock, subject)).status).toBe(200);
    expect(await status(tock, subject)).toMatchObject({
      state: 'done',
      finishedEverywhereAt: expect.any(String),
      note: expect.stringContaining('Files are kept in ATTACHMENTS of tock'),
      receipt: { unreachedStores: [{ vertical: 'tock', binding: 'ATTACHMENTS', kind: 'blob' }] },
    });
  });

  it('is not done for a file bucket the app named itself, whose files nothing counts', async () => {
    await host.provisionBlobStore(staff, { tenantId: t, vertical: 'tock', binding: 'PHOTOS' });
    try {
      const subject = dataSubjectId.parse(ulid());
      expect((await shred(tock, subject)).status).toBe(200);
      expect(await status(tock, subject)).toMatchObject({
        state: 'done-here',
        stillOwed: { unreachedStores: [{ vertical: 'tock', binding: 'PHOTOS', kind: 'blob', reason: expect.stringContaining('may still be in it') }] },
      });
    } finally {
      const db = new Database(join(dir, '_directory.sqlite'));
      db.prepare(`DELETE FROM blob_stores WHERE binding = 'PHOTOS'`).run();
      db.close();
    }
  });

  it('says so, and is not done, when the ledger cannot be read after the erasure landed', async () => {
    const subject = dataSubjectId.parse(ulid());
    const read = vi.spyOn(host.admin, 'listBlobStores').mockRejectedValue(new Error('no ledger'));
    try {
      const res = await shred(tock, subject);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ tombstoned: true, unreachedStoresUnread: expect.any(String) });
      expect(await status(tock, subject)).toMatchObject({ state: 'done-here', stillOwed: { unreachedStoresUnread: expect.any(String) } });
    } finally {
      read.mockRestore();
    }
  });

  it.each([
    ['notes', 'notes', true],
    ['acme/notes', 'notes', true],
    ['notes', 'acme/notes', true],
    ['acme/notes', 'acme/notes', true],
    ['other/notes', 'acme/notes', false],
    ['acme/tock', 'notes', false],
  ])('a store recorded under %s is one of %s: %s', async (recorded, asked, is) => {
    const admin = { listVerticals: async () => [], listTenantStores: async () => [{ tenantId: t, vertical: recorded, binding: 'DB', kind: 'relational' as const, ref: 'r', createdAt: '2027-01-01T00:00:00.000Z' }], listBlobStores: async () => [] };
    expect((await unreachedStoresOf(admin, staff, t, [asked])).map((s) => s.vertical)).toEqual(is ? [recorded] : []);
  });

  it.each([
    ['another owner', t, other, false],
    ['the same owner', other, other, true],
    ['no registered app', undefined, other, true],
  ])('a store of other/notes is one of notes, where notes is registered by %s', async (_, bare, prefixed, is) => {
    const admin = {
      listVerticals: async () => [...(bare ? [{ slug: 'notes', ownerTenant: bare }] : []), { slug: 'other/notes', ownerTenant: prefixed }] as never,
      listTenantStores: async () => [{ tenantId: t, vertical: 'other/notes', binding: 'DB', kind: 'relational' as const, ref: 'r', createdAt: '2027-01-01T00:00:00.000Z' }],
      listBlobStores: async () => [],
    };
    expect(await unreachedStoresOf(admin, staff, t, ['notes'])).toHaveLength(is ? 1 : 0);
  });

  it.each([
    { what: 'a preview', of: 'notes' as const, lineage: { kind: 'preview' }, reason: /is gone: nothing is left to erase there$/ },
    { what: 'a copy', of: 'notes' as const, lineage: { copied: true }, reason: /is gone: nothing is left to erase there$/ },
    { what: 'an install with attachments alone', of: 'tock' as const, lineage: {}, reason: /; files are kept in ATTACHMENTS of tock: an erasure deletes no file$/ },
  ])('settles an erasure owed at $what that was removed', async ({ of, lineage, reason }) => {
    await host.provisionBlobStore(staff, { tenantId: t, vertical: 'tock', binding: 'ATTACHMENTS' });
    const gone = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: gone, vertical: of, ...('kind' in lineage ? { kind: lineage.kind } : {}), ...('copied' in lineage ? { forkedFrom: notes } : {}) });
    const subject = dataSubjectId.parse(ulid());
    await host.admin.holdOwedErasure!(staff, t, gone, subject, null);
    const db = new Database(join(dir, '_directory.sqlite'));
    db.prepare(`UPDATE scopes SET status = 'reaped' WHERE scope_id = ?`).run(gone);
    db.close();
    const due = (await host.admin.dueOwedErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject);
    expect(await app.retryOwedErasures({ actor: staff, due })).toEqual({ erased: 0, settled: 1, owed: 0 });
    const [row] = (await host.admin.auditLog(staff, { tenantId: t, scopeId: gone, action: 'subjectShredOwed' })).map((e) => e.after as { outcome: string; reason: string });
    expect(row).toMatchObject({ outcome: 'refused', reason: expect.stringMatching(reason) });
  });

  it('keeps erasures owed at a removed install while its store is there, in no other erasure\'s way, tells staff once, and settles them once the store is gone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const clock = (ms: number) => vi.setSystemTime(start + ms);
    const HOUR = 3_600_000;
    const kept = [dataSubjectId.parse(ulid()), dataSubjectId.parse(ulid())];
    const live = dataSubjectId.parse(ulid());
    const db = new Database(join(dir, '_directory.sqlite'));
    const owedSubjects = async () => (await host.admin.owedErasures!(staff, t)).erasures.map((e) => e.subjectId);
    const pass = (limit?: number) => app.retryOwedErasures({ actor: staff, ...(limit ? { limit } : {}) });
    try {
      for (const subject of kept) await host.admin.holdOwedErasure!(staff, t, notes, subject, null);
      clock(1000);
      await host.admin.holdOwedErasure!(staff, t, tock, live, null);
      db.prepare(`UPDATE scopes SET status = 'reaped' WHERE scope_id = ?`).run(notes);

      // A batch of one, with both kept rows due before the one that can finish: each takes one turn and moves on.
      clock(HOUR);
      expect(await pass(1)).toEqual({ erased: 0, settled: 0, owed: 1 });
      expect(await pass(1)).toEqual({ erased: 0, settled: 0, owed: 1 });
      expect(await pass(1)).toEqual({ erased: 1, settled: 0, owed: 0 });
      expect(await owedSubjects()).toEqual(expect.arrayContaining(kept));
      expect(await status(notes, kept[0]!)).toMatchObject({ state: 'owed', owed: { reason: expect.stringContaining('NOTES_DB of notes is still there') } });

      // Three weeks of passes, one every six hours: one try a day once the ladder is at its top, and staff told once of each.
      const tries = async () => (await host.admin.owedErasures!(staff, t)).erasures.map((e) => e.attempts);
      for (let h = 6; h <= 14 * 24; h += 6) { clock(h * HOUR); await pass(); }
      const before = await tries();
      for (let h = 14 * 24 + 6; h <= 21 * 24; h += 6) { clock(h * HOUR); await pass(); }
      expect(await tries()).toEqual(before.map((n) => n + 7));
      const told = (await host.admin.listOpsFailures(staff, { tenantId: t })).filter((f) => f.operation === 'subject-erasure');
      expect(told.map((f) => f.stage)).toEqual(['owed', 'owed']);

      db.prepare(`DELETE FROM tenant_stores WHERE vertical = 'notes'`).run();
      clock(23 * 24 * HOUR);
      expect(await pass()).toEqual({ erased: 0, settled: 2, owed: 0 });
      expect(await owedSubjects()).toEqual([]);
    } finally {
      db.prepare(`UPDATE scopes SET status = 'active' WHERE scope_id = ?`).run(notes);
      db.close();
      vi.useRealTimers();
    }
  });
});
